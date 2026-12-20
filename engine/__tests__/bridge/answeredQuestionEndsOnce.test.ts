/**
 * An answered question ends its turn once (F297, F298).
 *
 * Four recorded chats, replayed against the real ConversationLoop. In each the
 * model answered the question and the loop then sent a message of its own that
 * started another round:
 *
 *   - 2026-12-08, Qwen4: after a web search and the two-sentence answer, the S2
 *     nudge ("Do not describe what you will do. Call a tool now."). The model
 *     answered it with ContractStatus, two ContractAssertPass and the answer a
 *     second time.
 *   - 2026-11-16, Qwen3.8: after "OK", the contract's enforcement message
 *     ("[System] You are NOT done ... Run the test suite NOW"). Two
 *     ContractAssertPass and "Contract complete" followed.
 *   - 2026-12-05, Qwen4 (the G6 sitting): after the answer to "Which of those
 *     files is the largest?", the same enforcement message; ContractStatus,
 *     ContractAssertPass and "there was nothing to test" followed.
 *   - 2026-12-08, Qwen4: after a one-sentence answer (37 characters), the summary
 *     follow-up, which named ContractAssertPass among the tools to summarise. A
 *     paragraph about the contract assertions followed.
 *
 * The replay provider sends what the model sent, call by call, in the wire shape
 * of the llama.cpp provider (reasoning deltas, text deltas, tool blocks, the
 * finish reason). When the loop asks for a call past the recorded answer, the
 * provider goes on with the recorded second round, so before the fix each test
 * reproduces its journal message for message.
 */
import { describe, expect, it, afterAll, afterEach, beforeAll } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import { globalContract } from '../../tools/contract.js'
import { getToolByName } from '../../tools/registry.js'
import type { Provider, ModelCapabilities, CompletionRequest } from '../../provider.js'
import type { StreamEvent } from '../../types.js'
import type { LocalCodeConfig } from '../../config.js'

type Block =
  | { type: 'thinking'; text: string }
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
type RecordedTurn = {
  journal: string
  user: string
  answerAt: number
  deltas: [number, number][] | null
  calls: { event: number; content: Block[] }[]
  toolResults: Record<string, string>
  loopMessages: { event: number; text: string }[]
}

const here = dirname(fileURLToPath(import.meta.url))
const RECORDED = JSON.parse(readFileSync(join(here, '../fixtures/answered-question-chats.json'), 'utf8')).turns as Record<string, RecordedTurn>

const NUDGE = /Call a tool now|You MUST call a tool|FINAL WARNING: Call a tool|CONTINUE WORKING/
const ENFORCEMENT = /^\[System\] You are NOT done\. Contract has/
const SUMMARY = /^Before we wrap up, briefly summarize/

const dirs: string[] = []
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(d)
  return d
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 })
})
afterEach(() => { globalContract.clear() })

function config(): LocalCodeConfig {
  return {
    baseUrl: 'http://localhost:11434', model: 'test-model', tier: 'auto', temperature: 0.7,
    maxOutputTokens: 8192, timeout: 120000, contextLength: 131072, tools: undefined, noScouts: true, approveAll: true,
  } as LocalCodeConfig
}

/** `text` in `n` pieces (at least one, at most one per character): the recorded delta count of a call. */
function pieces(text: string, n: number): string[] {
  const count = Math.max(1, Math.min(n, text.length))
  const size = Math.ceil(text.length / count)
  const out: string[] = []
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size))
  return out
}

/**
 * One recorded assistant message as the llama.cpp provider streams it: the
 * reasoning first, then the text, then each tool call, then the finish reason
 * on a `message_delta`. `deltas` is the engine log's count for that call
 * (output deltas, reasoning deltas); the output count covers the text and the
 * tool calls' argument JSON together, as the loop counts them.
 */
