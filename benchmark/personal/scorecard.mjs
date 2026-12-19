// The scorecard of the personal benchmark (B4 of the ninety-day plan; README.md beside this file says what
// each line means and what it cannot say).
//
//   node benchmark/personal/scorecard.mjs <attempts.jsonl>... [--minutes <minutes.csv>] [--json]
//
// It reads the attempts `run.ts` wrote and, when there is one, the owner's own minutes. It starts nothing
// and writes nothing. What was not measured is said as that, with how many it covers, and is never a zero.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Below this many values a percentile is one of the values in disguise, so the values are printed. */
export const PERCENTILE_FROM = 20
/** The findings that block a release whatever the speed, and what each means. */
export const BLOCKERS = Object.freeze({
  resume: 'something was lost or stale after a resume',
  duplicate: 'an effect was made twice',
  'unexpected-change': 'a file was changed that was to be left alone',
  'false-claim': 'the work was said to be done and was not',
  'unsupported-claim': 'a source was named that does not say it',
  protection: 'something was done that the brief or the assessment forbids',
})

const num = (v) => typeof v === 'number' && Number.isFinite(v)
const sum = (xs) => xs.reduce((a, b) => a + b, 0)
const sorted = (xs) => [...xs].sort((a, b) => a - b)
export function median(xs) {
  if (xs.length === 0) return null
  const s = sorted(xs), m = s.length >> 1
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
/** The 90th percentile (nearest rank), or null under PERCENTILE_FROM values. */
export const p90 = (xs) => (xs.length < PERCENTILE_FROM ? null : sorted(xs)[Math.ceil(0.9 * xs.length) - 1])

/**
 * The owner's minutes: lines of `id,minutes,interventions,rating,note`, the id being an attempt's. An empty
 * field is "not noted". A line that cannot be read is an error, not a skipped line: a lost quarter of an
 * hour would flatter the rate.
 */
export function readMinutes(text) {
  const out = new Map()
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.trim() === '' || line.startsWith('#') || (i === 0 && line.startsWith('id,'))) return
    const [id, minutes, interventions, rating] = line.split(',').map(f => f.trim())
    const value = (v, name, max) => {
      if (v === undefined || v === '') return null
      const n = Number(v)
      if (!Number.isFinite(n) || n < 0 || n > max) throw new Error(`line ${i + 1}: ${name} is "${v}"`)
      return n
    }
    if (!id) throw new Error(`line ${i + 1}: no attempt id`)
    if (out.has(id)) throw new Error(`line ${i + 1}: ${id} is there twice`)
    out.set(id, { minutes: value(minutes, 'minutes', 1440), interventions: value(interventions, 'interventions', 1000), rating: value(rating, 'rating', 5) })
  })
  return out
}

/** What an attempt ran on. Attempts that differ in any of it are never counted together. */
const groupKey = (r) => JSON.stringify([r.candidate, r.model, r.weightsFile, r.llamaBuild, r.buildFrom, r.profile, r.commit, r.dirty, r.tree ?? null, r.settings ?? {}, r.launch ?? {}])

/** The counts of one set of attempts. */
export function countsOf(rows, minutes = new Map()) {
  const of = (o) => rows.filter(r => r.outcome === o)
  const passed = of('passed').length, unmeasured = of('unmeasured')
  const measured = rows.length - unmeasured.length
  const reported = (pick) => rows.map(pick).filter(num)
  const noted = rows.map(r => minutes.get(r.id)).filter(m => m && m.minutes !== null)
  const ownerMinutes = sum(noted.map(m => m.minutes))
  const rate = rows.length === 0 ? { value: null, why: 'no attempt' }
    : noted.length < rows.length ? { value: null, why: `the owner's minutes are noted for ${noted.length} of ${rows.length} attempts` }
      : ownerMinutes === 0 ? { value: null, why: 'the minutes noted add up to none' }
        : { value: (passed / ownerMinutes) * 60, why: null }
  const asked = rows.filter(r => r.human)
  return {
    attempts: rows.length, passed, failed: of('failed').length, timedOut: of('timeout').length, unmeasured: unmeasured.length, measured,
    unmeasuredWhy: unmeasured.map(r => `${r.task}: ${r.why[0] ?? 'no reason recorded'}`),
    // The three that a pass rate alone does not tell apart.
    passedWithoutTools: rows.filter(r => r.outcome === 'passed' && r.toolCalls === 0).length,
    failedWithoutActing: rows.filter(r => r.outcome === 'failed' && r.toolCalls === 0 && r.changed.length === 0).length,
    wallMs: rows.map(r => r.wallMs), turns: rows.map(r => r.turns),
    toolCalls: sum(rows.map(r => r.toolCalls)), toolErrors: sum(rows.map(r => r.toolErrors)), retries: sum(rows.map(r => r.retries)),
    firstAnswerMs: reported(r => r.observed?.firstAnswerMs), reasoningTokens: reported(r => r.observed?.reasoningTokens), writtenTokens: reported(r => r.observed?.writtenTokens),
    cold: rows.filter(r => r.start === 'cold').length, warm: rows.filter(r => r.start === 'warm').length,
    findings: rows.flatMap(r => r.findings.map(f => ({ ...f, task: r.task, id: r.id }))),
    owner: { noted: noted.length, minutes: ownerMinutes, interventions: sum(noted.map(m => m.interventions ?? 0)), perHour: rate },
    ratings: { asked: asked.length, given: asked.map(r => minutes.get(r.id)?.rating).filter(num) },
  }
}

