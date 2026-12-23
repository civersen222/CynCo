/**
 * Provider interface and capability types for LocalCode.
 *
 * This is the abstraction layer between the conversation engine and
 * the underlying model backend. Currently only OllamaProvider implements
 * this, but the interface allows future backends.
 */

import type { CompletionResponse, Message, StreamEvent, TokenUsage, ToolDefinition } from './types.js'

// ─── Capability Types ────────────────────────────────────────────

export type ToolUseCapability = 'native' | 'simulated' | 'none'
export type ThinkingCapability = 'native' | 'simulated' | 'none'
export type CapabilityTier = 'basic' | 'standard' | 'advanced'

export type ModelCapabilities = {
  tier: CapabilityTier
  toolUse: ToolUseCapability
  thinking: ThinkingCapability
  vision: boolean
  jsonMode: boolean
  contextLength: number
  streaming: boolean
}

export type ModelInfo = {
  name: string
  size_bytes?: number
  parameter_count?: string
  context_length?: number
  family?: string
  quantization?: string
  capabilities: ModelCapabilities
}

export type PullProgress = {
  status: string
  completed?: number
  total?: number
}

// ─── Request Types ───────────────────────────────────────────────

export type CompletionRequest = {
  model: string
  messages: Message[]
  system?: string
  tools?: ToolDefinition[]
  max_tokens?: number
  temperature?: number
  /**
   * Nothing sets this on any branch. Left until a consumer appears, by the owner's decision
   * of 2026-12-03 (decision sheet row 14, docs/reviews/2026-11-30-unwired-code-decisions.md).
   */
  stop_sequences?: string[]
  thinking?: { enabled: boolean; budget_tokens?: number }
  grammar?: string
  /**
   * 'required' makes a native-tools call end in a tool call (llama-server
   * builds a non-lazy grammar; the rendered prompt is unchanged, so the
   * prefix cache holds). Omitted means 'auto'. Providers that cannot honour
   * it ignore it.
   */
  tool_choice?: 'auto' | 'required'
  /**
   * The turn's abort signal. A provider hands it to its fetch, so a Stop
   * closes the connection — and llama-server and Ollama both cancel a
   * generation whose client has gone. Never written into the request body.
   */
  signal?: AbortSignal
}

// ─── Provider Interface ──────────────────────────────────────────

/** What a provider that knows its model says about it, over the name-prefix table. */
export type CapabilityOverride = { toolUse?: ToolUseCapability; thinking?: ThinkingCapability; vision?: boolean }

export interface Provider {
  name: string
  listModels(): Promise<ModelInfo[]>
  pullModel?(name: string): AsyncIterable<PullProgress>
  probeCapabilities(model: string): Promise<ModelCapabilities>
  complete(request: CompletionRequest): Promise<CompletionResponse>
  stream(request: CompletionRequest): AsyncIterable<StreamEvent>
  healthCheck(): Promise<boolean>
  /** Load a LoRA adapter by name (e.g., 's3-lora'). Optional — not all backends support this. */
  loadAdapter?(adapterId: string): Promise<void>
  /** Unload the current LoRA adapter. */
  unloadAdapter?(): Promise<void>
  /** Return the currently loaded adapter ID, or null if none. */
  activeAdapter?(): string | null
  /** Count tokens for a text string using the backend's real tokenizer. Optional — falls back to chars/4 heuristic when absent. */
  countTokens?(text: string, signal?: AbortSignal): Promise<number>
  /** What this provider knows about `model` that the name-prefix table does not (a model.yaml, a profile). Optional. */
  capabilityOverride?(model: string): CapabilityOverride | undefined
  /** The model is sent the pictures of a message and sees them. Absent: no; a picture is then sent as a line that says so. */
  seesPictures?(model: string): boolean
  /**
   * Resolves once a request sent now to this provider's own model server would be answered: a lazy llama-server is
   * loaded first, waiting as a request would; rejects as a request would (a Stop, a port it cannot take). For a caller
   * that speaks to the server's HTTP API itself, the loop's side query (F286). Absent: always ready.
   */
  ready?(signal?: AbortSignal): Promise<void>
  /**
   * What a request sent past the provider to CynCo's own model server must carry (F328): the key of the server that is
   * up. Asked after `ready`, at each request. Absent: there is no such server, and nothing to carry.
   */
  serverHeaders?(): Record<string, string>
  /**
   * The `lora` a request of CynCo's own sends to its llama.cpp server while per-request adapters are loaded there: every
   * resident adapter at zero (docs/decisions/2026-12-20-per-request-lora.md). Undefined when none are.
   */
  neutralLora?(): Array<{ id: number; scale: number }> | undefined
  /**
   * The `lora` that applies one adapter the current server generation was checked to hold, at its registered scale,
   * every other loaded one at zero; undefined when that adapter is not resident now, or, with `sha256`, when the file
   * the server was checked to hold under that key is another one (engine/learning/route.ts).
   */
  loraFor?(key: string, sha256?: string): Array<{ id: number; scale: number }> | undefined
}

// ─── Tier Derivation ─────────────────────────────────────────────

/**
 * Derive capability tier from tool use and thinking capabilities.
 * Tier is driven by tool use — thinking is secondary.
 */
export function deriveTier(
  toolUse: ToolUseCapability,
  thinking: ThinkingCapability,
): CapabilityTier {
  if (toolUse === 'native') return 'advanced'
  if (toolUse === 'simulated') return 'standard'
  return 'basic'
}

/** The table's answer with a provider's override on top; tier and jsonMode follow the tools. */
export function applyCapabilityOverride(base: ModelCapabilities, over: CapabilityOverride | undefined): ModelCapabilities {
  if (!over) return base
  const toolUse = over.toolUse ?? base.toolUse
  const thinking = over.thinking ?? base.thinking
  return { ...base, toolUse, thinking, vision: over.vision ?? base.vision, tier: deriveTier(toolUse, thinking), jsonMode: toolUse !== 'none' }
}

const CAPABILITY_LEVELS: readonly string[] = ['native', 'simulated', 'none']

/**
 * The sentence that names a bad value in a capability override, or undefined when every value is
 * allowed. One check for the profile's `capabilities:` block, whichever provider reads it: config
 * applies it where the block is mapped and bootstrap's `capabilityPlan` applies it again to what it is given.
 */
export function capabilityOverrideRefusal(over: CapabilityOverride | undefined): string | undefined {
  if (!over) return undefined
  for (const [key, value] of [['tool_use', over.toolUse], ['thinking', over.thinking]] as const) {
    if (value !== undefined && !CAPABILITY_LEVELS.includes(value)) {
      return `profile capabilities.${key} is ${JSON.stringify(value)}; it must be native, simulated or none`
    }
  }
  if (over.vision !== undefined && typeof over.vision !== 'boolean') {
    return `profile capabilities.vision is ${JSON.stringify(over.vision)}; it must be true or false`
  }
  return undefined
}
