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
 *
 * Two more things stand between that surface and a solid another program
 * takes (F265: OpenSCAD dropped a shape made this way from a design that
 * imported it, without a word in the result, "Input mesh is not closed").
 * ComfyUI turns each quad by a guess from its own cell, so neighbours do not
 * agree which side is out (212 edges of the robot had both faces running the
 * same way). The basic mesh knows: each of its faces looks from the solid
 * voxel to the empty one, and `crossedSurface` turns each kept quad the way
 * its face looks. And where the surface touches itself along an edge, two
 * skins share that edge's two corners; `apartAtTouches` gives each skin its
 * own corners, a hundredth of a millimetre into its own side, so every edge
 * has two faces and no more.
 */

export type Triangles = { positions: Float32Array; indices: Uint32Array }
export type Surface =
  | {
    ok: true
    /** The surface net's triangles that are surface, three corners each, numbered as in `net.positions`, each turned to look out of the solid as the grid mesh's face does. */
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

  // Every basic triangle lies in the plane of one axis, on whole coordinates: one crossed grid edge, kept with the
  // way its face looks along that axis (from the solid voxel to the empty one).
  const crossed = new Map<number, number>()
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
    const i1 = (axis + 1) % 3, i2 = (axis + 2) % 3
    const looks = (c[1][i1] - c[0][i1]) * (c[2][i2] - c[0][i2]) - (c[1][i2] - c[0][i2]) * (c[2][i1] - c[0][i1])
    const key = keyOf(axis, Math.min(c[0][0], c[1][0], c[2][0]), Math.min(c[0][1], c[1][1], c[2][1]), Math.min(c[0][2], c[1][2], c[2][2]))
    if (!crossed.has(key)) crossed.set(key, looks > 0 ? 1 : -1)
  }
  // A crossed edge on the far wall has no four cells around it: the surface net leaves the shape open there.
  let atWall = 0
  for (const key of crossed.keys()) {
    const z = key % span, y = Math.floor(key / span) % span, x = Math.floor(key / (span * span)) % span, axis = Math.floor(key / (span * span * span))
    const lo = [x, y, z]
    for (let a = 0; a < 3; a++) {
      if (lo[a] > (a === axis ? size - 1 : size - 2)) { atWall++; break }
    }
  }

  // A quad is two triangles in a row that both start at the cell's own corner and share the diagonal: four corners.
  const keep = new Uint8Array(netTris)
  // A kept quad that looks the other way from its grid face: both its triangles are turned over when they are written.
  const flip = new Uint8Array(netTris)
  // Twice the area of a triangle as seen along `axis`, signed by the way it is wound.
  const lookAlong = (i: number, axis: number): number => {
    const i1 = (axis + 1) % 3, i2 = (axis + 2) % 3, P = net.positions
    const p = net.indices[i] * 3, q = net.indices[i + 1] * 3, r = net.indices[i + 2] * 3
    return (P[q + i1] - P[p + i1]) * (P[r + i2] - P[p + i2]) - (P[q + i2] - P[p + i2]) * (P[r + i1] - P[p + i1])
  }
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
    const looks = crossed.get(keyOf(axis, lo[0], lo[1], lo[2]))
    if (looks !== undefined) {
      kept++
      keep[t] = keep[t + 1] = 1
      // The quad as a whole, seen along its grid edge: its four corners lie in the four cells round that edge, so
      // the sum of its two triangles has a sure sign, where one triangle of a dented quad alone can show its back.
      const whole = lookAlong(i, axis) + lookAlong(i + 3, axis)
      if (whole !== 0 && (whole > 0) !== (looks > 0)) flip[t] = flip[t + 1] = 1
    }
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
    const p = net.indices[t * 3], q = net.indices[t * 3 + 1], r = net.indices[t * 3 + 2]
    // Turned over by its last two corners: it still starts at the cell's own corner, so the surface reads as quads again.
    indices[at++] = p
    if (flip[t]) { indices[at++] = r; indices[at++] = q } else { indices[at++] = q; indices[at++] = r }
  }
  return { ok: true, indices, extra: netTris - count, atWall }
}

export type Apart = {
  positions: Float32Array
  indices: Uint32Array
  /** Edges where two skins met, now two edges. */
  apart: number
  /** Edges of more than two faces left as they were: their faces do not alternate around the edge, so the skins could not be told apart. */
  left: number
}

