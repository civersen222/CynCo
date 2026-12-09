/**
 * The thinking cap inside one governance (docs/decisions/2026-12-08-dynamic-thinking-cap.md):
 * what `CyberneticsGovernance` holds between two model calls and hands the pure regulator.
 * The signals here are the ones a stand-in server cannot easily raise in a whole loop: a failed
 * tool call, a rising task error, the run of calls that acted, a cap the server did not hold.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { CyberneticsGovernance } from '../../vsm/cyberneticsGovernance.js'
import { SPARE_WINDOW, UNHELD_LIMIT, type ThinkingCallSealed } from '../../vsm/thinkingCap.js'

let gov: CyberneticsGovernance
afterEach(() => { gov?.close() })

type Made = NonNullable<ReturnType<CyberneticsGovernance['decideThinkingCap']>>

/** Decide and seal one call: the reply spent `reasoning` tokens and made `toolCalls` tool calls. */
function call(over: { newTurn?: boolean; userMessage?: string; reasoning?: number; toolCalls?: number; report?: ThinkingCallSealed['report'] } = {}): Made {
  const made = gov.decideThinkingCap({ launchBudget: 4096, newTurn: over.newTurn ?? false, userMessage: over.userMessage })!
  const reasoning = over.reasoning ?? 100
  gov.observeThinkingCall({
    ...made, enforced: true, authority: 'legacy', unattended: false,
    report: over.report === undefined ? { cap: made.decision.cap < 4096 ? made.decision.cap : null, spent: reasoning, endAsked: false } : over.report,
    reasoningTokens: reasoning, stopReason: 'tool_use', toolCalls: over.toolCalls ?? 1, answerDeltas: 5, firstAnswerMs: 100, wallMs: 200,
  })
  return made
}

describe('when no decision is made', () => {
  it('a launch with no positive budget gives none: the launch flag stands', () => {
    gov = new CyberneticsGovernance()
    for (const launchBudget of [null, -1, 0]) expect(gov.decideThinkingCap({ launchBudget, newTurn: true, userMessage: 'hello there' })).toBeNull()
  })

  it('a paused governance decides nothing', () => {
    gov = new CyberneticsGovernance()
    gov.pause()
    expect(gov.decideThinkingCap({ launchBudget: 4096, newTurn: true, userMessage: 'hello there' })).toBeNull()
    gov.resume()
    expect(gov.decideThinkingCap({ launchBudget: 4096, newTurn: true, userMessage: 'hello there' })).not.toBeNull()
  })
})

