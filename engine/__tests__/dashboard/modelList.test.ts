// The model list on the dashboard (model-choice design, slice M3; F292).
//
// The owner sees one row a profile (the model, its context, whether and when it was measured here, on which build
// and how fast, and which one serves) and switches at the desk with the token the page already holds: no
// management token is asked for (the owner's decision of 2026-12-14). A paired phone may read the list and may
// not switch. The rows here are read from real profile, descriptor and
// qualification files in a scratch home by the real list (`modelRows`), served by the real dashboard server, and
// drawn by the page's own functions lifted from the dashboard page.
import { describe, expect, it, afterEach, afterAll } from 'vitest'
import http from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DashboardServer, dashboardCommandRefusal, type DashboardDeps } from '../../dashboard/server.js'
import { loadOrCreateTokens } from '../../security/localToken.js'
import { modelRows, unprofiledModels, type ModelRow } from '../../llama/modelList.js'
import { loadConfig } from '../../config.js'
import { writeQualification, type QualificationRecord } from '../../llama/qualification.js'
import type { ModelSwitchOutcome } from '../../llama/modelSwitch.js'
import { NOT_REPLAYED_TYPES } from '../../dashboard/replay.js'
import { dashboardPage } from '../helpers/dashboardPage.js'

const here = dirname(fileURLToPath(import.meta.url))
const html = dashboardPage()
const shipped = (name: string) => readFileSync(join(here, '../../llama/descriptors', `${name}.yaml`), 'utf8')

const Q38 = { model: 'qwen3.8-27b-nvfp4', gguf: 'Qwen3.8-27B-NVFP4-MTP-VERY-HIGH.gguf' }
const Q4 = { model: 'qwen4-35b-a3b', gguf: 'Qwen4-35B-A3B-Q4_K_M.gguf' }
const REC = (over: Partial<QualificationRecord>): QualificationRecord => ({
  schema: 1, model: Q38.model, build: 'b9529', serverVersion: 'version: 9529 (96fbe0039)',
  weightsFile: Q38.gguf, weightsBytes: 15, at: '2026-12-05T18:00:00.000Z', commit: '73b9ed88', profile: 'default',
  contexts: [131072], launch: ['--ctx-size', '131072'], template: { raises: [] },
  toolcalls: { requests: 24, pass: 24, drop: 0, other: 0, error: 0 },
  agentic: { turns: 12, sessions: 2, misses: 0, ttftSlopeMsPer1k: 40, decodeTps: 164.9 },
  speed: [{ promptTokens: 2000, tokPerSec: 160 }], memory: [], attentionBytesPerToken: null,
  checkpoint: { baseMib: 149.6, kibPerToken: 4.02, headerBaseMib: 149.6, headerKibPerToken: 4.02 },
  sideQuery: { chars: 300 }, draft: null, ...over,
})

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })

/** A scratch home: Qwen3.8 measured, Qwen4 installed and not measured, a profile for each and one on another provider. */
function home() {
  const root = mkdtempSync(join(tmpdir(), 'cynco-modellist-'))
  dirs.push(root)
  const cynco = join(root, 'home'), models = join(root, 'models')
  for (const [m, descriptor] of [[Q38, shipped(Q38.model)], [Q4, shipped(Q4.model)]] as const) {
    mkdirSync(join(models, m.model), { recursive: true })
    writeFileSync(join(models, m.model, m.gguf), 'not a real gguf')
    writeFileSync(join(models, m.model, 'model.yaml'), descriptor)
  }
  mkdirSync(join(cynco, 'profiles'), { recursive: true })
  writeFileSync(join(cynco, 'profiles', 'default.yaml'), `name: default\nprovider: llama-cpp\nmodel: ${Q38.model}\nmodel_file: ${Q38.gguf}\ncontext_length: 131072\n`)
  writeFileSync(join(cynco, 'profiles', 'qwen4.yaml'), `name: qwen4\nprovider: llama-cpp\nmodel: ${Q4.model}\nmodel_file: ${Q4.gguf}\ncontext_length: 262144\n`)
  writeFileSync(join(cynco, 'profiles', 'cloud.yaml'), 'name: cloud\nprovider: ollama\nmodel: qwen3:14b\n')
  writeQualification(cynco, REC({}))
  return { cynco, models }
}

