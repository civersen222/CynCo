/**
 * engine/imagegen/cutout.ts: the thing in a picture cut from its background and set on a white square before the
 * shape model looks (F260: the first real shape, made from the owner's robot photo as it was, came back with the
 * table as a slab under the robot and 294,845 edges with more than two faces; a cube drawn on white came back
 * closed). ComfyUI makes the mask; what is pinned here is the engine's part: the two graphs' cut-out nodes, the
 * box read off a mask, and the square it goes into.
 */
import { describe, expect, it } from 'bun:test'
import { CUTOUT_BORDER, CUTOUT_CLASSES, CUTOUT_MODEL, CUTOUT_MODEL_URL, CUTOUT_WORK_PX, PREPARED_NODE, cutoutNodes, maskGraph, missingCutoutModel, readMask, subjectFrame, type Frame, type Mask } from '../../imagegen/cutout.js'
import { PNG_1X1, maskPng } from './mockComfy.js'

/** A mask of the given size with the value `v` inside the box and 0 outside. */
function maskOf(width: number, height: number, thing: { x: number; y: number; width: number; height: number } | null, v = 255): Mask {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const on = thing !== null && x >= thing.x && x < thing.x + thing.width && y >= thing.y && y < thing.y + thing.height
      data[(y * width + x) * 4] = on ? v : 0
      data[(y * width + x) * 4 + 3] = 255
    }
  }
  return { width, height, data }
}
const frameOf = (m: Mask): Frame => { const r = subjectFrame(m); if (!r.ok) throw new Error(r.reason); return r.frame }

describe('the cut-out graphs', () => {
  it('the mask prompt is the picture scaled to the working size, ComfyUI\'s own BiRefNet nodes, and a preview of the mask', () => {
    expect(maskGraph('cynco-shape-x.png')).toEqual({
      '2': { class_type: 'LoadImage', inputs: { image: 'cynco-shape-x.png' } },
      '20': { class_type: 'ImageScaleToMaxDimension', inputs: { image: ['2', 0], upscale_method: 'lanczos', largest_size: 1024 } },
      '21': { class_type: 'LoadBackgroundRemovalModel', inputs: { bg_removal_name: 'birefnet.safetensors' } },
      '22': { class_type: 'RemoveBackground', inputs: { bg_removal_model: ['21', 0], image: ['20', 0] } },
      '28': { class_type: 'MaskToImage', inputs: { mask: ['22', 0] } },
      '29': { class_type: 'PreviewImage', inputs: { images: ['28', 0] } },
    })
    expect(CUTOUT_WORK_PX).toBe(1024)
    expect(CUTOUT_MODEL).toBe('birefnet.safetensors')
  })

  it('the shape prompt starts from the same four nodes, crops the thing and its mask alike, and lays it on a white square it previews', () => {
    const f: Frame = { crop: { x: 100, y: 40, width: 600, height: 900 }, side: 1059, at: { x: 229, y: 79 }, share: 0.3, touches: [] }
    const g = cutoutNodes('p.png', f)
    for (const id of ['2', '20', '21', '22']) expect(g[id]).toEqual(maskGraph('p.png')[id])
    expect(g['23']).toEqual({ class_type: 'ImageCrop', inputs: { image: ['20', 0], width: 600, height: 900, x: 100, y: 40 } })
    expect(g['24']).toEqual({ class_type: 'CropMask', inputs: { mask: ['22', 0], x: 100, y: 40, width: 600, height: 900 } })
    expect(g['25']).toEqual({ class_type: 'EmptyImage', inputs: { width: 1059, height: 1059, batch_size: 1, color: 16777215 } })
    expect(g[PREPARED_NODE]).toEqual({ class_type: 'ImageCompositeMasked', inputs: { destination: ['25', 0], source: ['23', 0], x: 229, y: 79, resize_source: false, mask: ['24', 0] } })
    expect(g['27']).toEqual({ class_type: 'PreviewImage', inputs: { images: [PREPARED_NODE, 0] } })
    // Nothing of it is saved on the box: both pictures are previews.
    expect(Object.values({ ...g, ...maskGraph('p.png') }).map(n => n.class_type)).not.toContain('SaveImage')
    expect([...new Set(Object.values({ ...g, ...maskGraph('p.png') }).map(n => n.class_type))].sort()).toEqual([...CUTOUT_CLASSES])
  })

  it('a box without the model is told the file, where from, where to, and why', () => {
    expect(missingCutoutModel('192.168.0.47:8188', [])).toBe(`the image box (192.168.0.47:8188) has no cut-out model yet: without it a picture's background and shadow come back as a slab under the shape. On that PC, download birefnet.safetensors (424 MB) from ${CUTOUT_MODEL_URL} into ComfyUI's models\\background_removal folder, then ask again (that folder now holds: nothing)`)
    expect(missingCutoutModel('box', Array.from({ length: 10 }, (_, i) => `m${i}`))).toContain('(that folder now holds: m0, m1, m2, m3, m4, m5, m6, m7, …)')
  })
})

