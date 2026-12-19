/**
 * Cybernetics-backed governance layer.
 *
 * Replaces hand-rolled counters with the real @cybernetics/core library:
 * - VarietyEngine for Ashby's Law (both sides: task complexity + tool variety)
 * - AlgedonicSignal for pain/pleasure alerts
 * - VSMNode for recursive viable system hierarchy
 * - Beer's variety balance equations for S3/S4
 *
 * The level this file governs is ONE AGENT (the main conversation, or a sub-agent):
 *
 *   an agent
 *   ├─ generating   turns context into tokens (the model call)
 *   └─ acting       runs tools
 *
 * Those two are the agent's operational units, and `agentNode` holds them as its children
 * (docs/decisions/2026-11-30-cybernetic-inference-engine-design.md, slice 0; F300). Until
 * 2026-12-08 the node had no children and nothing read it, and this header named only acting.
 *
 * Maps to Beer's VSM, at the level of the agent:
 *   S1 = generating and acting. What is measured of acting is each tool execution; what is
 *        measured of generating is each model call, through the six channels of the pair
 *        (engine/vsm/channelLoads.ts). Neither unit has five systems of its own yet.
 *   S2 = tool coordination / conflict detection (anti-oscillation)
 *   S3 = internal resource allocation (which tools, how much context)
 *   S4 = environment scanning (task complexity, user intent classification)
 *   S5 = policy/identity (expertise level, project goals, safety rules)
 */

// Import from the cybernetics library (vendored in-repo)
import {
  variety,
  vsm,
  events,
  foundations,
  NodeId,
} from '../cybernetics-core/src/index.js'
import { getEventBus } from './eventBus.js'
import { importParams } from './governanceParams.js'
import { computeControlSignals, type ControlSignals } from './controlSignals.js'
import { AlgedonicIntegration } from './algedonicIntegration.js'
import { HomeostatIntegration } from './homeostatIntegration.js'
import { FeedbackControlIntegration, type FeedbackActions } from './feedbackControl.js'
import { PerformanceMetricsIntegration } from './performanceMetrics.js'
import { AutopoiesisIntegration } from './autopoiesisIntegration.js'
import { ConstraintChecksIntegration } from './constraintChecks.js'
import { HeterarchyIntegration, type SystemContext } from './heterarchyIntegration.js'
import { ConversationTheoryIntegration } from './conversationTheory.js'
import { ObserverEffectsIntegration } from './observerEffects.js'
import { ConfigPopulation } from './population.js'
import { EssentialVariableRegistry } from './essentialVariables.js'
import { SessionHomeostat } from './sessionHomeostat.js'
import { S4Reflector } from './s4Reflector.js'
import { IdentityGuard } from './identityGuard.js'
import { AutopoiesisVerifier } from './autopoiesisVerifier.js'
import { StrategyMemory } from './strategyMemory.js'
import { PredictionTracker } from './predictionTracker.js'
import { InterventionTracker } from './interventionTracker.js'

import type { GovernanceReport, GovernanceAlert } from './types.js'
import { WindowedVarietyMeter, toolCallFingerprint } from './windowedVariety.js'
import { TaskModel } from './taskModel.js'
import { FingerprintRepetitionDetector } from './fingerprintRepetition.js'
import { TurnNoveltyMeter } from './turnNovelty.js'
import { ProgressModel } from './progressModel.js'
import { classifyExploration } from './explorationState.js'
import { RegulatorFidelityTracker } from './regulatorFidelity.js'
import { globalContract } from '../tools/contract.js'
// Statically imported, not require()d from inside the constructor. A runtime
// require of a relative TS path resolves under Bun and not under the vitest
// transform, so the DB silently failed to init in half the test suite — every
// governance-level test of a persisted row was really testing the no-database
// branch. The construction below is still guarded; only the resolution moved.
import { GovernanceDB } from './governanceDb.js'
import { getJournal } from '../training/decisionJournal.js'
import { makeJournalEntry } from '../training/types.js'
import { cyncoHome } from '../paths.js'
import { join } from 'path'
import { RetainedConfigStore } from './retainedConfigStore.js'
import {
  ACTING, GENERATING, PairChannels, countTerms, treeOf,
  type GeneratingCall, type GeneratingTerms, type PairChannelsSnapshot, type TreeSnapshot,
} from './channelLoads.js'
import { SPARE_WINDOW, decideThinkingCap, sealThinkingCall, thinkingCapBounds, type ThinkingCallReading, type ThinkingCallSealed, type ThinkingCapDecision, type ThinkingCapSignals, type ThinkingCapSnapshot } from './thinkingCap.js'

// ─── Task Complexity Estimator (S4: environment scanning) ─────

// NOTE: mirrored by S4Snapshot.taskType in vsm/types.ts (types.ts stays
// import-free by convention). Keep the unions in sync.
type TaskType = 'simple_query' | 'file_operation' | 'code_generation' | 'debugging' | 'multi_step' | 'architectural'

function classifyTask(userMessage: string): { type: TaskType; complexity: number } {
  const msg = userMessage.toLowerCase()
  const wordCount = msg.split(/\s+/).length

  // Architectural: mentions design, architecture, refactor, system
  if (/\b(architect|design|refactor|restructur|system|pattern)\b/.test(msg)) {
    return { type: 'architectural', complexity: 8 }
  }
  // Multi-step: mentions multiple actions or "and then"
  if (/\b(and then|first.*then|step \d|multiple|several)\b/.test(msg) || wordCount > 50) {
    return { type: 'multi_step', complexity: 6 }
  }
  // Debugging: mentions error, bug, fix, broken, crash
  if (/\b(error|bug|fix|broken|crash|fail|debug|wrong)\b/.test(msg)) {
    return { type: 'debugging', complexity: 5 }
  }
  // Code generation: mentions create, build, implement, add, write
  if (/\b(create|build|implement|add|write|generate|make)\b/.test(msg)) {
    return { type: 'code_generation', complexity: 4 }
  }
  // File operation: mentions read, edit, file, change
  if (/\b(read|edit|file|change|modify|update|delete|move)\b/.test(msg)) {
    return { type: 'file_operation', complexity: 2 }
  }
  // Simple query
  return { type: 'simple_query', complexity: 1 }
}

/** F165: the per-turn signal vector's version. 2 = consecutiveUnstable is a reachable, bounded streak and algedonicAlerts is windowed
 *  (the cumulative reading is algedonicAlertsTotal); rows without it are v1. 3 (F321) = v2 with the share of thought behind S4 pressure read
 *  true: it read about half, so homeostat readings step at this version. The hindcast still trains on v2 (scripts/cynco-hindcast.mjs). */
export const SIGNALS_VERSION = 3
/** F165: consecutiveUnstable never reports more than this. */
export const CONSECUTIVE_UNSTABLE_CAP = 50
/** F165: algedonicAlerts counts the alerts raised in this many turns. */
export const ALGEDONIC_WINDOW_TURNS = 20

// ─── Cybernetics Governance Layer ─────────────────────────────

/** tok/s samples kept for the model latency trend (`getLatencyTrend`). */
const LATENCY_TREND_WINDOW = 10

export class CyberneticsGovernance {
  // Real cybernetics components
  private varietyEngine: InstanceType<typeof variety.VarietyEngine>
  /** The agent, with its two operational units as children: generating and acting (F300). */
  private agentNode: InstanceType<typeof vsm.VSMNode>
  /** The six channels between the agent and generating, fed once per sealed model call. */
  private generatingChannels = new PairChannels()
  /** Pain from generating (a model error, a timeout) since the last sealed call. */
  private generatingPains = 0
  private onAlert?: (alert: GovernanceAlert) => void

