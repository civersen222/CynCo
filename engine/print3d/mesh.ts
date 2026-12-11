/**
 * engine/print3d/mesh.ts — read an STL and say what a printer will make of it.
 *
 * `readStl` takes binary or ASCII STL (OpenSCAD writes binary; a file from a
 * model site may be either) into one flat array of triangle corners.
 * `analyzeMesh` measures it the way a slicer would care: its size against the
 * plate, its volume, whether it is closed (every edge shared by exactly two
 * triangles), how many separate pieces it is, how much of it hangs over air
 * steeper than 45°, and how much of it sits on the plate. Pure: no files, no
 * clock. Every number is in the file's units, which for a print are mm.
 */

/** Triangle corners, nine floats per triangle (x y z of three corners). */
export type Mesh = { tris: Float32Array; count: number }

/** The printer's build volume in mm. */
export type Plate = { name: string; x: number; y: number; z: number }

export type MeshReport = {
  triangles: number
  min: [number, number, number]
  max: [number, number, number]
  size: [number, number, number]
  /** mm³; negative input orientation is reported as `insideOut`, the volume is its magnitude. */
  volume: number
  /**
   * The middle of the material (the centre of its volume): where a cut shows the most of a hollow thing. The
   * middle of the box when the mesh has no volume to speak of or the sum lands outside the box (an open mesh).
   */
  centre: [number, number, number]
  /** mm² */
  area: number
  /**
   * No edge with an odd number of triangles: no hole, and no face that ends on the surface. An edge of four (or six)
   * is where the surface touches itself, two skins meeting along a line: each face there still has its partner, a
   * slicer cuts it into closed outlines, and it is closed (F262: a correct surface net has a few such edges on thin
   * parts, and counting them as holes called every figure broken).
   */
  watertight: boolean
  /** Edges used by one triangle (holes). */
  openEdges: number
  /** Edges used by three, five, … triangles: a face that ends on the surface. */
  nonManifoldEdges: number
  /** Edges used by four, six, … triangles: the surface touching itself. Closed; kept for the record. */
  touchingEdges: number
  /** Separate connected pieces. */
  shells: number
  /** The pieces, largest first by the diagonal of their boxes, at most `PIECES_KEPT` of them (`shells` is how many there are). */
  pieces: Piece[]
  /** The triangles' winding points inward: a slicer reads such a solid as empty. */
  insideOut: boolean
  /** mm² of downward faces steeper than 45° that are not on the plate: where supports would go. */
  overhangArea: number
  /** mm² of flat downward faces at the lowest Z: what holds the part on the plate. */
  contactArea: number
  fitsPlate: boolean
  /** Triangles with no area (repeated corners). */
  degenerate: number
}

/** One separate piece of a mesh: how many triangles it is and where they are. */
export type Piece = { triangles: number; min: [number, number, number]; max: [number, number, number] }
/** A piece of a mesh whose triangles carry a number each (the parts mesh): the numbers found on it, most triangles first. */
export type TaggedPiece = Piece & { tags: number[] }
/** How many pieces a report lists: a mesh in a thousand specks is said by its count, not listed. */
export const PIECES_KEPT = 12

/** The largest STL the engine reads: 128 MiB is about 2.7 million triangles. */
export const STL_MAX_BYTES = 128 * 1024 * 1024
/** A face is an overhang when its normal points this far down (cos 45°). */
export const OVERHANG_COS = Math.cos(Math.PI / 4)
/** A face lies on the plate when it is this flat and this close to the lowest Z (mm). */
const CONTACT_COS = 0.999
const CONTACT_MM = 0.05
/** A face this close above the lowest Z is a first layer, not an overhang (mm). */
export const FIRST_LAYER_MM = 0.25

export type ReadResult = { ok: true; mesh: Mesh } | { ok: false; reason: string }

/**
 * Triangles (nine numbers each) as a binary STL: an 80-byte title, the count, then per triangle its normal, its
 * three corners and two attribute bytes (`attribute`: a number per triangle, zero without one).
 */
