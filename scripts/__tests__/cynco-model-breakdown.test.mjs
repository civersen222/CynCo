// The ledger broken down by what served each mission (B2 of the ninety-day plan). Every row here is
// written by hand in the shape scripts/cynco-ledger.mjs writes; no model ran. The last block reads the
// committed ledger, so the report is held to the real rows too.
import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { breakdown, countsOf, identityOf, lines, main, matchedPairs, reconcile } from '../cynco-model-breakdown.mjs'
import { readLedger } from '../cynco-ledger-shards.mjs'
import { labelOf } from '../cynco-signal-validation.mjs'

let n = 0
/** A mission that landed, passed its check and whose own rules were swept clean, on a Qwen4 a descriptor names. */
const row = (over = {}) => ({
  schema: 1, missionId: `m-${++n}`, campaignId: null, briefFile: 'C:/tmp/brief-a.txt', cwd: 'C:/repo', dispatchedAt: '2026-12-10T10:00:00.000Z',
  durationS: 600, outcome: 'landed', exitReason: 'engine_closed_the_turn', verified: true, verify: { command: 'python -m pytest -q' },
  mutationSweep: { killed: 3, total: 3, survived: [] }, commitRange: { base: 'a'.repeat(40), head: 'b'.repeat(40) },
  model: 'qwen4-35b-a3b', llamaBuild: 'b12973', serving: serving(), ...over,
})
const serving = (over = {}) => ({ profile: 'qwen4', provider: 'llama-cpp', descriptor: 'qwen4-35b-a3b', weightsFile: 'Qwen4-Q4.gguf', buildFrom: 'descriptor', why: null, modelsSaid: ['qwen4-35b-a3b'], ...over })
const q38 = (over = {}) => row({ model: 'qwen3.8-27b', llamaBuild: 'b9529', serving: serving({ descriptor: 'qwen3.8-27b', weightsFile: 'Qwen3.8.gguf', modelsSaid: ['qwen3.8-27b'] }), ...over })
/** A row from before 2026-12-08: it has no model field at all. */
const legacy = (over = {}) => { const { model: _m, llamaBuild: _b, serving: _s, ...r } = row(over); return r }
const of = (b, kind) => b.unattributed.find(u => u.kind === kind)

const dirs = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
/** A ledger folder, one list of rows per shard. */
function ledger(...shards) {
  const d = mkdtempSync(join(tmpdir(), 'breakdown-')); dirs.push(d)
  shards.forEach((rows, i) => writeFileSync(join(d, i === 0 ? 'missions.jsonl' : `missions.000${i + 1}.jsonl`), rows.map(r => JSON.stringify(r) + '\n').join('')))
  return d
}
const run = (...argv) => { const out = []; const code = main(argv, l => out.push(l)); return { code, text: out.join('\n') } }

describe('whose mission it was', () => {
  it('two weights files under one model name are two groups', () => {
    const b = breakdown([row(), row(), row({ serving: serving({ weightsFile: 'Qwen4-Q6.gguf' }) })])
    expect(b.groups.map(g => [g.model, g.weightsFile, g.missions])).toEqual([['qwen4-35b-a3b', 'Qwen4-Q4.gguf', 2], ['qwen4-35b-a3b', 'Qwen4-Q6.gguf', 1]])
  })

  it('so are two builds, and one build read from two sources: a pinned build is an assumption', () => {
    const b = breakdown([row(), row({ llamaBuild: 'b13267' }), row({ serving: serving({ buildFrom: 'pinned' }) })])
    expect(b.groups).toHaveLength(3)
    const text = lines(b, null).join('\n')
    expect(text).toContain("llama.cpp b12973 (named by the model's descriptor)")
    expect(text).toContain('llama.cpp b12973 (the pinned one, assumed: the descriptor names none)')
  })

  it('what nobody recorded is said as missing, and no model is read out of a file name', () => {
    expect(identityOf(row({ llamaBuild: null, serving: null }))).toEqual({ kind: 'known', model: 'qwen4-35b-a3b', weightsFile: null, llamaBuild: null, buildFrom: null })
    expect(lines(breakdown([row({ llamaBuild: null, serving: null })]), null).join('\n')).toContain('qwen4-35b-a3b, weights file not named, a build nothing names')
    expect(identityOf(row({ model: null })).kind).toBe('unknown')
  })

  it('a row from before the fields, one with no name, one whose model changed and one given other weights: each apart, none in a model\'s group', () => {
    const b = breakdown([
      legacy(), row({ model: null, missionId: 'nameless' }),
      row({ missionId: 'switched', serving: serving({ modelsSaid: ['qwen4-35b-a3b', 'qwen3.8-27b'] }) }),
      row({ missionId: 'other-weights', serving: serving({ descriptor: 'qwen3.8-27b' }) }), row(),
    ])
    expect(b.groups).toHaveLength(1)
    expect(b.groups[0].missions).toBe(1)
    expect(b.unattributed.map(u => [u.kind, u.missions])).toEqual([['legacy', 1], ['unknown', 1], ['changed', 1], ['conflict', 1]])
    expect(of(b, 'changed').ids).toEqual(['switched: the model changed during the mission: qwen4-35b-a3b, then qwen3.8-27b'])
    expect(of(b, 'conflict').ids).toEqual(["other-weights: the weights were another model's than the name the engine said: said qwen4-35b-a3b, given qwen3.8-27b"])
  })

  it('a tag or other letters in the name are not other weights', () => {
    expect(identityOf(row({ model: 'Qwen4-35B-A3B:latest', serving: serving({ modelsSaid: ['Qwen4-35B-A3B:latest'] }) })).kind).toBe('known')
  })
})

