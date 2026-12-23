/**
 * engine/night/security/watch.ts: the security watch, the night shift's first job (System 3*: the operation read
 * directly). One run reads this PC (`windowsReadings.ts`, CynCo's own doors here, the packages it names and the Python ones installed in `packages.ts`),
 * compares what it read with what the owner has taken as normal, and leaves at most one notice.
 *
 * Its state is one file, `<CynCo home>/night/security-watch.json`, written by a temporary file and a rename:
 * - `normal`: what the owner has taken as normal, item by item (`model.ts`);
 * - `firstLook`: the first look's notice, until it is answered;
 * - `asked`: the changes the open notice names, so that an answer acts on exactly the changes the owner read;
 * - `flagged`: changes the owner answered "keep warning me" about;
 * - `holeSummaries`: what each known hole is, by its id, from the night it was new (it is not asked of OSV again);
 * - `lastRunAt`: a threat Defender found after it is new.
 *
 * The owner's answer is the teachback: "That was me" takes those changes into `normal` at the next run, "keep warning
 * me" keeps them in every notice until they go away or are taken as normal. A first look answered No is thrown away
 * and taken again the next night. A known hole in a package is no change to answer: it is wrong, and said every night
 * it is there (F343).
 *
 * It never stops a process, closes a port, removes a task, revokes a device or changes a setting.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { jlensPython } from '../../brain/jlensSidecar.js'
import { haltState, checkModelsRecord } from '../../integrity.js'
import { listNotices, postNotice, withdrawNotice, type ListedNotice, type NoticeInput } from '../../notices.js'
import { writeJsonAtomic } from '../../projects/layout.js'
import { DEVICE_PREFIX, TOKEN_FILENAME } from '../../security/localToken.js'
import {
  ANSWER_LOOK, ANSWER_MINE, acceptChanges, holeGroups, holesOf, changesFrom, changesNotice, firstLookNotice, itemsOf, kindOf, notReadOf, problemsOf,
  steadyKey, steadyLine, type Change, type Device, type Readings,
} from './model.js'
import { readInstalledPython, readPackages, type Hole } from './packages.js'
import { noneRead, parseBatch, runBatch, type Read } from './windowsReadings.js'

export const NOTICE_PREFIX = 'security-watch-'
export const FIRST_PREFIX = 'security-watch-first-'
/** On the first run, Defender's finds of this many days before are said. */
const FIRST_THREATS_DAYS = 30

export type WatchState = {
  version: 1
  baselineAt: string
  normal: Record<string, string>
  firstLook: { id: string } | null
  asked: { id: string; changes: Change[] } | null
  flagged: string[]
  lastRunAt: string
  /** Absent in a state kept before 2026-12-23. */
  holeSummaries?: Record<string, string>
}

export const watchFile = (home: string): string => join(home, 'night', 'security-watch.json')

/** The state, or null when there is none. One that cannot be read is said and treated as none: the watch looks afresh. */
export function loadWatchState(home: string, log: (line: string) => void): WatchState | null {
  const f = watchFile(home)
  if (!existsSync(f)) return null
  try {
    const s = JSON.parse(readFileSync(f, 'utf8')) as WatchState
    if (s?.version !== 1 || typeof s.normal !== 'object' || !Array.isArray(s.flagged)) throw new Error('it is not a state of this version')
    return s
  } catch (e) {
    log(`[security-watch] ${f} cannot be used (${e instanceof Error ? e.message : String(e)}); a first look is taken again`)
    return null
  }
}

/**
 * A state as the steady names read it (`steadyKey`, `model.ts`): one kept before them named every program with the
 * version of its night, and compared with tonight's names it would call every one of them gone and new (F343).
 */
function steadyState(s: WatchState): WatchState {
  const line = (key: string, text: string | null): string | null => (text === null ? null : steadyLine(kindOf(key), text))
  return {
    ...s,
    normal: Object.fromEntries(Object.entries(s.normal).map(([k, v]) => [steadyKey(k), steadyLine(kindOf(k), v)])),
    flagged: [...new Set(s.flagged.map(steadyKey))],
    asked: s.asked && { id: s.asked.id, changes: s.asked.changes.map(c => ({ key: steadyKey(c.key), was: line(c.key, c.was), now: line(c.key, c.now) })) },
  }
}

const isHole = (key: string): boolean => kindOf(key) === 'hole'
/** What a hole is, when the reader was told tonight (not `null`, the reader's word for a hole it was told is known). */
const saidSummary = (h: Hole): string | null => (h.summary && h.summary !== 'not looked up tonight' ? h.summary : null)

/** Tonight's holes with the summaries of the nights they were new, and those summaries with tonight's added. */
function withSummaries(holes: Hole[], kept: Record<string, string> = {}): { holes: Hole[]; summaries: Record<string, string> } {
  const summaries = { ...kept }
  for (const h of holes) { const said = saidSummary(h); if (said) summaries[h.id.toLowerCase()] = said }
  return { holes: holes.map(h => ({ ...h, summary: saidSummary(h) ?? summaries[h.id.toLowerCase()] ?? h.summary })), summaries }
}

