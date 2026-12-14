// scripts/cynco-qualify.mjs: measures a described model on this PC and writes its qualification record.
//
// In process through main(argv, deps). Every dependency outside the process is replaced: the
// gpu-busy.json reader and writer, isGpuBusy, the open baselines, the card, host and process memory
// readers, the server's version, git, the bootstrap and the process manager, the environment, and the
// home and guard folders (temp folders of this file). deps() is a Proxy that throws on any key it was
// not given, so a dependency the script reads and this file forgot fails the case instead of reaching
// the real one. The model server is one stand-in llama-server (node:http, port 0) with switches; the
// provider the bootstrap hands back is a real LlamaCppProvider on it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main, QUALIFY_CLAIM_MS, USAGE } from '../cynco-qualify.mjs'
import { LlamaCppProvider } from '../../engine/llama/provider.js'
import { LLAMA_CPP_BUILD } from '../../engine/llama/binaryManager.js'
import { ggufBytes, QWEN4_HEADER } from '../../engine/__tests__/helpers/ggufBytes.js'
import { loadAgenticFixture } from '../../benchmark/true/benchAgentic.js'

const dirs = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const tempHome = () => { const d = mkdtempSync(join(tmpdir(), 'cynco-qualify-')); dirs.push(d); return d }
const GGUF = ggufBytes(QWEN4_HEADER)

// Task 5's template with its two raises, and the word `tools`.
const TEMPLATE = "{%- if tools %}{{- 'tools' }}{%- endif %}\n{%- if enable_thinking is false and reasoning_effort != 'off' %}\n{{- raise_exception('Conflicting thinking settings') }}\n{%- endif %}\n{%- if not messages %}{{ raise_exception(\"No messages provided\") }}{%- endif %}"

// The stand-in's switches, set by the bootstrap of each run. `outOfTokens`: a request with tools gets reasoning only and
// ends on the length limit. `toolMaxTokens`: the max_tokens of each request with tools, in order.
const sw = { keyIgnored: false, strictSystem: false, dropCalls: false, reasonsOnly: false, outOfTokens: false, tokPerSec: 100, toolMaxTokens: [], onCompletion: () => {} }
let server
let base = ''
let port = 0
// F328: the stand-in takes requests with this key only, /health aside, as the real server does; what was refused is counted.
const KEY = 'a'.repeat(64) + '-cynco'
let refusedForKey = []

const json = (res, status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)) }
const refuse = (res, message) => json(res, 400, { error: { code: 400, message, type: 'invalid_request_error' } })
// Qwen4's template with reasoning_effort high raises on enable_thinking: false.
const thinkingOff = (body) => body?.chat_template_kwargs?.enable_thinking === false

function completion(res, body) {
  if (thinkingOff(body)) return refuse(res, 'Conflicting thinking settings')
  sw.onCompletion()
  const promptChars = (body.messages ?? []).reduce((n, m) => n + String(m.content ?? '').length, 0)
  const usage = { prompt_tokens: Math.ceil(promptChars / 4), completion_tokens: 8, total_tokens: Math.ceil(promptChars / 4) + 8 }
  const timings = { prompt_n: usage.prompt_tokens, predicted_n: 8, predicted_per_second: sw.tokPerSec }
  if (!body.stream) {
    const message = sw.reasonsOnly
      ? { role: 'assistant', content: '', reasoning_content: 'The text is a log of a lock on a canal.' }
      : { role: 'assistant', content: 'The text is the log of a canal lock. Its keepers mend gates and pumps. The water stays level.' }
    return json(res, 200, { id: 'c1', object: 'chat.completion', choices: [{ index: 0, message, finish_reason: 'stop' }], usage, timings })
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`)
  const chunk = (delta, finish = null) => ({ id: 'c1', object: 'chat.completion.chunk', model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })
  const tools = body.tools?.length > 0
  if (tools) sw.toolMaxTokens.push(body.max_tokens)
  if (tools && sw.outOfTokens) {
    send(chunk({ reasoning_content: 'The user wants a file read. Let me think about which tool fits' }))
    send(chunk({}, 'length'))
    send({ id: 'c1', object: 'chat.completion.chunk', model: 'm', choices: [], usage, timings })
    return res.end('data: [DONE]\n\n')
  }
  if (tools && !sw.dropCalls) {
    send(chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: body.tools[0].function.name, arguments: '{"path":"a"}' } }] }))
  } else {
    send(chunk({ content: tools ? '<tool_call>\n{"name": "read_file", "arguments": {"path": "a"}}\n</tool_call>' : 'word '.repeat(8) }))
  }
  send(chunk({}, tools && !sw.dropCalls ? 'tool_calls' : 'stop'))
  send({ id: 'c1', object: 'chat.completion.chunk', model: 'm', choices: [], usage, timings })
  res.end('data: [DONE]\n\n')
}

function handle(req, res, raw) {
  const url = (req.url ?? '').split('?')[0]
  const body = raw ? JSON.parse(raw) : {}
  if (req.method === 'GET' && url === '/health') return json(res, 200, { status: 'ok' })
  if (!sw.keyIgnored && req.headers.authorization !== `Bearer ${KEY}`) { refusedForKey.push(`${req.method} ${url}`); return json(res, 401, { error: { code: 401, message: 'Invalid API Key', type: 'authentication_error' } }) }
  if (req.method === 'GET' && url === '/props') return json(res, 200, { chat_template: TEMPLATE })
  if (req.method === 'POST' && url === '/apply-template') {
    if (thinkingOff(body)) return refuse(res, 'Conflicting thinking settings')
    if (sw.strictSystem && body.messages.some((m, i) => i > 0 && m.role === 'system')) return refuse(res, 'System message must be at the beginning.')
    return json(res, 200, { prompt: body.messages.map(m => String(m.content ?? '')).join('\n') })
  }
  if (req.method === 'POST' && url === '/tokenize') return json(res, 200, { tokens: new Array(Math.ceil(String(body.content ?? '').length / 4)).fill(1) })
  if (req.method === 'POST' && url === '/v1/chat/completions') return completion(res, body)
  json(res, 404, { error: { code: 404, message: 'File Not Found', type: 'not_found_error' } })
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (c) => { raw += c })
    req.on('end', () => handle(req, res, raw))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  port = server.address().port
  base = `http://127.0.0.1:${port}`
})
afterAll(() => new Promise((r) => { server.closeAllConnections(); server.close(() => r()) }))

