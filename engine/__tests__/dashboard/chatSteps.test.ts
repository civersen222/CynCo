/**
 * What CynCo did between two pieces of its answer: one line in plain words, which opens to the steps, and a step to what
 * it did. One code draws a step, whether it arrived live, was replayed after a lost connection, or came from a stored
 * chat, so the same turn folds the same way each time. The page itself runs here (`helpers/runningPage.ts`).
 */
import { describe, expect, it } from 'vitest'
import { dashboardPage } from '../helpers/dashboardPage.js'
import { AT_REST, runPage, type RunningPage } from '../helpers/runningPage.js'

const html = dashboardPage()
const js = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi)].map(m => m[1]).join('\n')
type Step = { kind: 'thinking' | 'tool' | 'diff'; name?: string; file?: string; running?: boolean; failed?: boolean }
let summary: ((s: Step[]) => string) | null = null
function stepSummary(steps: Step[]): string {
  if (!summary) {
    const at = js.indexOf('// ── Steps, folded')
    expect(at, 'the steps have their part').toBeGreaterThan(-1)
    summary = new Function(`${js.slice(at, js.indexOf('// ── End of the steps', at))}\nreturn stepSummary;`)() as (s: Step[]) => string
  }
  return summary(steps)
}

const tool = (name: string, more: Partial<Step> = {}): Step => ({ kind: 'tool', name, ...more })
const start = (toolId: string, toolName: string, input: Record<string, unknown> = {}) => ({ type: 'tool.start', toolId, toolName, input })
const end = (toolId: string, toolName: string, result: unknown = 'ok', isError = false) => ({ type: 'tool.complete', toolId, toolName, result, isError })
const say = (text: string) => ({ type: 'stream.token', text })
const think = (text: string) => ({ type: 'stream.thinking', text })
const DONE = { type: 'message.complete', stopReason: 'end_turn' }

/** The conversation as its reader sees it with everything folded: the owner's words, the answer, and each line of steps. */
const folded = (p: RunningPage): string[] => p.el('chatMessages').children.map(c =>
  c.classList.contains('chat-steps') ? `[${c.querySelector('.steps-words')!.textContent}]` : c.classList.contains('genui-surface') ? '<surface>' : c.textContent)

describe('stepSummary: the folded line', () => {
  it('counts in plain words, in the order things were first done', () => {
    expect(stepSummary([tool('Read'), tool('Read'), tool('Bash'), tool('Read')])).toBe('Read 3 files, ran 1 command')
    expect(stepSummary([tool('Grep'), tool('Read'), tool('Edit'), tool('Bash'), tool('Bash')])).toBe('Searched once, read 1 file, edited 1 file, ran 2 commands')
    expect(stepSummary([tool('Glob'), tool('Grep')])).toBe('Searched 2 times')
    expect(stepSummary([tool('WebSearch'), tool('WebFetch'), tool('Write'), tool('SubAgent'), tool('AskUser')]))
      .toBe('Searched the web once, opened 1 web page, wrote 1 file, started 1 sub-agent, asked 1 question')
  })
  it('names a tool it has no words for, and nothing a map is born with', () => {
    expect(stepSummary([tool('MeasureShelf'), tool('MeasureShelf')])).toBe('Used MeasureShelf 2 times')
    expect(stepSummary([tool('constructor')])).toBe('Used constructor')
    expect(stepSummary([tool('')])).toBe('Used a tool')
  })
  it('one file read twice is one file', () => {
    expect(stepSummary([tool('Read', { file: 'a.md' }), tool('Read', { file: 'a.md' }), tool('Read', { file: 'b.md' })])).toBe('Read 2 files')
  })
  it('says thinking only when nothing else was done, and a change only when no edit says it', () => {
    expect(stepSummary([{ kind: 'thinking' }])).toBe('Thought')
    expect(stepSummary([{ kind: 'thinking' }, tool('Read')])).toBe('Read 1 file')
    expect(stepSummary([tool('Edit'), { kind: 'diff', name: 'modify' }])).toBe('Edited 1 file')
    expect(stepSummary([{ kind: 'diff', name: 'modify' }, { kind: 'diff', name: 'create' }])).toBe('Changed 2 files')
  })
  it('a step under way is not yet done; one that failed is said', () => {
    // Which one it is, and for how long, the status line under it says.
    expect(stepSummary([tool('Read'), tool('Bash', { running: true })])).toBe('Read 1 file')
    expect(stepSummary([tool('Bash', { running: true })])).toBe('1 step under way')
    expect(stepSummary([{ kind: 'thinking' }, tool('Read', { running: true }), tool('Grep', { running: true })])).toBe('2 steps under way')
    expect(stepSummary([tool('Read'), tool('Bash', { failed: true })])).toBe('Read 1 file, ran 1 command, 1 failed')
    expect(stepSummary([])).toBe('')
  })
})

