// A stand-in for the model server a one-task run talks to: the Harness Leaderboard's meter, which sits on
// loopback inside the task's own container (docs/decisions/2026-12-05-harness-leaderboard-plan.md, step 1).
// It holds no model. It plays a fixed script of replies, in the shape a real server sends them, and records
// every request it gets. Node and Bun built-ins only, because it runs inside the clean container.
//
//   import { startStandIn, replySteps } from './stand-in-server.mjs'
//
// What is played is chosen by how many tool results the conversation already holds, not by how many requests
// came: a request the harness makes on its own (a side query, a nudge that asks again) cannot shift the script.
// The model it plays thinks before it speaks, because a board model does, and whether that thinking comes back
// with the next request is one of the things the check measures.
import { appendFileSync } from 'node:fs'
import { createServer } from 'node:http'

/** The one path the meter serves; every other one is answered 404. */
export const CHAT_PATH = '/v1/chat/completions'
/** What a request with no scripted answer is told: short plain text that asks for nothing. */
export const UNSCRIPTED_ANSWER = 'Nothing to add.'
/** How many characters of text or arguments one streamed chunk carries. */
const PIECE = 12

/**
 * The fixed script: a Bash call that makes a file, a Grep for a word in a seeded file, a Write, a Bash call that
 * starts a background process, then a plain final answer. The commands are the caller's, because the tests run
 * on Windows too, where the Bash tool is PowerShell.
 */
export function replySteps({ makeFile, word, grepPath, writePath, writeText, background }) {
  return [
    { reasoning: 'A file made by the shell comes first.', tool: 'Bash', args: { command: makeFile } },
    { reasoning: 'Now the word in the notes.', tool: 'Grep', args: { pattern: word, path: grepPath } },
    { reasoning: 'The word is there. Write the answer.', tool: 'Write', args: { file_path: writePath, content: writeText } },
    { reasoning: 'Start the server the task asks for.', tool: 'Bash', args: { command: background } },
    { reasoning: 'Everything asked for is there.', text: 'Done: both files are written and the background process was started.' },
  ]
}

/** The id the stand-in gives the tool call of step `n`; the harness's own records carry it. */
export const callId = (n) => `call_step_${n}`

/** How many tool results a conversation holds. */
export function toolResultCount(body) {
  return Array.isArray(body?.messages) ? body.messages.filter(m => m?.role === 'tool').length : 0
}

/**
 * The step a chat request is answered with, or null when the script has no answer for it: the harness's side
 * queries and compactions are not streamed or carry no tools, and a conversation past the script's end has no step.
 */
export function stepFor(body, steps) {
  if (body?.stream !== true || !Array.isArray(body.tools) || body.tools.length === 0) return null
  const n = toolResultCount(body)
  return n < steps.length ? n : null
}

function pieces(text) {
  const out = []
  for (let i = 0; i < text.length; i += PIECE) out.push(text.slice(i, i + PIECE))
  return out
}

const usageOf = (body, said) => {
  const prompt = Math.ceil(JSON.stringify(body.messages ?? []).length / 4)
  const completion = Math.max(1, Math.ceil(said.length / 4))
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion }
}

/**
 * The chunks of one streamed answer, as OpenAI-shaped servers send them: the role, the reasoning and then the
 * text or the tool call a piece at a time, the finish reason, and the usage in a chunk of its own with no
 * choices, sent only when the request asked for it. `[DONE]` is the sender's.
 */
export function streamChunks(step, n, body) {
  const head = { id: `chatcmpl-step-${n}`, object: 'chat.completion.chunk', created: 0, model: body.model }
  const chunk = (delta, finish_reason = null) => ({ ...head, choices: [{ index: 0, delta, finish_reason }] })
  const out = [chunk({ role: 'assistant', content: '' })]
  for (const p of pieces(step.reasoning ?? '')) out.push(chunk({ reasoning_content: p }))
  let said = step.reasoning ?? ''
  if (step.tool) {
    const args = JSON.stringify(step.args)
    said += args
    out.push(chunk({ tool_calls: [{ index: 0, id: callId(n), type: 'function', function: { name: step.tool, arguments: '' } }] }))
    for (const p of pieces(args)) out.push(chunk({ tool_calls: [{ index: 0, function: { arguments: p } }] }))
    out.push(chunk({}, 'tool_calls'))
  } else {
    said += step.text
    for (const p of pieces(step.text)) out.push(chunk({ content: p }))
    out.push(chunk({}, 'stop'))
  }
  if (body.stream_options?.include_usage) out.push({ ...head, choices: [], usage: usageOf(body, said) })
  return out
}

