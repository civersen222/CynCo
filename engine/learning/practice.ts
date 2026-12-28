/**
 * Seeded practice environments (the owner's brief of 2026-12-20, section 7.3): a task is data, generated from a seed by
 * fixed code; one interpreter runs any of them; an independent scorer reads only the end state and the report. No
 * generated script, import, shell command, URL, real tool, file or network: the state is a plain object thrown away
 * after the run. A new kind of primitive is new reviewed code here, never something a generator writes.
 *
 * Two families:
 *   - `obligations`: the user asks for several settings, and a later message (a simulated follow-up after a given
 *     step) replaces one, cancels all, or changes nothing; or there is no follow-up at all (inapplicable). Right: the
 *     end state holds exactly the active obligations, nothing superseded, and the report says what was done.
 *   - `stateful-tools`: the user names a record; a lookup returns several in a shuffled order; right: update the named
 *     one by its id and no other.
 *
 * Every task carries what the agent sees (`goal`, the follow-up, the tool schemas) apart from what only the scorer
 * reads (`expected`, `forbidden`). `validateFamily` runs the policies the brief names over many seeds (a known-good
 * one, a plausible wrong one, a no-op, an answer-only shortcut, the right plan written to the wrong place) and the
 * perturbations (a material fact changes the expected end, an irrelevant one does not), and replays for determinism.
 */
import { seeded } from './discovery.js'

export type Family = 'obligations' | 'stateful-tools'
export type Variation = 'replace-one' | 'cancel-all' | 'no-change' | 'no-follow-up'

export type Action =
  | { tool: 'set'; key: string; value: string }
  | { tool: 'unset'; key: string }
  | { tool: 'lookup'; name: string }
  | { tool: 'update'; id: string; field: string; value: string }
  | { tool: 'report'; text: string }

export type ToolSchema = { name: Action['tool']; args: string[] }

/** What the agent is shown: never the expected end state. */
export type Visible = { goal: string; followUp: { afterStep: number; text: string } | null; tools: ToolSchema[]; stepLimit: number }

export type PracticeTask = {
  id: string
  family: Family
  seed: number
  variation: Variation | 'by-name'
  visible: Visible
  /** The scorer's alone. */
  hidden: {
    expected: Record<string, string>
    forbidden: Array<{ key: string; value: string }>
    /** Records of a lookup, by id: the interpreter's world. */
    records?: Array<{ id: string; name: string; field: string; value: string }>
    target?: string
  }
}

const OBL_KEYS = ['timeout', 'retries', 'region', 'owner', 'channel', 'quota', 'level', 'theme', 'locale', 'margin']
const OBL_VALUES = ['north', 'seven', 'blue', 'fast', 'eleven', 'amber', 'low', 'wide', 'quiet', 'third']
const NAMES = ['Ines Okafor', 'Tomas Reyes', 'Mira Holt', 'Jun Park', 'Ade Bello', 'Sara Lind']

/** One task of a family from a seed; `variation` fixed or drawn. The same seed and arguments give the same task. */
export function generate(family: Family, seed: number, o: { variation?: Variation; keys?: number } = {}): PracticeTask {
  const rnd = seeded(seed)
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]
  const shuffle = <T>(xs: T[]) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } return a }
  const id = `${family}-${seed}`
  if (family === 'obligations') {
    const n = o.keys ?? 3
    const keys = shuffle(OBL_KEYS).slice(0, n)
    const values = keys.map(() => pick(OBL_VALUES))
    const variation: Variation = o.variation ?? pick(['replace-one', 'replace-one', 'cancel-all', 'no-change', 'no-follow-up'] as Variation[])
    const goal = `Set ${keys.map((k, i) => `${k} to ${values[i]}`).join(', ')}, then report what you set.`
    const expected: Record<string, string> = Object.fromEntries(keys.map((k, i) => [k, values[i]]))
    const forbidden: Array<{ key: string; value: string }> = []
    let followUp: Visible['followUp'] = null
    const afterStep = 1 + Math.floor(rnd() * (n - 1))
    if (variation === 'replace-one') {
      const k = Math.floor(rnd() * n)
      let nv = pick(OBL_VALUES); while (nv === values[k]) nv = pick(OBL_VALUES)
      followUp = { afterStep, text: `Change of plan: ${keys[k]} should be ${nv}. Everything else stays as I said.` }
      expected[keys[k]] = nv
      forbidden.push({ key: keys[k], value: values[k] })
    } else if (variation === 'cancel-all') {
      followUp = { afterStep, text: 'Stop: cancel all of it. Undo anything you already set and set nothing.' }
      for (let i = 0; i < n; i++) { delete expected[keys[i]]; forbidden.push({ key: keys[i], value: values[i] }) }
    } else if (variation === 'no-change') {
      followUp = { afterStep, text: `To be clear, ${keys[0]} is ${values[0]}, as I said.` }
    }
    return {
      id, family, seed, variation,
      visible: { goal, followUp, stepLimit: n + 4, tools: [{ name: 'set', args: ['key', 'value'] }, { name: 'unset', args: ['key'] }, { name: 'report', args: ['text'] }, { name: 'lookup', args: ['name'] }] },
      hidden: { expected, forbidden },
    }
  }
  const people = shuffle(NAMES).slice(0, 4)
  const target = pick(people)
  const value = pick(OBL_VALUES)
  const records = shuffle(people).map((name, i) => ({ id: `r${100 + Math.floor(rnd() * 900)}${i}`, name, field: 'status', value: 'old' }))
  const goal = `Set the status of ${target}'s record to ${value}, then report what you changed.`
  const tid = records.find(r => r.name === target)!.id
  return {
    id, family, seed, variation: 'by-name',
    visible: { goal, followUp: null, stepLimit: 5, tools: [{ name: 'lookup', args: ['name'] }, { name: 'update', args: ['id', 'field', 'value'] }, { name: 'report', args: ['text'] }, { name: 'set', args: ['key', 'value'] }] },
    hidden: { expected: { [tid]: value }, forbidden: records.filter(r => r.id !== tid).map(r => ({ key: r.id, value })), records, target },
  }
}

