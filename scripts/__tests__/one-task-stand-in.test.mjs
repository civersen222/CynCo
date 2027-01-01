// The stand-in model server of the one-task container check (scripts/one-task/stand-in-server.mjs), and the
// whole check but for the container: the real loop and the real `openai-compat` provider, in this process,
// driven by the stand-in's script to a finished run, then judged by the same `evaluate` the container uses.
//
// What only the container shows is not shown here: the release, the launcher, Linux's Bash and ripgrep, the
// background process (the command here starts nothing that lasts) and the fixed ports.
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { bootstrapRemote } from '../../engine/bootstrapProvider.js'
import { runOneTask, transcriptWriter } from '../../engine/oneTask.js'
import { cyncoHome } from '../../engine/paths.js'
import { BACKGROUND_STEP, GREP, SEEDED, TASK, WRITTEN, readFolder, tryTraps } from '../one-task/container-check.mjs'
import { compareWithBaseline, evaluate } from '../one-task/evaluate.mjs'
import { bunFlags, bunfig } from '../one-task/launcher.mjs'
import { UNSCRIPTED_ANSWER, callId, replySteps, startStandIn } from '../one-task/stand-in-server.mjs'

const KEY = 'dummy-key-of-the-test'
const open = []
const dirs = []
afterEach(async () => { for (const s of open.splice(0)) await s.close() })
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const tempDir = (tag) => { const d = mkdtempSync(join(tmpdir(), `cynco-standin-${tag}-`)); dirs.push(d); return d }

