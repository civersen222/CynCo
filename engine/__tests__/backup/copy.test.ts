import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MIRROR_CAP_MS, mirror } from '../../backup/copy.js'
import type { CopyJob } from '../../backup/plan.js'
import { removeLinkEntry } from '../helpers/linkEntry.js'

/** With a `report`, a program that exits with 1 is started in robocopy's place, once, after the report (an empty one: none) is put where robocopy's belongs. */
const standIn = vi.hoisted(() => ({ report: null as string | null }))
vi.mock('node:child_process', async original => {
  const real = await original<typeof import('node:child_process')>()
  const { writeFileSync: write } = await import('node:fs')
  return {
    ...real,
    execFile: (file: string, args: string[], ...rest: unknown[]) => {
      const start = real.execFile as unknown as (...a: unknown[]) => unknown
      if (standIn.report === null) return start(file, args, ...rest)
      if (standIn.report !== '') write(args.find(a => a.startsWith('/UNILOG:'))!.slice('/UNILOG:'.length), standIn.report, 'utf16le')
      standIn.report = null
      return start('cmd.exe', ['/d', '/c', 'exit 1'], ...rest)
    },
  }
})

const SLOW = 30_000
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
const job = (over: Partial<CopyJob> = {}): CopyJob =>
  ({ name: 'src', from: join(dir, 'src'), to: join(dir, 'nas', 'src'), excludeDirs: [], excludeFiles: [], ...over })
/** In a folder that does not exist yet: the copier makes it. */
const logFile = () => join(dir, 'work', 'logs', 'src.log')

describe('the copier in the containment table', () => {
  it('is one process start, classed not-contained', () => {
    const guard = readFileSync(fileURLToPath(new URL('../guards/containmentWiring.test.ts', import.meta.url)), 'utf8')
    expect(guard).toMatch(/^ {2}'engine\/backup\/copy\.ts': \{ count: 1, class: 'not-contained', reason: '.{20,}' \},\r?$/m)
  })

  it('has a cap of six hours', () => {
    expect(MIRROR_CAP_MS).toBe(21_600_000)
  })
})

