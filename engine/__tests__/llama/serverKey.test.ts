/**
 * F328: CynCo's own llama-server takes requests with a key CynCo minted for that start, and with no other.
 *
 * The real `startProcess` runs against a stand-in: `spawn` hands back a child object of the test's own (nothing is
 * started) and one HTTP server on port 0 answers for whichever child was spawned last. It refuses as the four
 * installed builds did when they were asked on 2026-12-14: `/health` answers anyone, every other route answers 401
 * unless the request carries the key that server was given in its environment. So a caller that forgets the key
 * fails here as it would against the real server.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const seam = vi.hoisted(() => ({ children: [] as any[] }))

vi.mock('child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('child_process')>()
  const spawn = ((binary: string, args: string[], opts: { env?: Record<string, string> }) => {
    const child: any = new EventEmitter()
    Object.assign(child, { stdout: new EventEmitter(), stderr: new EventEmitter(), pid: undefined, exitCode: null, signalCode: null, binary, args, env: opts?.env ?? {} })
    child.kill = () => { if (child.exitCode === null) { child.exitCode = 0; setImmediate(() => child.emit('exit', 0)) } return true }
    seam.children.push(child)
    return child
  }) as unknown as typeof real.spawn
  return { ...real, spawn }
})

import { ProcessManager, SLOT_SNAPSHOT_FILE } from '../../llama/processManager.js'
import { LlamaCppProvider } from '../../llama/provider.js'
import { BusyFallbackProvider } from '../../llama/busyFallback.js'
import { APPS_KEY_FILENAME, appsKey, dropInheritedKeys, keyHeaders, mintServerKey } from '../../llama/serverKey.js'
import { RESERVED_SERVER_FLAGS } from '../../llama/modelDescriptor.js'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import { ActivationsConsumer } from '../../brain/activationsConsumer.js'
import type { LocalCodeConfig } from '../../config.js'
import type { CompletionRequest } from '../../provider.js'

type Seen = { method: string; path: string; auth: string | undefined; status: number }
let server: Server
let port: number
let dir: string
let seen: Seen[]
let logged: string[]
let logprobsRefused: boolean
/** A build that no longer reads the key's variable: it starts as ever and answers anyone. */
let keyIgnored: boolean
const loopDir = mkdtempSync(join(tmpdir(), 'cynco-server-key-loop-'))
afterAll(() => rmSync(loopDir, { recursive: true, force: true, maxRetries: 5 }))

/** Every key the server was given, as llama-server splits them, and the one of its start, which comes first. */
const keysOf = (child: any): string[] => child.env.LLAMA_API_KEY.split(',')
const keyOf = (child: any): string => keysOf(child)[0]!
const asked = (path: string): Seen[] => seen.filter(s => s.path === path)

