/**
 * engine/print3d/tool.ts — MakeModel, the project-chat tool that builds a
 * 3D-printable model from an OpenSCAD design in the project (or checks a mesh
 * already there) and, when asked, slices it for the owner's printer.
 *
 * The model writes and edits the design with the ordinary file tools; this
 * tool only builds what is in the file, so every change to a model is an
 * edit of its design, kept in the project history. It never talks to the
 * printer: the owner starts every print from Bambu Studio.
 */
import type { ToolImpl } from '../tools/types.js'
import { getProjectToolContext } from '../projects/tools.js'
import { projectDir } from '../projects/layout.js'
import { defaultDeps, makeModel, type MakeAsk, type MakeDeps } from './build.js'
import { MESH_DETAILS, type MeshDetail } from '../imagegen/mesh.js'
import { HEIGHT_MAX_MM, HEIGHT_MIN_MM } from './shape.js'
import { AXES, MEASURES_MAX, across, type Axis, type Measure } from './measure.js'
import { MATERIALS, QUALITIES, type Quality } from './slicer.js'

let deps: MakeDeps = defaultDeps
/** Test seam: stand-in programs (OpenSCAD, Bambu Studio). `null` puts the real ones back. */
export function setMakeModelDeps(d: MakeDeps | null): void { deps = d ?? defaultDeps }

/** The asked-for settings, checked; or why the call is refused. */
export function parseAsk(input: Record<string, unknown>): { ok: true; ask: MakeAsk } | { ok: false; reason: string } {
  const ask: MakeAsk = { file: typeof input.file === 'string' ? input.file : '' }
  const given = (k: string): boolean => input[k] !== undefined && input[k] !== null && input[k] !== ''
  // A picture to make a shape from, with how tall it is to stand; these four mean nothing for a design.
  if (given('image')) {
    if (typeof input.image !== 'string') return { ok: false, reason: 'image must be the project path of a picture' }
    if (ask.file.trim()) return { ok: false, reason: 'give file (a design or a mesh) or image (a picture to make a shape from), not both' }
    ask.image = input.image
    const h = Number(input.height)
    if (!given('height') || !Number.isFinite(h) || h < HEIGHT_MIN_MM || h > HEIGHT_MAX_MM) return { ok: false, reason: `height is required with image: how tall the model is to stand, in mm, from ${HEIGHT_MIN_MM} to ${HEIGHT_MAX_MM} (ask the owner; never guess a size)` }
    ask.height = h
    if (given('name')) ask.name = String(input.name)
    if (given('seed')) {
      const s = Number(input.seed)
      if (!Number.isSafeInteger(s) || s < 0) return { ok: false, reason: 'seed must be a whole number, 0 or more' }
      ask.seed = s
    }
    if (given('detail')) {
      const d = String(input.detail).toLowerCase()
      if (!(MESH_DETAILS as readonly string[]).includes(d)) return { ok: false, reason: `detail must be one of ${MESH_DETAILS.join(', ')}` }
      ask.detail = d as MeshDetail
    }
  } else {
    const forPicture = ['name', 'height', 'seed', 'detail'].filter(given)
    if (forPicture.length) return { ok: false, reason: `${forPicture.join(', ')} ${forPicture.length === 1 ? 'is' : 'are'} for a model made from a picture: give image, or leave ${forPicture.length === 1 ? 'it' : 'them'} out` }
  }
  const bool = (k: string): boolean | undefined | 'bad' => input[k] === undefined || input[k] === null ? undefined : typeof input[k] === 'boolean' ? input[k] as boolean : input[k] === 'true' ? true : input[k] === 'false' ? false : 'bad'
  for (const k of ['slice', 'supports', 'brim'] as const) {
    const v = bool(k)
    if (v === 'bad') return { ok: false, reason: `${k} must be true or false` }
    if (v !== undefined) ask[k] = v
  }
  if (input.material !== undefined && input.material !== null && input.material !== '') ask.material = String(input.material)
  if (input.filament !== undefined && input.filament !== null && input.filament !== '') ask.filament = String(input.filament)
  if (input.quality !== undefined && input.quality !== null && input.quality !== '') {
    const q = String(input.quality).toLowerCase()
    if (!(QUALITIES as readonly string[]).includes(q)) return { ok: false, reason: `quality must be one of ${QUALITIES.join(', ')}` }
    ask.quality = q as Quality
  }
  if (input.walls !== undefined && input.walls !== null && input.walls !== '') {
    const n = Number(input.walls)
    if (!Number.isInteger(n) || n < 1 || n > 20) return { ok: false, reason: 'walls must be a whole number from 1 to 20' }
    ask.walls = n
  }
  if (input.infill !== undefined && input.infill !== null && input.infill !== '') {
    const n = Number(input.infill)
    if (!Number.isFinite(n) || n < 0 || n > 100) return { ok: false, reason: 'infill must be a percentage from 0 to 100' }
    ask.infill = n
  }
  const slicing = ['material', 'filament', 'quality', 'supports', 'brim', 'walls', 'infill'].filter(k => (ask as Record<string, unknown>)[k] !== undefined)
  if (!ask.slice && slicing.length) return { ok: false, reason: `${slicing.join(', ')} ${slicing.length === 1 ? 'is a slice setting' : 'are slice settings'}: add slice true, or leave ${slicing.length === 1 ? 'it' : 'them'} out` }
  if (given('measure')) {
    const m = parseMeasure(input.measure)
    if (!m.ok) return m
    ask.measure = m.list
  }
  return { ok: true, ask }
}

