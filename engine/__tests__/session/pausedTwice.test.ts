/**
 * A task paused twice resumes the journal it was in, both times (F334).
 *
 * The daemon learns which journal a run writes from the `[session] Journal:`
 * line of the engine's output (`journalIdIn`, engine/daemon/taskRunner.ts) and
 * hands that id back as `resumeSessionId`. A resumed engine builds its loop
 * first, which announces a fresh, empty journal, and then `resume` goes on in
 * the paused run's journal. `resume` announced nothing, so the daemon kept the
 * empty journal's id: a second pause parked the task under a journal no record
 * was ever written to, and the third start said "could not resume" and began
 * the task again.
 *
 * The real loop, its real journals and the daemon's own parser; the engine's
 * output is the lines the loop really logged.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { journalIdIn } from '../../daemon/taskRunner.js'
import { JSONLStore } from '../../session/jsonlStore.js'
import { type Msg, add, expectVerbatimOnce, makeLoop, removeTempDirs, said } from './resumeHarness.js'

afterAll(removeTempDirs)
afterEach(() => { vi.restoreAllMocks() })

let seq = 0
/** An id in the form the engine gives a session and the daemon reads back: `session-<digits>`. */
const sessionId = (): string => `session-9${Date.now()}${seq++}`

/** What an engine started with `resumeSessionId` prints: the lines of a loop being built and then resuming. */
function startResumed(id: string): { loop: ReturnType<typeof makeLoop>; resumed: boolean; output: string } {
  const lines: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')) })
  const loop = makeLoop()
  const resumed = loop.resume(id)
  log.mockRestore()
  return { loop, resumed, output: lines.join('\n') }
}

describe('the journal id the daemon reads from the engine', () => {
  it('is the last one announced in a piece of output, and null when none is', () => {
    expect(journalIdIn('[session] Journal: C:\\home\\sessions\\session-111.jsonl\n[one-shot] resumed session-77\n[session] Journal: C:\\home\\sessions\\session-77.jsonl')).toBe('session-77')
    expect(journalIdIn('[session] Journal: /home/u/.cynco/sessions/session-5.jsonl')).toBe('session-5')
    expect(journalIdIn('[llama-cpp] Starting: llama-server')).toBeNull()
  })
})

describe('a task paused twice', () => {
  it('is resumed from the same journal the second time, with everything said in both runs', () => {
    // The first run, paused.
    const first = sessionId()
    const journal = new JSONLStore(first)
    for (let i = 0; i < 4; i++) journal.appendMessage(said(i) as any)

    // The second run resumes it, works, and is paused. The daemon parks it under the id it read.
    const second = startResumed(first)
    expect(second.resumed).toBe(true)
    expect(journalIdIn(second.output)).toBe(first)
    add(second.loop, said(4))
    add(second.loop, said(5))

    // The third run is handed that id.
    const third = startResumed(journalIdIn(second.output)!)
    expect(third.resumed).toBe(true)
    expectVerbatimOnce(third.loop.getMessages() as Msg[], 0, 5)
    expect(journalIdIn(third.output)).toBe(first)
  }, 30_000)

  it('whose journal is gone announces the journal it starts over in', () => {
    const gone = sessionId()
    const run = startResumed(gone)
    expect(run.resumed).toBe(false)
    // The loop's own fresh journal: the only one this run writes.
    expect(journalIdIn(run.output)).toMatch(/^session-\d+$/)
    expect(journalIdIn(run.output)).not.toBe(gone)
  }, 30_000)
})
