/**
 * engine/imagegen/mesh.ts and ImageService.makeMesh: a 3D shape from one picture, made on the image box.
 * Against the stand-in ComfyUI (mockComfy.ts), which answers a shape's two prompts the way ComfyUI does: the
 * mask prompt with a previewed mask, the shape prompt with the saved file under "3d" and the previewed picture
 * the model was shown, the bytes from /view. What the real box makes of a real picture is the live check's
 * (`engine/print3d/check.ts --image`); what is pinned here is the graphs sent, the order of the calls, every
 * refusal's wording, and that a shape never shares the card with a picture.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { UiSpec } from '../../bridge/protocol.js'
import { ComfyClient } from '../../imagegen/client.js'
import { CUTOUT_CLASSES, CUTOUT_MODEL_URL, maskGraph, type Frame } from '../../imagegen/cutout.js'
import { MESH_CHECKPOINT, MESH_CHECKPOINT_URL, MESH_CLASSES, boxFault, isGlb, meshGraph, meshRefs, missingCheckpoint, previewRefs, runMeshJob, type MeshClock } from '../../imagegen/mesh.js'
import { ImageService } from '../../imagegen/service.js'
import { SHAPE_MAX_TRIANGLES } from '../../print3d/fromPicture.js'
import { ensureHistory } from '../../projects/history.js'
import { createProject } from '../../projects/layout.js'
import { ActivityRegistry } from '../../power/activity.js'
import { box, glbOf } from '../print3d/fixtures.js'
import { BUILTIN_CLASSES, PNG_1X1, maskPng, startMockComfy, until, type MockComfy } from './mockComfy.js'

const GLB = glbOf(box(0, 0, 0, 1, 2, 3))
/** The second model of a shape prompt: the grid mesh of the same voxels (any GLB will do here; what it is for is engine/print3d/surface.ts's). */
const GRID = glbOf(box(0, 0, 0, 2, 2, 2))
const READY = { checkpoints: ['sd_xl_base_1.0.safetensors', MESH_CHECKPOINT], nodes: [...BUILTIN_CLASSES, ...MESH_CLASSES], glb: GLB, gridGlb: GRID }
/** The frame of the stand-in's own mask (a thing 40 × 60 px at (30, 20) of 100 × 100): grown by 2, in a square of ceil(64 / 0.85). */
const FRAME: Frame = { crop: { x: 28, y: 18, width: 44, height: 64 }, side: 76, at: { x: 16, y: 6 }, share: 0.24, touches: [] }

let mock: MockComfy | null = null
let service: ImageService | null = null
let home = ''
let logs: string[] = []
beforeEach(() => { logs = [] })
afterEach(async () => {
  await service?.shutdown()
  await service?.whenIdle()
  service = null
  await mock?.close()
  mock = null
  if (home) rmSync(home, { recursive: true, force: true })
  home = ''
})

const clock = (over: Partial<MeshClock> = {}): MeshClock => ({ pollMs: 2, timeoutMs: 5000, now: Date.now, sleep: ms => new Promise(r => setTimeout(r, ms)), log: l => logs.push(l), stopped: () => false, ...over })
const ask = (over: Record<string, unknown> = {}) => ({ image: new Uint8Array(PNG_1X1), imageName: 'cynco-shape-0123456789abcdef.png', seed: 7, detail: 'standard' as const, id: 'abc123', ...over })
const paths = () => mock!.calls.map(c => `${c.method} ${c.path}`)
type Sent = { prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }> }
const prompts = () => mock!.calls.filter(c => c.path === '/prompt').map(c => (c.body as Sent).prompt)
const classesOf = (g: Record<string, { class_type: string }>) => Object.values(g).map(n => n.class_type)

