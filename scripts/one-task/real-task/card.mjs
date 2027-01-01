// The graphics card and the model server of a real task run (scripts/one-task/real-task.mjs), made of the pieces the
// qualification command uses: `takeCard` (scripts/cynco-qualify.mjs) for the claim in gpu-busy.json, the kill-on-close
// job, and the engine's own start (`bootstrapProvider`) on the named profile, eagerly.
//
// Nothing here can be tried on the owner's PC without the card: the tests run it with a double for every dependency,
// and the first real start is the real run, on the owner's word. It is imported only when a real run is asked for; a
// rehearsal never loads this file.
//
// The claim is the run's own (task `leaderboard-task`, forty minutes). While it stands, the live engine waits for the
// card instead of loading its model, so the owner's chats wait. It is given back on every way out; a claim whose
// process is gone counts for nothing.
import { formatWithOptions } from 'node:util'
import { bootstrapProvider } from '../../../engine/bootstrapProvider.js'
import { loadConfig } from '../../../engine/config.js'
import { clearGpuBusy, gpuBusyPath, readGpuBusy, writeGpuBusy } from '../../../engine/daemon/gpuBusyFile.js'
import { isGpuBusy } from '../../../engine/daemon/taskRunner.js'
import { openBaselines } from '../../../engine/integrity.js'
import { guardDir } from '../../../engine/paths.js'
import { resolveProfile } from '../../../engine/profiles/resolver.js'
import { installKillOnCloseJob } from '../../../engine/security/jobObject.js'
import { takeCard } from '../../cynco-qualify.mjs'
import { redact } from './commands.mjs'
import { portAnswers } from './remote.mjs'

/** How often the server is looked at, and how often a start that was given up is stopped again until it has ended. */
const POLL_MS = 2_000
const RETRY_MS = 1_000
const RETRIES = 25
/** How often a stop looks, at most: thirty seconds, which is longer than the process manager looks at the card before it starts a server again. */
const LOOKS = 30

/**
 * Stop the server for good. One `pm.stop()` is not enough after a crash: the process manager starts the server again
 * by itself, and while it looks at the card before that start there is no process to stop, so `stop()` comes back at
 * once and the server comes up afterwards. So it is stopped until two looks in a row found nothing running; a server
 * that was already down at the first look may be on its way back, and is looked for to the last look or until it came.
 */
async function stopForGood(pm, pauseMs) {
  let comingBack = !pm.isRunning()
  for (let look = 1, down = 0; ; look++) {
    if (pm.isRunning()) { down = 0; comingBack = false } else down++
    await pm.stop()
    if ((down >= 2 && !comingBack) || look === LOOKS) return
    await new Promise(r => setTimeout(r, pauseMs))
  }
}

/** The profile's own values must be what is started: a variable of the shell outranks a profile. */
function overridden(config, resolved, profile, port) {
  if (config.provider !== 'llama-cpp') return `profile ${profile} would run on ${config.provider}; the run needs a model that llama-server serves (is LOCALCODE_PROVIDER set in this shell?)`
  if (config.model !== resolved.model) return `LOCALCODE_MODEL in this shell names ${config.model}, and profile ${profile} names ${resolved.model}; start the run without it`
  if (config.contextLength !== resolved.context_length) return `LOCALCODE_CONTEXT_LENGTH in this shell says ${config.contextLength}, and profile ${profile} says ${resolved.context_length}; start the run without it`
  if (config.port !== port) return `the configuration names port ${config.port} and not the run's own ${port}`
  return null
}

/**
 * Take the card and start the profile's model server on the run's own port. Throws, with the card given back and
 * nothing left running, when it cannot. `signal` ends a start that is under way.
 */
