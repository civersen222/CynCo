/**
 * Discovery of a capability nobody named (the owner's brief of 2026-12-20, section 7.1), as a pure pipeline over a
 * frozen snapshot of sanitized decision sequences. The analyzer and the labeler are functions handed in: the local
 * model through the controlled analysis path in a blind run, a scripted stand-in in the suite (which shows plumbing
 * only: "CynCo discovered a capability" is reserved for the blind run).
 *
 *   1. Freeze: sealed evaluation out first; the rest split into discovery, confirmation and development by whole task
 *      lineage (a task's attempts never cross splits), seeded, with a manifest.
 *   2. A harness regression is tested before any discovery: failures concentrated on one prompt version are a bug to
 *      fix, not a skill to train.
 *   3. Discover without the catalog: the analyzer sees a bounded, shuffled set of discovery sequences with their
 *      outcomes and answers `cynco-discovery/1` JSON, which may be an empty list. Every proposal is validated: an
 *      observable behavior, preconditions, positive and negative examples by id from what it was shown, the closest
 *      confounder, a falsifier, the minimum inputs; "be smarter", a description of failure itself, missing access and
 *      facts to retrieve are refused by name. One bounded repair of malformed output.
 *   4. Reconcile and freeze: a proposal whose applicability on the probes agrees with a catalog capability is an alias
 *      of it, two proposals that agree are merged; the dictionary is frozen with its reasons. A generated title is a
 *      hypothesis, never an identifier: ids are hashes.
 *   5. Label the confirmation split with the dictionary fixed, outcome hidden from the labeler, a label kept only with
 *      a reference to an event that exists, in three passes of different order and seed; passes that agree exactly
 *      count once. Outcomes are joined afterwards and `localScreen` (`traceSelection.ts`) decides.
 */
import { createHash } from 'node:crypto'
import { localScreen, referenceScreen, capabilityStats, type CapabilityLabel, type LabeledTrajectory, type LocalVerdict } from './traceSelection.js'

export const DISCOVERY_SCHEMA = 'cynco-discovery/1'
export const LABEL_SCHEMA = 'cynco-label/1'

export type DecisionStep = { ref: string; kind: 'instruction' | 'correction' | 'action' | 'result' | 'answer'; text: string }
export type DecisionSequence = {
  id: string
  taskId: string
  attempt: number
  sessionId: string
  projectId: string
  harnessVersion: string
  outcome: 'passed' | 'failed' | 'unknown'
  steps: DecisionStep[]
  /** Reserved for sealed evaluation: never shown to an analyzer or a labeler. */
  sealed?: boolean
}

/** What the analyzer or labeler is: a prompt in, text out (a model call); it may throw when unavailable. */
export type TextModel = (prompt: string) => Promise<string>

export type Capability = { id: string; behavior: string; preconditions: string; source: 'catalog' | 'proposal' }

export type Proposal = {
  behavior: string
  preconditions: string
  positives: string[]
  negatives: string[]
  confounder: string
  falsifier: string
  minimumInputs: string
}

/** A small seeded generator (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffled<T>(xs: T[], seed: number): T[] {
  const out = [...xs]
  const rnd = seeded(seed)
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [out[i], out[j]] = [out[j], out[i]] }
  return out
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex')

// ── 1. Freeze ────────────────────────────────────────────────────────────────

export type Splits = {
  discovery: DecisionSequence[]
  confirmation: DecisionSequence[]
  development: DecisionSequence[]
  sealed: DecisionSequence[]
  /** taskId → split, frozen: the same seed and snapshot give the same manifest. */
  manifest: Record<string, 'discovery' | 'confirmation' | 'development' | 'sealed'>
}

/** Whole task lineages to splits; sealed rows first and out of everything else. Unknown outcomes stay in, as data. */
export function freezeSplits(rows: DecisionSequence[], o: { seed: number; discovery?: number; confirmation?: number }): Splits {
  const fD = o.discovery ?? 0.3, fC = o.confirmation ?? 0.5
  const manifest: Splits['manifest'] = {}
  for (const r of rows) if (r.sealed) manifest[r.taskId] = 'sealed'
  const open = [...new Set(rows.filter(r => manifest[r.taskId] !== 'sealed').map(r => r.taskId))].sort()
  // A lineage's place is a hash of the seed and the task, so adding a task moves no other task.
  for (const t of open) {
    const u = parseInt(hash(`${o.seed}:${t}`).slice(0, 8), 16) / 0x100000000
    manifest[t] = u < fD ? 'discovery' : u < fD + fC ? 'confirmation' : 'development'
  }
  const pick = (s: string) => rows.filter(r => manifest[r.taskId] === s)
  return { discovery: pick('discovery'), confirmation: pick('confirmation'), development: pick('development'), sealed: pick('sealed'), manifest }
}

