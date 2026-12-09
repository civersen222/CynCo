// The workspace snapshot does not hold the event loop while git runs (F225).
//
// Its first `git add -A` held the engine's one loop for about five seconds at every engine start (the
// dashboard, the phone and a Stop are answered from that loop), and every tool batch after that paid for an
// `add -A` and a `write-tree` the same way. With a git that takes a second per call, a timer on the loop must
// tick during every one of those calls, and the answers must be the ones a fast git gives. (Before the change
// the timer did not tick once inside any call: the loop stood still for 2.2 s through one `track`.)
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { WorkspaceSnapshot } from '../../snapshot/snapshot.js'
import { slowGit, type LoopSeen, type SlowGit } from '../helpers/slowGit.js'

const SLOW_S = 1

describe('WorkspaceSnapshot with a git that takes a second per call', () => {
  let root: string
  let work: string
  let git: SlowGit
  let restorePath: () => void = () => {}

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'snapshot-slow-'))
    work = join(root, 'work')
    mkdirSync(work)
    writeFileSync(join(work, 'a.txt'), 'one\n')
    git = slowGit(join(root, 'slow-bin'), SLOW_S)
  })
  afterEach(() => {
    restorePath()
    restorePath = () => {}
    rmSync(root, { recursive: true, force: true })
  })

  /** Run `op` under the slow git with the loop watched: its answer, how long it took, what the loop saw of each call. */
  async function watched<T>(op: () => T | Promise<T>): Promise<{ answer: T; ms: number; seen: LoopSeen }> {
    restorePath = git.use()
    const loop = git.watch()
    const t0 = performance.now()
    try {
      const answer = await op()
      return { answer, ms: performance.now() - t0, seen: loop.stop() }
    } finally {
      restorePath()
      restorePath = () => {}
    }
  }

  it('init and the first track (the five seconds of every engine start): the loop ticks while git runs', async () => {
    const snap = new WorkspaceSnapshot(work)
    const init = await watched(() => snap.init())
    expect(existsSync(join(work, '.cynco-snapshots', 'HEAD'))).toBe(true)
    expect(init.seen.calls.some(c => c.args.startsWith('init --bare'))).toBe(true)
    expect(init.ms).toBeGreaterThanOrEqual(SLOW_S * 1000 - 100)
    expect(init.seen.held).toEqual([])

    const track = await watched(() => snap.track())
    expect(track.answer).toMatch(/^[0-9a-f]{40}$/)
    expect(track.seen.calls.map(c => c.args)).toEqual(['add -A', 'write-tree'])
    expect(track.ms).toBeGreaterThanOrEqual(2 * SLOW_S * 1000 - 200)
    expect(track.seen.held).toEqual([])
  }, 60_000)

  it('the diff after a tool batch and the restore of an undo: the loop ticks while git runs, and the answers are right', async () => {
    const snap = new WorkspaceSnapshot(work)
    await snap.init()
    const before = await snap.track()
    writeFileSync(join(work, 'a.txt'), 'one\ntwo\n')
    writeFileSync(join(work, 'b.txt'), 'new\n')
    const after = await snap.track()

    const diff = await watched(() => snap.diff(before, after))
    expect(diff.answer).toEqual({
      files: [
        { path: 'a.txt', status: 'modified', additions: 1, deletions: 0 },
        { path: 'b.txt', status: 'added', additions: 1, deletions: 0 },
      ],
      totalAdditions: 2, totalDeletions: 0, hasChanges: true,
    })
    expect(diff.seen.calls).toHaveLength(2)   // diff-tree --numstat, diff-tree --name-status
    expect(diff.seen.held).toEqual([])

    const restore = await watched(() => snap.restore(before))
    expect(readFileSync(join(work, 'a.txt'), 'utf-8')).toBe('one\n')
    expect(existsSync(join(work, 'b.txt'))).toBe(false)
    expect(restore.seen.calls).toHaveLength(3)   // read-tree, checkout-index, ls-files
    expect(restore.seen.held).toEqual([])
  }, 90_000)
})

// Synchronous calls could not overlap. Asynchronous ones can: an /undo that arrives while a batch is being
// tracked would start a second git on the same index, and git refuses the second (`index.lock`).
describe('WorkspaceSnapshot: operations asked for together', () => {
  let work: string
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), 'snapshot-serial-'))
    writeFileSync(join(work, 'a.txt'), 'one\n')
  })
  afterEach(() => { rmSync(work, { recursive: true, force: true }) })

  it('run one after another on the one index, in the order they were asked for', async () => {
    const snap = new WorkspaceSnapshot(work)
    await snap.init()
    const first = await snap.track()
    writeFileSync(join(work, 'a.txt'), 'changed\n')
    const [t1, t2, , t3] = await Promise.all([snap.track(), snap.track(), snap.restore(first), snap.track()])
    expect(t1).toMatch(/^[0-9a-f]{40}$/)
    expect(t2).toBe(t1)
    expect(t1).not.toBe(first)
    // The restore ran after both tracks and before the last one: the work tree is the first snapshot again.
    expect(t3).toBe(first)
    expect(readFileSync(join(work, 'a.txt'), 'utf-8')).toBe('one\n')
  }, 60_000)

  it('a failure in one does not stop the next', async () => {
    const snap = new WorkspaceSnapshot(work)
    await snap.init()
    const first = await snap.track()
    const [bad, good] = await Promise.allSettled([snap.restore('not-a-tree' as typeof first), snap.track()])
    expect(bad.status).toBe('rejected')
    expect(good).toEqual({ status: 'fulfilled', value: first })
  }, 60_000)
})

// What the snapshot answers when git is not there: what it answered before.
describe('WorkspaceSnapshot with no git on PATH', () => {
  let work: string
  let before: string | undefined
  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), 'snapshot-nogit-'))
    before = process.env.PATH
  })
  afterEach(() => {
    process.env.PATH = before
    rmSync(work, { recursive: true, force: true })
  })

  it('init and track fail (the loop then runs without a snapshot), and a diff is empty', async () => {
    const snap = new WorkspaceSnapshot(work)
    await snap.init()
    const a = await snap.track()
    writeFileSync(join(work, 'a.txt'), 'x\n')
    const b = await snap.track()
    // A PATH that holds the system folder alone: the shell still starts, and finds no git.
    process.env.PATH = process.platform === 'win32' ? `${process.env.SystemRoot}\\System32` : join(work, 'empty-bin')
    await expect(new WorkspaceSnapshot(join(work, 'another-folder')).init()).rejects.toThrow()
    await expect(snap.track()).rejects.toThrow()
    expect(await snap.diff(a, b)).toEqual({ files: [], totalAdditions: 0, totalDeletions: 0, hasChanges: false })
    await expect(snap.restore(a)).rejects.toThrow()
  }, 60_000)
})
