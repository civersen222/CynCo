import { describe, expect, it } from 'bun:test'
import {
  cleanPath, DEFAULT_EXCLUDED_DIRS, filesChanged, filesFailed, jobFor, mirrorVerdict, overlapFault, parseConfig, robocopyArgs, robocopyOutcome,
} from '../../backup/plan.js'
import type { BackupConfig, CopyJob } from '../../backup/plan.js'

const FULL: BackupConfig = {
  target: '\\\\nas\\backup',
  marker: '.my-marker',
  minFreeGB: 20,
  sources: [
    { name: 'projects', path: 'C:\\data\\projects', excludeDirs: ['cache'], excludeFiles: ['*.tmp'] },
    { name: 'notes', each: 'C:\\data\\notes\\*\\memory' },
    { name: 'repos', reposUnder: 'C:\\data\\code', skip: ['scratch'] },
    { name: 'live-db', databases: ['C:\\data\\app\\app.db'] },
  ],
}

/** The full config with one thing changed, as the text of a settings file. */
const textWith = (change: Record<string, unknown>): string => JSON.stringify({ ...FULL, ...change })
const whyOf = (text: string): string => {
  const r = parseConfig(text)
  return r.ok ? 'accepted' : r.why
}
const configAt = (target: string): BackupConfig => ({ target, marker: 'm', minFreeGB: 50, sources: [] })
const jobAt = (from: string): CopyJob => ({ name: 'data', from, to: '\\\\nas\\backup\\data', excludeDirs: [], excludeFiles: [] })

describe('parseConfig', () => {
  it('round-trips a full config', () => {
    expect(parseConfig(JSON.stringify(FULL))).toEqual({ ok: true, config: FULL })
  })

  it('reads a file that starts with a byte order mark, as Windows PowerShell writes it', () => {
    expect(parseConfig('\uFEFF' + JSON.stringify(FULL))).toEqual({ ok: true, config: FULL })
  })

  it('fills in the marker and the free space', () => {
    const r = parseConfig(JSON.stringify({ target: 'C:\\nas', sources: [{ name: 'a', path: 'C:\\data' }] }))
    expect(r).toEqual({
      ok: true,
      config: { target: 'C:\\nas', marker: '.cynco-backup-target', minFreeGB: 50, sources: [{ name: 'a', path: 'C:\\data' }] },
    })
  })

  it('rejects text that is not a JSON object', () => {
    expect(whyOf('{ nope')).toContain('not valid JSON')
    expect(whyOf('[]')).toContain('object')
    expect(whyOf('null')).toContain('object')
  })

  it('rejects a missing or relative target', () => {
    expect(whyOf(textWith({ target: undefined }))).toContain('target')
    expect(whyOf(textWith({ target: '' }))).toContain('target')
    expect(whyOf(textWith({ target: 'backup' }))).toContain('target')
  })

  it('rejects sources that are missing or empty', () => {
    expect(whyOf(textWith({ sources: undefined }))).toContain('sources')
    expect(whyOf(textWith({ sources: [] }))).toContain('sources')
  })

  it('rejects a marker that is not a plain file name and a minFreeGB that is not a size', () => {
    expect(whyOf(textWith({ marker: 'a\\b' }))).toContain('marker')
    expect(whyOf(textWith({ marker: '' }))).toContain('marker')
    expect(whyOf(textWith({ minFreeGB: '50' }))).toContain('minFreeGB')
    expect(whyOf(textWith({ minFreeGB: -1 }))).toContain('minFreeGB')
  })

  it('rejects a source with two kinds, or with none', () => {
    const paths: Record<string, unknown> = { path: 'C:\\a', each: 'C:\\a\\*', reposUnder: 'C:\\a', databases: ['C:\\a\\a.db'] }
    for (const [a, b] of [['path', 'each'], ['each', 'reposUnder'], ['reposUnder', 'databases'], ['databases', 'path']] as const) {
      expect(whyOf(textWith({ sources: [{ name: 'two', [a]: paths[a], [b]: paths[b] }] }))).toContain('exactly one of')
    }
    expect(whyOf(textWith({ sources: [{ name: 'none' }] }))).toContain('exactly one of')
  })

  it('rejects a source path that is relative, and an empty list of databases', () => {
    expect(whyOf(textWith({ sources: [{ name: 'a', path: 'data' }] }))).toContain('full path')
    expect(whyOf(textWith({ sources: [{ name: 'a', reposUnder: 7 }] }))).toContain('full path')
    expect(whyOf(textWith({ sources: [{ name: 'a', databases: [] }] }))).toContain('databases')
    expect(whyOf(textWith({ sources: [{ name: 'a', databases: ['a.db'] }] }))).toContain('databases')
  })

  it('rejects an each without exactly one * segment', () => {
    for (const each of ['C:\\data\\x', 'C:\\data\\*\\y\\*', 'C:\\data\\a*\\x', 'C:\\data\\*\\a*', '\\\\nas\\*']) {
      expect(whyOf(textWith({ sources: [{ name: 'a', each }] }))).toContain('exactly one * segment')
    }
    expect(whyOf(textWith({ sources: [{ name: 'a', each: 'C:\\*' }] }))).toBe('accepted')
  })

  it('rejects a name that is not plain lower case, and a name used twice', () => {
    for (const name of ['', 'Upper', '-a', 'a b', 'a\\b', '..', 'a\n', 5]) {
      expect(whyOf(textWith({ sources: [{ name, path: 'C:\\a' }] }))).toContain('name')
    }
    expect(whyOf(textWith({ sources: [{ name: 'a', path: 'C:\\a' }, { name: 'a', path: 'C:\\b' }] }))).toContain('twice')
  })

  it('rejects an exclusion robocopy would read as a switch or the count would not understand', () => {
    const one = (extra: Record<string, unknown>) => whyOf(textWith({ sources: [{ name: 'a', path: 'C:\\a', ...extra }] }))
    expect(one({ excludeDirs: ['/PURGE'] })).toContain('excludeDirs')
    expect(one({ excludeDirs: ['a\\b'] })).toContain('excludeDirs')
    expect(one({ excludeDirs: ['build*'] })).toContain('excludeDirs')
    expect(one({ excludeDirs: 'cache' })).toContain('excludeDirs')
    expect(one({ excludeFiles: ['/MOV'] })).toContain('excludeFiles')
    expect(one({ excludeFiles: ['*.log'] })).toBe('accepted')
    expect(whyOf(textWith({ sources: [{ name: 'a', reposUnder: 'C:\\a', skip: [1] }] }))).toContain('skip')
  })
})

