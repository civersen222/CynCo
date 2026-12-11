/**
 * engine/print3d/build.ts — one MakeModel call: a design (or a mesh) in a
 * project becomes a checked mesh, a picture from four sides and, when asked,
 * a print-ready Bambu Studio project, all under `models/` beside a report.
 *
 * Where things land: a source `models/<path>.scad` (or `.stl`) builds into
 * `models/<path>/`; a mesh anywhere else in the project into
 * `models/<its name>/`. Every name in the output path is a slug, so the
 * picture and the mesh can always be shown by the chat (the file route's
 * path rule). In the output folder: `<name>.stl`, `<name>.png`,
 * `<name>.3mf` (only after a slice), `report.json` and a `.gitignore` that
 * keeps the built files out of the project history — they are made again
 * from the design, which is committed with the report on every build, so
 * the history of a model is the history of its design.
 *
 * The model can write anywhere in the project, links included
 * (`gradeProjectCall`), so the engine never writes through anything planted:
 * every folder on the way is a real folder inside the project, OpenSCAD and
 * Bambu Studio write into a fresh folder under `.cynco/tmp/`, and each output
 * is renamed into place (a link at the target is replaced, never followed).
 */
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { appendJournal, isInside, realInside, slugify, writeBytesAtomic, writeJsonAtomic } from '../projects/layout.js'
import { commitHistory, ensureHistory } from '../projects/history.js'
import { analyzeMesh, fmt, meshPieces, meshWarnings, readStl, STL_MAX_BYTES, type Mesh, type MeshReport, type Piece, type Plate } from './mesh.js'
import { cutMesh, cutText, lineSpans, lineText, roundAxis, surveyLines, type Measure } from './measure.js'
import { buildStl, findOpenScad, OPENSCAD_MISSING, openScadVersion, referenceFault, scadPathString, type ScadMessages } from './openscad.js'
import type { MeshDetail } from '../imagegen/mesh.js'
import { PICTURE_MAX_BYTES, cutoutOf, pictureFault, registeredShapeMaker, shapeFromPicture, type ShapeMaker, type ShapeRecord } from './fromPicture.js'
import { disabledStatements, mirrorLines, partsLines } from './parts.js'
import { traceParts, type PartsTrace } from './trace.js'
import { supportsText, supportsUnder, type SupportPlace } from './supports.js'
import { checkOpenApply } from './editRecord.js'
import type { TurnStamp } from '../projects/tools.js'
import { renderCutSheet, renderSheet } from './render.js'
import { runProgram, type Runner } from './run.js'
import { BAMBU_MISSING, choosePresets, duration, findBambuStudio, plateOf, PRINTER, slice, type Quality, type SliceAsk } from './slicer.js'

/**
 * One call: a design or a mesh (`file`), or a picture to make a shape from (`image`, with the `height` in mm it is
 * to stand, and optionally the model's `name`, a `seed` for another take and the `detail` of its surface).
 * `measure`: cuts across the result and lines through it, read off its triangles (`measure.ts`).
 */
export type MakeAsk = { file: string; image?: string; name?: string; height?: number; seed?: number; detail?: MeshDetail; slice?: boolean; measure?: Measure[] } & SliceAsk

export type MakeDeps = {
  run: Runner
  openscad: () => string | null
  bambu: () => { program: string; profiles: string } | null
  now: () => Date
  /** Makes a shape from a picture on the image box (`fromPicture.ts`); absent, the one main.ts registered. */
  shape?: ShapeMaker
}

export const defaultDeps: MakeDeps = {
  run: runProgram,
  openscad: () => findOpenScad(),
  bambu: () => findBambuStudio(),
  now: () => new Date(),
  shape: registeredShapeMaker,
}

export type ModelReport = {
  schema: 1
  source: string
  sourceSha256: string
  builtAt: string
  openscad: string | null
  plate: Plate
  /** `cut`: the picture of a hollow model cut open (`renderCutSheet`), null for a model that is not hollow. */
  files: { stl: string; png: string; cut: string | null; threeMf: string | null }
  mesh: Omit<MeshReport, 'min' | 'max'> & { min: number[]; max: number[] }
  /** A model made from a picture (`fromPicture.ts`): how its shape was made; null for a design or a mesh. */
  shape: ShapeRecord | null
  /** The parts trace (`parts.ts`): how many solids have faces on the mesh and from how many statements; null when it was not traced, with why. */
  parts: { solids: number; statements: number; untraced: number } | null
  partsNote: string | null
  warnings: string[]
  /**
   * Where the slicer's supports would stand on the model rather than the plate (`supports.ts`): the mm² of overhang
   * over the model and its places. Absent from reports written before 2026-12-11.
   */
  supports?: { onModel: number; places: SupportPlace[] }
  slice: null | {
    printer: string; machine: string; process: string; filament: string; material: string; bed: string
    quality: Quality; supports: boolean | null; brim: boolean | null; walls: number | null; infill: number | null
    seconds: number; grams: number; slicer: string; warning: string
  }
  sliceError: string | null
}

export type MakeResult = { ok: boolean; text: string; report?: ModelReport }

/** A design, or a model that already exists: an STL, or a 3MF (what a model site hands out), which OpenSCAD reads into one. */
const SOURCE_EXTS = ['.scad', '.stl', '.3mf']
/** What the owner wants of a model and has ruled out, beside its design: read back on every build (F258). */
const NOTES_MAX_BYTES = 64 * 1024
const NOTES_SHOWN = 900
/**
 * How long an answer may be. The tool runner cuts a result past its cap in the middle (`capToolResult`, 4,000
 * characters on a context of 64k and more), and the answer is the model's only look at what was built: in the chat
 * of F272 the cut took the print time, the list of parts and OpenSCAD's own warning out of ten answers. So what
 * decides the next step comes first, the notes and the list of parts take what room is left, and the whole stays
 * under this.
 */
