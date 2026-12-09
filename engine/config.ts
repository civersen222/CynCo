/**
 * LocalCode configuration loaded from LOCALCODE_* environment variables
 * and optionally from YAML profiles.
 *
 * Priority order (highest wins):
 *   1. LOCALCODE_* environment variables (explicit overrides)
 *   2. YAML profile (set via LOCALCODE_PROFILE=name)
 *   3. Built-in defaults
 */

import type { ResolvedProfile, ToolScoping } from './profiles/types.js'
import { resolveProfile } from './profiles/resolver.js'
import { providerFromName, type ProviderType } from './providers/names.js'
import { capabilityOverrideRefusal, type CapabilityOverride } from './provider.js'

/**
 * A configuration the engine will not start with, and why. `loadConfig` throws it for the one
 * setting that used to degrade without a word (an unsupported provider name); `main.ts` prints
 * the message and exits instead of showing a stack.
 */
export class ConfigRefusal extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigRefusal'
  }
}

/**
 * Detect whether we're running in local model mode.
 * Single point of truth — all local-mode guards use this.
 */
export function isLocalMode(): boolean {
  return !!(process.env.LOCALCODE_MODEL || process.env.LOCALCODE_BASE_URL)
}

/**
 * S5 enforcement gate (governance falsification program, step 3: earned authority).
 * Default ON. Set LOCALCODE_S5_ENFORCE=false to cap S5 at recommend/journal-only —
 * decisions are still computed and emitted for the outcome ledger, but never
 * applied. Headless CynCo missions run capped so enforcement can neither kill a
 * mission (F7) nor confound the ledger's outcome labels.
 */
export function isS5EnforcementEnabled(): boolean {
  return process.env.LOCALCODE_S5_ENFORCE !== 'false'
}

/**
 * When true, every registry tool (core + extended) is surfaced to the model up
 * front, bypassing on-demand `load_tools` gating. Default OFF — extended tools
 * stay behind the meta-tool until surfaced. Mirrors Hearth's HEARTH_ALL_TOOLS.
 */
export function isAllToolsEnabled(): boolean {
  return process.env.LOCALCODE_ALL_TOOLS === 'true'
}

/**
 * S5 proactive tool surfacing gate (P4.5 Phase 3). Default OFF. When true, the
 * PROACTIVE_SURFACING info-rule may pre-load task-relevant tools by name via the
 * append-only surface channel. Off → the rule never fires, no surfaceTools field
 * is set, and the (state, action) journal triple is not written → byte-identical
 * behavior. This is a static heuristic table, not a learned model (the LoRA
 * milestone comes later, trained on the triples this flag lets us collect).
 */
export function isProactiveToolsEnabled(): boolean {
  return process.env.LOCALCODE_S5_PROACTIVE_TOOLS === 'true'
}

/**
 * House conduct in the static system prompt (slice 2 of "runs refusal-free",
 * docs/reviews/2026-10-27-locally-uncensored-review.md §2). Default OFF. When
 * true, `HOUSE_CONDUCT` (engine/engine/systemPromptText.ts) rides right after
 * ROLE in the coding prompt and the project-chat prompt: answer the request
 * that was made, no unasked-for disclaimers or lectures, every subject the user
 * brings up is theirs to have answered. Off → the prompt is byte-identical to
 * before the section existed. Opt-in until the ledger's `refusals` field has
 * compared missions with and without it; a profile cannot set it yet — the
 * environment is the one switch, so the A/B is one variable.
 */
export function isHouseConductEnabled(): boolean {
  return process.env.LOCALCODE_HOUSE_CONDUCT === 'true'
}

export type TierSetting = 'auto' | 'basic' | 'standard' | 'advanced'

export type RuntimeConfig = {
  specType?: string
  specDraftN?: number
  gpuLayers?: number
  batchSize?: number
  flashAttn?: boolean
  cacheRam?: number
  reasoningBudget?: number
  ctxCheckpoints?: number
  checkpointMinStep?: number
  ubatchSize?: number
  chatTemplateFile?: string
  cacheTypeK?: string
  cacheTypeV?: string
  chatTemplateKwargs?: Record<string, string | number | boolean>
}

export type LocalCodeConfig = {
  baseUrl: string
  model: string | undefined
  tier: TierSetting
  expertise: 'beginner' | 'intermediate' | 'advanced'
  temperature: number
  maxOutputTokens: number
  timeout: number
  contextLength: number | undefined
  tools: ToolScoping | undefined
  contextManagement?: {
    warningThreshold: number
    hardLimit: number
  }
  provider: ProviderType
  llamaServer: string | undefined
  modelPath: string | undefined
  modelFile: string | undefined
  runtime: RuntimeConfig | undefined
  adapterUrl: string | undefined
  port: number
  batchSize: number
  gpuLayers: number
  flashAttn: boolean
  threads: number | undefined
  noScouts: boolean
  approveAll: boolean
  /** The profile's `capabilities:` (snake_case in the YAML), for the provider to answer with over the name table. */
  capabilities?: CapabilityOverride
  /** `LOCALCODE_API_KEY`: the bearer key the `openai-compat` provider sends. Never logged; no tool's environment carries it, in any mode (`ALWAYS_STRIP`, `engine/containment.ts`). */
  apiKey?: string
  systemPromptAppend?: string                                  // the profile's system_prompt_append, as written
  reasoningOff?: Record<string, string | number | boolean>     // set by bootstrap, from the model's descriptor
}

