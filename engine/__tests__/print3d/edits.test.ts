/**
 * engine/print3d/edits.ts: where each edit the owner makes in the 3D view puts a part (2026-12-10). The target
 * boxes these give are what MakeModel holds the build to afterwards, so every kind of edit is pinned here with
 * the numbers worked out by hand.
 */
import { describe, expect, it } from 'vitest'
import { placeEdits, shapeTriangles, validateEdits, boxOf, type Edit, type Shaped } from '../../print3d/edits.js'
import type { Frame3, Vec3 } from '../../print3d/parts.js'

const near = (a: readonly number[], b: readonly number[], tol = 1e-4) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol)
const I: Frame3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
const cube = (size: Vec3, at: Vec3 = [0, 0, 0]): Float32Array => shapeTriangles('box', size, at)
const part = (triangles: Float32Array, hinge: Shaped['hinge'] = null, frame: Frame3 | null = I): Shaped => ({ triangles, hinge, frame })
const place = (parts: Map<number, Shaped>, edits: Edit[]) => {
  const r = placeEdits(parts, edits)
  if (!r.ok) throw new Error(r.reason)
  return r.placed
}

describe('placeEdits', () => {
  it('move shifts the box', () => {
    const p = place(new Map([[1, part(cube([10, 10, 10]))]]), [{ kind: 'move', target: 1, by: [5, 0, 0] }])
    expect(p.get(1)!.box).toEqual({ min: [5, 0, 0], max: [15, 10, 10] })
  })

  it('rotate about a hinge is not rotate about the centre', () => {
    const tall = cube([4, 6, 30])
    // Hinged at its foot (the origin), as rotate([0, a, 0]) right after a translate turns it.
    const hinged = place(new Map([[1, part(tall, { at: [0, 0, 0], axes: I })]]), [{ kind: 'rotate', target: 1, axis: 1, degrees: 90 }]).get(1)!
    expect(near(hinged.box.min, [0, 0, -4])).toBe(true)
    expect(near(hinged.box.max, [30, 6, 0])).toBe(true)
    // With no hinge it turns about the middle of its box, which stays where it was.
    const free = place(new Map([[1, part(tall)]]), [{ kind: 'rotate', target: 1, axis: 1, degrees: 90 }]).get(1)!
    expect(near(free.box.min, [2 - 15, 0, 15 - 2])).toBe(true)
    expect(near(free.box.max, [2 + 15, 6, 15 + 2])).toBe(true)
  })

  it('two turns of 45 degrees about Z are one of 90; the own axes turn with the part and the hinge stays', () => {
    const start = (): Map<number, Shaped> => new Map([[1, part(cube([10, 4, 2]), { at: [0, 0, 0], axes: I })]])
    const twice = place(start(), [{ kind: 'rotate', target: 1, axis: 2, degrees: 45 }, { kind: 'rotate', target: 1, axis: 2, degrees: 45 }]).get(1)!
    const once = place(start(), [{ kind: 'rotate', target: 1, axis: 2, degrees: 90 }]).get(1)!
    expect(near(twice.box.min, once.box.min) && near(twice.box.max, once.box.max)).toBe(true)
    expect(near(once.frame![0], [0, 1, 0])).toBe(true)
    expect(once.hinge!.at).toEqual([0, 0, 0])
    expect(once.hinge!.axes).toEqual(I)
  })

  it('a move carries the hinge with the part', () => {
    const p = place(new Map([[1, part(cube([4, 6, 30]), { at: [0, 0, 0], axes: I })]]), [
      { kind: 'move', target: 1, by: [100, 0, 0] }, { kind: 'rotate', target: 1, axis: 1, degrees: 90 },
    ]).get(1)!
    expect(p.hinge!.at).toEqual([100, 0, 0])
    expect(near(p.box.min, [100, 0, -4]) && near(p.box.max, [130, 6, 0])).toBe(true)
  })

  it("resize stretches along the part's own axis, the kept face staying where it is", () => {
    // A 10 x 10 x 30 cube laid on its side: its own z runs along the plate's x.
    const frame: Frame3 = [[0, 0, -1], [0, 1, 0], [1, 0, 0]]
    const lying = shapeTriangles('box', [30, 10, 10], [0, 0, 0])
    const p = place(new Map([[1, part(lying, null, frame)]]), [{ kind: 'resize', target: 1, axis: 2, size: 40, keep: 'min' }]).get(1)!
    expect(near(p.box.min, [0, 0, 0]) && near(p.box.max, [40, 10, 10])).toBe(true)
    expect(near([p.ownBox.max[2] - p.ownBox.min[2]], [40])).toBe(true)
    const shrunk = place(new Map([[1, part(lying, null, frame)]]), [{ kind: 'resize', target: 1, axis: 2, size: 20, keep: 'max' }]).get(1)!
    expect(near(shrunk.box.min, [10, 0, 0]) && near(shrunk.box.max, [30, 10, 10])).toBe(true)
  })

  it('copy places a second set of triangles, and a move then moves only the copy', () => {
    const p = place(new Map([[1, part(cube([10, 10, 10]))]]), [{ kind: 'copy', of: 1, handle: 'c1' }, { kind: 'move', target: 'c1', by: [10, 0, 0] }])
    expect(p.get(1)!.box).toEqual({ min: [0, 0, 0], max: [10, 10, 10] })
    expect(p.get('c1')!.box).toEqual({ min: [10, 0, 0], max: [20, 10, 10] })
  })

  it('adds a box, a cylinder and a wedge where they are placed, a hole marked as one', () => {
    const p = place(new Map(), [
      { kind: 'add', handle: 's1', shape: 'box', size: [10, 20, 5], at: [1, 2, 3], hole: false },
      { kind: 'add', handle: 's2', shape: 'cylinder', size: [8, 8, 12], at: [0, 0, 0], hole: true },
      { kind: 'add', handle: 's3', shape: 'wedge', size: [20, 10, 6], at: [0, 0, 0], hole: false },
    ])
    expect(p.get('s1')!.box).toEqual({ min: [1, 2, 3], max: [11, 22, 8] })
    expect(near(p.get('s2')!.box.min, [0, 0, 0], 1e-3) && near(p.get('s2')!.box.max, [8, 8, 12], 1e-3)).toBe(true)
    expect(p.get('s2')!.hole).toBe(true)
    expect(p.get('s3')!.box).toEqual({ min: [0, 0, 0], max: [20, 10, 6] })
  })

  it('a description is a point where the owner clicked', () => {
    const p = place(new Map(), [{ kind: 'describe', handle: 'd1', at: [402.1, 61, 34.5], normal: [0, 0, 1], words: 'a ledge to stop the balls' }])
    expect(p.get('d1')!.box).toEqual({ min: [402.1, 61, 34.5], max: [402.1, 61, 34.5] })
  })

  it('names an edit whose target is no part and no handle made before it', () => {
    expect(placeEdits(new Map(), [{ kind: 'move', target: 7, by: [1, 0, 0] }])).toEqual({ ok: false, reason: 'edit 1: part 7 is not in this model' })
    expect(placeEdits(new Map(), [{ kind: 'move', target: 'c1', by: [1, 0, 0] }])).toEqual({ ok: false, reason: 'edit 1: c1 is not made by an earlier edit' })
  })
})

