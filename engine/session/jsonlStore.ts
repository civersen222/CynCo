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

type JournalEntry = {
  type: 'message' | 'compaction' | 'governance' | 'session_end'
  timestamp: number
  data: Message | CompactionData | Record<string, unknown>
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
      const content = withoutPictures(block.content)
      if (content !== block.content) return { ...block, content } as T
    }
  }
  return value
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

  loadMessages(): Message[] {
    if (!existsSync(this.filePath)) return []
    const lines = readFileSync(this.filePath, 'utf-8').split('\n').filter(l => l.trim())
    const messages: Message[] = []
    let unreadable = 0

    for (const line of lines) {
      try {
        const entry: JournalEntry = JSON.parse(line)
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
      } catch {
        // A record cut off mid-write, or damaged: skipped, counted and said below.
        unreadable++
      }
    }
    if (unreadable > 0) console.log(`[session] ${this.filePath}: ${unreadable} unreadable record(s) skipped; the conversation is rebuilt from the records that are whole`)
    return messages
  }

  /** Most recent serialized file-op string journaled with a compaction, or null. */
  loadFileOps(): string | null {
    if (!existsSync(this.filePath)) return null
    const lines = readFileSync(this.filePath, 'utf-8').split('\n').filter(l => l.trim())
    let latest: string | null = null
    for (const line of lines) {
      try {
        const entry: JournalEntry = JSON.parse(line)
        if (entry.type === 'compaction') {
          const d = entry.data as CompactionData
          if (d.fileOps) latest = d.fileOps
        }
      } catch { /* skip */ }
    }
    return latest
  }

  /** Write an explicit clean-shutdown marker. */
  appendSessionEnd(): void {
    this.append({ type: 'session_end', timestamp: Date.now(), data: {} })
  }

  /** True if a session_end marker was written (clean shutdown). */
  hasEnded(): boolean {
    if (!existsSync(this.filePath)) return false
    const lines = readFileSync(this.filePath, 'utf-8').split('\n').filter(l => l.trim())
    for (const line of lines) {
      try { if ((JSON.parse(line) as JournalEntry).type === 'session_end') return true } catch { /* skip */ }
    }
    return false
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
