/**
 * engine/print3d/glb.ts and shape.ts: the triangles of a GLB the image box sent, and the same shape as something
 * to print. The GLBs are written here by the format's own rules (`glbOf`, fixtures.ts); a file from the real box
 * is the live check's business.
 */
import { describe, expect, it } from 'vitest'
import { readGlb } from '../../print3d/glb.js'
import { analyzeMesh, readStl, writeStl } from '../../print3d/mesh.js'
import { CRUMB_SHARE, printableShape } from '../../print3d/shape.js'
import { box, glbOf, inward } from './fixtures.js'

const PLATE = { name: 'P2S', x: 256, y: 256, z: 256 }
const boundsOf = (p: Float32Array) => {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < p.length; i++) { const a = i % 3; if (p[i] < min[a]) min[a] = p[i]; if (p[i] > max[a]) max[a] = p[i] }
  return [min.map(v => +v.toFixed(3) + 0), max.map(v => +v.toFixed(3) + 0)]
}

describe('readGlb', () => {
  it('reads the corners and the triangles of a GLB, corners shared', () => {
    const r = readGlb(glbOf(box(0, 0, 0, 1, 2, 3)), 1000)
    if (!r.ok) throw new Error(r.reason)
    expect([r.vertices, r.triangles]).toEqual([8, 12])
    expect(boundsOf(r.positions)).toEqual([[0, 0, 0], [1, 2, 3]])
    expect(Math.max(...r.indices)).toBe(7)
  })

  it('reads 16-bit indices, and a mesh with no index at all', () => {
    const short = readGlb(glbOf(box(0, 0, 0, 1, 1, 1), { indexType: 5123 }), 1000)
    expect(short.ok && [short.vertices, short.triangles]).toEqual([8, 12])
    const bare = readGlb(glbOf(box(0, 0, 0, 1, 1, 1), { indexType: null }), 1000)
    expect(bare.ok && [bare.vertices, bare.triangles]).toEqual([36, 12])
  })

  it('applies the node\'s transform: a translation, a scale, a quarter turn, a matrix', () => {
    const at = (node: Record<string, unknown>) => { const r = readGlb(glbOf(box(0, 0, 0, 1, 2, 3), { node }), 1000); if (!r.ok) throw new Error(r.reason); return boundsOf(r.positions) }
    expect(at({ translation: [10, 20, 30] })).toEqual([[10, 20, 30], [11, 22, 33]])
    expect(at({ scale: [2, 2, 2] })).toEqual([[0, 0, 0], [2, 4, 6]])
    // A quarter turn about Z (x → y, y → -x): the quaternion (0, 0, sin 45°, cos 45°).
    expect(at({ rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] })).toEqual([[-2, 0, 0], [0, 1, 3]])
    // Column-major: scale 10, then moved by (1, 2, 3).
    expect(at({ matrix: [10, 0, 0, 0, 0, 10, 0, 0, 0, 0, 10, 0, 1, 2, 3, 1] })).toEqual([[1, 2, 3], [11, 22, 33]])
  })

  it('says why a file is not read: not a GLB, another version, cut short, compressed, sparse, a strip, a bad index, too many triangles', () => {
    expect(readGlb(new TextEncoder().encode('solid not a glb at all, just text'), 10)).toEqual({ ok: false, reason: 'the file is not a GLB (it does not start with glTF)' })
    const v1 = glbOf(box(0, 0, 0, 1, 1, 1)); new DataView(v1.buffer).setUint32(4, 1, true)
    expect(readGlb(v1, 10)).toEqual({ ok: false, reason: 'the GLB is glTF version 1; only version 2 is read' })
    const cut = glbOf(box(0, 0, 0, 1, 1, 1))
    expect(readGlb(cut.subarray(0, cut.length - 40), 100)).toEqual({ ok: false, reason: 'the GLB ends inside one of its chunks' })
    expect(readGlb(glbOf(box(0, 0, 0, 1, 1, 1), { json: { extensionsRequired: ['KHR_draco_mesh_compression'] } }), 100)).toEqual({ ok: false, reason: 'the GLB\'s mesh is compressed (KHR_draco_mesh_compression), which this reader does not unpack' })
    const g = (json: Record<string, unknown>) => readGlb(glbOf(box(0, 0, 0, 1, 1, 1), { json }), 100)
    expect(g({ accessors: [{ bufferView: 0, componentType: 5126, count: 8, type: 'VEC3', sparse: {} }, { bufferView: 1, componentType: 5125, count: 36, type: 'SCALAR' }] })).toEqual({ ok: false, reason: 'the GLB uses a sparse accessor, which this reader does not read' })
    expect(g({ meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 5 }] }] })).toEqual({ ok: false, reason: 'the GLB\'s mesh is a triangle strip or fan, which this reader does not read' })
    expect(g({ accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: 'VEC3' }, { bufferView: 1, componentType: 5125, count: 36, type: 'SCALAR' }] })).toEqual({ ok: false, reason: 'the GLB\'s mesh names a corner that is not there' })
    expect(g({ accessors: [{ bufferView: 0, componentType: 5126, count: 800, type: 'VEC3' }, { bufferView: 1, componentType: 5125, count: 36, type: 'SCALAR' }] })).toEqual({ ok: false, reason: 'a mesh\'s data runs past the end of the GLB' })
    expect(readGlb(glbOf(box(0, 0, 0, 1, 1, 1)), 11)).toEqual({ ok: false, reason: 'the shape has more than 11 triangles' })
    expect(g({ meshes: [] })).toEqual({ ok: false, reason: 'the GLB holds no triangles' })
  })
})

