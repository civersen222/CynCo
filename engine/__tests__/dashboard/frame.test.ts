// The frame every screen of the dashboard sits in: the menu, the top bar, what
// opens over a screen, and a screen's address. The page's functions are lifted
// by text and run against stand-ins; the history stand-in keeps entries as a
// browser does, and answers `back()` later, as a browser does.
import { describe, expect, it } from 'bun:test'
import { dashboardPage } from '../helpers/dashboardPage.js'
import { runPage } from '../helpers/runningPage.js'

const html = dashboardPage()
const js = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi)].map(m => m[1]).join('\n')

function fnSource(name: string): string {
  const start = js.indexOf(`function ${name}(`)
  expect(start, `function ${name} not found`).toBeGreaterThan(-1)
  const close = /\r?\n\}\r?\n/.exec(js.slice(start))
  expect(close).not.toBeNull()
  return js.slice(start, start + close!.index + close![0].length)
}
/** The whole of the frame's part, by its first and last line. */
function framePart(): string {
  const from = js.indexOf('// ── The frame every screen sits in')
  expect(from, 'the frame has its heading').toBeGreaterThan(-1)
  const to = js.indexOf('// ── End of the frame', from)
  expect(to, 'the frame has its end').toBeGreaterThan(from)
  return js.slice(from, to)
}

/** As much of an element as the frame uses. */
class El {
  attrs: Record<string, string> = {}
  classes = new Set<string>()
  hidden = false
  disabled = false
  focused = 0
  style: Record<string, string> = {}
  inside: El[] = []
  constructor(readonly id: string, public textContent = '', attrs: Record<string, string> = {}) { this.attrs = attrs }
  classList = {
    add: (c: string) => { this.classes.add(c) },
    remove: (c: string) => { this.classes.delete(c) },
    contains: (c: string) => this.classes.has(c),
    toggle: (c: string, on?: boolean) => { const want = on ?? !this.classes.has(c); if (want) this.classes.add(c); else this.classes.delete(c); return want },
  }
  getAttribute(n: string): string | null { return this.attrs[n] ?? null }
  setAttribute(n: string, v: string): void { this.attrs[n] = v }
  removeAttribute(n: string): void { delete this.attrs[n] }
  contains(e: unknown): boolean { return e === this || this.inside.some(i => i.contains(e)) }
  querySelectorAll(): El[] { return this.inside }
  querySelector(): El | null { return this.inside[0] ?? null }
  getClientRects(): unknown[] { return [{}] }
  getBoundingClientRect() { return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 } }
  focus(): void { this.focused++ }
}

/**
 * A browser's history and address: entries with their states, a sync hash write, a `back()` that lands later, and the two
 * events. An address that is set fires `popstate` at once, with no state, and `hashchange` later: so does Edge (measured
 * 2026-12-30), where this stand-in used to fire `hashchange` alone and hid that such an address was undone.
 */
function browser(hash = '') {
  const entries = [hash]
  const states: unknown[] = [null]
  let at = 0
  const heard: Record<string, ((e: { state: unknown }) => void)[]> = { popstate: [], hashchange: [] }
  const later: (() => void)[] = []
  const fire = (n: string) => heard[n]!.forEach(f => f({ state: states[at] }))
  const land = (from: string) => { fire('popstate'); if (from !== entries[at]) fire('hashchange') }
  const arrive = () => { later.push(() => fire('hashchange')); fire('popstate') }
  const location = {
    get hash() { return entries[at]! },
    set hash(h: string) { if (h === entries[at]) return; entries.splice(++at, entries.length, h); states.splice(at, states.length, null); arrive() },
    replace(h: string) { if (h === entries[at]) return; entries[at] = h; states[at] = null; arrive() },
  }
  // Where it goes is settled when it is asked, not when it lands: an address that is set meanwhile does not move it (Edge).
  const back = () => { const to = at - 1; later.push(() => { if (to < 0) return; const from = entries[at]!; at = to; land(from) }) }
  const history = {
    pushState: (s: unknown) => { const h = entries[at]!; entries.splice(++at, entries.length, h); states.splice(at, states.length, s) },
    replaceState: (s: unknown, _t: string, h?: string) => { states[at] = s; if (h !== undefined) entries[at] = h },
    back,
  }
  return { location, history, heard, entries, get at() { return at }, back, settle: () => { while (later.length) later.shift()!() } }
}

