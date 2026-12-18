/**
 * engine/imagegen/loras.ts — LoRAs on a picture (picture batches, `docs/decisions/2026-12-18-picture-batches.md`).
 *
 * A LoRA is a small file of changes to a base model, made for one family of base models (SDXL, SD 1.5, Flux, …): on
 * another family it does nothing useful, or breaks the picture. ComfyUI lists the files of its `loras` folder and, for
 * a safetensors file, hands back the header's `__metadata__` (`GET /view_metadata/loras?filename=…`), where the
 * trainers write what the LoRA is for: kohya's `ss_base_model_version` and `ss_tag_frequency`, the model spec's
 * `modelspec.architecture`, `modelspec.title` and `modelspec.trigger_phrase`. What a file does not say is said as not
 * known, never guessed from its name alone.
 *
 * A LoRA goes into a graph after each model loader. After a `CheckpointLoaderSimple` it is a chain of `LoraLoader`
 * nodes: the model and the text encoder each pass through every LoRA in order, and every node that read the
 * checkpoint's model or clip reads the last LoRA's instead. After a loader of the model alone (`UNETLoader`,
 * `UnetLoaderGGUF`: the newer families load their text encoder apart, and the edit graph loads a GGUF model) it is a
 * chain of `LoraLoaderModelOnly`, and only the model's readers change. A graph with neither takes none.
 */
import type { ComfyGraph } from './workflow.js'

/** One LoRA on a picture: its file name as ComfyUI lists it, and how strongly it applies (model and text encoder alike). */
export type LoraUse = { name: string; strength: number }

/** The most LoRAs on one picture; more is rarely useful and every one is another file read and patched on the box. */
export const LORAS_MAX = 4
/** The strength range a LoRA is given. ComfyUI takes -100 to 100; past 2 in either direction a picture is noise. */
export const LORA_STRENGTH_MIN = -2
export const LORA_STRENGTH_MAX = 2

/** A model family, as far as a file says one. */
export type Family = 'SDXL' | 'SD 1.5' | 'SD 2' | 'SD 3' | 'Flux' | 'Qwen-Image' | 'Pony' | 'Illustrious' | 'other'

