/**
 * Where a slicer's supports would stand on the model itself rather than on the plate (2026-12-11, the skee-ball
 * head: its scoring board overhangs a floor the balls must roll on, and the supports Bambu Studio put between them
 * would have filled the space and could not be taken out).
 *
 * Every face that is an overhang by the build's own rule (`OVERHANG_COS`, `FIRST_LAYER_MM`, as `analyzeMesh`
 * counts it) is sampled about every 2 mm, and a line is dropped straight down from each sample to the first face
 * under it. Nothing under it: the support stands on the plate, which a slicer handles and a hand can reach. A face
 * under it: the support stands on the model, in the space between the two, and comes out only from where that
 * space can be reached. The samples over the model are gathered into places (5 mm cells that touch, overhung by the
 * same part or, untraced, at about the same height), and each place
 * says where it is, how high the faces over it are and what they would stand on, how many of its four sides the
 * model closes (a line along x and one along y through its middle, halfway up the space), and, with the traced
 * mesh's numbers, which parts make the faces over it and under it. Pure; about a millisecond a thousand samples.
 */
import { FIRST_LAYER_MM, fmt, OVERHANG_COS, type Mesh } from './mesh.js'
import { lineSpans } from './measure.js'

/** One place where supports would stand on the model. */
export type SupportPlace = {
  /** mm² of overhanging faces over this place. */
  area: number
  /** Where it is on the plate (x, y). */
  min: [number, number]
  max: [number, number]
  /** The heights of the faces that overhang here. */
  over: [number, number]
  /** The heights of the faces the supports would stand on. */
  under: [number, number]
  /** How many of its four sides (-x, +x, -y, +y) the model closes, halfway up the space under it. */
  closed: number
  /** The part numbers of the faces over it and under it, most area first; empty without the traced mesh. */
  overParts: number[]
  underParts: number[]
}

export type SupportReport = {
  /** mm² of overhanging faces, as `analyzeMesh` counts them. */
  overhang: number
  /** mm² of them over the model itself. */
  onModel: number
  /** The places, largest first, each at least `PLACE_MIN_MM2`; at most `PLACES_KEPT`. */
  places: SupportPlace[]
}

/** How far apart the samples on an overhanging face are, about (mm). */
const SAMPLE_MM = 2
/** The cells samples are gathered in; cells that touch are one place (mm). */
const CELL_MM = 5
/** A place under this is a speck (a fillet, a chamfer's lip) and is counted, not named (mm²). */
export const PLACE_MIN_MM2 = 50
export const PLACES_KEPT = 6
/** Untraced, neighbouring cells whose overhangs differ by more than this in height are two places (mm). */
const SAME_HEIGHT_MM = 5
/** The most samples one mesh gets; past it each face gets fewer, so a huge mesh stays quick. */
const SAMPLES_MAX = 40_000