const VALID_TIERS: TierSetting[] = ['auto', 'basic', 'standard', 'advanced']

/**
 * Load and resolve a profile if LOCALCODE_PROFILE is set.
 * Returns null if not set or profile not found.
 *
 * `named` is a profile asked for outright (a model switch on a running engine, F292): it is resolved or the call
 * throws, because a switch to a profile that is not there must be refused by name, never answered with the defaults.
 */
function loadProfileConfig(named?: string): ResolvedProfile | null {
  if (named !== undefined) return resolveProfile(named)
  const profileName = process.env.LOCALCODE_PROFILE
  try {
    if (profileName) return resolveProfile(profileName)
    // Auto-default tier: when no profile is named, load 'default' if it exists.
    const def = resolveProfile('default')
    console.log("[config] loaded profile 'default'")
    return def
  } catch {
    // Named profile not found, or no default.yaml present — continue with defaults.
    return null
  }
}

/**
 * Check if a specific LOCALCODE_* env var is explicitly set (non-empty).
 */
function hasEnvVar(key: string): boolean {
  const val = process.env[key]
  return val != null && val !== ''
}

/**
 * The engine's configuration: `LOCALCODE_*` over the profile over the built-in defaults. With `profile`, the
 * configuration the engine would start with on that profile (the variables still on top), for a model switch on a
 * running engine; a profile that cannot be found or read throws.
 */
