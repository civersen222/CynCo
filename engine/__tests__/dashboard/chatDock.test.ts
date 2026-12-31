/**
 * A decision the engine waits for stands docked above the message box until it is answered, whatever the conversation does
 * behind it (design of 2026-12-30, 7.4). It used to be a row of the conversation and scrolled away. What closes a card, and
 * in which words, is as before (`approvalCard.test.ts`, `askCard.test.ts`). The page itself runs here.
 */
import { describe, expect, it } from 'vitest'
import { AT_REST, runPage, type RunningPage } from '../helpers/runningPage.js'

const start = (toolId: string, toolName: string) => ({ type: 'tool.start', toolId, toolName, input: { command: 'python list.py' } })
const end = (toolId: string, toolName: string, result: string, isError = false) => ({ type: 'tool.complete', toolId, toolName, result, isError })
const approval = (requestId: string, command = 'python list.py > boards.csv') => ({ type: 'approval.request', requestId, toolName: 'Bash', description: `Bash\n  command: ${command}\n  description: Write the list`, risk: 'high' })
const question = (requestId: string) => ({ type: 'ask.request', requestId, question: 'Two boards high, or three?', options: ['Two', 'Three'] })

const docked = (p: RunningPage) => p.el('chatDock').querySelectorAll('.chat-approval')
const seen = (p: RunningPage) => docked(p).filter(c => c.shown())
const lastLine = (p: RunningPage) => p.el('chatMessages').lastElementChild!
const status = (p: RunningPage) => p.el('chatStatusText').textContent

describe('a card is docked', () => {
  it('above the message box, outside the conversation, and stays there while the conversation goes on', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'Bash'), approval('a1'))
    expect(docked(p)).toHaveLength(1)
    expect(p.el('chatMessages').querySelectorAll('.chat-approval')).toHaveLength(0)
    expect(p.el('chatDock').nextElementSibling!.id).toBe('chatComposer')
    p.frames({ type: 'stream.token', text: 'more' }, { type: 'governance.alert', severity: 'info', source: 'llama-cpp', message: 'x' })
    expect(seen(p)).toHaveLength(1)
    expect(status(p)).toBe('Waiting for your approval')
    expect(p.el('chatStop').shown()).toBe(true)
  })
  it('approved: the answer goes out, the card goes, and one line stays where it happened, as text', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'Bash'), approval('a1', 'echo "<b>x</b>"'))
    await p.press(p.doc.querySelector('.ap-yes')!)
    expect(p.sent).toEqual([{ type: 'approval.response', requestId: 'a1', approved: true }])
    expect(docked(p)).toHaveLength(0)
    expect(lastLine(p).classList.contains('chat-mark')).toBe(true)
    expect(lastLine(p).textContent).toBe('Approved: Bash echo "<b>x</b>"')
    expect(lastLine(p).querySelectorAll('b')).toHaveLength(0)
    expect(status(p)).toBe('Running Bash') // the wait for the answer is no part of its time
    await p.pass(3000)
    expect(status(p)).toBe('Running Bash, 3 s')
  })
  it('denied: said so', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'Bash'), approval('a1'))
    await p.press(p.doc.querySelector('.ap-no')!)
    expect(p.sent).toEqual([{ type: 'approval.response', requestId: 'a1', approved: false }])
    expect(lastLine(p).textContent).toBe('Denied: Bash python list.py > boards.csv')
  })
  it('a question keeps its choices and its own text field; the answer is written where it was given', async () => {
    for (const how of ['choice', 'typed']) {
      const p = runPage()
      await p.connect()
      p.frames(start('t1', 'AskUser'), question('q1'))
      expect(status(p)).toBe('Waiting for your answer')
      const card = docked(p)[0]!
      expect(card.classList.contains('chat-ask')).toBe(true)
      if (how === 'choice') await p.press(card.querySelectorAll('.ap-opt')[1]!)
      else { card.querySelector('.ask-input')!.value = 'Four <i>please</i>'; await p.press(card.querySelector('.ask-send')!) }
      const answer = how === 'choice' ? 'Three' : 'Four <i>please</i>'
      expect(p.sent).toEqual([{ type: 'ask.answer', requestId: 'q1', answer }])
      expect(docked(p)).toHaveLength(0)
      expect(lastLine(p).textContent).toBe('You answered: ' + answer)
      expect(lastLine(p).children).toHaveLength(0)
    }
  })
  it('one card a request: the engine\'s list and then its message draw one', async () => {
    const pending = [{ kind: 'approval', requestId: 'a1', toolName: 'Bash', description: 'Bash\n  command: x', risk: 'low' }]
    const p = runPage({ answers: path => (path === '/api/session' ? { ...AT_REST, processing: true, pending } : undefined) })
    await p.connect()
    p.frames(approval('a1'))
    expect(docked(p)).toHaveLength(1)
    expect(docked(p)[0]!.querySelector('.ap-count')!.shown()).toBe(false)
  })
  it('more than one: the oldest first, and which of how many', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'Bash'), approval('a1', 'first'), approval('a2', 'second'))
    expect(seen(p).map(c => c.dataset.req)).toEqual(['a1'])
    expect(seen(p)[0]!.querySelector('.ap-count')!.textContent).toBe('1 of 2')
    await p.press(seen(p)[0]!.querySelector('.ap-yes')!)
    expect(seen(p).map(c => c.dataset.req)).toEqual(['a2'])
    expect(seen(p)[0]!.querySelector('.ap-count')!.shown()).toBe(false)
  })
})