describe('subjectFrame', () => {
  it('finds the box the thing fills, grows it by a hundredth of its longer side, and centres it in a square with the border the shape model expects', () => {
    // The robot of F260 as BiRefNet would see it: 600 × 900 px of a 1024 × 1024 picture.
    const f = frameOf(maskOf(1024, 1024, { x: 200, y: 60, width: 600, height: 900 }))
    expect(f.crop).toEqual({ x: 190, y: 50, width: 620, height: 920 })
    expect(f.side).toBe(Math.ceil(920 / (1 - CUTOUT_BORDER)))
    expect(f.side).toBe(1083)
    expect(f.at).toEqual({ x: (1083 - 620) >> 1, y: (1083 - 920) >> 1 })
    expect(f.share).toBeCloseTo(540_000 / (1024 * 1024), 6)
    expect(f.touches).toEqual([])
    // The crop always lies inside the picture and inside the square.
    expect(f.at.x + f.crop.width).toBeLessThanOrEqual(f.side)
    expect(f.at.y + f.crop.height).toBeLessThanOrEqual(f.side)
  })

  it('a small thing off to one side of a wide photo is centred all the same: the shape model never gets the middle of the photo instead', () => {
    const f = frameOf(maskOf(1024, 576, { x: 820, y: 300, width: 120, height: 90 }))
    expect(f.crop).toEqual({ x: 817, y: 297, width: 126, height: 96 })
    expect(f.side).toBe(149)
    expect(f.at).toEqual({ x: 11, y: 26 })
    expect(f.touches).toEqual([])
  })

  it('a thing that reaches the picture\'s edge is clamped there and the edges are named', () => {
    const f = frameOf(maskOf(200, 100, { x: 0, y: 40, width: 80, height: 60 }))
    expect(f.crop).toEqual({ x: 0, y: 38, width: 82, height: 62 })
    expect(f.touches).toEqual(['left', 'bottom'])
    expect(frameOf(maskOf(50, 50, { x: 0, y: 0, width: 50, height: 50 })).touches).toEqual(['left', 'right', 'top', 'bottom'])
    // One pixel short of the edge is still the edge: a mask is soft there.
    expect(frameOf(maskOf(100, 100, { x: 40, y: 1, width: 20, height: 98 })).touches).toEqual(['top', 'bottom'])
    expect(frameOf(maskOf(100, 100, { x: 40, y: 2, width: 20, height: 95 })).touches).toEqual([])
  })

  it('counts a pixel as the thing only when the mask is at least half sure, so a shadow\'s haze does not widen the box', () => {
    const m = maskOf(100, 100, { x: 40, y: 40, width: 20, height: 20 })
    // A faint haze along the bottom, as a soft shadow leaves.
    for (let x = 0; x < 100; x++) m.data[(95 * 100 + x) * 4] = 127
    expect(frameOf(m).crop).toEqual({ x: 38, y: 38, width: 24, height: 24 })
    for (let x = 0; x < 100; x++) m.data[(95 * 100 + x) * 4] = 128
    expect(frameOf(m).crop).toEqual({ x: 0, y: 38, width: 100, height: 60 })
  })

  it('an empty mask, or one with only a speck, is no thing', () => {
    const nothing = { ok: false, reason: 'the cut-out found nothing in the picture to make a shape of: give a picture that shows the thing clearly against its background' }
    expect(subjectFrame(maskOf(100, 100, null))).toEqual(nothing)
    expect(subjectFrame(maskOf(1024, 1024, { x: 500, y: 500, width: 30, height: 30 }))).toEqual(nothing)
    expect(subjectFrame(maskOf(1024, 1024, { x: 500, y: 500, width: 40, height: 30 })).ok).toBe(true)
  })
})

describe('readMask', () => {
  it('reads the mask ComfyUI previews (a grey PNG) into four bytes a pixel', () => {
    const r = readMask(new Uint8Array(maskPng(6, 4, { x: 1, y: 1, width: 2, height: 2 })))
    expect(r.ok && [r.mask.width, r.mask.height, r.mask.data.length]).toEqual([6, 4, 96])
    expect(r.ok && [r.mask.data[0], r.mask.data[(1 * 6 + 1) * 4], r.mask.data[(2 * 6 + 2) * 4], r.mask.data[(3 * 6 + 3) * 4]]).toEqual([0, 255, 255, 0])
    expect(readMask(new Uint8Array(PNG_1X1)).ok).toBe(true)
  })

  it('says why bytes are not a mask: no PNG, or a picture far over the working size', () => {
    const bad = readMask(new TextEncoder().encode('not a png at all'))
    expect(!bad.ok && bad.reason).toMatch(/^the cut-out mask ComfyUI sent could not be read \(/)
    const huge = readMask(new Uint8Array(maskPng(2049, 2, null)))
    expect(huge).toEqual({ ok: false, reason: 'the cut-out mask ComfyUI sent is 2049 × 2 px, not a picture of the working size' })
  })
})
