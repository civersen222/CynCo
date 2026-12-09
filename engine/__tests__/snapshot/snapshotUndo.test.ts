import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { resetEventBus } from '../../vsm/eventBus.js'
import { globalContract } from '../../tools/contract.js'
// Imported here, not inside a test: the first test to load the loop's module
// graph was billed for it (5.4 s under a full run against the 5 s default, F207).
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import { slowGit } from '../helpers/slowGit.js'

describe('snapshot undo stack (P1.4)', () => {
  let tempDir = ''
  const events: any[] = []

  beforeEach(async () => {
    delete process.env._ABLATION_VSM_DISABLED
    resetEventBus()
    globalContract.clear()
    globalContract.setEnforcementEnabled(false)
    events.length = 0
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-undo-'))
    fs.writeFileSync(path.join(tempDir, 'file.txt'), 'original content\n')
  })

  afterEach(async () => {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5 })
  })

  async function makeLoop(o: { baseline?: boolean } = {}) {
    // Mock provider: never called in this test — throw loudly if it is.
    const provider: any = {
      name: 'mock',
      async healthCheck() { return true },
      async listModels() { return [] },
      async probeCapabilities() {
        return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true }
      },
      async complete() { throw new Error('unexpected provider call') },
      async *stream(): AsyncGenerator<any> { throw new Error('unexpected provider call') },
    }
    const config: any = {
      baseUrl: 'http://localhost:11434', model: 'test', tier: 'auto',
      temperature: 0.7, maxOutputTokens: 8192, timeout: 120000,
      contextLength: 131072, noScouts: true, approveAll: true,
    }
    // cwd: tempDir — the constructor initSnapshot()s its cwd; without this it
    // would stage the repo root into the live .cynco-snapshots/ (P1.4 hazard fix).
    const loop = new ConversationLoop({ cwd: tempDir, config, provider, emit: (e: any) => events.push(e) })
    // The baseline every batch is compared with. The constructor only asks for it (F225); the start of a turn
    // makes it before any tool can write. Here the test stands in for the turn.
    if (o.baseline !== false) await loop['ensureSnapshot']()
    return loop
  }

  // F225. The constructor used to run the snapshot's `git init --bare`, `git add -A` and `write-tree`
  // synchronously: about five seconds of the engine's one event loop at every start in a large checkout.
  it('the constructor starts no git: the snapshot is made when a turn or a tracked batch asks, with the loop free', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-undo-slow-'))
    const git = slowGit(path.join(root, 'slow-bin'), 1)
    const restorePath = git.use()
    try {
      const loop: any = await makeLoop({ baseline: false })
      expect(git.calls()).toEqual([])   // the constructor ran no git at all
      expect(fs.existsSync(path.join(tempDir, '.cynco-snapshots'))).toBe(false)
      expect((await loop.undoLastBatch()).ok).toBe(false)   // nothing made yet is nothing to undo

      // The baseline: git init (the folder is no repository), init --bare, rev-parse, add -A, write-tree.
      // The timer ticks during every one of them (`held` names a call it could not tick in).
      const warming = git.watch()
      await loop['ensureSnapshot']()
      const warm = warming.stop()
      expect(fs.existsSync(path.join(tempDir, '.cynco-snapshots', 'HEAD'))).toBe(true)
      expect(warm.calls.map((c) => c.args)).toEqual(expect.arrayContaining(['init', 'add -A', 'write-tree']))
      expect(warm.calls.length).toBeGreaterThanOrEqual(5)
      expect(warm.held).toEqual([])

      // A tool batch that wrote a file, tracked with the same slow git: add -A, write-tree, two diff-trees.
      fs.writeFileSync(path.join(tempDir, 'file.txt'), 'modified by model\n')
      const tracking = git.watch()
      await loop['trackSnapshotAfterBatch']()
      const track = tracking.stop()
      expect(events.filter((e) => e.type === 'snapshot.taken')).toHaveLength(1)
      expect(track.calls).toHaveLength(4)
      expect(track.held).toEqual([])

      // The undo: read-tree, checkout-index, ls-files, then the re-track's add -A and write-tree.
      const undoing = git.watch()
      const result = await loop.undoLastBatch()
      const undo = undoing.stop()
      expect(result.ok).toBe(true)
      expect(fs.readFileSync(path.join(tempDir, 'file.txt'), 'utf8')).toBe('original content\n')
      expect(undo.calls).toHaveLength(5)
      expect(undo.held).toEqual([])
    } finally {
      restorePath()
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }, 120_000)

  it('a batch tracked before any turn makes the baseline first, so it has nothing to report', async () => {
    const loop: any = await makeLoop({ baseline: false })
    fs.writeFileSync(path.join(tempDir, 'file.txt'), 'written before any baseline\n')
    await loop['trackSnapshotAfterBatch']()
    expect(fs.existsSync(path.join(tempDir, '.cynco-snapshots', 'HEAD'))).toBe(true)
    expect(events.filter((e) => e.type === 'snapshot.taken')).toHaveLength(0)
    // ... and the next batch is measured against it.
    fs.writeFileSync(path.join(tempDir, 'file.txt'), 'the next batch\n')
    await loop['trackSnapshotAfterBatch']()
    expect(events.filter((e) => e.type === 'snapshot.taken')).toHaveLength(1)
  }, 60_000)

  // While the store is being made it is not usable: its `git init --bare` has put a folder in the work tree
  // that the workspace's own git does not ignore yet, and it has no baseline. A batch tracked then, and a
  // task labeled then, wait for the one making under way; an undo has nothing to act on and says so.
  it('nothing tracks, undoes or labels against a snapshot that is still being made', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-undo-making-'))
    const git = slowGit(path.join(root, 'slow-bin'), 1)
    const restorePath = git.use()
    try {
      const loop: any = await makeLoop({ baseline: false })
      const order: string[] = []
      const made = loop['ensureSnapshot']().then(() => { order.push('made') })
      expect(loop['snapshotStarting']).not.toBeNull()
      expect(loop['snapshot']).toBeUndefined()

      const undone = await loop.undoLastBatch()
      expect(undone.ok).toBe(false)
      expect(undone.message).toMatch(/[Nn]othing to undo/)
      expect(order).toEqual([])   // answered while the making was still under way, and touched nothing

      const tracked = loop['trackSnapshotAfterBatch']().then(() => { order.push('tracked') })
      const labeled = loop.finalizeOpenTask().then(() => { order.push('labeled') })
      await Promise.all([made, tracked, labeled])
      expect(order[0]).toBe('made')
      expect([...order].sort()).toEqual(['labeled', 'made', 'tracked'])

      // One git at a time on the one index, the batch's after the baseline's, and no restore at all.
      const calls = git.calls()
      expect(git.overlaps()).toBe(0)
      expect(calls.filter((c) => c === 'add -A')).toHaveLength(2)
      expect(calls.filter((c) => /^(read-tree|checkout-index)/.test(c))).toEqual([])
      expect(events.filter((e) => e.type === 'snapshot.taken')).toHaveLength(0)
      expect(loop['snapshot']).toBeDefined()
    } finally {
      restorePath()
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }, 120_000)

  it('a folder the loop has left since is not snapshotted: the request for the folder it is in stands', async () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-undo-other-'))
    try {
      fs.writeFileSync(path.join(other, 'there.txt'), 'x\n')
      const loop: any = await makeLoop({ baseline: false })
      loop.setCwd(other)
      await loop['ensureSnapshot']()
      expect(fs.existsSync(path.join(tempDir, '.cynco-snapshots'))).toBe(false)
      expect(fs.existsSync(path.join(other, '.cynco-snapshots', 'HEAD'))).toBe(true)
      // Asked for twice at once: one making, and both askers get it.
      loop.setCwd(tempDir)
      await Promise.all([loop['ensureSnapshot'](), loop['ensureSnapshot']()])
      expect(fs.existsSync(path.join(tempDir, '.cynco-snapshots', 'HEAD'))).toBe(true)
      fs.writeFileSync(path.join(tempDir, 'file.txt'), 'after the move back\n')
      await loop['trackSnapshotAfterBatch']()
      expect(events.filter((e) => e.type === 'snapshot.taken')).toHaveLength(1)
    } finally {
      fs.rmSync(other, { recursive: true, force: true, maxRetries: 5 })
    }
  }, 60_000)

  it('track-after-batch pushes an undo entry and emits snapshot.taken; undoLastBatch restores and emits snapshot.restored', async () => {
    const loop: any = await makeLoop()

    // Simulate a model write batch
    fs.writeFileSync(path.join(tempDir, 'file.txt'), 'modified by model\n')
    await loop['trackSnapshotAfterBatch']()

    const taken = events.filter((e) => e.type === 'snapshot.taken')
    expect(taken.length).toBe(1)
    expect(taken[0].filesChanged).toBe(1)
    expect(typeof taken[0].hash).toBe('string')
    expect(typeof taken[0].prevHash).toBe('string')
    expect(taken[0].hash).not.toBe(taken[0].prevHash)

    const result = (await loop.undoLastBatch())
    expect(result.ok).toBe(true)
    expect(fs.readFileSync(path.join(tempDir, 'file.txt'), 'utf8')).toBe('original content\n')
    const restored = events.filter((e) => e.type === 'snapshot.restored')
    expect(restored.length).toBe(1)
    expect(restored[0].hash).toBe(taken[0].prevHash)
  })

  it('no-change batches emit nothing and undo on empty stack refuses politely', async () => {
    const loop: any = await makeLoop()
    await loop['trackSnapshotAfterBatch']() // nothing changed
    expect(events.filter((e) => e.type === 'snapshot.taken').length).toBe(0)

    const result = (await loop.undoLastBatch())
    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/[Nn]othing to undo/)
  })

  it('undo is stackable: two batches undo in reverse order', async () => {
    const loop: any = await makeLoop()

    fs.writeFileSync(path.join(tempDir, 'file.txt'), 'v2\n')
    await loop['trackSnapshotAfterBatch']()
    fs.writeFileSync(path.join(tempDir, 'file.txt'), 'v3\n')
    await loop['trackSnapshotAfterBatch']()

    // The two snapshot.taken events must chain: batch 2's prevHash is batch 1's hash.
    const taken = events.filter((e) => e.type === 'snapshot.taken')
    expect(taken.length).toBe(2)
    expect(taken[1].prevHash).toBe(taken[0].hash)

    expect((await loop.undoLastBatch()).ok).toBe(true)
    expect(fs.readFileSync(path.join(tempDir, 'file.txt'), 'utf8')).toBe('v2\n')
    expect((await loop.undoLastBatch()).ok).toBe(true)
    expect(fs.readFileSync(path.join(tempDir, 'file.txt'), 'utf8')).toBe('original content\n')
    expect((await loop.undoLastBatch()).ok).toBe(false)
  })
})
