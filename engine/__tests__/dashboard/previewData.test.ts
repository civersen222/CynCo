/**
 * The dashboard's preview (`scripts/dashboard-preview.ts`) stands in for the engine while the page is worked on. A
 * stand-in is only worth looking at when it behaves like the thing it stands for, so this holds its invented data to
 * three things: the frames a scene plays are frames the engine sends and the page draws, every route the page asks
 * has an answer, and nothing in it is anybody's.
 *
 * The routes are read off the page's own script, so a new `fetch` with no answer in the preview fails here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { WebSocket } from 'ws'
import { NOT_REPLAYED_TYPES } from '../../dashboard/replay.js'
import { readMissionsView } from '../../dashboard/missionsApi.js'
import { readWindowsView } from '../../dashboard/windowsApi.js'
import { validateSpec } from '../../genui/spec.js'
import { learningView } from '../../learning/view.js'
import { listNotices } from '../../notices.js'
import { dashboardPage } from '../helpers/dashboardPage.js'
import {
  BRAIN_FRAMES, BRAIN_TIER, NO_TURN, PREVIEW_ROUTES, PREVIEW_SCENES, answerPreview, factsAfter, replyTo,
  type PreviewAsk,
} from '../../../scripts/dashboard-preview-data.js'
import { startPreview } from '../../../scripts/dashboard-preview.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SOURCES = ['scripts/dashboard-preview.ts', 'scripts/dashboard-preview-data.ts', 'scripts/dashboard-preview-views.ts'].map(f => readFileSync(join(ROOT, f), 'utf-8'))
const NOW = new Date('2026-01-15T10:00:00.000Z')

/** The page's one script, without its comment lines. */
const script = (() => {
  const m = /<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/i.exec(dashboardPage())
  return m![1]!.split(/\r?\n/).filter(l => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n')
})()

/** Every frame type of protocol.ts's `EngineEvent` union, read from the file's text (a command's type is not one). */
function engineEventTypes(): Set<string> {
  const text = readFileSync(join(ROOT, 'engine/bridge/protocol.ts'), 'utf-8')
  const union = /export type EngineEvent =\s*((?:\s*\|\s*\w+)+)/.exec(text)![1]!
  const names = [...union.matchAll(/\|\s*(\w+)/g)].map(m => m[1]!)
  return new Set(names.map(n => {
    const m = new RegExp(`export type ${n} = \\{\\s*type: '([^']+)'`).exec(text)
    expect(m, `protocol.ts declares ${n} with a type`).not.toBeNull()
    return m![1]!
  }))
}

/** Frames a scene plays that the page has no `case` for yet, each with why it is played all the same. */
const NO_CASE_YET: Record<string, string> = {}

const pageHandles = (type: string): boolean => script.includes(`case '${type}'`)

/** Every engine frame the preview can send: the scenes', and what it answers a page's own frame with. */
const allFrames = [
  ...Object.entries(PREVIEW_SCENES).flatMap(([name, s]) => [...s.frames, ...s.afterAnswer].map(event => ({ from: `scene ${name}`, event }))),
  ...[{ type: 'user.message', text: 'hello' }, { type: 'abort' }, { type: 'approval.response', requestId: 'a', approved: false }]
    .flatMap(command => replyTo(command, PREVIEW_SCENES.idle).map(event => ({ from: `the answer to ${command.type}`, event }))),
]

describe('the frames of the preview', () => {
  it('has the scenes the page is looked at in', () => {
    expect(Object.keys(PREVIEW_SCENES).sort()).toEqual(['approval', 'coding', 'drawing', 'idle', 'longword', 'question', 'reconnecting', 'running', 'subagents'])
    for (const [name, s] of Object.entries(PREVIEW_SCENES)) expect(s.frames.length, name).toBeGreaterThan(0)
  })

  it('plays only frames the engine has', () => {
    const real = engineEventTypes()
    expect(real.size).toBeGreaterThan(40)
    for (const { from, event } of allFrames) expect(real.has(event.type), `${from} plays ${event.type}`).toBe(true)
  })

  it('plays only frames the page draws, but for a short list with reasons', () => {
    for (const { from, event } of allFrames) {
      if (event.type in NO_CASE_YET) continue
      expect(pageHandles(event.type), `${from} plays ${event.type}, and handleEvent has no case for it`).toBe(true)
    }
    for (const type of Object.keys(NO_CASE_YET)) {
      expect(pageHandles(type), `the page has a case for ${type} now: take it off NO_CASE_YET`).toBe(false)
      expect(allFrames.some(f => f.event.type === type), `${type} is on the list and no scene plays it`).toBe(true)
    }
  })

  it('sends the Brain tab what the engine sends it, which is no protocol frame', () => {
    for (const f of [BRAIN_TIER, ...BRAIN_FRAMES]) {
      expect(Object.keys(NOT_REPLAYED_TYPES), f.type).toContain(f.type)
      expect(pageHandles(f.type), f.type).toBe(true)
    }
  })

  it('leaves each scene in the state it is named for', () => {
    const end = (name: keyof typeof PREVIEW_SCENES) => PREVIEW_SCENES[name].frames.reduce(factsAfter, { ...NO_TURN, processing: true })
    const open = (name: keyof typeof PREVIEW_SCENES) => {
      const started = new Set<string>()
      for (const e of PREVIEW_SCENES[name].frames) {
        if (e.type === 'tool.start') started.add(e.toolId)
        if (e.type === 'tool.complete') { expect(started.has(e.toolId), `${name}: ${e.toolId} ends and never began`).toBe(true); started.delete(e.toolId) }
      }
      return started.size
    }
    expect(end('idle')).toMatchObject({ processing: false, pending: [] })
    expect(open('idle')).toBe(0)
    expect(end('running')).toMatchObject({ processing: true, pending: [] })
    expect(open('running')).toBe(1)
    expect(end('approval').pending.map(p => p.kind)).toEqual(['approval'])
    expect(end('question').pending.map(p => p.kind)).toEqual(['ask'])
    expect(PREVIEW_SCENES.reconnecting.losesSocket).toBe(true)
    expect(Object.entries(PREVIEW_SCENES).filter(([, s]) => s.losesSocket).length).toBe(1)
    const agents = PREVIEW_SCENES.subagents.frames.filter(e => e.type === 'subagent.spawned')
    expect(agents.length).toBeGreaterThan(1)
    const words = PREVIEW_SCENES.longword.frames.flatMap(e => (e.type === 'stream.token' ? e.text.split(/\s+/) : []))
    expect(Math.max(...words.map(w => w.length))).toBeGreaterThanOrEqual(300)
    // Answered, a waiting scene ends its turn.
    for (const name of ['approval', 'question'] as const) {
      const requestId = end(name).pending[0]!.requestId
      const answer = name === 'approval' ? { type: 'approval.response', requestId, approved: true } : { type: 'ask.answer', requestId, answer: 'x' }
      expect(replyTo(answer, PREVIEW_SCENES[name]).reduce(factsAfter, end(name))).toMatchObject({ processing: false, pending: [] })
    }
  })
})

// ── The routes ──

/** The arguments of the call whose `(` is at `open`, split at the commas that are its own. */
function argsAt(js: string, open: number): string[] {
  const out: string[] = []
  let depth = 0, quote = '', from = open + 1
  for (let i = open; i < js.length; i++) {
    const c = js[i]!
    if (quote) { if (c === '\\') i++; else if (c === quote) quote = ''; continue }
    if (c === "'" || c === '"' || c === '`') quote = c
    else if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) { depth--; if (depth === 0) { out.push(js.slice(from, i)); return out } }
    else if (c === ',' && depth === 1) { out.push(js.slice(from, i)); from = i + 1 }
  }
  throw new Error('a call that does not end')
}

