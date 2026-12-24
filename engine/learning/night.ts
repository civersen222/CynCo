/**
 * The learning job of the night shift (the owner's brief of 2026-12-20, section 8): standing authorization, scoped.
 *
 * Off unless `LOCALCODE_LEARNING=train` in the daemon's environment and the owner's policy file names the recipes
 * (`<CynCo home>/learning/policy.json`: `{ "train": { "recipes": ["tiny-sft-cpu"] } }`), each one of `RECIPES`. The
 * night shift being on grants nothing: the job says it is off (`learningAuthorization`), the shift skips it and does not
 * count its nights. A run cannot opt itself in: the engine never writes the policy, and the job's process reads it
 * again before anything starts.
 *
 * In its run (`runLearningNight`, the night shift's process for `--job learning`), each authorized recipe becomes a job
 * in the spool under `<CynCo home>/learning/spool`, is claimed by this PC, admitted on a reading taken now (memory and
 * disk read here; foreground use is the night gate's, which admitted this process and ends it when the PC stops being
 * quiet; this PC's own pictures run on the image box, so its queue is not this host's), run through the owned child
 * and, when done, accepted. The night's record goes to `<CynCo home>/learning/runs/night-<date>.json`; one notice says
 * what ran, what it cost and that the recipes are synthetic; the same result twice is not said twice. Synthetic
 * recipes only for now: training on the served parent is owed on hardware with the owner.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statfsSync, writeFileSync } from 'node:fs'
import { freemem } from 'node:os'
import { join } from 'node:path'
import { postNotice, type NoticeInput } from '../notices.js'
import { admit, newJob, RECIPES, runJob, Spool, type JobRunner } from './jobs.js'

type Env = Record<string, string | undefined>

/**
 * What the owner's policy names for the night, read from the policy file alone: the reviewed recipes, the names that
 * are none, and why nothing would train (`why`), or null. One name that is not a reviewed recipe stops the whole night:
 * a policy the job cannot read whole is not run in part. The one reading the job and the owner's view share; the
 * switch is not read here (it is the daemon's own).
 */
export function nightPolicy(home: string): { recipes: string[]; unknown: string[]; why: string | null } {
  let raw: { train?: { recipes?: unknown } }
  try { raw = JSON.parse(readFileSync(join(home, 'learning', 'policy.json'), 'utf-8')) } catch { return { recipes: [], unknown: [], why: 'the learning policy names no recipe (no policy file)' } }
  const named = Array.isArray(raw?.train?.recipes) ? raw.train!.recipes.filter((r): r is string => typeof r === 'string') : []
  const reviewed = (r: string) => Object.prototype.hasOwnProperty.call(RECIPES, r)
  const recipes = named.filter(reviewed), unknown = named.filter(r => !reviewed(r))
  if (named.length === 0) return { recipes, unknown, why: 'the learning policy names no recipe to train' }
  if (unknown.length > 0) return { recipes, unknown, why: `the learning policy names no reviewed recipe ${unknown[0]}` }
  return { recipes, unknown, why: null }
}

/** The recipes the owner named, or why the job is off. */
function authorizedRecipes(o: { home: string; env: Env }): string[] | string {
  if (o.env.LOCALCODE_LEARNING !== 'train') return 'LOCALCODE_LEARNING is not train in the daemon\'s environment'
  const p = nightPolicy(o.home)
  return p.why ?? p.recipes
}

/** Null when the owner authorized training; otherwise why the learning job is off. */
export function learningAuthorization(o: { home: string; env: Env }): string | null {
  const r = authorizedRecipes(o)
  return typeof r === 'string' ? r : null
}

function readMemoryDisk(home: string): { freeRamMB?: number; freeDiskMB?: number } {
  let freeDiskMB: number | undefined
  try { const s = statfsSync(home); freeDiskMB = Math.floor((Number(s.bavail) * Number(s.bsize)) / 1048576) } catch { freeDiskMB = undefined }
  return { freeRamMB: Math.floor(freemem() / 1048576), freeDiskMB }
}

export type LearningNightResult = { line: string; notice: NoticeInput | null }