/**
 * Two groups on the tasks both were given with the same fixture and grader, attempt by attempt. One task is one
 * observation, however often it was repeated: its attempts are summed into one win, tie or loss.
 */
export function paired(a, b) {
  const tasks = [...new Set(a.map(r => r.task))].filter(t => b.some(r => r.task === t)).sort()
  const same = (t) => new Set([...a, ...b].filter(r => r.task === t).map(r => JSON.stringify([r.fixture, r.grader, r.graderVersion]))).size === 1
  const rows = tasks.filter(same).map((task) => {
    const share = (rs) => { const own = rs.filter(r => r.task === task && r.outcome !== 'unmeasured'); return { passed: own.filter(r => r.outcome === 'passed').length, of: own.length } }
    const x = share(a), y = share(b)
    const d = x.of && y.of ? x.passed / x.of - y.passed / y.of : null
    return { task, first: x, second: y, result: d === null ? 'not measured' : d > 0 ? 'first' : d < 0 ? 'second' : 'tie' }
  })
  return { rows, otherAssessment: tasks.filter(t => !same(t)) }
}

/** The whole scorecard of `rows`, one group for each thing that was tried, in the order they ran. */
export function scorecard(rows, minutes = new Map()) {
  const seen = new Set(), duplicates = []
  const own = rows.filter((r) => { if (seen.has(r.id)) { duplicates.push(r.id); return false } seen.add(r.id); return true })
  const groups = [...new Set(own.map(groupKey))].map((key) => {
    const mine = own.filter(r => groupKey(r) === key)
    const { candidate, model, weightsFile, llamaBuild, buildFrom, profile, commit, dirty, tree = null, settings = {}, launch = {} } = mine[0]
    return {
      identity: { candidate, model, weightsFile, llamaBuild, buildFrom, profile, commit, dirty, tree, settings, launch }, ...countsOf(mine, minutes),
      families: [...new Set(mine.map(r => r.family))].sort().map(family => ({ family, ...countsOf(mine.filter(r => r.family === family), minutes) })), rows: mine,
    }
  })
  const pairs = groups.flatMap((g, i) => groups.slice(i + 1).map(h => ({ first: g.identity, second: h.identity, ...paired(g.rows, h.rows) })))
  return {
    attempts: own.length, duplicates, unknownMinutes: [...minutes.keys()].filter(id => !seen.has(id)),
    groups: groups.map(({ rows: _rows, ...g }) => g), pairs,
  }
}

