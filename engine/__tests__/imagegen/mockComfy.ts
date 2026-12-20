/**
 * A ComfyUI stand-in on a real `node:http` server (port 0), faithful to the
 * routes and shapes engine/imagegen uses: /system_stats, /models/checkpoints
 * (and /models/background_removal; 404 for a folder it does not have),
 * /object_info/<class> ({} for a class it lacks), POST /prompt (a canonical
 * uuid prompt_id is honoured; 400 with node_errors on request, or for a
 * ckpt_name it does not list when `checkCheckpoints` is on), /history/<id>
 * ({} while pending, then an entry with outputs and timestamped
 * status.messages), /view (PNG bytes, or an oversized / non-PNG body),
 * POST /interrupt and POST /queue. A shape's two prompts (engine/imagegen/
 * mesh.ts) are answered as ComfyUI answers them: the mask prompt (a
 * RemoveBackground node and no SaveGLB) with a previewed mask, the shape
 * prompt with the model under "3d" and the previewed picture the model was
 * shown. Every request lands in `calls`.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { linkSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PNG } from 'pngjs'

/** A real 1×1 PNG. */
export const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

/** A cut-out mask as ComfyUI previews it: a grey PNG, white where the thing is (the box given, in pixels). */
export function maskPng(width: number, height: number, thing: { x: number; y: number; width: number; height: number } | null): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const on = thing !== null && x >= thing.x && x < thing.x + thing.width && y >= thing.y && y < thing.y + thing.height
      const i = (y * width + x) * 4
      png.data[i] = png.data[i + 1] = png.data[i + 2] = on ? 255 : 0
      png.data[i + 3] = 255
    }
  }
  return PNG.sync.write(png)
}
/** The mask the stand-in answers with unless a test gives another: a thing 40 × 60 px at (30, 20) of a 100 × 100 picture. */
export const MASK_THING = { x: 30, y: 20, width: 40, height: 60 }

export const BUILTIN_CLASSES = ['CLIPTextEncode', 'CheckpointLoaderSimple', 'EmptyLatentImage', 'KSampler', 'SaveImage', 'VAEDecode']

export type MockMode = {
  /** /system_stats: a ComfyUI answer, an HTTP 404, or a 200 that is not ComfyUI's. */
  stats: 'ok' | '404' | 'not-comfy'
  checkpoints: string[]
  /** Node classes /object_info knows. */
  nodes: string[]
  /** /history answers {} this many times per prompt before the entry. */
  pendingPolls: number
  /** /history never has an entry. */
  neverFinish: boolean
  /** POST /prompt answers 400 with this body. */
  refuse: unknown | null
  /** POST /prompt refuses a CheckpointLoaderSimple ckpt_name not in `checkpoints` with ComfyUI's value_not_in_list 400 (off by default: the client tests post the unfilled graph). */
  checkCheckpoints: boolean
  /** The finished entry reports an execution_error / an interruption. */
  executionError: { node_id: string; node_type: string; exception_message: string; exception_type?: string } | null
  interrupted: boolean
  /** The entry's outputs name this file (and subfolder) instead of cynco/<prefix>_00001_.png. */
  filename: string | null
  subfolder: string | null
  /** The entry has no image outputs. */
  noOutputs: boolean
  /** /view: the PNG, a body with Content-Length over the cap, the same without Content-Length, or a non-PNG. */
  view: 'png' | 'oversized-cl' | 'oversized-chunked' | 'not-png'
  oversizedBytes: number
  /** Answer /prompt with a server-made id, as an older ComfyUI does. */
  ignoreClientId: boolean
  /** Delay every answer to this path prefix, ms. */
  delay: Record<string, number>
  /** POST /upload/image answers 500 (image box §4). */
  uploadFail: boolean
  /** POST /free answers 500. */
  freeFail: boolean
  /** GET /queue: prompts somebody else has running and pending on the server (F211). */
  foreignQueue: { running: number; pending: number }
  /** GET /queue answers 500. */
  queueFail: boolean
  /** A shape job (a graph with a SaveGLB node, engine/imagegen/mesh.ts): the model /view answers with; null answers with something that is no GLB. */
  glb: Uint8Array | null
  /** /models/background_removal: the cut-out models the box has. */
  cutoutModels: string[]
  /** A shape's mask prompt: the mask /view answers with (a PNG); null answers with something that is no picture. */
  mask: Uint8Array | null
  /** A shape's two prompts name no previewed picture (the mask; what the model was shown). */
  noPreview: boolean
  /** A shape prompt's second model, the grid mesh of the same voxels (a `-grid` file): the bytes /view answers with; null answers with something that is no GLB; 'none' and the prompt saves no such file. */
  gridGlb: Uint8Array | null | 'none'
  /** /models/loras: the LoRA files the box has (picture batches). */
  loras: string[]
  /** /view_metadata/loras?filename=: each LoRA's safetensors header, as ComfyUI hands it back; a LoRA with none answers 404, as ComfyUI does. */
  loraMeta: Record<string, Record<string, string>>
}

