/**
 * The dynamic thinking cap, end to end (docs/decisions/2026-12-08-dynamic-thinking-cap.md):
 * the real ConversationLoop and the real LlamaCppProvider against a llama-server stand-in on
 * port 0, in the style of engine/__tests__/llama/thinkingCap.test.ts.
 *
 * What is held here: the loop asks the regulator before each model call and puts its cap on
 * the request; the provider enforces it as it enforces a stuck turn's cap and reports back
 * what it did; that report is the next decision's evidence; the owner sees the cap and its
 * reason on `governance.status`; each decision is in the S3 journal with its inputs and its
 * outcome; and with the switch off the request is what it was before.
 *
 * The stand-in ends every stream with the usage and timings chunk llama-server sends, so the
 * loop runs the branch it runs against the real server (F321: that chunk overwrites the loop's
 * own count of answer tokens with the whole completion). The profile's budget is 512 here so
 * that a cap of 256 is reached in a few hundred chunks.
 */
import { describe, expect, it, afterAll, afterEach, beforeAll, vi } from 'vitest'
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import { LlamaCppProvider } from '../../llama/provider.js'
import { globalContract } from '../../tools/contract.js'
import { initJournal } from '../../training/decisionJournal.js'
import type { LocalCodeConfig } from '../../config.js'
import type { ThinkingCapFrame } from '../../bridge/protocol.js'

// Every test here runs whole turns of a real loop, up to five model calls each, against an HTTP
// server. Alone that is one to three seconds; in a full suite run on 2026-12-08 one of them passed
// the 5 s default and was the run's only failure.
vi.setConfig({ testTimeout: 30_000 })

const dirs: string[] = []
const servers: Server[] = []
let journalDir = ''
beforeAll(() => {
  journalDir = mkdtempSync(join(tmpdir(), 'cynco-thinkcap-journal-'))
  dirs.push(journalDir)
  initJournal(journalDir)
})
afterEach(() => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close() }
  delete process.env.LOCALCODE_THINKING_CAP
  delete process.env.LOCALCODE_MISSION_MARKER
})
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
async function waitFor(pred: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now()
  while (!pred() && Date.now() - t0 < ms) await sleep(10)
}

/**
 * One streamed reply of the stand-in: so many reasoning chunks (one character each, or
 * `charsPerChunk`, as when guess-ahead puts several tokens in a chunk), then a Read call of a
 * file (`tool`), a Read call of a folder, which fails (`toolFails`), nothing at all because the
 * output limit cut it (`cut`), or a closing text.
 */
type Reply = { reasoning: number; tool?: boolean; toolFails?: boolean; cut?: boolean; charsPerChunk?: number }

/**
 * A llama-server stand-in. Each streamed completion `n` has the id `cmpl-<n>`. With control
 * 'ok' it ends a completion's reasoning when asked to, as llama-server does; with '404' it has
 * no control endpoint and the reasoning runs to its end. A non-streamed completion (a side
 * query) is answered with a short text and is not counted.
 */
