/**
 * engine/print3d/measure.ts: a mesh in numbers the chat model can read (F272).
 * Where a plane cuts it (islands and holes, round ones by diameter, alike
 * ones counted once), where a line passes through material, and a mesh cut
 * level by level. Every shape here is drawn by hand, so each answer is known.
 */
import { describe, expect, it } from 'bun:test'
import { across, cutMesh, cutText, lineSpans, lineText, surveyLines } from '../../print3d/measure.js'
import type { Mesh } from '../../print3d/mesh.js'
import { box, inward } from './fixtures.js'

const mesh = (tris: number[]): Mesh => ({ tris: Float32Array.from(tris), count: tris.length / 9 })

/**
 * A tube standing from z0 to z1 round (cx, cy): `n` flat sides, its corners on the radius `R`, a bore of radius
 * `r` (0: a solid rod), every face looking out of the material.
 */
function tube(cx: number, cy: number, R: number, r: number, z0: number, z1: number, n = 48): number[] {
  const at = (rad: number, i: number, z: number): number[] => [cx + rad * Math.cos((2 * Math.PI * (i % n)) / n), cy + rad * Math.sin((2 * Math.PI * (i % n)) / n), z]
  const out: number[] = []
  const tri = (a: number[], b: number[], c: number[]) => out.push(...a, ...b, ...c)
  for (let i = 0; i < n; i++) {
    const o0 = at(R, i, z0), o1 = at(R, i + 1, z0), o2 = at(R, i + 1, z1), o3 = at(R, i, z1)
    tri(o0, o1, o2); tri(o0, o2, o3)
    const centre0 = [cx, cy, z0], centre1 = [cx, cy, z1]
    if (r > 0) {
      const q0 = at(r, i, z0), q1 = at(r, i + 1, z0), q2 = at(r, i + 1, z1), q3 = at(r, i, z1)
      tri(q0, q2, q1); tri(q0, q3, q2)
      tri(o3, o2, q2); tri(o3, q2, q3)
      tri(o0, q1, o1); tri(o0, q0, q1)
    } else {
      tri(o3, o2, centre1)
      tri(o0, centre0, o1)
    }
  }
  return out
}

