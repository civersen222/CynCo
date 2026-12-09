/**
 * The thinking cap's switch and its ceiling (docs/decisions/2026-12-08-dynamic-thinking-cap.md):
 * `LOCALCODE_THINKING_CAP` names one of three modes, and the ceiling is the launch's
 * `--reasoning-budget`, resolved in one place for the launch flag and for the regulator.
 */
import { describe, expect, it } from 'vitest'
import { launchReasoningBudget, reasoningBudgetArg, thinkingCapMode, thinkingCapModeNote } from '../config.js'
import { buildServerArgs } from '../llama/processManager.js'

describe('LOCALCODE_THINKING_CAP', () => {
  it('unset, empty or auto is the default mode', () => {
    expect(thinkingCapMode({})).toBe('auto')
    expect(thinkingCapMode({ LOCALCODE_THINKING_CAP: '' })).toBe('auto')
    expect(thinkingCapMode({ LOCALCODE_THINKING_CAP: ' Auto ' })).toBe('auto')
  })

  it('fixed and enforce are named', () => {
    expect(thinkingCapMode({ LOCALCODE_THINKING_CAP: 'fixed' })).toBe('fixed')
    expect(thinkingCapMode({ LOCALCODE_THINKING_CAP: 'ENFORCE' })).toBe('enforce')
  })

  it('a value that names no mode is read as fixed, the state that changes nothing, and is said', () => {
    expect(thinkingCapMode({ LOCALCODE_THINKING_CAP: 'off' })).toBe('fixed')
    expect(thinkingCapModeNote({ LOCALCODE_THINKING_CAP: 'off' })).toBe('LOCALCODE_THINKING_CAP=off is not a mode (auto, enforce, fixed): read as fixed, the launch budget alone')
    for (const named of [undefined, '', 'auto', 'fixed', 'enforce']) expect(thinkingCapModeNote({ LOCALCODE_THINKING_CAP: named })).toBeNull()
  })
})

describe('the launch budget is resolved once, for the flag and for the ceiling', () => {
  it('the profile\'s budget is the launch flag and the ceiling', () => {
    expect(reasoningBudgetArg(4096, {})).toBe('4096')
    expect(launchReasoningBudget(4096, {})).toBe(4096)
  })

  it('LOCALCODE_REASONING_BUDGET outranks the profile, as at the launch', () => {
    expect(launchReasoningBudget(4096, { LOCALCODE_REASONING_BUDGET: '1024' })).toBe(1024)
    expect(launchReasoningBudget(undefined, { LOCALCODE_REASONING_BUDGET: '-1' })).toBe(-1)
  })

  it('neither set: 256', () => {
    expect(reasoningBudgetArg(undefined, {})).toBe('256')
    expect(launchReasoningBudget(undefined, {})).toBe(256)
  })

  it('a variable that is not a whole number gives no ceiling; the flag still gets it verbatim', () => {
    expect(reasoningBudgetArg(undefined, { LOCALCODE_REASONING_BUDGET: 'lots' })).toBe('lots')
    expect(launchReasoningBudget(4096, { LOCALCODE_REASONING_BUDGET: 'lots' })).toBeNull()
  })

  it('a variable set to nothing is unset: the profile\'s budget, or 256, never an empty argument', () => {
    expect(reasoningBudgetArg(undefined, { LOCALCODE_REASONING_BUDGET: '' })).toBe('256')
    expect(launchReasoningBudget(2048, { LOCALCODE_REASONING_BUDGET: '' })).toBe(2048)
    const before = process.env.LOCALCODE_REASONING_BUDGET
    process.env.LOCALCODE_REASONING_BUDGET = ''
    try {
      const args = buildServerArgs({ modelPath: '/models/qwen.gguf', port: 8081 })
      expect(args[args.indexOf('--reasoning-budget') + 1]).toBe('256')
    } finally {
      if (before === undefined) delete process.env.LOCALCODE_REASONING_BUDGET
      else process.env.LOCALCODE_REASONING_BUDGET = before
    }
  })
})
