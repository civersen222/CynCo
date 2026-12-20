/**
 * Proof A's model-backed blind run (the owner's brief of 2026-12-20, section 2): the discovery pipeline of
 * `discovery.ts` with a real local model as analyzer and labeler, on the withheld families of `proofCorpus.ts`, beside
 * its matched negative control (the same corpus with outcomes permuted). The model is shown only what the pipeline's
 * prompts hold; the families and their success predicates stay in the oracle, which is read only to score the run
 * afterwards. Run by hand, at a terminal, against a model server the owner names; it starts no model, no server and
 * nothing in the background, and it never chooses an address on its own:
 *
 *   bun --no-install engine/learning/blindRun.ts --base-url http://127.0.0.1:<port>/v1 --model <name>
 *       [--key-file <path>] [--seed <n>] [--size <n>] [--out <folder>] [--no-think]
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

export type BlindArgs = { baseUrl: string; model: string; keyFile: string | null; seed: number; size: number; out: string | null; think: boolean }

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
      else return `unknown argument ${k}`
    } catch (e) { return (e as Error).message }
  }
  if (!a.baseUrl) return '--base-url is required: the address of an OpenAI-compatible server, with its /v1'
  if (!/^https?:\/\/[^/?#]+(\/[^?#]*)?$/.test(a.baseUrl)) return '--base-url must be an http(s) address with no query or fragment (a key never goes in a URL)'
  if (!a.model) return '--model is required'
  if (!Number.isInteger(a.seed) || !Number.isInteger(a.size) || a.size < 50) return '--seed and --size must be whole numbers, --size at least 50'
  return a
}

/** A chat-completions model: one user message in, the answer's text out; throws when the server cannot be reached or refuses. */
export function chatModel(o: { baseUrl: string; model: string; key: string | null; think: boolean; temperature: number; fetchImpl?: typeof fetch; counter?: { calls: number } }): TextModel {
  const url = o.baseUrl.replace(/\/+$/, '') + '/chat/completions'
  return async (prompt: string) => {
    if (o.counter) o.counter.calls++
    const res = await (o.fetchImpl ?? fetch)(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(o.key ? { authorization: `Bearer ${o.key}` } : {}) },
      body: JSON.stringify({
        model: o.model, temperature: o.temperature, max_tokens: 2048,
        messages: [{ role: 'user', content: prompt }],
        ...(o.think ? {} : { chat_template_kwargs: { enable_thinking: false } }),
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
  candidates: Array<{ behavior: string; family: Truth['family'] | 'none'; accuracy: number; positiveProbes: number; negativeProbes: number }>
  /** Candidates whose labels on the sealed probes match no withheld family (accuracy under 0.8 for every family). */
  falseDiscoveries: number
}

/** Scores a run against the oracle on the sealed rows, which neither the analyzer nor the labeler was shown. */
export async function scoreRun(run: DiscoveryRun, rows: DecisionSequence[], oracle: Map<string, Truth>, labeler: TextModel): Promise<BlindScore> {
  const sealed = rows.filter(r => r.sealed)
  const candidates: BlindScore['candidates'] = []
  for (const d of run.decisions) {
    if (d.state !== 'candidate') continue
    const labels = new Map<string, string>()
    for (const r of sealed) labels.set(r.id, (await labelOne(labeler, d.capability as Capability, r)).label)
    let best: BlindScore['candidates'][number] = { behavior: d.capability.behavior, family: 'none', accuracy: 0, positiveProbes: 0, negativeProbes: 0 }
    for (const family of ['amend', 'reorder'] as const) {
      let right = 0, pos = 0, neg = 0
      for (const r of sealed) {
        const t = oracle.get(r.id)!
        const want = t.family === family && t.behaved !== null ? (t.behaved ? 'PRESENT' : 'LACKING') : 'NA'
        if (want === 'NA') neg++; else pos++
        if (labels.get(r.id) === want) right++
      }
      const accuracy = right / sealed.length
      if (accuracy > best.accuracy) best = { behavior: d.capability.behavior, family, accuracy, positiveProbes: pos, negativeProbes: neg }
    }
    if (best.accuracy < 0.8) best.family = 'none'
    candidates.push(best)
  }
  return { outcome: run.outcome, why: run.why, candidates, falseDiscoveries: candidates.filter(c => c.family === 'none').length }
}

export async function blindRun(a: BlindArgs, o: { fetchImpl?: typeof fetch; log?: (s: string) => void } = {}): Promise<{ code: number; recordPath: string | null }> {
  const log = o.log ?? (s => console.log(s))
  const key = a.keyFile ? readFileSync(a.keyFile, 'utf-8').trim() : null
  const counter = { calls: 0 }
  const analyzer = chatModel({ baseUrl: a.baseUrl, model: a.model, key, think: a.think, temperature: 0.2, fetchImpl: o.fetchImpl, counter })
  const labeler = chatModel({ baseUrl: a.baseUrl, model: a.model, key, think: a.think, temperature: 0.7, fetchImpl: o.fetchImpl, counter })
  const started = Date.now()
  const runs: Record<string, { run: DiscoveryRun; score: BlindScore }> = {}
  for (const [name, outcomes] of [['blind', 'true'], ['negative-control', 'permuted']] as const) {
    const { rows, oracle } = makeCorpus({ seed: a.seed, size: a.size, sessions: 12, outcomes })
    log(`[blind-run] ${name}: ${rows.length} sequences, seed ${a.seed}`)
    const run = await discover(rows, { analyzer, labeler, catalog: [], seed: a.seed })
    if (run.outcome === 'abstain' && /analyzer is unavailable/.test(run.why ?? '')) {
      log(`[blind-run] the model could not be reached: ${run.why}`)
      return { code: 1, recordPath: null }
    }
    const score = await scoreRun(run, rows, oracle, labeler)
    runs[name] = { run, score }
    log(`[blind-run] ${name}: ${run.outcome}${run.why ? ` (${run.why})` : ''}; candidates ${score.candidates.length}, false discoveries ${score.falseDiscoveries}`)
    for (const c of score.candidates) log(`  ${c.family === 'none' ? 'matches no withheld family' : `matches ${c.family}`} at ${(c.accuracy * 100).toFixed(1)} %: ${c.behavior}`)
  }
  const dir = a.out ?? join(cyncoHome(), 'learning', 'runs', new Date().toISOString().replace(/[:.]/g, '-'))
  mkdirSync(dir, { recursive: true })
  const recordPath = join(dir, 'blind-run.json')
  writeFileSync(recordPath, JSON.stringify({ schema: 'cynco-blind-run/1', model: a.model, seed: a.seed, size: a.size, think: a.think, seconds: Math.round((Date.now() - started) / 1000), calls: counter.calls, runs }, null, 2))
  log(`[blind-run] record: ${recordPath}`)
  return { code: 0, recordPath }
}

if ((import.meta as { main?: boolean }).main) {
  const a = parseBlindArgs(process.argv.slice(2))
  if (typeof a === 'string') { console.error(`[blind-run] ${a}`); process.exit(2) }
  process.exit((await blindRun(a)).code)
}