describe('meshGraph', () => {
  it('is ComfyUI\'s own Hunyuan3D 2.1 template with the seed and the grid filled in, shown the cut-out thing and not the upload', () => {
    const g = meshGraph({ image: 'cynco-shape-x.png', seed: 42, detail: 'fine', prefix: 'cynco/mesh-abc', frame: FRAME })
    expect(g['1'].inputs).toEqual({ ckpt_name: 'hunyuan_3d_v2.1.safetensors' })
    expect(g['2'].inputs).toEqual({ image: 'cynco-shape-x.png' })
    // The one departure from the template: the model looks at node 26, the thing on white (cutout.ts).
    expect(g['13'].inputs).toEqual({ clip_vision: ['1', 1], image: ['26', 0], crop: 'center' })
    expect(g['26'].class_type).toBe('ImageCompositeMasked')
    expect(g['7'].inputs).toEqual({ seed: 42, steps: 30, cfg: 5, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['3', 0], positive: ['6', 0], negative: ['6', 1], latent_image: ['4', 0] })
    expect(g['4'].inputs).toEqual({ resolution: 4096, batch_size: 1 })
    expect(g['8'].inputs).toEqual({ samples: ['7', 0], vae: ['1', 2], num_chunks: 8000, octree_resolution: 288 })
    expect(g['9'].inputs).toEqual({ voxel: ['8', 0], algorithm: 'surface net', threshold: 0.6 })
    expect(g['10'].inputs).toEqual({ mesh: ['9', 0], filename_prefix: 'cynco/mesh-abc' })
    // The other departure (F262): the same voxels meshed by ComfyUI's basic mesher and saved beside the surface.
    expect(g['11']).toEqual({ class_type: 'VoxelToMesh', inputs: { voxel: ['8', 0], algorithm: 'basic', threshold: 0.6 } })
    expect(g['12']).toEqual({ class_type: 'SaveGLB', inputs: { mesh: ['11', 0], filename_prefix: 'cynco/mesh-abc-grid' } })
    expect((meshGraph({ image: 'x', seed: 1, detail: 'standard', prefix: 'p', frame: FRAME })['8'].inputs as { octree_resolution: number }).octree_resolution).toBe(256)
    expect((meshGraph({ image: 'x', seed: 1, detail: 'draft', prefix: 'p', frame: FRAME })['8'].inputs as { octree_resolution: number }).octree_resolution).toBe(160)
  })

  it('the finest grid stays under what the engine reads, by the bulkiest thing measured on the box: a cube that fills the frame (F261)', () => {
    const grid = (detail: 'draft' | 'standard' | 'fine') => (meshGraph({ image: 'x', seed: 1, detail, prefix: 'p', frame: FRAME })['8'].inputs as { octree_resolution: number }).octree_resolution
    // That cube at grid 320: a GLB of 21,708,800 bytes, at the 17.84 bytes a triangle the robot's GLB has. Triangles grow with the square of the grid.
    const cubeAt = (g: number) => (21_708_800 / 17.84) * (g / 320) ** 2
    expect(Math.round(cubeAt(320) / 1000)).toBe(1217)
    // Run at 288 on the box the same day: 974,868 triangles as sent. The square law was right to about one in a hundred.
    expect(Math.abs(cubeAt(288) - 974_868) / 974_868).toBeLessThan(0.02)
    expect(974_868).toBeLessThan(SHAPE_MAX_TRIANGLES * 0.85)
    expect(cubeAt(grid('fine'))).toBeLessThan(SHAPE_MAX_TRIANGLES * 0.85)
    // 384, the first `fine`, and 320, the second, were over it: the shape was made and then refused.
    expect(cubeAt(384)).toBeGreaterThan(SHAPE_MAX_TRIANGLES)
    expect(cubeAt(320)).toBeGreaterThan(SHAPE_MAX_TRIANGLES)
    expect(grid('draft')).toBeLessThan(grid('standard'))
    expect(grid('standard')).toBeLessThan(grid('fine'))
  })

  it('MESH_CLASSES is every node class of a shape\'s two prompts, and nothing else', () => {
    const both = new Set([...classesOf(maskGraph('x')), ...classesOf(meshGraph({ image: 'x', seed: 1, detail: 'draft', prefix: 'p', frame: FRAME }))])
    expect([...both].sort()).toEqual([...MESH_CLASSES])
    for (const c of CUTOUT_CLASSES) expect(MESH_CLASSES).toContain(c)
  })
})