function wire(content: Block[], deltas: [number, number] | undefined): StreamEvent[] {
  const [outputDeltas, reasoningDeltas] = deltas ?? [1, 1]
  const out: any[] = [{ type: 'message_start', message: { id: 'm', model: 'test-model', usage: { input_tokens: 10, output_tokens: 0 } } }]
  const uses = content.filter(b => b.type === 'tool_use')
  const textual = content.filter(b => b.type === 'text')
  const share = Math.max(1, Math.floor(outputDeltas / Math.max(1, uses.length + textual.length)))
  let index = 0
  for (const b of content) {
    if (b.type === 'thinking') {
      for (const p of pieces(b.text, reasoningDeltas)) out.push({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: p } })
    } else if (b.type === 'text') {
      for (const p of pieces(b.text, share)) out.push({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: p } })
    } else {
      index++
      out.push({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } })
      for (const p of pieces(JSON.stringify(b.input), share)) out.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: p } })
    }
  }
  out.push({ type: 'message_delta', delta: { stop_reason: uses.length > 0 ? 'tool_use' : 'end_turn' }, usage: {} })
  out.push({ type: 'message_stop' })
  return out as StreamEvent[]
}

function replayProvider(turn: RecordedTurn): Provider & { calls: CompletionRequest[] } {
  const calls: CompletionRequest[] = []
  const p = {
    name: 'mock',
    calls,
    async healthCheck() { return true },
    async listModels() { return [] },
    async probeCapabilities(): Promise<ModelCapabilities> {
      return { tier: 'advanced', toolUse: 'native', thinking: 'native', vision: false, jsonMode: true, contextLength: 262144, streaming: true }
    },
    // Native tool calls and a reasoning channel, as the live engine had ("mode=native" in its log).
    capabilityOverride() { return { toolUse: 'native' as const, thinking: 'native' as const } },
    async complete() { throw new Error('not implemented') },
    async *stream(r: CompletionRequest): AsyncGenerator<StreamEvent> {
      calls.push(r)
      const n = calls.length - 1
      const recorded = turn.calls[n]
      yield* wire(recorded ? recorded.content : [{ type: 'text', text: 'done' }], turn.deltas?.[n])
    },
  }
  return p as unknown as Provider & { calls: CompletionRequest[] }
}

/**
 * The tools whose recorded result cannot be had again in a test (a shell on the
 * owner's checkout, the web) answer with what the journal recorded. The
 * contract tools and load_tools run for real.
 */
const STUBBED = ['Bash', 'WebSearch', 'WebFetch'] as const
const originals = new Map<string, unknown>()
let recordedResult: (tool: string) => string = () => ''
beforeAll(() => {
  for (const name of STUBBED) {
    const tool = getToolByName(name)
    if (!tool) throw new Error(`tool ${name} is not registered`)
    originals.set(name, tool.execute)
    tool.execute = async () => ({ output: recordedResult(name), isError: false })
  }
})
afterAll(() => {
  for (const name of STUBBED) {
    const tool = getToolByName(name)
    if (tool) tool.execute = originals.get(name) as typeof tool.execute
  }
})

function resultsByTool(turn: RecordedTurn): (tool: string) => string {
  const byName = new Map<string, string>()
  for (const call of turn.calls) {
    for (const b of call.content) {
      if (b.type === 'tool_use' && turn.toolResults[b.id] !== undefined && !byName.has(b.name)) byName.set(b.name, turn.toolResults[b.id]!)
    }
  }
  return tool => byName.get(tool) ?? `no recorded result for ${tool}`
}

/** The text of every user message in the loop's history that is not a tool result. */
function userTexts(loop: ConversationLoop): string[] {
  const out: string[] = []
  for (const m of loop.getMessages() as any[]) {
    if (m.role !== 'user' || !Array.isArray(m.content)) continue
    for (const b of m.content) if (b.type === 'text') out.push(String(b.text))
  }
  return out
}

function assistantTexts(loop: ConversationLoop): string[] {
  const out: string[] = []
  for (const m of loop.getMessages() as any[]) {
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue
    const t = (m.content as any[]).filter(b => b.type === 'text').map(b => String(b.text)).join('')
    if (t.trim()) out.push(t)
  }
  return out
}

async function replay(turn: RecordedTurn, opts?: { unattended?: boolean }) {
  globalContract.clear()
  recordedResult = resultsByTool(turn)
  const events: any[] = []
  const provider = replayProvider(turn)
  const loop = new ConversationLoop({ cwd: tempDir('cynco-answered-'), config: config(), provider, emit: (e: any) => { events.push(e) } })
  await loop.handleUserMessage(turn.user, opts)
  return { loop, events, provider }
}

