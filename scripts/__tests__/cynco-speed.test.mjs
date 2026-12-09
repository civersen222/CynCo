import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cyncoHome } from '../../engine/paths.js'
import {
  DEFAULT_CAPABILITY, DEFAULT_LEDGER, DEFAULT_POTENTIALITY, DEFAULT_SINCE,
  formatReport, gapEvidence, joinMissions, liveDatabaseRefusal, logNameOf, longGaps, main,
  openTurns, parseArgs, readLedger, speedReport, sqlTime, traceGap,
} from '../cynco-speed.mjs'

/**
 * scripts/cynco-speed.mjs (F300): generating's indices, the six channel loads of the pair agent
 * and generating, and the long gaps between turns, from a copy of the governance database and the
 * ledger, read-only.
 *
 * The rows are recorded ones: engine/__tests__/fixtures/generating-pair-recorded.json was cut from
 * a copy of the governance database and from the ledger (its `_about` says how). This file puts
 * them back into a database and a ledger folder of its own, in the shapes the engine writes.
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const recorded = JSON.parse(readFileSync(join(HERE, '..', '..', 'engine', '__tests__', 'fixtures', 'generating-pair-recorded.json'), 'utf8'))

const COLUMNS = `id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, turn INTEGER NOT NULL,
  tool_error_rate REAL NOT NULL, context_utilization REAL NOT NULL, stuck_turns INTEGER NOT NULL,
  token_efficiency REAL NOT NULL, s4_composite REAL NOT NULL, created_at TEXT NOT NULL,
  prefill_tokens INTEGER, cached_tokens INTEGER, decode_tokens INTEGER, prefill_ms REAL, decode_ms REAL,
  wall_ms REAL, slot INTEGER, cost_source TEXT`

/** A governance database holding the given sessions' rows. `draft` false makes one from before F270. */
function makeDatabase(path, sessions, { draft = true } = {}) {
  const db = new Database(path)
  db.exec(`CREATE TABLE measurements (${COLUMNS}${draft ? ', draft_tokens INTEGER, draft_accepted_tokens INTEGER' : ''})`)
  const insert = db.prepare(`INSERT INTO measurements (session_id, turn, tool_error_rate, context_utilization, stuck_turns, token_efficiency, s4_composite, created_at,
    prefill_tokens, cached_tokens, decode_tokens, prefill_ms, decode_ms, wall_ms, slot, cost_source) VALUES (?, ?, 0, 0, 0, 1, 5, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  for (const s of sessions) {
    for (const t of s.turns) {
      const c = t.cost
      insert.run(s.sessionId, t.turn, t.createdAt, c.prefillTokens, c.cachedTokens, c.decodeTokens, c.prefillMs, c.decodeMs, c.wallMs, c.slot, c.source)
    }
  }
  db.close()
}

/** The whole mission of the fixture, as its ledger row. */
const missionRow = {
  schema: 1, missionId: recorded.mission.missionId, dispatchedAt: recorded.mission.dispatchedAt, durationS: recorded.mission.durationS,
  engineError: recorded.mission.engineError, tokenStats: recorded.mission.tokenStats,
  turns: recorded.mission.turns.map(t => ({ t: t.t, stuckTurns: t.stuckTurns })),
  controlSignals: recorded.mission.turns.map(t => ({ t: t.t, temperatureAdjust: t.temperatureAdjust })),
}
/**
 * Turns 128 to 143 of mission t5-wave2c, with its six long gaps, presented as a mission of its own:
 * the dispatch time is made up (ten seconds before its first turn), the turn times are recorded.
 */
const stretch = recorded.gaps
const stretchRow = {
  schema: 1, missionId: 't5-wave2c-stretch-1794689433116',
  dispatchedAt: new Date(stretch.turns[0].t - 10_000).toISOString(),
  durationS: Math.ceil((stretch.turns.at(-1).t - stretch.turns[0].t) / 1000) + 30,
  engineError: null, turns: stretch.turns.map(t => ({ t: t.t, stuckTurns: 0 })), controlSignals: [],
}

const sum = xs => xs.reduce((a, b) => a + b, 0)
const speedOf = turns => sum(turns.map(t => t.cost.decodeTokens)) / (sum(turns.map(t => t.cost.decodeMs)) / 1000)

let dir, dbPath, ledgerDir
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cynco-speed-'))
  dbPath = join(dir, 'governance-copy.db')
  ledgerDir = join(dir, 'ledger')
  mkdirSync(ledgerDir)
  makeDatabase(dbPath, [recorded.mission, recorded.chat, { sessionId: stretch.sessionId, turns: stretch.turns }])
  // Two ledger files, as the real ledger has, and a line that is not JSON.
  writeFileSync(join(ledgerDir, 'missions.jsonl'), `${JSON.stringify({ schema: 1, missionId: 'old-1', dispatchedAt: '2026-08-01T00:00:00.000Z', durationS: 60, turns: [] })}\nnot json\n`)
  writeFileSync(join(ledgerDir, 'missions.0002.jsonl'), `${JSON.stringify(missionRow)}\n${JSON.stringify(stretchRow)}\n`)
  writeFileSync(join(ledgerDir, 'README.md'), 'not a ledger file\n')
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const reportOf = (extra = {}) => {
  const turns = openTurns(dbPath)
  try { return speedReport({ ledger: readLedger(ledgerDir), turns, since: DEFAULT_SINCE, capability: null, potentiality: null, ...extra }) } finally { turns.close() }
}

describe('parseArgs', () => {
  it('takes the database and keeps the documented defaults', () => {
    expect(parseArgs(['--db', 'x.db'])).toEqual({ db: 'x.db', ledger: DEFAULT_LEDGER, since: DEFAULT_SINCE, capability: null, potentiality: null, sensed: [], sessions: false, gaps: false, logs: null, json: false })
  })

  it('takes every option', () => {
    const o = parseArgs(['--db', 'x.db', '--ledger', 'L', '--since', '2026-12-01', '--capability', '250', '--potentiality', '300', '--sensed', 'a', '--sensed', 'b', '--sessions', '--gaps', '--logs', 'D', '--json'])
    expect(o).toEqual({ db: 'x.db', ledger: 'L', since: '2026-12-01', capability: 250, potentiality: 300, sensed: ['a', 'b'], sessions: true, gaps: true, logs: 'D', json: true })
  })

  it('refuses a command line it cannot read, in a sentence', () => {
    expect(parseArgs([]).error).toMatch(/--db is required/)
    expect(parseArgs(['--db']).error).toMatch(/--db needs a value/)
    expect(parseArgs(['--db', 'x', '--since', 'soon']).error).toMatch(/not a date/)
    expect(parseArgs(['--db', 'x', '--capability', '0']).error).toMatch(/above zero/)
    expect(parseArgs(['--db', 'x', '--capability', 'fast']).error).toMatch(/above zero/)
    expect(parseArgs(['--db', 'x', '--logs', 'D']).error).toMatch(/only with --gaps/)
    expect(parseArgs(['--db', 'x', '--write']).error).toMatch(/unknown argument --write/)
  })
})

describe('the live database is never opened', () => {
  it('refuses the governance database of the CynCo home by name', () => {
    const live = join(cyncoHome(), 'governance', 'governance.db')
    expect(liveDatabaseRefusal(live)).toMatch(/is the live governance database/)
    expect(liveDatabaseRefusal(join(cyncoHome(), 'governance', '..', 'governance', 'governance.db'))).toMatch(/live governance database/)
    expect(liveDatabaseRefusal(dbPath)).toBeNull()
  })

  it('exits 2 on it without reading anything', () => {
    const err = []
    const code = main(['--db', join(cyncoHome(), 'governance', 'governance.db'), '--ledger', ledgerDir], () => { throw new Error('printed a report') }, l => err.push(l))
    expect(code).toBe(2)
    expect(err.join('\n')).toMatch(/refused: .*Copy governance\.db with its -wal and -shm files/)
  })
})

describe('the two records', () => {
  it('reads every missions file of the ledger and counts a line it cannot parse', () => {
    const ledger = readLedger(ledgerDir)
    expect(ledger.rows.map(r => r.missionId)).toEqual([missionRow.missionId, stretchRow.missionId, 'old-1'])
    expect(ledger.unreadable).toBe(1)
  })

  it('joins a mission to the session whose rows number as many as its turns', () => {
    const turns = openTurns(dbPath)
    const [m, s] = joinMissions([missionRow, stretchRow], turns)
    turns.close()
    expect(m).toMatchObject({ sessionId: recorded.mission.sessionId, exact: true, why: null })
    expect(m.calls).toHaveLength(39)
    expect(s).toMatchObject({ sessionId: stretch.sessionId, exact: true })
    expect(s.calls.map(c => c.turn)).toEqual(stretch.turns.map(t => t.turn))
  })

  it('takes the session with as many rows as the mission has turns, not the busiest one in its window', () => {
    // Another engine wrote during the mission: a session with more rows and one with fewer, both
    // inside its window. The rows are recorded ones; their placement in this window is made up.
    const crowded = join(dir, 'crowded.db')
    const at = recorded.mission.turns.map(t => t.createdAt)
    const busier = { sessionId: 'session-busier', turns: [...recorded.mission.turns, ...recorded.chat.turns].map((t, i) => ({ ...t, turn: i + 1, createdAt: at[i % at.length] })) }
    const quieter = { sessionId: 'session-quieter', turns: recorded.chat.turns.slice(0, 10).map((t, i) => ({ ...t, turn: i + 1, createdAt: at[i] })) }
    makeDatabase(crowded, [busier, recorded.mission, quieter])
    const turns = openTurns(crowded)
    const [m] = joinMissions([missionRow], turns)
    turns.close()
    expect(m).toMatchObject({ sessionId: recorded.mission.sessionId, exact: true })
  })

  it('says so when a mission has no rows, or not as many as its turns, and does not throw', () => {
    const turns = openTurns(dbPath)
    const nowhere = { missionId: 'nowhere-1', dispatchedAt: '2026-11-20T00:00:00.000Z', durationS: 600, turns: [{ t: 1 }] }
    const short = { ...missionRow, missionId: 'short-1', turns: missionRow.turns.slice(0, 30) }
    const undated = { missionId: 'undated-1', turns: [] }
    const [a, b, c] = joinMissions([nowhere, short, undated], turns)
    turns.close()
    expect(a).toMatchObject({ sessionId: null, exact: false, calls: [] })
    expect(a.why).toMatch(/no database rows/)
    expect(b).toMatchObject({ sessionId: recorded.mission.sessionId, exact: false })
    expect(b.why).toMatch(/30 turns and the session 39 rows/)
    expect(c.why).toMatch(/no dispatch time or no duration/)
  })

  it('reads a database from before the guess-ahead columns, with null where they would be', () => {
    const old = join(dir, 'old.db')
    makeDatabase(old, [recorded.mission], { draft: false })
    const turns = openTurns(old)
    const calls = turns.callsOf(recorded.mission.sessionId)
    turns.close()
    expect(calls).toHaveLength(39)
    expect(calls[0]).toMatchObject({ draftTokens: null, draftAcceptedTokens: null, decodeTokens: recorded.mission.turns[0].cost.decodeTokens })
  })

  it('refuses a database with no cost columns in a sentence', () => {
    const bare = join(dir, 'bare.db')
    const db = new Database(bare)
    db.exec('CREATE TABLE measurements (id INTEGER PRIMARY KEY, session_id TEXT, turn INTEGER, created_at TEXT)')
    db.close()
    expect(() => openTurns(bare)).toThrow(/no cost columns/)
  })

  it('writes SQLite times as the database does: UTC, to the second', () => {
    expect(sqlTime(Date.parse('2026-11-13T19:06:39.340Z'))).toBe('2026-11-13 19:06:39')
  })
})

describe('the report from recorded data', () => {
  it('measures the actuality as tokens over writing time, across the joined missions', () => {
    const r = reportOf()
    const all = [...recorded.mission.turns, ...stretch.turns]
    expect(r.ledger).toMatchObject({ rows: 3, unreadable: 1, missions: 2, turns: 55 })
    expect(r.joined).toBe(2)
    expect(r.measuredCalls).toBe(55)
    expect(r.tokensWritten).toBe(sum(all.map(t => t.cost.decodeTokens)))
    expect(r.indices.actuality).toBeCloseTo(speedOf(all), 6)
  })

  it('holds it against the stated capability and potentiality, and says they are stated', () => {
    const i = reportOf().indices
    expect(i.capability).toBe(DEFAULT_CAPABILITY.tokPerSec)
    expect(i.potentiality).toBe(DEFAULT_POTENTIALITY.tokPerSec)
    expect(i.productivity).toBeCloseTo(i.actuality / 119.6, 9)
    expect(i.latency).toBeCloseTo(119.6 / 262, 9)
    expect(i.performance).toBeCloseTo(i.actuality / 262, 9)
    expect(i.capabilitySource).toMatch(/^stated/)
    expect(i.potentialitySource).toMatch(/placeholder/)
  })

  it('gives no index, and the reason, for a capability below the actuality', () => {
    const i = reportOf({ capability: 50 }).indices
    expect(i.productivity).toBeNull()
    expect(i.note).toMatch(/cannot exceed capability/)
    expect(i.capabilitySource).toBe('stated on the command line')
    expect(formatReport(reportOf({ capability: 50 })).join('\n')).toMatch(/no index: .*another model or build/)
  })

  it('accounts for the time between each dispatch and the last turn', () => {
    const t = reportOf().time
    const all = [...recorded.mission.turns, ...stretch.turns]
    const loop = (recorded.mission.turns.at(-1).t - Date.parse(recorded.mission.dispatchedAt)) + (stretch.turns.at(-1).t - Date.parse(stretchRow.dispatchedAt))
    expect(t.loopMs).toBe(loop)
    expect(t.writingMs).toBeCloseTo(sum(all.map(x => x.cost.decodeMs)), 3)
    expect(t.readingMs).toBeCloseTo(sum(all.map(x => x.cost.prefillMs)), 3)
    expect(t.callMs).toBe(sum(all.map(x => x.cost.wallMs)))
    expect(t.outsideModelMs).toBe(loop - sum(all.map(x => x.cost.wallMs)))
    expect(t.afterLastTurnMs).toBe((recorded.mission.durationS + stretchRow.durationS) * 1000 - loop)
    expect(t.gaps.count).toBe(6)
    expect(t.gaps.over).toBe(0)
    expect(t.cacheReuse).toBeGreaterThan(0.9)
  })

  it('loads the six channels: zero where nothing carries, null where nothing measured a capacity', () => {
    const c = reportOf().channels
    expect(c.pair).toBe('agent/generating')
    expect(c.calls).toBe(55)
    expect(c.S2Coordination).toMatchObject({ load: 0, carrier: null })
    expect(c.S3StarAudit).toMatchObject({ load: 0, carrier: null })
    // The mission's calls say what went down (the ledger's temperature moves); the stretch has no control signals, so its calls sent none.
    const moved = recorded.mission.turns.filter(t => (t.temperatureAdjust ?? 0) !== 0).length
    expect(moved).toBeGreaterThan(0)
    expect(c.S3Command.load).toBeCloseTo(moved / 55, 9)
    expect(c.S1UpwardVariety.capacity).toBeNull()
    expect(c.S1UpwardVariety.overloaded).toBeNull()
    expect(c.AlgedonicAlerts.load).toBe(0)
  })

  it('reads the upward channel overloaded once a session with per-token probabilities is named', () => {
    const r = reportOf({ sensedSessions: [recorded.chat.sessionId] })
    const up = r.channels.S1UpwardVariety
    expect(r.sensed).toEqual({ sessions: [recorded.chat.sessionId], calls: 26 })
    expect(up.parts.sensedTokPerSec).toBeCloseTo(speedOf(recorded.chat.turns), 6)
    expect(up.overloaded).toBe(true)
    expect(up.utilization).toBeGreaterThan(2)
    // The loads stay the missions': the chat's calls add a speed, not calls.
    expect(r.channels.calls).toBe(55)
    expect(formatReport(r).join('\n')).toMatch(/S1UpwardVariety .*OVERLOADED/)
  })

  it('counts a stream stall and an engine error as pain from generating', () => {
    const turns = openTurns(dbPath)
    const hurt = { ...missionRow, stalls: { reprompts: 1, events: [{ phase: 'idle', silentMs: 600000 }] }, engineError: 'stream stalled' }
    const r = speedReport({ ledger: { rows: [hurt], unreadable: 0 }, turns, since: DEFAULT_SINCE, capability: null, potentiality: null })
    turns.close()
    expect(r.channels.AlgedonicAlerts.load).toBeCloseTo(2 / 39, 9)
  })

  it('reports nothing to report, in words, when no mission since the date is in both records', () => {
    const lines = formatReport(reportOf({ since: '2027-01-01' }))
    expect(lines.join('\n')).toMatch(/there is nothing to report/)
  })

  it('lists the sessions since the date with their speeds, naming a mission\'s own', () => {
    const s = reportOf({ wantSessions: true }).sessions
    expect(s.map(x => x.sessionId)).toEqual([recorded.chat.sessionId, recorded.mission.sessionId, stretch.sessionId])
    expect(s[0]).toMatchObject({ calls: 26, missionId: null })
    expect(s[0].tokPerSec).toBeCloseTo(34.7, 1)
    expect(s[1]).toMatchObject({ calls: 39, missionId: missionRow.missionId })
    expect(s[1].tokPerSec).toBeCloseTo(92.8, 1)
  })
})

describe('long gaps between two turns', () => {
  it('finds the six recorded gaps of the stretch, each closed by the turn the ledger names', () => {
    const gaps = longGaps(stretchRow)
    // Turns 132, 133, 134, 137, 139 and 142 of the mission: the 5th, 6th, 7th, 10th, 12th and 15th of the stretch.
    expect(gaps.map(g => g.turn)).toEqual([5, 6, 7, 10, 12, 15])
    expect(gaps.map(g => Math.round(g.ms / 60_000))).toEqual([20, 10, 10, 7, 7, 9])
    expect(gaps.every(g => !g.over)).toBe(true)
    expect(longGaps(missionRow)).toEqual([])
  })

  it('counts the first gap from the dispatch, and marks one above thirty minutes', () => {
    const m = { missionId: 'm', dispatchedAt: '2026-11-14T00:00:00.000Z', turns: [{ t: Date.parse('2026-11-14T00:06:00.000Z') }, { t: Date.parse('2026-11-14T00:07:00.000Z') }, { t: Date.parse('2026-11-14T00:52:00.000Z') }] }
    expect(longGaps(m).map(g => [g.turn, g.ms / 60_000, g.over])).toEqual([[1, 6, false], [3, 45, true]])
  })

  it('traces a gap to the database row of the call that closed it', () => {
    const r = reportOf({ wantGaps: true })
    expect(r.gapList).toHaveLength(6)
    const first = r.gapList[0]
    const closing = stretch.turns[4]
    expect(first).toMatchObject({ sessionId: stretch.sessionId, turn: 5 })
    expect(first.row).toMatchObject({ turn: 132, wallMs: closing.cost.wallMs, decodeTokens: closing.cost.decodeTokens })
    // The two records agree on the turn to the second.
    expect(Math.abs(first.driftS)).toBeLessThanOrEqual(1)
    // The call that closed twenty minutes took under two seconds: the time is outside the model.
    expect(first.modelMs).toBe(1928)
    expect(first.outsideMs).toBe(first.ms - 1928)
    expect(first.outsideMs / first.ms).toBeGreaterThan(0.99)
  })

  it('gives a gap no row, and the reason, when the mission did not join turn for turn', () => {
    const turns = openTurns(dbPath)
    const [inexact] = joinMissions([{ ...stretchRow, turns: stretchRow.turns.slice(0, 15) }], turns)
    turns.close()
    const traced = traceGap(longGaps(stretchRow)[0], inexact)
    expect(traced.row).toBeNull()
    expect(traced.outsideMs).toBeNull()
    expect(traced.why).toMatch(/15 turns and the session 16 rows/)
  })
})

describe('what the engine log shows in a gap', () => {
  // Lines in the engine log's own shapes (C:\tmp\engine_t5-wave2c-brief.log, 2026-11-14); the text is written for the test.
  const stop = '[loop] message_stop, deltas=105+20r, decode=105, 77.7 tok/s, stop=tool_use, elapsed=1.9s, forced=no'
  const quick = [stop, '[loop] Tool calls: Read', '[loop] Executing tool: Read', '[loop] Tool result: Read isError=false']
  const slow = [stop, '[loop] Tool calls: Bash', '[loop] Executing tool: Bash',
    '[loop] Tool error: Bash class=counted command=cd C:\\repo; npm test :: Error: command timeout after 1200000ms.',
    '[loop] Tool result: Bash isError=true']
  const logOf = n => { const lines = []; for (let i = 0; i < n; i++) lines.push(...(i === 3 ? slow : quick)); return lines.join('\r\n') }
  const gaps = [{ turn: 5, index: 4 }]

  it('names the tool that ran between the two model calls, how it ended and its error line', () => {
    const ev = gapEvidence(logOf(16), 16, gaps)
    expect(ev.aligned).toBe(true)
    expect(ev.byTurn.get(5)).toEqual({ ran: ['Bash'], results: ['Bash isError=true'], error: 'Bash class=counted command=cd C:\\repo; npm test :: Error: command timeout after 1200000ms.' })
  })

  it('concludes nothing from a log that does not line up with the ledger', () => {
    const ev = gapEvidence(logOf(15), 16, gaps)
    expect(ev.aligned).toBe(false)
    expect(ev.why).toBe('the log has 15 model calls and the ledger 16 turns')
    expect(ev.byTurn.size).toBe(0)
  })

  it("names a mission's log file without its timestamp", () => {
    expect(logNameOf('t5-wave2c-brief-1794689433116')).toBe('engine_t5-wave2c-brief.log')
    expect(logNameOf('c21-wave6-1795307475376')).toBe('engine_c21-wave6.log')
  })

  it('adds the log to each gap of the report, and says which log it could not use', () => {
    const logs = join(dir, 'logs')
    mkdirSync(logs, { recursive: true })
    writeFileSync(join(logs, logNameOf(stretchRow.missionId)), logOf(16))
    const r = reportOf({ wantGaps: true, logs })
    expect(r.logs).toEqual([{ missionId: stretchRow.missionId, path: join(logs, 'engine_t5-wave2c-stretch.log'), aligned: true, why: null }])
    expect(r.gapList[0].log).toMatchObject({ ran: ['Bash'] })
    expect(r.gapList[1].log).toMatchObject({ ran: ['Read'] })
    const none = reportOf({ wantGaps: true, logs: join(dir, 'no-such-folder') })
    expect(none.logs[0]).toMatchObject({ aligned: false, why: 'no such log' })
    expect(none.gapList[0].log).toBeUndefined()
  })
})

describe('the command', () => {
  const run = argv => { const out = []; const err = []; const code = main(argv, l => out.push(l), l => err.push(l)); return { code, out: out.join('\n'), err: err.join('\n') } }

  it('prints the indices, the time and the six channels, and exits 0', () => {
    const { code, out, err } = run(['--db', dbPath, '--ledger', ledgerDir])
    expect(err).toBe('')
    expect(code).toBe(0)
    expect(out).toMatch(/read-only/)
    expect(out).toMatch(/joined {4}2 of 2 missions to a database session, 55 measured calls/)
    expect(out).toMatch(/actuality .* tok\/s {2}measured/)
    expect(out).toMatch(/capability .*119\.6 tok\/s {2}stated/)
    for (const ch of ['S3Command', 'S2Coordination', 'S3StarAudit', 'EnvironmentalInteraction', 'S1UpwardVariety', 'AlgedonicAlerts']) expect(out).toContain(ch)
    expect(out).toMatch(/S2Coordination .*0 signals per call .*nothing carries it/)
    expect(out).toMatch(/S3StarAudit .*0 looks per call .*nothing carries it/)
    expect(out).toMatch(/S1UpwardVariety .*capacity unmeasured/)
    expect(out).not.toMatch(/Long gaps between two turns/)
  })

  it('lists the gaps with their rows on --gaps', () => {
    const { code, out } = run(['--db', dbPath, '--ledger', ledgerDir, '--gaps'])
    expect(code).toBe(0)
    expect(out).toMatch(/Long gaps between two turns: 6 of 5 to 30 minutes, 0 above/)
    expect(out).toMatch(/1\. t5-wave2c-stretch-1794689433116 turn 5: 20\.0 min, 2026-11-14 21:35:56 to 2026-11-14 21:55:58/)
    expect(out).toMatch(/db session-1794689428050 turn 132 .*the call took 1\.9 s and wrote 105 tokens; outside the model 20\.0 min/)
  })

  it('gives the same report as JSON on --json', () => {
    const { code, out } = run(['--db', dbPath, '--ledger', ledgerDir, '--json', '--sensed', recorded.chat.sessionId])
    expect(code).toBe(0)
    const r = JSON.parse(out)
    expect(r.channels.S1UpwardVariety.overloaded).toBe(true)
    expect(r.indices.actuality).toBeGreaterThan(80)
  })

  it('exits 2 with its usage on a bad command line, and 1 on a record it cannot read', () => {
    const bad = run(['--db', dbPath, '--bogus'])
    expect(bad.code).toBe(2)
    expect(bad.err).toMatch(/unknown argument --bogus[\s\S]*Usage: bun --no-install scripts\/cynco-speed\.mjs/)
    expect(run(['--db', join(dir, 'missing.db'), '--ledger', ledgerDir])).toMatchObject({ code: 1, err: expect.stringMatching(/no such database file/) })
    expect(run(['--db', dbPath, '--ledger', join(dir, 'missing-ledger')])).toMatchObject({ code: 1, err: expect.stringMatching(/no such ledger folder/) })
  })

  it('leaves the database copy byte for byte as it was', () => {
    const hash = () => createHash('sha256').update(readFileSync(dbPath)).digest('hex')
    const before = hash()
    expect(run(['--db', dbPath, '--ledger', ledgerDir, '--gaps', '--sessions', '--sensed', recorded.chat.sessionId]).code).toBe(0)
    expect(hash()).toBe(before)
  })
})
