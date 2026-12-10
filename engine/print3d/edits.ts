/**
 * engine/print3d/edits.ts — where each edit the owner makes in the 3D view puts a part (2026-12-10; design
 * `docs/decisions/2026-12-10-edit-in-3d-view.md`).
 *
 * The owner moves, turns, stretches, copies and adds pieces in the dashboard's 3D view and presses Apply; CynCo
 * writes the edits into the design and MakeModel builds it. This module says where each edited thing should be
 * afterwards, as triangles and a box, from the triangles of the parts mesh the view showed: the Apply records
 * those target boxes, and MakeModel holds the build to them (`editCheck.ts`). The page does the same arithmetic
 * for its preview, and a test holds the two to each other.
 *
 * A part turns the way its own statement turns it: about its hinge (`Unit.hinge`, `parts.ts`), whose point and
 * axes are the frame before that rotate, and so do not turn with it. A part with no hinge turns about the middle
 * of its box, on the plate's axes. Resize stretches along the part's own axes (`Unit.frame`), keeping one face.
 * Pure: no files.
 */
import type { Frame3, Hinge, Vec3 } from './parts.js'

export type { Vec3 }
export type Box3 = { min: Vec3; max: Vec3 }
/** A part by its number, or something an earlier edit of the same Apply made: c1 … a copy, s1 … a shape, d1 … a description. */
export type Target = number | string
export type ShapeKind = 'box' | 'cylinder' | 'wedge'
export type Edit =
  | { kind: 'move'; target: Target; by: Vec3 }
  /** About the target's hinge axis `axis`; a target with no hinge turns about its box's middle on the plate's axis. */
  | { kind: 'rotate'; target: Target; axis: 0 | 1 | 2; degrees: number }
  /** Along the target's own axis `axis`, to `size` mm; the face at `keep` stays where it is. */
  | { kind: 'resize'; target: Target; axis: 0 | 1 | 2; size: number; keep: 'min' | 'max' }
  /** A second of the part, in the same place (the page moves it 10 mm aside with a move of its own). */
  | { kind: 'copy'; of: number; handle: string }
  /** `size` X × Y × Z (a cylinder's is [diameter, diameter, height], its axis along Z); `at` the low corner of its box. */
  | { kind: 'add'; handle: string; shape: ShapeKind; size: Vec3; at: Vec3; hole: boolean }
  /** A piece described in words, at the spot the owner clicked on a face that looks along `normal`. */
  | { kind: 'describe'; handle: string; at: Vec3; normal: Vec3; words: string }

/** `corners`: the solid's own box as the trace placed it (eight points), when the trace knew it; turned with the part. */
export type Shaped = { triangles: Float32Array; hinge: Hinge | null; frame: Frame3 | null; corners?: Vec3[] | null }
/** `solidBox`: the box of the turned corners, the whole solid's, where the faces' box may be cut by a union. */
export type Placed = Omit<Shaped, 'corners'> & { box: Box3; ownBox: Box3; hole: boolean; solidBox: Box3 | null }

export const EDITS_MAX = 20
export const MOVE_MAX_MM = 1000
export const SIZE_MIN_MM = 0.2
export const SIZE_MAX_MM = 1000
export const WORDS_MAX = 500
/** Where a shape or a description may be put: far past any plate, a bound on nonsense only. */
const PLACE_MAX_MM = 10_000
const CYLINDER_SIDES = 48
const PLATE: Frame3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

const dot = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

export function boxOf(t: Float32Array): Box3 {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < t.length; i++) { const a = i % 3, v = t[i]; if (v < min[a]) min[a] = v; if (v > max[a]) max[a] = v }
  return { min, max }
}

/** The box of the triangles in a frame's own coordinates (each point's three dot products with its axes). */
export function ownBoxOf(t: Float32Array, frame: Frame3 | null): Box3 {
  const f = frame ?? PLATE
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < t.length; i += 3) {
    const p = [t[i], t[i + 1], t[i + 2]]
    for (let a = 0; a < 3; a++) { const v = dot(f[a], p); if (v < min[a]) min[a] = v; if (v > max[a]) max[a] = v }
  }
  return { min, max }
}

