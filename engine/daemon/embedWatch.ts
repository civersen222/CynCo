/**
 * engine/daemon/embedWatch.ts: the daemon starts the embedding server again when it stops answering (F330).
 *
 * The server is a logon task of its own ("CynCo embed server", `scripts/run-embed-server.cmd`), shared by every engine
 * of this user. Task Scheduler starts a task again only when it could not be started, never for a program that ended,
 * so a server that died stayed down until the next logon: for a day from 2026-12-04, and for two from 2026-12-12.
 *
 * Every LOOK_MS the watch asks the server's `/health`. Two looks in a row without an answer, and it runs
 * `scripts/cynco-services.ps1 start embed -UnlessStopped`, the one place that starts services: within a minute of the
 * death. A server that was stopped on purpose is left alone (the script reads that from the task's last result). A
 * start gets a minute to show itself; MAX_STARTS starts without ten steady minutes between them, and the watch gives up:
 * one line in the daemon's log and one page on the phone, repeated once a day while the server stays down. It tries
 * again only after the server has held for ten minutes, however it came back.
 *
 * It ends no process. A server whose process runs and does not answer is named to the owner after ten minutes.
 * It runs on its own timer, because a mission run holds the daemon's tick for as long as it lasts, and it goes on under
 * a pause and under the integrity latch: the embedding server is no unattended run, and the services script starts it
 * under the latch as well. A daemon that is not running watches nothing; the chat says so then, as before (F215).
 */
import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** How often the server is asked. */
export const LOOK_MS = 20_000
/** Looks in a row without an answer before anything is done: a busy PC misses one. */
const DOWN_LOOKS = 2
/** How long a start has to show itself: the model loads in 1 to 10 seconds (10 at a logon, with the disk cold). */
const START_GRACE_MS = 60_000
/** Starts without STEADY_MS of answers in between before the watch gives up. */
export const MAX_STARTS = 3
export const STEADY_MS = 10 * 60_000
/** How long a process that runs may stay silent before the owner is told. */
export const SILENT_MS = 10 * 60_000
/** How often a server that was stopped on purpose is asked about, and how often a page that was not taken is tried again. */
const RARE_MS = 5 * 60_000
const DAY_MS = 24 * 60 * 60_000

export const EMBED_PAGE_TITLE = 'CynCo: the embedding server is down'
/** Its key in the daemon's record of pages sent (`daemon-paged.json`). */
const PAGED_KEY = 'embed-server'

export type EmbedWatchDeps = {
  url: string
  /** Does the server give any HTTP answer. */
  answers: () => Promise<boolean>
  /** Runs the services script; resolves with what it printed. */
  start: () => Promise<string>
  publish: (p: { title: string; message: string }) => Promise<boolean>
  now: () => number
  /** When each page was last sent: the daemon's one record, shared with housekeeping. */
  lastPaged: Map<string, number>
  save?: (lastPaged: Map<string, number>) => void
  log?: (line: string) => void
}

