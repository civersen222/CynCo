// engine/__tests__/llama/provider.test.ts
import { describe, expect, it, beforeEach, afterEach, vi } from 'bun:test'
import { LlamaCppProvider } from '../../llama/provider.js'
import { resolveCapabilities } from '../../ollama/probe.js'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'

function makeProvider(): LlamaCppProvider {
  return new LlamaCppProvider({
    primaryUrl: 'http://127.0.0.1:8081',
    modelName: 'qwen3.6',
    modelsDir: '/fake/models',
  })
}

async function drain(events: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of events) { /* consume */ }
}

describe('LlamaCppProvider stream errors', () => {
  // 2026-06-12 weekly-digest incident #3: llama-server rejected an oversized
  // request ("request (32900 tokens) exceeds the available context size
  // (32768)") but stream() never checked resp.ok and fromOpenAIStreamChunk
  // drops chunks without choices — the loop saw a silent 0-token end_turn
  // every remaining turn instead of the error.
  afterEach(() => { vi.unstubAllGlobals() })

  it('throws on non-OK HTTP response instead of silently ending the stream', async () => {
    vi.stubGlobal('fetch', async () => new Response(
      JSON.stringify({ error: { message: 'request (32900 tokens) exceeds the available context size (32768)' } }),
      { status: 400, statusText: 'Bad Request' },
    ))
    const p = makeProvider()
    await expect(drain(p.stream({ model: 'qwen3.6', messages: [] } as any)))
      .rejects.toThrow(/32900|HTTP 400/)
  })

  it('throws when a data chunk carries an error payload', async () => {
    const sse = 'data: {"error":{"message":"context shift is disabled"}}\n\ndata: [DONE]\n\n'
    vi.stubGlobal('fetch', async () => new Response(sse, { status: 200 }))
    const p = makeProvider()
    await expect(drain(p.stream({ model: 'qwen3.6', messages: [] } as any)))
      .rejects.toThrow(/context shift is disabled/)
  })

  it('throws on SSE error:-prefixed lines (llama.cpp error events)', async () => {
    const sse = 'error: {"code":500,"message":"slot unavailable","type":"unavailable_error"}\n\n'
    vi.stubGlobal('fetch', async () => new Response(sse, { status: 200 }))
    const p = makeProvider()
    await expect(drain(p.stream({ model: 'qwen3.6', messages: [] } as any)))
      .rejects.toThrow(/slot unavailable/)
  })
})

