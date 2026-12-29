/**
 * engine/print3d/partsApi.ts: the 3D view's two routes (F258). A real project folder; the stand-in OpenSCAD writes
 * what the real one wrote for fixtures/strays.scad (its STL, its expanded tree, its OFF), so the table the routes
 * read is a real one. What is pinned: what is answered, what one click changes on disk (one `*`, one line of notes,
 * the model built again), what the chat's next turn is told, and every refusal with nothing changed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DashboardServer } from '../../dashboard/server.js'
import { loadOrCreateTokens } from '../../security/localToken.js'
import { createProject } from '../../projects/layout.js'
import { makeModel, type MakeDeps } from '../../print3d/build.js'
import { modelPartsApi, switchPartApi, type PartsApiDeps } from '../../print3d/partsApi.js'
import type { PartsInfo } from '../../print3d/parts.js'
import type { RunEnd, Runner } from '../../print3d/run.js'

// A case here builds whole models in a real project folder, as fromPicture.test.ts does: the slowest took 2.1 s in
// a full run of the suite on 2026-12-29, the day a case of that file passed the 5 s default (F355).
vi.setConfig({ testTimeout: 30_000 })

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures', name))
const STRAYS = fixture('strays.scad').toString('utf8')
const MODEL = 'models/strays/strays.stl'
const STRAY = 'translate([-w / 2 - c, -d / 2 - c, 0]) rotate([0, 0, 45]) cube([2 * c, 2 * c, h]);'

let home: string, slug: string, dir: string
let told: Array<[string, string]>
let busy: boolean
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'cynco-parts-api-'))
  slug = createProject(home, { name: 'Zoo' }).slug
  dir = join(home, slug)
  mkdirSync(join(dir, 'models'), { recursive: true })
  writeFileSync(join(dir, 'models', 'strays.scad'), STRAYS)
  told = []
  busy = false
  const built = await makeModel(dir, { file: 'models/strays.scad' }, make())
  if (!built.ok) throw new Error(built.text)
})
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

const ended = (o: Partial<RunEnd>): RunEnd => ({ code: 0, stdout: '', stderr: '', timedOut: false, stopped: false, refused: null, ms: 100, ...o })

/** A stand-in OpenSCAD that writes what the real one wrote for strays.scad; `fail` makes every build fail. */
function make(o: { fail?: string } = {}): MakeDeps {
  const run: Runner = async (_file, args) => {
    if (args[0] === '--version') return ended({ stderr: 'OpenSCAD version 2026.11.27\n' })
    if (o.fail) return ended({ code: 1, stderr: o.fail })
    writeFileSync(args[1], fixture(args[1].endsWith('.csg') ? 'strays.trace.csg' : args[1].endsWith('.off') ? 'strays.parts.off' : 'strays.stl'))
    return ended({})
  }
  return { run, openscad: () => 'openscad.exe', bambu: () => null, now: () => new Date('2026-11-30T16:00:00Z') }
}

const deps = (over: Partial<PartsApiDeps> = {}): PartsApiDeps => ({
  home, make: make(), now: () => new Date('2026-11-30T16:00:00Z'),
  turnBusy: () => busy, noteChange: (s, line) => { told.push([s, line]) }, ...over,
})
const design = () => readFileSync(join(dir, 'models', 'strays.scad'), 'utf8')
const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })

describe('modelPartsApi', () => {
  it('answers the parts of a built model, the path of its parts mesh, and that the design is still the one it was made from', () => {
    const r = modelPartsApi(deps(), slug, MODEL)
    expect(r.status).toBe(200)
    const body = r.body as { parts: PartsInfo; mesh: string; current: boolean }
    expect(body.mesh).toBe('models/strays/strays.parts.stl')
    expect(body.current).toBe(true)
    expect(body.parts.source).toBe('models/strays.scad')
    expect(body.parts.parts.length).toBe(7)
    expect(body.parts.disabled.map(d => d.line)).toEqual([17])
  })

  it('says the design has changed once it has', () => {
    writeFileSync(join(dir, 'models', 'strays.scad'), STRAYS + '// a note\n')
    expect((modelPartsApi(deps(), slug, MODEL).body as { current: boolean }).current).toBe(false)
  })

  it('refuses what is not the path of a built .stl, an unknown project, and a model with no parts list', () => {
    for (const bad of ['../x.stl', 'models/strays/strays.3mf', 'models/strays/strays.parts.stl', '', 7, null]) {
      expect(modelPartsApi(deps(), slug, bad), String(bad)).toEqual({ status: 400, body: { error: 'model must be the project path of a built .stl' } })
    }
    expect(modelPartsApi(deps(), 'nope', MODEL)).toEqual({ status: 404, body: { error: 'no such project' } })
    expect(modelPartsApi(deps(), 'Bad Slug', MODEL)).toEqual({ status: 400, body: { error: 'bad slug' } })
    const none = modelPartsApi(deps(), slug, 'models/other/other.stl')
    expect(none.status).toBe(404)
    expect((none.body as { error: string }).error).toMatch(/^this model has no parts list/)
  })

  it('a table this engine did not write is not used', () => {
    writeFileSync(join(dir, 'models', 'strays', 'parts.json'), JSON.stringify({ schema: 1, source: 'models/strays.txt', sourceSha256: 'x', statements: [], parts: [], disabled: [] }))
    expect(modelPartsApi(deps(), slug, MODEL)).toEqual({ status: 409, body: { error: 'the parts list of this model is not one this engine wrote; build it again' } })
    writeFileSync(join(dir, 'models', 'strays', 'parts.json'), '{ not json')
    expect(modelPartsApi(deps(), slug, MODEL)).toEqual({ status: 409, body: { error: 'the parts list of this model cannot be read; build it again' } })
  })
})

