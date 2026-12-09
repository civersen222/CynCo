import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { vsm } from '../../cybernetics-core/src/index.js'
import {
  SENSING_SLOWDOWN_ALLOWED,
  PairChannels,
  countTerms,
  generatingIndices,
  numbersUp,
  pairLoads,
  writeSpeed,
  type GeneratingCall,
} from '../../vsm/channelLoads.js'

/**
 * Slice 0 of docs/decisions/2026-11-30-cybernetic-inference-engine-design.md (F300): the six
 * channel loads of the pair agent and generating, computed from what a model call already reports.
 *
 * The data is recorded, not written for the test: `generating-pair-recorded.json` was cut from a
 * copy of the governance database and from the ledger (its `_about` says how). The expected
 * figures below are worked out here from the same rows by plain sums, not by the code under test.
 */
type Cost = {
  prefillTokens: number | null; cachedTokens: number | null; decodeTokens: number | null
  prefillMs: number | null; decodeMs: number | null; wallMs: number | null; slot: number | null
  draftTokens: number | null; draftAcceptedTokens: number | null; source: string | null
}
type Recorded = {
  mission: { turns: { stuckTurns: number; temperatureAdjust: number | null; cost: Cost }[] }
  chat: { turns: { cost: Cost }[] }
}
const recorded = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'generating-pair-recorded.json'), 'utf8')) as Recorded

/** A dispatched mission runs with per-token probabilities off (engine/missionEnv.ts). */
const missionCalls: GeneratingCall[] = recorded.mission.turns.map((t, i) => ({
  ...t.cost,
  sensed: false,
  // What the ledger holds of the command channel: the variety temperature move of this call, and
  // the stuck count the agent held when it made the call (the frame of the call before).
  terms: countTerms({
    temperatureMoved: (t.temperatureAdjust ?? 0) !== 0,
    toolsWithheld: 0,
    toolChoiceForced: false,
    stuckSignalled: i > 0 && recorded.mission.turns[i - 1]!.stuckTurns > 0,
  }),
}))
/** An interactive engine asks for them: the rule, not a recorded fact (the fixture's `_about`). */
const chatCalls: GeneratingCall[] = recorded.chat.turns.map(t => ({ ...t.cost, sensed: true }))

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
const speedOf = (costs: Cost[]) => sum(costs.map(c => c.decodeTokens!)) / (sum(costs.map(c => c.decodeMs!)) / 1000)
const missionTps = speedOf(recorded.mission.turns.map(t => t.cost))
const chatTps = speedOf(recorded.chat.turns.map(t => t.cost))

describe('what the recorded calls say (the fixture itself)', () => {
  it('holds a mission and a chat on the two speeds the engine has measured since 2026-11-06', () => {
    expect(recorded.mission.turns).toHaveLength(39)
    expect(recorded.chat.turns).toHaveLength(26)
    // 114 tok/s without per-token probabilities and 44 with them (engine/missionEnv.ts); these two
    // sessions wrote at 92.8 and 34.7.
    expect(missionTps).toBeCloseTo(92.8, 1)
    expect(chatTps).toBeCloseTo(34.7, 1)
  })
})

describe('writeSpeed: tokens written over the time spent writing them', () => {
  it('is the ratio of the sums, so a short call does not weigh as much as a long one', () => {
    expect(writeSpeed(missionCalls)).toBeCloseTo(missionTps, 6)
    expect(writeSpeed(chatCalls)).toBeCloseTo(chatTps, 6)
  })

  it('is null when no call was measured: nothing measured is not a speed of zero', () => {
    expect(writeSpeed([])).toBeNull()
    expect(writeSpeed([{ prefillTokens: null, cachedTokens: null, decodeTokens: null, prefillMs: null, decodeMs: null }])).toBeNull()
    expect(writeSpeed([{ prefillTokens: 1, cachedTokens: 1, decodeTokens: 10, prefillMs: 1, decodeMs: 0 }])).toBeNull()
  })
})

