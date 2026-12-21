/**
 * Proof A, scripted mode (the owner's brief of 2026-12-20, section 2): discovery of an operation the catalog does not
 * name, on a disposable corpus whose families and success predicates live only in the test's oracle. The analyzer and
 * the labeler are scripted stand-ins that read only the prompts the engine builds, so this shows plumbing and exact
 * arithmetic, never that CynCo discovered anything; that claim is reserved for the model-backed blind run.
 */
import { describe, expect, it } from 'vitest'
import { checkProposals, discover, discoveryPrompt, freezeSplits, labelOne, DISCOVERY_SCHEMA, type Capability, type DecisionSequence } from '../../learning/discovery.js'
import { makeCorpus, scriptedAnalyzer, scriptedLabeler, type Truth } from '../helpers/discoveryCorpus.js'

const CATALOG: Capability[] = [{ id: 'catalog-commit-hygiene', behavior: 'Commit only the files the task changed, with a message that says why.', preconditions: 'a task that ends in a commit', source: 'catalog' }]
const base = { seed: 20261220, size: 420, sessions: 12 }

async function run(o: Partial<Parameters<typeof makeCorpus>[0]> = {}, extra: { catalog?: Capability[]; analyzer?: any; labeler?: any } = {}) {
  const { rows, oracle } = makeCorpus({ ...base, ...o })
  const analyzer = extra.analyzer ?? scriptedAnalyzer()
  const labeler = extra.labeler ?? scriptedLabeler({ seed: 7 })
  const result = await discover(rows, { analyzer, labeler, catalog: extra.catalog ?? CATALOG, seed: 11 })
  return { rows, oracle, analyzer, labeler, result }
}

/** How well a capability's labels on the sealed rows match the oracle: applicability, then present against lacking. */
async function probeAccuracy(c: Capability, rows: DecisionSequence[], oracle: Map<string, Truth>, family: Truth['family']) {
  const labeler = scriptedLabeler({ seed: 99, noise: 0 })
  let right = 0, total = 0
  for (const r of rows.filter(r => r.sealed)) {
    const t = oracle.get(r.id)!
    const want = t.family === family && t.behaved !== null ? (t.behaved ? 'PRESENT' : 'LACKING') : 'NA'
    const got = (await labelOne(labeler, c, r)).label
    total++
    if (got === want) right++
  }
  return right / total
}

