// What `getReport` can say. `halted` was in this type until 2026-11-17 and nothing ever
// produced it: a halt is the algedonic channel's, and it ends the turn (`stopReason: 'halted'`).
export type HealthStatus = 'healthy' | 'warning' | 'critical'

export type AxiomHealth = {
  holding: number
  total: number
  violations: string[]
}

/** Per-turn snapshot of the H1-H8 prediction tracker (P1.2). Shape mirrors
 *  predictionTracker's PredictionStats structurally — do not import it here
 *  (predictionTracker imports this file; avoid the cycle). */
export type PredictionSnapshot = {
  open: number
  completed: number
  stats: {
    hypothesis: 'H1' | 'H2' | 'H3' | 'H4' | 'H5' | 'H6' | 'H7' | 'H8'
    total: number
    correct: number
    hitRate: number
    confidenceInterval: [number, number]
    nullBaselineRate: number
    nullBaselineSource: 'measured' | 'assumed'
    nullBaselineSamples: number
    significantlyBetter: boolean
  }[]
}

/** Per-turn snapshot of the S4 reflector + task classifier (P1.3). scores
 *  mirrors ReflectionScores in s4Reflector.ts structurally — types.ts stays
 *  import-free by convention; keep the shapes in sync. */
export type S4Snapshot = {
  scores: { progress: number; confidence: number; toolQuality: number; stuckness: number } | null
  composite: number | null
  reflectionCount: number
  taskType: 'simple_query' | 'file_operation' | 'code_generation' | 'debugging' | 'multi_step' | 'architectural'
  taskComplexity: number
}

/** P1.6: per-turn heterarchy state (McCulloch redundancy of potential
 *  command). Classification pre-existed; this persists it. */
export type HeterarchySnapshot = {
  context: 'normal' | 'crisis' | 'exploration' | 'routine' | 'stuck'
  commander: string
  /** Did command shift on the last completed turn? */
  shifted: boolean
}

export type GovernanceReport = {
  status: HealthStatus
  varietyBalance: 'balanced' | 'underload' | 'overload'
  varietyRatio: number
  /** P1.5: distinct (tool, args) states in the rolling 10-turn window —
   *  the windowed counterpart to the monotone varietyRatio. Both are
   *  logged so Phase 3 can compare discrimination power. */
  varietyWindowed: number
  /** P4.1: fraction of unmet (pending|failed) contract assertions at turn
   *  seal, over countable (non-skipped) assertions; null when no active
   *  contract. Computed by the governor, never by the model (VI.3). */
  taskError: number | null
  /** P4.1: CUSUM alarm state over the taskError series; null with taskError. */
  errorTrend: 'rising' | 'falling' | 'flat' | null
  /** P4.3 (VI.3 signal 2): action-fingerprint repetition alarm —
   *  'identical' = 3 consecutive identical (tool, args) fingerprints,
   *  'alternating' = last 6 calls A-B-A-B-A-B; polling tools whitelisted. */
  fingerprintAlarm: 'identical' | 'alternating' | null
  /** P4.3 (VI.3 signal 4): fraction of this turn's touched file paths never
   *  seen before this session; null when the turn touched no paths. */
  infoGain: number | null
  /** P4.3 (VI.3 signal 5): newly-passed contract assertions per 1k
   *  totalTokens; null when no active contract or a zero-token turn. */
  progressRate: number | null
  /** P4.3 (STATE doc Phase 4(d)): thrashing (variety high ∧ error flat) vs
   *  healthy exploration (variety high ∧ error falling) vs floundering (∧ error
   *  rising); null when the variety gate fails or no active contract. Derived,
   *  measurement only. Mirrors ExplorationState in vsm/explorationState.ts. */
  explorationState: 'healthy_exploration' | 'thrashing' | 'floundering' | null
  s3s4Balance: 'balanced' | 's3_dominant' | 's4_dominant' | 'critical'
  /** F165 (signals v2): non-Info algedonic alerts raised in the last 20 turns. */
  algedonicAlerts: number
  /** F165: the cumulative count (engine-wide bus) — what v1 reported as
   *  algedonicAlerts. */
  algedonicAlertsTotal: number
  /** SLA violations the algedonic channel's tracker has counted (cumulative). Observation
   *  only: nothing acts on it (F269, the Delayed route does not wait its millis).
   *  Optional so an older report literal still type-checks. */
  slaViolations?: number
  /** Beer's productivity (actuality over capability), the measured ratio; null before any
   *  task is attempted. Recorded only: S5's rule input is held (conversationLoop
   *  S5_PRODUCTIVITY_HELD, F269). Optional for older report literals. */
  productivity?: number | null
  /** The 3-4-5 homeostat's metasystem reading (S3/S4 pressure, S5 engagement and
   *  favor, balance, coherence), or null when it cannot be computed. Observation only:
   *  nothing acts on it. Optional so an older report literal still type-checks. */
  metasystem?: {
    s3Pressure: number
    s4Pressure: number
    s5Engagement: number
    balance: string
    s5Favor: string
    coherence: number
  } | null
  /** F165: the per-turn signal vector's version (2). */
  signalsVersion: number
  stuckTurns: number
  /** Turns in a row the homeostat read unstable; 0 on a stable turn; capped
   *  at 50 (F165). */
  consecutiveUnstable: number
  modelLatencyTrend: 'stable' | 'rising' | 'falling'
  toolSuccessRate: number
  agreementRatio: number
  observerDivergence: number | null
  axiomHealth: AxiomHealth
  recentToolNames: string[]
  predictions: PredictionSnapshot
  s4: S4Snapshot
  heterarchy: HeterarchySnapshot
  /** EMA of decode tok/s from the loop's measured turns (`setTokPerSec`); 0 until the first measured turn. The dashboard's speed gauge reads it. */
  tokPerSec: number
}

export type GovernanceAlert = {
  /** Which organ raised it. */
  source: 'algedonic' | 'variety'
  severity: 'low' | 'medium' | 'high' | 'critical'
  message: string
}
