/**
 * The qualification record: what a described model measured on THIS PC, one
 * file a model and llama.cpp build under `<cyncoHome>/qualified/`. Pure code:
 * the script that measures (`scripts/cynco-qualify.mjs`) writes it and the
 * start-up check reads it. A record that cannot be trusted for the file being
 * served is `missing` with the reason; reading never throws.
 */
import * as fs from 'fs'
import * as path from 'path'
import { LLAMA_CPP_BUILD } from './binaryManager.js'
import { derivedCacheRamMib, type CheckpointCostModel } from './checkpointCost.js'

export const QUALIFIED_DIR = 'qualified'

export type TemplateRaise = { message: string; condition: string }
/**
 * What of a launch changes what the model takes on the card besides its context: the KV cache types (f16 when the
 * launch sets none), the spec type ('none' when it sets none) and the shard files, by name. Two memory rows are paired
 * into a measured attention figure only when their launches had one shape.
 */
export type LaunchShape = { cacheTypeK: string; cacheTypeV: string; specType: string; shards: string[]; /** The vision file's name; absent without one, as in every record written before 2026-12-16. */ vision?: string }
export type MemoryRow = {
  ctx: number; cardFreeBeforeMib: number; cardFreeAfterMib: number
  onCardMib: number | null; sharedMib: number | null
  ramPrivateMib: number | null; ramWorkingSetMib: number | null
  /** The launch the row was measured on; absent in a record written before rows kept it (read as no measured figure). */
  shape?: LaunchShape
}
export type QualificationRecord = {
  schema: 1; model: string; build: string; serverVersion: string
  weightsFile: string; weightsBytes: number
  at: string; commit: string; profile: string
  contexts: number[]
  launch: string[]
  template: { raises: TemplateRaise[] }
  toolcalls: { requests: number; pass: number; drop: number; other: number; error: number }
  agentic: { turns: number; sessions: number; misses: number; ttftSlopeMsPer1k: number; decodeTps: number }
  speed: Array<{ promptTokens: number; tokPerSec: number }>
  memory: MemoryRow[]
  attentionBytesPerToken: number | null
  checkpoint: { baseMib: number; kibPerToken: number; headerBaseMib: number; headerKibPerToken: number }
  sideQuery: { chars: number }
  draft: Record<string, number> | null
}
export type Served = { model: string; build: string; weightsFile: string; weightsBytes: number }

const MIB = 1024 * 1024

export function qualificationPath(home: string, model: string, build: string): string {
  return path.join(home, QUALIFIED_DIR, `${model}@${build}.json`)
}

export function writeQualification(home: string, record: QualificationRecord): string {
  const file = qualificationPath(home, record.model, record.build)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n')
    fs.renameSync(tmp, file)
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }) } catch (cleanup) {
      throw new Error(`could not write ${file}: ${String(err)}; and could not remove ${tmp}: ${String(cleanup)}`)
    }
    throw err
  }
  return file
}

export function qualificationFor(home: string, served: Served): { record: QualificationRecord } | { missing: string } {
  const file = qualificationPath(home, served.model, served.build)
  if (!fs.existsSync(file)) return { missing: `no record at ${file}` }
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    return { missing: `the record at ${file} cannot be read (${err instanceof Error ? err.message : String(err)})` }
  }
  const r = parsed as Partial<QualificationRecord> | null
  if (!r || typeof r !== 'object' || r.schema !== 1) {
    return { missing: `the record at ${file} cannot be read (it is not a schema 1 record)` }
  }
  if (r.model !== served.model || r.build !== served.build) {
    return { missing: `the record at ${file} cannot be read as this model's: it names ${String(r.model)} on ${String(r.build)}` }
  }
  if (typeof r.weightsFile !== 'string' || typeof r.weightsBytes !== 'number') {
    return { missing: `the record at ${file} cannot be read (it names no weights file)` }
  }
  if (r.weightsFile !== served.weightsFile) {
    return { missing: `the record at ${file} is for ${r.weightsFile} of ${r.weightsBytes} bytes; this file is ${served.weightsFile} of ${served.weightsBytes} bytes` }
  }
  if (r.weightsBytes !== served.weightsBytes) {
    return { missing: `the record at ${file} is for ${r.weightsFile} of ${r.weightsBytes} bytes; this file is ${served.weightsBytes} bytes` }
  }
  const broken = brokenShape(r as Record<string, unknown>)
  if (broken) return { missing: `the record at ${file} cannot be read (${broken})` }
  return { record: r as QualificationRecord }
}

export function unmeasuredVerdict(o: {
  found: { record: QualificationRecord } | { missing: string }; contained: boolean
  model: string; build: string; profile: string
}): { kind: 'ok' } | { kind: 'notice'; message: string } | { kind: 'refuse'; message: string } {
  if ('record' in o.found) return { kind: 'ok' }
  if (o.contained) {
    return {
      kind: 'refuse',
      message: `model '${o.model}' has no qualification record for llama.cpp build ${o.build} on this PC (${o.found.missing}), and an unattended run does not start on a model that was not measured here. `
        + `Measure it at a terminal: bun --no-install scripts/cynco-qualify.mjs ${o.profile}`,
    }
  }
  return {
    kind: 'notice',
    message: `model '${o.model}' has not been measured on this PC on llama.cpp build ${o.build} (${o.found.missing}); it is served for this chat, but an unattended run would be refused. `
      + `Measure it with: bun --no-install scripts/cynco-qualify.mjs ${o.profile}`,
  }
}