describe('numbersUp: what one call reports upward', () => {
  it('counts the five timing numbers of a call from before the guess-ahead counts were kept', () => {
    // Every row of the fixture is from November: five numbers, no draft counts, no slot.
    for (const c of missionCalls) expect(numbersUp(c)).toBe(5)
  })

  it('counts the draft counts and the stop reason when they came up too (F268, F270)', () => {
    const call: GeneratingCall = { ...missionCalls[0]!, draftTokens: 120, draftAcceptedTokens: 80, stopReason: 'tool_use' }
    expect(numbersUp(call)).toBe(8)
  })

  it('does not count what did not come up', () => {
    expect(numbersUp({ prefillTokens: null, cachedTokens: null, decodeTokens: null, prefillMs: null, decodeMs: null })).toBe(0)
  })
})

describe('countTerms: the request terms the agent set away from its standing configuration', () => {
  it('is zero for a call sent as configured', () => {
    expect(countTerms({ temperatureMoved: false, toolsWithheld: 0, toolChoiceForced: false, stuckSignalled: false })).toBe(0)
  })

  it('counts each kind of term once, however many tools were withheld', () => {
    expect(countTerms({ temperatureMoved: true, toolsWithheld: 7, toolChoiceForced: true, stuckSignalled: true })).toBe(4)
  })

  it('counts a thinking cap the regulator put on the request as one more term, and its absence as none', () => {
    const plain = { temperatureMoved: false, toolsWithheld: 0, toolChoiceForced: false, stuckSignalled: false }
    expect(countTerms({ ...plain, thinkingCapped: true })).toBe(1)
    expect(countTerms({ ...plain, thinkingCapped: false })).toBe(0)
    expect(countTerms({ temperatureMoved: true, toolsWithheld: 7, toolChoiceForced: true, stuckSignalled: true, thinkingCapped: true })).toBe(5)
  })
})

describe('pairLoads: the six channels of the pair agent and generating, from a mission', () => {
  const loads = pairLoads(missionCalls)

  it('names the pair and counts its calls', () => {
    expect(loads.pair).toBe('agent/generating')
    expect(loads.calls).toBe(39)
  })

  it('reads coordination and audit as zero, with nothing carrying them', () => {
    for (const ch of ['S2Coordination', 'S3StarAudit'] as const) {
      expect(loads[ch].load).toBe(0)
      expect(loads[ch].carrier).toBeNull()
      expect(loads[ch].capacity).toBeNull()
      expect(loads[ch].overloaded).toBeNull()
    }
  })

  it('loads the command channel with the terms the record holds', () => {
    const expected = sum(missionCalls.map(c => c.terms!)) / missionCalls.length
    expect(expected).toBeGreaterThan(0) // the variety temperature moved on some of these calls
    expect(loads.S3Command.load).toBeCloseTo(expected, 9)
    expect(loads.S3Command.unit).toBe('terms per call')
    expect(loads.S3Command.capacity).toBeNull()
  })

  it('loads the environmental channel with the tokens that went in and came out', () => {
    const costs = recorded.mission.turns.map(t => t.cost)
    const prompt = sum(costs.map(c => c.prefillTokens! + c.cachedTokens!)) / 39
    const written = sum(costs.map(c => c.decodeTokens!)) / 39
    expect(loads.EnvironmentalInteraction.load).toBeCloseTo(prompt + written, 6)
    expect(loads.EnvironmentalInteraction.parts).toMatchObject({ promptTokens: expect.closeTo(prompt, 6), writtenTokens: expect.closeTo(written, 6) })
    expect(loads.EnvironmentalInteraction.unit).toBe('tokens per call')
    // The ledger row's own totals say the same: 89,476 + 968,632 read, 37,285 written.
    expect(Math.round(prompt * 39)).toBe(89476 + 968632)
    expect(Math.round(written * 39)).toBe(37285)
  })

  it('loads the upward channel with the rate of its source, and shows its capacity as unmeasured', () => {
    expect(loads.S1UpwardVariety.load).toBeCloseTo(missionTps, 6)
    expect(loads.S1UpwardVariety.unit).toBe('tokens per second')
    expect(loads.S1UpwardVariety.capacity).toBeNull()
    expect(loads.S1UpwardVariety.utilization).toBeNull()
    expect(loads.S1UpwardVariety.overloaded).toBeNull()
    expect(loads.S1UpwardVariety.parts).toMatchObject({ numbersPerCall: 5, unsensedTokPerSec: expect.closeTo(missionTps, 6), sensedTokPerSec: null })
  })

  it('reads no pain: this mission had no stream error and no stall', () => {
    expect(loads.AlgedonicAlerts.load).toBe(0)
    expect(loads.AlgedonicAlerts.carrier).not.toBeNull()
  })
})

