/**
 * engine/backup/run.ts: one night's backup, as a program of its own: it needs neither the engine nor
 * the daemon. A scheduled task starts it (scripts/backup-nightly.cmd).
 *
 *   bun --no-install engine/backup/run.ts                    back up now
 *   bun --no-install engine/backup/run.ts --plan             say what would be copied where; copy and write nothing
 *   bun --no-install engine/backup/run.ts --accept <name>    also copy the source <name> though it holds far fewer
 *                                                            files than before (repeatable); for an empty one: that is right
 *
 * A source that shrank, was emptied or is gone is not copied; a notice asks the owner whether that is right, and
 * the later nights do what the answer says. What vanished without a question is told in a notice of its own.
 *
 * Settings: `<CynCo home>/backup/config.json`. It only copies: it writes under the target, under
 * `<CynCo home>/backup/` and, for its questions and notices, in the notices folder, and nowhere else.
 *
 * Exit codes: 0 a good night (or a backup is already running), 1 something was not copied, 2 a bad
 * command line or settings that cannot be used.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { NOTICE_BODY_MAX, listNotices, postNotice, withdrawNotice } from '../notices.js'
import type { NoticeInput } from '../notices.js'
import { cyncoHome } from '../paths.js'
import { ActivityRegistry } from '../power/activity.js'
import { wireHoldAwake } from '../power/awake.js'
import { isLinkEntry } from '../realPath.js'
import { mirror } from './copy.js'
import type { MirrorEnd } from './copy.js'
import { stageDatabases } from './databases.js'
import { comparedFiles, mirrorVerdict, overlapFault, parseConfig, platformFault, under } from './plan.js'
import type { BackupConfig, CopyJob } from './plan.js'
import { backupDir, configPath, dayStamp, isGood, readStatus, sourceLine, statusPath, summaryLine, writeStatus } from './status.js'
import type { About, Asked, BackupStatus, SourceResult } from './status.js'
import { countFiles, expandSources } from './walk.js'

export type RunDeps = {
  home: string
  now: () => Date
  mirror: (job: CopyJob, opts: { logFile: string }) => Promise<MirrorEnd>
  /** Free bytes at the target, or null when that cannot be read. */
  freeBytes: (target: string) => number | null
  log: (line: string) => void
  accept?: string[]
  planOnly?: boolean
  isAlive?: (pid: number) => boolean
  /** Keeps the PC from falling asleep until the function it returns is called. */
  hold?: () => () => void
}

const USAGE = 'usage: bun --no-install engine/backup/run.ts [--plan] [--accept <source name>]...'
const GIB = 1024 ** 3
/** A lock this old is no running backup, whatever its number belongs to now. */
const LOCK_HOURS = 12

/** An error's code or kind: its message may name a path. */
const errorCode = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.name : 'no error code')
/** Is something running under this number? One this user may not signal is (EPERM). */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Staged databases and robocopy's logs. The CynCo home is itself a source, so DEFAULT_EXCLUDED_DIRS names this folder. */
const workDir = (home: string): string => join(backupDir(home), '.cynco-backup-work')
const lockPath = (home: string): string => join(backupDir(home), 'running.lock')

/** The databases source's own job, from its staging folder. */
function databaseJob(config: BackupConfig, home: string, name: string): CopyJob {
  return { name, from: join(workDir(home), 'staging', name), to: under(config.target, name), excludeDirs: [], excludeFiles: ['*.partial'] }
}

/** Is there a link at `p`? The listing of its folder decides; where that names no such entry, the entry itself. */
function isLink(p: string): boolean {
  return isLinkEntry(p) ?? lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() ?? false
}

function targetFault(config: BackupConfig, free: number | null): string | null {
  if (!existsSync(under(config.target, config.marker))) return 'the backup folder cannot be reached, or is not the folder expected'
  if (isLink(config.target)) return 'the backup folder is a link'
  if (free !== null && free < config.minFreeGB * GIB) return 'the backup folder is nearly full'
  return null
}

type Decision =
  | { act: 'copy'; files: number | null }
  | { act: 'empty'; files: number }
  | { act: 'skip'; files: number | null; why: About }
  | { act: 'fail'; why: string }

/**
 * The owner's yes to a source that is not as it was, or undefined when there is none. `tonight` is `--accept`, which
 * takes the source as it is. Otherwise it is an answer on the Notices tab, and that is a yes to what was asked and to
 * nothing else: a smaller folder may be copied unless it is cut to under half of the files shown since.
 */