describe('switchPartApi: Remove', () => {
  it('switches the statement off with one *, writes the owner\'s intent to the model\'s notes, builds again, and tells the chat\'s next turn', async () => {
    // The owner clicked the stray cube: its own statement is line 6 (the cube is the third word of its chain).
    const r = await switchPartApi(deps(), slug, { model: MODEL, line: 6, ord: 2, on: false })
    expect(r.status).toBe(200)
    const body = r.body as { ok: boolean; on: boolean; line: number; statement: string; text: string; view: { current: boolean; parts: PartsInfo } }
    expect(body).toMatchObject({ ok: true, on: false, line: 6, statement: STRAY })
    expect(design()).toBe(STRAYS.replace(`  ${STRAY}`, `  *${STRAY}`))
    // The view that comes back is of the design as it now is.
    expect(body.view.current).toBe(true)
    expect(body.view.parts.disabled.map(d => d.line)).toEqual([6, 17])
    expect(body.text).toContain('- line 6 in faceted_box(): ' + STRAY)
    expect(readFileSync(join(dir, 'models', 'strays.notes.md'), 'utf8')).toBe(
      '# What the owner wants of this model, and has ruled out (CynCo reads this on every build)\n'
      + `- 2026-11-30: the owner removed a part in the 3D view (line 6 of models/strays.scad, in faceted_box(): ${STRAY}). Leave it out, also in a new version of this model.\n`)
    expect(told).toEqual([[slug, `removed a part in the 3D view: line 6 of models/strays.scad, in faceted_box(): ${STRAY} is now switched off with a * in front of it. models/strays.scad on disk has changed and the model was built again: Read the file before you edit it, and do not undo this.`]])
    // The design, the report and the notes are in the project's history.
    expect(git('status', '--porcelain', '--', 'models').trim()).toBe('')
    expect(git('log', '-2', '--format=%s').trim().split('\n')).toEqual(['model: the owner removed a part of models/strays.scad', 'model: build models/strays.scad'])
  })

  it('Bring it back takes the * out again: the design is exactly what it was, and the notes say both', async () => {
    await switchPartApi(deps(), slug, { model: MODEL, line: 6, ord: 2, on: false })
    const r = await switchPartApi(deps(), slug, { model: MODEL, line: 6, ord: 0, on: true })
    expect(r.status).toBe(200)
    expect(design()).toBe(STRAYS)
    expect((r.body as { view: { parts: PartsInfo } }).view.parts.disabled.map(d => d.line)).toEqual([17])
    const notes = readFileSync(join(dir, 'models', 'strays.notes.md'), 'utf8').trim().split('\n')
    expect(notes.length).toBe(3)
    expect(notes[2]).toBe(`- 2026-11-30: the owner brought back a part in the 3D view (line 6 of models/strays.scad, in faceted_box(): ${STRAY}).`)
    expect(told[1][1]).toMatch(/^brought back a part in the 3D view: line 6 of models\/strays\.scad, in faceted_box\(\): .* is on again \(its \* is gone\)\./)
  })

  it('an existing notes file is added to, never replaced', async () => {
    writeFileSync(join(dir, 'models', 'strays.notes.md'), '- two antennae, no more')
    await switchPartApi(deps(), slug, { model: MODEL, line: 6, ord: 2, on: false })
    const notes = readFileSync(join(dir, 'models', 'strays.notes.md'), 'utf8').split('\n')
    expect(notes[0]).toBe('- two antennae, no more')
    expect(notes[1]).toMatch(/^- 2026-11-30: the owner removed a part in the 3D view \(line 6 /)
  })
})

describe('switchPartApi: refusals change nothing', () => {
  const unchanged = () => { expect(design()).toBe(STRAYS); expect(existsSync(join(dir, 'models', 'strays.notes.md'))).toBe(false); expect(told).toEqual([]) }

  it('while a turn runs in that chat', async () => {
    busy = true
    const r = await switchPartApi(deps(), slug, { model: MODEL, line: 6, ord: 2, on: false })
    expect(r).toEqual({ status: 409, body: { error: 'CynCo is working in this project\'s chat and may be editing this design: press Stop or wait for the turn to end, then try again' } })
    unchanged()
  })

  it('when the design is no longer the text the view was made from', async () => {
    writeFileSync(join(dir, 'models', 'strays.scad'), STRAYS + '\n')
    const r = await switchPartApi(deps(), slug, { model: MODEL, line: 6, ord: 2, on: false })
    expect(r).toEqual({ status: 409, body: { error: 'models/strays.scad has changed since this view was built; ask CynCo to build it again, then click the part' } })
    expect(design()).toBe(STRAYS + '\n')
    expect(told).toEqual([])
  })

  it('a body that names no statement, a statement that is not there, one already off, one not off', async () => {
    for (const body of [null, {}, { model: MODEL, line: 6, ord: 2 }, { model: MODEL, line: 0, ord: 0, on: false }, { model: MODEL, line: 6.5, ord: 0, on: false }, { model: MODEL, line: 6, ord: -1, on: true }]) {
      expect(await switchPartApi(deps(), slug, body), JSON.stringify(body)).toEqual({ status: 400, body: { error: 'line, ord and on are required' } })
    }
    expect(await switchPartApi(deps(), slug, { model: '../x.stl', line: 6, ord: 0, on: false })).toEqual({ status: 400, body: { error: 'model must be the project path of a built .stl' } })
    expect(await switchPartApi(deps(), slug, { model: MODEL, line: 3, ord: 0, on: false })).toEqual({ status: 409, body: { error: 'line 3 of the design has no statement number 1' } })
    expect(await switchPartApi(deps(), slug, { model: MODEL, line: 17, ord: 0, on: false })).toEqual({ status: 409, body: { error: 'the statement at line 17 is already switched off' } })
    expect(await switchPartApi(deps(), slug, { model: MODEL, line: 6, ord: 0, on: true })).toEqual({ status: 409, body: { error: 'the statement at line 6 is not switched off' } })
    unchanged()
  })

  it('when what is left cannot be built: the design goes back as it was, and OpenSCAD\'s word is passed on', async () => {
    const r = await switchPartApi(deps({ make: make({ fail: 'ERROR: Current top level object is empty.\n' }) }), slug, { model: MODEL, line: 6, ord: 2, on: false })
    expect(r.status).toBe(409)
    expect((r.body as { error: string }).error).toMatch(/^removing it leaves a design OpenSCAD cannot build, so nothing was changed\. MakeModel: models\/strays\.scad was not built: /)
    unchanged()
  })

  it('a table that names a design outside the project is not followed', async () => {
    const outside = join(home, 'outside.scad')
    writeFileSync(outside, 'cube(1);\n')
    const table = JSON.parse(readFileSync(join(dir, 'models', 'strays', 'parts.json'), 'utf8')) as PartsInfo
    writeFileSync(join(dir, 'models', 'strays', 'parts.json'), JSON.stringify({ ...table, source: '../outside.scad' }))
    const r = await switchPartApi(deps(), slug, { model: MODEL, line: 1, ord: 0, on: false })
    expect(r).toEqual({ status: 409, body: { error: 'the design could not be read: ../outside.scad is outside this project' } })
    expect(readFileSync(outside, 'utf8')).toBe('cube(1);\n')
  })
})

describe('the routes over HTTP', () => {
  it('GET …/models/parts and POST …/models/part answer behind the inference token; anything else there is 404 or 405', async () => {
    const tokenDir = mkdtempSync(join(tmpdir(), 'cynco-parts-api-tokens-'))
    const tokens = loadOrCreateTokens(tokenDir)
    const server = new DashboardServer({
      port: 0, tokens,
      deps: { projects: { home, embed: null, embedModel: 'none', emit: () => {}, contextLength: 8192, turnBusy: () => true } },
    } as unknown as ConstructorParameters<typeof DashboardServer>[0])
    try {
      const deadline = Date.now() + 2000
      while (server.getPort() === 0 && Date.now() < deadline) await new Promise(r => setTimeout(r, 10))
      const base = `http://127.0.0.1:${server.getPort()}/api/projects/${slug}/models`
      const auth = { Authorization: `Bearer ${tokens.tokenFor('inference')!}` }
      expect((await fetch(`${base}/parts?model=${encodeURIComponent(MODEL)}`)).status).toBe(401)
      const got = await fetch(`${base}/parts?model=${encodeURIComponent(MODEL)}`, { headers: auth })
      expect(got.status).toBe(200)
      expect(((await got.json()) as { mesh: string }).mesh).toBe('models/strays/strays.parts.stl')
      // The route's deps say a turn is running: the switch is refused, which shows the body reached the handler.
      const post = await fetch(`${base}/part`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: MODEL, line: 6, ord: 2, on: false }) })
      expect(post.status).toBe(409)
      expect(((await post.json()) as { error: string }).error).toMatch(/^CynCo is working in this project's chat/)
      expect((await fetch(`${base}/parts`, { method: 'POST', headers: auth })).status).toBe(405)
      expect((await fetch(`${base}/part`, { headers: auth })).status).toBe(405)
      expect((await fetch(`${base}/other`, { headers: auth })).status).toBe(404)
      expect((await fetch(`${base}/parts/extra`, { headers: auth })).status).toBe(404)
      // The parts mesh itself goes out through the file route, as a model file.
      const mesh = await fetch(`http://127.0.0.1:${server.getPort()}/api/projects/${slug}/files/models/strays/strays.parts.stl`, { headers: auth })
      expect(mesh.status).toBe(200)
      expect((await mesh.arrayBuffer()).byteLength).toBe(84 + 146 * 50)
    } finally {
      server.stop()
      rmSync(tokenDir, { recursive: true, force: true })
    }
  })
})
