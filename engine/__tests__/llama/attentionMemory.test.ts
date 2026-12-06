/**
 * What a described model's attention memory takes on the card per token, from its GGUF header, and
 * where the pre-spawn check gets it (placementFor). The figure goes into what a launch is EXPECTED
 * to take; it is never a floor (hostResources.ts).
 */
import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { attentionBytesPerToken, kvBytesPerElement, placementFor } from '../../llama/attentionMemory.js'
import { ggufBytes, QWEN4, QWEN38, QWEN4_HEADER, QWEN4_RATIOS_PER_BLOCK } from '../helpers/ggufBytes.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })

const perBlock = QWEN4_RATIOS_PER_BLOCK

describe('kvBytesPerElement', () => {
  it.each([
    [undefined, 2], ['f16', 2], ['bf16', 2], ['f32', 4], ['q8_0', 1], ['q5_0', 0.625], ['q5_1', 0.625], ['q4_0', 0.5], ['q4_1', 0.5], ['iq4_nl', 2],
  ])('%s: %d bytes', (t, n) => {
    expect(kvBytesPerElement(t)).toBe(n)
  })
})

describe('attentionBytesPerToken', () => {
  // b12973 loading Qwen4 at 262,144 (the GPU sitting of slice M2, G3): "llama_kv_cache: size = 5120.00 MiB
  // (262144 cells, 10 layers, 1/1 seqs), K (f16): 2560.00 MiB, V (f16): 2560.00 MiB": 20,480 bytes a token.
  it('Qwen4: 10 attention layers, 20,480 bytes a token, what b12973 keeps: the compress ratio of its header is not divided by (F281)', () => {
    expect(attentionBytesPerToken(QWEN4)).toMatchObject({ bytesPerToken: 20480, layers: 10 })
    expect(attentionBytesPerToken({ ...QWEN4, attnCompressRatios: undefined })!.bytesPerToken).toBe(20480)
    expect((5120 * 2 ** 20) / 262144).toBe(20480)
  })
  it('ratios in any form change nothing, and the detail says they were not applied', () => {
    for (const r of [[4], Array(10).fill(4), perBlock, [4, 4, 4, 4, 4, 4, 4]]) {
      const e = attentionBytesPerToken({ ...QWEN4, attnCompressRatios: r })!
      expect(e.bytesPerToken).toBe(20480)
      expect(e.detail).toMatch(/the header's compress ratios not applied \(llama-server keeps K and V whole: F281\)$/)
    }
    expect(attentionBytesPerToken({ ...QWEN4, attnCompressRatios: undefined })!.detail).toMatch(/no compress ratios$/)
  })
  it('Qwen3.8: 16 attention layers of 65 blocks, 65,536 bytes a token', () => {
    expect(attentionBytesPerToken(QWEN38)).toMatchObject({ bytesPerToken: 65536, layers: 16 })
  })
  it('8-bit attention memory halves it; a header without the dims gives no estimate', () => {
    expect(attentionBytesPerToken(QWEN4, { k: 'q8_0', v: 'q8_0' })!.bytesPerToken).toBe(10240)
    expect(attentionBytesPerToken({ ...QWEN4, headCountKv: 0 })).toBeNull()
  })
})

describe('placementFor', () => {
  it('placementFor reads the header and the shard sizes; an unreadable header counts weights and shards only and says so', () => {
    const d = mkdtempSync(join(tmpdir(), 'cynco-attn-')); dirs.push(d)
    const gguf = join(d, 'model.gguf'), shard = join(d, 'mtp.gguf'), textFile = join(d, 'text.gguf')
    writeFileSync(gguf, ggufBytes(QWEN4_HEADER))
    writeFileSync(shard, '0123456789')
    writeFileSync(textFile, 'not a gguf at all')
    const lines: string[] = []
    const log = (l: string) => { lines.push(l) }
    expect(placementFor({ modelPath: gguf, shardPaths: [shard], log })).toEqual({ shardBytes: 10, attentionBytesPerToken: 20480, attentionFrom: 'header' })
    expect(placementFor({ modelPath: textFile, shardPaths: [], log })).toEqual({ shardBytes: 0, attentionBytesPerToken: 0, attentionFrom: 'none' })
    expect(lines.filter(l => /attention memory is not estimated/.test(l))).toHaveLength(1)
  })
})

it('a measured figure wins over the header, also when the header cannot be read', () => {
  const d = mkdtempSync(join(tmpdir(), 'cynco-attn-')); dirs.push(d)
  const gguf = join(d, 'model.gguf'), textFile = join(d, 'text.gguf')
  writeFileSync(gguf, ggufBytes(QWEN4_HEADER))
  writeFileSync(textFile, 'not a gguf at all')
  const lines: string[] = []
  const log = (l: string) => { lines.push(l) }
  expect(placementFor({ modelPath: textFile, shardPaths: [], measuredBytesPerToken: 5300, log })).toEqual({ shardBytes: 0, attentionBytesPerToken: 5300, attentionFrom: 'record' })
  expect(placementFor({ modelPath: gguf, shardPaths: [], measuredBytesPerToken: 5300, log })).toEqual({ shardBytes: 0, attentionBytesPerToken: 5300, attentionFrom: 'record' })
  expect(lines.filter(l => /attention memory is not estimated/.test(l))).toHaveLength(0)
  // Each use of the measured figure says so (final fix wave of slice M2, item 20: m15).
  expect(lines.filter(l => l === '[llama-cpp] attention memory: 5300 bytes a token (measured on this PC: the qualification record)')).toHaveLength(2)
  // No figure in the record (null): the header's estimate, as before.
  expect(placementFor({ modelPath: gguf, shardPaths: [], measuredBytesPerToken: null, log })).toEqual({ shardBytes: 0, attentionBytesPerToken: 20480, attentionFrom: 'header' })
})
