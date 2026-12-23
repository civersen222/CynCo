/**
 * The training pipeline's stages, safe to import (the brief of 2026-12-20, section 3B). `runTraining.ts` is only the
 * command line around `runTrainingStage`; nothing here runs on import.
 *
 * What a stage may do:
 *
 *   stats     read only.
 *   dataset   writes `sft.jsonl`, `dpo.jsonl` and `stats.json` to the datasets folder; with `--dry-run` into a throwaway
 *             folder, removed afterwards.
 *   sft       trains a candidate. Refused before anything starts when the dataset is of an older format, the corpus is
 *             not ready, the version already exists, or another training run holds the lock. The trainer writes into
 *             a fresh job folder (`adapters/.jobs/<job>/out`); only a run that ended with code 0 and left adapter files
 *             is moved to `adapters/<version>`, with its job record, `job.json`, status `complete`. A failed, cancelled
 *             or interrupted run leaves a `failed` record in its job folder and no version. With `--dry-run` every row
 *             of the dataset is checked and the command that would run is shown: nothing is started or written.
 *   full      dataset, then sft. It ends with the candidate: it never promotes (it did, and with `--dry-run` it promoted
 *             whatever an earlier run had left at the version).
 *   convert   makes one candidate's GGUF and checks it, installing it nowhere: a completed run's version, on the base
 *             its job record names, through llama.cpp's converter into a fresh job folder; the checked file and its
 *             record then move into the version's folder together (`converted/`, one rename). With `--dry-run` the
 *             command is shown; nothing is started or written.
 *   promote   installs and registers one candidate, the owner's explicit step. Only a version folder whose job record
 *             says a run of that version completed and that holds a completed conversion; a folder without them (an
 *             older run, a copy, a half-written folder, a converted file with no record) is refused. It converts
 *             nothing. With `--dry-run` the records are checked and the command shown; nothing is started.
 *
 * Every child (the trainer, the converter, the install script) is started from an argument list, never a shell line, owned as a tree and
 * ended with it (`ownedExec`, `engine/processTree.ts`), with a time cap.
 */
import { execFile } from 'node:child_process'
import { randomBytes, createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DPO_FORMAT, evaluateReadiness, exportDatasets, loadTrajectories, summarizeCorpus, type DatasetStats } from './datasetBuilder.js'
import { adapterNames } from './adapterNames.js'
import type { TrainingArgs } from './trainingArgs.js'
import { ownedExec, ownProcessTree } from '../processTree.js'
import { resolveAdapter } from '../llama/modelResolver.js'
import { readGgufTensors } from '../llama/gguf.js'
import { loraPairs } from '../llama/adapterRegistry.js'

export const JOB_RECORD = 'job.json'
export const JOBS_FOLDER = '.jobs'
/** One file per run that holds the lock, named by its pid: `.lock.<pid>`. */
export const LOCK_PREFIX = '.lock.'
/** What a trainer must leave for its run to count: the adapter's weights (PEFT's file names). */
export const ADAPTER_WEIGHTS = ['adapter_model.safetensors', 'adapter_model.bin']
const TRAIN_CAP_MS = 3_600_000
const PROMOTE_CAP_MS = 600_000
const CONVERT_CAP_MS = 1_800_000
/**
 * A completed conversion in a version's folder: one folder holding the converted adapter and the record that it was
 * made and checked, moved into place by one rename, so the file is never there without its record.
 */
export const CONVERTED_DIR = 'converted'
export const CONVERTED = join(CONVERTED_DIR, 'adapter.gguf')
export const CONVERT_RECORD = join(CONVERTED_DIR, 'convert.json')
const OUTTYPE = 'q8_0'