describe('cleanPath', () => {
  it('takes a trailing separator off, but not off a drive root', () => {
    expect(cleanPath('C:\\data\\x\\')).toBe('C:\\data\\x')
    expect(cleanPath('C:\\data\\x\\\\')).toBe('C:\\data\\x')
    expect(cleanPath('C:\\data\\x')).toBe('C:\\data\\x')
    expect(cleanPath('C:\\')).toBe('C:\\')
  })

  it('writes a Windows path with backslashes and keeps a share a share', () => {
    expect(cleanPath('C:/data/x/')).toBe('C:\\data\\x')
    expect(cleanPath('\\\\nas\\backup\\')).toBe('\\\\nas\\backup')
    expect(cleanPath('\\\\nas\\backup')).toBe('\\\\nas\\backup')
  })

  it('leaves a path of another system in its own form', () => {
    expect(cleanPath('/tmp/x/')).toBe('/tmp/x')
    expect(cleanPath('/')).toBe('/')
  })
})

describe('jobFor', () => {
  it('puts a source under its name at the target', () => {
    const job = jobFor(configAt('\\\\nas\\backup\\'), 'data', 'C:\\data\\', {})
    expect(job).toEqual({
      name: 'data',
      from: 'C:\\data',
      to: '\\\\nas\\backup\\data',
      excludeDirs: ['node_modules', '.venv', 'venv', '__pycache__', '.pytest_cache', '.cynco-snapshots', '.localcode-snapshots', '.cynco-backup-work'],
      excludeFiles: [],
    })
  })

  it('puts a found folder two levels down, and works on a path of another system', () => {
    expect(jobFor(configAt('\\\\nas\\backup'), 'repos/app', 'C:\\code\\app', {}).to).toBe('\\\\nas\\backup\\repos\\app')
    expect(jobFor(configAt('/mnt/nas'), 'repos/app', '/code/app', {}).to).toBe('/mnt/nas/repos/app')
  })

  it('adds the source exclusions to the defaults, each once', () => {
    const job = jobFor(configAt('C:\\nas'), 'data', 'C:\\data', { excludeDirs: ['cache', 'venv', 'Node_Modules', 'cache'], excludeFiles: ['*.tmp', '*.tmp'] })
    expect(job.excludeDirs).toEqual(
      ['node_modules', '.venv', 'venv', '__pycache__', '.pytest_cache', '.cynco-snapshots', '.localcode-snapshots', '.cynco-backup-work', 'cache'])
    expect(job.excludeFiles).toEqual(['*.tmp'])
    expect(DEFAULT_EXCLUDED_DIRS).toHaveLength(8)
  })
})

