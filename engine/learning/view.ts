/**
 * What the owner is shown of the learning loop (the owner's brief of 2026-12-20, section 11), read from the records on
 * every ask: what is on, which scopes may contribute, the decisions recorded by scope, operation and outcome, each
 * candidate version with its state and last transition, what each specialist is routed to, and the last learning night.
 * One reader for the terminal command (`cli.ts status`) and the dashboard's Learning tab (`GET /api/learning`).
 *
 * It never carries an example's text: counts, keys, states, hashes and the reasons people or the engine gave for a
 * transition. A record that cannot be read is an entry of `errors`, never a guess, and says which record and the kind
 * of failure, never a path (the view reaches a paired phone).
 *
 * `mode` is the switch as the process that asks reads it (the engine for the dashboard, the shell for the terminal):
 * it decides recording and routing in that engine. Night training is decided in the daemon's own environment, which
 * neither can read, so the view says what the policy names for the night and what the last night's record shows, and
 * claims nothing about whether the daemon's switch is on.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Candidates, type CandidateState } from './candidates.js'
import { EpisodeStore, learningMode, readPolicy } from './episodes.js'
import { nightPolicy } from './night.js'

export type LearningView = {
  mode: 'off' | 'observe' | 'train'
  scopes: string[]
  excluded: string[]
  keepsText: boolean
  /**
   * What the policy names for the night shift's learning job, as the job itself reads it (`nightPolicy`, night.ts):
   * the reviewed recipes, the names that are none, and why nothing would train whatever the daemon's switch says.
   */
  nightPolicy: { recipes: string[]; unknown: string[]; why: string | null }
  episodes: {
    total: number
    unreadable: number
    orphanOutcomes: number
    groups: Array<{ scope: string; operation: string; n: number; passed: number; failed: number; unknown: number }>
  }
  /** The registry's revision: a control names the one it was decided on. */
  revision: number
  candidates: Array<{
    key: string
    specialist: string
    scope: string
    state: CandidateState
    generation: string | null
    sha256: string
    parent: string
    last: { to: CandidateState; at: number; by: string; why: string } | null
  }>
  routes: Array<{ specialist: string; key: string | null; since: number }>
  lastNight: { night: string; jobs: Array<{ recipe: string; status: string; why: string | null; seconds: number }> } | null
  errors: string[]
}

/** The kind of a failure, without its message: a file-system message carries the path. */
const kind = (e: unknown): string => (e as NodeJS.ErrnoException)?.code ?? (e instanceof SyntaxError ? 'not valid JSON' : 'error')

export function learningView(home: string, env: Record<string, string | undefined> = process.env): LearningView {
  const errors: string[] = []
  const policy = readPolicy(home)
  const v: LearningView = {
    mode: learningMode(env), scopes: policy.projects, excluded: policy.excludedProjects, keepsText: policy.content,
    nightPolicy: nightPolicy(home),
    episodes: { total: 0, unreadable: 0, orphanOutcomes: 0, groups: [] },
    revision: 0, candidates: [], routes: [], lastNight: null, errors,
  }
  try {
    const { episodes, unreadable, orphanOutcomes } = new EpisodeStore(home).read()
    const by = new Map<string, LearningView['episodes']['groups'][number]>()
    for (const e of episodes) {
      const k = `${e.projectId}\n${e.operation}`
      const g = by.get(k) ?? { scope: e.projectId, operation: e.operation, n: 0, passed: 0, failed: 0, unknown: 0 }
      g.n++; g[e.outcome]++
      by.set(k, g)
    }
    v.episodes = { total: episodes.length, unreadable, orphanOutcomes, groups: [...by.values()] }
  } catch (e) {
    errors.push(`the recorded decisions cannot be read (${kind(e)})`)
  }
  try {
    const reg = new Candidates(home).read()
    v.revision = reg.revision
    v.candidates = Object.values(reg.versions).map(c => {
      const h = c.history.at(-1)
      return { key: c.key, specialist: c.specialist, scope: c.scope, state: c.state, generation: c.generation, sha256: c.sha256, parent: c.parent, last: h ? { to: h.to, at: h.at, by: h.by, why: h.why } : null }
    })
    v.routes = Object.entries(reg.active).map(([specialist, a]) => ({ specialist, key: a.key, since: a.since }))
  } catch (e) {
    errors.push(`the candidate registry cannot be read (${kind(e)})`)
  }
  try {
    const dir = join(home, 'learning', 'runs')
    const last = existsSync(dir) ? readdirSync(dir).filter(f => /^night-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().at(-1) : undefined
    if (last) {
      const r = JSON.parse(readFileSync(join(dir, last), 'utf-8')) as { night?: unknown; jobs?: unknown }
      const jobs = Array.isArray(r.jobs) ? r.jobs as Array<Record<string, unknown>> : []
      v.lastNight = {
        night: typeof r.night === 'string' ? r.night : last.slice('night-'.length, -'.json'.length),
        jobs: jobs.map(j => ({ recipe: String(j.recipe ?? ''), status: String(j.status ?? ''), why: typeof j.why === 'string' ? j.why : null, seconds: typeof j.seconds === 'number' ? j.seconds : 0 })),
      }
    }
  } catch (e) {
    errors.push(`the last learning night's record cannot be read (${kind(e)})`)
  }
  return v
}
