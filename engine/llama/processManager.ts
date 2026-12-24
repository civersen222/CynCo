// engine/llama/processManager.ts
import { type ChildProcess, spawn } from 'child_process'
import { basename, dirname, join, resolve as resolvePath, sep } from 'path'
import { PortHeldError, ServerStartError } from './errors.js'
import { readGgufMeta } from './gguf.js'
import { PICTURE_MAX_TOKENS } from '../engine/contextBudget.js'
import { checkpointCostFromMeta, derivedCacheRamMib, MEASURED_DEFAULT_COST, type CheckpointCostModel } from './checkpointCost.js'
import { CheckpointCalibrator } from './checkpointCalibration.js'
import { checkSpawn, evaluateSpawn, readGpuMemory, readHostMemory, spawnRequirementFor, topCommitConsumers, type GpuMemory, type Placement, type SpawnCheck, type SpawnRequirement } from './hostResources.js'
import { cardFit, cardReport, onCard, readGpuHolders, type GpuHolder } from './cardUse.js'
import { parseEvalLine, recoveredNotice, slowNotice, SpeedWatch, type TaskSpeed } from './speedWatch.js'
import { readMeasured, writeMeasured } from './measuredStore.js'
import { listenerVerdictFor, portOwner, readListenerAges, type ListenerAge } from './portOwner.js'
import { answersWithoutKey, dropInheritedKeys, keyHeaders, mintServerKey } from './serverKey.js'
import { existsSync, statSync } from 'fs'
import { cyncoHome } from '../paths.js'
import { reasoningBudgetArg } from '../config.js'
import { randomBytes } from 'crypto'
import { ADAPTERS_FILE, plannedAdapterPaths, registryFingerprintNow, sha256Of, type AdapterEntry, type AdapterPlan } from './adapterRegistry.js'

export type ServerConfig = {
  modelPath: string
  port: number
  ctxSize?: number
  batchSize?: number
  gpuLayers?: number
  flashAttn?: boolean
  threads?: number
  loraPath?: string
  /** The registry's adapter files, loaded with every scale at zero (adapterRegistry.ts). Never beside `loraPath`. */
  loraAdapters?: string[]
  specType?: string
  specDraftN?: number
  cacheRam?: number
  reasoningBudget?: number
  ctxCheckpoints?: number
  checkpointMinStep?: number
  ubatchSize?: number
  chatTemplateFile?: string
  cacheTypeK?: string
  cacheTypeV?: string
  chatTemplateKwargs?: Record<string, string | number | boolean>
  /** Per-architecture checkpoint cost; buildServerArgs derives --cache-ram from it. Default: the measured Qwen3.8 fit. */
  checkpointCost?: CheckpointCostModel
  /** Directory llama-server may save/restore slot KV in (--slot-save-path). Unset = no snapshots. */
  slotSavePath?: string
  extraArgs?: string[] // a model descriptor's server_args, appended after the engine's own
  shards?: string[] // a model descriptor's shards: absolute paths, passed as one --shard
  visionFile?: string // a model descriptor's vision file: an absolute path, passed as --mmproj
}

/**
 * Default context window, in tokens.
 *
 * 131072 is half of what Qwen3.8-27B is trained for (262144) and costs ~2.5 GB
 * of f16 KV on the 32 GB card this stack targets. It is doubled from the 65536
 * the profiles carried because at 65536 the engine compacted 101 times in 900
 * turns on CivKings 11N — once every ~9 turns — and 49 times on 11M.
 *
 * Exported because `bootstrapProvider` needs the same number for the token
 * budget it hands the conversation loop: a ProcessManager started at 131072
 * while the loop believed 32768 would compact at a quarter of the real window.
 */
export const DEFAULT_CTX_SIZE = 131072

/**
 * A context checkpoint's host-memory cost is AFFINE in the tokens it covers,
 * not proportional to them — see checkpointCost.ts, which now derives the two
 * terms from the GGUF header (and checkpointCalibration.ts, which measures
 * them live). The measured constants this file used to carry (149.65 MiB +
 * 4.02 KiB/token on Qwen3.8-27B) live there as MEASURED_DEFAULT_COST.
 */

function envInt(name: string): number | undefined {
  const v = process.env[name]
  if (v == null || v === '') return undefined
  const n = parseInt(v, 10)
  return Number.isNaN(n) ? undefined : n
}

/**
 * Build command-line arguments for llama-server.
 */
export function buildServerArgs(config: ServerConfig): string[] {
  const args: string[] = [
    '--model', config.modelPath,
    '--port', String(config.port),
    '--host', '127.0.0.1',
    '--ctx-size', String(config.ctxSize ?? DEFAULT_CTX_SIZE),
    '--n-gpu-layers', String(config.gpuLayers ?? 999),
    '--batch-size', String(config.batchSize ?? 2048),
    '--ubatch-size', String(config.ubatchSize ?? envInt('LOCALCODE_UBATCH_SIZE') ?? 2048),
  ]

  // Native tool calling (P1.8): --jinja enables the chat-template engine so
  // OpenAI `tools` render into the prompt and tool_calls/reasoning_content
  // are parsed server-side. Required for the default native transport.
  args.push('--jinja')

  args.push('--flash-attn', config.flashAttn !== false ? 'on' : 'off')

  if (config.threads != null) {
    args.push('--threads', String(config.threads))
  }

  if (config.loraPath) {
    args.push('--lora', config.loraPath)
  } else if (config.loraAdapters?.length) {
    // Per-request adapters (adapterRegistry.ts): one argument a file, never joined, since the flag splits its value on
    // commas, and every scale at zero until a request names one. A launch with a global adapter has the line above only.
    for (const file of config.loraAdapters) args.push('--lora', file)
    args.push('--lora-init-without-apply')
  }

  // Override the GGUF's embedded chat template. Needed when a community
  // quant ships a stricter template than the model actually requires (e.g.
  // NVFP4 GGUFs whose template raises on mid-conversation system messages,
  // which the engine's context injection produces).
  if (config.chatTemplateFile) {
    args.push('--chat-template-file', config.chatTemplateFile)
  }

  // Extra kwargs handed to the jinja template. Qwen3.8 reads `reasoning_effort`
  // (low | medium | xhigh) and `preserve_thinking` from here; other models
  // ignore unknown keys.
  if (config.chatTemplateKwargs && Object.keys(config.chatTemplateKwargs).length > 0) {
    args.push('--chat-template-kwargs', JSON.stringify(config.chatTemplateKwargs))
  }

  // KV cache quantisation. Left at the server default (f16) unless a profile
  // asks for less — quantised KV costs accuracy and we have the VRAM.
  if (config.cacheTypeK) args.push('--cache-type-k', config.cacheTypeK)
  if (config.cacheTypeV) args.push('--cache-type-v', config.cacheTypeV)

  if (config.specType) {
    args.push('--spec-type', config.specType)
    args.push('--spec-draft-n-max', String(config.specDraftN ?? 2))
  }

  // Single slot — we only process one request at a time
  args.push('--parallel', '1')
  // Slot KV snapshots (see saveSlot/restoreSlot): the directory the server may
  // write session.bin into. A restart then restores instead of re-prefilling.
  if (config.slotSavePath) args.push('--slot-save-path', config.slotSavePath)
  // Qwen3.6/3.8 are hybrid Gated DeltaNet + attention models. llama.cpp context
  // checkpoints snapshot recurrent state during prefill so warm turns roll
  // back to the nearest checkpoint instead of re-prefilling from token 0
  // (ggml-org/llama.cpp#21831). Those snapshots live in the host prompt cache,
  // which --cache-ram caps.
  //
  // F91: --cache-ram is DERIVED from the context and the checkpoint count
  // rather than left on llama-server's fixed 8192 MiB, because the three are
  // one decision. Raising the window raises what each checkpoint can cost
  // (see the affine model above — 407 MiB at 65536, 664 MiB at 131072) and
  // raising the count multiplies it; leaving the budget behind is what produced
  // "failed to allocate memory for prompt cache state: bad allocation" 753
  // turns into CivKings 11M.
  //
  // NOTE: prefix reuse also requires the client prompt to be strictly
  // append-only — see engine/__tests__/engine/prefixStability.test.ts.
  //
  // 32 checkpoints is llama-server's own default. 37461e1 doubled it to 64 in
  // the same commit that left --cache-ram at the server default, and nobody
  // multiplied the two; that product is F91.
  const ctxCheckpoints = config.ctxCheckpoints ?? envInt('LOCALCODE_CTX_CHECKPOINTS') ?? 32
  // Read the context back out of `args` rather than off `config`, so the
  // derivation follows whatever actually reached the server — including the
  // default. A cache-ram computed from a ctxSize the server never saw is the
  // same bug in a new place.
  const emittedCtxSize = Number(args[args.indexOf('--ctx-size') + 1])
  const cacheRam = config.cacheRam != null
    ? String(config.cacheRam)
    // string passthrough — value forwarded verbatim, no envInt
    : process.env.LOCALCODE_CACHE_RAM || String(derivedCacheRamMib(emittedCtxSize, ctxCheckpoints, config.checkpointCost ?? MEASURED_DEFAULT_COST))
  args.push('--cache-ram', cacheRam)
  args.push('--ctx-checkpoints', String(ctxCheckpoints))
  args.push('--checkpoint-min-step', String(config.checkpointMinStep ?? envInt('LOCALCODE_CHECKPOINT_MIN_STEP') ?? 256))
  // Default 256: >256 thinking tokens hurts tool-call accuracy and uncapped reasoning
  // can burn 30K+ invisible tokens (5+ min wasted per iteration).
  // Raise via LOCALCODE_REASONING_BUDGET if your model needs more deliberation. The same number
  // is the ceiling of the per-request thinking cap (`reasoningBudgetArg`, engine/config.ts).
  const reasoningBudget = reasoningBudgetArg(config.reasoningBudget)
  args.push('--reasoning-budget', reasoningBudget)

  if (config.shards?.length) args.push('--shard', config.shards.join(','))
  // The model's eyes, and the most tokens one picture may take: the figure the context budget counts a picture as.
  if (config.visionFile) args.push('--mmproj', config.visionFile, '--image-max-tokens', String(PICTURE_MAX_TOKENS))
  return config.extraArgs?.length ? [...args, ...config.extraArgs] : args
}

/**
 * Validate that the served chat template supports native tool calls (P1.8).
 * Checks GET /props for a template that references tools; a template without
 * tool support silently renders requests WITHOUT the tool list — the model
 * would never see its tools. Non-fatal: callers log loudly and continue
 * (the simulated kill switch still works). `headers`: the server's key (F328).
 */
export async function validateChatTemplate(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
  headers: Record<string, string> = {},
): Promise<{ ok: boolean; reason?: string; preservesReasoning?: boolean }> {
  try {
    const resp = await fetchImpl(`${baseUrl}/props`, { headers, signal: AbortSignal.timeout(5000) })
    if (!resp.ok) return { ok: false, reason: `/props HTTP ${resp.status}` }
    const props = await resp.json() as any
    const template: string = props?.chat_template
      ?? props?.default_generation_settings?.chat_template ?? ''
    // F323: the server's own reading of the template: it renders earlier reasoning sent back with the messages.
    const preservesReasoning = props?.chat_template_caps?.supports_preserve_reasoning === true
    if (!template) return { ok: false, reason: 'no chat_template in /props', preservesReasoning }
    if (!/tool/i.test(template)) {
      return {
        ok: false,
        reason: 'chat template has no tool support — native tool calls will not render. ' +
          'Set chat_template_file in the profile to a tool-capable template (see VENDORED serving notes).',
        preservesReasoning,
      }
    }
    return { ok: true, preservesReasoning }
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) }
  }
}