describe('what the governance senses between two calls', () => {
  it('classifies the message of a new turn with the variety engine\'s own classifier', () => {
    gov = new CyberneticsGovernance()
    const hard = gov.decideThinkingCap({ launchBudget: 4096, newTurn: true, userMessage: 'fix the crash in the parser' })!
    expect(hard.signals).toMatchObject({ newTurn: true, taskComplexity: 5, messageWords: 6 })
    expect(hard.decision.rule).toBe('hard-task')
    const trivial = gov.decideThinkingCap({ launchBudget: 4096, newTurn: true, userMessage: '  thanks  ' })!
    expect(trivial.signals).toMatchObject({ taskComplexity: 1, messageWords: 1 })
    expect(trivial.decision).toMatchObject({ rule: 'trivial', cap: 2048 })
  })

  it('a new turn with no text (a click) is a new turn whose need is unknown', () => {
    gov = new CyberneticsGovernance()
    const made = gov.decideThinkingCap({ launchBudget: 4096, newTurn: true, userMessage: '' })!
    expect(made.signals).toMatchObject({ taskComplexity: null, messageWords: null })
    expect(made.decision).toMatchObject({ rule: 'new-turn', cap: 4096 })
  })

  it('a tool call that failed since the last call raises the cap, once', () => {
    gov = new CyberneticsGovernance()
    call({ newTurn: true, userMessage: 'look at the three files and say which is largest' })
    gov.onToolResult('Read', false, 5)
    const after = call()
    expect(after.signals.previous).toMatchObject({ toolsFailed: true })
    expect(after.decision.rule).toBe('tool-failed')
    // That call was sealed with no failure after it: the next decision is not raised again for it.
    expect(call().decision.rule).toBe('hold')
  })

  it('a governance denial is not a failed tool call', () => {
    gov = new CyberneticsGovernance()
    call({ newTurn: true, userMessage: 'look at the three files and say which is largest' })
    gov.onToolResult('Read', false, 5, undefined, undefined, { governanceDenial: true })
    expect(call().decision.rule).toBe('hold')
  })

  it('a rising task error raises the cap', () => {
    gov = new CyberneticsGovernance()
    call({ newTurn: true, userMessage: 'look at the three files and say which is largest' })
    ;(gov as any).taskModel.snapshot = () => ({ taskError: 0.6, errorTrend: 'rising' })
    expect(call().decision.rule).toBe('task-error')
  })

  it(`lowers only after ${SPARE_WINDOW} calls in a row that acted with thought to spare`, () => {
    gov = new CyberneticsGovernance()
    const rules = [call({ newTurn: true, userMessage: 'look at the three files and say which is largest' }).decision.rule]
    for (let i = 0; i < SPARE_WINDOW; i++) rules.push(call().decision.rule)
    expect(rules).toEqual(['new-turn', ...Array(SPARE_WINDOW - 1).fill('hold'), 'spare'])
  })

  it('a call that made no tool call, a failed tool call and a new turn each start that run again', () => {
    gov = new CyberneticsGovernance()
    call({ newTurn: true, userMessage: 'look at the three files and say which is largest' })
    call(); call({ toolCalls: 0 })
    expect(call().signals.actedRun).toEqual([])
    call(); call()
    gov.onToolResult('Read', false, 5)
    expect(call().signals.actedRun).toEqual([])
    call(); call()
    expect(call({ newTurn: true, userMessage: 'and now say which of the files is the oldest' }).signals.actedRun).toEqual([])
  })

  it(`counts a cap the server did not hold, and after ${UNHELD_LIMIT} holds the profile's budget`, () => {
    gov = new CyberneticsGovernance()
    call({ newTurn: true, userMessage: 'thanks' }) // trivial: 2048
    for (let i = 0; i < UNHELD_LIMIT; i++) {
      const made = gov.decideThinkingCap({ launchBudget: 4096, newTurn: true, userMessage: 'thanks' })!
      expect(made.decision).toMatchObject({ rule: 'trivial', cap: 2048 })
      gov.observeThinkingCall({
        ...made, enforced: true, authority: 'legacy', unattended: false,
        report: { cap: 2048, spent: 4096, endAsked: true },
        reasoningTokens: 4000, stopReason: 'end_turn', toolCalls: 0, answerDeltas: 9, firstAnswerMs: 100, wallMs: 200,
      })
    }
    const after = gov.decideThinkingCap({ launchBudget: 4096, newTurn: true, userMessage: 'thanks' })!
    expect(after.signals.unheldCaps).toBe(UNHELD_LIMIT)
    expect(after.decision).toMatchObject({ rule: 'unheld', cap: 4096 })
  })

  it('an overrun of the stuck tier\'s own cap is not counted against the regulator', () => {
    gov = new CyberneticsGovernance()
    for (let i = 0; i < 4; i++) {
      const made = gov.decideThinkingCap({ launchBudget: 4096, newTurn: true, userMessage: 'thanks' })!
      gov.observeThinkingCall({
        ...made, enforced: true, authority: 'legacy', unattended: false,
        report: { cap: 64, spent: 900, endAsked: true },
        reasoningTokens: 900, stopReason: 'end_turn', toolCalls: 0, answerDeltas: 9, firstAnswerMs: 100, wallMs: 200,
      })
    }
    expect(gov.decideThinkingCap({ launchBudget: 4096, newTurn: true, userMessage: 'thanks' })!.signals.unheldCaps).toBe(0)
  })
})
