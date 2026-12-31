// The phone-sized remote view (wakefulness slice 4): which tabs a remote page
// shows, how the Away list renders, and what the Brain tab says
// when the brain or the lens is off. Pure page functions, lifted by text.
import { describe, expect, it } from 'bun:test'
import { dashboardPage } from '../helpers/dashboardPage.js'
import { runPage } from '../helpers/runningPage.js'

const html = dashboardPage()
function scripts(): string {
  const out: string[] = []
  const re = /<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) out.push(m[1])
  return out.join('\n')
}
function fnSource(name: string): string {
  const js = scripts()
  const start = js.indexOf(`function ${name}(`)
  expect(start, `function ${name} not found`).toBeGreaterThan(-1)
  const close = /\r?\n\}\r?\n/.exec(js.slice(start))
  expect(close).not.toBeNull()
  return js.slice(start, start + close!.index + close![0].length)
}
function lift<T>(name: string, deps: string[] = []): T {
  const src = deps.map(fnSource).join('\n') + '\n' + fnSource(name)
  return new Function(`${src}; return ${name};`)() as T
}

describe('remoteTabSet', () => {
  const remoteTabSet = lift<(r: boolean) => string[]>('remoteTabSet')
  // Windows (F350, the owner's decision of 2026-12-23): the phone reads the list of windows and services and has no button.
  it('a phone sees Chat, Notices, Projects, Away, Missions and Windows only', () => {
    expect(remoteTabSet(true)).toEqual(['chat', 'notices', 'projects', 'away', 'missions', 'windows'])
  })
  it('the desk keeps its tabs and gains Learning, Missions and Windows', () => {
    expect(remoteTabSet(false)).toEqual(['chat', 'notices', 'governance', 'brain', 'history', 'config', 'learning', 'projects', 'missions', 'windows'])
  })
})

describe('renderAwayRows', () => {
  const renderAwayRows = lift<(runs: any[]) => string>('renderAwayRows', ['escHtml'])
  it('says so when nothing ran', () => {
    expect(renderAwayRows([])).toContain('nothing ran while you were away')
  })
  it('shows time, mission, trigger, outcome and an escaped summary', () => {
    const out = renderAwayRows([{ ts: '2026-11-08T20:15:10Z', mission: 'fantasy-digest', triggerId: 'digest-tin-card', ok: false, summary: 'snapshot <b>UNREADABLE</b>' }])
    expect(out).toContain('fantasy-digest')
    expect(out).toContain('digest-tin-card')
    expect(out).toContain('FAILED')
    expect(out).toContain('&lt;b&gt;UNREADABLE&lt;/b&gt;')
    expect(out).not.toContain('<b>UNREADABLE')
  })
  it('marks a good run ok', () => {
    expect(renderAwayRows([{ ts: '2026-11-08T19:45:29Z', mission: 'm', triggerId: 't', ok: true, summary: 's' }])).toContain('>ok<')
  })
})

describe('brainOffNotice', () => {
  const brainOffNotice = lift<(brain: boolean, lens: boolean) => string | null>('brainOffNotice')
  it('is silent when both run', () => { expect(brainOffNotice(true, true)).toBeNull() })
  it('names the brain switch when the brain is off', () => { expect(brainOffNotice(false, false)).toContain('LOCALCODE_BRAIN') })
  it('names the lens switch when only the lens is off', () => {
    const n = brainOffNotice(true, false)
    expect(n).toContain('LOCALCODE_JLENS=on')
    expect(n).not.toContain('LOCALCODE_BRAIN')
  })
})

describe('remoteRouteOnce', () => {
  const remoteRouteOnce = lift<(state: { routed: boolean }) => boolean>('remoteRouteOnce')
  it('routes on the first open only: a reconnect must not close the chat the phone is in', () => {
    const state = { routed: false }
    expect(remoteRouteOnce(state)).toBe(true)
    expect(remoteRouteOnce(state)).toBe(false)
    expect(remoteRouteOnce(state)).toBe(false)
  })
})

describe('wiring', () => {
  // Which screen or chat it is: `openingMove`, every row of it in chatOpen.test.ts.
  it('what a loaded page opens on is chosen once: remoteRouteOnce is asked before a chat is opened or a screen shown', () => {
    const src = fnSource('openingHears')
    const gate = src.indexOf('remoteRouteOnce(remoteState)')
    expect(gate).toBeGreaterThan(-1)
    expect(src.indexOf('openProjectChat(')).toBeGreaterThan(gate)
    expect(src.indexOf('switchTab(')).toBeGreaterThan(gate)
    for (const f of ['switchTab(', 'location.hash =', 'openProjectChat(']) expect(fnSource('applyRemoteLayout')).not.toContain(f)
  })
  it('the page applies the remote layout at boot, before any socket opens', () => {
    const rows = (p: ReturnType<typeof runPage>) => p.doc.querySelectorAll('#side .nav[data-screen]').filter(r => !r.hidden).map(r => r.getAttribute('data-screen')).sort()
    // Not connected: the socket stays connecting, as it does to a PC that is asleep.
    const phone = runPage({ remote: true })
    expect(phone.doc.body.classList.contains('remote')).toBe(true)
    expect(rows(phone)).toEqual(['away', 'chat', 'missions', 'notices', 'projects', 'windows'])
    expect(phone.el('panelMissionHistory').closest('#tab-away')).not.toBeNull()
    const desk = runPage()
    expect(desk.doc.body.classList.contains('remote')).toBe(false)
    expect(rows(desk)).toContain('config')
  })
  it('the page fills the Away tab from /api/away', () => {
    const js = scripts()
    expect(js).toContain("fetch('/api/away')")
    expect(html).toContain('id="tab-away"')
    expect(html).toMatch(/body\.remote/)
  })
})
