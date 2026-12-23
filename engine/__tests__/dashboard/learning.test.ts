// The Learning tab (the owner's brief of 2026-12-20, section 11; engine/learning/view.ts and cli.ts): GET /api/learning
// at the read scope, so a paired phone reads it, and POST /api/learning/control for a client on this PC only, the two
// checks of the notices' answer. The routes run on the real server over real records in a scratch home, and the page's
// own functions are lifted from index.html.
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DashboardServer } from '../../dashboard/server.js'
import { loadOrCreateTokens } from '../../security/localToken.js'
import { Candidates } from '../../learning/candidates.js'
import { EpisodeStore } from '../../learning/episodes.js'
import { adoptResident } from '../../learning/route.js'
import { controlArgv } from '../../learning/cli.js'
import type { LearningView } from '../../learning/view.js'

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../dashboard/index.html'), 'utf-8')
const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const scratch = (name: string): string => { const d = mkdtempSync(join(tmpdir(), name)); dirs.push(d); return d }
const SHA = 'a'.repeat(64)
const T = 1_766_000_000_000

/** A version taken to `recommended`, as a finished comparison leaves it. */
function recommended(home: string, key = 'compactor-v1') {
  const c = new Candidates(home)
  const ok = (r: unknown) => { if (typeof r === 'string') throw new Error(r) }
  ok(c.register({ key, specialist: 'compactor', sha256: SHA, parent: 'qwen4@b13267', scope: 'compaction' }, { now: T, expect: c.read().revision }))
  ok(c.move(key, 'evaluated', { now: T, expect: c.read().revision, by: 'learning', why: 'compared on 40 tasks' }))
  ok(c.move(key, 'recommended', { now: T, expect: c.read().revision, by: 'learning', why: 'passed its comparison' }))
}

