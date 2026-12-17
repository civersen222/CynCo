import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import {
  attentionFromMemory, mergeMemory, nextContext, qualificationFor, qualificationPath, templateRaises,
  unmeasuredVerdict, writeQualification, type MemoryRow, type QualificationRecord,
} from '../../llama/qualification.js'
import { launchShape, launchShapeOfArgs, measuredAttentionFor, qualificationBuild, sameShape, shapeText } from '../../llama/qualification.js'
import { LLAMA_CPP_BUILD } from '../../llama/binaryManager.js'
import type { CheckpointCostModel } from '../../llama/checkpointCost.js'

const REC = (over = {}) => ({ schema: 1, model: 'qwen4-35b-a3b', build: 'b12973', serverVersion: 'version: 1.1.0-dev (build 12973, commit 59b716523)',
  weightsFile: 'Qwen4-35B-A3B-Q4_K_M.gguf', weightsBytes: 36007915136, at: '2026-12-05T10:00:00.000Z', commit: '52894bc6', profile: 'qwen4', contexts: [262144], launch: [],
  template: { raises: [] }, toolcalls: { requests: 24, pass: 24, drop: 0, other: 0, error: 0 }, agentic: { turns: 12, sessions: 2, misses: 0, ttftSlopeMsPer1k: 10, decodeTps: 90 },
  speed: [], memory: [], attentionBytesPerToken: null, checkpoint: { baseMib: 61.2, kibPerToken: 2.01, headerBaseMib: 61.41, headerKibPerToken: 2 }, sideQuery: { chars: 800 }, draft: null, ...over }) as QualificationRecord
const SERVED = { model: 'qwen4-35b-a3b', build: 'b12973', weightsFile: 'Qwen4-35B-A3B-Q4_K_M.gguf', weightsBytes: 36007915136 }
const row = (ctx: number, onCardMib: number, cardFreeAfterMib: number): MemoryRow => ({ ctx, cardFreeBeforeMib: 30390, cardFreeAfterMib, onCardMib, sharedMib: 0, ramPrivateMib: 15000, ramWorkingSetMib: 16000 })

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'qualification-')) })
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

