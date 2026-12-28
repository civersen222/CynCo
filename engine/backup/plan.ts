/**
 * engine/backup/plan.ts: what the nightly backup copies, and when it must not. Pure: nothing here
 * reads the disk, starts a process or looks at a clock. The walk is walk.ts.
 *
 * The backup mirrors folders with robocopy, and a mirror repeats a deletion. Hence `mirrorVerdict`:
 * a source that is missing, empty or suddenly much smaller is not mirrored that night.
 */
import { posix, win32 } from 'node:path'

export type SourceSpec =
  | { name: string; path: string; excludeDirs?: string[]; excludeFiles?: string[] }
  | { name: string; each: string; excludeDirs?: string[]; excludeFiles?: string[] }
  | { name: string; reposUnder: string; skip?: string[]; excludeDirs?: string[]; excludeFiles?: string[] }
  | { name: string; databases: string[] }
export type BackupConfig = { target: string; marker: string; minFreeGB: number; sources: SourceSpec[] }
export type CopyJob = { name: string; from: string; to: string; excludeDirs: string[]; excludeFiles: string[] }

/** Folder names no source needs: downloaded again, built again, an undo store, or this backup's own logs and staged databases. */
export const DEFAULT_EXCLUDED_DIRS: readonly string[] = [
  'node_modules', '.venv', 'venv', '__pycache__', '.pytest_cache', '.cynco-snapshots', '.localcode-snapshots',
  '.cynco-backup-work',
]
const DEFAULT_MARKER = '.cynco-backup-target'
const DEFAULT_MIN_FREE_GB = 50
const KINDS = ['path', 'each', 'reposUnder', 'databases'] as const
const NAME = /^[a-z0-9][a-z0-9-]*$/

/**
 * The path rules a path is written in, told from the path and not from the system this runs on: the
 * settings name Windows paths (a drive or a share), and they mean the same thing when the tests run
 * on Linux. Only a path that starts with a single slash is another system's.
 */
function rulesOf(p: string): typeof win32 {
  return /^\/(?!\/)/.test(p) ? posix : win32
}

/** A drive path, a share path or a path from the root: one that means the same from every folder. */
function isFullPath(p: unknown): p is string {
  return typeof p === 'string' && /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]|\/(?!\/))/.test(p)
}

/** `p` in its plain form: no trailing separator (a drive root keeps its own), a Windows path with backslashes. */
export function cleanPath(p: string): string {
  const rules = rulesOf(p)
  const plain = rules.normalize(p)
  // `C:\` and `/` are roots and keep the separator; `\\nas\share\` is a root too, and does not need it.
  if (/^(?:[A-Za-z]:\\|\/)$/.test(plain)) return plain
  return plain.replace(rules === win32 ? /\\+$/ : /\/+$/, '')
}

/** `child` (it may hold `/`, as a job's name does) under the folder `base`, by the rules `base` is written in. */
export function under(base: string, child: string): string {
  return cleanPath(rulesOf(base).join(base, child))
}