async function standIn(opts: { replies: Reply[] | ((body: any) => Reply); control: 'ok' | '404'; cwd: string }) {
  const bodies: any[] = []
  const controls: any[] = []
  const endAsked = new Set<string>()
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', async () => {
      const url = req.url ?? ''
      if (url === '/v1/chat/completions/control') {
        const body = JSON.parse(raw)
        controls.push(body)
        if (opts.control === '404') { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not Found'); return }
        endAsked.add(body.id)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true }))
        return
      }
      if (url !== '/v1/chat/completions') { res.writeHead(404); res.end(); return }
      const body = JSON.parse(raw)
      if (body.stream !== true) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ id: 'side', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] }))
        return
      }
      bodies.push(body)
      const n = bodies.length
      const id = `cmpl-${n}`
      const reply = typeof opts.replies === 'function' ? opts.replies(body) : (opts.replies[n - 1] ?? { reasoning: 2 })
      const send = (delta: unknown, finish: string | null = null) =>
        res.write(`data: ${JSON.stringify({ id, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      let reasoned = 0
      for (; reasoned < reply.reasoning && !endAsked.has(id); reasoned++) {
        send({ reasoning_content: 'x'.repeat(reply.charsPerChunk ?? 1) })
        // Let the provider read and a control request arrive, without a timer: a 1 ms sleep is up to 15 ms on Windows.
        if (reasoned % 16 === 15) await new Promise<void>(r => setImmediate(r))
      }
      // The answer goes out a word a chunk, as a token a chunk, and is counted as sent.
      let answered = 0
      const say = (text: string) => { for (const word of text.match(/\S+\s*/g) ?? []) { send({ content: word }); answered++ } }
      if (reply.cut) {
        send({}, 'length')
      } else if (reply.tool || reply.toolFails) {
        const file = join(opts.cwd, `f${n}.txt`)
        if (!existsSync(file)) writeFileSync(file, `file ${n}\n`)
        say(`Reading file ${n}.`)
        send({ tool_calls: [{ index: 0, id: `call_${n}`, type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: reply.toolFails ? opts.cwd : file }) } }] })
        answered++
        send({}, 'tool_calls')
      } else {
        say(`Answer ${n}: the gate reads the contract and decides.`)
        send({}, 'stop')
      }
      // llama-server's last chunk: the completion's token counts, reasoning included, and its timings.
      const completion = reasoned + answered
      res.write(`data: ${JSON.stringify({
        id, choices: [],
        usage: { prompt_tokens: 100, completion_tokens: completion, total_tokens: 100 + completion },
        timings: { cache_n: 90, prompt_n: 10, prompt_ms: 5, predicted_n: completion, predicted_ms: completion * 10 },
      })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  servers.push(server)
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, bodies, controls }
}

const MODEL = 'qwen3.8-27b'
const QUESTION = 'Explain how the gate in this repository reaches its decision, please.'

function config(): LocalCodeConfig {
  return {
    baseUrl: 'http://localhost:11434', model: MODEL, tier: 'auto', temperature: 0.7,
    maxOutputTokens: 8192, timeout: 120000, contextLength: 131072, tools: undefined, noScouts: true, approveAll: true,
    runtime: { reasoningBudget: 512 },
  } as LocalCodeConfig
}

type Run = {
  frames: Array<ThinkingCapFrame | null>; bodies: any[]; controls: any[]; events: any[]; sessionId: string; logged: string[]
  /** What the loop told the governance about each sealed call. */
  sealed: Array<{ thinkingTokens: number; totalTokens: number }>
}

/** One message through a real loop on the real provider; `frames[i]` is the cap reading of streamed call i. */
async function run(opts: {
  replies: Reply[] | ((body: any) => Reply); message?: string; messages?: string[]; control?: 'ok' | '404'; unattended?: boolean; stuck?: number
}): Promise<Run> {
  globalContract.clear()
  const cwd = mkdtempSync(join(tmpdir(), 'cynco-thinkcap-'))
  dirs.push(cwd)
  const srv = await standIn({ replies: opts.replies, control: opts.control ?? 'ok', cwd })
  const provider = new LlamaCppProvider({
    primaryUrl: srv.url, modelName: MODEL, modelsDir: '/fake/models', uncertaintyTrace: false,
    streamFirstByteMs: 60_000, streamIdleMs: 60_000,
  })
  const events: any[] = []
  const logged: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')) })
  const loop = new ConversationLoop({ cwd, config: config(), provider, emit: (e: any) => { events.push(e) }, allowedTools: ['Read'] })
  const gov = loop.getGovernance()
  if (opts.stuck !== undefined) gov.getStuckCount = () => opts.stuck!
  const sealed: Run['sealed'] = []
  const onTurnComplete = gov.onTurnComplete.bind(gov)
  gov.onTurnComplete = (metrics) => { sealed.push({ thinkingTokens: metrics.thinkingTokens, totalTokens: metrics.totalTokens }); onTurnComplete(metrics) }
  for (const message of opts.messages ?? [opts.message ?? QUESTION]) {
    await loop.handleUserMessage(message, opts.unattended ? { unattended: true } : undefined)
  }
  const sessionId = gov.getSessionId()
  gov.close()
  log.mockRestore()
  const frames = events.filter(e => e.type === 'governance.status').map(e => (e.thinkingCap ?? null) as ThinkingCapFrame | null)
  return { frames, bodies: srv.bodies, controls: srv.controls, events, sessionId, logged, sealed }
}

