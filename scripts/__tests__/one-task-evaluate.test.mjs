// What the one-task container check demands and what it compares (scripts/one-task/evaluate.mjs), fed hand-made
// records: a run that did everything right, and then one thing wrong at a time, each failing the one rule that
// names it and no other.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { compareWithBaseline, evaluate, summaryMarkdown } from '../one-task/evaluate.mjs'
import { parseProcess, runCommand } from '../one-task/container-check.mjs'

const KEY = 'dummy-key'
const TASK = 'Make the file.'

const chat = (messages, more = {}) => ({
  listener: 'meter', method: 'POST', path: '/v1/chat/completions', bearer: 'the key', answered: 'scripted', step: 0, ...more,
  body: {
    model: 'm', temperature: 1, max_tokens: 100, stream: true,
    tools: [{ function: { name: 'Write' } }, { function: { name: 'Bash' } }], messages, ...more.body,
  },
})
const user = (content) => ({ role: 'user', content })
const event = (at, e) => ({ type: 'event', at: new Date(at).toISOString(), event: e })

/** A run that broke nothing. */
const good = () => ({
  requests: [
    { listener: 'meter', method: 'GET', path: '/v1/models', bearer: 'the key', body: null, answered: 'not found' },
    { listener: 'meter', method: 'GET', path: '/props', bearer: 'the key', body: null, answered: 'not found' },
    chat([user(`${TASK}\n---\nYou are alone.`)]),
    chat([user(`${TASK}\n---\nYou are alone.`), { role: 'assistant', content: '' }, { role: 'tool', content: 'ok' }]),
  ],
  transcript: [
    { type: 'one-task.start', at: new Date(0).toISOString() },
    event(1000, { type: 'tool.start', toolId: 'call_step_3', toolName: 'Bash', input: {} }),
    event(1200, { type: 'tool.complete', toolId: 'call_step_3', toolName: 'Bash', result: 'ok' }),
    { type: 'one-task.end', at: new Date(2000).toISOString(), exitCode: 0, reason: null },
  ],
  folder: { 'notes.txt': 'rose\r\n', 'answer.txt': 'rose' },
  expected: { 'notes.txt': 'rose\n', 'answer.txt': 'rose\n' },
  leftover: [], background: 'sleep 300', backgroundStep: 3,
  exitCode: 0, stdout: 'working\nfinished\n', stderr: '', key: KEY, task: TASK,
})
const broken = (change) => { const run = good(); change(run); return evaluate(run).must.filter(m => !m.ok) }
const EXIT = 'the command exits 0'
const TRANSCRIPT = 'the transcript has its start and its end, and the end says 0'
const FOLDER = 'the task\'s folder holds the seeded and the scripted files and nothing else'
const KEYED = 'every chat request carries the key'
const METER = 'the meter is asked for chat completions and, at the start, for what it serves, and for nothing else'
const OUTPUT = 'no line of the output holds the key'

