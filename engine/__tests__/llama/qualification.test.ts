import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import {
  attentionFromMemory, mergeMemory, nextContext, qualificationFor, qualificationPath, templateRaises,
  unmeasuredVerdict, writeQualification, type MemoryRow, type QualificationRecord,
} from '../../llama/qualification.js'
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
})
