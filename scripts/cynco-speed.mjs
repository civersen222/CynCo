// scripts/cynco-speed.mjs — what generating does, from recorded data (F300).
//
// Slice 0 of docs/decisions/2026-11-30-cybernetic-inference-engine-design.md. Prints, for the
// missions the ledger holds since a date:
//   - generating's indices: actuality (measured), against a stated capability and potentiality;
//   - where the time between dispatch and the last turn went;
//   - the six channel loads of the pair agent and generating (engine/vsm/channelLoads.ts);
//   - with --gaps, every long gap between two turns, traced to the ledger turn and the database
//     row that show it, and with --logs to what the engine log says ran in it.
//
// It reads two records and writes nothing:
//   - a COPY of the governance database (`measurements`: one row per model call, with the
//     server's timings). The live file is refused by name: a reader holding it open is a second
//     connection to a database the engine writes every turn. Copy governance.db with its -wal and
//     -shm files to a scratch folder first.
//   - the ledger (`benchmark/cynco-ledger/missions*.jsonl`: one row per mission, with a status
//     frame per turn).
// A mission is joined to its database session by time: the session whose rows fall inside the
// mission's window and number as many as the ledger's turns.
//
//   bun --no-install scripts/cynco-speed.mjs --db <copy of governance.db> [--ledger <dir>]
//       [--since <date>] [--capability <tok/s>] [--potentiality <tok/s>] [--sensed <session id>]...
//       [--sessions] [--gaps [--logs <dir>]] [--json]
//
// Exit codes: 0 printed; 1 a record could not be read; 2 a bad command line, or the live database.
import { Database } from 'bun:sqlite'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cyncoHome } from '../engine/paths.js'
import { countTerms, generatingIndices, pairLoads, writeSpeed } from '../engine/vsm/channelLoads.js'

const HERE = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_LEDGER = resolve(HERE, '..', 'benchmark', 'cynco-ledger')

/** The day the server's per-token probabilities were switched off for unattended runs (engine/missionEnv.ts). */
export const DEFAULT_SINCE = '2026-11-07'

/**
 * The two references the design's diagnosis used. Neither is measured by this command, and both
 * belong to one model on one build: Qwen3.8-27B NVFP4 on llama.cpp b9529. Against another model's
 * turns, state that model's own figures.
 */
export const DEFAULT_CAPABILITY = {
  tokPerSec: 119.6,
  source: 'stated: the README\'s measurement of Qwen3.8-27B NVFP4 with spec_type ngram-mod,draft-mtp',
}
export const DEFAULT_POTENTIALITY = {
  tokPerSec: 262,
  source: 'stated: a published figure of another engine for this model on this class of card, a placeholder (the design\'s decision 5)',
}

/** A gap between two turns is long from five minutes, and is counted apart above thirty. */
export const GAP_MIN_MS = 5 * 60_000
export const GAP_MAX_MS = 30 * 60_000
/** A call that writes this many tokens or more is a long write. */
export const LONG_WRITE_TOKENS = 3000

export const USAGE = `Usage: bun --no-install scripts/cynco-speed.mjs --db <copy of governance.db> [options]

  --db <file>             a COPY of the governance database; the live file is refused
  --ledger <dir>          the ledger folder (default: benchmark/cynco-ledger)
  --since <date>          missions dispatched on or after it (default ${DEFAULT_SINCE})
  --capability <tok/s>    what generating could write now (default ${DEFAULT_CAPABILITY.tokPerSec}, Qwen3.8-27B on b9529)
  --potentiality <tok/s>  what it ought to write (default ${DEFAULT_POTENTIALITY.tokPerSec}, a placeholder)
  --sensed <session id>   a recorded session that ran with per-token probabilities on; repeatable
  --sessions              list the database's sessions since the date with their write speeds
  --gaps                  list every long gap between turns with the rows that show it
  --logs <dir>            with --gaps: the folder of engine_<mission>.log files, to name what ran
  --json                  the report as JSON

Exit codes: 0 printed; 1 a record could not be read; 2 a bad command line, or the live database.`

