/**
 * engine/print3d/editRecord.ts — the record of the owner's Applies from the 3D view, beside a built model
 * (`models/<model>/edits.json`, next to `parts.json`; git-ignored like every built file). 2026-12-10.
 *
 * Why a file: the check MakeModel runs needs what the model was before the Apply (each part's box, the print
 * numbers), and `parts.json` and `report.json` are rewritten by the very build it checks; the 3D view shows the
 * outcome after a reload; Undo needs the commit it goes back to after an engine restart. Delete the file and the
 * next Apply starts a new one: nothing else reads it.
 *
 * It lies in a folder the chat model can write, so it is read like `parts.json`: through `readProjectFile`
 * (a regular file of the project, one name, under a cap), and each Apply whose fields fail their checks is
 * dropped and logged. A forged record can at worst make the check report wrongly or Undo restore a commit of
 * the project's own history, both of which the owner sees.
 */
import { join } from 'node:path'
import { writeBytesAtomic } from '../projects/layout.js'
import type { TurnStamp } from '../projects/tools.js'
import { folderFault, readProjectFile } from './build.js'
import { validateEdits, type Box3, type Edit, type Target } from './edits.js'
import { judge, outcomeLines, snapParts, type Outcome, type PartSnap, type PrintNumbers } from './editCheck.js'
import type { PartsInfo } from './parts.js'

export type { TurnStamp }
export type ApplyRecord = {
  id: string
  at: string
  /** The chat file the Apply was sent into. */
  chat: string
  /** The turn the Apply started; null until it started. */
  turn: TurnStamp | null
  /** The serial of the turn whose build last checked it. */
  checkedIn: number | null
  source: string
  /** The design's hash before the Apply. */
  sha256: string
  /** The commit Undo goes back to, or null with the reason in `undoNote`. */
  commit: string | null
  undoNote: string | null
  edits: Edit[]
  /** The edits in words, as the 3D view and the notes say them. */
  rows?: string[]
  /** `label`: the edited thing as the owner knows it (`part 27 (line 181)`, `the copy c1`). */
  /** `exact`: the box is the whole solid's (its corners), judged against the part's whole box. */
  targets: Array<{ target: Target; box: Box3; hole: boolean; label?: string; exact?: boolean }>
  before: PartSnap[]
  printBefore: PrintNumbers
  /** The design is a whole that print files load (plate fit is not counted for it). */
  whole: boolean
  printFiles: Array<{ file: string; modules: string[] }>
  outcome: Outcome | null
  undone: boolean
}
export type EditsFile = { schema: 1; applies: ApplyRecord[] }

export const APPLIES_KEPT = 20
const EDITS_MAX_BYTES = 8 * 1024 * 1024

