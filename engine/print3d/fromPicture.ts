/**
 * engine/print3d/fromPicture.ts — MakeModel with a picture instead of a
 * design: the image box makes a shape from it (`engine/imagegen/mesh.ts`,
 * Hunyuan3D 2.1), and this turns the shape into a mesh to print
 * (`glb.ts`, `shape.ts`). The owner's ask of 2026-11-30, after F258: the
 * robot they wanted was a painted figure, and no number of boxes written by
 * hand is one.
 *
 * The picture is a file of the project, read through the same checks as a
 * design. The shape as the box sent it is kept beside the built files
 * (`shape.glb`, a built file like the STL: never in the history), and the
 * report records the picture's hash, the seed and the detail it was made
 * with: asking for the same picture again (another height, a slice) uses the
 * shape already made instead of the GPU, and a shape made with a random seed
 * is not replaced by a different one behind the owner's back. Another seed
 * is another take.
 *
 * The box cuts the thing out of the picture before the shape model looks
 * (`engine/imagegen/cutout.ts`, F260: a table or a shadow in the picture
 * otherwise comes back as a slab under the shape). The picture the model was
 * shown is kept beside the shape as `shape-input.png`, so a shape that is
 * missing a part can be told from a cut-out that lost it, and the record
 * says what the cut-out found. A shape whose record has no cut-out was made
 * before there was one and is made again.
 *
 * The box sends two meshes of the shape: its surface, and the grid mesh that
 * says where the surface really crosses (`surface.ts`, F262: the box's
 * mesher adds faces where it does not, and a mesh with them fails the closed
 * check). Both are kept (`shape.glb`, `shape-grid.glb`), so the shape already
 * made is cleaned the same way when it is used again. When the grid mesh is
 * missing or does not fit, the mesh is built as it was sent and the answer
 * says so.
 */