/** The command line, or the sentence that refuses it. */
export function parseArgs(argv) {
  const o = { db: null, ledger: DEFAULT_LEDGER, since: DEFAULT_SINCE, capability: null, potentiality: null, sensed: [], sessions: false, gaps: false, logs: null, json: false }
  const value = (i, flag) => {
    const v = argv[i + 1]
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value`)
    return v
  }
  const speed = (i, flag) => {
    const n = Number(value(i, flag))
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${flag} must be a number of tokens per second above zero`)
    return n
  }
  try {
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]
      if (a === '--db') o.db = value(i++, a)
      else if (a === '--ledger') o.ledger = value(i++, a)
      else if (a === '--since') o.since = value(i++, a)
      else if (a === '--capability') o.capability = speed(i++, a)
      else if (a === '--potentiality') o.potentiality = speed(i++, a)
      else if (a === '--sensed') o.sensed.push(value(i++, a))
      else if (a === '--logs') o.logs = value(i++, a)
      else if (a === '--sessions') o.sessions = true
      else if (a === '--gaps') o.gaps = true
      else if (a === '--json') o.json = true
      else throw new Error(`unknown argument ${a}`)
    }
    if (!o.db) throw new Error('--db is required: a copy of the governance database')
    if (Number.isNaN(Date.parse(o.since))) throw new Error(`--since ${o.since} is not a date`)
    if (o.logs && !o.gaps) throw new Error('--logs is read only with --gaps')
  } catch (e) {
    return { error: e.message }
  }
  return o
}

const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

/** The sentence that refuses the live database, or null for any other file. */
export function liveDatabaseRefusal(dbPath, home = cyncoHome()) {
  const live = resolve(home, 'governance', 'governance.db')
  if (!samePath(resolve(dbPath), live)) return null
  return `refused: ${live} is the live governance database, which the engine writes every turn. Copy governance.db with its -wal and -shm files to a scratch folder and pass the copy.`
}

// ── The two records ──────────────────────────────────────────────────

/** Every row of every `missions*.jsonl` in the ledger folder, oldest file first. A line that does not parse is counted. */
export function readLedger(dir) {
  const rows = []
  let unreadable = 0
  for (const f of readdirSync(dir).filter(f => /^missions(\.\d+)?\.jsonl$/.test(f)).sort()) {
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
      if (!line.trim()) continue
      try { rows.push(JSON.parse(line)) } catch { unreadable++ }
    }
  }
  return { rows, unreadable }
}

/** SQLite's `datetime('now')` text for a time: UTC, to the second. */
export const sqlTime = ms => new Date(ms).toISOString().replace('T', ' ').slice(0, 19)
const sqlTimeMs = text => Date.parse(`${text.replace(' ', 'T')}Z`)

const callOfRow = r => ({
  turn: r.turn, createdAt: r.created_at,
  prefillTokens: r.prefill_tokens, cachedTokens: r.cached_tokens, decodeTokens: r.decode_tokens,
  prefillMs: r.prefill_ms, decodeMs: r.decode_ms, wallMs: r.wall_ms, slot: r.slot,
  draftTokens: r.draft_tokens ?? null, draftAcceptedTokens: r.draft_accepted_tokens ?? null,
})

