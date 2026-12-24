/**
 * One running model server, several LoRAs, one chosen per request (docs/decisions/2026-12-20-per-request-lora.md).
 *
 * The real `ProcessManager` start runs: `spawn` is replaced by a child object of the test's own (nothing is started;
 * its arguments and environment are kept), and a stand-in llama-server on port 0 answers /health, /props, the slot
 * actions, `GET /lora-adapters` with the native ids the test chooses, and /v1/chat/completions, keeping every body.
 * It refuses a request without the start's key, as the real builds do (F328), and records any attempt to change the
 * global adapter scales (`POST /lora-adapters`), which nothing here may make.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const seam = vi.hoisted(() => ({ children: [] as any[], spawned: [] as { args: string[]; env: Record<string, string | undefined> }[] }))

vi.mock('child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('child_process')>()
  const spawn = ((_binary: string, args: string[], opts: { env?: Record<string, string | undefined> }) => {
    const child: any = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.pid = undefined
    child.exitCode = null
    child.signalCode = null
    child.kill = () => { child.exitCode = 0; setImmediate(() => child.emit('exit', 0)); return true }
    child.crash = (code: number) => { child.exitCode = code; child.emit('exit', code) }
    seam.children.push(child)
    seam.spawned.push({ args: [...args], env: { ...(opts?.env ?? {}) } })
    return child
  }) as unknown as typeof real.spawn
  return { ...real, spawn }
})

import { ProcessManager, buildServerArgs, type ProcessManagerConfig } from '../../llama/processManager.js'
import { createAdapterService, type AdapterChatAnswer } from '../../llama/adapterChat.js'
import type { AdapterPlan } from '../../llama/adapterRegistry.js'
import { ActivityRegistry } from '../../power/activity.js'
import { LlamaCppProvider } from '../../llama/provider.js'
import { buildSideQueryBody } from '../../bridge/sideQuery.js'
import { MEASURED_DEFAULT_COST } from '../../llama/checkpointCost.js'

const here = dirname(fileURLToPath(import.meta.url))
const CONTRACT = JSON.parse(readFileSync(join(here, '../fixtures/adapter-contract-v1.json'), 'utf8'))

type Native = { id: number; path: string; scale: number }
let server: Server
let port: number
let dir: string
let native: Native[]
let completions: any[]
let globalWrites: unknown[]
let slotCalls: string[]
let completionMode: 'answer' | 'hang' | 'fail' | 'crash-then-answer'
/** What GET /slots answers: whether a request (an app's, say) is being worked on; and a hold, to open a turn meanwhile. */
let slotsProcessing: boolean
let slotsHold: (() => Promise<void>) | null
const held: ServerResponse[] = []

const BORIN = () => join(dir, 'adapters', 'borin-v1.gguf')
const LYRA = () => join(dir, 'adapters', 'lyra-v1.gguf')

/** The key the last start handed its server: the first of the comma-separated keys in its environment. */
const startKey = (): string => String(seam.spawned.at(-1)?.env.LLAMA_API_KEY ?? '').split(',')[0]

function body(req: IncomingMessage): Promise<string> {
  return new Promise(resolve => { let t = ''; req.setEncoding('utf8'); req.on('data', c => { t += c }); req.on('end', () => resolve(t)) })
}

