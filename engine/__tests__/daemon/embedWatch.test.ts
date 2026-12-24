/**
 * F330: the daemon starts the embedding server again when it stops answering.
 *
 * On 2026-12-12 another program's installer ended the server 42 seconds after the logon. Task Scheduler does not start
 * a task again for an exit code, the chat said "Semantic search is off", and the server stayed down for two days. The
 * watch looks at it, starts it through the services script, respects a stop on purpose, and after three starts that did
 * not hold it stops trying and says so on the phone.
 *
 * The clock, the server and the script are stand-ins here; the same watch against a real server, killed and seen to
 * come back, is in the failure log's entry.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createEmbedWatch, embedWatchUrl, healthAnswers, startArgs, startEmbedWatch, LOOK_MS, MAX_STARTS, SILENT_MS, STEADY_MS } from '../../daemon/embedWatch.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const STARTED = 'embed: started'
const HELD = 'embed: left stopped: its task was ended on purpose (this script\'s stop, or End in Task Scheduler)'

/** A watch over a made-up server. `up(now)` says whether it answers; `reply()` is what the services script prints. */
function world(o: { up: (now: number) => boolean; reply?: () => string | Error; taken?: boolean }) {
  let now = 1_000_000_000_000
  const t0 = now
  const starts: number[] = [], log: string[] = [], pages: { title: string; message: string }[] = []
  const lastPaged = new Map<string, number>()
  let saves = 0
  const watch = createEmbedWatch({
    url: 'http://127.0.0.1:9165',
    answers: async () => o.up(now - t0),
    start: async () => { starts.push(now - t0); const r = (o.reply ?? (() => STARTED))(); if (r instanceof Error) throw r; return r },
    publish: async p => { pages.push(p); return o.taken ?? true },
    now: () => now, lastPaged, save: () => { saves++ }, log: l => log.push(l),
  })
  /** Looks every LOOK_MS until `ms` after the beginning. */
  const until = async (ms: number) => { while (now - t0 + LOOK_MS <= ms) { now += LOOK_MS; await watch.look() } }
  return { until, starts, log, pages, lastPaged, saves: () => saves, at: () => now - t0 }
}
const MIN = 60_000

