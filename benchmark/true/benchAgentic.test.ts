import { describe, test, expect, beforeAll, afterAll } from 'bun:test'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { detectModel, ttftSlope, runAgenticBench, loadAgenticFixture, type TurnMetric } from './benchAgentic.js'

function row(promptTokens: number, ttftMs: number): TurnMetric {
  return { turn: 0, promptTokens, ttftMs, decodeTps: 0, completionTokens: 0, missed: false }
}

describe('ttftSlope', () => {
  test('returns 0 with fewer than 2 rows', () => {
    expect(ttftSlope([])).toBe(0)
    expect(ttftSlope([row(1000, 50)])).toBe(0)
  })

  test('perfectly linear growth: 100ms per 1000 prompt tokens', () => {
    const rows = [row(1000, 100), row(2000, 200), row(3000, 300), row(4000, 400)]
    // x is promptTokens/1000, so slope is ms per 1k tokens = 100
    expect(ttftSlope(rows)).toBeCloseTo(100, 6)
  })

  test('flat TTFT (good prefix caching) yields slope 0', () => {
    const rows = [row(1000, 80), row(5000, 80), row(20000, 80)]
    expect(ttftSlope(rows)).toBeCloseTo(0, 6)
  })

  test('identical prompt sizes (zero variance in x) yields slope 0', () => {
    const rows = [row(2000, 50), row(2000, 90)]
    expect(ttftSlope(rows)).toBe(0)
  })

  test('negative slope when TTFT shrinks as context grows', () => {
    const rows = [row(1000, 400), row(2000, 300), row(3000, 200)]
    expect(ttftSlope(rows)).toBeLessThan(0)
  })
})

describe('runAgenticBench', () => {
  let server: Server
  let url = ''
  const bodies: any[] = []
  const auths: Array<string | undefined> = []
  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => { raw += c })
      req.on('end', () => {
        auths.push(req.headers.authorization)
        if (req.url === '/v1/models') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ data: [{ id: 'the-served-model' }] })); return }
        bodies.push(JSON.parse(raw))
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        const chunk = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`)
        chunk({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'Read', arguments: '{"path":"a"}' } }] } }] })
        chunk({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 5 } })
        res.write('data: [DONE]\n\n')
        res.end()
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`
  })
  afterAll(() => { server.closeAllConnections(); server.close() })

  test('runAgenticBench sends the kwargs it is given, and enable_thinking: false when given none', async () => {
    const fixture = [{ user_msg: 'read a file', tool_result: 'x'.repeat(40), chars: 40 }]
    await runAgenticBench({ url, model: 'm', fixture, sessions: 1, maxTokens: 8, log: () => {} })
    expect(bodies[0].chat_template_kwargs).toEqual({ enable_thinking: false })
    const r = await runAgenticBench({ url, model: 'm', fixture, sessions: 1, maxTokens: 8, offKwargs: { reasoning_effort: 'off' }, log: () => {} })
    expect(bodies[1].chat_template_kwargs).toEqual({ reasoning_effort: 'off' })
    expect(r.aggregated).toHaveLength(1)
    expect(r.misses).toBe(0)
  })

  test('every request carries the headers it is given: the server takes no request without its key (F328)', async () => {
    const fixture = [{ user_msg: 'read a file', tool_result: 'x', chars: 1 }, { user_msg: 'and another', tool_result: 'y', chars: 1 }]
    auths.length = 0
    const headers = { Authorization: 'Bearer k' }
    expect(await detectModel(url, 'the configured one', headers)).toBe('the-served-model')
    await runAgenticBench({ url, model: 'm', fixture, sessions: 2, maxTokens: 8, headers, log: () => {} })
    expect(auths).toEqual(new Array(5).fill('Bearer k'))
  })

  test('loadAgenticFixture reads the shipped fixture and keeps the first N turns', () => {
    const f = loadAgenticFixture(3)
    expect(f).toHaveLength(3)
    expect(typeof f[0].tool_result).toBe('string')
  })
})
