/**
 * The registry of per-request LoRA adapters (`engine/llama/adapterRegistry.ts`): what a launch loads beside one weights
 * file, read from real files in a temporary model folder. The switch first, then the registry as a whole, then each
 * file on its own.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stringify } from 'yaml'
import { ADAPTERS_FILE, adapterFitProblem, describeAdapterPlan, planAdapters, plannedAdapterPaths, type AdapterPlan } from '../../llama/adapterRegistry.js'
import { readGgufTensors } from '../../llama/gguf.js'
import { GGUF_TYPE } from '../../llama/gguf.js'
import { ggufTableBytes, loraHeader } from '../helpers/ggufBytes.js'

const ON = { LOCALCODE_LLAMA_ADAPTERS: 'on' }
const ARCH = 'qwen4exp'
const BASE_TENSORS: Array<[string, number[]]> = [['blk.0.attn_q.weight', [64, 128]], ['blk.0.attn_v.weight', [64, 32]], ['blk.0.ffn_up.weight', [64, 256]]]
const roots: string[] = []
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }) })

/** A model folder: the weights file (a GGUF header with BASE_TENSORS), its `adapters/` and, given, a registry. */
function folder(): { dir: string; model: string; bytes: number } {
  const dir = mkdtempSync(join(tmpdir(), 'cynco-registry-'))
  roots.push(dir)
  mkdirSync(join(dir, 'adapters'))
  const body = ggufTableBytes([['general.architecture', GGUF_TYPE.STRING, ARCH], ['general.type', GGUF_TYPE.STRING, 'model']], BASE_TENSORS)
  writeFileSync(join(dir, 'Model-Q4_K_M.gguf'), body)
  return { dir, model: join(dir, 'Model-Q4_K_M.gguf'), bytes: body.length }
}
/** An adapter file; answers its SHA-256. */
function adapter(dir: string, name: string, tensors: Array<[string, number[]]>, header = loraHeader(ARCH)): string {
  const body = ggufTableBytes(header, tensors)
  writeFileSync(join(dir, 'adapters', name), body)
  return createHash('sha256').update(body).digest('hex')
}
const QV: Array<[string, number[]]> = [['blk.0.attn_q.weight.lora_a', [64, 8]], ['blk.0.attn_q.weight.lora_b', [8, 128]], ['blk.0.attn_v.weight.lora_a', [64, 8]], ['blk.0.attn_v.weight.lora_b', [8, 32]]]
function registry(dir: string, f: { bytes: number }, adapters: unknown[], base: Record<string, unknown> = {}): void {
  writeFileSync(join(dir, ADAPTERS_FILE), stringify({ version: 1, base: { id: 'qwen4-35b-a3b-uncensored@rev1/Q4_K_M', revision: 'rev1', weights_file: 'Model-Q4_K_M.gguf', weights_bytes: f.bytes, ...base }, adapters }))
}
const planned = (p: AdapterPlan) => { if (p.state !== 'planned') throw new Error(`expected planned, got ${JSON.stringify(p)}`); return p.registry }

describe('the switch', () => {
  it('off by default: nothing is read, not even a registry that is there', async () => {
    const f = folder()
    writeFileSync(join(f.dir, ADAPTERS_FILE), 'this: [is not read')
    expect(await planAdapters(f.model, { env: {} })).toEqual({ state: 'off' })
    expect(await planAdapters(f.model, { env: { LOCALCODE_LLAMA_ADAPTERS: 'true' } })).toEqual({ state: 'off' })
    expect(plannedAdapterPaths({ state: 'off' })).toBeUndefined()
    expect(plannedAdapterPaths(undefined)).toBeUndefined()
  })

  it('on, with no registry beside the model: none, and why', async () => {
    const f = folder()
    expect(await planAdapters(f.model, { env: ON })).toEqual({ state: 'none', why: `no ${ADAPTERS_FILE} beside the model` })
  })
})

