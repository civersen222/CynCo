// GET /api/models/adapters and POST /api/models/adapter-chat on the dashboard server: an app asks the running model for
// one answer with a chosen LoRA adapter (docs/decisions/2026-12-20-per-request-lora.md).
//
// Who may ask: a client on this PC that presents the apps' key, and nobody else. Not the desk page's token, not a paired
// phone, not the proxy listener, not a browser (any request with an Origin), and the key opens no other route. The
// real server, over HTTP, with a stand-in for the engine's adapter service that records what reached it.
import { describe, expect, it, afterEach, afterAll } from 'vitest'
import http from 'node:http'
import { mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DashboardServer, type DashboardDeps } from '../../dashboard/server.js'
import { loadOrCreateTokens } from '../../security/localToken.js'
import { APPS_KEY_FILENAME, appsKey, heldAppsKey } from '../../llama/serverKey.js'
import type { AdapterChatAnswer } from '../../llama/adapterChat.js'

const here = dirname(fileURLToPath(import.meta.url))
const CONTRACT = JSON.parse(readFileSync(join(here, '../fixtures/adapter-contract-v1.json'), 'utf8'))
const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'cynco-adapter-routes-')); dirs.push(d); return d }
const SERVING = { profile: 'qwen4-uncensored', model: 'qwen4-35b-a3b-uncensored', contextLength: 131072 }

