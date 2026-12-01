/**
 * engine/print3d/measure.ts — what a mesh is, in numbers the chat model can read.
 *
 * The chat model cannot see. Its one look is the image box's small vision
 * model, which answers in words and is no ruler: in the chat of F272 it was
 * asked sixteen times and put one mouth at 25 mm and at 50 mm, on the left and
 * on the right. So a mesh is described here from its triangles.
 *
 * `cutMesh` is where a plane across an axis cuts the mesh: closed outlines,
 * each an island of material with the holes in it, a round one by its
 * diameter. `cutText` says a cut in a few lines, and counts outlines that are
 * alike once ("20 alike round a circle, gaps about 1.8"), which is what a row
 * of slots, teeth or bolt holes is. `lineSpans` is where a straight line along
 * an axis passes through material: a floor's height, a wall's thickness, a
 * hole. `surveyLines` is a mesh cut level by level, for a model nobody has
 * described yet (a file the owner downloaded).
 *
 * Pure: no files, no clock. Every number is in the mesh's units, which for a
 * print are mm. Corners are welded on their exact coordinates, as in
 * `mesh.ts`: OpenSCAD and slicers write shared corners with the same bytes.
 */
import type { Mesh } from './mesh.js'

export type Axis = 'x' | 'y' | 'z'
export const AXES: readonly Axis[] = ['x', 'y', 'z']
const INDEX: Record<Axis, number> = { x: 0, y: 1, z: 2 }

/** The two axes an outline of a cut across `axis` is drawn in, and a line along `axis` is placed by. */
export function across(axis: Axis): [Axis, Axis] {
  return axis === 'z' ? ['x', 'y'] : axis === 'x' ? ['y', 'z'] : ['x', 'z']
}

/**
 * One thing to measure on a mesh: a cut across an axis at a place on it, or a line along an axis through a point
 * given by the other two axes (in the order of `across`).
 */
export type Measure = { cut: Axis; at: number } | { line: Axis; through: [number, number] }
/** How many a call may ask for. */
export const MEASURES_MAX = 8

export type Outline = {
  /** Corners as pairs (u v) in the cut's own two axes; the last joins the first. */
  points: Float64Array
  /** mm², of the outline alone (holes not taken off). */
  area: number
  centre: [number, number]
  min: [number, number]
  max: [number, number]
  /** Its diameter when it is round (twelve corners or more, all within 2.5 % of one radius), else null. */
  round: number | null
}
export type Island = Outline & { holes: Outline[] }
export type Cut = {
  axis: Axis
  at: number
  /** Largest first. */
  islands: Island[]
  /** Outlines that did not close: the mesh is open where the plane passes. */
  open: number
  /** Outlines past `OUTLINES_MAX`, the smallest: counted, not listed. */
  more: number
}

/** More outlines than this in one cut are counted, not nested: a noisy mesh can be cut into thousands of specks. */
const OUTLINES_MAX = 400
const ROUND_CORNERS = 12
const ROUND_TOLERANCE = 0.025

/**
 * Where the plane `axis = at` cuts the mesh. A corner that lies on the plane
 * counts as above it, so a cut level with a flat top shows what is under that
 * top, and one level with a flat bottom shows nothing.
 */