type Accept = 'tonight' | { about: About; files: number } | undefined

/**
 * The copy of this source that stands at the target: its compared files (undefined when it holds none), or why the
 * mirror must not run. robocopy's /XJ guards the source only: at the target it writes and purges through a link.
 */
function lookAtCopy(config: BackupConfig, job: CopyJob): { files: number | undefined } | { fault: string } {
  const parts = job.name.split('/')
  const holdsLink = { fault: 'its copy in the backup holds a link, and the backup writes through none' }
  // A job named `repos/x` has a folder of ours above its copy.
  if (parts.some((_, i) => isLink(under(config.target, parts.slice(0, i + 1).join('/'))))) return holdsLink
  const copy = countFiles(job.to, job.excludeDirs)
  if (copy.links !== undefined) return holdsLink
  // A link may be in there, or the files a lost record is made up from.
  if (copy.unlisted !== undefined) return { fault: 'its copy in the backup could not be listed' }
  return { files: copy.files > 0 ? comparedFiles(copy) : undefined }
}

/** What tonight does with a source. Only `copy` may be mirrored: a mirror repeats a deletion. */
function decide(job: CopyJob, lastGood: number | undefined, accept: Accept): Decision {
  // It is on the PC, so "missing" would be the wrong thing to ask the owner about.
  if (isLink(job.from)) return { act: 'fail', why: 'its folder is a link' }
  const found = countFiles(job.from, job.excludeDirs)
  const yesTo = (about: About): { files: number } | null => (typeof accept === 'object' && accept.about === about ? accept : null)
  const verdict = mirrorVerdict(found, yesTo('shrank')?.files ?? lastGood, accept === 'tonight')
  if (verdict.copy) return { act: 'copy', files: found.unlisted === undefined ? comparedFiles(found) : null }
  // Not "empty" and not "smaller": files may be there that nobody could see.
  if (found.unlisted !== undefined) return { act: 'fail', why: 'its folders could not be listed' }
  if (verdict.why === 'empty' && (accept === 'tonight' || yesTo('empty') !== null || (lastGood ?? 0) === 0)) return { act: 'empty', files: 0 }
  return { act: 'skip', files: found.exists ? comparedFiles(found) : null, why: verdict.why }
}

/** Takes the lock and returns its text, or null when a backup is running. */
function takeLock(deps: RunDeps, at: string): string | null {
  const text = JSON.stringify({ pid: process.pid, at })
  mkdirSync(backupDir(deps.home), { recursive: true })
  for (let look = 1; ; look++) {
    const found = lockText(deps.home)
    if (found !== null && (look > 2 || lockIsLive(deps, found))) return null
    if (found !== null) {
      setLockAside(deps, found)
      continue
    }
    try {
      // `wx`: of two that start together only one makes the file.
      writeFileSync(lockPath(deps.home), text, { flag: 'wx' })
      return text
    } catch (e) {
      // Another backup was quicker: look at its lock.
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || look > 2) throw e
    }
  }
}

/**
 * Takes a lock nobody holds out of the way, by a name of our own: of two backups that saw the same one, only one gets
 * it. What was moved may by then be the fresh lock of the other, which is put back.
 */
function setLockAside(deps: RunDeps, judged: string): void {
  const aside = `${lockPath(deps.home)}.${randomUUID()}`
  try {
    renameSync(lockPath(deps.home), aside)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    return
  }
  try {
    const moved = readFileSync(aside, 'utf8')
    if (moved === judged) deps.log('the lock of an earlier backup was left behind; it is replaced')
    else writeFileSync(lockPath(deps.home), moved, { flag: 'wx' })
  } finally {
    rmSync(aside, { force: true })
  }
}

function lockText(home: string): string | null {
  try {
    return readFileSync(lockPath(home), 'utf8')
  } catch (e) {
    void e
    return null
  }
}

function lockIsLive(deps: RunDeps, text: string): boolean {
  let held: { pid?: unknown; at?: unknown } | null
  try {
    held = JSON.parse(text) as typeof held
  } catch (e) {
    // Half-written by a run that died in the middle of it.
    void e
    return false
  }
  if (typeof held?.pid !== 'number' || typeof held.at !== 'string') return false
  const hours = (deps.now().getTime() - Date.parse(held.at)) / 3_600_000
  return hours < LOCK_HOURS && (deps.isAlive ?? pidAlive)(held.pid)
}

