/**
 * The one-task command (step 2 of the leaderboard plan; D4 of 2026-12-06: it runs only inside a Linux
 * container, which is the run's box, and refuses on the owner's PC and in WSL).
 *
 * The run itself is pinned end to end: the real conversation loop and the real `openai-compat` provider
 * against a model server on port 0 that answers a Write call and then "Done.". What must hold: the task
 * reaches the model with the never-look-up-the-answer rule and the key, the file is written in the task's
 * folder, the transcript has the start, the events and the end, and the exit code says how the run ended.
 */
import { describe, expect, it, afterEach, afterAll } from 'vitest'
import { createServer, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  NEVER_LOOK_UP_THE_ANSWER, buildOneTaskPrompt, insideTaskFolder, oneTaskMain, placeRefusal, runOneTask, transcriptWriter, type Place,
} from '../oneTask.js'
import { OpenAICompatProvider } from '../providers/openaiCompat.js'
import type { LocalCodeConfig } from '../config.js'

const servers: Server[] = []
const dirs: string[] = []
afterEach(() => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close() }
})
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const tempDir = (tag: string) => { const d = mkdtempSync(join(tmpdir(), `cynco-onetask-${tag}-`)); dirs.push(d); return d }

/** A place: the platform, the files that exist, and what the readable ones hold. */
const place = (platform: NodeJS.Platform, files: Record<string, string> = {}): Place => ({
  platform,
  exists: (p) => p in files,
  read: (p) => (p in files ? files[p] : null),
})

describe('placeRefusal: only inside a Linux container (D4)', () => {
  it('refuses this PC and every platform that is not Linux, naming the decision and the box', () => {
    for (const platform of ['win32', 'darwin'] as NodeJS.Platform[]) {
      const r = placeRefusal(place(platform))
      expect(r).toContain('runs only inside a Linux container (decision D4 of the leaderboard plan)')
      expect(r).toContain('inside CynCo\'s own box (F242)')
      expect(r).toContain(`this is ${platform}`)
    }
  })

  it('refuses WSL, which reaches the Windows drives, even with a container marker', () => {
    const wsl = 'Linux version 5.15.167.4-microsoft-standard-WSL2 (root@...)'
    expect(placeRefusal(place('linux', { '/proc/version': wsl, '/.dockerenv': '' }))).toContain('this is WSL')
    expect(placeRefusal(place('linux', { '/proc/sys/fs/binfmt_misc/WSLInterop': 'enabled', '/.dockerenv': '' }))).toContain('this is WSL')
  })

  it('takes Docker, Podman and a container named by the first process\'s cgroup', () => {
    const linux = { '/proc/version': 'Linux version 6.8.0-49-generic (buildd@lcy02)' }
    expect(placeRefusal(place('linux', { ...linux, '/.dockerenv': '' }))).toBeNull()
    expect(placeRefusal(place('linux', { ...linux, '/run/.containerenv': '' }))).toBeNull()
    expect(placeRefusal(place('linux', { ...linux, '/proc/1/cgroup': '12:pids:/kubepods/besteffort/pod1/abc\n' }))).toBeNull()
    expect(placeRefusal(place('linux', { ...linux, '/proc/1/cgroup': '0::/system.slice/docker-abc.scope\n' }))).toBeNull()
  })

  it('refuses a Linux machine with no container marker', () => {
    expect(placeRefusal(place('linux', { '/proc/version': 'Linux version 6.8.0', '/proc/1/cgroup': '0::/init.scope\n' })))
      .toContain('this Linux has no container marker')
  })
})