/** How far back a restart still counts against the budget. */
const RESTART_WINDOW_MS = 600_000
/** Restarts allowed inside one window before we call it a crash loop. */
const MAX_RESTARTS_IN_WINDOW = 3

/**
 * How many of `times` fall inside the window ending at `now`.
 *
 * The comparison is strict, so a restart exactly `windowMs` old is outside the
 * window — one keystroke of difference that only shows up when a long session
 * sits on the boundary.
 */
export function recentRestartCount(times: number[], now: number, windowMs: number): number {
  return times.filter(t => now - t < windowMs).length
}

/**
 * Whether an exited llama-server should be brought back up.
 *
 * Deliberate stops are never restarted — stop(), restartWithAdapter() and
 * restartWithoutAdapter() kill the child on purpose, and respawning there would
 * race the caller's own startProcess and leave two servers on one port.
 *
 * The budget matters as much as the restart: a server that cannot stay up must
 * eventually surface as an error rather than hide a permanent fault behind an
 * infinite respawn.
 */
export function shouldRestartAfterExit(
  { deliberate, recentRestarts, maxRestarts }: {
    deliberate: boolean
    recentRestarts: number
    maxRestarts: number
  },
): boolean {
  if (deliberate) return false
  return recentRestarts < maxRestarts
}

/**
 * Delay before a crash-triggered restart. F140 spent the 3-in-600s budget in
 * 14 minutes against a memory-pressure event that lasted 14 minutes; with
 * backoff the same three attempts span 5s + 10s + 20s of waiting plus three
 * pre-spawn checks, each of which can refuse (see hostResources.ts) without
 * consuming a restart.
 */
export function restartDelayMs(recentRestarts: number): number {
  return Math.min(5_000 * 2 ** recentRestarts, 120_000)
}

/** How long a refused restart waits before looking again. */
const REFUSAL_RECHECK_MS = 120_000

/** What a starting server wrote to stderr: its first error-level line and its last line (F280). */
export type ServerSaid = { firstError: string | null; lastLine: string | null }

/** An error-level line of llama-server's log: `0.00.839.112 E llama_model_load: error loading model: ...`. */
const SERVER_ERROR_LINE = /^(?:[\d.]+\s+)?E\s+(\S.*)$/

/** Notes one stderr chunk: every line becomes the last line, and the first error-level line with a message is kept. */
export function noteServerSaid(said: ServerSaid, chunk: string): void {
  for (const raw of chunk.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    said.lastLine = line
    if (said.firstError === null) {
      const m = SERVER_ERROR_LINE.exec(line)
      if (m) said.firstError = m[1].trim()
    }
  }
}

/** The error of a start whose server exited before it answered /health: the code or signal and what it said (F280). */
export function exitedBeforeHealthy(code: number | null, signal: string | null, said: ServerSaid): string {
  const how = code !== null ? `with code ${code}` : `on signal ${signal}`
  const what = said.firstError !== null ? `its first error line: ${said.firstError}`
    : said.lastLine !== null ? `its last line: ${said.lastLine}`
      : 'it wrote nothing to stderr'
  return `llama-server exited ${how} before it answered /health; ${what}`
}

/** The one snapshot file per model directory; llama-server refuses path separators in the name. */
export const SLOT_SNAPSHOT_FILE = 'session.bin'
/**
 * Minimum spacing between periodic slot saves. A save writes the whole slot
 * state (~40 KB/token, 2.6 GB at 37k tokens on Qwen3.8) and holds the slot for
 * seconds, so it is a bounded-loss measure, not a per-turn one: a crash loses at
 * most one interval of prefill instead of the whole conversation.
 */
export const SLOT_SNAPSHOT_INTERVAL_MS = Number(process.env.LOCALCODE_SLOT_SNAPSHOT_MS) || 300_000
/** VRAM is released a moment after a process dies; one re-read before refusing on it. */
const GPU_RECHECK_DELAY_MS = 3_000

export type ModelState = 'cold' | 'loading' | 'warm' | 'waiting'

/** Injected by bootstrapProvider (and tests) into ensureRunningLazy. */
export type LazyWaitDeps = {
  /** gpu-busy.json with a live owner, or null. */
  readBusy: () => import('../daemon/gpuBusyFile.js').GpuBusy | null
  isPortOccupied: () => Promise<boolean>
  /** Does whatever holds the port answer /health? Default: a 2 s GET. What happens to a healthy one is `portOwner`'s answer. */
  isHealthy?: () => Promise<boolean>
  /** Whose server holds the port (portOwner.ts). `foreign` and `app` are stopped once and the port taken; `engine` and `unknown` are waited on. */
  portOwner?: () => Promise<import('./portOwner.js').PortOwner>
  /**
   * The server `portOwner` just called an `app`'s is stopped by the app module (engine/apps/gpu.ts), which says which
   * app through `say` and records what the app is owed afterwards. Absent: an app's server is stopped like a foreign one.
   * `{ refused: why }`: the app module could not stop it and has said so (F223); the port is not waited for.
   */
  takeFromApp?: (say: (message: string) => void) => Promise<'displaced' | 'leftover' | { refused: string } | void>
  maxWaitMs: number
  pollMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  onWaiting?: (info: { reason: string; remainingMs: number | null }) => void
  /** Aborted when nobody is asking for the model any more (Stop): the wait ends and nothing is spawned. A load already started is not interrupted. */
  signal?: AbortSignal
}

/**
 * What a cancelled wait rejects with: the signal's own reason when it is an error, as `fetch` does, so a
 * Stop looks the same to the caller whether it lands on the wait for the port or on the request (F204).
 */
export function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError')
}

export type ProcessManagerConfig = {
  binaryPath: string
  modelPath: string
  port: number
  ctxSize?: number
  batchSize?: number
  gpuLayers?: number
  flashAttn?: boolean
  threads?: number
  specType?: string
  specDraftN?: number
  cacheRam?: number
  reasoningBudget?: number
  ctxCheckpoints?: number
  checkpointMinStep?: number
  ubatchSize?: number
  chatTemplateFile?: string
  cacheTypeK?: string
  cacheTypeV?: string
  chatTemplateKwargs?: Record<string, string | number | boolean>
  shards?: string[]; visionFile?: string; extraArgs?: string[]; hostBytes?: number // from the model's descriptor: server_args, and weights bytes kept in host memory
  /** A described model only: its shards and attention memory, for the pre-spawn check (attentionMemory.ts placementFor). */
  placement?: Placement
  /** A described model with no qualification record on this PC: what a chat is told once (qualification.ts unmeasuredVerdict). */
  loadNotice?: string
  /** Per-request LoRA adapters: what this launch makes of the model's registry (adapterRegistry.ts). Absent or `off`: none. */
  adapterPlan?: AdapterPlan
  /** Test seam: the generation a checked set of adapters is given. Production leaves it unset (random). */
  newGeneration?: () => string
  /** Per-architecture checkpoint cost; when unset the manager reads the GGUF header (or a stored calibration). */
  checkpointCost?: CheckpointCostModel
  /** Test seam: replace the live host/GPU measurement. Production leaves it unset. */
  preSpawnCheck?: () => Promise<SpawnCheck>
  /** Directory for slot KV snapshots (--slot-save-path). Unset = no snapshots. */
  slotSavePath?: string
  /** Test seam: the fetch used for the slot save/restore API. */
  fetchImpl?: typeof fetch
  /** Test seam: where the checkpoint calibration and what was measured of the model are kept. Production leaves it unset (`<CynCo home>/llama`). */
  storeDir?: string
  /** Test seam: the look at the graphics card (nvidia-smi and Windows' per-program counters). Production leaves it unset. */
  readCard?: () => Promise<CardReading>
}

/** One look at the graphics card: what it has free, and who holds it (null when that cannot be read). */
export type CardReading = { gpu: GpuMemory; holders: GpuHolder[] | null }

/**
 * What `ProcessManager.switchModel` answers (F292). `switched`: the other model's server is up. `next-load`: no
 * server was running, so nothing was started and the next load is the other model. `refused`: nothing was stopped.
 * `failed`: the other model did not start; `serving` says whether the model it had is up again (`previous`) or
 * no server is (`none`, with why in `restoreError`); either way the manager is back on the model it had.
 */
export type ModelSwitchResult =
  | { kind: 'switched' }
  | { kind: 'next-load' }
  | { kind: 'refused'; reason: string }
  | { kind: 'failed'; reason: string; serving: 'previous' | 'none'; restoreError?: string }

/**
 * Everything of a manager that belongs to the model it serves: the binary of its build, its launch, its checkpoint
 * cost model and the calibrator that holds that model to the server's own lines, the speed it usually writes at, the
 * name its measurements are kept under, and the notice a chat is owed about it. One value, built by `servingFor` and
 * replaced whole by `switchModel` (F292), so that nothing of one model is left behind under another.
 *
 * This is also where a second kind of server would be told apart (the inference-engine design's "ProcessManager
 * gains a server-kind seam", docs/decisions/2026-11-30-cybernetic-inference-engine-design.md): a start reads its
 * binary and its arguments from here and from nowhere else, so a kind is one more field with its own argument builder.
 */
type Serving = {
  binaryPath: string
  /** The launch as configured, with the checkpoint cost this manager derived filled in. */
  config: ProcessManagerConfig
  checkpointCost: CheckpointCostModel
  calibrator: CheckpointCalibrator
  speedWatch: SpeedWatch
  /** The model file, with its spec type and `vision` when the launch has them (measuredStore.ts, F285). */
  modelKey: string
  /** The config's `loadNotice` until it has been said (`sayLoadNoticeOnce`). */
  noticeOwed: string | null
}

function servingFor(config: ProcessManagerConfig, storeDir: string): Serving {
  const modelKey = basename(config.modelPath)
  // A launch with spec decoding has a draft beside the model: its checkpoints hold the draft's state too (Qwen4 on
  // b12973: 69.843 MiB with draft-mtp, 63.094 without), it takes more of the card and writes at another speed. So
  // what was measured of a launch, the checkpoint fit (F283) and the card and speed (F285), is kept per file and
  // spec type.
  const launchKey = config.specType ? `${modelKey} spec=${config.specType}` : modelKey
  // A vision file takes card memory beside the model and holds no part of a checkpoint, so the card and speed records
  // of a launch with one are its own, and the checkpoint fit is shared.
  const measuredKey = config.visionFile ? `${launchKey} vision` : launchKey
  // Precedence: a calibration measured on THIS machine for THIS launch (file and spec type), then the
  // header-derived model, then the measured default with the reason it applied.
  let cost = config.checkpointCost ?? CheckpointCalibrator.loadStored(storeDir, launchKey)
  if (!cost) {
    try {
      cost = checkpointCostFromMeta(readGgufMeta(config.modelPath))
    } catch (e) {
      cost = { ...MEASURED_DEFAULT_COST, detail: `could not read ${modelKey}: ${e instanceof Error ? e.message : String(e)}` }
    }
  }
  return {
    binaryPath: config.binaryPath,
    config: { ...config, checkpointCost: cost },
    checkpointCost: cost,
    calibrator: new CheckpointCalibrator({ model: cost, modelKey: launchKey, storeDir, warn: m => console.warn(m) }),
    speedWatch: new SpeedWatch({
      usual: readMeasured(storeDir, measuredKey).tokPerSec ?? null,
      keep: tokPerSec => writeMeasured(storeDir, measuredKey, { tokPerSec }),
    }),
    modelKey: measuredKey,
    noticeOwed: config.loadNotice ?? null,
  }
}

