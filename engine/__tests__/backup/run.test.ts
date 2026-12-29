import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { vi } from 'vitest'
import { Database } from 'bun:sqlite'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mirror as realMirror } from '../../backup/copy.js'
import type { MirrorEnd } from '../../backup/copy.js'
import type { CopyJob } from '../../backup/plan.js'
import { overdueVerdict } from '../../backup/overdue.js'
import { freeFrom, runBackup } from '../../backup/run.js'
import type { RunDeps } from '../../backup/run.js'
import { readStatus } from '../../backup/status.js'
import type { BackupStatus } from '../../backup/status.js'
import { answerNotice, listNotices, noticesDir } from '../../notices.js'
import { removeLinkEntry } from '../helpers/linkEntry.js'

/** Folders this test makes unlistable, as a folder this user has no right to is. */
const refused = vi.hoisted(() => new Set<string>())
vi.mock('../../realPath.js', async original => {
  const real = await original<typeof import('../../realPath.js')>()
  return {
    ...real,
    listEntries: (at: string) => {
      if (refused.has(at)) throw Object.assign(new Error(`EACCES: ${at}`), { code: 'EACCES' })
      return real.listEntries(at)
    },
  }
})

const GIB = 1024 ** 3
const NIGHT_1 = new Date(2026, 11, 29, 3, 12)
const NIGHT_2 = new Date(2026, 11, 30, 3, 15)
let dir = ''
let home = ''
let nas = ''
let links: string[] = []
let lines: string[] = []
let mirrored: string[] = []
let mirrorLogs: string[] = []

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cynco-backup-'))
  home = join(dir, 'home')
  nas = join(dir, 'nas')
  mkdirSync(home)
  mkdirSync(nas)
  writeFileSync(join(nas, '.cynco-backup-target'), '')
  links = []
  lines = []
  mirrored = []
  mirrorLogs = []
  refused.clear()
})
afterEach(() => {
  // Links first, as entries: the recursive clean-up must never find one to walk through.
  for (const at of links) removeLinkEntry(at)
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

function fill(folder: string, count: number): void {
  mkdirSync(folder, { recursive: true })
  for (let i = 0; i < count; i++) writeFileSync(join(folder, `f${i}.txt`), 'x')
}
/** The folder as it is with `count` files and nothing else. */
function refill(folder: string, count: number): void {
  rmSync(folder, { recursive: true })
  fill(folder, count)
}
function configure(sources: unknown[], over: Record<string, unknown> = {}): void {
  mkdirSync(join(home, 'backup'), { recursive: true })
  writeFileSync(join(home, 'backup', 'config.json'), JSON.stringify({ target: nas, sources, ...over }))
}
const src = (name: string) => ({ name, path: join(dir, 'pc', name) })

/** Stands in for robocopy: the target becomes the source, without its links and excluded folders. */
async function standIn(job: CopyJob, opts: { logFile: string }): Promise<MirrorEnd> {
  mirrored.push(job.name)
  mirrorLogs.push(opts.logFile)
  let files = 0
  rmSync(job.to, { recursive: true, force: true })
  cpSync(job.from, job.to, {
    recursive: true,
    filter: from => {
      const at = lstatSync(from)
      if (at.isSymbolicLink() || job.excludeDirs.includes(basename(from))) return false
      if (at.isFile()) files++
      return true
    },
  })
  return { ok: true, changed: files }
}
const night = (over: Partial<RunDeps> = {}): Promise<0 | 1 | 2> =>
  runBackup({ home, now: () => NIGHT_1, mirror: standIn, freeBytes: () => 500 * GIB, log: line => { lines.push(line) }, ...over })
function status(): BackupStatus {
  const s = readStatus(home)
  if (s === null) throw new Error('no status was written')
  return s
}
const ends = () => status().sources.map(r => [r.name, r.outcome, r.why])
const atNas = (...parts: string[]) => readdirSync(join(nas, ...parts)).sort()
const lock = () => join(home, 'backup', 'running.lock')

function database(name: string, word: string): string {
  const file = join(dir, 'pc', name)
  mkdirSync(dirname(file), { recursive: true })
  const db = new Database(file)
  db.exec('CREATE TABLE notes (word TEXT)')
  db.exec(`INSERT INTO notes VALUES ('${word}')`)
  db.close()
  return file
}
function wordIn(file: string): unknown {
  const db = new Database(file)
  try {
    return db.query('SELECT word FROM notes').all()
  } finally {
    db.close()
  }
}

describe('a night', () => {
  it('copies every source and writes down what it did', async () => {
    fill(join(dir, 'pc', 'a'), 3)
    fill(join(dir, 'pc', 'b'), 2)
    configure([src('a'), src('b')])
    expect(await night()).toBe(0)
    expect(atNas('a')).toEqual(['f0.txt', 'f1.txt', 'f2.txt'])
    expect(atNas('b')).toEqual(['f0.txt', 'f1.txt'])
    expect(status()).toEqual({
      v: 1,
      startedAt: NIGHT_1.toISOString(),
      endedAt: NIGHT_1.toISOString(),
      ok: true,
      sources: [
        { name: 'a', outcome: 'copied', files: 3, changed: 3, ms: 0 },
        { name: 'b', outcome: 'copied', files: 2, changed: 2, ms: 0 },
      ],
      problems: [],
      notes: [],
      lastGoodAt: NIGHT_1.toISOString(),
      goodFiles: { a: 3, b: 2 },
      seen: ['a', 'b'],
      gone: [],
      asked: {},
    })
    expect(lines).toContain('Backed up 2026-12-29 03:12: 5 files changed, none failed.')
    expect(existsSync(lock())).toBe(false)
  })

  it('gives each robocopy a log of its own in the work folder, named after the source', async () => {
    fill(join(dir, 'pc', 'code', 'my app', '.git'), 1)
    configure([{ name: 'repos', reposUnder: join(dir, 'pc', 'code') }])
    expect(await night()).toBe(0)
    expect(mirrorLogs).toEqual([join(home, 'backup', '.cynco-backup-work', 'logs', 'repos_my_app.log')])
  })

  it('names no path in the log, the status or its sentences', async () => {
    fill(join(dir, 'pc', 'a'), 3)
    configure([src('a'), src('missing'), { name: 'repos', reposUnder: join(dir, 'nowhere') }, { name: 'live', databases: [join(dir, 'pc', 'none.db')] }])
    refused.add(join(dir, 'pc', 'a'))
    expect(await night()).toBe(1)
    const said = [...lines, readFileSync(join(home, 'backup', 'status.json'), 'utf8')].join('\n')
    expect(said).not.toContain(basename(dir))
  })

  it('does not enter a link in a source', async () => {
    fill(join(dir, 'pc', 'a'), 1)
    fill(join(dir, 'outside'), 4)
    symlinkSync(join(dir, 'outside'), join(dir, 'pc', 'a', 'way-out'), process.platform === 'win32' ? 'junction' : 'dir')
    links.push(join(dir, 'pc', 'a', 'way-out'))
    configure([src('a')])
    expect(await night()).toBe(0)
    expect(status().goodFiles).toEqual({ a: 1 })
    expect(atNas('a')).toEqual(['f0.txt'])
  })
})

describe('a disaster is not copied', () => {
  /** A first night of 30 files in `a` and 2 in `b`. */
  async function first(files = 30): Promise<void> {
    fill(join(dir, 'pc', 'a'), files)
    fill(join(dir, 'pc', 'b'), 2)
    configure([src('a'), src('b')])
    expect(await night()).toBe(0)
    mirrored = []
  }

  it('leaves the copy of an emptied source alone', async () => {
    await first(25)
    refill(join(dir, 'pc', 'a'), 0)
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    expect(mirrored).toEqual(['b'])
    expect(atNas('a')).toHaveLength(25)
    expect(ends()).toEqual([['a', 'skipped', 'empty'], ['b', 'copied', undefined]])
    expect(status()).toMatchObject({ ok: false, lastGoodAt: NIGHT_1.toISOString(), goodFiles: { a: 25, b: 2 } })
  })

  it('takes the owner\'s word that an emptied source is right, and still does not mirror it', async () => {
    await first(25)
    refill(join(dir, 'pc', 'a'), 0)
    expect(await night({ accept: ['a'] })).toBe(0)
    expect(mirrored).toEqual(['b'])
    expect(atNas('a')).toHaveLength(25)
    expect(ends()).toEqual([['a', 'empty', undefined], ['b', 'copied', undefined]])
    expect(status().goodFiles).toEqual({ a: 0, b: 2 })
    expect(await night()).toBe(0)
  })

  it('calls an empty source with no history fine, and asks about one that held a single file', async () => {
    mkdirSync(join(dir, 'pc', 'a'), { recursive: true })
    configure([src('a')])
    expect(await night()).toBe(0)
    expect(mirrored).toEqual([])
    expect(status().sources).toEqual([{ name: 'a', outcome: 'empty', files: 0, changed: 0, ms: 0 }])
    expect(status().goodFiles).toEqual({})
    fill(join(dir, 'pc', 'a'), 1)
    expect(await night()).toBe(0)
    refill(join(dir, 'pc', 'a'), 0)
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    expect(ends()).toEqual([['a', 'skipped', 'empty']])
    expect(mirrored).toEqual(['a'])
    expect(status().goodFiles).toEqual({ a: 1 })
    expect(atNas('a')).toEqual(['f0.txt'])
    expect(listNotices(home).notices.map(n => n.title)).toEqual(['Backup: is a meant to be empty?'])
  })

  it('does not copy a folder of six files of which one is left', async () => {
    await first(6)
    refill(join(dir, 'pc', 'a'), 1)
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    expect(ends()[0]).toEqual(['a', 'skipped', 'shrank'])
    expect(atNas('a')).toHaveLength(6)
  })

  it('does not copy a source cut to under half, unless it is accepted', async () => {
    await first(30)
    refill(join(dir, 'pc', 'a'), 14)
    expect(await night()).toBe(1)
    expect(ends()[0]).toEqual(['a', 'skipped', 'shrank'])
    expect(mirrored).toEqual(['b'])
    expect(atNas('a')).toHaveLength(30)
    expect(lines).toContain('a: not copied, it holds far fewer files than at its last good copy.')
    expect(await night({ accept: ['a'] })).toBe(0)
    expect(atNas('a')).toHaveLength(14)
    expect(status().goodFiles).toEqual({ a: 14, b: 2 })
  })

  it('does not take git packing its own store for a loss', async () => {
    await first(30)
    fill(join(dir, 'pc', 'a', '.git', 'objects'), 400)
    expect(await night()).toBe(0)
    // What is compared night to night is the 30 files outside the store.
    expect(status().goodFiles).toEqual({ a: 30, b: 2 })
    refill(join(dir, 'pc', 'a', '.git', 'objects'), 2)
    mirrored = []
    expect(await night({ now: () => NIGHT_2 })).toBe(0)
    expect(ends()[0]).toEqual(['a', 'copied', undefined])
    expect(mirrored).toEqual(['a', 'b'])
    expect(atNas('a', '.git', 'objects')).toHaveLength(2)
  })

  it('does not copy a repository whose own files are gone while its store is whole', async () => {
    await first(30)
    fill(join(dir, 'pc', 'a', '.git', 'objects'), 400)
    expect(await night()).toBe(0)
    for (let i = 0; i < 30; i++) rmSync(join(dir, 'pc', 'a', `f${i}.txt`))
    mirrored = []
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    expect(ends()[0]).toEqual(['a', 'skipped', 'shrank'])
    expect(mirrored).toEqual(['b'])
    expect(atNas('a')).toHaveLength(31)
  })

  it('does not copy a missing source, accepted or not', async () => {
    await first(30)
    rmSync(join(dir, 'pc', 'a'), { recursive: true })
    expect(await night({ accept: ['a'] })).toBe(1)
    expect(ends()[0]).toEqual(['a', 'skipped', 'missing'])
    expect(atNas('a')).toHaveLength(30)
    expect(status().goodFiles).toEqual({ a: 30, b: 2 })
  })

  it('does not take a source that cannot be listed for an empty one', async () => {
    fill(join(dir, 'pc', 'a'), 3)
    configure([src('a')])
    refused.add(join(dir, 'pc', 'a'))
    expect(await night()).toBe(1)
    expect(mirrored).toEqual([])
    expect(ends()).toEqual([['a', 'failed', 'its folders could not be listed']])
    refused.clear()
    // The same when the folder that cannot be listed is further down.
    refill(join(dir, 'pc', 'a'), 0)
    fill(join(dir, 'pc', 'a', 'deep'), 3)
    refused.add(join(dir, 'pc', 'a', 'deep'))
    expect(await night()).toBe(1)
    expect(ends()).toEqual([['a', 'failed', 'its folders could not be listed']])
  })

  it('compares with the copy at the target when the record cannot be read, and says so', async () => {
    await first(30)
    writeFileSync(join(home, 'backup', 'status.json'), '{ half')
    expect(await night()).toBe(1)
    expect(status().problems).toEqual(['the record of the earlier nights could not be read, so each folder was compared with its copy in the backup'])
    expect(ends()).toEqual([['a', 'copied', undefined], ['b', 'copied', undefined]])
    expect(await night()).toBe(0)
  })

  it('does not take a night without a record for a first night: a folder cut to 3 of 30 is not copied', async () => {
    await first(30)
    refill(join(dir, 'pc', 'a'), 3)
    rmSync(join(home, 'backup', 'status.json'))
    // --plan judges by the same number.
    lines = []
    expect(await night({ planOnly: true })).toBe(0)
    expect(lines.find(l => l.startsWith('a: '))).toContain(': 3 files, would not be copied (shrank)')
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    expect(ends()).toEqual([['a', 'skipped', 'shrank'], ['b', 'copied', undefined]])
    expect(mirrored).toEqual(['b'])
    expect(atNas('a')).toHaveLength(30)
  })

  it('and compares the files outside git\'s own store there too', async () => {
    fill(join(dir, 'pc', 'a', '.git'), 40)
    await first(30)
    rmSync(join(home, 'backup', 'status.json'))
    // 30 of the owner's own files at the target: 16 are more than half of them, 14 are not.
    refill(join(dir, 'pc', 'a', '.git'), 2)
    for (let i = 16; i < 30; i++) rmSync(join(dir, 'pc', 'a', `f${i}.txt`))
    expect(await night()).toBe(0)
    expect(atNas('a')).toHaveLength(17)
  })
})

describe('a folder that holds far fewer files is asked about', () => {
  const NIGHT_3 = new Date(2026, 11, 31, 3, 15)
  const NIGHT_4 = new Date(2027, 0, 1, 3, 15)
  const notices = () => listNotices(home).notices
  const said = () => notices().map(n => [n.id, n.closed])
  function answer(id: string, given: string): void {
    expect(answerNotice(home, id, { answer: given, at: notices().find(n => n.id === id)!.at })).toEqual({ ok: true })
  }
  const ID = 'backup-smaller-a-20261230'
  const smaller = (now: number) => ({
    id: ID, from: 'backup',
    title: 'Backup: is a meant to be this much smaller?',
    body: `The folder a held 30 files at its last good copy and holds ${now} now. Nothing was copied from it tonight, so the backup still holds the earlier files. If you removed them on purpose, say so below and the next backup copies the folder as it is now.`,
    question: { text: 'Is the smaller folder right?', answers: [{ id: 'copy', label: 'Yes, copy it as it is now' }, { id: 'keep', label: 'No, leave the backup as it is' }] },
    firstAt: NIGHT_2.toISOString(),
    closed: null,
  })
  /** A good night of 30 files, then a night on which `a` holds `left`. */
  async function shrunk(left: number): Promise<void> {
    fill(join(dir, 'pc', 'a'), 30)
    configure([src('a')])
    expect(await night()).toBe(0)
    expect(notices()).toEqual([])
    refill(join(dir, 'pc', 'a'), left)
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    mirrored = []
  }

  it('once, and the same question is renewed while nobody has answered', async () => {
    await shrunk(14)
    expect(notices()).toEqual([{ ...smaller(14), at: NIGHT_2.toISOString() }])
    expect(status().asked).toEqual({ a: { id: ID, files: 14, about: 'shrank' } })
    refill(join(dir, 'pc', 'a'), 12)
    expect(await night({ now: () => NIGHT_3 })).toBe(1)
    expect(notices()).toEqual([{ ...smaller(12), at: NIGHT_3.toISOString() }])
    expect(status().asked).toEqual({ a: { id: ID, files: 12, about: 'shrank' } })
    expect(mirrored).toEqual([])
  })

  it('and copied the next night when the owner says yes', async () => {
    await shrunk(14)
    answer(ID, 'copy')
    expect(await night({ now: () => NIGHT_3 })).toBe(0)
    expect(mirrored).toEqual(['a'])
    expect(atNas('a')).toHaveLength(14)
    expect(status()).toMatchObject({ ok: true, goodFiles: { a: 14 }, asked: {} })
    // The yes was for that one time.
    refill(join(dir, 'pc', 'a'), 30)
    expect(await night({ now: () => NIGHT_3 })).toBe(0)
    refill(join(dir, 'pc', 'a'), 3)
    expect(await night({ now: () => NIGHT_4 })).toBe(1)
    expect(status().asked).toEqual({ a: { id: 'backup-smaller-a-20270101', files: 3, about: 'shrank' } })
  })

  it('and a yes is for the folder as it was shown, not for one that has lost most of that since', async () => {
    fill(join(dir, 'pc', 'a'), 100)
    configure([src('a')])
    expect(await night()).toBe(0)
    refill(join(dir, 'pc', 'a'), 40)
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    expect(status().asked).toEqual({ a: { id: ID, files: 40, about: 'shrank' } })
    answer(ID, 'copy')
    // The owner said yes to 40 files. Ten are left the next night: that was not shown.
    refill(join(dir, 'pc', 'a'), 10)
    mirrored = []
    expect(await night({ now: () => NIGHT_3 })).toBe(1)
    expect(ends()).toEqual([['a', 'skipped', 'shrank']])
    expect(mirrored).toEqual([])
    expect(atNas('a')).toHaveLength(100)
    expect(status().asked).toEqual({ a: { id: 'backup-smaller-a-20261231', files: 10, about: 'shrank' } })
    expect(notices().find(n => n.id === 'backup-smaller-a-20261231')).toMatchObject({
      closed: null, body: expect.stringContaining('held 100 files at its last good copy and holds 10 now'),
    })
  })

  it('and a yes to a smaller folder is not a yes to an empty one', async () => {
    fill(join(dir, 'pc', 'a'), 100)
    configure([src('a')])
    expect(await night()).toBe(0)
    refill(join(dir, 'pc', 'a'), 40)
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    answer(ID, 'copy')
    refill(join(dir, 'pc', 'a'), 0)
    mirrored = []
    expect(await night({ now: () => NIGHT_3 })).toBe(1)
    expect(ends()).toEqual([['a', 'skipped', 'empty']])
    expect(mirrored).toEqual([])
    expect(atNas('a')).toHaveLength(100)
    expect(status()).toMatchObject({ goodFiles: { a: 100 }, asked: { a: { id: 'backup-smaller-a-20261231', files: 0, about: 'empty' } } })
    expect(notices().find(n => n.id === 'backup-smaller-a-20261231')!.title).toBe('Backup: is a meant to be empty?')
  })

  it('and a yes still holds for a folder a little smaller than it was shown', async () => {
    fill(join(dir, 'pc', 'a'), 100)
    configure([src('a')])
    expect(await night()).toBe(0)
    refill(join(dir, 'pc', 'a'), 40)
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    answer(ID, 'copy')
    refill(join(dir, 'pc', 'a'), 25)
    expect(await night({ now: () => NIGHT_3 })).toBe(0)
    expect(atNas('a')).toHaveLength(25)
    expect(status()).toMatchObject({ ok: true, goodFiles: { a: 25 }, asked: {} })
  })

  it('and a yes waits for a night that can copy it', async () => {
    await shrunk(14)
    answer(ID, 'copy')
    expect(await night({ now: () => NIGHT_3, freeBytes: () => 0 })).toBe(1)
    expect(status().asked).toEqual({ a: { id: ID, files: 14, about: 'shrank', said: 'yes' } })
    expect(await night({ now: () => NIGHT_4 })).toBe(0)
    expect(atNas('a')).toHaveLength(14)
  })

  it('and held back when the owner says no: the nights are good, one question stands, and a yes is always one press away', async () => {
    await shrunk(14)
    answer(ID, 'keep')
    refill(join(dir, 'pc', 'a'), 12)
    const open = () => notices().filter(n => n.closed === null).map(n => n.id)
    for (const at of [NIGHT_3, NIGHT_4, new Date(2027, 0, 2, 3, 15), new Date(2027, 0, 3, 3, 15)]) {
      expect(await night({ now: () => at })).toBe(0)
      expect(status()).toMatchObject({
        ok: true, lastGoodAt: at.toISOString(), goodFiles: { a: 30 },
        sources: [{ name: 'a', outcome: 'skipped', why: 'shrank', held: true, files: 12, changed: null, ms: 0 }],
        // Asked again the night after the no; that one is renewed while nobody has answered it, and no third is asked.
        asked: { a: { id: 'backup-smaller-a-20261231', files: 12, about: 'shrank', said: 'no' } },
      })
      expect(open()).toEqual(['backup-smaller-a-20261231'])
      expect(overdueVerdict({ config: { at: NIGHT_1, fault: null }, status: status(), statusUnreadable: false, now: at })).toEqual({ state: 'fine' })
    }
    expect(mirrored).toEqual([])
    expect(atNas('a')).toHaveLength(30)
    expect(lines).toContain('a: not copied, at your word; its earlier copy is kept.')
    expect(lines).toContain('Backed up 2026-12-31 03:15: 0 files changed, none failed. 1 folder is held back at your word.')
    // A second no does the same again.
    answer('backup-smaller-a-20261231', 'keep')
    expect(await night({ now: () => new Date(2027, 0, 4, 3, 15) })).toBe(0)
    expect(open()).toEqual(['backup-smaller-a-20270104'])
    answer('backup-smaller-a-20270104', 'copy')
    expect(await night({ now: () => new Date(2027, 0, 5, 3, 15) })).toBe(0)
    expect(atNas('a')).toHaveLength(12)
    expect(status()).toMatchObject({ goodFiles: { a: 12 }, asked: {} })
  })

  it('and a no is not forgotten by a second backup on the same day', async () => {
    await shrunk(14)
    answer(ID, 'keep')
    expect(await night({ now: () => new Date(2026, 11, 30, 20, 0) })).toBe(0)
    expect(status().asked).toEqual({ a: { id: ID, files: 14, about: 'shrank', said: 'no' } })
    expect(await night({ now: () => NIGHT_3 })).toBe(0)
    expect(status().asked).toEqual({ a: { id: 'backup-smaller-a-20261231', files: 14, about: 'shrank', said: 'no' } })
  })

  const gone = (at: Date) => ({
    id: ID, from: 'backup',
    title: 'Backup: is a gone on purpose?',
    body: 'The folder a was copied before and is not on the PC now. Its copy in the backup is kept either way. If you removed or moved it on purpose, say so below and the backup stops asking about it.',
    question: { text: 'Is it gone on purpose?', answers: [{ id: 'copy', label: 'Yes, it is gone on purpose' }, { id: 'keep', label: 'No, something is wrong' }] },
    firstAt: at.toISOString(), at: at.toISOString(), closed: null,
  })
  /** A good night of 30 files, then a night on which `a` is not there. */
  async function removed(): Promise<void> {
    fill(join(dir, 'pc', 'a'), 30)
    configure([src('a')])
    expect(await night()).toBe(0)
    rmSync(join(dir, 'pc', 'a'), { recursive: true })
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    mirrored = []
  }

  it('and a missing one too: a yes holds it back for as long as it is missing, and asks nothing more', async () => {
    await removed()
    expect(notices()).toEqual([gone(NIGHT_2)])
    expect(status().asked).toEqual({ a: { id: ID, files: 0, about: 'missing' } })
    answer(ID, 'copy')
    for (const at of [NIGHT_3, NIGHT_4]) {
      expect(await night({ now: () => at })).toBe(0)
      expect(status()).toMatchObject({
        ok: true, sources: [{ name: 'a', outcome: 'skipped', why: 'missing', held: true }], asked: { a: { id: ID, files: 0, about: 'missing', said: 'yes' } },
      })
      expect(notices()).toHaveLength(1)
    }
    expect(atNas('a')).toHaveLength(30)
    // Back again: judged by the ordinary rule, against its last good copy.
    fill(join(dir, 'pc', 'a'), 3)
    expect(await night({ now: () => new Date(2027, 0, 2, 3, 15) })).toBe(1)
    expect(ends()).toEqual([['a', 'skipped', 'shrank']])
    expect(status().asked).toEqual({ a: { id: 'backup-smaller-a-20270102', files: 3, about: 'shrank' } })
    refill(join(dir, 'pc', 'a'), 28)
    expect(await night({ now: () => new Date(2027, 0, 3, 3, 15) })).toBe(0)
    expect(mirrored).toEqual(['a'])
    expect(status()).toMatchObject({ goodFiles: { a: 28 }, asked: {} })
  })

  it('but not a missing one that was never copied: that is a wrong path in the settings', async () => {
    configure([src('a')])
    expect(await night()).toBe(1)
    expect(ends()).toEqual([['a', 'skipped', 'missing']])
    expect(status().asked).toEqual({})
    expect(notices()).toEqual([])
  })

  it('and not one whose folder has become a link: it is on the PC', async () => {
    fill(join(dir, 'pc', 'a'), 3)
    configure([src('a')])
    expect(await night()).toBe(0)
    rmSync(join(dir, 'pc', 'a'), { recursive: true })
    fill(join(dir, 'outside'), 3)
    symlinkSync(join(dir, 'outside'), join(dir, 'pc', 'a'), process.platform === 'win32' ? 'junction' : 'dir')
    links.push(join(dir, 'pc', 'a'))
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    expect(ends()).toEqual([['a', 'failed', 'its folder is a link']])
    expect(notices()).toEqual([])
  })

  it('and a yes to a smaller folder is not a yes to a missing one', async () => {
    await shrunk(14)
    answer(ID, 'copy')
    rmSync(join(dir, 'pc', 'a'), { recursive: true })
    expect(await night({ now: () => NIGHT_3 })).toBe(1)
    expect(ends()).toEqual([['a', 'skipped', 'missing']])
    expect(status().asked).toEqual({ a: { id: 'backup-smaller-a-20261231', files: 0, about: 'missing' } })
    expect(notices().find(n => n.id === 'backup-smaller-a-20261231')!.title).toBe('Backup: is a gone on purpose?')
    expect(atNas('a')).toHaveLength(30)
  })

  it('and a yes to an empty folder is not a yes to a few files in place of the many', async () => {
    await shrunk(0)
    answer(ID, 'copy')
    fill(join(dir, 'pc', 'a'), 3)
    expect(await night({ now: () => NIGHT_3 })).toBe(1)
    expect(ends()).toEqual([['a', 'skipped', 'shrank']])
    expect(mirrored).toEqual([])
    expect(status().asked).toEqual({ a: { id: 'backup-smaller-a-20261231', files: 3, about: 'shrank' } })
  })

  it('and a yes to a repository that showed only git\'s own store is not a yes to a wholly empty folder', async () => {
    fill(join(dir, 'pc', 'a'), 30)
    fill(join(dir, 'pc', 'a', '.git'), 5)
    configure([src('a')])
    expect(await night()).toBe(0)
    for (let i = 0; i < 30; i++) rmSync(join(dir, 'pc', 'a', `f${i}.txt`))
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    expect(status().asked).toEqual({ a: { id: ID, files: 0, about: 'shrank' } })
    answer(ID, 'copy')
    refill(join(dir, 'pc', 'a'), 0)
    expect(await night({ now: () => NIGHT_3 })).toBe(1)
    expect(ends()).toEqual([['a', 'skipped', 'empty']])
    expect(status()).toMatchObject({ goodFiles: { a: 30 }, asked: { a: { id: 'backup-smaller-a-20261231', files: 0, about: 'empty' } } })
    expect(atNas('a')).toHaveLength(31)
  })

  it('and --plan knows the answer the next night will act on', async () => {
    await shrunk(14)
    answer(ID, 'copy')
    lines = []
    expect(await night({ planOnly: true })).toBe(0)
    expect(lines.find(l => l.startsWith('a: '))).toContain(': 14 files, would be copied')
  })

  it('and not when some of its folders could not be listed: nobody knows then that it shrank', async () => {
    fill(join(dir, 'pc', 'a'), 2)
    fill(join(dir, 'pc', 'a', 'deep'), 9)
    configure([src('a')])
    expect(await night()).toBe(0)
    refused.add(join(dir, 'pc', 'a', 'deep'))
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    expect(ends()).toEqual([['a', 'failed', 'its folders could not be listed']])
    expect(notices()).toEqual([])
  })

  it('and the question is taken back when the folder is whole again', async () => {
    await shrunk(14)
    refill(join(dir, 'pc', 'a'), 30)
    expect(await night({ now: () => NIGHT_3 })).toBe(0)
    expect(said()).toEqual([[ID, { withdrawn: 'The folder was copied.', at: NIGHT_3.toISOString() }]])
    expect(status().asked).toEqual({})
  })

  it('and the question is taken back when the folder is no longer in the backup', async () => {
    await shrunk(14)
    fill(join(dir, 'pc', 'b'), 1)
    configure([src('b')])
    expect(await night({ now: () => NIGHT_3 })).toBe(0)
    expect(said()).toEqual([[ID, { withdrawn: 'The folder is no longer part of the backup.', at: NIGHT_3.toISOString() }]])
    expect(status().asked).toEqual({})
  })

  it('and asked again, once, when the record was damaged meanwhile: the copy at the target is what it is compared with', async () => {
    await shrunk(14)
    writeFileSync(join(home, 'backup', 'status.json'), '{ half')
    expect(await night({ now: () => NIGHT_3 })).toBe(1)
    expect(ends()).toEqual([['a', 'skipped', 'shrank']])
    expect(mirrored).toEqual([])
    expect(atNas('a')).toHaveLength(30)
    expect(notices().filter(n => n.closed === null).map(n => [n.id, n.body.slice(0, 74)])).toEqual([
      ['backup-smaller-a-20261231', 'The folder a held 30 files at its last good copy and holds 14 now. Nothing'],
    ])
    expect(said()).toContainEqual([ID, { withdrawn: 'This question no longer applies.', at: NIGHT_3.toISOString() }])
  })

  it('and keeps its questions over a night that was stopped by an error', async () => {
    await shrunk(14)
    expect(await night({ now: () => NIGHT_3, freeBytes: () => { throw new Error('no') } })).toBe(1)
    expect(status().asked).toEqual({ a: { id: ID, files: 14, about: 'shrank' } })
    expect(said()).toEqual([[ID, null]])
  })

  it('and an empty one in words of its own; a yes ends the matter and removes nothing from the backup', async () => {
    await shrunk(0)
    expect(notices()).toEqual([{
      id: ID, from: 'backup',
      title: 'Backup: is a meant to be empty?',
      body: 'The folder a held 30 files at its last good copy and is empty now. Nothing was copied from it tonight, so the backup still holds the earlier files, and it keeps them whichever you answer, for as long as the folder is empty. If you emptied it on purpose, say so below and the backup stops asking about it.',
      question: { text: 'Is the empty folder right?', answers: [{ id: 'copy', label: 'Yes, it is meant to be empty' }, { id: 'keep', label: 'No, leave the backup as it is' }] },
      firstAt: NIGHT_2.toISOString(), at: NIGHT_2.toISOString(), closed: null,
    }])
    answer(ID, 'copy')
    for (const at of [NIGHT_3, NIGHT_4]) {
      expect(await night({ now: () => at })).toBe(0)
      expect(ends()).toEqual([['a', 'empty', undefined]])
      expect(status().asked).toEqual({})
    }
    expect(mirrored).toEqual([])
    expect(atNas('a')).toHaveLength(30)
    expect(notices()).toHaveLength(1)
  })

  it('and two folders whose names look alike get a question each', async () => {
    const long = `${'x'.repeat(100)}`
    const names = ['My App', 'my-app', long, `${long}y`]
    for (const name of names) {
      fill(join(dir, 'pc', 'code', name, '.git'), 1)
      fill(join(dir, 'pc', 'code', name, 'src'), 30)
    }
    configure([{ name: 'repos', reposUnder: join(dir, 'pc', 'code') }])
    expect(await night()).toBe(0)
    for (const name of names) refill(join(dir, 'pc', 'code', name, 'src'), 3)
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    expect(notices()).toHaveLength(4)
    expect(new Set(Object.values(status().asked).map(a => a.id)).size).toBe(4)
    expect(status().asked['repos/My App']!.id).toMatch(/^backup-smaller-repos-my-app-[0-9a-f]{8}-20261230$/)
    expect(notices().map(n => n.title)).toContain('Backup: is repos/My App meant to be this much smaller?')
  })

  it('but not by --plan', async () => {
    fill(join(dir, 'pc', 'a'), 30)
    configure([src('a')])
    await night()
    refill(join(dir, 'pc', 'a'), 3)
    expect(await night({ planOnly: true })).toBe(0)
    expect(existsSync(noticesDir(home))).toBe(false)
  })

  it('and a question that cannot be kept is a line in the log and changes nothing else', async () => {
    writeFileSync(noticesDir(home), 'a file where the folder should be')
    fill(join(dir, 'pc', 'a'), 30)
    configure([src('a')])
    expect(await night()).toBe(0)
    refill(join(dir, 'pc', 'a'), 14)
    lines = []
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    expect(ends()).toEqual([['a', 'skipped', 'shrank']])
    expect(status().asked).toEqual({})
    expect(lines.filter(l => l.startsWith('the question about a could not be asked ('))).toHaveLength(1)
    expect(lines.join('\n')).not.toContain(basename(dir))
    // Nothing was asked, so the next night asks.
    rmSync(noticesDir(home))
    expect(await night({ now: () => NIGHT_3 })).toBe(1)
    expect(status().asked).toEqual({ a: { id: 'backup-smaller-a-20261231', files: 14, about: 'shrank' } })
  })
})

describe('a night that goes wrong in part', () => {
  it('copies the other sources when one fails', async () => {
    fill(join(dir, 'pc', 'a'), 1)
    fill(join(dir, 'pc', 'b'), 1)
    configure([src('a'), src('b')])
    const failing: RunDeps['mirror'] = async (job, opts) =>
      job.name === 'a' ? { ok: false, changed: null, why: 'some files could not be copied (robocopy exit code 8)' } : standIn(job, opts)
    expect(await night({ mirror: failing })).toBe(1)
    expect(ends()).toEqual([['a', 'failed', 'some files could not be copied (robocopy exit code 8)'], ['b', 'copied', undefined]])
    expect(status()).toMatchObject({ ok: false, lastGoodAt: null, goodFiles: { b: 1 } })
    expect(lines).toContain('Backup 2026-12-29 03:12: 1 of 2 folders was not copied. Any earlier copy of it is kept.')
  })

  it('catches a copier that throws, and gives the lock back', async () => {
    fill(join(dir, 'pc', 'a'), 1)
    fill(join(dir, 'pc', 'b'), 1)
    configure([src('a'), src('b')])
    const throwing: RunDeps['mirror'] = async (job, opts) => {
      if (job.name === 'a') throw Object.assign(new Error(`EIO: ${job.from}`), { code: 'EIO' })
      return standIn(job, opts)
    }
    expect(await night({ mirror: throwing })).toBe(1)
    expect(ends()).toEqual([['a', 'failed', 'it stopped on an error (EIO)'], ['b', 'copied', undefined]])
    expect(existsSync(lock())).toBe(false)
  })

  it('writes down an error that stopped the whole night, and keeps what earlier nights knew', async () => {
    fill(join(dir, 'pc', 'a'), 2)
    configure([src('a')])
    expect(await night()).toBe(0)
    const broken = () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) }
    expect(await night({ freeBytes: broken, now: () => NIGHT_2 })).toBe(1)
    expect(status()).toMatchObject({
      ok: false, sources: [], problems: ['the backup stopped on an error (EIO)'], lastGoodAt: NIGHT_1.toISOString(), goodFiles: { a: 2 }, seen: ['a'], gone: [],
    })
    expect(existsSync(lock())).toBe(false)
  })

  it('does not lower what a source is compared with by a count that could not see all of it', async () => {
    fill(join(dir, 'pc', 'a'), 6)
    fill(join(dir, 'pc', 'a', 'deep'), 4)
    configure([src('a')])
    expect(await night()).toBe(0)
    expect(status().goodFiles).toEqual({ a: 10 })
    refused.add(join(dir, 'pc', 'a', 'deep'))
    expect(await night({ now: () => NIGHT_2 })).toBe(0)
    expect(status()).toMatchObject({ sources: [{ name: 'a', outcome: 'copied', files: null }], goodFiles: { a: 10 } })
  })

  it('is not a good night when a folder to look in is not there', async () => {
    fill(join(dir, 'pc', 'a'), 1)
    configure([src('a'), { name: 'repos', reposUnder: join(dir, 'nowhere') }])
    expect(await night()).toBe(1)
    expect(ends()).toEqual([['a', 'copied', undefined]])
    expect(status()).toMatchObject({ ok: false, lastGoodAt: null, problems: ['repos: its folder could not be listed (ENOENT)'] })
  })

  it('names a source that was there last night and is not tonight, for one night', async () => {
    fill(join(dir, 'pc', 'code', 'x', '.git'), 1)
    fill(join(dir, 'pc', 'code', 'y', '.git'), 1)
    configure([{ name: 'repos', reposUnder: join(dir, 'pc', 'code') }])
    expect(await night()).toBe(0)
    rmSync(join(dir, 'pc', 'code', 'y'), { recursive: true })
    expect(await night()).toBe(0)
    expect(status()).toMatchObject({ ok: true, seen: ['repos/x'], gone: ['repos/y'] })
    expect(atNas('repos')).toEqual(['x', 'y'])
    expect(await night()).toBe(0)
    expect(status().gone).toEqual([])
    expect(noticed()).toEqual([['backup-noticed-20261229', 'The backup noticed a change', 'This folder was copied before and is no longer on the PC: repos/y. Its copy in the backup is kept. If you removed it yourself, nothing needs doing.']])
    expect(listNotices(home).notices[0]!.question).toBeUndefined()
  })

  const noticed = () => listNotices(home, { prefix: 'backup-noticed-' }).notices.map(n => [n.id, n.title, n.body]).sort()
  /** A good first night of these repositories. */
  async function repos(...names: string[]): Promise<void> {
    for (const name of names) fill(join(dir, 'pc', 'code', name, '.git'), 1)
    configure([{ name: 'repos', reposUnder: join(dir, 'pc', 'code') }])
    expect(await night()).toBe(0)
    expect(noticed()).toEqual([])
  }

  it('tells the owner of several in one notice, and a second backup that day does not write over it', async () => {
    await repos('w', 'x', 'y', 'z')
    for (const name of ['y', 'z']) rmSync(join(dir, 'pc', 'code', name), { recursive: true })
    expect(await night({ now: () => NIGHT_2, planOnly: true })).toBe(0)
    expect(noticed()).toEqual([])
    expect(await night({ now: () => NIGHT_2 })).toBe(0)
    rmSync(join(dir, 'pc', 'code', 'x'), { recursive: true })
    expect(await night({ now: () => NIGHT_2 })).toBe(0)
    expect(noticed().map(n => [n[0], n[2]])).toEqual([
      ['backup-noticed-20261230', 'These folders were copied before and are no longer on the PC: repos/y, repos/z. Their copies in the backup are kept. If you removed them yourself, nothing needs doing.'],
      ['backup-noticed-20261230-2', 'This folder was copied before and is no longer on the PC: repos/x. Its copy in the backup is kept. If you removed it yourself, nothing needs doing.'],
    ])
  })

  it('does not say "no longer on the PC" of a folder that is there: one that became a link, one that lost its repository', async () => {
    await repos('x', 'y', 'z')
    fill(join(dir, 'pc', 'code', 'z'), 2)
    rmSync(join(dir, 'pc', 'code', 'z', '.git'), { recursive: true })
    rmSync(join(dir, 'pc', 'code', 'y'), { recursive: true })
    fill(join(dir, 'outside', '.git'), 1)
    symlinkSync(join(dir, 'outside'), join(dir, 'pc', 'code', 'y'), process.platform === 'win32' ? 'junction' : 'dir')
    links.push(join(dir, 'pc', 'code', 'y'))
    expect(await night({ now: () => NIGHT_2 })).toBe(0)
    expect(status()).toMatchObject({ gone: ['repos/y', 'repos/z'], notes: ['repos: 1 folder is a link and is not looked into'] })
    expect(noticed().map(n => n[2])).toEqual([[
      'The folder repos/y was copied before and is a link to another place now. The backup follows no link, so it is not copied any more. Its copy in the backup is kept.',
      'The folder repos/z was copied before and holds no git repository now, so it is not copied any more. Its copy in the backup is kept.',
    ].join('\n')])
  })

  it('says nothing of a folder the settings no longer name', async () => {
    fill(join(dir, 'pc', 'b'), 1)
    await repos('x', 'y')
    configure([{ name: 'repos', reposUnder: join(dir, 'pc', 'code'), skip: ['y'] }])
    expect(await night({ now: () => NIGHT_2 })).toBe(0)
    configure([src('b')])
    expect(await night({ now: () => NIGHT_2 })).toBe(0)
    expect(status().gone).toEqual(['repos/x'])
    expect(noticed()).toEqual([])
  })

  it('does not call the folders of a place that cannot be listed gone, and keeps their questions', async () => {
    fill(join(dir, 'pc', 'code', 'x', 'src'), 30)
    fill(join(dir, 'pc', 'code', 'z', 'src'), 30)
    await repos('x', 'y', 'z')
    refill(join(dir, 'pc', 'code', 'x', 'src'), 3)
    expect(await night({ now: () => NIGHT_2 })).toBe(1)
    const asked = status().asked
    expect(Object.keys(asked)).toEqual(['repos/x'])
    refused.add(join(dir, 'pc', 'code'))
    const NIGHT_3 = new Date(2026, 11, 31, 3, 15)
    expect(await night({ now: () => NIGHT_3 })).toBe(1)
    expect(status()).toMatchObject({ seen: ['repos/x', 'repos/y', 'repos/z'], gone: [], asked })
    expect(listNotices(home).notices.map(n => [n.id, n.closed])).toEqual([[asked['repos/x']!.id, null]])
    // The same for one folder that cannot be looked into.
    refused.clear()
    refused.add(join(dir, 'pc', 'code', 'x'))
    expect(await night({ now: () => NIGHT_3 })).toBe(1)
    expect(status()).toMatchObject({ seen: ['repos/y', 'repos/z', 'repos/x'], gone: [], asked })
    expect(noticed()).toEqual([])
    // And one that is really gone by the time the place can be listed again is told then.
    refused.clear()
    rmSync(join(dir, 'pc', 'code', 'y'), { recursive: true })
    await night({ now: () => NIGHT_3 })
    expect(status().gone).toEqual(['repos/y'])
    expect(noticed()).toHaveLength(1)
  })

  it('tells of a database that is far smaller, and the night is good', async () => {
    const file = database('app.db', 'one')
    const db = new Database(file)
    db.exec(`INSERT INTO notes VALUES ('${'x'.repeat(100_000)}')`)
    db.close()
    configure([{ name: 'live', databases: [file] }])
    expect(await night()).toBe(0)
    rmSync(file)
    database('app.db', 'reset')
    expect(await night({ now: () => NIGHT_2 })).toBe(0)
    expect(atNas('live')).toEqual(['app.db', 'app.db.larger'])
    expect(noticed()).toEqual([['backup-noticed-20261230', 'The backup noticed a change', 'live: the database app.db is far smaller than at the last backup. The larger copy is kept beside it in the backup as app.db.larger.']])
    expect(await night({ now: () => NIGHT_2 })).toBe(0)
    expect(noticed()).toHaveLength(1)
  })

  it('writes a line in the log when that notice cannot be kept', async () => {
    await repos('x', 'y')
    writeFileSync(noticesDir(home), 'a file where the folder should be')
    rmSync(join(dir, 'pc', 'code', 'y'), { recursive: true })
    lines = []
    expect(await night({ now: () => NIGHT_2 })).toBe(0)
    expect(lines.filter(l => l.startsWith('the notice about what has changed could not be kept ('))).toHaveLength(1)
    expect(lines.join('\n')).not.toContain(basename(dir))
  })
})