describe('printableShape', () => {
  const shapeOf = (tris: number[], o: { height: number; up?: 'y' | 'z' }, glb: Parameters<typeof glbOf>[1] = {}) => {
    const r = readGlb(glbOf(tris, glb), 100_000)
    if (!r.ok) throw new Error(r.reason)
    return printableShape(r.positions, r.indices, o)
  }

  it('stands the shape up the way the printer sees it (glTF\'s +Y is up, its front +Z is the plate\'s -Y), the asked height tall, centred, on the plate', () => {
    // 1 wide, 2 tall (Y), 3 deep (Z) as glTF holds it.
    const s = shapeOf(box(0, 0, 0, 1, 2, 3), { height: 60 })
    if (!s.ok) throw new Error(s.reason)
    expect(s.size.map(v => +v.toFixed(3))).toEqual([30, 90, 60])
    expect(boundsOf(s.tris)).toEqual([[-15, -45, 0], [15, 45, 60]])
    expect([s.count, s.pieces, s.crumbs, s.turnedOutward]).toEqual([12, 1, { pieces: 0, triangles: 0 }, false])
    // The front face of the glTF box (z = 3) is the plate's front (y = -45): a corner at glTF (0, 0, 3) lands at (-15, -45, 0).
    const m = analyzeMesh({ tris: s.tris, count: s.count }, PLATE)
    expect([m.watertight, m.shells, Math.round(m.volume)]).toEqual([true, 1, 30 * 90 * 60])
  })

  it('a mesh that is already Z up is only scaled and set down', () => {
    const s = shapeOf(box(0, 0, 0, 1, 2, 3), { height: 30, up: 'z' })
    expect(s.ok && boundsOf(s.tris)).toEqual([[-5, -10, 0], [5, 10, 30]])
  })

  it('leaves out the loose crumbs a shape model strews about, and says how many', () => {
    // A column of sixty boxes sharing their corners is one piece of 720 triangles; a lone box of 12 is under 2 % of it.
    const column: number[] = []
    for (let i = 0; i < 60; i++) column.push(...box(0, i, 0, 1, i + 1, 1))
    const crumb = box(5, 5, 5, 5.1, 5.1, 5.1)
    expect(12 / 720).toBeLessThan(CRUMB_SHARE)
    const s = shapeOf([...column, ...crumb], { height: 120 })
    if (!s.ok) throw new Error(s.reason)
    expect([s.count, s.pieces, s.crumbs]).toEqual([720, 1, { pieces: 1, triangles: 12 }])
    // The crumb is gone from the bounds too: 1 wide, 60 tall, 1 deep, at 2 mm a unit.
    expect(boundsOf(s.tris)).toEqual([[-1, -1, 0], [1, 1, 120]])
    // A second piece that is not a crumb stays, and is counted for the owner to judge.
    const two = shapeOf([...box(0, 0, 0, 1, 1, 1), ...box(3, 0, 0, 4, 1, 1)], { height: 10 })
    expect(two.ok && [two.pieces, two.crumbs.pieces, two.count]).toEqual([2, 0, 24])
  })

  it('a writer that repeats every corner per triangle still gives one piece', () => {
    const s = shapeOf(box(0, 0, 0, 1, 1, 1), { height: 10 }, { indexType: null })
    expect(s.ok && [s.pieces, s.count]).toEqual([1, 12])
  })

  it('turns an inside-out shape outward', () => {
    const s = shapeOf(inward(box(0, 0, 0, 1, 1, 1)), { height: 10 })
    if (!s.ok) throw new Error(s.reason)
    expect(s.turnedOutward).toBe(true)
    expect(analyzeMesh({ tris: s.tris, count: s.count }, PLATE).volume).toBeCloseTo(1000, 3)
  })

  it('refuses a height the printer cannot make, and a shape with none', () => {
    expect(shapeOf(box(0, 0, 0, 1, 1, 1), { height: 5 })).toEqual({ ok: false, reason: 'height must be from 10 to 256 mm' })
    expect(shapeOf(box(0, 0, 0, 1, 1, 1), { height: 300 })).toEqual({ ok: false, reason: 'height must be from 10 to 256 mm' })
    expect(shapeOf([0, 0, 0, 1, 0, 0, 0, 0, 1], { height: 20 })).toEqual({ ok: false, reason: 'the shape is flat: it has no height to scale' })
  })
})

describe('writeStl', () => {
  it('writes triangles any STL reader takes back, with the title in the header and an attribute when given', () => {
    const tris = new Float32Array(box(0, 0, 0, 10, 20, 30))
    const bytes = writeStl(tris, 'CynCo shape from knowledge/robot.png')
    expect(bytes.length).toBe(84 + 12 * 50)
    expect(new TextDecoder().decode(bytes.subarray(0, 36))).toBe('CynCo shape from knowledge/robot.png')
    const back = readStl(bytes)
    expect(back.ok && [...back.mesh.tris]).toEqual([...tris])
    const marked = writeStl(tris, 't', new Uint16Array(12).fill(7))
    expect(new DataView(marked.buffer).getUint16(84 + 48, true)).toBe(7)
    // The normal of the first triangle (the bottom of the box) points down.
    expect(new DataView(bytes.buffer).getFloat32(84 + 8, true)).toBe(-1)
  })
})