export function supportsUnder(mesh: Mesh, minZ: number, tags?: Uint16Array): SupportReport {
  const t = mesh.tris
  // Every face that is not vertical, filed by the cells of a grid its box covers, so a line straight down meets
  // only the faces of its own cell.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (let i = 0; i < mesh.count * 9; i += 3) { x0 = Math.min(x0, t[i]); x1 = Math.max(x1, t[i]); y0 = Math.min(y0, t[i + 1]); y1 = Math.max(y1, t[i + 1]) }
  const report: SupportReport = { overhang: 0, onModel: 0, places: [] }
  if (!(x1 >= x0)) return report
  const G = Math.max(2, Math.min(10, Math.sqrt(((x1 - x0) * (y1 - y0)) / 4096)))
  const nx = Math.max(1, Math.ceil((x1 - x0) / G) + 1), ny = Math.max(1, Math.ceil((y1 - y0) / G) + 1)
  const grid = new Map<number, number[]>()
  const normalZ = new Float32Array(mesh.count)
  const overhangs: number[] = []
  let overhangArea = 0
  for (let i = 0; i < mesh.count; i++) {
    const o = i * 9
    const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2]
    const vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2]
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx
    const len = Math.hypot(cx, cy, cz)
    if (len === 0) continue
    normalZ[i] = cz / len
    const low = Math.min(t[o + 2], t[o + 5], t[o + 8])
    if (normalZ[i] < -OVERHANG_COS && low - minZ > FIRST_LAYER_MM) { overhangs.push(i); overhangArea += len / 2 }
    if (Math.abs(cz) < 1e-9) continue
    const ax = Math.floor((Math.min(t[o], t[o + 3], t[o + 6]) - x0) / G), bx = Math.floor((Math.max(t[o], t[o + 3], t[o + 6]) - x0) / G)
    const ay = Math.floor((Math.min(t[o + 1], t[o + 4], t[o + 7]) - y0) / G), by = Math.floor((Math.max(t[o + 1], t[o + 4], t[o + 7]) - y0) / G)
    for (let gx = ax; gx <= bx; gx++) for (let gy = ay; gy <= by; gy++) {
      const k = gx * ny + gy
      const list = grid.get(k)
      if (list) list.push(i); else grid.set(k, [i])
    }
  }
  report.overhang = overhangArea
  if (!overhangs.length) return report

  /** The first face straight under (x, y) below `z`: its index and height, or null when there is none. */
  const under = (x: number, y: number, z: number): { tri: number; z: number } | null => {
    const gx = Math.floor((x - x0) / G), gy = Math.floor((y - y0) / G)
    if (gx < 0 || gy < 0 || gx >= nx || gy >= ny) return null
    let best: { tri: number; z: number } | null = null
    for (const i of grid.get(gx * ny + gy) ?? []) {
      const o = i * 9
      const ax = t[o], ay = t[o + 1], bx = t[o + 3], by = t[o + 4], cx = t[o + 6], cy = t[o + 7]
      const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
      if (d === 0) continue
      const w0 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d
      const w1 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d
      const w2 = 1 - w0 - w1
      if (w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9) continue
      const hz = w0 * t[o + 2] + w1 * t[o + 5] + w2 * t[o + 8]
      if (hz < z - 0.05 && (!best || hz > best.z)) best = { tri: i, z: hz }
    }
    return best
  }

  // The samples over the model, gathered into cells.
  type Sample = { x: number; y: number; z: number; w: number; under: number; overTag: number; underTag: number }
  const cells = new Map<number, Sample[]>()
  const totalSamples = overhangs.reduce((n, i) => n + sampleCount(t, i, normalZ[i]), 0)
  const thin = Math.max(1, totalSamples / SAMPLES_MAX)
  const CW = Math.ceil((x1 - x0) / CELL_MM) + 2
  for (const i of overhangs) {
    const o = i * 9
    const area = triangleArea(t, o)
    const k = Math.max(1, Math.ceil(Math.sqrt(sampleCount(t, i, normalZ[i]) / thin) * Math.SQRT2))
    const points: [number, number][] = []
    for (let a = 0; a < k; a++) for (let b = 0; a + b < k; b++) points.push([(a + 1 / 3) / k, (b + 1 / 3) / k])
    const w = area / points.length
    for (const [u, v] of points) {
      const x = t[o] + u * (t[o + 3] - t[o]) + v * (t[o + 6] - t[o])
      const y = t[o + 1] + u * (t[o + 4] - t[o + 1]) + v * (t[o + 7] - t[o + 1])
      const z = t[o + 2] + u * (t[o + 5] - t[o + 2]) + v * (t[o + 8] - t[o + 2])
      const hit = under(x, y, z)
      if (!hit) continue
      report.onModel += w
      const key = Math.floor((x - x0) / CELL_MM) * CW + Math.floor((y - y0) / CELL_MM)
      const s: Sample = { x, y, z, w, under: hit.z, overTag: tags ? tags[i] : 0, underTag: tags ? tags[hit.tri] : 0 }
      const list = cells.get(key)
      if (list) list.push(s); else cells.set(key, [s])
    }
  }

  // Cells that touch (the eight around) are one place when the same thing overhangs them: the same part, as far as
  // the traced mesh says, else faces at about the same height. A board and the ramp beside it are two places.
  const keys = [...cells.keys()]
  const sameOf = new Map(keys.map(k => {
    const list = cells.get(k)!
    const w = list.reduce((n, s) => n + s.w, 0)
    return [k, { tag: tags ? byWeight(list, s => s.overTag)[0] ?? 0 : 0, z: list.reduce((n, s) => n + s.z * s.w, 0) / w }]
  }))
  const alike = (a: number, b: number): boolean => {
    const p = sameOf.get(a)!, q = sameOf.get(b)!
    return tags && p.tag && q.tag ? p.tag === q.tag : Math.abs(p.z - q.z) <= SAME_HEIGHT_MM
  }
  const parent = new Map(keys.map(k => [k, k]))
  const find = (k: number): number => { let r = k; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(k, r); return r }
  for (const k of keys) {
    const cx = Math.floor(k / CW), cy = k % CW
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const n = (cx + dx) * CW + cy + dy
      if ((dx || dy) && cells.has(n) && alike(k, n)) { const a = find(k), b = find(n); if (a !== b) parent.set(a, b) }
    }
  }
  const groups = new Map<number, Sample[]>()
  for (const k of keys) { const r = find(k); const g = groups.get(r); const s = cells.get(k)!; if (g) g.push(...s); else groups.set(r, [...s]) }

  const places: SupportPlace[] = []
  for (const samples of groups.values()) {
    const area = samples.reduce((n, s) => n + s.w, 0)
    if (area < PLACE_MIN_MM2) continue
    const xs = samples.map(s => s.x), ys = samples.map(s => s.y)
    const mx = samples.reduce((n, s) => n + s.x * s.w, 0) / area, my = samples.reduce((n, s) => n + s.y * s.w, 0) / area
    const zOver = samples.reduce((n, s) => n + s.z * s.w, 0) / area, zUnder = samples.reduce((n, s) => n + s.under * s.w, 0) / area
    places.push({
      area,
      min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)],
      over: [Math.min(...samples.map(s => s.z)), Math.max(...samples.map(s => s.z))],
      under: [Math.min(...samples.map(s => s.under)), Math.max(...samples.map(s => s.under))],
      closed: closedSides(mesh, mx, my, (zOver + zUnder) / 2),
      overParts: tags ? byWeight(samples, s => s.overTag) : [],
      underParts: tags ? byWeight(samples, s => s.underTag) : [],
    })
  }
  places.sort((a, b) => b.area - a.area)
  report.places = places.slice(0, PLACES_KEPT)
  return report
}

