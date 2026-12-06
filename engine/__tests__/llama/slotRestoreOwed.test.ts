/**
 * F278: which start of llama-server gets the last slot snapshot back. The wakefulness design promised that the idle
 * unload saves the slot "so the next load restores context"; the start restored only when `restartTimes` was not empty,
 * so a lazy reload restored nothing, until any crash restart had happened, after which every start restored, since
 * nothing empties `restartTimes`. The process manager now keeps an explicit snapshot owed: set when a crash restart is
 * scheduled and when the idle unload's save succeeded, cleared once the next start has tried the restore.
 *
 * The real `startProcess` runs: `spawn` is replaced by a child object of the test's own (nothing is started, and its
 * kill only marks it), and a stand-in server on port 0 answers /health, /props and the slot actions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const seam = vi.hoisted(() => ({ children: [] as any[] }))

vi.mock('child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('child_process')>()
  // A child of the test's own: never a process. `kill()` marks it exited, as the real one reports a stop.
  const spawn = (() => {
    const child: any = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.pid = undefined
    child.exitCode = null
    child.signalCode = null
    child.kill = () => { child.exitCode = 0; setImmediate(() => child.emit('exit', 0)); return true }
    child.crash = (code: number) => { child.exitCode = code; child.emit('exit', code) }
    seam.children.push(child)
    return child
  }) as unknown as typeof real.spawn
  return { ...real, spawn }
})

import { ProcessManager, SLOT_SNAPSHOT_FILE } from '../../llama/processManager.js'

let server: Server
let port: number
let dir: string
let saveAnswers: 'ok' | 'fail'
const slotCalls: string[] = []
/** Set: the next save is answered only when the test calls it (a save of a long conversation takes seconds). */
let heldSave: (() => void) | null
let holdSave: boolean

beforeEach(async () => {
  seam.children.length = 0
  slotCalls.length = 0
  saveAnswers = 'ok'
  heldSave = null
  holdSave = false
  dir = mkdtempSync(join(tmpdir(), 'cynco-slot-owed-'))
  server = createServer((req, res) => {
    const url = req.url ?? ''
    if (url === '/health') { res.writeHead(200); res.end('{"status":"ok"}'); return }
    if (url === '/props') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ chat_template: '{% if tools %}tool{% endif %}' })); return }
    if (url.startsWith('/slots/0?action=')) {
      const action = url.slice('/slots/0?action='.length)
      slotCalls.push(action)
      if (action === 'save' && saveAnswers === 'fail') { res.writeHead(500); res.end('{"error":"disk full"}'); return }
      if (action === 'save') writeFileSync(join(dir, SLOT_SNAPSHOT_FILE), 'kv')
      const answer = () => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(action === 'save' ? { n_saved: 1200 } : { n_restored: 1200 }))
      }
      if (action === 'save' && holdSave) { holdSave = false; heldSave = () => { heldSave = null; answer() }; return }
      answer()
      return
    }
    res.writeHead(404); res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  port = (server.address() as AddressInfo).port
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  heldSave?.() // a test that failed with a save held would otherwise keep the stand-in server open
  await new Promise<void>(resolve => server.close(() => resolve()))
  rmSync(dir, { recursive: true, force: true })
})

function manager(): ProcessManager {
  return new ProcessManager({
    binaryPath: join(dir, 'llama-server.exe'), modelPath: join(dir, 'm.gguf'), port,
    slotSavePath: dir, storeDir: join(dir, 'store'), preSpawnCheck: async () => ({ ok: true }),
  })
}

const start = (pm: ProcessManager): Promise<void> => (pm as any).startProcess()
const restores = (): number => slotCalls.filter(a => a === 'restore').length

/**
 * The server dies on its own: the exit handler schedules a restart, whose timer is run at once, and the restart's
 * start is awaited to its end (the instance's startProcess is wrapped for that one call, then the class's is back).
 */
async function crashAndRestart(pm: ProcessManager): Promise<void> {
  const real = (pm as any).startProcess.bind(pm)
  const restarted: Promise<void>[] = []
  ;(pm as any).startProcess = () => { const p = real(); restarted.push(p); return p }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  seam.children.at(-1).crash(1)
  vi.advanceTimersByTime(5_000) // restartDelayMs(0)
  vi.useRealTimers()
  expect(restarted).toHaveLength(1)
  await restarted[0]
  delete (pm as any).startProcess
  expect(pm.isRunning()).toBe(true)
}

