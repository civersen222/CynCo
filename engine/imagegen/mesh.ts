/**
 * engine/imagegen/mesh.ts — a 3D shape from one picture, made on the image
 * box (the owner's ask of 2026-11-30: the robot of F258 was a painted figure,
 * and boxes written by hand in OpenSCAD cannot be one).
 *
 * The shape's graph is ComfyUI's own template for Hunyuan3D 2.1
 * ("3d_hunyuan3d-v2.1", read from the box's ComfyUI 0.26.0 on 2026-11-30),
 * node for node: ImageOnlyCheckpointLoader → CLIPVisionEncode of the picture →
 * Hunyuan3Dv2Conditioning → KSampler (30 steps, cfg 5, euler/normal, on
 * ModelSamplingAuraFlow shift 1 and a 4096-token latent) → VAEDecodeHunyuan3D
 * → VoxelToMesh (surface net, 0.6) → SaveGLB. One thing is not the
 * template's: the picture the model is shown is not the upload but the thing
 * in it, cut from its background and centred on white (`cutout.ts`, F260;
 * the template shows the model the picture as it is, and a table under the
 * thing comes back as a slab). Every node is ComfyUI core; what the box must
 * be given are two model files, which nothing but its owner can put there
 * (`MESH_CHECKPOINT` and `CUTOUT_MODEL`; `boxFault` says how).
 *
 * `runMeshJob` is one job against a `ComfyClient`: check, upload, the mask,
 * the shape, fetch the GLB and the picture the model was shown. It knows
 * nothing of queues: `ImageService.makeMesh` runs it in the picture queue's
 * turn, so a picture and a shape are never on the 16 GB card together. Shape
 * only: no texture is made (a print has none), and the mesh is whatever the
 * model guessed of the sides the picture does not show.
 */
import { randomUUID } from 'node:crypto'
import { ComfyError, type ComfyClient, type HistoryEntry } from './client.js'
import { CUTOUT_CLASSES, CUTOUT_FOLDER, CUTOUT_MODEL, MASK_CAP_BYTES, PREPARED_NODE, cutoutNodes, maskGraph, missingCutoutModel, readMask, subjectFrame, type Frame, type PictureEdge } from './cutout.js'
import type { ImageRef } from './store.js'
import type { ComfyGraph } from './workflow.js'

/** The Comfy-Org repackaging of Hunyuan3D 2.1's shape model: model, vision encoder and VAE in one file. */
export const MESH_CHECKPOINT = 'hunyuan_3d_v2.1.safetensors'
export const MESH_CHECKPOINT_URL = 'https://huggingface.co/Comfy-Org/hunyuan3D_2.1_repackaged/resolve/main/hunyuan_3d_v2.1.safetensors'
/** A surface-net mesh at the finest grid is tens of megabytes of GLB (22 MB for a plain cube at 384, measured). */
export const MESH_GLB_CAP_BYTES = 384 * 1024 * 1024
/** The picture the model was shown: a white square about the working size on a side. */
export const SEEN_CAP_BYTES = 16 * 1024 * 1024
/** The first shape after a start loads 7.4 GB from the box's disk before it samples. */
export const MESH_TIMEOUT_MS = 20 * 60_000
const POLL_FAILURES_TOLERATED = 3

export type MeshDetail = 'draft' | 'standard' | 'fine'
export const MESH_DETAILS: readonly MeshDetail[] = ['draft', 'standard', 'fine']
/**
 * The grid the shape is read off: the template's 256, a coarser one for a quick look, a finer one for a print that
 * shows it. The surface's triangles grow with the square of it: a plain cube was 557,372 at 256, and at 384 (the
 * first `fine`) more than the 1,200,000 the engine reads (`SHAPE_MAX_TRIANGLES`, `engine/print3d/fromPicture.ts`)
 * and the 3D view's file route serves, so `fine` never made a shape (F261, measured on the box on 2026-11-30:
 * 94 s, then refused). 320 is about one and a half times the standard's triangles.
 */
const OCTREE: Record<MeshDetail, number> = { draft: 160, standard: 256, fine: 320 }