export function cutMesh(mesh: Mesh, axis: Axis, at: number): Cut {
  const t = mesh.tris
  const k = INDEX[axis]
  const [ua, va] = across(axis).map(a => INDEX[a])

  // The corners of the triangles the plane passes through, welded; and for each such triangle the two of its
  // edges the plane crosses. An outline runs from triangle to triangle through those edges.
  const corner = new Map<string, number>()
  const cu: number[] = [], cv: number[] = [], cd: number[] = []
  const idOf = (o: number): number => {
    const key = `${t[o]},${t[o + 1]},${t[o + 2]}`
    let id = corner.get(key)
    if (id === undefined) { id = cu.length; corner.set(key, id); cu.push(t[o + ua]); cv.push(t[o + va]); cd.push(t[o + k] - at) }
    return id
  }
  const edgeOf = new Map<number, number>()
  const eu: number[] = [], ev: number[] = []
  const edgeTris: number[][] = []
  const edge = (a: number, b: number): number => {
    const lo = a < b ? a : b, hi = a < b ? b : a
    const key = lo * 67108864 + hi
    let e = edgeOf.get(key)
    if (e === undefined) {
      e = eu.length
      edgeOf.set(key, e)
      // Always from the lower corner, so both triangles of an edge get the same point to the last bit.
      const s = cd[lo] / (cd[lo] - cd[hi])
      eu.push(cu[lo] + s * (cu[hi] - cu[lo]))
      ev.push(cv[lo] + s * (cv[hi] - cv[lo]))
      edgeTris.push([])
    }
    return e
  }
  const first: number[] = [], second: number[] = []
  for (let i = 0; i < mesh.count; i++) {
    const o = i * 9
    const up0 = t[o + k] - at >= 0, up1 = t[o + 3 + k] - at >= 0, up2 = t[o + 6 + k] - at >= 0
    if (up0 === up1 && up1 === up2) continue
    const v = [idOf(o), idOf(o + 3), idOf(o + 6)]
    const lone = up0 !== up1 && up0 !== up2 ? 0 : up1 !== up0 && up1 !== up2 ? 1 : 2
    const l = v[lone], p = v[(lone + 1) % 3], q = v[(lone + 2) % 3]
    if (p === q) continue // a triangle with no area: its neighbours share the one edge it would cross twice
    const e1 = edge(l, p), e2 = edge(l, q)
    const n = first.length
    first.push(e1); second.push(e2)
    edgeTris[e1].push(n); edgeTris[e2].push(n)
  }

  const count = first.length
  const seen = new Uint8Array(count)
  const found: Outline[] = []
  let open = 0
  for (let s = 0; s < count; s++) {
    if (seen[s]) continue
    const start = first[s]
    const path: number[] = []
    let cur = s, came = start, closed = false
    for (;;) {
      seen[cur] = 1
      const out = first[cur] === came ? second[cur] : first[cur]
      path.push(out)
      if (out === start) { closed = true; break }
      let next = -1
      for (const cand of edgeTris[out]) if (cand !== cur && !seen[cand]) { next = cand; break }
      if (next < 0) break
      cur = next
      came = out
    }
    if (!closed) { open++; continue }
    const outline = outlineOf(path, eu, ev)
    if (outline) found.push(outline)
  }

  found.sort((a, b) => b.area - a.area)
  const more = Math.max(0, found.length - OUTLINES_MAX)
  const kept = found.slice(0, OUTLINES_MAX)
  // Nesting: an outline inside an odd number of others is a hole of the smallest one around it.
  const depth = new Int32Array(kept.length)
  const parent = new Int32Array(kept.length).fill(-1)
  for (let i = 1; i < kept.length; i++) {
    const pu = kept[i].points[0], pv = kept[i].points[1]
    for (let j = i - 1; j >= 0; j--) {
      const o = kept[j]
      if (pu < o.min[0] || pu > o.max[0] || pv < o.min[1] || pv > o.max[1]) continue
      if (inside(o.points, pu, pv)) { parent[i] = j; depth[i] = depth[j] + 1; break }
    }
  }
  const islands: Island[] = []
  const islandAt = new Map<number, Island>()
  for (let i = 0; i < kept.length; i++) {
    if (depth[i] % 2 === 0) { const isl: Island = { ...kept[i], holes: [] }; islandAt.set(i, isl); islands.push(isl) }
    else islandAt.get(parent[i])?.holes.push(kept[i])
  }
  return { axis, at, islands, open, more }
}

/** A closed path of crossed edges as an outline; null when it encloses nothing. */
function outlineOf(path: number[], eu: number[], ev: number[]): Outline | null {
  const pts: number[] = []
  for (const e of path) {
    const n = pts.length
    if (n >= 2 && pts[n - 2] === eu[e] && pts[n - 1] === ev[e]) continue
    pts.push(eu[e], ev[e])
  }
  while (pts.length >= 4 && pts[0] === pts[pts.length - 2] && pts[1] === pts[pts.length - 1]) pts.length -= 2
  const n = pts.length / 2
  if (n < 3) return null
  let twice = 0, sx = 0, sy = 0
  const min: [number, number] = [Infinity, Infinity], max: [number, number] = [-Infinity, -Infinity]
  for (let i = 0; i < n; i++) {
    const x0 = pts[i * 2], y0 = pts[i * 2 + 1], j = (i + 1) % n, x1 = pts[j * 2], y1 = pts[j * 2 + 1]
    const w = x0 * y1 - x1 * y0
    twice += w
    sx += (x0 + x1) * w
    sy += (y0 + y1) * w
    if (x0 < min[0]) min[0] = x0
    if (x0 > max[0]) max[0] = x0
    if (y0 < min[1]) min[1] = y0
    if (y0 > max[1]) max[1] = y0
  }
  const area = Math.abs(twice) / 2
  if (!(area > 1e-9)) return null
  const centre: [number, number] = [sx / (3 * twice), sy / (3 * twice)]
  let round: number | null = null
  if (n >= ROUND_CORNERS) {
    let sum = 0, far = 0, near = Infinity
    for (let i = 0; i < n; i++) {
      const r = Math.hypot(pts[i * 2] - centre[0], pts[i * 2 + 1] - centre[1])
      sum += r
      if (r > far) far = r
      if (r < near) near = r
    }
    const mean = sum / n
    // The diameter is the farthest corner's: a drawn circle is a polygon with its corners on the circle.
    if (mean > 0 && far - mean <= ROUND_TOLERANCE * mean && mean - near <= ROUND_TOLERANCE * mean) round = 2 * far
  }
  return { points: Float64Array.from(pts), area, centre, min, max, round }
}

