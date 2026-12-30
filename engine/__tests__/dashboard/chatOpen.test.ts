/**
 * Which chat a loaded page opens on, and what may change it afterwards (design of 2026-12-30, 7.2 and 7.5).
 *
 * A page loaded at a chat's address sent `project.open` for it, and the engine ends a running turn on any `project.open`,
 * the same chat included: a reload while CynCo worked ended the turn. The page now learns first what the engine holds, and
 * sends nothing when that is the chat its address names. The page itself runs here (`helpers/runningPage.ts`).
 */
import { describe, expect, it } from 'vitest'
import { dashboardPage } from '../helpers/dashboardPage.js'
import { AT_REST, runPage, type PageOptions, type RunningPage } from '../helpers/runningPage.js'

const html = dashboardPage()
const js = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi)].map(m => m[1]).join('\n')
function fnSource(name: string): string {
  const start = js.indexOf(`function ${name}(`)
  expect(start, `function ${name} not found`).toBeGreaterThan(-1)
  const close = /\r?\n\}\r?\n/.exec(js.slice(start))
  expect(close).not.toBeNull()
  return js.slice(start, start + close!.index + close![0].length)
}
type Held = { slug: string; chat: string | null } | null | undefined
type Move = { screen: string; open?: { slug: string; chat: string | null }; send: boolean; say?: string }
let lifted: ((o: { remote: boolean; address: string; held: Held; busy: boolean }) => Move) | null = null
function openingMove(remote: boolean, address: string, held: Held, busy = false): Move {
  if (!lifted) {
    const table = /var SCREENS = \[[\s\S]*?\];/.exec(js)![0]
    lifted = new Function(`${table}\n${['remoteTabSet', 'screenForAddress', 'chatOfAddress', 'openingMove'].map(fnSource).join('\n')}\nreturn openingMove;`)()
  }
  return lifted!({ remote, address, held, busy })
}

const BEDS = { slug: 'garden', chat: 'beds.jsonl' }
const SOIL = { slug: 'garden', chat: 'soil.jsonl' }
const AT_BEDS = '#projects/garden/chat/beds.jsonl'
const AT_SOIL = '#projects/garden/chat/soil.jsonl'

describe('openingMove: every row of the rule', () => {
  it('a bare address on a phone: the project chat the engine holds, else Projects', () => {
    expect(openingMove(true, '', BEDS)).toEqual({ screen: 'chat', open: BEDS, send: false })
    expect(openingMove(true, '', BEDS, true)).toEqual({ screen: 'chat', open: BEDS, send: false })
    expect(openingMove(true, '', { slug: 'garden', chat: null })).toEqual({ screen: 'chat', open: { slug: 'garden', chat: null }, send: false })
    expect(openingMove(true, '', null)).toEqual({ screen: 'projects', send: false })
    expect(openingMove(true, '', undefined)).toEqual({ screen: 'projects', send: false })
    expect(openingMove(true, '#nothing-like-it', null).screen).toBe('projects')
  })
  it('a bare address at the desk: the chat screen', () => {
    for (const held of [BEDS, null, undefined]) expect(openingMove(false, '', held)).toEqual({ screen: 'chat', send: false })
  })
  it('an address that names a screen opens that screen, whatever the engine holds', () => {
    for (const remote of [true, false]) for (const held of [BEDS, null, undefined]) {
      expect(openingMove(remote, '#notices', held)).toEqual({ screen: 'notices', send: false })
      expect(openingMove(remote, '#missions', held)).toEqual({ screen: 'missions', send: false })
      expect(openingMove(remote, '#projects/garden', held)).toEqual({ screen: 'projects', send: false })
      expect(openingMove(remote, '#chat', held)).toEqual({ screen: 'chat', send: false })
    }
  })
  it('one that names a screen this page does not have is a bare one', () => {
    expect(openingMove(true, '#config', null)).toEqual({ screen: 'projects', send: false })
    expect(openingMove(true, '#config', BEDS)).toEqual({ screen: 'chat', open: BEDS, send: false })
    expect(openingMove(false, '#away', null)).toEqual({ screen: 'chat', send: false })
  })
  it('the address of the chat the engine holds: shown, and nothing is sent (defect 11)', () => {
    for (const remote of [true, false]) for (const busy of [true, false]) expect(openingMove(remote, AT_BEDS, BEDS, busy)).toEqual({ screen: 'chat', open: BEDS, send: false })
    expect(openingMove(false, '#projects/garden/chat', { slug: 'garden', chat: null })).toEqual({ screen: 'chat', open: { slug: 'garden', chat: null }, send: false })
  })
  it('a chat\'s address while the engine is busy with another conversation: that one is shown, and it is said', () => {
    for (const remote of [true, false]) for (const held of [SOIL, null] as Held[]) {
      const m = openingMove(remote, AT_BEDS, held, true)
      expect([m.screen, m.send, m.open]).toEqual(['chat', false, undefined])
      expect(m.say).toMatch(/busy/)
    }
  })
  it('a chat\'s address while the engine is idle: that chat is opened, as before', () => {
    for (const remote of [true, false]) for (const held of [SOIL, null] as Held[]) expect(openingMove(remote, AT_BEDS, held)).toEqual({ screen: 'chat', open: BEDS, send: true })
    expect(openingMove(false, '#projects/garden/chat', null)).toEqual({ screen: 'chat', open: { slug: 'garden', chat: null }, send: true })
  })
  it('a chat\'s address and no word from the engine: nothing is sent', () => {
    const m = openingMove(false, AT_BEDS, undefined)
    expect([m.screen, m.send, m.open]).toEqual(['chat', false, undefined])
    expect(m.say).toMatch(/could not/i)
  })
  it('a slug and a file with marks in them are read as they are written in an address', () => {
    expect(openingMove(false, '#projects/a%20b/chat/c%2Fd.jsonl', null).open).toEqual({ slug: 'a b', chat: 'c/d.jsonl' })
    expect(openingMove(false, '#projects/%E0%A4%A/chat/x', null)).toEqual({ screen: 'chat', send: false })
  })
})