/** The measurements of a database copy, opened read-only. */
export function openTurns(dbPath) {
  const db = new Database(dbPath, { readonly: true })
  const columns = new Set(db.prepare('PRAGMA table_info(measurements)').all().map(c => c.name))
  if (!columns.has('decode_ms')) {
    db.close()
    throw new Error(`${dbPath} has no cost columns in its measurements table: it is from before the cost ledger, or not a governance database`)
  }
  // A database from before F270 has no draft columns; its rows read null there.
  const draft = columns.has('draft_tokens') ? 'draft_tokens, draft_accepted_tokens' : 'NULL AS draft_tokens, NULL AS draft_accepted_tokens'
  const select = `SELECT session_id, turn, created_at, prefill_tokens, cached_tokens, decode_tokens, prefill_ms, decode_ms, wall_ms, slot, ${draft} FROM measurements`
  return {
    totals: () => db.prepare(`SELECT COUNT(*) AS n, SUM(CASE WHEN decode_ms IS NOT NULL THEN 1 ELSE 0 END) AS measured, MIN(created_at) AS first, MAX(created_at) AS last FROM measurements`).get(),
    /** The sessions with a row between two times, most rows first. */
    sessionsBetween: (fromMs, toMs) => db.prepare(
      `SELECT session_id AS sessionId, COUNT(*) AS rows FROM measurements WHERE created_at >= ? AND created_at <= ? GROUP BY session_id ORDER BY rows DESC`,
    ).all(sqlTime(fromMs), sqlTime(toMs)),
    callsOf: sessionId => db.prepare(`${select} WHERE session_id = ? ORDER BY turn ASC`).all(sessionId).map(callOfRow),
    /** Every session with a measured call since a time, oldest first. */
    sessionsSince: sinceMs => db.prepare(
      `SELECT session_id AS sessionId, COUNT(*) AS calls, SUM(decode_tokens) AS tokens, SUM(decode_ms) AS ms, MIN(created_at) AS first, MAX(created_at) AS last
       FROM measurements WHERE created_at >= ? AND decode_ms IS NOT NULL GROUP BY session_id ORDER BY first ASC`,
    ).all(sqlTime(sinceMs)),
    close: () => db.close(),
  }
}

/** How far a session's rows may start before its mission was dispatched, and end after it closed. */
const WINDOW_BEFORE_MS = 5_000
const WINDOW_AFTER_MS = 60_000

/**
 * Each mission with the database session that is its own: the one whose rows lie in the mission's
 * window and number as many as the ledger's turns. When none matches the count, the session with
 * the most rows is taken and `exact` is false; with no rows in the window the mission is unjoined.
 */
export function joinMissions(missions, turns) {
  return missions.map(mission => {
    const start = Date.parse(mission.dispatchedAt)
    const ledgerTurns = Array.isArray(mission.turns) ? mission.turns.length : 0
    if (Number.isNaN(start) || !Number.isFinite(mission.durationS)) return { mission, sessionId: null, exact: false, calls: [], why: 'the ledger row has no dispatch time or no duration' }
    const candidates = turns.sessionsBetween(start - WINDOW_BEFORE_MS, start + mission.durationS * 1000 + WINDOW_AFTER_MS)
    if (candidates.length === 0) return { mission, sessionId: null, exact: false, calls: [], why: 'no database rows in the mission\'s window' }
    const chosen = candidates.find(c => c.rows === ledgerTurns) ?? candidates[0]
    const calls = turns.callsOf(chosen.sessionId)
    const exact = calls.length === ledgerTurns
    return { mission, sessionId: chosen.sessionId, exact, calls, why: exact ? null : `the ledger has ${ledgerTurns} turns and the session ${calls.length} rows` }
  })
}

// ── Gaps ─────────────────────────────────────────────────────────────

/**
 * The gaps of five minutes or more between one turn's status frame and the next, the first
 * counted from the dispatch. `over` marks one above thirty minutes, which the design's count of 51
 * leaves out.
 */
export function longGaps(mission) {
  const gaps = []
  let prev = Date.parse(mission.dispatchedAt)
  const times = (mission.turns ?? []).map(t => t.t)
  for (let i = 0; i < times.length; i++) {
    const t = times[i]
    if (!Number.isFinite(t)) continue
    const ms = t - prev
    if (ms >= GAP_MIN_MS) gaps.push({ missionId: mission.missionId, turn: i + 1, index: i, fromMs: prev, toMs: t, ms, over: ms > GAP_MAX_MS })
    prev = t
  }
  return gaps
}