  // Event bus — backbone for all cybernetics events
  private eventBus: InstanceType<typeof events.EventBus>
  private nodeId: InstanceType<typeof NodeId>
  // Algedonic — real pain/pleasure signaling with kill switch
  private algedonicIntegration: AlgedonicIntegration
  // Homeostat — Ashby's ultrastable system for S3/S4/context balance
  private homeostatIntegration: HomeostatIntegration
  // Feedback control — PID, context loop, ultrastable system
  private feedbackControl: FeedbackControlIntegration
  private lastFeedbackActions: FeedbackActions | null = null
  // Retained-configuration store shared by every ultrastable instance
  private retainedStore: RetainedConfigStore
  // Performance metrics — Achievement + CUSUM drift detection
  private performanceMetrics: PerformanceMetricsIntegration
  // Autopoiesis — self-modification governance
  private autopoiesisIntegration: AutopoiesisIntegration
  // Constraints — autonomy, POSIWID, freedom
  private constraintChecks: ConstraintChecksIntegration
  // Heterarchy — dynamic authority based on context
  private heterarchyIntegration: HeterarchyIntegration
  // Conversation theory — teachback, agreement
  private conversationTheory: ConversationTheoryIntegration
  // Last user message recorded as a teachback exchange — agreement is a
  // property of dialogue; the same prompt repeated across internal turns
  // (one-shot missions) must count as ONE exchange, not one per turn.
  private _lastRecordedUserMessage: string | null = null
  // Observer effects — measurement divergence, eigenform
  private observerEffects: ObserverEffectsIntegration
  // Autopoietic governance components
  private _population: ConfigPopulation | null = null
  private _registry = new EssentialVariableRegistry()
  private _sessionHomeostat: SessionHomeostat | null = null
  private _reflector = new S4Reflector()
  private _identityGuard = new IdentityGuard()
  private _autopoiesisVerifier = new AutopoiesisVerifier()
  private _activeStrategy: string = ''
  private _strategyMemory: StrategyMemory = new StrategyMemory()
  private _db?: import('./governanceDb.js').GovernanceDB
  private _sessionId = `session-${Date.now()}`
  private _predictionTracker: PredictionTracker
  private _interventionTracker = new InterventionTracker()

  // Axiom health — last computed Beer axiom check results
  private lastAxiomHealth: { holding: number; total: number; violations: string[] } = { holding: 0, total: 0, violations: [] }

  // Ablation toggle — when true, governance is a no-op passthrough
  private readonly _ablated: boolean
  private _paused: boolean = false
  // Heterarchy: last computed commander
  private lastCommander: string = 'S3'
  private lastContext: SystemContext = 'normal'
  private lastCommanderShifted = false
  // Observer divergence — last computed S3/S4 divergence on success_rate
  private lastObserverDivergence: number | null = null

  private windowedVariety = new WindowedVarietyMeter()
  private taskModel = new TaskModel()
  // P4.3: remaining VI.3 signals — measurement only, no authority (Phase 3 gauntlet first)
  private fingerprintRepetition = new FingerprintRepetitionDetector()
  private turnNovelty = new TurnNoveltyMeter()
  private progressModel = new ProgressModel()
  private regulatorFidelity = new RegulatorFidelityTracker()

  // Metrics tracking
  private toolHistory: { name: string; success: boolean; latencyMs: number }[] = []
  private turnCount = 0
  private stuckCount = 0
  private lastResponses: string[] = []
  private lastToolSignatures: string[] = []
  // Param-aware call signatures (name + input) — used ONLY by stuck detection.
  // lastToolSignatures stays name-only for C7 / predictions consumers.
  private lastToolCallSigs: string[] = []
  private currentTaskComplexity = 1
  private currentTaskType: TaskType = 'simple_query'
  private _workflowReadOnlyPhase = false
  private _toolsRestricted = false
  private _nudgeInjectedThisTurn = false
  private _temperatureLoweredThisTurn = false
  private _contractCreatedThisTurn = false
  private _consecutiveReadsSameFile = 0
  private _lastReadFile = ''
  private _thinkingTokensLastTurn = 0
  private _s4ReflectionRanThisTurn = false
  private _lastTokPerSec = 0
  /** Raw tok/s per measured model call, newest last; the latency trend is read off these.
   *  `setTokPerSec` is their one feeder (F301). */
  private tokPerSecSamples: number[] = []
  private lastVarietyRatio = 1.0
  private consecutiveUnstableCount = 0
  /** F165: cumulative alert count at each of the last 21 turn seals. */
  private alertTotalsAtSeal: number[] = []
  private alertTotalAtConstruction = 0
  private varietyAttenuators: InstanceType<typeof variety.Attenuator>[]
  private varietyAmplifiers: InstanceType<typeof variety.Amplifier>[]

  constructor(onAlert?: (alert: GovernanceAlert) => void) {
    this.onAlert = onAlert
    this._ablated = process.env._ABLATION_VSM_DISABLED === '1'
    this.eventBus = getEventBus()
    this.alertTotalAtConstruction = this.algedonicAlertTotal()
    this.nodeId = new NodeId()
    this._predictionTracker = new PredictionTracker(this._sessionId)

    // Load optimized params if available
    const paramsPath = process.env.LOCALCODE_OPTIMIZED_PARAMS
    if (paramsPath) {
      try {
        const fs = require('fs')
        const params = JSON.parse(fs.readFileSync(paramsPath, 'utf-8'))
        importParams(params, 'optimized-params-file')
        console.log(`[vsm] Loaded optimized params from ${paramsPath}`)
      } catch (e) {
        console.log(`[vsm] Could not load params: ${e}`)
      }
    }
    this.algedonicIntegration = new AlgedonicIntegration(this.nodeId)
    this.homeostatIntegration = new HomeostatIntegration(this.nodeId)
    // Cross-session memory of every ultrastable instance (vsm/retainedConfigStore.ts).
    // Constructing the store touches nothing on disk; the session-feedback
    // instance reads its table here and conversationLoop writes it at session end.
    this.retainedStore = new RetainedConfigStore(join(cyncoHome(), 'retained'))
    this.feedbackControl = new FeedbackControlIntegration({ retainedStore: this.retainedStore })
    this.performanceMetrics = new PerformanceMetricsIntegration(this.nodeId)
    this.autopoiesisIntegration = new AutopoiesisIntegration(this.nodeId)
    this.constraintChecks = new ConstraintChecksIntegration(this.nodeId)
    this.heterarchyIntegration = new HeterarchyIntegration()
    this.conversationTheory = new ConversationTheoryIntegration()
    this.observerEffects = new ObserverEffectsIntegration(this.nodeId)

    // Autopoietic: load population if available
    try {
      const os = require('os')
      const path = require('path')
      const popDir = path.join(cyncoHome(), 'population')
      const fs = require('fs')
      if (fs.existsSync(path.join(popDir, 'config_00.json'))) {
        this._population = ConfigPopulation.load(popDir)
        this._strategyMemory = StrategyMemory.load(popDir)
        const selected = this._population.selectViable()
        importParams(selected.params, `population-config-${selected.index}`)
        this._activeStrategy = selected.strategy ?? ''
        this._population.maintainVariety(selected.index)
        console.log(`[vsm] Population: selected config_${String(selected.index).padStart(2, '0')} (viable=${selected.viable}, gen=${selected.generation})`)
        if (this._activeStrategy) console.log(`[vsm] Strategy: ${this._activeStrategy.slice(0, 80)}...`)
        const memSummary = this._strategyMemory.getSummaryForReflection()
        if (memSummary) console.log(`[vsm] Memory: ${this._strategyMemory['history'].length} prior sessions`)
      }
    } catch (e) {
      console.log(`[vsm] No population found, using default/optimized params`)
    }
    this._sessionHomeostat = new SessionHomeostat(this._registry)

    // Initialize variety engine — tracks the Ashby balance
    this.varietyEngine = new variety.VarietyEngine()
    this.varietyEngine.setInputCount(1)
    this.varietyEngine.setFilterCount(0)
    this.varietyEngine.setActiveTheories(0)
    this.varietyEngine.recalculate()

    // Initialize attenuator/amplifier chains for information-theoretic variety
    this.varietyAttenuators = [
      new variety.Attenuator('denied_tools', 0.1, 'Profile-denied tools reduce available variety'),
      new variety.Attenuator('context_budget', 0.0, 'Context pressure constrains tool variety'),
    ]
    this.varietyAmplifiers = [
      new variety.Amplifier('tool_diversity', 1.0, 'Diverse tool usage amplifies regulatory variety'),
      new variety.Amplifier('subagent_capacity', 1.0, 'Sub-agent spawning expands response capacity'),
    ]

    // The agent as a viable system, and the two units it contains (F300). Observation only:
    // nothing reads the tree to decide anything.
    this.agentNode = new vsm.VSMNode('agent')
    this.agentNode.addChild(new vsm.VSMNode(GENERATING))
    this.agentNode.addChild(new vsm.VSMNode(ACTING))

    // Initialize governance database for cross-session learning
    try {
      const os = require('os')
      const path = require('path')
      const dbDir = path.join(cyncoHome(), 'governance')
      require('fs').mkdirSync(dbDir, { recursive: true })
      this._db = new GovernanceDB(path.join(dbDir, 'governance.db'))
      console.log('[vsm] GovernanceDB initialized')
    } catch (e) {
      console.log(`[vsm] GovernanceDB failed to init: ${e}`)
    }
  }

