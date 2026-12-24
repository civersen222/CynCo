/**
 * engine/night/shift.ts: the night shift, what CynCo does while nobody uses the PC (the owner, 2026-12-14: "a
 * check-in kind of thing at night when nothing is happening"). Design: docs/decisions/2026-12-14-night-shift-design.md;
 * this piece, the gate with its first job: docs/decisions/2026-12-14-night-gate-and-security-watch.md.
 *
 * The daemon calls `nightShift` from its hourly housekeeping. Inside the window, when a job is due tonight and the PC
 * is quiet (`gate.ts`), it starts the job in a process of its own (`bun engine/night/run.ts --job <id>`), at below
 * normal priority, with its tree owned from the start (`ownedExec`, `engine/processTree.ts`) and its own cap. Quiet is
 * looked at again every few seconds while it runs; when quiet ends, the job's whole tree is ended and the job is marked
 * cut: it starts over another night, nothing is resumed. One job at a time; a job leaves at most one notice.
 *
 * What ran, when and how it ended is one small file, `<CynCo home>/night/shift.json`, written by a temporary file and a
 * rename. When a job has not finished for three nights (the PC was never quiet, or the daemon was not running at
 * night), one notice says so, with what the gate saw: a check that silently stops is the failure this avoids.
 *
 * One switch, `LOCALCODE_NIGHT_SHIFT`: `on` (the default, the owner asked for it), `offline` (the jobs run, and no
 * request leaves this PC: the security watch's package look-up is left out) or `off`.
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { cpus, constants as osConstants, setPriority } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bunNoInstall, withoutPhoneCredentials } from '../daemon/taskRunner.js'
import { listNotices, postNotice, withdrawNotice } from '../notices.js'
import { ownedExec, ownProcessTree, type OwnedTree, type TreeRoot } from '../processTree.js'
import { writeJsonAtomic } from '../projects/layout.js'
import { CPU_WINDOW_MS, CpuMeter, LOOK_MS, dashboardUrlOf, inWindow, liveReaders, nightOf, quietVerdict, readQuiet, type QuietReaders, type Verdict } from './gate.js'
import { NIGHT_JOBS, type NightJob } from './jobs.js'

export type NightMode = 'on' | 'offline' | 'off'

/** The one read site of the switch. Anything it does not know is `on`, said by the caller's log. */
export function nightShiftMode(env: NodeJS.ProcessEnv = process.env): NightMode {
  const v = (env.LOCALCODE_NIGHT_SHIFT ?? 'on').trim().toLowerCase()
  if (['off', 'false', '0'].includes(v)) return 'off'
  if (v === 'offline') return 'offline'
  return 'on'
}

export const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
export const RUN_SCRIPT = join(REPO_ROOT, 'engine', 'night', 'run.ts')

// ─── The state file ─────────────────────────────────────────────────────────────────────────────

export type JobEnd = 'done' | 'failed' | 'cut' | 'timed-out'
export type JobRecord = {
  /** The last night it was started; a job is started at most once a night, whatever the end. */
  lastNight?: string
  lastStartAt?: string
  lastEndAt?: string
  lastEnd?: JobEnd
  lastLine?: string
  lastDoneAt?: string
  /** The last nights the gate did not start it, with why (one entry a night, the latest look). */
  held?: Array<{ night: string; at: string; why: string[] }>
}
export type ShiftState = { version: 1; firstSeenAt: string; jobs: Record<string, JobRecord> }

export const shiftFile = (home: string): string => join(home, 'night', 'shift.json')

export function loadShiftState(home: string, now: Date, log: (line: string) => void): ShiftState {
  const fresh: ShiftState = { version: 1, firstSeenAt: now.toISOString(), jobs: {} }
  const f = shiftFile(home)
  if (!existsSync(f)) return fresh
  try {
    const s = JSON.parse(readFileSync(f, 'utf8')) as ShiftState
    if (s?.version !== 1 || typeof s.jobs !== 'object' || typeof s.firstSeenAt !== 'string') throw new Error('it is not a state of this version')
    return s
  } catch (e) {
    log(`[night] ${f} cannot be used (${e instanceof Error ? e.message : String(e)}); it is started afresh`)
    return fresh
  }
}

export function saveShiftState(home: string, s: ShiftState): void {
  mkdirSync(join(home, 'night'), { recursive: true })
  writeJsonAtomic(shiftFile(home), s)
}

const HELD_KEPT = 7

function noteHeld(rec: JobRecord, night: string, at: Date, why: string[]): JobRecord {
  const held = (rec.held ?? []).filter(h => h.night !== night)
  held.push({ night, at: at.toISOString(), why })
  return { ...rec, held: held.slice(-HELD_KEPT) }
}

/** Is `job` due tonight: not started tonight, and its last finished run is old enough. */
export function isDue(job: NightJob, rec: JobRecord | undefined, now: Date): boolean {
  if (rec?.lastNight === nightOf(now)) return false
  return !rec?.lastDoneAt || now.getTime() - Date.parse(rec.lastDoneAt) >= job.everyMs
}

