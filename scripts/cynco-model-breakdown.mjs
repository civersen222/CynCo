// scripts/cynco-model-breakdown.mjs: the mission ledger, broken down by what served each mission.
//
//   node scripts/cynco-model-breakdown.mjs [--json] [--since YYYY-MM-DD] [--dir <ledger folder>]
//
// B2 of the ninety-day plan, beside the pooled scoreboard (scripts/cynco-scoreboard.mjs), which it
// does not touch. It reads the ledger and writes nothing. Definitions:
// benchmark/cynco-ledger/README.md, "Comparing two models on one brief".
//
// It describes; it does not compare. Missions of one brief or one campaign share a problem, and two
// groups here were as a rule given different briefs, so a higher share in one is no statement about
// its model. Only a matched pair (one brief, one base commit, one check, two models) puts two models
// on one task, and a pair is one observation.
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readShard, shardPaths } from './cynco-ledger-shards.mjs'
import { labelOf } from './cynco-signal-validation.mjs'

const said = (v) => typeof v === 'string' && v !== ''
/** A model's folder name: without an Ollama-style tag, in any letters (as scripts/cynco-serving.mjs). */
const folderName = (model) => model.split(':')[0].toLowerCase()

/** The kinds of row no model can be credited with, in the order they are asked about. */
export const UNATTRIBUTED = Object.freeze({
  legacy: 'written before rows named a model (2026-12-08)',
  unknown: 'the engine never named its model',
  changed: 'the model changed during the mission',
  conflict: 'the weights were another model\'s than the name the engine said',
})

/**
 * What served a mission, as its row says: `{ kind: 'known', model, weightsFile, llamaBuild, buildFrom }`, or
 * a kind of UNATTRIBUTED with `why`. Nothing is inferred: not the model from a file name, and not a
 * build nobody named. `buildFrom` keeps the source beside the build, because a descriptor's build is
 * the driver's reading of a file and no word of the binary that ran.
 */
export function identityOf(row) {
  if (!('model' in row)) return { kind: 'legacy', why: UNATTRIBUTED.legacy }
  if (!said(row.model)) return { kind: 'unknown', why: UNATTRIBUTED.unknown }
  const s = row.serving ?? null
  const names = (s?.modelsSaid ?? []).filter(said)
  if (new Set([row.model, ...names]).size > 1) return { kind: 'changed', why: `${UNATTRIBUTED.changed}: ${[...new Set([row.model, ...names])].join(', then ')}` }
  if (said(s?.descriptor) && folderName(row.model) !== folderName(s.descriptor)) return { kind: 'conflict', why: `${UNATTRIBUTED.conflict}: said ${row.model}, given ${s.descriptor}` }
  return { kind: 'known', model: row.model, weightsFile: s?.weightsFile ?? null, llamaBuild: row.llamaBuild ?? null, buildFrom: s?.buildFrom ?? null }
}

const keyOf = (id) => JSON.stringify(id.kind === 'known' ? ['known', id.model, id.weightsFile, id.llamaBuild, id.buildFrom] : [id.kind])
const count = (rows, test) => rows.filter(test).length

/**
 * The counts of one set of missions. Every share has its denominator beside it, and what could not be
 * measured is a count of its own, never a failure. Three separate questions: how the mission ended, what
 * its check command said (`verified`, structural), and whether the delivery stood (`labelOf`, the
 * ledger's one behavioural label).
 */
export function countsOf(rows) {
  const ran = rows.filter(r => r.exitReason !== 'never_dispatched')
  const check = (v) => count(ran, r => r.verified === v)
  const label = (v) => count(ran, r => labelOf(r) === v)
  const derived = (r) => r.mutationSweep?.kind === 'derived' || r.mutationSweep?.kind === 'derived-full'
  return {
    missions: rows.length,
    neverDispatched: rows.length - ran.length,
    attempts: ran.length,
    // A mission can land a commit and still run out of time; `outcome` alone says "landed" for it.
    timedOut: count(ran, r => r.exitReason === 'timeout' || r.outcome === 'timeout'),
    timedOutAfterLanding: count(ran, r => r.exitReason === 'timeout' && r.outcome === 'landed'),
    landed: count(ran, r => r.outcome === 'landed'),
    check: { passed: check(true), failed: check(false), unmeasured: ran.length - check(true) - check(false) },
    accepted: {
      passed: label(true), failed: label(false), unmeasured: label(null),
      // A derived sweep's survivors fail nobody, so such a pass says landed and checked, and no more.
      passedOnDerivedSweep: count(ran, r => labelOf(r) === true && derived(r)),
    },
    // What the missions share, so that their number is not read as a number of independent trials.
    briefs: new Set(rows.map(r => r.briefFile)).size,
    campaigns: new Set(rows.map(r => r.campaignId).filter(said)).size,
  }
}

