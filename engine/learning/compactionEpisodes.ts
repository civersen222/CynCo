/**
 * The compaction decision as a learning episode (the owner's brief of 2026-12-20, section 2, Proof B): what the summary
 * was asked from (the exact prompt the summarizer saw), the summary it gave, and, later, what came of it. A known
 * operation, used to test credit assignment separately from open discovery.
 *
 * Recorded by the loop after a compaction it applied, only under the same switch and policy as every episode
 * (`episodes.ts`); the input and the summary are its steps, kept only when the policy allows content. What is always
 * kept is `inputKey`, a hash of the exact input, so two compactions of the same visible input are known to be one
 * decision made twice even when their text is not kept.
 *
 * `compactionExamples` turns read episodes into training material and says why every other episode was left out:
 *   - a supervised example: a summary whose outcome is known as passed from a measurement or the owner, never only
 *     inferred, never contradicted;
 *   - a preference pair: two summaries of the same input (same `inputKey`, same prompt version and model), one passed
 *     and one failed, by a measurement or the owner, with different text;
 *   - excluded: no content kept, a redacted input, an unknown outcome, an outcome only inferred, contradictory signals.
 * A correction that brought new facts is a new input: its input hashes differently and never pairs with the old one.
 */
import { createHash } from 'node:crypto'
import { EpisodeStore, type EpisodeRoute, type ReadEpisode } from './episodes.js'

export const COMPACTION = 'compaction'
const REDACTION_MARK = '[redacted:'

export type CompactionFacts = {
  sessionId: string
  taskId: string
  scope: string
  /** Which compaction of the session (0, 1, ...): with the session, the episode's id. */
  seq: number
  /** The exact prompt the summarizer was sent: what was visible when the summary was requested. */
  input: string
  summary: string
  harnessVersion: string
  route: EpisodeRoute
  at: string
}

export const inputKeyOf = (input: string): string => 'in-' + createHash('sha256').update(input).digest('hex').slice(0, 24)

/** Records one applied compaction; its id, or null when the policy does not allow it. */
export function recordCompaction(f: CompactionFacts, o: { home: string; env?: Record<string, string | undefined> }): string | null {
  const id = `${COMPACTION}:${f.sessionId}:${f.seq}`
  const ok = new EpisodeStore(o.home).record({
    id, taskId: f.taskId, parentTaskId: null, attempt: 1, sessionId: f.sessionId, projectId: f.scope, operation: COMPACTION,
    specialist: null, harnessVersion: f.harnessVersion, route: f.route, validators: [], inputKey: inputKeyOf(f.input),
    steps: [{ kind: 'instruction', text: f.input }, { kind: 'answer', text: f.summary }], at: f.at,
  }, o)
  return ok ? id : null
}

export type SupervisedExample = { episode: string; input: string; target: string }
export type PreferencePair = { inputKey: string; input: string; chosen: string; rejected: string; chosenEpisode: string; rejectedEpisode: string }

const firm = (e: ReadEpisode) => e.outcomeSource !== null && e.outcomeConfidence !== 'inferred'

export function compactionExamples(episodes: ReadEpisode[]): { sft: SupervisedExample[]; pairs: PreferencePair[]; excluded: Array<{ episode: string; why: string }> } {
  const sft: SupervisedExample[] = []
  const excluded: Array<{ episode: string; why: string }> = []
  const usable: Array<{ e: ReadEpisode; input: string; summary: string }> = []
  for (const e of episodes.filter(x => x.operation === COMPACTION)) {
    const input = e.steps.find(s => s.kind === 'instruction')?.text
    const summary = e.steps.find(s => s.kind === 'answer')?.text
    const why =
      !e.content || input === undefined || summary === undefined ? 'no content kept (the policy did not allow it)' :
      input.includes(REDACTION_MARK) ? 'the input was redacted' :
      e.contradicted ? 'contradictory signals' :
      e.outcome === 'unknown' ? 'unknown outcome' :
      !firm(e) ? 'an inferred outcome only' :
      null
    if (why) { excluded.push({ episode: e.id, why }); continue }
    usable.push({ e, input: input!, summary: summary! })
    if (e.outcome === 'passed') sft.push({ episode: e.id, input: input!, target: summary! })
  }
  const groups = new Map<string, typeof usable>()
  for (const u of usable) {
    const k = `${u.e.inputKey}|${u.e.harnessVersion}|${u.e.route.model}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(u)
  }
  const pairs: PreferencePair[] = []
  for (const g of groups.values()) {
    const good = g.filter(u => u.e.outcome === 'passed'), bad = g.filter(u => u.e.outcome === 'failed')
    for (const c of good) for (const r of bad) {
      if (c.summary === r.summary) continue
      pairs.push({ inputKey: c.e.inputKey!, input: c.input, chosen: c.summary, rejected: r.summary, chosenEpisode: c.e.id, rejectedEpisode: r.e.id })
    }
  }
  return { sft, pairs, excluded }
}
