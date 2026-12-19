/**
 * WebSocket protocol types shared between TS engine and Python TUI.
 * All messages are JSON-serialized with a `type` discriminator.
 *
 * The one import is the shape checker `parseCommand` runs, and it is the same
 * one the dashboard socket runs. Keeping the two entrances on one validator is
 * the point of it; a second private copy would be a mechanism that never gets
 * to answer, and so one no test could ever observe failing.
 */
import { validateCommand } from './commandSchema.js'

/** Wire protocol version. Bump on any breaking event/command shape change. */
export const PROTOCOL_VERSION = 1

// ─── Engine → TUI Events ──────────────────────────────────────

export type LSPServerInfo = {
  language: string
  available: boolean
}

export type MCPServerInfo = {
  name: string
  /** `configured`: named in a config file. The engine has no MCP client, so it reports nothing else but `disabled` (engine/mcpDiscovery.ts). */
  status: 'configured' | 'connected' | 'failed' | 'disabled' | 'pending'
}

export type SessionReadyEvent = {
  type: 'session.ready'
  model: string
  contextLength: number
  projectPath?: string
  version?: string
  sessionStartTime?: string
  lspServers?: LSPServerInfo[]
  mcpServers?: MCPServerInfo[]
  expertise?: 'beginner' | 'intermediate' | 'advanced'
  /** Startup warnings to surface in the TUI (e.g., chat template lacks tool support) (P1.8). */
  warnings?: string[]
  /** Phase 6: wire protocol version for the TUI handshake mismatch check. */
  protocolVersion?: number
  /**
   * F41: the governance guarantees THIS RUNNING BUILD can enforce, measured at
   * startup rather than declared. Optional on purpose: a build older than the
   * guarantee cannot say the word, and its silence is the signal a client must
   * refuse on. See engine/bridge/capabilities.ts.
   */
  capabilities?: string[]
  /**
   * R3: the provider that serves. Under `llama-cpp` a model is switched by profile (`/model <profile>`);
   * under the others `/model <name>` names the model of the next request. The terminal app's picker lists
   * what the engine can switch to from this. Optional: an engine from before R3 does not say it.
   */
  provider?: string
}

export type SessionErrorEvent = {
  type: 'session.error'
  error: string
  /**
   * Present only when the turn ended because the model server stopped answering
   * a streamed request and the engine cut it (F235, `StreamStalledError`): which
   * wait ran out, and the limit it ran out at. Every other error leaves it out.
   * It is how a client tells a stall from a crash without reading `error`: the
   * mission driver re-prompts once on this field (`scripts/cynco-stall.mjs`).
   */
  stall?: { phase: 'first-byte' | 'mid-stream'; silentMs: number }
}

export type StreamTokenEvent = {
  type: 'stream.token'
  text: string
  messageId?: string
}

export type StreamThinkingEvent = {
  type: 'stream.thinking'
  text: string
  messageId?: string
}

export type MessageCompleteEvent = {
  type: 'message.complete'
  messageId: string
  stopReason: string | null
  usage?: { inputTokens: number; outputTokens: number }
}

export type ToolStartEvent = {
  type: 'tool.start'
  toolId: string
  toolName: string
  input: Record<string, unknown>
}

export type ToolCompleteEvent = {
  type: 'tool.complete'
  toolId: string
  toolName: string
  result: unknown
  isError?: boolean
}

/** Tool-call transport ladder observability (P1.8): repaired / retried / discarded / regex_fallback. */
export type ToolcallTransportEvent = {
  type: 'toolcall.transport'
  stage: 'repaired' | 'retried' | 'discarded' | 'regex_fallback'
  toolId?: string
  toolName?: string
  detail?: string
}

// Phase 6: structured diff event (additive replacement for file.change).
export type DiffLine = { kind: 'context' | 'add' | 'del'; text: string }
export type DiffHunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: DiffLine[] }

export type FileDiffEvent = {
  type: 'file.diff'
  path: string
  changeType: 'create' | 'modify' | 'delete'
  hunks: DiffHunk[]
}

export type SnapshotTakenEvent = {
  type: 'snapshot.taken'
  /** Workspace state hash AFTER the write batch. */
  hash: string
  /** Hash BEFORE the batch — the /undo restore target. */
  prevHash: string
  filesChanged: number
  additions: number
  deletions: number
}

export type SnapshotRestoredEvent = {
  type: 'snapshot.restored'
  /** The hash the workspace was restored TO (a prior snapshot.taken prevHash). */
  hash: string
  filesChanged: number
}

export type ApprovalRequestEvent = {
  type: 'approval.request'
  requestId: string
  toolName: string
  description: string
  risk: 'low' | 'medium' | 'high'
}

export type AskRequestEvent = {
  type: 'ask.request'
  requestId: string
  question: string
  options?: string[]
}

// ─── Generative UI (engine/genui) ──────────────────────────────
//
// One element of a model-authored UI spec. Inlined here rather than imported
// from engine/genui so this file keeps its single import; genui/spec.ts
// imports these types back (type-only, erased at runtime).
export type UiElement = {
  type: string
  props?: Record<string, unknown>
  children?: string[]
  /** Show this element only while the named input holds (eq) / does not hold (neq) a value. */
  visible?: { name: string; eq?: unknown; neq?: unknown }
  /** Inside a Tabs container: the tab value this child belongs to. */
  tab?: string
  /** On an Image with a "prompt": its generated picture (engine/imagegen); with a path "src": the project file it shows. Set by the engine only. */
  image?: UiImageState
  /** On a Model3D: the project's model file it shows (engine/print3d), or why not. Set by the engine only. */
  model?: UiModelState
}

