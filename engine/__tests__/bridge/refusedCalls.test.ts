/**
 * Every call the loop refuses itself, and everything that refusal does, in order (M2).
 *
 * `executeOneTool` refuses a call at seven places before the executor sees it. Each one owes the
 * same account: the page is told the call began and ended, the model gets a tool result under the
 * call's id, the audit has a record (F242), the mission's clocks, the verify-first router and the
 * identity counters count it, and governance hears of a denial (202 refused Reads once read as a
 * run with nothing wrong: denialVisibility.test.ts). Until M2 that account was written out seven
 * times and held together by counting lines of source; one of the seven was ever run by a test.
 *
 * Written against the seven copies and passing on them before they became one function. The real
 * loop; what each step touches is recorded. The executor is a recorder too: a refusal that fails to
 * refuse is seen here and runs nothing.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { clearConceptTableCache } from '../../vsm/conceptTable.js'
import { makeLoop, removeTempDirs, tempDir } from '../session/resumeHarness.js'

const audit = vi.hoisted(() => ({ refused: null as null | ((r: any) => void) }))
vi.mock('../../audit/toolAudit.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../audit/toolAudit.js')>()
  return { ...real, toolAudit: () => (audit.refused ? { refused: audit.refused } : real.toolAudit()) }
})

beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => undefined); clearConceptTableCache() })
afterEach(() => { audit.refused = null; delete process.env._PIN_GROUNDING; vi.restoreAllMocks() })
afterAll(removeTempDirs)

type Call = { name: string; input: Record<string, unknown> }

/** Run one call through the real executeOneTool and return all it did. */
async function refuse(call: Call, arrange: (loop: any) => void, cwd = tempDir('refused-')) {
  const loop = makeLoop({ cwd }) as any
  const order: string[] = []
  const events: any[] = []
  const audited: any[] = []
  const governed: any[][] = []
  const ran: string[] = []
  loop.emit = (e: any) => { order.push(e.type); events.push(e) }
  loop.executor.execute = async (name: string) => { ran.push(name); return { output: 'ran', isError: false } }
  loop.missionInvariants = { caps: {}, evaluate: () => ({ kind: 'allow' }), observeCall: (_t: string, _i: unknown, isError: boolean) => { order.push(`clocks:${isError}`) } }
  loop.verifyFirst = { observeCall: () => { order.push('router') } }
  for (const [method, label] of [['accountToolClass', 'tool-class'], ['recordToolOutcome', 'outcome']] as const) {
    const real = loop[method].bind(loop)
    loop[method] = (...a: unknown[]) => { order.push(label); return real(...a) }
  }
  loop.governance.onToolResult = (...a: unknown[]) => { order.push('governance'); governed.push(a) }
  audit.refused = r => { order.push('audit'); audited.push(r) }
  arrange(loop)
  const results: any[] = []
  const usedThisTurn: string[] = []
  const outcomes: string[] = []
  const usedInSession: string[] = []
  await loop.executeOneTool({ id: 'call_1', ...call }, results, usedThisTurn, outcomes, usedInSession)
  return { order, events, audited, governed, ran, results, usedThisTurn, outcomes, usedInSession, cwd }
}

const bash = (command: string): Call => ({ name: 'Bash', input: { command } })

/** The account every refusal owes, after the page has heard that the call ended. */
const ACCOUNT = ['audit', 'clocks:true', 'router', 'tool-class', 'governance', 'outcome']