/** The node classes of the template's part of the shape's graph. */
const TEMPLATE_CLASSES = ['CLIPVisionEncode', 'EmptyLatentHunyuan3Dv2', 'Hunyuan3Dv2Conditioning', 'ImageOnlyCheckpointLoader', 'KSampler', 'ModelSamplingAuraFlow', 'SaveGLB', 'VAEDecodeHunyuan3D', 'VoxelToMesh'] as const
/** Every node class the two prompts of a shape use: what the box is asked about before a job. */
export const MESH_CLASSES: readonly string[] = [...new Set<string>([...TEMPLATE_CLASSES, ...CUTOUT_CLASSES])].sort()

/** ComfyUI's Hunyuan3D 2.1 template in API format, shown the uploaded picture's thing as `frame` places it. */
export function meshGraph(o: { image: string; seed: number; detail: MeshDetail; prefix: string; frame: Frame }): ComfyGraph {
  return {
    ...cutoutNodes(o.image, o.frame),
    '1': { class_type: 'ImageOnlyCheckpointLoader', inputs: { ckpt_name: MESH_CHECKPOINT } },
    '3': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 1 } },
    '13': { class_type: 'CLIPVisionEncode', inputs: { clip_vision: ['1', 1], image: [PREPARED_NODE, 0], crop: 'center' } },
    '6': { class_type: 'Hunyuan3Dv2Conditioning', inputs: { clip_vision_output: ['13', 0] } },
    '4': { class_type: 'EmptyLatentHunyuan3Dv2', inputs: { resolution: 4096, batch_size: 1 } },
    '7': {
      class_type: 'KSampler',
      inputs: { seed: o.seed, steps: 30, cfg: 5, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['3', 0], positive: ['6', 0], negative: ['6', 1], latent_image: ['4', 0] },
    },
    '8': { class_type: 'VAEDecodeHunyuan3D', inputs: { samples: ['7', 0], vae: ['1', 2], num_chunks: 8000, octree_resolution: OCTREE[o.detail] } },
    '9': { class_type: 'VoxelToMesh', inputs: { voxel: ['8', 0], algorithm: 'surface net', threshold: 0.6 } },
    '10': { class_type: 'SaveGLB', inputs: { mesh: ['9', 0], filename_prefix: o.prefix } },
  }
}

/** What the owner is told when the box has no shape model: the one step only they can take. */
export function missingCheckpoint(host: string, has: string[]): string {
  const list = has.length ? has.slice(0, 8).join(', ') + (has.length > 8 ? ', …' : '') : 'none'
  return `the image box (${host}) has no shape model yet. On that PC, download ${MESH_CHECKPOINT} (7.4 GB) from ${MESH_CHECKPOINT_URL} into ComfyUI's models\\checkpoints folder, then ask again (its checkpoints now: ${list})`
}

/**
 * Why this box cannot make a shape, or null: the shape model, every node of
 * the two prompts, the cut-out model, in that order (a ComfyUI too old for
 * the cut-out is told to update before it is asked about a folder it does
 * not have). Throws a `ComfyError` when the box does not answer.
 */
export async function boxFault(client: ComfyClient): Promise<string | null> {
  const has = await client.checkpoints()
  if (!has.includes(MESH_CHECKPOINT)) return missingCheckpoint(client.host, has)
  for (const cls of MESH_CLASSES) {
    if (!(await client.hasNode(cls))) return `ComfyUI at ${client.host} has no "${cls}" node, which a shape from a picture needs: update ComfyUI on the image box (0.26 has it)`
  }
  const cutouts = await client.models(CUTOUT_FOLDER)
  if (!cutouts.includes(CUTOUT_MODEL)) return missingCutoutModel(client.host, cutouts)
  return null
}

export type MeshAsk = {
  image: Uint8Array; imageName: string; seed: number; detail: MeshDetail; id: string; signal?: AbortSignal
  /** Run once the box has said it can make a shape and before anything is sent to it: the caller's own preparation (the service unloads the vision model here, and not for a box that cannot). */
  ready?: () => Promise<void>
}
/** What the cut-out found: how much of the picture the thing fills, and the picture's edges it runs into. */
export type CutoutNote = { share: number; touches: PictureEdge[] }
export type MeshResult =
  | { ok: true; glb: Uint8Array; genMs: number; host: string; /** The picture the shape model was shown (a PNG), or null when it could not be fetched. */ seen: Uint8Array | null; cutout: CutoutNote }
  | { ok: false; reason: string }