/** The triangles of a plain shape whose box is `at` .. `at + size`. */
export function shapeTriangles(shape: ShapeKind, size: Vec3, at: Vec3): Float32Array {
  const [x0, y0, z0] = at, x1 = x0 + size[0], y1 = y0 + size[1], z1 = z0 + size[2]
  const out: number[] = []
  const tri = (a: number[], b: number[], c: number[]) => out.push(...a, ...b, ...c)
  const quad = (a: number[], b: number[], c: number[], d: number[]) => { tri(a, b, c); tri(a, c, d) }
  if (shape === 'box') {
    quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0])
    quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1])
    quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1])
    quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0])
    quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0])
    quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1])
  } else if (shape === 'wedge') {
    // Low along the -X edge, full height at +X: the plain ramp.
    quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0])
    quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1])
    quad([x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0])
    tri([x0, y0, z0], [x1, y0, z0], [x1, y0, z1])
    tri([x0, y1, z0], [x1, y1, z1], [x1, y1, z0])
  } else {
    const r = size[0] / 2, cx = x0 + r, cy = y0 + r
    const ring = (k: number): [number, number] => {
      const a = (2 * Math.PI * k) / CYLINDER_SIDES
      // Exact at the four quarter turns, so the box is the cylinder's to the last digit.
      const c = k % (CYLINDER_SIDES / 4) === 0 ? [1, 0, -1, 0][(k / (CYLINDER_SIDES / 4)) % 4] : Math.cos(a)
      const s = k % (CYLINDER_SIDES / 4) === 0 ? [0, 1, 0, -1][(k / (CYLINDER_SIDES / 4)) % 4] : Math.sin(a)
      return [cx + r * c, cy + r * s]
    }
    for (let k = 0; k < CYLINDER_SIDES; k++) {
      const [ax, ay] = ring(k), [bx, by] = ring(k + 1)
      quad([ax, ay, z0], [bx, by, z0], [bx, by, z1], [ax, ay, z1])
      tri([cx, cy, z0], [bx, by, z0], [ax, ay, z0])
      tri([cx, cy, z1], [ax, ay, z1], [bx, by, z1])
    }
  }
  return new Float32Array(out)
}

/** Turn every point of `t` by `degrees` about the unit `axis` through `pivot` (Rodrigues), in place. */
function turn(t: Float32Array | number[], axis: Vec3, pivot: Vec3, degrees: number): void {
  const th = (degrees * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th)
  const [kx, ky, kz] = axis
  for (let i = 0; i < t.length; i += 3) {
    const x = t[i] - pivot[0], y = t[i + 1] - pivot[1], z = t[i + 2] - pivot[2]
    const kd = kx * x + ky * y + kz * z
    const cx = ky * z - kz * y, cy = kz * x - kx * z, cz = kx * y - ky * x
    t[i] = pivot[0] + x * c + cx * s + kx * kd * (1 - c)
    t[i + 1] = pivot[1] + y * c + cy * s + ky * kd * (1 - c)
    t[i + 2] = pivot[2] + z * c + cz * s + kz * kd * (1 - c)
  }
}

/** Stretch every point of `t` along the unit `axis` so the span lo..hi becomes `size` long, keeping lo (or hi), in place. */
function stretch(t: Float32Array | number[], axis: Vec3, lo: number, hi: number, size: number, keep: 'min' | 'max'): void {
  const f = size / (hi - lo)
  for (let i = 0; i < t.length; i += 3) {
    const v = axis[0] * t[i] + axis[1] * t[i + 1] + axis[2] * t[i + 2]
    const to = keep === 'min' ? lo + (v - lo) * f : hi - (hi - v) * f
    t[i] += axis[0] * (to - v); t[i + 1] += axis[1] * (to - v); t[i + 2] += axis[2] * (to - v)
  }
}

/** `point`: a description, which is a spot and no shape (kept exact, not in single precision). */
type State = { triangles: Float32Array; hinge: Hinge | null; frame: Frame3 | null; hole: boolean; point?: Vec3; corners: number[] | null }
const clone = (s: State): State => ({ triangles: new Float32Array(s.triangles), hinge: s.hinge ? { at: [...s.hinge.at] as Vec3, axes: s.hinge.axes.map(a => [...a]) as Frame3 } : null, frame: s.frame ? s.frame.map(a => [...a]) as Frame3 : null, hole: s.hole, corners: s.corners ? [...s.corners] : null })
const centre = (b: Box3): Vec3 => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2]
const name = (t: Target): string => (typeof t === 'number' ? `part ${t}` : t)

/**
 * Every edit applied in order to its target: where each target ends up. A target must be a part in `parts` or a
 * handle an earlier edit made; anything else is named by its place in the list, from 1.
 */
