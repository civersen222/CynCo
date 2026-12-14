// The night shift's gate and runner (engine/night/gate.ts, shift.ts): the decision over injected readings, the state
// file, the switch, the three-nights notice, the daemon's hook, and a real child process tree ended when quiet ends.
// No case reads this PC's idle time, engines, guard folder or processor: every reader is injected.
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CpuMeter, QUIET_CPU_PCT, QUIET_INPUT_S, cpuTimes, dashboardUrlOf, inWindow, nightOf, quietVerdict, readQuiet, type QuietReaders, type QuietReadings,
} from '../../night/gate.js'
import {
  MISSED_PREFIX, isDue, loadShiftState, missedNotice, nightShift, nightShiftMode, runJobProcess, saveShiftState, shiftFile, type ShiftState,
} from '../../night/shift.js'
import { NIGHT_JOBS, type NightJob } from '../../night/jobs.js'
import { listNotices } from '../../notices.js'
import { endMarked, goneWithin, newMark, watchMarked, type MarkWatch } from '../helpers/markedProcesses.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'cynco-night-shift-')); dirs.push(d); return d }
const marks: string[] = []
const watches: MarkWatch[] = []
afterEach(async () => {
  for (const w of watches.splice(0)) await w.stop().catch(() => undefined)
  for (const m of marks.splice(0)) endMarked(m)
})

const QUIET: QuietReadings = { idleS: 3600, engineOpen: 0, daemonOpen: 0, gpuClaim: null, openBaselines: 0, cpuPct: 3 }
/** Local times: the window is local midnight to 06:30. */
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m)

describe('the window', () => {
  it('is local midnight to 06:30, and a night is its local date', () => {
    expect(inWindow(at(15, 0, 0))).toBe(true)
    expect(inWindow(at(15, 6, 29))).toBe(true)
    expect(inWindow(at(15, 6, 30))).toBe(false)
    expect(inWindow(at(14, 23, 59))).toBe(false)
    expect(nightOf(at(15, 3))).toBe('2026-12-15')
  })
})

describe('quietVerdict', () => {
  it('quiet only when every reading says so', () => {
    expect(quietVerdict(QUIET, { cpuCount: 32 })).toEqual({ quiet: true, why: [] })
  })

  it('each reading that is not quiet is named', () => {
    const v = quietVerdict({ idleS: 120, engineOpen: 2, daemonOpen: 1, gpuClaim: 'mission-a:t1', openBaselines: 1, cpuPct: 40 }, { cpuCount: 32 })
    expect(v.quiet).toBe(false)
    expect(v.why).toEqual([
      'someone used the keyboard or mouse 2 min ago',
      'the engine has 2 things open (a turn, a model request or a one-shot)',
      'the daemon runs 1 one-shot',
      'the graphics card is claimed (mission-a:t1)',
      'an unattended run is under way (1 open integrity baseline)',
      `the processor was 40% busy over the last minute (${QUIET_CPU_PCT}% at most)`,
    ])
  })

  it('a reading that cannot be taken is not quiet', () => {
    const v = quietVerdict({ idleS: null, engineOpen: null, daemonOpen: 0, gpuClaim: null, openBaselines: null, cpuPct: null }, { cpuCount: 8 })
    expect(v.why).toEqual([
      'the time since the last keyboard or mouse input cannot be read',
      'the engine answers and what is open in it cannot be read',
      'the integrity guard\'s open baselines cannot be listed',
      'the processor has not been measured over a minute yet',
    ])
  })

  it('just under 30 minutes of no input is not quiet; a running job is allowed its own cores', () => {
    expect(quietVerdict({ ...QUIET, idleS: QUIET_INPUT_S - 1 }, { cpuCount: 8 }).quiet).toBe(false)
    expect(quietVerdict({ ...QUIET, cpuPct: 20 }, { cpuCount: 8 }).quiet).toBe(false)
    // One core of eight is 12.5% more.
    expect(quietVerdict({ ...QUIET, cpuPct: 20 }, { cpuCount: 8, running: { cores: 1 } }).quiet).toBe(true)
  })
})