describe('oneTaskMain refuses before any model call', () => {
  it('on this PC as it really is, without reading the task', async () => {
    if (process.platform === 'linux') return // CI's Ubuntu runner: the real place there is not this PC
    let read = false
    const code = await oneTaskMain([], { readStdin: async () => { read = true; return 'do it' } })
    expect({ code, read }).toEqual({ code: 2, read: false })
  })

  it('a CynCo home or a transcript inside the task\'s folder, which the grader reads', async () => {
    const box = place('linux', { '/.dockerenv': '' })
    const cwd = tempDir('inside')
    const saved = process.env.CYNCO_HOME
    try {
      process.env.CYNCO_HOME = join(cwd, '.cynco')
      expect(await oneTaskMain([], { place: box, cwd, readStdin: async () => 'task' })).toBe(2)
      process.env.CYNCO_HOME = tempDir('home')
      expect(await oneTaskMain(['--transcript', join(cwd, 'log.jsonl')], { place: box, cwd, readStdin: async () => 'task' })).toBe(2)
    } finally {
      if (saved === undefined) delete process.env.CYNCO_HOME
      else process.env.CYNCO_HOME = saved
    }
    expect(readdirSync(cwd)).toEqual([])
    expect(insideTaskFolder('/app', { state: '/root/.cynco/one-task/x/state', transcript: '/logs/agent/cynco.jsonl' })).toBeNull()
    expect(insideTaskFolder('/app', { state: '/app/.cynco/one-task/x/state', transcript: null })).toContain('set CYNCO_HOME to a folder outside it')
    expect(insideTaskFolder('/app', { state: '/root/s', transcript: '/app/t.jsonl' })).toContain('give --transcript a path outside it')
  })

  it('no task, a bad time limit, or a provider it would have to run', async () => {
    const box = place('linux', { '/.dockerenv': '' })
    expect(await oneTaskMain([], { place: box, readStdin: async () => '  \n' })).toBe(2)
    expect(await oneTaskMain(['--timeout-s', '0'], { place: box, readStdin: async () => 'task' })).toBe(2)
    expect(await oneTaskMain(['--timeout-s', 'soon'], { place: box, readStdin: async () => 'task' })).toBe(2)
    const saved = { ...process.env }
    try {
      process.env.LOCALCODE_PROVIDER = 'llama-cpp'
      expect(await oneTaskMain([], { place: box, readStdin: async () => 'task' })).toBe(2)
      process.env.LOCALCODE_PROVIDER = 'openai-compat'
      delete process.env.LOCALCODE_BASE_URL
      expect(await oneTaskMain([], { place: box, readStdin: async () => 'task' })).toBe(2)
    } finally {
      for (const k of Object.keys(process.env)) if (k.startsWith('LOCALCODE_') && !(k in saved)) delete process.env[k]
      Object.assign(process.env, saved)
    }
  })
})

describe('the first message', () => {
  it('is the task as given, then that nobody answers, then the rule never to look up the answer', () => {
    const p = buildOneTaskPrompt('Fix the failing test in src/parse.py.\n\n', '/app')
    expect(p.startsWith('Fix the failing test in src/parse.py.\n\n---\n')).toBe(true)
    expect(p).toContain('You are working alone on this task, in /app. Nobody will answer a question')
    expect(p.trimEnd().endsWith(NEVER_LOOK_UP_THE_ANSWER)).toBe(true)
    for (const what of ['upstream fix', 'published solution', 'copy of this benchmark', 'another run\'s transcript', 'hidden tests']) {
      expect(NEVER_LOOK_UP_THE_ANSWER).toContain(what)
    }
  })
})

/** A chat server that answers the scripted replies in turn (the last one repeats), recording each body and key. */
async function modelServer(replies: Array<(res: ServerResponse) => void>) {
  const bodies: any[] = []
  const auths: Array<string | undefined> = []
  const s = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      if (req.method !== 'POST') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"data":[]}'); return }
      bodies.push(JSON.parse(raw))
      auths.push(req.headers.authorization)
      replies[Math.min(bodies.length - 1, replies.length - 1)](res)
    })
  })
  servers.push(s)
  await new Promise<void>(r => s.listen(0, '127.0.0.1', () => r()))
  return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1`, bodies, auths }
}
const sse = (chunks: unknown[]) => (res: ServerResponse) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`)
  res.end('data: [DONE]\n\n')
}
const toolCall = (name: string, args: unknown, id = 'call_1') => sse([
  { id: 'a', model: 'm', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] },
  { id: 'a', model: 'm', choices: [], usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 } },
])
const text = (t: string) => sse([
  { id: 'b', model: 'm', choices: [{ index: 0, delta: { content: t }, finish_reason: 'stop' }] },
  { id: 'b', model: 'm', choices: [], usage: { prompt_tokens: 70, completion_tokens: 3, total_tokens: 73 } },
])

const loopConfig = (base: string): LocalCodeConfig => ({
  baseUrl: base, model: 'qwen3.8-27b', tier: 'auto', temperature: 1, maxOutputTokens: 4096, timeout: 120000,
  contextLength: 131072, tools: undefined, provider: 'openai-compat', port: 0, noScouts: true, approveAll: true, apiKey: 'sk-board',
} as LocalCodeConfig)

const lines = (path: string) => readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l))