/** Whether (u, v) lies inside a closed outline: a ray to the right crosses it an odd number of times. */
function inside(pts: Float64Array, u: number, v: number): boolean {
  const n = pts.length / 2
  let odd = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i * 2], yi = pts[i * 2 + 1], xj = pts[j * 2], yj = pts[j * 2 + 1]
    if (yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) odd = !odd
  }
  return odd
}

const n1 = (x: number): string => {
  const r = Math.round(x * 10) / 10
  return (r === 0 ? 0 : r).toString()
}
const span = (lo: number, hi: number): string => `${n1(lo)}..${n1(hi)}`

type Kind = { island: boolean }
type Phrase = { text: string; weight: number }

/** One outline in words: a round one by its diameter and centre, any other by its box. */
function one(o: Outline, names: [Axis, Axis], kind: Kind): string {
  const [a, b] = names
  if (o.round !== null) return `${kind.island ? 'a solid round' : 'a round hole'} Ø ${n1(o.round)}, centre ${a} ${n1(o.centre[0])} ${b} ${n1(o.centre[1])}`
  // A piece that fills little of its box is a thin or bent shape (an L, a U, the wall of something hollow cut lengthwise).
  const share = o.area / ((o.max[0] - o.min[0]) * (o.max[1] - o.min[1]))
  const thin = kind.island && share < 0.5 ? `, filling ${Math.max(1, Math.round(share * 100))} % of that box` : ''
  return `${kind.island ? 'a piece' : 'a hole'} ${n1(o.max[0] - o.min[0])} × ${n1(o.max[1] - o.min[1])} at ${a} ${span(o.min[0], o.max[0])} ${b} ${span(o.min[1], o.max[1])}${thin}`
}

/** The circle through the centres of a set of outlines, when there are four or more and they lie on one. */
function circleThrough(set: Outline[]): { cx: number; cy: number; r: number } | null {
  if (set.length < 4) return null
  // Least squares for x² + y² + D·x + E·y + F = 0, about the mean so the numbers stay small.
  let mx = 0, my = 0
  for (const o of set) { mx += o.centre[0]; my += o.centre[1] }
  mx /= set.length; my /= set.length
  let sxx = 0, sxy = 0, syy = 0, sxz = 0, syz = 0, sz = 0
  for (const o of set) {
    const x = o.centre[0] - mx, y = o.centre[1] - my, z = x * x + y * y
    sxx += x * x; sxy += x * y; syy += y * y; sxz += x * z; syz += y * z; sz += z
  }
  const det = sxx * syy - sxy * sxy
  if (!(Math.abs(det) > 1e-9)) return null
  const cx = (sxz * syy - syz * sxy) / (2 * det), cy = (syz * sxx - sxz * sxy) / (2 * det)
  const r = Math.sqrt(cx * cx + cy * cy + sz / set.length)
  if (!(r > 0) || !Number.isFinite(r)) return null
  // Centres in a row fit a circle too, a huge one: the set must span a sixth of its circle or more.
  let reach = 0
  for (const o of set) for (const p of set) reach = Math.max(reach, Math.hypot(o.centre[0] - p.centre[0], o.centre[1] - p.centre[1]))
  if (r > reach) return null
  const slack = Math.max(0.03 * r, 0.2)
  for (const o of set) if (Math.abs(Math.hypot(o.centre[0] - mx - cx, o.centre[1] - my - cy) - r) > slack) return null
  return { cx: cx + mx, cy: cy + my, r }
}

