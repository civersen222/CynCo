/**
 * Shared by the tests of a compacted conversation's journal (R1): the real
 * ConversationLoop with a journal of its own in the suite's private home, and a
 * stand-in for the one model call a compaction makes (its summary).
 * Test-only: nothing in the engine imports this file.
 */
import { expect, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import type { Provider, ModelCapabilities, CompletionRequest } from '../../provider.js'
import type { StreamEvent } from '../../types.js'
import type { LocalCodeConfig } from '../../config.js'
import { JSONLStore } from '../../session/jsonlStore.js'

export type Msg = { role: string; content: any[] }

const dirs: string[] = []
/** A temp folder removed by `removeTempDirs` (call it from the file's `afterAll`). */
export function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(d)
  return d
}
export function removeTempDirs(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5 })
}

function config(contextLength: number, approveAll: boolean): LocalCodeConfig {
  return {
    baseUrl: 'http://localhost:11434', model: 'test-model', tier: 'auto', temperature: 0.7,
    maxOutputTokens: 8192, timeout: 120000, contextLength, tools: undefined, noScouts: true, approveAll,
  } as LocalCodeConfig
}

/** A provider whose every call answers `reply` as one line of text. `requests` counts the turns it served. */
export function textProvider(reply = 'done.'): Provider & { requests: CompletionRequest[] } {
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
      yield { type: 'message_start', message: { id: 'm1', model: 'test-model', usage: { input_tokens: 10, output_tokens: 0 } } } as any
      yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } as any
      yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } } as any
      yield { type: 'content_block_stop', index: 0 } as any
      yield { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } } as any
      yield { type: 'message_stop' } as any
    },
  } as Provider & { requests: CompletionRequest[] }
}

const emitted = new WeakMap<ConversationLoop, any[]>()
let sessionSeq = 0

/**
 * A loop with a journal of its own: the constructor names a session by the
 * millisecond, and two loops of one test can share one.
 */
export function makeLoop(opts: { cwd?: string; contextLength?: number; provider?: Provider; approveAll?: boolean; allowedTools?: string[] } = {}): ConversationLoop {
  const events: any[] = []
  const loop = new ConversationLoop({
    cwd: opts.cwd ?? tempDir('resume-after-compaction-'),
    config: config(opts.contextLength ?? 131072, opts.approveAll ?? true),
    provider: opts.provider ?? textProvider(),
    emit: e => events.push(e),
    ...(opts.allowedTools ? { allowedTools: opts.allowedTools } : {}),
  })
  const id = `r1-${process.pid}-${Date.now()}-${sessionSeq++}`
  ;(loop as any).sessionId = id
  ;(loop as any).journal = new JSONLStore(id)
  emitted.set(loop, events)
  return loop
}

/** Every event the loop emitted. */
export const eventsOf = (loop: ConversationLoop): any[] => emitted.get(loop) ?? []

/** What the loop told the owner about its journal. */
export const journalAlerts = (loop: ConversationLoop): any[] =>
  (emitted.get(loop) ?? []).filter(e => e.type === 'governance.alert' && e.source === 'session-journal')

export function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void
  const wait = new Promise<void>(r => { open = r })
  return { wait, open }
}

/**
 * The summary's model call: a fixed answer, and every prompt it was sent. `held`
 * keeps it open; a held request ends on its Stop signal as fetch does unless
 * `outlivesStop` (a server that answers after the Stop); `fails` answers as a
 * model server that is down.
 */
