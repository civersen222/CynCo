/**
 * The receipts a real turn writes, and what a run stopped mid-batch resumes to (R2).
 *
 * The real loop runs real tools (Write, Bash, Read) in a temp folder for a
 * stand-in model. A kill is a process ending with the journal as it was at that
 * moment: the test copies the journal file while a call is still running and
 * resumes the copy through the real `resume`. The receipt-by-receipt cases are
 * in `interruptedCall.test.ts`.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { Provider, ModelCapabilities, CompletionRequest } from '../../provider.js'
import type { StreamEvent } from '../../types.js'
import { JSONLStore } from '../../session/jsonlStore.js'
import { globalContract } from '../../tools/contract.js'
import { type Msg, eventsOf, makeLoop, records, removeTempDirs, tempDir, textOf, until } from './resumeHarness.js'

afterAll(removeTempDirs)
afterEach(() => { globalContract.clear(); vi.restoreAllMocks() })

type Call = { id: string; name: string; input: Record<string, unknown> }

/** A stand-in model: each call answers the next reply in `replies`, tool calls or text, as a real stream does. */
function scripted(replies: (Call[] | string)[]): Provider & { requests: CompletionRequest[] } {
  const requests: CompletionRequest[] = []
  return {
    name: 'mock',
    requests,
    async healthCheck() { return true },
    async listModels() { return [] },
    async probeCapabilities(): Promise<ModelCapabilities> {
      return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true }
    },
    async complete() { throw new Error('not implemented') },
    async *stream(r: CompletionRequest): AsyncGenerator<StreamEvent> {
      requests.push(r)
      const reply = replies[Math.min(requests.length - 1, replies.length - 1)]
      yield { type: 'message_start', message: { id: `m${requests.length}`, model: 'test-model', usage: { input_tokens: 10, output_tokens: 0 } } } as any
      if (typeof reply === 'string') {
        yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } as any
        yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } } as any
        yield { type: 'content_block_stop', index: 0 } as any
        yield { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } } as any
      } else {
        for (const [index, c] of reply.entries()) {
          yield { type: 'content_block_start', index, content_block: { type: 'tool_use', id: c.id, name: c.name, input: {} } } as any
          yield { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(c.input) } } as any
          yield { type: 'content_block_stop', index } as any
        }
        yield { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } } as any
      }
      yield { type: 'message_stop' } as any
    },
  } as Provider & { requests: CompletionRequest[] }
}

let seq = 0
/** The journal as a process killed now would leave it, under a session id of its own. */
function killedNow(journalPath: string): string {
  const id = `r2-killed-${process.pid}-${Date.now()}-${seq++}`
  writeFileSync(new JSONLStore(id).path, readFileSync(journalPath))
  return id
}

