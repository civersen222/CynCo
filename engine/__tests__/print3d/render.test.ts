/**
 * engine/print3d/render.ts: the four-view sheet is a real PNG of the asked
 * size, the part is drawn in each tile, a face seen from behind is red, and
 * text in any characters never throws.
 */
import { describe, expect, it } from 'bun:test'
import { PNG } from 'pngjs'
import { readStl } from '../../print3d/mesh.js'
import { clipMesh, drawText, renderCutSheet, renderSheet } from '../../print3d/render.js'
import { binaryStl, box, inward, tube } from './fixtures.js'

function mesh(tris: number[]) {
  const r = readStl(binaryStl(tris))
  if (!r.ok) throw new Error(r.reason)
  return r.mesh
}

/** How many pixels of a tile are the part's blue (any shade) or its back-face red. */
function count(png: PNG, tileX: number, tileY: number, tile: number, want: 'blue' | 'red'): number {
  let n = 0
  for (let y = tileY * tile; y < (tileY + 1) * tile; y++) {
    for (let x = tileX * tile; x < (tileX + 1) * tile; x++) {
      const o = (y * png.width + x) * 4
      const r = png.data[o], g = png.data[o + 1], b = png.data[o + 2]
      if (want === 'blue' && b > r + 40 && b > g) n++
      if (want === 'red' && r > 150 && g < 110 && b < 110) n++
    }
  }
  return n
}

describe('renderSheet', () => {
  it('is a PNG of two by two tiles, with the part drawn in each of ISO, FRONT, RIGHT and TOP', () => {
    const bytes = renderSheet(mesh(box(0, 0, 0, 40, 20, 10)), { tilePx: 200, title: 'test part' })
    expect(Array.from(bytes.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const png = PNG.sync.read(Buffer.from(bytes))
    expect([png.width, png.height]).toEqual([400, 400])
    for (const [tx, ty] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      expect(count(png, tx, ty, 200, 'blue'), `tile ${tx},${ty}`).toBeGreaterThan(500)
      expect(count(png, tx, ty, 200, 'red'), `tile ${tx},${ty}`).toBe(0)
    }
  })

  it('draws faces seen from behind red, so a part turned inside out shows', () => {
    const png = PNG.sync.read(Buffer.from(renderSheet(mesh(inward(box(0, 0, 0, 20, 20, 20))), { tilePx: 160 })))
    expect(count(png, 0, 0, 160, 'red')).toBeGreaterThan(500)
  })

  it('clamps the tile size and writes text with characters the font lacks skipped', () => {
    const png = PNG.sync.read(Buffer.from(renderSheet(mesh(box(0, 0, 0, 5, 5, 5)), { tilePx: 10, title: 'Ünïcode — π ✓' })))
    expect(png.width).toBe(320)
    const buf = Buffer.alloc(20 * 20 * 4)
    expect(() => drawText(buf, 20, 20, -5, -5, 'AB/9.-?', 3)).not.toThrow()
  })
})

describe('clipMesh and renderCutSheet (F274)', () => {
  it('clipMesh keeps the part of a mesh on one side of a plane, cutting the triangles that cross it', () => {
    const m = mesh(box(0, 0, 0, 40, 20, 10))
    const low = clipMesh(m, 0, 10, -1)
    const high = clipMesh(m, 0, 10, 1)
    const xs = (c: { tris: Float32Array }) => { let lo = Infinity, hi = -Infinity; for (let i = 0; i < c.tris.length; i += 3) { lo = Math.min(lo, c.tris[i]); hi = Math.max(hi, c.tris[i]) } return [lo, hi] }
    expect(xs(low)).toEqual([0, 10])
    expect(xs(high)).toEqual([10, 40])
    // Nothing is thrown away or made up: the two parts have the area of the whole, less nothing (no cap is added).
    const area = (c: { tris: Float32Array; count: number }) => {
      let a = 0
      for (let i = 0; i < c.count; i++) {
        const o = i * 9, t = c.tris
        const ux = t[o + 3] - t[o], uy = t[o + 4] - t[o + 1], uz = t[o + 5] - t[o + 2], vx = t[o + 6] - t[o], vy = t[o + 7] - t[o + 1], vz = t[o + 8] - t[o + 2]
        a += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2
      }
      return a
    }
    expect(area(low) + area(high)).toBeCloseTo(area(m), 3)
    // A plane past the mesh keeps all of it or none of it.
    expect(clipMesh(m, 2, 50, -1).count).toBe(12)
    expect(clipMesh(m, 2, 50, 1).count).toBe(0)
  })

  it('the cut sheet is the four views with the near part away: a hollow shows its inside, and cut material is red', () => {
    // A cup: a tube on a plate. From outside it is a plain cylinder; cut open, its wall and floor are red bands.
    const cup = mesh([...tube(50, 50, 30, 26, 4, 60), ...tube(50, 50, 30, 0, 0, 4)])
    const plain = PNG.sync.read(Buffer.from(renderSheet(cup, { tilePx: 200 })))
    const cut = PNG.sync.read(Buffer.from(renderCutSheet(cup, [50, 50, 30], { tilePx: 200, title: 'cup' })))
    expect([cut.width, cut.height]).toEqual([400, 400])
    for (const [tx, ty] of [[1, 0], [0, 1]]) { // FRONT and RIGHT
      expect(count(plain, tx, ty, 200, 'red'), `plain ${tx},${ty}`).toBe(0)
      const red = count(cut, tx, ty, 200, 'red'), blue = count(cut, tx, ty, 200, 'blue')
      expect(red, `cut ${tx},${ty} red`).toBeGreaterThan(200)
      // The inside of the far wall shows, blue, between the two red walls: most of the tile's part is hollow.
      expect(blue, `cut ${tx},${ty} blue`).toBeGreaterThan(red)
    }
    // From above with the top half away: a red ring (the wall) round the blue floor.
    expect(count(cut, 1, 1, 200, 'red')).toBeGreaterThan(200)
    expect(count(cut, 1, 1, 200, 'blue')).toBeGreaterThan(count(cut, 1, 1, 200, 'red'))
    // A solid cut open is red right across.
    const solid = PNG.sync.read(Buffer.from(renderCutSheet(mesh(box(0, 0, 0, 40, 40, 40)), [20, 20, 20], { tilePx: 200 })))
    expect(count(solid, 1, 0, 200, 'red')).toBeGreaterThan(count(solid, 1, 0, 200, 'blue') * 5)
  })
})