beforeEach(async () => {
  seam.children.length = 0
  seam.spawned.length = 0
  dir = mkdtempSync(join(tmpdir(), 'cynco-lora-'))
  native = []
  completions = []
  globalWrites = []
  slotCalls = []
  completionMode = 'answer'
  slotsProcessing = false
  slotsHold = null
  mkdirSync(join(dir, 'adapters'))
  writeFileSync(BORIN(), 'borin weights')
  writeFileSync(LYRA(), 'lyra weights')
  server = createServer(async (req, res) => {
    const url = req.url ?? ''
    if (url === '/health') { res.writeHead(200); res.end('{"status":"ok"}'); return }
    if (req.headers.authorization !== `Bearer ${startKey()}`) { res.writeHead(401); res.end('{"error":{"message":"Invalid API Key"}}'); return }
    if (url === '/props') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ chat_template: '{% if tools %}tool{% endif %}' })); return }
    if (url === '/lora-adapters' && req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(native)); return }
    if (url === '/lora-adapters') { globalWrites.push(await body(req)); res.writeHead(200); res.end('{"success":true}'); return }
    if (url === '/slots') {
      if (slotsHold) await slotsHold()
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify([{ id: 0, id_task: 3, is_processing: slotsProcessing }])); return
    }
    if (url.startsWith('/slots/0?action=')) { slotCalls.push(url.slice(16)); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"n_saved":10}'); return }
    if (url === '/v1/chat/completions') {
      completions.push(JSON.parse(await body(req)))
      if (completionMode === 'hang') { held.push(res); return }
      if (completionMode === 'crash-then-answer') seam.children.at(-1).crash(1)
      if (completionMode === 'fail') { res.writeHead(500); res.end('{"error":{"message":"inner details /secret/path"}}'); return }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '{"action":"wait"}', reasoning_content: 'the thoughts are never passed on' } }],
        usage: { prompt_tokens: 31, completion_tokens: 5, total_tokens: 36 },
        timings: { cache_n: 0, prompt_n: 31, prompt_ms: 12.5, predicted_n: 5, predicted_ms: 20 },
      }))
      return
    }
    res.writeHead(404); res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  port = (server.address() as AddressInfo).port
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const r of held.splice(0)) r.destroy()
  server.closeAllConnections?.()
  await new Promise<void>(resolve => server.close(() => resolve()))
  rmSync(dir, { recursive: true, force: true })
})

const sha = (text: string) => createHash('sha256').update(text).digest('hex')
/** The fixture's registry: two verified adapters and one the registry refused. */
function plan(): AdapterPlan {
  return {
    state: 'planned',
    registry: {
      baseId: 'fixture-base', revision: 'fixture-r1', fingerprint: 'fp-1', file: join(dir, 'adapters.yaml'),
      entries: [
        { key: 'borin.v1', file: 'adapters/borin-v1.gguf', path: BORIN(), scale: 0.8, bytes: 13, sha256: sha('borin weights') },
        { key: 'lyra.v1', file: 'adapters/lyra-v1.gguf', path: LYRA(), scale: 0.75, bytes: 12, sha256: sha('lyra weights') },
      ],
      rejected: [{ key: 'mira.v1', why: 'its file targets tensors the model does not have' }],
    },
  }
}

let generations: string[]
function manager(extra: Partial<ProcessManagerConfig> = {}): ProcessManager {
  generations = ['g7', 'g8', 'g9']
  return new ProcessManager({
    binaryPath: join(dir, 'llama-server.exe'), modelPath: join(dir, 'm.gguf'), port,
    slotSavePath: dir, storeDir: join(dir, 'store'), preSpawnCheck: async () => ({ ok: true }),
    adapterPlan: plan(), newGeneration: () => generations.shift() ?? 'g-late',
    ...extra,
  })
}
const start = (pm: ProcessManager): Promise<void> => (pm as any).startProcess()

function service(pm: ProcessManager, o: { activity?: ActivityRegistry; deadlineMs?: number } = {}) {
  return createAdapterService({
    host: pm,
    model: () => 'fixture-model',
    thinkingOff: () => ({ reasoning_effort: 'off', enable_thinking: false }),
    activity: o.activity ?? new ActivityRegistry(),
    ...(o.deadlineMs ? { deadlineMs: o.deadlineMs } : {}),
  })
}

/** The fixture's request, with one field set otherwise. */
function ask(o: { generation?: string; adapterKey?: string | null } = {}): any {
  const r = structuredClone(CONTRACT.request)
  if (o.generation !== undefined) r.generation = o.generation
  if (o.adapterKey !== undefined) r.adapterKey = o.adapterKey
  return r
}
const loraOf = (i: number) => completions[i].lora