export type MockCall = { method: string; path: string; query: Record<string, string>; body: unknown }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type MockComfy = {
  url: string
  port: number
  mode: MockMode
  calls: MockCall[]
  /** The prompt texts (node "6".inputs.text) in POST order. */
  prompts: string[]
  /** The most prompts ever submitted and not yet finished at once. */
  maxInFlight: number
  close(): Promise<void>
}

export async function startMockComfy(overrides: Partial<MockMode> = {}): Promise<MockComfy> {
  const mode: MockMode = {
    stats: 'ok', checkpoints: ['juggernautXL_v9.safetensors', 'sd15.safetensors'], nodes: [...BUILTIN_CLASSES],
    pendingPolls: 1, neverFinish: false, refuse: null, checkCheckpoints: false, executionError: null, interrupted: false,
    filename: null, subfolder: null, noOutputs: false, view: 'png', oversizedBytes: 4096, ignoreClientId: false, delay: {}, uploadFail: false, freeFail: false,
    glb: null, cutoutModels: ['birefnet.safetensors'], mask: maskPng(100, 100, MASK_THING), noPreview: false, gridGlb: null,
    loras: [], loraMeta: {},
    ...overrides,
  }
  const calls: MockCall[] = []
  const prompts: string[] = []
  const polls = new Map<string, number>()
  const pending = new Map<string, { prefix: string; startedAt: number; glb?: boolean; mask?: boolean }>()
  const finished = new Set<string>()
  const mock: MockComfy = { url: '', port: 0, mode, calls, prompts, maxInFlight: 0, close: async () => {} }

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  const readBody = (req: IncomingMessage) => new Promise<unknown>(resolve => {
    const parts: Buffer[] = []
    req.on('data', c => parts.push(c))
    req.on('end', () => {
      const text = Buffer.concat(parts).toString('utf8')
      try { resolve(text ? JSON.parse(text) : null) } catch (e) { resolve({ unparsed: text, error: String(e) }) }
    })
  })

  const server = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://mock')
    const body = req.method === 'POST' ? await readBody(req) : null
    calls.push({ method: req.method ?? 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams), body })
    const delay = Object.entries(mode.delay).find(([p]) => u.pathname.startsWith(p))?.[1]
    if (delay) await new Promise(r => setTimeout(r, delay))

    if (u.pathname === '/system_stats') {
      if (mode.stats === '404') return json(res, 404, { error: 'not found' })
      if (mode.stats === 'not-comfy') return json(res, 200, { hello: 'world' })
      return json(res, 200, {
        system: { os: 'nt', comfyui_version: '0.3.60', python_version: '3.12', pytorch_version: '2.7.0', embedded_python: true, argv: ['main.py', '--listen'] },
        devices: [{ name: 'cuda:0 NVIDIA GeForce RTX 4070 Ti SUPER : cudaMallocAsync', type: 'cuda', index: 0, vram_total: 17171480576, vram_free: 15000000000 }],
      })
    }
    if (u.pathname === '/models/checkpoints') return json(res, 200, mode.checkpoints)
    if (u.pathname === '/models/background_removal') return json(res, 200, mode.cutoutModels)
    if (u.pathname === '/models/loras') return json(res, 200, mode.loras)
    if (u.pathname === '/view_metadata/loras') {
      // ComfyUI's own rule (server.py view_metadata): a .safetensors file it has, with a __metadata__ block, or a bare 404.
      const f = u.searchParams.get('filename') ?? ''
      if (!f.endsWith('.safetensors') || !mode.loras.includes(f) || !mode.loraMeta[f]) { res.writeHead(404); return res.end() }
      return json(res, 200, mode.loraMeta[f])
    }
    if (u.pathname.startsWith('/models/')) return json(res, 404, { error: 'no such folder' })
    if (u.pathname.startsWith('/object_info/')) {
      const cls = decodeURIComponent(u.pathname.slice('/object_info/'.length))
      return json(res, 200, mode.nodes.includes(cls) ? { [cls]: { input: {}, output: ['IMAGE'], name: cls } } : {})
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      const b = body as { prompt?: Record<string, { class_type: string; inputs: Record<string, unknown> }>; prompt_id?: unknown; client_id?: unknown }
      if (mode.refuse) return json(res, 400, mode.refuse)
      if (mode.checkCheckpoints) {
        for (const [nodeId, n] of Object.entries(b?.prompt ?? {})) {
          const name = n.class_type === 'CheckpointLoaderSimple' ? String(n.inputs.ckpt_name) : null
          if (name === null || mode.checkpoints.includes(name)) continue
          return json(res, 400, {
            error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation', details: '', extra_info: {} },
            node_errors: { [nodeId]: { errors: [{ type: 'value_not_in_list', message: 'Value not in list', details: `ckpt_name: '${name}' not in [${mode.checkpoints.map(c => `'${c}'`).join(', ')}]`, extra_info: {} }], dependent_outputs: ['9'], class_type: 'CheckpointLoaderSimple' } },
          })
        }
      }
      const id = !mode.ignoreClientId && typeof b?.prompt_id === 'string' && UUID_RE.test(b.prompt_id) ? b.prompt_id : randomUUID()
      const saveGlb = Object.values(b?.prompt ?? {}).find(n => n.class_type === 'SaveGLB')
      const save = saveGlb ?? Object.values(b?.prompt ?? {}).find(n => n.class_type === 'SaveImage')
      const text = Object.values(b?.prompt ?? {}).find(n => n.class_type === 'CLIPTextEncode')?.inputs.text
      prompts.push(typeof text === 'string' ? text : '')
      const masks = !saveGlb && Object.values(b?.prompt ?? {}).some(n => n.class_type === 'RemoveBackground')
      pending.set(id, { prefix: String(save?.inputs.filename_prefix ?? 'ComfyUI'), startedAt: Date.now(), ...(saveGlb ? { glb: true } : {}), ...(masks ? { mask: true } : {}) })
      mock.maxInFlight = Math.max(mock.maxInFlight, pending.size)
      return json(res, 200, { prompt_id: id, number: prompts.length, node_errors: {} })
    }
    if (u.pathname.startsWith('/history/')) {
      const id = decodeURIComponent(u.pathname.slice('/history/'.length))
      const job = pending.get(id)
      if (!job || mode.neverFinish) return json(res, 200, {})
      const n = (polls.get(id) ?? 0) + 1
      polls.set(id, n)
      if (n <= mode.pendingPolls) return json(res, 200, {})
      pending.delete(id)
      finished.add(id)
      const t0 = job.startedAt, t1 = Date.now()
      const messages: unknown[] = [['execution_start', { prompt_id: id, timestamp: t0 }], ['execution_cached', { nodes: [], prompt_id: id, timestamp: t0 }]]
      let status_str = 'success'
      if (mode.executionError) {
        status_str = 'error'
        messages.push(['execution_error', { prompt_id: id, ...mode.executionError, exception_type: mode.executionError.exception_type ?? 'RuntimeError', traceback: [], current_inputs: {}, current_outputs: {}, timestamp: t1 }])
      } else if (mode.interrupted) {
        status_str = 'error'
        messages.push(['execution_interrupted', { prompt_id: id, node_id: '3', node_type: 'KSampler', executed: [], timestamp: t1 }])
      } else {
        messages.push(['execution_success', { prompt_id: id, timestamp: t0 + 1234 }])
      }
      const filename = mode.filename ?? `${job.prefix.split('/').pop()}_00001_.png`
      const subfolder = mode.subfolder ?? (job.prefix.includes('/') ? job.prefix.split('/')[0] : '')
      // A SaveGLB node reports its file under "3d", a PreviewImage its picture under "images" as a temp file, as ComfyUI does.
      const preview = (name: string) => (mode.noPreview ? {} : { images: [{ filename: `ComfyUI_temp_${name}_00001_.png`, subfolder: '', type: 'temp' }] })
      const outputs = mode.noOutputs || status_str === 'error' ? {}
        : job.glb ? {
          '10': { '3d': [{ filename: mode.filename ?? `${job.prefix.split('/').pop()}_00001_.glb`, subfolder, type: 'output' }] },
          ...(mode.gridGlb === 'none' ? {} : { '12': { '3d': [{ filename: `${job.prefix.split('/').pop()}-grid_00001_.glb`, subfolder, type: 'output' }] } }),
          '27': preview('seen'),
        }
          : job.mask ? { '29': preview('mask') }
            : { '9': { images: [{ filename, subfolder, type: 'output' }] } }
      return json(res, 200, { [id]: { prompt: [], outputs, status: { status_str, completed: status_str === 'success', messages }, meta: {} } })
    }
    if (u.pathname === '/view') {
      if (mode.view === 'not-png') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<html>nope</html>') }
      if ((u.searchParams.get('filename') ?? '').endsWith('-grid_00001_.glb')) {
        const bytes = mode.gridGlb && mode.gridGlb !== 'none' ? Buffer.from(mode.gridGlb) : Buffer.from('this is not a grid mesh')
        res.writeHead(200, { 'Content-Type': 'model/gltf-binary', 'Content-Length': String(bytes.length) })
        return res.end(bytes)
      }
      if ((u.searchParams.get('filename') ?? '').endsWith('.glb')) {
        const bytes = mode.glb ? Buffer.from(mode.glb) : Buffer.from('this is not a model')
        res.writeHead(200, { 'Content-Type': 'model/gltf-binary', 'Content-Length': String(bytes.length) })
        return res.end(bytes)
      }
      if ((u.searchParams.get('filename') ?? '').includes('_mask_')) {
        const bytes = mode.mask ? Buffer.from(mode.mask) : Buffer.from('this is not a mask')
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(bytes.length) })
        return res.end(bytes)
      }
      if (mode.view === 'oversized-cl') {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(mode.oversizedBytes) })
        return res.end(Buffer.concat([PNG_1X1, Buffer.alloc(mode.oversizedBytes - PNG_1X1.length)]))
      }
      if (mode.view === 'oversized-chunked') {
        res.writeHead(200, { 'Content-Type': 'image/png' })
        res.write(PNG_1X1)
        for (let sent = PNG_1X1.length; sent < mode.oversizedBytes; sent += 1024) res.write(Buffer.alloc(1024))
        return res.end()
      }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(PNG_1X1.length) })
      return res.end(PNG_1X1)
    }
    if (u.pathname === '/interrupt' && req.method === 'POST') {
      const id = (body as { prompt_id?: string } | null)?.prompt_id
      if (id) { pending.delete(id) }
      return json(res, 200, {})
    }
    if (u.pathname === '/queue' && req.method === 'GET') {
      if (mode.queueFail) return json(res, 500, { error: 'no' })
      const entry = (i: number) => [i, `foreign-${i}`, {}, {}, []]
      const q = mode.foreignQueue ?? { running: 0, pending: 0 }
      return json(res, 200, {
        queue_running: Array.from({ length: q.running }, (_, i) => entry(i)),
        queue_pending: Array.from({ length: q.pending }, (_, i) => entry(100 + i)),
      })
    }
    if (u.pathname === '/queue' && req.method === 'POST') {
      for (const id of ((body as { delete?: string[] } | null)?.delete ?? [])) pending.delete(id)
      return json(res, 200, {})
    }
    // Image box §4: the transforms upload their input first, and free the models after.
    if (u.pathname === '/upload/image' && req.method === 'POST') {
      if (mode.uploadFail) return json(res, 500, { error: 'disk full' })
      const raw = (body as { unparsed?: string } | null)?.unparsed ?? ''
      const m = /filename="([^"]+)"/.exec(raw)
      const ct = String(req.headers['content-type'] ?? '')
      if (!ct.startsWith('multipart/form-data') || !m) return json(res, 400, { error: 'expected multipart with an image field' })
      return json(res, 200, { name: m[1], subfolder: '', type: 'input' })
    }
    if (u.pathname === '/free' && req.method === 'POST') return mode.freeFail ? json(res, 500, { error: 'busy' }) : json(res, 200, {})
    return json(res, 404, { error: `no route ${u.pathname}` })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  mock.port = port
  mock.url = `http://127.0.0.1:${port}`
  mock.close = () => new Promise<void>(resolve => { server.closeAllConnections?.(); server.close(() => resolve()) })
  return mock
}

