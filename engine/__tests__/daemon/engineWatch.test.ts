/**
 * F343: the daemon starts the phone engine again when it has ended by itself.
 *
 * On 2026-12-22 at 17:29:17 the engine behind the dashboard ended with exit code 1, ten minutes after a chat turn, with
 * no last line in its log and no stop asked of its task. Task Scheduler does not start a task again for an exit code
 * (F330), so the dashboard and the phone got no answer until somebody looked, the next afternoon. The watch that
 * brought the embedding server back after F330 now looks at the engine too: the same machine, with the engine's words.
 *
 * The clock, the engine and the services script are stand-ins here; the script's own part is
 * `scripts/__tests__/cynco-services-unless-stopped.test.mjs`.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createEngineWatch, dashboardAnswers, engineEndedNotice, engineStartArgs, engineWatchTarget, startEngineWatch, ENGINE_PAGE_TITLE } from '../../daemon/engineWatch.js'
import { LOOK_MS, MAX_STARTS, SILENT_MS } from '../../daemon/serviceWatch.js'
import { listNotices } from '../../notices.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'cynco-engine-watch-')); dirs.push(d); return d }

const URL_ = 'http://127.0.0.1:9161'
const ENGINE = `the engine behind the dashboard at ${URL_}`
/** What `scripts\cynco-services.ps1 start engine -UnlessStopped` prints for a task whose program ended by itself. */
const STARTED = 'engine: started (its program had ended with exit code 1)'
const HELD = 'engine: left stopped: its task was ended on purpose (this script\'s stop, or End in Task Scheduler)'
const OTHER = 'engine: already running (pid 4242): another engine is in its place'
const MIN = 60_000
const T0 = Date.parse('2026-12-23T00:00:00.000Z')

function world(o: { up: (now: number) => boolean; reply?: () => string | Error; home?: string }) {
  let now = T0
  const starts: number[] = [], log: string[] = [], pages: { title: string; message: string }[] = []
  const watch = createEngineWatch({
    url: URL_, home: o.home ?? scratch(),
    answers: async () => o.up(now - T0),
    start: async () => { starts.push(now - T0); const r = (o.reply ?? (() => STARTED))(); if (r instanceof Error) throw r; return r },
    publish: async p => { pages.push(p); return true },
    now: () => now, lastPaged: new Map<string, number>(), log: l => log.push(l),
  })
  const until = async (ms: number) => { while (now - T0 + LOOK_MS <= ms) { now += LOOK_MS; await watch.look() } }
  return { until, starts, log, pages }
}

describe('the watch over the phone engine (F343)', () => {
  it('an engine that answers is left alone, and nothing is said', async () => {
    const home = scratch()
    const w = world({ up: () => true, home })
    await w.until(60 * MIN)
    expect(w.starts).toEqual([]); expect(w.log).toEqual([]); expect(w.pages).toEqual([])
    expect(listNotices(home).notices).toEqual([])
  })

  it('an engine that ended by itself is started within a minute; the log has its exit code, and one notice tells the owner when', async () => {
    const home = scratch()
    let up = true
    const w = world({ home, up: t => { if (t > 5 * MIN && w.starts.length === 0) up = false; return up }, reply: () => { up = true; return `warning: x\r\n${STARTED}\r\n` } })
    await w.until(20 * MIN)
    expect(w.starts).toHaveLength(1)
    expect(w.starts[0]! - 5 * MIN).toBeLessThanOrEqual(MIN)
    expect(w.log).toEqual([
      `[engine-watch] ${ENGINE} has not answered for 20 s: started it again (its program had ended with exit code 1) (start 1 of 3)`,
      `[engine-watch] ${ENGINE} answers again, 40 s after it was first found silent`,
    ])
    expect(w.pages).toEqual([])
    const notices = listNotices(home).notices
    expect(notices.map(n => [n.id, n.from, n.title, n.closed])).toEqual([['engine-ended-20261223-0005', 'engine watch', 'CynCo\'s engine ended by itself and was started again', null]])
    expect(notices[0]!.body).toContain('stopped answering at about 2026-12-23 00:05 UTC')
    expect(notices[0]!.body).toContain('its program had ended with exit code 1')
    expect(notices[0]!.body).toContain('What ended it is not known')
    expect(notices[0]!.question).toBeUndefined()
  })

  it('an engine stopped on purpose (a dispatch, the desk engine, a stop by hand) is left stopped, said once, and no notice is made', async () => {
    const home = scratch()
    const w = world({ home, up: () => false, reply: () => HELD })
    await w.until(60 * MIN)
    expect(w.log).toEqual([`[engine-watch] ${ENGINE} is down and is ${HELD.slice('engine: '.length)}; it is not started until somebody starts it`])
    expect(w.pages).toEqual([])
    expect(listNotices(home).notices).toEqual([])
  })

  it('another engine in its place is never started beside; silent for ten minutes, the owner is told', async () => {
    const home = scratch()
    const w = world({ home, up: () => false, reply: () => OTHER })
    await w.until(SILENT_MS)
    expect(w.pages).toEqual([])
    await w.until(SILENT_MS + 5 * MIN)
    expect(w.pages).toHaveLength(1)
    expect(w.pages[0]!.title).toBe(ENGINE_PAGE_TITLE)
    expect(w.pages[0]!.message).toContain('pid 4242')
    expect(w.log.some(l => l.includes('started it again'))).toBe(false)
    expect(listNotices(home).notices).toEqual([])
  })

  it('one that will not stay up is started three times, then given up loudly: the page names the dashboard, the script and the engine\'s log', async () => {
    const w = world({ up: () => false })
    await w.until(12 * 60 * MIN)
    expect(w.starts).toHaveLength(MAX_STARTS)
    expect(w.log.filter(l => l.includes('GIVING UP'))).toEqual([
      `[engine-watch] GIVING UP: ${ENGINE} stopped answering, and 3 starts did not bring it back for good; start it with scripts\\cynco-services.ps1 start engine once its log says what is wrong. The dashboard and the phone get no answer until then.`,
    ])
    expect(w.pages).toHaveLength(1)
    expect(w.pages[0]!.title).toBe('CynCo: the engine behind the dashboard is down')
    expect(w.pages[0]!.message).toContain('The dashboard and the phone get no answer until it is back.')
    expect(w.pages[0]!.message).toContain('scripts\\cynco-services.ps1 status engine')
    expect(w.pages[0]!.message).toContain('.cynco\\engine-headless.log')
  })

  it('a notice that cannot be kept is one log line, and the start still counts', async () => {
    const w = world({ up: () => false, home: join(scratch(), 'a-file-not-a-folder\u0000') })
    await w.until(MIN)
    expect(w.starts).toHaveLength(1)
    expect(w.log.filter(l => l.startsWith('[engine-watch] the notice about')).length).toBe(1)
  })
})

