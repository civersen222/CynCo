import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshStart } from '../../../engine/ablation.js'
import { closeAllIndexers } from '../../../engine/index/indexer.js'
import { cyncoHome } from '../../../engine/paths.js'
import { inOwnState } from '../../../engine/vsm/ablationRunner.js'
import { closeAllGovernanceDbs } from '../../../engine/vsm/governanceDb.js'

const KEY = '_ABLATION_VSM_DISABLED'

/**
 * Run `body` with the VSM ablation flag set for the given arm, restoring the
 * environment afterward. governed=true -> flag deleted; governed=false -> flag='1'.
 *
 * Since 2026-12-19 each run also has a CynCo home and a state folder of its own and
 * starts with nothing the run before it left in this process (`freshStart`). The runs of
 * June (docs/BENCHMARKS.md §3) had neither: both arms read and wrote the owner's home.
 */
export async function withAblationEnv<T>(governed: boolean, body: () => Promise<T>): Promise<T> {
  const home = cyncoHome()
  const work = mkdtempSync(join(tmpdir(), 'truebench-state-'))
  try {
    return await inOwnState(work, governed ? 'governed' : 'ungoverned', async () => {
      await freshStart(home)
      return await body()
    })
  } finally {
    closeAllIndexers()
    closeAllGovernanceDbs()
    delete process.env[KEY]
    await freshStart(home)
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}
