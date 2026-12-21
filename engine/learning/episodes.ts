/**
 * Decision episodes (the owner's brief of 2026-12-20, section 6): one decision CynCo made, the route that served it and,
 * later, what came of it. The unit the discovery of section 7 and the datasets of section 6 read.
 *
 * **Off by default.** Nothing is recorded unless `LOCALCODE_LEARNING` is `observe` and the decision's scope is one the
 * owner named in `<CynCo home>/learning/policy.json` (`{ "projects": ["project:<slug>" | "folder:<path>"],
 * "excludedProjects": [...], "content": false }`); an excluded scope is never recorded, whatever else says, and there is
 * no wildcard. A run cannot opt itself in: the policy is the owner's file, read here and never written by the engine.
 *
 * Metrics and content are apart: an episode always holds what identifies the decision (task, parent, attempt, session,
 * scope, operation, specialist or none, route, prompt version, time) and holds its steps (the text) only when the
 * policy says `"content": true`. The task-level episode the loop records holds no text at all: its conversation is the
 * trajectory snapshot of the same task id, which is the training package's, sanitized there.
 *
 * The store is append-only JSON lines under `<CynCo home>/learning/episodes/`, one file per scope: an `episode` record
 * when the decision is made, `outcome` records later. An outcome is idempotent per source (a retry or a second writer
 * of the same outcome is one, a later one from the same source replaces it); the owner's word outranks a measurement,
 * which outranks an inference, and verdicts that disagree are said. A torn line, a record of another schema and an
 * outcome whose episode is not there are counted, never taken for records. Each record is written with one append that
 * starts on a fresh line, so a line torn by a crash costs only itself.
 */
import { createHash } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { assembleBasePrompt } from '../engine/systemPromptText.js'

export const EPISODE_SCHEMA = 1

/** One step of what happened, as text already sanitized by the caller; `kind` says whose it was. */
export type EpisodeStep = { kind: 'instruction' | 'correction' | 'action' | 'result' | 'answer'; text: string }

export type EpisodeRoute = { provider: string; model: string; adapter: string | null }

export type DecisionEpisode = {
  type: 'episode'
  schema: number
  /** Opaque, local. */
  id: string
  taskId: string
  /** The task this one was a retry or a continuation of, when it was. */
  parentTaskId: string | null
  attempt: number
  sessionId: string
  /** `project:<slug>` or `folder:<path>` (`scopeOf`). */
  projectId: string
  /** The bounded operation the decision belonged to (`task`, `compaction`, ...). */
  operation: string
  /** The specialist that served it, or null: neutral inference, or no specialist existed. */
  specialist: string | null
  /** The prompt the decision was made under (`promptVersion`): a regression confined to one build is found by it. */
  harnessVersion: string
  route: EpisodeRoute
  validators: Array<{ name: string; result: 'passed' | 'failed' | 'unknown' }>
  /** What was visible when the decision was made, and what was done; empty unless the policy allows content. */
  steps: EpisodeStep[]
  /** Whether `steps` were allowed to be kept when it was recorded. */
  content?: boolean
  /** A hash of the exact input the decision was made from, kept even when its text is not: the same input, the same key. */
  inputKey?: string
  at: string
}

export type EpisodeOutcome = {
  type: 'outcome'
  schema: number
  episodeId: string
  /** Who established it: a test run, the owner, a later task. One outcome per source. */
  source: string
  verdict: 'passed' | 'failed' | 'unknown'
  confidence: 'owner' | 'measured' | 'inferred'
  at: string
}

export type LearningPolicy = { projects: string[]; excludedProjects: string[]; content: boolean }

type Env = Record<string, string | undefined>
type Gate = { home: string; env?: Env }

/**
 * The switch: `observe` records episodes; `train` records them and lets the night shift's learning job train the
 * recipes the owner's policy names (`night.ts`); anything else, or unset, records and trains nothing.
 */
export function learningMode(env: Env = process.env): 'off' | 'observe' | 'train' {
  const v = env.LOCALCODE_LEARNING
  return v === 'observe' || v === 'train' ? v : 'off'
}