const NAMED = { ...BEDS, title: 'Raised beds' }
const OTHER = { ...SOIL, title: 'Soil mix' }
const chatsOf = (path: string): unknown => {
  if (/\/chats\/[^/]+$/.test(path)) return { messages: [{ role: 'user', content: [{ type: 'text', text: 'stored in ' + decodeURIComponent(path.split('/').pop()!) }] }] }
  if (path === '/api/projects') return { projects: [{ slug: 'garden', name: 'Garden plan', path: 'C:/sample/garden' }] }
  if (path === '/api/projects/garden') return { slug: 'garden', name: 'Garden plan' }
  if (path.startsWith('/api/projects/')) return {}
  return undefined
}
type Engine = { project: typeof NAMED | null; processing: boolean; pending?: unknown[]; turns?: number }
function page(engine: Engine, o: PageOptions = {}): RunningPage {
  return runPage({ ...o, answers: path => (path === '/api/session' ? { ...AT_REST, ...engine } : chatsOf(path)) })
}
const shown = (p: RunningPage): string[] => p.doc.querySelectorAll('.tab-content').filter(t => t.classList.contains('active')).map(t => t.dataset.screen!)
const opens = (p: RunningPage) => p.sent.filter(f => f.type === 'project.open')

describe('a loaded page', () => {
  it('at the address of the chat the engine holds draws it and sends nothing, while a turn runs and while none does (defect 11)', async () => {
    for (const remote of [false, true]) for (const processing of [true, false]) {
      const p = page({ project: NAMED, processing }, { hash: AT_BEDS, remote })
      await p.connect({ project: NAMED })
      await p.pass(12_000)
      expect(p.sent, `remote ${remote}, running ${processing}`).toEqual([])
      expect(shown(p)).toEqual(['chat'])
      expect(p.log().some(l => l.includes('stored in beds.jsonl'))).toBe(true)
      expect(p.browser.location.hash).toBe(AT_BEDS)
      expect(p.eval('chatTurnRunning()')).toBe(processing)
    }
  })
  it('at another chat\'s address, the engine at rest: opens it once', async () => {
    const p = page({ project: OTHER, processing: false }, { hash: AT_BEDS })
    await p.connect({ project: OTHER })
    await p.pass(2000)
    expect(opens(p)).toEqual([{ type: 'project.open', ...BEDS }])
    expect(p.confirms).toEqual([])
    p.frames({ type: 'project.opened', ...NAMED })
    await p.settle()
    expect(p.browser.location.hash).toBe(AT_BEDS)
    expect(p.log().some(l => l.includes('stored in beds.jsonl'))).toBe(true)
  })
  it('at another chat\'s address, the engine busy: shows what it holds, says so, and the other is one tap away, which asks', async () => {
    const p = page({ project: OTHER, processing: true }, { hash: AT_BEDS })
    await p.connect({ project: OTHER })
    await p.pass(2000)
    expect(p.sent).toEqual([])
    expect(p.browser.location.hash).toBe(AT_SOIL)
    expect(p.log().some(l => l.includes('stored in soil.jsonl'))).toBe(true)
    const line = p.doc.querySelectorAll('.chat-msg-system').find(l => l.textContent.includes('busy'))!
    p.answer.ok = false
    await p.press(line.querySelector('button')!)
    expect(p.confirms).toEqual(['Opening another chat ends the turn that is running. Go on?'])
    expect(p.sent).toEqual([])
    expect(p.browser.location.hash).toBe(AT_SOIL)
    p.answer.ok = true
    await p.press(line.querySelector('button')!)
    expect(opens(p)).toEqual([{ type: 'project.open', ...BEDS }])
    expect(p.confirms).toHaveLength(2) // once each time, not twice
  })
  it('a card that waits is busy too', async () => {
    const pending = [{ kind: 'approval', requestId: 'a1', toolName: 'Bash', description: 'x', risk: 'low' }]
    const p = page({ project: null, processing: false, pending }, { hash: AT_BEDS })
    await p.connect()
    await p.pass(2000)
    expect(p.sent).toEqual([])
    expect(p.browser.location.hash).toBe('#chat')
  })
  it('when the engine does not say what it holds, nothing is sent and the owner is told', async () => {
    const p = runPage({ hash: AT_BEDS, answers: path => { if (path === '/api/session') throw new Error('boom'); return chatsOf(path) } })
    await p.connect()
    await p.pass(12_000)
    expect(p.sent).toEqual([])
    expect(p.log().join('\n')).toMatch(/could not/i)
  })
  it('a phone with a bare address opens the project chat the engine holds, else Projects', async () => {
    const held = page({ project: NAMED, processing: true }, { remote: true })
    await held.connect({ project: NAMED })
    expect(shown(held)).toEqual(['chat'])
    expect(held.browser.location.hash).toBe(AT_BEDS)
    expect(held.sent).toEqual([])
    const none = page({ project: null, processing: false }, { remote: true })
    await none.connect()
    expect(shown(none)).toEqual(['projects'])
  })
  it('a phone at a screen\'s address opens that screen, and its address stays', async () => {
    const p = page({ project: NAMED, processing: false }, { remote: true, hash: '#notices' })
    await p.connect({ project: NAMED })
    expect(shown(p)).toEqual(['notices'])
    expect(p.browser.location.hash).toBe('#notices')
  })
  it('a reconnect does not route again', async () => {
    const p = page({ project: null, processing: false }, { remote: true })
    await p.connect()
    p.eval("switchTab('chat')")
    p.drop()
    await p.connect({ resumed: true })
    expect(shown(p)).toEqual(['chat'])
  })
  it('a chat chosen before the engine has answered is the one opened', async () => {
    const p = page({ project: null, processing: false }, { hash: AT_BEDS })
    p.browser.location.hash = AT_SOIL
    await p.settle()
    await p.connect()
    expect(opens(p)).toEqual([{ type: 'project.open', ...SOIL }])
  })
})

