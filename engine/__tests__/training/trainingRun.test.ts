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
import { CONVERTED, CONVERTED_DIR, CONVERT_RECORD, JOB_RECORD, JOBS_FOLDER, LOCK_PREFIX, runTrainingStage, sftRowProblem } from '../../training/trainingRun.js'
import type { ChildRun } from '../../training/childRun.js'
import { ggufTableBytes, loraHeader } from '../helpers/ggufBytes.js'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gitBash } from '../../apps/gitBash.js'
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
const stage = (stage: string, o: { version?: string; dryRun?: boolean; base?: string; bash?: string | null; converter?: string | null } = {}) =>
  runTrainingStage({ stage, base: o.base ?? 'tiny-base', version: o.version ?? 'v9', dryRun: o.dryRun ?? false }, { home, run, log: l => said.push(l), scriptsDir: join(home, 'scripts'), python: 'python', bash: o.bash === undefined ? 'bash' : o.bash, converter: o.converter === undefined ? join(home, 'bin', 'convert_lora_to_gguf.py') : o.converter })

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

  it('a completed run makes a candidate; full stops there; a candidate that was not converted is never promoted', async () => {
    readyCorpus()
    behave = async (program, argv) => {
      if (program === 'python') {
        const out = argv[argv.indexOf('--output') + 1]
        writeFileSync(join(out, 'adapter_model.safetensors'), 'new weights')
        // What the trainer says it learned from: fewer rows than the dataset holds, because some were left out.
        writeFileSync(join(out, 'training_meta.json'), JSON.stringify({ rows_trained: 7, rows_left_out: { 'is longer than a sequence': 3 }, target_tokens: 420 }))
      }
      return { code: 0 }
    }
    expect(await stage('full')).toBe(0)
    expect(calls.map(c => c.program)).toEqual(['python'])
    const dir = join(home, 'adapters', adapterNames('v9').dir)
    const record = JSON.parse(readFileSync(join(dir, JOB_RECORD), 'utf-8'))
    expect(record).toMatchObject({ status: 'complete', version: 'v9', base: 'tiny-base', dataset: { dpoFormat: DPO_FORMAT } })
    // The record says what was trained on, not only what the dataset held (the review of 2026-12-23).
    expect(record.trained).toEqual({ rows: 7, leftOut: { 'is longer than a sequence': 3 }, targetTokens: 420 })
    expect(record.dataset.rows).toBeGreaterThan(7)
    // Promotion converts nothing itself: without a checked conversion it starts nothing, in a dry run or a real one.
    for (const dryRun of [true, false]) {
      expect(await stage('promote', { dryRun })).toBe(1)
      expect(said.at(-1)).toMatch(/has not been converted; run --stage convert --version v9 --base tiny-base first/)
    }
    // A converted file left in the candidate's folder with no record of a completed conversion (the old script wrote
    // one there) is not a conversion either.
    writeFileSync(join(dir, 'adapter.gguf'), 'unchecked')
    expect(await stage('promote')).toBe(1)
    expect(calls.map(c => c.program)).toEqual(['python'])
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

  it('a trainer\'s own record that cannot be read is said, and the job record claims nothing it did not read', async () => {
    readyCorpus()
    behave = async (program, argv) => {
      if (program === 'python') {
        const out = argv[argv.indexOf('--output') + 1]
        writeFileSync(join(out, 'adapter_model.safetensors'), 'w')
        writeFileSync(join(out, 'training_meta.json'), '{ "rows_trained": ')
      }
      return { code: 0 }
    }
    expect(await stage('full')).toBe(0)
    expect(said.join('\n')).toMatch(/note: the trainer's training_meta\.json cannot be read \(not valid JSON\); the job record says only what the dataset held/)
    const record = JSON.parse(readFileSync(join(home, 'adapters', adapterNames('v9').dir, JOB_RECORD), 'utf-8'))
    expect(record.status).toBe('complete')
    expect(record.trained).toBeUndefined()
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


  it('every row is checked, the last one included, and no row\'s text is said', () => {
    const path = join(home, 'sft.jsonl')
    const good = JSON.stringify({ messages: [{ role: 'user', content: 'private question' }, { role: 'assistant', content: 'answer' }] })
    writeFileSync(path, [good, good, JSON.stringify({ messages: [{ role: 'user', content: 'private question' }] })].join('\n'))
    const why = sftRowProblem(path)
    expect(why).toBe('row 3 has fewer than two messages')
    writeFileSync(path, [good, JSON.stringify({ messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: '  ' }] })].join('\n'))
    expect(sftRowProblem(path)).toBe('row 2 has no assistant text to learn')
    // A row that opens with the assistant answers nothing: the trainer's template cannot place it (the review of 2026-12-23).
    writeFileSync(path, [good, JSON.stringify({ messages: [{ role: 'assistant', content: 'answer' }, { role: 'user', content: 'q' }] })].join('\n'))
    expect(sftRowProblem(path)).toBe('row 2 starts with the assistant\'s turn: there is nothing it answers')
    expect(String(sftRowProblem(path))).not.toContain('private')
  })
})

describe('conversion writes a checked, inert artifact, or nothing (the brief, section 3B)', () => {
  /** A real small GGUF LoRA file, as the converter writes one. */
  const lora = (o: { type?: string; halves?: 'both' | 'one' } = {}) =>
    ggufTableBytes(loraHeader('qwen35', o.type ? { type: o.type } : {}), o.halves === 'one' ? [['blk.0.attn_q.weight.lora_a', [4, 16]]] : [['blk.0.attn_q.weight.lora_a', [4, 16]], ['blk.0.attn_q.weight.lora_b', [16, 4]]])
  /** A candidate made by a completed run on a base that is a folder on this PC. */
  async function candidate(): Promise<{ base: string; dir: string }> {
    readyCorpus()
    const base = join(home, 'base-model')
    mkdirSync(base)
    behave = async (program, argv) => { if (program === 'python' && argv.includes('--data')) writeFileSync(join(argv[argv.indexOf('--output') + 1], 'adapter_model.safetensors'), 'weights'); return { code: 0 } }
    expect(await stage('full', { base })).toBe(0)
    calls.length = 0
    return { base, dir: join(home, 'adapters', adapterNames('v9').dir) }
  }
  const converts = (bytes: Buffer | string | null, code: number | null = 0) => async (_p: string, argv: string[]) => {
    if (bytes !== null) writeFileSync(argv[argv.indexOf('--outfile') + 1], bytes)
    return { code }
  }

  it('a completed candidate converts into its own folder: the file, its record with the hash, and nothing installed anywhere', async () => {
    const { base, dir } = await candidate()
    const bytes = lora()
    behave = converts(bytes)
    expect(await stage('convert', { base })).toBe(0)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ program: 'python', argv: expect.arrayContaining([join(home, 'bin', 'convert_lora_to_gguf.py'), '--base', base, '--outtype', 'q8_0', '--outfile']) })
    // Converted in a job folder first, never in the version's own folder.
    expect(calls[0].argv[calls[0].argv.indexOf('--outfile') + 1]).toContain(JOBS_FOLDER)
    expect(readFileSync(join(dir, CONVERTED)).equals(bytes)).toBe(true)
    expect(JSON.parse(readFileSync(join(dir, CONVERT_RECORD), 'utf-8'))).toMatchObject({ version: 'v9', base, outtype: 'q8_0', sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, tensors: 2 })
    // Inert: no file where the engine looks for an installed adapter.
    expect(existsSync(join(home, 'adapters', `${adapterNames('v9').file}.gguf`))).toBe(false)
    expect(said.join('\n')).toMatch(/installed nowhere/)
  })

  for (const [name, bytes, code, why] of [
    ['a converter that fails', null, 1, /the converter ended with code 1/],
    ['a converter that says it succeeded and wrote nothing', null, 0, /wrote no file/],
    ['a file that is not a GGUF', 'not a gguf at all', 0, /not a usable LoRA adapter/],
    ['a GGUF that does not say it is an adapter', 'model', 0, /does not say it is a LoRA adapter/],
    ['a LoRA with one half of a pair', 'one', 0, /only one half/],
  ] as const) {
    it(`${name}: nothing reaches the version's folder, and the reason is said`, async () => {
      const { base, dir } = await candidate()
      behave = converts(bytes === 'model' ? lora({ type: 'model' }) : bytes === 'one' ? lora({ halves: 'one' }) : bytes, code)
      const before = readdirSync(dir).sort()
      expect(await stage('convert', { base })).toBe(1)
      expect(readdirSync(dir).sort()).toEqual(before)
      expect(said.join('\n')).toMatch(why)
    })
  }

  it('refused before anything starts: no completed run, another base, no converter, a base that is not a folder, already converted', async () => {
    staleAdapter('v8')
    expect(await stage('convert', { version: 'v8' })).toBe(1)
    const { base, dir } = await candidate()
    expect(await stage('convert', { base: 'another-base' })).toBe(1)
    expect(await stage('convert', { base, converter: null })).toBe(1)
    expect(said.join('\n')).toMatch(/convert_lora_to_gguf\.py was not found/)
    expect(calls).toEqual([])
    behave = converts(lora())
    expect(await stage('convert', { base })).toBe(0)
    calls.length = 0
    expect(await stage('convert', { base })).toBe(1)
    expect(said.join('\n')).toMatch(/converted already/)
    expect(calls).toEqual([])
    expect(existsSync(join(dir, CONVERTED))).toBe(true)
  })

  it('the converted file and its record are in the version\'s folder together or not at all', async () => {
    const { base, dir } = await candidate()
    // Whatever the converter leaves, the version's folder gains one folder by one rename, holding both.
    behave = converts(lora())
    expect(await stage('convert', { base })).toBe(0)
    expect(readdirSync(join(dir, CONVERTED_DIR)).sort()).toEqual(['adapter.gguf', 'convert.json'])
    // The record names the file it stands beside: its hash is the file's.
    const record = JSON.parse(readFileSync(join(dir, CONVERT_RECORD), 'utf-8'))
    expect(record.sha256).toBe(createHash('sha256').update(readFileSync(join(dir, CONVERTED))).digest('hex'))
    // A folder with the file and no record (a cut write, a hand's work) is not a completed conversion: not promoted.
    rmSync(join(dir, CONVERT_RECORD))
    calls.length = 0
    expect(await stage('promote', { base })).toBe(1)
    expect(calls).toEqual([])
  })

  it('a record that cannot be written leaves the version without the file too: the two move together, record first', async () => {
    const { base, dir } = await candidate()
    // The converter leaves, beside its file, a folder where this stage writes the record: the record cannot be written.
    behave = async (_p, argv) => {
      const out = argv[argv.indexOf('--outfile') + 1]
      writeFileSync(out, lora())
      mkdirSync(join(dirname(out), 'convert.json'))
      return { code: 0 }
    }
    expect(await stage('convert', { base })).toBe(1)
    expect(said.join('\n')).toMatch(/Conversion failed: the record of the conversion could not be written \(\w+\)/)
    // With the file moved first and its record written after, the version would now hold a converted file and no record.
    expect(existsSync(join(dir, CONVERTED_DIR))).toBe(false)
  })

  it('a conversion that another run finished meanwhile is refused, never thrown and never written over', async () => {
    const { base, dir } = await candidate()
    const first = lora()
    // While this converter runs, another conversion of the same version lands in the version's folder.
    behave = async (_p, argv) => {
      writeFileSync(argv[argv.indexOf('--outfile') + 1], lora())
      mkdirSync(join(dir, CONVERTED_DIR))
      writeFileSync(join(dir, CONVERTED), first)
      writeFileSync(join(dir, CONVERT_RECORD), JSON.stringify({ status: 'complete', sha256: createHash('sha256').update(first).digest('hex') }))
      return { code: 0 }
    }
    expect(await stage('convert', { base })).toBe(1)
    expect(said.join('\n')).toMatch(/Conversion failed: the conversion could not be moved into .* \(\w+\)/)
    expect(readdirSync(join(dir, CONVERTED_DIR)).sort()).toEqual(['adapter.gguf', 'convert.json'])
    expect(readFileSync(join(dir, CONVERTED)).equals(first)).toBe(true)
  })

  it('a converted folder that no completed conversion left is named as that by both stages, never used and never written over', async () => {
    const { base, dir } = await candidate()
    mkdirSync(join(dir, CONVERTED_DIR))
    writeFileSync(join(dir, CONVERTED), 'put here by hand')
    behave = converts(lora())
    for (const s of ['convert', 'promote'] as const) {
      expect(await stage(s, { base })).toBe(1)
      expect(said.at(-1)).toMatch(/holds a converted folder that no completed conversion left \(it has no record saying so\)\. It is not used and not written over/)
    }
    expect(calls).toEqual([])
    expect(readFileSync(join(dir, CONVERTED), 'utf-8')).toBe('put here by hand')
    // A record that does not say a conversion completed is no better than none.
    for (const record of [{ status: 'failed' }, { status: 'complete' }, 'not an object']) {
      writeFileSync(join(dir, CONVERT_RECORD), JSON.stringify(record))
      for (const s of ['convert', 'promote'] as const) {
        expect(await stage(s, { base })).toBe(1)
        expect(said.at(-1)).toMatch(/holds a converted folder that no completed conversion left/)
      }
    }
    expect(calls).toEqual([])
  })

  it('no bash to install with: refused before anything starts', async () => {
    const { base } = await candidate()
    behave = converts(lora())
    expect(await stage('convert', { base })).toBe(0)
    calls.length = 0
    expect(await stage('promote', { base, bash: null })).toBe(1)
    expect(calls).toEqual([])
    expect(said.at(-1)).toMatch(/no bash/)
  })

  it('a base that is not a folder on this PC is refused: the converter would fetch its configuration from the network', async () => {
    readyCorpus()
    behave = async (program, argv) => { if (program === 'python') writeFileSync(join(argv[argv.indexOf('--output') + 1], 'adapter_model.safetensors'), 'w'); return { code: 0 } }
    expect(await stage('full', { base: 'some-org/some-model' })).toBe(0)
    calls.length = 0
    expect(await stage('convert', { base: 'some-org/some-model' })).toBe(1)
    expect(calls).toEqual([])
    expect(said.join('\n')).toMatch(/is not a folder on this PC/)
  })

  it('a dry run starts nothing and writes nothing', async () => {
    const { base } = await candidate()
    const before = tree()
    expect(await stage('convert', { base, dryRun: true })).toBe(0)
    expect(calls).toEqual([])
    expect(tree()).toEqual(before)
  })

  it('promotion installs the converted file it is handed, and refuses one that changed since it was checked', async () => {
    const { base, dir } = await candidate()
    behave = converts(lora())
    expect(await stage('convert', { base })).toBe(0)
    calls.length = 0
    behave = async (program) => { if (program === 'bash') writeFileSync(join(home, 'adapters', `${adapterNames('v9').file}.gguf`), 'gguf'); return { code: 0 } }
    expect(await stage('promote', { base })).toBe(0)
    expect(calls[0].argv).toEqual(expect.arrayContaining(['--gguf', join(dir, CONVERTED), '--adapters-dir', join(home, 'adapters')]))
    writeFileSync(join(dir, CONVERTED), 'tampered')
    calls.length = 0
    expect(await stage('promote', { base })).toBe(1)
    expect(calls).toEqual([])
    expect(said.join('\n')).toMatch(/is not the file that was checked/)
  })
})