export class ProcessManager {
  readonly port: number
  /** The model this manager serves, with everything that is that model's (`Serving`). Replaced by `switchModel`. */
  private serving: Serving
  private get binaryPath(): string { return this.serving.binaryPath }
  private get baseConfig(): ProcessManagerConfig { return this.serving.config }
  private child: ChildProcess | null = null
  private currentLoraPath: string | null = null
  /** The adapters this server was checked to hold, bound to that one child; null until checked, and again once it is gone. */
  private verifiedAdapters: VerifiedAdapters | null = null
  /** Why no adapted request is taken now; null when nothing stands against it, or no adapters were asked for. */
  private adapterProblem: string | null = null
  /** The slot holds a request an app made through the adapter route, not the conversation: it is not saved as one. */
  private slotForeign = false
  /** Every adapter id the server said it holds, for that child: CynCo's own requests name them all at zero. */
  private residentAdapters: { child: ChildProcess; ids: number[] } | null = null
  /** Timestamps of crash-triggered restarts, for the rolling-window budget, and nothing else. */
  private restartTimes: number[] = []
  /**
   * The next start restores the last slot snapshot (F278): set when a crash restart is scheduled, and when the idle
   * unload's save succeeded (`unloadKeepingSlot`); cleared once a start has tried the restore. The first start of an
   * engine owes nothing.
   */
  private snapshotOwed = false
  /**
   * The idle unload in progress (`unloadKeepingSlot`), null otherwise. Its server is up while the save runs and is
   * stopped after it, so the lazy path waits for it instead of handing a request to that server (F286).
   */
  private unloading: Promise<void> | null = null
  /**
   * The model switch in flight (`switchModel`), null otherwise. Between its stop and its start no server is up, so a
   * request waits for it (`ensureRunningLazy`, `settled`) and a second switch is refused (F292).
   */
  private switching: Promise<void> | null = null
  /**
   * The slot folders of models this manager was switched away from with a save that succeeded: a model switched
   * back to gets that slot restored, and a model switched to for the first time restores nothing, whatever an
   * earlier engine left in its folder (F292, by F278's rule).
   */
  private savedSlots = new Set<string>()
  onEvalTokPerSec?: (tps: number) => void
  /** Last chat-template validation failure reason, null when OK (P1.8). */
  templateWarning: string | null = null
  /** Whether the running server says its chat template renders earlier reasoning sent back (F323); read at each start. */
  preservesReasoning = false
  /** The checkpoint cost model this manager derives --cache-ram from. Public so the launch line and tests can name its source. */
  get checkpointCost(): CheckpointCostModel { return this.serving.checkpointCost }
  private get calibrator(): CheckpointCalibrator { return this.serving.calibrator }
  /** Called with the reason whenever a spawn is refused, the restart budget is exhausted, or a server answers without its key (F328). main.ts wires it to a governance.alert. */
  onFault?: (reason: string) => void
  /** Called once a start's adapters are checked: the generation and each key with its file's SHA-256 (engine/learning/route.ts). */
  onAdaptersVerified?: (v: { generation: string; baseId: string; adapters: Array<{ key: string; sha256: string }> }) => void
  /**
   * The notice channel to the chat: main.ts relays each line to the dashboard as an info alert, which the page
   * writes as a `model:` line on the desk and the phone. The lazy path says why the model is not answering yet
   * (once per poll while another process owns the GPU); a model that writes far below its usual speed is said
   * here too, with what the graphics card holds, and once more when it is back (F268).
   */
  onWaiting?: (reason: string) => void
  /** A server on our port that the lazy path tried to stop and could not (F223), with what was said about it. Forgotten when a model loads. */
  private unstoppable: { detail: string; why: string; said: string } | null = null
  /** The server on the model port that could not be stopped, as `portOwner` described it, or null. The fallback answers behind it (`busyFallback.ts`). */
  cannotStop(): { detail: string; why: string } | null {
    return this.unstoppable ? { detail: this.unstoppable.detail, why: this.unstoppable.why } : null
  }
  /**
   * Asked once by the pre-spawn check when the card is short of VRAM: free what can be freed by asking, and say how
   * many things let go. bootstrapProvider wires it to engine/apps/ollama.ts, which asks Ollama to unload the models
   * it holds for the owner's apps.
   */
  relieveGpu?: () => Promise<number>
  /**
   * Asked by the eager start when something is on the port: if it is one of the owner's apps' servers, the app
   * module stops it, says which app and records what the app is owed, and answers true (engine/apps/gpu.ts, F219).
   * False, absent or throwing: the port is cleared as before.
   */
  takePortFromApp?: () => Promise<boolean>
  /**
   * The standing key of the owner's apps (serverKey.ts `appsKey`), asked at each start and given to the server beside
   * the start's own. bootstrapProvider wires it; null or absent: the server has its own key alone.
   */
  appsKey?: () => string | null
  /** The last pre-spawn refusal, null when the last attempt was allowed to spawn. */
  lastRefusal: string | null = null
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  /** A spawn-level failure (ENOENT, EACCES) for the current attempt; waitForHealth surfaces it immediately. */
  private spawnFailure: Error | null = null
  /** The key of the server last started, minted at that start and kept here alone (F328). Null before the first. */
  private serverKey: string | null = null
  private lastSlotSave = 0
  private slotSaveInFlight: Promise<unknown> | null = null
  /** F235: the stall recovery in flight; a second cut joins it rather than restarting twice. */
  private stallRecovery: Promise<void> | null = null
  private now: () => number = () => Date.now()
  private fetchImpl: typeof fetch
  /** Where what this machine measured of the model is kept, and under which name: its file, and its spec type when the launch has one (measuredStore.ts, F285). */
  private storeDir: string
  private get modelKey(): string { return this.serving.modelKey }
  /** F268: holds each finished task's speed against the model's usual one. */
  private get speedWatch(): SpeedWatch { return this.serving.speedWatch }
  /** F268: has this server's use of the card been measured? Once per load, at its first finished task. */
  private cardMeasured = false
  private readCard: () => Promise<CardReading>
  private wait: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms))

  constructor(config: ProcessManagerConfig) {
    this.port = config.port
    this.storeDir = config.storeDir ?? join(cyncoHome(), 'llama')
    this.serving = servingFor(config, this.storeDir)
    this.readCard = config.readCard ?? (async () => {
      const [gpu, holders] = await Promise.all([readGpuMemory(), readGpuHolders()])
      return { gpu, holders }
    })
    this.fetchImpl = config.fetchImpl ?? fetch
  }

  isRunning(): boolean {
    return this.child !== null && this.child.exitCode === null
  }

  /**
   * What a request to this manager's own server must carry (F328). Asked at each request, never kept: the next start
   * has another key. `/health` is asked without it, here and everywhere: it answers without a key, and the server
   * on the port may be another's, which is not told ours.
   */
  serverHeaders(): Record<string, string> {
    return keyHeaders(this.serverKey)
  }

  // ---- lazy path (wakefulness slice 2) ------------------------------------
  private lazyPhase: 'idle' | 'waiting' | 'loading' = 'idle'

  /**
   * What the dashboard and the widget show: `warm` = a server of ours is up,
   * `loading` = startProcess in flight, `waiting` = the lazy path is holding
   * off because another process owns the GPU, else `cold`.
   */
  modelState(): ModelState {
    // A switch is between two servers, or checking the one it would start: the next answer is not there yet.
    if (this.lazyPhase === 'loading' || this.switching) return 'loading'
    if (this.lazyPhase === 'waiting') return 'waiting'
    return this.isRunning() ? 'warm' : 'cold'
  }

  /**
   * The lazy counterpart of ensureRunning(): never kills another CynCo
   * engine's server. While `readBusy()` names a running one-shot
   * (gpu-busy.json with a live pid) it waits, polling every `pollMs`,
   * reporting the trigger and the remaining time through `onWaiting`. A
   * healthy server on the port with no busy file is waited on when it is an
   * engine's or its owner cannot be read, and stopped (once) when it is
   * nobody's (F202, portOwner.ts). "Stopped" is said once the port is free;
   * a server that is still there is said to be, with the reason, and the call
   * ends with a PortHeldError instead of a wait that nothing would end (F223).
   * A port that is bound but does not answer /health is stale and is killed. Gives up after `maxWaitMs` with an error
   * naming the trigger. The F140 pre-spawn check still runs inside
   * startProcess. Pinned by `ProcessManager.ensureRunningLazy` in
   * processManager.test.ts.
   */
  async ensureRunningLazy(deps: LazyWaitDeps): Promise<void> {
    // A switch in flight stops one server and starts another: a request waits for it and is answered by the model
    // it leaves, never by a third server of its own started in between (F292).
    if (this.switching) await this.waitUnlessStopped(this.switching, deps.signal)
    // A server being unloaded is up until its save ends, then stopped: a request sent to it meanwhile is cut (F286).
    // A Stop ends this wait as it ends the others (F204); the unload goes on.
    if (this.unloading) await this.waitUnlessStopped(this.unloading, deps.signal)
    if (this.isRunning()) return
    const pollMs = deps.pollMs ?? 5_000
    const now = deps.now ?? (() => Date.now())
    // The default sleep ends early when the wait is cancelled; the loop's next check then throws.
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => {
      if (deps.signal?.aborted) { resolve(); return }
      const done = () => { clearTimeout(timer); deps.signal?.removeEventListener('abort', done); resolve() }
      const timer = setTimeout(done, ms)
      deps.signal?.addEventListener('abort', done, { once: true })
    }))
    // F204: asked before every poll and before every spawn, so a stopped turn neither waits on nor loads a model.
    const stopIfAborted = () => {
      if (!deps.signal?.aborted) return
      console.log('[llama-cpp] stopped waiting for the model port: the request was stopped')
      throw abortError(deps.signal)
    }
    const started = now()
    const isHealthy = deps.isHealthy ?? (() => this.portAnswersHealth())
    const whoseServer = deps.portOwner ?? (() => portOwner(this.port))
    // Asked until it is settled: an engine's server stays an engine's, and a
    // foreign one is stopped once, never in a loop.
    let ownerSettled = false
    let lastTrigger: string | null = null
    // One notice per state, not one per 5 s poll: keyed on the reason and the
    // remaining whole minutes (review #2).
    let lastNoticeKey: string | null = null
    const notice = (reason: string, remainingMs: number | null) => {
      const key = `${reason}|${remainingMs === null ? '-' : Math.ceil(remainingMs / 60_000)}`
      if (key === lastNoticeKey) return
      lastNoticeKey = key
      console.log(`[llama-cpp] waiting for the model port: ${reason}${remainingMs === null ? '' : `, about ${Math.ceil(remainingMs / 60_000)} min left`}`)
      deps.onWaiting?.({ reason, remainingMs })
    }
    const spawn = async () => {
      stopIfAborted()
      this.lazyPhase = 'loading'
      // A crash may have scheduled its own restart; one spawn, not two (review #5).
      if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null }
      this.unstoppable = null
      await this.startProcess()
      this.sayLoadNoticeOnce()
    }
    const tell = (message: string) => { console.log(`[llama-cpp] ${message}`); this.onWaiting?.(message) }
    try {
      for (;;) {
        stopIfAborted()
        const busy = deps.readBusy()
        if (busy) {
          lastTrigger = busy.triggerId
          this.lazyPhase = 'waiting'
          const remainingMs = Math.max(0, Date.parse(busy.startedAt) + busy.timeoutMs - now())
          notice(`GPU busy with ${busy.triggerId} (${busy.task})`, remainingMs)
        } else if (await deps.isPortOccupied()) {
          if (await isHealthy()) {
            if (!ownerSettled) {
              const owner = await whoseServer()
              ownerSettled = owner.owner !== 'unknown'
              if (owner.owner === 'foreign' || owner.owner === 'app') {
                // F202: a healthy server no CynCo engine started (another project's,
                // or one left behind by hand). Nothing will ever free the port for us.
                // The same server that could not be stopped a moment ago: not tried and not announced again.
                if (this.unstoppable?.detail === owner.detail) throw new PortHeldError(this.port, this.unstoppable.said)
                const byAppModule = owner.owner === 'app' && !!deps.takeFromApp
                let lastSaid = ''
                let why: string | null = null
                let refused = false
                if (byAppModule) {
                  // One of the owner's apps: the app module stops it, names the app, and owes it its server back.
                  const outcome = await deps.takeFromApp!((message) => { lastSaid = message; tell(message) })
                  if (outcome && typeof outcome === 'object') { refused = true; why = outcome.refused }
                } else {
                  why = (await this.killProcessOnPort(this.port)) ?? null
                }
                // A kill that Windows refused outright frees nothing: the five seconds are for a server that is on its way out.
                let free = false
                for (let i = 0; i < 10 && !free && !refused && why === null; i++) {
                  await sleep(500)
                  free = !(await deps.isPortOccupied())
                }
                if (free) {
                  // Said now, not before the kill: the live hand-off of 2026-11-11 announced a stop that had been refused (F223).
                  if (!byAppModule) tell(`port ${this.port} was held by a server that is not CynCo's: ${owner.detail}. Stopped it to load the model.`)
                  await spawn()
                  return
                }
                why = why ?? 'it was still listening 5 s after the kill'
                if (!refused) {
                  lastSaid = `port ${this.port} is held by a server that is not CynCo's: ${owner.detail}. CynCo could not stop it: ${why}. Close the window it was started from; CynCo's model loads once the port is free.`
                  tell(lastSaid)
                }
                // Nothing will free this port, so no wait is offered behind it: the request ends here with the reason.
                this.unstoppable = { detail: owner.detail, why: why!, said: lastSaid }
                throw new PortHeldError(this.port, lastSaid)
              }
            }
            // Another engine's server (a dispatched mission, a second engine), or one
            // whose owner could not be read: the F182 shape. Wait (review #6).
            this.lazyPhase = 'waiting'
            lastTrigger = lastTrigger ?? `another llama-server on port ${this.port}`
            notice(`another llama-server owns port ${this.port}`, null)
          } else {
            console.log(`[llama-cpp] port ${this.port} bound but /health does not answer and no gpu-busy.json owner — stale, killing it`)
            await this.killProcessOnPort(this.port)
            await spawn()
            return
          }
        } else {
          await spawn()
          return
        }
        if (now() - started >= deps.maxWaitMs) {
          const mins = Math.round(deps.maxWaitMs / 60_000)
          throw new Error(`GPU busy: waited ${mins} min for ${lastTrigger ?? 'another process'} to release the model port`)
        }
        await sleep(pollMs)
      }
    } finally {
      this.lazyPhase = 'idle'
    }
  }

  /**
   * Waits for `work` (an unload or a switch of this manager's), or until the caller's signal aborts: then it throws
   * the caller's abort error, as the rest of the lazy path does (F204), and `work` goes on.
   */
  private async waitUnlessStopped(work: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
    await new Promise<void>(resolve => {
      if (signal?.aborted) { resolve(); return }
      const done = () => { signal?.removeEventListener('abort', done); resolve() }
      signal?.addEventListener('abort', done, { once: true })
      void work.then(done)
    })
    if (signal?.aborted) {
      console.log('[llama-cpp] stopped waiting for the model port: the request was stopped')
      throw abortError(signal)
    }
  }

  /**
   * Resolves when no model switch is in flight. The provider passes this before every request, on an eager engine
   * too, where there is no lazy gate: a request that meets a switch is answered by the model the switch leaves
   * instead of failing on a port nothing listens on (F292). A Stop ends the wait with the request's abort error.
   */
  async settled(signal?: AbortSignal): Promise<void> {
    while (this.switching) await this.waitUnlessStopped(this.switching, signal)
  }

  // ---- restart on another model (model-choice design, section 5; F292) ----------------------------------

  /**
   * Restart on another model: save the conversation's slot, stop the server, start the other model's launch with
   * its own binary, cost model and slot folder, wait for health. `next` is a whole launch, as the constructor takes.
   *
   * - No server running (a lazy engine, unloaded): nothing is started; the next load is the other model. With
   *   `load: 'always'` (an eager engine, whose server is meant to be up) it is started now.
   * - Refused, with nothing stopped: a second switch while one runs; a lazy load in flight; a launch that can never
   *   fit on the card, asked of the same check a start runs, before the server that is up is touched.
   * - The other model does not start (it dies in its load, its spawn is refused, health times out): the manager goes
   *   back to the model it had and starts it again when it was running, with its slot restored; the result says
   *   which of the two is true afterwards.
   *
   * Who may switch and when (a turn, a daemon task, a mission) is not asked here: `engine/llama/modelSwitch.ts` asks.
   */
  async switchModel(next: ProcessManagerConfig, opts: { load?: 'if-running' | 'always' } = {}): Promise<ModelSwitchResult> {
    if (this.switching) return { kind: 'refused', reason: 'another model switch is still running; wait for it to end' }
    if (this.lazyPhase !== 'idle') return { kind: 'refused', reason: 'the model is being loaded for a request right now; switch when it has answered' }
    const run = this.runSwitch(next, opts.load ?? 'if-running')
    const settled = run.then(() => {}, () => {})
    this.switching = settled
    try {
      return await run
    } finally {
      if (this.switching === settled) this.switching = null
    }
  }

  private async runSwitch(next: ProcessManagerConfig, load: 'if-running' | 'always'): Promise<ModelSwitchResult> {
    // Work of this manager's own that holds or stops the server: let it end first.
    if (this.unloading) await this.unloading
    if (this.stallRecovery) await this.stallRecovery
    if (this.slotSaveInFlight) await this.slotSaveInFlight.catch(() => undefined)
    const candidate = servingFor({ ...next, port: this.port }, this.storeDir)
    const never = await this.neverFits(candidate)
    if (never) return { kind: 'refused', reason: never }

    const previous = this.serving
    const wasRunning = this.isRunning()
    if (!wasRunning && load !== 'always') {
      this.adopt(candidate)
      console.log(`[llama-cpp] model switch: no server is running; the next load is ${candidate.modelKey}`)
      return { kind: 'next-load' }
    }

    const budget = [...this.restartTimes]
    if (wasRunning) {
      const saved = await this.saveSlot()
      if (saved.ok) this.snapshotOwed = true
    }
    await this.stop()
    this.adopt(candidate)
    const owed = this.snapshotOwed
    // The crash history of the model that was left says nothing about this one.
    this.restartTimes = []
    console.log(`[llama-cpp] model switch: ${previous.modelKey} stopped, starting ${candidate.modelKey}`)
    try {
      await this.startProcess()
      return { kind: 'switched' }
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e)
      console.error(`[llama-cpp] model switch: ${candidate.modelKey} did not start: ${reason}`)
      // A server that is still up (a health timeout), and the restart a dead one's exit scheduled, both end here.
      await this.stop()
      this.snapshotOwed = owed
      this.adopt(previous)
      this.restartTimes = budget
      if (!wasRunning) return { kind: 'failed', reason, serving: 'none', restoreError: 'no server was running before the switch' }
      try {
        await this.startProcess()
        console.log(`[llama-cpp] model switch: back on ${previous.modelKey}`)
        return { kind: 'failed', reason, serving: 'previous' }
      } catch (e2) {
        const restoreError = e2 instanceof Error ? e2.message : String(e2)
        console.error(`[llama-cpp] model switch: ${previous.modelKey} did not come back either: ${restoreError}`)
        await this.stop()
        return { kind: 'failed', reason, serving: 'none', restoreError }
      }
    }
  }

  /**
   * Makes `next` what this manager serves. The slot of the model that is left stays owed to it (`savedSlots`) when
   * a save of it succeeded, and `next` is owed its own only if it was left that way before. What belonged to the old
   * model's server (its adapter, the time of its last save) is dropped.
   */
  private adopt(next: Serving): void {
    const left = this.serving.config.slotSavePath
    if (this.snapshotOwed && left) this.savedSlots.add(left)
    this.serving = next
    this.currentLoraPath = null
    this.lastSlotSave = 0
    const dir = next.config.slotSavePath
    this.snapshotOwed = dir !== undefined && this.savedSlots.delete(dir)
  }

  /**
   * The never-fits refusal of a launch, or null: the one refusal of the pre-spawn check that can be given while
   * another model's server still holds the card, because it is held against the card's total memory, not its free
   * memory (`evaluateSpawn`). Host memory is not asked: what is free of it changes when the old server stops.
   */
  private async neverFits(s: Serving): Promise<string | null> {
    let check: SpawnCheck
    if (s.config.preSpawnCheck) {
      check = await s.config.preSpawnCheck()
    } else {
      const req = this.requirementOf(s)
      if (req.vramExpectedMib === undefined) return null
      check = evaluateSpawn({ totalPhysMib: 0, availPhysMib: 0, commitLimitMib: 0, commitFreeMib: 0, source: 'unavailable' }, await readGpuMemory(), req)
    }
    return !check.ok && check.neverFits ? check.reason : null
  }

  /**
   * Ensure the server is running with correct settings.
   * Always kills stale servers on the port and starts fresh.
   */
  async ensureRunning(): Promise<void> {
    // Kill any stale llama-server on our port — on Windows, child processes
    // survive when Bun exits, leaving zombies with wrong settings.
    if (await this.isPortOccupied()) {
      let taken = false
      try {
        taken = (await this.takePortFromApp?.()) ?? false
      } catch (e) {
        console.log(`[llama-cpp] could not ask whose server holds port ${this.port} (${e instanceof Error ? e.message : String(e)}); clearing it as before`)
      }
      if (!taken) {
        console.log(`[llama-cpp] Killing stale server on port ${this.port}`)
        await this.killProcessOnPort(this.port)
      }
      // Wait for port to free
      for (let i = 0; i < 10; i++) {
        if (!(await this.isPortOccupied())) break
        await new Promise(r => setTimeout(r, 500))
      }
    }

    await this.startProcess()
  }

  /**
   * Restart the server with a LoRA adapter loaded.
   */
  async restartWithAdapter(loraPath: string): Promise<void> {
    await this.saveSlot()
    this.currentLoraPath = loraPath
    await this.stop()
    await this.startProcess()
    await this.restoreSlot()
  }

  /**
   * Restart the server without any LoRA adapter.
   */
  async restartWithoutAdapter(): Promise<void> {
    await this.saveSlot()
    this.currentLoraPath = null
    await this.stop()
    await this.startProcess()
    await this.restoreSlot()
  }

  /**
   * F235: the provider cut a stream this server had stopped answering. The
   * server held its only slot while silent (2026-11-14: 73 minutes, no
   * "release"), so it is not trusted with the next request. A lazy engine
   * stops it, and the next request loads it fresh; an eager one restarts it
   * and restores the last slot snapshot (no save first: a save waits for the
   * very slot that wedged). Both stops are deliberate, so neither spends the
   * crash-restart budget. Never throws; a second cut while one runs joins it.
   */
  recoverFromStall(lazy: boolean): Promise<void> {
    if (this.stallRecovery) return this.stallRecovery
    this.stallRecovery = (async () => {
      console.log(`[llama-cpp] a stream stalled — ${lazy ? 'stopping llama-server; the next request loads it fresh' : 'restarting llama-server'} (F235)`)
      try {
        await this.stop()
        if (!lazy) {
          await this.startProcess()
          await this.restoreSlot()
        }
      } catch (e) {
        console.error(`[llama-cpp] recovery after a stalled stream failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    })().finally(() => { this.stallRecovery = null })
    return this.stallRecovery
  }

  private async slotAction(action: 'save' | 'restore'): Promise<{ ok: boolean; detail: string }> {
    if (!this.baseConfig.slotSavePath) return { ok: false, detail: 'no slotSavePath configured' }
    try {
      const resp = await this.fetchImpl(`http://127.0.0.1:${this.port}/slots/0?action=${action}`, {
        method: 'POST', headers: { 'content-type': 'application/json', ...this.serverHeaders() },
        body: JSON.stringify({ filename: SLOT_SNAPSHOT_FILE }), signal: AbortSignal.timeout(120_000),
      })
      const body = await resp.json().catch(() => ({})) as any
      if (!resp.ok) return { ok: false, detail: `HTTP ${resp.status} ${JSON.stringify(body).slice(0, 200)}` }
      const n = body.n_saved ?? body.n_restored
      return { ok: true, detail: `${action}d ${n ?? '?'} tokens` }
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) }
    }
  }

  /** Snapshot slot 0's KV to <slotSavePath>/session.bin. */
  async saveSlot(): Promise<{ ok: boolean; detail: string }> {
    if (!this.baseConfig.slotSavePath) return { ok: false, detail: 'no slotSavePath configured' }
    if (this.slotForeign) {
      const detail = 'the slot holds a request made through the adapter route, not the conversation'
      console.log(`[llama-cpp] slot save: skipped — ${detail}`)
      return { ok: false, detail }
    }
    if (!this.isRunning() && !this.baseConfig.fetchImpl) return { ok: false, detail: 'server not running' }
    const r = await this.slotAction('save')
    if (r.ok) this.lastSlotSave = this.now()
    console.log(`[llama-cpp] slot save: ${r.ok ? 'ok' : 'skipped'} — ${r.detail}`)
    return r
  }

  /**
   * Restore slot 0 from the snapshot if one exists. Harmless when the next
   * prompt diverges from the saved prefix: the server re-prefills as before.
   */
  async restoreSlot(): Promise<{ ok: boolean; detail: string }> {
    const dir = this.baseConfig.slotSavePath
    if (!dir || !existsSync(join(dir, SLOT_SNAPSHOT_FILE))) return { ok: false, detail: 'no snapshot on disk' }
    const r = await this.slotAction('restore')
    console.log(`[llama-cpp] slot restore: ${r.ok ? 'ok' : 'skipped'} — ${r.detail}`)
    return r
  }

  /**
   * The idle unload (`IdleUnloader`, wired in bootstrapProvider): save slot 0, then stop the server. A save that
   * succeeded is owed to the next start, which restores it (F278); a failed save owes nothing, so an older snapshot
   * on disk is not put back under the next load. Never throws for the save; `stop` as ever. While it runs, the lazy
   * path waits for it (`unloading`, F286).
   */
  async unloadKeepingSlot(): Promise<void> {
    const run = (async () => {
      const saved = await this.saveSlot()
      if (saved.ok) this.snapshotOwed = true
      await this.stop()
    })()
    const settled = run.then(() => {}, () => {})
    this.unloading = settled
    try {
      await run
    } finally {
      if (this.unloading === settled) this.unloading = null
    }
  }

  /**
   * Called by the provider after every completed stream. Saves when the last
   * save is older than SLOT_SNAPSHOT_INTERVAL_MS, so a crash at most loses one
   * interval of prefill instead of the whole conversation. Fire-and-forget and
   * serialized: a save in flight is never doubled.
   */
  noteTurnComplete(): void {
    // A turn of CynCo's own ended: the slot holds the conversation again, whatever an adapted request left in it.
    this.slotForeign = false
    if (!this.baseConfig.slotSavePath || this.slotSaveInFlight) return
    if (this.now() - this.lastSlotSave < SLOT_SNAPSHOT_INTERVAL_MS) return
    this.slotSaveInFlight = this.saveSlot().finally(() => { this.slotSaveInFlight = null })
  }

  /**
   * Stop the server process.
   */
  async stop(): Promise<void> {
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = null }
    this.retireAdapters('the model server was stopped')
    if (!this.child) return

    const child = this.child
    this.child = null

    try {
      child.kill()
    } catch {
      // Force kill on Windows if normal kill fails, only while the child's exit is unhandled: after that its number is free (F255)
      if (process.platform === 'win32' && child.exitCode === null && child.signalCode === null) {
        try {
          const { execSync } = require('child_process')
          execSync(`taskkill /F /PID ${child.pid}`, { timeout: 5000 })
        } catch {}
      }
    }

    // Wait briefly for process to exit
    await new Promise<void>(resolve => {
      const timeout = setTimeout(resolve, 3000)
      child.on('exit', () => { clearTimeout(timeout); resolve() })
    })
  }

  /**
   * Measure what the box can give and refuse, with the reason, when it cannot
   * give what this launch needs. Runs before EVERY spawn — first boot, adapter
   * swaps and crash restarts alike — so a machine out of commit charge is told
   * so once, instead of six times as exit code 9 (F140).
   */
  private async preSpawnCheck(): Promise<SpawnCheck> {
    if (this.baseConfig.preSpawnCheck) return this.baseConfig.preSpawnCheck()
    const req = this.requirementOf(this.serving)
    return checkSpawn(req, {
      readHost: readHostMemory,
      readGpu: readGpuMemory,
      topConsumers: () => topCommitConsumers(),
      recheckDelayMs: GPU_RECHECK_DELAY_MS,
      ...(this.relieveGpu ? { relieve: this.relieveGpu } : {}),
    })
  }

  /** What a launch needs free: of the model this manager serves (every start), or of one it may switch to. */
  private requirementOf(s: Serving): SpawnRequirement {
    let fileBytes = 0
    try { fileBytes = statSync(s.config.modelPath).size } catch (e) {
      console.log(`[llama-cpp] model size unknown (${e instanceof Error ? e.message : String(e)}); no VRAM floor for this check`)
    }
    const ctxSize = s.config.ctxSize ?? DEFAULT_CTX_SIZE
    return spawnRequirementFor({ ctxSize, modelFileBytes: fileBytes, cost: s.checkpointCost, onCardMib: this.measuredOnCardMib(s), hostBytes: s.config.hostBytes, placement: s.config.placement })
  }

  private ctxSize(): number {
    return this.baseConfig.ctxSize ?? DEFAULT_CTX_SIZE
  }

  /**
   * What this model, at this context size, was last measured to take on the graphics card (F268), or
   * undefined when nothing was measured. The pre-spawn check asks for relief on it and names it; it
   * refuses nothing on it. Asked of the model being served, or of one a switch would start.
   */
  measuredOnCardMib(s: Serving = this.serving): number | undefined {
    return readMeasured(this.storeDir, s.modelKey).card?.[String(s.config.ctxSize ?? DEFAULT_CTX_SIZE)]?.[0]?.onCardMib
  }

  /** A server was just spawned: its use of the card is measured afresh, and one that is still slow is said again. */
  private noteServerStarted(): void {
    this.cardMeasured = false
    this.speedWatch.newServer()
  }

  /**
   * Every chunk llama-server writes passes through here. The timing line of a finished task (F268):
   * its speed goes to `onEvalTokPerSec` as before and to the speed watch; the first finished task of a
   * load has the card read, so what the model takes on it is on record; a task far below the model's
   * usual speed is said in the chat once, with what the card holds, and the speed coming back once.
   * The returned promise is for tests; nothing here throws, and the caller does not wait.
   */
  /**
   * One chunk of llama-server's stderr, which can carry several lines (two checkpoints, a timing line): each
   * is read on its own, since every parser reads one line and a chunk's second checkpoint was lost (G3, 2026-12-05).
   */
  observeServerChunk(chunk: string): Promise<void> {
    const seen: Promise<void>[] = []
    for (const raw of chunk.split(/\r?\n/)) {
      const line = raw.trim()
      if (line) seen.push(this.observeServerLine(line))
    }
    return Promise.all(seen).then(() => undefined)
  }

  observeServerLine(line: string): Promise<void> {
    // Hold the derived checkpoint cost to what the server actually reports.
    this.calibrator.observe(line)
    const task = parseEvalLine(line)
    if (!task) return Promise.resolve()
    // An eager engine loads before main.ts wires the chat's channel: a finished task is the first moment one is there.
    this.sayLoadNoticeOnce()
    this.onEvalTokPerSec?.(task.tokPerSec)
    const verdict = this.speedWatch.observe(task)
    if (verdict === 'recovered') this.say(recoveredNotice(task.tokPerSec))
    const firstOfLoad = !this.cardMeasured
    this.cardMeasured = true
    if (verdict !== 'slow' && !firstOfLoad) return Promise.resolve()
    return this.lookAtCard(verdict === 'slow' ? task : null).catch(e => {
      console.log(`[llama-cpp] the look at the graphics card failed: ${e instanceof Error ? e.message : String(e)}`)
    })
  }

  private say(message: string): void {
    console.log(`[llama-cpp] chat told: ${message}`)
    try { this.onWaiting?.(message) } catch (e) {
      console.log(`[llama-cpp] notice not delivered: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** The `loadNotice`, said once per manager and only once a chat's channel is wired: never twice, also across reloads. */
  private sayLoadNoticeOnce(): void {
    if (!this.serving.noticeOwed || !this.onWaiting) return
    const message = this.serving.noticeOwed
    this.serving.noticeOwed = null
    this.say(message)
  }

  /** One reading of the card held against the model's records; a reader that fails is a card that could not be read. */
  private async readFit(): Promise<{ reading: CardReading; shortMib: number; seenBefore: boolean; mine: GpuHolder | null }> {
    let reading: CardReading
    try {
      reading = await this.readCard()
    } catch (e) {
      console.log(`[llama-cpp] the graphics card could not be read: ${e instanceof Error ? e.message : String(e)}`)
      reading = { gpu: { totalMib: 0, usedMib: 0, freeMib: 0, source: 'unavailable' }, holders: null }
    }
    const pid = this.child?.pid ?? null
    const mine = reading.holders && pid !== null ? onCard(reading.holders, pid).own : null
    if (!mine) return { reading, shortMib: 0, seenBefore: false, mine: null }
    const ctx = this.ctxSize()
    const known = readMeasured(this.storeDir, this.modelKey).card?.[String(ctx)] ?? []
    const fit = cardFit(known, { totalMib: mine.dedicatedMib + mine.sharedMib, onCardMib: mine.dedicatedMib })
    if (JSON.stringify(fit.records) !== JSON.stringify(known)) writeMeasured(this.storeDir, this.modelKey, { card: { ctx, records: fit.records } })
    return { reading, shortMib: fit.shortMib, seenBefore: fit.seenBefore, mine }
  }

  /**
   * Reads the card and keeps what the model takes on it. With `slow` (a task far below the usual
   * speed) the finding is said in the chat; a measured shortfall is first put to whoever can be asked
   * to let go (`relieveGpu`), and the card is read again when something did. Without it only the log
   * is told: a model at speed is not news, whatever the card holds.
   */
  private async lookAtCard(slow: TaskSpeed | null): Promise<void> {
    let look = await this.readFit()
    if (slow && look.shortMib > 0 && this.relieveGpu) {
      let relieved = 0
      try { relieved = await this.relieveGpu() } catch (e) {
        console.log(`[llama-cpp] asking for GPU memory back failed: ${e instanceof Error ? e.message : String(e)}`)
      }
      if (relieved > 0) {
        await this.wait(GPU_RECHECK_DELAY_MS)
        look = await this.readFit()
      }
    }
    const view = look.reading.holders ? onCard(look.reading.holders, this.child?.pid ?? null) : null
    const report = cardReport({ gpu: look.reading.gpu, view, shortMib: look.shortMib, seenBefore: look.seenBefore })
    if (slow) {
      this.say(slowNotice({ tokPerSec: slow.tokPerSec, usual: this.speedWatch.usual() ?? slow.tokPerSec }, report))
    } else if (look.mine) {
      // Shared memory is not by itself a part of the model kept off the card (a healthy Qwen3.8 load holds about
      // 1.3 GB there): what is short is said by `cardFit` against the record of the same total.
      console.log(`[llama-cpp] on the card after this load: the model server holds ${look.mine.dedicatedMib} MiB on the card and ${look.mine.sharedMib} MiB in shared (system) memory. ${report}`)
    }
  }

  private async startProcess(): Promise<void> {
    const check = await this.preSpawnCheck()
    if (!check.ok) {
      this.lastRefusal = check.reason
      console.error(`[llama-cpp] REFUSING to start llama-server: ${check.reason}`)
      this.onFault?.(check.reason)
      throw new ServerStartError(this.port, `refused: ${check.reason}`, check.neverFits === true)
    }
    this.lastRefusal = null
    if (check.tight) console.log(`[llama-cpp] ${check.tight} (F268)`)
    // A new server: whatever was checked of the last one is not this one's, and its slot is the conversation's again.
    this.retireAdapters('the model server is started again')
    this.adapterProblem = null
    this.slotForeign = false
    this.residentAdapters = null

    const { args } = this.launch()
    // F328: the server takes requests with this key only. It is handed over in the server's environment, below, never as
    // an argument: every process listing shows a command line, and listings are printed and kept.
    this.serverKey = mintServerKey()
    const apps = this.appsKey?.() ?? null

    console.log(`[llama-cpp] Starting: ${this.binaryPath} ${args.join(' ')} (with a key minted for this start${apps ? " and the apps' key" : ''} in its LLAMA_API_KEY, not shown)`)
    console.log(
      `[llama-cpp] checkpoint cost: ${this.checkpointCost.baseMib.toFixed(1)} MiB + ${this.checkpointCost.kibPerToken.toFixed(2)} KiB/token ` +
      `(${this.checkpointCost.source}: ${this.checkpointCost.detail})`,
    )

    // Add llama-server's directory to PATH so CUDA DLLs (cublas, cudart) are found
    const path = require('path')
    const binDir = path.dirname(this.binaryPath)
    const env = envWithBinDir(process.env, binDir)
    dropInheritedKeys(env)
    env.LLAMA_API_KEY = apps ? `${this.serverKey},${apps}` : this.serverKey // llama-server splits it on the comma

    this.spawnFailure = null
    // What this start's own server writes, for the error of a start whose server dies in its load (F280).
    const said: ServerSaid = { firstError: null, lastLine: null }
    this.child = spawn(this.binaryPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env,
    })
    // Without a listener a spawn error is an uncaught exception; with one it is
    // a ServerStartError from waitForHealth, carrying the real cause.
    this.child.on('error', (err: Error) => {
      this.spawnFailure = err
      console.error(`[llama-cpp] spawn failed: ${err.message}`)
    })
    this.noteServerStarted()

    // Log stderr for diagnostics; the timing and checkpoint lines are read in observeServerLine, one line at a time.
    // Only while this server's model is the one being served: a line still in the pipe of a server that a switch
    // stopped would otherwise be read as the next model's speed or checkpoint cost (F292).
    const servedAtSpawn = this.serving
    this.child.stderr?.on('data', (data: Buffer) => {
      const line = data.toString().trim()
      if (line) console.log(`[llama-server] ${line}`)
      noteServerSaid(said, line)
      if (this.serving === servedAtSpawn) void this.observeServerChunk(line)
    })

    // Handle unexpected exit. `spawned` pins the identity of *this* process:
    // stop() clears (or replaces) this.child before killing, so a handle that
    // no longer points at us means the exit was ours to cause.
    const spawned = this.child
    this.child.on('exit', (code) => {
      const deliberate = this.child !== spawned
      if (!deliberate) this.child = null
      if (this.verifiedAdapters?.child === spawned) this.retireAdapters(`the model server exited with code ${code}`)

      const now = Date.now()
      const recentRestarts = recentRestartCount(this.restartTimes, now, RESTART_WINDOW_MS)
      console.log(
        `[llama-cpp] llama-server exited with code ${code}${deliberate ? ' (stopped on purpose)' : ''}`,
      )

      if (!shouldRestartAfterExit({ deliberate, recentRestarts, maxRestarts: MAX_RESTARTS_IN_WINDOW })) {
        if (!deliberate) {
          const reason = `llama-server cannot stay up: ${recentRestarts} restarts in the last ${RESTART_WINDOW_MS / 1000}s ` +
            `exhaust the budget of ${MAX_RESTARTS_IN_WINDOW} — a fault, not a stall`
          console.error(`[llama-cpp] NOT restarting — ${reason}`)
          this.onFault?.(reason)
        }
        return
      }

      this.restartTimes.push(now)
      this.snapshotOwed = true
      const delay = restartDelayMs(recentRestarts)
      console.log(
        `[llama-cpp] restarting llama-server in ${delay / 1000}s (${recentRestarts + 1}/${MAX_RESTARTS_IN_WINDOW} in window)`,
      )
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null
        this.startProcess().catch(err => {
          console.error(`[llama-cpp] restart failed: ${err instanceof Error ? err.message : String(err)}`)
          // A refusal is not a crash: hand the budget entry back and look again
          // after the longest backoff, until the window itself has expired.
          if (this.lastRefusal) {
            this.restartTimes.pop()
            this.restartTimer = setTimeout(() => {
              this.restartTimer = null
              this.startProcess().catch(e2 => console.error(`[llama-cpp] restart failed again: ${e2 instanceof Error ? e2.message : String(e2)}`))
            }, REFUSAL_RECHECK_MS)
          }
        })
      }, delay)
    })

    // Wait for health check
    await this.waitForHealth(spawned, said)

    // Template validation (P1.8) — warn loudly, never block startup.
    const templateCheck = await validateChatTemplate(`http://127.0.0.1:${this.port}`, fetch, this.serverHeaders())
    this.templateWarning = templateCheck.ok ? null : (templateCheck.reason ?? 'unknown')
    if (!templateCheck.ok) {
      console.log(`[llama-cpp] WARNING: chat template validation failed: ${templateCheck.reason}`)
    } else {
      console.log(`[llama-cpp] Chat template supports native tool calls`)
    }
    this.preservesReasoning = templateCheck.preservesReasoning === true
    console.log(this.preservesReasoning
      ? '[llama-cpp] the chat template preserves reasoning: the reasoning of the last two owner turns is sent back with the messages (F323)'
      : '[llama-cpp] the chat template does not say it preserves reasoning: no earlier reasoning is sent back')

    // F328: said and not refused. The model serves, and a chat that is locked out costs more than the hole it had until then.
    const open = await answersWithoutKey(`http://127.0.0.1:${this.port}`)
    if (open) {
      console.error(`[llama-cpp] WARNING: ${open}`)
      this.onFault?.(open)
    }

    // A start that owes a snapshot (a crash restart, or the reload after an idle unload
    // whose save succeeded) gets it back, so the conversation resumes from its saved
    // prefix instead of token 0 (F278). Cleared before the restore is tried: a crash
    // during it schedules a restart that owes one again.
    if (this.snapshotOwed) {
      this.snapshotOwed = false
      await this.restoreSlot()
    }
    // Last: per-request adapters are offered only once this very server has said what it holds.
    await this.verifyAdapters(spawned)
  }

  private async waitForHealth(
    spawned: ChildProcess,
    said: ServerSaid,
    timeoutMs = Number(process.env.LOCALCODE_LLAMA_HEALTH_TIMEOUT_MS) || 300000,
  ): Promise<void> {
    const start = Date.now()
    const url = `http://127.0.0.1:${this.port}/health`

    while (Date.now() - start < timeoutMs) {
      try {
        const resp = await this.fetchImpl(url, { signal: AbortSignal.timeout(2000) })
        if (resp.ok) {
          console.log(`[llama-cpp] Server healthy on port ${this.port}`)
          return
        }
      } catch {
        // Not ready yet
      }

      // Check if process died, or never started
      if (this.spawnFailure) {
        throw new ServerStartError(this.port, `spawn failed: ${this.spawnFailure.message}`)
      }
      // The process this start spawned, not this.child: the exit handler clears this.child (and a restart replaces
      // it), so a start whose server died in its load waited out the whole timeout and named that instead (F280).
      if (spawned.exitCode !== null || spawned.signalCode !== null) {
        throw new ServerStartError(this.port, exitedBeforeHealthy(spawned.exitCode, spawned.signalCode, said))
      }

      await new Promise(r => setTimeout(r, 500))
    }

    throw new ServerStartError(this.port, `Health check timed out after ${timeoutMs}ms`)
  }

  /** Does the thing on our port answer /health within 2 s? Used by the lazy path to tell a live foreign server from a stale socket. */
  async portAnswersHealth(): Promise<boolean> {
    try {
      const resp = await this.fetchImpl(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(2000) })
      return resp.ok
    } catch {
      return false
    }
  }

  /**
   * What the server has been doing, as it says itself (`GET /slots`): whether a slot is
   * generating now, and a token that changes whenever a slot runs a new task (each slot's
   * `id_task`, the last task it ran). The idle unloader compares two readings to learn whether
   * anyone was answered in between: an app on this port is answered by this server and is no
   * activity of CynCo's (`IdleUnloader`, `serverUse`).
   *
   * Null when the server does not answer, refuses, or answers a slot list without task ids
   * (another build): unread, which is not the same as idle.
   */
  async slotUse(): Promise<{ processing: boolean; tasks: string } | null> {
    try {
      const resp = await this.fetchImpl(`http://127.0.0.1:${this.port}/slots`, { headers: this.serverHeaders(), signal: AbortSignal.timeout(2000) })
      if (!resp.ok) return null
      const slots = await resp.json() as Array<{ id?: unknown; id_task?: unknown; is_processing?: unknown }>
      if (!Array.isArray(slots) || slots.length === 0) return null
      if (!slots.every(s => typeof s?.id === 'number' && typeof s?.id_task === 'number')) return null
      return {
        processing: slots.some(s => s.is_processing === true),
        tasks: slots.map(s => `${s.id}:${s.id_task}`).join(','),
      }
    } catch {
      return null
    }
  }

  /** Public so the lazy path's deps (bootstrapProvider) can pass it through; behaviour unchanged. */
  async isPortOccupied(): Promise<boolean> {
    try {
      const resp = await fetch(`http://127.0.0.1:${this.port}/health`, {
        signal: AbortSignal.timeout(2000),
      })
      return resp.ok
    } catch {
      return false
    }
  }

  /** Test seam: how `killProcessOnPort` reads the port and ends a pid. Production leaves it unset. */
  portKill?: PortKillDeps

  /**
   * Kill whatever listens on the port. Resolves to why a kill was refused when it said so (F223), or why a listed pid
   * was left (F255), else nothing: the caller looks at the port.
   *
   * F255: netstat names as a socket's owner the pid of the process that made it, also after that process has ended
   * and a process it started inherited the socket; the number may be another process's by then. So the port is read
   * first for when each socket and its named process were created (`readListenerAges`), and a pid created after its
   * socket is not killed. A reading that fails is `unknown` and the pid is killed as before: a model start must not
   * become harder to recover because a listing could not be read. The reading comes before netstat, so the kill
   * follows netstat by milliseconds, as it always did.
   */
  private async killProcessOnPort(port: number): Promise<string | void> {
    const deps = this.portKill ?? {}
    const log = deps.log ?? ((line: string) => console.log(line))
    if ((deps.platform ?? process.platform) !== 'win32') {
      try {
        const { execSync } = require('child_process')
        execSync(`fuser -k ${port}/tcp`, { timeout: 5000 })
      } catch {}
      return
    }
    let refusedBecause: string | undefined

    // Windows: find PID listening on port, then kill it
    try {
      const { execSync } = require('child_process')
      let ages: ListenerAge[] | null
      try {
        ages = await (deps.listenerAges ?? ((p: number) => readListenerAges(p)))(port)
      } catch (e) {
        log(`[llama-cpp] could not read when the socket on port ${port} and its process were created: ${e instanceof Error ? e.message : String(e)}`)
        ages = null
      }
      const result: string = deps.netstat ? deps.netstat() : execSync('netstat -ano', { timeout: 5000, encoding: 'utf-8' })
      const taskkill = deps.taskkill ?? ((pid: number) => { execSync(`taskkill /F /PID ${pid}`, { timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] }) })
      for (const pid of listeningPidsOnPort(result, port)) {
        if (listenerVerdictFor(pid, ages) === 'younger') {
          log(`[llama-cpp] not killing PID ${pid} on port ${port}: the socket on the port outlived the process that made it, and the number is another process's now (created after the socket)`)
          refusedBecause = refusedBecause ?? `the socket on port ${port} outlived the process that made it, and its pid ${pid} now belongs to another process, which CynCo did not kill`
          continue
        }
        try {
          taskkill(pid)
          log(`[llama-cpp] Killed stale process PID ${pid} on port ${port}`)
        } catch (e) {
          const said = String((e as { stderr?: unknown }).stderr ?? (e instanceof Error ? e.message : e)).trim()
          log(`[llama-cpp] taskkill ${pid} on port ${port}: ${said.split(/\r?\n/).filter(Boolean).pop() ?? 'failed'}`)
          if (/access is denied/i.test(said)) refusedBecause = 'Windows refused (Access is denied): it was started as administrator and CynCo was not'
        }
      }
    } catch {}
    return refusedBecause
  }

  // ---- per-request adapters (adapterRegistry.ts, adapterChat.ts; docs/decisions/2026-12-20-per-request-lora.md) ----

  /** What the adapter route may offer now. Never a path, and never anything a request could change. */
  adapterView(): AdapterView {
    const plan = this.baseConfig.adapterPlan
    const empty = { generation: null, baseId: null, adapters: [] as Array<{ key: string; scale: number }> }
    if (!plan || plan.state === 'off' || plan.state === 'none') return { state: 'disabled', ...empty, rejected: [], why: plan?.state === 'none' ? plan.why : null }
    if (plan.state === 'invalid') return { state: 'unavailable', ...empty, rejected: [], why: `the registry is not used: ${plan.why}` }
    const rejected = plan.registry.rejected.map(r => r.key)
    if (this.modelState() !== 'warm') return { state: 'cold', ...empty, rejected, why: null }
    const v = this.verifiedAdapters
    if (!v || v.child !== this.child) return { state: 'unavailable', ...empty, rejected, why: this.adapterProblem ?? 'the adapters of this server have not been checked yet' }
    return { state: 'ready', generation: v.generation, baseId: v.baseId, adapters: [...v.byKey].map(([key, a]) => ({ key, scale: a.scale })), rejected, why: null }
  }

  /**
   * The owner's view (`GET /api/models`, `scripts/cynco-adapters.mjs status`): the route's state, why it is not ready,
   * the keys refused and why, and whether the registry on disk is the one this launch read. A change to it is pending
   * until the next engine start or model switch, which plan the launch again; a reload after an idle unload does not.
   */
  adapterStatus(): AdapterStatus {
    const plan = this.baseConfig.adapterPlan
    const view = this.adapterView()
    const launched = plan?.state === 'planned' ? plan.registry.fingerprint : null
    const onDisk = plan && plan.state !== 'off' ? registryFingerprintNow(join(dirname(this.baseConfig.modelPath), ADAPTERS_FILE)) : null
    return {
      ...view,
      switchOn: plan !== undefined && plan.state !== 'off',
      registry: plan?.state ?? 'off',
      refused: plan?.state === 'planned' ? plan.registry.rejected.map(r => ({ key: r.key, why: r.why })) : [],
      fingerprint: { launched, onDisk, pendingReload: plan !== undefined && plan.state !== 'off' && onDisk !== launched },
    }
  }

  /** The checked adapters of `generation`, while that generation's server is the one up and no switch is under way; else null. */
  adapterLease(generation: string): AdapterLease | null {
    const v = this.verifiedAdapters
    if (!v || v.generation !== generation || v.child !== this.child || !this.isRunning() || this.switching) return null
    return { generation: v.generation, baseId: v.baseId, ids: v.ids, byKey: v.byKey, retired: v.retire.signal }
  }

  /**
   * Asked before each adapted request: does the server still hold exactly what was checked, every global scale at
   * zero? A list that changed (an app with the apps' key can post to /lora-adapters) retires the generation and is
   * never changed back from here. A server that cannot be read says no for this request only.
   */
  async adapterDefaultsHold(lease: AdapterLease): Promise<boolean> {
    const native = await this.readNativeAdapters()
    const v = this.verifiedAdapters
    if (!v || v.generation !== lease.generation) return false
    if (typeof native === 'string') { console.log(`[adapters] ${native}; this request is refused`); return false }
    const same = native.length === v.ids.length && native.every(n => n.scale === 0 && v.pathById.get(n.id) === nativePath(n.path))
    if (!same) {
      const why = 'the server\'s adapter list or a global scale changed after the check (something posted to /lora-adapters)'
      this.adapterProblem = `${why}; adapted requests are refused until the model server is started again`
      console.error(`[adapters] ${this.adapterProblem}`)
      this.retireAdapters(why)
    }
    return same
  }

  /**
   * What CynCo's own requests to this server carry as `lora` while adapters are loaded on it: every id the server said
   * it holds, at zero, so an ordinary request is never adapted, whatever the server's global scales are (an app with
   * the apps' key can change them; and whether `--lora-init-without-apply` leaves them at zero is the server's to say).
   * Undefined when no adapter of the registry is loaded (the switch off, an unused registry, a global adapter of
   * `restartWithAdapter`, whose whole point is to apply), and when the ids could not be read: then nothing is named.
   */
  neutralLora(): Array<{ id: number; scale: number }> | undefined {
    const r = this.residentAdapters
    if (!r || r.child !== this.child || !this.isRunning()) return undefined
    return r.ids.map(id => ({ id, scale: 0 }))
  }

  /**
   * One checked adapter applied at its registered scale and every other loaded one at zero, for a request of CynCo's
   * own routed to a resident specialist (engine/learning/route.ts); undefined unless the current generation of this
   * server was checked to hold that key, and, when `sha256` is given (the file the owner approved), unless the file
   * it was checked to hold under that key is that one. The slot such a request leaves is not saved as the conversation.
   */
  loraFor(key: string, sha256?: string): Array<{ id: number; scale: number }> | undefined {
    const v = this.verifiedAdapters
    if (!v || v.child !== this.child || !this.isRunning() || this.switching) return undefined
    const chosen = v.byKey.get(key)
    if (!chosen) return undefined
    if (sha256 !== undefined) {
      const c = this.lastAdapterCheck
      if (!c || c.generation !== v.generation || c.adapters.find(a => a.key === key)?.sha256 !== sha256) return undefined
    }
    this.slotForeign = true
    return v.ids.map(id => ({ id, scale: id === chosen.id ? chosen.scale : 0 }))
  }

  /** One adapted request to this manager's own server, with its key. The slot it leaves is not saved as the conversation. */
  adapterPost(body: unknown, signal: AbortSignal): Promise<Response> {
    this.slotForeign = true
    return this.fetchImpl(`http://127.0.0.1:${this.port}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...this.serverHeaders() }, body: JSON.stringify(body), signal,
    })
  }

  /** The first registered file that is not now what the registry was read with, said by key and relative name; else null. */
  private async changedAdapterFile(entries: AdapterEntry[]): Promise<string | null> {
    for (const e of entries) {
      try {
        if (statSync(e.path).size !== e.bytes || (await sha256Of(e.path)) !== e.sha256) return `${e.key}'s file (${e.file}) changed since the registry was read; start the engine again to read it anew`
      } catch (err) {
        return `${e.key}'s file (${e.file}) cannot be read now (${(err as NodeJS.ErrnoException).code ?? 'error'})`
      }
    }
    return null
  }

  private retireAdapters(why: string): void {
    const v = this.verifiedAdapters
    if (!v) return
    this.verifiedAdapters = null
    v.retire.abort(new Error(why))
    console.log(`[adapters] generation ${v.generation} retired: ${why}`)
  }

  private async readNativeAdapters(): Promise<NativeAdapter[] | string> {
    try {
      const resp = await this.fetchImpl(`http://127.0.0.1:${this.port}/lora-adapters`, { headers: this.serverHeaders(), signal: AbortSignal.timeout(5000) })
      if (!resp.ok) return `the server answered ${resp.status} to GET /lora-adapters`
      const list = await resp.json() as unknown
      const readable = Array.isArray(list) && list.every((a: any) => a && Number.isInteger(a.id) && a.id >= 0 && typeof a.path === 'string' && typeof a.scale === 'number')
      if (!readable) return 'the server\'s adapter list is not one this engine reads'
      return (list as NativeAdapter[]).map(a => ({ id: a.id, path: a.path, scale: a.scale }))
    } catch (e) {
      return `GET /lora-adapters failed (${e instanceof Error ? e.message : String(e)})`
    }
  }

  /** After a start: hold what the server says it loaded against the registry, and give a generation only to a full match. */
  private async verifyAdapters(spawned: ChildProcess): Promise<void> {
    const plan = this.baseConfig.adapterPlan
    if (!plan || plan.state !== 'planned') return
    if (this.currentLoraPath) {
      this.adapterProblem = 'a global adapter was loaded for this launch (restartWithAdapter); per-request adapters wait until it is unloaded'
      return
    }
    const entries = plan.registry.entries
    if (entries.length === 0) { this.adapterProblem = 'no adapter of the registry passed its checks'; return }
    const native = await this.readNativeAdapters()
    if (this.child !== spawned) return
    if (typeof native === 'string') console.error(`[adapters] ${native}: CynCo's own requests cannot name the adapters at zero on this server`)
    else this.residentAdapters = { child: spawned, ids: [...new Set(native.map(n => n.id))].sort((a, b) => a - b) }
    // The files are those the registry named when the launch was planned: a reload or a crash restart reuses that plan,
    // so each is read again here, after the server loaded it.
    const changed = typeof native === 'string' ? null : await this.changedAdapterFile(entries)
    if (this.child !== spawned) return
    const match = typeof native === 'string' ? native : changed ?? matchNativeAdapters(entries, native)
    if (typeof match === 'string') {
      this.adapterProblem = match
      console.error(`[adapters] not taking adapted requests on this server: ${match}`)
      return
    }
    const generation = this.baseConfig.newGeneration?.() ?? `g-${randomBytes(6).toString('hex')}`
    this.verifiedAdapters = { generation, baseId: plan.registry.baseId, child: spawned, ...match, retire: new AbortController() }
    console.log(`[adapters] generation ${generation} checked on ${plan.registry.baseId}: ${[...match.byKey].map(([k, a]) => `${k} (id ${a.id}, scale ${a.scale})`).join(', ')}`)
    this.lastAdapterCheck = { generation, baseId: plan.registry.baseId, adapters: entries.filter(e => match.byKey.has(e.key)).map(e => ({ key: e.key, sha256: e.sha256 })) }
    this.replayAdaptersVerified()
  }

  private lastAdapterCheck: { generation: string; baseId: string; adapters: Array<{ key: string; sha256: string }> } | null = null

  /**
   * Hands the hook the check of the generation that serves now, if there is one: called after each check, and by
   * `engine/main.ts` once it has set the hook, since an eager engine checks its adapters before that.
   */
  replayAdaptersVerified(): void {
    const v = this.verifiedAdapters, c = this.lastAdapterCheck
    if (!v || !c || v.generation !== c.generation || v.child !== this.child) return
    try { this.onAdaptersVerified?.(c) } catch (e) { console.error(`[adapters] the hook after the check failed: ${e instanceof Error ? e.message : e}`) }
  }

  // ---- read by scripts/cynco-qualify.mjs; none of them starts or changes anything ----

  /** The running server's pid; null when no server of this manager runs. */
  serverPid(): number | null {
    return this.isRunning() ? this.child?.pid ?? null : null
  }

  /** The binary and the arguments `startProcess` runs (it takes its arguments from here). The server's key is not among them (F328). */
  launch(): { binary: string; args: string[] } {
    return {
      binary: this.binaryPath,
      args: buildServerArgs({ ...this.baseConfig, loraPath: this.currentLoraPath ?? undefined, loraAdapters: plannedAdapterPaths(this.baseConfig.adapterPlan) }),
    }
  }

  /**
   * The binary and the arguments a switch to `next` would run, with the cost model this manager would derive for
   * it: held against `launch()` to tell a switch that would restart the very same server (F292). Starts nothing.
   */
  launchOf(next: ProcessManagerConfig): { binary: string; args: string[] } {
    const s = servingFor({ ...next, port: this.port }, this.storeDir)
    return { binary: s.binaryPath, args: buildServerArgs({ ...s.config, loraAdapters: plannedAdapterPaths(s.config.adapterPlan) }) }
  }

  /** The checkpoint cost this process measured from the server's own lines; null until two of them were 2,000 tokens or more apart. */
  checkpointFit(): { baseMib: number; kibPerToken: number } | null {
    return this.calibrator.fit ? { ...this.calibrator.fit } : null
  }
}

