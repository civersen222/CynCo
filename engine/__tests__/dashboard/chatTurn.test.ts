/**
 * The chat's turn: whether one is open, what it is doing, and what the message box offers meanwhile.
 *
 * Until 2026-12-30 the Stop button was shown and hidden by the brain's animation, whose watchdog called the engine idle
 * after three silent minutes: Stop was gone while the engine, which waits up to twenty minutes for a first token, still
 * waited. Whether a turn is open is now state of the chat's own, set by the engine's messages and by /api/session.
 *
 * The page itself runs here (`helpers/runningPage.ts`), on a clock of the test's.
 */
import { describe, expect, it } from 'vitest'
import { dashboardPage } from '../helpers/dashboardPage.js'
import { AT_REST, runPage, type RunningPage } from '../helpers/runningPage.js'

const html = dashboardPage()
const js = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi)].map(m => m[1]).join('\n')
function fnSource(name: string): string {
  const start = js.indexOf(`function ${name}(`)
  expect(start, `function ${name} not found`).toBeGreaterThan(-1)
  const close = /\r?\n\}\r?\n/.exec(js.slice(start))
  expect(close).not.toBeNull()
  return js.slice(start, start + close!.index + close![0].length)
}
/** A pure function of the page, lifted when it is first called: one that is missing fails its own tests only. */
function lift<F extends (...a: any[]) => any>(name: string, needs: string[] = []): F {
  let f: F | null = null
  return ((...a: any[]) => (f ??= new Function(`${[...needs, name].map(fnSource).join('\n')}\nreturn ${name};`)() as F)(...a)) as F
}

const stopShown = (p: RunningPage): boolean => p.el('chatStop').shown()
const sendShown = (p: RunningPage): boolean => p.el('chatSend').shown()
/** The line at the end of the answer, or null when it is not there. */
const status = (p: RunningPage): string | null => {
  const s = p.el('chatStatus')
  return s.shown() ? s.children.filter(c => c.shown()).map(c => c.textContent).filter(Boolean).join(' ') : null
}
const start = (toolId: string, toolName: string, input: Record<string, unknown> = {}) => ({ type: 'tool.start', toolId, toolName, input })
const end = (toolId: string, toolName: string, result = 'ok', isError = false) => ({ type: 'tool.complete', toolId, toolName, result, isError })
const DONE = { type: 'message.complete', stopReason: 'end_turn' }
const MINUTE = 60_000

