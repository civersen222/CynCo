/**
 * engine/imagegen/batch.ts — a batch of pictures: its record, its request, its contact sheets and its gallery
 * (`docs/decisions/2026-12-18-picture-batches.md`).
 *
 * A batch is one record, `images/batches/<id>.json`, naming what was asked (prompts, takes, the settings and LoRAs) and
 * the key of every picture it makes. The pictures are ordinary pictures of the image service, each with its own sidecar
 * (`store.ts`), so a picture's state is always read from its sidecar and the record never says it twice. Everything
 * here is untrusted on read, as the rest of `images/` is: the model can write anywhere in a project.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs'
import { DOWNLOAD_CAP_BYTES } from './config.js'
import { join } from 'node:path'
import { encode as encodeJpeg } from 'jpeg-js'
import type { ImageBlock } from '../types.js'
import type { UiElement, UiImageState, UiSpec } from '../bridge/protocol.js'
import { realInside, writeJsonAtomic } from '../projects/layout.js'
import { BATCH_ID_RE, effectiveStatus, imagesDir, KEY_RE, pngPath, readSidecar, readSmallFile, type ImageStatus } from './store.js'
import { decodePicture, type Raster } from '../vision/tiles.js'
import { uprightWithin } from '../vision/pictures.js'
import { lorasFault, type LoraUse } from './loras.js'

/** The most pictures one batch makes: about half an hour of the image box at ten seconds a picture. */
export const BATCH_MAX = 200
/** Prompts in one batch, and takes of one prompt. */
export const BATCH_PROMPTS_MAX = 40
export const BATCH_TAKES_MAX = 50
/** A prompt's length, as a RenderUI string's (`LIMITS.stringChars`). */
export const BATCH_PROMPT_CHARS = 8000
/** Batch pictures waiting across the engine, behind every picture a chat surface asked for. */
export const BATCH_QUEUE_CAP = 600
/** Failures in a row, for the same reason, that stop a batch (the algedonic stop of the design). */
export const BATCH_FAILURES_IN_A_ROW = 3
/** Pictures on one contact sheet (a grid of 4 by 4), and the sheet's side in pixels: one picture's worth of tokens. */
export const SHEET_COLUMNS = 4
export const SHEET_ROWS = 4
export const SHEET_SIDE = 1024
const RECORD_CAP = 2 * 1024 * 1024
const BATCHES_FOLDER = 'batches'

/** KSampler's samplers and schedulers a batch may name (ComfyUI 0.26's lists, the common part; ComfyUI refuses any it lacks by name). */
export const SAMPLERS: ReadonlySet<string> = new Set(['euler', 'euler_ancestral', 'euler_cfg_pp', 'heun', 'dpm_2', 'dpm_2_ancestral', 'lms', 'dpm_fast', 'dpm_adaptive', 'dpmpp_2s_ancestral', 'dpmpp_sde', 'dpmpp_2m', 'dpmpp_2m_sde', 'dpmpp_3m_sde', 'ddpm', 'lcm', 'ipndm', 'deis', 'res_multistep', 'gradient_estimation', 'er_sde', 'seeds_2', 'seeds_3', 'sa_solver', 'ddim', 'uni_pc', 'uni_pc_bh2'])
export const SCHEDULERS: ReadonlySet<string> = new Set(['normal', 'karras', 'exponential', 'sgm_uniform', 'simple', 'ddim_uniform', 'beta', 'linear_quadratic', 'kl_optimal'])

export type BatchSettings = {
  /** The checkpoint asked for by name; null for the image service's pick (`keyFields`). */
  checkpoint: string | null
  loras: LoraUse[]
  width: number; height: number; steps: number; cfg: number
  sampler: string; scheduler: string; negative: string
}

/** One picture of a batch: its key, which prompt it is a take of, which take, and its seed. */
export type BatchPicture = { key: string; prompt: number; take: number; seed: number }

export type BatchRecord = {
  schema: 1
  id: string
  name: string
  slug: string
  /** The chat that asked: the review turn goes there. */
  chatFile: string
  createdAt: string
  prompts: string[]
  settings: BatchSettings
  pictures: BatchPicture[]
  /** Whether the chat reviews the batch by itself when it ends (the owner's answer of 2026-12-18); false for a redo. */
  review: boolean
  /** The batch this one redoes pictures of: its own end starts no review. */
  redoOf?: string
  /** running → ended, or stopped (by the chat, or by failures in a row: `stopReason`). */
  status: 'running' | 'ended' | 'stopped'
  stopReason?: string
  endedAt?: string
  /** When its review turn started; set once, so a batch is reviewed once. */
  reviewedAt?: string
  /**
   * It ended owing its review and no review turn has started yet: its chat was not the one open, or was left before the
   * queued review ran. The review starts when that chat is opened (`ImageService.batchReviewsDue`). A stop clears it.
   */
  reviewDue?: boolean
}