import { randomInt } from 'node:crypto'
import { lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { CutoutNote, MeshDetail, MeshResult } from '../imagegen/mesh.js'
import { writeBytesAtomic } from '../projects/layout.js'
import { readGlb } from './glb.js'
import { writeStl } from './mesh.js'
import { printableShape } from './shape.js'
import { crossedSurface } from './surface.js'

export type ShapeMaker = (ask: { image: Uint8Array; imageName: string; seed: number; detail: MeshDetail; signal?: AbortSignal }) => Promise<MeshResult>

const NO_MAKER: ShapeMaker = async () => ({ ok: false, reason: 'this engine has no image box to make a shape on (LOCALCODE_COMFYUI_URL is not set)' })
let maker: ShapeMaker = NO_MAKER
/** main.ts hands the image service's `makeMesh` in; null takes it out again (tests). */
export function setShapeMaker(fn: ShapeMaker | null): void { maker = fn ?? NO_MAKER }
export const registeredShapeMaker: ShapeMaker = ask => maker(ask)

/** How a shape was made: what the report keeps, and what a later call compares. */
export type ShapeRecord = {
  picture: string
  pictureSha256: string
  seed: number
  detail: MeshDetail
  /** The model that made it, and where. */
  model: string
  host: string
  /** Seconds on the image box; 0 for a shape used again. */
  seconds: number
  height: number
  triangles: number
  crumbs: { pieces: number; triangles: number }
  /** What the cut-out found in the picture; absent on a shape made before the picture was cut out (F260). */
  cutout?: CutoutNote
  /** Triangles of the box's mesh left out because the surface does not cross there (F262); absent when the mesh was built as sent. */
  extraTriangles?: number
}

export type Shaped =
  | { ok: true; stl: Uint8Array; record: ShapeRecord; lines: string[] }
  | { ok: false; reason: string }

/** A record's cut-out note as far as it can be trusted (the report is a file the model can write): a share from 0 to 1 and edges by their four names; undefined for anything else. */
export function cutoutOf(v: unknown): CutoutNote | undefined {
  if (typeof v !== 'object' || v === null) return undefined
  const c = v as { share?: unknown; touches?: unknown }
  if (typeof c.share !== 'number' || !(c.share >= 0 && c.share <= 1)) return undefined
  const touches = (Array.isArray(c.touches) ? c.touches : []).filter((e): e is CutoutNote['touches'][number] => e === 'left' || e === 'right' || e === 'top' || e === 'bottom')
  return { share: c.share, touches: [...new Set(touches)] }
}

/**
 * The most triangles a shape may have: under what the 3D view's file route serves as an STL (64 MiB, about 1.34
 * million). The box's finest grid is chosen to stay under it (`OCTREE` in `engine/imagegen/mesh.ts`: F261, the
 * first one did not, for a plain cube).
 */
export const SHAPE_MAX_TRIANGLES = 1_200_000
const PICTURE_EXTS = ['.png', '.jpg', '.jpeg', '.webp']
export const PICTURE_MAX_BYTES = 32 * 1024 * 1024
const GLB_NAME = 'shape.glb'
/** The grid mesh of the same shape (`surface.ts`). A built file like the shape. */
const GRID_NAME = 'shape-grid.glb'
/** No file this package keeps beside a shape is larger: the box's own cap for a model. */
const KEPT_MAX_BYTES = 384 * 1024 * 1024
/** The picture the shape model was shown: the thing cut out, on white. A built file like the shape. */
export const SEEN_NAME = 'shape-input.png'

/** Why these bytes are not a picture the box can load, or null: a PNG, a JPEG or a WebP by its own first bytes. */
export function pictureFault(rel: string, bytes: Uint8Array): string | null {
  const ext = rel.slice(rel.lastIndexOf('.')).toLowerCase()
  if (!PICTURE_EXTS.includes(ext)) return `${rel} is not a picture this can start from: give a .png, .jpg or .webp of the project`
  const png = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  const jpeg = bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  const webp = bytes.length > 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  return png || jpeg || webp ? null : `${rel} is not a PNG, JPEG or WebP picture, whatever its name says`
}

/**
 * A file kept beside a shape, read back, or null: only a regular file with one name under the cap, since the folder
 * is one the model can write into (a link or a pipe planted at the name is not followed or waited on).
 */
function keptFile(path: string): Uint8Array | null {
  try {
    const st = lstatSync(path)
    if (!st.isFile() || st.nlink > 1 || st.size > KEPT_MAX_BYTES) {
      console.log(`[print3d] the kept file ${path} is not read: it is not a plain file of its own under ${KEPT_MAX_BYTES / (1024 * 1024)} MiB`)
      return null
    }
    return new Uint8Array(readFileSync(path))
  } catch (err) {
    // Nothing kept (a first build, or the built files were cleared): the caller makes it again.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.log(`[print3d] the kept file ${path} was not read: ${(err as Error).message}`)
    return null
  }
}

/**
 * The shape for one picture, as an STL `height` mm tall. `outDir` is the
 * model's output folder (real, inside the project: the caller checked) and
 * `outRel` its project path; `earlier` is the shape record of the report
 * already there, if any.
 */
export async function shapeFromPicture(o: {
  outDir: string
  outRel: string
  picture: string
  pictureBytes: Uint8Array
  pictureSha256: string
  height: number
  detail: MeshDetail
  /** The seed the caller asked for; undefined keeps the shape already made, or draws one. */
  seed?: number
  earlier: ShapeRecord | null
  make: ShapeMaker
  signal?: AbortSignal
}): Promise<Shaped> {
  const glbPath = join(o.outDir, GLB_NAME), gridPath = join(o.outDir, GRID_NAME)
  let glb: Uint8Array | null = null
  let grid: Uint8Array | null = null
  let seen: Uint8Array | null = null
  let seed = o.seed
  let seconds = 0, host = o.earlier?.host ?? ''
  let reused = false
  let cutout: CutoutNote | null = null
  let seenKept = false
  const e = o.earlier
  if (e && e.pictureSha256 === o.pictureSha256 && e.detail === o.detail && (o.seed === undefined || o.seed === e.seed)) {
    // The recorded seed is what makes a shape the same one again: also when its files are gone and it is made anew.
    seed = e.seed
    if (e.cutout) {
      const held = keptFile(glbPath)
      if (held && readGlb(held, SHAPE_MAX_TRIANGLES).ok) { glb = held; grid = keptFile(gridPath); reused = true; cutout = e.cutout }
    }
  }
  if (!glb) {
    seed ??= randomInt(2 ** 48 - 1)
    const ext = o.picture.slice(o.picture.lastIndexOf('.')).toLowerCase()
    const made = await o.make({ image: o.pictureBytes, imageName: `cynco-shape-${o.pictureSha256.slice(0, 16)}${ext}`, seed, detail: o.detail, ...(o.signal ? { signal: o.signal } : {}) })
    if (!made.ok) return { ok: false, reason: made.reason }
    glb = made.glb
    grid = made.grid
    seen = made.seen
    cutout = made.cutout
    seconds = Math.round(made.genMs / 100) / 10
    host = made.host
  }
  const read = readGlb(glb, SHAPE_MAX_TRIANGLES)
  if (!read.ok) return { ok: false, reason: `the shape the image box sent could not be read: ${read.reason}${/more than/.test(read.reason) ? ' (ask for detail draft or standard)' : ''}` }
  // The faces that are surface (F262). Without the grid mesh, or with one that does not fit, the mesh is built as it was sent and that is said.
  let indices = read.indices
  let extra: number | null = null
  let asSent = 'the image box sent no grid mesh with it'
  if (grid) {
    const lattice = readGlb(grid, SHAPE_MAX_TRIANGLES)
    const surface = lattice.ok ? crossedSurface(read, lattice) : { ok: false as const, reason: `its grid mesh could not be read: ${lattice.reason}` }
    if (surface.ok) { indices = surface.indices; extra = surface.extra } else asSent = surface.reason
  }
  const shape = printableShape(read.positions, indices, { height: o.height, solid: extra !== null })
  if (!shape.ok) return { ok: false, reason: shape.reason }
  // Kept only once it has been read as a shape: a file that is not one is never the shape "already made".
  if (!reused) {
    writeBytesAtomic(glbPath, glb)
    // The grid mesh is kept when it was this shape's; one that was not used, or one left by an earlier shape of this
    // model, does not stay to be paired with this shape the next time.
    if (grid && extra !== null) writeBytesAtomic(gridPath, grid)
    else { try { unlinkSync(gridPath) } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.log(`[print3d] the grid mesh of an earlier shape, ${gridPath}, was not removed: ${(err as Error).message}`) } }
    if (seen) { writeBytesAtomic(join(o.outDir, SEEN_NAME), seen); seenKept = true }
  }
  const record: ShapeRecord = {
    picture: o.picture, pictureSha256: o.pictureSha256, seed: seed!, detail: o.detail, model: 'Hunyuan3D 2.1', host, seconds: reused ? 0 : seconds,
    height: o.height, triangles: shape.count, crumbs: shape.crumbs, ...(cutout ? { cutout } : {}), ...(extra !== null ? { extraTriangles: extra } : {}),
  }
  const edges = cutout?.touches ?? []
  const lines = [
    reused
      ? `Used the shape already made from ${o.picture} (seed ${seed}, detail ${o.detail}), now ${o.height} mm tall. Another seed makes another take of it.`
      : `Made a shape from ${o.picture} on the image box in ${seconds.toFixed(0)} s (Hunyuan3D 2.1, detail ${o.detail}, seed ${seed}), ${o.height} mm tall.`,
    ...(!reused && cutout ? [`The picture's background was cut away first (the thing fills ${Math.max(1, Math.round(cutout.share * 100))} % of the picture)${seenKept ? `; ${o.outRel}/${SEEN_NAME} is what the shape model was shown: look at it when the shape lacks a part or has one too many` : ''}.`] : []),
    ...(edges.length ? [`In the picture the thing runs off the ${edges.length === 1 ? `${edges[0]} edge` : `${edges.slice(0, -1).join(', ')} and ${edges[edges.length - 1]} edges`}, so the shape is cut off there: a picture that shows all of it does better.`] : []),
    ...(shape.crumbs.pieces ? [`Left out ${shape.crumbs.pieces} loose crumb${shape.crumbs.pieces === 1 ? '' : 's'} (${shape.crumbs.triangles.toLocaleString('en-US')} triangles) that touched nothing.`] : []),
    ...(extra === null ? [`The mesh is as the image box's mesher made it, with the faces it adds where the surface does not cross (${asSent}): the closed check below may fail on it though a slicer prints it, and a design that imports it may not build.`] : []),
    'It is a guess from one picture: the sides the picture does not show are invented, and fine detail is soft. Look at the four views with the owner before anything is printed.',
  ]
  return { ok: true, stl: writeStl(shape.tris, `CynCo shape from ${o.picture}`.slice(0, 79)), record, lines }
}
