/**
 * Learning jobs (the owner's brief of 2026-12-20, section 8, "Worker contract and interruption"): one validated
 * envelope shared by the local executor and a pull-based worker, a spool with expiring leases, and the admission
 * decision over fresh device readings.
 *
 *   - A job names a reviewed recipe from `RECIPES` (code, never data): no command, path, script, URL, package or model
 *     download is accepted in a job; inputs are named by hash in a manifest; seeds within the recipe's range; a budget
 *     within the recipe's cap; an expiry; a policy epoch (a job of an older epoch is refused: the owner changed the
 *     policy since); the device class it may run on. Anything else in the envelope is refused by name.
 *   - The spool is a folder (a temporary one in tests; an explicitly configured private folder otherwise): `queue/`,
 *     `claims/`, `results/`. A worker claims a job by an atomic rename with a lease that expires; it heartbeats; it
 *     publishes a result by writing a temporary file and renaming it. The main PC accepts a result once, for the
 *     attempt and worker that hold the lease, never after the lease expired, and only in the recipe's result schema.
 *     An expired lease returns the job to the queue as its next attempt; a late reply of the old attempt is refused.
 *   - Admission is a pure decision over a reading of this device taken now: unknown or stale means unavailable; another
 *     workload's GPU claim, foreground use, pending pictures, too little memory or disk each refuse by name; a job's
 *     own claim is not another's.
 *
 * Nothing here starts a process: the executor that runs an admitted job is `runJob`, which takes the child-process
 * runner as a dependency (`liveChildRun` of `engine/training/trainingRun.ts` on this PC, a stand-in in tests).
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWrite } from './files.js'

// ── Recipes: reviewed code ───────────────────────────────────────────────────

export type Recipe = {
  id: string
  device: 'cpu' | 'gpu'
  /** The program and its arguments, fixed here; a job adds only `--seed <n>` and `--out <its own folder>`. */
  program: 'python'
  script: string
  args: string[]
  seedRange: [number, number]
  maxMinutes: number
  minFreeRamMB: number
  minFreeDiskMB: number
  /** The result's required fields and their types. */
  result: Record<string, 'number' | 'boolean' | 'string'>
}

export const RECIPES: Record<string, Recipe> = {
  'tiny-sft-cpu': {
    id: 'tiny-sft-cpu', device: 'cpu', program: 'python', script: 'engine/learning/py/tiny_trainer.py', args: ['--demo', 'sft'],
    seedRange: [0, 0], maxMinutes: 5, minFreeRamMB: 512, minFreeDiskMB: 64,
    result: { steps: 'number', first_loss: 'number', last_loss: 'number', base_unchanged: 'boolean', adapter_changed: 'boolean', neutral_equals_base: 'boolean' },
  },
  'tiny-grpo-cpu': {
    id: 'tiny-grpo-cpu', device: 'cpu', program: 'python', script: 'engine/learning/py/tiny_trainer.py', args: ['--demo', 'grpo'],
    seedRange: [0, 0], maxMinutes: 5, minFreeRamMB: 512, minFreeDiskMB: 64,
    result: { groups: 'number', flat_groups: 'number', optimizer_steps: 'number', p_right_before: 'number', p_right_after: 'number' },
  },
}

// ── The envelope ─────────────────────────────────────────────────────────────

export type Job = {
  schema: 'cynco-job/1'
  id: string
  attempt: number
  recipe: string
  /** Which machine class may run it; a worker of another refuses it. */
  device: 'cpu' | 'gpu'
  policyEpoch: number
  expiresAt: number
  budgetMinutes: number
  seed: number
  /** Inputs by hash only: names and sha-256. Paths are refused. */
  inputs: Array<{ name: string; sha256: string }>
  /** The exact parent and adapter identities a recipe trains from; null for the synthetic recipes. */
  parent: string | null
}

const JOB_KEYS = new Set(['schema', 'id', 'attempt', 'recipe', 'device', 'policyEpoch', 'expiresAt', 'budgetMinutes', 'seed', 'inputs', 'parent'])

