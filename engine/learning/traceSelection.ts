/**
 * The TRACE selection arithmetic (Kang et al., TRACE, revision 2, section 3.4; the owner's brief of 2026-12-20, section
 * 7.2). Pure: a cohort of trajectories, each with a known outcome and a frozen label per capability, in; counts, rates
 * and a verdict out.
 *
 *   error_on_failure = lacking_failed / (present_failed + lacking_failed)
 *   error_on_success = lacking_passed / (present_passed + lacking_passed)
 *   gap              = error_on_failure - error_on_success
 *   failure_coverage = lacking_failed / all_failed
 *
 * `NA` and `UNKNOWN` are outside the two applicable denominators; `all_failed` is every known failure of the cohort,
 * the ones where the capability was not needed included, so coverage is conservative. A zero denominator is undefined
 * (null), never zero. One capability is counted once per trajectory; several capabilities can share one failure, so
 * coverages need not sum to one.
 *
 * Two screens. `referenceScreen` is the paper's: gap at least 0.20 and coverage at least 0.10, compared in whole numbers
 * so that a boundary case is exact. `localScreen` adds the brief's provisional safeguards for small samples: at least 10
 * independent applicable successes and 10 applicable failures, evidence from at least 3 sessions, selection in at least
 * 2 of 3 labelling passes, and a positive lower bound of a 95 % interval for the gap from a bootstrap that resamples
 * whole sessions (never trajectories: trajectories of one session are not independent). These are screening choices,
 * separate from training readiness, and configurable.
 */

export type CapabilityLabel = 'NA' | 'PRESENT' | 'LACKING' | 'UNKNOWN'

export type LabeledTrajectory = {
  id: string
  /** The independent unit: retries of one task share it. */
  taskId: string
  /** Which attempt at the task this was, from 1. The primary estimate keeps the first of each task. */
  attempt: number
  sessionId: string
  projectId: string
  outcome: 'passed' | 'failed'
  /** The frozen dictionary's label per capability; a capability with no label is UNKNOWN. */
  labels: Record<string, CapabilityLabel>
}

export type SelectionCounts = {
  lackingFailed: number; presentFailed: number; naFailed: number; unknownFailed: number
  lackingPassed: number; presentPassed: number; naPassed: number; unknownPassed: number
  allFailed: number; allPassed: number
}

export type CapabilityStats = {
  capability: string
  view: 'primary' | 'raw'
  counts: SelectionCounts
  /** Independent tasks in the view (the primary view keeps one attempt of each). */
  independentTasks: number
  errorOnFailure: number | null
  errorOnSuccess: number | null
  gap: number | null
  failureCoverage: number | null
}

/** The first attempt of each task (lowest `attempt`, then id), whatever order they come in. */
export function onePerTask(cohort: LabeledTrajectory[]): LabeledTrajectory[] {
  const first = new Map<string, LabeledTrajectory>()
  for (const t of cohort) {
    const kept = first.get(t.taskId)
    if (!kept || t.attempt < kept.attempt || (t.attempt === kept.attempt && t.id < kept.id)) first.set(t.taskId, t)
  }
  return [...first.values()]
}

export function countLabels(cohort: LabeledTrajectory[], capability: string): SelectionCounts {
  const c: SelectionCounts = { lackingFailed: 0, presentFailed: 0, naFailed: 0, unknownFailed: 0, lackingPassed: 0, presentPassed: 0, naPassed: 0, unknownPassed: 0, allFailed: 0, allPassed: 0 }
  for (const t of cohort) {
    const label = t.labels[capability] ?? 'UNKNOWN'
    const side = t.outcome === 'failed' ? 'Failed' : 'Passed'
    c[`all${side}`]++
    const key = `${label === 'LACKING' ? 'lacking' : label === 'PRESENT' ? 'present' : label === 'NA' ? 'na' : 'unknown'}${side}` as keyof SelectionCounts
    c[key]++
  }
  return c
}

const ratio = (num: number, den: number): number | null => (den === 0 ? null : num / den)

