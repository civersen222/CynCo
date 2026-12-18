/**
 * engine/imagegen/service.ts — RenderUI Image prompts painted on the
 * operator's ComfyUI, one job at a time, beside the turn and never inside it.
 *
 * The loop calls `annotate` (synchronous, never throws) on the final spec of a
 * RenderUI call in a project chat. Each Image with a `prompt` gets an
 * engine-only `image` state on its element — a placeholder the surface draws
 * at once — and, unless the picture is already made or already in flight, a
 * job. `start()`, run after the final frame is emitted, kicks the worker.
 * `warm()`, run at the start of every project-chat turn, probes in the
 * background (at most every 30 s), so the checkpoint a key names is the one
 * the server has when the turn's pictures are asked; a failed probe never
 * replaces a good one still inside its 10 minutes, so a blip at a turn's
 * warm-up fails no queued job. The
 * worker probes the server when its last answer is stale, fills the workflow,
 * writes the sidecar `running` BEFORE the POST, polls `/history`, downloads
 * the one saved PNG into `images/<key>.png`, writes the sidecar `done`,
 * journals and emits `ui.image` in one synchronous step, then commits. Every
 * failure becomes a named reason on the sidecar, in the journal, in a
 * `ui.image failed` event and in the log; nothing throws.
 *
 * A job the worker gives up on after its POST may have reached ComfyUI (a
 * lost answer, polls that stop answering, the deadline) is interrupted and
 * dequeued by id before the next job goes out, so the engine never has two
 * prompts on the server. Nothing is written through a link the model planted
 * (`storeFault`, checked at annotate, at job start and at the write).
 *
 * An abort, halt or project switch leaves jobs alone: each captured its
 * project at annotate time and finishes into it. `shutdown` interrupts the one
 * in flight (by prompt_id only, and only while ComfyUI may still hold it) and
 * marks it and every queued job failed.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { dirname, join, extname } from 'node:path'
import type { UiImageEvent, UiImageState, UiSpec } from '../bridge/protocol.js'
import { commitHistory, ensureHistory } from '../projects/history.js'
import { appendJournal, sha256Of } from '../projects/layout.js'
import { ComfyClient, ComfyError, isUnanswered, mayBeAsleep, NODE_PACKS, probeComfy, type HistoryEntry, type ProbeResult } from './client.js'
import { familiesFit, familyOf, loraClasses, loraInfo, lorasFault, normaliseLoras, takesLoras, withLoras, type Family, type LoraInfo, type LoraUse } from './loras.js'
import { BATCH_FAILURES_IN_A_ROW, BATCH_QUEUE_CAP, batchCounts, batchesFault, batchPath, batchRequestFault, batchStatusText, contactSheet, expandGalleries, listBatches, newBatchId, readBatch, writeBatch, type BatchPicture, type BatchRecord, type BatchRequest } from './batch.js'
import { comfyConfig, DOWNLOAD_CAP_BYTES, PER_CALL_CAP, POLL_MS, QUEUE_CAP, UNSET_REASON, type ComfyConfig, type ComfyWorkflow } from './config.js'
import { annotateFileImages, ensureImageIgnore, FILES_ONLY_REASON, imageKey, imagesDir, isProjectFile, normPrompt, originKey, partPath, pictureRequests, pngPath, readSidecar, recordOrigins, RUN_ID, seedFor, storeFault, writeSidecar, type ImageRef, type ImageSidecar, type KeyFields } from './store.js'
import { EDIT_SAMPLING, fillWorkflow, fitToArea, fixQuestion, outlinePrompt, SHEET_QUESTION, sheetFromPhoto, withFix, workflowClasses, type TransformKind } from './workflow.js'
import { MESH_TIMEOUT_MS, runMeshJob, type MeshDetail, type MeshResult } from './mesh.js'
import { activity as engineActivity, type ActivityRegistry } from '../power/activity.js'
import { imageDimensions } from '../vision/imageSize.js'

export type AnnotateAt = {
  /** The bound project chat, or null (a coding session: pictures are project-only). */
  project: { dir: string; slug: string; chatFile: string } | null
  toolId: string
  surfaceId: string
  /** The call's arguments were cut off mid-stream: its pictures wait for the re-issued call. */
  cutOff: boolean
}
/** `note` goes after "(surface: id)" in the tool result; `start` runs after the final frame is emitted. */
export type Annotation = { note: string | null; start(): void }
/** What `ConversationLoop` holds; it calls `warm` at the start of every project-chat turn (synchronous, never throws). */
export type ImageAnnotator = {
  annotate(spec: UiSpec, at: AnnotateAt): Annotation
  warm?(): void
  /** The ended batches of a chat that still owe their review; the loop asks when it opens that chat (picture batches). */
  batchReviewsDue?(at: { dir: string; slug: string; chatFile: string }): BatchEnd[]
}

/** What the image box holds (picture batches): its checkpoints and LoRAs, with what each file says it is for. */
export type BoxModels = {
  checkpoints: Array<{ name: string; family: Family | null }>
  loras: LoraInfo[]
  /** LoRAs beyond `LORA_HEADERS_MAX` are listed by name only. */
  lorasUnread: string[]
  /** The checkpoint a batch paints with when it names none, and whether the generate workflow takes a checkpoint name and LoRAs. */
  pick: string | null
  takesCheckpoint: boolean
  takesLoras: boolean
}
export type BoxModelsResult = ({ ok: true } & BoxModels) | { ok: false; reason: string }

/** A batch as the chat asks for it (`MakePictures` start): what the service turns into a record and its pictures. */
export type BatchAsk = {
  name: string
  prompts: Array<{ prompt: string; takes: number }>
  checkpoint?: string
  loras?: LoraUse[]
  width?: number; height?: number; steps?: number; cfg?: number
  sampler?: string; scheduler?: string; negative?: string
  /** A first seed; each picture's seed counts on from it. Absent: derived from each prompt, as a single picture's is. */
  seed?: number
  review: boolean
  redoOf?: string
}
export type BatchStarted = { ok: true; rec: BatchRecord; queued: number; made: number; note: string } | { ok: false; reason: string }

/** A batch has ended (every picture made or failed) or was stopped: what the engine tells the chat that asked. */
export type BatchEnd = {
  dir: string; slug: string; chatFile: string; id: string; name: string; status: 'ended' | 'stopped'; review: boolean; text: string
  /**
   * Called by whoever starts the review turn, when it starts: only then does the record say reviewed. A batch whose chat
   * was not open, or was left before its queued review ran, still owes it, and `batchReviewsDue` hands it over again.
   */
  reviewed?: () => void
}

/** A batch this engine is painting. */
type BatchRun = {
  dir: string; slug: string; chatFile: string; id: string; lastFail: { reason: string; count: number } | null; retried: Set<string>
  /** The keys it waits for: its own jobs', and pictures it found already painting for a chat or another batch. Ends when empty. */
  waiting: Set<string>
}

export type ImageServiceDeps = {
  env?: NodeJS.ProcessEnv
  fetchFn?: typeof fetch
  emit: (e: UiImageEvent) => void
  now?: () => number
  log?: (line: string) => void
  /**
   * Runs before a transform's upload (F194): the image box's GPU is shared with its vision model,
   * and the 12 GB edit model does not fit beside it. main.ts passes the vision client's `unload`.
   * A failure is logged and the job paints anyway.
   */
  beforeTransform?: () => Promise<void>
  /**
   * One aimed question about a project photo (F196): a redo asks what the photo shows of the thing the owner
   * says came out wrong, before `beforeTransform` unloads the model that answers. main.ts passes the vision
   * client's `ask`. Absent, refused or thrown, the redo paints from the owner's words alone and the record says why.
   */
  askAboutPhoto?: (photo: Uint8Array, fileName: string, question: string) => Promise<{ ok: true; answer: string; model?: string; ms?: number } | { ok: false; reason: string }>
  /** Where the picture queue registers as activity (wakefulness: hold-awake and the chat model's idle unload); the engine's shared registry unless a test passes its own. */
  activity?: Pick<ActivityRegistry, 'begin'>
  /** Test seams; the env clamps apply only to env values. */
  pollMs?: number
  /** How long the wake waits for the image box to answer, and how often it looks (picture batches; 5 min and 10 s). */
  wakeWaitMs?: number
  wakePollMs?: number
  timeoutMs?: number
  shutdownBoundMs?: number // how long `shutdown` waits for its own work; a test of what shutdown does, not of the bound, sets one that cannot win
}

export const PROJECT_ONLY_REASON = 'pictures are generated in project chats only'
export const CUT_OFF_REASON = 'the call was cut off; pictures are generated when it is re-issued'
export const CAP_REASON = `only the first ${PER_CALL_CAP} pictures in a surface are generated`
export const QUEUE_FULL_REASON = `the picture queue is full (${QUEUE_CAP} waiting); ask again when these finish`
export const STOPPED_REASON = 'the engine stopped before this picture finished — ask for it again'
const STOPPING_REASON = 'the engine is shutting down'

/** The wake (picture batches): how long the image box is waited for, how often it is looked at, and how long a wake that failed is not asked again. */
const WAKE_WAIT_MS = 5 * 60_000
const WAKE_POLL_MS = 10_000
const WAKE_RETRY_MS = 10 * 60_000
/** What the box holds (`boxModels`) is asked again after this long. */
const MODELS_TTL_MS = 10 * 60_000
/** LoRA headers read per `boxModels` call: each is one request to the box. */
const LORA_HEADERS_MAX = 120

const PROBE_FAIL_TTL_MS = 60_000
const PROBE_OK_TTL_MS = 10 * 60_000
/** `warm` starts no probe while the last one finished less than this long ago, whatever it answered. */
export const WARM_MIN_AGE_MS = 30_000
const SHUTDOWN_BOUND_MS = 3000
/** Consecutive failed /history polls before the job fails with the last one's reason. */
const POLL_FAILURES_TOLERATED = 3

/** The graph a job submits and, for a transform (image box §4), what it starts from. */
type JobExtra = { wf?: ComfyWorkflow; transform?: TransformKind; source?: { path: string; sha256: string }; denoise?: number; fix?: { said: string; base: string }; sheet?: { extras: string }; loras?: LoraUse[]; batch?: { id: string; index: number } }
/** vary's default denoise: the thing stays itself, the idea shows (image box §4). */
const VARY_DENOISE = 0.55

type Job = {
  /** dir|key: one job per picture per project, however many surfaces show it. */
  id: string
  dir: string
  slug: string
  key: string
  sidecar: ImageSidecar
  queuedAt: number
  status: 'queued' | 'running'
  /**
   * The checkpoint an ask keyed on it pinned this queued `'auto'` job to (`autoTwin`, F179), also written into
   * `sidecar.checkpoint`, which `runJob` paints; null while unpinned. Unpinned when that checkpoint is found gone — the
   * job's probe no longer lists it (`runJob`) or ComfyUI refuses it (`dropVanished`) — so the job takes its probe's pick.
   */
  pinned: string | null
  /**
   * Set when the POST goes out: resolves to the id of the prompt ComfyUI may
   * hold for this job (the server's once it answers, else the one sent), or
   * null when it holds nothing (a 400 refusal). Cleared once the history
   * entry arrives or the worker withdraws the prompt itself, so shutdown only
   * ever cancels a prompt of ours that may still be pending or running.
   */
  onServer: Promise<string | null> | null
  settled: boolean
  /** A redo's prompt before the correction went in (F196): `runJob` composes it again with what the vision model saw. */
  fixBase?: string
  /** A sheet with a request (F197): the model's request, to compose behind what the vision model says the photo shows. */
  sheetExtras?: string
}

type Outcome = { status: 'done' } | { status: 'failed'; reason: string }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))
const secs = (ms: number) => (ms / 1000).toFixed(1)
const iso = (ms: number) => new Date(ms).toISOString()
const noop = () => {}

function notGeneratedNote(reason: string): string {
  return `Pictures: not generated — ${reason}. The cards show their alt text; tell the user if they want pictures.`
}

/** The ComfyUI-side failure in a finished history entry, or null when it succeeded. */
function historyFailure(entry: HistoryEntry): string | null {
  const msgs = Array.isArray(entry.status.messages) ? entry.status.messages : []
  const find = (name: string): unknown => (msgs.find(m => Array.isArray(m) && m[0] === name) as unknown[] | undefined)?.[1]
  const err = find('execution_error')
  if (isObj(err)) {
    const node = typeof err.node_type === 'string' ? err.node_type : 'a node'
    const id = typeof err.node_id === 'string' || typeof err.node_id === 'number' ? String(err.node_id) : '?'
    const full = typeof err.exception_message === 'string' ? err.exception_message.trim() : 'no message'
    const oom = /out of memory|outofmemory|allocat/i.test(`${full} ${typeof err.exception_type === 'string' ? err.exception_type : ''}`)
    return `ComfyUI failed in ${node} (node ${id}): ${full.slice(0, 200)}${oom ? ' — out of GPU memory; lower LOCALCODE_COMFYUI_SIZE' : ''}`
  }
  if (find('execution_interrupted') !== undefined) return 'interrupted on the ComfyUI PC'
  if (entry.status.status_str === 'error') return 'ComfyUI reported an error and said nothing about it'
  return null
}

/**
 * Every saved output of `kind` (images now; a later 3D step reads "3d"),
 * iterated generically by node id. Only `type: 'output'` counts: a
 * PreviewImage's `temp` file is not the result.
 */
