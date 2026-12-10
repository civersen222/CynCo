/**
 * engine/print3d/editCheck.ts — after CynCo wrote the owner's 3D-view edits into the design and MakeModel built
 * it (2026-12-10): which part became which, whether each edited thing ended up where the owner put it, what
 * moved with it, what went, and which print checks got worse. MakeModel puts the verdict first in its answer, so
 * CynCo can fix a miss in the same turn, and the record keeps it for the 3D view.
 *
 * Line numbers move when CynCo adds lines, so a part is followed by what made it: its own statement's text, its
 * module and the calls it is made inside, and its place among the parts made the same way (a `for` loop makes
 * several). When the statement's own text changed, by its kind, its triangle count and the nearest place. A part
 * that cannot be followed is said, never taken for landed. Pure: no files.
 */
import type { Box3, Edit, Target } from './edits.js'
import type { PartsInfo } from './parts.js'

/** `solid`: the box of the whole solid (its own corners as the trace placed them), when the trace knew it. */
export type PartSnap = { id: number; key: string; nth: number; what: string; triangles: number; cutter: boolean; box: Box3; solid?: Box3 }
export type EditVerdict = { target: Target; state: 'landed' | 'missed' | 'unfollowed'; error: number; detail: string }
export type PrintNumbers = { watertight: boolean; insideOut: boolean; shells: number; overhangArea: number; contactArea: number; fitsPlate: boolean }
/** `cameAlong` holds part numbers of the build after, `gone` of the build before. */
export type Outcome = { verdicts: EditVerdict[]; cameAlong: number[]; gone: number[]; print: string[]; printFiles: string[] }

/** Within this a face is where it was asked to be (mm). */
export const LANDED_MM = 0.5
/** A described piece lands when its part is this close to the spot clicked (mm). */
export const DESCRIBED_MM = 10
/** A part whose own statement's text changed is followed only this far (mm, centre to centre). */
const FOLLOW_MM = 50
/** Overhang that grew by less than this share, or by less than this many mm², is not said. */
const OVERHANG_SHARE = 0.1
const OVERHANG_MM2 = 100
const AXES = ['X', 'Y', 'Z']

const centre = (b: Box3): number[] => [0, 1, 2].map(a => (b.min[a] + b.max[a]) / 2)
const dist = (a: number[], b: number[]) => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2)
/** The largest distance between a face of one box and the same face of the other. */
const boxError = (a: Box3, b: Box3): number => Math.max(...[0, 1, 2].flatMap(i => [Math.abs(a.min[i] - b.min[i]), Math.abs(a.max[i] - b.max[i])]))
const inside = (a: Box3, b: Box3, grow: number): boolean => [0, 1, 2].every(i => a.min[i] >= b.min[i] - grow && a.max[i] <= b.max[i] + grow)
const pointToBox = (p: number[], b: Box3): number => Math.sqrt([0, 1, 2].reduce((s, i) => s + Math.max(b.min[i] - p[i], 0, p[i] - b.max[i]) ** 2, 0))
const tenth = (n: number): string => (Math.round(n * 10) / 10).toFixed(1)
const hundredth = (n: number): number => Math.round(n * 100) / 100

const cornerBox = (cs: number[][]): Box3 => ({ min: [0, 1, 2].map(a => Math.min(...cs.map(c => c[a]))) as Box3['min'], max: [0, 1, 2].map(a => Math.max(...cs.map(c => c[a]))) as Box3['max'] })

/** Every part of a build with what made it, as the check follows it. */
export function snapParts(info: PartsInfo): PartSnap[] {
  const text = (i: number | null) => (i === null || !info.statements[i] ? '' : info.statements[i].text.replace(/\s+/g, ' ').trim())
  const seen = new Map<string, number>()
  return [...info.parts].sort((a, b) => a.id - b.id).map(p => {
    const own = p.own === null ? null : info.statements[p.own]
    const key = `${text(p.own)}|${own?.module ?? ''}|${p.within.map(text).join('>')}`
    const nth = seen.get(key) ?? 0
    seen.set(key, nth + 1)
    const solid = Array.isArray(p.corners) && p.corners.length === 8 ? cornerBox(p.corners) : null
    return { id: p.id, key, nth, what: p.what, triangles: p.triangles, cutter: p.cutter, box: { min: [...p.min], max: [...p.max] }, ...(solid ? { solid } : {}) }
  })
}

