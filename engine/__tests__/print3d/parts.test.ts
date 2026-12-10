/**
 * engine/print3d/parts.ts: which statement of a design made which faces (F258).
 *
 * The tree (`strays.trace.csg`), the OFF (`strays.parts.off`) and the STL in `fixtures/` are what the real
 * OpenSCAD 2026.11.27 wrote for `fixtures/strays.scad`, a small model with the fault of the robot chat of
 * 2026-11-29: a helper module that puts a stray cube at one corner of everything built with it. So what is
 * pinned here is this reader against OpenSCAD's own output, not against a guess at it.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { disabledStatements, instrument, mirrorLines, partsInfo, partsLines, partsStl, pathSpans, readOff, sameSolid, scanStatements, solidOf, statementText, switchStatement, traceDump, MAX_PARTS } from '../../print3d/parts.js'
import { readStl } from '../../print3d/mesh.js'
import { box, fakeOff } from './fixtures.js'

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name))
const STRAYS = fixture('strays.scad').toString('utf8')
const TREE = fixture('strays.trace.csg').toString('utf8')
const OFF = fixture('strays.parts.off').toString('utf8')

describe('scanStatements', () => {
  const st = scanStatements(STRAYS)
  const at = (line: number, ord = 0) => st.find(s => s.line === line && s.ord === ord)!

  it('finds every instantiation with its line, its place on the line, its kind and the module it is written in', () => {
    expect(st.map(s => `${s.line}.${s.ord} ${s.name} ${s.kind} ${s.module ?? '-'}`)).toEqual([
      '5.0 translate 3 faceted_box', '5.1 cube 1 faceted_box',
      '6.0 translate 3 faceted_box', '6.1 rotate 3 faceted_box', '6.2 cube 1 faceted_box',
      '9.0 difference 3 body',
      '10.0 faceted_box 2 body',
      '11.0 translate 3 body', '11.1 rotate 3 body', '11.2 cylinder 1 body',
      '14.0 body 2 -',
      '15.0 translate 3 -', '15.1 faceted_box 2 -',
      '16.0 translate 3 -', '16.1 cube 1 -',
      '17.0 translate 3 -', '17.1 sphere 1 -',
    ])
  })

  it('a chain is one statement: every word of it points at its first', () => {
    expect([at(6, 0), at(6, 1), at(6, 2)].map(s => st[s.head].ord)).toEqual([0, 0, 0])
    // The children of a block start chains of their own.
    expect(st[at(10).head]).toBe(at(10))
    expect(st[at(11, 2).head]).toBe(at(11, 0))
  })

  it('knows what is switched off with *', () => {
    expect(st.filter(s => s.starAt !== null).map(s => [s.line, s.ord])).toEqual([[17, 0]])
    expect(disabledStatements(STRAYS)).toEqual([{ line: 17, ord: 0, text: 'translate([0, 0, 30]) sphere(2);', module: null }])
  })

  it('reads none of these as statements: an assignment, a function, a declaration, a comment, a string, an argument', () => {
    const src = [
      'w = max(3, len("cube(1);"));           // cube(2);',
      'function f(x) = let (y = x) y * 2;',
      'module m(a = cube_size(3)) cube(a);    /* sphere(1); */',
      'x = [for (i = [0:2]) f(i)];',
      'if (w > 2) m(); else { echo("no"); m(2); }',
      'include <lib.scad>',
      'use <cube.scad>',
    ].join('\n')
    expect(scanStatements(src).map(s => `${s.line} ${s.name} ${s.kind} ${s.module ?? '-'}`)).toEqual(['3 cube 1 m', '5 m 2 -', '5 m 2 -'])
  })

  it('a * before a loop or a modifier before a statement is that statement\'s', () => {
    const src = '*for (i = [0:3]) translate([i, 0, 0]) cube(1);\n#sphere(2);\ntranslate([1, 0, 0]) *cube(1);\n'
    const s = scanStatements(src)
    expect(s.map(x => [x.line, x.name, x.starAt !== null])).toEqual([[1, 'translate', true], [1, 'cube', false], [2, 'sphere', false], [3, 'translate', false], [3, 'cube', true]])
  })
})

