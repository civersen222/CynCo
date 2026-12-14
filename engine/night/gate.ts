/**
 * engine/night/gate.ts: when a night job may run (System 2: night work yields to everything else). The rules are the
 * design's, "The gate" in docs/decisions/2026-12-14-night-shift-design.md:
 *
 * - **When**: from midnight to 06:30 local time.
 * - **Quiet**: no keyboard or mouse input for 30 minutes; nothing open in the engine (a turn, a model request, a
 *   one-shot, a picture) and none of the daemon's own one-shots; no claim in `gpu-busy.json`; no open integrity
 *   baseline (an unattended run is under way); and the processor mostly idle over the last minute. A reading that
 *   cannot be taken is not quiet.
 *
 * `quietVerdict` decides from readings and is pure; `readQuiet` takes the readings with the readers that exist (the
 * box reporter's idle time, the engine's `/api/session`, the reporter's read-only look at `gpu-busy.json`,
 * `openBaselines`). The processor is the one reading made here: `CpuMeter`, from `os.cpus()`, because no reader of
 * it existed.
 */
import { cpus } from 'node:os'
import { activity } from '../power/activity.js'
import { readEngine, readBusyClaim, readInferenceToken, type FetchLike } from '../power/reporter/engineFacts.js'
import { readIdleSeconds } from '../power/reporter/idle.js'
import { openBaselines } from '../integrity.js'

/** Minutes after local midnight: the window is [START, END). */
export const WINDOW_START_MIN = 0
export const WINDOW_END_MIN = 6 * 60 + 30
export const QUIET_INPUT_S = 30 * 60
/** The processor's busy share over the last minute, all cores together, that still counts as mostly idle. */
export const QUIET_CPU_PCT = 15
export const CPU_WINDOW_MS = 60_000
/** How often quiet is looked at again while a job runs. */
export const LOOK_MS = 5_000

export function inWindow(d: Date): boolean {
  const m = d.getHours() * 60 + d.getMinutes()
  return m >= WINDOW_START_MIN && m < WINDOW_END_MIN
}