const NAMES = ['chat', 'projects', 'notices', 'away', 'missions', 'windows', 'governance', 'brain', 'history', 'learning', 'config']

/** The frame running in a page: every row and screen, `switchTab` itself, and a count of what it started. */
function page(opts: { hash?: string; remote?: boolean; wide?: boolean } = {}) {
  const b = browser(opts.hash ?? '')
  const els: Record<string, El> = {}
  for (const id of ['app', 'side', 'main', 'menuBtn', 'screenTitle', 'chatNameBtn', 'needsYou', 'topAction', 'aboutSheet', 'aboutText', 'otherSheet', 'tab-projects']) els[id] = new El(id)
  els.aboutSheet!.hidden = els.otherSheet!.hidden = true
  const rows = NAMES.map(n => new El('row-' + n, n, { 'data-screen': n }))
  const screens = NAMES.map(n => new El('tab-' + n, '', { 'data-screen': n }))
  els.side!.inside = rows
  const started: string[] = []
  const cards: El[] = []
  const asked: string[] = []
  const answer = { ok: true, running: false }
  const document = {
    activeElement: els.menuBtn,
    body: new El('body'),
    getElementById: (id: string) => els[id] ?? null,
    querySelectorAll: (s: string) => (s === '.nav' ? rows : s === '.tab-content' ? screens : s.startsWith('.chat-approval') ? cards : []),
    querySelector: (s: string) => (s.startsWith('.chat-approval') ? cards[0] ?? null : null),
  }
  const window = {
    __CYNCO_REMOTE: opts.remote === true,
    innerWidth: opts.wide ? 1280 : 384, innerHeight: 749,
    matchMedia: () => ({ matches: opts.wide === true }),
    confirm: (t: string) => { asked.push(t); return answer.ok },
  }
  const stubs: Record<string, unknown> = {
    document, window, location: b.location, history: b.history, projectsState: { routing: false },
    chatTurnRunning: () => answer.running,
    projectsRoute: () => started.push('projectsRoute'),
  }
  for (const f of ['drawSparkline', 'loadAway', 'loadNotices', 'loadLearning', 'startMissionsPoll', 'stopMissionsPoll', 'startWindowsPoll', 'stopWindowsPoll', 'startPairingCodePoll', 'stopPairingCodePoll', 'loadModels']) stubs[f] = () => started.push(f)
  const names = Object.keys(stubs)
  const out = ['switchTab', 'openSheet', 'closeOverlays', 'toggleMenu', 'goAddress', 'onFrameBack', 'addressRoute', 'openAtAddress', 'screenShown', 'needsYou', 'refreshNeedsYou', 'showOpenCard', 'confirmLeaveTurn', 'frameState']
  const run = new Function(...names, `${fnSource('parseProjectsHash')}\n${fnSource('remoteTabSet')}\n${fnSource('switchTab')}\n${framePart()}\nreturn { ${out.join(', ')} };`)
  const f = run(...names.map(n => stubs[n])) as Record<string, any>
  b.heard.popstate!.push(f.onFrameBack)
  b.heard.hashchange!.push(f.addressRoute)
  const active = (list: El[]) => list.filter(e => e.classes.has('active')).map(e => e.attrs['data-screen'])
  return { f, b, els, rows, screens, started, cards, asked, answer, shown: () => active(screens), marked: () => active(rows) }
}

