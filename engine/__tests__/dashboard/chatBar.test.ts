/**
 * The bar beside the chat: what CynCo set out to do, its sub-agents, what the chat produced, the context (design of
 * 2026-12-30, 7.7), and the line in the chat when a workflow starts, changes phase or ends (7.8 item 6).
 *
 * Until then the page had no `case` for the sub-agents' messages nor for `workflow.status`: the engine sent them to every
 * page and every page dropped them. Four pure functions first, then the page itself, running (`helpers/runningPage.ts`).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { dashboardPage } from '../helpers/dashboardPage.js'
import { AT_REST, runPage, type El, type PageOptions, type RunningPage } from '../helpers/runningPage.js'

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

const STATUS = [
  'Contract: A list of boards', 'Source: inferred by the engine from the request — approximate.', 'Brief: Count the boards.', 'Enforcement rounds: 0', '',
  '  0. [PASS] The sizes were read — sizes.pdf', '  1. [FAIL] The list is written', '  2. [SKIP] It is printed', '  3. [    ] The soil is given in [m3]', '',
  'Summary: 1 passed, 1 failed, 1 skipped, 1 pending', 'Complete: NO',
].join('\n')

describe('contractRows: what CynCo set out to do', () => {
  const contractRows = lift<(s: unknown) => { mark: string; text: string }[]>('contractRows')
  it('is the contract\'s lines with their marks, as the engine writes them', () => {
    expect(contractRows(STATUS)).toEqual([
      { mark: 'ok', text: 'The sizes were read — sizes.pdf' }, { mark: 'bad', text: 'The list is written' },
      { mark: 'skip', text: 'It is printed' }, { mark: '', text: 'The soil is given in [m3]' },
    ])
  })
  it('is empty when there is no contract, or one with no lines', () => {
    for (const s of [null, undefined, '', 'No active contract.', 'Contract: x\n\nSummary: 0 passed, 0 failed, 0 skipped, 0 pending', 7]) expect(contractRows(s)).toEqual([])
  })
})

const spawned = (agentId: string, persona = 'scout', task = 'Find the notes about drainage') => ({ type: 'subagent.spawned', agentId, persona, task })
const stepped = (agentId: string, toolName: string, status = 'success', preview = '') => ({ type: 'subagent.tool', agentId, toolName, status, preview })
const completed = (agentId: string, success = true, turns = 3, tokensUsed = 5120, output = 'Gravel.') => ({ type: 'subagent.complete', agentId, success, output, turns, tokensUsed })

describe('subAgentRows', () => {
  type Row = Record<string, unknown>
  const subAgentRows = lift<(m: Row[], now: number) => Row[]>('subAgentRows')
  it('one that runs: its role, its task, its last finished step, how many so far, and for how long', () => {
    expect(subAgentRows([{ ...spawned('a'), at: 1000 }], 1000)).toEqual([{ id: 'a', role: 'scout', task: 'Find the notes about drainage', state: 'running', steps: 0, last: null, lastFailed: false, preview: '', ranMs: 0 }])
    expect(subAgentRows([{ ...spawned('a'), at: 1000 }, { ...stepped('a', 'Grep'), at: 2000 }, { ...stepped('a', 'Read', 'error', 'not there'), at: 3000 }], 81_000)[0])
      .toMatchObject({ state: 'running', steps: 2, last: 'Read', lastFailed: true, preview: 'not there', ranMs: 80_000 })
  })
  it('one that ended: how, in how many turns and tokens; a stopped one arrives as success false', () => {
    const rows = subAgentRows([{ ...spawned('a'), at: 0 }, { ...spawned('b', 'reviewer', 'Check it'), at: 0 }, { ...completed('a'), at: 5 }, { ...completed('b', false, 1, 900, '(no output)'), at: 6 }], 9)
    expect(rows.map(r => [r.id, r.role, r.state, r.turns, r.tokens, r.ranMs])).toEqual([['a', 'scout', 'done', 3, 5120, null], ['b', 'reviewer', 'failed', 1, 900, null]])
  })
  it('one the page never heard start: what is known of it, and no time', () => {
    expect(subAgentRows([{ ...stepped('x', 'Grep'), at: 50 }], 99)).toMatchObject([{ id: 'x', role: '', task: '', state: 'running', steps: 1, last: 'Grep', ranMs: null }])
    expect(subAgentRows([{ ...completed('y'), at: 50 }], 99)).toMatchObject([{ id: 'y', state: 'done', turns: 3 }])
  })
  it('one whose start was replayed has no known time, and the same message twice is one agent', () => {
    expect(subAgentRows([{ ...spawned('a'), at: null }, { ...spawned('a'), at: 7000 }], 9000)).toMatchObject([{ id: 'a', ranMs: null }])
  })
  it('a message with no agent, and an id that is a word every object knows', () => {
    expect(subAgentRows([{ type: 'subagent.tool', toolName: 'Read', at: 1 }], 2)).toEqual([])
    expect(subAgentRows([{ ...spawned('constructor'), at: 1 }], 2)).toHaveLength(1)
  })
})

describe('producedRows: what the chat made', () => {
  type Row = { mark: string; name: string; full: string; words: string; adds: number | null; dels: number | null; at: unknown }
  const producedRows = lift<(s: Record<string, unknown>[]) => Row[]>('producedRows', ['producedBy'])
  const tool = (name: string, input: unknown, at: string, more: Record<string, unknown> = {}) => ({ kind: 'tool', name, input, running: false, failed: false, at, ...more })
  const diff = (file: string, adds: number, dels: number, at: string, name = 'modify') => ({ kind: 'diff', name, file, adds, dels, at })
  const said = (rows: Row[]) => rows.map(r => [r.name, r.words, r.adds, r.dels, r.at])

  it('a file once, however often it was changed, with its line counts, at the last change', () => {
    expect(said(producedRows([
      { kind: 'thinking' }, tool('Read', { file_path: 'C:\\p\\notes.md' }, 'r'),
      tool('Write', { file_path: 'C:\\p\\src\\list.md', content: 'x' }, 'w'), diff('C:\\p\\src\\list.md', 18, 0, 'dw', 'create'),
      tool('Edit', { file_path: 'C:\\p\\src\\list.md' }, 'e'), diff('C:\\p\\src\\list.md', 2, 1, 'de'),
      tool('Edit', { file_path: '/p/other.ts' }, 'o'), diff('/p/other.ts', 1, 1, 'do'),
      tool('Edit', { file_path: '/p/other.ts' }, 'o2'), diff('/p/other.ts', 1, 0, 'do2'),
    ]))).toEqual([['src/list.md', 'written, then edited', 20, 1, 'e'], ['p/other.ts', 'edited 2 times', 2, 1, 'o2']])
  })
  it('no count when one of the changes came without (a stored chat), rather than a wrong one', () => {
    expect(said(producedRows([tool('Write', { file_path: 'a.md' }, 'w')]))).toEqual([['a.md', 'written', null, null, 'w']])
    expect(said(producedRows([tool('Edit', { file_path: 'a.md' }, 'stored'), tool('Edit', { file_path: 'a.md' }, 'live'), diff('a.md', 5, 0, 'd')]))).toEqual([['a.md', 'edited 2 times', null, null, 'live']])
  })
  it('not what runs still, what failed, nor what nobody heard the end of; the engine sends a diff for a failed edit too', () => {
    expect(producedRows([
      tool('Write', { file_path: 'a.md' }, 'a', { running: true }), tool('Edit', { file_path: 'b.md' }, 'b', { failed: true }), diff('b.md', 1, 1, 'db'),
      tool('Write', { file_path: 'c.md' }, 'c', { unseen: true }), tool('SaveArtifact', { name: 'd' }, 'd', { failed: true }),
    ])).toEqual([])
    // Good, then failed: the failed one's counts are nobody's.
    expect(said(producedRows([tool('Edit', { file_path: 'b.md' }, 'one'), diff('b.md', 3, 0, 'd1'), tool('Edit', { file_path: 'b.md' }, 'two', { failed: true }), diff('b.md', 9, 9, 'd2')]))).toEqual([['b.md', 'edited', 3, 0, 'one']])
  })
  it('a change whose own step this page did not see is in the conversation, and so in the list', () => {
    expect(said(producedRows([diff('a.md', 4, 0, 'd', 'create'), diff('b.md', 1, 2, 'e')]))).toEqual([['a.md', 'written', 4, 0, 'd'], ['b.md', 'edited', 1, 2, 'e']])
  })
  it('the other ways to change a file: many at once, a function, a notebook, a patch (one that was only tried is none)', () => {
    const patch = '--- a/src/x.ts\n+++ b/src/x.ts\n@@ -1 +1 @@\n-a\n+b\n--- a/gone.ts\n+++ /dev/null\n--- /dev/null\n+++ b/new.ts\t2026\n'
    expect(producedRows([
      tool('MultiEdit', { edits: [{ file_path: 'a.ts' }, { file_path: 'b.ts' }, { file_path: 'a.ts' }] }, 1),
      tool('ReplaceFunction', { file_path: 'c.ts' }, 2), tool('NotebookEdit', { notebook_path: 'n.ipynb' }, 3), tool('ApplyPatch', { patch }, 4), tool('ApplyPatch', { patch: '+++ b/no.ts', check: true }, 5),
    ] as any).map(r => [r.name, r.words, r.at])).toEqual([['a.ts', 'edited', 1], ['b.ts', 'edited', 1], ['c.ts', 'edited', 2], ['n.ipynb', 'edited', 3], ['src/x.ts', 'edited', 4], ['new.ts', 'edited', 4]])
  })
  it('what was saved to the project', () => {
    expect(producedRows([
      tool('SaveArtifact', { name: 'Board list', content: 'x' }, 1), tool('SaveArtifact', { name: 'Board list', content: 'y' }, 2),
      tool('AddToKnowledge', { path: 'artifacts/plan.md' }, 3), tool('AddToKnowledge', { url: 'https://example.org/soil', name: 'soil' }, 4),
    ] as any).map(r => [r.name, r.words, r.at])).toEqual([['Board list', 'saved to artifacts 2 times', 2], ['artifacts/plan.md', 'added to knowledge', 3], ['soil', 'added to knowledge', 4]])
  })
  it('pictures and 3D models that were made, and not a view, a look or a measure', () => {
    const spec = { root: 'c', elements: { c: { type: 'Card' }, p: { type: 'Image', props: { prompt: 'two beds from above', alt: 'The two beds' } }, q: { type: 'Image', props: { src: 'images/a.png', alt: 'An old one' } }, m: { type: 'Model3D', props: { src: 'models/a.stl' } } } }
    expect(producedRows([
      tool('RenderUI', { spec }, 1), tool('RenderUI', { spec: { root: 't', elements: { t: { type: 'Table' } } } }, 2),
      tool('MakePictures', { action: 'start', name: 'Beds in June', prompts: [{ prompt: 'a', takes: 3 }, { prompt: 'b' }] }, 3), tool('MakePictures', { action: 'status', batch: 'b-1' }, 4),
      tool('MakeModel', { file: 'models/wall-hook.scad' }, 5), tool('MakeModel', { file: 'models/wall-hook.scad', slice: true }, 6),
      tool('MakeModel', { file: 'models/bought.stl' }, 7), tool('MakeModel', { image: 'images/robot.png', height: 60, name: 'robot' }, 8), tool('LookAt', { path: 'images/a.png' }, 9),
    ] as any).map(r => [r.name, r.words, r.at])).toEqual([
      ['The two beds', 'picture', 1], ['Beds in June', '4 pictures asked for', 3], ['wall-hook', '3D model, built 2 times', 6], ['robot', '3D model, built', 8],
    ])
  })
  it('an input that is not what the tool says it takes makes nothing, and throws nothing', () => {
    for (const input of [null, undefined, 'text', 7, [], {}, { file_path: 7, path: null, edits: 'x', name: {}, spec: 'x', patch: 4, action: 'start', prompts: 'x' }, { edits: [null, 4] }, { spec: { elements: { a: null, b: { type: 'Image' } } } }]) {
      for (const name of ['Write', 'MultiEdit', 'ApplyPatch', 'NotebookEdit', 'SaveArtifact', 'AddToKnowledge', 'RenderUI', 'MakeModel', 'constructor']) expect(producedRows([tool(name, input, 'x')]), `${name} ${JSON.stringify(input)}`).toEqual([])
    }
  })
})

describe('contextRow: the numbers of Governance', () => {
  const contextRow = lift<(c: unknown, g: unknown) => { pct: number | null; level: string; words: string } | null>('contextRow')
  it('says what is used, of how much, what is left, and the speed', () => {
    expect(contextRow({ utilization: 0.38, estimatedTokens: 49_800, contextLength: 131_072 }, { tokPerSec: 61 }))
      .toEqual({ pct: 38, level: '', words: `${(49_800).toLocaleString()} of ${(131_072).toLocaleString()} tokens (38%), ${(81_272).toLocaleString()} left · 61.0 tok/s` })
    expect(contextRow({ utilization: 0.7, estimatedTokens: 7, contextLength: 10 }, null)).toMatchObject({ pct: 70, level: 'warn' })
    expect(contextRow({ utilization: 0.9, estimatedTokens: 9, contextLength: 10 }, null)).toMatchObject({ pct: 90, level: 'critical' })
  })
  it('one without the other, and nothing without both', () => {
    expect(contextRow(null, { tokPerSec: 61 })).toEqual({ pct: null, level: '', words: '61.0 tok/s' })
    expect(contextRow(null, { tokPerSec: 0 })).toBeNull()
    expect(contextRow(null, null)).toBeNull()
    expect(contextRow({}, {})).toBeNull()
  })
})

const flow = (phase: string | null, workflow: string | null = 'tdd', displayName: string | null = 'Test-Driven Development') => ({ type: 'workflow.status', active: phase !== null, workflow: phase === null ? null : workflow, phase, displayName: phase === null ? null : displayName })
const OVER = flow(null)

describe('workflowLine: said only when the state changes', () => {
  const workflowLine = lift<(b: unknown, a: unknown) => string | null>('workflowLine')
  it('a start, a phase, an end', () => {
    expect(workflowLine(null, flow('write_test'))).toBe('Workflow started: Test-Driven Development. Phase: write_test.')
    expect(workflowLine(OVER, flow('write_test'))).toBe('Workflow started: Test-Driven Development. Phase: write_test.')
    expect(workflowLine(flow('write_test'), flow('implement'))).toBe('Phase: implement.')
    expect(workflowLine(flow('implement'), OVER)).toBe('Workflow ended.')
    expect(workflowLine(flow('gather'), flow('gather', 'debug', 'Systematic Debugging'))).toBe('Workflow started: Systematic Debugging. Phase: gather.')
  })
  it('nothing when the same comes twice, or when none was known to run', () => {
    expect(workflowLine(flow('implement'), flow('implement'))).toBeNull()
    expect(workflowLine(OVER, OVER)).toBeNull()
    expect(workflowLine(null, OVER)).toBeNull()
  })
  it('names it by its other name when it has no display name, and leaves out a phase it does not know', () => {
    expect(workflowLine(null, flow('x', 'tdd', null))).toBe('Workflow started: tdd. Phase: x.')
    expect(workflowLine(null, { active: true, workflow: null, phase: null, displayName: null })).toBe('Workflow started.')
    expect(workflowLine(flow('x'), { active: true, workflow: 'tdd', phase: null, displayName: null })).toBeNull()
  })
})

// ── The page itself ──

const page = (opts: PageOptions = {}, session: Record<string, unknown> = {}, contract: string | null = null): RunningPage => runPage({
  wide: true, bar: true, ...opts,
  answers: (path, init) => opts.answers?.(path, init) ?? (path === '/api/session' ? { ...AT_REST, ...session } : path === '/api/contracts' ? (contract ? { active: true, status: contract } : null) : undefined),
})
/** The bar's parts that are drawn: each heading with its count, and its rows in words. */
const parts = (p: RunningPage): Record<string, string[]> => Object.fromEntries(p.el('rightbar').querySelectorAll('.rb-part').filter(s => s.shown())
  .map(s => [s.querySelector('.rb-h')!.children.map(c => c.textContent).filter(Boolean).join(' | '), s.querySelectorAll('.rb-row').map(r => r.textContent)]))