describe('the chat screen has the chat\'s own address', () => {
  it('so a reload comes back to it: after another screen as well', async () => {
    const p = page({ project: NAMED, processing: false })
    await p.connect({ project: NAMED })
    expect(p.browser.location.hash).toBe(AT_BEDS)
    p.eval("switchTab('notices')"); await p.settle()
    expect(p.browser.location.hash).toBe('#notices')
    p.eval("switchTab('chat')"); await p.settle()
    expect(p.browser.location.hash).toBe(AT_BEDS)
    expect(p.sent).toEqual([])
  })
  it('the coding chat\'s is #chat, after a project is left too', async () => {
    const p = page({ project: NAMED, processing: false })
    await p.connect({ project: NAMED })
    p.frames({ type: 'project.opened', slug: null, chat: null, title: null })
    await p.settle()
    expect(p.browser.location.hash).toBe('#chat')
  })
  it('a new chat\'s too, until it has a name: the address of the chat before it does not stay', async () => {
    const p = page({ project: NAMED, processing: false })
    await p.connect({ project: NAMED })
    p.frames({ type: 'project.opened', slug: 'garden', chat: null, title: null })
    await p.settle()
    expect(p.browser.location.hash).toBe('#chat')
    p.frames({ type: 'project.ingest', slug: 'garden', filePath: 'chats/new.jsonl', kind: 'chat', indexed: true, chunks: 1 })
    await p.settle()
    expect(p.browser.location.hash).toBe('#projects/garden/chat/new.jsonl')
  })
  it('one that changed under an open sheet is the one a closed sheet leaves', async () => {
    const p = page({ project: NAMED, processing: false })
    await p.connect({ project: NAMED })
    await p.press('chatNameBtn')
    p.frames({ type: 'project.opened', ...OTHER })
    await p.settle()
    p.eval('closeOverlays()')
    await p.settle()
    expect(p.browser.location.hash).toBe(AT_SOIL)
    expect(p.sent).toEqual([])
  })
})