/** Which part of the build after each part of the build before became; null for one that cannot be followed. */
export function followParts(before: PartSnap[], after: PartSnap[]): Map<number, number | null> {
  const out = new Map<number, number | null>()
  const taken = new Set<number>()
  const group = (list: PartSnap[]) => { const m = new Map<string, PartSnap[]>(); for (const p of list) { const g = m.get(p.key); if (g) g.push(p); else m.set(p.key, [p]) } return m }
  const beforeByKey = group(before), afterByKey = group(after)
  for (const p of before) out.set(p.id, null)
  for (const [key, was] of beforeByKey) {
    const now = afterByKey.get(key) ?? []
    if (now.length === was.length) {
      // As many as before: each by its place among them (a loop's third is still its third).
      was.forEach((p, i) => { out.set(p.id, now[i].id); taken.add(now[i].id) })
      continue
    }
    // One fewer (an instance untied into a statement of its own) or one more (a copy added to the list): the places
    // shifted, so pair by the nearest box instead, each once.
    const pairs = was.flatMap(p => now.map(q => ({ from: p.id, to: q.id, d: dist(centre(p.box), centre(q.box)) }))).sort((a, b) => a.d - b.d)
    for (const { from, to, d } of pairs) if (d <= FOLLOW_MM && out.get(from) === null && !taken.has(to)) { out.set(from, to); taken.add(to) }
  }
  const left = before.filter(p => out.get(p.id) === null)
  // What is left: the same kind of solid, about as many triangles, the nearest one first.
  const pairs: Array<{ from: number; to: number; d: number }> = []
  for (const p of left) {
    for (const q of after) {
      if (taken.has(q.id) || q.what !== p.what || Math.abs(q.triangles - p.triangles) > Math.max(2, p.triangles * 0.25)) continue
      const d = dist(centre(p.box), centre(q.box))
      if (d <= FOLLOW_MM) pairs.push({ from: p.id, to: q.id, d })
    }
  }
  pairs.sort((a, b) => a.d - b.d)
  for (const { from, to } of pairs) if (out.get(from) === null && !taken.has(to)) { out.set(from, to); taken.add(to) }
  return out
}

/** The print checks that got worse, in words; plate fit is not counted for a whole, which is the fit check and is never printed. */
export function printDelta(before: PrintNumbers, after: PrintNumbers, whole: boolean): string[] {
  const out: string[] = []
  if (before.watertight && !after.watertight) out.push('no longer closed')
  if (!before.insideOut && after.insideOut) out.push('inside out')
  if (after.shells > before.shells) out.push(`${after.shells} separate pieces (was ${before.shells})`)
  const grew = after.overhangArea - before.overhangArea
  if (grew > OVERHANG_MM2 && grew > before.overhangArea * OVERHANG_SHARE) out.push(`overhang ${tenth(before.overhangArea / 100)} → ${tenth(after.overhangArea / 100)} cm²`)
  if (before.contactArea > 0 && after.contactArea <= 0) out.push('no longer touches the plate')
  if (!whole && before.fitsPlate && !after.fitsPlate) out.push('no longer fits the plate')
  return out
}

/**
 * The verdict on one Apply. `targets` are the boxes recorded at the Apply; each edited thing is judged once, by
 * where it ended up after all its edits. A part is judged by the part it became; a copy, a shape or a described
 * piece by a part of the build after that no part before became.
 */
