/**
 * What this machine measured of a model file, kept between engine starts:
 * the speed it usually writes at (speedWatch.ts) and, per context size, what
 * it takes on the graphics card (cardUse.ts). One JSON file beside the
 * checkpoint calibration, in `<CynCo home>/llama`, one entry per launch: the
 * model file, or `<file> spec=<type>` for a launch with spec decoding, whose
 * draft takes more of the card and writes at another speed (F285; the process
 * manager names the entry).
 *
 * It is evidence, not configuration: nothing is refused because of it, a file
 * that cannot be read is nothing measured, and deleting it only means the next
 * load and the next tasks are measured afresh (F268).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { CardRecord } from './cardUse.js'

export const MEASURED_FILE = 'measured.json'

export type Measured = {
  /** Tokens a second this model usually writes at here. */
  tokPerSec?: number
  /** Keyed by context size in tokens: the model's card records, newest first (`cardFit`). */
  card?: Record<string, CardRecord[]>
  /** When the entry was last written. */
  at?: string
}
export type MeasuredPatch = { tokPerSec?: number; card?: { ctx: number; records: CardRecord[] } }

type Stored = Record<string, unknown>
const amount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0

function readAll(storeDir: string): Stored {
  try {
    const file = join(storeDir, MEASURED_FILE)
    if (!existsSync(file)) return {}
    const all = JSON.parse(readFileSync(file, 'utf-8'))
    return all && typeof all === 'object' && !Array.isArray(all) ? all as Stored : {}
  } catch { return {} }
}

/** The model's entry with everything that is not a measurement left out. Never throws. */
export function readMeasured(storeDir: string, modelKey: string): Measured {
  const raw = readAll(storeDir)[modelKey] as { tokPerSec?: unknown; card?: unknown; at?: unknown } | undefined
  if (!raw || typeof raw !== 'object') return {}
  const out: Measured = {}
  if (amount(raw.tokPerSec)) out.tokPerSec = raw.tokPerSec
  if (raw.card && typeof raw.card === 'object') {
    const card: NonNullable<Measured['card']> = {}
    for (const [ctx, list] of Object.entries(raw.card as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue
      const records = list
        .filter((r): r is CardRecord => !!r && amount((r as CardRecord).totalMib) && amount((r as CardRecord).onCardMib))
        .map(r => ({ totalMib: r.totalMib, onCardMib: r.onCardMib }))
      if (records.length > 0) card[ctx] = records
    }
    if (Object.keys(card).length > 0) out.card = card
  }
  if (typeof raw.at === 'string' && Object.keys(out).length > 0) out.at = raw.at
  return out
}

/** Adds to the model's entry. A write that fails is said through `warn` and costs the caller nothing. */
export function writeMeasured(storeDir: string, modelKey: string, patch: MeasuredPatch, warn: (msg: string) => void = m => console.warn(m)): void {
  try {
    mkdirSync(storeDir, { recursive: true })
    const all = readAll(storeDir)
    const entry: Measured = readMeasured(storeDir, modelKey)
    if (patch.tokPerSec !== undefined) entry.tokPerSec = patch.tokPerSec
    if (patch.card) entry.card = { ...entry.card, [String(patch.card.ctx)]: patch.card.records }
    entry.at = new Date().toISOString()
    all[modelKey] = entry
    writeFileSync(join(storeDir, MEASURED_FILE), JSON.stringify(all, null, 2))
  } catch (e) {
    warn(`[llama-cpp] could not keep what was measured of ${modelKey}: ${e instanceof Error ? e.message : String(e)}`)
  }
}
