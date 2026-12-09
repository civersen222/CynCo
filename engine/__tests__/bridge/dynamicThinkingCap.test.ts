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
 * The profile's budget is 512 here so that a cap of 256 is reached in a few hundred chunks.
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
})
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
async function waitFor(pred: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now()
  while (!pred() && Date.now() - t0 < ms) await sleep(10)
}

/** One streamed reply of the stand-in: so many reasoning chunks (one token each), then a Read call or a closing text. */
type Reply = { reasoning: number; tool?: boolean }

/**
 * A llama-server stand-in. Each streamed completion `n` has the id `cmpl-<n>`. With control
 * 'ok' it ends a completion's reasoning when asked to, as llama-server does; with '404' it has
 * no control endpoint and the reasoning runs to its end. A non-streamed completion (a side
 * query) is answered with a short text and is not counted.
 */
async function standIn(opts: { replies: Reply[]; control: 'ok' | '404'; cwd: string }) {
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
      const reply = opts.replies[n - 1] ?? { reasoning: 2 }
      const send = (delta: unknown, finish: string | null = null) =>
        res.write(`data: ${JSON.stringify({ id, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (let i = 0; i < reply.reasoning && !endAsked.has(id); i++) {
        send({ reasoning_content: 'x' })
        if (i % 16 === 15) await sleep(1)
      }
      if (reply.tool) {
        const file = join(opts.cwd, `f${n}.txt`)
        if (!existsSync(file)) writeFileSync(file, `file ${n}\n`)
        send({ content: `Reading file ${n}.` })
        send({ tool_calls: [{ index: 0, id: `call_${n}`, type: 'function', function: { name: 'Read', arguments: JSON.stringify({ file_path: file }) } }] })
        send({}, 'tool_calls')
      } else {
        send({ content: `Answer ${n}: the gate reads the contract and decides.` })
        send({}, 'stop')
      }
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

type Run = { frames: Array<ThinkingCapFrame | null>; bodies: any[]; controls: any[]; events: any[]; sessionId: string; logged: string[] }

/** One message through a real loop on the real provider; `frames[i]` is the cap reading of streamed call i. */
async function run(opts: {
  replies: Reply[]; message?: string; control?: 'ok' | '404'; unattended?: boolean; stuck?: number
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
  await loop.handleUserMessage(opts.message ?? QUESTION, opts.unattended ? { unattended: true } : undefined)
  const sessionId = gov.getSessionId()
  gov.close()
  log.mockRestore()
  const frames = events.filter(e => e.type === 'governance.status').map(e => (e.thinkingCap ?? null) as ThinkingCapFrame | null)
  return { frames, bodies: srv.bodies, controls: srv.controls, events, sessionId, logged: logged.filter(l => l.startsWith('[thinking-cap]')) }
}

function journalEntries(sessionId: string): any[] {
  const file = join(journalDir, 's3-decisions.jsonl')
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
    .filter(e => e.decision?.kind === 'thinking-cap' && e.sessionId === sessionId)
}

describe('the thinking cap is decided for each model call (interactive, switch at its default)', () => {
  it('falls after a call that acted with thought to spare, and rises to the ceiling after a reply whose reasoning the cap ended', async () => {
    const r = await run({ replies: [{ reasoning: 20, tool: true }, { reasoning: 420, tool: true }, { reasoning: 5 }] })

    // Call 1: a new message gets the whole budget, which is the launch flag: nothing rides the request.
    expect('reasoning_control' in r.bodies[0]).toBe(false)
    expect(r.frames[0]).toMatchObject({ cap: 512, floor: 256, ceiling: 512, rule: 'new-turn', enforced: true, authority: 'legacy', onRequest: null, reasoningTokens: 20, endedByCap: false })

    // Call 2: the first call acted after 20 of 512 tokens, so half; the provider ends the reasoning at 256.
    expect(r.bodies[1].reasoning_control).toBe(true)
    await waitFor(() => r.controls.length >= 1)
    expect(r.controls).toEqual([{ id: 'cmpl-2', action: 'reasoning_end' }])
    expect(r.frames[1]).toMatchObject({ cap: 256, rule: 'spare', moved: 'lowered', onRequest: 256, endedByCap: true, held: true })
    expect(r.frames[1]!.reasoningTokens).toBeGreaterThanOrEqual(256)
    expect(r.frames[1]!.reasoningTokens).toBeLessThan(420)

    // Call 3: reasoning that the cap ended gets the whole budget back.
    expect('reasoning_control' in r.bodies[2]).toBe(false)
    expect(r.frames[2]).toMatchObject({ cap: 512, rule: 'cap-reached', moved: 'raised', onRequest: null })
    expect(r.frames[2]!.reason).toContain('256')

    // The log says each decision in one line, before the call it is for.
    expect(r.logged[0]).toBe('[thinking-cap] 512 of 256..512 tokens (new-turn, held): a new message, and what it needs is not known yet: the whole budget')
    expect(r.logged[1]).toBe('[thinking-cap] 256 of 256..512 tokens (spare, lowered): the last call acted after 20 of 512 tokens of thought: half of that cap')
    expect(r.logged[2]).toMatch(/^\[thinking-cap\] 512 of 256\.\.512 tokens \(cap-reached, raised\): the last call's reasoning was ended by its cap of 256 after about \d+ tokens: the whole budget$/)

    // Never outside the policy's bounds, and every frame says why.
    for (const f of r.frames) {
      expect(f).not.toBeNull()
      expect(f!.cap).toBeGreaterThanOrEqual(256)
      expect(f!.cap).toBeLessThanOrEqual(512)
      expect(f!.reason.length).toBeGreaterThan(0)
    }
  })

  it('writes each decision to the S3 journal with its inputs and what came back', async () => {
    const r = await run({ replies: [{ reasoning: 20, tool: true }, { reasoning: 420, tool: true }, { reasoning: 5 }] })
    const entries = journalEntries(r.sessionId)
    expect(entries.length).toBeGreaterThanOrEqual(3)
    expect(entries[0]).toMatchObject({
      system: 'S3',
      input: { floor: 256, ceiling: 512, newTurn: true, stuckTurns: 0, unattended: false },
      decision: { kind: 'thinking-cap', cap: 512, rule: 'new-turn', enforced: true, authority: 'legacy', onRequest: null },
      outcome: { reasoningTokens: 20, endedByCap: false, toolCalls: 1, stopReason: 'tool_use' },
    })
    expect(entries[1]).toMatchObject({
      input: { newTurn: false, previous: { cap: 512, reasoningTokens: 20, toolCalls: 1, toolsFailed: false } },
      decision: { cap: 256, rule: 'spare', onRequest: 256 },
      outcome: { endedByCap: true, held: true },
    })
    expect(typeof entries[1].outcome.firstAnswerMs).toBe('number')
    expect(typeof entries[1].decision.reason).toBe('string')
  })

  it('falls for a trivial message: "thanks" gets half the budget from its first call', async () => {
    const r = await run({ replies: [{ reasoning: 5 }], message: 'thanks' })
    expect(r.bodies[0].reasoning_control).toBe(true)
    expect(r.frames[0]).toMatchObject({ cap: 256, rule: 'trivial', moved: 'lowered', onRequest: 256, enforced: true })
  })

  it('falls in a stuck loop: one stuck turn halves it', async () => {
    const r = await run({ replies: [{ reasoning: 5 }], stuck: 1 })
    expect(r.bodies[0].reasoning_control).toBe(true)
    expect(r.frames[0]).toMatchObject({ cap: 256, rule: 'stuck', onRequest: 256 })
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
    const r = await run({ replies: [{ reasoning: 20, tool: true }, { reasoning: 20, tool: true }, { reasoning: 5 }] })
    expect(r.bodies.length).toBeGreaterThanOrEqual(3)
    for (const body of r.bodies) {
      expect('reasoning_control' in body).toBe(false)
      expect('chat_template_kwargs' in body).toBe(false)
    }
    expect(r.controls).toEqual([])
    for (const f of r.frames) expect(f).toBeNull()
    expect(journalEntries(r.sessionId)).toEqual([])
  })

  it('a stuck turn under the switch off still carries the stuck tier\'s 64', async () => {
    process.env.LOCALCODE_THINKING_CAP = 'fixed'
    const r = await run({ replies: [{ reasoning: 5 }], stuck: 3 })
    expect(r.bodies[0].reasoning_control).toBe(true)
    expect(r.frames[0]).toBeNull()
  })

  it('an unattended run is advised, not capped: the decision is made and recorded, and the request carries nothing', async () => {
    const r = await run({ replies: [{ reasoning: 5 }], message: 'thanks', unattended: true })
    expect(r.frames[0]).toMatchObject({ cap: 256, rule: 'trivial', enforced: false, authority: 'advisory', onRequest: null })
    expect(r.logged[0]).toContain('advisory in this unattended run, not applied')
    for (const body of r.bodies) expect('reasoning_control' in body).toBe(false)
    const entries = journalEntries(r.sessionId)
    expect(entries[0]).toMatchObject({ input: { unattended: true }, decision: { cap: 256, enforced: false, authority: 'advisory', onRequest: null } })
  })

  it('LOCALCODE_THINKING_CAP=enforce is the operator\'s word for an unattended run: it is capped there too, never above the profile\'s budget', async () => {
    process.env.LOCALCODE_THINKING_CAP = 'enforce'
    const r = await run({ replies: [{ reasoning: 5 }], message: 'thanks', unattended: true })
    expect(r.frames[0]).toMatchObject({ cap: 256, enforced: true, authority: 'legacy', onRequest: 256 })
    expect(r.bodies[0].reasoning_control).toBe(true)
    for (const f of r.frames) if (f) expect(f.cap).toBeLessThanOrEqual(512)
  })
})

describe('a model server that does not end reasoning on request', () => {
  it('costs the cap and nothing else: the turn runs, and after two caps it did not hold the profile\'s budget stands', async () => {
    const r = await run({
      control: '404',
      replies: [
        { reasoning: 20, tool: true }, { reasoning: 700, tool: true },
        { reasoning: 20, tool: true }, { reasoning: 700, tool: true },
        { reasoning: 20, tool: true }, { reasoning: 5 },
      ],
    })
    expect(r.frames.slice(0, 6).map(f => f?.rule)).toEqual(['new-turn', 'spare', 'cap-reached', 'spare', 'unheld', 'unheld'])
    expect(r.frames[1]).toMatchObject({ cap: 256, onRequest: 256, endedByCap: true, held: false, reasoningTokens: 700 })
    expect(r.frames[4]).toMatchObject({ cap: 512, onRequest: null })
    expect(r.frames[4]!.reason).toContain('did not end reasoning')
    await waitFor(() => r.controls.length >= 2)
    expect(r.controls.length).toBe(2)
    // The turn ended as a turn, not as an error.
    expect(r.events.some(e => e.type === 'session.error')).toBe(false)
    expect(r.events.some(e => e.type === 'message.complete')).toBe(true)
  })
})
