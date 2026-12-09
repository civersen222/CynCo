/**
 * F270: the thinking cap a stuck turn carries reaches llama-server.
 *
 * Until this change request.thinking was set by callModel and read by nothing in
 * the llama provider, so the cap never reached the server. Now:
 *  - a capped streamed request carries reasoning_control: true, and once the
 *    streamed reasoning reaches the cap the provider asks the server, once, to end
 *    the reasoning block (POST /v1/chat/completions/control);
 *  - enabled: false is sent through the template's own switch;
 *  - an ordinary request's body is exactly what it was before.
 *
 * A real HTTP server on port 0, as in streamStall.test.ts. The control request is
 * fire-and-forget, so every test that checks it waits for it.
 */
import { describe, expect, it, afterEach } from 'vitest'
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { LlamaCppProvider } from '../../llama/provider.js'

const servers: Server[] = []
afterEach(() => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close() }
})
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
async function waitFor(pred: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now()
  while (!pred() && Date.now() - t0 < ms) await sleep(10)
}

type ControlMode = 'ok' | 'refuse' | '404' | 'destroy' | 'hang'

/**
 * A llama-server stand-in: /v1/chat/completions streams `reasoningChunks`
 * reasoning chunks (one token each) under completion id `cmpl-42`, then content and
 * [DONE]; /v1/chat/completions/control answers as `control` says.
 */