/** Folder names on Windows do not differ by case: a folder whose case was changed is the same one. */
const sameName = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)
const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

/** Says what a night would do; stages nothing and writes nothing. */
function sayPlan(deps: RunDeps, config: BackupConfig, found: ReturnType<typeof expandSources>, accepted: ReadonlyMap<string, Accept>): void {
  const good = readStatus(deps.home)?.goodFiles ?? {}
  const free = deps.freeBytes(config.target)
  const fault = targetFault(config, free)
  deps.log(fault !== null ? `the target cannot be used: ${fault}` : `the target can be used${free === null ? ' (its free space could not be read)' : ''}`)
  for (const job of found.jobs) {
    const copy = fault === null ? lookAtCopy(config, job) : { files: undefined }
    const d: Decision = 'fault' in copy ? { act: 'fail', why: copy.fault } : decide(job, good[job.name] ?? copy.files, accepted.get(job.name))
    const what = d.act === 'copy' ? 'would be copied' : d.act === 'empty' ? 'nothing to copy' : `would not be copied (${d.why})`
    const files = d.act === 'fail' ? '' : `${count(d.files ?? 0, 'file')}, `
    deps.log(`${job.name}: ${job.from} -> ${job.to}: ${files}${what}`)
  }
  for (const d of found.databases) {
    const there = d.files.filter(f => existsSync(f)).length
    deps.log(`${d.name}: ${count(d.files.length, 'database')}, ${there} of them found -> ${under(config.target, d.name)}`)
  }
  for (const name of found.links) deps.log(`not looked into, a link: ${name}`)
  for (const note of found.notes) deps.log(`problem: ${note}`)
}

/** What one night has found out so far; it becomes the status, however the night ends. */
type Night = Pick<BackupStatus, 'sources' | 'problems' | 'notes' | 'goodFiles' | 'asked'> & {
  names: string[] | null
  /** What each source was compared with: its last good copy, or without a record of one the copy at the target. */
  compared: Map<string, number>
  /** Databases whose copy is far smaller than the one before. */
  smaller: Array<{ source: string; file: string }>
  /** Seen the night before, and in a place that could not be looked into tonight: nobody knows whether it is gone. */
  unknown: string[]
}

async function copySource(deps: RunDeps, config: BackupConfig, night: Night, job: CopyJob, accept: Accept): Promise<Omit<SourceResult, 'name' | 'ms'>> {
  const copy = lookAtCopy(config, job)
  if ('fault' in copy) return { outcome: 'failed', why: copy.fault, files: null, changed: null }
  // A record that was lost or damaged must not switch the rule off: this is then no first night.
  const lastGood = night.goodFiles[job.name] ?? copy.files
  if (lastGood !== undefined) night.compared.set(job.name, lastGood)
  const d = decide(job, lastGood, accept)
  if (d.act === 'fail') return { outcome: 'failed', why: d.why, files: null, changed: null }
  if (d.act === 'skip') {
    return { outcome: 'skipped', why: d.why, ...(isHeldBack(night.asked[job.name], d.why) ? { held: true } : {}), files: d.files, changed: null }
  }
  if (d.act === 'empty') {
    // The owner's word that it is right to be empty holds for the later nights too.
    if (accept !== undefined && lastGood !== undefined) night.goodFiles[job.name] = 0
    return { outcome: 'empty', files: 0, changed: 0 }
  }
  const logFile = join(workDir(deps.home), 'logs', `${job.name.replace(/[^a-z0-9._-]/g, '_')}.log`)
  const end = await deps.mirror(job, { logFile })
  if (!end.ok) return { outcome: 'failed', why: end.why ?? 'no reason was given', files: d.files, changed: end.changed }
  return { outcome: 'copied', files: d.files, changed: end.changed }
}

async function copyDatabases(deps: RunDeps, config: BackupConfig, night: Night, job: CopyJob, files: string[], accept: Accept): Promise<Omit<SourceResult, 'name' | 'ms'>> {
  const { failed, smaller } = stageDatabases(files, job.from)
  night.smaller.push(...smaller.map(file => ({ source: job.name, file })))
  if (failed.length === 0) return copySource(deps, config, night, job, accept)
  for (const f of failed) deps.log(`${job.name}: ${basename(f.file)} could not be saved: ${f.why}`)
  const why = `${count(failed.length, 'database')} could not be saved (${failed.map(f => basename(f.file)).join(', ')})`
  // The others still go: what stands in the staging folder is tonight's copy or an earlier whole one.
  const end = await copySource(deps, config, night, job, accept)
  return { ...end, outcome: 'failed', why: end.outcome === 'failed' ? `${why}, and ${end.why}` : why }
}

