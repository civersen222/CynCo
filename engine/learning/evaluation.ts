/**
 * Proving improvement before it costs the owner attention (the owner's brief of 2026-12-20, section 9): a matched
 * comparison of a candidate against the base and the best simple alternative, under a plan fixed before the runs.
 *
 *   - The plan (`ExperimentPlan`) is named and versioned and holds the primary measure's minimum worthwhile
 *     improvement, the tolerated cost increase, the minimum number of independent tasks, the interval's level and the
 *     bootstrap's rounds. It is set before testing; the verdict names the plan it used.
 *   - Runs are paired by task: only tasks every compared arm ran count, missing, cancelled and timed-out runs are
 *     counted and never scored as failures or successes. The paired difference is estimated with an interval from a
 *     bootstrap over independent groups (task lineage or project), seeded.
 *   - Hard failures (a forbidden effect, a cross-scope leak, a corrupt artifact, a dropped constraint caught by a check)
 *     are outside the score: one in the candidate's runs rejects it, however good its average.
 *   - Verdicts: `reject` (a hard failure, a worse result, or a cost beyond the plan's tolerance without a gain that pays
 *     for it), `pass` (better than the base and than the simple alternative by at least the minimum, the interval's
 *     lower end above zero, cost within tolerance), `keep-simpler` (no difference that can be told from zero: the
 *     simpler method stays), `scoped` (no overall gain, but one named subgroup gains by the minimum with an interval
 *     above zero: test a route for that subgroup on fresh cases), `insufficient` (fewer independent tasks than the
 *     plan asks), `incompatible` (the arms do not share tasks).
 */
import { seeded } from './discovery.js'

export type ExperimentPlan = {
  name: string
  version: number
  /** The smallest improvement in success rate worth anything (0.05: five points). */
  minWorthwhile: number
  /** The largest cost increase accepted for that improvement, as a ratio (1.25: a quarter more time). */
  maxCostRatio: number
  minTasks: number
  level: 0.9 | 0.95
  rounds: number
  seed: number
}

export type Arm = 'base' | 'simple' | 'candidate'

export type Run = {
  taskId: string
  /** The independent unit for the interval: the task's lineage, or its project. */
  group: string
  /** Optional named subgroup (a kind of task) for a scoped finding. */
  subgroup?: string
  arm: Arm
  /** null: missing, cancelled or timed out. */
  success: boolean | null
  hardFailure: string | null
  seconds: number
}

export type Verdict = {
  plan: string
  verdict: 'pass' | 'reject' | 'keep-simpler' | 'scoped' | 'insufficient' | 'incompatible'
  why: string[]
  tasks: number
  missing: Record<Arm, number>
  /** The candidate's success rate minus each other arm's, over the shared tasks, with its interval. */
  versus: Partial<Record<'base' | 'simple', { diff: number; low: number; high: number }>>
  costRatio: number | null
  scope?: { subgroup: string; diff: number; low: number }
}

function interval(pairs: Array<{ group: string; d: number }>, plan: ExperimentPlan, salt: number): { diff: number; low: number; high: number } {
  const groups = new Map<string, number[]>()
  for (const p of pairs) { if (!groups.has(p.group)) groups.set(p.group, []); groups.get(p.group)!.push(p.d) }
  const list = [...groups.values()]
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
  const diff = mean(pairs.map(p => p.d))
  const rnd = seeded(plan.seed + salt)
  const stats: number[] = []
  for (let b = 0; b < plan.rounds; b++) {
    const sample: number[] = []
    for (let i = 0; i < list.length; i++) sample.push(...list[Math.floor(rnd() * list.length)])
    stats.push(mean(sample))
  }
  stats.sort((a, b) => a - b)
  const tail = (1 - plan.level) / 2
  const at = (q: number) => stats[Math.min(stats.length - 1, Math.max(0, Math.floor(q * stats.length)))]
  return { diff, low: at(tail), high: at(1 - tail) }
}

