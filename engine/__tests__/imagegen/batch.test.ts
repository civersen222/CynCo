// Picture batches (docs/decisions/2026-12-18-picture-batches.md): the real ImageService against the stand-in ComfyUI.
// A batch's record and pictures, LoRAs in the graph that goes out, a chat's pictures before a batch's, the stop after
// failures in a row, the end told once, the wake of a box that sleeps, the contact sheet and the gallery.
import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { UiImageEvent, UiSpec } from '../../bridge/protocol.js'
import { ensureHistory } from '../../projects/history.js'
import { createProject } from '../../projects/layout.js'
import { ImageService, type BatchAsk, type BatchEnd, type ImageServiceDeps } from '../../imagegen/service.js'
import { readSidecar } from '../../imagegen/store.js'
import { batchCounts, batchPath, expandGalleries, readBatch } from '../../imagegen/batch.js'
import { BUILTIN_WORKFLOW } from '../../imagegen/workflow.js'
import { imageDimensions } from '../../vision/imageSize.js'
import { BUILTIN_CLASSES, startMockComfy, until, type MockComfy } from './mockComfy.js'

let home: string, dir: string, slug: string
let mock: MockComfy | null = null
let service: ImageService | null = null
let events: UiImageEvent[], logs: string[], ends: BatchEnd[]

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'cynco-batch-'))
  slug = createProject(home, { name: 'Robots' }).slug
  dir = join(home, slug)
  await ensureHistory(dir)
  events = []; logs = []; ends = []
})
afterEach(async () => {
  await service?.shutdown()
  await service?.whenIdle()
  service = null
  await mock?.close()
  mock = null
  rmSync(home, { recursive: true, force: true })
})

function start(deps: Partial<ImageServiceDeps> = {}): ImageService {
  service = new ImageService({ env: { LOCALCODE_COMFYUI_URL: mock?.url ?? '' }, emit: e => events.push(e), log: l => logs.push(l), pollMs: 5, ...deps })
  service.setBatchEndListener(e => ends.push(e))
  return service
}
const where = () => ({ dir, slug, chatFile: 'c.jsonl' })
const ask = (over: Partial<BatchAsk> = {}): BatchAsk => ({ name: 'figures', prompts: [{ prompt: 'a robot figure, clay render', takes: 2 }, { prompt: 'a beetle figure, clay render', takes: 1 }], review: true, ...over })
const posts = () => mock!.calls.filter(c => c.path === '/prompt').map(c => (c.body as { prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }> }).prompt)

