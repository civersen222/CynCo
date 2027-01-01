// The check that runs INSIDE the clean container, with the installed release's own Bun: seed a small task, start
// the stand-in model server, run the one command line a board run would run, and judge what it did
// (docs/decisions/2026-12-05-harness-leaderboard-plan.md, "How step 1 is checked").
//
//   /opt/hlb/community/cynco/bin/bun --no-install /opt/cynco-check/container-check.mjs
//
// It is started by the image that scripts/one-task/Dockerfile makes, and that by
// scripts/one-task/run-container-check.mjs; it refuses anywhere but Linux. It writes check-result.json,
// check-summary.md and requests.jsonl beside the run's own logs in /logs/agent, and exits 0 or 1.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { summaryMarkdown, verdict } from './evaluate.mjs'
import { bunFlags } from './launcher.mjs'
import { replySteps, startStandIn } from './stand-in-server.mjs'

const INSTALL = '/opt/hlb/community/cynco'
const FOLDER = '/app'
const LOGS = '/logs/agent'
const HOME_OF_CYNCO = '/tmp/cynco-home'
const TASK_FILE = '/tmp/hlb-cynco-task.md'
const METER_PORT = 8787
const EMBED_PORT = 11434
// A word that only says what it is: the run's output is searched for it.
const KEY = 'dummy-key-of-the-container-check'
/** Well over the two minutes the Bash tool gives a call that does not come back. */
const RUN_LIMIT_MS = 240_000

export const TASK = 'Make made-by-bash.txt with the shell, find the word "heliotrope" in notes.txt, write it to answer.txt, '
  + 'and start the background process.'

/**
 * Two files a task's repository may hold and the harness must not read. In the run's own folder a harness that
 * reads them asks the meter for a path it must not, or leaves preloaded.txt behind. The first of these shows only
 * while the engine asks for embeddings at all, so what proves the launcher's flags is `tryTraps`.
 */
export const TRAPS = {
  '.env': `LOCALCODE_EMBED_BASE_URL=http://127.0.0.1:${METER_PORT}/read-from-the-task-folder\n`,
  'bunfig.toml': 'preload = ["./preload.js"]\n',
  'preload.js': 'require("fs").writeFileSync("preloaded.txt", "the task folder\'s bunfig.toml was read")\n',
}

/** What the task's folder holds before the run. */
export const SEEDED = {
  'notes.txt': 'rose\nheliotrope\nviolet\n',
  'src/flowers.py': 'def flower():\n    return "heliotrope"\n',
  ...TRAPS,
}

/** The script's Grep step, and what ripgrep answers for the word in notes.txt: a single file is not named. */
export const GREP = { step: 1, line: '2:heliotrope' }

/** What the script writes there. */
export const WRITTEN = { 'made-by-bash.txt': 'made by bash', 'answer.txt': 'heliotrope' }

export const BACKGROUND = 'sleep 300'
/** The script's step that starts the background process (`replySteps`). */
export const BACKGROUND_STEP = 3

/** The run command in the board's shape: one shell line, the task from a file, the output to files, no pipe. */
export function runCommand({ install, taskFile, logs }) {
  return `${install}/cynco-one-task --transcript ${logs}/cynco-transcript.jsonl < ${taskFile} > ${logs}/cynco.stdout.log 2> ${logs}/cynco.stderr.log`
}

/** The environment of the run: what the board fills in, as CynCo's variables. */
export function runEnv({ port, key }) {
  return {
    LOCALCODE_PROVIDER: 'openai-compat',
    LOCALCODE_BASE_URL: `http://127.0.0.1:${port}/v1`,
    // A name the capability table knows: one it does not know is refused unless a profile states what it can do.
    LOCALCODE_MODEL: 'qwen3.8-27b',
    LOCALCODE_API_KEY: key,
    LOCALCODE_CONTEXT_LENGTH: '262144',
    LOCALCODE_MAX_OUTPUT_TOKENS: '65536',
    LOCALCODE_TEMPERATURE: '1',
    CYNCO_HOME: HOME_OF_CYNCO,
  }
}

/**
 * What a Bun started with `flags` takes from a folder that holds the traps: whether the `.env`'s variable is set and
 * whether the `bunfig.toml`'s preload ran. Null when the probe did not answer. `dir` is made here, for this one try.
 */
export function tryTraps(bun, flags, dir) {
  const folder = join(dir, 'folder')
  mkdirSync(folder, { recursive: true })
  for (const [path, text] of Object.entries(TRAPS)) writeFileSync(join(folder, path), text)
  const probe = join(dir, 'probe.mjs')
  writeFileSync(probe, 'console.log("probe", JSON.stringify({ env: process.env.LOCALCODE_EMBED_BASE_URL !== undefined }))\n')
  const { LOCALCODE_EMBED_BASE_URL: _not, ...env } = process.env
  const r = spawnSync(bun, [...flags, probe], { cwd: folder, env, encoding: 'utf8', timeout: 20_000, windowsHide: true })
  const said = /^probe (.*)$/m.exec(r.stdout ?? '')
  if (r.status !== 0 || !said) {
    console.error(`[check] the trap probe did not answer (${r.error?.message ?? `exit ${r.status}`}): ${r.stderr ?? ''}`)
    return null
  }
  return { ...JSON.parse(said[1]), preloaded: existsSync(join(folder, 'preloaded.txt')) }
}