/** Everything main reads, replaced; a key main reads that is not here throws. */
function deps(over = {}) {
  const home = over.home ?? tempHome()
  const modelDir = join(home, 'models', 'm')
  const modelPath = join(modelDir, 'm.gguf')
  if (!existsSync(modelPath)) { mkdirSync(modelDir, { recursive: true }); writeFileSync(modelPath, GGUF) }
  const env = { ...(over.env ?? {}) }
  const holders = over.holders ?? { dedicatedMib: 24000, sharedMib: 0 }
  const descriptor = over.descriptor === null ? null : {
    file: join(modelDir, 'model.yaml'), name: 'm', family: 'qwen-chatml', llamaBuild: 'b1', contextNative: 1048576,
    reasoningEfforts: ['high'], reasoningOff: { reasoning_effort: 'off' }, hostBytes: 0, serverArgs: [], ...(over.descriptor ?? {}),
  }
  const state = { bootstrapCalls: 0, pmStops: 0, busy: null, busyWrites: [], envAtBootstrap: null, busyAtBootstrap: null, ctx: 0, gpuReads: 0, order: [] }
  // Stands in for `process` as the source of SIGINT and SIGTERM.
  const listeners = new Map()
  const signals = {
    on(sig, f) { listeners.set(sig, [...(listeners.get(sig) ?? []), f]) },
    off(sig, f) { listeners.set(sig, (listeners.get(sig) ?? []).filter(g => g !== f)) },
    emit(sig) { for (const f of listeners.get(sig) ?? []) f(sig) },
  }
  const pm = {
    templateWarning: over.pm?.templateWarning ?? null,
    onEvalTokPerSec: undefined,
    checkpointCost: { baseMib: 61.41, kibPerToken: 2, source: 'gguf', detail: 'test', globalLayers: 10, localLayers: 0, ssmLayers: 30 },
    serverPid: () => 4321,
    launch: () => ({ binary: join(home, 'bin', 'llama-server.exe'), args: ['--model', modelPath, '--port', String(port), '--ctx-size', String(state.ctx), ...(over.launchArgs ?? [])] }),
    checkpointFit: over.pm?.checkpointFit ?? (() => ({ baseMib: 61.2, kibPerToken: 2.01 })),
    serverHeaders: () => ({ Authorization: `Bearer ${KEY}` }),
    noteTurnComplete: () => {},
    stop: async () => { state.pmStops++ },
  }
  const outLines = []
  const errLines = []
  const target = {
    home,
    guard: join(home, 'guard-not-made'),
    env,
    processArgv: ['bun', 'scripts/cynco-qualify.mjs'],
    out: (line) => { outLines.push(line) },
    err: (line) => { errLines.push(line) },
    now: () => new Date(),
    loadConfig: () => {
      const ctx = over.ctx ?? Number(env.LOCALCODE_CONTEXT_LENGTH ?? 4096)
      state.ctx = ctx
      return { provider: 'llama-cpp', model: 'm', port, contextLength: ctx, maxOutputTokens: over.maxOutputTokens ?? 16384, runtime: {} }
    },
    loadDescriptor: () => ({ dir: modelDir, descriptor }),
    readBusy: over.readBusy ?? (() => state.busy),
    writeBusy: (info) => { state.busyWrites.push(info); state.busy = info },
    clearBusy: () => { state.busy = null },
    isGpuBusy: over.isGpuBusy ?? (async () => false),
    openBaselines: over.openBaselines ?? (() => []),
    readGpuMemory: async () => (state.gpuReads++ === 0
      ? { totalMib: 32607, usedMib: 2607, freeMib: 30000, source: 'nvidia-smi' }
      : { totalMib: 32607, usedMib: 2607 + holders.dedicatedMib, freeMib: 30000 - holders.dedicatedMib, source: 'nvidia-smi' }),
    readHostMemory: async () => ({ totalPhysMib: over.totalPhysMib ?? 65536, availPhysMib: 40000, commitLimitMib: 100000, commitFreeMib: 60000, source: 'win32-ffi' }),
    readGpuHolders: over.readGpuHolders ?? (async () => {
      if (over.signalDuringStep) {
        // The signal arrives while step (e) waits on the card's counters, twice; the reading never comes.
        signals.emit(over.signalDuringStep)
        signals.emit(over.signalDuringStep)
        return new Promise(() => {})
      }
      return [
        { pid: 4321, adapter: 'luid_1', name: 'llama-server', dedicatedMib: holders.dedicatedMib, sharedMib: holders.sharedMib },
        { pid: 77, adapter: 'luid_1', name: 'dwm', dedicatedMib: 500, sharedMib: 0 },
      ]
    }),
    readProcessMemory: over.readProcessMemory ?? (async () => ({ privateMib: 2000, workingSetMib: 3000 })),
    readServerVersion: async () => over.versionAnswer ?? { ok: true, text: 'version: 1 (abc1234)\nbuilt with MSVC' },
    commit: () => {
      state.order.push('commit')
      state.busyAtCommit = state.busy
      if (over.commitError) throw new Error(over.commitError)
      return 'abc1234'
    },
    agenticFixture: over.agenticFixture ?? loadAgenticFixture(12),
    signals,
    installJob: async () => {
      state.order.push('job')
      return over.jobResult ?? { installed: true, reason: 'test job' }
    },
    bootstrap: async (config) => {
      state.order.push('bootstrap')
      state.bootstrapCalls++
      state.envAtBootstrap = { ...env }
      state.busyAtBootstrap = state.busy
      if (over.claimTakenDuringRun) state.busy = over.claimTakenDuringRun
      if (over.bootstrapError) throw new Error(over.bootstrapError)
      Object.assign(sw, { keyIgnored: false, strictSystem: false, dropCalls: false, reasonsOnly: false, outOfTokens: false, tokPerSec: 100, toolMaxTokens: [] }, over.server ?? {})
      sw.onCompletion = () => { if (!over.pm?.neverReportsSpeed) pm.onEvalTokPerSec?.(100) }
      const provider = new LlamaCppProvider({
        primaryUrl: base, modelName: config.model, modelsDir: join(home, 'models'), uncertaintyTrace: false, processManager: pm,
        ...(descriptor?.reasoningOff ? { reasoningOff: descriptor.reasoningOff } : {}),
      })
      return { provider, contextLength: config.contextLength }
    },
    processManager: () => (state.bootstrapCalls > 0 ? pm : undefined),
    // What the cases read back; main never reads these.
    outLines, errLines, weightsBytes: GGUF.length,
    busyNow: () => state.busy,
    listenerCount: () => [...listeners.values()].reduce((n, l) => n + l.length, 0),
    get order() { return state.order },
    get bootstrapCalls() { return state.bootstrapCalls },
    get pmStops() { return state.pmStops },
    get busyWrites() { return state.busyWrites },
    get envAtBootstrap() { return state.envAtBootstrap },
    get busyAtBootstrap() { return state.busyAtBootstrap },
    get busyAtCommit() { return state.busyAtCommit },
  }
  return new Proxy(target, {
    get(t, k, r) {
      if (typeof k === 'string' && !(k in t)) throw new Error(`deps.${k} was read but this test did not give it: a test must never reach a production default`)
      return Reflect.get(t, k, r)
    },
  })
}