describe('the start that owes a slot restore (F278)', () => {
  it('the first start of an engine owes nothing', async () => {
    writeFileSync(join(dir, SLOT_SNAPSHOT_FILE), 'kv') // a snapshot of an earlier engine
    const pm = manager()
    await start(pm)
    expect(restores()).toBe(0)
    await pm.stop()
  })

  it('a crash restart restores', async () => {
    const pm = manager()
    await start(pm)
    await pm.saveSlot() // the periodic save after a turn
    await crashAndRestart(pm)
    expect(restores()).toBe(1)
    await pm.stop()
  })

  it('a reload after an idle unload whose save succeeded restores', async () => {
    const pm = manager()
    await start(pm)
    await pm.unloadKeepingSlot()
    expect(slotCalls).toEqual(['save'])
    expect(pm.isRunning()).toBe(false)
    await start(pm) // the lazy path's next load
    expect(slotCalls).toEqual(['save', 'restore'])
    await pm.stop()
  })

  it('a reload after an unload whose save failed does not restore', async () => {
    writeFileSync(join(dir, SLOT_SNAPSHOT_FILE), 'kv') // an older snapshot is on disk
    const pm = manager()
    await start(pm)
    saveAnswers = 'fail'
    await pm.unloadKeepingSlot()
    expect(pm.isRunning()).toBe(false)
    await start(pm)
    expect(restores()).toBe(0)
    await pm.stop()
  })

  it('a crash long ago does not make a later start restore: a plain stop and start, nor a reload after a failed save', async () => {
    const pm = manager()
    await start(pm)
    await pm.saveSlot()
    await crashAndRestart(pm)
    expect(restores()).toBe(1)
    await pm.stop()
    await start(pm)
    expect(restores()).toBe(1)
    saveAnswers = 'fail'
    await pm.unloadKeepingSlot()
    await start(pm)
    expect(restores()).toBe(1)
    await pm.stop()
  })
})

/**
 * F286: the idle unload saves the slot and then stops the server, and the server is up while the save runs (seconds
 * for a long conversation). A request that came in meanwhile found it running, was sent to it, and was cut when the
 * stop followed. The lazy path now waits for an unload in progress and then loads afresh.
 */
describe('a request that meets the idle unload (F286)', () => {
  const lazyDeps = { readBusy: () => null, isPortOccupied: async () => false, maxWaitMs: 10_000 }

  it('waits while the unload saves, then starts a new server that restores the save', async () => {
    const pm = manager()
    await start(pm)
    holdSave = true
    const unloading = pm.unloadKeepingSlot()
    for (let i = 0; i < 200 && heldSave === null; i++) await new Promise(r => setTimeout(r, 5))
    const release = heldSave
    expect(release).not.toBeNull() // the save is in flight
    expect(pm.isRunning()).toBe(true) // and the server it is about to stop is still up
    let ready = false
    const load = pm.ensureRunningLazy(lazyDeps).then(() => { ready = true })
    await new Promise(r => setTimeout(r, 50))
    expect(ready).toBe(false) // not handed a server that is about to be stopped
    release!()
    await unloading
    await load
    expect(seam.children).toHaveLength(2) // a new server
    expect(seam.children[0].exitCode).not.toBeNull()
    expect(pm.isRunning()).toBe(true)
    expect(slotCalls).toEqual(['save', 'restore'])
    await pm.stop()
  })

  it('a Stop ends that wait at once with the request\'s abort error, and loads nothing (F204)', async () => {
    const pm = manager()
    await start(pm)
    holdSave = true
    const unloading = pm.unloadKeepingSlot()
    for (let i = 0; i < 200 && heldSave === null; i++) await new Promise(r => setTimeout(r, 5))
    const release = heldSave
    expect(release).not.toBeNull()
    const stop = new AbortController()
    const load = pm.ensureRunningLazy({ ...lazyDeps, signal: stop.signal })
    const outcome = load.then(() => 'ready', (e: unknown) => e)
    await new Promise(r => setTimeout(r, 20))
    stop.abort()
    const said = await outcome
    expect(said).toBeInstanceOf(Error)
    expect((said as Error).name).toBe('AbortError')
    expect(pm.isRunning()).toBe(true) // the unload's save is still running: the wait ended, not the unload
    release!()
    await unloading
    expect(pm.isRunning()).toBe(false)
    expect(seam.children).toHaveLength(1) // nothing was loaded for the stopped request
  })

  it('with no unload in progress, a running server is ready at once', async () => {
    const pm = manager()
    await start(pm)
    await pm.ensureRunningLazy(lazyDeps)
    expect(seam.children).toHaveLength(1)
    await pm.stop()
  })
})

describe('the idle unload is the process manager\'s (wiring, by text)', () => {
  it('bootstrapProvider\'s IdleUnloader unloads through unloadKeepingSlot, then gives the GPU back', () => {
    const src = readFileSync(join(process.cwd(), 'engine', 'bootstrapProvider.ts'), 'utf-8')
    const at = src.indexOf('new IdleUnloader({')
    expect(at).toBeGreaterThan(-1)
    expect(src.slice(at, at + 900)).toContain('unload: async () => { await processManager.unloadKeepingSlot(); await giveGpuBack(sayApps) }')
  })
})
