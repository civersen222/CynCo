/**
 * Slice M3 of the model-choice design (docs/decisions/2026-12-03-model-choice-design.md, section 5): the process
 * manager restarts on another model. The states and each refusal are shown against a stand-in server process, with no
 * graphics card: `spawn` hands back a child object of the test's own (nothing is started), and one HTTP server on port
 * 0 answers /health for whichever child is alive, /props and the slot actions.
 *
 * What is pinned: a warm switch saves the old model's slot, stops its server and starts the other model with its own
 * arguments, cost model and slot folder; a cold switch starts nothing and changes what loads next; a launch that can
 * never fit is refused with nothing stopped; a start that fails brings the model it had back, and says which is up;
 * a model switched back to gets the slot saved when it was left (F292).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const seam = vi.hoisted(() => ({ children: [] as any[] }))

vi.mock('child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('child_process')>()
  // A child of the test's own: never a process. A model whose path holds "broken" dies in its load, as a server
  // that cannot read its weights does; `kill()` marks any other one exited, as the real one reports a stop.
  const spawn = ((binary: string, args: string[]) => {
    const child: any = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.pid = undefined
    child.exitCode = null
    child.signalCode = null
    child.binary = binary
    child.args = args
    child.kill = () => { if (child.exitCode === null) { child.exitCode = 0; setImmediate(() => child.emit('exit', 0)) } return true }
    child.broken = args[args.indexOf('--model') + 1].includes('broken')
    if (child.broken) {
      setImmediate(() => { child.stderr.emit('data', Buffer.from('0.00.100.000 E llama_model_load: error loading model: bad magic')); child.exitCode = 1; child.emit('exit', 1) })
    }
    seam.children.push(child)
    return child
  }) as unknown as typeof real.spawn
  return { ...real, spawn }
})

import { ProcessManager, SLOT_SNAPSHOT_FILE, type ProcessManagerConfig } from '../../llama/processManager.js'
import { writeMeasured } from '../../llama/measuredStore.js'

let server: Server
let port: number
let dir: string
/** Each slot action the stand-in server was asked for, with the folder of the server that was up: `save a`, `restore b`. */
const slotCalls: string[] = []

/** The server that answers: a child that is up and loaded its model (a broken one never answers /health). */
const alive = (): any | null => seam.children.find(c => c.exitCode === null && !c.broken) ?? null
const slotDirOf = (child: any): string => child.args[child.args.indexOf('--slot-save-path') + 1]
const modelOf = (child: any): string => child.args[child.args.indexOf('--model') + 1]

beforeEach(async () => {
  seam.children.length = 0
  slotCalls.length = 0
  dir = mkdtempSync(join(tmpdir(), 'cynco-model-switch-'))
  for (const n of ['a', 'b', 'broken']) mkdirSync(join(dir, 'slots', n), { recursive: true })
  server = createServer((req, res) => {
    const url = req.url ?? ''
    const up = alive()
    if (!up) { res.writeHead(503); res.end('{"status":"no server"}'); return }
    if (url === '/health') { res.writeHead(200); res.end('{"status":"ok"}'); return }
    if (url === '/props') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ chat_template: '{% if tools %}tool{% endif %}' })); return }
    if (url.startsWith('/slots/0?action=')) {
      const action = url.slice('/slots/0?action='.length)
      const folder = slotDirOf(up)
      slotCalls.push(`${action} ${folder.split(/[\\/]/).pop()}`)
      if (action === 'save') writeFileSync(join(folder, SLOT_SNAPSHOT_FILE), 'kv')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(action === 'save' ? { n_saved: 1200 } : { n_restored: 1200 }))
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
  await new Promise<void>(resolve => server.close(() => resolve()))
  rmSync(dir, { recursive: true, force: true })
})

/** One model's launch: its own binary folder, weights, slot folder and checkpoint cost. */
function launchOf(name: string, over: Partial<ProcessManagerConfig> = {}): ProcessManagerConfig {
  return {
    binaryPath: join(dir, `bin-${name}`, 'llama-server.exe'), modelPath: join(dir, `${name}.gguf`), port,
    ctxSize: name === 'b' ? 262144 : 131072,
    slotSavePath: join(dir, 'slots', name), storeDir: join(dir, 'store'),
    checkpointCost: { baseMib: name === 'b' ? 63 : 150, kibPerToken: name === 'b' ? 0 : 4, source: 'calibrated', detail: `test ${name}` },
    preSpawnCheck: async () => ({ ok: true }),
    ...over,
  }
}

const start = (pm: ProcessManager): Promise<void> => (pm as any).startProcess()

