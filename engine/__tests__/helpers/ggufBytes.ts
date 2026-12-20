/**
 * The tests' GGUF writer and the header objects of the two models the memory check is pinned on.
 * One writer for every test that needs a GGUF file (gguf.test.ts, attentionMemory.test.ts,
 * bootstrapDescriptor.test.ts); one copy of each header.
 */
import { GGUF_TYPE, type GgufMeta } from '../../llama/gguf.js'

/**
 * Minimal GGUF v3 writer: header + KV pairs, zero tensors. `GGUF_TYPE.ARRAY` writes an array of
 * strings (the shape tokenizer.ggml.tokens takes); `'u32[]'` writes an array of UINT32.
 */
export function ggufBytes(kv: Array<[key: string, type: number | 'u32[]', value: unknown]>): Buffer {
  const parts: Buffer[] = []
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
  const u64 = (n: number | bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }
  const str = (s: string) => { const body = Buffer.from(s, 'utf-8'); return Buffer.concat([u64(body.length), body]) }
  parts.push(Buffer.from('GGUF', 'ascii'), u32(3), u64(0), u64(kv.length))
  for (const [key, type, value] of kv) {
    if (type === 'u32[]') {
      const items = value as number[]
      const body = Buffer.alloc(4 * items.length)
      items.forEach((v, i) => body.writeUInt32LE(v, 4 * i))
      parts.push(str(key), u32(GGUF_TYPE.ARRAY), u32(GGUF_TYPE.UINT32), u64(items.length), body)
      continue
    }
    parts.push(str(key), u32(type))
    switch (type) {
      case GGUF_TYPE.UINT32: parts.push(u32(value as number)); break
      case GGUF_TYPE.FLOAT32: { const b = Buffer.alloc(4); b.writeFloatLE(value as number); parts.push(b); break }
      case GGUF_TYPE.STRING: parts.push(str(value as string)); break
      case GGUF_TYPE.ARRAY: {
        const items = value as string[]
        parts.push(u32(GGUF_TYPE.STRING), u64(items.length), ...items.map(str))
        break
      }
      default: throw new Error(`test writer: unsupported type ${type}`)
    }
  }
  return Buffer.concat(parts)
}

/**
 * A GGUF v3 header with a tensor table: the KV pairs as `ggufBytes` writes them, then each tensor's name, its
 * dimensions (innermost first), a type (F16) and an offset. No tensor data: the readers never read it.
 */
export function ggufTableBytes(kv: Array<[key: string, type: number | 'u32[]', value: unknown]>, tensors: Array<[name: string, dims: number[]]>): Buffer {
  const head = ggufBytes(kv)
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
  const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b }
  const str = (s: string) => { const body = Buffer.from(s, 'utf-8'); return Buffer.concat([u64(body.length), body]) }
  head.writeBigUInt64LE(BigInt(tensors.length), 8) // the tensor count ggufBytes wrote as 0
  return Buffer.concat([head, ...tensors.flatMap(([name, dims], i) => [str(name), u32(dims.length), ...dims.map(u64), u32(1), u64(i * 64)])])
}

/** The header keys of a LoRA adapter for the architecture `arch`, as convert_lora_to_gguf.py writes them. */
export const loraHeader = (arch: string, o: { type?: string; adapterType?: string } = {}): Array<[string, number, unknown]> => [
  ['general.architecture', GGUF_TYPE.STRING, arch],
  ['general.type', GGUF_TYPE.STRING, o.type ?? 'adapter'],
  ['adapter.type', GGUF_TYPE.STRING, o.adapterType ?? 'lora'],
  ['adapter.lora.alpha', GGUF_TYPE.FLOAT32, 16],
]

/** Qwen4-35B-A3B's compress ratios as one per block: 4 on every fourth block (an attention layer), 0 elsewhere. */
export const QWEN4_RATIOS_PER_BLOCK = Array.from({ length: 40 }, (_, i) => ((i + 1) % 4 === 0 ? 4 : 0))

/** Qwen4-35B-A3B Q4_K_M's header as the reader would give it, with the file's size (36,007,915,136 bytes). */
export const QWEN4: GgufMeta = {
  architecture: 'qwen4exp', blockCount: 40, contextLength: 1048576, headCount: 0, headCountKv: 2, keyLength: 256, valueLength: 256,
  slidingWindow: 0, slidingWinPattern: 0, fullAttnInterval: 4, ssmInnerSize: 4096, ssmConvKernel: 4, ssmStateSize: 128, fileSizeBytes: 36007915136, attnCompressRatios: [4],
}

/** Qwen3.8-27B-NVFP4-MTP's header as the reader gives it (measured 2026-09-03). */
export const QWEN38: GgufMeta = {
  architecture: 'qwen35', blockCount: 65, contextLength: 262144, headCount: 24, headCountKv: 4, keyLength: 256, valueLength: 256,
  slidingWindow: 0, slidingWinPattern: 0, fullAttnInterval: 4, ssmInnerSize: 6144, ssmConvKernel: 4, ssmStateSize: 128, fileSizeBytes: 19694390752,
}

/** The keys of a synthetic Qwen3.8 header file: the thirteen of gguf.test.ts's first case. */
export const QWEN38_HEADER: Array<[string, number, unknown]> = [
  ['general.architecture', GGUF_TYPE.STRING, 'qwen35'],
  ['tokenizer.ggml.tokens', GGUF_TYPE.ARRAY, ['a', 'b', 'c']],
  ['qwen35.block_count', GGUF_TYPE.UINT32, 65],
  ['qwen35.context_length', GGUF_TYPE.UINT32, 262144],
  ['qwen35.attention.head_count', GGUF_TYPE.UINT32, 24],
  ['qwen35.attention.head_count_kv', GGUF_TYPE.UINT32, 4],
  ['qwen35.attention.key_length', GGUF_TYPE.UINT32, 256],
  ['qwen35.attention.value_length', GGUF_TYPE.UINT32, 256],
  ['qwen35.rope.freq_base', GGUF_TYPE.FLOAT32, 10000000],
  ['qwen35.full_attention_interval', GGUF_TYPE.UINT32, 4],
  ['qwen35.ssm.inner_size', GGUF_TYPE.UINT32, 6144],
  ['qwen35.ssm.conv_kernel', GGUF_TYPE.UINT32, 4],
  ['qwen35.ssm.state_size', GGUF_TYPE.UINT32, 128],
]

/** The keys of a synthetic Qwen4 header file, its compress ratios one per block. */
export const QWEN4_HEADER: Array<[string, number | 'u32[]', unknown]> = [
  ['general.architecture', GGUF_TYPE.STRING, 'qwen4exp'],
  ['qwen4exp.block_count', GGUF_TYPE.UINT32, 40],
  ['qwen4exp.context_length', GGUF_TYPE.UINT32, 1048576],
  ['qwen4exp.attention.head_count_kv', GGUF_TYPE.UINT32, 2],
  ['qwen4exp.attention.key_length', GGUF_TYPE.UINT32, 256],
  ['qwen4exp.attention.value_length', GGUF_TYPE.UINT32, 256],
  ['qwen4exp.full_attention_interval', GGUF_TYPE.UINT32, 4],
  ['qwen4exp.attention.compress_ratios', 'u32[]', QWEN4_RATIOS_PER_BLOCK],
]