describe('CpuMeter', () => {
  it('the busy share over the last minute, and nothing before a minute was measured', () => {
    let t = 0
    let times = { busy: 0, total: 0 }
    const m = new CpuMeter(() => times, () => t)
    m.sample()
    expect(m.busyPct()).toBeNull()
    t = 30_000; times = { busy: 100, total: 1000 }; m.sample()
    expect(m.busyPct()).toBeNull()
    t = 60_000; times = { busy: 250, total: 2000 }; m.sample()
    expect(m.busyPct()).toBeCloseTo(12.5)
    expect(cpuTimes([{ times: { user: 1, nice: 0, sys: 2, idle: 7, irq: 0 } }])).toEqual({ busy: 3, total: 10 })
  })
})

describe('readQuiet', () => {
  it('a reader that throws is a reading that cannot be taken', async () => {
    const readers: QuietReaders = {
      idleS: async () => { throw new Error('no ffi') }, engineOpen: async () => 0, daemonOpen: () => 0, gpuClaim: () => null,
      openBaselines: () => { throw new Error('EACCES') },
    }
    const r = await readQuiet(readers, new CpuMeter(() => ({ busy: 0, total: 0 })))
    expect(r).toMatchObject({ idleS: null, openBaselines: null, engineOpen: 0 })
  })

  it('the engine is the one in the phone engine\'s seat, by the bridge port', () => {
    expect(dashboardUrlOf({})).toBe('http://127.0.0.1:9161')
    expect(dashboardUrlOf({ LOCALCODE_WS_PORT: '19460' })).toBe('http://127.0.0.1:19461')
  })
})

describe('the switch and the state file', () => {
  it('LOCALCODE_NIGHT_SHIFT: on by default, off, offline', () => {
    expect(nightShiftMode({})).toBe('on')
    expect(nightShiftMode({ LOCALCODE_NIGHT_SHIFT: 'OFF' })).toBe('off')
    expect(nightShiftMode({ LOCALCODE_NIGHT_SHIFT: '0' })).toBe('off')
    expect(nightShiftMode({ LOCALCODE_NIGHT_SHIFT: 'offline' })).toBe('offline')
  })

  it('is kept under <home>/night/ by a rename, and one that cannot be read is said and started afresh', () => {
    const home = scratch()
    const now = at(15, 2)
    const s: ShiftState = { version: 1, firstSeenAt: now.toISOString(), jobs: { 'security-watch': { lastNight: '2026-12-15', lastEnd: 'done' } } }
    saveShiftState(home, s)
    expect(loadShiftState(home, now, () => {})).toEqual(s)
    expect(readdirSync(join(home, 'night'))).toEqual(['shift.json'])
    writeFileSync(shiftFile(home), '{')
    const lines: string[] = []
    expect(loadShiftState(home, now, l => lines.push(l)).jobs).toEqual({})
    expect(lines[0]).toMatch(/cannot be used/)
  })

  it('a job is due once a night, and again when its last finished run is old enough', () => {
    const job = NIGHT_JOBS[0]!
    expect(isDue(job, undefined, at(15, 2))).toBe(true)
    expect(isDue(job, { lastNight: '2026-12-15' }, at(15, 4))).toBe(false)
    expect(isDue(job, { lastNight: '2026-12-15', lastDoneAt: at(15, 2).toISOString() }, at(16, 1))).toBe(true)
  })
})

describe('three nights without a run', () => {
  const job = NIGHT_JOBS[0]!
  it('nothing before three days; then one notice that says what held it', () => {
    const first = at(12, 12).toISOString()
    expect(missedNotice(job, undefined, first, at(14, 12))).toBeNull()
    const n = missedNotice(job, { held: [
      { night: '2026-12-13', at: at(13, 1).toISOString(), why: ['someone used the keyboard or mouse 3 min ago'] },
      { night: '2026-12-14', at: at(14, 2).toISOString(), why: ['the processor was 60% busy over the last minute (15% at most)'] },
    ] }, first, at(15, 13))
    expect(n!.title).toBe('The security watch has not run for three nights')
    expect(n!.body).toContain('- the night of 2026-12-13: someone used the keyboard or mouse 3 min ago')
    expect(n!.body).toContain('- the night of 2026-12-14: the processor was 60% busy')
    expect(n!.id.startsWith(`${MISSED_PREFIX}security-watch-`)).toBe(true)
  })

  it('with no look recorded it says the daemon was probably not running at night', () => {
    const n = missedNotice(job, undefined, at(1, 12).toISOString(), at(15, 12))
    expect(n!.body).toContain('No night on which the gate looked is recorded')
  })
})