/**
 * Where the surface touches itself along an edge (four faces on it, or six),
 * give each skin its own copy of the corners it uses there, moved `eps` into
 * its own side, so that every edge is shared by two faces. `indices` must be
 * turned consistently (`crossedSurface` does that): around such an edge the
 * faces then alternate direction, and a face that runs the edge backwards
 * and the next face round are one skin, with the solid between them. Corners
 * are copied, never merged; a mesh with no such edge comes back as it went
 * in. Pure.
 */
export function apartAtTouches(positions: Float32Array, indices: Uint32Array, eps: number): Apart {
  const tris = indices.length / 3
  const span = positions.length / 3 + 1
  const keyOf = (p: number, q: number) => (p < q ? p * span + q : q * span + p)
  const count = new Map<number, number>()
  for (let t = 0; t < tris; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2]
    for (const k of [keyOf(a, b), keyOf(b, c), keyOf(c, a)]) count.set(k, (count.get(k) ?? 0) + 1)
  }
  const touching = new Map<number, number[]>()
  for (const [k, n] of count) if (n > 2 && n % 2 === 0) touching.set(k, [])
  if (touching.size === 0) return { positions, indices, apart: 0, left: 0 }

  // The faces on each such edge, and every face at a corner of one.
  const atCorner = new Map<number, number[]>()
  for (const k of touching.keys()) { atCorner.set(Math.floor(k / span), []); atCorner.set(k % span, []) }
  for (let t = 0; t < tris; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2]
    for (const k of [keyOf(a, b), keyOf(b, c), keyOf(c, a)]) touching.get(k)?.push(t)
    for (const v of [a, b, c]) atCorner.get(v)?.push(t)
  }

  // Which faces of an edge are one skin: sorted round the edge, each face that runs it backwards with the next one.
  const mate = new Map<number, Map<number, number>>()
  let apart = 0, left = 0
  const P = (v: number, a: number) => positions[v * 3 + a]
  for (const [k, faces] of touching) {
    const p = Math.floor(k / span), q = k % span
    const ax = [P(q, 0) - P(p, 0), P(q, 1) - P(p, 1), P(q, 2) - P(p, 2)]
    const len = Math.hypot(ax[0], ax[1], ax[2]) || 1
    for (let a = 0; a < 3; a++) ax[a] /= len
    let u: number[] | null = null, w: number[] = [0, 0, 0]
    const round = faces.map(t => {
      const tri = [indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]]
      const i = tri.indexOf(p)
      const forward = tri[(i + 1) % 3] === q
      const third = tri[(i + (forward ? 2 : 1)) % 3]
      const d = [P(third, 0) - P(p, 0), P(third, 1) - P(p, 1), P(third, 2) - P(p, 2)]
      const along = d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2]
      const across = [d[0] - along * ax[0], d[1] - along * ax[1], d[2] - along * ax[2]]
      if (!u) {
        const l = Math.hypot(across[0], across[1], across[2]) || 1
        u = across.map(v => v / l)
        w = [ax[1] * u[2] - ax[2] * u[1], ax[2] * u[0] - ax[0] * u[2], ax[0] * u[1] - ax[1] * u[0]]
      }
      return { t, forward, angle: Math.atan2(across[0] * w[0] + across[1] * w[1] + across[2] * w[2], across[0] * u[0] + across[1] * u[1] + across[2] * u[2]) }
    }).sort((x, y) => x.angle - y.angle)
    const alternates = round.every((f, i) => f.forward !== round[(i + 1) % round.length].forward)
    if (!alternates) { left++; continue }
    const pairs = new Map<number, number>()
    round.forEach((f, i) => {
      if (f.forward) return
      const next = round[(i + 1) % round.length]
      pairs.set(f.t, next.t); pairs.set(next.t, f.t)
    })
    mate.set(k, pairs)
    apart++
  }
  if (apart === 0) return { positions, indices, apart: 0, left }

  // At each corner of such an edge: its faces fall into fans, joined across an ordinary edge or to their mate across
  // a touching one. More than one fan, and each gets a corner of its own, moved toward its own faces.
  const out = new Uint32Array(indices)
  const added: number[] = []
  let next = positions.length / 3
  for (const [v, faces] of atCorner) {
    const parent = new Map<number, number>()
    for (const t of faces) parent.set(t, t)
    const find = (x: number): number => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(x, r); return r }
    const join = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb) }
    const byEdge = new Map<number, number[]>()
    for (const t of faces) {
      for (let i = 0; i < 3; i++) {
        const o = indices[t * 3 + i]
        if (o === v) continue
        const k = keyOf(v, o)
        const list = byEdge.get(k)
        if (list) list.push(t); else byEdge.set(k, [t])
      }
    }
    for (const [k, list] of byEdge) {
      const pairs = mate.get(k)
      if (pairs) { for (const t of list) { const m = pairs.get(t); if (m !== undefined) join(t, m) } }
      // An ordinary edge, or a touching one that could not be told apart: its faces stay together.
      else for (let i = 1; i < list.length; i++) join(list[0], list[i])
    }
    const fans = new Map<number, number[]>()
    for (const t of faces) { const r = find(t); const f = fans.get(r); if (f) f.push(t); else fans.set(r, [t]) }
    if (fans.size < 2) continue
    for (const fan of fans.values()) {
      // Toward the middle of the fan's own faces: into its own side of the touch.
      const d = [0, 0, 0]
      for (const t of fan) for (let i = 0; i < 3; i++) { const o = indices[t * 3 + i]; for (let a = 0; a < 3; a++) d[a] += (P(o, a) - P(v, a)) / 3 }
      const l = Math.hypot(d[0], d[1], d[2]) || 1
      added.push(P(v, 0) + (d[0] / l) * eps, P(v, 1) + (d[1] / l) * eps, P(v, 2) + (d[2] / l) * eps)
      for (const t of fan) for (let i = 0; i < 3; i++) if (indices[t * 3 + i] === v) out[t * 3 + i] = next
      next++
    }
  }
  // A touch whose two ends the skins share (they run into each other round both ends, so neither corner fell into
  // fans): the skins still use the same edge. Every skin but the first gets a corner of its own in the middle of
  // the edge, moved into its own side, and its two faces there become four.
  const extra: number[] = []
  const at = (v: number, a: number) => (v < positions.length / 3 ? positions[v * 3 + a] : added[(v - positions.length / 3) * 3 + a])
  for (const [k, pairs] of mate) {
    const p0 = Math.floor(k / span), q0 = k % span
    const used = new Set<string>()
    const done = new Set<number>()
    for (const [t1, t2] of pairs) {
      if (done.has(t1) || done.has(t2)) continue
      done.add(t1); done.add(t2)
      // The corners this skin now has for the edge's two ends.
      const end = (t: number, v: number) => { for (let i = 0; i < 3; i++) if (indices[t * 3 + i] === v) return out[t * 3 + i]; return v }
      const p = end(t1, p0), q = end(t1, q0)
      const name = `${p},${q}`
      if (!used.has(name) && end(t2, p0) === p && end(t2, q0) === q) { used.add(name); continue }
      if (!used.has(name)) { used.add(name); continue }
      const mid = [0, 1, 2].map(a => (at(p, a) + at(q, a)) / 2)
      const d = [0, 0, 0]
      for (const t of [t1, t2]) for (let i = 0; i < 3; i++) for (let a = 0; a < 3; a++) d[a] += (at(out[t * 3 + i], a) - mid[a]) / 3
      // Across the edge only: the new corner leaves the edge's line sideways.
      const ax = [at(q, 0) - at(p, 0), at(q, 1) - at(p, 1), at(q, 2) - at(p, 2)]
      const al = Math.hypot(ax[0], ax[1], ax[2]) || 1
      const along = (d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2]) / (al * al)
      for (let a = 0; a < 3; a++) d[a] -= along * ax[a]
      const l = Math.hypot(d[0], d[1], d[2]) || 1
      added.push(mid[0] + (d[0] / l) * eps, mid[1] + (d[1] / l) * eps, mid[2] + (d[2] / l) * eps)
      const m = next++
      for (const t of [t1, t2]) {
        const tri = [out[t * 3], out[t * 3 + 1], out[t * 3 + 2]]
        // One half keeps the triangle's place with the far end swapped for the new corner; the other half is added.
        for (let i = 0; i < 3; i++) if (tri[i] === q) out[t * 3 + i] = m
        extra.push(...tri.map(v => (v === p ? m : v)))
      }
    }
  }
  const moved = new Float32Array(positions.length + added.length)
  moved.set(positions)
  moved.set(added, positions.length)
  if (extra.length === 0) return { positions: moved, indices: out, apart, left }
  const all = new Uint32Array(out.length + extra.length)
  all.set(out)
  all.set(extra, out.length)
  return { positions: moved, indices: all, apart, left }
}