beforeEach(async () => {
  seam.children.length = 0
  seen = []
  logged = []
  logprobsRefused = false
  keyIgnored = false
  dir = mkdtempSync(join(tmpdir(), 'cynco-server-key-'))
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', c => { raw += c })
    req.on('end', () => {
      const path = (req.url ?? '').split('?')[0]
      const auth = req.headers.authorization
      const answer = (status: number, body: unknown) => {
        seen.push({ method: req.method ?? '', path, auth, status })
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      if (path === '/health') return answer(200, { status: 'ok' })
      const child = seam.children.at(-1)
      if (!keyIgnored && (!child || !keysOf(child).some(k => auth === `Bearer ${k}`))) return answer(401, { error: { message: 'Invalid API Key', type: 'authentication_error', code: 401 } })
      if (path === '/props') return answer(200, { chat_template: '{% if tools %}tool{% endif %}', chat_template_caps: { supports_preserve_reasoning: true } })
      if (path === '/slots') return answer(200, [{ id: 0, id_task: 7, is_processing: false }])
      if (path === '/slots/0') {
        if ((req.url ?? '').includes('action=save')) writeFileSync(join(dir, SLOT_SNAPSHOT_FILE), 'kv')
        return answer(200, { n_saved: 12, n_restored: 12 })
      }
      if (path === '/tokenize') return answer(200, { tokens: [1, 2, 3] })
      if (path === '/activations') return answer(200, { cursor: 0, n_embd: 4, entries: [] })
      if (path === '/v1/chat/completions/control') return answer(200, { success: true })
      if (path === '/v1/chat/completions') {
        const body = JSON.parse(raw)
        if (!body.stream) return answer(200, { id: 'c', model: 'm', choices: [{ message: { role: 'assistant', content: 'the answer' }, finish_reason: 'stop' }] })
        if (logprobsRefused && body.logprobs) return answer(400, { error: { message: 'logprobs is not supported with tools + stream' } })
        seen.push({ method: 'POST', path, auth, status: 200 })
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const chunk = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: 'c', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
        for (let i = 0; i < 4; i++) chunk({ reasoning_content: 'thinking a while ' })
        chunk({ content: 'hi' })
        chunk({}, 'stop')
        res.end('data: [DONE]\n\n')
        return
      }
      answer(404, { error: { message: 'File Not Found' } })
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  port = (server.address() as AddressInfo).port
  for (const level of ['log', 'error', 'warn'] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => { logged.push(parts.map(p => p instanceof Error ? p.stack : typeof p === 'string' ? p : JSON.stringify(p)).join(' ')) })
  }
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  server.closeAllConnections()
  await new Promise<void>(resolve => server.close(() => resolve()))
  rmSync(dir, { recursive: true, force: true })
})

const manager = (): ProcessManager => new ProcessManager({
  binaryPath: join(dir, 'llama-server.exe'), modelPath: join(dir, 'm.gguf'), port,
  slotSavePath: dir, storeDir: join(dir, 'store'), preSpawnCheck: async () => ({ ok: true }),
})
const start = (pm: ProcessManager): Promise<void> => (pm as any).startProcess()
const providerOn = (pm: ProcessManager, over: Record<string, unknown> = {}): LlamaCppProvider => new LlamaCppProvider({
  primaryUrl: `http://127.0.0.1:${port}`, modelName: 'm', modelsDir: dir, processManager: pm, ...over,
})
const request = (over: Partial<CompletionRequest> = {}): CompletionRequest => ({ model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }], ...over })
async function textOf(provider: LlamaCppProvider, over: Partial<CompletionRequest> = {}): Promise<string> {
  let text = ''
  for await (const e of provider.stream(request(over))) if (e.type === 'content_block_delta' && (e.delta as any).type === 'text_delta') text += (e.delta as any).text
  return text
}
const until = async (what: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !what(); i++) await new Promise(r => setTimeout(r, 10))
  expect(what()).toBe(true)
}

describe('the key and its one header (serverKey.ts)', () => {
  it('a minted key is 64 hex digits and a fixed end, and no two are the same', () => {
    const a = mintServerKey()
    expect(a).toMatch(/^[0-9a-f]{64}-cynco$/)
    expect(mintServerKey()).not.toBe(a)
  })

  it('the header is llama-server\'s bearer header; no key is no header', () => {
    expect(keyHeaders('k')).toEqual({ Authorization: 'Bearer k' })
    expect(keyHeaders(null)).toEqual({})
    expect(keyHeaders(undefined)).toEqual({})
  })

  it('the two variables llama-server would take a second key from are dropped, in any letters, and nothing else', () => {
    // The key is handed over in LLAMA_API_KEY; one the shell holds under another spelling, or a key file, would be a second one.
    const env: Record<string, string | undefined> = { LLAMA_API_KEY: 'shell', Llama_Arg_Api_Key_File: 'C:/keys.txt', LLAMA_ARG_LOG_VERBOSITY: '4', Path: 'C:/x' }
    dropInheritedKeys(env)
    expect(env).toEqual({ LLAMA_ARG_LOG_VERBOSITY: '4', Path: 'C:/x' })
  })
})

