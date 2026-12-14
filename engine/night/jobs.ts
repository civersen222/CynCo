/**
 * engine/night/jobs.ts: the night shift's jobs. One so far, the security watch; a job that loads the model is the
 * next piece's to add, with the card check and the night's model budget (docs/decisions/2026-12-14-night-gate-and-security-watch.md).
 */
import type { NoticeInput } from '../notices.js'
import { dashboardUrlOf } from './gate.js'
import { readThisPc, runSecurityWatch } from './security/watch.js'

export type NightJob = {
  id: string
  /** As a sentence names it: "the security watch". */
  name: string
  /** How long after a finished run it is due again. */
  everyMs: number
  /** The longest one run may take; it is ended there. */
  capMs: number
  /** How many processor cores it keeps busy at most, allowed for while it runs (`gate.ts`, `quietVerdict`). */
  cores: number
}

const HOUR_MS = 3_600_000

export const NIGHT_JOBS: NightJob[] = [
  // Nightly; 20 hours so that a run late one night and early the next both count. It took about 10 s here.
  { id: 'security-watch', name: 'the security watch', everyMs: 20 * HOUR_MS, capMs: 15 * 60_000, cores: 1 },
]

export type JobResult = { line: string; notice: NoticeInput | null }

/** Run job `id` in this process. `dry`: make its notice and keep nothing. */
export async function runNamedJob(id: string, o: { home: string; root: string; dry: boolean; offline: boolean; env?: NodeJS.ProcessEnv; log?: (line: string) => void }): Promise<JobResult> {
  const log = o.log ?? ((line: string) => console.log(line))
  if (id === 'security-watch') {
    const deskPort = Number(new URL(dashboardUrlOf(o.env)).port)
    return runSecurityWatch({
      home: o.home, deskPort, dry: o.dry, log,
      read: knownHoles => readThisPc({ home: o.home, root: o.root, fetchImpl: fetch, offline: o.offline, log, knownHoles }),
    })
  }
  throw new Error(`there is no night job ${id}; the jobs are: ${NIGHT_JOBS.map(j => j.id).join(', ')}`)
}
