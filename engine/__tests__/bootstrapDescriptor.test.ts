/**
 * Bootstrap reads a model's descriptor (model.yaml) before any llama-server is started and hands
 * each fact to the component that owns the decision; what it cannot drive it refuses by name.
 * A folder without a descriptor starts as before, except that a name the capability table does
 * not know is refused instead of being sent no tools (F276).
 *
 * Real binaryManager, modelResolver and modelDescriptor; only the process manager's class is a
 * fake, so no llama-server can start.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LocalCodeConfig } from '../config.js'

const built = vi.hoisted(() => [] as any[])
vi.mock('../llama/processManager.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../llama/processManager.js')>()
  class ProcessManager {
    onWaiting?: (m: string) => void
    constructor(config: unknown) { built.push(config) }
    async ensureRunning() {}
    async stop() {}
    isRunning() { return false }
  }
  return { ...real, ProcessManager }
})
// The stand-in binaries hold their version line as their content; asking one reads the file. A stand-in whose content
// is a JSON object holds the failed answer itself (one that timed out, could not be started, ...).
const asked = vi.hoisted(() => [] as string[])
vi.mock('../llama/buildVersion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../llama/buildVersion.js')>()),
  readServerVersion: async (p: string) => {
    asked.push(p)
    const text = readFileSync(p, 'utf8')
    return text.startsWith('{') ? JSON.parse(text) : { ok: true as const, text }
  },
}))

import { bootstrapProvider, capabilityPlan } from '../bootstrapProvider.js'
import { buildServerArgs } from '../llama/processManager.js'
import { LLAMA_SERVER_BINARY } from '../llama/binaryManager.js'
import { spawnRequirementFor } from '../llama/hostResources.js'
import { MEASURED_DEFAULT_COST } from '../llama/checkpointCost.js'
import { applyCapabilityOverride } from '../provider.js'
import { resolveCapabilities } from '../ollama/probe.js'
import { buildSideQueryBody } from '../bridge/sideQuery.js'
import { ggufBytes, ggufTableBytes, loraHeader, QWEN38_HEADER } from './helpers/ggufBytes.js'
import { plannedAdapterPaths } from '../llama/adapterRegistry.js'
import { createHash } from 'node:crypto'
import { stringify } from 'yaml'
import { writeQualification, type QualificationRecord } from '../llama/qualification.js'
import { modelRefusal } from '../llama/errors.js'
import { buildRefusal } from '../llama/buildVersion.js'
import { readOutcome, writeOutcome } from '../daemon/taskFile.js'

const shipped = (name: string) => readFileSync(join(process.cwd(), 'engine', 'llama', 'descriptors', `${name}.yaml`), 'utf8')
const Q38 = { model: 'qwen3.8-27b-nvfp4', gguf: 'Qwen3.8-27B-NVFP4-MTP-VERY-HIGH.gguf' }
const Q4 = 'name: qwen4-35b-a3b-q4km\nfamily: qwen-chatml\n'

/** What a stand-in binary in `<home>/<bin>` answers to --version: the pinned build for bin, bin-brain and bin-b9529. */
function versionLineOf(bin: string): string {
  const n = /^bin-b(\d+)$/.exec(bin)?.[1]
  return !n || n === '9529' ? 'version: 9529 (96fbe0039)' : `version: 1.1.0-dev (build ${n}, commit 59b716523)`
}

const roots: string[] = []
function world(o: { model: string; gguf?: string; descriptor?: string; bins?: string[]; modelsFolder?: string }) {
  const root = mkdtempSync(join(tmpdir(), 'cynco-bootdesc-'))
  roots.push(root)
  const home = join(root, 'home'), models = join(root, o.modelsFolder ?? 'models'), modelDir = join(models, o.model)
  mkdirSync(modelDir, { recursive: true })
  writeFileSync(join(modelDir, o.gguf ?? 'model.gguf'), 'not a real gguf')
  writeFileSync(join(modelDir, 'chat_template.jinja'), '{{ tools }}')
  if (o.descriptor !== undefined) writeFileSync(join(modelDir, 'model.yaml'), o.descriptor)
  for (const bin of o.bins ?? ['bin', 'bin-brain']) {
    mkdirSync(join(home, bin), { recursive: true })
    writeFileSync(join(home, bin, LLAMA_SERVER_BINARY), versionLineOf(bin))
  }
  process.env.CYNCO_HOME = home
  process.env.LOCALCODE_MODELS_DIR = models
  return { home, models, modelDir }
}
const cfg = (over: Record<string, unknown> = {}) => ({
  provider: 'llama-cpp', baseUrl: 'http://localhost:11434', port: 0, batchSize: 2048, gpuLayers: 999, flashAttn: true, contextLength: 131072, ...over,
}) as unknown as LocalCodeConfig
async function boot(config: LocalCodeConfig) {
  const { provider } = await bootstrapProvider(config)
  return { pm: built[built.length - 1], provider, config }
}