/** What a Model3D shows: an .stl of the project (and a model file to download), served by GET /api/projects/:slug/files/<path>; or off with the reason. Engine-only, like `image`. */
export type UiModelState =
  | { status: 'off'; reason: string }
  | { status: 'file'; slug: string; path: string; download?: string }

/** A validated spec: a flat element map plus the id drawn first. */
export type UiSpec = {
  root: string
  elements: Record<string, UiElement>
}

/**
 * A RenderUI surface for the 9161 dashboard. `partial: true` frames carry a
 * spec repaired out of the tool call's half-streamed arguments and always use
 * `surfaceId === toolId`; the one `partial: false` frame per call carries the
 * validated spec (or `null` when the call was refused, errored or cut off,
 * with the reason in `errors`) under the surface the model named, or the
 * toolId when it named none.
 */
export type UiRenderEvent = {
  type: 'ui.render'
  toolId: string
  surfaceId: string
  partial: boolean
  spec: UiSpec | null
  errors?: string[]
}

/** A generated picture's state on an Image element, or the project file it shows. Engine-only: validateSpec drops an element-level "image" the model writes. */
export type UiImageState =
  | { status: 'off'; reason: string }
  | { status: 'queued' | 'running' | 'done' | 'failed'; key: string; slug: string; w: number; h: number; reason?: string }
  /** An Image whose src was a relative image path: served by GET /api/projects/:slug/files/<path>, never cached (the file can change). */
  | { status: 'file'; slug: string; path: string }

/**
 * A generated picture changed state (engine/imagegen). Keyed on the image key, never on a
 * surface: every Image showing that key fills in, and a surface that no longer shows it is untouched.
 */
export type UiImageEvent = {
  type: 'ui.image'
  key: string
  slug: string
  status: 'running' | 'done' | 'failed'
  reason?: string
}

export type ContextStatusEvent = {
  type: 'context.status'
  utilization: number
  estimatedTokens: number
  contextLength: number
  action: 'proceed' | 'externalize' | 'compact'
  /** Retrieval mode in effect: 'hybrid' (vector+BM25), 'vector', or 'keyword'. */
  indexMode?: 'hybrid' | 'vector' | 'keyword'
  /** True when embeddings are unavailable and retrieval fell back to keyword-only. */
  indexDegraded?: boolean
  /** The mode actually used on the most recent query. */
  lastQueryMode?: 'hybrid' | 'vector' | 'keyword'
}

export type ContextWarningEvent = {
  type: 'context.warning'
  utilization: number
  message: string
}

export type PriorSessionContext = {
  priorGoal: string
  priorStatus: string
  priorDate: string
  openThreads: { priority: string; description: string }[]
}

export type MemoryRecalledEvent = {
  type: 'memory.recalled'
  memories: { type: string; content: string; confidence?: string }[]
  sessionContext?: PriorSessionContext
}

export type MemoryWrittenEvent = {
  type: 'memory.written'
  kind: 'handoff' | 'ledger_update'
  summary: string
}

export type WorkflowStatusEvent = {
  type: 'workflow.status'
  active: boolean
  workflow: string | null
  phase: string | null
  displayName: string | null
}