describe('placeEdits: a solid\'s own corners', () => {
  it('are turned with the part, so its whole box is known even where a union hid its faces', () => {
    // A 10 x 10 x 2 slab whose front half is buried: its faces show x 5..10 only; its corners say x 0..10.
    const faces = shapeTriangles('box', [5, 10, 2], [5, 0, 0])
    const corners: Vec3[] = [0, 1, 2, 3, 4, 5, 6, 7].map(i => [i & 1 ? 10 : 0, i & 2 ? 10 : 0, i & 4 ? 2 : 0])
    const p = place(new Map([[1, { triangles: faces, hinge: { at: [0, 0, 0], axes: I }, frame: I, corners }]]), [{ kind: 'rotate', target: 1, axis: 1, degrees: -90 }]).get(1)!
    expect(near(p.solidBox!.min, [-2, 0, 0]) && near(p.solidBox!.max, [0, 10, 10])).toBe(true)
  })

  it('stretch with the part: what a union hid grows by as much as the faces do, from the kept face', () => {
    const faces = shapeTriangles('box', [5, 10, 2], [5, 0, 0])
    const corners: Vec3[] = [0, 1, 2, 3, 4, 5, 6, 7].map(i => [i & 1 ? 10 : 0, i & 2 ? 10 : 0, i & 4 ? 2 : 0])
    const p = place(new Map([[1, { triangles: faces, hinge: null, frame: I, corners }]]), [{ kind: 'resize', target: 1, axis: 0, size: 10, keep: 'max' }]).get(1)!
    expect(near(p.box.min, [0, 0, 0]) && near(p.box.max, [10, 10, 2])).toBe(true)
    expect(near(p.solidBox!.min, [-5, 0, 0]) && near(p.solidBox!.max, [10, 10, 2])).toBe(true)
  })
})