describe('a screen is found by its name', () => {
  it('switchTab marks the row and the screen with that data-screen, whatever their text says', () => {
    const p = page()
    p.rows.find(r => r.attrs['data-screen'] === 'windows')!.textContent = 'notices'
    p.rows.find(r => r.attrs['data-screen'] === 'notices')!.textContent = 'What CynCo has to tell you 3'
    p.f.switchTab('notices')
    expect(p.marked()).toEqual(['notices'])
    expect(p.shown()).toEqual(['notices'])
    expect(p.rows.find(r => r.attrs['data-screen'] === 'notices')!.attrs['aria-current']).toBe('page')
    p.f.switchTab('config')
    expect(p.marked()).toEqual(['config'])
    expect(p.rows.find(r => r.attrs['data-screen'] === 'notices')!.attrs['aria-current']).toBeUndefined()
    expect(p.els.screenTitle!.textContent).toBe('Config')
  })

  it('nothing in the page finds a screen by its visible text', () => {
    for (const f of ['switchTab', 'applyRemoteLayout']) expect(fnSource(f)).not.toContain('textContent')
  })

  it('each screen still starts what it needs, and stops what the one before it polled', () => {
    const p = page()
    const by = (n: string) => { p.started.length = 0; p.f.switchTab(n); p.b.settle(); return [...p.started] }
    const stops = ['stopMissionsPoll', 'stopWindowsPoll', 'stopPairingCodePoll']
    expect(by('notices')).toEqual(['loadNotices', ...stops])
    expect(by('away')).toEqual(['loadAway', ...stops])
    expect(by('learning')).toEqual(['loadLearning', ...stops])
    expect(by('brain')).toEqual(['drawSparkline', ...stops])
    expect(by('missions')).toEqual(['startMissionsPoll', 'stopWindowsPoll', 'stopPairingCodePoll'])
    expect(by('windows')).toEqual(['stopMissionsPoll', 'startWindowsPoll', 'stopPairingCodePoll'])
    expect(by('config')).toEqual(['stopMissionsPoll', 'stopWindowsPoll', 'startPairingCodePoll', 'loadModels'])
    expect(by('chat')).toEqual(stops)
  })

  const tag = (attr: string, name: string): string[] => [...html.matchAll(/<(?:button|div)\b[^>]*>/g)].map(m => m[0]).filter(t => t.includes(attr) && t.includes(`data-screen="${name}"`))
  it('every screen a page may show has one row and one screen, and the table of screens says the same', () => {
    const remoteTabSet = new Function(`${fnSource('remoteTabSet')}; return remoteTabSet;`)() as (r: boolean) => string[]
    const SCREENS = new Function(`${framePart()}; return SCREENS;`)() as { name: string; title: string; who: string; about: boolean }[]
    for (const name of new Set([...remoteTabSet(false), ...remoteTabSet(true)])) {
      expect(tag('class="nav', name), `one row for ${name}`).toHaveLength(1)
      expect(tag('class="tab-content', name), `one screen for ${name}`).toHaveLength(1)
      expect(tag('class="tab-content', name)[0]).toContain(`id="tab-${name}"`)
      expect(tag('class="nav', name)[0]).toContain(`onclick="switchTab('${name}')"`)
    }
    const seen = (who: string) => SCREENS.filter(s => s.who === 'both' || s.who === who).map(s => s.name).sort()
    expect(seen('phone')).toEqual([...remoteTabSet(true)].sort())
    expect(seen('desk')).toEqual([...remoteTabSet(false)].sort())
    for (const s of SCREENS) {
      expect(html.includes(`data-about="${s.name}"`), `${s.name}: about`).toBe(s.about)
      // A row of one kind of page only carries that page's class.
      const cls = /class="([^"]*)"/.exec(tag('class="nav', s.name)[0]!)![1]!.split(' ')
      expect([cls.includes('desk-only'), cls.includes('phone-only')]).toEqual([s.who === 'desk', s.who === 'phone'])
    }
  })
})