describe('a batch', () => {
  it('is a record and a job per picture; each picture paints, the batch ends, and the chat is told once, with its review', async () => {
    mock = await startMockComfy()
    const svc = start()
    const r = svc.startBatch(where(), ask())
    if (!r.ok) throw new Error(r.reason)
    expect(r.queued).toBe(3)
    expect(r.rec.pictures.map(p => [p.prompt, p.take])).toEqual([[0, 0], [0, 1], [1, 0]])
    // Every picture its own seed, so ComfyUI's cache never hands back one picture for two.
    expect(new Set(r.rec.pictures.map(p => p.seed)).size).toBe(3)
    expect(new Set(r.rec.pictures.map(p => p.key)).size).toBe(3)
    expect(readBatch(dir, r.rec.id)?.status).toBe('running')
    expect(readSidecar(dir, r.rec.pictures[2].key)?.batch).toEqual({ id: r.rec.id, index: 2 })
    await until(() => ends.length === 1, 'the batch to end')
    await svc.whenIdle()
    expect(posts()).toHaveLength(3)
    expect(mock.prompts).toEqual(['a robot figure, clay render', 'a robot figure, clay render', 'a beetle figure, clay render'])
    const rec = readBatch(dir, r.rec.id)!
    expect(rec.status).toBe('ended')
    // Owed, not done, until the review turn starts: the chat that was not open is handed it again when opened.
    expect(rec.reviewDue).toBe(true)
    expect(rec.reviewedAt).toBeUndefined()
    expect(svc.batchReviewsDue(where()).map(e => e.id)).toEqual([r.rec.id])
    expect(svc.batchReviewsDue({ ...where(), chatFile: 'another.jsonl' })).toEqual([])
    ends[0].reviewed?.()
    expect(readBatch(dir, r.rec.id)).toMatchObject({ reviewedAt: expect.any(String) })
    expect(readBatch(dir, r.rec.id)?.reviewDue).toBeUndefined()
    expect(svc.batchReviewsDue(where())).toEqual([])
    expect(batchCounts(dir, rec)).toMatchObject({ total: 3, done: 3, failed: 0 })
    expect(ends).toEqual([expect.objectContaining({ id: r.rec.id, status: 'ended', review: true, chatFile: 'c.jsonl', slug })])
    expect(ends[0].text).toMatch(/3 pictures — 3 done, 0 painting, 0 waiting, 0 failed/)
  })

  it('asked again, a picture already made is not painted again; a redo is never reviewed', async () => {
    mock = await startMockComfy()
    const svc = start()
    const first = svc.startBatch(where(), ask({ prompts: [{ prompt: 'a lamp', takes: 1 }] }))
    if (!first.ok) throw new Error(first.reason)
    await until(() => ends.length === 1, 'the first batch')
    await svc.whenIdle()
    const again = svc.startBatch(where(), ask({ prompts: [{ prompt: 'a lamp', takes: 1 }], redoOf: first.rec.id }))
    if (!again.ok) throw new Error(again.reason)
    expect(again.queued).toBe(0); expect(again.made).toBe(1)
    expect(again.rec.review).toBe(false)
    expect(posts()).toHaveLength(1)
  })

  it('puts LoRAs in the graph that goes out, after the checkpoint, with their strengths, and records them on the picture', async () => {
    mock = await startMockComfy({ loras: ['gta_sa.safetensors'], nodes: ['CLIPTextEncode', 'CheckpointLoaderSimple', 'EmptyLatentImage', 'KSampler', 'SaveImage', 'VAEDecode', 'LoraLoader'] })
    const svc = start()
    const r = svc.startBatch(where(), ask({ prompts: [{ prompt: 'gta_sa_style, a beach', takes: 1 }], loras: [{ name: 'gta_sa.safetensors', strength: 0.8 }] }))
    if (!r.ok) throw new Error(r.reason)
    await until(() => ends.length === 1, 'the batch')
    const [graph] = posts()
    const lora = Object.entries(graph).find(([, n]) => n.class_type === 'LoraLoader')
    expect(lora?.[1].inputs).toMatchObject({ lora_name: 'gta_sa.safetensors', strength_model: 0.8, strength_clip: 0.8, model: ['4', 0], clip: ['4', 1] })
    expect(graph['3'].inputs.model).toEqual([lora![0], 0])
    expect(readSidecar(dir, r.rec.pictures[0].key)?.loras).toEqual([{ name: 'gta_sa.safetensors', strength: 0.8 }])
    // The LoRA is part of the key: the same prompt without it is another picture.
    const plain = svc.startBatch(where(), ask({ prompts: [{ prompt: 'gta_sa_style, a beach', takes: 1 }] }))
    if (!plain.ok) throw new Error(plain.reason)
    expect(plain.rec.pictures[0].key).not.toBe(r.rec.pictures[0].key)
  })

  it('a LoRA the box does not have fails each picture by name, and three in a row stop the batch: the rest dropped, the chat told', async () => {
    mock = await startMockComfy({ loras: [] })
    const svc = start()
    const r = svc.startBatch(where(), ask({ prompts: [{ prompt: 'x', takes: 6 }], loras: [{ name: 'gone.safetensors', strength: 1 }] }))
    if (!r.ok) throw new Error(r.reason)
    await until(() => ends.length === 1, 'the stop')
    await svc.whenIdle()
    expect(posts()).toHaveLength(0)
    expect(ends[0].status).toBe('stopped')
    expect(ends[0].text).toMatch(/3 pictures in a row failed: the LoRA gone\.safetensors is not on the image server/)
    const rec = readBatch(dir, r.rec.id)!
    expect(rec.status).toBe('stopped')
    const states = rec.pictures.map(p => readSidecar(dir, p.key)?.reason ?? '')
    expect(states.slice(0, 3).every(s => /not on the image server/.test(s))).toBe(true)
    expect(states.slice(3).every(s => /the batch was stopped: 3 pictures in a row failed/.test(s))).toBe(true)
  })

  it("a picture a chat surface asks for goes before the batch's waiting pictures", async () => {
    mock = await startMockComfy({ pendingPolls: 3 })
    const svc = start()
    const r = svc.startBatch(where(), ask({ prompts: [{ prompt: 'batch picture', takes: 3 }] }))
    if (!r.ok) throw new Error(r.reason)
    await until(() => posts().length === 1, 'the first batch picture to go out')
    const spec: UiSpec = { root: 'i', elements: { i: { type: 'Image', props: { prompt: 'the owner is waiting for this', alt: 'x' } } } }
    svc.annotate(spec, { project: where(), toolId: 't', surfaceId: 's', cutOff: false }).start()
    await until(() => ends.length === 1, 'the batch')
    await svc.whenIdle()
    expect(mock.prompts).toEqual(['batch picture', 'the owner is waiting for this', 'batch picture', 'batch picture'])
  })

  it('a picture a chat asks for that a batch had queued goes first, and a stop of that batch does not drop it', async () => {
    mock = await startMockComfy({ pendingPolls: 3 })
    const svc = start()
    const a = svc.startBatch(where(), ask({ name: 'a', prompts: [{ prompt: 'x', takes: 3 }] }))
    if (!a.ok) throw new Error(a.reason)
    await until(() => posts().length === 1, 'the first picture of batch a')
    const b = svc.startBatch(where(), ask({ name: 'b', prompts: [{ prompt: 'shared', takes: 1 }] }))
    if (!b.ok) throw new Error(b.reason)
    // With the usual seed, a batch's first take is the very picture a chat Image of the same prompt asks for.
    const spec: UiSpec = { root: 'i', elements: { i: { type: 'Image', props: { prompt: 'shared', alt: 'x' } } } }
    svc.annotate(spec, { project: where(), toolId: 't', surfaceId: 's', cutOff: false }).start()
    expect((spec.elements.i as { image?: { key: string } }).image?.key).toBe(b.rec.pictures[0].key)
    expect(svc.stopBatch(dir, b.rec.id)).toMatch(/0 waiting pictures dropped/)
    await until(() => ends.length === 1, 'batch a')
    await svc.whenIdle()
    expect(mock.prompts).toEqual(['x', 'shared', 'x', 'x'])
    expect(readSidecar(dir, b.rec.pictures[0].key)?.status).toBe('done')
    expect(ends.map(e => e.id)).toEqual([a.rec.id])
  })

  // Under the same key (the pick known when the chat asked), and under the chat's 'auto' key (asked before any probe, F179).
  for (const probed of [true, false]) it(`a picture already painting for a chat is waited for, not painted again, and the batch ends only when it is made (${probed ? 'the same key' : "its 'auto' twin"})`, async () => {
    mock = await startMockComfy({ pendingPolls: 4 })
    const svc = start()
    if (probed) await svc.probe()
    const spec: UiSpec = { root: 'i', elements: { i: { type: 'Image', props: { prompt: 'a lamp', alt: 'x' } } } }
    svc.annotate(spec, { project: where(), toolId: 't', surfaceId: 's', cutOff: false }).start()
    await until(() => posts().length === 1, 'the chat picture to go out')
    const r = svc.startBatch(where(), ask({ prompts: [{ prompt: 'a lamp', takes: 1 }] }))
    if (!r.ok) throw new Error(r.reason)
    expect(r.queued).toBe(0)
    expect(r.rec.status).toBe('running')
    expect(r.note).toMatch(/0 queued, 1 already being painted for another ask/)
    await until(() => ends.length === 1, 'the batch')
    expect(posts()).toHaveLength(1)
    expect(batchCounts(dir, readBatch(dir, r.rec.id)!)).toMatchObject({ total: 1, done: 1 })
  })

  it('the same LoRAs named in another order are the same pictures', async () => {
    mock = await startMockComfy({ nodes: [...BUILTIN_CLASSES, 'LoraLoader'], loras: ['a.safetensors', 'b.safetensors'] })
    const svc = start()
    const one = svc.startBatch(where(), ask({ prompts: [{ prompt: 'p', takes: 1 }], loras: [{ name: 'b.safetensors', strength: 0.5 }, { name: 'a.safetensors', strength: 1 }] }))
    const two = svc.startBatch(where(), ask({ prompts: [{ prompt: 'p', takes: 1 }], loras: [{ name: 'a.safetensors', strength: 1 }, { name: 'b.safetensors', strength: 0.5 }] }))
    if (!one.ok || !two.ok) throw new Error('refused')
    expect(two.rec.pictures[0].key).toBe(one.rec.pictures[0].key)
    expect(one.rec.settings.loras.map(l => l.name)).toEqual(['a.safetensors', 'b.safetensors'])
  })

  it('resume never paints a picture under a key its fields no longer give: the workflow changed since', async () => {
    mock = await startMockComfy({ pendingPolls: 2 })
    const svc = start()
    const r = svc.startBatch(where(), ask({ prompts: [{ prompt: 'p', takes: 3 }] }))
    if (!r.ok) throw new Error(r.reason)
    await until(() => posts().length === 1, 'the first picture')
    svc.stopBatch(dir, r.rec.id)
    await svc.whenIdle()
    await svc.shutdown()
    const wfFile = join(home, 'workflow.json')
    writeFileSync(wfFile, JSON.stringify(BUILTIN_WORKFLOW))
    const next = start({ env: { LOCALCODE_COMFYUI_URL: mock.url, LOCALCODE_COMFYUI_WORKFLOW: wfFile } })
    const again = next.resumeBatch(where(), r.rec.id)
    if (!again.ok) throw new Error(again.reason)
    expect(again.queued).toBe(0)
    expect(again.note).toMatch(/2 cannot be painted again as they were asked/)
    await next.whenIdle()
    expect(posts()).toHaveLength(1)
  })

  it('a record planted under images/ that names a prompt it does not have, or a sampler ComfyUI lacks, is no batch', async () => {
    mock = await startMockComfy({ pendingPolls: 50 })
    const svc = start()
    const r = svc.startBatch(where(), ask({ prompts: [{ prompt: 'p', takes: 1 }] }))
    if (!r.ok) throw new Error(r.reason)
    const p = batchPath(dir, r.rec.id)
    const good = JSON.parse(readFileSync(p, 'utf8'))
    writeFileSync(p, JSON.stringify({ ...good, pictures: [{ ...good.pictures[0], prompt: 5 }] }))
    expect(readBatch(dir, r.rec.id)).toBeNull()
    writeFileSync(p, JSON.stringify({ ...good, settings: { ...good.settings, sampler: 'rm -rf' } }))
    expect(readBatch(dir, r.rec.id)).toBeNull()
    writeFileSync(p, JSON.stringify(good))
    expect(readBatch(dir, r.rec.id)?.id).toBe(r.rec.id)
  })

  it('stop drops the waiting pictures, and a stopped batch resumes what was not made', async () => {
    mock = await startMockComfy({ pendingPolls: 2 })
    const svc = start()
    const r = svc.startBatch(where(), ask({ prompts: [{ prompt: 'p', takes: 4 }] }))
    if (!r.ok) throw new Error(r.reason)
    await until(() => posts().length === 1, 'the first picture')
    expect(svc.stopBatch(dir, r.rec.id)).toMatch(/3 waiting pictures dropped/)
    await svc.whenIdle()
    expect(posts()).toHaveLength(1)
    expect(ends).toEqual([])
    const again = svc.resumeBatch(where(), r.rec.id)
    if (!again.ok) throw new Error(again.reason)
    expect(again.queued).toBe(3); expect(again.made).toBe(1)
    await until(() => ends.length === 1, 'the resumed batch')
    expect(batchCounts(dir, readBatch(dir, r.rec.id)!)).toMatchObject({ done: 4, failed: 0 })
  })

  it('refuses what cannot be a batch, before anything is written', () => {
    mock = null
    const svc = start({ env: { LOCALCODE_COMFYUI_URL: 'http://127.0.0.1:9' } })
    expect(svc.startBatch(where(), ask({ prompts: [{ prompt: 'x', takes: 201 }] }))).toEqual({ ok: false, reason: expect.stringMatching(/takes must be a whole number from 1 to 50/) })
    expect(svc.startBatch(where(), ask({ prompts: Array.from({ length: 5 }, () => ({ prompt: 'x', takes: 50 })) }))).toEqual({ ok: false, reason: expect.stringMatching(/250 pictures is more than one batch makes \(200\)/) })
    expect(svc.startBatch(where(), ask({ width: 1000 }))).toEqual({ ok: false, reason: expect.stringMatching(/width must be a multiple of 64/) })
    expect(svc.startBatch(where(), ask({ sampler: 'magic' }))).toEqual({ ok: false, reason: expect.stringMatching(/sampler "magic" is not one ComfyUI has/) })
    expect(svc.startBatch(where(), ask({ name: '  ' }))).toEqual({ ok: false, reason: 'a batch needs a "name"' })
  })
})