describe('the target', () => {
  const refusals = async (over: Partial<RunDeps>, why: string): Promise<void> => {
    expect(await night(over)).toBe(1)
    expect(mirrored).toEqual([])
    expect(ends()).toEqual([['a', 'failed', why], ['live', 'failed', why]])
    expect(status().ok).toBe(false)
    expect(existsSync(join(home, 'backup', '.cynco-backup-work'))).toBe(false)
  }
  beforeEach(() => {
    fill(join(dir, 'pc', 'a'), 1)
    configure([src('a'), { name: 'live', databases: [database('app.db', 'one')] }])
  })

  it('is refused without its marker file', async () => {
    rmSync(join(nas, '.cynco-backup-target'))
    await refusals({}, 'the backup folder cannot be reached, or is not the folder expected')
    expect(readdirSync(nas)).toEqual([])
  })

  it('is refused when it is nearly full, and taken at exactly the minimum', async () => {
    await refusals({ freeBytes: () => 50 * GIB - 1 }, 'the backup folder is nearly full')
    expect(await night({ freeBytes: () => 50 * GIB })).toBe(0)
  })

  it('is taken with a note when its free space cannot be read', async () => {
    expect(await night({ freeBytes: () => null })).toBe(0)
    expect(status()).toMatchObject({ ok: true, notes: ['the free space of the backup folder could not be read'] })
  })

  // F356. What the runtimes answered for the real share at go-live (2026-12-29), which had 7,051 GiB free in blocks
  // of 1 KiB: the system call behind statfs counts blocks in 32 bits, Bun's plain numbers gave -1 for a count it
  // could not hold, and the night would have refused every source as "nearly full". The big-number form gave the
  // most such a count holds, 4 TiB less one block.
  it('a free-block count the system could not hold is "not known", never "full" (F356)', () => {
    expect(freeFrom({ bsize: 1024, bavail: -1 })).toBeNull()
    expect(freeFrom({ bsize: 1024n, bavail: -1n })).toBeNull()
    expect(freeFrom({ bsize: 0n, bavail: 5n })).toBeNull()
    expect(freeFrom({ bsize: 4096, bavail: Number.NaN })).toBeNull()
  })

  it('a share with more free blocks than the count holds reads as the most it holds, which is plenty (F356)', () => {
    expect(freeFrom({ bsize: 1024n, bavail: 4294967295n })).toBe(4294967295 * 1024)
    expect(4294967295 * 1024).toBeGreaterThan(50 * GIB)
  })

  it('a folder that is nearly full reads as it is, in either form of the answer', () => {
    expect(freeFrom({ bsize: 4096n, bavail: 1000n })).toBe(4_096_000)
    expect(freeFrom({ bsize: 4096, bavail: 1000 })).toBe(4_096_000)
    expect(freeFrom({ bsize: 4096n, bavail: 0n })).toBe(0)
  })

  it('the program asks the system in the form that holds the count (F356)', () => {
    // No test can ask a share of several terabytes; the dry run on the real one is where this was seen.
    const source = readFileSync(fileURLToPath(new URL('../../backup/run.ts', import.meta.url)), 'utf8')
    expect(source).toContain('freeFrom(statfsSync(target, { bigint: true }))')
  })
})