const made = (p: RunningPage): El[] => p.el('rightbar').querySelectorAll('button.rb-row')
const start = (toolId: string, toolName: string, input: Record<string, unknown>) => ({ type: 'tool.start', toolId, toolName, input })
const end = (toolId: string, toolName: string, isError = false) => ({ type: 'tool.complete', toolId, toolName, result: 'ok', isError })
const change = (path: string, ...lines: string[]) => ({ type: 'file.diff', path, changeType: 'modify', hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: lines.map(l => ({ kind: l[0] === '+' ? 'add' : 'del', text: l.slice(1) })) }] })
const EDIT = [start('t1', 'Edit', { file_path: '/p/src/list.md' }), end('t1', 'Edit'), change('/p/src/list.md', '+a', '+b', '-c')]
const CHAT = { slug: 'garden-plan', chat: 'beds.jsonl', title: 'Beds' }
const OTHER = { slug: 'garden-plan', chat: 'soil.jsonl', title: 'Soil' }
const STORED = { messages: [
  { role: 'user', content: [{ type: 'text', text: 'Write the list' }] },
  { role: 'assistant', content: [{ type: 'text', text: 'Now.' }, { type: 'tool_use', id: 's1', name: 'Edit', input: { file_path: '/p/src/list.md' } }, { type: 'tool_use', id: 's2', name: 'SaveArtifact', input: { name: 'Boards', content: 'x' } }, { type: 'tool_use', id: 's3', name: 'Write', input: { file_path: '/p/no.md' } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 's1', content: 'ok' }, { type: 'tool_result', tool_use_id: 's2', content: 'ok' }, { type: 'tool_result', tool_use_id: 's3', content: 'refused', is_error: true }] },
] }
const stored = (path: string): unknown => (/chats\/beds/.test(path) ? STORED : /chats\/soil/.test(path) ? { messages: [{ role: 'user', content: [{ type: 'text', text: 'Soil?' }] }] } : undefined)

