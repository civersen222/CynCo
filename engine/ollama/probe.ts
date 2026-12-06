/**
 * Capability probing and known model table.
 *
 * Determines what a model can do (tool use, thinking, vision, etc.)
 * by first checking a built-in table of known model families, then
 * falling back to safe defaults for unknown models.
 */

import type { ModelCapabilities, CapabilityTier, ToolUseCapability, ThinkingCapability } from '../provider.js'
import { deriveTier } from '../provider.js'

// ─── Known Model Table ───────────────────────────────────────────

type KnownEntry = {
  toolUse: ToolUseCapability
  thinking: ThinkingCapability
  vision: boolean
  contextLength: number
}

/**
 * Known model capabilities indexed by family name.
 *
 * 7 entries from the design spec + 12 plan additions for broader coverage.
 * Use Map for .get() lookups.
 */
export const KNOWN_MODEL_CAPABILITIES: Map<string, KnownEntry> = new Map([
  // ── Spec-defined entries ──
  ['qwen3.8',     { toolUse: 'native',    thinking: 'native',    vision: true,  contextLength: 262144 }],
  ['qwen3.6',     { toolUse: 'native',    thinking: 'native',    vision: true,  contextLength: 262144 }],
  ['qwen3',       { toolUse: 'native',    thinking: 'native',    vision: false, contextLength: 32768 }],
  ['llama4',      { toolUse: 'native',    thinking: 'native',    vision: true,  contextLength: 131072 }],
  ['mistral',     { toolUse: 'native',    thinking: 'none',      vision: false, contextLength: 32768 }],
  ['phi4',        { toolUse: 'simulated', thinking: 'none',      vision: false, contextLength: 16384 }],
  ['llama3.1',    { toolUse: 'simulated', thinking: 'none',      vision: false, contextLength: 131072 }],
  ['deepseek-r1', { toolUse: 'none',      thinking: 'native',    vision: false, contextLength: 65536 }],
  ['gemma',       { toolUse: 'none',      thinking: 'none',      vision: false, contextLength: 8192 }],

  // ── Plan additions (broader coverage) ──
  ['qwen2.5',       { toolUse: 'native',    thinking: 'none',      vision: false, contextLength: 32768 }],
  ['mistral-large',  { toolUse: 'native',    thinking: 'none',      vision: false, contextLength: 32768 }],
  ['mistral-nemo',   { toolUse: 'native',    thinking: 'none',      vision: false, contextLength: 128000 }],
  ['command-r',      { toolUse: 'native',    thinking: 'none',      vision: false, contextLength: 131072 }],
  ['command-r-plus', { toolUse: 'native',    thinking: 'none',      vision: false, contextLength: 131072 }],
  ['llama3.3',       { toolUse: 'simulated', thinking: 'none',      vision: false, contextLength: 131072 }],
  ['llama3.2',       { toolUse: 'simulated', thinking: 'none',      vision: true,  contextLength: 131072 }],
  ['phi3',           { toolUse: 'simulated', thinking: 'none',      vision: false, contextLength: 4096 }],
  ['deepseek-v3',    { toolUse: 'simulated', thinking: 'native',    vision: false, contextLength: 65536 }],
  ['gemma2',         { toolUse: 'simulated', thinking: 'none',      vision: false, contextLength: 8192 }],
  ['codellama',      { toolUse: 'none',      thinking: 'none',      vision: false, contextLength: 16384 }],
  ['starcoder2',     { toolUse: 'none',      thinking: 'none',      vision: false, contextLength: 16384 }],

  // ── 2025-2026 additions ──
  ['qwen3.5',         { toolUse: 'native',    thinking: 'native',    vision: false, contextLength: 32768 }],
  ['qwen2.5-coder',   { toolUse: 'native',    thinking: 'none',      vision: false, contextLength: 32768 }],
  ['qwen3-coder',     { toolUse: 'native',    thinking: 'native',    vision: false, contextLength: 32768 }],
  ['deepseek-v3.2',   { toolUse: 'simulated', thinking: 'native',    vision: false, contextLength: 65536 }],
  ['glm4',            { toolUse: 'native',    thinking: 'native',    vision: false, contextLength: 131072 }],
  ['glm-5',           { toolUse: 'native',    thinking: 'native',    vision: false, contextLength: 131072 }],
  ['kimi-k2.5',       { toolUse: 'native',    thinking: 'native',    vision: false, contextLength: 131072 }],
  ['gemma4',          { toolUse: 'native',    thinking: 'none',      vision: true,  contextLength: 256000 }],
  ['mistral-small',   { toolUse: 'native',    thinking: 'none',      vision: false, contextLength: 32768 }],
  ['devstral-small',  { toolUse: 'native',    thinking: 'none',      vision: false, contextLength: 131072 }],
  ['devstral',        { toolUse: 'native',    thinking: 'none',      vision: false, contextLength: 131072 }],
  ['phi4-mini',       { toolUse: 'simulated', thinking: 'none',      vision: false, contextLength: 16384 }],
])