describe('overlapFault', () => {
  it('refuses a target inside a source, naming both', () => {
    const fault = overlapFault(configAt('C:\\data\\nas'), [jobAt('C:\\data')])
    expect(fault).toContain('C:\\data\\nas')
    expect(fault).toContain('source data (C:\\data)')
  })

  it('refuses a source inside the target, and a source that is the target', () => {
    expect(overlapFault(configAt('C:\\nas'), [jobAt('C:\\other'), jobAt('C:\\nas\\x')])).toContain('C:\\nas\\x')
    expect(overlapFault(configAt('C:\\nas'), [jobAt('C:\\nas')])).not.toBeNull()
  })

  it('ignores case and a trailing separator, and sees a whole drive as holding its folders', () => {
    expect(overlapFault(configAt('c:\\DATA\\nas\\'), [jobAt('C:\\data\\')])).not.toBeNull()
    expect(overlapFault(configAt('C:\\nas'), [jobAt('C:\\')])).not.toBeNull()
  })

  it('lets disjoint paths be, also when one name starts with the other', () => {
    expect(overlapFault(configAt('\\\\nas\\backup'), [jobAt('C:\\data')])).toBeNull()
    expect(overlapFault(configAt('C:\\data-nas'), [jobAt('C:\\data')])).toBeNull()
  })
})

describe('robocopyArgs', () => {
  const FLAGS = ['/MIR', '/XJ', '/COPY:DAT', '/DCOPY:DAT', '/R:1', '/W:1', '/MT:16', '/NP', '/NFL', '/NDL', '/NJH']

  it('mirrors without following links, with the exclusions last', () => {
    const job: CopyJob = { name: 'a', from: 'C:\\data', to: '\\\\nas\\backup\\a', excludeDirs: ['venv', 'cache'], excludeFiles: ['*.tmp'] }
    expect(robocopyArgs(job)).toEqual(['C:\\data', '\\\\nas\\backup\\a', ...FLAGS, '/XD', 'venv', 'cache', '/XF', '*.tmp'])
  })

  it('leaves /XD and /XF out when there is nothing to exclude', () => {
    const job: CopyJob = { name: 'a', from: 'C:\\data', to: 'C:\\nas\\a', excludeDirs: [], excludeFiles: [] }
    expect(robocopyArgs(job)).toEqual(['C:\\data', 'C:\\nas\\a', ...FLAGS])
  })

  it('hands over a path with a space and a trailing backslash as one clean element', () => {
    const job: CopyJob = { name: 'a', from: 'C:\\my data\\x\\', to: 'C:\\my nas\\a\\', excludeDirs: [], excludeFiles: [] }
    expect(robocopyArgs(job).slice(0, 2)).toEqual(['C:\\my data\\x', 'C:\\my nas\\a'])
  })
})

describe('robocopyOutcome', () => {
  it('is not ok when it never ran', () => {
    const r = robocopyOutcome(null)
    expect(r.ok).toBe(false)
    expect(r.why).toContain('did not run')
  })

  it('reads 0 to 7 as success, bit 1 as copied and bit 2 as removed', () => {
    expect(robocopyOutcome(0)).toEqual({ ok: true, copied: false, removed: false })
    expect(robocopyOutcome(1)).toEqual({ ok: true, copied: true, removed: false })
    expect(robocopyOutcome(2)).toEqual({ ok: true, copied: false, removed: true })
    expect(robocopyOutcome(3)).toEqual({ ok: true, copied: true, removed: true })
    expect(robocopyOutcome(7)).toEqual({ ok: true, copied: true, removed: true })
  })

  it('reads 8, 16 and a code that is not robocopy\'s own as failure, with the reason', () => {
    expect(robocopyOutcome(8)).toMatchObject({ ok: false, copied: false, removed: false })
    expect(robocopyOutcome(8).why).toContain('could not be copied')
    expect(robocopyOutcome(9)).toMatchObject({ ok: false, copied: true })
    expect(robocopyOutcome(16).ok).toBe(false)
    expect(robocopyOutcome(16).why).toContain('16')
    // 0xC000013A: ended by Windows, not an answer of robocopy's; its low bits mean nothing.
    expect(robocopyOutcome(3221225786)).toMatchObject({ ok: false, copied: false, removed: false })
    expect(robocopyOutcome(-1)).toMatchObject({ ok: false, copied: false, removed: false })
  })
})