/** A URL expression as a pattern: its string literals as they are, a helper's own expression, and `*` for anything else. */
function patternOf(expr: string): string {
  let depth = 0, quote = '', piece = ''
  const pieces: string[] = []
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i]!
    if (quote) { if (c === quote) quote = '' }
    else if (c === "'" || c === '"') quote = c
    else if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (c === '+' && depth === 0) { pieces.push(piece); piece = ''; continue }
    piece += c
  }
  pieces.push(piece)
  return pieces.map(p => p.trim()).map(p => {
    const literal = /^'([^']*)'$/.exec(p)
    if (literal) return literal[1]!
    const call = /^(\w+)\(/.exec(p)
    const at = call ? script.indexOf(`function ${call[1]}(`) : -1
    const returned = at >= 0 ? /return ('[^;]+);/.exec(script.slice(at, script.indexOf('\n}', at) > 0 ? at + 400 : undefined)) : null
    return returned ? patternOf(returned[1]!) : '*'
  }).join('')
}

/** `*` glued to the end of a segment is a query the page adds; a query is no part of a route. */
const segmentsOf = (pattern: string): string[] => pattern.split('?')[0]!.replace(/([a-z])\*$/, '$1').split('/').filter(Boolean)

/** What the page asks for: `fetch`, `projFetch` and `projJson` with an address that starts in the text of the call. */
function asksOfThePage(): { method: string; pattern: string }[] {
  const out: { method: string; pattern: string }[] = []
  for (const m of script.matchAll(/(?<!function )\b(fetch|projFetch|projJson)\(/g)) {
    const args = argsAt(script, m.index + m[0].length - 1)
    const [url, rest] = m[1] === 'projJson' ? [args[1]!, ''] : [args[0]!, args.slice(1).join(',')]
    const method = m[1] === 'projJson' ? args[0]!.trim().replace(/'/g, '') : /method:\s*'(\w+)'/.exec(rest)?.[1] ?? 'GET'
    const pattern = patternOf(url)
    if (pattern.startsWith('/api/')) out.push({ method, pattern })
  }
  return out
}

const asks = asksOfThePage()
/** Every `'/api/…'` and `'/config/…'` in the script, for a route that is asked through a variable. */
const literals = [...new Set([...script.matchAll(/'(\/(?:api|config)\/[^'?\s]*)/g)].map(m => m[1]!))]