export function loadConfig(opts: { profile?: string } = {}): LocalCodeConfig {
  const profile = loadProfileConfig(opts.profile)

  // --- tier ---
  const tierRaw = process.env.LOCALCODE_TIER ?? profile?.tier
  const tier: TierSetting = tierRaw && VALID_TIERS.includes(tierRaw as TierSetting)
    ? (tierRaw as TierSetting)
    : 'auto'

  // --- contextLength ---
  const contextLengthRaw = process.env.LOCALCODE_CONTEXT_LENGTH
  const contextLengthEnv = contextLengthRaw ? parseInt(contextLengthRaw, 10) : undefined
  const contextLength = contextLengthEnv != null && !Number.isNaN(contextLengthEnv)
    ? contextLengthEnv
    : profile?.context_length ?? undefined

  // --- baseUrl ---
  const baseUrl = hasEnvVar('LOCALCODE_BASE_URL')
    ? process.env.LOCALCODE_BASE_URL!
    : profile?.base_url ?? 'http://localhost:11434'

  // --- model ---
  const model = hasEnvVar('LOCALCODE_MODEL')
    ? process.env.LOCALCODE_MODEL!
    : profile?.model ?? undefined

  // --- modelFile ---
  const modelFile = profile?.model_file ?? undefined

  // --- runtime (snake_case profile → camelCase RuntimeConfig) ---
  const pr = profile?.runtime
  const runtime: RuntimeConfig | undefined = pr
    ? {
        specType: pr.spec_type,
        specDraftN: pr.spec_draft_n,
        gpuLayers: pr.gpu_layers,
        batchSize: pr.batch_size,
        flashAttn: pr.flash_attn,
        cacheRam: pr.cache_ram,
        reasoningBudget: pr.reasoning_budget,
        ctxCheckpoints: pr.ctx_checkpoints,
        checkpointMinStep: pr.checkpoint_min_step,
        ubatchSize: pr.ubatch_size,
        chatTemplateFile: pr.chat_template_file,
        cacheTypeK: pr.cache_type_k,
        cacheTypeV: pr.cache_type_v,
        chatTemplateKwargs: pr.chat_template_kwargs,
      }
    : undefined

  // --- temperature ---
  const temperature = hasEnvVar('LOCALCODE_TEMPERATURE')
    ? parseFloat(process.env.LOCALCODE_TEMPERATURE!)
    : profile?.temperature ?? 0.7

  // --- maxOutputTokens ---
  const maxOutputTokens = hasEnvVar('LOCALCODE_MAX_OUTPUT_TOKENS')
    ? parseInt(process.env.LOCALCODE_MAX_OUTPUT_TOKENS!, 10)
    : profile?.max_output_tokens ?? 16384

  // --- timeout ---
  const timeout = hasEnvVar('LOCALCODE_TIMEOUT')
    ? parseInt(process.env.LOCALCODE_TIMEOUT!, 10)
    : profile?.timeout ?? 300000

  // --- contextManagement ---
  const contextManagement = {
    warningThreshold: profile?.context_management?.warning_threshold ?? 0.4,
    hardLimit: profile?.context_management?.hard_limit ?? 0.8,
  }

  // --- expertise ---
  const expertise = (process.env.LOCALCODE_EXPERTISE ?? profile?.expertise ?? 'advanced') as 'beginner' | 'intermediate' | 'advanced'

  // --- provider ---
  // env > profile > built-in, like every other field above. It used to skip the
  // profile, which is why the Ollama Quick Start — no env vars anywhere in it —
  // started the llama.cpp direct provider and looked for a GGUF nothing had
  // downloaded. The built-in stays 'llama-cpp' so an existing setup relying on
  // it is untouched; the shipped default profile names 'ollama'.
  //
  // The name is checked, not cast. A name CynCo has no provider for used to run the Ollama
  // client and say nothing (`providers/names.ts`); it is refused here, where env and profile meet.
  const asked = providerFromName(String(process.env.LOCALCODE_PROVIDER ?? profile?.provider ?? 'llama-cpp'))
  if (!asked.ok) throw new ConfigRefusal(asked.reason)
  const provider: ProviderType = asked.provider
  // A server CynCo does not run has no address CynCo could know: Ollama's default would send the requests,
  // and the key with them, to whatever answers on this machine's 11434.
  if (provider === 'openai-compat' && !hasEnvVar('LOCALCODE_BASE_URL') && !profile?.base_url) {
    throw new ConfigRefusal('provider "openai-compat" names no server: set LOCALCODE_BASE_URL, or `base_url:` in the profile, to its OpenAI base, version path included (http://host:port/v1)')
  }

  // --- llama-cpp provider settings ---
  const llamaServer = process.env.LOCALCODE_LLAMA_SERVER || undefined
  const modelPath = process.env.LOCALCODE_MODEL_PATH || undefined
  const adapterUrl = process.env.LOCALCODE_ADAPTER_URL || undefined
  const port = parseInt(process.env.LOCALCODE_PORT ?? '8081', 10)
  const batchSize = parseInt(process.env.LOCALCODE_BATCH_SIZE ?? '2048', 10)
  const gpuLayers = parseInt(process.env.LOCALCODE_GPU_LAYERS ?? '999', 10)
  const flashAttn = (process.env.LOCALCODE_FLASH_ATTN ?? 'true') !== 'false'
  const threads = process.env.LOCALCODE_THREADS ? parseInt(process.env.LOCALCODE_THREADS, 10) : undefined

  const pc = profile?.capabilities
  const capabilities: CapabilityOverride | undefined = pc && (pc.tool_use !== undefined || pc.thinking !== undefined || pc.vision !== undefined)
    ? {
        ...(pc.tool_use !== undefined ? { toolUse: pc.tool_use } : {}),
        ...(pc.thinking !== undefined ? { thinking: pc.thinking } : {}),
        ...(pc.vision !== undefined ? { vision: pc.vision } : {}),
      }
    : undefined
  const badCapability = capabilityOverrideRefusal(capabilities)
  if (badCapability) throw new ConfigRefusal(badCapability)

  return {
    baseUrl,
    model,
    tier,
    expertise,
    temperature,
    maxOutputTokens,
    timeout,
    contextLength,
    tools: profile?.tools,
    contextManagement,
    provider,
    llamaServer,
    modelPath,
    modelFile,
    runtime,
    adapterUrl,
    port,
    batchSize,
    gpuLayers,
    flashAttn,
    threads,
    noScouts: process.env.LOCALCODE_NO_SCOUTS === 'true',
    approveAll: process.env.LOCALCODE_APPROVE_ALL === 'true',
    capabilities,
    ...(hasEnvVar('LOCALCODE_API_KEY') ? { apiKey: process.env.LOCALCODE_API_KEY! } : {}),
    systemPromptAppend: profile?.system_prompt_append,
  }
}

/**
 * The variable of this process that names the model outright, over every profile's (`LOCALCODE_MODEL`, or
 * `LOCALCODE_MODEL_PATH`, which names its file), or null. A model switch asks: with one of them set, another
 * profile would load the same model, and saying "switched" would be the relabel the switch exists to end (F292).
 */
export function modelPinnedByEnv(): 'LOCALCODE_MODEL' | 'LOCALCODE_MODEL_PATH' | null {
  if (hasEnvVar('LOCALCODE_MODEL')) return 'LOCALCODE_MODEL'
  if (hasEnvVar('LOCALCODE_MODEL_PATH')) return 'LOCALCODE_MODEL_PATH'
  return null
}

