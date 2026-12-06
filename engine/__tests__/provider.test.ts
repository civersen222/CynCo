import { describe, expect, it } from 'bun:test'
import type {
  Provider, ModelCapabilities, CapabilityTier,
  ToolUseCapability, ThinkingCapability,
} from '../provider.js'
import { deriveTier, applyCapabilityOverride } from '../provider.js'

describe('deriveTier', () => {
  it('native tool use = advanced', () => {
    expect(deriveTier('native', 'native')).toBe('advanced')
    expect(deriveTier('native', 'none')).toBe('advanced')
  })
  it('simulated tool use = standard', () => {
    expect(deriveTier('simulated', 'none')).toBe('standard')
    expect(deriveTier('simulated', 'simulated')).toBe('standard')
  })
  it('no tool use = basic', () => {
    expect(deriveTier('none', 'none')).toBe('basic')
    expect(deriveTier('none', 'native')).toBe('basic')
  })

  it('exports ToolUseCapability and ThinkingCapability type aliases', () => {
    const t: ToolUseCapability = 'native'
    expect(t).toBe('native')
    const th: ThinkingCapability = 'simulated'
    expect(th).toBe('simulated')
  })
})

describe('applyCapabilityOverride', () => {
  const none: ModelCapabilities = { tier: 'basic', toolUse: 'none', thinking: 'none', vision: false, jsonMode: false, contextLength: 4096, streaming: true }
  it('no override: the same object', () => { expect(applyCapabilityOverride(none, undefined)).toBe(none) })
  it('tools and thinking from the override; tier and jsonMode follow the tools', () => {
    expect(applyCapabilityOverride(none, { toolUse: 'native', thinking: 'native' }))
      .toEqual({ ...none, tier: 'advanced', toolUse: 'native', thinking: 'native', jsonMode: true })
  })
  it('a field the override does not name keeps its value', () => {
    expect(applyCapabilityOverride({ ...none, vision: true }, { toolUse: 'simulated' }))
      .toEqual({ ...none, vision: true, tier: 'standard', toolUse: 'simulated', jsonMode: true })
  })
})