/** The night a moment belongs to, by the local date: a job runs once a night. */
export function nightOf(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export type QuietReadings = {
  /** Seconds since the last keyboard or mouse input; null: cannot be read. */
  idleS: number | null
  /** What is open in the engine: null when it answers and cannot be asked (no token, a refusal); 0 when no engine answers. */
  engineOpen: number | null
  /** The daemon's own open one-shots (its activity registry); 0 outside the daemon. */
  daemonOpen: number
  /** The claim in `gpu-busy.json`, or null when there is none. */
  gpuClaim: string | null
  /** How many integrity baselines are open; null: the guard folder cannot be listed. */
  openBaselines: number | null
  /** The processor's busy share over the last minute; null: not measured over a minute yet. */
  cpuPct: number | null
}

export type Verdict = { quiet: boolean; why: string[] }

/**
 * Is the PC quiet. `running`: a job of the shift runs now and its own processor use is allowed for, `cores` of them
 * (all cores together, a job that keeps one core busy is 100 / cores-on-this-PC percent). Pure.
 */
export function quietVerdict(r: QuietReadings, o: { running?: { cores: number }; cpuCount: number }): Verdict {
  const why: string[] = []
  if (r.idleS === null) why.push('the time since the last keyboard or mouse input cannot be read')
  else if (r.idleS < QUIET_INPUT_S) why.push(`someone used the keyboard or mouse ${Math.round(r.idleS / 60)} min ago`)
  if (r.engineOpen === null) why.push('the engine answers and what is open in it cannot be read')
  else if (r.engineOpen > 0) why.push(`the engine has ${r.engineOpen} thing${r.engineOpen === 1 ? '' : 's'} open (a turn, a model request or a one-shot)`)
  if (r.daemonOpen > 0) why.push(`the daemon runs ${r.daemonOpen} one-shot${r.daemonOpen === 1 ? '' : 's'}`)
  if (r.gpuClaim) why.push(`the graphics card is claimed (${r.gpuClaim})`)
  if (r.openBaselines === null) why.push('the integrity guard\'s open baselines cannot be listed')
  else if (r.openBaselines > 0) why.push(`an unattended run is under way (${r.openBaselines} open integrity baseline${r.openBaselines === 1 ? '' : 's'})`)
  const allowed = QUIET_CPU_PCT + (o.running ? (100 * o.running.cores) / Math.max(1, o.cpuCount) : 0)
  if (r.cpuPct === null) why.push('the processor has not been measured over a minute yet')
  else if (r.cpuPct > allowed) why.push(`the processor was ${Math.round(r.cpuPct)}% busy over the last minute (${Math.round(allowed)}% at most)`)
  return { quiet: why.length === 0, why }
}

type CpuTimes = { busy: number; total: number }
type Sample = CpuTimes & { at: number }

/** All cores' times added up, from `os.cpus()`. */
export function cpuTimes(list: Array<{ times: { user: number; nice: number; sys: number; idle: number; irq: number } }> = cpus()): CpuTimes {
  let busy = 0
  let total = 0
  for (const c of list) {
    const t = c.times
    busy += t.user + t.nice + t.sys + t.irq
    total += t.user + t.nice + t.sys + t.irq + t.idle
  }
  return { busy, total }
}

/** The processor's busy share over a window, from samples taken while it runs. */
export class CpuMeter {
  private samples: Sample[] = []
  constructor(private readonly read: () => CpuTimes = cpuTimes, private readonly now: () => number = Date.now) {}

  sample(): void {
    const at = this.now()
    this.samples.push({ ...this.read(), at })
    this.samples = this.samples.filter(s => at - s.at <= 3 * CPU_WINDOW_MS)
  }

  /** The busy share between the newest sample and the newest one at least `ms` older; null when there is none that old. */
  busyPct(ms = CPU_WINDOW_MS): number | null {
    const last = this.samples[this.samples.length - 1]
    if (!last) return null
    const old = [...this.samples].reverse().find(s => last.at - s.at >= ms)
    if (!old || last.total <= old.total) return null
    return Math.min(100, Math.max(0, (100 * (last.busy - old.busy)) / (last.total - old.total)))
  }
}

export type QuietReaders = {
  idleS: () => Promise<number | null>
  engineOpen: () => Promise<number | null>
  daemonOpen: () => number
  gpuClaim: () => string | null
  openBaselines: () => number | null
}

/** The readers on this PC. `dashboardUrl`: the engine whose activity counts (the phone engine's seat by default). */
export function liveReaders(o: { home: string; dashboardUrl: string; fetchImpl?: FetchLike }): QuietReaders {
  const fetchImpl = o.fetchImpl ?? (fetch as unknown as FetchLike)
  return {
    idleS: readIdleSeconds,
    engineOpen: async () => {
      const e = await readEngine(fetchImpl, o.dashboardUrl, readInferenceToken(o.home), Date.now())
      if (!e.up) return 0
      if (e.open === null) return null
      return e.open.length + (e.processing === true && e.open.length === 0 ? 1 : 0)
    },
    daemonOpen: () => activity.count(),
    gpuClaim: () => { const c = readBusyClaim(); return c ? `${c.triggerId}${c.task ? `, ${c.task}` : ''}` : null },
    openBaselines: () => { try { return openBaselines().length } catch { return null } },
  }
}

/** The dashboard of the engine in the phone engine's seat, by the bridge port the daemon's environment names. */
export function dashboardUrlOf(env: NodeJS.ProcessEnv = process.env): string {
  const bridge = Number(env.LOCALCODE_WS_PORT)
  return `http://127.0.0.1:${(Number.isInteger(bridge) && bridge > 0 ? bridge : 9160) + 1}`
}

/** One reading of everything; a reader that throws is a reading that could not be taken. */
export async function readQuiet(readers: QuietReaders, meter: CpuMeter): Promise<QuietReadings> {
  const safe = async <T>(f: () => T | Promise<T>): Promise<T | null> => { try { return await f() } catch { return null } }
  meter.sample()
  return {
    idleS: await safe(readers.idleS),
    engineOpen: await safe(readers.engineOpen),
    daemonOpen: (await safe(readers.daemonOpen)) ?? 0,
    gpuClaim: await safe(readers.gpuClaim),
    openBaselines: await safe(readers.openBaselines),
    cpuPct: meter.busyPct(),
  }
}
