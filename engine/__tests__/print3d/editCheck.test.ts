/**
 * engine/print3d/editCheck.ts: after CynCo wrote the owner's 3D-view edits into the design and MakeModel built
 * it, which part became which, whether each edit landed where the owner put it, what came along, what went, and
 * which print checks got worse (2026-12-10).
 */
import { describe, expect, it } from 'vitest'
import { followParts, judge, outcomeLines, printDelta, snapParts, type PartSnap, type PrintNumbers } from '../../print3d/editCheck.js'
import type { Box3, Edit, Target } from '../../print3d/edits.js'
import type { PartsInfo } from '../../print3d/parts.js'

const snap = (id: number, key: string, nth: number, min: number[], max: number[], o: Partial<PartSnap> = {}): PartSnap =>
  ({ id, key, nth, what: 'cube', triangles: 12, cutter: false, box: { min: min as Box3['min'], max: max as Box3['max'] }, ...o })
const shifted = (s: PartSnap, by: number[], id = s.id): PartSnap => ({ ...s, id, box: { min: s.box.min.map((v, i) => v + by[i]) as Box3['min'], max: s.box.max.map((v, i) => v + by[i]) as Box3['max'] } })
const PRINT: PrintNumbers = { watertight: true, insideOut: false, shells: 1, overhangArea: 0, contactArea: 500, fitsPlate: true }
const names = { target: (t: Target) => (typeof t === 'number' ? `part ${t}` : t), after: (id: number) => `part ${id} now`, before: (id: number) => `part ${id}` }

describe('snapParts', () => {
  it('keys a part by its own statement, its module and the calls it is made inside, and counts its place among the same', () => {
    const info: PartsInfo = {
      schema: 1, source: 'models/a.scad', sourceSha256: 'x', untraced: 0, disabled: [],
      statements: [
        { line: 3, ord: 0, text: 'for (i = [0:4]) translate([i * 10, 0, 0]) cube(5);', module: null, parts: 5 },
        { line: 9, ord: 0, text: 'cube(2);', module: 'm', parts: 1 },
      ],
      parts: [1, 2, 3].map(id => ({ id, what: 'cube', cutter: false, own: 0, targets: [0], within: [0], triangles: 12, min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] })),
    }
    const s = snapParts(info)
    expect(s.map(p => p.nth)).toEqual([0, 1, 2])
    expect(new Set(s.map(p => p.key)).size).toBe(1)
    expect(s[0].key).toContain('cube(5);')
  })
})

describe('followParts', () => {
  const loop = [0, 1, 2, 3, 4].map(i => snap(i + 1, 'loop', i, [i * 10, 0, 0], [i * 10 + 5, 5, 5]))

  it('a for loop of five, its third moved: each followed by its place, none taken for another', () => {
    const after = loop.map((p, i) => (i === 2 ? shifted(p, [0, 30, 0]) : p))
    expect([...followParts(loop, after).entries()]).toEqual([[1, 1], [2, 2], [3, 3], [4, 4], [5, 5]])
  })

  it('one of a loop untied into a statement of its own: the loop has one fewer, and each part is still followed to itself', () => {
    const pegs = [0, 1, 2].map(i => snap(i + 1, 'pegs', i, [i * 20, 0, 0], [i * 20 + 4, 4, 4]))
    // After: the loop makes pegs 1 and 3; the middle one has its own statement and moved 5 mm along Y.
    const after = [snap(11, 'pegs', 0, [0, 0, 0], [4, 4, 4]), snap(12, 'pegs', 1, [40, 0, 0], [44, 4, 4]), snap(13, 'peg-two', 0, [20, 5, 0], [24, 9, 4])]
    expect([...followParts(pegs, after).entries()]).toEqual([[1, 11], [2, 13], [3, 12]])
    const target = new Map([[2, { box: { min: [20, 5, 0] as [number, number, number], max: [24, 9, 4] as [number, number, number] }, hole: false }]])
    const o = judge({ before: pegs, after, edits: [{ kind: 'move', target: 2, by: [0, 5, 0] }], targets: target, printBefore: PRINT, printAfter: PRINT, whole: false, printFiles: [] })
    expect(o.verdicts[0].state).toBe('landed')
    expect(o.cameAlong).toEqual([])
  })

  it('a copy put first in a loop\'s list: the loop has one more, and the old ones keep their own', () => {
    const pegs = [0, 1].map(i => snap(i + 1, 'pegs', i, [i * 20, 0, 0], [i * 20 + 4, 4, 4]))
    const after = [snap(21, 'pegs', 0, [-20, 0, 0], [-16, 4, 4]), snap(22, 'pegs', 1, [0, 0, 0], [4, 4, 4]), snap(23, 'pegs', 2, [20, 0, 0], [24, 4, 4])]
    expect([...followParts(pegs, after).entries()]).toEqual([[1, 22], [2, 23]])
  })

  it('lines inserted above change no key: the same parts, numbered anew, are followed', () => {
    const after = loop.map(p => ({ ...p, id: p.id + 10 }))
    expect([...followParts(loop, after).values()]).toEqual([11, 12, 13, 14, 15])
  })

  it('a statement whose text changed is followed by its kind, its triangles and the nearest place; one 80 mm away is not', () => {
    const before = [snap(1, 'translate([x, 0, 0]) cube(5);', 0, [0, 0, 0], [5, 5, 5])]
    expect(followParts(before, [snap(7, 'translate([x + 2, 0, 0]) cube(5);', 0, [2, 0, 0], [7, 5, 5])]).get(1)).toBe(7)
    expect(followParts(before, [snap(7, 'other', 0, [80, 0, 0], [85, 5, 5])]).get(1)).toBeNull()
  })
})