async function fakeServer(opts: { reasoningChunks: number; control: ControlMode }) {
  const bodies: any[] = []
  const controls: Array<{ body: any; writtenAtArrival: number }> = []
  let written = 0
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', async () => {
      const url = req.url ?? ''
      if (url === '/v1/chat/completions/control') {
        controls.push({ body: JSON.parse(raw), writtenAtArrival: written })
        if (opts.control === 'destroy') { req.socket.destroy(); return }
        if (opts.control === 'hang') return
        if (opts.control === '404') { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not Found'); return }
        if (opts.control === 'refuse') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false, message: 'no reasoning block is open' }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true }))
        return
      }
      if (url === '/v1/chat/completions') {
        bodies.push(JSON.parse(raw))
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        for (let i = 0; i < opts.reasoningChunks; i++) {
          res.write(`data: ${JSON.stringify({ id: 'cmpl-42', choices: [{ index: 0, delta: { reasoning_content: 'x' } }] })}\n\n`)
          written++
          await sleep(2)
        }
        res.write(`data: ${JSON.stringify({ id: 'cmpl-42', choices: [{ index: 0, delta: { content: 'done' }, finish_reason: 'stop' }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      res.writeHead(404); res.end()
    })
  })
  servers.push(server)
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as AddressInfo).port
  return { url: `http://127.0.0.1:${port}`, bodies, controls }
}

function provider(url: string) {
  return new LlamaCppProvider({
    primaryUrl: url, modelName: 'qwen', modelsDir: '/fake/models', uncertaintyTrace: false,
    streamFirstByteMs: 60_000, streamIdleMs: 60_000,
  })
}

async function collect(p: LlamaCppProvider, request: any) {
  const events: any[] = []
  for await (const e of p.stream(request)) events.push(e)
  return events
}

describe('the thinking cap reaches llama-server (F270)', () => {
  it('a capped streamed request carries reasoning_control: true', async () => {
    const srv = await fakeServer({ reasoningChunks: 3, control: 'ok' })
    await collect(provider(srv.url), { model: 'qwen', messages: [], thinking: { enabled: true, budget_tokens: 64 } })
    expect(srv.bodies[0].reasoning_control).toBe(true)
  })

  it('an uncapped request has neither reasoning_control nor chat_template_kwargs, and its body is what it was', async () => {
    const srv = await fakeServer({ reasoningChunks: 1, control: 'ok' })
    const p = provider(srv.url)
    await collect(p, { model: 'qwen', messages: [] })
    await collect(p, { model: 'qwen', messages: [], thinking: { enabled: true } })
    for (const body of srv.bodies) {
      expect('reasoning_control' in body).toBe(false)
      expect('chat_template_kwargs' in body).toBe(false)
      // Exactly the keys an ordinary streamed turn sent before F270.
      expect(Object.keys(body).sort()).toEqual(['messages', 'model', 'stream', 'stream_options'])
    }
    expect(srv.controls).toHaveLength(0)
  })

  it('enabled: false sends chat_template_kwargs.enable_thinking === false', async () => {
    const srv = await fakeServer({ reasoningChunks: 1, control: 'ok' })
    await collect(provider(srv.url), { model: 'qwen', messages: [], thinking: { enabled: false } })
    expect(srv.bodies[0].chat_template_kwargs).toEqual({ enable_thinking: false })
    expect('reasoning_control' in srv.bodies[0]).toBe(false)
  })

  it('100 reasoning chunks with cap 64: exactly one control request, with the chunk id, after the 64th', async () => {
    const srv = await fakeServer({ reasoningChunks: 100, control: 'ok' })
    const events = await collect(provider(srv.url), { model: 'qwen', messages: [], thinking: { enabled: true, budget_tokens: 64 } })
    await waitFor(() => srv.controls.length > 0)
    await sleep(100)
    expect(srv.controls).toHaveLength(1)
    expect(srv.controls[0].body).toEqual({ id: 'cmpl-42', action: 'reasoning_end' })
    // The server had written at least the 64th chunk when the request arrived.
    expect(srv.controls[0].writtenAtArrival).toBeGreaterThanOrEqual(64)
    // The stream itself was not cut: all 100 reasoning deltas and the answer came through.
    const thinking = events.filter(e => e.type === 'content_block_delta' && e.delta?.type === 'thinking_delta')
    expect(thinking).toHaveLength(100)
    expect(events.some(e => e.type === 'message_stop')).toBe(true)
  })

  it('a control endpoint that answers 404 does not break the stream', async () => {
    const srv = await fakeServer({ reasoningChunks: 70, control: '404' })
    const events = await collect(provider(srv.url), { model: 'qwen', messages: [], thinking: { enabled: true, budget_tokens: 64 } })
    await waitFor(() => srv.controls.length > 0)
    expect(srv.controls).toHaveLength(1)
    expect(events.some(e => e.type === 'message_stop')).toBe(true)
  })

  it('a control answer of success: false does not break the stream', async () => {
    const srv = await fakeServer({ reasoningChunks: 70, control: 'refuse' })
    const events = await collect(provider(srv.url), { model: 'qwen', messages: [], thinking: { enabled: true, budget_tokens: 64 } })
    await waitFor(() => srv.controls.length > 0)
    expect(srv.controls).toHaveLength(1)
    expect(events.some(e => e.type === 'message_stop')).toBe(true)
  })

  it('a control connection closed by the server does not break the stream', async () => {
    const srv = await fakeServer({ reasoningChunks: 70, control: 'destroy' })
    const events = await collect(provider(srv.url), { model: 'qwen', messages: [], thinking: { enabled: true, budget_tokens: 64 } })
    await waitFor(() => srv.controls.length > 0)
    expect(srv.controls).toHaveLength(1)
    expect(events.some(e => e.type === 'message_stop')).toBe(true)
  })

  it('a control request that never answers is not awaited by the read loop', async () => {
    const srv = await fakeServer({ reasoningChunks: 70, control: 'hang' })
    const t0 = Date.now()
    const events = await collect(provider(srv.url), { model: 'qwen', messages: [], thinking: { enabled: true, budget_tokens: 64 } })
    expect(Date.now() - t0).toBeLessThan(4000)
    expect(events.some(e => e.type === 'message_stop')).toBe(true)
  })
})

/**
 * 2026-12-08, the dynamic thinking cap: whoever set a cap is told what became of it. The report
 * is the regulator's evidence for its next decision (engine/vsm/thinkingCap.ts).
 */
describe('a capped stream reports what became of its cap', () => {
  const reports = (events: any[]) => events.filter(e => e.type === 'message_delta' && e.usage?.reasoning)

  it('a cap that was reached: one usage-only chunk before message_stop, with the cap, the tokens counted and that the server was asked', async () => {
    const srv = await fakeServer({ reasoningChunks: 100, control: 'ok' })
    const events = await collect(provider(srv.url), { model: 'qwen', messages: [], thinking: { enabled: true, budget_tokens: 64 } })
    expect(reports(events)).toHaveLength(1)
    const report = reports(events)[0]
    expect(report.usage.reasoning).toEqual({ cap: 64, spent: 100, endAsked: true })
    // '' says nothing about how the turn ended, so it cannot erase the real stop reason.
    expect(report.delta.stop_reason).toBe('')
    expect(events.indexOf(report)).toBe(events.length - 2)
    expect(events[events.length - 1].type).toBe('message_stop')
  })

  it('a cap that was not reached: reported, and the server was not asked', async () => {
    const srv = await fakeServer({ reasoningChunks: 10, control: 'ok' })
    const events = await collect(provider(srv.url), { model: 'qwen', messages: [], thinking: { enabled: true, budget_tokens: 64 } })
    expect(reports(events).map(e => e.usage.reasoning)).toEqual([{ cap: 64, spent: 10, endAsked: false }])
    expect(srv.controls).toHaveLength(0)
  })

  it('a stream with no cap that reasoned is counted the same way and reports it, with no cap: one count for every call', async () => {
    const srv = await fakeServer({ reasoningChunks: 10, control: 'ok' })
    const p = provider(srv.url)
    for (const request of [{ model: 'qwen', messages: [] }, { model: 'qwen', messages: [], thinking: { enabled: true } }]) {
      const events = await collect(p, request)
      expect(reports(events).map(e => e.usage.reasoning)).toEqual([{ cap: null, spent: 10, endAsked: false }])
      expect(events.indexOf(reports(events)[0])).toBe(events.length - 2)
    }
    expect(srv.controls).toHaveLength(0)
  })

  it('a stream that neither reasoned nor carried a cap reports nothing: its events are what they were', async () => {
    const srv = await fakeServer({ reasoningChunks: 0, control: 'ok' })
    const p = provider(srv.url)
    expect(reports(await collect(p, { model: 'qwen', messages: [] }))).toEqual([])
    expect(reports(await collect(p, { model: 'qwen', messages: [], thinking: { enabled: false } }))).toEqual([])
  })

  it('the count is the larger of the chunks and a quarter of the characters: a chunk can carry several tokens', async () => {
    const server = createServer((req, res) => {
      req.on('data', () => {})
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        // Three chunks of forty characters each: three by chunks, thirty by characters.
        for (let i = 0; i < 3; i++) res.write(`data: ${JSON.stringify({ id: 'c', choices: [{ index: 0, delta: { reasoning_content: 'x'.repeat(40) } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ id: 'c', choices: [{ index: 0, delta: { content: 'done' }, finish_reason: 'stop' }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
      })
    })
    servers.push(server)
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const events = await collect(provider(url), { model: 'qwen', messages: [] })
    expect(reports(events).map(e => e.usage.reasoning)).toEqual([{ cap: null, spent: 30, endAsked: false }])
  })
})

describe('the thinking-off kwargs are the model\'s own when it names them', () => {
  it('enabled: false sends the descriptor\'s thinking-off kwargs when the model names its own, and no enable_thinking', async () => {
    const srv = await fakeServer({ reasoningChunks: 0, control: 'ok' })
    const p = new LlamaCppProvider({ primaryUrl: srv.url, modelName: 'qwen4', modelsDir: '/fake/models', uncertaintyTrace: false, reasoningOff: { reasoning_effort: 'off' } })
    await collect(p, { model: 'qwen4', messages: [], thinking: { enabled: false } })
    expect(srv.bodies[0].chat_template_kwargs).toEqual({ reasoning_effort: 'off' })
  })
})