describe('the launch (F328)', () => {
  it('the key is in the server\'s environment and nowhere on its command line, which every process listing shows', async () => {
    const pm = manager()
    await start(pm)
    const child = seam.children[0]
    expect(child.env.LLAMA_API_KEY).toMatch(/^[0-9a-f]{64}-cynco$/)
    const secret = keyOf(child).replace('-cynco', '')
    expect([child.binary, ...child.args].filter(a => a.includes(secret) || a.startsWith('--api-key'))).toEqual([])
    expect(child.args).toEqual(pm.launch().args) // what is started is the launch, to the argument
    await pm.stop()
  })

  it('the engine\'s own environment does not get it, so no tool or other child inherits it', async () => {
    vi.stubEnv('LLAMA_API_KEY', undefined)
    const pm = manager()
    await start(pm)
    expect(Object.keys(process.env).filter(k => /^LLAMA_API_KEY$/i.test(k))).toEqual([])
    expect(Object.values(process.env)).not.toContain(keyOf(seam.children[0]))
    await pm.stop()
  })

  it('every start mints its own key and starts the server with it', async () => {
    const pm = manager()
    await start(pm)
    await pm.stop()
    await start(pm)
    const [first, second] = seam.children.map(keyOf)
    expect(first).toMatch(/^[0-9a-f]{64}-cynco$/)
    expect(second).toMatch(/^[0-9a-f]{64}-cynco$/)
    expect(second).not.toBe(first)
    await pm.stop()
  })

  it('the key is in no log line and not in launch() or launchOf(), which the qualification record and the switch read', async () => {
    const pm = manager()
    await start(pm)
    const child = seam.children[0]
    // Every build writes the key's last four characters at start (b12973 and b13267 at verbosity 4 only); the fixed end is what they show.
    child.stderr.emit('data', Buffer.from(`0.00.221.638 I srv          init: api_keys: ****${keyOf(child).slice(-4)}\n`))
    await pm.saveSlot()
    await pm.slotUse()
    const starting = logged.filter(l => l.startsWith('[llama-cpp] Starting: '))
    expect(starting).toHaveLength(1)
    expect(starting[0]).toContain('LLAMA_API_KEY') // the line says that there is one, and not which
    expect(logged.length).toBeGreaterThan(5)
    const secret = keyOf(child).replace('-cynco', '')
    expect(logged.filter(l => l.includes(secret) || l.includes(secret.slice(-8)))).toEqual([])
    expect(JSON.stringify(pm.launch())).not.toContain(secret)
    expect(pm.launchOf({ binaryPath: join(dir, 'llama-server.exe'), modelPath: join(dir, 'm.gguf'), port, slotSavePath: dir, storeDir: join(dir, 'store') })).toEqual(pm.launch())
    await pm.stop()
  })

  it('a key in the shell does not open the server beside CynCo\'s', async () => {
    vi.stubEnv('LLAMA_API_KEY', 'from-the-shell')
    vi.stubEnv('LLAMA_ARG_API_KEY_FILE', 'C:/keys.txt')
    const pm = manager()
    await start(pm)
    const env = seam.children[0].env
    const names = Object.keys(env).map(k => k.toUpperCase())
    expect(names).toContain('PATH')
    expect(names.filter(n => n === 'LLAMA_API_KEY')).toHaveLength(1)
    expect(env.LLAMA_API_KEY).toMatch(/^[0-9a-f]{64}-cynco$/)
    expect(Object.values(env)).not.toContain('from-the-shell')
    expect(names).not.toContain('LLAMA_ARG_API_KEY_FILE')
    expect(process.env.LLAMA_API_KEY).toBe('from-the-shell') // the shell's own is left as it was
    await pm.stop()
  })

  it('a descriptor may not set a key of its own, by either flag', () => {
    expect(RESERVED_SERVER_FLAGS.has('--api-key')).toBe(true)
    expect(RESERVED_SERVER_FLAGS.has('--api-key-file')).toBe(true)
  })
})

