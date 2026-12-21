/**
 * The one way the learning loop replaces a file it shares (the spool's jobs and results, the candidate registry): the
 * whole new content under a temporary name beside it, then a rename over the old one, so a reader sees the old file or
 * the new one and never a part. A crash between the two leaves the old file and a `.tmp-` file, which no reader takes.
 * Not testable without crashing a process mid-write; pinned by reading, and by the readers' refusal of `.tmp-` names.
 */
import { randomBytes } from 'node:crypto'
import { renameSync, writeFileSync } from 'node:fs'

export function atomicWrite(path: string, body: string): void {
  const tmp = `${path}.tmp-${randomBytes(4).toString('hex')}`
  writeFileSync(tmp, body)
  renameSync(tmp, path)
}