const NOTES = 'C:/sample/garden-plan/knowledge/notes.md'
/** One turn, as the engine streams it. */
const TURN = [
  think('Two beds. '), think('The notes have the sizes.'),
  say('\n\n'), start('t1', 'Read', { file_path: NOTES }), end('t1', 'Read', 'Boards of 2.4 m.'),
  start('t2', 'Grep', { pattern: 'compost' }), end('t2', 'Grep', 'no match', true),
  say('Two beds '), say('fit.'),
  think('Now the count.'), start('t3', 'Bash', { command: 'python boards.py' }), end('t3', 'Bash', '8 8'),
  say('Eight boards.'), DONE,
]
/** The same turn, as the project's chat stores it. */
const STORED = { messages: [
  { role: 'user', content: [{ type: 'text', text: 'How many boards?' }] },
  { role: 'assistant', content: [{ type: 'thinking', thinking: 'Two beds. The notes have the sizes.' }, { type: 'text', text: '\n\n' }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: NOTES } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Boards of 2.4 m.' }] },
  { role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'Grep', input: { pattern: 'compost' } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'no match' }], is_error: true }] },
  { role: 'assistant', content: [{ type: 'text', text: 'Two beds fit.' }, { type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'python boards.py' } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't3', content: '8 8' }] },
  { role: 'assistant', content: [{ type: 'text', text: 'Eight boards.' }] },
] }
const FOLDED = ['[Read 1 file, searched once, 1 failed]', 'Two beds fit.', '[Ran 1 command]', 'Eight boards.']

describe('one way to draw a step', () => {
  const words = (p: RunningPage) => folded(p).filter(l => !/^(How many|Opened|you)/.test(l) && !l.includes('How many boards?'))
  it('live, a turn is its answer with one line between two pieces of it', async () => {
    const p = runPage()
    await p.connect()
    p.frames(...TURN)
    await p.pass(100)
    expect(folded(p)).toEqual(FOLDED)
  })
  it('replayed after a lost connection, cut anywhere, it folds the same', async () => {
    for (let cut = 1; cut < TURN.length; cut++) {
      const p = runPage({ answers: path => (path === '/api/session' ? { ...AT_REST, processing: true } : undefined) })
      await p.connect()
      p.frames(...TURN.slice(0, cut))
      p.drop()
      await p.connect({ resumed: true, missed: TURN.slice(cut) })
      await p.pass(100)
      expect(folded(p), `cut after ${cut}`).toEqual(FOLDED)
    }
  }, 30_000) // a whole page for each cut: near the default five seconds on a busy PC
  it('and so does the stored chat, with each step\'s input and result behind it', async () => {
    const p = runPage()
    await p.connect()
    p.eval(`renderTranscript(${JSON.stringify(STORED)})`)
    expect(words(p)).toEqual(FOLDED)
    const rows = p.doc.querySelectorAll('.chat-tool')
    expect(rows.map(r => [r.children[0]!.textContent, r.children[1]!.textContent])).toEqual([['\u2713', 'Read'], ['\u2717', 'Grep'], ['\u2713', 'Bash']])
    const detail = p.el(rows[1]!.dataset.id + '-detail')
    expect(detail.querySelector('.step-input')!.textContent).toBe('pattern: compost')
    expect(detail.querySelector('.step-result')!.textContent).toBe('no match')
  })
  it('a surface CynCo draws stands under the line of steps it belongs to, in both', async () => {
    const spec = { root: 'c', elements: { c: { type: 'Card', props: { title: 'Beds' }, children: [] } } }
    const live = runPage()
    await live.connect()
    live.frames(start('t1', 'Read'), end('t1', 'Read'),
      // The partial frames come before the call begins.
      { type: 'ui.render', toolId: 'u', surfaceId: 'u', partial: true, spec }, start('u', 'RenderUI', { surface: 'beds', spec }),
      { type: 'ui.render', toolId: 'u', surfaceId: 'beds', partial: false, spec }, end('u', 'RenderUI'), start('t2', 'Bash'), end('t2', 'Bash'), DONE)
    const want = ['[Read 1 file, drew 1 view]', '<surface>', '[Ran 1 command]']
    expect(folded(live)).toEqual(want)
    const stored = runPage()
    await stored.connect()
    stored.eval(`renderTranscript(${JSON.stringify({ messages: [
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'u', name: 'RenderUI', input: { surface: 'beds', spec } }] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: {} }] },
    ] })})`)
    expect(folded(stored).slice(0, 3)).toEqual(want)
  })
})