/** One entry of llama-server's `GET /lora-adapters`, the fields this engine reads. */
type NativeAdapter = { id: number; path: string; scale: number }

/** A path as the server reports it and as the registry names it, compared the same way (case-folded on Windows). */
function nativePath(p: string): string {
  const r = resolvePath(p).replace(/[\\/]+/g, sep)
  return process.platform === 'win32' ? r.toLowerCase() : r
}

/**
 * The registry's entries held against what the server says it loaded: one native adapter for each entry, by its path
 * (never by its place in the list), each id once, every global scale zero. The ids and their paths, or the first reason
 * they do not match.
 */
export function matchNativeAdapters(entries: AdapterEntry[], native: NativeAdapter[]): Pick<VerifiedAdapters, 'byKey' | 'ids' | 'pathById'> | string {
  if (native.length !== entries.length) return `${entries.length} adapters were asked for and the server has ${native.length}`
  const pathById = new Map<number, string>()
  for (const n of native) {
    if (pathById.has(n.id)) return `the server gave the id ${n.id} twice`
    pathById.set(n.id, nativePath(n.path))
  }
  const idByPath = new Map([...pathById].map(([id, p]) => [p, id]))
  if (idByPath.size !== native.length) return 'the server lists one file twice'
  const byKey = new Map<string, { id: number; scale: number }>()
  for (const e of entries) {
    const id = idByPath.get(nativePath(e.path))
    if (id === undefined) return `the server has no adapter at ${e.key}'s file (${e.file})`
    const scale = native.find(n => n.id === id)!.scale
    if (scale !== 0) return `${e.key}'s global scale is ${scale}, not zero: every ordinary request would be adapted`
    byKey.set(e.key, { id, scale: e.scale })
  }
  return { byKey, ids: [...pathById.keys()].sort((a, b) => a - b), pathById }
}

