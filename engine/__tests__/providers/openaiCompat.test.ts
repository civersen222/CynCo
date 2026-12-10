/**
 * The provider for a model server CynCo does not run (D1 of the leaderboard plan, 2026-12-06).
 *
 * Against a real HTTP server on port 0, as the llama.cpp and Ollama stall tests are: what has to be true is
 * what goes over the wire (the key, the body, nothing llama-server alone reads) and what a refusal, a busy
 * answer, an error chunk and a silence do to the request. The class removed on 2026-12-03 had no stall
 * clock, read a refused request as an empty stream and asked for no usage; each of those is pinned here.
 */
import { describe, expect, it, afterEach } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { OpenAICompatProvider, busyCode } from '../../providers/openaiCompat.js'
import { StreamStalledError } from '../../providers/streamWatchdog.js'
import { DEFAULT_THINKING_OFF_KWARGS } from '../../llama/provider.js'
import { isRetryableError } from '../../engine/callModel.js'
import type { CompletionRequest } from '../../provider.js'
import type { StreamEvent } from '../../types.js'

const servers: Server[] = []
afterEach(() => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close() }
})
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

type Seen = { method: string; path: string; auth: string | undefined; body: any }
type Handler = (req: Seen, res: ServerResponse, n: number) => void | Promise<void>

/** A server that records every request and answers each with `handler` (n counts the chat posts). */
async function server(handler: Handler) {
  const seen: Seen[] = []
  let posts = 0
  let closed!: () => void
  const sawClose = new Promise<'closed'>(r => { closed = () => r('closed') })
  const s = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', async () => {
      const entry: Seen = { method: req.method ?? '', path: req.url ?? '', auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null }
      seen.push(entry)
      res.on('close', () => { if (!res.writableEnded) closed() })
      await handler(entry, res, entry.method === 'POST' ? posts++ : -1)
    })
  })
  servers.push(s)
  await new Promise<void>(r => s.listen(0, '127.0.0.1', () => r()))
  return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1`, seen, sawClose }
}

const sse = (res: ServerResponse, chunks: unknown[], done = true) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`)
  if (done) res.write('data: [DONE]\n\n')
  res.end()
}
const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

const request = (over: Partial<CompletionRequest> = {}): CompletionRequest => ({
  model: 'qwen4-35b-a3b',
  system: 'You are CynCo.',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }],
  max_tokens: 512,
  temperature: 1,
  ...over,
})

async function collect(it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = []
  for await (const e of it) out.push(e)
  return out
}

const TOOLS = [{ name: 'Read', description: 'Read a file', input_schema: { type: 'object' as const, properties: { path: { type: 'string' } }, required: ['path'] } }]