async function copyAll(deps: RunDeps, config: BackupConfig, night: Night, work: Array<{ job: CopyJob; databases?: string[] }>, accepted: ReadonlyMap<string, Accept>): Promise<void> {
  const free = deps.freeBytes(config.target)
  if (free === null) night.notes.push('the free space of the backup folder could not be read')
  const fault = targetFault(config, free)
  for (const { job, databases } of work) {
    const t0 = deps.now().getTime()
    let end: Omit<SourceResult, 'name' | 'ms'>
    try {
      if (fault !== null) end = { outcome: 'failed', why: fault, files: null, changed: null }
      else if (databases) end = await copyDatabases(deps, config, night, job, databases, accepted.get(job.name))
      else end = await copySource(deps, config, night, job, accepted.get(job.name))
    } catch (e) {
      end = { outcome: 'failed', why: `it stopped on an error (${errorCode(e)})`, files: null, changed: null }
    }
    const result: SourceResult = { name: job.name, ...end, ms: deps.now().getTime() - t0 }
    night.sources.push(result)
    if (result.outcome === 'copied' && result.files !== null) night.goodFiles[job.name] = result.files
    if (end.outcome !== 'copied' && end.outcome !== 'empty') deps.log(sourceLine(result))
  }
}

const QUESTIONS = 'backup-smaller-'
/** Why a notice could not be kept may name a path; its error code does not. */
const noticeFault = (why: string): string => /^[A-Z][A-Z0-9_]+(?=:)/.exec(why)?.[0] ?? why

/** An id for tonight's question about a source. A name that does not fit an id as it is gets a hash, so that two never share one. */
function questionId(name: string, now: Date): string {
  const plain = name.toLowerCase().replace(/[^a-z0-9-]/g, '-')
  const own = plain === name && name.length <= 56 ? name : `${plain.slice(0, 47)}-${createHash('sha256').update(name).digest('hex').slice(0, 8)}`
  return `${QUESTIONS}${own}-${dayStamp(now)}`
}

function question(id: string, source: string, about: About, files: number, before: number): NoticeInput {
  // A folder's name may be longer than a notice's title.
  const name = source.length > 120 ? `${source.slice(0, 117)}...` : source
  if (about === 'missing') {
    return {
      id, from: 'backup', title: `Backup: is ${name} gone on purpose?`,
      body: `The folder ${name} was copied before and is not on the PC now. Its copy in the backup is kept either way. If you removed or moved it on purpose, say so below and the backup stops asking about it.`,
      question: { text: 'Is it gone on purpose?', answers: [{ id: 'copy', label: 'Yes, it is gone on purpose' }, { id: 'keep', label: 'No, something is wrong' }] },
    }
  }
  const held = `The folder ${name} held ${count(before, 'file')} at its last good copy and`
  const kept = 'Nothing was copied from it tonight, so the backup still holds the earlier files'
  const keep = { id: 'keep', label: 'No, leave the backup as it is' }
  if (about === 'empty') {
    return {
      id, from: 'backup', title: `Backup: is ${name} meant to be empty?`,
      body: `${held} is empty now. ${kept}, and it keeps them whichever you answer, for as long as the folder is empty. If you emptied it on purpose, say so below and the backup stops asking about it.`,
      question: { text: 'Is the empty folder right?', answers: [{ id: 'copy', label: 'Yes, it is meant to be empty' }, keep] },
    }
  }
  return {
    id, from: 'backup', title: `Backup: is ${name} meant to be this much smaller?`,
    body: `${held} holds ${files} now. ${kept}. If you removed them on purpose, say so below and the next backup copies the folder as it is now.`,
    question: { text: 'Is the smaller folder right?', answers: [{ id: 'copy', label: 'Yes, copy it as it is now' }, keep] },
  }
}

/** How a question ended, or null while it is open or when it cannot be read. */
function questionEnd(home: string, id: string) {
  return listNotices(home, { prefix: id }).notices.find(n => n.id === id)?.closed ?? null
}