// ─── Family Parsing ──────────────────────────────────────────────

/**
 * Extract the model family from an Ollama model name.
 *
 * Examples:
 *   'qwen3:32b' → 'qwen3'
 *   'llama3.1:8b-instruct-q4_0' → 'llama3.1'
 *   'deepseek-r1:14b' → 'deepseek-r1'
 *   'phi4' → 'phi4'
 *   'Qwen3.8-27B' → 'qwen3.8-27b' (the table is lower-case; case means nothing to it)
 *   'C:\models\Qwen3.8-27B-Q4_K_M.gguf' → 'qwen3.8-27b-q4_k_m'
 *   'hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M' → 'qwen3-8b-gguf'
 *
 * A capitalised name used to miss the table and resolve to `toolUse: 'none'`,
 * so no tools were sent at all — silently (F172).
 */
export function parseModelFamily(modelName: string): string {
  // A path, or an hf.co/<org>/<repo> reference, names the model by its last
  // segment; then strip the tag/quantization after the first colon and a
  // GGUF file extension.
  const last = modelName.split(/[\\/]/).filter(Boolean).pop() ?? modelName
  return last.split(':')[0].replace(/\.gguf$/i, '').toLowerCase()
}

// ─── Capability Lookup ───────────────────────────────────────────

/**
 * Look up known capabilities for a model family.
 * Returns null if the family is not in the known table.
 */
export function lookupKnownCapabilities(family: string): KnownEntry | null {
  family = family.toLowerCase()
  // Exact match first
  const exact = KNOWN_MODEL_CAPABILITIES.get(family)
  if (exact) return exact

  // Try progressively shorter prefixes: devstral-small-2 → devstral-small → devstral
  const parts = family.split('-')
  for (let i = parts.length - 1; i >= 1; i--) {
    const prefix = parts.slice(0, i).join('-')
    const match = KNOWN_MODEL_CAPABILITIES.get(prefix)
    if (match) return match
  }

  return null
}

/**
 * Resolve capabilities for a model, using known table → probe result → safe defaults.
 */
export function resolveCapabilities(
  modelName: string,
  probeResult?: { toolUse: ToolUseCapability; thinking: ThinkingCapability; contextLength?: number },
): ModelCapabilities {
  // The last segment names the model in most spellings; when it does not —
  // a nested llama-cpp name ('qwen3.6-27b/q6k'), a generic file in a folder
  // named after the model ('qwen3.8-27b-nvfp4/model.gguf') — an earlier
  // segment the table knows stands in. An unknown name stays unknown.
  const known = knownEntryFor(modelName)

  if (known) {
    return {
      tier: deriveTier(known.toolUse, known.thinking),
      toolUse: known.toolUse,
      thinking: known.thinking,
      vision: known.vision,
      jsonMode: known.toolUse !== 'none',
      contextLength: known.contextLength,
      streaming: true,
    }
  }

  if (probeResult) {
    return {
      tier: deriveTier(probeResult.toolUse, probeResult.thinking),
      toolUse: probeResult.toolUse,
      thinking: probeResult.thinking,
      vision: false,
      jsonMode: probeResult.toolUse !== 'none',
      contextLength: probeResult.contextLength ?? 4096,
      streaming: true,
    }
  }

  // Safe defaults — basic tier, no capabilities
  return {
    tier: 'basic',
    toolUse: 'none',
    thinking: 'none',
    vision: false,
    jsonMode: false,
    contextLength: 4096,
    streaming: true,
  }
}

/** The table's entry for a model name, by the segment walk `resolveCapabilities` uses; null when the table does not know it. */
function knownEntryFor(modelName: string): KnownEntry | null {
  const segments = modelName.split(/[\\/]/).filter(Boolean)
  let known: KnownEntry | null = null
  for (let i = segments.length - 1; i >= 0 && !known; i--) known = lookupKnownCapabilities(parseModelFamily(segments[i]))
  if (!known && segments.length === 0) known = lookupKnownCapabilities(parseModelFamily(modelName))
  return known
}

/** Does the capability table know this name at all (a `none` entry is known; only an absent one is not)? */
export function isKnownModel(modelName: string): boolean {
  return knownEntryFor(modelName) !== null
}
