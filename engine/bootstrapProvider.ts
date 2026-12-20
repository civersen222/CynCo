/**
 * Shared model-provider bootstrap.
 *
 * This is the single source of truth for how the engine selects a provider:
 * the llama-cpp/llama-server path when `config.provider === 'llama-cpp'` (the
 * default), or the Ollama path otherwise. llama-cpp setup failure is FATAL —
 * it throws instead of silently falling back to Ollama, because a degraded
 * fallback runs with the wrong model/context and produces broken sessions
 * (timeouts with no visible cause). It mutates `config.contextLength` to the
 * resolved budget and returns the provider plus that budget.
 *
 * Both `engine/main.ts` and `benchmark/true/run.ts` call this so the benchmark
 * drives the identical backend the user runs in production.
 */
import { capabilityOverrideRefusal, type Provider, type CapabilityOverride } from './provider.js'
import { applyProfileConfig, loadConfig, modelPinnedByEnv, type LocalCodeConfig, type RuntimeConfig } from './config.js'
import type { ModelSwitchOutcome, ServingModel } from './llama/modelSwitch.js'
import type { ModelLoadOutcome } from './llama/appLoad.js'
import type { ModelRow } from './llama/modelList.js'
import { resolveCapabilities, isKnownModel } from './ollama/probe.js'
import { OpenAICompatProvider } from './providers/openaiCompat.js'
import { FAMILY_CAPABILITIES, MODEL_DESCRIPTOR_FILE, checkProfileAgainstDescriptor, loadModelDescriptor, modelFolderFor, visionFileFor, type ModelFamily } from './llama/modelDescriptor.js'
import { cyncoHome, requireModelsDir } from './paths.js'
import { isContainedRun, isUnattendedMission, uncertaintyTraceEnabled } from './missionEnv.js'
import { mkdirSync, statSync } from 'fs'
import { basename, dirname, join } from 'path'

/** Where llama-server may write slot KV snapshots for this model; created on first use. */
function slotCacheDirFor(modelPath: string): string {
  const dir = join(cyncoHome(), 'slot-cache', basename(modelPath))
  mkdirSync(dir, { recursive: true })
  return dir
}

// The unattended-mission predicate lives in ./missionEnv.ts (shared with S5
// rule authority); re-exported so existing importers keep working.
export { isUnattendedMission }

/**
 * F161 residual: what to do about the llama-server binary once `resolveBinary`
 * has looked. A resolved path is used. With none, an interactive engine
 * downloads it (as it always has); an unattended mission REFUSES with a named
 * error instead — nobody is there to approve a download (downloads are the
 * operator's call, pre-staged for unattended runs), and the Phase 4 live proof's
 * second launch reached GitHub and then sat out the dispatch's ten-minute wait.
 * Refuse, don't crash (F140). Pure: no disk, no network.
 */
export function binaryAction(opts: {
  binaryPath: string | null
  unattended: boolean
  binDir: string
  brainBinDir: string
}): { kind: 'use'; path: string } | { kind: 'download' } | { kind: 'refuse'; message: string } {
  if (opts.binaryPath) return { kind: 'use', path: opts.binaryPath }
  if (!opts.unattended) return { kind: 'download' }
  return {
    kind: 'refuse',
    message: `F161: no llama-server under ${opts.binDir} or ${opts.brainBinDir}; an unattended engine does not download — stage the binary or set LOCALCODE_LLAMA_SERVER`,
  }
}

/**
 * What the loaded model can do, over the name table: the profile's `capabilities` above the
 * descriptor's family, the family above the table. A name the table does not know, with no
 * descriptor and no `capabilities.tool_use` in the profile, would be sent no tools without a word,
 * so it is refused by name (F276). A profile value outside the three is refused as written. Pure.
 */
export function capabilityPlan(opts: {
  modelName: string
  modelDir: string
  family: ModelFamily | null
  profile: CapabilityOverride | undefined
  tableKnows: boolean
  /** The server is started with the model's vision file. Nothing else makes it see, so a profile cannot claim it. */
  vision?: boolean
}): { kind: 'use'; override: CapabilityOverride | undefined } | { kind: 'refuse'; message: string } {
  const { profile } = opts
  const bad = capabilityOverrideRefusal(profile)
  if (bad) return { kind: 'refuse', message: bad }
  // Sight comes with the vision file and with nothing else: a profile's `vision: true` without one is not believed.
  const sight = opts.vision ? { vision: true } : profile?.vision !== undefined ? { vision: false } : {}
  if (opts.family) return { kind: 'use', override: { ...FAMILY_CAPABILITIES[opts.family], ...profile, ...sight } }
  if (opts.tableKnows || profile?.toolUse !== undefined) {
    return { kind: 'use', override: profile && Object.keys(profile).length > 0 ? { ...profile, ...sight } : undefined }
  }
  return {
    kind: 'refuse',
    message: `model '${opts.modelName}' needs a model.yaml: there is none in ${opts.modelDir} and the capability table does not know the name, so the model would be sent no tools (F276). Copy one from engine/llama/descriptors/ or write one (README, "Adding a model"), or set capabilities.tool_use in the profile.`,
  }
}

