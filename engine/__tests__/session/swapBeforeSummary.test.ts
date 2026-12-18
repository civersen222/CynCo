/**
 * A conversation swapped under a compaction before its summary was asked for (R1, review of F334).
 *
 * A compaction has two waits: it measures the task's commits (a git call) and
 * then asks for the summary. `compactNow` noted which conversation it was
 * compacting before the first wait and handed the compressor whatever the loop
 * held after it. Swapped in between, the compressor was given the other
 * conversation: a summary was asked of it, the rejection handed that same
 * array back, and `compactNow`, comparing it with the one it had noted,
 * reported a compaction that had replaced nothing.
 *
 * The real loop; the commit measurement is held open so the swap lands in it.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'fs'
import { globalContract } from '../../tools/contract.js'
import {
  type Msg, add, expectVerbatimOnce, gate, holders, makeLoop, rawJournal, removeTempDirs, said, stubSummary, until,
} from './resumeHarness.js'

const git = vi.hoisted(() => ({ hold: null as Promise<void> | null, asked: 0 }))
vi.mock('../../training/gitFacts.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../training/gitFacts.js')>()
  return {
    ...real,
    commitsSince: async (...args: Parameters<typeof real.commitsSince>) => {
      git.asked++
      if (git.hold) await git.hold
      return real.commitsSince(...args)
    },
  }
})

afterAll(removeTempDirs)
afterEach(() => { git.hold = null; git.asked = 0; globalContract.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('a compaction whose conversation is swapped while its commits are measured', () => {
  it('asks for no summary, reports nothing compacted and touches neither conversation', async () => {
    const other = makeLoop()
    for (let i = 100; i < 110; i++) add(other, said(i))
    const loop = makeLoop()
    for (let i = 0; i < 20; i++) add(loop, said(i))
    ;(loop as any).fileTracker.record('src/a.ts', 'Edit')
    const firstJournal = loop.getJournal().path
    const summary = stubSummary()
    const g = gate()
    git.hold = g.wait

    const compaction = loop.compactOnRequest('/compact')
    await until(() => git.asked === 1, 'the commit measurement to start')
    // resume() has no busy check: the conversation is another one from here on.
    expect(loop.resume(other.getSessionId())).toBe(true)
    ;(loop as any).fileTracker.record('src/b.ts', 'Edit')
    g.open()
    const answer = await compaction

    expect(answer.compacted).toBe(false)
    expect(summary.prompts).toEqual([])
    expectVerbatimOnce(loop.getMessages() as Msg[], 100, 109)
    expect(holders(loop.getMessages() as Msg[], 0, 19)).toEqual([])
    expect(rawJournal(loop)).not.toContain('"compaction"')
    expect(readFileSync(firstJournal, 'utf-8')).not.toContain('"compaction"')
    expect((loop as any).fileTracker.getModifiedFilesThisWindow()).toEqual(['src/b.ts'])
  }, 30_000)
})
