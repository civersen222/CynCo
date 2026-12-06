/**
 * The side query (compaction summaries, reflections) on a model server CynCo does not run
 * (`provider: openai-compat`, D1 of the leaderboard plan, 2026-12-06): it goes through the provider, which
 * holds the base URL and the key, to `<base>/chat/completions`, with thinking off; a server that refuses
 * the thinking-off kwargs is asked again without them; and it never reaches the Ollama API, which such a
 * server does not speak. Without this branch a compaction in a board run would post to `/api/chat`.
 */
import { describe, it, expect, afterEach, afterAll } from 'vitest'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import { OpenAICompatProvider } from '../../providers/openaiCompat.js'
import type { Provider } from '../../provider.js'
import type { LocalCodeConfig } from '../../config.js'

const cwd = mkdtempSync(join(tmpdir(), 'cynco-sqremote-'))
afterAll(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }))
const servers: Server[] = []
afterEach(() => { for (const s of servers.splice(0)) { s.closeAllConnections(); s.close() } })

type Seen = { url: string; auth?: string; body: any }

/** A chat server: `refuseKwargs` answers 400 to a body carrying chat_template_kwargs, as a strict template does. */
async function server(opts: { refuseKwargs?: boolean } = {}) {
  const seen: Seen[] = []
  const s = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null
      seen.push({ url: req.url ?? '', auth: req.headers.authorization, body })
      if (opts.refuseKwargs && body?.chat_template_kwargs) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end('{"error":{"message":"unknown field chat_template_kwargs"}}')
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'the summary' } }] }))
    })
  })
  servers.push(s)
  await new Promise<void>(r => s.listen(0, '127.0.0.1', () => r()))
  return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1`, seen }
}

function config(base: string): LocalCodeConfig {
  return {
    baseUrl: base, model: 'Qwen/Qwen4-35B-A3B-FP8', tier: 'auto', temperature: 1, maxOutputTokens: 8192,
    timeout: 120000, contextLength: 131072, tools: undefined, noScouts: true, approveAll: true,
    provider: 'openai-compat', port: 0, apiKey: 'sk-board',
  } as LocalCodeConfig
}

describe('the side query on a server CynCo does not run', () => {
  it('goes through the provider to <base>/chat/completions with the key, thinking off, and no stream', async () => {
    const srv = await server()
    const loop = new ConversationLoop({
      cwd, emit: () => {}, config: config(srv.base),
      provider: new OpenAICompatProvider({ baseUrl: srv.base, apiKey: 'sk-board' }),
    })
    expect(await loop.runSideQuery('summarize')).toBe('the summary')
    expect(srv.seen.map(s => s.url)).toEqual(['/v1/chat/completions'])
    const [req] = srv.seen
    expect(req.auth).toBe('Bearer sk-board')
    expect(req.body.stream).toBe(false)
    expect(req.body.model).toBe('Qwen/Qwen4-35B-A3B-FP8')
    expect(req.body.chat_template_kwargs).toMatchObject({ enable_thinking: false })
    expect(req.body.messages.at(-1)).toEqual({ role: 'user', content: 'summarize' })
  })

  it('a server whose template refuses the thinking-off kwargs is asked again without them', async () => {
    const srv = await server({ refuseKwargs: true })
    const loop = new ConversationLoop({
      cwd, emit: () => {}, config: config(srv.base),
      provider: new OpenAICompatProvider({ baseUrl: srv.base }),
    })
    expect(await loop.runSideQuery('summarize')).toBe('the summary')
    expect(srv.seen.map(s => Boolean(s.body.chat_template_kwargs))).toEqual([true, false])
  })

  it('a loop given another provider under that configuration is refused by name, and nothing is sent', async () => {
    const srv = await server()
    const other = { name: 'mock', async healthCheck() { return true } } as unknown as Provider
    const loop = new ConversationLoop({ cwd, emit: () => {}, config: config(srv.base), provider: other })
    await expect(loop.runSideQuery('summarize')).rejects.toThrow(/provider is "openai-compat" in the configuration but the loop was given mock/)
    expect(srv.seen).toEqual([])
  })
})