/**
 * The eight llama-server launch knobs that both a profile's `runtime:` block and a
 * `LOCALCODE_*` variable can name, resolved environment first, like every other setting.
 *
 * Until 2026-11-17 the profile won for these eight and only these: an exported variable was
 * silently ignored whenever the profile named the key, the reverse of the documented order
 * (F233 f; the owner's decision). The first three already have their variable's value, or the
 * built-in default, in `config`, so the variable is asked for by name to tell the two apart.
 * The other five are left unset when their variable is set, because `buildServerArgs` reads
 * it itself for a field nobody filled. Pure.
 */
export function launchKnobs(
  rt: RuntimeConfig | undefined,
  config: Pick<LocalCodeConfig, 'batchSize' | 'gpuLayers' | 'flashAttn'>,
  env: Record<string, string | undefined> = process.env,
) {
  const set = (name: string) => (env[name] ?? '') !== ''
  return {
    batchSize: set('LOCALCODE_BATCH_SIZE') ? config.batchSize : (rt?.batchSize ?? config.batchSize),
    gpuLayers: set('LOCALCODE_GPU_LAYERS') ? config.gpuLayers : (rt?.gpuLayers ?? config.gpuLayers),
    flashAttn: set('LOCALCODE_FLASH_ATTN') ? config.flashAttn : (rt?.flashAttn ?? config.flashAttn),
    cacheRam: set('LOCALCODE_CACHE_RAM') ? undefined : rt?.cacheRam,
    reasoningBudget: set('LOCALCODE_REASONING_BUDGET') ? undefined : rt?.reasoningBudget,
    ctxCheckpoints: set('LOCALCODE_CTX_CHECKPOINTS') ? undefined : rt?.ctxCheckpoints,
    checkpointMinStep: set('LOCALCODE_CHECKPOINT_MIN_STEP') ? undefined : rt?.checkpointMinStep,
    ubatchSize: set('LOCALCODE_UBATCH_SIZE') ? undefined : rt?.ubatchSize,
  }
}

/**
 * The `openai-compat` path (decision D1 of the leaderboard plan, 2026-12-06): a server CynCo does not run,
 * so nothing is started, downloaded or measured here. Refused by name, before any request: no model name;
 * no context window from the profile, `LOCALCODE_CONTEXT_LENGTH` or the server's own `/models` entry
 * (`max_model_len`), since a guessed window is a compaction that fires too late or never; a model the
 * capability table does not know with no `capabilities.tool_use` in the profile (it would be sent no tools).
 * A server that does not answer `GET /models` is not refused (a metering proxy may serve only completions):
 * it is said once, and the first model call says whether the server is there.
 */
export async function bootstrapRemote(
  config: LocalCodeConfig,
  make: (baseUrl: string, apiKey: string | undefined) => OpenAICompatProvider = (baseUrl, apiKey) => new OpenAICompatProvider({ baseUrl, ...(apiKey ? { apiKey } : {}) }),
): Promise<{ provider: Provider; contextLength: number }> {
  const model = config.model
  if (!model) throw new Error('[openai-compat] no model named: set LOCALCODE_MODEL, or `model:` in the profile, to the name the server serves')
  const bad = capabilityOverrideRefusal(config.capabilities)
  if (bad) throw new Error(`[openai-compat] ${bad}`)
  if (!isKnownModel(model) && config.capabilities?.toolUse === undefined) {
    throw new Error(`[openai-compat] model '${model}' is not in the capability table and the profile sets no capabilities.tool_use, so it would be sent no tools (F276): set capabilities.tool_use and capabilities.thinking in the profile`)
  }
  const provider = make(config.baseUrl, config.apiKey)
  const answers = await provider.healthCheck()
  if (!answers) console.log(`[openai-compat] ${config.baseUrl} does not answer GET /models; going on: the first model call says whether the server is there`)
  if (await provider.readTemplateCaps()) console.log('[openai-compat] the server says its chat template preserves reasoning: the reasoning of the last two owner turns is sent back with the messages (F323)')
  const explicit = config.contextLength
  const served = explicit ? null : answers ? await provider.servedContextLength(model) : null
  const contextLength = explicit ?? served
  if (!contextLength) {
    const why = answers ? 'its /models entry gives no max_model_len' : 'its /models did not answer'
    throw new Error(`[openai-compat] no context window for '${model}': ${why}; set LOCALCODE_CONTEXT_LENGTH, or \`context_length:\` in the profile, to the window the server serves`)
  }
  console.log(`[openai-compat] ${model} at ${config.baseUrl}${config.apiKey ? ' (with a key)' : ''}, context ${contextLength} tokens (${explicit ? 'configured' : 'its max_model_len'})`)
  const caps = config.capabilities
  if (caps) provider.capabilityOverride = () => caps
  config.contextLength = contextLength
  return { provider, contextLength }
}

/**
 * A llama-server launch worked out from a configuration: the process manager's whole config and what the provider
 * and the loop are told about the model. Made by `planLlamaLaunch`, which starts nothing.
 */
export type LlamaLaunch = {
  managerConfig: import('./llama/processManager.js').ProcessManagerConfig
  /** The context the server is started with: the number the loop's compaction trigger is a fraction of. */
  contextLength: number
  /** What the descriptor or the profile says the model can do, over the name table. */
  capabilityOverride: CapabilityOverride | undefined
  /** The model's own thinking-off kwargs (its descriptor's `reasoning.off`), when it names any. */
  reasoningOff: Record<string, string | number | boolean> | undefined
  /** A described model with no qualification record: what a chat is told once. Also in `managerConfig.loadNotice`. */
  loadNotice: string | undefined
  modelsDir: string
  adaptersDir: string
}