export async function startModelServer({ profile = 'qwen4-nvfp4', port = 18781, claimMs = 40 * 60_000, env = process.env, signal, deps = {} } = {}) {
  // A key deps does not have is the production default; a test's deps has every key.
  const pick = (key, real) => { const v = deps[key]; return v === undefined ? real : v }
  const sayTo = pick('log', line => console.log(line))
  const shown = pick('console', console)
  const getPm = pick('processManager', () => globalThis.__llamaProcessManager)
  const bearer = () => (getPm()?.serverHeaders().Authorization ?? '').replace(/^Bearer /, '')
  const log = line => sayTo(redact(line, bearer()))

  if (await pick('portAnswers', portAnswers)(port)) throw new Error(`something already answers on port ${port} of this PC, which is the run's own; nothing was stopped`)

  // Before any variable is changed: `takeCard` asks the port the live engine's model is served on.
  const writeBusy = pick('writeBusy', info => writeGpuBusy(info, gpuBusyPath()))
  const card = await takeCard({
    profile, env, argv: pick('argv', process.argv), guard: pick('guard', guardDir(env)), port: env.LOCALCODE_PORT || '8081', now: pick('now', () => new Date()),
    readBusy: pick('readBusy', () => readGpuBusy(gpuBusyPath())),
    writeBusy: info => writeBusy({ ...info, task: 'leaderboard-task', triggerId: `leaderboard-task:${profile}`, timeoutMs: claimMs }),
    clearBusy: pick('clearBusy', () => clearGpuBusy(gpuBusyPath())),
    isGpuBusy: pick('isGpuBusy', () => isGpuBusy()),
    openBaselines: pick('openBaselines', g => openBaselines(g)),
  })
  if (!card.ok) throw new Error(card.why)

  const changed = ['LOCALCODE_PROFILE', 'LOCALCODE_PORT', 'LOCALCODE_LLAMA_LAZY', 'LOCALCODE_LLAMA_IDLE_UNLOAD_MS']
  const before = changed.map(name => [name, env[name]])
  const printed = ['log', 'warn', 'error'].map(name => [name, shown[name]])
  let released = false
  const release = () => {
    if (released) return
    released = true
    for (const [name, value] of before) { if (value === undefined) delete env[name]; else env[name] = value }
    for (const [name, print] of printed) shown[name] = print
    const note = card.release()
    if (note) sayTo(note)
  }

  let booting = null
  try {
    env.LOCALCODE_PROFILE = profile
    env.LOCALCODE_PORT = String(port)
    delete env.LOCALCODE_LLAMA_LAZY
    delete env.LOCALCODE_LLAMA_IDLE_UNLOAD_MS
    // What the engine and llama-server say goes to the run's log, for as long as the server is up.
    for (const [name] of printed) shown[name] = (...args) => log(formatWithOptions({ colors: false }, ...args))

    const job = await pick('installJob', installKillOnCloseJob)()
    log(job.installed ? 'kill-on-close job: installed' : `kill-on-close job: not installed: ${job.reason}; the run goes on`)
    // By name first: loadConfig falls back to the defaults when a named profile is not found.
    const resolved = pick('resolveProfile', resolveProfile)(profile)
    const config = pick('loadConfig', loadConfig)()
    const why = overridden(config, resolved, profile, port)
    if (why) throw new Error(why)
    if (signal?.aborted) throw signal.reason

    let settled = false
    booting = { settled: () => settled }
    const boot = Promise.resolve(pick('bootstrap', bootstrapProvider)(config)).finally(() => { settled = true })
    await new Promise((resolve, reject) => {
      boot.then(resolve, reject)
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    const pm = getPm()
    if (!pm) throw new Error('the start left no process manager to ask for the key')

    const key = bearer()
    let timer
    const ended = new Promise((resolve) => {
      timer = setInterval(() => {
        const why = !pm.isRunning() ? 'its process is gone' : bearer() !== key ? 'it was started again with another key, which the container does not have' : null
        if (why) { clearInterval(timer); resolve(`the model server ended during the run: ${why}`) }
      }, pick('pollMs', POLL_MS))
    })
    return {
      key: () => key, port, model: config.model, ended,
      stop: async () => { clearInterval(timer); await stopForGood(pm, pick('retryMs', RETRY_MS)) },
      release: () => { clearInterval(timer); release() },
    }
  } catch (e) {
    try {
      // The start cannot be called back: a server it has yet to spawn is stopped as it comes, until the start has ended.
      for (let i = 0; booting; i++) {
        const over = booting.settled()
        await getPm()?.stop()
        if (over || i === RETRIES) break
        await new Promise(r => setTimeout(r, pick('retryMs', RETRY_MS)))
      }
    } catch (stopError) {
      log(`the model server could not be stopped: ${stopError instanceof Error ? stopError.message : stopError}`)
    } finally {
      release()
    }
    throw e
  }
}