describe('meshRefs, previewRefs and isGlb', () => {
  it('takes the saved .glb of a finished prompt, under "3d" or any other list, and nothing that is not an output', () => {
    expect(meshRefs({ '10': { '3d': [{ filename: 'mesh-abc_00001_.glb', subfolder: 'cynco', type: 'output' }] } })).toEqual([{ filename: 'mesh-abc_00001_.glb', subfolder: 'cynco', type: 'output' }])
    expect(meshRefs({ '10': { result: [{ filename: 'a.glb', type: 'output' }] } })).toEqual([{ filename: 'a.glb', subfolder: '', type: 'output' }])
    expect(meshRefs({ '10': { '3d': [{ filename: 'a.glb', subfolder: '', type: 'temp' }], images: [{ filename: 'a.png', subfolder: '', type: 'output' }] }, '11': 'x' })).toEqual([])
  })

  it('takes a previewed picture (a temp file under "images"), and no model and no input file', () => {
    expect(previewRefs({ '10': { '3d': [{ filename: 'a.glb', subfolder: 'cynco', type: 'output' }] }, '27': { images: [{ filename: 'ComfyUI_temp_x_00001_.png', subfolder: '', type: 'temp' }] } })).toEqual([{ filename: 'ComfyUI_temp_x_00001_.png', subfolder: '', type: 'temp' }])
    expect(previewRefs({ '27': { images: [{ filename: 'a.png', subfolder: '', type: 'input' }, { filename: 'b.jpg', subfolder: '', type: 'temp' }] } })).toEqual([])
  })

  it('a GLB starts with glTF', () => {
    expect(isGlb(GLB)).toBe(true)
    expect(isGlb(new Uint8Array(PNG_1X1))).toBe(false)
    expect(isGlb(new Uint8Array(3))).toBe(false)
  })
})

