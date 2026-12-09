// F268: the process manager reads every line its llama-server writes. This pins what it does with the
// timing line of a finished task: measures what the model takes on the card (once per load), says in the
// chat when the model writes far below its usual speed, with what the card holds, and when it is back.
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ProcessManager } from '../../llama/processManager.js'
import { readMeasured, writeMeasured } from '../../llama/measuredStore.js'
import type { CardRecord, GpuHolder } from '../../llama/cardUse.js'
import type { GpuMemory } from '../../llama/hostResources.js'
import { evalTimingLine as task } from '../helpers/serverLines.js'

const MODEL = 'slow-model-wiring.gguf'
const CTX = '131072'
const CARD = '0x00000000_0x000102f8'
const SERVER_PID = 4242
const HEALTHY: CardRecord = { totalMib: 29804, onCardMib: 28432 }

const gpu = (usedMib: number): GpuMemory => ({ totalMib: 32607, usedMib, freeMib: 32607 - usedMib, source: 'nvidia-smi' })
const unreadable: GpuMemory = { totalMib: 0, usedMib: 0, freeMib: 0, source: 'unavailable' }
const row = (pid: number, name: string, dedicatedMib: number, sharedMib = 0): GpuHolder => ({ pid, adapter: CARD, name, dedicatedMib, sharedMib })
const desktop = [row(2464, 'dwm', 3174), row(13048, 'firefox', 1044)]
const bambu = [row(55140, 'bambu-studio', 399), row(32244, 'bambu-studio', 379)]
/** The card as it was while the model crawled, and as it was at full speed (2026-11-30). */
const SHORT = { gpu: gpu(31616), holders: [row(SERVER_PID, 'llama-server', 28119, 1690), ...desktop, ...bambu] }
const FITS = { gpu: gpu(30564), holders: [row(SERVER_PID, 'llama-server', 28432, 1372), ...desktop] }

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

type Reading = { gpu: GpuMemory; holders: GpuHolder[] | null }
function rig(opts: { usual?: number; records?: CardRecord[]; readings: Reading[]; relieved?: number; readThrows?: boolean; specType?: string }) {
  const storeDir = mkdtempSync(join(tmpdir(), 'cynco-slow-model-'))
  dirs.push(storeDir)
  if (opts.usual !== undefined) writeMeasured(storeDir, MODEL, { tokPerSec: opts.usual })
  if (opts.records) writeMeasured(storeDir, MODEL, { card: { ctx: Number(CTX), records: opts.records } })
  const calls = { reads: 0, relief: 0, waits: [] as number[] }
  const said: string[] = []
  const pm = new ProcessManager({
    binaryPath: 'nope', modelPath: join(tmpdir(), MODEL), port: 1, storeDir,
    ...(opts.specType ? { specType: opts.specType } : {}),
    readCard: async () => {
      calls.reads++
      if (opts.readThrows) throw new Error('counters exploded')
      return opts.readings[Math.min(calls.reads - 1, opts.readings.length - 1)]
    },
  })
  pm.onWaiting = m => said.push(m)
  ;(pm as any).child = { pid: SERVER_PID, exitCode: null }
  ;(pm as any).wait = async (ms: number) => { calls.waits.push(ms) }
  if (opts.relieved !== undefined) pm.relieveGpu = async () => { calls.relief++; return opts.relieved as number }
  return { pm, said, calls, storeDir }
}