/** The questions as they stood after the last night, with what the owner has said since. */
function readAnswers(home: string, asked: BackupStatus['asked']): BackupStatus['asked'] {
  return Object.fromEntries(Object.entries(asked).map(([name, a]): [string, Asked] => {
    const end = questionEnd(home, a.id)
    if (end === null || !('answer' in end)) return [name, a]
    return [name, { ...a, said: end.answer === 'copy' ? 'yes' : 'no' }]
  }))
}

/** What the owner has said yes to, by source; `--accept` wins over an answer. */
function acceptances(asked: BackupStatus['asked'], onCommandLine: readonly string[]): Map<string, Accept> {
  const accepted = new Map<string, Accept>()
  for (const [name, a] of Object.entries(asked)) if (a.said === 'yes') accepted.set(name, { about: a.about, files: a.files })
  for (const name of onCommandLine) accepted.set(name, 'tonight')
  return accepted
}

/** Is a source that is not copied for this reason held back at the owner's word? */
function isHeldBack(a: Asked | undefined, why: About): boolean {
  return a?.said === 'no' || (a?.said === 'yes' && a.about === 'missing' && why === 'missing')
}

/** Asks about what is not as it was tonight, takes back what needs no answer any more, and returns the questions that stand. */
function settleQuestions(deps: RunDeps, night: Night): BackupStatus['asked'] {
  const { names } = night
  // The night stopped before it knew its sources.
  if (names === null) return night.asked
  const asked: BackupStatus['asked'] = {}
  const over = new Map<string, string>()
  for (const [name, a] of Object.entries(night.asked)) {
    if (names.includes(name) || night.unknown.includes(name)) asked[name] = a
    else over.set(a.id, 'The folder is no longer part of the backup.')
  }
  for (const r of night.sources) {
    const old = asked[r.name]
    const before = night.compared.get(r.name)
    if (r.outcome === 'copied' || r.outcome === 'empty') {
      if (old !== undefined) over.set(old.id, r.outcome === 'copied' ? 'The folder was copied.' : 'The empty folder is right.')
      delete asked[r.name]
    } else if (r.outcome === 'skipped' && before !== undefined && !(r.held && old?.said === 'yes')) {
      const about = r.why as About
      // An open question gets tonight's words and numbers. One that is closed stays closed, so asking again needs a
      // new id: after a no (the owner can still say yes, one press away), after a yes to something else than what is
      // there tonight, and after one that was taken back.
      const id = old === undefined || questionEnd(deps.home, old.id) !== null ? questionId(r.name, deps.now()) : old.id
      const kept = postNotice(deps.home, question(id, r.name, about, r.files ?? 0, before), deps.now)
      if (!kept.ok) deps.log(`the question about ${r.name} could not be asked (${noticeFault(kept.why)})`)
      // Closed already: a second backup on the day of the answer. What was said stands, and the next day asks.
      else if (kept.state !== 'closed') asked[r.name] = { id, files: r.files ?? 0, about, ...(old?.said === 'no' ? { said: 'no' } : {}) }
    }
  }
  const standing = new Set(Object.values(asked).map(a => a.id))
  const listed = listNotices(deps.home, { prefix: QUESTIONS })
  if (listed.errors.length > 0) deps.log('some of the questions asked earlier could not be read')
  for (const n of listed.notices) {
    if (n.closed !== null || standing.has(n.id)) continue
    const fault = withdrawNotice(deps.home, n.id, over.get(n.id) ?? 'This question no longer applies.', deps.now)
    if (fault !== null) deps.log(`an earlier question could not be taken back (${noticeFault(fault)})`)
  }
  return asked
}

const listed = (names: string[]): string => names.join(', ')

/**
 * What the owner should hear of though the night is good: folders that were copied before and are not found any more,
 * and databases that are far smaller. One notice, which asks nothing.
 */
