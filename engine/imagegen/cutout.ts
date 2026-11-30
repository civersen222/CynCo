/**
 * engine/imagegen/cutout.ts — the thing in a picture, cut from its background
 * and set in the middle of a white square: what the shape model is shown
 * (`mesh.ts`).
 *
 * Why (F260, measured on the image box on 2026-11-30 with the first real
 * shapes): the robot photo as it was (a plain grey table, a soft shadow) came
 * back with a floor slab 77 mm square under the robot, thinner than one cell
 * of the grid, and that slab was where 294,845 of the mesh's edges had more
 * than two faces. A cube drawn on plain white came back closed and in one
 * piece. The shape model (Hunyuan3D) was trained on a thing alone in the
 * frame, and its own pipeline removes the background and centres the thing
 * before it looks; ComfyUI's template for it does not. This is that step.
 *
 * ComfyUI does the parts that need a model or a resampler: the picture scaled
 * to a working size, and the mask (LoadBackgroundRemovalModel +
 * RemoveBackground with BiRefNet, as in its own template
 * "utility_birefnet_remove_background"). The engine does the arithmetic
 * between them: it reads the mask, finds the box the thing fills
 * (`subjectFrame`), and writes the numbers of the crop and of the white
 * square into the shape's graph (`cutoutNodes`). ComfyUI 0.26 has no node
 * that finds a mask's box, which is why a shape is two prompts: the mask
 * (`maskGraph`), then the shape. Both start with the same four nodes under
 * the same ids, so the second finds the mask already made.
 *
 * Like the shape model, the cut-out model is a file only the box's owner can
 * put there (`CUTOUT_MODEL`, `missingCutoutModel`).
 */
import { PNG } from 'pngjs'
import type { ComfyGraph } from './workflow.js'

/** Comfy-Org's repackaging of BiRefNet for the core background-removal nodes. */
export const CUTOUT_MODEL = 'birefnet.safetensors'
export const CUTOUT_MODEL_URL = 'https://huggingface.co/Comfy-Org/BiRefNet/resolve/main/background_removal/birefnet.safetensors'
/** ComfyUI's model folder for it, as `/models/<folder>` lists it. */
export const CUTOUT_FOLDER = 'background_removal'
/** The picture's longer side while it is cut out: the shape model looks at 518 px, the mask is made at 1024. */
export const CUTOUT_WORK_PX = 1024
/** The share of the white square left empty around the thing, as the shape model's own pipeline leaves it. */
export const CUTOUT_BORDER = 0.15
/** A mask smaller than this share of the picture is a speck, not a thing to make a shape of. */
export const CUTOUT_MIN_SHARE = 0.001
/** A mask PNG of the working size is a few hundred KiB. */
export const MASK_CAP_BYTES = 8 * 1024 * 1024

/** Ids of the nodes both prompts share, and of the two a caller reads: the prepared picture and its preview. */
const N = { picture: '2', scaled: '20', model: '21', mask: '22', crop: '23', cropMask: '24', white: '25', prepared: '26', seen: '27', maskPicture: '28', maskOut: '29' } as const
/** The node whose output 0 is the picture the shape model is to be shown. */
export const PREPARED_NODE = N.prepared

export type PictureEdge = 'left' | 'right' | 'top' | 'bottom'
/** Where the thing is in the scaled picture, and the white square it is set into. */
export type Frame = {
  crop: { x: number; y: number; width: number; height: number }
  /** The white square's side, px. */
  side: number
  /** Where the crop's top left corner goes in the square. */
  at: { x: number; y: number }
  /** How much of the picture the thing fills, 0 to 1. */
  share: number
  /** The picture's edges the thing runs into: it is cut off there, and so is the shape. */
  touches: PictureEdge[]
}

/** The first four nodes of both prompts: the picture, scaled, and its foreground mask. */
function front(image: string): ComfyGraph {
  return {
    [N.picture]: { class_type: 'LoadImage', inputs: { image } },
    [N.scaled]: { class_type: 'ImageScaleToMaxDimension', inputs: { image: [N.picture, 0], upscale_method: 'lanczos', largest_size: CUTOUT_WORK_PX } },
    [N.model]: { class_type: 'LoadBackgroundRemovalModel', inputs: { bg_removal_name: CUTOUT_MODEL } },
    [N.mask]: { class_type: 'RemoveBackground', inputs: { bg_removal_model: [N.model, 0], image: [N.scaled, 0] } },
  }
}

/** The first prompt: the mask of the uploaded picture, as a picture the engine can fetch (a preview: nothing is kept on the box). */
export function maskGraph(image: string): ComfyGraph {
  return {
    ...front(image),
    [N.maskPicture]: { class_type: 'MaskToImage', inputs: { mask: [N.mask, 0] } },
    [N.maskOut]: { class_type: 'PreviewImage', inputs: { images: [N.maskPicture, 0] } },
  }
}