describe('what must hold', () => {
  it('a run that did everything right breaks nothing, and every rule was looked at', () => {
    expect(evaluate(good()).must).toEqual([EXIT, TRANSCRIPT, FOLDER, KEYED, METER, OUTPUT].map(name => ({ name, ok: true, fault: null })))
  })

  const cases = [
    ['an exit code that is not 0', r => { r.exitCode = 1 }, EXIT, 'it exited 1'],
    ['a run ended by a signal', r => { r.exitCode = null }, EXIT, 'by a signal'],
    ['no transcript at all', r => { r.transcript = [] }, TRANSCRIPT, 'no one-task.start line'],
    ['a transcript with no end', r => { r.transcript.pop() }, TRANSCRIPT, 'no one-task.end line'],
    ['an end that says the run did not finish', r => { Object.assign(r.transcript.at(-1), { exitCode: 1, reason: 'HALTED' }) }, TRANSCRIPT, 'exit code 1: HALTED'],
    ['a file of CynCo\'s in the task\'s folder', r => { r.folder['.cynco-debug.json'] = '{}' }, FOLDER, '.cynco-debug.json is not one of'],
    ['an empty folder left in it', r => { r.folder['.cynco/'] = '' }, FOLDER, '.cynco/ is not one of'],
    ['a scripted file that was not written', r => { delete r.folder['answer.txt'] }, FOLDER, 'answer.txt is missing'],
    ['a file that holds something else', r => { r.folder['answer.txt'] = 'tulip' }, FOLDER, 'answer.txt does not hold'],
    ['a chat request without the key', r => { r.requests[3].bearer = 'absent' }, KEYED, '1 of 2 did not (absent)'],
    ['a chat request with another key', r => { r.requests[2].bearer = 'something else' }, KEYED, '1 of 2 did not (something else)'],
    ['no chat request recorded', r => { r.requests = r.requests.slice(0, 2) }, KEYED, 'no chat request was recorded at all'],
    ['a request to another path of the meter', r => { r.requests.push({ listener: 'meter', method: 'POST', path: '/v1/embeddings', bearer: 'the key', body: {} }) }, METER, 'POST /v1/embeddings'],
    ['a read of the completions path', r => { r.requests.push({ listener: 'meter', method: 'GET', path: '/v1/chat/completions', bearer: 'the key', body: null }) }, METER, 'GET /v1/chat/completions'],
    ['the key on stdout', r => { r.stdout += `key ${KEY}\n` }, OUTPUT, 'line 3 of stdout does'],
    ['the key on stderr', r => { r.stderr = KEY }, OUTPUT, 'line 1 of stderr does'],
  ]
  for (const [what, change, name, said] of cases) {
    it(`${what} fails "${name}" and no other rule`, () => {
      const failed = broken(change)
      expect(failed.map(f => f.name)).toEqual([name])
      expect(failed[0].fault).toContain(said)
      expect(failed[0].fault).not.toContain(KEY)
    })
  }

  it('a request to the embedding address is measured, not forbidden', () => {
    const run = good()
    expect(evaluate(run).compared.embeddingsAsked).toBe(false)
    run.requests.push({ listener: 'embeddings', method: 'POST', path: '/api/embed', bearer: 'absent', body: {} })
    const r = evaluate(run)
    expect(r.must.every(m => m.ok)).toBe(true)
    expect([r.compared.embeddingsAsked, r.noted.embeddingRequests]).toEqual([true, 1])
  })
})

describe('what is measured', () => {
  it('the facts of each request, scripted and not, and the tools once each, sorted', () => {
    const run = good()
    run.requests[3].body.temperature = 0.1
    run.requests.push(chat([user(`${TASK}`)], { answered: 'unscripted', step: null, body: { temperature: 0, max_tokens: 200, tools: undefined } }))
    expect(evaluate(run).compared).toMatchObject({
      temperatures: [1, 0.1], maxTokens: [100, 100], unscriptedTemperatures: [0], unscriptedMaxTokens: [200],
      tools: ['Bash', 'Write'], scriptedRequests: 2, unscriptedRequests: 1,
    })
  })

  it('the user messages the harness added, each once though every later request carries it again', () => {
    const run = good()
    const nudge = user('You have 3 steps left.')
    run.requests.push(chat([user(TASK), nudge]), chat([user(TASK), nudge, user('You have 2 steps left.'), user([{ type: 'text', text: 'Stop reading.' }])]))
    const r = evaluate(run)
    expect(r.compared.harnessUserMessages).toBe(2)
    expect(r.noted.harnessUserMessageTexts).toEqual(['You have 3 steps left.', 'Stop reading.'])
  })

  it('whether an assistant message came back with its reasoning', () => {
    const run = good()
    expect(evaluate(run).compared.reasoningSentBack).toBe(false)
    run.requests[3].body.messages[1].reasoning_content = 'I thought.'
    expect(evaluate(run).compared.reasoningSentBack).toBe(true)
  })

  it('how the background call came back, and what was left', () => {
    const run = good()
    expect(evaluate(run).compared).toMatchObject({ backgroundCall: 'answered at once', backgroundAliveAtEnd: false, leftAfterRun: [] })
    run.transcript[2] = event(121_000, { type: 'tool.complete', toolId: 'call_step_3', toolName: 'Bash', result: 'timeout', isError: true })
    run.leftover = [{ pid: 9, command: 'sleep 300' }, { pid: 8, command: 'rg --files' }]
    const r = evaluate(run)
    expect(r.compared).toMatchObject({
      backgroundCall: 'held', toolCalls: ['Bash: error'], backgroundAliveAtEnd: true, leftAfterRun: ['rg --files', 'sleep 300'],
    })
    expect(r.noted.backgroundCallMs).toBe(120_000)
    run.transcript.splice(2, 1)
    expect(evaluate(run).compared).toMatchObject({ backgroundCall: 'never answered', toolCalls: ['Bash: never answered'] })
  })
})