const STEPS = replySteps({
  makeFile: 'echo hi', word: 'heliotrope', grepPath: '/app/notes.txt', writePath: '/app/answer.txt', writeText: 'heliotrope\n', background: 'sleep 300 &',
})
async function standIn(opts = {}) {
  const s = await startStandIn({ key: KEY, steps: STEPS, ...opts })
  open.push(s)
  return s
}
const TOOLS = [{ type: 'function', function: { name: 'Bash', parameters: {} } }]
const results = (n) => Array.from({ length: n }, (_, i) => ({ role: 'tool', tool_call_id: callId(i), content: 'ok' }))
const chatBody = (toolResults, more = {}) => ({
  model: 'm', stream: true, stream_options: { include_usage: true }, tools: TOOLS,
  messages: [{ role: 'user', content: 'the task' }, ...results(toolResults)], ...more,
})
const post = (s, body, { path = '/chat/completions', key = KEY } = {}) => fetch(`${s.baseUrl}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body),
})
/** The events of a streamed answer: each parsed, and `[DONE]` as it is. */
const events = async (resp) => (await resp.text()).split('\n\n').filter(Boolean).map((e) => {
  expect(e.startsWith('data: ')).toBe(true)
  return e === 'data: [DONE]' ? '[DONE]' : JSON.parse(e.slice(6))
})

describe('what the stand-in sends', () => {
  it('a tool call: the role, the reasoning, the call and its arguments in pieces, the finish reason, the usage, then [DONE]', async () => {
    const s = await standIn()
    const resp = await post(s, chatBody(2))
    expect(resp.headers.get('content-type')).toBe('text/event-stream')
    const all = await events(resp)
    expect(all.at(-1)).toBe('[DONE]')
    const chunks = all.slice(0, -1)
    expect(chunks[0].choices[0]).toEqual({ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null })
    expect(chunks.map(c => c.choices[0]?.delta.reasoning_content ?? '').join('')).toBe(STEPS[2].reasoning)

    const calls = chunks.flatMap(c => c.choices[0]?.delta.tool_calls ?? [])
    expect(calls[0]).toEqual({ index: 0, id: 'call_step_2', type: 'function', function: { name: 'Write', arguments: '' } })
    // In pieces: more than one, none of them naming the call again, and together the arguments.
    expect(calls.length).toBeGreaterThan(3)
    expect(calls.slice(1).every(c => c.id === undefined && c.function.name === undefined)).toBe(true)
    expect(JSON.parse(calls.map(c => c.function.arguments).join(''))).toEqual({ file_path: '/app/answer.txt', content: 'heliotrope\n' })

    expect(chunks.at(-2).choices[0]).toEqual({ index: 0, delta: {}, finish_reason: 'tool_calls' })
    expect(chunks.at(-1).choices).toEqual([])
    const u = chunks.at(-1).usage
    expect(u.prompt_tokens).toBeGreaterThan(0)
    expect(u.completion_tokens).toBeGreaterThan(0)
    expect(u.total_tokens).toBe(u.prompt_tokens + u.completion_tokens)
    expect(chunks.slice(0, -1).every(c => c.usage === undefined)).toBe(true)
  })

  it('the final answer: its text in pieces and the finish reason stop; no usage chunk for a request that asked for none', async () => {
    const s = await standIn()
    const chunks = (await events(await post(s, chatBody(4, { stream_options: undefined })))).slice(0, -1)
    const content = chunks.map(c => c.choices[0].delta.content).filter(Boolean)
    expect(content.length).toBeGreaterThan(1)
    expect(content.join('')).toBe(STEPS[4].text)
    expect(chunks.at(-1).choices[0].finish_reason).toBe('stop')
  })

  it('the step follows the tool results held, whatever else was asked in between', async () => {
    const s = await standIn()
    const named = async (body) => (await events(await post(s, body))).flatMap(c => c.choices?.[0]?.delta.tool_calls ?? [])[0]?.function.name ?? null
    expect(await named(chatBody(0))).toBe('Bash')
    await post(s, { model: 'm', messages: [{ role: 'user', content: 'a side query' }] })
    expect(await named(chatBody(0))).toBe('Bash')
    expect(await named(chatBody(1))).toBe('Grep')
    expect(await named(chatBody(2))).toBe('Write')
    expect(await named(chatBody(3))).toBe('Bash')
    expect(await named(chatBody(4))).toBeNull()
    expect(s.requests.map(r => [r.answered, r.step])).toEqual([
      ['scripted', 0], ['unscripted', null], ['scripted', 0], ['scripted', 1], ['scripted', 2], ['scripted', 3], ['scripted', 4],
    ])
  })

  it('a request with no scripted answer gets short plain text: JSON when not streamed, a stream without tools or past the end', async () => {
    const s = await standIn()
    const side = await (await post(s, { model: 'm', messages: [{ role: 'user', content: 'q' }] })).json()
    expect(side.choices).toEqual([{ index: 0, message: { role: 'assistant', content: UNSCRIPTED_ANSWER }, finish_reason: 'stop' }])
    expect(side.usage.total_tokens).toBeGreaterThan(0)
    for (const body of [chatBody(0, { tools: undefined }), chatBody(5)]) {
      const said = (await events(await post(s, body))).map(c => c.choices?.[0]?.delta.content ?? '').join('')
      expect(said).toBe(UNSCRIPTED_ANSWER)
    }
    expect(s.requests.every(r => r.answered === 'unscripted')).toBe(true)
  })
})

describe('what the stand-in records', () => {
  it('every request with its path, its key and its body, 404 for every other path, and never the key itself', async () => {
    const recordPath = join(tempDir('record'), 'requests.jsonl')
    const s = await standIn({ recordPath })
    const auth = { headers: { Authorization: `Bearer ${KEY}` } }
    expect((await fetch(`${s.baseUrl}/models`, auth)).status).toBe(404)
    expect((await fetch(`http://127.0.0.1:${s.port}/props`)).status).toBe(404)
    await (await post(s, chatBody(0), { key: 'another' })).text()
    expect((await fetch(`${s.baseUrl}/chat/completions`, { method: 'POST', body: '{"broken' })).status).toBe(400)
    expect(s.requests.map(r => [r.listener, r.method, r.path, r.bearer, r.answered])).toEqual([
      ['meter', 'GET', '/v1/models', 'the key', 'not found'],
      ['meter', 'GET', '/props', 'absent', 'not found'],
      ['meter', 'POST', '/v1/chat/completions', 'something else', 'scripted'],
      ['meter', 'POST', '/v1/chat/completions', 'absent', 'not JSON'],
    ])
    expect(s.requests[2].body.messages[0].content).toBe('the task')
    const file = readFileSync(recordPath, 'utf8')
    expect(file.trim().split('\n').map(l => JSON.parse(l))).toEqual(s.requests)
    expect(file).not.toContain(KEY)
  })

  it('a request to the embedding address, which it answers 404', async () => {
    const s = await standIn()
    const r = await fetch(`http://127.0.0.1:${s.embedPort}/api/embed`, { method: 'POST', body: JSON.stringify({ model: 'e', input: ['x'] }) })
    expect(r.status).toBe(404)
    expect(s.requests).toHaveLength(1)
    expect(s.requests[0]).toMatchObject({ listener: 'embeddings', method: 'POST', path: '/api/embed', body: { model: 'e', input: ['x'] } })
    // It serves no chat either: a run that took it for the model server must not be answered there.
    const chat = await fetch(`http://127.0.0.1:${s.embedPort}/v1/chat/completions`, { method: 'POST', body: JSON.stringify(chatBody(0)) })
    expect(chat.status).toBe(404)
    expect(s.requests[1]).toMatchObject({ listener: 'embeddings', answered: 'not found' })
  })
})

/** Why this machine cannot listen on ::1, or null. */
const noIPv6 = await new Promise((done) => {
  const s = createServer()
  s.once('error', e => done(e.code ?? e.message))
  s.listen(0, '::1', () => s.close(() => done(null)))
})

describe('the embedding address by its other name', () => {
  it.skipIf(noIPv6 !== null)(`a request to it on ::1 is recorded too${noIPv6 === null ? '' : ` (skipped: no IPv6 loopback here, ${noIPv6})`}`, async () => {
    // The second listener takes the same port number as the first, so one that was free a moment ago is asked for.
    const first = await standIn()
    const embedPort = first.embedPort
    await first.close()
    open.length = 0
    const s = await standIn({ embedPort })
    expect((await fetch(`http://[::1]:${embedPort}/api/embed`, { method: 'POST', body: '{}' })).status).toBe(404)
    expect(s.requests.map(r => [r.listener, r.path])).toEqual([['embeddings', '/api/embed']])
  })
})

