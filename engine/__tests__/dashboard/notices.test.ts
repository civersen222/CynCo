// The system notices on the dashboard (engine/notices.ts; the owner, 2026-12-14): GET /api/notices at the read
// scope, so a paired phone reads them, and POST /api/notices/<id>/answer for a client on this PC only, the same two
// checks as the model switch. The routes run on the real server over real files in a scratch home, and the page's
// own functions are lifted from the dashboard page.
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DashboardServer, dashboardCommandRefusal } from '../../dashboard/server.js'
import { loadOrCreateTokens } from '../../security/localToken.js'
import { listNotices, postNotice, withdrawNotice, type ListedNotice, type NoticeInput } from '../../notices.js'
import { dashboardPage } from '../helpers/dashboardPage.js'
import { runPage } from '../helpers/runningPage.js'

const html = dashboardPage()
const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const scratch = (name: string): string => { const d = mkdtempSync(join(tmpdir(), name)); dirs.push(d); return d }

const ASK: NoticeInput = {
  id: 'llama-build-20261214', from: 'build check', title: 'A newer llama.cpp is out', body: 'What would change.\n- <b>one</b> (#1)',
  question: { text: 'Update?', answers: [{ id: 'update', label: 'Yes, update' }, { id: 'not-now', label: 'Not now' }] },
}
const T0 = '2026-12-14T16:00:00.000Z'