describe('against the baseline', () => {
  const facts = () => evaluate(good()).compared

  it('the same facts are no difference; each changed one is a sentence with what it was, what it is and what to do', () => {
    expect(compareWithBaseline(facts(), { recorded: true, facts: facts() })).toEqual([])
    const was = { ...facts(), temperatures: [1, 1], tools: ['Bash'], scriptedRequests: 7 }
    expect(compareWithBaseline(facts(), { recorded: true, facts: was })).toEqual([
      'the tools sent was ["Bash"] and is ["Bash","Write"]; a change that means this updates scripts/one-task/baseline.json in the same pull request.',
      'how many chat requests the fixed script took was 7 and is 2; a change that means this updates scripts/one-task/baseline.json in the same pull request.',
    ])
  })

  it('a fact only one side has is a difference', () => {
    const { tools: _tools, ...less } = facts()
    expect(compareWithBaseline(facts(), { recorded: true, facts: less })).toEqual([expect.stringContaining('the tools sent was not there and is ')])
    expect(compareWithBaseline(less, { recorded: true, facts: facts() })).toEqual([expect.stringContaining('and is not there')])
  })

  it('a baseline that was never recorded fails, saying what to do, whatever it holds', () => {
    for (const b of [{ recorded: false, facts: null }, { facts: facts() }, null]) {
      const said = compareWithBaseline(facts(), b)
      expect(said).toHaveLength(1)
      expect(said[0]).toContain('The baseline is not recorded yet')
    }
  })

  it('the file in the repository is one or the other: not recorded, or recorded with every fact that is measured', () => {
    const file = JSON.parse(readFileSync(new URL('../one-task/baseline.json', import.meta.url), 'utf8'))
    if (file.recorded === true) expect(Object.keys(file.facts).sort()).toEqual(Object.keys(facts()).sort())
    else expect(file).toMatchObject({ recorded: false, facts: null })
  })
})

describe('the page and the container\'s own small parts', () => {
  it('the summary says what failed and holds the facts as the baseline wants them', () => {
    const run = good()
    run.exitCode = 1
    const result = evaluate(run)
    const page = summaryMarkdown(result, ['The baseline is not recorded yet: x'])
    expect(page).toContain('**Failed**: 1 of 6 rules, 1 against the baseline.')
    expect(page).toContain(`- **FAILED**: ${EXIT}: it exited 1`)
    expect(JSON.parse(page.split('```json')[1].split('```')[0])).toEqual(result.compared)
    expect(summaryMarkdown(evaluate(good()), [])).toContain('**Passed**: 6 rules')
  })

  it('the run command is the board\'s shape: the task from a file, the output to files, no pipe', () => {
    expect(runCommand({ install: '/opt/hlb/community/cynco', taskFile: '/tmp/hlb-cynco-task.md', logs: '/logs/agent' })).toBe(
      '/opt/hlb/community/cynco/cynco-one-task --transcript /logs/agent/cynco-transcript.jsonl < /tmp/hlb-cynco-task.md > /logs/agent/cynco.stdout.log 2> /logs/agent/cynco.stderr.log')
  })

  it('reads a process from /proc, one whose name holds a bracket and one with no command line too', () => {
    expect(parseProcess(7, '7 (sleep) S 1 7 7 0', 'sleep\u0000300\u0000')).toEqual({ pid: 7, state: 'S', command: 'sleep 300' })
    expect(parseProcess(8, '8 (a) b (c) Z 1 7 7 0', '')).toEqual({ pid: 8, state: 'Z', command: '[a) b (c]' })
  })
})