export type JobRecord = {
  schema: 1
  jobId: string
  version: string
  status: 'running' | 'complete' | 'failed'
  base: string
  /** The dataset as it was handed to the trainer: every row of the file. */
  dataset: { sha256: string; rows: number; dpoFormat: string | null }
  /** What the trainer says it learned from (its `training_meta.json`): rows after those left out, and the tokens the loss was on. */
  trained?: { rows: number; leftOut: Record<string, number>; targetTokens: number }
  startedAt: string
  endedAt?: string
  why?: string
}

/**
 * What a version's folder holds of a conversion: none, a completed one (the file and a record that names it), or a
 * `converted` folder that no completed conversion of this stage left (no record, or a record that is not `complete`).
 */
function conversionIn(versionDir: string): { state: 'none' } | { state: 'complete'; sha256: string } | { state: 'not ours' } {
  if (!existsSync(join(versionDir, CONVERTED_DIR))) return { state: 'none' }
  try {
    const rec = JSON.parse(readFileSync(join(versionDir, CONVERT_RECORD), 'utf-8')) as { status?: unknown; sha256?: unknown }
    if (rec.status === 'complete' && typeof rec.sha256 === 'string') return { state: 'complete', sha256: rec.sha256 }
  } catch { return { state: 'not ours' } }
  return { state: 'not ours' }
}
const NOT_OURS = (dir: string) => `${dir} holds a ${CONVERTED_DIR} folder that no completed conversion left (it has no record saying so). It is not used and not written over: look at it, remove it by hand, then convert again`

/** One child process: the program, its arguments, a cap. The code it ended with, or null and why it did not end. */
/** A child started from an argument list, its tree owned: its exit code (null when cut or not started), why, and its output. */
export type ChildRun = (program: string, argv: string[], o: { capMs: number; cwd?: string; signal?: AbortSignal }) => Promise<{ code: number | null; why?: string; stdout?: string }>

export type TrainingDeps = {
  /** The CynCo home: trajectories, rewards, datasets and adapters are under it. */
  home: string
  run: ChildRun
  log: (line: string) => void
  /** The folder of `train_sft.py` and `convert_and_promote.sh`. */
  scriptsDir: string
  python: string
  /**
   * llama.cpp's `convert_lora_to_gguf.py`, or null when it is not on this PC (`findConverter`): it comes with
   * llama.cpp's source and is never fetched here.
   */
  converter: string | null
  /** The bash that runs `convert_and_promote.sh`: Git for Windows' on Windows (a bare `bash` there is WSL's), null when there is none. */
  bash: string | null
}

/** Where the converter is looked for: `<CynCo home>/bin` and `<CynCo home>/llama.cpp`. */
export function findConverter(home: string): string | null {
  return [join(home, 'bin', 'convert_lora_to_gguf.py'), join(home, 'llama.cpp', 'convert_lora_to_gguf.py')].find(existsSync) ?? null
}

/** Why a freshly converted file is not a usable LoRA adapter, or null with how many tensors it holds. */
export function convertedProblem(path: string): { tensors: number } | string {
  let t
  try { t = readGgufTensors(path) } catch (e) { return `it cannot be read as a GGUF file (${(e as Error).message.split('\n')[0]})` }
  if (t.kv.get('general.type') !== 'adapter' || t.kv.get('adapter.type') !== 'lora') return 'its header does not say it is a LoRA adapter'
  if (t.tensors.size === 0) return 'it holds no tensor'
  const pairs = loraPairs(t)
  if (typeof pairs === 'string') return pairs
  for (const [target, { a, b }] of pairs) if (!a || !b) return `it holds only one half of the pair for ${target}`
  return { tensors: t.tensors.size }
}