describe('ProcessManager.switchModel: a warm server (F292)', () => {
  it('saves the old model\'s slot, stops its server and starts the other model with its own launch', async () => {
    const pm = new ProcessManager(launchOf('a'))
    await start(pm)
    const first = seam.children[0]
    const result = await pm.switchModel(launchOf('b'))
    expect(result).toEqual({ kind: 'switched' })
    expect(slotCalls).toEqual(['save a']) // the conversation's state, into the old model's own folder
    expect(first.exitCode).not.toBeNull() // the old server was stopped
    expect(seam.children).toHaveLength(2)
    const second = seam.children[1]
    expect(second.binary).toBe(join(dir, 'bin-b', 'llama-server.exe'))
    expect(modelOf(second)).toBe(join(dir, 'b.gguf'))
    expect(slotDirOf(second)).toBe(join(dir, 'slots', 'b'))
    expect(second.args[second.args.indexOf('--ctx-size') + 1]).toBe('262144')
    expect(pm.isRunning()).toBe(true)
    expect(pm.launch().binary).toBe(join(dir, 'bin-b', 'llama-server.exe'))
    expect(pm.checkpointCost.detail).toBe('test b') // its own cost model, so its own --cache-ram
    await pm.stop()
  })

  it('what was measured of a model is read under the new model\'s name after the switch', async () => {
    const store = join(dir, 'store')
    writeMeasured(store, 'b.gguf', { card: { ctx: 262144, records: [{ totalMib: 31000, onCardMib: 29881 }] } })
    const pm = new ProcessManager(launchOf('a'))
    await start(pm)
    expect(pm.measuredOnCardMib()).toBeUndefined()
    await pm.switchModel(launchOf('b'))
    expect(pm.measuredOnCardMib()).toBe(29881)
    await pm.stop()
  })

  it('a line the old server wrote, read after the switch, is not counted as the new model\'s', async () => {
    const pm = new ProcessManager(launchOf('a'))
    const speeds: number[] = []
    pm.onEvalTokPerSec = tps => speeds.push(tps)
    await start(pm)
    const old = seam.children[0]
    await pm.switchModel(launchOf('b'))
    // The old server's last timing line, still in its pipe when it was stopped.
    old.stderr.emit('data', Buffer.from('|   eval time = 2000.00 ms / 100 tokens ( 20.00 ms per token, 50.00 tokens per second)'))
    expect(speeds).toEqual([])
    // The new server's own line is read as ever.
    seam.children[1].stderr.emit('data', Buffer.from('|   eval time = 1000.00 ms / 250 tokens ( 4.00 ms per token, 250.00 tokens per second)'))
    expect(speeds).toEqual([250])
    await pm.stop()
  })

  it('a first switch to a model restores nothing, though an old snapshot lies in its folder', async () => {
    writeFileSync(join(dir, 'slots', 'b', SLOT_SNAPSHOT_FILE), 'kv of another day')
    const pm = new ProcessManager(launchOf('a'))
    await start(pm)
    await pm.switchModel(launchOf('b'))
    expect(slotCalls).toEqual(['save a'])
    await pm.stop()
  })

  it('switched back, the model gets the slot it was left with', async () => {
    const pm = new ProcessManager(launchOf('a'))
    await start(pm)
    await pm.switchModel(launchOf('b'))
    const back = await pm.switchModel(launchOf('a'))
    expect(back).toEqual({ kind: 'switched' })
    expect(slotCalls).toEqual(['save a', 'save b', 'restore a'])
    await pm.stop()
  })

  it('a launch that can never fit on the card is refused, and nothing is stopped or saved', async () => {
    const pm = new ProcessManager(launchOf('a'))
    await start(pm)
    const never = 'this launch can never fit on this card: 40000 MiB expected of 32607 MiB in all'
    const result = await pm.switchModel(launchOf('b', { preSpawnCheck: async () => ({ ok: false, neverFits: true, reason: never }) }))
    expect(result).toEqual({ kind: 'refused', reason: never })
    expect(seam.children).toHaveLength(1)
    expect(seam.children[0].exitCode).toBeNull()
    expect(slotCalls).toEqual([])
    expect(modelOf(alive())).toBe(join(dir, 'a.gguf'))
    expect(pm.launch().binary).toBe(join(dir, 'bin-a', 'llama-server.exe'))
    await pm.stop()
  })

  it('a second switch asked while one is running is refused by name', async () => {
    const pm = new ProcessManager(launchOf('a'))
    await start(pm)
    const one = pm.switchModel(launchOf('b'))
    const two = await pm.switchModel(launchOf('a'))
    expect(two.kind).toBe('refused')
    expect((two as { reason: string }).reason).toMatch(/another model switch is still running/)
    expect(await one).toEqual({ kind: 'switched' })
    await pm.stop()
  })
})

