import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { vsm } from '../../cybernetics-core/src/index.js'
import { CyberneticsGovernance } from '../../vsm/cyberneticsGovernance.js'
import { resetEventBus } from '../../vsm/eventBus.js'
import { SENSING_SLOWDOWN_ALLOWED } from '../../vsm/channelLoads.js'
import type { TurnCostRecord } from '../../vsm/governanceDb.js'

/**
 * Slice 0 of docs/decisions/2026-11-30-cybernetic-inference-engine-design.md (F300): the tree is
 * in the code. The agent's node has its two operational units as children, generating and acting,
 * and the pair agent and generating has the library's six channels, fed by every sealed model call.
 */
type Recorded = {
  mission: { turns: { cost: TurnCostRecord }[] }
  chat: { turns: { cost: TurnCostRecord }[] }
}
const recorded = JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', 'generating-pair-recorded.json'), 'utf8')) as Recorded

const asConfigured = { temperatureMoved: false, toolsWithheld: 0, toolChoiceForced: false, stuckSignalled: false }

describe('the agent node and its two children', () => {
  let gov: CyberneticsGovernance
  beforeEach(() => {
    resetEventBus()
    gov = new CyberneticsGovernance()
  })

  it('is the agent, holding generating and acting', () => {
    expect(gov.getAgentTree()).toEqual({
      name: 'agent',
      children: [
        { name: 'generating', children: [] },
        { name: 'acting', children: [] },
      ],
    })
  })

  it("is the vendored library's node: three nodes, one level deep, each child found by its id", () => {
    const agent = gov.getAgentNode()
    expect(agent).toBeInstanceOf(vsm.VSMNode)
    expect(agent.nodeCount()).toBe(3)
    expect(agent.depth()).toBe(1)
    for (const child of agent.children) {
      expect(child).toBeInstanceOf(vsm.VSMNode)
      expect(agent.find(child.id)).toBe(child)
      // The recursion stops here for now: neither unit has parts of its own in the code.
      expect(child.children).toEqual([])
    }
  })

  it('gives every agent its own tree: a sub-agent builds its own governance', () => {
    const other = new CyberneticsGovernance()
    expect(other.getAgentNode()).not.toBe(gov.getAgentNode())
    expect(other.getAgentNode().id.equals(gov.getAgentNode().id)).toBe(false)
    other.close()
  })
})