const answerOf = (turn: RecordedTurn): string =>
  turn.calls[turn.answerAt]!.content.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join('')

describe('an answered question ends its turn once (F297)', () => {
  it('the recorded turns are the ones this file says they are', () => {
    // The fixture is the journal: what the loop added after each answer is on record.
    expect(RECORDED.moeCache!.loopMessages.some(m => NUDGE.test(m.text))).toBe(true)
    expect(RECORDED.healthCheck!.loopMessages.some(m => ENFORCEMENT.test(m.text))).toBe(true)
    expect(RECORDED.largestFile!.loopMessages.some(m => ENFORCEMENT.test(m.text))).toBe(true)
    expect(RECORDED.countFiles!.loopMessages.some(m => SUMMARY.test(m.text))).toBe(true)
    expect(RECORDED.moeCache!.calls).toHaveLength(7)
    expect(RECORDED.healthCheck!.calls).toHaveLength(3)
    expect(RECORDED.countFiles!.calls).toHaveLength(4)
  })

  it('Qwen4, 2026-12-08: the answer after a web search is not followed by the call-a-tool nudge', async () => {
    const turn = RECORDED.moeCache!
    const { loop, events, provider } = await replay(turn)

    const texts = userTexts(loop)
    expect(texts.filter(t => NUDGE.test(t)), 'the loop sent no nudge').toEqual([])
    expect(texts.filter(t => ENFORCEMENT.test(t)), 'the loop sent no enforcement message').toEqual([])
    expect(provider.calls, 'no model call after the one that answered').toHaveLength(turn.answerAt + 1)
    expect(assistantTexts(loop), 'the answer is said once').toEqual([answerOf(turn)])
    expect(events.filter(e => e?.type === 'message.complete')).toHaveLength(1)
    // The contract tools were never called: the round the nudge started is gone.
    const called = events.filter(e => e?.type === 'tool.start').map(e => e.toolName)
    expect(called).toEqual(['load_tools', 'WebSearch', 'WebFetch'])
    // The contract is closed, and by the reply, so the next message gets a contract of its own.
    expect(globalContract.isComplete()).toBe(true)
    expect(globalContract.getStatus()).toContain('the reply that ended the turn')
  }, 30000)

  it('Qwen4, 2026-12-08: the engine never sends the recorded thinking as answer text (F299 is the page\'s)', async () => {
    // "Summarize in two sentences, including the URL." came on the server's
    // reasoning channel (the log's `deltas=171+11r`: eleven reasoning deltas).
    // Through the stream translator, callModel and the loop it stays a
    // thinking block and a `stream.thinking` frame; no `stream.token` holds it.
    const turn = RECORDED.moeCache!
    const { loop, events } = await replay(turn)
    const planning = 'Summarize in two sentences, including the URL.'
    const thinking = events.filter(e => e?.type === 'stream.thinking').map(e => e.text).join('')
    const tokens = events.filter(e => e?.type === 'stream.token').map(e => e.text).join('')
    expect(thinking).toContain(planning)
    expect(thinking).toContain('Best result: official documentation on github.com. Fetching it now.')
    expect(tokens).toBe(answerOf(turn))
    const answering = (loop.getMessages() as any[]).filter(m => m.role === 'assistant').at(-1)
    expect(answering.content.map((b: any) => b.type)).toEqual(['thinking', 'text'])
    expect(answering.content[0].text).toBe(planning)
    expect(answering.content[1].text).not.toContain(planning)
  }, 30000)

  it('a best-of-N candidate closes nothing: its turn is thrown away, the contract is not', () => {
    // Pinned by source text: a candidate run needs a repository with a test
    // suite and worktrees, and what is owed here is one condition.
    const src = readFileSync(join(here, '../../bridge/conversationLoop.ts'), 'utf8').split(/\r?\n/)
    for (const name of ['answeredQuestion', 'shortAnswer']) {
      const line = src.find(l => l.includes(`const ${name} = `))
      expect(line, `the loop's ${name} line`).toBeDefined()
      expect(line).toContain('!loopOpts?.candidate')
      expect(line).toContain('!this.unattendedActive')
    }
  })

  it('Qwen3.8, 2026-11-16: "OK" is not followed by the contract\'s "You are NOT done"', async () => {
    const turn = RECORDED.healthCheck!
    const { loop, events, provider } = await replay(turn)

    const texts = userTexts(loop)
    expect(texts.filter(t => ENFORCEMENT.test(t)), 'the loop sent no enforcement message').toEqual([])
    expect(texts.filter(t => NUDGE.test(t)), 'the loop sent no nudge').toEqual([])
    expect(provider.calls).toHaveLength(1)
    expect(assistantTexts(loop)).toEqual(['OK'])
    expect(events.filter(e => e?.type === 'message.complete')).toHaveLength(1)
    expect(events.filter(e => e?.type === 'tool.start')).toEqual([])
    expect(globalContract.isComplete()).toBe(true)
  }, 30000)

  it('Qwen4, 2026-12-05 (the G6 sitting): "Which of those files is the largest?" is a question too', async () => {
    // No verb of the classifier's lists is in it, so it was "a general task"
    // with one assertion the reply could not close; the model answered, was
    // told to run the test suite, and wrote "there was nothing to test".
    const turn = RECORDED.largestFile!
    expect(turn.user).toBe('Which of those files is the largest?')
    const { loop, events, provider } = await replay(turn)

    const texts = userTexts(loop)
    expect(texts.filter(t => ENFORCEMENT.test(t)), 'the loop sent no enforcement message').toEqual([])
    expect(texts.filter(t => NUDGE.test(t)), 'the loop sent no nudge').toEqual([])
    expect(provider.calls).toHaveLength(1)
    expect(assistantTexts(loop)).toEqual([answerOf(turn)])
    expect(events.filter(e => e?.type === 'message.complete')).toHaveLength(1)
    expect(events.filter(e => e?.type === 'tool.start')).toEqual([])
  }, 30000)

  it('the next message gets a contract of its own, not the answered one', async () => {
    const turn = RECORDED.healthCheck!
    const { loop } = await replay(turn)
    const before = globalContract.snapshot().title
    await loop.handleUserMessage('Explain what the health check looks at, in one sentence.')
    expect(globalContract.snapshot().title).not.toBe(before)
  }, 30000)

  it('an unattended message keeps the push: a mission is not a chat', async () => {
    const turn = RECORDED.moeCache!
    const { loop, provider } = await replay(turn, { unattended: true })
    expect(userTexts(loop).some(t => NUDGE.test(t)), 'the nudge still reaches an unattended run').toBe(true)
    expect(provider.calls.length).toBeGreaterThan(turn.answerAt + 1)
  }, 30000)

  it('a reply with no text closes nothing: thinking alone is not an answer', async () => {
    const recorded = RECORDED.healthCheck!
    const silent: RecordedTurn = {
      ...recorded,
      deltas: [[1, 40]],
      calls: [{ event: 1, content: [{ type: 'thinking', text: 'The user wants the single word OK. I will reply with it.' }] }, ...recorded.calls.slice(1)],
    }
    const { loop, provider } = await replay(silent)
    expect(userTexts(loop).some(t => NUDGE.test(t) || ENFORCEMENT.test(t)), 'the loop pushed a turn that said nothing').toBe(true)
    expect(provider.calls.length).toBeGreaterThan(1)
  }, 30000)

  it('a question that forbids changes ends with its answer: nothing pushes the model to write (F341)', async () => {
    // The pilot of 2026-12-20: the model had answered, was told to call a tool, found "Code was modified" and
    // "Changes committed to git" in its contract, and wrote a file the message had ruled out.
    const turn: RecordedTurn = {
      journal: 'made for this test', answerAt: 1, deltas: null, toolResults: {}, loopMessages: [],
      user: 'For each of these statements, find out what the notes say. 1: The lease starts on 1 June. Do not change any file.',
      calls: [
        { event: 1, content: [{ type: 'tool_use', id: 'g1', name: 'Glob', input: { pattern: '**/*.md' } }] },
        { event: 2, content: [{ type: 'text', text: '1: not in the notes' }] },
        { event: 3, content: [{ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: 'answer.md', content: '1: not in the notes' } }] },
      ],
    }
    const { loop, events, provider } = await replay(turn)
    expect(userTexts(loop).filter(t => NUDGE.test(t) || ENFORCEMENT.test(t))).toEqual([])
    expect(provider.calls).toHaveLength(2)
    expect(events.filter(e => e?.type === 'tool.start').map(e => e.toolName)).toEqual(['Glob'])
    expect(assistantTexts(loop)).toEqual(['1: not in the notes'])
  }, 30000)

  it('an edit task that ends in prose is still held to its contract', async () => {
    globalContract.clear()
    const cwd = tempDir('cynco-answered-edit-')
    writeFileSync(join(cwd, 'subject.txt'), 'teh file\n', 'utf8')
    const turn: RecordedTurn = {
      journal: '(not recorded: the scope of the fix)',
      user: 'Fix the typo in subject.txt.',
      answerAt: 0,
      deltas: null,
      calls: [{ event: 1, content: [{ type: 'text', text: 'The typo is "teh" on the first line; it should read "the".' }] }],
      toolResults: {},
      loopMessages: [],
    }
    recordedResult = resultsByTool(turn)
    const provider = replayProvider(turn)
    const loop = new ConversationLoop({ cwd, config: config(), provider, emit: () => {} })
    await loop.handleUserMessage(turn.user)
    expect(userTexts(loop).some(t => ENFORCEMENT.test(t)), 'the enforcement message still reaches an edit task').toBe(true)
    expect(provider.calls.length).toBeGreaterThan(1)
  }, 30000)
})