export type BatchRequest = {
  name: string
  prompts: Array<{ prompt: string; takes: number }>
  settings: BatchSettings
  review: boolean
  redoOf?: string
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): v is string => typeof v === 'string'
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export function newBatchId(): string { return `b-${randomBytes(6).toString('hex')}` }

export function batchesDir(dir: string): string { return join(imagesDir(dir), BATCHES_FOLDER) }
export function batchPath(dir: string, id: string): string {
  if (!BATCH_ID_RE.test(id)) throw new Error(`bad batch id: ${id.slice(0, 40)}`)
  return join(batchesDir(dir), `${id}.json`)
}

/** Why the batches folder may not be written: it, or `images/`, is a link or leads out of the project. Null when it is safe or not there yet. */
export function batchesFault(dir: string): string | null {
  for (const p of [imagesDir(dir), batchesDir(dir)]) {
    let st
    try { st = lstatSync(p) } catch { continue }
    if (st.isSymbolicLink() || !st.isDirectory()) return `${p === imagesDir(dir) ? 'images/' : 'images/batches/'} is not a folder of this project`
    if (!realInside(dir, p).inside) return `${p === imagesDir(dir) ? 'images/' : 'images/batches/'} leads out of the project`
  }
  return null
}

function recordFault(v: unknown, id: string): string | null {
  if (!isObj(v)) return 'not an object'
  if (v.schema !== 1) return 'schema'
  if (v.id !== id) return 'id'
  for (const f of ['name', 'slug', 'chatFile', 'createdAt']) if (!str(v[f])) return f
  if (!['running', 'ended', 'stopped'].includes(v.status as string)) return 'status'
  if (typeof v.review !== 'boolean') return 'review'
  for (const f of ['stopReason', 'endedAt', 'reviewedAt', 'redoOf']) if (v[f] !== undefined && !str(v[f])) return f
  if (v.reviewDue !== undefined && typeof v.reviewDue !== 'boolean') return 'reviewDue'
  if (!Array.isArray(v.prompts) || !v.prompts.every(str)) return 'prompts'
  const s = v.settings
  if (!isObj(s) || !(s.checkpoint === null || str(s.checkpoint)) || lorasFault(s.loras) || !Array.isArray(s.loras)) return 'settings'
  for (const f of ['width', 'height', 'steps', 'cfg']) if (!num(s[f])) return `settings.${f}`
  for (const f of ['sampler', 'scheduler', 'negative']) if (!str(s[f])) return `settings.${f}`
  // The settings and prompts a start would have accepted, so a record planted under images/ paints nothing a chat could not ask for.
  const asked = batchRequestFault({ name: v.name as string, prompts: (v.prompts as string[]).map(prompt => ({ prompt, takes: 1 })), review: v.review as boolean, settings: s as BatchSettings })
  if (asked) return `settings (${asked})`
  if (!Array.isArray(v.pictures) || v.pictures.length > BATCH_MAX) return 'pictures'
  const whole = (n: unknown): boolean => Number.isSafeInteger(n) && (n as number) >= 0
  for (const p of v.pictures) {
    if (!isObj(p) || !str(p.key) || !KEY_RE.test(p.key) || !whole(p.take) || !whole(p.seed)) return 'pictures'
    if (!whole(p.prompt) || (p.prompt as number) >= v.prompts.length) return 'pictures (a prompt it does not have)'
  }
  return null
}

/** The record of batch `id`, or null when there is none or it is not a valid record (read as the rest of images/ is: a regular file under a cap). */
export function readBatch(dir: string, id: string): BatchRecord | null {
  if (!BATCH_ID_RE.test(id)) return null
  if (batchesFault(dir)) return null
  const p = batchPath(dir, id)
  if (!existsSync(p)) return null
  // As a sidecar is read (store.ts): a regular file only, opened non-blocking and checked on the descriptor, under a cap.
  const raw = readSmallFile(p, RECORD_CAP, `images/batches/${id}.json`)
  if (raw === null) return null
  let v: unknown
  try { v = JSON.parse(raw.toString('utf8')) } catch (e) {
    console.log(`[imagegen] images/batches/${id}.json is unreadable; treated as no batch: ${e instanceof Error ? e.message : String(e)}`)
    return null
  }
  const fault = recordFault(v, id)
  if (fault) { console.log(`[imagegen] images/batches/${id}.json is not a valid record (${fault}); treated as no batch`); return null }
  return v as BatchRecord
}

