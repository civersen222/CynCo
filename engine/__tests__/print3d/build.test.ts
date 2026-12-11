/**
 * engine/print3d/build.ts and tool.ts: one MakeModel call in a real project
 * folder, with stand-in OpenSCAD and Bambu Studio programs — where every
 * file lands, what is committed, what the model is told, and every refusal.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { PNG } from 'pngjs'
import { createProject, readJournal } from '../../projects/layout.js'
import { setProjectToolContext } from '../../projects/tools.js'
import { makeModel, outputFolder, type MakeDeps } from '../../print3d/build.js'
import { makeModelTool, parseAsk, setMakeModelDeps } from '../../print3d/tool.js'
import type { RunEnd, Runner } from '../../print3d/run.js'
import { binaryStl, box, fakeOff, fakeProfiles, fakeTree, tube } from './fixtures.js'
import { snapParts } from '../../print3d/editCheck.js'
import type { EditsFile } from '../../print3d/editRecord.js'

let home: string, slug: string, dir: string, profiles: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cynco-model-'))
  slug = createProject(home, { name: 'Zoo' }).slug
  dir = join(home, slug)
  profiles = fakeProfiles(join(home, 'BBL'))
  mkdirSync(join(dir, 'models'), { recursive: true })
})
afterEach(() => { setProjectToolContext(null); setMakeModelDeps(null); rmSync(home, { recursive: true, force: true }) })

const ended = (o: Partial<RunEnd>): RunEnd => ({ code: 0, stdout: '', stderr: '', timedOut: false, stopped: false, refused: null, ms: 400, ...o })

const fixture = (name: string) => join(import.meta.dirname, 'fixtures', name)

/**
 * Stand-ins: OpenSCAD writes `tris` as the STL and, for the parts trace's two runs, a tree with a cube under each
 * primitive's marker and those triangles as an OFF (`real: 'strays'`: what the real OpenSCAD wrote for
 * fixtures/strays.scad instead, all three); Bambu Studio writes an estimate and a project.
 */
function deps(o: { tris?: number[]; scadErr?: string; bambu?: boolean; calls?: string[][]; real?: 'strays'; treeErr?: string; said?: string; each?: number; sources?: string[]; warn?: string } = {}): MakeDeps {
  const run: Runner = async (file, args, opts) => {
    o.calls?.push([file, ...args])
    if (file === 'openscad.exe') {
      if (args[0] === '--version') return ended({ stderr: 'OpenSCAD version 2026.11.27\n' })
      if (o.scadErr) return ended({ code: 1, stderr: o.scadErr })
      const tris = o.tris ?? box(0, 0, 0, 60, 30, 45)
      if (args[1].endsWith('.csg')) {
        if (o.treeErr) return ended({ code: 1, stderr: o.treeErr })
        writeFileSync(args[1], o.real ? readFileSync(fixture(`${o.real}.trace.csg`)) : fakeTree(readFileSync(args[2], 'utf8')))
        return ended({})
      }
      if (args[1].endsWith('.off')) {
        writeFileSync(args[1], o.real ? readFileSync(fixture(`${o.real}.parts.off`)) : fakeOff(tris, readFileSync(args[2], 'utf8'), o.each))
        return ended({})
      }
      o.sources?.push(readFileSync(args[args.length - 1], 'utf8'))
      writeFileSync(args[1], o.real ? readFileSync(fixture(`${o.real}.stl`)) : binaryStl(tris))
      return ended({ stderr: o.said ?? 'ECHO: "arm", 40\n' })
    }
    writeFileSync(join(opts.cwd, 'result.json'), JSON.stringify({ return_code: 0, sliced_plates: [{ total_predication: 2400, filaments: [{ total_used_g: 21.4 }], ...(o.warn ? { warning_message: o.warn } : {}) }] }))
    writeFileSync(join(opts.cwd, 'sliced.3mf'), zipSync({ 'Metadata/slice_info.config': new TextEncoder().encode('key="X-BBL-Client-Version" value="02.09.02.62"') }))
    return ended({ ms: 1200 })
  }
  return {
    run,
    openscad: () => 'openscad.exe',
    bambu: () => (o.bambu === false ? null : { program: 'bambu-studio.exe', profiles }),
    now: () => new Date('2026-11-27T20:00:00Z'),
  }
}

const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })

describe('outputFolder', () => {
  it('builds models/<path> into models/<path>/, anything else into models/<its name>/, every name a slug', () => {
    expect(outputFolder('models/wall-hook.scad')).toBe('models/wall-hook')
    expect(outputFolder('models/robot/Chassis V2.scad')).toBe('models/robot/chassis-v2')
    expect(outputFolder('knowledge/Air Deflector.stl')).toBe('models/air-deflector')
  })
})

