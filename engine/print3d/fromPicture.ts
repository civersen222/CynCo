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
 */
import { randomInt } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MeshDetail, MeshResult } from '../imagegen/mesh.js'
import { writeBytesAtomic } from '../projects/layout.js'
import { readGlb } from './glb.js'
import { writeStl } from './mesh.js'
import { printableShape } from './shape.js'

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
}

export type Shaped =
  | { ok: true; stl: Uint8Array; record: ShapeRecord; lines: string[] }
  | { ok: false; reason: string }

/** A cap far above any surface the box makes at its finest grid, and under what the 3D view loads. */
export const SHAPE_MAX_TRIANGLES = 1_200_000
const PICTURE_EXTS = ['.png', '.jpg', '.jpeg', '.webp']
export const PICTURE_MAX_BYTES = 32 * 1024 * 1024
const GLB_NAME = 'shape.glb'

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
 * The shape for one picture, as an STL `height` mm tall. `outDir` is the
 * model's output folder (real, inside the project: the caller checked);
 * `earlier` is the shape record of the report already there, if any.
 */
export async function shapeFromPicture(o: {
  outDir: string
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
  const glbPath = join(o.outDir, GLB_NAME)
  let glb: Uint8Array | null = null
  let seed = o.seed
  let seconds = 0, host = o.earlier?.host ?? ''
  let reused = false
  const e = o.earlier
  if (e && e.pictureSha256 === o.pictureSha256 && e.detail === o.detail && (o.seed === undefined || o.seed === e.seed)) {
    try {
      const held = new Uint8Array(readFileSync(glbPath))
      if (readGlb(held, SHAPE_MAX_TRIANGLES).ok) { glb = held; seed = e.seed; reused = true }
    } catch (err) {
      // No kept shape (a first build, or the built files were cleared): it is made again below.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.log(`[print3d] the kept shape ${glbPath} was not read: ${(err as Error).message}`)
    }
  }
  if (!glb) {
    seed ??= randomInt(2 ** 48 - 1)
    const ext = o.picture.slice(o.picture.lastIndexOf('.')).toLowerCase()
    const made = await o.make({ image: o.pictureBytes, imageName: `cynco-shape-${o.pictureSha256.slice(0, 16)}${ext}`, seed, detail: o.detail, ...(o.signal ? { signal: o.signal } : {}) })
    if (!made.ok) return { ok: false, reason: made.reason }
    glb = made.glb
    seconds = Math.round(made.genMs / 100) / 10
    host = made.host
  }
  const read = readGlb(glb, SHAPE_MAX_TRIANGLES)
  if (!read.ok) return { ok: false, reason: `the shape the image box sent could not be read: ${read.reason}${/more than/.test(read.reason) ? ' (ask for detail draft or standard)' : ''}` }
  const shape = printableShape(read.positions, read.indices, { height: o.height })
  if (!shape.ok) return { ok: false, reason: shape.reason }
  // Kept only once it has been read as a shape: a file that is not one is never the shape "already made".
  if (!reused) writeBytesAtomic(glbPath, glb)
  const record: ShapeRecord = {
    picture: o.picture, pictureSha256: o.pictureSha256, seed: seed!, detail: o.detail, model: 'Hunyuan3D 2.1', host, seconds: reused ? 0 : seconds,
    height: o.height, triangles: shape.count, crumbs: shape.crumbs,
  }
  const lines = [
    reused
      ? `Used the shape already made from ${o.picture} (seed ${seed}, detail ${o.detail}), now ${o.height} mm tall. Another seed makes another take of it.`
      : `Made a shape from ${o.picture} on the image box in ${seconds.toFixed(0)} s (Hunyuan3D 2.1, detail ${o.detail}, seed ${seed}), ${o.height} mm tall.`,
    ...(shape.crumbs.pieces ? [`Left out ${shape.crumbs.pieces} loose crumb${shape.crumbs.pieces === 1 ? '' : 's'} (${shape.crumbs.triangles.toLocaleString('en-US')} triangles) that touched nothing.`] : []),
    'It is a guess from one picture: the sides the picture does not show are invented, and fine detail is soft. Look at the four views with the owner before anything is printed.',
  ]
  return { ok: true, stl: writeStl(shape.tris, `CynCo shape from ${o.picture}`.slice(0, 79)), record, lines }
}
