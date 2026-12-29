import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backupDir, configPath, dashboardLine, readStatus, sourceLine, summaryLine, writeStatus } from '../../backup/status.js'
import type { BackupStatus, SourceResult } from '../../backup/status.js'

let home = ''
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'cynco-backup-')) })
afterEach(() => { rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })

const NIGHT = new Date(2026, 11, 29, 3, 12)
const source = (name: string, over: Partial<SourceResult> = {}): SourceResult =>
  ({ name, outcome: 'copied', files: 100, changed: 0, ms: 5, ...over })
const status = (over: Partial<BackupStatus> = {}): BackupStatus => ({
  v: 1,
  startedAt: new Date(2026, 11, 29, 3, 0).toISOString(),
  endedAt: NIGHT.toISOString(),
  ok: true,
  sources: [source('data', { changed: 200 }), source('repos/x', { changed: 14 })],
  problems: [],
  notes: [],
  lastGoodAt: NIGHT.toISOString(),
  goodFiles: { data: 100 },
  seen: ['data', 'repos/x'],
  gone: [],
  asked: {},
  ...over,
})
function configured(): void {
  mkdirSync(join(home, 'backup'), { recursive: true })
  writeFileSync(join(home, 'backup', 'config.json'), '{}')
}

describe('the status file', () => {
  it('lives in the backup folder of the CynCo home, beside the settings', () => {
    expect(backupDir(home)).toBe(join(home, 'backup'))
    expect(configPath(home)).toBe(join(home, 'backup', 'config.json'))
  })

  it('is read back as it was written, and leaves no temporary file', () => {
    writeStatus(home, status())
    expect(readStatus(home)).toEqual(status())
    expect(readdirSync(join(home, 'backup'))).toEqual(['status.json'])
  })

  it('is null when there is none, when it is not JSON and when it is something else', () => {
    expect(readStatus(home)).toBeNull()
    mkdirSync(join(home, 'backup'))
    for (const text of ['{ half', 'null', '[]', '{"v":2}', '{"v":1,"ok":true}', JSON.stringify({ ...status(), asked: undefined }), JSON.stringify({ ...status(), asked: [] }),
      ...[{ a: null }, { a: { id: 'x', files: 3 } }, { a: { id: 'x', files: '3', about: 'shrank' } }, { a: { id: 'x', files: 3, about: 'shrank', said: 'maybe' } }].map(asked => JSON.stringify({ ...status(), asked })),
      ...[[null], [{ name: 'a' }], [{ outcome: 'copied' }], [{ name: 'a', outcome: 'what' }]].map(sources => JSON.stringify({ ...status(), sources })),
      JSON.stringify({ ...status(), goodFiles: { a: 'many' } }), JSON.stringify({ ...status(), seen: [5] })]) {
      writeFileSync(join(home, 'backup', 'status.json'), text)
      expect(readStatus(home)).toBeNull()
    }
  })
})

describe('summaryLine', () => {
  it('says a fine night', () => {
    expect(summaryLine(status())).toBe('Backed up 2026-12-29 03:12: 214 files changed, none failed.')
    expect(summaryLine(status({ sources: [source('data', { changed: 1 })] }))).toBe('Backed up 2026-12-29 03:12: 1 file changed, none failed.')
  })

  it('says "at least" when a copied source did not tell its number', () => {
    expect(summaryLine(status({ sources: [source('data', { changed: 200 }), source('b', { changed: null })] })))
      .toBe('Backed up 2026-12-29 03:12: at least 200 files changed, none failed.')
  })

  it('says how many were not copied, and that an earlier copy is kept', () => {
    const missing = source('a', { outcome: 'skipped', why: 'missing', changed: null })
    const failed = source('b', { outcome: 'failed', why: 'it was cut at its cap', changed: null })
    expect(summaryLine(status({ ok: false, sources: [missing, failed, source('c')] })))
      .toBe('Backup 2026-12-29 03:12: 2 of 3 folders were not copied. Any earlier copy of them is kept.')
    expect(summaryLine(status({ ok: false, sources: [missing, source('c')] })))
      .toBe('Backup 2026-12-29 03:12: 1 of 2 folders was not copied. Any earlier copy of it is kept.')
  })

  it('says how many folders are held back at the owner\'s word', () => {
    const held = (name: string) => source(name, { outcome: 'skipped', why: 'missing', held: true, files: null, changed: null })
    expect(summaryLine(status({ sources: [source('data', { changed: 200 }), held('a')] })))
      .toBe('Backed up 2026-12-29 03:12: 200 files changed, none failed. 1 folder is held back at your word.')
    expect(summaryLine(status({ sources: [source('data', { changed: 200 }), held('a'), held('b'), held('c')] })))
      .toBe('Backed up 2026-12-29 03:12: 200 files changed, none failed. 3 folders are held back at your word.')
  })

  it('names the problems of a night whose folders were all copied', () => {
    expect(summaryLine(status({ ok: false, problems: ['repos: its folder could not be listed (ENOENT)'] })))
      .toBe('Backup 2026-12-29 03:12: every folder that was found is copied, but the backup is not complete. Problems: repos: its folder could not be listed (ENOENT).')
  })

  it('says a night that copied nothing at all', () => {
    expect(summaryLine(status({ ok: false, sources: [], problems: ['the backup stopped on an error (EIO)'] })))
      .toBe('Backup 2026-12-29 03:12: nothing was copied. Problems: the backup stopped on an error (EIO).')
  })

  it('says that folders copied before are gone', () => {
    expect(summaryLine(status({ gone: ['repos/y'] })))
      .toBe('Backed up 2026-12-29 03:12: 214 files changed, none failed. 1 folder copied before is no longer there; its copy is kept.')
    expect(summaryLine(status({ gone: ['repos/y', 'repos/z'] })))
      .toBe('Backed up 2026-12-29 03:12: 214 files changed, none failed. 2 folders copied before are no longer there; their copy is kept.')
  })
})