const ANSWER_BUDGET = 3600
/** How many separate pieces an answer lists, and how many characters the measurements of one call may take. */
const PIECES_SHOWN = 6
const MEASURE_BUDGET = 1800
/** With less room than this left for them, the parts are named by their count and not listed. */
const PARTS_ROOM_MIN = 700
/**
 * A model whose material is under this share of its box is hollow or open enough that four views from outside
 * hide what is in it (the washing bowl of F274 is 7 %; a solid bracket is over half): it gets a second picture,
 * cut open.
 */
const HOLLOW_SHARE = 0.35

/** The notes file of a design: `models/hook.scad` → `models/hook.notes.md`. */
export function notesPath(sourceRel: string): string {
  return sourceRel.replace(/\.[^./]+$/, '') + '.notes.md'
}

/** The project paths of the parts mesh and the parts table of a built model, from its `.stl`. */
export function partsFiles(stlRel: string): { stl: string; json: string } {
  return { stl: stlRel.replace(/\.stl$/i, '.parts.stl'), json: stlRel.slice(0, stlRel.lastIndexOf('/') + 1) + 'parts.json' }
}
const GITIGNORE = '# Written by CynCo (MakeModel): the built files are made again from the design; the report is history.\n*\n!.gitignore\n!report.json\n'

/** The project-relative output folder for a source path ("models/a/Hook.scad" → "models/a/hook"). */
export function outputFolder(sourceRel: string): string {
  const noExt = sourceRel.replace(/\.[^./]+$/, '')
  const segs = noExt.split('/').filter(Boolean)
  const kept = segs[0] === 'models' && segs.length > 1 ? segs.slice(1) : [segs[segs.length - 1] ?? 'model']
  return ['models', ...kept.map(s => slugify(s))].join('/')
}

/** Why the engine must not write into `rel` (each folder on the way a real folder inside the project), or null. */
export function folderFault(dir: string, rel: string): string | null {
  const parts = rel.split('/')
  for (let i = 1; i <= parts.length; i++) {
    const sub = parts.slice(0, i).join('/')
    const p = join(dir, sub)
    try {
      const st = lstatSync(p)
      if (st.isSymbolicLink()) return `${sub}/ in the project is a link; models are written only into real folders inside it — refused`
      if (!st.isDirectory()) return `${sub} in the project is a file, not a folder; rename it — refused`
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return null // nothing further down exists either; mkdir makes real folders
      return `${sub}/ in the project could not be checked (${code ?? (e as Error).message}) — refused`
    }
  }
  const r = realInside(dir, join(dir, rel))
  return r.inside ? null : `${rel}/ leads outside the project (${r.real}) — refused`
}