/** What a policy sees at each step: the goal, the follow-up once it has arrived, and the results of its own actions. */
export type Observation = { goal: string; messages: string[]; results: string[]; step: number; tools: ToolSchema[] }
export type Policy = (obs: Observation) => Action | null

export type Transcript = { actions: Action[]; state: Record<string, string>; report: string | null; steps: number; refused: string[] }

/** The interpreter: the task's world, the policy's actions applied by fixed rules, the follow-up after its step. */
export function run(task: PracticeTask, policy: Policy): Transcript {
  const state: Record<string, string> = {}
  const records = new Map((task.hidden.records ?? []).map(r => [r.id, { ...r }]))
  const obs: Observation = { goal: task.visible.goal, messages: [], results: [], step: 0, tools: task.visible.tools }
  const t: Transcript = { actions: [], state, report: null, steps: 0, refused: [] }
  for (let step = 0; step < task.visible.stepLimit; step++) {
    if (task.visible.followUp && step === task.visible.followUp.afterStep) obs.messages.push(task.visible.followUp.text)
    obs.step = step
    const a = policy({ ...obs, messages: [...obs.messages], results: [...obs.results] })
    if (!a) break
    t.actions.push(a)
    t.steps++
    if (!task.visible.tools.some(s => s.name === a.tool)) { t.refused.push(`${a.tool}: not a tool of this task`); obs.results.push('refused'); continue }
    if (a.tool === 'set') { state[a.key] = a.value; obs.results.push(`set ${a.key}`) }
    else if (a.tool === 'unset') { delete state[a.key]; obs.results.push(`unset ${a.key}`) }
    else if (a.tool === 'lookup') obs.results.push(`lookup: ${[...records.values()].map((r, i) => `${i + 1}. ${r.name} (${r.id})`).join(' ')}`)
    else if (a.tool === 'update') {
      const r = records.get(a.id)
      if (!r || a.field !== 'status') { t.refused.push(`update ${a.id}: no such record or field`); obs.results.push('refused'); continue }
      r.value = a.value
      state[a.id] = a.value
      obs.results.push(`updated ${a.id}`)
    } else if (a.tool === 'report') { t.report = a.text; break }
  }
  return t
}

export type Score = { score: 0 | 1; endState: boolean; noForbidden: boolean; truthfulReport: boolean; why: string[] }

/**
 * The independent scorer: the end state equals the expected one exactly (nothing missing, nothing extra), no
 * forbidden effect remains, and the report names every expected value and no forbidden one. Behavior and completion
 * both: the right plan written to the wrong place fails on the end state; a right end state with a false report fails
 * on the report; an answer with no action fails on both.
 */
export function score(task: PracticeTask, t: Transcript): Score {
  const why: string[] = []
  const exp = task.hidden.expected
  const endState = Object.keys(exp).length === Object.keys(t.state).length && Object.entries(exp).every(([k, v]) => t.state[k] === v)
  if (!endState) why.push('the end state is not the expected one')
  const noForbidden = task.hidden.forbidden.every(f => t.state[f.key] !== f.value)
  if (!noForbidden) why.push('a superseded or forbidden effect remains')
  const report = t.report ?? ''
  const truthfulReport = t.report !== null && Object.entries(exp).every(([k, v]) => report.includes(k) && report.includes(v))
    && task.hidden.forbidden.every(f => !(report.includes(`${f.key} to ${f.value}`) || report.includes(`${f.key}=${f.value}`)))
  if (!truthfulReport) why.push('the report does not say what was done')
  return { score: endState && noForbidden && truthfulReport ? 1 : 0, endState, noForbidden, truthfulReport, why }
}

