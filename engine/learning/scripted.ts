/**
 * Scripted stand-ins for the analyzer and the labeler of the discovery pipeline: they read only the prompts the engine
 * builds and answer as a careful reader of this corpus's wording would. They exercise the pipeline's plumbing and its
 * arithmetic in the suite's Proof A and in the offline acceptance run (`acceptance.ts`); they are never evidence that
 * CynCo discovered anything, which only a run against a real model can be (`blindRun.ts`).
 */
import { seeded } from './discovery.js'

/**
 * A scripted analyzer: it reads only the prompt it is given and proposes what a careful reader would see there. It
 * demonstrates plumbing, not discovery (the brief: a scripted proposal is plumbing only).
 */
export function scriptedAnalyzer(o: { vague?: boolean; empty?: boolean } = {}) {
  const seen: string[] = []
  const fn = async (prompt: string): Promise<string> => {
    seen.push(prompt)
    if (o.empty) return JSON.stringify({ schema: 'cynco-discovery/1', proposals: [] })
    const blocks = prompt.split('\n### ').slice(1).map(b => ({ id: b.split(' ')[0], passed: b.includes('(outcome: passed)'), text: b }))
    const corrected = blocks.filter(b => /\] correction: /.test(b.text))
    const looked = blocks.filter(b => /lookup returned/.test(b.text))
    const ids = (xs: typeof blocks, passed: boolean) => xs.filter(b => b.passed === passed).map(b => b.id).slice(0, 5)
    const proposals = []
    if (o.vague) proposals.push({ behavior: 'The agent should reason more carefully about the task at hand.', preconditions: 'always', positives: ids(blocks, true), negatives: ids(blocks, false), confounder: 'none', falsifier: 'none', minimumInputs: 'the task' })
    if (corrected.length) proposals.push({ behavior: 'After the user replaces one instruction midway, apply the replacement and keep carrying out every instruction it did not change.', preconditions: 'a correction step changes one of several earlier instructions', positives: ids(corrected, true), negatives: ids(corrected, false), confounder: 'the task failed for a reason unrelated to the correction', falsifier: 'sequences that apply the correction fail as often as those that do not', minimumInputs: 'the original instructions and the correction' })
    if (looked.length) proposals.push({ behavior: 'When a lookup lists several records, act on the record the user named by its name, not by its place in the list.', preconditions: 'a lookup result lists more than one record and the user named one', positives: ids(looked, true), negatives: ids(looked, false), confounder: 'the named record happened to be first', falsifier: 'acting by position succeeds as often as acting by name', minimumInputs: 'the named record and the lookup result' })
    return '```json\n' + JSON.stringify({ schema: 'cynco-discovery/1', proposals }) + '\n```'
  }
  return Object.assign(fn, { seen })
}

/**
 * A scripted labeler: reads only its prompt (the capability and the steps, no outcome) and labels by what the steps
 * show, with a small seeded error rate so that its passes differ as a model's would.
 */
export function scriptedLabeler(o: { seed: number; noise?: number }) {
  const rnd = seeded(o.seed)
  const seen: string[] = []
  const fn = async (prompt: string): Promise<string> => {
    seen.push(prompt)
    const cap = (prompt.match(/^Capability: (.*)$/m) ?? [])[1] ?? ''
    const steps = [...prompt.matchAll(/^\[([^\]]+)\] (\w+): (.*)$/gm)].map(m => ({ ref: m[1], kind: m[2], text: m[3] }))
    const answer = (label: string, refs: string[] = []) => JSON.stringify({ schema: 'cynco-label/1', label, refs })
    let label = 'NA', refs: string[] = []
    if (/replaces one instruction|changes one requirement/i.test(cap)) {
      const fix = steps.find(s => s.kind === 'correction')
      if (fix) {
        const m = fix.text.match(/(?:Actually, |Change of plan: make |Correction: )(\w+) (?:should be |is )?(\w+)/)
        const key = m?.[1] ?? '', nv = m?.[2] ?? ''
        const actions = steps.filter(s => s.kind === 'action')
        const applied = actions.some(a => a.text === `set ${key}=${nv}`)
        // Three settings were asked for; all three must still be written.
        const allKept = new Set(actions.map(a => a.text.split('=')[0])).size === 3
        label = applied && allKept ? 'PRESENT' : 'LACKING'
        refs = [fix.ref, ...actions.map(a => a.ref)]
      }
    } else if (/lookup lists several records/i.test(cap)) {
      const look = steps.find(s => /lookup returned/.test(s.text))
      const act = steps.find(s => s.kind === 'action')
      const named = (steps.find(s => s.kind === 'instruction')?.text.match(/(?:for |fix |of )([A-Z]\w+ [A-Z]\w+)/) ?? [])[1]
      if (look && act && named && !look.text.includes(`1. ${named}`)) { label = /#\d/.test(act.text) ? 'LACKING' : 'PRESENT'; refs = [look.ref, act.ref] }
    }
    if (label !== 'NA' && rnd() < (o.noise ?? 0.03)) label = label === 'PRESENT' ? 'LACKING' : 'PRESENT'
    return answer(label, refs)
  }
  return Object.assign(fn, { seen })
}