describe('a link at the target is never written or purged through', () => {
  const HOLDS = 'its copy in the backup holds a link, and the backup writes through none'
  const canary = () => readFileSync(join(dir, 'outside', 'canary.txt'), 'utf8')
  /** A link at `at` to a folder outside the backup that holds a file nothing may touch. */
  function wayOut(at: string): void {
    mkdirSync(dirname(at), { recursive: true })
    symlinkSync(join(dir, 'outside'), at, process.platform === 'win32' ? 'junction' : 'dir')
    links.push(at)
  }
  beforeEach(() => {
    mkdirSync(join(dir, 'outside'))
    writeFileSync(join(dir, 'outside', 'canary.txt'), 'still here')
    fill(join(dir, 'pc', 'a'), 2)
    fill(join(dir, 'pc', 'b'), 1)
  })

  it('not through one inside a source\'s copy, and the other sources are copied', async () => {
    configure([src('a'), src('b')])
    wayOut(join(nas, 'a', 'sub', 'way-out'))
    expect(await night()).toBe(1)
    expect(ends()).toEqual([['a', 'failed', HOLDS], ['b', 'copied', undefined]])
    expect(mirrored).toEqual(['b'])
    expect(canary()).toBe('still here')
  })

  it('not through one whose name the source leaves out', async () => {
    configure([src('a')])
    wayOut(join(nas, 'a', 'node_modules'))
    expect(await night()).toBe(1)
    expect(ends()).toEqual([['a', 'failed', HOLDS]])
    expect(mirrored).toEqual([])
  })

  it('not through one that stands where a source\'s copy belongs', async () => {
    configure([src('a')])
    wayOut(join(nas, 'a'))
    expect(await night()).toBe(1)
    expect(ends()).toEqual([['a', 'failed', HOLDS]])
    expect(mirrored).toEqual([])
    expect(canary()).toBe('still here')
    expect(readdirSync(join(dir, 'outside'))).toEqual(['canary.txt'])
  })

  it('not through one between the backup folder and the copy', async () => {
    fill(join(dir, 'pc', 'code', 'x', '.git'), 1)
    configure([{ name: 'repos', reposUnder: join(dir, 'pc', 'code') }])
    wayOut(join(nas, 'repos'))
    expect(await night()).toBe(1)
    expect(ends()).toEqual([['repos/x', 'failed', HOLDS]])
    expect(mirrored).toEqual([])
    expect(readdirSync(join(dir, 'outside'))).toEqual(['canary.txt'])
  })

  it('and not when the backup folder is one itself', async () => {
    writeFileSync(join(dir, 'outside', '.cynco-backup-target'), '')
    wayOut(join(dir, 'linked-nas'))
    configure([src('a'), src('b')], { target: join(dir, 'linked-nas') })
    expect(await night()).toBe(1)
    expect(ends()).toEqual([['a', 'failed', 'the backup folder is a link'], ['b', 'failed', 'the backup folder is a link']])
    expect(mirrored).toEqual([])
    expect(readdirSync(join(dir, 'outside')).sort()).toEqual(['.cynco-backup-target', 'canary.txt'])
  })

  it('and a copy whose folders cannot be listed is not written over unseen', async () => {
    configure([src('a')])
    expect(await night()).toBe(0)
    mirrored = []
    mkdirSync(join(nas, 'a', 'closed'))
    refused.add(join(nas, 'a', 'closed'))
    expect(await night()).toBe(1)
    expect(ends()).toEqual([['a', 'failed', 'its copy in the backup could not be listed']])
    expect(mirrored).toEqual([])
  })
})