describe('screenForAddress', () => {
  const screenForAddress = new Function(`${framePart()}; return screenForAddress;`)() as (h: string) => string | null
  it('names the screen of every address', () => {
    for (const n of NAMES) expect(screenForAddress('#' + n)).toBe(n)
  })
  it('a project is Projects, a chat of a project is the chat', () => {
    expect(screenForAddress('#projects/x')).toBe('projects')
    expect(screenForAddress('#projects/x/chat/y')).toBe('chat')
    expect(screenForAddress('#projects/x/chat')).toBe('chat')
  })
  it('a bare address and an unknown one name none', () => {
    for (const h of ['', '#', '#nothing', '#projectsx', '#tab-chat', '#constructor', '#Chat']) expect(screenForAddress(h)).toBeNull()
  })
})

describe('a page served off this PC', () => {
  it('applyRemoteLayout hides exactly the rows outside remoteTabSet(true), by name', () => {
    const rows = NAMES.map(n => new El('row-' + n, 'some words', { 'data-screen': n }))
    const body = new El('body')
    // A row of no screen (Coding chat, which leaves a project) is shown and hidden by who knows of the project.
    const other = new El('codingChatRow', 'Coding chat')
    rows.push(other)
    const run = new Function('window', 'document', 'location', 'switchTab', 'remoteState', 'moveMissionHistoryForRemote',
      ['remoteTabSet', 'applyRemoteLayout'].map(fnSource).join('\n') + '\nreturn applyRemoteLayout;')
    const doc = { body, querySelectorAll: (s: string) => (s === '.nav' ? rows : []) }
    run({ __CYNCO_REMOTE: true }, doc, { hash: '#projects' }, () => {}, { routed: true }, () => {})()
    expect(other.hidden).toBe(false)
    expect(rows.filter(r => r !== other && !r.hidden).map(r => r.attrs['data-screen']).sort()).toEqual(['away', 'chat', 'missions', 'notices', 'projects', 'windows'])
    expect(body.classes.has('remote')).toBe(true)
  })
  it('an address of a screen it does not have shows nothing new; the desk has no Away', () => {
    const phone = page({ remote: true, hash: '#projects' })
    phone.f.switchTab('notices'); phone.b.settle()
    phone.b.location.hash = '#config'; phone.b.settle()
    expect(phone.shown()).toEqual(['notices'])
    const desk = page()
    desk.b.location.hash = '#away'; desk.b.settle()
    expect(desk.shown()).toEqual([])
    desk.b.location.hash = '#windows'; desk.b.settle()
    expect(desk.shown()).toEqual(['windows'])
  })
})

describe('every screen has an address, and Back returns to the screen before', () => {
  it('goes back through the screens that were open, to the chat a bare address shows', () => {
    const p = page()
    p.f.switchTab('notices'); p.b.settle()
    p.f.switchTab('windows'); p.b.settle()
    expect(p.b.entries).toEqual(['', '#notices', '#windows'])
    p.b.back(); p.b.settle()
    expect(p.shown()).toEqual(['notices'])
    p.b.back(); p.b.settle()
    expect(p.shown()).toEqual(['chat'])
    expect(p.b.entries).toHaveLength(3) // going back added nothing
  })
  it('the chat at a chat\'s address keeps that address; from another screen it gets its own', () => {
    const p = page({ hash: '#projects/x/chat/y.jsonl' })
    p.f.switchTab('chat'); p.b.settle()
    expect(p.b.entries).toEqual(['#projects/x/chat/y.jsonl'])
    p.f.switchTab('missions'); p.f.switchTab('chat'); p.b.settle()
    expect(p.b.location.hash).toBe('#chat')
  })
  it('the Projects row keeps the ways of its router: home, the project of an open chat, or the same address again', () => {
    const p = page()
    p.f.switchTab('projects'); p.b.settle()
    expect(p.b.location.hash).toBe('#projects')
    const q = page({ hash: '#projects/x/chat/y' })
    q.f.switchTab('projects'); q.b.settle()
    expect(q.b.location.hash).toBe('#projects/x')
    const r = page({ hash: '#projects/x' })
    r.f.switchTab('projects')
    expect(r.started).toContain('projectsRoute')
    expect(r.b.entries).toEqual(['#projects/x'])
  })
  it('a reload at the desk stays on the screen; a phone\'s first screen is left to applyRemoteLayout', () => {
    const p = page({ hash: '#windows' })
    p.f.openAtAddress()
    expect(p.shown()).toEqual(['windows'])
    const chat = page({ hash: '#projects/x/chat/y' })
    chat.f.openAtAddress()
    expect(chat.shown()).toEqual([]) // the Projects router opens that one
    const phone = page({ hash: '#windows', remote: true })
    phone.f.openAtAddress()
    expect(phone.shown()).toEqual([])
    const missions = page({ hash: '#missions', remote: true })
    missions.f.openAtAddress()
    expect(missions.shown()).toEqual(['missions'])
  })
  it('a chat the engine names does not rewrite the address of another screen', () => {
    for (const f of ['onProjectOpened', 'onProjectIngest']) {
      const rewrites = fnSource(f).split(/\r?\n/).filter(l => l.includes("+ '/chat/' + encodeURIComponent("))
      expect(rewrites.length, f).toBeGreaterThan(0)
      for (const line of rewrites) expect(line).toContain("screenShown() === 'chat'")
    }
  })
})