describe('a copy that left files out', () => {
  // The shape of a real run's end: five files, three copied, two that could not be read.
  const SUMMARY = [
    '               Total    Copied   Skipped  Mismatch    FAILED    Extras',
    '    Dirs :         1         1         0         0         0         0',
    '   Files :         5         3         0         0         2         0',
    '',
  ].join('\r\n')

  it('reads the FAILED column of the files line, and null without that line', () => {
    expect(filesFailed(SUMMARY)).toBe(2)
    expect(filesFailed('')).toBeNull()
    expect(filesFailed('   Files : *.*')).toBeNull()
  })

  it('says how many files could not be copied when the report told it', () => {
    expect(robocopyOutcome(9, 2).why).toBe('2 files could not be copied: in use, not readable, or gone while it copied')
    expect(robocopyOutcome(8, 1).why).toBe('1 file could not be copied: in use, not readable, or gone while it copied')
    // No count: the code alone.
    expect(robocopyOutcome(8, null).why).toBe('some files could not be copied (robocopy exit code 8)')
    expect(robocopyOutcome(8, 0).why).toBe('some files could not be copied (robocopy exit code 8)')
    // A count changes nothing about a copy that worked, or about a serious error.
    expect(robocopyOutcome(1, 2)).toEqual({ ok: true, copied: true, removed: false })
    expect(robocopyOutcome(16, 2).why).toBe('robocopy stopped on a serious error (exit code 16)')
  })
})

describe('filesChanged', () => {
  // The end of a real run (2026-12-28): two files new, one the same, three no longer at the source.
  const SUMMARY = [
    '------------------------------------------------------------------------------',
    '',
    '               Total    Copied   Skipped  Mismatch    FAILED    Extras',
    '    Dirs :         2         2         1         0         0         0',
    '   Files :         3         2         1         0         0         3',
    '   Bytes :         6         4         2         0         0         6',
    '   Times :   0:00:00   0:00:00                       0:00:00   0:00:00',
    '',
  ].join('\r\n')

  it('adds the copied and the removed files of the summary', () => {
    expect(filesChanged(SUMMARY)).toBe(5)
  })

  it('answers null for text without the summary line', () => {
    expect(filesChanged('')).toBeNull()
    expect(filesChanged('ERROR 53 (0x00000035) The network path was not found.')).toBeNull()
    expect(filesChanged('   Files : *.*')).toBeNull()
  })
})

describe('mirrorVerdict', () => {
  const there = (files: number) => ({ exists: true, files })

  it('does not copy a source that is missing or empty, not even when accepted', () => {
    expect(mirrorVerdict({ exists: false, files: 0 }, 1000, false)).toEqual({ copy: false, why: 'missing' })
    expect(mirrorVerdict(there(0), 1000, false)).toEqual({ copy: false, why: 'empty' })
    expect(mirrorVerdict(there(0), undefined, false)).toEqual({ copy: false, why: 'empty' })
    expect(mirrorVerdict({ exists: false, files: 0 }, 1000, true)).toEqual({ copy: false, why: 'missing' })
    expect(mirrorVerdict(there(0), 1000, true)).toEqual({ copy: false, why: 'empty' })
  })

  it('does not copy a source that lost more than half its files', () => {
    expect(mirrorVerdict(there(400), 1000, false)).toEqual({ copy: false, why: 'shrank' })
    expect(mirrorVerdict(there(499), 1000, false)).toEqual({ copy: false, why: 'shrank' })
    expect(mirrorVerdict(there(500), 1000, false)).toEqual({ copy: true })
  })

  it('leaves small sources out of the rule: from 20 files on it applies', () => {
    expect(mirrorVerdict(there(2), 10, false)).toEqual({ copy: true })
    expect(mirrorVerdict(there(2), 19, false)).toEqual({ copy: true })
    expect(mirrorVerdict(there(2), 20, false)).toEqual({ copy: false, why: 'shrank' })
  })

  it('compares the files outside git\'s own store, which git packs into a few files by itself', () => {
    // 100 files of the owner's at the last good copy; the store went from thousands of files to 5.
    expect(mirrorVerdict({ exists: true, files: 105, inGit: 5 }, 100, false)).toEqual({ copy: true })
    // 40 of the owner's 100 files are left; the store is as large as ever.
    expect(mirrorVerdict({ exists: true, files: 5040, inGit: 5000 }, 100, false)).toEqual({ copy: false, why: 'shrank' })
    // Only the store is left: that is a loss, and not an empty folder.
    expect(mirrorVerdict({ exists: true, files: 300, inGit: 300 }, 100, false)).toEqual({ copy: false, why: 'shrank' })
    expect(mirrorVerdict({ exists: true, files: 300, inGit: 300 }, undefined, false)).toEqual({ copy: true })
  })

  it('copies a source with no history, and a shrunken one the owner accepted', () => {
    expect(mirrorVerdict(there(3), undefined, false)).toEqual({ copy: true })
    expect(mirrorVerdict(there(400), 1000, true)).toEqual({ copy: true })
  })
})