describe('ProcessManager.switchModel: a start that fails leaves the model it had (F292)', () => {
  it('the other model dies in its load: the model it had is started again and gets its slot back', async () => {
    const pm = new ProcessManager(launchOf('a'))
    await start(pm)
    const result = await pm.switchModel(launchOf('broken'))
    expect(result.kind).toBe('failed')
    const failed = result as { kind: 'failed'; reason: string; serving: string }
    expect(failed.serving).toBe('previous')
    expect(failed.reason).toMatch(/exited with code 1 before it answered \/health/)
    expect(failed.reason).toMatch(/error loading model: bad magic/)
    expect(pm.isRunning()).toBe(true)
    expect(modelOf(alive())).toBe(join(dir, 'a.gguf'))
    expect(pm.launch().binary).toBe(join(dir, 'bin-a', 'llama-server.exe'))
    expect(pm.checkpointCost.detail).toBe('test a')
    expect(slotCalls).toEqual(['save a', 'restore a'])
    await pm.stop()
  })

  it('the other model is refused at its spawn (the card is held): the same, and the refusal is the reason', async () => {
    const pm = new ProcessManager(launchOf('a'))
    await start(pm)
    const held = 'VRAM held by other processes: 900 MiB free of 32607'
    const result = await pm.switchModel(launchOf('b', { preSpawnCheck: async () => ({ ok: false, reason: held }) }))
    expect(result.kind).toBe('failed')
    expect((result as { reason: string }).reason).toContain(held)
    expect((result as { serving: string }).serving).toBe('previous')
    expect(modelOf(alive())).toBe(join(dir, 'a.gguf'))
    await pm.stop()
  })

  it('when the model it had does not come back either, it says that nothing is serving', async () => {
    let allowA = true
    const pm = new ProcessManager(launchOf('a', { preSpawnCheck: async () => allowA ? { ok: true } : { ok: false, reason: 'host commit charge exhausted' } }))
    await start(pm)
    allowA = false
    const result = await pm.switchModel(launchOf('broken'))
    expect(result.kind).toBe('failed')
    const failed = result as { kind: 'failed'; reason: string; serving: string; restoreError?: string }
    expect(failed.serving).toBe('none')
    expect(failed.restoreError).toMatch(/host commit charge exhausted/)
    expect(pm.isRunning()).toBe(false)
    // The manager is back on the model it had: the next start is that model's.
    expect(pm.launch().binary).toBe(join(dir, 'bin-a', 'llama-server.exe'))
  })
})

describe('ProcessManager.switchModel: no server running (the lazy engine, unloaded)', () => {
  const lazyDeps = { readBusy: () => null, isPortOccupied: async () => false, maxWaitMs: 10_000 }

  it('starts nothing and changes what loads next', async () => {
    const pm = new ProcessManager(launchOf('a'))
    const result = await pm.switchModel(launchOf('b'))
    expect(result).toEqual({ kind: 'next-load' })
    expect(seam.children).toHaveLength(0)
    await pm.ensureRunningLazy(lazyDeps)
    expect(seam.children).toHaveLength(1)
    expect(modelOf(seam.children[0])).toBe(join(dir, 'b.gguf'))
    expect(slotCalls).toEqual([])
    await pm.stop()
  })

  it('a slot saved by the idle unload is not restored under the other model, and is there for the way back', async () => {
    const pm = new ProcessManager(launchOf('a'))
    await start(pm)
    await pm.unloadKeepingSlot() // 'save a', and the next start of a owes its restore
    expect(await pm.switchModel(launchOf('b'))).toEqual({ kind: 'next-load' })
    await pm.ensureRunningLazy(lazyDeps)
    expect(slotCalls).toEqual(['save a'])
    expect(await pm.switchModel(launchOf('a'))).toEqual({ kind: 'switched' })
    expect(slotCalls).toEqual(['save a', 'save b', 'restore a'])
    await pm.stop()
  })

  it('an eager engine whose server is down is started on the other model (load: always)', async () => {
    const pm = new ProcessManager(launchOf('a'))
    const result = await pm.switchModel(launchOf('b'), { load: 'always' })
    expect(result).toEqual({ kind: 'switched' })
    expect(modelOf(alive())).toBe(join(dir, 'b.gguf'))
    await pm.stop()
  })
})

describe('a request that meets a switch waits for it', () => {
  const lazyDeps = { readBusy: () => null, isPortOccupied: async () => false, maxWaitMs: 10_000 }

  it('the lazy path does not start a server of its own while the switch is between two', async () => {
    const pm = new ProcessManager(launchOf('a'))
    await start(pm)
    const switching = pm.switchModel(launchOf('b'))
    const request = pm.ensureRunningLazy(lazyDeps)
    await Promise.all([switching, request])
    expect(seam.children).toHaveLength(2) // the old server and the new one, no third
    expect(modelOf(alive())).toBe(join(dir, 'b.gguf'))
    await pm.stop()
  })

  it('settled() resolves at once with no switch running, and only after one that is', async () => {
    const pm = new ProcessManager(launchOf('a'))
    await pm.settled()
    await start(pm)
    let done = false
    const switching = pm.switchModel(launchOf('b')).then(r => { done = true; return r })
    await pm.settled()
    expect(done).toBe(true)
    await switching
    await pm.stop()
  })

  it('while it switches, the model state reads loading', async () => {
    const pm = new ProcessManager(launchOf('a'))
    await start(pm)
    const switching = pm.switchModel(launchOf('b'))
    expect(pm.modelState()).toBe('loading')
    await switching
    expect(pm.modelState()).toBe('warm')
    await pm.stop()
  })
})