function triangleArea(t: Float32Array, o: number): number {
  const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2]
  const vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2]
  return Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2
}

/** About one sample for each `SAMPLE_MM` square of the face's shadow on the plate. */
function sampleCount(t: Float32Array, i: number, nz: number): number {
  return Math.max(1, Math.ceil((triangleArea(t, i * 9) * Math.abs(nz)) / (SAMPLE_MM * SAMPLE_MM)))
}

/** The part numbers of a place's samples, most area first; 0 (a face no part claims) left out. */
function byWeight<T extends { w: number }>(samples: T[], tag: (s: T) => number): number[] {
  const sum = new Map<number, number>()
  for (const s of samples) { const k = tag(s); if (k) sum.set(k, (sum.get(k) ?? 0) + s.w) }
  return [...sum].sort((a, b) => b[1] - a[1]).map(([k]) => k)
}

/** How many of the four sides of (x, y) the model closes at height z: material on the line before and after it. */
function closedSides(mesh: Mesh, x: number, y: number, z: number): number {
  let n = 0
  for (const [axis, at, u, v] of [['x', x, y, z], ['y', y, x, z]] as const) {
    const spans = lineSpans(mesh, axis, u, v).spans
    if (spans.some(([a, b]) => a <= at && at <= b)) continue  // the middle is in material: the place is not one space
    if (spans.some(([, b]) => b < at)) n++
    if (spans.some(([a]) => a > at)) n++
  }
  return n
}

/** A place in words for the model: where, what over what, how far, how closed in, and which lines when known. */
export function supportsText(r: SupportReport, nameOf?: (part: number) => string | null): string[] {
  if (r.onModel < 100) return []
  const tenth = (n: number): string => (Math.round(n * 10) / 10).toString()
  const cm2 = (mm2: number): string => fmt(mm2 / 100)
  const names = (parts: number[]): string => {
    if (!nameOf) return ''
    const seen = [...new Set(parts.map(p => nameOf(p)).filter((s): s is string => !!s))].slice(0, 3)
    return seen.join(', ')
  }
  const lines = r.places.map((p, i) => {
    const over = names(p.overParts), under = names(p.underParts)
    const who = !over && !under ? '' : over && over === under ? ` — ${over}, over its own faces` : ` — ${over || 'faces'} over ${under || 'faces'}`
    return `- ${i + 1}: x ${tenth(p.min[0])}..${tenth(p.max[0])} y ${tenth(p.min[1])}..${tenth(p.max[1])}: faces at z ${tenth(p.over[0])}..${tenth(p.over[1])} over the model at z ${tenth(p.under[0])}..${tenth(p.under[1])}, ${cm2(p.area)} cm², closed in on ${p.closed} of 4 sides${who}`
  })
  return [
    `Supports on the model: ${cm2(r.onModel)} of the ${cm2(r.overhang)} cm² of overhang is over the model itself, not the plate, so the slicer's supports would stand on the model and fill the space under it, and they come out only where pliers can reach:`,
    ...lines,
    'Where such a space must stay open (a ball\'s or a part\'s path, a channel, a pocket) or is closed in, do not print it with supports: split the piece so no part overhangs another — give the overhanging part its own print file, laid with its flat side on the plate, and a joint to the rest (pegs in holes or a slot, 0.2 to 0.3 mm clearance) — or, for a small lip, reshape it so nothing overhangs: run it down to what is under it, or put a 45° wedge under it. Then build and slice each piece.',
  ]
}
