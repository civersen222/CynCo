/**
 * The training command line: build dataset → gate → train a candidate; promotion is its own step.
 *
 * There is no backfill stage. Rewards are written by the live engine at task end (see
 * conversationLoop.finalizeTrajectory); the offline heuristic that used to manufacture them was deleted on 2026-07-25.
 *
 * Usage:
 *   bun run engine/training/runTraining.ts --stage stats
 *   bun run engine/training/runTraining.ts --stage dataset [--dry-run]
 *   bun run engine/training/runTraining.ts --stage sft --version <new version> [--base <model>] [--dry-run]
 *   bun run engine/training/runTraining.ts --stage full --version <new version> [--dry-run]
 *   bun run engine/training/runTraining.ts --stage convert --version <a completed candidate> --base <its base's folder> [--dry-run]
 *   bun run engine/training/runTraining.ts --stage promote --version <a completed candidate> [--dry-run]
 *
 * Changed on 2026-12-20 (the brief's section 3B): `full` ends with the candidate and never promotes; `promote` takes only
 * a version a completed run made (its `job.json`); a version that exists is never trained over; `--dry-run` starts
 * nothing and writes nothing outside a throwaway folder. What each stage may do: `trainingRun.ts`, which is safe to
 * import; this file runs a stage only when it is the program started.
 */
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { parseTrainingArgs } from './trainingArgs.js'
import { findConverter, runTrainingStage } from './trainingRun.js'
import { liveChildRun } from './childRun.js'
import { cyncoHome } from '../paths.js'
import { gitBash } from '../apps/gitBash.js'

export async function main(argv: string[]): Promise<number> {
  return runTrainingStage(parseTrainingArgs(argv), {
    home: cyncoHome(),
    run: liveChildRun,
    log: line => console.log(line),
    scriptsDir: join(dirname(fileURLToPath(import.meta.url)), 'scripts'),
    python: process.platform === 'win32' ? 'python' : 'python3',
    converter: findConverter(cyncoHome()),
    // A bare `bash` on Windows is WSL's, which cannot open this folder's paths: Git for Windows' bash, or none.
    bash: process.platform === 'win32' ? gitBash() : 'bash',
  })
}

if ((import.meta as { main?: boolean }).main) process.exit(await main(process.argv.slice(2)))