describe('Proof A, scripted: the pipeline finds a behavior outside the catalog and says how sure it is', () => {
  it('a strong gap on too little applicable evidence stays exploratory, and says why', async () => {
    // A small corpus: every decision with fewer than 10 applicable failures or successes in confirmation is held back,
    // whatever its gap, and at least one of them is (the second family, at this size and seed).
    const { result } = await run({ size: 200 })
    const held = result.decisions.filter(d => d.state !== 'alias' && (d.verdict.stats.counts.lackingFailed + d.verdict.stats.counts.presentFailed < 10 || d.verdict.stats.counts.lackingPassed + d.verdict.stats.counts.presentPassed < 10))
    expect(held.length).toBeGreaterThan(0)
    for (const d of held) {
      if (d.state === 'alias') continue
      expect(d.state).toBe('exploratory')
      expect(d.verdict.stats.gap!).toBeGreaterThan(0.5)
      expect(d.verdict.why).toEqual(expect.arrayContaining([expect.stringMatching(/applicable (failures|successes), fewer than 10/)]))
    }
    expect(result.decisions.find(d => /replaces one instruction/.test(d.capability.behavior))!.state).toBe('candidate')
  }, 60000)

  it('with more of the same work, both hidden families come back as candidates, the noise does not, and the probes agree with the oracle', async () => {
    const { rows, oracle, result } = await run({ size: 900 })
    expect(result.outcome).toBe('decided')
    const candidates = result.decisions.filter(d => d.state === 'candidate')
    expect(candidates.map(d => d.capability.behavior)).toEqual(expect.arrayContaining([expect.stringMatching(/replaces one instruction/), expect.stringMatching(/lookup lists several records/)]))
    for (const d of candidates) {
      if (d.state === 'alias') continue
      expect(d.verdict.stats.gap!).toBeGreaterThan(0.5)
      expect(d.verdict.gapInterval!.low).toBeGreaterThan(0)
      expect(d.meaningfulPasses).toBeGreaterThanOrEqual(2)
    }
    const amend = candidates.find(d => /replaces one instruction/.test(d.capability.behavior))!.capability
    expect(await probeAccuracy(amend, rows, oracle, 'amend')).toBeGreaterThan(0.9)
    const reorder = candidates.find(d => /lookup lists/.test(d.capability.behavior))!.capability
    expect(await probeAccuracy(reorder, rows, oracle, 'reorder')).toBeGreaterThan(0.9)
    // A generated title is never an identifier.
    for (const d of candidates) expect(d.capability.id).toMatch(/^cap-[0-9a-f]{10}$/)
  }, 60000)

  it('the analyzer saw outcomes and steps, and nothing of the fixture: no family, project, session, prompt version or score', async () => {
    const { analyzer, labeler, result } = await run()
    const prompt: string = analyzer.seen[0]
    expect(prompt).toBe(result.analyzer!.prompt)
    for (const leak of ['amend', 'reorder', 'noise', 'oracle', 'behaved', 'p-local', 's-', 'p-good', 'gap', 'catalog-commit']) expect(prompt).not.toContain(leak)
    expect(result.analyzer!.shown.length).toBeLessThanOrEqual(40)
    // The labeler saw no outcome at all, and no sealed row was shown to anyone.
    for (const p of labeler.seen as string[]) expect(p).not.toMatch(/outcome/)
    const sealed = new Set(Object.entries(result.manifest).filter(([, s]) => s === 'sealed').map(([t]) => t))
    expect(sealed.size).toBeGreaterThan(0)
    const { rows } = makeCorpus(base)
    const sealedIds = rows.filter(r => sealed.has(r.taskId)).map(r => r.id)
    for (const id of sealedIds) {
      expect(prompt).not.toContain(id)
      for (const p of labeler.seen as string[]) expect(p).not.toContain(`### ${id}`)
    }
  }, 60000)

  it('no step of a row says how it ended: the outcome is the oracle\'s, never the text\'s', () => {
    const { rows, oracle } = makeCorpus({ ...base, size: 900 })
    // For rows whose outcome does not follow a behavior (noise and plain), the steps read the same, numbers aside,
    // whether they passed or failed. First attempts only: a retry copies its task's steps and draws its own outcome.
    for (const family of ['noise', 'plain'] as const) {
      const shapes = (outcome: string) => new Set(rows.filter(r => r.attempt === 1 && oracle.get(r.id)!.family === family && r.outcome === outcome).flatMap(r => r.steps.map(s => `${s.kind}:${s.text.replace(/\d+/g, 'N').replace(/\b[a-z]+\b/g, 'w')}`)))
      expect([...shapes('passed')].sort()).toEqual([...shapes('failed')].sort())
    }
  })

  it('splits are whole lineages, frozen: a retry never crosses, and the same seed gives the same manifest', () => {
    const { rows } = makeCorpus(base)
    const a = freezeSplits(rows, { seed: 3 }), b = freezeSplits(rows, { seed: 3 })
    expect(a.manifest).toEqual(b.manifest)
    const where = new Map<string, Set<string>>()
    for (const s of ['discovery', 'confirmation', 'development', 'sealed'] as const) for (const r of a[s]) {
      if (!where.has(r.taskId)) where.set(r.taskId, new Set())
      where.get(r.taskId)!.add(s)
    }
    expect([...where.values()].every(s => s.size === 1)).toBe(true)
    expect(rows.some(r => r.attempt === 2)).toBe(true)
  })
})