describe('the bar', () => {
  it('stands beside the conversation, says in one line that there is nothing, and draws no empty part', async () => {
    const p = page()
    await p.connect()
    p.eval('render()')
    expect(p.el('rightbar').parentNode!.children.map(c => c.className.split(' ')[0])).toEqual(['chat-container', 'rightbar'])
    expect(p.el('rightbar').shown()).toBe(true)
    expect(parts(p)).toEqual({})
    expect(p.el('barEmpty').shown()).toBe(true)
  })

  it('in the coding chat, all four parts as the engine\'s messages arrive', async () => {
    const p = page({}, {}, STATUS)
    await p.connect()
    p.frames({ type: 'governance.status', tokPerSec: 61 }, { type: 'context.status', utilization: 0.38, estimatedTokens: 380, contextLength: 1000 }, spawned('a'), stepped('a', 'Grep'), spawned('b', 'reviewer', 'Check it'), completed('b'), ...EDIT)
    await p.settle()
    await p.pass(80_000)
    expect(parts(p)).toEqual({
      'What CynCo set out to do | 1 of 4': ['✓The sizes were read — sizes.pdf', '✗The list is written', '–It is printed', '◌The soil is given in [m3]'],
      'Sub-agents | 1 running': ['◌ScoutFind the notes about drainagelast step: Grep · 1 step so far1m 20s', '✓ReviewerCheck itfinished in 3 turns · 5,120 tokensdone'],
      'Produced in this chat | 1': ['±src/list.mdedited · +2 −1'],
      'Context': ['380 of 1,000 tokens (38%), 620 left · 61.0 tok/s'],
    })
    expect(p.el('barEmpty').shown()).toBe(false)
  })

  it('after a reload in the coding chat: the contract and the numbers the engine still tells, and no sub-agent nor anything made', async () => {
    const p = page({ answers: path => (path === '/api/governance' ? { status: 'ok', tokPerSec: 50 } : undefined) }, { turns: 3, contextUsed: 16_384, processing: true }, STATUS)
    await p.connect()
    await p.pass(100)
    expect(Object.keys(parts(p))).toEqual(['What CynCo set out to do | 1 of 4', 'Context'])
    expect(parts(p).Context).toEqual([`${(16_384).toLocaleString()} of ${(65_536).toLocaleString()} tokens (25%), ${(49_152).toLocaleString()} left · 50.0 tok/s`])
  })

  it('a sub-agent heard of late: replayed after a lost connection it is running with no number, and one never heard start is drawn', async () => {
    const p = page()
    await p.connect()
    p.drop()
    await p.connect({ resumed: true, missed: [spawned('a'), stepped('z', 'Read', 'error', 'no such file')] })
    await p.pass(5000)
    expect(Object.values(parts(p))[0]).toEqual(['◌ScoutFind the notes about drainageno step finished yetrunning', '◌Sub-agentlast step: Read, which failed · 1 step so farrunning'])
    p.frames(completed('a', false, 1, 900, 'SubAgent error: the model went away'))
    expect(Object.values(parts(p))[0]![0]).toBe('✗ScoutFind the notes about drainageended without success after 1 turn · 900 tokensSubAgent error: the model went awayended')
  })

  it('the clock of the sub-agents runs only while one does', async () => {
    const p = page()
    await p.connect()
    p.frames(spawned('a'))
    expect(p.eval('chatBar.timer !== null')).toBe(true)
    p.frames(completed('a'))
    expect(p.eval('chatBar.timer')).toBeNull()
  })

  it('what the model and its tools wrote is text, wherever it lands', async () => {
    const bad = '<img src=x onerror=alert(1)>"\''
    const p = page({}, {}, `Contract: ${bad}\n\n  0. [PASS] ${bad}`)
    await p.connect()
    p.frames({ type: 'governance.status' }, spawned('a', bad, bad), stepped('a', bad, 'error', bad), completed(bad, false, 1, 1, bad), start('t', 'SaveArtifact', { name: bad }), end('t', 'SaveArtifact'), start('u', 'Write', { file_path: bad }), end('u', 'Write'), flow(bad, bad, bad))
    await p.settle()
    expect(p.el('rightbar').querySelectorAll('img')).toEqual([])
    expect(p.el('plusSheet').querySelectorAll('img')).toEqual([])
    expect(p.el('chatMessages').querySelectorAll('img')).toEqual([])
    expect(p.el('rightbar').textContent).toContain(bad)
  })
})

