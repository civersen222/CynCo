// The engine says when its event loop was blocked (F225).
//
// 2026-11-12: after the first turn on a freshly loaded model the dashboard did not answer for 20 s, and
// earlier that day for 8 s. `/api/session` is served from memory, so the loop itself was held by something
// synchronous. The engine log has no times in it, and nothing in it said the loop had stopped: the
// stall could not be placed between two lines afterwards, and it could not be reproduced on demand.
import { describe, expect, it } from 'vitest'
import { createLoopWatch, startLoopWatch } from '../loopWatch.js'
import { logLineEvents } from '../power/reporter/logTail.js'

describe('createLoopWatch', () => {
  // `cpu` is the processor time the process has used so far, in ms: a test moves it by hand, as it moves the clock.
  const rig = (thresholdMs = 1000, withCpu = true) => {
    let t = 0
    let cpu = 0
    const lines: string[] = []
    const watch = createLoopWatch({
      tickMs: 100, thresholdMs, now: () => t, wallClock: () => new Date('2026-11-12T00:14:55Z'), log: l => lines.push(l),
      cpuMs: withCpu ? () => cpu : () => null,
    })
    return { lines, tick: (after: number, cpuUsed = 0) => { t += after; cpu += cpuUsed; watch.tick() } }
  }
  const TAIL = ': nothing was answered meanwhile (the dashboard, the phone, a Stop). What ran is in the lines just above.'

  it('says nothing while ticks arrive on time, or a little late', () => {
    const { lines, tick } = rig()
    for (const after of [100, 100, 140, 100, 900, 100]) tick(after)
    expect(lines).toEqual([])
  })

  it('a tick that arrives late by more than the threshold is a blocked loop: how long, and when it ended', () => {
    const { lines, tick } = rig(1000, false)
    tick(100); tick(20_500); tick(100)
    expect(lines).toEqual([`[engine] the event loop was blocked for 20.4 s, until 00:14:55Z${TAIL}`])
  })

  // F311. On an idle engine the line stood under nothing 39 times in two days (2026-11-16), and 163 of the
  // 229 in the log read on 2026-12-08 stood directly under another: it could not say whether the engine had
  // been working or had not been run.
  describe('whose fault a block was: the processor time the engine used in it (F311)', () => {
    it('nearly all of it: the engine was computing, so the work is its own', () => {
      const { lines, tick } = rig()
      tick(100, 2); tick(20_500, 19_900)
      expect(lines).toEqual([`[engine] the event loop was blocked for 20.4 s, until 00:14:55Z, and the engine used 19.9 s of processor time in it (it was computing: synchronous work of its own)${TAIL}`])
    })

    it('next to none: the engine waited (a program it started, a file) or the machine did not run it', () => {
      const { lines, tick } = rig()
      tick(100, 2); tick(5_100, 16)
      expect(lines).toEqual([`[engine] the event loop was blocked for 5.0 s, until 00:14:55Z, and the engine used 0.0 s of processor time in it (it was not computing: it waited for a program it had started or for a file, or the machine did not run it)${TAIL}`])
    })

    it('in between: both numbers, and no verdict', () => {
      const { lines, tick } = rig()
      tick(100); tick(4_100, 1_300)
      expect(lines).toEqual([`[engine] the event loop was blocked for 4.0 s, until 00:14:55Z, and the engine used 1.3 s of processor time in it (part computing, part waiting)${TAIL}`])
    })

    it('only the time used since the last tick counts: an engine that worked hard before the block is not blamed for it', () => {
      const { lines, tick } = rig()
      tick(100, 90); tick(100, 95); tick(100, 99); tick(3_100, 10)
      expect(lines[0]).toMatch(/blocked for 3\.0 s.*used 0\.0 s of processor time.*it was not computing/)
    })

    it('several threads at work can use more processor time than the block lasted: still computing', () => {
      const { lines, tick } = rig()
      tick(100); tick(2_100, 3_400)
      expect(lines[0]).toMatch(/blocked for 2\.0 s.*used 3\.4 s of processor time in it \(it was computing/)
    })

    it('a sleeping PC used none, and the line still says it may have been asleep', () => {
      const { lines, tick } = rig()
      tick(100); tick(40 * 60_000 + 100, 30)
      expect(lines[0]).toMatch(/blocked for 2400\.0 s \(or the PC was asleep\), until 00:14:55Z, and the engine used 0\.0 s of processor time in it \(it was not computing/)
    })

    it('a processor time that cannot be read, or runs backwards, leaves the line as it was', () => {
      let t = 0
      const lines: string[] = []
      const readings: (number | null)[] = [50, null, 40, 10]
      const watch = createLoopWatch({ tickMs: 100, thresholdMs: 1000, now: () => t, wallClock: () => new Date('2026-11-12T00:14:55Z'), log: l => lines.push(l), cpuMs: () => readings.shift() ?? null })
      t += 3_100; watch.tick()   // 50 -> null: not readable now
      t += 3_100; watch.tick()   // null -> 40: no reading to measure from
      t += 3_100; watch.tick()   // 40 -> 10: backwards
      expect(lines).toEqual([0, 1, 2].map(() => `[engine] the event loop was blocked for 3.0 s, until 00:14:55Z${TAIL}`))
    })

    it('the box reporter still reads the line: how long and until when (engine/power/reporter/logTail.ts)', () => {
      const { lines, tick } = rig()
      tick(100); tick(5_300, 5_000)
      const events = logLineEvents(lines, new Date('2026-11-12T00:15:10Z'))
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({ kind: 'engine.loop_blocked', data: { seconds: 5.2, until: '2026-11-12T00:14:55Z' } })
    })
  })

  it('each block is said once, and the next one is measured from where the last ended', () => {
    const { lines, tick } = rig()
    tick(3100); tick(100); tick(100); tick(1600)
    expect(lines.map(l => /blocked for ([\d.]+) s/.exec(l)?.[1])).toEqual(['3.0', '1.5'])
  })

  it('a gap as long as a sleeping PC is said to be possibly that', () => {
    const { lines, tick } = rig()
    tick(100); tick(40 * 60_000 + 100)
    expect(lines[0]).toMatch(/blocked for 2400\.0 s.*or the PC was asleep/)
  })
})

describe('startLoopWatch, for real', () => {
  it('a synchronous wait on the loop is reported; an asynchronous one is not', async () => {
    const lines: string[] = []
    const watch = startLoopWatch({ tickMs: 20, thresholdMs: 150, log: l => lines.push(l) })
    try {
      await new Promise(r => setTimeout(r, 300))
      expect(lines).toEqual([])
      const until = Date.now() + 400
      while (Date.now() < until) { /* hold the loop, as synchronous work does */ }
      await new Promise(r => setTimeout(r, 80))
      expect(lines).toHaveLength(1)
      expect(Number(/blocked for ([\d.]+) s/.exec(lines[0])![1])).toBeGreaterThanOrEqual(0.2)
    } finally {
      watch.stop()
    }
  })

  // F311, with the real clock and the real `process.cpuUsage()`: the two blocks an engine can have. A loop
  // that spins is the engine's own work; a wait that uses no processor (what `execSync` is to its parent,
  // and what a machine that does not run the process looks like) is not.
  it('a spinning loop is said to be computing, a wait that uses no processor is said not to be', async () => {
    const lines: string[] = []
    const watch = startLoopWatch({ tickMs: 20, thresholdMs: 250, log: l => lines.push(l) })
    const used = (line: string) => Number(/used ([\d.]+) s of processor time/.exec(line)?.[1])
    const blocked = (line: string) => Number(/blocked for ([\d.]+) s/.exec(line)?.[1])
    const cpuNow = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000 }
    try {
      await new Promise(r => setTimeout(r, 100))
      // Spin until this process has used 0.6 s of processor time, however long the machine takes to give it
      // that: the suite shares this PC's processors, and a spin measured by the clock may be given few.
      const from = cpuNow()
      while (cpuNow() - from < 600) { /* spin */ }
      await new Promise(r => setTimeout(r, 100))
      const spin = lines.find(l => used(l) >= 0.5)
      expect(spin, `no line carries the spin's processor time: ${JSON.stringify(lines)}`).toBeDefined()
      expect(blocked(spin!)).toBeGreaterThanOrEqual(0.5)
      expect(spin).toMatch(/it was computing|part computing/)

      // The first line after this point is the wait's: the tick that follows it writes it.
      const before = lines.length
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 800)
      await new Promise(r => setTimeout(r, 100))
      expect(lines.length).toBeGreaterThan(before)
      const wait = lines[before]
      expect(blocked(wait)).toBeGreaterThanOrEqual(0.7)
      expect(used(wait)).toBeLessThanOrEqual(0.25)
      expect(wait).not.toMatch(/it was computing/)
    } finally {
      watch.stop()
    }
  })

  it('the engine starts it once it is ready', async () => {
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('engine/main.ts', 'utf-8')).toMatch(/startLoopWatch\(\)/)
  })
})
