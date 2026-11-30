/**
 * engine/imagegen/mesh.ts and ImageService.makeMesh: a 3D shape from one picture, made on the image box.
 * Against the stand-in ComfyUI (mockComfy.ts), which answers a graph with a SaveGLB node the way ComfyUI does:
 * the saved file under "3d" in the history entry, the GLB from /view. The real box is proved only by a live
 * run once its owner has put the shape model there; what is pinned here is the graph sent, the order of the
 * calls, every refusal's wording, and that a shape never shares the card with a picture.
 */
import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { UiSpec } from '../../bridge/protocol.js'
import { ComfyClient } from '../../imagegen/client.js'
import { MESH_CHECKPOINT, MESH_CHECKPOINT_URL, MESH_CLASSES, isGlb, meshGraph, meshRefs, missingCheckpoint, runMeshJob, type MeshClock } from '../../imagegen/mesh.js'
import { ImageService } from '../../imagegen/service.js'
import { ensureHistory } from '../../projects/history.js'
import { createProject } from '../../projects/layout.js'
import { ActivityRegistry } from '../../power/activity.js'
import { box, glbOf } from '../print3d/fixtures.js'
import { BUILTIN_CLASSES, PNG_1X1, startMockComfy, until, type MockComfy } from './mockComfy.js'

const GLB = glbOf(box(0, 0, 0, 1, 2, 3))
const READY = { checkpoints: ['sd_xl_base_1.0.safetensors', MESH_CHECKPOINT], nodes: [...BUILTIN_CLASSES, ...MESH_CLASSES], glb: GLB }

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

describe('meshGraph', () => {
  it('is ComfyUI\'s own Hunyuan3D 2.1 template, node for node, with the picture, the seed and the grid filled in', () => {
    const g = meshGraph({ image: 'cynco-shape-x.png', seed: 42, detail: 'fine', prefix: 'cynco/mesh-abc' })
    expect(Object.values(g).map(n => n.class_type).sort()).toEqual([...MESH_CLASSES])
    expect(g['1'].inputs).toEqual({ ckpt_name: 'hunyuan_3d_v2.1.safetensors' })
    expect(g['2'].inputs).toEqual({ image: 'cynco-shape-x.png' })
    expect(g['13'].inputs).toEqual({ clip_vision: ['1', 1], image: ['2', 0], crop: 'center' })
    expect(g['7'].inputs).toEqual({ seed: 42, steps: 30, cfg: 5, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['3', 0], positive: ['6', 0], negative: ['6', 1], latent_image: ['4', 0] })
    expect(g['4'].inputs).toEqual({ resolution: 4096, batch_size: 1 })
    expect(g['8'].inputs).toEqual({ samples: ['7', 0], vae: ['1', 2], num_chunks: 8000, octree_resolution: 384 })
    expect(g['9'].inputs).toEqual({ voxel: ['8', 0], algorithm: 'surface net', threshold: 0.6 })
    expect(g['10'].inputs).toEqual({ mesh: ['9', 0], filename_prefix: 'cynco/mesh-abc' })
    expect((meshGraph({ image: 'x', seed: 1, detail: 'standard', prefix: 'p' })['8'].inputs as { octree_resolution: number }).octree_resolution).toBe(256)
    expect((meshGraph({ image: 'x', seed: 1, detail: 'draft', prefix: 'p' })['8'].inputs as { octree_resolution: number }).octree_resolution).toBe(160)
  })
})

describe('meshRefs and isGlb', () => {
  it('takes the saved .glb of a finished prompt, under "3d" or any other list, and nothing that is not an output', () => {
    expect(meshRefs({ '10': { '3d': [{ filename: 'mesh-abc_00001_.glb', subfolder: 'cynco', type: 'output' }] } })).toEqual([{ filename: 'mesh-abc_00001_.glb', subfolder: 'cynco', type: 'output' }])
    expect(meshRefs({ '10': { result: [{ filename: 'a.glb', type: 'output' }] } })).toEqual([{ filename: 'a.glb', subfolder: '', type: 'output' }])
    expect(meshRefs({ '10': { '3d': [{ filename: 'a.glb', subfolder: '', type: 'temp' }], images: [{ filename: 'a.png', subfolder: '', type: 'output' }] }, '11': 'x' })).toEqual([])
  })

  it('a GLB starts with glTF', () => {
    expect(isGlb(GLB)).toBe(true)
    expect(isGlb(new Uint8Array(PNG_1X1))).toBe(false)
    expect(isGlb(new Uint8Array(3))).toBe(false)
  })
})