describe('"Produced in this chat"', () => {
  it('is the same live, replayed, and from a stored chat, which has no line counts', async () => {
    const live = page()
    await live.connect()
    live.frames(EDIT[0]!)
    expect(made(live)).toEqual([]) // under way: not made yet
    live.frames(EDIT[1]!, EDIT[2]!, start('t2', 'SaveArtifact', { name: 'Boards', content: 'x' }), end('t2', 'SaveArtifact'))
    const replayed = page({}, { processing: true })
    await replayed.connect()
    replayed.frames(EDIT[0]!)
    replayed.drop()
    await replayed.connect({ resumed: true, missed: [EDIT[1]!, EDIT[2]!, start('t2', 'SaveArtifact', { name: 'Boards', content: 'x' }), end('t2', 'SaveArtifact')] })
    expect(made(live).map(r => r.textContent)).toEqual(['±src/list.mdedited · +2 −1', '▤Boardssaved to artifacts'])
    expect(made(replayed).map(r => r.textContent)).toEqual(made(live).map(r => r.textContent))
    const reopened = page({ answers: stored }, { project: CHAT })
    await reopened.connect({ project: CHAT })
    await reopened.pass(0)
    expect(made(reopened).map(r => r.textContent)).toEqual(['±src/list.mdedited', '▤Boardssaved to artifacts'])
    // No contract and no sub-agent in a project chat: those parts are not drawn, and nothing asks what kind of chat it is.
    expect(Object.keys(parts(reopened))).toEqual(['Produced in this chat | 2'])
  })

  it('a press brings the conversation to the step: its line is opened, and the end is no longer followed', async () => {
    const p = page()
    await p.connect()
    p.frames(...EDIT, { type: 'stream.token', text: 'Done.' })
    const row = p.el('chatMessages').querySelectorAll('.chat-tool')[0]!
    let shownAt: unknown = null
    ;(row as any).scrollIntoView = (o: unknown) => { shownAt = o }
    expect(row.shown()).toBe(false)
    await p.press(made(p)[0]!)
    expect(row.shown()).toBe(true)
    expect(row.parentNode!.parentNode!.querySelector('.steps-line')!.getAttribute('aria-expanded')).toBe('true')
    expect(shownAt).toEqual({ block: 'center' })
    expect(p.doc.activeElement).toBe(row)
  })

  it('a step whose turn ended before its result came is not said to have made anything', async () => {
    const p = page()
    await p.connect()
    p.frames(start('t', 'Write', { file_path: '/p/a.md' }), { type: 'message.complete', stopReason: 'aborted' })
    expect(made(p)).toEqual([])
  })
})