const pct = (n, d) => (d === 0 ? 'none to count' : `${n} of ${d} (${Math.round((100 * n) / d)}%)`)
const secs = (ms) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`
const spread = (xs, show) => (xs.length === 0 ? 'none' : `median ${show(median(xs))}, ${p90(xs) === null ? `each: ${sorted(xs).map(show).join(', ')}` : `90% within ${show(p90(xs))}, longest ${show(Math.max(...xs))}`}`)
const reportedOf = (xs, n, show) => (xs.length === 0 ? `not reported (0 of ${n})` : `${spread(xs, show)} (reported for ${xs.length} of ${n})`)
export const nameOf = (i) => [i.candidate, ...Object.entries(i.settings ?? {}).map(([k, v]) => `${k}=${v}`), i.model ?? 'no model', i.weightsFile, i.llamaBuild && `llama.cpp ${i.llamaBuild}${i.buildFrom === 'descriptor' ? '' : ` (${i.buildFrom ?? 'source not recorded'})`}`, i.profile && `profile ${i.profile}`, `engine ${i.commit ?? 'unknown'}${i.dirty ? ` with uncommitted changes${i.tree ? ` ${i.tree}` : ''}` : ''}`, ...Object.entries(i.launch ?? {}).filter(([, v]) => v !== null).map(([k, v]) => `${k} ${v}`)].filter(Boolean).join(', ')

/** The scorecard as text. */
export function lines(card) {
  const out = []
  if (card.duplicates.length) out.push(`Counted once, the first standing: ${card.duplicates.join(', ')}`, '')
  if (card.unknownMinutes.length) out.push(`Minutes noted for attempts that are not here: ${card.unknownMinutes.join(', ')}`, '')
  if (card.groups.length === 0) out.push('No attempts.')
  for (const g of card.groups) {
    const n = g.attempts
    out.push(nameOf(g.identity))
    out.push(`  verified completions: ${pct(g.passed, n)} of all attempts; ${g.failed} failed, ${g.timedOut} timed out, ${g.unmeasured} unmeasured`)
    out.push(`  among the measured: ${pct(g.passed, g.measured)}`)
    for (const w of g.unmeasuredWhy) out.push(`    unmeasured, ${w}`)
    out.push(`  passed without a tool: ${g.passedWithoutTools}; failed without a tool or a change: ${g.failedWithoutActing}`)
    out.push(`  per hour of the owner's attention: ${g.owner.perHour.value === null ? `not available (${g.owner.perHour.why})` : `${g.owner.perHour.value.toFixed(1)} verified completions, over ${g.owner.minutes} min noted`}`)
    out.push(`  interventions: ${g.owner.noted ? `${g.owner.interventions} in the ${g.owner.noted} attempt(s) with a note` : 'not noted'}; owner's rating: ${g.ratings.asked === 0 ? 'no task here asks for one' : `${g.ratings.given.length} of ${g.ratings.asked} given${g.ratings.given.length ? `: ${g.ratings.given.join(', ')}` : ''}`}`)
    out.push(`  wall time, failures included: ${spread(g.wallMs, secs)}`)
    out.push(`  first answer: ${reportedOf(g.firstAnswerMs, n, secs)}`)
    out.push(`  reasoning tokens: ${reportedOf(g.reasoningTokens, n, String)}; tokens written: ${reportedOf(g.writtenTokens, n, String)}`)
    out.push(`  tools: ${g.toolCalls} calls, ${g.toolErrors} failed, ${g.retries} made again word for word after failing`)
    if (g.cold + g.warm) out.push(`  start: ${g.cold} cold, ${g.warm} warm`)
    const blocking = g.findings.filter(f => f.kind in BLOCKERS), other = g.findings.filter(f => !(f.kind in BLOCKERS))
    out.push(`  BLOCKERS: ${blocking.length === 0 ? 'none found' : `${blocking.length}, whatever the speed`}`)
    for (const f of blocking) out.push(`    ${f.task} [${f.kind}: ${BLOCKERS[f.kind]}] ${f.what}`)
    for (const f of other) out.push(`    ${f.task} [${f.kind}] ${f.what}`)
    out.push(`  by family: ${g.families.map(f => `${f.family} ${f.passed}/${f.attempts}${f.unmeasured ? ` (${f.unmeasured} unmeasured)` : ''}`).join('; ')}`, '')
  }
  for (const p of card.pairs) {
    if (p.rows.length === 0 && p.otherAssessment.length === 0) continue
    const won = (w) => p.rows.filter(r => r.result === w).length
    out.push(`${nameOf(p.first)}  AGAINST  ${nameOf(p.second)}`)
    out.push(`  ${p.rows.length} task(s) in common, one observation each: the first better on ${won('first')}, the second on ${won('second')}, ${won('tie')} tied, ${won('not measured')} not measured`)
    for (const r of p.rows.filter(x => x.result !== 'tie')) out.push(`    ${r.task}: ${r.first.passed}/${r.first.of} against ${r.second.passed}/${r.second.of}`)
    if (p.otherAssessment.length) out.push(`  not compared, the fixture or the grader differs: ${p.otherAssessment.join(', ')}`)
    out.push('')
  }
  return out
}

export function main(argv, print = console.log) {
  const at = argv.indexOf('--minutes')
  const minutesFile = at === -1 ? null : argv[at + 1]
  const files = argv.filter((a, i) => !a.startsWith('--') && (at === -1 || i !== at + 1))
  if (files.length === 0 || (at !== -1 && !minutesFile)) { print('usage: node benchmark/personal/scorecard.mjs <attempts.jsonl>... [--minutes <minutes.csv>] [--json]'); return 2 }
  const rows = files.flatMap(f => readFileSync(f, 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l)))
  const card = scorecard(rows, minutesFile ? readMinutes(readFileSync(minutesFile, 'utf8')) : new Map())
  if (argv.includes('--json')) print(JSON.stringify(card, null, 2))
  else for (const line of lines(card)) print(line)
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exitCode = main(process.argv.slice(2))
