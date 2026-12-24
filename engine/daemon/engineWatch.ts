/**
 * engine/daemon/engineWatch.ts: the daemon starts the phone engine again when it has ended and nobody stopped it (F343).
 *
 * The phone engine is the logon task "CynCo headless engine" (`scripts/run-headless-engine.cmd`): it serves the
 * dashboard at the desk and on the phone. On 2026-12-22 at 17:29:17 its program ended with exit code 1, ten minutes
 * after a chat turn, with no last line in its log and no stop asked of its task. Task Scheduler does not start a task
 * again for an exit code (F330), so nothing answered until somebody looked, the next afternoon.
 *
 * The watch is `serviceWatch.ts`, the one that brought the embedding server back: two looks in a row without any
 * answer from the dashboard of the phone engine's seat, and `scripts/cynco-services.ps1 start engine -UnlessStopped`
 * is run. What keeps it from a start nobody wants is the script's, and what the script cannot establish is a no:
 * - a stop on purpose holds: a mission dispatch that finds the engine running, the desk engine's take-over and
 *   `stop engine` end the engine through its task, which Task Scheduler remembers, and the script leaves such a task
 *   alone, as it does one whose last result it cannot read;
 * - an engine that runs is never started beside: the phone engine's own process, a task Task Scheduler calls running,
 *   or any other engine of this user (a mission's, one started by hand, wherever it listens) reads "already running";
 *   silent for ten minutes, the owner is told, and nothing is ended;
 * - a task that is disabled or not registered is left.
 * Whatever answers on the dashboard's port counts as up: a mission's engine and the desk engine serve it too.
 *
 * An outage it ends leaves one system notice with when the engine stopped answering, when it was started and what the
 * script read of the task's last run, because an engine ended from outside writes no last line and its log has no
 * times. A later start in the same outage renews it; once the owner has marked it seen, the next start gets its own.
 * The notice says what is known: an exit code, not a cause.
 *
 * Switched off with `LOCALCODE_ENGINE_WATCH=off` in the daemon's environment; off by itself anywhere but Windows, and
 * for a daemon that is not beside the phone engine (another bridge port or another CynCo home: a trial must never
 * start the owner's engine). Not covered: a desk engine that was ended hard leaves the phone engine stopped on
 * purpose, as before (`engine/power/CLAUDE.md`), and a daemon that is not running watches nothing.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { dashboardUrlOf } from '../night/gate.js'
import { postNotice, type NoticeInput } from '../notices.js'
import { cyncoHome } from '../paths.js'
import { inPhoneEnginesSeat } from '../power/siblingEngine.js'
import {
  answersAt, createServiceWatch, runServices, serviceStartArgs, startServiceTimer, type ServiceWatchDeps, type WatchedService,
} from './serviceWatch.js'

export const ENGINE_PAGE_TITLE = 'CynCo: the engine behind the dashboard is down'

const engineService = (url: string): WatchedService => ({
  name: 'engine',
  tag: '[engine-watch]',
  what: `the engine behind the dashboard at ${url}`,
  pageTitle: ENGINE_PAGE_TITLE,
  pagedKey: 'phone-engine',
  without: 'The dashboard and the phone get no answer until it is back.',
  untilThen: 'The dashboard and the phone get no answer until then.',
  logFile: '.cynco\\engine-headless.log',
})

const utc = (ms: number): string => new Date(ms).toISOString()

/**
 * What the owner is told about a start: one notice an outage, named after the minute the engine went silent
 * (`named: 'outage'`), or one for this start alone, named after its own minute (`'start'`). It says what is known,
 * which is when, and the exit code when the script read one; why the engine ended is not known here, and not claimed.
 */
