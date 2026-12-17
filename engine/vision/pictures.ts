/**
 * engine/vision/pictures.ts — a picture made ready for a chat model that sees.
 *
 * A model served with its vision file (`vision:` in its model.yaml) is sent the
 * attached picture itself, beside the owner's words, instead of what the image
 * box read off it. Two things are done to the picture first, and only when it
 * needs them, because llama-server does neither well for a phone photo:
 *
 *  - upright: a phone stores a portrait photo sideways with an EXIF tag that
 *    says how to turn it, and llama-server b13267 reads no EXIF;
 *  - no larger than the model keeps (`PICTURE_MAX_TOKENS` of 32x32 pixels): the
 *    picture rides in every request of the chat until it is compacted, so a
 *    12 MP photo would be sent whole, megabytes of it, at every step.
 *
 * Design: docs/decisions/2026-12-16-qwen4-sees.md.
 */
import { readFileSync } from 'node:fs'
import { encode as encodeJpeg } from 'jpeg-js'
import { PICTURE_MAX_TOKENS } from '../engine/contextBudget.js'
import type { ImageBlock } from '../types.js'
import { imageDimensions } from './imageSize.js'
import { imageMime } from './lookRunner.js'
import { decodePicture, tileGrid, TILE_MAX_PIXELS, type Raster } from './tiles.js'

/** One token of a Qwen picture is a 32x32 square: what is above this is thrown away by the server. */
export const PICTURE_MAX_PIXELS = PICTURE_MAX_TOKENS * 32 * 32
/** More pictures than this on one message go by the image box: each takes up to `PICTURE_MAX_TOKENS` of the context. */
export const PICTURES_PER_MESSAGE = 4
const JPEG_QUALITY = 92

/** The EXIF orientation of a JPEG, 1 to 8; 1 (as stored) for anything else, or when there is none. */
export function exifOrientation(b: Uint8Array): number {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return 1
  let i = 2
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1]
    if (marker === 0xff) { i++; continue }
    if (marker === 0xda || marker === 0xd9) return 1
    const isExif = marker === 0xe1 && String.fromCharCode(...b.subarray(i + 4, i + 10)) === 'Exif\0\0'
    if (isExif) {
      const t = i + 10
      const little = b[t] === 0x49
      const u16 = (at: number) => (little ? b[at] | (b[at + 1] << 8) : (b[at] << 8) | b[at + 1])
      const u32 = (at: number) => (little ? u16(at) + u16(at + 2) * 65536 : u16(at) * 65536 + u16(at + 2))
      const ifd = t + u32(t + 4)
      if (ifd + 2 > b.length) return 1
      for (let k = 0, n = u16(ifd); k < n; k++) {
        const entry = ifd + 2 + 12 * k
        if (entry + 12 > b.length) return 1
        if (u16(entry) !== 0x0112) continue
        const v = u16(entry + 8)
        return v >= 1 && v <= 8 ? v : 1
      }
      return 1
    }
    i += 2 + ((b[i + 2] << 8) | b[i + 3])
  }
  return 1
}

/** The picture turned as its orientation says and shrunk to at most `maxPixels`, each pixel the mean of those it covers. */
export function uprightWithin(src: Raster, orientation: number, maxPixels: number): Raster {
  const { width: w, height: h } = src
  // Where the pixel (X, Y) of the upright picture is in the stored one.
  const from = (X: number, Y: number): number => {
    switch (orientation) {
      case 2: return Y * w + (w - 1 - X)
      case 3: return (h - 1 - Y) * w + (w - 1 - X)
      case 4: return (h - 1 - Y) * w + X
      case 5: return X * w + Y
      case 6: return (h - 1 - X) * w + Y
      case 7: return (h - 1 - X) * w + (w - 1 - Y)
      case 8: return X * w + (w - 1 - Y)
      default: return Y * w + X
    }
  }
  const W = orientation >= 5 ? h : w
  const H = orientation >= 5 ? w : h
  const scale = Math.min(1, Math.sqrt(maxPixels / (W * H)))
  const ow = Math.max(1, Math.floor(W * scale)), oh = Math.max(1, Math.floor(H * scale))
  // `from` is linear: one step right and one step down are constant strides.
  const base = from(0, 0), right = W > 1 ? from(1, 0) - base : 0, down = H > 1 ? from(0, 1) - base : 0
  const data = new Uint8Array(ow * oh * 4)
  for (let y = 0; y < oh; y++) {
    const y0 = Math.floor((y * H) / oh), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * H) / oh))
    for (let x = 0; x < ow; x++) {
      const x0 = Math.floor((x * W) / ow), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * W) / ow))
      let r = 0, g = 0, b = 0, n = 0
      for (let Y = y0; Y < y1; Y++) {
        let at = (base + Y * down + x0 * right) * 4
        for (let X = x0; X < x1; X++, at += right * 4) {
          // A see-through pixel (a PNG screenshot's corner) is shown on white, as a page shows it.
          const a = src.data[at + 3], white = 255 * (255 - a)
          r += (src.data[at] * a + white) / 255; g += (src.data[at + 1] * a + white) / 255; b += (src.data[at + 2] * a + white) / 255
          n++
        }
      }
      const to = (y * ow + x) * 4
      data[to] = Math.round(r / n); data[to + 1] = Math.round(g / n); data[to + 2] = Math.round(b / n); data[to + 3] = 255
    }
  }
  return { width: ow, height: oh, data }
}