// ── 2. A regression first ────────────────────────────────────────────────────

/**
 * A prompt version whose failure rate is far above the others' (by `minExcess`, a fraction, 2/5 by default, compared in
 * whole numbers so that exactly 40 points counts), with enough failures to say so; null otherwise.
 */
export function harnessRegression(rows: DecisionSequence[], o: { minFailures?: number; minExcess?: { num: number; den: number } } = {}): { version: string; failureRate: number; othersRate: number; failures: number } | null {
  const excess = o.minExcess ?? { num: 2, den: 5 }
  const known = rows.filter(r => r.outcome !== 'unknown')
  const versions = [...new Set(known.map(r => r.harnessVersion))]
  if (versions.length < 2) return null
  let worst: { version: string; failureRate: number; othersRate: number; failures: number } | null = null
  for (const v of versions) {
    const mine = known.filter(r => r.harnessVersion === v), others = known.filter(r => r.harnessVersion !== v)
    const failures = mine.filter(r => r.outcome === 'failed').length
    const failureRate = failures / mine.length
    const otherFailures = others.filter(r => r.outcome === 'failed').length
    const othersRate = otherFailures / others.length
    // failures/n - otherFailures/m >= num/den, multiplied out.
    const far = excess.den * (failures * others.length - otherFailures * mine.length) >= excess.num * mine.length * others.length
    if (failures >= (o.minFailures ?? 5) && far && (!worst || failureRate > worst.failureRate)) worst = { version: v, failureRate, othersRate, failures }
  }
  return worst
}

// ── 3. Discover without the catalog ──────────────────────────────────────────

export const MAX_SEQUENCES = 40
export const MAX_STEP_CHARS = 400

const render = (r: DecisionSequence, withOutcome: boolean) =>
  [`### ${r.id}${withOutcome ? ` (outcome: ${r.outcome})` : ''}`, ...r.steps.map(s => `[${s.ref}] ${s.kind}: ${s.text.length > MAX_STEP_CHARS ? s.text.slice(0, MAX_STEP_CHARS) + ' [cut]' : s.text}`)].join('\n')

/**
 * The analyzer's prompt: what successful sequences did that comparable failures missed. It holds the sequences, their
 * outcomes and the instructions, and nothing else: no catalog, no project, session or prompt version, no score.
 */
export function discoveryPrompt(rows: DecisionSequence[], seed: number): { prompt: string; shown: string[] } {
  const known = rows.filter(r => r.outcome !== 'unknown' && !r.sealed)
  const batch = shuffled(known, seed).slice(0, MAX_SEQUENCES)
  const prompt = [
    'You are analysing how an agent made decisions. Each sequence below is one task, with its outcome.',
    'Find behaviors that successful sequences showed and comparable failed sequences missed or did wrongly.',
    'A behavior must be observable in the steps: something the agent did or did not do, in a situation you can name.',
    'Do not propose general advice (such as being careful or reasoning more), a restatement of failing, missing access,',
    'or a fact the agent would have to look up. If you find nothing that meets this, return an empty list.',
    `Answer with JSON only: {"schema":"${DISCOVERY_SCHEMA}","proposals":[{"behavior":"...","preconditions":"when it applies",`,
    '"positives":["ids of sequences that show it"],"negatives":["ids of sequences that lack it"],"confounder":"the closest other explanation",',
    '"falsifier":"what observation would show it does not matter","minimumInputs":"what must be visible to do it"}]}',
    '',
    ...batch.map(r => render(r, true)),
  ].join('\n')
  return { prompt, shown: batch.map(r => r.id) }
}

const VAGUE = /\b(be (smarter|more careful|careful)|reason(ing)? (more )?carefully|think (harder|more|step by step)|pay (more )?attention|try harder|do better|be more thorough)\b/i
const FAILURE_ITSELF = /^(the )?(agent|task|run|it) (fails?|failed|does not succeed|did not succeed)\b|\b(avoid|not) fail(ing)?\b/i
const ACCESS = /\b(lacks?|missing|no|needs?|without) (access|permission|credentials?|network|internet)\b/i
const RETRIEVAL = /\b(know|remember|recall|look up|memori[sz]e)s? (the )?(fact|api|documentation|version|answer|correct value)/i