// ─── Three nights without a run ─────────────────────────────────────────────────────────────────

export const MISSED_PREFIX = 'night-shift-missed-'
const DAY_MS = 86_400_000
/** After this long without a finished run of a nightly job, it is said. */
export const MISSED_AFTER_MS = 3 * DAY_MS

/** The notice that a job has not run for three nights, or null when it has run. Pure but for the clock it is given. */
export function missedNotice(job: NightJob, rec: JobRecord | undefined, firstSeenAt: string, now: Date):
  { id: string; title: string; body: string } | null {
  const since = rec?.lastDoneAt ?? firstSeenAt
  // A job that runs less often than nightly is given its own period on top.
  if (now.getTime() - Date.parse(since) < MISSED_AFTER_MS + Math.max(0, job.everyMs - DAY_MS)) return null
  const held = (rec?.held ?? []).filter(h => h.at > since)
  const lines = held.map(h => `- the night of ${h.night}: ${h.why.join('; ')}`)
  const ended = rec?.lastEnd && rec.lastEnd !== 'done' && rec.lastStartAt && rec.lastStartAt > since
    ? `\n\nIts last start, on ${rec.lastStartAt.slice(0, 10)}, ended ${rec.lastEnd === 'cut' ? 'cut, because the PC stopped being quiet' : rec.lastEnd === 'timed-out' ? 'at its time cap' : 'in a failure'}${rec.lastLine ? `: ${rec.lastLine}` : ''}.`
    : ''
  const body = [
    `${job.name[0]!.toUpperCase()}${job.name.slice(1)} has not finished a run since ${rec?.lastDoneAt ? rec.lastDoneAt.slice(0, 10) : `the night shift started on ${firstSeenAt.slice(0, 10)}`}. A job of the night shift runs only between midnight and 06:30 while the PC is quiet.`,
    lines.length ? `What held it:\n${lines.join('\n')}` : 'No night on which the gate looked is recorded: the daemon was probably not running at night, or the PC was asleep.',
    `${ended}`.trim(),
    `Nothing is wrong with the PC because of this; what is wrong is that the check stopped. To run it now by hand: bun --no-install engine/night/run.ts --job ${job.id}. To see what the gate reads: bun --no-install engine/night/run.ts --status.`,
  ].filter(Boolean)
  return { id: `${MISSED_PREFIX}${job.id}-${since.slice(0, 10).replace(/-/g, '')}`, title: `${job.name[0]!.toUpperCase()}${job.name.slice(1)} has not run for three nights`, body: body.join('\n\n') }
}

/** Say it, or take it back once the job has run. */
function sayMissed(home: string, job: NightJob, rec: JobRecord | undefined, firstSeenAt: string, now: Date, log: (line: string) => void): void {
  const n = missedNotice(job, rec, firstSeenAt, now)
  if (n) {
    const kept = postNotice(home, { ...n, from: 'night shift' }, () => now)
    if (!kept.ok) log(`[night] the notice that ${job.id} has not run could not be kept: ${kept.why}`)
    return
  }
  for (const open of listNotices(home, { prefix: `${MISSED_PREFIX}${job.id}-` }).notices.filter(x => x.closed === null)) {
    const why = withdrawNotice(home, open.id, `${job.name} has run again.`, () => now)
    if (why) log(`[night] ${open.id} could not be taken back: ${why}`)
  }
}

// ─── Running a job ──────────────────────────────────────────────────────────────────────────────

export type JobRun = { how: JobEnd; line: string; ms: number }

/**
 * Run `command` as a job: its tree owned from the start, at below normal priority, ended at `capMs`, and ended when
 * `stillQuiet` says quiet is over (looked at every `lookMs`). `line` is the job's last line of output, or why it ended.
 */
export async function runJobProcess(o: {
  command: string[]; cwd: string; capMs: number; lookMs?: number
  stillQuiet: () => Promise<Verdict>
  own?: (root: TreeRoot) => OwnedTree
  log: (line: string) => void
  env?: NodeJS.ProcessEnv
}): Promise<JobRun> {
  const stop = new AbortController()
  let cutWhy: string[] = []
  let looking = false
  const started = Date.now()
  const look = setInterval(() => {
    if (looking || stop.signal.aborted) return
    looking = true
    void o.stillQuiet().then(v => { if (!v.quiet && !stop.signal.aborted) { cutWhy = v.why; stop.abort() } }, e => {
      cutWhy = [`quiet could not be looked at (${e instanceof Error ? e.message : String(e)})`]
      stop.abort()
    }).finally(() => { looking = false })
  }, o.lookMs ?? LOOK_MS)
  try {
    const end = await ownedExec(cb => {
      // The job reports through a notice, never to the phone: the daemon's ntfy credentials are left out.
      const child = execFile(o.command[0]!, o.command.slice(1), { cwd: o.cwd, env: withoutPhoneCredentials(o.env ?? process.env), windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, cb)
      try {
        if (child.pid) setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL)
      } catch (e) {
        o.log(`[night] the job's priority could not be lowered: ${e instanceof Error ? e.message : String(e)}`)
      }
      return child
    }, { capMs: o.capMs, signal: stop.signal, own: o.own ?? (root => ownProcessTree(root, o.log)) })
    const ms = Date.now() - started
    const last = (end.stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? '').slice(0, 300)
    if (end.stopped) return { how: 'cut', line: `cut after ${Math.round(ms / 1000)} s: ${cutWhy.join('; ')}`, ms }
    if (end.timedOut) return { how: 'timed-out', line: `ended at its cap of ${Math.round(o.capMs / 60000)} min`, ms }
    if (end.err) return { how: 'failed', line: last || (end.stderr.trim().split(/\r?\n/).pop() ?? end.err.message).slice(0, 300), ms }
    return { how: 'done', line: last, ms }
  } finally {
    clearInterval(look)
  }
}