export type GovernanceStatusEvent = {
  type: 'governance.status'
  health: string
  s3s4Balance: string
  toolSuccessRate: number
  stuckTurns: number
  varietyRatio?: number
  /** P1.5: rolling-window distinguishable-state count — the windowed
   *  counterpart to the monotone varietyRatio; both logged for Phase 3. */
  varietyWindowed?: number
  varietyBalance?: string
  /** Signals v2 (F165): alerts in the last 20 turns. */
  algedonicAlerts?: number
  /** F165: the cumulative count (v1's algedonicAlerts). */
  algedonicAlertsTotal?: number
  /** F165: per-turn signal vector version; absent on a v1 frame. */
  signalsVersion?: number
  /** Mirrors AxiomHealth in vsm/types.ts (emit sends the object, not a string). */
  axiomHealth?: { holding: number; total: number; violations: string[] }
  /** K (observation only): the 3-4-5 homeostat's metasystem reading; mirrors the
   *  `metasystem` field of GovernanceReport in vsm/types.ts (this file stays
   *  import-free). Null when it could not be computed. */
  metasystem?: {
    s3Pressure: number
    s4Pressure: number
    s5Engagement: number
    balance: string
    s5Favor: string
    coherence: number
  } | null
  /** M (observation only): cumulative SLA violations counted by the algedonic channel. */
  slaViolations?: number | null
  /** Beer's productivity (actuality over capability), recorded only: S5's rule
   *  input stays held at a neutral value (F270). Null before any task is attempted. */
  productivity?: number | null; channels?: PairChannelsFrame | null; thinkingCap?: ThinkingCapFrame | null
  consecutiveUnstable?: number
  agreementRatio?: number
  /** Per-turn H1-H8 prediction tracker snapshot (P1.2). Mirrors
   *  PredictionSnapshot in vsm/types.ts — keep in sync (this file stays
   *  import-free by convention). */
  predictions?: {
    open: number
    completed: number
    stats: {
      hypothesis: string
      total: number
      correct: number
      hitRate: number
      confidenceInterval: [number, number]
      nullBaselineRate: number
      /** 'measured' — the predicate scored at untriggered points in this
       *  session; 'assumed' — the hand-written constant. A significance verdict
       *  against an assumed baseline is a verdict against a guess, so the wire
       *  carries the provenance and the display must show it. */
      nullBaselineSource: 'measured' | 'assumed'
      nullBaselineSamples: number
      significantlyBetter: boolean
    }[]
  }
  /** Per-turn S4 reflector + task classification snapshot (P1.3). Mirrors
   *  S4Snapshot in vsm/types.ts — keep in sync (this file stays import-free).
   *  taskType is deliberately widened to `string` on the wire; do not copy
   *  the TaskType union here. */
  s4?: {
    scores: { progress: number; confidence: number; toolQuality: number; stuckness: number } | null
    composite: number | null
    reflectionCount: number
    taskType: string
    taskComplexity: number
  }
  /** P1.6: per-turn heterarchy state. Mirrors HeterarchySnapshot in
   *  vsm/types.ts — keep in sync (this file stays import-free). context is
   *  widened to `string` on the wire; do not copy the union here. */
  heterarchy?: {
    context: string
    commander: string
    shifted: boolean
  }
  /** P4.1: unmet-assertion fraction at turn seal; null when no active
   *  contract. Mirrors GovernanceReport.taskError (file stays import-free). */
  taskError?: number | null
  /** P4.1: CUSUM alarm state over the taskError series — widened to string
   *  on the wire; do not copy the union here. */
  errorTrend?: string | null
  /** P4.3: fingerprint repetition alarm — widened to string on the wire. */
  fingerprintAlarm?: string | null
  /** P4.3: new-path fraction this turn; null when no paths touched. */
  infoGain?: number | null
  /** P4.3: newly-passed assertions per 1k tokens; null without contract/tokens. */
  progressRate?: number | null
  /** P4.3/4(d): thrashing/exploration/floundering regime — widened to string. */
  explorationState?: string | null
  /** Mission-mode invariant state (null in interactive sessions). Mirrors
   *  InvariantSnapshot in vsm/missionInvariants.ts — keep in sync (this file
   *  stays import-free). `configuration` and `invariant` are widened to string
   *  on the wire; do not copy the unions here. */
  invariants?: {
    caps: { editGapCap: number; commitGapCap: number; revertBan: boolean; codeIndexFirst: boolean }
    configuration: string
    callsSinceSourceEdit: number
    callsSinceCommit: number
    /** Last 20 steps; `stepCount` is the full-run total. */
    steps: Array<{ callIndex: number; variable: string; from: string; to: string; restoredAfter: number | null }>
    stepCount: number
    /** Last 50 denials; `denialCount` is the full-run total. */
    denials: Array<{ callIndex: number; invariant: string; tool: string; nextCallClass: string | null }>
    denialCount: number
    /** Over ALL denials, not the window. Keys are the invariant ids
     *  (`edit-gap`/`commit-gap`/`revert`); `pending` in nextCallClassCounts is a
     *  denial whose next call has not been observed yet. */
    denialsByInvariant: Record<string, number>
    nextCallClassCounts: Record<string, number>
    /** `nextCallClassCounts` split by the invariant that denied, over ALL denials. */
    nextCallClassByInvariant: Record<string, Record<string, number>>
    /** Variables the gate has stopped denying on after three full relent
     *  cycles (the invariant ids, widened to string on the wire). */
    terminalRelents: string[]
    revertRefusals: number
    codeIndexAssisted: number
  } | null
  /** True when an `invariants` block WAS declared for this unattended task and
   *  was rejected as malformed. Without it, `invariants: null` cannot tell a
   *  mission dispatched without caps from one whose caps were thrown away. */
  invariantsRejected?: boolean
  /** Verify-first routing (Phase 2b-ii). Mirrors `VerifyFirstSnapshot` in
   *  vsm/verifyFirst.ts — keep in sync (this file stays import-free); `kind`
   *  and `outcome` are widened to string on the wire, do not copy the unions
   *  here. null whenever the session cannot route: interactive, no mission
   *  invariants, or no KEEP-GREEN assertion to run. `entries` is the last 20;
   *  `count` is the full-run total and `byKind`/`byOutcome` are over all of
   *  them. `used` counts KEEP-GREEN runs actually spent out of `budget` —
   *  cached and refused routes cost nothing and are still counted in `count`. */
  routing?: {
    budget: number
    used: number
    entries: Array<{ callIndex: number; kind: string; entropy: number | null; outcome: string; ms: number; tail: string; nextCallClass: string | null }>
    count: number
    byKind: Record<string, number>
    byOutcome: Record<string, number>
  } | null
  /** The legacy ultrastable instance's adaptation trace and viability margin
   *  (Plan 1). Capped at the last 20 steps and mapped to camelCase: the live
   *  array grows unbounded for the life of the session and its own `toJSON` is
   *  snake_case (it mirrors the Rust core byte for byte), neither of which
   *  belongs on a per-turn frame. */
  ultrastable?: {
    traceLength: number
    trace: Array<{ step: number; violations: string[]; from: unknown; to: unknown; strategy: string; restoredAfter: number | null }>
    margin: number
    /** The instance's retained-configuration table (violation pattern ->
     *  configuration that restored viability), persisted across sessions as
     *  `session-feedback` by vsm/retainedConfigStore.ts. Memory only — nothing
     *  applies it. */
    retained?: Record<string, unknown>
    /** The last stored version of this instance's table (the live `retained` may have moved since); null = nothing stored yet. */
    retainedVersion?: number | null
  } | null
  /** POSIWID, live (vsm/constraintChecks.ts checkToolClassAlignment): the
   *  session's stated purpose model against the distribution of what its
   *  executed tool calls actually were. Data, not authority — it lands on the
   *  ledger row as `posiwidLive` and is validated there before anything
   *  branches on it. null until the first call executes. */
  posiwidLive?: { divergence: number; verdict: string; dominantStated: string; dominantObserved: string; support: number } | null
  /** Brain telemetry for this model call (engine/brain): the achieved tier, how
   *  early in depth the probed layers agreed with the deepest one, and the
   *  turn's tool-token entropy digest. Data only; validated on the ledger
   *  (`--signals`) before anything reads it. null when no brain dep is wired
   *  (Ollama, or a consumer that never started); the inner fields are null
   *  until there is a sample. */
  brain?: {
    tier: string
    layerConvergence: { n: number; meanAgree: number | null; meanDepth: number | null; byLayer: Record<string, number | null> } | null
    toolEntropy: { mean: number; max: number; spikeCount: number } | null
  } | null
  suggestion: string | null
}