describe('a registry that is used', () => {
  it('two adapters for this weights file: each with its file, scale and size, in the registry\'s order', async () => {
    const f = folder()
    const a = adapter(f.dir, 'borin-v1.gguf', QV)
    const b = adapter(f.dir, 'lyra-v1.gguf', [['blk.0.ffn_up.weight.lora_a', [64, 4]], ['blk.0.ffn_up.weight.lora_b', [4, 256]]])
    registry(f.dir, f, [{ key: 'borin.v1', file: 'adapters/borin-v1.gguf', sha256: a, scale: 0.8 }, { key: 'lyra.v1', file: 'adapters\\lyra-v1.gguf', sha256: b.toUpperCase(), scale: 0.75 }])
    const plan = await planAdapters(f.model, { env: ON })
    const r = planned(plan)
    expect(r.baseId).toBe('qwen4-35b-a3b-uncensored@rev1/Q4_K_M')
    expect(r.fingerprint).toMatch(/^[0-9a-f]{16}$/)
    expect(r.rejected).toEqual([])
    expect(r.entries.map(e => [e.key, e.scale, e.path])).toEqual([['borin.v1', 0.8, join(f.dir, 'adapters', 'borin-v1.gguf')], ['lyra.v1', 0.75, join(f.dir, 'adapters', 'lyra-v1.gguf')]])
    expect(plannedAdapterPaths(plan)).toEqual([join(f.dir, 'adapters', 'borin-v1.gguf'), join(f.dir, 'adapters', 'lyra-v1.gguf')])
    const line = describeAdapterPlan(plan)
    expect(line).toContain('borin.v1 (scale 0.8), lyra.v1 (scale 0.75)')
    expect(line).not.toContain(f.dir)
  })
})

describe('a registry that is refused as a whole, and the ordinary launch kept', () => {
  const cases: Array<[string, (d: string, f: { bytes: number }, sha: string) => void, RegExp]> = [
    ['not YAML', d => writeFileSync(join(d, ADAPTERS_FILE), 'version: [1'), /not valid YAML/],
    ['an unknown key at the top', (d, f, s) => writeFileSync(join(d, ADAPTERS_FILE), stringify({ version: 1, base: { id: 'x', revision: 'r', weights_file: 'Model-Q4_K_M.gguf', weights_bytes: f.bytes }, adapters: [], defaults: {} })), /unknown key "defaults"/],
    ['an unknown key in an entry', (d, f, s) => registry(d, f, [{ key: 'a.v1', file: 'adapters/a.gguf', sha256: s, scale: 1, url: 'http://x' }]), /unknown key "url"/],
    ['another version', d => writeFileSync(join(d, ADAPTERS_FILE), 'version: 2\n'), /version is 2/],
    ['another weights file', (d, f, s) => registry(d, f, [], { weights_file: 'Model-Q8_0.gguf' }), /qualified for Model-Q8_0\.gguf/],
    ['the same file name with another size', (d, f, s) => registry(d, f, [], { weights_bytes: f.bytes + 1 }), /this launch serves Model-Q4_K_M\.gguf of \d+ bytes/],
    ['a base id that is not one', (d, f, s) => registry(d, f, [], { id: 'a b' }), /base\.id/],
    ['a key used twice', (d, f, s) => registry(d, f, [{ key: 'a.v1', file: 'adapters/a.gguf', sha256: s, scale: 1 }, { key: 'a.v1', file: 'adapters/b.gguf', sha256: s, scale: 1 }]), /a\.v1 is registered twice/],
    ['two keys for one file', (d, f, s) => registry(d, f, [{ key: 'a.v1', file: 'adapters/a.gguf', sha256: s, scale: 1 }, { key: 'b.v1', file: 'adapters\\a.gguf', sha256: s, scale: 1 }]), /b\.v1 and a\.v1 name one file/],
    ['a key with no version', (d, f, s) => registry(d, f, [{ key: 'borin', file: 'adapters/a.gguf', sha256: s, scale: 1 }]), /versioned key/],
    ['a scale of zero', (d, f, s) => registry(d, f, [{ key: 'a.v1', file: 'adapters/a.gguf', sha256: s, scale: 0 }]), /scale must be/],
    ['a scale above 2', (d, f, s) => registry(d, f, [{ key: 'a.v1', file: 'adapters/a.gguf', sha256: s, scale: 2.5 }]), /scale must be/],
    ['a scale that is not finite', (d, f, s) => writeFileSync(join(d, ADAPTERS_FILE), `version: 1\nbase: {id: x, revision: r, weights_file: Model-Q4_K_M.gguf, weights_bytes: ${f.bytes}}\nadapters: [{key: a.v1, file: adapters/a.gguf, sha256: ${s}, scale: .nan}]\n`), /scale must be/],
    ['a scale written as text', (d, f, s) => registry(d, f, [{ key: 'a.v1', file: 'adapters/a.gguf', sha256: s, scale: '0.8' }]), /scale must be/],
    ['a sha256 that is not one', (d, f, s) => registry(d, f, [{ key: 'a.v1', file: 'adapters/a.gguf', sha256: 'abc', scale: 1 }]), /sha256/],
    ['more than sixteen adapters', (d, f, s) => registry(d, f, Array.from({ length: 17 }, (_, i) => ({ key: `a${i}.v1`, file: `adapters/a${i}.gguf`, sha256: s, scale: 1 }))), /at most 16/],
  ]
  for (const [name, write, why] of cases) {
    it(name, async () => {
      const f = folder()
      write(f.dir, f, adapter(f.dir, 'a.gguf', QV))
      const plan = await planAdapters(f.model, { env: ON })
      expect(plan.state).toBe('invalid')
      expect((plan as { why: string }).why).toMatch(why)
      expect(plannedAdapterPaths(plan)).toBeUndefined()
    })
  }

  for (const [file, why] of [
    ['C:/models/a.gguf', /colon|relative/], ['/tmp/a.gguf', /relative/], ['../a.gguf', /"\.\."/], ['adapters/../a.gguf', /"\.\."/],
    ['other/a.gguf', /not under adapters/], ['adapters/a.bin', /not a \.gguf/], ['adapters/a,b.gguf', /comma/], ['adapters/ a.gguf', /space|empty/],
    ['adapters/', /empty/], ['adapters', /not under adapters/], ['adapters/a.gguf:stream', /colon/], ['\\\\server\\share\\a.gguf', /relative|empty/],
  ] as const) {
    it(`a file named ${JSON.stringify(file)}`, async () => {
      const f = folder()
      registry(f.dir, f, [{ key: 'a.v1', file, sha256: adapter(f.dir, 'a.gguf', QV), scale: 1 }])
      const plan = await planAdapters(f.model, { env: ON })
      expect(plan.state).toBe('invalid')
      expect((plan as { why: string }).why).toMatch(why)
    })
  }
})