describe('a streamed request to a server CynCo does not run', () => {
  it('sends the key, the system message first, the tools, and asks for usage; nothing llama-server alone reads', async () => {
    const srv = await server((_req, res) => sse(res, [
      { id: 'c1', model: 'm', choices: [{ index: 0, delta: { reasoning_content: 'thinking it over' }, finish_reason: null }] },
      { id: 'c1', model: 'm', choices: [{ index: 0, delta: { content: 'Reading.' }, finish_reason: null }] },
      { id: 'c1', model: 'm', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'Read', arguments: '{"path":' } }] }, finish_reason: null }] },
      { id: 'c1', model: 'm', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"a.txt"}' } }] }, finish_reason: 'tool_calls' }] },
      { id: 'c1', model: 'm', choices: [], usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 } },
    ]))
    const p = new OpenAICompatProvider({ baseUrl: srv.base, apiKey: 'sk-test' })
    const events = await collect(p.stream(request({ tools: TOOLS, grammar: 'root ::= "x"' })))

    expect(srv.seen).toHaveLength(1)
    const [req] = srv.seen
    expect({ method: req.method, path: req.path, auth: req.auth }).toEqual({ method: 'POST', path: '/v1/chat/completions', auth: 'Bearer sk-test' })
    expect(req.body.messages[0]).toEqual({ role: 'system', content: 'You are CynCo.' })
    expect(req.body.messages[1]).toEqual({ role: 'user', content: 'hello' })
    expect(req.body).toMatchObject({ model: 'qwen4-35b-a3b', stream: true, max_tokens: 512, temperature: 1, tool_choice: 'auto', stream_options: { include_usage: true } })
    expect(req.body.tools[0].function.name).toBe('Read')
    for (const llamaOnly of ['grammar', 'grammar_lazy', 'grammar_triggers', 'logprobs', 'top_logprobs', 'reasoning_control', 'chat_template_kwargs', 'id_slot', 'cache_prompt']) {
      expect(req.body, llamaOnly).not.toHaveProperty(llamaOnly)
    }

    expect(events[0].type).toBe('message_start')
    expect(events.at(-1)!.type).toBe('message_stop')
    const deltas = events.filter(e => e.type === 'content_block_delta').map(e => (e as any).delta)
    expect(deltas).toContainEqual({ type: 'thinking_delta', thinking: 'thinking it over' })
    expect(deltas).toContainEqual({ type: 'text_delta', text: 'Reading.' })
    const usage = events.find(e => e.type === 'message_delta' && (e as any).usage?.input_tokens !== undefined)
    expect((usage as any)?.usage).toMatchObject({ input_tokens: 120, output_tokens: 30 })
    expect(events.some(e => e.type === 'content_block_start' && (e as any).content_block?.name === 'Read')).toBe(true)
  })

  it('sends no Authorization header without a key', async () => {
    const srv = await server((_req, res) => sse(res, [{ id: 'c', model: 'm', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }]))
    await collect(new OpenAICompatProvider({ baseUrl: srv.base }).stream(request()))
    expect(srv.seen[0].auth).toBeUndefined()
  })

  it('a refused request throws with the server\'s words; it never reads as an empty answer', async () => {
    const srv = await server((_req, res) => json(res, 400, { error: { message: 'context length 300000 exceeds 262144', type: 'invalid_request_error' } }))
    const p = new OpenAICompatProvider({ baseUrl: srv.base })
    const err = await collect(p.stream(request())).catch(e => e)
    expect(err).toBeInstanceOf(Error)
    expect(err.message).toBe('openai-compat server HTTP 400: context length 300000 exceeds 262144')
    expect(isRetryableError(err)).toBe(false)
  })

  it('a busy answer (429, 502, 503, 504) carries a code the model call retries; another status does not', async () => {
    for (const status of [429, 502, 503, 504]) {
      const srv = await server((_req, res) => json(res, status, { error: { message: 'busy' } }))
      const err = await collect(new OpenAICompatProvider({ baseUrl: srv.base }).stream(request())).catch(e => e)
      expect(err.code, String(status)).toBe(`HTTP_${status}`)
      expect(isRetryableError(err), String(status)).toBe(true)
    }
    expect(busyCode(500)).toBeNull()
    expect(busyCode(401)).toBeNull()
  })

  it('an error chunk in the stream throws, as an SSE error event or inside a data chunk', async () => {
    const asData = await server((_req, res) => sse(res, [
      { id: 'c', model: 'm', choices: [{ index: 0, delta: { content: 'part' }, finish_reason: null }] },
      { error: { message: 'the worker died' } },
    ], false))
    const e1 = await collect(new OpenAICompatProvider({ baseUrl: asData.base }).stream(request())).catch(e => e)
    expect(e1.message).toBe('openai-compat server stream error: the worker died')

    const asEvent = await server((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end('error: {"message":"out of memory"}\n\n')
    })
    const e2 = await collect(new OpenAICompatProvider({ baseUrl: asEvent.base }).stream(request())).catch(e => e)
    expect(e2.message).toBe('openai-compat server stream error: out of memory')
  })
})

