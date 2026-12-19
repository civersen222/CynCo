/**
 * What the engine says about its model server at start (R3).
 *
 * The start-up check asked the model server's /health. On a lazy engine the server is cold by
 * design until a request needs the model, so the check failed, and the engine said
 * "✗ llama-cpp NOT reachable ... Is it running?" on the dashboard and in the terminal, sent no
 * session.ready at start and gave the terminal no model or provider: the live phone engine's log
 * said so on 35 of its last 38 starts (read 2026-12-18). And whatever answered /health on the
 * port was taken for the engine's own server, another program's included.
 *
 * Under llama.cpp the engine's own process manager answers (`modelState`): loaded, not loaded on
 * purpose (lazy: cold, loading, waiting for the card), or not running when it should be (eager).
 * Nothing here loads the model, and the port is not asked. Other providers are asked as before.
 */
import { describe, expect, it } from 'vitest'
import { startupReading } from '../../llama/lazyLoad.js'

const never = async (): Promise<boolean> => { throw new Error('the port was asked') }
const url = 'http://127.0.0.1:8081'

describe('startupReading under llama.cpp: the engine\'s own process manager answers', () => {
  it('a lazy engine whose model is not loaded is not an error, and says why', async () => {
    for (const modelState of ['cold', 'loading', 'waiting'] as const) {
      const r = await startupReading({ provider: 'llama-cpp', url, lazy: true, modelState, healthy: never })
      expect(r.kind).toBe('not-loaded')
      expect(r.line).toMatch(/not loaded/)
      expect(r.line).not.toMatch(/NOT reachable|Is it running/)
    }
    expect((await startupReading({ provider: 'llama-cpp', url, lazy: true, modelState: 'cold', healthy: never })).line).toMatch(/until a request needs it/)
    expect((await startupReading({ provider: 'llama-cpp', url, lazy: true, modelState: 'waiting', healthy: never })).line).toMatch(/waiting/)
  })

  it('a loaded model is reachable, lazy or eager', async () => {
    for (const lazy of [true, false]) {
      const r = await startupReading({ provider: 'llama-cpp', url, lazy, modelState: 'warm', healthy: never })
      expect(r.kind).toBe('reachable')
    }
  })

  it('an eager engine whose server is not running is an error: it started one', async () => {
    const r = await startupReading({ provider: 'llama-cpp', url, lazy: false, modelState: 'cold', healthy: never })
    expect(r.kind).toBe('unreachable')
    expect(r.error).toMatch(/not running/)
  })
})

describe('startupReading under another provider: its server is asked, as before', () => {
  it('answers reachable or not from the health check', async () => {
    expect((await startupReading({ provider: 'ollama', url: 'http://localhost:11434', lazy: false, modelState: null, healthy: async () => true })).kind).toBe('reachable')
    const down = await startupReading({ provider: 'ollama', url: 'http://localhost:11434', lazy: false, modelState: null, healthy: async () => false })
    expect(down.kind).toBe('unreachable')
    expect(down.error).toBe('ollama not reachable at http://localhost:11434. Is it running?')
  })

  it('llama.cpp with no process manager to ask (none was wired) falls back to the health check', async () => {
    expect((await startupReading({ provider: 'llama-cpp', url, lazy: true, modelState: null, healthy: async () => false })).kind).toBe('unreachable')
  })
})
