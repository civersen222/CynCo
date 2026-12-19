/**
 * S5 Identity Continuity: Append-only JSONL session persistence.
 * Each message is a JSON line. Crash-safe — resume from the last whole line.
 *
 * What a compaction record holds (R1): the summary, the serialized file
 * operations, and `kept`, the messages the loop held beside the summary right
 * after that compaction (the pinned anchors and the verbatim tail, in order).
 * The reader rebuilds the conversation from the newest such record and the
 * message records after it. A record without `kept` is from before R1 and
 * reads as it always did, the summary alone: which messages that compaction
 * kept was never written down, and nothing is guessed in their place.
 * A picture is never written (`withoutPictures`).
 *
 * What a tool receipt holds (R2): the loop journals a reply's tool calls with
 * the reply and their results together when the whole batch is done, so a run
 * stopped in between leaves calls with no result. A `tool` record per event
 * says how far each got: `listed` (written with the reply: this journal keeps
 * a receipt for each of these calls), `asked` (an approval card was put to the
 * user), `started` (the tool began its work, written before any effect) and
 * `result` (the call's result block, as the batch will journal it). `resume`
 * reads them to tell the model what is known about each call left without a
 * result (`engine/session/repairTail.ts`). The conversation's reader ignores
 * them, as every reader before R2 did.
 */

import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync } from 'fs'
import { join } from 'path'
import { cyncoHome } from '../paths.js'
import { contextSummaryMessage } from '../context/compressor.js'

type Message = {
  role: 'user' | 'assistant' | 'system'
  content: { type: string; text?: string; [key: string]: unknown }[]
}

type CompactionData = { summary: string; fileOps?: string; kept?: Message[] }

/** One event of a tool call, keyed by the id of its `tool_use` block. */
export type ToolReceipt =
  | { event: 'listed'; ids: string[] }
  | { event: 'asked'; id: string }
  | { event: 'started'; id: string; cwd?: string }
  | { event: 'result'; id: string; result: { type: string; [key: string]: unknown } }

/** What the receipts of one call say, all together. */
export type CallRecord = {
  /** Its reply was journalled by a writer that keeps a receipt per call. */
  listed: boolean
  /** An approval card was put to the user for it. */
  asked: boolean
  /** The tool began its work. */
  started: boolean
  /** The folder the tool ran in, as its start recorded it. */
  cwd?: string
  /** Its result block, when the call was answered. */
  result?: { type: string; [key: string]: unknown }
}

type JournalEntry = {
  type: 'message' | 'compaction' | 'governance' | 'session_end' | 'tool'
  timestamp: number
  data: Message | CompactionData | ToolReceipt | Record<string, unknown>
}

/** What stands in the journal where the conversation held a picture. */
export const PICTURE_NOT_KEPT = '[a picture was here; pictures are not kept in the session journal]'

/**
 * A message, or a list of them, as the journal holds it: every picture block, at any depth (a
 * tool result's own content too), is replaced by a line that says one was there. A picture is
 * megabytes of base64 and lives in the conversation in memory only. What is handed in is never
 * changed, it is the live conversation's, and comes back as it is when it holds no picture.
 * Only `content` is followed: a tool call's `input` is the model's own JSON and is left alone.
 */
function withoutPictures<T>(value: T): T {
  if (Array.isArray(value)) {
    let changed = false
    const out = value.map(v => {
      const w = withoutPictures(v)
      if (w !== v) changed = true
      return w
    })
    return (changed ? out : value) as T
  }
  if (value && typeof value === 'object') {
    const block = value as Record<string, unknown>
    if (block.type === 'image') return { type: 'text', text: PICTURE_NOT_KEPT } as T
    if (Array.isArray(block.content)) {
      const content = withoutPictures(foldToolPictures(block.content))
      if (content !== block.content) return { ...block, content } as T
    }
  }
  return value
}

/**
 * A picture a tool showed the model (LookAt, F334) stands in the conversation right after that tool's
 * result, the rule `toOpenAIMessages` reads it by. Its line goes into that result's own answer: left as a
 * text block of the user message it would read as something the owner said, and be pinned as a request by
 * the next compaction. The content comes back as it is when no picture follows a result.
 */
