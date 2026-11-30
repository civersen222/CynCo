/**
 * engine/print3d/surface.ts: the faces of a shape model's mesh that are really its surface (F262). The robot of
 * F258, made on the image box on 2026-11-30 from a picture already cut out, failed the closed check with 9,291 edges
 * of three faces: ComfyUI's surface-net mesher puts a quad on every 2 × 2 block of cells the surface passes through,
 * crossed or not. Its basic mesh of the same voxels has one face per crossed grid edge, and `crossedSurface` keeps the
 * quads that have one (on the real pair: 130,072 of 133,686 quads, no open edge, no edge of three).
 *
 * The real pair is 14 MB and stays on the box; here the two meshers are written out as ComfyUI's code of that day
 * has them (`comfyMeshes` in fixtures.ts), so the reader is pinned against what they make of small voxel grids, the cases that go
 * wrong included.
 */
import { describe, expect, it } from 'vitest'
import { analyzeMesh } from '../../print3d/mesh.js'
import { crossedSurface, type Triangles } from '../../print3d/surface.js'
import { comfyMeshes, lumpVoxels, voxels, type Voxels } from './fixtures.js'

/** How many edges have each number of faces. */
function edges(indices: Uint32Array): Record<number, number> {
  const count = new Map<string, number>()
  for (let t = 0; t < indices.length; t += 3) {
    for (const [p, q] of [[indices[t], indices[t + 1]], [indices[t + 1], indices[t + 2]], [indices[t + 2], indices[t]]]) {
      const k = p < q ? `${p},${q}` : `${q},${p}`
      count.set(k, (count.get(k) ?? 0) + 1)
    }
  }
  const h: Record<number, number> = {}
  for (const n of count.values()) h[n] = (h[n] ?? 0) + 1
  return h
}
const odd = (h: Record<number, number>) => Object.entries(h).filter(([n]) => Number(n) % 2 === 1).reduce((s, [, c]) => s + c, 0)
const kept = (m: { net: Triangles; grid: Triangles }) => { const s = crossedSurface(m.net, m.grid); if (!s.ok) throw new Error(s.reason); return s }

/** A ball of radius `r` cells in the middle of an `n`³ grid, soft at its edge as a decoded shape is. */
const ball = (n: number, r: number, cx = n / 2, cy = n / 2, cz = n / 2) => voxels(n, (x, y, z) => Math.max(0, Math.min(1, 0.6 + (r - Math.hypot(x + 0.5 - cx, y + 0.5 - cy, z + 0.5 - cz)) * 0.5)))

const lump = lumpVoxels

