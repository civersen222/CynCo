// What is read from a real task run and the page the owner gets (scripts/one-task/real-task/facts.mjs), fed
// hand-made records in the shapes the forwarder and the one-task command write.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { grade, keepOrDrop, realRunFacts, rehearsalVerdict, summaryPage } from '../one-task/real-task/facts.mjs'

const KEY = 'sk-the-probe-key'
const TASK = 'Find the lost commit.'
const baseline = JSON.parse(readFileSync(fileURLToPath(new URL('../one-task/baseline.json', import.meta.url)), 'utf8'))

const user = (content) => ({ role: 'user', content })
const tool = (n) => ({ role: 'tool', tool_call_id: `c${n}`, content: 'ok' })
const chat = (n, messages, more = {}) => ({
  n, listener: 'meter', method: 'POST', path: '/v1/chat/completions', bearer: 'present',
  body: { model: 'm', stream: true, temperature: 1, max_tokens: 65536, tools: [{ function: { name: 'Write' } }, { function: { name: 'Bash' } }], messages, ...more },
})
const answer = (n, status = 200) => ({ answerTo: n, status })
const event = (at, e) => ({ type: 'event', at: new Date(at).toISOString(), event: e })
const end = (more) => ({ type: 'one-task.end', exitCode: 0, reason: null, ...more })

const run = () => ({
  task: TASK,
  requests: [
    { n: 1, listener: 'meter', method: 'GET', path: '/v1/models', bearer: 'present', body: null }, answer(1),
    chat(2, [user(`${TASK}\n---\nalone`)]), answer(2),
    chat(3, [user(`${TASK}\n---\nalone`), { role: 'assistant', content: '', reasoning_content: 'hm' }, tool(1), user('Call a tool now.')], { temperature: 0.1 }), answer(3),
    chat(4, [user(`${TASK}\n---\nalone`), user('Call a tool now.'), user('You have been at it for 3 turns')]), answer(4, 502),
  ],
  transcript: [
    { type: 'one-task.start' },
    event(0, { type: 'tool.start', toolId: 'a', toolName: 'Bash' }), event(5, { type: 'tool.complete', toolId: 'a' }),
    event(6, { type: 'tool.start', toolId: 'b', toolName: 'Grep' }), event(7, { type: 'tool.complete', toolId: 'b', isError: true }),
    end(),
  ],
  stdout: '[one-task] working\n[compact] anchors: contract=none\n[compact] pre-turn: → 900 tokens (4 messages)\n[compact] in-loop at 81%: → 800 tokens (3 messages)\n[compact] in-loop at 82% compaction failed: Error: empty\n',
  stderr: '',
})
const facts = (change = () => {}) => { const r = run(); change(r); return realRunFacts(r) }

describe('the facts of a real run', () => {
  it('each is read from what the run wrote', () => {
    expect(facts()).toEqual({
      chatRequests: 3, temperatures: [1, 0.1, 1], maxTokens: [65536, 65536, 65536], tools: ['Bash', 'Write'],
      harnessUserMessages: ['Call a tool now.', 'You have been at it for 3 turns'],
      reasoningSentBack: true, toolCalls: ['Bash: ok', 'Grep: error'], thinkingOffRefused: false,
      compactions: 2, compactionsFailed: 1,
      answers: { statuses: { 200: 2, 502: 1 }, not200: 1, unanswered: 0 }, ended: 'finished',
    })
  })

  it('a request that was never answered is counted as that', () => {
    expect(facts((r) => { r.requests.pop() }).answers).toEqual({ statuses: { 200: 2 }, not200: 0, unanswered: 1 })
  })

  it('reasoning that was not sent back, and the thinking-off refusal as the provider words it', () => {
    expect(facts((r) => { delete r.requests[4].body.messages[1].reasoning_content }).reasoningSentBack).toBe(false)
    // The words are the provider's own, so a change there is noticed here.
    const provider = readFileSync(fileURLToPath(new URL('../../engine/providers/openaiCompat.ts', import.meta.url)), 'utf8')
    const line = /\[openai-compat\] server refuses the thinking-off template kwargs/.exec(provider)[0]
    expect(facts((r) => { r.stdout += `${line} {"enable_thinking":false}: thinking stays\n` }).thinkingOffRefused).toBe(true)
    expect(facts((r) => { r.stderr += line }).thinkingOffRefused).toBe(true)
  })

  it('the compaction line is the loop\'s own', () => {
    const loop = readFileSync(fileURLToPath(new URL('../../engine/bridge/conversationLoop.ts', import.meta.url)), 'utf8')
    expect(loop).toContain('`[compact] ${label}: → ${Math.round(this.estimateMessageTokens())} tokens (')
    expect(loop).toContain('`[compact] ${label} compaction failed: ${e}`')
  })

  it('how it ended', () => {
    const ended = (line, more) => facts((r) => { r.transcript.pop(); if (line) r.transcript.push(line); Object.assign(r, more) }).ended
    expect(ended(end({ exitCode: 1, reason: 'HALTED: stuck' }))).toBe('ended without finishing: HALTED: stuck')
    expect(ended(end({ exitCode: 1, reason: 'time limit of 870000 ms reached' }))).toBe('stopped at the limit')
    expect(ended(end({ exitCode: 1, reason: 'stopped by a signal' }), { limitReached: true })).toBe('stopped at the limit')
    expect(ended(null)).toBe('no end line')
  })

  it('a run that wrote nothing is facts too, not a crash', () => {
    expect(realRunFacts({ requests: [null], transcript: [null], task: TASK, stdout: '', stderr: '' })).toMatchObject({ chatRequests: 0, ended: 'no end line', answers: { not200: 0 } })
  })
})