describe('the wake of an image box that sleeps (the owner\'s answer of 2026-12-18)', () => {
  /** A fetch that cannot reach ComfyUI until the doorman has been asked, and then can. */
  function sleepyFetch(wakeUrl: string, real: typeof fetch) {
    const asked: string[] = []
    let awake = false
    const f: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.startsWith(wakeUrl)) { asked.push(url); setTimeout(() => { awake = true }, 30); return new Response('{"up": false, "burstActive": true}', { status: 200 }) }
      if (!awake) throw new TypeError('fetch failed')
      return real(input, init)
    }
    return { f, asked }
  }

  it('wakes it through the doorman, waits for it, and paints', async () => {
    mock = await startMockComfy()
    const wakeUrl = 'https://doorman.test/wake?target=image'
    const s = sleepyFetch(wakeUrl, fetch)
    const svc = start({ env: { LOCALCODE_COMFYUI_URL: mock.url, LOCALCODE_COMFYUI_WAKE_URL: wakeUrl }, fetchFn: s.f, wakePollMs: 10, wakeWaitMs: 2000 })
    const r = svc.startBatch(where(), ask({ prompts: [{ prompt: 'p', takes: 2 }] }))
    if (!r.ok) throw new Error(r.reason)
    await until(() => ends.length === 1, 'the batch', 8000)
    expect(s.asked).toEqual([wakeUrl])
    expect(batchCounts(dir, readBatch(dir, r.rec.id)!)).toMatchObject({ done: 2, failed: 0 })
    expect(logs.some(l => /asking the doorman to wake it/.test(l))).toBe(true)
    expect(logs.some(l => /the image box answers, [\d.]+ s after the wake/.test(l))).toBe(true)
  })

  it('a box the wake does not bring back: asked once, not again for every picture, and the batch stops', async () => {
    mock = await startMockComfy()
    const wakeUrl = 'https://doorman.test/wake?target=image'
    const asked: string[] = []
    const f: typeof fetch = async (input) => { const url = String(input); if (url.startsWith(wakeUrl)) { asked.push(url); return new Response('{}', { status: 200 }) } throw new TypeError('fetch failed') }
    const svc = start({ env: { LOCALCODE_COMFYUI_URL: mock.url, LOCALCODE_COMFYUI_WAKE_URL: wakeUrl }, fetchFn: f, wakePollMs: 10, wakeWaitMs: 60 })
    const r = svc.startBatch(where(), ask({ prompts: [{ prompt: 'p', takes: 5 }] }))
    if (!r.ok) throw new Error(r.reason)
    await until(() => ends.length === 1, 'the stop', 8000)
    expect(asked).toHaveLength(1)
    expect(ends[0].status).toBe('stopped')
    expect(ends[0].text).toMatch(/ComfyUI did not answer/)
  })

  it('a box that falls asleep in the middle of a batch is woken, and the picture lost with it painted', async () => {
    mock = await startMockComfy()
    const wakeUrl = 'https://doorman.test/wake?target=image'
    const asked: string[] = []
    let asleep = false, slept = false
    const f: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.startsWith(wakeUrl)) { asked.push(url); setTimeout(() => { asleep = false }, 30); return new Response('{"up": false, "burstActive": true}', { status: 200 }) }
      // Asleep right after the first picture is made: the good probe of a minute ago is still cached.
      if (!slept && events.some(e => e.status === 'done')) { slept = true; asleep = true }
      if (asleep) throw new TypeError('fetch failed')
      return fetch(input, init)
    }
    const svc = start({ env: { LOCALCODE_COMFYUI_URL: mock.url, LOCALCODE_COMFYUI_WAKE_URL: wakeUrl }, fetchFn: f, wakePollMs: 10, wakeWaitMs: 2000 })
    const r = svc.startBatch(where(), ask({ prompts: [{ prompt: 'p', takes: 3 }] }))
    if (!r.ok) throw new Error(r.reason)
    await until(() => ends.length === 1, 'the batch', 8000)
    expect(slept).toBe(true)
    expect(asked).toHaveLength(1)
    expect(batchCounts(dir, readBatch(dir, r.rec.id)!)).toMatchObject({ done: 3, failed: 0 })
    expect(logs.some(l => /lost with the image box; queued once more, next/.test(l))).toBe(true)
  })

  it('a box the doorman says is up is not waited for: ComfyUI on it is what does not answer', async () => {
    const wakeUrl = 'https://doorman.test/wake?target=image'
    const asked: string[] = []
    const f: typeof fetch = async (input) => { const url = String(input); if (url.startsWith(wakeUrl)) { asked.push(url); return new Response('{"up": true, "burstActive": true}', { status: 200 }) } throw new TypeError('fetch failed') }
    start({ env: { LOCALCODE_COMFYUI_URL: 'http://192.0.2.1:8188', LOCALCODE_COMFYUI_WAKE_URL: wakeUrl }, fetchFn: f, wakePollMs: 10, wakeWaitMs: 60_000 })
    const r = service!.startBatch(where(), ask({ prompts: [{ prompt: 'p', takes: 1 }] }))
    if (!r.ok) throw new Error(r.reason)
    await until(() => ends.length === 1, 'the batch', 8000)
    expect(asked).toHaveLength(1)
    expect(logs.some(l => /the doorman says the image box is up/.test(l))).toBe(true)
  })

  it('a box that refuses the connection is up, and is not woken', async () => {
    const closed = await startMockComfy()
    const url = closed.url
    await closed.close()
    const wakeUrl = 'https://doorman.test/wake?target=image'
    const asked: string[] = []
    const f: typeof fetch = async (input, init) => { if (String(input).startsWith(wakeUrl)) { asked.push(String(input)); return new Response('{}', { status: 200 }) } return fetch(input, init) }
    start({ env: { LOCALCODE_COMFYUI_URL: url, LOCALCODE_COMFYUI_WAKE_URL: wakeUrl }, fetchFn: f, wakePollMs: 10, wakeWaitMs: 60_000 })
    const r = service!.startBatch(where(), ask({ prompts: [{ prompt: 'p', takes: 1 }] }))
    if (!r.ok) throw new Error(r.reason)
    await until(() => ends.length === 1, 'the batch', 8000)
    expect(ends[0].text).toMatch(/ECONNREFUSED|ConnectionRefused/)
    expect(asked).toEqual([])
  })

  it('a Stop ends the wait for the box when its models are asked for', async () => {
    const wakeUrl = 'https://doorman.test/wake?target=image'
    const f: typeof fetch = async (input) => { if (String(input).startsWith(wakeUrl)) return new Response('{"up": false}', { status: 200 }); throw new TypeError('fetch failed') }
    start({ env: { LOCALCODE_COMFYUI_URL: 'http://192.0.2.1:8188', LOCALCODE_COMFYUI_WAKE_URL: wakeUrl }, fetchFn: f, wakePollMs: 10, wakeWaitMs: 60_000 })
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 50)
    const t0 = Date.now()
    const m = await service!.boxModels({ signal: stop.signal })
    expect(m.ok).toBe(false)
    expect(Date.now() - t0).toBeLessThan(5000)
  })

  it('without a wake address nothing is woken, as before', async () => {
    const asked: string[] = []
    const f: typeof fetch = async (input) => { asked.push(String(input)); throw new TypeError('fetch failed') }
    start({ env: { LOCALCODE_COMFYUI_URL: 'http://192.0.2.1:8188' }, fetchFn: f })
    const r = service!.startBatch(where(), ask({ prompts: [{ prompt: 'p', takes: 1 }] }))
    if (!r.ok) throw new Error(r.reason)
    await until(() => ends.length === 1, 'the batch')
    expect(asked.some(u => /wake/.test(u))).toBe(false)
  })
})