export async function runLearningNight(o: {
  home: string
  root: string
  env?: Env
  run: JobRunner
  dry?: boolean
  now?: () => number
  readMemory?: () => { freeRamMB?: number; freeDiskMB?: number }
  log?: (line: string) => void
}): Promise<LearningNightResult> {
  const env = o.env ?? process.env
  const now = o.now ?? Date.now
  const log = o.log ?? (line => console.log(line))
  const recipes = authorizedRecipes({ home: o.home, env })
  if (typeof recipes === 'string') return { line: `not authorized: ${recipes}`, notice: null }
  if (o.dry) return { line: `dry run: would run ${recipes.join(', ')}; nothing started or written`, notice: null }

  const spool = new Spool(join(o.home, 'learning', 'spool'))
  const outcomes: Array<{ recipe: string; jobId: string; status: string; why: string | null; accepted: boolean; seconds: number; result: Record<string, unknown> | null }> = []
  for (const recipe of recipes) {
    const t0 = now()
    spool.submit(newJob(recipe, { now: t0, policyEpoch: 1 }))
    const taken = spool.claim('main', RECIPES[recipe].device, { now: t0, leaseMs: RECIPES[recipe].maxMinutes * 60_000 + 60_000 })
    if (!taken) { outcomes.push({ recipe, jobId: '-', status: 'not claimed', why: 'the spool gave no job for this device', accepted: false, seconds: 0, result: null }); continue }
    const mem = (o.readMemory ?? (() => readMemoryDisk(o.home)))()
    const verdict = admit(taken.job, { at: now(), device: 'cpu', host: 'main', gpuClaim: null, foreground: false, ...mem }, { now: now(), self: 'learning' })
    if (!verdict.admitted) {
      spool.release(taken.claim)
      outcomes.push({ recipe, jobId: taken.job.id, status: 'not admitted', why: verdict.why.join('; '), accepted: false, seconds: 0, result: null })
      continue
    }
    const r = await runJob(taken.job, { root: o.root, outDir: join(o.home, 'learning', 'out', taken.job.id), run: o.run, worker: 'main' })
    const accepted = r.status === 'done' ? spool.accept(r, { now: now() }).accepted : (spool.release(taken.claim), false)
    outcomes.push({ recipe, jobId: taken.job.id, status: r.status, why: r.why, accepted, seconds: Math.round((now() - t0) / 1000), result: r.result })
    log(`[learning] ${recipe}: ${r.status}${r.why ? ` (${r.why})` : ''}`)
  }

  const night = new Date(now()).toISOString().slice(0, 10)
  mkdirSync(join(o.home, 'learning', 'runs'), { recursive: true })
  writeFileSync(join(o.home, 'learning', 'runs', `night-${night}.json`), JSON.stringify({ schema: 'cynco-learning-night/1', night, jobs: outcomes }, null, 2))

  const line = outcomes.map(x => `${x.recipe} ${x.status}${x.status === 'not admitted' ? `: ${x.why}` : ''}`).join('; ')
  const words = outcomes.map(x => {
    const r = x.result
    const what = r && 'last_loss' in r ? `loss ${Number(r.first_loss).toFixed(3)} to ${Number(r.last_loss).toFixed(3)}, base unchanged ${r.base_unchanged}, neutral equal to base ${r.neutral_equals_base}`
      : r && 'p_right_after' in r ? `the rewarded action from ${Number(r.p_right_before).toFixed(3)} to ${Number(r.p_right_after).toFixed(3)}; ${r.flat_groups} of ${r.groups} groups flat`
      : ''
    return `- ${x.recipe}: ${x.status}${x.why ? ` (${x.why})` : ''}${what ? `; ${what}` : ''}${x.seconds ? `; ${x.seconds} s` : ''}`
  })
  // The same outcome twice is said once: a digest of what was said, kept beside the runs.
  const digest = createHash('sha256').update(JSON.stringify(outcomes.map(x => [x.recipe, x.status, x.why]))).digest('hex').slice(0, 16)
  const stateFile = join(o.home, 'learning', 'night-state.json')
  let last: string | null = null
  try { last = JSON.parse(readFileSync(stateFile, 'utf-8')).lastNotice ?? null } catch { last = null }
  writeFileSync(stateFile, JSON.stringify({ lastNotice: digest, night }))
  if (last === digest && existsSync(stateFile)) return { line, notice: null }
  const notice: NoticeInput = {
    id: 'learning-night', from: 'learning',
    title: `${outcomes.length} learning job${outcomes.length === 1 ? '' : 's'} ran on the night of ${night}`,
    body: [
      ...words,
      '',
      'These recipes are synthetic: they show the machinery trains, saves and restores on this PC, not that CynCo got better at your work. Nothing was served or promoted.',
      `The night's record: ${join('learning', 'runs', `night-${night}.json`)} under the CynCo home.`,
    ].join('\n'),
  }
  // On the dashboard's Notices tab, as the security watch's are; the same id renews the open one in place.
  postNotice(o.home, notice)
  return { line, notice }
}
