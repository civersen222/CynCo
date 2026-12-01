/**
 * Notices when the model writes far below its own usual speed, once, and when
 * it is back.
 *
 * F268 (2026-11-30): for 37 minutes the chat model wrote at 0.6 to 4 tokens a
 * second where it writes 34 to 50, and the only record was a number in a log.
 * llama-server prints what each task wrote and how fast; the process manager
 * already reads that line. This holds it against the speed this machine has
 * measured for the same model file (kept between engine starts by
 * measuredStore.ts) and answers `slow` once per episode and `recovered` once
 * after it. It never calls a task slow against a speed it has not measured.
 *
 * "Usual" follows the model's ordinary range: a fifth of the way toward every
 * task that is not slow. That range is wide. One server answers chats, which
 * ask for per-token probabilities and write at 33 to 52 tokens a second, and
 * unattended runs and the owner's apps, which do not and write at up to about
 * 120 (engine/missionEnv.ts measured 114 against 44), and all of them move the
 * same usual speed. The slowest ordinary chat turn after the fastest of the
 * others is 27 % of usual; the slow evening ran at 2 to 12 % of the chat's own.
 * Slow starts between the two, at a fifth.
 */

/** Below this share of the usual speed a task is slow. */
export const SLOW_FRACTION = 0.2
/** At this share of the usual speed a slow episode is over. */
export const RECOVERED_FRACTION = 0.5
/** A task of fewer tokens says nothing about speed: its time is mostly the first token. */
export const MIN_TASK_TOKENS = 32
/** How far the usual speed moves toward each task that is not slow. */
const FOLLOW = 0.2
/** The usual speed is handed to its keeper when it has moved by more than this share since it was last kept. */
const KEEP_STEP = 0.05

export type TaskSpeed = { tokens: number; tokPerSec: number }
export type SpeedVerdict = 'slow' | 'recovered' | null

// `|   eval time = 5448.68 ms / 194 tokens ( 28.09 ms per token, 35.60 tokens per second)`. The bar and
// the blanks before "eval" keep the "prompt eval time" line, which is the reading speed, out.
const EVAL_LINE = /\|\s+eval time\s+=\s+[\d.]+ ms\s+\/\s+(\d+) tokens\s+\(\s*[\d.]+ ms per token,\s+([\d.]+) tokens per second\)/

/** What one finished task wrote and how fast, from llama-server's timing output; null for any other text. */
export function parseEvalLine(text: string): TaskSpeed | null {
  const m = EVAL_LINE.exec(text)
  return m ? { tokens: Number(m[1]), tokPerSec: Number(m[2]) } : null
}

export class SpeedWatch {
  private usualTps: number | null
  private keptTps: number | null
  private saidSlow = false

  constructor(private opts: { usual: number | null; keep?: (tokPerSec: number) => void }) {
    this.usualTps = opts.usual
    this.keptTps = opts.usual
  }

  /** The speed this model usually writes at on this machine, or null before the first measured task. */
  usual(): number | null { return this.usualTps }

  /** A server that was just loaded: one that is still slow is said again. */
  newServer(): void { this.saidSlow = false }

  observe(task: TaskSpeed): SpeedVerdict {
    if (!(task.tokens >= MIN_TASK_TOKENS) || !(task.tokPerSec > 0)) return null
    if (this.usualTps === null) { this.follow(task.tokPerSec); return null }
    if (task.tokPerSec < this.usualTps * SLOW_FRACTION) {
      if (this.saidSlow) return null
      this.saidSlow = true
      return 'slow'
    }
    if (!this.saidSlow) { this.follow(task.tokPerSec); return null }
    // Inside an episode the usual speed stands still, or a long crawl would become the usual and end itself.
    if (task.tokPerSec < this.usualTps * RECOVERED_FRACTION) return null
    this.saidSlow = false
    this.follow(task.tokPerSec)
    return 'recovered'
  }

  private follow(tokPerSec: number): void {
    this.usualTps = this.usualTps === null ? tokPerSec : this.usualTps + FOLLOW * (tokPerSec - this.usualTps)
    if (this.keptTps !== null && Math.abs(this.usualTps - this.keptTps) <= this.keptTps * KEEP_STEP) return
    this.keptTps = this.usualTps
    this.opts.keep?.(this.usualTps)
  }
}

const perSecond = (tps: number) => (tps < 10 ? tps.toFixed(1) : String(Math.round(tps)))

/** Said in the chat at the first slow task of an episode: the two speeds, then what the card holds. */
export function slowNotice(speed: { tokPerSec: number; usual: number }, card: string): string {
  return `Writing is slow: ${perSecond(speed.tokPerSec)} tokens a second, where this model's usual here is ${perSecond(speed.usual)}. ${card}`
}

export function recoveredNotice(tokPerSec: number): string {
  return `Writing is back to its usual speed (${perSecond(tokPerSec)} tokens a second).`
}
