/**
 * The thinking-cap regulator (docs/decisions/2026-12-08-dynamic-thinking-cap.md): a pure
 * function from what System 3 has sensed to a cap in tokens inside the policy's floor and
 * ceiling, with its reason in words. No I/O; the wiring is pinned by
 * engine/__tests__/bridge/dynamicThinkingCap.test.ts.
 */
import { describe, expect, it } from 'vitest'
import {
  SPARE_WINDOW, THINKING_CAP_FLOOR, UNHELD_LIMIT,
  capHeld, decideThinkingCap, sealThinkingCall, thinkingCapBounds,
  type ThinkingCapSignals, type ThinkingCallReading,
} from '../../vsm/thinkingCap.js'

const BOUNDS = { floor: 256, ceiling: 4096 }

function reading(over: Partial<ThinkingCallReading> = {}): ThinkingCallReading {
  return { cap: 4096, reasoningTokens: 2000, endedAt: null, cutWhileReasoning: false, toolCalls: 1, toolsFailed: false, ...over }
}

function signals(over: Partial<ThinkingCapSignals> = {}): ThinkingCapSignals {
  return {
    bounds: BOUNDS, newTurn: false, taskComplexity: null, messageWords: null,
    stuckTurns: 0, previous: reading(), actedRun: [], taskErrorRising: false, unheldCaps: 0,
    ...over,
  }
}

describe('the bounds are policy: the profile\'s launch budget is the ceiling', () => {
  it('a launch budget of 4096 gives floor 256 and ceiling 4096', () => {
    expect(thinkingCapBounds(4096)).toEqual({ floor: THINKING_CAP_FLOOR, ceiling: 4096 })
  })

  it('a ceiling under the floor is its own floor', () => {
    expect(thinkingCapBounds(128)).toEqual({ floor: 128, ceiling: 128 })
  })

  it('no bounds without a positive whole launch budget: unlimited (-1), off (0), unset, not a number', () => {
    for (const budget of [-1, 0, undefined, null, Number.NaN, 12.5, Number.POSITIVE_INFINITY]) {
      expect(thinkingCapBounds(budget as number | null | undefined), String(budget)).toBeNull()
    }
  })
})