describe('a line that opens', () => {
  it('to its steps, and a step to its real name, its input, its result and how long it took', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'Bash', { command: 'python boards.py --beds 2', description: 'count <the> boards' }))
    await p.pass(4000)
    p.frames(end('t1', 'Bash', '8 <b>8</b>'))
    const group = p.doc.querySelector('.chat-steps')!
    const line = group.querySelector('.steps-line')!
    expect(line.tagName).toBe('BUTTON')
    expect([line.getAttribute('aria-expanded'), group.querySelector('.steps-list')!.hidden]).toEqual(['false', true])
    await p.press(line)
    expect([line.getAttribute('aria-expanded'), group.querySelector('.steps-list')!.hidden]).toEqual(['true', false])
    const row = group.querySelector('.chat-tool')!
    expect(row.children.slice(0, 4).map(c => c.textContent)).toEqual(['\u2713', 'Bash', 'python boards.py --beds 2', '4 s'])
    const detail = p.el(row.dataset.id + '-detail')
    expect(detail.classList.contains('visible')).toBe(false)
    await p.press(row)
    expect(detail.classList.contains('visible')).toBe(true)
    expect(detail.querySelector('.step-input')!.textContent).toBe('command: python boards.py --beds 2\ndescription: count <the> boards')
    expect(detail.querySelector('.step-result')!.textContent).toBe('8 <b>8</b>')
    expect(detail.querySelectorAll('b')).toHaveLength(0)
    await p.press(row)
    expect(detail.classList.contains('visible')).toBe(false)
  })
  it('a long path is named by its end; the whole of it is in the step', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'Read', { file_path: NOTES }))
    const row = p.doc.querySelector('.chat-tool')!
    expect(row.children[2]!.textContent).toBe('knowledge/notes.md')
    expect(p.el(row.dataset.id + '-detail').textContent).toContain(NOTES)
  })
  it('a search is named by what it looked for, not by where', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'Grep', { pattern: 'compost', path: 'C:/sample/garden-plan/knowledge' }))
    expect(p.doc.querySelector('.chat-tool')!.children[2]!.textContent).toBe('compost')
  })
  it('a change of a file opens to its diff, escaped', async () => {
    const p = runPage()
    await p.connect()
    p.frames(start('t1', 'Edit', { file_path: 'a.html' }), { type: 'file.diff', path: 'a.html', changeType: 'modify',
      hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [{ kind: 'del', text: '<i>one</i>' }, { kind: 'add', text: '<b>two</b>' }] }] }, end('t1', 'Edit'))
    expect(folded(p)).toEqual(['[Edited 1 file]'])
    const row = p.doc.querySelectorAll('.chat-tool')[1]!
    expect(row.textContent).toContain('+1')
    expect(row.textContent).toContain('-1')
    const detail = p.el(row.dataset.id + '-detail')
    expect(detail.classList.contains('visible')).toBe(false)
    await p.press(row)
    expect(detail.classList.contains('visible')).toBe(true)
    expect(detail.textContent).toContain('+<b>two</b>')
    expect(detail.querySelectorAll('b')).toHaveLength(0)
  })
})