/**
 * The missions two models were both given: one brief, one base commit, one working folder, one check.
 * The brief is known by its file name only, since no row holds its text.
 */
export function matchedPairs(rows) {
  const byTask = new Map()
  for (const row of rows) {
    const id = identityOf(row)
    const base = row.commitRange?.base
    if (id.kind !== 'known' || !said(base) || !said(row.briefFile) || !said(row.verify?.command)) continue
    const task = JSON.stringify([row.briefFile, row.cwd ?? null, base, row.verify.command])
    byTask.set(task, [...(byTask.get(task) ?? []), { row, key: keyOf(id) }])
  }
  return [...byTask.values()].filter(m => new Set(m.map(x => x.key)).size > 1).map(m => ({
    brief: basename(m[0].row.briefFile.replace(/\\/g, '/')), base: m[0].row.commitRange.base,
    missions: m.map(({ row }) => ({ missionId: row.missionId, identity: identityOf(row), outcome: row.outcome, verified: row.verified ?? null, accepted: labelOf(row), durationS: row.durationS ?? null })),
  }))
}

/**
 * The whole breakdown of `rows`. A mission id met again is not a second mission: the first row counts, as
 * on the scoreboard, and every later one is listed. `groups` holds the known identities, `unattributed`
 * the rest; their missions and the duplicates add up to the rows handed in.
 */
export function breakdown(rows) {
  const seen = new Set(), duplicates = [], counted = []
  for (const r of rows) {
    if (said(r.missionId) && seen.has(r.missionId)) { duplicates.push(r.missionId); continue }
    if (said(r.missionId)) seen.add(r.missionId)
    counted.push(r)
  }
  const sets = new Map()
  for (const r of counted) {
    const id = identityOf(r), k = keyOf(id)
    if (!sets.has(k)) sets.set(k, { id, rows: [] })
    sets.get(k).rows.push(r)
  }
  const all = [...sets.values()]
  const groups = all.filter(g => g.id.kind === 'known').map(g => ({ ...g.id, ...countsOf(g.rows) }))
    .sort((a, b) => b.missions - a.missions || a.model.localeCompare(b.model))
  const unattributed = Object.keys(UNATTRIBUTED).map((kind) => {
    const g = all.find(x => x.id.kind === kind)
    return { kind, reason: UNATTRIBUTED[kind], ...countsOf(g?.rows ?? []), ids: kind === 'legacy' ? [] : (g?.rows ?? []).map(r => `${r.missionId}: ${identityOf(r).why}`) }
  })
  const pairs = matchedPairs(counted)
  return { rows: rows.length, duplicates, groups, unattributed, pairs, total: countsOf(counted) }
}

/** The non-empty lines of a file, counted in its bytes: the ledger is some 170 MB, and nothing here needs it as text. */
function lineCount(path) {
  const bytes = readFileSync(path)
  let lines = 0
  for (let from = 0; from < bytes.length;) {
    const at = bytes.indexOf(10, from), end = at === -1 ? bytes.length : at
    if (end > from) lines++
    from = end + 1
  }
  return lines
}

/**
 * Held against the ledger itself: the non-empty lines of the shard files, counted without parsing, are
 * the rows read, and the rows read are the missions grouped and the duplicates. A false here is a defect
 * of this report or a damaged ledger, and no figure below it is to be used.
 */
export function reconcile(b, dir) {
  const shards = shardPaths(dir).map(p => ({ file: basename(p), lines: lineCount(p) }))
  const lines = shards.reduce((n, s) => n + s.lines, 0)
  const grouped = [...b.groups, ...b.unattributed].reduce((n, g) => n + g.missions, 0)
  return { shards, lines, rows: b.rows, grouped, duplicates: b.duplicates.length, ok: lines === b.rows && grouped + b.duplicates.length === b.rows }
}

