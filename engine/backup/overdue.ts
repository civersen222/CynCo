/**
 * engine/backup/overdue.ts: tells the owner when the nightly backup has trouble or has stopped.
 *
 * The daemon asks once an hour (`housekeep`, engine/daemon/main.ts). The runner cannot say that it did
 * not run, so this reads what it left: the settings file and the status file. Trouble is one open
 * notice, taken back when it is over; after three nights without a good backup also a page a day.
 * Where no backup was ever set up it says nothing; settings that were there and are gone are trouble. It copies
 * nothing and starts nothing.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { NOTICE_BODY_MAX, listNotices, postNotice, withdrawNotice } from '../notices.js'
import { parseConfig, platformFault } from './plan.js'
import { STALE_AFTER_MS, configPath, dayStamp, lastGood, localTime, readStatus, sourceLine, statusPath, summaryLine } from './status.js'
import type { BackupStatus } from './status.js'

/** `at` is when the settings file was last written; `fault` is why it cannot be used. */
type Settings = { at: Date; fault: string | null }
export type OverdueVerdict = { state: 'not-set-up' } | { state: 'fine' } | { state: 'trouble'; since: Date; lines: string[] }

const PREFIX = 'backup-trouble-'
const TITLE = 'The nightly backup needs a look'
const PAGE_KEY = 'backup-overdue'
const PAGE_TITLE = 'CynCo: no complete backup for three nights'
/** Three nights, and twelve hours for the third to end, or to run late after days away. */
const PAGE_AFTER_MS = 84 * 3_600_000
const SEEN_KEY = 'backup-settings-seen'
const DAY_MS = 24 * 3_600_000
const WHEN_IT_RUNS = 'The nightly backup runs only while you are signed in to Windows, and only while the PC is on.'

/**
 * When this daemon last saw settings, beside the entry in its record of pages: that one is dropped when it is a day
 * old (`saveLastPaged`), and the settings must be missed for longer than that.
 */
const seenBy = new WeakMap<Map<string, number>, number>()

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/**
 * What the settings and the last night say. `since` is the last good backup, or the settings file when there was none;
 * with no settings, the last backup's end or when the settings were last seen (`settingsSeen`). Pure.
 */
export function overdueVerdict(o: { config: Settings | null; status: BackupStatus | null; statusUnreadable: boolean; settingsSeen?: Date | null; now: Date }): OverdueVerdict {
  const { config, status, now } = o
  if (config === null) {
    const seen = o.settingsSeen ?? null
    if (status === null && !o.statusUnreadable && seen === null) return { state: 'not-set-up' }
    const at = status === null ? seen ?? now : new Date(lastGood(status) ?? status.endedAt)
    return { state: 'trouble', since: at, lines: ['The settings of the backup are gone, so no backup can run until they are put back.'] }
  }
  const isOld = (at: Date): boolean => now.getTime() - at.getTime() > STALE_AFTER_MS
  const good = status && lastGood(status)
  const since = good === null ? config.at : new Date(good)
  const lines: string[] = []
  if (config.fault !== null) lines.push(`The settings of the backup cannot be used: ${config.fault}. No backup can run until that is put right.`)
  if (o.statusUnreadable) lines.push('The record of the last backup cannot be read, so nobody can say whether it was good. The next backup writes a new one.')
  if (status !== null && !status.ok) {
    lines.push(summaryLine(status), ...status.sources.filter(r => r.outcome !== 'copied' && r.outcome !== 'empty').map(sourceLine))
  }
  // With an unreadable record it is not known that no backup was good.
  if (isOld(since) && !o.statusUnreadable) {
    const setUp = `it was set up on ${localTime(config.at).slice(0, 10)}`
    const stopped = config.fault === null && (status === null || isOld(new Date(status.endedAt)))
    if (stopped && status !== null && !status.ok) lines.push(`No backup has run since ${localTime(status.endedAt)}. ${WHEN_IT_RUNS}`)
    else if (stopped) lines.push(`No backup has finished since ${good === null ? setUp : localTime(since)}. ${WHEN_IT_RUNS}`)
    else if (good === null) lines.push(`No complete backup is on record since ${setUp}.`)
    else lines.push(`The last complete backup was on ${localTime(since).replace(' ', ' at ')}.`)
  }
  return lines.length === 0 ? { state: 'fine' } : { state: 'trouble', since, lines }
}