describe('another conversation empties the bar', () => {
  it('opened from this page: nothing of the one before stays, and what the stored chat shows fills it again', async () => {
    const p = page({ answers: stored }, { project: OTHER })
    await p.connect({ project: OTHER })
    p.frames({ type: 'context.status', utilization: 0.5, estimatedTokens: 500, contextLength: 1000 }, spawned('a'), ...EDIT)
    expect(Object.keys(parts(p))).toHaveLength(3)
    p.eval("openProjectChat('garden-plan', 'beds.jsonl')")
    await p.pass(0)
    expect(made(p)).toEqual([]) // cleared with the pane
    await p.pass(0)
    expect(made(p).map(r => r.textContent)).toEqual(['±src/list.mdedited', '▤Boardssaved to artifacts']) // and drawn with it the pane, before the engine has answered
    p.frames({ type: 'replay.state', reason: 'reset', epoch: 'e-9', seq: 0, off: 0 }, { type: 'project.opened', ...CHAT })
    await p.settle()
    expect(parts(p)).toEqual({ 'Produced in this chat | 2': ['±src/list.mdedited', '▤Boardssaved to artifacts'] })
    p.frames({ type: 'context.status', utilization: 0.1, estimatedTokens: 100, contextLength: 1000 })
    expect(Object.keys(parts(p))).toEqual(['Produced in this chat | 2', 'Context'])
  })

  it('opened elsewhere, with nothing made in it: the list goes with the conversation', async () => {
    const p = page({ answers: stored }, { project: CHAT })
    await p.connect({ project: CHAT })
    await p.pass(0)
    expect(made(p)).toHaveLength(2)
    p.frames({ type: 'replay.state', reason: 'reset', epoch: 'e-9', seq: 0, off: 0 }, { type: 'project.opened', ...OTHER })
    await p.settle()
    await p.pass(0)
    expect(parts(p)).toEqual({})
    expect(p.el('barEmpty').shown()).toBe(true)
  })

  it('the contract of the conversation that was left is not this one\'s, though the page still holds its text; the same words later are', async () => {
    let contract: string | null = STATUS
    const p = page({ answers: path => (path === '/api/contracts' && contract ? { active: true, status: contract } : undefined) })
    await p.connect()
    p.frames({ type: 'governance.status' })
    await p.settle()
    expect(Object.keys(parts(p))).toEqual(['What CynCo set out to do | 1 of 4'])
    p.frames({ type: 'replay.state', reason: 'reset', epoch: 'e-9', seq: 0, off: 0 }, { type: 'project.opened', slug: null, chat: null, title: null })
    expect(p.eval('state.contract')).toBe(STATUS)
    expect(parts(p)).toEqual({})
    contract = null
    p.frames({ type: 'governance.status' })
    await p.settle()
    contract = STATUS
    p.frames({ type: 'governance.status' })
    await p.settle()
    expect(Object.keys(parts(p))).toEqual(['What CynCo set out to do | 1 of 4'])
  })

  it('an engine that is another one now has no workflow and no sub-agent of the last; a change of chat leaves the workflow running, as the engine does', async () => {
    const p = page()
    await p.connect()
    p.frames(flow('write_test'), spawned('a'))
    p.frames({ type: 'replay.state', reason: 'reset', epoch: 'e-9', seq: 0, off: 0 }, { type: 'project.opened', slug: null, chat: null, title: null })
    expect(parts(p)).toEqual({})
    expect(p.el('chatCancelWorkflow').textContent).toContain('Test-Driven Development')
    p.frames({ type: 'replay.state', reason: 'connect', epoch: 'other-0', seq: 0, off: 0, resumed: false }, { type: 'config.updated' })
    expect(p.el('chatCancelWorkflow').textContent).toBe('Cancel workflow')
  })
})