export function writeStl(tris: Float32Array, title: string, attribute?: Uint16Array): Uint8Array {
  const count = tris.length / 9
  const bytes = new Uint8Array(84 + count * 50)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < Math.min(title.length, 79); i++) bytes[i] = title.charCodeAt(i) & 0x7f
  view.setUint32(80, count, true)
  for (let t = 0; t < count; t++) {
    const o = t * 9, b = 84 + t * 50
    const ux = tris[o + 3] - tris[o], uy = tris[o + 4] - tris[o + 1], uz = tris[o + 5] - tris[o + 2]
    const wx = tris[o + 6] - tris[o], wy = tris[o + 7] - tris[o + 1], wz = tris[o + 8] - tris[o + 2]
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, len = Math.hypot(nx, ny, nz) || 1
    view.setFloat32(b, nx / len, true); view.setFloat32(b + 4, ny / len, true); view.setFloat32(b + 8, nz / len, true)
    for (let v = 0; v < 9; v++) view.setFloat32(b + 12 + v * 4, tris[o + v], true)
    if (attribute) view.setUint16(b + 48, attribute[t], true)
  }
  return bytes
}

/** Binary when the size matches the triangle count the header gives; ASCII when it reads as "solid … facet". */
export function readStl(bytes: Uint8Array): ReadResult {
  if (bytes.length > STL_MAX_BYTES) return { ok: false, reason: `the STL is larger than ${STL_MAX_BYTES / 1024 / 1024} MiB` }
  if (bytes.length >= 84) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const count = view.getUint32(80, true)
    if (84 + count * 50 === bytes.length) {
      if (count === 0) return { ok: false, reason: 'the STL has no triangles' }
      const tris = new Float32Array(count * 9)
      for (let i = 0; i < count; i++) {
        const at = 84 + i * 50 + 12 // skip the stored normal: it is recomputed from the corners
        for (let k = 0; k < 9; k++) tris[i * 9 + k] = view.getFloat32(at + k * 4, true)
      }
      return finite({ tris, count })
    }
  }
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 512))).trimStart().toLowerCase()
  if (!head.startsWith('solid')) return { ok: false, reason: 'not an STL file (neither a binary STL of the size its header gives nor ASCII "solid")' }
  const text = new TextDecoder('latin1').decode(bytes)
  const nums: number[] = []
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) nums.push(Number(m[1]), Number(m[2]), Number(m[3]))
  if (nums.length === 0 || nums.length % 9 !== 0) return { ok: false, reason: 'the ASCII STL has no complete triangles' }
  return finite({ tris: Float32Array.from(nums), count: nums.length / 9 })
}

function finite(mesh: Mesh): ReadResult {
  for (let i = 0; i < mesh.tris.length; i++) if (!Number.isFinite(mesh.tris[i])) return { ok: false, reason: 'the STL has a corner that is not a number' }
  return { ok: true, mesh }
}

/** The lowest and highest corner on each axis. */
export function bounds(mesh: Mesh): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  const t = mesh.tris
  for (let i = 0; i < t.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const v = t[i + a]
      if (v < min[a]) min[a] = v
      if (v > max[a]) max[a] = v
    }
  }
  return { min, max }
}

/** Weld: one id per distinct corner, on its exact coordinates, for each corner of each triangle. */
function weld(mesh: Mesh): { corner: Uint32Array; vertices: number } {
  const t = mesh.tris
  const ids = new Map<string, number>()
  const corner = new Uint32Array(mesh.count * 3)
  for (let c = 0; c < mesh.count * 3; c++) {
    const key = `${t[c * 3]},${t[c * 3 + 1]},${t[c * 3 + 2]}`
    let id = ids.get(key)
    if (id === undefined) { id = ids.size; ids.set(key, id) }
    corner[c] = id
  }
  return { corner, vertices: ids.size }
}

/**
 * The pieces of a welded mesh, largest first (by the diagonal of its box): a piece is a set of triangles joined through shared corners
 * (union-find over the corners). A triangle with a repeated corner belongs to none. With `tags` (a number per
 * triangle), each piece also says which numbers its triangles carry, most triangles first, zero left out.
 */