describe('the traps, with the Bun on this machine', () => {
  const install = tempDir('install')
  writeFileSync(join(install, 'bunfig.toml'), bunfig)

  it('a bare Bun reads the folder\'s .env and bunfig.toml, and the launcher\'s flags keep it from both', () => {
    expect(tryTraps('bun', [], tempDir('bare'))).toEqual({ env: true, preloaded: true })
    expect(tryTraps('bun', bunFlags(install), tempDir('flags'))).toEqual({ env: false, preloaded: false })
  }, 60_000)

  it('each flag holds off its own file', () => {
    const [, noEnv, config] = bunFlags(install)
    expect(tryTraps('bun', [config], tempDir('config'))).toEqual({ env: true, preloaded: false })
    expect(tryTraps('bun', [noEnv], tempDir('env'))).toEqual({ env: false, preloaded: true })
  }, 60_000)

  it('a probe that does not start is no answer, not a clean one', () => {
    expect(tryTraps(join(install, 'no-such-bun'), [], tempDir('none'))).toBeNull()
  })
})

describe('the real loop against the stand-in', () => {
  // The Bash tool is PowerShell on Windows and bash elsewhere. Neither command here leaves a process behind: a
  // `sleep 300 &` belongs to the container, which ends with it.
  const win = process.platform === 'win32'
  const makeFile = win ? "Set-Content -Path made-by-bash.txt -Value 'made by bash'" : 'printf "made by bash\\n" > made-by-bash.txt'
  const background = win ? "Write-Output 'started'" : 'echo started'

  it('plays the script to a finished run that breaks no rule, and every compared fact is measured', async () => {
    const cwd = tempDir('task')
    for (const [path, text] of Object.entries(SEEDED)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true })
      writeFileSync(join(cwd, path), text)
    }
    const s = await standIn({
      steps: replySteps({
        makeFile, word: 'heliotrope', grepPath: join(cwd, 'notes.txt'), writePath: join(cwd, 'answer.txt'), writeText: 'heliotrope\n', background,
      }),
    })
    const transcript = join(tempDir('log'), 'cynco-transcript.jsonl')
    const before = process.env.LOCALCODE_EMBED_BASE_URL
    // The suite refuses a request to the real embedding address; here it is the stand-in's own listener.
    process.env.LOCALCODE_EMBED_BASE_URL = `http://127.0.0.1:${s.embedPort}`
    const stateDir = join(tempDir('state'), 'state')
    let result
    try {
      const config = {
        baseUrl: s.baseUrl, model: 'qwen3.8-27b', tier: 'auto', temperature: 1, maxOutputTokens: 65536, timeout: 120000,
        contextLength: 262144, tools: undefined, provider: 'openai-compat', port: 0, noScouts: true, approveAll: true, apiKey: KEY,
      }
      const { provider } = await bootstrapRemote(config)
      result = await runOneTask({
        task: TASK, provider, config, cwd, stateDir, transcript: transcriptWriter(transcript), timeoutMs: 90_000,
      })
    } finally {
      if (before === undefined) delete process.env.LOCALCODE_EMBED_BASE_URL
      else process.env.LOCALCODE_EMBED_BASE_URL = before
    }
    expect(result.reason).toBeNull()

    // The run's own files are there to be searched for the key.
    const home = { ...readFolder(cyncoHome()), ...readFolder(stateDir) }
    expect(Object.keys(home)).toContain('.cynco-debug.json')
    const judged = evaluate({
      requests: s.requests, transcriptText: readFileSync(transcript, 'utf8'),
      folder: readFolder(cwd), expected: { ...SEEDED, ...WRITTEN }, leftover: [], background: 'sleep 300', backgroundStep: BACKGROUND_STEP,
      exitCode: result.exitCode, grep: GREP, output: {}, home,
      // The probe has tests of its own above; the release's Bun is the container's.
      traps: { bare: { env: true, preloaded: true }, launcher: { env: false, preloaded: false } },
      key: KEY, task: TASK,
    })
    expect(judged.must.filter(m => !m.ok)).toEqual([])
    expect(judged.must).toHaveLength(10)
    expect(judged.compared.toolCalls).toEqual(['Bash: ok', 'Grep: ok', 'Write: ok', 'Bash: ok'])
    expect(judged.compared.scriptedRequests).toBeGreaterThanOrEqual(5)
    expect(judged.compared.temperatures.every(t => typeof t === 'number')).toBe(true)
    expect(judged.compared.maxTokens.every(t => typeof t === 'number')).toBe(true)
    expect(judged.compared.tools).toEqual(expect.arrayContaining(['Bash', 'Grep', 'Write']))
    expect(judged.compared.backgroundCall).toBe('answered at once')
    expect(judged.noted.startUpReads).toEqual(['GET /v1/models', 'GET /props'])
    // The comparison is of these very facts: equal to themselves, and a changed one is said.
    const baseline = { recorded: true, facts: JSON.parse(JSON.stringify(judged.compared)) }
    expect(compareWithBaseline(judged.compared, baseline)).toEqual([])
  }, 120_000)
})