describe('makeModel: the parts of a design (F258)', () => {
  const strays = () => { writeFileSync(join(dir, 'models', 'strays.scad'), readFileSync(fixture('strays.scad'))) }

  it('a design with the robot chat\'s fault, traced from what the real OpenSCAD wrote: every part with its line, and the stray named by the left/right check', async () => {
    strays()
    const r = await makeModel(dir, { file: 'models/strays.scad' }, deps({ real: 'strays' }))
    expect(r.ok).toBe(true)
    const lines = r.text.split('\n')
    const at = lines.findIndex(l => l.startsWith('Parts by line ('))
    expect(lines.slice(at, at + 9)).toEqual([
      'Parts by line (what each statement of models/strays.scad drew, 7 shapes from 7 statements; not a count of loose pieces: the build is one piece). x/y/z are where each one\'s faces are, in mm. To take a part away put * in front of its statement (or the owner removes it in the 3D view), then build again.',
      '- line 5 in faceted_box(): translate([-w / 2, -d / 2, 0]) cube([w, d, h]); → 2 × cube at x -10..10 y -6..6 z 0..14 | x -6..6 y -4..4 z 14..22',
      '- line 6 in faceted_box(): translate([-w / 2 - c, -d / 2 - c, 0]) rotate([0, 0, 45]) cube([2 * c, 2 * c, h]); → 2 × cube at x -17.2..-10 y -9..-0.5 z 0..14 | x -13.2..-6 y -7..1.5 z 14..22',
      '- line 11 in body(): translate([0, -7, 7]) rotate([-90, 0, 0]) cylinder(h = 4, r = 2, $fn = 12); → cylinder (cuts a hole) at x -2..2 y -6..-3 z 5..9',
      '- line 16: translate([sx * 6 - 2, -3, -4]) cube([4, 6, 4]); → 2 × cube at x -8..-4 y -3..3 z -4..0 | x 4..8 y -3..3 z -4..0',
      'Left/right check: the model is mirrored about x = 0 except for what this line makes, which has nothing opposite it (meant, or a stray):',
      '- line 6 in faceted_box(): translate([-w / 2 - c, -d / 2 - c, 0]) rotate([0, 0, 45]) cube([2 * c, 2 * c, h]); → 2 solids at x -17.2..-8.8 y -9..-0.5 z 0..14 | x -13.2..-4.8 y -7..1.5 z 14..22',
      'Switched off with * (removed by the owner in the 3D view, or by you; leave them off unless the owner asks for them back):',
      '- line 17: translate([0, 0, 30]) sphere(2);',
    ])
    expect(r.report!.parts).toEqual({ solids: 7, statements: 7, untraced: 0 })
    const info = JSON.parse(readFileSync(join(dir, 'models', 'strays', 'parts.json'), 'utf8'))
    expect(info.disabled).toEqual([{ line: 17, ord: 0, text: 'translate([0, 0, 30]) sphere(2);', module: null }])
    // The parts mesh is the same solid as the STL, triangle for triangle here.
    expect(readFileSync(join(dir, 'models', 'strays', 'strays.parts.stl')).length).toBe(readFileSync(join(dir, 'models', 'strays', 'strays.stl')).length)
    expect(git('ls-files', 'models/strays').trim().split('\n').sort()).toEqual(['models/strays/.gitignore', 'models/strays/report.json'])
  })

  it('a design that cannot be traced is built all the same and says why; the files of an earlier trace go', async () => {
    strays()
    await makeModel(dir, { file: 'models/strays.scad' }, deps({ real: 'strays' }))
    expect(existsSync(join(dir, 'models', 'strays', 'parts.json'))).toBe(true)
    const r = await makeModel(dir, { file: 'models/strays.scad' }, deps({ real: 'strays', treeErr: 'ERROR: Parser error: syntax error in file trace.scad, line 5\n' }))
    expect(r.ok).toBe(true)
    expect(r.text).toContain('Parts were not listed by line (OpenSCAD could not make the expanded tree (ERROR: Parser error: syntax error in file trace.scad, line 5)). The mesh, its checks and its picture are the real build all the same; only this list and the clicks in the 3D view are missing.')
    expect(r.text).toContain('- line 17: translate([0, 0, 30]) sphere(2);')
    expect(r.text).not.toContain('In the 3D view the owner can click a part')
    expect(r.report).toMatchObject({ parts: null, partsNote: 'OpenSCAD could not make the expanded tree (ERROR: Parser error: syntax error in file trace.scad, line 5)' })
    expect(existsSync(join(dir, 'models', 'strays', 'parts.json'))).toBe(false)
    expect(existsSync(join(dir, 'models', 'strays', 'strays.parts.stl'))).toBe(false)
    expect(existsSync(join(dir, 'models', 'strays', 'strays.stl'))).toBe(true)
  })

  it('a traced mesh that is not the built solid is not kept', async () => {
    writeFileSync(join(dir, 'models', 'wall-hook.scad'), 'cube([60, 30, 45]);\n')
    // The stand-in's OFF is the same triangles as the STL; a lower box than the STL's makes them two solids.
    const base = deps()
    const run: Runner = async (file, args, opts) => {
      if (!args[1]?.endsWith('.off')) return base.run(file, args, opts)
      writeFileSync(args[1], fakeOff(box(0, 0, 0, 60, 30, 40), readFileSync(args[2], 'utf8')))
      return ended({})
    }
    const r = await makeModel(dir, { file: 'models/wall-hook.scad' }, { ...base, run })
    expect(r.text).toContain('Parts were not listed by line (the traced mesh is not the mesh that was built (its bounds differ from the built mesh)).')
    expect(existsSync(join(dir, 'models', 'wall-hook', 'wall-hook.parts.stl'))).toBe(false)
  })

  it('a mesh has no design: no parts, no notes, and nothing said about either', async () => {
    writeFileSync(join(dir, 'knowledge', 'plate.stl'), binaryStl(box(0, 0, 0, 10, 10, 2)))
    const r = await makeModel(dir, { file: 'knowledge/plate.stl' }, deps())
    expect(r.text).not.toMatch(/Parts|notes/)
    expect(r.report).toMatchObject({ parts: null, partsNote: null })
  })
})

describe('makeModel: the notes of a model and where its files are (F258)', () => {
  it('reads the notes file beside the design back on every build, and commits it with the design', async () => {
    writeFileSync(join(dir, 'models', 'wall-hook.scad'), 'cube([60, 30, 45]);\n')
    writeFileSync(join(dir, 'models', 'wall-hook.notes.md'), '- no cubes sticking out of the corners\n- antennae on top, two\n')
    const r = await makeModel(dir, { file: 'models/wall-hook.scad' }, deps())
    expect(r.text).toContain('The owner\'s notes for this model (models/wall-hook.notes.md; keep it current, one line each):\n- no cubes sticking out of the corners\n- antennae on top, two')
    expect(git('ls-files', 'models').trim().split('\n').sort()).toEqual(['models/wall-hook.notes.md', 'models/wall-hook.scad', 'models/wall-hook/.gitignore', 'models/wall-hook/report.json'])
  })

  it('a long notes file is read back in part, with how much is left out', async () => {
    writeFileSync(join(dir, 'models', 'wall-hook.scad'), 'cube([60, 30, 45]);\n')
    writeFileSync(join(dir, 'models', 'wall-hook.notes.md'), '- x\n'.repeat(1000))
    const r = await makeModel(dir, { file: 'models/wall-hook.scad' }, deps())
    expect(r.text).toContain('… (3099 more characters: Read the file for the rest, and shorten it)')
  })

  it('says where supports would stand on the model, records it, and tells CynCo to split such a piece', async () => {
    writeFileSync(join(dir, 'models', 'tunnel.scad'), 'cube([40, 40, 23]);\n')
    const tunnel = [...box(0, 0, 0, 40, 40, 3), ...box(0, 0, 0, 3, 40, 23), ...box(37, 0, 0, 40, 40, 23), ...box(3, 0, 20, 37, 40, 23)]
    const r = await makeModel(dir, { file: 'models/tunnel.scad' }, deps({ tris: tunnel }))
    expect(r.text).toContain('- 13.6 cm² of that overhang is over the model itself: supports there would stand on the model (Supports on the model, below)')
    expect(r.text).toContain('Supports on the model: 13.6 of the 13.6 cm² of overhang is over the model itself')
    expect(r.text).toContain('line 1, over its own faces')
    expect(r.text).toContain('closed in on 2 of 4 sides')
    expect(r.text).toContain('split the piece so no part overhangs another')
    const report = JSON.parse(readFileSync(join(dir, 'models', 'tunnel', 'report.json'), 'utf8'))
    expect(report.supports.onModel).toBe(1360)
    expect(report.supports.places[0]).toMatchObject({ area: 1360, closed: 2, over: [20, 20], under: [3, 3] })
    // An arm over the plate has supports, but none on the model: nothing more is said.
    writeFileSync(join(dir, 'models', 'arm.scad'), 'cube([30, 10, 20]);\n')
    const arm = await makeModel(dir, { file: 'models/arm.scad' }, deps({ tris: [...box(0, 0, 0, 10, 10, 20), ...box(10, 0, 15, 30, 10, 20)] }))
    expect(arm.text).not.toContain('Supports on the model')
    expect(JSON.parse(readFileSync(join(dir, 'models', 'arm', 'report.json'), 'utf8')).supports).toEqual({ onModel: 0, places: [] })
  })

  it('the tool tells the model that a piece with supports on the model is split, not sliced with supports', () => {
    expect(makeModelTool.description).toContain('supports would stand on the model')
    expect(makeModelTool.description).toContain('split the piece')
  })

  it('the print-ready file is named by its whole path on this PC', async () => {
    writeFileSync(join(dir, 'models', 'clip.scad'), 'cube([20, 10, 8]);\n')
    const r = await makeModel(dir, { file: 'models/clip.scad', slice: true }, deps({ tris: box(0, 0, 0, 20, 10, 8) }))
    expect(r.text).toContain(`On this PC: ${join(dir, 'models', 'clip')} — the print-ready file is ${join(dir, 'models', 'clip', 'clip.3mf')}. Give the owner these whole paths when they ask where a file is.`)
  })
})

