/**
 * engine/print3d/shape.ts — a mesh a model made from a picture, turned into
 * something to print: stood up the way the printer sees it, its loose crumbs
 * left out, its faces turned outward, scaled to the height the owner asked
 * for and set on the plate.
 *
 * The mesh comes as glTF writes it: +Y up, the front toward +Z, no unit (the
 * shape model's output spans about two units). A printer's plate is X and Y
 * with Z up and the front toward -Y, in millimetres. `UP` says which of the
 * mesh's axes is up; it is a table because it is the one thing here that was
 * read off a result and not off a specification (the first real shapes, on
 * 2026-11-30, stood up and faced front with 'y').
 *
 * A shape model leaves small closed pieces floating beside or inside the
 * figure. A piece that touches nothing prints as spaghetti, so every piece
 * with fewer than `CRUMB_SHARE` of the biggest piece's triangles is left out
 * and counted; what is left is said, not hidden, since a real second piece
 * (a figure's separate base) is the owner's to judge in the four views.
 *
 * And where two skins of the surface share an edge they are moved a hundredth
 * of a millimetre apart (`apartAtTouches`, `surface.ts`, F265), so the mesh
 * is a solid in the strict sense a design that imports it needs.
 */

import { apartAtTouches } from './surface.js'

/** Which way the mesh's up is, and so how it is turned to Z up: 'y' is glTF's own (+Y up, front +Z → Z up, front -Y); 'z' is already printer-wise. */
export type Up = 'y' | 'z'
/** A piece smaller than this share of the biggest piece is a crumb. */
export const CRUMB_SHARE = 0.02
export const HEIGHT_MIN_MM = 10
export const HEIGHT_MAX_MM = 256
/** How far, in millimetres of the finished model, each of two skins that share an edge is moved into its own side: far more than a 32-bit coordinate's grain at this size, far less than a printer shows. */
export const APART_MM = 0.01

export type PrintableShape =
  | { ok: true; tris: Float32Array; count: number; size: [number, number, number]; pieces: number; crumbs: { pieces: number; triangles: number }; turnedOutward: boolean; /** Edges where two skins of the surface met and were given corners of their own; and such edges left as they were. */ apart: number; touching: number }
  | { ok: false; reason: string }

/**
 * `positions` (three numbers a corner) and `indices` (three corners a
 * triangle) as `readGlb` gives them, as triangles in millimetres: `height`
 * tall, centred on the plate's X and Y, standing on Z = 0.
 */