describe('what opens over a screen', () => {
  const backCloses = new Function(`${framePart()}; return backCloses;`)() as (s: object) => string | null
  it('Back closes a sheet first, then the drawer, then goes back', () => {
    expect(backCloses({ sheet: 'aboutSheet', drawer: false })).toBe('sheet')
    expect(backCloses({ sheet: null, drawer: true })).toBe('drawer')
    expect(backCloses({ sheet: null, drawer: false })).toBeNull()
  })
  it('an enlarged picture is closed by Back before a sheet or the drawer', () => {
    expect(backCloses({ picture: true, sheet: 'aboutSheet', drawer: true })).toBe('picture')
    expect(backCloses({ picture: true, sheet: null, drawer: false })).toBe('picture')
  })
  it('opening a picture makes the entry Back takes; closing it by its own button takes that entry back', () => {
    // On a phone Back with a picture enlarged used to leave the chat: nothing stood in the history for it.
    const calls: string[] = []
    const f = new Function('location', 'calls', `${framePart()};
      pushOverlay = function() { calls.push('push'); };
      goAddress = function(h) { calls.push('go ' + h); };
      return { open: function() { framePicture(true); }, close: function() { framePicture(false); }, state: frameState };`)({ hash: '#chat' }, calls) as
      { open: () => void; close: () => void; state: { picture: boolean; sheet: string | null } }
    f.close()
    expect(calls, 'none is open: nothing to take back').toEqual([])
    f.open()
    expect(f.state.picture).toBe(true)
    expect(calls).toEqual(['push'])
    f.close()
    expect(f.state.picture).toBe(false)
    expect(calls).toEqual(['push', 'go #chat'])
    f.open()
    f.state.sheet = 'chatSheet'
    f.close()
    expect(calls, 'a sheet is still open: its entry stays').toEqual(['push', 'go #chat', 'push'])
  })
  it('the picture enlarger tells the frame when it opens and closes, and Back closes it', () => {
    expect(fnSource('genuiOpenLightbox')).toContain('framePicture(true)')
    expect(fnSource('genuiCloseLightbox')).toContain('framePicture(false)')
    expect(fnSource('onFrameBack')).toContain('genuiCloseLightbox()')
    expect(fnSource('closeOverlays')).toContain('genuiCloseLightbox()')
  })
  it('the menu button opens the drawer on a narrow window; Back closes it and the screen stays', () => {
    const p = page({ hash: '#notices' })
    p.f.switchTab('notices')
    p.f.toggleMenu()
    expect(p.els.app!.classes.has('drawer')).toBe(true)
    expect(p.els.menuBtn!.attrs['aria-expanded']).toBe('true')
    p.b.back(); p.b.settle()
    expect(p.els.app!.classes.has('drawer')).toBe(false)
    expect(p.shown()).toEqual(['notices'])
    expect(p.b.at).toBe(0)
    expect(p.els.menuBtn!.focused).toBe(1)
  })
  it('on a wide window it hides and shows the list, and Back has nothing to close', () => {
    const p = page({ wide: true })
    p.f.toggleMenu()
    expect(p.els.app!.classes.has('closed')).toBe(true)
    expect(p.els.menuBtn!.attrs['aria-expanded']).toBe('false')
    p.f.toggleMenu()
    expect(p.els.app!.classes.has('closed')).toBe(false)
    expect(p.b.entries).toHaveLength(1)
  })
  it('closed by a tap or Escape, it leaves no entry behind for Back to spend', () => {
    const p = page({ hash: '#notices' })
    p.f.switchTab('notices')
    p.f.openSheet('aboutSheet', p.els.topAction)
    expect(p.els.aboutSheet!.hidden).toBe(false)
    expect(p.b.at).toBe(1)
    p.f.closeOverlays(); p.b.settle()
    expect(p.els.aboutSheet!.hidden).toBe(true)
    expect(p.b.at).toBe(0)
    expect(p.shown()).toEqual(['notices'])
  })
  it('a screen picked in the drawer takes the drawer\'s place in the history', () => {
    const p = page({ hash: '#notices' })
    p.f.switchTab('notices')
    p.f.toggleMenu()
    p.f.switchTab('windows'); p.b.settle()
    expect(p.els.app!.classes.has('drawer')).toBe(false)
    expect(p.b.entries).toEqual(['#notices', '#windows'])
    p.b.back(); p.b.settle()
    expect(p.shown()).toEqual(['notices'])
  })
  it('a screen picked right after a close, before the browser has gone back, still gets its address', () => {
    const p = page({ hash: '#notices' })
    p.f.switchTab('notices')
    p.f.openSheet('aboutSheet', null)
    p.f.closeOverlays()
    p.f.switchTab('windows')
    p.b.settle()
    expect(p.b.entries).toEqual(['#notices', '#windows'])
    expect(p.shown()).toEqual(['windows'])
  })
  it('one sheet at a time, with one entry; the same call again closes it', () => {
    const p = page({ hash: '#notices' })
    p.f.toggleMenu()
    p.f.openSheet('aboutSheet', null)
    expect(p.els.app!.classes.has('drawer')).toBe(false)
    p.f.openSheet('otherSheet', null)
    expect([p.els.aboutSheet!.hidden, p.els.otherSheet!.hidden]).toEqual([true, false])
    expect(p.b.entries).toHaveLength(2)
    p.f.openSheet('otherSheet', null); p.b.settle()
    expect(p.els.otherSheet!.hidden).toBe(true)
    expect(p.b.at).toBe(0)
  })
  it('an address that arrives while a close is still being taken back is shown once the browser is back', () => {
    // Edge lands on the entry beneath after the new address (measured): left at that, the address would be undone.
    const p = page({ hash: '#notices' })
    p.f.switchTab('notices')
    p.f.openSheet('aboutSheet', null)
    p.f.closeOverlays()
    p.b.location.hash = '#windows'; p.b.settle()
    expect(p.b.location.hash).toBe('#windows')
    expect(p.shown()).toEqual(['windows'])
  })
  it('Back pressed over an older entry that is no address of its own still only closes what is open', () => {
    // Each overlay marks the entry beneath it anew: the mark of an earlier one is not taken for this one's.
    const p = page({ hash: '#notices' })
    p.f.switchTab('notices')
    p.f.toggleMenu(); p.b.back(); p.b.settle()
    p.f.switchTab('windows'); p.b.settle()
    p.f.toggleMenu(); p.b.back(); p.b.settle()
    expect(p.els.app!.classes.has('drawer')).toBe(false)
    expect(p.shown()).toEqual(['windows'])
    p.b.back(); p.b.settle()
    expect(p.shown()).toEqual(['notices'])
  })
  it('an address changed under an open drawer (a link in it) closes it and is not undone', () => {
    const p = page({ hash: '#notices' })
    p.f.switchTab('notices')
    p.f.toggleMenu()
    p.b.location.hash = '#windows'; p.b.settle()
    expect(p.els.app!.classes.has('drawer')).toBe(false)
    expect(p.b.location.hash).toBe('#windows')
    expect(p.shown()).toEqual(['windows'])
    // One to another project of the screen shown: no screen is switched, and the drawer closes all the same.
    p.f.switchTab('projects'); p.b.settle()
    p.f.toggleMenu()
    p.b.location.hash = '#projects/shelves'; p.b.settle()
    expect(p.els.app!.classes.has('drawer')).toBe(false)
    p.f.switchTab('notices'); p.b.settle()
    expect(p.b.location.hash).toBe('#notices')
  })
})