describe('the grade', () => {
  const ok = { name: 'test_a', ok: true, error: null }
  const bad = { name: 'test_b', ok: false, error: 'AssertionError' }
  const other = { name: 'test_c', ok: null, error: 'needs the official runner' }

  it('passed: every function was called and passed', () => {
    expect(grade([ok])).toEqual({ verdict: 'passed', passed: 1, failed: 0, notCallable: 0, names: [ok] })
  })
  it('failed: one did not', () => {
    expect(grade([ok, bad])).toMatchObject({ verdict: 'failed', passed: 1, failed: 1 })
  })
  it('not graded: no function at all, or one that could not be called, whatever the others say', () => {
    expect(grade([]).verdict).toBe('not graded')
    expect(grade([ok, other])).toMatchObject({ verdict: 'not graded', notCallable: 1 })
    expect(grade([bad, other]).verdict).toBe('not graded')
  })
})

describe('what is kept', () => {
  it('a file that holds the key is dropped and named', () => {
    expect(keepOrDrop({ 'a.log': 'text', 'b.log': `x${KEY}y` }, KEY)).toEqual({ kept: ['a.log'], dropped: ['b.log'] })
    expect(keepOrDrop({ 'a.log': 'text' }, '')).toEqual({ kept: ['a.log'], dropped: [] })
  })
})

const rehearsal = () => ({
  steps: [
    { name: 'refuse-early', state: 'done', ms: 1, fault: null, undo: null },
    { name: 'lay-out', state: 'undone', ms: 1, fault: null, undo: 'ran' },
  ],
  leftovers: { looked: true, found: [] },
  exitCode: 0,
  requests: [chat(1, [user(TASK), tool(1), tool(2), tool(3), tool(4)]), answer(1)],
  toolSteps: 4,
  grade: grade([{ name: 'test_a', ok: false, error: 'AssertionError' }]), gradeError: null, testNames: ['test_a'],
})

describe('whether a rehearsal passed', () => {
  const failing = (change) => { const r = rehearsal(); change(r); return rehearsalVerdict(r).checks.filter(c => !c.ok).map(c => c.name) }

  it('passes when everything ran, was undone, and the checks said no', () => {
    const v = rehearsalVerdict(rehearsal())
    expect(v.checks.filter(c => !c.ok)).toEqual([])
    expect(v.ok).toBe(true)
    expect(v.checks).toHaveLength(6)
  })

  const cases = [
    ['a step that failed', r => { r.steps[0].state = 'failed' }, 'every step ran'],
    ['a step that was skipped', r => { r.steps[0].state = 'skipped' }, 'every step ran'],
    ['an undo that failed', r => { r.steps[1].undo = 'failed' }, 'every undo ran'],
    ['something left there', r => { r.leftovers.found = ['socket /h/model.sock'] }, 'nothing of the run is left on the second machine'],
    ['logs left there on purpose', r => { r.leftovers.kept = { logs: '/h/logs', scratch: '/h' } }, 'nothing of the run is left on the second machine'],
    ['a look that did not happen', r => { r.leftovers.looked = false }, 'nothing of the run is left on the second machine'],
    ['another exit code', r => { r.exitCode = 1 }, 'CynCo exited 0'],
    ['a script that was not played out', r => { r.requests[0].body.messages.pop() }, 'the stand-in\'s script was played to its end through the tunnel'],
    ['a last request that was not answered', r => { r.requests[1].status = 502 }, 'the stand-in\'s script was played to its end through the tunnel'],
    ['no grade', r => { r.grade = grade([]) }, 'the grader called every test function and the task\'s checks said failed'],
    ['a pass, which the stand-in cannot earn', r => { r.grade = grade([{ name: 'test_a', ok: true, error: null }]) }, 'the grader called every test function and the task\'s checks said failed'],
    ['a grader that broke', r => { r.gradeError = 'exit 1' }, 'the grader called every test function and the task\'s checks said failed'],
    ['a test function nobody reported', r => { r.testNames.push('test_z') }, 'the grader called every test function and the task\'s checks said failed'],
  ]
  for (const [name, change, check] of cases) it(`fails on ${name}`, () => expect(failing(change)).toEqual([check]))
})

