/**
 * engine/daemon/embedWatch.ts: the daemon starts the embedding server again when it stops answering (F330).
 *
 * The server is a logon task of its own ("CynCo embed server", `scripts/run-embed-server.cmd`), shared by every engine
 * of this user. Task Scheduler starts a task again only when it could not be started, never for a program that ended,
 * so a server that died stayed down until the next logon: for a day from 2026-12-04, and for two from 2026-12-12.
 *
 * The watch itself is `serviceWatch.ts`, which the phone engine's watch shares (`engineWatch.ts`): two looks in a row
 * without an answer from the server's `/health`, and `scripts/cynco-services.ps1 start embed -UnlessStopped` is run; a
 * stop on purpose is left alone; three starts that do not hold, and it gives up with one line and one page a day.
 * Here are what it looks at and its words. A daemon that is not running watches nothing; the chat says so then, as
 * before (F215).
 */
import {
  answersAt, createServiceWatch, runServices, serviceStartArgs, startServiceTimer, type ServiceWatchDeps, type WatchedService,
} from './serviceWatch.js'

export { LOOK_MS, MAX_STARTS, SILENT_MS, STEADY_MS } from './serviceWatch.js'

export const EMBED_PAGE_TITLE = 'CynCo: the embedding server is down'

const embedService = (url: string): WatchedService => ({
  name: 'embed',
  tag: '[embed-watch]',
  what: `the embedding server at ${url}`,
  pageTitle: EMBED_PAGE_TITLE,
  pagedKey: 'embed-server',
  without: 'Searches go by keywords until it is back.',
  untilThen: 'Semantic search is off until then.',
  logFile: '.cynco\\embed-server.log',
})

export type EmbedWatchDeps = ServiceWatchDeps & { url: string }

export function createEmbedWatch(deps: EmbedWatchDeps): { look: () => Promise<void> } {
  return createServiceWatch(embedService(deps.url), deps)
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
export const healthAnswers = (url: string): Promise<boolean> => answersAt(`${url}/health`)

export const startArgs = (script?: string): string[] => serviceStartArgs('embed', script)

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
  const watch = createEmbedWatch({ url, answers: () => healthAnswers(url), start: o.start ?? (() => runServices('embed')), publish: o.publish, now: () => Date.now(), lastPaged: o.lastPaged, save: o.save, log })
  return startServiceTimer(embedService(url), watch, log)
}
