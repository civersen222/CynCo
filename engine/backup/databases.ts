/**
 * engine/backup/databases.ts: a whole copy of a database that may be in use.
 *
 * Copying the file of a live SQLite database can catch it half-written, and leaves out the rows that
 * are still in its `-wal` file. `VACUUM INTO` has SQLite itself write one complete, consistent file.
 */
import { Database } from 'bun:sqlite'
import { copyFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'

/** How long to wait for a program that holds the database locked. */
const BUSY_MS = 10_000
/** A copy no larger than this may shrink without a word: an app's first empty tables are this size. */
const SMALL_BYTES = 64 * 1024

/** Why a step failed, without a path: a file error's own message names one, SQLite's does not. */
function reason(e: unknown): string {
  const err = e as NodeJS.ErrnoException
  return err.syscall !== undefined && err.code !== undefined ? `${err.syscall} failed (${err.code})` : e instanceof Error ? e.message : String(e)
}

/** Keeps the copy at `to` as `<to>.larger` when the one that is to take its place is under half its size. */
function keepLarger(to: string, next: string): boolean {
  const size = statSync(to, { throwIfNoEntry: false })?.size ?? 0
  if (size <= SMALL_BYTES || statSync(next).size * 2 >= size) return false
  const partial = `${to}.larger.partial`
  try {
    copyFileSync(to, partial)
    renameSync(partial, `${to}.larger`)
  } finally {
    rmSync(partial, { force: true })
  }
  return true
}

/** Stages one database; answers whether its copy is far smaller than the one before, which is then kept beside it. */
function stageOne(file: string, to: string): boolean {
  // Written beside the last good copy and moved over it: a failed night must not cost that copy,
  // because the folder is mirrored afterwards. VACUUM INTO refuses a file that exists.
  const partial = `${to}.partial`
  rmSync(partial, { force: true })
  try {
    const db = new Database(file, { readonly: true })
    try {
      db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`)
      db.exec(`VACUUM INTO '${partial.replace(/'/g, "''")}'`)
    } finally {
      db.close()
    }
    const smaller = keepLarger(to, partial)
    renameSync(partial, to)
    return smaller
  } catch (e) {
    rmSync(partial, { force: true })
    throw e
  }
}

/**
 * Writes a copy of each database to `<stagingDir>/<its file name>`, in place of an earlier one.
 * `staged` holds the copies' paths, `failed` the sources' with the reason; one failure stops nothing,
 * and leaves the earlier copy as it was. `smaller` holds the file names of those whose copy is under half the size of
 * the one before (a database an app has made anew, say): that one is kept as `<its file name>.larger`. Of two files with one name only the first is staged.
 */
export function stageDatabases(files: string[], stagingDir: string): { staged: string[]; failed: Array<{ file: string; why: string }>; smaller: string[] } {
  const staged: string[] = []
  const smaller: string[] = []
  const failed: Array<{ file: string; why: string }> = []
  const taken = new Set<string>()
  for (const file of files) {
    const name = basename(file)
    if (taken.has(name.toLowerCase())) {
      failed.push({ file, why: 'another database of this source has the same name' })
      continue
    }
    taken.add(name.toLowerCase())
    try {
      // Asked first: an open that is not read-only would create a missing file.
      const found = statSync(file, { throwIfNoEntry: false })
      if (found === undefined || !found.isFile()) {
        failed.push({ file, why: found === undefined ? 'it is missing' : 'it is not a file' })
        continue
      }
      mkdirSync(stagingDir, { recursive: true })
      const to = join(stagingDir, name)
      if (stageOne(file, to)) smaller.push(name)
      staged.push(to)
    } catch (e) {
      failed.push({ file, why: reason(e) })
    }
  }
  return { staged, failed, smaller }
}