/** An `each` pattern split at its `*`: the folder to list, and the folders below each match. Null when it has not exactly one `*` segment. */
export function splitEach(pattern: string): { base: string; after: string[] } | null {
  const rules = rulesOf(pattern)
  const plain = cleanPath(pattern)
  const root = rules.parse(plain).root
  const segments = plain.slice(root.length).split(rules.sep)
  const at = segments.indexOf('*')
  if (at < 0 || plain.split('*').length !== 2) return null
  return { base: cleanPath(rules.join(root, ...segments.slice(0, at))), after: segments.slice(at + 1) }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** Names in a folder, not paths: a `/PURGE` here would reach robocopy as a switch. */
const areNames = (v: unknown, wildcards: boolean): boolean =>
  Array.isArray(v) && v.every(x => typeof x === 'string' && x !== '' && !(wildcards ? /[\\/]/ : /[\\/*?]/).test(x))

function sourceFault(s: unknown): string | null {
  if (!isObject(s)) return 'a source is not an object'
  // Not quoted: a refusal reaches the notice and the phone, and what stands here instead of a name may be a path.
  if (typeof s.name !== 'string' || !NAME.test(s.name)) return "a source's name is not lower-case letters, digits and hyphens"
  const of = `source ${s.name}: `
  const kinds = KINDS.filter(k => s[k] !== undefined)
  if (kinds.length !== 1) return `${of}it needs exactly one of ${KINDS.join(', ')}`
  const kind = kinds[0]!
  if (kind === 'databases') {
    const files = s.databases
    if (!Array.isArray(files) || files.length === 0 || !files.every(isFullPath)) return `${of}databases must be a list of full paths`
  } else {
    const p = s[kind]
    if (!isFullPath(p)) return `${of}${kind} must be a full path`
    if (kind === 'each' && splitEach(p) === null) return `${of}each must have exactly one * segment, a whole folder name`
  }
  if (s.excludeDirs !== undefined && !areNames(s.excludeDirs, false)) return `${of}excludeDirs must be a list of folder names, without wildcards`
  if (s.excludeFiles !== undefined && !areNames(s.excludeFiles, true)) return `${of}excludeFiles must be a list of file names`
  if (s.skip !== undefined && !areNames(s.skip, false)) return `${of}skip must be a list of folder names`
  return null
}

/** The settings file, read. A refusal is one plain line and holds no value of the file but a source's name, once that is known to be one. */
export function parseConfig(text: string): { ok: true; config: BackupConfig } | { ok: false; why: string } {
  const no = (why: string): { ok: false; why: string } => ({ ok: false, why })
  let raw: unknown
  try {
    // Windows PowerShell writes a byte order mark, which JSON.parse refuses.
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch (e) {
    // The parser's own message quotes the file, so it is not passed on.
    void e
    return no('the settings file is not valid JSON')
  }
  if (!isObject(raw)) return no('the settings file does not hold an object')
  const { target, marker = DEFAULT_MARKER, minFreeGB = DEFAULT_MIN_FREE_GB, sources } = raw
  if (!isFullPath(target)) return no('target must be the full path of the backup folder')
  if (typeof marker !== 'string' || marker === '' || /[\\/]/.test(marker) || /^[. ]+$/.test(marker)) return no('marker must be a plain file name')
  if (typeof minFreeGB !== 'number' || !Number.isFinite(minFreeGB) || minFreeGB < 0) return no('minFreeGB must be a number of gigabytes')
  if (!Array.isArray(sources) || sources.length === 0) return no('sources must be a list with at least one source')
  const names = new Set<string>()
  for (const s of sources) {
    const fault = sourceFault(s)
    if (fault !== null) return no(fault)
    const name = (s as SourceSpec).name
    if (names.has(name)) return no(`the source name ${name} is used twice`)
    names.add(name)
  }
  return { ok: true, config: { target, marker, minFreeGB, sources: sources as SourceSpec[] } }
}

/**
 * Why settings that read well cannot be used on this system, or null. On Windows a path that starts with one slash is
 * a folder of no known drive, and robocopy takes it for a switch.
 */
export function platformFault(config: BackupConfig, platform: string = process.platform): string | null {
  if (platform !== 'win32') return null
  const paths = config.sources.flatMap(s => ('databases' in s ? s.databases : ['path' in s ? s.path : 'each' in s ? s.each : s.reposUnder]))
  return [config.target, ...paths].some(p => rulesOf(p) === posix) ? 'the settings name a path that is not a drive or a share' : null
}

/** Each entry once, the first spelling kept; Windows names do not differ by case. */
function once(entries: readonly string[]): string[] {
  const seen = new Set<string>()
  return entries.filter(e => {
    const key = e.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** The job that mirrors the folder `from` to `<target>\<name>`. */
export function jobFor(config: BackupConfig, name: string, from: string, spec: { excludeDirs?: string[]; excludeFiles?: string[] }): CopyJob {
  return {
    name,
    from: cleanPath(from),
    to: under(config.target, name),
    excludeDirs: once([...DEFAULT_EXCLUDED_DIRS, ...(spec.excludeDirs ?? [])]),
    excludeFiles: once(spec.excludeFiles ?? []),
  }
}

/** Is `inner` the folder `outer` or beneath it, by its text and without regard to case? */
function holds(outer: string, inner: string): boolean {
  const key = (p: string) => {
    const plain = cleanPath(p).toLowerCase()
    return /[\\/]$/.test(plain) ? plain : plain + rulesOf(p).sep
  }
  return key(inner).startsWith(key(outer))
}

/**
 * Why these jobs must not run at all, or null: a target inside a source would be copied into itself,
 * and a source inside the target would be removed by its own mirror. Told from the paths' text: a
 * second name for one folder (a mapped drive, a link) is not seen here.
 */
export function overlapFault(config: BackupConfig, jobs: CopyJob[]): string | null {
  const target = cleanPath(config.target)
  for (const job of jobs) {
    const source = `source ${job.name} (${job.from})`
    if (holds(job.from, target)) return `the target ${target} is inside ${source}`
    if (holds(target, job.from)) return `${source} is inside the target ${target}`
  }
  return null
}

/** robocopy's arguments, one element each: a mirror that follows no link of the source (/XJ), and a summary `readSummary` can read (/BYTES). */
export function robocopyArgs(job: CopyJob): string[] {
  return [
    // Cleaned here too: `C:\my data\` quoted ends in `\"`, which robocopy reads as a quotation mark in the path.
    cleanPath(job.from), cleanPath(job.to),
    '/MIR', '/XJ', '/COPY:DAT', '/DCOPY:DAT', '/R:1', '/W:1', '/MT:16', '/NP', '/NFL', '/NDL', '/NJH', '/BYTES',
    ...(job.excludeDirs.length > 0 ? ['/XD', ...job.excludeDirs] : []),
    ...(job.excludeFiles.length > 0 ? ['/XF', ...job.excludeFiles] : []),
  ]
}

/** What robocopy's summary counted: files copied plus files removed, and files it could not copy. */
export type CopySummary = { changed: number; failed: number }

/**
 * The summary at the end of robocopy's report, or null when it has none: robocopy did not get to its end. Known by
 * its shape, because its words are in the language of Windows: with /BYTES the rows of the folders, the files and the
 * bytes are each a label, a colon and six whole numbers (Total, Copied, Skipped, Mismatch, FAILED, Extras), and
 * nothing after them is.
 */
export function readSummary(report: string): CopySummary | null {
  const rows = [...report.matchAll(/^[^:\r\n]+:[ \t]+(\d+)[ \t]+(\d+)[ \t]+(\d+)[ \t]+(\d+)[ \t]+(\d+)[ \t]+(\d+)[ \t]*\r?$/gm)].slice(-3)
  if (rows.length < 3) return null
  const files = rows[1]!.slice(1).map(Number)
  return { changed: files[1]! + files[5]!, failed: files[4]! }
}

/**
 * What robocopy's exit code says. It is a set of bits: 1 copied, 2 extra files (removed by /MIR), 4 mismatched,
 * 8 some failed, 16 a fatal error. A program ended from outside exits with 1 as well, so a code that says "copied"
 * counts only with the summary, which robocopy writes last.
 */
export function robocopyOutcome(code: number | null, summary: CopySummary | null): { ok: boolean; copied: boolean; removed: boolean; why?: string } {
  if (code === null) return { ok: false, copied: false, removed: false, why: 'robocopy did not run to its end' }
  if (code < 0 || code > 31) return { ok: false, copied: false, removed: false, why: `robocopy was ended from outside (exit code ${code})` }
  const bits = { copied: (code & 1) !== 0, removed: (code & 2) !== 0 }
  if (code < 8) return summary === null ? { ok: false, ...bits, why: 'robocopy ended before it had finished' } : { ok: true, ...bits }
  if (code < 16 && summary !== null && summary.failed > 0) {
    const n = summary.failed
    return { ok: false, ...bits, why: `${n} ${n === 1 ? 'file' : 'files'} could not be copied: in use, not readable, or gone while it copied` }
  }
  if (code < 16) return { ok: false, ...bits, why: `some files could not be copied (robocopy exit code ${code})` }
  return { ok: false, ...bits, why: `robocopy stopped on a serious error (exit code ${code})` }
}

export type Verdict = { copy: true } | { copy: false; why: 'missing' | 'empty' | 'shrank' }

/** The files that are compared from night to night: those outside git's own store (`inGit`), which git packs into a few files by itself. */
export function comparedFiles(now: { files: number; inGit?: number }): number {
  return now.files - (now.inGit ?? 0)
}

/**
 * May this source be mirrored tonight? `lastGoodFiles` is `comparedFiles` of its last good copy. There is no
 * number under which the rule does not hold: the small folders are the ones that cannot be made again.
 * `accepted` is the owner saying a smaller source is right; it does not cover a missing or an empty
 * one, whose mirror would remove the whole copy.
 */
export function mirrorVerdict(now: { exists: boolean; files: number; inGit?: number }, lastGoodFiles: number | undefined, accepted: boolean): Verdict {
  if (!now.exists) return { copy: false, why: 'missing' }
  if (now.files === 0) return { copy: false, why: 'empty' }
  if (!accepted && lastGoodFiles !== undefined && comparedFiles(now) * 2 < lastGoodFiles) {
    return { copy: false, why: 'shrank' }
  }
  return { copy: true }
}