describe('makeModel', () => {
  it('builds a design: mesh, four views, report and ignore file under models/<name>/, the design and report committed', async () => {
    writeFileSync(join(dir, 'models', 'wall-hook.scad'), 'arm = 40; // 04-robot-hardware.md\ncube([60, 30, 45]);\n')
    const r = await makeModel(dir, { file: 'models/wall-hook.scad' }, deps())
    expect(r.ok).toBe(true)
    const out = join(dir, 'models', 'wall-hook')
    expect(readFileSync(join(out, 'wall-hook.stl')).length).toBe(84 + 12 * 50)
    const png = PNG.sync.read(readFileSync(join(out, 'wall-hook.png')))
    expect([png.width, png.height]).toEqual([960, 960])
    expect(existsSync(join(out, 'wall-hook.3mf'))).toBe(false)
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8'))
    expect(report).toMatchObject({ schema: 1, source: 'models/wall-hook.scad', builtAt: '2026-11-27T20:00:00.000Z', openscad: '2026.11.27', plate: { name: 'Bambu Lab P2S', x: 256, y: 256, z: 256 }, files: { stl: 'models/wall-hook/wall-hook.stl', png: 'models/wall-hook/wall-hook.png', threeMf: null }, slice: null, sliceError: null })
    expect(report.mesh).toMatchObject({ size: [60, 30, 45], volume: 81000, watertight: true, shells: 1, fitsPlate: true })
    expect(report.sourceSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(r.text).toBe([
      'Built models/wall-hook.scad with OpenSCAD 2026.11.27 in 0.4 s.',
      'Size 60.0 × 30.0 × 45.0 mm (X × Y × Z) at x 0..60 y 0..30 z 0..45 · volume 81.0 cm³ · 12 triangles · fits the Bambu Lab P2S (256 × 256 × 256 mm).',
      'Checks: closed, one piece, plate contact 18.0 cm², no overhang past 45°.',
      // What OpenSCAD itself said comes with the checks, not after the files: it is why a part is missing (F272).
      'OpenSCAD said:\n  ECHO: "arm", 40',
      'No notes for this model yet. When the owner says what they want of it or rules something out, write it to models/wall-hook.notes.md (one line each, in their words): it is read back here on every build and outlives the chat.',
      'Parts by line (what each statement of models/wall-hook.scad drew, 1 shape from 1 statement; not a count of loose pieces: the build is one piece). x/y/z are where each one\'s faces are, in mm. To take a part away put * in front of its statement (or the owner removes it in the 3D view), then build again.',
      '- line 2: cube([60, 30, 45]); → cube at x 0..60 y 0..30 z 0..45',
      'Files: models/wall-hook/wall-hook.png (four views), models/wall-hook/wall-hook.stl (mesh).',
      `On this PC: ${join(dir, 'models', 'wall-hook')}. Give the owner these whole paths when they ask where a file is.`,
      'Show it with RenderUI: an Image with src "models/wall-hook/wall-hook.png" and a Model3D with src "models/wall-hook/wall-hook.stl". In the 3D view the owner can click a part to see its line, remove it or bring it back. You never start a print: the owner does, from Bambu Studio.',
    ].join('\n'))
    // The parts trace: its mesh and its table beside the model, built files like the rest (never in the history).
    expect(report.parts).toEqual({ solids: 1, statements: 1, untraced: 0 })
    expect(report.partsNote).toBeNull()
    expect(readFileSync(join(out, 'wall-hook.parts.stl')).length).toBe(84 + 12 * 50)
    expect(JSON.parse(readFileSync(join(out, 'parts.json'), 'utf8'))).toMatchObject({ schema: 1, source: 'models/wall-hook.scad', sourceSha256: report.sourceSha256, statements: [{ line: 2, ord: 0, text: 'cube([60, 30, 45]);', module: null, parts: 1 }], parts: [{ id: 1, what: 'cube', cutter: false, own: 0, targets: [0], triangles: 12 }], untraced: 0, disabled: [] })
    // History: the design and the report, never the built files.
    expect(git('log', '-1', '--format=%s').trim()).toBe('model: build models/wall-hook.scad')
    const tracked = git('ls-files', 'models').trim().split('\n').sort()
    expect(tracked).toEqual(['models/wall-hook.scad', 'models/wall-hook/.gitignore', 'models/wall-hook/report.json'])
    expect(readJournal(dir).some(l => l.event === 'model.built' && l.detail === 'models/wall-hook.scad → models/wall-hook/ (60.0 × 30.0 × 45.0 mm)')).toBe(true)
  })

  it('slices for the P2S when asked: a print-ready .3mf, time and grams; a rebuild without a slice removes the old print-ready file', async () => {
    writeFileSync(join(dir, 'models', 'clip.scad'), 'cube([20, 10, 8]);\n')
    const r = await makeModel(dir, { file: 'models/clip.scad', slice: true, material: 'ASA', brim: true, walls: 3 }, deps({ tris: box(0, 0, 0, 20, 10, 8) }))
    expect(r.ok).toBe(true)
    expect(existsSync(join(dir, 'models', 'clip', 'clip.3mf'))).toBe(true)
    expect(r.text).toContain('Sliced for the Bambu Lab P2S 0.4 nozzle with Generic ASA @BBL P2S, 0.20mm Standard @BBL P2S, Textured PEI Plate, supports as the preset (off), brim 8 mm, 3 walls: about 40 min and 21.4 g of ASA (Bambu Studio 02.09.02.62).')
    expect(r.text).toContain('models/clip/clip.3mf (print-ready: the owner opens it in Bambu Studio and presses Print)')
    expect(r.text).toContain('a Model3D with src "models/clip/clip.stl" and download "models/clip/clip.3mf"')
    expect(r.report!.slice).toMatchObject({ material: 'ASA', seconds: 2400, grams: 21.4, slicer: '02.09.02.62', brim: true, walls: 3, supports: null, quality: 'standard' })
    expect(git('ls-files', 'models/clip').trim().split('\n').sort()).toEqual(['models/clip/.gitignore', 'models/clip/report.json'])

    writeFileSync(join(dir, 'models', 'clip.scad'), 'cube([22, 10, 8]);\n')
    const again = await makeModel(dir, { file: 'models/clip.scad' }, deps({ tris: box(0, 0, 0, 22, 10, 8) }))
    expect(existsSync(join(dir, 'models', 'clip', 'clip.3mf'))).toBe(false)
    expect(again.text).toContain('The print-ready models/clip/clip.3mf from an earlier version was removed: it no longer matches the design (slice again with slice true).')
  })

  it('a rebuild of the same mesh keeps the print-ready file and its estimate: a build only to measure removes nothing', async () => {
    writeFileSync(join(dir, 'models', 'clip.scad'), 'cube([20, 10, 8]);\n')
    await makeModel(dir, { file: 'models/clip.scad', slice: true }, deps({ tris: box(0, 0, 0, 20, 10, 8) }))
    const again = await makeModel(dir, { file: 'models/clip.scad', measure: [{ line: 'z', through: [5, 5] }] }, deps({ tris: box(0, 0, 0, 20, 10, 8) }))
    expect(existsSync(join(dir, 'models', 'clip', 'clip.3mf'))).toBe(true)
    expect(again.text).toContain('The print-ready models/clip/clip.3mf is kept: the mesh is the one it was sliced from (about 40 min and 21.4 g).')
    expect(again.text).toContain('models/clip/clip.3mf (print-ready')
    expect(again.report!.slice).toMatchObject({ seconds: 2400, grams: 21.4 })
  })

  // F325: Bambu Studio said front-a "has floating regions" and front-b "has floating cantilever"; the chat model read
  // the warning in the slice line, called the overhangs cosmetic and handed the files over.
  it('a slice Bambu Studio says floats is not print-ready: the call fails and says what to change', async () => {
    writeFileSync(join(dir, 'models', 'rail.scad'), 'cube([20, 10, 8]);\n')
    const r = await makeModel(dir, { file: 'models/rail.scad', slice: true }, deps({ tris: box(0, 0, 0, 20, 10, 8), warn: 'It seems object rail.stl has floating cantilever. Please re-orient the object or enable support generation.' }))
    expect(r.ok).toBe(false)
    expect(r.text.split('\n')[0]).toBe('MakeModel: the model was sliced, but Bambu Studio says part of it would print in mid-air: it is NOT print-ready.')
    expect(r.text).toContain('NOT PRINT-READY: Bambu Studio says part of it starts on nothing (floating cantilever)')
    expect(r.text).toContain('Do not hand this file over')
    expect(r.text).toContain('run the part down to what is under it, or put a 45° wedge under it')
    expect(r.report!.slice!.warning).toContain('floating cantilever')
    // Kept by a rebuild of the same mesh, it is still not print-ready.
    const again = await makeModel(dir, { file: 'models/rail.scad' }, deps({ tris: box(0, 0, 0, 20, 10, 8) }))
    expect(again.ok).toBe(false)
    expect(again.text).toContain('NOT PRINT-READY')
  })

  it('checks a mesh already in the project without OpenSCAD, and says how to change it', async () => {
    writeFileSync(join(dir, 'knowledge', 'Air Deflector.stl'), binaryStl(box(0, 0, 0, 100, 5, 30)))
    const calls: string[][] = []
    const r = await makeModel(dir, { file: 'knowledge/Air Deflector.stl' }, deps({ calls }))
    expect(r.ok).toBe(true)
    expect(calls).toEqual([])
    expect(r.text.split('\n')[0]).toBe('Read knowledge/Air Deflector.stl (a model that exists; to change it or fit a part to it, write a design that imports it and build that: the numbers here are in the coordinates such a design works in).')
    expect(existsSync(join(dir, 'models', 'air-deflector', 'air-deflector.png'))).toBe(true)
    expect(git('ls-files', 'models').trim().split('\n').sort()).toEqual(['models/air-deflector/.gitignore', 'models/air-deflector/report.json'])
  })

  it('hands OpenSCAD\'s errors back and builds nothing', async () => {
    writeFileSync(join(dir, 'models', 'bad.scad'), 'cube([1,1,1);\n')
    const r = await makeModel(dir, { file: 'models/bad.scad' }, deps({ scadErr: 'ERROR: Parser error: syntax error in file bad.scad, line 1\n' }))
    expect(r).toEqual({ ok: false, text: 'MakeModel: models/bad.scad was not built: OpenSCAD could not build the design\nOpenSCAD said:\n  ERROR: Parser error: syntax error in file bad.scad, line 1' })
    expect(existsSync(join(dir, 'models', 'bad', 'bad.stl'))).toBe(false)
  })

  it('builds and reports, but says it was not sliced, when the part does not fit or Bambu Studio is missing', async () => {
    writeFileSync(join(dir, 'models', 'big.scad'), 'cube([300, 10, 10]);\n')
    const big = await makeModel(dir, { file: 'models/big.scad', slice: true }, deps({ tris: box(0, 0, 0, 300, 10, 10) }))
    expect(big.ok).toBe(false)
    expect(big.text.startsWith('MakeModel: the model was built but not sliced.\n')).toBe(true)
    expect(big.text).toContain('NOT SLICED: it does not fit the Bambu Lab P2S build volume')
    expect(big.text).toContain('does NOT fit the Bambu Lab P2S')
    writeFileSync(join(dir, 'models', 'small.scad'), 'cube(5);\n')
    const none = await makeModel(dir, { file: 'models/small.scad', slice: true }, deps({ tris: box(0, 0, 0, 5, 5, 5), bambu: false }))
    expect(none.text).toContain('NOT SLICED: Bambu Studio is not installed on this PC')
    expect(existsSync(join(dir, 'models', 'small', 'small.png'))).toBe(true)
  })

  it('refuses a missing file, another kind of file, a path out of the project, a design that reads outside it, and no OpenSCAD', async () => {
    const r = (ask: { file: string }, d = deps()) => makeModel(dir, ask, d).then(x => x.text)
    expect(await r({ file: '' })).toBe('MakeModel: file is required: the project path of an OpenSCAD design (models/<name>.scad) or a model that exists (.stl, .3mf), or give image: a picture of the project to make a shape from')
    expect(await r({ file: 'models/nothing.scad' })).toBe('MakeModel: models/nothing.scad is not in this project — write the design first')
    expect(await r({ file: 'notes.md' })).toBe('MakeModel: notes.md is not a design or a model: give a .scad file (write the design under models/ first), an .stl or a .3mf')
    expect(await r({ file: '../elsewhere.scad' })).toBe('MakeModel: ../elsewhere.scad is outside this project')
    writeFileSync(join(dir, 'models', 'peek.scad'), 'include <../../../../.ssh/config>\n')
    expect(await r({ file: 'models/peek.scad' })).toBe('MakeModel: the design was not built: models/peek.scad line 1: include <../../../../.ssh/config> climbs out with ".." to a file that is not in this project')
    writeFileSync(join(dir, 'models', 'ok.scad'), 'cube(1);\n')
    expect(await r({ file: 'models/ok.scad' }, { ...deps(), openscad: () => null })).toBe('MakeModel: OpenSCAD is not installed on this PC (looked in Program Files and on PATH). The owner installs it with: winget install --id OpenSCAD.OpenSCAD.Nightly')
  })

  it('never writes through a link planted where the output folder goes', async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'cynco-elsewhere-'))
    try {
      try { symlinkSync(elsewhere, join(dir, 'models', 'trap'), 'junction') } catch { return } // a host that cannot make one has nothing to test
      writeFileSync(join(dir, 'models', 'trap.scad'), 'cube(1);\n')
      const r = await makeModel(dir, { file: 'models/trap.scad' }, deps())
      expect(r).toEqual({ ok: false, text: 'MakeModel: models/trap/ in the project is a link; models are written only into real folders inside it — refused' })
      expect(existsSync(join(elsewhere, 'trap.stl'))).toBe(false)
    } finally { rmSync(elsewhere, { recursive: true, force: true }) }
  })
})

