/**
 * A shape made from a picture is a solid in the strict sense (F265): every edge shared by exactly two faces that
 * run it opposite ways. Found on 2026-11-30 by importing such a shape in an OpenSCAD design, as MakeModel's own
 * answer says to: OpenSCAD wrote "PolySet -> Manifold conversion failed: NotManifold … Input mesh is not closed!"
 * and built the design without the shape. The mesh passed this package's closed check, and was not a solid: the
 * image box's mesher winds each quad by a guess from its own cell (212 edges of the robot had both faces running the
 * same way), and where the surface touches itself two skins shared an edge (45 edges of four).
 *
 * `crossedSurface` now turns each kept quad the way its grid face looks, and `apartAtTouches` gives each skin its own
 * corners. Pinned against the port of ComfyUI's two meshers (fixtures.ts); the real pair and the real OpenSCAD are the
 * live check's.
 */
import { describe, expect, it } from 'vitest'
import { analyzeMesh } from '../../print3d/mesh.js'
import { APART_MM, printableShape } from '../../print3d/shape.js'
import { apartAtTouches, crossedSurface } from '../../print3d/surface.js'
import { comfyMeshes, lumpVoxels, voxels, type MeshPair, type Voxels } from './fixtures.js'

/** How many edges have each number of faces, and how many edges of two have both faces running the same way. */
function edgesOf(indices: Uint32Array): { byFaces: Record<number, number>; sameWay: number } {
  const count = new Map<string, { n: number; way: number }>()
  for (let t = 0; t < indices.length; t += 3) {
    for (const [p, q] of [[indices[t], indices[t + 1]], [indices[t + 1], indices[t + 2]], [indices[t + 2], indices[t]]]) {
      const k = p < q ? `${p},${q}` : `${q},${p}`
      const e = count.get(k) ?? { n: 0, way: 0 }
      e.n++
      e.way += p < q ? 1 : -1
      count.set(k, e)
    }
  }
  const byFaces: Record<number, number> = {}
  let sameWay = 0
  for (const e of count.values()) { byFaces[e.n] = (byFaces[e.n] ?? 0) + 1; if (e.n === 2 && e.way !== 0) sameWay++ }
  return { byFaces, sameWay }
}
const kept = (m: { net: MeshPair; grid: MeshPair }) => { const s = crossedSurface(m.net, m.grid); if (!s.ok) throw new Error(s.reason); return s }
/** A triangle soup's corners welded on their exact coordinates, as a program that reads an STL welds them. */
function welded(tris: Float32Array): Uint32Array {
  const ids = new Map<string, number>()
  const out = new Uint32Array(tris.length / 3)
  for (let c = 0; c < out.length; c++) {
    const k = `${tris[c * 3]},${tris[c * 3 + 1]},${tris[c * 3 + 2]}`
    let id = ids.get(k)
    if (id === undefined) { id = ids.size; ids.set(k, id) }
    out[c] = id
  }
  return out
}
function randomLumps(n: number, each: (v: Voxels, i: number) => void): void {
  let seed = 20261130
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
  for (let i = 0; i < n; i++) {
    const g = 8 + Math.floor(rnd() * 5)
    const blobs = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => [1.5 + rnd() * (g - 3), 1.5 + rnd() * (g - 3), 1.5 + rnd() * (g - 3), 1 + rnd() * 2.5])
    each(voxels(g, (x, y, z) => (x >= g - 1 || y >= g - 1 || z >= g - 1 ? 0 : Math.max(0, Math.min(1, Math.max(...blobs.map(b => 0.6 + (b[3] - Math.hypot(x + 0.5 - b[0], y + 0.5 - b[1], z + 0.5 - b[2])) * 0.4)))))), i)
  }
}
const edgeToEdge = () => voxels(8, (x, y, z) => ((x === 3 && y === 3 && z === 3) || (x === 4 && y === 4 && z === 3) ? 1 : 0))

describe('crossedSurface turns every kept quad the way its grid face looks (F265)', () => {
  it('a figure with detail: the kept faces as ComfyUI wound them disagree with their neighbours; turned by the grid mesh, none does', () => {
    const m = comfyMeshes(lumpVoxels())
    const s = kept(m)
    // The same faces in the order ComfyUI gave them: what `crossedSurface` returned before it turned any.
    const have = new Set<string>()
    for (let t = 0; t < s.indices.length; t += 3) have.add([s.indices[t], s.indices[t + 1], s.indices[t + 2]].sort((a, b) => a - b).join(','))
    const asWound: number[] = []
    for (let t = 0; t < m.net.indices.length; t += 3) {
      const tri = [m.net.indices[t], m.net.indices[t + 1], m.net.indices[t + 2]]
      if (have.has([...tri].sort((a, b) => a - b).join(','))) asWound.push(...tri)
    }
    expect(asWound.length).toBe(s.indices.length)
    expect(edgesOf(new Uint32Array(asWound)).sameWay).toBeGreaterThan(0)
    expect(edgesOf(s.indices)).toEqual({ byFaces: { 2: 718, 4: 1 }, sameWay: 0 })
  })

  it('a hundred random lumps: never two neighbours wound the same way', () => {
    let wrongAsSent = 0
    randomLumps(100, (v, i) => {
      const m = comfyMeshes(v)
      if (m.grid.indices.length === 0) return
      if (edgesOf(m.net.indices).sameWay > 0) wrongAsSent++
      expect([i, edgesOf(kept(m).indices).sameWay]).toEqual([i, 0])
    })
    // As sent, most lumps have such neighbours: the test is of something that happens.
    expect(wrongAsSent).toBeGreaterThan(30)
  })
})