function foldToolPictures(content: unknown[]): unknown[] {
  const out: unknown[] = []
  let folded = false
  let afterResult = false
  for (const b of content) {
    const type = (b as { type?: unknown } | null)?.type
    if (type === 'image' && afterResult) {
      const result = out[out.length - 1] as { content?: unknown }
      const own = Array.isArray(result.content) ? result.content
        : result.content === undefined ? [] : [{ type: 'text', text: String(result.content) }]
      out[out.length - 1] = { ...result, content: [...own, { type: 'text', text: PICTURE_NOT_KEPT }] }
      folded = true
      continue
    }
    afterResult = type === 'tool_result'
    out.push(b)
  }
  return folded ? out : content
}

export class JSONLStore {
  private filePath: string
  /** True until a write of this store has ended the file on a line end: a file another process left, or a write that failed. */
  private tailUnchecked = true

  constructor(sessionId: string) {
    const sessionDir = join(cyncoHome(), 'sessions')
    mkdirSync(sessionDir, { recursive: true })
    this.filePath = join(sessionDir, `${sessionId}.jsonl`)
  }

  /**
   * One record, on a line of its own. A process killed inside a write leaves the start of a
   * record and no line end; written after as it is, the next record would share that line and
   * be lost with it. So before this store's first write to its file, and after any write that
   * failed, the file's last byte is read and the cut line is ended first.
   */
  private append(entry: JournalEntry): void {
    const line = JSON.stringify(entry) + '\n'
    try {
      appendFileSync(this.filePath, this.tailUnchecked && this.endsMidLine() ? '\n' + line : line)
      this.tailUnchecked = false
    } catch (e) {
      this.tailUnchecked = true
      throw e
    }
  }

  private endsMidLine(): boolean {
    if (!existsSync(this.filePath)) return false
    const fd = openSync(this.filePath, 'r')
    try {
      const size = fstatSync(fd).size
      if (size === 0) return false
      const last = Buffer.alloc(1)
      readSync(fd, last, 0, 1, size - 1)
      return last[0] !== 0x0a
    } finally {
      closeSync(fd)
    }
  }

  appendMessage(message: Message): void {
    this.append({ type: 'message', timestamp: Date.now(), data: withoutPictures(message) })
  }

  /**
   * `kept`: the messages the conversation holds after the summary message, in order. With them
   * the record is the whole conversation right after the compaction; without them (a caller that
   * has none) it is the summary alone, as every record was before R1.
   */
  appendCompaction(summary: string, fileOps?: string, kept?: Message[]): void {
    const data: CompactionData = { summary, fileOps, ...(kept ? { kept: withoutPictures(kept) } : {}) }
    this.append({ type: 'compaction', timestamp: Date.now(), data })
  }

  appendGovernance(data: Record<string, unknown>): void {
    this.append({ type: 'governance', timestamp: Date.now(), data })
  }

  /** One event of a tool call (R2). A result's pictures are not written, as in every record. */
  appendToolReceipt(receipt: ToolReceipt): void {
    const data = receipt.event === 'result' ? { ...receipt, result: withoutPictures(receipt.result) } : receipt
    this.append({ type: 'tool', timestamp: Date.now(), data })
  }

