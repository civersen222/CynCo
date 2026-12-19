/**
 * A resumed run is told what is known about a tool call that has no result, and nothing more (R2).
 *
 * The loop journals a reply's tool calls when the reply ends and their results
 * together when the whole batch is done. A run paused or killed in between
 * leaves calls with no result, and until R2 a resumed run told the model that
 * every one of them "was interrupted before it ran" and to re-issue it: a
 * Write whose file was already on disk, a command that had finished, a call
 * still waiting for the user's approval, all alike. The model then repeated
 * what had already happened.
 *
 * The journal now keeps a receipt per call (listed with its reply, asked for
 * approval, started, its result), and the repair says what those show: the
 * recorded result itself; that a call did not run; that it was waiting for
 * approval; that it was running and its effect is unknown (with what the
 * disk shows for a Write); or, with no receipt, that nothing is known.
 *
 * Real journals in the suite's home, the real `resume`, real files on disk.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { JSONLStore } from '../../session/jsonlStore.js'
import { type Msg, fresh, makeLoop, removeTempDirs, tempDir, textOf } from './resumeHarness.js'

afterAll(removeTempDirs)
afterEach(() => { vi.restoreAllMocks() })

let seq = 0
const newId = (): string => `r2-${process.pid}-${Date.now()}-${seq++}`

const ask: Msg = { role: 'user', content: [{ type: 'text', text: 'write the notes, run the build, read the log' }] }
const write = (id: string, file: string, content: string) => ({ type: 'tool_use', id, name: 'Write', input: { file_path: file, content } })
const bash = (id: string, command: string) => ({ type: 'tool_use', id, name: 'Bash', input: { command } })
const read = (id: string, file: string) => ({ type: 'tool_use', id, name: 'Read', input: { file_path: file } })
const result = (id: string, text: string, isError = false) => ({ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], ...(isError ? { is_error: true } : {}) })

/** A journal as the loop leaves it when the run stops mid-batch: the reply's calls, and the receipts written so far. */
function journal(calls: any[], receipts: (s: JSONLStore) => void): string {
  const id = newId()
  const s = new JSONLStore(id)
  s.appendMessage(ask as any)
  s.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'On it.' }, ...calls] } as any)
  receipts(s)
  return id
}

/** The resumed conversation's last message: the answers the repair gave, by call id. */
function answers(sessionId: string, cwd: string): { messages: Msg[]; byId: Map<string, any> } {
  const loop = makeLoop({ cwd })
  expect(loop.resume(sessionId)).toBe(true)
  const messages = loop.getMessages() as Msg[]
  const last = messages[messages.length - 1]
  expect(last.role).toBe('user')
  return { messages, byId: new Map(last.content.map((b: any) => [b.tool_use_id, b])) }
}
const said = (block: any): string => (Array.isArray(block.content) ? block.content.map((b: any) => b.text).join(' ') : String(block.content))