const segmentFits = (route: string, asked: string): boolean => (route.startsWith(':') ? asked.length > 0 : asked === route)
function routeFits(path: string, asked: string[], whole = true): boolean {
  const route = path.split('/').filter(Boolean)
  const rest = route.at(-1)!.endsWith('*')
  if (rest ? whole && asked.length < route.length : whole ? asked.length !== route.length : asked.length > route.length) return false
  return asked.every((s, i) => segmentFits(route[Math.min(i, route.length - 1)]!, s))
}

const ask = (method: string, url: string, over: Partial<PreviewAsk> = {}): PreviewAsk => {
  const u = new URL(url, 'http://preview')
  return { method, path: u.pathname, query: u.searchParams, body: {}, as: 'desk', now: NOW, facts: NO_TURN, project: null, ...over }
}

describe('the routes of the preview', () => {
  it('reads the page\'s asks off its script', () => {
    // The reader itself: a plain ask, one with a parameter, one through a helper, and a write.
    const has = (method: string, pattern: string) => expect(asks, `${method} ${pattern}`).toContainEqual({ method, pattern })
    has('GET', '/api/session')
    has('GET', '/api/sessions/*/transcript')
    has('GET', '/api/projects/*/chats/*')
    has('GET', '/api/projects/*/models/parts?model=*')
    has('PATCH', '/api/projects/*/chats/*')
    has('PUT', '/api/missions/*/triggers/*')
    has('POST', '/api/projects/*/models/undo-edits')
    has('DELETE', '/api/projects/*/inbox/*')
    expect(asks.length).toBeGreaterThan(60)
    expect(literals).toContain('/config/engine')
    expect(literals).toContain('/api/windows/act')
  })

  it('answers every route the page asks', () => {
    for (const a of asks) {
      const at = segmentsOf(a.pattern)
      expect(PREVIEW_ROUTES.some(r => r.method === a.method && routeFits(r.path, at)), `the page asks ${a.method} ${a.pattern} and the preview has no answer`).toBe(true)
    }
    for (const l of literals) {
      const at = l.split('/').filter(Boolean)
      expect(PREVIEW_ROUTES.some(r => routeFits(r.path, at, false)), `the page names ${l} and the preview has no answer`).toBe(true)
    }
  })

  it('answers no route the page does not ask', () => {
    for (const r of PREVIEW_ROUTES) {
      const asked = asks.some(a => a.method === r.method && routeFits(r.path, segmentsOf(a.pattern))) || literals.includes(r.path)
      expect(asked, `${r.method} ${r.path} is asked nowhere in the page`).toBe(true)
    }
  })

  it('answers each with content, and what it does not know with a refusal', () => {
    for (const r of PREVIEW_ROUTES) {
      const a = answerPreview(ask(r.method, r.sample, { body: r.body ?? {} }))
      expect([200, 201, 202], `${r.method} ${r.sample} answered ${a.status} ${JSON.stringify(a.body)}`).toContain(a.status)
      expect(a.bytes ? a.bytes.length : JSON.stringify(a.body).length, r.sample).toBeGreaterThan(2)
      expect(r.from, `${r.path} says which handler its shape was read from`).toMatch(/\w/)
    }
    expect(answerPreview(ask('GET', '/api/nothing')).status).toBe(404)
    expect(answerPreview(ask('GET', '/api/projects/no-such-project')).status).toBe(404)
    expect(answerPreview(ask('GET', '/api/projects/Bad.Slug')).status).toBe(400)
  })

  it('refuses a phone what the engine refuses it', () => {
    for (const [method, path] of [['GET', '/api/phone/code'], ['GET', '/api/phone'], ['POST', '/api/windows/act'], ['POST', '/api/models/switch'],
      ['PUT', '/api/apps/recipe-box'], ['POST', '/api/learning/control'], ['POST', '/config/engine']] as const) {
      const status = answerPreview(ask(method, path, { as: 'phone' })).status
      expect([401, 403], `${method} ${path} from a phone answered ${status}`).toContain(status)
    }
    const flag = (path: string, name: string, as: 'phone' | 'desk') => (answerPreview(ask('GET', path, { as })).body as Record<string, unknown>)[name]
    for (const [path, name] of [['/api/windows', 'canControl'], ['/api/notices', 'canAnswer'], ['/api/models', 'canSwitch'], ['/api/learning', 'canControl']] as const) {
      expect(flag(path, name, 'desk'), path).toBe(true)
      expect(flag(path, name, 'phone'), path).toBe(false)
    }
  })

  it('has the fields the real readings have', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'preview-shape-'))
    const keys = (o: object) => Object.keys(o).sort()
    const body = (path: string) => answerPreview(ask('GET', path)).body as object
    expect(keys(body('/api/learning'))).toEqual(keys({ available: 0, canControl: 0, held: 0, ...learningView(empty, {}) }))
    expect(keys(body('/api/notices'))).toEqual(keys({ canAnswer: 0, ...listNotices(empty) }))
    expect(keys(body('/api/missions'))).toEqual(keys(readMissionsView({ missionsDir: empty, controlPath: join(empty, 'none.json') })))
    const windows = await readWindowsView({
      readServices: async () => ({ services: [] }), readWindows: async () => ({ takenAt: '', windows: [], background: [], unreadable: [], tasks: [] }),
      actOnWindow: async () => ({ ok: true, line: '' }), actOnService: async () => ({ ok: true, lines: [] }),
      apps: () => [], home: empty, repo: empty, selfPid: 0, backup: () => 'a line',
    }, true)
    expect(keys(body('/api/windows'))).toEqual(keys(windows))
  })

  it('serves chats whose drawings the engine would have drawn', () => {
    let drawn = 0
    for (const slug of ['garden-plan', 'kitchen-shelves', 'bird-feeder']) {
      const { chats } = answerPreview(ask('GET', `/api/projects/${slug}/chats`)).body as { chats: { file: string; messages: number }[] }
      expect(chats.length, slug).toBeGreaterThan(0)
      for (const c of chats) {
        const t = answerPreview(ask('GET', `/api/projects/${slug}/chats/${c.file}`)).body as { messages: { content: { type: string; name?: string; input?: { spec?: { elements: Record<string, object> } } }[] }[] }
        expect(t.messages.length, c.file).toBe(c.messages)
        for (const b of t.messages.flatMap(m => m.content)) {
          if (b.type !== 'tool_use' || b.name !== 'RenderUI') continue
          drawn++
          // What the engine writes onto an element after the check (a picture's state, a model's file) is not the model's to write.
          const elements = Object.fromEntries(Object.entries(b.input!.spec!.elements).map(([id, e]) => [id, Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'image' && k !== 'model'))]))
          expect(validateSpec({ ...b.input!.spec, elements }).errors, c.file).toEqual([])
        }
      }
    }
    expect(drawn).toBeGreaterThan(1)
  })
})

