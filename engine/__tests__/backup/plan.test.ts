import { describe, expect, it } from 'bun:test'
import {
  cleanPath, DEFAULT_EXCLUDED_DIRS, jobFor, mirrorVerdict, overlapFault, parseConfig, readSummary, robocopyArgs, robocopyOutcome,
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
    // They name a folder that is always there, so a wrong target would pass for the right one.
    expect(whyOf(textWith({ marker: '.' }))).toContain('marker')
    expect(whyOf(textWith({ marker: '..' }))).toContain('marker')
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

  it('names no value of the file in a refusal: it reaches the notice and the phone', () => {
    const secret = 'C:/Users/somebody/Secret Folder'
    const why = whyOf(textWith({ sources: [{ name: secret, path: 'C:\\a' }] }))
    expect(why).toBe("a source's name is not lower-case letters, digits and hyphens")
    const everywhere = [
      { target: { secret } }, { target: 'Secret Folder' }, { marker: secret }, { minFreeGB: secret }, { sources: secret }, { sources: [secret] },
      ...['path', 'each', 'reposUnder', 'databases'].map(kind => ({ sources: [{ name: 'a', [kind]: 'Secret Folder' }] })),
      { sources: [{ name: 'a', databases: ['Secret Folder'] }] }, { sources: [{ name: 'a', each: secret }] }, { sources: [{ name: 'a', [secret]: 1 }] },
      ...['excludeDirs', 'excludeFiles', 'skip'].map(k => ({ sources: [{ name: 'a', path: 'C:\\a', [k]: [secret] }] })),
    ]
    for (const change of everywhere) {
      expect(whyOf(textWith(change))).not.toBe('accepted')
      expect(whyOf(textWith(change))).not.toContain('Secret')
    }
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
  const FLAGS = ['/MIR', '/XJ', '/COPY:DAT', '/DCOPY:DAT', '/R:1', '/W:1', '/MT:16', '/NP', '/NFL', '/NDL', '/NJH', '/BYTES']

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

  const DONE = { changed: 3, failed: 0 }

  it('reads 0 to 7 as success, bit 1 as copied and bit 2 as removed', () => {
    expect(robocopyOutcome(0, { changed: 0, failed: 0 })).toEqual({ ok: true, copied: false, removed: false })
    expect(robocopyOutcome(1, DONE)).toEqual({ ok: true, copied: true, removed: false })
    expect(robocopyOutcome(2, DONE)).toEqual({ ok: true, copied: false, removed: true })
    expect(robocopyOutcome(3, DONE)).toEqual({ ok: true, copied: true, removed: true })
    expect(robocopyOutcome(7, DONE)).toEqual({ ok: true, copied: true, removed: true })
  })

  it('does not take a success code for a copy when the report has no summary: a robocopy ended by Task Manager exits with 1', () => {
    for (const code of [0, 1, 2, 7]) {
      expect(robocopyOutcome(code, null)).toMatchObject({ ok: false, why: 'robocopy ended before it had finished' })
    }
  })

  it('reads 8, 16 and a code that is not robocopy\'s own as failure, with the reason', () => {
    expect(robocopyOutcome(8, null)).toMatchObject({ ok: false, copied: false, removed: false })
    expect(robocopyOutcome(8, null).why).toBe('some files could not be copied (robocopy exit code 8)')
    expect(robocopyOutcome(9, null)).toMatchObject({ ok: false, copied: true })
    expect(robocopyOutcome(16, null).why).toBe('robocopy stopped on a serious error (exit code 16)')
    // 0xC000013A: ended by Windows, not an answer of robocopy's; its low bits mean nothing.
    expect(robocopyOutcome(3221225786, DONE)).toMatchObject({ ok: false, copied: false, removed: false })
    expect(robocopyOutcome(-1, DONE)).toMatchObject({ ok: false, copied: false, removed: false })
  })

  it('says how many files could not be copied when the summary told it', () => {
    expect(robocopyOutcome(9, { changed: 3, failed: 2 }).why).toBe('2 files could not be copied: in use, not readable, or gone while it copied')
    expect(robocopyOutcome(8, { changed: 0, failed: 1 }).why).toBe('1 file could not be copied: in use, not readable, or gone while it copied')
    expect(robocopyOutcome(8, { changed: 0, failed: 0 }).why).toBe('some files could not be copied (robocopy exit code 8)')
    expect(robocopyOutcome(16, { changed: 0, failed: 2 }).why).toBe('robocopy stopped on a serious error (exit code 16)')
  })
})

describe('readSummary', () => {
  // The end of a real run with /BYTES (2026-12-28): three files new, one removed with its folder.
  const SUMMARY = [
    '\t  *EXTRA File \t\t       1\tC:\\nas\\a\\old\\x',
    '',
    '------------------------------------------------------------------------------',
    '',
    '               Total    Copied   Skipped  Mismatch    FAILED    Extras',
    '    Dirs :         2         2         1         0         0         1',
    '   Files :         3         3         0         0         0         1',
    '   Bytes :   3000007   3000007         0         0         0         1',
    '   Times :   0:00:00   0:00:00                       0:00:00   0:00:00',
    '',
    '',
    '   Speed :           1,500,003,500 Bytes/sec.',
    '   Speed :              85,830.891 MegaBytes/min.',
    '   Ended : Monday, December 28, 2026 12:57:17 PM',
    '',
  ].join('\r\n')

  it('adds the copied and the removed files, and reads the failed ones', () => {
    expect(readSummary(SUMMARY)).toEqual({ changed: 4, failed: 0 })
    expect(readSummary(SUMMARY.replace('   Files :         3         3         0         0         0         1', '   Files :         5         3         0         0         2         0')))
      .toEqual({ changed: 3, failed: 2 })
  })

  it('reads the same numbers whatever the language of Windows', () => {
    const german = SUMMARY.replace('    Dirs :', 'Verzeichnisse:').replace('   Files :', '  Dateien:').replace('   Bytes :', '    Bytes:')
      .replace('Total    Copied   Skipped  Mismatch    FAILED    Extras', 'Insgesamt   Kopiert \u00dcbersprungen Keine \u00dcbereinstimmung    FEHLER    Extras')
    expect(readSummary(german)).toEqual({ changed: 4, failed: 0 })
    const french = SUMMARY.replace('    Dirs :', '     R\u00e9p\u00a0:').replace('   Files :', 'Fichiers\u00a0:').replace('   Bytes :', '  Octets\u00a0:')
    expect(readSummary(french)).toEqual({ changed: 4, failed: 0 })
  })

  it('reads the wide columns of a very large copy', () => {
    // A real listing (robocopy /L) of two files of 900 GB each.
    expect(readSummary([
      '    Dirs :             1             1         0         0         0         0',
      '   Files :             2             2         0         0         0         0',
      '   Bytes : 1800000000000 1800000000000         0         0         0         0',
    ].join('\r\n'))).toEqual({ changed: 2, failed: 0 })
  })

  it('answers null for a report that was cut before its summary was whole', () => {
    expect(readSummary('')).toBeNull()
    expect(readSummary('ERROR 53 (0x00000035) The network path was not found.')).toBeNull()
    expect(readSummary('   Files : *.*')).toBeNull()
    expect(readSummary(SUMMARY.slice(0, SUMMARY.indexOf('   Bytes :')))).toBeNull()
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

  it('holds for the smallest folder too: those are the ones that cannot be made again', () => {
    expect(mirrorVerdict(there(2), 5, false)).toEqual({ copy: false, why: 'shrank' })
    expect(mirrorVerdict(there(2), 4, false)).toEqual({ copy: true })
    expect(mirrorVerdict(there(1), 3, false)).toEqual({ copy: false, why: 'shrank' })
    expect(mirrorVerdict(there(1), 2, false)).toEqual({ copy: true })
    // One file, of which only git's store is left.
    expect(mirrorVerdict({ exists: true, files: 9, inGit: 9 }, 1, false)).toEqual({ copy: false, why: 'shrank' })
    expect(mirrorVerdict(there(1), 0, false)).toEqual({ copy: true })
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
