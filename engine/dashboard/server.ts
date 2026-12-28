/**
 * CynCo Governance Dashboard Server — HTTP routes + WebSocket broadcast.
 *
 * Serves the dashboard UI, exposes REST endpoints for governance data,
 * and broadcasts engine events over WebSocket to connected dashboard clients.
 *
 * Uses Bun.serve() with native WebSocket support — matching the pattern
 * used in engine/bridge/server.ts.
 *
 * This is Level 4 visibility: every governance parameter, prediction,
 * contract, and audit event is inspectable and tunable from a browser.
 *
 * Mission schedule routes (all inference scope, any method: operational
 * switches, not engine configuration; see docs/decisions/2026-11-08-mission-schedule-control.md):
 *   GET  /api/missions                           missions, triggers, pause state
 *   PUT  /api/missions/<id>/triggers/<tid>       per-trigger schedule override
 *   POST /api/daemon/pause                       { paused: boolean }
 *
 * Campaign and mission history (GET, inference scope, read-only):
 *   GET  /api/campaign                           every runner campaign under ~/.cynco/campaigns, any repository
 *   GET  /api/mission                            the live mission, from this engine's LOCALCODE_MISSION_* env
 *   GET  /api/mission-history?offset=&limit=&campaign=   every mission in the outcome ledger, newest first
 */

import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { readFileSync, existsSync, readdirSync } from 'fs'
import { execFile } from 'child_process'
import { timingSafeEqual } from 'crypto'
import { harnessGitEnv } from '../harnessGit.js'
import type { Server, ServerWebSocket } from 'bun'
import type { EngineEvent } from '../bridge/protocol.js'
import type { PendingDecision } from '../bridge/conversationLoop.js'
import { validateCommand } from '../bridge/commandSchema.js'
import { setParam, GOVERNANCE_PARAMS, exportParamMetadata } from '../vsm/governanceParams.js'
import { globalContract } from '../tools/contract.js'
import { ThinkingRecorder } from '../memory/thinkingRecorder.js'
import {
  loadTrajectories,
  summarizeCorpus,
  evaluateReadiness,
  GATE_MIN_USABLE,
} from '../training/datasetBuilder.js'
import { readMissionsView, patchTrigger, setPaused } from './missionsApi.js'
import { readAppsView, setAppManagedApi } from './appsApi.js'
import { readWindowsView, actOnWindowApi, actOnServiceApi, serviceLogApi } from './windowsApi.js'
import { PROFILE_NAME_RE } from '../llama/servingChoice.js'
import { ADAPTER_CHAT_MAX_BYTES } from '../llama/adapterChat.js'
import { answerNotice, listNotices } from '../notices.js'
import { learningView } from '../learning/view.js'
import { control as learningControl, type ControlBody } from '../learning/cli.js'
import { MissionHistory, missionHistoryQuery } from './missionHistory.js'
import { ReplayBuffer, parseCursor, type ReplayCursor } from './replay.js'
import { webManifest, appIconPng, isAppIconSize } from './installable.js'
import { parseWakeUrl, wakeAssets, scriptLiteral, SERVICE_WORKER_PATH, WAKING_PAGE_PATH, type WakeConfig, type WakeAsset } from './wake.js'
import { DEVICE_PREFIX, DEVICE_IDLE_EXPIRY_MS, type TokenSet, type TokenScope } from '../security/localToken.js'
import {
  classifyClient, hostRefusal, originMismatch, pageOrigin, phoneListenerOrigin, parseListenHosts, parseProxyPort, isWildcardHost,
  PairingGate, MAX_DEVICES, pairingPage, DEVICE_TOKEN_STORAGE_KEY, type ClientKind,
} from './access.js'

/** Both pages refuse to be framed: a hostile page could otherwise overlay Send or an approval card's Approve. */
/** The largest request body any listener reads: one upload (`UPLOAD_MAX_BYTES`) plus room for its multipart framing. */
export const MAX_REQUEST_BODY_BYTES = UPLOAD_MAX_BYTES + 1024 * 1024
/** Where the HTTPS proxy's listener binds. Loopback, always: a proxy on this machine is its only client. */
const PROXY_LISTEN_HOST = '127.0.0.1'
const NO_FRAMING = { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' }
import {
  type ProjectsDeps,
  listProjects,
  createProjectApi,
  getProjectApi,
  patchProjectApi,
  searchApi,
  listKnowledgeApi,
  addKnowledgeApi,
  removeKnowledgeApi,
  listArtifactsApi,
  promoteArtifactApi,
  listInboxApi,
  getDraftApi,
  acceptDraftApi,
  discardDraftApi,
  listChatsApi,
  getChatApi,
  renameChatApi,
  rescanApi,
  UPLOAD_MAX_BYTES,
  SLUG_RE,
} from '../projects/api.js'
import { servedImage, servedProjectFile } from '../imagegen/store.js'
import { modelPartsApi, switchPartApi } from '../print3d/partsApi.js'
import { applyEditsApi, undoEditsApi } from '../print3d/editsApi.js'
import { cyncoHome } from '../paths.js'

/** Phase 5 ruling 2: the pooled board is Task 2's one spelling
 *  (scripts/cynco-scoreboard.mjs), never re-derived here. Loaded LAZILY by
 *  GET /api/campaign — engine start must not depend on a script that CynCo
 *  missions edit; a load failure is `{ error }` on the payload.
 *  engine/__tests__/guards/scoreboardModulePure.test.ts pins the module pure. */
export type ScoreboardModule = { pooledScoreboard: (boards: unknown[], opts?: { excluded?: string[] }) => Record<string, unknown> }
const loadScoreboardModule = (): Promise<ScoreboardModule> =>
  // @ts-expect-error — .mjs script, no types.
  import('../../scripts/cynco-scoreboard.mjs') as Promise<ScoreboardModule>

/** A campaign's home off its spec (repository, briefs folder, held-out family, roadmap): the runner's
 *  one spelling of the defaults (scripts/cynco-campaign-home.mjs), loaded lazily for the same reason. */
type CampaignHome = { repo: string; briefsDir: string; campaignLog: string; heldoutFamily: string; roadmap: string | null; suiteTarget: string | null }
type CampaignHomeModule = { campaignHome: (spec: unknown) => CampaignHome; legacySpecPath: (id: string) => string }
const loadCampaignHomeModule = (): Promise<CampaignHomeModule> =>
  // @ts-expect-error — .mjs script, no types.
  import('../../scripts/cynco-campaign-home.mjs') as Promise<CampaignHomeModule>

// ---------------------------------------------------------------------------
// DashboardDeps — optional callbacks into the engine
// ---------------------------------------------------------------------------

/** How long /api/mission may wait for a fresh git read before answering from cache. */
export const MISSION_GIT_WAIT_MS = 2_000
/** Cached commit facts are reused for this long between git reads. */
export const MISSION_CACHE_TTL_MS = 10_000
/** A git that takes longer than this is abandoned (async; the loop never waits). */
export const MISSION_GIT_TIMEOUT_MS = 8_000

export interface DashboardDeps {
  getGovernanceReport?: () => any
  getPredictionStats?: () => any
  getGovernance?: () => any
  getToolScorer?: () => any
  getS4Reflector?: () => any
  getSessionInfo?: () => { model: string; contextLength: number; tier?: string } | null
  /**
   * F57: is the conversation loop still working on a turn?
   *
   * Every other signal about this is a proxy. The mission driver decided a run
   * was over by watching for silence on its WebSocket, and Gilded Wave 10 went
   * quiet, was filed as finished, and then kept running for another forty
   * minutes with write access to the repo it had just been graded on — long
   * enough to reconstruct the held-out gate from stale bytecode and certify
   * itself against it. Silence is a symptom; `processing` is the run itself,
   * and this is the only way for anything outside the engine process to ask.
   */
  getRunState?: () => { processing: boolean; toolCalls?: number }
  /** The model request in flight and how long its server has been silent (`providers/streamWatchdog.ts`), or null. */
  getModelSilence?: () => { phase: 'first-byte' | 'mid-stream'; silentMs: number; limitMs: number; server: string } | null
  /** The integrity latch in words a phone may show (`deskIntegrity`, engine/integrity.ts; wave 15). Absent: `/api/session` sends no `integrity`. */
  getIntegrity?: () => { state: 'clear' | 'latched' | 'unusable'; summary: string; at?: string | null }
  /** Test seam: run one git command asynchronously and resolve its stdout. Default: child_process.execFile. */
  missionGit?: (args: string[]) => Promise<string>
  /**
   * Test seam: the peer address a request came from. Default: Bun's
   * `server.requestIP(req)`. Under the suite every peer is loopback, so a test
   * that plays a phone on the tailnet passes `() => '100.64.0.9'`.
   */
  remoteAddress?: (req: Request) => string | null
  applyEngineConfig?: (patches: Record<string, unknown>) => { applied: Record<string, unknown>; errors: { field: string; message: string }[] }
  setToolRouting?: (enabled: boolean) => void
  getToolRouting?: () => boolean
  onCommand?: (command: any) => void
  /** Override sessions directory for tests (defaults to ~/.cynco/sessions) */
  sessionsDir?: string
  /** Brain Tier 3: switch the activations consumer's readout layer */
  setBrainLayer?: (layer: number) => void
  /** Test seam: load scripts/cynco-scoreboard.mjs. Default: a lazy dynamic import. */
  loadScoreboard?: () => Promise<ScoreboardModule>
  /** Test seam: the outcome ledger's directory for `/api/mission-history`. Default: this checkout's benchmark/cynco-ledger. */
  ledgerDir?: string
  /** Projects mode deps (Task 8 mounts the /api/projects routes over these). */
  projects?: ProjectsDeps
  /**
   * The project chat the loop is bound to right now, or null in the coding
   * session. A socket that connects mid-project (a page reload, a second tab)
   * gets one `project.opened` frame from this on open, so it does not show the
   * coding session while its messages go into a project chat. Asked of the
   * loop, not replayed from the last broadcast: a new chat is named by its
   * first message, after `project.opened` went out with `chat: null`.
   */
  currentProject?: () => { slug: string; chat: string | null; title: string | null } | null
  /**
   * The conversation's own counters for `/api/session`: `turns` = user
   * messages that are not tool results; `contextUsed` = the token estimate the
   * loop last put on `context.status` (floored by the server's measured prompt
   * count), null before any turn has run — never 0 (F16).
   */
  getSessionCounters?: () => { turns: number; contextUsed: number | null }
  /** Wakefulness slice 4: the missions' recent runs for the phone's Away tab (`GET /api/away`); unwired = `{ runs: [] }`. */
  getAwayRuns?: () => import('../daemon/awayFeed.js').AwayRun[]
  /** Mission schedule + daemon pause files (`/api/missions`, `/api/daemon/pause`); unwired = empty view, writes 503. */
  missions?: import('./missionsApi.js').MissionsPaths
  /** The owner's local-LLM apps (`/api/apps`, appsApi.ts); unwired = empty view, the switch 503. */
  apps?: import('./appsApi.js').AppsDeps
  /**
   * The model list and the model switch of a llama.cpp engine (F292; `engine/llama/modelList.ts`,
   * `engine/llama/modelSwitch.ts`, wired in `engine/main.ts`). `view` is `GET /api/models`, at the read scope, so a
   * paired phone can show which model serves. `switchTo` is `POST /api/models/switch`, at the read scope too and
   * for a client on this PC only: the desk page switches with the token it holds, a phone is refused (the owner's
   * decision of 2026-12-14). Unwired (another provider): the list says switching is not available here, and the
   * switch answers 503.
   */
  models?: {
    view: () => { serving: import('../llama/modelSwitch.js').ServingModel; servedContext?: number; rows: import('../llama/modelList.js').ModelRow[]; unprofiled: string[] }
    switchTo: (profile: string) => Promise<import('../llama/modelSwitch.js').ModelSwitchOutcome>
    /** `POST /api/models/load`: the engine's own lazy load, asked for by an app (F332, `engine/llama/appLoad.ts`). */
    load?: () => Promise<import('../llama/appLoad.js').ModelLoadOutcome>
    /**
     * Per-request LoRA adapters for the owner's apps (`engine/llama/adapterChat.ts`): `GET /api/models/adapters` and
     * `POST /api/models/adapter-chat`, opened by the apps' key from this PC and by nothing else; `status` is shown
     * to the owner in `GET /api/models`. Unwired: discovery answers `disabled` and a request `not_ready`.
     */
    adapters?: {
      discover: () => import('../llama/adapterChat.js').AdapterDiscovery
      chat: (raw: unknown, signal?: AbortSignal) => Promise<import('../llama/adapterChat.js').AdapterChatAnswer>
      status: () => unknown
    }
  }
  /**
   * The key the owner's apps send CynCo's model server, as it stands in its file, or null (`heldAppsKey`,
   * `engine/llama/serverKey.ts`). On this PC it also opens `POST /api/models/load`, and nothing else here. Asked at
   * each request: the file can be replaced while the engine runs. Unwired: no apps' key opens anything.
   */
  appsModelKey?: () => string | null
  /**
   * The system notices (`engine/notices.ts`): the CynCo home their folder is in. `GET /api/notices` is at the read
   * scope; an answer is taken from a client on this PC only. Unwired = none, and an answer 503.
   */
  notices?: { home: string }
  /**
   * The terminal windows on this PC and CynCo's services (`windowsApi.ts`, F350). `GET /api/windows` is at the read
   * scope; hiding, showing or closing a window, stopping or starting a service and the end of a service's log are
   * for a client on this PC only. Unwired = an empty view that says so, and every button 503.
   */
  windows?: import('./windowsApi.js').WindowsDeps
  /**
   * The learning loop's records (`engine/learning/view.ts`): the CynCo home they are under, and the environment the
   * switch is read from (the engine's own when absent). `GET /api/learning` is at the read scope; a control is taken
   * from a client on this PC only. Unwired = `available: false`, and a control 503.
   */
  learning?: {
    home: string
    env?: Record<string, string | undefined>
    /**
     * Why no control is taken now, or null: an unattended run is under way (this engine's own, or one with an open
     * integrity baseline). Such a run reaches this route like any program on this PC, and must not be able to approve
     * what serves, roll a version back or delete what was recorded. Unwired: never held (a test's server).
     */
    heldBy?: () => string | null
  }
  /**
   * The approval cards and AskUser questions the engine is waiting on right
   * now (`ConversationLoop.pendingDecisions`). Served as `pending` on
   * `/api/session`: `approval.request` / `ask.request` are broadcast once and
   * never replayed, so a page that connects while one is open — a phone whose
   * screen locked mid-turn — would otherwise show "thinking" with nothing to
   * answer until the 5-minute approval wait ran out.
   */
  getPendingDecisions?: () => PendingDecision[]
}

/**
 * The conversation's turn count for `/api/session`: user messages that are not
 * tool-result carriers. A user message whose content holds a `tool_result`
 * block is plumbing the loop appends after a tool call, not something the user
 * said.
 */
export function countUserTurns(messages: readonly { role: string; content: unknown }[]): number {
  let turns = 0
  for (const m of messages) {
    if (m.role !== 'user') continue
    const isToolResult = Array.isArray(m.content) &&
      m.content.some(b => !!b && typeof b === 'object' && (b as { type?: unknown }).type === 'tool_result')
    if (!isToolResult) turns++
  }
  return turns
}

/** GET /api/session's reply. A fact whose dep is not wired is null. */
export type SessionSnapshot = {
  model: string | null
  contextLength: number | null
  processing: boolean | null
  toolCalls: number | null
  turns: number | null
  contextUsed: number | null
  project: { slug: string; chat: string | null; title: string | null } | null
  /** Decisions waiting on a person; null when the engine did not wire the dep. */
  pending: PendingDecision[] | null
  /** The model request in flight and how long its server has sent nothing; null when none is. Absent when the engine did not wire the dep. */
  modelSilence?: { phase: 'first-byte' | 'mid-stream'; silentMs: number; limitMs: number; server: string } | null
  /** Wakefulness: `cold` (no llama-server), `loading`, `warm`, or `waiting` on another process's GPU claim; null when not llama-cpp. */
  modelState?: 'cold' | 'loading' | 'warm' | 'waiting' | null
  /** The one-shot that owns the GPU right now (gpu-busy.json), or null. */
  busy?: { triggerId: string; task: string; remainingMs: number } | null
  /** The integrity latch (wave 15): `{ state, summary }`, no path in it; absent when the engine did not wire it. */
  integrity?: { state: 'clear' | 'latched' | 'unusable'; summary: string; at?: string | null }
  /** Wakefulness slice 4: `LOCALCODE_BRAIN` / `LOCALCODE_JLENS` as this engine read them (`brain/brainSwitch.ts`); the Brain tab's off-notice. */
  brain?: boolean
  lens?: boolean
  [extra: string]: unknown
}

// ---------------------------------------------------------------------------
// What a browser may ask the engine to do
// ---------------------------------------------------------------------------
//
// The dashboard's `/ws` is gated at scope `inference` — the READ scope. It has
// to be: a browser cannot set headers on a WebSocket handshake, and the token
// is injected into the page's own HTML by the one ungated route, so it is the
// secret most likely to escape. That socket then landed on `handleCommand`, the
// same privileged entry point the header-authenticated TUI bridge uses, with no
// re-check of any kind. Two frames were enough:
//
//   {"type":"command","command":"/approve-all"}   → loop.setApproveAll(true)
//   {"type":"user.message","text":"..."}          → the agent runs
//
// `approvalGate` short-circuits on that flag (`if (approveAll) return true`),
// and `Bash`'s `tier: 'approval'` is the ONLY thing standing in front of an
// unsandboxed `exec()` with the full inherited environment — `bashSafety.ts`
// says of itself that it is a heuristic warning and not a sandbox. So the read
// token was an arbitrary-shell-command token.
//
// Raising the socket to `management` is not the fix: the Chat tab is a shipped
// feature and needs `user.message`. The boundary is where the restriction
// belongs, so the allowlist lives here — and it is an ALLOWlist, so a slash
// command added later is refused until someone puts it on this list on purpose
// rather than inheriting the browser's reach by default.

/**
 * Frame types a dashboard socket may send.
 *
 * All of them drive the agent or answer it; none of them change what the agent
 * is allowed to do. That is the line: `user.message` and the `vibe.*` family
 * start work and still face every approval prompt, whereas `/approve-all`
 * removes the prompts. The Chat tab and the Vibe tab both live on this side.
 */
const DASHBOARD_ALLOWED_TYPES: ReadonlySet<unknown> = new Set([
  'user.message',
  'abort',
  'approval.response',
  'ask.answer',
  'command',
  'vibe.start',
  'vibe.answer',
  'vibe.action',
  'vibe.escalation_response',
  'project.open',
  // A click on a RenderUI surface: drives the agent exactly like user.message.
  'ui.action',
])

/**
 * Slash commands a dashboard socket may send.
 *
 * Every entry is either read-only (`/tools`, `/spend`, `/context`, `/s5`,
 * `/governance`) or a canned `user.message` / workflow selection the Chat tab
 * itself issues (`/git`, `/diff`, and the workflow verbs the page's own input
 * handler forwards) — none of which grant more than `user.message` already
 * does, and `user.message` is the feature.
 *
 * Absent, deliberately: `/approve-all` (the finding above), `/skill` (installs
 * and deletes on disk), `/quit` and `/exit` (kill the engine), `/model`
 * (rewrites live config), `/reset` (clears the governance kill switch), `/undo`
 * (rewrites the working tree), `/compact` (destroys conversation history),
 * `/commit` (writes git history), `/export`, `/analyze` and the `/audit-*`
 * family (start and stamp audit records).
 */
const DASHBOARD_ALLOWED_SLASH: ReadonlySet<unknown> = new Set([
  // read-only reports
  '/tools', '/spend', '/context', '/s5', '/governance',
  // canned prompts — no more privileged than typing the same sentence
  '/git', '/diff',
  // workflow selection, which constrains the agent rather than freeing it
  '/tdd', '/debug', '/review', '/plan', '/brainstorm', '/critique', '/research', '/cancel',
])

/**
 * Null when a dashboard socket may forward `frame` to the engine, otherwise the
 * reason to log and refuse on.
 *
 * Exported and pure so it is specified on its own terms: this is the whole of
 * the boundary, and a boundary only reachable through a live WebSocket is a
 * boundary nothing can cheaply prove.
 *
 * Two questions in order, and they are different questions. First: may a
 * browser send this KIND of frame — the allowlists below, which are about
 * authority. Then: is this frame the SHAPE that kind is declared to have —
 * `validateCommand`, the same check the bridge entrance runs. Authority first
 * because a well-formed `/approve-all` is exactly the frame finding #1 was
 * about, and it must be refused for what it is, not for how it is spelled.
 */
export function dashboardCommandRefusal(frame: unknown): string | null {
  if (typeof frame !== 'object' || frame === null) return 'frame is not an object'
  const { type, command } = frame as { type?: unknown; command?: unknown }
  // Both sets are typed over `unknown` on purpose. Set membership does not
  // coerce, so a number, an array, or an object with a flattering `toString`
  // is simply not a member — which means this one check answers both "is it a
  // string" and "is it a permitted one". A `typeof` guard in front of it would
  // be a second mechanism for a single rule, and the mechanism that never gets
  // to answer is the one no test can ever observe failing.
  if (!DASHBOARD_ALLOWED_TYPES.has(type)) {
    return `frame type ${JSON.stringify(type) ?? String(type)} is not allowed from the dashboard`
  }
  if (type === 'command' && !DASHBOARD_ALLOWED_SLASH.has(command)) {
    return `slash command ${JSON.stringify(command) ?? String(command)} is not allowed from the dashboard`
  }
  const shape = validateCommand(frame)
  return shape.ok ? null : shape.reason
}

// ---------------------------------------------------------------------------
// No CORS grant
// ---------------------------------------------------------------------------
//
// Every response used to carry `Access-Control-Allow-Origin: *`. That header is
// precisely the grant that lets a cross-origin page READ a reply, and the replies
// here include /api/sessions/<id>/transcript — the raw session journal, so every
// file the Read tool pulled in, every diff, every Bash output — plus /api/thinking,
// which is the model's reasoning. Any page open in any browser on this machine
// could chain /api/thinking/sessions into the transcript route and exfiltrate the
// lot on a page load. Binding to loopback does not help; the browser is already
// inside loopback.
//
// The dashboard page is served from this origin, so it needs no grant at all.
// Absent beats narrow: there is no legitimate cross-origin reader to name.
//
// This does NOT protect the POST /config/* routes, and it never did. An attacker
// sends Content-Type: text/plain to make the request "simple" (no preflight), the
// request lands, and req.json() parses the body regardless of the declared type.
// The response is unreadable but the mutation already happened. Only a token or
// an Origin check stops that; the management-scope gate below is what does it.

function jsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

/**
 * GET /api/projects/:slug/images/:name (F174) as a Response. The PNG is
 * inert anywhere but an <img>: its type comes from the fixed extension and
 * is never sniffed, a sandbox CSP covers a direct open, and there is no ACAO.
 * A key names one generation request and the PNG exists only once it is
 * done, so it caches as immutable; the record (`.json`) changes, so never.
 */
function imageResponse(r: { status: number; bytes?: Uint8Array; json?: unknown }): Response {
  if (r.status === 200 && r.bytes) {
    return new Response(new Uint8Array(r.bytes), {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Content-Disposition': 'inline',
        'Cache-Control': 'private, max-age=31536000, immutable',
      },
    })
  }
  if (r.status === 200) {
    return new Response(JSON.stringify(r.json), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
  }
  return jsonResponse(r.json ?? { error: 'no such image' }, r.status)
}

/**
 * GET /api/projects/:slug/files/<path> as a Response: an image file the
 * model wrote into the project, shown by an Image whose src is its path.
 * The type comes from the checked extension and is never sniffed, a sandbox
 * CSP covers a direct open, there is no ACAO, and it is never cached — the
 * model may rewrite the file and show it again.
 */
function fileResponse(r: { status: number; bytes?: Uint8Array; type?: string; json?: unknown; download?: string }): Response {
  if (r.status === 200 && r.bytes && r.type) {
    return new Response(new Uint8Array(r.bytes), {
      status: 200,
      headers: {
        'Content-Type': r.type,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        // A model file (engine/print3d) is saved under its own name; its name passed the path rule, so it holds no quote.
        'Content-Disposition': r.download ? `attachment; filename="${r.download}"` : 'inline',
        'Cache-Control': 'no-store',
      },
    })
  }
  return jsonResponse(r.json ?? { error: 'no such file' }, r.status)
}

function htmlResponse(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers },
  })
}