describe('cynco-qualify (scripts/cynco-qualify.mjs)', () => {
  it('refuses without bootstrapping or stopping anything', async () => {
    for (const [over, why] of [
      [{ env: { LOCALCODE_MISSION_MARKER: 'X' } }, /unattended run/],
      [{ openBaselines: () => [{ runId: 'c21-w3-20261205T100000-ab12' }] }, /a mission or daemon task is running \(c21-w3-20261205T100000-ab12\); a GPU sitting is never held during one/],
      [{ readBusy: () => ({ task: 'fantasyman', triggerId: 'trades', startedAt: new Date().toISOString(), timeoutMs: 900000, pid: 4242 }) }, /held by trades \(fantasyman\), pid 4242/],
      [{ isGpuBusy: async () => true }, /a model server answers on port 8081, or a chat model is loaded.*nothing was stopped/],
      [{ openBaselines: () => { throw new Error('the open integrity baselines could not be listed (EACCES)') } }, /could not be listed \(EACCES\)/],
    ]) {
      const d = deps(over)
      expect(await main(['p'], d)).toBe(3)
      expect(d.errLines.join('\n')).toMatch(why)
      expect(d.errLines.join('\n')).toMatch(/\[qualify\] REFUSED: /)
      expect(d.bootstrapCalls).toBe(0)
      expect(d.pmStops).toBe(0)
      expect(d.busyWrites).toEqual([])
    }
  })

  it('a claim that has run out, or that is this process\'s own, does not hold the card', async () => {
    const old = { task: 'fantasyman', triggerId: 'trades', startedAt: new Date(Date.now() - 3_600_000).toISOString(), timeoutMs: 900000, pid: 4242 }
    expect(await main(['p', '--load-only'], deps({ readBusy: () => old }))).toBe(0)
    const own = { task: 'qualify', triggerId: 'qualify:p', startedAt: new Date().toISOString(), timeoutMs: QUALIFY_CLAIM_MS, pid: process.pid }
    expect(await main(['p', '--load-only'], deps({ readBusy: () => own }))).toBe(0)
  })

  it('holds the card as a one-shot does and gives it back, pass or fail', async () => {
    const d = deps()
    expect(await main(['p'], d)).toBe(0)
    expect(d.busyWrites).toEqual([expect.objectContaining({ task: 'qualify', triggerId: 'qualify:p', pid: process.pid, timeoutMs: QUALIFY_CLAIM_MS })])
    expect(d.busyAtBootstrap?.pid).toBe(process.pid)
    expect(d.busyNow()).toBeNull()
    expect(d.pmStops).toBe(1)
    const f = deps({ server: { dropCalls: true } })
    expect(await main(['p'], f)).toBe(3)
    expect(f.busyNow()).toBeNull()
    expect(f.pmStops).toBe(1)
  })

  it('gives back only its own claim: one another process wrote meanwhile is left as it is', async () => {
    const other = { task: 'fantasyman', triggerId: 'trades', startedAt: new Date().toISOString(), timeoutMs: 900000, pid: 4242 }
    const d = deps({ claimTakenDuringRun: other })
    expect(await main(['p', '--load-only'], d)).toBe(0)
    expect(d.busyNow()).toEqual(other)
  })

  it('gives the card back when the load or a step throws', async () => {
    const b = deps({ bootstrapError: 'no room on the card' })
    expect(await main(['p'], b)).toBe(3)
    expect(b.errLines.join('\n')).toMatch(/FAILED at the load: no room on the card/)
    expect(b.busyNow()).toBeNull()
    expect(b.pmStops).toBe(1)
    const e = deps({ readGpuHolders: async () => { throw new Error('the counters blew up') } })
    expect(await main(['p'], e)).toBe(3)
    expect(e.errLines.join('\n')).toMatch(/FAILED at \(e\): .*the counters blew up/)
    expect(e.busyNow()).toBeNull()
    expect(e.pmStops).toBe(1)
  })

  it('starts eagerly whatever the shell says, on the named profile, at --ctx when given', async () => {
    const d = deps({ env: { LOCALCODE_LLAMA_LAZY: 'true' } })
    await main(['p', '--ctx', '524288'], d)
    expect(d.envAtBootstrap).toMatchObject({ LOCALCODE_PROFILE: 'p', LOCALCODE_CONTEXT_LENGTH: '524288' })
    expect('LOCALCODE_LLAMA_LAZY' in d.envAtBootstrap).toBe(false)
  })

  it('a pass writes qualified/<model>@<build>.json with every section and prints QUALIFIED', async () => {
    const d = deps()
    expect(await main(['p'], d)).toBe(0)
    const rec = JSON.parse(readFileSync(join(d.home, 'qualified', 'm@b1.json'), 'utf8'))
    expect(rec).toMatchObject({ schema: 1, model: 'm', build: 'b1', profile: 'p', commit: 'abc1234', contexts: [4096], weightsBytes: d.weightsBytes,
      toolcalls: { requests: 24, pass: 24, drop: 0, error: 0 }, attentionBytesPerToken: null, draft: null })
    expect(rec.template.raises.map(r => r.message)).toEqual(['Conflicting thinking settings', 'No messages provided'])
    expect(rec.speed).toHaveLength(3)
    expect(rec.speed.every(s => s.tokPerSec === 100 && s.promptTokens > 0)).toBe(true)
    expect(rec.memory).toEqual([expect.objectContaining({ ctx: 4096, onCardMib: 24000, sharedMib: 0, cardFreeBeforeMib: 30000, cardFreeAfterMib: 6000, ramPrivateMib: 2000, ramWorkingSetMib: 3000 })])
    expect(rec.agentic).toMatchObject({ turns: 12, sessions: 2, misses: 0 })
    // The fit is the manager's; the header figures are the file's: 2 KV heads x (256 + 256) x 2 bytes is
    // 2 KiB a token, and the synthetic header carries no recurrent-state keys, so its constant term is 0.
    expect(rec.checkpoint).toEqual({ baseMib: 61.2, kibPerToken: 2.01, headerBaseMib: 0, headerKibPerToken: 2 })
    expect(rec.weightsFile).toBe('m.gguf')
    expect(rec.serverVersion).toBe('version: 1 (abc1234)')
    expect(rec.launch[0]).toMatch(/llama-server\.exe$/)
    expect(rec.sideQuery.chars).toBeGreaterThan(0)
    expect(d.outLines.at(-1)).toMatch(/^\[qualify\] QUALIFIED: .*m@b1\.json$/)
    expect(d.outLines.join('\n')).toMatch(/\(a\).*\(b\).*\(c\).*\(d\).*\(e\).*\(f\).*\(g\)/s)
    expect(d.outLines.join('\n')).toMatch(/\[qualify\] next context: /)
    expect([...d.outLines, ...d.errLines].every(l => l.startsWith('[qualify]'))).toBe(true)
  })

  it('every request of the seven steps carries the server\'s key, and the key is in no line and not in the record (F328)', async () => {
    const d = deps()
    refusedForKey = []
    expect(await main(['p'], d)).toBe(0)
    // The one refusal is the script's own look at whether the server asks for a key. GET /metrics is among the rest, whose
    // refusal would be only a line and not a failure.
    expect(refusedForKey).toEqual(['GET /props'])
    expect([...d.outLines, ...d.errLines].filter(l => l.includes(KEY))).toEqual([])
    expect(readFileSync(join(d.home, 'qualified', 'm@b1.json'), 'utf8')).not.toContain(KEY)
  })

  it.each([
    ['a', { pm: { templateWarning: 'chat template has no tool support' } }, /no tool support/],
    ['a', { server: { keyIgnored: true } }, /answers requests without its key/],
    ['b', { server: { strictSystem: true } }, /system message after the first turn/],
    ['b', { descriptor: { reasoningOff: { enable_thinking: false } } }, /Conflicting thinking settings/],
    ['b', { descriptor: { reasoningOff: undefined } }, /names no reasoning\.off.*Conflicting thinking settings/],
    ['c', { server: { dropCalls: true } }, /streamed tool calls were dropped/],
    ['d', { pm: { neverReportsSpeed: true } }, /timing line .* was not read/],
    // The slow evening of F268 in this rig's terms: the card nearly full, more of the server in shared memory than it has free.
    ['e', { holders: { dedicatedMib: 29500, sharedMib: 1686 } }, /whether all of the model is on the card is unknown: the server holds 1686 MiB in shared memory and the card has 500 MiB free/],
    ['f', { pm: { checkpointFit: () => null } }, /no checkpoint line/],
    ['g', { server: { reasonsOnly: true } }, /summary came back empty.*only in reasoning_content/],
  ])('a failure at (%s) stops there with its reason and writes no record', async (step, over, why) => {
    const d = deps(over)
    expect(await main(['p'], d)).toBe(3)
    expect(d.errLines.join('\n')).toMatch(new RegExp(`FAILED at \\(${step}\\)`))
    expect(d.errLines.join('\n')).toMatch(why)
    expect(d.errLines.join('\n')).toMatch(/no record was written/)
    expect(existsSync(join(d.home, 'qualified'))).toBe(false)
    expect(d.busyNow()).toBeNull()
  })

  // 2026-12-05, the sitting's G1: Qwen3.8 on b9529 at 131,072 held 28,438 MiB on the card and 1,372 MiB in shared memory
  // with 2,677 MiB of the card free, and wrote at its usual speed; F268's healthy load of 2026-11-30 read the same 1,372.
  // Shared memory the card has room for is not a part of the model kept off it: Windows keeps a part off the card only
  // while there is no room for it, and moves it back when room appears (F268, 19:26:48). The rig's card has 30,000 MiB
  // free before the load and the server's on-card figure less after it.
  it('(e) passes a server whose shared memory the card has room for, and records the shared figure', async () => {
    const d = deps({ holders: { dedicatedMib: 28438, sharedMib: 1372 } })
    expect(await main(['p'], d)).toBe(0)
    const rec = JSON.parse(readFileSync(join(d.home, 'qualified', 'm@b1.json'), 'utf8'))
    expect(rec.memory).toEqual([expect.objectContaining({ onCardMib: 28438, sharedMib: 1372, cardFreeAfterMib: 1562 })])
    expect(d.outLines.join('\n')).toMatch(/\(e\) the server holds 28438 MiB on the card and 1372 MiB in shared memory, which the card has room for \(1562 MiB free\)/)
  })

  it('(e) fails, as unknown, when the card has less free than the shared figure and the tolerance; one MiB more passes', async () => {
    // 1,372 shared and 64 of tolerance: 1,436 free is enough, 1,435 is not.
    const short = deps({ holders: { dedicatedMib: 28565, sharedMib: 1372 } })
    expect(await main(['p'], short)).toBe(3)
    expect(short.errLines.join('\n')).toMatch(/FAILED at \(e\): whether all of the model is on the card is unknown: the server holds 1372 MiB in shared memory and the card has 1435 MiB free/)
    const enough = deps({ holders: { dedicatedMib: 28564, sharedMib: 1372 } })
    expect(await main(['p'], enough)).toBe(0)
  })

  it('prints whole MiB of RAM, speeds to a tenth, and says the bench ran its turns in each session', async () => {
    const d = deps({ totalPhysMib: 65080.36328125, server: { tokPerSec: 270.41587003137244 } })
    expect(await main(['p'], d)).toBe(0)
    const out = d.outLines.join('\n')
    expect(out).toMatch(/this PC has 65080 MiB of RAM/)
    expect(out).toMatch(/\(d\) 270\.4 tok\/s after \d+ prompt tokens/)
    expect(out).toMatch(/\(d\) agentic: 12 turns in each of 2 sessions/)
    const rec = JSON.parse(readFileSync(join(d.home, 'qualified', 'm@b1.json'), 'utf8'))
    expect(rec.speed[0].tokPerSec).toBe(270.41587003137244)
  })

  it('a second pass at another context keeps the first row and measures the attention memory; a failed pass leaves the record alone', async () => {
    const home = tempHome()
    expect(await main(['p'], deps({ home, ctx: 262144, holders: { dedicatedMib: 24000, sharedMib: 0 } }))).toBe(0)
    expect(await main(['p', '--ctx', '524288'], deps({ home, ctx: 524288, holders: { dedicatedMib: 25280, sharedMib: 0 } }))).toBe(0)
    const rec = JSON.parse(readFileSync(join(home, 'qualified', 'm@b1.json'), 'utf8'))
    expect(rec.contexts).toEqual([262144, 524288])
    expect(rec.memory.map(r => r.ctx)).toEqual([262144, 524288])
    expect(rec.attentionBytesPerToken).toBe(5120)
    const before = readFileSync(join(home, 'qualified', 'm@b1.json'), 'utf8')
    expect(await main(['p'], deps({ home, server: { dropCalls: true } }))).toBe(3)
    expect(readFileSync(join(home, 'qualified', 'm@b1.json'), 'utf8')).toBe(before)
  })

  it('a server whose own memory cannot be read still qualifies, says so, and records nulls', async () => {
    const d = deps({ readProcessMemory: async () => null })
    expect(await main(['p'], d)).toBe(0)
    const rec = JSON.parse(readFileSync(join(d.home, 'qualified', 'm@b1.json'), 'utf8'))
    expect(rec.memory[0]).toMatchObject({ ramPrivateMib: null, ramWorkingSetMib: null, onCardMib: 24000 })
    expect(d.outLines.filter(l => /memory of the model server .* could not be read/.test(l))).toHaveLength(1)
  })

  it('--load-only stops after the load: the memory line, no record, the card given back', async () => {
    const d = deps()
    expect(await main(['p', '--load-only'], d)).toBe(0)
    expect(d.outLines.join('\n')).toMatch(/\[qualify\] loaded at 4096: 24000 MiB on the card, 0 MiB shared/)
    expect(existsSync(join(d.home, 'qualified'))).toBe(false)
    expect(d.busyNow()).toBeNull()
    expect(d.pmStops).toBe(1)
  })

  it('a model with no model.yaml is not qualified, and a bad command line is usage', async () => {
    const n = deps({ descriptor: null })
    expect(await main(['p'], n)).toBe(3)
    expect(n.errLines.join('\n')).toMatch(/REFUSED: no model\.yaml in .*a qualification record is kept for a described model only/)
    expect(n.bootstrapCalls).toBe(0)
    expect(n.busyWrites).toEqual([])
    for (const argv of [[], ['p', '--ctx', 'many'], ['p', '--ctx'], ['p', 'q'], ['p', '--lazy']]) {
      const d = deps()
      expect(await main(argv, d)).toBe(2)
      expect(d.errLines.join('\n')).toContain(USAGE)
    }
  })
})