describe('where the bar stands', () => {
  it('from 1200 px it is open, and the top bar\'s button hides and shows it', async () => {
    const p = page()
    await p.connect()
    const button = p.el('topAction')
    expect(button.shown()).toBe(true)
    expect(button.getAttribute('aria-label')).toBe('What this chat set out to do, and made')
    expect(button.getAttribute('aria-expanded')).toBe('true')
    await p.press(button)
    expect(p.el('rightbar').shown()).toBe(false)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    await p.press(button)
    expect(p.el('rightbar').shown()).toBe(true)
  })

  it('under it, at the desk and on a phone, it is closed; the button opens it over the conversation, and Escape and Back close it', async () => {
    for (const opts of [{ wide: true, bar: false }, { wide: false, bar: false, remote: true, hash: '#chat' }]) {
      const p = page(opts)
      await p.connect()
      expect(p.eval('screenShown()')).toBe('chat')
      expect(p.el('rightbar').shown()).toBe(false)
      await p.press('topAction')
      expect(p.el('rightbar').shown()).toBe(true)
      expect(p.eval('frameState.sheet')).toBe('rightbar')
      p.eval("onFrameKey({ key: 'Escape', preventDefault: function() {} })")
      await p.settle()
      expect(p.el('rightbar').shown()).toBe(false)
      await p.press('topAction')
      p.browser.history.back()
      await p.settle()
      expect(p.el('rightbar').shown()).toBe(false)
    }
  })

  it('a press on an entry closes it when it lies over the conversation', async () => {
    const p = page({ bar: false })
    await p.connect()
    p.frames(...EDIT)
    await p.press('topAction')
    await p.press(made(p)[0]!)
    expect(p.el('rightbar').shown()).toBe(false)
    expect(p.doc.activeElement).toBe(p.el('chatMessages').querySelectorAll('.chat-tool')[0])
  })

  it('a decision that comes while it lies over the conversation closes it: nothing covers the card\'s buttons', async () => {
    const p = page({ bar: false })
    await p.connect()
    await p.press('topAction')
    p.frames({ type: 'approval.request', requestId: 'r1', toolName: 'Bash', description: 'Bash\n  command: ls', risk: 'high' })
    expect(p.el('rightbar').shown()).toBe(false)
    await p.press('topAction') // the owner may look all the same
    p.frames({ type: 'stream.token', text: 'x' })
    expect(p.el('rightbar').shown()).toBe(true)
  })

  it('on another screen the button is that screen\'s own: the explanation, or none', async () => {
    const p = page()
    await p.connect()
    p.eval("switchTab('notices')")
    const button = p.el('topAction')
    expect(button.shown()).toBe(true)
    expect(button.getAttribute('aria-label')).toBe('About this screen')
    expect(button.getAttribute('aria-expanded')).toBeNull()
    await p.press(button)
    expect(p.el('aboutSheet').shown()).toBe(true)
    p.eval("switchTab('governance')")
    expect(button.shown()).toBe(false)
    p.eval("switchTab('chat')")
    expect(button.getAttribute('aria-label')).toBe('What this chat set out to do, and made')
  })
})