/** What a dashboard socket remembers about its client: which token record opened it (its name, never the secret). */
export type DashboardSocketData = { holder: string | null; /** Where the page got to before its last socket closed (replay.ts); null on a fresh page. */ cursor?: ReplayCursor | null }
/** The names a paired device's record may have — the only records a remote client may authenticate with. */
const DEVICE_NAME_RE = /^device-[0-9a-f]{8}$/

// ---------------------------------------------------------------------------
// Session-id validation (no path separators, no shell-special chars)
// ---------------------------------------------------------------------------

const SESSION_ID_RE = /^[\w.-]+$/

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

function validateNumber(value: unknown, min: number, max: number, field: string): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return { ok: false, error: `${field} must be a number` }
  }
  if (value < min || value > max) {
    return { ok: false, error: `${field} must be between ${min} and ${max}` }
  }
  return { ok: true, value }
}

function validateBoolean(value: unknown, field: string): { ok: true; value: boolean } | { ok: false; error: string } {
  if (typeof value !== 'boolean') {
    return { ok: false, error: `${field} must be a boolean` }
  }
  return { ok: true, value }
}

function validateInteger(value: unknown, min: number, max: number, field: string): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof value !== 'number' || Number.isNaN(value) || !Number.isInteger(value)) {
    return { ok: false, error: `${field} must be an integer` }
  }
  if (value < min || value > max) {
    return { ok: false, error: `${field} must be between ${min} and ${max}` }
  }
  return { ok: true, value }
}

// ---------------------------------------------------------------------------
// Campaign-recursion readout (Phase 2c-ii)
// ---------------------------------------------------------------------------

/** One row of GET /api/campaign's `campaigns` array. Shape is the brief's
 *  Interfaces block, verbatim. */
interface CampaignSummary {
  id: string
  waveCount: number
  /** `budget.waves` off the campaign's spec (below), or null when it cannot be read. */
  budgetWaves: number | null
  /** Where the spec was read from: `state` = the absolute path the runner recorded in state.json,
   *  `legacy` = the CivKings briefs folder (a state.json written before `specPath`), null = nowhere.
   *  `missing` is a recorded path that is gone (a removed campaign worktree). */
  spec: { path: string | null; from: 'state' | 'legacy' | null; missing: string | null }
  /** The campaign's home off that spec (scripts/cynco-campaign-home.mjs; CivKings' values for a
   *  key the spec leaves out). Null fields when the spec or the home module could not be read. */
  home: { repo: string | null; heldoutFamily: string | null; briefsDir: string | null; roadmap: string | null }
  /** This campaign's line on its own roadmap, or null when it has none. */
  roadmapLine: { id: string; name: string; status: string } | null
  lastDecision: { kind: string; why: string } | null
  lastFails: string[]
  pendingProposals: Array<{ name: string; currentValue: unknown; newValue: unknown; max: unknown; approveCommand: string; type: string | null; decidedBy: string | null }>
  ideationAuthority: number
  invariantOverrides: Record<string, number>
  waves: Array<{
    wave: number
    decision: { kind: string; why: string } | null
    posiwid: { verdict: string; divergence: number } | null
    /** v1 (`verdict`, `onsetWave`) as before; Phase 7 ruling 4's v2 — the
     *  purpose the authority table grants — beside it: `stated` is the
     *  earned/total S5 rules it was stated from, and a v2 that was not
     *  measured is `{ verdict: null, stated: null }`. `v2: null` when the wave
     *  predates v2. */
    governancePosiwid: {
      verdict: string
      onsetWave: number | null
      v2: { verdict: string | null; stated: { earned: number; total: number } | null } | null
    } | null
    /** Phase 7 ruling 5: the wave record's mid-wave gate readings
     *  (`rec.progress`) and shadow-rule decisions (`rec.shadowDecisions`),
     *  reduced to what the panel draws. Both are written at VERDICT, so a wave
     *  in flight has none; `null` when the wave predates Phase 6 or the runner
     *  did not wait on it. A fault reading is `{ elapsedFraction: null, fails:
     *  null, sha7: null, fault }`. `startFails` is the R1 decisions' start
     *  count (else the first measured reading's), the curve's y scale.
     *  `decisions[rule]`: `n` decisions, `fired` of them fired, at `firedAt`
     *  elapsed fractions. */
    progress: {
      startFails: number | null
      readings: Array<{ elapsedFraction: number | null; fails: number | null; sha7: string | null; fault: string | null }>
      decisions: Record<string, { n: number; fired: number; firedAt: number[] }>
    } | null
    /** Phase 4 ruling 4: the wave record's campaign checklist, reduced to what
     *  the panel prints (scripts/cynco-autopoiesis.mjs); `assessError` when the
     *  assessment threw, null when the wave predates it. */
    autopoiesis: { isAutopoietic: boolean; missing: string[]; assessError?: string } | null
    verified: boolean | null
  }>
  governancePosiwid: Record<string, unknown> | null
  inFlight: Record<string, unknown> | null
  /** state.authoring[id] reduced to what the panel shows, or null when this
   *  campaign has never run the gate-authoring verb. */
  authoring: {
    missionId: string | null
    verified: boolean | null
    sealedAt: string | null
    lastCheck: { ok: boolean; problems: string[] } | null
  } | null
  /** This campaign's own `state.gateAuthorAuthority` — not the cross-campaign
   *  seat value. That value is `gateAuthorAuthorityAcrossCampaigns`
   *  (scripts/cynco-gate-author.mjs): the max of every campaign's own
   *  `gateAuthorAuthority` and the retained seats store
   *  (`~/.cynco/retained/seats.json`, Phase 4), computed fresh on every read. */
  gateAuthorAuthority: number
  /** Phase 5 ruling 2: the five headline numbers off the last wave record
   *  that carries a `scoreboard` (scripts/cynco-scoreboard.mjs), with its
   *  `unmeasured` reasons for the row's hover and the wave it was read off.
   *  A board that threw (`{ error }`) is all-null with the error as its one
   *  unmeasured reason; null when no wave record carries a board. */
  scoreboard: {
    wave: number | null
    passRatePerGpuHour: number | null
    /** True when the rate's hours include a fault's wall-clock upper bound —
     *  the rate is then a floor and the row prints `≥` (final review I2). */
    passRatePerGpuHourIsLowerBound: boolean
    wavesPerCampaign: number | null
    gateLinesFixedPerLandedWave: Record<string, unknown> | null
    humanInterventionsPerWave: Record<string, unknown> | null
    perRulePrecision: Record<string, unknown> | null
    unmeasured: string[]
  } | null
}

// ---------------------------------------------------------------------------
// DashboardServer
// ---------------------------------------------------------------------------

export class DashboardServer {
  private server: Server<DashboardSocketData>
  /**
   * Further listeners on the same port — the Tailscale address, for the phone.
   * Each may fail to bind (the adapter is absent when Tailscale is off, or not
   * yet up at login) without costing the dashboard; it is retried on a timer
   * and reported by `listeners()`.
   */
  private extraServers = new Map<string, Server<DashboardSocketData>>()
  private listenHosts: string[]
  private extraRetry: ReturnType<typeof setInterval> | null = null
  private extraAttempts = 0
  private serveOptions: Record<string, unknown> | null = null
  /**
   * The listener a TLS proxy on this machine forwards to (`tailscale serve`,
   * which proxies only to 127.0.0.1): loopback, on its own port, and every
   * client on it is `remote` whatever its address — a proxied phone arrives
   * from a loopback peer, which on the desk's listener is what gets the shared
   * token. Null port: no such listener. See the phone-access record,
   * amendment "HTTPS and an installable page".
   */
  private readonly proxyPort: number | null
  private proxyServer: Server<DashboardSocketData> | null = null
  private proxyPortRefused = false
  private proxyServeOptions: Record<string, unknown> | null = null
  /**
   * The doorman's https wake address (LOCALCODE_DASHBOARD_WAKE_URL), and the
   * service worker and waking page built from it once (wake.ts). Null: no wake,
   * neither route answers before the token check, and no page registers a worker.
   */
  private readonly wake: WakeConfig | null
  private readonly wakeFiles: { worker: WakeAsset; page: WakeAsset } | null
  /** The single-use code a new phone types; printed by main.ts, rotated on use. */
  private readonly pairing = new PairingGate(Date.now, undefined, (code, why) => {
    const because = why === 'used' ? 'the last one was used' : why === 'locked' ? 'pairing locked after too many wrong codes' : 'a new one was asked for'
    console.log(`[dashboard] pairing code for a new phone: ${code} (single-use; ${because})`)
  })
  /** When a request last arrived from off this machine — the cheapest "did anything get through the firewall" fact. */
  private lastRemoteRequestAt: string | null = null
  private clients: Set<ServerWebSocket<DashboardSocketData>> = new Set()
  /** Last broadcast per last-value type, resent to late-joining clients.
   *  brain.tier fires once at engine startup — browsers always connect later. */
  private readonly lastValues = new Map<string, string>()
  private static readonly LAST_VALUE_TYPES = new Set(['brain.tier'])
  /** The numbered frames a page that lost its socket is sent when it comes back (replay.ts). */
  private readonly replay = new ReplayBuffer()
  private deps: DashboardDeps
  private _port: number
  private _hostname: string
  private indexHtml: string
  /**
   * Required, and deliberately not optional-with-a-default. A missing token
   * store must be a compile error at the call site, never a dashboard that
   * quietly starts up serving transcripts to anyone who asks.
   */
  private tokens: TokenSet