/** A set of outlines without holes in words: the ones that are alike counted once, the rest one by one; biggest first. */
function phrases(set: Outline[], names: [Axis, Axis], kind: Kind): Phrase[] {
  const [a, b] = names
  const left = [...set].sort((x, y) => y.area - x.area)
  const out: Phrase[] = []
  while (left.length) {
    const head = left.shift()!
    const long = Math.max(head.max[0] - head.min[0], head.max[1] - head.min[1])
    const alike: Outline[] = [head]
    for (let i = 0; i < left.length;) {
      const o = left[i]
      const l = Math.max(o.max[0] - o.min[0], o.max[1] - o.min[1])
      if (o.area >= head.area * 0.8 && l >= long * 0.8 && l <= long * 1.25 && (o.round === null) === (head.round === null)) { alike.push(o); left.splice(i, 1) } else i++
    }
    if (alike.length < 3) {
      // Two alike are said one by one; the second goes back and is judged as a head of its own.
      out.push({ text: one(head, names, kind), weight: head.area })
      left.unshift(...alike.slice(1))
      continue
    }
    const weight = alike.reduce((s, o) => s + o.area, 0)
    const what = kind.island ? (head.round !== null ? 'solid rounds' : 'pieces') : head.round !== null ? 'round holes' : 'holes'
    const each = head.round !== null ? `Ø ${n1(mean(alike.map(o => o.round!)))}` : null
    const ring = circleThrough(alike)
    if (!ring) {
      let lo0 = Infinity, hi0 = -Infinity, lo1 = Infinity, hi1 = -Infinity
      for (const o of alike) { lo0 = Math.min(lo0, o.min[0]); hi0 = Math.max(hi0, o.max[0]); lo1 = Math.min(lo1, o.min[1]); hi1 = Math.max(hi1, o.max[1]) }
      const size = each ?? `about ${n1(mean(alike.map(o => o.max[0] - o.min[0])))} × ${n1(mean(alike.map(o => o.max[1] - o.min[1])))}`
      out.push({ text: `${alike.length} ${what} alike, each ${size}, between ${a} ${span(lo0, hi0)} ${b} ${span(lo1, hi1)}`, weight })
      continue
    }
    // Round the circle: how far each runs along it and across it, and whether they are evenly spaced.
    const angles = alike.map(o => Math.atan2(o.centre[1] - ring.cy, o.centre[0] - ring.cx)).sort((x, y) => x - y)
    const step = (2 * Math.PI) / alike.length
    let even = true
    for (let i = 0; i < angles.length; i++) {
      const d = i + 1 < angles.length ? angles[i + 1] - angles[i] : angles[0] + 2 * Math.PI - angles[i]
      if (d > step * 1.35 || d < step * 0.65) { even = false; break }
    }
    let along = 0, acrossIt = 0
    for (const o of alike) {
      const mid = Math.atan2(o.centre[1] - ring.cy, o.centre[0] - ring.cx)
      let lo = Infinity, hi = -Infinity, near = Infinity, far = -Infinity
      for (let i = 0; i < o.points.length; i += 2) {
        const dx = o.points[i] - ring.cx, dy = o.points[i + 1] - ring.cy
        let d = Math.atan2(dy, dx) - mid
        if (d > Math.PI) d -= 2 * Math.PI
        if (d < -Math.PI) d += 2 * Math.PI
        const r = Math.hypot(dx, dy)
        if (d < lo) lo = d
        if (d > hi) hi = d
        if (r < near) near = r
        if (r > far) far = r
      }
      along += (hi - lo) * ring.r
      acrossIt += far - near
    }
    along /= alike.length
    acrossIt /= alike.length
    const gap = step * ring.r - along
    const size = each ?? `about ${n1(along)} along the circle and ${n1(acrossIt)} across it`
    out.push({
      text: `${alike.length} ${what} alike round a circle Ø ${n1(2 * ring.r)} centred ${a} ${n1(ring.cx)} ${b} ${n1(ring.cy)}, ${even ? 'evenly spaced' : 'not evenly spaced'}: each ${size}${even && gap > 0.05 ? `, gaps about ${n1(gap)}` : ''}`,
      weight,
    })
  }
  return out.sort((x, y) => y.weight - x.weight)
}

function mean(v: number[]): number { return v.reduce((s, x) => s + x, 0) / v.length }