describe('statementText', () => {
  it('is the chain to its ; on one line, or to its { for a block', () => {
    const st = scanStatements(STRAYS)
    expect(statementText(STRAYS, st.find(s => s.line === 6)!.at)).toBe('translate([-w / 2 - c, -d / 2 - c, 0]) rotate([0, 0, 45]) cube([2 * c, 2 * c, h]);')
    expect(statementText(STRAYS, st.find(s => s.line === 9)!.at)).toBe('difference() { … }')
    expect(statementText('cube([' + '1, '.repeat(80) + '1]);', 0).length).toBe(140)
  })
})

describe('instrument', () => {
  it('puts a marker that encodes the line, the place on it and the kind in front of every statement, and moves no line', () => {
    const out = instrument(STRAYS, scanStatements(STRAYS), () => null)
    const lines = out.split('\n')
    expect(lines.length).toBe(STRAYS.split('\n').length)
    expect(lines[5]).toBe('  color([0/255, 6/255, 0/255, 3/255]) translate([-w / 2 - c, -d / 2 - c, 0]) color([0/255, 6/255, 1/255, 3/255]) rotate([0, 0, 45]) color([0/255, 6/255, 2/255, 1/255]) cube([2 * c, 2 * c, h]);')
    expect(lines[13]).toBe('color([0/255, 14/255, 0/255, 2/255]) body();')
    // The * stays in front of what it switches off.
    expect(lines[16]).toBe('*color([0/255, 17/255, 0/255, 3/255]) translate([0, 0, 30]) color([0/255, 17/255, 1/255, 1/255]) sphere(2);')
  })

  it('a line past 65535 or a place past 255 gets no marker', () => {
    const src = '\n'.repeat(70000) + 'cube(1);'
    expect(instrument(src, scanStatements(src), () => null)).toBe(src)
  })

  it('hands each file the design names to be written out in full, and leaves what the caller leaves', () => {
    const src = 'include <lib/parts.scad>\nuse <MCAD/boxes.scad>\nimport("mesh/arm.stl");\nsurface(file = "h.png");\ns = "import(\\"x.stl\\")";\n'
    expect(pathSpans(src).map(p => [p.kind, p.path])).toEqual([['include', 'lib/parts.scad'], ['use', 'MCAD/boxes.scad'], ['import', 'mesh/arm.stl'], ['surface', 'h.png']])
    const out = instrument(src, [], span => (span.path.startsWith('MCAD') ? null : `C:/p/models/${span.path}`))
    expect(out).toBe('include <C:/p/models/lib/parts.scad>\nuse <MCAD/boxes.scad>\nimport("C:/p/models/mesh/arm.stl");\nsurface(file = "C:/p/models/h.png");\ns = "import(\\"x.stl\\")";\n')
  })
})