describe('a workflow is said in the chat (defect 6)', () => {
  const said = (p: RunningPage) => p.log().filter(l => /^(Workflow|Phase)/.test(l))
  it('once a change, whatever is sent twice, and the plus sheet names it', async () => {
    const p = page()
    await p.connect()
    expect(p.el('chatCancelWorkflow').textContent).toBe('Cancel workflow')
    p.frames(flow('write_test'), flow('write_test'))
    expect(p.el('chatCancelWorkflow').textContent).toBe('Cancel workflow: Test-Driven Development, phase write_test')
    p.frames(flow('implement'), flow('implement'), OVER, OVER)
    expect(said(p)).toEqual(['Workflow started: Test-Driven Development. Phase: write_test.', 'Phase: implement.', 'Workflow ended.'])
    expect(p.el('chatCancelWorkflow').textContent).toBe('Cancel workflow')
  })
  it('one that changed while the page was away is said when it is back', async () => {
    const p = page()
    await p.connect()
    p.frames(flow('write_test'))
    p.drop()
    await p.connect({ resumed: true, missed: [flow('implement')] })
    expect(said(p)).toEqual(['Workflow started: Test-Driven Development. Phase: write_test.', 'Phase: implement.'])
  })

  it('engine/main.ts sends the start by a slash command to the dashboard as well, and nothing beside it', () => {
    // The file starts an engine when imported, so this is a pin on its text.
    const main = readFileSync('engine/main.ts', 'utf-8').replace(/\r\n/g, '\n')
    const from = main.indexOf('loop.startWorkflow(wf)')
    expect(from).toBeGreaterThan(-1)
    const block = main.slice(from, main.indexOf('const task = args.trim()', from))
    const message = "{ type: 'workflow.status', active: true, workflow: wf.name, phase: wf.initialPhase, displayName: wf.displayName }"
    expect(block).toContain(`wsServer.emit(${message})`)
    expect([...block.matchAll(/dashboardServer\?\.broadcast\((.*)\)/g)].map(m => m[1])).toEqual([message])
    // A cancel is told to every page by the loop itself.
    const cancel = main.slice(main.indexOf("case '/cancel': {"), main.indexOf("case '/agent':"))
    expect(cancel).toContain('loop.cancelWorkflow()')
    expect(cancel).not.toContain('dashboardServer')
  })
})