describe('databases', () => {
  it('are saved first and arrive as one folder', async () => {
    configure([{ name: 'live', databases: [database('app.db', 'one'), database('other.db', 'two')] }])
    expect(await night()).toBe(0)
    expect(atNas('live')).toEqual(['app.db', 'other.db'])
    expect(wordIn(join(nas, 'live', 'app.db'))).toEqual([{ word: 'one' }])
    expect(status().goodFiles).toEqual({ live: 2 })
  })

  it('are trouble when one cannot be saved, and the other still arrives beside the earlier copy', async () => {
    const app = database('app.db', 'one')
    configure([{ name: 'live', databases: [app, database('other.db', 'two')] }])
    expect(await night()).toBe(0)
    rmSync(app)
    const other = new Database(join(dir, 'pc', 'other.db'))
    other.exec("UPDATE notes SET word = 'later'")
    other.close()
    expect(await night()).toBe(1)
    expect(ends()).toEqual([['live', 'failed', '1 database could not be saved (app.db)']])
    expect(status()).toMatchObject({ lastGoodAt: NIGHT_1.toISOString(), goodFiles: { live: 2 } })
    expect(wordIn(join(nas, 'live', 'other.db'))).toEqual([{ word: 'later' }])
    expect(wordIn(join(nas, 'live', 'app.db'))).toEqual([{ word: 'one' }])
  })

  it('are not a last good copy when one could not be saved', async () => {
    configure([{ name: 'live', databases: [database('app.db', 'one'), join(dir, 'pc', 'none.db')] }])
    expect(await night()).toBe(1)
    expect(atNas('live')).toEqual(['app.db'])
    expect(status().goodFiles).toEqual({})
  })

  it('are named when none could be saved', async () => {
    configure([{ name: 'live', databases: [join(dir, 'pc', 'x.db'), join(dir, 'pc', 'y.db')] }])
    expect(await night()).toBe(1)
    expect(mirrored).toEqual([])
    expect(ends()).toEqual([['live', 'failed', '2 databases could not be saved (x.db, y.db)']])
  })
})