/** When this daemon last saw a settings file, or null; `config` is what it sees now. */
function settingsSeen(record: Map<string, number>, config: Settings | null, at: number): Date | null {
  if (config !== null) {
    record.set(SEEN_KEY, at)
    seenBy.set(record, at)
    return new Date(at)
  }
  const seen = seenBy.get(record) ?? record.get(SEEN_KEY)
  return seen === undefined ? null : new Date(seen)
}

/** The settings file, or null when there is none. */
function readSettings(home: string, now: Date): Settings | null {
  let at = now
  try {
    at = statSync(configPath(home)).mtime
    const parsed = parseConfig(readFileSync(configPath(home), 'utf8'))
    return { at, fault: parsed.ok ? platformFault(parsed.config) : parsed.why }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? 'no error code'
    return code === 'ENOENT' ? null : { at, fault: `the settings file cannot be read (${code})` }
  }
}

export type BackupCheckDeps = {
  home: string
  now: () => number
  /** When each page was last sent; shared with the daemon's other pages. */
  lastPaged: Map<string, number>
  save: (lastPaged: Map<string, number>) => void
  /** Sends one page; resolves whether the server took it. */
  publish: (p: { title: string; message: string }) => Promise<boolean>
  log?: (line: string) => void
}

function say(home: string, trouble: { since: Date; lines: string[] }, now: Date, log: (line: string) => void): void {
  const id = `${PREFIX}${dayStamp(trouble.since)}`
  // A longer body would be refused, and nothing said at all.
  const body = trouble.lines.join('\n').slice(0, NOTICE_BODY_MAX)
  const listed = listNotices(home, { prefix: PREFIX }).notices
  const open = listed.find(n => n.closed === null)
  // The owner has read one today: the rest of the day says nothing more, however often this is asked.
  const readToday = listed.some(n => n.closed !== null && 'answer' in n.closed && dayStamp(new Date(n.closed.at)) === dayStamp(now))
  if (open === undefined && readToday) return
  // One that is still open gets the new words. One marked seen stays closed, so a new day gets an id of its own.
  for (const use of [open?.id ?? id, `${id}-${dayStamp(now)}`]) {
    const kept = postNotice(home, { id: use, from: 'backup', title: TITLE, body }, () => now)
    if (!kept.ok) log(`[backup-check] the notice could not be kept: ${kept.why}`)
    if (!kept.ok || kept.state !== 'closed') return
  }
}

function takeBack(home: string, why: string, now: Date, log: (line: string) => void): void {
  for (const open of listNotices(home, { prefix: PREFIX }).notices.filter(n => n.closed === null)) {
    const fault = withdrawNotice(home, open.id, why, () => now)
    if (fault !== null) log(`[backup-check] ${open.id} could not be taken back: ${fault}`)
  }
}

/** One page a day while it lasts; one that was not taken is tried again an hour later. */
async function page(deps: BackupCheckDeps, trouble: { since: Date; lines: string[] }, now: number, log: (line: string) => void): Promise<void> {
  if (now - trouble.since.getTime() <= PAGE_AFTER_MS) return
  const last = deps.lastPaged.get(PAGE_KEY)
  if (last !== undefined && now - last < DAY_MS) return
  let sent = false
  let why = 'the server did not take it'
  try {
    sent = await deps.publish({ title: PAGE_TITLE, message: `${trouble.lines[0]} Open the Notices tab on the dashboard.` })
  } catch (e) {
    why = errorText(e)
  }
  if (!sent) return log(`[backup-check] the page was not sent: ${why}`)
  deps.lastPaged.set(PAGE_KEY, now)
  deps.save(deps.lastPaged)
}

/** The daemon's hook. Never throws; what goes wrong is a line in the log. */
export async function backupCheck(deps: BackupCheckDeps): Promise<void> {
  const log = deps.log ?? ((line: string) => console.log(line))
  try {
    const at = deps.now()
    const now = new Date(at)
    const config = readSettings(deps.home, now)
    const status = readStatus(deps.home)
    const statusUnreadable = status === null && existsSync(statusPath(deps.home))
    // A record that cannot be read still says when a backup last wrote it.
    const seen = settingsSeen(deps.lastPaged, config, at) ?? (statusUnreadable ? statSync(statusPath(deps.home)).mtime : null)
    const verdict = overdueVerdict({ config, status, statusUnreadable, settingsSeen: seen, now })
    if (verdict.state === 'not-set-up') return takeBack(deps.home, 'The backup is no longer set up.', now, log)
    if (verdict.state === 'fine') return takeBack(deps.home, 'A backup has finished again.', now, log)
    say(deps.home, verdict, now, log)
    await page(deps, verdict, at, log)
  } catch (e) {
    log(`[backup-check] the check failed: ${errorText(e)}`)
  }
}
