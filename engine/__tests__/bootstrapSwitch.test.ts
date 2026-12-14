/**
 * A model switch on a running engine, from the profile files to the answer (model-choice design, slice M3; F292,
 * F293). Real profiles, descriptors, records, binaries' version answers and the real launch plan in a scratch home;
 * only the process manager's class is a stand-in, so no llama-server can start and no card is touched.
 *
 * What is shown: a switch refuses exactly what an engine start refuses, in the start's own words, and stops nothing;
 * a switch that takes makes the configuration, the provider and the profile's name follow the model that serves,
 * and keeps the choice in the home for the next start; the model list reads its rows from the same files.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LocalCodeConfig } from '../config.js'

const seam = vi.hoisted(() => ({ managers: [] as any[], result: { kind: 'switched' } as any, portHeld: false, lazyLoad: null as null | (() => Promise<void>) }))
vi.mock('../llama/processManager.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../llama/processManager.js')>()
  class ProcessManager {
    onWaiting?: (m: string) => void
    config: any
    switched: any[] = []
    constructor(config: unknown) { this.config = config; seam.managers.push(this) }
    async ensureRunning() {}
    async stop() {}
    async settled() {}
    // The lazy load an app asks for (F332): nothing is up until it was asked for, and it can be held open.
    running = false
    lazyLoads = 0
    async isPortOccupied() { return seam.portHeld }
    async ensureRunningLazy() { this.lazyLoads++; await seam.lazyLoad?.(); this.running = true }
    isRunning() { return this.running }
    modelState() { return this.running ? 'warm' : 'cold' }
    launch() { return { binary: this.config.binaryPath, args: real.buildServerArgs(this.config) } }
    launchOf(next: any) { return { binary: next.binaryPath, args: real.buildServerArgs(next) } }
    async switchModel(next: any, opts: any) {
      this.switched.push({ next, opts })
      if (seam.result.kind === 'switched' || seam.result.kind === 'next-load') this.config = next
      return seam.result
    }
  }
  return { ...real, ProcessManager }
})
// The stand-in binaries hold their version line as their content; asking one reads the file.
vi.mock('../llama/buildVersion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../llama/buildVersion.js')>()),
  readServerVersion: async (p: string) => ({ ok: true as const, text: readFileSync(p, 'utf8') }),
}))

import { bootstrapProvider } from '../bootstrapProvider.js'
import { loadConfig } from '../config.js'
import { LLAMA_SERVER_BINARY } from '../llama/binaryManager.js'
import { writeQualification, type QualificationRecord } from '../llama/qualification.js'
import { readServingChoice, SERVING_CHOICE_FILE } from '../llama/servingChoice.js'
import { activity } from '../power/activity.js'

const shipped = (name: string) => readFileSync(join(process.cwd(), 'engine', 'llama', 'descriptors', `${name}.yaml`), 'utf8')
/** The shipped Qwen4 descriptor with its host-memory bytes cut to fit the 15-byte stand-in weights file (a start refuses more than the file). */
const shippedQ4 = () => shipped('qwen4-35b-a3b').replace(/host_bytes: \d+/, 'host_bytes: 8')
const Q38 = { model: 'qwen3.8-27b-nvfp4', gguf: 'Qwen3.8-27B-NVFP4-MTP-VERY-HIGH.gguf' }
const Q4 = { model: 'qwen4-35b-a3b', gguf: 'Qwen4-35B-A3B-Q4_K_M.gguf' }

const PROFILE_DEFAULT = `name: default\nprovider: llama-cpp\nmodel: ${Q38.model}\nmodel_file: ${Q38.gguf}\ncontext_length: 131072\ntemperature: 0.7\nruntime:\n  chat_template_kwargs: { reasoning_effort: medium }\n`
const PROFILE_QWEN4 = `name: qwen4\nprovider: llama-cpp\nmodel: ${Q4.model}\nmodel_file: ${Q4.gguf}\ncontext_length: 262144\ntemperature: 1.0\nruntime:\n  chat_template_kwargs: { reasoning_effort: high }\n`