export function judge(o: { before: PartSnap[]; after: PartSnap[]; edits: Edit[]; targets: Map<Target, { box: Box3; hole: boolean; exact?: boolean }>; printBefore: PrintNumbers; printAfter: PrintNumbers; whole: boolean; printFiles: string[] }): Outcome {
  const follow = followParts(o.before, o.after)
  const beforeById = new Map(o.before.map(p => [p.id, p]))
  const afterById = new Map(o.after.map(p => [p.id, p]))
  const reached = new Set([...follow.values()].filter((v): v is number => v !== null))
  // An edited part not followed (moved far by a number written into its own statement, whose text then changed):
  // looked for where it was asked to go, among the parts no part before became.
  for (const [target, want] of o.targets) {
    if (typeof target !== 'number' || follow.get(target) !== null) continue
    const was = beforeById.get(target)
    if (!was) continue
    let best: { id: number; d: number } | null = null
    for (const q of o.after) {
      if (reached.has(q.id) || q.what !== was.what || Math.abs(q.triangles - was.triangles) > Math.max(2, was.triangles * 0.25)) continue
      const d = dist(centre(q.box), centre(want.box))
      if (d <= FOLLOW_MM && (!best || d < best.d)) best = { id: q.id, d }
    }
    if (best) { follow.set(target, best.id); reached.add(best.id) }
  }
  const fresh = o.after.filter(p => !reached.has(p.id))
  const claimed = new Set<number>()
  const edited = new Set<Target>()
  for (const e of o.edits) edited.add(e.kind === 'copy' || e.kind === 'add' || e.kind === 'describe' ? e.handle : e.target)
  const kindOf = new Map<Target, Edit['kind']>()
  for (const e of o.edits) if (e.kind === 'copy' || e.kind === 'add' || e.kind === 'describe') kindOf.set(e.handle, e.kind)

  const verdicts: EditVerdict[] = []
  for (const [target, want] of o.targets) {
    if (typeof target === 'number') {
      const to = follow.get(target)
      const was = beforeById.get(target)
      const now = to === null || to === undefined ? undefined : afterById.get(to)
      if (!now || !was) { verdicts.push({ target, state: 'unfollowed', error: 0, detail: 'its statement could not be found in the build' }); continue }
      // An exact target is the whole solid's box: judged by the part's whole box, which a union cannot cut.
      const error = hundredth(want.exact && now.solid ? boxError(now.solid, want.box) : was.cutter ? holeError(now.box, want.box) : boxError(now.box, want.box))
      const exact = !!(want.exact && now.solid)
      verdicts.push({ target, state: error <= LANDED_MM ? 'landed' : 'missed', error, detail: error <= LANDED_MM ? '' : missDetail(target, exact ? was.solid ?? was.box : was.box, exact ? now.solid! : now.box, want.box, o.edits) })
      continue
    }
    const kind = kindOf.get(target)
    let best: { p: PartSnap; error: number } | null = null
    for (const p of fresh) {
      if (claimed.has(p.id)) continue
      const error = kind === 'describe' ? pointToBox(want.box.min, p.box)
        : want.hole !== p.cutter ? Infinity
          : want.exact && p.solid ? boxError(p.solid, want.box)
            : want.hole ? holeError(p.box, want.box) : boxError(p.box, want.box)
      if (!best || error < best.error) best = { p, error }
    }
    const limit = kind === 'describe' ? DESCRIBED_MM : LANDED_MM
    if (best && best.error <= limit) {
      claimed.add(best.p.id)
      verdicts.push({ target, state: 'landed', error: hundredth(best.error), detail: '' })
    } else {
      verdicts.push({ target, state: 'missed', error: best && Number.isFinite(best.error) ? hundredth(best.error) : 0, detail: best && Number.isFinite(best.error) ? `the nearest new ${want.hole ? 'hole' : 'part'} is ${tenth(best.error)} mm off` : `no new ${want.hole ? 'hole' : 'part'} was made` })
    }
  }
  const cameAlong: number[] = [], gone: number[] = []
  for (const p of o.before) {
    if (edited.has(p.id)) continue
    const to = follow.get(p.id)
    if (to === null || to === undefined) { gone.push(p.id); continue }
    if (boxError(p.box, afterById.get(to)!.box) > LANDED_MM) cameAlong.push(to)
  }
  return { verdicts, cameAlong, gone, print: printDelta(o.printBefore, o.printAfter, o.whole), printFiles: o.printFiles }
}