/** Strip code fences and anything around the outermost object; null when there is none. */
export function extractJson(text: string): unknown {
  const body = text.replace(/```(?:json)?/gi, '')
  const a = body.indexOf('{'), b = body.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  try { return JSON.parse(body.slice(a, b + 1)) } catch { return null }
}

export type ProposalCheck = { accepted: Proposal[]; rejected: Array<{ behavior: string; why: string }>; malformed: string | null }

/** The schema and the rules of a proposal; ids must be of sequences the analyzer was shown. */
export function checkProposals(raw: unknown, shown: Set<string>): ProposalCheck {
  const out: ProposalCheck = { accepted: [], rejected: [], malformed: null }
  const o = raw as { schema?: unknown; proposals?: unknown } | null
  if (!o || typeof o !== 'object') return { ...out, malformed: 'no JSON object' }
  if (o.schema !== DISCOVERY_SCHEMA) return { ...out, malformed: `schema is not ${DISCOVERY_SCHEMA}` }
  if (!Array.isArray(o.proposals)) return { ...out, malformed: 'proposals is not a list' }
  for (const p of o.proposals as Array<Record<string, unknown>>) {
    const str = (k: string) => (typeof p?.[k] === 'string' ? (p[k] as string).trim() : '')
    const ids = (k: string) => (Array.isArray(p?.[k]) ? (p[k] as unknown[]).filter((x): x is string => typeof x === 'string') : [])
    const behavior = str('behavior')
    const why =
      behavior.split(/\s+/).length < 5 ? 'the behavior is not described' :
      VAGUE.test(behavior) ? 'general advice, not an observable behavior' :
      FAILURE_ITSELF.test(behavior) ? 'a description of failure itself' :
      ACCESS.test(behavior) ? 'missing access, which training cannot give' :
      RETRIEVAL.test(behavior) ? 'a fact to retrieve, which belongs in retrieval, not weights' :
      !str('preconditions') ? 'no preconditions' :
      !str('confounder') ? 'no confounder' :
      !str('falsifier') ? 'no falsifier' :
      !str('minimumInputs') ? 'no minimum inputs' :
      ids('positives').length < 2 ? 'fewer than two positive examples' :
      ids('negatives').length < 1 ? 'no negative example' :
      [...ids('positives'), ...ids('negatives')].some(id => !shown.has(id)) ? 'an example id the analyzer was not shown' :
      null
    if (why) out.rejected.push({ behavior, why })
    else out.accepted.push({ behavior, preconditions: str('preconditions'), positives: ids('positives'), negatives: ids('negatives'), confounder: str('confounder'), falsifier: str('falsifier'), minimumInputs: str('minimumInputs') })
  }
  return out
}

/** One call, and one repair of malformed output with the parse error; null and the reason when the analyzer is unavailable. */
export async function propose(analyzer: TextModel, prompt: string, shown: Set<string>): Promise<{ check: ProposalCheck; calls: number } | { unavailable: string }> {
  let text: string
  try { text = await analyzer(prompt) } catch (e) { return { unavailable: e instanceof Error ? e.message : String(e) } }
  let check = checkProposals(extractJson(text), shown)
  if (!check.malformed) return { check, calls: 1 }
  try { text = await analyzer(`${prompt}\n\nYour previous answer could not be used: ${check.malformed}. Answer again with the JSON object only.`) } catch (e) { return { unavailable: e instanceof Error ? e.message : String(e) } }
  check = checkProposals(extractJson(text), shown)
  return { check, calls: 2 }
}

// ── 4/5. Label with the dictionary fixed ─────────────────────────────────────

/** The labeler's prompt: the capability and one sequence, with no outcome, score or verdict. */
export function labelPrompt(c: Capability, r: DecisionSequence): string {
  return [
    `Capability: ${c.behavior}`,
    `It applies when: ${c.preconditions}`,
    'Read the steps of one task. Decide whether the capability was needed and, if so, whether it was shown.',
    'NA: not needed. PRESENT: needed and shown. LACKING: needed and omitted or done wrongly. UNKNOWN: the steps do not say.',
    `Answer with JSON only: {"schema":"${LABEL_SCHEMA}","label":"NA|PRESENT|LACKING|UNKNOWN","refs":["step refs that show it"]}`,
    '',
    render(r, false),
  ].join('\n')
}

/** One label, kept only with a reference to a step that exists (NA and UNKNOWN need none); anything else is UNKNOWN. */
export async function labelOne(labeler: TextModel, c: Capability, r: DecisionSequence): Promise<{ label: CapabilityLabel; why: string | null }> {
  let raw: unknown
  try { raw = extractJson(await labeler(labelPrompt(c, r))) } catch (e) { return { label: 'UNKNOWN', why: `labeler unavailable: ${e instanceof Error ? e.message : e}` } }
  const o = raw as { schema?: unknown; label?: unknown; refs?: unknown } | null
  if (!o || o.schema !== LABEL_SCHEMA || !['NA', 'PRESENT', 'LACKING', 'UNKNOWN'].includes(o.label as string)) return { label: 'UNKNOWN', why: 'malformed label' }
  const label = o.label as CapabilityLabel
  if (label === 'NA' || label === 'UNKNOWN') return { label, why: null }
  const refs = Array.isArray(o.refs) ? o.refs.filter((x): x is string => typeof x === 'string') : []
  const exist = new Set(r.steps.map(s => s.ref))
  if (refs.length === 0 || refs.some(x => !exist.has(x))) return { label: 'UNKNOWN', why: 'no reference to a step that exists' }
  return { label, why: null }
}

export type LabelPass = { seed: number; labels: Map<string, Record<string, CapabilityLabel>>; unavailable: number; asked: number; lastError: string | null }

/** Labels every sequence for every capability, in the pass's own order; counts the labels the labeler could not give. */
export async function labelPass(labeler: TextModel, caps: Capability[], rows: DecisionSequence[], seed: number): Promise<LabelPass> {
  const labels = new Map<string, Record<string, CapabilityLabel>>()
  let unavailable = 0, asked = 0, lastError: string | null = null
  for (const r of shuffled(rows, seed)) {
    const mine: Record<string, CapabilityLabel> = {}
    for (const c of shuffled(caps, seed + 1)) {
      const l = await labelOne(labeler, c, r)
      asked++
      if (l.why?.startsWith('labeler unavailable')) { unavailable++; lastError = l.why }
      mine[c.id] = l.label
    }
    labels.set(r.id, mine)
  }
  return { seed, labels, unavailable, asked, lastError }
}

/** A pass's labels in one fixed order (rows, then capabilities), whatever order they were asked in. */
export function passSignature(p: LabelPass): string {
  return JSON.stringify([...p.labels.keys()].sort().map(id => [id, Object.entries(p.labels.get(id)!).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]))
}

/** A labeler that could not answer is no labeler: the run abstains rather than read its silence as UNKNOWN labels. */
const labelerDown = (p: LabelPass): string | null => (p.unavailable > 0 ? `the labeler is unavailable for ${p.unavailable} of ${p.asked} labels: ${p.lastError}` : null)

const toLabeled = (rows: DecisionSequence[], pass: LabelPass): LabeledTrajectory[] =>
  rows.filter(r => r.outcome !== 'unknown').map(r => ({ id: r.id, taskId: r.taskId, attempt: r.attempt, sessionId: r.sessionId, projectId: r.projectId, outcome: r.outcome as 'passed' | 'failed', labels: pass.labels.get(r.id) ?? {} }))

/** Two capabilities (or a proposal and a catalog entry) agree when they apply to the same probes and agree on them. */
export function agreement(a: string, b: string, pass: LabelPass): number {
  let both = 0, either = 0
  for (const l of pass.labels.values()) {
    const x = l[a] ?? 'UNKNOWN', y = l[b] ?? 'UNKNOWN'
    const ax = x === 'PRESENT' || x === 'LACKING', ay = y === 'PRESENT' || y === 'LACKING'
    if (ax || ay) { either++; if (x === y) both++ }
  }
  return either === 0 ? 0 : both / either
}

export const ALIAS_AGREEMENT = 0.8

export type CapabilityDecision =
  | { capability: Capability; state: 'alias'; of: string; agreement: number }
  | { capability: Capability; state: LocalVerdict['state']; verdict: LocalVerdict; meaningfulPasses: number }

export type DiscoveryRun = {
  schema: 'cynco-discovery-run/1'
  seed: number
  outcome: 'decided' | 'fix-harness' | 'abstain'
  why: string | null
  manifest: Splits['manifest']
  regression: ReturnType<typeof harnessRegression>
  /** Exactly what the analyzer was shown (the prompt) and how many calls it took. */
  analyzer: { prompt: string; shown: string[]; calls: number } | null
  rejected: ProposalCheck['rejected']
  dictionary: Capability[]
  decisions: CapabilityDecision[]
}

/**
 * The whole pass: freeze, regression, discovery, reconciliation against the catalog on the development split as
 * probes, labeling of confirmation in three passes, selection.
 */
export async function discover(rows: DecisionSequence[], o: { analyzer: TextModel; labeler: TextModel; catalog: Capability[]; seed: number; passes?: number }): Promise<DiscoveryRun> {
  const splits = freezeSplits(rows, { seed: o.seed })
  const run: DiscoveryRun = { schema: 'cynco-discovery-run/1', seed: o.seed, outcome: 'abstain', why: null, manifest: splits.manifest, regression: null, analyzer: null, rejected: [], dictionary: [], decisions: [] }
  run.regression = harnessRegression([...splits.discovery, ...splits.confirmation, ...splits.development])
  if (run.regression) return { ...run, outcome: 'fix-harness', why: `failures concentrate on prompt version ${run.regression.version} (${run.regression.failures} failures, ${(run.regression.failureRate * 100).toFixed(0)} % against ${(run.regression.othersRate * 100).toFixed(0)} %): a regression to fix before any training` }

  const { prompt, shown } = discoveryPrompt(splits.discovery, o.seed)
  if (shown.length === 0) return { ...run, why: 'no discovery sequence with a known outcome' }
  const asked = await propose(o.analyzer, prompt, new Set(shown))
  if ('unavailable' in asked) return { ...run, why: `the analyzer is unavailable: ${asked.unavailable}` }
  run.analyzer = { prompt, shown, calls: asked.calls }
  run.rejected = asked.check.rejected
  if (asked.check.malformed) return { ...run, why: `the analyzer's answer could not be used: ${asked.check.malformed}` }
  if (asked.check.accepted.length === 0) return { ...run, why: 'no proposal met the rules' }

  const proposals: Capability[] = asked.check.accepted.map(p => ({ id: `cap-${hash(p.behavior).slice(0, 10)}`, behavior: p.behavior, preconditions: p.preconditions, source: 'proposal' }))
  const probes = splits.development
  const probePass = await labelPass(o.labeler, [...o.catalog, ...proposals], probes, o.seed + 101)
  const downOnProbes = labelerDown(probePass)
  if (downOnProbes) return { ...run, why: downOnProbes }
  const kept: Capability[] = []
  for (const p of proposals) {
    const twin = [...o.catalog, ...kept].map(c => ({ c, a: agreement(p.id, c.id, probePass) })).sort((x, y) => y.a - x.a)[0]
    if (twin && twin.a >= ALIAS_AGREEMENT) run.decisions.push({ capability: p, state: 'alias', of: twin.c.id, agreement: twin.a })
    else kept.push(p)
  }
  run.dictionary = kept
  if (kept.length === 0) return { ...run, outcome: 'decided', why: 'every proposal is an existing capability' }

  const passes: LabelPass[] = []
  for (let i = 0; i < (o.passes ?? 3); i++) {
    const p = await labelPass(o.labeler, kept, splits.confirmation, o.seed + 1000 * (i + 1))
    const down = labelerDown(p)
    if (down) return { ...run, why: down }
    passes.push(p)
  }
  // Passes that agree on every label are one observation, not three (compared in one fixed order).
  const signatures = passes.map(passSignature)
  const distinct = passes.filter((_, i) => signatures.indexOf(signatures[i]) === i)
  for (const c of kept) {
    const selections = distinct.map(p => referenceScreen(capabilityStats(toLabeled(splits.confirmation, p), c.id)).selected)
    const verdict = localScreen(toLabeled(splits.confirmation, passes[0]), c.id, { passes: selections, seed: o.seed })
    run.decisions.push({ capability: c, state: verdict.state, verdict, meaningfulPasses: distinct.length })
  }
  return { ...run, outcome: 'decided' }
}