/** The real list over that home, with the profiles read through the real configuration loader. */
function rowsOf(h: { cynco: string; models: string }, servingProfile: string): ModelRow[] {
  const saved = { CYNCO_HOME: process.env.CYNCO_HOME, LOCALCODE_MODELS_DIR: process.env.LOCALCODE_MODELS_DIR }
  process.env.CYNCO_HOME = h.cynco
  process.env.LOCALCODE_MODELS_DIR = h.models
  try {
    return modelRows({
      profiles: () => ['cloud', 'default', 'qwen4'], configFor: profile => loadConfig({ profile }),
      modelsDir: () => h.models, home: h.cynco, servingProfile,
    })
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  }
}

function extractFunction(src: string, name: string): string {
  const startAt = src.indexOf('function ' + name + '(')
  if (startAt < 0) throw new Error('function ' + name + ' not found in the dashboard page')
  let depth = 0
  for (let i = src.indexOf('{', startAt); i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(startAt, i + 1) }
  }
  throw new Error('unbalanced braces for ' + name)
}
const page = new Function(`${extractFunction(html, 'modelCount')}\n${extractFunction(html, 'modelChipText')}\n${extractFunction(html, 'modelRowModel')}\n${extractFunction(html, 'modelConfirmText')}\nreturn { modelCount, modelChipText, modelRowModel, modelConfirmText };`)() as {
  modelCount: (n: number) => string
  modelChipText: (serving: { model?: string } | null) => string
  modelRowModel: (row: ModelRow, canSwitch: boolean, busy: boolean) => { name: string; facts: string; mark: string | null; button: string | null; unusable: boolean }
  modelConfirmText: (row: ModelRow, servingModel: string) => string
}

describe('the rows, from the files to the page', () => {
  it('the serving model: its profile, model, context, when and on which build it was measured, its speed, and the mark', () => {
    const row = rowsOf(home(), 'default').find(r => r.profile === 'default')!
    expect(page.modelRowModel(row, true, false)).toEqual({
      name: 'default',
      facts: 'qwen3.8-27b-nvfp4 · context 131,072 tokens · measured here 2026-12-05 on b9529, 164.9 tok/s',
      mark: 'serves now',
      button: null, // nothing to switch to: it serves
      unusable: false,
    })
  })

  it('a model installed and not measured here says so, with the build it needs, and can be switched to', () => {
    const row = rowsOf(home(), 'default').find(r => r.profile === 'qwen4')!
    expect(page.modelRowModel(row, true, false)).toEqual({
      name: 'qwen4',
      facts: 'qwen4-35b-a3b · context 262,144 tokens · not measured on this PC (needs build b12973)',
      mark: null,
      button: 'Switch',
      unusable: false,
    })
  })

  it('measured, it shows its own date, build and speed', () => {
    const h = home()
    writeQualification(h.cynco, REC({ model: Q4.model, build: 'b12973', weightsFile: Q4.gguf, at: '2026-12-05T20:30:00.000Z', agentic: { turns: 12, sessions: 2, misses: 0, ttftSlopeMsPer1k: 30, decodeTps: 252 } }))
    const row = rowsOf(h, 'default').find(r => r.profile === 'qwen4')!
    expect(page.modelRowModel(row, true, false).facts).toBe('qwen4-35b-a3b · context 262,144 tokens · measured here 2026-12-05 on b12973, 252 tok/s')
  })

  it('a profile on another provider cannot be picked, and the row says why', () => {
    const row = rowsOf(home(), 'default').find(r => r.profile === 'cloud')!
    const m = page.modelRowModel(row, true, false)
    expect(m.button).toBeNull()
    expect(m.unusable).toBe(true)
    expect(m.facts).toMatch(/^qwen3:14b · cannot be picked: runs on the provider "ollama"/)
  })

  it('the mark follows the profile that serves', () => {
    const rows = rowsOf(home(), 'qwen4')
    expect(page.modelRowModel(rows.find(r => r.profile === 'qwen4')!, true, false)).toMatchObject({ mark: 'serves now', button: null })
    expect(page.modelRowModel(rows.find(r => r.profile === 'default')!, true, false)).toMatchObject({ mark: null, button: 'Switch' })
  })

  it('a phone reads the same rows with no button, and no row has one while a switch runs', () => {
    const row = rowsOf(home(), 'default').find(r => r.profile === 'qwen4')!
    expect(page.modelRowModel(row, false, false).button).toBeNull()
    expect(page.modelRowModel(row, true, true).button).toBeNull()
  })

  it('an installed model no profile names is listed apart', () => {
    const rows = rowsOf(home(), 'default')
    const caps = { tier: 'advanced', toolUse: 'native', thinking: 'native', vision: false, jsonMode: true, contextLength: 131072, streaming: true } as const
    expect(unprofiledModels([{ name: 'qwen3.6-27b-q6k', capabilities: caps }, { name: Q4.model, capabilities: caps }], rows)).toEqual(['qwen3.6-27b-q6k'])
  })
})