/** A gap with the database row of the call that closed it: how much of the gap was that call. */
export function traceGap(gap, joined) {
  const call = joined.exact ? joined.calls[gap.index] ?? null : null
  const modelMs = call && Number.isFinite(call.wallMs) ? call.wallMs : null
  return {
    ...gap,
    sessionId: joined.sessionId,
    row: call ? { turn: call.turn, createdAt: call.createdAt, wallMs: call.wallMs, prefillTokens: call.prefillTokens, cachedTokens: call.cachedTokens, decodeTokens: call.decodeTokens } : null,
    /** The row was written within this many seconds of the ledger's frame: the two records agree on the turn. */
    driftS: call ? Math.round((sqlTimeMs(call.createdAt) - gap.toMs) / 1000) : null,
    modelMs,
    outsideMs: modelMs === null ? null : gap.ms - modelMs,
    why: call ? null : joined.why ?? 'no database row for this turn',
  }
}

/** The engine log's name for a mission: `engine_<mission id without its timestamp>.log`. */
export const logNameOf = missionId => `engine_${missionId.replace(/-\d{10,}$/, '')}.log`

/**
 * What the engine log shows between the model call before a gap and the one that closed it: the
 * tools the loop ran, how each ended, and the first tool error line. The loop writes one
 * `[loop] message_stop` line per model call, so the log lines up with the ledger only when it has
 * as many of them as the ledger has turns; otherwise nothing is concluded from it.
 */
export function gapEvidence(logText, ledgerTurns, gaps) {
  const lines = logText.split(/\r?\n/)
  const stops = []
  lines.forEach((l, i) => { if (l.startsWith('[loop] message_stop')) stops.push(i) })
  if (stops.length !== ledgerTurns) return { aligned: false, why: `the log has ${stops.length} model calls and the ledger ${ledgerTurns} turns`, byTurn: new Map() }
  const byTurn = new Map()
  for (const g of gaps) {
    if (g.index === 0) continue
    const segment = lines.slice(stops[g.index - 1], stops[g.index])
    const ran = segment.filter(l => l.startsWith('[loop] Executing tool: ')).map(l => l.slice('[loop] Executing tool: '.length).trim())
    const results = segment.filter(l => l.startsWith('[loop] Tool result: ')).map(l => l.slice('[loop] Tool result: '.length).trim())
    const error = segment.find(l => l.startsWith('[loop] Tool error: ')) ?? null
    byTurn.set(g.turn, { ran, results, error: error ? error.slice('[loop] Tool error: '.length) : null })
  }
  return { aligned: true, why: null, byTurn }
}

// ── The report ───────────────────────────────────────────────────────

const sum = xs => xs.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0)

/**
 * A mission's calls as the pair's channels take them. A dispatched mission runs with per-token
 * probabilities off (uncertaintyTraceEnabled, engine/missionEnv.ts): that is the rule, not a
 * recorded fact. Of the command channel the ledger holds two terms: the variety temperature move
 * of the call, and the stuck count the agent held when it made the call (the frame before). Tools
 * held back and a forced tool choice are not recorded, so the load is a floor. Pain from generating
 * is the mission's stream stalls and its engine error, counted on its last call.
 */
export function missionCalls(joined) {
  const { mission, calls } = joined
  const pains = (mission.stalls?.events?.length ?? 0) + (mission.engineError ? 1 : 0)
  return calls.map((c, i) => ({
    ...c,
    sensed: false,
    terms: joined.exact
      ? countTerms({
        temperatureMoved: (mission.controlSignals?.[i]?.temperatureAdjust ?? 0) !== 0,
        toolsWithheld: 0,
        toolChoiceForced: false,
        stuckSignalled: i > 0 && (mission.turns?.[i - 1]?.stuckTurns ?? 0) > 0,
      })
      : null,
    pains: i === calls.length - 1 ? pains : 0,
  }))
}

