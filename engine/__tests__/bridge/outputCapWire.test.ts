/**
 * A reply cut at the output cap (F268) on the live loop, against a scripted
 * provider that ends its replies with `max_tokens`. Before F268 such a reply
 * read as a normal end: a cut Write ran on salvaged arguments and wrote half a
 * file, and a cut prose reply drew the "call a tool" nudge. Each case below is
 * one of the behaviours the fix owes.
 */
import { describe, expect, it, afterAll } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import { globalContract } from '../../tools/contract.js'
import { genuiExampleCall } from '../../genui/prompt.js'
import { createProject } from '../../projects/layout.js'
import { openBinding } from '../../projects/binding.js'
import { setProjectToolContext } from '../../projects/tools.js'
import type { Provider, ModelCapabilities, CompletionRequest } from '../../provider.js'
import type { StreamEvent } from '../../types.js'
import type { LocalCodeConfig } from '../../config.js'

const dirs: string[] = []
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(d)
  return d
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 })
})

const MAX = 8192

function config(): LocalCodeConfig {
  return {
    baseUrl: 'http://localhost:11434', model: 'test-model', tier: 'auto', temperature: 0.7,
    maxOutputTokens: MAX, timeout: 120000, contextLength: 131072, tools: undefined, noScouts: true, approveAll: true,
  } as LocalCodeConfig
}

type Block = { kind: 'text'; text: string } | { kind: 'tool'; id: string; name: string; json: string }

/** One model call's raw stream: deltas and block starts, then the provider's stop reason. */
function reply(blocks: Block[], stop: string): StreamEvent[] {
  const out: any[] = [{ type: 'message_start', message: { id: 'm', model: 'test-model', usage: { input_tokens: 10, output_tokens: 0 } } }]
  blocks.forEach((b, i) => {
    if (b.kind === 'text') {
      out.push({ type: 'content_block_delta', index: i, delta: { type: 'text_delta', text: b.text } })
    } else {
      out.push({ type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } })
      out.push({ type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: b.json } })
    }
  })
  out.push({ type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 5 } })
  out.push({ type: 'message_stop' })
  return out as StreamEvent[]
}

function mockProvider(script: StreamEvent[][]): Provider & { calls: CompletionRequest[] } {
  const calls: CompletionRequest[] = []
  const p = {
    name: 'mock',
    calls,
    async healthCheck() { return true },
    async listModels() { return [] },
    async probeCapabilities(): Promise<ModelCapabilities> {
      return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true }
    },
    async complete() { throw new Error('not implemented') },
    async *stream(r: CompletionRequest): AsyncGenerator<StreamEvent> {
      calls.push(r)
      const events = script[calls.length - 1] ?? reply([{ kind: 'text', text: 'done' }], 'end_turn')
      yield* events
    },
  }
  return p as Provider & { calls: CompletionRequest[] }
}

/** The text of every user message the loop added, flattened. */
function userTexts(loop: ConversationLoop): string[] {
  const out: string[] = []
  for (const m of (loop as any).messages as any[]) {
    if (m.role !== 'user' || !Array.isArray(m.content)) continue
    for (const b of m.content) {
      if (b.type === 'text') out.push(String(b.text))
      if (b.type === 'tool_result') out.push(String(b.content?.[0]?.text ?? ''))
    }
  }
  return out
}

const CUT_WRITE = '{"file_path":"half.txt","content":"abc'