/** The adapters a server was checked to hold. `child` is that server's process: nothing of it is offered for another. */
type VerifiedAdapters = {
  generation: string
  baseId: string
  child: ChildProcess
  /** Key to native id and the registry's scale, in the registry's order. */
  byKey: Map<string, { id: number; scale: number }>
  /** Every resident id, ascending: each request names all of them. */
  ids: number[]
  pathById: Map<number, string>
  /** Aborted when the generation ends: a request in flight under it is cancelled and its answer discarded. */
  retire: AbortController
}

/** What `adapterView` answers (`adapterChat.ts` turns it into the discovery body). */
export type AdapterView = {
  state: 'ready' | 'disabled' | 'cold' | 'unavailable'
  generation: string | null
  baseId: string | null
  adapters: Array<{ key: string; scale: number }>
  /** Keys the registry names that failed their checks: a request for one is refused as incompatible. */
  rejected: string[]
  /** For the owner and the log: why the state is not ready. Never a full path. */
  why: string | null
}

/** What the owner is shown of the adapters: the view, the registry's state, the refused keys with why, and a pending change. */
export type AdapterStatus = AdapterView & {
  switchOn: boolean
  registry: AdapterPlan['state']
  refused: Array<{ key: string; why: string }>
  fingerprint: { launched: string | null; onDisk: string | null; pendingReload: boolean }
}

