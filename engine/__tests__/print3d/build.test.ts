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
import { binaryStl, box, fakeOff, fakeProfiles, fakeTree } from './fixtures.js'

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
function deps(o: { tris?: number[]; scadErr?: string; bambu?: boolean; calls?: string[][]; real?: 'strays'; treeErr?: string } = {}): MakeDeps {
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
        writeFileSync(args[1], o.real ? readFileSync(fixture(`${o.real}.parts.off`)) : fakeOff(tris, readFileSync(args[2], 'utf8')))
        return ended({})
      }
      writeFileSync(args[1], o.real ? readFileSync(fixture(`${o.real}.stl`)) : binaryStl(tris))
      return ended({ stderr: 'ECHO: "arm", 40\n' })
    }
    writeFileSync(join(opts.cwd, 'result.json'), JSON.stringify({ return_code: 0, sliced_plates: [{ total_predication: 2400, filaments: [{ total_used_g: 21.4 }] }] }))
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
    const at = lines.findIndex(l => l.startsWith('Parts: '))
    expect(lines.slice(at, at + 9)).toEqual([
      'Parts: 7 solids from 7 statements of models/strays.scad; x/y/z are where each one\'s faces are, in mm. A part the owner does not want is its line here: put * in front of that statement (or the owner clicks it in the 3D view and presses Remove), then build again.',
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
    expect(r.text).toContain('Parts were not traced: OpenSCAD could not make the expanded tree (ERROR: Parser error: syntax error in file trace.scad, line 5). The model is built all the same; the 3D view shows it without parts to click.')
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
    expect(r.text).toContain('Parts were not traced: the traced mesh is not the mesh that was built (its bounds differ from the built mesh).')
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
    expect(r.text).toContain('… (1999 more characters: shorten the file)')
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
      'Size 60.0 × 30.0 × 45.0 mm (X × Y × Z) · volume 81.0 cm³ · 12 triangles · fits the Bambu Lab P2S (256 × 256 × 256 mm).',
      'Checks: closed, one piece, plate contact 18.0 cm², no overhang past 45°.',
      'Parts: 1 solid from 1 statement of models/wall-hook.scad; x/y/z are where each one\'s faces are, in mm. A part the owner does not want is its line here: put * in front of that statement (or the owner clicks it in the 3D view and presses Remove), then build again.',
      '- line 2: cube([60, 30, 45]); → cube at x 0..60 y 0..30 z 0..45',
      'Files: models/wall-hook/wall-hook.png (four views), models/wall-hook/wall-hook.stl (mesh).',
      `On this PC: ${join(dir, 'models', 'wall-hook')}. Give the owner these whole paths when they ask where a file is.`,
      'OpenSCAD said:\n  ECHO: "arm", 40',
      'No notes for this model yet. When the owner says what they want of it or rules something out, write it to models/wall-hook.notes.md (one line each, in their words): it is read back here on every build and outlives the chat.',
      'Show it with RenderUI: an Image with src "models/wall-hook/wall-hook.png" and a Model3D with src "models/wall-hook/wall-hook.stl". In the 3D view the owner can click a part to see its line, remove it, bring a removed one back, or ask for a change to it. You never start a print: the owner does, from Bambu Studio.',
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

  it('checks a mesh already in the project without OpenSCAD, and says how to change it', async () => {
    writeFileSync(join(dir, 'knowledge', 'Air Deflector.stl'), binaryStl(box(0, 0, 0, 100, 5, 30)))
    const calls: string[][] = []
    const r = await makeModel(dir, { file: 'knowledge/Air Deflector.stl' }, deps({ calls }))
    expect(r.ok).toBe(true)
    expect(calls).toEqual([])
    expect(r.text.split('\n')[0]).toBe('Read knowledge/Air Deflector.stl (a mesh; to change it, write a .scad that imports it and build that).')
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
    expect(await r({ file: '' })).toBe('MakeModel: file is required: the project path of an OpenSCAD design (models/<name>.scad) or a mesh (.stl), or give image: a picture of the project to make a shape from')
    expect(await r({ file: 'models/nothing.scad' })).toBe('MakeModel: models/nothing.scad is not in this project — write the design first')
    expect(await r({ file: 'notes.md' })).toBe('MakeModel: notes.md is not a design or a mesh: give a .scad file (write the design under models/ first) or an .stl')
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
})