describe('a reply cut at the output cap (F268) on the live loop', () => {
  it('a cut prose reply gets the cap notice, not the call-a-tool nudge: at most twice, then the turn ends with max_tokens', async () => {
    globalContract.clear()
    const cut = reply([{ kind: 'text', text: 'Here is the plan, first' }], 'max_tokens')
    const events: any[] = []
    const provider = mockProvider([cut, cut, cut])
    const loop = new ConversationLoop({ cwd: tempDir('cynco-cap-prose-'), config: config(), provider, emit: (e: any) => { events.push(e) } })
    await loop.handleUserMessage('write the plan')

    expect(provider.calls).toHaveLength(3)
    const texts = userTexts(loop)
    const notices = texts.filter(t => t.includes(`output limit of ${MAX} tokens`))
    expect(notices).toHaveLength(2)
    expect(texts.some(t => t.includes('Call a tool now'))).toBe(false)
    const complete = events.filter(e => e?.type === 'message.complete')
    expect(complete.at(-1)?.stopReason).toBe('max_tokens')
    globalContract.clear()
  }, 30000)

  it('a cut Write is not run and is answered with the reason; a complete call in the same reply runs', async () => {
    globalContract.clear()
    const cwd = tempDir('cynco-cap-write-')
    writeFileSync(join(cwd, 'ok.txt'), 'hello', 'utf8')
    const events: any[] = []
    const provider = mockProvider([
      reply([
        { kind: 'tool', id: 'tu-cut', name: 'Write', json: CUT_WRITE },
        { kind: 'tool', id: 'tu-read', name: 'Read', json: '{"file_path":"ok.txt"}' },
      ], 'max_tokens'),
      reply([{ kind: 'text', text: 'done' }], 'end_turn'),
    ])
    const loop = new ConversationLoop({ cwd, config: config(), provider, emit: (e: any) => { events.push(e) } })
    await loop.handleUserMessage('save the file')

    expect(existsSync(join(cwd, 'half.txt'))).toBe(false)
    const cutDone = events.find(e => e?.type === 'tool.complete' && e.toolId === 'tu-cut')
    expect(cutDone?.isError).toBe(true)
    expect(String(cutDone?.result)).toContain('was not executed')
    expect(String(cutDone?.result)).toContain(`output limit of ${MAX} tokens`)
    const readDone = events.find(e => e?.type === 'tool.complete' && e.toolId === 'tu-read')
    expect(readDone?.isError).toBe(false)
    // the turn went on to the next model call with both results in history
    expect(provider.calls.length).toBeGreaterThanOrEqual(2)
    const sent = JSON.stringify(provider.calls[1].messages)
    expect(sent).toContain('"tool_use_id":"tu-cut"')
    expect(sent).toContain('"tool_use_id":"tu-read"')
    globalContract.clear()
  }, 30000)

  it('a cut RenderUI call is not answered with the output-cap reason (it keeps its own path)', async () => {
    globalContract.clear()
    const args = JSON.stringify(genuiExampleCall())
    const events: any[] = []
    const provider = mockProvider([
      reply([{ kind: 'tool', id: 'tu-ui', name: 'RenderUI', json: args.slice(0, 120) }], 'max_tokens'),
      reply([{ kind: 'text', text: 'done' }], 'end_turn'),
    ])
    const loop = new ConversationLoop({ cwd: tempDir('cynco-cap-ui-'), config: config(), provider, emit: (e: any) => { events.push(e) } })
    await loop.handleUserMessage('draw it')

    const uiDone = events.filter(e => e?.type === 'tool.complete' && e.toolId === 'tu-ui')
    expect(uiDone.length).toBeGreaterThan(0)
    for (const e of uiDone) expect(String(e.result)).not.toContain('output limit')
    expect(provider.calls.length).toBeGreaterThanOrEqual(2)
    expect(JSON.stringify(provider.calls[1].messages)).toContain('"tool_use_id":"tu-ui"')
    globalContract.clear()
  }, 30000)

  it('a project chat: a cut reply ends the turn with max_tokens and draws no notice', async () => {
    globalContract.clear()
    const home = tempDir('cynco-cap-proj-')
    const slug = createProject(home, { name: 'Cut Reply', instructions: '' }).slug
    const events: any[] = []
    const provider = mockProvider([reply([{ kind: 'text', text: 'The first part of the' }], 'max_tokens')])
    const loop = new ConversationLoop({ cwd: join(home, slug), config: config(), provider, emit: (e: any) => { events.push(e) } })
    const b = await openBinding({ home, slug, embed: null, embedModel: 'none', contextLength: 32768 })
    if (!b.ok) throw new Error(b.reason)
    await loop.startProjectSession(b.binding, b.messages)
    try {
      await loop.handleUserMessage('tell me the story')
    } finally {
      setProjectToolContext(null)
      globalContract.clear()
    }
    expect(provider.calls).toHaveLength(1)
    expect(userTexts(loop).some(t => t.includes('output limit'))).toBe(false)
    const complete = events.filter(e => e?.type === 'message.complete')
    expect(complete.at(-1)?.stopReason).toBe('max_tokens')
  }, 30000)
})