describe('a file that is refused on its own: the others are loaded', () => {
  async function withOne(write: (dir: string) => { file: string; sha256: string }): Promise<{ key: string; why: string }> {
    const f = folder()
    const good = adapter(f.dir, 'good.gguf', QV)
    const bad = write(f.dir)
    registry(f.dir, f, [{ key: 'good.v1', file: 'adapters/good.gguf', sha256: good, scale: 1 }, { key: 'bad.v1', ...bad, scale: 1 }])
    const r = planned(await planAdapters(f.model, { env: ON }))
    expect(r.entries.map(e => e.key)).toEqual(['good.v1'])
    expect(r.rejected).toHaveLength(1)
    return r.rejected[0]
  }

  const cases: Array<[string, (d: string) => { file: string; sha256: string }, RegExp]> = [
    ['a file that is not there', () => ({ file: 'adapters/gone.gguf', sha256: 'a'.repeat(64) }), /does not exist/],
    ['a file that is not the one the registry names', d => ({ file: 'adapters/x.gguf', sha256: (adapter(d, 'x.gguf', QV), 'b'.repeat(64)) }), /SHA-256 differs/],
    ['a file that is not GGUF', d => { writeFileSync(join(d, 'adapters', 'x.gguf'), 'safetensors'); return { file: 'adapters/x.gguf', sha256: createHash('sha256').update('safetensors').digest('hex') } }, /cannot be read as GGUF/],
    ['a whole model, not an adapter', d => ({ file: 'adapters/x.gguf', sha256: adapter(d, 'x.gguf', QV, loraHeader(ARCH, { type: 'model' })) }), /does not say it is an adapter/],
    ['a control vector, not a LoRA', d => ({ file: 'adapters/x.gguf', sha256: adapter(d, 'x.gguf', QV, loraHeader(ARCH, { adapterType: 'control_vector' })) }), /not a LoRA adapter/],
    ['an adapter for another architecture', d => ({ file: 'adapters/x.gguf', sha256: adapter(d, 'x.gguf', QV, loraHeader('qwen35')) }), /architecture "qwen35"/],
    ['a tensor the model does not have (a fused one, say)', d => ({ file: 'adapters/x.gguf', sha256: adapter(d, 'x.gguf', [['blk.0.attn_qkv.weight.lora_a', [64, 8]], ['blk.0.attn_qkv.weight.lora_b', [8, 192]]]) }), /blk\.0\.attn_qkv\.weight, which the model does not have/],
    ['shapes that do not fit', d => ({ file: 'adapters/x.gguf', sha256: adapter(d, 'x.gguf', [['blk.0.attn_q.weight.lora_a', [32, 8]], ['blk.0.attn_q.weight.lora_b', [8, 128]]]) }), /do not fit the model's 64x128/],
    ['half a pair', d => ({ file: 'adapters/x.gguf', sha256: adapter(d, 'x.gguf', [['blk.0.attn_q.weight.lora_a', [64, 8]]]) }), /only one half/],
    ['no tensor at all', d => ({ file: 'adapters/x.gguf', sha256: adapter(d, 'x.gguf', []) }), /changes no tensor/],
  ]
  for (const [name, write, why] of cases) {
    it(name, async () => {
      const refused = await withOne(write)
      expect(refused.key).toBe('bad.v1')
      expect(refused.why).toMatch(why)
    })
  }

  it.runIf(process.platform === 'win32')('an adapters folder that is a junction to somewhere else', async () => {
    const f = folder()
    const elsewhere = mkdtempSync(join(tmpdir(), 'cynco-registry-elsewhere-'))
    roots.push(elsewhere)
    rmSync(join(f.dir, 'adapters'), { recursive: true })
    symlinkSync(elsewhere, join(f.dir, 'adapters'), 'junction')
    const sha = createHash('sha256').update(ggufTableBytes(loraHeader(ARCH), QV)).digest('hex')
    writeFileSync(join(elsewhere, 'a.gguf'), ggufTableBytes(loraHeader(ARCH), QV))
    registry(f.dir, f, [{ key: 'a.v1', file: 'adapters/a.gguf', sha256: sha, scale: 1 }])
    const r = planned(await planAdapters(f.model, { env: ON }))
    expect(r.entries).toEqual([])
    expect(r.rejected[0].why).toMatch(/adapters folder is a link/)
    rmSync(join(f.dir, 'adapters')) // the junction itself, never its target's files
  })
})

describe('the fit of an adapter to the model, on its own', () => {
  it('reads both files\' tables as the registry does', () => {
    const f = folder()
    adapter(f.dir, 'a.gguf', QV)
    expect(adapterFitProblem(readGgufTensors(join(f.dir, 'adapters', 'a.gguf')), readGgufTensors(f.model))).toBeNull()
  })
})

describe('what the review of 2026-12-20 found', () => {
  it('an adapter on an expert tensor (three dimensions) is refused, not loaded on trust', () => {
    const base = { kv: new Map<string, string | number | boolean>([['general.architecture', ARCH]]), tensors: new Map([['blk.0.ffn_up_exps.weight', [64, 32, 8]]]) }
    const lora = { kv: new Map<string, string | number | boolean>([['general.architecture', ARCH], ['general.type', 'adapter'], ['adapter.type', 'lora']]), tensors: new Map([['blk.0.ffn_up_exps.weight.lora_a', [64, 4]], ['blk.0.ffn_up_exps.weight.lora_b', [4, 32]]]) }
    expect(adapterFitProblem(lora, base)).toMatch(/not two-dimensional \(64x32x8 in the model\)/)
  })

  it('a comma anywhere in the model\'s folder: refused, since llama-server would split the --lora value', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'cynco-registry-comma-'))
    roots.push(parent)
    const dir = join(parent, 'models,x')
    mkdirSync(join(dir, 'adapters'), { recursive: true })
    const body = ggufTableBytes([['general.architecture', GGUF_TYPE.STRING, ARCH]], BASE_TENSORS)
    writeFileSync(join(dir, 'Model-Q4_K_M.gguf'), body)
    registry(dir, { bytes: body.length }, [{ key: 'a.v1', file: 'adapters/a.gguf', sha256: adapter(dir, 'a.gguf', QV), scale: 1 }])
    const plan = await planAdapters(join(dir, 'Model-Q4_K_M.gguf'), { env: ON })
    expect(plan).toMatchObject({ state: 'invalid', why: expect.stringMatching(/comma in its path/) })
  })

  it('a corrupt header that asks for a huge value is refused at once, never buffered', async () => {
    const f = folder()
    const head = Buffer.alloc(24 + 8)
    head.write('GGUF', 0, 'ascii'); head.writeUInt32LE(3, 4); head.writeBigUInt64LE(0n, 8); head.writeBigUInt64LE(1n, 16)
    head.writeBigUInt64LE(2n ** 40n, 24) // the first key's length
    const body = Buffer.concat([head, Buffer.alloc(1024)])
    writeFileSync(join(f.dir, 'adapters', 'x.gguf'), body)
    registry(f.dir, f, [{ key: 'x.v1', file: 'adapters/x.gguf', sha256: createHash('sha256').update(body).digest('hex'), scale: 1 }])
    const t0 = performance.now()
    const r = planned(await planAdapters(f.model, { env: ON }))
    expect(performance.now() - t0).toBeLessThan(2000)
    expect(r.rejected[0].why).toMatch(/cannot be read as GGUF \(gguf: a value of 1099511627776 bytes/)
  })

  it('a file that cannot be read is said by its code, never by its full path', async () => {
    const f = folder()
    registry(f.dir, f, [{ key: 'a.v1', file: 'adapters/a.gguf', sha256: adapter(f.dir, 'a.gguf', QV), scale: 1 }])
    const secret = join(f.dir, 'secret-folder', 'm.gguf')
    const plan = await planAdapters(f.model, { env: ON, readTensors: (p) => { if (p === f.model) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${secret}'`), { code: 'ENOENT' }); return readGgufTensors(p) } })
    expect(plan).toEqual({ state: 'invalid', why: "the model's own header cannot be read (ENOENT)" })
    expect(JSON.stringify(plan)).not.toContain('secret-folder')
  })
})