const REC = (over: Partial<QualificationRecord>): QualificationRecord => ({
  schema: 1, model: Q38.model, build: 'b9529', serverVersion: 'version: 9529 (96fbe0039)',
  weightsFile: Q38.gguf, weightsBytes: 15,
  at: '2026-12-05T18:00:00.000Z', commit: '73b9ed88', profile: 'default',
  contexts: [131072], launch: ['--ctx-size', '131072'], template: { raises: [] },
  toolcalls: { requests: 24, pass: 24, drop: 0, other: 0, error: 0 },
  agentic: { turns: 12, sessions: 2, misses: 0, ttftSlopeMsPer1k: 40, decodeTps: 164.9 },
  speed: [{ promptTokens: 2000, tokPerSec: 160 }],
  memory: [], attentionBytesPerToken: null,
  checkpoint: { baseMib: 149.6, kibPerToken: 4.02, headerBaseMib: 149.6, headerKibPerToken: 4.02 },
  sideQuery: { chars: 300 }, draft: null,
  ...over,
})

const roots: string[] = []
/** A scratch home with two installed models, their builds, their profiles and (unless left out) their records. */
function world(o: { profiles?: Record<string, string>; q4Descriptor?: string | null; bins?: string[]; records?: Array<'q38' | 'q4'> } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cynco-bootswitch-'))
  roots.push(root)
  const home = join(root, 'home'), models = join(root, 'models')
  for (const [m, descriptor] of [[Q38, shipped(Q38.model)], [Q4, o.q4Descriptor === undefined ? shippedQ4() : o.q4Descriptor]] as const) {
    const dir = join(models, m.model)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, m.gguf), 'not a real gguf')
    if (descriptor !== null) writeFileSync(join(dir, 'model.yaml'), descriptor)
  }
  for (const bin of o.bins ?? ['bin', 'bin-b12973']) {
    mkdirSync(join(home, bin), { recursive: true })
    writeFileSync(join(home, bin, LLAMA_SERVER_BINARY), bin === 'bin-b12973' ? 'version: 1.1.0-dev (build 12973, commit 59b716523)' : 'version: 9529 (96fbe0039)')
  }
  mkdirSync(join(home, 'profiles'), { recursive: true })
  for (const [name, text] of Object.entries(o.profiles ?? { default: PROFILE_DEFAULT, qwen4: PROFILE_QWEN4 })) writeFileSync(join(home, 'profiles', `${name}.yaml`), text)
  for (const r of o.records ?? ['q38', 'q4']) {
    writeQualification(home, r === 'q38' ? REC({}) : REC({ model: Q4.model, build: 'b12973', weightsFile: Q4.gguf, profile: 'qwen4', at: '2026-12-05T20:30:00.000Z', agentic: { turns: 12, sessions: 2, misses: 0, ttftSlopeMsPer1k: 30, decodeTps: 252 }, contexts: [262144] }))
  }
  process.env.CYNCO_HOME = home
  process.env.LOCALCODE_MODELS_DIR = models
  return { home, models }
}

/** An engine started on `profile`, as `engine/main.ts` starts one: the configuration loaded, then bootstrapped. */
async function engineOn(profile: string) {
  process.env.LOCALCODE_PROFILE = profile
  process.env.LOCALCODE_PORT = '0'
  const config: LocalCodeConfig = loadConfig()
  const booted = await bootstrapProvider(config)
  const pm = seam.managers[seam.managers.length - 1]
  return { config, provider: booted.provider, models: booted.models!, pm }
}

const SAVED = ['CYNCO_HOME', 'LOCALCODE_MODELS_DIR', 'LOCALCODE_PROFILE', 'LOCALCODE_PORT', 'LOCALCODE_LLAMA_LAZY', 'LOCALCODE_MODEL', 'LOCALCODE_MISSION_MARKER', 'LLAMA_ACTIVATIONS_LAYERS'] as const
let saved: Record<string, string | undefined> = {}
let exitListeners: Function[] = []
beforeEach(() => {
  saved = Object.fromEntries(SAVED.map(k => [k, process.env[k]]))
  seam.managers.length = 0
  seam.result = { kind: 'switched' }
  seam.portHeld = false
  seam.lazyLoad = null
  delete (globalThis as any).__llamaProcessManager
  exitListeners = process.listeners('beforeExit')
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  for (const k of SAVED) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  for (const l of process.listeners('beforeExit')) {
    if (!exitListeners.includes(l)) process.removeListener('beforeExit', l as (...a: any[]) => void)
  }
  delete (globalThis as any).__llamaProcessManager
  vi.restoreAllMocks()
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
})

