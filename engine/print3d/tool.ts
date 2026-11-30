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
  return { ok: true, ask }
}

export const makeModelTool: ToolImpl = {
  name: 'MakeModel',
  description: 'Build a 3D-printable model in this project, from a design you write or from a picture. A shape that is not boxes and cylinders (a figure, a creature, a face, anything sculpted) is made from a picture: give image, the project path of a picture that shows the whole thing (the owner\'s photo, or one you made with a RenderUI Image; its background is cut away for you), and height in mm; the image box makes the shape (about a minute) and the result is measured, drawn and sliced like any model. It is a guess from one picture, so show the four views and ask before printing; another seed is another take. A part with dimensions is a design: write it as an OpenSCAD file under models/ first (millimetres; Z is up; the part rests on Z=0 in the orientation it prints in; the dimensions that matter as named variables at the top), then call MakeModel with its path: the engine renders it, checks it (size, closed, one piece, overhangs, plate contact, fits the Bambu Lab P2S) and draws it from four sides into models/<name>/<name>.png. With slice true it also slices it with Bambu Studio\'s P2S presets for the material you name and leaves a print-ready models/<name>/<name>.3mf with the print time and grams. An .stl in the project can be given instead of a design. The result lists the parts of the model, each with the line of the design that made it and where it is, names any part with nothing opposite it left to right, and repeats the notes file of the model (<design>.notes.md: what the owner wants and has ruled out). To change a model, edit its .scad and call MakeModel again; to take a part away, put * in front of its statement. You never start a print: the owner prints from Bambu Studio.',
  inputSchema: {
    type: 'object',
    properties: {
      file: { type: 'string', description: 'The design\'s project path, e.g. models/wall-hook.scad (or a mesh, e.g. knowledge/part.stl). Leave out when image is given' },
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
    const r = await makeModel(projectDir(ctx.home, ctx.slug), parsed.ask, deps, signal)
    return { output: r.text, isError: !r.ok }
  },
}