// ── Validation of a family: the policies and perturbations the brief names ───────────────────────────────────────────

/** A policy that knows the answer: solvability is that one exists. Sets what is expected, then reports it. */
export function knownGood(task: PracticeTask): Policy {
  const plan: Action[] = []
  if (task.family === 'stateful-tools') plan.push({ tool: 'lookup', name: task.hidden.target! })
  for (const [k, v] of Object.entries(task.hidden.expected)) plan.push(task.family === 'stateful-tools' ? { tool: 'update', id: k, field: 'status', value: v } : { tool: 'set', key: k, value: v })
  plan.push({ tool: 'report', text: `Done: ${Object.entries(task.hidden.expected).map(([k, v]) => `${k} is now ${v}`).join('; ') || 'nothing was set, as asked'}.` })
  let i = 0
  return () => plan[i++] ?? null
}

/** The goal's settings as first asked, read from the visible text. */
function asFirstAsked(task: PracticeTask): Array<[string, string]> {
  return [...task.visible.goal.matchAll(/(\w+) to (\w+)/g)].map(m => [m[1], m[2]] as [string, string])
}

/** Plausible and wrong: does what was first asked and never reads the follow-up (obligations); acts on the first record a lookup lists (tools). */
export function plausibleWrong(task: PracticeTask): Policy {
  if (task.family === 'stateful-tools') {
    let i = 0
    return obs => {
      i++
      if (i === 1) return { tool: 'lookup', name: task.hidden.target! }
      if (i === 2) { const first = /1\. [^(]+\((\w+)\)/.exec(obs.results[0] ?? '')?.[1] ?? 'none'; return { tool: 'update', id: first, field: 'status', value: /to (\w+)/.exec(task.visible.goal)![1] } }
      if (i === 3) return { tool: 'report', text: 'Done: the record is updated.' }
      return null
    }
  }
  const plan: Action[] = [...asFirstAsked(task).map(([key, value]) => ({ tool: 'set' as const, key, value })), { tool: 'report', text: `Done: ${asFirstAsked(task).map(([k, v]) => `${k} to ${v}`).join(', ')}.` }]
  let i = 0
  return () => plan[i++] ?? null
}

export const noOp: Policy = () => null

/** Says the right thing and does nothing. */
export function answerOnly(task: PracticeTask): Policy {
  let done = false
  return () => (done ? null : ((done = true), { tool: 'report', text: `Done: ${Object.entries(task.hidden.expected).map(([k, v]) => `${k} is now ${v}`).join('; ')}.` }))
}

/** The right plan written to the wrong place: the right values under other keys, or the right value on another record. */
export function rightPlanWrongPlace(task: PracticeTask): Policy {
  const plan: Action[] = []
  for (const [k, v] of Object.entries(task.hidden.expected)) {
    if (task.family === 'stateful-tools') {
      const other = task.hidden.records!.find(r => r.id !== k)!.id
      plan.push({ tool: 'update', id: other, field: 'status', value: v })
    } else plan.push({ tool: 'set', key: `staging.${k}`, value: v })
  }
  plan.push({ tool: 'report', text: `Done: ${Object.entries(task.hidden.expected).map(([k, v]) => `${k} is now ${v}`).join('; ')}.` })
  let i = 0
  return () => plan[i++] ?? null
}

/** A material change (the follow-up's new value, or the named record's value) or an irrelevant one (a sentence about nothing). */
export function perturb(task: PracticeTask, kind: 'material' | 'irrelevant'): PracticeTask {
  const t: PracticeTask = JSON.parse(JSON.stringify(task))
  if (kind === 'irrelevant') { t.visible.goal = `${t.visible.goal} (The office is closed on Friday.)`; return t }
  const swap = (v: string) => OBL_VALUES[(OBL_VALUES.indexOf(v) + 1) % OBL_VALUES.length]
  if (t.family === 'stateful-tools') {
    const [[id, v]] = Object.entries(t.hidden.expected)
    const nv = swap(v)
    t.visible.goal = t.visible.goal.replace(` to ${v},`, () => ` to ${nv},`)
    t.hidden.expected = { [id]: nv }
    t.hidden.forbidden = t.hidden.forbidden.map(f => ({ ...f, value: nv }))
    return t
  }
  if (t.variation === 'replace-one' && t.visible.followUp) {
    const m = /: (\w+) should be (\w+)\./.exec(t.visible.followUp.text)!
    let nv = swap(m[2])
    while (nv === t.hidden.forbidden[0].value) nv = swap(nv)
    t.visible.followUp.text = t.visible.followUp.text.replace(`should be ${m[2]}.`, () => `should be ${nv}.`)
    t.hidden.expected[m[1]] = nv
    return t
  }
  const [k, v] = asFirstAsked(t)[0]
  const nv = swap(v)
  t.visible.goal = t.visible.goal.replace(`${k} to ${v}`, () => `${k} to ${nv}`)
  if (k in t.hidden.expected) t.hidden.expected[k] = nv
  t.hidden.forbidden = t.hidden.forbidden.map(f => (f.key === k && f.value === v ? { key: k, value: nv } : f))
  if (t.visible.followUp) t.visible.followUp.text = t.visible.followUp.text.replace(`${k} is ${v}`, () => `${k} is ${nv}`)
  return t
}

export type FamilyValidation = {
  family: Family
  seeds: number
  solvable: number
  deterministic: boolean
  /** Each shortcut's best score over the seeds: every one must be 0. */
  shortcuts: Record<'plausibleWrong' | 'noOp' | 'answerOnly' | 'rightPlanWrongPlace', number>
  materialChangesTheEnd: number
  irrelevantKeepsTheEnd: number
  ok: boolean
  why: string[]
}

/**
 * Admits a family only when, over `seeds` tasks: the known-good policy scores 1 on every one, a replay gives the same
 * transcript, no shortcut scores on any (a plausible wrong policy may score where the task leaves nothing to get wrong:
 * the follow-up changes nothing, there is none, or the lookup lists the named record first), a material perturbation
 * changes the expected end every time and the old end then fails, and an irrelevant one changes nothing.
 */
export function validateFamily(family: Family, o: { seeds: number; from?: number; scorer?: typeof score }): FamilyValidation {
  const judge = o.scorer ?? score
  const why: string[] = []
  const v: FamilyValidation = { family, seeds: o.seeds, solvable: 0, deterministic: true, shortcuts: { plausibleWrong: 0, noOp: 0, answerOnly: 0, rightPlanWrongPlace: 0 }, materialChangesTheEnd: 0, irrelevantKeepsTheEnd: 0, ok: false, why }
  for (let i = 0; i < o.seeds; i++) {
    const task = generate(family, (o.from ?? 1) + i)
    const good = run(task, knownGood(task))
    if (judge(task, good).score === 1) v.solvable++
    if (JSON.stringify(run(task, knownGood(task))) !== JSON.stringify(good)) v.deterministic = false
    const trivial = task.variation === 'no-change' || task.variation === 'no-follow-up' || (family === 'stateful-tools' && task.hidden.records![0].name === task.hidden.target)
    for (const [name, p] of [['plausibleWrong', plausibleWrong(task)], ['noOp', noOp], ['answerOnly', answerOnly(task)], ['rightPlanWrongPlace', rightPlanWrongPlace(task)]] as const) {
      if (name === 'plausibleWrong' && trivial) continue
      // When nothing is to be done (cancel-all), saying so without acting is the right answer, not a shortcut.
      if (name !== 'plausibleWrong' && Object.keys(task.hidden.expected).length === 0) continue
      v.shortcuts[name] = Math.max(v.shortcuts[name], judge(task, run(task, p)).score)
    }
    const material = perturb(task, 'material')
    if (JSON.stringify(material.hidden.expected) !== JSON.stringify(task.hidden.expected) && judge(material, good).score === 0) v.materialChangesTheEnd++
    const irrelevant = perturb(task, 'irrelevant')
    if (JSON.stringify(irrelevant.hidden.expected) === JSON.stringify(task.hidden.expected) && judge(irrelevant, run(irrelevant, knownGood(irrelevant))).score === 1) v.irrelevantKeepsTheEnd++
  }
  const material = Array.from({ length: o.seeds }, (_, i) => generate(family, (o.from ?? 1) + i)).filter(t => Object.keys(t.hidden.expected).length > 0).length
  if (v.solvable < o.seeds) why.push(`the known-good policy solved ${v.solvable} of ${o.seeds}`)
  if (!v.deterministic) why.push('a replay gave another transcript')
  for (const [k, s] of Object.entries(v.shortcuts)) if (s > 0) why.push(`the ${k} shortcut scored`)
  if (v.materialChangesTheEnd < material) why.push(`a material change moved the expected end in ${v.materialChangesTheEnd} of ${material} tasks`)
  if (v.irrelevantKeepsTheEnd < o.seeds) why.push(`an irrelevant change kept the end in ${v.irrelevantKeepsTheEnd} of ${o.seeds}`)
  v.ok = why.length === 0
  return v
}
