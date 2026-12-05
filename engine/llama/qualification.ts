/**
 * The qualification record: what a described model measured on THIS PC, one
 * file a model and llama.cpp build under `<cyncoHome>/qualified/`. Pure code:
 * the script that measures (`scripts/cynco-qualify.mjs`) writes it and the
 * start-up check reads it. A record that cannot be trusted for the file being
 * served is `missing` with the reason; reading never throws.
 */
import * as fs from 'fs'
import * as path from 'path'
import { derivedCacheRamMib, type CheckpointCostModel } from './checkpointCost.js'

export const QUALIFIED_DIR = 'qualified'

export type TemplateRaise = { message: string; condition: string }
export type MemoryRow = {
  ctx: number; cardFreeBeforeMib: number; cardFreeAfterMib: number
  onCardMib: number | null; sharedMib: number | null
  ramPrivateMib: number | null; ramWorkingSetMib: number | null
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
  const lo = have.reduce((a, b) => (b.ctx < a.ctx ? b : a))
  const hi = have.reduce((a, b) => (b.ctx > a.ctx ? b : a))
  if (hi.ctx <= lo.ctx) return null
  const mib = ((hi.onCardMib as number) + (hi.sharedMib ?? 0)) - ((lo.onCardMib as number) + (lo.sharedMib ?? 0))
  const bytes = Math.round(mib * MIB / (hi.ctx - lo.ctx))
  return bytes > 0 ? bytes : null
}

export function mergeMemory(prior: QualificationRecord | null, row: MemoryRow, weightsBytes: number): MemoryRow[] {
  const kept = prior && prior.weightsBytes === weightsBytes ? prior.memory.filter(r => r.ctx !== row.ctx) : []
  return [...kept, row].sort((a, b) => a.ctx - b.ctx)
}

export function templateRaises(template: string): TemplateRaise[] {
  const out: TemplateRaise[] = []
  const tags = [...template.matchAll(/\{%-?\s*(?:if|elif)\s+(.*?)\s*-?%\}/gs)]
  for (const m of template.matchAll(/raise_exception\(\s*(['"])(.*?)\1/gs)) {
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
            + `${k} checkpoints take ${cacheMib} MiB of host memory beside ${o.hostBytesMib} MiB of the model and 8192 MiB kept free, of ${o.hostTotalMib} MiB`,
        }
      }
    }
  }
  return { stay: `the next context above ${top.ctx} does not fit: at ${bytesPerToken} bytes a token the card has ${top.cardFreeAfterMib} MiB free after the load, and host memory is ${o.hostTotalMib} MiB with ${o.hostBytesMib} MiB of the model` }
}

/** The first field of a record whose inner shape its readers (mergeMemory, the start-up check) cannot use, or null. */
function brokenShape(r: Record<string, unknown>): string | null {
  const isObj = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v)
  const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
  if (!Array.isArray(r.memory)) return 'its memory is not a list'
  if (r.memory.some(m => !isObj(m) || !isNum((m as Record<string, unknown>).ctx))) return 'a row of its memory has no numeric ctx'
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
