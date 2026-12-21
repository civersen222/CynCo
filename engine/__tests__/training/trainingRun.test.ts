/**
 * A dry run, a failed run and an interrupted run can never install weights (the brief of 2026-12-20, section 3B).
 *
 * The stages run against a temporary CynCo home with a real corpus on disk; the child processes (the trainer, the
 * converter) are a stand-in that records what it was asked and does what the test says. Every case compares the files
 * of the home before and after.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { JOB_RECORD, JOBS_FOLDER, LOCK_PREFIX, runTrainingStage, sftRowProblem, type ChildRun } from '../../training/trainingRun.js'
import { DPO_FORMAT, MIN_LABELER_VERSION, GATE_MIN_USABLE, GATE_MIN_NEGATIVE } from '../../training/datasetBuilder.js'
import { adapterNames } from '../../training/adapterNames.js'

let home: string
let calls: Array<{ program: string; argv: string[] }>
let behave: (program: string, argv: string[]) => Promise<{ code: number | null; why?: string }>
const said: string[] = []

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cynco-trainrun-'))
  for (const d of ['trajectories', 'rewards', 'datasets', 'adapters']) mkdirSync(join(home, d))
  calls = []
  said.length = 0
  behave = async () => ({ code: 0 })
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks(); rmSync(home, { recursive: true, force: true }) })

const run: ChildRun = async (program, argv) => { calls.push({ program, argv }); return behave(program, argv) }
const stage = (stage: string, o: { version?: string; dryRun?: boolean; base?: string; bash?: string | null } = {}) =>
  runTrainingStage({ stage, base: o.base ?? 'tiny-base', version: o.version ?? 'v9', dryRun: o.dryRun ?? false }, { home, run, log: l => said.push(l), scriptsDir: join(home, 'scripts'), python: 'python', bash: o.bash === undefined ? 'bash' : o.bash })

/** Every file under the home with its size and time: what "nothing changed" is checked against. */
function tree(): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) { out[relative(home, p) + '/'] = 'dir'; walk(p) } else { const s = statSync(p); out[relative(home, p)] = `${s.size}:${s.mtimeMs}` }
    }
  }
  walk(home)
  return out
}

/** A ready corpus: enough usable rows and real pairs (one decision answered two ways, many times). */
function readyCorpus(): void {
  const ctx = { v: 1, operation: 'task', base: 'm', template: 't', tools: 'x', permissions: 'p', evidence: 'e', environment: 'n', budget: 'b' }
  const write = (id: string, reward: number, prompt: string, answer: string) => {
    writeFileSync(join(home, 'trajectories', `${id}.jsonl`), JSON.stringify({ task_id: id, turn_idx: 0, ts: '2026-12-20T00:00:00Z', model: 'm', tool_calls: [], state_features: { filesTouched: 0, testsTotal: 0, testsFailing: 0, toolsUsed: [] }, reward_components: { toolSuccessRate: 1, stuckTurns: 0 } }) + '\n')
    writeFileSync(join(home, 'rewards', `${id}.reward.json`), JSON.stringify({ taskId: id, turns: 1, components: {}, reward, labelerVersion: MIN_LABELER_VERSION }))
    writeFileSync(join(home, 'trajectories', `${id}.messages.json`), JSON.stringify({ schemaVersion: 3, taskId: id, model: 'm', comparison: ctx, taskBoundary: 'exact', messages: [
      { role: 'user', content: [{ type: 'text', text: prompt }] }, { role: 'assistant', content: [{ type: 'text', text: answer }] },
    ] }))
  }
  const decisions = GATE_MIN_NEGATIVE + 5
  for (let i = 0; i < decisions; i++) {
    write(`d${i}-good`, 0.6, `task ${i}`, `good ${i}`)
    write(`d${i}-good2`, 0.9, `task ${i}`, `good again ${i}`)
    write(`d${i}-bad`, 0.1, `task ${i}`, `bad ${i}`)
  }
  for (let i = 0; i < GATE_MIN_USABLE; i++) write(`extra${i}`, 0.6, `other ${i}`, `answer ${i}`)
}

/** A previous run's adapter left at the version, with no record of having been made by a completed run. */
function staleAdapter(version = 'v9'): string {
  const dir = join(home, 'adapters', adapterNames(version).dir)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'adapter_model.safetensors'), 'old weights')
  return dir
}