/**
 * Everything a llama-server launch is made of, with every check that can refuse it, and nothing started: the
 * model's descriptor, the binary of its build and that binary's own answer to `--version`, the model file, its
 * shards and where its memory goes, the chat template, the profile held against the descriptor, what the model can
 * do, and the qualification record's verdict. Each refusal is thrown by name (engine/llama/CLAUDE.md lists them).
 *
 * One function for the engine's start and for a model switch on a running engine (F292, engine/llama/modelSwitch.ts),
 * so that a switch refuses exactly what a start refuses, in the same words. `download: false` is the switch's: with
 * no binary it refuses instead of fetching one. `profile` is the name a qualification notice tells the owner to
 * measure (default: the profile this engine was started on).
 */
export async function planLlamaLaunch(
  config: LocalCodeConfig,
  opts: { download?: boolean; profile?: string } = {},
): Promise<LlamaLaunch> {
  const path = require('path')

  const cyncoDir = cyncoHome()
  const binDir = path.join(cyncoDir, 'bin')
  const modelsDir = requireModelsDir(cyncoDir)
  const adaptersDir = path.join(cyncoDir, 'adapters')

  // 0. The model's own facts (model.yaml beside its GGUF), read before anything is started;
  // a descriptor that is there and unusable is refused by name. None: everything below as before.
  const modelDir = modelFolderFor(config.model ?? 'unknown', modelsDir, config.modelPath)
  const descriptor = loadModelDescriptor(modelDir)
  if (descriptor) console.log(`[llama-cpp] Descriptor: ${descriptor.file} (family ${descriptor.family}, build ${descriptor.llamaBuild ?? 'pinned'})`)
  else console.log(`[llama-cpp] No ${MODEL_DESCRIPTOR_FILE} in ${modelDir}: the model is driven by the name table and the profile alone.`)

  // 1. Resolve llama-server binary. bin-brain (the locally patched build:
  // activation tap + toolcall logprobs) outranks the stock download — the
  // J-Space readout is dead without it, and it sat unselected for five
  // weeks while every launch silently served the unpatched binary.
  // A descriptor naming another build than the pinned one is started from
  // bin-<build> only and never downloaded; LOCALCODE_LLAMA_SERVER outranks it.
  const bm = await import('./llama/binaryManager.js')
  const { resolveBinary, downloadBinary } = bm
  const buildBinary = descriptor && !config.llamaServer ? bm.resolveBuildBinary(cyncoDir, descriptor.llamaBuild) : null
  // Null while the pinned build is still to be downloaded: that comes last, below, once nothing refuses the start.
  let binaryPath: string | null = null
  if (buildBinary) {
    binaryPath = buildBinary
  } else {
    const brainBinDir = path.join(cyncoDir, 'bin-brain')
    const action = binaryAction({
      binaryPath: resolveBinary(config.llamaServer, binDir, brainBinDir),
      unattended: isUnattendedMission(),
      binDir,
      brainBinDir,
    })
    // A refusal throws into the start's FATAL catch (or a switch's answer), which names it; it stands until a binary is staged.
    if (action.kind === 'refuse') throw new (await import('./llama/errors.js')).ModelRefusalError(action.message)
    if (action.kind === 'use') {
      binaryPath = action.path
    } else if (opts.download === false) {
      // A switch on a running engine never fetches: the engine it runs in already has its binary.
      throw new (await import('./llama/errors.js')).ModelRefusalError(`no llama-server under ${binDir} or ${brainBinDir}; a model switch does not download one: stage the binary, or set LOCALCODE_LLAMA_SERVER`)
    }
    // Otherwise an interactive engine downloads the pinned build (two archives, about 660 MB), and it does so last,
    // below: until 2026-12-08 it fetched here, before the model, its template and the descriptor's rules had been
    // looked at, so a start that was going to be refused anyway downloaded first.
  }
  /** What is asked of the binary that will run, once it is known: its build, and whether it is the brain build. */
  const withBinary = async (binary: string): Promise<void> => {
    console.log(`[llama-cpp] Binary: ${binary}`)
    // A descriptor's llama_build is asked of the binary that will run (whichever chose it:
    // bin-<build>, bin-brain, bin or LOCALCODE_LLAMA_SERVER), never assumed from its folder.
    if (descriptor?.llamaBuild) {
      const bv = await import('./llama/buildVersion.js')
      const { ModelDescriptorError } = await import('./llama/errors.js')
      const answer = await bv.readServerVersion(binary)
      const refusal = bv.buildRefusal({ binaryPath: binary, wanted: descriptor.llamaBuild, descriptorFile: descriptor.file, answer })
      // A --version that timed out may answer next time: a plain error, which a one-shot leaves to its failure streak.
      if (refusal) throw answer.ok === false && answer.timedOut ? new Error(refusal) : new ModelDescriptorError(descriptor.file, refusal)
      console.log(`[llama-cpp] Build ${descriptor.llamaBuild} verified: ${bv.serverVersionLine(answer)}`)
    }
    // By directory NAME, not by `startsWith(brainBinDir)`: an explicit
    // LOCALCODE_LLAMA_SERVER (F161 — a campaign under a temp home naming the
    // real home's brain build) is the same patched binary and gets the tap.
    const isBrainBuild = binary.replace(/\\/g, '/').includes('/bin-brain/')
    if (isBrainBuild && !process.env.LLAMA_ACTIVATIONS_LAYERS) {
      // The tap layers ship with the brain build's default readout config
      // (jlens artifacts are exported for exactly these five layers). The
      // patched server without this env serves /props but no activations —
      // the "tap not configured" tier the dashboard warns about.
      process.env.LLAMA_ACTIVATIONS_LAYERS = '24,32,40,48,56'
      console.log('[llama-cpp] brain build selected — LLAMA_ACTIVATIONS_LAYERS defaulted to 24,32,40,48,56')
    }
  }
  if (binaryPath !== null) await withBinary(binaryPath)

  // 2. Resolve GGUF model
  const { resolveModel, resolveChatTemplateFile } = await import('./llama/modelResolver.js')
  const modelPath = resolveModel(config.model ?? 'unknown', modelsDir, config.modelPath, config.modelFile)
  console.log(`[llama-cpp] Model: ${modelPath}`)
  let shardPaths: string[] | undefined
  let visionFile: string | undefined
  let placement: import('./llama/hostResources.js').Placement | undefined
  // What this model measured on this PC (scripts/cynco-qualify.mjs), for this file on this build.
  let qualified: { build: string; found: ReturnType<typeof import('./llama/qualification.js').qualificationFor> } | undefined
  // The spec type this launch runs with: it is part of the launch's shape, which the record's measured figure is held to.
  const specType = process.env.LOCALCODE_SPEC_TYPE || config.runtime?.specType || undefined
  if (descriptor) {
    // Every descriptor refusal is a ModelDescriptorError: it stands, and a daemon one-shot says it in its outcome.
    const { ModelDescriptorError } = await import('./llama/errors.js')
    const fileBytes = statSync(modelPath).size
    if (descriptor.hostBytes > fileBytes) {
      throw new ModelDescriptorError(descriptor.file, `${MODEL_DESCRIPTOR_FILE} at ${descriptor.file} cannot be used: placement.host_bytes is ${descriptor.hostBytes}, but the weights file ${modelPath} is ${fileBytes} bytes: host_bytes is how many bytes of the weights stay in RAM, and cannot be more than the file`)
    }
    const q = await import('./llama/qualification.js')
    const build = q.qualificationBuild(descriptor.llamaBuild)
    qualified = { build, found: q.qualificationFor(cyncoDir, { model: descriptor.name, build, weightsFile: basename(modelPath), weightsBytes: fileBytes }) }
    if (descriptor.shards) {
      shardPaths = descriptor.shards.map(n => join(dirname(modelPath), n))
      // Windows file names are one file in any letters.
      const sameName = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
      for (const [i, p] of shardPaths.entries()) {
        const cannot = `${MODEL_DESCRIPTOR_FILE} at ${descriptor.file} cannot be used: shards names ${descriptor.shards[i]}`
        if (sameName(descriptor.shards[i], basename(modelPath))) throw new ModelDescriptorError(descriptor.file, `${cannot}, which is the weights file itself (${modelPath}): a shard is another file beside it`)
        const kind = (() => { try { const s = statSync(p); return s.isFile() ? 'file' : s.isDirectory() ? 'a folder' : 'something else' } catch { return 'missing' } })()
        if (kind === 'missing') throw new ModelDescriptorError(descriptor.file, `${cannot}, and ${p} is not there: a shard sits beside the weights file`)
        if (kind !== 'file') throw new ModelDescriptorError(descriptor.file, `${cannot}, and ${p} is ${kind}, not a file: a shard is a file beside the weights file`)
        if (p.includes(',')) throw new ModelDescriptorError(descriptor.file, `${cannot}, whose path ${p} has a comma in it: llama-server takes shards as one comma-separated list; move the model folder`)
      }
    }
    visionFile = visionFileFor(descriptor, modelPath, config.capabilities?.vision)
    if (visionFile) console.log(`[llama-cpp] Vision: ${visionFile}`)
    // The record's measured attention figure, only when it was measured on a launch of the shape this one makes
    // (cache types, spec type, shards); otherwise the header's estimate, and one line says why.
    let measuredBytesPerToken: number | null = null
    if ('record' in qualified.found) {
      const shape = q.launchShape({ cacheTypeK: config.runtime?.cacheTypeK, cacheTypeV: config.runtime?.cacheTypeV, specType, shards: descriptor.shards, vision: visionFile })
      const measured = q.measuredAttentionFor(qualified.found.record, shape)
      if (measured.why) console.log(`[llama-cpp] the qualification record's measured attention memory is not used for this launch: ${measured.why}`)
      measuredBytesPerToken = measured.bytesPerToken
    }
    // Where the rest of its memory goes (shards, attention memory per token: the record's measured figure over the header's), for the pre-spawn check.
    placement = (await import('./llama/attentionMemory.js')).placementFor({
      modelPath, shardPaths: shardPaths ?? [], cacheTypeK: config.runtime?.cacheTypeK, cacheTypeV: config.runtime?.cacheTypeV,
      measuredBytesPerToken, log: l => console.log(l),
    })
    if (visionFile) placement.visionBytes = statSync(visionFile).size
  }

  // Per-request LoRA adapters (docs/decisions/2026-12-20-per-request-lora.md): the model folder's registry, read only
  // when LOCALCODE_LLAMA_ADAPTERS is on. Off, nothing is read and nothing below is added to the launch. A registry that
  // cannot be used is said here and leaves the ordinary launch as it is.
  const { planAdapters, describeAdapterPlan } = await import('./llama/adapterRegistry.js')
  const adapterPlan = await planAdapters(modelPath)
  if (adapterPlan.state !== 'off') console.log(`[adapters] ${describeAdapterPlan(adapterPlan)}`)
  if (placement && adapterPlan.state === 'planned' && adapterPlan.registry.entries.length > 0) {
    placement.adapterBytes = adapterPlan.registry.entries.reduce((n, e) => n + e.bytes, 0)
  }

  // 3. Start/connect to llama-server
  const { DEFAULT_CTX_SIZE } = await import('./llama/processManager.js')
  const rt = config.runtime
  // DEFAULT_CTX_SIZE, not a literal: this `??` is the value that actually
  // reaches llama-server when no profile or env pins the window, so a
  // literal here silently overrides processManager's own default and
  // makes changing it there a no-op.
  const ctxSize = config.contextLength ?? DEFAULT_CTX_SIZE
  // Ahead of the two checks below: a missing template refuses first.
  const chatTemplateFile = resolveChatTemplateFile(rt?.chatTemplateFile, modelPath)
  // The profile's asks held against the descriptor, then what the model can do (F276).
  if (descriptor) checkProfileAgainstDescriptor(descriptor, { reasoningEffort: rt?.chatTemplateKwargs?.reasoning_effort, contextLength: ctxSize })
  const plan = capabilityPlan({
    modelName: config.model ?? 'unknown',
    modelDir,
    family: descriptor?.family ?? null,
    profile: config.capabilities,
    tableKnows: isKnownModel(config.model ?? 'unknown'),
    vision: visionFile !== undefined,
  })
  if (plan.kind === 'refuse') throw new (await import('./llama/errors.js')).ModelRefusalError(plan.message)
  // A described model not measured on this PC: an unattended run is refused by name, with the command that
  // measures it; an interactive engine starts and a chat is told once (the process manager's notice channel).
  let loadNotice: string | undefined
  if (descriptor && qualified) {
    const { unmeasuredVerdict } = await import('./llama/qualification.js')
    const verdict = unmeasuredVerdict({ found: qualified.found, contained: isContainedRun(), model: descriptor.name, build: qualified.build, profile: opts.profile ?? (process.env.LOCALCODE_PROFILE || 'default') })
    if (verdict.kind === 'refuse') throw new (await import('./llama/errors.js')).ModelRefusalError(verdict.message)
    if (verdict.kind === 'notice') {
      console.log(`[llama-cpp] ${verdict.message}`)
      loadNotice = verdict.message
    }
  }
  // Nothing above refused the start: only now is a missing llama-server fetched (an interactive engine; the pinned build).
  if (binaryPath === null) {
    console.log('[llama-cpp] llama-server not found — downloading...')
    binaryPath = await downloadBinary(binDir, (msg) => console.log(msg))
    await withBinary(binaryPath)
  }
  return {
    managerConfig: {
      binaryPath,
      modelPath,
      port: config.port,
      ctxSize,
      ...launchKnobs(rt, config),
      threads: config.threads,
      specType,
      specDraftN: process.env.LOCALCODE_SPEC_DRAFT_N
        ? parseInt(process.env.LOCALCODE_SPEC_DRAFT_N, 10)
        : rt?.specDraftN,
      chatTemplateFile,
      cacheTypeK: rt?.cacheTypeK,
      cacheTypeV: rt?.cacheTypeV,
      chatTemplateKwargs: rt?.chatTemplateKwargs,
      // Slot KV snapshots: one directory per model file under ~/.cynco/slot-cache.
      slotSavePath: slotCacheDirFor(modelPath),
      // The descriptor's server_args (after the engine's own), host-resident weight bytes and where the rest of its memory goes.
      ...(descriptor ? { extraArgs: descriptor.serverArgs, hostBytes: descriptor.hostBytes, placement } : {}),
      ...(shardPaths ? { shards: shardPaths } : {}),
      ...(visionFile ? { visionFile } : {}),
      ...(loadNotice ? { loadNotice } : {}),
      ...(adapterPlan.state !== 'off' ? { adapterPlan } : {}),
    },
    contextLength: ctxSize,
    capabilityOverride: plan.override,
    reasoningOff: descriptor?.reasoningOff,
    loadNotice,
    modelsDir,
    adaptersDir,
  }
}