describe('a card the engine answered itself', () => {
  it('closes with today\'s words, in the conversation', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'Bash'), approval('a1'), end('t1', 'Bash', "Not run: Bash waited 5 minutes for the user's approval and nobody answered.", true))
    expect(docked(p)).toHaveLength(0)
    expect(lastLine(p).textContent).toBe("Bash: answered without this page: Not run: Bash waited 5 minutes for the user's approval and nobody answered.")
    p.frames(start('t2', 'AskUser'), question('q1'), end('t2', 'AskUser', 'Question withdrawn before the user answered (the turn was stopped).', true))
    expect(docked(p)).toHaveLength(0)
    expect(lastLine(p).textContent).toBe('withdrawn — Question withdrawn before the user answered (the turn was stopped).')
  })
  it('one answered elsewhere while this page was away closes when the engine no longer waits for it', async () => {
    let pending: unknown[] = []
    const p = runPage({ answers: path => (path === '/api/session' ? { ...AT_REST, processing: true, pending } : undefined) })
    await p.connect()
    p.frames(start('t1', 'Bash'), approval('a1'))
    p.drop()
    pending = [{ kind: 'approval', requestId: 'a2', toolName: 'Bash', description: 'Bash\n  command: next', risk: 'low' }]
    await p.connect({ resumed: true })
    expect(docked(p).map(c => c.dataset.req)).toEqual(['a2'])
    expect(p.log().some(l => l === 'Bash: answered without this page')).toBe(true)
  })
  it('one still open is docked once on a new connection, from /api/session', async () => {
    const pending = [{ kind: 'approval', requestId: 'a1', toolName: 'Bash', description: 'Bash\n  command: x', risk: 'low' }]
    const p = runPage({ answers: path => (path === '/api/session' ? { ...AT_REST, processing: true, pending } : undefined) })
    await p.connect()
    expect(docked(p)).toHaveLength(1)
    p.drop()
    await p.connect({ resumed: true })
    expect(docked(p)).toHaveLength(1)
    // Answered, and the same connection's older news still lists it: not asked again.
    await p.press(p.doc.querySelector('.ap-yes')!)
    p.eval(`replayPendingDecisions(${JSON.stringify(pending)})`)
    expect(docked(p)).toHaveLength(0)
    // On a new connection the engine still waits for it: the answer was lost, and it is asked again.
    p.drop()
    await p.connect({ resumed: true })
    expect(docked(p)).toHaveLength(1)
  })
  it('one that is open when the engine says that no turn runs and nothing waits closes, on the connect it came on too', async () => {
    // Stop: the engine ends the turn and this page hears no end of it; it asks /api/session a moment later.
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'Bash'), approval('a1'))
    await p.press('chatStop')
    await p.pass(1600)
    expect(docked(p)).toHaveLength(0)
    expect(p.log()).toContain('Bash: answered without this page')
    expect(p.el('chatStop').shown()).toBe(false)
  })
  it('and so when the engine has said it twice to a page that waits', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'AskUser'), question('q1'))
    await p.pass(12_000)
    expect(p.eval('chatTurnRunning()')).toBe(false)
    expect(docked(p)).toHaveLength(0)
    expect(p.log()).toContain('The question was answered without this page')
  })
  it('one the engine still waits for stays, though it says that no turn runs', async () => {
    const pending = [{ kind: 'approval', requestId: 'a1', toolName: 'Bash', description: 'Bash\n  command: x', risk: 'low' }]
    const p = runPage({ answers: path => (path === '/api/session' ? { ...AT_REST, processing: false, pending } : undefined) })
    await p.connect()
    await p.pass(12_000)
    expect(docked(p)).toHaveLength(1)
  })
  it('a card of a conversation that was left goes with it', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'Bash'), approval('a1'), { type: 'replay.state', reason: 'reset', epoch: 'e-9', seq: 0, off: 0, replayed: 0, resumed: false, gap: false })
    expect(docked(p)).toHaveLength(0)
    expect(p.eval('chatTurnRunning()')).toBe(false)
  })
})