describe('runMeshJob', () => {
  it('checks the box, uploads the picture, asks for its mask, submits the shape with the thing\'s place in it, and fetches the GLB and what the model was shown', async () => {
    mock = await startMockComfy({ ...READY, pendingPolls: 2 })
    let readyAt: string[] | null = null
    const r = await runMeshJob(new ComfyClient(mock.url), ask({ ready: async () => { readyAt = paths() } }), clock())
    expect(r.ok && [...r.glb]).toEqual([...GLB])
    expect(r.ok && r.grid && [...r.grid]).toEqual([...GRID])
    expect(r.ok && r.host).toBe(`127.0.0.1:${mock.port}`)
    expect(r.ok && r.seen && [...r.seen]).toEqual([...PNG_1X1])
    expect(r.ok && r.cutout).toEqual({ share: 0.24, touches: [] })
    const [first, second] = prompts()
    expect(prompts().length).toBe(2)
    // The mask prompt: the picture scaled, its foreground mask, previewed; no shape model in it.
    expect(first).toEqual(maskGraph('cynco-shape-0123456789abcdef.png') as never)
    expect(classesOf(first)).not.toContain('ImageOnlyCheckpointLoader')
    // The shape prompt: the same picture and mask nodes under the same ids, then the crop and the square the engine worked out from the mask.
    expect(second).toEqual(meshGraph({ image: 'cynco-shape-0123456789abcdef.png', seed: 7, detail: 'standard', prefix: 'cynco-shapes/abc123', frame: FRAME }) as never)
    // Both models go into a folder of ComfyUI's output that holds nothing else: all of it can be deleted on the box at any time.
    expect([second['10'].inputs.filename_prefix, second['12'].inputs.filename_prefix]).toEqual(['cynco-shapes/abc123', 'cynco-shapes/abc123-grid'])
    for (const id of ['2', '20', '21', '22']) expect(second[id]).toEqual(first[id])
    expect(second['23'].inputs).toEqual({ image: ['20', 0], width: 44, height: 64, x: 28, y: 18 })
    expect(second['24'].inputs).toEqual({ mask: ['22', 0], x: 28, y: 18, width: 44, height: 64 })
    expect(second['25'].inputs).toEqual({ width: 76, height: 76, batch_size: 1, color: 0xffffff })
    expect(second['26'].inputs).toEqual({ destination: ['25', 0], source: ['23', 0], x: 16, y: 6, resize_source: false, mask: ['24', 0] })
    const order = paths()
    expect(order[0]).toBe('GET /models/checkpoints')
    // The caller's own preparation ran once every check had passed and before anything was sent.
    expect(readyAt![readyAt!.length - 1]).toBe('GET /models/background_removal')
    expect(readyAt!.some(p => p.startsWith('POST '))).toBe(false)
    expect(order.indexOf('POST /upload/image')).toBe(readyAt!.length)
    expect(order.indexOf('POST /prompt')).toBeGreaterThan(order.indexOf('POST /upload/image'))
    // Four fetches: the mask between the two prompts, then the model, its grid mesh and the picture it was shown.
    const views = mock.calls.filter(c => c.path === '/view').map(c => c.query)
    expect(views).toEqual([
      { filename: 'ComfyUI_temp_mask_00001_.png', subfolder: '', type: 'temp' },
      { filename: 'abc123_00001_.glb', subfolder: 'cynco-shapes', type: 'output' },
      { filename: 'abc123-grid_00001_.glb', subfolder: 'cynco-shapes', type: 'output' },
      { filename: 'ComfyUI_temp_seen_00001_.png', subfolder: '', type: 'temp' },
    ])
    expect(order.lastIndexOf('POST /prompt')).toBeGreaterThan(order.indexOf('GET /view'))
    expect(logs).toContain('[imagegen] mesh abc123: the thing fills 24 % of the picture (44 × 64 px at 28, 18)')
  })

  it('a thing that runs off the picture is said, in the result and the log', async () => {
    mock = await startMockComfy({ ...READY, mask: maskPng(100, 80, { x: 0, y: 30, width: 50, height: 50 }) })
    const r = await runMeshJob(new ComfyClient(mock.url), ask(), clock())
    expect(r.ok && r.cutout).toEqual({ share: 0.3125, touches: ['left', 'bottom'] })
    expect(logs.some(l => l.endsWith(', cut off at the left, bottom'))).toBe(true)
  })

  it('a box without the shape model: nothing is uploaded or submitted, and the owner is told the one step that is theirs', async () => {
    mock = await startMockComfy({ ...READY, checkpoints: ['sd_xl_base_1.0.safetensors'] })
    let prepared = 0
    const r = await runMeshJob(new ComfyClient(mock.url), ask({ ready: async () => { prepared++ } }), clock())
    expect(r).toEqual({ ok: false, reason: `the image box (127.0.0.1:${mock.port}) has no shape model yet. On that PC, download hunyuan_3d_v2.1.safetensors (7.4 GB) from ${MESH_CHECKPOINT_URL} into ComfyUI's models\\checkpoints folder, then ask again (its checkpoints now: sd_xl_base_1.0.safetensors)` })
    expect(paths()).toEqual(['GET /models/checkpoints'])
    expect(prepared).toBe(0)
    expect(missingCheckpoint('box', [])).toContain('(its checkpoints now: none)')
  })

  it('a box without the cut-out model: the same, with that step and why it matters (F260)', async () => {
    mock = await startMockComfy({ ...READY, cutoutModels: ['other.safetensors'] })
    let prepared = 0
    const r = await runMeshJob(new ComfyClient(mock.url), ask({ ready: async () => { prepared++ } }), clock())
    expect(r).toEqual({ ok: false, reason: `the image box (127.0.0.1:${mock.port}) has no cut-out model yet: without it a picture's background and shadow come back as a slab under the shape. On that PC, download birefnet.safetensors (424 MB) from ${CUTOUT_MODEL_URL} into ComfyUI's models\\background_removal folder, then ask again (that folder now holds: other.safetensors)` })
    expect(paths().filter(p => p.startsWith('POST '))).toEqual([])
    expect(paths()[paths().length - 1]).toBe('GET /models/background_removal')
    expect(prepared).toBe(0)
    mock.mode.cutoutModels = []
    expect(await boxFault(new ComfyClient(mock.url))).toContain('(that folder now holds: nothing)')
    mock.mode.cutoutModels = ['birefnet.safetensors']
    expect(await boxFault(new ComfyClient(mock.url))).toBeNull()
  })

  it('a ComfyUI too old to have a node says which, before it is asked about a model folder it may not have', async () => {
    mock = await startMockComfy({ ...READY, nodes: [...BUILTIN_CLASSES, ...MESH_CLASSES.filter(c => c !== 'VAEDecodeHunyuan3D')] })
    const r = await runMeshJob(new ComfyClient(mock.url), ask(), clock())
    expect(r).toEqual({ ok: false, reason: `ComfyUI at 127.0.0.1:${mock.port} has no "VAEDecodeHunyuan3D" node, which a shape from a picture needs: update ComfyUI on the image box (0.26 has it)` })
    expect(paths()).not.toContain('POST /prompt')
    mock.mode.nodes = [...BUILTIN_CLASSES, ...MESH_CLASSES.filter(c => c !== 'RemoveBackground')]
    const old = await runMeshJob(new ComfyClient(mock.url), ask(), clock())
    expect(!old.ok && old.reason).toContain('has no "RemoveBackground" node')
    expect(paths()).not.toContain('GET /models/background_removal')
  })

  it('a mask with nothing in it, a mask that is no picture, and no mask at all: no shape is asked for', async () => {
    mock = await startMockComfy({ ...READY, mask: maskPng(100, 100, null) })
    expect(await runMeshJob(new ComfyClient(mock.url), ask(), clock())).toEqual({ ok: false, reason: 'the cut-out found nothing in the picture to make a shape of: give a picture that shows the thing clearly against its background' })
    expect(prompts().length).toBe(1)
    mock.mode.mask = null
    expect(await runMeshJob(new ComfyClient(mock.url), ask(), clock())).toEqual({ ok: false, reason: 'ComfyUI sent a 18-byte file that is not a PNG' })
    mock.mode.noPreview = true
    expect(await runMeshJob(new ComfyClient(mock.url), ask(), clock())).toEqual({ ok: false, reason: 'ComfyUI finished the cut-out but showed no mask' })
    expect(prompts().every(p => !classesOf(p).includes('SaveGLB'))).toBe(true)
  })

  it('a shape whose shown picture cannot be fetched is still the shape, and the log says what was not fetched', async () => {
    mock = await startMockComfy(READY)
    const client = new ComfyClient(mock.url)
    const download = client.download.bind(client)
    client.download = async (ref, max, kind) => {
      if (ref.filename.includes('_seen_')) throw new Error('the socket closed')
      return download(ref, max, kind)
    }
    const r = await runMeshJob(client, ask(), clock())
    expect(r.ok && isGlb(r.glb)).toBe(true)
    expect(r.ok && r.seen).toBeNull()
    expect(logs.some(l => l.startsWith('[imagegen] mesh abc123: the picture the model was shown was not fetched: '))).toBe(true)
  })

  it('a shape whose grid mesh is not saved, or is no model, is still the shape: the grid is null and the log says which', async () => {
    mock = await startMockComfy({ ...READY, gridGlb: 'none' })
    const none = await runMeshJob(new ComfyClient(mock.url), ask(), clock())
    expect(none.ok && [isGlb(none.glb), none.grid]).toEqual([true, null])
    expect(logs).toContain('[imagegen] mesh abc123: ComfyUI saved no grid mesh')
    mock.mode.gridGlb = null
    const junk = await runMeshJob(new ComfyClient(mock.url), ask(), clock())
    expect(junk.ok && [isGlb(junk.glb), junk.grid]).toEqual([true, null])
    expect(logs).toContain('[imagegen] mesh abc123: the grid mesh was not fetched: ComfyUI sent a 23-byte file that is not a GLB model')
    // The surface itself is never taken from the grid mesh's file: with no surface saved there is no shape.
    mock.mode.gridGlb = GRID
    mock.mode.filename = 'surface.bin'
    expect(await runMeshJob(new ComfyClient(mock.url), ask(), clock())).toEqual({ ok: false, reason: 'ComfyUI finished the shape but saved no .glb file' })
  })

  it('Stop while the box works: the prompt is interrupted and dequeued, and nothing is fetched', async () => {
    mock = await startMockComfy({ ...READY, neverFinish: true })
    const stop = new AbortController()
    const running = runMeshJob(new ComfyClient(mock.url), ask({ signal: stop.signal }), clock())
    await until(() => paths().filter(p => p.startsWith('GET /history/')).length >= 2, 'two polls')
    stop.abort()
    expect(await running).toEqual({ ok: false, reason: 'stopped before the shape was made' })
    expect(paths().slice(-2)).toEqual(['POST /interrupt', 'POST /queue'])
    expect(paths()).not.toContain('GET /view')
  })

  it('Stop between the mask and the shape: the shape is never submitted', async () => {
    mock = await startMockComfy(READY)
    const stop = new AbortController()
    const client = new ComfyClient(mock.url)
    const download = client.download.bind(client)
    client.download = async (ref, max, kind) => { const b = await download(ref, max, kind); stop.abort(); return b }
    expect(await runMeshJob(client, ask({ signal: stop.signal }), clock())).toEqual({ ok: false, reason: 'stopped before the shape was made' })
    expect(prompts().length).toBe(1)
  })

  it('a box that never finishes is given up on at the cap, and the prompt withdrawn', async () => {
    mock = await startMockComfy({ ...READY, neverFinish: true })
    const r = await runMeshJob(new ComfyClient(mock.url), ask(), clock({ timeoutMs: 60_000 * 0.001 }))
    expect(r.ok).toBe(false)
    expect(!r.ok && r.reason).toMatch(/^ComfyUI did not finish the shape within \d+ min \(it may be busy with other work\)$/)
    expect(paths().slice(-2)).toEqual(['POST /interrupt', 'POST /queue'])
  })

  it('an out-of-memory error on the box is said as what it means; any other error in ComfyUI\'s words', async () => {
    mock = await startMockComfy({ ...READY, executionError: { node_id: '7', node_type: 'KSampler', exception_message: 'CUDA out of memory. Tried to allocate 2.00 GiB\nmore lines' } })
    expect(await runMeshJob(new ComfyClient(mock.url), ask(), clock())).toEqual({ ok: false, reason: 'ComfyUI failed in KSampler: CUDA out of memory. Tried to allocate 2.00 GiB (the 16 GB card was too full: something else was loaded on the image box)' })
    // As the real box answered on 2026-11-30, its disk full: said as what it means, with what can be deleted there.
    mock.mode.executionError = { node_id: '10', node_type: 'SaveGLB', exception_message: '[Errno 28] No space left on device' }
    expect(await runMeshJob(new ComfyClient(mock.url), ask(), clock())).toEqual({ ok: false, reason: 'ComfyUI failed in SaveGLB: [Errno 28] No space left on device (the image PC\'s disk is full: free space on the drive ComfyUI is on. Every file in its output\\cynco-shapes folder is a shape CynCo has already fetched and can be deleted)' })
    mock.mode.executionError = { node_id: '2', node_type: 'LoadImage', exception_message: 'cannot identify image file' }
    expect(await runMeshJob(new ComfyClient(mock.url), ask(), clock())).toEqual({ ok: false, reason: 'ComfyUI failed in LoadImage: cannot identify image file' })
  })

  it('a refusal, no saved file, and a file that is no model are each said', async () => {
    mock = await startMockComfy({ ...READY, refuse: { error: { message: 'Prompt outputs failed validation' }, node_errors: { '1': { class_type: 'ImageOnlyCheckpointLoader', errors: [{ message: 'Value not in list', details: 'ckpt_name' }] } } } })
    const refused = await runMeshJob(new ComfyClient(mock.url), ask(), clock())
    expect(refused).toEqual({ ok: false, reason: 'ComfyUI refused the workflow: Prompt outputs failed validation; node 1 (ImageOnlyCheckpointLoader): Value not in list: ckpt_name' })
    // A refusal queued nothing: there is nothing to withdraw.
    expect(paths()).not.toContain('POST /interrupt')
    mock.mode.refuse = null
    mock.mode.filename = 'not-a-model.bin'
    expect(await runMeshJob(new ComfyClient(mock.url), ask(), clock())).toEqual({ ok: false, reason: 'ComfyUI finished the shape but saved no .glb file' })
    mock.mode.filename = null
    mock.mode.glb = null
    expect(await runMeshJob(new ComfyClient(mock.url), ask(), clock())).toEqual({ ok: false, reason: 'ComfyUI sent a 19-byte file that is not a GLB model' })
  })
})