describe('pairLoads: the upward channel when per-token probabilities are on', () => {
  it('reads overloaded: the channel reports on 34.7 tok/s of a source that writes 92.8', () => {
    const up = pairLoads([...missionCalls, ...chatCalls]).S1UpwardVariety
    expect(up.load).toBeCloseTo(missionTps, 6)
    // The capacity is the source rate the channel can report on at the allowed slowdown (goal 4).
    expect(up.capacity).toBeCloseTo(chatTps / (1 - SENSING_SLOWDOWN_ALLOWED), 6)
    expect(up.utilization).toBeCloseTo(missionTps * (1 - SENSING_SLOWDOWN_ALLOWED) / chatTps, 6)
    expect(up.utilization!).toBeGreaterThan(2.5)
    expect(up.overloaded).toBe(true)
    expect(up.carrier).toContain('probability row')
  })

  it('does not call it overloaded on sensed calls alone: the free rate of the source is not known', () => {
    const up = pairLoads(chatCalls).S1UpwardVariety
    expect(up.load).toBeCloseTo(chatTps, 6)
    expect(up.capacity).toBeNull()
    expect(up.overloaded).toBeNull()
  })

  it('takes a free rate measured elsewhere when the caller states one', () => {
    const up = pairLoads(chatCalls, { unsensedTokPerSec: missionTps }).S1UpwardVariety
    expect(up.load).toBeCloseTo(missionTps, 6)
    expect(up.overloaded).toBe(true)
  })

  it('reads adequate when sensing costs no more than the allowed share (made-up speeds)', () => {
    const call = (decodeMs: number, sensed: boolean): GeneratingCall =>
      ({ prefillTokens: 10, cachedTokens: 0, decodeTokens: 1000, prefillMs: 5, decodeMs, sensed })
    // 100 tok/s free, 98 tok/s sensed: a slowdown of 2 %.
    const up = pairLoads([call(10_000, false), call(1000 / 98 * 1000, true)]).S1UpwardVariety
    expect(up.overloaded).toBe(false)
    expect(up.utilization!).toBeLessThan(1)
    // 100 against 90: 10 %.
    expect(pairLoads([call(10_000, false), call(1000 / 90 * 1000, true)]).S1UpwardVariety.overloaded).toBe(true)
  })

  it('leaves a call whose record does not say out of both speeds', () => {
    const unknown = chatCalls.map(c => ({ ...c, sensed: null }))
    const up = pairLoads(unknown).S1UpwardVariety
    expect(up.load).toBeCloseTo(chatTps, 6) // the source as it ran
    expect(up.parts).toMatchObject({ sensedTokPerSec: null, unsensedTokPerSec: null })
    expect(up.capacity).toBeNull()
  })
})

describe('pairLoads: what the record cannot show is null, not zero', () => {
  it('has no command load when no call says what was sent', () => {
    const bare = missionCalls.map(({ terms: _terms, ...c }) => c)
    expect(pairLoads(bare).S3Command.load).toBeNull()
  })

  it('has no loads without calls, except the two channels nothing carries', () => {
    const none = pairLoads([])
    expect(none.calls).toBe(0)
    expect(none.S3Command.load).toBeNull()
    expect(none.EnvironmentalInteraction.load).toBeNull()
    expect(none.S1UpwardVariety.load).toBeNull()
    expect(none.AlgedonicAlerts.load).toBeNull()
    expect(none.S2Coordination.load).toBe(0)
    expect(none.S3StarAudit.load).toBe(0)
  })

  it('counts pain that came from generating', () => {
    const hurt = missionCalls.map((c, i) => (i === 3 ? { ...c, pains: 2 } : c))
    expect(pairLoads(hurt).AlgedonicAlerts.load).toBeCloseTo(2 / 39, 9)
  })
})