const SAVED = ['CYNCO_HOME', 'LOCALCODE_MODELS_DIR', 'LLAMA_ACTIVATIONS_LAYERS', 'LOCALCODE_LLAMA_ADAPTERS'] as const
let saved: Record<string, string | undefined> = {}
let exitListeners: Function[] = []
beforeEach(() => {
  saved = Object.fromEntries(SAVED.map(k => [k, process.env[k]]))
  delete process.env.LLAMA_ACTIVATIONS_LAYERS
  delete process.env.LOCALCODE_LLAMA_ADAPTERS
  built.length = 0
  asked.length = 0
  delete (globalThis as any).__llamaProcessManager
  exitListeners = process.listeners('beforeExit')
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

describe('bootstrap refuses by name, before any llama-server is started', () => {
  it.each([
    ['a malformed model.yaml', { ...Q38, descriptor: 'name: [unclosed' }, {}, /model\.yaml at .*model\.yaml cannot be used: it is not valid YAML/],
    ['a name that is not the folder', { ...Q38, descriptor: shipped('qwen3.6-27b-nvfp4') }, {}, /name is "qwen3\.6-27b-nvfp4" but the folder is "qwen3\.8-27b-nvfp4"/],
    ['an unknown family', { ...Q38, descriptor: 'name: qwen3.8-27b-nvfp4\nfamily: qwen4-exp\n' }, {}, /unknown family "qwen4-exp"/],
    ['a reserved flag in server_args', { ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') + "server_args: ['--ctx-size', '4096']\n" }, {}, /server_args names --ctx-size, which the engine sets itself/],
    ['a reasoning_effort the descriptor does not list', { ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') }, { runtime: { chatTemplateKwargs: { reasoning_effort: 'high' } } }, /reasoning_effort "high" is not one this model takes/],
    ['a context above the native one', { ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') }, { contextLength: 524288 }, /context length 524288 is above this model's native 262144/],
    ['a build that is not installed', { ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4').replace('llama_build: b9529', 'llama_build: b12973') }, {}, /llama\.cpp build b12973 is not installed: .*bin-b12973/],
    ['a model the table does not know, with no descriptor', { model: 'qwen4-35b-a3b-q4km' }, {}, /model 'qwen4-35b-a3b-q4km' needs a model\.yaml/],
  ])('%s', async (_what, w, over, message) => {
    const { home } = world(w)
    const fetched = vi.spyOn(globalThis, 'fetch')
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(bootstrapProvider(cfg({ model: w.model, ...over }))).rejects.toThrow(message)
    expect(said.mock.calls.map(c => String(c[0])).find(l => l.startsWith('[llama-cpp] FATAL: setup failed: '))).toMatch(message)
    expect(built).toEqual([])
    expect(existsSync(join(home, 'slot-cache'))).toBe(false)
    expect(fetched).not.toHaveBeenCalled()
  })
})

describe('a folder with a descriptor, and one without', () => {
  const ownerDefault = { runtime: { specType: 'ngram-mod,draft-mtp', specDraftN: 3, chatTemplateFile: 'chat_template.jinja', chatTemplateKwargs: { reasoning_effort: 'medium', preserve_thinking: true }, reasoningBudget: 4096 } }

  it('Qwen3.8 with the shipped descriptor starts on the same binary with the same arguments as with none', async () => {
    const w = world(Q38)
    const a = await boot(cfg({ model: Q38.model, modelFile: Q38.gguf, ...ownerDefault }))
    writeFileSync(join(w.modelDir, 'model.yaml'), shipped('qwen3.8-27b-nvfp4'))
    const b = await boot(cfg({ model: Q38.model, modelFile: Q38.gguf, ...ownerDefault }))
    expect(a.pm.binaryPath).toBe(join(w.home, 'bin-brain', LLAMA_SERVER_BINARY))
    expect(b.pm.binaryPath).toBe(a.pm.binaryPath)
    expect(buildServerArgs(b.pm)).toEqual(buildServerArgs(a.pm))
    const req = { ctxSize: 131072, modelFileBytes: 19694390752, cost: MEASURED_DEFAULT_COST }
    expect(spawnRequirementFor({ ...req, hostBytes: b.pm.hostBytes })).toEqual(spawnRequirementFor(req))
    expect(a.provider.capabilityOverride?.(Q38.model)).toBeUndefined()
    expect(applyCapabilityOverride(resolveCapabilities(Q38.model), b.provider.capabilityOverride?.(Q38.model))).toEqual(resolveCapabilities(Q38.model))
    const side = (c: LocalCodeConfig) => buildSideQueryBody({ prompt: 'p', maxTokens: 1, model: 'm', offKwargs: c.reasoningOff })
    expect(side(b.config)).toEqual(side(a.config))
  })
  it('without a descriptor the process manager is given neither fact', async () => {
    world(Q38)
    const { pm } = await boot(cfg({ model: Q38.model }))
    expect('extraArgs' in pm).toBe(false)
    expect('hostBytes' in pm).toBe(false)
  })
  it.each([
    ['default.yaml', 'qwen3.8-27b-nvfp4', 131072, 'medium'], ['daemon.yaml', 'qwen3.8-27b-nvfp4', 131072, 'xhigh'],
    ['qwen3.8.yaml', 'qwen3.8-27b-nvfp4', 65536, 'medium'], ['qwen3.6.yaml', 'qwen3.6-27b-nvfp4', 65536, undefined],
    ['a profile that sets no context', 'qwen3.8-27b-nvfp4', undefined, 'medium'],
  ])('the owner\'s %s of 2026-12-03 starts against the shipped descriptor', async (_p, model, contextLength, effort) => {
    world({ model, descriptor: shipped(model) })
    const { pm } = await boot(cfg({ model, contextLength, runtime: effort ? { chatTemplateKwargs: { reasoning_effort: effort, preserve_thinking: true } } : undefined }))
    expect(pm.ctxSize).toBe(contextLength ?? 131072)
  })
  it('a descriptor that names another build is started from bin-<build>, and the brain tap is not switched on for it', async () => {
    const w = world({ ...Q38, bins: ['bin', 'bin-brain', 'bin-b12973'], descriptor: shipped('qwen3.8-27b-nvfp4').replace('llama_build: b9529', 'llama_build: b12973') })
    expect((await boot(cfg({ model: Q38.model }))).pm.binaryPath).toBe(join(w.home, 'bin-b12973', LLAMA_SERVER_BINARY))
    expect(process.env.LLAMA_ACTIVATIONS_LAYERS).toBeUndefined()
  })
  it('the pinned build is taken from bin-brain as today, never from a bin-b9529 folder beside it, and nothing is fetched', async () => {
    const w = world({ ...Q38, bins: ['bin', 'bin-brain', 'bin-b12973', 'bin-b9529'], descriptor: shipped('qwen3.8-27b-nvfp4') })
    const fetched = vi.spyOn(globalThis, 'fetch')
    expect((await boot(cfg({ model: Q38.model }))).pm.binaryPath).toBe(join(w.home, 'bin-brain', LLAMA_SERVER_BINARY))
    expect(fetched).not.toHaveBeenCalled()
  })
  it('LOCALCODE_LLAMA_SERVER outranks the descriptor\'s build', async () => {
    const w = world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4').replace('llama_build: b9529', 'llama_build: b12973') })
    const named = join(w.home, '..', 'elsewhere', LLAMA_SERVER_BINARY)
    mkdirSync(join(w.home, '..', 'elsewhere'), { recursive: true })
    writeFileSync(named, versionLineOf('bin-b12973'))
    expect((await boot(cfg({ model: Q38.model, llamaServer: named }))).pm.binaryPath).toBe(named)
  })
  it('server_args and placement.host_bytes reach the process manager, after the engine\'s own arguments', async () => {
    world({ model: 'qwen4-35b-a3b-q4km', descriptor: Q4 + 'server_args: [--lazy-mode]\nplacement: { host_bytes: 10 }\n' })
    const { pm } = await boot(cfg({ model: 'qwen4-35b-a3b-q4km' }))
    expect(pm.extraArgs).toEqual(['--lazy-mode'])
    expect(pm.hostBytes).toBe(10)
    expect(buildServerArgs(pm).at(-1)).toBe('--lazy-mode')
  })
  it('a model the table does not know starts with a descriptor, and its provider answers native', async () => {
    world({ model: 'qwen4-35b-a3b-q4km', descriptor: Q4 })
    const { provider } = await boot(cfg({ model: 'qwen4-35b-a3b-q4km' }))
    expect(provider.capabilityOverride?.('qwen4-35b-a3b-q4km')).toEqual({ toolUse: 'native', thinking: 'native' })
    expect((await provider.probeCapabilities('qwen4-35b-a3b-q4km')).tier).toBe('advanced')
  })
  it('the profile\'s capabilities are above the descriptor', async () => {
    world({ model: 'qwen4-35b-a3b-q4km', descriptor: Q4 })
    const { provider } = await boot(cfg({ model: 'qwen4-35b-a3b-q4km', capabilities: { toolUse: 'simulated' } }))
    expect(provider.capabilityOverride?.('qwen4-35b-a3b-q4km')).toEqual({ toolUse: 'simulated', thinking: 'native' })
  })
  it('reasoning.off reaches config for the side query; a descriptor without it leaves config alone', async () => {
    world({ model: 'qwen4-35b-a3b-q4km', descriptor: Q4 + 'reasoning:\n  efforts: [xhigh, high, low, off]\n  off: { reasoning_effort: off }\n' })
    expect((await boot(cfg({ model: 'qwen4-35b-a3b-q4km' }))).config.reasoningOff).toEqual({ reasoning_effort: 'off' })
    world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    expect((await boot(cfg({ model: Q38.model }))).config.reasoningOff).toBeUndefined()
  })
  it('LOCALCODE_MODEL_PATH: the descriptor is the one beside that file, whatever the model is called', async () => {
    const w = world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    const { provider } = await boot(cfg({ model: 'anything-at-all', modelPath: join(w.modelDir, Q38.gguf) }))
    expect(provider.capabilityOverride?.('anything-at-all')).toEqual({ toolUse: 'native', thinking: 'native' })
  })
  it('a known name without a descriptor starts as before, with no override', async () => {
    world({ model: 'qwen3.6-35b-a3b-q4km' })
    expect((await boot(cfg({ model: 'qwen3.6-35b-a3b-q4km' }))).provider.capabilityOverride).toBeUndefined()
  })
})

describe('the Ollama path: the profile\'s capabilities are honoured, nothing is read or refused', () => {
  const ollama = (over: Record<string, unknown> = {}) =>
    ({ provider: 'ollama', baseUrl: 'http://localhost:11434', contextLength: 32768, ...over }) as unknown as LocalCodeConfig
  it('with capabilities in the profile the provider answers them, over the table', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no Ollama in a test'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { provider } = await bootstrapProvider(ollama({ model: 'qwen4-35b-a3b-q4km', capabilities: { toolUse: 'native', thinking: 'native' } }))
    expect(provider.capabilityOverride?.('qwen4-35b-a3b-q4km')).toEqual({ toolUse: 'native', thinking: 'native' })
    expect((await provider.probeCapabilities('qwen4-35b-a3b-q4km')).toolUse).toBe('native')
    expect(built).toEqual([])
  })
  it('without capabilities the provider has no override, and an unknown name is not refused', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no Ollama in a test'))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { provider } = await bootstrapProvider(ollama({ model: 'qwen4-35b-a3b-q4km' }))
    expect(provider.capabilityOverride).toBeUndefined()
    expect((await provider.probeCapabilities('qwen4-35b-a3b-q4km')).toolUse).toBe(resolveCapabilities('qwen4-35b-a3b-q4km').toolUse)
  })
})

describe('capabilityPlan: what the loaded model can do, and the one refusal (F276)', () => {
  const base = { modelName: 'qwen4-35b-a3b-q4km', modelDir: 'M/qwen4-35b-a3b-q4km', family: null, profile: undefined, tableKnows: false } as const
  it('family qwen-chatml means native tools and native thinking, whatever the table says', () => {
    for (const tableKnows of [false, true]) {
      expect(capabilityPlan({ ...base, family: 'qwen-chatml', tableKnows })).toEqual({ kind: 'use', override: { toolUse: 'native', thinking: 'native' } })
    }
  })
  it('the profile is above both', () => {
    expect(capabilityPlan({ ...base, family: 'qwen-chatml', profile: { toolUse: 'simulated' } }))
      .toEqual({ kind: 'use', override: { toolUse: 'simulated', thinking: 'native' } })
    expect(capabilityPlan({ ...base, tableKnows: true, profile: { toolUse: 'none' } })).toEqual({ kind: 'use', override: { toolUse: 'none' } })
  })
  it('sight comes with the vision file and nothing else: a profile that claims it without one is not believed', () => {
    expect(capabilityPlan({ ...base, family: 'qwen-chatml', vision: true })).toEqual({ kind: 'use', override: { toolUse: 'native', thinking: 'native', vision: true } })
    expect(capabilityPlan({ ...base, family: 'qwen-chatml', profile: { vision: true } })).toEqual({ kind: 'use', override: { toolUse: 'native', thinking: 'native', vision: false } })
    expect(capabilityPlan({ ...base, tableKnows: true, profile: { vision: true } })).toEqual({ kind: 'use', override: { vision: false } })
  })
  it('a known name with no descriptor and no profile override is left to the table', () => {
    expect(capabilityPlan({ ...base, modelName: 'qwen3.6-35b-a3b-q4km', tableKnows: true })).toEqual({ kind: 'use', override: undefined })
  })
  it('an unknown name with no descriptor is refused by name and told what it needs', () => {
    const p = capabilityPlan(base)
    expect(p.kind === 'refuse' && p.message).toMatch(/^model 'qwen4-35b-a3b-q4km' needs a model\.yaml: there is none in M\/qwen4-35b-a3b-q4km/)
    expect(p.kind === 'refuse' && p.message).toMatch(/would be sent no tools/)
  })
  it('an unknown name whose profile states tool_use is not silent, so it is not refused', () => {
    expect(capabilityPlan({ ...base, profile: { toolUse: 'native' } })).toEqual({ kind: 'use', override: { toolUse: 'native' } })
  })
  it('a profile value that is not one of the three is refused as written', () => {
    const p = capabilityPlan({ ...base, family: 'qwen-chatml', profile: { toolUse: 'nativ' as any } })
    expect(p.kind === 'refuse' && p.message).toMatch(/capabilities\.tool_use is "nativ"; it must be native, simulated or none/)
    const q = capabilityPlan({ ...base, tableKnows: true, profile: { thinking: 'yes' as any } })
    expect(q.kind === 'refuse' && q.message).toMatch(/capabilities\.thinking is "yes"; it must be native, simulated or none/)
  })
})

describe('final fix wave: host_bytes above the file, a look-alike file name, no descriptor at all', () => {
  const said = () => vi.spyOn(console, 'error').mockImplementation(() => {})
  it('a host_bytes larger than the weights file is refused before any server exists', async () => {
    const w = world({ model: 'qwen4-35b-a3b-q4km', descriptor: Q4 + 'placement: { host_bytes: 12000000000 }\n' })
    const fetched = vi.spyOn(globalThis, 'fetch')
    const err = said()
    const message = /model\.yaml at .*model\.yaml cannot be used: placement\.host_bytes is 12000000000, but the weights file .*model\.gguf is 15 bytes: host_bytes is how many bytes of the weights stay in RAM, and cannot be more than the file/
    await expect(bootstrapProvider(cfg({ model: 'qwen4-35b-a3b-q4km' }))).rejects.toThrow(message)
    expect(err.mock.calls.map(c => String(c[0])).find(l => l.startsWith('[llama-cpp] FATAL: setup failed: '))).toMatch(message)
    expect(built).toEqual([])
    expect(existsSync(join(w.home, 'slot-cache'))).toBe(false)
    expect(fetched).not.toHaveBeenCalled()
  })
  it('a model.yml beside the model is refused by name; nothing is built', async () => {
    const w = world({ model: 'qwen4-35b-a3b-q4km' })
    writeFileSync(join(w.modelDir, 'model.yml'), Q4)
    const err = said()
    const message = /model\.yml is there under a name the engine does not read.*must be called model\.yaml/
    await expect(bootstrapProvider(cfg({ model: 'qwen4-35b-a3b-q4km' }))).rejects.toThrow(message)
    expect(err.mock.calls.map(c => String(c[0])).find(l => l.startsWith('[llama-cpp] FATAL: setup failed: '))).toMatch(message)
    expect(built).toEqual([])
  })
  it('no descriptor and no look-alike: one line says so, and the start proceeds as before', async () => {
    const w = world({ model: 'qwen3.6-35b-a3b-q4km' })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { pm } = await boot(cfg({ model: 'qwen3.6-35b-a3b-q4km' }))
    const lines = log.mock.calls.map(c => String(c[0])).filter(l => l.startsWith('[llama-cpp] No model.yaml'))
    expect(lines).toEqual([`[llama-cpp] No model.yaml in ${w.modelDir}: the model is driven by the name table and the profile alone.`])
    expect(built.length).toBe(1)
    expect(pm.modelPath).toContain('model.gguf')
  })
})

describe('the vision file reaches the server, and the model is then one that sees', () => {
  const M = 'qwen4-35b-a3b-q4km'
  const D = Q4 + 'vision: mmproj.gguf\n'
  const run = (over = {}) => boot(cfg({ model: M, modelFile: 'model.gguf', ...over }))
  it('present: an absolute path beside the weights, its size in the placement, and the provider says it sees', async () => {
    const w = world({ model: M, descriptor: D })
    writeFileSync(join(w.modelDir, 'mmproj.gguf'), 'seven b')
    const { pm, provider } = await run()
    expect(pm.visionFile).toBe(join(w.modelDir, 'mmproj.gguf'))
    expect(pm.placement).toMatchObject({ visionBytes: 7 })
    const args = buildServerArgs(pm)
    expect(args[args.indexOf('--mmproj') + 1]).toBe(join(w.modelDir, 'mmproj.gguf'))
    expect(provider.seesPictures!(M)).toBe(true)
    expect((await provider.probeCapabilities(M)).vision).toBe(true)
  })
  it('capabilities.vision false in the profile: the file is not loaded, not even looked for, and the model does not see', async () => {
    world({ model: M, descriptor: D })
    const { pm, provider } = await boot(cfg({ model: M, capabilities: { vision: false } }))
    expect('visionFile' in pm).toBe(false)
    expect(provider.seesPictures!(M)).toBe(false)
  })
  it('no vision in the descriptor: no file, no sight', async () => {
    world({ model: M, descriptor: Q4 })
    const { pm, provider } = await boot(cfg({ model: M }))
    expect('visionFile' in pm).toBe(false)
    expect(provider.seesPictures!(M)).toBe(false)
  })
  it('missing, a folder, or the weights file itself: refused by name before any server exists', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const w = world({ model: M, descriptor: D })
    await expect(bootstrapProvider(cfg({ model: M }))).rejects.toThrow(/vision names mmproj\.gguf, and .*mmproj\.gguf is not there: it sits beside the weights file \(or set capabilities\.vision: false/)
    mkdirSync(join(w.modelDir, 'mmproj.gguf'))
    await expect(bootstrapProvider(cfg({ model: M, modelFile: 'model.gguf' }))).rejects.toThrow(/mmproj\.gguf is not a file/)
    world({ model: M, descriptor: Q4 + 'vision: model.gguf\n' })
    await expect(bootstrapProvider(cfg({ model: M }))).rejects.toThrow(/vision names model\.gguf, which is the weights file itself/)
    expect(built).toEqual([])
  })
})

describe('shards reach the server; one that is not there is refused', () => {
  const D = Q4 + 'shards: [mtp.gguf]\n'
  it('missing: refused by name before any server exists', async () => {
    world({ model: 'qwen4-35b-a3b-q4km', descriptor: D })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(bootstrapProvider(cfg({ model: 'qwen4-35b-a3b-q4km' }))).rejects.toThrow(/shards names mtp\.gguf, and .*mtp\.gguf is not there/)
    expect(built).toEqual([])
  })
  it('present: absolute paths beside the weights file', async () => {
    const w = world({ model: 'qwen4-35b-a3b-q4km', descriptor: D })
    writeFileSync(join(w.modelDir, 'mtp.gguf'), 'x')
    // Two .gguf files in the folder: resolveModel needs model_file to say which one is the weights.
    const { pm } = await boot(cfg({ model: 'qwen4-35b-a3b-q4km', modelFile: 'model.gguf' }))
    expect(pm.shards).toEqual([join(w.modelDir, 'mtp.gguf')])
    expect(buildServerArgs(pm)).toContain(join(w.modelDir, 'mtp.gguf'))
  })
  it('no descriptor: no shards', async () => {
    world(Q38)
    expect('shards' in (await boot(cfg({ model: Q38.model }))).pm).toBe(false)
  })
  // Final fix wave of slice M2, items 14 and 15 (m1, m3).
  it('a shard whose path has a comma in it is refused: llama-server takes shards as one comma-separated list', async () => {
    const w = world({ model: 'qwen4-35b-a3b-q4km', descriptor: D, modelsFolder: 'models,old' })
    writeFileSync(join(w.modelDir, 'mtp.gguf'), 'x')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(bootstrapProvider(cfg({ model: 'qwen4-35b-a3b-q4km', modelFile: 'model.gguf' }))).rejects.toThrow(/shards names mtp\.gguf, whose path .*models,old.*mtp\.gguf has a comma in it: llama-server takes shards as one comma-separated list; move the model folder/)
    expect(built).toEqual([])
  })
  it('a shard that is a folder is refused, and is called a folder, not missing', async () => {
    const w = world({ model: 'qwen4-35b-a3b-q4km', descriptor: D })
    mkdirSync(join(w.modelDir, 'mtp.gguf'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(bootstrapProvider(cfg({ model: 'qwen4-35b-a3b-q4km', modelFile: 'model.gguf' }))).rejects.toThrow(/shards names mtp\.gguf, and .*mtp\.gguf is a folder, not a file: a shard is a file beside the weights file/)
    expect(built).toEqual([])
  })
  it('a shard named like the weights file is refused by name: a shard is another file', async () => {
    world({ model: 'qwen4-35b-a3b-q4km', descriptor: Q4 + 'shards: [model.gguf]\n' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(bootstrapProvider(cfg({ model: 'qwen4-35b-a3b-q4km' }))).rejects.toThrow(/shards names model\.gguf, which is the weights file itself \(.*model\.gguf\): a shard is another file beside it/)
    expect(built).toEqual([])
  })
  it.skipIf(process.platform !== 'win32')('on Windows a shard named like the weights file in other letters is the same file, and refused', async () => {
    world({ model: 'qwen4-35b-a3b-q4km', descriptor: Q4 + 'shards: [MODEL.GGUF]\n' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(bootstrapProvider(cfg({ model: 'qwen4-35b-a3b-q4km' }))).rejects.toThrow(/shards names MODEL\.GGUF, which is the weights file itself/)
    expect(built).toEqual([])
  })
})

describe('the build a descriptor names is verified on the binary that will run', () => {
  const b12973 = () => shipped('qwen3.8-27b-nvfp4').replace('llama_build: b9529', 'llama_build: b12973')
  it('the pinned build too: a bin-brain that answers another number is refused by name', async () => {
    const w = world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    writeFileSync(join(w.home, 'bin-brain', LLAMA_SERVER_BINARY), 'version: 9009 (0000000)')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(bootstrapProvider(cfg({ model: Q38.model }))).rejects.toThrow(/bin-brain.* reports build b9009 .*llama_build: b9529/)
    expect(built).toEqual([])
  })
  it('LOCALCODE_LLAMA_SERVER naming a binary of another build is refused', async () => {
    const w = world({ ...Q38, descriptor: b12973() })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(bootstrapProvider(cfg({ model: Q38.model, llamaServer: join(w.home, 'bin', LLAMA_SERVER_BINARY) }))).rejects.toThrow(/reports build b9529 .*llama_build: b12973/)
    expect(built).toEqual([])
  })
  // Residual pass of slice M2, item 3: only the --version that timed out may pass by itself (a disk or a virus scan slow
  // on a new binary). An interactive engine stops on it as on the others; a one-shot leaves it to the failure streak.
  describe('a --version that did not answer in time is an ordinary failure; every other failed answer stands', () => {
    const stage = (answer: string) => {
      const w = world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
      writeFileSync(join(w.home, 'bin-brain', LLAMA_SERVER_BINARY), answer)
      return w
    }
    async function thrown(): Promise<Error> {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(console, 'log').mockImplementation(() => {})
      try {
        await bootstrapProvider(cfg({ model: Q38.model }))
      } catch (e) {
        return e as Error
      }
      throw new Error('the bootstrap did not refuse')
    }
    it('a --version that timed out: the same buildRefusal sentence, which modelRefusal does not classify', async () => {
      const answer = { ok: false as const, why: 'did not answer within 20000 ms; it was ended', timedOut: true as const }
      const w = stage(JSON.stringify(answer))
      const err = await thrown()
      expect(err.message).toBe(buildRefusal({ binaryPath: join(w.home, 'bin-brain', LLAMA_SERVER_BINARY), wanted: 'b9529', descriptorFile: join(w.modelDir, 'model.yaml'), answer }))
      expect(err.name).toBe('Error')
      expect(modelRefusal(err)).toBeNull()
      expect(built).toEqual([])
    })
    it.each([
      ['a binary that could not be started', JSON.stringify({ ok: false, why: 'could not be started (ENOENT)' })],
      ['an answer longer than 1 MiB', JSON.stringify({ ok: false, why: 'its answer to --version was longer than 1 MiB; it was ended' })],
      ['an answer that is not a build', 'llama-server, a build of some kind'],
      ['another build', 'version: 9009 (0000000)'],
    ])('%s still stands: REFUSED: model:', async (_what, answer) => {
      stage(answer)
      const err = await thrown()
      expect(err.name).toBe('ModelDescriptorError')
      expect(modelRefusal(err)).toBe(`REFUSED: model: ${err.message}`)
      expect(built).toEqual([])
    })
  })
  it('a described model asks its binary once; a folder without a descriptor asks nothing', async () => {
    const w = world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    await boot(cfg({ model: Q38.model }))
    expect(asked).toEqual([join(w.home, 'bin-brain', LLAMA_SERVER_BINARY)])
    asked.length = 0
    world(Q38)
    await boot(cfg({ model: Q38.model }))
    expect(asked).toEqual([])
  })
})

describe('the pre-spawn memory check is given where a described model\'s memory goes', () => {
  it('Qwen3.8 with its descriptor: the process manager is given the placement read from the header', async () => {
    const w = world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    writeFileSync(join(w.modelDir, Q38.gguf), ggufBytes(QWEN38_HEADER))
    const { pm } = await boot(cfg({ model: Q38.model, modelFile: Q38.gguf }))
    expect(pm.placement).toEqual({ shardBytes: 0, attentionBytesPerToken: 65536, attentionFrom: 'header' })
  })
  it('without a descriptor the process manager is given no placement', async () => {
    world(Q38)
    expect('placement' in (await boot(cfg({ model: Q38.model }))).pm).toBe(false)
  })
})

describe('the provider\'s thinking-off kwargs come from the descriptor', () => {
  // One world per case (final fix wave of slice M2, item 18: m7).
  it('a descriptor with reasoning.off: the provider sends the descriptor\'s kwargs', async () => {
    world({ model: 'qwen4-35b-a3b-q4km', descriptor: Q4 + "reasoning:\n  off: { reasoning_effort: 'off' }\n" })
    expect(((await boot(cfg({ model: 'qwen4-35b-a3b-q4km' }))).provider as any).thinkingOffKwargs()).toEqual({ reasoning_effort: 'off' })
  })
  it('the shipped Qwen3.8 descriptor, which has none: enable_thinking: false', async () => {
    world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    expect(((await boot(cfg({ model: Q38.model }))).provider as any).thinkingOffKwargs()).toEqual({ enable_thinking: false })
  })
  it('a folder without a descriptor: enable_thinking: false', async () => {
    world(Q38)
    expect(((await boot(cfg({ model: Q38.model }))).provider as any).thinkingOffKwargs()).toEqual({ enable_thinking: false })
  })
})

/** A record of qwen3.8-27b-nvfp4 on b9529 for the stand-in weights file (`world` writes 15 bytes). */
const REC38 = (over: Partial<QualificationRecord> = {}): QualificationRecord => ({
  schema: 1, model: Q38.model, build: 'b9529', serverVersion: 'version: 9529 (96fbe0039)',
  weightsFile: Q38.gguf, weightsBytes: 15,
  at: '2026-12-04T12:00:00.000Z', commit: '7891d7bf', profile: 'default',
  contexts: [131072], launch: ['--ctx-size', '131072'], template: { raises: [] },
  toolcalls: { requests: 20, pass: 20, drop: 0, other: 0, error: 0 },
  agentic: { turns: 12, sessions: 2, misses: 0, ttftSlopeMsPer1k: 40, decodeTps: 36 },
  speed: [{ promptTokens: 2000, tokPerSec: 36 }],
  memory: [], attentionBytesPerToken: null,
  checkpoint: { baseMib: 149.6, kibPerToken: 4.02, headerBaseMib: 149.6, headerKibPerToken: 4.02 },
  sideQuery: { chars: 300 }, draft: null,
  ...over,
})

describe('a described model and its qualification record', () => {
  const mission = async (fn: () => Promise<void>) => {
    process.env.LOCALCODE_MISSION_MARKER = 'M2_TEST'
    try { await fn() } finally { delete process.env.LOCALCODE_MISSION_MARKER }
  }
  it('a contained run on a described model with no record is refused by name, with the command', async () => {
    world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await mission(async () => {
      await expect(bootstrapProvider(cfg({ model: Q38.model, modelFile: Q38.gguf }))).rejects.toThrow(/model 'qwen3\.8-27b-nvfp4' has no qualification record for llama\.cpp build b9529 on this PC .*bun --no-install scripts\/cynco-qualify\.mjs default/)
    })
    expect(built).toEqual([])
  })
  // Final fix wave of slice M2, item 20 (m15): a daemon one-shot is contained by its argv alone, and its refusal leaves nothing behind.
  it('a daemon one-shot (--run-task in argv) on a described model with no record is refused, and makes no slot-cache folder', async () => {
    const w = world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const argv = process.argv
    process.argv = [...argv, '--run-task', join(w.home, 'task.json')]
    try {
      await expect(bootstrapProvider(cfg({ model: Q38.model, modelFile: Q38.gguf }))).rejects.toThrow(/model 'qwen3\.8-27b-nvfp4' has no qualification record .*bun --no-install scripts\/cynco-qualify\.mjs default/)
    } finally {
      process.argv = argv
    }
    expect(built).toEqual([])
    expect(existsSync(join(w.home, 'slot-cache'))).toBe(false)
  })
  it('with its record the same run starts', async () => {
    const w = world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    writeQualification(w.home, REC38())
    await mission(async () => { await boot(cfg({ model: Q38.model, modelFile: Q38.gguf })) })
    expect(built).toHaveLength(1)
    expect('loadNotice' in built[0]).toBe(false)
  })
  it('a record for another weights file is no record', async () => {
    const w = world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    writeQualification(w.home, REC38({ weightsBytes: 19694390752 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await mission(async () => { await expect(bootstrapProvider(cfg({ model: Q38.model, modelFile: Q38.gguf }))).rejects.toThrow(/this file is 15 bytes/) })
  })
  it('an interactive engine starts, says so once in the log, and hands the notice to the process manager', async () => {
    world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { pm } = await boot(cfg({ model: Q38.model, modelFile: Q38.gguf }))
    expect(pm.loadNotice).toMatch(/has not been measured on this PC on llama\.cpp build b9529/)
    expect(log.mock.calls.filter(c => /has not been measured on this PC/.test(String(c[0])))).toHaveLength(1)
  })
  it('a model without a descriptor is untouched by the rule, contained or not', async () => {
    world(Q38)
    await mission(async () => { await boot(cfg({ model: Q38.model })) })
    expect(built).toHaveLength(1)
    expect('loadNotice' in built[0]).toBe(false)
  })
  it('the record\'s measured attention memory replaces the header\'s estimate', async () => {
    const w = world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    const header = ggufBytes(QWEN38_HEADER)
    writeFileSync(join(w.modelDir, Q38.gguf), header)
    writeQualification(w.home, REC38({ weightsBytes: header.length, attentionBytesPerToken: 60000 }))
    expect((await boot(cfg({ model: Q38.model, modelFile: Q38.gguf }))).pm.placement).toEqual({ shardBytes: 0, attentionBytesPerToken: 60000, attentionFrom: 'record' })
  })
})

describe('the measured attention figure is used only for a launch of the shape it was measured on (final fix wave, I5)', () => {
  const PLAIN = { cacheTypeK: 'f16', cacheTypeV: 'f16', specType: 'none', shards: [] as string[] }
  const memRow = (ctx: number, shape?: typeof PLAIN) => ({ ctx, cardFreeBeforeMib: 30000, cardFreeAfterMib: 6000, onCardMib: 24000, sharedMib: 0, ramPrivateMib: 1, ramWorkingSetMib: 1, ...(shape ? { shape } : {}) })
  async function bootWith(rec: Partial<QualificationRecord>, over: Record<string, unknown> = {}) {
    const w = world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    const header = ggufBytes(QWEN38_HEADER)
    writeFileSync(join(w.modelDir, Q38.gguf), header)
    writeQualification(w.home, REC38({ weightsBytes: header.length, attentionBytesPerToken: 60000, ...rec }))
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { pm } = await boot(cfg({ model: Q38.model, modelFile: Q38.gguf, ...over }))
    return { placement: pm.placement, lines: log.mock.calls.map(c => String(c[0])).filter(l => l.includes('measured attention memory is not used')) }
  }
  it('rows of the launch today\'s profile makes: the record\'s figure', async () => {
    const r = await bootWith({ memory: [memRow(65536, PLAIN), memRow(131072, PLAIN)] })
    expect(r.placement).toEqual({ shardBytes: 0, attentionBytesPerToken: 60000, attentionFrom: 'record' })
    expect(r.lines).toEqual([])
  })
  it('rows measured with guess-ahead, and a profile without it: the header\'s estimate, and one line that says why', async () => {
    const r = await bootWith({ memory: [memRow(65536, { ...PLAIN, specType: 'draft-mtp' }), memRow(131072, { ...PLAIN, specType: 'draft-mtp' })] })
    expect(r.placement).toEqual({ shardBytes: 0, attentionBytesPerToken: 65536, attentionFrom: 'header' })
    expect(r.lines).toEqual(["[llama-cpp] the qualification record's measured attention memory is not used for this launch: it was measured on a launch of cache f16/f16, spec type draft-mtp, shards none, and this launch is of cache f16/f16, spec type none, shards none"])
  })
  it('a profile whose cache types differ from the rows\': the header\'s estimate', async () => {
    const r = await bootWith({ memory: [memRow(65536, PLAIN), memRow(131072, PLAIN)] }, { runtime: { cacheTypeK: 'q8_0', cacheTypeV: 'q8_0' } })
    expect(r.placement.attentionFrom).toBe('header')
    expect(r.lines[0]).toMatch(/this launch is of cache q8_0\/q8_0/)
  })
  it('a record written before rows kept their shape: read as a record, with no measured figure', async () => {
    process.env.LOCALCODE_MISSION_MARKER = 'M2_TEST'
    try {
      const r = await bootWith({ memory: [memRow(65536), memRow(131072)] })
      expect(r.placement.attentionFrom).toBe('header')
      expect(r.lines).toEqual(["[llama-cpp] the qualification record's measured attention memory is not used for this launch: its memory rows were written before a row kept the shape of its launch"])
      // The record still admits the contained run: it is a record, only its figure is not used.
      expect(built).toHaveLength(1)
    } finally { delete process.env.LOCALCODE_MISSION_MARKER }
  })
})

describe('a refusal that stands is what a daemon one-shot says in its outcome (final fix wave, I2)', () => {
  /** What the bootstrap threw; a bootstrap that did not refuse fails the case. */
  async function refusal(w: Parameters<typeof world>[0], over: Record<string, unknown> = {}, contained = false): Promise<unknown> {
    world(w)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    if (contained) process.env.LOCALCODE_MISSION_MARKER = 'M2_TEST'
    try {
      await bootstrapProvider(cfg({ model: w.model, ...over }))
    } catch (e) {
      return e
    } finally {
      delete process.env.LOCALCODE_MISSION_MARKER
    }
    throw new Error('the bootstrap did not refuse')
  }
  it('the record rule: REFUSED: model: with the command, written to the outcome file and read back with its layer', async () => {
    const line = modelRefusal(await refusal({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') }, { modelFile: Q38.gguf }, true))
    expect(line).toMatch(/^REFUSED: model: model 'qwen3\.8-27b-nvfp4' has no qualification record for llama\.cpp build b9529 on this PC .*Measure it at a terminal: bun --no-install scripts\/cynco-qualify\.mjs default$/)
    const dir = mkdtempSync(join(tmpdir(), 'cynco-outcome-'))
    roots.push(dir)
    const outcomePath = join(dir, 'outcome.json')
    writeOutcome(outcomePath, { ok: false, summary: '', recommendations: [], error: line as string })
    const back = readOutcome(outcomePath)
    expect(back).toEqual({ ok: false, summary: '', recommendations: [], error: line })
    // The daemon's own reading of a refused run (missionRunner.ts): the layer is `model`.
    expect(/^REFUSED: ([a-z ]+):/.exec(back.error as string)?.[1]).toBe('model')
  })
  it.each([
    ['a descriptor that is not valid YAML', { ...Q38, descriptor: 'name: [unclosed' }, {}],
    ['a build that is not installed', { ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4').replace('llama_build: b9529', 'llama_build: b12973') }, {}],
    ['a host_bytes above the weights file', { model: 'qwen4-35b-a3b-q4km', descriptor: Q4 + 'placement: { host_bytes: 12000000000 }\n' }, {}],
    ['a shard that is not there', { model: 'qwen4-35b-a3b-q4km', descriptor: Q4 + 'shards: [mtp.gguf]\n' }, {}],
    ['a context above the native one', { ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') }, { contextLength: 524288 }],
    ['a model the capability table does not know, with no descriptor', { model: 'qwen4-35b-a3b-q4km' }, {}],
  ])('%s is a refusal the outcome says, in the bootstrap\'s own words', async (_what, w, over) => {
    const err = await refusal(w, over)
    expect(modelRefusal(err)).toBe(`REFUSED: model: ${(err as Error).message}`)
  })
})

// The residual pass of slice M2, item 2: the other start failures that stand until the owner acts (a binary, a model
// file, a template), each in the bootstrap's own words, unchanged.
describe('every start failure that stands until the owner acts is REFUSED: model: (residual pass, item 2)', () => {
  /** What the bootstrap threw for the world already made; a bootstrap that did not refuse fails the case. */
  async function thrown(config: LocalCodeConfig, contained = false): Promise<Error> {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    if (contained) process.env.LOCALCODE_MISSION_MARKER = 'M2_TEST'
    try {
      await bootstrapProvider(config)
    } catch (e) {
      return e as Error
    } finally {
      delete process.env.LOCALCODE_MISSION_MARKER
    }
    throw new Error('the bootstrap did not refuse')
  }
  const standing = (err: Error) => expect(modelRefusal(err)).toBe(`REFUSED: model: ${err.message}`)

  it('a contained run with no llama-server binary (it does not download)', async () => {
    world({ ...Q38, bins: [] })
    const err = await thrown(cfg({ model: Q38.model }), true)
    expect(err.message).toMatch(/^F161: no llama-server under .*bin or .*bin-brain; an unattended engine does not download — stage the binary or set LOCALCODE_LLAMA_SERVER$/)
    standing(err)
  })
  it('no GGUF for the model (ModelNotFoundError)', async () => {
    world(Q38)
    const err = await thrown(cfg({ model: Q38.model, modelFile: 'missing.gguf' }))
    expect(err.name).toBe('ModelNotFoundError')
    expect(err.message).toMatch(/^No GGUF found for 'qwen3\.8-27b-nvfp4' at .*missing\.gguf\. /)
    standing(err)
  })
  it('a LOCALCODE_MODEL_PATH that names no file', async () => {
    const w = world(Q38)
    const err = await thrown(cfg({ model: Q38.model, modelPath: join(w.models, 'nowhere', 'm.gguf') }))
    expect(err.message).toBe(`LOCALCODE_MODEL_PATH does not exist: ${join(w.models, 'nowhere', 'm.gguf')}`)
    standing(err)
  })
  it('several .gguf files in the model\'s folder and no model_file', async () => {
    const w = world(Q38)
    writeFileSync(join(w.modelDir, 'other.gguf'), 'not a real gguf')
    const err = await thrown(cfg({ model: Q38.model }))
    expect(err.message).toMatch(/^Multiple \.gguf files in .*: .*\. Set model_file in your profile to choose one\.$/)
    standing(err)
  })
  it('a chat_template_file that is not there', async () => {
    const w = world(Q38)
    const err = await thrown(cfg({ model: Q38.model, runtime: { chatTemplateFile: 'missing.jinja' } }))
    expect(err.message).toBe(`chat_template_file 'missing.jinja' was looked for at ${join(w.modelDir, 'missing.jinja')} and is not there. An absolute path is used as written (a leading ~ is not expanded); anything else names a file beside the model, in ${w.modelDir}.`)
    standing(err)
  })
})

describe('per-request adapters at the launch (docs/decisions/2026-12-20-per-request-lora.md)', () => {
  const Q38_DEFAULT = { runtime: { chatTemplateFile: 'chat_template.jinja', chatTemplateKwargs: { reasoning_effort: 'medium' } } }
  /** Qwen3.8's folder with a weights file that has a header and two tensors, and one adapter for it. */
  function adapterWorld() {
    const w = world({ ...Q38, descriptor: shipped('qwen3.8-27b-nvfp4') })
    const base = ggufTableBytes(QWEN38_HEADER, [['blk.0.attn_q.weight', [64, 128]], ['blk.0.attn_v.weight', [64, 32]]])
    writeFileSync(join(w.modelDir, Q38.gguf), base)
    mkdirSync(join(w.modelDir, 'adapters'))
    const lora = ggufTableBytes(loraHeader('qwen35'), [['blk.0.attn_q.weight.lora_a', [64, 8]], ['blk.0.attn_q.weight.lora_b', [8, 128]]])
    writeFileSync(join(w.modelDir, 'adapters', 'borin-v1.gguf'), lora)
    const registry = stringify({
      version: 1, base: { id: 'qwen3.8-27b-nvfp4@test', revision: 'test', weights_file: Q38.gguf, weights_bytes: base.length },
      adapters: [{ key: 'borin.v1', file: 'adapters/borin-v1.gguf', sha256: createHash('sha256').update(lora).digest('hex'), scale: 0.8 }],
    })
    return { ...w, registry, loraBytes: lora.length }
  }
  const quiet = () => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}) }

  it('switch off: a registry beside the model changes nothing in what the process manager is given', async () => {
    quiet()
    const w = adapterWorld()
    const before = await boot(cfg({ model: Q38.model, modelFile: Q38.gguf, ...Q38_DEFAULT }))
    writeFileSync(join(w.modelDir, 'adapters.yaml'), w.registry)
    const after = await boot(cfg({ model: Q38.model, modelFile: Q38.gguf, ...Q38_DEFAULT }))
    expect('adapterPlan' in after.pm).toBe(false)
    expect(after.pm.placement).toEqual(before.pm.placement)
    expect(buildServerArgs(after.pm)).toEqual(buildServerArgs(before.pm))
    expect(buildServerArgs(after.pm).some((a: string) => a.startsWith('--lora'))).toBe(false)
  })

  it('switch on: the registry is planned, its files are counted on the card, and they are what the launch loads', async () => {
    quiet()
    const w = adapterWorld()
    writeFileSync(join(w.modelDir, 'adapters.yaml'), w.registry)
    process.env.LOCALCODE_LLAMA_ADAPTERS = 'on'
    const { pm } = await boot(cfg({ model: Q38.model, modelFile: Q38.gguf, ...Q38_DEFAULT }))
    expect(pm.adapterPlan.state).toBe('planned')
    expect(pm.adapterPlan.registry.entries.map((e: { key: string }) => e.key)).toEqual(['borin.v1'])
    expect(pm.placement.adapterBytes).toBe(w.loraBytes)
    // The files are on the card beside the weights: the floor rises by their size, and the refusal's detail names them.
    const req = { ctxSize: 131072, modelFileBytes: 19694390752, cost: MEASURED_DEFAULT_COST }
    const withThem = spawnRequirementFor({ ...req, placement: pm.placement })
    const without = spawnRequirementFor({ ...req, placement: { ...pm.placement, adapterBytes: undefined } })
    expect(withThem.vramFreeMibNeeded - without.vramFreeMibNeeded).toBeCloseTo(w.loraBytes / 1024 / 1024, 6)
    expect(withThem.vramDetail).toContain(' + adapters 0 MiB')
    const args = buildServerArgs({ ...pm, loraAdapters: plannedAdapterPaths(pm.adapterPlan) })
    expect(args.slice(args.indexOf('--lora'), args.indexOf('--lora') + 3)).toEqual(['--lora', join(w.modelDir, 'adapters', 'borin-v1.gguf'), '--lora-init-without-apply'])
  })

  it('switch on, a registry that cannot be used: said, and the model is started all the same, with no adapter', async () => {
    quiet()
    const w = adapterWorld()
    writeFileSync(join(w.modelDir, 'adapters.yaml'), w.registry.replace('weights_bytes:', 'old_bytes: 1\n  weights_bytes:'))
    process.env.LOCALCODE_LLAMA_ADAPTERS = 'on'
    const { pm } = await boot(cfg({ model: Q38.model, modelFile: Q38.gguf, ...Q38_DEFAULT }))
    expect(pm.adapterPlan.state).toBe('invalid')
    expect(pm.adapterPlan.why).toMatch(/unknown key "old_bytes"/)
    expect(plannedAdapterPaths(pm.adapterPlan)).toBeUndefined()
    expect(pm.placement.adapterBytes).toBeUndefined()
  })
})