describe('whether a turn is open', () => {
  it('stays so through twenty silent minutes, and Stop with it; the engine\'s own word ends it (defect 3)', async () => {
    let session: Record<string, unknown> = AT_REST
    const p = runPage({ answers: path => (path === '/api/session' ? session : undefined) })
    await p.connect()
    expect(stopShown(p)).toBe(false)
    p.type('How many boards?')
    session = { ...AT_REST, processing: true }
    await p.press('chatSend')
    expect(p.sent).toEqual([{ type: 'user.message', text: 'How many boards?', cwd: 'C:/code/sample' }])
    expect(stopShown(p)).toBe(true)
    for (let i = 0; i < 20; i++) { await p.pass(MINUTE); expect(stopShown(p), `after ${i + 1} silent minutes`).toBe(true) }
    expect(p.eval('chatTurnRunning()')).toBe(true)
    p.frames(DONE)
    expect(stopShown(p)).toBe(false)
    expect(p.eval('chatTurnRunning()')).toBe(false)
    expect(status(p)).toBeNull()
  })

  it('the line that says the model is waited for stays with it (defect 3)', async () => {
    let silent = 0
    const p = runPage({ answers: path => (path === '/api/session' ? { ...AT_REST, processing: true, modelSilence: { phase: 'first-byte', silentMs: silent, limitMs: 1_200_000, server: 'llama-server' } } : undefined) })
    await p.connect()
    for (let i = 1; i <= 10; i++) { silent = i * MINUTE; await p.pass(MINUTE) }
    expect(status(p)).toMatch(/^Waiting for the model's first token: 10m so far\. The engine ends the request after 20m of silence\.$|^Waiting for the model's first token: 10m \ds so far\. The engine ends the request after 20m of silence\.$/)
    p.frames({ type: 'stream.token', text: 'Eight.' })
    expect(p.el('chatModelWait').shown()).toBe(false)
  })

  it('the brain\'s animation has no say: it neither shows nor hides Stop, and holds no timer', async () => {
    const p = runPage()
    await p.connect()
    p.eval('brainViz.setActive(true)')
    expect(stopShown(p)).toBe(false)
    p.frames({ type: 'stream.token', text: 'x' })
    p.eval('brainViz.setActive(false)')
    expect(stopShown(p)).toBe(true)
    const viz = js.slice(js.indexOf('var brainViz ='), js.indexOf('return { init: init, setActive: setActive }'))
    expect(viz).not.toContain('setTimeout')
    expect(viz).not.toContain('showChatStop')
  })

  it('a page loaded while a turn runs learns it from /api/session', async () => {
    const p = runPage({ answers: path => (path === '/api/session' ? { ...AT_REST, processing: true } : undefined) })
    await p.connect()
    expect(stopShown(p)).toBe(true)
    expect(status(p)).toBe('Working')
  })

  it('...and at the desk for how long, by the PC\'s own clock; off it no number is said, for the phone has a clock of its own', async () => {
    for (const remote of [false, true]) {
      const p: RunningPage = runPage({ remote, answers: path => (path === '/api/session' ? { ...AT_REST, processing: true, activity: [{ kind: 'request', since: 5 }, { kind: 'turn', since: 1_800_000_000_000 - 9000 }] } : undefined) })
      await p.connect()
      p.eval("switchTab('chat')")
      expect(status(p), remote ? 'phone' : 'desk').toBe(remote ? 'Working' : 'Working, 9 s')
    }
  })

  it('a turn the engine twice says is not running is over, though its end was never heard; once is not enough', async () => {
    let session: Record<string, unknown> = AT_REST
    const p = runPage({ answers: path => (path === '/api/session' ? session : undefined) })
    await p.connect()
    p.type('hello')
    await p.press('chatSend')
    await p.pass(5000) // asked once: the engine may not have begun yet
    expect(stopShown(p)).toBe(true)
    session = { ...AT_REST, processing: true }
    await p.pass(5000)
    session = AT_REST
    await p.pass(5000)
    expect(stopShown(p)).toBe(true)
    await p.pass(5000)
    expect(stopShown(p)).toBe(false)
  })
})