describe('importing the command line runs nothing', () => {
  it('no stage, no line, no child', async () => {
    const log = vi.spyOn(console, 'log')
    const mod = await import('../../training/runTraining.js')
    expect(typeof mod.main).toBe('function')
    expect(log.mock.calls.flat().join('\n')).not.toContain('[training]')
  })
})

describe('a dry run starts nothing and changes nothing (the brief, section 3B)', () => {
  it('full --dry-run, a stale adapter at the version: no trainer, no converter, no promotion, no file touched', async () => {
    readyCorpus()
    staleAdapter()
    const before = tree()
    expect(await stage('full', { dryRun: true })).toBe(0)
    expect(calls).toEqual([])
    expect(tree()).toEqual(before)
    expect(said.join('\n')).toMatch(/nothing was trained, converted, registered or promoted/)
  })

  it('promote --dry-run of a stale adapter: refused, nothing started, nothing changed', async () => {
    staleAdapter()
    const before = tree()
    expect(await stage('promote', { dryRun: true })).toBe(1)
    expect(calls).toEqual([])
    expect(tree()).toEqual(before)
  })

  it('dataset --dry-run writes nothing to the datasets folder', async () => {
    readyCorpus()
    const before = tree()
    expect(await stage('dataset', { dryRun: true })).toBe(0)
    expect(tree()).toEqual(before)
  })

  it('sft --dry-run checks every row and starts nothing', async () => {
    readyCorpus()
    await stage('dataset')
    const before = tree()
    expect(await stage('sft', { dryRun: true })).toBe(0)
    expect(calls).toEqual([])
    expect(tree()).toEqual(before)
  })
})

describe('only a completed run of the version can be promoted', () => {
  it('a stale adapter with no job record is refused, and the converter is never started', async () => {
    staleAdapter()
    expect(await stage('promote')).toBe(1)
    expect(calls).toEqual([])
    expect(said.join('\n')).toMatch(/not made by a completed training run of v9/)
  })

  it('a version that exists is never trained over', async () => {
    readyCorpus()
    await stage('dataset')
    staleAdapter()
    const before = tree()
    expect(await stage('sft')).toBe(1)
    expect(calls).toEqual([])
    expect(tree()).toEqual(before)
  })

  for (const [name, outcome, writes] of [
    ['a trainer that fails', { code: 1 }, true],
    ['a trainer cancelled or cut at its cap', { code: null, why: 'ended at its cap of 60 min' }, true],
    ['a trainer that says it succeeded and left nothing', { code: 0 }, false],
    ['a trainer that says it succeeded and left files that are not an adapter', { code: 0 }, true],
  ] as const) {
    it(`${name}: no version, a failed job record, and promotion refused`, async () => {
      readyCorpus()
      await stage('dataset')
      behave = async (_p, argv) => {
        if (writes) writeFileSync(join(argv[argv.indexOf('--output') + 1], 'partial.bin'), 'half')
        return outcome
      }
      expect(await stage('sft')).toBe(1)
      expect(existsSync(join(home, 'adapters', adapterNames('v9').dir))).toBe(false)
      const jobs = readdirSync(join(home, 'adapters', JOBS_FOLDER)).filter(j => j.startsWith('job-'))
      expect(jobs).toHaveLength(1)
      expect(JSON.parse(readFileSync(join(home, 'adapters', JOBS_FOLDER, jobs[0], JOB_RECORD), 'utf-8')).status).toBe('failed')
      calls.length = 0
      expect(await stage('promote')).toBe(1)
      expect(calls).toEqual([])
    })
  }

  it('a completed run makes a candidate; full stops there; promote then converts that one, by argument list', async () => {
    readyCorpus()
    behave = async (program, argv) => {
      if (program === 'python') writeFileSync(join(argv[argv.indexOf('--output') + 1], 'adapter_model.safetensors'), 'new weights')
      if (program === 'bash') writeFileSync(join(home, 'adapters', `${adapterNames('v9').file}.gguf`), 'gguf')
      return { code: 0 }
    }
    expect(await stage('full')).toBe(0)
    expect(calls.map(c => c.program)).toEqual(['python'])
    const record = JSON.parse(readFileSync(join(home, 'adapters', adapterNames('v9').dir, JOB_RECORD), 'utf-8'))
    expect(record).toMatchObject({ status: 'complete', version: 'v9', base: 'tiny-base', dataset: { dpoFormat: DPO_FORMAT } })
    expect(await stage('promote', { dryRun: true })).toBe(0)
    expect(calls.map(c => c.program)).toEqual(['python'])
    expect(await stage('promote')).toBe(0)
    expect(calls[1]).toEqual({ program: 'bash', argv: expect.arrayContaining(['--adapter', join(home, 'adapters', adapterNames('v9').dir), '--name', adapterNames('v9').file]) })
  })
})

