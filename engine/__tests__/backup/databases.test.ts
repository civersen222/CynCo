import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageDatabases } from '../../backup/databases.js'

let dir = ''
let staging = ''
let open: Database[] = []

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cynco-backup-'))
  staging = join(dir, 'staging', 'live')
})
afterEach(() => {
  for (const db of open) db.close()
  open = []
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

/** A WAL database with the given rows, still open: its last rows are in the -wal file only. */
function live(name: string, words: string[]): { file: string; db: Database } {
  const file = join(dir, name)
  const db = new Database(file)
  open.push(db)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('CREATE TABLE notes (word TEXT)')
  for (const w of words) db.prepare('INSERT INTO notes VALUES (?)').run(w)
  return { file, db }
}
function wordsIn(file: string): string[] {
  const db = new Database(file)
  try {
    return (db.query('SELECT word FROM notes ORDER BY rowid').all() as Array<{ word: string }>).map(r => r.word)
  } finally {
    db.close()
  }
}

describe('stageDatabases', () => {
  it('stages a live WAL database so that the copy alone holds the rows', () => {
    const { file } = live('app.db', ['one', 'two'])
    expect(statSync(file + '-wal').size).toBeGreaterThan(0)
    expect(stageDatabases([file], staging)).toEqual({ staged: [join(staging, 'app.db')], failed: [] })
    expect(readdirSync(staging)).toEqual(['app.db'])
    expect(wordsIn(join(staging, 'app.db'))).toEqual(['one', 'two'])
  })

  it('replaces the first copy with the second', () => {
    const { file, db } = live('app.db', ['one'])
    stageDatabases([file], staging)
    db.exec("INSERT INTO notes VALUES ('later')")
    expect(stageDatabases([file], staging).failed).toEqual([])
    expect(readdirSync(staging)).toEqual(['app.db'])
    expect(wordsIn(join(staging, 'app.db'))).toEqual(['one', 'later'])
  })

  it('names a missing file, does not create it, and stages the other', () => {
    const { file } = live('app.db', ['one'])
    const gone = join(dir, 'gone.db')
    const r = stageDatabases([gone, file], staging)
    expect(r.failed).toEqual([{ file: gone, why: 'it is missing' }])
    expect(r.staged).toEqual([join(staging, 'app.db')])
    expect(existsSync(gone)).toBe(false)
  })

  it('names a file that is not a database and keeps its last good copy', () => {
    const file = join(dir, 'app.db')
    const good = new Database(file)
    good.exec('CREATE TABLE notes (word TEXT)')
    good.exec("INSERT INTO notes VALUES ('kept')")
    good.close()
    stageDatabases([file], staging)
    writeFileSync(file, 'this is no database, and it is longer than a header needs to be. '.repeat(20))
    const r = stageDatabases([file], staging)
    expect(r.staged).toEqual([])
    expect(r.failed.map(f => f.file)).toEqual([file])
    expect(r.failed[0]!.why).toContain('not a database')
    expect(readdirSync(staging)).toEqual(['app.db'])
    expect(wordsIn(join(staging, 'app.db'))).toEqual(['kept'])
  })

  it('does not let two databases of one name overwrite each other', () => {
    mkdirSync(join(dir, 'a'))
    mkdirSync(join(dir, 'b'))
    const first = live(join('a', 'project.db'), ['first']).file
    const second = live(join('b', 'project.db'), ['second']).file
    const r = stageDatabases([first, second], staging)
    expect(r.staged).toEqual([join(staging, 'project.db')])
    expect(r.failed.map(f => f.file)).toEqual([second])
    expect(r.failed[0]!.why).toContain('same name')
    expect(wordsIn(join(staging, 'project.db'))).toEqual(['first'])
  })

  it('takes a staging path with an apostrophe in it', () => {
    const { file } = live('app.db', ['one'])
    const odd = join(dir, "the owner's staging")
    expect(stageDatabases([file], odd).failed).toEqual([])
    expect(wordsIn(join(odd, 'app.db'))).toEqual(['one'])
  })

  it('leaves the source as it was', () => {
    const { file } = live('app.db', ['one', 'two'])
    const before = { bytes: readFileSync(file), wal: readFileSync(file + '-wal'), at: statSync(file).mtimeMs }
    expect(stageDatabases([file], staging).failed).toEqual([])
    expect(readFileSync(file).equals(before.bytes)).toBe(true)
    expect(readFileSync(file + '-wal').equals(before.wal)).toBe(true)
    expect(statSync(file).mtimeMs).toBe(before.at)
  })

  it('fails every file when the staging folder cannot be made', () => {
    const { file } = live('app.db', ['one'])
    writeFileSync(join(dir, 'blocked'), 'a file, not a folder')
    const r = stageDatabases([file], join(dir, 'blocked', 'live'))
    expect(r.staged).toEqual([])
    expect(r.failed.map(f => f.file)).toEqual([file])
  })
})
