/**
 * The blind run's command (engine/learning/blindRun.ts) against a real HTTP server on a port the OS gives, which
 * answers as a chat-completions server would, with the scripted stand-ins behind it. This shows the command's
 * plumbing: what it sends, what it refuses, what it records. Only a run against a real model is a blind run.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blindRun, chatModel, parseBlindArgs, type BlindArgs } from '../../learning/blindRun.js'
import { scriptedAnalyzer, scriptedLabeler } from '../helpers/discoveryCorpus.js'

let server: Server, base: string, out: string
const seen: Array<{ url: string; auth: string | undefined; body: any }> = []

beforeEach(async () => {
  out = mkdtempSync(join(tmpdir(), 'cynco-blind-'))
  seen.length = 0
  const analyzer = scriptedAnalyzer(), labeler = scriptedLabeler({ seed: 5 })
  server = createServer((req, res) => {
    let data = ''
    req.on('data', c => { data += c })
    req.on('end', async () => {
      const body = JSON.parse(data)
      seen.push({ url: req.url!, auth: req.headers.authorization, body })
      const prompt: string = body.messages[0].content
      const text = prompt.startsWith('Capability: ') ? await labeler(prompt) : await analyzer(prompt)
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: text } }] }))
    })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`
})
afterEach(async () => {
  await new Promise<void>(r => server.close(() => r()))
  rmSync(out, { recursive: true, force: true })
})

const args = (over: Partial<BlindArgs> = {}): BlindArgs => ({ baseUrl: base, model: 'local-model', keyFile: null, seed: 20261220, size: 420, out, think: false, ...over })

describe('the blind run command', () => {
  it('refuses a command line without an address or a model, and an address with a query', () => {
    expect(parseBlindArgs(['--model', 'm'])).toMatch(/--base-url is required/)
    expect(parseBlindArgs(['--base-url', 'http://127.0.0.1:1/v1'])).toMatch(/--model is required/)
    expect(parseBlindArgs(['--base-url', 'http://127.0.0.1:1/v1?key=abc', '--model', 'm'])).toMatch(/no query/)
    expect(parseBlindArgs(['--base-url', 'http://127.0.0.1:1/v1', '--model', 'm', '--size', '10'])).toMatch(/at least 50/)
    expect(parseBlindArgs(['--base-url', 'http://127.0.0.1:1/v1', '--model', 'm', '--no-think'])).toMatchObject({ think: false, seed: 20261220 })
  })

  it('sends the key from its file as a bearer header, to /chat/completions, and never in the address', async () => {
    const keyFile = join(out, 'key.txt')
    writeFileSync(keyFile, 'k-123\n')
    await chatModel({ baseUrl: base, model: 'local-model', key: readFileSync(keyFile, 'utf-8').trim(), think: false, temperature: 0 })('hello')
    expect(seen[0]).toMatchObject({ url: '/v1/chat/completions', auth: 'Bearer k-123', body: { model: 'local-model', chat_template_kwargs: { enable_thinking: false } } })
    expect(seen[0].url).not.toContain('k-123')
  })

  it('a full run records both runs; the negative control finds nothing; the record holds what the model was shown', async () => {
    const lines: string[] = []
    const r = await blindRun(args(), { log: l => lines.push(l) })
    expect(r.code).toBe(0)
    const record = JSON.parse(readFileSync(r.recordPath!, 'utf-8'))
    expect(record).toMatchObject({ schema: 'cynco-blind-run/1', model: 'local-model', seed: 20261220 })
    expect(record.calls).toBe(seen.length)
    expect(record.runs.blind.run.analyzer.prompt).toBe(seen[0].body.messages[0].content)
    expect(record.runs.blind.score.candidates.map((c: any) => c.family)).toContain('amend')
    expect(record.runs['negative-control'].score.candidates).toEqual([])
    expect(lines.join('\n')).toMatch(/matches amend at/)
  }, 60000)

  it('an unreachable model: exit 1 and no record', async () => {
    await new Promise<void>(r => server.close(() => r()))
    const r = await blindRun(args(), { log: () => {} })
    expect(r).toEqual({ code: 1, recordPath: null })
    expect(existsSync(join(out, 'blind-run.json'))).toBe(false)
    server = createServer()
    await new Promise<void>(res => server.listen(0, '127.0.0.1', () => res()))
  })
})