/** The outlines of a cut as phrases, biggest first: rings, islands with what is cut out of them, and the alike counted once. */
function cutPhrases(cut: Cut): Phrase[] {
  const names = across(cut.axis)
  const [a, b] = names
  const plain: Outline[] = []
  const out: Phrase[] = []
  for (const isl of cut.islands) {
    if (isl.holes.length === 0) { plain.push(isl); continue }
    const h = isl.holes[0]
    if (isl.holes.length === 1 && isl.round !== null && h.round !== null && Math.hypot(isl.centre[0] - h.centre[0], isl.centre[1] - h.centre[1]) <= Math.max(0.3, 0.02 * isl.round)) {
      out.push({ text: `a ring Ø ${n1(isl.round)} outside, Ø ${n1(h.round)} inside (wall ${n1((isl.round - h.round) / 2)}), centre ${a} ${n1(isl.centre[0])} ${b} ${n1(isl.centre[1])}`, weight: isl.area })
      continue
    }
    const holes = phrases(isl.holes, names, { island: false })
    const shown = holes.slice(0, 3).map(p => p.text).join('; ')
    out.push({ text: `${one(isl, names, { island: true })}, with ${shown}${holes.length > 3 ? `; and ${holes.length - 3} more kinds of hole` : ''}`, weight: isl.area })
  }
  out.push(...phrases(plain, names, { island: true }))
  return out.sort((x, y) => y.weight - x.weight)
}

function trailer(cut: Cut): string {
  return `${cut.more ? ` ${cut.more.toLocaleString('en-US')} smaller outlines are not listed.` : ''}${cut.open ? ' An outline there does not close: the mesh is open where this plane passes.' : ''}`
}

/** A cut for the model's eyes: a heading and one line an outline or a set of alike ones, biggest first, at most `kinds` lines. */
export function cutText(cut: Cut, kinds = 6): string[] {
  const [a, b] = across(cut.axis)
  const list = cutPhrases(cut)
  if (list.length === 0) return [`Cut across ${cut.axis} at ${n1(cut.at)}: no material there.${trailer(cut)}`]
  const total = cut.islands.reduce((s, i) => s + 1 + i.holes.length, 0)
  return [
    `Cut across ${cut.axis} at ${n1(cut.at)} (${total} outline${total === 1 ? '' : 's'}; ${a} and ${b} in mm):${trailer(cut)}`,
    ...list.slice(0, kinds).map(p => `- ${p.text}`),
    ...(list.length > kinds ? [`- … and ${list.length - kinds} smaller kinds of outline`] : []),
  ]
}

export type Spans = {
  /** Each stretch of material along the line, from its start to its end. */
  spans: [number, number][]
  /** False when the faces on the line did not pair up as in and out (an open or inside-out mesh): the spans are a best reading. */
  clean: boolean
}

/**
 * Where the line along `axis` through (`u`, `v`) (the other two axes, in the
 * order of `across`) passes through material. The line is moved a hundred
 * thousandth of a millimetre off the asked place, so it does not run exactly
 * along a shared edge and count one wall twice.
 */
export function lineSpans(mesh: Mesh, axis: Axis, u: number, v: number): Spans {
  const t = mesh.tris
  const k = INDEX[axis]
  const [ua, va] = across(axis).map(a => INDEX[a])
  const pu = u + 1.3e-5, pv = v + 0.7e-5
  // For y the pair (x, z) is left-handed: the sign of the flat area is the other way round from the face's look.
  const flip = axis === 'y' ? -1 : 1
  const hits: { at: number; out: boolean }[] = []
  for (let i = 0; i < mesh.count; i++) {
    const o = i * 9
    const ax = t[o + ua], ay = t[o + va], bx = t[o + 3 + ua], by = t[o + 3 + va], cx = t[o + 6 + ua], cy = t[o + 6 + va]
    if ((pu < ax && pu < bx && pu < cx) || (pu > ax && pu > bx && pu > cx) || (pv < ay && pv < by && pv < cy) || (pv > ay && pv > by && pv > cy)) continue
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
    if (area === 0) continue
    const w0 = ((bx - pu) * (cy - pv) - (cx - pu) * (by - pv)) / area
    const w1 = ((cx - pu) * (ay - pv) - (ax - pu) * (cy - pv)) / area
    const w2 = 1 - w0 - w1
    if (w0 < 0 || w1 < 0 || w2 < 0) continue
    hits.push({ at: w0 * t[o + k] + w1 * t[o + 3 + k] + w2 * t[o + 6 + k], out: area * flip > 0 })
  }
  hits.sort((x, y) => x.at - y.at)
  const spans: [number, number][] = []
  let depth = 0, start = 0, clean = true
  for (const h of hits) {
    if (!h.out) { if (depth === 0) start = h.at; depth++ } else {
      depth--
      if (depth < 0) { clean = false; break }
      if (depth === 0) spans.push([start, h.at])
    }
  }
  if (depth !== 0) clean = false
  if (!clean) {
    // Faces that do not say in and out: every second crossing is taken as leaving.
    spans.length = 0
    for (let i = 0; i + 1 < hits.length; i += 2) spans.push([hits[i].at, hits[i + 1].at])
  }
  const merged: [number, number][] = []
  for (const s of spans) {
    const last = merged[merged.length - 1]
    if (last && s[0] - last[1] < 1e-4) last[1] = s[1]
    else if (s[1] - s[0] > 1e-6) merged.push([s[0], s[1]])
  }
  return { spans: merged, clean }
}