describe('apartAtTouches: two skins that share an edge get corners of their own (F265)', () => {
  it('the figure\'s one such edge becomes two edges: every edge then has exactly two faces, running opposite ways', () => {
    const m = comfyMeshes(lumpVoxels())
    const s = kept(m)
    const eps = 0.001
    const a = apartAtTouches(m.net.positions, s.indices, eps)
    expect([a.apart, a.left]).toEqual([1, 0])
    expect(edgesOf(a.indices)).toEqual({ byFaces: { 2: 720 }, sameWay: 0 })
    // Two corners of the edge, two skins: four new corners, each `eps` from the one it was copied from, and no
    // corner of the mesh as it came is moved or removed.
    expect(a.positions.length).toBe(m.net.positions.length + 4 * 3)
    expect([...a.positions.subarray(0, m.net.positions.length)]).toEqual([...m.net.positions])
    const moved = new Map<number, number>()
    for (let i = 0; i < a.indices.length; i++) if (a.indices[i] !== s.indices[i]) moved.set(a.indices[i], s.indices[i])
    expect(moved.size).toBe(4)
    for (const [copy, from] of moved) {
      const d = Math.hypot(a.positions[copy * 3] - m.net.positions[from * 3], a.positions[copy * 3 + 1] - m.net.positions[from * 3 + 1], a.positions[copy * 3 + 2] - m.net.positions[from * 3 + 2])
      expect(Math.abs(d - eps)).toBeLessThan(eps * 0.01)
    }
    // The two copies of one corner went different ways: the skins are apart, not moved together.
    const byFrom = new Map<number, number[]>()
    for (const [copy, from] of moved) byFrom.set(from, [...(byFrom.get(from) ?? []), copy])
    for (const [p, q] of byFrom.values()) {
      expect(Math.hypot(a.positions[p * 3] - a.positions[q * 3], a.positions[p * 3 + 1] - a.positions[q * 3 + 1], a.positions[p * 3 + 2] - a.positions[q * 3 + 2])).toBeGreaterThan(eps * 0.5)
    }
  })

  it('two voxels edge to edge, two balls that touch, a hundred random lumps: no edge of four is left, and none could not be told apart', () => {
    const balls = (() => { const b = (cx: number) => voxels(16, (x, y, z) => Math.max(0, Math.min(1, 0.6 + (3.2 - Math.hypot(x + 0.5 - cx, y + 0.5 - 8, z + 0.5 - 8)) * 0.5))); const l = b(5), r = b(11); return voxels(16, (x, y, z) => Math.max(l[z][y][x], r[z][y][x])) })()
    const check = (name: string | number, v: Voxels) => {
      const m = comfyMeshes(v)
      if (m.grid.indices.length === 0) return 0
      const s = kept(m)
      const before = edgesOf(s.indices).byFaces
      const a = apartAtTouches(m.net.positions, s.indices, 0.001)
      const after = edgesOf(a.indices)
      expect([name, Object.keys(after.byFaces), after.sameWay, a.left]).toEqual([name, ['2'], 0, 0])
      expect([name, a.apart]).toEqual([name, (before[4] ?? 0) + (before[6] ?? 0)])
      return a.apart
    }
    expect(check('edge to edge', edgeToEdge())).toBe(1)
    check('two balls', balls)
    let withTouch = 0
    randomLumps(100, (v, i) => { if (check(i, v) > 0) withTouch++ })
    expect(withTouch).toBeGreaterThan(5)
  })

  it('a mesh with no such edge comes back as it went in, the same arrays', () => {
    const m = comfyMeshes(voxels(12, (x, y, z) => (x >= 3 && x < 9 && y >= 2 && y < 7 && z >= 4 && z < 10 ? 1 : 0)))
    const s = kept(m)
    const a = apartAtTouches(m.net.positions, s.indices, 0.001)
    expect(a.positions).toBe(m.net.positions)
    expect(a.indices).toBe(s.indices)
    expect([a.apart, a.left]).toEqual([0, 0])
  })

  it('faces that do not alternate round the edge cannot be told apart: the edge is left as it is and counted', () => {
    const m = comfyMeshes(edgeToEdge())
    // As ComfyUI wound them (the surface with its second skin taken out by hand is not needed: two cubes have none).
    const s = kept(m)
    const turned = Uint32Array.from(s.indices)
    // Turn over every face on the touching edge but one: three run it one way, one the other.
    const count = new Map<string, number[]>()
    for (let t = 0; t < turned.length; t += 3) for (const [p, q] of [[turned[t], turned[t + 1]], [turned[t + 1], turned[t + 2]], [turned[t + 2], turned[t]]]) { const k = p < q ? `${p},${q}` : `${q},${p}`; count.set(k, [...(count.get(k) ?? []), t]) }
    const four = [...count.values()].find(l => l.length === 4)!
    const t = four[0]
    ;[turned[t], turned[t + 1]] = [turned[t + 1], turned[t]]
    const a = apartAtTouches(m.net.positions, turned, 0.001)
    expect([a.apart, a.left]).toEqual([0, 1])
    expect(a.indices).toBe(turned)
  })
})

