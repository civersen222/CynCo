/**
 * The side query's thinking-off kwargs come from config.reasoningOff when set,
 * and are today's pair when not.
 */
import { it, expect, vi, afterEach, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import type { Provider, ModelCapabilities } from '../../provider.js'
import type { LocalCodeConfig } from '../../config.js'

const cwd = mkdtempSync(join(tmpdir(), 'cynco-offkw-'))
afterAll(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }))
afterEach(() => vi.unstubAllGlobals())

function config(): LocalCodeConfig {
  return {
    baseUrl: 'http://localhost:11434', model: 'test-model', tier: 'auto', temperature: 0.7,
    maxOutputTokens: 8192, timeout: 120000, contextLength: 131072, tools: undefined, noScouts: true, approveAll: true,
  } as LocalCodeConfig
}

const provider = {
  name: 'mock',
  async healthCheck() { return true },
  async listModels() { return [] },
  async probeCapabilities(): Promise<ModelCapabilities> {
    return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true }
  },
  async complete() { throw new Error('not implemented') },
  async *stream() { /* unused */ },
} as unknown as Provider

it('the loop sends the descriptor\'s kwargs, and today\'s when there are none', async () => {
  const bodies: any[] = []
  vi.stubGlobal('fetch', async (url: unknown, init?: any) => {
    if (String(url).endsWith('/v1/chat/completions')) bodies.push(JSON.parse(init.body))
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 })
  })
  const loop = (reasoningOff?: Record<string, string | number | boolean>) => new ConversationLoop({
    cwd, provider, emit: () => {},
    config: { ...config(), provider: 'llama-cpp', port: 0, ...(reasoningOff ? { reasoningOff } : {}) } as LocalCodeConfig,
  })
  expect(await loop({ reasoning_effort: 'off' }).runSideQuery('p')).toBe('ok')
  await loop().runSideQuery('p')
  expect(bodies[0].chat_template_kwargs).toEqual({ reasoning_effort: 'off' })
  expect(bodies[1].chat_template_kwargs).toEqual({ enable_thinking: false, preserve_thinking: false })
})