describe('reading back is not interrupted', () => {
  /** The conversation's box: 400 px seen of `high`. */
  const box = (p: RunningPage, high: number) => { const s = p.el('chatScroll'); s.clientHeight = 400; s.scrollHeight = high; return s }
  it('new text is followed only while the reader is at the end; otherwise "Latest" shows and brings them back', async () => {
    const p = runPage()
    await p.connect()
    const s = box(p, 1000)
    p.frames(say('one '))
    await p.pass(50)
    expect(s.scrollTop).toBe(1000)
    expect(p.el('chatLatest').shown()).toBe(false)
    s.scrollTop = 200
    s.fire('scroll')
    expect(p.el('chatLatest').shown()).toBe(true)
    box(p, 1400)
    p.frames(say('two'), start('t', 'Bash'), end('t', 'Bash'), think('hm'), { type: 'governance.alert', severity: 'info', source: 'llama-cpp', message: 'x' })
    await p.pass(5000)
    expect(s.scrollTop).toBe(200)
    await p.press('chatLatest')
    expect(s.scrollTop).toBe(1400)
    s.fire('scroll')
    expect(p.el('chatLatest').shown()).toBe(false)
    box(p, 1500)
    p.frames(say('three'))
    await p.pass(50)
    expect(s.scrollTop).toBe(1500)
  })
  it('what is put under an answer when it ends (its links, its sources) is in view too', async () => {
    const p = runPage()
    await p.connect({ project: { slug: 'garden', chat: null, title: null } })
    const s = box(p, 1000)
    p.frames(say('Eight boards.'))
    await p.pass(50)
    box(p, 1100)
    p.frames(DONE)
    expect(p.doc.querySelectorAll('.chat-save-artifact')).toHaveLength(1)
    expect(s.scrollTop).toBe(1100)
    box(p, 1200)
    p.frames({ type: 'project.citations', chat: 'c', turn: 1, citations: [{ n: 1, filePath: 'a.md', heading: '', ordinal: 1 }] })
    expect(s.scrollTop).toBe(1200)
  })
  it('what the owner sends brings the end into view', async () => {
    const p = runPage()
    await p.connect()
    const s = box(p, 2000)
    s.scrollTop = 0
    s.fire('scroll')
    p.type('And now?')
    await p.press('chatSend')
    expect(s.scrollTop).toBe(2000)
  })
  it('no part of the chat pulls the view down by itself', () => {
    // `scrollTop = scrollHeight` is the conversation's own functions' to write (and markdown.js's, for a stand-in with no chat).
    const writes = js.split(/\r?\n/).filter(l => /msgs\.scrollTop = |el\.scrollTop = el\.scrollHeight/.test(l))
    expect(writes).toEqual([])
  })
})

describe('the turns', () => {
  it('the owner\'s are bubbles that keep their line breaks as text; the answer has none', async () => {
    const p = runPage()
    await p.connect()
    p.type('one\n<b>two</b>')
    await p.press('chatSend')
    const bubble = p.doc.querySelector('.chat-msg-user')!
    expect(bubble.querySelector('.bubble')!.textContent).toBe('one\n<b>two</b>')
    expect(bubble.querySelectorAll('b')).toHaveLength(0)
    p.frames(say('**Eight** boards.'))
    await p.pass(50)
    expect(p.doc.querySelector('.chat-msg-assistant')!.innerHTML).toBe('<p><strong>Eight</strong> boards.</p>')
  })
})