describe('MakeModel tool', () => {
  it('refuses outside a project chat, and checks the call before it builds', async () => {
    expect(await makeModelTool.execute({ file: 'models/a.scad' }, dir)).toEqual({ output: 'MakeModel is only available inside a project chat.', isError: true })
    setProjectToolContext({ home, slug, embed: null, embedModel: 'none' })
    expect(await makeModelTool.execute({ file: 'models/a.scad', material: 'ASA' }, dir)).toEqual({ output: 'MakeModel: material is a slice setting: add slice true, or leave it out', isError: true })
    expect(await makeModelTool.execute({ file: 'models/a.scad', slice: true, walls: 0 }, dir)).toEqual({ output: 'MakeModel: walls must be a whole number from 1 to 20', isError: true })
    expect(await makeModelTool.execute({ file: 'models/a.scad', slice: true, quality: 'ultra' }, dir)).toEqual({ output: 'MakeModel: quality must be one of draft, standard, fine', isError: true })
  })

  it('builds in the bound project with the programs it is given', async () => {
    setProjectToolContext({ home, slug, embed: null, embedModel: 'none' })
    setMakeModelDeps(deps())
    writeFileSync(join(dir, 'models', 'hook.scad'), 'cube([60, 30, 45]);\n')
    const r = await makeModelTool.execute({ file: 'models/hook.scad', slice: 'true', material: 'PLA' }, dir)
    expect(r.isError).toBe(false)
    expect(r.output).toContain('of PLA (Bambu Studio 02.09.02.62)')
    expect(existsSync(join(dir, 'models', 'hook', 'hook.3mf'))).toBe(true)
  })

  it('parseAsk takes booleans as words and numbers as text', () => {
    expect(parseAsk({ file: 'm.scad', slice: 'true', supports: false, infill: '20', walls: '3' })).toEqual({ ok: true, ask: { file: 'm.scad', slice: true, supports: false, infill: 20, walls: 3 } })
    expect(parseAsk({ file: 'm.scad', slice: 'yes' })).toEqual({ ok: false, reason: 'slice must be true or false' })
    expect(parseAsk({ file: 'm.scad', slice: true, infill: 101 })).toEqual({ ok: false, reason: 'infill must be a percentage from 0 to 100' })
  })

  it('parseAsk takes what to measure as a list, as one alone or as a list written as text, and says the shape when it refuses', () => {
    expect(parseAsk({ file: 'm.scad', measure: [{ cut: 'Z', at: '45' }, { line: 'z', x: 10, y: 20 }, { line: 'x', y: 1, z: 2 }, { line: 'y', x: 3, z: 4 }] })).toEqual({
      ok: true, ask: { file: 'm.scad', measure: [{ cut: 'z', at: 45 }, { line: 'z', through: [10, 20] }, { line: 'x', through: [1, 2] }, { line: 'y', through: [3, 4] }] },
    })
    expect(parseAsk({ file: 'm.scad', measure: { cut: 'x', at: 0 } })).toEqual({ ok: true, ask: { file: 'm.scad', measure: [{ cut: 'x', at: 0 }] } })
    expect(parseAsk({ file: 'm.scad', measure: '[{"cut":"z","at":5}]' })).toEqual({ ok: true, ask: { file: 'm.scad', measure: [{ cut: 'z', at: 5 }] } })
    const shape = 'each is { "cut": "z", "at": 45 } (the outlines where the plane z = 45 cuts the model) or { "line": "z", "x": 10, "y": 20 } (where a line along z through that point passes through material; along x give y and z, along y give x and z)'
    const no = (measure: unknown) => parseAsk({ file: 'm.scad', measure })
    expect(no('the floor')).toEqual({ ok: false, reason: `measure must be a list: ${shape}` })
    expect(no([])).toEqual({ ok: false, reason: `measure is empty: ${shape}` })
    expect(no([{ slice: 'z' }])).toEqual({ ok: false, reason: `measure is not a cut or a line: ${shape}` })
    expect(no([{ cut: 'z', at: 1 }, 7])).toEqual({ ok: false, reason: `measure 2 is not a cut or a line: ${shape}` })
    expect(no({ cut: 'q', at: 1 })).toEqual({ ok: false, reason: 'measure: cut must be the axis the plane is across, "x", "y" or "z"' })
    expect(no({ cut: 'z' })).toEqual({ ok: false, reason: 'measure: a cut across z needs at, the z it is taken at, in mm' })
    expect(no({ line: 'z', x: 1 })).toEqual({ ok: false, reason: 'measure: a line along z needs x and y, the point it passes through, in mm' })
    expect(no({ line: 'x', x: 1, y: 2 })).toEqual({ ok: false, reason: 'measure: a line along x needs y and z, the point it passes through, in mm' })
    expect(no({ line: 'up', x: 1, y: 2 })).toEqual({ ok: false, reason: 'measure: line must be the axis it runs along, "x", "y" or "z"' })
    expect(no({ cut: 'z', at: 1, line: 'z' })).toEqual({ ok: false, reason: 'measure has both cut and line: give one' })
    expect(no(Array.from({ length: 9 }, () => ({ cut: 'z', at: 1 })))).toEqual({ ok: false, reason: 'measure takes at most 8 at once (9 given): ask for the rest in another call' })
  })
})