describe('cutMesh', () => {
  it('a box cut across z is one outline, its own rectangle; a corner on the plane counts as above it', () => {
    const m = mesh(box(0, 0, 0, 20, 10, 8))
    const cut = cutMesh(m, 'z', 4)
    expect(cut.islands.length).toBe(1)
    expect([cut.open, cut.more]).toEqual([0, 0])
    const o = cut.islands[0]
    expect([o.min, o.max, o.holes.length, o.round]).toEqual([[0, 0], [20, 10], 0, null])
    expect(o.area).toBeCloseTo(200, 6)
    expect(o.centre[0]).toBeCloseTo(10, 6)
    expect(o.centre[1]).toBeCloseTo(5, 6)
    // Level with the flat top: what is under that top. Level with the flat bottom, and past either end: nothing.
    expect(cutMesh(m, 'z', 8).islands.length).toBe(1)
    expect(cutMesh(m, 'z', 0).islands.length).toBe(0)
    expect(cutMesh(m, 'z', 9).islands.length).toBe(0)
    expect(cutMesh(m, 'z', -1).islands.length).toBe(0)
  })

  it('a cut across x or y is drawn in the other two axes', () => {
    const m = mesh(box(0, 0, 0, 20, 10, 8))
    expect(across('x')).toEqual(['y', 'z'])
    expect(across('y')).toEqual(['x', 'z'])
    const x = cutMesh(m, 'x', 5).islands[0]
    expect([x.min, x.max]).toEqual([[0, 0], [10, 8]])
    const y = cutMesh(m, 'y', 5).islands[0]
    expect([y.min, y.max]).toEqual([[0, 0], [20, 8]])
    expect(cutText(cutMesh(m, 'y', 5))).toEqual(['Cut across y at 5 (1 outline; x and z in mm):', '- a piece 20 × 8 at x 0..20 z 0..8'])
  })

  it('a tube is a ring: an island with its bore as a hole, both round, by their diameters', () => {
    const cut = cutMesh(mesh(tube(10, 20, 20, 16, 0, 30)), 'z', 15)
    expect(cut.islands.length).toBe(1)
    const ring = cut.islands[0]
    expect(ring.holes.length).toBe(1)
    expect(ring.round).toBeCloseTo(40, 4)
    expect(ring.holes[0].round).toBeCloseTo(32, 4)
    expect(cutText(cut)).toEqual(['Cut across z at 15 (2 outlines; x and y in mm):', '- a ring Ø 40 outside, Ø 32 inside (wall 4), centre x 10 y 20'])
  })

  it('a rod is a solid round; an eight-sided post is a piece by its box, never called round', () => {
    expect(cutText(cutMesh(mesh(tube(0, 0, 6, 0, 0, 10)), 'z', 5))).toEqual(['Cut across z at 5 (1 outline; x and y in mm):', '- a solid round Ø 12, centre x 0 y 0'])
    const post = cutMesh(mesh(tube(0, 0, 6, 0, 0, 10, 8)), 'z', 5)
    expect(post.islands[0].round).toBeNull()
    expect(cutText(post)[1]).toBe('- a piece 12 × 12 at x -6..6 y -6..6')
  })

  it('twenty blocks round a centre are counted once, with their circle, their size and the gaps between them', () => {
    // The slotted cone of the washing bowl (F272), as a drawing: a wall, and twenty slats round the middle.
    const tris: number[] = [...tube(100, 50, 60, 56, 0, 20)]
    for (let i = 0; i < 20; i++) {
      const a = (2 * Math.PI * i) / 20
      const x = 100 + 25 * Math.cos(a), y = 50 + 25 * Math.sin(a)
      tris.push(...box(x - 2, y - 2, 0, x + 2, y + 2, 20))
    }
    const lines = cutText(cutMesh(mesh(tris), 'z', 10))
    expect(lines[0]).toBe('Cut across z at 10 (22 outlines; x and y in mm):')
    expect(lines[1]).toBe('- a ring Ø 120 outside, Ø 112 inside (wall 4), centre x 100 y 50')
    expect(lines[2]).toMatch(/^- 20 pieces alike round a circle Ø 50 centred x 100 y 50, evenly spaced: each about [\d.]+ along the circle and [\d.]+ across it, gaps about [\d.]+$/)
    const [, along, gap] = /about ([\d.]+) along the circle and [\d.]+ across it, gaps about ([\d.]+)/.exec(lines[2])!
    // A slat every 7.85 mm of the circle: what a slat takes and the gap beside it add up to that.
    expect(Number(along) + Number(gap)).toBeCloseTo((2 * Math.PI * 25) / 20, 0)
    expect(lines.length).toBe(3)
  })

  it('round holes on a circle are said by their diameter; blocks in a row are alike but on no circle; two alike are said one by one', () => {
    const rods: number[] = []
    for (let i = 0; i < 6; i++) rods.push(...tube(30 * Math.cos((Math.PI * i) / 3), 30 * Math.sin((Math.PI * i) / 3), 3, 0, 0, 5, 24))
    expect(cutText(cutMesh(mesh(rods), 'z', 2))[1]).toMatch(/^- 6 solid rounds alike round a circle Ø 60 centred x 0 y 0, evenly spaced: each Ø 6, gaps about [\d.]+$/)
    const row: number[] = []
    for (let i = 0; i < 5; i++) row.push(...box(i * 10, 0, 0, i * 10 + 4, 4, 5))
    expect(cutText(cutMesh(mesh(row), 'z', 2))).toEqual(['Cut across z at 2 (5 outlines; x and y in mm):', '- 5 pieces alike, each about 4 × 4, between x 0..44 y 0..4'])
    const two = [...box(0, 0, 0, 4, 4, 5), ...box(10, 0, 0, 14, 4, 5)]
    expect(cutText(cutMesh(mesh(two), 'z', 2))).toEqual(['Cut across z at 2 (2 outlines; x and y in mm):', '- a piece 4 × 4 at x 0..4 y 0..4', '- a piece 4 × 4 at x 10..14 y 0..4'])
  })

  it('a piece that fills little of its box says so: a thin or bent shape', () => {
    // An L: two bars that share an edge of corners, 20 long and 2 thick each.
    const l = [...box(0, 0, 0, 20, 2, 5), ...box(0, 2, 0, 2, 20, 5)]
    const lines = cutText(cutMesh(mesh(l), 'z', 2))
    expect(lines.some(x => /a piece 20 × 2 /.test(x) || /filling \d+ % of that box/.test(x))).toBe(true)
  })

  it('a mesh with a wall missing has an outline that does not close, and the cut says so', () => {
    const open = box(0, 0, 0, 10, 10, 10).slice(0, 9 * 10) // without its last face, a side
    const cut = cutMesh(mesh(open), 'z', 5)
    expect(cut.open).toBeGreaterThan(0)
    expect(cut.islands.length).toBe(0)
    expect(cutText(cut)).toEqual(['Cut across z at 5: no material there. An outline there does not close: the mesh is open where this plane passes.'])
  })

  it('nothing at the place asked: said in one line; more kinds than fit: the smallest are counted', () => {
    expect(cutText(cutMesh(mesh(box(0, 0, 0, 5, 5, 5)), 'z', 20))).toEqual(['Cut across z at 20: no material there.'])
    const many: number[] = []
    for (let i = 0; i < 5; i++) many.push(...box(i * 100, 0, 0, i * 100 + 10 * (i + 1), 3 * (i + 1), 5))
    const lines = cutText(cutMesh(mesh(many), 'z', 2), 3)
    expect(lines.length).toBe(5)
    expect(lines[1]).toBe('- a piece 50 × 15 at x 400..450 y 0..15')
    expect(lines[4]).toBe('- … and 2 smaller kinds of outline')
  })
})

