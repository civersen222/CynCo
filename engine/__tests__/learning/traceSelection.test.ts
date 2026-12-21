/**
 * The TRACE selection arithmetic (Kang et al., TRACE, revision 2, section 3.4; the owner's brief of 2026-12-20,
 * section 7.2): per capability, the error rate among failed and among passed trajectories where it applied, their gap,
 * and the share of all failures it was lacking in. The paper's screen (gap at least 0.20, coverage at least 0.10) in its
 * exact form, and the local safeguards for small samples on top of it.
 */
import { describe, expect, it } from 'vitest'
import { capabilityStats, localScreen, referenceScreen, type LabeledTrajectory, type CapabilityLabel } from '../../learning/traceSelection.js'

/** A cohort from counts: each failed and passed trajectory its own task, session and project unless told otherwise. */
function cohort(failed: Partial<Record<CapabilityLabel, number>>, passed: Partial<Record<CapabilityLabel, number>>, cap = 'c1', o: { sessions?: number } = {}): LabeledTrajectory[] {
  const out: LabeledTrajectory[] = []
  let n = 0
  const add = (outcome: 'failed' | 'passed', counts: Partial<Record<CapabilityLabel, number>>) => {
    for (const [label, k] of Object.entries(counts) as Array<[CapabilityLabel, number]>) {
      for (let i = 0; i < k; i++) {
        n++
        out.push({ id: `t${n}`, taskId: `task${n}`, attempt: 1, sessionId: `s${o.sessions ? n % o.sessions : n}`, projectId: 'p', outcome, labels: { [cap]: label } })
      }
    }
  }
  add('failed', failed)
  add('passed', passed)
  return out
}

describe('the arithmetic, exactly (the brief\'s fixture)', () => {
  it('40 failed and 60 passed: 0.60, 0.10, 0.50, 0.30, and the paper\'s screen passes', () => {
    const c = cohort({ LACKING: 12, PRESENT: 8, NA: 18, UNKNOWN: 2 }, { LACKING: 4, PRESENT: 36, NA: 19, UNKNOWN: 1 })
    const s = capabilityStats(c, 'c1')
    expect(s.errorOnFailure).toBeCloseTo(0.6, 12)
    expect(s.errorOnSuccess).toBeCloseTo(0.1, 12)
    expect(s.gap).toBeCloseTo(0.5, 12)
    expect(s.failureCoverage).toBeCloseTo(0.3, 12)
    expect(s.counts).toEqual({ lackingFailed: 12, presentFailed: 8, naFailed: 18, unknownFailed: 2, lackingPassed: 4, presentPassed: 36, naPassed: 19, unknownPassed: 1, allFailed: 40, allPassed: 60 })
    expect(referenceScreen(s).selected).toBe(true)
  })

  it('12 of 20 applicable failures and 24 of 40 applicable successes lacking: no gap, the same coverage, not selected', () => {
    const c = cohort({ LACKING: 12, PRESENT: 8, NA: 20 }, { LACKING: 24, PRESENT: 16, NA: 20 })
    const s = capabilityStats(c, 'c1')
    expect(s.gap).toBe(0)
    expect(s.failureCoverage).toBeCloseTo(0.3, 12)
    expect(referenceScreen(s)).toMatchObject({ selected: false, why: expect.stringMatching(/gap/) })
  })

  it('a capability lacking more often among successes has a negative gap', () => {
    const s = capabilityStats(cohort({ LACKING: 1, PRESENT: 9 }, { LACKING: 5, PRESENT: 5 }), 'c1')
    expect(s.gap).toBeCloseTo(-0.4, 12)
  })
})