describe('the message box', () => {
  const composerState = lift<(o: { running: boolean; text: string; connected: boolean }) => { send: boolean; stop: boolean; hint: string }>('composerState')
  it('Send, or Stop while a turn runs, and Send beside Stop once something is typed', () => {
    const c = (running: boolean, text: string) => { const s = composerState({ running, text, connected: true }); return [s.send, s.stop] }
    expect(c(false, '')).toEqual([true, false])
    expect(c(false, 'hello')).toEqual([true, false])
    expect(c(true, '')).toEqual([false, true])
    expect(c(true, '  \n')).toEqual([false, true])
    expect(c(true, 'hello')).toEqual([true, true])
  })
  it('says why a press on Send would leave the text in the box, and nothing when it would send', () => {
    const hint = (running: boolean, text: string, connected: boolean) => composerState({ running, text, connected }).hint
    expect(hint(false, 'hello', true)).toBe('')
    expect(hint(true, 'hello', true)).toBe('A turn is still running. Press Stop, or wait for it to finish.')
    expect(hint(true, '/cancel', true)).toBe('') // a workflow command goes while a turn runs
    expect(hint(true, '/etc/hosts says what?', true)).not.toBe('')
    expect(hint(false, 'hello', false)).toMatch(/^Not connected/)
    expect(hint(true, '/plan x', false)).toMatch(/^Not connected/)
  })
  it('follows the typing and the turn, and an ordinary message meanwhile stays with today\'s sentence', async () => {
    const p = runPage()
    await p.connect()
    expect([sendShown(p), stopShown(p)]).toEqual([true, false])
    p.frames(start('t', 'Bash', { command: 'npm test' }))
    expect([sendShown(p), stopShown(p)]).toEqual([false, true])
    p.type('And the soil?')
    expect([sendShown(p), stopShown(p)]).toEqual([true, true])
    await p.press('chatSend')
    expect(p.sent).toEqual([])
    expect(p.el('chatInput').value).toBe('And the soil?')
    expect(p.log().at(-1)).toBe('A turn is still running. Press Stop, or wait for it to finish.')
    p.type('/cancel')
    await p.press('chatSend')
    expect(p.sent).toEqual([{ type: 'command', command: '/cancel', args: '' }])
    expect([sendShown(p), stopShown(p)]).toEqual([false, true])
    p.frames(end('t', 'Bash'), DONE)
    expect([sendShown(p), stopShown(p)]).toEqual([true, false])
  })
  it('grows with its text at the width it has once Send stands beside Stop, and goes back when the text has gone', async () => {
    const p = runPage()
    await p.connect()
    const input = p.el('chatInput')
    // A field that is narrower while both buttons show, as in a browser.
    Object.defineProperty(input, 'scrollHeight', { get: () => (input.value === '' ? 44 : p.el('chatSend').shown() && p.el('chatStop').shown() ? 116 : 92) })
    p.type('two lines or three')
    expect(input.style.height).toBe('92px')
    p.frames(start('t', 'Bash'))
    expect(input.style.height).toBe('116px')
    p.type('')
    p.type('again')
    expect(input.style.height).toBe('116px')
    p.frames(end('t', 'Bash'), DONE)
    await p.press('chatSend')
    expect(input.style.height).toBe('44px')
  })
  it('Enter sends at a keyboard and Shift+Enter does not; on a touch screen neither does', async () => {
    for (const touch of [false, true]) {
      const p = runPage({ touch })
      await p.connect()
      p.type('one')
      p.el('chatInput').fire('keydown', { key: 'Enter', shiftKey: true })
      expect(p.sent).toEqual([])
      p.el('chatInput').fire('keydown', { key: 'Enter', shiftKey: false })
      expect(p.sent.map(f => f.text)).toEqual(touch ? [] : ['one'])
    }
  })
  it('the field can shrink and holds no width of its own, so Stop fits at 360 px (defect 1)', () => {
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!
    const rule = (sel: string) => { const i = style.indexOf(`\n${sel} {`); expect(i, sel).toBeGreaterThan(-1); return style.slice(i, style.indexOf('}', i)).replace(/\s+/g, ' ') }
    expect(rule('.chat-input')).toMatch(/flex: 1 1 0/)
    expect(rule('.chat-input')).toMatch(/[ ;]width: 0/)
    expect(style).toMatch(/\.chat-input,[^{]*\{ min-width: 0; \}/)
    // The box: three round buttons of a fixed size, 4 px between, 4 px round them, 10 px beside: at 360 px the field keeps 180.
    expect(rule('.round')).toMatch(/flex: none/)
    const size = Number(/ width: (\d+)px/.exec(rule('.round'))![1])
    expect(360 - 2 * 10 - 2 - 2 * 4 - 3 * (size + 4)).toBeGreaterThanOrEqual(180)
  })
})

describe('nothing is drawn as sent while not connected (defect 2)', () => {
  it('a message stays in the box, and the top bar says why', async () => {
    const p = runPage()
    await p.connect()
    p.drop()
    const before = p.log()
    p.type('How deep should the compost be?')
    await p.press('chatSend')
    expect(p.sent).toEqual([])
    expect(p.log()).toEqual(before)
    expect(p.el('chatInput').value).toBe('How deep should the compost be?')
    expect(p.el('reconnectBanner').classList.contains('visible')).toBe(true)
    expect(p.el('reconnectBanner').textContent).toBe('Reconnecting to engine... Your message stays in the box.')
    expect(stopShown(p)).toBe(false)
    await p.connect()
    expect(p.el('reconnectBanner').classList.contains('visible')).toBe(false)
    expect(p.el('reconnectBanner').textContent).toBe('Reconnecting to engine...')
    await p.press('chatSend')
    expect(p.sent.map(f => f.text)).toEqual(['How deep should the compost be?'])
    expect(p.el('chatInput').value).toBe('')
  })
  it('a workflow command as well: "Sent command" is written of one that was sent', async () => {
    const p = runPage()
    await p.connect()
    p.drop()
    p.type('/plan two raised beds')
    await p.press('chatSend')
    expect(p.log().join('\n')).not.toContain('Sent command')
    expect(p.el('chatInput').value).toBe('/plan two raised beds')
    await p.connect()
    await p.press('chatSend')
    expect(p.sent).toEqual([{ type: 'command', command: '/plan', args: 'two raised beds' }])
    expect(p.log().at(-1)).toBe('Sent command: /plan two raised beds')
  })
  it('before the first connection too', async () => {
    const p = runPage()
    p.type('hello')
    await p.press('chatSend')
    expect(p.log()).toEqual([])
    expect(p.el('chatInput').value).toBe('hello')
    expect(p.el('reconnectBanner').classList.contains('visible')).toBe(true)
  })
  it('an approval pressed then is not shown as given: the card stays', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t', 'Bash'), { type: 'approval.request', requestId: 'a1', toolName: 'Bash', description: 'Bash\n  command: ls', risk: 'low' })
    p.drop()
    await p.press(p.doc.querySelector('.ap-yes')!)
    expect(p.sent).toEqual([])
    expect(p.doc.querySelectorAll('.chat-approval:not(.resolved)')).toHaveLength(1)
    expect(p.log().at(-1)).toContain('the answer was not sent')
  })
})