function tellChanges(deps: RunDeps, config: BackupConfig, night: Night, found: ReturnType<typeof expandSources>, gone: string[]): void {
  // A folder the settings no longer name has not vanished: somebody has taken it out of them.
  const looked = gone.filter(name => config.sources.some(s => {
    if (!name.startsWith(`${s.name}/`) || !('each' in s || 'reposUnder' in s)) return false
    return !('reposUnder' in s) || !(s.skip ?? []).some(skip => sameName(`${s.name}/${skip}`, name))
  }))
  const isIn = (names: string[], name: string): boolean => names.some(n => sameName(n, name))
  const away = looked.filter(name => !isIn(found.links, name) && !isIn(found.noRepo, name))
  const said: string[] = []
  if (away.length === 1) {
    said.push(`This folder was copied before and is no longer on the PC: ${away[0]}. Its copy in the backup is kept. If you removed it yourself, nothing needs doing.`)
  } else if (away.length > 1) {
    said.push(`These folders were copied before and are no longer on the PC: ${listed(away)}. Their copies in the backup are kept. If you removed them yourself, nothing needs doing.`)
  }
  for (const name of looked.filter(n => isIn(found.links, n))) {
    said.push(`The folder ${name} was copied before and is a link to another place now. The backup follows no link, so it is not copied any more. Its copy in the backup is kept.`)
  }
  for (const name of looked.filter(n => isIn(found.noRepo, n))) {
    said.push(`The folder ${name} was copied before and holds no git repository now, so it is not copied any more. Its copy in the backup is kept.`)
  }
  for (const { source, file } of night.smaller) {
    said.push(`${source}: the database ${file} is far smaller than at the last backup. The larger copy is kept beside it in the backup as ${file}.larger.`)
  }
  if (said.length === 0) return
  // Each change is said once, so a second backup of the day must not write over what the first one said.
  const day = `backup-noticed-${dayStamp(deps.now())}`
  const taken = new Set(listNotices(deps.home, { prefix: day }).notices.map(n => n.id))
  let id = day
  for (let n = 2; taken.has(id); n++) id = `${day}-${n}`
  const kept = postNotice(deps.home, { id, from: 'backup', title: 'The backup noticed a change', body: said.join('\n').slice(0, NOTICE_BODY_MAX) }, deps.now)
  if (!kept.ok) deps.log(`the notice about what has changed could not be kept (${noticeFault(kept.why)})`)
}

/** One night. Returns the exit code; the head of this file says what each means. */
export async function runBackup(deps: RunDeps): Promise<0 | 1 | 2> {
  const cannotUse = (why: string): 2 => { deps.log(`the settings cannot be used: ${why}`); return 2 }
  let text: string
  try {
    text = readFileSync(configPath(deps.home), 'utf8')
  } catch (e) {
    if (errorCode(e) !== 'ENOENT') return cannotUse(`the settings file cannot be read (${errorCode(e)})`)
    deps.log('no backup is set up: there is no settings file')
    return 2
  }
  const parsed = parseConfig(text)
  if (!parsed.ok) return cannotUse(parsed.why)
  const { config } = parsed
  const unfit = platformFault(config)
  if (unfit !== null) return cannotUse(unfit)
  const byHand = deps.accept ?? []

  /** Tonight's jobs, or why these settings must not run. */
  const look = () => {
    const found = expandSources(config)
    const work = [
      ...found.jobs.map(job => ({ job })),
      ...found.databases.map(d => ({ job: databaseJob(config, deps.home, d.name), databases: d.files })),
    ]
    const names = work.map(w => w.job.name)
    for (const name of byHand) if (!names.includes(name)) deps.log(`no source is named ${name}, so accepting it changes nothing`)
    return { found, work, names, overlap: overlapFault(config, work.map(w => w.job)) }
  }

  if (deps.planOnly) {
    const { found, overlap } = look()
    if (overlap !== null) return cannotUse(overlap)
    sayPlan(deps, config, found, acceptances(readAnswers(deps.home, readStatus(deps.home)?.asked ?? {}), byHand))
    return 0
  }

  const startedAt = deps.now().toISOString()
  const lock = takeLock(deps, startedAt)
  if (lock === null) {
    deps.log('a backup is already running')
    return 0
  }
  let release: () => void = () => undefined
  try {
    try {
      release = deps.hold?.() ?? release
    } catch (e) {
      deps.log(`the PC could not be kept awake for the backup (${errorCode(e)})`)
    }
    const before = readStatus(deps.home)
    const seenBefore = before?.seen ?? []
    let overlaps = false
    let tonight: ReturnType<typeof expandSources> | null = null
    const night: Night = {
      sources: [], problems: [], notes: [], goodFiles: { ...before?.goodFiles }, asked: readAnswers(deps.home, before?.asked ?? {}),
      names: null, compared: new Map(), smaller: [], unknown: [],
    }
    if (before === null && existsSync(statusPath(deps.home))) {
      night.problems.push('the record of the earlier nights could not be read, so each folder was compared with its copy in the backup')
    }
    try {
      const { found, work, names, overlap } = look()
      if (overlap !== null) {
        // The paths go to the log. The owner reads the status, on the Notices tab and the phone.
        cannotUse(overlap)
        overlaps = true
        night.problems.push('the backup folder lies inside a folder that is to be copied, or the other way round')
      } else {
        night.names = names
        night.unknown = seenBefore.filter(name => !names.includes(name) && found.unlisted.some(u => name === u || name.startsWith(`${u}/`)))
        for (const { name } of config.sources) {
          const links = found.links.filter(l => l.startsWith(`${name}/`)).length
          if (links > 0) night.notes.push(`${name}: ${links} ${links === 1 ? 'folder is a link and is' : 'folders are links and are'} not looked into`)
        }
        tonight = found
        night.problems.push(...found.notes)
        await copyAll(deps, config, night, work, acceptances(night.asked, byHand))
      }
    } catch (e) {
      night.problems.push(`the backup stopped on an error (${errorCode(e)})`)
    }
    const endedAt = deps.now().toISOString()
    const ok = night.problems.length === 0 && night.sources.every(isGood)
    const asked = settleQuestions(deps, night)
    const { names, compared: _compared, smaller: _smaller, unknown, ...rest } = night
    const gone = names === null ? [] : seenBefore.filter(name => !unknown.includes(name) && !names.some(n => sameName(n, name)))
    if (tonight !== null) tellChanges(deps, config, night, tonight, gone)
    const status: BackupStatus = {
      v: 1, startedAt, endedAt, ok, ...rest, asked,
      lastGoodAt: ok ? endedAt : before?.lastGoodAt ?? null,
      seen: names === null ? seenBefore : [...names, ...unknown],
      gone,
    }
    deps.log(summaryLine(status))
    writeStatus(deps.home, status)
    return overlaps ? 2 : ok ? 0 : 1
  } finally {
    try {
      release()
    } finally {
      // Only our own: a backup that found this one too old has put its own in place.
      if (lockText(deps.home) === lock) rmSync(lockPath(deps.home), { force: true })
    }
  }
}