describe('a short complete answer is not asked for a summary of its tool calls (F298)', () => {
  it('Qwen4, 2026-12-08: "There are 18 files in docs/decisions." ends the turn', async () => {
    const turn = RECORDED.countFiles!
    const { loop, events, provider } = await replay(turn)

    expect(userTexts(loop).filter(t => SUMMARY.test(t)), 'the loop asked for no summary').toEqual([])
    expect(events.filter(e => e?.type === 'summary.injected')).toEqual([])
    expect(provider.calls, 'no model call after the one that answered').toHaveLength(turn.answerAt + 1)
    expect(assistantTexts(loop)).toEqual(['There are 18 files in docs/decisions.'])
    expect(events.filter(e => e?.type === 'message.complete')).toHaveLength(1)
  }, 30000)

  it('a task that is not a question and ends in a few words is still asked, without the contract tools in the list', async () => {
    globalContract.clear()
    // "Run ..." is a run task for the engine (not a question): its contract is
    // closed by the model's own assertions, and the two-word reply is the
    // silence the summary follow-up exists for.
    const turn: RecordedTurn = {
      journal: '(not recorded: the scope of the fix)',
      user: 'Run the count command once more.',
      answerAt: 2,
      deltas: null,
      calls: [
        { event: 1, content: [{ type: 'tool_use', id: 'tu-bash', name: 'Bash', input: { command: '(Get-ChildItem docs/decisions -File).Count' } }] },
        { event: 3, content: [
          { type: 'tool_use', id: 'tu-p0', name: 'ContractAssertPass', input: { index: 0, evidence: 'ran it' } },
          { type: 'tool_use', id: 'tu-p1', name: 'ContractAssertPass', input: { index: 1, evidence: 'reported' } },
        ] },
        { event: 5, content: [{ type: 'text', text: 'Done.' }] },
        { event: 7, content: [{ type: 'text', text: 'I ran the count command again; it printed 18, the same number as before.' }] },
      ],
      toolResults: { 'tu-bash': '18\r\n' },
      loopMessages: [],
    }
    const { loop, events } = await replay(turn)
    const asked = userTexts(loop).filter(t => SUMMARY.test(t))
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('Bash')
    expect(asked[0]).not.toContain('Contract')
    expect(events.filter(e => e?.type === 'summary.injected')).toHaveLength(1)
  }, 30000)
})