/** Every reason the envelope is refused; empty when it is a job this code will run. */
export function jobProblems(raw: unknown, o: { now: number; policyEpoch: number }): string[] {
  const why: string[] = []
  const j = raw as Record<string, unknown> | null
  if (!j || typeof j !== 'object' || Array.isArray(j)) return ['not a job envelope']
  for (const k of Object.keys(j)) if (!JOB_KEYS.has(k)) why.push(`unknown field ${k}: a job carries no command, path, script or code`)
  if (j.schema !== 'cynco-job/1') why.push('schema is not cynco-job/1')
  if (typeof j.id !== 'string' || !/^job-[0-9a-f]{12}$/.test(j.id)) why.push('the id is not an opaque job id')
  if (!Number.isInteger(j.attempt) || (j.attempt as number) < 1) why.push('the attempt is not a whole number from 1')
  const recipe = typeof j.recipe === 'string' ? RECIPES[j.recipe] : undefined
  if (!recipe) why.push(`no reviewed recipe ${String(j.recipe)}`)
  if (j.device !== 'cpu' && j.device !== 'gpu') why.push('the device is not cpu or gpu')
  else if (recipe && recipe.device !== j.device) why.push(`the recipe runs on ${recipe.device}, not ${j.device}`)
  if (j.policyEpoch !== o.policyEpoch) why.push(`the policy epoch is ${String(j.policyEpoch)}, the owner's is ${o.policyEpoch}`)
  if (typeof j.expiresAt !== 'number' || j.expiresAt <= o.now) why.push('the job has expired')
  if (typeof j.budgetMinutes !== 'number' || !(j.budgetMinutes > 0) || (recipe && j.budgetMinutes > recipe.maxMinutes)) why.push(`the budget is not within the recipe's ${recipe?.maxMinutes ?? '?'} minutes`)
  if (!Number.isInteger(j.seed) || (recipe && ((j.seed as number) < recipe.seedRange[0] || (j.seed as number) > recipe.seedRange[1]))) why.push('the seed is outside the recipe\'s range')
  if (!Array.isArray(j.inputs) || j.inputs.some(i => !i || typeof i.name !== 'string' || !/^[\w.-]{1,64}$/.test(i.name) || typeof i.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(i.sha256))) why.push('an input is not a plain name with a sha-256 (no paths)')
  if (j.parent !== null && (typeof j.parent !== 'string' || !/^[\w.:-]{1,128}$/.test(j.parent))) why.push('the parent is not an identity')
  return why
}

export function newJob(recipe: string, o: { now: number; policyEpoch: number; ttlMs?: number; budgetMinutes?: number; seed?: number; inputs?: Job['inputs']; parent?: string | null }): Job {
  const r = RECIPES[recipe]
  if (!r) throw new Error(`no reviewed recipe ${recipe}`)
  return {
    schema: 'cynco-job/1', id: `job-${randomBytes(6).toString('hex')}`, attempt: 1, recipe, device: r.device, policyEpoch: o.policyEpoch,
    expiresAt: o.now + (o.ttlMs ?? 3_600_000), budgetMinutes: o.budgetMinutes ?? r.maxMinutes, seed: o.seed ?? r.seedRange[0], inputs: o.inputs ?? [], parent: o.parent ?? null,
  }
}

/** The result a recipe must produce: its fields and their types, and nothing that is not finite. */
export function resultProblems(recipe: Recipe, raw: unknown): string[] {
  const r = raw as Record<string, unknown> | null
  if (!r || typeof r !== 'object') return ['not a result object']
  const why: string[] = []
  for (const [k, t] of Object.entries(recipe.result)) {
    if (typeof r[k] !== t) why.push(`${k} is not a ${t}`)
    else if (t === 'number' && !Number.isFinite(r[k] as number)) why.push(`${k} is not finite`)
  }
  return why
}

// ── Admission ────────────────────────────────────────────────────────────────

export type DeviceReading = {
  /** When the reading was taken (ms). */
  at: number
  device: 'cpu' | 'gpu'
  /** Which machine: the image box's picture queue is its own, and only a job there waits for it. Unset: treated as the image box. */
  host?: 'main' | 'image-box'
  /** The holder of the GPU claim, or null when there is none; undefined when it could not be read. */
  gpuClaim?: { holder: string } | null
  /** Someone is using the PC (input, a turn, a model request); undefined: not read. */
  foreground?: boolean
  /** Pictures waiting in the image queue; undefined: not read. */
  pendingPictures?: number
  freeRamMB?: number
  freeDiskMB?: number
}

export const STALE_MS = 60_000