/** One generation's checked adapters, as one request may use them. */
export type AdapterLease = {
  generation: string
  baseId: string
  ids: number[]
  byKey: ReadonlyMap<string, { id: number; scale: number }>
  /** Aborted when the generation ends. */
  retired: AbortSignal
}

/** What `killProcessOnPort` reads and runs; each default is the real one. */
export type PortKillDeps = {
  platform?: string
  /** The text of `netstat -ano`. */
  netstat?: () => string
  /** The port's listening sockets with when each socket and its named process were created (`portOwner.ts`). */
  listenerAges?: (port: number) => Promise<ListenerAge[] | null>
  /** `taskkill /F /PID <pid>`; throws as execSync does, with what it wrote on `stderr`. */
  taskkill?: (pid: number) => void
  log?: (line: string) => void
}

/**
 * The pids `netstat -ano` names as listening on exactly `port`, each once, in the order listed. The port is the one
 * of the local address (`0.0.0.0:8081`, `[::]:8081`), so port 1 is not :135 or :11434 and 8081 is not an IPv6
 * address holding 8081 as a group; a pid with an IPv4 and an IPv6 socket is one kill, not a second one of a number
 * the first just freed (F255).
 */
export function listeningPidsOnPort(netstat: string, port: number): number[] {
  const pids: number[] = []
  for (const line of netstat.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 5 || !/^TCP/i.test(parts[0]) || parts[3] !== 'LISTENING') continue
    const local = parts[1]
    if (local.slice(local.lastIndexOf(':') + 1) !== String(port)) continue
    const pid = parts[parts.length - 1]
    if (!/^\d+$/.test(pid)) continue
    const n = Number(pid)
    if (n > 0 && !pids.includes(n)) pids.push(n)
  }
  return pids
}

