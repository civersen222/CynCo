/**
 * Whether a learning control may be taken from the dashboard now.
 *
 * The page's route takes a control from any program on this PC that can open the dashboard, and contained work is such
 * a program: its processes are boxed, but the network is open to them (`docs/decisions/2026-11-23-mission-containment.md`,
 * "What it does not cover", item 1), and the engine that answers the route is not boxed and would write the owner's
 * approval on their behalf. So no control is taken while any of these holds:
 *
 *   - this engine is itself a contained run;
 *   - an integrity baseline is open (every unattended starter opens one before its run and closes it after,
 *     `engine/integrity.ts`);
 *   - a containment is live: a record under the sandbox root that is not released and whose holder is running. Every
 *     kind of contained work has one for as long as its processes can run (a dispatched mission, a daemon task, a
 *     trigger's precheck, a grader: `establishContainment`, `engine/containment.ts`), the two that run with no baseline
 *     open included (the precheck before a daemon task's pass, the campaign's graders after its mission).
 *
 * A baseline or a containment record left behind by a run that died holds the controls until it is cleared
 * (`scripts/cynco-guard.mjs`, `scripts/cynco-sandbox.mjs release-dead`); the reason names which. The terminal command
 * (`cli.ts`) is not held: a boxed run cannot write the CynCo home.
 *
 * What it does not hold: a program of the owner's own session that is not contained work, at any time. The route
 * proves a control came from this PC, never that the owner clicked.
 *
 * Throws when the baselines or the sandbox root cannot be listed: the caller treats that as held.
 */
import { readdirSync } from 'node:fs'
import { containmentRecords, holderGone } from '../containment.js'
import { openBaselines } from '../integrity.js'
import { isContainedRun } from '../missionEnv.js'
import { sandboxRoot } from '../paths.js'

export function controlsHeldBy(o: { env?: Record<string, string | undefined>; argv?: readonly string[]; guard?: string; sandboxRoot?: string; now?: number } = {}): string | null {
  if (isContainedRun(o.env ?? process.env, o.argv ?? process.argv)) return 'this engine runs an unattended run'
  if (openBaselines(o.guard).length > 0) return 'an unattended run is under way (an open integrity baseline)'
  const root = o.sandboxRoot ?? sandboxRoot()
  // A root that is not there has held no contained work; one that cannot be listed is not known to hold none.
  try {
    readdirSync(root)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? 'error'
    if (code === 'ENOENT') return null
    throw new Error(`the sandbox root could not be listed (${code})`)
  }
  const live = containmentRecords({ sandboxRoot: root }).filter(r => r.releasedAt === null && !holderGone(r, o.now ?? Date.now()))
  return live.length > 0 ? `contained work is running (${live.map(r => `${r.kind} ${r.runId}`).join(', ')})` : null
}
