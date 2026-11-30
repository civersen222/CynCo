/**
 * engine/print3d/surface.ts — the faces of a shape model's mesh that are
 * really its surface.
 *
 * Why (F262, measured on the image box on 2026-11-30): the robot of F258,
 * made from a picture already cut out, still failed the closed check: 53
 * open edges, 9,291 edges with three faces, 836 with four. ComfyUI's
 * "surface net" mesher (`voxel_to_mesh_surfnet`, read on that day) puts one
 * corner in every cell of the grid the surface passes through, which is
 * right, and then a quad on every 2 × 2 block of such cells, which is not: a
 * surface net has a quad only where the grid edge those four cells share
 * goes from inside to outside. On a slope or a thin part four neighbouring
 * cells are all passed through without the surface crossing between them,
 * and the extra quad is a second skin there.
 *
 * ComfyUI's other mesher, "basic", turns the same voxels into the faces
 * between a solid voxel and an empty one: exactly one face per grid edge the
 * surface crosses, on whole grid coordinates. So the box sends both
 * (`engine/imagegen/mesh.ts`), and `crossedSurface` keeps the surface net's
 * quads whose edge has such a face. On the robot that kept 130,072 of
 * 133,686 quads, one for each of the 130,072 crossed edges, and left no open
 * edge and no edge with three faces (45 with four, where the surface touches
 * itself: `analyzeMesh` counts those as closed).
 *
 * How the two meshes line up was read off ComfyUI's code and proved on that
 * pair, not specified anywhere: a surface net corner lies in cell `c` of the
 * grid (the whole part of its coordinates, in grid steps), and the quad of
 * cells `c`, `c+i`, `c+j`, `c+i+j` belongs to the basic face in the plane of
 * the third axis at `c`'s coordinate, whose unit square has `c`'s low corner
 * on the other two. A ComfyUI that changes either mesher shows as quads that
 * find no face: `crossedSurface` then keeps nothing out and says why, and
 * the caller builds the mesh as it was sent.
 */

export type Triangles = { positions: Float32Array; indices: Uint32Array }
export type Surface =
  | {
    ok: true
    /** The surface net's triangles that are surface, three corners each, numbered as in `net.positions`. */
    indices: Uint32Array
    /** Triangles left out: the second skin. */
    extra: number
    /** Crossed grid edges on the far wall of the grid, which the surface net cannot mesh: the shape is open there. */
    atWall: number
  }
  | { ok: false; reason: string }

/** The share of quads, and of crossed edges, that may fail to line up before the two meshes are taken as not a pair. */
const MISFIT = 0.001

/**
 * `net` is ComfyUI's surface net of a voxel grid and `grid` its basic mesh
 * of the same voxels, both as `readGlb` gives them. Pure.
 */