export type LoraInfo = {
  name: string
  /** The family the LoRA was trained for, from its own header; null when it does not say. */
  family: Family | null
  /** The words that call it up, from its header (the model spec's trigger phrase, else the most frequent training tags); empty when it says none. */
  triggers: string[]
  /** A title its header gives, when it gives one. */
  title: string | null
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The family a base-model string names (kohya's `ss_base_model_version`, a model spec's architecture, a checkpoint's file name); null when none is recognised. */
export function familyOf(text: string | null | undefined): Family | null {
  if (!text) return null
  const s = text.toLowerCase()
  if (/pony/.test(s)) return 'Pony'
  if (/illustrious|noobai|noob-ai/.test(s)) return 'Illustrious'
  if (/qwen[-_ ]?image/.test(s)) return 'Qwen-Image'
  if (/flux/.test(s)) return 'Flux'
  if (/sd[-_ ]?3|stable-diffusion-3/.test(s)) return 'SD 3'
  if (/sdxl|stable-diffusion-xl|\bxl\b|[-_]xl[-_.]|xl[-_]?v?\d|juggernaut|realvis/.test(s)) return 'SDXL'
  // kohya writes `sd_v1` and `sd_v2` (and `sd_v2_768_v`); a model spec `stable-diffusion-v1` and the like.
  if (/sd[-_ ]?v?2|stable-diffusion-v?2|v2-/.test(s)) return 'SD 2'
  if (/sd[-_ ]?v?1|stable-diffusion-v?1|v1-5|sd15|1\.5/.test(s)) return 'SD 1.5'
  return null
}

/** Two families a LoRA may be used across: Pony and Illustrious are SDXL finetunes, and an SDXL LoRA often works on them, if less well. */
export function familiesFit(lora: Family | null, checkpoint: Family | null): 'yes' | 'unsure' | 'no' {
  if (!lora || !checkpoint) return 'unsure'
  if (lora === checkpoint) return 'yes'
  const sdxl = (f: Family) => f === 'SDXL' || f === 'Pony' || f === 'Illustrious'
  if (sdxl(lora) && sdxl(checkpoint)) return 'unsure'
  return 'no'
}

/** The most frequent training tags of a kohya header (`ss_tag_frequency`: a JSON string of `{ folder: { tag: count } }`), most frequent first. */
function topTags(raw: unknown, n: number): string[] {
  if (typeof raw !== 'string' || raw.length > 2_000_000) return []
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return [] }
  if (!isObj(parsed)) return []
  const counts = new Map<string, number>()
  for (const folder of Object.values(parsed)) {
    if (!isObj(folder)) continue
    for (const [tag, c] of Object.entries(folder)) {
      const t = tag.trim()
      if (t && typeof c === 'number' && Number.isFinite(c)) counts.set(t, (counts.get(t) ?? 0) + c)
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([t]) => t)
}

/** What a LoRA's header says about it (`GET /view_metadata/loras`): its family, trigger words and title. A header that says nothing gives nulls and no words. */
export function loraInfo(name: string, meta: unknown): LoraInfo {
  const m = isObj(meta) ? meta : {}
  const s = (k: string) => (typeof m[k] === 'string' ? (m[k] as string).trim() : '')
  const family = familyOf(s('modelspec.architecture')) ?? familyOf(s('ss_base_model_version')) ?? familyOf(s('ss_sd_model_name'))
  const phrase = s('modelspec.trigger_phrase')
  const triggers = phrase
    ? phrase.split(',').map(t => t.trim()).filter(Boolean).slice(0, 8)
    : topTags(m['ss_tag_frequency'], 5)
  const title = s('modelspec.title') || s('ss_output_name') || null
  return { name, family, triggers, title: title ? title.slice(0, 120) : null }
}

/** Why `loras` cannot go on a picture, or null: their number, their strengths, and their names (a ComfyUI file name, no path out of its folder). */
export function lorasFault(loras: unknown): string | null {
  if (loras === undefined) return null
  if (!Array.isArray(loras)) return 'loras must be a list of { name, strength }'
  if (loras.length > LORAS_MAX) return `at most ${LORAS_MAX} LoRAs on a picture (${loras.length} given)`
  const seen = new Set<string>()
  for (const l of loras) {
    if (!isObj(l) || typeof l.name !== 'string' || !l.name.trim()) return 'each LoRA needs a "name": its file name as MakePictures "models" lists it'
    const name = l.name.trim()
    if (name.length > 200 || /(^|[\\/])\.\.([\\/]|$)/.test(name) || /^[\\/]|^[a-z]:/i.test(name)) return `"${name.slice(0, 60)}" is not a LoRA file name`
    if (seen.has(name)) return `LoRA ${name} is named twice`
    seen.add(name)
    const st = l.strength === undefined ? 1 : l.strength
    if (typeof st !== 'number' || !Number.isFinite(st) || st < LORA_STRENGTH_MIN || st > LORA_STRENGTH_MAX) return `LoRA ${name}: strength must be a number from ${LORA_STRENGTH_MIN} to ${LORA_STRENGTH_MAX}`
  }
  return null
}

/**
 * The LoRAs as a picture keeps them: names trimmed, strength 1 where none was given, rounded to two places, in the
 * order of their names. A LoRA adds its change to the model's weights, so the order of the chain does not change what
 * is painted, and the same LoRAs named in another order are the same picture under one key.
 */
export function normaliseLoras(loras: ReadonlyArray<{ name: string; strength?: number }>): LoraUse[] {
  return loras.map(l => ({ name: l.name.trim(), strength: Math.round((l.strength ?? 1) * 100) / 100 }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** Model loaders a LoRA chain follows: a checkpoint (model and clip), or a diffusion model loaded alone (model only). */
const CHECKPOINT_LOADERS: ReadonlySet<string> = new Set(['CheckpointLoaderSimple'])
const MODEL_LOADERS: ReadonlySet<string> = new Set(['UNETLoader', 'UnetLoaderGGUF'])

/** Whether `graph` can take LoRAs: it has a model loader for them to follow. */
export function takesLoras(graph: ComfyGraph): boolean {
  return Object.values(graph).some(n => CHECKPOINT_LOADERS.has(n.class_type) || MODEL_LOADERS.has(n.class_type))
}

/** The LoRA node classes a graph with `loras` uses (for the server's node check). */
export function loraClasses(graph: ComfyGraph): string[] {
  const out: string[] = []
  if (Object.values(graph).some(n => CHECKPOINT_LOADERS.has(n.class_type))) out.push('LoraLoader')
  if (Object.values(graph).some(n => MODEL_LOADERS.has(n.class_type))) out.push('LoraLoaderModelOnly')
  return out
}

/**
 * `graph` with `loras` chained after each model loader: after a checkpoint loader one `LoraLoader` per LoRA
 * (`lora_name`, `strength_model` and `strength_clip` both the LoRA's strength), and every input that read the
 * loader's model (output 0) or clip (output 1) reads the last LoRA's instead, its VAE (output 2) untouched; after a
 * loader of the model alone one `LoraLoaderModelOnly` per LoRA, and every input that read its model reads the last
 * LoRA's. A new copy; `graph` is not changed. Throws when the graph has no model loader (`takesLoras`).
 */
export function withLoras(graph: ComfyGraph, loras: readonly LoraUse[]): ComfyGraph {
  const out: ComfyGraph = structuredClone(graph)
  if (loras.length === 0) return out
  const loaders = Object.entries(graph).filter(([, n]) => CHECKPOINT_LOADERS.has(n.class_type) || MODEL_LOADERS.has(n.class_type)).map(([id]) => id)
  if (loaders.length === 0) throw new Error('this workflow has no model loader, so it cannot take a LoRA')
  const used = new Set(Object.keys(graph))
  const fresh = (base: string) => { let i = 0, id = base; while (used.has(id)) id = `${base}-${++i}`; used.add(id); return id }
  for (const ckpt of loaders) {
    const withClip = CHECKPOINT_LOADERS.has(graph[ckpt].class_type)
    let model: [string, number] = [ckpt, 0], clip: [string, number] = [ckpt, 1]
    for (const l of loras) {
      const id = fresh(`lora-${ckpt}`)
      out[id] = withClip
        ? { class_type: 'LoraLoader', inputs: { lora_name: l.name, strength_model: l.strength, strength_clip: l.strength, model, clip } }
        : { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: l.name, strength_model: l.strength, model } }
      model = [id, 0]
      if (withClip) clip = [id, 1]
    }
    const chain = new Set(Object.keys(out).filter(id => !(id in graph)))
    for (const [id, node] of Object.entries(out)) {
      if (chain.has(id)) continue
      for (const [k, v] of Object.entries(node.inputs)) {
        if (!Array.isArray(v) || v.length !== 2 || v[0] !== ckpt) continue
        if (v[1] === 0) node.inputs[k] = [...model]
        else if (v[1] === 1 && withClip) node.inputs[k] = [...clip]
      }
    }
  }
  return out
}