/**
 * The nodes the shape's graph starts with: the thing cropped out of the
 * scaled picture, laid through its mask onto a white square with the border
 * the shape model expects, and that square previewed so the engine can keep
 * what the model was shown.
 */
export function cutoutNodes(image: string, f: Frame): ComfyGraph {
  const { x, y, width, height } = f.crop
  return {
    ...front(image),
    [N.crop]: { class_type: 'ImageCrop', inputs: { image: [N.scaled, 0], width, height, x, y } },
    [N.cropMask]: { class_type: 'CropMask', inputs: { mask: [N.mask, 0], x, y, width, height } },
    [N.white]: { class_type: 'EmptyImage', inputs: { width: f.side, height: f.side, batch_size: 1, color: 0xffffff } },
    [N.prepared]: { class_type: 'ImageCompositeMasked', inputs: { destination: [N.white, 0], source: [N.crop, 0], x: f.at.x, y: f.at.y, resize_source: false, mask: [N.cropMask, 0] } },
    [N.seen]: { class_type: 'PreviewImage', inputs: { images: [N.prepared, 0] } },
  }
}

/** The node classes of both prompts' cut-out part. */
export const CUTOUT_CLASSES = ['CropMask', 'EmptyImage', 'ImageCompositeMasked', 'ImageCrop', 'ImageScaleToMaxDimension', 'LoadBackgroundRemovalModel', 'LoadImage', 'MaskToImage', 'PreviewImage', 'RemoveBackground'] as const

/** What the owner is told when the box has no cut-out model: the one step only they can take. */
export function missingCutoutModel(host: string, has: string[]): string {
  const list = has.length ? has.slice(0, 8).join(', ') + (has.length > 8 ? ', …' : '') : 'nothing'
  return `the image box (${host}) has no cut-out model yet: without it a picture's background and shadow come back as a slab under the shape. On that PC, download ${CUTOUT_MODEL} (424 MB) from ${CUTOUT_MODEL_URL} into ComfyUI's models\\${CUTOUT_FOLDER} folder, then ask again (that folder now holds: ${list})`
}

export type Mask = { width: number; height: number; /** Four bytes a pixel; the first is the mask's value, 0 to 255. */ data: Uint8Array }

/** The mask ComfyUI sent, or why it is not one. */
export function readMask(png: Uint8Array): { ok: true; mask: Mask } | { ok: false; reason: string } {
  try {
    const p = PNG.sync.read(Buffer.from(png.buffer, png.byteOffset, png.byteLength))
    if (p.width < 1 || p.height < 1 || p.width > CUTOUT_WORK_PX * 2 || p.height > CUTOUT_WORK_PX * 2) return { ok: false, reason: `the cut-out mask ComfyUI sent is ${p.width} × ${p.height} px, not a picture of the working size` }
    return { ok: true, mask: { width: p.width, height: p.height, data: new Uint8Array(p.data.buffer, p.data.byteOffset, p.data.byteLength) } }
  } catch (e) {
    return { ok: false, reason: `the cut-out mask ComfyUI sent could not be read (${e instanceof Error ? e.message : String(e)})` }
  }
}

/**
 * The box the thing fills and the white square it goes into. A pixel is the
 * thing when the mask is at least half sure of it; the box is grown by a
 * hundredth of its longer side so a soft edge is not cut; the square leaves
 * `CUTOUT_BORDER` of its side empty around the longer side of the box.
 */
export function subjectFrame(m: Mask): { ok: true; frame: Frame } | { ok: false; reason: string } {
  let x0 = m.width, y0 = m.height, x1 = -1, y1 = -1, count = 0
  for (let y = 0; y < m.height; y++) {
    const row = y * m.width * 4
    for (let x = 0; x < m.width; x++) {
      if (m.data[row + x * 4] < 128) continue
      count++
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  const share = count / (m.width * m.height)
  if (count === 0 || share < CUTOUT_MIN_SHARE) return { ok: false, reason: 'the cut-out found nothing in the picture to make a shape of: give a picture that shows the thing clearly against its background' }
  const touches: PictureEdge[] = []
  if (x0 <= 1) touches.push('left')
  if (x1 >= m.width - 2) touches.push('right')
  if (y0 <= 1) touches.push('top')
  if (y1 >= m.height - 2) touches.push('bottom')
  const grow = Math.ceil(Math.max(x1 - x0 + 1, y1 - y0 + 1) / 100) + 1
  const x = Math.max(0, x0 - grow), y = Math.max(0, y0 - grow)
  const width = Math.min(m.width, x1 + 1 + grow) - x, height = Math.min(m.height, y1 + 1 + grow) - y
  const side = Math.ceil(Math.max(width, height) / (1 - CUTOUT_BORDER))
  return { ok: true, frame: { crop: { x, y, width, height }, side, at: { x: (side - width) >> 1, y: (side - height) >> 1 }, share, touches } }
}
