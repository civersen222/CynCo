/**
 * The dashboard's page, running: its whole script against a small document built from its own markup.
 *
 * The other dashboard tests lift one function out of the page and hand it stand-ins. That says what the function does and
 * not whether anything calls it. This runs the joined page as a browser does (every part, in order), with a socket, a
 * clock, a history and answers of the test's own, so a test can say "the engine was silent for twenty minutes" and look at
 * the Stop button.
 *
 * It is no browser: nothing is laid out (an element's sizes are what a test sets) and style is not read. The document
 * knows the selectors the page uses and throws on one it does not know, so a test cannot pass on a selector misread.
 */
import { vi } from 'vitest'
import { dashboardPage } from './dashboardPage.js'

// A test that runs the page runs the whole joined script, half a megabyte of it, and some run it once for
// every point at which a connection can be lost. Alone that takes about a second; under a full suite's load,
// or beside other work on the PC, it passed the five-second default (seen 2026-12-30: two chat tests timed
// out while four other runs shared the processor). So every test file that takes this helper states its
// limit here, in the one place they share (the rule of F355: a test that runs the real thing says how long
// it may take).
vi.setConfig({ testTimeout: 60_000 })

const VOID = new Set(['input', 'br', 'img', 'meta', 'link', 'hr', 'path', 'rect', 'circle', 'line', 'source'])
const unescape = (s: string): string => s.replace(/&#10;/g, '\n').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&nbsp;/g, '\u00a0').replace(/&middot;/g, '\u00b7').replace(/&mdash;/g, '\u2014').replace(/&rsaquo;/g, '\u203a')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

class TextNode {
  parentNode: El | null = null
  constructor(public textContent: string) {}
}
type Child = El | TextNode

/** As much of an element as the page uses. */
export class El {
  childNodes: Child[] = []
  parentNode: El | null = null
  attrs: Record<string, string> = {}
  style: any = { setProperty(k: string, v: string) { this[k] = v }, removeProperty(k: string) { delete this[k] } }
  listeners: Record<string, ((e: any) => void)[]> = {}
  scrollTop = 0
  scrollHeight = 0
  clientHeight = 0
  offsetHeight = 0
  offsetWidth = 0
  focused = 0
  private typed: string | null = null
  readonly tagName: string
  constructor(tag: string, readonly doc: Doc) { this.tagName = tag.toUpperCase() }
  get nodeName(): string { return this.tagName }

  // ── attributes ──
  getAttribute(n: string): string | null { return Object.hasOwn(this.attrs, n) ? this.attrs[n]! : null }
  setAttribute(n: string, v: unknown): void { this.attrs[n] = String(v) }
  removeAttribute(n: string): void { delete this.attrs[n] }
  hasAttribute(n: string): boolean { return Object.hasOwn(this.attrs, n) }
  get id(): string { return this.attrs.id ?? '' }
  set id(v: string) { this.attrs.id = v }
  get className(): string { return this.attrs.class ?? '' }
  set className(v: string) { this.attrs.class = v }
  get title(): string { return this.attrs.title ?? '' }
  set title(v: string) { this.attrs.title = v }
  get placeholder(): string { return this.attrs.placeholder ?? '' }
  set placeholder(v: string) { this.attrs.placeholder = v }
  get hidden(): boolean { return this.hasAttribute('hidden') }
  set hidden(v: boolean) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden }
  get disabled(): boolean { return this.hasAttribute('disabled') }
  set disabled(v: boolean) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled }
  get value(): string { return this.typed ?? this.attrs.value ?? '' }
  set value(v: string) { this.typed = String(v) }
  get dataset(): Record<string, string> {
    const key = (k: string | symbol): string => 'data-' + String(k).replace(/[A-Z]/g, c => '-' + c.toLowerCase())
    return new Proxy({}, {
      get: (_t, k) => this.attrs[key(k)],
      set: (_t, k, v) => { this.attrs[key(k)] = String(v); return true },
      deleteProperty: (_t, k) => delete this.attrs[key(k)],
    }) as Record<string, string>
  }
  get classList() {
    const list = (): string[] => this.className.split(/\s+/).filter(Boolean)
    const write = (l: string[]): void => { this.className = l.join(' ') }
    return {
      add: (...c: string[]) => write([...new Set([...list(), ...c])]),
      remove: (...c: string[]) => write(list().filter(x => !c.includes(x))),
      contains: (c: string) => list().includes(c),
      toggle: (c: string, on?: boolean) => { const want = on ?? !list().includes(c); write(want ? [...new Set([...list(), c])] : list().filter(x => x !== c)); return want },
    }
  }

  // ── the tree ──
  get children(): El[] { return this.childNodes.filter((c): c is El => c instanceof El) }
  get firstChild(): Child | null { return this.childNodes[0] ?? null }
  get lastChild(): Child | null { return this.childNodes[this.childNodes.length - 1] ?? null }
  get firstElementChild(): El | null { return this.children[0] ?? null }
  get lastElementChild(): El | null { return this.children[this.children.length - 1] ?? null }
  private beside(step: number, of: Child[]): any { const i = of.indexOf(this); return i < 0 ? null : of[i + step] ?? null }
  get nextSibling(): Child | null { return this.parentNode ? this.beside(1, this.parentNode.childNodes) : null }
  get nextElementSibling(): El | null { return this.parentNode ? this.beside(1, this.parentNode.children) : null }
  get previousElementSibling(): El | null { return this.parentNode ? this.beside(-1, this.parentNode.children) : null }
  get offsetParent(): El | null { return this.parentNode }
  appendChild<T extends Child>(c: T): T { return this.insertBefore(c, null) }
  insertBefore<T extends Child>(c: T, before: Child | null): T {
    if (c.parentNode) c.parentNode.removeChild(c)
    const at = before ? this.childNodes.indexOf(before) : this.childNodes.length
    if (at < 0) throw new Error('insertBefore: that is no child of this')
    this.childNodes.splice(at, 0, c)
    c.parentNode = this
    return c
  }
  removeChild<T extends Child>(c: T): T {
    const at = this.childNodes.indexOf(c)
    if (at < 0) throw new Error('removeChild: that is no child of this')
    this.childNodes.splice(at, 1)
    c.parentNode = null
    return c
  }
  remove(): void { this.parentNode?.removeChild(this) }
  insertAdjacentElement(where: string, el: El): void {
    if (where !== 'afterend') throw new Error(`insertAdjacentElement: ${where} is not known here`)
    this.parentNode!.insertBefore(el, this.nextSibling)
  }
  cloneNode(): El { const c = parse(this.outerHTML, this.doc)[0] as El; return c }
  contains(e: unknown): boolean { return e === this || this.children.some(c => c.contains(e)) }
  get textContent(): string { return this.childNodes.map(c => c.textContent).join('') }
  set textContent(v: string) { this.clear(); if (v !== '') this.appendChild(new TextNode(String(v))) }
  get innerHTML(): string { return this.childNodes.map(c => (c instanceof El ? c.outerHTML : escape(c.textContent))).join('') }
  set innerHTML(v: string) { this.clear(); for (const c of parse(String(v), this.doc)) this.appendChild(c) }
  get outerHTML(): string {
    const tag = this.tagName.toLowerCase()
    const open = `<${tag}${Object.entries(this.attrs).map(([k, v]) => ` ${k}="${escape(v)}"`).join('')}>`
    return VOID.has(tag) ? open : `${open}${this.innerHTML}</${tag}>`
  }
  private clear(): void { for (const c of this.childNodes) c.parentNode = null; this.childNodes = [] }

  // ── finding ──
  all(): El[] { return this.children.flatMap(c => [c, ...c.all()]) }
  matches(sel: string): boolean { return sel.split(',').some(s => matches(this, s.trim())) }
  closest(sel: string): El | null { return this.matches(sel) ? this : this.parentNode?.closest(sel) ?? null }
  querySelectorAll(sel: string): El[] { return this.all().filter(e => e.matches(sel)) }
  querySelector(sel: string): El | null { return this.querySelectorAll(sel)[0] ?? null }

  // ── what a person does, and what is not here ──
  addEventListener(type: string, f: (e: any) => void): void { (this.listeners[type] ??= []).push(f) }
  removeEventListener(type: string, f: (e: any) => void): void { this.listeners[type] = (this.listeners[type] ?? []).filter(x => x !== f) }
  /** Fire `type` here: the property a script set, the markup's own `on...`, then the listeners. */
  fire(type: string, event: Record<string, unknown> = {}): void {
    const e = { type, target: this, preventDefault() {}, stopPropagation() {}, ...event }
    const own = (this as any)['on' + type]
    if (typeof own === 'function') own.call(this, e)
    else if (this.attrs['on' + type] !== undefined) this.doc.run(this.attrs['on' + type]!, this, e)
    for (const f of this.listeners[type] ?? []) f(e)
  }
  click(): void { if (!this.disabled) this.fire('click') }
  focus(): void { this.focused++; this.doc.activeElement = this }
  blur(): void {}
  setSelectionRange(): void {}
  scrollIntoView(): void {}
  getContext(): null { return null }
  getClientRects(): unknown[] { return this.shown() ? [{}] : [] }
  getBoundingClientRect() { return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 } }
  /** Not hidden, and in nothing that is. */
  shown(): boolean { return !this.hidden && (this.parentNode === null || this.parentNode.shown()) }
}

