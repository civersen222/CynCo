/**
 * F286: the side query (compaction summaries, reflections, the vibe controller's questions) talks to llama-server's
 * HTTP API itself, not through the provider, so on a lazy engine nothing loaded the model first: `/compact` after an
 * idle unload failed with "Unable to connect" (the G6 sitting, 2026-12-05). It now asks the provider to be ready
 * (`Provider.ready`, the provider's own lazy gate) before it sends, with its Stop, and holds the model awake while
 * it runs, as a provider request does.
 */
import { describe, it, expect, vi, afterEach, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import { LlamaCppProvider } from '../../llama/provider.js'
import { BusyFallbackProvider } from '../../llama/busyFallback.js'
import { activity } from '../../power/activity.js'
import type { Provider, ModelCapabilities } from '../../provider.js'
import type { LocalCodeConfig } from '../../config.js'

const cwd = mkdtempSync(join(tmpdir(), 'cynco-sqready-'))
afterAll(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }))
afterEach(() => vi.unstubAllGlobals())

function config(provider: 'llama-cpp' | 'ollama'): LocalCodeConfig {
  return {
    baseUrl: 'http://localhost:11434', model: 'test-model', tier: 'auto', temperature: 0.7,
    maxOutputTokens: 8192, timeout: 120000, contextLength: 131072, tools: undefined, noScouts: true, approveAll: true,
    provider, port: 0,
  } as LocalCodeConfig
}

function stubProvider(ready?: (signal?: AbortSignal) => Promise<void>): Provider {
  return {
    name: 'mock',
    async healthCheck() { return true },
    async listModels() { return [] },
    async probeCapabilities(): Promise<ModelCapabilities> {
      return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true }
    },
    async complete() { throw new Error('not implemented') },
    async *stream() { /* unused */ },
    ...(ready ? { ready } : {}),
  } as unknown as Provider
}

const okBody = () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 })

describe('the side query waits for the model (F286)', () => {
  it('on llama-cpp, the provider is made ready before the request is sent, and the model is held awake meanwhile', async () => {
    const order: string[] = []
    let heldDuringFetch = -1
    vi.stubGlobal('fetch', async (url: unknown) => {
      if (String(url).endsWith('/v1/chat/completions')) { order.push('fetch'); heldDuringFetch = activity.count() }
      return okBody()
    })
    const loop = new ConversationLoop({
      cwd, emit: () => {}, config: config('llama-cpp'),
      provider: stubProvider(async () => { order.push('ready') }),
    })
    const before = activity.count()
    expect(await loop.runSideQuery('p')).toBe('ok')
    expect(order).toEqual(['ready', 'fetch'])
    expect(heldDuringFetch).toBe(before + 1)
    expect(activity.count()).toBe(before)
  })

  it('a provider that cannot be made ready ends the side query with its error, and nothing is sent', async () => {
    const sent: string[] = []
    vi.stubGlobal('fetch', async (url: unknown) => { sent.push(String(url)); return okBody() })
    const loop = new ConversationLoop({
      cwd, emit: () => {}, config: config('llama-cpp'),
      provider: stubProvider(async () => { throw new Error('the model port is held by another engine') }),
    })
    const before = activity.count()
    await expect(loop.runSideQuery('p')).rejects.toThrow('the model port is held by another engine')
    expect(sent.filter(u => u.endsWith('/v1/chat/completions'))).toEqual([])
    expect(activity.count()).toBe(before)
  })

  it('a compaction\'s Stop reaches the wait for the model', async () => {
    vi.stubGlobal('fetch', async () => okBody())
    let seen: AbortSignal | undefined
    const loop = new ConversationLoop({
      cwd, emit: () => {}, config: config('llama-cpp'),
      provider: stubProvider(async (signal) => { seen = signal }),
    })
    const stop = new AbortController()
    await (loop as any).sideQuery('p', 100, undefined, stop.signal)
    expect(seen).toBe(stop.signal)
  })

  it('a provider with no ready (an eager engine, Ollama) is asked nothing, and the request goes out as before', async () => {
    const sent: string[] = []
    vi.stubGlobal('fetch', async (url: unknown) => { sent.push(String(url)); return okBody() })
    const loop = new ConversationLoop({ cwd, emit: () => {}, config: config('llama-cpp'), provider: stubProvider() })
    expect(await loop.runSideQuery('p')).toBe('ok')
    expect(sent.filter(u => u.endsWith('/v1/chat/completions'))).toHaveLength(1)
  })
})

describe('Provider.ready (F286)', () => {
  it('LlamaCppProvider: the lazy gate with the caller\'s signal; ready at once without one', async () => {
    const signals: (AbortSignal | undefined)[] = []
    const lazy = new LlamaCppProvider({
      primaryUrl: 'http://127.0.0.1:1', modelName: 'm', modelsDir: cwd,
      ensureReady: async (signal) => { signals.push(signal) },
    })
    const stop = new AbortController()
    await lazy.ready(stop.signal)
    expect(signals).toEqual([stop.signal])
    const eager = new LlamaCppProvider({ primaryUrl: 'http://127.0.0.1:1', modelName: 'm', modelsDir: cwd })
    await expect(eager.ready()).resolves.toBeUndefined()
  })

  it('LlamaCppProvider: a gate that refuses is the answer', async () => {
    const p = new LlamaCppProvider({
      primaryUrl: 'http://127.0.0.1:1', modelName: 'm', modelsDir: cwd,
      ensureReady: async () => { throw new Error('refused') },
    })
    await expect(p.ready()).rejects.toThrow('refused')
  })

  it('BusyFallbackProvider: the primary\'s, since a side query goes to the primary\'s own server', async () => {
    const calls: (AbortSignal | undefined)[] = []
    const primary = stubProvider(async (signal) => { calls.push(signal) })
    const fb = new BusyFallbackProvider({
      primary, fallback: stubProvider(async () => { throw new Error('the fallback was asked') }),
      fallbackModel: 'x', fallbackLabel: 'x', readBusy: () => null, remainingMs: () => null,
      primaryWarm: () => false, fallbackHealthy: async () => true, notify: () => {}, log: () => {},
    } as any)
    const stop = new AbortController()
    await fb.ready(stop.signal)
    expect(calls).toEqual([stop.signal])
    const bare = new BusyFallbackProvider({
      primary: stubProvider(), fallback: stubProvider(), fallbackModel: 'x', fallbackLabel: 'x',
      readBusy: () => null, remainingMs: () => null, primaryWarm: () => false, fallbackHealthy: async () => true,
      notify: () => {}, log: () => {},
    } as any)
    await expect(bare.ready()).resolves.toBeUndefined()
  })
})