describe.runIf(process.platform === 'win32')('mirror, with the real robocopy', () => {
  it('copies a tree, then nothing, then repeats a deletion', async () => {
    file('src', 'a.txt')
    file('src', 'one', 'b.txt')
    file('src', 'one', 'two', 'c.txt')
    expect(await mirror(job(), { logFile: logFile() })).toEqual({ ok: true, changed: 3 })
    expect(readdirSync(join(dir, 'nas', 'src', 'one')).sort()).toEqual(['b.txt', 'two'])
    expect(existsSync(join(dir, 'nas', 'src', 'one', 'two', 'c.txt'))).toBe(true)

    expect(await mirror(job(), { logFile: logFile() })).toEqual({ ok: true, changed: 0 })

    rmSync(join(dir, 'src', 'one', 'b.txt'))
    expect(await mirror(job(), { logFile: logFile() })).toEqual({ ok: true, changed: 1 })
    expect(readdirSync(join(dir, 'nas', 'src', 'one'))).toEqual(['two'])
    expect(readdirSync(join(dir, 'src')).sort()).toEqual(['a.txt', 'one'])
  }, SLOW)

  it('makes the folders above a target two levels down', async () => {
    file('src', 'a.txt')
    expect(await mirror(job({ name: 'repos/x', to: join(dir, 'nas', 'repos', 'x') }), { logFile: logFile() })).toEqual({ ok: true, changed: 1 })
    expect(readdirSync(join(dir, 'nas', 'repos', 'x'))).toEqual(['a.txt'])
  }, SLOW)

  it('does not follow a junction inside the source', async () => {
    file('src', 'a.txt')
    file('outside', 'canary.txt')
    symlinkSync(join(dir, 'outside'), join(dir, 'src', 'way-out'), 'junction')
    links.push(join(dir, 'src', 'way-out'))
    expect(await mirror(job(), { logFile: logFile() })).toEqual({ ok: true, changed: 1 })
    expect(existsSync(join(dir, 'nas', 'src', 'way-out', 'canary.txt'))).toBe(false)
    expect(readdirSync(join(dir, 'nas', 'src'))).toEqual(['a.txt'])
    expect(readdirSync(join(dir, 'outside'))).toEqual(['canary.txt'])
  }, SLOW)

  it('leaves out an excluded folder and an excluded file', async () => {
    file('src', 'a.txt')
    file('src', 'half.partial')
    file('src', 'one', 'node_modules', 'b.txt')
    expect(await mirror(job({ excludeDirs: ['node_modules'], excludeFiles: ['*.partial'] }), { logFile: logFile() })).toMatchObject({ ok: true, changed: 1 })
    expect(readdirSync(join(dir, 'nas', 'src')).sort()).toEqual(['a.txt', 'one'])
    expect(readdirSync(join(dir, 'nas', 'src', 'one'))).toEqual([])
  }, SLOW)

  it('counts 300 removed files, whose names robocopy prints one by one', async () => {
    file('src', 'stays.txt')
    const long = 'n'.repeat(120)
    for (let i = 0; i < 300; i++) file('src', 'many', `${long}-${i}.txt`)
    expect(await mirror(job(), { logFile: logFile() })).toEqual({ ok: true, changed: 301 })
    rmSync(join(dir, 'src', 'many'), { recursive: true })
    expect(await mirror(job(), { logFile: logFile() })).toEqual({ ok: true, changed: 300 })
    expect(readdirSync(join(dir, 'nas', 'src'))).toEqual(['stays.txt'])
  }, SLOW)

  it('says how many files it could not read, and still copies the others', async () => {
    file('src', 'a.txt')
    file('src', 'b.txt')
    file('src', 'closed.txt')
    // Reading its data is denied to everyone (the well-known SID S-1-1-0), as for a file another account keeps to itself.
    const closed = join(dir, 'src', 'closed.txt')
    execFileSync('icacls.exe', [closed, '/deny', '*S-1-1-0:(RD)'], { windowsHide: true })
    try {
      const end = await mirror(job(), { logFile: logFile() })
      expect(end).toEqual({ ok: false, changed: 2, why: '1 file could not be copied: in use, not readable, or gone while it copied' })
      expect(readdirSync(join(dir, 'nas', 'src')).sort()).toEqual(['a.txt', 'b.txt'])
    } finally {
      execFileSync('icacls.exe', [closed, '/remove:d', '*S-1-1-0'], { windowsHide: true })
    }
  }, SLOW)

  it('says a target on a drive that is not there failed, without its path', async () => {
    file('src', 'a.txt')
    const letter = ['Q', 'B', 'J', 'Y'].find(l => !existsSync(`${l}:\\`))
    expect(letter).toBeDefined()
    const end = await mirror(job({ to: `${letter}:\\backup\\src` }), { logFile: logFile() })
    expect(end).toEqual({ ok: false, changed: null, why: 'robocopy stopped on a serious error (exit code 16)' })
  }, SLOW)

  it('does not take the summary of an earlier night for its own', async () => {
    file('src', 'a.txt')
    expect(await mirror(job(), { logFile: logFile() })).toEqual({ ok: true, changed: 1 })
    expect(readFileSync(logFile(), 'utf16le')).toMatch(/:\s+1\s+1\s+0\s+0\s+0\s+0\s/)
    // Ended before it opened its report: the one of the night before must not speak for this one.
    standIn.report = ''
    expect(await mirror(job(), { logFile: logFile() })).toEqual({ ok: false, changed: null, why: 'robocopy ended before it had finished' })
  }, SLOW)

  it('is not a copy when robocopy is ended from outside, which exits with 1 as "files copied" does', async () => {
    file('src', 'a.txt')
    standIn.report = '\uFEFF\r\n\t  *EXTRA File \t\t       1\tC:\\nas\\src\\old.txt\r\n'
    expect(await mirror(job(), { logFile: logFile() })).toEqual({ ok: false, changed: null, why: 'robocopy ended before it had finished' })
    expect(existsSync(join(dir, 'nas'))).toBe(false)
  }, SLOW)

  it('ends at its cap and says so', async () => {
    file('src', 'a.txt')
    expect(await mirror(job(), { logFile: logFile(), capMs: 1 })).toEqual({ ok: false, changed: null, why: 'it was cut at its cap' })
  }, SLOW)

  it('works with a space in the source, the target and the log', async () => {
    file('my source', 'a.txt')
    expect(await mirror(job({ from: join(dir, 'my source') + '\\', to: join(dir, 'my nas', 'src') }), { logFile: join(dir, 'my logs', 'src.log') }))
      .toEqual({ ok: true, changed: 1 })
    expect(readdirSync(join(dir, 'my nas', 'src'))).toEqual(['a.txt'])
    expect(existsSync(join(dir, 'my logs', 'src.log'))).toBe(true)
  }, SLOW)

  it('says so, and throws nothing, when its log folder cannot be made', async () => {
    file('src', 'a.txt')
    file('blocked')
    expect(await mirror(job(), { logFile: join(dir, 'blocked', 'src.log') })).toEqual({ ok: false, changed: null, why: 'its log folder could not be made (EEXIST)' })
    expect(existsSync(join(dir, 'nas'))).toBe(false)
  }, SLOW)
})