/** Variety-driven control signals (vsm/controlSignals.ts), one frame per
 *  iteration. Consumed by the 9161 dashboard and the ledger collector
 *  (scripts/cynco-ledger.mjs `controlSignals`); the TUI does not render it. */
export type ControlSignalsEvent = {
  type: 'control.signals'
  temperatureAdjust: number
  temperature: number
  bestOfNBudget: number
  widenToolSet: boolean
}

/** P4.3 (STATE doc Phase 4(e)): session-level regulator fidelity, emitted once
 *  when the conversation loop finishes a user message. Plain JSON; null when no
 *  contract was ever active. Mirrors RegulatorFidelity in vsm/regulatorFidelity.ts. */
export type GovernanceSessionFidelityEvent = {
  type: 'governance.session_fidelity'
  fidelity: {
    hadContract: boolean
    resolutionRate: number | null
    finalTaskError: number | null
    contractReplacements: number
  } | null
  /** IdentityGuard verdict at the same instant (vsm/identityGuard.ts).
   *  `passed` decides the session outcome; `posiwidPass` is recorded only —
   *  it earns authority through the ledger, not by assertion. */
  identityGuard?: { passed: boolean; posiwidPass: boolean; violations: string[]; details: string[] } | null
}

/** F33: the trajectory recorder has started a task, and this is the id it will
 *  file the reward under (~/.cynco/rewards/<taskId>.reward.json).
 *
 *  Emitted at task START, not at the end. The reward for a run that crashed is
 *  exactly the reward most worth joining to its mission record, and an id that
 *  only ships on a clean finish is missing whenever it matters. Everything else
 *  about the task is already recorded elsewhere; this event carries the KEY. */
export type TrajectoryTaskStartedEvent = {
  type: 'trajectory.task_started'
  taskId: string
  model: string
}

export type GovernanceRecommendationEvent = {
  type: 'governance.recommendation'
  requestId: string
  severity: 'warning'
  signal: string
  title: string
  description: string
  action: Record<string, unknown>
  /** Omitted for a revert and for an `advisory` decision (Phase 4). */
  autoApplyAfterMs?: number
  /** Per-rule earned authority of the decision behind it (engine/s5/ruleAuthority.ts). */
  authority?: 'earned' | 'advisory' | 'legacy'
}

/** Governance organ alert surfaced to the client (P1.1). Critical/high are
 *  user-visible; lower severities are log-only on the TUI side. */
export type GovernanceAlertEvent = {
  type: 'governance.alert'
  /** `warn`: a log-only advisory (mission invariants, read-loop hygiene,
   *  POSIWID). Deliberately below `critical`, which halts the daemon's
   *  one-shot path (engine/daemon/oneShot.ts). */
  severity: 'low' | 'medium' | 'high' | 'critical' | 'warn'
  message: string
  source: string
}

/**
 * Phase 2c-i: one operator note sent to a RUNNING unattended mission.
 *
 * Emitted twice for the same note, and the pair is the point. Once when it is
 * queued (`deliveredAtIteration: null`) — the acknowledgement that the busy
 * loop heard it at all — and once when it is actually handed to the model at
 * the top of a `runModelLoop` iteration, carrying that iteration's index. The
 * gap between the two frames is the operator's latency: how long their note
 * waited behind the model call that was already in flight.
 *
 * `queuedAt` is the note's identity. It is what lets the delivery frame name
 * the queued entry it belongs to (scripts/cynco-ledger.mjs `operatorNotes`)
 * rather than the ledger having to match on text — two notes with the same
 * words are two notes.
 */
/**
 * Who sent the note. `'operator'` is a person typing into the 9161 dashboard's
 * chat box mid-mission; `'driver'` is scripts/cynco-mission-driver.mjs
 * re-injecting a verbatim gate FAIL after its silence heuristic declared exit
 * while the loop was in fact still working.
 *
 * Both arrive as a `user.message` frame on the same busy guard, so the ledger
 * had no way to tell a machine's probe from a human's instruction and counted
 * both as `operatorNotes`. The frame itself carries the difference: the driver
 * declares `unattended: true` on everything it sends, the chat box never does.
 * That is the whole of the test — a third party that declared `unattended`
 * would read as `'driver'`, which is the honest reading of "a programmatic
 * sender that knows it is driving an unattended mission".
 */