function outputRefs(outputs: Record<string, unknown>, kind = 'images'): ImageRef[] {
  const refs: ImageRef[] = []
  for (const nodeId of Object.keys(outputs)) {
    const node = outputs[nodeId]
    const list = isObj(node) ? node[kind] : undefined
    if (!Array.isArray(list)) continue
    for (const r of list) {
      if (isObj(r) && r.type === 'output' && typeof r.filename === 'string') refs.push({ filename: r.filename, subfolder: typeof r.subfolder === 'string' ? r.subfolder : '', type: 'output' })
    }
  }
  return refs
}

/** ComfyUI's own execution time, from its execution_start → execution_success timestamps. */
function execMsOf(entry: HistoryEntry): number | null {
  const msgs = Array.isArray(entry.status.messages) ? entry.status.messages : []
  const at = (name: string): number | null => {
    const m = msgs.find(x => Array.isArray(x) && x[0] === name) as unknown[] | undefined
    return m && isObj(m[1]) && typeof m[1].timestamp === 'number' ? m[1].timestamp : null
  }
  const a = at('execution_start'), b = at('execution_success')
  return a !== null && b !== null && b >= a ? b - a : null
}

function reasonOf(e: unknown): string {
  return e instanceof ComfyError ? e.reason : `the engine failed while making this picture (${errText(e)})`
}

/**
 * A good probe `r` with `name` taken off its checkpoint list (and its count); `r` itself when it is a failure or its
 * list does not name it. For a list read before `name` left the server while the pick was already another (F179).
 */
function withoutCheckpoint(r: ProbeResult, name: string): ProbeResult {
  if (!r.ok || !r.checkpoints?.includes(name)) return r
  const checkpoints = r.checkpoints.filter(c => c !== name)
  return { ...r, checkpoints, checkpointCount: checkpoints.length }
}

export class ImageService implements ImageAnnotator {
  private readonly config: { ok: true; cfg: ComfyConfig } | { ok: false; reason: string }
  private readonly client: ComfyClient | null
  private readonly emitFn: (e: UiImageEvent) => void
  private readonly now: () => number
  private readonly log: (line: string) => void
  private readonly fetchFn: typeof fetch
  private readonly pollMs: number
  private readonly timeoutMs: number
  private readonly shutdownBoundMs: number
  private readonly beforeTransform: (() => Promise<void>) | null
  private readonly askAboutPhoto: ImageServiceDeps['askAboutPhoto'] | null
  private readonly activity: Pick<ActivityRegistry, 'begin'>
  /**
   * The probe a job trusts (`ensureReady`): a failure for 60 s, a success for 10 minutes, which no failure replaces (F179).
   * `dropVanished` clears it when it unsets the pick, and takes a gone checkpoint off a good one's list, `at` unchanged.
   */
  private probeCache: { result: ProbeResult; at: number } | null = null
  /** The last probe that finished and what it answered, whether or not the cache took it: `warm`'s clock and the note's last check. */
  private lastProbe: { result: ProbeResult; at: number } | null = null
  /** The checkpoint the last good probe resolved, kept through later failures: what a key names when none is configured (F179). */
  private lastCheckpoint: string | null = null
  private probing: Promise<ProbeResult> | null = null
  /** Probes started so far: the one `startProbe` starts is number `probeSeq` (F179). */
  private probeSeq = 0
  /**
   * Every checkpoint `dropVanished` found gone, each with the number of the last probe started before it was found gone
   * (F179): a probe numbered up to that read the list from before it left, so `startProbe` discards a good answer from
   * one that still picks any of them (a fresh probe follows) and takes all of them off the list of one that only lists
   * them. A map, not one slot: a second drop while a probe runs must not make that probe's answer forget the first.
   */
  private readonly vanished = new Map<string, number>()
  /**
   * The number of the probe that was running when `dropVanished` unset the pick (F179): if that probe fails, a fresh one
   * follows it (`startProbe`; a good answer is used unless it still picks the dropped checkpoint, `vanished`). Never set
   * when the drop only trimmed the cached probe's list.
   */
  private reprobeAfter: number | null = null
  private lastStateLine: string | null = null
  private readonly queue: Job[] = []
  /** Batch pictures: painted when no picture a chat surface asked for is waiting (S2 of the batch design: a person waiting goes first). */
  private readonly batchQueue: Job[] = []
  /** The batches this engine is painting, by `dir|id`: what their pictures' ends are counted against. */
  private readonly batchRuns = new Map<string, BatchRun>()
  /** A wake in progress, joined by every job that meets a box that does not answer; and when the last one failed. */
  private waking: Promise<boolean> | null = null
  private wakeFailedAt: number | null = null
  private readonly wakeWaitMs: number
  private readonly wakePollMs: number
  private modelsCache: { at: number; value: BoxModels } | null = null
  private batchEndListener: ((e: BatchEnd) => void) | null = null
  private readonly jobs = new Map<string, Job>()
  private running: Job | null = null
  private pumping = false
  /** A prompt of ours has gone to ComfyUI since the last /free: its model may still be in the box's VRAM (F198). */
  private loaded = false
  private pumpRun: Promise<void> | null = null
  /** Commits no job makes (the origins of pictures already made), awaited by whenIdle and shutdown. */
  private readonly asideCommits = new Set<Promise<void>>()
  /** submit → history entry of the last picture made, for the note's wait estimate; null until one is. */
  private lastGenMs: number | null = null
  private stopped = false
  private wake: (() => void) | null = null

