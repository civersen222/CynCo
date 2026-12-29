// The dashboard's Windows tab (F350; the owner, 2026-12-23): the page's own functions, lifted from index.html and
// run on rows as engine/dashboard/windowsApi.ts sends them. What the engine answers is windowsApi.test.ts.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ServiceRow, WindowRow, WindowsView } from '../../dashboard/windowsApi.js'

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../dashboard/index.html'), 'utf-8')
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
type Button = { action: string; label: string }
const PURE = ['pad2', 'clockText', 'whenText', 'windowsServiceTitle', 'windowsStateText', 'windowsWindowButtons', 'windowsWindowModel', 'windowsServiceModel', 'windowsConfirmText', 'windowsLogText']
const page = new Function(`${PURE.map(fnSource).join('\n')}; return { windowsServiceTitle, windowsWindowButtons, windowsWindowModel, windowsServiceModel, windowsConfirmText, windowsLogText };`)() as {
  windowsServiceTitle: (name: string) => string
  windowsWindowButtons: (w: WindowRow, canControl: boolean, busy: string) => Button[]
  windowsWindowModel: (w: WindowRow, canControl: boolean, busy: string, nowIso: string) => { title: string; state: string; what: string; meta: string; titled: string; detail: string; buttons: Button[] }
  windowsServiceModel: (s: ServiceRow, canControl: boolean, busy: string, nowIso: string) => { title: string; state: string; on: boolean; what: string; window: string; running: string; note: string; buttons: Button[] }
  windowsConfirmText: (kind: 'stop' | 'close', row: ServiceRow | WindowRow) => string
  windowsLogText: (log: { log: string; lines: string[]; left: number }) => { head: string; body: string }
}

const NOW = '2026-12-23T23:00:00.000Z'
const win = (over: Partial<WindowRow> = {}): WindowRow => ({
  hwnd: 6950674, target: { pid: 14688, started: '2026-12-15T20:17:44.2686890Z' }, whose: 'screenplayer', what: 'Runs cmd.exe, uv.exe, python.exe (2)',
  startedBy: 'The program that started it has ended', since: '2026-12-15T20:17:44.2686890Z', host: 'Windows Terminal', title: 'C:\\Windows\\system32\\cmd.exe - scripts\\start.cmd  ',
  state: 'open', ends: 'the programs in it: cmd.exe, uv.exe, python.exe (2)', service: null, detail: '"C:\\Windows\\system32\\cmd.exe" /k scripts\\start.cmd ', ...over,
})
const svc = (over: Partial<ServiceRow> = {}): ServiceRow => ({
  name: 'daemon', owner: 'CynCo', for: 'Scheduled missions, phone commands', state: 'running', since: '2026-12-23T03:18:14.0000000Z', remote: false,
  ends: 'scheduled missions (none starts while it is stopped), phone commands', running: '', window: null, opensWindow: null, canStop: true, canStart: false, hasLog: true, ...over,
})
const labels = (b: Button[]) => b.map(x => x.label)

describe('one terminal window as the page shows it', () => {
  it('whose it is, what it is, where it came from, its title and its command line', () => {
    const m = page.windowsWindowModel(win(), true, '', NOW)
    expect(m).toMatchObject({ title: 'screenplayer', state: 'on screen', what: 'Runs cmd.exe, uv.exe, python.exe (2)', titled: 'Its title: "C:\\Windows\\system32\\cmd.exe - scripts\\start.cmd  "', detail: '"C:\\Windows\\system32\\cmd.exe" /k scripts\\start.cmd ' })
    expect(m.meta).toMatch(/^Windows Terminal · since Dec 15 \d+:\d\d (AM|PM) · The program that started it has ended$/)
  })

  it('on screen it can be hidden or closed; minimized, shown, hidden or closed; hidden, shown or closed', () => {
    expect(labels(page.windowsWindowButtons(win({ state: 'open' }), true, ''))).toEqual(['Hide', 'Close'])
    expect(labels(page.windowsWindowButtons(win({ state: 'minimized' }), true, ''))).toEqual(['Show', 'Hide', 'Close'])
    expect(labels(page.windowsWindowButtons(win({ state: 'hidden' }), true, ''))).toEqual(['Show', 'Close'])
  })

  it('a row the phone is sent has no title, and says none', () => {
    expect(page.windowsWindowModel(win({ title: '' }), false, '', NOW).titled).toBe('')
    expect(page.windowsServiceModel(svc({ window: win({ service: 'daemon', title: '', state: 'minimized' }) }), false, '', NOW).window).toBe('It has a terminal window, minimized')
  })

  it('a service\'s window has no Close: the service is stopped on its own row', () => {
    expect(labels(page.windowsWindowButtons(win({ service: 'engine' }), true, ''))).toEqual(['Hide'])
  })

  it('no button on a phone, while a request is on its way, or for a window whose programs could not be read', () => {
    expect(page.windowsWindowButtons(win(), false, '')).toEqual([])
    expect(page.windowsWindowButtons(win(), true, 'hide:6950674')).toEqual([])
    expect(page.windowsWindowButtons(win({ target: null }), true, '')).toEqual([])
    // The phone is sent no command line, and the row shows none.
    const { detail: _d, ...remote } = win()
    expect(page.windowsWindowModel(remote, false, '', NOW)).toMatchObject({ detail: '', buttons: [] })
  })
})