export type OperatorNoteSource = 'operator' | 'driver'

export type MissionOperatorNoteEvent = {
  type: 'mission.operator_note'
  text: string
  /** ISO timestamp, and the note's key. */
  queuedAt: string
  /** Who sent it — see `OperatorNoteSource`. */
  source: OperatorNoteSource
  /** null on the queued frame; the `runModelLoop` iteration index on delivery. */
  deliveredAtIteration: number | null
  /**
   * Why this note was thrown away without ever reaching the model: `'queue
   * full'` (a newer note pushed it out) or `'mission ended'` (the unattended
   * message finished with it still queued). Absent on the queued and delivered
   * frames.
   *
   * A third frame kind rather than silence, because the alternative was worse
   * in both directions: holding the note over would splice a stale `[operator]`
   * instruction into whatever ran next — including an interactive session that
   * never asked for it — and simply dropping it would leave the ledger showing
   * a note queued and, as far as anyone could tell, delivered.
   */
  dropped?: string
}

export type SummaryInjectedEvent = {
  type: 'summary.injected'
  toolsUsed: string[]
}

// ─── Skill Events ─────────────────────────────────────────────

export type SkillSummary = { name: string; description: string; source: 'builtin' | 'workspace' }

/** Progress/result of a /skill operation (new, install, remove). */
export type SkillStatusEvent = {
  type: 'skill.status'
  action: 'new' | 'install' | 'remove'
  ok: boolean
  message: string
}

/** A skill was installed (or scaffolded) and is now available. */
export type SkillInstalledEvent = {
  type: 'skill.installed'
  name: string
  source: 'builtin' | 'workspace'
}

/** Response to /skill list — the current skill catalogue. */
export type SkillListEvent = {
  type: 'skill.list'
  skills: SkillSummary[]
}

// ─── Projects Mode Events ─────────────────────────────────────

/** The loop switched to a project chat (slug set) or back to coding (all null). */
export type ProjectOpenedEvent = {
  type: 'project.opened'
  slug: string | null
  chat: string | null
  title: string | null
}

/** The passages an assistant turn cited from the last `[Project knowledge]` block. */
export type ProjectCitationsEvent = {
  type: 'project.citations'
  chat: string
  turn: number
  citations: { n: number; filePath: string; heading: string; ordinal: number }[]
}

/** One file (knowledge, artifact or chat) was indexed into a project's store — or not, and why. */
export type ProjectIngestEvent = {
  type: 'project.ingest'
  slug: string
  filePath: string
  kind: 'knowledge' | 'artifact' | 'chat'
  indexed: boolean
  reason?: string
  chunks?: number
}

// ─── Vibe Loop Events ─────────────────────────────────────────

export type VibeStateChangedEvent = {
  type: 'vibe.state_changed'
  fromState: string
  to: string
}

export type VibeConfidenceUpdateEvent = {
  type: 'vibe.confidence_update'
  confidence: Record<string, number>
  overall: number
  reason: string
}

export type VibeTaskCompleteEvent = {
  type: 'vibe.task_complete'
  title: string
  analogy: string
  filesChanged: string[]
  suggestion: string
  previewPath?: string
}

export type VibeEscalationEvent = {
  type: 'vibe.escalation'
  problem: string
  tried: string[]
  proposal: string
  requestId: string
}

export type VibeProjectScannedEvent = {
  type: 'vibe.project_scanned'
  summary: string
  fileCount: number
  languages: string[]
}

export type VibeQuestionEvent = {
  type: 'vibe.question'
  questionId: string
  text: string
  options?: string[]
}

// ─── Sub-Agent Events ────────────────────────────────────────────

export type SubAgentSpawnedEvent = {
  type: 'subagent.spawned'
  agentId: string
  persona: string
  task: string
}

export type SubAgentToolEvent = {
  type: 'subagent.tool'
  agentId: string
  toolName: string
  status: 'success' | 'error'
  preview: string
}

export type SubAgentCompleteEvent = {
  type: 'subagent.complete'
  agentId: string
  success: boolean
  output: string
  turns: number
  tokensUsed: number
  /** The agent's own governance counts (`SubAgentResult.governanceMetrics`). Data only. */
  governanceMetrics?: {
    toolCalls: number
    toolErrors: number
    stuckTurns: number
    compactions: number
  }
}

export type SubAgentKilledEvent = {
  type: 'subagent.killed'
  agentId: string
  persona: string
  task: string
  reason: string
}

export type S2CoordinationEvent = {
  type: 's2.decision'
  decision: 'run' | 'queue' | 'wait' | 'absorb' | 'escalate' | 'kill'
  agentId: string
  reason: string
  gpuUtil: number
  queueDepth: number
}

// ─── Config/Profile Response Events ───────────────────────────────

export type ConfigCurrentEvent = {
  type: 'config.current'
  config: {
    model: string | undefined
    temperature: number
    maxOutputTokens: number
    timeout: number
    baseUrl: string
    contextLength: number | undefined
    tier: string
    tools?: { allowed?: string[]; denied?: string[] }
  }
}

export type ConfigUpdatedEvent = {
  type: 'config.updated'
  applied: Record<string, unknown>
  errors?: { field: string; message: string }[]
}

