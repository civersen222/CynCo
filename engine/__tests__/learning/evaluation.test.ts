/**
 * Matched comparisons and the candidate registry (the owner's brief of 2026-12-20, section 9; section 12's rows "a
 * faster candidate that drops constraints, a slower one that improves one narrow case, and a tie" and "a bad training
 * candidate automatically losing to the existing base").
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compare, type ExperimentPlan, type Run } from '../../learning/evaluation.js'
import { Candidates, type Registry } from '../../learning/candidates.js'

const PLAN: ExperimentPlan = { name: 'compaction-pilot', version: 1, minWorthwhile: 0.1, maxCostRatio: 1.25, minTasks: 20, level: 0.95, rounds: 2000, seed: 5 }

/** Runs for n tasks: each arm's success decided by `win(i, arm)`, its time by `secs(arm)`. */
function runs(n: number, win: (i: number, arm: Run['arm']) => boolean | null, o: { secs?: (arm: Run['arm']) => number; hard?: (i: number) => string | null; sub?: (i: number) => string; arms?: Run['arm'][]; groups?: number } = {}): Run[] {
  const out: Run[] = []
  for (let i = 0; i < n; i++) for (const arm of o.arms ?? (['base', 'simple', 'candidate'] as const)) {
    out.push({ taskId: `t${i}`, group: `g${i % (o.groups ?? n)}`, subgroup: o.sub?.(i), arm, success: win(i, arm), hardFailure: arm === 'candidate' ? (o.hard?.(i) ?? null) : null, seconds: o.secs?.(arm) ?? 10 })
  }
  return out
}

describe('the verdicts', () => {
  it('a clearly better candidate at a bearable cost passes', () => {
    const v = compare(PLAN, runs(40, (i, arm) => (arm === 'candidate' ? i % 10 !== 0 : i % 2 === 0)))
    expect(v.verdict).toBe('pass')
    expect(v.versus.base!.low).toBeGreaterThan(0)
  })

  it('the same gain from ten correlated groups is not a pass: the interval is over groups, not tasks', () => {
    const v = compare(PLAN, runs(40, (i, arm) => (arm === 'candidate' ? i % 10 !== 0 : i % 2 === 0), { groups: 10 }))
    expect(v.versus.base!.diff).toBeCloseTo(0.4, 9)
    expect(v.verdict).not.toBe('pass')
  })

  it('a bad training candidate loses to the base on its own', () => {
    const v = compare(PLAN, runs(40, (i, arm) => (arm === 'candidate' ? i % 4 === 0 : i % 10 !== 0)))
    expect(v).toMatchObject({ verdict: 'reject', why: [expect.stringMatching(/worse than an alternative/)] })
  })

  it('a faster candidate that drops a constraint is rejected, whatever its average', () => {
    const v = compare(PLAN, runs(40, (_i, arm) => arm === 'candidate', { secs: arm => (arm === 'candidate' ? 4 : 10), hard: i => (i === 7 ? 'dropped a constraint the check caught' : null) }))
    expect(v).toMatchObject({ verdict: 'reject', why: [expect.stringMatching(/hard failure.*dropped a constraint/)] })
  })

  it('a slower candidate that helps only long noisy logs: test a route for that case, never a pass', () => {
    const sub = (i: number) => (i < 12 ? 'long-noisy-logs' : 'ordinary')
    const v = compare(PLAN, runs(40, (i, arm) => (sub(i) === 'long-noisy-logs' ? arm === 'candidate' : i % 3 !== 0), { secs: arm => (arm === 'candidate' ? 14 : 10), sub }))
    expect(v.verdict).toBe('scoped')
    expect(v.scope).toMatchObject({ subgroup: 'long-noisy-logs' })
  })

  it('a tie keeps the simpler method', () => {
    const v = compare(PLAN, runs(40, i => i % 3 !== 0))
    expect(v).toMatchObject({ verdict: 'keep-simpler' })
  })

  it('better but too dear is rejected with the cost named', () => {
    const v = compare(PLAN, runs(40, (i, arm) => (arm === 'candidate' ? true : i % 2 === 0), { secs: arm => (arm === 'candidate' ? 30 : 10) }))
    expect(v).toMatchObject({ verdict: 'reject', why: [expect.stringMatching(/3\.00 times the cost/)] })
  })

  it('too few tasks is undecided; a run that timed out is counted and never scored', () => {
    const v = compare(PLAN, runs(12, (_i, arm) => arm === 'candidate'))
    expect(v).toMatchObject({ verdict: 'insufficient', tasks: 12 })
    const w = compare(PLAN, runs(30, (i, arm) => (arm === 'candidate' && i < 15 ? null : arm === 'candidate')))
    expect(w).toMatchObject({ verdict: 'insufficient', tasks: 15, missing: { candidate: 15 } })
  })

  it('arms with no task in common cannot be compared', () => {
    const a = runs(25, () => true, { arms: ['candidate'] })
    const b = runs(25, () => true, { arms: ['base'] }).map(r => ({ ...r, taskId: `x${r.taskId}` }))
    expect(compare(PLAN, [...a, ...b]).verdict).toBe('incompatible')
  })

  it('the verdict names its plan, and the same runs give the same interval', () => {
    const r = runs(40, (i, arm) => (arm === 'candidate' ? i % 10 !== 0 : i % 2 === 0))
    expect(compare(PLAN, r).plan).toBe('compaction-pilot@1')
    expect(compare(PLAN, r).versus).toEqual(compare(PLAN, r).versus)
  })
})

