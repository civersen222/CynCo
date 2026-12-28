/**
 * engine/backup/copy.ts: the backup's one process start: robocopy, mirroring one folder to the
 * backup, with its tree owned from the start and a cap of its own.
 *
 * robocopy writes its report to a file and not to us: with /MT it prints a line for every file it
 * removes in spite of /NFL, which could overrun any buffer, and those lines hold paths.
 */
import { execFile } from 'node:child_process'
import { closeSync, fstatSync, mkdirSync, openSync, readSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { ownedExec, ownProcessTree } from '../processTree.js'
import { readSummary, robocopyArgs, robocopyOutcome } from './plan.js'
import type { CopyJob, CopySummary } from './plan.js'

/** `why` never holds a path. */
export type MirrorEnd = { ok: boolean; changed: number | null; why?: string }

export const MIRROR_CAP_MS = 6 * 3_600_000
/** The summary is the last thing in the report. */
const TAIL_BYTES = 64 * 1024

const errorCode = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? 'no error code'

/** The end of robocopy's report, which /UNILOG writes as UTF-16LE: two bytes a character, so an even start. */
function reportTail(logFile: string): string {
  const fd = openSync(logFile, 'r')
  try {
    const size = fstatSync(fd).size
    const from = Math.max(0, size - TAIL_BYTES)
    const start = from + (from % 2)
    const bytes = Buffer.alloc(size - start)
    const got = readSync(fd, bytes, 0, bytes.length, start)
    return bytes.toString('utf16le', 0, got)
  } finally {
    closeSync(fd)
  }
}

/** The report's summary, or null when there is none: then nothing says that robocopy finished. */
function summaryIn(logFile: string): CopySummary | null {
  try {
    return readSummary(reportTail(logFile))
  } catch (e) {
    console.log(`[backup] robocopy's report could not be read (${errorCode(e)})`)
    return null
  }
}

/** Mirrors `job.from` to `job.to`. The caller has asked `mirrorVerdict` first: a mirror repeats a deletion. */
export async function mirror(job: CopyJob, opts: { logFile: string; capMs?: number }): Promise<MirrorEnd> {
  try {
    mkdirSync(dirname(opts.logFile), { recursive: true })
  } catch (e) {
    return { ok: false, changed: null, why: `its log folder could not be made (${errorCode(e)})` }
  }
  try {
    // An earlier night's summary must not speak for this one.
    rmSync(opts.logFile, { force: true })
  } catch (e) {
    return { ok: false, changed: null, why: `its earlier report could not be removed (${errorCode(e)})` }
  }
  const args = [...robocopyArgs(job), `/UNILOG:${opts.logFile}`]
  const end = await ownedExec(
    callback => execFile('robocopy.exe', args, { windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' }, callback),
    { capMs: opts.capMs ?? MIRROR_CAP_MS, own: ownProcessTree },
  )
  // The cap first: an owned exec that ran out of grace answers with no error at all.
  if (end.timedOut) return { ok: false, changed: null, why: 'it was cut at its cap' }
  if (end.overran) return { ok: false, changed: null, why: 'robocopy printed more than expected and was ended' }
  const code = end.err === null ? 0 : (end.err as Error & { code?: unknown }).code
  if (typeof code === 'string') return { ok: false, changed: null, why: `robocopy could not be started (${code})` }
  // execFile calls every exit code but 0 an error; robocopy exits with 1 when it copied files.
  const summary = summaryIn(opts.logFile)
  const changed = summary?.changed ?? null
  const outcome = robocopyOutcome(typeof code === 'number' ? code : null, summary)
  return outcome.ok ? { ok: true, changed } : { ok: false, changed, why: outcome.why ?? 'robocopy failed' }
}