const MEASURE_SHAPE = 'each is { "cut": "z", "at": 45 } (the outlines where the plane z = 45 cuts the model) or { "line": "z", "x": 10, "y": 20 } (where a line along z through that point passes through material; along x give y and z, along y give x and z)'

/**
 * The things to measure, checked: a list (or one alone, or a list written as text, which a model sometimes
 * sends) of cuts and lines. Every refusal says the shape, so the next call can be right.
 */
export function parseMeasure(raw: unknown): { ok: true; list: Measure[] } | { ok: false; reason: string } {
  let v = raw
  if (typeof v === 'string') {
    try { v = JSON.parse(v) } catch { return { ok: false, reason: `measure must be a list: ${MEASURE_SHAPE}` } }
  }
  const items = Array.isArray(v) ? v : [v]
  if (items.length === 0) return { ok: false, reason: `measure is empty: ${MEASURE_SHAPE}` }
  if (items.length > MEASURES_MAX) return { ok: false, reason: `measure takes at most ${MEASURES_MAX} at once (${items.length} given): ask for the rest in another call` }
  const axisOf = (x: unknown): Axis | null => (typeof x === 'string' && (AXES as readonly string[]).includes(x.trim().toLowerCase()) ? (x.trim().toLowerCase() as Axis) : null)
  const num = (x: unknown): number | null => {
    if (x === undefined || x === null || x === '') return null
    const n = Number(x)
    return Number.isFinite(n) ? n : null
  }
  const list: Measure[] = []
  for (let i = 0; i < items.length; i++) {
    const it = items[i]
    const nth = items.length > 1 ? `measure ${i + 1}` : 'measure'
    if (!it || typeof it !== 'object' || Array.isArray(it)) return { ok: false, reason: `${nth} is not a cut or a line: ${MEASURE_SHAPE}` }
    const o = it as Record<string, unknown>
    if (o.cut !== undefined && o.line !== undefined) return { ok: false, reason: `${nth} has both cut and line: give one` }
    if (o.cut !== undefined) {
      const axis = axisOf(o.cut)
      const at = num(o.at)
      if (!axis) return { ok: false, reason: `${nth}: cut must be the axis the plane is across, "x", "y" or "z"` }
      if (at === null) return { ok: false, reason: `${nth}: a cut across ${axis} needs at, the ${axis} it is taken at, in mm` }
      list.push({ cut: axis, at })
    } else if (o.line !== undefined) {
      const axis = axisOf(o.line)
      if (!axis) return { ok: false, reason: `${nth}: line must be the axis it runs along, "x", "y" or "z"` }
      const [a, b] = across(axis)
      const u = num(o[a]), w = num(o[b])
      if (u === null || w === null) return { ok: false, reason: `${nth}: a line along ${axis} needs ${a} and ${b}, the point it passes through, in mm` }
      list.push({ line: axis, through: [u, w] })
    } else {
      return { ok: false, reason: `${nth} is not a cut or a line: ${MEASURE_SHAPE}` }
    }
  }
  return { ok: true, list }
}

