// engine/__tests__/agents/subAgentClosesGovernance.test.ts
// F288: a sub-agent's own CyberneticsGovernance opens the home's governance.db and the run never
// writes through it; nothing closed it, so the engine kept one connection for every sub-agent it ran.
// The connection is now closed when run() ends, whether the run answered or threw.
// NOTE: vitest, the scripted-stream harness of subAgentGovernanceMetrics.test.ts.
import { describe, expect, it, vi, beforeEach } from 'vitest'

const state = vi.hoisted(() => ({
  streamSequence: null as any[][] | null,
  throwOnCall: false,
}))

vi.mock('../../engine/callModel.js', () => ({
  localCallModel: () => {
    if (state.throwOnCall) throw new Error('model server gone')
    return (async function* () {
      for (const e of state.streamSequence?.[0] ?? []) yield e
    })()
  },
}))

import { SubAgent } from '../../agents/subAgent.js'
import { makeSubAgentConfig } from '../../agents/types.js'
import { GovernanceDB } from '../../vsm/governanceDb.js'

function textEvents(text: string): any[] {
  return [
    { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } },
    { type: 'stream_event', event: { type: 'content_block_stop' } },
  ]
}

function makeAgent() {
  return new SubAgent({
    config: makeSubAgentConfig({ task: 'find the auth module', persona: 'scout', maxIterations: 4 }),
    provider: {} as any,
    emit: () => {},
    cwd: process.cwd(),
    model: 'test-model',
  })
}

/** The agent's own governance database, and a spy on every close. */
function rig() {
  const agent = makeAgent()
  const db = (agent as any).governance.getGovernanceDb() as GovernanceDB | undefined
  const closes = vi.spyOn(GovernanceDB.prototype, 'close')
  return { agent, db, closes }
}

beforeEach(() => {
  state.streamSequence = null
  state.throwOnCall = false
  vi.restoreAllMocks()
})

describe('a sub-agent closes its governance database connection when its run ends (F288)', () => {
  it('after a run that answered', async () => {
    state.streamSequence = [textEvents('the auth module is engine/auth.ts')]
    const { agent, db, closes } = rig()
    expect(db).toBeDefined()
    const result = await agent.run()
    expect(result.success).toBe(true)
    expect({ calls: closes.mock.calls.length, ours: closes.mock.contexts.some(c => c === db) }).toEqual({ calls: 1, ours: true })
    expect((agent as any).governance.getGovernanceDb()).toBeUndefined()
  })

  it('after a run whose model call threw', async () => {
    state.throwOnCall = true
    const { agent, db, closes } = rig()
    const result = await agent.run()
    expect(result.success).toBe(false)
    expect(result.output).toContain('model server gone')
    expect({ calls: closes.mock.calls.length, ours: closes.mock.contexts.some(c => c === db) }).toEqual({ calls: 1, ours: true })
    expect((agent as any).governance.getGovernanceDb()).toBeUndefined()
  })
})