describe('cynco-qualify: a signal, the kill-on-close job, and the build the binary reports', () => {
  it('installs the kill-on-close job before the bootstrap, as engine/main.ts does, and leaves no signal handler behind', async () => {
    const d = deps()
    expect(await main(['p'], d)).toBe(0)
    expect(d.order).toEqual(['commit', 'job', 'bootstrap'])
    expect(d.outLines).toContain('[qualify] job object: installed — test job')
    expect(d.listenerCount()).toBe(0)
  })

  it('a job that cannot be installed is said and the run goes on, as engine/main.ts goes on', async () => {
    const d = deps({ jobResult: { installed: false, reason: 'not win32 (linux); process groups handle orphans here' } })
    expect(await main(['p'], d)).toBe(0)
    expect(d.outLines).toContain('[qualify] job object: not installed — not win32 (linux); process groups handle orphans here')
    expect(d.order).toEqual(['commit', 'job', 'bootstrap'])
  })

  it('reads the commit of this checkout before the card is taken, the code that runs; a failed read says so and the record says unknown', async () => {
    // The G1 sitting of 2026-12-05 read it after step (g), with the server holding 50 GB, and git timed out at 10 s.
    const d = deps()
    expect(await main(['p'], d)).toBe(0)
    expect(d.busyAtCommit).toBeNull()
    expect(recordOf(d.home).commit).toBe('abc1234')
    const f = deps({ commitError: 'spawnSync git ETIMEDOUT' })
    expect(await main(['p'], f)).toBe(0)
    expect(recordOf(f.home).commit).toBe('unknown')
    expect(f.outLines).toContain('[qualify] the commit of this checkout could not be read (spawnSync git ETIMEDOUT); the record says unknown')
    expect(f.outLines.findIndex(l => l.includes('could not be read (spawnSync'))).toBeLessThan(f.outLines.findIndex(l => l.includes('the card is held')))
  })

  it.each([['SIGINT', 130], ['SIGTERM', 143]])('%s while a step runs stops the server once, gives the card back, writes no record and exits %i', async (sig, code) => {
    const d = deps({ signalDuringStep: sig })
    expect(await main(['p'], d)).toBe(code)
    expect(d.errLines.filter(l => l === `[qualify] interrupted (${sig}): stopping the model server and giving the card back`)).toHaveLength(1)
    expect(d.errLines.join('\n')).toMatch(/no record was written/)
    expect(d.pmStops).toBe(1)
    expect(d.busyNow()).toBeNull()
    expect(existsSync(join(d.home, 'qualified'))).toBe(false)
    expect(d.listenerCount()).toBe(0)
  })

  it('the record is for the build the binary reports: another build, or an answer that is not one, fails at the build check before (a) and leaves the record alone', async () => {
    const home = tempHome()
    const pinned = { ok: true, text: `version: ${LLAMA_CPP_BUILD.slice(1)} (96fbe0039)\nbuilt with MSVC` }
    expect(await main(['p'], deps({ home, descriptor: { llamaBuild: undefined }, versionAnswer: pinned }))).toBe(0)
    const file = join(home, 'qualified', `m@${LLAMA_CPP_BUILD}.json`)
    const before = readFileSync(file, 'utf8')
    const other = deps({ home, descriptor: { llamaBuild: undefined }, versionAnswer: { ok: true, text: 'version: 9600 (deadbeef)\nbuilt with MSVC' } })
    expect(await main(['p'], other)).toBe(3)
    expect(other.errLines.join('\n')).toMatch(new RegExp(`FAILED at the build check: .*reports build b9600.*this record would be for build ${LLAMA_CPP_BUILD}`))
    expect(other.errLines.join('\n')).toMatch(/no record was written/)
    expect(other.outLines.join('\n')).not.toMatch(/\(a\)/)
    expect(other.busyNow()).toBeNull()
    expect(other.pmStops).toBe(1)
    expect(readFileSync(file, 'utf8')).toBe(before)
    for (const [answer, why] of [
      [{ ok: true, text: 'llama-server, a build of some kind' }, /could not be read as a build/],
      [{ ok: false, why: 'could not be started (ENOENT)' }, /could not be asked its build \(could not be started \(ENOENT\)\)/],
    ]) {
      const d = deps({ home, descriptor: { llamaBuild: undefined }, versionAnswer: answer })
      expect(await main(['p'], d)).toBe(3)
      expect(d.errLines.join('\n')).toMatch(/FAILED at the build check: /)
      expect(d.errLines.join('\n')).toMatch(why)
      expect(readFileSync(file, 'utf8')).toBe(before)
    }
  })
})