const said = (block: any): string => (Array.isArray(block.content) ? block.content.map((b: any) => b.text).join(' ') : String(block.content))
const lastAnswers = (messages: Msg[]): Map<string, any> => new Map(messages[messages.length - 1].content.map((b: any) => [b.tool_use_id, b]))
const receipts = (path: string): any[] => !existsSync(path) ? [] : readFileSync(path, 'utf-8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l)).filter(r => r.type === 'tool').map(r => r.data)

describe('a turn whose run is killed mid-batch, resumed', () => {
  it('the finished Write comes back with its own result, the running command as unknown, the Read as not run', async () => {
    const cwd = tempDir('r2-turn-')
    const provider = scripted([[
      { id: 'w1', name: 'Write', input: { file_path: 'notes.md', content: 'the notes' } },
      { id: 'b1', name: 'Bash', input: { command: 'node -e "setTimeout(()=>{},30000)"' } },
      { id: 'r1', name: 'Read', input: { file_path: 'notes.md' } },
    ], 'done.'])
    const loop = makeLoop({ cwd, provider })
    const turn = loop.handleUserMessage('write the notes, wait, read them')
    // The command is running: its start is on disk.
    await until(() => receipts(loop.getJournal().path).some(r => r.event === 'started' && r.id === 'b1'), 'the command to start')
    const killed = killedNow(loop.getJournal().path)
    loop.abort()
    await turn

    // What the kill left: the calls, the Write's result, the command's start; no result message.
    expect(receipts(new JSONLStore(killed).path).map(r => [r.event, r.id ?? r.ids?.join(',')])).toEqual([
      ['listed', 'w1,b1,r1'], ['started', 'w1'], ['result', 'w1'], ['started', 'b1'],
    ])
    expect(readFileSync(join(cwd, 'notes.md'), 'utf-8')).toBe('the notes')

    const resumed = makeLoop({ cwd })
    expect(resumed.resume(killed)).toBe(true)
    const messages = resumed.getMessages() as Msg[]
    const byId = lastAnswers(messages)
    expect([...byId.keys()]).toEqual(['w1', 'b1', 'r1'])
    // The Write's result is the one the uninterrupted turn journalled for it.
    const journalled = (loop.getMessages() as Msg[]).flatMap(m => m.content).find((b: any) => b.type === 'tool_result' && b.tool_use_id === 'w1')
    expect(byId.get('w1')).toEqual(journalled)
    expect(said(byId.get('w1'))).toMatch(/notes\.md/)
    expect(said(byId.get('b1'))).toMatch(/was running when the run was paused or stopped/)
    expect(said(byId.get('b1'))).toMatch(/do not repeat it blindly/)
    expect(said(byId.get('r1'))).toMatch(/did not run/)

    // A second resume is the same conversation, with nothing added.
    const again = makeLoop({ cwd })
    expect(again.resume(killed)).toBe(true)
    expect(again.getMessages()).toEqual(messages)
  }, 60_000)

  it('a clean replay: an uninterrupted turn resumes to itself, and each receipt\'s result is the result journalled', async () => {
    const cwd = tempDir('r2-clean-')
    const provider = scripted([[
      { id: 'w1', name: 'Write', input: { file_path: 'notes.md', content: 'the notes' } },
      { id: 'r1', name: 'Read', input: { file_path: 'notes.md' } },
      { id: 'r2', name: 'Read', input: { file_path: 'missing.md' } },
    ], 'done.'])
    const loop = makeLoop({ cwd, provider })
    await loop.handleUserMessage('write the notes and read them back')

    const journalled = (loop.getMessages() as Msg[]).flatMap(m => m.content).filter((b: any) => b.type === 'tool_result')
    expect(journalled.map((b: any) => b.tool_use_id)).toEqual(['w1', 'r1', 'r2'])
    const results = receipts(loop.getJournal().path).filter(r => r.event === 'result')
    for (const block of journalled) expect(results.find(r => r.id === block.tool_use_id)?.result).toEqual(block)

    const resumed = makeLoop({ cwd })
    expect(resumed.resume(loop.getSessionId())).toBe(true)
    // No repair: the turn ended in text. Only what the turn put into memory alone differs.
    const said = (ms: Msg[]) => ms.filter(m => m.role !== 'system')
    expect(said(resumed.getMessages() as Msg[])).toEqual(said(loop.getMessages() as Msg[]))
    expect(records(resumed).filter(r => r.type === 'message').length).toBe(records(loop).filter(r => r.type === 'message').length)
  }, 60_000)
})

describe('a start the journal cannot record', () => {
  it('refuses a call that changes something, says why, and lets a call that only reads run', async () => {
    const cwd = tempDir('r2-unrecorded-')
    writeFileSync(join(cwd, 'old.md'), 'old')
    const provider = scripted([[
      { id: 'w1', name: 'Write', input: { file_path: 'notes.md', content: 'the notes' } },
      { id: 'r1', name: 'Read', input: { file_path: 'old.md' } },
    ], 'done.'])
    const loop = makeLoop({ cwd, provider })
    // The disk fills once the reply is journalled: every write after it fails, as on a full disk.
    const journal = loop.getJournal()
    const realMessage = journal.appendMessage.bind(journal)
    let full = false
    vi.spyOn(journal, 'appendMessage').mockImplementation(m => {
      if (full) throw new Error('ENOSPC: no space left on device')
      realMessage(m)
      if (m.role === 'assistant') full = true
    })
    vi.spyOn(journal, 'appendToolReceipt').mockImplementation(() => { if (full) throw new Error('ENOSPC: no space left on device') })
    await loop.handleUserMessage('write the notes and read the old ones')

    const results = new Map((loop.getMessages() as Msg[]).flatMap(m => m.content).filter((b: any) => b.type === 'tool_result').map((b: any) => [b.tool_use_id, b]))
    expect(existsSync(join(cwd, 'notes.md'))).toBe(false)
    expect(results.get('w1').is_error).toBe(true)
    expect(said(results.get('w1'))).toMatch(/could not record that this call started/)
    expect(said(results.get('w1'))).toMatch(/Nothing of it ran/)
    expect(results.get('r1').is_error).toBeFalsy()
    expect(said(results.get('r1'))).toContain('old')
    // The owner is told once, as for any journal write that fails.
    expect(eventsOf(loop).filter(e => e.type === 'governance.alert' && e.source === 'session-journal')).toHaveLength(1)
  }, 60_000)
})

describe('a call the loop refuses itself', () => {
  it('has a result receipt and no start: nothing of it ran, and the journal says so', async () => {
    const cwd = tempDir('r2-loop-refused-')
    const provider = scripted([[{ id: 'b1', name: 'Bash', input: { command: 'node -e "require(\'fs\').writeFileSync(\'x.md\',\'x\')"' } }], 'done.'])
    const loop = makeLoop({ cwd, provider, allowedTools: ['Read'] })
    await loop.handleUserMessage('run it')
    expect(existsSync(join(cwd, 'x.md'))).toBe(false)
    const mine = receipts(loop.getJournal().path).filter(r => r.id === 'b1' || r.ids?.includes('b1'))
    expect(mine.map(r => r.event)).toEqual(['listed', 'result'])
    expect(mine[1].result.is_error).toBe(true)
  }, 60_000)
})

describe('a call waiting for approval when the run is killed', () => {
  it('did not run; resumed, the model is told so, and the call it issues again asks for approval again', async () => {
    const cwd = tempDir('r2-approval-')
    const call = { id: 'w1', name: 'Write', input: { file_path: 'notes.md', content: 'the notes' } }
    const loop = makeLoop({ cwd, approveAll: false, provider: scripted([[call], 'done.']) })
    const turn = loop.handleUserMessage('write the notes')
    await until(() => eventsOf(loop).some(e => e.type === 'approval.request'), 'the approval card')
    const killed = killedNow(loop.getJournal().path)
    loop.abort()
    await turn
    expect(existsSync(join(cwd, 'notes.md'))).toBe(false)

    const again = { id: 'w2', name: 'Write', input: { file_path: 'notes.md', content: 'the notes' } }
    const resumed = makeLoop({ cwd, approveAll: false, provider: scripted([[again], 'done.']) })
    expect(resumed.resume(killed)).toBe(true)
    const answer = lastAnswers(resumed.getMessages() as Msg[]).get('w1')
    expect(said(answer)).toMatch(/waiting for the user's approval/)
    expect(said(answer)).toMatch(/did not run/)

    // The model issues it again: a card again, and nothing is written until it is answered.
    const next = resumed.handleUserMessage('go on')
    await until(() => eventsOf(resumed).some(e => e.type === 'approval.request'), 'the second approval card')
    expect(existsSync(join(cwd, 'notes.md'))).toBe(false)
    const card = eventsOf(resumed).find(e => e.type === 'approval.request')
    expect(card.toolName).toBe('Write')
    resumed.handleApprovalResponse(card.requestId, true)
    await next
    expect(readFileSync(join(cwd, 'notes.md'), 'utf-8')).toBe('the notes')
    expect(textOf((resumed.getMessages() as Msg[]).slice(-1)[0])).toBe('done.')
  }, 60_000)
})