/** A port nothing listens on: bound once, then closed. */
export async function closedPort(): Promise<number> {
  const s = createServer()
  await new Promise<void>(resolve => s.listen(0, '127.0.0.1', resolve))
  const port = (s.address() as AddressInfo).port
  await new Promise<void>(resolve => s.close(() => resolve()))
  return port
}

/** Wait until `cond()` holds, polling every 10 ms; throws with `what` after `ms`. */
export async function until(cond: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise(r => setTimeout(r, 10))
  }
}

/** A file symlink needs a privilege on Windows; a directory junction does not. */
export function canSymlinkFiles(): boolean {
  const d = mkdtempSync(join(tmpdir(), 'cynco-imagegen-link-'))
  try {
    writeFileSync(join(d, 'a'), '')
    symlinkSync(join(d, 'a'), join(d, 'b'))
    return true
  } catch (e) {
    console.log(`file symlinks need privileges here: ${(e as Error).message}`)
    return false
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
}

/** A hard link needs the two names on one filesystem, and some filesystems have none. */
export function canHardLinkFiles(): boolean {
  const d = mkdtempSync(join(tmpdir(), 'cynco-imagegen-hardlink-'))
  try {
    writeFileSync(join(d, 'a'), '')
    linkSync(join(d, 'a'), join(d, 'b'))
    return true
  } catch (e) {
    console.log(`hard links are not possible here: ${(e as Error).message}`)
    return false
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
}