describe('printableShape: the pair becomes a strict solid, as a program that reads its STL sees it (F265)', () => {
  it('the figure: nothing touching, nothing open, every edge twice and opposite ways after its corners are welded on their coordinates', () => {
    const m = comfyMeshes(lumpVoxels())
    const shape = printableShape(m.net.positions, kept(m).indices, { height: 80, solid: true })
    if (!shape.ok) throw new Error(shape.reason)
    expect([shape.apart, shape.touching]).toEqual([1, 0])
    const r = analyzeMesh({ tris: shape.tris, count: shape.count }, { name: 'P2S', x: 256, y: 256, z: 256 })
    expect([r.watertight, r.openEdges, r.nonManifoldEdges, r.touchingEdges, r.degenerate, r.insideOut]).toEqual([true, 0, 0, 0, 0, false])
    expect(edgesOf(welded(shape.tris))).toEqual({ byFaces: { 2: 720 }, sameWay: 0 })
    // A hundredth of a millimetre in the finished model: the size is what it was.
    expect(APART_MM).toBe(0.01)
    expect(shape.size[2]).toBe(80)
  })

  it('a blob that hangs on the figure by one edge is a crumb once the skins are parted, not a second piece', () => {
    // Met on 2026-11-30: a gargoyle head came back "closed, 2 pieces", the second a speck of twelve triangles 0.2 mm
    // across. The crumbs were counted before the skins were parted, when the speck was still part of the head.
    // A plate one voxel thick, and the same plate with one more voxel that meets its corner along a single edge and
    // nowhere else (nothing above or below it to meet at a point).
    const plate = (x: number, y: number, z: number) => x >= 3 && x <= 14 && y >= 3 && y <= 14 && z === 5
    const base = comfyMeshes(voxels(20, (x, y, z) => (plate(x, y, z) ? 1 : 0)))
    const m = comfyMeshes(voxels(20, (x, y, z) => (plate(x, y, z) || (x === 15 && y === 15 && z === 5) ? 1 : 0)))
    const before = printableShape(base.net.positions, kept(base).indices, { height: 80, solid: true })
    const shape = printableShape(m.net.positions, kept(m).indices, { height: 80, solid: true })
    if (!shape.ok || !before.ok) throw new Error('not built')
    expect([before.apart, before.pieces, before.crumbs.pieces]).toEqual([0, 1, 0])
    // The touch is parted, the voxel is then a piece of its own (a lone voxel's surface is six quads) and far under
    // a fiftieth of the plate: left out, counted, and the plate is what it was.
    expect(shape.apart).toBeGreaterThan(0)
    expect(shape.touching).toBe(0)
    expect(shape.crumbs).toEqual({ pieces: 1, triangles: 12 })
    expect([shape.pieces, shape.count]).toEqual([1, before.count])
    const r = analyzeMesh({ tris: shape.tris, count: shape.count }, { name: 'P2S', x: 256, y: 256, z: 256 })
    expect([r.watertight, r.shells, r.touchingEdges]).toEqual([true, before.pieces, 0])
  })

  it('the same figure as the box sent it, with no grid mesh to go by, is not touched: its faces are not turned one way, so no skin can be told from another', () => {
    const m = comfyMeshes(lumpVoxels())
    const shape = printableShape(m.net.positions, m.net.indices, { height: 80 })
    if (!shape.ok) throw new Error(shape.reason)
    expect([shape.apart, shape.touching, shape.count]).toEqual([0, 0, m.net.indices.length / 3])
    const r = analyzeMesh({ tris: shape.tris, count: shape.count }, { name: 'P2S', x: 256, y: 256, z: 256 })
    expect([r.watertight, r.openEdges, r.nonManifoldEdges, r.touchingEdges]).toEqual([false, 5, 65, 7])
  })
})