  constructor(deps: ImageServiceDeps) {
    this.emitFn = deps.emit
    this.now = deps.now ?? Date.now
    this.log = deps.log ?? (line => console.log(line))
    this.fetchFn = deps.fetchFn ?? fetch
    let config: { ok: true; cfg: ComfyConfig } | { ok: false; reason: string }
    try {
      config = comfyConfig(deps.env ?? process.env)
    } catch (e) {
      this.log(`[imagegen] reading the configuration failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
      config = { ok: false, reason: `the image generation settings could not be read (${errText(e)})` }
    }
    this.config = config
    this.client = config.ok ? new ComfyClient(config.cfg.url, this.fetchFn) : null
    this.pollMs = deps.pollMs ?? POLL_MS
    this.shutdownBoundMs = deps.shutdownBoundMs ?? SHUTDOWN_BOUND_MS
    this.timeoutMs = deps.timeoutMs ?? (config.ok ? config.cfg.timeoutMs : 300_000)
    this.beforeTransform = deps.beforeTransform ?? null
    this.askAboutPhoto = deps.askAboutPhoto ?? null
    this.wakeWaitMs = deps.wakeWaitMs ?? WAKE_WAIT_MS
    this.wakePollMs = deps.wakePollMs ?? WAKE_POLL_MS
    this.activity = deps.activity ?? engineActivity
    if (config.ok && config.cfg.checkpoint && !config.cfg.workflow.usesCheckpoint) {
      this.log(`[imagegen] LOCALCODE_COMFYUI_CHECKPOINT="${config.cfg.checkpoint}" is ignored: the workflow at ${config.cfg.workflow.source} has no {{checkpoint}}`)
    }
  }

  // ─── probe ──────────────────────────────────────────────────────────

  /** Check the server now (engine start: `void imageService.probe()`). Logs once per state change; never throws. */
  async probe(): Promise<ProbeResult> {
    if (!this.config.ok) {
      this.logState(this.config.reason === UNSET_REASON ? '[imagegen] off: LOCALCODE_COMFYUI_URL unset' : `[imagegen] not ready: ${this.config.reason}`)
      return { ok: false, reason: this.config.reason }
    }
    return this.runProbe(this.config.cfg)
  }

  /**
   * Engine start (`void imageService.freeAtStart()`): unload whatever ComfyUI holds when its queue is empty (F211).
   * F198 frees after the engine's own pictures; this covers what the engine cannot see: an engine killed outright
   * while a prompt ran, the ComfyUI page, a hand-run script. A queue that is not empty is somebody's work and is left
   * alone, and a server that does not answer the question is not freed blind. One attempt; logs what it did; never
   * throws. The owner decided this on 2026-11-11 knowing it also unloads a model somebody loaded on purpose and left idle.
   */
  async freeAtStart(): Promise<'freed' | 'busy' | 'unreachable' | 'off'> {
    if (!this.client || this.stopped) return 'off'
    let depth: { running: number; pending: number }
    try {
      depth = await this.client.queueDepth()
    } catch (e) {
      this.log(`[imagegen] image box not freed at engine start: ${reasonOf(e)}`)
      return 'unreachable'
    }
    if (depth.running > 0 || depth.pending > 0) {
      this.log(`[imagegen] image box not freed at engine start: ComfyUI has ${depth.running} running and ${depth.pending} pending`)
      return 'busy'
    }
    // A job of ours accepted while the question was in the air owns the box now; its own free follows it.
    if (this.running || this.queue.length > 0 || this.batchQueue.length > 0) return 'busy'
    try {
      await this.client.free()
    } catch (e) {
      this.log(`[imagegen] /free at engine start failed: ${reasonOf(e)}`)
      return 'unreachable'
    }
    this.log(`[imagegen] image box freed at engine start (ComfyUI's queue was empty)`)
    return 'freed'
  }

  /**
   * Refresh the pick in the background (F179): the loop calls this at the start of every project-chat turn, and the
   * turn's RenderUI is annotated tens of seconds later, so a key names the checkpoint the server has now — one added or
   * removed since is seen at the next turn that starts 30 s or more after the last probe, not after the 10-minute reuse.
   * Starts a probe unless one is running or the last one finished, whatever it answered, less than 30 s ago
   * (`WARM_MIN_AGE_MS`, measured from `lastProbe`, so a server that keeps failing is not asked at every turn); nothing
   * when the config is refused or the engine is shutting down. Synchronous, never throws; a failed probe logs its own
   * `not ready` line and leaves a good probe still inside its 10 minutes trusted (`runProbe`).
   */
  warm(): void {
    try {
      if (!this.config.ok || this.stopped || this.probing) return
      const last = this.lastProbe
      if (last && this.now() - last.at < WARM_MIN_AGE_MS) return
      this.runProbe(this.config.cfg).catch(e => this.log(`[imagegen] warm-up probe failed: ${errText(e)}`))
    } catch (e) {
      this.log(`[imagegen] warm-up threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
    }
  }

  private logState(line: string): void {
    if (line === this.lastStateLine) return
    this.lastStateLine = line
    this.log(line)
  }

  /** The probe running, joined; else a new one. */
  private runProbe(cfg: ComfyConfig): Promise<ProbeResult> {
    return this.probing ?? this.startProbe(cfg)
  }

  /**
   * Probe number `++probeSeq`, which becomes `probing`. A probe numbered up to the one `dropVanished` recorded
   * (`vanished`) started before that checkpoint left and read the server's list from before (F179): a good answer that
   * still picks it is not used — neither `lastCheckpoint` nor the cache — and a fresh probe follows; a good answer that
   * picks another but still lists it is used with that name taken off its list (`withoutCheckpoint`), so a job keyed on
   * it fails before any POST and one keyed on the pick paints. The probe that was running when a drop unset the pick
   * (`reprobeAfter`) is followed by a fresh probe when it fails too, and that failure is not cached. A fresh probe
   * replaces the one it follows as `probing` before that one settles, so whoever waits on it (a job's `ensureReady`,
   * `whenIdle`) gets the fresh answer.
   */
  private startProbe(cfg: ComfyConfig): Promise<ProbeResult> {
    const n = ++this.probeSeq
    const run = (async (): Promise<ProbeResult> => {
      let result: ProbeResult
      try {
        result = await probeComfy(cfg, this.fetchFn)
      } catch (e) {
        this.log(`[imagegen] probe threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
        result = { ok: false, reason: `checking ComfyUI at ${cfg.host} failed: ${errText(e)}` }
      }
      const at = this.now()
      // Every checkpoint found gone after this probe started: it read the server from before they left.
      const goneNames = [...this.vanished].filter(([, seq]) => n <= seq).map(([name]) => name)
      // An answer picking one of them is not used; one that only lists them (the pick another) is used without them —
      // dropping that answer for another probe would let one failed probe fail every picture behind for 60 s (F179).
      const gone = result.ok ? goneNames.find(name => result.ok && result.checkpoint === name) ?? null : null
      const stale = gone !== null
      if (!stale) {
        for (const name of goneNames) {
          const trimmed = withoutCheckpoint(result, name)
          if (trimmed !== result) this.log(`[imagegen] a probe started before ${name} left the server still lists it; used without it`)
          result = trimmed
        }
      }
      this.lastProbe = { result, at }
      // A probe running when a drop unset the pick started before it; only a failed one is followed by a fresh probe.
      const follow = stale || (this.reprobeAfter === n && !result.ok)
      if (this.reprobeAfter === n) this.reprobeAfter = null
      if (stale) {
        this.log(`[imagegen] a probe started before ${gone} left the server still picks it; not used${this.stopped ? '' : ' — probing again'}`)
      } else {
        // A failure never replaces a good probe still inside its 10 minutes (F179): one blip at a turn's warm-up would
        // otherwise fail, with no POST, every job that starts in the next 60 s while the server answers. `ensureReady`
        // starts a probe only once the cache is stale and `dropVanished` only after clearing it, so only a probe `warm`
        // or `probe` starts, or one that follows a stale answer, can meet such a probe.
        const trusted = this.probeCache
        if (!follow && (result.ok || !trusted?.result.ok || at - trusted.at >= PROBE_OK_TTL_MS)) this.probeCache = { result, at }
        if (result.ok && result.checkpoint) this.lastCheckpoint = result.checkpoint
        if (result.ok) {
          const ckpt = result.checkpoint ? `checkpoint ${result.checkpoint} (${result.picked ? `picked from ${result.checkpointCount}` : 'configured'})` : 'checkpoint set by the workflow'
          this.logState(`[imagegen] ready: ComfyUI ${result.version} at ${cfg.host} — ${result.device}, ${result.vramGB ?? '?'} GB; ${ckpt}; ${cfg.width}x${cfg.height}, ${cfg.steps} steps, cfg ${cfg.cfg}, ${cfg.sampler}/${cfg.scheduler}`)
        } else {
          this.logState(`[imagegen] not ready: ${result.reason}`)
        }
      }
      if (follow && !this.stopped) return this.startProbe(cfg)
      return result
    })()
    this.probing = run
    run.finally(() => { if (this.probing === run) this.probing = null }).catch(e => this.log(`[imagegen] probe bookkeeping failed: ${errText(e)}`))
    return run
  }

  /**
   * The cached probe while it is fresh (a failure for 60 s, a success for 10 minutes), else a new one — so a probe
   * started here never meets a trusted success: a failure it returns is the one the cache now holds.
   */
  private ensureReady(cfg: ComfyConfig): Promise<ProbeResult> {
    const c = this.probeCache
    if (c && this.now() - c.at < (c.result.ok ? PROBE_OK_TTL_MS : PROBE_FAIL_TTL_MS)) return Promise.resolve(c.result)
    return this.runProbe(cfg)
  }

  // ─── annotate ───────────────────────────────────────────────────────

  /**
   * Two kinds of Image get their engine-only state here, in one synchronous
   * step: one with a `prompt` is a picture to paint (`annotatePictures`), one
   * whose src was a path in the project is a file to show (`annotateFiles`).
   * The note for the tool result names the files first, then the pictures.
   */
  annotate(spec: UiSpec, at: AnnotateAt): Annotation {
    // A Gallery is a batch's pictures (picture batches): turned into Images with their states first, so nothing below paints them.
    try { expandGalleries(spec, at.project ? { dir: at.project.dir, slug: at.project.slug } : null) } catch (e) { this.log(`[imagegen] drawing a gallery failed: ${errText(e)}`) }
    const files = this.annotateFiles(spec, at)
    const pictures = this.annotatePictures(spec, at)
    if (files === null) return pictures
    return { note: pictures.note ? `${files} ${pictures.note}` : files, start: pictures.start }
  }

  /**
   * File Images: each gets the file state the page fetches from the file
   * route (a project chat), or off with the reason (anywhere else), whatever
   * ComfyUI is — a file needs no server. The note names a file that is not
   * in the project (a folder, a link out, or simply not written) so the model
   * writes it or describes the picture instead; it says nothing when every
   * file is there. Never throws.
   */
  private annotateFiles(spec: UiSpec, at: AnnotateAt): string | null {
    try {
      const project = at.project
      const files = annotateFileImages(spec, project ? project.slug : null)
      if (files.length === 0) return null
      const count = `${files.length} file${files.length === 1 ? '' : 's'}`
      if (!project) {
        this.log(`[imagegen] RenderUI ${at.toolId} (surface ${at.surfaceId}): ${count} not shown — ${FILES_ONLY_REASON}`)
        return `Files: not shown — ${FILES_ONLY_REASON}.`
      }
      const gone = files.filter(f => !isProjectFile(project.dir, f.path))
      const missing = gone.map(f => f.path)
      this.log(`[imagegen] RenderUI ${at.toolId} (surface ${at.surfaceId}): ${count} from the project${missing.length ? `, ${missing.length} not found: ${missing.join(', ')}` : ''}`)
      if (missing.length === 0) return null
      const pictures = gone.filter(f => f.kind === 'image').map(f => f.path), models = gone.filter(f => f.kind === 'model').map(f => f.path)
      return [
        ...(pictures.length ? [`Files: not in the project — ${pictures.join(', ')}; write the file first, or describe the picture in "prompt" and the engine generates it.`] : []),
        ...(models.length ? [`Models: not in the project — ${models.join(', ')}; build the model with MakeModel first (a .3mf exists only after a slice).`] : []),
      ].join(' ')
    } catch (e) {
      this.log(`[imagegen] annotating RenderUI ${at.toolId}'s files threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
      return null
    }
  }

  private annotatePictures(spec: UiSpec, at: AnnotateAt): Annotation {
    try {
      return this.annotateInner(spec, at)
    } catch (e) {
      this.log(`[imagegen] annotating RenderUI ${at.toolId} threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
      const reason = `picture generation failed inside the engine (${errText(e)})`
      try {
        for (const im of pictureRequests(spec)) im.el.image = { status: 'off', reason }
      } catch (e2) {
        this.log(`[imagegen] marking RenderUI ${at.toolId}'s pictures off failed too: ${errText(e2)}`)
      }
      return { note: notGeneratedNote(reason), start: noop }
    }
  }

  private annotateInner(spec: UiSpec, at: AnnotateAt): Annotation {
    const images = pictureRequests(spec)
    if (images.length === 0) return { note: null, start: noop }
    const summary = (q: number, c: number, o: number, reason: string | null) =>
      this.log(`[imagegen] RenderUI ${at.toolId} (surface ${at.surfaceId}): ${images.length} pictures — ${q} queued, ${c} already made${o ? `, ${o} not generated: ${reason}` : ''}`)
    const offAll = (reason: string): Annotation => {
      for (const im of images) im.el.image = { status: 'off', reason }
      summary(0, 0, images.length, reason)
      return { note: notGeneratedNote(reason), start: noop }
    }
    if (!at.project) return offAll(PROJECT_ONLY_REASON)
    if (!this.config.ok) return offAll(this.config.reason)
    if (at.cutOff) return offAll(CUT_OFF_REASON)
    if (this.stopped) return offAll(STOPPING_REASON)
    const cfg = this.config.cfg
    const { dir, slug, chatFile } = at.project
    // A link or special file the model planted where the store goes: nothing is read or written through it.
    const fault = storeFault(dir)
    if (fault) return offAll(fault)

    // Decide every element first; nothing is written or queued until all are decided.
    const decided = new Map<string, UiImageState>()
    const newJobs: Job[] = []
    const origins: Array<[string, string]> = []
    // Queued 'auto' jobs an ask keyed on a pick joins, with that pick (autoTwin): pinned once every element is decided.
    const pins: Array<[Job, string]> = []
    // Jobs a batch queued that this call's pictures join: a person waits for them now, so they go before the batches.
    const promote: Job[] = []
    let distinct = 0, overCap = false, queueFull = 0
    let q = 0, c = 0, o = 0, firstOff: string | null = null
    // Distinct pictures, for the note: Images that repeat a prompt and seed are one picture (the log's counts are per Image).
    let qd = 0, cd = 0, dup = 0
    // Jobs this call's pictures wait behind: the queue and a job still in flight (a settled one is committing, not painting).
    const ahead = this.queue.length + (this.running && !this.running.settled ? 1 : 0)
    for (const im of images) {
      // A transform (image box §4) starts from a photo in the project: no photo, no job, and nothing is uploaded.
      const wf = im.kind === 'generate' ? cfg.workflow : cfg[im.kind]
      let fit: { width: number; height: number } | null = null
      let source: { path: string; sha256: string } | null = null
      if (im.kind !== 'generate') {
        let srcPath = im.source ?? ''
        // A redo (F196) runs from the photo, never from the picture that came out wrong: asked of a made
        // picture, it takes the source that picture records. Without "fix" a made picture is a source like any other.
        if (im.fix) {
          const made = /^images\/([0-9a-f]{32})\.png$/.exec(srcPath)
          const from = made ? readSidecar(dir, made[1]) : null
          if (from?.transform && typeof from.source?.path === 'string') srcPath = from.source.path
        }
        let bytes: Uint8Array | null = null
        if (isProjectFile(dir, srcPath)) {
          try { bytes = new Uint8Array(readFileSync(join(dir, srcPath))) } catch (e) { this.log(`[imagegen] reading ${srcPath} for a ${im.kind} failed: ${errText(e)}`) }
        }
        if (!bytes) {
          const reason = `${srcPath || '(no source)'} is not in the project — attach or save the photo first, then ask for the ${im.kind} again`
          im.el.image = { status: 'off', reason }
          o++
          firstOff ??= reason
          continue
        }
        source = { path: srcPath, sha256: sha256Of(bytes) }
        // A transform paints at the photo's aspect (check 4 squashed a portrait into the configured square).
        fit = fitToArea(imageDimensions(bytes), cfg.width * cfg.height)
      }
      // An edit — and an outline, which is the edit recipe with the tracing-sheet instruction in front (2026-11-09) —
      // samples as its Lightning LoRA needs, with no negative, whatever the generate configuration says (F193).
      const byRecipe = im.kind === 'edit' || im.kind === 'outline'
      const recipe = im.kind === 'outline' ? outlinePrompt(im.prompt) : im.prompt
      // A redo is another picture of the same photo: what the owner said was wrong is part of its prompt, so of its key (F196).
      const keyed = (prompt: string) => this.keyFields(cfg, wf, prompt, im.seed, source ? { transform: im.kind as TransformKind, source: source.sha256, ...(fit ?? {}), ...(byRecipe ? EDIT_SAMPLING : {}) } : undefined)
      // A sheet with a request (F197): the chat model wrote the request without seeing the photo, and a request that
      // describes the subject is drawn instead of the photo. So the sheet is drawn from what the photo shows
      // (`sheetFromPhoto`; the vision model is asked in `runJob`). An engine with no vision model has nobody to ask:
      // its sheet goes as before, the instruction and then the request.
      const sheet = im.kind === 'outline' && !im.fix && !!source && !!im.prompt.trim() && !!this.askAboutPhoto
      const fields = keyed(im.fix ? withFix(recipe, im.fix) : sheet ? sheetFromPhoto(im.prompt) : recipe)
      const key = imageKey(fields)
      const repeat = decided.has(key)
      let state = decided.get(key)
      if (!state) {
        const base = { key, slug, w: fields.width, h: fields.height }
        if (distinct >= PER_CALL_CAP) { state = { status: 'off', reason: CAP_REASON }; overCap = true }
        else {
          distinct++
          // A settled job still committing is not in flight: its sidecar already says how it ended.
          const job = this.jobs.get(`${dir}|${key}`)
          const inFlight = job && !job.settled ? job : null
          const sc = inFlight ? null : readSidecar(dir, key)
          const made = !!sc && sc.status === 'done' && existsSync(pngPath(dir, key))
          const twin = inFlight || made ? null : this.autoTwin(dir, fields)
          if (inFlight) { state = { status: inFlight.status, ...base }; promote.push(inFlight) }
          else if (made) state = { status: 'done', ...base }
          else if (twin) {
            state = { ...base, key: twin.key, status: twin.status }
            if (twin.pin) { pins.push([twin.pin, fields.checkpoint]); promote.push(twin.pin) }
          } else if (this.queue.length + newJobs.length >= QUEUE_CAP) state = { status: 'off', reason: QUEUE_FULL_REASON }
          else {
            newJobs.push(this.makeJob(cfg, fields, key, im.alt, im.seed === undefined ? 'prompt' : 'model', { dir, slug, chatFile }, { toolId: at.toolId, elementId: im.id, surfaceId: at.surfaceId }, source ? { wf, transform: im.kind as TransformKind, source, ...(im.kind === 'vary' ? { denoise: VARY_DENOISE } : {}), ...(im.fix ? { fix: { said: im.fix, base: recipe } } : {}), ...(sheet ? { sheet: { extras: im.prompt } } : {}) } : { wf }))
            state = { status: 'queued', ...base }
          }
        }
        decided.set(key, state)
      }
      im.el.image = { ...state }
      if (state.status === 'off') {
        o++
        firstOff ??= state.reason
        if (state.reason === QUEUE_FULL_REASON) queueFull++
      } else {
        // The key shown, which is an 'auto' twin's when the picture was found under it.
        origins.push([originKey({ chatFile, toolId: at.toolId, elementId: im.id }), 'key' in state ? state.key : key])
        if (repeat) dup++
        if (state.status === 'done') { c++; if (!repeat) cd++ }
        else { q++; if (!repeat) qd++ }
      }
    }

    if (origins.length) {
      const refused = ensureImageIgnore(dir)
      if (refused) return offAll(refused)
      mkdirSync(imagesDir(dir), { recursive: true })
      for (const j of newJobs) writeSidecar(dir, j.sidecar)
      recordOrigins(dir, origins)
    }
    for (const j of newJobs) { this.queue.push(j); this.jobs.set(j.id, j) }
    for (const [j, ckpt] of pins) { j.sidecar.checkpoint = ckpt; j.pinned = ckpt }
    // S2 of the batch design: a picture a person waits for goes first, even when a batch queued it. It stays its
    // batch's picture (counted when it ends), and a stop of that batch no longer drops it.
    let moved = 0
    for (const j of promote) {
      const i = this.batchQueue.indexOf(j)
      if (i >= 0) { this.batchQueue.splice(i, 1); this.queue.push(j); moved++ }
    }
    if (moved) this.log(`[imagegen] ${moved} batch picture${moved === 1 ? '' : 's'} a chat asked for moved ahead of the batches`)
    summary(q, c, o, firstOff)
    // Every picture already made: no job of this call will commit the origins just recorded.
    if (origins.length && q === 0) this.commitAside(dir, `images: ${c} shown again`)

    const parts: string[] = []
    if (qd > 0) {
      // The server's address is the engine log's, never the model's: the prompt says never to call it, and the fence refuses a command at it.
      let s = `Pictures: ${qd} generating${cd ? `, ${cd} already made` : ''} — they appear in their cards by themselves; do not call RenderUI again for them.`
      // More than three is minutes of GPU (three designs × six takes ≈ 3 min at ~10 s a picture, measured 2026-10-13, F176): say how long, so the wait is not read as a failure.
      if (qd > 3) {
        if (this.lastGenMs === null) s += ' The first takes longer while the model loads.'
        else s += ` About ${newJobs.length + ahead}×${Math.max(1, Math.round(this.lastGenMs / 1000))} s at the last measured pace${ahead ? ` (${ahead} ahead in the queue)` : ''}.`
      }
      // The last check, even one that left a trusted good probe in place: the server may be away.
      const last = this.lastProbe?.result
      if (last && !last.ok) s += ` The last check of ComfyUI failed (${last.reason}); if it still fails, the cards will say so.`
      parts.push(s)
    } else if (cd > 0) parts.push(`Pictures: ${cd} already made — shown in their cards.`)
    else parts.push(notGeneratedNote(firstOff ?? CAP_REASON))
    // Four takes asked with no seeds are one picture four times: say so, or the cards fill with one picture after "4 generating".
    if (dup) parts.push(`${dup} Image${dup === 1 ? ' repeats' : 's repeat'} the prompt and seed of another — give each take its own "seed" for another picture.`)
    if (overCap) parts.push(`Only the first ${PER_CALL_CAP} pictures in a surface are generated.`)
    if (queueFull && (q > 0 || c > 0)) parts.push(`${queueFull} not generated — ${QUEUE_FULL_REASON}.`)

    let started = false
    return {
      note: parts.join(' '),
      start: () => {
        if (started) return
        started = true
        if (this.queue.length) this.kick()
      },
    }
  }

  /**
   * The seed is the model's when the Image gave one (another take, F176), else derived from the prompt (one prompt, one picture).
   * The checkpoint is the one that will paint (F179): the configured one, else the last good probe's pick, else 'auto' before
   * any probe has picked. Annotate asks the server nothing: the pick is the one known now, kept current by `warm` at each
   * project-chat turn (at most every 30 s), by a job's probe, and by `dropVanished`, which unsets it when the checkpoint
   * found gone is the pick and starts a probe at once — or, with one running, takes that one's answer, a fresh probe
   * following it only when it fails or still picks the gone checkpoint; `runJob` paints with the one the key names.
   */
  private keyFields(cfg: ComfyConfig, wf: ComfyWorkflow, prompt: string, seed?: number, extra?: { transform: TransformKind; source: string; width?: number; height?: number; steps?: number; cfg?: number; sampler?: string; scheduler?: string; negative?: string }): KeyFields {
    return {
      prompt, negative: cfg.negative, seed: seed ?? seedFor(prompt, cfg.negative), width: cfg.width, height: cfg.height,
      steps: cfg.steps, cfg: cfg.cfg, sampler: cfg.sampler, scheduler: cfg.scheduler,
      // 'none' for a graph with no checkpoint (edit, outline): never 'auto', so no probe pick is waited for or keyed on.
      checkpoint: !wf.usesCheckpoint ? 'none' : cfg.checkpoint ?? this.lastCheckpoint ?? 'auto', workflow: wf.sha256,
      ...(extra ?? {}),
    }
  }

  /**
   * The same picture under the key it was asked with before any probe had picked (F179): the `'auto'` key of `f`,
   * when its job will paint, is painting, or painted with the checkpoint `f` names — so a picture asked before the
   * first probe, or made before F179, is shown again instead of painted again. A queued `'auto'` job has taken no
   * pick yet: joining it pins it to `f`'s checkpoint (`pin`, applied by annotate once every element is decided), so
   * it paints that one whatever its own probe picks — unless that checkpoint is found gone first (its probe's list
   * lacks it, or ComfyUI refuses it), which unpins it. A running or finished one from another checkpoint is not the
   * same picture and never counts. Null when a checkpoint is configured (its keys always named it).
   */
  private autoTwin(dir: string, f: KeyFields): { key: string; status: 'queued' | 'running' | 'done'; pin: Job | null } | null {
    if (!this.config.ok || this.config.cfg.checkpoint || f.checkpoint === 'auto' || f.checkpoint === 'none') return null
    const key = imageKey({ ...f, checkpoint: 'auto' })
    const job = this.jobs.get(`${dir}|${key}`)
    if (job && !job.settled) {
      // A running job has its checkpoint on the record; a queued one still saying 'auto' paints what this join pins.
      const pin = job.status === 'queued' && job.sidecar.checkpoint === 'auto'
      return pin || job.sidecar.checkpoint === f.checkpoint ? { key, status: job.status, pin: pin ? job : null } : null
    }
    const sc = readSidecar(dir, key)
    return sc && sc.status === 'done' && sc.checkpoint === f.checkpoint && existsSync(pngPath(dir, key)) ? { key, status: 'done', pin: null } : null
  }

  private makeJob(cfg: ComfyConfig, f: KeyFields, key: string, alt: string, seedFrom: 'model' | 'prompt', p: { dir: string; slug: string; chatFile: string }, o: { toolId: string; elementId: string; surfaceId: string }, extra: JobExtra = {}): Job {
    const queuedAt = this.now()
    const sidecar: ImageSidecar = {
      schema: extra.transform ? 2 : 1, key, status: 'queued', runId: RUN_ID,
      prompt: f.prompt, negative: f.negative, alt, seed: f.seed, seedFrom, width: f.width, height: f.height, steps: f.steps, cfg: f.cfg,
      sampler: f.sampler, scheduler: f.scheduler, checkpoint: f.checkpoint,
      workflow: { source: (extra.wf ?? cfg.workflow).source, sha256: (extra.wf ?? cfg.workflow).sha256 },
      ...(extra.transform && extra.source ? { transform: extra.transform, source: extra.source, ...(extra.denoise !== undefined ? { denoise: extra.denoise } : {}), ...(extra.fix ? { fix: { said: extra.fix.said } } : {}) } : {}),
      ...(extra.loras?.length ? { loras: extra.loras } : {}),
      ...(extra.batch ? { batch: extra.batch } : {}),
      apiPrompt: null,
      comfy: { host: cfg.host, promptId: randomUUID(), outputs: [] },
      queuedAt: iso(queuedAt),
      origin: { chatFile: p.chatFile, ...o },
    }
    return { id: `${p.dir}|${key}`, dir: p.dir, slug: p.slug, key, sidecar, queuedAt, status: 'queued', pinned: null, onServer: null, settled: false, ...(extra.transform && extra.fix ? { fixBase: extra.fix.base } : {}), ...(extra.transform && extra.sheet ? { sheetExtras: extra.sheet.extras } : {}) }
  }

  // ─── worker ─────────────────────────────────────────────────────────

  private kick(): void {
    if (!this.pumping && !this.stopped) this.pumpRun = this.pump()
  }

  /** Resolves once the worker has nothing left to do, commits and a probe still running (a `warm`'s) included (tests, check.ts). */
  async whenIdle(): Promise<void> {
    while (this.pumpRun || this.asideCommits.size || this.probing) {
      const run = this.pumpRun
      if (!run) { await Promise.all([...this.asideCommits, this.probing?.then(noop, noop)]); continue }
      await run
      if (this.pumpRun === run) this.pumpRun = null
    }
  }

  /**
   * One thing at a time on the box: a picture job, the queue's own `/free`, or a shape (`makeMesh`). Each waits
   * for the one before it, in the order asked.
   */
  private boxTurn: Promise<void> = Promise.resolve()
  private onBox<T>(fn: () => Promise<T>): Promise<T> {
    const before = this.boxTurn
    let done!: () => void
    this.boxTurn = new Promise<void>(resolve => { done = resolve })
    return before.then(fn).finally(done)
  }

  /**
   * A 3D shape from one picture (`mesh.ts`: Hunyuan3D 2.1 on the image box), for MakeModel
   * (`engine/print3d/fromPicture.ts`). Runs in the picture queue's turn, never beside a picture; the vision
   * model is unloaded first, as before a transform (the shape model needs about 10 GB of the 16), and
   * ComfyUI is told to free the card afterwards. Never throws: every way it can fail is the reason.
   */
  makeMesh(ask: { image: Uint8Array; imageName: string; seed: number; detail: MeshDetail; signal?: AbortSignal }): Promise<MeshResult> {
    if (!this.config.ok || !this.client) return Promise.resolve({ ok: false, reason: this.config.ok ? 'no ComfyUI server is configured' : this.config.reason })
    if (this.stopped) return Promise.resolve({ ok: false, reason: STOPPING_REASON })
    const client = this.client
    const id = randomBytes(6).toString('hex')
    const release = this.activity.begin('picture', 'shape from a picture')
    return this.onBox(async (): Promise<MeshResult> => {
      if (this.stopped) return { ok: false, reason: STOPPING_REASON }
      if (ask.signal?.aborted) return { ok: false, reason: 'stopped before the shape was made' }
      // The image box asleep: wake it first (picture batches), or the shape fails on its first question.
      if (this.config.ok && this.config.cfg.wakeUrl) {
        try { await client.systemStats() } catch (e) { if (e instanceof ComfyError && mayBeAsleep(e.reason)) await this.wakeFor(ask.signal) }
      }
      if (this.stopped) return { ok: false, reason: STOPPING_REASON }
      if (ask.signal?.aborted) return { ok: false, reason: 'stopped before the shape was made' }
      // Run by the job once the box has said it can make a shape (its two models, its nodes): a box that cannot is
      // told so before the vision model is unloaded and the card freed for nothing.
      let began = false
      const ready = async (): Promise<void> => {
        began = true
        if (this.beforeTransform) {
          try { await this.beforeTransform() } catch (e) { this.log(`[imagegen] mesh ${id}: the step before it failed: ${errText(e)}`) }
        }
        // A picture's checkpoint left on the card by the queue goes first: the two do not fit together.
        if (this.loaded) await this.freeBox(client, `before the shape ${id}`)
        this.loaded = true
        this.log(`[imagegen] mesh ${id}: a shape from ${ask.imageName} (${ask.detail}, seed ${ask.seed}) on ${client.host}`)
      }
      const r = await runMeshJob(client, { ...ask, id, ready }, { pollMs: this.pollMs, timeoutMs: MESH_TIMEOUT_MS, now: this.now, sleep: ms => this.sleep(ms), log: this.log, stopped: () => this.stopped })
      if (began) await this.freeBox(client, `after the shape ${id}`)
      this.log(`[imagegen] mesh ${id}: ${r.ok ? `done in ${secs(r.genMs)} s, ${Math.round(r.glb.byteLength / 1024)} KiB of GLB` : `failed: ${r.reason}`}`)
      return r
    }).catch((e): MeshResult => {
      this.log(`[imagegen] mesh ${id}: threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
      return { ok: false, reason: `the engine failed while making this shape (${errText(e)})` }
    }).finally(release)
  }

  /** FIFO, at most one job in flight across the engine. */
  private async pump(): Promise<void> {
    if (this.pumping || this.stopped) return
    this.pumping = true
    // Wakefulness: the queue is one activity from its first job until it is empty, so the PC does not sleep and the
    // chat model is not unloaded under a picture the owner is waiting for (a job may outlast the turn that asked for it).
    let release: (() => void) | null = null
    try {
      while (!this.stopped) {
        const job = this.queue.shift() ?? this.batchQueue.shift()
        if (!job) {
          // The queue is empty: nothing of ours is in use on the box, so nothing of ours stays loaded there (F198).
          // ComfyUI never unloads on its own. Still inside the activity; a job asked for meanwhile is run next.
          if (!this.loaded || !this.client) break
          const client = this.client
          await this.onBox(async () => { if (this.loaded) await this.freeBox(client, 'with the queue empty') })
          continue
        }
        release ??= this.activity.begin('picture', 'image queue')
        this.running = job
        try {
          await this.onBox(() => this.runJob(job))
        } catch (e) {
          this.log(`[imagegen] ${job.key.slice(0, 8)}: the worker threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
          if (!this.stopped) {
            // A throw after the POST must not leave our prompt on the server beside the next job's.
            const held = job.onServer ? await job.onServer : null
            if (held && this.client && !this.stopped) await this.withdraw(this.client, job, held)
            await this.finish(job, { status: 'failed', reason: reasonOf(e) })
          }
        } finally {
          this.running = null
          // A re-request after a failure may already hold this id with a new job.
          if (!this.stopped && this.jobs.get(job.id) === job) this.jobs.delete(job.id)
        }
      }
    } finally {
      this.pumping = false
      release?.()
    }
  }

  private async runJob(job: Job): Promise<void> {
    if (!this.config.ok || !this.client) return this.finish(job, { status: 'failed', reason: this.config.ok ? 'no ComfyUI client' : this.config.reason })
    const cfg = this.config.cfg, client = this.client, sc = job.sidecar
    const wf = sc.transform ? cfg[sc.transform] : cfg.workflow
    let ready = await this.ensureReady(cfg)
    if (this.stopped) return
    // The image box asleep (the owner's answer of 2026-12-18): wake it through the doorman, then ask again.
    if (!ready.ok && mayBeAsleep(ready.reason) && await this.wakeBox()) {
      if (this.stopped) return
      this.probeCache = null
      ready = await this.runProbe(cfg)
      if (this.stopped) return
    }
    if (!ready.ok) return this.finish(job, { status: 'failed', reason: ready.reason })
    // Minutes may have passed since annotate: a link planted since fails the job before anything is written.
    const fault = storeFault(job.dir)
    if (fault) return this.finish(job, { status: 'failed', reason: fault })

    // The key names the checkpoint that paints (F179), so a key and its picture always agree: only a job still saying
    // 'auto' (asked before any probe, and pinned by no join, or unpinned since) takes the probe's pick. The probe's list
    // is the first check that the checkpoint is still on the server: a pin it no longer holds is let go (the key says
    // 'auto', so the job paints on the pick), and a key's checkpoint it no longer holds fails the job here, before any
    // POST, with our own reason. Either drops that checkpoint (`dropVanished`). ComfyUI's 400 refusing it
    // (`'<name>' not in`) is the check for a list read before it left, and drops it the same way.
    const listed = wf.usesCheckpoint && !cfg.checkpoint ? ready.checkpoints : undefined
    if (listed && job.pinned !== null && !listed.includes(job.pinned)) {
      const gone = job.pinned
      job.pinned = null
      sc.checkpoint = 'auto'
      this.log(`[imagegen] ${job.key.slice(0, 8)}: ComfyUI no longer lists ${gone}, which an ask pinned this 'auto' picture to; it paints on the probe's pick, ${ready.checkpoint}`)
      this.dropVanished(job.key, gone)
    }
    if (listed && sc.checkpoint !== 'auto' && !listed.includes(sc.checkpoint)) {
      const gone = sc.checkpoint
      this.dropVanished(job.key, gone)
      // What the same ask keys on now (`keyFields`); none when the drop unset the pick.
      const pick = this.lastCheckpoint
      return this.finish(job, { status: 'failed', reason: `the checkpoint ${gone} this picture was keyed on is no longer on the image server${pick ? ` — ask again and it is painted on ${pick}` : ''}` })
    }
    const keyed = sc.checkpoint === 'auto' ? null : sc.checkpoint
    if (keyed && wf.usesCheckpoint && ready.checkpoint && ready.checkpoint !== keyed) {
      this.log(`[imagegen] ${job.key.slice(0, 8)}: painting with ${keyed}, the pick when it was asked (the probe now picks ${ready.checkpoint})`)
    }
    const ckpt = keyed ?? ready.checkpoint ?? ''
    // A transform's graph may use nodes the generate probe never checks (image box §4): checked here, when one is asked,
    // so a server without the GGUF pack still paints every generated picture and names the pack for an edit or outline.
    if (sc.transform) {
      for (const cls of workflowClasses(wf.graph)) {
        let present = false
        try { present = await client.hasNode(cls) } catch (e) { if (this.stopped) return; return this.finish(job, { status: 'failed', reason: reasonOf(e) }) }
        if (!present) {
          const pack = NODE_PACKS[cls]
          return this.finish(job, { status: 'failed', reason: `ComfyUI at ${client.host} has no "${cls}" node, which the ${sc.transform} workflow uses — install it${pack ? ` (the ${pack} node pack)` : ''} or change the workflow` })
        }
      }
    }
    // LoRAs (picture batches): each must still be on the server, and the graph must have a model loader they follow.
    if (sc.loras?.length) {
      if (!takesLoras(wf.graph)) return this.finish(job, { status: 'failed', reason: `the workflow ${wf.source} has no model loader, so it cannot take a LoRA` })
      let have: string[]
      try { have = await client.models('loras') } catch (e) { if (this.stopped) return; return this.finish(job, { status: 'failed', reason: reasonOf(e) }) }
      const missing = sc.loras.map(l => l.name).filter(n => !have.includes(n))
      if (missing.length) return this.finish(job, { status: 'failed', reason: `the LoRA ${missing.join(', ')} is not on the image server (it has ${have.length ? have.slice(0, 8).join(', ') + (have.length > 8 ? ', …' : '') : 'none'})` })
      for (const cls of loraClasses(wf.graph)) {
        let present = false
        try { present = await client.hasNode(cls) } catch (e) { if (this.stopped) return; return this.finish(job, { status: 'failed', reason: reasonOf(e) }) }
        if (!present) return this.finish(job, { status: 'failed', reason: `ComfyUI at ${client.host} has no "${cls}" node, which a LoRA needs` })
      }
    }
    // A transform's photo must still be where the ask found it (image box §4).
    let photo: Uint8Array | null = null
    if (sc.transform && sc.source) {
      if (!isProjectFile(job.dir, sc.source.path)) return this.finish(job, { status: 'failed', reason: `the source photo ${sc.source.path} is no longer in the project` })
      try { photo = new Uint8Array(readFileSync(join(job.dir, sc.source.path))) } catch (e) {
        this.log(`[imagegen] ${job.key.slice(0, 8)}: reading ${sc.source.path} failed: ${reasonOf(e)}`)
        return this.finish(job, { status: 'failed', reason: reasonOf(e) })
      }
    }
    // A redo (F196) or a sheet with a request (F197): the vision model says what the photo shows — of the thing that came
    // out wrong, or of the subject a new sheet must still be traced from — and that located text goes into the
    // prompt. It is asked now, while it may still be loaded: the unload below (F194) comes after. No answer is no
    // reason not to paint — the key was built on the prompt without it. A redo then paints from the owner's words;
    // a sheet is the plain sheet, since its request without what the photo shows is drawn instead of the photo.
    let prompt = sc.prompt
    const redo = sc.fix && job.fixBase !== undefined ? { said: sc.fix.said, base: job.fixBase } : null
    const sheet = !redo && job.sheetExtras !== undefined ? { extras: job.sheetExtras } : null
    if (photo && sc.source && (redo || sheet) && this.askAboutPhoto) {
      let seen = ''
      let by: { model?: string; ms?: number } = {}
      let reason: string | null = null
      // The look gets the card to itself (F200): a checkpoint a generated picture left loaded goes first, as the
      // vision model goes before the edit model (F194). The edit model would have pushed that checkpoint out anyway.
      if (this.loaded) {
        await this.freeBox(client, 'before the look')
        if (this.stopped) return
      }
      try {
        const r = await this.askAboutPhoto(photo, sc.source.path, redo ? fixQuestion(redo.said) : SHEET_QUESTION)
        if (r.ok) {
          seen = r.answer.replace(/\s+/g, ' ').trim()
          by = { ...(r.model ? { model: r.model } : {}), ...(r.ms !== undefined ? { ms: r.ms } : {}) }
          if (!seen) reason = 'the vision model gave no answer'
        } else reason = r.reason
      } catch (e) { reason = errText(e) }
      if (this.stopped) return
      const looked = reason === null ? { seen: seen.slice(0, 2000), ...by } : { reason }
      if (redo) {
        sc.fix = { said: redo.said, ...looked }
        if (reason === null) prompt = withFix(redo.base, redo.said, seen)
        else this.log(`[imagegen] ${job.key.slice(0, 8)} redo: the photo could not be looked at for the correction (${reason}); painting from the owner's words alone`)
      } else if (sheet) {
        sc.shown = looked
        if (reason === null) prompt = sheetFromPhoto(sheet.extras, seen)
        else {
          prompt = outlinePrompt('')
          this.log(`[imagegen] ${job.key.slice(0, 8)} sheet: the photo could not be looked at (${reason}); drawing the plain sheet, without the request`)
        }
      }
    }
    // Make room on the shared GPU first (F194): the vision model's VRAM goes before the edit model comes.
    if (sc.transform && this.beforeTransform) {
      try { await this.beforeTransform() } catch (e) { this.log(`[imagegen] ${job.key.slice(0, 8)}: before the transform: ${reasonOf(e)} — painting anyway`) }
      if (this.stopped) return
    }
    // A transform's input goes up first (image box §4).
    let uploaded: string | undefined
    if (photo && sc.source) {
      try {
        uploaded = await client.uploadImage(photo, `cynco-${job.key}${extname(sc.source.path).toLowerCase() || '.png'}`)
      } catch (e) {
        this.log(`[imagegen] ${job.key.slice(0, 8)}: uploading ${sc.source.path} failed: ${reasonOf(e)}`)
        if (this.stopped) return
        return this.finish(job, { status: 'failed', reason: reasonOf(e) })
      }
    }
    const filled = fillWorkflow(wf.graph, {
      prompt, negative: sc.negative, seed: sc.seed, width: sc.width, height: sc.height, steps: sc.steps, cfg: sc.cfg,
      sampler: sc.sampler, scheduler: sc.scheduler, checkpoint: ckpt, filename_prefix: `cynco/${job.key}`,
      ...(uploaded !== undefined ? { image: uploaded } : {}), ...(sc.denoise !== undefined ? { denoise: sc.denoise } : {}),
    })
    const graph = sc.loras?.length ? withLoras(filled, sc.loras) : filled
    sc.status = 'running'
    sc.startedAt = iso(this.now())
    if (!keyed && ready.checkpoint) sc.checkpoint = ready.checkpoint
    sc.apiPrompt = graph
    sc.comfy = { ...sc.comfy, host: client.host }
    job.status = 'running'
    // Before the POST: a crash from here on leaves a record naming the prompt id.
    writeSidecar(job.dir, sc)
    const sent = sc.comfy.promptId
    this.loaded = true
    const submission = client.submit(graph, sent)
    job.onServer = submission.then(id => id, e => (e instanceof ComfyError && e.refused ? null : sent))
    let id: string
    try {
      id = await submission
    } catch (e) {
      this.log(`[imagegen] ${job.key.slice(0, 8)}: submit failed: ${reasonOf(e)}`)
      if (this.stopped) return
      if (e instanceof ComfyError && e.refused) {
        // ComfyUI queued nothing. A refusal of the checkpoint painted with says it has left the server: its
        // value_not_in_list detail, `<input>: '<name>' not in [...]` (or `(list of length N)`), puts the refused value,
        // quoted, before `not in`, so only that form counts — a refusal of another loader whose list merely names it does not.
        if (wf.usesCheckpoint && !cfg.checkpoint && ckpt && e.reason.includes(`'${ckpt}' not in`)) this.dropVanished(job.key, ckpt)
      } else {
        // The POST may have been queued with its answer lost: withdraw it before the next job goes out.
        await this.withdraw(client, job, sent)
      }
      return this.finish(job, { status: 'failed', reason: reasonOf(e) })
    }
    const submitAt = this.now()
    sc.queueMs = submitAt - job.queuedAt
    if (id !== sc.comfy.promptId) { sc.comfy.promptId = id; writeSidecar(job.dir, sc) }
    if (this.stopped) return
    this.emit({ type: 'ui.image', key: job.key, slug: job.slug, status: 'running' })

    let entry: HistoryEntry | null = null
    for (let misses = 0; !entry;) {
      try {
        entry = await client.history(id)
        misses = 0
      } catch (e) {
        misses++
        this.log(`[imagegen] ${job.key.slice(0, 8)}: history poll failed (${misses} of ${POLL_FAILURES_TOLERATED}): ${reasonOf(e)}`)
        if (misses >= POLL_FAILURES_TOLERATED && !this.stopped) {
          // Our prompt may still be queued or running there: the next job must not make it two.
          await this.withdraw(client, job, id)
          return this.finish(job, { status: 'failed', reason: reasonOf(e) })
        }
      }
      if (this.stopped) return
      if (entry) break
      if (this.now() - submitAt >= this.timeoutMs) {
        await this.withdraw(client, job, id)
        return this.finish(job, { status: 'failed', reason: `ComfyUI did not finish within ${Math.round(this.timeoutMs / 1000)} s (it may be busy with other work)` })
      }
      await this.sleep(this.pollMs)
      if (this.stopped) return
    }
    // The prompt has ended on the server: nothing of ours is left there to stop.
    job.onServer = null
    sc.genMs = this.now() - submitAt
    const exec = execMsOf(entry)
    if (exec !== null) sc.execMs = exec

    const failure = historyFailure(entry)
    if (failure) return this.finish(job, { status: 'failed', reason: failure })
    const refs = outputRefs(entry.outputs)
    if (refs.length === 0) return this.finish(job, { status: 'failed', reason: 'the workflow saved no image (add a SaveImage node)' })
    sc.comfy = { ...sc.comfy, outputs: refs }
    let bytes: Uint8Array
    try {
      bytes = await client.download(refs[0], DOWNLOAD_CAP_BYTES)
    } catch (e) {
      this.log(`[imagegen] ${job.key.slice(0, 8)}: download failed: ${reasonOf(e)}`)
      if (this.stopped) return
      return this.finish(job, { status: 'failed', reason: reasonOf(e) })
    }
    if (this.stopped) return
    const late = storeFault(job.dir)
    if (late) return this.finish(job, { status: 'failed', reason: late })
    // The local name comes from the key alone; the server's filename was only ever a query parameter.
    const part = partPath(job.dir, job.key)
    try {
      mkdirSync(dirname(part), { recursive: true })
      // A link planted at the .part name is removed, never followed: 'wx' creates a new file or fails.
      rmSync(part, { force: true })
      writeFileSync(part, bytes, { flag: 'wx' })
      renameSync(part, pngPath(job.dir, job.key))
    } catch (e) {
      this.log(`[imagegen] ${job.key.slice(0, 8)}: writing the picture into ${job.dir} failed: ${errText(e)}`)
      return this.finish(job, { status: 'failed', reason: `the picture could not be written into the project (${errText(e)})` })
    }
    sc.sha256 = sha256Of(bytes)
    sc.bytes = bytes.byteLength
    // After a transform, give the box its VRAM back: SDXL must not sit beside the vision model and the 14B fallback (image box §4).
    // A generated picture keeps its checkpoint for the next one in the queue; the empty queue frees it (F198).
    if (sc.transform) await this.freeBox(client, `after the ${sc.transform} ${job.key.slice(0, 8)}`)
    await this.finish(job, { status: 'done' })
  }

  /**
   * Checkpoint `ckpt` has left the server (F179): the probe a job trusts no longer lists it, or ComfyUI refused a job's
   * POST naming it (both found in `runJob`). The drop is always recorded with the number of the last probe started
   * (`vanished`): a probe started before it read the list from before, so when it finishes `startProbe` discards a good
   * answer that still picks `ckpt` (a fresh probe follows) and takes `ckpt` off the list of one that only lists it.
   * Every queued job pinned to it goes back to `'auto'` and paints what its own probe at job start picks.
   * While `ckpt` is still the pick, the pick is dropped — `lastCheckpoint` and the cached probe: until a probe answers
   * with a pick, a picture asked is keyed `'auto'`, and one painted on the checkpoint under its `'auto'` key still reads
   * as made; once one picks another, that picture keys on it and is painted again. A probe then starts at once; one
   * already running is joined instead, its answer judged by `startProbe` as above, and a fresh probe follows it too
   * when it fails (`reprobeAfter`).
   * A pick that already names another checkpoint (a probe since) is kept, and so is a cached good probe whose list still
   * names `ckpt` (read before it left): `ckpt` is only taken off that list, its `at` unchanged, so a job keyed on `ckpt`
   * fails in `runJob` before any POST while one keyed on the pick still paints, and no probe is started — dropping that
   * probe and probing again let one failed probe fail every picture behind for 60 s. With no pick to drop, no pin to undo
   * and no cached list naming `ckpt`, nothing else is done and nothing is logged.
   */
  private dropVanished(key: string, ckpt: string): void {
    this.vanished.set(ckpt, this.probeSeq)
    let unpinned = 0
    for (const j of this.queue) {
      if (j.pinned !== ckpt) continue
      j.pinned = null
      j.sidecar.checkpoint = 'auto'
      unpinned++
    }
    const drop = this.lastCheckpoint === ckpt
    // The cached good probe's list still names it (the pick already another): that list was read before it left.
    const cached = this.probeCache
    const trimmed = cached && !drop ? { result: withoutCheckpoint(cached.result, ckpt), at: cached.at } : null
    const staleList = !!trimmed && trimmed.result !== cached?.result
    if (!drop && !staleList && unpinned === 0) return
    const pins = unpinned ? `; ${unpinned} queued picture${unpinned === 1 ? '' : 's'} pinned to it ${unpinned === 1 ? 'goes' : 'go'} back to 'auto' and ${unpinned === 1 ? "paints on the pick its job's probe makes" : "paint on the picks their jobs' probes make"}` : ''
    if (drop) {
      this.lastCheckpoint = null
      this.probeCache = null
    } else if (staleList) {
      this.probeCache = trimmed
    }
    const pick = this.lastCheckpoint
    const what = drop ? "; probing again for the pick (until it answers, a picture asked is keyed 'auto')" : staleList ? `; the trusted probe still listed it — taken off that list${pick ? ` (the pick stays ${pick})` : ''}` : ''
    this.log(`[imagegen] ${key.slice(0, 8)}: ComfyUI no longer has ${ckpt}${what}${pins}`)
    if (drop && this.config.ok && !this.stopped) {
      // A probe running now may have read the list before the checkpoint left: `startProbe` judges its answer, and a
      // fresh probe follows it too if it fails.
      if (this.probing) this.reprobeAfter = this.probeSeq
      else this.startProbe(this.config.cfg).catch(e => this.log(`[imagegen] the probe after dropping ${ckpt} failed: ${errText(e)}`))
    }
  }

  /** Ask ComfyUI to unload its models and free its memory. One attempt: a failure is logged and not retried, so an unreachable box cannot hold the queue. */
  private async freeBox(client: ComfyClient, when: string): Promise<void> {
    this.loaded = false
    try { await client.free() } catch (e) { this.log(`[imagegen] /free ${when} failed: ${reasonOf(e)}`) }
  }

  /** The worker gives up on a prompt ComfyUI may hold: it is the worker's to cancel now, not shutdown's. */
  private async withdraw(client: ComfyClient, job: Job, id: string): Promise<void> {
    job.onServer = null
    await this.cancelOnServer(client, id)
  }

  /** Interrupt and dequeue one prompt by id. Each half is logged and never throws. */
  private async cancelOnServer(client: ComfyClient, id: string): Promise<void> {
    try {
      await client.interrupt(id)
    } catch (e) {
      this.log(`[imagegen] interrupting ${id} failed: ${reasonOf(e)}`)
    }
    try {
      await client.dequeue([id])
    } catch (e) {
      this.log(`[imagegen] dequeueing ${id} failed: ${reasonOf(e)}`)
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => {
      const t = setTimeout(() => { this.wake = null; resolve() }, ms)
      this.wake = () => { clearTimeout(t); this.wake = null; resolve() }
    })
  }

  private emit(e: UiImageEvent): void {
    try {
      this.emitFn(e)
    } catch (err) {
      this.log(`[imagegen] emitting ui.image ${e.status} for ${e.key.slice(0, 8)} failed: ${errText(err)}`)
    }
  }

  /**
   * Write a job's outcome — sidecar, journal line, `ui.image` event, log
   * line — in one synchronous step, so no annotate can run between the
   * record and the event (a re-request of a failed picture must never be
   * followed by the old failure). Returns the commit message for the caller
   * to commit; null when the job was already settled.
   */
  private record(job: Job, outcome: Outcome): string | null {
    if (job.settled) return null
    job.settled = true
    const sc = job.sidecar, key8 = job.key.slice(0, 8), end = this.now()
    const label = sc.alt || sc.prompt.slice(0, 60)
    sc.status = outcome.status
    if (outcome.status === 'failed') sc.reason = outcome.reason
    else delete sc.reason
    sc.finishedAt = iso(end)
    try {
      writeSidecar(job.dir, sc)
      if (outcome.status === 'done') appendJournal(job.dir, 'image.generated', `${label} (${key8}) — ${sc.width}x${sc.height}, ${sc.checkpoint}`)
      else appendJournal(job.dir, 'image.failed', `${label} (${key8}): ${outcome.reason}`)
    } catch (e) {
      this.log(`[imagegen] ${key8}: recording the outcome in ${job.dir} failed: ${errText(e)}`)
    }
    this.emit(outcome.status === 'done'
      ? { type: 'ui.image', key: job.key, slug: job.slug, status: 'done' }
      : { type: 'ui.image', key: job.key, slug: job.slug, status: 'failed', reason: outcome.reason })
    const total = secs(end - job.queuedAt), queue = secs(sc.queueMs ?? end - job.queuedAt)
    if (outcome.status === 'done') {
      if (sc.genMs !== undefined) this.lastGenMs = sc.genMs
      const exec = sc.execMs !== undefined ? `, exec ${secs(sc.execMs)}s` : ''
      const mb = ((sc.bytes ?? 0) / (1024 * 1024)).toFixed(1)
      this.log(`[imagegen] ${key8} done in ${total}s (queue ${queue}s, gen ${secs(sc.genMs ?? 0)}s${exec}) ${sc.width}x${sc.height} ${sc.steps} steps ${sc.checkpoint} on ${sc.comfy.host} → images/${job.key}.png (${mb} MB)`)
    } else {
      this.log(`[imagegen] ${key8} failed after ${total}s (queue ${queue}s): ${outcome.reason}`)
    }
    return outcome.status === 'done' ? `image: ${label} (${key8})` : `image failed: ${label} (${key8})`
  }

  /** Record (the page hears it with the PNG and sidecar already on disk), then commit. */
  private async finish(job: Job, outcome: Outcome): Promise<void> {
    // The box went away under a job (asleep in the middle of a batch): a good probe cached minutes ago must not vouch
    // for it, or the next job would never look again, never wake it, and fail the same way (review of 2026-12-18).
    if (outcome.status === 'failed' && isUnanswered(outcome.reason) && this.probeCache?.result.ok) this.probeCache = null
    const message = this.record(job, outcome)
    if (message !== null) await this.commit(job.dir, [job.key], message)
    if (message !== null && this.batchRuns.size > 0) {
      try { this.afterPicture(job, outcome) } catch (e) { this.log(`[imagegen] counting picture ${job.key.slice(0, 8)} against its batches failed: ${errText(e)}`) }
    }
  }

  /**
   * Commit the sidecars, the origin index, .gitignore and (unless `journal`
   * is false: nothing was journaled) the journal — never a PNG (ignored, so
   * naming one fails `git add`).
   */
  private async commit(dir: string, keys: string[], message: string, journal = true, extra: string[] = []): Promise<void> {
    try {
      await ensureHistory(dir)
      const paths = ['.gitignore', ...keys.map(k => `images/${k}.json`), 'images/index.json', ...extra, ...(journal ? ['journal.md'] : [])].filter(p => existsSync(join(dir, p)))
      const r = await commitHistory(dir, paths, message)
      if (!r.ok) this.log(`[imagegen] history commit in ${dir} failed: ${r.reason}`)
    } catch (e) {
      this.log(`[imagegen] history commit in ${dir} threw: ${errText(e)}`)
    }
  }

  /** The origins (and .gitignore) of a call that queued nothing, committed beside the turn; `commit` never rejects. */
  private commitAside(dir: string, message: string, keys: string[] = [], extra: string[] = [], journal = false): void {
    const run = this.commit(dir, keys, message, journal, extra).finally(() => { this.asideCommits.delete(run) })
    this.asideCommits.add(run)
  }


  // ─── picture batches ──────────────────────────────────────────────────

  /** Who is told when a batch ends (`engine/main.ts`: the loop's review turn). */
  setBatchEndListener(fn: ((e: BatchEnd) => void) | null): void { this.batchEndListener = fn }

  /** Seconds a picture took last, for a batch's time left; null before any was made. */
  secondsPerPicture(): number | null { return this.lastGenMs === null ? null : this.lastGenMs / 1000 }

  /**
   * Wake the image box (the owner's answer of 2026-12-18): one GET to the doorman's wake address, then a look at
   * ComfyUI every `wakePollMs` until it answers or `wakeWaitMs` has passed. Every job that meets a box that does not
   * answer joins the one wake in progress. A wake that failed is not asked again for ten minutes, so a queue of
   * pictures fails at once behind it instead of waiting five minutes each. True when the box answers.
   */
  private wakeBox(): Promise<boolean> {
    const url = this.config.ok ? this.config.cfg.wakeUrl : null
    if (!url || !this.client || this.stopped) return Promise.resolve(false)
    if (this.waking) return this.waking
    if (this.wakeFailedAt !== null && this.now() - this.wakeFailedAt < WAKE_RETRY_MS) return Promise.resolve(false)
    const client = this.client
    const run = (async (): Promise<boolean> => {
      const t0 = this.now()
      this.log(`[imagegen] the image box does not answer; asking the doorman to wake it`)
      try {
        const res = await this.fetchFn(url, { signal: AbortSignal.timeout(10_000) })
        if (!res.ok) { this.log(`[imagegen] the doorman answered the wake with HTTP ${res.status}`); this.wakeFailedAt = this.now(); return false }
        // `/wake` answers with the box's status (scripts/doorman): up means its own look answers, so the box is awake and
        // ComfyUI on it is what does not answer, which no wake mends.
        let up = false
        try { up = ((await res.json()) as { up?: unknown } | null)?.up === true } catch (e) { this.log(`[imagegen] the doorman's answer to the wake was not its status: ${errText(e)}`) }
        if (up) {
          this.log(`[imagegen] the doorman says the image box is up: ComfyUI on it does not answer, which a wake does not mend`)
          this.wakeFailedAt = this.now()
          return false
        }
      } catch (e) {
        this.log(`[imagegen] the wake could not be asked: ${errText(e)}`)
        this.wakeFailedAt = this.now()
        return false
      }
      while (!this.stopped && this.now() - t0 < this.wakeWaitMs) {
        await this.sleep(this.wakePollMs)
        if (this.stopped) return false
        try {
          await client.systemStats()
          this.log(`[imagegen] the image box answers, ${secs(this.now() - t0)} s after the wake`)
          this.wakeFailedAt = null
          return true
        } catch (e) {
          // Still asleep: looked at again after wakePollMs. Only a reason that is not "did not answer" is worth a line.
          if (!(e instanceof ComfyError && isUnanswered(e.reason))) this.log(`[imagegen] waiting for the image box: ${reasonOf(e)}`)
        }
      }
      this.log(`[imagegen] the image box did not answer within ${Math.round(this.wakeWaitMs / 1000)} s of the wake`)
      this.wakeFailedAt = this.now()
      return false
    })().finally(() => { this.waking = null })
    this.waking = run
    return run
  }

  /** The wake, for a caller a Stop can end: false at once when the signal fires; the wake itself goes on for the others. */
  private wakeFor(signal?: AbortSignal): Promise<boolean> {
    if (!signal) return this.wakeBox()
    if (signal.aborted) return Promise.resolve(false)
    return new Promise<boolean>(resolve => {
      const onAbort = () => resolve(false)
      signal.addEventListener('abort', onAbort, { once: true })
      this.wakeBox().then(v => { signal.removeEventListener('abort', onAbort); resolve(v) }, () => { signal.removeEventListener('abort', onAbort); resolve(false) })
    })
  }

  /**
   * What the image box holds: its checkpoints and its LoRAs, with the family and trigger words each LoRA's own header
   * names (`loraInfo`). Wakes the box when it does not answer. Kept ten minutes for `startBatch`'s check; `fresh` asks
   * the box again (MakePictures "models" always does, so a LoRA copied there since is seen). A Stop (`signal`) ends the
   * wait and the header reads. Never throws.
   */
  async boxModels(opts: { fresh?: boolean; signal?: AbortSignal } = {}): Promise<BoxModelsResult> {
    if (!this.config.ok || !this.client) return { ok: false, reason: this.config.ok ? 'no ComfyUI server is configured' : this.config.reason }
    const c = this.modelsCache
    if (!opts.fresh && c && this.now() - c.at < MODELS_TTL_MS) return { ok: true, ...c.value }
    const cfg = this.config.cfg, client = this.client
    try {
      try { await client.systemStats() } catch (e) {
        if (!(e instanceof ComfyError && mayBeAsleep(e.reason)) || !(await this.wakeFor(opts.signal))) throw e
      }
      const names = await client.checkpoints()
      const checkpoints = names.map(name => ({ name, family: familyOf(name) }))
      const loraNames = await client.models('loras')
      const loras: LoraInfo[] = []
      for (const name of loraNames.slice(0, LORA_HEADERS_MAX)) {
        if (opts.signal?.aborted) return { ok: false, reason: 'stopped' }
        let meta: Record<string, unknown> | null = null
        try { meta = await client.metadata('loras', name) } catch (e) { this.log(`[imagegen] the header of LoRA ${name} could not be read: ${reasonOf(e)}`) }
        loras.push(loraInfo(name, meta))
      }
      const value: BoxModels = {
        checkpoints, loras, lorasUnread: loraNames.slice(LORA_HEADERS_MAX),
        pick: cfg.checkpoint ?? this.lastCheckpoint, takesCheckpoint: cfg.workflow.usesCheckpoint, takesLoras: takesLoras(cfg.workflow.graph),
      }
      this.modelsCache = { at: this.now(), value }
      return { ok: true, ...value }
    } catch (e) {
      return { ok: false, reason: reasonOf(e) }
    }
  }

  /** The key fields of one batch picture: the batch's own settings over the configuration's. */
  private batchKeyFields(cfg: ComfyConfig, rec: BatchRecord, pic: BatchPicture): KeyFields {
    const s = rec.settings
    return {
      prompt: rec.prompts[pic.prompt], negative: s.negative, seed: pic.seed, width: s.width, height: s.height, steps: s.steps, cfg: s.cfg,
      sampler: s.sampler, scheduler: s.scheduler,
      checkpoint: !cfg.workflow.usesCheckpoint ? 'none' : s.checkpoint ?? cfg.checkpoint ?? this.lastCheckpoint ?? 'auto',
      workflow: cfg.workflow.sha256,
      ...(s.loras.length ? { loras: s.loras } : {}),
    }
  }

  /**
   * The fields that paint a picture of a batch again: the ones that give its key, with its checkpoint as the record
   * keyed it (a pick made since is not this picture's), or null when none do — the picture workflow, or the checkpoint
   * it was keyed on, has changed since. Painting it under its old key would break "a key and its picture always
   * agree" (F179).
   */
  private resumeFields(cfg: ComfyConfig, rec: BatchRecord, pic: BatchPicture, sc: ImageSidecar | null): KeyFields | null {
    const f = this.batchKeyFields(cfg, rec, pic)
    const tries: KeyFields[] = [f]
    if (sc && sc.checkpoint !== f.checkpoint) tries.push({ ...f, checkpoint: sc.checkpoint })
    if (cfg.workflow.usesCheckpoint && f.checkpoint !== 'auto') tries.push({ ...f, checkpoint: 'auto' })
    return tries.find(t => imageKey(t) === pic.key) ?? null
  }

  /**
   * Start a batch in a project chat (`MakePictures` start): its record under `images/batches/`, one job per picture
   * not made yet, behind every picture a chat surface asked for. A picture already made (the same prompt, seed and
   * settings) is shown, not painted again. Synchronous; never throws.
   */
  startBatch(at: { dir: string; slug: string; chatFile: string }, ask: BatchAsk): BatchStarted {
    if (!this.config.ok) return { ok: false, reason: this.config.reason }
    if (this.stopped) return { ok: false, reason: STOPPING_REASON }
    const cfg = this.config.cfg
    const req: BatchRequest = {
      name: ask.name.trim().slice(0, 120), prompts: ask.prompts.map(p => ({ prompt: normPrompt(p.prompt), takes: p.takes })), review: ask.review,
      ...(ask.redoOf ? { redoOf: ask.redoOf } : {}),
      settings: {
        // In the order of their names (`normaliseLoras`): the same LoRAs named in another order are the same pictures.
        checkpoint: ask.checkpoint?.trim() || null, loras: lorasFault(ask.loras) ? ask.loras ?? [] : normaliseLoras(ask.loras ?? []),
        width: ask.width ?? cfg.width, height: ask.height ?? cfg.height, steps: ask.steps ?? cfg.steps, cfg: ask.cfg ?? cfg.cfg,
        sampler: ask.sampler ?? cfg.sampler, scheduler: ask.scheduler ?? cfg.scheduler, negative: ask.negative ?? cfg.negative,
      },
    }
    const fault = batchRequestFault(req)
    if (fault) return { ok: false, reason: fault }
    if (req.settings.loras.length && !takesLoras(cfg.workflow.graph)) return { ok: false, reason: `the picture workflow (${cfg.workflow.source}) has no model loader, so a batch cannot take LoRAs` }
    if (req.settings.checkpoint && !cfg.workflow.usesCheckpoint) return { ok: false, reason: `the picture workflow (${cfg.workflow.source}) takes no checkpoint name; leave "checkpoint" out` }
    // What the box was last seen to hold, when that is recent: a name it lacks is refused now, not after the first picture.
    const known = this.modelsCache && this.now() - this.modelsCache.at < MODELS_TTL_MS ? this.modelsCache.value : null
    const warnings: string[] = []
    if (known) {
      if (req.settings.checkpoint && !known.checkpoints.some(c => c.name === req.settings.checkpoint)) return { ok: false, reason: `the image box has no checkpoint "${req.settings.checkpoint}" (MakePictures "models" lists what it has)` }
      const ckptFamily = familyOf(req.settings.checkpoint ?? known.pick)
      for (const l of req.settings.loras) {
        const info = known.loras.find(x => x.name === l.name)
        if (!info && !known.lorasUnread.includes(l.name)) return { ok: false, reason: `the image box has no LoRA "${l.name}" (MakePictures "models" lists what it has)` }
        if (info && familiesFit(info.family, ckptFamily) === 'no') return { ok: false, reason: `the LoRA ${l.name} is for ${info.family}, and the checkpoint is ${ckptFamily}: it would not work on it` }
        if (info && familiesFit(info.family, ckptFamily) === 'unsure') warnings.push(`${l.name} says it is for ${info.family ?? 'an unnamed model'}, the checkpoint looks like ${ckptFamily ?? 'an unnamed model'}: check the first pictures`)
      }
    }
    const storeRefused = storeFault(at.dir) ?? batchesFault(at.dir)
    if (storeRefused) return { ok: false, reason: storeRefused }
    const total = req.prompts.reduce((n, p) => n + p.takes, 0)
    if (this.batchQueue.length + total > BATCH_QUEUE_CAP) return { ok: false, reason: `${this.batchQueue.length} batch pictures are already waiting; at most ${BATCH_QUEUE_CAP} wait at once — ask again when some have finished, or stop a batch` }
    const id = newBatchId()
    const pictures: BatchPicture[] = []
    req.prompts.forEach((p, i) => {
      // Every picture its own seed: ComfyUI hands back a repeated prompt and seed from its cache, the same picture.
      const base = ask.seed ?? seedFor(p.prompt, req.settings.negative)
      for (let t = 0; t < p.takes; t++) pictures.push({ key: '', prompt: i, take: t, seed: base + i * 1000 + t })
    })
    const rec: BatchRecord = {
      schema: 1, id, name: req.name, slug: at.slug, chatFile: at.chatFile, createdAt: iso(this.now()),
      prompts: req.prompts.map(p => p.prompt), settings: req.settings, pictures, review: req.review && !req.redoOf,
      ...(req.redoOf ? { redoOf: req.redoOf } : {}), status: 'running',
    }
    for (const pic of pictures) pic.key = imageKey(this.batchKeyFields(cfg, rec, pic))
    const jobs: Job[] = []
    let made = 0
    const p = { dir: at.dir, slug: at.slug, chatFile: at.chatFile }
    const pins: Array<[Job, string]> = []
    // What the batch waits for before it ends: its own jobs, and every picture already painting or waiting for a chat
    // or another batch, which is not painted a second time (the review of 2026-12-18 found such a batch ended at once).
    const waiting = new Set<string>()
    for (const [i, pic] of pictures.entries()) {
      const live = this.jobs.get(`${at.dir}|${pic.key}`)
      if (live && !live.settled) { waiting.add(pic.key); continue }
      const sc = readSidecar(at.dir, pic.key)
      if (sc && sc.status === 'done' && existsSync(pngPath(at.dir, pic.key))) { made++; continue }
      if (waiting.has(pic.key)) continue
      const f = this.batchKeyFields(cfg, rec, pic)
      // The same picture asked before any probe had picked, under its 'auto' key (F179): shown, not painted again.
      const twin = this.autoTwin(at.dir, f)
      if (twin) {
        pic.key = twin.key
        if (twin.pin) pins.push([twin.pin, f.checkpoint])
        if (twin.status === 'done') made++
        else waiting.add(twin.key)
        continue
      }
      jobs.push(this.makeJob(cfg, f, pic.key, `${rec.name} #${i + 1}`.slice(0, 200), ask.seed === undefined ? 'prompt' : 'model', p, { toolId: `batch-${id}`, elementId: String(i + 1), surfaceId: `batch-${id}` }, { ...(rec.settings.loras.length ? { loras: rec.settings.loras } : {}), batch: { id, index: i } }))
      waiting.add(pic.key)
    }
    if (waiting.size === 0) { rec.status = 'ended'; rec.endedAt = rec.createdAt }
    try {
      const ignore = ensureImageIgnore(at.dir)
      if (ignore) return { ok: false, reason: ignore }
      mkdirSync(imagesDir(at.dir), { recursive: true })
      writeBatch(at.dir, rec)
      for (const j of jobs) writeSidecar(at.dir, j.sidecar)
    } catch (e) {
      this.log(`[imagegen] batch ${id}: its record could not be written: ${errText(e)}`)
      return { ok: false, reason: `the batch could not be written into the project (${errText(e)})` }
    }
    for (const [j, ckpt] of pins) { j.sidecar.checkpoint = ckpt; j.pinned = ckpt }
    for (const j of jobs) { this.batchQueue.push(j); this.jobs.set(j.id, j) }
    if (waiting.size) this.batchRuns.set(`${at.dir}|${id}`, { dir: at.dir, slug: at.slug, chatFile: at.chatFile, id, lastFail: null, retried: new Set(), waiting })
    this.commitAside(at.dir, `images: batch ${id} "${rec.name}", ${total} pictures`, jobs.map(j => j.key), [`images/batches/${id}.json`])
    this.log(`[imagegen] batch ${id} "${rec.name}": ${total} pictures — ${jobs.length} queued, ${made} already made; ${rec.settings.width}x${rec.settings.height}, ${rec.settings.steps} steps, ${rec.settings.sampler}/${rec.settings.scheduler}, cfg ${rec.settings.cfg}${rec.settings.loras.length ? `, LoRAs ${rec.settings.loras.map(l => `${l.name}@${l.strength}`).join(' ')}` : ''}`)
    if (jobs.length) this.kick()
    const pace = this.secondsPerPicture()
    const ahead = this.queue.length + this.batchQueue.length - jobs.length
    const shared = waiting.size - jobs.length
    const note = [
      waiting.size ? `${jobs.length} queued${shared ? `, ${shared} already being painted for another ask` : ''}${made ? `, ${made} already made` : ''}${ahead > 0 && jobs.length ? `, behind ${ahead} other picture${ahead === 1 ? '' : 's'}` : ''}.` : `All ${made} were made before; nothing to paint.`,
      jobs.length && pace ? `About ${Math.max(1, Math.round(((jobs.length + Math.max(0, ahead)) * pace) / 60))} min at the last pace (${pace.toFixed(0)} s a picture).` : jobs.length ? 'The first picture takes longer while the model loads.' : '',
      ...warnings,
    ].filter(Boolean).join(' ')
    return { ok: true, rec, queued: jobs.length, made, note }
  }

  /** The batch's status in words, or null when the project has no such batch. */
  batchStatus(dir: string, id: string): string | null {
    const rec = readBatch(dir, id)
    return rec ? batchStatusText(dir, rec, this.secondsPerPicture()) : null
  }

  /** Stop a batch: its waiting pictures are dropped (each recorded failed with the reason); the one painting finishes. */
  stopBatch(dir: string, id: string, reason = 'stopped by the chat'): string | null {
    const rec = readBatch(dir, id)
    if (!rec) return null
    const dropped = this.dropBatchJobs(dir, id, `the batch was stopped: ${reason}`)
    const run = this.batchRuns.get(`${dir}|${id}`)
    rec.status = 'stopped'
    rec.stopReason = reason
    rec.endedAt = iso(this.now())
    // Stopped by the chat: no review is owed, a due one included.
    delete rec.reviewDue
    try { writeBatch(dir, rec) } catch (e) { this.log(`[imagegen] batch ${id}: the stop could not be written: ${errText(e)}`) }
    // Stopped by the chat: nothing is owed it. The painting picture's end still finds no run and is not counted.
    if (run) this.batchRuns.delete(`${dir}|${id}`)
    this.log(`[imagegen] batch ${id} stopped (${reason}): ${dropped} waiting pictures dropped`)
    return `Batch ${id} stopped: ${dropped} waiting picture${dropped === 1 ? '' : 's'} dropped.`
  }

  /** Queue again every picture of a batch that is not made (failed, interrupted by a restart, stopped). */
  resumeBatch(at: { dir: string; slug: string; chatFile: string }, id: string): BatchStarted {
    if (!this.config.ok) return { ok: false, reason: this.config.reason }
    const rec = readBatch(at.dir, id)
    if (!rec) return { ok: false, reason: `no batch ${id} in this project` }
    if (this.batchRuns.has(`${at.dir}|${id}`)) return { ok: false, reason: `batch ${id} is still painting` }
    const storeRefused = storeFault(at.dir) ?? batchesFault(at.dir)
    if (storeRefused) return { ok: false, reason: storeRefused }
    const cfg = this.config.cfg
    const jobs: Job[] = []
    const waiting = new Set<string>()
    let made = 0, changed = 0
    for (const [i, pic] of rec.pictures.entries()) {
      const live = this.jobs.get(`${at.dir}|${pic.key}`)
      if (live && !live.settled) { waiting.add(pic.key); continue }
      const sc = readSidecar(at.dir, pic.key)
      if (sc && sc.status === 'done' && existsSync(pngPath(at.dir, pic.key))) { made++; continue }
      if (waiting.has(pic.key)) continue
      const f = this.resumeFields(cfg, rec, pic, sc)
      if (!f) { changed++; continue }
      waiting.add(pic.key)
      jobs.push(this.makeJob(cfg, f, pic.key, `${rec.name} #${i + 1}`.slice(0, 200), 'prompt', at, { toolId: `batch-${id}`, elementId: String(i + 1), surfaceId: `batch-${id}` }, { ...(rec.settings.loras.length ? { loras: rec.settings.loras } : {}), batch: { id, index: i } }))
    }
    if (this.batchQueue.length + jobs.length > BATCH_QUEUE_CAP) return { ok: false, reason: `at most ${BATCH_QUEUE_CAP} batch pictures wait at once` }
    rec.status = waiting.size ? 'running' : rec.status
    delete rec.stopReason
    try {
      writeBatch(at.dir, rec)
      for (const j of jobs) writeSidecar(at.dir, j.sidecar)
    } catch (e) {
      return { ok: false, reason: `the batch could not be written into the project (${errText(e)})` }
    }
    for (const j of jobs) { this.batchQueue.push(j); this.jobs.set(j.id, j) }
    if (waiting.size) this.batchRuns.set(`${at.dir}|${id}`, { dir: at.dir, slug: at.slug, chatFile: rec.chatFile, id, lastFail: null, retried: new Set(), waiting })
    if (jobs.length) this.kick()
    this.log(`[imagegen] batch ${id} resumed: ${jobs.length} queued again, ${made} made${changed ? `, ${changed} not painted (their workflow or checkpoint changed since)` : ''}`)
    const shared = waiting.size - jobs.length
    const changedText = changed ? ` ${changed} cannot be painted again as they were asked: the picture workflow or the checkpoint they were keyed on has changed since the batch began, so start a new batch for them.` : ''
    return { ok: true, rec, queued: jobs.length, made, note: (waiting.size ? `${jobs.length} queued again${shared ? `, ${shared} already being painted for another ask` : ''}, ${made} already made.` : `${made} made; nothing to paint again.`) + changedText }
  }

  /** One contact sheet of a batch (`contactSheet`), or why not. */
  async batchSheet(dir: string, id: string, page: number): Promise<{ block: import('../types.js').ImageBlock; text: string } | { error: string }> {
    const rec = readBatch(dir, id)
    if (!rec) return { error: `no batch ${id} in this project` }
    return contactSheet(dir, rec, page)
  }

  /** Drops a batch's waiting pictures from the queue, each recorded failed with `reason`, and commits them; returns how many. */
  private dropBatchJobs(dir: string, id: string, reason: string): number {
    const keep: Job[] = [], drop: Job[] = []
    for (const j of this.batchQueue) (j.dir === dir && j.sidecar.batch?.id === id ? drop : keep).push(j)
    if (drop.length === 0) return 0
    this.batchQueue.splice(0, this.batchQueue.length, ...keep)
    for (const j of drop) {
      this.record(j, { status: 'failed', reason })
      if (this.jobs.get(j.id) === j) this.jobs.delete(j.id)
    }
    this.commitAside(dir, `images: ${drop.length} of batch ${id} dropped`, drop.map(j => j.key), [], true)
    return drop.length
  }

  /**
   * A picture has ended: counted against every batch waiting for it (the batch design's S3 and algedonic channel), its
   * own and any other that found it already painting. A failed picture that is painted again is not counted yet: one
   * a chat asked for again meanwhile (its new job is waited for), and one lost because the box went away, which its own
   * batch queues once more, next (the next job wakes the box). Three failures in a row for the same reason stop a
   * batch; the last picture it waits for ends it.
   */
  private afterPicture(job: Job, outcome: Outcome): void {
    if (this.stopped) return
    const runs = [...this.batchRuns.values()].filter(r => r.dir === job.dir && r.waiting.has(job.key))
    if (runs.length === 0) return
    if (outcome.status === 'failed' && this.paintAgain(job, outcome.reason)) return
    for (const run of runs) this.countPicture(run, job, outcome)
  }

  /** Whether a failed picture is painted again, so the batches waiting for it go on waiting. */
  private paintAgain(job: Job, reason: string): boolean {
    // A chat asked for it again while this job was committing: that job is the picture now, and is not doubled.
    const live = this.jobs.get(job.id)
    if (live && live !== job && !live.settled) return true
    const b = job.sidecar.batch
    const run = b ? this.batchRuns.get(`${job.dir}|${b.id}`) : undefined
    if (!b || !run || !isUnanswered(reason) || run.retried.has(job.key)) return false
    run.retried.add(job.key)
    const sc: ImageSidecar = { ...job.sidecar, status: 'queued', runId: RUN_ID, apiPrompt: null, comfy: { host: job.sidecar.comfy.host, promptId: randomUUID(), outputs: [] }, queuedAt: iso(this.now()) }
    for (const k of ['reason', 'startedAt', 'finishedAt', 'queueMs', 'genMs', 'execMs', 'sha256', 'bytes'] as const) delete sc[k]
    const again: Job = { id: job.id, dir: job.dir, slug: job.slug, key: job.key, sidecar: sc, queuedAt: this.now(), status: 'queued', pinned: null, onServer: null, settled: false }
    try { writeSidecar(job.dir, sc) } catch (e) { this.log(`[imagegen] batch ${b.id}: picture ${job.key.slice(0, 8)} could not be queued again: ${errText(e)}`); return false }
    // Next, not last: the gallery shows it failed until it runs, and the box has just been found away.
    this.batchQueue.unshift(again)
    this.jobs.set(again.id, again)
    this.log(`[imagegen] batch ${b.id}: picture #${b.index + 1} lost with the image box; queued once more, next`)
    return true
  }

  /** One picture of a batch's has ended for good: the streak of failures, the stop it may call, the end. */
  private countPicture(run: BatchRun, job: Job, outcome: Outcome): void {
    run.waiting.delete(job.key)
    if (outcome.status === 'failed') {
      const head = outcome.reason.slice(0, 80)
      run.lastFail = run.lastFail && run.lastFail.reason === head ? { reason: head, count: run.lastFail.count + 1 } : { reason: head, count: 1 }
      if (run.lastFail.count >= BATCH_FAILURES_IN_A_ROW) {
        const why = `${BATCH_FAILURES_IN_A_ROW} pictures in a row failed: ${outcome.reason.slice(0, 240)}`
        this.dropBatchJobs(run.dir, run.id, `the batch was stopped: ${why}`)
        this.endBatch(run, 'stopped', why)
        return
      }
    } else run.lastFail = null
    if (run.waiting.size === 0) this.endBatch(run, 'ended')
  }

  /** A batch is over: its record says so, and the chat that asked is told (once; the review the owner asked for). */
  private endBatch(run: BatchRun, status: 'ended' | 'stopped', stopReason?: string): void {
    this.batchRuns.delete(`${run.dir}|${run.id}`)
    const rec = readBatch(run.dir, run.id)
    if (!rec) { this.log(`[imagegen] batch ${run.id}: its record is gone; its end is not told`); return }
    rec.status = status
    if (stopReason) rec.stopReason = stopReason
    rec.endedAt = iso(this.now())
    // Owed, not done: the record says reviewed only when the review turn starts (`reviewed`, `markReviewed`).
    const review = rec.review && !rec.reviewedAt
    if (review) rec.reviewDue = true
    try { writeBatch(run.dir, rec) } catch (e) { this.log(`[imagegen] batch ${run.id}: its end could not be written: ${errText(e)}`) }
    this.commitAside(run.dir, `images: batch ${run.id} ${status}`, [], [`images/batches/${run.id}.json`])
    const c = batchCounts(run.dir, rec)
    this.log(`[imagegen] batch ${run.id} "${rec.name}" ${status}${stopReason ? ` (${stopReason})` : ''}: ${c.done} of ${c.total} made, ${c.failed} failed`)
    const text = batchStatusText(run.dir, rec, this.secondsPerPicture())
    try { this.batchEndListener?.({ dir: run.dir, slug: run.slug, chatFile: run.chatFile, id: run.id, name: rec.name, status, review, text, ...(review ? { reviewed: () => this.markReviewed(run.dir, run.id) } : {}) }) } catch (e) { this.log(`[imagegen] batch ${run.id}: telling the chat failed: ${errText(e)}`) }
  }

  /** A batch's review turn has started: its record says so, once. */
  private markReviewed(dir: string, id: string): void {
    const rec = readBatch(dir, id)
    if (!rec || rec.reviewedAt) return
    rec.reviewedAt = iso(this.now())
    delete rec.reviewDue
    try { writeBatch(dir, rec) } catch (e) { this.log(`[imagegen] batch ${id}: its review could not be written: ${errText(e)}`); return }
    this.commitAside(dir, `images: batch ${id} reviewed`, [], [`images/batches/${id}.json`])
  }

  /**
   * The ended batches of a chat that still owe their review (`reviewDue`): the chat was not the one open when they
   * ended, or was left before the queued review ran. The loop asks when it opens that chat and starts each.
   */
  batchReviewsDue(at: { dir: string; slug: string; chatFile: string }): BatchEnd[] {
    if (this.stopped) return []
    return listBatches(at.dir)
      .filter(r => r.chatFile === at.chatFile && r.reviewDue === true && !r.reviewedAt && r.status !== 'running' && !this.batchRuns.has(`${at.dir}|${r.id}`))
      .map(r => ({
        dir: at.dir, slug: at.slug, chatFile: at.chatFile, id: r.id, name: r.name, status: r.status === 'stopped' ? 'stopped' as const : 'ended' as const,
        review: true, text: batchStatusText(at.dir, r, this.secondsPerPicture()), reviewed: () => this.markReviewed(at.dir, r.id),
      }))
  }

  // ─── shutdown ───────────────────────────────────────────────────────

  /**
   * Engine exit: interrupt and dequeue the job in flight (by its prompt_id
   * only — never a global interrupt — and only while ComfyUI may still hold
   * it), mark it and every queued job failed, and commit. A POST still in
   * flight is waited for, so the cancel names the id the server answered with
   * and arrives after the prompt is queued. Bounded to 3 s; the sidecars are
   * marked before any network or git call, so the bound never costs a record.
   */
  async shutdown(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.wake?.()
    const running = this.running
    // Taken before the jobs are recorded (that settles them): a job that already
    // finished, was refused or was withdrawn has nothing on the server to cancel.
    const onServer = running && !running.settled ? running.onServer : null
    const jobs = [...(running ? [running] : []), ...this.queue.splice(0), ...this.batchQueue.splice(0)]
    const aside = [...this.asideCommits]
    if (jobs.length === 0 && aside.length === 0) return
    const outcome: Outcome = { status: 'failed', reason: STOPPED_REASON }
    const byDir = new Map<string, string[]>()
    for (const j of jobs) {
      if (this.record(j, outcome) === null) continue
      byDir.set(j.dir, [...(byDir.get(j.dir) ?? []), j.key])
    }
    const cancel = async () => {
      const id = onServer ? await onServer : null
      if (id && this.client) await this.cancelOnServer(this.client, id)
      // The interrupted prompt's model is still on the box, and nothing of ours runs there after this (F198).
      if (this.loaded && this.client) await this.freeBox(this.client, 'with the engine stopping')
    }
    const commits = async () => {
      for (const [dir, keys] of byDir) await this.commit(dir, keys, `images: ${keys.length} stopped with the engine`)
    }
    // Side by side: a slow POST or a hung /interrupt must not hold the commits past the bound.
    const work = Promise.all([cancel(), commits(), ...aside])
    let timer: ReturnType<typeof setTimeout> | undefined
    const bound = new Promise<void>(resolve => { timer = setTimeout(() => { this.log(`[imagegen] shutdown passed its ${this.shutdownBoundMs / 1000} s bound; leaving the rest`); resolve() }, this.shutdownBoundMs) })
    await Promise.race([work.catch(e => this.log(`[imagegen] shutdown work threw: ${errText(e)}`)), bound])
    clearTimeout(timer)
  }
}