/** A line's reading for the model's eyes. */
export function lineText(axis: Axis, u: number, v: number, r: Spans): string {
  const [a, b] = across(axis)
  const head = `Line along ${axis} through ${a} ${n1(u)} ${b} ${n1(v)}`
  if (r.spans.length === 0) return `${head}: no material on it (open space there: a hole, a hollow, or beside the model).`
  const list = r.spans.slice(0, 8).map(s => `${axis} ${span(s[0], s[1])} (${n1(s[1] - s[0])} thick)`).join('; ')
  return `${head}: material at ${list}${r.spans.length > 8 ? `; and ${r.spans.length - 8} more stretches` : ''}.${r.clean ? '' : ' (The mesh is open or inside out on this line: read these with care.)'}`
}

/**
 * The upright axis a mesh is turned about, when it has one: the centre most of its round outlines share, over
 * the survey's levels, each outline weighing as much as its diameter. A bowl with a tube beside it has two such
 * centres, and the bowl's wins. Null for a mesh with nothing round in it. It is where a cut shows the most: the
 * middle of the material of that bowl lies 17 mm off its axis, pulled over by the tube.
 */
export function roundAxis(mesh: Mesh, min: number[], max: number[]): [number, number] | null {
  const height = max[2] - min[2]
  if (!(height > 0)) return null
  const found = new Map<string, { x: number; y: number; w: number }>()
  const add = (o: Outline): void => {
    if (o.round === null) return
    const key = `${Math.round(o.centre[0])},${Math.round(o.centre[1])}`
    const f = found.get(key) ?? { x: 0, y: 0, w: 0 }
    f.x += o.centre[0] * o.round; f.y += o.centre[1] * o.round; f.w += o.round
    found.set(key, f)
  }
  for (const share of SURVEY_LEVELS) {
    for (const isl of cutMesh(mesh, 'z', min[2] + share * height).islands) { add(isl); isl.holes.forEach(add) }
  }
  let best: { x: number; y: number; w: number } | null = null
  for (const f of found.values()) if (!best || f.w > best.w) best = f
  return best ? [best.x / best.w, best.y / best.w] : null
}

/** The levels a survey cuts at, as shares of the height: near the bottom, five through the body, near the top. */
const SURVEY_LEVELS = [0.04, 0.18, 0.34, 0.5, 0.66, 0.82, 0.96]

/**
 * A mesh nobody has described, cut across z level by level: one line a level,
 * its biggest outlines in words. Kept inside `budget` characters.
 */
export function surveyLines(mesh: Mesh, min: number[], max: number[], budget = 1700): string[] {
  const height = max[2] - min[2]
  if (!(height > 0)) return []
  const out = ['What is in it, cut across z level by level (x and y in mm; each line is one height, biggest outline first):']
  let used = out[0].length
  for (const share of SURVEY_LEVELS) {
    const at = min[2] + share * height
    const cut = cutMesh(mesh, 'z', at)
    const list = cutPhrases(cut)
    const shown = list.slice(0, 3).map(p => p.text).join('; ')
    const line = `- z ${n1(at)}: ${list.length ? shown : 'no material'}${list.length > 3 ? `; and ${list.length - 3} smaller kinds` : ''}${cut.open ? ' (an outline does not close)' : ''}`
    if (used + line.length > budget && out.length > 1) { out.push('- … (more levels left out to keep this short)'); break }
    out.push(line)
    used += line.length
  }
  return out
}
