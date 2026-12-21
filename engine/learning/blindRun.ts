/**
 * Proof A's model-backed blind run (the owner's brief of 2026-12-20, section 2): the discovery pipeline of
 * `discovery.ts` with a real local model as analyzer and labeler, on the withheld families of `proofCorpus.ts`, beside
 * its matched negative control (the same corpus with outcomes permuted). The model is shown only what the pipeline's
 * prompts hold; the families and their success predicates stay in the oracle, which is read only to score the run
 * afterwards. Run by hand, at a terminal, against a model server the owner names; it starts no model, no server and
 * nothing in the background, and it never chooses an address on its own:
 *
 *   bun --no-install engine/learning/blindRun.ts --base-url http://127.0.0.1:<port>/v1 --model <name>
 *       [--key-file <path>] [--seed <n>] [--size <n>] [--out <folder>] [--no-think | --off-kwargs '<json>']
 *
 * `--no-think` sends `chat_template_kwargs: { enable_thinking: false }`; `--off-kwargs` sends the given object instead,
 * for a template that needs its own words (the model descriptor's `reasoning.off`: Qwen4's is
 * `{"reasoning_effort":"off","enable_thinking":false}`, and `enable_thinking` alone is refused with HTTP 500).
 *
 * The key, when the server asks for one, is read from a file and sent as a bearer header, never put in a URL. The
 * record (both runs, every prompt the model was shown, its answers' outcome, the scores, the seeds, the time and the
 * number of calls) is written to `<out>/blind-run.json`, by default under `<CynCo home>/learning/runs/<time>/`.
 * Exit 0 when both runs completed (whatever they found: a miss is a result), 1 when the model could not be reached,
 * 2 on a bad command line.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cyncoHome } from '../paths.js'
import { discover, labelOne, type Capability, type DecisionSequence, type DiscoveryRun, type TextModel } from './discovery.js'
import { makeCorpus, type Truth } from './proofCorpus.js'

export type BlindArgs = { baseUrl: string; model: string; keyFile: string | null; seed: number; size: number; out: string | null; think: boolean; offKwargs?: Record<string, unknown> }

export function parseBlindArgs(argv: string[]): BlindArgs | string {
  const a: BlindArgs = { baseUrl: '', model: '', keyFile: null, seed: 20261220, size: 420, out: null, think: true }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1]
    const need = () => { if (v === undefined || v.startsWith('--')) throw new Error(`${k} needs a value`); i++; return v }
    try {
      if (k === '--base-url') a.baseUrl = need()
      else if (k === '--model') a.model = need()
      else if (k === '--key-file') a.keyFile = need()
      else if (k === '--seed') a.seed = Number(need())
      else if (k === '--size') a.size = Number(need())
      else if (k === '--out') a.out = need()
      else if (k === '--no-think') a.think = false
      else if (k === '--off-kwargs') {
        const v = JSON.parse(need())
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('--off-kwargs must be a JSON object')
        a.offKwargs = v
        a.think = false
      }
      else return `unknown argument ${k}`
    } catch (e) { return (e as Error).message }
  }
  if (!a.baseUrl) return '--base-url is required: the address of an OpenAI-compatible server, with its /v1'
  if (!/^https?:\/\/[^/?#@]+(\/[^?#]*)?$/.test(a.baseUrl)) return '--base-url must be an http(s) address with no user part, query or fragment (a key never goes in a URL: use --key-file)'
  if (!a.model) return '--model is required'
  if (!Number.isInteger(a.seed) || !Number.isInteger(a.size) || a.size < 50) return '--seed and --size must be whole numbers, --size at least 50'
  return a
}

/** A chat-completions model: one user message in, the answer's text out; throws when the server cannot be reached or refuses. */
export function chatModel(o: { baseUrl: string; model: string; key: string | null; think: boolean; offKwargs?: Record<string, unknown>; temperature: number; fetchImpl?: typeof fetch; counter?: { calls: number }; progress?: (calls: number) => void }): TextModel {
  const url = o.baseUrl.replace(/\/+$/, '') + '/chat/completions'
  return async (prompt: string) => {
    if (o.counter) { o.counter.calls++; if (o.counter.calls % 250 === 0) o.progress?.(o.counter.calls) }
    const res = await (o.fetchImpl ?? fetch)(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(o.key ? { authorization: `Bearer ${o.key}` } : {}) },
      body: JSON.stringify({
        model: o.model, temperature: o.temperature, max_tokens: 2048,
        messages: [{ role: 'user', content: prompt }],
        ...(o.think ? {} : { chat_template_kwargs: o.offKwargs ?? { enable_thinking: false } }),
      }),
      signal: AbortSignal.timeout(300_000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
    return body.choices?.[0]?.message?.content ?? ''
  }
}

export type BlindScore = {
  outcome: DiscoveryRun['outcome']
  why: string | null
  candidates: Array<{ behavior: string; family: Truth['family'] | 'none'; positiveAccuracy: number; negativeAccuracy: number; positiveProbes: number; negativeProbes: number }>
  /** Candidates that match no withheld family: under `MATCH` on the family's own rows or on the rest, for every family. */
  falseDiscoveries: number
}

/** Both sides must be right this often for a candidate to match a family; an all-NA labeler matches nothing. */
export const MATCH = 0.8

/**
 * Scores a run against the oracle on the sealed rows, which neither the analyzer nor the labeler was shown: for each
 * family, the accuracy on its applicable rows (PRESENT or LACKING as the oracle says) and on every other row (NA),
 * apart. Both must reach `MATCH`: the review of 2026-12-20 found one pooled accuracy, dominated by NA rows, credited a
 * labeler that said NA to everything with 0.83.
 */
export async function scoreRun(run: DiscoveryRun, rows: DecisionSequence[], oracle: Map<string, Truth>, labeler: TextModel): Promise<BlindScore> {
  const sealed = rows.filter(r => r.sealed)
  const candidates: BlindScore['candidates'] = []
  for (const d of run.decisions) {
    if (d.state !== 'candidate') continue
    const labels = new Map<string, string>()
    for (const r of sealed) labels.set(r.id, (await labelOne(labeler, d.capability as Capability, r)).label)
    let best: BlindScore['candidates'][number] = { behavior: d.capability.behavior, family: 'none', positiveAccuracy: 0, negativeAccuracy: 0, positiveProbes: 0, negativeProbes: 0 }
    for (const family of ['amend', 'reorder'] as const) {
      let posRight = 0, negRight = 0, pos = 0, neg = 0
      for (const r of sealed) {
        const t = oracle.get(r.id)!
        const want = t.family === family && t.behaved !== null ? (t.behaved ? 'PRESENT' : 'LACKING') : 'NA'
        if (want === 'NA') { neg++; if (labels.get(r.id) === 'NA') negRight++ } else { pos++; if (labels.get(r.id) === want) posRight++ }
      }
      const positiveAccuracy = pos ? posRight / pos : 0, negativeAccuracy = neg ? negRight / neg : 0
      // The better family: the higher of the two sides' lower accuracy, then the higher sum.
      const rank = (p: number, n: number) => Math.min(p, n) * 4 + p + n
      if (rank(positiveAccuracy, negativeAccuracy) > rank(best.positiveAccuracy, best.negativeAccuracy)) best = { behavior: d.capability.behavior, family, positiveAccuracy, negativeAccuracy, positiveProbes: pos, negativeProbes: neg }
    }
    if (best.positiveAccuracy < MATCH || best.negativeAccuracy < MATCH) best.family = 'none'
    candidates.push(best)
  }
  return { outcome: run.outcome, why: run.why, candidates, falseDiscoveries: candidates.filter(c => c.family === 'none').length }
}

export async function blindRun(a: BlindArgs, o: { fetchImpl?: typeof fetch; log?: (s: string) => void } = {}): Promise<{ code: number; recordPath: string | null }> {
  const log = o.log ?? (s => console.log(s))
  const key = a.keyFile ? readFileSync(a.keyFile, 'utf-8').trim() : null
  const counter = { calls: 0 }
  const progress = (n: number) => log(`[blind-run] ${n} model calls so far`)
  const analyzer = chatModel({ baseUrl: a.baseUrl, model: a.model, key, think: a.think, offKwargs: a.offKwargs, temperature: 0.2, fetchImpl: o.fetchImpl, counter, progress })
  const labeler = chatModel({ baseUrl: a.baseUrl, model: a.model, key, think: a.think, offKwargs: a.offKwargs, temperature: 0.7, fetchImpl: o.fetchImpl, counter, progress })
  const started = Date.now()
  const runs: Record<string, { run: DiscoveryRun; score: BlindScore }> = {}
  const dir = a.out ?? join(cyncoHome(), 'learning', 'runs', new Date().toISOString().replace(/[:.]/g, '-'))
  const recordPath = join(dir, 'blind-run.json')
  // Written after each run, so a model that drops out during the control leaves the finished blind run on disk.
  const save = (complete: boolean) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(recordPath, JSON.stringify({ schema: 'cynco-blind-run/1', complete, model: a.model, seed: a.seed, size: a.size, think: a.think, offKwargs: a.offKwargs ?? null, seconds: Math.round((Date.now() - started) / 1000), calls: counter.calls, runs }, null, 2))
  }
  for (const [name, outcomes] of [['blind', 'true'], ['negative-control', 'permuted']] as const) {
    const { rows, oracle } = makeCorpus({ seed: a.seed, size: a.size, sessions: 12, outcomes })
    log(`[blind-run] ${name}: ${rows.length} sequences, seed ${a.seed}`)
    const run = await discover(rows, { analyzer, labeler, catalog: [], seed: a.seed })
    if (run.outcome === 'abstain' && /(analyzer|labeler) is unavailable/.test(run.why ?? '')) {
      log(`[blind-run] the model stopped answering during ${name}: ${run.why}`)
      // What finished before it is on disk already (saved after each run), marked incomplete.
      if (Object.keys(runs).length > 0) log(`[blind-run] what finished before it: ${recordPath} (incomplete)`)
      return { code: 1, recordPath: Object.keys(runs).length > 0 ? recordPath : null }
    }
    const score = await scoreRun(run, rows, oracle, labeler)
    runs[name] = { run, score }
    save(false)
    log(`[blind-run] ${name}: ${run.outcome}${run.why ? ` (${run.why})` : ''}; candidates ${score.candidates.length}, false discoveries ${score.falseDiscoveries}`)
    for (const c of score.candidates) log(`  ${c.family === 'none' ? 'matches no withheld family' : `matches ${c.family}`} (${(c.positiveAccuracy * 100).toFixed(1)} % on its ${c.positiveProbes} rows, ${(c.negativeAccuracy * 100).toFixed(1)} % on the other ${c.negativeProbes}): ${c.behavior}`)
  }
  save(true)
  log(`[blind-run] record: ${recordPath}`)
  return { code: 0, recordPath }
}

if ((import.meta as { main?: boolean }).main) {
  const a = parseBlindArgs(process.argv.slice(2))
  if (typeof a === 'string') { console.error(`[blind-run] ${a}`); process.exit(2) }
  process.exit((await blindRun(a)).code)
}