export function placeEdits(parts: Map<number, Shaped>, edits: Edit[]): { ok: true; placed: Map<Target, Placed> } | { ok: false; reason: string } {
  const states = new Map<Target, State>()
  const stateOf = (t: Target): State | string => {
    const held = states.get(t)
    if (held) return held
    if (typeof t === 'number') {
      const p = parts.get(t)
      if (!p) return `part ${t} is not in this model`
      const s = clone({ triangles: p.triangles, hinge: p.hinge, frame: p.frame, hole: false, corners: p.corners ? p.corners.flat() : null })
      states.set(t, s)
      return s
    }
    return `${t} is not made by an earlier edit`
  }
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i]
    const no = (why: string) => ({ ok: false as const, reason: `edit ${i + 1}: ${why}` })
    if (e.kind === 'copy') {
      const from = stateOf(e.of)
      if (typeof from === 'string') return no(from)
      states.set(e.handle, clone(from))
      continue
    }
    if (e.kind === 'add') {
      const box = [0, 1, 2, 3, 4, 5, 6, 7].flatMap(c => [0, 1, 2].map(a => e.at[a] + (c & (1 << a) ? e.size[a] : 0)))
      states.set(e.handle, { triangles: shapeTriangles(e.shape, e.size, e.at), hinge: null, frame: PLATE.map(a => [...a]) as Frame3, hole: e.hole, corners: box })
      continue
    }
    if (e.kind === 'describe') {
      states.set(e.handle, { triangles: new Float32Array(e.at), hinge: null, frame: null, hole: false, point: [...e.at] as Vec3, corners: null })
      continue
    }
    const s = stateOf(e.target)
    if (typeof s === 'string') return no(s)
    if (e.kind === 'move') {
      for (let k = 0; k < s.triangles.length; k++) s.triangles[k] += e.by[k % 3]
      if (s.corners) for (let k = 0; k < s.corners.length; k++) s.corners[k] += e.by[k % 3]
      if (s.hinge) for (let a = 0; a < 3; a++) s.hinge.at[a] += e.by[a]
    } else if (e.kind === 'rotate') {
      const axis = s.hinge ? s.hinge.axes[e.axis] : PLATE[e.axis]
      const pivot = s.hinge ? s.hinge.at : centre(boxOf(s.triangles))
      turn(s.triangles, axis, pivot, e.degrees)
      if (s.corners) turn(s.corners, axis, pivot, e.degrees)
      if (s.frame) for (const f of s.frame) turn(f, axis, [0, 0, 0], e.degrees)
    } else {
      const f = s.frame ?? PLATE
      const own = ownBoxOf(s.triangles, f)
      const lo = own.min[e.axis], hi = own.max[e.axis]
      if (!(hi - lo > 1e-9)) return no(`${name(e.target)} has no length along that axis to stretch`)
      stretch(s.triangles, f[e.axis], lo, hi, e.size, e.keep)
      // The whole solid stretches about the same span its faces do: what a union hid is longer, not moved.
      if (s.corners) {
        const whole = ownBoxOf(new Float32Array(s.corners), f)
        stretch(s.corners, f[e.axis], whole.min[e.axis], whole.max[e.axis], e.size + (whole.max[e.axis] - whole.min[e.axis]) - (hi - lo), e.keep)
      }
      if (s.hinge) stretch(s.hinge.at, f[e.axis], lo, hi, e.size, e.keep)
    }
  }
  const placed = new Map<Target, Placed>()
  for (const [t, { point, corners, ...s }] of states) {
    const box = point ? { min: [...point] as Vec3, max: [...point] as Vec3 } : boxOf(s.triangles)
    placed.set(t, { ...s, box, ownBox: point ? box : ownBoxOf(s.triangles, s.frame), solidBox: corners ? boxOf(new Float32Array(corners)) : null })
  }
  return { ok: true, placed }
}

const vec = (v: unknown, max: number): Vec3 | null =>
  Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= max) ? [v[0], v[1], v[2]] : null
const isAxis = (v: unknown): v is 0 | 1 | 2 => v === 0 || v === 1 || v === 2
const HANDLE = { copy: /^c[1-9][0-9]?$/, add: /^s[1-9][0-9]?$/, describe: /^d[1-9][0-9]?$/ } as const

/**
 * What the page sent, checked edit by edit: a known kind, numbers inside the bounds, a part of this model, a
 * handle made once and before it is used. The reason names the edit by its place, from 1.
 */