export type PictureResult = { ok: true; block: ImageBlock; width: number; height: number } | { ok: false; reason: string }

/** The file as a picture block for the chat model, or why it cannot be one (the caller then uses the image box's look). */
export function pictureForModel(file: string): PictureResult {
  const mime = imageMime(file)
  // llama-server's own reader takes PNG and JPEG; a WebP needs its video decoder, which a build may lack.
  if (mime !== 'image/png' && mime !== 'image/jpeg') return { ok: false, reason: `a ${mime} picture is not sent to the chat model (PNG and JPEG only)` }
  try {
    const bytes = new Uint8Array(readFileSync(file))
    const size = imageDimensions(bytes)
    if (!size || size.width < 1 || size.height < 1) return { ok: false, reason: 'its size could not be read: not a whole PNG or JPEG' }
    const orientation = mime === 'image/jpeg' ? exifOrientation(bytes) : 1
    const block = (media_type: string, data: Uint8Array): ImageBlock => ({ type: 'image', source: { type: 'base64', media_type, data: Buffer.from(data).toString('base64') } })
    if (orientation === 1 && size.width * size.height <= PICTURE_MAX_PIXELS) return { ok: true, block: block(mime, bytes), ...size }
    const ready = uprightWithin(decodePicture(bytes, mime), orientation, PICTURE_MAX_PIXELS)
    const jpeg = encodeJpeg({ data: ready.data, width: ready.width, height: ready.height }, JPEG_QUALITY)
    return { ok: true, block: block('image/jpeg', jpeg.data), width: ready.width, height: ready.height }
  } catch (e) {
    return { ok: false, reason: `it could not be read: ${e instanceof Error ? e.message : String(e)}` }
  }
}

export type PicturePiece = { label: string; block: ImageBlock; width: number; height: number }
export type PiecesResult = { ok: true; pieces: PicturePiece[] } | { ok: false; reason: string }

/**
 * The file as LookAt shows it to the chat model (F334): one piece, the whole picture as `pictureForModel` makes it,
 * or with `closeUp` (the tool's zoom "on") a picture larger than one tile holds turned upright and cut into the two to
 * four bands the image box's zoom uses (`tileGrid`: full-width bands that keep a row whole), each sent at full detail.
 * Each piece costs up to `PICTURE_MAX_TOKENS` of the context, which is why the whole picture is the default.
 */
export function picturePiecesForModel(file: string, closeUp: boolean): PiecesResult {
  const whole = (): PiecesResult => {
    const p = pictureForModel(file)
    return p.ok ? { ok: true, pieces: [{ label: 'whole picture', block: p.block, width: p.width, height: p.height }] } : p
  }
  const mime = imageMime(file)
  if (!closeUp || (mime !== 'image/png' && mime !== 'image/jpeg')) return whole()
  try {
    const bytes = new Uint8Array(readFileSync(file))
    const size = imageDimensions(bytes)
    if (!size || size.width * size.height <= TILE_MAX_PIXELS) return whole()
    const upright = uprightWithin(decodePicture(bytes, mime), mime === 'image/jpeg' ? exifOrientation(bytes) : 1, Number.POSITIVE_INFINITY)
    const pieces = tileGrid(upright.width, upright.height).map((t): PicturePiece => {
      const cut: Raster = { width: t.width, height: t.height, data: new Uint8Array(t.width * t.height * 4) }
      for (let row = 0; row < t.height; row++) {
        const from = ((t.y + row) * upright.width + t.x) * 4
        cut.data.set(upright.data.subarray(from, from + t.width * 4), row * t.width * 4)
      }
      const ready = t.width * t.height > PICTURE_MAX_PIXELS ? uprightWithin(cut, 1, PICTURE_MAX_PIXELS) : cut
      const jpeg = encodeJpeg({ data: ready.data, width: ready.width, height: ready.height }, JPEG_QUALITY)
      return { label: t.label, block: { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(jpeg.data).toString('base64') } }, width: ready.width, height: ready.height }
    })
    return { ok: true, pieces }
  } catch (e) {
    return { ok: false, reason: `it could not be read: ${e instanceof Error ? e.message : String(e)}` }
  }
}