describe('the notice', () => {
  it('says when it stopped answering and when it was started, in UTC, with what the script said, and asks nothing', () => {
    const n = engineEndedNotice({ downSince: Date.parse('2026-12-23T00:29:17Z'), at: Date.parse('2026-12-23T00:29:57Z'), said: '(its program had ended with exit code 1)' })
    expect(n.id).toBe('engine-ended-20261223-0029')
    expect(n.body).toContain('stopped answering at about 2026-12-23 00:29 UTC')
    expect(n.body).toContain('started it again at 00:29 UTC (its program had ended with exit code 1)')
    expect(n.question).toBeUndefined()
    // Nothing the script did not say is put in its mouth.
    expect(engineEndedNotice({ downSince: T0, at: T0 + 40_000, said: '' }).body).toContain('started it again at 00:00 UTC.')
  })
})

describe('what the watch looks at, and how', () => {
  const homes = { cyncoHome: 'C:\\Users\\owner\\.cynco', defaultHome: 'C:/Users/owner/.cynco' }

  it('the dashboard of the phone engine\'s seat, on Windows, unless it is switched off or this daemon is a trial in another home or on another port', () => {
    expect(engineWatchTarget({}, 'win32', homes)).toEqual({ url: 'http://127.0.0.1:9161' })
    expect(engineWatchTarget({ LOCALCODE_ENGINE_WATCH: 'on' }, 'win32', homes)).toEqual({ url: 'http://127.0.0.1:9161' })
    expect(engineWatchTarget({ LOCALCODE_ENGINE_WATCH: ' OFF ' }, 'win32', homes)).toEqual({ off: 'LOCALCODE_ENGINE_WATCH is off' })
    expect(engineWatchTarget({}, 'linux', homes)).toEqual({ off: 'the phone engine is a Windows logon task' })
    expect(engineWatchTarget({ LOCALCODE_WS_PORT: '29160' }, 'win32', homes)).toEqual({ off: 'this daemon is not beside the phone engine (another bridge port, or another CynCo home)' })
    expect(engineWatchTarget({}, 'win32', { ...homes, cyncoHome: 'C:\\tmp\\scratch\\.cynco' })).toEqual({ off: 'this daemon is not beside the phone engine (another bridge port, or another CynCo home)' })
  })

  it('any HTTP answer from the page\'s small manifest is an answer; a closed port is none', async () => {
    const asked: string[] = []
    const server = createServer((q, r) => { asked.push(q.url ?? ''); r.statusCode = 401; r.end('no') })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    expect(await dashboardAnswers(url)).toBe(true)
    // F312: never the whole page, which is put together for each request.
    expect(asked).toEqual(['/manifest.webmanifest'])
    await new Promise(r => server.close(r))
    expect(await dashboardAnswers(url)).toBe(false)
  })

  it('the start goes through the services script and respects a stop', () => {
    expect(engineStartArgs()).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'cynco-services.ps1'), 'start', 'engine', '-UnlessStopped'])
  })

  it('with nothing to watch no timer is made, and the log says why', () => {
    const log: string[] = []
    expect(startEngineWatch({ env: { LOCALCODE_ENGINE_WATCH: 'off' }, platform: 'win32', home: scratch(), homes, publish: async () => true, lastPaged: new Map(), log: l => log.push(l) })).toBeNull()
    expect(log).toEqual(['[engine-watch] off: LOCALCODE_ENGINE_WATCH is off'])
  })

  it('the daemon starts it on its own timer, not in the mission tick that a long run holds, and ends it at shutdown', () => {
    const main = readFileSync(join(root, 'engine', 'daemon', 'main.ts'), 'utf8')
    expect(main.indexOf('const engineWatch = startEngineWatch({')).toBeGreaterThan(-1)
    expect(main.slice(main.indexOf('const interval = setInterval('), main.indexOf('}, TICK_MS)'))).not.toContain('ngineWatch')
    const eol = main.includes('\r\n') ? '\r\n' : '\n'
    const shutdown = main.indexOf('const shutdown = ()')
    const end = main.indexOf('process.exit(0)' + eol + '}', shutdown)
    expect(end).toBeGreaterThan(shutdown)
    expect(main.slice(shutdown, end)).toContain('engineWatch?.stop()')
  })
})
