import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { BackupConfig, SourceSpec } from '../../backup/plan.js'
import { countFiles, expandSources } from '../../backup/walk.js'
import { removeLinkEntry } from '../helpers/linkEntry.js'

let dir = ''
let links: string[] = []

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cynco-backup-')) })
afterEach(() => {
  // Links first, as entries: the recursive clean-up must never find one to walk through.
  for (const at of links) removeLinkEntry(at)
  links = []
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

function file(...parts: string[]): void {
  const at = join(dir, ...parts)
  mkdirSync(dirname(at), { recursive: true })
  writeFileSync(at, 'x')
}
function link(target: string, at: string): void {
  mkdirSync(dirname(at), { recursive: true })
  symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')
  links.push(at)
}
const config = (...sources: SourceSpec[]): BackupConfig => ({ target: join(dir, 'nas'), marker: 'm', minFreeGB: 50, sources })
const shape = (c: BackupConfig) => expandSources(c).jobs.map(j => ({ name: j.name, from: j.from, to: j.to }))

describe('countFiles', () => {
  it('counts the files of every level', () => {
    file('src', 'a.txt')
    file('src', 'one', 'b.txt')
    file('src', 'one', 'two', 'c.txt')
    mkdirSync(join(dir, 'src', 'hollow'))
    expect(countFiles(join(dir, 'src'), [])).toEqual({ exists: true, files: 3 })
  })

  it('leaves out an excluded folder name at any depth and in any case, but not a file of that name', () => {
    file('src', 'a.txt')
    file('src', 'cache', 'b.txt')
    file('src', 'one', 'Cache', 'deep', 'c.txt')
    file('src', 'two', 'cache')
    expect(countFiles(join(dir, 'src'), ['cache'])).toEqual({ exists: true, files: 2 })
  })

  it('does not enter a link that leads out, and says that it met one', () => {
    file('outside', 'canary-1.txt')
    file('outside', 'canary-2.txt')
    file('src', 'one', 'a.txt')
    link(join(dir, 'outside'), join(dir, 'src', 'one', 'way-out'))
    expect(countFiles(join(dir, 'src'), [])).toEqual({ exists: true, files: 1, links: 1 })
    link(join(dir, 'outside'), join(dir, 'src', 'cache'))
    expect(countFiles(join(dir, 'src'), ['cache'])).toEqual({ exists: true, files: 1, links: 2 })
  })

  it('answers that a missing root, or a root that is itself a link, is not there', () => {
    file('outside', 'canary.txt')
    link(join(dir, 'outside'), join(dir, 'src'))
    expect(countFiles(join(dir, 'gone'), [])).toEqual({ exists: false, files: 0 })
    expect(countFiles(join(dir, 'src'), [])).toEqual({ exists: false, files: 0 })
  })

  it('says how many of the files are in git\'s own store, at any depth', () => {
    mkdirSync(join(dir, 'src', '.git', 'objects', 'ab'), { recursive: true })
    mkdirSync(join(dir, 'src', 'sub', '.git'), { recursive: true })
    writeFileSync(join(dir, 'src', 'mine.txt'), 'x')
    writeFileSync(join(dir, 'src', '.git', 'HEAD'), 'x')
    writeFileSync(join(dir, 'src', '.git', 'objects', 'ab', 'cd'), 'x')
    writeFileSync(join(dir, 'src', 'sub', 'also-mine.txt'), 'x')
    writeFileSync(join(dir, 'src', 'sub', '.git', 'HEAD'), 'x')
    // A file that is merely called .git (a worktree's pointer) is the owner's side.
    mkdirSync(join(dir, 'src', 'tree'))
    writeFileSync(join(dir, 'src', 'tree', '.git'), 'gitdir: elsewhere')
    expect(countFiles(join(dir, 'src'), [])).toEqual({ exists: true, files: 6, inGit: 3 })
  })

  it('answers that an empty root is there, with no files', () => {
    mkdirSync(join(dir, 'src'))
    expect(countFiles(join(dir, 'src'), [])).toEqual({ exists: true, files: 0 })
  })
})

describe('expandSources', () => {
  it('makes one job of a path, there or not, with its exclusions', () => {
    const r = expandSources(config({ name: 'data', path: join(dir, 'data'), excludeDirs: ['cache'], excludeFiles: ['*.tmp'] }))
    expect(r.jobs).toHaveLength(1)
    expect(r.jobs[0]).toMatchObject({ name: 'data', from: join(dir, 'data'), to: join(dir, 'nas', 'data'), excludeFiles: ['*.tmp'] })
    expect(r.jobs[0]!.excludeDirs).toContain('cache')
    expect(r.jobs[0]!.excludeDirs).toContain('node_modules')
    expect(r.databases).toEqual([])
    expect(r.notes).toEqual([])
  })

  it('says so when a path is a link', () => {
    mkdirSync(join(dir, 'outside'))
    link(join(dir, 'outside'), join(dir, 'data'))
    const r = expandSources(config({ name: 'data', path: join(dir, 'data') }))
    expect(r.jobs).toHaveLength(1)
    expect(r.notes).toHaveLength(1)
    expect(r.notes[0]).toContain('data')
    expect(r.notes[0]).toContain('link')
  })

  it('makes one job of each folder that matches the pattern', () => {
    file('projects', 'beta', 'memory', 'b.md')
    file('projects', 'alpha', 'memory', 'a.md')
    file('projects', 'gamma', 'other', 'c.md')
    file('projects', 'delta', 'memory')
    file('projects', 'loose.md')
    expect(shape(config({ name: 'notes', each: join(dir, 'projects', '*', 'memory') }))).toEqual([
      { name: 'notes/alpha', from: join(dir, 'projects', 'alpha', 'memory'), to: join(dir, 'nas', 'notes', 'alpha') },
      { name: 'notes/beta', from: join(dir, 'projects', 'beta', 'memory'), to: join(dir, 'nas', 'notes', 'beta') },
    ])
  })

  it('takes a pattern that ends in the star', () => {
    file('projects', 'alpha', 'a.md')
    file('projects', 'loose.md')
    expect(shape(config({ name: 'notes', each: join(dir, 'projects', '*') }))).toEqual([
      { name: 'notes/alpha', from: join(dir, 'projects', 'alpha'), to: join(dir, 'nas', 'notes', 'alpha') },
    ])
  })

  it('does not match a pattern through a link, neither at the star nor after it', () => {
    file('outside', 'memory', 'canary.md')
    file('projects', 'alpha', 'memory', 'a.md')
    mkdirSync(join(dir, 'projects', 'beta'))
    link(join(dir, 'outside'), join(dir, 'projects', 'linked'))
    link(join(dir, 'outside', 'memory'), join(dir, 'projects', 'beta', 'memory'))
    expect(shape(config({ name: 'notes', each: join(dir, 'projects', '*', 'memory') })).map(j => j.name)).toEqual(['notes/alpha'])
  })

  it('makes one job of each repository that is not skipped', () => {
    file('code', 'app', '.git', 'HEAD')
    file('code', 'plain', 'a.txt')
    file('code', 'scratch', '.git', 'HEAD')
    expect(shape(config({ name: 'repos', reposUnder: join(dir, 'code'), skip: ['scratch'] }))).toEqual([
      { name: 'repos/app', from: join(dir, 'code', 'app'), to: join(dir, 'nas', 'repos', 'app') },
    ])
  })

  it('does not take a repository through a link, and names the links it did not look into', () => {
    file('outside', '.git', 'HEAD')
    file('code', 'app', '.git', 'HEAD')
    file('code', 'plain', 'a.txt')
    link(join(dir, 'outside'), join(dir, 'code', 'linked'))
    link(join(dir, 'outside'), join(dir, 'code', 'scratch'))
    mkdirSync(join(dir, 'projects', 'beta'), { recursive: true })
    file('projects', 'alpha', 'memory', 'a.md')
    link(join(dir, 'outside'), join(dir, 'projects', 'beta', 'memory'))
    const r = expandSources(config(
      { name: 'repos', reposUnder: join(dir, 'code'), skip: ['scratch'] },
      { name: 'notes', each: join(dir, 'projects', '*', 'memory') },
    ))
    expect(r.jobs.map(j => j.name)).toEqual(['repos/app', 'notes/alpha'])
    expect(r.links).toEqual(['repos/linked', 'notes/beta'])
    expect(r.noRepo).toEqual(['repos/plain'])
    expect(r.notes).toEqual([])
  })

  it('notes a root that cannot be listed, without its path, and goes on with the others', () => {
    const r = expandSources(config(
      { name: 'repos', reposUnder: join(dir, 'gone') },
      { name: 'notes', each: join(dir, 'gone', '*', 'memory') },
      { name: 'data', path: join(dir, 'data') },
    ))
    expect(r.jobs.map(j => j.name)).toEqual(['data'])
    expect(r.notes).toHaveLength(2)
    expect(r.notes[0]).toContain('repos')
    expect(r.notes[1]).toContain('notes')
    expect(r.notes.join('\n')).not.toContain(dir)
    expect(r.unlisted).toEqual(['repos', 'notes'])
  })

  it('notes a source that found nothing', () => {
    mkdirSync(join(dir, 'code'))
    const r = expandSources(config({ name: 'repos', reposUnder: join(dir, 'code') }))
    expect(r.jobs).toEqual([])
    expect(r.notes).toHaveLength(1)
    expect(r.notes[0]).toContain('repos')
  })

  it('hands the databases through under their name', () => {
    const files = [join(dir, 'a.db'), join(dir, 'b.db')]
    expect(expandSources(config({ name: 'live', databases: files }))).toEqual({ jobs: [], databases: [{ name: 'live', files }], notes: [], links: [], unlisted: [], noRepo: [] })
  })
})