describe('/api/notices on the dashboard server', () => {
  const servers: DashboardServer[] = []
  afterEach(() => { for (const s of servers.splice(0)) s.stop() })

  async function start(wired = true) {
    const home = scratch('cynco-notices-home-')
    const tokens = loadOrCreateTokens(scratch('cynco-notices-srv-'))
    const server = new DashboardServer({ port: 0, tokens, deps: { ...(wired ? { notices: { home } } : {}) }, proxyPort: 0 })
    servers.push(server)
    const until = Date.now() + 2000
    while ((server.getPort() === 0 || !server.proxyListener()) && Date.now() < until) await new Promise(r => setTimeout(r, 10))
    const desk = `http://127.0.0.1:${server.getPort()}`
    const bearer = (scope: 'inference' | 'management') => ({ Authorization: `Bearer ${tokens.tokenFor(scope)}` })
    const paired = () => ({ Authorization: `Bearer ${tokens.addDevice('Pixel').secret}` })
    /** As `tailscale serve` forwards it: every client on the proxy listener is remote. */
    const remote = (path: string, method: string, headers: Record<string, string>, body?: string) =>
      new Promise<{ status: number; text: string }>((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: server.proxyListener()!.port, path, method,
          headers: { Host: 'pc.tail1234.ts.net', ...(body ? { 'Content-Length': String(Buffer.byteLength(body)), 'Content-Type': 'application/json' } : {}), ...headers } },
          res => { let text = ''; res.setEncoding('utf8'); res.on('data', c => { text += c }); res.on('end', () => resolve({ status: res.statusCode ?? 0, text })) })
        req.on('error', reject)
        req.end(body)
      })
    return { home, desk, bearer, paired, remote }
  }
  const answer = (base: string, headers: Record<string, string>, body: unknown, id = ASK.id) =>
    fetch(`${base}/api/notices/${id}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

  it('reading takes the read token: the notices, how many are open, and that the desk may answer', async () => {
    const s = await start()
    postNotice(s.home, ASK, () => new Date(T0))
    expect((await fetch(`${s.desk}/api/notices`)).status).toBe(401)
    const r = await fetch(`${s.desk}/api/notices`, { headers: s.bearer('inference') })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ canAnswer: true, notices: [{ ...ASK, firstAt: T0, at: T0, closed: null }], open: 1, olderClosed: 0, errors: [] })
  })

  it('a notice another process writes while the engine runs is there on the next read', async () => {
    const s = await start()
    const read = async () => (await (await fetch(`${s.desk}/api/notices`, { headers: s.bearer('inference') })).json() as any).open
    expect(await read()).toBe(0)
    postNotice(s.home, ASK)
    expect(await read()).toBe(1)
  })

  it('the desk page answers with the token it holds, and the answer is on disk', async () => {
    const s = await start()
    postNotice(s.home, ASK, () => new Date(T0))
    const r = await answer(s.desk, s.bearer('inference'), { answer: 'update', at: T0 })
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ open: 0, notices: [{ id: ASK.id, closed: { answer: 'update', label: 'Yes, update' } }] })
    expect(listNotices(s.home).notices[0]!.closed).toMatchObject({ answer: 'update' })
  })

  it('answering takes a token at the desk', async () => {
    const s = await start()
    postNotice(s.home, ASK, () => new Date(T0))
    expect((await answer(s.desk, {}, { answer: 'update', at: T0 })).status).toBe(401)
    expect(listNotices(s.home).open).toBe(1)
  })

  it('a paired phone reads them and may not answer; off this machine the shared tokens are unknown', async () => {
    const s = await start()
    postNotice(s.home, ASK, () => new Date(T0))
    const phone = s.paired()
    const read = await s.remote('/api/notices', 'GET', phone)
    expect(read.status).toBe(200)
    expect(JSON.parse(read.text)).toMatchObject({ canAnswer: false, open: 1 })
    const body = JSON.stringify({ answer: 'update', at: T0 })
    const refused = await s.remote(`/api/notices/${ASK.id}/answer`, 'POST', phone, body)
    expect(refused.status).toBe(403)
    expect(JSON.parse(refused.text)).toEqual({ error: 'a notice is answered on the CynCo PC only' })
    expect((await s.remote(`/api/notices/${ASK.id}/answer`, 'POST', s.bearer('management'), body)).status).toBe(401)
    expect((await s.remote('/api/notices', 'GET', s.bearer('inference'))).status).toBe(401)
    expect(listNotices(s.home).open).toBe(1)
  })

  it('the store\'s refusals reach the page as they are: 400, 404, 409', async () => {
    const s = await start()
    postNotice(s.home, ASK, () => new Date(T0))
    const t = s.bearer('inference')
    expect((await answer(s.desk, t, { answer: 'maybe', at: T0 })).status).toBe(400)
    expect((await answer(s.desk, t, [])).status).toBe(400)
    expect((await answer(s.desk, t, { answer: 'update', at: T0 }, 'not-there')).status).toBe(404)
    expect((await answer(s.desk, t, { answer: 'update', at: T0 }, '%2e%2e%2fx')).status).toBe(404)
    expect((await answer(s.desk, t, { answer: 'update', at: T0 }, '%zz')).status).toBe(404)
    expect((await answer(s.desk, t, { answer: 'update', at: 'earlier' })).status).toBe(409)
    expect((await fetch(`${s.desk}/api/notices/${ASK.id}`, { headers: t })).status).toBe(404)
    expect((await fetch(`${s.desk}/api/notices`, { method: 'DELETE', headers: t })).status).toBe(404)
    expect(listNotices(s.home).open).toBe(1)
  })

  it('an engine that did not wire them says none, and answers 503 to an answer', async () => {
    const s = await start(false)
    const t = s.bearer('inference')
    expect(await (await fetch(`${s.desk}/api/notices`, { headers: t })).json()).toEqual({ canAnswer: false, notices: [], open: 0, olderClosed: 0, errors: [] })
    expect((await answer(s.desk, t, { answer: 'update', at: T0 })).status).toBe(503)
  })

  it('the dashboard socket carries no answer', () => {
    expect(dashboardCommandRefusal({ type: 'notice.answer', id: ASK.id, answer: 'update' })).toBeTruthy()
  })
})

// ── The page ──
function scripts(): string {
  const out: string[] = []
  const re = /<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) out.push(m[1]!)
  return out.join('\n')
}
const js = scripts()
function fnSource(name: string): string {
  const start = js.indexOf(`function ${name}(`)
  expect(start, `function ${name} not found`).toBeGreaterThan(-1)
  const close = /\r?\n\}\r?\n/.exec(js.slice(start))
  return js.slice(start, start + close!.index + close![0].length)
}
const page = new Function(`${['pad2', 'clockText', 'whenText', 'noticeBadge', 'noticeModel', 'noticesDrawnKey'].map(fnSource).join('\n')}; return { noticeBadge, noticeModel, noticesDrawnKey };`)() as {
  noticesDrawnKey: (state: { view: unknown; error: string | null; busy: string | null; said: Record<string, string> }, day: string) => string
  noticeBadge: (view: { open: number } | null) => { count: string; label: string }
  noticeModel: (n: ListedNotice, canAnswer: boolean, busy: string | null, nowIso: string) =>
    { title: string; meta: string; body: string; question: string; buttons: Array<{ id: string; label: string }>; ended: string; open: boolean }
}
const NOW = '2026-12-14T20:00:00.000Z'
const listed = (over: Partial<ListedNotice> = {}): ListedNotice => ({ ...ASK, firstAt: T0, at: T0, closed: null, ...over })

describe('the count on the tab', () => {
  it('shows how many are open, nothing when none are or nothing was read, and never a wide number', () => {
    expect(page.noticeBadge({ open: 2 })).toEqual({ count: '2', label: 'Notices, 2 not answered' })
    expect(page.noticeBadge({ open: 0 })).toEqual({ count: '', label: 'Notices' })
    expect(page.noticeBadge(null)).toEqual({ count: '', label: 'Notices' })
    expect(page.noticeBadge({ open: 12 }).count).toBe('9+')
  })
})

describe('one notice as the page shows it', () => {
  it('open, at the desk: who says it and when, the words as they are, the question and its answers', () => {
    const m = page.noticeModel(listed(), true, null, NOW)
    expect(m).toMatchObject({ title: ASK.title, body: ASK.body, question: 'Update?', ended: '', open: true, buttons: ASK.question!.answers })
    expect(m.meta).toMatch(/^build check · today \d+:\d\d (AM|PM)$/)
  })
  it('renewed since it was first said, it says since when', () => {
    expect(page.noticeModel(listed({ firstAt: '2026-12-11T16:00:00.000Z' }), true, null, NOW).meta).toMatch(/ · first said Fri \d+:\d\d (AM|PM)$/)
  })
  it('on a phone there is no button, and it says where it is answered', () => {
    const m = page.noticeModel(listed(), false, null, NOW)
    expect(m.buttons).toEqual([])
    expect(m.question).toBe('Update? (Answered at the CynCo PC.)')
  })
  it('no button while an answer is on its way', () => {
    expect(page.noticeModel(listed(), true, ASK.id, NOW).buttons).toEqual([])
  })
  it('one that asks nothing has the one button that says it was read', () => {
    const { question: _q, ...plain } = listed()
    expect(page.noticeModel(plain as ListedNotice, true, null, NOW)).toMatchObject({ question: '', buttons: [{ id: 'seen', label: 'Seen' }] })
    expect(page.noticeModel(plain as ListedNotice, false, null, NOW)).toMatchObject({ question: '', buttons: [] })
  })
  it('answered, it shows the answer and when; taken back, why', () => {
    expect(page.noticeModel(listed({ closed: { answer: 'update', label: 'Yes, update', at: NOW } }), true, null, NOW))
      .toMatchObject({ open: false, buttons: [], ended: expect.stringMatching(/^You answered "Yes, update", today \d+:\d\d (AM|PM)\.$/) })
    expect(page.noticeModel(listed({ closed: { withdrawn: 'b13267 serves now.', at: NOW } }), true, null, NOW))
      .toMatchObject({ open: false, buttons: [], ended: expect.stringMatching(/^Over since today \d+:\d\d (AM|PM): b13267 serves now\.$/) })
  })
})

describe('the section in the page', () => {
  it('is a tab of its own whose count is an attribute, so the tab keeps its name', () => {
    expect(html).toMatch(/<button class="nav" id="tabNotices" data-screen="notices" onclick="switchTab\('notices'\)">Notices<\/button>/)
    expect(html).toContain('<div id="tab-notices" class="tab-content" data-screen="notices">')
    expect(html).toMatch(/\.nav\[data-count\]::after, \.icon-btn\[data-count\]::after \{ content: attr\(data-count\);/)
  })
  it('writes the count on the row and on the menu button, which is what a phone shows, and takes it off both', () => {
    const made = (): { attrs: Record<string, string> } & Record<string, unknown> => {
      const attrs: Record<string, string> = {}
      return { attrs, setAttribute: (n: string, v: string) => { attrs[n] = v }, removeAttribute: (n: string) => { delete attrs[n] } }
    }
    const els: Record<string, ReturnType<typeof made>> = { tabNotices: made(), menuBtn: made() }
    const state = { view: { open: 2 } as { open: number } }
    const draw = new Function('document', 'noticesState', `${fnSource('noticeBadge')}\n${fnSource('renderNotices')}\nreturn renderNotices;`)({ getElementById: (id: string) => els[id] ?? null }, state) as () => void
    draw()
    expect(els.tabNotices!.attrs).toEqual({ 'data-count': '2', 'aria-label': 'Notices, 2 not answered' })
    expect(els.menuBtn!.attrs).toEqual({ 'data-count': '2', 'aria-label': 'Menu. Notices, 2 not answered' })
    state.view = { open: 0 }
    draw()
    expect(els.tabNotices!.attrs).toEqual({ 'aria-label': 'Notices' })
    expect(els.menuBtn!.attrs).toEqual({ 'aria-label': 'Menu' })
  })
  it('draws what waits above what is over, and says why an answer was not kept on one that closed meanwhile', async () => {
    const over = listed({ id: 'over', title: 'Over now', closed: { withdrawn: 'b2 serves now.', at: NOW } })
    const p = runPage({ answers: path => (path.startsWith('/api/notices') ? { canAnswer: true, notices: [listed(), over], open: 1, olderClosed: 3, errors: ['x.json: not read'] } : undefined) })
    await p.connect()
    p.eval("noticesState.said = { over: 'Not kept: it was over.' }; renderNotices()")
    const body = p.el('noticesBody')
    expect(body.children.map(c => c.className)).toEqual(['sec', 'card notice open', 'sec', 'card', 'stack-note', 'stack-note bad'])
    expect(body.children[0]!.textContent).toBe('Waiting for you')
    expect(body.children[1]!.querySelectorAll('button').map(b => b.textContent)).toEqual(['Yes, update', 'Not now'])
    const past = body.children[3]!.children[0]!
    expect(past.querySelector('summary')!.textContent).toMatch(/^Over now.*: b2 serves now\.$/)
    // Outside the part that opens: it is read without a press.
    expect(past.lastElementChild!.textContent).toBe('Not kept: it was over.')
    expect(body.children[4]!.textContent).toBe('3 older ones are kept in the notices folder of the CynCo home.')
  })
  it('every word of a notice is set as text, never as markup', () => {
    for (const f of ['renderNotices', 'noticeElement']) expect(fnSource(f)).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/)
  })
  it('is read when the page connects, every minute, and when the tab is opened', () => {
    expect(js).toMatch(/setInterval\(loadNotices, 60000\)/)
    expect(fnSource('switchTab')).toMatch(/if \(name === 'notices'\) loadNotices\(\);/)
    expect(js).toMatch(/if \(typeof loadNotices === 'function'\) loadNotices\(\);/)
  })
  it('is drawn again when the day changes, because a time is said as "today"; within a day only when what was read changed (F343)', () => {
    const state = { view: { notices: [listed()], open: 1 }, error: null, busy: null, said: {} }
    const key = page.noticesDrawnKey
    expect(key({ ...state }, 'Mon Dec 14 2026')).toBe(key(state, 'Mon Dec 14 2026'))
    expect(key(state, 'Tue Dec 15 2026')).not.toBe(key(state, 'Mon Dec 14 2026'))
    expect(key({ ...state, error: 'Failed to fetch' }, 'Mon Dec 14 2026')).not.toBe(key(state, 'Mon Dec 14 2026'))
    expect(fnSource('renderNotices')).toContain('noticesDrawnKey(noticesState, new Date().toDateString())')
  })
  it('a notice taken back between the read and the click is shown as it now is', () => {
    const h = scratch('cynco-notices-page-')
    postNotice(h, ASK, () => new Date(T0))
    withdrawNotice(h, ASK.id, 'b13267 serves now.')
    expect(page.noticeModel(listNotices(h).notices[0]!, true, null, NOW).open).toBe(false)
  })
})