function piecesOf(mesh: Mesh, corner: Uint32Array, vertices: number, tags?: Uint16Array): TaggedPiece[] {
  const t = mesh.tris
  const parent = new Uint32Array(vertices)
  for (let i = 0; i < vertices; i++) parent[i] = i
  const find = (x: number): number => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x] }
    return x
  }
  const whole = (i: number): boolean => {
    const a = corner[i * 3], b = corner[i * 3 + 1], c = corner[i * 3 + 2]
    return a !== b && b !== c && a !== c
  }
  for (let i = 0; i < mesh.count; i++) {
    if (!whole(i)) continue
    const ra = find(corner[i * 3]), rb = find(corner[i * 3 + 1])
    if (ra !== rb) parent[ra] = rb
    const rc = find(corner[i * 3 + 2]), rd = find(corner[i * 3 + 1])
    if (rc !== rd) parent[rc] = rd
  }
  const found = new Map<number, { piece: Piece; tags: Map<number, number> }>()
  for (let i = 0; i < mesh.count; i++) {
    if (!whole(i)) continue
    const root = find(corner[i * 3])
    let f = found.get(root)
    if (!f) { f = { piece: { triangles: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }, tags: new Map() }; found.set(root, f) }
    f.piece.triangles++
    for (let v = 0; v < 9; v++) {
      const a = v % 3, x = t[i * 9 + v]
      if (x < f.piece.min[a]) f.piece.min[a] = x
      if (x > f.piece.max[a]) f.piece.max[a] = x
    }
    if (tags && tags[i] !== 0) f.tags.set(tags[i], (f.tags.get(tags[i]) ?? 0) + 1)
  }
  return [...found.values()]
    .map(f => ({ ...f.piece, tags: [...f.tags.entries()].sort((a, b) => b[1] - a[1]).map(e => e[0]) }))
    .sort((a, b) => across(b) - across(a) || b.triangles - a.triangles)
}

/** How big a piece is: the diagonal of its box. A count of triangles says nothing of size (a box is twelve whatever it measures). */
function across(p: Piece): number {
  return Math.hypot(p.max[0] - p.min[0], p.max[1] - p.min[1], p.max[2] - p.min[2])
}

/** The separate pieces of a mesh, largest first; with `tags` (a number per triangle), which numbers each piece carries. */
export function meshPieces(mesh: Mesh, tags?: Uint16Array): TaggedPiece[] {
  const { corner, vertices } = weld(mesh)
  return piecesOf(mesh, corner, vertices, tags)
}