const REFUSALS: { what: string; call: Call; arrange: (loop: any) => void; begins?: string[]; files?: Record<string, string>; model: RegExp; page?: RegExp }[] = [
  { what: 'a tool outside the run\'s pin', call: bash('ls'), arrange: l => { l.allowedTools = ['Read'] }, model: /^Tool "Bash" is not available in this run\./ },
  { what: 'a tool not offered this turn', call: bash('ls'), arrange: l => { l.offeredToolNames = new Set(['Read']) }, model: /^Tool "Bash" is not available this turn \(governance restricted the tool set\)\. Available tools: Read\./ },
  { what: 'repo-wide staging', call: bash('git add -A'), arrange: () => {}, model: /git add/ },
  { what: 'a mission invariant', call: bash('ls'), arrange: l => { l.missionInvariants.evaluate = () => ({ kind: 'deny', invariant: 'edit-gap', message: 'edit first' }) }, model: /^edit first$/ },
  {
    what: 'a refused revert, informed by the routed test run', call: bash('git checkout -- a.py'),
    arrange: l => {
      l.missionInvariants.evaluate = () => ({ kind: 'deny', invariant: 'revert', message: 'no reverts' })
      l.verifyFirst.verify = async () => { l.emit({ type: 'routed-run' }); return { outcome: 'passed', ms: 5, tail: '' } }
    },
    // The page hears the call began before the test run, which can take minutes.
    begins: ['tool.start', 'routed-run', 'tool.complete'], model: /^no reverts\n.+/s,
  },
  { what: 'the read-loop gate', call: { name: 'Read', input: { file_path: 'a.ts' } }, arrange: l => { l.readLoopGate.evaluate = () => ({ kind: 'deny', message: 'you have read this' }) }, model: /^you have read this$/ },
  {
    what: 'the guardian, for a beginner', call: bash('rm -rf /'), arrange: l => { l.config.expertise = 'beginner' },
    begins: ['tool.start', 'stream.token', 'tool.complete'],
    model: /^This action was blocked by the safety guardian: .+ Find a safer way to accomplish this\.$/s, page: /^BLOCKED: /,
  },
  {
    what: 'the grounding gate', call: { name: 'Edit', input: { file_path: 'city.py', old_string: 'a', new_string: 'eff = raw * (self.happiness.get(o, 50) / 100.0)' } },
    arrange: l => { process.env._PIN_GROUNDING = '1'; l.difficultyClassifier.getGovernanceIntensity = () => 2 },
    files: { 'city.py': 'self.happiness = 0\n', 'game.py': 'self.happiness = {}\nself.happiness_system = HS()\n', 'happiness_system.py': 'class HS: pass\n' },
    model: /happiness_system/,
  },
]

describe('a call the loop refuses before the executor', () => {
  it.each(REFUSALS)('$what: runs nothing, answers the model under its id, and gives the whole account', async ({ call, arrange, begins, files, model, page }) => {
    const cwd = tempDir('refused-')
    for (const [name, text] of Object.entries(files ?? {})) writeFileSync(join(cwd, name), text)
    const r = await refuse(call, arrange, cwd)

    expect(r.ran).toEqual([])
    expect(r.order).toEqual([...(begins ?? ['tool.start', 'tool.complete']), ...ACCOUNT])

    expect(r.results).toHaveLength(1)
    const told = r.results[0].content[0].text as string
    expect(told).toMatch(model)
    expect(r.results[0]).toEqual({ type: 'tool_result', tool_use_id: 'call_1', content: [{ type: 'text', text: told }], is_error: true })

    const shown = r.events.find(e => e.type === 'tool.complete').result as string
    if (page) expect(shown).toMatch(page); else expect(shown).toBe(told)
    expect(r.events.find(e => e.type === 'tool.start')).toEqual({ type: 'tool.start', toolId: 'call_1', toolName: call.name, input: call.input })
    expect(r.events.find(e => e.type === 'tool.complete')).toEqual({ type: 'tool.complete', toolId: 'call_1', toolName: call.name, result: shown, isError: true })
    // The audit keeps what the page was shown.
    expect(r.audited).toEqual([{ src: 'tool', by: 'loop', tool: call.name, input: call.input, cwd: r.cwd, reason: shown }])

    // Zero latency, the call's own input, and marked as a refusal and not a failure (the kill switch counts those apart).
    expect(r.governed).toEqual([[call.name, false, 0, undefined, call.input, { governanceDenial: true }]])
    expect(r.outcomes).toEqual(['denied'])
    expect([r.usedThisTurn, r.usedInSession]).toEqual([[call.name], [call.name]])
  })

  it('a question redirected to a drawing is answered, recorded, and counted against nothing', async () => {
    const r = await refuse({ name: 'AskUser', input: { question: 'which?' } }, l => {
      l.uiForce = { reason: 'options' }; l.offeredToolNames = new Set(['AskUser', 'RenderUI']); l.renderUiScoped = () => true
    })
    expect(r.ran).toEqual([])
    expect(r.order).toEqual(['tool.start', 'tool.complete', 'audit'])
    expect(r.results).toEqual([{ type: 'tool_result', tool_use_id: 'call_1', content: [{ type: 'text', text: expect.stringMatching(/^Not asked: /) }] }])
    expect([r.governed, r.outcomes, r.usedThisTurn, r.usedInSession]).toEqual([[], [], ['AskUser'], ['AskUser']])
  })

  it('arguments that are not JSON are the model\'s failure, not a denial: governance is not told of one', async () => {
    const r = await refuse({ name: 'Read', input: { __malformed: true, raw: '{"file', error: 'unparseable JSON' } }, () => {})
    expect(r.ran).toEqual([])
    expect(r.order).toEqual(['toolcall.transport', 'tool.start', 'tool.complete', 'outcome', 'clocks:true', 'router', 'tool-class', 'audit'])
    expect(r.events.find(e => e.type === 'tool.start').input).toEqual({})
    expect(r.governed).toEqual([])
    expect(r.outcomes).toEqual(['failure'])
  })
})
