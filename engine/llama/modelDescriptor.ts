// engine/llama/modelDescriptor.ts
// A model's own facts, in a model.yaml beside its GGUF (docs/decisions/2026-12-03-model-choice-design.md).
// Parsed strictly: an unknown key, a wrong type or a flag the engine sets itself is a named refusal.
import * as fs from 'fs'
import * as path from 'path'
import { parse } from 'yaml'
import { ModelDescriptorError } from './errors.js'
import type { ToolUseCapability, ThinkingCapability } from '../provider.js'

export const MODEL_DESCRIPTOR_FILE = 'model.yaml'
export const MODEL_FAMILIES = ['qwen-chatml'] as const
export type ModelFamily = (typeof MODEL_FAMILIES)[number]
export type TemplateKwargs = Record<string, string | number | boolean>

export const FAMILY_CAPABILITIES: Record<ModelFamily, { toolUse: ToolUseCapability; thinking: ThinkingCapability }> = {
  'qwen-chatml': { toolUse: 'native', thinking: 'native' },
}

/** Every flag `buildServerArgs` can emit, with the other spellings of b9529 (`llama-server --help`, 2026-12-03), and the key's. */
const ENGINE_SET_FLAGS: readonly string[] = [
  '--model', '-m', '--port', '--host', '--ctx-size', '-c', '--n-gpu-layers', '--gpu-layers', '-ngl',
  '--batch-size', '-b', '--ubatch-size', '-ub', '--jinja', '--no-jinja', '--flash-attn', '-fa',
  '--threads', '-t', '--lora', '--lora-scaled', '--chat-template-file', '--chat-template',
  '--chat-template-kwargs', '--cache-type-k', '-ctk', '--cache-type-v', '-ctv', '--spec-type',
  '--spec-draft-n-max', '--parallel', '-np', '--slot-save-path', '--cache-ram', '-cram',
  '--ctx-checkpoints', '--swa-checkpoints', '-ctxcp', '--checkpoint-min-step', '-cms', '--reasoning-budget',
  '--shard', '--ple', '--mmproj', '-mm', '--image-max-tokens',
  // The server's key is minted at each start and given in its environment (serverKey.ts, F328); a second one, from either
  // flag, would open it too.
  '--api-key', '--api-key-file',
]

/** What the engine never sets but would fetch with. */
const DOWNLOAD_FLAGS: readonly string[] = [
  // What fetches from Hugging Face, Docker Hub or a URL, or has a preset that does: the engine never downloads a model
  // for a descriptor (b9529's `--help`, 2026-12-03). --hf-token only serves the fetch, so it goes with them.
  '-hf', '-hfr', '--hf-repo', '-hff', '--hf-file', '-hfv', '-hfrv', '--hf-repo-v', '-hffv', '--hf-file-v', '-hft', '--hf-token',
  '-hfd', '-hfrd', '--hf-repo-draft', '--spec-draft-hf', '-mu', '--model-url', '-mmu', '--mmproj-url', '-dr', '--docker-repo',
  '--embd-gemma-default', '--fim-qwen-1.5b-default', '--fim-qwen-3b-default', '--fim-qwen-7b-default', '--fim-qwen-7b-spec',
  '--fim-qwen-14b-spec', '--fim-qwen-30b-default', '--gpt-oss-20b-default', '--gpt-oss-120b-default',
  '--vision-gemma-4b-default', '--vision-gemma-12b-default',
]

/** Both groups: a flag a descriptor's server_args may not carry. */
export const RESERVED_SERVER_FLAGS: ReadonlySet<string> = new Set([...ENGINE_SET_FLAGS, ...DOWNLOAD_FLAGS])
const DOWNLOAD_FLAG_SET: ReadonlySet<string> = new Set(DOWNLOAD_FLAGS)

export type ModelDescriptor = {
  file: string
  name: string
  family: ModelFamily
  llamaBuild?: string
  contextNative?: number
  reasoningEfforts?: string[]
  reasoningOff?: TemplateKwargs
  hostBytes: number
  serverArgs: string[]
  shards?: string[]
  /** The model's vision file (a projector GGUF) beside the weights: with it the model sees pictures (`--mmproj`). */
  vision?: string
}

/** The folder resolveModel looks in: the model's name with any Ollama-style tag dropped. */
export function modelFolderFor(modelName: string, modelsDir: string, modelPath?: string): string {
  return modelPath ? path.dirname(modelPath) : path.join(modelsDir, modelName.split(':')[0])
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isWhole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v)
const nonEmptyText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

