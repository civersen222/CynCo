/**
 * Slice 0 of docs/decisions/2026-11-30-cybernetic-inference-engine-design.md, the wire (F300):
 * the real ConversationLoop against a mock provider must put the six channel loads of the pair
 * agent and generating on every `governance.status`, counted from what the call reported
 * (engine/vsm/channelLoads.ts). And F301: llama-server's timing line is no sample of the latency
 * trend, which the source of engine/main.ts is held to.
 *
 * Data only: nothing in the loop branches on `channels`.
 */
import { describe, expect, it, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import { globalContract } from '../../tools/contract.js'
import type { Provider, ModelCapabilities, CompletionRequest } from '../../provider.js'
import type { StreamEvent, TurnCost } from '../../types.js'
import type { LocalCodeConfig } from '../../config.js'
import type { PairChannelsFrame } from '../../bridge/protocol.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })

function config(): LocalCodeConfig {
  return {
    baseUrl: 'http://localhost:11434', model: 'test-model', tier: 'auto', temperature: 0.7,
    maxOutputTokens: 8192, timeout: 120000, contextLength: 131072, tools: undefined, noScouts: true, approveAll: true,
  } as LocalCodeConfig
}

function mockProvider(responses: Array<() => Generator<StreamEvent>>): Provider {
  let idx = 0
  return {
    name: 'mock',
    async healthCheck() { return true },
    async listModels() { return [] },
    async probeCapabilities(): Promise<ModelCapabilities> {
      return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true }
    },
    async complete() { throw new Error('not implemented') },
    async *stream(_r: CompletionRequest): AsyncGenerator<StreamEvent> { const gen = responses[idx++]; if (gen) yield* gen() },
  } as Provider
}

/** What the server said two calls cost: the timings of turns 5 and 6 of mission t1-brief (2026-11-13). */
const COST_A: TurnCost = { prefillTokens: 1362, cachedTokens: 14030, decodeTokens: 1132, prefillMs: 1014.7, decodeMs: 11690.5, wallMs: null, slot: null, draftTokens: null, draftAcceptedTokens: null, source: 'server-timings' }
const COST_B: TurnCost = { prefillTokens: 2228, cachedTokens: 16513, decodeTokens: 207, prefillMs: 1528.6, decodeMs: 2146.6, wallMs: null, slot: null, draftTokens: 300, draftAcceptedTokens: 180, source: 'server-timings' }

/** A coin-flip over two candidates: one probability row. */
const row = (token: string) => [{
  token, logprob: Math.log(0.5),
  top: [{ token, logprob: Math.log(0.5) }, { token: 'other', logprob: Math.log(0.5) }],
}]

function read(cwd: string, cost: TurnCost | null, sensed: boolean): () => Generator<StreamEvent> {
  return function* (): Generator<StreamEvent> {
    yield { type: 'message_start', message: { id: 'm1', model: 'test-model', usage: { input_tokens: 10, output_tokens: 0 } } } as any
    yield { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu0', name: 'Read', input: {} } } as any
    yield {
      type: 'content_block_delta', index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: join(cwd, 'f.txt') }), ...(sensed ? { logprobs: [...row('Read'), ...row('{')] } : {}) },
    } as any
    yield { type: 'content_block_stop', index: 0 } as any
    yield { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5, ...(cost ? { cost } : {}) } } as any
    yield { type: 'message_stop' } as any
  }
}

function done(cost: TurnCost | null, sensed: boolean): () => Generator<StreamEvent> {
  return function* (): Generator<StreamEvent> {
    yield { type: 'message_start', message: { id: 'm2', model: 'test-model', usage: { input_tokens: 10, output_tokens: 0 } } } as any
    yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } as any
    yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done', ...(sensed ? { logprobs: row('done') } : {}) } } as any
    yield { type: 'content_block_stop', index: 0 } as any
    yield { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5, ...(cost ? { cost } : {}) } } as any
    yield { type: 'message_stop' } as any
  }
}

function workspace(): string {
  const cwd = mkdtempSync(join(tmpdir(), 'cynco-channels-wire-'))
  dirs.push(cwd)
  writeFileSync(join(cwd, 'f.txt'), 'a file\n')
  return cwd
}

async function turn(responses: (cwd: string) => Array<() => Generator<StreamEvent>>): Promise<{ channels: PairChannelsFrame }[]> {
  globalContract.clear()
  const cwd = workspace()
  const statuses: any[] = []
  const loop = new ConversationLoop({
    cwd, config: config(), provider: mockProvider(responses(cwd)),
    emit: (e: any) => { if (e.type === 'governance.status') statuses.push(e) },
    allowedTools: ['Read'],
  })
  await loop.handleUserMessage('read one file then stop')
  loop.getGovernance().close()
  return statuses
}