  constructor({ port = 9161, deps = {}, tokens, proxyPort, wakeUrl }: {
    port?: number; deps?: DashboardDeps; tokens: TokenSet
    /** Overrides LOCALCODE_DASHBOARD_PROXY_PORT (tests pass 0 for an OS-assigned port, null for none). */ proxyPort?: number | null
    /** Overrides LOCALCODE_DASHBOARD_WAKE_URL (tests pass an address, or null for none). */ wakeUrl?: string | null
  }) {
    this.deps = deps
    this.tokens = tokens
    this._port = port
    // Opt-in: with the variable unset there is no proxy listener at all.
    const rawProxyPort = process.env.LOCALCODE_DASHBOARD_PROXY_PORT
    this.proxyPort = proxyPort !== undefined ? proxyPort : parseProxyPort(rawProxyPort)
    if (proxyPort === undefined && rawProxyPort && this.proxyPort === null) {
      console.warn(`[dashboard] LOCALCODE_DASHBOARD_PROXY_PORT=${JSON.stringify(rawProxyPort)} is not a port (1-65535): no HTTPS proxy listener.`)
    }
    // Opt-in too: unset, the phone app never knocks on the doorman (wake.ts, F256).
    const rawWake = wakeUrl !== undefined ? wakeUrl : process.env.LOCALCODE_DASHBOARD_WAKE_URL
    this.wake = parseWakeUrl(rawWake)
    this.wakeFiles = this.wake ? wakeAssets(this.wake) : null
    if (rawWake && rawWake.trim() && !this.wake) {
      console.warn(`[dashboard] LOCALCODE_DASHBOARD_WAKE_URL=${JSON.stringify(rawWake)} is not an https address: the phone app will not wake this PC.`)
    } else if (this.wake && wakeUrl === undefined) {
      console.log(`[dashboard] phone wake: a page load this PC does not answer knocks on ${this.wake.url}`)
    }
    // One address, or a comma-separated list whose first entry is the primary
    // listener (the scanner behind README's inventory reads the default off
    // this expression — keep the literal where it is).
    const rawHosts = process.env.LOCALCODE_DASHBOARD_HOST || '127.0.0.1'
    this.listenHosts = parseListenHosts(rawHosts)
    this._hostname = this.listenHosts[0]!
    for (const h of this.listenHosts) {
      if (isWildcardHost(h)) console.warn(`[dashboard] LOCALCODE_DASHBOARD_HOST includes ${h}: the dashboard listens on EVERY interface. Clients off this machine get the pairing gate, not the shared token — but bind the Tailscale address instead of ${h}.`)
    }

    // Read index.html once at startup
    const __dir = import.meta.dir ?? dirname(fileURLToPath(import.meta.url))
    const htmlPath = join(__dir, 'index.html')
    if (existsSync(htmlPath)) {
      this.indexHtml = readFileSync(htmlPath, 'utf-8')
    } else {
      this.indexHtml =
        '<!DOCTYPE html><html><head><title>CynCo Governance Dashboard</title></head>' +
        '<body><h1>CynCo Governance Dashboard</h1><p>Dashboard UI not yet built. Coming soon.</p></body></html>'
    }

    // One handler for every listener. `forceRemote` is true on the proxy
    // listener only: there the peer's address says nothing (it is always the
    // proxy, on loopback), so nobody on it is the desk.
    const handle = async (req: Request, server: Server<DashboardSocketData>, forceRemote: boolean) => {
        const url = new URL(req.url)
        const pathname = url.pathname
        const method = req.method

        // Where this request came from decides what it may get: a loopback
        // peer on the loopback listener is `local` (the desk); anything else —
        // a phone on the tailnet, the desk opening its own Tailscale address,
        // a proxy, an address Bun could not read — is `remote` and must hold a
        // paired device's token. See engine/dashboard/access.ts.
        const peer = this.peerAddress(req, server)
        // A listener that does not say which it is counts as "not the loopback
        // one": the fail-closed default must hold here too.
        const listenerHost = (server as { hostname?: string }).hostname ?? 'unknown-listener'
        const kind: ClientKind = forceRemote ? 'remote' : classifyClient({ peer, listenerHost })
        if (kind === 'remote') this.lastRemoteRequestAt = new Date().toISOString()
        // DNS rebinding: a page at evil.example whose name resolves to this
        // machine (or to the Tailscale address) is same-origin to the browser,
        // so it could read the reply to GET / or keep a pairing typed into it.
        // The Host header names the lie, on every listener.
        const badHost = hostRefusal(req.headers.get('host'), kind, listenerHost)
        if (badHost) {
          console.warn(`[dashboard] refused ${method} ${pathname} from ${peer ?? 'unknown'}: ${badHost}`)
          return new Response('unknown host', { status: 421 })
        }

        // No request body is read before it is known to be bounded. Bun
        // refuses a declared length over `maxRequestBodySize` itself, before
        // this handler runs. A body with no declared length — chunked — cannot
        // be bounded before it is read, and Bun's cap does not cover it
        // (measured: 60 MB chunked reached the handler), so it is refused
        // outright. Browsers and fetch declare a length for strings, forms and
        // files. Before the token check on purpose: /api/pair reads a body from
        // a client that holds none.
        if (req.headers.has('transfer-encoding')) {
          return jsonResponse({ error: 'a request body must declare its length (Content-Length)' }, 411)
        }

        // WebSocket upgrade at /ws. The stream carries the same conversation
        // content as the transcript route, so it takes the same scope — but a
        // browser cannot set headers on a WebSocket handshake, which is why this
        // one route reads the token from the query string. Refused before
        // server.upgrade: an accepted-then-closed socket has already run `open`.
        // The handshake carries no bearer header of its own, so a browser's
        // Origin must be this origin (a non-browser client sends none).
        if (pathname === '/ws') {
          const badOrigin = originMismatch(req.headers.get('origin'), req.headers.get('host'))
          if (badOrigin) {
            console.warn(`[dashboard] refused /ws from ${peer ?? 'unknown'}: ${badOrigin}`)
            return new Response('origin refused', { status: 403 })
          }
          const auth = this.authenticate(req, 'inference', kind, { allowQueryToken: true })
          if (!auth.ok) return auth.response
          const success = server.upgrade(req, { data: { holder: auth.holder, cursor: parseCursor(url.searchParams) } })
          if (success) {
            // Past the Host check, the Origin check and the device token: this is
            // the address the phone has the page on. Kept on the device's record,
            // so the next engine knows it too (`phoneOrigin`).
            const opened = kind === 'remote' ? pageOrigin(req.headers.get('origin')) : null
            if (opened !== null) this.tokens.setDeviceOrigin(auth.holder, opened)
            return undefined
          }
          return new Response('WebSocket upgrade failed', { status: 400 })
        }

        // A preflight with no Access-Control-* headers in the reply is a refusal:
        // the browser fails the CORS check and never sends the real request. The
        // dashboard page is same-origin and never preflights.
        if (method === 'OPTIONS') {
          return new Response(null, { status: 204 })
        }

        // The installable page's manifest and icons (installable.ts): static,
        // nothing about the engine in them, and fetched by the browser with no
        // Authorization header — so, like GET /, they answer without a token.
        // Exact paths only; everything else still meets the token check below.
        if (method === 'GET' && pathname === '/manifest.webmanifest') {
          return new Response(JSON.stringify(webManifest()), { headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'public, max-age=3600' } })
        }
        const iconPath = method === 'GET' ? /^\/icon-(\d{2,4})\.png$/.exec(pathname) : null
        if (iconPath) {
          const size = Number(iconPath[1])
          if (isAppIconSize(size)) {
            return new Response(new Uint8Array(appIconPng(size)), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' } })
          }
        }
        // The phone app's wake (wake.ts, F256): the service worker and the waking
        // page it keeps. Static, nothing about the engine in them, and fetched by
        // the browser with no Authorization header, so they answer without a
        // token too, and only while a wake address is set: without one they meet
        // the token check below like any unknown path.
        if (method === 'GET' && this.wakeFiles && (pathname === SERVICE_WORKER_PATH || pathname === WAKING_PAGE_PATH)) {
          const file = pathname === SERVICE_WORKER_PATH ? this.wakeFiles.worker : this.wakeFiles.page
          return new Response(file.body, { headers: file.headers })
        }

        // GET / is the one ungated route: on the desk it is how the inference
        // token reaches the page, so it cannot itself require one — with no
        // ACAO on the reply a cross-origin page cannot read what it delivers,
        // and the Host check above refuses a rebound name. Off this machine
        // the same page is served with NO token in it: the prelude reads the
        // device token the browser stored when it paired, or sends it to /pair.
        if (method === 'GET' && pathname === '/') {
          return kind === 'local'
            ? this.serveIndex({ token: this.tokens.tokenFor('inference') ?? '', remote: false })
            : this.serveIndex({ token: null, remote: true })
        }

        // Pairing: only for clients off this machine (the desk's page needs
        // none, and a loopback target for guessing the code is pointless risk).
        if (pathname === '/pair' || pathname === '/api/pair') {
          if (kind === 'local') return jsonResponse({ error: 'Not found' }, 404)
          return await this.handlePairing(req, method, pathname, url, peer)
        }

        // Projects mode (R5): every /api/projects* and /api/project-search
        // request runs under the inference (read) scope regardless of method —
        // these routes are a non-code project's own data, not engine
        // configuration, and they must gate BEFORE the generic method-based
        // split below or every POST here would wrongly demand management.
        if (pathname === '/api/projects' || pathname.startsWith('/api/projects/') || pathname === '/api/project-search') {
          const denied = this.requireScope(req, 'inference', kind)
          if (denied) return denied
          return await this.handleProjects(req, method, pathname, url)
        }

        // Mission schedule + daemon pause: operational switches under the
        // inference scope for every method (a phone holds only inference),
        // so they gate BEFORE the generic method-based split below.
        if (pathname === '/api/missions' || pathname.startsWith('/api/missions/') || pathname === '/api/daemon/pause') {
          const denied = this.requireScope(req, 'inference', kind)
          if (denied) return denied
          return await this.handleMissions(req, method, pathname)
        }

        // The owner's local-LLM apps (appsApi.ts). Reading is the read scope, so a
        // paired phone can see which app holds the GPU. Switching `manage` changes
        // what CynCo may stop and start: configuration, so management scope, which
        // with the remote rule in `authenticate` is desk-only.
        if (pathname === '/api/apps' || pathname.startsWith('/api/apps/')) {
          const denied = this.requireScope(req, method === 'GET' ? 'inference' : 'management', kind)
          if (denied) return denied
          return await this.handleApps(req, method, pathname)
        }

        // The model list and the model switch (F292). Reading is the read scope, so a
        // paired phone can show which model serves. The switch is the page's own token
        // too, on this PC only (the owner's decision of 2026-12-14: no management token
        // to paste for a switch; until then it was management scope). It stays off the
        // phone (model-choice design, decision 5), so the address is checked here, as
        // for the pairing code below: the token first, so a stranger gets the same 401
        // as on any gated route, then the address. A paired phone is known and still
        // refused, and the proxy listener is remote for every peer. What keeps a switch
        // out of a turn is the engine's own rule (`cardHeldBy`), not this gate.
        // An app asks CynCo to load its model (F332; engine/llama/appLoad.ts). The one route that takes a secret
        // which is not in the token file: the apps' key, which the owner's apps already send CynCo's model server
        // (F328), from a client on this PC. The desk page's token opens it too. The same order as everywhere: the
        // secret first, then the address, so that off this PC the apps' key is an unknown token like any other
        // (only a paired device's record authenticates there) and a paired phone is refused by name. The key opens
        // this route alone: every other route asks the token file, which does not hold it.
        // An app asks the running model for one answer with a chosen LoRA adapter, or with none (engine/llama/adapterChat.ts,
        // docs/decisions/2026-12-20-per-request-lora.md). Two exact routes, each opened by the apps' key from a client on
        // this PC and by nothing else: not the desk page's token, not a paired device (the token is checked first, so a
        // stranger gets the same 401 as anywhere, and a holder of a token that is not the apps' key gets 403). Server to
        // server only: a request with an Origin is a browser's, refused before anything is read. Every other method and
        // path under /api/models is as before.
        if ((method === 'GET' && pathname === '/api/models/adapters') || (method === 'POST' && pathname === '/api/models/adapter-chat')) {
          if (req.headers.has('origin')) return jsonResponse({ error: 'this route is server to server: a request from a browser is refused' }, 403)
          if (!(kind === 'local' && this.presentsAppsKey(req))) {
            const denied = this.requireScope(req, 'inference', kind)
            if (denied) return denied
            return jsonResponse({ error: "this route is for the owner's apps on the CynCo PC, with the apps' key" }, 403)
          }
          return await this.handleAdapterRoute(req, pathname, server)
        }

        if (method === 'POST' && pathname === '/api/models/load') {
          if (!(kind === 'local' && this.presentsAppsKey(req))) {
            const denied = this.requireScope(req, 'inference', kind)
            if (denied) return denied
            if (kind !== 'local') return jsonResponse({ error: 'the model is loaded for an app on the CynCo PC only' }, 403)
          }
          return await this.handleModelLoad(req, server)
        }

        if (pathname === '/api/models' || pathname.startsWith('/api/models/')) {
          const denied = this.requireScope(req, 'inference', kind)
          if (denied) return denied
          if (method !== 'GET' && kind !== 'local') return jsonResponse({ error: 'the model is switched on the CynCo PC only' }, 403)
          return await this.handleModels(req, method, pathname, kind, server)
        }

        // The system notices (engine/notices.ts). Reading is the read scope, so a paired phone sees what CynCo has
        // to say and the count on the tab. An answer is the desk page's own token on this PC only: the two checks of
        // the model switch above, in the same order. Letting a paired phone answer is the owner's to decide
        // (docs/decisions/2026-12-14-system-notices-and-build-check.md): this address check and `canAnswer` below.
        if (pathname === '/api/notices' || pathname.startsWith('/api/notices/')) {
          const denied = this.requireScope(req, 'inference', kind)
          if (denied) return denied
          if (method !== 'GET' && kind !== 'local') return jsonResponse({ error: 'a notice is answered on the CynCo PC only' }, 403)
          return await this.handleNotices(req, method, pathname, kind)
        }

        // The terminal windows on this PC and CynCo's services (windowsApi.ts, F350). Reading the list is the read
        // scope, so a paired phone sees what runs and whose each window is. Everything else is for a client on this
        // PC, on the desk page's own token: the two checks of the model switch above, in the same order. That is
        // hiding, showing or closing a window, stopping or starting a service, and the end of a service's log,
        // which is not sent off this PC. The owner's decision of 2026-12-23
        // (docs/decisions/2026-12-23-terminal-windows.md).
        if (pathname === '/api/windows' || pathname.startsWith('/api/windows/')) {
          const denied = this.requireScope(req, 'inference', kind)
          if (denied) return denied
          if (!(method === 'GET' && pathname === '/api/windows') && kind !== 'local') return jsonResponse({ error: 'windows and services are controlled on the CynCo PC only' }, 403)
          return await this.handleWindows(req, method, pathname, url, kind, server)
        }

        // The learning loop's view and controls (engine/learning). Reading is the read scope; a control (approve,
        // hold, disable, roll back, exclude) is the desk page's own token on this PC only, as a notice's answer is.
        if (pathname === '/api/learning' || pathname.startsWith('/api/learning/')) {
          const denied = this.requireScope(req, 'inference', kind)
          if (denied) return denied
          if (method !== 'GET' && kind !== 'local') return jsonResponse({ error: 'learning is controlled on the CynCo PC only' }, 403)
          return await this.handleLearning(req, method, pathname, kind)
        }

        // The pairing code and where a phone connects, for a page on this machine
        // (owner's decision of 2026-11-17, row 9). The code grants a device token
        // of inference scope and the desk page already holds the inference token,
        // so reading it there asks for nothing more; before this the owner had to
        // dig the management token out of the engine log to pair a phone. Two
        // checks, in this order: the token (so a stranger gets the same 401 as on
        // any gated route), then the address. A paired phone is known and still
        // refused: a device that could read the code could pair more devices. The
        // proxy listener is remote for every peer, so nothing there reads it.
        if (method === 'GET' && pathname === '/api/phone/code') {
          const denied = this.requireScope(req, 'inference', kind)
          if (denied) return denied
          if (kind !== 'local') return jsonResponse({ error: 'the pairing code is shown on the CynCo PC only' }, 403)
          return jsonResponse({
            code: this.pairing.code,
            lockedForMs: this.pairing.lockedForMs(),
            listeners: this.listeners(),
            proxy: this.proxyListener(),
          }, 200, { 'Cache-Control': 'no-store' })
        }

        // Phone administration (the Config tab's panel): the paired devices, a
        // new code, and revocation. Management scope for the read as well as the
        // write (the device list names every phone and when it was last seen),
        // which with the remote rule in `authenticate` makes it desk-only. The
        // code alone is the route above.
        if (pathname === '/api/phone' || pathname.startsWith('/api/phone/')) {
          const denied = this.requireScope(req, 'management', kind)
          if (denied) return denied
          return await this.handlePhoneAdmin(req, method, pathname)
        }

        // Everything else is gated, including unknown paths: a 404 that answers
        // before the token check turns the route table into public information.
        const scope: TokenScope = method === 'GET' ? 'inference' : 'management'
        const denied = this.requireScope(req, scope, kind)
        if (denied) return denied

        // GET routes
        if (method === 'GET') {
          switch (pathname) {
            case '/api/governance':
              return this.getGovernance()
            case '/api/mission':
              return await this.getMission()
            case '/api/campaign':
              return await this.getCampaign()
            case '/api/mission-history':
              return await this.getMissionHistory(url)
            case '/api/predictions':
              return this.getPredictions()
            case '/api/contracts':
              return this.getContracts()
            case '/api/params':
              return this.getParams()
            case '/api/history':
              return this.getHistory()
            case '/api/sessions':
              return this.getSessions()
            case '/api/session':
              return jsonResponse(this.getSession())
            case '/api/away':
              return jsonResponse({ runs: this.deps.getAwayRuns?.() ?? [] })
            case '/api/run':
              // `null` when the engine did not wire the dep, and it must stay
              // distinguishable from `{processing:false}`. A caller that reads
              // "not wired" as "not running" is exactly the F57 mistake with a
              // new coat of paint: it would conclude the run is over from the
              // absence of an answer.
              return jsonResponse(this.deps.getRunState?.() ?? null)
            case '/api/subsystems': {
              const recorder = (() => { try { return require('../training/trajectoryRecorder.js').getTrajectoryRecorder() } catch { return null } })()
              return jsonResponse({
                grammar: {
                  // Opt-in, matching callModel.ts (grammar is default-off until
                  // the stream translator handles server-side parsed output)
                  enabled: process.env.LOCALCODE_GRAMMAR_ENABLED === 'true',
                  provider: 'llama-cpp',
                },
                bestOfN: {
                  enabled: process.env.LOCALCODE_BEST_OF_N === 'true',
                  count: parseInt(process.env.LOCALCODE_BEST_OF_N_COUNT ?? '2', 10),
                  turnCap: parseInt(process.env.LOCALCODE_BEST_OF_N_TURN_CAP ?? '15', 10),
                },
                trajectory: {
                  enabled: process.env.LOCALCODE_TRAJECTORY_ENABLED !== 'false',
                  activeTaskId: recorder?.taskId ?? null,
                },
                varietyControl: {
                  enabled: process.env.LOCALCODE_VARIETY_CONTROL !== 'false',
                },
              })
            }
            case '/api/training': {
              try {
                const trajDir = join(cyncoHome(), 'trajectories')
                const rewDir = join(cyncoHome(), 'rewards')

                // loadSnapshots: false — this endpoint is polled and a snapshot
                // runs to 2 MB. Eligibility only needs the file to exist.
                const trajectories = loadTrajectories(trajDir, rewDir, { loadSnapshots: false })
                const stats = summarizeCorpus(trajectories)
                const readiness = evaluateReadiness(stats)
                const totalTurns = trajectories.reduce((sum, t) => sum + t.turns.length, 0)

                return jsonResponse({
                  tasks: stats.totalTasks,
                  turns: totalTurns,
                  rewards: stats.tasksWithRewards,
                  usableExamples: stats.usableExamples,
                  negativeExamples: stats.negativeExamples,
                  legacyExcluded: stats.legacyExcluded,
                  // null, not 0, when nothing was averaged — a client must not
                  // be able to render an unmeasured corpus as "0.000".
                  avgReward: stats.usableExamples > 0 ? stats.avgReward : null,
                  targetExamples: GATE_MIN_USABLE,
                  readyForSFT: readiness.ready,
                  conditions: readiness.conditions,
                  progress: Math.min(1, stats.usableExamples / GATE_MIN_USABLE),
                })
              } catch (e) {
                // Counts are null, not 0. A corpus that could not be read must
                // not render identically to an empty one — "0 usable examples"
                // would be a measurement nobody took.
                return jsonResponse({
                  error: e instanceof Error ? e.message : String(e),
                  tasks: null, turns: null, rewards: null, usableExamples: null,
                  negativeExamples: null, legacyExcluded: null, avgReward: null,
                  targetExamples: GATE_MIN_USABLE,
                  readyForSFT: false, conditions: [], progress: null,
                })
              }
            }
            case '/api/thinking/sessions': {
              return jsonResponse(ThinkingRecorder.listSessions(this.deps.sessionsDir))
            }
            case '/api/thinking/turns': {
              const sid = url.searchParams.get('session') ?? ''
              return this.getThinkingTurns(sid)
            }
            case '/api/thinking': {
              const sid = url.searchParams.get('session') ?? ''
              const turnStr = url.searchParams.get('turn') ?? ''
              const turnNum = Number(turnStr)
              if (!SESSION_ID_RE.test(sid)) return jsonResponse({ error: 'invalid session id' }, 400)
              if (!turnStr || Number.isNaN(turnNum)) return jsonResponse({ error: 'invalid turn' }, 400)
              return this.getThinkingTurn(sid, turnNum)
            }
            default: {
              // Handle parameterized routes
              if (pathname.startsWith('/api/sessions/') && pathname.endsWith('/measurements')) {
                const sid = pathname.replace('/api/sessions/', '').replace('/measurements', '')
                return this.getSessionMeasurements(sid)
              }
              if (pathname.startsWith('/api/sessions/') && pathname.endsWith('/transcript')) {
                const sid = pathname.replace('/api/sessions/', '').replace('/transcript', '')
                return this.getSessionTranscript(sid)
              }
              return jsonResponse({ error: 'Not found' }, 404)
            }
          }
        }

        // POST routes
        if (method === 'POST') {
          let body: Record<string, unknown>
          try {
            body = await req.json() as Record<string, unknown>
          } catch {
            return jsonResponse({ error: 'Invalid JSON body' }, 400)
          }

          switch (pathname) {
            case '/config/engine':
              return this.postConfigEngine(body)
            case '/config/governance':
              return this.postConfigGovernance(body)
            case '/config/tools':
              return this.postConfigTools(body)
            case '/config/system':
              return this.postConfigSystem(body)
            case '/api/brain/layer': {
              const layer = body.layer
              if (typeof layer !== 'number' || !Number.isInteger(layer) || layer < 0 || layer > 200) {
                return jsonResponse({ error: 'invalid layer' }, 400)
              }
              if (!this.deps.setBrainLayer) return jsonResponse({ error: 'no consumer' }, 503)
              this.deps.setBrainLayer(layer)
              return jsonResponse({ ok: true })
            }
            default:
              return jsonResponse({ error: 'Not found' }, 404)
          }
        }

        return jsonResponse({ error: 'Method not allowed' }, 405)
    }

    const serveOptions = {
      port,
      hostname: this._hostname,
      // No request to this server is larger than one upload. Bun answers 413
      // itself past this, whatever the route and however the body is framed
      // (a chunked body declares no length for a handler to check), so nothing
      // larger is ever buffered. Its own default is 128 MB.
      maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
      // Note: after Bun.serve() this.server.port reflects the actual bound port
      // (important when port=0 is used for OS-assigned ephemeral ports in tests).
      fetch: (req: Request, server: Server<DashboardSocketData>) => handle(req, server, false),
      websocket: {
        open: (ws: ServerWebSocket<DashboardSocketData>) => {
          // A device revoked between its handshake and this open would survive
          // the revoke loop, which only sees `clients`. Re-check the record.
          const holder = ws.data?.holder ?? null
          if (holder && holder.startsWith(DEVICE_PREFIX) && !this.tokens.devices().some(d => d.name === holder)) {
            try { ws.close(4001, 'revoked') } catch (err) { console.log('[dashboard] close of a revoked socket failed:', err) }
            return
          }
          this.clients.add(ws)
          for (const json of this.lastValues.values()) {
            try { ws.send(json) } catch (err) { console.log('[dashboard] replay send failed:', err) }
          }
          // What the turn produced while this page's last socket was down, in
          // order, before any live frame (broadcast is synchronous, so none can
          // interleave); then where the stream is now. The page settles its run
          // state only after `replay.state`, so a turn that ended meanwhile ends
          // on the page from its own message.complete.
          const missed = this.replay.since(ws.data?.cursor ?? null)
          try {
            for (const json of missed.frames) ws.send(json)
            ws.send(this.replayStateFrame('connect', { replayed: missed.frames.length, resumed: missed.known && !missed.gap, gap: missed.gap }))
          } catch (err) { console.log('[dashboard] missed-frame send failed:', err) }
          const project = this.deps.currentProject?.() ?? null
          if (project) {
            try { ws.send(JSON.stringify({ type: 'project.opened', ...project })) } catch (err) { console.log('[dashboard] project.opened on connect failed:', err) }
          }
        },
        message: (ws: ServerWebSocket<DashboardSocketData>, message: string | Buffer) => {
          // A socket already closed by a revoke (or refused at open) may still
          // have frames buffered: none of them is forwarded.
          if (!this.clients.has(ws)) return
          // A phone chatting over one long-lived socket makes no other request: its frames count as it being seen.
          if (ws.data?.holder) this.tokens.touchDevice(ws.data.holder)
          // Forward commands from dashboard chat to engine — but only the ones
          // a read-scoped browser is allowed to send. See
          // DASHBOARD_ALLOWED_SLASH above for why this list exists.
          if (!this.deps.onCommand) return
          // Answer the sender, not just this process's stdout. F32: the bridge
          // had the same shape and it cost thirteen minutes of a mission that
          // was never accepted — a client cannot tell "refused" from "still
          // thinking" unless the refusal is on the wire it is already reading.
          const refuse = (reason: string) => {
            console.warn(`[dashboard] REFUSED command frame: ${reason}`)
            try {
              ws.send(JSON.stringify({ type: 'session.error', error: `command frame refused: ${reason}` }))
            } catch (err) { console.log('[dashboard] refusal send failed:', err) }
          }
          let parsed: unknown
          try {
            parsed = JSON.parse(typeof message === 'string' ? message : message.toString())
          } catch {
            refuse('frame is not valid JSON')
            return
          }
          const refusal = dashboardCommandRefusal(parsed)
          if (refusal !== null) {
            refuse(refusal)
            return
          }
          console.log(`[dashboard] Forwarding command: ${(parsed as { type: string }).type}`)
          this.deps.onCommand(parsed)
        },
        close: (ws: ServerWebSocket<DashboardSocketData>) => {
          this.clients.delete(ws)
        },
      },
    }
    this.serveOptions = serveOptions as unknown as Record<string, unknown>
    // The same routes and socket handlers, with every client remote.
    this.proxyServeOptions = { ...serveOptions, fetch: (req: Request, server: Server<DashboardSocketData>) => handle(req, server, true) } as unknown as Record<string, unknown>

    // The caller passes `wsServer.port + 1`, and the WS bridge itself falls
    // back when its first choice is taken — so this number is a wish, not a
    // free port. It has now collided twice: once with the bridge this same
    // process had just bound, and once with the jlens sidecar on 9163 (bridge
    // pushed to 9162 by a stale listener, +1 landed on the lens). Both times
    // the constructor threw and the operator got no dashboard and no reason.
    // Step to the next free port instead, and say which one we took.
    // port 0 means "OS, pick one" — never walk that, it always succeeds.
    const candidates = port === 0 ? [0] : [port, port + 1, port + 2, port + 3]
    let lastErr: unknown = null
    for (const p of candidates) {
      try {
        this.server = Bun.serve({ ...serveOptions, port: p }) as Server<DashboardSocketData>
        if (p !== port) {
          console.log(`[dashboard] Port ${port} was taken; bound ${p} instead.`)
        }
        this._port = p
        this.bindExtras()
        return
      } catch (e) {
        lastErr = e
      }
    }
    throw lastErr
  }