export function parseModelDescriptor(text: string, file: string): ModelDescriptor {
  const refuse = (problem: string): never => {
    throw new ModelDescriptorError(file, `${MODEL_DESCRIPTOR_FILE} at ${file} cannot be used: ${problem}`)
  }
  const unknownKeys = (map: Record<string, unknown>, allowed: string[], prefix: string): void => {
    for (const key of Object.keys(map)) {
      if (!allowed.includes(key)) {
        refuse(`unknown key "${prefix}${key}": this engine does not read it, and the descriptor may have been written for a newer engine`)
      }
    }
  }

  let doc: unknown
  try {
    doc = parse(text.replace(/^\uFEFF/, ''))
  } catch (err) {
    const first = (err instanceof Error ? err.message : String(err)).split(/\r?\n/)[0]
    return refuse(`it is not valid YAML (${first})`)
  }
  if (!isMap(doc)) return refuse('it is not a mapping of keys')
  unknownKeys(doc, ['name', 'family', 'llama_build', 'context_native', 'reasoning', 'placement', 'server_args', 'shards', 'vision'], '')

  if (!nonEmptyText(doc.name)) return refuse('name is missing or not text')
  if (!nonEmptyText(doc.family)) return refuse('family is missing or not text')
  for (const key of ['name', 'family'] as const) if (doc[key] !== (doc[key] as string).trim()) return refuse(`${key} ${JSON.stringify(doc[key])} has spaces around it; write it without them`)
  const family = MODEL_FAMILIES.find(f => f === doc.family)
  if (!family) return refuse(`unknown family "${doc.family}": this engine drives ${MODEL_FAMILIES.join(', ')}`)

  const out: ModelDescriptor = { file, name: doc.name, family, hostBytes: 0, serverArgs: [] }

  if (doc.llama_build !== undefined) {
    if (typeof doc.llama_build !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(doc.llama_build)) {
      return refuse(`llama_build must be a build name such as "b9529", not ${JSON.stringify(doc.llama_build)}`)
    }
    out.llamaBuild = doc.llama_build
  }
  if (doc.context_native !== undefined) {
    if (!isWhole(doc.context_native) || doc.context_native <= 0) {
      return refuse('context_native must be a whole number of tokens above zero')
    }
    out.contextNative = doc.context_native
  }
  if (doc.reasoning !== undefined) {
    if (!isMap(doc.reasoning)) return refuse('reasoning must be a map')
    unknownKeys(doc.reasoning, ['efforts', 'off'], 'reasoning.')
    const { efforts, off } = doc.reasoning
    if (efforts !== undefined) {
      if (!Array.isArray(efforts) || efforts.length === 0 || !efforts.every(nonEmptyText)) {
        return refuse('reasoning.efforts must be a list of names, at least one')
      }
      out.reasoningEfforts = efforts
    }
    if (off !== undefined) {
      const ok = isMap(off) && Object.values(off).every(v => ['string', 'number', 'boolean'].includes(typeof v))
      if (!ok) return refuse('reasoning.off must be a map of names to text, numbers or true/false')
      if (Object.keys(off as object).length === 0) {
        return refuse('reasoning.off is empty: a thinking-off map must hold at least one kwarg, or be left out (an empty one sends nothing, and thinking stays on in side queries)')
      }
      out.reasoningOff = off as TemplateKwargs
    }
  }
  if (doc.placement !== undefined) {
    if (!isMap(doc.placement)) return refuse('placement must be a map')
    unknownKeys(doc.placement, ['host_bytes'], 'placement.')
    const hb = doc.placement.host_bytes
    if (hb !== undefined) {
      if (!isWhole(hb) || hb < 0) return refuse('placement.host_bytes must be a whole number of bytes, zero or more')
      out.hostBytes = hb
    }
  }
  if (doc.server_args !== undefined) {
    const args = doc.server_args
    const ok = Array.isArray(args) && args.every(a => typeof a === 'string' || (typeof a === 'number' && Number.isFinite(a)))
    if (!ok) return refuse('server_args must be a list of arguments (text or numbers)')
    out.serverArgs = (args as Array<string | number>).map(String)
    for (const entry of out.serverArgs) {
      const flag = entry.split('=')[0].replace(/_/g, '-')
      if (entry.startsWith('-') && DOWNLOAD_FLAG_SET.has(flag)) {
        return refuse(`server_args names ${entry}, which fetches a model or a preset from the network: the engine never downloads for a descriptor; put the file beside the weights file`)
      }
      if (entry.startsWith('-') && RESERVED_SERVER_FLAGS.has(flag)) {
        return refuse(`server_args names ${entry}, which the engine sets itself (buildServerArgs): take it out, or set it through the profile`)
      }
    }
  }
  if (doc.shards !== undefined) {
    const shards = doc.shards
    const seen = new Set<string>()
    const ok = Array.isArray(shards) && shards.length > 0 && shards.every(s => {
      if (!nonEmptyText(s)) return false
      const key = s.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    if (!ok) return refuse('shards must be a list of file names, at least one, each once')
    for (const entry of shards as string[]) {
      if (/[\\/:]/.test(entry) || entry !== entry.trim() || entry === '.' || entry === '..') {
        return refuse(`shards names ${JSON.stringify(entry)}: a shard is a plain file name beside the weights file, not a path`)
      }
      if (entry.includes(',')) {
        return refuse(`shards names ${JSON.stringify(entry)}, which has a comma in it: llama-server takes shards as one comma-separated list`)
      }
    }
    out.shards = [...(shards as string[])]
  }
  if (doc.vision !== undefined) {
    const vision = doc.vision
    if (!nonEmptyText(vision)) return refuse('vision must be one file name, the vision file beside the weights file')
    if (/[\\/:]/.test(vision) || vision !== vision.trim() || vision === '.' || vision === '..') {
      return refuse(`vision names ${JSON.stringify(vision)}: the vision file is a plain file name beside the weights file, not a path`)
    }
    out.vision = vision
  }
  return out
}

/** Names a descriptor is easily saved under and the engine does not read: the one place they are listed. */
export const DESCRIPTOR_LOOKALIKES: readonly string[] = ['model.yml', 'model.yaml.txt', 'model.yml.txt']

/** The look-alike file in a folder that has no model.yaml, or null; the folder missing or unreadable is null. */
export function findDescriptorLookalike(modelDir: string): string | null {
  let names: string[]
  try {
    names = fs.readdirSync(modelDir)
  } catch {
    return null // no folder, or none to list: resolveModel says so by name later
  }
  return names.find(n => DESCRIPTOR_LOOKALIKES.includes(n.toLowerCase())) ?? null
}

/** The descriptor beside a model, or null when there is no model.yaml. A file that is there and unusable is refused, never taken for absent. */
export function loadModelDescriptor(modelDir: string): ModelDescriptor | null {
  const file = path.join(modelDir, MODEL_DESCRIPTOR_FILE)
  if (!fs.existsSync(file)) {
    const lookalike = findDescriptorLookalike(modelDir)
    if (lookalike) {
      throw new ModelDescriptorError(file, `${lookalike} is there under a name the engine does not read (${path.join(modelDir, lookalike)}): the descriptor must be called ${MODEL_DESCRIPTOR_FILE} (a file saved by Notepad with extensions hidden gets a .txt after its name)`)
    }
    return null
  }
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? String(err)
    throw new ModelDescriptorError(file, `${MODEL_DESCRIPTOR_FILE} at ${file} cannot be used: it cannot be read (${code})`)
  }
  const d = parseModelDescriptor(text, file)
  const folder = path.basename(modelDir)
  if (d.name.toLowerCase() !== folder.toLowerCase()) {
    throw new ModelDescriptorError(file, `${MODEL_DESCRIPTOR_FILE} at ${file} cannot be used: name is "${d.name}" but the folder is "${folder}": a descriptor's name is its folder's name`)
  }
  return d
}

/**
 * The vision file a launch loads: the descriptor's, beside the weights, unless the profile says
 * `capabilities.vision: false`, which leaves it off the card. Undefined without one; refuses one that cannot be used.
 */
export function visionFileFor(d: ModelDescriptor | null, modelPath: string, profileVision: boolean | undefined): string | undefined {
  if (!d?.vision || profileVision === false) return undefined
  const file = path.join(path.dirname(modelPath), d.vision)
  const cannot = `${MODEL_DESCRIPTOR_FILE} at ${d.file} cannot be used: vision names ${d.vision}`
  if (d.vision.toLowerCase() === path.basename(modelPath).toLowerCase()) throw new ModelDescriptorError(d.file, `${cannot}, which is the weights file itself (${modelPath}): the vision file is another file beside it`)
  const there = fs.statSync(file, { throwIfNoEntry: false })
  if (!there) throw new ModelDescriptorError(d.file, `${cannot}, and ${file} is not there: it sits beside the weights file (or set capabilities.vision: false in the profile to start without it)`)
  if (!there.isFile()) throw new ModelDescriptorError(d.file, `${cannot}, and ${file} is not a file`)
  return file
}

/** The profile's asks held against what the model says it takes. */
export function checkProfileAgainstDescriptor(
  d: ModelDescriptor,
  asked: { reasoningEffort: string | number | boolean | undefined; contextLength: number },
): void {
  const e = asked.reasoningEffort
  if (e !== undefined && d.reasoningEfforts && !(typeof e === 'string' && d.reasoningEfforts.includes(e))) {
    throw new ModelDescriptorError(d.file,
      `reasoning_effort ${JSON.stringify(e)} is not one this model takes: ${MODEL_DESCRIPTOR_FILE} at ${d.file} lists ${d.reasoningEfforts.join(', ')}. Change chat_template_kwargs.reasoning_effort in the profile.`)
  }
  if (d.contextNative !== undefined && asked.contextLength > d.contextNative) {
    throw new ModelDescriptorError(d.file,
      `context length ${asked.contextLength} is above this model's native ${d.contextNative} (${MODEL_DESCRIPTOR_FILE} at ${d.file}). Lower context_length in the profile, or LOCALCODE_CONTEXT_LENGTH.`)
  }
}
