/**
 * What a described model's memory takes on the card beside its weights file: the shard files of its
 * descriptor, and its attention memory (the KV cache of its attention layers) per token of context,
 * estimated from the GGUF header, or measured on this PC when the model's qualification record holds
 * the figure. The pre-spawn check (hostResources.ts) puts the shards in the VRAM
 * floor and the attention memory in what the launch is EXPECTED to take, which is never a floor.
 *
 * The estimate leaves out the indexer and the compute buffers; it is a header's arithmetic, not a
 * measurement.
 */
import { statSync } from 'fs'
import { readGgufMeta, type GgufMeta } from './gguf.js'
import type { Placement } from './hostResources.js'

/** Bytes one element of the KV cache takes for a `cache_type_k` / `cache_type_v` (llama-server's default, f16, when unset). */
export function kvBytesPerElement(cacheType: string | undefined): number {
  switch (cacheType) {
    case undefined: case 'f16': case 'bf16': return 2
    case 'f32': return 4
    case 'q8_0': return 1
    case 'q5_0': case 'q5_1': return 0.625
    case 'q4_0': case 'q4_1': return 0.5
    default: return 2
  }
}

export type AttentionEstimate = { bytesPerToken: number; layers: number; detail: string }

/**
 * The attention memory one token of context takes, summed over the attention layers: per layer
 * `head_count_kv x (key_length x bK + value_length x bV) / ratio`, where `ratio` is the layer's
 * `attention.compress_ratios` entry (1 when the header gives none, and for a value of 1 or less).
 * Null when the header lacks the dimensions.
 */
export function attentionBytesPerToken(meta: GgufMeta, kv?: { k?: string; v?: string }): AttentionEstimate | null {
  if (meta.blockCount <= 0 || meta.headCountKv <= 0 || meta.keyLength <= 0 || meta.valueLength <= 0) return null
  const interval = meta.fullAttnInterval
  const layers = interval > 0 ? Math.floor(meta.blockCount / interval) : meta.blockCount
  const bK = kvBytesPerElement(kv?.k), bV = kvBytesPerElement(kv?.v)
  const perLayer = meta.headCountKv * (meta.keyLength * bK + meta.valueLength * bV)
  const ratios = meta.attnCompressRatios
  let ratioNote = 'no compress ratios'
  let ratioOf: (j: number) => number = () => 1
  if (ratios && ratios.length > 0) {
    // Attention layer j (from 0) sits at block (j + 1) x interval - 1: the (i + 1) % interval === 0 rule of checkpointCostFromMeta.
    const blockOf = (j: number) => (interval > 0 ? (j + 1) * interval - 1 : j)
    if (ratios.length === 1) { ratioOf = () => ratios[0]; ratioNote = `compress ratio ${ratios[0]}` }
    else if (ratios.length === meta.blockCount) { ratioOf = j => ratios[blockOf(j)]; ratioNote = 'compress ratios per block' }
    else if (ratios.length === layers) { ratioOf = j => ratios[j]; ratioNote = 'compress ratios per attention layer' }
    else ratioNote = `${ratios.length} compress ratios for ${layers} attention layers of ${meta.blockCount} blocks: not applied`
  }
  let bytesPerToken = 0
  for (let j = 0; j < layers; j++) {
    const r = ratioOf(j)
    bytesPerToken += perLayer / (Number.isFinite(r) && r > 1 ? r : 1)
  }
  return {
    bytesPerToken,
    layers,
    detail: `${meta.architecture}: ${layers} attention layers of ${meta.blockCount} blocks, kv_heads=${meta.headCountKv} k=${meta.keyLength} v=${meta.valueLength}, ` +
      `K ${kv?.k ?? 'f16'} V ${kv?.v ?? 'f16'}, ${ratioNote}`,
  }
}

/**
 * Where a described model's memory goes, for the pre-spawn check: the shard files' sizes and the
 * attention memory per token. A figure measured on this PC (the qualification record's
 * `attentionBytesPerToken`, qualification.ts) is taken over the header's estimate, and the header is
 * then not read; with none, a header that cannot be read, or gives no dimensions, is said in one
 * line and counted as no attention memory. Either way the figure is what the launch is EXPECTED to
 * take, never a floor.
 */
export function placementFor(o: {
  modelPath: string; shardPaths: string[]; cacheTypeK?: string; cacheTypeV?: string
  measuredBytesPerToken?: number | null; log: (line: string) => void
}): Placement {
  const shardBytes = o.shardPaths.reduce((sum, p) => sum + statSync(p).size, 0)
  const measured = o.measuredBytesPerToken
  if (typeof measured === 'number' && Number.isFinite(measured) && measured > 0) {
    o.log(`[llama-cpp] attention memory: ${measured} bytes a token (measured on this PC: the qualification record)`)
    return { shardBytes, attentionBytesPerToken: measured, attentionFrom: 'record' }
  }
  let why: string
  try {
    const estimate = attentionBytesPerToken(readGgufMeta(o.modelPath), { k: o.cacheTypeK, v: o.cacheTypeV })
    if (estimate) {
      o.log(`[llama-cpp] attention memory: ${estimate.bytesPerToken} bytes a token (${estimate.detail})`)
      return { shardBytes, attentionBytesPerToken: estimate.bytesPerToken, attentionFrom: 'header' }
    }
    why = 'the header gives no attention dimensions'
  } catch (e) {
    why = e instanceof Error ? e.message : String(e)
  }
  o.log(`[llama-cpp] attention memory is not estimated (${why}): the VRAM floor counts weights and shards only`)
  return { shardBytes, attentionBytesPerToken: 0, attentionFrom: 'none' }
}