export type ProfileListEvent = {
  type: 'profile.list'
  profiles: { name: string; scope: 'user' | 'project'; active: boolean }[]
  parseErrors: { file: string; error: string }[]
}

export type ProfileValidationEvent = {
  type: 'profile.validation'
  ok: boolean
  errors: string[]
}

export type ProfileWrittenEvent = {
  type: 'profile.written'
  name: string
  path: string
}

/**
 * Session-lifetime token totals, from the server's own timings — measured
 * counts, never chars/4 estimates. Emitted cumulatively after every model
 * turn so whoever is listening (the mission driver, chiefly) holds the final
 * figure whenever the session ends, however it ends.
 *
 * `unmeasuredTurns` counts turns the server reported no cost for; those turns
 * are absent from the totals. Absent, not zero — a consumer that needs "all
 * turns" must check this field before claiming the totals are complete.
 */
export type SessionTokenStatsEvent = {
  type: 'session.tokenStats'
  /** Prompt tokens actually evaluated (llama.cpp timings.prompt_n), summed. */
  prefillTokens: number
  /** Prompt tokens served from KV cache (timings.cache_n), summed. */
  cachedTokens: number
  /** Tokens generated (timings.predicted_n), summed. */
  decodeTokens: number
  /** Guess-ahead drafts proposed (timings.draft_n), summed over the turns that
   *  reported them. A turn with no drafts adds nothing: zero here is not a claim
   *  that the server drafted nothing. F270. */
  draftTokens: number
  /** Drafts the model accepted (timings.draft_n_accepted), summed the same way. */
  draftAcceptedTokens: number
  measuredTurns: number
  unmeasuredTurns: number
}

/**
 * S5's decision for a turn — the 9161 dashboard S5 panel and the ledger
 * collector (scripts/cynco-ledger.mjs s5Decisions) read it. `toolRestriction`
 * and `modelSwitch` are the decision's `tools` and `model`: the frame keeps the
 * names its readers already use. Built by s5/decisionEvent.ts at both emit sites.
 */
export type S5DecisionEvent = {
  type: 's5.decision'
  reasoning: string
  contextAction: 'none' | 'compact' | 'warn'
  toolRestriction: string[] | null
  modelSwitch: string | null
  ruleIds: string[]
  enforced: boolean
  authority: 'earned' | 'advisory' | 'legacy'
  /** F157: 'stuck-reeval' for the stuck-loop live re-evaluation; absent for the per-message decision. */
  source?: 'stuck-reeval'
  timestamp: number
}

/** One recorded trajectory turn (training/trajectoryRecorder.ts), for the dashboard's training panel. */
export type TrajectoryTurnEvent = {
  type: 'trajectory.turn'
  taskId: string | null
  turnIdx: number
}

export type EngineEvent =
  | SessionReadyEvent
  | SessionErrorEvent
  | StreamTokenEvent
  | StreamThinkingEvent
  | MessageCompleteEvent
  | ToolStartEvent
  | ToolCompleteEvent
  | FileDiffEvent
  | ApprovalRequestEvent
  | AskRequestEvent
  | ContextStatusEvent
  | ContextWarningEvent
  | MemoryRecalledEvent
  | MemoryWrittenEvent
  | WorkflowStatusEvent
  | GovernanceStatusEvent
  | ControlSignalsEvent
  | SessionTokenStatsEvent
  | GovernanceSessionFidelityEvent
  | TrajectoryTaskStartedEvent
  | GovernanceRecommendationEvent
  | GovernanceAlertEvent
  | MissionOperatorNoteEvent
  | SummaryInjectedEvent
  | SubAgentSpawnedEvent
  | SubAgentToolEvent
  | SubAgentCompleteEvent
  | SubAgentKilledEvent
  | S2CoordinationEvent
  | VibeStateChangedEvent
  | VibeConfidenceUpdateEvent
  | VibeTaskCompleteEvent
  | VibeEscalationEvent
  | VibeProjectScannedEvent
  | VibeQuestionEvent
  | ConfigCurrentEvent
  | ConfigUpdatedEvent
  | ProfileListEvent
  | ProfileValidationEvent
  | ProfileWrittenEvent
  | ToolsListEvent
  | WizardResponseEvent
  | WebSearchResultEvent
  | ToolcallTransportEvent
  | SnapshotTakenEvent
  | SnapshotRestoredEvent
  | SkillStatusEvent
  | SkillInstalledEvent
  | SkillListEvent
  | ProjectOpenedEvent
  | ProjectCitationsEvent
  | ProjectIngestEvent
  | UiRenderEvent
  | UiImageEvent
  | S5DecisionEvent
  | TrajectoryTurnEvent
  | ModelServingEvent

// ─── TUI → Engine Commands ─────────────────────────────────────