describe('the launch of a registry', () => {
  it('each verified file is one --lora, every scale starts at zero, and the start\'s key is never an argument', async () => {
    const pm = manager()
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 0 }]
    await start(pm)
    const args = seam.spawned[0].args
    const loras = args.flatMap((a, i) => (a === '--lora' ? [args[i + 1]] : []))
    expect(loras).toEqual([BORIN(), LYRA()])
    expect(args).toContain('--lora-init-without-apply')
    expect(args.some(a => a.startsWith('--lora-scaled'))).toBe(false)
    expect(args.join(' ')).not.toContain(startKey())
    await pm.stop()
  })

  it('no registry: the launch is the launch of before, byte for byte, and nothing about adapters is asked', async () => {
    // The arguments the code before this change gave for this launch, read from it (git show f321fc86:engine/llama/processManager.ts).
    const config = { modelPath: 'M.gguf', port: 8081, ctxSize: 131072, slotSavePath: 'S', chatTemplateKwargs: { reasoning_effort: 'xhigh' }, reasoningBudget: 4096, specType: 'draft-mtp', specDraftN: 3, checkpointCost: MEASURED_DEFAULT_COST, visionFile: 'V.gguf' }
    const before = ['--model', 'M.gguf', '--port', '8081', '--host', '127.0.0.1', '--ctx-size', '131072', '--n-gpu-layers', '999', '--batch-size', '2048', '--ubatch-size', '2048', '--jinja', '--flash-attn', 'on', '--chat-template-kwargs', '{"reasoning_effort":"xhigh"}', '--spec-type', 'draft-mtp', '--spec-draft-n-max', '3', '--parallel', '1', '--slot-save-path', 'S', '--cache-ram', '21504', '--ctx-checkpoints', '32', '--checkpoint-min-step', '256', '--reasoning-budget', '4096', '--mmproj', 'V.gguf', '--image-max-tokens', '4096']
    expect(buildServerArgs(config)).toEqual(before)
    expect(buildServerArgs({ ...config, loraAdapters: undefined })).toEqual(before)
    expect(buildServerArgs({ ...config, loraAdapters: [] })).toEqual(before)
    expect(before.some(a => a.startsWith('--lora'))).toBe(false)
    const pm = manager({ adapterPlan: undefined })
    await start(pm)
    expect(seam.spawned[0].args).toEqual(buildServerArgs({ ...(pm as any).baseConfig }))
    expect(seam.spawned[0].args.some((a: string) => a.startsWith('--lora'))).toBe(false)
    const svc = service(pm)
    expect(svc.discover()).toEqual({ v: 1, state: 'disabled', generation: null, baseId: null, adapters: [] })
    expect((await svc.chat(ask())).status).toBe(503)
    expect(completions).toEqual([])
    await pm.stop()
  })

  it('a global adapter loaded the old way and the registry never share a launch', async () => {
    const pm = manager()
    native = [{ id: 0, path: join(dir, 'legacy.gguf'), scale: 1 }]
    await pm.restartWithAdapter(join(dir, 'legacy.gguf'))
    const args = seam.spawned.at(-1)!.args
    expect(args.flatMap((a, i) => (a === '--lora' ? [args[i + 1]] : []))).toEqual([join(dir, 'legacy.gguf')])
    expect(args).not.toContain('--lora-init-without-apply')
    const view = pm.adapterView()
    expect(view.state).toBe('unavailable')
    expect(view.why).toMatch(/global adapter/)
    await pm.stop()
  })
})