/**
 * The free bytes of a folder from what statfs answered, or null when the answer cannot be one. The system call
 * behind it counts blocks in 32 bits, and a share of several terabytes has more: asked for plain numbers, Bun
 * answered -1 for the real share, which read as "nearly full" and would have stopped every night (F356). A count
 * that is negative is therefore "not known". Asked for big numbers the answer is the most the count holds (4 TiB
 * for blocks of 1 KiB) when more is free, and exact when less is, which is all the check of `minFreeGB` needs.
 */
export function freeFrom(at: { bavail: number | bigint; bsize: number | bigint }): number | null {
  const blocks = Number(at.bavail)
  const size = Number(at.bsize)
  if (!Number.isFinite(blocks) || !Number.isFinite(size) || blocks < 0 || size <= 0) return null
  return blocks * size
}

function freeBytes(target: string): number | null {
  try {
    return freeFrom(statfsSync(target, { bigint: true }))
  } catch (e) {
    void e
    return null
  }
}

/** Keeps Windows from sleeping in the middle of a copy; the helper that does it also ends when this process is gone. */
function holdAwake(log: (line: string) => void): () => void {
  const registry = new ActivityRegistry()
  const unwire = wireHoldAwake(registry, { log })
  const end = registry.begin('oneshot', 'backup')
  return () => {
    end()
    unwire()
  }
}

/** The command line, or null when it is not one. */
function readArgs(argv: readonly string[]): { planOnly: boolean; accept: string[] } | null {
  const read = { planOnly: false, accept: [] as string[] }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--plan') read.planOnly = true
    else if (argv[i] === '--accept' && argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('--')) read.accept.push(argv[++i]!)
    else return null
  }
  return read
}

if (import.meta.main) {
  const args = readArgs(process.argv.slice(2))
  const log = (line: string): void => console.log(`[backup] ${line}`)
  const run = args === null
    ? (console.log(USAGE), Promise.resolve(2))
    : runBackup({ home: cyncoHome(), now: () => new Date(), mirror, freeBytes, log, hold: () => holdAwake(log), ...args })
  run.then(code => process.exit(code), e => { log(`the backup stopped on an error (${errorCode(e)}), and its status could not be written`); process.exit(1) })
}