/** The real child: `execFile` with the arguments as a list, its tree owned and ended at the cap. */
export const liveChildRun: ChildRun = async (program, argv, o) => {
  try {
    const r = await ownedExec(
      callback => execFile(program, argv, { cwd: o.cwd, encoding: 'utf-8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, callback),
      { capMs: o.capMs, own: ownProcessTree, signal: o.signal },
    )
    // The tail of what it said, capped; the trainer's output can be long.
    const said = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split(/\r?\n/).slice(-40).join('\n')
    if (said) console.log(said)
    if (o.signal?.aborted) return { code: null, why: 'stopped: the device was needed', stdout: r.stdout ?? '' }
    if (r.timedOut) return { code: null, why: `ended at its cap of ${Math.round(o.capMs / 60000)} min` }
    if (r.overran) return { code: null, why: 'its output overran the cap and it was ended' }
    const err = r.err as (Error & { code?: unknown }) | null
    if (err && typeof err.code === 'string') return { code: null, why: `could not be started (${err.code})` }
    return { code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: r.stdout ?? '' }
  } catch (e) {
    return { code: null, why: `could not be started (${(e as Error).message})` }
  }
}

const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

/** Why the SFT file is not trainable row by row (every row, the last included), or null. No row's text is said. */
export function sftRowProblem(path: string): string | null {
  const lines = readFileSync(path, 'utf-8').split('\n').filter(l => l.trim())
  if (lines.length === 0) return 'it has no rows'
  for (const [i, line] of lines.entries()) {
    let row: unknown
    try { row = JSON.parse(line) } catch { return `row ${i + 1} is not JSON` }
    const msgs = (row as { messages?: unknown })?.messages
    if (!Array.isArray(msgs) || msgs.length < 2) return `row ${i + 1} has fewer than two messages`
    if ((msgs[0] as { role?: unknown } | null)?.role === 'assistant') return `row ${i + 1} starts with the assistant's turn: there is nothing it answers`
    for (const m of msgs) {
      if (!m || typeof m !== 'object' || typeof (m as any).content !== 'string' || !['system', 'user', 'assistant', 'tool'].includes((m as any).role)) return `row ${i + 1} has a message that is not {role, content}`
    }
    if (!msgs.some(m => (m as any).role === 'assistant' && (m as any).content.trim())) return `row ${i + 1} has no assistant text to learn`
  }
  return null
}

function readStats(datasets: string): DatasetStats | string {
  const statsPath = join(datasets, 'stats.json')
  if (!existsSync(join(datasets, 'sft.jsonl')) || !existsSync(statsPath)) return `no dataset in ${datasets}; run --stage dataset first`
  let stats: DatasetStats
  try { stats = JSON.parse(readFileSync(statsPath, 'utf-8')) } catch { return 'stats.json is not valid JSON; run --stage dataset' }
  for (const k of ['usableExamples', 'pairableNegatives', 'avgReward', 'sftExamples', 'dpoPairs'] as const) {
    if (typeof stats[k] !== 'number') return `stats.json has no ${k}: it predates the grounded labeler; run --stage dataset`
  }
  // A dataset exported before the pairs were one decision each (format 1) paired unrelated tasks: never trained on.
  if (stats.dpoFormat !== DPO_FORMAT) return `the dataset was exported in an older pair format (${stats.dpoFormat ?? 'cynco-dpo/1'}), which paired unrelated tasks; run --stage dataset to export it again`
  return stats
}

const pidAlive = (pid: number): boolean => {
  try { return Number.isInteger(pid) && pid > 0 && (process.kill(pid, 0), true) } catch { return false }
}

/**
 * One training run at a time. Each run writes its own `.lock.<pid>` first (exclusively), then looks at the others: one
 * whose pid is alive holds the lock and this run gives its own up and refuses; one whose pid is gone is removed. A run
 * only ever removes its own file or a dead pid's, so two runs starting together both refuse, and never both run.
 */
function takeLock(jobs: string): (() => void) | string {
  mkdirSync(jobs, { recursive: true })
  const name = `${LOCK_PREFIX}${process.pid}`
  const mine = join(jobs, name)
  try { writeFileSync(mine, String(process.pid), { flag: 'wx' }) } catch { return 'this process already holds a training lock' }
  for (const f of readdirSync(jobs).filter(n => n.startsWith(LOCK_PREFIX) && n !== name)) {
    const pid = Number(f.slice(LOCK_PREFIX.length))
    if (pidAlive(pid)) { rmSync(mine, { force: true }); return `another training run holds the lock (pid ${pid})` }
    rmSync(join(jobs, f), { force: true })
  }
  return () => rmSync(mine, { force: true })
}

function logReadiness(log: (l: string) => void, readiness: ReturnType<typeof evaluateReadiness>): void {
  log('Readiness:')
  for (const c of readiness.conditions) {
    log(`  [${c.ok ? 'PASS' : 'FAIL'}] ${c.name}: ${c.display} (need ${c.required})`)
    if (c.reason) log(`         ${c.reason}`)
  }
}

export async function runTrainingStage(args: TrainingArgs, deps: TrainingDeps): Promise<number> {
  const log = (m: string) => deps.log(`[training] ${m}`)
  const dirs = {
    trajectories: join(deps.home, 'trajectories'), rewards: join(deps.home, 'rewards'),
    datasets: join(deps.home, 'datasets'), adapters: join(deps.home, 'adapters'),
  }

  const dataset = (): DatasetStats => {
    if (!args.dryRun) return exportDatasets(dirs.datasets, dirs.trajectories, dirs.rewards)
    const scratch = mkdtempSync(join(tmpdir(), 'cynco-dataset-dry-'))
    try {
      log(`dry run: the dataset is exported to a throwaway folder and removed`)
      return exportDatasets(scratch, dirs.trajectories, dirs.rewards)
    } finally { rmSync(scratch, { recursive: true, force: true }) }
  }

  const train = async (datasetsDir: string): Promise<number> => {
    let names
    try { names = adapterNames(args.version) } catch (e) { log(`ERROR: ${(e as Error).message}`); return 1 }
    const stats = readStats(datasetsDir)
    if (typeof stats === 'string') { log(`ERROR: ${stats}`); return 1 }
    const readiness = evaluateReadiness(stats)
    logReadiness(log, readiness)
    const sftPath = join(datasetsDir, 'sft.jsonl')
    const rowProblem = sftRowProblem(sftPath)
    if (rowProblem) { log(`ERROR: the SFT dataset cannot be trained on: ${rowProblem}`); return 1 }
    const versionDir = join(dirs.adapters, names.dir)
    const argvFor = (out: string) => [join(deps.scriptsDir, 'train_sft.py'), '--data', sftPath, '--output', out, '--base', args.base]
    if (args.dryRun) {
      log(`dry run: ${stats.sftExamples} rows checked, every one of them; nothing is trained or written`)
      if (!readiness.ready) log('dry run: the corpus is not ready, so a real run would stop here')
      if (existsSync(versionDir)) log(`dry run: ${names.dir} exists, so a real run would refuse it: a version is never written over`)
      log(`dry run: a real run would start ${deps.python} ${argvFor('<a fresh job folder>').join(' ')}`)
      return 0
    }
    if (!readiness.ready) { log('Corpus is not ready. Aborting training.'); return 1 }
    const exists = () => { log(`ERROR: ${names.dir} exists; a version is never written over. Name a new one with --version`); return 1 }
    // Asked first, so a refusal writes nothing, and again under the lock (below), where no other run can make it.
    if (existsSync(versionDir)) return exists()
    const jobs = join(dirs.adapters, JOBS_FOLDER)
    const release = takeLock(jobs)
    if (typeof release === 'string') { log(`ERROR: ${release}`); return 1 }
    if (existsSync(versionDir)) { release(); return exists() }
    const jobId = `job-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`
    const jobDir = join(jobs, jobId)
    const out = join(jobDir, 'out')
    mkdirSync(out, { recursive: true })
    const record: JobRecord = {
      schema: 1, jobId, version: args.version, status: 'running', base: args.base,
      dataset: { sha256: sha256(sftPath), rows: stats.sftExamples, dpoFormat: stats.dpoFormat ?? null }, startedAt: new Date().toISOString(),
    }
    const write = (where: string) => writeFileSync(join(where, JOB_RECORD), JSON.stringify(record, null, 2) + '\n')
    write(jobDir)
    try {
      log(`job ${jobId}: training ${args.version} on ${stats.sftExamples} rows`)
      const r = await deps.run(deps.python, argvFor(out), { capMs: TRAIN_CAP_MS })
      const produced = ADAPTER_WEIGHTS.some(f => existsSync(join(out, f)))
      if (r.code !== 0 || !produced) {
        record.status = 'failed'
        record.why = r.code !== 0 ? (r.why ?? `the trainer ended with code ${r.code}`) : `the trainer ended with code 0 and left no adapter weights (${ADAPTER_WEIGHTS.join(' or ')})`
        record.endedAt = new Date().toISOString()
        write(jobDir)
        log(`Training failed: ${record.why}. Job ${jobId} is kept, no version was made.`)
        return 1
      }
      record.status = 'complete'
      record.endedAt = new Date().toISOString()
      // What the trainer says it learned from. A trainer that wrote no such file leaves the record with the dataset's
      // count alone; one that cannot be read is said.
      const metaFile = join(out, 'training_meta.json')
      if (existsSync(metaFile)) {
        try {
          const meta = JSON.parse(readFileSync(metaFile, 'utf-8')) as { rows_trained?: unknown; rows_left_out?: unknown; target_tokens?: unknown }
          if (typeof meta.rows_trained === 'number') record.trained = { rows: meta.rows_trained, leftOut: (meta.rows_left_out && typeof meta.rows_left_out === 'object' ? meta.rows_left_out : {}) as Record<string, number>, targetTokens: typeof meta.target_tokens === 'number' ? meta.target_tokens : 0 }
        } catch (e) {
          log(`note: the trainer's training_meta.json cannot be read (${e instanceof SyntaxError ? 'not valid JSON' : (e as NodeJS.ErrnoException).code ?? 'error'}); the job record says only what the dataset held`)
        }
      }
      write(out)
      renameSync(out, versionDir)
      write(jobDir)
      log(`Training complete: candidate ${names.dir} (job ${jobId}). It is not promoted: run --stage promote --version ${args.version} after reviewing it.`)
      return 0
    } finally {
      release()
    }
  }

  switch (args.stage) {
    case 'stats': {
      const trajectories = loadTrajectories(dirs.trajectories, dirs.rewards)
      const stats = summarizeCorpus(trajectories)
      log(`Trajectory files: ${stats.totalTasks}; with rewards: ${stats.tasksWithRewards}; usable: ${stats.usableExamples}`)
      log(`Negative examples: ${stats.negativeExamples} (${stats.pairableNegatives} pairable, as one decision answered two ways)`)
      const readiness = evaluateReadiness(stats)
      logReadiness(log, readiness)
      log(`Ready for SFT: ${readiness.ready ? 'YES' : 'NO'}`)
      return 0
    }
    case 'dataset': {
      const stats = dataset()
      log(`SFT examples: ${stats.sftExamples}; DPO pairs: ${stats.dpoPairs} (${stats.pairableNegatives} pairable negatives)`)
      return 0
    }
    case 'sft':
      return train(dirs.datasets)
    case 'full': {
      if (args.dryRun) {
        const scratch = mkdtempSync(join(tmpdir(), 'cynco-dataset-dry-'))
        try {
          exportDatasets(scratch, dirs.trajectories, dirs.rewards)
          const code = await train(scratch)
          log('dry run of full: nothing was trained, converted, registered or promoted')
          return code
        } finally { rmSync(scratch, { recursive: true, force: true }) }
      }
      dataset()
      return train(dirs.datasets)
    }
    case 'convert': {
      // Conversion on its own: a checked, inert file in the candidate's folder, installed nowhere (the brief, 3B).
      let names
      try { names = adapterNames(args.version) } catch (e) { log(`ERROR: ${(e as Error).message}`); return 1 }
      const versionDir = join(dirs.adapters, names.dir)
      let record: JobRecord | null = null
      try { record = JSON.parse(readFileSync(join(versionDir, JOB_RECORD), 'utf-8')) } catch { record = null }
      if (!record || record.status !== 'complete' || record.version !== args.version) {
        log(`ERROR: ${names.dir} was not made by a completed training run of ${args.version} (no job record saying so); it is not converted`)
        return 1
      }
      if (record.base !== args.base) { log(`ERROR: ${names.dir} was trained on ${record.base}, not ${args.base}; convert it with --base ${record.base}`); return 1 }
      const target = join(versionDir, CONVERTED_DIR)
      const alreadyThere = (): string | null => {
        const have = conversionIn(versionDir)
        return have.state === 'complete' ? `${names.dir} is converted already (${CONVERTED_DIR}); a converted file is never written over. Name a new version to convert again` : have.state === 'not ours' ? NOT_OURS(names.dir) : null
      }
      const before = alreadyThere()
      if (before) { log(`ERROR: ${before}`); return 1 }
      if (!deps.converter) { log('ERROR: convert_lora_to_gguf.py was not found (looked in bin and llama.cpp under the CynCo home). It comes with llama.cpp\'s source, at the commit of the build that serves; nothing was converted'); return 1 }
      // The converter reads the base's configuration; from a name that is not a folder here it would fetch it.
      let baseIsFolder = false
      try { baseIsFolder = existsSync(record.base) && readdirSync(record.base).length >= 0 } catch { baseIsFolder = false }
      if (!baseIsFolder) { log(`ERROR: the base ${record.base} is not a folder on this PC: the converter would fetch its configuration from the network. Nothing was converted`); return 1 }
      const jobs = join(dirs.adapters, JOBS_FOLDER)
      const argvFor = (out: string) => [deps.converter!, '--base', record!.base, '--outtype', OUTTYPE, '--outfile', out, versionDir]
      if (args.dryRun) {
        log(`dry run: a real run would start ${deps.python} ${argvFor(`<a fresh job folder>/${CONVERTED}`).join(' ')}; nothing is converted or written`)
        return 0
      }
      const release = takeLock(jobs)
      if (typeof release === 'string') { log(`ERROR: ${release}`); return 1 }
      try {
        // Asked again under the lock: another conversion may have finished while this one waited for it.
        const meanwhile = alreadyThere()
        if (meanwhile) { log(`ERROR: ${meanwhile}`); return 1 }
        const jobId = `convert-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`
        const jobDir = join(jobs, jobId)
        mkdirSync(join(jobDir, CONVERTED_DIR), { recursive: true })
        const out = join(jobDir, CONVERTED)
        const failed = (why: string): number => {
          writeFileSync(join(jobDir, 'convert-failed.json'), JSON.stringify({ schema: 1, jobId, version: args.version, status: 'failed', why }, null, 2) + '\n')
          log(`Conversion failed: ${why}. Job ${jobId} is kept; nothing was put in ${names.dir}.`)
          return 1
        }
        const r = await deps.run(deps.python, argvFor(out), { capMs: CONVERT_CAP_MS })
        if (r.code !== 0) return failed(r.why ?? `the converter ended with code ${r.code}`)
        if (!existsSync(out)) return failed('the converter ended with code 0 and wrote no file')
        const checked = convertedProblem(out)
        if (typeof checked === 'string') return failed(`the converted file is not a usable LoRA adapter: ${checked}`)
        const done = { schema: 1, jobId, version: args.version, status: 'complete', base: record.base, outtype: OUTTYPE, sha256: sha256(out), bytes: readFileSync(out).length, tensors: checked.tensors, convertedAt: new Date().toISOString() }
        // The record beside the file in the job's own folder, then the folder into place by one rename: the version
        // holds the file and its record together or neither, wherever a run is cut.
        const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? 'error'
        try { writeFileSync(join(jobDir, CONVERT_RECORD), JSON.stringify(done, null, 2) + '\n') } catch (e) { return failed(`the record of the conversion could not be written (${codeOf(e)})`) }
        try { renameSync(join(jobDir, CONVERTED_DIR), target) } catch (e) { return failed(`the conversion could not be moved into ${names.dir} (${codeOf(e)})`) }
        writeFileSync(join(jobDir, 'convert-done.json'), JSON.stringify(done, null, 2) + '\n')
        log(`Converted: ${names.dir}/${CONVERTED}, ${done.bytes} bytes, ${done.tensors} tensors, sha256 ${done.sha256}. It is installed nowhere: it serves only through your own adapters.yaml and an approval of this exact file.`)
        return 0
      } finally {
        release()
      }
    }
    case 'promote': {
      let names
      try { names = adapterNames(args.version) } catch (e) { log(`ERROR: ${(e as Error).message}`); return 1 }
      const versionDir = join(dirs.adapters, names.dir)
      let record: JobRecord | null = null
      try { record = JSON.parse(readFileSync(join(versionDir, JOB_RECORD), 'utf-8')) } catch { record = null }
      if (!record || record.status !== 'complete' || record.version !== args.version) {
        log(`ERROR: ${names.dir} was not made by a completed training run of ${args.version} (no job record saying so); it is not promoted`)
        return 1
      }
      // An adapter is converted against the base it was trained on, which its job record names, never a default.
      if (record.base !== args.base) {
        log(`ERROR: ${names.dir} was trained on ${record.base}, not ${args.base}; promote it with --base ${record.base}`)
        return 1
      }
      // The adapters folder is named outright: the script's own default is under the real home, whatever home this run has.
      // Only a file a completed conversion made and checked is installed, as it is, and only while it is still that
      // file: promotion converts nothing itself (the script's own conversion checks nothing and would fetch a base's
      // configuration from the network).
      const convertedAt = join(versionDir, CONVERTED)
      const converted = conversionIn(versionDir)
      if (converted.state === 'not ours') { log(`ERROR: ${NOT_OURS(names.dir)}. Nothing was promoted`); return 1 }
      if (converted.state === 'none') { log(`ERROR: ${names.dir} has not been converted; run --stage convert --version ${args.version} --base ${record.base} first. Nothing was promoted`); return 1 }
      if (!existsSync(convertedAt) || sha256(convertedAt) !== converted.sha256) { log(`ERROR: ${names.dir}/${CONVERTED} is not the file that was checked when it was converted; it is not promoted`); return 1 }
      const argv = [join(deps.scriptsDir, 'convert_and_promote.sh'), '--adapter', versionDir, '--base', record.base, '--name', names.file, '--tag', names.ollamaTag, '--adapters-dir', dirs.adapters, '--gguf', convertedAt]
      if (!deps.bash) { log('ERROR: no bash to run the install script with (Git for Windows was not found); nothing was promoted'); return 1 }
      if (args.dryRun) {
        log(`dry run: ${names.dir} is the candidate of job ${record.jobId}; a real run would start ${deps.bash} ${argv.join(' ')}`)
        return 0
      }
      const r = await deps.run(deps.bash, argv, { capMs: PROMOTE_CAP_MS })
      if (r.code !== 0) { log(`Promotion failed: ${r.why ?? `the install script ended with code ${r.code}`}`); return 1 }
      try {
        log(`Adapter promoted: ${resolveAdapter(names.file, dirs.adapters)}`)
        return 0
      } catch (e) {
        log(`Promotion reported success but the engine cannot load the result: ${(e as Error).message}`)
        return 1
      }
    }
    default:
      log(`Unknown stage: ${args.stage}. Available stages: stats, dataset, sft, full, convert, promote`)
      return 1
  }
}