/** Everything the command prints, as data. */
export function speedReport({ ledger, turns, since, capability, potentiality, sensedSessions = [], wantGaps = false, wantSessions = false, logs = null }) {
  const sinceMs = Date.parse(since)
  const missions = ledger.rows.filter(r => Date.parse(r.dispatchedAt) >= sinceMs)
  const joined = joinMissions(missions, turns)
  const usable = joined.filter(j => j.sessionId !== null)
  const calls = usable.flatMap(missionCalls)
  const measured = calls.filter(c => Number.isFinite(c.decodeMs) && c.decodeMs > 0 && Number.isFinite(c.decodeTokens))

  // Time: from each mission's dispatch to its last turn, and from there to the mission's end.
  const loopMs = sum(usable.map(j => { const ts = (j.mission.turns ?? []).map(t => t.t); return ts.length ? ts[ts.length - 1] - Date.parse(j.mission.dispatchedAt) : 0 }))
  const missionMs = sum(usable.map(j => j.mission.durationS * 1000))
  const writingMs = sum(measured.map(c => c.decodeMs))
  const readingMs = sum(measured.map(c => c.prefillMs))
  const callMs = sum(measured.map(c => c.wallMs))
  const allGaps = missions.flatMap(longGaps)
  const counted = allGaps.filter(g => !g.over)
  const long = measured.filter(c => c.decodeTokens >= LONG_WRITE_TOKENS)
  const promptTokens = sum(measured.map(c => c.prefillTokens)) + sum(measured.map(c => c.cachedTokens))

  const sensedCalls = sensedSessions.flatMap(id => turns.callsOf(id).map(c => ({ ...c, sensed: true })))
  const actuality = writeSpeed(measured)
  const cap = capability ?? DEFAULT_CAPABILITY.tokPerSec
  const pot = potentiality ?? DEFAULT_POTENTIALITY.tokPerSec

  const report = {
    since,
    database: turns.totals(),
    ledger: { rows: ledger.rows.length, unreadable: ledger.unreadable, missions: missions.length, turns: sum(missions.map(m => (m.turns ?? []).length)) },
    joined: usable.length,
    unjoined: joined.filter(j => j.sessionId === null).map(j => ({ missionId: j.mission.missionId, why: j.why })),
    inexact: usable.filter(j => !j.exact).map(j => ({ missionId: j.mission.missionId, sessionId: j.sessionId, why: j.why })),
    measuredCalls: measured.length,
    tokensWritten: sum(measured.map(c => c.decodeTokens)),
    indices: {
      ...generatingIndices({ actuality, capability: cap, potentiality: pot }),
      capabilitySource: capability === null ? DEFAULT_CAPABILITY.source : 'stated on the command line',
      potentialitySource: potentiality === null ? DEFAULT_POTENTIALITY.source : 'stated on the command line',
    },
    time: {
      loopMs, missionMs, afterLastTurnMs: missionMs - loopMs,
      writingMs, readingMs, callMs, outsideModelMs: loopMs - callMs,
      gaps: { count: counted.length, ms: sum(counted.map(g => g.ms)), over: allGaps.filter(g => g.over).length, overMs: sum(allGaps.filter(g => g.over).map(g => g.ms)) },
      cacheReuse: promptTokens > 0 ? sum(measured.map(c => c.cachedTokens)) / promptTokens : null,
      longWrites: { tokens: LONG_WRITE_TOKENS, shareOfCalls: measured.length ? long.length / measured.length : null, shareOfWriting: writingMs > 0 ? sum(long.map(c => c.decodeMs)) / writingMs : null },
    },
    // The loads are the missions'. A session named as sensed adds one figure: the write speed
    // with per-token probabilities on, which the upward channel's capacity is measured from.
    channels: pairLoads(calls, { sensedTokPerSec: writeSpeed(sensedCalls) }),
    sensed: { sessions: sensedSessions, calls: sensedCalls.length },
  }

  if (wantGaps) {
    const byMission = new Map(joined.map(j => [j.mission.missionId, j]))
    report.gapList = allGaps.map(g => traceGap(g, byMission.get(g.missionId)))
    if (logs) {
      report.logs = []
      for (const j of joined) {
        const mine = allGaps.filter(g => g.missionId === j.mission.missionId)
        if (mine.length === 0) continue
        const path = join(logs, logNameOf(j.mission.missionId))
        if (!existsSync(path)) { report.logs.push({ missionId: j.mission.missionId, path, aligned: false, why: 'no such log' }); continue }
        const ev = gapEvidence(readFileSync(path, 'utf8'), (j.mission.turns ?? []).length, mine)
        report.logs.push({ missionId: j.mission.missionId, path, aligned: ev.aligned, why: ev.why })
        for (const g of report.gapList) if (g.missionId === j.mission.missionId) g.log = ev.byTurn.get(g.turn) ?? null
      }
    }
  }
  if (wantSessions) {
    const missionOf = new Map(usable.map(j => [j.sessionId, j.mission.missionId]))
    report.sessions = turns.sessionsSince(sinceMs).map(s => ({ ...s, tokPerSec: s.ms > 0 ? s.tokens / (s.ms / 1000) : null, missionId: missionOf.get(s.sessionId) ?? null }))
  }
  return report
}