/** A hole's faces exist only where it cuts: they must lie inside the box asked for (grown by the tolerance), and that is all. */
function holeError(faces: Box3, want: Box3): number {
  return Math.max(0, ...[0, 1, 2].flatMap(i => [want.min[i] - faces.min[i], faces.max[i] - want.max[i]])) <= LANDED_MM ? 0 : boxError(faces, want)
}

function missDetail(target: number, was: Box3, now: Box3, want: Box3, edits: Edit[]): string {
  const asked = [0, 0, 0]
  let onlyMoves = true
  for (const e of edits) {
    if (e.kind === 'move' && e.target === target) for (let a = 0; a < 3; a++) asked[a] += e.by[a]
    else if ((e.kind === 'rotate' || e.kind === 'resize') && e.target === target) onlyMoves = false
  }
  if (onlyMoves) {
    const moved = [0, 1, 2].map(a => centre(now)[a] - centre(was)[a])
    const said = [0, 1, 2].filter(a => Math.abs(asked[a]) > 1e-9 || Math.abs(moved[a]) > LANDED_MM).map(a => `moved ${tenth(moved[a])} of ${tenth(asked[a])} mm along ${AXES[a]}`)
    if (said.length) return said.join(', ')
  }
  const where = (b: Box3) => [0, 1, 2].map(a => `${AXES[a]} ${tenth(b.min[a])}..${tenth(b.max[a])}`).join(' ')
  return `its box is ${where(now)}, asked ${where(want)} (${tenth(boxError(now, want))} mm off)`
}

/**
 * The verdict for MakeModel's answer, inside `budget` characters: one line per edited thing, then what came
 * along, what went, the print checks and the print files; and what to do about a miss.
 */
export function outcomeLines(id: string, o: Outcome, names: { target: (t: Target) => string; after: (id: number) => string; before: (id: number) => string }, budget = 900): string[] {
  const landed = o.verdicts.filter(v => v.state === 'landed').length
  const head = `Edits from the 3D view (${id}): ${landed} of ${o.verdicts.length} landed.`
  const rows = o.verdicts.map(v => `- ${names.target(v.target)}: ${v.state === 'landed' ? `landed (within ${tenth(v.error)} mm)` : v.state === 'missed' ? `MISSED, ${v.detail}` : `could not tell where it went (${v.detail})`}`)
  const tail: string[] = []
  if (o.print.length) tail.push(`- print checks now: ${o.print.join('; ')}`)
  if (o.printFiles.length) tail.push(`- these print files hold a piece you changed: ${o.printFiles.join(', ')}. Build each, so its print checks run.`)
  if (o.verdicts.some(v => v.state === 'missed')) tail.push('A missed edit: fix it in the design and build again, unless the owner has said otherwise since.')
  if (o.verdicts.some(v => v.state === 'unfollowed')) tail.push('A part the check could not follow: say where it is now (its line), so the owner can see whether it landed.')
  const size = (ls: string[]) => ls.reduce((n, l) => n + l.length + 1, 0)
  const list = (label: string, ids: number[], name: (id: number) => string, room: number): string | null => {
    if (!ids.length) return null
    let line = `- ${label}: `
    for (let i = 0; i < ids.length; i++) {
      const next = `${i ? ', ' : ''}${name(ids[i])}`
      const more = ` … ${ids.length - i} more`
      if (line.length + next.length + (i + 1 < ids.length ? more.length : 0) > room) return `${line}${i ? '' : name(ids[0]).slice(0, 40)}${more}`
      line += next
    }
    return line
  }
  const out = [head]
  let room = budget - size([head]) - size(tail)
  for (const r of rows) {
    if (r.length + 1 > room) { out.push(`- … ${rows.length - out.length + 1} more`); room = 0; break }
    out.push(r); room -= r.length + 1
  }
  for (const [label, ids, name] of [['came along (tied to what was moved)', o.cameAlong, names.after], ['gone (no edit removed it)', o.gone, names.before]] as const) {
    if (room < 40) break
    const l = list(label, ids, name, room - 1)
    if (l) { out.push(l); room -= l.length + 1 }
  }
  return [...out, ...tail]
}