describe('the settings file', () => {
  it('missing: 2, and no status', async () => {
    expect(await night()).toBe(2)
    expect(lines).toEqual(['no backup is set up: there is no settings file'])
    expect(readdirSync(home)).toEqual([])
  })

  it('malformed: 2, and the earlier status as it was', async () => {
    fill(join(dir, 'pc', 'a'), 1)
    configure([src('a')])
    await night()
    const before = readFileSync(join(home, 'backup', 'status.json'), 'utf8')
    lines = []
    writeFileSync(join(home, 'backup', 'config.json'), '{ half')
    expect(await night({ now: () => NIGHT_2 })).toBe(2)
    expect(lines).toEqual(['the settings cannot be used: the settings file is not valid JSON'])
    expect(readFileSync(join(home, 'backup', 'status.json'), 'utf8')).toBe(before)
    expect(existsSync(lock())).toBe(false)
  })

  it('with the target inside a source: 2, and nothing is copied', async () => {
    fill(join(dir, 'pc', 'a'), 1)
    configure([{ name: 'all', path: dir }])
    expect(await night()).toBe(2)
    // The paths are for the log; the owner's side reads the status, which holds none.
    expect(lines).toEqual([
      `the settings cannot be used: the target ${nas} is inside source all (${dir})`,
      'Backup 2026-12-29 03:12: nothing was copied. Problems: the backup folder lies inside a folder that is to be copied, or the other way round.',
    ])
    expect(mirrored).toEqual([])
    expect(status()).toMatchObject({ ok: false, sources: [], problems: ['the backup folder lies inside a folder that is to be copied, or the other way round'] })
    expect(readFileSync(join(home, 'backup', 'status.json'), 'utf8')).not.toContain(basename(dir))
    expect(existsSync(lock())).toBe(false)
  })

  it('with such an overlap after good nights: 2, and what they knew is kept', async () => {
    fill(join(dir, 'pc', 'a'), 3)
    configure([src('a')])
    expect(await night()).toBe(0)
    configure([src('a'), { name: 'all', path: dir }])
    expect(await night({ now: () => NIGHT_2 })).toBe(2)
    expect(status()).toMatchObject({ ok: false, lastGoodAt: NIGHT_1.toISOString(), goodFiles: { a: 3 }, seen: ['a'], gone: [] })
  })

  it.runIf(process.platform === 'win32')('with a path of another system, on Windows: 2, and robocopy never sees it as a switch', async () => {
    fill(join(dir, 'pc', 'a'), 1)
    for (const [sources, over] of [[[src('a')], { target: '/PURGE' }], [[src('a'), { name: 'b', path: '/MOV' }], {}], [[{ name: 'live', databases: ['/tmp/a.db'] }], {}]] as const) {
      configure([...sources], over)
      lines = []
      expect(await night()).toBe(2)
      expect(lines).toEqual(['the settings cannot be used: the settings name a path that is not a drive or a share'])
    }
    expect(mirrored).toEqual([])
    expect(readStatus(home)).toBeNull()
  })
})

