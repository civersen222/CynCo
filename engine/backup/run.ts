/**
 * engine/backup/run.ts: one night's backup, as a program of its own: it needs neither the engine nor
 * the daemon. A scheduled task starts it (scripts/backup-nightly.cmd).
 *
 *   bun --no-install engine/backup/run.ts                    back up now
 *   bun --no-install engine/backup/run.ts --plan             say what would be copied where; copy and write nothing
 *   bun --no-install engine/backup/run.ts --accept <name>    also copy the source <name> though it holds far fewer
 *                                                            files than before (repeatable); for an empty one: that is right
 *
 * A source that shrank or was emptied is not copied; a notice asks the owner whether that is right, and
 * a later night does what the answer says.
 *
 * Settings: `<CynCo home>/backup/config.json`. It only copies: it writes under the target, under
 * `<CynCo home>/backup/` and, for its questions, in the notices folder, and nowhere else.
 *
 * Exit codes: 0 a good night (or a backup is already running), 1 something was not copied, 2 a bad
 * command line or settings that cannot be used.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { listNotices, postNotice, withdrawNotice } from '../notices.js'
import type { NoticeInput } from '../notices.js'
import { cyncoHome } from '../paths.js'
import { mirror } from './copy.js'
import type { MirrorEnd } from './copy.js'
import { stageDatabases } from './databases.js'
import { comparedFiles, mirrorVerdict, overlapFault, parseConfig, under } from './plan.js'
import type { BackupConfig, CopyJob } from './plan.js'
import { backupDir, configPath, dayStamp, readStatus, sourceLine, statusPath, summaryLine, writeStatus } from './status.js'
import type { BackupStatus, SourceResult } from './status.js'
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
}

const USAGE = 'usage: bun --no-install engine/backup/run.ts [--plan] [--accept <source name>]...'
const GIB = 1024 ** 3
/** A lock this old is no running backup, whatever its number belongs to now. */
const LOCK_HOURS = 12
/** Under this many files at the last good copy, a source that is empty tonight is an ordinary thing. */
const EMPTY_RULE_FROM = 20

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

function targetFault(config: BackupConfig, free: number | null): string | null {
  if (!existsSync(under(config.target, config.marker))) return 'the backup folder cannot be reached, or is not the folder expected'
  if (free !== null && free < config.minFreeGB * GIB) return 'the backup folder is nearly full'
  return null
}

type Decision = { act: 'copy'; files: number } | { act: 'empty'; files: number } | { act: 'skip'; files: number | null; why: string } | { act: 'fail'; why: string }

/**
 * The owner's yes to a source that shrank or was emptied, or undefined when there is none. `null` is `--accept`,
 * which takes the source as it is tonight. A number is the files the question on the Notices tab showed: the yes is
 * for that folder, and one cut to under half of it since is asked about again.
 */
type Accept = number | null | undefined

/** What tonight does with a source. Only `copy` may be mirrored: a mirror repeats a deletion. */
function decide(job: CopyJob, lastGood: number | undefined, accept: Accept): Decision {
  const found = countFiles(job.from, job.excludeDirs)
  // Not "empty": files may be there that nobody could see.
  if (found.files === 0 && found.unlisted !== undefined) return { act: 'fail', why: 'its folders could not be listed' }
  // A yes on the Notices tab is judged against the number it showed; --accept takes the source as it is.
  const verdict = typeof accept === 'number' ? mirrorVerdict(found, accept, false) : mirrorVerdict(found, lastGood, accept === null)
  if (verdict.copy) return { act: 'copy', files: comparedFiles(found) }
  // A yes to a smaller folder is not a yes to an empty one.
  const emptyIsRight = accept === null || accept === 0
  if (verdict.why === 'empty' && (emptyIsRight || (lastGood ?? 0) < EMPTY_RULE_FROM)) return { act: 'empty', files: 0 }
  return { act: 'skip', files: found.exists ? comparedFiles(found) : null, why: verdict.why }
}