/**
 * PATH with the chosen llama-server folder in front, so its own DLLs are found and a
 * sibling build's folder already on PATH does not stand in. A folder that already leads
 * (trailing separators stripped; case-insensitive on win32) is left as it is written;
 * one that is further back, behind another build's folder, is moved to the front and
 * named once. An empty or missing PATH is returned as it is.
 */
export function pathWithBinDir(
  pathValue: string | undefined,
  binDir: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!pathValue) return pathValue
  const win = platform === 'win32'
  const sep = win ? ';' : ':'
  const norm = (p: string) => {
    const t = p.replace(/[\\/]+$/, '')
    return win ? t.toLowerCase() : t
  }
  const want = norm(binDir)
  const entries = pathValue.split(sep)
  if (norm(entries[0]) === want) return pathValue
  return [binDir, ...entries.filter(e => norm(e) !== want)].join(sep)
}

/**
 * A copy of `env` whose PATH leads with the chosen llama-server folder, under the name the copy holds the variable
 * by. Windows names it `Path`, and reads `process.env.PATH` without regard to case, but a copy of `process.env` is an
 * ordinary object with the one key `Path`: asked for `PATH`, it answers undefined. Until 2026-12-08 `startProcess`
 * asked its copy for `PATH`, so in an engine started by Task Scheduler or cmd the folder was never put on the
 * server's PATH, and the `--version` call wrote a second key `PATH` beside `Path` (F295). The server found its DLLs
 * all the same, beside its own exe. Off Windows the variable is `PATH` and a `Path` is another variable.
 */
export function envWithBinDir(
  env: Record<string, string | undefined>,
  binDir: string,
  platform: NodeJS.Platform = process.platform,
): Record<string, string | undefined> {
  const copy = { ...env }
  const key = platform === 'win32' ? (Object.keys(copy).find(k => k.toUpperCase() === 'PATH') ?? 'PATH') : 'PATH'
  const next = pathWithBinDir(copy[key], binDir, platform)
  if (next !== undefined) copy[key] = next
  return copy
}