describe('what raises the cap', () => {
  it('a new message whose need is not known gets the whole budget, which is the fixed cap of before', () => {
    const d = decideThinkingCap(signals({ newTurn: true, taskComplexity: 4, messageWords: 12, previous: reading({ cap: 512 }) }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('new-turn')
  })

  it('a task the engine classes as hard (debugging and above) gets the whole budget and says so', () => {
    const d = decideThinkingCap(signals({ newTurn: true, taskComplexity: 5, messageWords: 2, previous: null }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('hard-task')
  })

  it('reasoning that was ended by the cap gets the whole budget on the next call of the turn', () => {
    const d = decideThinkingCap(signals({ previous: reading({ cap: 512, reasoningTokens: 540, endedAt: 512 }) }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('cap-reached')
    expect(d.moved).toBe('raised')
    expect(d.reason).toContain('its cap of 512')
  })

  it('reasoning that the stuck tier\'s smaller cap ended is named by the cap it was ended at, not the regulator\'s', () => {
    const d = decideThinkingCap(signals({ previous: reading({ cap: 1024, reasoningTokens: 70, endedAt: 64 }) }))
    expect(d.rule).toBe('cap-reached')
    expect(d.reason).toContain('its cap of 64')
    expect(d.reason).not.toContain('1024')
  })

  it('a failed tool call gets the whole budget, even after calls with thought to spare', () => {
    const d = decideThinkingCap(signals({ previous: reading({ cap: 1024, reasoningTokens: 40, toolsFailed: true }), actedRun: [40, 40, 40] }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('tool-failed')
  })

  it('a rising task error (the contract is going the wrong way) gets the whole budget', () => {
    const d = decideThinkingCap(signals({ taskErrorRising: true, previous: reading({ cap: 1024, reasoningTokens: 40 }), actedRun: [40, 40, 40] }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('task-error')
  })
})

describe('what lowers the cap', () => {
  it('a trivial message (lowest complexity, at most three words) gets half the budget', () => {
    const d = decideThinkingCap(signals({ newTurn: true, taskComplexity: 1, messageWords: 1 }))
    expect(d.cap).toBe(2048)
    expect(d.rule).toBe('trivial')
    expect(d.moved).toBe('lowered')
  })

  it('a longer message of the lowest complexity is not trivial: the keyword classifier calls every plain question simple', () => {
    const d = decideThinkingCap(signals({ newTurn: true, taskComplexity: 1, messageWords: 14 }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('new-turn')
  })

  it('one stuck turn is one repetition, not a loop: the cap is not touched for it', () => {
    const d = decideThinkingCap(signals({ stuckTurns: 1, previous: reading({ cap: 4096, reasoningTokens: 3000 }) }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('hold')
  })

  it('a stuck loop halves the budget from the second stuck turn on, and stops at the floor', () => {
    expect(decideThinkingCap(signals({ stuckTurns: 2 })).cap).toBe(2048)
    expect(decideThinkingCap(signals({ stuckTurns: 3 })).cap).toBe(1024)
    const deep = decideThinkingCap(signals({ stuckTurns: 40 }))
    expect(deep.cap).toBe(256)
    expect(deep.rule).toBe('stuck')
  })

  it('a stuck loop is not given more because its reasoning reached the cap: thinking has not broken it', () => {
    const d = decideThinkingCap(signals({ stuckTurns: 3, previous: reading({ cap: 1024, reasoningTokens: 1100, endedAt: 1024 }) }))
    expect(d.cap).toBe(1024)
    expect(d.rule).toBe('stuck')
  })

  it(`${SPARE_WINDOW} calls in a row that acted, none thinking past an eighth of the cap: half of it, which is still four times the most any of them used`, () => {
    const d = decideThinkingCap(signals({ previous: reading({ cap: 4096, reasoningTokens: 200 }), actedRun: [150, 500, 200] }))
    expect(d.cap).toBe(2048)
    expect(d.rule).toBe('spare')
    expect(d.reason).toContain('500')
    expect(d.cap).toBeGreaterThanOrEqual(4 * 500)
  })

  it('one of them thinking past an eighth of the cap holds it: consecutive calls differ several-fold', () => {
    const d = decideThinkingCap(signals({ previous: reading({ cap: 4096, reasoningTokens: 200 }), actedRun: [150, 811, 200] }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('hold')
  })

  it('fewer such calls than the window is not yet evidence', () => {
    const d = decideThinkingCap(signals({ previous: reading({ cap: 4096, reasoningTokens: 20 }), actedRun: [20, 20] }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('hold')
    expect(d.moved).toBe('held')
  })

  it('repeated, it comes down to the floor and no further', () => {
    let cap = 4096
    for (let i = 0; i < 10; i++) cap = decideThinkingCap(signals({ previous: reading({ cap, reasoningTokens: 10 }), actedRun: [10, 10, 10] })).cap
    expect(cap).toBe(256)
  })

  it('a reply cut at the output limit while still reasoning halves the next cap', () => {
    const d = decideThinkingCap(signals({ previous: reading({ cap: 4096, reasoningTokens: 4000, cutWhileReasoning: true, toolCalls: 0 }) }))
    expect(d.cap).toBe(2048)
    expect(d.rule).toBe('cut-reasoning')
  })
})

describe('when the regulator cannot know or cannot act, the profile\'s number stands', () => {
  it('no reading of a previous call inside a turn: the ceiling', () => {
    const d = decideThinkingCap(signals({ previous: null }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('no-reading')
  })

  it('a reading with no reasoning count holds the cap it had', () => {
    const d = decideThinkingCap(signals({ previous: reading({ cap: 1024, reasoningTokens: null }) }))
    expect(d.cap).toBe(1024)
    expect(d.rule).toBe('hold')
  })

  it(`after ${UNHELD_LIMIT} caps the model server did not hold, every later decision is the ceiling, stuck or not`, () => {
    const d = decideThinkingCap(signals({ unheldCaps: UNHELD_LIMIT, stuckTurns: 3, previous: reading({ cap: 512, reasoningTokens: 10 }), actedRun: [10, 10, 10] }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('unheld')
  })

  it('one unheld cap is not yet a verdict', () => {
    expect(decideThinkingCap(signals({ unheldCaps: UNHELD_LIMIT - 1, stuckTurns: 2 })).rule).toBe('stuck')
  })
})

describe('whether the server held a cap', () => {
  it('reasoning that stopped within the slack of the cap was held; the cap is approximate (about 30 chunks late, several tokens a chunk)', () => {
    expect(capHeld(256, 256)).toBe(true)
    expect(capHeld(256, 560)).toBe(true)
    expect(capHeld(2048, 3200)).toBe(true)
  })

  it('reasoning that ran far past the cap was not, and running on to a launch budget of twice the cap is far past it', () => {
    expect(capHeld(256, 700)).toBe(false)
    expect(capHeld(2048, 4096)).toBe(false)
  })
})

describe('the cap never leaves the bounds', () => {
  it('for every combination of signals it is a whole number between floor and ceiling', () => {
    const caps = [1, 256, 300, 4096, 9999]
    const reasonings = [null, 0, 300, 5000]
    // One assertion at the end: an expect per decision made this the slowest test of the file.
    const outside: string[] = []
    let decided = 0
    for (const bounds of [BOUNDS, { floor: 128, ceiling: 128 }, { floor: 256, ceiling: 300 }, { floor: 256, ceiling: 16384 }]) {
      for (const stuckTurns of [0, 2, 9]) for (const newTurn of [true, false]) for (const unheldCaps of [0, 5])
        for (const taskComplexity of [null, 1, 5]) for (const messageWords of [null, 1, 60])
          for (const actedRun of [[], [5, 5, 5], [5, 9000, 5]])
            for (const cap of caps) for (const reasoningTokens of reasonings)
              for (const flags of [0, 1, 2, 3, 4, 5, 6, 7]) {
                const s: ThinkingCapSignals = {
                  bounds, newTurn, taskComplexity, messageWords, stuckTurns, unheldCaps, actedRun,
                  taskErrorRising: (flags & 1) === 1,
                  previous: flags === 7 ? null : reading({ cap, reasoningTokens, endedAt: (flags & 2) === 2 ? cap : null, cutWhileReasoning: (flags & 4) === 4, toolsFailed: flags === 6, toolCalls: flags % 2 }),
                }
                const d = decideThinkingCap(s)
                decided++
                if (!Number.isInteger(d.cap) || d.cap < bounds.floor || d.cap > bounds.ceiling || d.reason.length === 0) outside.push(`${JSON.stringify(s)} -> ${JSON.stringify(d)}`)
              }
    }
    expect(decided).toBeGreaterThan(100_000)
    expect(outside.slice(0, 5)).toEqual([])
  })
})

describe('sealing a call: what came back becomes the next decision\'s evidence', () => {
  const decision = decideThinkingCap(signals({ previous: reading({ cap: 1024, reasoningTokens: 40 }), actedRun: [40, 40, 40] }))
  const base = {
    signals: signals({ previous: reading({ cap: 1024, reasoningTokens: 40 }), actedRun: [40, 40, 40] }), decision,
    enforced: true, authority: 'legacy' as const, unattended: false,
    report: null, reasoningTokens: 30, stopReason: 'tool_use', toolCalls: 1, answerDeltas: 12, firstAnswerMs: 900, wallMs: 1500,
  }

  it('the decision under test is a cap of 512 by the spare rule', () => {
    expect(decision).toMatchObject({ cap: 512, rule: 'spare' })
  })

  it('a capped call that the provider ended reads as ended at that cap, and held when it stopped near it', () => {
    const sealed = sealThinkingCall({ ...base, report: { cap: 512, spent: 560, endAsked: true } })
    expect(sealed.reading).toEqual({ cap: 512, reasoningTokens: 560, endedAt: 512, cutWhileReasoning: false, toolCalls: 1 })
    expect(sealed.snapshot).toMatchObject({ cap: 512, floor: 256, ceiling: 4096, onRequest: 512, reasoningTokens: 560, endedByCap: true, held: true, enforced: true, firstAnswerMs: 900 })
    expect(sealed.unheld).toBe(false)
  })

  it('reasoning that ran far past a cap the server was asked to end is a cap that did not hold', () => {
    const sealed = sealThinkingCall({ ...base, report: { cap: 512, spent: 3000, endAsked: true } })
    expect(sealed.snapshot.held).toBe(false)
    expect(sealed.unheld).toBe(true)
  })

  it('an uncapped call is counted by the provider too: its report has no cap', () => {
    const atCeiling = decideThinkingCap(signals({ newTurn: true, taskComplexity: 4, messageWords: 9 }))
    const sealed = sealThinkingCall({ ...base, signals: signals({ newTurn: true }), decision: atCeiling, report: { cap: null, spent: 1800, endAsked: false }, reasoningTokens: 7 })
    expect(sealed.snapshot).toMatchObject({ cap: 4096, onRequest: null, reasoningTokens: 1800, endedByCap: false, held: null })
    expect(sealed.reading).toMatchObject({ cap: 4096, reasoningTokens: 1800, endedAt: null })
    expect(sealed.journal.outcome).toMatchObject({ wouldHaveEnded: false })
  })

  it('the stuck tier\'s cap on the request is not the regulator\'s: the frame says what the request carried, and its overrun is not counted against the regulator', () => {
    const sealed = sealThinkingCall({ ...base, report: { cap: 64, spent: 70, endAsked: true } })
    expect(sealed.snapshot).toMatchObject({ cap: 512, onRequest: 64, endedByCap: true, held: true })
    expect(sealed.reading).toMatchObject({ cap: 512, endedAt: 64 })
    const overrun = sealThinkingCall({ ...base, report: { cap: 64, spent: 900, endAsked: true } })
    expect(overrun.snapshot.held).toBe(false)
    expect(overrun.unheld).toBe(false)
  })

  it('an advised call carried no cap: it is not "ended", but one that thought past the advised cap would have been, and the shadow regulator reads it so', () => {
    const sealed = sealThinkingCall({ ...base, enforced: false, authority: 'advisory', unattended: true, report: { cap: null, spent: 800, endAsked: false } })
    expect(sealed.snapshot).toMatchObject({ onRequest: null, endedByCap: false, held: null, enforced: false, authority: 'advisory' })
    expect(sealed.journal.outcome).toMatchObject({ endedByCap: false, wouldHaveEnded: true, reasoningTokens: 800 })
    expect(sealed.reading.endedAt).toBe(512)
    expect(sealed.unheld).toBe(false)
  })

  it('an advised call that stayed under the advised cap would not have been ended', () => {
    const sealed = sealThinkingCall({ ...base, enforced: false, authority: 'advisory', unattended: true, report: { cap: null, spent: 100, endAsked: false } })
    expect(sealed.journal.outcome).toMatchObject({ wouldHaveEnded: false })
    expect(sealed.reading.endedAt).toBeNull()
  })

  it('with no report from the provider (it saw no reasoning) the loop\'s own count stands', () => {
    expect(sealThinkingCall({ ...base, report: null, reasoningTokens: 0 }).reading.reasoningTokens).toBe(0)
  })

  it('a reply cut at the output limit with no answer delta was cut while reasoning', () => {
    const sealed = sealThinkingCall({ ...base, stopReason: 'max_tokens', answerDeltas: 0, toolCalls: 0, report: { cap: null, spent: 4000, endAsked: false } })
    expect(sealed.reading.cutWhileReasoning).toBe(true)
    expect(sealThinkingCall({ ...base, stopReason: 'max_tokens', answerDeltas: 50 }).reading.cutWhileReasoning).toBe(false)
  })

  it('the journal entry carries the inputs, the decision in words and what came back', () => {
    const sealed = sealThinkingCall({ ...base, report: { cap: 512, spent: 100, endAsked: false } })
    expect(sealed.journal.input).toMatchObject({ floor: 256, ceiling: 4096, newTurn: false, stuckTurns: 0, taskErrorRising: false, unheldCaps: 0, unattended: false, actedRun: [40, 40, 40], previous: { cap: 1024, reasoningTokens: 40 } })
    expect(sealed.journal.decision).toMatchObject({ kind: 'thinking-cap', cap: 512, rule: 'spare', moved: 'lowered', enforced: true, authority: 'legacy', onRequest: 512 })
    expect(typeof sealed.journal.decision.reason).toBe('string')
    expect(sealed.journal.outcome).toMatchObject({ reasoningTokens: 100, endedByCap: false, wouldHaveEnded: false, held: null, cutWhileReasoning: false, stopReason: 'tool_use', toolCalls: 1, answerDeltas: 12, firstAnswerMs: 900, wallMs: 1500 })
  })
})