function sha256(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex') }

/** A regular file with one name, really inside the project, read under a cap; or why not. */
export function readProjectFile(dir: string, rel: string, cap: number): { ok: true; abs: string; bytes: Uint8Array } | { ok: false; reason: string } {
  const abs = resolve(dir, rel)
  if (!isInside(dir, abs)) return { ok: false, reason: `${rel} is outside this project` }
  const r = realInside(dir, abs)
  if (!r.inside) return { ok: false, reason: `${rel} leads outside this project (${r.real})` }
  let size: number
  try {
    const st = statSync(abs)
    if (!st.isFile()) return { ok: false, reason: `${rel} is not a file` }
    if (st.nlink > 1) return { ok: false, reason: `${rel} has a second name (a hard link): its content may live outside the project — refused` }
    size = st.size
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    return { ok: false, reason: code === 'ENOENT' ? `${rel} is not in this project — write the design first` : `${rel} could not be read (${code ?? (e as Error).message})` }
  }
  if (size > cap) return { ok: false, reason: `${rel} is larger than ${Math.round(cap / 1024 / 1024)} MiB` }
  return { ok: true, abs, bytes: new Uint8Array(readFileSync(abs)) }
}

/** Build one model. Never throws: every failure is a named reason in the text. */
/**
 * `opts.turn`: the chat turn this build runs in (the project tool context's stamp). With it, a build of a design
 * checks the owner's edits applied from the 3D view in this turn, and its answer opens with the verdict
 * (`checkOpenApply`, `editRecord.ts`); without it (the 3D view's own Remove) nothing is checked.
 */
export async function makeModel(dir: string, ask: MakeAsk, deps: MakeDeps = defaultDeps, signal?: AbortSignal, opts: { turn?: TurnStamp } = {}): Promise<MakeResult> {
  if (ask.image !== undefined && String(ask.image).trim()) return makeFromPicture(dir, ask, deps, signal)
  const rel = String(ask.file ?? '').trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '')
  const ext = rel.slice(rel.lastIndexOf('.')).toLowerCase()
  if (!rel) return fail('file is required: the project path of an OpenSCAD design (models/<name>.scad) or a model that exists (.stl, .3mf), or give image: a picture of the project to make a shape from')
  if (!SOURCE_EXTS.includes(ext)) return fail(`${rel} is not a design or a model: give a .scad file (write the design under models/ first), an .stl or a .3mf`)
  const source = readProjectFile(dir, rel, ext === '.scad' ? 4 * 1024 * 1024 : STL_MAX_BYTES)
  if (!source.ok) return fail(source.reason)

  const outRel = outputFolder(rel)
  const name = outRel.split('/').pop()!
  for (const f of [folderFault(dir, outRel), folderFault(dir, '.cynco/tmp')]) if (f) return fail(f)
  // One folder, one model, the other way round from `makeFromPicture`'s check: a design named like a shape made
  // from a picture would write its mesh over the shape's, which is the very file such a design imports. The frog
  // of the washing-bowl chat was a shape "frog-rider" and a design frog-rider.scad: the first build replaced the
  // shape with the frog already moved and cut, and the trace then read that file as its input (F273).
  const earlier = earlierReport(dir, outRel)
  if (earlier && earlier.shape !== null) return fail(`${outRel}/ already holds the shape made from ${earlier.shape.picture}, and building ${rel} would write its mesh over the shape's (${outRel}/${name}.stl, the file a design imports): give the ${ext === '.scad' ? 'design' : 'file'} another name, for example models/${name}-part${ext}`)
  mkdirSync(join(dir, outRel), { recursive: true })
  mkdirSync(join(dir, '.cynco', 'tmp'), { recursive: true })
  const work = mkdtempSync(join(dir, '.cynco', 'tmp', 'model-'))
  try {
    return await buildIn(dir, rel, ext, source.abs, source.bytes, outRel, name, work, ask, deps, null, signal, opts.turn)
  } catch (e) {
    console.log(`[print3d] building ${rel} threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
    return fail(`building ${rel} failed inside the engine (${e instanceof Error ? e.message : String(e)})`)
  } finally {
    try { rmSync(work, { recursive: true, force: true }) } catch (e) { console.log(`[print3d] could not remove ${work}: ${(e as Error).message}`) }
  }
}

/** The report beside a built model, as far as a later call leans on it; null when there is none to read. */
function earlierReport(dir: string, outRel: string): { source: string; shape: ShapeRecord | null } | null {
  const r = readProjectFile(dir, `${outRel}/report.json`, 1024 * 1024)
  if (!r.ok) return null
  try {
    const j = JSON.parse(Buffer.from(r.bytes).toString('utf8')) as { source?: unknown; shape?: unknown }
    if (typeof j.source !== 'string') return null
    const s = j.shape as Partial<ShapeRecord> | null | undefined
    const known = s && typeof s.pictureSha256 === 'string' && typeof s.seed === 'number' && typeof s.detail === 'string' && typeof s.host === 'string' ? (s as ShapeRecord) : null
    let shape: ShapeRecord | null = null
    if (known) {
      // The cut-out note is taken only in the shape it is written in: the report is a file the model can write.
      const { cutout: raw, ...rest } = known
      const cutout = cutoutOf(raw)
      shape = cutout ? { ...rest, cutout } : rest
    }
    return { source: j.source, shape }
  } catch (e) {
    console.log(`[print3d] ${outRel}/report.json was not read: ${e instanceof Error ? e.message : String(e)}`)
    return null
  }
}

/**
 * MakeModel with a picture: the image box makes a shape from it (`fromPicture.ts`), and the rest is the build
 * of any mesh (measured, drawn from four sides, sliced on request). The picture is the source the report names.
 */
async function makeFromPicture(dir: string, ask: MakeAsk, deps: MakeDeps, signal?: AbortSignal): Promise<MakeResult> {
  const rel = String(ask.image).trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '')
  if (String(ask.file ?? '').trim()) return fail('give file (a design or a mesh) or image (a picture to make a shape from), not both')
  if (ask.height === undefined) return fail('height is required with image: how tall the model is to stand, in mm (ask the owner; never guess a size)')
  const picture = readProjectFile(dir, rel, PICTURE_MAX_BYTES)
  if (!picture.ok) return fail(picture.reason.replace(' — write the design first', ''))
  const notPicture = pictureFault(rel, picture.bytes)
  if (notPicture) return fail(notPicture)
  const base = rel.slice(rel.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')
  const name = slugify(String(ask.name ?? '').trim() || base) || 'shape'
  const outRel = `models/${name}`
  for (const f of [folderFault(dir, outRel), folderFault(dir, '.cynco/tmp')]) if (f) return fail(f)
  const earlier = earlierReport(dir, outRel)
  // One folder, one model: a shape must not replace the built files of a design of the same name.
  if (earlier && earlier.shape === null) return fail(`${outRel}/ already holds the model built from ${earlier.source}: give this one another name (name: "…")`)
  mkdirSync(join(dir, outRel), { recursive: true })
  mkdirSync(join(dir, '.cynco', 'tmp'), { recursive: true })
  const work = mkdtempSync(join(dir, '.cynco', 'tmp', 'model-'))
  try {
    const shaped = await shapeFromPicture({
      outDir: join(dir, outRel), outRel, picture: rel, pictureBytes: picture.bytes, pictureSha256: sha256(picture.bytes), height: ask.height,
      detail: ask.detail ?? 'standard', ...(ask.seed !== undefined ? { seed: ask.seed } : {}), earlier: earlier?.shape ?? null,
      make: deps.shape ?? registeredShapeMaker, ...(signal ? { signal } : {}),
    })
    if (!shaped.ok) return fail(`no shape was made from ${rel}: ${shaped.reason}`)
    return await buildIn(dir, rel, rel.slice(rel.lastIndexOf('.')).toLowerCase(), picture.abs, picture.bytes, outRel, name, work, ask, deps, shaped, signal)
  } catch (e) {
    console.log(`[print3d] making a shape from ${rel} threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
    return fail(`making a shape from ${rel} failed inside the engine (${e instanceof Error ? e.message : String(e)})`)
  } finally {
    try { rmSync(work, { recursive: true, force: true }) } catch (e) { console.log(`[print3d] could not remove ${work}: ${(e as Error).message}`) }
  }
}

function fail(reason: string, extra = ''): MakeResult {
  return { ok: false, text: `MakeModel: ${reason}${extra ? `\n${extra}` : ''}` }
}

async function buildIn(dir: string, rel: string, ext: string, abs: string, sourceBytes: Uint8Array, outRel: string, name: string, work: string, ask: MakeAsk, deps: MakeDeps, made: { stl: Uint8Array; record: ShapeRecord; lines: string[] } | null, signal?: AbortSignal, turn?: TurnStamp): Promise<MakeResult> {
  let stlBytes: Uint8Array
  let messages: ScadMessages = { errors: [], warnings: [], echoes: [] }
  let openscadVersion: string | null = null
  let buildMs = 0
  // The engine's own copy of the mesh, in the work folder: what is measured, drawn and sliced.
  // Named after the model, since the slicer names the object in the print-ready project after its file.
  const workStl = join(work, `${name}.stl`)
  if (ext === '.scad') {
    const fault = referenceFault(abs, dir)
    if (fault) return fail(`the design was not built: ${fault}`)
    const openscad = deps.openscad()
    if (!openscad) return fail(OPENSCAD_MISSING)
    openscadVersion = await openScadVersion(openscad, deps.run)
    const built = await buildStl({ openscad, sourceAbs: abs, outStl: workStl, run: deps.run, ...(signal ? { signal } : {}) })
    messages = built.messages
    buildMs = built.ms
    if (!built.ok) return fail(`${rel} was not built: ${built.reason}`, scadLines(messages))
    stlBytes = new Uint8Array(readFileSync(workStl))
  } else if (ext === '.3mf') {
    // OpenSCAD reads it, as a design's import() will: every number of the answer is then in the coordinates a
    // design that imports the file works in (a 3MF places its objects by transforms of its own). The one-line
    // design is the engine's, in its work folder, and names the file by its whole path, checked above.
    const openscad = deps.openscad()
    if (!openscad) return fail(OPENSCAD_MISSING)
    openscadVersion = await openScadVersion(openscad, deps.run)
    const reader = join(work, 'read-3mf.scad')
    writeFileSync(reader, `import("${scadPathString(abs)}");\n`, { encoding: 'utf8', flag: 'wx' })
    const built = await buildStl({ openscad, sourceAbs: reader, outStl: workStl, run: deps.run, ...(signal ? { signal } : {}) })
    messages = built.messages
    buildMs = built.ms
    if (!built.ok) return fail(`${rel} was not read: ${built.reason}`, scadLines(messages))
    stlBytes = new Uint8Array(readFileSync(workStl))
  } else {
    // A mesh of the project as it is, or the shape just made from a picture.
    stlBytes = made ? made.stl : sourceBytes
    writeFileSync(workStl, stlBytes, { flag: 'wx' })
  }

  const read = readStl(stlBytes)
  if (!read.ok) return fail(`${ext === '.scad' ? 'OpenSCAD\'s output' : rel} could not be read as a mesh: ${read.reason}`, scadLines(messages))
  const bambu = deps.bambu()
  const plate = plateOf(bambu?.profiles ?? null)
  const mesh = analyzeMesh(read.mesh, plate)
  const warnings = meshWarnings(mesh, plate)
  const png = renderSheet(read.mesh, { title: name.replace(/-/g, ' ') })

  const files = { stl: `${outRel}/${name}.stl`, png: `${outRel}/${name}.png`, cut: null as string | null, threeMf: null as string | null }
  // The print-ready file of the last slice is still right when this build made the very mesh it was sliced from: a
  // build only to measure must not throw away a slice (F325: print-rear.3mf went that way).
  const lastSlice = sameMeshSlice(dir, files.stl, stlBytes, `${outRel}/report.json`, `${outRel}/${name}.3mf`)
  writeBytesAtomic(join(dir, files.stl), stlBytes)
  writeBytesAtomic(join(dir, files.png), png)
  // Cut open, when four views from outside would hide what is in it: through the axis it is turned about, when it
  // has one, at the height of the middle of its material. A picture left from an earlier, solid version goes.
  const boxVolume = mesh.size[0] * mesh.size[1] * mesh.size[2]
  const cutRel = `${outRel}/${name}-cut.png`
  let cutAt: [number, number, number] | null = null
  if (boxVolume > 0 && mesh.volume > 0 && mesh.volume < HOLLOW_SHARE * boxVolume) {
    const axis = roundAxis(read.mesh, mesh.min, mesh.max)
    cutAt = [axis ? axis[0] : mesh.centre[0], axis ? axis[1] : mesh.centre[1], mesh.centre[2]]
    writeBytesAtomic(join(dir, cutRel), renderCutSheet(read.mesh, cutAt, { title: name.replace(/-/g, ' ') }))
    files.cut = cutRel
  } else {
    removeStale(join(dir, cutRel))
  }
  writeIgnore(join(dir, outRel, '.gitignore'))

  // Which statement made which faces (F258): for the model's parts list and the 3D view's clicks. Best effort:
  // a design that cannot be traced is still built, and the files of an earlier trace go so nothing stale is shown.
  const partsAt = partsFiles(files.stl)
  const sourceText = ext === '.scad' ? Buffer.from(sourceBytes).toString('utf8') : ''
  let trace: PartsTrace = { ok: false, reason: 'a mesh has no design to trace', ms: 0 }
  if (ext === '.scad') {
    const traceDir = join(work, 'parts')
    mkdirSync(traceDir)
    try {
      trace = await traceParts({
        openscad: deps.openscad()!, sourceAbs: abs, sourceRel: rel, sourceText, sourceSha256: sha256(sourceBytes), work: traceDir,
        built: { min: mesh.min, max: mesh.max, volume: mesh.volume }, run: deps.run, ...(signal ? { signal } : {}),
      })
    } catch (e) {
      console.log(`[print3d] tracing the parts of ${rel} threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
      trace = { ok: false, reason: `the trace failed inside the engine (${e instanceof Error ? e.message : String(e)})`, ms: 0 }
    }
  }
  if (trace.ok) {
    writeBytesAtomic(join(dir, partsAt.stl), trace.stl)
    writeJsonAtomic(join(dir, partsAt.json), trace.info)
  } else {
    removeStale(join(dir, partsAt.stl))
    removeStale(join(dir, partsAt.json))
  }

  // Where supports would stand on the model itself, in a space between two of its surfaces (2026-12-11, the skee-ball
  // head): read off the traced mesh when there is one, so each place can name the lines over it and under it.
  const supports = trace.ok
    ? supportsUnder({ tris: trace.faces.triangles, count: trace.faces.ids.length }, mesh.min[2], trace.faces.ids)
    : supportsUnder(read.mesh, mesh.min[2])
  const partName = (id: number): string | null => {
    if (!trace.ok) return null
    const p = trace.info.parts.find(q => q.id === id)
    const st = p ? (p.own !== null ? trace.info.statements[p.own] : p.within.length ? trace.info.statements[p.within[p.within.length - 1]] : null) : null
    return st ? `line ${st.line}${st.module ? ` in ${st.module}()` : ''}` : null
  }
  const supportLines = supportsText(supports, partName)
  if (supportLines.length) {
    const at = warnings.findIndex(w => w.includes('hangs over air'))
    warnings.splice(at < 0 ? warnings.length : at + 1, 0, `${fmt(supports.onModel / 100)} cm² of that overhang is over the model itself: supports there would stand on the model (Supports on the model, below)`)
  }

  // The slice, when asked; otherwise a print-ready file left from an older version of the design goes.
  const threeMfRel = `${outRel}/${name}.3mf`
  let sliceLine = ''
  let sliceError: string | null = null
  let sliced: ModelReport['slice'] = null
  if (ask.slice) {
    const r = await sliceInto(dir, work, workStl, threeMfRel, mesh.fitsPlate, plate, ask, deps, bambu, signal)
    if (r.ok) { sliced = r.slice; files.threeMf = threeMfRel; sliceLine = r.line } else { sliceError = r.reason; sliceLine = `NOT SLICED: ${r.reason}` }
  }
  if (!ask.slice && lastSlice) {
    sliced = lastSlice; files.threeMf = threeMfRel
    sliceLine = `The print-ready ${threeMfRel} is kept: the mesh is the one it was sliced from (about ${duration(lastSlice.seconds)} and ${lastSlice.grams.toFixed(1)} g).`
  }
  // Bambu Studio's own word that layers would start on nothing: not a print to hand over (F325).
  const floating = sliced ? FLOATING.exec(sliced.warning) : null
  if (floating) sliceLine += `\nNOT PRINT-READY: Bambu Studio says part of it starts on nothing (floating ${floating[1].toLowerCase()}): those layers are laid in mid-air and fail. Do not hand this file over. Change the design so nothing there overhangs — run the part down to what is under it, or put a 45° wedge under it — or split the piece, then slice again; supports are for overhangs over the plate (Supports on the model says where they would stand on the model).`
  if (!files.threeMf && removeStale(join(dir, threeMfRel))) sliceLine += `${sliceLine ? '\n' : ''}The print-ready ${threeMfRel} from an earlier version was removed: it no longer matches the design${ask.slice ? '' : ' (slice again with slice true)'}.`

  const report: ModelReport = {
    schema: 1, source: rel, sourceSha256: sha256(sourceBytes), builtAt: deps.now().toISOString(), openscad: openscadVersion, plate, files,
    mesh: {
      ...mesh, min: mesh.min.map(round), max: mesh.max.map(round), size: mesh.size.map(round) as [number, number, number], volume: round(mesh.volume), area: round(mesh.area), overhangArea: round(mesh.overhangArea), contactArea: round(mesh.contactArea),
      pieces: mesh.pieces.map(p => ({ triangles: p.triangles, min: p.min.map(round) as [number, number, number], max: p.max.map(round) as [number, number, number] })),
    },
    shape: made ? made.record : null,
    parts: trace.ok ? { solids: trace.info.parts.length, statements: trace.info.statements.length, untraced: trace.info.untraced } : null,
    partsNote: trace.ok || ext !== '.scad' ? null : trace.reason,
    warnings,
    supports: { onModel: round(supports.onModel), places: supports.places.map(p => ({ ...p, area: round(p.area), min: p.min.map(round) as [number, number], max: p.max.map(round) as [number, number], over: p.over.map(round) as [number, number], under: p.under.map(round) as [number, number] })) },
    slice: sliced, sliceError,
  }
  writeJsonAtomic(join(dir, outRel, 'report.json'), report)
  // The owner's edits from the 3D view, when this turn applied them: judged against this build, first in the answer.
  const editLines = ext === '.scad' && trace.ok && turn
    ? checkOpenApply(dir, files.stl, trace.info, { watertight: mesh.watertight, insideOut: mesh.insideOut, shells: mesh.shells, overhangArea: mesh.overhangArea, contactArea: mesh.contactArea, fitsPlate: mesh.fitsPlate }, turn)
    : []

  appendJournal(dir, 'model.built', `${rel} → ${outRel}/ (${fmt(mesh.size[0])} × ${fmt(mesh.size[1])} × ${fmt(mesh.size[2])} mm${sliced ? `, sliced ${sliced.material} ${duration(sliced.seconds)} ${sliced.grams.toFixed(1)} g` : ''})`)
  await ensureHistory(dir)
  const notes = ext === '.scad' ? readNotes(dir, rel) : null
  const commitPaths = [`${outRel}/report.json`, `${outRel}/.gitignore`, 'journal.md', ...(ext === '.scad' ? [rel] : []), ...(notes?.text != null ? [notes.rel] : [])]
  const committed = await commitHistory(dir, commitPaths, `model: build ${rel}`)

  // The answer, what decides the next step first (`ANSWER_BUDGET`): what was built and where it sits, the checks,
  // the slice, what OpenSCAD itself said (a statement it ignored is why a part is missing), the warnings, the
  // separate pieces, what was asked to be measured and, for a model nobody wrote, what is in it. Then the owner's
  // notes and the list of parts in the room that is left, and last the files and how to show them.
  const isDesign = ext === '.scad'
  const importAs = rel.startsWith('models/') && !rel.slice('models/'.length).includes('/') ? rel.slice('models/'.length) : null
  const top = [
    ...editLines,
    ...(isDesign ? [`Built ${rel} with OpenSCAD ${openscadVersion} in ${(buildMs / 1000).toFixed(1)} s.`]
      : made ? [...made.lines, `To change it (a flat base, a peg, a hole), write a design in models/ that starts from import("${name}/${name}.stl") and build that.`]
        : [`Read ${rel}${ext === '.3mf' ? ` with OpenSCAD ${openscadVersion}` : ''} (a model that exists; to change it or fit a part to it, write a design that imports it${importAs ? `, import("${importAs}") from a design in models/,` : ''} and build that: the numbers here are in the coordinates such a design works in).`]),
    `Size ${fmt(mesh.size[0])} × ${fmt(mesh.size[1])} × ${fmt(mesh.size[2])} mm (X × Y × Z) at ${whereBox(mesh)} · volume ${fmt(mesh.volume / 1000)} cm³ · ${mesh.triangles.toLocaleString('en-US')} triangles · ${mesh.fitsPlate ? 'fits' : 'does NOT fit'} the ${plate.name} (${plate.x} × ${plate.y} × ${plate.z} mm).`,
    `Checks: ${mesh.watertight ? 'closed' : 'NOT closed'}, ${mesh.shells === 1 ? 'one piece' : `${mesh.shells} pieces`}, plate contact ${fmt(mesh.contactArea / 100)} cm², ${mesh.overhangArea > 0 ? `${fmt(mesh.overhangArea / 100)} cm² of overhang past 45°` : 'no overhang past 45°'}.`,
    ...(sliceLine ? [sliceLine] : []),
    ...(scadLines(messages) ? [scadLines(messages)] : []),
    ...(warnings.length ? ['Warnings:', ...warnings.map(w => `- ${w}`)] : []),
    ...supportLines,
    ...(files.cut && cutAt ? [`It is hollow or open (material is ${Math.max(1, Math.round((100 * mesh.volume) / boxVolume))} % of its box), so the four views show mostly its outside: ${files.cut} is the same four views cut open at ${whereCut(cutAt)}, with the cut material red. Show that picture too when what is inside matters.`] : []),
    ...piecesText(mesh, trace),
    ...(ask.measure?.length ? measureText(read.mesh, ask.measure, mesh) : []),
    ...(!isDesign && !made ? [...surveyLines(read.mesh, mesh.min, mesh.max), `For another height, or a line straight through it, give measure with this file (a cut: { "cut": "z", "at": 45 }; a line: { "line": "z", "x": 10, "y": 20 }).`] : []),
  ]
  const foot = [
    `Files: ${files.png} (four views), ${files.cut ? `${files.cut} (cut open), ` : ''}${files.stl} (mesh)${files.threeMf ? `, ${files.threeMf} (print-ready: the owner opens it in Bambu Studio and presses Print)` : ''}.`,
    // The owner opens these outside the chat: the whole path, as this PC writes it.
    `On this PC: ${resolve(dir, outRel)}${files.threeMf ? ` — the print-ready file is ${resolve(dir, files.threeMf)}` : ''}. Give the owner these whole paths when they ask where a file is.`,
    `Show it with RenderUI: an Image with src "${files.png}"${files.cut ? `, an Image with src "${files.cut}"` : ''} and a Model3D with src "${files.stl}"${files.threeMf ? ` and download "${files.threeMf}"` : ''}.${trace.ok ? ' In the 3D view the owner can click a part to see its line, remove it or bring it back.' : ''} You never start a print: the owner does, from Bambu Studio.`,
    ...(committed.ok ? [] : [`(The project history did not record this build: ${committed.reason})`]),
  ]
  const length = (lines: string[]): number => lines.reduce((n, l) => n + l.length + 1, 0)
  const room = ANSWER_BUDGET - length(top) - length(foot)
  const notesLines = notes ? [notesText(notes, Math.max(200, Math.min(NOTES_SHOWN, Math.floor(room / 2))), room < 900)] : []
  const partsLinesShown = isDesign ? partsText(rel, trace, sourceText, room - length(notesLines), mesh.shells) : []
  const text = [...top, ...notesLines, ...partsLinesShown, ...foot].join('\n')
  const ok = sliceError === null && !floating
  const head = sliceError !== null ? 'MakeModel: the model was built but not sliced.' : 'MakeModel: the model was sliced, but Bambu Studio says part of it would print in mid-air: it is NOT print-ready.'
  return { ok, text: ok ? text : `${head}\n${text}`, report }
}

async function sliceInto(dir: string, work: string, stlAbs: string, threeMfRel: string, fits: boolean, plate: Plate, ask: MakeAsk, deps: MakeDeps, bambu: { program: string; profiles: string } | null, signal?: AbortSignal): Promise<{ ok: true; slice: NonNullable<ModelReport['slice']>; line: string } | { ok: false; reason: string }> {
  if (!fits) return { ok: false, reason: `it does not fit the ${plate.name} build volume` }
  if (!bambu) return { ok: false, reason: BAMBU_MISSING }
  const chosen = choosePresets(bambu.profiles, ask)
  if (!chosen.ok) return { ok: false, reason: chosen.reason }
  const sliceDir = join(work, 'slice')
  mkdirSync(sliceDir)
  const r = await slice({ program: bambu.program, stl: stlAbs, workDir: sliceDir, choice: chosen.choice, ask, run: deps.run, ...(signal ? { signal } : {}), write: (p, t) => writeFileSync(p, t, { encoding: 'utf8', flag: 'wx' }) })
  if (!r.ok) return { ok: false, reason: r.reason }
  renameSync(join(sliceDir, 'sliced.3mf'), join(dir, threeMfRel))
  const c = chosen.choice
  const e = r.estimate
  const s: NonNullable<ModelReport['slice']> = {
    printer: PRINTER.name, machine: c.machine, process: c.process, filament: c.filament, material: c.material, bed: c.bed,
    quality: ask.quality ?? 'standard', supports: ask.supports ?? null, brim: ask.brim ?? null, walls: ask.walls ?? null, infill: ask.infill ?? null,
    seconds: Math.round(e.seconds), grams: round(e.grams), slicer: e.version, warning: e.warning,
  }
  const settings = [
    ask.supports === undefined ? 'supports as the preset (off)' : ask.supports ? 'tree supports' : 'no supports',
    ...(ask.brim === undefined ? [] : [ask.brim ? 'brim 8 mm' : 'no brim']),
    ...(ask.walls === undefined ? [] : [`${ask.walls} walls`]),
    ...(ask.infill === undefined ? [] : [`${ask.infill}% infill`]),
  ]
  const line = `Sliced for the ${c.machine} with ${c.filament}, ${c.process}, ${c.bed}, ${settings.join(', ')}: about ${duration(e.seconds)} and ${e.grams.toFixed(1)} g of ${c.material}${e.version ? ` (Bambu Studio ${e.version})` : ''}.${e.warning ? ` Bambu Studio warns: ${e.warning}` : ''}`
  return { ok: true, slice: s, line }
}

const tenth = (n: number): string => { const r = Math.round(n * 10) / 10; return (r === 0 ? 0 : r).toString() }
/** Where a cut is taken: `x 137.8 y 118.3 z 55.8`. */
function whereCut(at: number[]): string { return `x ${tenth(at[0])} y ${tenth(at[1])} z ${tenth(at[2])}` }

/** Where a box is, in the words the parts list uses: `x 0..60 y 0..30 z 0..45`. */
function whereBox(b: { min: number[]; max: number[] }): string {
  return `x ${tenth(b.min[0])}..${tenth(b.max[0])} y ${tenth(b.min[1])}..${tenth(b.max[1])} z ${tenth(b.min[2])}..${tenth(b.max[2])}`
}

/**
 * The separate pieces of a build that is more than one: where each is, which lines of the design have faces on
 * it, and how far it stands from the biggest. "It is 4 separate pieces" alone sent the chat of F272 to write its
 * own program six times to learn that three feet stood 10 mm under the body.
 */
function piecesText(mesh: MeshReport, trace: PartsTrace): string[] {
  if (mesh.shells < 2) return []
  // The traced mesh is the same solid with a part's number on every face: its pieces say which lines made each.
  const linesOf = new Map<Piece, number[]>()
  if (trace.ok) {
    const lineOfPart = new Map<number, number>()
    for (const p of trace.info.parts) if (p.own !== null) lineOfPart.set(p.id, trace.info.statements[p.own].line)
    const traced = meshPieces({ tris: trace.faces.triangles, count: trace.faces.ids.length }, trace.faces.ids)
    const taken = new Set<number>()
    for (const piece of mesh.pieces) {
      const at = traced.findIndex((t, i) => !taken.has(i) && [0, 1, 2].every(a => Math.abs(t.min[a] - piece.min[a]) <= 0.02 && Math.abs(t.max[a] - piece.max[a]) <= 0.02))
      if (at < 0) continue
      taken.add(at)
      const lines = [...new Set(traced[at].tags.map(id => lineOfPart.get(id)).filter((l): l is number => l !== undefined))].sort((a, b) => a - b)
      if (lines.length) linesOf.set(piece, lines)
    }
  }
  const big = mesh.pieces[0]
  const apart = (p: Piece): string => {
    let best = 0, axis = -1, low = false
    for (let a = 0; a < 3; a++) {
      const under = big.min[a] - p.max[a], over = p.min[a] - big.max[a]
      if (under > best) { best = under; axis = a; low = true }
      if (over > best) { best = over; axis = a; low = false }
    }
    if (axis < 0) { within = true; return 'within piece 1\'s box' }
    const side = axis === 2 ? (low ? 'under it' : 'over it') : `on its ${low ? '-' : '+'}${'xy'[axis]} side`
    return `${tenth(best)} mm clear of piece 1 along ${'xyz'[axis]} (${side})`
  }
  let within = false
  const shown = mesh.pieces.slice(0, PIECES_SHOWN)
  const list = shown.map((p, i) => {
    const lines = linesOf.get(p)
    const made = lines ? ` — made by line${lines.length === 1 ? '' : 's'} ${lines.slice(0, 8).join(', ')}${lines.length > 8 ? ', …' : ''}` : ''
    return `- ${i + 1}: ${whereBox(p)} (${p.triangles.toLocaleString('en-US')} triangles)${made}${i > 0 ? `; ${apart(p)}` : ''}`
  })
  return [
    `Pieces (${mesh.shells} that share no corner, largest first):`,
    ...list,
    ...(mesh.shells > shown.length ? [`- … and ${mesh.shells - shown.length} smaller piece${mesh.shells - shown.length === 1 ? '' : 's'}`] : []),
    ...(within ? ['A piece within piece 1\'s box stands inside or against it without sharing a corner: a gap too small to see, or they meet only along an edge.'] : []),
  ]
}

/** What the call asked to have measured: each cut and each line read off the built mesh, inside `MEASURE_BUDGET`. */
function measureText(m: Mesh, asks: Measure[], mesh: MeshReport): string[] {
  const out = ['Measured on this build (mm, in its own coordinates):']
  let used = 0
  for (let i = 0; i < asks.length; i++) {
    const a = asks[i]
    let lines: string[]
    if ('cut' in a) {
      const k = 'xyz'.indexOf(a.cut)
      lines = cutText(cutMesh(m, a.cut, a.at), asks.length > 2 ? 4 : 6)
      if (lines.length === 1) lines[0] += ` (The model runs from ${a.cut} ${tenth(mesh.min[k])} to ${tenth(mesh.max[k])}.)`
    } else {
      lines = [lineText(a.line, a.through[0], a.through[1], lineSpans(m, a.line, a.through[0], a.through[1]))]
    }
    const size = lines.reduce((n, l) => n + l.length + 1, 0)
    if (used + size > MEASURE_BUDGET && i > 0) { out.push(`(${asks.length - i} more not shown, to keep this short: ask for ${asks.length - i === 1 ? 'it' : 'them'} in another call.)`); break }
    out.push(...lines)
    used += size
  }
  return out
}

/** The parts of the result: the list with each statement's line, the left/right check, and what is switched off. */
function partsText(rel: string, trace: PartsTrace, sourceText: string, budget: number, pieces: number): string[] {
  const off = disabledStatements(sourceText)
  const offLines = off.length
    ? [`Switched off with * (removed by the owner in the 3D view, or by you; leave them off unless the owner asks for them back):`, ...off.slice(0, 12).map(d => `- line ${d.line}${d.module ? ` in ${d.module}()` : ''}: ${d.text}`), ...(off.length > 12 ? [`- … and ${off.length - 12} more`] : [])]
    : []
  // The build stands without a trace: only the list by line and the clicks are missing (the chat of F272 read "not traced" as "the picture is not of the mesh that was built").
  if (!trace.ok) return [`Parts were not listed by line (${trace.reason}). The mesh, its checks and its picture are the real build all the same; only this list and the clicks in the 3D view are missing.`, ...offLines]
  const { info } = trace
  // "Parts: 123 solids" was read as 123 loose pieces, under "Checks: closed, one piece" (the replay of F272; F274):
  // the line says what it counts, and how many pieces the build is.
  const count = `what each statement of ${rel} drew, ${info.parts.length} shape${info.parts.length === 1 ? '' : 's'} from ${info.statements.length} statement${info.statements.length === 1 ? '' : 's'}; not a count of loose pieces: the build is ${pieces === 1 ? 'one piece' : `${pieces} pieces, listed above`}`
  // An answer already long with pieces and measurements names the parts by their count only: the list is one build away.
  if (budget < PARTS_ROOM_MIN) return [`Parts by line (${count}) are not listed in this long answer: Read ${outputFolder(rel)}/parts.json for them.`, ...offLines]
  return [
    `Parts by line (${count}). x/y/z are where each one's faces are, in mm. To take a part away put * in front of its statement (or the owner removes it in the 3D view), then build again.`,
    ...partsLines(info, Math.max(200, budget - 500)),
    ...mirrorLines(info, trace.solids),
    ...offLines,
  ]
}

/** The notes beside a design: its text, or null text when there is none yet. Null when the file cannot be read as a project file. */
function readNotes(dir: string, sourceRel: string): { rel: string; text: string | null } | null {
  const rel = notesPath(sourceRel)
  const r = readProjectFile(dir, rel, NOTES_MAX_BYTES)
  if (!r.ok) {
    if (/is not in this project/.test(r.reason)) return { rel, text: null }
    console.log(`[print3d] the notes file was not read: ${r.reason}`)
    return null
  }
  return { rel, text: Buffer.from(r.bytes).toString('utf8').trim() }
}

/** The notes for the answer: the first `shown` characters, and how many more there are; `brief` when the answer has little room left. */
function notesText(notes: { rel: string; text: string | null }, shown: number, brief: boolean): string {
  if (notes.text === null || notes.text === '') {
    if (brief) return `No notes for this model yet (${notes.rel}: what the owner wants of it and rules out, one line each).`
    return `No notes for this model yet. When the owner says what they want of it or rules something out, write it to ${notes.rel} (one line each, in their words): it is read back here on every build and outlives the chat.`
  }
  const cut = Math.max(0, notes.text.length - shown)
  return `The owner's notes for this model (${notes.rel}; keep it current, one line each):\n${notes.text.slice(0, shown)}${cut ? `\n… (${cut} more characters: Read the file for the rest, and shorten it)` : ''}`
}

/** Remove a derived file if it is there; a link is removed itself, never followed. True when one went. */
/** Bambu Studio's warning that a slice has layers on nothing: "has floating regions", "has floating cantilever". */
const FLOATING = /floating (regions?|cantilevers?)/i

/**
 * The slice of the last build, when the mesh just built is byte for byte the one it was sliced from and its
 * print-ready file is still a file there; else null. The report is a file the model can write: its slice is taken
 * only in its own shape.
 */
function sameMeshSlice(dir: string, stlRel: string, stlBytes: Uint8Array, reportRel: string, threeMfRel: string): ModelReport['slice'] {
  try {
    if (!lstatSync(join(dir, stlRel)).isFile() || !lstatSync(join(dir, threeMfRel)).isFile()) return null
    if (Buffer.compare(readFileSync(join(dir, stlRel)), Buffer.from(stlBytes)) !== 0) return null
    const last = JSON.parse(readFileSync(join(dir, reportRel), 'utf8')) as Partial<ModelReport>
    const s = last.slice
    if (last.files?.threeMf !== threeMfRel || !s || typeof s !== 'object') return null
    if (!Number.isFinite(s.seconds) || !Number.isFinite(s.grams) || typeof s.warning !== 'string' || typeof s.material !== 'string') return null
    return s
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.log(`[print3d] the last slice of ${stlRel} could not be read back: ${(e as Error).message}`)
    return null
  }
}

function removeStale(path: string): boolean {
  try {
    const st = lstatSync(path)
    if (st.isDirectory()) return false
    unlinkSync(path)
    return true
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code !== 'ENOENT') console.log(`[print3d] could not remove ${path}: ${(e as Error).message}`)
    return false
  }
}

function writeIgnore(path: string): void {
  try {
    const st = lstatSync(path)
    if (st.isFile() && readFileSync(path, 'utf8') === GITIGNORE) return
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.log(`[print3d] checking ${path} failed: ${(e as Error).message}`)
  }
  writeBytesAtomic(path, new TextEncoder().encode(GITIGNORE))
}

function scadLines(m: ScadMessages): string {
  const lines = [...m.errors, ...m.warnings, ...m.echoes]
  return lines.length ? `OpenSCAD said:\n${lines.map(l => `  ${l}`).join('\n')}` : ''
}

function round(n: number): number { return Math.round(n * 100) / 100 }