export function capabilityStats(cohort: LabeledTrajectory[], capability: string, o: { view?: 'primary' | 'raw' } = {}): CapabilityStats {
  const view = o.view ?? 'primary'
  const rows = view === 'primary' ? onePerTask(cohort) : cohort
  const counts = countLabels(rows, capability)
  const errorOnFailure = ratio(counts.lackingFailed, counts.presentFailed + counts.lackingFailed)
  const errorOnSuccess = ratio(counts.lackingPassed, counts.presentPassed + counts.lackingPassed)
  return {
    capability, view, counts,
    independentTasks: new Set(rows.map(r => r.taskId)).size,
    errorOnFailure, errorOnSuccess,
    gap: errorOnFailure === null || errorOnSuccess === null ? null : errorOnFailure - errorOnSuccess,
    failureCoverage: ratio(counts.lackingFailed, counts.allFailed),
  }
}

/** The paper's thresholds, as fractions: gap 1/5, coverage 1/10. */
export const REFERENCE_GAP = { num: 1, den: 5 }
export const REFERENCE_COVERAGE = { num: 1, den: 10 }

/**
 * The paper's screen, exactly: compared in whole numbers, so 0.20 and 0.10 are not missed by a rounding error. gap >= 1/5
 * is lf*dS - lp*dF >= dF*dS/5 with dF, dS the applicable denominators.
 */
export function referenceScreen(s: CapabilityStats): { selected: boolean; why: string | null } {
  const c = s.counts
  const dF = c.presentFailed + c.lackingFailed, dS = c.presentPassed + c.lackingPassed
  if (dF === 0 || dS === 0) return { selected: false, why: 'the gap is undefined: no applicable failure or no applicable success' }
  if (c.allFailed === 0) return { selected: false, why: 'the coverage is undefined: no known failure' }
  const gapOk = REFERENCE_GAP.den * (c.lackingFailed * dS - c.lackingPassed * dF) >= REFERENCE_GAP.num * dF * dS
  const coverageOk = REFERENCE_COVERAGE.den * c.lackingFailed >= REFERENCE_COVERAGE.num * c.allFailed
  if (!gapOk) return { selected: false, why: `the gap ${s.gap!.toFixed(3)} is under 0.20` }
  if (!coverageOk) return { selected: false, why: `the failure coverage ${s.failureCoverage!.toFixed(3)} is under 0.10` }
  return { selected: true, why: null }
}

export type LocalPolicy = {
  minApplicableSuccesses: number
  minApplicableFailures: number
  minSessions: number
  /** Selected in at least this many of the labelling passes. */
  minPasses: number
  /** Fewer sessions than this: the interval is not estimated. */
  minGroupsForInterval: number
  bootstrapRounds: number
}
export const LOCAL_POLICY: LocalPolicy = { minApplicableSuccesses: 10, minApplicableFailures: 10, minSessions: 3, minPasses: 2, minGroupsForInterval: 5, bootstrapRounds: 2000 }

/** A small seeded generator (mulberry32): the interval is the same for the same seed. */
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The share of resamples whose gap may be undefined before the interval is not trusted. */
export const MAX_UNDEFINED_SHARE = 0.025

const applicable = (r: LabeledTrajectory, capability: string) => { const l = r.labels[capability] ?? 'UNKNOWN'; return l === 'PRESENT' || l === 'LACKING' }

/**
 * The 95 % percentile interval of the gap, resampling whole sessions (only sessions with an applicable trajectory are
 * groups); null with fewer groups than the policy asks, or when more than `MAX_UNDEFINED_SHARE` of the resamples have no
 * gap at all: then the evidence of one side rests on a few sessions, and dropping those resamples would hide it.
 */