describe('the stall clock (F235) holds on this provider too', () => {
  it('a server silent before its first byte is cut, the connection closed, and the error not retried', async () => {
    const srv = await server(() => { /* never answers */ })
    const p = new OpenAICompatProvider({ baseUrl: srv.base, streamFirstByteMs: 150, streamIdleMs: 60_000 })
    const err = await collect(p.stream(request())).catch(e => e)
    expect(err).toBeInstanceOf(StreamStalledError)
    expect(err.phase).toBe('first-byte')
    expect(isRetryableError(err)).toBe(false)
    expect(await Promise.race([srv.sawClose, sleep(3000).then(() => 'open')])).toBe('closed')
  })

  it('a server silent mid-reply is cut with phase mid-stream', async () => {
    const srv = await server((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ id: 'c', model: 'm', choices: [{ index: 0, delta: { content: 'one' }, finish_reason: null }] })}\n\n`)
      // then silence, holding the connection
    })
    const p = new OpenAICompatProvider({ baseUrl: srv.base, streamFirstByteMs: 60_000, streamIdleMs: 150 })
    const err = await collect(p.stream(request())).catch(e => e)
    expect(err).toBeInstanceOf(StreamStalledError)
    expect(err.phase).toBe('mid-stream')
    expect(await Promise.race([srv.sawClose, sleep(3000).then(() => 'open')])).toBe('closed')
  })
})

describe('the two once-a-session fallbacks', () => {
  it('a server that refuses tool_choice required is sent auto, then and for the rest of the session', async () => {
    const srv = await server((req, res) => {
      if (req.body.tool_choice === 'required') return json(res, 400, { error: { message: 'tool_choice "required" is not supported' } })
      sse(res, [{ id: 'c', model: 'm', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }])
    })
    const p = new OpenAICompatProvider({ baseUrl: srv.base })
    await collect(p.stream(request({ tools: TOOLS, tool_choice: 'required' })))
    await collect(p.stream(request({ tools: TOOLS, tool_choice: 'required' })))
    expect(srv.seen.map(s => s.body.tool_choice)).toEqual(['required', 'auto', 'auto'])
  })

  it('thinking off is the template switch; a server that refuses it is answered without it, then and afterwards', async () => {
    const srv = await server((req, res) => {
      if (req.body.chat_template_kwargs) return json(res, 400, { error: { message: 'template raised: enable_thinking false needs reasoning_effort off' } })
      json(res, 200, { id: 'c', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'summary' }, finish_reason: 'stop' }] })
    })
    const p = new OpenAICompatProvider({ baseUrl: srv.base })
    const first = await p.complete(request({ thinking: { enabled: false } }))
    expect(first.content).toEqual([{ type: 'text', text: 'summary' }])
    await p.complete(request({ thinking: { enabled: false } }))
    expect(srv.seen.map(s => s.body.chat_template_kwargs ?? null)).toEqual([{ ...DEFAULT_THINKING_OFF_KWARGS }, null, null])
  })

  it('a request refused with the kwargs and without them throws the second refusal and keeps sending the kwargs', async () => {
    const srv = await server((_req, res) => json(res, 400, { error: { message: 'prompt too long' } }))
    const p = new OpenAICompatProvider({ baseUrl: srv.base })
    const err = await p.complete(request({ thinking: { enabled: false } })).catch(e => e)
    expect(err.message).toBe('openai-compat server HTTP 400: prompt too long')
    await p.complete(request({ thinking: { enabled: false } })).catch(() => {})
    expect(srv.seen.map(s => s.body.chat_template_kwargs !== undefined)).toEqual([true, false, true, false])
  })

  it('postChat (the side query) posts the body it is given with the key, unstreamed, under the same fallback', async () => {
    const srv = await server((req, res) => {
      if (req.body.chat_template_kwargs) return json(res, 400, { error: { message: 'no such kwarg' } })
      json(res, 200, { choices: [{ message: { content: 'S4: progress 7' } }] })
    })
    const p = new OpenAICompatProvider({ baseUrl: srv.base, apiKey: 'k' })
    const data = await p.postChat({ model: 'm', messages: [{ role: 'user', content: 'rate' }], max_tokens: 200, chat_template_kwargs: { enable_thinking: false } })
    expect(data).toEqual({ choices: [{ message: { content: 'S4: progress 7' } }] })
    expect(srv.seen.map(s => ({ auth: s.auth, stream: s.body.stream, kwargs: s.body.chat_template_kwargs ?? null }))).toEqual([
      { auth: 'Bearer k', stream: false, kwargs: { enable_thinking: false } },
      { auth: 'Bearer k', stream: false, kwargs: null },
    ])
  })
})

describe('what the provider asks of the server besides completions', () => {
  it('complete() answers text and tool calls from an unstreamed reply', async () => {
    const srv = await server((_req, res) => json(res, 200, {
      id: 'c', model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Reading it.', tool_calls: [{ id: 't1', type: 'function', function: { name: 'Read', arguments: '{"path":"a"}' } }] }, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }))
    const r = await new OpenAICompatProvider({ baseUrl: srv.base }).complete(request({ tools: TOOLS }))
    expect(r.content[0]).toEqual({ type: 'text', text: 'Reading it.' })
    expect(r.content[1]).toMatchObject({ type: 'tool_use', id: 't1', name: 'Read', input: { path: 'a' } })
    expect(srv.seen[0].body.stream).toBe(false)
    expect(srv.seen[0].body).not.toHaveProperty('stream_options')
  })

  it('health, the model list and the served window come from GET <base>/models', async () => {
    const srv = await server((req, res) => {
      if (req.method === 'GET' && req.path === '/v1/models') return json(res, 200, { object: 'list', data: [{ id: 'qwen4', max_model_len: 1048576 }, { id: 'other' }] })
      json(res, 404, {})
    })
    const p = new OpenAICompatProvider({ baseUrl: `${srv.base}/`, apiKey: 'k' })
    expect(await p.healthCheck()).toBe(true)
    expect(await p.servedContextLength('qwen4')).toBe(1048576)
    expect(await p.servedContextLength('other')).toBeNull()
    expect(await p.servedContextLength('absent')).toBeNull()
    expect((await p.listModels()).map(m => [m.name, m.context_length ?? null])).toEqual([['qwen4', 1048576], ['other', null]])
    expect(srv.seen.every(s => s.auth === 'Bearer k')).toBe(true)
  })

  it('a server whose /models is refused or not the OpenAI shape is not healthy, and gives no window', async () => {
    const refused = await server((_req, res) => json(res, 404, { error: 'not found' }))
    const p1 = new OpenAICompatProvider({ baseUrl: refused.base })
    expect(await p1.healthCheck()).toBe(false)
    expect(await p1.servedContextLength('m')).toBeNull()
    const odd = await server((_req, res) => json(res, 200, { models: ['m'] }))
    expect(await new OpenAICompatProvider({ baseUrl: odd.base }).healthCheck()).toBe(false)
    expect(await new OpenAICompatProvider({ baseUrl: 'http://127.0.0.1:1/v1' }).healthCheck()).toBe(false)
  })
})

describe('the recent reasoning goes back only to a server that says its template renders it (F323)', () => {
  const turn: CompletionRequest['messages'] = [
    { role: 'user', content: [{ type: 'text', text: 'build it' }] },
    { role: 'assistant', content: [{ type: 'thinking', text: 'measure first' }, { type: 'tool_use', id: 't1', name: 'Read', input: { path: 'a' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] },
  ]
  const answer = (res: ServerResponse) => sse(res, [{ id: 'c', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] }])

  it('a llama-server whose /props says supports_preserve_reasoning gets the turn\'s reasoning back', async () => {
    const srv = await server((req, res) => {
      if (req.method === 'GET' && req.path === '/props') return json(res, 200, { chat_template_caps: { supports_preserve_reasoning: true } })
      answer(res)
    })
    const p = new OpenAICompatProvider({ baseUrl: srv.base })
    expect(await p.readTemplateCaps()).toBe(true)
    await collect(p.stream(request({ messages: turn })))
    const post = srv.seen.find(s => s.method === 'POST')!
    expect(post.body.messages.find((m: any) => m.role === 'assistant').reasoning_content).toBe('measure first')
  })

  it('a server with no /props (vLLM, SGLang, a proxy), one that says no, and one never asked: no reasoning is sent', async () => {
    for (const props of [null, { chat_template_caps: { supports_preserve_reasoning: false } }, 'unasked'] as const) {
      const srv = await server((req, res) => {
        if (req.method === 'GET' && req.path === '/props') return props === null ? json(res, 404, {}) : json(res, 200, props)
        answer(res)
      })
      const p = new OpenAICompatProvider({ baseUrl: srv.base })
      if (props !== 'unasked') expect(await p.readTemplateCaps()).toBe(false)
      await collect(p.stream(request({ messages: turn })))
      const post = srv.seen.find(s => s.method === 'POST')!
      expect(post.body.messages.some((m: any) => 'reasoning_content' in m)).toBe(false)
    }
  })
})

describe('a template that raises on the thinking-off kwargs is answered with a 500 by llama-server (F323)', () => {
  // The text b12973 sent for Qwen4 at reasoning_effort xhigh, 2026-12-10 (engine-headless.log).
  const raised = { error: { code: 500, message: "\n------------\nWhile executing CallExpression at line 111, column 28 in source:\n...!= 'off' -%}\n        {{- raise_exception('Conflicting thinking settings: enable_thinking=false with reasoning_effort=xhigh.') -}}", type: 'server_error' } }

  it('is retried once without the kwargs, and the kwargs are not sent again', async () => {
    const srv = await server((req, res) => {
      if (req.body?.chat_template_kwargs) return json(res, 500, raised)
      json(res, 200, { id: 'c', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'summary' }, finish_reason: 'stop' }] })
    })
    const p = new OpenAICompatProvider({ baseUrl: srv.base })
    const r = await p.complete(request({ thinking: { enabled: false } }))
    expect(r.content[0]).toEqual({ type: 'text', text: 'summary' })
    await p.complete(request({ thinking: { enabled: false } }))
    const posts = srv.seen.filter(s => s.method === 'POST')
    expect(posts.map(s => 'chat_template_kwargs' in s.body)).toEqual([true, false, false])
  })

  it('a 500 that is not the template\'s is not retried: it throws with the server\'s words', async () => {
    const srv = await server((_req, res) => json(res, 500, { error: { code: 500, message: 'the model crashed' } }))
    const p = new OpenAICompatProvider({ baseUrl: srv.base })
    await expect(p.complete(request({ thinking: { enabled: false } }))).rejects.toThrow(/HTTP 500: .*the model crashed/)
    expect(srv.seen.filter(s => s.method === 'POST')).toHaveLength(1)
  })
})