  /**
   * Every whole record of the file, in order, and how many lines could not be read: a record
   * cut off mid-write, or damaged. The one parse every reader of this store shares.
   */
  private records(): { entries: JournalEntry[]; unreadable: number } {
    if (!existsSync(this.filePath)) return { entries: [], unreadable: 0 }
    const entries: JournalEntry[] = []
    let unreadable = 0
    for (const line of readFileSync(this.filePath, 'utf-8').split('\n')) {
      if (!line.trim()) continue
      try {
        const entry: unknown = JSON.parse(line)
        // JSON that is not a record (`null`, a list, a number) is as unreadable as a cut line.
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) entries.push(entry as JournalEntry)
        else unreadable++
      } catch {
        unreadable++
      }
    }
    return { entries, unreadable }
  }

  loadMessages(): Message[] {
    const { entries, unreadable } = this.records()
    const messages: Message[] = []
    for (const entry of entries) {
      if (entry.type === 'message') {
        messages.push(entry.data as Message)
      } else if (entry.type === 'compaction') {
        // A compaction replaces everything before it.
        const c = entry.data as CompactionData
        messages.length = 0
        if (Array.isArray(c.kept)) {
          // The conversation as the loop held it right after this compaction.
          messages.push(contextSummaryMessage(c.summary, c.fileOps), ...c.kept)
        } else {
          // A record from before R1: the summary alone, as it was always read.
          messages.push(contextSummaryMessage(c.summary))
        }
      }
    }
    if (unreadable > 0) console.log(`[session] ${this.filePath}: ${unreadable} unreadable record(s) skipped; the conversation is rebuilt from the records that are whole`)
    return messages
  }

  /**
   * What the receipts say about each tool call, by the id of its `tool_use` block (R2). A reply's
   * receipts follow the reply's own record, and a reply that names an id starts that id afresh: a
   * server may use one id again in a later reply (`call_0`), and an earlier call's receipts must
   * not answer for it.
   */
  loadToolReceipts(): Map<string, CallRecord> {
    const calls = new Map<string, CallRecord>()
    const of = (id: string): CallRecord => {
      let r = calls.get(id)
      if (!r) { r = { listed: false, asked: false, started: false }; calls.set(id, r) }
      return r
    }
    for (const entry of this.records().entries) {
      if (entry.type === 'message') {
        const m = entry.data as Message
        if (m?.role === 'assistant' && Array.isArray(m.content)) {
          for (const b of m.content) if (b?.type === 'tool_use' && typeof b.id === 'string') calls.delete(b.id)
        }
        continue
      }
      if (entry.type !== 'tool') continue
      const r = entry.data as ToolReceipt
      if (r.event === 'listed' && Array.isArray(r.ids)) { for (const id of r.ids) if (typeof id === 'string') of(id).listed = true }
      else if (r.event === 'asked' && typeof r.id === 'string') of(r.id).asked = true
      else if (r.event === 'started' && typeof r.id === 'string') {
        const c = of(r.id)
        c.started = true
        if (typeof r.cwd === 'string') c.cwd = r.cwd
      }
      else if (r.event === 'result' && typeof r.id === 'string' && r.result && typeof r.result === 'object') of(r.id).result = r.result
    }
    return calls
  }

  /** Most recent serialized file-op string journaled with a compaction, or null. */
  loadFileOps(): string | null {
    let latest: string | null = null
    for (const entry of this.records().entries) {
      if (entry.type === 'compaction') {
        const d = entry.data as CompactionData
        if (d.fileOps) latest = d.fileOps
      }
    }
    return latest
  }

  /** Write an explicit clean-shutdown marker. */
  appendSessionEnd(): void {
    this.append({ type: 'session_end', timestamp: Date.now(), data: {} })
  }

  /** True if a session_end marker was written (clean shutdown). */
  hasEnded(): boolean {
    return this.records().entries.some(e => e.type === 'session_end')
  }

  get path(): string { return this.filePath }

  /** Delete session files whose mtime is older than `maxAgeDays`. Returns count removed. */
  static gcOldSessions(maxAgeDays = 30): number {
    const sessionDir = join(cyncoHome(), 'sessions')
    if (!existsSync(sessionDir)) return 0
    const cutoff = Date.now() - maxAgeDays * 86400_000
    let removed = 0
    try {
      const { statSync, unlinkSync } = require('fs')
      for (const f of readdirSync(sessionDir)) {
        if (!f.endsWith('.jsonl')) continue
        const full = join(sessionDir, f)
        try {
          if (statSync(full).mtimeMs < cutoff) { unlinkSync(full); removed++ }
        } catch { /* skip */ }
      }
    } catch { /* dir vanished */ }
    return removed
  }

  static listSessions(): { id: string; modified: number }[] {
    const sessionDir = join(cyncoHome(), 'sessions')
    if (!existsSync(sessionDir)) return []
    try {
      const { statSync } = require('fs')
      return readdirSync(sessionDir)
        .filter(f => f.endsWith('.jsonl'))
        .map(f => ({
          id: f.replace('.jsonl', ''),
          modified: statSync(join(sessionDir, f)).mtimeMs,
        }))
        .sort((a, b) => b.modified - a.modified)
    } catch { return [] }
  }
}