describe('what the training gate refuses before anything starts', () => {
  it('a dataset exported in the old pair format, which paired unrelated tasks', async () => {
    readyCorpus()
    await stage('dataset')
    const statsPath = join(home, 'datasets', 'stats.json')
    const stats = JSON.parse(readFileSync(statsPath, 'utf-8'))
    delete stats.dpoFormat
    writeFileSync(statsPath, JSON.stringify(stats))
    expect(await stage('sft')).toBe(1)
    expect(calls).toEqual([])
    expect(said.join('\n')).toMatch(/older pair format/)
  })

  it('a second run while one holds the lock', async () => {
    readyCorpus()
    await stage('dataset')
    mkdirSync(join(home, 'adapters', JOBS_FOLDER), { recursive: true })
    writeFileSync(join(home, 'adapters', JOBS_FOLDER, `${LOCK_PREFIX}${process.ppid}`), String(process.ppid))
    expect(await stage('sft')).toBe(1)
    expect(calls).toEqual([])
    expect(said.join('\n')).toMatch(/holds the lock/)
    // It gave its own lock up when it refused.
    expect(readdirSync(join(home, 'adapters', JOBS_FOLDER)).filter(f => f.startsWith(LOCK_PREFIX))).toEqual([`${LOCK_PREFIX}${process.ppid}`])
  })

  it('a lock left by a run that is gone holds nothing, and the run that finds it removes it', async () => {
    readyCorpus()
    await stage('dataset')
    behave = async (program, argv) => { if (program === 'python') writeFileSync(join(argv[argv.indexOf('--output') + 1], 'adapter_model.safetensors'), 'w'); return { code: 0 } }
    mkdirSync(join(home, 'adapters', JOBS_FOLDER), { recursive: true })
    writeFileSync(join(home, 'adapters', JOBS_FOLDER, `${LOCK_PREFIX}999999999`), '999999999')
    expect(await stage('sft')).toBe(0)
    expect(readdirSync(join(home, 'adapters', JOBS_FOLDER)).filter(f => f.startsWith(LOCK_PREFIX))).toEqual([])
  })

  it('promotion converts against the base the adapter was trained on, and refuses another', async () => {
    readyCorpus()
    behave = async (program, argv) => { if (program === 'python') writeFileSync(join(argv[argv.indexOf('--output') + 1], 'adapter_model.safetensors'), 'w'); return { code: 0 } }
    expect(await stage('full', { base: 'base-x' })).toBe(0)
    calls.length = 0
    expect(await stage('promote', { base: 'base-y' })).toBe(1)
    expect(calls).toEqual([])
    expect(said.join('\n')).toMatch(/was trained on base-x, not base-y; promote it with --base base-x/)
  })

  it('no bash to run the converter with: refused before anything starts', async () => {
    readyCorpus()
    behave = async (program, argv) => { if (program === 'python') writeFileSync(join(argv[argv.indexOf('--output') + 1], 'adapter_model.safetensors'), 'w'); return { code: 0 } }
    expect(await stage('full')).toBe(0)
    calls.length = 0
    expect(await stage('promote', { bash: null })).toBe(1)
    expect(calls).toEqual([])
  })

  it('every row is checked, the last one included, and no row\'s text is said', () => {
    const path = join(home, 'sft.jsonl')
    const good = JSON.stringify({ messages: [{ role: 'user', content: 'private question' }, { role: 'assistant', content: 'answer' }] })
    writeFileSync(path, [good, good, JSON.stringify({ messages: [{ role: 'user', content: 'private question' }] })].join('\n'))
    const why = sftRowProblem(path)
    expect(why).toBe('row 3 has fewer than two messages')
    writeFileSync(path, [good, JSON.stringify({ messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: '  ' }] })].join('\n'))
    expect(sftRowProblem(path)).toBe('row 2 has no assistant text to learn')
    expect(String(sftRowProblem(path))).not.toContain('private')
  })
})