describe('makeModel: what the answer says first, and what it lets the model read off a build (F272)', () => {
  /** A body on three feet that do not reach it: the tower of the washing-bowl chat. Twelve triangles a box, in the order of the design's statements. */
  const tower = [...box(-7, 33, 0, 7, 47, 8), ...box(-41, -27, 0, -27, -13, 8), ...box(27, -27, 0, 41, -13, 8), ...box(-46, -46, 18, 46, 46, 105)]
  const towerScad = 'translate([-7, 33, 0]) cube([14, 14, 8]);\ntranslate([-41, -27, 0]) cube([14, 14, 8]);\ntranslate([27, -27, 0]) cube([14, 14, 8]);\ntranslate([34, -6, 0]) box([12, 12, 24]);\ntranslate([-46, -46, 18]) cube([92, 92, 87]);\n'

  it('a build in pieces lists each one: where it is, which lines made it, and how far it stands from the biggest', async () => {
    writeFileSync(join(dir, 'models', 'tower.scad'), towerScad)
    const said = 'WARNING: Ignoring unknown module \'box\' in file tower.scad, line 4\n'
    const r = await makeModel(dir, { file: 'models/tower.scad' }, deps({ tris: tower, each: 12, said }))
    expect(r.ok).toBe(true)
    const lines = r.text.split('\n')
    // What OpenSCAD said comes straight after the checks: a statement it ignored is why a part is missing.
    expect(lines.slice(1, 5)).toEqual([
      'Size 92.0 × 93.0 × 105 mm (X × Y × Z) at x -46..46 y -46..47 z 0..105 · volume 741 cm³ · 48 triangles · fits the Bambu Lab P2S (256 × 256 × 256 mm).',
      'Checks: closed, 4 pieces, plate contact 5.9 cm², 84.6 cm² of overhang past 45°.',
      'OpenSCAD said:',
      '  WARNING: Ignoring unknown module \'box\' in file tower.scad, line 4',
    ])
    const at = lines.indexOf('Pieces (4 that share no corner, largest first):')
    expect(at).toBeGreaterThan(4)
    expect(lines.slice(at + 1, at + 5)).toEqual([
      '- 1: x -46..46 y -46..46 z 18..105 (12 triangles) — made by line 5',
      '- 2: x -7..7 y 33..47 z 0..8 (12 triangles) — made by line 1; 10 mm clear of piece 1 along z (under it)',
      '- 3: x -41..-27 y -27..-13 z 0..8 (12 triangles) — made by line 2; 10 mm clear of piece 1 along z (under it)',
      '- 4: x 27..41 y -27..-13 z 0..8 (12 triangles) — made by line 3; 10 mm clear of piece 1 along z (under it)',
    ])
    // The pieces come before the list of parts, and the report keeps them.
    expect(at).toBeLessThan(lines.findIndex(l => l.startsWith('Parts by line (')))
    expect(r.report!.mesh.shells).toBe(4)
    expect(r.report!.mesh.pieces.map(p => p.triangles)).toEqual([12, 12, 12, 12])
  })

  it('a piece beside the biggest says on which side; one inside its box says that it shares no corner with it', async () => {
    writeFileSync(join(dir, 'models', 'two.scad'), 'cube(40);\ntranslate([50, 0, 0]) cube(5);\ntranslate([10, 10, 10]) cube(5);\n')
    // The first box hollow would be drawn with an inner skin; a loose box inside it stands for the same thing here.
    const tris = [...box(0, 0, 0, 40, 40, 40), ...box(50, 0, 0, 55, 5, 5), ...box(10, 10, 10, 15, 15, 15)]
    const r = await makeModel(dir, { file: 'models/two.scad' }, deps({ tris, each: 12 }))
    expect(r.text).toContain('- 2: x 50..55 y 0..5 z 0..5 (12 triangles) — made by line 2; 10 mm clear of piece 1 along x (on its +x side)')
    expect(r.text).toContain('- 3: x 10..15 y 10..15 z 10..15 (12 triangles) — made by line 3; within piece 1\'s box')
    expect(r.text).toContain('A piece within piece 1\'s box stands inside or against it without sharing a corner: a gap too small to see, or they meet only along an edge.')
  })

  it('more pieces than are listed are counted; a mesh without a design lists its pieces without lines', async () => {
    const many: number[] = []
    for (let i = 0; i < 9; i++) many.push(...box(i * 10, 0, 0, i * 10 + 5 + (i === 0 ? 1 : 0), 5, 5))
    writeFileSync(join(dir, 'knowledge', 'bits.stl'), binaryStl(many))
    const r = await makeModel(dir, { file: 'knowledge/bits.stl' }, deps())
    expect(r.text).toContain('Pieces (9 that share no corner, largest first):')
    expect(r.text).toContain('- 2: x 10..15 y 0..5 z 0..5 (12 triangles); 4 mm clear of piece 1 along x (on its +x side)')
    expect(r.text).toContain('- … and 3 smaller pieces')
    expect(r.text).not.toContain('made by line')
  })

  it('the slice comes before the parts, so a cut answer still says time and grams', async () => {
    writeFileSync(join(dir, 'models', 'clip.scad'), 'cube([20, 10, 8]);\n')
    const r = await makeModel(dir, { file: 'models/clip.scad', slice: true }, deps({ tris: box(0, 0, 0, 20, 10, 8) }))
    const lines = r.text.split('\n')
    expect(lines[3]).toMatch(/^Sliced for the Bambu Lab P2S 0\.4 nozzle .*: about 40 min and 21\.4 g of PLA/)
    expect(lines.findIndex(l => l.startsWith('Parts by line ('))).toBeGreaterThan(3)
  })

  it('a long design is read back inside the answer\'s budget: the first lines whole, the rest counted', async () => {
    const n = 60
    writeFileSync(join(dir, 'models', 'many.scad'), Array.from({ length: n }, (_, i) => `translate([${i * 3}, 0, 0]) cube([2, 2, ${i + 1}]); // post number ${i + 1} of the long comb, with a comment`).join('\n') + '\n')
    writeFileSync(join(dir, 'models', 'many.notes.md'), '- keep every post\n'.repeat(120))
    const tris: number[] = []
    for (let i = 0; i < n; i++) tris.push(...box(i * 3, 0, 0, i * 3 + 2, 2, i + 1))
    const r = await makeModel(dir, { file: 'models/many.scad' }, deps({ tris, each: 12 }))
    expect(r.ok).toBe(true)
    // Under the tool runner's cap for a large context, so nothing of it is cut out of the middle.
    expect(r.text.length).toBeLessThan(4000)
    expect(r.text).toContain('Pieces (60 that share no corner, largest first):')
    expect(r.text).toMatch(/… \(\d+ more characters: Read the file for the rest, and shorten it\)/)
    // With sixty pieces and a cut-open picture to name, the parts are counted and not listed.
    expect(r.text).toContain('Parts by line (what each statement of models/many.scad drew, 60 shapes from 60 statements; not a count of loose pieces: the build is 60 pieces, listed above) are not listed in this long answer: Read models/many/parts.json for them.')
    expect(r.text).toContain('models/many/many-cut.png is the same four views cut open')
    expect(r.text.trimEnd().endsWith('You never start a print: the owner does, from Bambu Studio.')).toBe(true)
  })

  it('measure reads cuts and lines off the build, in its own coordinates', async () => {
    writeFileSync(join(dir, 'models', 'tower.scad'), towerScad)
    const r = await makeModel(dir, { file: 'models/tower.scad', measure: [{ cut: 'z', at: 4 }, { line: 'z', through: [0, 40] }, { line: 'z', through: [0, 0] }, { cut: 'z', at: 200 }] }, deps({ tris: tower, each: 12 }))
    const lines = r.text.split('\n')
    const at = lines.indexOf('Measured on this build (mm, in its own coordinates):')
    expect(at).toBeGreaterThan(0)
    expect(lines.slice(at + 1, at + 6)).toEqual([
      'Cut across z at 4 (3 outlines; x and y in mm):',
      '- 3 pieces alike, each about 14 × 14, between x -41..41 y -27..47',
      // Through a foot and the body over it: the 10 mm of air between them is there to read.
      'Line along z through x 0 y 40: material at z 0..8 (8 thick); z 18..105 (87 thick).',
      'Line along z through x 0 y 0: material at z 18..105 (87 thick).',
      'Cut across z at 200: no material there. (The model runs from z 0 to 105.)',
    ])
  })

  it('many measurements at once are answered up to a length, and the rest are said to be left out', async () => {
    const tris: number[] = []
    for (let i = 0; i < 8; i++) tris.push(...box(i * 30, 0, 0, i * 30 + 3 * (i + 1), 2 * (i + 1), 10))
    writeFileSync(join(dir, 'knowledge', 'row.stl'), binaryStl(tris))
    const r = await makeModel(dir, { file: 'knowledge/row.stl', measure: Array.from({ length: 8 }, (_, i) => ({ cut: 'z' as const, at: i + 1 })) }, deps())
    expect(r.text).toMatch(/\((\d) more not shown, to keep this short: ask for (it|them) in another call\.\)/)
  })

  it('a model that exists is read and described level by level: an .stl as it is, a .3mf through OpenSCAD', async () => {
    writeFileSync(join(dir, 'knowledge', 'post.stl'), binaryStl(box(0, 0, 0, 20, 10, 40)))
    const stl = await makeModel(dir, { file: 'knowledge/post.stl' }, deps())
    const sLines = stl.text.split('\n')
    const s = sLines.indexOf('What is in it, cut across z level by level (x and y in mm; each line is one height, biggest outline first):')
    expect(s).toBeGreaterThan(0)
    expect(sLines[s + 1]).toBe('- z 1.6: a piece 20 × 10 at x 0..20 y 0..10')
    expect(sLines[s + 8]).toBe('For another height, or a line straight through it, give measure with this file (a cut: { "cut": "z", "at": 45 }; a line: { "line": "z", "x": 10, "y": 20 }).')

    // A 3MF is a zip with transforms of its own: OpenSCAD reads it, as a design's import() will.
    writeFileSync(join(dir, 'models', 'washing_bowl.3mf'), zipSync({ '3D/3dmodel.model': new TextEncoder().encode('<model/>') }))
    const calls: string[][] = [], sources: string[] = []
    const r = await makeModel(dir, { file: 'models/washing_bowl.3mf' }, deps({ tris: box(18, 18, 1, 238, 238, 116), calls, sources }))
    expect(r.ok).toBe(true)
    expect(r.text.split('\n')[0]).toBe('Read models/washing_bowl.3mf with OpenSCAD 2026.11.27 (a model that exists; to change it or fit a part to it, write a design that imports it, import("washing_bowl.3mf") from a design in models/, and build that: the numbers here are in the coordinates such a design works in).')
    expect(r.text).toContain('Size 220 × 220 × 115 mm (X × Y × Z) at x 18..238 y 18..238 z 1..116')
    expect(r.text).toContain('What is in it, cut across z level by level')
    expect(r.text).not.toContain('Parts by line')
    // The one-line design is the engine's own, in its work folder, and names the file by its whole path.
    expect(sources).toEqual([`import("${join(dir, 'models', 'washing_bowl.3mf').replace(/\\/g, '/')}");\n`])
    expect(calls.filter(c => c.includes('--export-format')).length).toBe(1)
    expect(r.report).toMatchObject({ source: 'models/washing_bowl.3mf', openscad: '2026.11.27', parts: null, partsNote: null })
    expect(existsSync(join(dir, 'models', 'washing-bowl', 'washing-bowl.stl'))).toBe(true)
    expect(existsSync(join(dir, 'models', 'washing-bowl', 'parts.json'))).toBe(false)

    const none = await makeModel(dir, { file: 'models/washing_bowl.3mf' }, { ...deps(), openscad: () => null })
    expect(none.ok).toBe(false)
    expect(none.text).toContain('OpenSCAD')
    const bad = await makeModel(dir, { file: 'models/washing_bowl.3mf' }, deps({ scadErr: 'ERROR: Can\'t read 3MF\n' }))
    expect(bad.text).toBe('MakeModel: models/washing_bowl.3mf was not read: OpenSCAD could not build the design\nOpenSCAD said:\n  ERROR: Can\'t read 3MF')
  })
})