/** A job command that prints a line and ends, or that starts a marked grandchild and waits. */
const node = process.execPath
const quick = (line: string) => [node, '-e', `console.log(${JSON.stringify(line)})`]
const job: NightJob = { id: 'security-watch', name: 'the security watch', everyMs: 20 * 3_600_000, capMs: 80_000, cores: 1 } // a cap no loaded suite reaches: a child's start once took over 30 s
const readersFrom = (r: QuietReadings): QuietReaders => ({
  idleS: async () => r.idleS, engineOpen: async () => r.engineOpen, daemonOpen: () => r.daemonOpen, gpuClaim: () => r.gpuClaim, openBaselines: () => r.openBaselines,
})
/** A meter that already has a minute of a quiet processor behind it. */
function quietMeter(): CpuMeter {
  let t = 0
  const m = new CpuMeter(() => ({ busy: t / 100, total: t }), () => t)
  m.sample()
  t = 61_000
  return m
}

describe('nightShift, the daemon\'s hook', () => {
  const base = (home: string, now: Date, over: Partial<Parameters<typeof nightShift>[0]> = {}) => ({
    // The job's process is given this process's environment: an empty one leaves a Windows child without SystemRoot.
    home, env: { ...process.env }, now: () => now, log: () => {}, jobs: [job], readers: readersFrom(QUIET), meter: quietMeter(), measureMs: 0, wait: async () => {},
    command: () => quick('[security-watch] nothing to say'), ...over,
  })

  it('outside the window it starts nothing', async () => {
    const home = scratch()
    await nightShift(base(home, at(15, 14)))
    expect(loadShiftState(home, at(15, 14), () => {}).jobs).toEqual({})
  })

  it('switched off it does nothing at all', async () => {
    const home = scratch()
    await nightShift(base(home, at(15, 2), { env: { LOCALCODE_NIGHT_SHIFT: 'off' } }))
    expect(existsSync(shiftFile(home))).toBe(false)
  })

  it('not quiet: not started, and what held it is kept for the night', async () => {
    const home = scratch()
    await nightShift(base(home, at(15, 2), { readers: readersFrom({ ...QUIET, idleS: 60 }) }))
    const rec = loadShiftState(home, at(15, 2), () => {}).jobs['security-watch']!
    expect(rec.lastStartAt).toBeUndefined()
    expect(rec.held).toEqual([{ night: '2026-12-15', at: at(15, 2).toISOString(), why: ['someone used the keyboard or mouse 1 min ago'] }])
  })

  it('quiet: the job runs in a process of its own, its last line and end are kept, and it is not started again that night', async () => {
    const home = scratch()
    let started = 0
    const o = base(home, at(15, 2), { command: () => { started++; return quick('[security-watch] 1 changed, 0 wrong, 0 not read; notice security-watch-20261215 new') } })
    await nightShift(o)
    const rec = loadShiftState(home, at(15, 2), () => {}).jobs['security-watch']!
    expect(rec).toMatchObject({ lastNight: '2026-12-15', lastEnd: 'done', lastLine: '[security-watch] 1 changed, 0 wrong, 0 not read; notice security-watch-20261215 new' })
    expect(rec.lastDoneAt).toBeDefined()
    await nightShift({ ...o, now: () => at(15, 4) })
    expect(started).toBe(1)
  }, 90_000)

  it('a job that fails is kept as failed, with its line', async () => {
    const home = scratch()
    await nightShift(base(home, at(15, 2), { command: () => [node, '-e', 'console.log("[security-watch] not finished: boom"); process.exit(1)'] }))
    expect(loadShiftState(home, at(15, 2), () => {}).jobs['security-watch']).toMatchObject({ lastEnd: 'failed', lastLine: '[security-watch] not finished: boom' })
  }, 90_000)

  it('after three nights without a run it leaves a notice, and takes it back once the job has run', async () => {
    const home = scratch()
    mkdirSync(join(home, 'night'))
    saveShiftState(home, { version: 1, firstSeenAt: at(10, 12).toISOString(), jobs: {} })
    await nightShift(base(home, at(14, 14)))
    const missed = listNotices(home, { prefix: MISSED_PREFIX }).notices
    expect(missed).toHaveLength(1)
    expect(missed[0]!.closed).toBeNull()
    await nightShift(base(home, at(15, 2)))
    expect(listNotices(home, { prefix: MISSED_PREFIX }).notices[0]!.closed).toMatchObject({ withdrawn: 'the security watch has run again.' })
  }, 90_000)

  it('is called from the daemon\'s hourly housekeeping by one import and one call', () => {
    const main = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'daemon', 'main.ts'), 'utf8')
    expect(main).toMatch(/^import \{ nightShift \} from '\.\.\/night\/shift\.js'\r?$/m)
    const housekeep = main.slice(main.indexOf('const housekeep = (): void => {'), main.indexOf('const housekeeping = setInterval'))
    expect(housekeep).toContain('void nightShift({ home: cyncoHome() })')
  })
})

