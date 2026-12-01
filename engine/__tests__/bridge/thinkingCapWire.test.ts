/**
 * F269, wire check at the loop: a real ConversationLoop turn reaches the provider
 * with thinking on (the 'adaptive' config the loop now passes), and a stuck turn
 * reaches it with the 64-token cap. Until this change the loop passed 'disabled',
 * so callModel never set request.thinking at all.
 */
import { describe, expect, it, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import type { Provider, ModelCapabilities, CompletionRequest } from '../../provider.js'
import type { StreamEvent } from '../../types.js'
import type { LocalCodeConfig } from '../../config.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })

function config(): LocalCodeConfig {
  return {
    baseUrl: 'http://localhost:11434', model: 'test-model', tier: 'auto', temperature: 0.7,
    maxOutputTokens: 8192, timeout: 120000, contextLength: 131072, tools: undefined, noScouts: true, approveAll: true,
  } as LocalCodeConfig
}

/** One real turn with a plain text reply; returns every request the provider was sent. */
async function runTurn(stuck: number | null) {
  const cwd = mkdtempSync(join(tmpdir(), 'cynco-thinkwire-'))
  dirs.push(cwd)
  const requests: CompletionRequest[] = []
  const provider: Provider = {
    name: 'mock',
    async healthCheck() { return true },
    async listModels() { return [] },
    async probeCapabilities(): Promise<ModelCapabilities> {
      return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true }
    },
    async complete() { throw new Error('not implemented') },
    async *stream(r: CompletionRequest): AsyncGenerator<StreamEvent> {
      requests.push(r)
      yield { type: 'message_start', message: { id: 'm', model: 'test-model', usage: { input_tokens: 10, output_tokens: 0 } } } as any
      yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } } as any
      yield { type: 'message_stop' } as any
    },
  } as Provider
  const loop = new ConversationLoop({ cwd, config: config(), provider, emit: () => {} })
  if (stuck !== null) {
    const gov = loop.getGovernance()
    gov.getStuckCount = () => stuck
  }
  await loop.handleUserMessage('hello')
  return requests
}

describe('thinking reaches the provider from a real turn (F269)', () => {
  it('an ordinary turn sends thinking enabled with no budget, the launch budget bounding it', async () => {
    const requests = await runTurn(null)
    expect(requests.length).toBeGreaterThan(0)
    expect(requests[0].thinking).toEqual({ enabled: true })
  })

  it('a stuck turn (governance stuck count 3) sends thinking enabled with budget_tokens 64', async () => {
    const requests = await runTurn(3)
    expect(requests.length).toBeGreaterThan(0)
    expect(requests[0].thinking).toEqual({ enabled: true, budget_tokens: 64 })
  })

  // Source check: the two production callers that passed 'disabled' now pass
  // 'adaptive'. A behaviour test would need a whole sub-agent run for the same fact.
  it('the production callers no longer pass a disabled thinking config', () => {
    const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
    const subAgent = src('../../agents/subAgent.ts')
    const loop = src('../../bridge/conversationLoop.ts')
    expect(subAgent).toMatch(/thinkingConfig:\s*\{\s*type:\s*'adaptive'\s*\}/)
    expect(subAgent).not.toMatch(/thinkingConfig:\s*\{\s*type:\s*'disabled'\s*\}/)
    expect(loop).toMatch(/const thinkingConfig: ThinkingConfig = \{ type: 'adaptive' \}/)
    expect(loop).not.toMatch(/const thinkingConfig: ThinkingConfig = \{ type: 'disabled' \}/)
  })
})