describe('lineSpans', () => {
  it('a line through a box is one stretch of material; beside it, none', () => {
    const m = mesh(box(0, 0, 0, 20, 10, 8))
    expect(lineSpans(m, 'z', 5, 5)).toEqual({ spans: [[0, 8]], clean: true })
    expect(lineSpans(m, 'z', 25, 5)).toEqual({ spans: [], clean: true })
    const x = lineSpans(m, 'x', 5, 4)
    expect(x.clean).toBe(true)
    expect(x.spans.length).toBe(1)
    expect(x.spans[0][0]).toBeCloseTo(0, 6)
    expect(x.spans[0][1]).toBeCloseTo(20, 6)
    const y = lineSpans(m, 'y', 5, 4)
    expect([y.clean, y.spans.length]).toEqual([true, 1])
    expect(y.spans[0][1] - y.spans[0][0]).toBeCloseTo(10, 6)
    expect(lineText('z', 5, 5, lineSpans(m, 'z', 5, 5))).toBe('Line along z through x 5 y 5: material at z 0..8 (8 thick).')
    expect(lineText('z', 25, 5, lineSpans(m, 'z', 25, 5))).toBe('Line along z through x 25 y 5: no material on it (open space there: a hole, a hollow, or beside the model).')
  })

  it('a line that runs exactly through a shared edge counts the wall once', () => {
    // The top and the bottom of a box are two triangles each, split along the diagonal from corner to corner.
    const tenths = (r: { spans: [number, number][] }) => r.spans.map(s => s.map(v => Math.round(v * 10) / 10))
    const through = lineSpans(mesh(box(0, 0, 0, 10, 10, 6)), 'z', 5, 5)
    expect([tenths(through), through.clean]).toEqual([[[0, 6]], true])
    // And a line asked exactly down a corner is read just inside it.
    expect(tenths(lineSpans(mesh(box(0, 0, 0, 10, 10, 6)), 'z', 0, 0))).toEqual([[0, 6]])
  })

  it('across a tube: two walls with the bore between them; down the bore: nothing', () => {
    const m = mesh(tube(0, 0, 20, 16, 0, 30))
    const r = lineSpans(m, 'x', 0, 15)
    expect(r.clean).toBe(true)
    expect(r.spans.length).toBe(2)
    expect(r.spans[0][0]).toBeCloseTo(-20, 3)
    expect(r.spans[0][1]).toBeCloseTo(-16, 1)
    expect(r.spans[1][0]).toBeCloseTo(16, 1)
    expect(r.spans[1][1]).toBeCloseTo(20, 3)
    expect(lineSpans(m, 'z', 0, 0).spans).toEqual([])
    expect(lineText('x', 0, 15, r)).toMatch(/^Line along x through y 0 z 15: material at x -20\.\.-16 \(4 thick\); x 16\.\.20 \(4 thick\)\.$/)
  })

  it('a floor under a hollow: where the floor starts and how thick it is', () => {
    // A cup: a tube on a plate.
    const cup = [...tube(0, 0, 20, 16, 4, 40), ...tube(0, 0, 20, 0, 0, 4)]
    expect(lineSpans(mesh(cup), 'z', 3, 2).spans.map(s => s.map(v => Math.round(v * 10) / 10))).toEqual([[0, 4]])
    expect(lineSpans(mesh(cup), 'z', 18, 0).spans.map(s => s.map(v => Math.round(v * 10) / 10))).toEqual([[0, 40]])
  })

  it('a mesh whose faces look inward is read by every second crossing, and says so', () => {
    const r = lineSpans(mesh(inward(box(0, 0, 0, 20, 10, 8))), 'z', 5, 5)
    expect(r).toEqual({ spans: [[0, 8]], clean: false })
    expect(lineText('z', 5, 5, r)).toBe('Line along z through x 5 y 5: material at z 0..8 (8 thick). (The mesh is open or inside out on this line: read these with care.)')
  })
})

describe('surveyLines', () => {
  it('a mesh nobody described, level by level: a cup is a solid round at the bottom and a ring above', () => {
    const cup = mesh([...tube(50, 50, 20, 16, 4, 40), ...tube(50, 50, 20, 0, 0, 4)])
    const lines = surveyLines(cup, [30, 30, 0], [70, 70, 40])
    expect(lines[0]).toBe('What is in it, cut across z level by level (x and y in mm; each line is one height, biggest outline first):')
    expect(lines.length).toBe(8)
    expect(lines[1]).toBe('- z 1.6: a solid round Ø 40, centre x 50 y 50')
    expect(lines[4]).toBe('- z 20: a ring Ø 40 outside, Ø 32 inside (wall 4), centre x 50 y 50')
    expect(lines[7]).toBe('- z 38.4: a ring Ø 40 outside, Ø 32 inside (wall 4), centre x 50 y 50')
  })

  it('stays inside its budget, and a flat mesh has no levels', () => {
    const cup = mesh([...tube(50, 50, 20, 16, 4, 40), ...tube(50, 50, 20, 0, 0, 4)])
    const short = surveyLines(cup, [30, 30, 0], [70, 70, 40], 300)
    expect(short[short.length - 1]).toBe('- … (more levels left out to keep this short)')
    expect(short.join('\n').length).toBeLessThan(450)
    expect(surveyLines(cup, [0, 0, 5], [10, 10, 5])).toEqual([])
  })
})