/** Admitted, or every reason not, from a reading of this device; unknown or stale is unavailable. */
export function admit(job: Job, reading: DeviceReading | null, o: { now: number; self: string }): { admitted: boolean; why: string[] } {
  const recipe = RECIPES[job.recipe]
  const why: string[] = []
  if (!recipe) return { admitted: false, why: [`no reviewed recipe ${job.recipe}`] }
  if (!reading) return { admitted: false, why: ['no reading of this device: unavailable'] }
  if (o.now - reading.at > STALE_MS) why.push(`the reading is ${Math.round((o.now - reading.at) / 1000)} s old: unavailable`)
  if (reading.device !== job.device && job.device === 'gpu') why.push('this device has no GPU for a GPU job')
  if (job.device === 'gpu') {
    if (reading.gpuClaim === undefined) why.push('the GPU claim could not be read: unavailable')
    else if (reading.gpuClaim && reading.gpuClaim.holder !== o.self) why.push(`the GPU is claimed by ${reading.gpuClaim.holder}`)
  }
  if (reading.foreground === undefined) why.push('foreground use could not be read: unavailable')
  else if (reading.foreground) why.push('the PC is in use: foreground work comes first')
  if (reading.host !== 'main') {
    if (reading.pendingPictures === undefined) why.push('the picture queue could not be read: unavailable')
    else if (reading.pendingPictures > 0) why.push(`${reading.pendingPictures} picture(s) are waiting: they come first`)
  }
  if (reading.freeRamMB === undefined || reading.freeRamMB < recipe.minFreeRamMB) why.push(`free memory ${reading.freeRamMB ?? 'unread'} MB, the recipe needs ${recipe.minFreeRamMB}`)
  if (reading.freeDiskMB === undefined || reading.freeDiskMB < recipe.minFreeDiskMB) why.push(`free disk ${reading.freeDiskMB ?? 'unread'} MB, the recipe needs ${recipe.minFreeDiskMB}`)
  return { admitted: why.length === 0, why }
}

// ── The spool ────────────────────────────────────────────────────────────────

export type Claim = { jobId: string; attempt: number; worker: string; leaseUntil: number }
export type Result = { jobId: string; attempt: number; worker: string; status: 'done' | 'failed' | 'cancelled'; result: Record<string, unknown> | null; why: string | null }


export class Spool {
  constructor(readonly dir: string) {
    for (const d of ['queue', 'claims', 'results', 'accepted']) mkdirSync(join(dir, d), { recursive: true })
  }

  submit(job: Job): void {
    atomicWrite(join(this.dir, 'queue', `${job.id}.json`), JSON.stringify(job))
  }

  queued(): string[] {
    return readdirSync(join(this.dir, 'queue')).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).sort()
  }

  /** A worker takes the oldest job its device can run: an atomic rename, so two workers never hold one job. */
  claim(worker: string, device: 'cpu' | 'gpu', o: { now: number; leaseMs: number }): { job: Job; claim: Claim } | null {
    for (const id of this.queued()) {
      const from = join(this.dir, 'queue', `${id}.json`)
      let job: Job
      try { job = JSON.parse(readFileSync(from, 'utf-8')) } catch { continue }
      if (job.device !== device) continue
      const to = join(this.dir, 'claims', `${id}.json`)
      try { renameSync(from, to) } catch { continue }
      const claim: Claim = { jobId: id, attempt: job.attempt, worker, leaseUntil: o.now + o.leaseMs }
      atomicWrite(join(this.dir, 'claims', `${id}.lease.json`), JSON.stringify(claim))
      return { job, claim }
    }
    return null
  }

  lease(jobId: string): Claim | null {
    try { return JSON.parse(readFileSync(join(this.dir, 'claims', `${jobId}.lease.json`), 'utf-8')) } catch { return null }
  }

  /** Extends the lease of the worker that holds it, while it holds it. */
  heartbeat(c: Claim, o: { now: number; leaseMs: number }): boolean {
    const held = this.lease(c.jobId)
    if (!held || held.worker !== c.worker || held.attempt !== c.attempt || held.leaseUntil < o.now) return false
    atomicWrite(join(this.dir, 'claims', `${c.jobId}.lease.json`), JSON.stringify({ ...held, leaseUntil: o.now + o.leaseMs }))
    return true
  }

  /** A worker's result, written whole. Whether it counts is the main PC's to decide (`accept`). */
  publish(r: Result): void {
    atomicWrite(join(this.dir, 'results', `${r.jobId}.${r.attempt}.${r.worker}.json`), JSON.stringify(r))
  }

  /** The holder gives a job up without a result it wants taken (not admitted, failed): its claim and lease go, and it does not run again. */
  release(c: Claim): void {
    const held = this.lease(c.jobId)
    if (!held || held.worker !== c.worker || held.attempt !== c.attempt) return
    rmSync(join(this.dir, 'claims', `${c.jobId}.lease.json`), { force: true })
    rmSync(join(this.dir, 'claims', `${c.jobId}.json`), { force: true })
  }

  /** Leases that ran out go back to the queue as the next attempt; their late results will be refused. */
  expire(o: { now: number }): string[] {
    const back: string[] = []
    for (const f of readdirSync(join(this.dir, 'claims')).filter(n => n.endsWith('.lease.json'))) {
      const c: Claim = JSON.parse(readFileSync(join(this.dir, 'claims', f), 'utf-8'))
      if (c.leaseUntil >= o.now) continue
      const jobFile = join(this.dir, 'claims', `${c.jobId}.json`)
      if (!existsSync(jobFile)) { rmSync(join(this.dir, 'claims', f), { force: true }); continue }
      const job: Job = JSON.parse(readFileSync(jobFile, 'utf-8'))
      rmSync(join(this.dir, 'claims', f), { force: true })
      rmSync(jobFile, { force: true })
      this.submit({ ...job, attempt: job.attempt + 1 })
      back.push(c.jobId)
    }
    return back
  }

  /**
   * The main PC takes a result once: for the attempt and the worker that hold an unexpired lease, in the recipe's
   * schema. A second copy, a late reply of an expired attempt, a result from another worker or a malformed one is
   * refused by name and changes nothing.
   */
  accept(r: Result, o: { now: number }): { accepted: boolean; why: string | null } {
    const done = join(this.dir, 'accepted', `${r.jobId}.json`)
    if (existsSync(done)) return { accepted: false, why: 'a result of this job was accepted already' }
    const c = this.lease(r.jobId)
    if (!c) return { accepted: false, why: 'no lease is held for this job (expired, released or never claimed)' }
    if (c.attempt !== r.attempt) return { accepted: false, why: `the result is of attempt ${r.attempt}; the lease is of attempt ${c.attempt}` }
    if (c.worker !== r.worker) return { accepted: false, why: `the result is from ${r.worker}; the lease is held by ${c.worker}` }
    if (c.leaseUntil < o.now) return { accepted: false, why: 'the lease expired before the result was taken' }
    const jobFile = join(this.dir, 'claims', `${r.jobId}.json`)
    const job: Job = JSON.parse(readFileSync(jobFile, 'utf-8'))
    if (r.status === 'done') {
      const problems = resultProblems(RECIPES[job.recipe], r.result)
      if (problems.length) return { accepted: false, why: `the result is not in the recipe's schema: ${problems.join('; ')}` }
    }
    atomicWrite(done, JSON.stringify({ ...r, acceptedAt: o.now, recipe: job.recipe, digest: createHash('sha256').update(JSON.stringify(r.result)).digest('hex') }))
    rmSync(join(this.dir, 'claims', `${r.jobId}.lease.json`), { force: true })
    rmSync(jobFile, { force: true })
    return { accepted: true, why: null }
  }
}

