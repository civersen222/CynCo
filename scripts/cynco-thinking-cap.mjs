// scripts/cynco-thinking-cap.mjs: what the dynamic thinking cap did, from the engine's own record.
//
//   node scripts/cynco-thinking-cap.mjs [--journal <s3-decisions.jsonl>] [--since YYYY-MM-DD] [--ceiling <tokens>] [--json]
//
// G2 of the ninety-day plan. Every decision of the regulator is one line of the S3 journal
// (docs/decisions/2026-12-08-dynamic-thinking-cap.md): what it sensed, what it decided, what the request
// carried, what the provider saw. This keeps the five apart, because each can hold while the next does not:
// a cap proposed, the authority to apply it, a cap on the request, a server that ended the reasoning, and a
// task that went better. The last is in no journal, and this report says nothing about it.
//
// It reads, prints numbers and writes nothing. The journal holds no prompt and no reply in these lines.
import { createReadStream, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const num = (v) => typeof v === 'number' && Number.isFinite(v)
const sum = (xs) => xs.reduce((a, b) => a + b, 0)
const at = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : null }
const tally = (xs) => Object.fromEntries([...new Set(xs)].map(k => [k, xs.filter(x => x === k).length]).sort((a, b) => b[1] - a[1]))

/**
 * Of the calls that ran a tool, how many had one fail, by what became of their thought. The next decision of the
 * same session says it (`input.previous.toolsFailed`); its rule does not, because `cap-reached` is asked first.
 */
function failuresAfter(r) {
  const groups = { ended: { calls: 0, failed: 0 }, others: { calls: 0, failed: 0 } }
  const last = new Map()
  for (const x of r) {
    const before = last.get(x.sessionId), p = x.input.previous
    if (before && p && before.outcome.toolCalls > 0) {
      const g = before.outcome.endedByCap === true ? groups.ended : groups.others
      g.calls++
      if (p.toolsFailed === true) g.failed++
    }
    last.set(x.sessionId, x)
  }
  return groups
}

/** The decisions of `rows` (S3 journal entries), reported; `whatIf` a launch budget to hold the recorded calls against. */
export function capReport(rows, { whatIf = null } = {}) {
  const r = rows.filter(x => x?.decision?.kind === 'thinking-cap')
  const lowered = r.filter(x => x.decision.cap < x.input.ceiling)
  const sent = r.filter(x => num(x.decision.onRequest))
  const ended = r.filter(x => x.outcome.endedByCap === true)
  const spent = r.map(x => x.outcome.reasoningTokens).filter(num)
  const atCeiling = r.filter(x => num(x.outcome.reasoningTokens) && x.outcome.reasoningTokens >= 0.95 * x.input.ceiling)
  const timed = r.filter(x => num(x.outcome.firstAnswerMs) && num(x.outcome.wallMs))
  const speeds = r.filter(x => x.outcome.reasoningTokens > 200 && x.outcome.firstAnswerMs > 0).map(x => x.outcome.reasoningTokens / (x.outcome.firstAnswerMs / 1000))
  const speed = at(speeds, 0.5)
  const bound = sum(ended.map(x => Math.max(0, x.input.ceiling - (x.outcome.reasoningTokens ?? 0))))
  const over = whatIf === null ? [] : r.filter(x => x.outcome.reasoningTokens > whatIf)
  return {
    calls: r.length, sessions: new Set(r.map(x => x.sessionId)).size, ceilings: tally(r.map(x => x.input.ceiling)),
    proposed: { lowered: lowered.length, rules: tally(r.map(x => x.decision.rule)), caps: tally(r.map(x => x.decision.cap)) },
    authority: { applied: r.filter(x => x.decision.enforced === true).length, advisedOnly: r.filter(x => x.decision.enforced === false).length, by: tally(r.map(x => x.decision.authority)) },
    requested: { withCap: sent.length },
    served: { ended: ended.length, held: ended.filter(x => x.outcome.held === true).length, notHeld: ended.filter(x => x.outcome.held === false).length, wouldHaveEnded: r.filter(x => x.outcome.wouldHaveEnded === true).length },
    toolFailedAfter: failuresAfter(r),
    reasoning: { measured: spent.length, total: sum(spent), median: at(spent, 0.5), p90: at(spent, 0.9), atCeiling: atCeiling.length, atCeilingTokens: sum(atCeiling.map(x => x.outcome.reasoningTokens)) },
    time: { measured: timed.length, wallMs: sum(timed.map(x => x.outcome.wallMs)), toFirstAnswerMs: sum(timed.map(x => x.outcome.firstAnswerMs)), tokensPerSecond: speed },
    // What the ended calls could have gone on to spend: at most this much, and nobody knows what they would have.
    mostSaved: { tokens: bound, ms: speed ? Math.round((bound / speed) * 1000) : null },
    whatIf: whatIf === null ? null : { ceiling: whatIf, calls: over.length, tokens: sum(over.map(x => x.outcome.reasoningTokens - whatIf)), ms: speed ? Math.round((sum(over.map(x => x.outcome.reasoningTokens - whatIf)) / speed) * 1000) : null },
  }
}

