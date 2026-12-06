/**
 * The checkpoint budget (--cache-ram) depends on the model's architecture, and
 * the GGUF header states it. These tests pin the reader against a synthetic
 * header shaped like Qwen3.8's (measured 2026-09-03) and, when the real file is
 * present, against the real header.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir, homedir } from 'os'
import { join } from 'path'
import { readGgufMeta, GGUF_TYPE } from '../../llama/gguf.js'
import { hostModelsDir } from '../setup/hostEnv.js'
import { ggufBytes, QWEN4_RATIOS_PER_BLOCK } from '../helpers/ggufBytes.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })

describe('readGgufMeta', () => {
  it('reads the qwen35 hybrid dims from a synthetic header, skipping tokenizer arrays', () => {
    const d = mkdtempSync(join(tmpdir(), 'gguf-')); dirs.push(d)
    const p = join(d, 'm.gguf')
    writeFileSync(p, ggufBytes([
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
    ]))
    const m = readGgufMeta(p)
    expect(m.architecture).toBe('qwen35')
    expect(m.blockCount).toBe(65)
    expect(m.headCountKv).toBe(4)
    expect(m.keyLength).toBe(256)
    expect(m.valueLength).toBe(256)
    expect(m.fullAttnInterval).toBe(4)
    expect(m.ssmInnerSize).toBe(6144)
    expect(m.ssmConvKernel).toBe(4)
    expect(m.ssmStateSize).toBe(128)
    expect(m.contextLength).toBe(262144)
    expect(m.slidingWindow).toBe(0)
    expect(m.fileSizeBytes).toBeGreaterThan(0)
  })

  it('leaves absent dims at 0 instead of guessing', () => {
    const d = mkdtempSync(join(tmpdir(), 'gguf-')); dirs.push(d)
    const p = join(d, 'dense.gguf')
    writeFileSync(p, ggufBytes([
      ['general.architecture', GGUF_TYPE.STRING, 'llama'],
      ['llama.block_count', GGUF_TYPE.UINT32, 32],
      ['llama.attention.head_count_kv', GGUF_TYPE.UINT32, 8],
      ['llama.attention.key_length', GGUF_TYPE.UINT32, 128],
      ['llama.attention.value_length', GGUF_TYPE.UINT32, 128],
    ]))
    const m = readGgufMeta(p)
    expect(m.fullAttnInterval).toBe(0)
    expect(m.ssmInnerSize).toBe(0)
    expect(m.slidingWindow).toBe(0)
  })

  it('rejects a file that is not GGUF', () => {
    const d = mkdtempSync(join(tmpdir(), 'gguf-')); dirs.push(d)
    const p = join(d, 'x.gguf'); writeFileSync(p, 'not a gguf at all')
    expect(() => readGgufMeta(p)).toThrow(/magic/)
  })

  // Where this machine keeps its models: the folder the launching shell names (the suite's setup reads it before it
  // clears the shell's variables), else the default under the home folder. A skip says which file it looked for.
  const modelsRoot = hostModelsDir() ?? join(homedir(), '.cynco', 'models')
  const real = join(modelsRoot, 'qwen3.8-27b-nvfp4', 'Qwen3.8-27B-NVFP4-MTP-VERY-HIGH.gguf')
  if (!existsSync(real)) console.log(`[test] the real GGUF header case is skipped: ${real} does not exist`)
  it.skipIf(!existsSync(real))('reads the real Qwen3.8 header (measured 2026-09-03)', () => {
    const m = readGgufMeta(real)
    expect(m.architecture).toBe('qwen35')
    expect(m.blockCount).toBe(65)
    expect(m.headCountKv).toBe(4)
    expect(m.fullAttnInterval).toBe(4)
    expect(m.ssmInnerSize).toBe(6144)
  })
})

describe('readGgufMeta: attention.compress_ratios', () => {
  const write = (kv: Parameters<typeof ggufBytes>[0]) => {
    const d = mkdtempSync(join(tmpdir(), 'gguf-')); dirs.push(d)
    const p = join(d, 'm.gguf'); writeFileSync(p, ggufBytes(kv)); return p
  }
  const head = (ratios: [string, number | 'u32[]', unknown]): Parameters<typeof ggufBytes>[0] => [
    ['general.architecture', GGUF_TYPE.STRING, 'qwen4exp'],
    ratios,
    ['qwen4exp.block_count', GGUF_TYPE.UINT32, 40],
  ]
  it('reads attention.compress_ratios as an array or as one number, and skips an oversized one without losing what follows', () => {
    expect(readGgufMeta(write(head(['qwen4exp.attention.compress_ratios', 'u32[]', QWEN4_RATIOS_PER_BLOCK]))).attnCompressRatios).toEqual(QWEN4_RATIOS_PER_BLOCK)
    expect(readGgufMeta(write(head(['qwen4exp.attention.compress_ratios', GGUF_TYPE.UINT32, 4]))).attnCompressRatios).toEqual([4])
    const big = readGgufMeta(write(head(['qwen4exp.attention.compress_ratios', 'u32[]', Array(100000).fill(4)])))
    expect(big.attnCompressRatios).toBeUndefined()
    expect(big.blockCount).toBe(40)
  })
  it('a header without the key, or with only zeros in it, has no compress ratios', () => {
    expect('attnCompressRatios' in readGgufMeta(write(head(['qwen4exp.context_length', GGUF_TYPE.UINT32, 1048576])))).toBe(false)
    expect('attnCompressRatios' in readGgufMeta(write(head(['qwen4exp.attention.compress_ratios', 'u32[]', [0, 0]])))).toBe(false)
  })
})