describe('it cannot be missed', () => {
  it('on another screen the pill shows, and leads to it', async () => {
    const p = runPage()
    await p.connect()
    p.eval("switchTab('notices')")
    p.frames(start('t1', 'Bash'), approval('a1'))
    expect(p.el('needsYou').hidden).toBe(false)
    expect(seen(p)).toHaveLength(1) // docked, for when the chat is next seen
    await p.press('needsYou')
    expect(p.eval('screenShown()')).toBe('chat')
    expect(p.el('needsYou').hidden).toBe(true)
  })
  it('a sheet or the drawer open over the chat on a narrow window makes way for it', async () => {
    for (const over of ['chatNameBtn', 'plusBtn', 'menuBtn']) {
      const p = runPage()
      await p.connect()
      await p.press(over)
      expect(p.el('app').classList.contains('has-sheet') || p.el('app').classList.contains('drawer'), over).toBe(true)
      p.frames(start('t1', 'Bash'), approval('a1'))
      await p.settle()
      expect(p.el('app').classList.contains('has-sheet') || p.el('app').classList.contains('drawer'), over).toBe(false)
    }
  })
  it('at the desk too: the plus panel and the chat\'s sheet make way for it', async () => {
    for (const [over, id] of [['plusBtn', 'plusSheet'], ['chatNameBtn', 'chatSheet']] as const) {
      const p = runPage({ wide: true, bar: true })
      await p.connect()
      await p.press(over)
      expect(p.el(id).shown(), over).toBe(true)
      p.frames(start('t1', 'Bash'), approval('a1'))
      await p.settle()
      expect(p.el(id).shown(), over).toBe(false)
      expect(p.el('rightbar').shown(), 'the bar beside the conversation is not over the card').toBe(true)
    }
  })
  it('an enlarged picture makes way for it, and so does the sheet under that', async () => {
    for (const under of [null, 'plusBtn']) for (const wide of [false, true]) {
      const p = runPage({ wide, bar: wide })
      await p.connect()
      if (under) await p.press(under)
      p.eval("genuiImages[genuiImageId('garden', 'k1')] = { url: 'blob:x' }; genuiOpenLightbox('garden', 'k1', 'Raised beds', '')")
      p.frames(start('t1', 'AskUser'), question('q1'))
      await p.settle()
      expect(p.doc.querySelectorAll('.genui-lightbox')).toHaveLength(0)
      expect(p.el('plusSheet').shown()).toBe(false)
      expect(p.eval('frameState.pushed || frameState.backing'), 'no history entry is left for it').toBe(false)
    }
  })
  it('the bar that lies over the conversation makes way for one drawn from /api/session, at once', async () => {
    const pending = [{ kind: 'approval', requestId: 'a1', toolName: 'Bash', description: 'Bash\n  command: x', risk: 'low' }]
    const p = runPage({ wide: true, bar: false })
    await p.connect()
    await p.press('topAction')
    expect(p.el('rightbar').shown()).toBe(true)
    // What a reconnect does with the engine's answer. No message of the engine follows it that would redraw the bar.
    p.eval(`applyRunState(${JSON.stringify({ processing: true, pending })})`)
    expect(docked(p)).toHaveLength(1)
    expect(p.el('rightbar').shown()).toBe(false)
  })
  it('on another screen what is open there stays: the pill leads to the card', async () => {
    const p = runPage({ wide: true, bar: true })
    await p.connect()
    p.eval("switchTab('notices')")
    await p.press('topAction')
    p.frames(start('t1', 'Bash'), approval('a1'))
    expect(p.el('aboutSheet').shown()).toBe(true)
    expect(p.el('needsYou').shown()).toBe(true)
  })
  it('its buttons are 48 px high, it gives the conversation\'s place away first, and scrolls inside itself', async () => {
    const { dashboardPage } = await import('../helpers/dashboardPage.js')
    const style = /<style>([\s\S]*?)<\/style>/.exec(dashboardPage())![1]!
    const rule = (sel: string) => { const i = style.indexOf(`\n${sel} {`); expect(i, sel).toBeGreaterThan(-1); return style.slice(i, style.indexOf('}', i)).replace(/\s+/g, ' ') }
    expect(rule('.chat-approval button')).toContain('min-height: 48px')
    expect(rule('.chat-dock')).toContain('flex: 0 1 auto')
    expect(rule('.chat-dock')).toContain('min-height: 0')
    expect(rule('.chat-scroll')).toContain('flex: 1 1 0')
    expect(rule('.chat-approval')).toContain('overflow-y: auto')
    expect(rule('.chat-composer')).toContain('flex: none')
  })
})
