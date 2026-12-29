import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backupCheck, overdueVerdict } from '../../backup/overdue.js'
import { writeStatus } from '../../backup/status.js'
import type { BackupStatus, SourceResult } from '../../backup/status.js'
import { answerNotice, listNotices } from '../../notices.js'

const HOUR = 3_600_000
const GONE = 'The settings of the backup are gone, so no backup can run until they are put back.'
const SET_UP = new Date(2026, 11, 20, 16, 0)
const GOOD = new Date(2026, 11, 27, 3, 10)
const BAD = new Date(2026, 11, 28, 3, 12)
const SIGNED_IN = 'The nightly backup runs only while you are signed in to Windows, and only while the PC is on.'

const source = (name: string, over: Partial<SourceResult> = {}): SourceResult =>
  ({ name, outcome: 'copied', files: 100, changed: 0, ms: 5, ...over })
const good = (over: Partial<BackupStatus> = {}): BackupStatus => ({
  v: 1, startedAt: GOOD.toISOString(), endedAt: GOOD.toISOString(), ok: true, sources: [source('data')], problems: [], notes: [],
  lastGoodAt: GOOD.toISOString(), goodFiles: { data: 100 }, seen: ['data'], gone: [], asked: {}, ...over,
})
const TWO_BAD = [
  source('a', { outcome: 'skipped', why: 'missing', files: null, changed: null }), source('data'), source('old', { outcome: 'empty', files: 0 }),
  source('repos/x', { outcome: 'failed', why: 'it was cut at its cap', changed: null }),
]
const bad = (over: Partial<BackupStatus> = {}): BackupStatus =>
  good({ startedAt: BAD.toISOString(), endedAt: BAD.toISOString(), ok: false, sources: TWO_BAD, ...over })
const BAD_LINES = [
  'Backup 2026-12-28 03:12: 2 of 4 folders were not copied. Any earlier copy of them is kept.',
  'a: not copied, its folder is not there.',
  'repos/x: failed, it was cut at its cap.',
]

describe('overdueVerdict', () => {
  const look = (over: Partial<Parameters<typeof overdueVerdict>[0]> = {}) =>
    overdueVerdict({ config: { at: SET_UP, fault: null }, status: good(), statusUnreadable: false, now: new Date(2026, 11, 27, 9, 0), ...over })

  it('is not set up when there is no settings file, no record, and nobody has seen settings', () => {
    expect(look({ config: null, status: null })).toEqual({ state: 'not-set-up' })
  })

  it('is trouble when the settings are gone, counted from the last good backup, else the last one, else when they were last seen', () => {
    const seen = new Date(2026, 11, 28, 8, 0)
    const lines = [GONE]
    expect(look({ config: null, status: good(), settingsSeen: seen })).toEqual({ state: 'trouble', since: GOOD, lines })
    expect(look({ config: null, status: bad({ lastGoodAt: null }), settingsSeen: seen })).toEqual({ state: 'trouble', since: BAD, lines })
    expect(look({ config: null, status: null, settingsSeen: seen })).toEqual({ state: 'trouble', since: seen, lines })
    const now = new Date(2026, 11, 28, 9, 0)
    expect(look({ config: null, status: null, statusUnreadable: true, now })).toEqual({ state: 'trouble', since: now, lines })
  })

  it('is fine after a good night, for thirty-six hours', () => {
    expect(look()).toEqual({ state: 'fine' })
    expect(look({ now: new Date(2026, 11, 28, 15, 9) })).toEqual({ state: 'fine' })
    expect(look({ now: new Date(2026, 11, 28, 15, 11) })).toEqual({
      state: 'trouble', since: GOOD, lines: [`No backup has finished since 2026-12-27 03:10. ${SIGNED_IN}`],
    })
  })

  it('is trouble when the settings cannot be used, and says why', () => {
    expect(look({ config: { at: SET_UP, fault: 'the settings file is not valid JSON' } })).toEqual({
      state: 'trouble', since: GOOD,
      lines: ['The settings of the backup cannot be used: the settings file is not valid JSON. No backup can run until that is put right.'],
    })
  })

  it('is trouble when the record of the last night cannot be read, without saying that no backup ran', () => {
    expect(look({ status: null, statusUnreadable: true })).toEqual({
      state: 'trouble', since: SET_UP, lines: ['The record of the last backup cannot be read, so nobody can say whether it was good. The next backup writes a new one.'],
    })
  })

  it('is trouble when the last night was not ok, and names each folder that was not copied', () => {
    expect(look({ status: bad(), now: new Date(2026, 11, 28, 9, 0) })).toEqual({ state: 'trouble', since: GOOD, lines: BAD_LINES })
  })

  it('says which backup was the last complete one when bad nights go on', () => {
    expect(look({ status: bad(), now: new Date(2026, 11, 28, 16, 0) })).toEqual({
      state: 'trouble', since: GOOD, lines: [...BAD_LINES, 'The last complete backup was on 2026-12-27 at 03:10.'],
    })
    expect(look({ status: bad({ lastGoodAt: null }), now: new Date(2026, 11, 28, 16, 0) })).toEqual({
      state: 'trouble', since: SET_UP, lines: [...BAD_LINES, 'No complete backup is on record since it was set up on 2026-12-20.'],
    })
  })

  it('says that the backup stopped running after a bad night', () => {
    expect(look({ status: bad(), now: new Date(2026, 11, 30, 9, 0) })).toEqual({
      state: 'trouble', since: GOOD, lines: [...BAD_LINES, `No backup has run since 2026-12-28 03:12. ${SIGNED_IN}`],
    })
  })

  it('gives a backup that was just set up its first night', () => {
    const config = { at: new Date(2026, 11, 27, 16, 0), fault: null }
    expect(look({ config, status: null, now: new Date(2026, 11, 29, 3, 0) })).toEqual({ state: 'fine' })
    expect(look({ config, status: null, now: new Date(2026, 11, 29, 5, 0) })).toEqual({
      state: 'trouble', since: config.at, lines: [`No backup has finished since it was set up on 2026-12-27. ${SIGNED_IN}`],
    })
  })
})

