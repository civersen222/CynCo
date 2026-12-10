/**
 * engine/print3d/editRecord.ts: the record of the owner's Applies beside a built model (`edits.json`), read as a
 * file the chat model could have written, and which Apply a build checks (2026-12-10).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { editsPath, openApply, readEdits, writeEdits, type ApplyRecord, type EditsFile } from '../../print3d/editRecord.js'

const STL = 'models/thing/thing.stl'
let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'edit-record-')); mkdirSync(join(dir, 'models', 'thing'), { recursive: true }) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const apply = (o: Partial<ApplyRecord> = {}): ApplyRecord => ({
  id: 'e7c1a2b3', at: '2026-12-10T14:02:00.000Z', chat: '20261210T034301-skee.jsonl', turn: { boot: 'a1b2c3d4', serial: 4 }, checkedIn: null,
  source: 'models/thing.scad', sha256: 'f'.repeat(64), commit: 'a'.repeat(40), undoNote: null,
  edits: [{ kind: 'move', target: 1, by: [5, 0, 0] }], targets: [{ target: 1, box: { min: [5, 0, 0], max: [15, 10, 10] }, hole: false }],
  before: [{ id: 1, key: 'cube(10);||cube(10);', nth: 0, what: 'cube', triangles: 12, cutter: false, box: { min: [0, 0, 0], max: [10, 10, 10] } }],
  printBefore: { watertight: true, insideOut: false, shells: 1, overhangArea: 0, contactArea: 100, fitsPlate: true },
  whole: false, printFiles: [], outcome: null, undone: false, ...o,
})
const file = (...applies: ApplyRecord[]): EditsFile => ({ schema: 1, applies })
const put = (body: unknown) => writeFileSync(join(dir, editsPath(STL)), typeof body === 'string' ? body : JSON.stringify(body))

describe('editsPath', () => {
  it('lies beside parts.json', () => expect(editsPath(STL)).toBe('models/thing/edits.json'))
})

describe('readEdits', () => {
  it('a model with no record has no Applies', () => {
    expect(readEdits(dir, STL)).toEqual({ ok: true, file: { schema: 1, applies: [] } })
  })

  it('reads back what was written', () => {
    expect(writeEdits(dir, STL, file(apply()))).toEqual({ ok: true })
    expect(readEdits(dir, STL)).toEqual({ ok: true, file: file(apply()) })
  })

  it('drops an Apply whose fields fail their checks: a commit that is not 40 hex, a box with a word in it, an edit of no known kind', () => {
    put(file(apply({ id: '11111111', commit: 'a'.repeat(39) }), apply({ id: '22222222', targets: [{ target: 1, box: { min: ['x', 0, 0], max: [1, 1, 1] } as never, hole: false }] }),
      apply({ id: '33333333', edits: [{ kind: 'paint' } as never] }), apply({ id: '44444444' })))
    const r = readEdits(dir, STL)
    expect(r.ok && r.file.applies.map(a => a.id)).toEqual(['44444444'])
  })

  it('refuses another schema, something that is not JSON, and a file over 8 MiB', () => {
    put({ schema: 2, applies: [] })
    expect(readEdits(dir, STL).ok).toBe(false)
    put('{ not json')
    expect(readEdits(dir, STL).ok).toBe(false)
    put('x'.repeat(9 * 1024 * 1024))
    expect(readEdits(dir, STL).ok).toBe(false)
  })
})

describe('writeEdits', () => {
  it('keeps the newest 20', () => {
    const many = Array.from({ length: 25 }, (_, i) => apply({ id: (0x10000000 + i).toString(16) }))
    writeEdits(dir, STL, file(...many))
    const kept = JSON.parse(readFileSync(join(dir, editsPath(STL)), 'utf8')) as EditsFile
    expect(kept.applies.length).toBe(20)
    expect(kept.applies[0].id).toBe('10000000')
  })
})

describe('writeEdits: never past what readEdits reads', () => {
  it('keeps the newest Applies of a big model and drops the oldest until the file reads back', () => {
    const big = (id: string) => apply({ id, before: Array.from({ length: 4000 }, (_, i) => ({ id: i + 1, key: 'x'.repeat(150), nth: 0, what: 'cube', triangles: 12, cutter: false, box: { min: [0, 0, 0], max: [1, 1, 1] } })) })
    const many = Array.from({ length: 20 }, (_, i) => big((0x20000000 + i).toString(16)))
    expect(writeEdits(dir, STL, file(...many))).toEqual({ ok: true })
    const r = readEdits(dir, STL)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.file.applies[0].id).toBe('20000000')
    expect(r.file.applies.length).toBeGreaterThan(1)
    expect(readFileSync(join(dir, editsPath(STL))).length).toBeLessThan(8 * 1024 * 1024)
  })
})

describe('openApply: the Apply a build checks', () => {
  const at = (serial: number, boot = 'a1b2c3d4') => ({ boot, serial })
  it('in the turn that applied it', () => expect(openApply(file(apply()), at(4))?.id).toBe('e7c1a2b3'))
  it('in the owner\'s next turn, when its own turn built nothing', () => expect(openApply(file(apply()), at(5))?.id).toBe('e7c1a2b3'))
  it('not in the next turn when its own turn checked it', () => expect(openApply(file(apply({ checkedIn: 4 })), at(5))).toBeNull())
  it('in the owner\'s next turn again, for a second build after the first one of that turn checked it (a fix after a miss)', () => expect(openApply(file(apply({ checkedIn: 5 })), at(5))?.id).toBe('e7c1a2b3'))
  it('never two turns later', () => expect(openApply(file(apply()), at(6))).toBeNull())
  it('not after a restart (another boot)', () => expect(openApply(file(apply()), at(4, 'ffffffff'))).toBeNull())
  it('not once undone, and not when its turn never started', () => {
    expect(openApply(file(apply({ undone: true })), at(4))).toBeNull()
    expect(openApply(file(apply({ turn: null })), at(4))).toBeNull()
  })
})