describe('one service as the page shows it', () => {
  it('running with no window: since when, what it is for, the log and Stop', () => {
    const m = page.windowsServiceModel(svc(), true, '', NOW)
    expect(m).toMatchObject({ title: 'Daemon · CynCo', on: true, what: 'Scheduled missions, phone commands', window: 'It runs with no window.', running: '', note: '' })
    expect(m.state).toMatch(/^running since (today|Tue|Mon) \d+:\d\d (AM|PM)$/)
    expect(labels(m.buttons)).toEqual(['Log', 'Stop'])
  })

  it('stopped: Start, and nothing said of a window', () => {
    const m = page.windowsServiceModel(svc({ state: 'stopped', since: null, canStop: false, canStart: true }), true, '', NOW)
    expect(m).toMatchObject({ state: 'stopped', on: false, window: '' })
    expect(labels(m.buttons)).toEqual(['Log', 'Start'])
  })

  it('one that still has a window says so, with the window\'s own buttons and what corrects its task', () => {
    const m = page.windowsServiceModel(svc({ name: 'engine', window: win({ service: 'engine', title: 'C:\\Windows\\SYSTEM32\\cmd.exe', state: 'minimized' }), running: 'llama-server.exe', opensWindow: 'Its task still opens a terminal window when it starts.' }), true, '', NOW)
    expect(m).toMatchObject({ title: 'Engine · CynCo', window: 'It has a terminal window, minimized: "C:\\Windows\\SYSTEM32\\cmd.exe"', running: 'Running under it now: llama-server.exe', note: 'Its task still opens a terminal window when it starts.' })
    expect(labels(m.buttons)).toEqual(['Show its window', 'Hide its window', 'Log', 'Stop'])
    expect(m.buttons.map(b => b.action)).toEqual(['show', 'hide', 'log', 'stop'])
  })

  it('the doorman\'s service is shown and has no button; another project\'s has no log', () => {
    const ntfy = page.windowsServiceModel(svc({ name: 'ntfy', owner: 'the doorman', state: 'up', remote: true, canStop: false, hasLog: false, since: null }), true, '', NOW)
    expect(ntfy).toMatchObject({ title: 'Phone messages (ntfy) · the doorman', state: 'answers', on: true, window: '', buttons: [] })
    expect(page.windowsServiceModel(svc({ state: 'down', remote: true, canStop: false, hasLog: false }), true, '', NOW)).toMatchObject({ state: 'does not answer', on: false })
    expect(labels(page.windowsServiceModel(svc({ name: 'listener', owner: 'Fantasyman', hasLog: false }), true, '', NOW).buttons)).toEqual(['Stop'])
    expect(page.windowsServiceModel(svc({ state: 'not registered', canStop: false, hasLog: false }), true, '', NOW).state).toBe('not set up on this PC')
  })

  it('no button on a phone or while a request is on its way', () => {
    expect(page.windowsServiceModel(svc({ window: win({ service: 'daemon' }) }), false, '', NOW).buttons).toEqual([])
    expect(page.windowsServiceModel(svc(), true, 'stop:daemon', NOW).buttons).toEqual([])
  })

  it('a name the page has no title for is shown as it is, and a name that is a property of every object is not taken for a title', () => {
    expect(page.windowsServiceTitle('scanner')).toBe('scanner')
    expect(page.windowsServiceTitle('constructor')).toBe('constructor')
    expect(page.windowsServiceTitle('watch')).toBe('Box reporter')
  })
})

describe('what is asked before something ends', () => {
  it('stopping a service says what ends with it, in the service\'s own words', () => {
    expect(page.windowsConfirmText('stop', svc({ name: 'engine', ends: 'the dashboard (this page with it), the phone\'s access, any chat under way and the loaded model. Running under it now, and ended with it: llama-server.exe' })))
      .toBe('Stop Engine?\n\nThis ends the dashboard (this page with it), the phone\'s access, any chat under way and the loaded model. Running under it now, and ended with it: llama-server.exe.\n\nIt stays stopped until it is started again.')
  })
  it('closing a window says which programs end', () => {
    expect(page.windowsConfirmText('close', win())).toBe('Close this window (screenplayer)?\n\nThis ends the programs in it: cmd.exe, uv.exe, python.exe (2).\n\nIt is what the X of the window does.')
  })
  it('a stop and a close ask first; hide, show and start do not', () => {
    expect(fnSource('windowsService')).toMatch(/if \(action === 'stop' && !confirm\(windowsConfirmText\('stop', s\)\)\) return;/)
    expect(fnSource('windowsAct')).toMatch(/if \(action === 'close' && !confirm\(windowsConfirmText\('close', w\)\)\) return;/)
  })
})