describe('the standing key of the owner\'s apps (the owner\'s decision of 2026-12-14)', () => {
  const ask = async (auth?: string, origin?: string): Promise<number> => (await fetch(`http://127.0.0.1:${port}/props`, {
    headers: { ...(auth ? { Authorization: `Bearer ${auth}` } : {}), ...(origin ? { Origin: origin } : {}) },
  })).status
  const withApps = (): ProcessManager => { const pm = manager(); pm.appsKey = () => appsKey(dir); return pm }
  const file = (): string => join(dir, APPS_KEY_FILENAME)

  it('is made once, into a file of its own in the CynCo home that holds nothing else, and is the same from then on', () => {
    expect(existsSync(file())).toBe(false)
    const key = appsKey(dir)!
    expect(key).toMatch(/^[0-9a-f]{64}-cynco$/)
    expect(readFileSync(file(), 'utf-8')).toBe(key) // what an app reads and sends, with nothing to parse
    expect(appsKey(dir)).toBe(key)
    expect(logged.filter(l => l.includes(key.slice(0, 12)))).toEqual([])
    expect(logged.filter(l => l.includes(file()))).toHaveLength(1) // made: said once, by its path
  })

  it('a file that does not hold a key CynCo made is not used, not shown and not written over; one that cannot be made is said', () => {
    for (const held of ['', 'hunter2', 'a,b', `${'a'.repeat(64)}-cynco,another`]) {
      logged.length = 0
      writeFileSync(file(), held)
      expect(appsKey(dir), JSON.stringify(held)).toBeNull()
      expect(readFileSync(file(), 'utf-8')).toBe(held)
      expect(logged).toHaveLength(1)
      expect(logged[0]).toContain(file())
      if (held) expect(logged[0]).not.toContain(held)
    }
    logged.length = 0
    expect(appsKey(join(dir, 'no-such-home'))).toBeNull()
    expect(logged).toHaveLength(1)
  })

  it('an editor\'s line ending after the key is no part of it', () => {
    const key = appsKey(dir)!
    writeFileSync(file(), `${key}\r\n`)
    expect(appsKey(dir)).toBe(key)
  })

  it('the server is given both: each opens it; no key, another one, both as one and a foreign origin do not', async () => {
    const pm = withApps()
    await start(pm)
    const standing = readFileSync(file(), 'utf-8')
    expect(keysOf(seam.children[0])).toEqual([expect.stringMatching(/^[0-9a-f]{64}-cynco$/), standing])
    expect(keyOf(seam.children[0])).not.toBe(standing)
    expect(await ask(standing)).toBe(200)
    expect(await ask(keyOf(seam.children[0]))).toBe(200)
    expect(await ask()).toBe(401)
    expect(await ask('another')).toBe(401)
    expect(await ask(seam.children[0].env.LLAMA_API_KEY)).toBe(401)
    expect(await ask(undefined, 'https://example.com')).toBe(401)
    await pm.stop()
  })

  it('it is the same across starts, and deleting the file closes the old one at the next start', async () => {
    const pm = withApps()
    await start(pm)
    const old = readFileSync(file(), 'utf-8')
    await pm.stop()
    await start(pm)
    expect(await ask(old)).toBe(200)
    unlinkSync(file())
    expect(await ask(old)).toBe(200) // the server that is up keeps what it was started with
    await pm.stop()
    await start(pm)
    const renewed = readFileSync(file(), 'utf-8')
    expect(renewed).not.toBe(old)
    expect(await ask(old)).toBe(401)
    expect(await ask(renewed)).toBe(200)
    await pm.stop()
  })

  it('CynCo\'s own requests never use it, and it is in no log line, argument or launch', async () => {
    const pm = withApps()
    await start(pm)
    const standing = readFileSync(file(), 'utf-8')
    const provider = providerOn(pm)
    await provider.complete(request())
    await pm.slotUse()
    await pm.saveSlot()
    expect(seen.filter(s => s.auth !== undefined).length).toBeGreaterThan(3)
    expect(seen.filter(s => s.auth === `Bearer ${standing}`)).toEqual([])
    expect(logged.filter(l => l.includes(standing.slice(0, 12)))).toEqual([])
    expect(JSON.stringify([seam.children[0].args, pm.launch()])).not.toContain(standing.slice(0, 12))
    expect(logged.filter(l => l.startsWith('[llama-cpp] Starting: '))[0]).toContain("and the apps' key")
    await pm.stop()
  })

  it('a start that gets no standing key goes on with its own alone', async () => {
    writeFileSync(file(), 'not a key')
    const pm = withApps()
    await start(pm)
    expect(keysOf(seam.children[0])).toHaveLength(1)
    expect(logged.filter(l => l.startsWith('[llama-cpp] Starting: '))[0]).not.toContain("the apps' key")
    await pm.stop()
  })

  it('bootstrapProvider wires it for every engine (wiring, by text)', () => {
    const src = readFileSync(join(process.cwd(), 'engine', 'bootstrapProvider.ts'), 'utf-8')
    expect(src).toContain('processManager.appsKey = () => appsKey()')
  })
})

