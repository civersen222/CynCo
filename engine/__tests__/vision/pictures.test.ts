// A picture made ready for a chat model that sees: upright, no larger than the model keeps, and otherwise untouched.
import { describe, it, expect } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { encode as encodeJpeg, decode as decodeJpeg } from 'jpeg-js'
import { PNG } from 'pngjs'
import { exifOrientation, pictureForModel, uprightWithin, PICTURE_MAX_PIXELS } from '../../vision/pictures.js'
import { PICTURE_MAX_TOKENS } from '../../engine/contextBudget.js'

const dir = mkdtempSync(join(tmpdir(), 'cynco-pictures-'))
const save = (name: string, bytes: Uint8Array) => { const f = join(dir, name); writeFileSync(f, bytes); return f }

/** A JPEG with an EXIF block that holds nothing but an orientation, in either byte order. */
function withOrientation(jpeg: Uint8Array, v: number, little: boolean): Uint8Array {
  const tiff = little
    ? [0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, v, 0, 0, 0, 0, 0, 0, 0]
    : [0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, v, 0, 0, 0, 0, 0, 0]
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]
  const len = body.length + 2
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...body, ...jpeg.subarray(2)])
}

const gray = (w: number, h: number, at: (x: number, y: number) => number) => {
  const data = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([at(x, y), at(x, y), at(x, y), 255], (y * w + x) * 4)
  return { width: w, height: h, data }
}
const jpegOf = (r: { width: number; height: number; data: Uint8Array }) => new Uint8Array(encodeJpeg(r, 95).data)
const reds = (r: { width: number; height: number; data: Uint8Array }) =>
  Array.from({ length: r.height }, (_, y) => Array.from({ length: r.width }, (_, x) => r.data[(y * r.width + x) * 4]))

describe('exifOrientation', () => {
  const plain = jpegOf(gray(8, 8, () => 100))
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('reads %i in both byte orders', v => {
    expect(exifOrientation(withOrientation(plain, v, true))).toBe(v)
    expect(exifOrientation(withOrientation(plain, v, false))).toBe(v)
  })
  it('no EXIF, a value that is none, a cut-off file and a PNG are all as stored', () => {
    expect(exifOrientation(plain)).toBe(1)
    expect(exifOrientation(withOrientation(plain, 9, true))).toBe(1)
    expect(exifOrientation(withOrientation(plain, 6, true).subarray(0, 24))).toBe(1)
    expect(exifOrientation(new Uint8Array(PNG.sync.write(new PNG({ width: 2, height: 2 }))))).toBe(1)
    expect(exifOrientation(new Uint8Array())).toBe(1)
  })
})

describe('uprightWithin', () => {
  // The stored picture, two rows of three: 1 2 3 / 4 5 6.
  const stored = gray(3, 2, (x, y) => y * 3 + x + 1)
  it.each([
    [1, [[1, 2, 3], [4, 5, 6]]], [2, [[3, 2, 1], [6, 5, 4]]], [3, [[6, 5, 4], [3, 2, 1]]], [4, [[4, 5, 6], [1, 2, 3]]],
    [5, [[1, 4], [2, 5], [3, 6]]], [6, [[4, 1], [5, 2], [6, 3]]], [7, [[6, 3], [5, 2], [4, 1]]], [8, [[3, 6], [2, 5], [1, 4]]],
  ])('orientation %i', (o, want) => { expect(reds(uprightWithin(stored, o, 1e6))).toEqual(want) })
  it('shrinks to the limit, keeps the shape, and averages what a pixel covers', () => {
    const r = uprightWithin(gray(4, 4, x => (x < 2 ? 10 : 30)), 1, 4)
    expect(reds(r)).toEqual([[10, 30], [10, 30]])
    const big = uprightWithin(gray(400, 300, () => 7), 1, 30_000)
    expect(big.width * big.height).toBeLessThanOrEqual(30_000)
    expect(big.width / big.height).toBeCloseTo(4 / 3, 1)
  })
  it('a see-through pixel comes out white, not black', () => {
    expect(reds(uprightWithin({ width: 1, height: 1, data: new Uint8Array([0, 0, 0, 0]) }, 1, 10))).toEqual([[255]])
  })
})

describe('pictureForModel', () => {
  it('an upright picture that fits goes byte for byte', () => {
    const bytes = jpegOf(gray(40, 30, x => x * 5))
    const r = pictureForModel(save('small.jpg', bytes))
    expect(r).toMatchObject({ ok: true, width: 40, height: 30, block: { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(bytes).toString('base64') } } })
  })
  it('a sideways phone photo is turned: the bright end that was on the left is on top', () => {
    const r = pictureForModel(save('phone.jpg', withOrientation(jpegOf(gray(64, 32, x => (x < 32 ? 240 : 15))), 6, true)))
    if (!r.ok) throw new Error(r.reason)
    expect([r.width, r.height]).toEqual([32, 64])
    const back = decodeJpeg(Buffer.from(r.block.source.data, 'base64'), { useTArray: true, formatAsRGBA: true })
    expect(back.data[(5 * 32 + 16) * 4]).toBeGreaterThan(200)
    expect(back.data[(58 * 32 + 16) * 4]).toBeLessThan(60)
  })
  it('a picture above what the model keeps is shrunk to it and sent as a JPEG', () => {
    const png = new PNG({ width: 2400, height: 2000 }); png.data.fill(200)
    const r = pictureForModel(save('big.png', new Uint8Array(PNG.sync.write(png))))
    if (!r.ok) throw new Error(r.reason)
    expect(r.width * r.height).toBeLessThanOrEqual(PICTURE_MAX_PIXELS)
    expect(r.width * r.height).toBeGreaterThan(PICTURE_MAX_PIXELS * 0.99)
    expect(r.block.source.media_type).toBe('image/jpeg')
  })
  it('the limit is the server\'s own: so many tokens of 32 by 32 pixels', () => { expect(PICTURE_MAX_PIXELS).toBe(PICTURE_MAX_TOKENS * 1024) })
  it('what cannot be sent says why, and never throws', () => {
    expect(pictureForModel(save('a.webp', new Uint8Array([1, 2, 3])))).toEqual({ ok: false, reason: expect.stringContaining('PNG and JPEG only') })
    expect(pictureForModel(save('broken.jpg', new Uint8Array([0xff, 0xd8, 0xff, 1])))).toEqual({ ok: false, reason: expect.stringContaining('not a whole PNG or JPEG') })
    expect(pictureForModel(join(dir, 'gone.png'))).toEqual({ ok: false, reason: expect.stringContaining('could not be read') })
  })
})