describe('traceDump: the real tree of strays.scad', () => {
  const st = scanStatements(STRAYS)
  const traced = traceDump(TREE, st)
  if (!traced.ok) throw new Error(traced.reason)
  const line = (i: number | null) => (i === null ? null : st[i].line)

  it('every solid is a part, with the statement that made it', () => {
    expect(traced.units.map(u => [u.id, u.what, line(u.own), u.cutter])).toEqual([
      [1, 'cube', 5, false], [2, 'cube', 6, false], [3, 'cylinder', 11, true],
      [4, 'cube', 5, false], [5, 'cube', 6, false],
      [6, 'cube', 16, false], [7, 'cube', 16, false],
    ])
  })

  it('what to switch off, nearest first: its own statement, then each module call it was made inside', () => {
    // The stray of the head: its own line, then the head's faceted_box (the chain that starts at line 15).
    expect(traced.units[4].targets.map(line)).toEqual([6, 15])
    // The stray of the body: its own line; then the body's faceted_box, which is the first child of the
    // difference at line 9, so the difference goes in its place (the hole would become the body otherwise); then body().
    expect(traced.units[1].targets.map(line)).toEqual([6, 9, 14])
    // The hole: its own statement, then body().
    expect(traced.units[2].targets.map(line)).toEqual([11, 14])
  })

  it('knows each solid\'s own box from the tree\'s matrices, a rotated one included', () => {
    const b = traced.units.map(u => u.box && [u.box.min.map(v => +v.toFixed(2)), u.box.max.map(v => +v.toFixed(2))])
    expect(b[0]).toEqual([[-10, -6, 0], [10, 6, 14]])
    expect(b[5]).toEqual([[-8, -3, -4], [-4, 3, 0]])
    expect(b[6]).toEqual([[4, -3, -4], [8, 3, 0]])
    // The stray: a 6 x 6 cube turned 45 degrees about its corner at (-13, -9).
    expect(b[1]).toEqual([[-17.24, -9, 0], [-8.76, -0.51, 14]])
  })

  it('writes the tree again with every marker a plain group and a colour per solid that is its number', () => {
    expect(traced.csg).toBe(fixture('strays.parts.csg').toString('utf8').replace(/\r\n/g, '\n'))
    // No marker is left (a marker's fourth number is its kind over 255; a part's colour ends in 1).
    expect(traced.csg.match(/^color\(.*$/gm)!.every(l => l.endsWith(', 1]) {'))).toBe(true)
    expect(traced.csg.match(/^color\(/gm)!.length).toBe(7)
    expect(traced.csg).toContain('color([0.00098039, 0.00098039, 0.00490196, 1]) {\ncube(size = [20, 12, 14], center = false);\n}')
  })

  it('a user\'s own colour is a group like the markers; a hull or an extrusion is one part as a whole', () => {
    const src = 'color("red") hull() { cube(1); sphere(2); }\nlinear_extrude(3) circle(2);\n'
    const s = scanStatements(src)
    const tree = [
      'color([0, 0.00392157, 0, 0.0117647]) {', ' color([1, 0, 0, 1]) {', '  color([0, 0.00392157, 0.00392157, 0.0117647]) {', '   hull() {',
      '    color([0, 0.00392157, 0.00784314, 0.00392157]) {', '     cube(size = [1, 1, 1], center = false);', '    }',
      '    color([0, 0.00392157, 0.0117647, 0.00392157]) {', '     sphere($fn = 0, $fa = 12, $fs = 2, r = 2);', '    }',
      '   }', '  }', ' }', '}',
      'color([0, 0.00784314, 0, 0.0117647]) {', ' linear_extrude(height = 3, center = false, convexity = 1, scale = [1, 1], $fn = 0, $fa = 12, $fs = 2) {',
      '  color([0, 0.00784314, 0.00392157, 0.00392157]) {', '   circle($fn = 0, $fa = 12, $fs = 2, r = 2);', '  }', ' }', '}',
    ].join('\n')
    const t = traceDump(tree, s)
    if (!t.ok) throw new Error(t.reason)
    expect(t.units.map(u => [u.what, s[u.own!].line, s[u.own!].name])).toEqual([['hull', 1, 'color'], ['linear_extrude', 2, 'linear_extrude']])
    expect(t.csg.match(/^color\(/gm)!.length).toBe(2)
  })

  it('says why a tree is not traced: a line it does not know, a tree that ends early, nothing solid, too many solids', () => {
    expect(traceDump('\u0000\u0001 binary \u0002', st)).toEqual({ ok: false, reason: 'OpenSCAD\'s expanded tree has a line this reader does not know: binary' })
    expect(traceDump('group() {\ncube(size = [1, 1, 1], center = false);\n', st)).toEqual({ ok: false, reason: 'OpenSCAD\'s expanded tree ends inside a node' })
    expect(traceDump('}\n', st)).toEqual({ ok: false, reason: 'OpenSCAD\'s expanded tree closes a node it never opened' })
    expect(traceDump('group();\ncircle($fn = 0, $fa = 12, $fs = 2, r = 2);\n', st)).toEqual({ ok: false, reason: 'the design makes no solid this reader knows' })
    expect(traceDump('cube(size = [1, 1, 1], center = false);\n'.repeat(MAX_PARTS + 1), st)).toEqual({ ok: false, reason: `the design makes more than ${MAX_PARTS} separate solids; parts are traced up to that many` })
  })
})

/**
 * Where a part turns (the 3D view's Rotate, 2026-12-10): `fixtures/hinge.trace.csg` is what the real OpenSCAD
 * 2026.11.27 wrote for `fixtures/hinge.scad` instrumented, a cube turned inside a module that is itself placed
 * and turned, and one never turned.
 */
describe('traceDump: the hinge and the own axes (the real tree of hinge.scad)', () => {
  const src = fixture('hinge.scad').toString('utf8')
  const st = scanStatements(src)
  const traced = traceDump(fixture('hinge.trace.csg').toString('utf8'), st)
  if (!traced.ok) throw new Error(traced.reason)
  const near = (a: readonly number[], b: readonly number[], tol = 1e-5) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol)
  const c = Math.cos(20 * Math.PI / 180), s = Math.sin(20 * Math.PI / 180)

  it("records the hinge where the chain's first rotate sits, and the part's own axes", () => {
    const arm = traced.units[0]
    expect(arm.what).toBe('cube')
    // translate([50, 0, 0]) rotate([0, 0, 90]) around the module, translate([10, 0, 5]) before its rotate([0, 20, 0]).
    expect(near(arm.hinge!.at, [50, 10, 5])).toBe(true)
    expect(near(arm.hinge!.axes[0], [0, 1, 0])).toBe(true)
    expect(near(arm.hinge!.axes[1], [-1, 0, 0])).toBe(true)
    expect(near(arm.hinge!.axes[2], [0, 0, 1])).toBe(true)
    // Its own axes are Rz(90)·Ry(20), column by column.
    expect(near(arm.frame![0], [0, c, -s])).toBe(true)
    expect(near(arm.frame![1], [-1, 0, 0])).toBe(true)
    expect(near(arm.frame![2], [0, s, c])).toBe(true)
  })

  it("a part whose chain has no rotate has no hinge, and the plate's axes are its own", () => {
    const plain = traced.units[1]
    expect(plain.hinge).toBeNull()
    expect(near(plain.frame![0], [1, 0, 0]) && near(plain.frame![1], [0, 1, 0]) && near(plain.frame![2], [0, 0, 1])).toBe(true)
  })

  it('a part whose own line has no rotate turns where the call that places its module turns it', () => {
    // module plate() { translate([1, 0, 0]) cube([8, 2, 1]); }   translate([0, 30, 0]) rotate([0, 0, 45]) plate();
    const plate = traced.units[2]
    expect(plate.what).toBe('cube')
    expect(near(plate.hinge!.at, [0, 30, 0])).toBe(true)
    expect(near(plate.hinge!.axes[0], [1, 0, 0]) && near(plate.hinge!.axes[2], [0, 0, 1])).toBe(true)
    const r = Math.SQRT1_2
    expect(near(plate.frame![0], [r, r, 0])).toBe(true)
  })

  it('looks no further than the call that places its module: a rotate two calls out turns more than the part', () => {
    // module inner() { translate([2, 0, 0]) cube(…); }  module outer() { translate([0, 5, 0]) inner(); }  … rotate([0, 0, 30]) outer();
    const deep = traced.units[3]
    expect(deep.what).toBe('cube')
    expect(deep.hinge).toBeNull()
    expect(deep.frame).not.toBeNull()
  })

  it('keeps the eight corners of a solid\'s own box as the tree places it, whatever a union cuts from its faces', () => {
    const plate = traced.units[2]
    // cube([8, 2, 1]) at x 1..9, turned 45 degrees about z at (0, 30, 0): its corner (1, 0, 0) lands at (0.707, 30.707, 0).
    expect(plate.corners!.length).toBe(8)
    expect(plate.corners!.some(c => near(c, [Math.SQRT1_2, 30 + Math.SQRT1_2, 0]))).toBe(true)
  })

  it('has no hinge or own axes under a matrix that is not a turn (a scale)', () => {
    const scaled = 'scale([2, 1, 1]) rotate([0, 0, 0]) cube(1);\n'
    const tree = [
      'color([0, 0.00392157, 0, 0.0117647]) {', ' multmatrix([[2, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]) {',
      '  color([0, 0.00392157, 0.00392157, 0.0117647]) {', '   multmatrix([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]) {',
      '    color([0, 0.00392157, 0.00784314, 0.00392157]) {', '     cube(size = [1, 1, 1], center = false);', '    }',
      '   }', '  }', ' }', '}',
    ].join('\n')
    const t = traceDump(tree, scanStatements(scaled))
    if (!t.ok) throw new Error(t.reason)
    expect(t.units[0].hinge).toBeNull()
    expect(t.units[0].frame).toBeNull()
  })

  it('partsInfo carries them onto each part', () => {
    const tri = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0])
    const info = partsInfo({ source: 'models/hinge.scad', sourceSha256: 'x', text: src, statements: st, units: traced.units, triangles: tri, ids: new Uint16Array([1, 2]) })
    expect(info.parts[0].hinge!.at).toEqual([50, 10, 5])
    expect(near(info.parts[0].frame![0], [0, c, -s])).toBe(true)
    expect(info.parts[1].hinge).toBeNull()
  })
})