describe('denominators', () => {
  it('NA and UNKNOWN stay out of both rates; coverage counts every known failure, NA ones included', () => {
    const s = capabilityStats(cohort({ LACKING: 2, NA: 6, UNKNOWN: 2 }, { PRESENT: 4, UNKNOWN: 6 }), 'c1')
    expect(s.errorOnFailure).toBe(1)
    expect(s.errorOnSuccess).toBe(0)
    expect(s.failureCoverage).toBeCloseTo(0.2, 12)
  })

  it('a rate with nothing applicable is undefined, never zero, and the gap with it', () => {
    const s = capabilityStats(cohort({ NA: 5 }, { PRESENT: 5 }), 'c1')
    expect(s.errorOnFailure).toBeNull()
    expect(s.gap).toBeNull()
    expect(s.failureCoverage).toBe(0)
    expect(referenceScreen(s)).toMatchObject({ selected: false, why: expect.stringMatching(/undefined/) })
    expect(capabilityStats(cohort({}, { PRESENT: 3 }), 'c1').failureCoverage).toBeNull()
  })

  it('a trajectory with no label for the capability counts as UNKNOWN', () => {
    const c = cohort({ LACKING: 2 }, { PRESENT: 2 })
    c.push({ id: 'x', taskId: 'x', attempt: 1, sessionId: 'x', projectId: 'p', outcome: 'failed', labels: {} })
    expect(capabilityStats(c, 'c1').counts.unknownFailed).toBe(1)
  })
})

describe('the paper\'s thresholds at their boundary, in exact arithmetic', () => {
  it('a gap of exactly 0.20 and a coverage of exactly 0.10 pass; one count less does not', () => {
    // Failures: 3 of 10 applicable lacking (0.30), successes: 1 of 10 (0.10): gap 0.20. Coverage 3 of 30 = 0.10.
    const at = capabilityStats(cohort({ LACKING: 3, PRESENT: 7, NA: 20 }, { LACKING: 1, PRESENT: 9 }), 'c1')
    expect(referenceScreen(at).selected).toBe(true)
    const below = capabilityStats(cohort({ LACKING: 3, PRESENT: 7, NA: 21 }, { LACKING: 1, PRESENT: 9 }), 'c1')
    expect(referenceScreen(below)).toMatchObject({ selected: false, why: expect.stringMatching(/coverage/) })
    const gapBelow = capabilityStats(cohort({ LACKING: 3, PRESENT: 7, NA: 20 }, { LACKING: 11, PRESENT: 89 }), 'c1')
    expect(referenceScreen(gapBelow)).toMatchObject({ selected: false, why: expect.stringMatching(/gap/) })
  })
})

describe('one attempt per task for the primary estimate; the raw view beside it', () => {
  it('retries of one failed task are one observation, not five', () => {
    const c = cohort({ LACKING: 2, PRESENT: 2 }, { PRESENT: 4 })
    for (let a = 2; a <= 5; a++) c.push({ id: `retry${a}`, taskId: 'task1', attempt: a, sessionId: 's1', projectId: 'p', outcome: 'failed', labels: { c1: 'LACKING' } })
    const primary = capabilityStats(c, 'c1')
    const raw = capabilityStats(c, 'c1', { view: 'raw' })
    expect(primary.counts.lackingFailed).toBe(2)
    expect(raw.counts.lackingFailed).toBe(6)
    expect(primary.independentTasks).toBe(8)
  })

  it('the attempt kept is the prespecified one: the first, whatever the order they arrive in', () => {
    const c: LabeledTrajectory[] = [
      { id: 'b', taskId: 'T', attempt: 2, sessionId: 's', projectId: 'p', outcome: 'passed', labels: { c1: 'PRESENT' } },
      { id: 'a', taskId: 'T', attempt: 1, sessionId: 's', projectId: 'p', outcome: 'failed', labels: { c1: 'LACKING' } },
    ]
    expect(capabilityStats(c, 'c1').counts).toMatchObject({ lackingFailed: 1, presentPassed: 0 })
  })
})

