// engine/__tests__/agents/subAgentGovernanceMetrics.test.ts
// Decision sheet row 11 (2026-12-03): a sub-agent's governanceMetrics come from its own
// governance. stuckTurns counts the turns in a row its repetition detector alarms; toolCalls
// and toolErrors are what it ran. The subagent.complete frame carries the same numbers.
// NOTE: vitest, same scripted-stream harness as subAgentGovernanceAlerts.test.ts.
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

function makeAgent(opts: { emit?: (ev: any) => void } = {}) {
  return new SubAgent({
    config: makeSubAgentConfig({ task: 'find the auth module', persona: 'scout', maxIterations: 12 }),
    provider: {} as any,
    emit: opts.emit ?? (() => {}),
    cwd: process.cwd(),
    model: 'test-model',
  })
}

/** Read calls, one per turn, each with the given arguments; then a text reply. */
function readTurns(args: string[]): any[][] {
  const seq: any[][] = []
  args.forEach((a, i) => seq.push(toolUseEvents(`tool_${i}`, 'Read', a)))
  seq.push(textEvents('done'))
  return seq
}

beforeEach(() => {
  state.streamSequence = null
  state.callCount = 0
  vi.restoreAllMocks()
})

describe('row 11: a sub-agent counts its own stuck turns', () => {
  it('the same Read with the same arguments, turn after turn, ends with stuckTurns above 0', async () => {
    vi.spyOn(ToolExecutor.prototype, 'execute').mockResolvedValue({ output: 'ok', isError: false } as any)
    state.streamSequence = readTurns(Array(6).fill('{"file_path": "same.ts"}'))
    const result = await makeAgent().run()
    expect(result.governanceMetrics.stuckTurns).toBeGreaterThan(0)
  })

  it('a Read of a different file each turn ends with stuckTurns 0', async () => {
    vi.spyOn(ToolExecutor.prototype, 'execute').mockResolvedValue({ output: 'ok', isError: false } as any)
    state.streamSequence = readTurns(['{"file_path": "a.ts"}', '{"file_path": "b.ts"}', '{"file_path": "c.ts"}', '{"file_path": "d.ts"}', '{"file_path": "e.ts"}', '{"file_path": "f.ts"}'])
    const result = await makeAgent().run()
    expect(result.governanceMetrics.stuckTurns).toBe(0)
  })

  it('the subagent.complete frame carries the result governanceMetrics', async () => {
    const events: any[] = []
    vi.spyOn(ToolExecutor.prototype, 'execute').mockResolvedValue({ output: 'ok', isError: false } as any)
    state.streamSequence = readTurns(Array(5).fill('{"file_path": "same.ts"}'))
    const result = await makeAgent({ emit: (e) => events.push(e) }).run()
    const complete = events.find(e => e.type === 'subagent.complete')
    expect(complete).toBeDefined()
    expect(complete.governanceMetrics).toEqual(result.governanceMetrics)
  })

  it('toolCalls and toolErrors are what the agent ran', async () => {
    const execSpy = vi.spyOn(ToolExecutor.prototype, 'execute')
    execSpy.mockResolvedValueOnce({ output: 'ok', isError: false } as any)
    execSpy.mockResolvedValueOnce({ output: 'boom', isError: true } as any)
    execSpy.mockResolvedValue({ output: 'ok', isError: false } as any)
    state.streamSequence = readTurns(['{"file_path": "a.ts"}', '{"file_path": "b.ts"}', '{"file_path": "c.ts"}'])
    const result = await makeAgent().run()
    expect(result.governanceMetrics.toolCalls).toBe(3)
    expect(result.governanceMetrics.toolErrors).toBe(1)
    expect(result.governanceMetrics.compactions).toBe(0)
  })
})