/** Writes the record through `writeJsonAtomic` (a fresh file renamed into place); throws, naming the fault, when the folder is not safe. */
export function writeBatch(dir: string, rec: BatchRecord): void {
  const fault = batchesFault(dir)
  if (fault) throw new Error(fault)
  mkdirSync(batchesDir(dir), { recursive: true })
  writeJsonAtomic(batchPath(dir, rec.id), rec)
}

/** The batches of a project, newest first (by record), valid records only. */
export function listBatches(dir: string): BatchRecord[] {
  if (batchesFault(dir) || !existsSync(batchesDir(dir))) return []
  const out: BatchRecord[] = []
  for (const f of readdirSync(batchesDir(dir))) {
    const m = /^(b-[0-9a-f]{12})\.json$/.exec(f)
    const r = m ? readBatch(dir, m[1]) : null
    if (r) out.push(r)
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** What a picture of a batch is now, from its sidecar: done only with its PNG there. */
export function pictureState(dir: string, key: string): { status: ImageStatus; reason?: string } {
  const sc = readSidecar(dir, key)
  if (!sc) return { status: 'failed', reason: 'no record of this picture' }
  const st = effectiveStatus(sc)
  if (st.status === 'done' && !existsSync(pngPath(dir, key))) return { status: 'failed', reason: 'the picture file is gone' }
  return st
}

export type BatchCounts = { total: number; queued: number; running: number; done: number; failed: number; failures: Array<{ index: number; reason: string }> }

export function batchCounts(dir: string, rec: BatchRecord): BatchCounts {
  const c: BatchCounts = { total: rec.pictures.length, queued: 0, running: 0, done: 0, failed: 0, failures: [] }
  rec.pictures.forEach((p, i) => {
    const st = pictureState(dir, p.key)
    if (st.status === 'failed') { c.failed++; c.failures.push({ index: i + 1, reason: st.reason ?? 'failed' }) }
    else c[st.status]++
  })
  return c
}

/** Why a request cannot be a batch, or null: its name, prompts, takes, total and settings. */
export function batchRequestFault(r: BatchRequest): string | null {
  if (!r.name.trim()) return 'a batch needs a "name"'
  if (r.prompts.length === 0) return 'a batch needs at least one prompt'
  if (r.prompts.length > BATCH_PROMPTS_MAX) return `at most ${BATCH_PROMPTS_MAX} prompts in a batch (${r.prompts.length} given)`
  let total = 0
  for (const [i, p] of r.prompts.entries()) {
    if (!p.prompt.trim()) return `prompt ${i + 1} is empty`
    if (p.prompt.length > BATCH_PROMPT_CHARS) return `prompt ${i + 1} is longer than ${BATCH_PROMPT_CHARS} characters`
    if (!Number.isInteger(p.takes) || p.takes < 1 || p.takes > BATCH_TAKES_MAX) return `prompt ${i + 1}: takes must be a whole number from 1 to ${BATCH_TAKES_MAX}`
    total += p.takes
  }
  if (total > BATCH_MAX) return `${total} pictures is more than one batch makes (${BATCH_MAX}); split it`
  const s = r.settings
  for (const [k, v] of [['width', s.width], ['height', s.height]] as const) {
    if (!Number.isInteger(v) || v < 512 || v > 2048 || v % 64 !== 0) return `${k} must be a multiple of 64 from 512 to 2048 (${v} given)`
  }
  if (!Number.isInteger(s.steps) || s.steps < 1 || s.steps > 150) return `steps must be a whole number from 1 to 150 (${s.steps} given)`
  if (!(s.cfg > 0 && s.cfg <= 30)) return `cfg must be above 0 and at most 30 (${s.cfg} given)`
  if (!SAMPLERS.has(s.sampler)) return `sampler "${s.sampler}" is not one ComfyUI has (${[...SAMPLERS].slice(0, 8).join(', ')}, …)`
  if (!SCHEDULERS.has(s.scheduler)) return `scheduler "${s.scheduler}" is not one ComfyUI has (${[...SCHEDULERS].join(', ')})`
  return lorasFault(s.loras)
}

/** One line a picture of a batch is told by: its number in the batch, its prompt's number and its take. */
export function pictureLabel(rec: BatchRecord, i: number): string {
  const p = rec.pictures[i]
  const takes = rec.pictures.filter(x => x.prompt === p.prompt).length
  return `#${i + 1}: prompt ${p.prompt + 1}${takes > 1 ? `, take ${p.take + 1} of ${takes}` : ''}`
}

/** The batch's status in words, for the tool's answer and the review turn. */
export function batchStatusText(dir: string, rec: BatchRecord, secondsPerPicture: number | null): string {
  const c = batchCounts(dir, rec)
  const left = c.queued + c.running
  const lines = [`Batch ${rec.id} "${rec.name}": ${c.total} pictures — ${c.done} done, ${c.running} painting, ${c.queued} waiting, ${c.failed} failed. Status: ${rec.status}${rec.stopReason ? ` (${rec.stopReason})` : ''}.`]
  if (left > 0 && secondsPerPicture) lines.push(`About ${Math.max(1, Math.round((left * secondsPerPicture) / 60))} min left at ${secondsPerPicture.toFixed(0)} s a picture.`)
  if (c.failures.length) {
    const shown = c.failures.slice(0, 12).map(f => `#${f.index}: ${f.reason.slice(0, 160)}`)
    lines.push(`Failed: ${shown.join('; ')}${c.failures.length > 12 ? `; and ${c.failures.length - 12} more` : ''}.`)
  }
  return lines.join('\n')
}

// ─── contact sheets ────────────────────────────────────────────────────

/** Sheets a batch of `n` pictures takes. */
export function sheetCount(n: number): number { return Math.max(1, Math.ceil(n / (SHEET_COLUMNS * SHEET_ROWS))) }

/**
 * One contact sheet of a batch: up to sixteen of its pictures, numbered left to right and top to bottom, each shrunk
 * into a cell of a 1024-pixel square; a picture that is not done is a grey cell. A JPEG, shown to a chat model that
 * sees as one picture (about one picture's tokens for sixteen). Decoding is pure JavaScript and takes about a tenth of
 * a second a picture, so the loop yields between pictures and never holds the event loop for the whole sheet.
 */
export async function contactSheet(dir: string, rec: BatchRecord, page: number): Promise<{ block: ImageBlock; text: string } | { error: string }> {
  const per = SHEET_COLUMNS * SHEET_ROWS
  const pages = sheetCount(rec.pictures.length)
  if (!Number.isInteger(page) || page < 1 || page > pages) return { error: `batch ${rec.id} has ${pages} sheet${pages > 1 ? 's' : ''} (1 to ${pages})` }
  const from = (page - 1) * per
  const slice = rec.pictures.slice(from, from + per)
  const cell = Math.floor(SHEET_SIDE / SHEET_COLUMNS)
  const sheet: Raster = { width: SHEET_SIDE, height: cell * SHEET_ROWS, data: new Uint8Array(SHEET_SIDE * cell * SHEET_ROWS * 4) }
  sheet.data.fill(255)
  const missing: number[] = []
  for (const [i, p] of slice.entries()) {
    await new Promise(r => setImmediate(r))
    const cx = (i % SHEET_COLUMNS) * cell, cy = Math.floor(i / SHEET_COLUMNS) * cell
    let pic: Raster | null = null
    if (pictureState(dir, p.key).status === 'done') {
      // A picture file is untrusted like the rest of images/: read as the image route reads it, a regular file under a cap.
      const bytes = readSmallFile(pngPath(dir, p.key), DOWNLOAD_CAP_BYTES, `images/${p.key}.png`)
      try { if (bytes) pic = decodePicture(new Uint8Array(bytes), 'image/png') } catch (e) {
        console.log(`[imagegen] contact sheet: ${p.key.slice(0, 8)} could not be read: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    const pad = 4, inner = cell - 2 * pad
    if (!pic) {
      missing.push(from + i + 1)
      for (let y = cy + pad; y < cy + cell - pad; y++) sheet.data.fill(200, (y * SHEET_SIDE + cx + pad) * 4, (y * SHEET_SIDE + cx + cell - pad) * 4)
      continue
    }
    const scale = Math.min(inner / pic.width, inner / pic.height, 1)
    const small = uprightWithin(pic, 1, Math.max(1, Math.floor(pic.width * scale) * Math.floor(pic.height * scale)))
    // Rounding may leave the shrunk picture a pixel over its cell: what is over is not drawn, never into the next cell.
    const w = Math.min(small.width, inner), h = Math.min(small.height, inner)
    const ox = cx + pad + Math.floor((inner - w) / 2), oy = cy + pad + Math.floor((inner - h) / 2)
    for (let y = 0; y < h; y++) {
      sheet.data.set(small.data.subarray(y * small.width * 4, y * small.width * 4 + w * 4), ((oy + y) * SHEET_SIDE + ox) * 4)
    }
  }
  const jpeg = encodeJpeg({ data: sheet.data, width: sheet.width, height: sheet.height }, 88)
  const last = from + slice.length
  const text = `Sheet ${page} of ${pages} of batch ${rec.id} "${rec.name}": pictures #${from + 1} to #${last}, ${SHEET_COLUMNS} to a row, left to right and top to bottom (the first row is #${from + 1} to #${Math.min(from + SHEET_COLUMNS, last)}).`
    + (missing.length ? ` Grey cells are pictures not made: ${missing.map(n => `#${n}`).join(', ')}.` : '')
  return { block: { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(jpeg.data).toString('base64') } }, text }
}

// ─── the gallery ───────────────────────────────────────────────────────

/** The most pictures one Gallery element draws (the rest are said in its caption). */
export const GALLERY_MAX = 200

/**
 * Every `Gallery` element of `spec` turned into what the page draws: a caption and a grid of the batch's pictures,
 * each an `Image` with its picture's state (`UiImageState`), so the page fills each one in as its `ui.image` event
 * arrives, live and after a reload. In place; the ids it adds are the gallery's own id with a number. `at` null (a
 * coding session) or a batch the project does not have: a line that says so in the gallery's place.
 */
export function expandGalleries(spec: UiSpec, at: { dir: string; slug: string } | null): void {
  for (const [id, el] of Object.entries(spec.elements)) {
    if (el.type !== 'Gallery') continue
    const p = el.props ?? {}
    const batchId = typeof p.batch === 'string' ? p.batch.trim() : ''
    const caption = typeof p.caption === 'string' ? p.caption : ''
    const say = (text: string) => { spec.elements[id] = { type: 'Text', props: { text, variant: 'muted' } } }
    if (!at) { say('A gallery of pictures is shown in project chats only.'); continue }
    const rec = BATCH_ID_RE.test(batchId) ? readBatch(at.dir, batchId) : null
    if (!rec) { say(`No batch ${batchId ? `"${batchId.slice(0, 40)}"` : '(none named)'} in this project.`); continue }
    // The ids it adds never replace an element the spec has (the model's own, or another gallery's).
    const fresh = (want: string): string => { let k = want, n = 2; while (k in spec.elements) k = `${want}_${n++}`; return k }
    const shown = rec.pictures.slice(0, GALLERY_MAX)
    const cells: string[] = []
    for (const [i, pic] of shown.entries()) {
      const cid = fresh(`${id}-${i + 1}`)
      const st = pictureState(at.dir, pic.key)
      const image: UiImageState = { status: st.status as 'queued' | 'running' | 'done' | 'failed', key: pic.key, slug: at.slug, w: rec.settings.width, h: rec.settings.height, ...(st.reason ? { reason: st.reason } : {}) }
      const cellEl: UiElement & { image: UiImageState } = { type: 'Image', props: { alt: `${rec.name} ${pictureLabel(rec, i)}`.slice(0, 200), caption: `#${i + 1}` }, image }
      spec.elements[cid] = cellEl
      cells.push(cid)
    }
    const c = batchCounts(at.dir, rec)
    const textId = fresh(`${id}-text`)
    spec.elements[textId] = { type: 'Text', props: { text: `${caption ? `${caption} — ` : ''}**${rec.name}**: ${c.done} of ${c.total} made${c.failed ? `, ${c.failed} failed` : ''}${rec.pictures.length > GALLERY_MAX ? ` (the first ${GALLERY_MAX} are shown)` : ''}.`, variant: 'caption' } }
    const gridId = fresh(`${id}-grid`)
    spec.elements[gridId] = { type: 'Grid', props: { columns: 4, gap: 'sm' }, children: cells }
    spec.elements[id] = { type: 'Stack', props: { direction: 'column', gap: 'sm' }, children: [textId, gridId] }
  }
}