// ── Print ────────────────────────────────────────────────────────────

const n0 = x => Math.round(x).toLocaleString('en-US')
const n1 = x => (x === null || x === undefined ? 'unmeasured' : x.toFixed(1))
const n2 = x => (x === null || x === undefined ? 'no reading' : x.toFixed(2))
const hours = ms => `${(ms / 3_600_000).toFixed(2)} h`
const share = (part, whole) => (whole > 0 ? `${(100 * part / whole).toFixed(1)} %` : 'n/a')
const pct = x => (x === null ? 'n/a' : `${(100 * x).toFixed(1)} %`)
const utc = ms => new Date(ms).toISOString().replace('T', ' ').slice(0, 19)

function channelLine(name, r, note = '') {
  const load = r.load === null ? 'not in the record' : `${r.load >= 100 ? n0(r.load) : Number(r.load.toFixed(2))} ${r.unit}`
  const capacity = r.capacity === null
    ? 'capacity unmeasured'
    : `capacity ${n1(r.capacity)}, utilization ${n2(r.utilization)}${r.overloaded ? ', OVERLOADED' : ', adequate'}`
  const carrier = r.carrier === null ? 'nothing carries it' : `carried by ${r.carrier}`
  return `  ${name.padEnd(25)} ${load.padEnd(26)} ${capacity}; ${carrier}${note ? `. ${note}` : ''}`
}

