// POST /api/models/load on the dashboard server: an app asks CynCo to load its model (F332).
//
// Who may ask: a client on this PC that presents the apps' key (the key the owner's apps already send CynCo's model
// server, F328) or the token the desk page holds. Nobody off this PC: a paired phone is refused by name, and the
// apps' key presented from elsewhere is an unknown token like any other. The real server, over HTTP, with a stand-in
// engine that records what it was asked.
import { describe, expect, it, afterEach, afterAll } from 'vitest'
import http from 'node:http'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DashboardServer, type DashboardDeps } from '../../dashboard/server.js'
import { loadOrCreateTokens } from '../../security/localToken.js'
import { APPS_KEY_FILENAME, appsKey, heldAppsKey } from '../../llama/serverKey.js'
import type { ModelLoadOutcome } from '../../llama/appLoad.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'cynco-model-load-')); dirs.push(d); return d }

const SERVING = { profile: 'qwen4-uncensored', model: 'qwen4-35b-a3b-uncensored', contextLength: 131072 }
const LOADED: ModelLoadOutcome = { kind: 'loaded', ok: true, serving: SERVING, message: 'qwen4-35b-a3b-uncensored (profile qwen4-uncensored, context 131,072 tokens) is loaded.' }

describe('the apps\' key as the dashboard reads it (heldAppsKey)', () => {
  it('is the key in the file, and null where there is none; reading never makes one', () => {
    const home = scratch()
    expect(heldAppsKey(home)).toBeNull()
    expect(readdirSync(home)).toEqual([])
    const made = appsKey(home)!
    expect(heldAppsKey(home)).toBe(made)
  })

  it('a file that holds anything but a key CynCo made opens nothing', () => {
    const home = scratch()
    for (const text of ['', 'hunter2', 'a'.repeat(64), `${'a'.repeat(64)}-cynco,${'b'.repeat(64)}-cynco`]) {
      writeFileSync(join(home, APPS_KEY_FILENAME), text)
      expect(heldAppsKey(home), JSON.stringify(text)).toBeNull()
    }
  })
})

describe('POST /api/models/load', () => {
  const servers: DashboardServer[] = []
  afterEach(() => { for (const s of servers.splice(0)) s.stop() })

  async function start(o: { load?: () => Promise<ModelLoadOutcome>; withKey?: boolean; withModels?: boolean } = {}) {
    const dir = scratch()
    const tokens = loadOrCreateTokens(dir)
    const key = o.withKey === false ? null : appsKey(dir)!
    const asked: number[] = []
    const models: DashboardDeps['models'] = {
      view: () => ({ serving: SERVING, rows: [], unprofiled: [] }),
      switchTo: async () => { throw new Error('not asked here') },
      load: async () => { asked.push(Date.now()); return o.load ? o.load() : LOADED },
    }
    const deps: DashboardDeps = { ...(o.withModels === false ? {} : { models }), appsModelKey: () => heldAppsKey(dir) }
    const server = new DashboardServer({ port: 0, tokens, deps, proxyPort: 0 })
    servers.push(server)
    const until = Date.now() + 2000
    while ((server.getPort() === 0 || !server.proxyListener()) && Date.now() < until) await new Promise(r => setTimeout(r, 10))
    const desk = `http://127.0.0.1:${server.getPort()}`
    const post = (headers: Record<string, string>) => fetch(`${desk}/api/models/load`, { method: 'POST', headers })
    /** As `tailscale serve` forwards it: every client on the proxy listener is remote. */
    const remote = (headers: Record<string, string>) => new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: server.proxyListener()!.port, path: '/api/models/load', method: 'POST', headers: { Host: 'pc.tail1234.ts.net', 'Content-Length': '0', ...headers } },
        res => { let text = ''; res.setEncoding('utf8'); res.on('data', c => { text += c }); res.on('end', () => resolve({ status: res.statusCode ?? 0, text })) })
      req.on('error', reject)
      req.end()
    })
    const bearer = (secret: string | null | undefined) => ({ Authorization: `Bearer ${secret}` })
    return { dir, tokens, key, asked, desk, post, remote, bearer }
  }

  it('an app on this PC that sends the apps\' key has the model loaded, and is answered in the engine\'s words', async () => {
    const s = await start()
    const r = await s.post(s.bearer(s.key))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual(LOADED)
    expect(s.asked).toHaveLength(1)
  })

  it('the desk page\'s own token asks the same', async () => {
    const s = await start()
    expect((await s.post(s.bearer(s.tokens.tokenFor('inference')))).status).toBe(200)
    expect(s.asked).toHaveLength(1)
  })

  it('a refusal comes back with 200 and its sentence: the request was understood', async () => {
    const said: ModelLoadOutcome = { kind: 'refused', ok: false, serving: SERVING, message: 'Not loaded: another model server answers on CynCo\'s model port. CynCo takes the port for its own work only; ask that server, or stop it and ask again.' }
    const s = await start({ load: async () => said })
    const r = await s.post(s.bearer(s.key))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual(said)
  })

  it('no token, a wrong one, and a key of the right shape that is not the one in the file: 401, and the engine is not asked', async () => {
    const s = await start()
    expect((await s.post({})).status).toBe(401)
    expect((await s.post(s.bearer('not-a-token'))).status).toBe(401)
    expect((await s.post(s.bearer(`${'0'.repeat(64)}-cynco`))).status).toBe(401)
    expect(s.asked).toEqual([])
  })

  it('with no key file no key opens it, an empty one least of all; the page\'s token still does', async () => {
    const s = await start({ withKey: false })
    expect(existsSync(join(s.dir, APPS_KEY_FILENAME))).toBe(false)
    expect((await s.post(s.bearer(''))).status).toBe(401)
    expect((await s.post(s.bearer('null'))).status).toBe(401)
    expect(s.asked).toEqual([])
    expect((await s.post(s.bearer(s.tokens.tokenFor('inference')))).status).toBe(200)
    expect(existsSync(join(s.dir, APPS_KEY_FILENAME))).toBe(false) // asking made no key
  })

  it('off this PC nobody asks: the apps\' key and the shared tokens are unknown there, and a paired phone is refused by name', async () => {
    const s = await start()
    for (const secret of [s.key, s.tokens.tokenFor('inference'), s.tokens.tokenFor('management')]) {
      expect((await s.remote(s.bearer(secret))).status, 'a secret that is not a device\'s').toBe(401)
    }
    const phone = await s.remote(s.bearer(s.tokens.addDevice('Pixel').secret))
    expect(phone.status).toBe(403)
    expect(JSON.parse(phone.text)).toEqual({ error: 'the model is loaded for an app on the CynCo PC only' })
    expect(s.asked).toEqual([])
  })

  it('the apps\' key opens this one route and nothing else on the dashboard', async () => {
    const s = await start()
    for (const [method, path] of [['GET', '/api/models'], ['POST', '/api/models/switch'], ['GET', '/api/session'], ['GET', '/api/notices'], ['POST', '/config/engine']] as const) {
      const r = await fetch(`${s.desk}${path}`, { method, headers: { 'Content-Type': 'application/json', ...s.bearer(s.key) }, ...(method === 'POST' ? { body: '{}' } : {}) })
      expect(r.status, `${method} ${path}`).toBe(401)
    }
  })

  it('an engine with no model control (another provider) answers 503', async () => {
    const s = await start({ withModels: false })
    const r = await s.post(s.bearer(s.key))
    expect(r.status).toBe(503)
    expect(await r.json()).toEqual({ error: 'this engine has no model of its own to load' })
  })
})