export function printableShape(positions: Float32Array, indices: Uint32Array, o: { height: number; up?: Up; /** The faces are turned one way throughout (`crossedSurface` did it): skins that share an edge are parted. Not for a mesh as the box sent it, whose faces are not. */ solid?: boolean }): PrintableShape {
  if (indices.length === 0) return { ok: false, reason: 'the shape has no triangles' }
  if (!(o.height >= HEIGHT_MIN_MM && o.height <= HEIGHT_MAX_MM)) return { ok: false, reason: `height must be from ${HEIGHT_MIN_MM} to ${HEIGHT_MAX_MM} mm` }
  const up = o.up ?? 'y'
  const upAxis = up === 'y' ? 1 : 2

  // Where two skins of the surface share an edge, each gets corners of its own (F265): a program that takes only
  // solids, OpenSCAD among them, otherwise drops the whole shape. It comes before the pieces are counted: a blob
  // that hung on the figure by such an edge alone is a piece of its own once parted, and is left out with the other
  // crumbs. (Done last, the gargoyle head of 2026-11-30 kept a speck of twelve triangles, 0.2 mm across, as a
  // "second piece" the checks then warned about.)
  let apart = 0, touching = 0
  if (o.solid) {
    let low = Infinity, high = -Infinity
    for (let i = 0; i < indices.length; i++) {
      const h = positions[indices[i] * 3 + upAxis]
      if (h < low) low = h
      if (h > high) high = h
    }
    if (!(high - low > 0) || !Number.isFinite(high - low)) return { ok: false, reason: 'the shape is flat: it has no height to scale' }
    // A length in millimetres of the finished model, in the mesh's own unit.
    const parted = apartAtTouches(positions, indices, (APART_MM * (high - low)) / o.height)
    positions = parted.positions
    indices = parted.indices
    apart = parted.apart
    touching = parted.left
  }
  const vertexCount = positions.length / 3
  const triCount = indices.length / 3

  // Corners that sit on the same spot are one corner, whatever the file's own numbering: a writer that repeats
  // each corner per triangle would otherwise make every triangle a piece of its own.
  const weld = new Int32Array(vertexCount)
  const seen = new Map<string, number>()
  for (let v = 0; v < vertexCount; v++) {
    const key = `${positions[v * 3]},${positions[v * 3 + 1]},${positions[v * 3 + 2]}`
    let id = seen.get(key)
    if (id === undefined) { id = v; seen.set(key, v) }
    weld[v] = id
  }
  const parent = new Int32Array(vertexCount)
  for (let v = 0; v < vertexCount; v++) parent[v] = v
  const find = (x: number): number => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x] }
    return x
  }
  for (let t = 0; t < triCount; t++) {
    const a = find(weld[indices[t * 3]]), b = find(weld[indices[t * 3 + 1]]), c = find(weld[indices[t * 3 + 2]])
    if (a !== b) parent[b] = a
    const a2 = find(a)
    if (a2 !== c) parent[find(c)] = a2
  }
  const sizeOf = new Map<number, number>()
  const pieceOf = new Int32Array(triCount)
  for (let t = 0; t < triCount; t++) {
    const p = find(weld[indices[t * 3]])
    pieceOf[t] = p
    sizeOf.set(p, (sizeOf.get(p) ?? 0) + 1)
  }
  let biggest = 0
  for (const n of sizeOf.values()) if (n > biggest) biggest = n
  const floor = Math.max(1, Math.ceil(biggest * CRUMB_SHARE))
  let crumbPieces = 0, crumbTriangles = 0, kept = 0
  for (const n of sizeOf.values()) {
    if (n < floor) { crumbPieces++; crumbTriangles += n } else kept += n
  }
  const pieces = sizeOf.size - crumbPieces

  // The kept triangles, by corner, and how tall they stand as sent.
  const keptIdx = new Uint32Array(kept * 3)
  let ki = 0, lowUp = Infinity, highUp = -Infinity
  for (let t = 0; t < triCount; t++) {
    if ((sizeOf.get(pieceOf[t]) ?? 0) < floor) continue
    for (let c = 0; c < 3; c++) {
      const v = indices[t * 3 + c]
      keptIdx[ki++] = v
      const h = positions[v * 3 + upAxis]
      if (h < lowUp) lowUp = h
      if (h > highUp) highUp = h
    }
  }
  if (!(highUp - lowUp > 0) || !Number.isFinite(highUp - lowUp)) return { ok: false, reason: 'the shape is flat: it has no height to scale' }
  const solid = { positions, indices: keptIdx }

  // Turned to the printer's axes.
  const count = solid.indices.length / 3
  const tris = new Float32Array(count * 9)
  let at = 0
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < solid.indices.length; i++) {
    const v = solid.indices[i]
    const x = solid.positions[v * 3], y = solid.positions[v * 3 + 1], z = solid.positions[v * 3 + 2]
    const px = x, py = up === 'y' ? -z : y, pz = up === 'y' ? y : z
    tris[at] = px; tris[at + 1] = py; tris[at + 2] = pz
    if (px < min[0]) min[0] = px; if (px > max[0]) max[0] = px
    if (py < min[1]) min[1] = py; if (py > max[1]) max[1] = py
    if (pz < min[2]) min[2] = pz; if (pz > max[2]) max[2] = pz
    at += 3
  }
  const tall = max[2] - min[2]
  if (!(tall > 0) || !Number.isFinite(tall)) return { ok: false, reason: 'the shape is flat: it has no height to scale' }
  const k = o.height / tall
  const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2
  let six = 0
  for (let i = 0; i < tris.length; i += 9) {
    for (let c = 0; c < 9; c += 3) {
      tris[i + c] = (tris[i + c] - cx) * k
      tris[i + c + 1] = (tris[i + c + 1] - cy) * k
      tris[i + c + 2] = (tris[i + c + 2] - min[2]) * k
    }
    six += tris[i] * (tris[i + 4] * tris[i + 8] - tris[i + 5] * tris[i + 7]) - tris[i + 1] * (tris[i + 3] * tris[i + 8] - tris[i + 5] * tris[i + 6]) + tris[i + 2] * (tris[i + 3] * tris[i + 7] - tris[i + 4] * tris[i + 6])
  }
  // A negative volume is every face pointing inward: the slicer would print the outside of nothing.
  const turnedOutward = six < 0
  if (turnedOutward) {
    for (let i = 0; i < tris.length; i += 9) {
      for (let c = 0; c < 3; c++) { const s = tris[i + 3 + c]; tris[i + 3 + c] = tris[i + 6 + c]; tris[i + 6 + c] = s }
    }
  }
  return {
    ok: true, tris, count,
    size: [(max[0] - min[0]) * k, (max[1] - min[1]) * k, o.height],
    pieces, crumbs: { pieces: crumbPieces, triangles: crumbTriangles }, turnedOutward, apart, touching,
  }
}