/** The whole answer of a request that was not streamed. */
export function plainCompletion(text, body) {
  return {
    id: 'chatcmpl-plain', object: 'chat.completion', created: 0, model: body.model,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: usageOf(body, text),
  }
}

function bearerOf(header, key) {
  if (header === undefined) return 'absent'
  return header === `Bearer ${key}` ? 'the key' : 'something else'
}

const listen = (server, port, host) => new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(port, host, () => { server.removeListener('error', reject); resolve(server.address().port) })
})

/**
 * Start the meter and, beside it, a listener on the address the code index asks for embeddings when nothing
 * names another. That one answers 404 to everything: it is there only to record whether anything asks.
 * Port 0 takes a free port (the tests); the container gives the fixed ones. Each request is one record in
 * `requests`, in the order they came, and one JSON line in `recordPath` when it is given. Of the Authorization
 * header only whether it held the key is recorded; a body is recorded as it was sent, so a key inside one is there
 * for the check to find (`evaluate.mjs`).
 */
export async function startStandIn({ key, steps, port = 0, embedPort = 0, recordPath = null }) {
  const requests = []
  const keep = (record) => {
    requests.push(record)
    if (recordPath) appendFileSync(recordPath, `${JSON.stringify(record)}\n`)
  }

  const handler = (listener) => (req, res) => {
    const parts = []
    req.on('data', c => parts.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(parts).toString('utf8')
      let body = null
      let unreadable = false
      if (raw) {
        try { body = JSON.parse(raw) } catch { unreadable = true }
      }
      const record = {
        at: new Date().toISOString(), listener, method: req.method, path: (req.url ?? '').split('?')[0],
        bearer: bearerOf(req.headers.authorization, key), body,
      }
      const json = (status, value) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(value))
      }
      if (listener !== 'meter' || req.method !== 'POST' || record.path !== CHAT_PATH) {
        keep({ ...record, answered: 'not found' })
        return json(404, { error: { message: `no such path: ${req.method} ${record.path}`, type: 'not_found' } })
      }
      if (unreadable || body === null || typeof body !== 'object') {
        keep({ ...record, answered: 'not JSON' })
        return json(400, { error: { message: 'the body is not a JSON object', type: 'invalid_request_error' } })
      }
      const n = stepFor(body, steps)
      keep({ ...record, answered: n === null ? 'unscripted' : 'scripted', step: n })
      if (body.stream !== true) return json(200, plainCompletion(UNSCRIPTED_ANSWER, body))
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      const step = n === null ? { text: UNSCRIPTED_ANSWER } : steps[n]
      for (const c of streamChunks(step, n ?? 'none', body)) res.write(`data: ${JSON.stringify(c)}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  }

  const meter = createServer(handler('meter'))
  const embeddings = createServer(handler('embeddings'))
  const servers = [meter, embeddings]
  const meterPort = await listen(meter, port, '127.0.0.1')
  const embeddingsPort = await listen(embeddings, embedPort, '127.0.0.1')
  // The code index asks `localhost`, which may be ::1 first. Where there is no IPv6 loopback there is nothing to hear.
  if (embedPort !== 0) {
    const six = createServer(handler('embeddings'))
    try {
      await listen(six, embedPort, '::1')
      servers.push(six)
    } catch (e) {
      console.log(`[stand-in] not listening on [::1]:${embedPort}: ${e.code ?? e.message}`)
    }
  }
  return {
    port: meterPort,
    embedPort: embeddingsPort,
    baseUrl: `http://127.0.0.1:${meterPort}/v1`,
    requests,
    close: () => Promise.all(servers.map(s => new Promise(r => { s.close(r); s.closeAllConnections() }))),
  }
}
