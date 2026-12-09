import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { execSync } from 'child_process'
import { WorkspaceSnapshot } from '../../snapshot/snapshot.js'
import type { DiffResult, SnapshotHash } from '../../snapshot/types.js'

describe('WorkspaceSnapshot', () => {
  let tempDir: string
  let snap: WorkspaceSnapshot

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'snapshot-test-'))
    snap = new WorkspaceSnapshot(tempDir)
  })

  afterEach(async () => {
    try {
      rmSync(tempDir, { recursive: true, force: true })
    } catch {
      // cleanup best-effort
    }
  })

  // 1. Type shape test
  it('DiffResult has the expected shape', async () => {
    const result: DiffResult = {
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      hasChanges: false,
    }
    expect(result).toHaveProperty('files')
    expect(result).toHaveProperty('totalAdditions')
    expect(result).toHaveProperty('totalDeletions')
    expect(result).toHaveProperty('hasChanges')
    expect(Array.isArray(result.files)).toBe(true)
  })

  // 2. init() creates the snapshot directory
  it('init() creates .cynco-snapshots directory', async () => {
    await snap.init()
    expect(existsSync(join(tempDir, '.cynco-snapshots'))).toBe(true)
  })

  // 3. track() returns a hash string
  it('track() returns a hash string', async () => {
    await snap.init()
    writeFileSync(join(tempDir, 'hello.txt'), 'hello world')
    const hash = (await snap.track())
    expect(typeof hash).toBe('string')
    expect(hash.length).toBeGreaterThan(0)
    // git tree hashes are 40 hex chars (SHA-1)
    expect(hash).toMatch(/^[0-9a-f]{40}$/)
  })

  // 4. track() returns different hashes for different content
  it('track() returns different hashes for different content', async () => {
    await snap.init()
    writeFileSync(join(tempDir, 'file.txt'), 'version 1')
    const hash1 = (await snap.track())

    writeFileSync(join(tempDir, 'file.txt'), 'version 2')
    const hash2 = (await snap.track())

    expect(hash1).not.toBe(hash2)
  })

  // 5. track() returns same hash for unchanged content
  it('track() returns same hash for unchanged content', async () => {
    await snap.init()
    writeFileSync(join(tempDir, 'file.txt'), 'stable content')
    const hash1 = (await snap.track())
    const hash2 = (await snap.track())

    expect(hash1).toBe(hash2)
  })

  // 6. diff() detects file additions
  it('diff() detects file additions', async () => {
    await snap.init()
    writeFileSync(join(tempDir, 'existing.txt'), 'already here')
    const before = (await snap.track())

    writeFileSync(join(tempDir, 'new-file.txt'), 'I am new\nLine 2\n')
    const after = (await snap.track())

    const result = (await snap.diff(before, after))
    expect(result.hasChanges).toBe(true)
    expect(result.files.length).toBeGreaterThanOrEqual(1)

    const added = result.files.find(f => f.path === 'new-file.txt')
    expect(added).toBeDefined()
    expect(added!.status).toBe('added')
    expect(added!.additions).toBeGreaterThan(0)
  })

  // 7. diff() detects file modifications
  it('diff() detects file modifications', async () => {
    await snap.init()
    writeFileSync(join(tempDir, 'readme.txt'), 'original content\n')
    const before = (await snap.track())

    writeFileSync(join(tempDir, 'readme.txt'), 'modified content\nextra line\n')
    const after = (await snap.track())

    const result = (await snap.diff(before, after))
    expect(result.hasChanges).toBe(true)

    const modified = result.files.find(f => f.path === 'readme.txt')
    expect(modified).toBeDefined()
    expect(modified!.status).toBe('modified')
  })

  // 8. diff() returns no changes for same hash
  it('diff() returns no changes for same hash', async () => {
    await snap.init()
    writeFileSync(join(tempDir, 'data.txt'), 'some data')
    const hash = (await snap.track())

    const result = (await snap.diff(hash, hash))
    expect(result.hasChanges).toBe(false)
    expect(result.files).toEqual([])
    expect(result.totalAdditions).toBe(0)
    expect(result.totalDeletions).toBe(0)
  })

  // 9. restore() reverts file content to prior state
  it('restore() reverts file content to prior state', async () => {
    await snap.init()
    writeFileSync(join(tempDir, 'config.txt'), 'original')
    const original = (await snap.track())

    writeFileSync(join(tempDir, 'config.txt'), 'corrupted data!!!')
    await snap.track() // record the bad state

    await snap.restore(original)
    const content = readFileSync(join(tempDir, 'config.txt'), 'utf-8')
    expect(content).toBe('original')
  })

  // 10. restore() removes files that didn't exist in the snapshot
  it('restore() removes files that did not exist in the snapshot', async () => {
    await snap.init()
    writeFileSync(join(tempDir, 'keep.txt'), 'keep me')
    const clean = (await snap.track())

    writeFileSync(join(tempDir, 'rogue.txt'), 'should not survive restore')
    await snap.track()

    await snap.restore(clean)
    expect(existsSync(join(tempDir, 'keep.txt'))).toBe(true)
    expect(existsSync(join(tempDir, 'rogue.txt'))).toBe(false)
  })

  // 11. track() succeeds when workspace contains an embedded git repo with no commits
  it('track() excludes embedded git repo with no commits and does not throw', async () => {
    await snap.init()
    writeFileSync(join(tempDir, 'a.txt'), 'workspace file')

    // Create an embedded repo with NO commits — reproduces the fatal error
    const subPath = join(tempDir, 'sub')
    mkdirSync(subPath)
    execSync(`git init "${subPath}"`, { stdio: ['pipe', 'pipe', 'pipe'] })

    // Must not throw
    const hash: SnapshotHash = await snap.track()

    // The resulting tree must contain a.txt
    const gitDir = join(tempDir, '.cynco-snapshots')
    const tree = execSync(`git ls-tree -r ${hash!}`, {
      env: { ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: tempDir },
      cwd: tempDir,
    }).toString()
    expect(tree).toContain('a.txt')

    // And must NOT contain anything from the embedded sub/ repo
    expect(tree).not.toMatch(/\bsub\//)
  })

  // 12. track() a second time still succeeds (exclusion persisted in info/exclude)
  it('track() called twice with embedded repo succeeds both times', async () => {
    await snap.init()
    writeFileSync(join(tempDir, 'b.txt'), 'another file')

    const subPath = join(tempDir, 'embedded')
    mkdirSync(subPath)
    execSync(`git init "${subPath}"`, { stdio: ['pipe', 'pipe', 'pipe'] })

    // First call
    let hash1: SnapshotHash
    hash1 = await snap.track()

    // Modify workspace file and call again
    writeFileSync(join(tempDir, 'b.txt'), 'modified content')
    let hash2: SnapshotHash
    hash2 = await snap.track()

    // Should get a different hash since b.txt changed
    expect(hash1!).not.toBe(hash2!)
  })

  // 13. re-init path preserves existing info/exclude entries
  it('track() re-init preserves pre-existing info/exclude entries', async () => {
    await snap.init()
    writeFileSync(join(tempDir, 'c.txt'), 'workspace file')

    // Seed info/exclude with an extra line before we corrupt anything
    const excludeFile = join(tempDir, '.cynco-snapshots', 'info', 'exclude')
    const original = readFileSync(excludeFile, 'utf-8')
    writeFileSync(excludeFile, original + 'sub/\n')

    // Force the re-init branch: delete HEAD so git sees a non-repo
    const headPath = join(tempDir, '.cynco-snapshots', 'HEAD')
    rmSync(headPath)

    // track() should recover via re-init without losing 'sub/'
    await expect(snap.track()).resolves.toMatch(/^[0-9a-f]{40}$/)

    const after = readFileSync(excludeFile, 'utf-8')
    expect(after).toContain('.cynco-snapshots')
    expect(after).toContain('sub/')
  })

  // 14. The snapshot repo is invisible to the WORKSPACE's own git.
  //
  // `.cynco-snapshots` was excluded from the snapshot repo's index and from
  // nothing else, so a workspace that is itself a git repository saw a bare
  // repo appear inside it and would happily commit it. Measured on 2026-08-01:
  // a civkings worktree carried 2167 staged paths of the engine's own snapshot
  // store, added by a mission doing exactly what it was told.
  //
  // Asserted through `git status --porcelain`, which is what a mission's
  // `git add -A` actually reads — not through the contents of any particular
  // exclude file. Three earlier waves defeated checks that named a mechanism.
  const hostStatus = (dir: string): string => {
    const env = { ...process.env } as Record<string, string>
    delete env.GIT_DIR
    delete env.GIT_WORK_TREE
    return execSync('git status --porcelain', {
      cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'],
    }).toString()
  }

  it('a snapshot leaves nothing for the workspace repo to commit', async () => {
    execSync('git init', { cwd: tempDir, stdio: ['pipe', 'pipe', 'pipe'] })
    await snap.init()
    await snap.track()

    const status = hostStatus(tempDir)
    // The workspace is empty apart from what the engine put there, so the
    // whole of `status` is the engine's leavings. Asserting on the substring
    // alone would pass if git reported the directory under some other name.
    expect(status).not.toContain('.cynco-snapshots')
    expect(status.trim()).toBe('')
  })

  it('a file the user wrote is still visible to the workspace repo', async () => {
    execSync('git init', { cwd: tempDir, stdio: ['pipe', 'pipe', 'pipe'] })
    await snap.init()
    writeFileSync(join(tempDir, 'user.txt'), 'the user wrote this')
    await snap.track()

    // The other half of the claim. An exclude rule broad enough to hide the
    // snapshot store could also hide the work, and a test that only checked
    // for absence would call that a pass.
    expect(hostStatus(tempDir)).toContain('user.txt')
  })

  it('init() does not throw when the workspace is not a git repository', async () => {
    expect(existsSync(join(tempDir, '.git'))).toBe(false)
    await expect(snap.init()).resolves.toBeUndefined()
    await expect(snap.track()).resolves.toMatch(/^[0-9a-f]{40}$/)
  })
})