describe('what is counted, and over what', () => {
  it('ending, check and acceptance are three questions, and an unmeasured mission is in no pass rate', () => {
    const c = countsOf([
      row(), // passes all three
      row({ mutationSweep: { killed: 2, total: 3, survived: ['r1'] } }), // checked, and a rule of its own brief survives
      row({ mutationSweep: null }), // checked, and nobody swept it
      row({ verified: null, mutationSweep: null }), // landed, and nothing measured it
      row({ verified: false }),
    ])
    expect(c).toMatchObject({ attempts: 5, landed: 5, check: { passed: 3, failed: 1, unmeasured: 1 }, accepted: { passed: 1, failed: 2, unmeasured: 2 } })
    const text = lines(breakdown([row({ verified: null, mutationSweep: null })]), null).join('\n')
    expect(text).toContain('check command passed: none to count it measured, 1 unmeasured; over every attempt 0 of 1 (0%)')
  })

  it('a mission that landed and then ran out of time is a timeout too', () => {
    const c = countsOf([row({ exitReason: 'timeout' }), row({ exitReason: 'timeout', outcome: 'timeout', verified: null }), row({ outcome: 'timeout', exitReason: undefined }), row()])
    expect(c).toMatchObject({ attempts: 4, timedOut: 3, timedOutAfterLanding: 1, landed: 2 })
  })

  it('a job that was never dispatched is no attempt and no failure', () => {
    const c = countsOf([row(), row({ exitReason: 'never_dispatched', outcome: 'timeout', verified: false })])
    expect(c).toMatchObject({ missions: 2, attempts: 1, neverDispatched: 1, timedOut: 0, check: { passed: 1, failed: 0, unmeasured: 0 } })
  })

  it('a pass on a derived sweep is told apart: no rule of the brief was tested', () => {
    const c = countsOf([row(), row({ mutationSweep: { kind: 'derived', killed: 1, total: 4, survived: ['a', 'b', 'c'] } })])
    expect(c.accepted).toEqual({ passed: 2, failed: 0, unmeasured: 0, passedOnDerivedSweep: 1 })
  })

  it('says how many briefs and campaigns the missions share', () => {
    expect(countsOf([row({ campaignId: 'c8' }), row({ campaignId: 'c8' }), row({ briefFile: 'C:/tmp/b.txt' })])).toMatchObject({ missions: 3, briefs: 2, campaigns: 1 })
  })

  it('no missions at all: zeros, and no share of nothing', () => {
    expect(countsOf([])).toMatchObject({ missions: 0, attempts: 0, check: { passed: 0, failed: 0, unmeasured: 0 }, briefs: 0 })
    expect(lines(breakdown([]), null).join('\n')).not.toMatch(/NaN|Infinity/)
  })
})