export type UserMessageCommand = {
  type: 'user.message'
  text: string
  cwd?: string  // Optional: change working directory for this message
  /** P4.2: optional harness-supplied DoD contract (mission mode — the brief's
   *  check script is the contract). Applied before intent auto-create.
   *  Inlined type: this file stays import-free. `assertions` is loosely typed
   *  here as `string[]` — in practice an entry can also arrive as the withheld
   *  `{ text, command, timeoutMs?, role? }` object form (`HarnessAssertion` in
   *  engine/tools/contract.ts; `role: 'keep-green'` marks the sidecar's
   *  keep-green assertion so Task 6 can find it without depending on index). */
  contract?: { title: string; brief?: string; assertions: string[] }
  /** Finding (ag): instrument files for THIS task — read-only, not workspace.
   *  The harness names them because only the harness knows them: the brief it
   *  wrote, the gate it will run. `LOCALCODE_IMMUTABLE_PATHS` could never carry
   *  this, because the harness is a WebSocket client in another process from the
   *  one that reads the environment. Absolute paths; unioned with the paths
   *  derived from `contract.assertions`; scoped to one message. */
  readOnlyPaths?: string[]
  /** No human can answer an AskUser raised while handling this message. A
   *  harness dispatches over the same socket a person would use, so the emitter
   *  is wired and the question is broadcast to an empty room; without this the
   *  run stalls for the full AskBroker timeout to learn what the dispatcher
   *  already knew. Scoped to one message. */
  unattended?: boolean
  /** Campaign-level S3 terms for THIS task, honoured only with `unattended: true`.
   *  Pacing caps become essential variables of a delivery homeostat; the revert
   *  family is refused; identifier Greps get CodeIndex prepended. Inlined type:
   *  this file stays import-free. See engine/vsm/missionInvariants.ts. */
  invariants?: { editGapCap: number; commitGapCap: number; revertBan: boolean; codeIndexFirst: boolean }
}

export type ApprovalResponseCommand = {
  type: 'approval.response'
  requestId: string
  approved: boolean
}

export type AskAnswerCommand = {
  type: 'ask.answer'
  requestId: string
  answer: string
}

/**
 * A click on a RenderUI surface (a Button, a Form submit, a FollowUps chip is
 * a plain user.message instead). `state` is the surface's current input
 * values by `name`; `context` is whatever the model put on the Button; the
 * loop turns the frame into a user turn the model reads (engine/genui/actions.ts).
 */
export type UiActionCommand = {
  type: 'ui.action'
  surfaceId: string
  action: string
  label?: string
  context?: Record<string, unknown>
  state?: Record<string, unknown>
  /** What the page shows as the user's own bubble, when the model supplied one. */
  userMessage?: string
}

export type SlashCommand = {
  type: 'command'
  command: string
  args?: string
}

export type AbortCommand = {
  type: 'abort'
}

/** The TUI's clean shutdown (tui/localcode_tui/bridge.py send_session_end); main.ts writes the continuity handoff on it. */
export type SessionEndCommand = {
  type: 'session.end'
}

export type FileOpenCommand = {
  type: 'file.open'
  path: string
}

export type ConfigUpdateCommand = {
  type: 'config.update'
  patches: Record<string, unknown>
}

export type ConfigGetCommand = {
  type: 'config.get'
}

export type ProfileListCommand = {
  type: 'profile.list'
}

export type ProfileActivateCommand = {
  type: 'profile.activate'
  name: string
}

export type ProfileWriteCommand = {
  type: 'profile.write'
  name: string
  yaml: string
}

export type ProfileValidateCommand = {
  type: 'profile.validate'
  yaml: string
}

export type ToolsListCommand = {
  type: 'tools.list'
}

export type WizardQueryCommand = {
  type: 'wizard.query'
  requestId: string
  prompt: string
  systemPrompt?: string
}

export type WebSearchCommand = {
  type: 'web.search'
  requestId: string
  queries: string[]
}

// ─── Vibe Loop Commands ───────────────────────────────────────

export type VibeStartCommand = {
  type: 'vibe.start'
  mode: 'new' | 'continue' | 'fix' | 'explain'
  description?: string
}

export type VibeAnswerCommand = {
  type: 'vibe.answer'
  questionId: string
  answer: string
}

export type VibeActionCommand = {
  type: 'vibe.action'
  action: 'accept_suggestion' | 'something_else' | 'fix' | 'done' | 'skip' | 'just_build'
  text?: string
}

export type VibeEscalationResponseCommand = {
  type: 'vibe.escalation_response'
  requestId: string
  action: 'fix' | 'skip' | 'explain'
}

export type ProjectOpenCommand = {
  type: 'project.open'
  slug: string | null
  chat?: string
}

export type WebSearchResultEvent = {
  type: 'web.search.result'
  requestId: string
  results: string
}

export type WizardResponseEvent = {
  type: 'wizard.response'
  requestId: string
  text: string
  error?: string
}

export type ToolsListEvent = {
  type: 'tools.list'
  tools: { name: string; description: string; tier: string; enabled: boolean }[]
}

export type TUICommand =
  | UserMessageCommand
  | ApprovalResponseCommand
  | AskAnswerCommand
  | SlashCommand
  | AbortCommand
  | SessionEndCommand
  | FileOpenCommand
  | ConfigUpdateCommand
  | ConfigGetCommand
  | ProfileListCommand
  | ProfileActivateCommand
  | ProfileWriteCommand
  | ProfileValidateCommand
  | ToolsListCommand
  | WizardQueryCommand
  | WebSearchCommand
  | VibeStartCommand
  | VibeAnswerCommand
  | VibeActionCommand
  | VibeEscalationResponseCommand
  | ProjectOpenCommand
  | UiActionCommand

// ─── Helpers ────────────────────────────────────────────────────

export function serializeEvent(event: EngineEvent): string {
  return JSON.stringify(event)
}