describe('makeModel: a hollow model is also drawn cut open (F274)', () => {
  /** A cup: a tube on a plate, 60 across and 60 tall. Its material is about a fifth of its box. */
  const cup = [...tube(50, 60, 30, 26, 4, 60), ...tube(50, 60, 30, 0, 0, 4)]

  it('a second picture beside the four views, cut through the axis the model is turned about, named in the answer and in the report', async () => {
    writeFileSync(join(dir, 'models', 'cup.scad'), 'difference() { cylinder(r = 30, h = 60); translate([0, 0, 4]) cylinder(r = 26, h = 60); }\n')
    const r = await makeModel(dir, { file: 'models/cup.scad' }, deps({ tris: cup }))
    expect(r.ok).toBe(true)
    const lines = r.text.split('\n')
    const said = lines.find(l => l.startsWith('It is hollow or open'))
    expect(said).toMatch(/^It is hollow or open \(material is \d+ % of its box\), so the four views show mostly its outside: models\/cup\/cup-cut\.png is the same four views cut open at x 50 y 60 z [\d.]+, with the cut material red\. Show that picture too when what is inside matters\.$/)
    // Before the parts, with the other things that decide the next step.
    expect(lines.indexOf(said!)).toBeLessThan(lines.findIndex(l => l.startsWith('Parts by line (')))
    expect(r.text).toContain('Files: models/cup/cup.png (four views), models/cup/cup-cut.png (cut open), models/cup/cup.stl (mesh).')
    expect(r.text).toContain('Show it with RenderUI: an Image with src "models/cup/cup.png", an Image with src "models/cup/cup-cut.png" and a Model3D with src "models/cup/cup.stl".')
    expect(r.report!.files).toEqual({ stl: 'models/cup/cup.stl', png: 'models/cup/cup.png', cut: 'models/cup/cup-cut.png', threeMf: null })
    const png = PNG.sync.read(readFileSync(join(dir, 'models', 'cup', 'cup-cut.png')))
    expect([png.width, png.height]).toEqual([960, 960])
    // A built file like the rest: never in the project's history.
    expect(git('ls-files', 'models/cup').trim().split('\n').sort()).toEqual(['models/cup/.gitignore', 'models/cup/report.json'])
  })

  it('a solid model gets none, and one left from a hollow version goes', async () => {
    writeFileSync(join(dir, 'models', 'cup.scad'), 'cylinder(r = 30, h = 60);\n')
    await makeModel(dir, { file: 'models/cup.scad' }, deps({ tris: cup }))
    expect(existsSync(join(dir, 'models', 'cup', 'cup-cut.png'))).toBe(true)
    const solid = await makeModel(dir, { file: 'models/cup.scad' }, deps({ tris: tube(50, 60, 30, 0, 0, 60) }))
    expect(solid.text).not.toContain('hollow')
    expect(solid.text).not.toContain('cup-cut.png')
    expect(solid.report!.files.cut).toBeNull()
    expect(existsSync(join(dir, 'models', 'cup', 'cup-cut.png'))).toBe(false)
  })

  it('a model that exists is cut open the same way when it is hollow', async () => {
    writeFileSync(join(dir, 'knowledge', 'cup.stl'), binaryStl(cup))
    const r = await makeModel(dir, { file: 'knowledge/cup.stl' }, deps())
    expect(r.text).toContain('models/cup/cup-cut.png is the same four views cut open at x 50 y 60 z ')
    expect(existsSync(join(dir, 'models', 'cup', 'cup-cut.png'))).toBe(true)
  })
})

