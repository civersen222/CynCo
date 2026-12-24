/**
 * engine/daemon/serviceWatch.ts: the daemon starts one of CynCo's logon services again when it stops answering.
 *
 * Each service is a Task Scheduler task that starts at the logon. Task Scheduler starts a task again only when it
 * could not be started, never for a program that ended, so a service that died stayed down until the next logon: the
 * embedding server for a day from 2026-12-04 and for two from 2026-12-12 (F330), the phone engine from 2026-12-22 at
 * 17:29 until somebody looked the next afternoon (F343). This is the one machine both watches run on; what each looks
 * at and its words are `embedWatch.ts` and `engineWatch.ts`.
 *
 * Every LOOK_MS the watch asks whether the service answers. Two looks in a row without an answer, and it runs
 * `scripts/cynco-services.ps1 start <name> -UnlessStopped`, the one place that starts services: within a minute of the
 * death. A service that was stopped on purpose is left alone (the script reads that from the task's last result). A
 * start gets a minute to show itself; MAX_STARTS starts without ten steady minutes between them, and the watch gives up:
 * one line in the daemon's log and one page on the phone, repeated once a day while the service stays down. It tries
 * again only after the service has held for ten minutes, however it came back.
 *
 * It ends no process. A service whose process runs and does not answer is named to the owner after ten minutes.
 * It runs on its own timer, because a mission run holds the daemon's tick for as long as it lasts, and it goes on under
 * a pause and under the integrity latch: neither service is an unattended run, and the services script starts both
 * under the latch as well. A daemon that is not running watches nothing.
 */
import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** How often a service is asked. */
export const LOOK_MS = 20_000
/** Looks in a row without an answer before anything is done: a busy PC misses one. */
const DOWN_LOOKS = 2
/** How long a start has to show itself: the embedding model loads in 1 to 10 seconds, a cold engine binds in about as long. */
const START_GRACE_MS = 60_000
/** Starts without STEADY_MS of answers in between before the watch gives up. */
export const MAX_STARTS = 3
export const STEADY_MS = 10 * 60_000
/** How long a process that runs may stay silent before the owner is told. */
export const SILENT_MS = 10 * 60_000
/** How often a service that was stopped on purpose is asked about, and how often a page that was not taken is tried again. */
const RARE_MS = 5 * 60_000
const DAY_MS = 24 * 60 * 60_000

/** One of the services of `scripts/cynco-services.ps1`, and the words its watch uses. */
export type WatchedService = {
  /** Its short name in the services script, which is also the start of that script's answer line. */
  name: 'embed' | 'engine'
  /** What starts every line the watch writes: `[embed-watch]`. */
  tag: string
  /** What it is, as a sentence's subject: "the embedding server at http://127.0.0.1:9165". */
  what: string
  pageTitle: string
  /** Its key in the daemon's record of pages sent (`daemon-paged.json`). */
  pagedKey: string
  /** What the owner is without while it is down, for the page: a sentence. */
  without: string
  /** The same for the log's GIVING UP line: a sentence that ends "until then." */
  untilThen: string
  /** Its log, as the page names it. */
  logFile: string
}

export type ServiceWatchDeps = {
  /** Does the service give any HTTP answer. */
  answers: () => Promise<boolean>
  /** Runs the services script; resolves with what it printed. */
  start: () => Promise<string>
  publish: (p: { title: string; message: string }) => Promise<boolean>
  now: () => number
  /** When each page was last sent: the daemon's one record, shared with housekeeping. */
  lastPaged: Map<string, number>
  save?: (lastPaged: Map<string, number>) => void
  log?: (line: string) => void
  /** Called when the script says it started the service: when it was first found silent, when it was started, and what the script said after "started". */
  onStarted?: (e: { downSince: number; at: number; said: string }) => void
}