describe('a switch that takes: the engine follows the model that serves', () => {
  it('Qwen3.8 to Qwen4: the launch is Qwen4\'s own, and config, provider, profile name and the saved choice follow', async () => {
    const w = world()
    const e = await engineOn('default')
    expect(e.models.serving()).toEqual({ profile: 'default', model: Q38.model, contextLength: 131072 })
    expect(e.models.servedContext()).toBe(131072)
    expect((await e.provider.probeCapabilities(Q38.model)).toolUse).toBe('native')

    const out = await e.models.switchTo('qwen4')

    expect(out.kind).toBe('switched')
    expect(out.message).toBe('Switched to qwen4-35b-a3b (profile qwen4, context 262,144 tokens). The conversation is kept: the next message is answered by qwen4-35b-a3b.')
    // The manager was handed Qwen4's own launch: its build's binary, its file, its context, its descriptor's arguments.
    expect(e.pm.switched).toHaveLength(1)
    const next = e.pm.switched[0].next
    expect(next.binaryPath).toBe(join(w.home, 'bin-b12973', LLAMA_SERVER_BINARY))
    expect(next.modelPath).toBe(join(w.models, Q4.model, Q4.gguf))
    expect(next.ctxSize).toBe(262144)
    expect(next.extraArgs).toEqual(['--top-k', '20', '--top-p', '0.95'])
    expect(next.hostBytes).toBe(8)
    expect(next.slotSavePath).toBe(join(w.home, 'slot-cache', Q4.gguf)) // its own slot folder
    expect(next.chatTemplateKwargs).toEqual({ reasoning_effort: 'high' })
    // The same config object the loop and the entry point hold now reads Qwen4.
    expect(e.config.model).toBe(Q4.model)
    expect(e.config.modelFile).toBe(Q4.gguf)
    expect(e.config.contextLength).toBe(262144)
    expect(e.config.temperature).toBe(1.0)
    expect(e.config.reasoningOff).toEqual({ reasoning_effort: 'off', enable_thinking: false }) // Qwen4's own thinking-off kwargs
    expect((e.provider as any).thinkingOffKwargs()).toEqual({ reasoning_effort: 'off', enable_thinking: false })
    expect((e.provider as any).modelName).toBe(Q4.model)
    expect(process.env.LOCALCODE_PROFILE).toBe('qwen4')
    expect(e.models.serving()).toEqual({ profile: 'qwen4', model: Q4.model, contextLength: 262144 })
    // The most the Config tab may raise the budget to is the new server's context, even after it was set lower.
    e.config.contextLength = 65536
    expect(e.models.servedContext()).toBe(262144)
    // Kept for the next engine start, in this engine's own home.
    expect(readServingChoice(w.home)?.profile).toBe('qwen4')
  })

  it('and back: Qwen3.8\'s facts return, and its descriptor names no thinking-off kwargs of its own', async () => {
    const w = world()
    const e = await engineOn('qwen4')
    expect(e.config.reasoningOff).toEqual({ reasoning_effort: 'off', enable_thinking: false })
    const out = await e.models.switchTo('default')
    expect(out.kind).toBe('switched')
    expect(e.pm.switched[0].next.binaryPath).toBe(join(w.home, 'bin', LLAMA_SERVER_BINARY))
    expect(e.config.model).toBe(Q38.model)
    expect(e.config.contextLength).toBe(131072)
    expect(e.config.reasoningOff).toBeUndefined()
    expect((e.provider as any).thinkingOffKwargs()).toEqual({ enable_thinking: false })
    expect(readServingChoice(w.home)?.profile).toBe('default')
  })

  it('a lazy engine with nothing loaded changes what loads next, and still follows', async () => {
    world()
    process.env.LOCALCODE_LLAMA_LAZY = 'true'
    seam.result = { kind: 'next-load' }
    const e = await engineOn('default')
    const out = await e.models.switchTo('qwen4')
    expect(out.kind).toBe('next-load')
    expect(e.pm.switched[0].opts).toEqual({ load: 'if-running' })
    expect(e.config.model).toBe(Q4.model)
  })

  it('a model with no qualification record is switched to for a chat, with the notice in the answer', async () => {
    world({ records: ['q38'] })
    const e = await engineOn('default')
    const out = await e.models.switchTo('qwen4')
    expect(out.kind).toBe('switched')
    expect(out.message).toMatch(/\. Model 'qwen4-35b-a3b' has not been measured on this PC on llama\.cpp build b12973 .*bun --no-install scripts\/cynco-qualify\.mjs qwen4\.$/)
    expect('loadNotice' in e.pm.switched[0].next).toBe(false) // said with the answer, not owed again to the chat
  })

  it('the profile it serves already restarts nothing', async () => {
    world()
    const e = await engineOn('default')
    const out = await e.models.switchTo('default')
    expect(out.kind).toBe('same')
    expect(e.pm.switched).toHaveLength(0)
  })
})