describe('ImageService.makeMesh', () => {
  function start(over: { env?: NodeJS.ProcessEnv; beforeTransform?: () => Promise<void>; activity?: ActivityRegistry } = {}): ImageService {
    service = new ImageService({ env: { LOCALCODE_COMFYUI_URL: mock?.url ?? '' }, emit: () => {}, log: l => logs.push(l), pollMs: 2, ...over })
    return service
  }
  const meshAsk = { image: new Uint8Array(PNG_1X1), imageName: 'cynco-shape-x.png', seed: 3, detail: 'draft' as const }

  it('makes the shape with the vision model unloaded first and the card freed after, as one activity', async () => {
    mock = await startMockComfy(READY)
    const before: string[][] = []
    const activity = new ActivityRegistry()
    const held: string[] = []
    const begin = activity.begin.bind(activity)
    activity.begin = (kind, label) => { held.push(`${kind}:${label}`); return begin(kind, label) }
    const r = await start({ beforeTransform: async () => { before.push(paths()) }, activity }).makeMesh(meshAsk)
    expect(r.ok && isGlb(r.glb)).toBe(true)
    expect(r.ok && r.cutout).toEqual({ share: 0.24, touches: [] })
    // The unload ran once, after the box had said it has both models and every node, before anything was uploaded or submitted; one /free, after the last fetch.
    expect(before.length).toBe(1)
    expect(before[0][0]).toBe('GET /models/checkpoints')
    expect(before[0][before[0].length - 1]).toBe('GET /models/background_removal')
    expect(before[0].some(p => p.startsWith('POST '))).toBe(false)
    expect(paths().filter(p => p === 'POST /free')).toEqual(['POST /free'])
    expect(paths().indexOf('POST /free')).toBeGreaterThan(paths().lastIndexOf('GET /view'))
    expect(held).toEqual(['picture:shape from a picture'])
    expect(logs.some(l => /^\[imagegen\] mesh [0-9a-f]{12}: a shape from cynco-shape-x\.png \(draft, seed 3\) on /.test(l))).toBe(true)
    expect(logs.some(l => /^\[imagegen\] mesh [0-9a-f]{12}: done in /.test(l))).toBe(true)
  })

  it('with no image box configured, or a box that cannot make a shape, the reason comes back and nothing is unloaded or freed', async () => {
    const off = await start({ env: {} }).makeMesh(meshAsk)
    expect(off.ok).toBe(false)
    expect(!off.ok && off.reason).toContain('LOCALCODE_COMFYUI_URL')
    await service!.shutdown()
    mock = await startMockComfy({ ...READY, checkpoints: [] })
    let unloaded = 0
    const none = await start({ beforeTransform: async () => { unloaded++ } }).makeMesh(meshAsk)
    expect(!none.ok && none.reason).toContain('has no shape model yet')
    // Asked before anything else: the vision model is not unloaded, and nothing is freed, for a shape that cannot be made.
    expect(paths()).toEqual(['GET /models/checkpoints'])
    expect(unloaded).toBe(0)
    await service!.shutdown()
    await mock.close()
    mock = await startMockComfy({ ...READY, cutoutModels: [] })
    const noCutout = await start({ beforeTransform: async () => { unloaded++ } }).makeMesh(meshAsk)
    expect(!noCutout.ok && noCutout.reason).toContain('has no cut-out model yet')
    expect(paths().filter(p => p.startsWith('POST '))).toEqual([])
    expect(unloaded).toBe(0)
    expect(logs.some(l => /^\[imagegen\] mesh [0-9a-f]{12}: failed: the image box \(.*\) has no cut-out model yet/.test(l))).toBe(true)
  })

  it('a shape waits for the picture being painted, and a picture asked meanwhile waits for the shape: never two prompts on the box', async () => {
    mock = await startMockComfy({ ...READY, pendingPolls: 6 })
    home = mkdtempSync(join(tmpdir(), 'cynco-mesh-svc-'))
    const slug = createProject(home, { name: 'Zoo' }).slug
    const dir = join(home, slug)
    await ensureHistory(dir)
    const svc = start()
    const spec = (prompt: string): UiSpec => ({ root: 'i', elements: { i: { type: 'Image', props: { prompt, alt: 'x' } } } })
    const at = (n: number) => ({ project: { dir, slug, chatFile: 'c.jsonl' }, toolId: `t${n}`, surfaceId: `s${n}`, cutOff: false })
    svc.annotate(spec('a robot, front view'), at(1)).start()
    await until(() => paths().includes('POST /prompt'), 'the picture to be submitted')
    const shape = svc.makeMesh(meshAsk)
    svc.annotate(spec('a robot, side view'), at(2)).start()
    expect((await shape).ok).toBe(true)
    await svc.whenIdle()
    expect(mock.maxInFlight).toBe(1)
    expect(paths().filter(p => p === 'POST /prompt').length).toBe(4)
    // The shape's two prompts went out together, second and third: after the first picture, before the one asked while it waited.
    const kinds = prompts().map(p => (classesOf(p).includes('SaveGLB') ? 'shape' : classesOf(p).includes('RemoveBackground') ? 'mask' : 'picture'))
    expect(kinds).toEqual(['picture', 'mask', 'shape', 'picture'])
  })

  it('an engine shutting down makes no shape', async () => {
    mock = await startMockComfy(READY)
    const svc = start()
    await svc.shutdown()
    expect(await svc.makeMesh(meshAsk)).toEqual({ ok: false, reason: 'the engine is shutting down' })
    expect(paths()).not.toContain('POST /prompt')
  })
})