  // ── Extra listeners (phone access) ──────────────────────────────

  /**
   * Bind every extra host on the port the primary ended up with — the same
   * port, never a walk of its own, so one URL serves both. A host that cannot
   * be bound now (Tailscale down, or its adapter not yet up at login) is
   * retried every 15 seconds until it binds or `stop()`; the primary is never
   * affected. Said once on failure and once on success, not every tick.
   */
  private bindExtras(): void {
    const port = this.getPort()
    let pending = false
    for (const host of this.listenHosts.slice(1)) {
      if (this.extraServers.has(host)) continue
      try {
        const srv = Bun.serve({ ...(this.serveOptions ?? {}), hostname: host, port } as Parameters<typeof Bun.serve>[0]) as Server<DashboardSocketData>
        this.extraServers.set(host, srv)
        console.log(`[dashboard] phone listener bound: http://${host}:${port}${this.extraAttempts > 0 ? ` (after ${this.extraAttempts} retries)` : ''}`)
      } catch (e) {
        pending = true
        const reason = e instanceof Error ? e.message : String(e)
        if (this.extraAttempts === 0 || this.extraAttempts % 20 === 0) {
          console.error(`[dashboard] cannot bind phone listener ${host}:${port} (${reason}) — retrying every 15 s. Is Tailscale up? Is another engine holding the port?`)
        }
      }
    }
    // The proxy listener: loopback, never any other address, on its own port.
    // The dashboard's own port is refused outright rather than left to fail to
    // bind: where a platform lets two listeners share a port, a proxy listener
    // there would answer some of the desk's requests as remote and the desk's
    // would answer some of the proxy's as the desk.
    // (0 is "OS, pick one" and can never be the same port.)
    if (this.proxyPort !== null && this.proxyPort !== 0 && this.proxyPort === port) {
      if (!this.proxyPortRefused) console.error(`[dashboard] LOCALCODE_DASHBOARD_PROXY_PORT is the dashboard's own port (${port}): no HTTPS proxy listener. Give it a port of its own.`)
      this.proxyPortRefused = true
    } else if (this.proxyPort !== null && this.proxyServer === null) {
      try {
        this.proxyServer = Bun.serve({ ...(this.proxyServeOptions ?? {}), hostname: PROXY_LISTEN_HOST, port: this.proxyPort } as Parameters<typeof Bun.serve>[0]) as Server<DashboardSocketData>
        console.log(`[dashboard] HTTPS proxy listener bound: http://${PROXY_LISTEN_HOST}:${this.proxyServer.port} (every client on it must be a paired device; point \`tailscale serve\` here, never at ${port})`)
      } catch (e) {
        pending = true
        const reason = e instanceof Error ? e.message : String(e)
        if (this.extraAttempts === 0 || this.extraAttempts % 20 === 0) {
          console.error(`[dashboard] cannot bind the HTTPS proxy listener ${PROXY_LISTEN_HOST}:${this.proxyPort} (${reason}) — retrying every 15 s. Is another process on that port?`)
        }
      }
    }
    if (pending && this.extraRetry === null) {
      this.extraRetry = setInterval(() => { this.extraAttempts++; this.bindExtras() }, 15_000)
      // A timer must never keep an engine that is otherwise done alive.
      ;(this.extraRetry as { unref?: () => void }).unref?.()
    } else if (!pending && this.extraRetry !== null) {
      clearInterval(this.extraRetry)
      this.extraRetry = null
    }
  }

  /** Every configured listener with whether it is bound right now; the primary first. */
  listeners(): { host: string; port: number; bound: boolean; primary: boolean }[] {
    const port = this.getPort()
    return this.listenHosts.map((host, i) => ({ host, port, bound: i === 0 || this.extraServers.has(host), primary: i === 0 }))
  }

  /** The HTTPS proxy's listener and whether it is bound right now; null when none is configured. */
  proxyListener(): { host: string; port: number; bound: boolean } | null {
    if (this.proxyPort === null) return null
    return { host: PROXY_LISTEN_HOST, port: this.proxyServer?.port ?? this.proxyPort, bound: this.proxyServer !== null }
  }

  /** The code a new phone must type right now (main.ts prints it at startup). */
  pairingCode(): string {
    return this.pairing.code
  }

  /** The peer address of a request: the test seam, else Bun's `server.requestIP`; unknown is null, which classifies as remote. */
  private peerAddress(req: Request, server: unknown): string | null {
    if (this.deps.remoteAddress) return this.deps.remoteAddress(req)
    try {
      const ip = (server as { requestIP?: (r: Request) => { address: string } | null }).requestIP?.(req)
      return ip?.address ?? null
    } catch (e) {
      console.log(`[dashboard] requestIP failed: ${e instanceof Error ? e.message : String(e)}`)
      return null
    }
  }

  // ── Pairing routes ─────────────────────────────────────────────

  private async handlePairing(req: Request, method: string, pathname: string, url: URL, peer: string | null): Promise<Response> {
    const noStore = { 'Cache-Control': 'no-store' }
    if (method === 'GET' && pathname === '/pair') {
      const lockedFor = this.pairing.lockedForMs()
      return htmlResponse(pairingPage({ locked: lockedFor > 0, retryAfterMs: lockedFor, revoked: url.searchParams.get('revoked') === '1' }), 200, { ...noStore, ...NO_FRAMING })
    }
    if (method === 'POST' && pathname === '/api/pair') {
      // No bearer token of its own, so the browser's ambient state is all a
      // hostile page could lean on: an Origin that is not this origin is
      // refused, and so is a "simple" body type that would skip the preflight
      // the OPTIONS branch answers without a grant.
      const badOrigin = originMismatch(req.headers.get('origin'), req.headers.get('host'))
      if (badOrigin) {
        console.warn(`[dashboard] refused POST /api/pair from ${peer ?? 'unknown'}: ${badOrigin}`)
        return jsonResponse({ error: 'origin refused' }, 403)
      }
      if (!/^application\/json/i.test(req.headers.get('content-type') ?? '')) {
        return jsonResponse({ error: 'application/json required' }, 415)
      }
      const body = (await this.jsonBody(req)) as { code?: unknown; label?: unknown }
      // A full device list is refused before the code is spent on nothing.
      if (this.tokens.devices().length >= MAX_DEVICES) {
        return jsonResponse({ error: `too many paired devices (${MAX_DEVICES}) — revoke one under Config → Phone access first` }, 429, noStore)
      }
      const attempt = this.pairing.attempt(body.code)
      if (!attempt.ok) {
        const minutes = Math.max(1, Math.ceil(attempt.retryAfterMs / 60_000))
        console.warn(`[dashboard] pairing refused from ${peer ?? 'unknown'}: ${attempt.reason}${attempt.reason === 'wrong' ? ` (${attempt.attemptsLeft} attempts left)` : ''}`)
        return attempt.reason === 'locked'
          ? jsonResponse({ error: `too many wrong codes — pairing is closed for about ${minutes} minute${minutes === 1 ? '' : 's'}`, retryAfterMs: attempt.retryAfterMs }, 429, noStore)
          : jsonResponse({ error: `wrong code (${attempt.attemptsLeft} attempt${attempt.attemptsLeft === 1 ? '' : 's'} left)`, attemptsLeft: attempt.attemptsLeft }, 401, noStore)
      }
      let record
      try {
        record = this.tokens.addDevice(typeof body.label === 'string' ? body.label : '')
      } catch (e) {
        console.error(`[dashboard] device could not be saved: ${e instanceof Error ? e.message : String(e)}`)
        return jsonResponse({ error: 'the engine could not save the pairing — see its log' }, 503, noStore)
      }
      console.log(`[dashboard] paired ${record.name} ("${record.label}") from ${peer ?? 'unknown'}`)
      return jsonResponse({ ok: true, name: record.name, token: record.secret }, 200, noStore)
    }
    return jsonResponse({ error: 'Method not allowed' }, 405)
  }

  // ── Phone administration (management scope, which the remote rule keeps on the desk) ──

  private async handlePhoneAdmin(req: Request, method: string, pathname: string): Promise<Response> {
    if (method === 'GET' && pathname === '/api/phone') {
      // An idle device does not wait for its own return to be forgotten: the desk looking is enough.
      this.expireIdleDevices()
      return jsonResponse({
        code: this.pairing.code,
        lockedForMs: this.pairing.lockedForMs(),
        listeners: this.listeners(),
        proxy: this.proxyListener(),
        devices: this.tokens.devices(),
        lastRemoteRequestAt: this.lastRemoteRequestAt,
        maxDevices: MAX_DEVICES,
        idleExpiryDays: DEVICE_IDLE_EXPIRY_MS / 86_400_000,
      }, 200, { 'Cache-Control': 'no-store' })
    }
    if (method === 'POST' && pathname === '/api/phone/revoke-all') {
      // Same order as a single revoke: memory, then the file, and the sockets
      // close whatever the file did. The pairing code goes too — "revoke all"
      // is what the owner presses when they do not know what got out.
      const names = this.tokens.devices().map(d => d.name)
      let persistError: string | null = null
      try {
        this.tokens.revokeAllDevices()
      } catch (e) {
        persistError = e instanceof Error ? e.message : String(e)
      }
      const closed = this.closeDeviceSockets(names)
      if (names.length > 0) this.pairing.rotate('asked')
      if (persistError !== null) {
        console.error(`[dashboard] ${names.length} device(s) revoked in memory, ${closed} socket(s) closed, but tokens.json could not be rewritten: ${persistError}`)
        return jsonResponse({ ok: false, revoked: names.length, closed, error: `revoked for now, but tokens.json could not be rewritten (${persistError}) — retry; until a write succeeds the devices return at the next engine start` }, 503)
      }
      console.log(`[dashboard] all devices revoked: ${names.length} record(s), ${closed} socket(s) closed`)
      return jsonResponse({ ok: true, revoked: names.length, closed })
    }
    if (method === 'POST' && pathname === '/api/phone/rotate') {
      return jsonResponse({ ok: true, code: this.pairing.rotate('asked') }, 200, { 'Cache-Control': 'no-store' })
    }
    if (method === 'POST' && pathname === '/api/phone/revoke') {
      const body = (await this.jsonBody(req)) as { name?: unknown }
      const name = typeof body.name === 'string' ? body.name : ''
      if (!DEVICE_NAME_RE.test(name)) return jsonResponse({ error: 'name must be a paired device (device-xxxxxxxx)' }, 400)
      // The record leaves memory first (the device is refused from now on
      // whatever happens to the file), then the file is rewritten. A write
      // that fails must not stop the sockets from closing, and must be said:
      // until a write succeeds, the device would be back at the next start.
      let removed = false
      let persistError: string | null = null
      try {
        removed = this.tokens.revokeDevice(name)
      } catch (e) {
        removed = true
        persistError = e instanceof Error ? e.message : String(e)
      }
      const closed = this.closeDeviceSockets([name])
      if (persistError !== null) {
        console.error(`[dashboard] device ${name} revoked in memory, ${closed} socket(s) closed, but tokens.json could not be rewritten: ${persistError}`)
        return jsonResponse({ ok: false, closed, error: `revoked for now, but tokens.json could not be rewritten (${persistError}) — retry; until a write succeeds the device returns at the next engine start` }, 503)
      }
      console.log(`[dashboard] device ${name} ${removed ? 'revoked' : 'was not paired'}; ${closed} socket(s) closed`)
      return jsonResponse({ ok: removed, closed }, removed ? 200 : 404)
    }
    return jsonResponse({ error: 'Not found' }, 404)
  }