const recordOf = (home, build = 'b1') => JSON.parse(readFileSync(join(home, 'qualified', `m@${build}.json`), 'utf8'))

describe('cynco-qualify: the final fix wave of slice M2 (commit A)', () => {
  it('a memory row carries the shape of its launch: the cache types, the spec type and the shard names (I5)', async () => {
    const d = deps({ launchArgs: ['--cache-type-k', 'q8_0', '--cache-type-v', 'q4_0', '--spec-type', 'draft-mtp'] })
    expect(await main(['p'], d)).toBe(0)
    expect(recordOf(d.home).memory[0].shape).toEqual({ cacheTypeK: 'q8_0', cacheTypeV: 'q4_0', specType: 'draft-mtp', shards: [] })
    const plain = deps()
    expect(await main(['p'], plain)).toBe(0)
    expect(recordOf(plain.home).memory[0].shape).toEqual({ cacheTypeK: 'f16', cacheTypeV: 'f16', specType: 'none', shards: [] })
  })

  it('a pass on a launch of another shape drops the earlier rows, says how many and why, and pairs none of them (I5)', async () => {
    const home = tempHome()
    expect(await main(['p'], deps({ home, ctx: 262144, holders: { dedicatedMib: 24000, sharedMib: 0 } }))).toBe(0)
    const q = deps({ home, ctx: 524288, holders: { dedicatedMib: 25280, sharedMib: 0 }, launchArgs: ['--cache-type-k', 'q8_0', '--cache-type-v', 'q8_0'] })
    expect(await main(['p', '--ctx', '524288'], q)).toBe(0)
    const rec = recordOf(home)
    expect(rec.memory.map(r => r.ctx)).toEqual([524288])
    expect(rec.contexts).toEqual([524288])
    expect(rec.attentionBytesPerToken).toBeNull()
    expect(q.outLines).toContain('[qualify] 1 memory row of the earlier record is dropped: it was measured on a launch of cache f16/f16, spec type none, shards none, and this launch is of cache q8_0/q8_0, spec type none, shards none')
    // The same shape again keeps the row and pairs the two.
    const again = deps({ home, ctx: 262144, holders: { dedicatedMib: 24000, sharedMib: 0 }, launchArgs: ['--cache-type-k', 'q8_0', '--cache-type-v', 'q8_0'] })
    expect(await main(['p'], again)).toBe(0)
    expect(recordOf(home).memory.map(r => r.ctx)).toEqual([262144, 524288])
    expect(recordOf(home).attentionBytesPerToken).toBe(5120)
    expect(again.outLines.some(l => /dropped/.test(l))).toBe(false)
  })

  it('step (e) fails closed when the card\'s per-program counters cannot be read (I4)', async () => {
    const d = deps({ readGpuHolders: async () => null })
    expect(await main(['p'], d)).toBe(3)
    expect(d.errLines).toContain('[qualify] FAILED at (e): whether all of the model is on the card is unknown: the card\'s per-program counters could not be read')
    expect(existsSync(join(d.home, 'qualified'))).toBe(false)
  })

  it('step (e) fails closed when the counters have no row for the model server (I4)', async () => {
    const d = deps({ readGpuHolders: async () => [{ pid: 77, adapter: 'luid_1', name: 'dwm', dedicatedMib: 500, sharedMib: 0 }] })
    expect(await main(['p'], d)).toBe(3)
    expect(d.errLines).toContain('[qualify] FAILED at (e): whether all of the model is on the card is unknown: the card\'s counters have no row for the model server (pid 4321)')
    expect(existsSync(join(d.home, 'qualified'))).toBe(false)
  })

  it('a failure after the record was written says the record was written, read from the file (m8)', async () => {
    const home = tempHome()
    const d = deps({ home, launchArgs: ['--shard', join(home, 'no-such-shard.gguf')] })
    expect(await main(['p'], d)).toBe(3)
    const err = d.errLines.join('\n')
    expect(err).toMatch(/\[qualify\] FAILED: .*no-such-shard\.gguf/)
    expect(err).toMatch(/\[qualify\] the record was written before the failure: .*m@b1\.json/)
    expect(err).not.toMatch(/no record was written/)
    expect(recordOf(home).memory[0].shape.shards).toEqual(['no-such-shard.gguf'])
    // A write that fails leaves no record, and says so.
    const blocked = tempHome()
    writeFileSync(join(blocked, 'qualified'), 'a file where the folder goes')
    const b = deps({ home: blocked })
    expect(await main(['p'], b)).toBe(3)
    expect(b.errLines.join('\n')).toMatch(/\[qualify\] FAILED: /)
    expect(b.errLines.join('\n')).toMatch(/\[qualify\] no record was written/)
  })

  it('agentic.turns is the fixture\'s length (m11)', async () => {
    const d = deps({ agenticFixture: loadAgenticFixture(12).slice(0, 5) })
    expect(await main(['p'], d)).toBe(0)
    expect(recordOf(d.home).agentic).toMatchObject({ turns: 5, sessions: 2 })
    expect(d.outLines.some(l => l.startsWith('[qualify] (d) agentic: 5 turns in each of 2 sessions'))).toBe(true)
  })

  it('the stream probe asks for the launch\'s reasoning budget plus 512 tokens (M1)', async () => {
    const d = deps({ launchArgs: ['--reasoning-budget', '256'] })
    expect(await main(['p'], d)).toBe(0)
    expect(sw.toolMaxTokens.slice(0, 24)).toEqual(new Array(24).fill(768))
    expect(d.outLines).toContain('[qualify] (c) the stream probe asks for 768 tokens: the launch\'s reasoning budget of 256 and 512 more')
  })

  it('a launch whose reasoning budget is not a number of tokens is probed with the engine\'s own cap on a turn (residual pass, item 1)', async () => {
    // -1 is unlimited: a real turn of that launch is cut only at the engine's max_output_tokens.
    const unlimited = deps({ launchArgs: ['--reasoning-budget', '-1'], maxOutputTokens: 9000 })
    expect(await main(['p'], unlimited)).toBe(0)
    expect(sw.toolMaxTokens.slice(0, 24)).toEqual(new Array(24).fill(9000))
    expect(unlimited.outLines).toContain('[qualify] (c) the launch\'s --reasoning-budget is -1, not a number of tokens: the stream probe asks for 9000 tokens, the engine\'s own cap on a turn')
    const none = deps({ maxOutputTokens: 9000 })
    expect(await main(['p'], none)).toBe(0)
    expect(sw.toolMaxTokens.slice(0, 24)).toEqual(new Array(24).fill(9000))
    expect(none.outLines).toContain('[qualify] (c) the launch sets no --reasoning-budget: the stream probe asks for 9000 tokens, the engine\'s own cap on a turn')
  })

  it('a turn that ran out of tokens while reasoning is named so in step (c), apart from a lost call (M1)', async () => {
    const d = deps({ launchArgs: ['--reasoning-budget', '256'], server: { outOfTokens: true } })
    expect(await main(['p'], d)).toBe(3)
    expect(d.outLines.some(l => /^\[qualify\] \(c\) S1#1 +DROP +ran out of tokens while reasoning/.test(l))).toBe(true)
    expect(d.errLines.join('\n')).toMatch(/FAILED at \(c\): streamed tool calls were dropped or failed: 24 dropped, 24 of them because the turn ran out of tokens while reasoning at max_tokens 768, and 0 failed of 24/)
    const lost = deps({ server: { dropCalls: true } })
    expect(await main(['p'], lost)).toBe(3)
    expect(lost.errLines.join('\n')).toMatch(/FAILED at \(c\): streamed tool calls were dropped or failed: 24 dropped and 0 failed of 24/)
    expect(lost.errLines.join('\n')).not.toMatch(/ran out of tokens/)
  })

  it('starts with neither the lazy switch nor the idle unload, whatever the shell says (M2)', async () => {
    const d = deps({ env: { LOCALCODE_LLAMA_LAZY: 'true', LOCALCODE_LLAMA_IDLE_UNLOAD_MS: '60000' } })
    expect(await main(['p', '--load-only'], d)).toBe(0)
    expect('LOCALCODE_LLAMA_LAZY' in d.envAtBootstrap).toBe(false)
    expect('LOCALCODE_LLAMA_IDLE_UNLOAD_MS' in d.envAtBootstrap).toBe(false)
  })

  it('starts the server at trace verbosity, where b12973 writes its checkpoint lines; a verbosity the shell set is kept (F282)', async () => {
    const d = deps()
    expect(await main(['p', '--load-only'], d)).toBe(0)
    expect(d.envAtBootstrap.LLAMA_ARG_LOG_VERBOSITY).toBe('4')
    const set = deps({ env: { LLAMA_ARG_LOG_VERBOSITY: '3' } })
    expect(await main(['p', '--load-only'], set)).toBe(0)
    expect(set.envAtBootstrap.LLAMA_ARG_LOG_VERBOSITY).toBe('3')
  })

  it('the build check is buildRefusal\'s sentence and a clause naming the record (M3)', async () => {
    const named = deps({ versionAnswer: { ok: true, text: 'version: 2 (abc1234)\nbuilt with MSVC' } })
    expect(await main(['p'], named)).toBe(3)
    expect(named.errLines.join('\n')).toMatch(/FAILED at the build check: llama-server at .*llama-server\.exe reports build b2 \("version: 2 \(abc1234\)"\), but model\.yaml at .*model\.yaml says llama_build: b1: install build b1 in the bin-b1 folder of the CynCo home.*; this record would be for build b1: .*m@b1\.json/)
    const pinned = deps({ descriptor: { llamaBuild: undefined }, versionAnswer: { ok: true, text: 'version: 9600 (deadbeef)' } })
    expect(await main(['p'], pinned)).toBe(3)
    expect(pinned.errLines.join('\n')).toMatch(new RegExp(`names no llama_build, so the pinned build ${LLAMA_CPP_BUILD} is wanted: .*; this record would be for build ${LLAMA_CPP_BUILD}: .*m@${LLAMA_CPP_BUILD}\\.json`))
  })

  it('a busy card is refused with every signal isGpuBusy answers on (M5)', async () => {
    const d = deps({ isGpuBusy: async () => true })
    expect(await main(['p'], d)).toBe(3)
    expect(d.errLines).toContain('[qualify] REFUSED: the card is in use: a model server answers on port 8081, or a chat model is loaded (a llama-server runs that is not an embedding server), or a program holds 4 GiB or more of the card (a game, ComfyUI); the live engine\'s model unloads when it has been idle; nothing was stopped')
  })

  it('the usage is tagged and lists every exit code (m12, m17)', () => {
    const lines = USAGE.split('\n')
    expect(lines.every(l => l.startsWith('[qualify] '))).toBe(true)
    for (const code of [/\b0 qualified/, /\b1 the script itself crashed/, /\b2 usage/, /\b3 refused or failed/, /\b130 .*SIGINT/, /\b143 .*SIGTERM/]) expect(USAGE).toMatch(code)
  })
})
