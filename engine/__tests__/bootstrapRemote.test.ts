/**
 * The bootstrap of a server CynCo does not run (`bootstrapRemote`, D1 of the leaderboard plan, 2026-12-06).
 * Nothing is started here, so what has to hold is what is refused before any model call, and where the
 * context window comes from: a guessed window is a compaction that fires too late or never.
 */
import { describe, expect, it, afterEach } from 'vitest'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { bootstrapProvider, bootstrapRemote } from '../bootstrapProvider.js'
import { OpenAICompatProvider } from '../providers/openaiCompat.js'
import type { LocalCodeConfig } from '../config.js'

const servers: Server[] = []
afterEach(() => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close() }
})

/** A server whose GET /v1/models answers `models` (null: 404). Records the Authorization headers it saw. */
async function modelsServer(models: unknown[] | null) {
  const auths: Array<string | undefined> = []
  const s = createServer((req, res) => {
    auths.push(req.headers.authorization)
    if (req.method === 'GET' && req.url === '/v1/models' && models) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: models }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  servers.push(s)
  await new Promise<void>(r => s.listen(0, '127.0.0.1', () => r()))
  return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1`, auths }
}

const config = (over: Partial<LocalCodeConfig>): LocalCodeConfig => ({
  provider: 'openai-compat',
  model: 'Qwen/Qwen4-35B-A3B-FP8',
  baseUrl: 'http://127.0.0.1:1/v1',
  contextLength: undefined,
  capabilities: { toolUse: 'native', thinking: 'native' },
  ...over,
} as LocalCodeConfig)

describe('bootstrapRemote', () => {
  it('takes the window the server says it serves, with the key, and sets it on the config', async () => {
    const srv = await modelsServer([{ id: 'Qwen/Qwen4-35B-A3B-FP8', max_model_len: 1048576 }])
    const c = config({ baseUrl: srv.base, apiKey: 'sk-board' })
    const { provider, contextLength } = await bootstrapRemote(c)
    expect(provider).toBeInstanceOf(OpenAICompatProvider)
    expect(contextLength).toBe(1048576)
    expect(c.contextLength).toBe(1048576)
    expect(srv.auths.every(a => a === 'Bearer sk-board')).toBe(true)
    // The profile's capabilities answer over the name table, which does not know Qwen4.
    const caps = await provider.probeCapabilities('Qwen/Qwen4-35B-A3B-FP8')
    expect({ toolUse: caps.toolUse, thinking: caps.thinking }).toEqual({ toolUse: 'native', thinking: 'native' })
  })

  it('a configured window wins, and a server with no /models is not refused for it', async () => {
    const srv = await modelsServer(null)
    const { contextLength } = await bootstrapRemote(config({ baseUrl: srv.base, contextLength: 262144 }))
    expect(contextLength).toBe(262144)
  })

  it('no window anywhere is refused by name: the server gives none, or does not answer', async () => {
    const silent = await modelsServer([{ id: 'Qwen/Qwen4-35B-A3B-FP8' }])
    await expect(bootstrapRemote(config({ baseUrl: silent.base }))).rejects.toThrow(/no context window for 'Qwen\/Qwen4-35B-A3B-FP8': its \/models entry gives no max_model_len; set LOCALCODE_CONTEXT_LENGTH/)
    const absent = await modelsServer(null)
    await expect(bootstrapRemote(config({ baseUrl: absent.base }))).rejects.toThrow(/its \/models did not answer/)
  })

  it('no model, or a model the table does not know with no capabilities.tool_use, is refused before any request', async () => {
    let made = 0
    const make = () => { made++; return new OpenAICompatProvider({ baseUrl: 'http://127.0.0.1:1/v1' }) }
    await expect(bootstrapRemote(config({ model: undefined }), make)).rejects.toThrow(/no model named/)
    await expect(bootstrapRemote(config({ capabilities: undefined }), make)).rejects.toThrow(/is not in the capability table and the profile sets no capabilities.tool_use/)
    await expect(bootstrapRemote(config({ capabilities: { toolUse: 'sometimes' as any } }), make)).rejects.toThrow(/capabilities.tool_use/)
    expect(made).toBe(0)
  })

  it('a model the table knows needs no capabilities in the profile', async () => {
    const srv = await modelsServer([{ id: 'qwen3.8-27b', max_model_len: 131072 }])
    const { contextLength } = await bootstrapRemote(config({ baseUrl: srv.base, model: 'qwen3.8-27b', capabilities: undefined }))
    expect(contextLength).toBe(131072)
  })

  it('bootstrapProvider takes this path for openai-compat and starts no llama-server', async () => {
    const srv = await modelsServer([{ id: 'Qwen/Qwen4-35B-A3B-FP8', max_model_len: 65536 }])
    const { provider } = await bootstrapProvider(config({ baseUrl: srv.base }))
    expect(provider.name).toBe('openai-compat')
    expect((globalThis as any).__llamaProcessManager).toBeUndefined()
  })
})
