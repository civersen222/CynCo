/**
 * `--run-ablation`, driven whole (B1 of the ninety-day plan): the real runner, the real conversation loop
 * and its real tools, and the real check command, with a scripted model in the model's place. What the
 * numbers mean is pinned case by case in `ablationRunner.test.ts`.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ablationCheck, freshStart, messagesOf, runAblation } from '../ablation.js'
import { codeIndexAdoptionHint, resetCodeIndexNudgeState } from '../tools/toolHints.js'
import { cyncoHome } from '../paths.js'
import type { CompletionRequest, ModelCapabilities, Provider } from '../provider.js'
import type { StreamEvent } from '../types.js'
import { stubSummary } from './session/resumeHarness.js'
import { globalContract } from '../tools/contract.js'
import { getParam, setParam } from '../vsm/governanceParams.js'
import { ruleVerdictsPath } from '../s5/ruleAuthority.js'

type Call = { name: string; input: Record<string, unknown> }
/** A model that gives each conversation the replies of `script` in turn, and the last one from then on. */
function model(script: (Call | string)[]): Provider & { asked: { home: string; ablated: boolean }[] } {
  let at = 0, id = 0
  const asked: { home: string; ablated: boolean }[] = []
  return {
    name: 'mock', asked,
    async healthCheck() { return true },
    async listModels() { return [] },
    async probeCapabilities(): Promise<ModelCapabilities> { return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true } },
    async complete() { throw new Error('not implemented') },
    async *stream(r: CompletionRequest): AsyncGenerator<StreamEvent> {
      const first = !r.messages.some(m => m.role === 'assistant')
      // A conversation may open with more than one request (the tool routing asks first): an arm is known by its home.
      if (first) at = 0
      if (asked.at(-1)?.home !== cyncoHome()) asked.push({ home: cyncoHome(), ablated: process.env._ABLATION_VSM_DISABLED === '1' })
      const reply = script[Math.min(at++, script.length - 1)]
      yield { type: 'message_start', message: { id: `m${++id}`, model: 'test-model', usage: { input_tokens: 10, output_tokens: 0 } } } as any
      if (typeof reply === 'string') {
        yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } as any
        yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } } as any
      } else {
        yield { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `t${id}`, name: reply.name, input: {} } } as any
        yield { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(reply.input) } } as any
      }
      yield { type: 'content_block_stop', index: 0 } as any
      yield { type: 'message_delta', delta: { stop_reason: typeof reply === 'string' ? 'end_turn' : 'tool_use' }, usage: { output_tokens: 5, cost: { prefillTokens: 10, cachedTokens: 0, decodeTokens: 5, source: 'server-timings' } } } as any
      yield { type: 'message_stop' } as any
    },
  } as Provider & { asked: { home: string; ablated: boolean }[] }
}

const config = { model: 'test-model', provider: 'llama-cpp', baseUrl: 'http://127.0.0.1:1', contextLength: 32768, temperature: 0, maxOutputTokens: 1024, timeout: 5000, tools: [], s5Enabled: false, noScouts: true, approveAll: true } as any
const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })

/** A cases folder: a fixture that adds wrongly, and beside it a grader no run is shown. */
function casesFolder(over: Record<string, unknown> = {}): string {
  const d = mkdtempSync(join(tmpdir(), 'ablation-cases-')); dirs.push(d)
  mkdirSync(join(d, 'repo'))
  writeFileSync(join(d, 'repo', 'sum.js'), 'module.exports = (a, b) => a - b\n')
  writeFileSync(join(d, 'grade.js'), "const sum = require(require('path').resolve('sum.js')); if (sum(2, 3) !== 5) { console.log('2 + 3 gave ' + sum(2, 3)); process.exit(1) }\n")
  writeFileSync(join(d, 'cases.json'), JSON.stringify([{ name: 'sum', task: 'fix sum.js', expectedFiles: ['sum.js'], maxTurns: 6, fixture: 'repo', check: 'node "{cases}/grade.js"', ...over }]))
  return join(d, 'cases.json')
}
const write = (content: string): Call => ({ name: 'Write', input: { file_path: 'sum.js', content } })
const quietly = async <T>(fn: () => Promise<T>): Promise<T> => {
  const spies = (['log', 'warn', 'error'] as const).map(m => vi.spyOn(console, m).mockImplementation(() => {}))
  try { return await fn() } finally { for (const s of spies) s.mockRestore() }
}