export function createEmbedWatch(deps: EmbedWatchDeps): { look: () => Promise<void> } {
  const log = deps.log ?? ((l: string) => console.log(l))
  const server = `the embedding server at ${deps.url}`
  let misses = 0
  /** When the server was first found silent, and when it first answered after that. */
  let downSince: number | null = null
  let upSince: number | null = null
  let starts = 0
  let holdUntil = 0
  let gaveUp: string | null = null
  let saidHeld = false
  let saidSilent = false
  let off = false
  let looking = false

  /** One page a day about a server that is down, however often this is called; one that was not taken is tried again. */
  async function tell(why: string): Promise<void> {
    const last = deps.lastPaged.get(PAGED_KEY)
    if (last !== undefined && deps.now() - last < DAY_MS) return
    let sent = false
    let unsent = 'ntfy did not take it'
    try { sent = await deps.publish({ title: EMBED_PAGE_TITLE, message: `${why}. Searches go by keywords until it is back. On the PC: scripts\\cynco-services.ps1 status embed, and its log, .cynco\\embed-server.log.` }) } catch (e) { unsent = e instanceof Error ? e.message : String(e) }
    if (sent) {
      deps.lastPaged.set(PAGED_KEY, deps.now())
      deps.save?.(deps.lastPaged)
    } else {
      log(`[embed-watch] the page about ${server} was not sent (${unsent}); tried again in ${RARE_MS / 60_000} minutes`)
      holdUntil = deps.now() + RARE_MS
    }
  }

  async function giveUp(why: string): Promise<void> {
    if (gaveUp === null) log(`[embed-watch] GIVING UP: ${why}. Semantic search is off until then.`)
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
        if (downSince !== null && misses >= DOWN_LOOKS) log(`[embed-watch] ${server} answers again, ${Math.round((now - downSince) / 1000)} s after it was first found silent`)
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
      if (starts >= MAX_STARTS) return await giveUp(`${server} stopped answering, and ${MAX_STARTS} starts did not bring it back for good; start it with scripts\\cynco-services.ps1 start embed once its log says what is wrong`)
      const silentS = Math.round((now - downSince) / 1000)
      let said: string
      try { said = await deps.start() } catch (e) {
        starts++
        holdUntil = now + START_GRACE_MS
        log(`[embed-watch] ${server} has not answered for ${silentS} s and could not be started (${e instanceof Error ? e.message : String(e)}) (start ${starts} of ${MAX_STARTS})`)
        return
      }
      const line = said.split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith('embed: ')).pop()?.slice('embed: '.length) ?? `no answer from the services script: ${said.trim().slice(0, 200)}`
      if (line.startsWith('left stopped')) {
        if (!saidHeld) log(`[embed-watch] ${server} is down and is ${line}; it is not started until somebody starts it`)
        saidHeld = true
        holdUntil = now + RARE_MS
      } else if (line.includes('not registered')) {
        off = true
        log(`[embed-watch] off: ${server} does not answer, and its task is not registered on this PC (scripts\\cynco-services.ps1 register embed)`)
      } else if (line.startsWith('already running')) {
        // It is asked about again: a process that ends after all is started then.
        const told = now - downSince >= SILENT_MS
        holdUntil = now + (told ? RARE_MS : START_GRACE_MS)
        if (told) {
          const why = `${server} does not answer, and its process is ${line}; start it again with scripts\\cynco-services.ps1 stop embed, then scripts\\cynco-services.ps1 start embed`
          if (!saidSilent) log(`[embed-watch] ${why}`)
          saidSilent = true
          await tell(why)
        }
      } else {
        starts++
        holdUntil = now + START_GRACE_MS
        log(`[embed-watch] ${server} has not answered for ${silentS} s: ${line === 'started' ? 'started it again' : line} (start ${starts} of ${MAX_STARTS})`)
      }
    } finally {
      looking = false
    }
  }
  return { look }
}

/** The port of the logon task's server (`scripts/run-embed-server.cmd`). */
const SERVICE_PORT = 9165

/**
 * The server the watch looks at: CynCo's own, when the environment names it as the embedding server of this PC; null
 * otherwise. Another server on this PC (Ollama, an app's) is not brought back by starting CynCo's. `port` is a trial's.
 */
export function embedWatchUrl(env: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform, port = SERVICE_PORT): string | null {
  if (platform !== 'win32') return null
  try {
    const u = new URL(env.LOCALCODE_EMBED_BASE_URL ?? '')
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) && u.port === String(port) ? u.origin : null
  } catch {
    return null // unset, or not an address: nothing names a server on this PC
  }
}

/** Any HTTP answer at all: llama-server says 503 while it loads its model, and that server is not down. */
export async function healthAnswers(url: string): Promise<boolean> {
  try {
    const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) })
    await r.arrayBuffer()
    return true
  } catch {
    return false // refused, reset or silent for 5 s: no answer
  }
}

const SERVICES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'cynco-services.ps1')

export function startArgs(script = SERVICES): string[] {
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, 'start', 'embed', '-UnlessStopped']
}

function runServices(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('powershell', startArgs(), { timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().split(/\r?\n/)[0]))
      else resolve(String(stdout))
    })
  })
}

/** Starts the watch on its own timer; null when there is nothing on this PC to watch, which the log says. */
export function startEmbedWatch(o: {
  env: Record<string, string | undefined>
  publish: EmbedWatchDeps['publish']
  lastPaged: Map<string, number>
  save?: EmbedWatchDeps['save']
  platform?: NodeJS.Platform
  log?: (line: string) => void
  /** For a trial beside the live service: another port, and how the server there is started. */
  port?: number
  start?: () => Promise<string>
}): { stop: () => void } | null {
  const log = o.log ?? ((l: string) => console.log(l))
  const url = embedWatchUrl(o.env, o.platform, o.port)
  if (url === null) {
    log('[embed-watch] off: LOCALCODE_EMBED_BASE_URL does not name CynCo\'s own embedding server on this PC')
    return null
  }
  const watch = createEmbedWatch({ url, answers: () => healthAnswers(url), start: o.start ?? runServices, publish: o.publish, now: () => Date.now(), lastPaged: o.lastPaged, save: o.save, log })
  const timer = setInterval(() => { void watch.look().catch(e => log(`[embed-watch] a look failed: ${e instanceof Error ? e.message : String(e)}`)) }, LOOK_MS)
  log(`[embed-watch] watching the embedding server at ${url} every ${LOOK_MS / 1000} s`)
  return { stop: () => clearInterval(timer) }
}