describe('the candidate registry: promotion, residency and use are apart', () => {
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'cynco-cand-')) })
  afterEach(() => rmSync(home, { recursive: true, force: true }))
  const T = 1_766_000_000_000
  const ok = (r: Registry | string): Registry => { if (typeof r === 'string') throw new Error(r); return r }
  const reg = (c: Candidates, key: string, sha = 'a'.repeat(64)) => ok(c.register({ key, specialist: 'compactor', sha256: sha, parent: 'qwen4@b13267', scope: 'compaction' }, { now: T, expect: c.read().revision }))
  const to = (c: Candidates, key: string, state: Parameters<Candidates['move']>[1], extra: Partial<Parameters<Candidates['move']>[2]> = {}) =>
    c.move(key, state, { now: T, expect: c.read().revision, by: 'learning', why: 'step', ...extra })
  const approve = (c: Candidates, key: string, sha = 'a'.repeat(64)) => to(c, key, 'approved', { by: 'owner', approval: { sha256: sha, scope: 'compaction' } })

  it('the path to use: approval alone makes nothing resident; the server\'s verified generation does', () => {
    const c = new Candidates(home, 0)
    reg(c, 'compactor.v1')
    ok(to(c, 'compactor.v1', 'evaluated')); ok(to(c, 'compactor.v1', 'recommended')); ok(approve(c, 'compactor.v1'))
    expect(c.read().active.compactor).toBeUndefined()
    expect(to(c, 'compactor.v1', 'resident')).toMatch(/only through markResident/)
    ok(to(c, 'compactor.v1', 'pending-reload'))
    ok(c.markResident('compactor.v1', { now: T + 1, expect: c.read().revision, generation: 'g-7' }))
    expect(c.read().active.compactor.key).toBe('compactor.v1')
    expect(c.read().versions['compactor.v1']).toMatchObject({ state: 'resident', generation: 'g-7' })
  })

  it('a forced neutral is reversible: the resident version can be used again, and nothing that is not resident can', () => {
    const c = new Candidates(home, 0)
    reg(c, 'compactor.v1')
    ok(to(c, 'compactor.v1', 'evaluated')); ok(to(c, 'compactor.v1', 'recommended')); ok(approve(c, 'compactor.v1')); ok(to(c, 'compactor.v1', 'pending-reload'))
    expect(c.enable('compactor', 'compactor.v1', { now: T, expect: c.read().revision })).toMatch(/compactor\.v1 is pending-reload, not resident/)
    ok(c.markResident('compactor.v1', { now: T, expect: c.read().revision, generation: 'g-1' }))
    expect(c.enable('compactor', 'compactor.v1', { now: T, expect: c.read().revision })).toMatch(/already runs on compactor\.v1/)
    ok(c.disable('compactor', { now: T + 1, expect: c.read().revision, why: 'a look at the base' }))
    expect(c.read().versions['compactor.v1'].state).toBe('resident')
    expect(c.enable('planner', 'compactor.v1', { now: T + 2, expect: c.read().revision })).toMatch(/compactor\.v1 is a version of compactor, not planner/)
    expect(c.enable('compactor', 'nobody.v1', { now: T + 2, expect: c.read().revision })).toMatch(/no version nobody\.v1/)
    ok(c.enable('compactor', 'compactor.v1', { now: T + 2, expect: c.read().revision }))
    expect(c.read().active.compactor.key).toBe('compactor.v1')
  })

  it('one resident version a specialist: a version disabled and then replaced is superseded, never a second resident (the review of 2026-12-23)', () => {
    const c = new Candidates(home, 0)
    for (const [i, key] of ['compactor.v1', 'compactor.v2'].entries()) {
      reg(c, key, String(i).repeat(64))
      ok(to(c, key, 'evaluated')); ok(to(c, key, 'recommended')); ok(approve(c, key, String(i).repeat(64))); ok(to(c, key, 'pending-reload'))
    }
    ok(c.markResident('compactor.v1', { now: T, expect: c.read().revision, generation: 'g-1' }))
    ok(c.disable('compactor', { now: T + 1, expect: c.read().revision, why: 'a look at the base' }))
    ok(c.markResident('compactor.v2', { now: T + 2, expect: c.read().revision, generation: 'g-2' }))
    expect(c.read().versions['compactor.v1'].state).toBe('superseded')
    expect(Object.values(c.read().versions).filter(v => v.state === 'resident').map(v => v.key)).toEqual(['compactor.v2'])
    // And the way back from a disable never swaps versions: with one active, another is refused.
    expect(c.enable('compactor', 'compactor.v1', { now: T + 3, expect: c.read().revision })).toMatch(/compactor runs on compactor\.v2; disable it or roll it back first/)
  })

  it('a rollback of a disabled specialist withdraws the version it was taken off: never two resident, and no way back onto it', () => {
    const c = new Candidates(home, 0)
    for (const [i, key] of ['compactor.v1', 'compactor.v2'].entries()) {
      reg(c, key, String(i).repeat(64))
      ok(to(c, key, 'evaluated')); ok(to(c, key, 'recommended')); ok(approve(c, key, String(i).repeat(64))); ok(to(c, key, 'pending-reload'))
      ok(c.markResident(key, { now: T + i, expect: c.read().revision, generation: `g-${i}` }))
    }
    // v1 superseded, v2 resident and active; the owner disables, then rolls back.
    ok(c.disable('compactor', { now: T + 10, expect: c.read().revision, why: 'a look at the base' }))
    const r = c.rollback('compactor', { now: T + 11, expect: c.read().revision, why: 'v2 was worse' })
    expect(r).toMatchObject({ to: 'compactor.v1' })
    expect(c.read().versions['compactor.v2']).toMatchObject({ state: 'revoked' })
    expect(Object.values(c.read().versions).filter(v => v.state === 'resident').map(v => v.key)).toEqual(['compactor.v1'])
    expect(c.read().active.compactor.key).toBe('compactor.v1')
    ok(c.disable('compactor', { now: T + 12, expect: c.read().revision, why: 'x' }))
    expect(c.enable('compactor', 'compactor.v2', { now: T + 13, expect: c.read().revision })).toBe('compactor.v2 is revoked, not resident')
  })

  it('within the cooldown a rollback of a disabled specialist still withdraws its version, and ends neutral', () => {
    const c = new Candidates(home)
    for (const [i, key] of ['compactor.v1', 'compactor.v2'].entries()) {
      reg(c, key, String(i).repeat(64))
      ok(to(c, key, 'evaluated')); ok(to(c, key, 'recommended')); ok(approve(c, key, String(i).repeat(64))); ok(to(c, key, 'pending-reload'))
      ok(c.markResident(key, { now: T + i * 7 * 3_600_000, expect: c.read().revision, generation: `g-${i}` }))
    }
    const later = T + 8 * 3_600_000
    ok(c.disable('compactor', { now: later, expect: c.read().revision, why: 'x' }))
    expect(c.rollback('compactor', { now: later + 1, expect: c.read().revision, why: 'worse' })).toMatchObject({ to: null })
    expect(c.read().versions['compactor.v2'].state).toBe('revoked')
    expect(Object.values(c.read().versions).filter(v => v.state === 'resident')).toEqual([])
  })

  it('a key is the one adapters.yaml takes, a specialist is a plain name, and names every object has name nothing', () => {
    const c = new Candidates(home, 0)
    const reg0 = (key: string, specialist = 'compactor') => c.register({ key, specialist, sha256: 'a'.repeat(64), parent: 'p', scope: 'compaction' }, { now: T, expect: c.read().revision })
    expect(reg0('compactor-v1')).toMatch(/is not a version key/)
    expect(reg0('__proto__')).toMatch(/is not a version key/)
    expect(reg0('compactor.v1', 'constructor.x')).toMatch(/is not a specialist's name/)
    expect(c.register({ key: 'compactor.v1', specialist: 'compactor', sha256: 'short', parent: 'p', scope: 's' }, { now: T, expect: 0 })).toBe('the sha256 is not one')
    for (const name of ['__proto__', 'constructor', 'toString']) {
      expect(to(c, name, 'evaluated')).toBe(`no version ${name}`)
      expect(c.disable(name, { now: T, expect: c.read().revision, why: 'x' })).toBe(`${name} is neutral already`)
      expect(c.rollback(name, { now: T, expect: c.read().revision, why: 'x' })).toBe(`${name} has no active version`)
      expect(c.enable(name, 'compactor.v1', { now: T, expect: c.read().revision })).toMatch(/no version compactor\.v1/)
    }
  })

  it('only the owner approves, and only the exact weights and scope; a rejected version stays rejected without new evidence', () => {
    const c = new Candidates(home, 0)
    reg(c, 'compactor.v1')
    ok(to(c, 'compactor.v1', 'evaluated')); ok(to(c, 'compactor.v1', 'recommended'))
    expect(to(c, 'compactor.v1', 'approved', { approval: { sha256: 'a'.repeat(64), scope: 'compaction' } })).toBe('only the owner approves a version')
    expect(approve(c, 'compactor.v1', 'b'.repeat(64))).toMatch(/stale/)
    ok(to(c, 'compactor.v1', 'rejected'))
    expect(to(c, 'compactor.v1', 'evaluated')).toMatch(/only on new evidence/)
    ok(to(c, 'compactor.v1', 'evaluated', { why: 'new evidence: 40 fresh compactions' }))
  })

  it('a version key is never reused for other weights', () => {
    const c = new Candidates(home, 0)
    reg(c, 'compactor.v1')
    expect(c.register({ key: 'compactor.v1', specialist: 'compactor', sha256: 'c'.repeat(64), parent: 'p', scope: 'compaction' }, { now: T, expect: c.read().revision })).toMatch(/never reused/)
  })

  it('two decisions on the same revision: the second is refused', () => {
    const c = new Candidates(home, 0)
    reg(c, 'compactor.v1')
    const rev = c.read().revision
    ok(c.move('compactor.v1', 'evaluated', { now: T, expect: rev, by: 'learning', why: 'a' }))
    expect(c.move('compactor.v1', 'failed', { now: T, expect: rev, by: 'learning', why: 'b' })).toMatch(/the registry changed/)
  })

  it('an interrupted update leaves the registry as it was', () => {
    const c = new Candidates(home, 0)
    reg(c, 'compactor.v1')
    const before = readFileSync(c.file, 'utf-8')
    // A write cut before its rename leaves only a temporary file beside the registry.
    writeFileSync(`${c.file}.tmp-dead`, '{"schema":"cynco-candidates/1","revision":99')
    expect(readFileSync(c.file, 'utf-8')).toBe(before)
    expect(c.read().revision).toBe(1)
  })

  function twoResident(cooldown: number): Candidates {
    const c = new Candidates(home, cooldown)
    for (const [i, key] of ['compactor.v1', 'compactor.v2'].entries()) {
      reg(c, key, String(i).repeat(64))
      ok(to(c, key, 'evaluated')); ok(to(c, key, 'recommended')); ok(approve(c, key, String(i).repeat(64))); ok(to(c, key, 'pending-reload'))
      ok(c.markResident(key, { now: T + i * 10 * 3_600_000, expect: c.read().revision, generation: `g-${1 + i}` }))
    }
    return c
  }

  it('rollback goes to the previous resident version, and to neutral when there is none usable', () => {
    const c = twoResident(0)
    expect(c.read().versions['compactor.v1'].state).toBe('superseded')
    const back = c.rollback('compactor', { now: T + 30 * 3_600_000, expect: c.read().revision, why: 'a regression in the night\'s check' })
    expect(back).toMatchObject({ to: 'compactor.v1' })
    expect(c.read().versions['compactor.v2'].state).toBe('revoked')
    const again = c.rollback('compactor', { now: T + 40 * 3_600_000, expect: c.read().revision, why: 'v1 too' })
    expect(again).toMatchObject({ to: null })
    expect(c.read().active.compactor.key).toBeNull()
  })

  it('no rapid alternation: a new resident within the cooldown is refused, a rollback then goes to neutral; a disable is always allowed', () => {
    const c = new Candidates(home, 24 * 3_600_000)
    for (const [i, key] of ['compactor.v1', 'compactor.v2'].entries()) {
      reg(c, key, String(i).repeat(64))
      ok(to(c, key, 'evaluated')); ok(to(c, key, 'recommended')); ok(approve(c, key, String(i).repeat(64))); ok(to(c, key, 'pending-reload'))
    }
    ok(c.markResident('compactor.v1', { now: T, expect: c.read().revision, generation: 'g-1' }))
    expect(c.markResident('compactor.v2', { now: T + 10 * 3_600_000, expect: c.read().revision, generation: 'g-2' })).toMatch(/no rapid alternation/)
    expect(c.rollback('compactor', { now: T + 3_600_000, expect: c.read().revision, why: 'regression' })).toMatchObject({ to: null })
    const d = new Candidates(join(home, 'other'), 24 * 3_600_000)
    reg(d, 'compactor.v1'); ok(to(d, 'compactor.v1', 'evaluated')); ok(to(d, 'compactor.v1', 'recommended')); ok(approve(d, 'compactor.v1')); ok(to(d, 'compactor.v1', 'pending-reload'))
    ok(d.markResident('compactor.v1', { now: T, expect: d.read().revision, generation: 'g-1' }))
    ok(d.disable('compactor', { now: T + 1, expect: d.read().revision, why: 'the owner said stop' }))
    expect(d.read().active.compactor.key).toBeNull()
  })
})