describe('LlamaCppProvider', () => {
  it('has correct name', () => {
    const p = new LlamaCppProvider({
      primaryUrl: 'http://127.0.0.1:8081',
      modelName: 'qwen3.6',
      modelsDir: '/fake/models',
    })
    expect(p.name).toBe('llama-cpp')
  })

  it('getBaseUrl returns primary when no adapter active', () => {
    const p = new LlamaCppProvider({
      primaryUrl: 'http://127.0.0.1:8081',
      modelName: 'qwen3.6',
      modelsDir: '/fake/models',
    })
    expect(p.getBaseUrl()).toBe('http://127.0.0.1:8081')
  })

  it('activeAdapter returns null by default', () => {
    const p = new LlamaCppProvider({
      primaryUrl: 'http://127.0.0.1:8081',
      modelName: 'qwen3.6',
      modelsDir: '/fake/models',
    })
    expect(p.activeAdapter()).toBeNull()
  })

  it('getBaseUrl returns adapterUrl when adapter is active and URL configured', () => {
    const p = new LlamaCppProvider({
      primaryUrl: 'http://127.0.0.1:8081',
      adapterUrl: 'http://192.168.1.50:8081',
      modelName: 'qwen3.6',
      modelsDir: '/fake/models',
    })
    // Simulate adapter being active by calling the internal setter
    p._setActiveAdapter('s3-lora')
    expect(p.getBaseUrl()).toBe('http://192.168.1.50:8081')
    expect(p.activeAdapter()).toBe('s3-lora')
  })

  it('getBaseUrl returns primary after unloadAdapter', () => {
    const p = new LlamaCppProvider({
      primaryUrl: 'http://127.0.0.1:8081',
      adapterUrl: 'http://192.168.1.50:8081',
      modelName: 'qwen3.6',
      modelsDir: '/fake/models',
    })
    p._setActiveAdapter('s3-lora')
    expect(p.getBaseUrl()).toBe('http://192.168.1.50:8081')
    p._clearActiveAdapter()
    expect(p.getBaseUrl()).toBe('http://127.0.0.1:8081')
    expect(p.activeAdapter()).toBeNull()
  })

  it('listModels scans modelsDir', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-list-'))
    try {
      // Create two model dirs
      fs.mkdirSync(path.join(tmpDir, 'qwen3.6'), { recursive: true })
      fs.writeFileSync(path.join(tmpDir, 'qwen3.6', 'model.gguf'), 'x')
      fs.mkdirSync(path.join(tmpDir, 'llama3'), { recursive: true })
      fs.writeFileSync(path.join(tmpDir, 'llama3', 'model.gguf'), 'x')

      const p = new LlamaCppProvider({
        primaryUrl: 'http://127.0.0.1:8081',
        modelName: 'qwen3.6',
        modelsDir: tmpDir,
      })

      const models = p.listModelsSync()
      expect(models).toHaveLength(2)
      const names = models.map(m => m.name)
      expect(names).toContain('qwen3.6')
      expect(names).toContain('llama3')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  // docs/NOW.md, "Found on the way in the model-descriptor work": the list answered every folder from the name
  // table, so a described model the table does not know (Qwen4 on the day it arrived) was listed with no tools.
  it('listModels answers a described model with its descriptor\'s facts, and any other from the name table', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-list-desc-'))
    try {
      const add = (name: string, descriptor?: string) => {
        fs.mkdirSync(path.join(tmpDir, name), { recursive: true })
        fs.writeFileSync(path.join(tmpDir, name, 'model.gguf'), 'x')
        if (descriptor !== undefined) fs.writeFileSync(path.join(tmpDir, name, 'model.yaml'), descriptor)
      }
      add('newmodel-9b', 'name: newmodel-9b\nfamily: qwen-chatml\ncontext_native: 524288\n')
      add('othermodel-2b')
      add('broken-1b', 'name: [unclosed')
      const p = new LlamaCppProvider({ primaryUrl: 'http://127.0.0.1:8081', modelName: 'newmodel-9b', modelsDir: tmpDir })
      const byName = Object.fromEntries(p.listModelsSync().map(m => [m.name, m]))

      // Described: what the descriptor's family can do, and its native context.
      expect(byName['newmodel-9b'].capabilities).toMatchObject({ toolUse: 'native', thinking: 'native', tier: 'advanced', jsonMode: true })
      expect(byName['newmodel-9b'].context_length).toBe(524288)
      expect(byName['newmodel-9b'].family).toBe('qwen-chatml')
      // Not described, and unknown to the table: the table's own answer, no tools.
      expect(byName['othermodel-2b'].capabilities.toolUse).toBe('none')
      expect(byName['othermodel-2b'].family).toBeUndefined()
      // A descriptor that cannot be used is not taken for a described model, and the list still lists the folder.
      expect(byName['broken-1b'].capabilities.toolUse).toBe('none')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('getCompletionsUrl uses getBaseUrl', () => {
    const p = new LlamaCppProvider({
      primaryUrl: 'http://127.0.0.1:8081',
      modelName: 'qwen3.6',
      modelsDir: '/fake/models',
    })
    expect(p.getCompletionsUrl()).toBe('http://127.0.0.1:8081/v1/chat/completions')
  })

  it('retries stream without logprobs after a 400 logprobs rejection, then stays off (Brain Tier 1 degrade)', async () => {
    const bodies: any[] = []
    const realFetch = globalThis.fetch
    const sse = 'data: {"id":"c","model":"m","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    globalThis.fetch = (async (_url: any, init: any) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      if (body.logprobs) {
        return new Response(JSON.stringify({ error: { code: 400, message: 'logprobs is not supported with tools + stream' } }), { status: 400 })
      }
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as any
    try {
      const provider = new LlamaCppProvider({ primaryUrl: 'http://127.0.0.1:9999', modelName: 'qwen3.6', modelsDir: '/tmp' })
      const req = {
        model: 'qwen3.6',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        tools: [{ name: 'Read', description: 'read', input_schema: { type: 'object', properties: {} } }],
      } as any

      const events: any[] = []
      for await (const e of provider.stream(req)) events.push(e)
      // first attempt had logprobs, retry did not, turn still succeeded
      expect(bodies).toHaveLength(2)
      expect(bodies[0].logprobs).toBe(true)
      expect(bodies[1].logprobs).toBeUndefined()
      expect(events.some(e => e.type === 'message_stop')).toBe(true)

      // sticky: next stream never asks for logprobs again
      for await (const _e of provider.stream(req)) { /* drain */ }
      expect(bodies).toHaveLength(3)
      expect(bodies[2].logprobs).toBeUndefined()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('every stream request asks for the usage chunk (stream_options.include_usage)', async () => {
    // Without it llama-server sends no usage/timings chunk, TurnCost stays
    // null, and the economics ledger records the whole mission as unmeasured.
    const bodies: any[] = []
    const realFetch = globalThis.fetch
    const sse = 'data: {"id":"c","model":"m","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    globalThis.fetch = (async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body))
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as any
    try {
      const provider = new LlamaCppProvider({ primaryUrl: 'http://127.0.0.1:9999', modelName: 'qwen3.6', modelsDir: '/tmp' })
      const req = {
        model: 'qwen3.6',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      } as any
      for await (const _e of provider.stream(req)) { /* drain */ }
      expect(bodies).toHaveLength(1)
      expect(bodies[0].stream_options).toEqual({ include_usage: true })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('still throws on non-logprobs 400s in stream', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      return new Response(JSON.stringify({ error: { code: 400, message: 'context overflow' } }), { status: 400 })
    }) as any
    try {
      const provider = new LlamaCppProvider({ primaryUrl: 'http://127.0.0.1:9999', modelName: 'qwen3.6', modelsDir: '/tmp' })
      const req = {
        model: 'qwen3.6',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      } as any
      await expect((async () => {
        for await (const _e of provider.stream(req)) { /* drain */ }
      })()).rejects.toThrow(/HTTP 400/)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('sends tool_choice auto alongside tools (P1.8)', async () => {
    let captured: any = null
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_url: any, init: any) => {
      captured = JSON.parse(init.body)
      return new Response(JSON.stringify({ id: 'r', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }), { status: 200 })
    }) as any
    try {
      const provider = new LlamaCppProvider({ primaryUrl: 'http://127.0.0.1:9999', modelName: 'qwen3.6', modelsDir: '/tmp' })
      await provider.complete({
        model: 'qwen3.6',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        tools: [{ name: 'Read', description: 'read', input_schema: { type: 'object', properties: {} } }],
      } as any)
      expect(captured.tools).toHaveLength(1)
      expect(captured.tool_choice).toBe('auto')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  // F171: generative-UI forcing. 'required' rides on the request; without
  // tools there is nothing to require; a server that refuses it costs the
  // forcing (sticky 'auto'), never the turn.
  it('passes tool_choice required through with tools, never without them', async () => {
    const bodies: any[] = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body))
      return new Response(JSON.stringify({ id: 'r', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }), { status: 200 })
    }) as any
    try {
      const provider = new LlamaCppProvider({ primaryUrl: 'http://127.0.0.1:9999', modelName: 'qwen3.6', modelsDir: '/tmp' })
      const msg = [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }]
      const tools = [{ name: 'RenderUI', description: 'draw', input_schema: { type: 'object', properties: {} } }]
      await provider.complete({ model: 'qwen3.6', messages: msg, tools, tool_choice: 'required' } as any)
      await provider.complete({ model: 'qwen3.6', messages: msg, tool_choice: 'required' } as any)
      expect(bodies[0].tool_choice).toBe('required')
      expect(bodies[1].tool_choice).toBeUndefined()
      expect(bodies[1].tools).toBeUndefined()
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('retries with tool_choice auto after a 400 tool_choice rejection, then stays on auto', async () => {
    const bodies: any[] = []
    const realFetch = globalThis.fetch
    const sse = 'data: {"id":"c","model":"m","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    globalThis.fetch = (async (_url: any, init: any) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      if (body.tool_choice === 'required') {
        return new Response(JSON.stringify({ error: { code: 400, message: 'Invalid tool_choice: required' } }), { status: 400 })
      }
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as any
    try {
      const provider = new LlamaCppProvider({ primaryUrl: 'http://127.0.0.1:9999', modelName: 'qwen3.6', modelsDir: '/tmp' })
      const req = {
        model: 'qwen3.6',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        tools: [{ name: 'RenderUI', description: 'draw', input_schema: { type: 'object', properties: {} } }],
        tool_choice: 'required',
      } as any
      const events: any[] = []
      for await (const e of provider.stream(req)) events.push(e)
      expect(bodies.map(b => b.tool_choice)).toEqual(['required', 'auto'])
      expect(events.some(e => e.type === 'message_stop')).toBe(true)
      for await (const _e of provider.stream(req)) { /* drain */ }
      expect(bodies.map(b => b.tool_choice)).toEqual(['required', 'auto', 'auto'])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  // Review of stage B: after the refusal every forced call silently went out
  // as 'auto' while the loop's lines still said tool_choice=required and
  // forced=requested; each such call now says on its own line that it was not sent.
  it('says on every forced call after a refusal that required was not sent', async () => {
    const lines: string[] = []
    const realLog = console.log
    console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')) }
    const realFetch = globalThis.fetch
    const sse = 'data: {"id":"c","model":"m","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    globalThis.fetch = (async (_url: any, init: any) => {
      if (JSON.parse(init.body).tool_choice === 'required') {
        return new Response(JSON.stringify({ error: { code: 400, message: 'tool_choice "required" is not supported' } }), { status: 400 })
      }
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as any
    try {
      const provider = new LlamaCppProvider({ primaryUrl: 'http://127.0.0.1:9999', modelName: 'qwen3.6', modelsDir: '/tmp' })
      const tools = [{ name: 'RenderUI', description: 'draw', input_schema: { type: 'object', properties: {} } }]
      const req = { model: 'qwen3.6', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], tools, tool_choice: 'required' } as any
      for await (const _e of provider.stream(req)) { /* drain: refused, retried with auto */ }
      lines.length = 0
      for await (const _e of provider.stream(req)) { /* drain: sent auto from the start */ }
      expect(lines.filter(l => l.startsWith('[llama-cpp] tool_choice=required NOT SENT'))).toHaveLength(1)
      lines.length = 0
      for await (const _e of provider.stream({ ...req, tool_choice: undefined })) { /* drain: never asked */ }
      expect(lines.some(l => l.includes('NOT SENT'))).toBe(false)
    } finally {
      globalThis.fetch = realFetch
      console.log = realLog
    }
  })

  it('a 400 that is not about tool_choice still throws when forcing', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: 400, message: 'context overflow' } }), { status: 400 })) as any
    try {
      const provider = new LlamaCppProvider({ primaryUrl: 'http://127.0.0.1:9999', modelName: 'qwen3.6', modelsDir: '/tmp' })
      const req = {
        model: 'qwen3.6',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        tools: [{ name: 'RenderUI', description: 'draw', input_schema: { type: 'object', properties: {} } }],
        tool_choice: 'required',
      } as any
      await expect((async () => { for await (const _e of provider.stream(req)) { /* drain */ } })()).rejects.toThrow(/HTTP 400: .*context overflow/)
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

describe('LlamaCppProvider uncertainty trace switch', () => {
  // 2026-11-06 benchmark: top_logprobs 8 on every streamed token costs 114 -> 44 tok/s on the 5090.
  it('sends no logprobs fields when uncertaintyTrace is false', async () => {
    const bodies: any[] = []
    const realFetch = globalThis.fetch
    const sse = 'data: {"id":"c","model":"m","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    globalThis.fetch = (async (_url: any, init: any) => {
      bodies.push(JSON.parse(init.body))
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as any
    try {
      const provider = new LlamaCppProvider({ primaryUrl: 'http://127.0.0.1:9999', modelName: 'qwen3.6', modelsDir: '/tmp', uncertaintyTrace: false })
      const req = { model: 'qwen3.6', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] } as any
      for await (const _e of provider.stream(req)) { /* drain */ }
      expect(bodies).toHaveLength(1)
      expect(bodies[0].logprobs).toBeUndefined()
      expect(bodies[0].top_logprobs).toBeUndefined()
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

describe('LlamaCppProvider.capabilityOverride', () => {
  it('unset: probeCapabilities is the table\'s answer', async () => {
    expect(await makeProvider().probeCapabilities('qwen4-35b-a3b-q4km')).toEqual(resolveCapabilities('qwen4-35b-a3b-q4km'))
  })
  it('set: probeCapabilities answers with it', async () => {
    const p = makeProvider()
    p.capabilityOverride = () => ({ toolUse: 'native', thinking: 'native' })
    expect(await p.probeCapabilities('qwen4-35b-a3b-q4km')).toMatchObject({ toolUse: 'native', thinking: 'native', tier: 'advanced', jsonMode: true })
  })
})

describe('the default thinking-off kwargs are one constant (final fix wave of slice M2, item 21: M4)', () => {
  it('the provider sends a copy of it when the descriptor names none', async () => {
    const { DEFAULT_THINKING_OFF_KWARGS } = await import('../../llama/provider.js')
    expect(DEFAULT_THINKING_OFF_KWARGS).toEqual({ enable_thinking: false })
    expect(Object.isFrozen(DEFAULT_THINKING_OFF_KWARGS)).toBe(true)
    const sent = makeProvider().thinkingOffKwargs()
    expect(sent).toEqual(DEFAULT_THINKING_OFF_KWARGS)
    expect(sent).not.toBe(DEFAULT_THINKING_OFF_KWARGS)
  })
  it('the agentic bench and the qualification script import it and write no literal of their own; the side query keeps its own', () => {
    const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8')
    for (const p of ['benchmark/true/benchAgentic.ts', 'scripts/cynco-qualify.mjs']) {
      const text = read(p)
      expect(text, p).toMatch(/import \{[^}]*\bDEFAULT_THINKING_OFF_KWARGS\b[^}]*\} from '\.\.\/(?:\.\.\/)?engine\/llama\/provider\.js'/)
      expect(text, p).not.toMatch(/\{\s*enable_thinking:\s*false\s*\}/)
    }
    expect(read('engine/bridge/sideQuery.ts')).toContain('{ enable_thinking: false, preserve_thinking: false }')
  })
})