describe('judge', () => {
  const board = snap(27, 'board', 0, [488.81, 20, 30.75], [520.9, 124, 159.16])
  const rail = snap(5, 'rail', 0, [480, 0, 0], [500, 3, 10])
  const move: Edit[] = [{ kind: 'move', target: 27, by: [5, 0, 0] }]
  const target = new Map<Target, { box: Box3; hole: boolean }>([[27, { box: shifted(board, [5, 0, 0]).box, hole: false }]])
  const base = { edits: move, targets: target, printBefore: PRINT, printAfter: PRINT, whole: false, printFiles: [] as string[] }

  it('landed, with its largest error', () => {
    const o = judge({ ...base, before: [board, rail], after: [shifted(board, [5.3, 0, 0]), rail] })
    expect(o.verdicts).toEqual([{ target: 27, state: 'landed', error: 0.3, detail: '' }])
    expect(o.cameAlong).toEqual([])
  })

  it('missed, with how far it moved of how far it was asked', () => {
    const o = judge({ ...base, before: [board, rail], after: [board, rail] })
    expect(o.verdicts[0].state).toBe('missed')
    expect(o.verdicts[0].detail).toContain('moved 0.0 of 5.0 mm along X')
  })

  it('a part tied to the moved one that moved too came along; one with no match and no edit is gone', () => {
    const twin = snap(9, 'board', 1, [600, 20, 30], [632, 124, 159])
    const o = judge({ ...base, before: [board, rail, twin], after: [shifted(board, [5, 0, 0]), shifted(twin, [5, 0, 0])] })
    expect(o.cameAlong).toEqual([9])
    expect(o.gone).toEqual([5])
  })

  it('a copy and a shape land when a new part has their box; a hole when its faces lie inside its box; a description within 10 mm', () => {
    const targets = new Map<Target, { box: Box3; hole: boolean }>([
      ['c1', { box: { min: [10, 0, 0], max: [15, 5, 5] }, hole: false }],
      ['s1', { box: { min: [0, 20, 0], max: [8, 28, 12] }, hole: true }],
      ['d1', { box: { min: [50, 50, 10], max: [50, 50, 10] }, hole: false }],
    ])
    const edits: Edit[] = [
      { kind: 'copy', of: 1, handle: 'c1' }, { kind: 'move', target: 'c1', by: [10, 0, 0] },
      { kind: 'add', handle: 's1', shape: 'cylinder', size: [8, 8, 12], at: [0, 20, 0], hole: true },
      { kind: 'describe', handle: 'd1', at: [50, 50, 10], normal: [0, 0, 1], words: 'a ledge' },
    ]
    const one = snap(1, 'cube', 0, [0, 0, 0], [5, 5, 5])
    const after = [one, snap(2, 'copy', 0, [10, 0, 0], [15, 5, 5]), snap(3, 'hole', 0, [0.5, 20.5, 0], [7.5, 27.5, 6], { cutter: true, what: 'cylinder' }), snap(4, 'ledge', 0, [45, 52, 8], [55, 58, 10])]
    const o = judge({ ...base, edits, targets, before: [one], after })
    expect(o.verdicts.map(v => [v.target, v.state])).toEqual([['c1', 'landed'], ['s1', 'landed'], ['d1', 'landed']])
  })

  it('a part moved 80 mm by a number written into its statement is found where it was asked to go', () => {
    const was = snap(1, 'translate([0, 0, 0]) cube(5);', 0, [0, 0, 0], [5, 5, 5])
    const now = snap(9, 'translate([80, 0, 0]) cube(5);', 0, [80, 0, 0], [85, 5, 5])
    const targets = new Map<Target, { box: Box3; hole: boolean }>([[1, { box: { min: [80, 0, 0], max: [85, 5, 5] }, hole: false }]])
    const o = judge({ ...base, edits: [{ kind: 'move', target: 1, by: [80, 0, 0] }], targets, before: [was], after: [now] })
    expect(o.verdicts[0]).toMatchObject({ target: 1, state: 'landed' })
    expect(o.gone).toEqual([])
  })

  it('an exact target is judged by the part\'s whole box, not by the faces a union left of it', () => {
    const was = snap(1, 'slab', 0, [5, 0, 0], [10, 10, 2], { solid: { min: [0, 0, 0], max: [10, 10, 2] } })
    // After the turn more of the slab is buried: its faces moved, its whole box is where it was asked to go.
    const now = snap(9, 'slab', 0, [-2, 0, 3], [0, 10, 10], { solid: { min: [-2, 0, 0], max: [0, 10, 10] } })
    const targets = new Map<Target, { box: Box3; hole: boolean; exact?: boolean }>([[1, { box: { min: [-2, 0, 0], max: [0, 10, 10] }, hole: false, exact: true }]])
    const o = judge({ ...base, edits: [{ kind: 'rotate', target: 1, axis: 1, degrees: -90 }], targets, before: [was], after: [now] })
    expect(o.verdicts[0]).toMatchObject({ state: 'landed', error: 0 })
    // Not turned: the miss says the whole box it has and the whole box asked, the same kind of box.
    const missed = judge({ ...base, edits: [{ kind: 'rotate', target: 1, axis: 1, degrees: -90 }], targets, before: [was], after: [{ ...was, id: 9 }] })
    expect(missed.verdicts[0].detail).toContain('its box is X 0.0..10.0')
  })

  it('carries the print numbers and the print files through', () => {
    const o = judge({ ...base, before: [board], after: [shifted(board, [5, 0, 0])], printAfter: { ...PRINT, shells: 2 }, printFiles: ['models/print-head.scad'] })
    expect(o.print).toEqual(['2 separate pieces (was 1)'])
    expect(o.printFiles).toEqual(['models/print-head.scad'])
  })
})