export function validateEdits(raw: unknown, partIds: Set<number>): { ok: true; edits: Edit[] } | { ok: false; reason: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, reason: 'no edits were sent' }
  if (raw.length > EDITS_MAX) return { ok: false, reason: `at most ${EDITS_MAX} edits are applied at once (${raw.length} were sent)` }
  const made = new Set<string>()
  const edits: Edit[] = []
  for (let i = 0; i < raw.length; i++) {
    const no = (why: string) => ({ ok: false as const, reason: `edit ${i + 1}: ${why}` })
    const e = raw[i] as Record<string, unknown> | null
    if (!e || typeof e !== 'object' || Array.isArray(e)) return no('not an edit')
    const target = (t: unknown): Target | string => {
      if (typeof t === 'number') return Number.isInteger(t) && partIds.has(t) ? t : `part ${t} is not in this model`
      if (typeof t === 'string' && made.has(t)) return t
      return `${typeof t === 'string' ? t.slice(0, 20) : 'the target'} is not made by an earlier edit`
    }
    const handle = (kind: keyof typeof HANDLE): string | { reason: string } => {
      const h = e.handle
      if (typeof h !== 'string' || !HANDLE[kind].test(h)) return { reason: `a ${kind} needs a handle like ${kind === 'copy' ? 'c1' : kind === 'add' ? 's1' : 'd1'}` }
      if (made.has(h)) return { reason: `${h} is made twice` }
      made.add(h)
      return h
    }
    switch (e.kind) {
      case 'move': {
        const t = target(e.target), by = vec(e.by, MOVE_MAX_MM)
        if (typeof t === 'string' && !made.has(t)) return no(t)
        if (!by) return no(`a move is at most ${MOVE_MAX_MM} mm along each axis`)
        edits.push({ kind: 'move', target: t, by })
        break
      }
      case 'rotate': {
        const t = target(e.target)
        if (typeof t === 'string' && !made.has(t)) return no(t)
        if (!isAxis(e.axis)) return no('a rotation turns about axis 0, 1 or 2')
        if (typeof e.degrees !== 'number' || !Number.isFinite(e.degrees) || Math.abs(e.degrees) > 360) return no('a rotation is from -360 to 360 degrees')
        edits.push({ kind: 'rotate', target: t, axis: e.axis, degrees: e.degrees })
        break
      }
      case 'resize': {
        const t = target(e.target)
        if (typeof t === 'string' && !made.has(t)) return no(t)
        if (!isAxis(e.axis)) return no('a resize stretches along axis 0, 1 or 2')
        if (typeof e.size !== 'number' || !Number.isFinite(e.size) || e.size < SIZE_MIN_MM || e.size > SIZE_MAX_MM) return no(`a size is from ${SIZE_MIN_MM} to ${SIZE_MAX_MM} mm`)
        if (e.keep !== 'min' && e.keep !== 'max') return no('a resize keeps its min or its max face')
        edits.push({ kind: 'resize', target: t, axis: e.axis, size: e.size, keep: e.keep })
        break
      }
      case 'copy': {
        if (typeof e.of !== 'number' || !Number.isInteger(e.of) || !partIds.has(e.of)) return no(`part ${String(e.of).slice(0, 20)} is not in this model`)
        const h = handle('copy')
        if (typeof h !== 'string') return no(h.reason)
        edits.push({ kind: 'copy', of: e.of, handle: h })
        break
      }
      case 'add': {
        if (e.shape !== 'box' && e.shape !== 'cylinder' && e.shape !== 'wedge') return no('a shape is a box, a cylinder or a wedge')
        const size = vec(e.size, SIZE_MAX_MM), at = vec(e.at, PLACE_MAX_MM)
        if (!size || size.some(n => n < SIZE_MIN_MM)) return no(`a size is from ${SIZE_MIN_MM} to ${SIZE_MAX_MM} mm`)
        if (!at) return no('a shape is placed by three numbers in mm')
        if (typeof e.hole !== 'boolean') return no('a shape is a solid or a hole')
        const h = handle('add')
        if (typeof h !== 'string') return no(h.reason)
        edits.push({ kind: 'add', handle: h, shape: e.shape, size, at, hole: e.hole })
        break
      }
      case 'describe': {
        const at = vec(e.at, PLACE_MAX_MM), normal = vec(e.normal, 2)
        if (!at || !normal) return no('a description is placed by the spot clicked and the way its face looks')
        const len = Math.sqrt(dot(normal, normal))
        if (len < 1e-6) return no('a description is placed by the spot clicked and the way its face looks')
        const words = typeof e.words === 'string' ? e.words.trim() : ''
        if (words.length < 1 || words.length > WORDS_MAX) return no(`a description is 1 to ${WORDS_MAX} characters`)
        const h = handle('describe')
        if (typeof h !== 'string') return no(h.reason)
        edits.push({ kind: 'describe', handle: h, at, normal: [normal[0] / len, normal[1] / len, normal[2] / len], words })
        break
      }
      default:
        return no('unknown kind of edit')
    }
  }
  return { ok: true, edits }
}