describe('neutral, Borin, Lyra, neutral: one server, one child, nothing global changed', () => {
  it('each request carries its own selection, every other resident adapter at zero', async () => {
    const pm = manager()
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 0 }]
    await start(pm)
    const svc = service(pm)
    expect(svc.discover()).toEqual(CONTRACT.discover)

    const answers: AdapterChatAnswer[] = []
    for (const key of [null, 'borin.v1', 'lyra.v1', null]) answers.push(await svc.chat(ask({ adapterKey: key })))
    expect(answers.map(a => a.status)).toEqual([200, 200, 200, 200])
    expect(loraOf(0)).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0 }])
    expect(loraOf(1)).toEqual([{ id: 4, scale: 0.8 }, { id: 7, scale: 0 }])
    expect(loraOf(2)).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0.75 }])
    expect(loraOf(3)).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0 }])
    expect(answers[1].body).toEqual(CONTRACT.receipt)
    expect(answers[0].body).toMatchObject({ adapterKey: null, scale: 0, generation: 'g7' })
    expect(JSON.stringify(answers)).not.toContain('thoughts')

    expect(seam.children).toHaveLength(1)
    expect(globalWrites).toEqual([])
    expect(native.every(n => n.scale === 0)).toBe(true)
    await pm.stop()
  })

  it('the body sent upstream is built afresh: the served model, the model\'s thinking-off words, no prompt reuse', async () => {
    const pm = manager()
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 0 }]
    await start(pm)
    await service(pm).chat(ask())
    expect(Object.keys(completions[0]).sort()).toEqual(['cache_prompt', 'chat_template_kwargs', 'lora', 'max_tokens', 'messages', 'model', 'response_format', 'stream', 'temperature'])
    expect(completions[0]).toMatchObject({
      model: 'fixture-model', stream: false, cache_prompt: false, max_tokens: 96, temperature: 0.2,
      chat_template_kwargs: { reasoning_effort: 'off', enable_thinking: false },
      messages: CONTRACT.request.chat.messages, response_format: CONTRACT.request.chat.response_format,
    })
    await pm.stop()
  })
})

describe('the shared test: a new child with the ids the other way round', () => {
  it('g7 is refused before anything is sent, one rediscovery finds g8, and Borin still gets Borin', async () => {
    const pm = manager()
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 0 }]
    await start(pm)
    const svc = service(pm)
    expect((await svc.chat(ask())).status).toBe(200)

    await pm.stop()
    native = [{ id: 4, path: LYRA(), scale: 0 }, { id: 7, path: BORIN(), scale: 0 }]
    await start(pm)
    const sent = completions.length
    const stale = await svc.chat(ask())
    expect(stale).toEqual({ status: 409, body: CONTRACT.error })
    expect(completions).toHaveLength(sent)

    const again = svc.discover()
    expect(again.generation).toBe('g8')
    expect(again.adapters).toEqual(CONTRACT.discover.adapters)
    const ok = await svc.chat(ask({ generation: 'g8' }))
    expect(ok.status).toBe(200)
    expect(ok.body).toEqual({ ...CONTRACT.receipt, generation: 'g8' })
    expect(completions.at(-1).lora).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0.8 }])
    expect(globalWrites).toEqual([])
    await pm.stop()
  })
})

