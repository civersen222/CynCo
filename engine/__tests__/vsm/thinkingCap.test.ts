/**
 * The thinking-cap regulator (docs/decisions/2026-12-08-dynamic-thinking-cap.md): a pure
 * function from what System 3 has sensed to a cap in tokens inside the policy's floor and
 * ceiling, with its reason in words. No I/O; the wiring is pinned by
 * engine/__tests__/bridge/dynamicThinkingCap.test.ts.
 */
import { describe, expect, it } from 'vitest'
import {
  THINKING_CAP_FLOOR, UNHELD_LIMIT,
  capHeld, decideThinkingCap, thinkingCapBounds,
  type ThinkingCapSignals, type ThinkingCallReading,
} from '../../vsm/thinkingCap.js'

const BOUNDS = { floor: 256, ceiling: 4096 }

function reading(over: Partial<ThinkingCallReading> = {}): ThinkingCallReading {
  return { cap: 4096, reasoningTokens: 2000, endedByCap: false, cutWhileReasoning: false, toolCalls: 1, toolsFailed: false, ...over }
}

function signals(over: Partial<ThinkingCapSignals> = {}): ThinkingCapSignals {
  return {
    bounds: BOUNDS, newTurn: false, taskComplexity: null, messageWords: null,
    stuckTurns: 0, previous: reading(), taskErrorRising: false, unheldCaps: 0,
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
    const d = decideThinkingCap(signals({ previous: reading({ cap: 512, reasoningTokens: 540, endedByCap: true }) }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('cap-reached')
    expect(d.moved).toBe('raised')
    expect(d.reason).toContain('512')
  })

  it('a failed tool call gets the whole budget, even when the last call had thought to spare', () => {
    const d = decideThinkingCap(signals({ previous: reading({ cap: 1024, reasoningTokens: 40, toolsFailed: true }) }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('tool-failed')
  })

  it('a rising task error (the contract is going the wrong way) gets the whole budget', () => {
    const d = decideThinkingCap(signals({ taskErrorRising: true, previous: reading({ cap: 1024, reasoningTokens: 40 }) }))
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

  it('a stuck loop halves the budget for each stuck turn, and stops at the floor', () => {
    expect(decideThinkingCap(signals({ stuckTurns: 1 })).cap).toBe(2048)
    expect(decideThinkingCap(signals({ stuckTurns: 2 })).cap).toBe(1024)
    const deep = decideThinkingCap(signals({ stuckTurns: 40 }))
    expect(deep.cap).toBe(256)
    expect(deep.rule).toBe('stuck')
  })

  it('a stuck loop is not given more because its reasoning reached the cap: thinking has not broken it', () => {
    const d = decideThinkingCap(signals({ stuckTurns: 2, previous: reading({ cap: 1024, reasoningTokens: 1100, endedByCap: true }) }))
    expect(d.cap).toBe(1024)
    expect(d.rule).toBe('stuck')
  })

  it('a call that acted with a quarter or less of its cap used halves the next cap, down to the floor and no further', () => {
    const first = decideThinkingCap(signals({ previous: reading({ cap: 4096, reasoningTokens: 900 }) }))
    expect(first.cap).toBe(2048)
    expect(first.rule).toBe('spare')
    let cap = first.cap
    for (let i = 0; i < 10; i++) cap = decideThinkingCap(signals({ previous: reading({ cap, reasoningTokens: 10 }) })).cap
    expect(cap).toBe(256)
  })

  it('thought to spare with no tool call is no evidence of a routine step: the cap holds', () => {
    const d = decideThinkingCap(signals({ previous: reading({ cap: 2048, reasoningTokens: 100, toolCalls: 0 }) }))
    expect(d.cap).toBe(2048)
    expect(d.rule).toBe('hold')
    expect(d.moved).toBe('held')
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
    const d = decideThinkingCap(signals({ unheldCaps: UNHELD_LIMIT, stuckTurns: 2, previous: reading({ cap: 512, reasoningTokens: 10 }) }))
    expect(d.cap).toBe(4096)
    expect(d.rule).toBe('unheld')
  })

  it('one unheld cap is not yet a verdict', () => {
    expect(decideThinkingCap(signals({ unheldCaps: UNHELD_LIMIT - 1, stuckTurns: 1 })).rule).toBe('stuck')
  })
})

describe('whether the server held a cap', () => {
  it('reasoning that stopped within the slack of the cap was held; the cap is approximate (about 30 chunks late)', () => {
    expect(capHeld(256, 256)).toBe(true)
    expect(capHeld(256, 380)).toBe(true)
    expect(capHeld(2048, 2300)).toBe(true)
  })

  it('reasoning that ran far past the cap was not', () => {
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
      for (const stuckTurns of [0, 1, 9]) for (const newTurn of [true, false]) for (const unheldCaps of [0, 5])
        for (const taskComplexity of [null, 1, 5]) for (const messageWords of [null, 1, 60])
          for (const cap of caps) for (const reasoningTokens of reasonings)
            for (const flags of [0, 1, 2, 3, 4, 5, 6, 7]) {
              const s: ThinkingCapSignals = {
                bounds, newTurn, taskComplexity, messageWords, stuckTurns, unheldCaps,
                taskErrorRising: (flags & 1) === 1,
                previous: flags === 7 ? null : reading({ cap, reasoningTokens, endedByCap: (flags & 2) === 2, cutWhileReasoning: (flags & 4) === 4, toolsFailed: flags === 6, toolCalls: flags % 2 }),
              }
              const d = decideThinkingCap(s)
              decided++
              if (!Number.isInteger(d.cap) || d.cap < bounds.floor || d.cap > bounds.ceiling || d.reason.length === 0) outside.push(`${JSON.stringify(s)} -> ${JSON.stringify(d)}`)
            }
    }
    expect(decided).toBeGreaterThan(10_000)
    expect(outside.slice(0, 5)).toEqual([])
  })
})