export function groupedGapInterval(rows: LabeledTrajectory[], capability: string, o: { seed: number; rounds?: number; minGroups?: number }): { low: number; high: number; groups: number } | null {
  const groups = new Map<string, LabeledTrajectory[]>()
  for (const r of rows) { if (!groups.has(r.sessionId)) groups.set(r.sessionId, []); groups.get(r.sessionId)!.push(r) }
  const list = [...groups.values()].filter(g => g.some(r => applicable(r, capability)))
  if (list.length < (o.minGroups ?? LOCAL_POLICY.minGroupsForInterval)) return null
  const rnd = seeded(o.seed)
  const gaps: number[] = []
  const rounds = o.rounds ?? LOCAL_POLICY.bootstrapRounds
  for (let b = 0; b < rounds; b++) {
    const sample: LabeledTrajectory[] = []
    for (let i = 0; i < list.length; i++) sample.push(...list[Math.floor(rnd() * list.length)])
    const g = capabilityStats(sample, capability, { view: 'raw' }).gap
    if (g !== null) gaps.push(g)
  }
  if (gaps.length === 0 || (rounds - gaps.length) / rounds > MAX_UNDEFINED_SHARE) return null
  gaps.sort((a, b) => a - b)
  const at = (q: number) => gaps[Math.min(gaps.length - 1, Math.max(0, Math.floor(q * gaps.length)))]
  return { low: at(0.025), high: at(0.975), groups: list.length }
}

export type LocalVerdict = {
  state: 'candidate' | 'exploratory' | 'not-selected'
  stats: CapabilityStats
  reference: { selected: boolean; why: string | null }
  gapInterval: { low: number; high: number; groups: number } | null
  /** Every reason it is not a candidate; empty for a candidate. */
  why: string[]
}

/**
 * The paper's screen, then the local safeguards. `passes` are whether the capability was selected in each labelling
 * pass (order and seed varied, the dictionary frozen); a deterministic labeller run three times is one pass, not three.
 */
export function localScreen(cohort: LabeledTrajectory[], capability: string, o: { passes: boolean[]; seed: number; policy?: LocalPolicy }): LocalVerdict {
  const policy = o.policy ?? LOCAL_POLICY
  const rows = onePerTask(cohort)
  const stats = capabilityStats(rows, capability)
  const reference = referenceScreen(stats)
  const c = stats.counts
  const why: string[] = []
  if (!reference.selected) why.push(reference.why!)
  if (c.presentFailed + c.lackingFailed < policy.minApplicableFailures) why.push(`${c.presentFailed + c.lackingFailed} applicable failures, fewer than ${policy.minApplicableFailures}`)
  if (c.presentPassed + c.lackingPassed < policy.minApplicableSuccesses) why.push(`${c.presentPassed + c.lackingPassed} applicable successes, fewer than ${policy.minApplicableSuccesses}`)
  // Each side's evidence from enough sessions: failures all from one session are one observation, however many.
  const sessionsOf = (outcome: 'passed' | 'failed') => new Set(rows.filter(r => r.outcome === outcome && applicable(r, capability)).map(r => r.sessionId)).size
  const failSessions = sessionsOf('failed'), passSessions = sessionsOf('passed')
  if (failSessions < policy.minSessions) why.push(`the applicable failures are from ${failSessions} sessions, fewer than ${policy.minSessions}`)
  if (passSessions < policy.minSessions) why.push(`the applicable successes are from ${passSessions} sessions, fewer than ${policy.minSessions}`)
  const selectedPasses = o.passes.filter(Boolean).length
  if (selectedPasses < policy.minPasses) why.push(`selected in ${selectedPasses} of ${o.passes.length} passes, fewer than ${policy.minPasses}`)
  const gapInterval = groupedGapInterval(rows, capability, { seed: o.seed, rounds: policy.bootstrapRounds, minGroups: policy.minGroupsForInterval })
  if (!gapInterval) why.push(`too few groups (sessions) to estimate the interval of the gap reliably; at least ${policy.minGroupsForInterval} with applicable evidence, and a gap in nearly every resample`)
  else if (gapInterval.low <= 0) why.push(`the 95 % interval of the gap reaches ${gapInterval.low.toFixed(3)}, not above zero`)
  const state = why.length === 0 ? 'candidate' : reference.selected ? 'exploratory' : (stats.gap === null ? 'exploratory' : why.some(w => /applicable|sessions|groups/.test(w)) ? 'exploratory' : 'not-selected')
  return { state, stats, reference, gapInterval, why }
}