describe('printDelta', () => {
  it('names what got worse by the numbers, and not a sentence that only changed its size', () => {
    expect(printDelta(PRINT, { ...PRINT, watertight: false }, false)).toEqual(['no longer closed'])
    expect(printDelta(PRINT, { ...PRINT, shells: 2 }, false)).toEqual(['2 separate pieces (was 1)'])
    expect(printDelta({ ...PRINT, overhangArea: 12925 }, { ...PRINT, overhangArea: 14300 }, false)).toEqual(['overhang 129.3 → 143.0 cm²'])
    expect(printDelta({ ...PRINT, overhangArea: 12925 }, { ...PRINT, overhangArea: 13000 }, false)).toEqual([])
    expect(printDelta(PRINT, { ...PRINT, fitsPlate: false }, true)).toEqual([])
    expect(printDelta(PRINT, { ...PRINT, fitsPlate: false }, false)).toEqual(['no longer fits the plate'])
    expect(printDelta(PRINT, { ...PRINT, contactArea: 0 }, false)).toEqual(['no longer touches the plate'])
    expect(printDelta(PRINT, { ...PRINT, insideOut: true }, false)).toEqual(['inside out'])
  })
})

describe('outcomeLines', () => {
  it('opens with the Apply, says what to do about a miss, lists the print files, and stays inside its budget', () => {
    const lines = outcomeLines('e7c1', {
      verdicts: [{ target: 27, state: 'missed', error: 5, detail: 'moved 0.0 of 5.0 mm along X' }, { target: 'c1', state: 'landed', error: 0.1, detail: '' }],
      cameAlong: [5], gone: [], print: ['2 separate pieces (was 1)'], printFiles: ['models/print-head.scad'],
    }, names)
    const text = lines.join('\n')
    expect(lines[0]).toBe('Edits from the 3D view (e7c1): 1 of 2 landed.')
    expect(text).toContain('part 27: MISSED, moved 0.0 of 5.0 mm along X')
    expect(text).toContain('fix it in the design and build again, unless the owner has said otherwise since')
    expect(text).toContain('these print files hold a piece you changed: models/print-head.scad. Build each, so its print checks run')
    expect(text.length).toBeLessThanOrEqual(900)
  })

  it('asks for no fix of a part it could not follow, only where it is now', () => {
    const text = outcomeLines('ab12', { verdicts: [{ target: 1, state: 'unfollowed', error: 0, detail: 'its statement could not be found in the build' }], cameAlong: [], gone: [], print: [], printFiles: [] }, names).join('\n')
    expect(text).not.toContain('fix it')
    expect(text).toContain('say where it is now')
  })

  it('says nothing about fixing when every edit landed, and cuts long lists to the budget', () => {
    const lines = outcomeLines('ab12', { verdicts: [{ target: 1, state: 'landed', error: 0, detail: '' }], cameAlong: Array.from({ length: 300 }, (_, i) => i + 1), gone: [], print: [], printFiles: [] }, names, 400)
    const text = lines.join('\n')
    expect(text).not.toContain('fix it')
    expect(text.length).toBeLessThanOrEqual(400)
    expect(text).toMatch(/… \d+ more/)
  })
})