describe('the converter script itself, run for real', () => {
  const bash = process.platform === 'win32' ? gitBash() : 'bash'
  const script = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'training', 'scripts', 'convert_and_promote.sh')

  it.skipIf(!bash)('with --gguf it installs that file where it is told, converts nothing and makes no Ollama model', () => {
    const work = join(home, 'work')
    mkdirSync(work)
    const file = join(work, 'adapter.gguf')
    writeFileSync(file, 'the checked file')
    const adapters = join(home, 'elsewhere', 'adapters')
    const out = execFileSync(bash!, [script, '--adapter', work, '--base', 'a-base', '--name', 'cynco-x', '--tag', 'cynco-x:v1', '--gguf', file, '--adapters-dir', adapters, '--no-ollama'], { encoding: 'utf-8', timeout: 30_000 })
    expect(readFileSync(join(adapters, 'cynco-x.gguf'), 'utf-8')).toBe('the checked file')
    expect(out).toMatch(/already converted/)
    expect(out).toMatch(/Ollama model not created/)
    expect(out).not.toMatch(/Convert LoRA to GGUF/)
    // Nothing was written under the home's own adapters folder, which this run did not name.
    expect(readdirSync(join(home, 'adapters'))).toEqual([])
  }, 60_000)

  it.skipIf(!bash)('a --gguf that names no file is refused, and nothing is installed', () => {
    const adapters = join(home, 'elsewhere', 'adapters')
    let code = 0
    try { execFileSync(bash!, [script, '--adapter', home, '--base', 'b', '--name', 'cynco-x', '--tag', 't', '--gguf', join(home, 'nothing.gguf'), '--adapters-dir', adapters, '--no-ollama'], { encoding: 'utf-8', timeout: 30_000, stdio: 'pipe' }) } catch (e) { code = (e as { status: number }).status }
    expect(code).toBe(1)
    expect(existsSync(adapters)).toBe(false)
  }, 60_000)
})