describe('the lock', () => {
  const held = (pid: number, at: Date): void => writeFileSync(lock(), JSON.stringify({ pid, at: at.toISOString() }))
  beforeEach(() => {
    fill(join(dir, 'pc', 'a'), 1)
    configure([src('a')])
  })

  it('of a running backup ends this one at once', async () => {
    held(4711, new Date(2026, 11, 28, 15, 13))
    const before = readFileSync(lock(), 'utf8')
    expect(await night({ isAlive: pid => pid === 4711 })).toBe(0)
    expect(lines).toEqual(['a backup is already running'])
    expect(mirrored).toEqual([])
    expect(readStatus(home)).toBeNull()
    expect(readFileSync(lock(), 'utf8')).toBe(before)
  })

  it('is seen as live with the look at real processes too', async () => {
    held(process.pid, NIGHT_1)
    expect(await night()).toBe(0)
    expect(mirrored).toEqual([])
  })

  it('of a process that is gone is replaced', async () => {
    held(4711, NIGHT_1)
    expect(await night({ isAlive: () => false })).toBe(0)
    expect(lines).toContain('the lock of an earlier backup was left behind; it is replaced')
    expect(mirrored).toEqual(['a'])
    expect(existsSync(lock())).toBe(false)
  })

  it('that is twelve hours old is replaced, whatever its number is now', async () => {
    held(4711, new Date(2026, 11, 28, 15, 12))
    expect(await night({ isAlive: () => true })).toBe(0)
    expect(mirrored).toEqual(['a'])
  })

  it('that cannot be read is replaced', async () => {
    writeFileSync(lock(), '')
    expect(await night({ isAlive: () => true })).toBe(0)
    expect(mirrored).toEqual(['a'])
  })

  it('that another backup has taken over meanwhile is left to it', async () => {
    const theirs = '{"pid":4711,"at":"2026-12-29T15:13:00.000Z"}'
    expect(await night({ mirror: async (job, opts) => { writeFileSync(lock(), theirs); return standIn(job, opts) } })).toBe(0)
    expect(readFileSync(lock(), 'utf8')).toBe(theirs)
  })

  it('that another backup replaced while this one was looking at it is left to that one', async () => {
    const theirs = JSON.stringify({ pid: 4712, at: NIGHT_1.toISOString() })
    held(4711, NIGHT_1)
    const isAlive = (pid: number): boolean => {
      if (pid === 4711) writeFileSync(lock(), theirs)
      return pid === 4712
    }
    expect(await night({ isAlive })).toBe(0)
    expect(lines).toContain('a backup is already running')
    expect(mirrored).toEqual([])
    expect(readFileSync(lock(), 'utf8')).toBe(theirs)
    expect(readdirSync(join(home, 'backup')).sort()).toEqual(['config.json', 'running.lock'])
  })

  it('that is gone again by the time it is to be replaced is simply taken', async () => {
    held(4711, NIGHT_1)
    expect(await night({ isAlive: () => { rmSync(lock()); return false } })).toBe(0)
    expect(mirrored).toEqual(['a'])
    expect(readdirSync(join(home, 'backup')).sort()).toEqual(['config.json', 'status.json'])
  })

  it('holds this process while a backup runs', async () => {
    let during = ''
    expect(await night({ mirror: async (job, opts) => { during = readFileSync(lock(), 'utf8'); return standIn(job, opts) } })).toBe(0)
    expect(JSON.parse(during)).toEqual({ pid: process.pid, at: NIGHT_1.toISOString() })
  })
})

