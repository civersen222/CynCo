/**
 * Tests for variety-driven control signals.
 */

import { describe, it, expect, beforeEach } from 'bun:test'
import { computeControlSignals, applyNudgeTemperature } from '../../vsm/controlSignals.js'
import { resetParams, setParam } from '../../vsm/governanceParams.js'
import { CyberneticsGovernance } from '../../vsm/cyberneticsGovernance.js'

beforeEach(() => {
  resetParams()
})

describe('computeControlSignals', () => {
  it('raises temperature when entropy is low (hammering)', () => {
    // Default low threshold is 0.5 — entropy 0.1 is clearly below it
    const result = computeControlSignals({
      toolEntropy: 0.1,
      activeToolCount: 5,
      stuckTurns: 0,
      baseTemperature: 0.7,
    })
    expect(result.temperatureAdjust).toBe(0.1)
    expect(result.temperature).toBeGreaterThan(0.7)
    expect(result.widenToolSet).toBe(true)
  })

  it('lowers temperature when entropy is high (thrashing)', () => {
    // With 5 tools: maxEntropy = log2(5) ≈ 2.32
    // highThreshold = 2.32 - 0.2 = 2.12
    // entropy 2.2 > 2.12  → thrashing
    const result = computeControlSignals({
      toolEntropy: 2.2,
      activeToolCount: 5,
      stuckTurns: 0,
      baseTemperature: 0.7,
    })
    expect(result.temperatureAdjust).toBe(-0.1)
    expect(result.temperature).toBeLessThan(0.7)
    expect(result.widenToolSet).toBe(false)
  })

  it('makes no adjustment when entropy is balanced', () => {
    // entropy 1.0 — between low threshold (0.5) and high threshold (~2.12)
    const result = computeControlSignals({
      toolEntropy: 1.0,
      activeToolCount: 5,
      stuckTurns: 0,
      baseTemperature: 0.7,
    })
    expect(result.temperatureAdjust).toBe(0)
    expect(result.temperature).toBe(0.7)
  })

  it('clamps temperature to floor', () => {
    // floor = 0.3 by default; base=0.35, adjust=-0.1 → raw=0.25 → clamped to 0.3
    const result = computeControlSignals({
      toolEntropy: 2.2,
      activeToolCount: 5,
      stuckTurns: 0,
      baseTemperature: 0.35,
    })
    expect(result.temperature).toBeCloseTo(0.3, 5)
  })

  it('clamps temperature to ceiling', () => {
    // ceiling = 1.0 by default; base=0.95, adjust=+0.1 → raw=1.05 → clamped to 1.0
    const result = computeControlSignals({
      toolEntropy: 0.1,
      activeToolCount: 5,
      stuckTurns: 0,
      baseTemperature: 0.95,
    })
    expect(result.temperature).toBeCloseTo(1.0, 5)
  })

  it('raises bestOfN budget when stuck >= 3', () => {
    const result = computeControlSignals({
      toolEntropy: 1.0,
      activeToolCount: 5,
      stuckTurns: 3,
      baseTemperature: 0.7,
    })
    expect(result.bestOfNBudget).toBe(4)
  })

  it('raises bestOfN budget when entropy is low', () => {
    const result = computeControlSignals({
      toolEntropy: 0.1,
      activeToolCount: 5,
      stuckTurns: 0,
      baseTemperature: 0.7,
    })
    expect(result.bestOfNBudget).toBe(4)
  })

  it('default bestOfN budget is 2', () => {
    const result = computeControlSignals({
      toolEntropy: 1.0,
      activeToolCount: 5,
      stuckTurns: 0,
      baseTemperature: 0.7,
    })
    expect(result.bestOfNBudget).toBe(2)
  })
})

describe('control signals without a reading (F270)', () => {
  it('a null entropy (no tool history) moves nothing and widens nothing', () => {
    const result = computeControlSignals({
      toolEntropy: null,
      activeToolCount: 5,
      stuckTurns: 0,
      baseTemperature: 0.7,
    })
    expect(result.temperatureAdjust).toBe(0)
    expect(result.temperature).toBe(0.7)
    expect(result.widenToolSet).toBe(false)
    expect(result.bestOfNBudget).toBe(2)
  })

  it('a null entropy still honours stuck turns for the best-of-N budget', () => {
    const result = computeControlSignals({
      toolEntropy: null,
      activeToolCount: 5,
      stuckTurns: 3,
      baseTemperature: 0.7,
    })
    expect(result.bestOfNBudget).toBe(4)
    expect(result.widenToolSet).toBe(false)
  })

  it('a fractional bestofn.budget gives a whole number of at least 1', () => {
    setParam('bestofn.budget', 1.77)
    const fractional = computeControlSignals({
      toolEntropy: 1.0,
      activeToolCount: 5,
      stuckTurns: 0,
      baseTemperature: 0.7,
    })
    expect(fractional.bestOfNBudget).toBe(2)
    expect(Number.isInteger(fractional.bestOfNBudget)).toBe(true)

    setParam('bestofn.budget', 0.4)
    const low = computeControlSignals({
      toolEntropy: 1.0,
      activeToolCount: 5,
      stuckTurns: 0,
      baseTemperature: 0.7,
    })
    expect(low.bestOfNBudget).toBe(1)
  })
})

describe('CyberneticsGovernance.getControlSignals (F270)', () => {
  it('a fresh session has no tool history, so the base temperature and no widening', () => {
    const gov = new CyberneticsGovernance()
    const signals = gov.getControlSignals(0.7)
    expect(signals.temperatureAdjust).toBe(0)
    expect(signals.temperature).toBe(0.7)
    expect(signals.widenToolSet).toBe(false)
  })

  it('after tool history is recorded through onToolResult, the reading is real', () => {
    const gov = new CyberneticsGovernance()
    // One tool used for every call: entropy is 0, which is low, so the signal reacts.
    for (let i = 0; i < 6; i++) gov.onToolResult('Read', true, 1)
    const signals = gov.getControlSignals(0.7)
    expect(signals.widenToolSet).toBe(true)
    expect(signals.temperatureAdjust).toBe(0.1)
  })
})

describe('applyNudgeTemperature', () => {
  it('does nothing at 0 or 1 consecutive nudges', () => {
    expect(applyNudgeTemperature(0.7, 0)).toBe(0.7)
    expect(applyNudgeTemperature(0.7, 1)).toBe(0.7)
  })

  it('cools by 0.2 at 2+ consecutive nudges', () => {
    expect(applyNudgeTemperature(0.7, 2)).toBeCloseTo(0.5, 5)
    expect(applyNudgeTemperature(0.7, 5)).toBeCloseTo(0.5, 5)
  })

  it('clamps to the governance temperature floor', () => {
    // default variety.temperature_floor is 0.3
    expect(applyNudgeTemperature(0.4, 3)).toBeCloseTo(0.3, 5)
  })
})