  onToolResult(name: string, success: boolean, latencyMs: number, _output?: string, input?: unknown,
               opts?: { governanceDenial?: boolean; repeatInCall?: boolean }): void {
    // Reset stuck counter on successful write/edit/bash operations
    // These represent actual progress — the model is doing real work
    if (success && ['Write', 'Edit', 'MultiEdit', 'Bash', 'ApplyPatch'].includes(name)) {
      this.stuckCount = 0
    }
    if (!success && !opts?.governanceDenial) this.thinkingCapToolsFailed = true

    // Always track basic metrics even when ablated (for measurement)
    this.toolHistory.push({ name, success, latencyMs })
    if (this.toolHistory.length > 50) {
      this.toolHistory = this.toolHistory.slice(-50)
    }
    // Feed the null-baseline sampler. Here rather than in onTurnComplete because
    // the predicates are per tool call, and a turn calling five tools is five
    // observations, not one.
    this._predictionTracker.observeToolCall(name)
    // Track tool signatures for smarter stuck detection
    this.lastToolSignatures.push(name)
    if (this.lastToolSignatures.length > 5) this.lastToolSignatures = this.lastToolSignatures.slice(-5)
    // Stuck means repeating the SAME call (name + params), not the same tool.
    // Real incident 2026-06-12: a mission calling Mfl with different queries
    // climbed to stuck=15 and HALTed mid-answer because signatures were name-only.
    this.lastToolCallSigs.push(toolCallFingerprint(name, input))
    if (this.lastToolCallSigs.length > 5) this.lastToolCallSigs = this.lastToolCallSigs.slice(-5)
    // P1.5: windowed distinguishable-state counting — measurement, so it
    // stays in the always-track zone (needed from ablated runs too).
    this.windowedVariety.recordCall(name, input)
    // P4.3: fingerprint repetition + path novelty — measurement, so they
    // stay in the always-track zone (needed from ablated runs too).
    this.fingerprintRepetition.recordCall(name, input)
    const touchedPath = (input as any)?.file_path ?? (input as any)?.path
    if (typeof touchedPath === 'string' && touchedPath) {
      this.turnNovelty.recordPath(touchedPath)
    }
    if (this._ablated || this._paused) return // Skip all governance when ablated or paused

    // Route through real algedonic channel
    const action = this.algedonicIntegration.recordToolResult(name, success, latencyMs, opts)

    // Emit domain event
    this.eventBus.emit(events.DomainEvent.algedonicFired(
      this.nodeId,
      success ? 'Pleasure' as any : 'Pain' as any,
      success ? 'Info' as any : 'Warning' as any,
      `Tool ${name}: ${success ? 'success' : 'failure'} (${latencyMs}ms)`,
    ))

    // Escalate immediate-action signals. A denial is named as one: reading
    // "Tool Read failure" against a Read the engine itself refused sent a live
    // 2026-07-28 diagnosis looking for a broken filesystem for ten minutes.
    const what = opts?.governanceDenial ? `Tool ${name} denied by governance` : `Tool ${name} failure`
    if (action.type === 'Immediate' && this.onAlert) {
      this.onAlert({
        source: 'algedonic',
        severity: 'critical',
        message: `Critical: ${what} requires immediate attention`,
      })
    } else if (action.type === 'Delayed' && this.onAlert) {
      // The library's Delayed route carries 30 seconds (millis: 30_000); it is not waited.
      // The alert goes out at once. Kept so by the owner's decision of 2026-12-03 (decision
      // sheet row 9, docs/reviews/2026-11-30-unwired-code-decisions.md); clocks per level are
      // designed in the engine work.
      this.onAlert({
        source: 'algedonic',
        severity: 'high',
        message: `${what} — monitoring for recovery`,
      })
    }

    // S3 decision journal: governance response to tool result
    try {
      const journal = getJournal()
      if (journal) {
        const recent = this.toolHistory.slice(-20)
        const recentSuccessRate = recent.filter(t => t.success).length / Math.max(recent.length, 1)
        journal.log(makeJournalEntry({
          sessionId: 'governance',
          system: 'S3',
          input: { toolName: name, success, latencyMs, recentSuccessRate, stuckCount: this.stuckCount },
          decision: { algedonicAction: action.type },
          outcome: { toolHistoryLength: this.toolHistory.length },
        }))
      }
    } catch {}
  }

  /** Called when workspace files change — real progress detected via POSIWID. */
  onFileProgress(filesChanged: number, additions: number, deletions: number): void {
    if (filesChanged > 0) {
      this.stuckCount = 0
      console.log(`[governance] File progress: ${filesChanged} files, ${additions}+ ${deletions}- → stuck reset`)
    }
  }

  /** GSD: Goal-backward verification outcome — feeds algedonic channel. */
  onVerificationResult(passed: boolean, details?: string): void {
    if (passed) {
      // Pleasure signal — goal achieved
      this.algedonicIntegration.recordToolResult('Verification', true, 0)
      this.performanceMetrics.recordTaskCompletion()
      console.log(`[vsm] Verification PASS → pleasure signal`)
    } else {
      // Pain signal — goal NOT achieved despite tools succeeding
      this.algedonicIntegration.recordToolResult('Verification', false, 0)
      // Not a completion: `recordTaskCompletion` takes no argument and only
      // counts, so the `false` it used to be passed counted a failed
      // verification into Beer's actuality (verificationAndHealth.test.ts).
      console.log(`[vsm] Verification FAIL → pain signal: ${details?.slice(0, 80)}`)
    }
  }

  /** GSD: Context exhaustion signal — resource pressure alarm. */
  onContextCritical(utilization: number): void {
    this.algedonicIntegration.recordToolResult('ContextBudget', false, 0)
    console.log(`[vsm] Context critical (${Math.round(utilization * 100)}%) → algedonic pain`)
  }