describe('the watch over the embedding server (F330)', () => {
  it('a server that answers is left alone, and nothing is logged', async () => {
    const w = world({ up: () => true })
    await w.until(60 * MIN)
    expect(w.starts).toEqual([]); expect(w.log).toEqual([]); expect(w.pages).toEqual([])
  })

  it('a server that died is started within a minute, and the log says so, and says when it answers again', async () => {
    let up = true
    const w = world({ up: t => { if (t > 5 * MIN && w.starts.length === 0) up = false; return up }, reply: () => { up = true; return STARTED } })
    await w.until(20 * MIN)
    expect(w.starts).toHaveLength(1)
    expect(w.starts[0] - 5 * MIN).toBeLessThanOrEqual(MIN)
    expect(w.log).toEqual([
      '[embed-watch] the embedding server at http://127.0.0.1:9165 has not answered for 20 s: started it again (start 1 of 3)',
      '[embed-watch] the embedding server at http://127.0.0.1:9165 answers again, 40 s after it was first found silent',
    ])
    expect(w.pages).toEqual([])
  })

  it('the exit code the script reads of the run that ended (F343) is in the log line, as the script says it', async () => {
    let up = false
    const w = world({ up: () => up, reply: () => { up = true; return 'embed: started (its program had ended with exit code 1)' } })
    await w.until(2 * MIN)
    expect(w.log[0]).toBe('[embed-watch] the embedding server at http://127.0.0.1:9165 has not answered for 20 s: started it again (its program had ended with exit code 1) (start 1 of 3)')
    expect(w.starts).toHaveLength(1)
  })

  it('one look without an answer is not an outage: a busy PC misses one', async () => {
    const w = world({ up: t => t !== 5 * MIN })
    await w.until(20 * MIN)
    expect(w.starts).toEqual([]); expect(w.log).toEqual([])
  })

  it('a server that will not come back is started three times, then given up once and loudly: the log and one page', async () => {
    const w = world({ up: () => false })
    await w.until(12 * 60 * MIN)
    expect(w.starts).toHaveLength(MAX_STARTS)
    expect(MAX_STARTS).toBe(3)
    // Not in a burst either: each start gets a minute to show itself.
    for (let i = 1; i < w.starts.length; i++) expect(w.starts[i] - w.starts[i - 1]).toBeGreaterThanOrEqual(MIN)
    expect(w.log.filter(l => l.includes('GIVING UP'))).toHaveLength(1)
    expect(w.pages).toHaveLength(1)
    expect(w.pages[0].title).toBe('CynCo: the embedding server is down')
    expect(w.pages[0].message).toMatch(/3 starts/)
    expect(w.pages[0].message).toContain('embed-server.log')
    expect(w.pages[0].message).toContain('scripts\\cynco-services.ps1 start embed')
  })

  it('still down the next day, it pages again: once a day, and a daemon started again keeps the count', async () => {
    const w = world({ up: () => false })
    await w.until(50 * 60 * MIN)
    expect(w.pages).toHaveLength(3)
    expect(w.starts).toHaveLength(MAX_STARTS)
    expect(w.saves()).toBe(3)
    expect([...w.lastPaged.keys()]).toEqual(['embed-server'])
  })

  it('a page that ntfy did not take is tried again, not forgotten', async () => {
    const w = world({ up: () => false, taken: false })
    await w.until(30 * MIN)
    expect(w.pages.length).toBeGreaterThan(1)
    expect(w.pages.length).toBeLessThan(10)
    expect(w.lastPaged.size).toBe(0)
  })

  it('a server that dies again soon after each start is given up too: starts count until it has held for ten minutes', async () => {
    let diesAt = 0
    const w = world({ up: t => t < diesAt, reply: () => { diesAt = w.at() + 3 * MIN; return STARTED } })
    await w.until(5 * 60 * MIN)
    expect(w.starts).toHaveLength(MAX_STARTS)
    expect(w.pages).toHaveLength(1)
  })

  it('one that held for ten minutes starts the count anew, and so does one started by hand after the watch gave up', async () => {
    let up = false
    const w = world({ up: t => up || (t > 60 * MIN && t < 80 * MIN), reply: () => STARTED })
    await w.until(60 * MIN)
    expect(w.starts).toHaveLength(3)
    await w.until(80 * MIN) // the owner started it; it ran for twenty minutes and died
    expect(STEADY_MS).toBe(10 * MIN)
    await w.until(81 * MIN)
    expect(w.starts).toHaveLength(4)
  })

  it('a stop on purpose is left alone, said once, and asked about rarely', async () => {
    const w = world({ up: () => false, reply: () => HELD })
    await w.until(60 * MIN)
    expect(w.pages).toEqual([])
    expect(w.log).toEqual([`[embed-watch] the embedding server at http://127.0.0.1:9165 is down and is ${HELD.slice('embed: '.length)}; it is not started until somebody starts it`])
    expect(w.starts.length).toBeLessThanOrEqual(12)
  })

  it('a process that runs and does not answer is not started beside itself; after ten minutes the owner is told', async () => {
    const w = world({ up: () => false, reply: () => 'warning: x\r\nembed: already running (pid 4242)\r\n' })
    await w.until(SILENT_MS)
    expect(w.pages).toEqual([])
    await w.until(SILENT_MS + 5 * MIN)
    expect(w.pages).toHaveLength(1)
    expect(w.pages[0].message).toContain('pid 4242')
    expect(w.pages[0].message).toContain('scripts\\cynco-services.ps1 stop embed')
  })

  it('a silent process that then ends is started: telling the owner was not giving up', async () => {
    let ended = false
    const w = world({ up: () => false, reply: () => (ended ? STARTED : 'embed: already running (pid 4242)') })
    await w.until(30 * MIN)
    expect(w.pages).toHaveLength(1)
    expect(w.log.filter(l => l.includes('GIVING UP'))).toEqual([])
    const asked = w.starts.length
    ended = true
    await w.until(36 * MIN)
    expect(w.starts.length).toBeGreaterThan(asked)
    expect(w.log.some(l => l.includes('started it again (start 1 of 3)'))).toBe(true)
  })

  it('a PC on which the service is not registered is left alone for good, with one line', async () => {
    const w = world({ up: () => false, reply: () => "embed: task 'CynCo embed server' not registered" })
    await w.until(24 * 60 * MIN)
    expect(w.starts).toHaveLength(1)
    expect(w.pages).toEqual([])
    expect(w.log).toEqual(['[embed-watch] off: the embedding server at http://127.0.0.1:9165 does not answer, and its task is not registered on this PC (scripts\\cynco-services.ps1 register embed)'])
  })

  it('a script that fails counts as a start that did not work, with what it said', async () => {
    const w = world({ up: () => false, reply: () => new Error('powershell timed out') })
    await w.until(30 * MIN)
    expect(w.starts).toHaveLength(MAX_STARTS)
    expect(w.log[0]).toContain('could not be started (powershell timed out)')
    expect(w.pages).toHaveLength(1)
  })
})