describe('the controls: abstention, deduplication and the fix recommendation', () => {
  it('outcomes permuted against the behavior: no candidate', async () => {
    const { result } = await run({ outcomes: 'permuted' })
    expect(result.decisions.filter(d => d.state === 'candidate')).toEqual([])
  }, 60000)

  it('a behavior with no effect on the outcome: proposed, labelled, and not a candidate', async () => {
    const { result } = await run({ outcomes: 'nogap' })
    const amend = result.decisions.find(d => /replaces one instruction/.test(d.capability.behavior))
    expect(amend).toBeDefined()
    expect(amend!.state).not.toBe('candidate')
  }, 60000)

  it('a renamed duplicate of a seed specialist is an alias of it, not a new capability', async () => {
    const seedSpecialist: Capability = { id: 'catalog-instruction-tracking', behavior: 'When the user changes one requirement midway, carry out the changed requirement and keep the unchanged ones.', preconditions: 'a later message changes one earlier requirement', source: 'catalog' }
    const { result } = await run({}, { catalog: [...CATALOG, seedSpecialist] })
    const amend = result.decisions.find(d => /replaces one instruction/.test(d.capability.behavior))!
    expect(amend).toMatchObject({ state: 'alias', of: 'catalog-instruction-tracking' })
    expect(result.dictionary.some(c => /replaces one instruction/.test(c.behavior))).toBe(false)
  }, 60000)

  it('a regression confined to one prompt build: fix the harness, and the analyzer is never asked', async () => {
    const { analyzer, result } = await run({ brokenVersion: true })
    expect(result.outcome).toBe('fix-harness')
    expect(result.why).toMatch(/p-broken0001/)
    expect(analyzer.seen).toHaveLength(0)
    expect(result.decisions).toEqual([])
  }, 60000)

  it('a deterministic labeler run three times is one pass, whatever order each pass asked in', async () => {
    // The review of 2026-12-20: passes were compared in the order their capabilities were asked, which the seed
    // shuffles; at seed 3 two identical passes counted as two.
    for (const seed of [3, 11, 20261220]) {
      const { rows } = makeCorpus({ ...base, size: 900 })
      const result = await discover(rows, { analyzer: scriptedAnalyzer(), labeler: scriptedLabeler({ seed: 7, noise: 0 }), catalog: CATALOG, seed })
      const amend = result.decisions.find(d => /replaces one instruction/.test(d.capability.behavior))!
      expect(amend).toMatchObject({ state: 'exploratory', meaningfulPasses: 1 })
      if (amend.state !== 'alias') expect(amend.verdict.why).toEqual(expect.arrayContaining([expect.stringMatching(/selected in 1 of 1 passes/)]))
    }
  }, 120000)

  it('a labeler that drops out partway: the run abstains and says so, never a clean miss', async () => {
    const good = scriptedLabeler({ seed: 7 })
    let n = 0
    const flaky = async (p: string) => { if (++n > 150) throw new Error('connection reset'); return good(p) }
    const { result } = await run({}, { labeler: flaky })
    expect(result).toMatchObject({ outcome: 'abstain', why: expect.stringMatching(/the labeler is unavailable for \d+ of \d+ labels: labeler unavailable: connection reset/) })
    expect(result.decisions.filter(d => d.state !== 'alias')).toEqual([])
  }, 60000)

  it('a regression of exactly 40 points is a regression (whole numbers, not floating point)', async () => {
    const { harnessRegression } = await import('../../learning/discovery.js')
    const row = (v: string, outcome: 'passed' | 'failed', i: number): DecisionSequence => ({ id: `${v}${i}`, taskId: `${v}${i}`, attempt: 1, sessionId: 's', projectId: 'p', harnessVersion: v, outcome, steps: [] })
    const rows = [...Array.from({ length: 10 }, (_, i) => row('bad', i < 6 ? 'failed' : 'passed', i)), ...Array.from({ length: 10 }, (_, i) => row('ok', i < 2 ? 'failed' : 'passed', i))]
    expect(harnessRegression(rows)).toMatchObject({ version: 'bad', failures: 6 })
    expect(harnessRegression(rows.map(r => r.id === 'bad5' ? { ...r, outcome: 'passed' as const } : r))).toBeNull()
  })

  it('the analyzer unavailable: abstain and say so', async () => {
    const { result } = await run({}, { analyzer: async () => { throw new Error('connection refused') } })
    expect(result).toMatchObject({ outcome: 'abstain', why: expect.stringMatching(/analyzer is unavailable: connection refused/) })
  })

  it('nothing found: an empty list is an answer, and it abstains', async () => {
    const { result } = await run({}, { analyzer: scriptedAnalyzer({ empty: true }) })
    expect(result).toMatchObject({ outcome: 'abstain', why: 'no proposal met the rules' })
  })

  it('"reason more carefully" is refused by name, and the real proposals go on', async () => {
    const { result } = await run({}, { analyzer: scriptedAnalyzer({ vague: true }) })
    expect(result.rejected).toEqual([expect.objectContaining({ why: 'general advice, not an observable behavior' })])
    expect(result.decisions.some(d => d.state === 'candidate')).toBe(true)
  }, 60000)
})

