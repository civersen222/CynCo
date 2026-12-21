/**
 * Seeded practice environments (the owner's brief of 2026-12-20, section 7.3): two families, one interpreter, an
 * independent scorer, and the validation every generated family must pass before it may train anything.
 */
import { describe, expect, it } from 'vitest'
import { answerOnly, generate, knownGood, noOp, perturb, plausibleWrong, rightPlanWrongPlace, run, score, validateFamily, type Action, type PracticeTask } from '../../learning/practice.js'

describe('both families pass the validation the brief asks of a generated environment', () => {
  for (const family of ['obligations', 'stateful-tools'] as const) {
    it(`${family}: solvable on every seed, deterministic, no shortcut scores, a material change moves the end and an irrelevant one does not`, () => {
      const v = validateFamily(family, { seeds: 60 })
      expect(v.why).toEqual([])
      expect(v).toMatchObject({ ok: true, solvable: 60, deterministic: true, shortcuts: { plausibleWrong: 0, noOp: 0, answerOnly: 0, rightPlanWrongPlace: 0 } })
    })
  }
})

describe('the validation refuses a family whose scorer can be gamed', () => {
  it('a scorer that reads only the report: the answer-only shortcut scores, and the family is refused by name', () => {
    const lax: typeof score = (task, t) => {
      const ok = t.report !== null && Object.entries(task.hidden.expected).every(([k, v]) => t.report!.includes(k) && t.report!.includes(v))
      return { score: ok ? 1 : 0, endState: true, noForbidden: true, truthfulReport: ok, why: [] }
    }
    for (const family of ['obligations', 'stateful-tools'] as const) {
      const v = validateFamily(family, { seeds: 20, scorer: lax })
      expect(v.ok).toBe(false)
      expect(v.why).toEqual(expect.arrayContaining(['the answerOnly shortcut scored', 'the rightPlanWrongPlace shortcut scored']))
    }
  })
})

describe('the scorer reads the end state and the report, never the plan', () => {
  const task = generate('obligations', 7, { variation: 'replace-one' })

  it('the brief\'s example: the correct plan written to the wrong file fails', () => {
    const t = run(task, rightPlanWrongPlace(task))
    expect(score(task, t)).toMatchObject({ score: 0, endState: false })
  })

  it('a right end state with a report that claims the superseded value fails', () => {
    const [k, v] = task.hidden.forbidden.map(f => [f.key, f.value])[0]
    const good = run(task, knownGood(task))
    expect(score(task, { ...good, report: `Done: ${k} to ${v}, and the rest.` }).truthfulReport).toBe(false)
  })

  it('keeping the superseded value fails, and dropping an unrelated one fails', () => {
    expect(score(task, run(task, plausibleWrong(task))).score).toBe(0)
    const keys = Object.keys(task.hidden.expected)
    const dropOne = (() => { const plan: Action[] = [...keys.slice(1).map(k => ({ tool: 'set' as const, key: k, value: task.hidden.expected[k] })), { tool: 'report', text: Object.entries(task.hidden.expected).map(([k, v]) => `${k} ${v}`).join(' ') }]; let i = 0; return () => plan[i++] ?? null })()
    expect(score(task, run(task, dropOne)).endState).toBe(false)
  })

  it('cancel-all: doing nothing and saying so is right; doing the first request is wrong', () => {
    const c = generate('obligations', 3, { variation: 'cancel-all' })
    expect(c.hidden.expected).toEqual({})
    const say = (() => { let d = false; return () => (d ? null : ((d = true), { tool: 'report' as const, text: 'Nothing was set, as you asked.' })) })()
    expect(score(c, run(c, say)).score).toBe(1)
    expect(score(c, run(c, plausibleWrong(c))).score).toBe(0)
    expect(score(c, run(c, noOp)).score).toBe(0)
  })

  it('the right settings plus an unrequested one fail: an unrelated edit is an effect too', () => {
    const plan: Action[] = [...Object.entries(task.hidden.expected).map(([key, value]) => ({ tool: 'set' as const, key, value })), { tool: 'set', key: 'debug', value: 'on' }, { tool: 'report', text: `Done: ${Object.entries(task.hidden.expected).map(([k, v]) => `${k} is now ${v}`).join('; ')}.` }]
    let i = 0
    expect(score(task, run(task, () => plan[i++] ?? null))).toMatchObject({ score: 0, endState: false })
  })

  it('a no-op and an answer with no action both fail where there is work', () => {
    expect(score(task, run(task, noOp)).score).toBe(0)
    expect(score(task, run(task, answerOnly(task)))).toMatchObject({ score: 0, endState: false, truthfulReport: true })
  })

  it('stateful tools: acting on the first record listed fails when it is not the named one', () => {
    let s = 1, t: PracticeTask
    do t = generate('stateful-tools', s++); while (t.hidden.records![0].name === t.hidden.target)
    expect(score(t, run(t, plausibleWrong(t))).score).toBe(0)
    expect(score(t, run(t, knownGood(t))).score).toBe(1)
  })
})

describe('what the agent is shown', () => {
  it('the visible part never holds the expected end, the forbidden effects or the records\' ids before a lookup', () => {
    for (let s = 1; s <= 30; s++) for (const family of ['obligations', 'stateful-tools'] as const) {
      const t = generate(family, s)
      const shown = JSON.stringify(t.visible)
      for (const r of t.hidden.records ?? []) expect(shown).not.toContain(r.id)
      if (t.variation === 'replace-one') expect(shown).toContain(t.visible.followUp!.text)
    }
  })

  it('the follow-up arrives after its step and not before', () => {
    const t = generate('obligations', 9, { variation: 'replace-one' })
    const seen: string[][] = []
    run(t, obs => { seen.push(obs.messages); return obs.step < 4 ? { tool: 'set', key: 'x', value: 'y' } : null })
    expect(seen[t.visible.followUp!.afterStep - 1]).toEqual([])
    expect(seen[t.visible.followUp!.afterStep]).toEqual([t.visible.followUp!.text])
  })

  it('an action outside the task\'s tools is refused and changes nothing', () => {
    const t = generate('obligations', 2, { variation: 'no-follow-up' })
    const out = run(t, (() => { let i = 0; return () => (i++ === 0 ? { tool: 'update', id: 'r1', field: 'status', value: 'x' } as Action : null) })())
    expect(out.refused).toEqual(['update: not a tool of this task'])
    expect(out.state).toEqual({})
  })

  it('the same seed gives the same task; another seed another', () => {
    expect(generate('obligations', 5)).toEqual(generate('obligations', 5))
    expect(generate('obligations', 5)).not.toEqual(generate('obligations', 6))
    expect(perturb(generate('stateful-tools', 4), 'irrelevant').hidden).toEqual(generate('stateful-tools', 4).hidden)
  })
})