describe('what the watch looks at, and how', () => {
  it('only CynCo\'s own server, on this PC, named by the environment, on Windows: what the watch starts is that one logon task', () => {
    const on = { LOCALCODE_EMBED_BASE_URL: 'http://127.0.0.1:9165' }
    expect(embedWatchUrl(on, 'win32')).toBe('http://127.0.0.1:9165')
    expect(embedWatchUrl({ LOCALCODE_EMBED_BASE_URL: 'http://localhost:9165/' }, 'win32')).toBe('http://localhost:9165')
    expect(embedWatchUrl(on, 'linux')).toBeNull()
    expect(embedWatchUrl({}, 'win32')).toBeNull()
    expect(embedWatchUrl({ LOCALCODE_EMBED_BASE_URL: 'http://192.168.0.47:11434' }, 'win32')).toBeNull()
    expect(embedWatchUrl({ LOCALCODE_EMBED_BASE_URL: 'not a url' }, 'win32')).toBeNull()
    // Another embedding server on this PC (Ollama here): starting CynCo's would not bring it back.
    expect(embedWatchUrl({ LOCALCODE_EMBED_BASE_URL: 'http://127.0.0.1:11434' }, 'win32')).toBeNull()
  })

  it('any HTTP answer is an answer, the 503 of a server that is loading its model too; a closed port is none', async () => {
    const server = createServer((_q, r) => { r.statusCode = 503; r.end('{"error":{"message":"Loading model"}}') })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    expect(await healthAnswers(url)).toBe(true)
    await new Promise(r => server.close(r))
    expect(await healthAnswers(url)).toBe(false)
  })

  it('the start goes through the services script and respects a stop', () => {
    expect(startArgs()).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'cynco-services.ps1'), 'start', 'embed', '-UnlessStopped'])
  })

  it('with nothing to watch no timer is made, and the log says it is off', () => {
    const log: string[] = []
    expect(startEmbedWatch({ env: {}, platform: 'win32', publish: async () => true, lastPaged: new Map(), log: l => log.push(l) })).toBeNull()
    expect(log).toEqual(['[embed-watch] off: LOCALCODE_EMBED_BASE_URL does not name CynCo\'s own embedding server on this PC'])
  })

  it('the daemon starts it on its own timer, not in the mission tick that a long run holds, and ends it at shutdown', () => {
    const main = readFileSync(join(root, 'engine', 'daemon', 'main.ts'), 'utf8')
    const from = main.indexOf('const embedWatch = startEmbedWatch({')
    expect(from).toBeGreaterThan(-1)
    expect(main.slice(main.indexOf('const interval = setInterval('), main.indexOf('}, TICK_MS)'))).not.toContain('mbedWatch')
    // The end of `shutdown`, in the line ending this checkout has.
    const eol = main.includes('\r\n') ? '\r\n' : '\n'
    const shutdown = main.indexOf('const shutdown = ()')
    const end = main.indexOf('process.exit(0)' + eol + '}', shutdown)
    expect(end).toBeGreaterThan(shutdown)
    expect(main.slice(shutdown, end)).toContain('embedWatch?.stop()')
  })
})