describe('/api/learning on the dashboard server', () => {
  const servers: DashboardServer[] = []
  afterEach(() => { for (const s of servers.splice(0)) s.stop() })

  async function start(o: { wired?: boolean; env?: Record<string, string | undefined> } = {}) {
    const home = scratch('cynco-learning-home-')
    const tokens = loadOrCreateTokens(scratch('cynco-learning-srv-'))
    const server = new DashboardServer({ port: 0, tokens, deps: { ...(o.wired === false ? {} : { learning: { home, env: o.env ?? {} } }) }, proxyPort: 0 })
    servers.push(server)
    const until = Date.now() + 2000
    while ((server.getPort() === 0 || !server.proxyListener()) && Date.now() < until) await new Promise(r => setTimeout(r, 10))
    const desk = `http://127.0.0.1:${server.getPort()}`
    const bearer = { Authorization: `Bearer ${tokens.tokenFor('inference')}` }
    const paired = () => ({ Authorization: `Bearer ${tokens.addDevice('Pixel').secret}` })
    const remote = (path: string, method: string, headers: Record<string, string>, body?: string) =>
      new Promise<{ status: number; text: string }>((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: server.proxyListener()!.port, path, method,
          headers: { Host: 'pc.tail1234.ts.net', ...(body ? { 'Content-Length': String(Buffer.byteLength(body)), 'Content-Type': 'application/json' } : {}), ...headers } },
          res => { let text = ''; res.setEncoding('utf8'); res.on('data', c => { text += c }); res.on('end', () => resolve({ status: res.statusCode ?? 0, text })) })
        req.on('error', reject)
        req.end(body)
      })
    const post = (body: unknown, headers: Record<string, string> = bearer) =>
      fetch(`${desk}/api/learning/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
    const view = async () => await (await fetch(`${desk}/api/learning`, { headers: bearer })).json() as LearningView & { available: boolean; canControl: boolean }
    return { home, desk, bearer, paired, remote, post, view }
  }

  it('reading takes the read token; with nothing on and nothing recorded it says so', async () => {
    const s = await start()
    expect((await fetch(`${s.desk}/api/learning`)).status).toBe(401)
    const v = await s.view()
    expect(v).toMatchObject({ available: true, canControl: true, mode: 'off', scopes: [], candidates: [], routes: [], lastNight: null, errors: [] })
    expect(v.nightTraining).toMatch(/LOCALCODE_LEARNING is not train/)
    expect(v.episodes).toEqual({ total: 0, unreadable: 0, orphanOutcomes: 0, groups: [] })
  })

  it('the view counts what was recorded and never carries an example\'s text', async () => {
    const s = await start({ env: { LOCALCODE_LEARNING: 'observe' } })
    mkdirSync(join(s.home, 'learning'), { recursive: true })
    writeFileSync(join(s.home, 'learning', 'policy.json'), JSON.stringify({ projects: ['project:alpha'], content: true }))
    new EpisodeStore(s.home).record({ id: 'e1', taskId: 't', parentTaskId: null, attempt: 1, sessionId: 's', projectId: 'project:alpha', operation: 'compaction', specialist: null, harnessVersion: 'p', route: { provider: 'x', model: 'm', adapter: null }, validators: [], steps: [{ kind: 'answer', text: 'A PRIVATE SUMMARY' }], at: 'now' }, { home: s.home, env: { LOCALCODE_LEARNING: 'observe' } })
    const r = await fetch(`${s.desk}/api/learning`, { headers: s.bearer })
    const text = await r.text()
    expect(text).not.toContain('A PRIVATE SUMMARY')
    expect(JSON.parse(text)).toMatchObject({ mode: 'observe', scopes: ['project:alpha'], keepsText: true, episodes: { total: 1, groups: [{ scope: 'project:alpha', operation: 'compaction', n: 1, unknown: 1 }] } })
  })

  it('the desk page approves the exact weights it was shown, and a stale approval is answered as refused, with the reason', async () => {
    const s = await start()
    recommended(s.home)
    const stale = await s.post({ action: 'approve', key: 'compactor-v1', sha256: 'b'.repeat(64), scope: 'compaction' })
    expect(stale.status).toBe(200)
    expect(await stale.json()).toMatchObject({ ok: false, message: expect.stringMatching(/refused: .*stale/) })
    expect(new Candidates(s.home).read().versions['compactor-v1'].state).toBe('recommended')
    const yes = await s.post({ action: 'approve', key: 'compactor-v1', sha256: SHA, scope: 'compaction' })
    const answer = await yes.json() as { ok: boolean; message: string; view: LearningView }
    expect(answer).toMatchObject({ ok: true, message: expect.stringMatching(/serves only after the next engine start/) })
    expect(answer.view.candidates[0]).toMatchObject({ key: 'compactor-v1', state: 'approved', last: { by: 'owner', why: 'approved on the Learning tab for compaction' } })
  })

  it('disable takes a resident specialist to neutral at once', async () => {
    const s = await start()
    recommended(s.home)
    await s.post({ action: 'approve', key: 'compactor-v1', sha256: SHA, scope: 'compaction' })
    const c = new Candidates(s.home)
    c.move('compactor-v1', 'pending-reload', { now: T, expect: c.read().revision, by: 'learning', why: 'registered' })
    adoptResident(s.home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor-v1', sha256: SHA }] }, { now: T })
    expect((await s.view()).routes).toEqual([{ specialist: 'compactor', key: 'compactor-v1', since: T }])
    const r = await (await s.post({ action: 'disable', specialist: 'compactor' })).json() as { ok: boolean; view: LearningView }
    expect(r.ok).toBe(true)
    expect(r.view.routes[0].key).toBeNull()
  })

  it('a body that is no control is 400 and changes nothing; so is a name with a path or a line break in it', async () => {
    const s = await start()
    recommended(s.home)
    for (const body of [{ action: 'promote-everything' }, { action: 'disable', specialist: '../../x' }, { action: 'hold', key: 'compactor-v1', why: 'a\nb' }, { action: 'approve', key: 'compactor-v1', sha256: 'short', scope: 'compaction' }, null]) {
      const r = await s.post(body)
      expect(r.status).toBe(400)
    }
    expect(new Candidates(s.home).read().versions['compactor-v1'].state).toBe('recommended')
  })

  it('off this PC: a paired phone reads the view with no controls, and a control is refused whatever it holds', async () => {
    const s = await start()
    recommended(s.home)
    const phone = s.paired()
    const read = await s.remote('/api/learning', 'GET', phone)
    expect(read.status).toBe(200)
    expect(JSON.parse(read.text)).toMatchObject({ canControl: false, candidates: [{ key: 'compactor-v1' }] })
    const body = JSON.stringify({ action: 'approve', key: 'compactor-v1', sha256: SHA, scope: 'compaction' })
    const refused = await s.remote('/api/learning/control', 'POST', phone, body)
    expect(refused.status).toBe(403)
    expect(refused.text).toMatch(/controlled on the CynCo PC only/)
    expect((await s.remote('/api/learning/control', 'POST', s.bearer, body)).status).toBe(401)
    expect(new Candidates(s.home).read().versions['compactor-v1'].state).toBe('recommended')
  })

  it('unwired (no learning on this engine): the view says so and a control is 503', async () => {
    const s = await start({ wired: false })
    expect(await s.view()).toMatchObject({ available: false, canControl: false })
    expect((await s.post({ action: 'disable', specialist: 'compactor' })).status).toBe(503)
  })
})

describe('the control mapping', () => {
  it('each control is one command line, and nothing else is', () => {
    expect(controlArgv({ action: 'approve', key: 'v1', sha256: SHA, scope: 'compaction' })).toEqual(['approve', 'v1', '--sha', SHA, '--scope', 'compaction'])
    expect(controlArgv({ action: 'hold', key: 'v1', why: ' not yet ' })).toEqual(['hold', 'v1', '--why', 'not yet'])
    expect(controlArgv({ action: 'rollback', specialist: 'compactor', why: 'worse on long logs' })).toEqual(['rollback', 'compactor', '--why', 'worse on long logs'])
    expect(controlArgv({ action: 'exclude', scope: 'project:game' })).toEqual(['exclude', 'project:game'])
    expect(controlArgv({ action: 'enable', specialist: 'compactor', key: 'v1' })).toEqual(['enable', 'compactor', 'v1'])
    expect(controlArgv({ action: 'enable', specialist: 'compactor' })).toMatch(/enable needs the specialist and the version's key/)
    expect(controlArgv({ action: 'exclude', scope: 'everything' })).toMatch(/needs a scope/)
    expect(controlArgv({ action: 'status' })).toMatch(/no such control/)
    // A value can never become a flag of its own.
    expect(controlArgv({ action: 'hold', key: '--why', why: 'x' })).toMatch(/needs the version's key/)
  })
})

// ── The page's own functions, lifted from index.html ──

function lift<T>(name: string): T {
  const start = html.indexOf(`function ${name}(`)
  if (start < 0) throw new Error(`function ${name} is not in index.html`)
  let depth = 0, i = html.indexOf('{', start)
  for (; i < html.length; i++) { if (html[i] === '{') depth++; else if (html[i] === '}' && --depth === 0) break }
  return new Function(`${html.slice(start, i + 1)}\nreturn ${name}`)() as T
}

describe('the Learning tab\'s words', () => {
  const base: LearningView & { available: boolean; canControl: boolean } = {
    available: true, canControl: true, mode: 'off', scopes: [], excluded: [], keepsText: false, nightTraining: 'LOCALCODE_LEARNING is not train in the daemon\'s environment',
    episodes: { total: 0, unreadable: 0, orphanOutcomes: 0, groups: [] }, revision: 0, candidates: [], routes: [], lastNight: null, errors: [],
  }
  const summary = () => lift<(v: unknown) => string[]>('learningSummary')
  const candidate = () => lift<(c: unknown, canControl: boolean, busy: boolean) => { title: string; meta: string; buttons: Array<{ action: string; label: string }> }>('learningCandidateModel')
  const route = () => lift<(r: unknown, canControl: boolean, busy: boolean, residentKey?: string | null) => { text: string; buttons: Array<{ action: string; label: string }> }>('learningRouteModel')

  it('nothing on: said plainly, with how to turn it on', () => {
    const lines = summary()(base)
    expect(lines[0]).toBe('Learning is off: nothing is recorded, trained or routed.')
    expect(lines.join('\n')).toMatch(/Every operation runs on the base model/)
  })

  it('observing: the scopes, whether text is kept, the counts by scope and operation, the night', () => {
    const lines = summary()({ ...base, mode: 'observe', scopes: ['project:alpha'], keepsText: true,
      episodes: { total: 3, unreadable: 1, orphanOutcomes: 0, groups: [{ scope: 'project:alpha', operation: 'compaction', n: 3, passed: 1, failed: 1, unknown: 1 }] },
      lastNight: { night: '2026-12-21', jobs: [{ recipe: 'tiny-sft-cpu', status: 'done', why: null, seconds: 3 }] } }).join('\n')
    expect(lines).toMatch(/Learning is observing/)
    expect(lines).toMatch(/project:alpha/)
    expect(lines).toMatch(/keeps the text/)
    expect(lines).toMatch(/3 decisions recorded \(1 line could not be read\)/)
    expect(lines).toMatch(/project:alpha, compaction: 3 \(1 passed, 1 failed, 1 unknown\)/)
    expect(lines).toMatch(/Last learning night, 2026-12-21: tiny-sft-cpu done/)
  })

  it('a recommended version offers Approve and Hold back at the desk, and nothing on a phone or while a control is on its way', () => {
    const c = { key: 'compactor-v1', specialist: 'compactor', scope: 'compaction', state: 'recommended', generation: null, sha256: SHA, parent: 'qwen4@b13267', last: { to: 'recommended', at: T, by: 'learning', why: 'passed its comparison' } }
    const m = candidate()(c, true, false)
    expect(m.title).toBe('compactor-v1')
    expect(m.meta).toContain('recommended')
    expect(m.meta).toContain('passed its comparison')
    expect(m.meta).toContain(SHA.slice(0, 12))
    expect(m.buttons.map(b => b.action)).toEqual(['approve', 'hold'])
    expect(candidate()(c, false, false).buttons).toEqual([])
    expect(candidate()(c, true, true).buttons).toEqual([])
    expect(candidate()({ ...c, state: 'approved' }, true, false).buttons).toEqual([])
  })

  it('a routed specialist offers Disable and Roll back; a neutral one offers neither', () => {
    expect(route()({ specialist: 'compactor', key: 'compactor-v1', since: T }, true, false)).toMatchObject({ text: 'compactor runs on compactor-v1', buttons: [{ action: 'disable' }, { action: 'rollback' }] })
    expect(route()({ specialist: 'compactor', key: null, since: T }, true, false)).toEqual({ text: 'compactor runs on the base model (neutral)', buttons: [] })
    expect(route()({ specialist: 'compactor', key: 'compactor-v1', since: T }, false, false).buttons).toEqual([])
    // A specialist forced to neutral whose version is still resident can be put back.
    expect(route()({ specialist: 'compactor', key: null, since: T }, true, false, 'compactor-v1').buttons).toEqual([{ action: 'enable', label: 'Use compactor-v1 again' }])
    expect(route()({ specialist: 'compactor', key: null, since: T }, false, false, 'compactor-v1').buttons).toEqual([])
  })

  it('the tab is there on the desk', () => {
    expect(html).toContain(`onclick="switchTab('learning')">Learning</button>`)
    expect(html).toContain('id="tab-learning"')
  })
})