describe('a switch refuses what an engine start refuses, in the start\'s words, and stops nothing', () => {
  const refused = async (w: Parameters<typeof world>[0], profile: string, message: RegExp) => {
    const made = world(w)
    const e = await engineOn('default')
    const out = await e.models.switchTo(profile)
    expect(out.kind).toBe('refused')
    expect(out.message).toMatch(message)
    expect(out.message).toMatch(/qwen3\.8-27b-nvfp4 still serves\.$/)
    expect(e.pm.switched).toHaveLength(0)
    // Nothing followed: the engine is what it was, and no choice was kept.
    expect(e.config.model).toBe(Q38.model)
    expect(e.config.contextLength).toBe(131072)
    expect(process.env.LOCALCODE_PROFILE).toBe('default')
    expect(existsSync(join(made.home, SERVING_CHOICE_FILE))).toBe(false)
    return made
  }

  it('a profile that does not exist', async () => {
    await refused({}, 'gemma', /Not switched to gemma: there is no profile named "gemma"\. Profiles here: .*\bdefault\b.*\bqwen4\b/)
  })
  it('an unknown dialect (the descriptor\'s family)', async () => {
    await refused({ q4Descriptor: 'name: qwen4-35b-a3b\nfamily: qwen4-exp\n' }, 'qwen4', /unknown family "qwen4-exp"/)
  })
  it('a missing build', async () => {
    await refused({ bins: ['bin'] }, 'qwen4', /llama\.cpp build b12973 is not installed: .*bin-b12973/)
  })
  it('a profile value the descriptor rules out: reasoning_effort', async () => {
    await refused({ profiles: { default: PROFILE_DEFAULT, qwen4: PROFILE_QWEN4.replace('reasoning_effort: high', 'reasoning_effort: medium') } }, 'qwen4', /reasoning_effort "medium" is not one this model takes/)
  })
  it('a profile value the descriptor rules out: a context above the native one', async () => {
    await refused({ profiles: { default: PROFILE_DEFAULT, qwen4: PROFILE_QWEN4.replace('context_length: 262144', 'context_length: 2097152') } }, 'qwen4', /context length 2097152 is above this model's native 1048576/)
  })
  it('a model the capability table does not know, with no descriptor', async () => {
    await refused({ q4Descriptor: null }, 'qwen4', /model 'qwen4-35b-a3b' needs a model\.yaml/)
  })
  it('a profile whose model has no GGUF here', async () => {
    await refused({ profiles: { default: PROFILE_DEFAULT, ghost: 'name: ghost\nprovider: llama-cpp\nmodel: qwen9-1b\n' } }, 'ghost', /No GGUF found for 'qwen9-1b'/)
  })
  it('a profile on another provider', async () => {
    await refused({ profiles: { default: PROFILE_DEFAULT, cloud: 'name: cloud\nprovider: ollama\nmodel: qwen3:14b\n' } }, 'cloud', /profile "cloud" runs on the provider "ollama"/)
  })
  it('a slot folder is not made for a model that was refused', async () => {
    const made = await refused({ bins: ['bin'] }, 'qwen4', /not installed/)
    expect(existsSync(join(made.home, 'slot-cache', Q4.gguf))).toBe(false)
  })
})

describe('a switch is refused while the card is held', () => {
  it('a turn of this engine (the activity registry)', async () => {
    world()
    const e = await engineOn('default')
    const end = activity.begin('turn', 'test turn')
    try {
      const out = await e.models.switchTo('qwen4')
      expect(out.kind).toBe('refused')
      expect(out.message).toBe('Not switched to qwen4: a turn is running; stop it or wait for it to end. qwen3.8-27b-nvfp4 still serves.')
      expect(e.pm.switched).toHaveLength(0)
    } finally { end() }
    expect((await e.models.switchTo('qwen4')).kind).toBe('switched') // and not after it
  })

  it('a daemon task\'s claim (gpu-busy.json with a live owner)', async () => {
    const w = world()
    const e = await engineOn('default')
    writeFileSync(join(w.home, 'gpu-busy.json'), JSON.stringify({ pid: process.pid, triggerId: 'mfl-dynasty/weekly', task: 'weekly digest', startedAt: new Date().toISOString(), timeoutMs: 600000 }))
    const out = await e.models.switchTo('qwen4')
    expect(out.kind).toBe('refused')
    expect(out.message).toMatch(/the graphics card is held by a scheduled task \(mfl-dynasty\/weekly: weekly digest\)/)
    expect(e.pm.switched).toHaveLength(0)
  })

  it('an unattended run\'s own engine keeps its model', async () => {
    world()
    const e = await engineOn('default')
    process.env.LOCALCODE_MISSION_MARKER = 'M3_TEST'
    const out = await e.models.switchTo('qwen4')
    expect(out.kind).toBe('refused')
    expect(out.message).toMatch(/this engine is running an unattended run/)
    expect(e.pm.switched).toHaveLength(0)
  })

  it('a model pinned by LOCALCODE_MODEL would load the same one, and is refused for that', async () => {
    world()
    const e = await engineOn('default')
    process.env.LOCALCODE_MODEL = Q38.model
    const out = await e.models.switchTo('qwen4')
    expect(out.kind).toBe('refused')
    expect(out.message).toMatch(/LOCALCODE_MODEL is set in this engine's environment and outranks every profile's model/)
  })
})

describe('an app asks for the model (F332): the engine\'s own lazy load, through the real assembly', () => {
  async function lazyEngine() {
    world()
    process.env.LOCALCODE_LLAMA_LAZY = 'true'
    return engineOn('default')
  }

  it('a cold engine loads through the provider\'s gate and says what it serves; asked again, it is loaded already', async () => {
    const e = await lazyEngine()
    expect(await e.models.load()).toEqual({
      kind: 'loaded', ok: true,
      serving: { profile: 'default', model: Q38.model, contextLength: 131072 },
      message: 'qwen3.8-27b-nvfp4 (profile default, context 131,072 tokens) is loaded.',
    })
    expect(e.pm.lazyLoads).toBe(1)
    expect((await e.models.load()).kind).toBe('already')
    expect(e.pm.lazyLoads).toBe(1)
    expect(activity.snapshot()).toEqual([]) // nothing left open
  })

  it('while it loads it is work in progress by its own name, and a switch asked for meanwhile is refused as that', async () => {
    const e = await lazyEngine()
    let release = () => {}
    seam.lazyLoad = () => new Promise<void>(r => { release = r })
    const loading = e.models.load()
    await vi.waitFor(() => expect(e.pm.lazyLoads).toBe(1))
    expect(activity.snapshot().map(a => [a.kind, a.label])).toContainEqual(['request', 'app-model-load'])
    const out = await e.models.switchTo('qwen4')
    expect(out.message).toBe('Not switched to qwen4: the model is being loaded because an app asked for it; wait for it to end. qwen3.8-27b-nvfp4 still serves.')
    release()
    expect((await loading).kind).toBe('loaded')
  })

  it('another server on the model port is left alone: the lazy load is not asked', async () => {
    const e = await lazyEngine()
    seam.portHeld = true
    const out = await e.models.load()
    expect(out).toMatchObject({ kind: 'refused', ok: false })
    expect(out.message).toMatch(/^Not loaded: another model server answers on CynCo's model port\./)
    expect(e.pm.lazyLoads).toBe(0)
  })

  it('an unattended run\'s own engine loads for nobody else', async () => {
    const e = await lazyEngine()
    process.env.LOCALCODE_MISSION_MARKER = 'F332_TEST'
    const out = await e.models.load()
    expect(out).toMatchObject({ kind: 'refused', ok: false })
    expect(out.message).toMatch(/this engine is running an unattended run/)
    expect(e.pm.lazyLoads).toBe(0)
  })
})

describe('a start that fails leaves the engine as it was', () => {
  it('nothing follows and no choice is kept when the manager says the model it had is back', async () => {
    const w = world()
    seam.result = { kind: 'failed', reason: 'Failed to start llama-server on port 8081: llama-server exited with code 1 before it answered /health; its first error line: bad magic', serving: 'previous' }
    const e = await engineOn('default')
    const out = await e.models.switchTo('qwen4')
    expect(out.kind).toBe('failed')
    expect(out.message).toMatch(/^qwen4-35b-a3b did not start: .*bad magic\. qwen3\.8-27b-nvfp4 was started again and serves as before\.$/)
    expect(e.config.model).toBe(Q38.model)
    expect(e.models.serving().profile).toBe('default')
    expect(existsSync(join(w.home, SERVING_CHOICE_FILE))).toBe(false)
  })
})

describe('the model list: one row a profile, from the profile, the descriptor and the record', () => {
  it('reads context, build, the measured speed and the serving mark from the files', async () => {
    world({ profiles: { default: PROFILE_DEFAULT, qwen4: PROFILE_QWEN4, cloud: 'name: cloud\nprovider: ollama\nmodel: qwen3:14b\n' } })
    const e = await engineOn('default')
    const rows = e.models.rows()
    const row = (name: string) => rows.find(r => r.profile === name)!
    expect(row('default')).toMatchObject({
      provider: 'llama-cpp', model: Q38.model, contextLength: 131072, build: 'b9529', contextNative: 262144,
      qualified: { at: '2026-12-05T18:00:00.000Z', build: 'b9529', tokPerSec: 164.9 }, notQualified: null, unusable: null, serving: true,
    })
    expect(row('qwen4')).toMatchObject({
      provider: 'llama-cpp', model: Q4.model, contextLength: 262144, build: 'b12973', contextNative: 1048576,
      qualified: { at: '2026-12-05T20:30:00.000Z', build: 'b12973', tokPerSec: 252 }, unusable: null, serving: false,
    })
    expect(row('cloud').unusable).toMatch(/runs on the provider "ollama"/)
    await e.models.switchTo('qwen4')
    const after = e.models.rows()
    expect(after.find(r => r.profile === 'qwen4')!.serving).toBe(true)
    expect(after.find(r => r.profile === 'default')!.serving).toBe(false)
  })

  it('a model that was not measured here says why, and can still be asked for', async () => {
    world({ records: ['q38'] })
    const e = await engineOn('default')
    const q4 = e.models.rows().find(r => r.profile === 'qwen4')!
    expect(q4.qualified).toBeNull()
    expect(q4.notQualified).toMatch(/no record at .*qwen4-35b-a3b@b12973\.json/)
    expect(q4.unusable).toBeNull()
  })

  it('a profile whose model is not installed cannot be picked, and says why', async () => {
    world({ profiles: { default: PROFILE_DEFAULT, ghost: 'name: ghost\nprovider: llama-cpp\nmodel: qwen9-1b\n' } })
    const e = await engineOn('default')
    expect(e.models.rows().find(r => r.profile === 'ghost')!.unusable).toMatch(/No GGUF found for 'qwen9-1b'/)
  })

  it('an installed model that no profile names is listed apart (Provider.listModels is its reader)', async () => {
    const w = world({ profiles: { default: PROFILE_DEFAULT } })
    mkdirSync(join(w.models, 'qwen3.6-27b-q6k'), { recursive: true })
    writeFileSync(join(w.models, 'qwen3.6-27b-q6k', 'x.gguf'), 'not a real gguf')
    const e = await engineOn('default')
    expect(e.models.unprofiled()).toEqual(['qwen3.6-27b-q6k', Q4.model])
  })
})