/** The report as the lines the command prints. */
export function formatReport(r) {
  const L = []
  L.push('cynco-speed: generating, from recorded data (read-only)')
  L.push(`  database  ${n0(r.database.n)} turn rows, ${n0(r.database.measured ?? 0)} with server timings, ${r.database.first ?? '-'} to ${r.database.last ?? '-'} (UTC)`)
  L.push(`  ledger    ${r.ledger.rows} missions${r.ledger.unreadable ? ` (${r.ledger.unreadable} lines unreadable)` : ''}; ${r.ledger.missions} dispatched since ${r.since}, ${n0(r.ledger.turns)} turns`)
  L.push(`  joined    ${r.joined} of ${r.ledger.missions} missions to a database session, ${n0(r.measuredCalls)} measured calls`)
  for (const u of r.unjoined) L.push(`            not joined: ${u.missionId} (${u.why})`)
  for (const u of r.inexact) L.push(`            joined by size, not by count: ${u.missionId} to ${u.sessionId} (${u.why}); its turns are not matched one to one`)
  if (r.measuredCalls === 0) {
    L.push('')
    L.push('No measured call of a mission since that date is in both records: there is nothing to report.')
    return L
  }

  const i = r.indices
  L.push('')
  L.push(`Generating's indices (missions since ${r.since})`)
  L.push(`  actuality     ${n1(i.actuality).padStart(6)} tok/s  measured: ${n0(r.tokensWritten)} tokens in ${hours(r.time.writingMs)} of writing`)
  L.push(`  capability    ${n1(i.capability).padStart(6)} tok/s  ${i.capabilitySource}`)
  L.push(`  potentiality  ${n1(i.potentiality).padStart(6)} tok/s  ${i.potentialitySource}`)
  L.push(`  productivity  ${n2(i.productivity).padStart(6)}        actuality / capability`)
  L.push(`  latency       ${n2(i.latency).padStart(6)}        capability / potentiality`)
  L.push(`  performance   ${n2(i.performance).padStart(6)}        actuality / potentiality`)
  if (i.note) L.push(`  no index: ${i.note}. The stated figures belong to another model or build than these turns.`)

  const t = r.time
  L.push('')
  L.push(`Where the time went (from each dispatch to the mission's last turn: ${hours(t.loopMs)})`)
  L.push(`  writing             ${hours(t.writingMs).padStart(9)}  ${share(t.writingMs, t.loopMs).padStart(7)}`)
  L.push(`  reading the prompt  ${hours(t.readingMs).padStart(9)}  ${share(t.readingMs, t.loopMs).padStart(7)}`)
  L.push(`  the model calls     ${hours(t.callMs).padStart(9)}  ${share(t.callMs, t.loopMs).padStart(7)}  by the loop's own clock around each request`)
  L.push(`  outside the model   ${hours(t.outsideModelMs).padStart(9)}  ${share(t.outsideModelMs, t.loopMs).padStart(7)}  tools, and everything between two calls`)
  L.push(`    of it, long gaps  ${hours(t.gaps.ms).padStart(9)}  ${share(t.gaps.ms, t.loopMs).padStart(7)}  ${t.gaps.count} gaps of 5 to 30 minutes between two turns${t.gaps.over ? `; ${t.gaps.over} more above 30 minutes (${hours(t.gaps.overMs)})` : ''}`)
  L.push(`  after the last turn ${hours(t.afterLastTurnMs).padStart(9)}           to the end of each mission (the check command, a timeout)`)
  L.push(`  prompt tokens reused from the cache: ${pct(t.cacheReuse)}`)
  L.push(`  long writes: ${pct(t.longWrites.shareOfCalls)} of the calls wrote ${n0(t.longWrites.tokens)} tokens or more and took ${pct(t.longWrites.shareOfWriting)} of the writing time`)

  const c = r.channels
  const up = c.S1UpwardVariety
  L.push('')
  L.push(`The six channels of the pair agent and generating (${n0(c.calls)} calls of missions${r.sensed.calls ? `; the speed with probabilities on is from ${n0(r.sensed.calls)} calls of the ${r.sensed.sessions.length} session(s) named as sensed` : ''})`)
  L.push(channelLine('S3Command', c.S3Command, 'A floor: the ledger holds the temperature move and the stuck count, not tools held back or a forced tool choice'))
  L.push(channelLine('S2Coordination', c.S2Coordination))
  L.push(channelLine('S3StarAudit', c.S3StarAudit))
  const env = c.EnvironmentalInteraction.parts
  L.push(channelLine('EnvironmentalInteraction', c.EnvironmentalInteraction, env ? `Prompt ${n0(env.promptTokens ?? 0)} (read anew ${n0(env.evaluatedTokens ?? 0)}), written ${n0(env.writtenTokens ?? 0)}` : ''))
  const speeds = up.parts ? `${n1(up.parts.numbersPerCall)} numbers a call came up; without per-token probabilities ${n1(up.parts.unsensedTokPerSec)} tok/s, with them ${n1(up.parts.sensedTokPerSec)}` : ''
  L.push(channelLine('S1UpwardVariety', up, speeds))
  L.push(channelLine('AlgedonicAlerts', c.AlgedonicAlerts))
  if (up.capacity === null) L.push('  The upward channel has a capacity only where the source was measured both with and without per-token probabilities: name a sensed session with --sensed (--sessions lists them).')

  if (r.sessions) {
    L.push('')
    L.push(`Sessions with a measured call since ${r.since} (a mission's session is named; the rest are chats, daemon tasks and other engines)`)
    for (const s of r.sessions) L.push(`  ${s.sessionId.padEnd(24)} ${String(s.calls).padStart(5)} calls  ${n1(s.tokPerSec).padStart(6)} tok/s  ${s.first} to ${s.last}  ${s.missionId ?? ''}`)
  }

  if (r.gapList) {
    L.push('')
    L.push(`Long gaps between two turns: ${r.gapList.filter(g => !g.over).length} of 5 to 30 minutes, ${r.gapList.filter(g => g.over).length} above`)
    for (const l of r.logs ?? []) if (!l.aligned) L.push(`  log not used for ${l.missionId}: ${l.why} (${l.path})`)
    r.gapList.forEach((g, k) => {
      const row = g.row
        ? `db ${g.sessionId} turn ${g.row.turn} (${g.row.createdAt}, ${g.driftS >= 0 ? '+' : ''}${g.driftS} s): the call took ${n1((g.modelMs ?? 0) / 1000)} s and wrote ${n0(g.row.decodeTokens ?? 0)} tokens; outside the model ${n1((g.outsideMs ?? 0) / 60_000)} min`
        : `no database row (${g.why})`
      L.push(`  ${String(k + 1).padStart(2)}. ${g.missionId} turn ${g.turn}: ${(g.ms / 60_000).toFixed(1)} min${g.over ? ' (above 30)' : ''}, ${utc(g.fromMs)} to ${utc(g.toMs)}`)
      L.push(`      ${row}`)
      if (g.log) L.push(`      log: ran ${g.log.ran.join(', ') || 'no tool'}; ${g.log.results.join('; ') || 'no result line'}${g.log.error ? `; ${g.log.error.slice(0, 200)}` : ''}`)
    })
  }
  return L
}