export type MeshClock = { pollMs: number; timeoutMs: number; now: () => number; sleep: (ms: number) => Promise<void>; log: (line: string) => void; stopped: () => boolean }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const reasonOf = (e: unknown): string => (e instanceof ComfyError ? e.reason : `the engine failed while making this shape (${e instanceof Error ? e.message : String(e)})`)

/** A GLB file: the four bytes `glTF`, then version 2. */
export function isGlb(b: Uint8Array): boolean {
  return b.length >= 12 && b[0] === 0x67 && b[1] === 0x6c && b[2] === 0x54 && b[3] === 0x46
}

/** The files of a finished prompt whose names end in `ext`, of the types given; the list under `first` is read first. */
function savedRefs(outputs: Record<string, unknown>, ext: RegExp, types: readonly string[], first: string): ImageRef[] {
  const refs: ImageRef[] = []
  for (const nodeId of Object.keys(outputs)) {
    const node = outputs[nodeId]
    if (!isObj(node)) continue
    for (const kind of [first, ...Object.keys(node).filter(k => k !== first)]) {
      const list = node[kind]
      if (!Array.isArray(list)) continue
      for (const r of list) {
        if (isObj(r) && typeof r.type === 'string' && types.includes(r.type) && typeof r.filename === 'string' && ext.test(r.filename)) {
          refs.push({ filename: r.filename, subfolder: typeof r.subfolder === 'string' ? r.subfolder : '', type: r.type as ImageRef['type'] })
        }
      }
    }
  }
  return refs
}

/**
 * The saved model of a finished prompt. SaveGLB reports it under "3d"; any
 * other list of saved files that names a `.glb` is taken too, since the key is
 * ComfyUI's to rename. Only `type: 'output'` counts.
 */
export function meshRefs(outputs: Record<string, unknown>): ImageRef[] {
  return savedRefs(outputs, /\.glb$/i, ['output'], '3d')
}

/** The previewed pictures of a finished prompt (the mask; the picture the model was shown): PreviewImage reports them under "images" as `type: 'temp'`. */
export function previewRefs(outputs: Record<string, unknown>): ImageRef[] {
  return savedRefs(outputs, /\.png$/i, ['temp', 'output'], 'images')
}

/** The sentence for a prompt ComfyUI ended in an error, from its own messages. */
function failureOf(entry: HistoryEntry): string | null {
  if (entry.status.status_str !== 'error') return null
  const msgs = Array.isArray(entry.status.messages) ? entry.status.messages : []
  for (const m of msgs) {
    if (!Array.isArray(m) || m[0] !== 'execution_error' || !isObj(m[1])) continue
    const text = typeof m[1].exception_message === 'string' ? m[1].exception_message.trim().split('\n')[0] : ''
    const node = typeof m[1].node_type === 'string' ? m[1].node_type : 'a node'
    const oom = /out of memory|OutOfMemory|CUDA error/i.test(text)
    return `ComfyUI failed in ${node}: ${text.slice(0, 200) || 'no message'}${oom ? ' (the 16 GB card was too full: something else was loaded on the image box)' : ''}`
  }
  return 'ComfyUI reported an error and said nothing about it'
}

/**
 * One shape: is the box ready (the two models, the nodes), the picture
 * uploaded, its mask made and read, the shape's graph submitted with the
 * thing's place in it, each prompt polled to its end under one cap and the
 * Stop signal, the GLB and the picture the model was shown fetched. Never
 * throws; a prompt that may still be on the server when this gives up is
 * interrupted and dequeued.
 */
