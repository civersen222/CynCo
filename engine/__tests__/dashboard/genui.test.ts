/**
 * Generative UI on the Chat tab (engine/genui + design §5, §8 A1/A2/A7/A9).
 *
 * The engine emits `ui.render` frames for a RenderUI call — partial while the
 * arguments stream, one final frame after it ran, `spec: null` when it was
 * withdrawn — and the page draws them with a vanilla-DOM renderer, one
 * function per catalog component. Clicks go back as `ui.action` with the
 * surface's input values; FollowUps chips are ordinary user messages.
 *
 * Three layers:
 *   1. string-level: the arms, the frame types and every catalog name as a
 *      renderer key — read from engine/genui/catalog.ts so the page cannot
 *      drift from the engine;
 *   2. the renderer under a small DOM stub (createElement/createElementNS
 *      returning plain nodes): the prompt's worked example, partial/final,
 *      state across re-renders, visible, Tabs, clicks, the four charts;
 *   3. `upsertSurface`: surface identity across partial and final frames,
 *      in-place re-render of an older surface, withdrawal.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { GENUI_CATALOG } from '../../genui/catalog.js'
import { PROJECT_IMAGE_PATH_RE, PROJECT_MODEL_PATH_RE } from '../../genui/spec.js'
import { asciiStl, binaryStl, box } from '../print3d/fixtures.js'
import { genuiExampleCall } from '../../genui/prompt.js'
import { uiRequestReason } from '../../genui/intent.js'
import { isFollowUp } from '../../genui/actions.js'
import { validateCommand } from '../../bridge/commandSchema.js'

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../dashboard/index.html'), 'utf-8')

function scripts(): string {
  const out: string[] = []
  const re = /<script([^>]*)>([\s\S]*?)<\/script\s*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) out.push(m[2])
  return out.join('\n')
}

/** The markdown + generative UI section of the page script, between its headers. */
function genuiSection(): string {
  const js = scripts()
  const start = js.indexOf('// ── Markdown (assistant prose)')
  const end = js.indexOf('// ── end generative UI')
  expect(start, 'markdown section header not found').toBeGreaterThan(-1)
  expect(end, 'generative UI end marker not found').toBeGreaterThan(start)
  return js.slice(start, end)
}

function fnSource(name: string): string {
  const js = scripts()
  const start = js.indexOf('function ' + name + '(')
  expect(start, `function ${name} not found`).toBeGreaterThan(-1)
  let depth = 0
  for (let i = js.indexOf('{', start); i < js.length; i++) {
    if (js[i] === '{') depth++
    else if (js[i] === '}') { depth--; if (depth === 0) return js.slice(start, i + 1) }
  }
  throw new Error('unbalanced braces for ' + name)
}

// ── A minimal DOM ──────────────────────────────────────────
// Enough of the element API for the renderer: tree, attributes, dataset,
// classList, listeners, form properties, and a selector matcher for
// `.cls`, `#id`, `tag`, `[attr="v"]` compounds with descendant chains.

type Listener = (ev?: unknown) => void

class Node {
  tagName: string
  nodeName: string
  namespaceURI: string | null
  attrs: Record<string, string> = {}
  dataset: Record<string, string> = {}
  childNodes: Node[] = []
  parentNode: Node | null = null
  style: Record<string, string> = {}
  listeners: Record<string, Listener[]> = {}
  className = ''
  value: unknown = ''
  checked = false
  disabled = false
  selected = false
  required = false
  type = ''
  name = ''
  id = ''
  rows = 0
  min = ''
  max = ''
  step = ''
  href = ''
  title = ''
  placeholder = ''
  onclick: Listener | null = null
  scrollTop = 0
  scrollHeight = 0
  _text = ''
  _html = ''
  __genui?: unknown

  constructor(tag: string, ns: string | null = null) {
    this.tagName = tag.toUpperCase()
    this.nodeName = tag
    this.namespaceURI = ns
  }
  get textContent(): string {
    if (this._html) return this._html.replace(/<[^>]+>/g, '')
    return this._text + this.childNodes.map(c => c.textContent).join('')
  }
  set textContent(v: string) { this._text = String(v); this._html = ''; this.childNodes.forEach(c => { c.parentNode = null }); this.childNodes = [] }
  get innerHTML(): string { return this._html }
  set innerHTML(v: string) { this._html = String(v); this._text = ''; this.childNodes.forEach(c => { c.parentNode = null }); this.childNodes = [] }
  get children(): Node[] { return this.childNodes }
  get firstChild(): Node | null { return this.childNodes[0] ?? null }
  get lastChild(): Node | null { return this.childNodes[this.childNodes.length - 1] ?? null }
  get firstElementChild(): Node | null { return this.firstChild }
  get lastElementChild(): Node | null { return this.lastChild }
  get nextSibling(): Node | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return this.parentNode.childNodes[i + 1] ?? null
  }
  appendChild(c: Node): Node {
    if (c.parentNode) c.parentNode.removeChild(c)
    this.childNodes.push(c); c.parentNode = this
    return c
  }
  insertBefore(c: Node, ref: Node | null): Node {
    if (!ref) return this.appendChild(c)
    if (c.parentNode) c.parentNode.removeChild(c)
    const i = this.childNodes.indexOf(ref)
    if (i < 0) throw new Error('insertBefore: ref is not a child')
    this.childNodes.splice(i, 0, c); c.parentNode = this
    return c
  }
  removeChild(c: Node): Node {
    const i = this.childNodes.indexOf(c)
    if (i < 0) throw new Error('removeChild: not a child')
    this.childNodes.splice(i, 1); c.parentNode = null
    return c
  }
  setAttribute(k: string, v: unknown): void {
    this.attrs[k] = String(v)
    if (k === 'class') this.className = String(v)
    if (k === 'id') this.id = String(v)
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v)
  }
  getAttribute(k: string): string | null {
    if (k === 'class') return this.className
    return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null
  }
  hasAttribute(k: string): boolean { return Object.prototype.hasOwnProperty.call(this.attrs, k) }
  get classList() {
    const self = this
    const list = () => self.className.split(/\s+/).filter(Boolean)
    return {
      add: (...cs: string[]) => { const l = list(); cs.forEach(c => { if (!l.includes(c)) l.push(c) }); self.className = l.join(' ') },
      remove: (...cs: string[]) => { self.className = list().filter(c => !cs.includes(c)).join(' ') },
      contains: (c: string) => list().includes(c),
      toggle: (c: string, force?: boolean) => { const on = force === undefined ? !list().includes(c) : force; if (on) self.classList.add(c); else self.classList.remove(c); return on },
    }
  }
  addEventListener(type: string, fn: Listener): void { (this.listeners[type] = this.listeners[type] ?? []).push(fn) }
  fire(type: string, ev: unknown = {}): void {
    if (type === 'click' && this.disabled) return
    if (type === 'click' && this.onclick) this.onclick(ev)
    for (const fn of this.listeners[type] ?? []) fn(ev)
  }
  /** Every descendant, depth first. */
  descendants(): Node[] { const out: Node[] = []; const walk = (n: Node) => { for (const c of n.childNodes) { out.push(c); walk(c) } }; walk(this); return out }
  matches(selector: string): boolean { return selector.split(',').some(s => matchChain(this, s.trim().split(/\s+/))) }
  querySelectorAll(selector: string): Node[] { return this.descendants().filter(n => n.matches(selector)) }
  querySelector(selector: string): Node | null { return this.querySelectorAll(selector)[0] ?? null }
}