describe('what is refused, and with which code', () => {
  async function ready(): Promise<{ pm: ProcessManager; svc: ReturnType<typeof service>; activity: ActivityRegistry }> {
    const pm = manager()
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 0 }]
    await start(pm)
    const activity = new ActivityRegistry()
    return { pm, svc: service(pm, { activity }), activity }
  }

  it('a key nobody registered is 404, a key the registry refused is 422, both before anything is sent', async () => {
    const { pm, svc } = await ready()
    expect(await svc.chat(ask({ adapterKey: 'ghost.v1' }))).toEqual({ status: 404, body: { v: 1, error: { code: 'unknown_adapter' } } })
    expect(await svc.chat(ask({ adapterKey: 'mira.v1' }))).toEqual({ status: 422, body: { v: 1, error: { code: 'incompatible_adapter' } } })
    expect(completions).toEqual([])
    await pm.stop()
  })

  it('the generation is asked before the key', async () => {
    const { pm, svc } = await ready()
    expect((await svc.chat(ask({ generation: 'g6', adapterKey: 'ghost.v1' }))).body).toEqual(CONTRACT.error)
    await pm.stop()
  })

  it('a turn of CynCo\'s own is open: busy, and the model is not asked', async () => {
    const { pm, svc, activity } = await ready()
    const end = activity.begin('turn')
    expect(await svc.chat(ask())).toEqual({ status: 429, body: { v: 1, error: { code: 'busy' } } })
    end()
    expect(completions).toEqual([])
    await pm.stop()
  })

  it('one request at a time: a second while the first runs is busy', async () => {
    const { pm, svc } = await ready()
    completionMode = 'hang'
    const first = svc.chat(ask())
    await vi.waitFor(() => expect(completions).toHaveLength(1))
    expect((await svc.chat(ask({ adapterKey: 'lyra.v1' }))).status).toBe(429)
    held.splice(0).forEach(r => { r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ choices: [{ message: { content: '{}' } }] })) })
    expect((await first).status).toBe(200)
    expect(completions).toHaveLength(1)
    await pm.stop()
  })

  it('the model server lost during inference: the answer is discarded, never retried', async () => {
    const { pm, svc } = await ready()
    completionMode = 'hang'
    const pending = svc.chat(ask())
    await vi.waitFor(() => expect(completions).toHaveLength(1))
    seam.children[0].crash(1)
    expect(await pending).toEqual({ status: 502, body: { v: 1, error: { code: 'inference_failed' } } })
    expect(completions).toHaveLength(1)
    expect(svc.discover().state).not.toBe('ready')
    await pm.stop()
  })

  it('past the deadline: 504, and the request is cancelled', async () => {
    const pm = manager()
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 0 }]
    await start(pm)
    completionMode = 'hang'
    expect(await service(pm, { deadlineMs: 200 }).chat(ask())).toEqual({ status: 504, body: { v: 1, error: { code: 'deadline_exceeded' } } })
    await pm.stop()
  })

  it('the model server fails: 502, and nothing of what it said is passed on', async () => {
    const { pm, svc } = await ready()
    completionMode = 'fail'
    const r = await svc.chat(ask())
    expect(r).toEqual({ status: 502, body: { v: 1, error: { code: 'inference_failed' } } })
    expect(JSON.stringify(r)).not.toContain('secret')
    await pm.stop()
  })

  it('a global scale someone set after the check: adapted traffic is refused, and the scale is left as it is', async () => {
    const { pm, svc } = await ready()
    native[1].scale = 0.5 // an app with the apps' key posted to /lora-adapters
    expect((await svc.chat(ask())).body).toEqual({ v: 1, error: { code: 'not_ready' } })
    expect(completions).toEqual([])
    expect(globalWrites).toEqual([])
    expect(native[1].scale).toBe(0.5)
    expect(svc.discover().state).toBe('unavailable')
    await pm.stop()
  })
})

describe('the verification of what the server loaded', () => {
  const cases: Array<[string, () => Native[], RegExp]> = [
    ['one adapter missing', () => [{ id: 4, path: BORIN(), scale: 0 }], /2 adapters were asked for and the server has 1/],
    ['a path the registry does not name', () => [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: join(dir, 'other.gguf'), scale: 0 }], /lyra\.v1/],
    ['a scale that is not zero at the start', () => [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 1 }], /not zero/],
    ['the same id twice', () => [{ id: 4, path: BORIN(), scale: 0 }, { id: 4, path: LYRA(), scale: 0 }], /id/],
  ]
  for (const [name, answer, why] of cases) {
    it(`${name}: no adapted traffic, the ordinary model still serves`, async () => {
      const pm = manager()
      native = answer()
      await start(pm)
      expect(pm.isRunning()).toBe(true)
      const view = pm.adapterView()
      expect(view.state).toBe('unavailable')
      expect(view.why).toMatch(why)
      expect(service(pm).discover()).toEqual({ v: 1, state: 'unavailable', generation: null, baseId: null, adapters: [] })
      expect((await service(pm).chat(ask())).status).toBe(503)
      expect(globalWrites).toEqual([])
      await pm.stop()
    })
  }

  it('no paths in what discovery or a receipt says', async () => {
    const pm = manager()
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 0 }]
    await start(pm)
    const svc = service(pm)
    const said = JSON.stringify([svc.discover(), await svc.chat(ask()), pm.adapterView()])
    expect(said).not.toContain(dir.replace(/\\/g, '\\\\'))
    expect(said).not.toContain('.gguf')
    await pm.stop()
  })
})