describe('runMeshJob', () => {
  it('checks the box, uploads the picture, submits the graph, polls, and fetches the GLB', async () => {
    mock = await startMockComfy({ ...READY, pendingPolls: 2 })
    const r = await runMeshJob(new ComfyClient(mock.url), ask(), clock())
    expect(r.ok && [...r.glb]).toEqual([...GLB])
    expect(r.ok && r.host).toBe(`127.0.0.1:${mock.port}`)
    const submitted = mock.calls.find(c => c.path === '/prompt')!.body as { prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }> }
    expect(submitted.prompt['2'].inputs.image).toBe('cynco-shape-0123456789abcdef.png')
    expect(submitted.prompt['7'].inputs.seed).toBe(7)
    expect(submitted.prompt['10'].inputs.filename_prefix).toBe('cynco/mesh-abc123')
    const order = paths()
    expect(order[0]).toBe('GET /models/checkpoints')
    expect(order.indexOf('POST /upload/image')).toBeGreaterThan(order.lastIndexOf('GET /object_info/VoxelToMesh'))
    expect(order.indexOf('POST /prompt')).toBeGreaterThan(order.indexOf('POST /upload/image'))
    expect(order[order.length - 1]).toBe('GET /view')
    expect(mock.calls[mock.calls.length - 1].query).toEqual({ filename: 'mesh-abc123_00001_.glb', subfolder: 'cynco', type: 'output' })
  })

  it('a box without the shape model: nothing is uploaded or submitted, and the owner is told the one step that is theirs', async () => {
    mock = await startMockComfy({ ...READY, checkpoints: ['sd_xl_base_1.0.safetensors'] })
    const r = await runMeshJob(new ComfyClient(mock.url), ask(), clock())
    expect(r).toEqual({ ok: false, reason: `the image box (127.0.0.1:${mock.port}) has no shape model yet. On that PC, download hunyuan_3d_v2.1.safetensors (7.4 GB) from ${MESH_CHECKPOINT_URL} into ComfyUI's models\\checkpoints folder, then ask again (its checkpoints now: sd_xl_base_1.0.safetensors)` })
    expect(paths()).toEqual(['GET /models/checkpoints'])
    expect(missingCheckpoint('box', [])).toContain('(its checkpoints now: none)')
  })

  it('a ComfyUI too old to have a node says which', async () => {
    mock = await startMockComfy({ ...READY, nodes: [...BUILTIN_CLASSES, ...MESH_CLASSES.filter(c => c !== 'VAEDecodeHunyuan3D')] })
    const r = await runMeshJob(new ComfyClient(mock.url), ask(), clock())
    expect(r).toEqual({ ok: false, reason: `ComfyUI at 127.0.0.1:${mock.port} has no "VAEDecodeHunyuan3D" node, which a shape from a picture needs: update ComfyUI on the image box (0.26 has it)` })
    expect(paths()).not.toContain('POST /prompt')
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
    mock.mode.noOutputs = true
    expect(await runMeshJob(new ComfyClient(mock.url), ask(), clock())).toEqual({ ok: false, reason: 'ComfyUI finished the shape but saved no .glb file' })
    mock.mode.noOutputs = false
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
    const before: string[] = []
    const activity = new ActivityRegistry()
    const held: string[] = []
    const begin = activity.begin.bind(activity)
    activity.begin = (kind, label) => { held.push(`${kind}:${label}`); return begin(kind, label) }
    const r = await start({ beforeTransform: async () => { before.push(paths().join(',')) }, activity }).makeMesh(meshAsk)
    expect(r.ok && isGlb(r.glb)).toBe(true)
    // The unload ran once the box had said it has the shape model, before anything was uploaded or submitted; one /free, after the model was fetched.
    expect(before).toEqual(['GET /models/checkpoints'])
    expect(paths().filter(p => p === 'POST /free')).toEqual(['POST /free'])
    expect(paths().indexOf('POST /free')).toBeGreaterThan(paths().indexOf('GET /view'))
    expect(held).toEqual(['picture:shape from a picture'])
    expect(logs.some(l => /^\[imagegen\] mesh [0-9a-f]{12}: a shape from cynco-shape-x\.png \(draft, seed 3\) on /.test(l))).toBe(true)
    expect(logs.some(l => /^\[imagegen\] mesh [0-9a-f]{12}: done in /.test(l))).toBe(true)
  })

  it('with no image box configured, or a failure, the reason comes back and nothing throws', async () => {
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
    expect(paths().filter(p => p === 'POST /prompt').length).toBe(3)
    // The shape's own prompt went out second: after the first picture, before the one asked while it waited.
    const prompts = mock.calls.filter(c => c.path === '/prompt').map(c => Object.values((c.body as { prompt: Record<string, { class_type: string }> }).prompt).some(n => n.class_type === 'SaveGLB'))
    expect(prompts).toEqual([false, true, false])
  })

  it('an engine shutting down makes no shape', async () => {
    mock = await startMockComfy(READY)
    const svc = start()
    await svc.shutdown()
    expect(await svc.makeMesh(meshAsk)).toEqual({ ok: false, reason: 'the engine is shutting down' })
    expect(paths()).not.toContain('POST /prompt')
  })
})
