// The steps of a real task run and their undo (scripts/one-task/real-task.mjs). Everything that reaches outside is an
// effect handed in, so the order, the undo and every way a run can end are tested without another machine.
//
// A run is one table of steps walked by one loop. A step that fails, is stopped by hand or passes its limit ends the
// walk; then every step that began, the failed one included, is undone in reverse, and the summary is written. No
// step knows about another's undo. What a step leaves for later ones is in `c`.
//
// Every call to an effect is raced against the step's own end, so an effect that never settles cannot hold the run,
// and is handed `{ timeoutMs, signal }` to end what it started. The effects:
//   remoteExec(argv, { timeoutMs, signal, stdin?, onOutput? }) -> { code, stdout, stderr }
//   remoteCopyTo(localPath, remotePath, o), remoteCopyFrom(remoteDir, localDir, o), remoteWriteFile(path, text, { mode, ...o })
//   openTunnel(args) -> { closed: Promise<code>, close() }
//   startModel(o) -> { key(), port, model?, ended: Promise<sentence>, stop(), release() }
//   portAnswers(port), sha256Local(path), readLocal(path) (null when it is not there), listLocal(dir), writeLocal(path, text), removeLocal(path)
import { readFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { ARCHIVE } from '../build-release.mjs'
import { parseTranscript } from '../evaluate.mjs'
import * as cmd from './commands.mjs'
import { grade, keepOrDrop, realRunFacts, rehearsalVerdict, summaryPage } from './facts.mjs'

/**
 * The run's own port on this PC. Starting a model server on a port ends whatever answers there, so it is never the
 * live engine's (8081), and not 18081 either: that is the port a second engine started by hand beside the live one
 * tends to be given, and one was serving there on the day of the first rehearsal (2027-01-01). The run refuses
 * when anything answers on its port, whatever the number.
 */
export const MODEL_PORT = 18781
/** The model the profile of a real run serves, where the started server does not name it (a rehearsal). */
export const MODEL = 'qwen4-35b-a3b-nvfp4'
/** What that profile serves it with; llama-server gives no window on /v1/models. */
export const CONTEXT_LENGTH = 131072
export const MAX_OUTPUT_TOKENS = 65536
/** The second machine's loopback port of the fallback tunnel. */
const FALLBACK_PORT = 18781
/** The tool calls of the stand-in's script before its final answer (`replySteps`). */
const STAND_IN_TOOL_STEPS = 4

const MIN = 60_000
/** Each step's limit. Those from the card on stay together under the claim's forty minutes. */
export const LIMITS = {
  'refuse-early': MIN, 'lay-out': 15 * MIN, 'make-image': 20 * MIN, 'start-container': 3 * MIN,
  'take-card-and-start-model': 10 * MIN, 'open-tunnel': 2 * MIN, 'run-task': 16 * MIN, grade: 5 * MIN, collect: 4 * MIN,
}
/** The logs of a run that broke get three tries of two minutes, then the removal its own; the card is given back long before. */
const UNDO_LIMITS = { 'lay-out': 12 * MIN }
const UNDO_LIMIT = 2 * MIN
const SHORT = 30_000

export const runFolder = (home, now) => join(home, 'leaderboard', 'runs', now.toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-'))

const msg = (e) => (e instanceof Error ? e.message : String(e))
const lastLines = (text) => text.trim().split(/\r?\n/).slice(-5).join(' | ')
const ok = (r, what) => {
  if (r.code !== 0) throw new Error(`${what} failed (exit ${r.code}): ${lastLines(r.stderr || r.stdout) || 'it said nothing'}`)
  return r
}
const lines = (text) => text.split(/\r?\n/).filter(Boolean)
const repoFile = (name) => readFileSync(new URL(name, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

/** `promise`, or the signal's reason as soon as the signal fires. */
function until(signal, promise) {
  return new Promise((resolve, reject) => {
    const end = () => reject(signal.reason)
    if (signal.aborted) return end()
    signal.addEventListener('abort', end, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', end))
  })
}

/** What `start` gives, or an error when it takes longer than `ms`, or the signal's reason when that fires first. */
async function within(ms, signal, start) {
  let timer
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${Math.round(ms / 100) / 10} s`)), ms) })
  try {
    return await until(signal, Promise.race([Promise.resolve().then(start), late]))
  } finally {
    clearTimeout(timer)
  }
}
const NO_END = new AbortController().signal

/** Run `work(signal)` until it is done, its limit passes, or one of `ends` ({ promise, why(value) }) comes first. */
async function bounded(work, limitMs, ends = []) {
  const ac = new AbortController()
  let over = false
  const end = (why) => { if (!over) ac.abort(new Error(why)) }
  const timer = setTimeout(() => end(`it did not finish in ${Math.round(limitMs / 100) / 10} s`), limitMs)
  for (const e of ends) e.promise.then(v => end(e.why(v)), err => end(msg(err)))
  try {
    const value = await work(ac.signal)
    if (ac.signal.aborted) throw ac.signal.reason
    return value
  } finally {
    over = true
    clearTimeout(timer)
  }
}

/** The effects as one step uses them: each call raced against the step's signal. */
function effectsUntil(effects, signal) {
  // An effect ends itself at its time; the few seconds more are for one that does not.
  const go = (timeoutMs, name, ...args) => within(timeoutMs + Math.min(timeoutMs, 5_000), signal, () => effects[name](...args))
  return {
    exec: (argv, timeoutMs = SHORT, more = {}) => go(timeoutMs, 'remoteExec', argv, { timeoutMs, signal, ...more }),
    copyTo: (from, to, timeoutMs) => go(timeoutMs, 'remoteCopyTo', from, to, { timeoutMs, signal }),
    copyFrom: (from, to, timeoutMs) => go(timeoutMs, 'remoteCopyFrom', from, to, { timeoutMs, signal }),
    write: (path, text, mode = '644') => go(SHORT, 'remoteWriteFile', path, text, { mode, timeoutMs: SHORT, signal }),
    local: (name, ...args) => go(SHORT, name, ...args),
    signal,
  }
}

// ---- what several steps do ----

/** The run's logs, back to this PC. */
async function bringLogs(c, io, timeoutMs) {
  c.scanned = false
  ok(await io.exec(cmd.remoteDropLinks({ logsDir: `${c.names.scratch}/logs` })), 'looking through the logs folder')
  await io.copyFrom(`${c.names.scratch}/logs`, c.folder, timeoutMs)
  c.brought = true
}

/**
 * Read what was brought back, and drop every file of the run's folder that holds the key. `c.scanned` says that this
 * was done to the end since the last copy; the run is not over before it was (`runRealTask`).
 */
async function searchFolder(c, io) {
  const files = {}
  for (const path of await io.local('listLocal', c.folder)) files[path] = await io.local('readLocal', path) ?? ''
  const log = (name) => files[join(c.folder, 'logs', name)] ?? ''
  // Once: a search that was cut off may have dropped files that the facts were read from.
  if (c.facts === null && Object.keys(files).some(p => p.startsWith(join(c.folder, 'logs')))) {
    c.requests = parseTranscript(log('requests.jsonl'))
    c.facts = realRunFacts({
      requests: c.requests, transcript: parseTranscript(log('cynco-transcript.jsonl')), task: c.task,
      stdout: log('cynco.stdout.log'), stderr: log('cynco.stderr.log'), limitReached: c.limitReached,
    })
  }
  for (const path of keepOrDrop(files, c.key).dropped) {
    await io.local('removeLocal', path)
    c.dropped.push(relative(c.folder, path))
  }
  c.scanned = true
}

/** Write a text of the run into its folder on this PC, unless it holds the key. */
async function keepText(c, io, name, text) {
  if (keepOrDrop({ [name]: text }, c.key).dropped.length) c.dropped.push(name)
  else await io.local('writeLocal', join(c.folder, name), text)
}

/** What the undo does over the link gets three tries, because the link may be what broke. */
async function threeTries(c, io, what, work) {
  for (let i = 1; ; i++) {
    try {
      return await work()
    } catch (e) {
      if (i === 3 || io.signal.aborted) throw e
      c.say(`${what}: ${msg(e)}; trying again`)
      await until(io.signal, new Promise(r => setTimeout(r, c.undoPauseMs)))
    }
  }
}
const insist = (c, io, argv, what) => threeTries(c, io, what, async () => {
  const r = await io.exec(argv)
  return r.code !== 0 && /no such container/i.test(r.stderr) ? r : ok(r, what)
})
const removeContainer = (c, io) => insist(c, io, cmd.dockerRemove({ container: c.names.container }), 'removing the container')
/** The scratch folder; all of it but the logs when those are nowhere else. */
const removeFolder = (c, io) => insist(c, io, (c.kept ? cmd.remoteRemoveButLogs : cmd.remoteRemove)({ scratch: c.names.scratch }), 'removing the scratch folder')

/** Open a tunnel and wait for its socket file. Null when it came; otherwise why not, with the tunnel closed again. */
async function tryTunnel(c, io, effects, args) {
  ok(await io.exec(cmd.remoteClearSocket(c.names)), 'clearing the socket file\'s place')
  c.tunnel = effects.openTunnel(args)
  const came = await Promise.race([
    io.exec(cmd.remoteWaitForSocket({ socketFile: c.names.socketFile })).then(r => r.code === 0 ? null : 'no socket file appeared in twenty seconds'),
    c.tunnel.closed.then(code => `no socket file: ssh ended at once (exit ${code})`),
  ])
  if (came === null) return null
  const closing = c.tunnel
  c.tunnel = null
  await until(io.signal, Promise.resolve(closing.close()))
  return came
}

// ---- the table ----

const STEPS = [
  {
    name: 'refuse-early',
    async run(c, io, o) {
      const sha = await io.local('sha256Local', o.releaseArchive)
      if (sha !== o.releaseSha256) throw new Error(`${basename(o.releaseArchive)} is not the file its .sha256 names: its SHA-256 is ${sha}, and ${o.releaseSha256} was expected`)
      const task = await io.local('readLocal', join(o.taskDir, 'instruction.md'))
      if (!task?.trim()) throw new Error(`the task folder ${o.taskDir} has no instruction.md`)
      c.task = task.replace(/\r\n/g, '\n')
      const testFiles = (await io.local('listLocal', join(o.taskDir, 'tests'))).filter(f => /^test_.*\.py$/.test(basename(f)))
      if (testFiles.length === 0) throw new Error(`the task folder ${o.taskDir} has no test_*.py in tests`)
      for (const f of testFiles) c.testNames.push(...[...(await io.local('readLocal', f)).matchAll(/^(?:async\s+)?def\s+(test_\w+)/gm)].map(m => m[1]))
      if (o.mode === 'real' && await io.local('portAnswers', MODEL_PORT)) throw new Error(`something already answers on port ${MODEL_PORT} of this PC, which is the run's own; nothing was stopped`)
      const home = (await io.exec(['pwd']).then(r => ok(r, 'reaching the second machine'))).stdout.trim()
      if (!home.startsWith('/')) throw new Error(`the second machine named no home folder (${home})`)
      c.names = cmd.underHome(c.names, home)
      ok(await io.exec(['docker', 'version', '--format', '{{.Server.Version}}']), 'asking Docker on the second machine')
      const earlier = lines(ok(await io.exec(cmd.dockerListEarlier()), 'listing the containers there').stdout).filter(cmd.isRunName)
      const folders = lines(ok(await io.exec(cmd.remoteListEarlierFolders({ home })), 'listing the folders of earlier runs there').stdout).filter(cmd.isRunName)
      const still = []
      if (earlier.length) still.push(`a container of an earlier run is still on the second machine; remove it there with: ${earlier.map(n => cmd.dockerRemove({ container: n }).join(' ')).join('; ')}`)
      if (folders.length) still.push(`the folder of an earlier run is still on the second machine; it may hold logs that could not be brought back and were left on purpose, so look first, then remove it there with: ${folders.map(n => `rm -rf ${cmd.runsFolder(home)}/${n}`).join('; ')}`)
      if (still.length) throw new Error(still.join('. Also '))
    },
  },
  {
    name: 'lay-out',
    async run(c, io, o) {
      const { scratch } = c.names
      c.there = true
      ok(await io.exec(cmd.remoteLayOut({ scratch })), 'making the scratch folder')
      await io.copyTo(o.releaseArchive, `${scratch}/context/${ARCHIVE}`, 10 * MIN)
      await io.write(`${scratch}/context/Dockerfile`, cmd.layerDockerfile({ baseImage: cmd.TASK_IMAGE, archiveName: ARCHIVE, sha256: o.releaseSha256 }))
      await io.write(`${scratch}/run-files/task.md`, c.task)
      await io.write(`${scratch}/run-files/forwarder.mjs`, repoFile('./forwarder.mjs'))
      await io.write(`${scratch}/cynco-home/profiles/board.yaml`, cmd.profileYaml())
      // Beside the container and not in it: nothing of this folder is mounted but logs and sock.
      await io.copyTo(join(o.taskDir, 'tests'), `${scratch}/tests`, MIN)
    },
    async undo(c, io) {
      // A run that failed is the one whose logs are wanted most, and they are about to be removed.
      if (c.ranCommand && !c.brought) {
        try {
          await threeTries(c, io, 'bringing the logs back', () => bringLogs(c, io, c.rescueMs))
        } catch (e) {
          c.kept = { logs: `${c.names.scratch}/logs`, scratch: c.names.scratch }
          c.notes.push(`The run's logs could not be brought back: ${msg(e)}`)
        }
      }
      await removeFolder(c, io)
    },
  },
  {
    name: 'make-image',
    async run(c, io) {
      ok(await io.exec(cmd.dockerBuild({ image: c.names.image, contextDir: `${c.names.scratch}/context` }), LIMITS['make-image']), 'building the image')
    },
  },
  {
    name: 'start-container',
    async run(c, io) {
      const { container, image, scratch, socketDir } = c.names
      ok(await io.exec(cmd.dockerRunIdle({ container, image, logsDir: `${scratch}/logs`, socketDir }), MIN), 'starting the container')
      for (const argv of cmd.dockerCpRunFiles({ container, scratch })) ok(await io.exec(argv), 'copying the run\'s files into the container')
      const said = ok(await io.exec(cmd.dockerProbe({ container })), 'looking into the container').stdout
      c.workdir = /^workdir=(.*)$/m.exec(said)?.[1].trim()
      if (!c.workdir || c.workdir === '/') throw new Error(`the task's image names no working folder of its own (${c.workdir || 'none'}), and CynCo will not work in the root folder`)
      if (!/^python3=\S/m.test(said)) throw new Error('there is no python3 in the task\'s image, so its checks could not be called')
      c.before = ok(await io.exec(cmd.dockerListFolder({ container, workdir: c.workdir })), 'listing the task\'s folder').stdout
    },
    undo: removeContainer,
  },
  {
    name: 'take-card-and-start-model',
    async run(c, io, o, effects) {
      if (o.mode === 'real') c.say('from here until the undo this PC\'s graphics card is held: the owner\'s chats wait')
      c.starting = Promise.resolve().then(() => effects.startModel({ timeoutMs: LIMITS['take-card-and-start-model'], signal: io.signal }))
      const model = await until(io.signal, c.starting)
      c.key = model.key()
      c.model = model
      c.ends.model = { promise: model.ended, why: sentence => sentence }
    },
    async undo(c, io) {
      // A start that was given up on may still come up: wait for it, so that it is stopped and not left.
      const model = await within(c.startWaitMs, io.signal, () => c.starting.then(m => m, () => null))
        .catch((e) => { throw new Error(`the start of the model server was given up and never answered (${msg(e)}); what it started ends with this program`) })
      if (!model) return
      try {
        // A stop looks for up to thirty seconds whether a crashed server comes back (card.mjs).
        await within(MIN, io.signal, () => model.stop())
      } finally {
        model.release()
      }
    },
  },
  {
    name: 'open-tunnel', watch: ['model'],
    async run(c, io, o, effects) {
      const { scratch, socketFile } = c.names
      const at = { host: o.host, key: o.key, localPort: c.model.port }
      const first = await tryTunnel(c, io, effects, cmd.tunnelArgs({ ...at, socketFile }))
      if (first !== null) {
        c.say(`${first}; trying a forwarded port with a socket file joined to it`)
        const joinerFile = `${scratch}/joiner.py`
        await io.write(joinerFile, cmd.socketJoinerPy({ socketFile, remotePort: FALLBACK_PORT }))
        const second = await tryTunnel(c, io, effects, cmd.tunnelFallbackArgs({ ...at, remotePort: FALLBACK_PORT, joinerFile }))
        if (second !== null) throw new Error(`the tunnel did not open either way: ${first}; then ${second}`)
        c.notes.push(`The tunnel was a socket file joined to a forwarded port, because the direct way did not work: ${first}.`)
      }
      c.ends.tunnel = { promise: c.tunnel.closed, why: code => `the tunnel closed during the run (ssh exit ${code})` }
    },
    async undo(c, io) {
      if (c.tunnel) await until(io.signal, Promise.resolve(c.tunnel.close()))
    },
  },
  {
    name: 'run-task', watch: ['model', 'tunnel'],
    async run(c, io, o, effects) {
      const envFile = `${c.names.scratch}/run.env`
      let removal = null
      // With a limit of its own and not the step's: it has to happen also when the step was just ended.
      const removeEnvFile = () => {
        removal ??= within(SHORT, NO_END, () => effects.remoteExec(['rm', '-f', envFile], { timeoutMs: SHORT }))
          .then(r => ok(r, 'removing it'))
          .catch(e => c.say(`the file with the key was not removed by itself (${msg(e)}); it goes with the scratch folder`))
        return removal
      }
      let r
      try {
        await io.write(envFile, cmd.envFileText({ key: c.key, model: c.model.model ?? MODEL, contextLength: CONTEXT_LENGTH, maxOutputTokens: MAX_OUTPUT_TOKENS }), '600')
        c.ranCommand = true
        let heard = ''
        r = await io.exec(cmd.dockerExecRun({ container: c.names.container, envFile, workdir: c.workdir }), (cmd.TASK_LIMIT_S + 45) * 1000, {
          onOutput: (text) => { if (!removal) { heard += text; if (heard.includes(cmd.STARTED)) void removeEnvFile() } },
        })
      } finally {
        await removeEnvFile()
      }
      const said = lastLines(r.stderr || r.stdout)
      if (r.code === 255) throw new Error(`ssh ended before the run did (exit 255): ${said}`)
      if (r.code === cmd.NO_FORWARDER) throw new Error('the forwarder in the container did not listen; forwarder.log says why')
      if (!r.stdout.includes(cmd.STARTED)) throw new Error(`the run command did not start (exit ${r.code}): ${said}`)
      c.exitCode = r.code
      // `timeout` answers 124, or 137 when it had to kill; 137 long before the limit is a process killed for memory.
      c.limitReached = r.code === 124 || (r.code === 137 && c.ms() >= cmd.TASK_LIMIT_S * 1000)
      if (r.code === 137 && !c.limitReached) c.notes.push('CynCo was killed before the limit (exit 137): most likely the container ran out of its 2 GB.')
    },
  },
  {
    name: 'grade',
    async run(c, io) {
      const { container, scratch } = c.names
      c.after = ok(await io.exec(cmd.dockerListFolder({ container, workdir: c.workdir })), 'listing the task\'s folder').stdout
      ok(await io.exec(cmd.dockerCpTests({ container, testsDir: `${scratch}/tests` })), 'copying the tests into the container')
      const r = await io.exec(cmd.dockerExecGrade({ container }), 4.5 * MIN, { stdin: cmd.graderPy() })
      c.graderLines = parseTranscript(r.stdout).filter(l => typeof l?.name === 'string' && 'ok' in l)
      c.grade = grade(c.graderLines)
      if (r.code !== 0) {
        c.gradeError = `it ended with exit ${r.code}: ${lastLines(r.stderr)}`
        c.grade.verdict = 'not graded'
      }
    },
  },
  {
    name: 'collect',
    async run(c, io) {
      await bringLogs(c, io, 3 * MIN)
      await keepText(c, io, 'folder-after.txt', c.after)
      await keepText(c, io, 'grader.jsonl', c.graderLines.map(l => `${JSON.stringify(l)}\n`).join(''))
      await searchFolder(c, io)
    },
  },
]

/** The steps by name, in the order they run; `write-summary` comes after the undo and always runs. */
export const STEP_NAMES = [...STEPS.map(s => s.name), 'write-summary']

/** Whether anything of the run is still on the second machine; what is gets one more removal first. */
async function lookForLeftovers(c, io) {
  const look = async () => {
    const said = lines((await insist(c, io, cmd.remoteLook(c.names), 'looking for what is left')).stdout)
    // The folder of logs that were kept is no surprise; it is told apart, as `kept`.
    return { looked: said.at(-1) === 'looked', found: said.filter(l => l !== 'looked' && !(c.kept && l === `folder ${c.kept.scratch}`)) }
  }
  const first = await look()
  if (first.found.length === 0) return { ...first, kept: c.kept }
  if (first.found.some(f => f.startsWith('container '))) await removeContainer(c, io)
  await removeFolder(c, io)
  return { ...await look(), kept: c.kept }
}

/**
 * Carry out one run. `opts`: { mode: 'real' | 'rehearse', host, key (the ssh key's path), releaseArchive,
 * releaseSha256, taskDir, home, now, signal, log, limits?, undoPauseMs? }. `limits`: a step's by its name, `undo` (the
 * undo's, by step name), `rescue` and `startWait`. Never throws for a step: the answer says
 * what happened. Exit codes: 2 refused, nothing was started; 0 the run was carried out, graded and undone (a
 * rehearsal: passed); 1 anything else.
 */
export async function runRealTask(effects, opts) {
  const o = { limits: {}, undoPauseMs: 10_000, ...opts }
  const folder = runFolder(o.home, o.now)
  let stepBegan = 0
  const c = {
    names: cmd.runNames(o.now), folder, key: '', task: '', testNames: [], ends: {}, dropped: [], notes: [], requests: [], graderLines: [],
    brought: false, scanned: false, kept: null, facts: null, grade: null, gradeError: null, exitCode: null, before: null, after: null, limitReached: false,
    undoPauseMs: o.undoPauseMs, rescueMs: o.limits.rescue ?? 2 * MIN, startWaitMs: o.limits.startWait ?? SHORT,
    say: line => o.log(cmd.redact(`[real-task] ${line}`, c.key)),
    ms: () => performance.now() - stepBegan,
  }
  const began = performance.now()
  const records = STEP_NAMES.map(name => ({ name, state: 'skipped', ms: 0, fault: null, undo: null }))
  const recordOf = name => records.find(r => r.name === name)
  const stop = { promise: new Promise((r) => { if (o.signal?.aborted) r(); else o.signal?.addEventListener('abort', () => r(), { once: true }) }), why: () => 'stopped by hand' }

  const started = []
  let stopped = false
  for (const step of STEPS) {
    const record = recordOf(step.name)
    started.push(step)
    stepBegan = performance.now()
    c.say(`${step.name} ...`)
    try {
      await bounded(signal => step.run(c, effectsUntil(effects, signal), o, effects), o.limits[step.name] ?? LIMITS[step.name],
        [stop, ...(step.watch ?? []).map(w => c.ends[w]).filter(Boolean)])
      record.state = 'done'
    } catch (e) {
      record.state = 'failed'
      record.fault = cmd.redact(msg(e), c.key)
      stopped = o.signal?.aborted === true
    }
    record.ms = Math.round(c.ms())
    c.say(record.fault ? `${step.name} FAILED: ${record.fault}` : `${step.name} done in ${Math.round(record.ms / 1000)} s`)
    if (record.state === 'failed') break
  }

  // From here a stop by hand changes nothing: what is left to do is what the stop asked for.
  for (const step of started.reverse()) {
    if (!step.undo) continue
    const record = recordOf(step.name)
    try {
      await bounded(signal => step.undo(c, effectsUntil(effects, signal)), o.limits.undo?.[step.name] ?? UNDO_LIMITS[step.name] ?? UNDO_LIMIT)
      record.undo = 'ran'
      if (record.state === 'done') record.state = 'undone'
    } catch (e) {
      record.undo = 'failed'
      record.fault = [record.fault, `undo: ${cmd.redact(msg(e), c.key)}`].filter(Boolean).join('; ')
    }
    c.say(`undo of ${step.name}: ${record.undo === 'ran' ? 'done' : `FAILED: ${record.fault}`}`)
  }
  // Whatever reached this PC is searched for the key, however the run ended: a whole copy, part of one, or none.
  if (!c.scanned && c.key) {
    try {
      await bounded(signal => searchFolder(c, effectsUntil(effects, signal)), MIN)
    } catch (e) {
      c.say(`the run's folder could not be searched for the key: ${msg(e)}`)
      c.notes.push(`This folder could not be searched for the key: ${msg(e)}. Look through ${join(folder, 'logs')} before any of it is shown to anyone.`)
    }
  }
  let leftovers = { looked: true, found: [], kept: c.kept }
  if (c.there) {
    try {
      leftovers = await bounded(signal => lookForLeftovers(c, effectsUntil(effects, signal)), 2 * UNDO_LIMIT)
    } catch (e) {
      leftovers = { looked: false, found: [], kept: c.kept }
      c.say(`what is left on the second machine could not be looked at: ${msg(e)}`)
    }
  }
  const imageMade = started.some(s => s.name === 'make-image')

  const steps = records.slice(0, -1)
  const rehearsal = o.mode === 'rehearse'
    ? rehearsalVerdict({ steps, leftovers, exitCode: c.exitCode, requests: c.requests, toolSteps: STAND_IN_TOOL_STEPS, grade: c.grade, gradeError: c.gradeError, testNames: c.testNames })
    : null
  // Logs left there and a folder that was not searched need no word here: both follow a step that failed.
  const clean = steps.every(s => s.state !== 'failed' && s.undo !== 'failed') && leftovers.looked && leftovers.found.length === 0
  const graded = c.grade !== null && c.grade.verdict !== 'not graded'
  let exitCode = recordOf('refuse-early').state === 'failed' && !stopped ? 2 : clean && graded && (rehearsal?.ok ?? true) ? 0 : 1

  const last = recordOf('write-summary')
  const summaryPath = join(folder, 'summary.md')
  const minutes = ms => Math.round(ms / MIN * 10) / 10
  try {
    const text = summaryPage({
      mode: o.mode, steps, facts: c.facts, grade: c.grade, gradeError: c.gradeError, baseline: JSON.parse(repoFile('../baseline.json')), rehearsal,
      leftovers: { ...leftovers, commands: imageMade ? cmd.leftoverCommands({ image: c.names.image }) : [] },
      dropped: c.dropped, notes: c.notes, newFiles: c.before !== null && c.after !== null ? lines(c.after).filter(l => !new Set(lines(c.before)).has(l)) : null,
      minutes: { task: minutes(recordOf('run-task').ms), whole: minutes(performance.now() - began) }, key: c.key,
    })
    await within(SHORT, NO_END, () => effects.writeLocal(summaryPath, text))
    last.state = 'done'
    c.say(`summary: ${summaryPath}`)
  } catch (e) {
    last.state = 'failed'
    last.fault = cmd.redact(msg(e), c.key)
    c.say(`the summary could not be written: ${last.fault}`)
    if (exitCode === 0) exitCode = 1
  }
  return { exitCode, steps: records, summaryPath }
}