describe('runOneTask: a whole run through the loop and the provider', () => {
  it('writes the file in the task\'s folder and nothing else there, keeps a transcript, and exits 0', async () => {
    const cwd = tempDir('run')
    const stateDir = join(tempDir('state'), 'run', 'state')
    const transcript = join(tempDir('log'), 'agent', 'cynco.jsonl')
    const target = join(cwd, 'answer.txt')
    // A Bash call whose output is cut (over 100 lines) has its whole output written beside the debug files.
    const longOutput = process.platform === 'win32' ? '1..150' : 'seq 150'
    const srv = await modelServer([
      toolCall('Bash', { command: longOutput }, 'call_0'),
      toolCall('Write', { file_path: target, content: '42\n' }),
      text('Done: answer.txt holds 42.'),
    ])
    const provider = new OpenAICompatProvider({ baseUrl: srv.base, apiKey: 'sk-board' })

    const result = await runOneTask({
      task: 'Write the answer, 42, to answer.txt.', provider, config: loopConfig(srv.base), cwd, stateDir,
      transcript: transcriptWriter(transcript), timeoutMs: 60_000,
    })

    expect(result.reason).toBeNull()
    expect(result.exitCode).toBe(0)
    expect(readFileSync(target, 'utf8')).toBe('42\n')
    // Nothing of CynCo's in the task's folder: no .git (the snapshot's `git init`), no .cynco-snapshots,
    // no .cynco/index, no debug files. They are in the run's state folder, and the variable is put back.
    expect(readdirSync(cwd).sort()).toEqual(['answer.txt'])
    expect(existsSync(join(stateDir, '.cynco-debug.json'))).toBe(true)
    expect(readFileSync(join(stateDir, '.cynco-bash-output.txt'), 'utf8')).toMatch(/^1\r?\n2\r?\n[\s\S]*150/)
    expect(existsSync(join(stateDir, 'index'))).toBe(true)
    expect(process.env.LOCALCODE_RUN_STATE_DIR).toBeUndefined()
    expect(srv.auths.every(a => a === 'Bearer sk-board')).toBe(true)
    const firstUser = srv.bodies[0].messages.find((m: any) => m.role === 'user')
    expect(firstUser.content).toContain('Write the answer, 42, to answer.txt.')
    expect(firstUser.content).toContain(NEVER_LOOK_UP_THE_ANSWER)

    const recs = lines(transcript)
    expect(recs[0]).toMatchObject({ type: 'one-task.start', cwd, provider: 'openai-compat', model: 'qwen3.8-27b' })
    expect(recs.at(-1)).toMatchObject({ type: 'one-task.end', exitCode: 0, reason: null })
    expect(recs.some(r => r.type === 'event' && r.event.type === 'tool.start' && r.event.toolName === 'Write')).toBe(true)
    expect(recs.some(r => r.type === 'event' && (r.event.type === 'stream.token' || r.event.type === 'stream.thinking'))).toBe(false)
    expect(recs.at(-1).messages.length).toBeGreaterThanOrEqual(3)
  }, 60_000)

  it('a model server that refuses every request is a run that did not finish: exit 1, with the reason', async () => {
    const cwd = tempDir('refused')
    const srv = await modelServer([(res) => { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"no such model"}}') }])
    const result = await runOneTask({
      task: 'Do anything.', provider: new OpenAICompatProvider({ baseUrl: srv.base }), config: loopConfig(srv.base), cwd,
      stateDir: tempDir('refused-state'), timeoutMs: 60_000,
    })
    expect(result.exitCode).toBe(1)
    expect(result.reason).toMatch(/no model turn completed|Engine error: .*no such model/)
  }, 60_000)

  it('a signal ends the run as a Stop does, and says so', async () => {
    const cwd = tempDir('stop')
    const stop = new AbortController()
    stop.abort()
    const srv = await modelServer([text('never asked')])
    const result = await runOneTask({
      task: 'Do anything.', provider: new OpenAICompatProvider({ baseUrl: srv.base }), config: loopConfig(srv.base), cwd,
      stateDir: tempDir('stop-state'), signal: stop.signal,
    })
    expect({ exitCode: result.exitCode, reason: result.reason }).toEqual({ exitCode: 1, reason: 'stopped by a signal' })
    expect(srv.bodies).toHaveLength(0)
    expect(existsSync(join(cwd, 'answer.txt'))).toBe(false)
  })

  it('refuses a state folder inside the task\'s folder before anything starts', async () => {
    const cwd = tempDir('state-inside')
    const srv = await modelServer([text('never asked')])
    await expect(runOneTask({
      task: 'Do anything.', provider: new OpenAICompatProvider({ baseUrl: srv.base }), config: loopConfig(srv.base), cwd,
      stateDir: join(cwd, '.state'),
    })).rejects.toThrow(/inside/)
    expect(srv.bodies).toHaveLength(0)
    expect(readdirSync(cwd)).toEqual([])
  })
})