/** Measure a mesh against a plate. Corners are welded on their exact coordinates, as OpenSCAD and slicers write them. */
export function analyzeMesh(mesh: Mesh, plate: Plate): MeshReport {
  const t = mesh.tris
  const { min, max } = bounds(mesh)
  const size: [number, number, number] = [max[0] - min[0], max[1] - min[1], max[2] - min[2]]
  const { corner, vertices } = weld(mesh)
  const pieces = piecesOf(mesh, corner, vertices)

  const edges = new Map<number, number>()
  const edgeKey = (a: number, b: number) => (a < b ? a * vertices + b : b * vertices + a)
  let volume6 = 0, area = 0, overhangArea = 0, contactArea = 0, degenerate = 0
  let mx = 0, my = 0, mz = 0
  for (let i = 0; i < mesh.count; i++) {
    const a = corner[i * 3], b = corner[i * 3 + 1], c = corner[i * 3 + 2]
    if (a === b || b === c || a === c) { degenerate++; continue }
    for (const k of [edgeKey(a, b), edgeKey(b, c), edgeKey(c, a)]) edges.set(k, (edges.get(k) ?? 0) + 1)
    const o = i * 9
    const ax = t[o], ay = t[o + 1], az = t[o + 2]
    const bx = t[o + 3], by = t[o + 4], bz = t[o + 5]
    const cx = t[o + 6], cy = t[o + 7], cz = t[o + 8]
    // Signed volume of the tetrahedron to the origin, times six.
    const six = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)
    volume6 += six
    // The tetrahedron to the origin has its centre a quarter of the way along its three corners' sum.
    mx += six * (ax + bx + cx); my += six * (ay + by + cy); mz += six * (az + bz + cz)
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz)
    if (len === 0) { degenerate++; continue }
    const faceArea = len / 2
    area += faceArea
    const down = nz / len
    const low = Math.min(az, bz, cz)
    if (down <= -CONTACT_COS && Math.max(az, bz, cz) - min[2] <= CONTACT_MM) contactArea += faceArea
    else if (down < -OVERHANG_COS && low - min[2] > FIRST_LAYER_MM) overhangArea += faceArea
  }

  let openEdges = 0, nonManifoldEdges = 0, touchingEdges = 0
  for (const n of edges.values()) {
    if (n === 1) openEdges++
    else if (n > 2 && n % 2 === 1) nonManifoldEdges++
    else if (n > 2) touchingEdges++
  }
  const volume = volume6 / 6
  const mid: [number, number, number] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
  let centre = mid
  if (Math.abs(volume6) > 1e-6) {
    const c: [number, number, number] = [mx / (4 * volume6), my / (4 * volume6), mz / (4 * volume6)]
    if (c.every((v, a) => Number.isFinite(v) && v >= min[a] && v <= max[a])) centre = c
  }
  return {
    triangles: mesh.count, min, max, size,
    volume: Math.abs(volume), area, centre,
    watertight: openEdges === 0 && nonManifoldEdges === 0 && edges.size > 0,
    openEdges, nonManifoldEdges, touchingEdges,
    shells: pieces.length,
    pieces: pieces.slice(0, PIECES_KEPT).map(p => ({ triangles: p.triangles, min: p.min, max: p.max })),
    insideOut: volume < 0,
    overhangArea, contactArea,
    fitsPlate: size[0] <= plate.x && size[1] <= plate.y && size[2] <= plate.z,
    degenerate,
  }
}

/**
 * What a printer owner should hear about a report, worst first: each line one
 * problem and what it means for the print. Empty when there is nothing to say.
 */
export function meshWarnings(r: MeshReport, plate: Plate): string[] {
  const out: string[] = []
  if (!r.fitsPlate) out.push(`it does not fit the ${plate.name} build volume (${plate.x} × ${plate.y} × ${plate.z} mm): it is ${fmt(r.size[0])} × ${fmt(r.size[1])} × ${fmt(r.size[2])} mm — scale it down or split it into parts`)
  if (!r.watertight) out.push(`it is not closed (${r.openEdges} open edge${r.openEdges === 1 ? '' : 's'}, ${r.nonManifoldEdges} edge${r.nonManifoldEdges === 1 ? '' : 's'} where a face ends on the surface): the slicer may fill or drop parts of it`)
  if (r.insideOut) out.push('its faces point inward: a slicer reads it as empty — reverse the outline order (or the polyhedron faces)')
  if (r.shells > 1) out.push(`it is ${r.shells} separate pieces: each prints on its own; join them (union, overlap them by 0.01 mm or more) if they should be one part`)
  if (r.contactArea < 25 && r.size[2] > 2) out.push(`only ${fmt(r.contactArea)} mm² of it touches the plate: it may tip or come loose — give it a flat base, or slice with a brim`)
  if (r.overhangArea > 0) out.push(`${fmt(r.overhangArea / 100)} cm² hangs over air steeper than 45°: it needs supports there (slice with supports true) unless the design is turned to avoid it`)
  if (r.degenerate > 0) out.push(`${r.degenerate} triangle${r.degenerate === 1 ? ' has' : 's have'} no area (harmless, but a sign the mesh was made carelessly)`)
  return out
}

/** One decimal, no trailing ".0" for whole numbers past 100. */
export function fmt(n: number): string {
  if (!Number.isFinite(n)) return String(n)
  return Math.abs(n) >= 100 ? n.toFixed(0) : n.toFixed(1)
}
