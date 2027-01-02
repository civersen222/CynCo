// The forwarder that stands where the board's meter stands (scripts/one-task/real-task/forwarder.mjs), against a
// real HTTP server on a free port. In a run its upstream is a socket file, which a Windows PC cannot try: that, and
// Bun as its runtime, the rehearsal on the second machine shows.
import { afterEach, describe, expect, it } from 'vitest'
import { createServer, request } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startForwarder } from '../one-task/real-task/forwarder.mjs'

const KEY = 'sk-probe'
const open = []
afterEach(async () => { for (const close of open.splice(0).reverse()) await close() })

async function serve(handler) {
  const server = createServer(handler)
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  open.push(() => new Promise((r) => { server.close(r); server.closeAllConnections() }))
  return server.address().port
}
async function forward(upstream) {
  const dir = mkdtempSync(join(tmpdir(), 'cynco-forwarder-'))
  open.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  const recordPath = join(dir, 'requests.jsonl')
  const f = await startForwarder({ listenPort: 0, upstream, recordPath })
  open.push(() => f.close())
  const text = () => readFileSync(recordPath, 'utf8')
  return { ...f, text, lines: () => text().trim().split('\n').map(l => JSON.parse(l)) }
}
/** One request, its answer read a piece at a time with the time each piece came. */
const ask = (port, { method = 'POST', path = '/v1/chat/completions', headers = {}, body = '' } = {}, onPiece = () => {}) => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
    const pieces = []
    res.on('data', (d) => { pieces.push(String(d)); onPiece(String(d)) })
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, pieces }))
    res.on('error', reject)
  })
  req.on('error', reject)
  req.end(body)
})
const wait = (ms) => new Promise(r => setTimeout(r, ms))

describe('the forwarder', () => {
  it('passes a streamed answer on as it arrives', async () => {
    const sent = []
    const got = []
    const port = await serve(async (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (const n of [1, 2, 3]) { sent.push(n); res.write(`data: ${n}\n\n`); await wait(50) }
      res.end()
    })
    const f = await forward({ host: '127.0.0.1', port })
    const r = await ask(f.port, { body: '{}' }, () => got.push(sent.length))
    expect(r.status).toBe(200)
    expect(r.headers['content-type']).toBe('text/event-stream')
    expect(r.pieces).toEqual(['data: 1\n\n', 'data: 2\n\n', 'data: 3\n\n'])
    // The first piece was here before the last was sent.
    expect(got[0]).toBeLessThan(3)
  })

  it('records the method, the path, the JSON body and the answer\'s status', async () => {
    const seen = []
    const port = await serve((req, res) => {
      const parts = []
      req.on('data', d => parts.push(d)).on('end', () => {
        seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: Buffer.concat(parts).toString() })
        res.writeHead(req.method === 'GET' ? 404 : 200).end('ok')
      })
    })
    const f = await forward({ host: '127.0.0.1', port })
    await ask(f.port, { method: 'GET', path: '/props?x=1' })
    await ask(f.port, { headers: { Authorization: `Bearer ${KEY}` }, body: '{"temperature":1,"text":"é"}' })
    await ask(f.port, { body: 'not json' })
    expect(seen).toEqual([
      { method: 'GET', url: '/props?x=1', auth: undefined, body: '' },
      { method: 'POST', url: '/v1/chat/completions', auth: `Bearer ${KEY}`, body: '{"temperature":1,"text":"é"}' },
      { method: 'POST', url: '/v1/chat/completions', auth: undefined, body: 'not json' },
    ])
    const at = expect.stringMatching(/^\d{4}-.*Z$/)
    expect(f.lines()).toEqual([
      { at, n: 1, listener: 'meter', method: 'GET', path: '/props', bearer: 'absent', body: null },
      { at, answerTo: 1, status: 404 },
      { at, n: 2, listener: 'meter', method: 'POST', path: '/v1/chat/completions', bearer: 'present', body: { temperature: 1, text: 'é' } },
      { at, answerTo: 2, status: 200 },
      { at, n: 3, listener: 'meter', method: 'POST', path: '/v1/chat/completions', bearer: 'absent', body: 8 },
      { at, answerTo: 3, status: 200 },
    ])
  })

  it('the key is not in the record', async () => {
    const port = await serve((_req, res) => res.end('ok'))
    const f = await forward({ host: '127.0.0.1', port })
    // Also not when the harness sent it inside a body.
    await ask(f.port, { headers: { Authorization: `Bearer ${KEY}` }, body: JSON.stringify({ messages: [{ content: `env says ${KEY}` }] }) })
    expect(f.lines()[0].bearer).toBe('present')
    expect(f.text()).not.toContain(KEY)
    expect(f.lines()[0].body.messages[0].content).toBe('env says <the key>')
  })

  it('an upstream that is not there is answered 502 with one line, and the line is recorded', async () => {
    const gone = createServer()
    await new Promise(r => gone.listen(0, '127.0.0.1', r))
    const { port } = gone.address()
    await new Promise(r => gone.close(r))
    const f = await forward({ host: '127.0.0.1', port })
    const r = await ask(f.port, { body: '{}' })
    expect(r.status).toBe(502)
    expect(r.pieces.join('')).toMatch(/^the model server was not reached: .*\n$/)
    expect(f.lines()[1]).toMatchObject({ answerTo: 1, status: 502, error: expect.stringContaining('ECONNREFUSED') })
  })

  it('an answer that breaks off is broken off here too, and recorded', async () => {
    const port = await serve((_req, res) => { res.write('half'); setTimeout(() => res.destroy(), 30) })
    const f = await forward({ host: '127.0.0.1', port })
    await expect(ask(f.port, { body: '{}' })).rejects.toThrow()
    await wait(20)
    expect(f.lines()).toContainEqual(expect.objectContaining({ answerTo: 1, error: expect.stringContaining('broke off') }))
  })

  it('a caller that gives up ends the request to the model server', async () => {
    let ended
    const closed = new Promise((r) => { ended = r })
    const port = await serve((_req, res) => { res.write('first'); res.on('close', ended) })
    const f = await forward({ host: '127.0.0.1', port })
    const req = request({ host: '127.0.0.1', port: f.port, method: 'POST', path: '/v1/chat/completions' }, (res) => { res.on('error', () => {}); res.once('data', () => req.destroy()) })
    req.on('error', () => {})
    req.end('{}')
    await closed
  })

  it('close() ends the listener and the connections that are open', async () => {
    const port = await serve((_req, res) => { res.write('first') })
    const f = await forward({ host: '127.0.0.1', port })
    let arrived
    const first = new Promise((r) => { arrived = r })
    const asked = ask(f.port, { body: '{}' }, arrived).then(() => 'answered', () => 'ended')
    await first
    await f.close()
    expect(await asked).toBe('ended')
    await expect(ask(f.port, { body: '{}' })).rejects.toThrow('ECONNREFUSED')
  })
})