/** The document: the page's markup as a tree, and `run` for the code in an `on...` attribute. */
export class Doc extends El {
  activeElement: El | null = null
  visibilityState = 'visible'
  documentElement: El
  body: El
  run: (code: string, self: El, event: unknown) => void = () => { throw new Error('the page is not running yet') }
  constructor(markup: string) {
    super('#document', null as unknown as Doc)
    ;(this as any).doc = this
    this.documentElement = this.appendChild(new El('html', this))
    this.body = this.documentElement.appendChild(new El('body', this))
    this.body.innerHTML = markup
  }
  createElement(tag: string): El { return new El(tag, this) }
  createElementNS(_ns: string, tag: string): El { return new El(tag, this) }
  createTextNode(t: string): TextNode { return new TextNode(t) }
  getElementById(id: string): El | null { return this.all().find(e => e.id === id) ?? null }
  override shown(): boolean { return true }
}

function parse(html: string, doc: Doc): Child[] {
  const top = new El('top', doc)
  let at = top
  const text = (t: string): void => { if (t) at.appendChild(new TextNode(unescape(t))) }
  let from = 0
  for (const m of html.matchAll(/<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g)) {
    text(html.slice(from, m.index))
    from = m.index! + m[0].length
    if (m[2] === undefined) continue
    const tag = m[2].toLowerCase()
    if (m[1]) {
      let up: El | null = at
      while (up && up !== top && up.tagName !== tag.toUpperCase()) up = up.parentNode
      if (up && up !== top) at = up.parentNode!
      continue
    }
    const el = new El(tag, doc)
    for (const a of m[3]!.matchAll(/([^\s=/"']+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) el.attrs[a[1]!] = unescape(a[2] ?? a[3] ?? a[4] ?? '')
    if (el.attrs.style !== undefined) for (const d of el.attrs.style.split(';')) { const [k, v] = d.split(/:(.*)/s); if (v) el.style[k!.trim()] = v.trim() }
    at.appendChild(el)
    if (!VOID.has(tag) && !m[3]!.trimEnd().endsWith('/')) at = el
  }
  text(html.slice(from))
  const out = [...top.childNodes]
  for (const c of out) c.parentNode = null
  return out
}

/** One compound selector (`button.nav[data-screen="x"]:not(.active):last-child`). */
function matchesOne(e: El, sel: string): boolean {
  let rest = sel
  while (rest) {
    const m = /^(?:\*|([a-zA-Z][\w-]*)|\.([\w-]+)|#([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'))?\]|:not\(([^()]+)\)|:(last-child))/.exec(rest)
    if (!m) throw new Error(`a selector this document does not know: ${sel}`)
    if (m[1] && e.tagName !== m[1].toUpperCase()) return false
    if (m[2] && !e.classList.contains(m[2])) return false
    if (m[3] && e.id !== m[3]) return false
    if (m[4]) { const v = e.getAttribute(m[4]); if (v === null || ((m[5] ?? m[6]) !== undefined && v !== (m[5] ?? m[6]))) return false }
    if (m[7] && matchesOne(e, m[7])) return false
    if (m[8] && e.parentNode?.lastElementChild !== e) return false
    rest = rest.slice(m[0].length)
  }
  return true
}
/** A selector with its ancestors: `#a .b > c`. */
function matches(e: El, sel: string): boolean {
  const parts = sel.match(/>|(?:\[[^\]]*\]|[^\s>[\]])+/g) ?? []
  const last = parts.pop()!
  if (!matchesOne(e, last)) return false
  if (parts.length === 0) return true
  const child = parts[parts.length - 1] === '>'
  if (child) parts.pop()
  const above = parts.join(' ')
  for (let up = e.parentNode; up; up = up.parentNode) { if (matches(up, above)) return true; if (child) return false }
  return false
}

/**
 * A browser's history and address, as `frame.test.ts` has it: `back()` lands later, and the events are fired then. An
 * address that is set fires `popstate` too, at once and with no state, and `hashchange` later (measured in Edge, 2026-12-30).
 */
function browser(hash: string, fire: (type: string, state?: unknown) => void) {
  const entries = [hash]
  const states: unknown[] = [null]
  let at = 0
  const arrive = (): void => { later.push(() => fire('hashchange')); fire('popstate', null) }
  const later: (() => void)[] = []
  const location = {
    protocol: 'http:', host: 'localhost', hostname: 'localhost', port: '', pathname: '/', search: '', origin: 'http://localhost',
    get hash() { return entries[at]! },
    set hash(h: string) { if (h === entries[at]) return; entries.splice(++at, entries.length, h); states.splice(at, states.length, null); arrive() },
    replace(h: string) { if (h === entries[at]) return; entries[at] = h; states[at] = null; arrive() },
  }
  // Where it goes is settled when it is asked, not when it lands (Edge).
  const go = (by: number) => { const to = at + by; return () => { if (!(to in entries)) return; const from = entries[at]!; at = to; fire('popstate', states[at]); if (from !== entries[at]) fire('hashchange') } }
  const history = {
    pushState: (s: unknown, _t: string, h?: string) => { entries.splice(at + 1, entries.length, h ?? entries[at]!); states.splice(++at, states.length, s) },
    replaceState: (s: unknown, _t: string, h?: string) => { states[at] = s; if (h !== undefined) entries[at] = h.slice(h.indexOf('#') < 0 ? h.length : h.indexOf('#')) },
    back: () => { later.push(go(-1)) },
    forward: () => { later.push(go(1)) },
  }
  return { location, history, entries, settle: () => { while (later.length) later.shift()!() } }
}

export type Answer = (path: string, init?: { method?: string; body?: unknown }) => unknown

export type RunningPage = {
  doc: Doc
  /** An element that must be there. */
  el: (id: string) => El
  /** Run code in the page's own scope and get what it says. */
  eval: (code: string) => any
  /** Every frame the page sent. */
  sent: any[]
  /** Every route it asked. */
  asked: string[]
  /** Every question it put (`confirm`); `answer.ok` is what is said. */
  confirms: string[]
  answer: { ok: boolean }
  /** Hand the page frames of the engine. */
  frames: (...events: Record<string, unknown>[]) => void
  /** The socket opens, and the engine says where its numbered stream is (`replay.state`), after `missed`. */
  connect: (opts?: { project?: { slug: string; chat: string | null; title: string | null } | null; missed?: Record<string, unknown>[]; resumed?: boolean }) => Promise<void>
  /** The socket closes. */
  drop: () => void
  /** Let promises, and the browser's own later work, run. */
  settle: () => Promise<void>
  /** Let `ms` go by: timers fire in their order, and what they started settles. */
  pass: (ms: number) => Promise<void>
  browser: ReturnType<typeof browser>
  /** Press what the element is. */
  press: (e: El | string) => Promise<void>
  /** Type `text` in the message box, as a person does. */
  type: (text: string) => void
  /** The conversation's own children, in words. */
  log: () => string[]
}

export type PageOptions = {
  hash?: string
  remote?: boolean
  wide?: boolean
  /** 1200 px and more: the chat's right-hand bar stands open. */
  bar?: boolean
  reduceMotion?: boolean
  touch?: boolean
  /** A browser from before `MediaQueryList.addEventListener` and `ResizeObserver`. */
  old?: boolean
  /** What a route answers; undefined falls back to an empty engine. */
  answers?: Answer
  /** Other markup than the page's (none: the page's). */
  html?: string
}

/** /api/session of an engine at rest with nothing open. */
export const AT_REST = { model: 'sample', contextLength: 65536, tier: 'advanced', projectPath: 'C:/code/sample', processing: false, toolCalls: 0, turns: 0, contextUsed: null, project: null, pending: [], modelSilence: null, activity: [] }

export function runPage(opts: PageOptions = {}): RunningPage {
  const html = opts.html ?? dashboardPage()
  const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi)].map(m => m[1]).join('\n')
  const doc = new Doc(/<body\b[^>]*>([\s\S]*?)<script\b/i.exec(html)![1]!)
  const heard: Record<string, ((e: any) => void)[]> = {}
  const b = browser(opts.hash ?? '', (type, state) => { for (const f of heard[type] ?? []) f({ type, state }) })

  // ── time ──
  let now = 1_800_000_000_000
  let ids = 0
  const timers = new Map<number, { at: number; every: number | null; f: () => void }>()
  const later = (f: () => void, ms = 0): number => { timers.set(++ids, { at: now + ms, every: null, f }); return ids }
  const every = (f: () => void, ms: number): number => { timers.set(++ids, { at: now + ms, every: ms, f }); return ids }
  const stop = (id: number): void => { timers.delete(id) }
  class PageDate extends Date {
    constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(now) }
    static override now(): number { return now }
  }

  const sent: any[] = [], asked: string[] = [], confirms: string[] = []
  const answer = { ok: true }
  let sock: any = null
  class Socket {
    readyState = 0
    onopen: any = null; onclose: any = null; onmessage: any = null; onerror: any = null
    constructor(readonly url: string) { sock = this }
    send(s: string): void { if (this.readyState !== 1) throw new Error('sent on a socket that is not open'); sent.push(JSON.parse(s)) }
    close(): void { this.readyState = 3 }
  }
  const fetchPage = (path: string, init?: { method?: string; body?: unknown }): Promise<any> => {
    asked.push(path)
    let body: unknown
    try { body = opts.answers?.(path, init) } catch (e) { return Promise.reject(e) }
    if (body === undefined) body = path === '/api/session' ? AT_REST : null
    const reply = (v: unknown) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: () => Promise.resolve(v), text: () => Promise.resolve(v === null ? '' : JSON.stringify(v)) })
    return Promise.resolve(body).then(reply)
  }
  const matchMedia = (q: string) => ({
    matches: q.includes('min-width: 900px') ? opts.wide === true : q.includes('min-width: 1200px') ? opts.bar === true : q.includes('reduced-motion') ? opts.reduceMotion === true : q.includes('pointer: coarse') ? opts.touch === true : false,
    ...(opts.old ? { addListener() {} } : { addEventListener() {} }),
  })
  const window: any = {
    __CYNCO_TOKEN: 't', __CYNCO_REMOTE: opts.remote === true, __CYNCO_WAKE_URL: null, devicePixelRatio: 1, innerWidth: opts.wide ? 1280 : 384, innerHeight: 749,
    addEventListener: (t: string, f: (e: any) => void) => { (heard[t] ??= []).push(f) },
    matchMedia, scrollTo() {},
    confirm: (t: string) => { confirms.push(t); return answer.ok }, prompt: () => null,
  }
  const quiet = { log() {}, warn() {}, error(...a: unknown[]) { throw new Error('the page logged an error: ' + a.join(' ')) } }
  const env: Record<string, unknown> = {
    window, document: doc, location: b.location, history: b.history, navigator: {}, fetch: fetchPage, WebSocket: Socket, matchMedia,
    setTimeout: later, setInterval: every, clearTimeout: stop, clearInterval: stop, requestAnimationFrame: (f: () => void) => later(f, 16), cancelAnimationFrame: stop,
    Date: PageDate, console: quiet, confirm: window.confirm, prompt: window.prompt, ResizeObserver: opts.old ? undefined : class { observe() {} disconnect() {} },
  }
  const names = Object.keys(env)
  const inPage = new Function(...names, `${script}\n;return function (__code, __self, event) { return (function () { return eval(__code); }).call(__self); };`)(...names.map(n => env[n])) as (code: string, self?: El, event?: unknown) => any
  // `return` in an `on...` attribute has no place in an eval; the page has none.
  doc.run = (code, self, event) => { inPage(code, self, event) }

  const settle = async (): Promise<void> => { for (let i = 0; i < 12; i++) { await new Promise(r => setImmediate(r)); b.settle() } }
  const pass = async (ms: number): Promise<void> => {
    const until = now + ms
    for (;;) {
      let next: number | null = null
      for (const [id, t] of timers) if (t.at <= until && (next === null || t.at < timers.get(next)!.at)) next = id
      if (next === null) break
      const t = timers.get(next)!
      now = Math.max(now, t.at)
      if (t.every === null) timers.delete(next); else t.at = now + t.every
      t.f()
      if (t.every !== null) await new Promise(r => setImmediate(r))
    }
    now = until
    await settle()
  }
  const frames = (...events: Record<string, unknown>[]): void => {
    for (const e of events) {
      const hidden = sock.onmessage
      if (!hidden) throw new Error('the page has no socket')
      // The page swallows what a frame throws ("ignore malformed messages"); a test must not.
      inPage(`(${(function check(json: string) { try { JSON.parse(json) } catch { throw new Error('not JSON') } }).toString()})(${JSON.stringify(JSON.stringify(e))})`)
      const before = inPage('handleEvent')
      let thrown: unknown = null
      ;(window as any).__tap = (event: unknown) => { try { before(event) } catch (err) { thrown = err; throw err } }
      inPage('handleEvent = window.__tap')
      try { sock.onmessage({ data: JSON.stringify(e) }) } finally { ;(window as any).__before = before; inPage('handleEvent = window.__before') }
      if (thrown) throw thrown
    }
  }
  let epoch = 0
  const connect: RunningPage['connect'] = async (o = {}) => {
    if (!sock || sock.readyState === 3) await pass(31_000)
    sock.readyState = 1
    sock.onopen()
    const resumed = o.resumed === true
    if (!resumed) epoch++
    for (const m of o.missed ?? []) frames(m)
    frames({ type: 'replay.state', reason: 'connect', epoch: `e-${epoch}`, seq: 0, off: 0, replayed: o.missed?.length ?? 0, resumed, gap: false })
    if (o.project) frames({ type: 'project.opened', ...o.project })
    await settle()
  }
  const el = (id: string): El => { const e = doc.getElementById(id); if (!e) throw new Error(`the page has no #${id}`); return e }
  return {
    doc, el, sent, asked, confirms, answer, frames, connect, settle, pass, browser: b,
    eval: code => inPage(code),
    drop: () => { sock.readyState = 3; sock.onclose?.() },
    press: async e => { (typeof e === 'string' ? el(e) : e).click(); await settle() },
    type: text => { const i = el('chatInput'); i.value = text; i.fire('input') },
    log: () => el('chatMessages').children.map(c => c.textContent),
  }
}