describe('the local safeguards for small samples (provisional screening, not training readiness)', () => {
  const big = () => cohort({ LACKING: 14, PRESENT: 6, NA: 20 }, { LACKING: 2, PRESENT: 18, NA: 20 }, 'c1', { sessions: 7 })

  it('passes with enough applicable successes and failures, sessions, stable passes and a positive lower bound', () => {
    const r = localScreen(big(), 'c1', { passes: [true, true, false], seed: 7 })
    expect(r.state).toBe('candidate')
    expect(r.gapInterval!.low).toBeGreaterThan(0)
  })

  it('exploratory with fewer than 10 applicable successes or failures, whatever the gap', () => {
    const r = localScreen(cohort({ LACKING: 9 }, { PRESENT: 30 }, 'c1', { sessions: 5 }), 'c1', { passes: [true, true, true], seed: 1 })
    expect(r).toMatchObject({ state: 'exploratory', why: expect.arrayContaining([expect.stringMatching(/applicable failures/)]) })
  })

  it('exploratory when the evidence is from fewer than 3 sessions', () => {
    const r = localScreen(cohort({ LACKING: 14, PRESENT: 6 }, { LACKING: 2, PRESENT: 18 }, 'c1', { sessions: 2 }), 'c1', { passes: [true, true, true], seed: 1 })
    expect(r).toMatchObject({ state: 'exploratory', why: expect.arrayContaining([expect.stringMatching(/from 2 sessions, fewer than 3/)]) })
  })

  it('exploratory when it was selected in fewer than 2 of 3 passes', () => {
    const r = localScreen(big(), 'c1', { passes: [true, false, false], seed: 7 })
    expect(r).toMatchObject({ state: 'exploratory', why: expect.arrayContaining([expect.stringMatching(/passes/)]) })
  })

  it('shuffled outcomes: no candidate, the interval says so', () => {
    const c = big()
    // Outcomes shuffled against the labels with a fixed seed: the gap is noise.
    let x = 12345
    const rnd = () => { x = (x * 1103515245 + 12345) % 2 ** 31; return x / 2 ** 31 }
    const outcomes = c.map(t => t.outcome)
    for (let i = outcomes.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [outcomes[i], outcomes[j]] = [outcomes[j], outcomes[i]] }
    const shuffled = c.map((t, i) => ({ ...t, outcome: outcomes[i] }))
    const r = localScreen(shuffled, 'c1', { passes: [true, true, true], seed: 7 })
    expect(r.state).not.toBe('candidate')
  })

  it('failures that all come from one session are one observation: not a candidate, however many', () => {
    // The review of 2026-12-20: 10 failures in one session, 12 successes over four others read as a candidate with the
    // interval [1, 1], because the resamples without that session had no gap and were dropped without a word.
    const c: LabeledTrajectory[] = []
    for (let i = 0; i < 10; i++) c.push({ id: `f${i}`, taskId: `f${i}`, attempt: 1, sessionId: 'S1', projectId: 'p', outcome: 'failed', labels: { c1: 'LACKING' } })
    for (let i = 0; i < 12; i++) c.push({ id: `p${i}`, taskId: `p${i}`, attempt: 1, sessionId: `S${2 + (i % 4)}`, projectId: 'p', outcome: 'passed', labels: { c1: 'PRESENT' } })
    const r = localScreen(c, 'c1', { passes: [true, true, true], seed: 7 })
    expect(r.state).not.toBe('candidate')
    expect(r.why).toEqual(expect.arrayContaining([expect.stringMatching(/applicable failures are from 1 sessions/), expect.stringMatching(/too few groups/)]))
    expect(r.gapInterval).toBeNull()
  })

  it('too few groups to estimate the interval: said, and not a candidate', () => {
    const r = localScreen(cohort({ LACKING: 14, PRESENT: 6 }, { LACKING: 2, PRESENT: 18 }, 'c1', { sessions: 3 }), 'c1', { passes: [true, true, true], seed: 1 })
    expect(r.gapInterval).toBeNull()
    expect(r.why).toEqual(expect.arrayContaining([expect.stringMatching(/too few groups/)]))
  })
})