function matchCompound(n: Node, compound: string): boolean {
  const m = /^([a-zA-Z][\w-]*)?((?:[.#][\w-]+|\[[^\]]+\])*)$/.exec(compound)
  if (!m) throw new Error('selector not supported by the stub: ' + compound)
  if (m[1] && n.tagName !== m[1].toUpperCase()) return false
  const parts = m[2].match(/[.#][\w-]+|\[[^\]]+\]/g) ?? []
  return parts.every(p => {
    if (p[0] === '.') return n.classList.contains(p.slice(1))
    if (p[0] === '#') return n.id === p.slice(1)
    const a = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(p)
    if (!a) throw new Error('attribute selector not supported: ' + p)
    return a[2] === undefined ? n.hasAttribute(a[1]) : n.getAttribute(a[1]) === a[2]
  })
}
function matchChain(n: Node, chain: string[]): boolean {
  if (!matchCompound(n, chain[chain.length - 1])) return false
  let rest = chain.slice(0, -1), cur = n.parentNode
  while (rest.length && cur) { if (matchCompound(cur, rest[rest.length - 1])) rest = rest.slice(0, -1); cur = cur.parentNode }
  return rest.length === 0
}

function makeDocument() {
  const body = new Node('body')
  const listeners: Record<string, Listener[]> = {}
  return {
    body,
    listeners,
    createElement: (tag: string) => new Node(tag),
    createElementNS: (ns: string, tag: string) => new Node(tag, ns),
    getElementById: (id: string) => body.descendants().find(n => n.id === id) ?? null,
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: (type: string, fn: Listener) => { (listeners[type] = listeners[type] ?? []).push(fn) },
    removeEventListener: (type: string, fn: Listener) => { listeners[type] = (listeners[type] ?? []).filter(f => f !== fn) },
    fire: (type: string, ev: unknown) => { for (const fn of [...(listeners[type] ?? [])]) fn(ev) },
  }
}

type ImageEntry = { status: string; reason: string; slug: string; key: string; url: string; loading: boolean; path?: string; stale?: boolean }

type Page = {
  renderUiSpec: (spec: unknown, el: Node, ctx?: Record<string, unknown>) => Record<string, any>
  upsertSurface: (event: Record<string, unknown>) => Node | null
  sendUiAction: (surfaceId: string, action: string, label?: string, context?: unknown, userMessage?: string) => boolean
  finalizeGenuiSurfaces: () => void
  GENUI_RENDERERS: Record<string, unknown>
  genuiToolRows: Record<string, string>
  applyUiImage: (event: Record<string, unknown>) => void
  genuiImages: Record<string, ImageEntry>
  genuiRecheckImages: () => void
  genuiForgetImages: () => void
  genuiModelPanel?: (v: unknown) => void
  genuiModelPick?: (pos: Float32Array, count: number, eye: number[], at: number[], aspect: number, nx: number, ny: number) => number
  genuiPartsView?: (body: unknown) => Record<string, any> | null
  genuiModelAfterTurn?: () => void
}

/** A fetch reply the way the page reads one: ok/status, a content-type header, blob() or json(). */
type FakeReply = { ok: boolean; status: number; headers: { get: (k: string) => string | null }; blob: () => Promise<unknown>; arrayBuffer: () => Promise<ArrayBuffer>; json: () => Promise<unknown> }
function reply(status: number, type: string | null, body: unknown = 'png-bytes'): FakeReply {
  return {
    ok: status >= 200 && status < 300, status,
    headers: { get: (k: string) => (k.toLowerCase() === 'content-type' ? type : null) },
    blob: () => Promise.resolve({ blob: body }),
    arrayBuffer: () => Promise.resolve(new TextEncoder().encode(String(body)).buffer as ArrayBuffer),
    json: () => Promise.resolve(body),
  }
}
/** An SVG file's bytes and the one URL the page may show them through: data:, never a same-origin blob. */
const SVG_BODY = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script></svg>'
const SVG_DATA_URL = 'data:image/svg+xml;base64,' + Buffer.from(SVG_BODY, 'utf8').toString('base64')

/**
 * The page's genui section running against the stub document, a recording
 * socket, a recording fetch (by default it never answers) and a URL stub
 * that names blob URLs `blob:page/<n>`.
 */
function harness(opts: { wsOpen?: boolean; project?: boolean; cwd?: string | null; fetch?: (url: string) => Promise<FakeReply> } = {}) {
  const document = makeDocument()
  const msgs = new Node('div'); msgs.id = 'chatMessages'; document.body.appendChild(msgs)
  if (opts.cwd !== null) { const box = new Node('input'); box.id = 'chatCwd'; box.value = opts.cwd ?? ''; document.body.appendChild(box) }
  const sent: Record<string, unknown>[] = []
  const said: [string, string][] = []
  const fetched: string[] = []
  /** What was sent with a body (the 3D view's part switch): the URL, the method and the JSON. */
  const posts: Array<{ url: string; method: string; body: unknown }> = []
  const blobs = { created: [] as unknown[], revoked: [] as string[] }
  const fetchFn = (url: string, init?: { method?: string; body?: string }) => {
    fetched.push(url)
    if (init && typeof init.body === 'string') posts.push({ url, method: String(init.method), body: JSON.parse(init.body) })
    return opts.fetch ? opts.fetch(url) : new Promise<FakeReply>(() => {})
  }
  const urlStub = {
    createObjectURL: (b: unknown) => { blobs.created.push(b); return 'blob:page/' + blobs.created.length },
    revokeObjectURL: (u: string) => { blobs.revoked.push(u) },
  }
  const make = new Function('document', 'ws', 'appendChatMsg', 'brainViz', 'projectsState', 'fetch', 'URL',
    fnSource('escHtml') + '\n' + fnSource('projectChatUnsettled') + '\n' + genuiSection() +
    '\nreturn { renderUiSpec: renderUiSpec, upsertSurface: upsertSurface, sendUiAction: sendUiAction,' +
    ' finalizeGenuiSurfaces: finalizeGenuiSurfaces, GENUI_RENDERERS: GENUI_RENDERERS, genuiToolRows: genuiToolRows,' +
    ' applyUiImage: applyUiImage, genuiImages: genuiImages, genuiRecheckImages: genuiRecheckImages, genuiForgetImages: genuiForgetImages,' +
    ' genuiModelPanel: genuiModelPanel, genuiModelPick: genuiModelPick, genuiPartsView: genuiPartsView, genuiModelAfterTurn: genuiModelAfterTurn };')
  const page = make(
    document,
    { readyState: opts.wsOpen === false ? 3 : 1, send: (s: string) => sent.push(JSON.parse(s)) },
    (role: string, text: string) => said.push([role, text]),
    { setActive: () => {} },
    { active: opts.project ? { slug: 'p', chat: 'c' } : null },
    fetchFn,
    urlStub,
  ) as Page
  return { page, document, msgs, sent, said, fetched, posts, blobs }
}

/** A surface element the way upsertSurface would label it. */
function surfaceEl(id = 'plan'): Node {
  const el = new Node('div'); el.className = 'genui-surface'; el.setAttribute('data-surface', id); el.setAttribute('data-tool-id', 't-' + id)
  return el
}

const texts = (nodes: Node[]) => nodes.map(n => n.textContent)
const controls = (el: Node) => el.querySelectorAll('button, input, select, textarea')

// ═══ 1. string-level ═══════════════════════════════════════

describe('dashboard genui: the page wires the protocol', () => {
  const js = scripts()

  it('handles ui.render in handleEvent and sends ui.action frames (chips included)', () => {
    expect(js).toContain("case 'ui.render'")
    expect(js).toContain('upsertSurface(event)')
    expect(js).toContain("type: 'ui.action'")
    // A chip is a ui.action, never a user.message: the busy guard drops a
    // user.message sent while the turn that drew the chips still runs.
    expect(js).not.toContain('function sendUiFollowUp(')
    expect(js).toContain("sendUiAction(ctx.surfaceId, 'followup', text, undefined, text)")
    expect(html).toContain('.genui-surface')
    expect(js).toContain('data-tool-id')
    expect(js).toContain('data-surface')
  })

  it('echoes a click as a distinct action bubble, never the plain `you` bubble', () => {
    expect(fnSource('appendChatMsg')).toContain("role === 'action'")
    expect(fnSource('sendUiAction')).toContain("appendChatMsg('action'")
    expect(html).toContain('.chat-msg-action {')
  })

  it('finalizes still-partial surfaces on message.complete and session.error, and places surfaces under the RenderUI row', () => {
    const arm = (name: string) => { const i = js.indexOf(`case '${name}'`); return js.slice(i, js.indexOf('break;', i)) }
    expect(arm('message.complete')).toContain('finalizeGenuiSurfaces()')
    expect(arm('session.error')).toContain('finalizeGenuiSurfaces()')
    expect(arm('tool.start')).toContain("if (event.toolName === 'RenderUI') genuiToolRows[event.toolId || ''] = chatToolId")
  })

  it('renderTranscript redraws a stored RenderUI call; one that failed or drew nothing comes back withdrawn', () => {
    const frames: Record<string, unknown>[] = []
    const run = new Function('appendChatMsg', 'appendChatTool', 'summarizeInput', 'upsertSurface', 'GENUI_ID_RE', 'genuiToolRows',
      fnSource('renderTranscript') + '\nreturn renderTranscript;')(
      () => {}, () => 'row', () => '', (f: Record<string, unknown>) => { frames.push(f) }, /^[A-Za-z0-9_-]{1,40}$/, {},
    ) as (t: unknown) => number
    const spec = { root: 'c', elements: { c: { type: 'Card', props: {}, children: [] } } }
    run({ messages: [
      { role: 'assistant', content: [{ type: 'tool_use', id: 'ok', name: 'RenderUI', input: { surface: 'plan', spec } }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'bad', name: 'RenderUI', input: { surface: 'plan', spec } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'bad', is_error: true, content: [] }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'none', name: 'RenderUI', input: { spec: null } }] },
    ] })
    expect(frames).toEqual([
      { type: 'ui.render', toolId: 'ok', surfaceId: 'plan', partial: false, spec, errors: [] },
      // a failed call keys on its own id: it never takes over (or withdraws) 'plan'
      { type: 'ui.render', toolId: 'bad', surfaceId: 'bad', partial: false, spec: null, errors: ['this call failed when it ran'] },
      { type: 'ui.render', toolId: 'none', surfaceId: 'none', partial: false, spec: null, errors: ['nothing could be drawn'] },
    ])
  })

  it('every catalog component has a renderer key (GENUI_RENDERERS cannot drift from engine/genui/catalog.ts)', () => {
    const names = Object.keys(GENUI_CATALOG)
    expect(names.length).toBeGreaterThan(30)
    const { page } = harness()
    const keys = Object.keys(page.GENUI_RENDERERS)
    for (const n of names) {
      expect(keys, `renderer for ${n} missing`).toContain(n)
      expect(typeof page.GENUI_RENDERERS[n]).toBe('function')
      expect(js, `GENUI_RENDERERS.${n} not written as a literal key`).toMatch(new RegExp('^\\s+' + n + ': function\\(', 'm'))
    }
    const extra = keys.filter(k => !names.includes(k))
    expect(extra, 'renderers the catalog does not know').toEqual([])
  })

  it('builds DOM with createElement/textContent: innerHTML only carries markdown output', () => {
    const section = genuiSection().slice(genuiSection().indexOf('// ── Generative UI'))
    const uses = section.match(/\.innerHTML\s*=\s*[^;]+/g) ?? []
    expect(uses.length).toBeGreaterThan(0)
    for (const u of uses) expect(u).toMatch(/genuiRich\((mdInline\(escHtml\(|escHtml\(|mdToHtml\()/)
  })

  it('styles: genui prefix, word fade honouring reduced motion, grid collapse under 520px', () => {
    expect(html).toContain('@keyframes genui-fade')
    expect(html).toContain('@media (prefers-reduced-motion: reduce) { .genui-w { animation: none; } }')
    expect(html).toMatch(/@media \(max-width: 520px\) \{[^}]*\.genui-grid \{ grid-template-columns: 1fr !important; \}/)
    // the 720px block stays the first media query (projectsView pins it)
    expect(html.indexOf('@media (max-width: 720px)')).toBeLessThan(html.indexOf('@media (prefers-reduced-motion'))
  })
})

// ═══ 2. renderUiSpec under the stub ═══════════════════════

describe('dashboard genui: renderUiSpec draws the worked example', () => {
  const spec = genuiExampleCall().spec

  it('Card > Steps, Table, Form(Slider, Button), FollowUps with the expected structure', () => {
    const { page } = harness()
    const el = surfaceEl()
    page.renderUiSpec(spec, el, { partial: false })
    const card = el.querySelector('.genui-card')!
    expect(card).not.toBeNull()
    expect(card.querySelector('.genui-card-title')!.textContent).toBe('Weekend build plan')
    expect(card.getAttribute('data-el')).toBe('card')

    const steps = card.querySelectorAll('.genui-step')
    expect(steps.map(s => s.className)).toEqual(['genui-step genui-step-done', 'genui-step genui-step-active'])
    expect(texts(steps.map(s => s.querySelector('.genui-step-glyph')!))).toEqual(['●', '◐'])
    expect(texts(steps.map(s => s.querySelector('.genui-step-title')!))).toEqual(['Cut the frame', 'Resin pour'])
    expect(steps[1].querySelector('.genui-step-details')!.textContent).toBe('2 kg, 24 h cure')

    const table = card.querySelector('table.genui-table')!
    expect(texts(table.querySelectorAll('th'))).toEqual(['Item', 'Qty', 'Cost'])
    const rows = table.querySelectorAll('tbody tr')
    expect(rows).toHaveLength(2)
    expect(texts(rows[0].querySelectorAll('td'))).toEqual(['Resin', '2 kg', '$60'])

    const form = card.querySelector('.genui-form')!
    expect(form.querySelector('.genui-form-title')!.textContent).toBe('Adjust')
    const slider = form.querySelector('input.genui-range')!
    expect(slider.type).toBe('range')
    expect([slider.min, slider.max, slider.step, slider.value]).toEqual(['1', '5', '0.5', '2'])
    expect(form.querySelector('.genui-slider-val')!.textContent).toBe('2')
    const btn = form.querySelector('button.genui-btn')!
    expect(btn.className).toBe('genui-btn genui-btn-primary')
    expect(btn.textContent).toBe('Recalculate')

    const chips = card.querySelectorAll('.genui-followups button.genui-chip')
    expect(texts(chips)).toEqual(['Show the cost by week', 'What if I use walnut?'])
    expect(el.querySelectorAll('.genui-unknown')).toEqual([])
  })

  it('partial: every control disabled and .genui-partial set; final: enabled', () => {
    const { page } = harness()
    const el = surfaceEl()
    const ctx = page.renderUiSpec(spec, el, { partial: true })
    expect(el.classList.contains('genui-partial')).toBe(true)
    const cs = controls(el)
    expect(cs.length).toBeGreaterThanOrEqual(4) // slider, button, two chips
    expect(cs.every(c => c.disabled)).toBe(true)
    // a partial Text fades its words in
    const fade = surfaceEl('f')
    page.renderUiSpec({ root: 't', elements: { t: { type: 'Text', props: { text: 'one **two** three' } } } }, fade, { partial: true })
    expect(fade.querySelector('p.genui-text')!.innerHTML).toBe('<span class="genui-w">one</span> <strong><span class="genui-w">two</span></strong> <span class="genui-w">three</span>')

    ctx.partial = false
    page.renderUiSpec(spec, el, ctx)
    expect(el.classList.contains('genui-partial')).toBe(false)
    expect(controls(el).every(c => !c.disabled)).toBe(true)
    // the final frame draws plain text
    page.renderUiSpec({ root: 't', elements: { t: { type: 'Text', props: { text: 'one **two** three' } } } }, fade, { partial: false })
    expect(fade.querySelector('p.genui-text')!.innerHTML).toBe('one <strong>two</strong> three')
  })

  it('input state is preserved across a re-render by name', () => {
    const { page } = harness()
    const el = surfaceEl()
    const ctx = page.renderUiSpec(spec, el, {})
    expect(ctx.state).toEqual({ kg: 2 })
    const slider = el.querySelector('input.genui-range')!
    slider.value = '3.5'
    slider.fire('input')
    expect(ctx.state.kg).toBe(3.5)
    expect(el.querySelector('.genui-slider-val')!.textContent).toBe('3.5')
    page.renderUiSpec(spec, el, ctx)
    expect(el.querySelector('input.genui-range')!.value).toBe('3.5')
    expect(ctx.state).toEqual({ kg: 3.5 })
  })

  it('a half-streamed tab value never sticks: the final frame shows its tab panel', () => {
    const { page } = harness()
    const tabsSpec = (first: string) => ({ root: 't', elements: {
      t: { type: 'Tabs', props: { tabs: [{ label: 'Plan', value: first }, { label: 'Costs', value: 'costs' }] }, children: ['a', 'b'] },
      a: { type: 'Text', props: { text: 'plan body' }, tab: first },
      b: { type: 'Text', props: { text: 'costs body' }, tab: 'costs' },
    } })
    const el = surfaceEl('trip')
    const ctx = page.renderUiSpec(tabsSpec('pla'), el, { partial: true })
    expect(ctx.state['__tab:t']).toBeUndefined()
    page.renderUiSpec(tabsSpec('plan'), el, Object.assign(ctx, { partial: false }))
    const panels = el.querySelectorAll('.genui-tab-panel')
    expect(panels.map(pn => pn.classList.contains('genui-hidden'))).toEqual([false, true])
    // a remembered tab the new render no longer has falls back to the default
    ctx.state['__tab:t'] = 'gone'
    page.renderUiSpec(tabsSpec('plan'), el, ctx)
    expect(el.querySelectorAll('.genui-tab-panel').map(pn => pn.classList.contains('genui-hidden'))).toEqual([false, true])
  })

  it('a partial frame never seeds input state: the final frame\'s value wins', () => {
    const { page } = harness()
    const el = surfaceEl()
    const sliderSpec = (value: number) => ({ root: 's', elements: { s: { type: 'Slider', props: { name: 'kg', label: 'Kg', min: 0, max: 50, value } } } })
    const ctx = page.renderUiSpec(sliderSpec(2), el, { partial: true })
    expect(ctx.state).toEqual({})
    expect(el.querySelector('input.genui-range')!.value).toBe('2')
    page.renderUiSpec(sliderSpec(25), el, Object.assign(ctx, { partial: false }))
    expect(ctx.state).toEqual({ kg: 25 })
    expect(el.querySelector('input.genui-range')!.value).toBe('25')
  })

  it('a stored spec with thousands of elements draws at most 400', () => {
    const { page } = harness()
    const el = surfaceEl()
    const elements: Record<string, unknown> = { s: { type: 'Stack', props: {}, children: [] as string[] } }
    for (let i = 0; i < 2000; i++) { elements['t' + i] = { type: 'Text', props: { text: String(i) } }; (elements.s as any).children.push('t' + i) }
    page.renderUiSpec({ root: 's', elements }, el, {})
    expect(el.querySelectorAll('.genui-text').length).toBe(399) // 400 drawn: the Stack and 399 of its children
  })

  it('visible: eq / neq against the surface state, re-evaluated on change', () => {
    const { page } = harness()
    const el = surfaceEl()
    const s = { root: 'f', elements: {
      f: { type: 'Form', props: {}, children: ['rush', 'yes', 'no', 'any'] },
      rush: { type: 'Switch', props: { name: 'rush', label: 'Rush order' } },
      yes: { type: 'Text', props: { text: 'rush it' }, visible: { name: 'rush', eq: true } },
      no: { type: 'Text', props: { text: 'take it slow' }, visible: { name: 'rush', neq: true } },
      any: { type: 'Text', props: { text: 'truthy' }, visible: { name: 'rush' } },
    } }
    const ctx = page.renderUiSpec(s, el, {})
    expect(ctx.state).toEqual({ rush: false })
    const yes = el.querySelector('[data-el="yes"]')!, no = el.querySelector('[data-el="no"]')!, any = el.querySelector('[data-el="any"]')!
    expect([yes, no, any].map(n => n.classList.contains('genui-hidden'))).toEqual([true, false, true])
    const sw = el.querySelector('input.genui-switch-input')!
    sw.checked = true
    sw.fire('change')
    expect(ctx.state).toEqual({ rush: true })
    expect([yes, no, any].map(n => n.classList.contains('genui-hidden'))).toEqual([false, true, false])
  })

  it('Tabs: a clickable strip; the child whose `tab` matches the active value is shown', () => {
    const { page } = harness()
    const el = surfaceEl()
    const s = { root: 'tabs', elements: {
      tabs: { type: 'Tabs', props: { tabs: [{ label: 'Plan', value: 'plan' }, { label: 'Costs', value: 'costs' }] }, children: ['a', 'b'] },
      a: { type: 'Text', props: { text: 'the plan' }, tab: 'plan' },
      b: { type: 'Text', props: { text: 'the costs' }, tab: 'costs' },
    } }
    const ctx = page.renderUiSpec(s, el, {})
    const btns = el.querySelectorAll('.genui-tab-strip button.genui-tab')
    expect(texts(btns)).toEqual(['Plan', 'Costs'])
    expect(btns.map(b => b.classList.contains('active'))).toEqual([true, false])
    const panels = el.querySelectorAll('.genui-tab-panel')
    expect(panels.map(p => p.classList.contains('genui-hidden'))).toEqual([false, true])
    btns[1].fire('click')
    expect(ctx.state['__tab:tabs']).toBe('costs')
    expect(btns.map(b => b.classList.contains('active'))).toEqual([false, true])
    expect(panels.map(p => p.classList.contains('genui-hidden'))).toEqual([true, false])
  })

  it('a Button click sends exactly one ui.action with the Form action and the surface state, and echoes it', () => {
    const { page, sent, said } = harness()
    const el = surfaceEl('plan')
    page.renderUiSpec(spec, el, {})
    el.querySelector('button.genui-btn')!.fire('click')
    expect(sent).toEqual([{ type: 'ui.action', surfaceId: 'plan', action: 'recalc', label: 'Recalculate', state: { kg: 2 } }])
    expect(said).toEqual([['action', '▶ Recalculate']])
    // tab/open bookkeeping never rides along; a Button's own action and context do
    const el2 = surfaceEl('s2')
    page.renderUiSpec({ root: 'r', elements: {
      r: { type: 'Tabs', props: { tabs: [{ label: 'A', value: 'a' }] }, children: ['b'] },
      b: { type: 'Button', props: { label: 'Go', action: 'go', context: { id: 7 } }, tab: 'a' },
    } }, el2, {})
    el2.querySelector('button.genui-btn')!.fire('click')
    expect(sent[1]).toEqual({ type: 'ui.action', surfaceId: 's2', action: 'go', label: 'Go', context: { id: 7 }, state: {} })
    // a disabled button sends nothing; no socket sends nothing and says so
    const closed = harness({ wsOpen: false })
    const el3 = surfaceEl('s3')
    closed.page.renderUiSpec(spec, el3, {})
    el3.querySelector('button.genui-btn')!.fire('click')
    expect(closed.sent).toEqual([])
    expect(closed.said[0][1]).toContain('Not connected')
  })

  it('a FollowUps chip rides ui.action as the `followup` action carrying its text', () => {
    const { page, sent, said } = harness({ cwd: '/work/repo' })
    const el = surfaceEl()
    page.renderUiSpec(spec, el, {})
    el.querySelectorAll('button.genui-chip')[1].fire('click')
    expect(sent).toEqual([{ type: 'ui.action', surfaceId: 'plan', action: 'followup', label: 'What if I use walnut?', userMessage: 'What if I use walnut?', state: { kg: 2 } }])
    expect(said).toEqual([['action', 'What if I use walnut?']])
  })

  it('click frames always satisfy the socket bounds: safe ids, capped text, 8 KB state', () => {
    const { page, sent, said } = harness()
    const el = surfaceEl('my surface!')
    page.renderUiSpec({ root: 'f', elements: {
      f: { type: 'Form', props: { action: 'Save it' }, children: ['t', 'b'] },
      t: { type: 'Textarea', props: { name: 'notes', label: 'Notes' } },
      b: { type: 'Button', props: { label: 'Save' } },
    } }, el, {})
    el.querySelector('button.genui-btn')!.fire('click')
    expect(sent[0]).toMatchObject({ type: 'ui.action', surfaceId: 'my-surface', action: 'save-it' })
    const ta = el.querySelector('textarea')!
    ta.value = 'x'.repeat(9000)
    ta.fire('input')
    el.querySelector('button.genui-btn')!.fire('click')
    expect(sent).toHaveLength(1)
    expect(said[said.length - 1][0]).toBe('system')
    expect(said[said.length - 1][1]).toMatch(/over 8 KB/)
  })

  it('a List item with an action is clickable like a Button', () => {
    const { page, sent } = harness()
    const el = surfaceEl('l')
    page.renderUiSpec({ root: 'l', elements: { l: { type: 'List', props: { variant: 'number', items: [{ title: 'Open it', action: 'open' }, { title: 'plain', subtitle: 'two' }] } } } }, el, {})
    const list = el.querySelector('ol.genui-list')!
    const items = list.querySelectorAll('li')
    expect(items).toHaveLength(2)
    expect(items[1].querySelector('.genui-list-sub')!.textContent).toBe('two')
    items[0].querySelector('button.genui-list-btn')!.fire('click')
    expect(sent).toEqual([{ type: 'ui.action', surfaceId: 'l', action: 'open', label: 'Open it', state: {} }])
  })

  it('charts are inline SVG with a <title> per mark, axis labels and a legend for several series', () => {
    const { page } = harness()
    const el = surfaceEl('c')
    page.renderUiSpec({ root: 'g', elements: {
      g: { type: 'Grid', props: { columns: 2 }, children: ['bar', 'stack', 'line', 'pie', 'donut', 'spark'] },
      bar: { type: 'BarChart', props: { title: 'Cost', labels: ['Frame', 'Resin', 'Finish'], series: [{ name: 'min', values: [40, 60, 20] }, { name: 'max', values: [50, 80, 30] }], yLabel: '$' } },
      stack: { type: 'BarChart', props: { labels: ['a', 'b'], series: [{ name: 's1', values: [1, 2] }, { name: 's2', values: [3, 4] }], stacked: true } },
      line: { type: 'LineChart', props: { labels: ['0h', '6h', '12h'], series: [{ name: '°C', values: [22, 31, 28] }], area: true } },
      pie: { type: 'PieChart', props: { labels: ['Wood', 'Resin', 'Hardware'], values: [55, 35, 10] } },
      donut: { type: 'PieChart', props: { labels: ['x', 'y'], values: [1, 1], donut: true } },
      spark: { type: 'Sparkline', props: { values: [3, 5, 4, 8, 7], label: 'builds/week' } },
    } }, el, {})
    const svgNs = 'http://www.w3.org/2000/svg'
    const svgs = el.querySelectorAll('svg')
    expect(svgs).toHaveLength(6)
    expect(svgs.every(s => s.namespaceURI === svgNs && /^0 0 \d+ \d+$/.test(s.getAttribute('viewBox')!))).toBe(true)

    const bar = el.querySelector('[data-el="bar"]')!
    expect(bar.querySelector('.genui-chart-title')!.textContent).toBe('Cost')
    const rects = bar.querySelectorAll('rect')
    expect(rects).toHaveLength(6)
    expect(rects.every(r => r.querySelector('title') !== null)).toBe(true)
    expect(rects[0].querySelector('title')!.textContent).toBe('min · Frame: 40')
    expect(rects.map(r => r.getAttribute('fill'))).toEqual(['#4ec9b0', '#569cd6', '#4ec9b0', '#569cd6', '#4ec9b0', '#569cd6'])
    const labels = texts(bar.querySelectorAll('text'))
    for (const l of ['Frame', 'Resin', 'Finish', '$', '0']) expect(labels).toContain(l)
    expect(texts(bar.querySelectorAll('.genui-legend-item'))).toEqual(['min', 'max'])

    const stack = el.querySelector('[data-el="stack"]')!
    const srects = stack.querySelectorAll('rect')
    expect(srects).toHaveLength(4)
    // stacked: the second series sits on top of the first (smaller y) in the same column
    expect(Number(srects[1].getAttribute('y'))).toBeLessThan(Number(srects[0].getAttribute('y')))
    expect(srects[0].getAttribute('x')).toBe(srects[1].getAttribute('x'))

    const line = el.querySelector('[data-el="line"]')!
    expect(line.querySelectorAll('polyline')).toHaveLength(1)
    expect(line.querySelectorAll('polygon')).toHaveLength(1)
    const dots = line.querySelectorAll('circle')
    expect(dots).toHaveLength(3)
    expect(dots[1].querySelector('title')!.textContent).toBe('°C · 6h: 31')
    expect(line.querySelectorAll('.genui-legend')).toEqual([])

    const pie = el.querySelector('[data-el="pie"]')!
    const slices = pie.querySelectorAll('path')
    expect(slices).toHaveLength(3)
    expect(slices[0].querySelector('title')!.textContent).toBe('Wood: 55 (55%)')
    expect(slices[0].getAttribute('d')).toMatch(/^M100 100 L/)
    expect(texts(pie.querySelectorAll('.genui-legend-item'))).toEqual(['Wood — 55 (55%)', 'Resin — 35 (35%)', 'Hardware — 10 (10%)'])
    const donut = el.querySelector('[data-el="donut"]')!
    const ring = donut.querySelectorAll('path')
    expect(ring).toHaveLength(2)
    expect(ring[0].getAttribute('d')!.match(/ A/g)).toHaveLength(2) // outer and inner arc

    const spark = el.querySelector('[data-el="spark"]')!
    expect(spark.querySelector('polyline')!.getAttribute('points')!.split(' ')).toHaveLength(5)
    expect(spark.querySelector('.genui-sparkline-label')!.textContent).toBe('builds/week')
    expect(el.querySelector('.genui-grid')!.getAttribute('data-columns')).toBe('2')
  })

  it('an unknown type draws a muted "unknown component" box instead of throwing', () => {
    const { page } = harness()
    const el = surfaceEl('u')
    page.renderUiSpec({ root: 'c', elements: { c: { type: 'Card', props: { title: 'T' }, children: ['x', 'ok'] }, x: { type: 'Gauge', props: {} }, ok: { type: 'Badge', props: { text: 'fine' } } } }, el, {})
    const box = el.querySelector('.genui-unknown')!
    expect(box).not.toBeNull()
    expect(box.textContent).toBe('unknown component "Gauge"')
    expect(el.querySelector('.genui-badge')!.textContent).toBe('fine')
    // a root that names nothing
    const el2 = surfaceEl('u2')
    page.renderUiSpec({ root: 'nope', elements: {} }, el2, {})
    expect(el2.querySelector('.genui-unknown')!.textContent).toContain('nothing to draw')
  })

  it('every catalog component draws from its own example without an unknown box', () => {
    const { page } = harness()
    for (const [name, def] of Object.entries(GENUI_CATALOG)) {
      const el = surfaceEl('x-' + name)
      const spec = { root: 'x', elements: { x: { type: name, props: JSON.parse(JSON.stringify(def.example)), children: [] } } }
      page.renderUiSpec(spec, el, {})
      const node = el.querySelector('[data-el="x"]')
      expect(node, `${name} drew nothing`).not.toBeNull()
      expect(el.querySelectorAll('.genui-unknown'), `${name} drew an unknown box`).toEqual([])
    }
  })

  it('Link and Image use safeUrl; an unsafe Image shows a placeholder, a broken one falls back to it', () => {
    const { page } = harness()
    const el = surfaceEl('i')
    page.renderUiSpec({ root: 's', elements: {
      s: { type: 'Stack', props: {}, children: ['ok', 'bad', 'img', 'badimg'] },
      ok: { type: 'Link', props: { label: 'sds', href: 'https://example.com/sds.pdf' } },
      bad: { type: 'Link', props: { label: 'nope', href: 'javascript:alert(1)' } },
      img: { type: 'Image', props: { src: 'https://example.com/t.jpg', alt: 'River table', caption: 'ref' } },
      badimg: { type: 'Image', props: { src: 'javascript:alert(1)', alt: 'evil' } },
    } }, el, {})
    const a = el.querySelector('a.genui-link')!
    expect([a.getAttribute('href'), a.getAttribute('target'), a.getAttribute('rel')]).toEqual(['https://example.com/sds.pdf', '_blank', 'noopener noreferrer'])
    expect(el.querySelectorAll('a')).toHaveLength(1)
    expect(el.querySelector('.genui-link-bad')!.textContent).toBe('nope')
    // A remote image is never fetched unasked (the URL is model-chosen and
    // could carry anything the model read): a click loads it, no referrer.
    expect(el.querySelector('img')).toBeNull()
    const load = el.querySelector('[data-el="img"] button.genui-image-load')!
    expect(load.textContent).toBe('Load image from example.com')
    load.fire('click')
    const img = el.querySelector('img')!
    expect(img.getAttribute('src')).toBe('https://example.com/t.jpg')
    expect(img.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(el.querySelector('[data-el="badimg"] .genui-image-ph')!.textContent).toBe('evil')
    expect(el.querySelector('[data-el="badimg"] img')).toBeNull()
    expect(el.querySelector('[data-el="badimg"] button')).toBeNull()
    img.fire('error')
    expect(el.querySelector('[data-el="img"] img')).toBeNull()
    expect(el.querySelector('[data-el="img"] .genui-image-ph')!.textContent).toBe('River table')
    expect(el.querySelector('[data-el="img"] figcaption')!.textContent).toBe('ref')
  })

  it('Text renders inline markdown; Markdown renders a block; both escape first', () => {
    const { page } = harness()
    const el = surfaceEl('m')
    page.renderUiSpec({ root: 's', elements: {
      s: { type: 'Stack', props: {}, children: ['t', 'm', 'h'] },
      t: { type: 'Text', props: { text: 'a **b** <i>c</i>', variant: 'muted' } },
      m: { type: 'Markdown', props: { text: '## Notes\n- cure 24 h' } },
      h: { type: 'Heading', props: { text: '<Materials>', level: 3 } },
    } }, el, {})
    const t = el.querySelector('p.genui-text')!
    expect(t.className).toBe('genui-text genui-text-muted')
    expect(t.innerHTML).toBe('a <strong>b</strong> &lt;i&gt;c&lt;/i&gt;')
    expect(el.querySelector('.genui-md')!.innerHTML).toBe('<h2>Notes</h2><ul><li>cure 24 h</li></ul>')
    const h = el.querySelector('h3.genui-heading')!
    expect(h.innerHTML).toBe('&lt;Materials&gt;')
  })

  it('report components: Steps glyphs, FileChange counts, Terminal, TestResults, Callout, Progress', () => {
    const { page } = harness()
    const el = surfaceEl('r')
    page.renderUiSpec({ root: 's', elements: {
      s: { type: 'Stack', props: {}, children: ['st', 'fc', 'te', 'tr', 'co', 'pr', 'sec'] },
      st: { type: 'Steps', props: { items: [{ title: 'a', status: 'todo' }, { title: 'b', status: 'failed' }, { title: 'c', status: 'skipped' }] } },
      fc: { type: 'FileChange', props: { path: 'src/p.ts', kind: 'created', additions: 12, deletions: 3, summary: 'new' } },
      te: { type: 'Terminal', props: { command: 'npx vitest run', output: '12 passed', exitCode: 1 } },
      tr: { type: 'TestResults', props: { passed: 41, failed: 1, runner: 'pytest', failures: [{ name: 'test_x', message: 'expected 24' }] } },
      co: { type: 'Callout', props: { type: 'warning', title: 'Vent', message: 'outdoors' } },
      pr: { type: 'Progress', props: { value: 40, label: 'Frame' } },
      sec: { type: 'Section', props: { title: 'More', collapsible: true, open: false }, children: ['inner'] },
      inner: { type: 'Badge', props: { text: 'hidden until opened', variant: 'success' } },
    } }, el, {})
    expect(texts(el.querySelectorAll('.genui-step-glyph'))).toEqual(['○', '✕', '—'])
    const fc = el.querySelector('.genui-filechange')!
    expect(fc.className).toBe('genui-filechange genui-filechange-created')
    expect([fc.querySelector('.genui-add')!.textContent, fc.querySelector('.genui-del')!.textContent]).toEqual(['+12', '-3'])
    expect(fc.querySelector('.genui-filechange-path')!.textContent).toBe('src/p.ts')
    const te = el.querySelector('.genui-terminal')!
    expect(te.querySelector('.genui-terminal-text')!.textContent).toBe('npx vitest run')
    expect(te.querySelector('pre.genui-terminal-out')!.textContent).toBe('12 passed')
    expect(te.querySelector('.genui-terminal-exit')!.className).toBe('genui-terminal-exit bad')
    const tr = el.querySelector('.genui-tests')!
    expect(tr.className).toBe('genui-tests genui-tests-bad')
    expect([tr.querySelector('.genui-tests-passed')!.textContent, tr.querySelector('.genui-tests-failed')!.textContent]).toEqual(['41 passed', '1 failed'])
    expect(tr.querySelector('.genui-tests-failures li .genui-tests-name')!.textContent).toBe('test_x')
    const co = el.querySelector('.genui-callout')!
    expect(co.className).toBe('genui-callout genui-callout-warning')
    expect(co.querySelector('.genui-callout-title')!.textContent).toBe('Vent')
    const pr = el.querySelector('.genui-progress')!
    expect(pr.querySelector('.genui-progress-fill')!.style.width).toBe('40%')
    expect(pr.querySelector('.genui-progress-pct')!.textContent).toBe('40%')
    const sec = el.querySelector('.genui-section')!
    const body = sec.querySelector('.genui-section-body')!
    expect(body.classList.contains('genui-hidden')).toBe(true)
    sec.querySelector('button.genui-section-toggle')!.fire('click')
    expect(body.classList.contains('genui-hidden')).toBe(false)
    expect(body.querySelector('.genui-badge')!.textContent).toBe('hidden until opened')
  })

  it('form inputs: Select/Radio chips/Checkbox/CheckboxGroup/Input/Textarea initialise and write the state', () => {
    const { page } = harness()
    const el = surfaceEl('f')
    const ctx = page.renderUiSpec({ root: 'f', elements: {
      f: { type: 'Form', props: { title: 'x' }, children: ['sel', 'rad', 'cb', 'cg', 'inp', 'ta'] },
      sel: { type: 'Select', props: { name: 'wood', label: 'Wood', options: [{ label: 'Oak', value: 'oak' }, { label: 'Walnut', value: 'walnut' }], value: 'oak' } },
      rad: { type: 'Radio', props: { name: 'finish', label: 'Finish', options: ['matte', 'gloss'], value: 'matte', display: 'chips' } },
      cb: { type: 'Checkbox', props: { name: 'delivery', label: 'Include delivery', checked: true } },
      cg: { type: 'CheckboxGroup', props: { name: 'extras', label: 'Extras', options: ['LED', 'Legs', 'Coasters'], value: ['Legs'] } },
      inp: { type: 'Input', props: { name: 'length', label: 'Length', type: 'number', value: '180' } },
      ta: { type: 'Textarea', props: { name: 'notes', label: 'Notes', rows: 2 } },
    } }, el, {})
    expect(ctx.state).toEqual({ wood: 'oak', finish: 'matte', delivery: true, extras: ['Legs'], length: '180', notes: '' })
    const sel = el.querySelector('select.genui-select')!
    expect(texts(sel.querySelectorAll('option'))).toEqual(['Oak', 'Walnut'])
    sel.value = 'walnut'; sel.fire('change')
    const chips = el.querySelector('[data-el="rad"] .genui-choice')!
    expect(chips.classList.contains('genui-chips')).toBe(true)
    const radios = chips.querySelectorAll('input')
    expect(radios.map(r => r.checked)).toEqual([true, false])
    expect(chips.querySelectorAll('label').map(l => l.classList.contains('on'))).toEqual([true, false])
    radios[0].checked = false; radios[1].checked = true; radios[1].fire('change')
    expect(chips.querySelectorAll('label').map(l => l.classList.contains('on'))).toEqual([false, true])
    const boxes = el.querySelectorAll('[data-el="cg"] input')
    expect(boxes.map(b => b.checked)).toEqual([false, true, false])
    boxes[2].checked = true; boxes[2].fire('change')
    const inp = el.querySelector('[data-el="inp"] input')!
    expect(inp.type).toBe('number')
    inp.value = '200'; inp.fire('input')
    const ta = el.querySelector('textarea')!
    expect(ta.rows).toBe(2)
    ta.value = 'hi'; ta.fire('input')
    el.querySelector('[data-el="cb"] input')!.checked = false
    el.querySelector('[data-el="cb"] input')!.fire('change')
    expect(ctx.state).toEqual({ wood: 'walnut', finish: 'gloss', delivery: false, extras: ['Legs', 'Coasters'], length: '200', notes: 'hi' })
  })
})

// ═══ 3. upsertSurface ═════════════════════════════════════

describe('dashboard genui: upsertSurface keeps one element per surface', () => {
  const spec = genuiExampleCall().spec

  it('partial frames under the toolId followed by a final frame with a different surfaceId leave exactly one surface', () => {
    const { page, msgs } = harness()
    const partial = { root: 'card', elements: { card: { type: 'Card', props: { title: 'Weekend' }, children: [] } } }
    page.upsertSurface({ type: 'ui.render', toolId: 't1', surfaceId: 't1', partial: true, spec: partial })
    page.upsertSurface({ type: 'ui.render', toolId: 't1', surfaceId: 't1', partial: true, spec: spec })
    let surfaces = msgs.querySelectorAll('.genui-surface')
    expect(surfaces).toHaveLength(1)
    expect(surfaces[0].getAttribute('data-surface')).toBe('t1')
    expect(surfaces[0].classList.contains('genui-partial')).toBe(true)
    expect(controls(surfaces[0]).every(c => c.disabled)).toBe(true)
    page.upsertSurface({ type: 'ui.render', toolId: 't1', surfaceId: 'plan', partial: false, spec: spec, errors: [] })
    surfaces = msgs.querySelectorAll('.genui-surface')
    expect(surfaces).toHaveLength(1)
    expect([surfaces[0].getAttribute('data-tool-id'), surfaces[0].getAttribute('data-surface')]).toEqual(['t1', 'plan'])
    expect(surfaces[0].classList.contains('genui-partial')).toBe(false)
    expect(controls(surfaces[0]).every(c => !c.disabled)).toBe(true)
    expect(surfaces[0].querySelector('.genui-issues')).toBeNull()
  })

  it('a final frame naming an older surface renders into it, keeps its input state and drops the transient element', () => {
    const { page, msgs, sent } = harness()
    page.upsertSurface({ type: 'ui.render', toolId: 't1', surfaceId: 'plan', partial: false, spec: spec })
    const first = msgs.querySelector('.genui-surface')!
    const slider = first.querySelector('input.genui-range')!
    slider.value = '4'; slider.fire('input')
    // the model re-renders "plan" in a second call
    page.upsertSurface({ type: 'ui.render', toolId: 't2', surfaceId: 't2', partial: true, spec: spec })
    expect(msgs.querySelectorAll('.genui-surface')).toHaveLength(2)
    page.upsertSurface({ type: 'ui.render', toolId: 't2', surfaceId: 'plan', partial: false, spec: spec })
    const surfaces = msgs.querySelectorAll('.genui-surface')
    expect(surfaces).toHaveLength(1)
    expect(surfaces[0]).toBe(first)
    expect([first.getAttribute('data-tool-id'), first.getAttribute('data-surface')]).toEqual(['t2', 'plan'])
    expect(first.querySelector('input.genui-range')!.value).toBe('4')
    first.querySelector('button.genui-btn')!.fire('click')
    expect(sent).toEqual([{ type: 'ui.action', surfaceId: 'plan', action: 'recalc', label: 'Recalculate', state: { kg: 4 } }])
  })

  it('spec: null withdraws the surface: muted class, controls removed, the first error shown', () => {
    const { page, msgs } = harness()
    page.upsertSurface({ type: 'ui.render', toolId: 't3', surfaceId: 't3', partial: true, spec: spec })
    page.upsertSurface({ type: 'ui.render', toolId: 't3', surfaceId: 't3', partial: false, spec: null, errors: ['turn ended before the UI call completed', 'second'] })
    const surfaces = msgs.querySelectorAll('.genui-surface')
    expect(surfaces).toHaveLength(1)
    const s = surfaces[0]
    expect(s.classList.contains('genui-withdrawn')).toBe(true)
    expect(s.classList.contains('genui-partial')).toBe(false)
    expect(controls(s)).toEqual([])
    expect(s.querySelector('.genui-card-title')!.textContent).toBe('Weekend build plan') // what was drawn stays, muted
    expect(s.querySelector('.genui-withdrawn-note')!.textContent).toBe('UI withdrawn — turn ended before the UI call completed')
    // a terminal frame for a call nobody saw still says so
    page.upsertSurface({ type: 'ui.render', toolId: 't4', surfaceId: 't4', partial: false, spec: null, errors: ['RenderUI refused'] })
    expect(msgs.querySelectorAll('.genui-surface.genui-withdrawn')).toHaveLength(2)
  })

  it('a failed call naming an earlier surface leaves that surface and its inputs alone', () => {
    const { page, msgs } = harness()
    const plan = page.upsertSurface({ type: 'ui.render', toolId: 't1', surfaceId: 'plan', partial: false, spec, errors: [] })!
    const before = controls(plan).length
    // the engine keys a failed call's terminal frame on its own id; the page
    // also refuses to let a spec-less frame adopt an older surface by name
    page.upsertSurface({ type: 'ui.render', toolId: 't2', surfaceId: 'plan', partial: false, spec: null, errors: ['Nothing could be drawn'] })
    expect(plan.classList.contains('genui-withdrawn')).toBe(false)
    expect(controls(plan).length).toBe(before)
    expect(msgs.querySelectorAll('.genui-surface')).toHaveLength(2)
  })

  it('a final frame with errors shows a muted "n issues" toggle listing them', () => {
    const { page, msgs } = harness()
    page.upsertSurface({ type: 'ui.render', toolId: 't5', surfaceId: 'plan', partial: false, spec: spec, errors: ['go (Button): needs an action', 'x: not reachable'] })
    const s = msgs.querySelector('.genui-surface')!
    const btn = s.querySelector('.genui-issues-btn')!
    expect(btn.textContent).toBe('2 issues')
    const list = s.querySelector('.genui-issues-list')!
    expect(list.classList.contains('genui-hidden')).toBe(true)
    expect(texts(list.querySelectorAll('li'))).toEqual(['go (Button): needs an action', 'x: not reachable'])
    btn.fire('click')
    expect(list.classList.contains('genui-hidden')).toBe(false)
    page.upsertSurface({ type: 'ui.render', toolId: 't6', surfaceId: 'one', partial: false, spec: spec, errors: ['only'] })
    expect(msgs.querySelectorAll('.genui-issues-btn')[1].textContent).toBe('1 issue')
  })

  it('the surface sits right after the RenderUI tool row (and its detail) and the row collapses to "surface <id>"', () => {
    const { page, msgs } = harness()
    const before = new Node('div'); before.className = 'chat-msg chat-msg-assistant'; msgs.appendChild(before)
    // the partial frames arrive before tool.start: the surface lands at the end first
    page.upsertSurface({ type: 'ui.render', toolId: 't7', surfaceId: 't7', partial: true, spec: spec })
    const row = new Node('div'); row.className = 'chat-tool'; row.setAttribute('data-id', 'ct-1')
    for (let i = 0; i < 5; i++) row.appendChild(new Node('span'))
    row.children[2].textContent = '{"surface":"plan","spec":{"root":"card"...'
    const detail = new Node('div'); detail.className = 'chat-tool-detail'; detail.id = 'ct-1-detail'
    msgs.appendChild(row); msgs.appendChild(detail)
    page.genuiToolRows['t7'] = 'ct-1'
    const after = new Node('div'); after.className = 'chat-msg chat-msg-assistant'; msgs.appendChild(after)
    page.upsertSurface({ type: 'ui.render', toolId: 't7', surfaceId: 'plan', partial: false, spec: spec })
    expect(msgs.children.map(c => c.className.split(' ')[0] + (c.id ? '#' + c.id : ''))).toEqual(
      ['chat-msg', 'chat-tool', 'chat-tool-detail#ct-1-detail', 'genui-surface', 'chat-msg'])
    expect(row.children[2].textContent).toBe('surface plan')
    expect(detail.textContent).toBe('') // the detail is the tool result's, left alone
  })

  it('finalizeGenuiSurfaces enables the controls of any surface still partial (message.complete / session.error)', () => {
    const { page, msgs } = harness()
    page.upsertSurface({ type: 'ui.render', toolId: 't8', surfaceId: 't8', partial: true, spec: spec })
    page.upsertSurface({ type: 'ui.render', toolId: 't9', surfaceId: 'done', partial: false, spec: spec })
    expect(msgs.querySelectorAll('.genui-surface.genui-partial')).toHaveLength(1)
    page.finalizeGenuiSurfaces()
    expect(msgs.querySelectorAll('.genui-surface.genui-partial')).toEqual([])
    expect(msgs.querySelectorAll('.genui-surface').every(s => controls(s).every(c => !c.disabled))).toBe(true)
  })
})

// F171: a prose reply in a project chat can be redrawn with one click. The
// page's message must be one the engine forces (uiRequestReason); it goes as
// a FollowUps-style click so a turn that is running queues it instead of the
// busy guard dropping it, and it always names its reply by the opening words
// (final review: "the previous reply" is wrong after a surface-only turn).
describe('dashboard genui: "Show as UI" and "Save as artifact" under a project reply', () => {
  const OPENING = 'Here are four "designs": just tell me plainly, no cards'
  function page(state: { active: unknown; replyCount: number }, connected = true) {
    const sent: string[] = []
    const shown: string[] = []
    let cleared = 0
    const reply = { getAttribute: (k: string) => (k === 'data-raw' ? OPENING : null), textContent: 'x' }
    const fns = new Function('projectsState', 'ws', 'appendChatMsg', 'document', 'brainViz', 'clearChatCitations', 'window',
      fnSource('replyReference') + fnSource('showReplyAsUi') + fnSource('saveAsArtifact') + fnSource('projectChatUnsettled') + '\nreturn { show: showReplyAsUi, save: saveAsArtifact };')(
      state,
      { readyState: connected ? 1 : 3, send: (x: string) => sent.push(x) },
      (role: string, text: string) => shown.push(role + ': ' + text),
      { querySelector: (sel: string) => (sel.includes('data-reply="0"') ? reply : null) },
      { setActive: () => {} },
      () => { cleared++ },
      { prompt: () => 'Alien "designs"' },
    )
    return { ...fns, sent, shown, cleared: () => cleared }
  }

  it('sends a queued followup click whose text the engine forces, quoting the reply without its quotes', () => {
    const p = page({ active: { slug: 'yard', chat: 'c.jsonl' }, replyCount: 1 })
    p.show(0)
    expect(p.sent).toHaveLength(1)
    const frame = JSON.parse(p.sent[0])
    const text = "Show your previous reply as UI with RenderUI: the same content, no new facts. The reply to show is the one that begins: \"Here are four 'designs': just tell me plainly, no cards\"."
    expect(frame).toEqual({ type: 'ui.action', surfaceId: 'show-as-ui', action: 'followup', label: 'Show as UI', userMessage: text })
    expect(validateCommand(frame).ok).toBe(true)
    expect(isFollowUp(frame)).toBe(true)
    expect(uiRequestReason(frame.userMessage)).toBe('as ui')
    expect(p.shown).toEqual(['user: ' + text])
    expect(p.cleared()).toBe(1)
  })

  it('Save as artifact names the reply the same way and is never forced', () => {
    const p = page({ active: { slug: 'yard', chat: 'c.jsonl' }, replyCount: 1 })
    p.save(0)
    const frame = JSON.parse(p.sent[0])
    expect(frame.type).toBe('user.message')
    expect(frame.text).toBe("Save the previous reply as an artifact named \"Alien 'designs'\" using SaveArtifact. The reply to save is the one that begins: \"Here are four 'designs': just tell me plainly, no cards\".")
    expect(uiRequestReason(frame.text)).toBeNull()
  })

  it('sends nothing outside a project chat or while disconnected', () => {
    const none = page({ active: null, replyCount: 1 })
    none.show(0)
    expect(none.sent).toEqual([])
    expect(none.shown[0]).toMatch(/needs an open project chat/)
    const off = page({ active: { slug: 'yard', chat: null }, replyCount: 1 }, false)
    off.show(0)
    expect(off.sent).toEqual([])
    expect(off.shown[0]).toMatch(/Not connected/)
  })

  it('every project reply gets the link next to Save as artifact; a typed turn and a click clear the old Sources line', () => {
    const src = fnSource('markSaveableReplies')
    expect(src).toContain('onclick="saveAsArtifact(')
    expect(src).toContain('onclick="showReplyAsUi(')
    expect(fnSource('sendChatMessage')).toContain('clearChatCitations()')
    expect(fnSource('sendUiAction')).toContain('clearChatCitations()')
  })
})

// ═══ 4. generated pictures (F174) ═════════════════════════
// An Image with a "prompt" is painted by the engine; the final frame carries
// the engine's annotation (`el.image`) and `ui.image` events keyed on the
// image key fill it in. The page builds the URL from a checked key and slug
// and fetches it with the token into a blob URL — never a bare <img src>.

const KEY = 'a'.repeat(32)
const KEY2 = 'b'.repeat(32)
/** The page's name for a picture in its map: the project's slug and the key (one key can be painted in two projects). */
const P = (key: string, slug = 'p') => `${slug}/${key}`
const PROMPT = 'curving path of weathered grey flagstones through low ferns, morning light, photo'

/** One Image in a Card; `image` is the engine's annotation (omitted = none). */
function picSpec(image?: unknown, extra: Record<string, unknown> = {}) {
  const img: Record<string, unknown> = { type: 'Image', props: { prompt: PROMPT, alt: 'Stone path', caption: 'Option A', ...extra } }
  if (image !== undefined) img.image = image
  return { root: 'c', elements: { c: { type: 'Card', props: { title: 'A' }, children: ['img'] }, img } }
}
const done = (key = KEY, extra: Record<string, unknown> = {}) => ({ status: 'done', key, slug: 'p', w: 1024, h: 768, ...extra })
/** A final frame for `surface`, drawn through upsertSurface so the figure sits in the document. */
function drawPic(page: Page, surface: string, image?: unknown, partial = false) {
  return page.upsertSurface({ type: 'ui.render', toolId: 't-' + surface, surfaceId: surface, partial, spec: picSpec(image) })!
}
const fig = (el: Node) => el.querySelector('figure.genui-image-gen')!
const boxText = (el: Node) => el.querySelector('.genui-image-box')!.textContent
const tick = () => new Promise(r => setTimeout(r, 0))

describe('dashboard genui: generated pictures — wiring', () => {
  const js = scripts()

  it('handles ui.image next to ui.render, rechecks on reconnect, forgets on a cleared pane', () => {
    const arm = js.slice(js.indexOf("case 'ui.image'"), js.indexOf('break;', js.indexOf("case 'ui.image'")))
    expect(arm).toContain('applyUiImage(event)')
    expect(js.indexOf("case 'ui.image'")).toBeGreaterThan(js.indexOf("case 'ui.render'"))
    expect(js.indexOf("case 'ui.image'") - js.indexOf("case 'ui.render'")).toBeLessThan(400)
    const onopen = js.slice(js.indexOf('ws.onopen = function()'), js.indexOf('ws.onclose'))
    expect(onopen).toContain('genuiRecheckImages()')
    expect(fnSource('clearChatPane')).toContain('genuiForgetImages()')
  })

  it('never points an <img> at the API: the picture comes through fetch and a blob URL', () => {
    expect(js).not.toMatch(/setAttribute\(\s*['"]src['"]\s*,\s*['"]\/api\//)
    expect(js).not.toMatch(/\.src\s*=\s*['"]\/api\//)
    expect(fnSource('genuiLoadImage')).toContain("fetch('/api/projects/' + m.slug + '/images/' + key + '.png')")
    expect(fnSource('genuiLoadImage')).toContain('URL.createObjectURL(blob)')
    // the key and slug are checked against the engine's own patterns before any URL is built from them
    expect(js).toContain('var GENUI_IMAGE_KEY_RE = /^[0-9a-f]{32}$/;')
    expect(js).toContain('var GENUI_IMAGE_SLUG_RE = /^[a-z0-9-]{1,64}$/;')
  })

  it('styles: the box keeps the picture shape, the pulse honours reduced motion, a lightbox', () => {
    expect(html).toContain('.genui-image-box {')
    expect(html).toContain('aspect-ratio: 1 / 1')
    expect(html).toContain('@keyframes genui-pulse')
    expect(html).toContain('@media (prefers-reduced-motion: reduce) { .genui-image-pulse { animation: none; } }')
    expect(html).toContain('.genui-lightbox {')
  })
})

describe('dashboard genui: generated pictures — every state', () => {
  it('a partial frame says the picture comes later: no fetch, no key, no pulse, never "image unavailable"', () => {
    const { page, msgs, fetched } = harness()
    const el = drawPic(page, 'opts', undefined, true)
    expect(boxText(el)).toBe('Picture comes when the card is finished')
    expect(fig(el).hasAttribute('data-image-key')).toBe(false)
    expect(el.querySelector('.genui-image-box')!.classList.contains('genui-image-pulse')).toBe(false)
    expect(msgs.textContent).not.toContain('image unavailable')
    // even an annotation riding a partial frame starts nothing
    const el2 = drawPic(page, 'opts2', done(), true)
    expect(boxText(el2)).toBe('Picture comes when the card is finished')
    expect(fetched).toEqual([])
    expect(page.genuiImages).toEqual({})
    expect(el.querySelector('.genui-image-alt')!.textContent).toBe('Stone path')
    expect(el.querySelector('figcaption')!.textContent).toBe('Option A')
  })

  it('a final frame with no annotation (catalog demo, old transcript) says the picture was not generated', () => {
    const { page, fetched } = harness()
    const el = drawPic(page, 'opts')
    expect(boxText(el)).toBe('Stone path — picture not generated')
    // the box names the alt itself, so the alt line under it is hidden
    expect(el.querySelector('.genui-image-alt')!.classList.contains('genui-hidden')).toBe(true)
    expect(el.querySelector('.genui-image-box')!.style.aspectRatio).toBe('1 / 1')
    expect(fetched).toEqual([])
  })

  it('off: the alt and the engine\'s reason', () => {
    const { page } = harness()
    const el = drawPic(page, 'opts', { status: 'off', reason: 'pictures are generated in project chats only' })
    expect(boxText(el)).toBe('Stone path — pictures are generated in project chats only')
    expect(fig(el).hasAttribute('data-image-key')).toBe(false)
  })

  it('queued and running pulse; failed names the reason; the box takes the picture\'s shape', () => {
    const { page, fetched } = harness()
    const q = drawPic(page, 'q', { status: 'queued', key: KEY, slug: 'p', w: 1024, h: 768 })
    expect(boxText(q)).toBe('Picture queued…')
    expect(q.querySelector('.genui-image-box')!.classList.contains('genui-image-pulse')).toBe(true)
    expect(q.querySelector('.genui-image-box')!.style.aspectRatio).toBe('1024 / 768')
    expect(fig(q).getAttribute('data-image-key')).toBe(KEY)
    expect(q.querySelector('.genui-image-alt')!.classList.contains('genui-hidden')).toBe(false)
    const r = drawPic(page, 'r', { status: 'running', key: KEY2, slug: 'p', w: 1024, h: 1024 })
    expect(boxText(r)).toBe('Painting the picture…')
    expect(r.querySelector('.genui-image-box')!.classList.contains('genui-image-pulse')).toBe(true)
    const f = drawPic(page, 'f', { status: 'failed', key: 'c'.repeat(32), slug: 'p', w: 1024, h: 1024, reason: 'ComfyUI did not answer at http://pc:8188 (timeout)' })
    expect(boxText(f)).toBe('Picture failed: ComfyUI did not answer at http://pc:8188 (timeout)')
    expect(f.querySelector('.genui-image-box')!.classList.contains('genui-image-pulse')).toBe(false)
    expect(f.querySelector('.genui-image-box')!.classList.contains('genui-image-failed')).toBe(true)
    expect(fetched).toEqual([])
  })

  it('done: "Loading picture…", one fetch of /api/projects/p/images/<key>.png, then an <img> on the blob URL', async () => {
    const { page, fetched, blobs } = harness({ fetch: async () => reply(200, 'image/png') })
    const el = drawPic(page, 'opts', done())
    expect(boxText(el)).toBe('Loading picture…')
    expect(fetched).toEqual([`/api/projects/p/images/${KEY}.png`])
    await tick()
    const img = el.querySelector('.genui-image-box img')!
    expect(img.getAttribute('src')).toBe('blob:page/1')
    expect(img.getAttribute('alt')).toBe('Stone path')
    expect(blobs.created).toEqual([{ blob: 'png-bytes' }])
    expect(page.genuiImages[P(KEY)]).toMatchObject({ status: 'done', url: 'blob:page/1', loading: false })
    // a second surface showing the same key draws at once from the cached blob URL: no second fetch
    const again = drawPic(page, 'other', done())
    expect(again.querySelector('.genui-image-box img')!.getAttribute('src')).toBe('blob:page/1')
    expect(fetched).toHaveLength(1)
  })

  it('a refused or wrong-typed load marks the picture failed with the HTTP status', async () => {
    const { page } = harness({ fetch: async (u) => (u.includes(KEY) ? reply(401, 'application/json') : reply(200, 'text/html')) })
    const a = drawPic(page, 'a', done())
    const b = drawPic(page, 'b', done(KEY2))
    await tick()
    expect(boxText(a)).toBe('Picture failed: could not load the picture (HTTP 401)')
    expect(boxText(b)).toBe('Picture failed: could not load the picture (HTTP 200, text/html)')
    expect(a.querySelector('img')).toBeNull()
  })

  it('an annotation with a bad key, slug or status draws as off: "bad picture reference"', () => {
    const { page, fetched } = harness()
    for (const [i, im] of [
      done('A'.repeat(32)), done('a'.repeat(31)), done('../../x'), { ...done(), slug: '../p' }, { ...done(), slug: 'P' },
      { ...done(), status: 'painted' }, { ...done(), key: 7 }, { ...done(), status: '__proto__' },
    ].entries()) {
      const el = drawPic(page, 'bad' + i, im)
      expect(boxText(el), JSON.stringify(im)).toBe('Stone path — bad picture reference')
      expect(fig(el).hasAttribute('data-image-key')).toBe(false)
    }
    expect(fetched).toEqual([])
    expect(page.genuiImages).toEqual({})
  })

  it('a URL Image while the call streams: the neutral placeholder, no "Load image from" button; the final frame draws it', () => {
    const { page } = harness()
    const spec = (src: string) => ({ root: 'i', elements: { i: { type: 'Image', props: { src, alt: 'River table' } } } })
    const el = page.upsertSurface({ type: 'ui.render', toolId: 't1', surfaceId: 'ref', partial: true, spec: spec('https://exa') })!
    expect(el.querySelector('.genui-image-ph')!.textContent).toBe('River table')
    expect(el.querySelector('button')).toBeNull()
    page.upsertSurface({ type: 'ui.render', toolId: 't1', surfaceId: 'ref', partial: false, spec: spec('https://example.com/t.jpg') })
    expect(el.querySelector('button.genui-image-load')!.textContent).toBe('Load image from example.com')
    expect(el.querySelector('img')).toBeNull()
  })
})

describe('dashboard genui: generated pictures — ui.image and the map', () => {
  it('applyUiImage fills every figure showing the key and leaves the others alone', async () => {
    const { page, fetched } = harness({ fetch: async () => reply(200, 'image/png') })
    const queued = { status: 'queued', key: KEY, slug: 'p', w: 1024, h: 1024 }
    const a = drawPic(page, 'a', queued)
    const b = drawPic(page, 'b', queued)
    const c = drawPic(page, 'c', { ...queued, key: KEY2 })
    page.applyUiImage({ type: 'ui.image', key: KEY, slug: 'p', status: 'running' })
    expect([boxText(a), boxText(b), boxText(c)]).toEqual(['Painting the picture…', 'Painting the picture…', 'Picture queued…'])
    page.applyUiImage({ type: 'ui.image', key: KEY, slug: 'p', status: 'done' })
    expect(fetched).toEqual([`/api/projects/p/images/${KEY}.png`])
    await tick()
    expect(a.querySelector('img')!.getAttribute('src')).toBe('blob:page/1')
    expect(b.querySelector('img')!.getAttribute('src')).toBe('blob:page/1')
    page.applyUiImage({ type: 'ui.image', key: KEY2, slug: 'p', status: 'failed', reason: 'interrupted on the ComfyUI PC' })
    expect(boxText(c)).toBe('Picture failed: interrupted on the ComfyUI PC')
  })

  it('a late event for a key no surface shows only updates the map; a malformed one is ignored', () => {
    const { page, fetched } = harness()
    expect(() => page.applyUiImage({ type: 'ui.image', key: KEY, slug: 'p', status: 'done' })).not.toThrow()
    expect(page.genuiImages[P(KEY)]).toMatchObject({ status: 'done', slug: 'p', url: '' })
    expect(fetched).toEqual([]) // nothing shows it, so nothing is fetched
    for (const bad of [
      { key: 'x', slug: 'p', status: 'done' }, { key: KEY2, slug: '../p', status: 'done' }, { key: KEY2, slug: 'p', status: 'painted' },
      { key: KEY2, slug: 'p' }, null, 'ui.image',
    ]) expect(() => page.applyUiImage(bad as any)).not.toThrow()
    expect(Object.keys(page.genuiImages)).toEqual([P(KEY)])
  })

  it('merge: done never goes back; a fresh queued/running replaces a failure; otherwise the more advanced status wins', () => {
    const { page } = harness()
    const ev = (key: string, status: string, reason?: string) => page.applyUiImage({ type: 'ui.image', key, slug: 'p', status, reason })
    ev(KEY, 'done')
    ev(KEY, 'failed', 'late')
    ev(KEY, 'running')
    expect(page.genuiImages[P(KEY)].status).toBe('done')
    ev(KEY2, 'failed', 'ComfyUI did not finish within 300 s')
    const el = drawPic(page, 'retry', { status: 'queued', key: KEY2, slug: 'p', w: 1024, h: 1024 })
    expect(page.genuiImages[P(KEY2)]).toMatchObject({ status: 'queued', reason: '' })
    expect(boxText(el)).toBe('Picture queued…')
    ev(KEY2, 'running')
    drawPic(page, 'stale', { status: 'queued', key: KEY2, slug: 'p', w: 1024, h: 1024 })
    expect(page.genuiImages[P(KEY2)].status).toBe('running')
    expect(boxText(el)).toBe('Painting the picture…')
  })

  // Completeness review: the key hashes how a picture is made, not where, so two
  // projects asking for one prompt run two jobs under one key. A job still in
  // the FIFO for project q must neither fill nor fail project p's card.
  it('a picture is its project and its key: an event for the same key from another project leaves the card alone', async () => {
    const { page, fetched } = harness({ fetch: async () => reply(200, 'image/png') })
    const el = drawPic(page, 'mine', { status: 'queued', key: KEY, slug: 'p', w: 1024, h: 1024 })
    expect(fig(el).getAttribute('data-image-slug')).toBe('p')
    page.applyUiImage({ type: 'ui.image', key: KEY, slug: 'q', status: 'running' })
    page.applyUiImage({ type: 'ui.image', key: KEY, slug: 'q', status: 'failed', reason: 'interrupted on the ComfyUI PC' })
    expect(boxText(el)).toBe('Picture queued…')
    page.applyUiImage({ type: 'ui.image', key: KEY, slug: 'q', status: 'done' })
    expect(boxText(el)).toBe('Picture queued…')
    expect(fetched).toEqual([]) // nothing shows q's picture, so nothing fetches it — least of all into p's card
    expect(page.genuiImages[P(KEY)]).toMatchObject({ status: 'queued', slug: 'p', key: KEY })
    expect(page.genuiImages[P(KEY, 'q')]).toMatchObject({ status: 'done', slug: 'q', key: KEY })
    // p's own events still land, and the picture comes from p
    page.applyUiImage({ type: 'ui.image', key: KEY, slug: 'p', status: 'done' })
    expect(fetched).toEqual([`/api/projects/p/images/${KEY}.png`])
    await tick()
    expect(el.querySelector('img')!.getAttribute('src')).toBe('blob:page/1')
    // q's events do not even redraw p's card
    const shown = el.querySelector('img')
    page.applyUiImage({ type: 'ui.image', key: KEY, slug: 'q', status: 'failed', reason: 'x' })
    expect(el.querySelector('img')).toBe(shown)
  })

  it('a card for each project showing one key: each fills from its own project', async () => {
    const { page, fetched } = harness({ fetch: async () => reply(200, 'image/png') })
    const p = drawPic(page, 'in-p', { status: 'running', key: KEY, slug: 'p', w: 1024, h: 1024 })
    const q = drawPic(page, 'in-q', { status: 'queued', key: KEY, slug: 'q', w: 1024, h: 1024 })
    page.applyUiImage({ type: 'ui.image', key: KEY, slug: 'q', status: 'done' })
    expect(boxText(p)).toBe('Painting the picture…')
    expect(fetched).toEqual([`/api/projects/q/images/${KEY}.png`])
    await tick()
    expect(q.querySelector('img')!.getAttribute('src')).toBe('blob:page/1')
    expect(p.querySelector('img')).toBeNull()
  })

  // failed ranks below done on purpose: the page's own load failure turns a
  // done picture failed, and a later done — an event, a recheck or a re-render
  // that finds it made — must fetch it again, not stay failed.
  it('a picture whose load failed is fetched again by a later done event or a re-render that finds it made', async () => {
    let answer = 401
    const { page, fetched } = harness({ fetch: async () => (answer === 200 ? reply(200, 'image/png') : reply(answer, 'application/json')) })
    const el = drawPic(page, 'opts', done())
    await tick()
    expect(boxText(el)).toBe('Picture failed: could not load the picture (HTTP 401)')
    expect(page.genuiImages[P(KEY)]).toMatchObject({ status: 'failed', url: '', loading: false })
    // a done event: fetched again
    answer = 503
    page.applyUiImage({ type: 'ui.image', key: KEY, slug: 'p', status: 'done' })
    expect(fetched).toEqual([`/api/projects/p/images/${KEY}.png`, `/api/projects/p/images/${KEY}.png`])
    await tick()
    expect(boxText(el)).toBe('Picture failed: could not load the picture (HTTP 503)')
    // a re-render whose annotation finds the picture made: fetched again, and this time shown
    answer = 200
    const again = drawPic(page, 'again', done())
    expect(fetched).toHaveLength(3)
    await tick()
    expect(again.querySelector('img')!.getAttribute('src')).toBe('blob:page/1')
    expect(el.querySelector('img')!.getAttribute('src')).toBe('blob:page/1')
    // and once shown, a late failure never takes it back
    page.applyUiImage({ type: 'ui.image', key: KEY, slug: 'p', status: 'failed', reason: 'late' })
    expect(page.genuiImages[P(KEY)]).toMatchObject({ status: 'done', url: 'blob:page/1' })
  })

  it('the recheck after a reconnect asks the record of queued/running pictures only and applies it', async () => {
    const answers: Record<string, unknown> = {
      [`/api/projects/p/images/${KEY}.json`]: { status: 'done', w: 1024, h: 1024 },
      [`/api/projects/p/images/${KEY2}.json`]: { status: 'failed', reason: 'interrupted — the engine stopped before this picture finished' },
    }
    const { page, fetched } = harness({ fetch: async (u) => (u.endsWith('.json') ? reply(200, 'application/json', answers[u]) : reply(200, 'image/png')) })
    const a = drawPic(page, 'a', { status: 'running', key: KEY, slug: 'p', w: 1024, h: 1024 })
    const b = drawPic(page, 'b', { status: 'queued', key: KEY2, slug: 'p', w: 1024, h: 1024 })
    page.applyUiImage({ type: 'ui.image', key: 'd'.repeat(32), slug: 'p', status: 'failed', reason: 'x' })
    page.applyUiImage({ type: 'ui.image', key: 'e'.repeat(32), slug: 'p', status: 'done' })
    page.genuiRecheckImages()
    expect(fetched.sort()).toEqual([`/api/projects/p/images/${KEY}.json`, `/api/projects/p/images/${KEY2}.json`])
    await tick(); await tick()
    expect(fetched).toContain(`/api/projects/p/images/${KEY}.png`)
    await tick()
    expect(a.querySelector('img')!.getAttribute('src')).toMatch(/^blob:page\//)
    expect(boxText(b)).toBe('Picture failed: interrupted — the engine stopped before this picture finished')
  })

  it('a cleared pane frees every blob URL and empties the map in place', async () => {
    const { page, blobs } = harness({ fetch: async () => reply(200, 'image/png') })
    drawPic(page, 'a', done())
    await tick()
    const map = page.genuiImages
    page.genuiForgetImages()
    expect(blobs.revoked).toEqual(['blob:page/1'])
    expect(map).toEqual({})
  })
})

describe('dashboard genui: generated pictures — the lightbox', () => {
  async function opened() {
    const h = harness({ fetch: async () => reply(200, 'image/png') })
    const el = drawPic(h.page, 'opts', done())
    await tick()
    el.querySelector('button.genui-image-open')!.fire('click')
    return { ...h, el, box: h.document.body.querySelector('.genui-lightbox') }
  }

  it('a click on a done picture opens the picture with its alt, prompt and a Download link named after the alt', async () => {
    const { box } = await opened()
    expect(box).not.toBeNull()
    expect(box!.getAttribute('role')).toBe('dialog')
    expect(box!.querySelector('img.genui-lightbox-img')!.getAttribute('src')).toBe('blob:page/1')
    expect(box!.querySelector('.genui-lightbox-alt')!.textContent).toBe('Stone path')
    expect(box!.querySelector('.genui-lightbox-prompt')!.textContent).toBe(PROMPT)
    const dl = box!.querySelector('a')!
    expect(dl.textContent).toBe('Download')
    expect(dl.getAttribute('href')).toBe('blob:page/1')
    expect(dl.getAttribute('download')).toBe(`stone-path-${KEY.slice(0, 8)}.png`)
  })

  it('Escape, the backdrop and Close each close it; a click inside the panel does not', async () => {
    const esc = await opened()
    esc.document.fire('keydown', { key: 'Enter' })
    expect(esc.document.body.querySelector('.genui-lightbox')).not.toBeNull()
    esc.document.fire('keydown', { key: 'Escape' })
    expect(esc.document.body.querySelector('.genui-lightbox')).toBeNull()
    expect(esc.document.listeners.keydown).toEqual([])

    const back = await opened()
    const panel = back.box!.querySelector('.genui-lightbox-panel')!
    back.box!.fire('click', { target: panel })
    expect(back.document.body.querySelector('.genui-lightbox')).not.toBeNull()
    back.box!.fire('click', { target: back.box })
    expect(back.document.body.querySelector('.genui-lightbox')).toBeNull()

    const close = await opened()
    close.box!.querySelector('button.genui-lightbox-btn')!.fire('click')
    expect(close.document.body.querySelector('.genui-lightbox')).toBeNull()
    // only one at a time
    close.el.querySelector('button.genui-image-open')!.fire('click')
    close.el.querySelector('button.genui-image-open')!.fire('click')
    expect(close.document.body.querySelectorAll('.genui-lightbox')).toHaveLength(1)
  })

  it('the download name falls back to "picture" and caps the alt at 40 characters', async () => {
    const h = harness({ fetch: async () => reply(200, 'image/png') })
    const spec = (alt: string, key: string) => ({ root: 'i', elements: { i: { type: 'Image', props: { prompt: PROMPT, alt }, image: done(key) } } })
    const a = h.page.upsertSurface({ type: 'ui.render', toolId: 'ta', surfaceId: 'a', partial: false, spec: spec('!!!', KEY) })!
    const b = h.page.upsertSurface({ type: 'ui.render', toolId: 'tb', surfaceId: 'b', partial: false, spec: spec('A very long title for a walnut river table with a blue resin river', KEY2) })!
    await tick()
    a.querySelector('button.genui-image-open')!.fire('click')
    expect(h.document.body.querySelector('.genui-lightbox a')!.getAttribute('download')).toBe(`picture-${KEY.slice(0, 8)}.png`)
    b.querySelector('button.genui-image-open')!.fire('click')
    const name = h.document.body.querySelector('.genui-lightbox a')!.getAttribute('download')!
    expect(name).toBe(`a-very-long-title-for-a-walnut-river-tab-${KEY2.slice(0, 8)}.png`)
    expect(name.length - `-${KEY2.slice(0, 8)}.png`.length).toBeLessThanOrEqual(40)
  })
})

describe('dashboard genui: generated pictures — the pane changes conversation (stage C review)', () => {
  /**
   * The Chat pane's own functions (clearChatPane, renderTranscript,
   * openProjectChat, onProjectOpened) compiled in one scope with the genui
   * section, so they share its picture map; what they call outside it is
   * stubbed. `transcript` answers fetchTranscript; the pane's lines are plain
   * nodes in #chatMessages.
   */
  function paneHarness(transcript: (file: string) => Promise<unknown>, state: Record<string, unknown> = {}) {
    const document = makeDocument()
    const msgs = new Node('div'); msgs.id = 'chatMessages'; document.body.appendChild(msgs)
    for (const id of ['chatProjectStrip', 'chatProjectLabel']) { const n = new Node('div'); n.id = id; document.body.appendChild(n) }
    const fetched: string[] = []
    const blobs = { created: [] as unknown[], revoked: [] as string[] }
    const projectsState = { active: null, renderedChat: null, openedSeq: 0, names: { p: 'P' }, paths: { p: '/x' }, slug: null, ...state }
    const env: Record<string, unknown> = {
      document, projectsState,
      ws: { readyState: 1, send: () => {} },
      appendChatMsg: (role: string, text: string) => { const n = new Node('div'); n.className = 'chat-msg'; n.textContent = role + ': ' + text; msgs.appendChild(n) },
      brainViz: { setActive: () => {} },
      fetch: async (url: string) => { fetched.push(url); return reply(200, 'image/png') },
      URL: {
        createObjectURL: (b: unknown) => { blobs.created.push(b); return 'blob:page/' + blobs.created.length },
        revokeObjectURL: (u: string) => { blobs.revoked.push(u) },
      },
      fetchTranscript: (_slug: string, file: string) => transcript(file),
      appendChatTool: () => 'row', summarizeInput: () => '', clearChatCitations: () => {}, restoreCodingCwd: () => {},
      showConnProject: () => {}, parseProjectsHash: () => null, history: { replaceState: () => {} }, showProjectCwd: () => {},
      projFetch: () => new Promise(() => {}), projUrl: (s: string) => '/api/projects/' + s, loadProjectChats: () => {},
      markSaveableReplies: () => {}, projStatus: () => {}, switchTab: () => {},
    }
    const names = Object.keys(env)
    const page = new Function(...names, fnSource('escHtml') + '\n' + genuiSection() + '\n' +
      ['clearChatPane', 'renderTranscript', 'openProjectChat', 'onProjectOpened'].map(fnSource).join('\n') +
      '\nreturn { upsertSurface: upsertSurface, applyUiImage: applyUiImage, genuiImages: genuiImages,' +
      ' openProjectChat: openProjectChat, onProjectOpened: onProjectOpened };')(...names.map(n => env[n])) as {
      upsertSurface: Page['upsertSurface']; applyUiImage: Page['applyUiImage']; genuiImages: Page['genuiImages']
      openProjectChat: (slug: string, file: string | null) => Promise<unknown> | undefined
      onProjectOpened: (event: Record<string, unknown>) => Promise<unknown> | undefined
    }
    return { page, document, msgs, fetched, blobs, projectsState }
  }
  /** A stored chat whose one RenderUI call shows KEY with the state the server read from its record. */
  const storedChat = (status: string) => ({ messages: [
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'RenderUI',
      input: { surface: 'aliens', spec: picSpec({ status, key: KEY, slug: 'p', w: 1024, h: 1024 }) } }] },
  ] })
  const held = () => { let open!: (t: unknown) => void; const p = new Promise(r => { open = r }); return { p, open } }
  const KEY3 = 'c'.repeat(32)

  it('reopening a chat: a done ui.image that lands while the transcript loads beats the record the server read', async () => {
    const t = held()
    const h = paneHarness(() => t.p)
    // the chat the pane showed before: its loaded picture is freed by the first clear
    h.page.upsertSurface({ type: 'ui.render', toolId: 'old', surfaceId: 'old', partial: false, spec: picSpec(done(KEY2)) })
    await tick()
    const opening = h.page.openProjectChat('p', 'c.jsonl')
    expect(h.blobs.revoked).toEqual(['blob:page/1'])
    // the server read the sidecar as "running"; the picture finishes before the page reads the reply
    h.page.applyUiImage({ type: 'ui.image', key: KEY, slug: 'p', status: 'done' })
    t.open(storedChat('running'))
    await opening
    await tick()
    expect(h.page.genuiImages[P(KEY)]).toMatchObject({ status: 'done', url: 'blob:page/2' })
    expect(h.msgs.querySelector('.genui-image-box img')!.getAttribute('src')).toBe('blob:page/2')
    expect(h.fetched).toEqual([`/api/projects/p/images/${KEY2}.png`, `/api/projects/p/images/${KEY}.png`])
  })

  it('reopening a chat: a picture the old conversation drew while the transcript loaded is freed with it', async () => {
    const t = held()
    const h = paneHarness(() => t.p)
    const opening = h.page.openProjectChat('p', 'c.jsonl')
    // the engine is still bound to the last chat until the transcript is drawn: its turn can draw meanwhile
    h.page.upsertSurface({ type: 'ui.render', toolId: 'late', surfaceId: 'late', partial: false, spec: picSpec(done(KEY2)) })
    await tick()
    expect(h.page.genuiImages[P(KEY2)].url).toBe('blob:page/1')
    t.open(storedChat('queued'))
    await opening
    expect(h.blobs.revoked).toEqual(['blob:page/1'])
    expect(Object.keys(h.page.genuiImages)).toEqual([P(KEY)])
  })

  it('a new project chat empties the pane through clearChatPane: the old pictures\' blob URLs are freed, the map emptied', async () => {
    const h = paneHarness(() => new Promise(() => {}), { active: { slug: 'p', chat: 'c.jsonl', title: 'Old' }, renderedChat: 'p/c.jsonl' })
    h.page.upsertSurface({ type: 'ui.render', toolId: 'old', surfaceId: 'old', partial: false, spec: picSpec(done()) })
    await tick()
    h.page.onProjectOpened({ type: 'project.opened', slug: 'p', chat: null, title: null })
    expect(h.document.body.querySelectorAll('[data-image-key]')).toHaveLength(0)
    expect(h.blobs.revoked).toEqual(['blob:page/1'])
    expect(h.page.genuiImages).toEqual({})
  })

  it('a reconnect into another bound chat frees the stale chat\'s pictures and keeps the live turn\'s and any newer state', async () => {
    const t = held()
    const h = paneHarness(() => t.p, { active: { slug: 'p', chat: 'old.jsonl', title: 'Old' }, renderedChat: 'p/old.jsonl' })
    h.page.upsertSurface({ type: 'ui.render', toolId: 'stale', surfaceId: 'stale', partial: false, spec: picSpec(done(KEY3)) })
    await tick()
    expect(h.page.genuiImages[P(KEY3)].url).toBe('blob:page/1')
    const opened = h.page.onProjectOpened({ type: 'project.opened', slug: 'p', chat: 'other.jsonl', title: 'Other' })
    // this chat's live turn streams in while the transcript loads: a cached picture, already shown
    const live = h.page.upsertSurface({ type: 'ui.render', toolId: 'live', surfaceId: 'live', partial: false, spec: picSpec(done(KEY2)) })!
    await tick()
    expect(live.querySelector('img')!.getAttribute('src')).toBe('blob:page/2')
    // and a stored picture finishes after the server read its record as running
    h.page.applyUiImage({ type: 'ui.image', key: KEY, slug: 'p', status: 'done' })
    t.open(storedChat('running'))
    await opened
    await tick()
    expect(h.blobs.revoked).toEqual(['blob:page/1'])
    expect(Object.keys(h.page.genuiImages).sort()).toEqual([P(KEY), P(KEY2)])
    expect(live.querySelector('img')!.getAttribute('src')).toBe('blob:page/2')
    expect(h.page.genuiImages[P(KEY)]).toMatchObject({ status: 'done', url: 'blob:page/3' })
  })
})

describe('dashboard genui: generated pictures — a withdrawn or cramped card (stage C review)', () => {
  it('a streaming surface withdrawn before its final frame no longer promises the picture', () => {
    const { page, fetched } = harness()
    page.upsertSurface({ type: 'ui.render', toolId: 't1', surfaceId: 't1', partial: true, spec: picSpec() })
    const el = page.upsertSurface({ type: 'ui.render', toolId: 't1', surfaceId: 't1', partial: false, spec: null, errors: ['the turn was stopped before this call finished'] })!
    expect(el.classList.contains('genui-withdrawn')).toBe(true)
    expect(boxText(el)).toBe('Stone path — picture not generated (the card was not finished)')
    expect(el.querySelector('.genui-image-alt')!.classList.contains('genui-hidden')).toBe(true)
    expect(el.querySelector('.genui-image-box')!.classList.contains('genui-image-pulse')).toBe(false)
    expect(fetched).toEqual([])
  })

  it('a withdrawn surface leaves a picture the engine already reported alone', () => {
    const { page } = harness()
    const el = page.upsertSurface({ type: 'ui.render', toolId: 't1', surfaceId: 'opts', partial: false, spec: picSpec({ status: 'queued', key: KEY, slug: 'p', w: 1024, h: 1024 }) })!
    page.upsertSurface({ type: 'ui.render', toolId: 't1', surfaceId: 'opts', partial: false, spec: null, errors: ['x'] })
    expect(boxText(el)).toBe('Picture queued…')
    const off = page.upsertSurface({ type: 'ui.render', toolId: 't2', surfaceId: 'off', partial: false, spec: picSpec({ status: 'off', reason: 'pictures are generated in project chats only' }) })!
    page.upsertSurface({ type: 'ui.render', toolId: 't2', surfaceId: 'off', partial: false, spec: null, errors: ['x'] })
    expect(boxText(off)).toBe('Stone path — pictures are generated in project chats only')
  })

  it('a long reason in a small box scrolls inside it instead of being cut off top and bottom', () => {
    const rule = (sel: string) => { const i = html.indexOf(sel + ' {'); return html.slice(i, html.indexOf('}', i)) }
    expect(rule('.genui-image-msg')).toContain('max-height: 100%')
    expect(rule('.genui-image-msg')).toContain('overflow-y: auto')
    expect(rule('.genui-image-box')).toContain('align-items: safe center')
  })
})

// ═══ 5. pictures from project files ═══════════════════════
// An Image whose src is a relative image path shows a file the model wrote
// into the project (dashboard transcript, 2026-10-11: 1:1 printable SVG
// templates the page could not show). The engine's annotation carries
// `{ status: 'file', slug, path }` and the page treats it like a done
// generated picture: a fetch of /api/projects/:slug/files/<path> with the
// token, a blob URL in an <img>, the lightbox, a Download named after the
// file. Never inline, never innerHTML: an SVG in an <img> runs no script.

const PATH = 'tower/templates/tower_v1.1_30in.svg'
const fileState = (path = PATH, slug = 'p') => ({ status: 'file', slug, path })
const F = (path = PATH, slug = 'p') => `${slug}/file:${path}`
function fileSpec(image?: unknown) {
  const img: Record<string, unknown> = { type: 'Image', props: { alt: 'Tower template', caption: '30 in' } }
  if (image !== undefined) img.image = image
  return { root: 'c', elements: { c: { type: 'Card', props: { title: 'Templates' }, children: ['img'] }, img } }
}
function drawFile(page: Page, surface: string, image?: unknown, partial = false) {
  return page.upsertSurface({ type: 'ui.render', toolId: 't-' + surface, surfaceId: surface, partial, spec: fileSpec(image) })!
}

describe('dashboard genui: pictures from project files — wiring', () => {
  const js = scripts()

  it('checks the path against the engine\'s own rule before it builds a URL, builds the URL segment by segment, and never writes HTML', () => {
    expect(js).toContain('var GENUI_IMAGE_PATH_RE = ' + PROJECT_IMAGE_PATH_RE.toString() + ';')
    expect(js).toContain('var GENUI_IMAGE_PATH_MAX = 200;')
    expect(fnSource('genuiFileUrl')).toContain("'/api/projects/' + slug + '/files/' + path.split('/').map(encodeURIComponent).join('/')")
    for (const fn of ['genuiGeneratedImage', 'genuiFillImage', 'genuiLoadImage', 'genuiOpenLightbox', 'genuiImageAnnotation', 'genuiMergeFile', 'genuiFileUrl']) {
      expect(fnSource(fn), fn).not.toContain('innerHTML')
      expect(fnSource(fn), fn).not.toContain('insertAdjacentHTML')
    }
    expect(js).not.toMatch(/setAttribute\(\s*['"]src['"]\s*,\s*['"]\/api\//)
    expect(js).not.toMatch(/\.src\s*=\s*['"]\/api\//)
    // only an <img> ever shows it: no <object>, <embed>, <iframe> or inline <svg> from a file
    for (const fn of ['genuiFillImage', 'genuiOpenLightbox']) {
      expect(fnSource(fn), fn).not.toMatch(/genuiEl\('(object|embed|iframe|svg)'/)
      expect(fnSource(fn), fn).not.toMatch(/createElementNS/)
    }
  })
})

describe('dashboard genui: pictures from project files — every state', () => {
  it('file: "Loading <name>…", one fetch of /api/projects/p/files/<path> with each segment encoded, then an <img> on the blob URL', async () => {
    const { page, fetched, blobs } = harness({ fetch: async () => reply(200, 'image/png') })
    const el = drawFile(page, 'opts', fileState())
    expect(fig(el)).not.toBeNull()
    expect(boxText(el)).toBe('Loading tower_v1.1_30in.svg…')
    expect(fetched).toEqual(['/api/projects/p/files/tower/templates/tower_v1.1_30in.svg'])
    expect(fig(el).getAttribute('data-image-key')).toBe('file:' + PATH)
    expect(fig(el).getAttribute('data-image-slug')).toBe('p')
    await tick()
    const img = el.querySelector('.genui-image-box img')!
    expect(img.getAttribute('src')).toBe('blob:page/1')
    expect(img.getAttribute('alt')).toBe('Tower template')
    expect(el.querySelector('figcaption')!.textContent).toBe('30 in')
    expect(blobs.created).toEqual([{ blob: 'png-bytes' }])
    expect(page.genuiImages[F()]).toMatchObject({ status: 'done', url: 'blob:page/1', loading: false, path: PATH, key: 'file:' + PATH, slug: 'p' })
    // a path with spaces and parentheses is encoded per segment (its own harness: the stub's selector matcher cannot refill a name with a space)
    const spaced = harness()
    drawFile(spaced.page, 'sp', fileState('my tower (v2)/front view.png'))
    expect(spaced.fetched).toEqual(['/api/projects/p/files/my%20tower%20(v2)/front%20view.png'])
    // the box takes the file's own shape: no fixed aspect ratio
    expect(el.querySelector('.genui-image-box')!.style.aspectRatio).toBe('auto')
  })

  it('a failed load names the file and the HTTP status; a wrong type counts as a failure; a later frame fetches it again', async () => {
    let answer: FakeReply = reply(404, 'application/json')
    const { page, fetched } = harness({ fetch: async () => answer })
    const el = drawFile(page, 'opts', fileState())
    await tick()
    expect(boxText(el)).toBe('tower/templates/tower_v1.1_30in.svg could not be loaded (HTTP 404)')
    expect(el.querySelector('.genui-image-box')!.classList.contains('genui-image-failed')).toBe(true)
    expect(el.querySelector('img')).toBeNull()
    expect(page.genuiImages[F()]).toMatchObject({ status: 'failed', url: '' })
    answer = reply(200, 'text/html')
    const again = drawFile(page, 'opts', fileState())
    expect(fetched).toHaveLength(2)
    await tick()
    expect(boxText(again)).toBe('tower/templates/tower_v1.1_30in.svg could not be loaded (HTTP 200, text/html)')
    answer = reply(200, 'image/png')
    const third = drawFile(page, 'opts', fileState())
    expect(fetched).toHaveLength(3)
    await tick()
    expect(third.querySelector('img')!.getAttribute('src')).toBe('blob:page/1')
  })

  // Security review of track C (F175): the page used to turn every file into
  // a same-origin blob: URL. An <img> runs nothing, but "Open image in new
  // tab" on that URL opens the SVG as a document of the dashboard's origin,
  // where its <script> can fetch the served page and read the token the
  // server embeds in it. A data: URL has an opaque origin: the picture draws
  // the same, and a script inside it can reach nothing of the dashboard's.
  it('an SVG file is shown through a data: URL, never a same-origin blob URL; nothing is created or revoked for it', async () => {
    const { page, fetched, blobs } = harness({ fetch: async () => reply(200, 'image/svg+xml', SVG_BODY) })
    const el = drawFile(page, 'opts', fileState())
    await tick()
    expect(el.querySelector('.genui-image-box img')!.getAttribute('src')).toBe(SVG_DATA_URL)
    expect(blobs.created).toEqual([])
    expect(page.genuiImages[F()]).toMatchObject({ status: 'done', url: SVG_DATA_URL, loading: false })
    // read again for a newer frame: the old data: URL is simply replaced, nothing to revoke
    drawFile(page, 'opts', fileState())
    expect(fetched).toHaveLength(2)
    await tick()
    expect(blobs.revoked).toEqual([])
    expect(el.querySelector('.genui-image-box img')!.getAttribute('src')).toBe(SVG_DATA_URL)
  })

  it('the SVG rule is in the code: the loader builds a data: URL for image/svg+xml and only a blob: URL is ever revoked', () => {
    const load = fnSource('genuiLoadImage')
    expect(load).toContain("type === 'image/svg+xml'")
    expect(load).toContain("'data:image/svg+xml;base64,'")
    expect(fnSource('genuiRevoke')).toContain("indexOf('blob:') === 0")
  })

  it('a file read again while its lightbox is open: the lightbox switches to the new picture before the old blob is freed', async () => {
    let n = 0
    const h = harness({ fetch: async () => reply(200, 'image/png', 'bytes-' + ++n) })
    const el = drawFile(h.page, 'opts', fileState('front.png'))
    await tick()
    el.querySelector('button.genui-image-open')!.fire('click')
    const box = h.document.body.querySelector('.genui-lightbox')!
    expect(box.querySelector('img.genui-lightbox-img')!.getAttribute('src')).toBe('blob:page/1')
    drawFile(h.page, 'again', fileState('front.png'))
    await tick()
    expect(box.querySelector('img.genui-lightbox-img')!.getAttribute('src')).toBe('blob:page/2')
    expect(box.querySelector('a')!.getAttribute('href')).toBe('blob:page/2')
    expect(h.blobs.revoked).toEqual(['blob:page/1'])
  })

  it('a new final frame fetches a shown file again (it may have changed) and keeps the old picture until the new one is in', async () => {
    const { page, fetched, blobs } = harness({ fetch: async () => reply(200, 'image/png') })
    const a = drawFile(page, 'a', fileState('front.png'))
    await tick()
    expect(a.querySelector('img')!.getAttribute('src')).toBe('blob:page/1')
    // a second surface showing the same file draws the picture at once and asks for it again
    const b = drawFile(page, 'b', fileState('front.png'))
    expect(b.querySelector('img')!.getAttribute('src')).toBe('blob:page/1')
    expect(fetched).toHaveLength(2)
    await tick()
    expect(b.querySelector('img')!.getAttribute('src')).toBe('blob:page/2')
    expect(a.querySelector('img')!.getAttribute('src')).toBe('blob:page/2')
    expect(blobs.revoked).toEqual(['blob:page/1'])
    expect(page.genuiImages[F('front.png')]).toMatchObject({ status: 'done', url: 'blob:page/2', stale: false, loading: false })
  })

  // Review: a frame that showed the file while its read was still in flight
  // was never marked stale (the entry had no url yet), so both frames shared
  // the one read and a template rewritten between two quick calls kept
  // showing the first bytes. The frame's own read is owed once the one in
  // flight answers — whether that one succeeded or not.
  it('a frame that shows a file while its read is in flight gets its own read once that one answers; the first bytes show meanwhile', async () => {
    const answers: Array<(r: FakeReply) => void> = []
    const { page, fetched, blobs } = harness({ fetch: () => new Promise<FakeReply>(resolve => { answers.push(resolve) }) })
    const a = drawFile(page, 'a', fileState('front.png'))
    expect(fetched).toHaveLength(1)
    expect(page.genuiImages[F('front.png')]).toMatchObject({ loading: true, url: '', stale: false })
    // the model rewrote the file and showed it again before the first read answered: one read at a time, but the frame is remembered
    const b = drawFile(page, 'b', fileState('front.png'))
    expect(fetched).toHaveLength(1)
    expect(page.genuiImages[F('front.png')]).toMatchObject({ loading: true, stale: true })
    expect(boxText(b)).toBe('Loading front.png…')
    answers[0](reply(200, 'image/png', 'OLD-bytes'))
    await tick()
    // the first bytes are up in both figures, and the frame's own read went out at once
    expect(a.querySelector('img')!.getAttribute('src')).toBe('blob:page/1')
    expect(b.querySelector('img')!.getAttribute('src')).toBe('blob:page/1')
    expect(fetched).toEqual(['/api/projects/p/files/front.png', '/api/projects/p/files/front.png'])
    expect(page.genuiImages[F('front.png')]).toMatchObject({ loading: true, stale: false, url: 'blob:page/1' })
    answers[1](reply(200, 'image/png', 'NEW-bytes'))
    await tick()
    expect(blobs.created).toEqual([{ blob: 'OLD-bytes' }, { blob: 'NEW-bytes' }])
    expect(a.querySelector('img')!.getAttribute('src')).toBe('blob:page/2')
    expect(b.querySelector('img')!.getAttribute('src')).toBe('blob:page/2')
    expect(blobs.revoked).toEqual(['blob:page/1'])
    expect(page.genuiImages[F('front.png')]).toMatchObject({ status: 'done', url: 'blob:page/2', stale: false, loading: false })
    // nothing new showed it since: no third read
    expect(fetched).toHaveLength(2)
  })

  it('a read that fails while a newer frame waits is made again for that frame instead of shown as failed', async () => {
    const answers: Array<(r: FakeReply) => void> = []
    const { page, fetched } = harness({ fetch: () => new Promise<FakeReply>(resolve => { answers.push(resolve) }) })
    const a = drawFile(page, 'a', fileState('front.png'))
    const b = drawFile(page, 'b', fileState('front.png'))
    expect(fetched).toHaveLength(1)
    // the file was not there when the first read went out; the model wrote it and showed it (frame b)
    answers[0](reply(404, 'application/json'))
    await tick()
    expect(fetched).toHaveLength(2)
    expect(boxText(a)).toBe('Loading front.png…')
    expect(boxText(b)).toBe('Loading front.png…')
    expect(page.genuiImages[F('front.png')]).toMatchObject({ status: 'done', loading: true, stale: false, url: '' })
    answers[1](reply(404, 'application/json'))
    await tick()
    // the frame's own read failed: a failure now, and no further read without a new frame
    expect(boxText(a)).toBe('front.png could not be loaded (HTTP 404)')
    expect(boxText(b)).toBe('front.png could not be loaded (HTTP 404)')
    expect(page.genuiImages[F('front.png')]).toMatchObject({ status: 'failed', loading: false, stale: false })
    expect(fetched).toHaveLength(2)
  })

  it('off (a coding session): the reason in the box and no fetch; a bad reference draws as off', () => {
    const { page, fetched } = harness()
    const off = drawFile(page, 'off', { status: 'off', reason: 'files are shown in project chats only' })
    expect(boxText(off)).toBe('Tower template — files are shown in project chats only')
    for (const [i, im] of [
      fileState('../x.png'), fileState('x.html'), fileState('/etc/passwd.png'), fileState('a\\b.png'), fileState(PATH, 'P'), fileState(PATH, '../p'),
      fileState('a'.repeat(197) + '.png'), { status: 'file', slug: 'p' }, { status: 'file', slug: 'p', path: 7 }, { status: 'file', slug: 'p', path: 'x.svg?v=1' },
    ].entries()) {
      const el = drawFile(page, 'bad' + i, im)
      expect(boxText(el), JSON.stringify(im)).toBe('Tower template — bad file reference')
      expect(fig(el).hasAttribute('data-image-key')).toBe(false)
    }
    expect(fetched).toEqual([])
    expect(page.genuiImages).toEqual({})
  })

  it('a partial frame with a path src draws the neutral placeholder and never a fetch; an unannotated path draws the placeholder', () => {
    const { page, fetched } = harness()
    const spec = (src: string) => ({ root: 'i', elements: { i: { type: 'Image', props: { src, alt: 'Tower template' } } } })
    const el = page.upsertSurface({ type: 'ui.render', toolId: 't1', surfaceId: 'ref', partial: true, spec: spec('tower/templ') })!
    expect(el.querySelector('.genui-image-ph')!.textContent).toBe('Tower template')
    expect(el.querySelector('button')).toBeNull()
    page.upsertSurface({ type: 'ui.render', toolId: 't1', surfaceId: 'ref', partial: false, spec: spec(PATH) })
    expect(el.querySelector('.genui-image-ph')!.textContent).toBe('Tower template')
    expect(el.querySelector('img')).toBeNull()
    expect(fetched).toEqual([])
  })

  it('the lightbox shows the file with its alt and path and downloads it under its own name; a cleared pane frees it', async () => {
    const h = harness({ fetch: async () => reply(200, 'image/svg+xml', SVG_BODY) })
    const el = drawFile(h.page, 'opts', fileState())
    await tick()
    el.querySelector('button.genui-image-open')!.fire('click')
    const box = h.document.body.querySelector('.genui-lightbox')!
    expect(box.querySelector('img.genui-lightbox-img')!.getAttribute('src')).toBe(SVG_DATA_URL)
    expect(box.querySelector('.genui-lightbox-alt')!.textContent).toBe('Tower template')
    expect(box.querySelector('.genui-lightbox-prompt')!.textContent).toBe(PATH)
    const dl = box.querySelector('a')!
    expect(dl.getAttribute('href')).toBe(SVG_DATA_URL)
    expect(dl.getAttribute('download')).toBe('tower_v1.1_30in.svg')
    h.page.genuiForgetImages()
    expect(h.blobs.revoked).toEqual([])   // a data: URL holds nothing to free
    expect(h.page.genuiImages).toEqual({})
    expect(h.document.body.querySelector('.genui-lightbox')).toBeNull()
  })

  it('the recheck after a reconnect never asks about a file', () => {
    const { page, fetched } = harness()
    drawFile(page, 'a', fileState())
    expect(fetched).toHaveLength(1)
    page.genuiRecheckImages()
    expect(fetched).toHaveLength(1)
  })
})

// ═══ 6. 3D models (Model3D, engine/print3d) ═══════════════
// A Model3D shows the .stl of a model MakeModel built. The engine's
// annotation carries `{ status: 'file', slug, path, download? }`; the page
// checks the paths against its verbatim copy of the engine's rule, fetches
// the .stl with the token, and draws it with its own WebGL viewer. The DOM
// stub has no WebGL, so the viewer's own fallback is what draws here: the
// fetch, the parse, the save buttons and every state are what is pinned.

const MODEL = 'models/hook/hook.stl'
function modelSpec(model?: unknown) {
  const m: Record<string, unknown> = { type: 'Model3D', props: { alt: 'Hook', caption: '60 × 30 × 45 mm' } }
  if (model !== undefined) m.model = model
  return { root: 'c', elements: { c: { type: 'Card', props: { title: 'Hook' }, children: ['m'] }, m } }
}
function drawModel(page: Page, surface: string, model?: unknown, partial = false) {
  return page.upsertSurface({ type: 'ui.render', toolId: 't-' + surface, surfaceId: surface, partial, spec: modelSpec(model) })!
}
const modelBox = (el: Node) => el.querySelector('.genui-model-box')!.textContent
function stlReply(bytes: Uint8Array): FakeReply {
  return { ok: true, status: 200, headers: { get: () => 'model/stl' }, blob: () => Promise.resolve({ blob: 'stl-bytes' }), arrayBuffer: () => Promise.resolve(bytes.slice().buffer as ArrayBuffer), json: () => Promise.resolve(null) }
}

describe('dashboard genui: Model3D — wiring', () => {
  const js = scripts()
  it('checks paths against the engine\'s own model rule, builds the URL through genuiFileUrl and never writes HTML', () => {
    expect(js).toContain('var GENUI_MODEL_PATH_RE = ' + PROJECT_MODEL_PATH_RE.toString() + ';')
    expect(js).toContain('Model3D: function(el, ctx) { return genuiModel3D(el, ctx); },')
    for (const fn of ['genuiModel3D', 'genuiModelLoad', 'genuiModelSave', 'genuiModelStart', 'genuiModelSay', 'genuiModelAnnotation', 'genuiModelRelease']) {
      expect(fnSource(fn), fn).not.toContain('innerHTML')
      expect(fnSource(fn), fn).not.toContain('insertAdjacentHTML')
    }
    // The parts are asked for first (one small answer), then one mesh is fetched: the parts mesh or the .stl itself.
    expect(fnSource('genuiModelLoad')).toContain('fetch(genuiModelPartsUrl(v.slug, v.path))')
    expect(fnSource('genuiModelFetch')).toContain('fetch(genuiFileUrl(v.slug, path))')
    expect(fnSource('genuiModelSave')).toContain('fetch(genuiFileUrl(slug, path))')
  })

  it('genuiParseStl reads a binary and an ASCII STL with their bounds, and nothing else', () => {
    const parse = new Function(fnSource('genuiParseStl') + '\n' + fnSource('genuiStlBounds') + '\nreturn genuiParseStl;')() as (b: ArrayBuffer) => { count: number; min: number[]; max: number[] } | null
    const bin = parse(binaryStl(box(0, 0, 0, 60, 30, 45)).slice().buffer as ArrayBuffer)!
    expect([bin.count, bin.min, bin.max]).toEqual([12, [0, 0, 0], [60, 30, 45]])
    expect(parse(asciiStl(box(1, 2, 3, 4, 5, 6)).slice().buffer as ArrayBuffer)).toMatchObject({ count: 12, min: [1, 2, 3], max: [4, 5, 6] })
    expect(parse(new TextEncoder().encode('PK a zip, not a mesh').buffer as ArrayBuffer)).toBeNull()
    expect(parse(new ArrayBuffer(3))).toBeNull()
  })
})

describe('dashboard genui: Model3D — every state', () => {
  it('a partial frame promises the view; no annotation, off and a bad reference say why, with no fetch', () => {
    const { page, fetched } = harness()
    expect(modelBox(drawModel(page, 'p1', { status: 'file', slug: 'p', path: MODEL }, true))).toBe('3D view comes when the card is finished')
    expect(modelBox(drawModel(page, 'p2'))).toBe('Hook — 3D view not shown')
    expect(modelBox(drawModel(page, 'p3', { status: 'off', reason: '3D models are shown in project chats only' }))).toBe('Hook — 3D models are shown in project chats only')
    const bads = [{ status: 'file', slug: 'p', path: '../x.stl' }, { status: 'file', slug: 'P!', path: MODEL }, { status: 'file', slug: 'p', path: 'models/hook/hook.3mf' }, { status: 'file', slug: 'p', path: 7 }]
    bads.forEach((bad, i) => expect(modelBox(drawModel(page, 'b' + i, bad))).toBe('Hook — bad model reference'))
    expect(fetched).toEqual([])
  })

  it('a file: fetched once with the token route, parsed, and drawn (here by the fallback, since the stub has no WebGL)', async () => {
    const { page, fetched } = harness({ fetch: async () => stlReply(binaryStl(box(0, 0, 0, 60, 30, 45))) })
    const el = drawModel(page, 'm', { status: 'file', slug: 'p', path: MODEL, download: 'models/hook/hook.3mf' })
    expect(modelBox(el)).toBe('Loading hook.stl …')
    // First the model's parts (here the stub answers with no parts view), then the .stl, once.
    expect(fetched).toEqual(['/api/projects/p/models/parts?model=models%2Fhook%2Fhook.stl'])
    for (let i = 0; i < 6; i++) await tick()
    expect(fetched).toEqual(['/api/projects/p/models/parts?model=models%2Fhook%2Fhook.stl', '/api/projects/p/files/models/hook/hook.stl'])
    expect(modelBox(el)).toBe('This browser cannot draw the 3D view; the picture of the model shows it from four sides.')
    expect(el.querySelectorAll('button.genui-model-btn').map(b => b.textContent)).toEqual(['Reset view', 'Save hook.3mf', 'Save hook.stl'])
    expect(el.querySelector('.genui-model .genui-image-alt')!.textContent).toBe('Hook')
    expect(el.querySelector('.genui-model figcaption')!.textContent).toBe('60 × 30 × 45 mm')
  })

  it('a failed load and a file that is not an STL say so in the box', async () => {
    const gone = harness({ fetch: async () => reply(404, 'application/json') })
    const a = drawModel(gone.page, 'g', { status: 'file', slug: 'p', path: MODEL })
    await tick(); await tick()
    expect(modelBox(a)).toBe('models/hook/hook.stl could not be loaded (HTTP 404)')
    const junk = harness({ fetch: async () => stlReply(new TextEncoder().encode('not a mesh at all')) })
    const b = drawModel(junk.page, 'j', { status: 'file', slug: 'p', path: MODEL })
    await tick(); await tick()
    expect(modelBox(b)).toBe('models/hook/hook.stl could not be loaded (not an STL the viewer can read)')
  })

  it('Save fetches the file with the token and hands the browser a download named after it', async () => {
    const h = harness({ fetch: async () => stlReply(binaryStl(box(0, 0, 0, 1, 1, 1))) })
    const el = drawModel(h.page, 's', { status: 'file', slug: 'p', path: MODEL, download: 'models/hook/hook.3mf' })
    await tick(); await tick()
    const save = el.querySelectorAll('button.genui-model-btn')[1]
    save.fire('click')
    expect(save.disabled).toBe(true)
    await tick(); await tick()
    expect(h.fetched[h.fetched.length - 1]).toBe('/api/projects/p/files/models/hook/hook.3mf')
    expect(h.blobs.created).toEqual([{ blob: 'stl-bytes' }])
    expect(save.disabled).toBe(false)
    expect(save.textContent).toBe('Save hook.3mf')
    expect(h.document.body.querySelector('a')).toBeNull() // the link was added for the click and taken away again
  })
})

// ═══ 7. 3D models: parts (click a part, see its line, remove it, bring it back) ═══
// MakeModel traces which statement of a design made which faces (engine/print3d/parts.ts); the routes are
// engine/print3d/partsApi.ts. The page asks for a model's parts first and loads one mesh: the parts mesh (each
// triangle's attribute bytes are its part number) when there is a current one, else the .stl. The stub has no
// WebGL and no canvas, so a click on the model is pinned through its two halves: the pick (a ray against the
// triangles, pure) and the panel a picked part draws. F258: the owner could not point at two stray cubes for
// seven hours; this is the pointing.

const PARTS_URL = '/api/projects/p/models/parts?model=models%2Fhook%2Fhook.stl'
const PARTS_MESH_URL = '/api/projects/p/files/models/hook/hook.parts.stl'
const STRAY_TEXT = 'translate([-13, -9, 0]) rotate([0, 0, 45]) cube([6, 6, 14]);'
function partsAnswer(over: Record<string, unknown> = {}) {
  return {
    current: true, mesh: 'models/hook/hook.parts.stl',
    parts: {
      schema: 1, source: 'models/hook.scad', sourceSha256: 'abc', untraced: 0,
      statements: [
        { line: 5, ord: 0, text: 'translate([-10, -6, 0]) cube([20, 12, 14]);', module: 'faceted_box', parts: 2 },
        { line: 6, ord: 0, text: STRAY_TEXT, module: 'faceted_box', parts: 2 },
        { line: 9, ord: 0, text: 'difference() { … }', module: 'body', parts: 3 },
        { line: 14, ord: 0, text: 'body();', module: null, parts: 3 },
        { line: 11, ord: 0, text: 'translate([0, -7, 7]) rotate([-90, 0, 0]) cylinder(h = 4, r = 2);', module: 'body', parts: 1 },
        { line: 10, ord: 0, text: 'cube([20, 12, 14]);', module: 'body', parts: 1 },
      ],
      parts: [
        { id: 1, what: 'cube', cutter: false, own: 0, targets: [0, 2, 3], within: [0, 2, 3], triangles: 12 },
        { id: 2, what: 'cube', cutter: false, own: 1, targets: [1, 2, 3], within: [1, 2, 3], triangles: 12 },
        { id: 3, what: 'cylinder', cutter: true, own: 4, targets: [4, 3], within: [4, 2, 3], triangles: 24 },
        // Written straight into a difference as its first child: taking it away takes the difference.
        { id: 4, what: 'cube', cutter: false, own: 5, targets: [2, 3], within: [5, 2, 3], triangles: 12 },
      ],
      disabled: [{ line: 17, ord: 0, text: 'translate([0, 0, 30]) sphere(2);', module: null }],
    },
    ...over,
  }
}
/** A parts mesh: two boxes, the first one part 1, the second part 2. */
function partsMesh(): Uint8Array {
  const bytes = binaryStl([...box(0, 0, 0, 10, 10, 10), ...box(20, 0, 0, 26, 6, 10)])
  const view = new DataView(bytes.buffer)
  for (let t = 0; t < 24; t++) view.setUint16(84 + t * 50 + 48, t < 12 ? 1 : 2, true)
  return bytes
}
function partsFetch(state: { answer: unknown; partsStatus?: number; meshStatus?: number; post?: () => FakeReply }) {
  return async (url: string): Promise<FakeReply> => {
    if (url.includes('/models/parts?')) return reply(state.partsStatus ?? 200, 'application/json', state.answer)
    if (url.endsWith('/models/part')) return state.post ? state.post() : reply(200, 'application/json', { ok: true, on: false, line: 6 })
    if (url.endsWith('.parts.stl')) return state.meshStatus ? reply(state.meshStatus, 'application/json') : stlReply(partsMesh())
    return stlReply(binaryStl(box(0, 0, 0, 10, 10, 10)))
  }
}
const FILE_MODEL = { status: 'file', slug: 'p', path: MODEL }
const panelOf = (el: Node) => el.querySelector('.genui-model-parts')!
const viewerOf = (el: Node) => (el.querySelector('.genui-model') as unknown as { __genuiModel: Record<string, any> }).__genuiModel
const settle = async () => { for (let i = 0; i < 6; i++) await tick() }

describe('dashboard genui: Model3D parts — loading', () => {
  it('asks for the parts first and loads one mesh: the parts mesh, when the model has a current one', async () => {
    const h = harness({ fetch: partsFetch({ answer: partsAnswer() }) })
    const el = drawModel(h.page, 'm', FILE_MODEL)
    await settle()
    expect(h.fetched).toEqual([PARTS_URL, PARTS_MESH_URL])
    const v = viewerOf(el)
    expect(v.parts.parts.length).toBe(4)
    expect([...v.mesh.ids.slice(0, 2), ...v.mesh.ids.slice(12, 14)]).toEqual([1, 1, 2, 2])
    expect(texts(panelOf(el).children)).toEqual([
      'Click a part of the model to see the line of the design that made it; from there you can remove it or ask for a change to it.',
      'Removed (switched off in the design, not deleted):',
      'Bring it backline 17: translate([0, 0, 30]) sphere(2);',
    ])
  })

  it('a design that has changed since the build: the .stl itself, no parts to click, and the panel says to build again', async () => {
    const h = harness({ fetch: partsFetch({ answer: partsAnswer({ current: false }) }) })
    const el = drawModel(h.page, 'm', FILE_MODEL)
    await settle()
    expect(h.fetched).toEqual([PARTS_URL, '/api/projects/p/files/models/hook/hook.stl'])
    expect(viewerOf(el).parts).toBeNull()
    expect(texts(panelOf(el).children)).toEqual(['The design has changed since this model was built: ask CynCo to build it again, then its parts can be clicked.'])
  })

  it('a model with no parts list, an answer that is not one, and a parts mesh that cannot be loaded: the model is shown all the same', async () => {
    const none = harness({ fetch: partsFetch({ answer: { error: 'this model has no parts list' }, partsStatus: 404 }) })
    const a = drawModel(none.page, 'a', FILE_MODEL)
    await settle()
    expect(none.fetched).toEqual([PARTS_URL, '/api/projects/p/files/models/hook/hook.stl'])
    expect(panelOf(a).children.length).toBe(0)
    expect(modelBox(a)).toBe('This browser cannot draw the 3D view; the picture of the model shows it from four sides.')

    const junk = harness({ fetch: partsFetch({ answer: { parts: { statements: 'x' } } }) })
    drawModel(junk.page, 'j', FILE_MODEL)
    await settle()
    expect(junk.fetched).toEqual([PARTS_URL, '/api/projects/p/files/models/hook/hook.stl'])

    const lost = harness({ fetch: partsFetch({ answer: partsAnswer(), meshStatus: 404 }) })
    const c = drawModel(lost.page, 'c', FILE_MODEL)
    await settle()
    expect(lost.fetched).toEqual([PARTS_URL, PARTS_MESH_URL, '/api/projects/p/files/models/hook/hook.stl'])
    expect(viewerOf(c).parts).toBeNull()
    expect(modelBox(c)).toBe('This browser cannot draw the 3D view; the picture of the model shows it from four sides.')
  })

  it('genuiPartsView keeps only what it can use: whole part numbers, statement indexes that exist, a mesh path that passes the rule', () => {
    const { page } = harness()
    expect(page.genuiPartsView!(null)).toBeNull()
    expect(page.genuiPartsView!({ parts: { statements: [], parts: [] } })).toBeNull()
    const view = page.genuiPartsView!({
      current: 'yes', mesh: '../x.stl',
      parts: { source: 'models/hook.scad', statements: [{ line: 5, ord: 0, text: 'cube(1);', module: 7, parts: 1 }], disabled: [null],
        parts: [{ id: 1, what: 'cube', own: 0, targets: [0, 9, -1, 0.5], within: [0, 3] }, { id: 0 }, { id: 1.5 }, { id: 70000 }, null, { id: 2, own: 4, targets: 'x' }] },
    })!
    expect(view.current).toBe(false)
    expect(view.mesh).toBe('')
    expect(view.parts.map((p: any) => [p.id, p.own, p.targets, p.within])).toEqual([[1, 0, [0], [0]], [2, -1, [], []]])
    expect(view.statements[0]).toEqual({ line: 5, ord: 0, text: 'cube(1);', module: '', parts: 1 })
    expect(view.disabled).toEqual([{ line: 0, ord: 0, text: '', module: '', parts: 0 }])
  })

  it('genuiParseStl hands back the part number of every triangle', () => {
    const parse = new Function(fnSource('genuiParseStl') + '\n' + fnSource('genuiStlBounds') + '\nreturn genuiParseStl;')() as (b: ArrayBuffer) => { count: number; ids: Uint16Array }
    const mesh = parse(partsMesh().slice().buffer as ArrayBuffer)
    expect([mesh.count, [...mesh.ids].filter(i => i === 1).length, [...mesh.ids].filter(i => i === 2).length]).toEqual([24, 12, 12])
  })
})

describe('dashboard genui: Model3D parts — the pick', () => {
  const { page } = harness()
  const pos = new Float32Array([...box(0, 0, 0, 10, 10, 10), ...box(20, 0, 0, 26, 6, 10)])
  const pick = (eye: number[], at: number[], nx = 0, ny = 0) => page.genuiModelPick!(pos, 24, eye, at, 4 / 3, nx, ny)

  it('the triangle under the middle of the view is the one the eye looks at', () => {
    expect(pick([5, -100, 5], [5, 0, 5])).toBeLessThan(12)
    expect(pick([23, -100, 5], [23, 0, 5])).toBeGreaterThanOrEqual(12)
    // From above, and from behind.
    expect(pick([23, 3, 200], [23, 3, 0])).toBeGreaterThanOrEqual(12)
    expect(pick([5, 300, 5], [5, 0, 5])).toBeLessThan(12)
  })

  it('of two parts on one line of sight, the nearer; beside the model, nothing', () => {
    expect(pick([-100, 3, 5], [0, 3, 5])).toBeLessThan(12)
    expect(pick([200, 3, 5], [0, 3, 5])).toBeGreaterThanOrEqual(12)
    expect(pick([5, -100, 50], [5, 0, 50])).toBe(-1)
  })

  it('a point of the view away from its middle follows the camera\'s field of view', () => {
    // Looking at the gap between the boxes from the front: the middle misses both, a little left hits the first, a little right the second.
    expect(pick([15, -100, 5], [15, 0, 5])).toBe(-1)
    expect(pick([15, -100, 5], [15, 0, 5], -0.25)).toBeLessThan(12)
    expect(pick([15, -100, 5], [15, 0, 5], 0.25)).toBeGreaterThanOrEqual(12)
    // Up in the view is +Z.
    expect(pick([5, -100, 5], [5, 0, 5], 0, 0.9)).toBe(-1)
  })
})

describe('dashboard genui: Model3D parts — the panel of a picked part', () => {
  async function picked(id: number, state: Parameters<typeof partsFetch>[0] = { answer: partsAnswer() }) {
    const h = harness({ fetch: partsFetch(state) })
    const input = new Node('textarea'); input.id = 'chatInput'; h.document.body.appendChild(input)
    const el = drawModel(h.page, 'm', FILE_MODEL)
    await settle()
    const v = viewerOf(el)
    v.sel = id
    h.page.genuiModelPanel!(v)
    return { h, el, v, input, panel: panelOf(el), buttons: () => panelOf(el).querySelectorAll('button') }
  }

  it('says what it is and the line that made it, and offers to remove it, what it was made inside, or to ask for a change', async () => {
    const { panel, buttons } = await picked(2)
    expect(texts(panel.children).slice(0, 2)).toEqual(['A cube, made by line 6 in faceted_box() of hook.scad:', STRAY_TEXT])
    expect(texts(buttons())).toEqual([
      'Remove all 2 parts that line makes',
      'Remove everything line 9 in body() makes (3 parts)',
      'Remove everything line 14 makes (3 parts)',
      'Ask CynCo to change it',
      'Bring it back',
    ])
    // Each wider Remove says the statement it would switch off.
    expect(texts(panel.querySelectorAll('.genui-part-off code'))).toEqual(['difference() { … }', 'body();', 'line 17: translate([0, 0, 30]) sphere(2);'])
  })

  it('a hole is called a hole; a part that is the body of a difference is removed with what is cut from it', async () => {
    const hole = await picked(3)
    expect(hole.panel.children[0].textContent).toBe('A hole cut by a cylinder, made by line 11 in body() of hook.scad:')
    expect(texts(hole.buttons()).slice(0, 2)).toEqual(['Remove this hole', 'Remove everything line 14 makes (3 parts)'])
    const body = await picked(4)
    expect(texts(body.buttons()).slice(0, 2)).toEqual(['Remove it with what is cut from it (line 9 in body())', 'Remove everything line 14 makes (3 parts)'])
  })

  it('Remove asks the engine to switch that statement off, says so while the model is built again, then loads the model again', async () => {
    const { h, panel, buttons } = await picked(2)
    h.fetched.length = 0
    buttons()[0].fire('click')
    expect(texts(panel.children)).toEqual(['Removing it and building the model again …'])
    expect(h.posts).toEqual([{ url: '/api/projects/p/models/part', method: 'POST', body: { model: MODEL, line: 6, ord: 0, on: false } }])
    await settle()
    expect(h.fetched).toEqual(['/api/projects/p/models/part', PARTS_URL, PARTS_MESH_URL])
    expect(panel.children[0].textContent).toBe('Removed: line 6. The model was built again, and CynCo is told at its next turn.')
    // Nothing is picked any more: the hint is back.
    expect(panel.children[1].textContent).toMatch(/^Click a part of the model/)
  })

  it('Bring it back asks for the statement to be switched on again', async () => {
    const { h, buttons } = await picked(0)
    const back = buttons().find(b => b.textContent === 'Bring it back')!
    back.fire('click')
    expect(h.posts).toEqual([{ url: '/api/projects/p/models/part', method: 'POST', body: { model: MODEL, line: 17, ord: 0, on: true } }])
  })

  it('a refusal is said in the engine\'s own words, in red, and nothing is loaded again', async () => {
    const why = 'CynCo is working in this project\'s chat and may be editing this design: press Stop or wait for the turn to end, then try again'
    const { h, panel, buttons } = await picked(2, { answer: partsAnswer(), post: () => reply(409, 'application/json', { error: why }) })
    h.fetched.length = 0
    buttons()[0].fire('click')
    await settle()
    expect(h.fetched).toEqual(['/api/projects/p/models/part'])
    expect(panel.children[0].textContent).toBe(why)
    expect(panel.children[0].className).toContain('genui-model-bad')
    // The part is still picked, so the owner can try again.
    expect(texts(buttons())[0]).toBe('Remove all 2 parts that line makes')
  })

  it('Ask CynCo to change it puts the part and its line into the message box, for the owner to finish', async () => {
    const { input, buttons } = await picked(2)
    buttons().find(b => b.textContent === 'Ask CynCo to change it')!.fire('click')
    expect(input.value).toBe(`In models/hook.scad, the cube made by line 6 in faceted_box() (${STRAY_TEXT}): `)
  })

  it('nothing from the route is ever written as HTML', () => {
    for (const fn of ['genuiModelPanel', 'genuiModelSwitch', 'genuiModelAsk', 'genuiModelClick', 'genuiModelFetch', 'genuiPartsView', 'genuiModelReloadAll']) {
      expect(fnSource(fn), fn).not.toContain('innerHTML')
      expect(fnSource(fn), fn).not.toContain('insertAdjacentHTML')
    }
  })
})

// ═══ The 3D view's editor: its arithmetic, held to the engine's (2026-12-10) ═══
describe('Model3D editing: the page\'s arithmetic is the engine\'s', async () => {
  const { placeEdits, shapeTriangles } = await import('../../print3d/edits.js')
  const { editRow } = await import('../../print3d/editsApi.js')
  type Ed = Record<string, (...a: any[]) => any>
  const lift = (active: { slug: string; chat: string } | null = { slug: 'p', chat: 'c.jsonl' }): Ed => {
    const make = new Function('document', 'ws', 'appendChatMsg', 'brainViz', 'projectsState', 'fetch', 'URL',
      fnSource('escHtml') + '\n' + fnSource('projectChatUnsettled') + '\n' + genuiSection() +
      '\nreturn { genuiPartsView: genuiPartsView, genuiEdNum: genuiEdNum, genuiEdSnap: genuiEdSnap, genuiEdShape: genuiEdShape,' +
      ' genuiEdPlace: genuiEdPlace, genuiEdRows: genuiEdRows, genuiEdKey: genuiEdKey, genuiEdPayload: genuiEdPayload, genuiModelEdUpload: genuiModelEdUpload };')
    return make(makeDocument(), { readyState: 1, send: () => {} }, () => {}, { setActive: () => {} }, { active }, () => new Promise(() => {}), {}) as Ed
  }
  const I = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
  // Part 1: a 4 x 6 x 30 post hinged at its foot; part 2: a 10 mm cube with no hinge, written before hinges were (no fields).
  const post = shapeTriangles('box', [4, 6, 30], [0, 0, 0])
  const cube = shapeTriangles('box', [10, 10, 10], [20, 0, 0])
  const pos = new Float32Array([...post, ...cube])
  const ids = new Uint16Array([...Array(post.length / 9).fill(1), ...Array(cube.length / 9).fill(2)])
  const body = {
    current: true, mesh: 'models/x/x.parts.stl',
    parts: { source: 'models/x.scad', disabled: [], statements: [{ line: 3, ord: 0, text: 'translate([0, 0, 0]) rotate([0, a, 0]) cube([4, 6, 30]);', module: null, parts: 1 }, { line: 4, ord: 0, text: 'translate([20, 0, 0]) cube(10);', module: null, parts: 1 }],
      parts: [
        { id: 1, what: 'cube', cutter: false, own: 0, targets: [0], within: [0], triangles: 12, min: [0, 0, 0], max: [4, 6, 30], hinge: { at: [0, 0, 0], axes: I }, frame: I },
        { id: 2, what: 'cube', cutter: false, own: 1, targets: [1], within: [1], triangles: 12, min: [20, 0, 0], max: [30, 10, 10] },
      ] },
  }
  const info = body.parts as never
  const engineParts = new Map([[1, { triangles: post, hinge: { at: [0, 0, 0], axes: I }, frame: I }], [2, { triangles: cube, hinge: null, frame: null }]]) as never
  const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 1e-4)
  const cases: Array<[string, any[]]> = [
    ['a move', [{ kind: 'move', target: 1, by: [5, 0, -2] }]],
    ['a turn about the hinge', [{ kind: 'rotate', target: 1, axis: 1, degrees: 90 }]],
    ['a turn of a part with no hinge, about its middle', [{ kind: 'rotate', target: 2, axis: 2, degrees: 30 }]],
    ['a move then a turn, the hinge carried', [{ kind: 'move', target: 1, by: [100, 0, 0] }, { kind: 'rotate', target: 1, axis: 1, degrees: 45 }]],
    ['a stretch along the own axis', [{ kind: 'resize', target: 1, axis: 2, size: 40, keep: 'min' }]],
    ['a copy moved aside', [{ kind: 'copy', of: 2, handle: 'c1' }, { kind: 'move', target: 'c1', by: [10, 0, 0] }]],
    ['a cylinder as a hole, a wedge', [{ kind: 'add', handle: 's1', shape: 'cylinder', size: [8, 8, 12], at: [1, 2, 3], hole: true }, { kind: 'add', handle: 's2', shape: 'wedge', size: [20, 10, 6], at: [0, 0, 0], hole: false }]],
    ['a description', [{ kind: 'describe', handle: 'd1', at: [402.1, 61, 34.5], normal: [0, 0, 1], words: 'a ledge to stop the balls' }]],
  ]
  for (const [what, edits] of cases) {
    it(`${what}: the same boxes as placeEdits`, () => {
      const ed = lift()
      const view = ed.genuiPartsView(body)
      const page = ed.genuiEdPlace(view, { pos, ids, count: pos.length / 9 }, edits)
      const engine = placeEdits(engineParts, edits)
      if (!engine.ok) throw new Error(engine.reason)
      for (const [t, p] of engine.placed) {
        const mine = page.placed[String(t)]
        expect(mine, `target ${t}`).toBeTruthy()
        expect(near(mine.box.min, p.box.min) && near(mine.box.max, p.box.max), `${what}: ${t} ${JSON.stringify(mine.box)} vs ${JSON.stringify(p.box)}`).toBe(true)
        expect(mine.hole).toBe(p.hole)
      }
    })
  }

  it('says each edit in the engine\'s own words', () => {
    const ed = lift()
    const view = ed.genuiPartsView(body)
    const all = cases.flatMap(c => c[1])
    expect(ed.genuiEdRows(view, all)).toEqual(all.map(e => editRow(info, e)))
  })

  it('a view nobody edits uploads nothing more than it drew; one that was edited is put back once', () => {
    const ed = lift()
    let uploads = 0
    const gl = { ARRAY_BUFFER: 1, DYNAMIC_DRAW: 2, bindBuffer: () => {}, bufferData: () => { uploads++ }, createBuffer: () => ({}) }
    const view = ed.genuiPartsView(body)
    const v: any = { gl, view: { posBuf: {}, normBuf: {}, radius: 10 }, mesh: { pos, ids, count: pos.length / 9 }, parts: view, edits: [], edMode: '', edTarget: null, sel: 0, edPos: null, edPlaced: null, edEdited: {} }
    ed.genuiModelEdUpload(v)
    expect(uploads).toBe(0)
    v.edPos = new Float32Array(pos); v.edPlaced = {}
    ed.genuiModelEdUpload(v)
    expect(uploads).toBeGreaterThan(0)
    v.edPos = null; v.edPlaced = null; uploads = 0
    ed.genuiModelEdUpload(v)
    expect(uploads).toBe(2)
    uploads = 0
    ed.genuiModelEdUpload(v)
    expect(uploads).toBe(0)
  })

  it('reads a number typed on a phone, a comma for the point included, and refuses what is not one', () => {
    const ed = lift()
    expect(ed.genuiEdNum('2,5')).toBe(2.5)
    expect(ed.genuiEdNum(' -3.25 ')).toBe(-3.25)
    expect(ed.genuiEdNum('4')).toBe(4)
    for (const no of ['', '1e999', 'abc', '2,5,1', '-']) expect(ed.genuiEdNum(no)).toBeNull()
  })

  it('snaps to whole steps', () => {
    const ed = lift()
    expect(ed.genuiEdSnap(4.6, 1)).toBe(5)
    expect(ed.genuiEdSnap(0.26, 0.1)).toBe(0.3)
    expect(ed.genuiEdSnap(22, 15)).toBe(15)
  })

  it('keeps the staged list under the project, the model and the design\'s hash; sends at most 20 edits to the chat the page shows', () => {
    const ed = lift()
    expect(ed.genuiEdKey('p', 'models/x/x.stl', 'abc')).toBe('cynco.edits.p/models/x/x.stl@abc')
    const many = Array.from({ length: 25 }, () => ({ kind: 'move', target: 1, by: [1, 0, 0] }))
    expect(ed.genuiEdPayload({ path: 'models/x/x.stl', edSha: 'abc', edits: many })).toEqual({ model: 'models/x/x.stl', chat: 'c.jsonl', sha256: 'abc', edits: many.slice(0, 20) })
  })

  it('a parts view keeps each part\'s box, triangles, hinge and own axes, and drops a hinge that is not one', () => {
    const ed = lift()
    const bad = JSON.parse(JSON.stringify(body))
    bad.parts.parts[0].hinge = { at: [0, 'x', 0], axes: I }
    bad.parts.parts[0].frame = [[1, 0, 0], [0, 1, 0]]
    const view = ed.genuiPartsView(bad)
    expect(view.byId[1].hinge).toBeNull()
    expect(view.byId[1].frame).toBeNull()
    expect(view.byId[2].min).toEqual([20, 0, 0])
    expect(view.byId[2].triangles).toBe(12)
    expect(ed.genuiPartsView(body).byId[1].hinge).toEqual({ at: [0, 0, 0], axes: I })
  })
})

// ═══ The 3D view's editor: stage, preview, Apply, Undo (2026-12-10) ═══
describe('dashboard genui: Model3D — editing', () => {
  const SHA = 'a'.repeat(64)
  const ECHO = '▶ Apply 1 change from the 3D view'
  function editAnswer(over: Record<string, unknown> = {}) {
    const a = partsAnswer() as any
    a.sha256 = SHA
    a.parts.parts[0].min = [0, 0, 0]; a.parts.parts[0].max = [10, 10, 10]
    a.parts.parts[1].min = [20, 0, 0]; a.parts.parts[1].max = [26, 6, 10]
    // Written by this engine: every part says where it turns (null: no rotate in its statement) and its own axes.
    for (const q of a.parts.parts) { q.hinge = null; q.frame = [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }
    return { ...a, ...over }
  }
  type EditState = { answer: unknown; edits?: () => FakeReply; undo?: () => FakeReply }
  function editFetch(state: EditState) {
    const base = partsFetch({ answer: state.answer })
    return async (url: string): Promise<FakeReply> => {
      if (url.endsWith('/models/edits')) return state.edits ? state.edits() : reply(200, 'application/json', { ok: true, id: 'e7c1a2b3', echo: ECHO })
      if (url.endsWith('/models/undo-edits')) return state.undo ? state.undo() : reply(200, 'application/json', { ok: true, id: 'e7c1a2b3' })
      return base(url)
    }
  }
  async function editing(id = 1, state: EditState = { answer: editAnswer() }) {
    const h = harness({ project: true, fetch: editFetch(state) })
    const el = drawModel(h.page, 'm', FILE_MODEL)
    await settle()
    const v = viewerOf(el)
    v.sel = id
    h.page.genuiModelPanel!(v)
    const ed = () => el.querySelector('.genui-model-edit')!
    const btn = (label: string) => ed().querySelectorAll('button').find(b => b.textContent === label)
    const rows = () => texts(ed().querySelectorAll('.genui-ed-row span'))
    return { h, el, v, ed, btn, rows }
  }
  const stage = (ed: () => Node, values: Record<string, string>) => {
    for (const [sel, val] of Object.entries(values)) ed().querySelector(sel)!.value = val
  }

  it('offers move, turn, stretch, copy and add for a part its design made, beside the parts panel', async () => {
    const { ed, btn } = await editing(1)
    for (const label of ['Move', 'Rotate', 'Resize', 'Copy', 'Add', 'Describe…']) expect(btn(label), label).toBeTruthy()
    expect(texts(ed().querySelectorAll('select.genui-ed-shape option'))).toEqual(['Box', 'Cylinder', 'Wedge'])
    expect(texts(ed().querySelectorAll('select.genui-ed-hole option'))).toEqual(['Solid', 'Hole'])
  })

  it('a model built before parts carried their hinge: Rotate and Resize are off and the view names the rebuild; Move still works', async () => {
    const answer = editAnswer() as any
    for (const q of answer.parts.parts) { delete q.hinge; delete q.frame }
    const { ed, btn } = await editing(1, { answer })
    expect(ed().textContent).toContain('built before parts carried where they turn: ask CynCo to build it again')
    expect(btn('Rotate')!.disabled).toBe(true)
    expect(btn('Resize')!.disabled).toBe(true)
    expect(btn('Move')!.disabled).toBe(false)
  })

  it('a part made inside a file the design includes cannot be edited, and says why', async () => {
    const answer = editAnswer() as any
    answer.parts.parts[1].own = null
    const { ed, btn } = await editing(2, { answer })
    expect(ed().textContent).toContain('made inside a file the design includes')
    for (const label of ['Move', 'Rotate', 'Resize', 'Copy']) expect(btn(label)!.disabled, label).toBe(true)
  })

  it('a move typed in its boxes is staged as a row and shown at once', async () => {
    const { ed, btn, rows, v } = await editing(1)
    btn('Move')!.fire('click')
    stage(ed, { 'input[data-axis="0"]': '5' })
    btn('Stage')!.fire('click')
    expect(rows()).toEqual(['part 1 (line 5): 5 mm along X'])
    expect(v.edits).toEqual([{ kind: 'move', target: 1, by: [5, 0, 0] }])
    // The preview: part 1's triangles moved 5 mm along X, part 2's where they were.
    expect(v.edPos[0]).toBeCloseTo(v.mesh.pos[0] + 5, 5)
    expect(v.edPos[12 * 9]).toBeCloseTo(v.mesh.pos[12 * 9], 5)
  })

  it('a phone keyboard\'s comma reads as a point, and a box that is not a number stages nothing', async () => {
    const { ed, btn, v } = await editing(1)
    btn('Move')!.fire('click')
    stage(ed, { 'input[data-axis="2"]': '2,5' })
    btn('Stage')!.fire('click')
    expect(v.edits).toEqual([{ kind: 'move', target: 1, by: [0, 0, 2.5] }])
    btn('Move')!.fire('click')
    stage(ed, { 'input[data-axis="0"]': 'abc' })
    btn('Stage')!.fire('click')
    expect(v.edits.length).toBe(1)
    expect(ed().textContent).toContain('is not a number')
  })

  it('a part with no hinge turns about its middle, and the view says so', async () => {
    const { ed, btn, v } = await editing(1)
    btn('Rotate')!.fire('click')
    expect(ed().textContent).toContain('no hinge in the design yet')
    stage(ed, { 'select.genui-ed-axis': '2', 'input.genui-ed-deg': '15' })
    btn('Stage')!.fire('click')
    expect(v.edits).toEqual([{ kind: 'rotate', target: 1, axis: 2, degrees: 15 }])
  })

  it('Copy stages a copy 10 mm aside and picks it; Add stages a shape; a described piece needs its spot and its words', async () => {
    const { ed, btn, rows, v, h } = await editing(1)
    btn('Copy')!.fire('click')
    expect(v.edits).toEqual([{ kind: 'copy', of: 1, handle: 'c1' }, { kind: 'move', target: 'c1', by: [10, 0, 0] }])
    expect(v.edTarget).toBe('c1')
    stage(ed, { 'select.genui-ed-shape': 'cylinder', 'select.genui-ed-hole': 'hole', 'input.genui-ed-sx': '8', 'input.genui-ed-sy': '8', 'input.genui-ed-sz': '12' })
    btn('Add')!.fire('click')
    expect(v.edits[2]).toMatchObject({ kind: 'add', handle: 's1', shape: 'cylinder', size: [8, 8, 12], hole: true })
    btn('Describe…')!.fire('click')
    expect(ed().textContent).toContain('Click the spot on the model where it goes')
    v.edSpot = { at: [5, 5, 10], normal: [0, 0, 1] }
    h.page.genuiModelPanel!(v)
    stage(ed, { 'textarea.genui-ed-words': 'a ledge to stop the balls' })
    btn('Stage')!.fire('click')
    expect(v.edits[3]).toEqual({ kind: 'describe', handle: 'd1', at: [5, 5, 10], normal: [0, 0, 1], words: 'a ledge to stop the balls' })
    expect(rows().length).toBe(4)
    // Undo on a row that made a handle takes the edits that use it too.
    ed().querySelectorAll('.genui-ed-row button')[0].fire('click')
    expect(v.edits.map((e: any) => e.kind)).toEqual(['add', 'describe'])
  })

  it('Apply sends the list to the chat the page shows, says it as the owner\'s turn and locks the list', async () => {
    const { ed, btn, h } = await editing(1)
    btn('Move')!.fire('click')
    stage(ed, { 'input[data-axis="0"]': '5' })
    btn('Stage')!.fire('click')
    btn('Apply 1 change')!.fire('click')
    expect(h.posts).toEqual([{ url: '/api/projects/p/models/edits', method: 'POST', body: { model: MODEL, chat: 'c', sha256: SHA, edits: [{ kind: 'move', target: 1, by: [5, 0, 0] }] } }])
    await settle()
    expect(h.said).toContainEqual(['action', ECHO])
    expect(ed().textContent).toContain('Applying: CynCo is on it')
    expect(btn('Apply 1 change')).toBeUndefined()
    // When the turn ends the view asks for the model again.
    h.fetched.length = 0
    h.page.genuiModelAfterTurn!()
    expect(h.fetched).toContain(PARTS_URL)
  })

  it('a refusal is said in the route\'s words, in red, and the rows stay', async () => {
    const why = 'CynCo is answering: Apply when it is done (your edits stay staged)'
    const { ed, btn, rows } = await editing(1, { answer: editAnswer(), edits: () => reply(409, 'application/json', { error: why }) })
    btn('Move')!.fire('click')
    stage(ed, { 'input[data-axis="0"]': '5' })
    btn('Stage')!.fire('click')
    btn('Apply 1 change')!.fire('click')
    await settle()
    expect(ed().querySelector('.genui-model-bad')!.textContent).toBe(why)
    expect(rows()).toEqual(['part 1 (line 5): 5 mm along X'])
  })

  it('a list kept from an earlier version of the design offers only Clear; one of this version comes back', async () => {
    const store: Record<string, string> = {}
    const ls = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v }, removeItem: (k: string) => { delete store[k] }, key: (i: number) => Object.keys(store)[i] ?? null, get length() { return Object.keys(store).length } }
    ;(globalThis as any).localStorage = ls
    try {
      store['cynco.edits.p/' + MODEL + '@' + 'b'.repeat(64)] = JSON.stringify([{ kind: 'move', target: 1, by: [1, 0, 0] }, { kind: 'move', target: 1, by: [2, 0, 0] }])
      const old = await editing(1)
      expect(old.ed().textContent).toContain('made on an earlier version of the design')
      expect(texts(old.ed().querySelectorAll('button'))).toEqual(['Clear'])
      old.btn('Clear')!.fire('click')
      expect(Object.keys(store)).toEqual([])
      store['cynco.edits.p/' + MODEL + '@' + SHA] = JSON.stringify([{ kind: 'move', target: 1, by: [3, 0, 0] }])
      const kept = await editing(1)
      expect(kept.rows()).toEqual(['part 1 (line 5): 3 mm along X'])
    } finally { delete (globalThis as any).localStorage }
  })

  it('the last Apply\'s outcome is drawn as text, with its Undo; Undo asks the engine to put the design back', async () => {
    const edits = {
      id: 'e7c1a2b3', at: '2026-12-10T21:02:00.000Z', rows: ['part 1 (line 5): 5 mm along X'], open: false, undo: { label: 'Undo last apply (14:02, 1 change)' },
      outcome: { verdicts: [{ target: 1, state: 'missed', error: 5, detail: 'moved 0.0 of 5.0 mm along X' }], cameAlong: [2], gone: [], print: ['2 separate pieces (was 1)'], printFiles: [] },
    }
    const { ed, btn, h } = await editing(1, { answer: editAnswer({ edits }) })
    const text = ed().textContent
    expect(text).toContain('missed: moved 0.0 of 5.0 mm along X')
    expect(text).toContain('2 separate pieces (was 1)')
    expect(text).toContain('1 part came along')
    btn('Undo last apply (14:02, 1 change)')!.fire('click')
    expect(h.posts).toEqual([{ url: '/api/projects/p/models/undo-edits', method: 'POST', body: { model: MODEL } }])
    const pending = await editing(1, { answer: editAnswer({ edits: { ...edits, open: true, outcome: null } }) })
    expect(pending.ed().textContent).toContain('no build has checked these edits yet')
    // A turn's end reloads a view whose last Apply no build has checked, so a check in the owner's next turn shows.
    pending.h.fetched.length = 0
    pending.h.page.genuiModelAfterTurn!()
    expect(pending.h.fetched).toContain(PARTS_URL)
  })

  it('a turn that ends on an engine error reloads the applying views too (not a busy answer or a refused frame)', () => {
    const js = scripts()
    const at = js.indexOf("case 'session.error': {")
    const block = js.slice(at, js.indexOf('break;', at))
    expect(block).toMatch(/if \(!errBusy && !errRefusal\) \{[^}]*genuiModelAfterTurn\(\)/)
  })

  it('nothing from a route is ever written as HTML', () => {
    for (const fn of ['genuiModelEditPanel', 'genuiModelApply', 'genuiModelUndoApply', 'genuiEdRows', 'genuiPartsView']) {
      expect(fnSource(fn), fn).not.toContain('innerHTML')
      expect(fnSource(fn), fn).not.toContain('insertAdjacentHTML')
    }
  })
})
