/**
 * What the session journal holds for a compaction, and what a damaged file gives back (R1).
 *
 * The store alone, on real files in the suite's private home. The loop's side
 * of the same boundary is `resumeAfterCompaction.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { JSONLStore, PICTURE_NOT_KEPT } from '../../session/jsonlStore.js'

type Msg = { role: 'user' | 'assistant' | 'system'; content: any[] }

const made: string[] = []
let seq = 0
function store(): JSONLStore {
  const s = new JSONLStore(`r1-durability-${process.pid}-${Date.now()}-${seq++}`)
  made.push(s.path)
  return s
}
afterEach(() => { vi.restoreAllMocks(); for (const f of made.splice(0)) if (existsSync(f)) rmSync(f) })

const user = (text: string): Msg => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = (text: string): Msg => ({ role: 'assistant', content: [{ type: 'text', text }] })
const reopen = (s: JSONLStore): JSONLStore => new JSONLStore(s.path.replace(/^.*[\\/]/, '').replace(/\.jsonl$/, ''))
const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJDREVGR0g=' } }

/** `JSONLStore.loadMessages` as it was before R1 (commit 957c4e32), word for word but for taking the file. */
function readerBeforeR1(file: string): Msg[] {
  const lines = readFileSync(file, 'utf-8').split('\n').filter(l => l.trim())
  const messages: Msg[] = []
  for (const line of lines) {
    try {
      const entry = JSON.parse(line)
      if (entry.type === 'message') {
        messages.push(entry.data as Msg)
      } else if (entry.type === 'compaction') {
        // Compaction replaces all prior messages with summary
        messages.length = 0
        const compData = entry.data as { summary: string; fileOps?: string }
        messages.push({
          role: 'system',
          content: [{ type: 'text', text: `[Context Summary]\n${compData.summary}` }],
        })
      }
    } catch { continue }
  }
  return messages
}

describe('a compaction record', () => {
  it('restores the summary and the messages kept beside it, then what was said after', () => {
    const s = store()
    s.appendMessage(user('old 1'))
    s.appendMessage(assistant('old 2'))
    s.appendMessage(user('recent 1'))
    s.appendMessage(assistant('recent 2'))
    const fileOps = JSON.stringify([{ path: 'a.ts', tool: 'Edit', timestamp: 1 }])
    const kept: Msg[] = [user('[Pinned original task]\nold 1'), user('recent 1'), assistant('recent 2')]
    s.appendCompaction('THE SUMMARY', fileOps, kept)
    s.appendMessage(user('after'))

    const restored = reopen(s).loadMessages()
    expect(restored).toEqual([
      { role: 'system', content: [{ type: 'text', text: `[Context Summary]\nTHE SUMMARY\n\n[File Operations: ${fileOps}]` }] },
      ...kept,
      user('after'),
    ])
    expect(reopen(s).loadFileOps()).toBe(fileOps)
  })

  it('written before kept messages were recorded reads as it always did: the summary alone', () => {
    const s = store()
    // Byte for byte what the writer produced until R1: no `kept`.
    writeFileSync(s.path, [
      JSON.stringify({ type: 'message', timestamp: 1, data: user('old 1') }),
      JSON.stringify({ type: 'message', timestamp: 2, data: assistant('recent 2') }),
      JSON.stringify({ type: 'compaction', timestamp: 3, data: { summary: 'OLD SUMMARY', fileOps: '[{"path":"a.ts","tool":"Edit","timestamp":1}]' } }),
      JSON.stringify({ type: 'message', timestamp: 4, data: user('after') }),
    ].join('\n') + '\n')

    // The messages the old compaction kept are not in its record and are not guessed at.
    expect(reopen(s).loadMessages()).toEqual([
      { role: 'system', content: [{ type: 'text', text: '[Context Summary]\nOLD SUMMARY' }] },
      user('after'),
    ])
    expect(reopen(s).loadFileOps()).toContain('a.ts')
  })

  it('reads as the summary alone to the reader from before R1, which then goes on as it did', () => {
    const s = store()
    s.appendMessage(user('old 1'))
    s.appendCompaction('THE SUMMARY', '[]', [user('[Pinned original task]\nold 1'), user('recent 1')])
    s.appendMessage(user('after'))
    // The old code on the new file: what a revert of R1 would read.
    expect(readerBeforeR1(s.path)).toEqual([
      { role: 'system', content: [{ type: 'text', text: '[Context Summary]\nTHE SUMMARY' }] },
      user('after'),
    ])
  })
})

