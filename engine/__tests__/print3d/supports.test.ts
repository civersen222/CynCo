import { describe, expect, it } from 'vitest'
import { supportsText, supportsUnder } from '../../print3d/supports.js'
import { box } from './fixtures.js'

const mesh = (...boxes: number[][]) => { const tris = new Float32Array(boxes.flat()); return { tris, count: tris.length / 9 } }
/** A number for each box's triangles, as the traced mesh carries them. */
const tagsOf = (...boxes: [number[], number][]) => new Uint16Array(boxes.flatMap(([b, tag]) => new Array(b.length / 9).fill(tag)))

describe('supportsUnder', () => {
  it('a roof over a floor: every support would stand on the floor, in a tunnel closed in on two sides', () => {
    const floor = box(0, 0, 0, 40, 40, 3), left = box(0, 0, 0, 3, 40, 23), right = box(37, 0, 0, 40, 40, 23), roof = box(3, 0, 20, 37, 40, 23)
    const r = supportsUnder(mesh(floor, left, right, roof), 0, tagsOf([floor, 1], [left, 2], [right, 3], [roof, 4]))
    expect(r.overhang).toBeCloseTo(34 * 40, 3)
    expect(r.onModel).toBeCloseTo(34 * 40, 3)
    expect(r.places).toHaveLength(1)
    const p = r.places[0]
    expect(p.over[0]).toBeCloseTo(20, 3)
    expect(p.under[1]).toBeCloseTo(3, 3)
    expect(p.closed).toBe(2)
    expect(p.overParts).toEqual([4])
    expect(p.underParts).toEqual([1])
  })

  it('an arm over the plate needs supports, but none of them stands on the model', () => {
    const r = supportsUnder(mesh(box(0, 0, 0, 10, 10, 20), box(10, 0, 15, 30, 10, 20)), 0)
    expect(r.overhang).toBeCloseTo(200, 3)
    expect(r.onModel).toBe(0)
    expect(r.places).toEqual([])
  })

  it('an arm over a lower step stands its supports on the step, open on three sides', () => {
    const r = supportsUnder(mesh(box(0, 0, 0, 40, 10, 4), box(0, 0, 0, 10, 10, 20), box(10, 0, 15, 30, 10, 20)), 0)
    expect(r.onModel).toBeCloseTo(200, 3)
    expect(r.places[0].under[0]).toBeCloseTo(4, 3)
    expect(r.places[0].closed).toBe(1)
  })

  it('two things overhanging side by side are two places: by their parts when traced, by their height when not', () => {
    // A low shelf and a high one meet over the same floor, their cells touching.
    const floor = box(0, 0, 0, 60, 20, 3), wall = box(0, 0, 0, 5, 20, 40), low = box(5, 0, 10, 30, 20, 13), high = box(30, 0, 30, 60, 20, 33)
    const traced = supportsUnder(mesh(floor, wall, low, high), 0, tagsOf([floor, 1], [wall, 2], [low, 3], [high, 4]))
    expect(traced.places.map(p => p.overParts[0]).sort()).toEqual([3, 4])
    expect(supportsUnder(mesh(floor, wall, low, high), 0).places).toHaveLength(2)
  })

    it('a speck of overhang is counted but not named as a place', () => {
    const r = supportsUnder(mesh(box(0, 0, 0, 20, 20, 3), box(0, 0, 0, 5, 20, 10), box(5, 0, 8, 10, 4, 10)), 0)
    expect(r.onModel).toBeCloseTo(20, 3)
    expect(r.places).toEqual([])
  })
})

describe('supportsText', () => {
  it('names each place, what it stands on, how closed in it is and the lines, then says to split the piece', () => {
    const floor = box(0, 0, 0, 40, 40, 3), left = box(0, 0, 0, 3, 40, 23), right = box(37, 0, 0, 40, 40, 23), roof = box(3, 0, 20, 37, 40, 23)
    const r = supportsUnder(mesh(floor, left, right, roof), 0, tagsOf([floor, 1], [left, 2], [right, 3], [roof, 4]))
    const text = supportsText(r, p => (p === 4 ? 'line 12 in board()' : p === 1 ? 'line 30 in tray()' : null)).join('\n')
    expect(text).toContain('Supports on the model: 13.6 of the 13.6 cm² of overhang is over the model itself')
    expect(text).toContain('faces at z 20..20 over the model at z 3..3, 13.6 cm², closed in on 2 of 4 sides — line 12 in board() over line 30 in tray()')
    expect(text).toContain('split the piece so no part overhangs another')
    expect(text).toContain('or, for a small lip, reshape it so nothing overhangs: run it down to what is under it, or put a 45° wedge under it')
  })

  it('a part over its own faces is said once', () => {
    const r = supportsUnder(mesh(box(0, 0, 0, 40, 10, 4), box(0, 0, 0, 10, 10, 20), box(10, 0, 15, 30, 10, 20)), 0, new Uint16Array(36).fill(5))
    expect(supportsText(r, () => 'line 3 in step()').join('\n')).toContain('closed in on 1 of 4 sides — line 3 in step(), over its own faces')
  })

    it('says nothing when under a square centimetre stands on the model', () => {
    expect(supportsText({ overhang: 500, onModel: 99, places: [] })).toEqual([])
  })
})