const of = (n, d) => (d === 0 ? 'none to count' : `${n} of ${d} (${Math.round((100 * n) / d)}%)`)
const spoken = (c) => [
  `  ${c.attempts} attempt(s) of ${c.briefs} brief(s)${c.campaigns ? ` in ${c.campaigns} campaign(s)` : ''}${c.neverDispatched ? `; ${c.neverDispatched} more never dispatched` : ''}`,
  `  landed a commit: ${of(c.landed, c.attempts)}; ran out of time: ${of(c.timedOut, c.attempts)}${c.timedOutAfterLanding ? `, ${c.timedOutAfterLanding} of them after landing` : ''}`,
  `  check command passed: ${of(c.check.passed, c.check.passed + c.check.failed)} it measured, ${c.check.unmeasured} unmeasured; over every attempt ${of(c.check.passed, c.attempts)}`,
  `  accepted (the behavioural label): ${of(c.accepted.passed, c.accepted.passed + c.accepted.failed)} labelled${c.accepted.passedOnDerivedSweep ? `, ${c.accepted.passedOnDerivedSweep} of them on a derived sweep, which tests the tests and no rule of the brief` : ''}; ${c.accepted.unmeasured} unlabelled`,
]
const buildText = (g) => (g.llamaBuild === null ? 'a build nothing names' : `llama.cpp ${g.llamaBuild} (${g.buildFrom === 'descriptor' ? 'named by the model\'s descriptor' : g.buildFrom === 'pinned' ? 'the pinned one, assumed: the descriptor names none' : 'source not recorded'})`)
const nameOf = (g) => `${g.model}, ${g.weightsFile ?? 'weights file not named'}, ${buildText(g)}`
const verdict = (v, yes, no) => (v === null ? 'unmeasured' : v ? yes : no)

/** The report as text. */
export function lines(b, r, { since = null } = {}) {
  const out = [`Missions by what served them${since ? `, dispatched since ${since}` : ''}`, '']
  if (r) out.push(`${r.ok ? 'Reconciled' : 'DOES NOT RECONCILE (use no figure below)'}: ${r.lines} ledger line(s) in ${r.shards.length} file(s), ${r.rows} row(s) read, ${r.grouped} mission(s) grouped, ${r.duplicates} duplicate id(s).`, '')
  if (b.duplicates.length) out.push(`Counted once, the first row standing: ${b.duplicates.join(', ')}`, '')
  if (b.groups.length === 0) out.push('No row names the model that served it.', '')
  for (const g of b.groups) out.push(nameOf(g), ...spoken(g), '')
  for (const u of b.unattributed) if (u.missions > 0) out.push(`Credited to no model: ${u.reason}`, ...spoken(u), ...u.ids.map(i => `    ${i}`), '')
  out.push(`All ${b.total.missions} mission(s)`, ...spoken(b.total), '')
  if (b.pairs.length === 0) out.push('No two models were given the same task (one brief, one base commit, one folder, one check), so nothing here compares two models. The groups differ in their briefs as well as in their models.')
  else {
    out.push('The same task given to more than one identity (the brief known by its file name only):')
    for (const p of b.pairs) {
      out.push(`  ${p.brief} from ${p.base.slice(0, 8)}`)
      for (const m of p.missions) out.push(`    ${nameOf(m.identity)}: ${m.outcome}, check ${verdict(m.verified, 'passed', 'failed')}, ${verdict(m.accepted, 'accepted', 'not accepted')}${m.durationS === null ? '' : `, ${Math.round(m.durationS / 60)} min`}`)
    }
    out.push(`${b.pairs.length} task(s) is ${b.pairs.length} observation(s), however many missions each holds.`)
  }
  return out
}

export function main(argv, print = console.log) {
  const arg = (name) => { const i = argv.indexOf(name); return i === -1 ? null : argv[i + 1] ?? '' }
  const dir = arg('--dir') ?? undefined, since = arg('--since')
  if (since !== null && !/^\d{4}-\d{2}-\d{2}$/.test(since)) { print('--since takes a date: YYYY-MM-DD'); return 2 }
  const rows = shardPaths(dir).flatMap(readShard)
  if (rows.length === 0) { print(`no ledger rows${dir ? ` in ${dir}` : ''}`); return 2 }
  const whole = breakdown(rows)
  const check = reconcile(whole, dir)
  const b = since === null ? whole : breakdown(rows.filter(r => String(r.dispatchedAt ?? '') >= since))
  if (argv.includes('--json')) print(JSON.stringify({ since, reconciled: check, ...b }, null, 2))
  else for (const line of lines(b, check, { since })) print(line)
  return check.ok ? 0 : 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exitCode = main(process.argv.slice(2))