describe('the adapter routes', () => {
  const servers: DashboardServer[] = []
  afterEach(() => { for (const s of servers.splice(0)) s.stop() })

  async function start(o: { wired?: boolean } = {}) {
    const dir = scratch()
    const tokens = loadOrCreateTokens(dir)
    let key = appsKey(dir)!
    const asked: { discover: number; chat: unknown[]; signals: boolean[] } = { discover: 0, chat: [], signals: [] }
    const adapters = {
      discover: () => { asked.discover++; return CONTRACT.discover },
      chat: async (raw: unknown, signal?: AbortSignal): Promise<AdapterChatAnswer> => { asked.chat.push(raw); asked.signals.push(signal instanceof AbortSignal); return { status: 200, body: CONTRACT.receipt } },
      status: () => ({ state: 'ready', switchOn: true }),
    }
    const models: DashboardDeps['models'] = {
      view: () => ({ serving: SERVING, rows: [], unprofiled: [] }),
      switchTo: async () => { throw new Error('not asked here') },
      load: async () => { throw new Error('not asked here') },
      ...(o.wired === false ? {} : { adapters }),
    }
    const server = new DashboardServer({ port: 0, tokens, deps: { models, appsModelKey: () => heldAppsKey(dir) }, proxyPort: 0 })
    servers.push(server)
    const until = Date.now() + 2000
    while ((server.getPort() === 0 || !server.proxyListener()) && Date.now() < until) await new Promise(r => setTimeout(r, 10))
    const desk = `http://127.0.0.1:${server.getPort()}`
    const bearer = (secret: string | null | undefined) => ({ Authorization: `Bearer ${secret}` })
    const discover = (headers: Record<string, string>, path = '/api/models/adapters') => fetch(`${desk}${path}`, { headers })
    const chat = (headers: Record<string, string>, body: string = JSON.stringify(CONTRACT.request), path = '/api/models/adapter-chat') =>
      fetch(`${desk}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body })
    const remote = (method: string, path: string, headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: server.proxyListener()!.port, path, method, headers: { Host: 'pc.tail1234.ts.net', 'Content-Length': '0', ...headers } },
        res => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)) })
      req.on('error', reject)
      req.end()
    })
    const rotate = () => { unlinkSync(join(dir, APPS_KEY_FILENAME)); const old = key; key = appsKey(dir)!; return old }
    return { dir, tokens, asked, bearer, discover, chat, remote, rotate, key: () => key, desk }
  }

  it('an app on this PC with the apps\' key discovers and asks, and is answered in the contract\'s words', async () => {
    const s = await start()
    const d = await s.discover(s.bearer(s.key()))
    expect(d.status).toBe(200)
    expect(await d.json()).toEqual(CONTRACT.discover)
    expect(s.asked.chat).toEqual([])
    const r = await s.chat(s.bearer(s.key()))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual(CONTRACT.receipt)
    expect(s.asked.chat).toEqual([CONTRACT.request])
    expect(s.asked.signals).toEqual([true])
  })

  it('the service\'s refusal passes through with its status and its v1 body', async () => {
    const s = await start()
    ;(s as any).asked.chat.length = 0
    const server = servers.at(-1) as any
    server.deps.models.adapters.chat = async () => ({ status: 409, body: CONTRACT.error })
    const r = await s.chat(s.bearer(s.key()))
    expect(r.status).toBe(409)
    expect(await r.json()).toEqual(CONTRACT.error)
  })

  it('the desk page\'s token and the management token are refused with 403: these routes are the apps\' alone', async () => {
    const s = await start()
    for (const secret of [s.tokens.tokenFor('inference'), s.tokens.tokenFor('management')]) {
      expect((await s.discover(s.bearer(secret))).status).toBe(403)
      expect((await s.chat(s.bearer(secret))).status).toBe(403)
    }
    expect(s.asked).toEqual({ discover: 0, chat: [], signals: [] })
  })

  it('no key, a wrong one, a key in the URL and a key that was replaced: 401, and the engine is not asked', async () => {
    const s = await start()
    const wrong = `${'0'.repeat(64)}-cynco`
    for (const headers of [{}, s.bearer(wrong), s.bearer(''), { Authorization: s.key() }]) {
      expect((await s.discover(headers)).status).toBe(401)
      expect((await s.chat(headers)).status).toBe(401)
    }
    expect((await fetch(`${s.desk}/api/models/adapters?token=${s.key()}`)).status).toBe(401)
    const old = s.rotate()
    expect((await s.discover(s.bearer(old))).status).toBe(401)
    expect((await s.discover(s.bearer(s.key()))).status).toBe(200)
    expect(s.asked.chat).toEqual([])
  })

  it('off this PC nobody asks: the apps\' key is unknown there, and a paired phone is refused by name', async () => {
    const s = await start()
    for (const [method, path] of [['GET', '/api/models/adapters'], ['POST', '/api/models/adapter-chat']]) {
      expect(await s.remote(method, path, s.bearer(s.key())), `${method} ${path} with the apps' key`).toBe(401)
      expect(await s.remote(method, path, s.bearer(s.tokens.addDevice('Pixel').secret)), `${method} ${path} from a paired phone`).toBe(403)
    }
    expect(s.asked).toEqual({ discover: 0, chat: [], signals: [] })
  })

  it('a browser is refused whatever it holds: a request with an Origin is not server to server', async () => {
    const s = await start()
    const origin = { Origin: 'http://127.0.0.1:9161' }
    expect((await s.discover({ ...s.bearer(s.key()), ...origin })).status).toBe(403)
    expect((await s.chat({ ...s.bearer(s.key()), ...origin })).status).toBe(403)
    expect(s.asked).toEqual({ discover: 0, chat: [], signals: [] })
  })

  it('the apps\' key opens these two exact routes and no other method or path', async () => {
    const s = await start()
    const key = s.bearer(s.key())
    expect((await fetch(`${s.desk}/api/models/adapters`, { method: 'POST', headers: key })).status).toBe(401)
    expect((await s.discover(key, '/api/models/adapter-chat')).status).toBe(401)
    expect((await s.chat(key, JSON.stringify(CONTRACT.request), '/api/models/adapters/x')).status).toBe(401)
    expect((await s.discover(key, '/api/models')).status).toBe(401)
    expect((await s.chat(key, JSON.stringify({ profile: 'qwen4' }), '/api/models/switch')).status).toBe(401)
    expect((await s.discover(key, '/api/session')).status).toBe(401)
    expect(s.asked.chat).toEqual([])
  })

  it('a body that is not JSON, not declared as JSON, or over 256 KiB is invalid_request, and the engine is not asked', async () => {
    const s = await start()
    const key = s.bearer(s.key())
    const invalid = { v: 1, error: { code: 'invalid_request' } }
    const notJson = await s.chat(key, '{"v":1,')
    expect([notJson.status, await notJson.json()]).toEqual([400, invalid])
    const plain = await fetch(`${s.desk}/api/models/adapter-chat`, { method: 'POST', headers: { ...key, 'Content-Type': 'text/plain' }, body: JSON.stringify(CONTRACT.request) })
    expect(plain.status).toBe(400)
    const big = structuredClone(CONTRACT.request)
    big.chat.messages[1].content = 'x'.repeat(300 * 1024)
    const large = await s.chat(key, JSON.stringify(big))
    expect([large.status, await large.json()]).toEqual([400, invalid])
    expect(s.asked.chat).toEqual([])
  })

  it('an engine with no adapter service: discovery says disabled, a request is not_ready', async () => {
    const s = await start({ wired: false })
    expect(await (await s.discover(s.bearer(s.key()))).json()).toEqual({ v: 1, state: 'disabled', generation: null, baseId: null, adapters: [] })
    const r = await s.chat(s.bearer(s.key()))
    expect([r.status, await r.json()]).toEqual([503, { v: 1, error: { code: 'not_ready' } }])
  })

  it('the owner reads the status in the model list, with the page\'s token', async () => {
    const s = await start()
    const r = await fetch(`${s.desk}/api/models`, { headers: s.bearer(s.tokens.tokenFor('inference')) })
    expect((await r.json()).adapters).toEqual({ state: 'ready', switchOn: true })
  })
})
