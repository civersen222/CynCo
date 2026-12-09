/**
 * engine/loopWatch.ts — the engine says when its event loop was blocked (F225).
 *
 * Everything the engine answers, it answers from one loop: the dashboard, the
 * phone, a Stop, the model's stream. Synchronous work holds all of it. F144 was
 * a synchronous `git` on every dashboard poll; on 2026-11-12 the dashboard did
 * not answer for 20 s after the first turn on a freshly loaded model, and that
 * one could not be placed afterwards, because the log carries no times and
 * nothing in it says the loop stopped. Measured candidates on a quiet machine
 * blocked for 0.07 to 0.25 s each; none came near it.
 *
 * So the loop is watched: a timer that should fire every `tickMs` and arrives
 * later than `thresholdMs` was kept waiting by synchronous work. One log line
 * says how long and when it ended; what ran is the lines the engine printed
 * just above it. A timer that is seconds late costs nothing while the loop is
 * healthy, and there is no switch: it is one unref'd timer and one line.
 *
 * Whose fault a block was (F311). On an idle engine the line stands under
 * nothing: 39 of them in two days in November, and 163 of the 229 in the log
 * read on 2026-12-08 stood directly under another block line. So the line also says
 * how much processor time the engine's process used between the two ticks
 * (`process.cpuUsage()`, user and system, every thread). Near the whole
 * interval: the engine was computing, and the work is its own (a parse, a hash,
 * a loop over a large array). Near none: the engine was not computing, which
 * is what waiting for a program it started (`execSync` and its kin), a slow
 * file or a lock looks like, and also what a process the machine did not run
 * looks like (asleep, suspended, starved, paged out). The reading cannot tell
 * those two apart: it tells the engine's own work from everything else, which
 * is the half of the question that had no answer. The words the box reporter
 * reads back (`engine/power/reporter/logTail.ts`: `blocked for N s`, `until
 * HH:MM:SSZ`) stay where they were.
 */

export type LoopWatchOpts = {
  /** How often the loop is looked at. */
  tickMs?: number
  /** A tick later than this is reported. */
  thresholdMs?: number
  /** A monotonic clock in ms. */
  now?: () => number
  wallClock?: () => Date
  log?: (line: string) => void
  /** The processor time this process has used so far, in ms, or null when it cannot be read. */
  cpuMs?: () => number | null
}

const DEFAULT_TICK_MS = 100
const DEFAULT_THRESHOLD_MS = 1000
/** Longer than any synchronous work the engine does: the PC was more likely suspended. */
const ASLEEP_MS = 5 * 60_000
/**
 * The share of the interval between two ticks that the process spent on a processor. Measured under Bun
 * 1.3.13 on this PC: a spinning loop reads 1.01, a wait reads 0.00, waiting for a child reads 0.015. The
 * two bounds leave the middle to a block that was some of each, which gets both numbers and no verdict.
 */
const COMPUTING_SHARE = 0.6
const NOT_COMPUTING_SHARE = 0.1

function processCpuMs(): number | null {
  try {
    const u = process.cpuUsage()
    return (u.user + u.system) / 1000
  } catch {
    // A runtime without the reading: the line goes out without the clause, as it did before F311.
    return null
  }
}

/** The clause of the block line that says what the engine's process did meanwhile, or '' when there is no reading. */
function cpuClause(usedMs: number | null, intervalMs: number): string {
  if (usedMs === null || usedMs < 0 || intervalMs <= 0) return ''
  const share = usedMs / intervalMs
  const verdict = share >= COMPUTING_SHARE
    ? 'it was computing: synchronous work of its own'
    : share <= NOT_COMPUTING_SHARE
      ? 'it was not computing: it waited for a program it had started or for a file, or the machine did not run it'
      : 'part computing, part waiting'
  return `, and the engine used ${(usedMs / 1000).toFixed(1)} s of processor time in it (${verdict})`
}

/** The measurement, with the timer left to the caller: `tick()` is called every `tickMs` by `startLoopWatch`. */
export function createLoopWatch(opts: LoopWatchOpts = {}): { tick: () => void } {
  const tickMs = opts.tickMs ?? DEFAULT_TICK_MS
  const thresholdMs = opts.thresholdMs ?? DEFAULT_THRESHOLD_MS
  const now = opts.now ?? (() => performance.now())
  const wallClock = opts.wallClock ?? (() => new Date())
  const log = opts.log ?? console.log
  const cpuMs = opts.cpuMs ?? processCpuMs
  let last = now()
  let lastCpu = cpuMs()
  return {
    tick: () => {
      const at = now()
      const cpu = cpuMs()
      const interval = at - last
      const late = interval - tickMs
      // Only what was used since the last tick: the reading is cumulative for the life of the process.
      const used = cpu !== null && lastCpu !== null ? cpu - lastCpu : null
      last = at
      lastCpu = cpu
      if (late < thresholdMs) return
      const until = wallClock().toISOString().slice(11, 19)
      const asleep = late >= ASLEEP_MS ? ' (or the PC was asleep)' : ''
      log(`[engine] the event loop was blocked for ${(late / 1000).toFixed(1)} s${asleep}, until ${until}Z${cpuClause(used, interval)}: nothing was answered meanwhile (the dashboard, the phone, a Stop). What ran is in the lines just above.`)
    },
  }
}

/** Watch this process's event loop until `stop()`. The timer does not keep the process alive. */
export function startLoopWatch(opts: LoopWatchOpts = {}): { stop: () => void } {
  const watch = createLoopWatch(opts)
  const timer = setInterval(watch.tick, opts.tickMs ?? DEFAULT_TICK_MS)
  ;(timer as unknown as { unref?: () => void }).unref?.()
  return { stop: () => clearInterval(timer) }
}