  /** Close every open socket held by one of `names` with 4001 (the page then drops its token and goes to /pair); how many closed. */
  private closeDeviceSockets(names: string[]): number {
    let closed = 0
    for (const ws of [...this.clients]) {
      const holder = ws.data?.holder
      if (!holder || !names.includes(holder)) continue
      this.clients.delete(ws)
      try { ws.close(4001, 'revoked'); closed++ } catch (err) { console.log('[dashboard] close of a revoked socket failed:', err) }
    }
    return closed
  }

  /** Forget the devices idle past `DEVICE_IDLE_EXPIRY_MS` (`TokenSet.expireIdleDevices`) and close what they still hold open. */
  private expireIdleDevices(): void {
    const gone = this.tokens.expireIdleDevices()
    if (gone.length === 0) return
    const closed = this.closeDeviceSockets(gone)
    console.log(`[dashboard] ${gone.join(', ')} expired after ${DEVICE_IDLE_EXPIRY_MS / 86_400_000} days unseen; ${closed} socket(s) closed`)
  }

  // ── Authorization ───────────────────────────────────────────────

  /**
   * Null when the caller holds `scope`, otherwise the refusal to return.
   *
   * 401 and 403 are different answers and must not render identically: 401 says
   * "I do not know who you are", 403 says "I do, and you may not do this". The
   * second is the one that matters here — the inference token is handed to a
   * browser page in its own HTML, so it is the secret most likely to escape, and
   * it must not carry configuration rights with it.
   *
   * `allowQueryToken` exists for /ws alone. Query strings reach access logs,
   * shell history and Referer headers, so nothing that can use a header is
   * permitted to use the query string instead.
   */
  private requireScope(
    req: Request,
    scope: TokenScope,
    kind: ClientKind,
    opts: { allowQueryToken?: boolean } = {},
  ): Response | null {
    const auth = this.authenticate(req, scope, kind, opts)
    return auth.ok ? null : auth.response
  }

  /**
   * Who presented the token, when it opens `scope` from `kind`.
   *
   * Off this machine only a paired device's record may authenticate. The
   * shared `dashboard` secret sits in every desk tab's page and the `admin`
   * secret in the startup log; neither was ever meant to cross the network,
   * and refusing them here (as unknown — 401, not 403) is what makes
   * management desk-only by construction rather than route by route.
   */
  private authenticate(
    req: Request,
    scope: TokenScope,
    kind: ClientKind,
    { allowQueryToken = false }: { allowQueryToken?: boolean } = {},
  ): { ok: true; holder: string } | { ok: false; response: Response } {
    const authz = req.headers.get('authorization') ?? ''
    let presented = authz.startsWith('Bearer ') ? authz.slice(7) : null
    if (presented === null && allowQueryToken) {
      presented = new URL(req.url).searchParams.get('token')
    }

    if (presented === null) return { ok: false, response: jsonResponse({ error: 'token required' }, 401) }
    // Before the lookup, so a device idle past its expiry is unknown to this very request.
    this.expireIdleDevices()
    const holder = this.tokens.holderOf(presented)
    if (holder === null) return { ok: false, response: jsonResponse({ error: 'token required' }, 401) }
    if (kind === 'remote' && !DEVICE_NAME_RE.test(holder.name)) {
      return { ok: false, response: jsonResponse({ error: 'token required' }, 401) }
    }
    // Seen, whatever it asked for: a 403 below is still the device being in use.
    this.tokens.touchDevice(holder.name)
    if (holder.scopes.includes(scope)) return { ok: true, holder: holder.name }
    // A real token lacking the scope is told so; anything else is not
    // acknowledged as a token at all.
    return { ok: false, response: jsonResponse({ error: `scope '${scope}' required` }, 403) }
  }

  // ── Projects mode routes (Task 8) ────────────────────────────────

  /** Every path segment, percent-decoded; `null` on a malformed escape
   *  (`decodeURIComponent` throws `URIError`) rather than letting that
   *  exception reach Bun's handler and answer a generic 500. */
  private decodePathParts(pathname: string): string[] | null {
    const raw = pathname.split('/').filter(Boolean)
    const out: string[] = []
    for (const p of raw) {
      try { out.push(decodeURIComponent(p)) } catch (e) {
        console.log(`[dashboard] bad path encoding in ${pathname}: ${e instanceof Error ? e.message : String(e)}`)
        return null
      }
    }
    return out
  }

  private async handleProjects(req: Request, method: string, pathname: string, url: URL): Promise<Response> {
    const d = this.deps.projects
    if (!d) return jsonResponse({ error: 'projects are not configured' }, 503)
    const send = (r: { status: number; body: unknown }) => jsonResponse(r.body, r.status)
    const q = url.searchParams

    // A sibling of /api/projects, not a prefix of it — handled for every
    // method BEFORE the /api/projects table below, or a non-GET here (PUT,
    // DELETE, …) fell through into "parts.length === 2" and created a
    // project instead of being refused.
    if (pathname === '/api/project-search') {
      if (method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405)
      return send(await searchApi(d, null, q.get('q') ?? '', q.get('kinds'), q.get('limit')))
    }

    const parts = this.decodePathParts(pathname) // ['api','projects',slug?,area?,name?,verb?]
    if (!parts) return jsonResponse({ error: 'bad path encoding' }, 400)

    if (parts.length === 2) {
      if (method === 'GET') return send(listProjects(d))
      if (method === 'POST') return send(await createProjectApi(d, await this.jsonBody(req)))
      return jsonResponse({ error: 'Method not allowed' }, 405)
    }

    // The slug is validated the instant it is known, before any api.ts call
    // or filesystem join sees it — `../x` or `..\x` (decoded from `..%2Fx` /
    // `..%5Cx`) must never resolve outside the projects home. `projectDir`/
    // `readProject` in layout.ts refuse the same pattern as a second layer
    // for every api.ts function, including one called directly.
    const slug = parts[2]
    if (!SLUG_RE.test(slug)) return jsonResponse({ error: 'bad slug' }, 400)

    if (parts.length === 3) {
      if (method === 'GET') return send(getProjectApi(d, slug))
      if (method === 'PATCH') return send(await patchProjectApi(d, slug, await this.jsonBody(req)))
      return jsonResponse({ error: 'Method not allowed' }, 405)
    }

    const area = parts[3]
    const name = parts[4] ?? null
    const verb = parts[5] ?? null

    if (area === 'search') {
      if (parts.length !== 4) return jsonResponse({ error: 'Not found' }, 404)
      if (method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405)
      return send(await searchApi(d, slug, q.get('q') ?? '', q.get('kinds'), q.get('limit')))
    }

    if (area === 'rescan') {
      if (parts.length !== 4) return jsonResponse({ error: 'Not found' }, 404)
      if (method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)
      return send(await rescanApi(d, slug))
    }

    if (area === 'knowledge') {
      if (parts.length === 4) {
        if (method === 'GET') return send(listKnowledgeApi(d, slug))
        if (method === 'POST') {
          const len = Number(req.headers.get('content-length') ?? 0)
          if (len > UPLOAD_MAX_BYTES) return jsonResponse({ error: `file is larger than ${UPLOAD_MAX_BYTES} bytes` }, 413)
          const ct = req.headers.get('content-type') ?? ''
          if (ct.startsWith('multipart/form-data')) {
            let form: FormData
            try {
              form = await req.formData()
            } catch (e) {
              console.log(`[dashboard] malformed multipart body for ${slug}: ${e instanceof Error ? e.message : String(e)}`)
              return jsonResponse({ error: 'malformed multipart body' }, 400)
            }
            const file = form.get('file')
            if (!(file instanceof File)) return jsonResponse({ error: 'multipart field "file" is required' }, 400)
            return send(await addKnowledgeApi(d, slug, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }))
          }
          const body = await this.jsonBody(req) as Record<string, unknown>
          return send(await addKnowledgeApi(d, slug, { name: String(body.name ?? ''), text: typeof body.text === 'string' ? body.text : '' }))
        }
        return jsonResponse({ error: 'Method not allowed' }, 405)
      }
      if (parts.length === 5) {
        if (method === 'DELETE') return send(await removeKnowledgeApi(d, slug, name!))
        return jsonResponse({ error: 'Method not allowed' }, 405)
      }
      return jsonResponse({ error: 'Not found' }, 404)
    }

    if (area === 'artifacts') {
      if (parts.length === 4) {
        if (method === 'GET') return send(listArtifactsApi(d, slug))
        return jsonResponse({ error: 'Method not allowed' }, 405)
      }
      if (parts.length === 6 && verb === 'promote') {
        if (method === 'POST') return send(await promoteArtifactApi(d, slug, name!))
        return jsonResponse({ error: 'Method not allowed' }, 405)
      }
      return jsonResponse({ error: 'Not found' }, 404)
    }

    // The 3D view's parts (engine/print3d/partsApi.ts): which statement of a design made which faces of a built
    // model, and one statement switched off or back on by the owner's click, with the model built again. The same
    // inference gate as every project route: it changes one file of the project, as a chat turn does.
    if (area === 'models') {
      if (parts.length !== 5) return jsonResponse({ error: 'Not found' }, 404)
      if (name === 'parts') {
        if (method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405)
        return send(modelPartsApi(d, slug, q.get('model')))
      }
      if (name === 'part') {
        if (method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)
        return send(await switchPartApi(d, slug, await this.jsonBody(req)))
      }
      // The 3D view's Apply (the owner's staged edits, sent to the chat as one turn) and its Undo (editsApi.ts).
      if (name === 'edits') {
        if (method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)
        return send(await applyEditsApi(d, slug, await this.jsonBody(req)))
      }
      if (name === 'undo-edits') {
        if (method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)
        return send(await undoEditsApi(d, slug, await this.jsonBody(req)))
      }
      return jsonResponse({ error: 'Not found' }, 404)
    }

    // The inbox (engine/projects/inbox.ts): drafts of work done while nobody
    // was in the chat. List, read one, accept it into artifacts, discard it.
    // The name is checked by the handlers (`draftName`: one segment, not
    // hidden, not index.json) before any path is joined.
    if (area === 'inbox') {
      if (parts.length === 4) {
        if (method === 'GET') return send(listInboxApi(d, slug))
        return jsonResponse({ error: 'Method not allowed' }, 405)
      }
      if (parts.length === 5) {
        if (method === 'GET') return send(getDraftApi(d, slug, name!))
        if (method === 'DELETE') return send(discardDraftApi(d, slug, name!))
        return jsonResponse({ error: 'Method not allowed' }, 405)
      }
      if (parts.length === 6 && verb === 'accept') {
        if (method === 'POST') return send(await acceptDraftApi(d, slug, name!))
        return jsonResponse({ error: 'Method not allowed' }, 405)
      }
      return jsonResponse({ error: 'Not found' }, 404)
    }

    // A generated picture or its public record (F174): `<32 hex>.png|json`
    // only, checked by `servedImage` after decoding, so `..%2f`, `%00` or any
    // other name never reaches a path join. Same inference gate as every
    // project route; the page fetches with the header and shows a blob URL.
    if (area === 'images') {
      if (parts.length !== 5) return jsonResponse({ error: 'Not found' }, 404)
      if (method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405)
      try {
        return imageResponse(servedImage(d.home, slug, name!))
      } catch (e) {
        console.log(`[dashboard] serving images/${name!.slice(0, 80)} in ${slug} failed: ${e instanceof Error ? e.message : String(e)}`)
        return jsonResponse({ error: 'the picture could not be read' }, 500)
      }
    }

    // An image file the model wrote into the project, by its relative path
    // (an Image whose src is a path). The decoded segments are joined and
    // checked by `servedProjectFile` against the validator's own rule, so
    // `..%2f`, `%5c`, `%00` or a dot-leading segment never reaches a path
    // join, and the file must really be inside the project. Same gate; the
    // page fetches with the header into an <img>, never cached.
    if (area === 'files') {
      if (parts.length < 5) return jsonResponse({ error: 'Not found' }, 404)
      if (method !== 'GET') return jsonResponse({ error: 'Method not allowed' }, 405)
      const path = parts.slice(4).join('/')
      try {
        return fileResponse(servedProjectFile(d.home, slug, path))
      } catch (e) {
        console.log(`[dashboard] serving file ${path.slice(0, 80)} in ${slug} failed: ${e instanceof Error ? e.message : String(e)}`)
        return jsonResponse({ error: 'the file could not be read' }, 500)
      }
    }

    if (area === 'chats') {
      if (parts.length === 4) {
        if (method === 'GET') return send(listChatsApi(d, slug))
        return jsonResponse({ error: 'Method not allowed' }, 405)
      }
      if (parts.length === 5) {
        if (method === 'GET') return send(getChatApi(d, slug, name!))
        if (method === 'PATCH') return send(await renameChatApi(d, slug, name!, await this.jsonBody(req)))
        return jsonResponse({ error: 'Method not allowed' }, 405)
      }
      return jsonResponse({ error: 'Not found' }, 404)
    }

