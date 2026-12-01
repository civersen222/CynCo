// engine/__tests__/agents/subAgentGovernanceAlerts.test.ts
// O1: a sub-agent's governance alerts reach the parent's event stream as a
// governance.alert naming the agent. O3: "consecutive tool failures" counts failures
// in a row, reset by a success.
// NOTE: vitest, same stream harness as subAgent.test.ts.
import { describe, expect, it, vi, beforeEach } from 'vitest'

const state = vi.hoisted(() => ({
  streamSequence: null as any[][] | null,
  callCount: 0,
}))

vi.mock('../../engine/callModel.js', () => ({
  localCallModel: () => {
    return (async function* () {
      const seq = state.streamSequence ?? []
      const idx = state.callCount++
      const events = seq[idx] ?? seq[seq.length - 1] ?? []
      for (const e of events) yield e
    })()
  },
}))

import { SubAgent } from '../../agents/subAgent.js'
import { makeSubAgentConfig } from '../../agents/types.js'
import { ToolExecutor } from '../../tools/executor.js'

function textEvents(text: string): any[] {
  return [
    { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } },
    { type: 'stream_event', event: { type: 'content_block_stop' } },
  ]
}

function toolUseEvents(id: string, name: string, partialJson: string): any[] {
  return [
    { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', id, name, input: {} } } },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: partialJson } } },
    { type: 'stream_event', event: { type: 'content_block_stop' } },
  ]
}

function makeAgent(opts: { emit?: (ev: any) => void; s2?: any } = {}) {
  return new SubAgent({
    config: makeSubAgentConfig({ task: 'find the auth module', persona: 'scout', maxIterations: 12 }),
    provider: {} as any,
    emit: opts.emit ?? (() => {}),
    cwd: process.cwd(),
    model: 'test-model',
    s2: opts.s2,
  })
}

/** A sequence of Read calls, each answered by the next executor result, then a text reply. */
function readCalls(n: number): any[][] {
  const seq: any[][] = []
  for (let i = 0; i < n; i++) seq.push(toolUseEvents(`tool_${i}`, 'Read', `{"file_path": "f${i}.ts"}`))
  seq.push(textEvents('done'))
  return seq
}

beforeEach(() => {
  state.streamSequence = null
  state.callCount = 0
  vi.restoreAllMocks()
})

describe('O3: consecutive tool failures', () => {
  function runWithResults(results: boolean[]) {
    // results[i] true = the i-th Read fails.
    const execSpy = vi.spyOn(ToolExecutor.prototype, 'execute')
    results.forEach((fails, i) => {
      execSpy.mockResolvedValueOnce({ output: fails ? 'boom' : 'ok', isError: fails } as any)
    })
    execSpy.mockResolvedValue({ output: 'ok', isError: false } as any)
    state.streamSequence = readCalls(results.length)
    const handleAlgedonic = vi.fn()
    const agent = makeAgent({ s2: { updateAgentTurn: () => {}, handleAlgedonic } })
    return { agent, handleAlgedonic }
  }

  it('fail, fail, succeed, fail does not signal S2', async () => {
    const { agent, handleAlgedonic } = runWithResults([true, true, false, true])
    await agent.run()
    expect(handleAlgedonic).not.toHaveBeenCalled()
  })

  it('three failures in a row signal S2 once, with the count of the run of failures', async () => {
    const { agent, handleAlgedonic } = runWithResults([true, true, true])
    await agent.run()
    expect(handleAlgedonic).toHaveBeenCalledTimes(1)
    expect(handleAlgedonic).toHaveBeenCalledWith(expect.any(String), '3 consecutive tool failures')
  })
})

describe('O1: a sub-agent governance alert reaches the parent as a governance.alert', () => {
  it('an alert from the agent\'s own governance is emitted with the agent as its source', () => {
    const events: any[] = []
    const agent = makeAgent({ emit: (e) => events.push(e) })
    // The agent's own governance is handed the alert the same way its tool failures
    // hand it over; the callback given to it is the one under test.
    ;(agent as any).governance.onAlert({
      source: 'algedonic',
      severity: 'critical',
      message: 'Critical: Tool Read failure requires immediate attention',
    })
    const frames = events.filter(e => e.type === 'governance.alert')
    expect(frames).toHaveLength(1)
    expect(frames[0].source).toBe(`subagent:${(agent as any).config.id}`)
    expect(frames[0].message).toBe('[algedonic] Critical: Tool Read failure requires immediate attention')
    // A critical alert goes out as high: the daemon's one-shot halts on critical alerts.
    expect(frames[0].severity).toBe('high')
  })

  it('a real run of failing tools produces governance.alert frames naming the agent', async () => {
    const events: any[] = []
    vi.spyOn(ToolExecutor.prototype, 'execute').mockResolvedValue({ output: 'boom', isError: true } as any)
    state.streamSequence = readCalls(8)
    const agent = makeAgent({ emit: (e) => events.push(e) })
    await agent.run()
    const frames = events.filter(e => e.type === 'governance.alert')
    expect(frames.length).toBeGreaterThan(0)
    for (const f of frames) expect(f.source).toBe(`subagent:${(agent as any).config.id}`)
  })
})