export function attentionFromMemory(rows: MemoryRow[]): number | null {
  const have = rows.filter(r => r.onCardMib !== null)
  if (have.length < 2) return null
  // Rows of two launch shapes are never paired: a draft layer, other cache types or other shards sit in one and not the other.
  if (have.some(r => !sameShape(r.shape, have[0].shape))) return null
  const lo = have.reduce((a, b) => (b.ctx < a.ctx ? b : a))
  const hi = have.reduce((a, b) => (b.ctx > a.ctx ? b : a))
  if (hi.ctx <= lo.ctx) return null
  const mib = ((hi.onCardMib as number) + (hi.sharedMib ?? 0)) - ((lo.onCardMib as number) + (lo.sharedMib ?? 0))
  const bytes = Math.round(mib * MIB / (hi.ctx - lo.ctx))
  return bytes > 0 ? bytes : null
}

/** The earlier record's rows of this row's launch shape at other contexts, and this row; a row of another shape is dropped. */
export function mergeMemory(prior: QualificationRecord | null, row: MemoryRow, weightsBytes: number): MemoryRow[] {
  const kept = prior && prior.weightsBytes === weightsBytes ? prior.memory.filter(r => sameShape(r.shape, row.shape) && r.ctx !== row.ctx) : []
  return [...kept, row].sort((a, b) => a.ctx - b.ctx)
}

