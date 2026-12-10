import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createProject, readJournal } from '../../projects/layout.js'
import { ensureHistory, commitHistory, headCommit, fileAtCommit } from '../../projects/history.js'

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'cynco-history-')) })
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

describe('invisible history', () => {
  it('initialises a repo once and commits the paths it is given', async () => {
    const meta = createProject(home, { name: 'H' })
    const dir = join(home, meta.slug)
    await ensureHistory(dir)
    expect(existsSync(join(dir, '.git'))).toBe(true)
    await ensureHistory(dir) // idempotent
    writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n', 'utf8')
    const r = await commitHistory(dir, ['knowledge/a.md', 'journal.md'], 'knowledge: add a.md')
    expect(r).toEqual({ ok: true })
    const log = execFileSync('git', ['log', '--format=%s'], { cwd: dir, encoding: 'utf8' })
    expect(log.trim().split('\n')[0]).toBe('knowledge: add a.md')
    // .cynco/ is ignored
    writeFileSync(join(dir, '.cynco', 'index', 'project.db'), 'x', 'utf8')
    const status = execFileSync('git', ['status', '--porcelain', '--ignored'], { cwd: dir, encoding: 'utf8' })
    expect(status).toMatch(/!! \.cynco\//)
  })
  it('never throws: a non-repo dir reports the failure and journals it', async () => {
    const meta = createProject(home, { name: 'NoRepo' })
    const dir = join(home, meta.slug)
    const r = await commitHistory(dir, ['journal.md'], 'x')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/not a git repository|fatal/i)
    expect(readJournal(dir)[0]).toMatchObject({ event: 'history.failed' })
  })
  it('a commit with nothing staged is ok (nothing to record is not a failure)', async () => {
    const meta = createProject(home, { name: 'Empty' })
    const dir = join(home, meta.slug)
    await ensureHistory(dir)
    await commitHistory(dir, ['journal.md'], 'first')
    const r = await commitHistory(dir, ['journal.md'], 'again, unchanged')
    expect(r).toEqual({ ok: true })
  })
})

describe('reading the history back (the 3D view\'s Undo, 2026-12-10)', () => {
  const project = async (name: string) => {
    const meta = createProject(home, { name })
    const dir = join(home, meta.slug)
    await ensureHistory(dir)
    return dir
  }

  it('headCommit names the last commit; fileAtCommit gives a file as it was there, byte for byte', async () => {
    const dir = await project('Undo')
    const first = Buffer.from('café = 1;\n', 'utf8')
    writeFileSync(join(dir, 'knowledge', 'd.scad'), first)
    await commitHistory(dir, ['knowledge/d.scad'], 'first')
    const head = await headCommit(dir)
    expect(head.ok).toBe(true)
    if (!head.ok) return
    expect(head.commit).toMatch(/^[0-9a-f]{40}$/)
    writeFileSync(join(dir, 'knowledge', 'd.scad'), 'changed;\n')
    await commitHistory(dir, ['knowledge/d.scad'], 'second')
    const back = await fileAtCommit(dir, head.commit, 'knowledge/d.scad', 1024)
    expect(back.ok && Buffer.from(back.bytes).equals(first)).toBe(true)
  })

  it('refuses a commit that is not 40 hex, a path that climbs, a commit that is not of this history, and a file over the cap', async () => {
    const dir = await project('Refuse')
    writeFileSync(join(dir, 'knowledge', 'd.scad'), 'x'.repeat(2000))
    await commitHistory(dir, ['knowledge/d.scad'], 'first')
    const head = await headCommit(dir)
    if (!head.ok) throw new Error(head.reason)
    expect((await fileAtCommit(dir, head.commit.slice(1), 'knowledge/d.scad', 4096)).ok).toBe(false)
    expect((await fileAtCommit(dir, head.commit, '../d.scad', 4096)).ok).toBe(false)
    expect((await fileAtCommit(dir, head.commit, '/etc/passwd', 4096)).ok).toBe(false)
    expect((await fileAtCommit(dir, head.commit, 'knowledge/d.scad', 1000)).ok).toBe(false)
    const other = await project('Other')
    writeFileSync(join(other, 'knowledge', 'o.md'), 'o')
    await commitHistory(other, ['knowledge/o.md'], 'other')
    const foreign = await headCommit(other)
    if (!foreign.ok) throw new Error(foreign.reason)
    const r = await fileAtCommit(dir, foreign.commit, 'knowledge/o.md', 4096)
    expect(r.ok).toBe(false)
  })

  it('headCommit says why when there is no history', async () => {
    const meta = createProject(home, { name: 'Bare' })
    const r = await headCommit(join(home, meta.slug))
    expect(r.ok).toBe(false)
  })
})