export function crossedSurface(net: Triangles, grid: Triangles): Surface {
  const gridTris = grid.indices.length / 3, netTris = net.indices.length / 3
  if (gridTris === 0 || netTris === 0) return { ok: false, reason: 'one of the two meshes of the shape has no triangles' }
  if (netTris % 2 !== 0) return { ok: false, reason: 'the surface mesh is not made of quads (an odd number of triangles)' }

  // One grid step: the basic mesh's corners are whole steps apart, and every face spans one step on two axes.
  const seen = new Set<number>()
  for (let v = 0; v < grid.positions.length; v += 3) seen.add(grid.positions[v])
  const xs = [...seen].sort((a, b) => a - b)
  let step = Infinity
  for (let i = 1; i < xs.length; i++) step = Math.min(step, xs[i] - xs[i - 1])
  const size = Math.round(2 / step)
  if (!(size >= 8 && size <= 2048)) return { ok: false, reason: 'the grid mesh of the shape has no readable grid step' }
  // ComfyUI scales both meshes alike: a coordinate p is (g - size / 2) / (size / 2) for the grid coordinate g.
  const half = size / 2
  const un = (p: number) => p * half + half
  const span = size + 2
  const keyOf = (axis: number, x: number, y: number, z: number) => ((axis * span + x) * span + y) * span + z

  // Every basic triangle lies in the plane of one axis, on whole coordinates: one crossed grid edge.
  const crossed = new Set<number>()
  const c = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  for (let t = 0; t < gridTris; t++) {
    for (let k = 0; k < 3; k++) {
      const v = grid.indices[t * 3 + k] * 3
      for (let a = 0; a < 3; a++) {
        const g = un(grid.positions[v + a]), whole = Math.round(g)
        if (Math.abs(g - whole) > 1e-3 || whole < 0 || whole > size) return { ok: false, reason: 'the grid mesh of the shape is not on whole grid coordinates' }
        c[k][a] = whole
      }
    }
    const axis = c[0][0] === c[1][0] && c[1][0] === c[2][0] ? 0 : c[0][1] === c[1][1] && c[1][1] === c[2][1] ? 1 : c[0][2] === c[1][2] && c[1][2] === c[2][2] ? 2 : -1
    if (axis < 0) return { ok: false, reason: 'the grid mesh of the shape has a face that lies in no grid plane' }
    crossed.add(keyOf(axis, Math.min(c[0][0], c[1][0], c[2][0]), Math.min(c[0][1], c[1][1], c[2][1]), Math.min(c[0][2], c[1][2], c[2][2])))
  }
  // A crossed edge on the far wall has no four cells around it: the surface net leaves the shape open there.
  let atWall = 0
  for (const key of crossed) {
    const z = key % span, y = Math.floor(key / span) % span, x = Math.floor(key / (span * span)) % span, axis = Math.floor(key / (span * span * span))
    const lo = [x, y, z]
    for (let a = 0; a < 3; a++) {
      if (lo[a] > (a === axis ? size - 1 : size - 2)) { atWall++; break }
    }
  }

  // A quad is two triangles in a row that both start at the cell's own corner and share the diagonal: four corners.
  const keep = new Uint8Array(netTris)
  const cell = (v: number, a: number) => Math.floor(un(net.positions[v * 3 + a]))
  let quads = 0, kept = 0, unplaced = 0
  const lo = [0, 0, 0]
  for (let t = 0; t < netTris; t += 2) {
    quads++
    const i = t * 3
    const a0 = net.indices[i], a1 = net.indices[i + 1], a2 = net.indices[i + 2], b1 = net.indices[i + 4], b2 = net.indices[i + 5]
    let fourth = -1
    if (a0 === net.indices[i + 3] && a0 !== a1 && a0 !== a2 && a1 !== a2 && b1 !== b2) {
      const first = b1 === a1 || b1 === a2, second = b2 === a1 || b2 === a2
      if (first !== second) fourth = first ? b2 : b1
      if (fourth === a0) fourth = -1
    }
    let axis = -1
    if (fourth >= 0) {
      let flat = 0
      for (let a = 0; a < 3 && flat >= 0; a++) {
        const c0 = cell(a0, a), c1 = cell(a1, a), c2 = cell(a2, a), c3 = cell(fourth, a)
        const low = Math.min(c0, c1, c2, c3), wide = Math.max(c0, c1, c2, c3) - low
        lo[a] = low
        if (wide === 0) { flat++; axis = a } else if (wide !== 1) flat = -1
      }
      if (flat !== 1) axis = -1
    }
    // A face that fits no four cells of a quad is kept: it is not known to be a second skin.
    if (axis < 0) { unplaced++; keep[t] = keep[t + 1] = 1; continue }
    if (crossed.has(keyOf(axis, lo[0], lo[1], lo[2]))) { kept++; keep[t] = keep[t + 1] = 1 }
  }
  const meshable = crossed.size - atWall
  if (unplaced > quads * MISFIT || kept < meshable * (1 - MISFIT) || kept === 0) {
    return { ok: false, reason: `the two meshes of the shape do not line up (${kept.toLocaleString('en-US')} of ${meshable.toLocaleString('en-US')} crossed grid edges found their face, ${unplaced.toLocaleString('en-US')} faces fit no four cells): the image box's mesher may have changed` }
  }
  let count = 0
  for (let t = 0; t < netTris; t++) if (keep[t]) count++
  const indices = new Uint32Array(count * 3)
  let at = 0
  for (let t = 0; t < netTris; t++) {
    if (!keep[t]) continue
    indices[at++] = net.indices[t * 3]; indices[at++] = net.indices[t * 3 + 1]; indices[at++] = net.indices[t * 3 + 2]
  }
  return { ok: true, indices, extra: netTris - count, atWall }
}