describe('governance.status carries the six channels of the pair agent and generating', () => {
  it('counts them from what each model call reported', async () => {
    const statuses = await turn(cwd => [read(cwd, COST_A, false), done(COST_B, false)])
    expect(statuses.length).toBeGreaterThanOrEqual(2) // one per model call
    const [first, second] = statuses.map(s => s.channels)

    expect(first!.pair).toBe('agent/generating')
    // The tree rides with the reading: the agent, and its two operational units by name.
    expect(first!.tree).toEqual({ name: 'agent', children: [{ name: 'generating', children: [] }, { name: 'acting', children: [] }] })
    expect(first!.calls).toBe(1)
    expect(second!.calls).toBe(2)

    // Coordination and audit: zero, and nothing carries them.
    for (const ch of [first!, second!]) {
      expect(ch.S2Coordination).toMatchObject({ load: 0, carrier: null, capacity: null, overloaded: null })
      expect(ch.S3StarAudit).toMatchObject({ load: 0, carrier: null, capacity: null, overloaded: null })
    }

    // Environmental: the tokens that went in and came out with the call the frame rides on.
    expect(first!.EnvironmentalInteraction.load).toBe(1362 + 14030 + 1132)
    expect(second!.EnvironmentalInteraction.load).toBe(2228 + 16513 + 207)

    // Upward: five timing numbers and the stop reason; then the two draft counts as well.
    expect(first!.S1UpwardVariety.parts).toMatchObject({ numbersPerCall: 6, probabilityRowsPerCall: 0 })
    expect(second!.S1UpwardVariety.parts).toMatchObject({ numbersPerCall: 8, probabilityRowsPerCall: 0 })
    // No probabilities were asked for: the source's free rate so far, and no capacity.
    expect(first!.S1UpwardVariety.load).toBeCloseTo(1132 / 11.6905, 3)
    expect(second!.S1UpwardVariety.load).toBeCloseTo((1132 + 207) / (11.6905 + 2.1466), 3)
    expect(second!.S1UpwardVariety).toMatchObject({ capacity: null, utilization: null, overloaded: null, carrier: 'timing numbers per call' })

    // Command: the loop said what it sent, so the load is a number. Nothing was moved on the
    // first call of a session; the forced tool choice and the stuck signal were not set.
    expect(first!.S3Command.load).toBe(0)
    expect(typeof second!.S3Command.load).toBe('number')

    expect(first!.AlgedonicAlerts.load).toBe(0)
  })

  it('counts the probability rows that came up, and reads the channel overloaded once both speeds are seen', async () => {
    // One call without per-token probabilities, at 96.8 tok/s; one with them, at 96.4 tok/s by
    // its own timings. Then the same second call written as slowly as a sensed chat call:
    const slowed: TurnCost = { ...COST_B, decodeMs: COST_B.decodeTokens! / 34.7 * 1000 }
    const statuses = await turn(cwd => [read(cwd, COST_A, false), done(slowed, true)])
    const up = statuses.at(-1)!.channels.S1UpwardVariety
    expect(up.parts).toMatchObject({ probabilityRowsPerCall: 1 })
    expect(up.carrier).toBe('timing numbers per call, and a probability row per token')
    expect(up.parts!.unsensedTokPerSec).toBeCloseTo(96.83, 1)
    expect(up.parts!.sensedTokPerSec).toBeCloseTo(34.7, 3)
    expect(up.load).toBeCloseTo(96.83, 1)
    expect(up.capacity).toBeCloseTo(34.7 / 0.97, 2)
    expect(up.overloaded).toBe(true)
  })

  it('shows a capacity as unmeasured in a session where every call was sensed', async () => {
    const statuses = await turn(cwd => [read(cwd, COST_A, true), done(COST_B, true)])
    const up = statuses.at(-1)!.channels.S1UpwardVariety
    expect(statuses[0]!.channels.S1UpwardVariety.parts).toMatchObject({ probabilityRowsPerCall: 2 })
    expect(up.parts).toMatchObject({ unsensedTokPerSec: null })
    expect(up.capacity).toBeNull()
    expect(up.overloaded).toBeNull()
  })

  it('leaves a call the server reported no timings for unmeasured', async () => {
    const statuses = await turn(cwd => [read(cwd, null, false), done(null, false)])
    const ch = statuses.at(-1)!.channels
    expect(ch.calls).toBe(2)
    expect(ch.EnvironmentalInteraction.load).toBeNull()
    expect(ch.S1UpwardVariety.load).toBeNull()
    // The stop reason still came up.
    expect(ch.S1UpwardVariety.parts).toMatchObject({ numbersPerCall: 1 })
  })
})

describe("llama-server's timing line is no sample of the latency trend (F301)", () => {
  const main = readFileSync(join(process.cwd(), 'engine', 'main.ts'), 'utf8')

  it('reaches the governance through noteServerTaskSpeed', () => {
    const wired = /pm\.onEvalTokPerSec = \(tps: number\) => \{\s*loop\.getGovernance\(\)\?\.noteServerTaskSpeed\(tps\)/.test(main)
    expect(wired, 'engine/main.ts must hand the server\'s timing line to noteServerTaskSpeed').toBe(true)
  })

  it('leaves setTokPerSec to the loop: one sample per model call', () => {
    expect(main.includes('setTokPerSec('), 'engine/main.ts must not feed the trend window').toBe(false)
    const loop = readFileSync(join(process.cwd(), 'engine', 'bridge', 'conversationLoop.ts'), 'utf8')
    expect(loop.match(/\.setTokPerSec\(/g)).toHaveLength(1)
  })
})