describe('the running page: a picture enlarged', () => {
  /** The chat with a picture enlarged, as a press on it does. */
  const enlarged = async (hash = '') => {
    const p = runPage({ hash })
    await p.connect()
    p.eval("genuiImages[genuiImageId('garden', 'k1')] = { url: 'blob:x' }; genuiOpenLightbox('garden', 'k1', 'Raised beds', '')")
    return p
  }
  it('the keyboard goes round inside it: Close, Download, Close', async () => {
    const p = await enlarged()
    const [download, close] = p.doc.querySelectorAll('.genui-lightbox-btn')
    expect([download!.textContent, close!.textContent]).toEqual(['Download', 'Close'])
    expect(p.doc.activeElement).toBe(close)
    let taken = 0
    const tab = (shiftKey = false) => { taken = 0; p.doc.fire('keydown', { key: 'Tab', shiftKey, preventDefault: () => { taken++ } }) }
    tab()
    expect(p.doc.activeElement, 'Tab from the last goes to the first').toBe(download)
    tab(true)
    expect(p.doc.activeElement, 'Shift+Tab from the first goes to the last').toBe(close)
    expect(taken).toBe(1)
    tab(true)
    expect(taken, 'between the two the browser moves by itself').toBe(0)
  })
  it('an address that arrives closes it and is shown', async () => {
    const p = await enlarged('#chat')
    p.browser.location.hash = '#notices'
    await p.settle()
    expect(p.doc.querySelectorAll('.genui-lightbox')).toHaveLength(0)
    expect(p.eval('screenShown()')).toBe('notices')
    expect(p.browser.location.hash).toBe('#notices')
  })
})

