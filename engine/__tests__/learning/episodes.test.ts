/**
 * Decision episodes (the owner's brief of 2026-12-20, section 6): off by default, recorded only in a scope the owner
 * named, never in an excluded one; outcomes joined later, once per source, through crashes, old schemas and orphans.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EpisodeStore, mayRecord, promptVersion, recordTaskEnd, scopeOf, taskOutcomeOf, type DecisionEpisode } from '../../learning/episodes.js'

let home: string
const ON = { LOCALCODE_LEARNING: 'observe' }
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'cynco-episodes-')) })
afterEach(() => rmSync(home, { recursive: true, force: true }))

function policy(p: Record<string, unknown>): void {
  mkdirSync(join(home, 'learning'), { recursive: true })
  writeFileSync(join(home, 'learning', 'policy.json'), JSON.stringify(p))
}

function episode(over: Partial<DecisionEpisode> = {}): Omit<DecisionEpisode, 'type' | 'schema'> {
  return {
    id: over.id ?? 'e1', taskId: 'task-1', parentTaskId: null, attempt: 1, sessionId: 's1', projectId: 'project:alpha',
    operation: 'task', specialist: null, harnessVersion: 'p-1', route: { provider: 'llama-cpp', model: 'm', adapter: null },
    validators: [], steps: [{ kind: 'instruction', text: 'fix the import' }], at: '2026-12-20T00:00:00Z', ...over,
  }
}

describe('nothing is recorded unless the owner asked for it', () => {
  it('off by default: no switch, a policy naming the project, nothing written and no folder made', () => {
    policy({ projects: ['project:alpha'] })
    const store = new EpisodeStore(home)
    expect(store.record(episode(), { home, env: {} })).toBe(false)
    expect(existsSync(store.dir)).toBe(false)
  })

  it('train observes too; any other value is off', () => {
    policy({ projects: ['project:alpha'] })
    expect(mayRecord('project:alpha', { home, env: { LOCALCODE_LEARNING: 'train' } })).toBe(true)
    expect(mayRecord('project:alpha', { home, env: { LOCALCODE_LEARNING: 'on' } })).toBe(false)
  })

  it('switched on with no policy file: nothing in scope', () => {
    expect(mayRecord('project:alpha', { home, env: ON })).toBe(false)
  })

  it('a scope the owner named is recorded and read back; another scope is not', () => {
    policy({ projects: ['project:alpha'] })
    const store = new EpisodeStore(home)
    expect(store.record(episode(), { home, env: ON })).toBe(true)
    expect(store.record(episode({ id: 'e2', projectId: 'project:beta' }), { home, env: ON })).toBe(false)
    expect(store.read().episodes.map(e => e.id)).toEqual(['e1'])
  })

  it('a folder in the policy is matched however the owner wrote it, an exclusion included', () => {
    const scope = scopeOf({ projectSlug: null, cwd: 'C:\\Users\\Me\\Work' }, 'win32')
    policy({ projects: ['folder:C:\\Users\\Me\\Work\\'] })
    expect(scope).toBe('folder:c:/users/me/work')
    expect(mayRecord(scope, { home, env: ON })).toBe(true)
    policy({ projects: ['folder:c:/users/me/work'], excludedProjects: ['folder:C:\\USERS\\Me\\Work'] })
    expect(mayRecord('folder:c:/users/me/work', { home, env: ON })).toBe(false)
  })

  it('an exclusion wins over an inclusion, and a star is not a wildcard', () => {
    policy({ projects: ['project:alpha', '*'], excludedProjects: ['project:alpha'] })
    expect(mayRecord('project:alpha', { home, env: ON })).toBe(false)
    expect(mayRecord('project:other', { home, env: ON })).toBe(false)
  })

  it('a decision made with no specialist is recorded like any other (section 7: discovery is not the catalog)', () => {
    policy({ projects: ['project:alpha'] })
    const store = new EpisodeStore(home)
    store.record(episode({ specialist: null }), { home, env: ON })
    expect(store.read().episodes[0].specialist).toBeNull()
  })

  it('content stays out unless the policy allows content: the metrics are kept, the steps are not', () => {
    policy({ projects: ['project:alpha'] })
    const store = new EpisodeStore(home)
    store.record(episode(), { home, env: ON })
    expect(store.read().episodes[0]).toMatchObject({ steps: [], content: false })
    policy({ projects: ['project:alpha'], content: true })
    store.record(episode({ id: 'e2' }), { home, env: ON })
    expect(store.read().episodes.find(e => e.id === 'e2')).toMatchObject({ steps: [{ kind: 'instruction', text: 'fix the import' }], content: true })
  })

  it('an outcome is not written for a scope that is no longer in the policy', () => {
    policy({ projects: ['project:alpha'] })
    const store = new EpisodeStore(home)
    store.record(episode(), { home, env: ON })
    policy({ projects: [], excludedProjects: ['project:alpha'] })
    expect(store.outcome('project:alpha', { episodeId: 'e1', source: 'tests', verdict: 'passed', confidence: 'measured', at: 'x' }, { home, env: ON })).toBe(false)
    expect(store.read().episodes[0].outcome).toBe('unknown')
  })
})

describe('outcomes are joined later, once per source', () => {
  beforeEach(() => policy({ projects: ['project:alpha'] }))
  const out = (source: string, verdict: 'passed' | 'failed' | 'unknown', confidence: 'measured' | 'owner' | 'inferred' = 'measured') =>
    ({ episodeId: 'e1', source, verdict, confidence, at: '2026-12-20T01:00:00Z' })

  it('the same outcome twice is one; a later one from the same source replaces it', () => {
    const store = new EpisodeStore(home)
    store.record(episode(), { home, env: ON })
    store.outcome('project:alpha', out('tests', 'failed'), { home, env: ON })
    store.outcome('project:alpha', out('tests', 'failed'), { home, env: ON })
    expect(store.read().episodes[0]).toMatchObject({ outcome: 'failed', outcomes: 1 })
    store.outcome('project:alpha', out('tests', 'passed'), { home, env: ON })
    expect(store.read().episodes[0]).toMatchObject({ outcome: 'passed', outcomes: 1 })
  })

  it('the owner\'s word outranks a measurement, which outranks an inference; disagreement is said', () => {
    const store = new EpisodeStore(home)
    store.record(episode(), { home, env: ON })
    store.outcome('project:alpha', out('self-check', 'passed', 'inferred'), { home, env: ON })
    expect(store.read().episodes[0]).toMatchObject({ outcome: 'passed', outcomeSource: 'self-check', contradicted: false })
    store.outcome('project:alpha', out('tests', 'passed'), { home, env: ON })
    store.outcome('project:alpha', out('owner', 'failed', 'owner'), { home, env: ON })
    expect(store.read().episodes[0]).toMatchObject({ outcome: 'failed', outcomeSource: 'owner', contradicted: true })
  })

  it('an unknown verdict is no verdict', () => {
    const store = new EpisodeStore(home)
    store.record(episode(), { home, env: ON })
    store.outcome('project:alpha', out('later-task', 'unknown', 'inferred'), { home, env: ON })
    expect(store.read().episodes[0]).toMatchObject({ outcome: 'unknown', outcomeSource: null })
  })

  it('a torn last line, an old schema and an outcome with no episode are counted and never taken for records', () => {
    const store = new EpisodeStore(home)
    store.record(episode(), { home, env: ON })
    store.outcome('project:alpha', out('tests', 'passed'), { home, env: ON })
    store.outcome('project:alpha', { ...out('tests', 'failed'), episodeId: 'nobody' }, { home, env: ON })
    const file = join(store.dir, readdirSync(store.dir)[0])
    appendFileSync(file, JSON.stringify({ type: 'episode', schema: 99, id: 'future' }) + '\n')
    appendFileSync(file, '{"type":"outcome","schema":1,"episodeId":"e1","sour')
    const r = store.read()
    expect(r.episodes.map(e => [e.id, e.outcome])).toEqual([['e1', 'passed']])
    expect(r.unreadable).toBe(2)
    expect(r.orphanOutcomes).toBe(1)
  })

  it('a record written after a torn line is still read (the writer starts a new line)', () => {
    const store = new EpisodeStore(home)
    store.record(episode(), { home, env: ON })
    appendFileSync(join(store.dir, readdirSync(store.dir)[0]), '{"type":"epis')
    store.record(episode({ id: 'e2' }), { home, env: ON })
    expect(store.read().episodes.map(e => e.id)).toEqual(['e1', 'e2'])
  })

  it('forgetting a scope removes its records', () => {
    const store = new EpisodeStore(home)
    store.record(episode(), { home, env: ON })
    expect(store.forget('project:alpha')).toBe(true)
    expect(store.read().episodes).toEqual([])
  })
})

describe('the task boundary', () => {
  it('a scope is the project or the folder, written one way', () => {
    expect(scopeOf({ projectSlug: 'skee-ball', cwd: 'C:\\anything' })).toBe('project:skee-ball')
    expect(scopeOf({ projectSlug: null, cwd: 'C:\\Users\\Me\\Work\\' })).toBe(scopeOf({ projectSlug: null, cwd: 'c:/users/me/work' }))
  })

  it('the task\'s outcome comes from what was measured, and unknown stays unknown', () => {
    expect(taskOutcomeOf(null)).toBe('unknown')
    expect(taskOutcomeOf({ degenerate: true, components: { taskCompleted: 1 } })).toBe('unknown')
    expect(taskOutcomeOf({ components: { taskCompleted: 1 } })).toBe('passed')
    expect(taskOutcomeOf({ components: { taskCompleted: 0 } })).toBe('failed')
    expect(taskOutcomeOf({ components: { taskCompleted: 'unknown' } })).toBe('unknown')
  })

  it('recordTaskEnd writes the episode and its measured outcome in scope, and nothing out of it', () => {
    policy({ projects: ['project:alpha'] })
    const facts = { taskId: 'task-9', sessionId: 's9', scope: 'project:alpha', model: 'm', adapter: null, provider: 'llama-cpp', harnessVersion: 'p-1', reward: { components: { taskCompleted: 0 } }, at: '2026-12-20T02:00:00Z' }
    expect(recordTaskEnd(facts, { home, env: ON })).toBe(true)
    expect(recordTaskEnd({ ...facts, taskId: 'task-10', scope: 'project:beta' }, { home, env: ON })).toBe(false)
    expect(recordTaskEnd({ ...facts, taskId: 'task-11' }, { home, env: {} })).toBe(false)
    const [e] = new EpisodeStore(home).read().episodes
    expect(e).toMatchObject({ taskId: 'task-9', operation: 'task', specialist: null, outcome: 'failed', outcomeSource: 'task-labeler', steps: [] })
  })

  it('the prompt version changes with the prompt and not otherwise', () => {
    expect(promptVersion(false)).toBe(promptVersion(false))
    expect(promptVersion(true)).not.toBe(promptVersion(false))
  })
})
