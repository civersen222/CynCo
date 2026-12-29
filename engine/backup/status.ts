/**
 * engine/backup/status.ts: what the last night did, in one file, and the sentences made from it.
 *
 * The runner writes it; the daemon and the dashboard read it. No sentence here holds a path or the
 * share's name: they reach the Notices tab, the phone and the dashboard.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeJsonAtomic } from '../projects/layout.js'

/**
 * `why` is `missing`, `empty` or `shrank` for a skipped source, and a phrase for a failed one.
 * `files` is what is compared from night to night: the source's files outside git's own store; null when it is not
 * known, or when some folder could not be listed. `held`: skipped, and the owner has said that this is right or that
 * the copy is to be left alone, so the night can be good all the same.
 */
export type SourceResult = { name: string; outcome: 'copied' | 'empty' | 'skipped' | 'failed'; why?: string; held?: true; files: number | null; changed: number | null; ms: number }
/** What a question is about: why its source was not copied. */
export type About = 'shrank' | 'empty' | 'missing'
/**
 * The question on the Notices tab that asks whether a source's state is right: the files it showed, what it is about,
 * and what the owner has said. A yes is for what was asked; a no holds the source back until it is copied again, and
 * goes along to the next question.
 */
export type Asked = { id: string; files: number; about: About; said?: 'yes' | 'no' }
export type BackupStatus = {
  v: 1
  startedAt: string
  endedAt: string
  /** Every source `copied`, `empty` or held back at the owner's word, and no problem. */
  ok: boolean
  sources: SourceResult[]
  /** What makes the night bad beside a source: a folder that could not be listed, an error that stopped it. */
  problems: string[]
  /** What does not. */
  notes: string[]
  lastGoodAt: string | null
  /** Files of each source at its own last good copy: what `mirrorVerdict` compares with. */
  goodFiles: Record<string, number>
  seen: string[]
  /** Seen the night before and not found this night; said once. */
  gone: string[]
  /** By source name. */
  asked: Record<string, Asked>
}

