/**
 * One child process of a training or learning job: a program and its arguments as a list, never a shell line, its
 * tree owned and ended at a cap or a stop signal (`ownedExec`, `engine/processTree.ts`).
 *
 * A module of its own, with nothing but Node's own modules and the process-tree helper behind it, because the night
 * shift's runner starts its learning job through it (`engine/night/jobs.ts`) and that runner is also the package check
 * CI runs with nothing installed (`npm run audit:packages`). Until 2026-12-23 it lived in `trainingRun.ts`, whose own
 * imports reach the `yaml` package (the adapter registry, the model descriptor): the check could not start in CI.
 * `engine/__tests__/guards/packagesAreChecked.test.ts` holds the runner's imports to no package.
 */
import { execFile } from 'node:child_process'
import { ownedExec, ownProcessTree } from '../processTree.js'

/** A child started from an argument list, its tree owned: its exit code (null when cut or not started), why, and its output. */
export type ChildRun = (program: string, argv: string[], o: { capMs: number; cwd?: string; signal?: AbortSignal }) => Promise<{ code: number | null; why?: string; stdout?: string }>

/** The real child: `execFile` with the arguments as a list, its tree owned and ended at the cap. */
export const liveChildRun: ChildRun = async (program, argv, o) => {
  try {
    const r = await ownedExec(
      callback => execFile(program, argv, { cwd: o.cwd, encoding: 'utf-8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, callback),
      { capMs: o.capMs, own: ownProcessTree, signal: o.signal },
    )
    // The tail of what it said, capped; the trainer's output can be long.
    const said = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split(/\r?\n/).slice(-40).join('\n')
    if (said) console.log(said)
    if (o.signal?.aborted) return { code: null, why: 'stopped: the device was needed', stdout: r.stdout ?? '' }
    if (r.timedOut) return { code: null, why: `ended at its cap of ${Math.round(o.capMs / 60000)} min` }
    if (r.overran) return { code: null, why: 'its output overran the cap and it was ended' }
    const err = r.err as (Error & { code?: unknown }) | null
    if (err && typeof err.code === 'string') return { code: null, why: `could not be started (${err.code})` }
    return { code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: r.stdout ?? '' }
  } catch (e) {
    return { code: null, why: `could not be started (${(e as Error).message})` }
  }
}