export function stubSummary(opts: { answer?: string; held?: Promise<void>; outlivesStop?: boolean; fails?: boolean } = {}): { prompts: string[] } {
  const prompts: string[] = []
  vi.stubGlobal('fetch', async (url: unknown, init?: { body?: string; signal?: AbortSignal }) => {
    // Only the side query is answered; anything else a turn asks (an embedding) finds nothing there.
    if (!String(url).endsWith('/api/chat')) return new Response('', { status: 404 })
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: { role: string; content: string }[] }
    prompts.push((body.messages ?? []).map(m => m.content).join('\n'))
    const signal = opts.outlivesStop ? undefined : init?.signal
    if (opts.held) {
      await Promise.race([
        opts.held,
        new Promise<never>((_, reject) => {
          if (!signal) return
          if (signal.aborted) reject(new DOMException('The operation was aborted.', 'AbortError'))
          signal.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')))
        }),
      ])
    }
    if (opts.fails) return new Response('model server is down', { status: 503 })
    return new Response(JSON.stringify({ message: { content: opts.answer ?? 'SUMMARY OF THE OLDER TURNS' } }), { status: 200 })
  })
  return { prompts }
}

export async function until(cond: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 10_000
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise(r => setTimeout(r, 10))
  }
}

/** `msg 1.` is not a part of `msg 16.`: the full stop ends the number. */
export const mark = (i: number): string => `msg ${i}.`
export const roleOf = (i: number): 'user' | 'assistant' => (i % 2 === 0 ? 'user' : 'assistant')
export const said = (i: number): Msg => ({ role: roleOf(i), content: [{ type: 'text', text: `${mark(i)} ${'x'.repeat(200)}` }] })
export const textOf = (m: Msg): string => m.content.filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text).join(' ')

/** Through the loop's own writer: the message array and the journal together, as a turn does. */
export const add = (loop: ConversationLoop, m: Msg): void => { (loop as any).addMessage(m) }
/** The conversation a new reader rebuilds from the loop's journal file. */
export const fresh = (loop: ConversationLoop): Msg[] => new JSONLStore(loop.getSessionId()).loadMessages() as Msg[]
export const rawJournal = (loop: ConversationLoop): string => readFileSync(loop.getJournal().path, 'utf-8')
/** The records of the loop's journal file, parsed. */
export const records = (loop: ConversationLoop): { type: string; data: any }[] =>
  rawJournal(loop).split('\n').filter(l => l.trim()).map(l => JSON.parse(l))

/** A new loop that resumed `from`'s journal through the real `resume`. */
export function resumedFrom(from: ConversationLoop): ConversationLoop {
  const loop = makeLoop()
  expect(loop.resume(from.getSessionId())).toBe(true)
  return loop
}

/** Where each marker of `from..to` is held: which messages, in which role. */
export function holders(messages: Msg[], from: number, to: number): { i: number; at: number; role: string }[] {
  const found: { i: number; at: number; role: string }[] = []
  messages.forEach((m, at) => {
    for (let i = from; i <= to; i++) if (textOf(m).includes(mark(i))) found.push({ i, at, role: m.role })
  })
  return found
}

/** Each marker of `from..to` once, in order, in the role it was said in. */
export function expectVerbatimOnce(messages: Msg[], from: number, to: number): void {
  const found = holders(messages, from, to)
  expect(found.map(f => f.i)).toEqual(Array.from({ length: to - from + 1 }, (_, k) => from + k))
  expect(found.map(f => f.role)).toEqual(found.map(f => roleOf(f.i)))
  expect(found.map(f => f.at)).toEqual([...found.map(f => f.at)].sort((a, b) => a - b))
}

/**
 * Every tool call answered once, after it, and every answer for a call that is
 * there: the shape a chat template accepts. Returns the call ids in order.
 */
export function expectToolPairs(messages: Msg[]): string[] {
  const calls: { id: string; at: number }[] = []
  const answers: { id: string; at: number }[] = []
  messages.forEach((m, at) => {
    for (const b of m.content) {
      if (b.type === 'tool_use') calls.push({ id: b.id, at })
      if (b.type === 'tool_result') answers.push({ id: b.tool_use_id, at })
    }
  })
  expect(new Set(calls.map(c => c.id)).size).toBe(calls.length)
  expect(answers.map(a => a.id).sort()).toEqual(calls.map(c => c.id).sort())
  for (const a of answers) expect(calls.find(c => c.id === a.id)!.at).toBeLessThan(a.at)
  return calls.map(c => c.id)
}