describe('makeModel: the owner\'s edits from the 3D view are checked in the turn that applies them (2026-12-10)', () => {
  const boot = 'a1b2c3d4'
  const setUp = async () => {
    writeFileSync(join(dir, 'models', 'thing.scad'), 'cube([10, 10, 10]);\n')
    const first = await makeModel(dir, { file: 'models/thing.scad' }, deps({ tris: box(0, 0, 0, 10, 10, 10) }))
    expect(first.ok).toBe(true)
    const info = JSON.parse(readFileSync(join(dir, 'models', 'thing', 'parts.json'), 'utf8'))
    const record: EditsFile = { schema: 1, applies: [{
      id: 'e7c1a2b3', at: '2026-12-10T14:02:00.000Z', chat: 'c.jsonl', turn: { boot, serial: 4 }, checkedIn: null,
      source: 'models/thing.scad', sha256: first.report!.sourceSha256, commit: null, undoNote: 'test', edits: [{ kind: 'move', target: 1, by: [5, 0, 0] }],
      targets: [{ target: 1, box: { min: [5, 0, 0], max: [15, 10, 10] }, hole: false }], before: snapParts(info),
      printBefore: { watertight: true, insideOut: false, shells: 1, overhangArea: 0, contactArea: 100, fitsPlate: true }, whole: false, printFiles: [], outcome: null, undone: false,
    }] }
    writeFileSync(join(dir, 'models', 'thing', 'edits.json'), JSON.stringify(record))
    writeFileSync(join(dir, 'models', 'thing.scad'), 'cube([10, 10, 10]); // moved by CynCo\n')
  }
  const stored = () => JSON.parse(readFileSync(join(dir, 'models', 'thing', 'edits.json'), 'utf8')) as EditsFile

  it('opens its answer with the verdict when the part landed, and keeps the outcome', async () => {
    await setUp()
    const r = await makeModel(dir, { file: 'models/thing.scad' }, deps({ tris: box(5, 0, 0, 15, 10, 10) }), undefined, { turn: { boot, serial: 4 } })
    expect(r.text.split('\n')[0]).toBe('Edits from the 3D view (e7c1a2b3): 1 of 1 landed.')
    expect(r.text.length).toBeLessThan(3600)
    expect(stored().applies[0].outcome!.verdicts[0].state).toBe('landed')
    expect(stored().applies[0].checkedIn).toBe(4)
  })

  it('says what missed, with the numbers', async () => {
    await setUp()
    const r = await makeModel(dir, { file: 'models/thing.scad' }, deps({ tris: box(0, 0, 0, 10, 10, 10) }), undefined, { turn: { boot, serial: 4 } })
    expect(r.text).toContain('MISSED, moved 0.0 of 5.0 mm along X')
    expect(r.text).toContain('fix it in the design and build again')
  })

  it('checks nothing two turns later, nor for a build that is no turn of the chat (the Remove route)', async () => {
    await setUp()
    const later = await makeModel(dir, { file: 'models/thing.scad' }, deps({ tris: box(5, 0, 0, 15, 10, 10) }), undefined, { turn: { boot, serial: 6 } })
    expect(later.text).not.toContain('Edits from the 3D view')
    const none = await makeModel(dir, { file: 'models/thing.scad' }, deps({ tris: box(5, 0, 0, 15, 10, 10) }))
    expect(none.text).not.toContain('Edits from the 3D view')
    expect(stored().applies[0].outcome).toBeNull()
  })
})