describe('the running page: an old browser', () => {
  it('starts with neither MediaQueryList.addEventListener nor ResizeObserver', async () => {
    const p = runPage({ old: true, hash: '#notices' })
    await p.connect()
    // The last statement of the page's last part has run.
    expect(p.eval('screenShown()')).toBe('notices')
    p.eval("switchTab('chat')")
    p.type('x')
    expect(p.el('chatSend').shown()).toBe(true)
  })
})

describe('needs you', () => {
  it('shows on another screen while a card waits, and not on the chat', () => {
    const p = page()
    p.f.switchTab('windows')
    p.f.refreshNeedsYou()
    expect(p.els.needsYou!.hidden).toBe(true)
    p.cards.push(new El('card'))
    p.f.refreshNeedsYou()
    expect(p.els.needsYou!.hidden).toBe(false)
    p.f.switchTab('chat')
    expect(p.els.needsYou!.hidden).toBe(true)
    p.f.switchTab('notices')
    expect(p.els.needsYou!.hidden).toBe(false)
    p.cards.length = 0
    p.f.refreshNeedsYou()
    expect(p.els.needsYou!.hidden).toBe(true)
  })
  it('pressed, it shows the chat at the card that waits', () => {
    const p = page()
    const card = Object.assign(new El('card'), { seen: 0, scrollIntoView() { this.seen++ } })
    p.cards.push(card)
    p.f.switchTab('windows')
    p.f.showOpenCard()
    expect(p.shown()).toEqual(['chat'])
    expect(card.seen).toBe(1)
    expect(html).toMatch(/<button id="needsYou" onclick="showOpenCard\(\)"/)
  })
  it('is asked again after every frame of the engine and when a reconnect draws the waiting cards', () => {
    expect(fnSource('render')).toContain('refreshNeedsYou()')
    expect(fnSource('replayPendingDecisions')).toContain('refreshNeedsYou()')
  })
})