let running = false

export type ShiftOptions = {
  home: string
  env?: NodeJS.ProcessEnv
  now?: () => Date
  log?: (line: string) => void
  jobs?: NightJob[]
  readers?: QuietReaders
  meter?: CpuMeter
  /** How long the processor is measured before a start; tests shorten it. */
  measureMs?: number
  /** The job's command; default `bun --no-install engine/night/run.ts --job <id>`. */
  command?: (job: NightJob) => string[]
  wait?: (ms: number) => Promise<void>
  own?: (root: TreeRoot) => OwnedTree
  lookMs?: number
}

/**
 * The daemon's hook, called from its hourly housekeeping. Starts at most one job, and only inside the window and while
 * the PC is quiet; says once when a job has not run for three nights. Never throws; one line in the log for what it did.
 */
export async function nightShift(o: ShiftOptions): Promise<void> {
  const log = o.log ?? ((line: string) => console.log(line))
  const env = o.env ?? process.env
  if (running || nightShiftMode(env) === 'off') return
  running = true
  try {
    const now = (o.now ?? (() => new Date()))()
    const state = loadShiftState(o.home, now, log)
    const jobs = o.jobs ?? NIGHT_JOBS
    // A job that is off (its own `enabled` says why) is never started and its nights are not counted.
    const on = jobs.filter(j => !j.enabled || j.enabled({ home: o.home, env }) === null)
    for (const job of on) sayMissed(o.home, job, state.jobs[job.id], state.firstSeenAt, now, log)
    const job = on.find(j => isDue(j, state.jobs[j.id], now))
    if (!job || !inWindow(now)) { saveShiftState(o.home, state); return }

    const readers = o.readers ?? liveReaders({ home: o.home, dashboardUrl: dashboardUrlOf(env) })
    const meter = o.meter ?? new CpuMeter()
    const wait = o.wait ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
    const measureMs = o.measureMs ?? CPU_WINDOW_MS
    const cpuCount = cpus().length
    // The processor is measured over a minute before a start; the window may close meanwhile.
    for (let t = 0; t < measureMs; t += LOOK_MS) { meter.sample(); await wait(Math.min(LOOK_MS, measureMs - t)) }
    const at = (o.now ?? (() => new Date()))()
    const verdict = inWindow(at) ? quietVerdict(await readQuiet(readers, meter), { cpuCount }) : { quiet: false, why: ['the window closed'] }
    if (!verdict.quiet) {
      state.jobs[job.id] = noteHeld(state.jobs[job.id] ?? {}, nightOf(at), at, verdict.why)
      saveShiftState(o.home, state)
      log(`[night] ${job.id} not started: ${verdict.why.join('; ')}`)
      return
    }

    state.jobs[job.id] = { ...state.jobs[job.id], lastNight: nightOf(at), lastStartAt: at.toISOString() }
    saveShiftState(o.home, state)
    log(`[night] ${job.id} started`)
    const run = await runJobProcess({
      command: (o.command ?? (j => [process.execPath, ...bunNoInstall(process.execPath), RUN_SCRIPT, '--job', j.id]))(job),
      cwd: REPO_ROOT, capMs: job.capMs, lookMs: o.lookMs, own: o.own, log, env,
      stillQuiet: async () => {
        const t = (o.now ?? (() => new Date()))()
        if (!inWindow(t)) return { quiet: false, why: ['the window closed'] }
        return quietVerdict(await readQuiet(readers, meter), { running: { cores: job.cores }, cpuCount })
      },
    })
    const end = (o.now ?? (() => new Date()))()
    const after = loadShiftState(o.home, end, log)
    after.jobs[job.id] = {
      ...after.jobs[job.id], lastEnd: run.how, lastEndAt: end.toISOString(), lastLine: run.line,
      ...(run.how === 'done' ? { lastDoneAt: end.toISOString() } : {}),
    }
    saveShiftState(o.home, after)
    if (run.how === 'done') sayMissed(o.home, job, after.jobs[job.id], after.firstSeenAt, end, log)
    log(`[night] ${job.id} ${run.how} after ${Math.round(run.ms / 1000)} s: ${run.line}`)
  } catch (e) {
    log(`[night] the night shift failed: ${e instanceof Error ? e.message : String(e)}`)
  } finally {
    running = false
  }
}