describe('readOff: the real OFF of strays.scad', () => {
  const off = readOff(OFF, 7, 1_000_000)
  if (!off.ok) throw new Error(off.reason)

  it('is the same solid as the STL OpenSCAD built from the plain design, triangle for triangle', () => {
    const stl = readStl(new Uint8Array(fixture('strays.stl')))
    if (!stl.ok) throw new Error(stl.reason)
    expect(off.count).toBe(146)
    const solid = solidOf(off.triangles)
    expect([solid.min.map(v => +v.toFixed(2)), solid.max.map(v => +v.toFixed(2)), Math.round(solid.volume)]).toEqual([[-17.24, -9, -4], [10, 6, 22], 5042])
    expect(sameSolid(solid, { min: [-17.2426, -9, -4], max: [10, 6, 22], volume: 5042 })).toBeNull()
  })

  it('every face carries the number of the part it belongs to', () => {
    const count = new Map<number, number>()
    for (const id of off.ids) count.set(id, (count.get(id) ?? 0) + 1)
    expect([...count.keys()].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect([...count.values()].reduce((a, b) => a + b, 0)).toBe(146)
  })

  it('a colour that is no part\'s number, and a face without one, is part 0; a polygon is cut into a fan', () => {
    const text = 'OFF\n5 3 0\n0 0 0\n1 0 0\n1 1 0\n0 1 0\n0 0 1\n4 0 1 2 3 0 0 2\n3 0 1 4 249 215 44\n3 1 2 4\n'
    const r = readOff(text, 2, 100)
    if (!r.ok) throw new Error(r.reason)
    expect([...r.ids]).toEqual([2, 2, 0, 0])
    expect([...r.triangles.slice(9, 18)]).toEqual([0, 0, 0, 1, 1, 0, 0, 1, 0])
  })

  it('refuses what is not an OFF, a face that names no vertex, and a mesh past the cap', () => {
    expect(readOff('solid x', 1, 10)).toEqual({ ok: false, reason: 'not an OFF file' })
    expect(readOff('OFF\n3 1 0\n0 0 0\n1 0 0\n0 1 0\n3 0 1 7\n', 1, 10)).toEqual({ ok: false, reason: 'face 1 of the OFF file names a vertex that is not there' })
    expect(readOff(fakeOff(box(0, 0, 0, 1, 1, 1), ''), 1, 5)).toEqual({ ok: false, reason: 'the traced mesh has more than 5 triangles' })
  })

  it('sameSolid says which of the two differs', () => {
    const s = solidOf(new Float32Array(box(0, 0, 0, 10, 10, 10)))
    expect(s.volume).toBeCloseTo(1000, 3)
    expect(sameSolid(s, { min: [0, 0, 0], max: [10, 10, 10.5], volume: 1000 })).toBe('its bounds differ from the built mesh')
    expect(sameSolid(s, { min: [0, 0, 0], max: [10, 10, 10], volume: 900 })).toBe('its volume differs from the built mesh')
  })
})

describe('partsInfo, partsLines and mirrorLines', () => {
  const st = scanStatements(STRAYS)
  const traced = traceDump(TREE, st)
  const off = readOff(OFF, 7, 1_000_000)
  if (!traced.ok || !off.ok) throw new Error('fixtures')
  const info = partsInfo({ source: 'models/strays.scad', sourceSha256: 'abc', text: STRAYS, statements: st, units: traced.units, triangles: off.triangles, ids: off.ids })
  const solids = new Map(traced.units.filter(u => u.box).map(u => [u.id, u.box!]))

  it('the table: each statement a part hangs on, with how many parts it makes', () => {
    expect(info.statements.map(s => [s.line, s.module, s.parts])).toEqual([[5, 'faceted_box', 2], [9, 'body', 3], [14, null, 3], [6, 'faceted_box', 2], [11, 'body', 1], [15, null, 2], [16, null, 2]])
    expect(info.parts.map(p => [p.id, p.what, p.cutter, info.statements[p.own!].line, p.targets.map(t => info.statements[t].line)])).toEqual([
      [1, 'cube', false, 5, [5, 9, 14]], [2, 'cube', false, 6, [6, 9, 14]], [3, 'cylinder', true, 11, [11, 14]],
      [4, 'cube', false, 5, [5, 15]], [5, 'cube', false, 6, [6, 15]],
      [6, 'cube', false, 16, [16]], [7, 'cube', false, 16, [16]],
    ])
    expect(info.untraced).toBe(0)
    expect(info.disabled).toEqual([{ line: 17, ord: 0, text: 'translate([0, 0, 30]) sphere(2);', module: null }])
  })

  it('the lines for the model stay inside their budget and say what was left out', () => {
    expect(partsLines(info).length).toBe(4)
    const short = partsLines(info, 420)
    expect(short.map(l => l.slice(0, 9))).toEqual(['- line 5 ', '- line 6 ', '- … and 2'])
    expect(short[2]).toBe('- … and 2 more statements, not listed to keep this short (the 3D view\'s parts have them all; Read the design for the rest)')
    // The first line is always given, however small the budget.
    expect(partsLines(info, 10).length).toBe(2)
  })

  it('the left/right check names the line whose solids have nothing opposite them, and stays silent about a model that is not mirrored', () => {
    expect(mirrorLines(info, solids)).toEqual([
      'Left/right check: the model is mirrored about x = 0 except for what this line makes, which has nothing opposite it (meant, or a stray):',
      '- line 6 in faceted_box(): translate([-w / 2 - c, -d / 2 - c, 0]) rotate([0, 0, 45]) cube([2 * c, 2 * c, h]); → 2 solids at x -17.2..-8.8 y -9..-0.5 z 0..14 | x -13.2..-4.8 y -7..1.5 z 14..22',
    ])
    // Without the strays the model is mirrored: nothing to say.
    const clean = { ...info, parts: info.parts.filter(p => info.statements[p.own!].line !== 6) }
    expect(mirrorLines(clean, solids)).toEqual([])
    // Five parts in a row are no mirrored design.
    const row = { ...info, parts: info.parts.map((p, i) => ({ ...p, min: [i * 10, 0, 0] as [number, number, number], max: [i * 10 + 3, 1, 1] as [number, number, number] })) }
    expect(mirrorLines(row)).toEqual([])
  })

  it('partsStl writes the triangles with their part number in the attribute bytes', () => {
    const bytes = partsStl(off.triangles, off.ids)
    expect(bytes.length).toBe(84 + 146 * 50)
    const view = new DataView(bytes.buffer)
    expect(view.getUint32(80, true)).toBe(146)
    expect(Array.from({ length: 146 }, (_, t) => view.getUint16(84 + t * 50 + 48, true))).toEqual([...off.ids])
    // Any STL reader reads it as the model: the attribute bytes are not part of the geometry.
    const again = readStl(bytes)
    expect(again.ok && again.mesh.count).toBe(146)
  })
})

describe('switchStatement', () => {
  it('switches a statement off with one * in front of its chain and back on by taking it out: the text comes back exactly', () => {
    const off = switchStatement(STRAYS, 6, 2, false)
    if (!off.ok) throw new Error(off.reason)
    expect(off).toMatchObject({ line: 6, module: 'faceted_box', statement: 'translate([-w / 2 - c, -d / 2 - c, 0]) rotate([0, 0, 45]) cube([2 * c, 2 * c, h]);' })
    expect(off.text.split('\n')[5]).toBe('  *translate([-w / 2 - c, -d / 2 - c, 0]) rotate([0, 0, 45]) cube([2 * c, 2 * c, h]);')
    expect(off.text.split('\n').length).toBe(STRAYS.split('\n').length)
    expect(disabledStatements(off.text).map(d => d.line)).toEqual([6, 17])
    const on = switchStatement(off.text, 6, 0, true)
    if (!on.ok) throw new Error(on.reason)
    expect(on.text).toBe(STRAYS)
    expect(on.statement).toBe('translate([-w / 2 - c, -d / 2 - c, 0]) rotate([0, 0, 45]) cube([2 * c, 2 * c, h]);')
  })

  it('refuses what is not there, what is already off, and what is not off', () => {
    expect(switchStatement(STRAYS, 3, 0, false)).toEqual({ ok: false, reason: 'line 3 of the design has no statement number 1' })
    expect(switchStatement(STRAYS, 17, 1, false)).toEqual({ ok: false, reason: 'the statement at line 17 is already switched off' })
    expect(switchStatement(STRAYS, 6, 0, true)).toEqual({ ok: false, reason: 'the statement at line 6 is not switched off' })
  })
})