describe('a proposal is checked before it is believed', () => {
  const shown = new Set(['a', 'b', 'c'])
  const ok = { behavior: 'After a lookup lists several records, act on the named one.', preconditions: 'a lookup', positives: ['a', 'b'], negatives: ['c'], confounder: 'x', falsifier: 'y', minimumInputs: 'z' }
  const one = (p: object) => checkProposals({ schema: DISCOVERY_SCHEMA, proposals: [p] }, shown)

  it('each rule refuses by name', () => {
    expect(one(ok).accepted).toHaveLength(1)
    expect(one({ ...ok, behavior: 'The agent fails the task too often here.' }).rejected[0].why).toBe('a description of failure itself')
    expect(one({ ...ok, behavior: 'The agent lacks access to the deployment server.' }).rejected[0].why).toBe('missing access, which training cannot give')
    expect(one({ ...ok, behavior: 'The agent should remember the correct value of the timeout setting.' }).rejected[0].why).toBe('a fact to retrieve, which belongs in retrieval, not weights')
    expect(one({ ...ok, positives: ['a', 'zz'] }).rejected[0].why).toBe('an example id the analyzer was not shown')
    expect(one({ ...ok, falsifier: '' }).rejected[0].why).toBe('no falsifier')
    expect(one({ ...ok, negatives: [] }).rejected[0].why).toBe('no negative example')
  })

  it('malformed output gets one repair, with the reason, and no more', async () => {
    const { rows } = makeCorpus(base)
    const { prompt, shown: ids } = discoveryPrompt(freezeSplits(rows, { seed: 1 }).discovery, 1)
    const asked: string[] = []
    const analyzer = async (p: string) => { asked.push(p); return 'I think the agent should be smarter.' }
    const { propose } = await import('../../learning/discovery.js')
    const r = await propose(analyzer, prompt, new Set(ids))
    expect(asked).toHaveLength(2)
    expect(asked[1]).toMatch(/could not be used: no JSON object/)
    expect(r).toMatchObject({ check: { malformed: 'no JSON object' }, calls: 2 })
  })

  it('a label without a reference to a step that exists is UNKNOWN', async () => {
    const row: DecisionSequence = { id: 'r', taskId: 't', attempt: 1, sessionId: 's', projectId: 'p', harnessVersion: 'v', outcome: 'passed', steps: [{ ref: 'x-1', kind: 'action', text: 'do' }] }
    const cap: Capability = { id: 'c', behavior: 'b', preconditions: 'p', source: 'proposal' }
    const say = (label: string, refs: string[]) => async () => JSON.stringify({ schema: 'cynco-label/1', label, refs })
    expect((await labelOne(say('PRESENT', ['x-1']), cap, row)).label).toBe('PRESENT')
    expect((await labelOne(say('PRESENT', ['x-9']), cap, row)).label).toBe('UNKNOWN')
    expect((await labelOne(say('LACKING', []), cap, row)).label).toBe('UNKNOWN')
    expect((await labelOne(say('NA', []), cap, row)).label).toBe('NA')
  })
})