describe('the status line', () => {
  type Turn = Record<string, unknown>
  const statusLine = lift<(t: Turn, now: number) => string | null>('statusLine', ['spanWords'])
  const T: Turn = { open: true, tool: null, thinkingSince: null, writing: false, waiting: null, since: null }
  it('says what CynCo is doing, and for how long when that is known', () => {
    expect(statusLine({ ...T, open: false }, 5000)).toBeNull()
    expect(statusLine({ ...T, tool: { name: 'Bash', startedAt: 1000 } }, 13_400)).toBe('Running Bash, 12 s')
    expect(statusLine({ ...T, tool: { name: 'Bash', startedAt: 1000 } }, 1400)).toBe('Running Bash')
    expect(statusLine({ ...T, tool: { name: 'Bash', startedAt: null } }, 13_400)).toBe('Running Bash')
    expect(statusLine({ ...T, thinkingSince: 1000 }, 9000)).toBe('Thinking, 8 s')
    expect(statusLine({ ...T, thinkingSince: 1000 }, 81_000)).toBe('Thinking, 1m 20s')
    expect(statusLine({ ...T, writing: true }, 9000)).toBe('Writing')
    expect(statusLine(T, 9000)).toBe('Working')
    expect(statusLine({ ...T, waiting: 'approval', tool: { name: 'Bash', startedAt: 0 } }, 9000)).toBe('Waiting for your approval')
    expect(statusLine({ ...T, waiting: 'question' }, 9000)).toBe('Waiting for your answer')
  })
  it('counts while a tool runs, in the line and on the open step (defect 4)', async () => {
    const p = runPage({ answers: path => (path === '/api/session' ? { ...AT_REST, processing: true } : undefined) })
    await p.connect()
    p.frames(start('t1', 'Bash', { command: 'npm test' }))
    const took = () => p.doc.querySelector('.chat-tool')!.children[3]!.textContent
    await p.pass(12_000)
    expect(status(p)).toBe('Running Bash, 12 s')
    expect(took()).toBe('12 s')
    await p.pass(1000)
    expect([status(p), took()]).toEqual(['Running Bash, 13 s', '13 s'])
    p.frames(end('t1', 'Bash'))
    expect(took()).toBe('13 s')
    await p.pass(3000)
    expect(took()).toBe('13 s')
    expect(status(p)).toBe('Thinking, 3 s')
  })
  it('a step that began while the page was away is running, with no number; one that ended meanwhile gets none either', async () => {
    const p = runPage({ answers: path => (path === '/api/session' ? { ...AT_REST, processing: true } : undefined) })
    await p.connect()
    p.frames(start('t1', 'Read', { file_path: 'a.md' }))
    p.drop()
    await p.connect({ resumed: true, missed: [end('t1', 'Read'), start('t2', 'Bash', { command: 'npm test' })] })
    await p.pass(8000)
    expect(status(p)).toBe('Running Bash')
    expect(p.doc.querySelectorAll('.chat-tool').map(r => r.children[3]!.textContent)).toEqual(['', 'running'])
    p.frames(end('t2', 'Bash'))
    expect(p.doc.querySelectorAll('.chat-tool')[1]!.children[3]!.textContent).toBe('')
  })
  it('one that ran across a short loss of the connection keeps its count', async () => {
    const p = runPage({ answers: path => (path === '/api/session' ? { ...AT_REST, processing: true } : undefined) })
    await p.connect()
    p.frames(start('t1', 'Bash'))
    await p.pass(10_000)
    p.drop()
    await p.connect({ resumed: true })
    expect(status(p)).toMatch(/^Running Bash, 4\d s$/) // ten seconds, and the thirty the reconnect took
  })
  it('a turn that ends with a step still open leaves nothing counting', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'Bash'))
    await p.pass(2000)
    p.frames({ ...DONE, stopReason: 'aborted' })
    const row = p.doc.querySelector('.chat-tool')!
    const after = row.textContent
    await p.pass(5000)
    expect(row.textContent).toBe(after)
    expect(after).not.toContain('running')
    expect(status(p)).toBeNull()
  })
})