export function backupDir(home: string): string {
  return join(home, 'backup')
}
export function configPath(home: string): string {
  return join(backupDir(home), 'config.json')
}
export function statusPath(home: string): string {
  return join(backupDir(home), 'status.json')
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const OUTCOMES: readonly unknown[] = ['copied', 'empty', 'skipped', 'failed']
const isResult = (v: unknown): boolean => isObject(v) && typeof v.name === 'string' && OUTCOMES.includes(v.outcome)
const isAsked = (v: unknown): boolean => isObject(v) && typeof v.id === 'string' && typeof v.files === 'number'
  && ['shrank', 'empty', 'missing'].includes(v.about as string) && [undefined, 'yes', 'no'].includes(v.said as string | undefined)
const areAll = (v: unknown, one: (x: unknown) => boolean): boolean => Array.isArray(v) && v.every(one)
const isText = (v: unknown): boolean => typeof v === 'string'

/** Down to its entries: a record of another shape must read as unreadable here, and not stop a later step half-way. */
function isStatus(v: unknown): v is BackupStatus {
  return isObject(v) && v.v === 1 && typeof v.ok === 'boolean' && typeof v.startedAt === 'string' && typeof v.endedAt === 'string'
    && (v.lastGoodAt === null || typeof v.lastGoodAt === 'string') && isObject(v.goodFiles) && Object.values(v.goodFiles).every(n => typeof n === 'number')
    && isObject(v.asked) && Object.values(v.asked).every(isAsked) && areAll(v.sources, isResult)
    && [v.problems, v.notes, v.seen, v.gone].every(x => areAll(x, isText))
}

/** The last night, or null when there is none or it cannot be read, which is said through `log`. */
export function readStatus(home: string, log: (line: string) => void = line => console.log(line)): BackupStatus | null {
  let text: string
  try {
    text = readFileSync(statusPath(home), 'utf8')
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? 'no error code'
    if (code !== 'ENOENT') log(`[backup] the status file cannot be read (${code})`)
    return null
  }
  try {
    const status: unknown = JSON.parse(text)
    if (isStatus(status)) return status
    log('[backup] the status file does not hold a status')
  } catch (e) {
    void e
    log('[backup] the status file is not valid JSON')
  }
  return null
}

export function writeStatus(home: string, s: BackupStatus): void {
  mkdirSync(backupDir(home), { recursive: true })
  writeJsonAtomic(statusPath(home), s)
}

const two = (n: number): string => String(n).padStart(2, '0')
/** `2026-12-29 03:12`, in this PC's own time. */
export function localTime(at: string | Date): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** `20261229`, in this PC's own time: the day in a notice's id. */
export function dayStamp(d: Date): string {
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}`
}

/** When the last good backup ended, or null when there has been none. */
export const lastGood = (s: BackupStatus): string | null => s.lastGoodAt ?? (s.ok ? s.endedAt : null)

function filesChangedText(s: BackupStatus): string {
  const n = s.sources.reduce((sum, r) => sum + (r.changed ?? 0), 0)
  const unknown = s.sources.some(r => r.outcome === 'copied' && r.changed === null)
  return `${unknown ? 'at least ' : ''}${n} ${n === 1 ? 'file' : 'files'} changed`
}

const isFine = (r: SourceResult): boolean => r.outcome === 'copied' || r.outcome === 'empty'
const isHeld = (r: SourceResult): boolean => r.outcome === 'skipped' && r.held === true
/** Does this source leave the night good? */
export const isGood = (r: SourceResult): boolean => isFine(r) || isHeld(r)

/** The night in one line. */
export function summaryLine(s: BackupStatus): string {
  const at = localTime(s.endedAt)
  const said: string[] = []
  if (s.ok) {
    said.push(`Backed up ${at}: ${filesChangedText(s)}, none failed.`)
    const held = s.sources.filter(isHeld).length
    if (held > 0) said.push(`${held} ${held === 1 ? 'folder is' : 'folders are'} held back at your word.`)
  } else {
    const bad = s.sources.filter(r => !isFine(r)).length
    if (s.sources.length === 0) said.push(`Backup ${at}: nothing was copied.`)
    else if (bad === 0) said.push(`Backup ${at}: every folder that was found is copied, but the backup is not complete.`)
    else said.push(`Backup ${at}: ${bad} of ${s.sources.length} folders ${bad === 1 ? 'was' : 'were'} not copied. Any earlier copy of ${bad === 1 ? 'it' : 'them'} is kept.`)
    if (s.problems.length > 0) said.push(`Problems: ${s.problems.join('; ')}.`)
  }
  const gone = s.gone.length
  if (gone === 1) said.push('1 folder copied before is no longer there; its copy is kept.')
  else if (gone > 1) said.push(`${gone} folders copied before are no longer there; their copy is kept.`)
  return said.join(' ')
}

const SKIPPED: Record<string, string> = {
  missing: 'its folder is not there',
  empty: 'it is empty and held files at its last good copy',
  shrank: 'it holds far fewer files than at its last good copy',
}

/** How one source ended, in a sentence. */
export function sourceLine(r: SourceResult): string {
  if (r.outcome === 'copied') return `${r.name}: copied.`
  if (r.outcome === 'empty') return `${r.name}: empty, nothing to copy.`
  if (isHeld(r)) return `${r.name}: not copied, at your word; its earlier copy is kept.`
  const why = r.why ?? 'no reason was recorded'
  return r.outcome === 'skipped' ? `${r.name}: not copied, ${SKIPPED[why] ?? why}.` : `${r.name}: failed, ${why}.`
}

/** A good backup older than this is trouble: a night was missed, with twelve hours to spare. */
export const STALE_AFTER_MS = 36 * 3_600_000

/**
 * The dashboard's line, or null when no backup was ever set up. Its dates are absolute, so it changes only
 * when a night ends or a good night grows too old: a task that stopped running must not go on reading
 * as a backup that works.
 */
export function dashboardLine(home: string, now: Date): string | null {
  if (!existsSync(configPath(home))) return existsSync(statusPath(home)) ? 'Backup: its settings are gone. See Notices.' : null
  // Silently: the tab asks every twenty seconds, and the line itself says that the record cannot be read.
  const s = readStatus(home, () => undefined)
  if (s === null) return existsSync(statusPath(home)) ? 'Backup: the record of the last night cannot be read.' : 'Backup: no night has run yet.'
  const good = lastGood(s)
  if (good === null) return 'Backup: no good backup yet. See Notices.'
  const fresh = now.getTime() - Date.parse(good) <= STALE_AFTER_MS
  if (!s.ok || !fresh) return `Backup: no good backup since ${localTime(good)}. See Notices.`
  const held = s.sources.filter(isHeld).length
  const heldText = held === 0 ? '' : `, ${held} ${held === 1 ? 'folder' : 'folders'} held back at your word`
  return `Backup: last good night ${localTime(good)}, ${filesChangedText(s)}${heldText}.`
}