/**
 * The model switch and the model list of a llama.cpp engine (model-choice design, slice M3; F292). `switchTo` is
 * the one way a running engine comes to serve another model: `/model <name>`, `profile.activate` and the
 * dashboard's list all call it (`engine/main.ts`). Absent under another provider, where the model server is not
 * CynCo's to restart.
 */
export type ModelControl = {
  /** What this engine serves now: the profile, the model, the context. */
  serving: () => ServingModel
  /**
   * The context the model server was started with, or will be at its next load: the launch's own number. The budget
   * in `serving().contextLength` can be set lower on the Config tab; this is the most it can be raised to again.
   */
  servedContext: () => number
  /** One row a profile, from the profile, the model's descriptor and its qualification record (`modelList.ts`). */
  rows: () => ModelRow[]
  /** Model folders that hold a GGUF and that no profile names (`Provider.listModels` is their reader). */
  unprofiled: () => string[]
  switchTo: (profile: string, opts?: { contextUsed?: number | null }) => Promise<ModelSwitchOutcome>
  /** The model loaded because an app asked (F332, `llama/appLoad.ts`): the lazy load itself, into a free port only. */
  load: () => Promise<ModelLoadOutcome>
  /**
   * Per-request LoRA adapters for the owner's apps (docs/decisions/2026-12-20-per-request-lora.md): the two operations
   * of `GET /api/models/adapters` and `POST /api/models/adapter-chat` (`engine/llama/adapterChat.ts`), and the owner's
   * status for `GET /api/models`.
   */
  adapters: {
    discover: () => import('./llama/adapterChat.js').AdapterDiscovery
    chat: (raw: unknown, signal?: AbortSignal) => Promise<import('./llama/adapterChat.js').AdapterChatAnswer>
    status: () => import('./llama/processManager.js').AdapterStatus
  }
}