function saveWatchState(home: string, s: WatchState): void {
  mkdirSync(join(home, 'night'), { recursive: true })
  writeJsonAtomic(watchFile(home), s)
}

// ─── CynCo's own doors, read here ───────────────────────────────────────────────────────────────

/** The paired devices from the token file, read and never written: their names and dates, never a secret. */
export function readDevices(home: string): Read<Device[]> {
  const f = join(home, TOKEN_FILENAME)
  if (!existsSync(f)) return { ok: true, value: [] }
  try {
    const parsed = JSON.parse(readFileSync(f, 'utf8')) as { tokens?: Array<Record<string, unknown>> }
    if (!Array.isArray(parsed?.tokens)) throw new Error('it holds no list of tokens')
    const s = (v: unknown): string | null => (typeof v === 'string' ? v : null)
    return {
      ok: true,
      value: parsed.tokens.filter(t => typeof t?.name === 'string' && (t.name as string).startsWith(DEVICE_PREFIX))
        .map(t => ({ name: t.name as string, label: s(t.label) ?? '', createdAt: s(t.createdAt), lastSeenAt: s(t.lastSeenAt) })),
    }
  } catch (e) {
    return { ok: false, why: `the token file cannot be read (${e instanceof Error ? e.message : String(e)})` }
  }
}

function readLatch(): Read<string | null> {
  try {
    const s = haltState()
    return { ok: true, value: s.state === 'clear' ? null : s.summary }
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) }
  }
}

function readModels(): Read<string | null> {
  try {
    return { ok: true, value: checkModelsRecord() }
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : String(e) }
  }
}

/** Everything the watch reads, on this PC. Never throws: what cannot be read is a `not read`. */
export async function readThisPc(o: { home: string; root: string; fetchImpl: typeof fetch; offline: boolean; log: (line: string) => void; knownHoles?: ReadonlySet<string> }): Promise<Readings> {
  const t0 = Date.now()
  const windows = await runBatch(join(o.home, TOKEN_FILENAME)).then(parseBatch).then(w => {
    o.log(`[security-watch] Windows read in ${((Date.now() - t0) / 1000).toFixed(1)} s; the PowerShell used ${w.cpuMs ?? '?'} ms of processor`)
    return w
  }).catch((e: unknown) => {
    const why = e instanceof Error ? e.message : String(e)
    o.log(`[security-watch] Windows could not be read: ${why}`)
    return noneRead(why)
  })
  return {
    ...windows,
    devices: readDevices(o.home),
    latch: readLatch(),
    models: readModels(),
    packages: await readPackages({ root: o.root, fetchImpl: o.fetchImpl, offline: o.offline, log: o.log, known: o.knownHoles }),
    // `python` on PATH runs the TUI, the graders and the scripts; the lens sidecar may be given another.
    python: await readInstalledPython({ root: o.root, pythons: [...new Set(['python', jlensPython()])], fetchImpl: o.fetchImpl, offline: o.offline, log: o.log, known: o.knownHoles }),
  }
}

// ─── One run ────────────────────────────────────────────────────────────────────────────────────

export type WatchResult = { line: string; notice: NoticeInput | null }
export type WatchOptions = {
  home: string
  /** `knownHoles`: the ids (lower case) of the package holes already in what is normal, whose summaries are not asked again. */
  read: (knownHoles: ReadonlySet<string>) => Promise<Readings>
  /** The desk's dashboard port, which `tailscale serve` must never point at (F209). */
  deskPort: number
  /** Make the notice and keep nothing: no state, no notice is written. */
  dry?: boolean
  now?: () => Date
  log?: (line: string) => void
}

function closingOf(home: string, id: string): ListedNotice['closed'] {
  return listNotices(home, { prefix: id }).notices.find(n => n.id === id)?.closed ?? null
}

/** A notice id of `prefix` and today's date that no notice has yet. */
function freshId(home: string, prefix: string, now: Date): string {
  const base = `${prefix}${now.toISOString().slice(0, 10).replace(/-/g, '')}`
  const taken = new Set(listNotices(home, { prefix: base }).notices.map(n => n.id))
  if (!taken.has(base)) return base
  let n = 2
  while (taken.has(`${base}-${n}`)) n++
  return `${base}-${n}`
}