/** Runs the command. Returns its exit code; prints through `out` and `err`. */
export function main(argv, out = console.log, err = console.error) {
  const o = parseArgs(argv)
  if (o.error) { err(`cynco-speed: ${o.error}\n\n${USAGE}`); return 2 }
  const refusal = liveDatabaseRefusal(o.db)
  if (refusal) { err(`cynco-speed: ${refusal}`); return 2 }
  let turns = null
  try {
    if (!existsSync(o.db)) throw new Error(`no such database file: ${o.db}`)
    if (!existsSync(o.ledger)) throw new Error(`no such ledger folder: ${o.ledger}`)
    const ledger = readLedger(o.ledger)
    turns = openTurns(o.db)
    const report = speedReport({ ledger, turns, since: o.since, capability: o.capability, potentiality: o.potentiality, sensedSessions: o.sensed, wantGaps: o.gaps, wantSessions: o.sessions, logs: o.logs })
    if (o.json) out(JSON.stringify(report, null, 2))
    else for (const line of formatReport(report)) out(line)
    return 0
  } catch (e) {
    err(`cynco-speed: ${e instanceof Error ? e.message : String(e)}`)
    return 1
  } finally {
    turns?.close()
  }
}

const isMain = import.meta.main ?? (process.argv[1] ? resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)) : false)
if (isMain) process.exit(main(process.argv.slice(2)))