/**
 * What of a configuration is the profile's: the fields a model switch on a running engine replaces (F292). The rest
 * is the process's own (its provider, its ports and paths from the environment, what the owner switched on in this
 * session, such as approve-all) and stays.
 */
export const PROFILE_FIELDS = [
  'model', 'modelFile', 'runtime', 'contextLength', 'temperature', 'maxOutputTokens', 'timeout', 'tier', 'expertise',
  'tools', 'contextManagement', 'capabilities', 'systemPromptAppend',
] as const satisfies readonly (keyof LocalCodeConfig)[]

/**
 * Makes `target` the configuration of another profile, in place: every holder of the object (the engine's entry
 * point, the conversation loop, the dashboard's session facts) reads the new values at its next look. A value the
 * owner changed on the Config tab is replaced with the profile's, as activating a profile means.
 */
export function applyProfileConfig(target: LocalCodeConfig, next: LocalCodeConfig): void {
  for (const key of PROFILE_FIELDS) (target as Record<string, unknown>)[key] = next[key]
}

/**
 * F277, as it stands since the real switch (F292): the loop cannot switch a llama.cpp model by itself, because a
 * switch stops and starts the model server and is made between turns, never inside one (`engine/llama/modelSwitch.ts`;
 * `/model <name>`, the picker). So a name handed to the loop, which is what an S5 model decision does in the middle of
 * a turn, is refused and never becomes a label. Null means nothing to refuse (another provider, where the next request
 * names the model, or the serving model's own name).
 */
export function modelSwitchRefusal(provider: ProviderType, loaded: string | undefined, asked: string): string | null {
  if (provider !== 'llama-cpp' || asked === loaded) return null
  return `${asked} was not loaded: under llama.cpp a model is switched between turns, by /model <profile> or the dashboard's model list, and this engine keeps serving ${loaded ?? 'none'} until then. The name was not taken as a label.`
}

/**
 * The `--reasoning-budget` a llama-server launch is given: the profile's `runtime.reasoning_budget`
 * as `bootstrapProvider` resolved it (undefined when `LOCALCODE_REASONING_BUDGET` is set, which
 * outranks the profile), else that variable, else 256. One resolution for the launch flag
 * (`buildServerArgs`, engine/llama/processManager.ts) and for the ceiling of the per-request
 * thinking cap (`launchReasoningBudget`). A variable set to nothing counts as unset: it used to
 * reach the flag as an empty argument when the profile named no budget.
 */
export function reasoningBudgetArg(configured: number | undefined, env: Record<string, string | undefined> = process.env): string {
  if (configured != null) return String(configured)
  const fromEnv = env.LOCALCODE_REASONING_BUDGET
  return fromEnv !== undefined && fromEnv !== '' ? fromEnv : '256'
}

/**
 * The launch's reasoning budget as a number, from the profile's value: the ceiling of the thinking
 * cap, since a request can only end reasoning earlier than the launch does. Null when it is not a
 * whole number. The model server is assumed to be one this engine launched with that flag.
 */
export function launchReasoningBudget(profileBudget: number | undefined, env: Record<string, string | undefined> = process.env): number | null {
  const envSet = (env.LOCALCODE_REASONING_BUDGET ?? '') !== ''
  const arg = reasoningBudgetArg(envSet ? undefined : profileBudget, env).trim()
  return /^-?\d+$/.test(arg) ? Number(arg) : null
}

export type ThinkingCapMode = 'fixed' | 'auto' | 'enforce'

/**
 * The thinking cap's one switch, `LOCALCODE_THINKING_CAP` (docs/decisions/2026-12-08-dynamic-thinking-cap.md).
 * Unset, empty or `auto`: the governance layer decides a cap for each model call; it is applied
 * where a person is present and only recorded in an unattended run. `enforce`: applied in an
 * unattended run too, on the operator's word. `fixed`: no decision is made and the request is what
 * it was before, the launch budget alone. A value that is none of these is read as `fixed`, the
 * state that changes nothing, and `thinkingCapModeNote` says so.
 */
export function thinkingCapMode(env: Record<string, string | undefined> = process.env): ThinkingCapMode {
  const v = (env.LOCALCODE_THINKING_CAP ?? '').trim().toLowerCase()
  if (v === '' || v === 'auto') return 'auto'
  return v === 'enforce' ? 'enforce' : 'fixed'
}

/** The sentence for a `LOCALCODE_THINKING_CAP` that names no mode; null for one that does. */
export function thinkingCapModeNote(env: Record<string, string | undefined> = process.env): string | null {
  const v = (env.LOCALCODE_THINKING_CAP ?? '').trim().toLowerCase()
  if (['', 'auto', 'enforce', 'fixed'].includes(v)) return null
  return `LOCALCODE_THINKING_CAP=${v} is not a mode (auto, enforce, fixed): read as fixed, the launch budget alone`
}