describe('what the box holds', () => {
  it('kept for a start\'s check, and asked afresh when asked for fresh (MakePictures "models")', async () => {
    mock = await startMockComfy({ loras: ['a.safetensors'] })
    const svc = start()
    const loraLists = () => mock!.calls.filter(c => c.path === '/models/loras').length
    expect((await svc.boxModels()).ok).toBe(true)
    expect((await svc.boxModels()).ok).toBe(true)
    expect(loraLists()).toBe(1)
    expect((await svc.boxModels({ fresh: true })).ok).toBe(true)
    expect(loraLists()).toBe(2)
  })

  it('lists checkpoints and LoRAs with what each LoRA header says', async () => {
    mock = await startMockComfy({ loras: ['gta_sa.safetensors', 'mystery.safetensors'], loraMeta: { 'gta_sa.safetensors': { ss_base_model_version: 'sdxl_base_v1-0', 'modelspec.trigger_phrase': 'gta_sa_style' } } })
    const m = await start().boxModels()
    if (!m.ok) throw new Error(m.reason)
    expect(m.checkpoints).toEqual([{ name: 'juggernautXL_v9.safetensors', family: 'SDXL' }, { name: 'sd15.safetensors', family: 'SD 1.5' }])
    expect(m.loras).toEqual([
      { name: 'gta_sa.safetensors', family: 'SDXL', triggers: ['gta_sa_style'], title: null },
      { name: 'mystery.safetensors', family: null, triggers: [], title: null },
    ])
    expect(m.takesLoras).toBe(true)
  })
  it('once known, a start that names what the box lacks, or a LoRA of another family, is refused at once', async () => {
    mock = await startMockComfy({ loras: ['sd15style.safetensors'], loraMeta: { 'sd15style.safetensors': { ss_base_model_version: 'sd_v1' } } })
    const svc = start()
    const m = await svc.boxModels()
    if (!m.ok) throw new Error(m.reason)
    expect(svc.startBatch(where(), ask({ checkpoint: 'nope.safetensors' }))).toEqual({ ok: false, reason: expect.stringMatching(/no checkpoint "nope\.safetensors"/) })
    expect(svc.startBatch(where(), ask({ loras: [{ name: 'nope.safetensors', strength: 1 }] }))).toEqual({ ok: false, reason: expect.stringMatching(/no LoRA "nope\.safetensors"/) })
    expect(svc.startBatch(where(), ask({ checkpoint: 'juggernautXL_v9.safetensors', loras: [{ name: 'sd15style.safetensors', strength: 1 }] }))).toEqual({ ok: false, reason: expect.stringMatching(/is for SD 1\.5, and the checkpoint is SDXL/) })
  })
})