describe('what would end a running turn asks first', () => {
  const running = async (): Promise<RunningPage> => {
    const p = page({ project: NAMED, processing: true })
    await p.connect({ project: NAMED })
    p.answer.ok = false
    return p
  }
  it('opening another chat; a no leaves the address where it was', async () => {
    const p = await running()
    p.eval(`goProjectsHash('${AT_SOIL}')`)
    await p.settle()
    expect(p.confirms).toEqual(['Opening another chat ends the turn that is running. Go on?'])
    expect(p.sent).toEqual([])
    expect(p.browser.location.hash).toBe(AT_BEDS)
    p.answer.ok = true
    p.eval(`goProjectsHash('${AT_SOIL}')`)
    await p.settle()
    expect(opens(p)).toEqual([{ type: 'project.open', ...SOIL }])
  })
  it('Back to an older chat', async () => {
    const p = page({ project: OTHER, processing: false }, { hash: AT_SOIL })
    await p.connect({ project: OTHER })
    p.eval(`goProjectsHash('${AT_BEDS}')`)
    await p.settle()
    p.frames({ type: 'project.opened', ...NAMED }, { type: 'stream.token', text: 'x' })
    await p.settle()
    p.answer.ok = false
    p.browser.history.back()
    await p.settle()
    expect(p.confirms).toEqual(['Opening another chat ends the turn that is running. Go on?'])
    expect(opens(p)).toHaveLength(1)
    expect(p.browser.location.hash).toBe(AT_BEDS)
    expect(shown(p)).toEqual(['chat'])
  })
  it('a new chat', async () => {
    const p = await running()
    p.eval("projectsState.slug = 'garden'")
    await p.press('projectChatOpen')
    expect(p.confirms).toEqual(['Starting a new chat ends the turn that is running. Go on?'])
    expect(p.sent).toEqual([])
  })
  it('leaving the project, from the chat\'s sheet and from the menu', async () => {
    for (const how of ['chatLeave', 'codingChatRow']) {
      const p = await running()
      await p.press(how)
      expect(p.confirms, how).toEqual(['Leaving the project ends the turn that is running. Go on?'])
      expect(p.sent).toEqual([])
      p.answer.ok = true
      await p.press(how)
      expect(opens(p)).toEqual([{ type: 'project.open', slug: null }])
    }
  })
  it('and nothing is asked when nothing runs, nor for the chat that is open', async () => {
    const p = page({ project: NAMED, processing: false })
    await p.connect({ project: NAMED })
    p.eval(`goProjectsHash('${AT_SOIL}')`)
    await p.settle()
    expect(p.confirms).toEqual([])
    const q = await running()
    q.eval("switchTab('projects')"); await q.settle()
    q.eval(`goProjectsHash('${AT_BEDS}')`); await q.settle()
    expect([q.confirms, q.sent, shown(q)]).toEqual([[], [], ['chat']])
  })
})