describe('the slot an adapted request leaves behind', () => {
  it('is not saved as the conversation; the next turn of CynCo\'s own makes it the conversation again', async () => {
    const pm = manager()
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 0 }]
    await start(pm)
    await service(pm).chat(ask())
    const saved = await pm.saveSlot()
    expect(saved.ok).toBe(false)
    expect(saved.detail).toMatch(/adapter/)
    expect(slotCalls).toEqual([])
    pm.noteTurnComplete()
    await vi.waitFor(() => expect(slotCalls).toEqual(['save']))
    await pm.stop()
  })

  it('the idle unload after an adapted request owes the next load nothing', async () => {
    const pm = manager()
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 0 }]
    await start(pm)
    await service(pm).chat(ask())
    await pm.unloadKeepingSlot()
    expect(slotCalls).toEqual([])
    expect(service(pm).discover().state).toBe('cold')
    await start(pm)
    expect(slotCalls).toEqual([])
    await pm.stop()
  })
})

describe('what the review of 2026-12-20 found', () => {
  async function readyPm(): Promise<ProcessManager> {
    const pm = manager()
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 0 }]
    await start(pm)
    return pm
  }
  const provider = (pm: ProcessManager) => new LlamaCppProvider({ primaryUrl: `http://127.0.0.1:${port}`, modelName: 'fixture-model', modelsDir: dir, processManager: pm })
  const ordinary = { model: 'fixture-model', messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hello' }] }], max_tokens: 8 } as any

  it('a global scale that is not zero at the start: no adapted request, and CynCo\'s own requests name every adapter at zero', async () => {
    const pm = manager()
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 1 }]
    await start(pm)
    expect(pm.adapterView().state).toBe('unavailable')
    expect(pm.neutralLora()).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0 }])
    await provider(pm).complete(ordinary)
    expect(completions[0].lora).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0 }])
    await pm.stop()
    expect(pm.neutralLora()).toBeUndefined()
  })

  it('a request of CynCo\'s own routed to a checked adapter: that one at its scale, the rest at zero; the check is handed on once, with the files\' hashes', async () => {
    const pm = manager()
    const seen: unknown[] = []
    pm.onAdaptersVerified = v => seen.push(v)
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 0 }]
    await start(pm)
    expect(seen).toEqual([{ generation: 'g7', baseId: 'fixture-base', adapters: [{ key: 'borin.v1', sha256: sha('borin weights') }, { key: 'lyra.v1', sha256: sha('lyra weights') }] }])
    pm.replayAdaptersVerified()
    expect(seen).toHaveLength(2)
    expect(pm.loraFor('lyra.v1')).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0.75 }])
    expect(pm.loraFor('mira.v1')).toBeUndefined()
    // Asked with the file the owner approved: only while the file this server was checked to hold is that one.
    expect(pm.loraFor('lyra.v1', sha('lyra weights'))).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0.75 }])
    expect(pm.loraFor('lyra.v1', sha('other weights under the same key'))).toBeUndefined()
    await pm.stop()
    expect(pm.loraFor('lyra.v1')).toBeUndefined()
    pm.replayAdaptersVerified()
    expect(seen).toHaveLength(2)
  })

  it('a server whose list does not match the registry hands nothing on and routes nothing', async () => {
    const pm = manager()
    const seen: unknown[] = []
    pm.onAdaptersVerified = v => seen.push(v)
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 1 }]
    await start(pm)
    expect(seen).toEqual([])
    expect(pm.loraFor('borin.v1')).toBeUndefined()
    await pm.stop()
  })

  it('no registry, or a global adapter of before: an ordinary request is what it was, with no lora field', async () => {
    const plain = manager({ adapterPlan: undefined })
    await start(plain)
    expect(plain.neutralLora()).toBeUndefined()
    await provider(plain).complete(ordinary)
    expect('lora' in completions[0]).toBe(false)
    await plain.stop()
    const legacy = manager()
    native = [{ id: 0, path: join(dir, 'legacy.gguf'), scale: 1 }]
    await legacy.restartWithAdapter(join(dir, 'legacy.gguf'))
    expect(legacy.neutralLora()).toBeUndefined()
    await legacy.stop()
  })

  it('the side query names them too', () => {
    const lora = [{ id: 4, scale: 0 }, { id: 7, scale: 0 }]
    expect(buildSideQueryBody({ prompt: 'p', maxTokens: 9, model: 'm', lora }).lora).toEqual(lora)
    expect('lora' in buildSideQueryBody({ prompt: 'p', maxTokens: 9, model: 'm' })).toBe(false)
    const loop = readFileSync(join(here, '../../bridge/conversationLoop.ts'), 'utf8')
    const sideQuery = loop.slice(loop.indexOf('private async sideQuery('), loop.indexOf('private async sideQuery(') + 3000)
    // Neutral unless the compaction was routed to a checked specialist (engine/learning/route.ts, proofB and routing tests).
    // And the routed adapter is asked for where the request is built, after the server is ready (route.test.ts runs it).
    expect(sideQuery).toContain('lora: loraAtSend?.() ?? this.provider.neutralLora?.()')
    expect(sideQuery.indexOf('await this.provider.ready?.(signal)')).toBeLessThan(sideQuery.indexOf('lora: loraAtSend?.()'))
  })

  it('a file replaced after the registry was read: the server serves, nothing is adapted', async () => {
    const pm = manager()
    native = [{ id: 4, path: BORIN(), scale: 0 }, { id: 7, path: LYRA(), scale: 0 }]
    writeFileSync(BORIN(), 'other weights')
    await start(pm)
    expect(pm.isRunning()).toBe(true)
    expect(pm.adapterView()).toMatchObject({ state: 'unavailable', why: expect.stringMatching(/borin\.v1's file \(adapters\/borin-v1\.gguf\) changed/) })
    expect(pm.neutralLora()).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0 }])
    await pm.stop()
  })

  it('another request in the slot: busy, nothing sent', async () => {
    const pm = await readyPm()
    slotsProcessing = true
    expect((await service(pm).chat(ask())).body).toEqual({ v: 1, error: { code: 'busy' } })
    expect(completions).toEqual([])
    await pm.stop()
  })

  it('a turn of CynCo\'s own begun while the slot was read: busy, nothing sent', async () => {
    const pm = await readyPm()
    const activity = new ActivityRegistry()
    let end = () => {}
    slotsHold = async () => { end = activity.begin('turn') }
    expect((await service(pm, { activity }).chat(ask())).body).toEqual({ v: 1, error: { code: 'busy' } })
    end()
    expect(completions).toEqual([])
    await pm.stop()
  })

  it('an answer that comes after its server ended is not a receipt', async () => {
    const pm = await readyPm()
    completionMode = 'crash-then-answer'
    expect(await service(pm).chat(ask())).toEqual({ status: 502, body: { v: 1, error: { code: 'inference_failed' } } })
    expect(completions).toHaveLength(1)
    await pm.stop()
  })

  it('a generation ended while the scales were read: stale, before anything is sent (the host\'s answer is not taken on trust)', async () => {
    const pm = await readyPm()
    const ended = new AbortController()
    const real = pm.adapterLease.bind(pm)
    let leases = 0
    const host = {
      adapterView: () => pm.adapterView(),
      adapterLease: (g: string) => { const l = real(g); leases++; return l && leases > 1 ? { ...l, retired: ended.signal } : l },
      adapterDefaultsHold: async () => { ended.abort(); return true },
      adapterPost: (b: unknown, s: AbortSignal) => pm.adapterPost(b, s),
      slotUse: () => pm.slotUse(),
    }
    const svc = createAdapterService({ host, model: () => 'm', thinkingOff: () => ({}), activity: new ActivityRegistry() })
    expect((await svc.chat(ask())).body).toEqual({ v: 1, error: { code: 'stale_generation' } })
    expect(completions).toEqual([])
    await pm.stop()
  })
})