describe('generatingIndices: actuality, capability and potentiality', () => {
  it("gives the record's table for missions since 2026-11-07", () => {
    const i = generatingIndices({ actuality: 83.6, capability: 119.6, potentiality: 262 })
    expect(i.productivity).toBeCloseTo(0.70, 2)
    expect(i.latency).toBeCloseTo(0.46, 2)
    expect(i.performance).toBeCloseTo(0.32, 2)
    expect(i.note).toBeNull()
  })

  it('gives no index for a reference that was not stated', () => {
    const i = generatingIndices({ actuality: 83.6, capability: null, potentiality: null })
    expect(i).toMatchObject({ actuality: 83.6, productivity: null, latency: null, performance: null })
    expect(i.note).toBeNull()
  })

  it('gives productivity alone when only the capability is stated', () => {
    const i = generatingIndices({ actuality: 83.6, capability: 119.6, potentiality: null })
    expect(i.productivity).toBeCloseTo(0.70, 2)
    expect(i.latency).toBeNull()
    expect(i.performance).toBeNull()
  })

  it('refuses in words, and does not throw, when the actuality is above the stated capability', () => {
    // Qwen4 writes 252 tok/s here; held against Qwen3.8's 119.6 the library's invariant refuses.
    const i = generatingIndices({ actuality: 252, capability: 119.6, potentiality: 262 })
    expect(i.productivity).toBeNull()
    expect(i.latency).toBeNull()
    expect(i.performance).toBeNull()
    expect(i.note).toContain('cannot exceed capability')
  })

  it('has no reading before anything was measured', () => {
    const i = generatingIndices({ actuality: null, capability: 119.6, potentiality: 262 })
    expect(i).toMatchObject({ actuality: null, productivity: null, latency: null, performance: null })
  })
})

describe('PairChannels: the library\'s channel set for the pair, fed call by call', () => {
  it('is a ChannelSet of the vendored library, not a channel type of its own', () => {
    const pair = new PairChannels()
    expect(pair.set).toBeInstanceOf(vsm.ChannelSet)
    expect(pair.set.get(vsm.VerticalChannel.S1UpwardVariety)).toBeInstanceOf(vsm.ChannelState)
  })

  it('reads nothing before the first call', () => {
    const snap = new PairChannels().snapshot()
    expect(snap.calls).toBe(0)
    expect(snap.S1UpwardVariety.load).toBeNull()
    expect(snap.S2Coordination.load).toBe(0)
  })

  it('shows the last call\'s loads, and the session\'s two write speeds on the upward channel', () => {
    const pair = new PairChannels()
    for (const c of missionCalls) pair.observe(c)
    const afterMission = pair.snapshot()
    expect(afterMission.calls).toBe(39)
    const last = recorded.mission.turns[38]!.cost
    expect(afterMission.EnvironmentalInteraction.load).toBe(last.prefillTokens! + last.cachedTokens! + last.decodeTokens!)
    expect(afterMission.S1UpwardVariety.load).toBeCloseTo(missionTps, 6)
    expect(afterMission.S1UpwardVariety.overloaded).toBeNull()

    for (const c of chatCalls) pair.observe(c)
    const up = pair.snapshot().S1UpwardVariety
    expect(up.load).toBeCloseTo(missionTps, 6)
    expect(up.capacity).toBeCloseTo(chatTps / (1 - SENSING_SLOWDOWN_ALLOWED), 6)
    expect(up.overloaded).toBe(true)
    // The same figures are in the library's own channel state.
    const state = pair.set.get(vsm.VerticalChannel.S1UpwardVariety)
    expect(state.currentLoad).toBeCloseTo(missionTps, 6)
    expect(state.capacity).toBeCloseTo(chatTps / (1 - SENSING_SLOWDOWN_ALLOWED), 6)
    expect(state.isOverloaded()).toBe(true)
  })

  it('never reports a channel overloaded on a capacity nobody measured', () => {
    const pair = new PairChannels()
    for (const c of missionCalls) pair.observe(c)
    const snap = pair.snapshot()
    for (const ch of vsm.VERTICAL_CHANNEL_ALL) {
      expect(snap[ch].capacity, ch).toBeNull()
      expect(snap[ch].overloaded, ch).toBeNull()
      expect(snap[ch].utilization, ch).toBeNull()
    }
  })

  it('gives a snapshot that survives JSON, as a status frame needs', () => {
    const pair = new PairChannels()
    for (const c of [...missionCalls, ...chatCalls]) pair.observe(c)
    const snap = pair.snapshot()
    expect(JSON.parse(JSON.stringify(snap))).toEqual(snap)
  })
})