describe('backupCheck', () => {
  let home = ''
  let paged: Array<{ title: string; message: string }> = []
  let saved = 0
  let lines: string[] = []
  let lastPaged = new Map<string, number>()
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cynco-backup-'))
    paged = []
    saved = 0
    lines = []
    lastPaged = new Map()
  })
  afterEach(() => { rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })

  const settings = () => join(home, 'backup', 'config.json')
  function setUp(text = JSON.stringify({ target: 'C:\\stand-in', sources: [{ name: 'data', path: 'C:\\data' }] })): void {
    mkdirSync(join(home, 'backup'), { recursive: true })
    writeFileSync(settings(), text)
    utimesSync(settings(), SET_UP, SET_UP)
  }
  const check = (at: Date, taken: () => Promise<boolean> = async () => true): Promise<void> => backupCheck({
    home, now: () => at.getTime(), lastPaged, save: () => { saved++ },
    publish: p => { paged.push(p); return taken() }, log: line => { lines.push(line) },
  })
  const notices = () => listNotices(home).notices
  /** The owner marks it seen, at this moment. */
  const seen = (id: string, at: Date): void => {
    const n = notices().find(x => x.id === id)!
    expect(answerNotice(home, id, { answer: 'seen', at: n.at }, () => at)).toEqual({ ok: true })
  }

  it('says trouble in one notice, writes nothing for the same words, and renews it with new ones', async () => {
    setUp()
    writeStatus(home, bad())
    await check(new Date(2026, 11, 28, 9, 0))
    const first = {
      id: 'backup-trouble-20261227', from: 'backup', title: 'The nightly backup needs a look', body: BAD_LINES.join('\n'),
      firstAt: new Date(2026, 11, 28, 9, 0).toISOString(), at: new Date(2026, 11, 28, 9, 0).toISOString(), closed: null,
    }
    expect(notices()).toEqual([first])
    await check(new Date(2026, 11, 28, 10, 0))
    expect(notices()).toEqual([first])
    await check(new Date(2026, 11, 28, 16, 0))
    expect(notices()).toEqual([{
      ...first, body: `${BAD_LINES.join('\n')}\nThe last complete backup was on 2026-12-27 at 03:10.`, at: new Date(2026, 11, 28, 16, 0).toISOString(),
    }])
    expect(paged).toEqual([])
    expect(lines).toEqual([])
  })

  it('says it again on a later day once it was marked seen, and never has two open', async () => {
    setUp()
    writeStatus(home, bad())
    await check(new Date(2026, 11, 28, 9, 0))
    const open = () => notices().filter(n => n.closed === null).map(n => n.id)
    seen('backup-trouble-20261227', new Date(2026, 11, 28, 9, 30))
    // The owner has just read it: the rest of that day says nothing more, however often the daemon looks.
    await check(new Date(2026, 11, 28, 10, 0))
    await check(new Date(2026, 11, 28, 23, 59))
    expect(open()).toEqual([])
    await check(new Date(2026, 11, 29, 9, 0))
    expect(open()).toEqual(['backup-trouble-20261227-20261229'])
    // Nobody looked at that one: the next day's words go into it.
    await check(new Date(2026, 11, 30, 9, 0))
    expect(open()).toEqual(['backup-trouble-20261227-20261229'])
    seen('backup-trouble-20261227-20261229', new Date(2026, 11, 30, 9, 30))
    await check(new Date(2026, 11, 30, 10, 0))
    expect(open()).toEqual([])
    await check(new Date(2026, 11, 31, 3, 30))
    expect(open()).toEqual(['backup-trouble-20261227-20261231'])
  })

  it('takes the notice back when a backup has finished again', async () => {
    setUp()
    writeStatus(home, bad())
    await check(new Date(2026, 11, 28, 9, 0))
    const at = new Date(2026, 11, 29, 3, 12).toISOString()
    writeStatus(home, good({ startedAt: at, endedAt: at, lastGoodAt: at }))
    await check(new Date(2026, 11, 29, 9, 0))
    expect(notices().map(n => n.closed)).toEqual([{ withdrawn: 'A backup has finished again.', at: new Date(2026, 11, 29, 9, 0).toISOString() }])
  })

  it('says that the settings are gone when only the record is left, and pages when that lasts', async () => {
    writeStatus(home, good())
    await check(new Date(2026, 11, 27, 9, 0))
    expect(notices().map(n => [n.id, n.body])).toEqual([['backup-trouble-20261227', GONE]])
    await check(new Date(GOOD.getTime() + 83 * HOUR))
    expect(paged).toEqual([])
    await check(new Date(GOOD.getTime() + 85 * HOUR))
    expect(paged).toEqual([{ title: 'CynCo: no complete backup for three nights', message: `${GONE} Open the Notices tab on the dashboard.` }])
    expect(notices()).toHaveLength(1)
  })

  it('remembers the settings it has seen, also when the whole folder is gone and the record of pages has dropped it', async () => {
    setUp()
    writeStatus(home, good())
    const seen = new Date(2026, 11, 27, 9, 0)
    await check(seen)
    expect([...lastPaged]).toEqual([['backup-settings-seen', seen.getTime()]])
    expect(saved).toBe(0)
    rmSync(home, { recursive: true })
    await check(new Date(2026, 11, 27, 10, 0))
    expect(notices().map(n => [n.id, n.body])).toEqual([['backup-trouble-20261227', GONE]])
    // The daemon's own record drops what is a day old (`saveLastPaged`).
    lastPaged.delete('backup-settings-seen')
    await check(new Date(seen.getTime() + 83 * HOUR))
    expect(paged).toEqual([])
    await check(new Date(seen.getTime() + 85 * HOUR))
    expect(paged).toHaveLength(1)
    expect(notices().filter(n => n.closed === null)).toHaveLength(1)
  })

  it('says nothing where no backup was ever set up, and takes back what an earlier one said', async () => {
    await check(new Date(2026, 11, 28, 9, 0))
    expect(notices()).toEqual([])
    expect([...lastPaged]).toEqual([])
    setUp('{ half')
    await check(new Date(2026, 11, 20, 17, 0))
    expect(notices()).toHaveLength(1)
    // The backup was removed as a whole, and the daemon was started again since.
    rmSync(join(home, 'backup'), { recursive: true })
    lastPaged = new Map()
    await check(new Date(2027, 0, 5, 9, 0))
    expect(notices().map(n => n.closed)).toEqual([{ withdrawn: 'The backup is no longer set up.', at: new Date(2027, 0, 5, 9, 0).toISOString() }])
    expect(paged).toEqual([])
  })

  it.runIf(process.platform === 'win32')('says that a path in the settings is of another system, which no backup can use on Windows', async () => {
    setUp(JSON.stringify({ target: '/somewhere', sources: [{ name: 'data', path: 'C:\\data' }] }))
    await check(new Date(2026, 11, 20, 17, 0))
    expect(notices().map(n => n.body)).toEqual([
      'The settings of the backup cannot be used: the settings name a path that is not a drive or a share. No backup can run until that is put right.',
    ])
  })

  it('still says it when more folders failed than a notice holds', async () => {
    setUp()
    writeStatus(home, bad({ sources: Array.from({ length: 400 }, (_, i) => source(`repos/folder-${i}`, { outcome: 'failed', why: 'the backup folder is nearly full' })) }))
    await check(new Date(2026, 11, 28, 9, 0))
    expect(notices().map(n => n.body.length)).toEqual([20_000])
    expect(lines).toEqual([])
  })

  it('reads the settings and the record itself', async () => {
    setUp('{ half')
    writeFileSync(join(home, 'backup', 'status.json'), '{ half')
    await check(new Date(2026, 11, 20, 17, 0))
    expect(notices().map(n => [n.id, n.body])).toEqual([['backup-trouble-20261220', [
      'The settings of the backup cannot be used: the settings file is not valid JSON. No backup can run until that is put right.',
      'The record of the last backup cannot be read, so nobody can say whether it was good. The next backup writes a new one.',
    ].join('\n')]])
  })

  it('counts from the settings file when no night has run', async () => {
    setUp()
    await check(new Date(2026, 11, 22, 3, 0))
    expect(notices()).toEqual([])
    await check(new Date(2026, 11, 22, 5, 0))
    expect(notices().map(n => n.body)).toEqual([`No backup has finished since it was set up on 2026-12-20. ${SIGNED_IN}`])
  })

  it('pages after eighty-four hours, when a third night has failed or was missed, once in twenty-four', async () => {
    setUp()
    writeStatus(home, good())
    const after = (hours: number) => new Date(GOOD.getTime() + hours * HOUR)
    // The third night after the good one starts at seventy-two hours: its end is waited for.
    await check(after(73))
    await check(after(84))
    expect(paged).toEqual([])
    await check(after(85))
    const page = {
      title: 'CynCo: no complete backup for three nights',
      message: `No backup has finished since 2026-12-27 03:10. ${SIGNED_IN} Open the Notices tab on the dashboard.`,
    }
    expect(paged).toEqual([page])
    expect(saved).toBe(1)
    expect(lastPaged.get('backup-overdue')).toBe(after(85).getTime())
    await check(after(108))
    expect(paged).toHaveLength(1)
    await check(after(109))
    expect(paged).toEqual([page, page])
    expect(saved).toBe(2)
  })

  it('does not record a page that was not taken, and tries again', async () => {
    setUp()
    writeStatus(home, good())
    const at = new Date(2026, 11, 31, 9, 0)
    await check(at, async () => false)
    await check(at, async () => { throw new Error('no network') })
    expect(paged).toHaveLength(2)
    expect(lastPaged.has('backup-overdue')).toBe(false)
    expect(saved).toBe(0)
    expect(lines).toEqual(['[backup-check] the page was not sent: the server did not take it', '[backup-check] the page was not sent: no network'])
    await check(at)
    expect(lastPaged.has('backup-overdue')).toBe(true)
  })

  it('never throws, and says in the log what went wrong', async () => {
    setUp()
    writeStatus(home, bad())
    writeFileSync(join(home, 'notices'), 'a file where the folder should be')
    await check(new Date(2026, 11, 28, 9, 0))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^\[backup-check\] /)
    lines = []
    await backupCheck({ home, now: () => { throw new Error('no clock') }, lastPaged, save: () => {}, publish: async () => true, log: line => { lines.push(line) } })
    expect(lines).toEqual(['[backup-check] the check failed: no clock'])
  })

  it('is called from the daemon\'s hourly housekeeping by one import and one call', () => {
    const main = readFileSync(fileURLToPath(new URL('../../daemon/main.ts', import.meta.url)), 'utf8')
    expect(main).toMatch(/^import \{ backupCheck \} from '\.\.\/backup\/overdue\.js'\r?$/m)
    const housekeep = main.slice(main.indexOf('const housekeep = (): void => {'), main.indexOf('const housekeeping = setInterval'))
    expect(housekeep).toContain('void backupCheck({ home: cyncoHome(), now: () => Date.now(), lastPaged, save: savePaged, publish: (p) => ntfy.publish(p, { queueOnFailure: false }) })')
  })
})