describe('the open conversation\'s name', () => {
  const menuRow = (p: RunningPage) => p.doc.querySelector('.nav[data-screen="chat"]')!
  it('is on the menu\'s first row and in the top bar; a second row leaves a project', async () => {
    const p = page({ project: null, processing: false }, { remote: true })
    await p.connect()
    expect(p.doc.querySelectorAll('.nav').filter(r => r.shown())[0]).toBe(menuRow(p)) // New chat stands above it, hidden while no project is open
    expect(menuRow(p).textContent).toBe('Coding chat')
    expect(p.el('codingChatRow').hidden).toBe(true)
    p.frames({ type: 'project.opened', ...NAMED })
    await p.settle()
    expect(menuRow(p).textContent).toBe('Raised beds')
    expect(p.el('chatNameBtn').querySelector('.t1')!.textContent).toBe('Raised beds')
    expect(p.el('codingChatRow').hidden).toBe(false)
    expect(p.el('codingChatRow').textContent).toBe('Coding chat')
    p.drop()
    await p.connect({ project: NAMED, resumed: true })
    expect(p.el('codingChatRow').hidden).toBe(false) // the phone's layout runs again on every connect
    p.frames({ type: 'project.opened', slug: 'garden', chat: null, title: null })
    expect(menuRow(p).textContent).toBe('New chat')
    p.frames({ type: 'project.opened', slug: null, chat: null, title: null })
    expect(menuRow(p).textContent).toBe('Coding chat')
    expect(p.el('codingChatRow').hidden).toBe(true)
  })
  it('the chat\'s sheet says project, chat, folder and model, and Leave project only in a project', async () => {
    const p = page({ project: NAMED, processing: false })
    await p.connect({ project: NAMED })
    await p.settle()
    await p.press('chatNameBtn')
    const sheet = p.el('chatSheet')
    expect(sheet.shown()).toBe(true)
    expect(p.el('chatSheetProject').textContent).toBe('Garden plan')
    expect(p.el('chatSheetChat').textContent).toBe('Raised beds')
    expect(p.el('chatCwd').value).toBe('C:/sample/garden')
    for (const id of ['chatCwd', 'chatModel', 'chatModelList', 'chatProjectStrip', 'chatProjectLabel', 'chatLeave']) expect(sheet.contains(p.el(id)), id).toBe(true)
    expect(p.el('chatProjectStrip').classList.contains('visible')).toBe(true)
    await p.press('chatSheetProjectRow')
    expect(sheet.shown()).toBe(false)
    expect(p.browser.location.hash).toBe('#projects/garden')
    expect(shown(p)).toEqual(['projects'])
  })
  it('/model opens the list where it is now: in the chat\'s sheet', async () => {
    const p = page({ project: null, processing: false }, { wide: true })
    await p.connect()
    p.type('/model')
    await p.press('chatSend')
    expect(p.el('chatSheet').shown()).toBe(true)
    expect(p.el('chatModelList').shown()).toBe(true)
  })
})

describe('the plus sheet', () => {
  it('attaches while a project is open; a workflow row puts its command in the box; cancel is always there', async () => {
    const p = page({ project: null, processing: false })
    await p.connect()
    await p.press('plusBtn')
    const sheet = p.el('plusSheet')
    expect(sheet.shown()).toBe(true)
    expect(p.el('chatAttachBtn').hidden).toBe(true)
    expect(sheet.querySelectorAll('[data-command]').map(b => b.dataset.command)).toEqual(['/plan', '/tdd', '/debug', '/brainstorm', '/critique', '/review', '/research'])
    p.type('two raised beds')
    await p.press(sheet.querySelectorAll('[data-command]')[0]!)
    expect(sheet.shown()).toBe(false)
    expect(p.el('chatInput').value).toBe('/plan two raised beds')
    expect(p.sent).toEqual([])
    await p.press('plusBtn')
    await p.press(sheet.querySelectorAll('[data-command]')[2]!)
    expect(p.el('chatInput').value).toBe('/debug two raised beds')
    await p.press('plusBtn')
    await p.press('chatCancelWorkflow')
    expect(p.sent).toEqual([{ type: 'command', command: '/cancel', args: '' }])
    expect(p.el('chatInput').value).toBe('/debug two raised beds') // what was typed is not lost to it
    p.frames({ type: 'project.opened', ...NAMED })
    expect(p.el('chatAttachBtn').hidden).toBe(false)
  })
  it('a cancel while not connected is not said to be sent', async () => {
    const p = page({ project: null, processing: false })
    await p.connect()
    p.drop()
    await p.press('plusBtn')
    await p.press('chatCancelWorkflow')
    expect(p.sent).toEqual([])
    expect(p.log().join('\n')).not.toContain('Sent command')
  })
})