    return jsonResponse({ error: 'Not found' }, 404)
  }

  private async handleMissions(req: Request, method: string, pathname: string): Promise<Response> {
    const m = this.deps.missions
    if (pathname === '/api/missions' && method === 'GET') {
      return jsonResponse(m ? readMissionsView(m) : { paused: { paused: false }, missions: [] })
    }
    const trig = /^\/api\/missions\/([^/]+)\/triggers\/([^/]+)$/.exec(pathname)
    if (trig && method === 'PUT') {
      if (!m) return jsonResponse({ error: 'missions not wired' }, 503)
      let ids: [string, string]
      try { ids = [decodeURIComponent(trig[1]), decodeURIComponent(trig[2])] } catch { return jsonResponse({ error: 'invalid id' }, 400) }
      const r = patchTrigger(m, ids[0], ids[1], await this.jsonBody(req))
      return jsonResponse(r.json, r.status)
    }
    if (pathname === '/api/daemon/pause' && method === 'POST') {
      if (!m) return jsonResponse({ error: 'missions not wired' }, 503)
      const body = (await this.jsonBody(req)) as { paused?: unknown }
      if (typeof body?.paused !== 'boolean') return jsonResponse({ error: 'paused must be a boolean' }, 400)
      return jsonResponse(setPaused(m, body.paused))
    }
    return jsonResponse({ error: 'Not found' }, 404)
  }

  // ── The owner's local-LLM apps (read: inference; the switch: management, desk-only) ──

  private async handleApps(req: Request, method: string, pathname: string): Promise<Response> {
    const a = this.deps.apps
    if (pathname === '/api/apps' && method === 'GET') {
      return jsonResponse(a ? await readAppsView(a) : { apps: [], port: 0, ollama: null })
    }
    const one = /^\/api\/apps\/([^/]+)$/.exec(pathname)
    if (one && method === 'PUT') {
      if (!a) return jsonResponse({ error: 'apps not wired' }, 503)
      let id: string
      try { id = decodeURIComponent(one[1]) } catch (e) {
        console.log(`[dashboard] apps: an id that is not valid URL encoding (${e instanceof Error ? e.message : String(e)})`)
        return jsonResponse({ error: 'invalid id' }, 400)
      }
      const r = await setAppManagedApi(a, id, await this.jsonBody(req))
      return jsonResponse(r.json, r.status)
    }
    return jsonResponse({ error: 'Not found' }, 404)
  }

  // ── The model list and the model switch (both at the read scope; the switch for a client on this PC only) ──

  private async handleModels(req: Request, method: string, pathname: string, kind: ClientKind, server: Server<DashboardSocketData>): Promise<Response> {
    const m = this.deps.models
    if (pathname === '/api/models' && method === 'GET') {
      if (!m) {
        return jsonResponse({ available: false, why: "this engine runs on a provider whose model server is not CynCo's to restart; its model is the profile's, read when the engine starts", serving: null, rows: [], unprofiled: [], canSwitch: false })
      }
      // `canSwitch` is for the page's layout only: off this PC the switch below is refused whatever is sent.
      return jsonResponse({ available: true, ...m.view(), canSwitch: kind === 'local', ...(m.adapters ? { adapters: m.adapters.status() } : {}) })
    }
    if (pathname === '/api/models/switch' && method === 'POST') {
      if (!m) return jsonResponse({ error: 'model switching is not available on this engine' }, 503)
      const body = await this.jsonBody(req) as { profile?: unknown } | null
      const profile = body?.profile
      if (typeof profile !== 'string' || !PROFILE_NAME_RE.test(profile)) return jsonResponse({ error: 'profile must be the name of a profile' }, 400)
      // A switch waits for a model to load, which is longer than the ten idle seconds Bun gives a request.
      ;(server as { timeout?: (r: Request, seconds: number) => void }).timeout?.(req, 0)
      // 200 for a refusal too: the request was understood, and `ok` and `message` say what happened.
      try {
        return jsonResponse(await m.switchTo(profile))
      } catch (e) {
        // A switch answers every outcome it knows as a refusal or a failure; anything thrown past that is a defect, and the page is still told what.
        const message = e instanceof Error ? e.message : String(e)
        console.error(`[dashboard] model switch to ${profile} threw: ${message}`)
        return jsonResponse({ error: `the switch failed inside the engine: ${message}` }, 500)
      }
    }
    return jsonResponse({ error: 'Not found' }, 404)
  }

  // ── The system notices (both at the read scope; an answer from a client on this PC only) ──

  private async handleNotices(req: Request, method: string, pathname: string, kind: ClientKind): Promise<Response> {
    const n = this.deps.notices
    // `canAnswer` is for the page's layout only: off this PC an answer is refused whatever is sent.
    const view = () => jsonResponse({ canAnswer: !!n && kind === 'local', ...(n ? listNotices(n.home) : { notices: [], open: 0, olderClosed: 0, errors: [] }) })
    if (pathname === '/api/notices' && method === 'GET') return view()
    const one = /^\/api\/notices\/([^/]+)\/answer$/.exec(pathname)
    if (one && method === 'POST') {
      if (!n) return jsonResponse({ error: 'notices not wired' }, 503)
      // Looked up among the ids in the folder, so an encoded name that is none of them is simply not found.
      const body = await this.jsonBody(req) as { answer?: unknown; at?: unknown } | null
      const r = answerNotice(n.home, one[1]!, { answer: body?.answer, at: body?.at })
      if (!r.ok) return jsonResponse({ error: r.error }, r.status)
      console.log(`[dashboard] notice ${one[1]} answered: ${String(body?.answer)}`)
      return view()
    }
    return jsonResponse({ error: 'Not found' }, 404)
  }

  // ── The terminal windows and CynCo's services (the list at the read scope; every button from this PC only) ──

  private async handleWindows(req: Request, method: string, pathname: string, url: URL, kind: ClientKind, server: Server<DashboardSocketData>): Promise<Response> {
    const w = this.deps.windows
    const noStore = { 'Cache-Control': 'no-store' }
    // A reading runs two scripts, and a stop waits for a service to say goodbye: longer than the ten idle seconds Bun gives a request.
    const unhurried = () => (server as { timeout?: (r: Request, seconds: number) => void }).timeout?.(req, 0)
    if (pathname === '/api/windows' && method === 'GET') {
      if (!w) return jsonResponse({ takenAt: null, canControl: false, controlNote: null, services: [], windows: [], background: [], unreadable: [], errors: ['this engine did not wire the reading of windows and services'] }, 200, noStore)
      unhurried()
      // `canControl` is for the page's layout only: off this PC every button is refused whatever is sent.
      return jsonResponse(await readWindowsView(w, kind === 'local'), 200, noStore)
    }
    if (!w) return jsonResponse({ error: 'windows not wired' }, 503)
    if (pathname === '/api/windows/log' && method === 'GET') {
      unhurried()
      const r = await serviceLogApi(w, url.searchParams.get('service'))
      return jsonResponse(r.json, r.status, noStore)
    }
    if (pathname === '/api/windows/act' && method === 'POST') {
      unhurried()
      const r = await actOnWindowApi(w, await this.jsonBody(req))
      return jsonResponse(r.json, r.status, noStore)
    }
    if (pathname === '/api/windows/service' && method === 'POST') {
      unhurried()
      const r = await actOnServiceApi(w, await this.jsonBody(req))
      return jsonResponse(r.json, r.status, noStore)
    }
    return jsonResponse({ error: 'Not found' }, 404)
  }

  // ── The learning loop (the read scope; a control from a client on this PC only) ──

  private async handleLearning(req: Request, method: string, pathname: string, kind: ClientKind): Promise<Response> {
    const l = this.deps.learning
    const env = l?.env ?? process.env
    // Why no control is taken now, or null: asked at every request, and a gate that cannot be read holds.
    const heldNow = (): string | null => {
      try { return l?.heldBy?.() ?? null } catch (e) { console.error(`[dashboard] the learning controls' gate could not be read: ${e instanceof Error ? e.message : e}`); return 'whether contained work is running cannot be read' }
    }
    // `canControl` and `held` are for the page's layout only (the desk's page: a remote client is told neither run
    // ids nor reasons): off this PC, and while held, a control is refused whatever is sent.
    const view = () => {
      if (!l) return { available: false, canControl: false, held: null }
      const held = kind === 'local' ? heldNow() : null
      return { available: true, canControl: kind === 'local' && !held, held, ...learningView(l.home, env) }
    }
    if (pathname === '/api/learning' && method === 'GET') return jsonResponse(view())
    if (pathname === '/api/learning/control' && method === 'POST') {
      if (!l) return jsonResponse({ error: 'learning is not wired on this engine' }, 503)
      const held = heldNow()
      if (held) return jsonResponse({ error: `no learning control is taken now: ${held}` }, 409)
      const body = await this.jsonBody(req) as ControlBody | null
      const r = learningControl(body ?? {}, { home: l.home, env, now: Date.now() })
      if ('bad' in r) return jsonResponse({ error: r.bad }, 400)
      console.log(`[dashboard] learning control ${String(body?.action)}: ${r.ok ? 'done' : 'refused'}`)
      return jsonResponse({ ok: r.ok, message: r.message, view: view() })
    }
    return jsonResponse({ error: 'Not found' }, 404)
  }

  // ── An app asks for the model (F332) ──

  /** Does the request carry the apps' key. A key that is not there, or not a key CynCo made, matches nothing. */
  private presentsAppsKey(req: Request): boolean {
    const held = this.deps.appsModelKey?.() ?? null
    const authz = req.headers.get('authorization') ?? ''
    if (!held || !authz.startsWith('Bearer ')) return false
    const given = Buffer.from(authz.slice(7))
    const expected = Buffer.from(held)
    // The length of a key is not the part worth hiding, and timingSafeEqual throws on a length mismatch.
    return given.length === expected.length && timingSafeEqual(given, expected)
  }

  private async handleModelLoad(req: Request, server: Server<DashboardSocketData>): Promise<Response> {
    const load = this.deps.models?.load
    if (!load) return jsonResponse({ error: 'this engine has no model of its own to load' }, 503)
    // A load is longer than the ten idle seconds Bun gives a request.
    ;(server as { timeout?: (r: Request, seconds: number) => void }).timeout?.(req, 0)
    // 200 for a refusal too, as for a switch: the request was understood, and `ok` and `message` say what happened.
    try {
      return jsonResponse(await load())
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      console.error(`[dashboard] a model load asked for by an app threw: ${message}`)
      return jsonResponse({ error: `the load failed inside the engine: ${message}` }, 500)
    }
  }

  /**
   * The two adapter routes, past their gate. Discovery asks what the engine already knows. A request is read only when
   * it declares a JSON body within the route's cap, and is answered in the contract's words: a receipt, or
   * `{ v: 1, error: { code } }` with the code's status.
   */
  private async handleAdapterRoute(req: Request, pathname: string, server: Server<DashboardSocketData>): Promise<Response> {
    const a = this.deps.models?.adapters
    if (pathname === '/api/models/adapters') {
      return jsonResponse(a ? a.discover() : { v: 1, state: 'disabled', generation: null, baseId: null, adapters: [] })
    }
    const invalid = () => jsonResponse({ v: 1, error: { code: 'invalid_request' } }, 400)
    if (!a) return jsonResponse({ v: 1, error: { code: 'not_ready' } }, 503)
    if (!/^application\/json(\s*;|$)/i.test(req.headers.get('content-type') ?? '')) return invalid()
    const declared = Number(req.headers.get('content-length') ?? NaN)
    if (!Number.isInteger(declared) || declared > ADAPTER_CHAT_MAX_BYTES) return invalid()
    const text = await req.text()
    if (Buffer.byteLength(text) > ADAPTER_CHAT_MAX_BYTES) return invalid()
    let raw: unknown
    try { raw = JSON.parse(text) } catch { return invalid() }
    // A completion takes longer than the ten idle seconds Bun gives a request; the route has its own deadline.
    ;(server as { timeout?: (r: Request, seconds: number) => void }).timeout?.(req, 0)
    const answer = await a.chat(raw, req.signal)
    return jsonResponse(answer.body, answer.status)
  }

  private async jsonBody(req: Request): Promise<unknown> {
    try { return await req.json() } catch (e) { console.log(`[dashboard] invalid JSON body: ${e instanceof Error ? e.message : String(e)}`); return {} }
  }

  // ── GET Handlers ────────────────────────────────────────────────

  /**
   * The page, with the inference token injected at request time.
   *
   * Injected rather than baked in at startup so the served copy always matches
   * the current token file, and rather than fetched by the page from an endpoint
   * — an endpoint handing out tokens to anyone who asks is the hole this closes.
   */
  private serveIndex({ token, remote }: { token: string | null; remote: boolean }): Response {
    const inject = `<script>
window.__CYNCO_TOKEN = ${JSON.stringify(token)};
window.__CYNCO_REMOTE = ${remote ? 'true' : 'false'};
window.__CYNCO_WAKE_URL = ${scriptLiteral(remote && this.wake ? this.wake.url : null)};
(function () {
  // Off this machine the page carries no secret: the device token the browser
  // stored when it paired is read here, and a browser that holds none is sent
  // to pair. A token the engine no longer knows (revoked) is dropped on the
  // first 401 and the browser is sent to pair again.
  // One navigation at a time: once this page is leaving for /pair, nothing
  // else may redirect it again (a never-paired phone used to land on
  // "no longer paired") and no request goes out with no token.
  var leaving = false;
  function unpaired() {
    if (leaving) return;
    leaving = true;
    try { localStorage.removeItem(${JSON.stringify(DEVICE_TOKEN_STORAGE_KEY)}); } catch (e) { console.log('[cynco] storage unavailable; nothing to drop'); }
    location.replace('/pair?revoked=1');
  }
  if (window.__CYNCO_REMOTE) {
    var stored = null;
    try { stored = localStorage.getItem(${JSON.stringify(DEVICE_TOKEN_STORAGE_KEY)}); } catch (e) { stored = null; }
    if (!stored) { leaving = true; location.replace('/pair'); }
    window.__CYNCO_TOKEN = stored;
  }
  var raw = window.fetch;
  function sameOrigin(input) {
    // A relative URL, or an absolute one naming this origin. Anything else is a
    // third party and must not receive our token.
    var u = typeof input === 'string' ? input : (input && input.url) || '';
    return u.indexOf('//') === -1 || u.indexOf(location.origin) === 0;
  }
  function withAuth(init, input, secret) {
    init = Object.assign({}, init);
    var h = new Headers(init.headers || (input && input.headers) || {});
    h.set('Authorization', 'Bearer ' + secret);
    init.headers = h;
    return init;
  }
  window.fetch = function (input, init) {
    if (!sameOrigin(input)) return raw(input, init);
    if (leaving) return Promise.reject(new Error('leaving the page to pair'));
    return raw(input, withAuth(init, input, window.__CYNCO_TOKEN)).then(function (res) {
      // A phone never holds the management token and is never asked for it:
      // the engine refuses management from off this machine whatever is
      // presented, so the prompt below would only collect the secret into a
      // device that cannot use it.
      if (window.__CYNCO_REMOTE) { if (res.status === 401) unpaired(); return res; }
      // 403 means the route wants the management scope, which is never handed to
      // a page: the engine prints it once at startup and it is pasted by hand.
      // Held in sessionStorage so one paste covers a sitting and none survives
      // the tab closing.
      if (res.status !== 403) return res;
      var t = sessionStorage.getItem('cynco_management_token');
      if (!t) {
        t = window.prompt('Management token (printed by the engine at startup):');
        if (!t) return res;
        t = t.trim();
        sessionStorage.setItem('cynco_management_token', t);
      }
      return raw(input, withAuth(init, input, t)).then(function (retry) {
        // A stored token that is still refused is the wrong one. Drop it so the
        // next attempt asks again rather than failing silently forever.
        if (retry.status === 403) sessionStorage.removeItem('cynco_management_token');
        return retry;
      });
    });
  };
})();
</script>`
    // Before any other script so no call site can run unauthenticated. If the
    // page has no <head>, prepending still puts it first.
    const body = this.indexHtml.includes('<head>')
      ? this.indexHtml.replace('<head>', () => `<head>${inject}`)
      : inject + this.indexHtml
    return htmlResponse(body, 200, remote ? { 'Cache-Control': 'no-store', ...NO_FRAMING } : { ...NO_FRAMING })
  }

  private getGovernance(): Response {
    const report = this.deps.getGovernanceReport?.() ?? null
    return jsonResponse(report)
  }

  /**
   * GET /api/session — the live conversation in one read, so a reloaded page
   * seeds its Governance tab and project strip instead of showing `Turns: 0`
   * and `0 / 0 tokens` until the next event (projects-fix-1 D). The session
   * info's own fields (tier, projectPath) ride along unchanged. Every fact the
   * engine did not wire is null, never a made-up 0 (F16): `contextUsed` is null
   * until a turn has been measured.
   */
  private getSession(): SessionSnapshot {
    const info = this.deps.getSessionInfo?.() ?? null
    const run = this.deps.getRunState?.() ?? null
    const counters = this.deps.getSessionCounters?.() ?? null
    return {
      ...(info ?? {}),
      model: info?.model ?? null,
      contextLength: info?.contextLength ?? null,
      processing: run ? run.processing : null,
      toolCalls: run?.toolCalls ?? null,
      turns: counters ? counters.turns : null,
      contextUsed: counters?.contextUsed ?? null,
      project: this.deps.currentProject?.() ?? null,
      pending: this.deps.getPendingDecisions?.() ?? null,
      ...(this.deps.getModelSilence ? { modelSilence: this.deps.getModelSilence() } : {}),
      // Wave 15 (NOW.md:57): the latch reaches the Missions tab, on the desk and on the phone.
      ...(this.deps.getIntegrity ? { integrity: this.deps.getIntegrity() } : {}),
      // The effective two-stage routing state (F270): the page's Tool Routing switch is seeded from it.
      ...(this.deps.getToolRouting ? { toolRouting: this.deps.getToolRouting() } : {}),
    }
  }

  /**
   * Mission telemetry for the dispatch-mode dashboard.
   *
   * The env vars are exported by scripts/dispatch-mission.sh at engine launch;
   * their absence means this engine is an interactive session, and the page
   * uses { active: false } to keep its normal layout. Commit facts come from
   * the mission repo itself — the same evidence the driver will grade at close
   * — rather than from anything the model reports about its own progress.
   */
  /**
   * The mission repo's commit facts, read WITHOUT blocking the engine.
   *
   * F144: this used to be two execFileSync calls with a 10 s timeout, run on
   * the event loop for every /api/mission poll (every 10 s from an open tab).
   * Inside the C7 wave-2 engine git timed out 726 times — 7260 s of a frozen
   * loop in a 4.5 h run: the model advanced at half speed and the page whose
   * poll caused the freeze read as dead. Now: an async single-flight refresh
   * feeds a cache; a request waits at most MISSION_GIT_WAIT_MS for fresh data
   * and otherwise answers with the last known facts plus `gitStale`.
   */
  private missionCache: { key: string; at: number; commits: string[]; markerSeen: boolean; error: string | null } =
    { key: '', at: 0, commits: [], markerSeen: false, error: null }
  private missionRefresh: Promise<void> | null = null

  private runMissionGit(args: string[]): Promise<string> {
    if (this.deps.missionGit) return this.deps.missionGit(args)
    return new Promise((resolve, reject) => {
      // Harness git in a mission folder (F242): the folder is named with -C; no hooks, monitor or pager.
      execFile('git', args, { encoding: 'utf-8', timeout: MISSION_GIT_TIMEOUT_MS, windowsHide: true, env: harnessGitEnv(process.env) },
        (err, stdout) => (err ? reject(err) : resolve(String(stdout))))
    })
  }

  private refreshMission(cwd: string, base: string, marker: string): Promise<void> {
    if (this.missionRefresh) return this.missionRefresh
    this.missionRefresh = (async () => {
      try {
        const out = await this.runMissionGit(['-C', cwd, 'log', '--oneline', `${base}..HEAD`])
        const msgs = await this.runMissionGit(['-C', cwd, 'log', '--format=%B', `${base}..HEAD`])
        this.missionCache = {
          key: `${cwd}|${base}|${marker}`,
          at: Date.now(),
          commits: out.trim() ? out.trim().split('\n') : [],
          markerSeen: msgs.includes(marker),
          error: null,
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message.split('\n')[0] : String(e)
        this.missionCache = { ...this.missionCache, error: msg }
        console.log(`[dashboard] mission git read failed for ${cwd}: ${msg} (serving cached facts)`)
      } finally {
        this.missionRefresh = null
      }
    })()
    return this.missionRefresh
  }

  private async getMission(): Promise<Response> {
    const marker = process.env.LOCALCODE_MISSION_MARKER
    const cwd = process.env.LOCALCODE_MISSION_CWD
    const base = process.env.LOCALCODE_MISSION_BASE
    if (!marker || !cwd || !base) return jsonResponse({ active: false })

    const key = `${cwd}|${base}|${marker}`
    if (this.missionCache.key !== key) {
      // A different mission (or a test's different repo): never serve another mission's facts.
      this.missionCache = { key, at: 0, commits: [], markerSeen: false, error: null }
    }
    const age = Date.now() - this.missionCache.at
    if (age > MISSION_CACHE_TTL_MS) {
      // Wait a little for fresh facts; never for a hung git.
      await Promise.race([
        this.refreshMission(cwd, base, marker),
        new Promise<void>(r => setTimeout(r, MISSION_GIT_WAIT_MS)),
      ])
    }
    const c = this.missionCache
    const run = this.deps.getRunState?.() ?? null
    return jsonResponse({
      active: true,
      marker,
      markerSeen: c.markerSeen,
      cwd,
      base,
      checkCmd: process.env.LOCALCODE_MISSION_CHECK ?? null,
      maxIterations: Number(process.env.LOCALCODE_MAX_ITERATIONS ?? 0) || null,
      toolCalls: run?.toolCalls ?? null,
      processing: run?.processing ?? null,
      commitsSinceBase: c.commits.length,
      recentCommits: c.commits.slice(0, 5),
      gitStale: c.at === 0 ? true : (Date.now() - c.at) > MISSION_CACHE_TTL_MS * 2,
      gitError: c.error,
    })
  }

  /**
   * Campaign-recursion readout (Phase 2c-ii): every campaign under
   * ~/.cynco/campaigns/, read straight off disk.
   *
   * Deliberately NOT `scripts/cynco-campaign-state.mjs`'s `CampaignState`
   * class — that class's `save()` runs `adoptExternalDecisions()` as a side
   * effect on every write, and a GET route must never carry any write path,
   * even one gated behind a call this route never makes. Reading the two files
   * by hand keeps this route inert: it can only observe what the runner (or an
   * operator's `--approve-proposal`) already wrote.
   *
   * No caching beyond the request — `getMission`'s single-flight cache exists
   * to keep a slow git off the event loop; `readFileSync` on a small JSON file
   * and a `.jsonl` has no equivalent cost, and an operator who just approved a
   * proposal must see it on the very next poll, not after a TTL.
   */
  private async getCampaign(): Promise<Response> {
    try {
      const campaignsDir = join(cyncoHome(), 'campaigns')
      if (!existsSync(campaignsDir)) return jsonResponse({ active: null, campaigns: [] })
      // Sorted, like the --scoreboard verb's runnerDrivenBoards — the payload
      // must not depend on readdir order.
      const ids = readdirSync(campaignsDir, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => d.name)
        .sort()
      const campaigns: CampaignSummary[] = []
      // Each campaign's RAW last board, for pooledScoreboard — it needs the
      // fields the row does not carry (decided, waves, gpuHours, error, …) —
      // with the time of the record it was read off (M3, see poolScoreboards).
      const boards: Array<{ board: unknown; at: string }> = []
      // The pool is every RUNNER-DRIVEN campaign (a dir with a waves.jsonl),
      // the same pool the --scoreboard verb and the README define. A campaign
      // the panel cannot contribute a board for is NAMED here, never silently
      // left out (F16).
      const excluded: string[] = []
      const homeMod = await this.loadCampaignHome()
      for (const id of ids) {
        if (!existsSync(join(campaignsDir, id, 'waves.jsonl'))) {
          excluded.push(`${id}: no waves.jsonl (not runner-driven)`)
        }
        // Isolated per campaign: `readCampaignSummary` already catches a bad
        // state.json parse and a bad waves.jsonl line, but anything else it
        // throws (proposals present but not an array from a partial write,
        // waves.jsonl being a directory, a permissions error on readFileSync)
        // must not escape to the outer catch below and wipe every OTHER
        // healthy campaign out of the response along with it.
        try {
          const c = this.readCampaignSummary(id, homeMod)
          if (!c) {
            if (existsSync(join(campaignsDir, id, 'waves.jsonl'))) excluded.push(`${id}: state.json missing or not JSON`)
            continue
          }
          campaigns.push(c.summary)
          if (c.board) boards.push({ board: c.board, at: c.boardAt })
          else if (c.runnerDriven) {
            excluded.push(c.waveRecords === 0 ? `${id}: no waves spent`
              : `${id}: no verdict since the scoreboard shipped — no wave record carries a scoreboard`)
          }
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e)
          console.error(`[dashboard] campaign ${id}: unreadable, skipping (${message})`)
          excluded.push(`${id}: unreadable (${message})`)
        }
      }
      // The campaign with a driver dispatched and running wins outright — it is
      // the one thing happening right now. Absent that, the env var the runner
      // itself is invoked with (set by dispatchEnv/dispatch-mission.sh, Phase 2c-ii)
      // names which campaign this engine belongs to even between waves.
      const inFlight = campaigns.find(c => c.inFlight !== null)
      const active = inFlight ? inFlight.id : (process.env.CYNCO_CAMPAIGN_ID || null)
      return jsonResponse({ active, campaigns, roadmap: this.readRoadmap(), pooled: await this.poolScoreboards(boards, excluded) })
    } catch (e) {
      return jsonResponse({ active: null, campaigns: [], error: e instanceof Error ? e.message : String(e) })
    }
  }

  /**
   * The Missions history (missionHistory.ts): every mission in the outcome
   * ledger, newest first, `?offset=&limit=&campaign=` (an id, or `none` for the
   * missions run under no campaign). Read-only; parsed once per shard and kept
   * reduced, so a poll costs a stat per shard and the campaign dirs' waves.
   */
  private missionHistory: MissionHistory | null = null
  private async getMissionHistory(url: URL): Promise<Response> {
    try {
      this.missionHistory ??= new MissionHistory({ ledgerDir: this.deps.ledgerDir })
      const q = missionHistoryQuery(url)
      return jsonResponse(await this.missionHistory.page({ ...q, campaignsDir: join(cyncoHome(), 'campaigns') }))
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      console.error(`[dashboard] mission history failed (${message})`)
      return jsonResponse({ total: 0, offset: 0, limit: 0, campaign: null, groups: [], missions: [], errors: [message] })
    }
  }

  /** scripts/cynco-campaign-home.mjs, loaded once; a load that rejects is dropped so the next poll retries it. */
  private campaignHomeModule: Promise<CampaignHomeModule> | null = null
  private async loadCampaignHome(): Promise<CampaignHomeModule | null> {
    if (!this.campaignHomeModule) {
      const loading = loadCampaignHomeModule()
      this.campaignHomeModule = loading
      loading.catch((e: unknown) => {
        console.error(`[dashboard] scripts/cynco-campaign-home.mjs failed to load — campaign repositories unknown, retried on the next poll (${e instanceof Error ? e.message : String(e)})`)
        if (this.campaignHomeModule === loading) this.campaignHomeModule = null
      })
    }
    try { return await this.campaignHomeModule } catch (e) {
      console.warn(`[dashboard] campaign home module unavailable this poll (${e instanceof Error ? e.message : String(e)})`)
      return null
    }
  }

  /**
   * The spec a campaign runs from: the absolute path the runner recorded in
   * state.json (`specPath`), when that file is there; else the CivKings briefs
   * folder, where c8..c11's specs live (their state.json predates `specPath`).
   * `missing` names a recorded spec that is gone (a removed campaign worktree).
   * The legacy path stays checkout-relative, as it always was read.
   */
  private campaignSpec(id: string, state: any, legacyPath: string): { path: string | null; from: 'state' | 'legacy' | null; spec: any | null; missing: string | null } {
    const recorded = typeof state?.specPath === 'string' && state.specPath ? state.specPath : null
    const tryRead = (p: string): any | null => {
      try { return JSON.parse(readFileSync(p, 'utf-8')) } catch (e) {
        console.warn(`[dashboard] campaign ${id}: spec ${p} unreadable, showing no budget or home from it (${e instanceof Error ? e.message : String(e)})`)
        return null
      }
    }
    if (recorded && existsSync(recorded)) return { path: recorded, from: 'state', spec: tryRead(recorded), missing: null }
    if (existsSync(legacyPath)) return { path: legacyPath, from: 'legacy', spec: tryRead(legacyPath), missing: recorded }
    return { path: null, from: null, spec: null, missing: recorded }
  }

  /** This campaign's line on its own roadmap, `{ id, name, status }`, or null when it has none or it cannot be read. */
  private roadmapLineOf(id: string, roadmapPath: string | null): { id: string; name: string; status: string } | null {
    if (!roadmapPath || !existsSync(roadmapPath)) return null
    try {
      const line = (JSON.parse(readFileSync(roadmapPath, 'utf-8'))?.lines ?? []).find((l: any) => l?.id === id)
      return line ? { id: line.id, name: line.name, status: line.status } : null
    } catch (e) {
      console.warn(`[dashboard] campaign ${id}: roadmap ${roadmapPath} unreadable, showing no line (${e instanceof Error ? e.message : String(e)})`)
      return null
    }
  }

  /** One campaign's row, or null when its state.json is missing or corrupt —
   *  a bad campaign directory must not take the whole endpoint down with it. */
  private readCampaignSummary(id: string, homeMod: CampaignHomeModule | null = null): { summary: CampaignSummary; board: unknown; boardAt: string; runnerDriven: boolean; waveRecords: number } | null {
    const dir = join(cyncoHome(), 'campaigns', id)
    const statePath = join(dir, 'state.json')
    if (!existsSync(statePath)) return null
    let state: any
    try {
      state = JSON.parse(readFileSync(statePath, 'utf-8'))
    } catch (e) {
      console.log(`[dashboard] campaign ${id}: state.json unreadable, skipping (${e instanceof Error ? e.message : String(e)})`)
      return null
    }

    const wavesPath = join(dir, 'waves.jsonl')
    const rawWaves: any[] = existsSync(wavesPath)
      ? readFileSync(wavesPath, 'utf-8').split('\n').filter(l => l.length > 0)
          .map(line => {
            try { return JSON.parse(line) } catch (e) {
              // Skipping is right — one truncated append must not blank the
              // whole campaign — but skipping in silence is how a half-written
              // waves.jsonl looks identical to a campaign that never ran.
              console.warn(`[dashboard] campaign ${id}: skipping unparseable waves.jsonl line (${e instanceof Error ? e.message : String(e)})`)
              return null
            }
          })
          .filter((w): w is any => w !== null)
      : []

    const waves = rawWaves.map(w => ({
      wave: w.wave,
      decision: w.decision ?? null,
      posiwid: w.posiwid ? { verdict: w.posiwid.verdict, divergence: w.posiwid.divergence } : null,
      governancePosiwid: w.governancePosiwid ? {
        verdict: w.governancePosiwid.verdict,
        onsetWave: w.governancePosiwid.onsetWave ?? null,
        v2: this.reduceGovernanceV2(w.governancePosiwid.v2),
      } : null,
      progress: this.reduceProgress(w.progress, w.shadowDecisions),
      autopoiesis: !w.autopoiesis ? null
        : typeof w.autopoiesis.assessError === 'string' ? { isAutopoietic: false, missing: [], assessError: w.autopoiesis.assessError }
          : Array.isArray(w.autopoiesis.missing) ? { isAutopoietic: w.autopoiesis.isAutopoietic === true, missing: w.autopoiesis.missing }
            : null,
      verified: w.verified ?? null,
    }))
    // The last WRITTEN wave, not the highest `wave` number — rewriteLastWave
    // (cynco-campaign-state.mjs) always rewrites the final line in place, so
    // array order already is chronological order.
    const lastWave = rawWaves.length ? rawWaves[rawWaves.length - 1] : null

    // Spec r9 / 2c asks for the last FAIL lines VERBATIM — "C8.1a.tiers-pressable:
    // FAIL no tier button responds to a click", not the bare id. The gate's own
    // lines are on the wave record (`gate.fails[].line`, cynco-gate-parse.mjs:18);
    // `state.lastFails` keeps only ids (cynco-campaign.mjs:397), so it is the
    // fallback for a campaign whose last wave predates the wave record carrying
    // the gate, never the first choice.
    const lastFailLines: string[] = Array.isArray(lastWave?.gate?.fails)
      ? lastWave.gate.fails.map((f: any) => (typeof f === 'string' ? f : f?.line ?? f?.id)).filter((l: any): l is string => typeof l === 'string')
      : []
    const lastFails: string[] = lastFailLines.length > 0 ? lastFailLines : (state.lastFails ?? [])

    // The spec this campaign runs from, and the home it declares (or the
    // CivKings defaults it takes): its repository, held-out family, briefs
    // folder and roadmap. The approve command names the same spec file.
    const legacyPath = homeMod ? homeMod.legacySpecPath(id) : join('docs', 'civkings-redesign-briefs', `${id}.campaign.json`)
    const found = this.campaignSpec(id, state, legacyPath)
    let home: CampaignHome | null = null
    if (found.spec && homeMod) {
      try { home = homeMod.campaignHome(found.spec) } catch (e) {
        console.warn(`[dashboard] campaign ${id}: home not resolved from ${found.path} (${e instanceof Error ? e.message : String(e)})`)
      }
    }
    const specArg = found.from === 'state' ? found.path : legacyPath.replace(/\\/g, '/')

    const pendingProposals = (state.proposals ?? [])
      .filter((p: any) => p?.status === 'pending')
      .map((p: any) => ({
        name: p.name,
        currentValue: p.currentValue ?? null,
        newValue: p.newValue,
        max: p.bounds?.max ?? null,
        // The exact command an operator runs to approve it — cynco-campaign.mjs's
        // own usage line, spelled out rather than left for someone to reconstruct.
        // A `gate/<id>` proposal's `id` here IS the roadmap/campaign id (the
        // gate-author verb names its proposal `gate/<campaign id>`), so this
        // template needs no special-casing for it — main routes
        // `--approve-proposal gate/<id>` to the state by that basename even
        // when `<id>.campaign.json` does not exist yet (Task 4). The spec path
        // is the runner's recorded one when there is one, else the CivKings
        // briefs folder's, exactly as the command always read.
        approveCommand: `bun scripts/cynco-campaign.mjs ${specArg} --approve-proposal ${p.name}`,
        type: p.type ?? null,
        decidedBy: p.decidedBy ?? null,
      }))

    // Phase 5 ruling 2: the board off the last wave record that CARRIES one —
    // same skip as the panel's Autopoiesis row. stopWave and faultWave
    // (cynco-campaign.mjs) write no board; a stop spends no wave, so the last
    // verdict's board is still the campaign's current one.
    let boardWave: any = null
    for (let i = rawWaves.length - 1; i >= 0; i--) {
      if (rawWaves[i]?.scoreboard && typeof rawWaves[i].scoreboard === 'object') { boardWave = rawWaves[i]; break }
    }
    const board: any = boardWave?.scoreboard ?? null

    const summary: CampaignSummary = {
      id,
      waveCount: state.waveCount ?? 0,
      budgetWaves: typeof found.spec?.budget?.waves === 'number' ? found.spec.budget.waves : null,
      spec: { path: found.path ? found.path.replace(/\\/g, '/') : null, from: found.from, missing: found.missing },
      home: home
        ? { repo: home.repo, heldoutFamily: home.heldoutFamily, briefsDir: home.briefsDir, roadmap: home.roadmap }
        : { repo: typeof found.spec?.repo === 'string' ? found.spec.repo : null, heldoutFamily: null, briefsDir: null, roadmap: null },
      roadmapLine: this.roadmapLineOf(id, home?.roadmap ?? null),
      lastDecision: lastWave?.decision ?? null,
      lastFails,
      pendingProposals,
      ideationAuthority: state.ideationAuthority ?? 0,
      invariantOverrides: state.invariantOverrides ?? {},
      waves,
      governancePosiwid: lastWave?.governancePosiwid ?? null,
      inFlight: state.inFlight ?? null,
      authoring: this.reduceAuthoring(state.authoring?.[id]),
      gateAuthorAuthority: state.gateAuthorAuthority ?? 0,
      scoreboard: this.reduceScoreboard(board, boardWave?.wave ?? null),
    }
    // A board that threw is stored as a bare `{ error }` (cynco-campaign.mjs),
    // with no id — the pool would name it `?`. The directory name is its id.
    // `boardAt`: when the board's record was graded (`gradedAt`, written with
    // every verdict record), else dispatched — '' when neither is recorded.
    const boardAt = typeof boardWave?.gradedAt === 'string' ? boardWave.gradedAt
      : typeof boardWave?.dispatchedAt === 'string' ? boardWave.dispatchedAt : ''
    return {
      summary,
      board: board ? { ...board, id: board.id ?? id } : null,
      boardAt,
      runnerDriven: existsSync(wavesPath),
      waveRecords: rawWaves.length,
    }
  }

  /** A wave record's `scoreboard` reduced to the row's five numbers plus its
   *  `unmeasured` reasons. Unmeasured stays null with its reason, never 0 (F16). */
  private reduceScoreboard(b: any, wave: number | null): CampaignSummary['scoreboard'] {
    if (!b) return null
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
    if (typeof b.error === 'string') {
      return { wave, passRatePerGpuHour: null, passRatePerGpuHourIsLowerBound: false, wavesPerCampaign: null, gateLinesFixedPerLandedWave: null,
        humanInterventionsPerWave: null, perRulePrecision: null, unmeasured: [`scoreboard: ${b.error}`] }
    }
    const rate = num(b.passRatePerGpuHour)
    return {
      wave,
      passRatePerGpuHour: rate,
      passRatePerGpuHourIsLowerBound: rate !== null && b.passRatePerGpuHourIsLowerBound === true,
      wavesPerCampaign: num(b.wavesPerCampaign),
      gateLinesFixedPerLandedWave: b.gateLinesFixedPerLandedWave ?? null,
      humanInterventionsPerWave: b.humanInterventionsPerWave ?? null,
      perRulePrecision: b.perRulePrecision ?? null,
      unmeasured: Array.isArray(b.unmeasured) ? b.unmeasured.filter((u: unknown): u is string => typeof u === 'string') : [],
    }
  }

  /** The pooled board over the campaigns' raw last boards — Task 2's
   *  pooledScoreboard, the one spelling — with `excluded` naming every
   *  runner-driven campaign that contributed no board.
   *
   *  Order (M3): pooledScoreboard takes the FIRST measured board's
   *  `supervisionDollars` (one figure for all campaigns; F239). Stored boards each carry the figure
   *  as of their own verdict, so the boards go in newest-first by their
   *  record's `gradedAt` (ties and undated boards by id) — the pooled $ is the
   *  latest figure, never whichever directory readdir listed first.
   *
   *  The module loads lazily, once (see `loadScoreboardModule`); a load that
   *  rejects is dropped so the next poll retries it. A load
   *  failure and a throw inside the pool both come back as `{ error }` for the
   *  panel to name, never as a 500 that blanks every campaign row with it. */
  private scoreboardModule: Promise<ScoreboardModule> | null = null
  private async poolScoreboards(entries: Array<{ board: unknown; at: string }>, excluded: string[]): Promise<Record<string, unknown>> {
    if (!this.scoreboardModule) {
      const loading = (this.deps.loadScoreboard ?? loadScoreboardModule)()
      this.scoreboardModule = loading
      loading.catch((e: unknown) => {
        console.error(`[dashboard] scripts/cynco-scoreboard.mjs failed to load — pooled scoreboard unmeasured, retried on the next poll (${e instanceof Error ? e.message : String(e)})`)
        // Final review M4 (T3-M5): a rejected load is not cached until
        // restart — the next poll tries again (a fixed file, a finished write).
        if (this.scoreboardModule === loading) this.scoreboardModule = null
      })
    }
    let mod: ScoreboardModule
    try {
      mod = await this.scoreboardModule
    } catch (e) {
      return { error: `scripts/cynco-scoreboard.mjs failed to load (${e instanceof Error ? e.message : String(e)})` }
    }
    const idOf = (b: unknown) => String((b as { id?: unknown })?.id ?? '')
    const boards = [...entries]
      .sort((a, b) => (a.at === b.at ? idOf(a.board).localeCompare(idOf(b.board)) : a.at < b.at ? 1 : -1))
      .map(e => e.board)
    try {
      return mod.pooledScoreboard(boards, { excluded })
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      console.warn(`[dashboard] pooled scoreboard not computed (${message})`)
      return { error: message }
    }
  }

  /** A wave record's `governancePosiwid.v2` (scripts/cynco-campaign.mjs,
   *  Phase 7 ruling 4) reduced to the verdict and what it was stated from.
   *  An unmeasured v2 (`{ verdict: null, reason }`) keeps its null verdict. */
  private reduceGovernanceV2(v2: any): NonNullable<NonNullable<CampaignSummary['waves'][number]['governancePosiwid']>['v2']> | null {
    if (!v2 || typeof v2 !== 'object') return null
    const s = v2.stated
    const stated = s && typeof s.earned === 'number' && typeof s.total === 'number' ? { earned: s.earned, total: s.total } : null
    return { verdict: typeof v2.verdict === 'string' ? v2.verdict : null, stated }
  }

  /** A wave record's `progress` + `shadowDecisions` (written at verdict by
   *  scripts/cynco-campaign.mjs progressFields) reduced to what the panel
   *  draws. null when the record carries no `progress` array. */
  private reduceProgress(progress: any, shadowDecisions: any): CampaignSummary['waves'][number]['progress'] {
    if (!Array.isArray(progress)) return null
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
    const readings = progress.filter((r: any) => r && typeof r === 'object').map((r: any) => (
      typeof r.fault === 'string'
        ? { elapsedFraction: null, fails: null, sha7: null, fault: r.fault }
        : { elapsedFraction: num(r.elapsedFraction), fails: num(r.fails), sha7: typeof r.sha === 'string' ? r.sha.slice(0, 7) : null, fault: null }
    ))
    // T7-M1: prototype-free, so a rule id like `constructor` is just a key.
    const decisions: Record<string, { n: number; fired: number; firedAt: number[] }> = Object.create(null)
    let startFails: number | null = null
    for (const d of Array.isArray(shadowDecisions) ? shadowDecisions : []) {
      if (!d || typeof d.rule !== 'string') continue
      const slot = decisions[d.rule] ?? (decisions[d.rule] = { n: 0, fired: 0, firedAt: [] })
      slot.n += 1
      if (d.fired === true) {
        slot.fired += 1
        const at = num(d.elapsedFraction)
        if (at !== null) slot.firedAt.push(at)
      }
      if (startFails === null && num(d.startFails) !== null) startFails = num(d.startFails)
    }
    if (startFails === null) startFails = readings.find((r: { fails: number | null }) => r.fails !== null)?.fails ?? null
    return { startFails, readings, decisions }
  }

  /** state.authoring[id] (cynco-gate-author.mjs) reduced to the panel's shape.
   *  null when this campaign has never dispatched an authoring run — a
   *  missing entry must not render as a run whose fields all came back null. */
  private reduceAuthoring(a: any): CampaignSummary['authoring'] {
    if (!a) return null
    return {
      missionId: a.missionId ?? null,
      verified: a.verified ?? null,
      sealedAt: a.sealedAt ?? null,
      lastCheck: a.lastCheck
        ? { ok: Boolean(a.lastCheck.ok), problems: Array.isArray(a.lastCheck.problems) ? a.lastCheck.problems : [] }
        : null,
    }
  }

  /** `docs/civkings-redesign-briefs/roadmap.json`'s lines, reduced to
   *  `{ id, name, status }` — or null when it cannot be read. Same
   *  cwd-relative, never-throws pattern as `readCampaignBudget`. */
  private readRoadmap(): Array<{ id: string; name: string; status: string }> | null {
    try {
      const roadmapPath = join('docs', 'civkings-redesign-briefs', 'roadmap.json')
      if (!existsSync(roadmapPath)) return null
      const roadmap = JSON.parse(readFileSync(roadmapPath, 'utf-8'))
      if (!Array.isArray(roadmap?.lines)) return null
      return roadmap.lines.map((l: any) => ({ id: l.id, name: l.name, status: l.status }))
    } catch (e) {
      console.warn(`[dashboard] roadmap unreadable from docs/civkings-redesign-briefs/roadmap.json, showing none (${e instanceof Error ? e.message : String(e)})`)
      return null
    }
  }

  private getPredictions(): Response {
    const stats = this.deps.getPredictionStats?.() ?? null
    return jsonResponse(stats)
  }

  private getContracts(): Response {
    if (globalContract.isActive()) {
      return jsonResponse({
        active: true,
        status: globalContract.getStatus(),
        complete: globalContract.isComplete(),
        pending: globalContract.pendingCount(),
        failed: globalContract.failedCount(),
        enforcementEnabled: globalContract.isEnforcementEnabled(),
      })
    }
    return jsonResponse(null)
  }

  private getParams(): Response {
    return jsonResponse(exportParamMetadata())
  }

  private getHistory(): Response {
    try {
      const eventsPath = join(cyncoHome(), 'audit-log', 'events.jsonl')
      if (!existsSync(eventsPath)) {
        return jsonResponse([])
      }
      const content = readFileSync(eventsPath, 'utf-8')
      const lines = content.trim().split('\n').filter(l => l.length > 0)
      // Return last 1000 entries
      const last1000 = lines.slice(-1000)
      const entries = last1000.map(line => {
        try { return JSON.parse(line) } catch { return null }
      }).filter(Boolean)
      return jsonResponse(entries)
    } catch {
      return jsonResponse([])
    }
  }

  private getSessions(): Response {
    try {
      const gov = this.deps.getGovernance?.() as any
      const db = gov?.getGovernanceDb?.()
      if (!db) return jsonResponse([])
      // Sessions with no outcome row first, and they are a separate query on
      // purpose: a `sessions` row is only written at session end, so a mission
      // that has been running for hours has no row and this list showed the
      // user everything except the work they were actually watching.
      //
      // Exactly one of them can be in flight, and this is the only place that
      // knows which: the governance object's own session id. The rest are
      // finished sessions whose outcome was never written, so they stay
      // 'unrecorded' — labelling all of them 'running' would be a claim about
      // dozens of sessions that nothing checked.
      const current = gov?.getSessionId?.()
      const live = db.getLiveSessions(50).map((s: any) =>
        s.sessionId === current ? { ...s, outcome: 'running' } : s)
      const sessions = db.getRecentSessions(50)
      return jsonResponse([...live, ...sessions])
    } catch {
      return jsonResponse([])
    }
  }

  private getSessionMeasurements(sessionId: string): Response {
    try {
      const gov = this.deps.getGovernance?.() as any
      const db = gov?.getGovernanceDb?.()
      if (!db) return jsonResponse([])
      const measurements = db.getMeasurements(sessionId)
      return jsonResponse(measurements)
    } catch {
      return jsonResponse([])
    }
  }

  private getSessionTranscript(sessionId: string): Response {
    // Both siblings — getThinkingTurns and getThinkingTurn — have always done
    // this. This one had drifted, and joined ~/.cynco/sessions to whatever the
    // URL carried, so `..%2f..%2f` reached any .jsonl on disk. 400 rather than an
    // empty 200: "no such session" and "that is not a session id" are different
    // answers and must not render the same.
    if (!SESSION_ID_RE.test(sessionId)) return jsonResponse({ error: 'invalid session id' }, 400)
    try {
      const sessionDir = this.deps.sessionsDir ?? join(cyncoHome(), 'sessions')
      const sessionFile = join(sessionDir, `${sessionId}.jsonl`)
      if (!existsSync(sessionFile)) return jsonResponse([])
      const lines = readFileSync(sessionFile, 'utf-8').trim().split('\n')
      // The last 500 records a person reads. A tool receipt (F336) repeats what a message says, and there are
      // several a call: counted in, they would push most of the conversation out of the window. Read from the
      // end, so that a long journal costs no more to parse than the part that is shown.
      const entries: unknown[] = []
      for (let i = lines.length - 1; i >= 0 && entries.length < 500; i--) {
        let e: { type?: string } | null
        try { e = JSON.parse(lines[i]) } catch { continue }
        if (e && e.type !== 'tool') entries.push(e)
      }
      return jsonResponse(entries.reverse())
    } catch {
      return jsonResponse([])
    }
  }

  private getThinkingTurns(sessionId: string): Response {
    if (!SESSION_ID_RE.test(sessionId)) return jsonResponse({ error: 'invalid session id' }, 400)
    const turns = ThinkingRecorder.readTurns(sessionId, this.deps.sessionsDir)
    if (turns.length === 0) return jsonResponse({ error: 'Not found' }, 404)
    return jsonResponse(turns.map(({ text: _text, ...index }) => index))
  }

  private getThinkingTurn(sessionId: string, turn: number): Response {
    if (!SESSION_ID_RE.test(sessionId)) return jsonResponse({ error: 'invalid session id' }, 400)
    const rec = ThinkingRecorder.readTurn(sessionId, turn, this.deps.sessionsDir)
    if (!rec) return jsonResponse({ error: 'Not found' }, 404)
    return jsonResponse(rec)
  }

  // ── POST Handlers ───────────────────────────────────────────────

  private postConfigEngine(body: Record<string, unknown>): Response {
    const applied: Record<string, unknown> = {}
    const errors: { field: string; message: string }[] = []

    const KNOWN_FIELDS = new Set(['temperature', 'contextLength', 'timeout', 'maxOutputTokens'])

    for (const [key, value] of Object.entries(body)) {
      if (!KNOWN_FIELDS.has(key)) {
        errors.push({ field: key, message: `Unknown engine config field: ${key}` })
        continue
      }

      switch (key) {
        case 'temperature': {
          const r = validateNumber(value, 0, 2, 'temperature')
          if (r.ok) applied[key] = r.value
          else errors.push({ field: key, message: r.error })
          break
        }
        case 'contextLength': {
          const r = validateNumber(value, 1024, 2097152, 'contextLength')
          if (r.ok) applied[key] = r.value
          else errors.push({ field: key, message: r.error })
          break
        }
        case 'timeout': {
          const r = validateNumber(value, 1000, 600000, 'timeout')
          if (r.ok) applied[key] = r.value
          else errors.push({ field: key, message: r.error })
          break
        }
        case 'maxOutputTokens': {
          const r = validateNumber(value, 1, 128000, 'maxOutputTokens')
          if (r.ok) applied[key] = r.value
          else errors.push({ field: key, message: r.error })
          break
        }
      }
    }

    // Apply validated patches via deps callback
    if (Object.keys(applied).length > 0 && this.deps.applyEngineConfig) {
      const result = this.deps.applyEngineConfig(applied)
      // Merge any additional errors from the engine
      errors.push(...result.errors)
      return jsonResponse({ applied: result.applied, errors })
    }

    return jsonResponse({ applied, errors })
  }

  private postConfigGovernance(body: Record<string, unknown>): Response {
    const applied: Record<string, unknown> = {}
    const errors: { field: string; message: string }[] = []

    for (const [key, value] of Object.entries(body)) {
      if (!GOVERNANCE_PARAMS.has(key)) {
        errors.push({ field: key, message: `Unknown governance parameter: ${key}` })
        continue
      }

      if (typeof value !== 'number' || Number.isNaN(value)) {
        errors.push({ field: key, message: `${key} must be a number` })
        continue
      }

      const param = GOVERNANCE_PARAMS.get(key)!
      if (value < param.min || value > param.max) {
        errors.push({ field: key, message: `${key} must be between ${param.min} and ${param.max}` })
        continue
      }

      setParam(key, value, 'dashboard')
      applied[key] = value
    }

    return jsonResponse({ applied, errors })
  }

  private postConfigTools(body: Record<string, unknown>): Response {
    const applied: Record<string, unknown> = {}
    const errors: { field: string; message: string }[] = []

    const KNOWN_FIELDS = new Set(['trustDecayThreshold', 'toolRouting'])

    for (const [key, value] of Object.entries(body)) {
      if (!KNOWN_FIELDS.has(key)) {
        errors.push({ field: key, message: `Unknown tools config field: ${key}` })
        continue
      }

      switch (key) {
        case 'trustDecayThreshold': {
          const r = validateNumber(value, 0, 1, 'trustDecayThreshold')
          if (r.ok) {
            this.deps.getToolScorer?.()?.setDemotionThreshold?.(r.value)
            applied[key] = r.value
          } else {
            errors.push({ field: key, message: r.error })
          }
          break
        }
        case 'toolRouting': {
          const r = validateBoolean(value, 'toolRouting')
          if (r.ok) {
            this.deps.setToolRouting?.(r.value)
            applied[key] = r.value
          } else {
            errors.push({ field: key, message: r.error })
          }
          break
        }
      }
    }

    return jsonResponse({ applied, errors })
  }

  private postConfigSystem(body: Record<string, unknown>): Response {
    const applied: Record<string, unknown> = {}
    const errors: { field: string; message: string }[] = []

    const KNOWN_FIELDS = new Set(['ablation', 'contractEnforcement', 's4ReflectionFrequency'])

    for (const [key, value] of Object.entries(body)) {
      if (!KNOWN_FIELDS.has(key)) {
        errors.push({ field: key, message: `Unknown system config field: ${key}` })
        continue
      }

      switch (key) {
        case 'ablation': {
          const r = validateBoolean(value, 'ablation')
          if (r.ok) {
            const gov = this.deps.getGovernance?.()
            if (gov) {
              if (r.value) gov.pause?.()
              else gov.resume?.()
            }
            applied[key] = r.value
          } else {
            errors.push({ field: key, message: r.error })
          }
          break
        }
        case 'contractEnforcement': {
          const r = validateBoolean(value, 'contractEnforcement')
          if (r.ok) {
            globalContract.setEnforcementEnabled(r.value)
            applied[key] = r.value
          } else {
            errors.push({ field: key, message: r.error })
          }
          break
        }
        case 's4ReflectionFrequency': {
          const r = validateInteger(value, 1, 20, 's4ReflectionFrequency')
          if (r.ok) {
            this.deps.getS4Reflector?.()?.setFrequency?.(r.value)
            applied[key] = r.value
          } else {
            errors.push({ field: key, message: r.error })
          }
          break
        }
      }
    }

    return jsonResponse({ applied, errors })
  }

  // ── WebSocket Broadcast ─────────────────────────────────────────

  broadcast(event: EngineEvent): void {
    const type = (event as { type?: string }).type
    // A change of conversation: nothing numbered so far belongs to what a page
    // draws next. Connected pages are told the numbering starts over before
    // the frame that changes the conversation; a page that is away finds a
    // new epoch when it returns and loads the chat as a fresh page does.
    if (type === 'project.opened') {
      this.replay.reset()
      this.sendAll(this.replayStateFrame('reset', { replayed: 0, resumed: false, gap: false }))
    }
    // Numbered and kept when it draws the Chat pane — with nobody connected
    // too: that is exactly when it will be asked for.
    const json = this.replay.record(event as unknown as Record<string, unknown>) ?? JSON.stringify(event)
    if (type && DashboardServer.LAST_VALUE_TYPES.has(type)) this.lastValues.set(type, json)
    this.sendAll(json)
  }

  private sendAll(json: string): void {
    for (const ws of this.clients) {
      try { ws.send(json) } catch (err) { console.log('[dashboard] broadcast send failed:', err) }
    }
  }

  /** `replay.state`: where the numbered stream is, and what became of the cursor a connecting page named. Sent by this server only; not an engine event. */
  private replayStateFrame(reason: 'connect' | 'reset', r: { replayed: number; resumed: boolean; gap: boolean }): string {
    return JSON.stringify({ type: 'replay.state', reason, ...this.replay.state(), ...r })
  }

  // ── Lifecycle ───────────────────────────────────────────────────

  stop(): void {
    if (this.extraRetry !== null) { clearInterval(this.extraRetry); this.extraRetry = null }
    for (const [host, srv] of this.extraServers) {
      try { srv.stop() } catch (e) { console.log(`[dashboard] stopping listener ${host} failed: ${e instanceof Error ? e.message : String(e)}`) }
    }
    this.extraServers.clear()
    if (this.proxyServer !== null) {
      try { this.proxyServer.stop() } catch (e) { console.log(`[dashboard] stopping the HTTPS proxy listener failed: ${e instanceof Error ? e.message : String(e)}`) }
      this.proxyServer = null
    }
    this.server.stop()
  }

  /** Connected dashboard sockets — what the wait push asks before it tells the phone (engine/daemon/waitPush.ts). */
  get clientCount(): number { return this.clients.size }

  /**
   * Where a phone opens the dashboard; the wait push links its notification here. The page address a
   * paired device last opened a socket from: the device token lives in the browser per origin, so that
   * address is known to open the dashboard and not the pairing screen. It is kept on the device's record
   * (`TokenSet.setDeviceOrigin`; the most recently seen device speaks), so a restarted engine knows it
   * before any socket opens. Until a device has opened the page once, the bound phone listener (F203).
   * Null with neither.
   */
  get phoneOrigin(): string | null { return this.tokens.lastDeviceOrigin() ?? phoneListenerOrigin(this.listeners()) }

  getPort(): number {
    // Prefer the server's actual bound port (non-zero when port=0 was requested).
    return this.server.port ?? this._port
  }

  getHostname(): string {
    return this._hostname
  }
}