export function engineEndedNotice(e: { downSince: number; at: number; said: string }, named: 'outage' | 'start' = 'outage'): NoticeInput {
  const when = (ms: number): string => `${utc(ms).slice(0, 10)} ${utc(ms).slice(11, 16)} UTC`
  const minute = utc(named === 'outage' ? e.downSince : e.at)
  return {
    id: `engine-ended-${minute.slice(0, 10).replace(/-/g, '')}-${minute.slice(11, 16).replace(':', '')}`,
    from: 'engine watch',
    title: 'CynCo\'s engine stopped answering and was started again',
    body: [
      `The engine that serves the dashboard and the phone stopped answering at about ${when(e.downSince)}. Its task had not been ended on purpose and no engine was running, so the daemon started it again at ${when(e.at)}${e.said ? ` ${e.said}` : ''}.`,
      'A chat turn that was running when it ended is lost; the chats themselves are kept, and the model loads again at the next message.',
      'What ended it is not established here. Exit code 1 with nothing from the engine itself at the end of its log is what a program ended from outside leaves; exit code 0 is an engine that was asked to quit. Task Scheduler\'s history of the task "CynCo headless engine" has the second it ended, and an engine that was started with no window leaves that second and its exit code in the last line of its log as well (F350); a session can read both, and the engine\'s log, .cynco\\engine-headless.log, for what it was doing before.',
    ].join('\n\n'),
  }
}

export type EngineWatchDeps = Omit<ServiceWatchDeps, 'onStarted'> & { url: string; /** The CynCo home the notice is kept in. */ home: string }

export function createEngineWatch(deps: EngineWatchDeps): { look: () => Promise<void> } {
  const svc = engineService(deps.url)
  const log = deps.log ?? ((l: string) => console.log(l))
  return createServiceWatch(svc, {
    ...deps,
    onStarted: e => {
      const at = (): Date => new Date(deps.now())
      let kept = postNotice(deps.home, engineEndedNotice(e), at)
      // The owner has marked this outage's notice seen, and the engine was started once more: that is news again.
      if (kept.ok && kept.state === 'closed') kept = postNotice(deps.home, engineEndedNotice(e, 'start'), at)
      if (!kept.ok) log(`${svc.tag} the notice about ${svc.what} could not be kept (${kept.why})`)
    },
  })
}

export type Homes = { cyncoHome: string; defaultHome: string }
export type EngineWatchTarget = { url: string } | { off: string }
const ownHomes = (): Homes => ({ cyncoHome: cyncoHome(), defaultHome: join(homedir(), '.cynco') })

/** The dashboard the watch looks at, or why it looks at none. `homes` is where this daemon keeps its state and where the owner's is. */
export function engineWatchTarget(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform, homes: Homes = ownHomes()): EngineWatchTarget {
  const wanted = (env.LOCALCODE_ENGINE_WATCH ?? 'on').trim().toLowerCase()
  if (wanted === 'off') return { off: 'LOCALCODE_ENGINE_WATCH is off' }
  if (platform !== 'win32') return { off: 'the phone engine is a Windows logon task' }
  if (!inPhoneEnginesSeat({ wsPort: env.LOCALCODE_WS_PORT, ...homes })) return { off: 'this daemon is not beside the phone engine (another bridge port, or another CynCo home)' }
  return { url: dashboardUrlOf(env) }
}

/**
 * Any HTTP answer from the page's manifest: a few hundred bytes the dashboard answers without a token on every
 * listener. Never the page itself, which is put together for each request (F312).
 */
export const dashboardAnswers = (url: string): Promise<boolean> => answersAt(`${url}/manifest.webmanifest`)

export const engineStartArgs = (script?: string): string[] => serviceStartArgs('engine', script)

/** Starts the watch on its own timer; null when there is nothing for this daemon to watch, which the log says. */
export function startEngineWatch(o: {
  env: Record<string, string | undefined>
  home: string
  publish: EngineWatchDeps['publish']
  lastPaged: Map<string, number>
  save?: EngineWatchDeps['save']
  platform?: NodeJS.Platform
  homes?: Homes
  log?: (line: string) => void
  /** For a trial beside the live service: how the engine there is started. */
  start?: () => Promise<string>
}): { stop: () => void } | null {
  const log = o.log ?? ((l: string) => console.log(l))
  const target = engineWatchTarget(o.env, o.platform, o.homes)
  if ('off' in target) {
    log(`[engine-watch] off: ${target.off}`)
    return null
  }
  const { url } = target
  const watch = createEngineWatch({ url, home: o.home, answers: () => dashboardAnswers(url), start: o.start ?? (() => runServices('engine')), publish: o.publish, now: () => Date.now(), lastPaged: o.lastPaged, save: o.save, log })
  return startServiceTimer(engineService(url), watch, log)
}
