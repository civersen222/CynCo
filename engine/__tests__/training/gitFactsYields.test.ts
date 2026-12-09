// The git facts do not hold the event loop while git runs (F225).
//
// The engine answers the dashboard, the phone and a Stop from one loop. Every reader in
// `engine/training/gitFacts.ts` ran git with `execSync`, on that loop: about 55 ms at each task start, 200 to
// 270 ms at each task end, twice around every Bash call, and as long as git took on a day git was slow. With
// a git that takes a second per call, a timer on the loop must tick during every one of those calls, and the
// answers must be the ones a fast git gives. (Before the change the timer did not tick once inside any call:
// the loop stood still for 1.2 s through the dirty-path read and 7.9 s through `collectGitFacts`.)
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execSync } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  collectDirtyPaths, collectGitFacts, collectPathSignatures, collectUntrackedPaths, commitsSince, repoToplevel,
} from '../../training/gitFacts.js'
import { slowGit, type LoopSeen, type SlowGit } from '../helpers/slowGit.js'

const SLOW_S = 1

describe('gitFacts with a git that takes a second per call', () => {
  let root: string
  let repo: string
  let baseSha: string
  let git: SlowGit
  let restorePath: () => void

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'gitfacts-slow-'))
    repo = join(root, 'repo')
    mkdirSync(join(repo, 'tests'), { recursive: true })
    const run = (c: string) => execSync(c, { cwd: repo, stdio: 'pipe' })
    run('git init -q')
    run('git config user.email t@t.t')
    run('git config user.name t')
    writeFileSync(join(repo, 'app.ts'), 'export const a = 1\n')
    writeFileSync(join(repo, 'tests', 'app.test.ts'), 'it("a", () => { expect(1).toBe(1) })\n')
    run('git add -A')
    run('git commit -q -m base')
    baseSha = execSync('git rev-parse HEAD', { cwd: repo }).toString().trim()
    git = slowGit(join(root, 'slow-bin'), SLOW_S)
    restorePath = git.use()
  })
  afterEach(() => {
    restorePath()
    rmSync(root, { recursive: true, force: true })
  })

  /** Run `read` with the loop watched: its answer, how long it took, and what the loop saw of each git call. */
  async function watched<T>(read: () => T | Promise<T>): Promise<{ answer: T; ms: number; seen: LoopSeen }> {
    const loop = git.watch()
    const t0 = performance.now()
    const answer = await read()
    const ms = performance.now() - t0
    return { answer, ms, seen: loop.stop() }
  }

  it('the dirty-path read at task start: the loop ticks while git runs, and the answer is the real one', async () => {
    writeFileSync(join(repo, 'scratch.txt'), 'junk\n')
    const r = await watched(() => collectDirtyPaths(repo))
    expect(r.answer).toEqual(['scratch.txt'])
    expect(r.seen.calls.map(c => c.args)).toEqual(['status --porcelain'])
    expect(r.ms).toBeGreaterThanOrEqual(SLOW_S * 1000 - 100)   // it did wait for the slow git
    expect(r.seen.held).toEqual([])
  }, 30_000)

  it('the path signatures taken around a Bash call, the untracked read after a commit and the toplevel', async () => {
    writeFileSync(join(repo, 'app.ts'), 'export const a = 1\nexport const b = 2\n')
    writeFileSync(join(repo, 'new.txt'), 'new\n')
    const sig = await watched(() => collectPathSignatures(repo))
    expect(sig.answer).toEqual(new Map([['app.ts', ' M:1,0'], ['new.txt', '??:']]))
    expect(sig.seen.calls).toHaveLength(2)   // diff --numstat HEAD, status --porcelain
    expect(sig.seen.held).toEqual([])

    const untracked = await watched(() => collectUntrackedPaths(repo))
    expect(untracked.answer).toEqual(['new.txt'])
    expect(untracked.seen.calls).toHaveLength(1)
    expect(untracked.seen.held).toEqual([])

    const top = await watched(() => repoToplevel(repo))
    expect(top.answer?.toLowerCase().endsWith('/repo')).toBe(true)
    expect(top.seen.calls).toHaveLength(1)
    expect(top.seen.held).toEqual([])
  }, 60_000)

  it('the whole end-of-task measurement, with a changed test file (two more git calls)', async () => {
    writeFileSync(join(repo, 'app.ts'), 'export const a = 1\nexport const b = 2\n')
    writeFileSync(join(repo, 'tests', 'app.test.ts'), 'it("a", () => { expect(1).toBe(1) })\nit("b", () => { expect(2).toBe(2) })\n')
    const r = await watched(() => collectGitFacts(repo, baseSha))
    expect(r.answer).toEqual({
      changed: [
        { path: 'app.ts', added: 1, deleted: 0 },
        { path: 'tests/app.test.ts', added: 1, deleted: 0, assertions: 1, skips: 0, casesLost: 0, casesAdded: 1 },
      ],
      removed: [],
      dirty: ['app.ts', 'tests/app.test.ts'],
    })
    // rev-parse, cat-file, diff --numstat, diff -U0 and show for the test file, diff --name-only, status.
    expect(r.seen.calls).toHaveLength(7)
    expect(r.ms).toBeGreaterThanOrEqual(7 * SLOW_S * 1000 - 500)
    expect(r.seen.held).toEqual([])
  }, 90_000)

  it('the commits of the task, read before a compaction', async () => {
    writeFileSync(join(repo, 'b.ts'), 'b\n')
    restorePath()   // the test's own two commits need no slow git
    execSync('git add -A', { cwd: repo, stdio: 'pipe' })
    execSync('git commit -q -m "add the second file"', { cwd: repo, stdio: 'pipe' })
    restorePath = git.use()
    const r = await watched(() => commitsSince(repo, baseSha))
    expect(r.answer).toMatch(/^[0-9a-f]+ add the second file\nb\.ts$/)
    expect(r.seen.calls).toHaveLength(1)
    expect(r.seen.held).toEqual([])
  }, 30_000)
})

// What git answers when it cannot: the same "not measured" as before, never a guess, and never a throw.
describe('gitFacts when git refuses, or is not there', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'gitfacts-none-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('a folder that is not a repository is not measured', async () => {
    expect(await collectDirtyPaths(dir)).toBeNull()
    expect(await collectUntrackedPaths(dir)).toBeNull()
    expect(await collectPathSignatures(dir)).toBeNull()
    expect(await repoToplevel(dir)).toBeNull()
    expect(await collectGitFacts(dir, 'deadbeef')).toBeNull()
    expect(await commitsSince(dir, 'deadbeef')).toBeNull()
    expect(await commitsSince(dir, null)).toBeNull()
  }, 30_000)

  it('no git on PATH at all is not measured either', async () => {
    const before = process.env.PATH
    execSync('git init -q', { cwd: dir, stdio: 'pipe' })
    // A PATH that holds the system folder alone: the shell still starts, and finds no git.
    process.env.PATH = process.platform === 'win32' ? `${process.env.SystemRoot}\\System32` : join(dir, 'empty-bin')
    try {
      expect(await collectDirtyPaths(dir)).toBeNull()
      expect(await collectGitFacts(dir, 'deadbeef')).toBeNull()
      expect(await repoToplevel(dir)).toBeNull()
    } finally {
      process.env.PATH = before
    }
  }, 30_000)
})