describe('Stop', () => {
  it('says what happens: the model\'s answer is ended, and a running command with it (defect 7, F201)', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'Bash'))
    await p.press('chatStop')
    expect(p.sent).toEqual([{ type: 'abort' }])
    expect(p.log().at(-1)).toBe("Stop requested. CynCo ends the model's answer, and a command that is running with it.")
    expect(js).not.toContain('a tool already running finishes first')
  })
})

describe('a fault of the model server is said in the chat (defect 5)', () => {
  const alertChatLine = lift<(e: unknown) => string | null>('alertChatLine')
  it('when it is critical or high; an ordinary one from elsewhere stays on Governance', () => {
    const alert = (severity: string, source: string) => alertChatLine({ type: 'governance.alert', severity, source, message: 'llama-server did not start' })
    expect(alert('critical', 'llama-cpp')).toBe('model server: llama-server did not start')
    expect(alert('high', 'llama-cpp')).toBe('model server: llama-server did not start')
    expect(alert('low', 'llama-cpp')).toBeNull()
    expect(alert('critical', 'vsm')).toBeNull()
  })
  it('as a line of the conversation, marked as a fault and written as text', async () => {
    const p = runPage()
    await p.connect()
    p.frames({ type: 'governance.alert', severity: 'critical', source: 'llama-cpp', message: 'refused: <b>out</b> of memory' })
    const line = p.el('chatMessages').lastElementChild!
    expect(line.textContent).toBe('model server: refused: <b>out</b> of memory')
    expect(line.classList.contains('bad')).toBe(true)
    expect(line.children).toHaveLength(0)
  })
})

describe('the brain in the top bar', () => {
  /** The page's own animation on a canvas that counts what is drawn. */
  function brain(reduce: boolean) {
    let drawn = 0
    const queue: (() => void)[] = []
    const ctx = new Proxy({}, { get: (_t, k) => (k === 'fillText' ? () => { drawn++ } : () => {}), set: () => true })
    const canvas = { getContext: () => ctx, clientWidth: 40, clientHeight: 30, width: 0, height: 0 }
    const window = { devicePixelRatio: 1, addEventListener() {}, matchMedia: () => ({ matches: reduce, addEventListener() {} }) }
    const at = js.indexOf('var brainViz =')
    const viz = new Function('document', 'window', 'requestAnimationFrame', js.slice(at, js.indexOf('})();', at) + 5) + '\nreturn brainViz;')(
      { getElementById: (id: string) => (id === 'brainCanvas' ? canvas : null) }, window, (f: () => void) => { queue.push(f); return queue.length })
    viz.init()
    const run = (n: number) => { for (let i = 0; i < n && queue.length; i++) queue.shift()!() }
    return { viz, run, waiting: () => queue.length, drawn: () => drawn }
  }
  it('moves while a turn runs, and stands still when none does', () => {
    const b = brain(false)
    b.run(400)
    expect(b.waiting()).toBe(0)
    expect(b.drawn()).toBeGreaterThan(0)
    b.viz.setActive(true)
    const before = b.drawn()
    b.run(50)
    expect(b.drawn()).toBeGreaterThan(before + 40)
    expect(b.waiting()).toBe(1)
    b.viz.setActive(false)
    b.run(1000)
    expect(b.waiting()).toBe(0)
  })
  it('never moves for a reader who asked for less motion: one still picture a change', () => {
    const b = brain(true)
    b.viz.setActive(true)
    b.viz.setActive(true)
    b.viz.setActive(false)
    expect(b.waiting()).toBe(0)
    expect(b.drawn()).toBeGreaterThanOrEqual(2)
    expect(b.drawn()).toBeLessThanOrEqual(4)
  })
})