export const makeModelTool: ToolImpl = {
  name: 'MakeModel',
  description: 'Build a 3D-printable model in this project, from a design you write or from a picture. A shape that is not boxes and cylinders (a figure, a creature, a face, anything sculpted) is made from a picture: give image, the project path of a picture that shows the whole thing (the owner\'s photo, or one you made with a RenderUI Image; its background is cut away for you), and height in mm; the image box makes the shape (about a minute) and the result is measured, drawn and sliced like any model. It is a guess from one picture, so show the four views and ask before printing; another seed is another take. A part with dimensions is a design: write it as an OpenSCAD file under models/ first (millimetres; Z is up; the part rests on Z=0 in the orientation it prints in; a whole thing of several pieces, built to see how they meet, stands as it is used and is not sliced; the dimensions that matter as named variables at the top), then call MakeModel with its path: the engine renders it, checks it (size, closed, one piece, overhangs, plate contact, fits the Bambu Lab P2S) and draws it from four sides into models/<name>/<name>.png; a hollow or open model (a bowl, a box, a tube) also gets models/<name>/<name>-cut.png, the same views cut open with the cut material red, because four views from outside hide what is in it. With slice true it also slices it with Bambu Studio\'s P2S presets for the material you name and leaves a print-ready models/<name>/<name>.3mf with the print time and grams. A model that already exists (an .stl, or a .3mf the owner downloaded) can be given instead of a design: the result says where it is and what is in it, cut level by level (rings with their diameters, holes, rows of slots counted). Do that before you change such a model or fit a part to it: it is how you look at it, and its numbers are the ones a design that imports it works in. With measure you read any build or model yourself instead of guessing or asking the owner to measure: a cut is the outlines where a plane crosses it, a line is where a straight line passes through material (a floor\'s height, a wall\'s thickness, whether a hole goes through). The result of a design lists its parts, each with the line that made it and where it is, the separate pieces when it is more than one (where each is, which lines made it, how far it stands from the rest), what OpenSCAD itself said (a statement it ignored is why a part is missing), names any part with nothing opposite it left to right, and repeats the notes file of the model (<design>.notes.md: what the owner wants and has ruled out). Where supports would stand on the model itself (an overhang over another part of the same piece, not the plate), the answer names each place, how closed in it is and the lines over and under it: such supports fill that space and come out only where pliers reach, so split the piece instead of slicing it with supports. When the owner applied edits in the 3D view (moved, turned, stretched, copied or added parts), the answer opens with whether each one landed where they put it. To change a model, edit its .scad and call MakeModel again; to take a part away, put * in front of its statement. You never start a print: the owner prints from Bambu Studio.',
  inputSchema: {
    type: 'object',
    properties: {
      file: { type: 'string', description: 'The design\'s project path, e.g. models/wall-hook.scad (or a model that exists, e.g. models/bowl.3mf or knowledge/part.stl). Leave out when image is given' },
      measure: { type: 'array', items: { type: 'object' }, description: 'Up to 8 things to read off what was built or read, in mm and in its own coordinates: { "cut": "z", "at": 45 } is the outlines where the plane z = 45 cuts it; { "line": "z", "x": 10, "y": 20 } is where a line along z through that point passes through material. Any axis: a cut across x or y; a line along x takes y and z, along y takes x and z' },
      image: { type: 'string', description: 'Instead of file: the project path of a picture to make the shape from, e.g. knowledge/robot.png or images/<key>.png' },
      height: { type: 'number', description: 'With image: how tall the model stands, in mm (10 to 256). Ask the owner' },
      name: { type: 'string', description: 'With image: the model\'s name (its files land in models/<name>/); default the picture\'s name' },
      seed: { type: 'number', description: 'With image: another whole number for another take of the same picture; left out, the shape already made is used again' },
      detail: { type: 'string', enum: [...MESH_DETAILS], description: 'With image: how fine the surface is: draft (quick look), standard (default), fine' },
      slice: { type: 'boolean', description: 'Also slice it for the printer: print time, grams, and a print-ready .3mf (default false)' },
      material: { type: 'string', enum: Object.keys(MATERIALS), description: 'The filament, when slicing (default PLA)' },
      filament: { type: 'string', description: 'An exact Bambu Studio filament preset name instead of material, e.g. "Bambu PLA Basic @BBL P2S"' },
      quality: { type: 'string', enum: [...QUALITIES], description: 'Layer height when slicing: draft 0.24 mm, standard 0.20 mm (default), fine 0.16 mm' },
      supports: { type: 'boolean', description: 'Tree supports on (true) or off (false); default the preset\'s (off)' },
      brim: { type: 'boolean', description: 'An 8 mm brim against lifting corners (ABS/ASA, small contact); default the preset\'s' },
      walls: { type: 'number', description: 'Wall loops (the preset has 2)' },
      infill: { type: 'number', description: 'Sparse infill percentage (the preset has 15)' },
    },
    required: [],
  },
  tier: 'auto', core: false,
  execute: async (input, _cwd, signal) => {
    const ctx = getProjectToolContext()
    if (!ctx) return { output: 'MakeModel is only available inside a project chat.', isError: true }
    const parsed = parseAsk(input)
    if (!parsed.ok) return { output: `MakeModel: ${parsed.reason}`, isError: true }
    const turn = ctx.turn?.()
    const r = await makeModel(projectDir(ctx.home, ctx.slug), parsed.ask, deps, signal, turn ? { turn } : {})
    return { output: r.text, isError: !r.ok }
  },
}