describe('the PC is held awake', () => {
  let held: string[] = []
  const hold = () => { held.push('held'); return () => { held.push('released') } }
  beforeEach(() => {
    held = []
    fill(join(dir, 'pc', 'a'), 1)
    configure([src('a')])
  })

  it('once for a whole night, good or bad, and let go at its end', async () => {
    const during: string[][] = []
    expect(await night({ hold, mirror: async (job, opts) => { during.push([...held]); return standIn(job, opts) } })).toBe(0)
    expect(during).toEqual([['held']])
    expect(held).toEqual(['held', 'released'])
    held = []
    expect(await night({ hold, mirror: async () => ({ ok: false, changed: null, why: 'no' }) })).toBe(1)
    expect(held).toEqual(['held', 'released'])
  })

  it('and let go by a night that throws', async () => {
    mkdirSync(join(home, 'backup', 'status.json'))
    let threw = false
    await night({ hold }).catch(() => { threw = true })
    expect(threw).toBe(true)
    expect(held).toEqual(['held', 'released'])
    expect(existsSync(lock())).toBe(false)
  })

  it('but not for --plan, and not when a backup is running already', async () => {
    expect(await night({ hold, planOnly: true })).toBe(0)
    writeFileSync(lock(), JSON.stringify({ pid: 4711, at: NIGHT_1.toISOString() }))
    expect(await night({ hold, isAlive: () => true })).toBe(0)
    expect(held).toEqual([])
  })

  it('and a hold that fails costs the night nothing', async () => {
    expect(await night({ hold: () => { throw Object.assign(new Error('no'), { code: 'EPERM' }) } })).toBe(0)
    expect(lines).toContain('the PC could not be kept awake for the backup (EPERM)')
    expect(mirrored).toEqual(['a'])
  })
})