describe('a server that does not ask for the key is found out at its start', () => {
  // An option a build has dropped ends the start; a variable it has stopped reading does not, and every request of
  // CynCo's is answered as before. So each start asks once without the key.
  it('a server that answers without it is said in the log and as a fault, and goes on serving', async () => {
    keyIgnored = true
    const faults: string[] = []
    const pm = manager()
    pm.onFault = r => faults.push(r)
    await start(pm)
    expect(faults).toHaveLength(1)
    expect(faults[0]).toMatch(/answers requests without its key.*web page.*does not read LLAMA_API_KEY/)
    expect(logged.filter(l => l.includes(faults[0]!))).toHaveLength(1)
    expect(pm.isRunning()).toBe(true)
    await pm.stop()
  })

  it('a server that refuses is asked once and nothing is said', async () => {
    const faults: string[] = []
    const pm = manager()
    pm.onFault = r => faults.push(r)
    await start(pm)
    expect(faults).toEqual([])
    expect(logged.filter(l => /without its key/.test(l))).toEqual([])
    expect(seen.filter(s => s.status === 401).map(s => s.path)).toEqual(['/props'])
    await pm.stop()
  })
})

describe('the process manager\'s own requests carry the key', () => {
  it('the template check after a start', async () => {
    const pm = manager()
    await start(pm)
    expect(asked('/props').map(s => [s.auth !== undefined, s.status])).toEqual([[true, 200], [false, 401]]) // and once without the key, below
    expect(pm.templateWarning).toBeNull()
    expect(pm.preservesReasoning).toBe(true)
    await pm.stop()
  })

  it('the slot save, the slot list, and the restore the next start owes', async () => {
    const pm = manager()
    await start(pm)
    expect(await pm.slotUse()).toEqual({ processing: false, tasks: '0:7' })
    await pm.unloadKeepingSlot() // the idle unload: save, then stop
    await start(pm) // another server, another key
    expect(asked('/slots').map(s => s.status)).toEqual([200])
    expect(asked('/slots/0').map(s => s.status)).toEqual([200, 200])
    expect(asked('/slots/0')[0].auth).toBe(`Bearer ${keyOf(seam.children[0])}`)
    expect(asked('/slots/0')[1].auth).toBe(`Bearer ${keyOf(seam.children[1])}`)
    await pm.stop()
  })

  it('the looks at who is on the port carry no key: the server there may be another\'s', async () => {
    const pm = manager()
    await start(pm)
    expect(await pm.isPortOccupied()).toBe(true)
    expect(await pm.portAnswersHealth()).toBe(true)
    expect(asked('/health').length).toBeGreaterThanOrEqual(3)
    expect(asked('/health').filter(s => s.auth !== undefined)).toEqual([])
    await pm.stop()
  })
})