export async function runMeshJob(client: ComfyClient, ask: MeshAsk, t: MeshClock): Promise<MeshResult> {
  const withdraw = async (id: string): Promise<void> => {
    try { await client.interrupt(id) } catch (e) { t.log(`[imagegen] mesh ${ask.id}: interrupting ${id} failed: ${reasonOf(e)}`) }
    try { await client.dequeue([id]) } catch (e) { t.log(`[imagegen] mesh ${ask.id}: dequeueing ${id} failed: ${reasonOf(e)}`) }
  }
  const stopped = (): string | null => (ask.signal?.aborted ? 'stopped before the shape was made' : t.stopped() ? 'the engine is shutting down' : null)
  /** One prompt to its end, under the job's cap counted from `since`: its history entry, or why there is none. */
  const finish = async (graph: ComfyGraph, since: number): Promise<{ ok: true; entry: HistoryEntry } | { ok: false; reason: string }> => {
    // A canonical uuid, as the picture jobs send: an id ComfyUI keeps as the prompt's own.
    const sent = randomUUID()
    let id: string
    try {
      id = await client.submit(graph, sent)
    } catch (e) {
      // A refusal queued nothing; anything else may have been queued with its answer lost.
      if (!(e instanceof ComfyError && e.refused)) await withdraw(sent)
      return { ok: false, reason: reasonOf(e) }
    }
    let entry: HistoryEntry | null = null
    for (let misses = 0; !entry;) {
      try {
        entry = await client.history(id)
        misses = 0
      } catch (e) {
        if (++misses >= POLL_FAILURES_TOLERATED) { await withdraw(id); return { ok: false, reason: reasonOf(e) } }
        t.log(`[imagegen] mesh ${ask.id}: history poll failed (${misses} of ${POLL_FAILURES_TOLERATED}): ${reasonOf(e)}`)
      }
      if (entry) break
      const why = stopped()
      if (why) { await withdraw(id); return { ok: false, reason: why } }
      if (t.now() - since >= t.timeoutMs) {
        await withdraw(id)
        return { ok: false, reason: `ComfyUI did not finish the shape within ${Math.round(t.timeoutMs / 60_000)} min (it may be busy with other work)` }
      }
      await t.sleep(t.pollMs)
    }
    const failure = failureOf(entry)
    return failure ? { ok: false, reason: failure } : { ok: true, entry }
  }
  try {
    const fault = await boxFault(client)
    if (fault) return { ok: false, reason: fault }
    if (ask.ready) await ask.ready()
    const uploaded = await client.uploadImage(ask.image, ask.imageName)
    const early = stopped()
    if (early) return { ok: false, reason: early }
    const since = t.now()

    const masked = await finish(maskGraph(uploaded), since)
    if (!masked.ok) return masked
    const maskRef = previewRefs(masked.entry.outputs)[0]
    if (!maskRef) return { ok: false, reason: 'ComfyUI finished the cut-out but showed no mask' }
    const mask = readMask(await client.download(maskRef, MASK_CAP_BYTES))
    if (!mask.ok) return mask
    const framed = subjectFrame(mask.mask)
    if (!framed.ok) return framed
    const { frame } = framed
    t.log(`[imagegen] mesh ${ask.id}: the thing fills ${(frame.share * 100).toFixed(0)} % of the picture (${frame.crop.width} × ${frame.crop.height} px at ${frame.crop.x}, ${frame.crop.y})${frame.touches.length ? `, cut off at the ${frame.touches.join(', ')}` : ''}`)
    const between = stopped()
    if (between) return { ok: false, reason: between }

    const shaped = await finish(meshGraph({ image: uploaded, seed: ask.seed, detail: ask.detail, prefix: `cynco/mesh-${ask.id}`, frame }), since)
    if (!shaped.ok) return shaped
    const genMs = t.now() - since
    const refs = meshRefs(shaped.entry.outputs)
    if (refs.length === 0) return { ok: false, reason: 'ComfyUI finished the shape but saved no .glb file' }
    const glb = await client.download(refs[0], MESH_GLB_CAP_BYTES, 'glb')
    // What the model was shown is for the owner's eyes; a shape is not thrown away because its picture could not be fetched.
    let seen: Uint8Array | null = null
    const seenRef = previewRefs(shaped.entry.outputs)[0]
    if (seenRef) {
      try { seen = await client.download(seenRef, SEEN_CAP_BYTES) } catch (e) { t.log(`[imagegen] mesh ${ask.id}: the picture the model was shown was not fetched: ${reasonOf(e)}`) }
    } else t.log(`[imagegen] mesh ${ask.id}: ComfyUI named no picture of what the model was shown`)
    return { ok: true, glb, genMs, host: client.host, seen, cutout: { share: frame.share, touches: frame.touches } }
  } catch (e) {
    return { ok: false, reason: reasonOf(e) }
  }
}