  onTurnComplete(metrics: {
    toolsCalled: number
    thinkingTokens: number
    totalTokens: number
    latencyMs: number
    response: string
    userMessage?: string
    /** 0..1 fraction of the context window in use at turn end (2026-07-16 audit). */
    contextUtilization?: number
    /** What the server reported this turn cost. Absent when it reported nothing;
     *  passed through to the measurements row unchanged rather than defaulted,
     *  so an unmeasured turn stays visibly unmeasured. */
    cost?: import('./governanceDb.js').TurnCostRecord
    /** What went down to generating with this call and what came up with it, beyond the cost
     *  (F300). Absent from a caller that does not say; the loads that need it then read null. */
    generating?: {
      /** The stop reason the server gave. */
      stopReason?: string | null
      /** Per-token probability rows that came up with the call; 0 when none were asked for. */
      probabilityRows?: number | null
      /** The request terms the agent set away from its standing configuration. */
      terms?: GeneratingTerms | null
    }
  }): void {
    // ── Consume-on-read: snapshot + clear all per-turn flags in one place, ───
    // before any early return, so flags are never carried across turns
    // regardless of governance state.  Using local variables means the
    // prediction tracker always sees what was set during this turn.
    const nudgeInjected = this._nudgeInjectedThisTurn
    this._nudgeInjectedThisTurn = false
    const temperatureLowered = this._temperatureLoweredThisTurn
    this._temperatureLoweredThisTurn = false
    const contractCreated = this._contractCreatedThisTurn
    this._contractCreatedThisTurn = false
    const thinkingTokensAmount = this._thinkingTokensLastTurn
    this._thinkingTokensLastTurn = 0
    const s4ReflectionRan = this._s4ReflectionRanThisTurn
    this._s4ReflectionRanThisTurn = false

    this.turnCount++
    // P1.5: seal the turn's fingerprint set into the rolling window
    // (before the ablation return — measurement, not authority).
    this.windowedVariety.onTurnComplete()
    // P4.1: seal taskError/errorTrend from the global contract (before the
    // ablation return — measurement, not authority).
    this.taskModel.onTurnComplete()
    // P4.3: seal novelty + length-normalized progress (before the ablation
    // return — measurement, not authority).
    this.turnNovelty.onTurnComplete()
    this.progressModel.onTurnComplete(metrics.totalTokens)
    // P4.3/4e: observe the contract each seal for session-level regulator
    // fidelity (before the ablation return — measurement, not authority).
    this.regulatorFidelity.observe(globalContract.snapshot())
    // F300: the six channel loads of the pair agent and generating, from this call (before the
    // ablation return: measurement, not authority).
    this.observeGeneratingCall(metrics.cost, metrics.generating)
    if (this._ablated || this._paused) {
      this.sealAlertWindow()
      return
    }

    // S4: Classify task complexity from user message
    if (metrics.userMessage) {
      const classification = classifyTask(metrics.userMessage)
      this.currentTaskComplexity = classification.complexity
      this.currentTaskType = classification.type
    }

    // Update variety engine with BOTH sides of Ashby's equation:
    // - Environmental variety (S4): task complexity, attenuated by constraints
    // - Regulatory variety: tool diversity measured via Shannon entropy
    const distinctToolsUsed = new Set(this.toolHistory.slice(-10).map(t => t.name)).size
    const recentTools = this.toolHistory.slice(-10)

    // Environmental variety (S4): task complexity, attenuated by constraints
    const rawEnvironmental = this.currentTaskComplexity * 3
    const attenuatedEnvironmental = variety.attenuateChain(rawEnvironmental, this.varietyAttenuators)

    // Regulatory variety: tool diversity measured via Shannon entropy
    const toolProbs = this._toolUsageProbabilities(recentTools)
    const toolEntropy = toolProbs.length > 0 ? foundations.entropy(toolProbs) : 0

    this.varietyEngine.setInputCount(Math.round(attenuatedEnvironmental))
    this.varietyEngine.setFilterCount(0)
    this.varietyEngine.setActiveTheories(Math.max(1, Math.round(toolEntropy * 3)))
    this.varietyEngine.recalculate()

    // Observer: record measurements from S3 and S4 perspectives
    const sr = this.getSuccessRate()
    this.observerEffects.recordMeasurement('success_rate', sr, 'S3')
    this.observerEffects.recordMeasurement('success_rate',
      metrics.toolsCalled > 0 ? sr : 0.5, 'S4') // S4 sees differently when no tools

    // Check observer divergence — S3 vs S4 on success rate
    const divergenceResult = this.observerEffects.checkDivergence('success_rate', 0.2)
    this.lastObserverDivergence = divergenceResult.divergence
    if (divergenceResult.exceeds && this.turnCount > 3) {
      console.log(`[vsm] Observer divergence ${divergenceResult.divergence.toFixed(2)} > 0.2 — S3/S4 disagree`)
    }

    // Heterarchy: determine who commands
    const govReport = this.getReport()
    const context = this.heterarchyIntegration.classifyContext(
      this.stuckCount,
      govReport.s3s4Balance === 'critical',
      this.turnCount <= 2,
      metrics.toolsCalled,
    )
    const commander = this.heterarchyIntegration.whoCommands(context)
    // P1.6: persist the full heterarchy state — before this, `context` was
    // discarded and the shift flag computed-then-dropped (dead local).
    this.lastContext = context
    this.lastCommanderShifted = commander !== this.lastCommander
    this.lastCommander = commander

    // Conversation: track exchange if user message present.
    // Dedupe: only record when the user actually said something NEW —
    // one-shot mission runs replay the same prompt every internal turn.
    // On the first call that answers it, also when that call only runs tools and says nothing.
    let disagrees = false
    if (metrics.userMessage && metrics.userMessage !== this._lastRecordedUserMessage) {
      disagrees = this.conversationTheory.recordExchange(
        `turn_${this.turnCount}`,
        (metrics.response ?? '').slice(0, 200),
        metrics.userMessage.slice(0, 200),
      )
      this._lastRecordedUserMessage = metrics.userMessage
    }

    // Query agreement ratio — low agreement = user and system are diverging.
    // Require >=2 decided exchanges: the lib returns 0.0 both for "all
    // divergent" and "no data", so a tiny sample must never cause pain.
    // Pain for a message that reads as disagreement, once, and not again at each model call that answers
    // it or for the messages after it: the ratio stands until it is raised, and counted per call it was
    // two or three of the five "consecutive failures" of every turn the kill switch halted (F340).
    const agreementRatio = this.conversationTheory.getAgreementRatio()
    if (
      disagrees && agreementRatio < 0.5 && this.turnCount > 3 &&
      this.conversationTheory.getDecidedCount() >= 2
    ) {
      this.algedonicIntegration.recordToolResult('AgreementDivergence', false, 0)
      console.log(`[vsm] Agreement ratio ${agreementRatio.toFixed(2)} < 0.5 — algedonic pain`)
    }

    // Track structural coupling (user ↔ system co-drift)
    const userComplexity = this.currentTaskComplexity / 8.0 // normalize to 0-1
    const systemComplexity = metrics.toolsCalled / 5.0 // normalize
    this.autopoiesisIntegration.recordInteraction(userComplexity, systemComplexity)

    // Update performance metrics
    this.performanceMetrics.recordTaskAttempt()
    if (metrics.toolsCalled > 0) {
      this.performanceMetrics.recordTaskCompletion()
    }
    this.performanceMetrics.updateFailureRate(
      1.0 - this.getSuccessRate(),
      0.1, // expected baseline failure rate
    )

    // Update feedback control systems
    const successRate = this.getSuccessRate()
    const snap2 = this.varietyEngine.current()
    const varietyRatio = snap2?.ratio ?? 1.0
    this.lastVarietyRatio = varietyRatio
    const contextUtilization = Math.max(0, Math.min(1, metrics.contextUtilization ?? 0))
    this.lastFeedbackActions = this.feedbackControl.update(
      contextUtilization,
      1.0 - successRate,
      varietyRatio,
      successRate, // approval rate approximated by success rate
    )

    // Update homeostat with current pressures
    const s3Pressure = metrics.toolsCalled > 0 ? Math.min(metrics.toolsCalled / 5.0, 1.0) : 0.1
    const s4Pressure = metrics.thinkingTokens > 0 ? Math.min(metrics.thinkingTokens / metrics.totalTokens, 1.0) : 0.3
    this.homeostatIntegration.update(s3Pressure, s4Pressure, contextUtilization, metrics.latencyMs)

    // Track consecutive instability — used by S5 for escalation decisions.
    // F165: bounded at CONSECUTIVE_UNSTABLE_CAP. S5 escalates at >= 3; past a
    // cap the count carries no further decision, only session age — which is
    // what it measured on C9 (1…394, monotone) before the homeostat could read
    // stable at all.
    if (this.homeostatIntegration.isStable()) {
      this.consecutiveUnstableCount = 0
    } else {
      this.consecutiveUnstableCount = Math.min(this.consecutiveUnstableCount + 1, CONSECUTIVE_UNSTABLE_CAP)
    }

    // Emit variety event to EventBus
    const snap = this.varietyEngine.current()
    if (snap) {
      this.eventBus.emit(events.DomainEvent.varietyRecalculated(
        this.nodeId,
        this.currentTaskComplexity * 3, // requisite (environmental)
        snap.amplified,                  // actual (regulatory)
        snap.balance as any,
      ))
    }

    // Periodic Beer axiom checks — every 5 turns
    if (this.turnCount % 5 === 0 && this.turnCount > 0) {
      this.lastAxiomHealth = this.checkAxioms()
      if (this.lastAxiomHealth.violations.length > 0) {
        console.log(`[vsm] Axiom violations: ${this.lastAxiomHealth.violations.join(', ')}`)
      }
    }

    // Stuck detection: check BOTH response text AND tool signatures
    // Skip stuck detection during workflow read-only phases — reading IS the expected behavior
    this.lastResponses.push(metrics.response?.slice(0, 100) ?? '')
    if (this.lastResponses.length > 5) this.lastResponses = this.lastResponses.slice(-5)
    if (!this._workflowReadOnlyPhase) {
      const uniqueResponses = new Set(this.lastResponses).size
      const uniqueToolSigs = new Set(this.lastToolCallSigs).size
      // Uniform EMPTY responses are not a narration loop — tool-use turns
      // without narration text legitimately have response: ''. (2026-06-12
      // incident #3: uniform '' made responseStuck permanently true.)
      const responseStuck = this.lastResponses.length >= 3 && uniqueResponses === 1
        && this.lastResponses[0] !== ''
      const toolStuck = this.lastToolCallSigs.length >= 3 && uniqueToolSigs === 1
      // A PERIODIC loop is invisible to the two rules above, because both ask
      // whether the whole window is uniform. Measured on the L3-3.3 run
      // (trajectory task-17656b4b, turns 78-105): four byte-identical Read
      // calls then one byte-identical ContractAssertFail, repeating. The
      // 5-signature window therefore held two distinct entries on every turn,
      // toolStuck was false on every turn, and the report read
      // `tools=1.00 stuck=0` across thirty turns with filesTouched=0.
      //
      // FingerprintRepetitionDetector already measures exactly this and fired
      // 'identical' throughout. It was reported and forwarded to S5 and
      // consumed by nothing — the intervention half (P4.4) was never built.
      // Consuming it here is that half.
      const repetitionStuck = this.fingerprintRepetition.alarm() !== null
      if (responseStuck || toolStuck || repetitionStuck) {
        this.stuckCount++
      }
      // No decay branch. Stuck evidence is cleared by PROGRESS — a successful
      // mutating call (onToolResult) or real file change (recordFileProgress),
      // both of which reset to 0 outright — never by the mere absence of a
      // repetition on one turn. Decaying on absence is what made the measured
      // cycle unkillable even once the alarm was consulted: 'identical' fires on
      // 2 turns of the period-5 cycle, and -1 on the other 3 nets to -1 per
      // period. Either half of this fix alone leaves the loop invisible.
    }

    // Persist measurement to SQLite for cross-session learning
    if (this._db) {
      try {
        this._db.recordMeasurement({
          sessionId: this._sessionId,
          turn: this.turnCount,
          toolErrorRate: 1.0 - this.getSuccessRate(),
          // F302: the share of the window in use at this turn's seal, as the feedback loop
          // above read it. A constant 0 stood here, and the dashboard's session chart drew it.
          contextUtilization,
          stuckTurns: this.stuckCount,
          tokenEfficiency: 1.0,
          s4Composite: 5.0,
          cost: metrics.cost,
        })
      } catch (e) {
        // Not silent. This catch swallowed every failed measurement write for as
        // long as it existed, so a governance.db that was rejecting rows looked
        // exactly like one that was being written to — and `measurements` is the
        // only per-turn record of a session that is still running.
        console.warn(`[vsm] measurement write failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }

    // Variety mismatch alert — Ashby's Law violation
    const snapshot = this.varietyEngine.current()
    if (snapshot && snapshot.balance === 'Overload' && this.onAlert) {
      this.onAlert({
        source: 'variety',
        severity: 'medium',
        message: `Task complexity (${this.currentTaskComplexity}) exceeds tool variety (${distinctToolsUsed} tools). Model may need more diverse tool usage.`,
      })
    }

    // Algedonic: fire pain for stuck states (not just tool failures)
    if (this.stuckCount >= 3) {
      this.eventBus.emit(events.DomainEvent.algedonicFired(
        this.nodeId,
        'Pain' as any,
        'Warning' as any,
        `Stuck for ${this.stuckCount} turns without progress`,
      ))
    }

    // Intervention tracking — closed-loop PID: record which interventions
    // preceded a non-stuck (successful) turn vs a still-stuck (failed) one.
    // S3 issued a directive this turn; observe the outcome to tune intensity.
    const interventionSucceeded = this.stuckCount === 0
    if (nudgeInjected) this._interventionTracker.recordIntervention('nudge', interventionSucceeded)
    if (temperatureLowered) this._interventionTracker.recordIntervention('temperature', interventionSucceeded)
    if (contractCreated) this._interventionTracker.recordIntervention('contract', interventionSucceeded)
    if (this._toolsRestricted) this._interventionTracker.recordIntervention('toolRestriction', interventionSucceeded)

    // Prediction tracking — check triggers and evaluate
    const report = this.getReport()
    this._predictionTracker.checkTriggers(this.turnCount, {
      stuckTurns: this.stuckCount,
      toolsRestricted: this._toolsRestricted,
      nudgeInjected: nudgeInjected,
      temperatureLowered: temperatureLowered,
      recentTools: this.lastToolSignatures.slice(-5),
    })

    this._predictionTracker.checkExtendedTriggers(this.turnCount, {
      contractCreated: contractCreated,
      consecutiveReadsSameFile: this._consecutiveReadsSameFile,
      thinkingTokensLastTurn: thinkingTokensAmount,
      s4ReflectionRan: s4ReflectionRan,
    })

    this._predictionTracker.evaluateOpen(this.turnCount, report, this.lastToolSignatures)
    this.sealAlertWindow()
  }

  /** Non-Info AlgedonicFired events on the bus — the cumulative reading
   *  `algedonicAlerts` reported before F165, now `algedonicAlertsTotal`. */
  private algedonicAlertTotal(): number {
    return this.eventBus.replayFiltered(
      e => e.payload.kind === 'AlgedonicFired' && (e.payload as any).severity !== 'Info'
    ).length
  }

  /** F165: record the cumulative alert count at turn t's seal, keeping
   *  ALGEDONIC_WINDOW_TURNS + 1 seals (t-20 … t): the oldest is the baseline,
   *  so the window counts turns t-19 … t — exactly 20, not 21 (review M5). */
  private sealAlertWindow(): void {
    this.alertTotalsAtSeal.push(this.algedonicAlertTotal())
    if (this.alertTotalsAtSeal.length > ALGEDONIC_WINDOW_TURNS + 1) this.alertTotalsAtSeal.shift()
  }

  /** F165: alerts in the last ALGEDONIC_WINDOW_TURNS (20) turns as the frame reads it, after onTurnComplete
   *  (signalsVersion2.test.ts pins it). Before 21 seals the baseline is the bus count when this
   *  governor was built — the bus is engine-wide, the window is not. */
  private windowedAlgedonicAlerts(total: number): number {
    const baseline = this.alertTotalsAtSeal.length > ALGEDONIC_WINDOW_TURNS
      ? this.alertTotalsAtSeal[0]
      : this.alertTotalAtConstruction
    return Math.max(0, total - baseline)
  }

  onModelError(error: string): void {
    this.generatingPains++
    this.algedonicIntegration.recordModelError(error)
    if (this.onAlert) {
      this.onAlert({
        source: 'algedonic',
        severity: 'critical',
        message: `Model error: ${error}`,
      })
    }
  }

  onModelTimeout(ms: number): void {
    this.generatingPains++
    if (this.onAlert) {
      this.onAlert({
        source: 'algedonic',
        severity: 'high',
        message: `Model timeout after ${ms}ms`,
      })
    }
  }

  /**
   * The homeostat's metasystem reading for the report and the ledger. Observation
   * only: nothing acts on it, kept as data by the owner's decision of 2026-12-03
   * (decision sheet row 7, docs/reviews/2026-11-30-unwired-code-decisions.md). A failure
   * is logged and reported as null, never thrown into the turn's report.
   */
  private metasystemReading(): GovernanceReport['metasystem'] {
    try {
      const m = this.homeostatIntegration.getMetasystemState()
      return {
        s3Pressure: m.s3Pressure,
        s4Pressure: m.s4Pressure,
        s5Engagement: m.s5Engagement,
        balance: String(m.balance),
        s5Favor: String(m.s5Favor),
        coherence: m.coherence,
      }
    } catch (err) {
      console.warn(`[vsm] metasystem reading unavailable: ${err instanceof Error ? err.message : String(err)}`)
      return null
    }
  }

  getReport(): GovernanceReport {
    // Need substantial data before variety judgments — early sessions are all Reads
    const hasEnoughData = this.toolHistory.length >= 10
    const snapshot = hasEnoughData ? this.varietyEngine.current() : null
    const successRate = this.getSuccessRate()

    // Variety balance from the variety engine — environment against regulator.
    let varietyBalance: 'balanced' | 'underload' | 'overload'
    if (snapshot) {
      // Map library's VarietyBalance enum to governance report
      // Library values: 'Critical' | 'Overload' | 'Underload' | 'Balanced'
      switch (snapshot.balance) {
        case 'Critical':
          varietyBalance = 'overload' // severe mismatch
          break
        case 'Overload':
          varietyBalance = 'overload' // environment exceeds regulatory capacity
          break
        case 'Underload':
          varietyBalance = 'underload' // excess regulatory capacity
          break
        default:
          varietyBalance = 'balanced'
      }
    } else {
      varietyBalance = 'balanced'
    }

    // Finding (af): s3s4Balance used to be derived from that same variety
    // snapshot. The two are different measurements — variety is environment
    // against regulator, the homeostat is S3 operations against S4 intelligence
    // — and they share only two of their four state names. A variety ratio
    // outside [0.5, 2.0] reads Critical, and the observed ratios were 5.5 and
    // 7.0 because tool entropy and task complexity are not on one scale. So the
    // field read 'critical' on 287 of 308 reports across three watched runs, and
    // could never once produce 's3_dominant' or 's4_dominant' — the two values
    // ruleBasedS5's W6 branches on exclusively, which is why W6 had never fired.
    //
    // The reading was already being taken: the pressures are measured below on
    // every turn, handed to the homeostat, classified, stored and emitted as a
    // domain event that nothing read. Report it.
    const homeostatBalance = this.homeostatIntegration.getLastBalance()
    const s3s4Balance: 'balanced' | 's3_dominant' | 's4_dominant' | 'critical' =
      homeostatBalance === 'S3Dominant' ? 's3_dominant'
      : homeostatBalance === 'S4Dominant' ? 's4_dominant'
      : homeostatBalance === 'Critical' ? 'critical'
      : 'balanced'

    // Status derivation — variety alone should NOT trigger critical, need real failures.
    //
    // Measured on the C1-wave2 mission (784 turns, sealed gate PASS): the old
    // `varietyBalance === 'overload'` clause held status at 'warning' on
    // 777/784 turns, because agentic tool-use runs at varietyRatio 5.5–8.5
    // against a healthy band of [0.5, 2.0] — the band judges a chat session,
    // not a mission. A lamp lit 99% of the time on a passing run carries no
    // information, so variety no longer degrades status (the field itself is
    // still reported and visible). s3s4Balance 'critical' varied with the work
    // on that same run (196/784 turns) and was previously invisible unless
    // successRate had already collapsed — it is the mismatch signal that now
    // marks 'warning' on its own.
    let status: 'healthy' | 'warning' | 'critical'
    if (this.stuckCount >= 5 || (s3s4Balance === 'critical' && successRate < 0.5)) {
      status = 'critical'
    } else if (successRate < 0.5 || s3s4Balance === 'critical' || this.stuckCount >= 3) {
      status = 'warning'
    } else {
      status = 'healthy'
    }

    const lastScores = this._reflector.getLastScores()
    const reflectionHistory = this._reflector.getHistory()

    const taskSnapshot = this.taskModel.snapshot()
    const noveltySnapshot = this.turnNovelty.snapshot()
    const progressSnapshot = this.progressModel.snapshot()
    const algedonicAlertsTotal = this.algedonicAlertTotal()
    return {
      signalsVersion: SIGNALS_VERSION,
      status,
      varietyBalance,
      varietyRatio: this.lastVarietyRatio,
      varietyWindowed: this.windowedVariety.count(),
      taskError: taskSnapshot.taskError,
      errorTrend: taskSnapshot.errorTrend,
      fingerprintAlarm: this.fingerprintRepetition.alarm(),
      infoGain: noveltySnapshot.infoGain,
      progressRate: progressSnapshot.progressRate,
      explorationState: classifyExploration(
        this.windowedVariety.count(),
        this.turnCount,
        taskSnapshot.errorTrend,
      ),
      s3s4Balance,
      // F165: windowed. Before, this was the cumulative count (21 by the end
      // of C9 wave 1), a session-age proxy; that reading is algedonicAlertsTotal.
      algedonicAlerts: this.windowedAlgedonicAlerts(algedonicAlertsTotal),
      algedonicAlertsTotal,
      slaViolations: this.algedonicIntegration.getSlaViolationCount(),
      productivity: this.performanceMetrics.getProductivity(),
      metasystem: this.metasystemReading(),
      stuckTurns: this.stuckCount,
      consecutiveUnstable: this.consecutiveUnstableCount,
      modelLatencyTrend: this.getLatencyTrend(),
      toolSuccessRate: successRate,
      agreementRatio: this.conversationTheory.getAgreementRatio(),
      observerDivergence: this.lastObserverDivergence,
      axiomHealth: this.lastAxiomHealth,
      recentToolNames: this.getRecentToolNames(),
      tokPerSec: this._lastTokPerSec,
      predictions: {
        open: this._predictionTracker.openPredictions.length,
        completed: this._predictionTracker.completedPredictions.length,
        stats: this._predictionTracker.getStatistics(),
      },
      s4: {
        // Defensive copy — getLastScores() returns the reflector's live object;
        // the report must not alias mutable internal state.
        scores: lastScores ? { ...lastScores } : null,
        composite: reflectionHistory.at(-1) ?? null,
        reflectionCount: reflectionHistory.length,
        taskType: this.currentTaskType,
        taskComplexity: this.currentTaskComplexity,
      },
      heterarchy: {
        context: this.lastContext,
        commander: this.lastCommander,
        shifted: this.lastCommanderShifted,
      },
    }
  }

  /** P4.3/4e: session-level regulator fidelity — null if no contract was ever
   *  active this session. Called once at session end (measurement only). */
  getSessionFidelity() {
    return this.regulatorFidelity.getFidelity(this.taskModel.snapshot().taskError)
  }

  /**
   * One model call of this agent's loop finished at `tps`: the one feeder of the latency trend's
   * window (one sample per call, F301), and it moves the shown speed. Only a call that wrote tokens.
   */
  setTokPerSec(tps: number, tokenCount: number): void {
    if (tokenCount > 0 && tps > 0) {
      this.tokPerSecSamples.push(tps)
      if (this.tokPerSecSamples.length > LATENCY_TREND_WINDOW) this.tokPerSecSamples = this.tokPerSecSamples.slice(-LATENCY_TREND_WINDOW)
      this.moveShownSpeed(tps)
    }
  }

  /**
   * The model server finished a task at `tps`, by its own timing line. It moves the shown speed and
   * nothing else. It is not a sample of the latency trend (F301): the loop reports the same call
   * through `setTokPerSec`, so a line taken as a sample put every call in the ten-sample window
   * twice, and the server's tasks are also side queries, sub-agents' calls and an app's requests,
   * which are not this loop's calls.
   */
  noteServerTaskSpeed(tps: number): void {
    if (tps > 0) this.moveShownSpeed(tps)
  }

  /** The speed the report shows: an exponential moving average, so one call does not swing it. */
  private moveShownSpeed(tps: number): void {
    if (this._lastTokPerSec === 0) {
      this._lastTokPerSec = tps // first measurement
    } else {
      this._lastTokPerSec = Math.round((this._lastTokPerSec * 0.7 + tps * 0.3) * 10) / 10 // EMA
    }
  }

  /**
   * One sealed model call, onto the pair's six channels (F300). Pain that reached the agent from
   * generating since the last sealed call (a model error, a timeout) is counted with this one: the
   * call that failed never sealed.
   */
  private observeGeneratingCall(
    cost: import('./governanceDb.js').TurnCostRecord | undefined,
    said: { stopReason?: string | null; probabilityRows?: number | null; terms?: GeneratingTerms | null } | undefined,
  ): void {
    const rows = said?.probabilityRows
    const call: GeneratingCall = {
      prefillTokens: cost?.prefillTokens ?? null,
      cachedTokens: cost?.cachedTokens ?? null,
      decodeTokens: cost?.decodeTokens ?? null,
      prefillMs: cost?.prefillMs ?? null,
      decodeMs: cost?.decodeMs ?? null,
      slot: cost?.slot ?? null,
      draftTokens: cost?.draftTokens ?? null,
      draftAcceptedTokens: cost?.draftAcceptedTokens ?? null,
      stopReason: said?.stopReason ?? null,
      sensed: typeof rows === 'number' ? rows > 0 : null,
      probabilityRows: typeof rows === 'number' ? rows : null,
      terms: said?.terms ? countTerms(said.terms) : null,
      pains: this.generatingPains,
    }
    this.generatingPains = 0
    this.generatingChannels.observe(call)
  }

  /** The agent's node: its children are generating and acting (F300). */
  getAgentNode(): InstanceType<typeof vsm.VSMNode> {
    return this.agentNode
  }

  /** The agent's tree by name. */
  getAgentTree(): TreeSnapshot {
    return treeOf(this.agentNode)
  }

  /**
   * The six channel loads of the pair agent and generating, as of the last sealed call, with the
   * agent's tree by name beside them: a reading says which unit of which system it is of, and that
   * acting stands beside generating with no channel set of its own yet (F300).
   */
  getGeneratingChannels(): PairChannelsSnapshot & { tree: TreeSnapshot } {
    return { ...this.generatingChannels.snapshot(), tree: this.getAgentTree() }
  }

  private checkAxioms(): { holding: number; total: number; violations: string[] } {
    const violations: string[] = []
    const snap = this.varietyEngine.current()
    const envVariety = snap?.inputCount ?? 1
    const regVariety = snap?.amplified ?? 1

    if (!vsm.checkAxiom1(envVariety, regVariety, 0.3)) {
      violations.push('Axiom1: operational variety exceeds management capacity')
    }

    const balance = this.homeostatIntegration.getBalance()
    if (!vsm.checkAxiom2(balance.s3Pressure, balance.s4Pressure, 0.4)) {
      violations.push('Axiom2: S3/S4 variety imbalance impairs arbitration')
    }

    // The second argument is half the first: a synthetic input, kept by the owner's decision of
    // 2026-12-03 (decision sheet row 13, docs/reviews/2026-11-30-unwired-code-decisions.md).
    if (!vsm.checkPrinciple1(regVariety, envVariety * 0.5, envVariety, 0.3)) {
      violations.push('Principle1: management variety insufficient for operational demands')
    }

    const total = 3
    const holding = total - violations.length
    return { holding, total, violations }
  }

  private getSuccessRate(): number {
    if (this.toolHistory.length === 0) return 1.0
    const recent = this.toolHistory.slice(-20)
    return recent.filter(t => t.success).length / recent.length
  }

  /**
   * Model latency trend over the recent tok/s samples: the newer half against
   * the older half. Decode speed down by a fifth is latency rising; up by a
   * quarter is falling; fewer than four samples is no trend. This used to
   * return the mean TOOL latency in milliseconds into a field typed
   * 'stable' | 'rising' | 'falling', so rule W2 (`=== 'rising'`) could never
   * fire in production — the reachability guard passed on a hand-written input
   * (latencyTrend.test.ts).
   */
  private getLatencyTrend(): 'stable' | 'rising' | 'falling' {
    const s = this.tokPerSecSamples
    if (s.length < 4) return 'stable'
    const half = Math.floor(s.length / 2)
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
    const older = mean(s.slice(0, half))
    const newer = mean(s.slice(-half))
    if (older <= 0) return 'stable'
    const ratio = newer / older
    if (ratio < 0.8) return 'rising'
    if (ratio > 1.25) return 'falling'
    return 'stable'
  }

  private _toolUsageProbabilities(recentTools: { name: string }[]): number[] {
    if (recentTools.length === 0) return []
    const counts = new Map<string, number>()
    for (const t of recentTools) {
      counts.set(t.name, (counts.get(t.name) ?? 0) + 1)
    }
    const total = recentTools.length
    return [...counts.values()].map(c => c / total)
  }

  /** Get the current variety snapshot for display/debugging. */
  getVarietySnapshot() {
    return this.varietyEngine.current()
  }

  /** Compute variety-driven control signals (temperature delta, bestOfN, tool-set width). */
  getControlSignals(baseTemperature: number): ControlSignals {
    const recentTools = this.toolHistory.slice(-10)
    const toolProbs = this._toolUsageProbabilities(recentTools)
    // No tool history is no reading (F270): entropy 0 would read as "hammering one tool"
    // and widen the tool set on the first model call of every session.
    const toolEntropy = toolProbs.length > 0 ? foundations.entropy(toolProbs) : null
    const activeToolCount = new Set(recentTools.map(t => t.name)).size
    return computeControlSignals({
      toolEntropy,
      activeToolCount: Math.max(activeToolCount, 5),
      stuckTurns: this.stuckCount,
      baseTemperature,
    })
  }

  /** Get the current task classification. */
  getTaskComplexity(): number {
    return this.currentTaskComplexity
  }

  /** Get the homeostat integration for stability checks. */
  getHomeostat(): HomeostatIntegration {
    return this.homeostatIntegration
  }

  /** Is the homeostat stable? If not, S5 should intervene. */
  isStable(): boolean {
    return this.homeostatIntegration.isStable()
  }

  /** Get feedback control actions (compression, approval adjustment, perturbation). */
  getFeedbackActions(): FeedbackActions | null {
    return this.lastFeedbackActions
  }

  /** The retained-configuration store every ultrastable instance reads and writes. */
  getRetainedStore(): RetainedConfigStore {
    return this.retainedStore
  }

  /** The session-feedback instance's live retained table and its stored version. */
  getRetainedSnapshot(): { retained: Record<string, unknown>; version: number | null } {
    return this.feedbackControl.retainedSnapshot()
  }

  /** Session end: persist the session-feedback instance's retained table. Throws on a store failure. */
  saveRetained(sessionId: string | null): { version: number; changed: boolean } {
    return this.feedbackControl.saveRetained(this.retainedStore, sessionId)
  }

  /** Should context be compressed based on feedback loop? */
  shouldCompress(): boolean {
    return this.lastFeedbackActions?.shouldCompress ?? false
  }

  /** Get performance metrics integration. */
  getPerformanceMetrics(): PerformanceMetricsIntegration {
    return this.performanceMetrics
  }

  /** Get autopoiesis integration (proposals, coupling, identity). */
  getAutopoiesis(): AutopoiesisIntegration {
    return this.autopoiesisIntegration
  }

  /**
   * Gate a parameter change through the autopoietic proposal system.
   * BEHAVIORAL EFFECT: changes are BLOCKED if they fail identity checks.
   */
  proposeParameterChange(name: string, newValue: number, bounds: { min: number; max: number }) {
    return this.autopoiesisIntegration.proposeParameterChange(name, newValue, bounds)
  }

  /** Get heterarchy integration (who commands in what context). */
  getHeterarchy(): HeterarchyIntegration { return this.heterarchyIntegration }

  /** Get the last computed heterarchy commander (S3/S4/S5). */
  getLastCommander(): string { return this.lastCommander }

  /** Return the active tool mode based on heterarchy commander. */
  getRecommendedToolMode(): 'full' | 'read_only' | 'safe' {
    try {
      const het = this.heterarchyIntegration
      const report = this.getReport()
      const context = het.classifyContext(
        report.stuckTurns,
        report.s3s4Balance === 'critical',
        false,
        this.toolHistory.length,
      )
      const commander = het.whoCommands(context)
      if (commander === 'S5') return 'safe'
      if (commander === 'S4') return 'read_only'
      return 'full'
    } catch {
      return 'full'
    }
  }

  /** Get conversation theory integration (teachback, agreement). */
  getConversationTheory(): ConversationTheoryIntegration { return this.conversationTheory }

  /** Get observer effects integration (measurements, eigenform). */
  getObserverEffects(): ObserverEffectsIntegration { return this.observerEffects }

  /**
   * Check eigenform stability of the self-assessment function.
   * Called at session end — non-convergence indicates the system's
   * self-model is unstable and parameters should be reset.
   */
  checkEigenformStability(): { converged: boolean; value: number } {
    const sr = this.getSuccessRate()
    const assessFn = (x: number) => 0.3 + 0.5 * x + 0.2 * sr
    const result = this.observerEffects.findSelfAssessmentEigenform(assessFn, sr)
    if (!result.converged) {
      console.log('[vsm] Eigenform did NOT converge — self-assessment unstable')
    }
    return result
  }

  /** Get constraint checks integration. */
  getConstraintChecks(): ConstraintChecksIntegration { return this.constraintChecks }

  /** Get the config population (null if not initialized). */
  getPopulation(): ConfigPopulation | null { return this._population }

  /** Get the essential variable registry. */
  getRegistry(): EssentialVariableRegistry { return this._registry }

  /** Get the session homeostat (null if not initialized). */
  getSessionHomeostat(): SessionHomeostat | null { return this._sessionHomeostat }

  /** Get the S4 reflector. */
  getReflector(): S4Reflector { return this._reflector }

  /** Get the identity guard. */
  getIdentityGuard(): IdentityGuard { return this._identityGuard }

  /** Get the autopoiesis verifier. */
  getAutopoiesisVerifier(): AutopoiesisVerifier { return this._autopoiesisVerifier }

  /** Get the active strategy prompt from the selected population config. */
  getActiveStrategy(): string { return this._activeStrategy }

  /** Get the strategy memory (entailment mesh + structural coupling). */
  getStrategyMemory(): StrategyMemory { return this._strategyMemory }

  /**
   * Check if the system is operational. Throws HaltedError if kill switch active.
   * BEHAVIORAL EFFECT: STOPS the conversation loop.
   * Call before every model invocation.
   */
  checkOrHalt(): void {
    if (this._ablated || this._paused) return // No kill switch when ablated or paused
    this.algedonicIntegration.checkOrHalt()
  }

  /** Reset the kill switch after user intervention. */
  resetKillSwitch(): void {
    this.algedonicIntegration.reset()
  }

  /** Get the EventBus for audit/debugging. */
  getEventBus() {
    return this.eventBus
  }

  /** Get recent event count by kind. */
  getEventCounts(): Record<string, number> {
    const counts: Record<string, number> = {}
    for (const e of this.eventBus.replay()) {
      counts[e.payload.kind] = (counts[e.payload.kind] ?? 0) + 1
    }
    return counts
  }

  /** Persist session outcome to SQLite for cross-session autopoietic learning. */
  recordSessionOutcome(outcome: 'viable' | 'marginal' | 'non-viable', strategy: string, configIndex: number, filesChanged: number): void {
    if (!this._db) return
    try {
      const report = this.getReport()
      this._db.recordSession({
        sessionId: this._sessionId,
        outcome,
        configIndex,
        strategy,
        toolSuccessRate: report.toolSuccessRate,
        stuckTurns: report.stuckTurns,
        totalTurns: this.turnCount,
        filesChanged,
      })
      console.log(`[vsm] Session outcome persisted: ${outcome}`)
    } catch (e) {
      console.error(`[vsm] Session outcome persist failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  getGovernanceDb(): import('./governanceDb.js').GovernanceDB | undefined {
    return this._db
  }

  /**
   * Close this governance's database connection (F288). What would have been written afterwards is
   * skipped, as when the database could not be opened. A sub-agent calls it when its run ends.
   */
  close(): void {
    const db = this._db
    this._db = undefined
    db?.close()
  }

  /**
   * Overwrite the auto-generated session id so it matches the conversation
   * loop's canonical id. Required for the decision-journal → outcome join:
   * decisions are journaled under conversationLoop.sessionId, and this makes
   * recordSessionOutcome() and flushPredictions() write under the same id.
   */
  setSessionId(id: string): void {
    this._sessionId = id
  }

  /** The session id used for outcome + prediction persistence. */
  getSessionId(): string {
    return this._sessionId
  }

  /** Get the PredictionTracker for reading falsifiable hypothesis statistics. */
  getPredictionTracker(): PredictionTracker {
    return this._predictionTracker
  }

  /**
   * Persist every in-memory completed prediction to governance.db under the
   * canonical session id. PredictionTracker evaluates H1-H7 live each turn but
   * never persists — this is the session-end bridge. Returns rows written.
   * Accepts the db explicitly so the caller (main.ts) reuses its open handle;
   * falls back to the governance-owned _db when omitted. H8 is out of scope
   * (never opened — see spec).
   */
  flushPredictions(db?: import('./governanceDb.js').GovernanceDB): number {
    const target = db ?? this._db
    if (!target) return 0
    let written = 0
    for (const p of this._predictionTracker.completedPredictions) {
      if (p.correct === undefined || p.actualOutcome === undefined) continue
      target.recordCompletedPrediction({
        sessionId: this._sessionId,
        hypothesis: p.hypothesis,
        triggerTurn: p.triggerTurn,
        triggerContext: p.triggerContext,
        predictedOutcome: p.predictedOutcome,
        actualOutcome: p.actualOutcome,
        correct: p.correct,
        evaluationTurn: p.triggerTurn + p.evaluationWindow,
      })
      written++
    }
    return written
  }

  /** Get the InterventionTracker for reading per-intervention success rates. */
  getInterventionTracker(): InterventionTracker {
    return this._interventionTracker
  }

  getStuckCount(): number {
    return this.stuckCount
  }

  /**
   * Begin a new task with governance counters that describe THIS task.
   *
   * Called once per user message. It used to be named resetStuck and cleared
   * only the stuck counter and tool signatures, which left
   * `consecutiveUnstableCount` carrying the previous task's total into S5's
   * first decision of the next one. Finding (k): on L3-3.3b, S5 read "homeostat
   * unstable 72x" before iteration 1 had run, called it a crisis, and
   * restricted the entire task to read-only tools.
   *
   * `consecutiveUnstable` answers "how long has this task been unstable". At
   * the start of a task the honest answer is zero, and zero is a measurement —
   * unlike seventy-two, which was an answer to a question about a different task.
   *
   * Zeroing the counter is only half of it. All three stuck rules read rolling
   * windows, and an inherited window lets the FIRST turn of a new task complete
   * a repetition begun by the previous one: the narration window needs three
   * uniform entries and keeps five, and the fingerprint window needs a run of
   * three and keeps twenty. A task that opens by reading the file the last task
   * died reading was scored stuck on turn 1 — off one observation, which cannot
   * be a repetition of anything.
   */
  resetForNewTask(): void {
    this.stuckCount = 0
    this.lastToolSignatures = []
    this.lastToolCallSigs = []
    this.lastResponses = []
    this.fingerprintRepetition.reset()
    this.consecutiveUnstableCount = 0
    console.log('[vsm] Governance counters reset for new task (stuck, repetition windows, consecutive instability)')
  }

  /** Tell governance whether a workflow read-only phase is active.
   *  When true, read-only tool usage is expected and should NOT trigger stuck detection. */
  setWorkflowReadOnlyPhase(active: boolean): void {
    this._workflowReadOnlyPhase = active
    if (active) {
      this.stuckCount = 0 // Reset on phase entry
      console.log('[vsm] Workflow read-only phase active — stuck detection paused')
    } else {
      console.log('[vsm] Workflow read-only phase ended — stuck detection resumed')
    }
  }

  setToolsRestricted(restricted: boolean): void { this._toolsRestricted = restricted }
  markNudgeInjected(): void { this._nudgeInjectedThisTurn = true }
  markTemperatureLowered(): void { this._temperatureLoweredThisTurn = true }
  setContractCreated(): void { this._contractCreatedThisTurn = true }
  setThinkingTokens(count: number): void { this._thinkingTokensLastTurn = count }
  setS4ReflectionRan(): void { this._s4ReflectionRanThisTurn = true }

  trackReadPattern(toolName: string, filePath: string): void {
    if (toolName === 'Read' && filePath === this._lastReadFile) {
      this._consecutiveReadsSameFile++
    } else if (toolName === 'Read') {
      this._lastReadFile = filePath
      this._consecutiveReadsSameFile = 1
    } else {
      this._consecutiveReadsSameFile = 0
      this._lastReadFile = ''
    }
  }

  getRecentToolNames(): string[] {
    return [...this.lastToolSignatures]
  }

  pause(): void {
    this._paused = true
    console.log('[vsm] Governance paused — state preserved, processing suspended')
  }

  resume(): void {
    this._paused = false
    console.log('[vsm] Governance resumed')
  }

  isPaused(): boolean {
    return this._paused
  }

  // -- The thinking cap: System 3's resource bargain with generating --------------------------
  // docs/decisions/2026-12-08-dynamic-thinking-cap.md. What the agent holds between two model
  // calls about the cap, and the two calls the loop makes: one before a model call, one when it
  // seals. The decision itself is the pure function of ./thinkingCap.ts.

  /** The last sealed call as the regulator reads it; null before any. */
  private thinkingCapLast: Omit<ThinkingCallReading, 'toolsFailed'> | null = null
  /** A tool call failed since the last sealed call (`onToolResult`; a governance denial is none). */
  private thinkingCapToolsFailed = false
  /** Caps of the regulator's own that the model server did not hold this session (`capHeld`). */
  private thinkingCapUnheld = 0
  /** Reasoning tokens of the latest calls in a row that each made a tool call, oldest first, at most `SPARE_WINDOW`. */
  private thinkingCapActedRun: number[] = []

  /**
   * The thinking cap of the next model call, from what this governance has sensed: the stuck
   * count, the tool results since the last call, the contract's task error, the last call's own
   * reading, the run of calls that acted, and for the first call after a message from outside the complexity of that message
   * (`classifyTask`, the measure the variety engine uses). Null when the launch states no
   * positive budget (there is then no ceiling to bargain under and the launch flag stands) and
   * while this governance is ablated or paused, when it measures and decides nothing.
   */
  decideThinkingCap(input: { launchBudget: number | null; newTurn: boolean; userMessage?: string }): { signals: ThinkingCapSignals; decision: ThinkingCapDecision } | null {
    if (this._ablated || this._paused) return null
    const bounds = thinkingCapBounds(input.launchBudget)
    if (!bounds) return null
    const message = input.newTurn ? (input.userMessage ?? '').trim() : ''
    // The run of calls that acted starts again with a message from outside and with a failed tool call.
    if (input.newTurn || this.thinkingCapToolsFailed) this.thinkingCapActedRun = []
    const signals: ThinkingCapSignals = {
      bounds,
      newTurn: input.newTurn,
      taskComplexity: message ? classifyTask(message).complexity : null,
      messageWords: message ? message.split(/\s+/).length : null,
      stuckTurns: this.getStuckCount(),
      previous: this.thinkingCapLast ? { ...this.thinkingCapLast, toolsFailed: this.thinkingCapToolsFailed } : null,
      actedRun: [...this.thinkingCapActedRun],
      taskErrorRising: this.taskModel.snapshot().errorTrend === 'rising',
      unheldCaps: this.thinkingCapUnheld,
    }
    return { signals, decision: decideThinkingCap(signals) }
  }

  /**
   * One model call sealed under a decision. What came back becomes the next decision's evidence,
   * the decision goes to the S3 journal with its inputs and its outcome (one line per call, so
   * its effect can be held against the fixed cap), and what the status frame shows is returned.
   * A journal that cannot be written costs the record, never the call.
   */
  observeThinkingCall(call: ThinkingCallSealed): ThinkingCapSnapshot {
    const sealed = sealThinkingCall(call)
    this.thinkingCapLast = sealed.reading
    this.thinkingCapToolsFailed = false
    const acted = sealed.reading.toolCalls > 0 && sealed.reading.reasoningTokens !== null
    this.thinkingCapActedRun = acted ? [...this.thinkingCapActedRun, sealed.reading.reasoningTokens!].slice(-SPARE_WINDOW) : []
    if (sealed.unheld) this.thinkingCapUnheld++
    try {
      getJournal()?.log(makeJournalEntry({ sessionId: this._sessionId, system: 'S3', ...sealed.journal }))
    } catch (e) {
      console.warn(`[vsm] thinking-cap journal write failed: ${e instanceof Error ? e.message : String(e)}`)
    }
    return sealed.snapshot
  }
}