export function templateRaises(template: string): TemplateRaise[] {
  const out: TemplateRaise[] = []
  const tags = [...template.matchAll(/\{%-?\s*(?:if|elif)\s+(.*?)\s*-?%\}/gs)]
  // The message runs to the first quote of its own kind that no backslash escapes; it is kept as the template writes it.
  for (const m of template.matchAll(/raise_exception\(\s*(['"])((?:\\.|(?!\1).)*)\1/gs)) {
    const at = m.index ?? 0
    let condition = ''
    for (const t of tags) {
      if ((t.index ?? 0) < at) condition = t[1].trim()
      else break
    }
    out.push({ message: m[2], condition })
  }
  return out
}

export function nextContext(o: {
  rows: MemoryRow[]; weightsOnCardMib: number; headerBytesPerToken: number; contextNative: number
  hostTotalMib: number; hostBytesMib: number; cost: CheckpointCostModel
}): { ctx: number; ctxCheckpoints: number; bytesPerToken: number; why: string } | { stay: string } {
  if (o.rows.length === 0) return { stay: 'no memory row is measured yet' }
  // The PC's RAM is not a whole number of MiB (65080.36328125 on this one); the texts say whole MiB.
  const hostTotal = Math.round(o.hostTotalMib)
  const hostModel = Math.round(o.hostBytesMib)
  const top = o.rows.reduce((a, b) => (b.ctx > a.ctx ? b : a))
  if (top.ctx >= o.contextNative) return { stay: `the highest measured context ${top.ctx} is already the native context ${o.contextNative}` }
  const measured = attentionFromMemory(o.rows)
  const bytesPerToken = measured ?? Math.max(
    o.headerBytesPerToken,
    Math.round((((top.onCardMib ?? o.weightsOnCardMib) - o.weightsOnCardMib) * MIB) / top.ctx),
  )
  const candidates: number[] = []
  for (let c = o.contextNative; c > top.ctx; c = Math.floor(c / 2)) candidates.push(c)
  for (const c of candidates) {
    const cardNeedMib = ((c - top.ctx) * bytesPerToken) / MIB + 1024
    if (cardNeedMib > top.cardFreeAfterMib) continue
    for (const k of [32, 16, 8]) {
      const cacheMib = derivedCacheRamMib(c, k, o.cost)
      if (cacheMib + o.hostBytesMib + 8192 <= o.hostTotalMib) {
        return {
          ctx: c, ctxCheckpoints: k, bytesPerToken,
          why: `${bytesPerToken} bytes a token (${measured !== null ? 'measured' : 'estimated'}); the card needs ${Math.ceil(cardNeedMib)} MiB of the ${top.cardFreeAfterMib} MiB free after the load at ${top.ctx}; `
            + `${k} checkpoints take ${cacheMib} MiB of host memory beside ${hostModel} MiB of the model and 8192 MiB kept free, of ${hostTotal} MiB`,
        }
      }
    }
  }
  return { stay: `the next context above ${top.ctx} does not fit: at ${bytesPerToken} bytes a token the card has ${top.cardFreeAfterMib} MiB free after the load, and host memory is ${hostTotal} MiB with ${hostModel} MiB of the model` }
}

/** The first field of a record whose inner shape its readers (mergeMemory, the start-up check) cannot use, or null. */
function brokenShape(r: Record<string, unknown>): string | null {
  const isObj = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v)
  const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
  if (!Array.isArray(r.memory)) return 'its memory is not a list'
  if (r.memory.some(m => !isObj(m) || !isNum((m as Record<string, unknown>).ctx))) return 'a row of its memory has no numeric ctx'
  // A row with no shape is a record written before rows kept one: it reads, and gives no measured figure (measuredAttentionFor).
  const isShape = (s: unknown) => isObj(s) && ['cacheTypeK', 'cacheTypeV', 'specType'].every(k => typeof (s as Record<string, unknown>)[k] === 'string')
    && Array.isArray((s as Record<string, unknown>).shards) && ((s as Record<string, unknown>).shards as unknown[]).every(x => typeof x === 'string')
  if (r.memory.some(m => (m as Record<string, unknown>).shape !== undefined && !isShape((m as Record<string, unknown>).shape))) return 'a row of its memory has a launch shape its readers cannot use'
  if (!Array.isArray(r.contexts) || !r.contexts.every(isNum)) return 'its contexts is not a list of numbers'
  if (!isObj(r.checkpoint)) return 'its checkpoint is not an object'
  for (const k of ['baseMib', 'kibPerToken', 'headerBaseMib', 'headerKibPerToken']) {
    if (!isNum((r.checkpoint as Record<string, unknown>)[k])) return `its checkpoint.${k} is not a number`
  }
  if (r.attentionBytesPerToken !== null && !isNum(r.attentionBytesPerToken)) return 'its attentionBytesPerToken is not a number or null'
  if (!Array.isArray(r.launch)) return 'its launch is not a list'
  if (!isObj(r.template) || !Array.isArray((r.template as Record<string, unknown>).raises)) return 'its template.raises is not a list'
  for (const k of ['toolcalls', 'agentic', 'sideQuery']) if (!isObj(r[k])) return `its ${k} is not an object`
  if (!Array.isArray(r.speed)) return 'its speed is not a list'
  return null
}

/** The build a described model's record is for: its descriptor's `llama_build`, or the pinned build when it names none. */
export function qualificationBuild(llamaBuild: string | undefined): string {
  return llamaBuild ?? LLAMA_CPP_BUILD
}

/** A launch's shape from what makes it: no cache type is f16, no spec type is none, a shard is named by its file name. */
export function launchShape(o: { cacheTypeK?: string; cacheTypeV?: string; specType?: string; shards?: string[]; vision?: string }): LaunchShape {
  return {
    cacheTypeK: o.cacheTypeK || 'f16', cacheTypeV: o.cacheTypeV || 'f16', specType: o.specType || 'none',
    shards: (o.shards ?? []).map(s => path.basename(s)),
    ...(o.vision ? { vision: path.basename(o.vision) } : {}),
  }
}

/** The shape of a launch read from its arguments: `ProcessManager.launch()`'s, or a record's `launch`. */
export function launchShapeOfArgs(args: string[]): LaunchShape {
  const after = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined }
  return launchShape({
    cacheTypeK: after('--cache-type-k'), cacheTypeV: after('--cache-type-v'), specType: after('--spec-type'),
    shards: (after('--shard') ?? '').split(',').filter(Boolean), vision: after('--mmproj'),
  })
}

/** One launch shape, or two rows that both carry none. */
export function sameShape(a: LaunchShape | undefined, b: LaunchShape | undefined): boolean {
  const key = (s: LaunchShape | undefined) => (s === undefined ? '' : JSON.stringify([s.cacheTypeK, s.cacheTypeV, s.specType, s.shards, s.vision ?? null]))
  return key(a) === key(b)
}

/** A launch shape in words, for a log line. */
export function shapeText(s: LaunchShape): string {
  return `cache ${s.cacheTypeK}/${s.cacheTypeV}, spec type ${s.specType}, shards ${s.shards.length ? s.shards.join(', ') : 'none'}${s.vision ? `, vision ${s.vision}` : ''}`
}

/**
 * The record's measured attention bytes a token for a launch of `shape`. It is used only when the record's launch and
 * every one of its memory rows had that shape; otherwise `why` says what differs, and the caller uses the header's
 * estimate. A record written before rows kept their shape gives no measured figure. No figure and no `why`: nothing
 * was measured.
 */
export function measuredAttentionFor(record: QualificationRecord, shape: LaunchShape): { bytesPerToken: number | null; why?: string } {
  if (record.attentionBytesPerToken === null) return { bytesPerToken: null }
  if (record.memory.some(r => r.shape === undefined)) {
    return { bytesPerToken: null, why: 'its memory rows were written before a row kept the shape of its launch' }
  }
  const other = record.memory.find(r => !sameShape(r.shape, shape))?.shape ?? launchShapeOfArgs(record.launch)
  if (!sameShape(other, shape)) {
    return { bytesPerToken: null, why: `it was measured on a launch of ${shapeText(other)}, and this launch is of ${shapeText(shape)}` }
  }
  return { bytesPerToken: record.attentionBytesPerToken }
}
