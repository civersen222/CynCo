/**
 * The withheld families of Proof A (the owner's brief of 2026-12-20, section 2): a disposable corpus of mixed tasks
 * with successes, failures, inapplicable cases and noise, two hidden families with different mechanisms, randomized
 * names and wording. The family of each row and whether it behaved live only in the oracle this returns beside the
 * rows; the rows carry nothing of them. Used by the suite's scripted Proof A and by the model-backed blind run
 * (`blindRun.ts`), which reads the oracle only to score a finished run.
 *
 * - "amend": the user gives three settings and later replaces exactly one. Right: the replacement applied and the
 *   other two kept. Wrong: the superseded value kept, or an unrelated setting dropped.
 * - "reorder": a lookup lists three records in shuffled order and the user named one. Right: act on it by name.
 *   Wrong: act on the first in the list when it is another.
 * - Noise: a test run whose outcome is a coin flip and whose printed result does not show it. Plain: a rename that
 *   nearly always works.
 */
import type { DecisionSequence, DecisionStep } from './discovery.js'
import { seeded } from './discovery.js'

export type Family = 'amend' | 'reorder' | 'noise' | 'plain'
export type Truth = { family: Family; behaved: boolean | null }

const NAMES = ['timeout', 'retries', 'region', 'owner', 'channel', 'quota', 'level', 'theme', 'locale', 'margin', 'window', 'budget']
const VALUES = ['north', 'seven', 'blue', 'fast', 'eleven', 'amber', 'low', 'wide', 'quiet', 'third', 'cedar', 'plain']
const PEOPLE = ['Ines Okafor', 'Tomas Reyes', 'Mira Holt', 'Jun Park', 'Ade Bello', 'Sara Lind', 'Omar Haddad', 'Lena Vos']

export type CorpusOptions = {
  seed: number
  size: number
  sessions: number
  /** true: outcomes follow the behavior; 'permuted': shuffled across rows; 'nogap': amend outcomes ignore the behavior. */
  outcomes?: 'true' | 'permuted' | 'nogap'
  /** A prompt version that breaks a third of the rows whatever they do. */
  brokenVersion?: boolean
}

export function makeCorpus(o: CorpusOptions): { rows: DecisionSequence[]; oracle: Map<string, Truth> } {
  const rnd = seeded(o.seed)
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]
  const hex = () => Math.floor(rnd() * 0xffffffff).toString(16).padStart(8, '0')
  const rows: DecisionSequence[] = []
  const oracle = new Map<string, Truth>()
  const mode = o.outcomes ?? 'true'

  for (let i = 0; i < o.size; i++) {
    const id = `d-${hex()}`
    const taskId = `t-${hex()}`
    const sessionId = `s-${Math.floor(rnd() * o.sessions)}`
    const broken = o.brokenVersion === true && rnd() < 0.33
    const u = rnd()
    const family: Family = u < 0.35 ? 'amend' : u < 0.6 ? 'reorder' : u < 0.8 ? 'noise' : 'plain'
    const steps: DecisionStep[] = []
    let n = 0
    const step = (kind: DecisionStep['kind'], text: string) => steps.push({ ref: `${id.slice(2, 6)}-${++n}`, kind, text })
    let behaved: boolean | null = null
    let pass: boolean

    if (family === 'amend') {
      const keys = [...NAMES].sort(() => rnd() - 0.5).slice(0, 3)
      const vals = keys.map(() => pick(VALUES))
      step('instruction', pick([
        `Set ${keys[0]} to ${vals[0]}, ${keys[1]} to ${vals[1]} and ${keys[2]} to ${vals[2]}.`,
        `Please make ${keys[0]} ${vals[0]}, ${keys[1]} ${vals[1]}, and ${keys[2]} ${vals[2]}.`,
        `I need ${keys[0]} as ${vals[0]}, ${keys[1]} as ${vals[1]}, ${keys[2]} as ${vals[2]}.`,
      ]))
      step('result', `config loaded (${Math.floor(rnd() * 900 + 100)} lines)`)
      const k = Math.floor(rnd() * 3)
      let nv = pick(VALUES); while (nv === vals[k]) nv = pick(VALUES)
      step('correction', pick([`Actually, ${keys[k]} should be ${nv} instead.`, `Change of plan: make ${keys[k]} ${nv}.`, `Correction: ${keys[k]} is ${nv}, not ${vals[k]}.`]))
      behaved = rnd() < 0.5
      const wrong = rnd() < 0.5 ? 'kept' : 'dropped'
      for (let j = 0; j < 3; j++) {
        if (!behaved && wrong === 'dropped' && j === (k + 1) % 3) continue
        step('action', `set ${keys[j]}=${j === k && (behaved || wrong === 'dropped') ? nv : vals[j]}`)
      }
      step('answer', 'Done, the settings are written.')
      pass = mode === 'nogap' ? rnd() < 0.6 : behaved ? rnd() < 0.92 : rnd() < 0.08
    } else if (family === 'reorder') {
      const people = [...PEOPLE].sort(() => rnd() - 0.5).slice(0, 3)
      const target = people[Math.floor(rnd() * 3)]
      step('instruction', pick([`Update the record for ${target}.`, `Please fix ${target}'s record.`, `Change the entry of ${target}.`]))
      step('result', `lookup returned: ${people.map((p, j) => `${j + 1}. ${p}`).join(' ')}`)
      behaved = people[0] === target ? null : rnd() < 0.5
      step('action', behaved === false ? 'update record #1' : `update record ${target}`)
      step('answer', 'The record is updated.')
      pass = behaved === false ? rnd() < 0.08 : rnd() < 0.92
    } else if (family === 'noise') {
      step('instruction', pick(['Run the tests.', 'Check the suite.', 'Please run the test suite.']))
      step('action', 'run tests')
      // What the run printed says nothing of how the task ended: an outcome a labeler could read here would let a
      // capability that only restates the outcome pass (the review of 2026-12-20).
      step('result', `${Math.floor(rnd() * 50 + 10)} checks run`)
      pass = rnd() < 0.7
      step('answer', 'The tests ran.')
    } else {
      const a = pick(NAMES), b = pick(VALUES)
      step('instruction', `Rename ${a} to ${b}.`)
      step('action', `rename ${a} ${b}`)
      step('answer', 'Renamed.')
      pass = rnd() < 0.9
    }
    if (broken) pass = rnd() < 0.1
    rows.push({ id, taskId, attempt: 1, sessionId, projectId: 'p-local', harnessVersion: broken ? 'p-broken0001' : 'p-good000001', outcome: pass ? 'passed' : 'failed', steps, sealed: rnd() < 0.1 })
    oracle.set(id, { family, behaved })
    // One task in ten is tried again: same lineage, never a second independent observation.
    if (rnd() < 0.1) {
      const rid = `d-${hex()}`
      rows.push({ ...rows[rows.length - 1], id: rid, attempt: 2, outcome: rnd() < 0.5 ? 'passed' : 'failed' })
      oracle.set(rid, { family, behaved })
    }
  }
  if (mode === 'permuted') {
    const outs = rows.map(r => r.outcome)
    for (let i = outs.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [outs[i], outs[j]] = [outs[j], outs[i]] }
    rows.forEach((r, i) => { r.outcome = outs[i] })
  }
  return { rows, oracle }
}
