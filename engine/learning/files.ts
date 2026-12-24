/**
 * The one way the learning loop replaces a file it shares (the spool's jobs and results, the candidate registry): the
 * whole new content under a temporary name beside it, then a rename over the old one, so a reader sees the old file or
 * the new one and never a part. A crash between the two leaves the old file and a `.tmp-` file, which no reader takes.
 * A write or a rename that fails leaves the old file as it was, removes the temporary one and throws. The crash itself
 * is not testable without crashing a process mid-write; the rest is pinned by `engine/__tests__/learning/files.test.ts`.
 */
import { randomBytes } from 'node:crypto'
import { renameSync, rmSync, writeFileSync } from 'node:fs'

export function atomicWrite(path: string, body: string): void {
  const tmp = `${path}.tmp-${randomBytes(4).toString('hex')}`
  try {
    writeFileSync(tmp, body)
    renameSync(tmp, path)
  } catch (e) {
    try { rmSync(tmp, { force: true }) } catch (cleanup) { console.error(`[learning] a temporary file beside ${path.split(/[\\/]/).pop()} could not be removed (${(cleanup as NodeJS.ErrnoException).code ?? 'error'})`) }
    throw e
  }
}
