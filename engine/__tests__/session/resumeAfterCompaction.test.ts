/**
 * A compacted conversation, stopped and resumed, is the conversation that was live (R1).
 *
 * A compaction keeps the most recent messages verbatim beside the summary, and
 * pins the original task and the recent requests. Until this test's change the
 * journal held only the summary: `JSONLStore.loadMessages` cleared everything
 * at a compaction record and rebuilt `[Context Summary]` alone. The kept tail
 * was still in the file, as the message records written before the compaction
 * record, which is exactly what the reader threw away, and the summary had left
 * those messages out on purpose. A resumed run therefore continued from a
 * paraphrase of the older turns and none of the newest ones.
 *
 * The real ConversationLoop, its real journal in the suite's private home, the
 * production compaction (`compactOnRequest` -> `compactNow` -> `runCompaction`)
 * and the real `resume`. Only the summary's model call is a stand-in. The
 * acceptance cases of the same boundary are in `resumeAcceptance.test.ts`.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { globalContract } from '../../tools/contract.js'
import {
  type Msg, add, expectVerbatimOnce, fresh, gate, holders, journalAlerts, makeLoop, mark, rawJournal,
  removeTempDirs, resumedFrom, said, stubSummary, textOf, until,
} from './resumeHarness.js'

afterAll(removeTempDirs)
afterEach(() => { globalContract.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('a compacted conversation, resumed', () => {
  it('restores the kept tail, the anchors and the summary, and a message added after them', async () => {
    const loop = makeLoop()
    for (let i = 0; i < 20; i++) add(loop, said(i))

    // 1. Before any compaction a fresh reader restores all twenty.
    expect(fresh(loop)).toEqual(loop.getMessages())
    expectVerbatimOnce(fresh(loop), 0, 19)

    // 2. The production compaction, two recent pairs, a fixed summary of the older part.
    const summary = stubSummary()
    const answer = await loop.compactOnRequest('/compact')
    expect(answer.refused).toBeNull()
    expect(answer.compacted).toBe(true)
    expect(summary.prompts).toHaveLength(1)
    for (let i = 0; i < 16; i++) expect(summary.prompts[0]).toContain(mark(i))
    // The summary leaves the kept tail out on purpose: nothing but the tail itself holds these four.
    for (let i = 16; i < 20; i++) expect(summary.prompts[0]).not.toContain(mark(i))

    // 3. Live: each of the four once, in order, in its role.
    const live = loop.getMessages() as Msg[]
    expectVerbatimOnce(live, 16, 19)
    expect(textOf(live[0])).toContain('SUMMARY OF THE OLDER TURNS')
    // The raw file still has them (they were journalled as they were said): the loss, if any, is the reader's.
    for (let i = 16; i < 20; i++) expect(rawJournal(loop)).toContain(mark(i))

    // A fresh reader of the journal, then the real resume in a new loop.
    expectVerbatimOnce(fresh(loop), 16, 19)
    expect(fresh(loop)).toEqual(live)
    const resumed = resumedFrom(loop)
    expectVerbatimOnce(resumed.getMessages() as Msg[], 16, 19)
    expect(resumed.getMessages()).toEqual(live)

    // 4. One more message: nothing old or new goes missing or doubles.
    add(resumed, said(20))
    expectVerbatimOnce(fresh(resumed), 16, 20)
    expect(fresh(resumed)).toEqual([...live, said(20)])
    expect(resumedFrom(loop).getMessages()).toEqual([...live, said(20)])
  }, 30_000)
})

describe('a compaction that is not applied', () => {
  it('stopped after its summary came back: nothing replaced, nothing journalled, the tracker window still open', async () => {
    const loop = makeLoop()
    for (let i = 0; i < 20; i++) add(loop, said(i))
    const tracker = (loop as any).fileTracker
    tracker.record('src/a.ts', 'Edit')
    const before = loop.getMessages()
    const g = gate()
    stubSummary({ held: g.wait, outlivesStop: true })

    const compaction = loop.compactOnRequest('/compact')
    await until(() => loop.isProcessing, 'the compaction to hold the loop')
    loop.abort()
    g.open()
    expect((await compaction).compacted).toBe(false)

    expect(loop.getMessages()).toEqual(before)
    expect(fresh(loop)).toEqual(before)
    expect(rawJournal(loop)).not.toContain('"compaction"')
    // The edit is still in the window the next summary will be told about.
    expect(tracker.getModifiedFilesThisWindow()).toEqual(['src/a.ts'])
  }, 30_000)

  it('whose summary failed: nothing replaced, nothing journalled, the tracker window still open', async () => {
    const loop = makeLoop()
    for (let i = 0; i < 20; i++) add(loop, said(i))
    const tracker = (loop as any).fileTracker
    tracker.record('src/a.ts', 'Edit')
    const before = loop.getMessages()
    stubSummary({ fails: true })

    expect((await loop.compactOnRequest('/compact')).compacted).toBe(false)

    expect(loop.getMessages()).toEqual(before)
    expect(fresh(loop)).toEqual(before)
    expect(rawJournal(loop)).not.toContain('"compaction"')
    expect(tracker.getModifiedFilesThisWindow()).toEqual(['src/a.ts'])
    expect(journalAlerts(loop)).toEqual([])
  }, 30_000)

  it('whose conversation was swapped for another under it: neither journal and neither tracker is touched', async () => {
    const other = makeLoop()
    for (let i = 100; i < 104; i++) add(other, said(i))
    const loop = makeLoop()
    for (let i = 0; i < 20; i++) add(loop, said(i))
    ;(loop as any).fileTracker.record('src/a.ts', 'Edit')
    const first = loop.getSessionId()
    const firstJournal = loop.getJournal().path
    const g = gate()
    stubSummary({ held: g.wait, outlivesStop: true })

    const compaction = loop.compactOnRequest('/compact')
    await until(() => loop.isProcessing, 'the compaction to hold the loop')
    // resume() has no busy check: the conversation is another one from here on.
    expect(loop.resume(other.getSessionId())).toBe(true)
    ;(loop as any).fileTracker.record('src/b.ts', 'Edit')
    g.open()
    expect((await compaction).compacted).toBe(false)

    expectVerbatimOnce(loop.getMessages() as Msg[], 100, 103)
    expect(holders(loop.getMessages() as Msg[], 0, 19)).toEqual([])
    expect(rawJournal(loop)).not.toContain('"compaction"')
    expect(readFileSync(firstJournal, 'utf-8')).not.toContain('"compaction"')
    // The conversation now held keeps its own window, and none of the one it replaced.
    expect((loop as any).fileTracker.getModifiedFilesThisWindow()).toEqual(['src/b.ts'])
    // The one that was left is whole on disk, for whoever resumes it.
    expect(first).not.toBe(loop.getSessionId())
    const back = makeLoop()
    expect(back.resume(first)).toBe(true)
    expectVerbatimOnce(back.getMessages() as Msg[], 0, 19)
  }, 30_000)
})

describe('a journal that cannot be written', () => {
  it('a lost compaction record: the owner is told, and the file still restores every message said', async () => {
    const loop = makeLoop()
    for (let i = 0; i < 20; i++) add(loop, said(i))
    stubSummary()
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')) })
    const write = vi.spyOn(loop.getJournal(), 'appendCompaction').mockImplementation(() => { throw new Error('ENOSPC: no space left on device') })

    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)
    // Memory is compacted; the file is the conversation as it was before, whole.
    expectVerbatimOnce(loop.getMessages() as Msg[], 16, 19)
    expectVerbatimOnce(fresh(loop), 0, 19)
    expect(journalAlerts(loop)).toHaveLength(1)
    expect(journalAlerts(loop)[0]).toMatchObject({ severity: 'high' })
    expect(journalAlerts(loop)[0].message).toContain('ENOSPC')

    // Said after the failure: journalled after everything before it, and the outage is over.
    add(loop, said(20))
    add(loop, said(21))
    expectVerbatimOnce(fresh(loop), 0, 21)
    expect(logs.filter(l => l.includes('[session] the journal is written again'))).toHaveLength(1)

    // It fails again: a new outage, logged and said again.
    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)
    expect(journalAlerts(loop)).toHaveLength(2)
    expect(logs.filter(l => l.includes('[session] compaction journal failed: ENOSPC'))).toHaveLength(2)
    expectVerbatimOnce(fresh(loop), 0, 21)

    // The disk is back: the next compaction record is the conversation in memory, whatever the file held before.
    write.mockRestore()
    for (let i = 22; i < 30; i++) add(loop, said(i))
    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)
    expect(fresh(loop)).toEqual(loop.getMessages())
    expect(journalAlerts(loop)).toHaveLength(2)
  }, 30_000)

  it('a lost message record: the owner is told once, and later messages are still journalled', async () => {
    const loop = makeLoop()
    add(loop, said(0))
    const write = vi.spyOn(loop.getJournal(), 'appendMessage').mockImplementation(() => { throw new Error('EIO: i/o error') })
    add(loop, said(1))
    add(loop, said(2))
    expect(journalAlerts(loop)).toHaveLength(1)
    expect(journalAlerts(loop)[0].message).toContain('EIO')
    write.mockRestore()
    add(loop, said(3))
    // All four are in memory; the file has what could be written, in order.
    expectVerbatimOnce(loop.getMessages() as Msg[], 0, 3)
    expect(holders(fresh(loop), 0, 3).map(h => h.i)).toEqual([0, 3])
  }, 30_000)
})