describe('the pair agent and generating, fed by sealed model calls', () => {
  let gov: CyberneticsGovernance
  beforeEach(() => {
    resetEventBus()
    gov = new CyberneticsGovernance()
  })

  const seal = (cost: TurnCostRecord | undefined, generating?: Parameters<CyberneticsGovernance['onTurnComplete']>[0]['generating']) =>
    gov.onTurnComplete({ toolsCalled: 1, thinkingTokens: 10, totalTokens: cost?.decodeTokens ?? 100, latencyMs: 1000, response: 'r', cost, generating })

  it('says which unit of which system the reading is of: the tree rides with it', () => {
    const ch = gov.getGeneratingChannels()
    expect(ch.pair).toBe('agent/generating')
    expect(ch.tree).toEqual(gov.getAgentTree())
    expect(ch.tree.children.map(c => c.name)).toEqual(['generating', 'acting'])
  })

  it('reads nothing before the first call, and zero where nothing carries the channel', () => {
    const ch = gov.getGeneratingChannels()
    expect(ch.pair).toBe('agent/generating')
    expect(ch.calls).toBe(0)
    expect(ch.EnvironmentalInteraction.load).toBeNull()
    expect(ch.S1UpwardVariety.load).toBeNull()
    expect(ch.S2Coordination).toMatchObject({ load: 0, carrier: null })
    expect(ch.S3StarAudit).toMatchObject({ load: 0, carrier: null })
  })

  it('loads the channels from a recorded call', () => {
    const cost = recorded.mission.turns[4]!.cost
    seal(cost, { stopReason: 'tool_use', probabilityRows: 0, terms: { ...asConfigured, temperatureMoved: true } })
    const ch = gov.getGeneratingChannels()
    expect(ch.calls).toBe(1)
    expect(ch.S3Command.load).toBe(1)
    expect(ch.EnvironmentalInteraction.load).toBe(cost.prefillTokens! + cost.cachedTokens! + cost.decodeTokens!)
    expect(ch.S1UpwardVariety.load).toBeCloseTo(cost.decodeTokens! / (cost.decodeMs! / 1000), 6)
    // Five timing numbers and the stop reason came up with it.
    expect(ch.S1UpwardVariety.parts).toMatchObject({ numbersPerCall: 6, probabilityRowsPerCall: 0 })
    expect(ch.S1UpwardVariety.capacity).toBeNull()
    expect(ch.AlgedonicAlerts.load).toBe(0)
  })

  it('reads the upward channel overloaded once it has seen the source with and without probabilities', () => {
    for (const t of recorded.mission.turns) seal(t.cost, { probabilityRows: 0, terms: asConfigured })
    expect(gov.getGeneratingChannels().S1UpwardVariety.overloaded).toBeNull()
    for (const t of recorded.chat.turns) seal(t.cost, { probabilityRows: t.cost.decodeTokens, terms: asConfigured })
    const up = gov.getGeneratingChannels().S1UpwardVariety
    expect(up.load).toBeCloseTo(92.8, 1)
    expect(up.capacity).toBeCloseTo(34.7 / (1 - SENSING_SLOWDOWN_ALLOWED), 1)
    expect(up.overloaded).toBe(true)
    expect(gov.getGeneratingChannels().calls).toBe(65)
  })

  it('does not guess from a caller that says nothing of the call', () => {
    // A sub-agent, or a loop from before this slice: the cost and nothing else.
    seal(recorded.mission.turns[0]!.cost)
    const ch = gov.getGeneratingChannels()
    expect(ch.S3Command.load).toBeNull()
    expect(ch.S1UpwardVariety.parts).toMatchObject({ sensedTokPerSec: null, unsensedTokPerSec: null })
    expect(ch.S1UpwardVariety.load).not.toBeNull()
  })

  it('leaves an unmeasured call unmeasured', () => {
    seal(undefined, { probabilityRows: 0, terms: asConfigured })
    const ch = gov.getGeneratingChannels()
    expect(ch.calls).toBe(1)
    expect(ch.EnvironmentalInteraction.load).toBeNull()
    expect(ch.S1UpwardVariety.load).toBeNull()
    expect(ch.S3Command.load).toBe(0)
  })

  it('counts a model error and a timeout as pain from generating, on the next call that seals', () => {
    gov.onModelError('stream cut')
    gov.onModelTimeout(600_000)
    seal(recorded.mission.turns[1]!.cost, { probabilityRows: 0, terms: asConfigured })
    expect(gov.getGeneratingChannels().AlgedonicAlerts.load).toBe(2)
    seal(recorded.mission.turns[2]!.cost, { probabilityRows: 0, terms: asConfigured })
    expect(gov.getGeneratingChannels().AlgedonicAlerts.load).toBe(0)
  })

  it('keeps measuring while governance is paused: a load is a measurement, not an intervention', () => {
    gov.pause()
    seal(recorded.mission.turns[3]!.cost, { probabilityRows: 0, terms: asConfigured })
    expect(gov.getGeneratingChannels().calls).toBe(1)
    expect(gov.getGeneratingChannels().EnvironmentalInteraction.load).not.toBeNull()
  })

  it('changes nothing else the report says', () => {
    const before = JSON.stringify(gov.getReport())
    // Reading the pair is a read: no field of the report moves.
    gov.getGeneratingChannels()
    gov.getAgentTree()
    expect(JSON.stringify(gov.getReport())).toBe(before)
  })
})