describe('one task given to two models', () => {
  it('is a pair when brief, base commit, folder and check are the same', () => {
    const a = row({ missionId: 'on-q4' }), b = q38({ missionId: 'on-q38', verified: false, durationS: 1200 })
    const pairs = matchedPairs([a, b, row({ briefFile: 'C:/tmp/other.txt' })])
    expect(pairs).toHaveLength(1)
    expect(pairs[0].missions.map(m => [m.missionId, m.identity.model, m.verified, m.accepted])).toEqual([['on-q4', 'qwen4-35b-a3b', true, true], ['on-q38', 'qwen3.8-27b', false, false]])
    const text = lines(breakdown([a, b]), null).join('\n')
    expect(text).toContain('brief-a.txt from aaaaaaaa')
    expect(text).toContain('1 task(s) is 1 observation(s), however many missions each holds.')
  })

  it.each([
    ['another base commit', { commitRange: { base: 'c'.repeat(40), head: 'd' } }],
    ['another check', { verify: { command: 'true' } }],
    ['another folder', { cwd: 'C:/elsewhere' }],
    ['no base recorded', { commitRange: undefined }],
    ['no check recorded', { verify: null }],
  ])('and is none with %s', (_what, over) => {
    expect(matchedPairs([row(), q38(over)])).toEqual([])
    expect(lines(breakdown([row(), q38(over)]), null).join('\n')).toContain('No two models were given the same task')
  })

  it('twice on one model is a repetition, and a model that changed under way is in no pair', () => {
    expect(matchedPairs([row(), row()])).toEqual([])
    expect(matchedPairs([row(), q38({ serving: serving({ descriptor: 'qwen3.8-27b', modelsSaid: ['qwen3.8-27b', 'qwen4-35b-a3b'] }) })])).toEqual([])
  })
})

describe('the totals', () => {
  it('a mission id met twice, across files, counts once and is named', () => {
    const first = row({ missionId: 'twice' }), again = q38({ missionId: 'twice', verified: false })
    const r = run('--dir', ledger([first, legacy()], [again, row()]))
    expect(r.code).toBe(0)
    expect(r.text).toContain('Reconciled: 4 ledger line(s) in 2 file(s), 4 row(s) read, 3 mission(s) grouped, 1 duplicate id(s).')
    expect(r.text).toContain('Counted once, the first row standing: twice')
    expect(r.text).not.toContain('qwen3.8-27b')
  })

  it('counts a line with no end and no line for an empty one', () => {
    const dir = ledger([row(), row()])
    writeFileSync(join(dir, 'missions.0002.jsonl'), `\n${JSON.stringify(row())}\n\n${JSON.stringify(row())}`)
    expect(reconcile(breakdown(readLedger(dir)), dir)).toMatchObject({ ok: true, lines: 4, rows: 4 })
  })

  it('a breakdown that lost a row does not reconcile', () => {
    const dir = ledger([row(), row()])
    expect(reconcile(breakdown(readLedger(dir)), dir).ok).toBe(true)
    const short = reconcile(breakdown(readLedger(dir).slice(1)), dir)
    expect(short).toMatchObject({ ok: false, lines: 2, rows: 1 })
    expect(lines(breakdown([]), short).join('\n')).toContain('DOES NOT RECONCILE (use no figure below)')
  })

  it('--since keeps the missions from that day on, and still reconciles the whole ledger', () => {
    const dir = ledger([row({ dispatchedAt: '2026-12-09T23:59:59.000Z' }), row({ dispatchedAt: '2026-12-10T00:00:00.000Z' })])
    const b = JSON.parse(run('--dir', dir, '--since', '2026-12-10', '--json').text)
    expect(b.total.missions).toBe(1)
    expect(b.reconciled).toMatchObject({ ok: true, rows: 2 })
    expect(run('--dir', dir, '--since', 'yesterday').code).toBe(2)
  })

  it('a folder with no ledger is said, with exit 2', () => {
    expect(run('--dir', ledger())).toEqual({ code: 2, text: expect.stringContaining('no ledger rows') })
  })
})

describe('the committed ledger', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'benchmark', 'cynco-ledger')
  const state = () => readdirSync(dir).map(f => { const { size, mtimeMs } = statSync(join(dir, f)); return [f, size, mtimeMs] })

  it('has every row the ledger holds, by its own label, and writes nothing', () => {
    const before = state()
    // The ledger is some 170 MB: it is parsed once here, and `reconcile` counts its lines once. `main` on top of
    // that read it six times over and passed the 5 s of a test on CI (2026-12-19); it is driven on small ledgers above.
    const rows = readLedger(dir)
    const b = breakdown(rows)
    expect(reconcile(b, dir)).toMatchObject({ ok: true, rows: rows.length, lines: rows.length })
    expect(b.total.missions + b.duplicates.length).toBe(rows.length)
    // The same verdicts as the ledger's own label, over the same rows.
    expect(b.total.accepted.passed).toBe(rows.filter(r => labelOf(r) === true).length)
    expect(b.total.check.passed).toBe(rows.filter(r => r.verified === true).length)
    expect(state()).toEqual(before)
  })
})