/** `models/thing/thing.stl` → `models/thing/edits.json`. */
export function editsPath(stlRel: string): string {
  return stlRel.slice(0, stlRel.lastIndexOf('/') + 1) + 'edits.json'
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isVec = (v: unknown): boolean => Array.isArray(v) && v.length === 3 && v.every(isNum)
const isBox = (v: unknown): v is Box3 => !!v && typeof v === 'object' && isVec((v as Box3).min) && isVec((v as Box3).max)
const isStr = (v: unknown, max = 400): v is string => typeof v === 'string' && v.length <= max
const isTarget = (v: unknown): v is Target => (typeof v === 'number' && Number.isInteger(v) && v > 0) || (typeof v === 'string' && /^[csd][1-9][0-9]?$/.test(v))
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every(s => isStr(s, 300))
const isInts = (v: unknown): v is number[] => Array.isArray(v) && v.every(n => Number.isInteger(n))

function isSnap(v: unknown): v is PartSnap {
  const p = v as PartSnap
  return !!p && typeof p === 'object' && Number.isInteger(p.id) && isStr(p.key, 4000) && Number.isInteger(p.nth) && isStr(p.what, 40) && Number.isInteger(p.triangles) && typeof p.cutter === 'boolean' && isBox(p.box) && (p.solid === undefined || isBox(p.solid))
}
function isPrint(v: unknown): v is PrintNumbers {
  const p = v as PrintNumbers
  return !!p && typeof p.watertight === 'boolean' && typeof p.insideOut === 'boolean' && Number.isInteger(p.shells) && isNum(p.overhangArea) && isNum(p.contactArea) && typeof p.fitsPlate === 'boolean'
}
function isOutcome(v: unknown): v is Outcome {
  const o = v as Outcome
  return !!o && Array.isArray(o.verdicts) && o.verdicts.every(x => !!x && isTarget(x.target) && ['landed', 'missed', 'unfollowed'].includes(x.state) && isNum(x.error) && isStr(x.detail, 600))
    && isInts(o.cameAlong) && isInts(o.gone) && isStrings(o.print) && isStrings(o.printFiles)
}

/** One Apply as read from the file, or why it is not one. */
function applyFault(a: Record<string, unknown>): string | null {
  if (!/^[0-9a-f]{8}$/.test(String(a.id))) return 'id'
  if (!isStr(a.at, 40) || !isStr(a.chat, 300) || !isStr(a.source, 300) || !/\.scad$/i.test(String(a.source))) return 'names'
  const t = a.turn as TurnStamp | null
  if (t !== null && !(t && /^[0-9a-f]{8}$/.test(String(t.boot)) && Number.isInteger(t.serial) && t.serial >= 0)) return 'turn'
  if (a.checkedIn !== null && !Number.isInteger(a.checkedIn)) return 'checkedIn'
  if (!/^[0-9a-f]{64}$/.test(String(a.sha256))) return 'sha256'
  if (a.commit !== null && !/^[0-9a-f]{40}$/.test(String(a.commit))) return 'commit'
  if (a.undoNote !== null && !isStr(a.undoNote, 600)) return 'undoNote'
  if (!Array.isArray(a.before) || !a.before.every(isSnap)) return 'before'
  const edits = validateEdits(a.edits, new Set((a.before as PartSnap[]).map(p => p.id)))
  if (!edits.ok) return `edits (${edits.reason})`
  if (!Array.isArray(a.targets) || !a.targets.every(x => !!x && isTarget(x.target) && isBox(x.box) && typeof x.hole === 'boolean' && (x.label === undefined || isStr(x.label, 200)) && (x.exact === undefined || typeof x.exact === 'boolean'))) return 'targets'
  if (a.rows !== undefined && !isStrings(a.rows)) return 'rows'
  if (!isPrint(a.printBefore) || typeof a.whole !== 'boolean' || typeof a.undone !== 'boolean') return 'print numbers'
  if (!Array.isArray(a.printFiles) || !a.printFiles.every(f => !!f && isStr(f.file, 300) && isStrings(f.modules))) return 'printFiles'
  if (a.outcome !== null && !isOutcome(a.outcome)) return 'outcome'
  return null
}

/** The record beside a built model: none is no Applies; another schema, or a file that is not one, is a reason. */
export function readEdits(dir: string, stlRel: string): { ok: true; file: EditsFile } | { ok: false; reason: string } {
  const rel = editsPath(stlRel)
  const r = readProjectFile(dir, rel, EDITS_MAX_BYTES)
  if (!r.ok) return /is not in this project/.test(r.reason) ? { ok: true, file: { schema: 1, applies: [] } } : { ok: false, reason: r.reason }
  let raw: { schema?: unknown; applies?: unknown }
  try {
    raw = JSON.parse(Buffer.from(r.bytes).toString('utf8')) as typeof raw
  } catch (e) {
    return { ok: false, reason: `${rel} is not JSON (${e instanceof Error ? e.message : String(e)})` }
  }
  if (!raw || raw.schema !== 1 || !Array.isArray(raw.applies)) return { ok: false, reason: `${rel} is not a record this engine wrote` }
  const applies: ApplyRecord[] = []
  for (const a of raw.applies.slice(0, APPLIES_KEPT)) {
    const fault = a && typeof a === 'object' ? applyFault(a as Record<string, unknown>) : 'not an object'
    if (fault) { console.log(`[print3d] an Apply in ${rel} was left out: its ${fault} does not read`); continue }
    applies.push(a as ApplyRecord)
  }
  return { ok: true, file: { schema: 1, applies } }
}

/** Write the record beside the model, the newest `APPLIES_KEPT` Applies, never through a link. */
export function writeEdits(dir: string, stlRel: string, file: EditsFile): { ok: true } | { ok: false; reason: string } {
  const rel = editsPath(stlRel)
  const fault = folderFault(dir, rel.slice(0, rel.lastIndexOf('/')))
  if (fault) return { ok: false, reason: fault }
  try {
    // Compact, and never past what readEdits reads: on a model of thousands of parts each Apply's snapshot is
    // megabytes, so the oldest go first until the file fits (the newest is always kept).
    let applies = file.applies.slice(0, APPLIES_KEPT)
    let text = JSON.stringify({ schema: 1, applies })
    while (applies.length > 1 && Buffer.byteLength(text, 'utf8') > EDITS_MAX_BYTES) {
      applies = applies.slice(0, -1)
      text = JSON.stringify({ schema: 1, applies })
    }
    writeBytesAtomic(join(dir, rel), Buffer.from(text, 'utf8'))
    return { ok: true }
  } catch (e) {
    return { ok: false, reason: `${rel} was not written (${e instanceof Error ? e.message : String(e)})` }
  }
}

/**
 * The Apply a build in the turn `stamp` checks: the newest, not undone, started, of this engine's boot, and in
 * its own turn or, when that turn built nothing, the owner's next one (every build of it). A restart (another boot) closes it.
 */
export function openApply(file: EditsFile, stamp: TurnStamp): ApplyRecord | null {
  const a = file.applies[0]
  if (!a || a.undone || !a.turn || a.turn.boot !== stamp.boot) return null
  if (stamp.serial === a.turn.serial) return a
  // The owner's next turn, when its own built nothing; and every build of that next turn, a fix after a miss included.
  if (stamp.serial === a.turn.serial + 1 && (a.checkedIn === null || a.checkedIn === stamp.serial)) return a
  return null
}

/**
 * The check MakeModel runs after a build of a design (`build.ts`): the open Apply of this turn, if there is one,
 * judged against the build just made, its outcome written back, and the verdict's lines for the top of the
 * answer. No Apply, or a record that cannot be read or written, is no lines (and a log line), never a failure.
 */
export function checkOpenApply(dir: string, stlRel: string, after: PartsInfo, printAfter: PrintNumbers, stamp: TurnStamp): string[] {
  const read = readEdits(dir, stlRel)
  if (!read.ok) { console.log(`[print3d] the edits of ${stlRel} were not checked: ${read.reason}`); return [] }
  const a = openApply(read.file, stamp)
  if (!a) return []
  const outcome = judge({
    before: a.before, after: snapParts(after), edits: a.edits, targets: new Map(a.targets.map(t => [t.target, { box: t.box, hole: t.hole, exact: t.exact === true }])),
    printBefore: a.printBefore, printAfter, whole: a.whole, printFiles: a.printFiles.map(f => f.file),
  })
  const beforeText = new Map(a.before.map(p => [p.id, p.key.split('|')[0]]))
  const afterLine = new Map(after.parts.map(p => [p.id, p.own === null ? null : after.statements[p.own]]))
  const short = (s: string) => (s.length > 60 ? `${s.slice(0, 59)}…` : s)
  const names = {
    target: (t: Target) => typeof t === 'number' ? `part ${t}${beforeText.get(t) ? ` (${short(beforeText.get(t)!)})` : ''}` : t.startsWith('c') ? `the copy ${t}` : t.startsWith('s') ? `the new shape ${t}` : `the described piece ${t}`,
    after: (id: number) => { const st = afterLine.get(id); return st ? `part ${id} (line ${st.line}${st.module ? ` in ${st.module}()` : ''})` : `part ${id}` },
    before: (id: number) => `part ${id}${beforeText.get(id) ? ` (${short(beforeText.get(id)!)})` : ''}`,
  }
  read.file.applies[0] = { ...a, outcome, checkedIn: stamp.serial }
  const written = writeEdits(dir, stlRel, read.file)
  if (!written.ok) console.log(`[print3d] the outcome of the edits ${a.id} was not kept: ${written.reason}`)
  return outcomeLines(a.id, outcome, names)
}

/** What the 3D view shows of a model's last Apply (the parts route's `edits`), or null when it has none. */
export type EditsView = {
  id: string
  at: string
  rows: string[]
  outcome: Outcome | null
  /** Applied, not undone, and no build has checked it yet. */
  open: boolean
  /** The Undo the view offers: its label, or why there is none; null when every Apply was undone. */
  undo: { label: string } | { reason: string } | null
}

export function editsView(dir: string, stlRel: string): EditsView | null {
  const read = readEdits(dir, stlRel)
  if (!read.ok || read.file.applies.length === 0) return null
  const a = read.file.applies[0]
  const next = read.file.applies.find(x => !x.undone) ?? null
  const n = next ? next.edits.length : 0
  const clock = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
  return {
    id: a.id, at: a.at, rows: a.rows ?? [], outcome: a.outcome, open: !a.undone && a.turn !== null && a.checkedIn === null,
    undo: !next ? null : next.commit ? { label: `Undo last apply (${clock(next.at)}, ${n} change${n === 1 ? '' : 's'})` } : { reason: next.undoNote ?? 'the project history did not record the design before it' },
  }
}