describe('a slow model is said in the chat, with what the card holds (F268)', () => {
  it('the slow evening: the first finished task of the load is slow and 313 MiB of the model is off the card: one line says both', async () => {
    const r = rig({ usual: 36.5, records: [HEALTHY], readings: [SHORT] })
    await r.pm.observeServerLine(task(695, 3.2))
    expect(r.said).toHaveLength(1)
    expect(r.said[0]).toMatch(/^Writing is slow: 3\.2 tokens a second, where this model's usual here is 37\. Not all of the model is on the graphics card: 0\.3 GB of it that is on the card on other days is in system memory\. The graphics card has 1\.0 GB free of 31\.8 GB\. On it: this model 27\.5 GB, dwm 3\.1 GB, firefox 1\.0 GB, bambu-studio 0\.8 GB \(2\)\. Closing one of the other programs makes room\.$/)

    // The turns after it are as slow and say nothing more; the turn after Bambu Studio closed says it is back.
    await r.pm.observeServerLine(task(149, 4.3))
    await r.pm.observeServerLine(task(126, 0.68))
    expect(r.said).toHaveLength(1)
    await r.pm.observeServerLine(task(194, 35.6))
    expect(r.said).toEqual([r.said[0], 'Writing is back to its usual speed (36 tokens a second).'])
  })

  it('slow with as much of the model on the card as before: said so, and nobody is asked to let go of the card', async () => {
    const r = rig({ usual: 36.5, records: [HEALTHY], readings: [FITS], relieved: 1 })
    await r.pm.observeServerLine(task(200, 2))
    expect(r.said[0]).toMatch(/^Writing is slow: 2\.0 tokens a second, where this model's usual here is 37\. As much of the model is on the graphics card as on other days\. The graphics card has 2\.0 GB free/)
    expect(r.said[0]).not.toContain('Closing')
    expect(r.calls.relief).toBe(0)
  })

  it('slow and short, and relief lets something go: asked once, the card is read again after the delay, and the later reading is what is said', async () => {
    const r = rig({ usual: 36.5, records: [HEALTHY], readings: [SHORT, FITS], relieved: 1 })
    await r.pm.observeServerLine(task(200, 2))
    expect(r.calls).toEqual({ reads: 2, relief: 1, waits: [3000] })
    expect(r.said[0]).toContain('As much of the model is on the graphics card as on other days.')
  })

  it('slow and short with nothing to relieve: one reading, no wait', async () => {
    const r = rig({ usual: 36.5, records: [HEALTHY], readings: [SHORT], relieved: 0 })
    await r.pm.observeServerLine(task(200, 2))
    expect(r.calls).toEqual({ reads: 1, relief: 1, waits: [] })
    expect(r.said[0]).toContain('Not all of the model is on the graphics card: 0.3 GB')
  })

  it('a card that cannot be read, or a reader that throws: slow is still said, with that', async () => {
    const a = rig({ usual: 36.5, readings: [{ gpu: unreadable, holders: null }] })
    await a.pm.observeServerLine(task(200, 2))
    expect(a.said).toEqual(['Writing is slow: 2.0 tokens a second, where this model\'s usual here is 37. What holds the graphics card could not be read.'])
    const b = rig({ usual: 36.5, readings: [], readThrows: true })
    await b.pm.observeServerLine(task(200, 2))
    expect(b.said).toEqual(a.said)
  })
})

describe('what the model takes on the card is measured once per load and kept (F268)', () => {
  it('the first finished task of a load: the card is read, the record is kept, and nothing is said about a model at speed', async () => {
    const r = rig({ usual: 36.5, readings: [FITS] })
    await r.pm.observeServerLine(task(155, 41.2))
    expect(r.said).toEqual([])
    expect(readMeasured(r.storeDir, MODEL).card?.[CTX]).toEqual([HEALTHY])
    expect(r.pm.measuredOnCardMib()).toBe(28432)
    // No second reading for the tasks after it, and a new server is read again.
    await r.pm.observeServerLine(task(254, 39.1))
    expect(r.calls.reads).toBe(1)
    ;(r.pm as any).noteServerStarted()
    await r.pm.observeServerLine(task(254, 39.1))
    expect(r.calls.reads).toBe(2)
  })

  it('a first task at speed with part of the model off the card says nothing in the chat: only a slow model is said', async () => {
    const r = rig({ usual: 36.5, records: [HEALTHY], readings: [SHORT], relieved: 1 })
    await r.pm.observeServerLine(task(155, 41.2))
    expect(r.said).toEqual([])
    expect(r.calls.relief).toBe(0)
    expect(readMeasured(r.storeDir, MODEL).card?.[CTX]).toEqual([HEALTHY])
  })

  it('nothing was measured yet: no amount is handed to the pre-load check', () => {
    expect(rig({ readings: [FITS] }).pm.measuredOnCardMib()).toBeUndefined()
  })

  it('a server that has ended by the time the card is read leaves no record', async () => {
    const r = rig({ usual: 36.5, readings: [FITS] })
    ;(r.pm as any).child = null
    await r.pm.observeServerLine(task(155, 41.2))
    expect(readMeasured(r.storeDir, MODEL).card).toBeUndefined()
  })
})

describe('the speed of every task still reaches its other readers', () => {
  it('onEvalTokPerSec is told each task\'s speed, and the usual speed is kept for the next engine start', async () => {
    const r = rig({ readings: [FITS] })
    const told: number[] = []
    r.pm.onEvalTokPerSec = tps => told.push(tps)
    await r.pm.observeServerLine(task(155, 41.2))
    await r.pm.observeServerLine('[llama-server] I srv  update_slots: all slots are idle')
    expect(told).toEqual([41.2])
    expect(readMeasured(r.storeDir, MODEL).tokPerSec).toBe(41.2)
  })
})

/**
 * F285: a launch with guess-ahead has a draft beside the model on the card and writes at another speed, so what it
 * measured is kept under the file and its spec type, as the checkpoint fit is (F283), and never read for a launch
 * without one. The Qwen4 sitting of 2026-12-05 ran both launches of one file on one home.
 */
describe('a launch with guess-ahead keeps its own measurements (F285)', () => {
  it('reads and writes under `<file> spec=<type>`; the plain launch\'s entry is neither read nor changed', async () => {
    const r = rig({ usual: 36.5, records: [{ totalMib: 31000, onCardMib: 30200 }], readings: [FITS], specType: 'draft-mtp' })
    expect(r.pm.measuredOnCardMib()).toBeUndefined() // the plain launch's card record is not this launch's
    await r.pm.observeServerLine(task(695, 120))
    expect(r.said).toEqual([]) // 120 tok/s is not slow against the plain launch's 36.5: that is not its usual
    expect(readMeasured(r.storeDir, `${MODEL} spec=draft-mtp`).card?.[CTX]).toEqual([HEALTHY])
    expect(readMeasured(r.storeDir, MODEL).card?.[CTX]).toEqual([{ totalMib: 31000, onCardMib: 30200 }])
    expect(readMeasured(r.storeDir, MODEL).tokPerSec).toBe(36.5)
  })

  it('a launch without one reads the plain entry, as before', () => {
    const r = rig({ usual: 36.5, records: [HEALTHY], readings: [FITS] })
    expect(r.pm.measuredOnCardMib()).toBe(HEALTHY.onCardMib)
  })
})

describe('wiring, read from the source as the spawn-order tests of processManager.test.ts are', () => {
  const src = readFileSync(join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', 'llama', 'processManager.ts'), 'utf-8')
  it('every chunk llama-server writes goes through observeServerChunk, which reads it line by line through observeServerLine', () => {
    const handler = src.slice(src.indexOf("this.child.stderr?.on('data'"), src.indexOf("this.child.on('exit'"))
    expect(handler).toContain('this.observeServerChunk(line)')
    const chunk = src.slice(src.indexOf('observeServerChunk(chunk: string)'), src.indexOf('observeServerLine(line: string)'))
    expect(chunk).toContain('this.observeServerLine(line)')
  })
  it('a spawned server is a new server to the speed watch and the card measurement', () => {
    const start = src.slice(src.indexOf('private async startProcess()'), src.indexOf("this.child.stderr?.on('data'"))
    expect(start).toContain('this.noteServerStarted()')
  })
  it('the pre-load check is handed the measured on-card amount, and a tight card is one line in the log', () => {
    // `s` is the serving the requirement is for: the model being served at every start, or one a switch would start (F292).
    expect(src).toMatch(/spawnRequirementFor\(\{[^}]*onCardMib: this\.measuredOnCardMib\(s\)[^}]*\}\)/)
    expect(src).toMatch(/private async preSpawnCheck\(\)[^]*?const req = this\.requirementOf\(this\.serving\)/)
    const start = src.slice(src.indexOf('private async startProcess()'), src.indexOf('const args = buildServerArgs('))
    expect(start).toMatch(/if \(check\.tight\) console\.log\(`\[llama-cpp\] \$\{check\.tight\}/)
  })
})