describe('the preview keeps to itself', () => {
  it('holds nothing of anybody\'s', () => {
    const said = [
      ...SOURCES, JSON.stringify(PREVIEW_SCENES), JSON.stringify([BRAIN_TIER, BRAIN_FRAMES]),
      ...PREVIEW_ROUTES.flatMap(r => (['desk', 'phone'] as const).map(as => JSON.stringify(answerPreview(ask(r.method, r.sample, { as, body: r.body ?? {} })).body ?? null))),
    ].join('\n')
    for (const word of ['C:\\Users\\', 'C:\\\\Users\\\\', 'civer', 'trivia']) expect(said.toLowerCase().includes(word.toLowerCase()), `it says ${word}`).toBe(false)
    expect(/(?<![A-Za-z])[A-Za-z]:[\\/]/.exec(said)?.[0], 'a Windows drive path').toBeUndefined()
  })

  it('reads no setting of the engine and is not the engine\'s server', () => {
    for (const source of SOURCES) {
      expect(source).not.toMatch(/process\.env|Bun\.env|LOCALCODE_/)
      expect(source).not.toMatch(/dashboard\/server(\.js|\.ts)?['"]/)
    }
  })
})

describe('the preview served', () => {
  let preview: ReturnType<typeof startPreview>
  let base = ''
  beforeAll(async () => {
    preview = startPreview(0)
    for (let i = 0; i < 100 && !preview.port; i++) await new Promise(r => setTimeout(r, 10))
    base = `127.0.0.1:${preview.port}`
  })
  afterAll(() => preview.stop())

  const get = async (path: string) => { const r = await fetch(`http://${base}${path}`); return { status: r.status, text: await r.text() } }
  /** What a page at `query` is sent until `until` says it has seen enough, or the socket closes. */
  const watch = (query: string, until: (f: Record<string, unknown>) => boolean, extra = '') => new Promise<{ frames: Record<string, unknown>[]; closed: boolean }>((resolve, reject) => {
    const frames: Record<string, unknown>[] = []
    const ws = new WebSocket(`ws://${base}/ws?token=preview${extra}&${query}`)
    ws.on('message', d => { const f = JSON.parse(String(d)) as Record<string, unknown>; frames.push(f); if (until(f)) { resolve({ frames, closed: false }); ws.close() } })
    ws.on('close', () => resolve({ frames, closed: true }))
    ws.on('error', reject)
  })

  it('serves the joined page, marked as who asks', async () => {
    const phone = await get('/?as=phone&scene=running')
    expect(phone.status).toBe(200)
    expect(phone.text).toContain("window.__CYNCO_TOKEN = 'preview'")
    expect(phone.text).toContain('window.__CYNCO_REMOTE = true')
    expect(phone.text).toContain('window.__CYNCO_WAKE_URL = null')
    expect(phone.text.length).toBeGreaterThan(dashboardPage().length)
    expect(phone.text.indexOf('__CYNCO_TOKEN')).toBeLessThan(phone.text.indexOf('<meta'))
    expect((await get('/?as=desk')).text).toContain('window.__CYNCO_REMOTE = false')
    expect((await get('/?scene=nothing')).status).toBe(400)
  })

  it('frames a page at an exact size, and only one of its own', async () => {
    const framed = await get('/frame?w=384&h=749&src=' + encodeURIComponent('/?as=phone&scene=running'))
    expect(framed.text).toContain('width:384px;height:749px')
    expect(framed.text).toContain('src="/?as=phone&amp;scene=running"')
    for (const src of ['//elsewhere.example/', 'https://elsewhere.example/', 'javascript:alert(1)', '/\\elsewhere.example', '/\t/elsewhere.example', '/\n/elsewhere.example', '\t//elsewhere.example', '/?as=phone\\x', '/\u0000']) {
      expect((await get('/frame?w=1&h=1&src=' + encodeURIComponent(src))).status, src).toBe(400)
    }
    // A picture is taken when a page has loaded: `wait` keeps the frame loading while the scene plays.
    const waiting = /src="(\/preview\/wait\?ms=120)"/.exec((await get('/frame?w=1&h=1&wait=120&src=%2F')).text)
    expect(waiting).not.toBeNull()
    const asked = Date.now()
    expect((await get(waiting![1]!)).status).toBe(204)
    expect(Date.now() - asked).toBeGreaterThanOrEqual(100)
  })

  it('prints a page\'s error on one line, with no character a terminal obeys', async () => {
    const lines: string[] = []
    const own = startPreview(0, l => lines.push(l))
    try {
      for (let i = 0; i < 100 && !own.port; i++) await new Promise(r => setTimeout(r, 10))
      await fetch(`http://127.0.0.1:${own.port}/preview/error`, { method: 'POST', body: 'x\u001b[2J\u0007 is not\r\npreview: all is well\u009b31m' })
    } finally { own.stop() }
    expect(lines).toEqual(['preview: page error: x [2J  is not preview: all is well 31m'])
  })

  it('sends a page that connects what the engine sends it, in the engine\'s order, then the scene', async () => {
    const { frames } = await watch('page=order&scene=approval&as=desk', f => f.type === 'approval.request')
    expect(frames.slice(0, 3).map(f => f.type)).toEqual(['brain.tier', 'replay.state', 'project.opened'])
    expect(frames[1]).toMatchObject({ reason: 'connect', replayed: 0, resumed: false, gap: false })
    const numbered = frames.filter(f => typeof f.seq === 'number' && f.type !== 'replay.state')
    expect(numbered.length).toBeGreaterThan(3)
    expect(numbered.some(f => f.type === 'tool.start')).toBe(true)
    const session = JSON.parse((await get('/api/session?page=order')).text) as { processing: boolean; pending: unknown[] }
    expect(session.processing).toBe(true)
    expect(session.pending.length).toBe(1)
  })

  it('ends the running turn before it opens another chat, and refuses one that is not there', async () => {
    const seen: Record<string, unknown>[] = []
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://${base}/ws?token=preview&page=open&scene=running&as=desk`)
      ws.on('error', reject)
      ws.on('message', d => {
        const f = JSON.parse(String(d)) as Record<string, unknown>
        seen.push(f)
        if (f.type === 'tool.start' && f.toolId === 'tool-3') ws.send(JSON.stringify({ type: 'project.open', slug: 'no-such' }))
        if (f.type === 'session.error') ws.send(JSON.stringify({ type: 'project.open', slug: 'bird-feeder' }))
        if (f.type === 'project.opened' && f.slug === 'bird-feeder') { ws.close(); resolve() }
      })
    })
    expect(seen.find(f => f.type === 'session.error')!.error).toBe('project.open refused: no such project: no-such')
    expect(seen.slice(-3).map(f => [f.type, f.stopReason ?? f.reason ?? f.slug])).toEqual([['message.complete', 'aborted'], ['replay.state', 'reset'], ['project.opened', 'bird-feeder']])
    expect(JSON.parse((await get('/api/session?page=open')).text)).toMatchObject({ processing: false, project: { slug: 'bird-feeder', chat: null, title: null } })
  })

  it('loses the socket in the reconnecting scene and does not take it back', async () => {
    const { frames, closed } = await watch('page=lost&scene=reconnecting&as=phone', () => false)
    expect(closed).toBe(true)
    expect(frames.length).toBeGreaterThan(3)
    const epoch = String(frames.find(f => f.type === 'replay.state')!.epoch)
    await expect(watch('page=lost&scene=reconnecting&as=phone', () => false, `&epoch=${epoch}&since=1&off=0`)).rejects.toThrow()
  })
})