describe('the provider\'s requests carry the key', () => {
  it('complete and countTokens', async () => {
    const pm = manager()
    await start(pm)
    const provider = providerOn(pm)
    expect((await provider.complete(request())).content).toEqual([expect.objectContaining({ type: 'text', text: 'the answer' })])
    expect(await provider.countTokens('a long enough text to tell the count from the guess')).toBe(3)
    expect(asked('/v1/chat/completions').map(s => s.status)).toEqual([200])
    expect(asked('/tokenize').map(s => s.status)).toEqual([200])
    await pm.stop()
  })

  it('stream, the control request that ends its reasoning, and the retry after a refused logprobs', async () => {
    const pm = manager()
    await start(pm)
    const provider = providerOn(pm)
    expect(await textOf(provider, { thinking: { enabled: true, budget_tokens: 2 } })).toBe('hi')
    await until(() => asked('/v1/chat/completions/control').length === 1)
    expect(asked('/v1/chat/completions/control')[0].status).toBe(200)
    logprobsRefused = true
    expect(await textOf(provider)).toBe('hi')
    expect(asked('/v1/chat/completions').map(s => s.status)).toEqual([200, 400, 200])
    await pm.stop()
  })

  it('after a restart the new server\'s key is sent, not the one before', async () => {
    const pm = manager()
    await start(pm)
    const provider = providerOn(pm)
    await provider.complete(request())
    await pm.stop()
    await start(pm)
    await provider.complete(request())
    expect(asked('/v1/chat/completions').map(s => s.auth)).toEqual(seam.children.map(c => `Bearer ${keyOf(c)}`))
    await pm.stop()
  })

  it('a server CynCo did not start gets no key: an adapter\'s own server, and a provider with no process manager', async () => {
    const other: Array<string | undefined> = []
    const adapter = createServer((req, res) => {
      other.push(req.headers.authorization)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'c', model: 'm', choices: [{ message: { role: 'assistant', content: 'from the adapter' }, finish_reason: 'stop' }], tokens: [1] }))
    })
    await new Promise<void>(resolve => adapter.listen(0, '127.0.0.1', () => resolve()))
    const adapterUrl = `http://127.0.0.1:${(adapter.address() as AddressInfo).port}`
    try {
      const pm = manager()
      await start(pm)
      const provider = providerOn(pm, { adapterUrl })
      await provider.loadAdapter('lora')
      await provider.complete(request())
      await provider.countTokens('text')
      const bare = new LlamaCppProvider({ primaryUrl: adapterUrl, modelName: 'm', modelsDir: dir })
      await bare.complete(request())
      expect(other).toEqual([undefined, undefined, undefined])
      await pm.stop()
    } finally {
      await new Promise<void>(resolve => adapter.close(() => resolve()))
    }
  })
})

describe('the callers that post to the server past the provider carry the key', () => {
  const config = (): LocalCodeConfig => ({
    baseUrl: 'http://localhost:11434', model: 'm', tier: 'auto', temperature: 0.7, maxOutputTokens: 8192, timeout: 120000,
    contextLength: 131072, tools: undefined, noScouts: true, approveAll: true, provider: 'llama-cpp', port,
  } as LocalCodeConfig)

  it('the side query: compaction summaries, reflections, the vibe controller\'s questions', async () => {
    const pm = manager()
    await start(pm)
    const loop = new ConversationLoop({ cwd: loopDir, emit: () => {}, config: config(), provider: providerOn(pm) })
    expect(await loop.runSideQuery('summarise')).toBe('the answer')
    expect(asked('/v1/chat/completions').map(s => s.status)).toEqual([200])
    await pm.stop()
  })

  it('the side query behind the busy fallback: the primary\'s key, since it goes to the primary\'s own server', async () => {
    const pm = manager()
    await start(pm)
    const wrapped = new BusyFallbackProvider({
      primary: providerOn(pm), fallback: { name: 'ollama' }, fallbackModel: 'x', fallbackLabel: 'x',
      readBusy: () => null, remainingMs: () => null, primaryWarm: () => true, fallbackHealthy: async () => true, notify: () => {}, log: () => {},
    } as any)
    const loop = new ConversationLoop({ cwd: loopDir, emit: () => {}, config: config(), provider: wrapped })
    expect(await loop.runSideQuery('summarise')).toBe('the answer')
    await pm.stop()
  })

  it('the activation tap, asked for its headers at each poll', async () => {
    const pm = manager()
    await start(pm)
    const provider = providerOn(pm)
    const consumer = new ActivationsConsumer({
      activationsUrl: `http://127.0.0.1:${port}/activations`, headers: () => provider.serverHeaders(),
      jlens: { health: async () => null } as any, broadcast: () => {}, layer: 40,
    })
    expect(await consumer.pollOnce()).toBe(true)
    await pm.stop()
    await start(pm)
    expect(await consumer.pollOnce()).toBe(true)
    expect(asked('/activations').map(s => s.status)).toEqual([200, 200])
    await pm.stop()
  })

  it('engine/main.ts hands the activation tap the provider\'s headers (wiring, by text: the file starts an engine when imported)', () => {
    const src = readFileSync(join(process.cwd(), 'engine', 'main.ts'), 'utf-8')
    const at = src.indexOf('new ActivationsConsumer({')
    expect(at).toBeGreaterThan(-1)
    expect(src.slice(at, at + 400)).toContain('headers: () => provider.serverHeaders?.() ?? {}')
  })
})
