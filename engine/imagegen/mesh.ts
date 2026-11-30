/**
 * engine/imagegen/mesh.ts — a 3D shape from one picture, made on the image
 * box (the owner's ask of 2026-11-30: the robot of F258 was a painted figure,
 * and boxes written by hand in OpenSCAD cannot be one).
 *
 * The graph is ComfyUI's own template for Hunyuan3D 2.1 ("3d_hunyuan3d-v2.1",
 * read from the box's ComfyUI 0.26.0 on 2026-11-30), node for node:
 * ImageOnlyCheckpointLoader → CLIPVisionEncode of the picture →
 * Hunyuan3Dv2Conditioning → KSampler (30 steps, cfg 5, euler/normal, on
 * ModelSamplingAuraFlow shift 1 and a 4096-token latent) → VAEDecodeHunyuan3D
 * → VoxelToMesh (surface net, 0.6) → SaveGLB. Every node is ComfyUI core; the
 * one thing the box must be given is the checkpoint, which nothing but its
 * owner can put there (`MESH_CHECKPOINT`, `missingCheckpoint` says how).
 *
 * `runMeshJob` is one job against a `ComfyClient`: check, upload, submit,
 * poll, fetch the GLB. It knows nothing of queues: `ImageService.makeMesh`
 * runs it in the picture queue's turn, so a picture and a shape are never on
 * the 16 GB card together. Shape only: no texture is made (a print has none),
 * and the mesh is whatever the model guessed of the sides the picture does not
 * show.
 */
import { randomUUID } from 'node:crypto'
import { ComfyError, type ComfyClient, type HistoryEntry } from './client.js'
import type { ImageRef } from './store.js'
import type { ComfyGraph } from './workflow.js'

/** The Comfy-Org repackaging of Hunyuan3D 2.1's shape model: model, vision encoder and VAE in one file. */
export const MESH_CHECKPOINT = 'hunyuan_3d_v2.1.safetensors'
export const MESH_CHECKPOINT_URL = 'https://huggingface.co/Comfy-Org/hunyuan3D_2.1_repackaged/resolve/main/hunyuan_3d_v2.1.safetensors'
/** A surface-net mesh at octree 384 is tens of megabytes of GLB. */
export const MESH_GLB_CAP_BYTES = 384 * 1024 * 1024
/** The first shape after a start loads 7.4 GB from the box's disk before it samples. */
export const MESH_TIMEOUT_MS = 20 * 60_000
const POLL_FAILURES_TOLERATED = 3

export type MeshDetail = 'draft' | 'standard' | 'fine'
export const MESH_DETAILS: readonly MeshDetail[] = ['draft', 'standard', 'fine']
/** The grid the shape is read off: the template's 256, a coarser one for a quick look, a finer one for a print that shows it. */
const OCTREE: Record<MeshDetail, number> = { draft: 160, standard: 256, fine: 384 }

/** The node classes of the graph: what the box is asked about before a job. */
export const MESH_CLASSES = ['CLIPVisionEncode', 'EmptyLatentHunyuan3Dv2', 'Hunyuan3Dv2Conditioning', 'ImageOnlyCheckpointLoader', 'KSampler', 'LoadImage', 'ModelSamplingAuraFlow', 'SaveGLB', 'VAEDecodeHunyuan3D', 'VoxelToMesh'] as const

/** ComfyUI's Hunyuan3D 2.1 template in API format, for one uploaded picture. */
export function meshGraph(o: { image: string; seed: number; detail: MeshDetail; prefix: string }): ComfyGraph {
  return {
    '1': { class_type: 'ImageOnlyCheckpointLoader', inputs: { ckpt_name: MESH_CHECKPOINT } },
    '2': { class_type: 'LoadImage', inputs: { image: o.image } },
    '3': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['1', 0], shift: 1 } },
    '13': { class_type: 'CLIPVisionEncode', inputs: { clip_vision: ['1', 1], image: ['2', 0], crop: 'center' } },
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

export type MeshAsk = { image: Uint8Array; imageName: string; seed: number; detail: MeshDetail; id: string; signal?: AbortSignal }
export type MeshResult = { ok: true; glb: Uint8Array; genMs: number; host: string } | { ok: false; reason: string }
export type MeshClock = { pollMs: number; timeoutMs: number; now: () => number; sleep: (ms: number) => Promise<void>; log: (line: string) => void; stopped: () => boolean }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const reasonOf = (e: unknown): string => (e instanceof ComfyError ? e.reason : `the engine failed while making this shape (${e instanceof Error ? e.message : String(e)})`)