describe('leaving a turn asks first', () => {
  const frameNeedsConfirm = new Function(`${framePart()}; return frameNeedsConfirm;`)() as (r: boolean, n: number) => boolean
  it('while a turn runs or a card waits, and only then', () => {
    expect([frameNeedsConfirm(false, 0), frameNeedsConfirm(true, 0), frameNeedsConfirm(false, 1), frameNeedsConfirm(true, 2)]).toEqual([false, true, true, true])
  })
  it('asks once, in one sentence that says what is ended, and gives back the answer', () => {
    const p = page()
    expect(p.f.confirmLeaveTurn('Opening another chat')).toBe(true)
    expect(p.asked).toEqual([])
    p.answer.running = true
    p.answer.ok = false
    expect(p.f.confirmLeaveTurn('Opening another chat')).toBe(false)
    expect(p.asked).toEqual(['Opening another chat ends the turn that is running. Go on?'])
    p.answer.ok = true
    p.cards.push(new El('card'))
    expect(p.f.confirmLeaveTurn('Leaving the project')).toBe(true)
    expect(p.asked[1]).toBe('Leaving the project ends the turn that is waiting for your answer. Go on?')
  })
})

describe('the visible area (an open keyboard)', () => {
  const visibleHeight = new Function(`${framePart()}; return visibleHeight;`)() as (layout: number, visible: number, scale: number) => number | null
  it('is the page\'s height only while something covers the bottom, and never while the reader has zoomed in', () => {
    expect(visibleHeight(749, 749, 1)).toBeNull()
    expect(visibleHeight(749, 700, 1)).toBeNull() // a browser's own bar, not a keyboard
    expect(visibleHeight(749, 420.4, 1)).toBe(420)
    expect(visibleHeight(749, 374, 2)).toBeNull()
  })
})

describe('the page', () => {
  const at = (piece: string): number => { const i = html.indexOf(piece); expect(i, piece).toBeGreaterThan(-1); return i }
  it('has the frame\'s parts, and what moved into it once', () => {
    for (const id of ['app', 'side', 'scrim', 'main', 'menuBtn', 'brainCanvas', 'screenTitle', 'chatNameBtn', 'needsYou', 'topAction', 'reconnectBanner', 'systemActions', 'chatConnDot', 'aboutSheet']) {
      expect(html.split(`id="${id}"`).length - 1, `#${id}`).toBe(1)
    }
    expect(at('id="brainCanvas"')).toBeGreaterThan(at('class="top"'))
    expect(at('id="chatConnDot"')).toBeLessThan(at('id="main"'))
  })
  it('Reset to Defaults and Apply Changes stand on Config only', () => {
    const config = html.slice(at('id="tab-config"'), at('<!-- /tab-config -->'))
    for (const id of ['applyStatus', 'btnReset', 'btnApply']) {
      expect(config).toContain(`id="${id}"`)
      expect(html.split(`id="${id}"`).length - 1).toBe(1)
    }
  })
  it('the explanations are in the page, hidden in place, and shown by a copy of the node', () => {
    expect(html.match(/class="screen-about" data-about="[a-z]+"/g)).toHaveLength(6)
    expect(html).toMatch(/\.screen-about \{ display: none; \}/)
    expect(fnSource('openAbout')).toContain('cloneNode(true)')
    expect(fnSource('openAbout')).not.toContain('innerHTML')
  })
  it('every icon button has a spoken name', () => {
    for (const m of html.matchAll(/<button\b[^>]*class="[^"]*icon-btn[^"]*"[^>]*>/g)) expect(m[0]).toMatch(/aria-label="[^"]+"/)
  })
  it('the menu\'s foot says whether it is connected, and the model\'s name from what fills the chat\'s', () => {
    expect(fnSource('renderConnection')).toContain("getElementById('menuConn')")
    expect(fnSource('renderModels')).toContain("getElementById('menuModel')")
  })
})