export async function bootstrapProvider(
  config: LocalCodeConfig,
): Promise<{ provider: Provider; contextLength: number; models?: ModelControl }> {
  if (config.provider === 'openai-compat') return bootstrapRemote(config)
  const modelCaps = config.model ? resolveCapabilities(config.model) : null

  async function createOllamaFallback(): Promise<{ provider: Provider; contextLength: number }> {
    // The variable, else the profile's `context_length`, as `loadConfig` resolved them. Until 2026-12-08 this path
    // read the variable alone, so a profile's context (the shipped profile's 65536) never reached Ollama (F291).
    const contextLengthExplicit = config.contextLength

    let ctx: number
    if (contextLengthExplicit && !Number.isNaN(contextLengthExplicit)) {
      ctx = contextLengthExplicit
      console.log(`[context] Using the configured context length ${ctx} (the variable, else the profile's context_length)`)
    } else {
      let ollamaNumCtx: number | null = null
      try {
        const resp = await fetch(`${config.baseUrl}/api/ps`)
        const data = await resp.json() as any
        const running = data.models?.find((m: any) => m.name?.startsWith(config.model?.split(':')[0] ?? ''))
        if (running?.details?.num_ctx) {
          ollamaNumCtx = running.details.num_ctx
        }
      } catch {}

      if (ollamaNumCtx) {
        ctx = ollamaNumCtx
        console.log(`[context] Detected Ollama num_ctx=${ctx} from /api/ps`)
      } else {
        const OLLAMA_DEFAULT_CTX = 32768
        const modelMax = modelCaps?.contextLength ?? OLLAMA_DEFAULT_CTX
        ctx = Math.min(modelMax, OLLAMA_DEFAULT_CTX)
        console.log(`[context] Using Ollama default ${ctx} (model theoretical max: ${modelMax})`)
      }
    }

    const { createProvider } = await import('./providers/factory.js')
    return { provider: createProvider('ollama', config.baseUrl, ctx), contextLength: ctx }
  }

  let provider: Provider
  let contextLength: number
  let models: ModelControl | undefined

  if (config.provider === 'llama-cpp') {
    // ─── llama-cpp provider path ─────────────────────────────
    try {
      const launch = await planLlamaLaunch(config)
      const { modelsDir, adaptersDir } = launch
      const ctxSize = launch.contextLength

      // 3. Start/connect to llama-server
      const { ProcessManager } = await import('./llama/processManager.js')
      const processManager = new ProcessManager(launch.managerConfig)
      // Wire eval tok/s from llama-server stderr → governance (deferred until loop is created)
      ;(globalThis as any).__llamaProcessManager = processManager

      // Wakefulness (slice 2): under LOCALCODE_LLAMA_LAZY the model is not
      // loaded here; the provider loads it before its first request, waiting
      // on a running one-shot (gpu-busy.json) rather than killing its server.
      // Default: today's eager start.
      const { lazySettings, createLazyEnsureReady, IdleUnloader } = await import('./llama/lazyLoad.js')
      const lazy = lazySettings()
      let ensureReady: ((signal?: AbortSignal) => Promise<void>) | undefined
      // The owner's local-LLM apps (docs/decisions/2026-11-11-local-llm-apps.md): a server of theirs on our port is
      // named and taken for CynCo's work; started again when CynCo is done only for an app whose entry asks (F259).
      const { lazyAppDeps, giveGpuBack } = await import('./apps/gpu.js')
      const lazyApps = lazyAppDeps(config.port)
      const sayApps = (m: string) => { console.log(`[apps] ${m}`); processManager.onWaiting?.(m) }
      // A card too full for our model because Ollama holds one of the owner's apps' models: Ollama is asked to
      // unload it, through its API, before the spawn is refused. Every engine, lazy or not, a one-shot's included.
      const { freeOllamaForCynco } = await import('./apps/ollama.js')
      processManager.relieveGpu = () => freeOllamaForCynco({ by: 'its own model', say: sayApps })
      // An app whose port CynCo took is answered by CynCo's server with a key of its own (F328): every engine's server has it.
      const { appsKey } = await import('./llama/serverKey.js')
      processManager.appsKey = () => appsKey()
      // The eager start (a mission engine, a one-shot, the engine booted after a mission) clears its port; an app's
      // server there is taken by the same rule as on the lazy path, not killed blind (F219).
      processManager.takePortFromApp = async () => {
        if ((await lazyApps.portOwner()).owner !== 'app') return false
        await lazyApps.takeFromApp(sayApps)
        return true
      }
      if (lazy.lazy) {
        const { readGpuBusy } = await import('./daemon/gpuBusyFile.js')
        // An engine that died owing an app its server: give it back now, if the GPU is free.
        void giveGpuBack(sayApps)
        ensureReady = createLazyEnsureReady(processManager, {
          readBusy: () => readGpuBusy(),
          maxWaitMs: lazy.lazyWaitMs,
          portOwner: lazyApps.portOwner,
          takeFromApp: lazyApps.takeFromApp,
          onWaiting: (info) => {
            const mins = info.remainingMs === null ? '?' : String(Math.ceil(info.remainingMs / 60000))
            processManager.onWaiting?.(`${info.reason} — about ${mins} min left; the model loads when it ends`)
          },
        })
        console.log(`[llama-cpp] lazy: the model loads on the first request (LOCALCODE_LLAMA_LAZY)${lazy.idleUnloadMs ? `, unloads after ${Math.round(lazy.idleUnloadMs / 60000)} min idle` : ''}`)
      } else {
        await processManager.ensureRunning()
      }

      // 4. Create provider
      const { LlamaCppProvider } = await import('./llama/provider.js')
      const uncertaintyTrace = uncertaintyTraceEnabled()
      if (!uncertaintyTrace) console.log('[llama-cpp] uncertainty trace (per-token logprobs) off for this run — unattended; set LOCALCODE_ENTROPY_TRACE=1 to force it')
      const llama = new LlamaCppProvider({
        primaryUrl: `http://127.0.0.1:${config.port}`,
        adapterUrl: config.adapterUrl,
        modelName: config.model ?? 'unknown',
        modelsDir,
        adaptersDir,
        processManager,
        ...(ensureReady ? { ensureReady } : {}),
        uncertaintyTrace,
        // F235: a server that went silent mid-request is not trusted again — stopped (lazy) or restarted (eager).
        onStreamStall: () => { void processManager.recoverFromStall(lazy.lazy) },
        ...(launch.reasoningOff ? { reasoningOff: launch.reasoningOff } : {}),
      })
      provider = llama
      // What the descriptor or the profile says the model can do, over the name table.
      const override = launch.capabilityOverride
      if (override) provider.capabilityOverride = () => override
      // The side query's thinking-off kwargs, when the model names its own.
      if (launch.reasoningOff) config.reasoningOff = launch.reasoningOff

      // The model switch and the model list (model-choice design, slice M3; F292). Everything a switch reads is the
      // live thing: this process's activity, the daemon's claim, the open baselines, the profiles as they are now.
      {
        const { switchToProfile, cardHeldBy, SWITCH_ACTIVITY } = await import('./llama/modelSwitch.js')
        const { createAppLoader, APP_LOAD_ACTIVITY, APP_LOAD_CAP_MS } = await import('./llama/appLoad.js')
        const { createAdapterService } = await import('./llama/adapterChat.js')
        const { modelRows, unprofiledModels } = await import('./llama/modelList.js')
        const { writeServingChoice } = await import('./llama/servingChoice.js')
        const { listProfiles } = await import('./profiles/loader.js')
        const { readGpuBusy } = await import('./daemon/gpuBusyFile.js')
        const { openBaselines } = await import('./integrity.js')
        const { activity } = await import('./power/activity.js')
        // The profile this engine was started on, by the configuration's own rule: the variable, else `default`.
        const startedOn = process.env.LOCALCODE_PROFILE || 'default'
        let servingProfile: string | null = listProfiles().includes(startedOn) ? startedOn : null
        let servedContext = launch.contextLength
        const serving = (): ServingModel => ({ profile: servingProfile, model: config.model ?? 'unknown', contextLength: config.contextLength ?? null })
        const configFor = (profile: string) => loadConfig({ profile })
        const rows = () => modelRows({ profiles: () => listProfiles(), configFor, modelsDir: () => requireModelsDir(cyncoHome()), home: cyncoHome(), servingProfile })
        models = {
          serving,
          servedContext: () => servedContext,
          rows,
          unprofiled: () => unprofiledModels(llama.listModelsSync(), rows()),
          switchTo: (profile, opts) => switchToProfile(profile, {
            serving,
            heldBy: () => {
              let openRuns: string[]
              try {
                openRuns = openBaselines().map(b => b.runId)
              } catch (e) {
                return `${e instanceof Error ? e.message : String(e)}, so whether a mission or a daemon task is running is not known`
              }
              return cardHeldBy({ contained: isContainedRun(), activities: activity.snapshot(), busy: readGpuBusy(), openRuns })
            },
            profiles: () => listProfiles(),
            configFor,
            plan: (next, profile) => planLlamaLaunch(next, { download: false, profile }),
            manager: processManager,
            lazy: lazy.lazy,
            pinnedByEnv: () => {
              const pin = modelPinnedByEnv()
              return pin ? `${pin} is set in this engine's environment and outranks every profile's model, so another profile would load the same one; start the engine without it` : null
            },
            adopt: (profile, next, planned) => {
              applyProfileConfig(config, next)
              // As at the start: the loop's compaction trigger is a fraction of the context the server really has.
              config.contextLength = planned.contextLength
              config.reasoningOff = planned.reasoningOff
              llama.serve({ modelName: next.model ?? 'unknown', reasoningOff: planned.reasoningOff, capabilityOverride: planned.capabilityOverride })
              // One name for every reader of the variable (the qualification notice, profile.list's active mark).
              process.env.LOCALCODE_PROFILE = profile
              servingProfile = profile
              servedContext = planned.contextLength
            },
            keep: (profile) => writeServingChoice(profile),
            begin: () => activity.begin('request', SWITCH_ACTIVITY),
          }, opts),
          load: createAppLoader({
            serving,
            state: () => processManager.modelState(),
            portHeld: () => processManager.isPortOccupied(),
            // The provider's own gate: a switch in flight is waited for, then the lazy load (or nothing, on an eager engine).
            ready: (signal) => llama.ready(signal),
            contained: () => isContainedRun(),
            begin: () => activity.begin('request', APP_LOAD_ACTIVITY),
            capMs: APP_LOAD_CAP_MS,
          }),
          // One completion with a chosen adapter, for an app (adapterChat.ts). It asks the process manager what the
          // server was checked to hold; it never loads the model and never touches the slot of a turn of CynCo's own.
          adapters: (() => {
            const svc = createAdapterService({ host: processManager, model: () => config.model ?? 'unknown', thinkingOff: () => llama.thinkingOffKwargs(), activity })
            return { discover: svc.discover, chat: svc.chat, status: () => processManager.adapterStatus() }
          })(),
        }
      }

      // Wakefulness (slice 2b): while a one-shot owns the GPU, a lazy engine
      // answers on the secondary box's Ollama instead of waiting
      // (LOCALCODE_FALLBACK_URL / _MODEL, engine/llama/busyFallback.ts).
      const { fallbackSettings, BusyFallbackProvider, portHolderReader } = await import('./llama/busyFallback.js')
      const fb = fallbackSettings()
      if (lazy.lazy && fb.url) {
        const { createProvider } = await import('./providers/factory.js')
        const { readGpuBusy, estimateRemainingMs } = await import('./daemon/gpuBusyFile.js')
        const fallback = createProvider('ollama', fb.url)
        provider = new BusyFallbackProvider({
          primary: provider,
          fallback,
          fallbackModel: fb.model,
          fallbackLabel: fb.url.replace(/^https?:\/\//, ''),
          readBusy: () => readGpuBusy(),
          remainingMs: (b) => estimateRemainingMs(b),
          primaryWarm: () => processManager.modelState() === 'warm',
          // Behind another engine's server (a dispatched mission, a second engine) there is no busy file (F213).
          readPortHolder: portHolderReader({
            port: config.port,
            ownServerUp: () => processManager.isRunning(),
            isPortOccupied: () => processManager.isPortOccupied(),
            isHealthy: () => processManager.portAnswersHealth(),
            portOwner: lazyApps.portOwner,
            // A server the lazy path could not stop (it runs as administrator): the fallback answers behind it too (F223).
            cannotStop: () => processManager.cannotStop(),
          }),
          fallbackHealthy: () => fallback.healthCheck(),
          notify: (m) => processManager.onWaiting?.(m),
          log: (line) => console.log(line),
        })
        console.log(`[llama-cpp] busy fallback: ${fb.model} at ${fb.url} answers while a one-shot or another engine's server owns the GPU (LOCALCODE_FALLBACK_URL)`)
      } else if (fb.url) {
        console.log('[llama-cpp] LOCALCODE_FALLBACK_URL is set but the engine is not lazy — the fallback only serves a lazy engine; ignored')
      }

      if (lazy.idleUnloadMs > 0) {
        const { activity } = await import('./power/activity.js')
        new IdleUnloader({
          registry: activity,
          isRunning: () => processManager.isRunning(),
          // CynCo is done with the GPU: an app whose server was stopped for it gets that server back.
          // The save is owed to the next load, which restores it (F278).
          unload: async () => { await processManager.unloadKeepingSlot(); await giveGpuBack(sayApps) },
          idleMs: lazy.idleUnloadMs,
          log: (line) => console.log(line),
          // An app answered by this server meanwhile is using the model, though no work of CynCo's is open.
          serverUse: () => processManager.slotUse(),
        }).start()
      }

      // The loop's compaction trigger is a fraction of this number.
      contextLength = ctxSize
      config.contextLength = contextLength

      // Cleanup on exit — must run before the later SIGINT/SIGTERM handlers that call process.exit()
      const cleanup = async () => { await processManager.stop() }
      process.on('beforeExit', cleanup)

    } catch (err) {
      // No silent fallback: degrading to Ollama here runs the wrong model with
      // the wrong context budget and fails later with opaque timeouts. Fail
      // loud at startup so the launcher/user sees the real cause immediately.
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`[llama-cpp] FATAL: setup failed: ${msg}`)
      console.error('[llama-cpp] Fix the error above, or set provider: ollama explicitly if that is what you want.')
      throw err
    }

  } else {
    // ─── Ollama provider path ──────────────────────────────────
    const fallback = await createOllamaFallback()
    provider = fallback.provider
    // The profile's capabilities only: no descriptor is read and nothing is refused on this path.
    const profileCaps = config.capabilities
    if (profileCaps) provider.capabilityOverride = () => profileCaps
    contextLength = fallback.contextLength
    config.contextLength = contextLength
  }

  return { provider, contextLength, ...(models ? { models } : {}) }
}