describe('a call with no result in the journal, resumed', () => {
  it('a partly completed batch: the finished call gets its own result, the running one an unknown effect, the next one did not run', () => {
    const cwd = tempDir('r2-batch-')
    writeFileSync(join(cwd, 'notes.md'), 'the notes')
    const sid = journal([write('w1', 'notes.md', 'the notes'), bash('b1', 'npm run build'), read('r1', 'build.log')], s => {
      s.appendToolReceipt({ event: 'listed', ids: ['w1', 'b1', 'r1'] })
      s.appendToolReceipt({ event: 'started', id: 'w1' })
      s.appendToolReceipt({ event: 'result', id: 'w1', result: result('w1', 'File written: notes.md (9 bytes)') as any })
      s.appendToolReceipt({ event: 'started', id: 'b1' })
    })
    const { messages, byId } = answers(sid, cwd)

    // Every call answered once, in the order of the calls, under its own id.
    expect(messages[messages.length - 1].content.map((b: any) => b.tool_use_id)).toEqual(['w1', 'b1', 'r1'])
    // The Write finished: its own result, as it was recorded, and not an error.
    expect(byId.get('w1')).toEqual(result('w1', 'File written: notes.md (9 bytes)'))
    // The build was running: what it did is not known, and it is not to be repeated blindly.
    expect(byId.get('b1').is_error).toBe(true)
    expect(said(byId.get('b1'))).toMatch(/was running when the run was paused or stopped/)
    expect(said(byId.get('b1'))).toMatch(/not known/)
    expect(said(byId.get('b1'))).toMatch(/do not repeat it blindly/)
    expect(said(byId.get('b1'))).not.toMatch(/before it ran|did not run/)
    // The Read never started: that much the receipts establish.
    expect(byId.get('r1').is_error).toBe(true)
    expect(said(byId.get('r1'))).toMatch(/did not run/)
    expect(said(byId.get('r1'))).not.toMatch(/not known/)
  })

  it('a write that reached the disk before its result was saved: the file is looked at, and it is said', () => {
    const cwd = tempDir('r2-write-')
    writeFileSync(join(cwd, 'notes.md'), 'the notes')
    const sid = journal([write('w1', 'notes.md', 'the notes')], s => {
      s.appendToolReceipt({ event: 'listed', ids: ['w1'] })
      s.appendToolReceipt({ event: 'started', id: 'w1' })
    })
    const text = said(answers(sid, cwd).byId.get('w1'))
    expect(text).toMatch(/was running when the run was paused or stopped/)
    expect(text).toContain('notes.md')
    expect(text).toMatch(/now holds exactly the content this call writes/)
    expect(text).not.toMatch(/did not run|before it ran/)
  })

  it('a write that did not reach the disk, and one whose file holds something else', () => {
    const cwd = tempDir('r2-write-not-')
    writeFileSync(join(cwd, 'half.md'), 'the no')
    const sid = journal([write('w1', 'missing.md', 'the notes'), write('w2', 'half.md', 'the notes')], s => {
      s.appendToolReceipt({ event: 'listed', ids: ['w1', 'w2'] })
      s.appendToolReceipt({ event: 'started', id: 'w1' })
      s.appendToolReceipt({ event: 'started', id: 'w2' })
    })
    const { byId } = answers(sid, cwd)
    expect(said(byId.get('w1'))).toMatch(/missing\.md.*does not exist/)
    expect(said(byId.get('w2'))).toMatch(/half\.md.*does not hold the content this call writes/)
    expect(said(byId.get('w2'))).toMatch(/Read the file before/)
    expect(existsSync(join(cwd, 'missing.md'))).toBe(false)
  })

  it('an interrupted read: unknown like any other, and safe to run again', () => {
    const cwd = tempDir('r2-read-')
    const sid = journal([read('r1', 'build.log')], s => {
      s.appendToolReceipt({ event: 'listed', ids: ['r1'] })
      s.appendToolReceipt({ event: 'started', id: 'r1' })
    })
    const text = said(answers(sid, cwd).byId.get('r1'))
    expect(text).toMatch(/was running when the run was paused or stopped/)
    expect(text).toMatch(/only reads, so running it again is safe/)
    expect(text).not.toMatch(/do not repeat it blindly/)
  })

  it('a call waiting for the user\'s approval: it did not run, and asking again is what happens next', () => {
    const cwd = tempDir('r2-asked-')
    const sid = journal([bash('b1', 'git push')], s => {
      s.appendToolReceipt({ event: 'listed', ids: ['b1'] })
      s.appendToolReceipt({ event: 'asked', id: 'b1' })
    })
    const text = said(answers(sid, cwd).byId.get('b1'))
    expect(text).toMatch(/waiting for the user's approval/)
    expect(text).toMatch(/did not run/)
    expect(text).toMatch(/ask for approval again/)
  })

  it('recorded refusals, failures and denials come back as they were recorded', () => {
    const cwd = tempDir('r2-recorded-')
    const refused = result('b1', 'Refused: writes outside the project', true)
    const failed = result('b2', 'exit 1: 3 tests failed', true)
    const denied = result('w1', 'Tool call denied by user: Write', true)
    const sid = journal([bash('b1', 'rm -rf /x'), bash('b2', 'npm test'), write('w1', 'a.md', 'a'), read('r1', 'a.md')], s => {
      s.appendToolReceipt({ event: 'listed', ids: ['b1', 'b2', 'w1', 'r1'] })
      s.appendToolReceipt({ event: 'result', id: 'b1', result: refused as any })
      s.appendToolReceipt({ event: 'started', id: 'b2' })
      s.appendToolReceipt({ event: 'result', id: 'b2', result: failed as any })
      s.appendToolReceipt({ event: 'asked', id: 'w1' })
      s.appendToolReceipt({ event: 'result', id: 'w1', result: denied as any })
    })
    const { byId } = answers(sid, cwd)
    expect(byId.get('b1')).toEqual(refused)
    expect(byId.get('b2')).toEqual(failed)
    expect(byId.get('w1')).toEqual(denied)
    expect(said(byId.get('r1'))).toMatch(/did not run/)
  })

  it('a journal with no receipt for the calls: nothing is claimed either way', () => {
    const cwd = tempDir('r2-none-')
    const sid = journal([write('w1', 'notes.md', 'the notes'), read('r1', 'notes.md')], () => {})
    const { byId } = answers(sid, cwd)
    for (const id of ['w1', 'r1']) {
      expect(said(byId.get(id))).toMatch(/No record says whether this call ran/)
      expect(said(byId.get(id))).not.toMatch(/did not run|before it ran/)
    }
    expect(said(byId.get('w1'))).toMatch(/do not repeat it blindly/)
    expect(said(byId.get('r1'))).toMatch(/only reads, so running it again is safe/)
  })

  it('a call of the last reply answered by a message after it is left alone; the one still open is answered after that message', () => {
    // The output-cap path: one call cut off and answered at once (dropToolBatch), the other run in the batch.
    const cwd = tempDir('r2-partial-')
    const sid = journal([write('w1', 'a.md', 'a'), write('w2', 'b.md', 'b')], s => {
      s.appendToolReceipt({ event: 'listed', ids: ['w1', 'w2'] })
      s.appendMessage({ role: 'user', content: [result('w2', 'Not run: its arguments were cut off', true)] } as any)
      s.appendToolReceipt({ event: 'started', id: 'w1', cwd })
    })
    const { messages, byId } = answers(sid, cwd)
    expect([...byId.keys()]).toEqual(['w1'])
    expect(said(byId.get('w1'))).toMatch(/was running when the run was paused or stopped/)
    // The cut call keeps its own answer, once; the repair comes after it.
    const ids = messages.flatMap(m => m.content).filter((b: any) => b.type === 'tool_result').map((b: any) => b.tool_use_id)
    expect(ids).toEqual(['w2', 'w1'])
  })

  it('an id a server uses again in a later reply: only the receipts after that reply are its own', () => {
    const cwd = tempDir('r2-reused-')
    const id = newId()
    const s = new JSONLStore(id)
    s.appendMessage(ask as any)
    // An earlier reply's call_0, which ran and was answered.
    s.appendMessage({ role: 'assistant', content: [read('call_0', 'a.md')] } as any)
    s.appendToolReceipt({ event: 'listed', ids: ['call_0'] })
    s.appendToolReceipt({ event: 'asked', id: 'call_0' })
    s.appendToolReceipt({ event: 'started', id: 'call_0', cwd })
    s.appendToolReceipt({ event: 'result', id: 'call_0', result: result('call_0', 'contents of a.md') as any })
    s.appendMessage({ role: 'user', content: [result('call_0', 'contents of a.md')] } as any)
    // A later reply's call_0, which never started.
    s.appendMessage({ role: 'assistant', content: [bash('call_0', 'npm run deploy')] } as any)
    s.appendToolReceipt({ event: 'listed', ids: ['call_0'] })
    const text = said(answers(id, cwd).byId.get('call_0'))
    expect(text).toMatch(/did not run: the run was paused or stopped before it started/)
    expect(text).not.toMatch(/contents of a\.md|approval/)
  })

  it('a Write is looked for in the folder it ran in, and nothing is said when that folder is gone', () => {
    const ranIn = tempDir('r2-ranin-')
    const elsewhere = tempDir('r2-resumedin-')
    writeFileSync(join(ranIn, 'notes.md'), 'the notes')
    const sid = journal([write('w1', 'notes.md', 'the notes'), write('w2', 'notes.md', 'the notes')], s => {
      s.appendToolReceipt({ event: 'listed', ids: ['w1', 'w2'] })
      s.appendToolReceipt({ event: 'started', id: 'w1', cwd: ranIn })
      s.appendToolReceipt({ event: 'started', id: 'w2', cwd: join(ranIn, 'a-worktree-since-removed') })
    })
    const { byId } = answers(sid, elsewhere)
    expect(said(byId.get('w1'))).toMatch(/now holds exactly the content this call writes/)
    expect(said(byId.get('w2'))).not.toMatch(/does not exist|now holds|does not hold/)
    expect(said(byId.get('w2'))).toMatch(/do not repeat it blindly/)
  })

  it('a line that is JSON but not a record is skipped and counted, like a cut one', () => {
    const cwd = tempDir('r2-notrecord-')
    const sid = journal([read('r1', 'a.md')], s => {
      appendFileSync(s.path, 'null\n[]\n42\n')
      s.appendToolReceipt({ event: 'listed', ids: ['r1'] })
    })
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')) })
    expect(said(answers(sid, cwd).byId.get('r1'))).toMatch(/did not run/)
    expect(logs.some(l => l.includes('3 unreadable record(s) skipped'))).toBe(true)
  })

  it('a second resume finds the calls answered and adds nothing; the file holds each answer once', () => {
    const cwd = tempDir('r2-twice-')
    const sid = journal([write('w1', 'notes.md', 'the notes'), bash('b1', 'npm run build')], s => {
      s.appendToolReceipt({ event: 'listed', ids: ['w1', 'b1'] })
      s.appendToolReceipt({ event: 'started', id: 'w1' })
      s.appendToolReceipt({ event: 'result', id: 'w1', result: result('w1', 'File written: notes.md (9 bytes)') as any })
      s.appendToolReceipt({ event: 'started', id: 'b1' })
    })
    const first = answers(sid, cwd).messages
    const again = makeLoop({ cwd })
    expect(again.resume(sid)).toBe(true)
    expect(again.getMessages()).toEqual(first)
    const answered = (again.getMessages() as Msg[]).flatMap(m => m.content).filter((b: any) => b.type === 'tool_result').map((b: any) => b.tool_use_id)
    expect(answered).toEqual(['w1', 'b1'])
    // The receipts are not messages: a fresh reader rebuilds only the conversation.
    expect(fresh(again).map(textOf).filter(t => t.includes('receipt'))).toEqual([])
  })
})