export async function runSecurityWatch(o: WatchOptions): Promise<WatchResult> {
  const now = (o.now ?? (() => new Date()))()
  const log = o.log ?? ((line: string) => console.log(line))
  let s = loadWatchState(o.home, log)
  // The first look's answer: Yes settles it, No throws it away so the next lines take it again.
  if (s?.firstLook) {
    const c = closingOf(o.home, s.firstLook.id)
    if (c && 'answer' in c && c.answer === ANSWER_LOOK) s = null
    else if (c) s = { ...s, firstLook: null }
  }
  if (s) s = steadyState(s)
  const known = new Set(Object.keys(s?.normal ?? {}).filter(k => k.startsWith('hole|')).map(k => k.split('|')[1]!))
  const readings = await o.read(known)
  const { items, read } = itemsOf(readings)
  const notRead = notReadOf(readings)

  if (!s) {
    const since = new Date(now.getTime() - FIRST_THREATS_DAYS * 86_400_000)
    const problems = problemsOf(readings, { now, since, deskPort: o.deskPort })
    const words = firstLookNotice(readings, problems, notRead)
    const holes = holeGroups(holesOf(readings)).length
    const wrong = `${problems.length + holes} wrong${holes ? ` (${holes} of them packages with known holes)` : ''}`
    const notice: NoticeInput = { id: o.dry ? `${FIRST_PREFIX}${now.toISOString().slice(0, 10).replace(/-/g, '')}` : freshId(o.home, FIRST_PREFIX, now), from: 'security watch', ...words }
    if (o.dry) return { line: `a first look: ${items.size} things taken as normal, ${wrong}, ${notRead.length} not read; nothing was kept`, notice }
    const kept = postNotice(o.home, notice, () => now)
    if (!kept.ok) throw new Error(`the notice could not be kept: ${kept.why}`)
    saveWatchState(o.home, {
      version: 1, baselineAt: now.toISOString(), normal: Object.fromEntries(items), firstLook: { id: notice.id }, asked: null, flagged: [], lastRunAt: now.toISOString(),
      holeSummaries: withSummaries(holesOf(readings)).summaries,
    })
    return { line: `a first look: ${items.size} things taken as normal, ${wrong}, ${notRead.length} not read; notice ${notice.id} ${kept.state}`, notice }
  }

  // The owner's answer to the last changes it was asked about.
  let normal = s.normal
  let flagged = new Set(s.flagged)
  let asked = s.asked
  if (asked) {
    const c = closingOf(o.home, asked.id)
    if (c && 'answer' in c && c.answer === ANSWER_MINE) normal = acceptChanges(normal, asked.changes)
    else if (c && 'answer' in c && c.answer === ANSWER_LOOK) flagged = new Set([...flagged, ...asked.changes.map(ch => ch.key)])
    if (c) asked = null
  }

  // A known hole is wrong, not a change (F343): its key goes into what is known, so its summary is asked of OSV once,
  // and it is never among the changes an answer takes as normal.
  normal = { ...normal, ...Object.fromEntries([...items].filter(([k]) => isHole(k))) }
  const changes = changesFrom(normal, items, read).filter(c => !isHole(c.key))
  flagged = new Set([...flagged].filter(k => changes.some(c => c.key === k)))
  const problems = problemsOf(readings, { now, since: new Date(s.lastRunAt), deskPort: o.deskPort })
  const standing = withSummaries(holesOf(readings), s.holeSummaries)
  const holeLines = holeGroups(standing.holes)
  const wrong = problems.length + holeLines.length
  const open = listNotices(o.home, { prefix: NOTICE_PREFIX }).notices.find(n => n.closed === null && !n.id.startsWith(FIRST_PREFIX))
  const next: WatchState = { ...s, normal, flagged: [...flagged], lastRunAt: now.toISOString(), asked, holeSummaries: standing.summaries }
  const counts = `${changes.length} changed, ${wrong} wrong${holeLines.length ? ` (${holeLines.length} of them packages with known holes)` : ''}, ${notRead.length} not read`

  if (changes.length === 0 && wrong === 0) {
    if (o.dry) return { line: `nothing to say (${counts}); nothing was kept`, notice: null }
    if (open) {
      const why = withdrawNotice(o.home, open.id, 'Nothing it named is there any more.', () => now)
      if (why) log(`[security-watch] the open notice could not be taken back: ${why}`)
    }
    saveWatchState(o.home, { ...next, asked: null })
    return { line: `nothing to say (${counts})`, notice: null }
  }

  const words = changesNotice({ changes, problems, notRead, baselineAt: s.baselineAt, flagged, holeLines })
  const notice: NoticeInput = { id: open?.id ?? (o.dry ? `${NOTICE_PREFIX}${now.toISOString().slice(0, 10).replace(/-/g, '')}` : freshId(o.home, NOTICE_PREFIX, now)), from: 'security watch', ...words }
  if (o.dry) return { line: `${counts}; the notice was made and not kept`, notice }
  const kept = postNotice(o.home, notice, () => now)
  if (!kept.ok) throw new Error(`the notice could not be kept: ${kept.why}`)
  // What a later answer acts on: the changes these words name. A notice with problems alone asks nothing.
  saveWatchState(o.home, { ...next, asked: changes.length ? { id: notice.id, changes } : null })
  return { line: `${counts}; notice ${notice.id} ${kept.state}`, notice }
}