/** A GLB file: the four bytes `glTF`, then version 2. */
export function isGlb(b: Uint8Array): boolean {
  return b.length >= 12 && b[0] === 0x67 && b[1] === 0x6c && b[2] === 0x54 && b[3] === 0x46
}

/**
 * The saved model of a finished prompt. SaveGLB reports it under "3d"; any
 * other list of saved files that names a `.glb` is taken too, since the key is
 * ComfyUI's to rename. Only `type: 'output'` counts.
 */
export function meshRefs(outputs: Record<string, unknown>): ImageRef[] {
  const refs: ImageRef[] = []
  for (const nodeId of Object.keys(outputs)) {
    const node = outputs[nodeId]
    if (!isObj(node)) continue
    for (const kind of ['3d', ...Object.keys(node).filter(k => k !== '3d')]) {
      const list = node[kind]
      if (!Array.isArray(list)) continue
      for (const r of list) {
        if (isObj(r) && r.type === 'output' && typeof r.filename === 'string' && /\.glb$/i.test(r.filename)) {
          refs.push({ filename: r.filename, subfolder: typeof r.subfolder === 'string' ? r.subfolder : '', type: 'output' })
        }
      }
    }
  }
  return refs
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
 * One shape: is the box ready (the checkpoint, the nodes), the picture
 * uploaded, the graph submitted, the prompt polled to its end under the cap
 * and the Stop signal, the GLB fetched. Never throws; a prompt that may still
 * be on the server when this gives up is interrupted and dequeued.
 */
export async function runMeshJob(client: ComfyClient, ask: MeshAsk, t: MeshClock): Promise<MeshResult> {
  const withdraw = async (id: string): Promise<void> => {
    try { await client.interrupt(id) } catch (e) { t.log(`[imagegen] mesh ${ask.id}: interrupting ${id} failed: ${reasonOf(e)}`) }
    try { await client.dequeue([id]) } catch (e) { t.log(`[imagegen] mesh ${ask.id}: dequeueing ${id} failed: ${reasonOf(e)}`) }
  }
  const stopped = (): string | null => (ask.signal?.aborted ? 'stopped before the shape was made' : t.stopped() ? 'the engine is shutting down' : null)
  try {
    const has = await client.checkpoints()
    if (!has.includes(MESH_CHECKPOINT)) return { ok: false, reason: missingCheckpoint(client.host, has) }
    for (const cls of MESH_CLASSES) {
      if (!(await client.hasNode(cls))) return { ok: false, reason: `ComfyUI at ${client.host} has no "${cls}" node, which a shape from a picture needs: update ComfyUI on the image box (0.26 has it)` }
    }
    const uploaded = await client.uploadImage(ask.image, ask.imageName)
    const early = stopped()
    if (early) return { ok: false, reason: early }
    // A canonical uuid, as the picture jobs send: an id ComfyUI keeps as the prompt's own.
    const sent = randomUUID()
    let id: string
    try {
      id = await client.submit(meshGraph({ image: uploaded, seed: ask.seed, detail: ask.detail, prefix: `cynco/mesh-${ask.id}` }), sent)
    } catch (e) {
      // A refusal queued nothing; anything else may have been queued with its answer lost.
      if (!(e instanceof ComfyError && e.refused)) await withdraw(sent)
      return { ok: false, reason: reasonOf(e) }
    }
    const submitAt = t.now()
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
      if (t.now() - submitAt >= t.timeoutMs) {
        await withdraw(id)
        return { ok: false, reason: `ComfyUI did not finish the shape within ${Math.round(t.timeoutMs / 60_000)} min (it may be busy with other work)` }
      }
      await t.sleep(t.pollMs)
    }
    const genMs = t.now() - submitAt
    const failure = failureOf(entry)
    if (failure) return { ok: false, reason: failure }
    const refs = meshRefs(entry.outputs)
    if (refs.length === 0) return { ok: false, reason: 'ComfyUI finished the shape but saved no .glb file' }
    const glb = await client.download(refs[0], MESH_GLB_CAP_BYTES, 'glb')
    return { ok: true, glb, genMs, host: client.host }
  } catch (e) {
    return { ok: false, reason: reasonOf(e) }
  }
}