describe('--plan', () => {
  it('says what a night would do, and does none of it', async () => {
    fill(join(dir, 'pc', 'a'), 3)
    const db = database('app.db', 'one')
    configure([src('a'), src('b'), { name: 'live', databases: [db, join(dir, 'pc', 'none.db')] }, { name: 'repos', reposUnder: join(dir, 'nowhere') }])
    expect(await night({ planOnly: true })).toBe(0)
    expect(lines).toEqual([
      'the target can be used',
      `a: ${join(dir, 'pc', 'a')} -> ${join(nas, 'a')}: 3 files, would be copied`,
      `b: ${join(dir, 'pc', 'b')} -> ${join(nas, 'b')}: 0 files, would not be copied (missing)`,
      `live: 2 databases, 1 of them found -> ${join(nas, 'live')}`,
      'problem: repos: its folder could not be listed (ENOENT)',
    ])
    expect(mirrored).toEqual([])
    expect(readdirSync(nas)).toEqual(['.cynco-backup-target'])
    expect(readdirSync(join(home, 'backup'))).toEqual(['config.json'])
  })

  it('names the links it does not look into', async () => {
    fill(join(dir, 'pc', 'code', 'x', '.git'), 1)
    fill(join(dir, 'outside', '.git'), 1)
    for (const name of ['l1', 'l2']) {
      symlinkSync(join(dir, 'outside'), join(dir, 'pc', 'code', name), process.platform === 'win32' ? 'junction' : 'dir')
      links.push(join(dir, 'pc', 'code', name))
    }
    configure([{ name: 'repos', reposUnder: join(dir, 'pc', 'code') }])
    expect(await night({ planOnly: true })).toBe(0)
    expect(lines.slice(2)).toEqual(['not looked into, a link: repos/l1', 'not looked into, a link: repos/l2'])
    expect(await night()).toBe(0)
    expect(status()).toMatchObject({ ok: true, notes: ['repos: 2 folders are links and are not looked into'], seen: ['repos/x'] })
  })

  it('says a target that cannot be used, and goes on', async () => {
    fill(join(dir, 'pc', 'a'), 3)
    configure([src('a')])
    expect(await night({ planOnly: true, freeBytes: () => 0 })).toBe(0)
    expect(lines[0]).toBe('the target cannot be used: the backup folder is nearly full')
    expect(lines).toHaveLength(2)
  })

  it('says what the accepted sources change, and a name that is none', async () => {
    fill(join(dir, 'pc', 'a'), 30)
    configure([src('a')])
    await night()
    refill(join(dir, 'pc', 'a'), 5)
    lines = []
    await night({ planOnly: true })
    expect(lines[1]).toContain(': 5 files, would not be copied (shrank)')
    lines = []
    await night({ planOnly: true, accept: ['a', 'typo'] })
    expect(lines).toContain('no source is named typo, so accepting it changes nothing')
    expect(lines.find(l => l.startsWith('a: '))).toContain(': 5 files, would be copied')
  })

  it('answers 2 for settings that cannot be used', async () => {
    expect(await night({ planOnly: true })).toBe(2)
  })
})

describe.runIf(process.platform === 'win32')('with the real robocopy', () => {
  const RUN = fileURLToPath(new URL('../../backup/run.ts', import.meta.url))

  /** One folder of three files beside a link and an excluded folder, and one database. */
  function pc(): void {
    fill(join(dir, 'pc', 'a'), 2)
    fill(join(dir, 'pc', 'a', 'sub'), 1)
    fill(join(dir, 'pc', 'a', 'node_modules'), 5)
    fill(join(dir, 'outside'), 4)
    symlinkSync(join(dir, 'outside'), join(dir, 'pc', 'a', 'way-out'), 'junction')
    links.push(join(dir, 'pc', 'a', 'way-out'))
    configure([src('a'), { name: 'live', databases: [database('app.db', 'one')] }, { name: 'cynco', path: home }], { minFreeGB: 0 })
  }
  function arrived(): void {
    expect(atNas('a')).toEqual(['f0.txt', 'f1.txt', 'sub'])
    expect(atNas('live')).toEqual(['app.db'])
    expect(wordIn(join(nas, 'live', 'app.db'))).toEqual([{ word: 'one' }])
    // The CynCo home is a source itself: its work folder, with robocopy's open log, stays at home.
    expect(atNas('cynco', 'backup')).toEqual(['config.json', 'running.lock'])
  }

  it('runs a whole night', async () => {
    pc()
    expect(await night({ mirror: realMirror })).toBe(0)
    arrived()
    expect(status().sources).toEqual([
      { name: 'a', outcome: 'copied', files: 3, changed: 3, ms: 0 },
      { name: 'cynco', outcome: 'copied', files: 2, changed: 2, ms: 0 },
      { name: 'live', outcome: 'copied', files: 1, changed: 1, ms: 0 },
    ])
    // What a copy that was cut half-way leaves in the staging folder does not go along.
    writeFileSync(join(home, 'backup', '.cynco-backup-work', 'staging', 'live', 'old.db.partial'), 'half')
    expect(await night({ mirror: realMirror })).toBe(0)
    expect(status().sources[0]).toEqual({ name: 'a', outcome: 'copied', files: 3, changed: 0, ms: 0 })
    expect(atNas('live')).toEqual(['app.db'])
  }, 30_000)

  // The scheduled task runs it under Bun, where the exit code, the process tree and SQLite are Bun's own.
  // Its home is this test's temp folder.
  it('runs a whole night as its own program, under Bun', () => {
    const bun = spawnSync('bun', ['--print', 'process.execPath'], { encoding: 'utf-8', shell: true, windowsHide: true, timeout: 15_000 }).stdout.trim()
    const start = (...args: string[]) => {
      const r = spawnSync(bun, ['--no-install', RUN, ...args], { cwd: dir, encoding: 'utf-8', windowsHide: true, timeout: 60_000, env: { ...process.env, CYNCO_HOME: home } })
      return { code: r.status, out: r.stdout + r.stderr }
    }
    expect(start('--accept')).toEqual({ code: 2, out: 'usage: bun --no-install engine/backup/run.ts [--plan] [--accept <source name>]...\n' })
    expect(start('--what').code).toBe(2)
    expect(start()).toEqual({ code: 2, out: '[backup] no backup is set up: there is no settings file\n' })
    pc()
    const plan = start('--plan')
    expect(plan.code).toBe(0)
    expect(readdirSync(nas)).toEqual(['.cynco-backup-target'])
    const real = start()
    // The helper that keeps the PC awake was started, and let go before the program ended.
    expect(real.out).toMatch(/\[backup\] \[power\] holding the PC awake \(helper pid \d+\)/)
    expect(real.out).toContain('[backup] [power] released the PC (nothing open)')
    expect(real.out).toContain(': 6 files changed, none failed.')
    expect(real.out).not.toContain(basename(dir))
    expect(real.code).toBe(0)
    arrived()
    expect(status()).toMatchObject({ ok: true, goodFiles: { a: 3, cynco: 2, live: 1 } })
  }, 90_000)
})