describe('the page\'s own words', () => {
  it('the Chat header shows the model that answers, or that it is not known', () => {
    expect(page.modelChipText({ model: 'qwen4-35b-a3b' })).toBe('qwen4-35b-a3b')
    expect(page.modelChipText(null)).toBe('model: not known')
  })

  it('the question asked once before a switch names both models and what is kept', () => {
    const row = rowsOf(home(), 'default').find(r => r.profile === 'qwen4')!
    expect(page.modelConfirmText(row, 'qwen3.8-27b-nvfp4')).toBe(
      'Switch to qwen4-35b-a3b (profile qwen4, context 262,144 tokens)?\n\n'
      + 'qwen3.8-27b-nvfp4 is stopped and this one is loaded. The conversation is kept. Nothing is switched while a turn or a scheduled task is running.'
      + '\n\nThis model has not been measured on this PC: it can serve a chat, and an unattended run on it would be refused.')
  })

  it('a measured model is asked about without the notice', () => {
    const row = rowsOf(home(), 'qwen4').find(r => r.profile === 'default')!
    expect(page.modelConfirmText(row, 'qwen4-35b-a3b')).not.toMatch(/has not been measured/)
  })

  it('the pieces are in the page: the name in the Chat header, its list, the Config panel, the switch request, the frame', () => {
    expect(html).toMatch(/<button class="chat-model" id="chatModel" onclick="toggleModelList\(\)"/)
    expect(html).toContain('id="chatModelList"')
    expect(html).toContain('id="modelsPanel"')
    expect(html).toMatch(/fetch\('\/api\/models\/switch', \{ method: 'POST'/)
    expect(html).toContain("case 'model.serving':")
    expect(extractFunction(html, 'pickModel')).toMatch(/if \(!window\.confirm\(modelConfirmText\(row, serving\)\)\) return;/)
    // The desk page's own token switches: nothing on the page asks for the management token to do it, and a
    // refusal is shown in the server's own words.
    expect(extractFunction(html, 'pickModel')).not.toMatch(/management/i)
    expect(html.slice(html.indexOf('id="modelsPanel"'), html.indexOf('id="modelsBody"'))).not.toMatch(/management token/i)
    expect(html.slice(html.indexOf('id="modelsPanel"'), html.indexOf('id="modelsBody"'))).toMatch(/on this PC only, with no token to paste/)
    // On a phone the name is read-only: the button is disabled and its list never opens.
    expect(extractFunction(html, 'renderModels')).toMatch(/chip\.disabled = !!window\.__CYNCO_REMOTE \|\|/)
    expect(extractFunction(html, 'toggleModelList')).toMatch(/if \(!list \|\| window\.__CYNCO_REMOTE\) return;/)
    // The Context Length slider ends at the context the model server has, not at one model's 131072.
    expect(extractFunction(html, 'renderModels')).toMatch(/ctxSlider\.max = String\(v\.servedContext\);/)
    expect(NOT_REPLAYED_TYPES['model.serving']).toBeTruthy()
  })
})

describe('/api/models on the dashboard server', () => {
  const servers: DashboardServer[] = []
  afterEach(() => { for (const s of servers.splice(0)) s.stop() })

  async function start(models?: DashboardDeps['models']) {
    const dir = mkdtempSync(join(tmpdir(), 'cynco-models-srv-'))
    dirs.push(dir)
    const tokens = loadOrCreateTokens(dir)
    const server = new DashboardServer({ port: 0, tokens, deps: { ...(models ? { models } : {}) }, proxyPort: 0 })
    servers.push(server)
    const until = Date.now() + 2000
    while ((server.getPort() === 0 || !server.proxyListener()) && Date.now() < until) await new Promise(r => setTimeout(r, 10))
    const desk = `http://127.0.0.1:${server.getPort()}`
    const bearer = (scope: 'inference' | 'management') => ({ Authorization: `Bearer ${tokens.tokenFor(scope)}` })
    /** A phone that has paired: its own record, of the read scope. */
    const paired = () => ({ Authorization: `Bearer ${tokens.addDevice('Pixel').secret}` })
    /** As `tailscale serve` forwards it: every client on the proxy listener is remote. */
    const remote = (path: string, method: string, headers: Record<string, string>, body?: string) =>
      new Promise<{ status: number; text: string }>((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: server.proxyListener()!.port, path, method,
          headers: { Host: 'pc.tail1234.ts.net', ...(body ? { 'Content-Length': String(Buffer.byteLength(body)), 'Content-Type': 'application/json' } : {}), ...headers } },
          res => { let text = ''; res.setEncoding('utf8'); res.on('data', c => { text += c }); res.on('end', () => resolve({ status: res.statusCode ?? 0, text })) })
        req.on('error', reject)
        req.end(body)
      })
    return { desk, bearer, paired, remote }
  }
  /** A stand-in engine over the real rows: it records what it was asked to switch to. */
  function engine(outcome?: (profile: string) => ModelSwitchOutcome) {
    const h = home()
    const asked: string[] = []
    const serving = { profile: 'default', model: Q38.model, contextLength: 131072 }
    const models: NonNullable<DashboardDeps['models']> = {
      view: () => ({ serving, rows: rowsOf(h, 'default'), unprofiled: [] }),
      switchTo: async (profile) => {
        asked.push(profile)
        return outcome ? outcome(profile) : { kind: 'switched', ok: true, message: `Switched to ${Q4.model} (profile ${profile}, context 262,144 tokens).`, serving: { profile, model: Q4.model, contextLength: 262144 } }
      },
    }
    return { models, asked }
  }
  const post = (base: string, headers: Record<string, string>, body: unknown = { profile: 'qwen4' }) =>
    fetch(`${base}/api/models/switch`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

  it('reading needs only the read token, and carries the rows, what serves and that the desk may switch', async () => {
    const e = engine()
    const s = await start(e.models)
    const ok = await fetch(`${s.desk}/api/models`, { headers: s.bearer('inference') })
    expect(ok.status).toBe(200)
    const view = await ok.json() as any
    expect(view.available).toBe(true)
    expect(view.canSwitch).toBe(true)
    expect(view.serving).toEqual({ profile: 'default', model: Q38.model, contextLength: 131072 })
    expect(view.rows.map((r: ModelRow) => r.profile)).toEqual(['cloud', 'default', 'qwen4'])
    expect(view.rows.find((r: ModelRow) => r.profile === 'default').qualified).toEqual({ at: '2026-12-05T18:00:00.000Z', build: 'b9529', tokPerSec: 164.9 })
    expect((await fetch(`${s.desk}/api/models`)).status).toBe(401)
  })

  it('the desk page switches with the token it already holds: no management token is asked for', async () => {
    const e = engine()
    const s = await start(e.models)
    const done = await post(s.desk, s.bearer('inference'))
    expect(done.status).toBe(200)
    expect(await done.json()).toMatchObject({ kind: 'switched', ok: true, message: 'Switched to qwen4-35b-a3b (profile qwen4, context 262,144 tokens).' })
    expect(e.asked).toEqual(['qwen4'])
  })

  it('it still takes a token at the desk, and the management token switches as before', async () => {
    const e = engine()
    const s = await start(e.models)
    expect((await post(s.desk, {})).status).toBe(401)
    expect((await post(s.desk, { Authorization: 'Bearer not-a-token' })).status).toBe(401)
    expect(e.asked).toEqual([])
    expect((await post(s.desk, s.bearer('management'))).status).toBe(200)
    expect(e.asked).toEqual(['qwen4'])
  })

  it('a refusal comes back as the engine worded it, with 200: the request was understood', async () => {
    const said = 'Not switched to qwen4: a turn is running; stop it or wait for it to end. qwen3.8-27b-nvfp4 still serves.'
    const e = engine(() => ({ kind: 'refused', ok: false, message: said, serving: { profile: 'default', model: Q38.model, contextLength: 131072 } }))
    const s = await start(e.models)
    const res = await post(s.desk, s.bearer('inference'))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ kind: 'refused', ok: false, message: said })
  })

  it('a switch that throws inside the engine is answered with what it threw, not left to the server\'s own error page', async () => {
    const e = engine(() => { throw new Error('the profiles folder vanished') })
    const s = await start(e.models)
    const log = console.error
    console.error = () => {}
    try {
      const res = await post(s.desk, s.bearer('inference'))
      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({ error: 'the switch failed inside the engine: the profiles folder vanished' })
    } finally { console.error = log }
  })

  it('a paired phone reads the list, is told it cannot switch, and is refused by name when it asks', async () => {
    const e = engine()
    const s = await start(e.models)
    const phone = s.paired()
    const list = await s.remote('/api/models', 'GET', phone)
    expect(list.status).toBe(200)
    expect(JSON.parse(list.text)).toMatchObject({ available: true, canSwitch: false })
    const asked = await s.remote('/api/models/switch', 'POST', phone, JSON.stringify({ profile: 'qwen4' }))
    expect(asked.status).toBe(403)
    expect(JSON.parse(asked.text)).toEqual({ error: 'the model is switched on the CynCo PC only' })
    expect(e.asked).toEqual([])
  })

  it('off this PC the page\'s token and the management token are unknown, as on any gated route', async () => {
    const e = engine()
    const s = await start(e.models)
    for (const scope of ['inference', 'management'] as const) {
      expect((await s.remote('/api/models/switch', 'POST', s.bearer(scope), JSON.stringify({ profile: 'qwen4' }))).status).toBe(401)
    }
    expect((await s.remote('/api/models/switch', 'POST', {}, JSON.stringify({ profile: 'qwen4' }))).status).toBe(401)
    expect(e.asked).toEqual([])
  })

  it('a body that names no profile is refused before the engine is asked', async () => {
    const e = engine()
    const s = await start(e.models)
    for (const body of [{}, { profile: 7 }, { profile: '../default' }, { profile: '' }]) {
      expect((await post(s.desk, s.bearer('inference'), body)).status).toBe(400)
    }
    expect(e.asked).toEqual([])
  })

  it('an engine with no model control (another provider) says so, and the switch answers 503', async () => {
    const s = await start()
    const view = await (await fetch(`${s.desk}/api/models`, { headers: s.bearer('inference') })).json() as any
    expect(view).toMatchObject({ available: false, rows: [], canSwitch: false })
    expect(view.why).toMatch(/not CynCo's to restart/)
    expect((await post(s.desk, s.bearer('inference'))).status).toBe(503)
  })

  it('an unknown path under /api/models is 404 after the token check', async () => {
    const s = await start(engine().models)
    expect((await fetch(`${s.desk}/api/models/x`, { headers: s.bearer('inference') })).status).toBe(404)
    expect((await fetch(`${s.desk}/api/models/x`)).status).toBe(401)
  })

  it('the socket carries no model switch: /model and profile.activate stay refused there', () => {
    expect(dashboardCommandRefusal({ type: 'command', command: '/model', args: 'qwen4' })).toMatch(/not allowed from the dashboard/)
    expect(dashboardCommandRefusal({ type: 'profile.activate', name: 'qwen4' })).toMatch(/not allowed from the dashboard/)
  })
})