/** Takes the lock and returns its text, or null when a backup is running. */
function takeLock(deps: RunDeps, at: string): string | null {
  const text = JSON.stringify({ pid: process.pid, at })
  mkdirSync(backupDir(deps.home), { recursive: true })
  for (let look = 1; ; look++) {
    try {
      // `wx`: of two that start together only one makes the file.
      writeFileSync(lockPath(deps.home), text, { flag: 'wx' })
      return text
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    if (look > 1 || lockIsLive(deps)) return null
    deps.log('the lock of an earlier backup was left behind; it is replaced')
    rmSync(lockPath(deps.home), { force: true })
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

function lockIsLive(deps: RunDeps): boolean {
  let held: { pid?: unknown; at?: unknown } | null
  try {
    held = JSON.parse(lockText(deps.home) ?? 'null') as typeof held
  } catch (e) {
    // Half-written by a run that died in the middle of it.
    void e
    return false
  }
  if (typeof held?.pid !== 'number' || typeof held.at !== 'string') return false
  const hours = (deps.now().getTime() - Date.parse(held.at)) / 3_600_000
  return hours < LOCK_HOURS && (deps.isAlive ?? pidAlive)(held.pid)
}

const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`

/** Says what a night would do; stages nothing and writes nothing. */
function sayPlan(deps: RunDeps, config: BackupConfig, found: ReturnType<typeof expandSources>, accepted: ReadonlyMap<string, number | null>): void {
  const good = readStatus(deps.home)?.goodFiles ?? {}
  const free = deps.freeBytes(config.target)
  const fault = targetFault(config, free)
  deps.log(fault !== null ? `the target cannot be used: ${fault}` : `the target can be used${free === null ? ' (its free space could not be read)' : ''}`)
  for (const job of found.jobs) {
    const d = decide(job, good[job.name], accepted.get(job.name))
    const what = d.act === 'copy' ? 'would be copied' : d.act === 'empty' ? 'nothing to copy' : `would not be copied (${d.why})`
    const files = d.act === 'fail' ? '' : `${count(d.files ?? 0, 'file')}, `
    deps.log(`${job.name}: ${job.from} -> ${job.to}: ${files}${what}`)
  }
  for (const d of found.databases) {
    const there = d.files.filter(f => existsSync(f)).length
    deps.log(`${d.name}: ${count(d.files.length, 'database')}, ${there} of them found -> ${under(config.target, d.name)}`)
  }
  for (const note of found.notes) deps.log(`problem: ${note}`)
}

/** What one night has found out so far; it becomes the status, however the night ends. */
type Night = Pick<BackupStatus, 'sources' | 'problems' | 'notes' | 'goodFiles'> & { names: string[] | null }

async function copySource(deps: RunDeps, night: Night, job: CopyJob, accept: Accept): Promise<Omit<SourceResult, 'name' | 'ms'>> {
  const d = decide(job, night.goodFiles[job.name], accept)
  if (d.act === 'fail') return { outcome: 'failed', why: d.why, files: null, changed: null }
  if (d.act === 'skip') return { outcome: 'skipped', why: d.why, files: d.files, changed: null }
  if (d.act === 'empty') {
    // The owner's word that it is right to be empty holds for the later nights too.
    if (accept !== undefined && night.goodFiles[job.name] !== undefined) night.goodFiles[job.name] = 0
    return { outcome: 'empty', files: 0, changed: 0 }
  }
  const logFile = join(workDir(deps.home), 'logs', `${job.name.replace(/[^a-z0-9._-]/g, '_')}.log`)
  const end = await deps.mirror(job, { logFile })
  if (!end.ok) return { outcome: 'failed', why: end.why ?? 'no reason was given', files: d.files, changed: end.changed }
  return { outcome: 'copied', files: d.files, changed: end.changed }
}

async function copyDatabases(deps: RunDeps, night: Night, job: CopyJob, files: string[], accept: Accept): Promise<Omit<SourceResult, 'name' | 'ms'>> {
  const { failed } = stageDatabases(files, job.from)
  if (failed.length === 0) return copySource(deps, night, job, accept)
  for (const f of failed) deps.log(`${job.name}: ${basename(f.file)} could not be saved: ${f.why}`)
  const why = `${count(failed.length, 'database')} could not be saved (${failed.map(f => basename(f.file)).join(', ')})`
  // The others still go: what stands in the staging folder is tonight's copy or an earlier whole one.
  const end = await copySource(deps, night, job, accept)
  return { ...end, outcome: 'failed', why: end.outcome === 'failed' ? `${why}, and ${end.why}` : why }
}

async function copyAll(deps: RunDeps, config: BackupConfig, night: Night, work: Array<{ job: CopyJob; databases?: string[] }>, accepted: ReadonlyMap<string, number | null>): Promise<void> {
  const free = deps.freeBytes(config.target)
  if (free === null) night.notes.push('the free space of the backup folder could not be read')
  const fault = targetFault(config, free)
  for (const { job, databases } of work) {
    const t0 = deps.now().getTime()
    let end: Omit<SourceResult, 'name' | 'ms'>
    try {
      if (fault !== null) end = { outcome: 'failed', why: fault, files: null, changed: null }
      else if (databases) end = await copyDatabases(deps, night, job, databases, accepted.get(job.name))
      else end = await copySource(deps, night, job, accepted.get(job.name))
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

/** An id for tonight's question about a source. A name that does not fit an id as it is gets a hash, so that two never share one. */
function questionId(name: string, now: Date): string {
  const plain = name.toLowerCase().replace(/[^a-z0-9-]/g, '-')
  const own = plain === name && name.length <= 56 ? name : `${plain.slice(0, 47)}-${createHash('sha256').update(name).digest('hex').slice(0, 8)}`
  return `${QUESTIONS}${own}-${dayStamp(now)}`
}

function question(id: string, r: SourceResult, before: number): NoticeInput {
  // A folder's name may be longer than a notice's title.
  const name = r.name.length > 120 ? `${r.name.slice(0, 117)}...` : r.name
  const held = `The folder ${name} held ${before} files at its last good copy and`
  const kept = 'Nothing was copied from it tonight, so the backup still holds the earlier files'
  const keep = { id: 'keep', label: 'No, leave the backup as it is' }
  if (r.why === 'empty') {
    return {
      id, from: 'backup', title: `Backup: is ${name} meant to be empty?`,
      body: `${held} is empty now. ${kept}, and it keeps them whichever you answer, for as long as the folder is empty. If you emptied it on purpose, say so below and the backup stops asking about it.`,
      question: { text: 'Is the empty folder right?', answers: [{ id: 'copy', label: 'Yes, it is meant to be empty' }, keep] },
    }
  }
  return {
    id, from: 'backup', title: `Backup: is ${name} meant to be this much smaller?`,
    body: `${held} holds ${r.files ?? 0} now. ${kept}. If you removed them on purpose, say so below and the next backup copies the folder as it is now.`,
    question: { text: 'Is the smaller folder right?', answers: [{ id: 'copy', label: 'Yes, copy it as it is now' }, keep] },
  }
}

/** How a question ended, or null while it is open or when it cannot be read. */
function questionEnd(home: string, id: string) {
  return listNotices(home, { prefix: id }).notices.find(n => n.id === id)?.closed ?? null
}

/** The sources the owner has said yes to on the Notices tab, each with the files its question showed. */
function answeredYes(home: string, asked: BackupStatus['asked']): Array<[string, number]> {
  return Object.entries(asked).flatMap(([name, a]): Array<[string, number]> => {
    const end = questionEnd(home, a.id)
    return end !== null && 'answer' in end && end.answer === 'copy' ? [[name, a.files]] : []
  })
}

/** Asks about what shrank tonight, takes back what needs no answer any more, and returns the questions that stand. */
function settleQuestions(deps: RunDeps, night: Night, before: BackupStatus['asked']): BackupStatus['asked'] {
  const { names } = night
  // The night stopped before it knew its sources.
  if (names === null) return before
  // Why a notice fails may name a path; its error code does not.
  const reason = (why: string): string => /^[A-Z][A-Z0-9_]+(?=:)/.exec(why)?.[0] ?? why
  const asked: BackupStatus['asked'] = {}
  const over = new Map<string, string>()
  for (const [name, a] of Object.entries(before)) {
    if (names.includes(name)) asked[name] = a
    else over.set(a.id, 'The folder is no longer part of the backup.')
  }
  for (const r of night.sources) {
    const id = asked[r.name]?.id
    if (r.outcome === 'copied' || r.outcome === 'empty') {
      if (id !== undefined) over.set(id, r.outcome === 'copied' ? 'The folder was copied.' : 'The empty folder is right.')
      delete asked[r.name]
    } else if (r.outcome === 'skipped' && (r.why === 'shrank' || r.why === 'empty')) {
      const end = id === undefined ? null : questionEnd(deps.home, id)
      // An open question gets tonight's numbers. One that is closed stays closed, so asking again needs a new id:
      // after a no (the owner can still say yes, one press away), after a yes that was for more files than are
      // left tonight, and after one that was taken back.
      const use = id === undefined || end !== null ? questionId(r.name, deps.now()) : id
      const kept = postNotice(deps.home, question(use, r, night.goodFiles[r.name] ?? 0), deps.now)
      if (!kept.ok) deps.log(`the question about ${r.name} could not be asked (${reason(kept.why)})`)
      else if (kept.state !== 'closed') asked[r.name] = { id: use, files: r.files ?? 0 }
      else delete asked[r.name]
    }
  }
  const standing = new Set(Object.values(asked).map(a => a.id))
  const listed = listNotices(deps.home, { prefix: QUESTIONS })
  if (listed.errors.length > 0) deps.log('some of the questions asked earlier could not be read')
  for (const n of listed.notices) {
    if (n.closed !== null || standing.has(n.id)) continue
    const fault = withdrawNotice(deps.home, n.id, over.get(n.id) ?? 'This question no longer applies.', deps.now)
    if (fault !== null) deps.log(`an earlier question could not be taken back (${reason(fault)})`)
  }
  return asked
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
  const accepted = new Map<string, number | null>((deps.accept ?? []).map(name => [name, null]))

  /** Tonight's jobs, or why these settings must not run. */
  const look = () => {
    const found = expandSources(config)
    const work = [
      ...found.jobs.map(job => ({ job })),
      ...found.databases.map(d => ({ job: databaseJob(config, deps.home, d.name), databases: d.files })),
    ]
    const names = work.map(w => w.job.name)
    for (const name of accepted.keys()) if (!names.includes(name)) deps.log(`no source is named ${name}, so accepting it changes nothing`)
    return { found, work, names, overlap: overlapFault(config, work.map(w => w.job)) }
  }

  if (deps.planOnly) {
    const { found, overlap } = look()
    if (overlap !== null) return cannotUse(overlap)
    sayPlan(deps, config, found, accepted)
    return 0
  }

  const startedAt = deps.now().toISOString()
  const lock = takeLock(deps, startedAt)
  if (lock === null) {
    deps.log('a backup is already running')
    return 0
  }
  try {
    const before = readStatus(deps.home)
    const night: Night = { sources: [], problems: [], notes: [], goodFiles: { ...before?.goodFiles }, names: null }
    // Without the record a source that shrank cannot be told from one that was always small.
    if (before === null && existsSync(statusPath(deps.home))) {
      night.problems.push('the record of the earlier nights could not be read, so nothing could be compared with it')
    }
    try {
      const { found, work, names, overlap } = look()
      if (overlap !== null) return cannotUse(overlap)
      night.names = names
      // --accept wins over an answer: it takes the source as it is.
      for (const [name, files] of answeredYes(deps.home, before?.asked ?? {})) if (!accepted.has(name)) accepted.set(name, files)
      night.problems.push(...found.notes)
      await copyAll(deps, config, night, work, accepted)
    } catch (e) {
      night.problems.push(`the backup stopped on an error (${errorCode(e)})`)
    }
    const endedAt = deps.now().toISOString()
    const ok = night.problems.length === 0 && night.sources.every(r => r.outcome === 'copied' || r.outcome === 'empty')
    const seenBefore = before?.seen ?? []
    const asked = settleQuestions(deps, night, before?.asked ?? {})
    const { names, ...rest } = night
    const status: BackupStatus = {
      v: 1, startedAt, endedAt, ok, ...rest,
      lastGoodAt: ok ? endedAt : before?.lastGoodAt ?? null,
      seen: names ?? seenBefore,
      gone: names === null ? [] : seenBefore.filter(name => !names.includes(name)),
      asked,
    }
    deps.log(summaryLine(status))
    writeStatus(deps.home, status)
    return ok ? 0 : 1
  } finally {
    // Only our own: a backup that found this one too old has put its own in place.
    if (lockText(deps.home) === lock) rmSync(lockPath(deps.home), { force: true })
  }
}

function freeBytes(target: string): number | null {
  try {
    const at = statfsSync(target)
    return at.bavail * at.bsize
  } catch (e) {
    void e
    return null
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
    : runBackup({ home: cyncoHome(), now: () => new Date(), mirror, freeBytes, log, ...args })
  run.then(code => process.exit(code), e => { log(`the backup stopped on an error (${errorCode(e)}), and its status could not be written`); process.exit(1) })
}