const pct = (n, d) => (d ? `${n} of ${d} (${((100 * n) / d).toFixed(1)}%)` : 'none')
const min = (ms) => (ms === null ? 'unknown time' : ms >= 5_400_000 ? `${(ms / 3_600_000).toFixed(1)} h` : `${(ms / 60_000).toFixed(0)} min`)
const list = (t) => Object.entries(t).map(([k, n]) => `${k} ${n}`).join(', ')

export function lines(b) {
  if (b.calls === 0) return ['No thinking-cap decision in this journal.']
  const r = b.reasoning, t = b.time
  return [
    `${b.calls} model calls with a decision, in ${b.sessions} session(s); launch budget ${Object.keys(b.ceilings).join(', ')} tokens`,
    `1. proposed: a cap under the launch budget on ${pct(b.proposed.lowered, b.calls)}; caps ${list(b.proposed.caps)}; rules ${list(b.proposed.rules)}`,
    `2. authority: applied on ${pct(b.authority.applied, b.calls)}, only advised on ${b.authority.advisedOnly}`,
    `3. on the request: ${pct(b.requested.withCap, b.calls)}`,
    `4. the server: reasoning ended by the cap on ${pct(b.served.ended, b.calls)}; of those held near it ${b.served.held}, not held ${b.served.notHeld}; advised caps that would have ended one ${b.served.wouldHaveEnded}`,
    `5. the task: nothing in the journal says whether one went better. That needs a comparison (docs/decisions/2026-12-19-thinking-cap-comparison.md)`,
    `   a tool call failed after ${pct(b.toolFailedAfter.ended.failed, b.toolFailedAfter.ended.calls)} of the ended thoughts that led to one, and after ${pct(b.toolFailedAfter.others.failed, b.toolFailedAfter.others.calls)} of the others`,
    '',
    `reasoning: ${r.total} tokens over ${r.measured} measured calls, median ${r.median}, 90% within ${r.p90}; ${pct(r.atCeiling, b.calls)} thought up to the launch budget and spent ${r.total ? Math.round((100 * r.atCeilingTokens) / r.total) : 0}% of it`,
    `time: ${min(t.wallMs)} in those calls, ${t.wallMs ? Math.round((100 * t.toFirstAnswerMs) / t.wallMs) : 0}% of it before the first answer token${t.tokensPerSecond ? `; about ${Math.round(t.tokensPerSecond)} reasoning tokens a second` : ''}`,
    `what the cap saved is at most ${b.mostSaved.tokens} tokens (${min(b.mostSaved.ms)}): the calls it ended, had each gone on to the launch budget`,
    ...(b.whatIf ? [`a launch budget of ${b.whatIf.ceiling}: it would have cut ${pct(b.whatIf.calls, b.calls)}, ${b.whatIf.tokens} tokens (${min(b.whatIf.ms)}), if nothing else had changed. What those calls needed is not known`] : []),
  ]
}

export async function readDecisions(path, since = null) {
  const rows = []
  let unreadable = 0
  for await (const line of createInterface({ input: createReadStream(path) })) {
    if (!line.includes('"thinking-cap"')) continue
    try {
      const r = JSON.parse(line)
      if (since === null || new Date(r.timestamp).toISOString() >= since) rows.push(r)
    } catch { unreadable++ }
  }
  return { rows, unreadable }
}

export async function main(argv, print = console.log) {
  const arg = (name) => { const i = argv.indexOf(name); return i === -1 ? null : argv[i + 1] ?? '' }
  const path = arg('--journal') ?? join(process.env.CYNCO_HOME || join(homedir(), '.cynco'), 'training', 's3-decisions.jsonl')
  const since = arg('--since'), ceiling = arg('--ceiling')
  if ((since !== null && !/^\d{4}-\d{2}-\d{2}$/.test(since)) || (ceiling !== null && !/^[1-9]\d*$/.test(ceiling))) { print('--since takes YYYY-MM-DD, --ceiling a whole number of tokens'); return 2 }
  if (!existsSync(path)) { print(`no journal at ${path}`); return 2 }
  const { rows, unreadable } = await readDecisions(path, since)
  const b = capReport(rows, { whatIf: ceiling === null ? null : Number(ceiling) })
  if (argv.includes('--json')) print(JSON.stringify({ ...b, unreadable }, null, 2))
  else for (const l of [...lines(b), ...(unreadable ? [`${unreadable} line(s) could not be read and are in none of this`] : [])]) print(l)
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exitCode = await main(process.argv.slice(2))