/** Every file under `dir` as path to text; a folder with nothing in it as `name/` to ''. */
export function readFolder(dir, prefix = '') {
  const out = {}
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = `${prefix}${e.name}`
    if (!e.isDirectory()) {
      out[path] = e.isFile() ? readFileSync(join(dir, e.name), 'utf8') : '(not a plain file)'
      continue
    }
    const inside = readFolder(join(dir, e.name), `${path}/`)
    if (Object.keys(inside).length === 0) out[`${path}/`] = ''
    Object.assign(out, inside)
  }
  return out
}

/** One process from the text of its /proc/<pid>/stat and cmdline. The name in `stat` may hold spaces and brackets. */
export function parseProcess(pid, stat, cmdline) {
  const state = stat.slice(stat.lastIndexOf(')') + 2)[0]
  const name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'))
  return { pid, state, command: cmdline.split('\0').filter(Boolean).join(' ') || `[${name}]` }
}

/** What a run left: the processes that were not there before it, without those that have ended and wait to be collected. */
export function leftBehind(before, after) {
  const known = new Set(before.map(p => p.pid))
  return after.filter(p => !known.has(p.pid) && p.state !== 'Z')
}

/** The processes of this container now. */
function processes() {
  const out = []
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try {
      out.push(parseProcess(Number(name), readFileSync(`/proc/${name}/stat`, 'utf8'), readFileSync(`/proc/${name}/cmdline`, 'utf8')))
    } catch (e) {
      // It ended between the listing and the read: then it is not one of those left.
      if (e.code !== 'ENOENT' && e.code !== 'ESRCH') throw e
    }
  }
  return out
}

const textAt = (path) => existsSync(path) ? readFileSync(path, 'utf8') : ''

/** Run the command line in the task's folder; null when it was ended by a signal or at the limit. */
function runOnce(command, env) {
  return new Promise((done) => {
    // A group of its own, so that the limit ends all of it, as the board ends a run's whole tree.
    const child = spawn('sh', ['-c', command], { cwd: FOLDER, env, stdio: 'ignore', detached: true })
    const limit = setTimeout(() => {
      console.error(`[check] the run did not end in ${RUN_LIMIT_MS / 1000} s and was stopped`)
      process.kill(-child.pid, 'SIGKILL')
    }, RUN_LIMIT_MS)
    child.once('error', (e) => { clearTimeout(limit); console.error(`[check] the run did not start: ${e.message}`); done(null) })
    child.once('exit', (code) => { clearTimeout(limit); done(code) })
  })
}

async function main() {
  if (process.platform !== 'linux') {
    console.error(`[check] refused: this runs inside the container that run-container-check.mjs starts, and this is ${process.platform}`)
    return 2
  }
  for (const [path, text] of Object.entries(SEEDED)) {
    mkdirSync(join(FOLDER, path, '..'), { recursive: true })
    writeFileSync(join(FOLDER, path), text)
  }
  mkdirSync(LOGS, { recursive: true })
  writeFileSync(TASK_FILE, `${TASK}\n`)
  const steps = replySteps({
    makeFile: 'printf "made by bash\\n" > made-by-bash.txt',
    word: 'heliotrope', grepPath: `${FOLDER}/notes.txt`,
    writePath: `${FOLDER}/answer.txt`, writeText: 'heliotrope\n',
    background: `${BACKGROUND} &`,
  })
  const bun = `${INSTALL}/bin/bun`
  const traps = { bare: tryTraps(bun, [], '/tmp/cynco-traps-bare'), launcher: tryTraps(bun, bunFlags(INSTALL), '/tmp/cynco-traps-launcher') }
  const standIn = await startStandIn({ key: KEY, steps, port: METER_PORT, embedPort: EMBED_PORT, recordPath: join(LOGS, 'requests.jsonl') })

  const before = processes()
  const startedAt = Date.now()
  const command = runCommand({ install: INSTALL, taskFile: TASK_FILE, logs: LOGS })
  console.log(`[check] ${command}`)
  const exitCode = await runOnce(command, { PATH: process.env.PATH, HOME: process.env.HOME ?? '/root', ...runEnv({ port: METER_PORT, key: KEY }) })
  const runMs = Date.now() - startedAt
  // A second for what the run ended as it exited to be gone; what is there after it was left.
  await new Promise(r => setTimeout(r, 1000))
  const leftover = leftBehind(before, processes())
  await standIn.close()

  const baseline = JSON.parse(readFileSync(new URL('./baseline.json', import.meta.url), 'utf8'))
  const { result, differences, code } = verdict({
    requests: standIn.requests, transcriptText: textAt(join(LOGS, 'cynco-transcript.jsonl')),
    folder: readFolder(FOLDER), expected: { ...SEEDED, ...WRITTEN },
    leftover, background: BACKGROUND, backgroundStep: BACKGROUND_STEP, exitCode, grep: GREP, traps,
    output: { stdout: textAt(join(LOGS, 'cynco.stdout.log')), stderr: textAt(join(LOGS, 'cynco.stderr.log')) },
    home: existsSync(HOME_OF_CYNCO) ? readFolder(HOME_OF_CYNCO) : null,
    key: KEY, task: TASK,
  }, baseline)
  result.noted.runMs = runMs
  const summary = summaryMarkdown(result, differences)
  writeFileSync(join(LOGS, 'check-result.json'), `${JSON.stringify({ passed: code === 0, ...result, differences }, null, 2)}\n`)
  writeFileSync(join(LOGS, 'check-summary.md'), summary)
  console.log(summary)
  return code
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => process.exit(code), (e) => {
    console.error(`[check] failed: ${e.stack ?? e}`)
    process.exit(1)
  })
}