it('one file a model and build', () => {
  expect(qualificationPath('H', 'qwen4-35b-a3b', 'b12973')).toBe(join('H', 'qualified', 'qwen4-35b-a3b@b12973.json'))
})
it('what was written is what is found, for this file on this build', () => {
  const path = writeQualification(home, REC())
  expect(readdirSync(dirname(path))).toEqual(['qwen4-35b-a3b@b12973.json'])
  expect(qualificationFor(home, SERVED)).toEqual({ record: REC() })
})
it.each([
  ['no file', () => {}, /no record at .*qwen4-35b-a3b@b12973\.json/],
  ['another weights file', () => writeQualification(home, REC({ weightsBytes: 1 })), /is for Qwen4-35B-A3B-Q4_K_M\.gguf of 1 bytes; this file is 36007915136 bytes/],
  ['not JSON', () => { mkdirSync(join(home, 'qualified'), { recursive: true }); writeFileSync(qualificationPath(home, SERVED.model, SERVED.build), '{') }, /cannot be read \((?!it )/],
  ['a newer schema', () => writeQualification(home, REC({ schema: 2 as any })), /cannot be read/],
  ['JSON null', () => { mkdirSync(join(home, 'qualified'), { recursive: true }); writeFileSync(qualificationPath(home, SERVED.model, SERVED.build), 'null') }, /cannot be read/],
  ['another build named inside', () => writeQualification(home, REC({ build: 'b9529' })) && renameSync(qualificationPath(home, SERVED.model, 'b9529'), qualificationPath(home, SERVED.model, SERVED.build)), /names qwen4-35b-a3b on b9529/],
  ['another weights file name', () => writeQualification(home, REC({ weightsFile: 'other.gguf' })), /is for other\.gguf of 36007915136 bytes; this file is Qwen4-35B-A3B-Q4_K_M\.gguf/],
])('%s is a missing record with its reason', (_n, arrange, why) => {
  arrange()
  expect(qualificationFor(home, SERVED)).toEqual({ missing: expect.stringMatching(why) })
})
it('the rule: a contained run is refused with the command, a chat is told, a measured model says nothing', () => {
  const o = { model: 'qwen4-35b-a3b', build: 'b12973', profile: 'qwen4' }
  expect(unmeasuredVerdict({ ...o, found: { record: REC() }, contained: true })).toEqual({ kind: 'ok' })
  const refused = unmeasuredVerdict({ ...o, found: { missing: 'no record at X' }, contained: true })
  expect(refused.kind === 'refuse' && refused.message).toMatch(/^model 'qwen4-35b-a3b' has no qualification record for llama\.cpp build b12973 on this PC \(no record at X\), and an unattended run does not start on a model that was not measured here\./)
  expect(refused.kind === 'refuse' && refused.message).toContain('bun --no-install scripts/cynco-qualify.mjs qwen4')
  const told = unmeasuredVerdict({ ...o, found: { missing: 'no record at X' }, contained: false })
  expect(told.kind === 'notice' && told.message).toMatch(/has not been measured on this PC on llama\.cpp build b12973/)
})
it('memory rows are kept a context, across passes of the same file; two give the measured attention memory', () => {
  const first = REC({ memory: [row(262144, 24000, 6390)] })
  const rows = mergeMemory(first, row(524288, 25280, 5110), 36007915136)
  expect(rows.map(r => r.ctx)).toEqual([262144, 524288])
  expect(attentionFromMemory(rows)).toBe(5120)
  expect(attentionFromMemory([row(262144, 24000, 6390)])).toBeNull()
  expect(mergeMemory(first, row(262144, 24100, 6290), 36007915136)).toHaveLength(1)
  expect(mergeMemory(first, row(524288, 25280, 5110), 1).map(r => r.ctx)).toEqual([524288])
  expect(mergeMemory(null, row(524288, 25280, 5110), 1).map(r => r.ctx)).toEqual([524288])
})
it('templateRaises lists each raise_exception with the condition above it', () => {
  const t = "{%- if enable_thinking is false and reasoning_effort != 'off' %}\n{{- raise_exception('Conflicting thinking settings') }}\n{%- endif %}\n{%- if not messages %}{{ raise_exception(\"No messages provided\") }}{%- endif %}"
  expect(templateRaises(t)).toEqual([
    { message: 'Conflicting thinking settings', condition: "enable_thinking is false and reasoning_effort != 'off'" },
    { message: 'No messages provided', condition: 'not messages' },
  ])
  expect(templateRaises('{{ tools }}')).toEqual([])
})
it('templateRaises keeps a message with an escaped quote of either kind whole, as the template writes it (final fix wave of slice M2, item 19)', () => {
  const t = "{%- if tools and enable_thinking %}{{ raise_exception('Can\\'t mix tools and thinking') }}{%- endif %}\n" +
    '{%- if not messages %}{{ raise_exception("Say \\"hello\\" first") }}{%- endif %}'
  expect(templateRaises(t)).toEqual([
    { message: "Can\\'t mix tools and thinking", condition: 'tools and enable_thinking' },
    { message: 'Say \\"hello\\" first', condition: 'not messages' },
  ])
})
describe('nextContext', () => {
  const base = { weightsOnCardMib: 22141, headerBytesPerToken: 5120, contextNative: 1048576, hostTotalMib: 65536, hostBytesMib: 13428,
    cost: { baseMib: 61.41, kibPerToken: 2, source: 'gguf', detail: '', globalLayers: 10, localLayers: 0, ssmLayers: 30 } as CheckpointCostModel }
  it('one load: everything above the weights is counted as context, so the step is one doubling', () => {
    expect(nextContext({ ...base, rows: [row(262144, 24000, 6390)] })).toMatchObject({ ctx: 524288, ctxCheckpoints: 32, bytesPerToken: 7436 })
  })
  it('two loads: the measured slope reaches the native context, with the checkpoints that host memory allows', () => {
    expect(nextContext({ ...base, rows: [row(262144, 24000, 6390), row(524288, 25280, 5110)] })).toMatchObject({ ctx: 1048576, ctxCheckpoints: 16, bytesPerToken: 5120 })
  })
  it('no room, or already native: stay, with the reason', () => {
    expect(nextContext({ ...base, rows: [row(262144, 28900, 1500)] })).toEqual({ stay: expect.stringMatching(/does not fit/) })
    expect(nextContext({ ...base, rows: [row(1048576, 27800, 2500)] })).toEqual({ stay: expect.stringMatching(/native context/) })
  })
})

it('memory rows come back ascending whatever order the passes ran in', () => {
  const first = REC({ memory: [row(524288, 25280, 5110)] })
  expect(mergeMemory(first, row(262144, 24000, 6390), 36007915136).map(r => r.ctx)).toEqual([262144, 524288])
})
it('attention memory counts shared memory, ignores rows without an on-card figure, and is null for a slope of zero or less', () => {
  const shared = (ctx: number, onCardMib: number, sharedMib: number): MemoryRow => ({ ...row(ctx, onCardMib, 5000), sharedMib })
  expect(attentionFromMemory([shared(262144, 24000, 100), shared(524288, 24000, 1380)])).toBe(5120)
  expect(attentionFromMemory([row(262144, 24000, 6390), { ...row(524288, 25280, 5110), onCardMib: null }])).toBeNull()
  expect(attentionFromMemory([row(262144, 25280, 5110), row(524288, 24000, 6390)])).toBeNull()
  expect(attentionFromMemory([row(262144, 24000, 6390), row(524288, 24000, 6390)])).toBeNull()
})
it('nextContext never estimates below the header bytes per token', () => {
  const cost = { baseMib: 61.41, kibPerToken: 2, source: 'gguf', detail: '', globalLayers: 10, localLayers: 0, ssmLayers: 30 } as CheckpointCostModel
  expect(nextContext({ rows: [row(262144, 22500, 6390)], weightsOnCardMib: 22141, headerBytesPerToken: 5120, contextNative: 1048576,
    hostTotalMib: 65536, hostBytesMib: 13428, cost })).toMatchObject({ bytesPerToken: 5120 })
})

describe('a record with a broken inner shape is no record', () => {
  const put = (rec: unknown) => { mkdirSync(join(home, 'qualified'), { recursive: true }); writeFileSync(qualificationPath(home, SERVED.model, SERVED.build), JSON.stringify(rec)) }
  const without = (key: string) => { const r: any = { ...REC() }; delete r[key]; return r }
  it.each([
    ['memory missing', () => without('memory'), /cannot be read \(its memory is not a list\)/],
    ['memory not an array', () => REC({ memory: {} }), /cannot be read \(its memory is not a list\)/],
    ['a memory row without ctx', () => REC({ memory: [{ cardFreeBeforeMib: 1 }] as any }), /cannot be read \(a row of its memory has no numeric ctx\)/],
    ['checkpoint missing a number', () => REC({ checkpoint: { baseMib: 61.2, kibPerToken: 2.01, headerBaseMib: 61.41 } as any }), /cannot be read \(its checkpoint\.headerKibPerToken is not a number\)/],
    ['attentionBytesPerToken a string', () => REC({ attentionBytesPerToken: '5120' as any }), /cannot be read \(its attentionBytesPerToken is not a number or null\)/],
    ['contexts not an array', () => REC({ contexts: 262144 as any }), /cannot be read \(its contexts is not a list of numbers\)/],
    ['template missing', () => without('template'), /cannot be read \(its template\.raises is not a list\)/],
    ['toolcalls missing', () => without('toolcalls'), /cannot be read \(its toolcalls is not an object\)/],
  ])('%s is a missing record naming the field', (_n, make, why) => {
    put(make())
    expect(qualificationFor(home, SERVED)).toEqual({ missing: expect.stringMatching(why) })
  })
  it('a complete record, with rows and a null attention figure, still reads as a record', () => {
    const rec = REC({ memory: [row(262144, 24000, 6390)], attentionBytesPerToken: null, speed: [{ promptTokens: 1000, tokPerSec: 90 }], draft: { n: 1 } })
    put(rec)
    expect(qualificationFor(home, SERVED)).toEqual({ record: rec })
  })
})
describe('nextContext, the branches left', () => {
  const cost = { baseMib: 61.41, kibPerToken: 2, source: 'gguf', detail: '', globalLayers: 10, localLayers: 0, ssmLayers: 30 } as CheckpointCostModel
  const base = { weightsOnCardMib: 22141, headerBytesPerToken: 5120, contextNative: 1048576, hostTotalMib: 65536, hostBytesMib: 13428, cost }
  it('no rows: stay, naming that nothing is measured', () => {
    expect(nextContext({ ...base, rows: [] })).toEqual({ stay: expect.stringMatching(/no memory row is measured/) })
  })
  it('host memory that allows only 8 checkpoints gives 8', () => {
    expect(nextContext({ ...base, hostTotalMib: 45000, rows: [row(262144, 24000, 6390), row(524288, 25280, 5110)] }))
      .toMatchObject({ ctx: 1048576, ctxCheckpoints: 8 })
  })
  it('host memory read as a fraction of a MiB is said in whole MiB, in a stay and in a step', () => {
    // The G1 sitting of 2026-12-05 said "host memory is 65080.36328125 MiB": the PC's RAM is not a whole number of MiB.
    const fraction = { ...base, hostTotalMib: 65080.36328125, hostBytesMib: 13428.4 }
    const stay = nextContext({ ...fraction, rows: [row(262144, 28900, 1500)] })
    expect(stay).toEqual({ stay: expect.stringContaining('host memory is 65080 MiB with 13428 MiB of the model') })
    const step = nextContext({ ...fraction, rows: [row(262144, 24000, 6390), row(524288, 25280, 5110)] })
    expect(step).toMatchObject({ why: expect.stringContaining('beside 13428 MiB of the model and 8192 MiB kept free, of 65080 MiB') })
  })
})

describe('a memory row carries the shape of its launch (final fix wave, I5)', () => {
  const PLAIN = launchShape({})
  const MTP = launchShape({ specType: 'draft-mtp', shards: ['C:/m/mtp-Qwen4-35B-A3B-Q4_K_M.gguf'] })
  const Q8 = launchShape({ cacheTypeK: 'q8_0', cacheTypeV: 'q8_0' })
  const shaped = (ctx: number, onCardMib: number, shape = PLAIN): MemoryRow => ({ ...row(ctx, onCardMib, 5000), shape })
  it('a shape is read from a launch\'s arguments: absent cache types are f16, an absent spec type is none, shards by file name', () => {
    expect(launchShapeOfArgs(['--model', 'C:/m/w.gguf', '--ctx-size', '262144'])).toEqual({ cacheTypeK: 'f16', cacheTypeV: 'f16', specType: 'none', shards: [] })
    expect(launchShapeOfArgs(['B', '--cache-type-k', 'q8_0', '--cache-type-v', 'q4_0', '--spec-type', 'draft-mtp', '--shard', 'C:/m/a.gguf,C:/m/b.gguf']))
      .toEqual({ cacheTypeK: 'q8_0', cacheTypeV: 'q4_0', specType: 'draft-mtp', shards: ['a.gguf', 'b.gguf'] })
    expect(launchShape({ cacheTypeK: 'f16', shards: ['mtp-Qwen4-35B-A3B-Q4_K_M.gguf'] })).toEqual(launchShapeOfArgs(['--shard', 'C:/m/mtp-Qwen4-35B-A3B-Q4_K_M.gguf']))
    expect(shapeText(MTP)).toBe('cache f16/f16, spec type draft-mtp, shards mtp-Qwen4-35B-A3B-Q4_K_M.gguf')
  })
  it('a launch with a vision file is a shape of its own, and one without reads as every earlier record does', () => {
    const SEES = launchShape({ specType: 'draft-mtp', vision: 'C:/m/mmproj-BF16.gguf' })
    expect(SEES).toEqual(launchShapeOfArgs(['--spec-type', 'draft-mtp', '--mmproj', 'C:/m/mmproj-BF16.gguf', '--image-max-tokens', '4096']))
    expect(sameShape(SEES, launchShape({ specType: 'draft-mtp' }))).toBe(false)
    expect('vision' in launchShape({})).toBe(false)
    expect(shapeText(SEES)).toBe('cache f16/f16, spec type draft-mtp, shards none, vision mmproj-BF16.gguf')
    expect(attentionFromMemory([shaped(262144, 24000), shaped(524288, 26680, SEES)])).toBeNull()
  })
  it('mergeMemory keeps only the earlier rows of the same shape', () => {
    const first = REC({ memory: [shaped(262144, 24000), shaped(524288, 25280)] })
    expect(mergeMemory(first, shaped(262144, 25400, MTP), 36007915136)).toEqual([shaped(262144, 25400, MTP)])
    expect(mergeMemory(first, shaped(1048576, 27840), 36007915136).map(r => r.ctx)).toEqual([262144, 524288, 1048576])
    // A row written before rows kept a shape is of another shape than a row that has one.
    expect(mergeMemory(REC({ memory: [row(524288, 25280, 5110)] }), shaped(262144, 24000), 36007915136).map(r => r.ctx)).toEqual([262144])
  })
  it('attentionFromMemory never pairs rows of two shapes', () => {
    expect(attentionFromMemory([shaped(262144, 24000), shaped(524288, 25280)])).toBe(5120)
    expect(attentionFromMemory([shaped(262144, 24000), shaped(524288, 26680, MTP)])).toBeNull()
    expect(attentionFromMemory([shaped(262144, 24000, Q8), shaped(524288, 25280)])).toBeNull()
  })
  it('the measured figure is used only for a launch of the shape it was measured on', () => {
    const rec = REC({ memory: [shaped(262144, 24000), shaped(524288, 25280)], attentionBytesPerToken: 5120, launch: ['B', '--ctx-size', '524288'] })
    expect(measuredAttentionFor(rec, PLAIN)).toEqual({ bytesPerToken: 5120 })
    expect(measuredAttentionFor(rec, MTP)).toEqual({ bytesPerToken: null, why: `it was measured on a launch of cache f16/f16, spec type none, shards none, and this launch is of ${shapeText(MTP)}` })
    expect(measuredAttentionFor(rec, Q8).why).toMatch(/this launch is of cache q8_0\/q8_0/)
    // The record's own launch is held to the shape too, rows or none.
    expect(measuredAttentionFor(REC({ attentionBytesPerToken: 5120, launch: ['B', '--spec-type', 'draft-mtp'] }), PLAIN).why).toMatch(/measured on a launch of cache f16\/f16, spec type draft-mtp/)
    expect(measuredAttentionFor(REC({ memory: [shaped(262144, 24000)], attentionBytesPerToken: null }), PLAIN)).toEqual({ bytesPerToken: null })
  })
  it('a record written before rows kept their shape reads, and gives no measured figure', () => {
    const old = REC({ memory: [row(262144, 24000, 6390), row(524288, 25280, 5110)], attentionBytesPerToken: 5120 })
    writeQualification(home, old)
    expect(qualificationFor(home, SERVED)).toEqual({ record: old })
    expect(measuredAttentionFor(old, PLAIN)).toEqual({ bytesPerToken: null, why: 'its memory rows were written before a row kept the shape of its launch' })
  })
  it('a row with a shape its readers cannot use makes the record none; a row with one or without one reads', () => {
    const put = (rec: unknown) => { mkdirSync(join(home, 'qualified'), { recursive: true }); writeFileSync(qualificationPath(home, SERVED.model, SERVED.build), JSON.stringify(rec)) }
    put(REC({ memory: [{ ...row(262144, 24000, 6390), shape: { cacheTypeK: 'f16' } as any }] }))
    expect(qualificationFor(home, SERVED)).toEqual({ missing: expect.stringMatching(/cannot be read \(a row of its memory has a launch shape its readers cannot use\)/) })
    const mixed = REC({ memory: [row(262144, 24000, 6390), shaped(524288, 25280)] })
    put(mixed)
    expect(qualificationFor(home, SERVED)).toEqual({ record: mixed })
  })
  it('the record\'s build is the descriptor\'s llama_build, or the pinned build when it names none', () => {
    expect(qualificationBuild('b12973')).toBe('b12973')
    expect(qualificationBuild(undefined)).toBe(LLAMA_CPP_BUILD)
  })
})