describe('sourceLine', () => {
  it('says each kind of end in one sentence', () => {
    expect(sourceLine(source('repos/x', { outcome: 'skipped', why: 'shrank' })))
      .toBe('repos/x: not copied, it holds far fewer files than at its last good copy.')
    expect(sourceLine(source('repos/x', { outcome: 'skipped', why: 'missing' }))).toBe('repos/x: not copied, its folder is not there.')
    expect(sourceLine(source('repos/x', { outcome: 'skipped', why: 'empty' })))
      .toBe('repos/x: not copied, it is empty and held files at its last good copy.')
    expect(sourceLine(source('live', { outcome: 'failed', why: '1 database could not be saved (app.db)' })))
      .toBe('live: failed, 1 database could not be saved (app.db).')
    expect(sourceLine(source('repos/x', { outcome: 'skipped', why: 'shrank', held: true })))
      .toBe('repos/x: not copied, at your word; its earlier copy is kept.')
    expect(sourceLine(source('data'))).toBe('data: copied.')
    expect(sourceLine(source('data', { outcome: 'empty' }))).toBe('data: empty, nothing to copy.')
  })
})

describe('dashboardLine', () => {
  const now = new Date(2026, 11, 29, 9, 0)

  it('is silent when no backup was ever set up, and says so when the settings are gone', () => {
    expect(dashboardLine(home, now)).toBeNull()
    writeStatus(home, status())
    expect(dashboardLine(home, now)).toBe('Backup: its settings are gone. See Notices.')
    writeFileSync(join(home, 'backup', 'status.json'), '{ half')
    expect(dashboardLine(home, now)).toBe('Backup: its settings are gone. See Notices.')
  })

  it('says that no night has run yet', () => {
    configured()
    expect(dashboardLine(home, now)).toBe('Backup: no night has run yet.')
  })

  it('says the last good night', () => {
    configured()
    writeStatus(home, status())
    expect(dashboardLine(home, now)).toBe('Backup: last good night 2026-12-29 03:12, 214 files changed.')
  })

  it('says in the same line what is held back at the owner\'s word', () => {
    configured()
    const held = (name: string) => source(name, { outcome: 'skipped', why: 'missing', held: true, files: null, changed: null })
    writeStatus(home, status({ sources: [source('data', { changed: 214 }), held('a')] }))
    expect(dashboardLine(home, now)).toBe('Backup: last good night 2026-12-29 03:12, 214 files changed, 1 folder held back at your word.')
    writeStatus(home, status({ sources: [source('data', { changed: 214 }), held('a'), held('b'), held('c')] }))
    expect(dashboardLine(home, now)).toBe('Backup: last good night 2026-12-29 03:12, 214 files changed, 3 folders held back at your word.')
  })

  it('does not go on calling an old good night a backup that works', () => {
    configured()
    writeStatus(home, status())
    // The last good night ended on 2026-12-29 at 03:12. Thirty-six hours later no newer one has been written.
    expect(dashboardLine(home, new Date(2026, 11, 30, 15, 11))).toBe('Backup: last good night 2026-12-29 03:12, 214 files changed.')
    expect(dashboardLine(home, new Date(2026, 11, 30, 15, 13))).toBe('Backup: no good backup since 2026-12-29 03:12. See Notices.')
  })

  it('says since when there is no good backup', () => {
    configured()
    writeStatus(home, status({ ok: false, lastGoodAt: new Date(2026, 11, 27, 3, 10).toISOString() }))
    expect(dashboardLine(home, now)).toBe('Backup: no good backup since 2026-12-27 03:10. See Notices.')
    writeStatus(home, status({ ok: false, lastGoodAt: null }))
    expect(dashboardLine(home, now)).toBe('Backup: no good backup yet. See Notices.')
  })

  it('reads a damaged record without a line in the log: the tab asks every twenty seconds', () => {
    configured()
    writeFileSync(join(home, 'backup', 'status.json'), '{ half')
    const said: unknown[][] = []
    const log = console.log
    console.log = (...words: unknown[]) => { said.push(words) }
    try {
      expect(dashboardLine(home, now)).toBe('Backup: the record of the last night cannot be read.')
      expect(readStatus(home)).toBeNull()
    } finally {
      console.log = log
    }
    // The runner's and the daemon's own read still says so, once each.
    expect(said).toEqual([['[backup] the status file is not valid JSON']])
  })

  it('does not call a status it cannot read a night that never ran', () => {
    configured()
    writeFileSync(join(home, 'backup', 'status.json'), '{ half')
    expect(dashboardLine(home, now)).toBe('Backup: the record of the last night cannot be read.')
  })
})