const capLines = (r: Run) => r.logged.filter(l => l.startsWith('[thinking-cap]'))

function journalEntries(sessionId: string): any[] {
  const file = join(journalDir, 's3-decisions.jsonl')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
    .filter(e => e.decision?.kind === 'thinking-cap' && e.sessionId === sessionId)
}

/** Three calls that each read a file after 20 tokens of thought, then one that thinks for 420, then the answer. */
const SPARE_THEN_DEEP: Reply[] = [{ reasoning: 20, tool: true }, { reasoning: 20, tool: true }, { reasoning: 20, tool: true }, { reasoning: 420, tool: true }, { reasoning: 5 }]

describe('the thinking cap is decided for each model call (interactive, switch at its default)', () => {
  it('falls after three calls that acted with thought to spare, and rises to the ceiling after a reply whose reasoning the cap ended', async () => {
    const r = await run({ replies: SPARE_THEN_DEEP })

    // Calls 1 to 3: a new message gets the whole budget, which is the launch flag, and it holds:
    // nothing rides the request. The reasoning is the provider's count, not half of it (F321).
    for (const i of [0, 1, 2]) expect('reasoning_control' in r.bodies[i]).toBe(false)
    expect(r.frames[0]).toMatchObject({ cap: 512, floor: 256, ceiling: 512, rule: 'new-turn', enforced: true, authority: 'legacy', onRequest: null, reasoningTokens: 20, endedByCap: false })
    expect(r.frames[1]).toMatchObject({ cap: 512, rule: 'hold', onRequest: null, reasoningTokens: 20 })
    expect(r.frames[2]).toMatchObject({ cap: 512, rule: 'hold', onRequest: null, reasoningTokens: 20 })

    // Call 4: three calls acted and none thought past 20 of 512 tokens, so half; the provider ends the reasoning at 256.
    expect(r.bodies[3].reasoning_control).toBe(true)
    await waitFor(() => r.controls.length >= 1)
    expect(r.controls).toEqual([{ id: 'cmpl-4', action: 'reasoning_end' }])
    expect(r.frames[3]).toMatchObject({ cap: 256, rule: 'spare', moved: 'lowered', onRequest: 256, endedByCap: true, held: true })
    expect(r.frames[3]!.reasoningTokens).toBeGreaterThanOrEqual(256)

    // Call 5: reasoning that the cap ended gets the whole budget back.
    expect('reasoning_control' in r.bodies[4]).toBe(false)
    expect(r.frames[4]).toMatchObject({ cap: 512, rule: 'cap-reached', moved: 'raised', onRequest: null })
    expect(r.frames[4]!.reason).toContain('its cap of 256')

    // The log says each decision in one line, before the call it is for.
    const lines = capLines(r)
    expect(lines[0]).toBe('[thinking-cap] 512 of 256..512 tokens (new-turn, held): a new message, and what it needs is not known yet: the whole budget')
    expect(lines[3]).toBe('[thinking-cap] 256 of 256..512 tokens (spare, lowered): the last 3 calls each acted and none thought past 20 tokens, an eighth or less of the cap of 512: half of it')
    expect(lines[4]).toMatch(/^\[thinking-cap\] 512 of 256\.\.512 tokens \(cap-reached, raised\): the last call's reasoning was ended by its cap of 256 after about \d+ tokens: the whole budget$/)

    // Never outside the policy's bounds, and every frame says why.
    for (const f of r.frames) {
      expect(f).not.toBeNull()
      expect(f!.cap).toBeGreaterThanOrEqual(256)
      expect(f!.cap).toBeLessThanOrEqual(512)
      expect(f!.reason.length).toBeGreaterThan(0)
    }
  })

  it('F321: the thinking share is taken from deltas the server\'s usage chunk does not overwrite', async () => {
    // 200 reasoning chunks, then three words and a tool call: the server's last chunk says the
    // completion was 204 tokens, reasoning included.
    const r = await run({ replies: [{ reasoning: 200, tool: true }, { reasoning: 5 }] })
    // The turn line names the deltas the loop saw, where it printed the completion count (204+200r).
    expect(r.logged.find(l => l.startsWith('[loop] message_stop'))).toContain('deltas=4+200r, decode=204')
    // 204 x 200 / 204: the governance is told 200 thinking tokens of 204. It was told 101
    // (204 x 200 / 404), so the homeostat's S4 pressure read 0.5 where the call was nearly all thought.
    expect(r.sealed[0]).toEqual({ thinkingTokens: 200, totalTokens: 204 })
    // The regulator reads the provider's own count, as before.
    expect(r.frames[0]).toMatchObject({ reasoningTokens: 200 })
  })

  it('F321: a reply that is part thought and part answer is split as its deltas were', async () => {
    // 12 reasoning chunks and a nine-word answer: 21 tokens, 12 of them thought. It read 8 (21 x 12 / 33).
    const r = await run({ replies: [{ reasoning: 12 }] })
    expect(r.sealed[0]).toEqual({ thinkingTokens: 12, totalTokens: 21 })
  })

  it('a chunk that carries several tokens is counted as the provider counts it, the count that would enforce a cap', async () => {
    // 20 chunks of 40 characters: 20 by the loop's deltas, 200 by the provider (a quarter of the characters).
    const r = await run({ replies: [{ reasoning: 20, charsPerChunk: 40, tool: true }, { reasoning: 5 }] })
    expect(r.frames[0]).toMatchObject({ onRequest: null, reasoningTokens: 200 })
  })

  it('writes each decision to the S3 journal with its inputs and what came back', async () => {
    const r = await run({ replies: SPARE_THEN_DEEP })
    const entries = journalEntries(r.sessionId)
    expect(entries.length).toBeGreaterThanOrEqual(5)
    expect(entries[0]).toMatchObject({
      system: 'S3',
      input: { floor: 256, ceiling: 512, newTurn: true, stuckTurns: 0, unattended: false, actedRun: [] },
      decision: { kind: 'thinking-cap', cap: 512, rule: 'new-turn', enforced: true, authority: 'legacy', onRequest: null },
      outcome: { reasoningTokens: 20, endedByCap: false, toolCalls: 1, stopReason: 'tool_use' },
    })
    expect(entries[3]).toMatchObject({
      input: { newTurn: false, actedRun: [20, 20, 20], previous: { cap: 512, reasoningTokens: 20, toolCalls: 1, toolsFailed: false } },
      decision: { cap: 256, rule: 'spare', onRequest: 256 },
      outcome: { endedByCap: true, held: true },
    })
    expect(entries[3].outcome.answerDeltas).toBeGreaterThan(0)
    expect(typeof entries[3].outcome.firstAnswerMs).toBe('number')
    expect(typeof entries[3].decision.reason).toBe('string')
  })

  it('rises after a failed tool call: the failure reaches the next decision', async () => {
    const r = await run({ replies: [{ reasoning: 20, toolFails: true }, { reasoning: 5 }] })
    expect(r.frames[1]).toMatchObject({ cap: 512, rule: 'tool-failed' })
    expect(journalEntries(r.sessionId)[1]).toMatchObject({ input: { previous: { toolsFailed: true } } })
  })

  it('a reply cut at the output limit while still reasoning halves the next cap', async () => {
    const r = await run({ replies: [{ reasoning: 30, cut: true }, { reasoning: 5 }] })
    expect(journalEntries(r.sessionId)[0]).toMatchObject({ outcome: { stopReason: 'max_tokens', cutWhileReasoning: true, answerDeltas: 0, reasoningTokens: 30 } })
    expect(r.frames[1]).toMatchObject({ cap: 256, rule: 'cut-reasoning', moved: 'lowered', onRequest: 256 })
  })

  it('falls for a trivial message: "thanks" gets half the budget from its first call', async () => {
    const r = await run({ replies: [{ reasoning: 5 }], message: 'thanks' })
    expect(r.bodies[0].reasoning_control).toBe(true)
    expect(r.frames[0]).toMatchObject({ cap: 256, rule: 'trivial', moved: 'lowered', onRequest: 256, enforced: true })
  })

  it('one stuck turn does not touch it; a stuck loop halves it from the second', async () => {
    const one = await run({ replies: [{ reasoning: 5 }], stuck: 1 })
    expect('reasoning_control' in one.bodies[0]).toBe(false)
    expect(one.frames[0]).toMatchObject({ cap: 512, rule: 'new-turn' })
    const two = await run({ replies: [{ reasoning: 5 }], stuck: 2 })
    expect(two.bodies[0].reasoning_control).toBe(true)
    expect(two.frames[0]).toMatchObject({ cap: 256, rule: 'stuck', onRequest: 256 })
  })

  it('the stuck tier keeps its own cap and the smallest wins: at three stuck turns the request carries 64', async () => {
    const r = await run({ replies: [{ reasoning: 5 }], stuck: 3 })
    expect(r.bodies[0].reasoning_control).toBe(true)
    expect(r.frames[0]).toMatchObject({ cap: 256, rule: 'stuck', onRequest: 64 })
  })
})

describe('the switch and the authority', () => {
  it('LOCALCODE_THINKING_CAP=fixed is what it was before: no decision, no cap on any request, nothing in the journal', async () => {
    process.env.LOCALCODE_THINKING_CAP = 'fixed'
    const r = await run({ replies: SPARE_THEN_DEEP })
    expect(r.bodies.length).toBeGreaterThanOrEqual(5)
    for (const body of r.bodies) {
      expect('reasoning_control' in body).toBe(false)
      expect('chat_template_kwargs' in body).toBe(false)
    }
    expect(r.controls).toEqual([])
    for (const f of r.frames) expect(f).toBeNull()
    expect(journalEntries(r.sessionId)).toEqual([])
    expect(capLines(r)).toEqual([])
  })

  it('a stuck turn under the switch off still carries the stuck tier\'s 64', async () => {
    process.env.LOCALCODE_THINKING_CAP = 'fixed'
    const r = await run({ replies: [{ reasoning: 5 }], stuck: 3 })
    expect(r.bodies[0].reasoning_control).toBe(true)
    expect(r.frames[0]).toBeNull()
  })

  it('an unattended turn is advised, not capped: the decision is made and recorded, and the request carries nothing', async () => {
    const r = await run({ replies: [{ reasoning: 5 }], message: 'thanks', unattended: true })
    expect(r.frames[0]).toMatchObject({ cap: 256, rule: 'trivial', enforced: false, authority: 'advisory', onRequest: null })
    expect(capLines(r)[0]).toContain('advisory in this unattended run, not applied')
    for (const body of r.bodies) expect('reasoning_control' in body).toBe(false)
    const entries = journalEntries(r.sessionId)
    expect(entries[0]).toMatchObject({ input: { unattended: true }, decision: { cap: 256, enforced: false, authority: 'advisory', onRequest: null } })
  })

  it('an advised run is a shadow run: a call that thought past the advised cap is recorded as one the cap would have ended, and the next decision reads it so', async () => {
    const r = await run({ replies: [{ reasoning: 400, tool: true }, { reasoning: 5 }], message: 'thanks', unattended: true })
    expect(journalEntries(r.sessionId)[0]).toMatchObject({ decision: { cap: 256, enforced: false }, outcome: { reasoningTokens: 400, endedByCap: false, wouldHaveEnded: true } })
    expect(r.frames[1]).toMatchObject({ cap: 512, rule: 'cap-reached', enforced: false })
    expect(r.controls).toEqual([])
  })

  it('an engine started as a mission is unattended whatever the message says', async () => {
    process.env.LOCALCODE_MISSION_MARKER = 'thinking-cap-test'
    const r = await run({ replies: [{ reasoning: 5 }], message: 'thanks' })
    expect(r.frames[0]).toMatchObject({ cap: 256, rule: 'trivial', enforced: false, authority: 'advisory', onRequest: null })
    for (const body of r.bodies) expect('reasoning_control' in body).toBe(false)
  })

  it('LOCALCODE_THINKING_CAP=enforce is the operator\'s word for an unattended run: it is capped there too, never above the profile\'s budget', async () => {
    process.env.LOCALCODE_THINKING_CAP = 'enforce'
    const r = await run({ replies: [{ reasoning: 5 }], message: 'thanks', unattended: true })
    expect(r.frames[0]).toMatchObject({ cap: 256, enforced: true, authority: 'legacy', onRequest: 256 })
    expect(r.bodies[0].reasoning_control).toBe(true)
    for (const f of r.frames) if (f) expect(f.cap).toBeLessThanOrEqual(512)
  })
})

describe('a click delivered at a turn\'s end is a message from outside', () => {
  it('the loop marks the call that answers it as the first of a new turn (source: the click branch of runModelLoop)', () => {
    const src = readFileSync(new URL('../../bridge/conversationLoop.ts', import.meta.url), 'utf8')
    const at = src.indexOf('const clicked = loopOpts?.candidate ? undefined : this.pendingUiActions.shift()')
    expect(at).toBeGreaterThan(0)
    const branch = src.slice(at, src.indexOf('continue', src.indexOf('this.warmImages()', at)))
    expect(branch).toContain('this.thinkingCapNewTurn = true')
  })
})

describe('a model server that does not end reasoning on request', () => {
  it('costs the cap and nothing else: the turns run, and after two caps it did not hold the profile\'s budget stands', async () => {
    // The stand-in has no control endpoint. It answers a capped request with 700 tokens of reasoning
    // and a tool call, and any other request with a short text. "thanks" is trivial, so the first call
    // of each turn is capped at 256 for as long as the regulator still lowers.
    const r = await run({
      control: '404', messages: ['thanks', 'thanks', 'thanks'],
      replies: body => body.reasoning_control === true ? { reasoning: 700, tool: true } : { reasoning: 5 },
    })
    const frames = r.frames.filter((f): f is ThinkingCapFrame => f !== null)
    const capped = frames.filter(f => f.onRequest !== null)
    // Two caps were tried and neither held: the reasoning ran on to 700 of 256.
    expect(capped.map(f => ({ rule: f.rule, onRequest: f.onRequest, endedByCap: f.endedByCap, held: f.held, reasoningTokens: f.reasoningTokens })))
      .toEqual([
        { rule: 'trivial', onRequest: 256, endedByCap: true, held: false, reasoningTokens: 700 },
        { rule: 'trivial', onRequest: 256, endedByCap: true, held: false, reasoningTokens: 700 },
      ])
    // After the second, every decision is the profile's budget and says why: the third "thanks" is not capped.
    const after = frames.slice(frames.indexOf(capped[1]) + 1)
    expect(after.length).toBeGreaterThanOrEqual(2)
    for (const f of after) {
      expect(f).toMatchObject({ rule: 'unheld', cap: 512, onRequest: null })
      expect(f.reason).toContain('did not end reasoning')
    }
    expect(r.bodies.filter(b => b.reasoning_control === true)).toHaveLength(2)
    await waitFor(() => r.controls.length >= 2)
    expect(r.controls.length).toBe(2)
    // Each turn ended as a turn, not as an error.
    expect(r.events.some(e => e.type === 'session.error')).toBe(false)
    expect(r.events.filter(e => e.type === 'message.complete').length).toBe(3)
  })
})