describe('the contact sheet and the gallery', () => {
  it('a sheet is one 1024-wide picture of the batch, numbered in the text; a page past the last is refused', async () => {
    mock = await startMockComfy()
    const svc = start()
    const r = svc.startBatch(where(), ask({ prompts: [{ prompt: 'p', takes: 3 }] }))
    if (!r.ok) throw new Error(r.reason)
    await until(() => ends.length === 1, 'the batch')
    const s = await svc.batchSheet(dir, r.rec.id, 1)
    if ('error' in s) throw new Error(s.error)
    expect(s.block.source.media_type).toBe('image/jpeg')
    expect(imageDimensions(new Uint8Array(Buffer.from(s.block.source.data, 'base64')))).toEqual({ width: 1024, height: 1024 })
    expect(s.text).toMatch(/^Sheet 1 of 1 of batch b-[0-9a-f]{12} "figures": pictures #1 to #3/)
    // Every picture made was read and drawn: none is a grey cell.
    expect(s.text).not.toMatch(/Grey cells/)
    expect(await svc.batchSheet(dir, r.rec.id, 2)).toEqual({ error: expect.stringMatching(/has 1 sheet \(1 to 1\)/) })
  })

  it('a Gallery becomes a caption and a grid of the batch\'s pictures, each with its state; elsewhere a line that says why not', async () => {
    mock = await startMockComfy({ pendingPolls: 50 })
    const svc = start()
    const r = svc.startBatch(where(), ask({ prompts: [{ prompt: 'p', takes: 2 }] }))
    if (!r.ok) throw new Error(r.reason)
    const spec: UiSpec = { root: 'g', elements: { g: { type: 'Gallery', props: { batch: r.rec.id, caption: 'Figures' } } } }
    svc.annotate(spec, { project: where(), toolId: 't', surfaceId: 's', cutOff: false })
    expect(spec.elements.g).toEqual({ type: 'Stack', props: { direction: 'column', gap: 'sm' }, children: ['g-text', 'g-grid'] })
    expect(spec.elements['g-grid'].children).toEqual(['g-1', 'g-2'])
    expect((spec.elements['g-text'].props as { text: string }).text).toMatch(/^Figures — \*\*figures\*\*: 0 of 2 made\./)
    const cell = spec.elements['g-1'] as { type: string; image?: { status: string; key: string; slug: string } }
    expect(cell.type).toBe('Image')
    expect(cell.image).toMatchObject({ key: r.rec.pictures[0].key, slug })
    expect(['queued', 'running']).toContain(cell.image!.status)
    const elsewhere: UiSpec = { root: 'g', elements: { g: { type: 'Gallery', props: { batch: r.rec.id } } } }
    expandGalleries(elsewhere, null)
    expect(elsewhere.elements.g).toEqual({ type: 'Text', props: { text: 'A gallery of pictures is shown in project chats only.', variant: 'muted' } })
    // The ids it adds never replace an element the model made.
    const crowded: UiSpec = { root: 'g', elements: { g: { type: 'Gallery', props: { batch: r.rec.id } }, 'g-1': { type: 'Text', props: { text: 'mine' } } } }
    expandGalleries(crowded, { dir, slug })
    expect(crowded.elements['g-1']).toEqual({ type: 'Text', props: { text: 'mine' } })
    expect(crowded.elements['g-grid'].children).toEqual(['g-1_2', 'g-2'])
    const unknown: UiSpec = { root: 'g', elements: { g: { type: 'Gallery', props: { batch: 'b-000000000000' } } } }
    expandGalleries(unknown, { dir, slug })
    expect((unknown.elements.g.props as { text: string }).text).toBe('No batch "b-000000000000" in this project.')
  })
})
