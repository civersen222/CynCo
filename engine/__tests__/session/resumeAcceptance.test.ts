/**
 * The acceptance cases of a compacted conversation's journal (R1): what a
 * resumed run must find, case by case. The defect and its first reproduction
 * are in `resumeAfterCompaction.test.ts`; the store's own cases in
 * `jsonlDurability.test.ts`.
 *
 * Every case goes through the loop's own writer (`addMessage`), the production
 * compaction and the real `resume`. "Live" is the loop's messages right after
 * the compaction; "resumed" is what a new loop holds after reading the file.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { execSync } from 'child_process'
import { appendFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { globalContract } from '../../tools/contract.js'
import { JSONLStore, PICTURE_NOT_KEPT } from '../../session/jsonlStore.js'
import { RETRIEVAL_TAG } from '../../projects/retrieval.js'
import { createProject } from '../../projects/layout.js'
import { openBinding } from '../../projects/binding.js'
import { setProjectToolContext } from '../../projects/tools.js'
import {
  type Msg, add, expectToolPairs, expectVerbatimOnce, fresh, makeLoop, mark, rawJournal, records,
  removeTempDirs, resumedFrom, said, stubSummary, tempDir, textOf, textProvider,
} from './resumeHarness.js'

afterAll(removeTempDirs)
afterEach(() => { globalContract.clear(); setProjectToolContext(null); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const user = (text: string): Msg => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = (text: string): Msg => ({ role: 'assistant', content: [{ type: 'text', text }] })
const calls = (...ids: string[]): Msg => ({ role: 'assistant', content: ids.map(id => ({ type: 'tool_use', id, name: 'Read', input: { file_path: `src/${id}.ts` } })) })
const answers = (...pairs: [string, string][]): Msg => ({ role: 'user', content: pairs.map(([id, text]) => ({ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] })) })
const startsWith = (messages: Msg[], label: string): Msg[] => messages.filter(m => textOf(m).startsWith(label))

describe('a compacted conversation, resumed: acceptance', () => {
  it('two compactions and a message after each: the second record alone is the conversation', async () => {
    const loop = makeLoop()
    stubSummary()
    for (let i = 0; i < 20; i++) add(loop, said(i))
    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)
    for (let i = 20; i < 32; i++) add(loop, said(i))
    expect(fresh(loop)).toEqual(loop.getMessages())
    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)

    const live = loop.getMessages() as Msg[]
    expect(records(loop).filter(r => r.type === 'compaction')).toHaveLength(2)
    expectVerbatimOnce(live, 28, 31)
    expect(fresh(loop)).toEqual(live)
    const resumed = resumedFrom(loop)
    expect(resumed.getMessages()).toEqual(live)
    // The original task is pinned once, under one label, after two compactions and a resume.
    expect(startsWith(resumed.getMessages() as Msg[], '[Pinned original task]').map(textOf)).toEqual([`[Pinned original task]\n${textOf(said(0))}`])

    add(resumed, said(32))
    expect(fresh(resumed)).toEqual([...live, said(32)])
    expectVerbatimOnce(fresh(resumed), 28, 32)
  }, 30_000)

  it('pinned owner instructions and the task\'s commits come back from the file, not from the live contract', async () => {
    const repo = tempDir('resume-commit-facts-')
    const run = (c: string): string => execSync(c, { cwd: repo, stdio: 'pipe' }).toString().trim()
    run('git init -q'); run('git config user.email t@t.t'); run('git config user.name t')
    writeFileSync(join(repo, 'app.ts'), 'export const a = 1\n')
    run('git add -A'); run('git commit -q -m "base commit before the task"')
    const base = run('git rev-parse HEAD')
    writeFileSync(join(repo, 'fix.ts'), 'export const fixed = true\n')
    run('git add -A'); run('git commit -q -m "restore the deleted cases"')

    const loop = makeLoop({ cwd: repo })
    globalContract.create('Keep the API', 'OWNER BRIEF: keep the public API stable and never delete a test.', ['the API is unchanged'], 'harness')
    globalContract.setBaseline(base)
    stubSummary()
    for (let i = 0; i < 20; i++) add(loop, said(i))
    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)
    const live = loop.getMessages() as Msg[]

    // The contract of the live process is gone with it; the journal is all a resumed run has.
    globalContract.clear()
    const resumed = resumedFrom(loop).getMessages() as Msg[]
    expect(resumed).toEqual(live)
    expect(startsWith(resumed, '[Pinned Contract]').map(m => [m.role, textOf(m)])).toEqual([['system', '[Pinned Contract]\nOWNER BRIEF: keep the public API stable and never delete a test.']])
    expect(startsWith(resumed, '[Pinned original task]')).toHaveLength(1)
    // Requests 8, 10, 12 and 14: the recent ones that the kept tail (16..19) does not already hold.
    expect(startsWith(resumed, '[Pinned user request]').map(m => m.role)).toEqual(['user', 'user', 'user', 'user'])
    const commits = startsWith(resumed, '[Committed so far in this task]')
    expect(commits).toHaveLength(1)
    expect(textOf(commits[0])).toContain('restore the deleted cases')
    expect(textOf(commits[0])).toContain('fix.ts')
    expect(textOf(commits[0])).not.toContain('base commit before the task')
  }, 60_000)

  it('the file operations journalled with a compaction are the resumed tracker, across two compactions', async () => {
    const loop = makeLoop()
    stubSummary()
    const tracker = (loop as any).fileTracker
    tracker.record('src/a.ts', 'Edit')
    tracker.record('src/b.ts', 'Read')
    for (let i = 0; i < 20; i++) add(loop, said(i))
    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)
    tracker.record('src/c.ts', 'Write')
    for (let i = 20; i < 32; i++) add(loop, said(i))
    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)

    const resumed = resumedFrom(loop)
    expect((resumed as any).fileTracker.getModifiedFiles()).toEqual(['src/a.ts', 'src/c.ts'])
    expect((resumed as any).fileTracker.getReadFiles()).toEqual(['src/b.ts'])
    // The summary message names them as the live one does.
    expect(textOf(resumed.getMessages()[0] as Msg)).toBe(textOf(loop.getMessages()[0] as Msg))
    expect(textOf(resumed.getMessages()[0] as Msg)).toContain('src/c.ts')
  }, 30_000)

  it('the limit: an operation after the last compaction is in no record, and a resumed tracker does not have it', async () => {
    const loop = makeLoop()
    stubSummary()
    const tracker = (loop as any).fileTracker
    tracker.record('src/a.ts', 'Edit')
    for (let i = 0; i < 20; i++) add(loop, said(i))
    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)
    tracker.record('src/late.ts', 'Edit')
    add(loop, said(20))

    expect((resumedFrom(loop) as any).fileTracker.getModifiedFiles()).toEqual(['src/a.ts'])
  }, 30_000)

  it('tool calls and their results: a pair across the cut, several calls in one message, a call still open', async () => {
    const loop = makeLoop()
    stubSummary()
    add(loop, user('the task: read the three modules and say what they export'))
    for (let i = 1; i < 15; i++) add(loop, said(i))
    add(loop, calls('call_A', 'call_B'))                                    // 15: before the positional cut
    add(loop, answers(['call_A', 'exports a'], ['call_B', 'exports b']))    // 16: the cut lands here
    add(loop, calls('call_C', 'call_D'))                                    // 17
    add(loop, answers(['call_C', 'L'.repeat(10_000)], ['call_D', 'exports d'])) // 18: a long result
    add(loop, calls('call_E'))                                              // 19: its result is not in yet
    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)

    // Live: the cut moved back to the calls of the results it kept, and the long result was trimmed.
    const live = loop.getMessages() as Msg[]
    const liveIds = live.flatMap(m => m.content).filter(b => b.type === 'tool_use').map(b => b.id)
    expect(liveIds).toEqual(['call_A', 'call_B', 'call_C', 'call_D', 'call_E'])
    const longLive = live.flatMap(m => m.content).find(b => b.type === 'tool_result' && b.tool_use_id === 'call_C')
    expect(longLive.content[0].text.length).toBeLessThan(5_000)
    expect(longLive.content[0].text).toContain('[trimmed 6000 chars]')
    expect(fresh(loop)).toEqual(live)

    // Stopped here, with call_E unanswered: the resumed run closes it once, and says it did not see a result.
    const stopped = resumedFrom(loop)
    const closed = stopped.getMessages() as Msg[]
    expect(closed.slice(0, -1)).toEqual(live)
    // Written with addMessage alone, as no turn writes it: no receipt, so nothing is claimed about call_E (R2).
    const repaired = closed[closed.length - 1]
    expect(repaired.content).toHaveLength(1)
    expect(repaired.content[0]).toMatchObject({ type: 'tool_result', tool_use_id: 'call_E', is_error: true })
    expect(String(repaired.content[0].content)).toMatch(/^No record says whether this call ran/)
    expect(expectToolPairs(closed)).toEqual(liveIds)
    // A second resume finds the call closed and adds nothing.
    expect(resumedFrom(loop).getMessages()).toEqual(closed)
    expect(fresh(loop)).toEqual(closed)
  }, 30_000)

  it('a result that arrives after the compaction pairs with the call the record kept', async () => {
    const loop = makeLoop()
    stubSummary()
    for (let i = 0; i < 19; i++) add(loop, said(i))
    add(loop, calls('call_X', 'call_Y'))
    // An in-turn compaction runs here: the calls are pushed, their results are not in yet.
    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)
    add(loop, answers(['call_X', 'x'], ['call_Y', 'y']))
    add(loop, assistant('both read.'))

    const resumed = resumedFrom(loop).getMessages() as Msg[]
    expect(resumed).toEqual(loop.getMessages())
    expect(expectToolPairs(resumed)).toEqual(['call_X', 'call_Y'])
    expect(JSON.stringify(resumed)).not.toContain('interrupted')
  }, 30_000)

  it('an instruction said twice is kept twice: nothing is deduplicated by its text', async () => {
    const loop = makeLoop()
    stubSummary()
    for (let i = 0; i < 16; i++) add(loop, said(i))
    add(loop, user('run the tests again'))
    add(loop, assistant('3 failed'))
    add(loop, user('run the tests again'))
    add(loop, assistant('all pass'))
    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)

    const resumed = resumedFrom(loop).getMessages() as Msg[]
    expect(resumed).toEqual(loop.getMessages())
    expect(resumed.filter(m => textOf(m) === 'run the tests again')).toHaveLength(2)
    expect(resumed.slice(-4).map(textOf)).toEqual(['run the tests again', '3 failed', 'run the tests again', 'all pass'])
  }, 30_000)

  it('a picture and the per-turn project knowledge stay in memory: the file has neither', async () => {
    const loop = makeLoop()
    stubSummary()
    const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJDREVGR0g=' } }
    for (let i = 0; i < 16; i++) add(loop, said(i))
    add(loop, user('what is on this photo?'))
    add(loop, calls('call_P'))
    add(loop, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_P', content: [{ type: 'text', text: 'a screenshot' }] }] })
    // As the loop does it (injectProjectRetrieval): the picture goes on the journalled message in
    // memory only, and the knowledge block is spliced in before that message and replaced each turn.
    const inMemory = (loop as any).messages as Msg[]
    inMemory[16].content.push(picture)
    inMemory[18].content[0].content.push(picture)
    inMemory.splice(16, 0, { role: 'system', content: [{ type: 'text', text: `${RETRIEVAL_TAG}\nRelevant passages from this project.\n[1] the private notes` }] })
    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)

    // Live keeps both, in the kept tail: the knowledge block, the photo, the call, its result.
    const live = loop.getMessages() as Msg[]
    expect(JSON.stringify(live).split('QUJDREVGR0g=')).toHaveLength(3)
    expect(live.slice(-4).map(m => m.role)).toEqual(['system', 'user', 'assistant', 'user'])
    expect(textOf(live[live.length - 4]).startsWith(RETRIEVAL_TAG)).toBe(true)
    // The file has neither.
    expect(rawJournal(loop)).not.toContain('QUJDREVGR0g=')
    expect(rawJournal(loop)).not.toContain('the private notes')
    // Resumed: the conversation, with a line where each picture was and no knowledge block.
    const expected = live
      .filter(m => !textOf(m).startsWith(RETRIEVAL_TAG))
      .map(m => JSON.parse(JSON.stringify(m).replaceAll(JSON.stringify(picture), JSON.stringify({ type: 'text', text: PICTURE_NOT_KEPT }))))
    const resumed = resumedFrom(loop).getMessages() as Msg[]
    expect(resumed).toEqual(expected)
    expect(JSON.stringify(resumed).split(PICTURE_NOT_KEPT)).toHaveLength(3)
  }, 30_000)

  it('a compaction the loop makes on its own (pre-turn) journals through the same door as /compact', async () => {
    // 20 messages of 11,000 characters are about 55,000 estimated tokens: over the pre-turn
    // threshold (0.4 of the 131,072-token window) and, once compacted, far under every later one,
    // so the turn compacts once.
    const provider = textProvider('the answer.')
    const loop = makeLoop({ provider })
    const summary = stubSummary()
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')) })
    for (let i = 0; i < 20; i++) add(loop, { role: said(i).role, content: [{ type: 'text', text: `${mark(i)} ${'x'.repeat(11_000)}` }] })

    await loop.handleUserMessage(`${mark(20)} what is left to do?`)

    expect(logs.some(l => l.startsWith('[compact] pre-turn: →'))).toBe(true)
    expect(summary.prompts).toHaveLength(1)
    expect(provider.requests.length).toBeGreaterThan(0)
    const compactions = records(loop).filter(r => r.type === 'compaction')
    expect(compactions).toHaveLength(1)
    // The record holds the tail the turn went on from: the new request and the three before it.
    // (The request is also the brief of the contract the turn made for it, pinned as a system message.)
    const said17to20 = (messages: Msg[]): Msg[] => messages.filter(m => m.role !== 'system')
    expectVerbatimOnce(said17to20(compactions[0].data.kept as Msg[]), 17, 20)
    expect(startsWith(compactions[0].data.kept as Msg[], '[Pinned Contract]')).toHaveLength(1)
    // After the turn: the tail, the request and the reply, each once, for a fresh reader as in memory.
    for (const messages of [loop.getMessages() as Msg[], fresh(loop), resumedFrom(loop).getMessages() as Msg[]]) {
      expectVerbatimOnce(said17to20(messages), 17, 20)
      expect(messages.filter(m => m.role === 'assistant' && textOf(m) === 'the answer.')).toHaveLength(1)
    }
    // What the turn put into memory alone (a per-turn context block) is the only difference from the file.
    expect(said17to20(fresh(loop))).toEqual(said17to20(loop.getMessages() as Msg[]))
  }, 60_000)

  it('repeated compactions: a record is the conversation it leaves, and does not grow from one to the next', async () => {
    const loop = makeLoop()
    stubSummary()
    let next = 0
    const sizes: number[] = []
    const kept: number[] = []
    for (let round = 0; round < 6; round++) {
      for (let k = 0; k < 12; k++) add(loop, said(next++))
      expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)
      const last = records(loop).filter(r => r.type === 'compaction').pop()!
      sizes.push(JSON.stringify(last).length)
      kept.push(last.data.kept.length)
      expect(fresh(loop)).toEqual(loop.getMessages())
    }
    // At most the original task, six recent requests and the four-message tail.
    expect(Math.max(...kept)).toBeLessThanOrEqual(11)
    // From the second record on the size is flat: nothing piles up across compactions.
    for (const size of sizes.slice(2)) expect(Math.abs(size - sizes[1])).toBeLessThan(sizes[1] * 0.05)
    // No pinned label on a pinned label (F257), in the file as in memory.
    expect(rawJournal(loop)).not.toContain('[Pinned original task]\\n[Pinned')
    expect(rawJournal(loop)).not.toContain('[Pinned user request]\\n[Pinned')
    // Measured on 2026-12-17: 2312, then 2602 characters each; 8 kept messages, then 9.
    expect(kept.slice(1)).toEqual([9, 9, 9, 9, 9])
  }, 60_000)

  it('a journal from before R1 resumes as it always did: the summary, then what was said after it', async () => {
    const legacy = new JSONLStore(`r1-legacy-${process.pid}-${Date.now()}`)
    const fileOps = JSON.stringify([{ path: 'src/a.ts', tool: 'Edit', timestamp: 1 }])
    writeFileSync(legacy.path, [
      { type: 'message', timestamp: 1, data: said(0) },
      { type: 'message', timestamp: 2, data: said(1) },
      { type: 'compaction', timestamp: 3, data: { summary: 'OLD SUMMARY', fileOps } },
      { type: 'message', timestamp: 4, data: said(2) },
    ].map(r => JSON.stringify(r)).join('\n') + '\n')

    const loop = makeLoop()
    expect(loop.resume(legacy.path.replace(/^.*[\\/]/, '').replace(/\.jsonl$/, ''))).toBe(true)
    expect(loop.getMessages()).toEqual([{ role: 'system', content: [{ type: 'text', text: '[Context Summary]\nOLD SUMMARY' }] }, said(2)])
    expect((loop as any).fileTracker.getModifiedFiles()).toEqual(['src/a.ts'])
    // It goes on in the same file, and its next compaction is a record of the new kind.
    stubSummary()
    for (let i = 3; i < 12; i++) add(loop, said(i))
    expect((await loop.compactOnRequest('/compact')).compacted).toBe(true)
    expect(resumedFrom(loop).getMessages()).toEqual(loop.getMessages())
  }, 30_000)

  it('a journal whose last record was cut off resumes from the records before it, and goes on', async () => {
    const loop = makeLoop()
    for (let i = 0; i < 4; i++) add(loop, said(i))
    appendFileSync(loop.getJournal().path, JSON.stringify({ type: 'message', timestamp: 5, data: said(4) }).slice(0, 50))

    const resumed = resumedFrom(loop)
    expectVerbatimOnce(resumed.getMessages() as Msg[], 0, 3)
    add(resumed, said(5))
    add(resumed, said(6))
    expect(fresh(resumed)).toEqual([said(0), said(1), said(2), said(3), said(5), said(6)])
  }, 30_000)
})

describe('a conversation the loop swaps in', () => {
  it('a project chat starts with a tracker of its own, and leaving it starts another', async () => {
    const loop = makeLoop()
    ;(loop as any).fileTracker.record('src/coding.ts', 'Edit')
    const home = tempDir('resume-switch-home-')
    const slug = createProject(home, { name: 'Switch', instructions: 'Metric.' }).slug
    const b = await openBinding({ home, slug, embed: null, embedModel: 'none', contextLength: 32768 })
    if (!b.ok) throw new Error(b.reason)

    await loop.startProjectSession(b.binding, b.messages)
    expect((loop as any).fileTracker.getModifiedFiles()).toEqual([])
    ;(loop as any).fileTracker.record('notes/plan.md', 'Write')

    await loop.startProjectSession(null)
    expect((loop as any).fileTracker.getModifiedFiles()).toEqual([])
    // What the governance session row records as `filesChanged` is unchanged by that: the files
    // this engine modified since it started, in every conversation it held, each counted once.
    ;(loop as any).fileTracker.record('src/coding.ts', 'Edit')
    ;(loop as any).fileTracker.record('src/second.ts', 'Edit')
    expect(loop.modifiedFileCount()).toBe(3)
  }, 30_000)
})