describe('a picture', () => {
  it('is not written into a compaction record, at any depth', () => {
    const s = store()
    const kept: Msg[] = [
      { role: 'user', content: [{ type: 'text', text: 'what is on this photo?' }, picture] },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'Read', input: { file_path: 'shot.png' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: [{ type: 'text', text: 'a screenshot' }, picture] }] },
    ]
    s.appendCompaction('THE SUMMARY', '[]', kept)

    expect(readFileSync(s.path, 'utf-8')).not.toContain('QUJDREVGR0g=')
    const restored = reopen(s).loadMessages()
    expect(restored.slice(1)).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'what is on this photo?' }, { type: 'text', text: PICTURE_NOT_KEPT }] },
      kept[1],
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: [{ type: 'text', text: 'a screenshot' }, { type: 'text', text: PICTURE_NOT_KEPT }] }] },
    ])
    // The caller's messages are the live conversation: the picture stays in them.
    expect(kept[0].content[1]).toBe(picture)
    expect(kept[2].content[0].content[1]).toBe(picture)
  })

  it('a tool showed (LookAt, F334) becomes words of that tool\'s answer, never a line of the owner\'s', () => {
    const s = store()
    // The loop's shape: the image blocks right after the result that names them, in one user message.
    const shown: Msg = { role: 'user', content: [
      { type: 'tool_result', tool_use_id: 'look_1', content: [{ type: 'text', text: 'plan.png, the whole picture follows' }] }, picture, picture,
      { type: 'tool_result', tool_use_id: 'read_1', content: 'a string answer' }, picture,
    ] }
    s.appendCompaction('THE SUMMARY', '[]', [shown])
    const restored = reopen(s).loadMessages()[1]
    expect(restored.content).toEqual([
      { type: 'tool_result', tool_use_id: 'look_1', content: [{ type: 'text', text: 'plan.png, the whole picture follows' }, { type: 'text', text: PICTURE_NOT_KEPT }, { type: 'text', text: PICTURE_NOT_KEPT }] },
      { type: 'tool_result', tool_use_id: 'read_1', content: [{ type: 'text', text: 'a string answer' }, { type: 'text', text: PICTURE_NOT_KEPT }] },
    ])
    // No text of its own, so the next compaction does not pin it as something the owner asked (F257).
    expect(restored.content.some((b: any) => b.type === 'text')).toBe(false)
    expect(shown.content).toHaveLength(5)
    expect(readFileSync(s.path, 'utf-8')).not.toContain('QUJDREVGR0g=')
  })

  it('is not written into a message record either', () => {
    const s = store()
    s.appendMessage({ role: 'user', content: [{ type: 'text', text: 'look' }, picture] })
    expect(readFileSync(s.path, 'utf-8')).not.toContain('QUJDREVGR0g=')
    expect(reopen(s).loadMessages()).toEqual([{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'text', text: PICTURE_NOT_KEPT }] }])
  })
})

describe('a record cut off mid-write', () => {
  /** What a process killed inside its write leaves: the start of a record and no line end. */
  const cut = (s: JSONLStore, record: object): void => appendFileSync(s.path, JSON.stringify(record).slice(0, 40))

  it('is skipped, and every record before it stands', () => {
    const s = store()
    s.appendMessage(user('one'))
    s.appendMessage(assistant('two'))
    cut(s, { type: 'message', timestamp: 3, data: user('three, never finished') })
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(' ')) })
    expect(reopen(s).loadMessages()).toEqual([user('one'), assistant('two')])
    // Said, with the count: a resumed run's log shows that a record was lost.
    expect(logs.filter(l => l.includes('1 unreadable record(s) skipped'))).toHaveLength(1)
    // A whole file says nothing.
    const whole = store()
    whole.appendMessage(user('one'))
    logs.length = 0
    whole.loadMessages()
    expect(logs).toEqual([])
  })

  it('does not take the next record with it', () => {
    const s = store()
    s.appendMessage(user('one'))
    cut(s, { type: 'message', timestamp: 2, data: assistant('two, never finished') })
    // The resumed run writes on: its record starts on a line of its own.
    const resumed = reopen(s)
    resumed.appendMessage(user('three'))
    resumed.appendMessage(assistant('four'))
    expect(reopen(s).loadMessages()).toEqual([user('one'), user('three'), assistant('four')])
  })

  it('leaves the whole conversation before it when it was a compaction record', () => {
    const s = store()
    s.appendMessage(user('one'))
    s.appendMessage(assistant('two'))
    cut(s, { type: 'compaction', timestamp: 3, data: { summary: 'S', fileOps: '[]', kept: [assistant('two')] } })
    const resumed = reopen(s)
    expect(resumed.loadMessages()).toEqual([user('one'), assistant('two')])
    resumed.appendMessage(user('three'))
    expect(reopen(s).loadMessages()).toEqual([user('one'), assistant('two'), user('three')])
  })
})