describe('the page', () => {
  const steps = [{ name: 'refuse-early', state: 'done', ms: 10, fault: null, undo: null }, { name: 'run-task', state: 'done', ms: 60_000, fault: null, undo: null }]
  const page = (more = {}) => summaryPage({
    mode: 'real', steps, facts: facts(), grade: grade([{ name: 'test_a', ok: true, error: null }]), baseline,
    leftovers: { looked: true, found: [], commands: ['docker image rm x', 'docker builder prune'] },
    dropped: [], minutes: { task: 1, whole: 3 }, key: KEY, ...more,
  })

  it('says first that it finished, then the grade, the minutes and the calls, and what is left', () => {
    const text = page()
    expect(text.split('\n')[0]).toBe('# Finished')
    expect(text).toContain('**Passed**')
    expect(text).toContain('graded by the task\'s own checks, called directly; the official runner needs the internet')
    expect(text).not.toContain('the board counts a run at the limit as failed')
    expect(text).toMatch(/1 minute.* on the task, 3 .*3 model calls/)
    expect(text).toContain('docker image rm x')
    expect(text).toContain('docker builder prune')
    expect(text).toMatch(/earlier reasoning was sent back.*the board's meter/i)
  })

  it('sets the facts beside the stand-in\'s, and says what a real run does not measure', () => {
    const text = page()
    expect(text).toContain('| model calls | 3 | 13 |')
    expect(text).toContain('| temperature | 1 ×2, 0.1 ×1 | 1 ×11, 0.1 ×2 |')
    expect(text).toContain('| whether the embedding address is asked | not measured on a real run | yes |')
  })

  it('a run that stopped on the way says how far it got and why', () => {
    const text = page({ steps: [steps[0], { name: 'open-tunnel', state: 'failed', ms: 5, fault: 'the link dropped', undo: 'ran' }, { name: 'run-task', state: 'skipped', ms: 0, fault: null, undo: null }], facts: null, grade: null })
    expect(text.split('\n')[0]).toBe('# Stopped at open-tunnel')
    expect(text).toContain('the link dropped')
    expect(text).toContain('Not graded')
  })

  it('a run at the limit says what the board would say', () => {
    const text = page({ facts: { ...facts(), ended: 'stopped at the limit' } })
    expect(text.split('\n')[0]).toBe('# CynCo did not finish: stopped at the limit')
    expect(text).toContain('the board counts a run at the limit as failed')
  })

  it('a run that never wrote its end line says so', () => {
    const text = page({ facts: { ...facts(), ended: 'no end line' } })
    expect(text.split('\n')[0]).toBe('# CynCo did not finish: no end line')
    expect(text).toContain('its last transcript line was never written')
  })

  it('a rehearsal says that it is one, and each check', () => {
    const text = page({ mode: 'rehearse', rehearsal: { ok: false, checks: [{ name: 'every step ran', ok: true, fault: null }, { name: 'CynCo exited 0', ok: false, fault: 'it exited 1' }] } })
    expect(text.split('\n')[0]).toBe('# Rehearsal failed')
    expect(text).toContain('no model')
    expect(text).toContain('**FAILED**: CynCo exited 0: it exited 1')
    expect(page({ mode: 'rehearse', rehearsal: { ok: true, checks: [] } }).split('\n')[0]).toBe('# Rehearsal passed')
  })

  it('what broke, what was dropped and what is still there are all named', () => {
    const text = page({
      steps: [...steps, { name: 'lay-out', state: 'done', ms: 1, fault: 'undo: no answer', undo: 'failed' }],
      dropped: ['cynco.stdout.log'], newFiles: ['./.cynco'], leftovers: { looked: false, found: [], commands: [] },
    })
    for (const part of ['undo: no answer', 'cynco.stdout.log', './.cynco', 'could not be looked at', '1 of 3 model calls']) expect(text).toContain(part)
  })

  it('the summary never holds the key', () => {
    const withKey = { ...facts(), harnessUserMessages: [`the key is ${KEY}`] }
    const text = page({ facts: withKey, steps: [{ ...steps[0], state: 'failed', fault: `ssh said ${KEY}` }], dropped: [KEY] })
    expect(text).not.toContain(KEY)
    expect(text).toContain('the key is <the key>')
  })

  it('stays one page, however much the harness said', () => {
    const text = page({ facts: { ...facts(), harnessUserMessages: Array.from({ length: 60 }, (_, i) => `${'long '.repeat(200)}${i}`), toolCalls: Array(500).fill('Bash: ok') } })
    expect(text.split('\n').length).toBeLessThan(90)
    expect(text.length).toBeLessThan(8000)
    expect(text).toContain('50 more')
  })
})