export function createServiceWatch(svc: WatchedService, deps: ServiceWatchDeps): { look: () => Promise<void> } {
  const log = deps.log ?? ((l: string) => console.log(l))
  const script = `scripts\\cynco-services.ps1`
  let misses = 0
  /** When the service was first found silent, and when it first answered after that. */
  let downSince: number | null = null
  let upSince: number | null = null
  let starts = 0
  let holdUntil = 0
  let gaveUp: string | null = null
  let saidHeld = false
  let saidSilent = false
  let off = false
  let looking = false

  /** One page a day about a service that is down, however often this is called; one that was not taken is tried again. */
  async function tell(why: string): Promise<void> {
    const last = deps.lastPaged.get(svc.pagedKey)
    if (last !== undefined && deps.now() - last < DAY_MS) return
    let sent = false
    let unsent = 'ntfy did not take it'
    try { sent = await deps.publish({ title: svc.pageTitle, message: `${why}. ${svc.without} On the PC: ${script} status ${svc.name}, and its log, ${svc.logFile}.` }) } catch (e) { unsent = e instanceof Error ? e.message : String(e) }
    if (sent) {
      deps.lastPaged.set(svc.pagedKey, deps.now())
      deps.save?.(deps.lastPaged)
    } else {
      log(`${svc.tag} the page about ${svc.what} was not sent (${unsent}); tried again in ${RARE_MS / 60_000} minutes`)
      holdUntil = deps.now() + RARE_MS
    }
  }

  async function giveUp(why: string): Promise<void> {
    if (gaveUp === null) log(`${svc.tag} GIVING UP: ${why}. ${svc.untilThen}`)
    gaveUp = why
    await tell(why)
  }

  async function look(): Promise<void> {
    if (off || looking) return
    looking = true
    try {
      const up = await deps.answers()
      const now = deps.now()
      if (up) {
        if (downSince !== null && misses >= DOWN_LOOKS) log(`${svc.tag} ${svc.what} answers again, ${Math.round((now - downSince) / 1000)} s after it was first found silent`)
        misses = 0; downSince = null; saidHeld = false; saidSilent = false; holdUntil = 0
        upSince ??= now
        if (now - upSince >= STEADY_MS) { starts = 0; gaveUp = null }
        return
      }
      upSince = null
      downSince ??= now
      misses++
      if (misses < DOWN_LOOKS || now < holdUntil) return
      if (gaveUp !== null) return await giveUp(gaveUp)
      if (starts >= MAX_STARTS) return await giveUp(`${svc.what} stopped answering, and ${MAX_STARTS} starts did not bring it back for good; start it with ${script} start ${svc.name} once its log says what is wrong`)
      const silentS = Math.round((now - downSince) / 1000)
      let said: string
      try { said = await deps.start() } catch (e) {
        starts++
        holdUntil = now + START_GRACE_MS
        log(`${svc.tag} ${svc.what} has not answered for ${silentS} s and could not be started (${e instanceof Error ? e.message : String(e)}) (start ${starts} of ${MAX_STARTS})`)
        return
      }
      const mine = `${svc.name}: `
      const line = said.split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith(mine)).pop()?.slice(mine.length) ?? `no answer from the services script: ${said.trim().slice(0, 200)}`
      if (line.startsWith('left stopped')) {
        if (!saidHeld) log(`${svc.tag} ${svc.what} is down and is ${line}; it is not started until somebody starts it`)
        saidHeld = true
        holdUntil = now + RARE_MS
      } else if (line.includes('not registered')) {
        off = true
        log(`${svc.tag} off: ${svc.what} does not answer, and its task is not registered on this PC (${script} register ${svc.name})`)
      } else if (line.startsWith('already running')) {
        // It is asked about again: a process that ends after all is started then.
        const told = now - downSince >= SILENT_MS
        holdUntil = now + (told ? RARE_MS : START_GRACE_MS)
        if (told) {
          // Another process in the service's place is not what `stop` ends, and a start by hand would start beside it.
          const why = line.includes('in its place')
            ? `${svc.what} does not answer, and ${line.slice(line.indexOf('):') + 2).trim()} (${line.slice(line.indexOf('(') + 1, line.indexOf(')'))}); nothing is started beside it: end that process if it should not be there, and the watch starts the service`
            : `${svc.what} does not answer, and its process is ${line}; start it again with ${script} stop ${svc.name}, then ${script} start ${svc.name}`
          if (!saidSilent) log(`${svc.tag} ${why}`)
          saidSilent = true
          await tell(why)
        }
      } else {
        starts++
        holdUntil = now + START_GRACE_MS
        // "started", or "started (its program had ended with exit code 1)": what the script read of the task's last run.
        const started = line === 'started' || line.startsWith('started ')
        log(`${svc.tag} ${svc.what} has not answered for ${silentS} s: ${started ? `started it again${line.slice('started'.length)}` : line} (start ${starts} of ${MAX_STARTS})`)
        if (started) deps.onStarted?.({ downSince, at: now, said: line.slice('started'.length).trim() })
      }
    } finally {
      looking = false
    }
  }
  return { look }
}

/** Any HTTP answer at all: llama-server says 503 while it loads its model, and that server is not down. */
export async function answersAt(url: string): Promise<boolean> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000) })
    await r.arrayBuffer()
    return true
  } catch {
    return false // refused, reset or silent for 5 s: no answer
  }
}

const SERVICES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'cynco-services.ps1')

export function serviceStartArgs(name: WatchedService['name'], script = SERVICES): string[] {
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, 'start', name, '-UnlessStopped']
}

/** Runs the services script's guarded start for `name`; resolves with what it printed. */
export function runServices(name: WatchedService['name']): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('powershell', serviceStartArgs(name), { timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().split(/\r?\n/)[0]))
      else resolve(String(stdout))
    })
  })
}

/** A watch on its own timer, with one line saying what it watches. */
export function startServiceTimer(svc: WatchedService, watch: { look: () => Promise<void> }, log: (line: string) => void): { stop: () => void } {
  const timer = setInterval(() => { void watch.look().catch(e => log(`${svc.tag} a look failed: ${e instanceof Error ? e.message : String(e)}`)) }, LOOK_MS)
  log(`${svc.tag} watching ${svc.what} every ${LOOK_MS / 1000} s`)
  return { stop: () => clearInterval(timer) }
}