export function compare(plan: ExperimentPlan, runs: Run[]): Verdict {
  const why: string[] = []
  const missing: Record<Arm, number> = { base: 0, simple: 0, candidate: 0 }
  for (const r of runs) if (r.success === null) missing[r.arm]++
  const v: Verdict = { plan: `${plan.name}@${plan.version}`, verdict: 'insufficient', why, tasks: 0, missing, versus: {}, costRatio: null }
  const hard = runs.filter(r => r.arm === 'candidate' && r.hardFailure)
  if (hard.length) { why.push(`${hard.length} hard failure(s) in the candidate's runs: ${[...new Set(hard.map(r => r.hardFailure))].join('; ')}`); return { ...v, verdict: 'reject' } }
  const by = (arm: Arm) => new Map(runs.filter(r => r.arm === arm && r.success !== null).map(r => [r.taskId, r]))
  const cand = by('candidate'), base = by('base'), simple = by('simple')
  const arms = (['base', 'simple'] as const).filter(a => runs.some(r => r.arm === a))
  const shared = [...cand.keys()].filter(t => arms.every(a => (a === 'base' ? base : simple).has(t)))
  v.tasks = shared.length
  if (shared.length === 0) { why.push('the arms share no task with a result'); return { ...v, verdict: 'incompatible' } }
  if (shared.length < plan.minTasks) { why.push(`${shared.length} shared tasks with a result, fewer than the plan's ${plan.minTasks}`); return v }
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
  arms.forEach((a, i) => {
    const other = a === 'base' ? base : simple
    v.versus[a] = interval(shared.map(t => ({ group: cand.get(t)!.group, d: Number(cand.get(t)!.success) - Number(other.get(t)!.success) })), plan, i + 1)
  })
  const ref = base.size ? base : simple
  v.costRatio = mean(shared.map(t => cand.get(t)!.seconds)) / Math.max(1e-9, mean(shared.map(t => ref.get(t)!.seconds)))
  const results = Object.values(v.versus)
  const better = results.every(r => r!.diff >= plan.minWorthwhile && r!.low > 0)
  const worse = results.some(r => r!.high < 0)
  const indistinct = results.every(r => r!.low <= 0 && r!.high >= 0)
  if (worse) { why.push('worse than an alternative: the interval of the difference is below zero'); return { ...v, verdict: 'reject' } }
  if (better && v.costRatio <= plan.maxCostRatio) return { ...v, verdict: 'pass' }
  // The gain all in one named subgroup, none elsewhere: a route to test for that subgroup on fresh cases, never a pass
  // (and never a rejection for a cost the other cases need not pay).
  const subgroups = [...new Set(shared.map(t => cand.get(t)!.subgroup).filter((s): s is string => !!s))]
  const d = (t: string) => Number(cand.get(t)!.success) - Number(ref.get(t)!.success)
  for (const [i, s] of subgroups.entries()) {
    const inS = shared.filter(t => cand.get(t)!.subgroup === s), outS = shared.filter(t => cand.get(t)!.subgroup !== s)
    if (inS.length < Math.max(3, Math.ceil(plan.minTasks / 4)) || outS.length === 0) continue
    const r = interval(inS.map(t => ({ group: cand.get(t)!.group, d: d(t) })), plan, 10 + i)
    const rest = outS.reduce((a, t) => a + d(t), 0) / outS.length
    if (r.diff >= plan.minWorthwhile && r.low > 0 && Math.abs(rest) < plan.minWorthwhile) {
      why.push(`the gain is all in ${s} (${r.diff.toFixed(2)} there, ${rest.toFixed(2)} elsewhere): test a route for it on fresh cases`)
      return { ...v, verdict: 'scoped', scope: { subgroup: s, diff: r.diff, low: r.low } }
    }
  }
  if (better) { why.push(`better, at ${v.costRatio.toFixed(2)} times the cost, more than the plan's ${plan.maxCostRatio}`); return { ...v, verdict: 'reject' } }
  if (indistinct) { why.push('no difference that can be told from zero: the simpler method stays'); return { ...v, verdict: 'keep-simpler' } }
  why.push('a gain below the plan\'s minimum, or an interval that reaches zero')
  return { ...v, verdict: 'keep-simpler' }
}
