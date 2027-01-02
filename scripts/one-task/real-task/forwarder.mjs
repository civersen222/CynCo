// The one way out of the task's container (scripts/one-task/real-task.mjs): it listens on the container's own
// loopback, where the board's meter would be, and passes every request to the socket file that the tunnel made,
// which ends at the model server on the owner's PC. It writes down what passes: each request's method, path and
// body, and the answer's status. Never the key: of the Authorization header only whether it was there, and the key
// inside a body is replaced.
//
//   <bun> forwarder.mjs --listen <port> --socket <file> --record <file>
//
// It is an HTTP proxy and not a byte pipe, because it has to read each request to record it. `node:http` for both
// sides: its client takes a socket file (`socketPath`) under Bun as under Node, sets no time limit of its own, which
// Bun's `fetch` does, and hands an answer on undecoded. So the code the tests run under Node with a port is the code
// the container runs under Bun with a file. Built-ins only, and no import of this repository: it is copied alone.
import { appendFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Headers of one connection and not of the message; Node sets its own. */
const OF_THE_CONNECTION = ['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade']
const messageHeaders = (headers) => Object.fromEntries(Object.entries(headers).filter(([name]) => !OF_THE_CONNECTION.includes(name)))

/** What is recorded of a body: the JSON it is, its length when it is something else, null when there is none. */
function bodyOf(raw, key) {
  if (raw.length === 0) return null
  const text = raw.toString('utf8')
  try {
    return JSON.parse(key ? text.split(key).join('<the key>') : text)
  } catch {
    return raw.length
  }
}

/**
 * @param {object} o
 * @param {number} o.listenPort   on 127.0.0.1; 0 takes a free one
 * @param {{socketPath: string} | {host: string, port: number}} o.upstream
 * @param {string} o.recordPath   one JSON line for a request and one for its answer, `answerTo` the request's `n`
 */
export async function startForwarder({ listenPort, upstream, recordPath }) {
  let count = 0
  const keep = (record) => appendFileSync(recordPath, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`)

  const server = createServer((req, res) => {
    const parts = []
    req.on('data', d => parts.push(d))
    req.on('end', () => {
      const raw = Buffer.concat(parts)
      const n = ++count
      const auth = req.headers.authorization
      keep({
        n, listener: 'meter', method: req.method, path: (req.url ?? '').split('?')[0], bearer: auth === undefined ? 'absent' : 'present',
        body: bodyOf(raw, auth?.replace(/^Bearer\s+/i, '')),
      })
      const headers = { ...messageHeaders(req.headers), ...(raw.length ? { 'content-length': String(raw.length) } : {}) }
      let over = false
      const failed = (e) => {
        if (over) return
        over = true
        const error = `${e.code ?? ''} ${e.message}`.trim()
        if (res.headersSent) {
          keep({ answerTo: n, error: `the answer broke off: ${error}` })
          res.destroy()
          return
        }
        keep({ answerTo: n, status: 502, error })
        res.writeHead(502, { 'Content-Type': 'text/plain' }).end(`the model server was not reached: ${error.replace(/\s+/g, ' ')}\n`)
      }
      const up = request({ ...upstream, method: req.method, path: req.url, headers, agent: false }, (answer) => {
        keep({ answerTo: n, status: answer.statusCode })
        res.writeHead(answer.statusCode, messageHeaders(answer.headers))
        res.flushHeaders()
        answer.on('data', d => res.write(d))
        answer.on('end', () => { over = true; res.end() })
        answer.on('error', failed)
        answer.on('aborted', () => failed(new Error('the model server closed the connection')))
      })
      up.on('error', failed)
      // The harness stopped waiting (a Stop, its own stall clock): the model server must not go on writing for nobody.
      res.on('close', () => { if (!over) { over = true; up.destroy() } })
      up.end(raw)
    })
  })
  // A model may think for many minutes before its first byte.
  server.requestTimeout = 0
  server.timeout = 0

  await new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(listenPort, '127.0.0.1', done)
  })
  return {
    port: server.address().port,
    close: () => new Promise((done) => { server.close(() => done()); server.closeAllConnections() }),
  }
}

async function main(argv) {
  const value = (name) => { const i = argv.indexOf(name); return i === -1 ? undefined : argv[i + 1] }
  const [listen, socketPath, recordPath] = ['--listen', '--socket', '--record'].map(value)
  if (!/^\d+$/.test(listen ?? '') || !socketPath || !recordPath) {
    console.error('usage: forwarder.mjs --listen <port> --socket <file> --record <file>')
    process.exit(2)
  }
  const f = await startForwarder({ listenPort: Number(listen), upstream: { socketPath }, recordPath })
  console.log(`[forwarder] 127.0.0.1:${f.port} to ${socketPath}`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`[forwarder] failed: ${e.message}`)
    process.exit(1)
  })
}
