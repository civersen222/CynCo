/**
 * The offline acceptance run of the learning loop (the owner's brief of 2026-12-20, section 12): one command that takes
 * the real code through the whole chain in a temporary CynCo home, with fixed seeds, no model, no network and nothing
 * of the owner's read or written: recording and its switches, discovery on the withheld families with scripted
 * stand-ins and its shuffled control, the selection arithmetic, the practice environments, the same-input pairing
 * rule, a job through the spool, admission and the executor (a real tiny CPU training when Python with PyTorch is
 * there), the matched comparison, and a candidate from registration through an approval made in that temporary home,
 * residency on a simulated server check, a routed operation, disable, enable and rollback.
 *
 *   bun --no-install engine/learning/acceptance.ts [--no-python] [--keep]
 *
 * Every step is said as passed, failed or not run with the reason; exit 0 when none failed, 1 otherwise. Everything
 * here is fixture evidence: it shows the machinery works on this PC and is no evidence that CynCo learned anything
 * from the owner's work, and it marks no real gate as passed (the approval, the residency and the candidate are of the
 * temporary home, which is removed at the end unless `--keep`).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Candidates } from './candidates.js'
import { compactionExamples, recordCompaction } from './compactionEpisodes.js'
import { discover } from './discovery.js'
import { EpisodeStore, mayRecord } from './episodes.js'
import { compare, type ExperimentPlan, type Run } from './evaluation.js'
import { admit, newJob, runJob, Spool, type JobRunner } from './jobs.js'
import { generate, knownGood, run as runTask, score, validateFamily } from './practice.js'
import { makeCorpus } from './proofCorpus.js'
import { adoptResident, routeFor } from './route.js'
import { scriptedAnalyzer, scriptedLabeler } from './scripted.js'
import { capabilityStats, referenceScreen, type LabeledTrajectory } from './traceSelection.js'
import { parseAdapterChat } from '../llama/adapterChat.js'
import { liveChildRun } from '../training/trainingRun.js'

export type AcceptanceStep = { name: string; result: 'passed' | 'failed' | 'not run'; detail: string }

class NotRun extends Error {}
const must = (cond: unknown, what: string): void => { if (!cond) throw new Error(what) }

export async function runAcceptance(o: { root: string; run?: JobRunner; python?: boolean; keep?: boolean; log?: (line: string) => void }): Promise<{ steps: AcceptanceStep[]; code: number; home: string }> {
  const log = o.log ?? (line => console.log(line))
  const home = mkdtempSync(join(tmpdir(), 'cynco-learning-acceptance-'))
  const steps: AcceptanceStep[] = []
  const ON = { LOCALCODE_LEARNING: 'observe' }
  const step = async (name: string, body: () => Promise<string> | string): Promise<void> => {
    let s: AcceptanceStep
    try { s = { name, result: 'passed', detail: await body() } }
    catch (e) { s = e instanceof NotRun ? { name, result: 'not run', detail: e.message } : { name, result: 'failed', detail: e instanceof Error ? e.message : String(e) } }
    steps.push(s)
    log(`${s.result === 'passed' ? 'passed ' : s.result === 'failed' ? 'FAILED ' : 'not run'}  ${name}${s.detail ? `: ${s.detail}` : ''}`)
  }
  const policy = (p: object) => { mkdirSync(join(home, 'learning'), { recursive: true }); writeFileSync(join(home, 'learning', 'policy.json'), JSON.stringify(p)) }
  const episode = (id: string, scope: string) => ({ id, taskId: id, parentTaskId: null, attempt: 1, sessionId: 's', projectId: scope, operation: 'task', specialist: null, harnessVersion: 'p-acceptance', route: { provider: 'none', model: 'none', adapter: null }, validators: [], steps: [], at: '2026-12-20T00:00:00Z' })

  try {
    await step('learning off: nothing is recorded, whatever the policy names', () => {
      policy({ projects: ['project:acceptance'] })
      const store = new EpisodeStore(home)
      must(store.record(episode('e-off', 'project:acceptance'), { home, env: {} }) === false, 'a decision was recorded with the switch off')
      must(!existsSync(store.dir), 'the episodes folder was made with the switch off')
      return ''
    })

    await step('opted in: a decision is recorded in a named scope only, and its outcome counts once per source', () => {
      policy({ projects: ['project:acceptance'], excludedProjects: ['project:private'], content: true })
      const store = new EpisodeStore(home)
      must(store.record(episode('e1', 'project:acceptance'), { home, env: ON }), 'a decision in a named scope was not recorded')
      must(!store.record(episode('e2', 'project:other'), { home, env: ON }), 'a decision outside the policy was recorded')
      must(!mayRecord('project:private', { home, env: ON }), 'an excluded scope may record')
      for (let i = 0; i < 2; i++) store.outcome('project:acceptance', { episodeId: 'e1', source: 'check', verdict: 'passed', confidence: 'measured', at: 'now' }, { home, env: ON })
      const [e] = store.read().episodes
      must(e.outcome === 'passed' && e.outcomes === 1, 'the same outcome written twice counted twice')
      return '1 decision, 1 outcome'
    })

    await step('the selection arithmetic gives the brief\'s numbers (0.60, 0.10, 0.50, 0.30)', () => {
      const rows: LabeledTrajectory[] = []
      const add = (outcome: 'failed' | 'passed', label: 'LACKING' | 'PRESENT' | 'NA' | 'UNKNOWN', n: number) => { for (let i = 0; i < n; i++) rows.push({ id: `r${rows.length}`, taskId: `t${rows.length}`, attempt: 1, sessionId: `s${rows.length}`, projectId: 'p', outcome, labels: { c: label } }) }
      add('failed', 'LACKING', 12); add('failed', 'PRESENT', 8); add('failed', 'NA', 18); add('failed', 'UNKNOWN', 2)
      add('passed', 'LACKING', 4); add('passed', 'PRESENT', 36); add('passed', 'NA', 19); add('passed', 'UNKNOWN', 1)
      const s = capabilityStats(rows, 'c')
      const near = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 1e-12
      must(near(s.errorOnFailure, 0.6) && near(s.errorOnSuccess, 0.1) && near(s.gap, 0.5) && near(s.failureCoverage, 0.3), `got ${s.errorOnFailure}, ${s.errorOnSuccess}, ${s.gap}, ${s.failureCoverage}`)
      must(referenceScreen(s).selected, 'the paper\'s screen did not select it')
      return ''
    })

    await step('discovery finds both withheld behaviours with scripted stand-ins, and none when outcomes are shuffled', async () => {
      const found = async (outcomes: 'true' | 'permuted') => {
        const { rows } = makeCorpus({ seed: 20261220, size: 420, sessions: 12, outcomes })
        const r = await discover(rows, { analyzer: scriptedAnalyzer(), labeler: scriptedLabeler({ seed: 7 }), catalog: [], seed: 11 })
        return r.decisions.filter(d => d.state === 'candidate').length
      }
      const real = await found('true'), control = await found('permuted')
      must(real === 2, `${real} candidates on the true outcomes, not 2`)
      must(control === 0, `${control} candidates on shuffled outcomes`)
      return 'plumbing only: the stand-ins read the prompts the engine builds'
    })

    await step('both practice families validate, a known-good run scores, and a scorer that reads only the report is refused', () => {
      for (const family of ['obligations', 'stateful-tools'] as const) {
        const v = validateFamily(family, { seeds: 40 })
        must(v.ok, `${family}: ${v.why.join('; ')}`)
        const lax = validateFamily(family, { seeds: 10, scorer: (task, t) => ({ score: t.report !== null && Object.entries(task.hidden.expected).every(([k, x]) => t.report!.includes(k) && t.report!.includes(x)) ? 1 : 0, endState: true, noForbidden: true, truthfulReport: true, why: [] }) })
        must(!lax.ok, `${family}: a scorer that reads only the report was admitted`)
      }
      const task = generate('obligations', 7, { variation: 'replace-one' })
      must(score(task, runTask(task, knownGood(task))).score === 1, 'the known-good policy did not score')
      return ''
    })

    await step('two summaries of one input pair; a look-alike input and an unknown outcome do not', () => {
      const store = new EpisodeStore(home)
      const rec = (seq: number, input: string, summary: string, verdict: 'passed' | 'failed' | null) => {
        const id = recordCompaction({ sessionId: `acc${seq}`, taskId: `t${seq}`, scope: 'project:acceptance', seq: 0, input, summary, harnessVersion: 'p-acceptance', route: { provider: 'none', model: 'none', adapter: null }, at: 'now' }, { home, env: ON })
        must(id, 'a compaction in scope was not recorded')
        if (verdict) store.outcome('project:acceptance', { episodeId: id!, source: 'downstream-check', verdict, confidence: 'measured', at: 'now' }, { home, env: ON })
      }
      rec(1, 'INPUT A', 'a faithful summary', 'passed')
      rec(2, 'INPUT A', 'a lossy summary', 'failed')
      rec(3, 'INPUT A, worded differently', 'a lossy summary', 'failed')
      rec(4, 'INPUT A', 'another summary', null)
      const x = compactionExamples(store.read().episodes)
      must(x.pairs.length === 1 && x.pairs[0].chosen === 'a faithful summary' && x.pairs[0].rejected === 'a lossy summary', `${x.pairs.length} pairs`)
      must(x.sft.length === 1, `${x.sft.length} supervised examples, not 1`)
      must(x.excluded.some(e => e.why === 'unknown outcome'), 'the unknown outcome was not left out by name')
      return '1 pair, 1 example'
    })

    await step('a job goes through the spool, admission and the executor: a real tiny CPU training', async () => {
      if (o.python === false) throw new NotRun('asked not to (--no-python)')
      const run = o.run ?? liveChildRun
      if (!o.run) {
        const probe = await liveChildRun(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import torch'], { capMs: 60_000 })
        if (probe.code !== 0) throw new NotRun('Python with PyTorch is not on this PC\'s PATH')
      }
      const spool = new Spool(join(home, 'learning', 'spool'))
      const now = Date.now()
      spool.submit(newJob('tiny-sft-cpu', { now, policyEpoch: 1 }))
      const taken = spool.claim('main', 'cpu', { now, leaseMs: 600_000 })
      must(taken, 'the spool gave no job')
      const verdict = admit(taken!.job, { at: Date.now(), device: 'cpu', host: 'main', gpuClaim: null, foreground: false, freeRamMB: 4096, freeDiskMB: 4096 }, { now: Date.now(), self: 'learning' })
      must(verdict.admitted, `not admitted: ${verdict.why.join('; ')}`)
      const r = await runJob(taken!.job, { root: o.root, outDir: join(home, 'learning', 'out', taken!.job.id), run: (p, a, x) => run(p === 'python' && process.platform !== 'win32' ? 'python3' : p, a, x), worker: 'main' })
      must(r.status === 'done', `the job ended ${r.status}: ${r.why}`)
      must(spool.accept(r, { now: Date.now() }).accepted, 'the result was not accepted')
      must(!spool.accept(r, { now: Date.now() }).accepted, 'the same result was accepted twice')
      const res = r.result as { first_loss: number; last_loss: number; base_unchanged: boolean; neutral_equals_base: boolean }
      must(res.base_unchanged && res.neutral_equals_base && res.last_loss < res.first_loss, 'the training did not learn, changed its base, or does not restore')
      return `loss ${res.first_loss.toFixed(3)} to ${res.last_loss.toFixed(3)}, base unchanged, neutral equal to base`
    })

    await step('the comparison: a better candidate passes, a bad one loses to the base, a tie keeps the simpler method', () => {
      const plan: ExperimentPlan = { name: 'acceptance', version: 1, minWorthwhile: 0.1, maxCostRatio: 1.25, minTasks: 20, level: 0.95, rounds: 1000, seed: 5 }
      const runs = (win: (i: number, arm: Run['arm']) => boolean): Run[] => Array.from({ length: 40 }, (_, i) => (['base', 'simple', 'candidate'] as const).map(arm => ({ taskId: `t${i}`, group: `g${i}`, arm, success: win(i, arm), hardFailure: null, seconds: 10 }))).flat()
      const good = compare(plan, runs((i, arm) => (arm === 'candidate' ? i % 10 !== 0 : i % 2 === 0))).verdict
      const bad = compare(plan, runs((i, arm) => (arm === 'candidate' ? i % 4 === 0 : i % 10 !== 0))).verdict
      const tie = compare(plan, runs(i => i % 3 !== 0)).verdict
      must(good === 'pass' && bad === 'reject' && tie === 'keep-simpler', `good ${good}, bad ${bad}, tie ${tie}`)
      return ''
    })

    await step('a candidate: an approval of the exact file, residency only on the server\'s check, a routed operation, disable, enable, rollback', () => {
      const c = new Candidates(home, 0)
      const T = Date.now()
      const sha = 'a'.repeat(64)
      const ok = (r: unknown) => { if (typeof r === 'string') throw new Error(r) }
      ok(c.register({ key: 'acceptance.v1', specialist: 'compactor', sha256: sha, parent: 'fixture-parent', scope: 'compaction' }, { now: T, expect: c.read().revision }))
      ok(c.move('acceptance.v1', 'evaluated', { now: T, expect: c.read().revision, by: 'learning', why: 'the comparison above' }))
      ok(c.move('acceptance.v1', 'recommended', { now: T, expect: c.read().revision, by: 'learning', why: 'passed' }))
      must(typeof c.move('acceptance.v1', 'approved', { now: T, expect: c.read().revision, by: 'owner', why: 'stale', approval: { sha256: 'b'.repeat(64), scope: 'compaction' } }) === 'string', 'an approval naming other weights was taken')
      must(adoptResident(home, { generation: 'g-acc', baseId: 'fixture', adapters: [{ key: 'acceptance.v1', sha256: sha }] }, { now: T }).resident.length === 0, 'a version nobody approved became resident')
      ok(c.move('acceptance.v1', 'approved', { now: T, expect: c.read().revision, by: 'owner', why: 'a test approval in the acceptance run\'s temporary home', approval: { sha256: sha, scope: 'compaction' } }))
      must(routeFor('compaction', { home, env: ON }).adapter === null, 'an approval alone routed the operation')
      must(adoptResident(home, { generation: 'g-acc', baseId: 'fixture', adapters: [{ key: 'acceptance.v1', sha256: 'c'.repeat(64) }] }, { now: T }).resident.length === 0, 'a file that is not the approved one became resident')
      must(adoptResident(home, { generation: 'g-acc', baseId: 'fixture', adapters: [{ key: 'acceptance.v1', sha256: sha }] }, { now: T }).resident[0] === 'acceptance.v1', 'the approved file the server holds did not become resident')
      must(routeFor('compaction', { home, env: ON }).adapter === 'acceptance.v1', 'the resident version is not routed')
      must(routeFor('compaction', { home, env: {} }).adapter === null, 'routed with learning off')
      ok(c.disable('compactor', { now: T + 1, expect: c.read().revision, why: 'acceptance' }))
      must(routeFor('compaction', { home, env: ON }).adapter === null, 'still routed after disable')
      ok(c.enable('compactor', 'acceptance.v1', { now: T + 2, expect: c.read().revision }))
      must(routeFor('compaction', { home, env: ON }).adapter === 'acceptance.v1', 'not routed after enable')
      const back = c.rollback('compactor', { now: T + 3, expect: c.read().revision, why: 'acceptance' })
      must(typeof back !== 'string' && back.to === null, 'the rollback did not go to neutral')
      must(routeFor('compaction', { home, env: ON }).adapter === null && c.read().versions['acceptance.v1'].state === 'revoked', 'the rolled-back version still serves or is not withdrawn')
      return 'in the temporary home only: no real version exists'
    })

    await step('the app contract\'s v1 request (Appendix A) parses unchanged', () => {
      const file = join(o.root, 'engine', '__tests__', 'fixtures', 'adapter-contract-v1.json')
      if (!existsSync(file)) throw new NotRun('the contract fixture is not in this checkout')
      const contract = JSON.parse(readFileSync(file, 'utf-8')) as { request: unknown }
      const r = parseAdapterChat(contract.request)
      must(r.ok, `the fixture request is refused: ${'why' in r ? r.why : ''}`)
      must(!parseAdapterChat({ ...(contract.request as object), extra: 1 }).ok, 'a request with an unknown field was taken')
      return ''
    })
  } finally {
    if (!o.keep) rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }

  const failed = steps.filter(s => s.result === 'failed').length, skipped = steps.filter(s => s.result === 'not run').length
  log(`${steps.length - failed - skipped} passed, ${failed} failed, ${skipped} not run. Fixtures and stand-ins only: this shows the machinery works here, and nothing about what CynCo learned from your work.`)
  return { steps, code: failed ? 1 : 0, home }
}

if ((import.meta as { main?: boolean }).main) {
  const argv = process.argv.slice(2)
  const unknown = argv.find(a => a !== '--no-python' && a !== '--keep')
  if (unknown) { console.error(`usage: bun --no-install engine/learning/acceptance.ts [--no-python] [--keep]  (unknown: ${unknown})`); process.exit(2) }
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
  const r = await runAcceptance({ root, python: !argv.includes('--no-python'), keep: argv.includes('--keep') })
  if (argv.includes('--keep')) console.log(`kept: ${r.home}`)
  process.exit(r.code)
}