describe('shapeTriangles and boxOf', () => {
  it('a 48-sided cylinder fills its box exactly', () => {
    const t = shapeTriangles('cylinder', [10, 10, 4], [5, 5, 0])
    expect(t.length % 9).toBe(0)
    const b = boxOf(t)
    expect(near(b.min, [5, 5, 0], 1e-4) && near(b.max, [15, 15, 4], 1e-4)).toBe(true)
  })
})

describe('validateEdits', () => {
  const ids = new Set([1, 2, 27])
  const ok = (raw: unknown) => validateEdits(raw, ids)
  it('takes well-formed edits', () => {
    const r = ok([{ kind: 'move', target: 27, by: [5, 0, 0] }, { kind: 'rotate', target: 27, axis: 1, degrees: 3 }])
    expect(r.ok).toBe(true)
  })
  it('refuses, naming the edit: too many, too far, too small, an unknown part, a handle before it is made, a long description, a number that is not one', () => {
    const many = Array.from({ length: 21 }, () => ({ kind: 'move', target: 1, by: [1, 0, 0] }))
    expect(ok(many)).toEqual({ ok: false, reason: 'at most 20 edits are applied at once (21 were sent)' })
    expect(ok([])).toEqual({ ok: false, reason: 'no edits were sent' })
    expect(ok([{ kind: 'move', target: 1, by: [1001, 0, 0] }])).toEqual({ ok: false, reason: 'edit 1: a move is at most 1000 mm along each axis' })
    expect(ok([{ kind: 'resize', target: 1, axis: 0, size: 0.1, keep: 'min' }])).toEqual({ ok: false, reason: 'edit 1: a size is from 0.2 to 1000 mm' })
    expect(ok([{ kind: 'move', target: 9, by: [1, 0, 0] }])).toEqual({ ok: false, reason: 'edit 1: part 9 is not in this model' })
    expect(ok([{ kind: 'move', target: 'c1', by: [1, 0, 0] }, { kind: 'copy', of: 1, handle: 'c1' }])).toEqual({ ok: false, reason: 'edit 1: c1 is not made by an earlier edit' })
    expect(ok([{ kind: 'describe', handle: 'd1', at: [0, 0, 0], normal: [0, 0, 1], words: 'x'.repeat(501) }])).toEqual({ ok: false, reason: 'edit 1: a description is 1 to 500 characters' })
    expect(ok([{ kind: 'rotate', target: 1, axis: 1, degrees: Infinity }])).toEqual({ ok: false, reason: 'edit 1: a rotation is from -360 to 360 degrees' })
    expect(ok([{ kind: 'rotate', target: 1, axis: 1, degrees: '3' }])).toEqual({ ok: false, reason: 'edit 1: a rotation is from -360 to 360 degrees' })
    expect(ok([{ kind: 'copy', of: 1, handle: 'c1' }, { kind: 'copy', of: 2, handle: 'c1' }])).toEqual({ ok: false, reason: 'edit 2: c1 is made twice' })
    expect(ok([{ kind: 'paint', target: 1 }])).toEqual({ ok: false, reason: 'edit 1: unknown kind of edit' })
  })
})