describe('runJobProcess: the job\'s tree is ended when quiet ends', () => {
  it('a real child and the grandchild it started are ended, and the job is marked cut with why', async () => {
    const mark = newMark('nightcut')
    marks.push(mark)
    const w = watchMarked(mark)
    watches.push(w)
    await w.ready
    const pidFile = join(scratch(), 'pid')
    // The job: a node that starts a marked grandchild, writes its pid, and waits.
    const script = `const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000) // ${mark}'], { stdio: 'ignore' }); require('fs').writeFileSync(${JSON.stringify(pidFile.replace(/\\/g, '/'))}, String(c.pid)); setTimeout(() => {}, 120000)`
    // Quiet until the watcher has seen the grandchild carrying its mark (under a loaded suite a listing takes seconds,
    // and a cut before it would leave nothing seen), then someone touches the mouse.
    const seenYet = (): boolean => existsSync(pidFile) && w.seen().includes(Number(readFileSync(pidFile, 'utf8')))
    const run = await runJobProcess({
      command: [node, '-e', script], cwd: process.cwd(), capMs: 90_000, lookMs: 200, log: () => {},
      stillQuiet: async () => (seenYet() ? { quiet: false, why: ['someone used the keyboard or mouse 0 min ago'] } : { quiet: true, why: [] }),
    })
    expect(run.how).toBe('cut')
    expect(run.line).toMatch(/^cut after \d+ s: someone used the keyboard or mouse 0 min ago$/)
    const pid = Number(readFileSync(pidFile, 'utf8'))
    expect(await w.stop(), `the grandchild ${pid} was never seen carrying its mark`).toContain(pid)
    expect(await goneWithin(pid, mark), `the grandchild ${pid} outlived the cut`).toBe(true)
  }, 120_000)

  it('the job is not handed the daemon\'s phone credentials (CYNCO_NTFY_*), and keeps the rest of its environment', async () => {
    const run = await runJobProcess({
      command: [node, '-e', 'console.log(JSON.stringify([process.env.CYNCO_NTFY_URL ?? null, process.env.CYNCO_NTFY_TOPIC ?? null, process.env.NIGHT_KEEP ?? null]))'],
      cwd: process.cwd(), capMs: 30_000, log: () => {}, stillQuiet: async () => ({ quiet: true, why: [] }),
      env: { ...process.env, CYNCO_NTFY_URL: 'https://ntfy.example/x', CYNCO_NTFY_TOPIC: 'topic', NIGHT_KEEP: 'kept' },
    })
    expect(run).toMatchObject({ how: 'done', line: '[null,null,"kept"]' })
  }, 90_000)

  it('a job past its cap is ended and marked timed out', async () => {
    const run = await runJobProcess({ command: [node, '-e', 'setTimeout(() => {}, 60000)'], cwd: process.cwd(), capMs: 800, lookMs: 100, log: () => {}, stillQuiet: async () => ({ quiet: true, why: [] }) })
    expect(run.how).toBe('timed-out')
  }, 90_000)
})
