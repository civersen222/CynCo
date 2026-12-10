/**
 * F323: the recent reasoning goes back to a model whose chat template renders it.
 *
 * Qwen4's template renders every earlier assistant message as `<think>{reasoning}</think>{content}`; with no
 * reasoning sent back it renders an empty `<think></think>`, and the model copied that and stopped thinking
 * (0 of 6 mid-turn calls thought, measured on 2026-12-10). The server says which templates do this
 * (`chat_template_caps.supports_preserve_reasoning`), the process manager reads it at each start, and the provider
 * then sends back the reasoning of the last two owner turns, at most REASONING_SENT_BACK_CHARS of it.
 *
 * The provider cases run against a real HTTP server on port 0, as in thinkingCap.test.ts.
 */
import { describe, expect, it, afterEach } from 'vitest'
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { LlamaCppProvider } from '../../llama/provider.js'
import { validateChatTemplate } from '../../llama/processManager.js'
import { toOpenAIMessages, reasoningSentBack, REASONING_SENT_BACK_CHARS } from '../../ollama/format.js'
import type { Message } from '../../types.js'

const owner = (text: string): Message => ({ role: 'user', content: [{ type: 'text', text }] })
const result = (id: string): Message => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] })
const call = (id: string, reasoning: string): Message => ({
  role: 'assistant',
  content: [...(reasoning ? [{ type: 'thinking' as const, text: reasoning }] : []), { type: 'tool_use', id, name: 'Read', input: { file_path: 'a' } }],
})
const answer = (reasoning: string, text = 'done'): Message => ({
  role: 'assistant',
  content: [...(reasoning ? [{ type: 'thinking' as const, text: reasoning }] : []), { type: 'text', text }],
})

describe('reasoningSentBack: which assistant messages get their reasoning back (F323)', () => {
  it('the turn before this one and this one; nothing older', () => {
    const msgs: Message[] = [
      owner('first'), call('a', 'r1'), result('a'), answer('r2'),        // 0..3: two turns back
      owner('second'), call('b', 'r3'), result('b'), answer('r4'),       // 4..7: the turn before
      owner('third'), call('c', 'r5'), result('c'),                       // 8..10: this turn
    ]
    expect([...reasoningSentBack(msgs)].sort((x, y) => x - y)).toEqual([5, 7, 9])
  })

  it('a message of tool results alone is not an owner turn', () => {
    const msgs: Message[] = [owner('only'), call('a', 'r1'), result('a'), call('b', 'r2'), result('b'), call('c', 'r3')]
    expect([...reasoningSentBack(msgs)].sort((x, y) => x - y)).toEqual([1, 3, 5])
  })

  it('a message with no reasoning is not picked', () => {
    const msgs: Message[] = [owner('q'), call('a', ''), result('a'), answer('thought')]
    expect([...reasoningSentBack(msgs)]).toEqual([3])
  })

  it('sends back at most maxChars plus the newest message, in blocks, so the choice moves only when a block begins', () => {
    const max = 1000 // blocks of 500
    const msgs: Message[] = [owner('mission')]
    const choices: number[][] = []
    for (let i = 0; i < 12; i++) {
      msgs.push(call(`t${i}`, 'x'.repeat(200)), result(`t${i}`))
      const kept = [...reasoningSentBack(msgs, max)].sort((x, y) => x - y)
      const chars = kept.reduce((n, k) => n + 200, 0)
      expect(chars).toBeLessThanOrEqual(max + 200)
      choices.push(kept)
    }
    // Every call adds 200 characters: a new block of 500 begins at calls 3, 6, 8 and 11 (0-based: cumulative 600,
    // 1200, 1600, 2200 before them), and only there does the first message sent back move.
    const firsts = choices.map(c => c[0])
    const moves = firsts.map((f, i) => (i > 0 && f !== firsts[i - 1] ? i : -1)).filter(i => i >= 0)
    expect(moves.length).toBeLessThanOrEqual(4)
    // Between moves, each call only adds the newest message: the earlier choice is a prefix of the next.
    for (let i = 1; i < choices.length; i++) {
      if (moves.includes(i)) continue
      expect(choices[i].slice(0, choices[i - 1].length)).toEqual(choices[i - 1])
    }
  })

  it('its default bound is REASONING_SENT_BACK_CHARS', () => {
    const msgs: Message[] = [owner('mission')]
    for (let i = 0; i < 40; i++) msgs.push(call(`t${i}`, 'y'.repeat(4000)), result(`t${i}`))
    const kept = reasoningSentBack(msgs)
    expect(kept.size * 4000).toBeLessThanOrEqual(REASONING_SENT_BACK_CHARS + 4000)
    expect(kept.has(msgs.length - 2)).toBe(true)
  })
})