// ── The executor ─────────────────────────────────────────────────────────────

/** The child runner: `liveChildRun` of `engine/training/trainingRun.ts` on this PC (owned tree, cap, stop signal). */
export type JobRunner = (program: string, argv: string[], o: { capMs: number; cwd?: string; signal?: AbortSignal }) => Promise<{ code: number | null; stdout?: string; why?: string }>

/**
 * Runs an admitted job's recipe: the recipe's own program and arguments, the job's seed only where the recipe takes
 * one, its own output folder, the budget as the cap, a cancel signal (foreground use, a picture, the owner) that ends
 * the owned tree. The result is the recipe's JSON on the last lines of its output, checked against the schema.
 */
export async function runJob(job: Job, o: { root: string; outDir: string; run: JobRunner; signal?: AbortSignal; worker: string }): Promise<Result> {
  const recipe = RECIPES[job.recipe]
  const base: Omit<Result, 'status' | 'result' | 'why'> = { jobId: job.id, attempt: job.attempt, worker: o.worker }
  if (!recipe) return { ...base, status: 'failed', result: null, why: `no reviewed recipe ${job.recipe}` }
  mkdirSync(o.outDir, { recursive: true })
  const argv = [join(o.root, recipe.script), ...recipe.args, '--out', o.outDir]
  const r = await o.run(recipe.program, argv, { capMs: job.budgetMinutes * 60_000, cwd: o.root, signal: o.signal })
  if (o.signal?.aborted) return { ...base, status: 'cancelled', result: null, why: 'cancelled: the device was needed' }
  if (r.code !== 0) return { ...base, status: 'failed', result: null, why: r.why ?? `the recipe ended with code ${r.code}` }
  let parsed: unknown
  const out = r.stdout ?? ''
  try { parsed = JSON.parse(out.slice(out.indexOf('{'))) } catch { return { ...base, status: 'failed', result: null, why: 'the recipe printed no result' } }
  const problems = resultProblems(recipe, parsed)
  if (problems.length) return { ...base, status: 'failed', result: null, why: `the result is not in the recipe's schema: ${problems.join('; ')}` }
  return { ...base, status: 'done', result: parsed as Record<string, unknown>, why: null }
}