/**
 * Parse a frame off the bridge socket, or null if it is not a command.
 *
 * The shape check lives in commandSchema.ts and is the same one the dashboard
 * socket runs. This used to be `'type' in obj` and a cast, which made every
 * field the engine went on to read — `text`, `command`, `approved`, `patches` —
 * `any` in practice; `approved: 'no'` approved the tool call.
 */
export type ParsedCommand =
  | { ok: true; command: TUICommand }
  | { ok: false; reason: string }

/**
 * Parse a frame and, when it is refused, say why in a value the caller can send
 * back down the socket.
 *
 * The refusal used to go to `console.warn` and nowhere else. That is a log line
 * in the engine's stdout, which the sender cannot read — so a refused frame and
 * a healthy engine that has not answered yet are the same observation to a
 * client, and the client's only recourse is to wait out its timeout. A mission
 * driver did exactly that for thirteen minutes against a validator that had
 * refused instantly and correctly (F32). Same shape as F19: the engine knew, and
 * had no way to say it.
 */
export function parseCommandResult(json: string): ParsedCommand {
  let obj: unknown
  try {
    obj = JSON.parse(json)
  } catch {
    return { ok: false, reason: 'frame is not valid JSON' }
  }
  const result = validateCommand(obj)
  if (!result.ok) return { ok: false, reason: result.reason }
  return { ok: true, command: result.command }
}

export function parseCommand(json: string): TUICommand | null {
  const result = parseCommandResult(json)
  if (!result.ok) {
    console.warn(`[bridge] REFUSED command frame: ${result.reason}`)
    return null
  }
  return result.command
}

// ─── The model switch (defined here, at the end of the file; a member of EngineEvent above) ───

/**
 * The model this engine serves has changed (a model switch, F292): `/model <name>`, `profile.activate` or the
 * dashboard's model list. Sent once, after the switch took, to every client. `switched`: the other model's server
 * is up. `next-load`: no model was loaded (a lazy engine), and this one loads with the next message. A refusal
 * sends nothing here: the model did not change, and the refusal's own words go to the chat.
 */
export type ModelServingEvent = {
  type: 'model.serving'
  /** The profile now served; null when the engine runs on no profile's name. */
  profile: string | null
  model: string
  /** The context the model is served with: the budget the loop compacts against from now on. */
  contextLength: number
  state: 'switched' | 'next-load'
}

/**
 * `governance.status.channels` (F300, observation only): the six vertical channels of the pair
 * agent and generating, as of the model call the frame rides on, with the agent's tree by name.
 * Mirrors what `CyberneticsGovernance.getGeneratingChannels` returns: `PairChannelsSnapshot` of
 * vsm/channelLoads.ts, which says what each load counts, and `tree` (this file stays import-free). A
 * capacity nobody measured is null, and so are `utilization` and `overloaded` with it. The keys
 * are the cybernetics library's `VerticalChannel` names. It is declared here, after every other
 * type of the file, so that adding it moved no line the package documents name.
 */
export type PairChannelFrame = {
  load: number | null
  unit: string
  capacity: number | null
  utilization: number | null
  overloaded: boolean | null
  /** What carries the channel today; null where nothing does. */
  carrier: string | null
  parts?: Record<string, number | null>
}
export type AgentTreeFrame = { name: string; children: AgentTreeFrame[] }
export type PairChannelsFrame = {
  pair: 'agent/generating'
  /** The agent's node and its operational units: `agent`, holding `generating` and `acting`. */
  tree: AgentTreeFrame
  /** Model calls this session's governance has sealed. */
  calls: number
  S3Command: PairChannelFrame
  S2Coordination: PairChannelFrame
  S3StarAudit: PairChannelFrame
  EnvironmentalInteraction: PairChannelFrame
  S1UpwardVariety: PairChannelFrame
  AlgedonicAlerts: PairChannelFrame
}

/**
 * The thinking cap of the model call a `governance.status` frame seals: what System 3 decided
 * the call might spend reasoning, why, and what the call did under it. Mirrors
 * `ThinkingCapSnapshot` of vsm/thinkingCap.ts (this file stays import-free). Null on the frame
 * when no decision was made: the switch is off (`LOCALCODE_THINKING_CAP=fixed`), the provider is
 * not llama.cpp, or the launch states no positive reasoning budget. Declared at the end of the
 * file for the reason `PairChannelFrame` gives.
 */
export type ThinkingCapFrame = {
  /** The regulator's cap for the call, in tokens, inside `floor`..`ceiling`. */
  cap: number
  floor: number
  /** The launch's `--reasoning-budget`: the profile's `reasoning_budget`. */
  ceiling: number
  /** The rule that decided, by name (`ThinkingCapRule`). */
  rule: string
  /** Why, in words. */
  reason: string
  moved: 'raised' | 'lowered' | 'held'
  /** False when the decision was only recorded (an unattended run without the operator's word). */
  enforced: boolean
  authority: 'earned' | 'advisory' | 'legacy'
  /** The cap the request carried, as the provider reported it back; null when the launch budget alone bounded the call. */
  onRequest: number | null
  /** Reasoning tokens the call spent; null when nothing measured them. */
  reasoningTokens: number | null
  /** The provider asked the model server to end the reasoning. */
  endedByCap: boolean
  /** Whether the reasoning then stopped near the cap; null when no cap was reached. */
  held: boolean | null
  /** From the request to the first answer token, in milliseconds; null when none came. */
  firstAnswerMs: number | null
}