describe('toOpenAIMessages with sendBackReasoning (F323)', () => {
  const msgs: Message[] = [owner('old'), answer('very old thought'), owner('prev'), answer('previous thought'), owner('now'), call('c', 'current thought'), result('c')]

  it('puts reasoning_content on the picked assistant messages and on no other', () => {
    const out = toOpenAIMessages(msgs, { sendBackReasoning: true }) as any[]
    const assistants = out.filter(m => m.role === 'assistant')
    expect(assistants.map(m => m.reasoning_content)).toEqual([undefined, 'previous thought', 'current thought'])
    expect(assistants[2].tool_calls[0].id).toBe('c')
  })

  it('without it, nothing changes: no message carries reasoning_content', () => {
    const out = toOpenAIMessages(msgs) as any[]
    expect(out.some(m => 'reasoning_content' in m)).toBe(false)
    expect(toOpenAIMessages(msgs, { sendBackReasoning: false })).toEqual(out)
  })
})

describe('validateChatTemplate reads whether the template preserves reasoning (F323)', () => {
  const props = (caps: unknown) => (async () => new Response(JSON.stringify({ chat_template: '{% if tools %}x{% endif %}', ...(caps === undefined ? {} : { chat_template_caps: caps }) }), { status: 200 })) as any

  it('true when the server says supports_preserve_reasoning: true', async () => {
    expect((await validateChatTemplate('http://127.0.0.1:1', props({ supports_preserve_reasoning: true }))).preservesReasoning).toBe(true)
  })
  it('false when it says false, says nothing, or the server sends no caps', async () => {
    expect((await validateChatTemplate('http://127.0.0.1:1', props({ supports_preserve_reasoning: false }))).preservesReasoning).toBe(false)
    expect((await validateChatTemplate('http://127.0.0.1:1', props({}))).preservesReasoning).toBe(false)
    expect((await validateChatTemplate('http://127.0.0.1:1', props(undefined))).preservesReasoning).toBe(false)
  })
  it('not true when /props cannot be read', async () => {
    const r = await validateChatTemplate('http://127.0.0.1:1', (async () => { throw new Error('ECONNREFUSED') }) as any)
    expect(r.preservesReasoning === true).toBe(false)
  })
})

const servers: Server[] = []
afterEach(() => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close() }
})

/** A llama-server stand-in that keeps each chat body and answers one word. */
async function fakeServer() {
  const bodies: any[] = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      if (req.url !== '/v1/chat/completions') { res.writeHead(404); res.end(); return }
      bodies.push(JSON.parse(raw))
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ id: 'cmpl-1', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  servers.push(server)
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, bodies }
}

function providerWith(url: string, preservesReasoning: boolean | undefined) {
  const processManager = preservesReasoning === undefined ? undefined
    : { preservesReasoning, settled: async () => {}, noteTurnComplete: () => {} }
  return new LlamaCppProvider({
    primaryUrl: url, modelName: 'qwen', modelsDir: '/fake/models', uncertaintyTrace: false,
    streamFirstByteMs: 60_000, streamIdleMs: 60_000,
    ...(processManager ? { processManager: processManager as any } : {}),
  })
}

async function send(p: LlamaCppProvider, messages: Message[]) {
  for await (const _ of p.stream({ model: 'qwen', messages } as any)) { /* drain */ }
}

describe('LlamaCppProvider sends the reasoning back only to a server whose template preserves it (F323)', () => {
  const msgs: Message[] = [owner('build it'), call('a', 'the plan: measure first'), result('a')]

  it('preserving template: the request carries the turn\'s reasoning', async () => {
    const srv = await fakeServer()
    await send(providerWith(srv.url, true), msgs)
    const assistant = srv.bodies[0].messages.find((m: any) => m.role === 'assistant')
    expect(assistant.reasoning_content).toBe('the plan: measure first')
  })

  it('a template that does not say so, or no process manager: no reasoning in the request', async () => {
    for (const flag of [false, undefined]) {
      const srv = await fakeServer()
      await send(providerWith(srv.url, flag), msgs)
      expect(srv.bodies[0].messages.some((m: any) => 'reasoning_content' in m)).toBe(false)
    }
  })
})