/** A policy entry written one way, as `scopeOf` writes a scope: `folder:C:\\Work\\` and `folder:c:/work` are one folder. */
export function normalizeScope(entry: string): string {
  return entry.startsWith('folder:') ? scopeOf({ projectSlug: null, cwd: entry.slice('folder:'.length) }) : entry
}

/** The owner's policy file, or the empty policy (nothing in scope) when it is missing or unreadable. */
export function readPolicy(home: string): LearningPolicy {
  try {
    const raw = JSON.parse(readFileSync(join(home, 'learning', 'policy.json'), 'utf-8')) as Record<string, unknown>
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0).map(normalizeScope) : [])
    return { projects: list(raw.projects), excludedProjects: list(raw.excludedProjects), content: raw.content === true }
  } catch {
    return { projects: [], excludedProjects: [], content: false }
  }
}

/** Whether a decision of this scope may be recorded now: the switch, the exclusion, then the owner's list. */
export function mayRecord(projectId: string, o: Gate): boolean {
  if (learningMode(o.env ?? process.env) === 'off') return false
  const policy = readPolicy(o.home)
  if (policy.excludedProjects.includes(projectId)) return false
  return policy.projects.includes(projectId)
}

/** The one way a scope is written: a project chat by its slug, a coding session by its folder (case and slashes folded on Windows). */
export function scopeOf(o: { projectSlug: string | null; cwd: string }, platform: NodeJS.Platform = process.platform): string {
  if (o.projectSlug) return `project:${o.projectSlug}`
  let p = o.cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  if (platform === 'win32' || /^[A-Za-z]:\//.test(p)) p = p.toLowerCase()
  return `folder:${p}`
}

/** A hash of the base prompt the engine sends: the same text, the same version. */
export function promptVersion(houseConduct: boolean): string {
  return 'p-' + createHash('sha256').update(assembleBasePrompt('', '', { houseConduct }).join('\n')).digest('hex').slice(0, 12)
}

/** Whether the file's last byte ends a line (a torn record does not). */
function endsWithNewline(path: string): boolean {
  const size = statSync(path).size
  if (size === 0) return true
  const fd = openSync(path, 'r')
  try {
    const b = Buffer.alloc(1)
    readSync(fd, b, 0, 1, size - 1)
    return b[0] === 0x0a
  } finally { closeSync(fd) }
}

export type ReadEpisode = DecisionEpisode & {
  outcome: 'passed' | 'failed' | 'unknown'
  outcomeSource: string | null
  /** How the outcome taken was established: the owner's word, a measurement, an inference; null with no outcome. */
  outcomeConfidence: EpisodeOutcome['confidence'] | null
  /** Sources that gave this episode an outcome (one per source). */
  outcomes: number
  /** Known verdicts that disagree. */
  contradicted: boolean
}

export class EpisodeStore {
  readonly dir: string
  constructor(home: string) { this.dir = join(home, 'learning', 'episodes') }

  private file(projectId: string): string {
    return join(this.dir, `${createHash('sha256').update(projectId).digest('hex').slice(0, 16)}.jsonl`)
  }

  private append(projectId: string, record: object): void {
    mkdirSync(this.dir, { recursive: true })
    const path = this.file(projectId)
    const lead = existsSync(path) && !endsWithNewline(path) ? '\n' : ''
    appendFileSync(path, lead + JSON.stringify(record) + '\n')
  }

  /** Records a decision; false, and nothing written, when the policy does not allow it. */
  record(e: Omit<DecisionEpisode, 'type' | 'schema' | 'content'>, o: Gate): boolean {
    if (!mayRecord(e.projectId, o)) return false
    const content = readPolicy(o.home).content
    this.append(e.projectId, { type: 'episode', schema: EPISODE_SCHEMA, ...e, steps: content ? e.steps : [], content })
    return true
  }

  /** Records what came of a decision, under the same policy as the decision itself. */
  outcome(projectId: string, out: Omit<EpisodeOutcome, 'type' | 'schema'>, o: Gate): boolean {
    if (!mayRecord(projectId, o)) return false
    this.append(projectId, { type: 'outcome', schema: EPISODE_SCHEMA, ...out })
    return true
  }

  /** "Never learn from this project": its records go. What was derived from them is the caller's to withdraw. */
  forget(projectId: string): boolean {
    const path = this.file(projectId)
    if (!existsSync(path)) return false
    rmSync(path)
    return true
  }

  read(): { episodes: ReadEpisode[]; unreadable: number; orphanOutcomes: number } {
    const episodes = new Map<string, DecisionEpisode>()
    const outcomes = new Map<string, Map<string, EpisodeOutcome>>()
    let unreadable = 0
    if (!existsSync(this.dir)) return { episodes: [], unreadable, orphanOutcomes: 0 }
    for (const f of readdirSync(this.dir).filter(n => n.endsWith('.jsonl')).sort()) {
      for (const line of readFileSync(join(this.dir, f), 'utf-8').split('\n')) {
        if (!line.trim()) continue
        let r: any
        try { r = JSON.parse(line) } catch { unreadable++; continue }
        if (r?.schema !== EPISODE_SCHEMA) { unreadable++; continue }
        if (r.type === 'episode' && typeof r.id === 'string') { if (!episodes.has(r.id)) episodes.set(r.id, r) }
        else if (r.type === 'outcome' && typeof r.episodeId === 'string' && typeof r.source === 'string') {
          if (!outcomes.has(r.episodeId)) outcomes.set(r.episodeId, new Map())
          outcomes.get(r.episodeId)!.set(r.source, r)
        } else unreadable++
      }
    }
    const rank = { owner: 0, measured: 1, inferred: 2 } as const
    const orphanOutcomes = [...outcomes.keys()].filter(id => !episodes.has(id)).reduce((n, id) => n + outcomes.get(id)!.size, 0)
    return {
      unreadable,
      orphanOutcomes,
      episodes: [...episodes.values()].map(e => {
        const all = [...(outcomes.get(e.id)?.values() ?? [])]
        const known = all.filter(o => o.verdict !== 'unknown').sort((a, b) => rank[a.confidence] - rank[b.confidence])
        return {
          ...e,
          outcome: known[0]?.verdict ?? 'unknown',
          outcomeSource: known[0]?.source ?? null,
          outcomeConfidence: known[0]?.confidence ?? null,
          outcomes: all.length,
          contradicted: new Set(known.map(o => o.verdict)).size > 1,
        }
      }),
    }
  }
}

/**
 * A finished task's outcome as the reward label measured it: `taskCompleted` 1 or 0, which the labeler gives only on
 * an authored contract's verified assertions (an inferred contract is `unknown` there); a degenerate label, a missing
 * one or an unknown component is `unknown`, never a failure.
 */
export function taskOutcomeOf(reward: { degenerate?: boolean; components?: { taskCompleted?: unknown } } | null): 'passed' | 'failed' | 'unknown' {
  if (!reward || reward.degenerate) return 'unknown'
  const c = reward.components?.taskCompleted
  return c === 1 ? 'passed' : c === 0 ? 'failed' : 'unknown'
}

export type TaskEndFacts = {
  taskId: string
  sessionId: string
  scope: string
  provider: string
  model: string
  adapter: string | null
  harnessVersion: string
  reward: { degenerate?: boolean; components?: { taskCompleted?: unknown } } | null
  at: string
}

/** The task boundary's episode (operation `task`, no specialist, no text) and its measured outcome; false when out of scope. */
export function recordTaskEnd(f: TaskEndFacts, o: Gate): boolean {
  const store = new EpisodeStore(o.home)
  const id = `task:${f.taskId}`
  const recorded = store.record({
    id, taskId: f.taskId, parentTaskId: null, attempt: 1, sessionId: f.sessionId, projectId: f.scope, operation: 'task',
    specialist: null, harnessVersion: f.harnessVersion, route: { provider: f.provider, model: f.model, adapter: f.adapter },
    validators: [], steps: [], at: f.at,
  }, o)
  if (!recorded) return false
  store.outcome(f.scope, { episodeId: id, source: 'task-labeler', verdict: taskOutcomeOf(f.reward), confidence: 'measured', at: f.at }, o)
  return true
}
