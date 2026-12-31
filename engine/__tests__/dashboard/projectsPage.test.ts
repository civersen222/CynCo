/**
 * The Projects screen, one project's page and the menu's part for an open project, on the running page
 * (`helpers/runningPage.ts`): what is behind a tab or a button, and what a press sends.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { runPage, type El, type RunningPage } from '../helpers/runningPage.js'
import { DASHBOARD_PAGE_DIR } from '../helpers/dashboardPage.js'

const TABS = ['chats', 'inbox', 'knowledge', 'artifacts', 'plan', 'history', 'instructions']
const BEDS = { file: 'c2.jsonl', title: 'Raised beds', createdAt: '2027-01-14T09:00:00.000Z', messages: 6 }
const MARCH = { file: 'c1.jsonl', title: 'What to sow <in> March', createdAt: '2026-12-02T09:00:00.000Z', messages: 2 }
const OPEN = { slug: 'garden', chat: BEDS.file, title: BEDS.title }

type Asked = { method: string; path: string; body: any }

/** The page, with two invented projects behind the project routes. `world` can be changed while it runs. */
function page(opts: { hash?: string; remote?: boolean; wide?: boolean } = {}, world: { projects?: unknown[]; chats?: () => unknown } = {}) {
  const calls: Asked[] = []
  const p = runPage({
    wide: true, ...opts,
    answers: (path, init) => {
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body instanceof FormData ? { name: (init.body.get('file') as File).name } : undefined
      calls.push({ method, path, body })
      if (path === '/api/projects' && method === 'POST') return { slug: 'shelves', name: body.name }
      if (path === '/api/projects') return { projects: world.projects ?? [{ slug: 'garden', name: 'Garden plan', description: 'Beds and soil', tags: ['spring'], drafts: 2, createdAt: '2026-12-01T00:00:00.000Z' }] }
      if (path === '/api/projects/garden' && method === 'PATCH') return {}
      if (path === '/api/projects/garden') return { name: 'Garden plan', description: 'Beds and soil', tags: [], instructions: 'Metric units.', plan: '# Plan', journal: [] }
      if (path === '/api/projects/shelves') return { name: 'Kitchen shelves', instructions: '' }
      if (path === '/api/projects/garden/chats') return world.chats ? world.chats() : { chats: [BEDS, MARCH] }
      if (path === '/api/projects/shelves/chats') return { chats: [{ file: 's1.jsonl', title: 'How deep?', createdAt: '2027-01-10T09:00:00.000Z', messages: 2 }] }
      if (/\/chats\//.test(path)) return { header: {}, messages: [] }
      if (/\/(knowledge|artifacts)$/.test(path)) return method === 'POST' ? { name: body.name, indexed: true, chunks: 1 } : { files: {} }
      if (/\/inbox$/.test(path)) return { drafts: [] }
      return undefined
    },
  })
  return Object.assign(p, { calls })
}
const tab = (p: RunningPage, name: string): El => p.doc.querySelector(`#projectTabs [data-ptab="${name}"]`)!
const activePanels = (p: RunningPage) => p.doc.querySelectorAll('#projectView [data-ppanel]').filter(e => e.classList.contains('active')).map(e => e.getAttribute('data-ppanel'))
const chatRows = (p: RunningPage) => p.el('menuChats').querySelectorAll('.nav')
const wordsOf = (p: RunningPage) => chatRows(p).map(r => r.querySelector('.grow')!.textContent)
const RUNNING = { type: 'tool.start', toolId: 't1', toolName: 'Bash', input: { command: 'sleep 9' } }

describe("one project's page: Instructions is a tab", () => {
  it('stands beside the other six, and is closed until it is pressed', async () => {
    const p = page({ hash: '#projects/garden' })
    await p.connect()
    expect(p.doc.querySelectorAll('#projectTabs [data-ptab]').map(b => b.getAttribute('data-ptab'))).toEqual(TABS)
    expect(p.doc.querySelectorAll('#projectView [data-ppanel]').map(b => b.getAttribute('data-ppanel'))).toEqual(TABS)
    expect(activePanels(p)).toEqual(['chats'])
    expect(p.el('projectInstructions').closest('[data-ppanel="instructions"]')).not.toBeNull()
    for (const t of TABS) {
      await p.press(tab(p, t))
      expect(activePanels(p)).toEqual([t])
      expect(p.doc.querySelectorAll('#projectTabs [aria-pressed="true"]').map(b => b.getAttribute('data-ptab'))).toEqual([t])
    }
  })
  it('shows the instructions and saves them as before', async () => {
    const p = page({ hash: '#projects/garden' })
    await p.connect()
    await p.press(tab(p, 'instructions'))
    expect(p.el('projectInstructions').value).toBe('Metric units.')
    p.el('projectInstructions').value = 'Short answers.'
    await p.press(p.doc.querySelector('[data-ppanel="instructions"] button')!)
    expect(p.calls.filter(c => c.method === 'PATCH')).toEqual([{ method: 'PATCH', path: '/api/projects/garden', body: { instructions: 'Short answers.' } }])
    expect(p.el('projectInstructionsStatus').textContent).toBe('Saved — the next turn in this project uses them.')
  })
  it('"Search this project" stands above the tabs, in none of them', async () => {
    const p = page({ hash: '#projects/garden' })
    await p.connect()
    expect(p.el('projectSearch').closest('[data-ppanel]')).toBeNull()
    const inView = p.el('projectView').all()
    expect(inView.indexOf(p.el('projectSearch'))).toBeLessThan(inView.indexOf(p.el('projectTabs')))
  })
})

describe('the two forms open from a button', () => {
  it('New project: closed, opened, closed; what it sends is unchanged, and it closes when the project is made', async () => {
    const p = page({ hash: '#projects' })
    await p.connect()
    expect(p.el('projectNewForm').shown()).toBe(false)
    expect(p.el('projectNewOpen').getAttribute('aria-expanded')).toBe('false')
    await p.press('projectNewOpen')
    expect(p.el('projectNewForm').shown()).toBe(true)
    expect(p.el('projectNewOpen').getAttribute('aria-expanded')).toBe('true')
    expect(p.doc.activeElement).toBe(p.el('projectNewName'))
    await p.press('projectNewOpen')
    expect(p.el('projectNewForm').shown()).toBe(false)

    await p.press('projectNewOpen')
    p.el('projectNewName').value = 'Kitchen shelves'
    p.el('projectNewDesc').value = 'Over the worktop'
    p.el('projectNewInstr').value = 'Oak.'
    p.el('projectNewForm').fire('submit')
    await p.settle()
    expect(p.calls.filter(c => c.method === 'POST')).toEqual([{ method: 'POST', path: '/api/projects', body: { name: 'Kitchen shelves', description: 'Over the worktop', instructions: 'Oak.' } }])
    expect(p.browser.location.hash).toBe('#projects/shelves')
    expect(p.el('projectNewForm').hidden).toBe(true)
    expect(p.el('projectNewOpen').getAttribute('aria-expanded')).toBe('false')
  })
  it('with no project yet the form is open, because the line there says to use it', async () => {
    const p = page({ hash: '#projects' }, { projects: [] })
    await p.connect()
    expect(p.el('projectsList').textContent).toBe('No projects yet — create one with the form.')
    expect(p.el('projectNewForm').shown()).toBe(true)
  })
  it('Add knowledge: closed, opened; what it sends is unchanged, and its answer is seen with the form closed', async () => {
    const p = page({ hash: '#projects/garden' })
    await p.connect()
    await p.press(tab(p, 'knowledge'))
    for (const id of ['knowledgePasteName', 'knowledgePaste', 'knowledgeUpload', 'knowledgeDrop']) expect(p.el(id).shown(), id).toBe(false)
    await p.press('knowledgeAddOpen')
    for (const id of ['knowledgePasteName', 'knowledgePaste', 'knowledgeUpload', 'knowledgeDrop']) expect(p.el(id).shown(), id).toBe(true)
    p.el('knowledgePasteName').value = 'soil.md'
    p.el('knowledgePaste').value = 'Clay over chalk.'
    await p.press(p.doc.querySelector('#knowledgeAdd button')!)
    expect(p.calls.filter(c => c.method === 'POST')).toEqual([{ method: 'POST', path: '/api/projects/garden/knowledge', body: { name: 'soil.md', text: 'Clay over chalk.' } }])
    await p.press('knowledgeAddOpen')
    expect(p.el('knowledgePaste').shown()).toBe(false)
    expect(p.el('knowledgeStatus').shown()).toBe(true)
    expect(p.el('knowledgeStatus').textContent).toContain('Added soil.md')
  })
})

describe('a file dropped on the Knowledge tab', () => {
  const dropped = (types: string[], names: string[]) => {
    const e = { prevented: 0, preventDefault() { e.prevented++ }, dataTransfer: { types, files: names.map(n => new File(['x'], n)) } }
    return e
  }
  it('is taken whether the form is open or not, anywhere on the tab', async () => {
    for (const open of [false, true]) {
      const p = page({ hash: '#projects/garden' })
      await p.connect()
      await p.press(tab(p, 'knowledge'))
      if (open) await p.press('knowledgeAddOpen')
      const over = dropped(['Files'], []), drop = dropped(['Files'], ['soil.md'])
      p.el('tab-projects').fire('dragover', { ...over, target: p.el('knowledgeList'), preventDefault: over.preventDefault })
      expect(over.prevented, 'without this a browser opens the file instead').toBe(1)
      expect(p.el('knowledgePanel').classList.contains('over')).toBe(true)
      p.el('tab-projects').fire('drop', { ...drop, target: p.el('knowledgeList'), preventDefault: drop.preventDefault })
      await p.settle()
      expect(drop.prevented).toBe(1)
      expect(p.el('knowledgePanel').classList.contains('over')).toBe(false)
      expect(p.calls.filter(c => c.method === 'POST')).toEqual([{ method: 'POST', path: '/api/projects/garden/knowledge', body: { name: 'soil.md' } }])
      expect(p.el('knowledgeStatus').textContent).toContain('Added soil.md')
    }
  })
  it('text dragged into a field is the browser\'s, and another tab takes no file', async () => {
    const p = page({ hash: '#projects/garden' })
    await p.connect()
    await p.press(tab(p, 'knowledge'))
    const text = dropped(['text/plain'], [])
    p.el('tab-projects').fire('drop', text)
    expect(text.prevented).toBe(0)
    await p.press(tab(p, 'plan'))
    const file = dropped(['Files'], ['soil.md'])
    p.el('tab-projects').fire('drop', file)
    await p.settle()
    expect(file.prevented).toBe(0)
    expect(p.calls.filter(c => c.method === 'POST')).toEqual([])
  })
})

describe('the menu, while a project is open', () => {
  it('has neither New chat nor chats in the coding chat', async () => {
    const p = page()
    await p.connect()
    for (const id of ['menuNewChat', 'menuChatsHead', 'menuChats']) expect(p.el(id).shown(), id).toBe(false)
    expect(p.el('chatRow').shown()).toBe(true)
    expect(p.calls.some(c => c.path.endsWith('/chats'))).toBe(false)
  })
  it('names the project, lists its chats newest first, and marks the open one; all of it above "Go to"', async () => {
    const p = page()
    await p.connect({ project: OPEN })
    expect(p.el('menuNewChat').shown()).toBe(true)
    expect(p.el('menuNewChat').textContent).toBe('New chat')
    expect(p.el('menuChatsHead').textContent).toBe('Chats in Garden plan')
    expect(wordsOf(p)).toEqual(['Raised beds', 'What to sow <in> March'])
    expect(chatRows(p).map(r => r.querySelector('.sidenote')!.textContent)).toEqual(['open', '2 Dec 2026'])
    expect(chatRows(p).map(r => r.getAttribute('aria-current'))).toEqual(['page', null])
    // The open chat stands once in the menu: its own row gives way to the one in the list.
    expect(p.el('chatRow').shown()).toBe(false)
    expect(p.doc.querySelectorAll('#side .nav[data-screen="chat"]')).toEqual([chatRows(p)[0]])
    const rows = p.el('side').all()
    const goTo = rows.findIndex(r => r.textContent === 'Go to' && r.classList.contains('sec'))
    for (const id of ['menuNewChat', 'menuChatsHead', 'menuChats']) expect(rows.indexOf(p.el(id)), id).toBeLessThan(goTo)
    expect(p.el('codingChatRow').shown()).toBe(true)
  })
  it('the open chat stays named on another screen, and its row leads back to it with nothing sent', async () => {
    const p = page()
    await p.connect({ project: OPEN })
    p.eval("switchTab('notices')")
    await p.settle()
    expect(chatRows(p)[0]!.getAttribute('aria-current')).toBeNull()
    expect(chatRows(p)[0]!.querySelector('.sidenote')!.textContent).toBe('open')
    await p.press(chatRows(p)[0]!)
    expect(p.eval('screenShown()')).toBe('chat')
    expect(chatRows(p)[0]!.getAttribute('aria-current')).toBe('page')
    expect(p.sent).toEqual([])
  })
  it('a press on another chat opens it, and the mark follows', async () => {
    const p = page()
    await p.connect({ project: OPEN })
    await p.press(chatRows(p)[1]!)
    expect(p.confirms).toEqual([])
    expect(p.sent).toEqual([{ type: 'project.open', slug: 'garden', chat: MARCH.file }])
    p.frames({ type: 'project.opened', slug: 'garden', chat: MARCH.file, title: MARCH.title })
    await p.settle()
    expect(chatRows(p).map(r => r.querySelector('.sidenote')!.textContent)).toEqual(['Thu', 'open'])
    expect(p.browser.location.hash).toBe('#projects/garden/chat/c1.jsonl')
  })
  it('New chat does what the project page\'s button does', async () => {
    const p = page()
    await p.connect({ project: OPEN })
    await p.press('menuNewChat')
    expect(p.sent).toEqual([{ type: 'project.open', slug: 'garden' }])
    p.frames({ type: 'project.opened', slug: 'garden', chat: null, title: null })
    await p.settle()
    // It has no name yet, so it stands above the others in the chat's own row.
    expect(p.el('chatRow').shown()).toBe(true)
    expect(p.el('chatRow').textContent).toBe('New chat')
    expect(wordsOf(p)).toEqual(['Raised beds', 'What to sow <in> March'])
  })
  it('while a turn runs both ask first, and a no changes nothing and leaves the menu as it was', async () => {
    const p = page({ wide: false, remote: true })
    await p.connect({ project: OPEN })
    p.frames(RUNNING)
    p.answer.ok = false
    await p.press('menuBtn')
    const at = p.browser.location.hash
    await p.press(chatRows(p)[1]!)
    await p.press('menuNewChat')
    expect(p.confirms).toEqual(['Opening another chat ends the turn that is running. Go on?', 'Starting a new chat ends the turn that is running. Go on?'])
    expect(p.sent).toEqual([])
    expect(p.browser.location.hash).toBe(at)
    expect(p.el('app').classList.contains('drawer')).toBe(true)
    p.answer.ok = true
    await p.press(chatRows(p)[1]!)
    expect(p.confirms).toHaveLength(3)
    expect(p.sent).toEqual([{ type: 'project.open', slug: 'garden', chat: MARCH.file }])
    expect(p.el('app').classList.contains('drawer')).toBe(false)
  })
  it('a card that waits asks too', async () => {
    const p = page()
    await p.connect({ project: OPEN })
    p.frames({ type: 'approval.request', requestId: 'r1', toolName: 'Bash', description: 'ls', input: {}, risk: 'low' })
    p.answer.ok = false
    await p.press(chatRows(p)[1]!)
    expect(p.confirms).toEqual(['Opening another chat ends the turn that is waiting for your answer. Go on?'])
    expect(p.sent).toEqual([])
  })
  it('a new chat joins the list when its first turn has named it', async () => {
    let chats = [BEDS, MARCH]
    const p = page({}, { chats: () => ({ chats }) })
    await p.connect({ project: { slug: 'garden', chat: null, title: null } })
    expect(wordsOf(p)).toHaveLength(2)
    chats = [{ file: 'c3.jsonl', title: 'Compost', createdAt: '2027-01-15T08:00:00.000Z', messages: 2 }, ...chats]
    p.frames({ type: 'project.ingest', slug: 'garden', kind: 'chat', filePath: 'chats/c3.jsonl', indexed: true, chunks: 1 })
    await p.settle()
    expect(wordsOf(p)).toEqual(['Compost', 'Raised beds', 'What to sow <in> March'])
    expect(chatRows(p)[0]!.querySelector('.sidenote')!.textContent).toBe('open')
    expect(p.el('chatRow').shown()).toBe(false)
  })
  it('another project brings its own chats, a late answer for the last one is dropped, and leaving takes them away', async () => {
    let answer: (v: unknown) => void = () => {}
    const p = page({}, { chats: () => new Promise(r => { answer = r }) })
    await p.connect({ project: OPEN })
    p.frames({ type: 'project.opened', slug: 'shelves', chat: 's1.jsonl', title: 'How deep?' })
    await p.settle()
    answer({ chats: [BEDS, MARCH] })
    await p.settle()
    expect(p.el('menuChatsHead').textContent).toBe('Chats in Kitchen shelves')
    expect(wordsOf(p)).toEqual(['How deep?'])
    p.frames({ type: 'project.opened', slug: null, chat: null, title: null })
    await p.settle()
    for (const id of ['menuNewChat', 'menuChatsHead', 'menuChats']) expect(p.el(id).shown(), id).toBe(false)
    expect(p.el('chatRow').textContent).toBe('Coding chat')
    expect(p.el('chatRow').shown()).toBe(true)
  })
  it('a list that could not be read says so, and the open chat keeps its own row', async () => {
    const p = page({}, { chats: () => { throw new Error('gone') } })
    await p.connect({ project: OPEN })
    expect(p.el('menuChats').textContent).toBe('Could not list chats: gone')
    expect(p.el('chatRow').shown()).toBe(true)
    expect(p.el('chatRow').textContent).toBe('Raised beds')
  })
  it('the address is the new chat\'s also when the engine answers before the browser has taken the drawer\'s entry back', async () => {
    const p = page({ wide: false, remote: true })
    await p.connect({ project: OPEN })
    expect(p.browser.location.hash).toBe('#projects/garden/chat/c2.jsonl')
    await p.press('menuBtn')
    p.el('menuNewChat').click()
    p.frames({ type: 'project.opened', slug: 'garden', chat: null, title: null })
    await p.settle()
    expect(p.browser.location.hash).toBe('#chat')
  })
})

describe('when a chat was begun, in a word', () => {
  it('today by its time, this week by its day, else by its date', () => {
    const p = page()
    const now = new Date(2027, 0, 15, 12, 0)
    const when = (d: Date | string) => p.eval(`chatWhen(${JSON.stringify(typeof d === 'string' ? d : d.toISOString())}, new Date(${now.getTime()}))`)
    expect(when(new Date(2027, 0, 15, 8, 5))).toBe('08:05')
    expect(when(new Date(2027, 0, 14, 23, 0))).toBe('Thu')
    expect(when(new Date(2027, 0, 9, 9, 0))).toBe('Sat')
    expect(when(new Date(2027, 0, 8, 9, 0))).toBe('8 Jan')
    expect(when(new Date(2026, 11, 12, 9, 0))).toBe('12 Dec 2026')
    expect(when('')).toBe('')
    expect(when('no date')).toBe('')
  })
})

describe('the look, as far as text says it', () => {
  it('the styles of these screens write no colour out: the values are those of tokens.css', () => {
    const css = ['projects.css', 'inbox.css'].map(f => readFileSync(join(DASHBOARD_PAGE_DIR, 'styles', f), 'utf-8')).join('\n')
    // The phone's Away list still stands in inbox.css, and is another screen's.
    const mine = css.split('\n').filter(l => !/^\.away-/.test(l)).join('\n')
    expect(mine).toContain('.inbox-row')
    expect(mine.match(/:[^;{]*(#[0-9a-fA-F]{3,8}\b|rgba?\()/g)).toBeNull()
  })
})