describe('--run-ablation, whole', () => {
  it('a run that mends the file passes its check in both arms, each from the fixture as it was, in a home of its own', async () => {
    const cases = casesFolder()
    const provider = model([write('module.exports = (a, b) => a + b\n'), 'Fixed.'])
    const home = cyncoHome()
    let report = ''
    const [r] = await quietly(() => runAblation(cases, config, provider, t => { report = t }))
    expect(r.governed).toMatchObject({ outcome: 'passed', verified: true, changed: ['sum.js'], toolSuccess: 1 })
    expect(r.ungoverned).toMatchObject({ outcome: 'passed', changed: ['sum.js'] })
    expect(provider.asked.map(a => a.ablated)).toEqual([false, true])
    expect(new Set([home, ...provider.asked.map(a => a.home)]).size).toBe(3)
    expect(provider.asked.map(a => existsSync(a.home))).toEqual([false, false]) // and nothing of it is left
    expect(readdirSync(join(cases, '..', 'repo'))).toEqual(['sum.js'])
    expect(readFileSync(join(cases, '..', 'repo', 'sum.js'), 'utf-8')).toContain('a - b')
    expect(report).toContain('governed: 1 of 1 attempts passed')
    expect(r.governed.observed!.firstAnswerMs).toBeGreaterThan(0)
  }, 60_000)

  it('a run that says it is done and did nothing fails, in words that say why', async () => {
    let report = ''
    const [r] = await quietly(() => runAblation(casesFolder(), config, model(['Done. The sum is right now.']), t => { report = t }))
    expect(r).toMatchObject({ winner: 'tied', governed: { outcome: 'failed', toolSuccess: null }, ungoverned: { outcome: 'failed' } })
    expect(report).toContain('governed: sum.js is as it was before the run')
    expect(report).toContain('governed: the check failed: 2 + 3 gave -1')
  }, 60_000)

  it('a model server that fails is nobody\'s failed attempt: the run is unmeasured, and says what broke', async () => {
    const broken = { ...model(['never']), async *stream(): AsyncGenerator<StreamEvent> { throw new Error('connect ECONNREFUSED 127.0.0.1:1') } } as Provider
    const [r] = await quietly(() => runAblation(casesFolder(), config, broken, () => {}))
    expect(r.governed).toMatchObject({ outcome: 'unmeasured', verified: null })
    expect(r.governed.why[0]).toMatch(/^the run broke off: .*ECONNREFUSED/)
    expect(r.winner).toBe('undecided')
  }, 60_000)

  it('a run past its time limit is stopped and is a timeout', async () => {
    const [r] = await quietly(() => runAblation(casesFolder({ timeLimitS: 1, maxTurns: 3 }), config,
      model([{ name: 'Bash', input: { command: 'node -e "setTimeout(() => {}, 20000)"' } }, 'Done.']), () => {}))
    expect(r.governed).toMatchObject({ outcome: 'timeout', verified: false })
    expect(r.governed.wallMs).toBeLessThan(15_000)
  }, 60_000)

  it('a run stops at the case\'s turns, and the engine\'s own limit is back afterwards', async () => {
    const before = process.env.LOCALCODE_MAX_ITERATIONS
    const [r] = await quietly(() => runAblation(casesFolder({ maxTurns: 2 }), config, model([{ name: 'Read', input: { file_path: 'sum.js' } }]), () => {}))
    expect(r.governed.turns).toBeLessThanOrEqual(2)
    expect(process.env.LOCALCODE_MAX_ITERATIONS).toBe(before)
  }, 60_000)

  it('a case in steps: more messages, a compaction and a restart, and the last message meets what the compaction left', async () => {
    const asked: string[] = []
    const scripted = model(['Noted.'])
    const homes: string[] = []
    const listening = { ...scripted, stream: (r: CompletionRequest) => { asked.push(JSON.stringify(r.messages)); homes.push(cyncoHome()); return scripted.stream(r) } } as Provider
    const { prompts } = stubSummary({ answer: 'THE SUMMARY: the budget was 240' })
    try {
      const steps = { task: 'the budget is 240', then: [{ say: 'the doors open at 18:30' }, { say: 'Mara cannot eat nuts' }, 'compact', 'restart', { say: 'the budget is 300 now' }, 'restart', { say: 'that is all' }], expectedFiles: [], check: undefined, answer: ['Noted'] }
      const [r] = await quietly(() => runAblation(casesFolder(steps), { ...config, provider: 'ollama', contextLength: 131072 }, listening, () => {}))
      expect(r.governed).toMatchObject({ outcome: 'passed', why: [] })
      expect(prompts).toHaveLength(2) // one for each arm
      const last = asked.filter(a => a.includes('the budget is 300 now')).at(0)!
      expect(last).toContain('THE SUMMARY')
      // Every message of the run is counted, those the compaction took away too.
      expect(r.governed.turns).toBeGreaterThanOrEqual(4)
      // So are the tokens of every call, ten read and five written, and not only those since a restart, whose loop counts from nothing.
      const calls = homes.filter(h => h === homes[0]).length
      expect(r.governed.observed).toMatchObject({ promptTokens: 10 * calls, writtenTokens: 5 * calls })
      stubSummary({ fails: true }) // now the compaction has no summary and replaces nothing: the case is not set up
      const unset = await quietly(() => runAblation(casesFolder({ ...steps, answer: ['never said'] }), { ...config, provider: 'ollama' }, listening, () => {}))
      expect(unset[0].governed).toMatchObject({ outcome: 'unmeasured', why: ['the run broke off: the compaction replaced nothing, so the case was not set up'] })
    } finally { vi.unstubAllGlobals() }
  }, 60_000)

  it('nothing of one run is left for the next: not its unfinished contract, not a governance parameter it moved (G1)', async () => {
    const opened: { brief: string | undefined; rounds: number; param: number }[] = []
    const scripted = model(['Noted.'])
    const listening = { ...scripted, stream: (r: CompletionRequest) => {
      if (!r.messages.some(m => m.role === 'assistant')) {
        opened.push({ brief: globalContract.isActive() ? globalContract.snapshot().brief : undefined, rounds: globalContract.enforcementRounds, param: getParam('variety.env_multiplier') })
        setParam('variety.env_multiplier', getParam('variety.env_multiplier') + 1, 'a perturbation of this run')
      }
      return scripted.stream(r)
    } } as Provider
    const file = casesFolder({ task: 'make the first change to sum.js', maxTurns: 2 })
    const [one] = JSON.parse(readFileSync(file, 'utf-8'))
    writeFileSync(file, JSON.stringify([one, { ...one, name: 'other', task: 'now make a second change to sum.js' }]))
    const before = getParam('variety.env_multiplier')
    await quietly(() => runAblation(file, config, listening, () => {}))
    const first = opened.filter((o, i) => i === 0 || o.brief !== opened[i - 1].brief || o.param <= opened[i - 1].param)
    expect(first.map(o => [o.brief, o.rounds, o.param])).toEqual([
      ['make the first change to sum.js', 0, before], ['make the first change to sum.js', 0, before],
      ['now make a second change to sum.js', 0, before], ['now make a second change to sum.js', 0, before],
    ])
    expect([globalContract.isActive(), getParam('variety.env_multiplier')]).toEqual([false, before])
  }, 60_000)

  it('a crawl in one run is no reason to lecture the next (G1)', async () => {
    resetCodeIndexNudgeState()
    for (let i = 0; i < 14; i++) codeIndexAdoptionHint('Grep', { pattern: 'x' }, 'x', false)
    await freshStart(cyncoHome())
    expect(codeIndexAdoptionHint('Grep', { pattern: 'x' }, 'x', false)).toBeNull()
  })

  it('every message of a run is counted, those a compaction in the middle of a turn took away too', async () => {
    const r = { role: 'assistant', content: [{ type: 'text', text: 'kept' }] }
    const path = join(casesFolder(), '..', 'journal.jsonl')
    writeFileSync(path, [{ type: 'message', data: { role: 'assistant', content: [{ type: 'text', text: 'gone' }] } }, { type: 'tool', data: { event: 'listed' } }, { type: 'compaction', data: {} }, { type: 'message', data: r }].map(x => JSON.stringify(x)).join('\n') + '\n{"cut')
    expect(messagesOf({ getJournal: () => ({ path }), getMessages: () => [r] } as any).map(m => (m.content[0] as any).text)).toEqual(['gone', 'kept'])
    expect(messagesOf({ getJournal: () => ({ path: join(dirs.at(-1)!, 'none') }), getMessages: () => [r] } as any)).toEqual([r])
  })

  it('both arms give S5 the authority the owner\'s engine gives it: the rule verdicts are theirs, the rest of the home is empty (G1)', async () => {
    const verdicts = ruleVerdictsPath(cyncoHome())
    mkdirSync(join(verdicts, '..'), { recursive: true })
    writeFileSync(verdicts, '{"rules":{}}')
    const seen: string[][] = []
    const scripted = model(['Noted.'])
    const listening = { ...scripted, stream: (r: CompletionRequest) => { if (seen.length < provider()) seen.push([existsSync(ruleVerdictsPath(cyncoHome())) ? readFileSync(ruleVerdictsPath(cyncoHome()), 'utf-8') : 'none', String(existsSync(join(cyncoHome(), 'population')))]); return scripted.stream(r) } } as Provider
    const provider = () => scripted.asked.length + 1
    try {
      await quietly(() => runAblation(casesFolder({ maxTurns: 1 }), config, listening, () => {}))
      expect(seen.length).toBeGreaterThanOrEqual(2)
      for (const s of seen) expect(s).toEqual(['{"rules":{}}', 'false'])
    } finally { rmSync(verdicts) }
  }, 60_000)

  it('a check that hangs is a failed check', async () => {
    const { runCommandDetailed } = await import('../tools/contractVerify.js')
    expect((await runCommandDetailed(tmpdir(), 'node -e "setTimeout(() => {}, 20000)"', 500)).outcome).toBe('timeout')
    expect(await ablationCheck('node -e "process.exit(3)"', tmpdir())).toMatchObject({ outcome: 'failed' })
  }, 30_000)
})