describe('crossedSurface', () => {
  it('a figure with detail: ComfyUI\'s surface net has edges with an odd number of faces; the kept faces have none, one quad for each crossed grid edge', () => {
    const m = comfyMeshes(lump())
    // What the box sends: faces that end on the surface. This is the defect, and the reason the test means something.
    // The same pattern the real robot's mesh had (53 open, 9,291 of three, 836 of four): open edges and edges of three.
    expect(edges(m.net.indices)).toEqual({ 1: 5, 2: 684, 3: 65, 4: 7 })
    expect(m.net.indices.length / 6).toBe(266)
    const s = kept(m)
    const h = edges(s.indices)
    // 26 of the 266 quads were a second skin. What is left has one edge of four, where the surface touches itself.
    expect(h).toEqual({ 2: 718, 4: 1 })
    expect(odd(h)).toBe(0)
    expect(s.extra).toBe(52)
    expect(s.atWall).toBe(0)
    // One quad, two triangles, for each face of the basic mesh.
    expect(s.indices.length / 3).toBe(m.grid.indices.length / 3)
    expect(s.indices.length / 3 + s.extra).toBe(m.net.indices.length / 3)
  })

  it('holds for shapes of every kind: boxes, thin plates and rods, two balls that touch, a hollow, a slope', () => {
    // Each ball is built once. Built inside the voxel function they were two whole grids for every voxel, 33 million
    // evaluations: 1.8 s on this PC and over the 5 s a test gets on the Linux runner (it timed out there on 2026-11-30).
    const left = ball(16, 3.2, 5, 8, 8), right = ball(16, 3.2, 11, 8, 8)
    const shapes: Record<string, Voxels> = {
      box: voxels(12, (x, y, z) => (x >= 3 && x < 9 && y >= 2 && y < 7 && z >= 4 && z < 10 ? 1 : 0)),
      'plate one voxel thick': voxels(12, (x, y, z) => (z === 5 && x >= 2 && x < 10 && y >= 2 && y < 10 ? 1 : 0)),
      'rod one voxel thick': voxels(12, (x, y, z) => (x === 6 && y === 6 && z >= 2 && z < 10 ? 0.9 : 0)),
      'two balls that touch': voxels(16, (x, y, z) => Math.max(left[z][y][x], right[z][y][x])),
      hollow: voxels(16, (x, y, z) => { const d = Math.hypot(x - 7.5, y - 7.5, z - 7.5); return d < 6 && d > 3 ? 1 : 0 }),
      slope: voxels(14, (x, y, z) => (z >= 2 && z < 2 + Math.min(9, Math.max(1, x - y + 4)) && x >= 2 && x < 12 && y >= 2 && y < 12 ? 0.8 : 0.1)),
      'a big smooth ball': ball(16, 5.3),
      'two voxels corner to corner': voxels(8, (x, y, z) => ((x === 3 && y === 3 && z === 3) || (x === 4 && y === 4 && z === 4) ? 1 : 0)),
      'two voxels edge to edge': voxels(8, (x, y, z) => ((x === 3 && y === 3 && z === 3) || (x === 4 && y === 4 && z === 3) ? 1 : 0)),
    }
    for (const [name, v] of Object.entries(shapes)) {
      const m = comfyMeshes(v)
      const s = kept(m)
      expect([name, odd(edges(s.indices))]).toEqual([name, 0])
      expect([name, s.indices.length / 3]).toEqual([name, m.grid.indices.length / 3])
    }
  })

  it('a hundred random lumps: never an edge with an odd number of faces left, and never a crossed edge without its quad', () => {
    let seed = 20261130
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
    let withDefect = 0
    for (let i = 0; i < 100; i++) {
      const n = 8 + Math.floor(rnd() * 5)
      const blobs = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => [1.5 + rnd() * (n - 3), 1.5 + rnd() * (n - 3), 1.5 + rnd() * (n - 3), 1 + rnd() * 2.5])
      // Inside the far wall by a cell, so no shape runs into it (that case has its own test).
      const v = voxels(n, (x, y, z) => (x >= n - 1 || y >= n - 1 || z >= n - 1 ? 0 : Math.max(0, Math.min(1, Math.max(...blobs.map(b => 0.6 + (b[3] - Math.hypot(x + 0.5 - b[0], y + 0.5 - b[1], z + 0.5 - b[2])) * 0.4))))))
      const m = comfyMeshes(v)
      if (m.grid.indices.length === 0) continue
      if (odd(edges(m.net.indices)) > 0) withDefect++
      const s = kept(m)
      expect([i, odd(edges(s.indices)), s.atWall]).toEqual([i, 0, 0])
      expect([i, s.indices.length]).toEqual([i, m.grid.indices.length])
    }
    // Most lumps show the defect as sent: it is the rule on anything that is not a box, not a rare case.
    expect(withDefect).toBeGreaterThan(50)
  })

  it('the kept faces are a mesh analyzeMesh calls closed, where the mesh as sent is not', () => {
    const m = comfyMeshes(lump())
    const tris = (t: Triangles, indices: Uint32Array) => { const out = new Float32Array(indices.length * 3); indices.forEach((v, i) => out.set(t.positions.subarray(v * 3, v * 3 + 3), i * 3)); return { tris: out, count: indices.length / 3 } }
    const plate = { name: 'P2S', x: 256, y: 256, z: 256 }
    const sent = analyzeMesh(tris(m.net, m.net.indices), plate)
    const clean = analyzeMesh(tris(m.net, kept(m).indices), plate)
    expect([sent.watertight, sent.openEdges, sent.nonManifoldEdges, sent.touchingEdges]).toEqual([false, 5, 65, 7])
    expect([clean.watertight, clean.openEdges, clean.nonManifoldEdges, clean.touchingEdges]).toEqual([true, 0, 0, 1])
  })

  it('a shape that runs into the far wall of the grid is open there, and that is counted, not taken for a misfit', () => {
    // A bar from the middle out through the last layer of the grid on x: the surface net has no cells past the wall.
    const m = comfyMeshes(voxels(10, (x, y, z) => (x >= 4 && y >= 3 && y < 7 && z >= 3 && z < 7 ? 1 : 0)))
    const s = kept(m)
    expect(s.atWall).toBeGreaterThan(0)
    // Every crossed edge that has four cells around it got its quad; the others are the opening.
    expect(s.indices.length / 6).toBe(m.grid.indices.length / 6 - s.atWall)
    expect(edges(s.indices)[1]).toBeGreaterThan(0)
  })

  it('refuses a pair that is not one, and says why, so the caller builds the mesh as it was sent', () => {
    const a = comfyMeshes(lump())
    // The grid mesh of another shape: the quads find no faces.
    const other = comfyMeshes(ball(16, 3.1, 6, 9, 7))
    const mismatch = crossedSurface(a.net, other.grid)
    expect(mismatch.ok).toBe(false)
    expect(!mismatch.ok && mismatch.reason).toMatch(/^the two meshes of the shape do not line up \([\d,]+ of [\d,]+ crossed grid edges found their face, [\d,]+ faces fit no four cells\): the image box's mesher may have changed$/)
    // A surface net shifted by a cell, as a ComfyUI that changed how the two line up would send it.
    const shifted = { positions: a.net.positions.map((p, i) => (i % 3 === 0 ? p + 2 / 16 : p)), indices: a.net.indices }
    expect(crossedSurface(shifted, a.grid).ok).toBe(false)
    // A "grid mesh" that is not on the grid, two meshes swapped, an empty one, a mesh that is not quads.
    expect(crossedSurface(a.net, { positions: a.grid.positions.map(p => p * 1.013), indices: a.grid.indices })).toEqual({ ok: false, reason: 'the grid mesh of the shape is not on whole grid coordinates' })
    expect(crossedSurface(a.grid, a.net).ok).toBe(false)
    expect(crossedSurface(a.net, { positions: new Float32Array(0), indices: new Uint32Array(0) })).toEqual({ ok: false, reason: 'one of the two meshes of the shape has no triangles' })
    expect(crossedSurface({ positions: a.net.positions, indices: a.net.indices.subarray(0, 9) }, a.grid)).toEqual({ ok: false, reason: 'the surface mesh is not made of quads (an odd number of triangles)' })
    const tilted = { positions: Float32Array.from(a.grid.positions), indices: a.grid.indices }
    // One corner of one face moved two whole steps off on every axis: still on the grid, in no grid plane.
    tilted.positions[a.grid.indices[0] * 3] += 4 / 16; tilted.positions[a.grid.indices[0] * 3 + 1] -= 4 / 16; tilted.positions[a.grid.indices[0] * 3 + 2] += 4 / 16
    expect(crossedSurface(a.net, tilted)).toEqual({ ok: false, reason: 'the grid mesh of the shape has a face that lies in no grid plane' })
  })

  it('a mesher that is already right loses nothing: every quad kept, none extra', () => {
    const m = comfyMeshes(lump())
    const clean = { positions: m.net.positions, indices: kept(m).indices }
    const again = crossedSurface(clean, m.grid)
    expect(again.ok && [again.extra, again.indices.length]).toEqual([0, clean.indices.length])
  })
})