describe('a service\'s log under its row', () => {
  it('says which file, how many lines were left out, and the lines', () => {
    expect(page.windowsLogText({ log: 'C:\\Users\\civer\\.cynco\\daemon.log', lines: ['[daemon] tick', '[daemon] tock'], left: 2 }))
      .toEqual({ head: 'The end of C:\\Users\\civer\\.cynco\\daemon.log. 2 lines that name a token, a password or the pairing code are not shown.', body: '[daemon] tick\n[daemon] tock' })
    expect(page.windowsLogText({ log: 'C:\\x\\daemon.log', lines: ['a'], left: 1 }).head).toBe('The end of C:\\x\\daemon.log. 1 line that names a token, a password or the pairing code is not shown.')
    expect(page.windowsLogText({ log: 'C:\\x\\daemon.log', lines: [], left: 0 })).toEqual({ head: 'The end of C:\\x\\daemon.log', body: 'Nothing is in it yet.' })
  })
})

describe('the nightly backup\'s line', () => {
  /** Just enough of a page for `renderWindows` to draw on: what it draws under #windowsBody, as class and text, in order. */
  function drawn(over: Partial<WindowsView>): { cls: string; text: string }[] {
    type El = { className: string; textContent: string; children: El[]; firstChild: El | null; appendChild: (c: El) => void; removeChild: (c: El) => void }
    const element = (): El => ({
      className: '', textContent: '', children: [],
      get firstChild() { return this.children[0] ?? null },
      appendChild(c) { this.children.push(c) },
      removeChild(c) { this.children.splice(this.children.indexOf(c), 1) },
    })
    const body = element()
    const view: WindowsView = { takenAt: null, canControl: true, controlNote: null, services: [svc()], windows: [], background: [], unreadable: [], errors: [], ...over }
    const document = { getElementById: (id: string) => (id === 'windowsBody' ? body : null), createElement: element }
    const state = { view, error: null, busy: '', said: '', log: null, drawn: null }
    new Function('document', 'windowsState', `${[...PURE, 'windowsPart', 'windowsRow', 'windowsButtonRow', 'renderWindows'].map(fnSource).join('\n')}; renderWindows();`)(document, state)
    return body.children.map(c => ({ cls: c.className, text: c.textContent }))
  }

  it('is drawn above the services, as plain text', () => {
    const line = 'Backup: last good night 2026-12-29 03:12, <b>214</b> files changed.'
    expect(drawn({ backup: line })).toEqual([
      { cls: 'phone-note', text: line },
      { cls: 'win-section', text: 'Background services' },
      { cls: 'notice', text: '' },
      { cls: 'win-section', text: 'No other terminal window is open on this PC.' },
    ])
  })
  it('is drawn on a phone too, under the note that says where the buttons are', () => {
    expect(drawn({ backup: 'Backup: no night has run yet.', canControl: false }).slice(0, 3)).toEqual([
      { cls: 'phone-note', text: 'Windows and services are stopped, started, hidden and closed at the CynCo PC.' },
      { cls: 'phone-note', text: 'Backup: no night has run yet.' },
      { cls: 'win-section', text: 'Background services' },
    ])
  })
  it('is not there when no backup is set up', () => {
    expect(drawn({})).toEqual([
      { cls: 'win-section', text: 'Background services' },
      { cls: 'notice', text: '' },
      { cls: 'win-section', text: 'No other terminal window is open on this PC.' },
    ])
  })
})

describe('the tab in the page', () => {
  it('is a tab of its own, on the desk and on the phone', () => {
    expect(html).toMatch(/<button class="tab-btn" id="tabWindows" onclick="switchTab\('windows'\)">Windows<\/button>/)
    expect(html).toContain('<div id="tab-windows" class="tab-content">')
    const remoteTabSet = new Function(`${fnSource('remoteTabSet')}; return remoteTabSet;`)() as (remote: boolean) => string[]
    expect(remoteTabSet(true)).toContain('windows')
    expect(remoteTabSet(false)).toContain('windows')
  })
  it('is read while it is open and not while another tab is', () => {
    expect(fnSource('switchTab')).toMatch(/if \(name === 'windows'\) startWindowsPoll\(\);\r?\n\s*else stopWindowsPoll\(\);/)
    expect(fnSource('startWindowsPoll')).toMatch(/setInterval\(loadWindows, 20000\)/)
  })
  it('every word of a row is set as text, never as markup: a title and a command line are other programs\' words', () => {
    for (const f of ['renderWindows', 'windowsPart', 'windowsRow', 'windowsButtonRow']) expect(fnSource(f)).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/)
  })
  it('a button names the window and a program in it as the list did, and a service by its name', () => {
    expect(fnSource('windowsAct')).toContain("windowsPost('/api/windows/act', { action: action, hwnd: w.hwnd, pid: w.target.pid, started: w.target.started }")
    expect(fnSource('windowsService')).toContain("windowsPost('/api/windows/service', { name: s.name, action: action }")
  })
  it('the list is not asked again once the engine that serves the page was told to stop', () => {
    expect(fnSource('windowsPost')).toMatch(/if \(data\.stopping\) stopWindowsPoll\(\);/)
  })
})