describe('MakeModel tool: the turn it runs in reaches the check (2026-12-10)', () => {
  it('checks an Apply of this turn when the project tool context names the turn', async () => {
    writeFileSync(join(dir, 'models', 'thing.scad'), 'cube([10, 10, 10]);\n')
    await makeModel(dir, { file: 'models/thing.scad' }, deps({ tris: box(0, 0, 0, 10, 10, 10) }))
    const info = JSON.parse(readFileSync(join(dir, 'models', 'thing', 'parts.json'), 'utf8'))
    const record: EditsFile = { schema: 1, applies: [{
      id: 'abcdef12', at: '2026-12-10T14:02:00.000Z', chat: 'c.jsonl', turn: { boot: 'a1b2c3d4', serial: 7 }, checkedIn: null,
      source: 'models/thing.scad', sha256: 'f'.repeat(64), commit: null, undoNote: 'test', edits: [{ kind: 'move', target: 1, by: [0, 0, 5] }],
      targets: [{ target: 1, box: { min: [0, 0, 5], max: [10, 10, 15] }, hole: false }], before: snapParts(info),
      printBefore: { watertight: true, insideOut: false, shells: 1, overhangArea: 0, contactArea: 100, fitsPlate: true }, whole: false, printFiles: [], outcome: null, undone: false,
    }] }
    writeFileSync(join(dir, 'models', 'thing', 'edits.json'), JSON.stringify(record))
    setProjectToolContext({ home, slug, embed: null, embedModel: 'none', turn: () => ({ boot: 'a1b2c3d4', serial: 7 }) })
    setMakeModelDeps(deps({ tris: box(0, 0, 5, 10, 10, 15) }))
    const r = await makeModelTool.execute({ file: 'models/thing.scad' }, dir)
    expect(r.output.split('\n')[0]).toBe('Edits from the 3D view (abcdef12): 1 of 1 landed.')
  })
})
