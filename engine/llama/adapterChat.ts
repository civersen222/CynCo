/**
 * The owner's apps ask CynCo's running model for one answer with a chosen LoRA adapter, or with none
 * (docs/decisions/2026-12-20-per-request-lora.md; the shared contract "local adapter requests v1").
 *
 * Two operations, behind the dashboard's `GET /api/models/adapters` and `POST /api/models/adapter-chat`:
 *
 *   discover   what is offered now: `ready` with the generation and the adapters' keys and scales, or `disabled`,
 *              `cold`, `unavailable` with nothing. It asks the process manager what it already knows; it starts no
 *              process, loads no model and asks the model server nothing.
 *   chat       one non-streamed completion. The request is checked against a strict allowlist, the generation before
 *              the key, then the work in progress, then (again, under the request's own activity) that the generation is
 *              still the server's and that the server's global scales are still all zero; only then is a body built
 *              afresh and sent: the served model, the messages, the caps, the model's own thinking-off words, the
 *              schema, `cache_prompt: false`, and `lora` with every resident adapter named, the chosen one at its
 *              registry scale and every other at zero (an explicit neutral request names them all at zero: an empty
 *              list would take the server's global scales). Nothing of the request is spread over the body.
 *
 * What is answered is the receipt: the version, generation, base, key, scale, the assistant's text and two token
 * counts. Never the model's reasoning, the server's own error text, a path or a key. A request that may have run is
 * never sent again; one whose generation ended while it ran is discarded. The receipt says where a request was routed,
 * not how well a character was played.
 */
import { randomBytes } from 'node:crypto'
import type { ActivityRegistry } from '../power/activity.js'
import type { AdapterLease, AdapterView } from './processManager.js'

/** The largest request body the route reads. */
export const ADAPTER_CHAT_MAX_BYTES = 256 * 1024
/** The most tokens one answer may ask for. */
export const ADAPTER_CHAT_MAX_TOKENS = 4096
/** How long one request may take, model time included; past it the request is cancelled and the answer is 504. */
export const ADAPTER_CHAT_DEADLINE_MS = 120_000
const MAX_MESSAGES = 64
const MAX_CONTENT_CHARS = 64 * 1024
const MAX_SCHEMA_DEPTH = 32
const MAX_SCHEMA_NODES = 4096
const MAX_ANSWER_CHARS = 256 * 1024
/** The label this route's own request carries in the activity registry (kind `request`). */
export const ADAPTER_CHAT_ACTIVITY = 'adapter-chat'
/** The one thinking policy v1 takes: thinking off. */
const THINKING_OFF = { enable_thinking: false, reasoning_effort: 'off' }

export const ADAPTER_ERROR_STATUS = {
  invalid_request: 400,
  unknown_adapter: 404,
  stale_generation: 409,
  incompatible_adapter: 422,
  busy: 429,
  inference_failed: 502,
  not_ready: 503,
  deadline_exceeded: 504,
} as const
export type AdapterErrorCode = keyof typeof ADAPTER_ERROR_STATUS
export type AdapterChatAnswer = { status: number; body: Record<string, unknown> }

export type AdapterDiscovery = {
  v: 1
  state: AdapterView['state']
  generation: string | null
  baseId: string | null
  adapters: Array<{ key: string; scale: number }>
}

/** The process manager, as the service uses it (`ProcessManager` is one). */
export type AdapterHost = {
  adapterView(): AdapterView
  adapterLease(generation: string): AdapterLease | null
  adapterDefaultsHold(lease: AdapterLease): Promise<boolean>
  adapterPost(body: unknown, signal: AbortSignal): Promise<Response>
  /** `GET /slots`: is a request of anyone's being worked on now. Null when the server cannot be read. */
  slotUse(): Promise<{ processing: boolean } | null>
}

export type AdapterServiceDeps = {
  host: AdapterHost
  /** The model the server serves, as requests name it. */
  model: () => string
  /** The model's own thinking-off template words (its descriptor's `reasoning.off`), which its template takes. */
  thinkingOff: () => Record<string, string | number | boolean>
  /** The engine's activity registry: an open turn, one-shot or model request makes the route busy, and its own request is one. */
  activity: ActivityRegistry
  deadlineMs?: number
  log?: (line: string) => void
}

type ChatRequest = {
  generation: string
  adapterKey: string | null
  messages: Array<{ role: 'system' | 'user'; content: string }>
  max_tokens: number
  temperature: number
  response_format: { type: 'json_schema'; json_schema: { name: string; strict: boolean; schema: Record<string, unknown> } }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const exactKeys = (o: Record<string, unknown>, keys: string[]): boolean => {
  const have = Object.keys(o)
  return have.length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(o, k))
}

/** Why a JSON schema is not one v1 takes (a reference outside it, too deep, too large), or null. */
function schemaProblem(schema: unknown): string | null {
  let nodes = 0
  const walk = (v: unknown, depth: number): string | null => {
    if (++nodes > MAX_SCHEMA_NODES) return 'the schema is too large'
    if (depth > MAX_SCHEMA_DEPTH) return 'the schema is too deep'
    if (Array.isArray(v)) { for (const x of v) { const p = walk(x, depth + 1); if (p) return p } return null }
    if (!isObject(v)) return null
    for (const [k, x] of Object.entries(v)) {
      if (k === '$ref' && !(typeof x === 'string' && x.startsWith('#'))) return 'the schema refers outside itself'
      if (k === '$id' || k === '$dynamicRef' || k === '$recursiveRef' || k === '$anchor') return `the schema uses ${k}`
      const p = walk(x, depth + 1)
      if (p) return p
    }
    return null
  }
  return isObject(schema) ? walk(schema, 0) : 'the schema is not an object'
}

/**
 * The request as v1 takes it, or why not: exactly the fields of the contract's example and nothing else, at each level.
 * The `why` is for the engine log only; the caller is told `invalid_request`.
 */
export function parseAdapterChat(raw: unknown): { ok: true; req: ChatRequest } | { ok: false; why: string } {
  const no = (why: string) => ({ ok: false as const, why })
  if (!isObject(raw) || !exactKeys(raw, ['v', 'generation', 'adapterKey', 'chat'])) return no('the request is not {v, generation, adapterKey, chat}')
  if (raw.v !== 1) return no('v is not 1')
  if (typeof raw.generation !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(raw.generation)) return no('generation is not a generation')
  if (raw.adapterKey !== null && (typeof raw.adapterKey !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,63}$/.test(raw.adapterKey))) return no('adapterKey is not a key or null')
  const chat = raw.chat
  if (!isObject(chat) || !exactKeys(chat, ['messages', 'max_tokens', 'temperature', 'stream', 'chat_template_kwargs', 'response_format'])) return no('chat does not hold exactly the fields of v1')
  const { messages, max_tokens: maxTokens, temperature, stream, chat_template_kwargs: kwargs, response_format: format } = chat
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) return no('messages is not a list of 1 to 64')
  for (const m of messages) {
    if (!isObject(m) || !exactKeys(m, ['role', 'content'])) return no('a message is not {role, content}')
    if (m.role !== 'system' && m.role !== 'user') return no('a message is not a system or user message')
    if (typeof m.content !== 'string' || m.content.length === 0 || m.content.length > MAX_CONTENT_CHARS) return no('a message\'s content is not text')
  }
  if (typeof maxTokens !== 'number' || !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > ADAPTER_CHAT_MAX_TOKENS) return no(`max_tokens is not 1 to ${ADAPTER_CHAT_MAX_TOKENS}`)
  if (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < 0 || temperature > 2) return no('temperature is not 0 to 2')
  if (stream !== false) return no('stream is not false')
  if (!isObject(kwargs) || !exactKeys(kwargs, ['enable_thinking', 'reasoning_effort']) || kwargs.enable_thinking !== false || kwargs.reasoning_effort !== 'off') return no('chat_template_kwargs is not the thinking-off policy')
  if (!isObject(format) || !exactKeys(format, ['type', 'json_schema']) || format.type !== 'json_schema') return no('response_format is not a json_schema')
  const js = format.json_schema
  if (!isObject(js) || !exactKeys(js, ['name', 'strict', 'schema'])) return no('json_schema is not {name, strict, schema}')
  if (typeof js.name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(js.name) || typeof js.strict !== 'boolean') return no('json_schema name or strict is not one v1 takes')
  const bad = schemaProblem(js.schema)
  if (bad) return no(bad)
  return {
    ok: true,
    req: {
      generation: raw.generation,
      adapterKey: raw.adapterKey as string | null,
      messages: (messages as Array<{ role: 'system' | 'user'; content: string }>).map(m => ({ role: m.role, content: m.content })),
      max_tokens: maxTokens,
      temperature,
      response_format: { type: 'json_schema', json_schema: { name: js.name, strict: js.strict, schema: structuredClone(js.schema) as Record<string, unknown> } },
    },
  }
}

/** The discovery body: what the view offers, and nothing but the contract's fields. */
export function discoveryOf(view: AdapterView): AdapterDiscovery {
  if (view.state !== 'ready') return { v: 1, state: view.state, generation: null, baseId: null, adapters: [] }
  return { v: 1, state: 'ready', generation: view.generation, baseId: view.baseId, adapters: view.adapters.map(a => ({ key: a.key, scale: a.scale })) }
}

const refusal = (code: AdapterErrorCode): AdapterChatAnswer => ({ status: ADAPTER_ERROR_STATUS[code], body: { v: 1, error: { code } } })
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null)

export function createAdapterService(deps: AdapterServiceDeps): { discover(): AdapterDiscovery; chat(raw: unknown, signal?: AbortSignal): Promise<AdapterChatAnswer> } {
  const log = deps.log ?? ((line: string) => console.log(line))
  const deadlineMs = deps.deadlineMs ?? ADAPTER_CHAT_DEADLINE_MS
  let inFlight = false
  /** The lease has not ended, and the host still gives one for its generation that has not ended either. */
  const stillCurrent = (lease: AdapterLease, generation: string): boolean => {
    const fresh = deps.host.adapterLease(generation)
    return !lease.retired.aborted && fresh !== null && !fresh.retired.aborted
  }

  /** Who keeps the model server busy now, by CynCo's own registry: a turn, a one-shot, a model request (this route's own not counted). */
  const busyWith = (): string | null => {
    const open = deps.activity.snapshot().find(a => (a.kind === 'turn' || a.kind === 'oneshot' || a.kind === 'request') && a.label !== ADAPTER_CHAT_ACTIVITY)
    return open ? `${open.kind}${open.label ? ` ${open.label}` : ''}` : null
  }

  async function chat(raw: unknown, signal?: AbortSignal): Promise<AdapterChatAnswer> {
    const id = randomBytes(4).toString('hex')
    const started = Date.now()
    let keyText = 'unknown'
    let generationText = '-'
    const done = (answer: AdapterChatAnswer, extra = ''): AdapterChatAnswer => {
      const code = (answer.body.error as { code?: string } | undefined)?.code
      log(`[adapter-chat] ${id} key=${keyText} gen=${generationText} ${answer.status}${code ? ` ${code}` : ''} in ${Date.now() - started} ms${extra}`)
      return answer
    }

    const parsed = parseAdapterChat(raw)
    if (!parsed.ok) { log(`[adapter-chat] ${id} refused: ${parsed.why}`); return done(refusal('invalid_request')) }
    const req = parsed.req
    keyText = req.adapterKey ?? 'neutral'
    generationText = req.generation

    // The order of the contract: the state, the generation, then the key; nothing is sent before all three hold.
    const view = deps.host.adapterView()
    if (view.state !== 'ready') return done(refusal('not_ready'), `: ${view.state}${view.why ? `, ${view.why}` : ''}`)
    if (view.generation !== req.generation) return done(refusal('stale_generation'))
    if (req.adapterKey !== null) {
      if (view.rejected.includes(req.adapterKey)) return done(refusal('incompatible_adapter'))
      const offered = view.adapters.find(a => a.key === req.adapterKey)
      if (!offered) return done(refusal('unknown_adapter'))
    }
    if (inFlight) return done(refusal('busy'), ': another adapted request is running')
    const busy = busyWith()
    if (busy) return done(refusal('busy'), `: ${busy}`)

    inFlight = true
    const end = deps.activity.begin('request', ADAPTER_CHAT_ACTIVITY)
    try {
      // Again, now that the request holds its place: the generation may have ended while it waited.
      const lease = deps.host.adapterLease(req.generation)
      if (!lease) return done(refusal('stale_generation'))
      if ((await deps.host.slotUse())?.processing) return done(refusal('busy'), ': the model server is working on another request')
      if (!(await deps.host.adapterDefaultsHold(lease))) return done(refusal('not_ready'), ': the server\'s adapters are not what was checked')
      if (!stillCurrent(lease, req.generation)) return done(refusal('stale_generation'))
      // A turn of CynCo's own may have begun while the slot and the scales were read: it is not made to wait behind this.
      const startedMeanwhile = busyWith()
      if (startedMeanwhile) return done(refusal('busy'), `: ${startedMeanwhile}`)
      const chosen = req.adapterKey === null ? null : lease.byKey.get(req.adapterKey)
      if (req.adapterKey !== null && !chosen) return done(refusal('unknown_adapter'))

      const body = {
        model: deps.model(),
        messages: req.messages,
        max_tokens: req.max_tokens,
        temperature: req.temperature,
        stream: false,
        chat_template_kwargs: { ...THINKING_OFF, ...deps.thinkingOff() },
        response_format: req.response_format,
        lora: lease.ids.map(i => ({ id: i, scale: chosen && chosen.id === i ? chosen.scale : 0 })),
        // Specialist requests do not reuse a cached prompt: one adapter's state is never another's starting point.
        cache_prompt: false,
      }
      const deadline = AbortSignal.timeout(deadlineMs)
      const signals = [lease.retired, deadline, ...(signal ? [signal] : [])]
      let resp: Response
      try {
        resp = await deps.host.adapterPost(body, AbortSignal.any(signals))
      } catch {
        if (lease.retired.aborted) return done(refusal('inference_failed'), ': the generation ended while the request ran')
        if (deadline.aborted) return done(refusal('deadline_exceeded'))
        return done(refusal('inference_failed'), signal?.aborted ? ': the caller went away' : ': the model server could not be reached')
      }
      let answer: any
      try {
        answer = await resp.json()
      } catch {
        if (deadline.aborted) return done(refusal('deadline_exceeded'))
        return done(refusal('inference_failed'), `: the server answered ${resp.status} with no readable body`)
      }
      // A late answer, or one from a server that is no longer the one the request was checked on, is not a receipt.
      if (!stillCurrent(lease, req.generation)) return done(refusal('inference_failed'), ': the generation ended while the request ran')
      if (!resp.ok) return done(refusal('inference_failed'), `: the server answered ${resp.status}`)
      const content = answer?.choices?.[0]?.message?.content
      if (typeof content !== 'string' || content.length > MAX_ANSWER_CHARS) return done(refusal('inference_failed'), ': the answer holds no text')
      const promptTokens = count(answer?.usage?.prompt_tokens)
      const completionTokens = count(answer?.usage?.completion_tokens)
      const t = answer?.timings ?? {}
      const timing = `, prompt ${promptTokens ?? '?'} (evaluated ${count(t.prompt_n) ?? '?'} in ${typeof t.prompt_ms === 'number' ? Math.round(t.prompt_ms) : '?'} ms, from cache ${count(t.cache_n) ?? '?'}), completion ${completionTokens ?? '?'}`
      return done({
        status: 200,
        body: {
          v: 1, generation: lease.generation, baseId: lease.baseId, adapterKey: req.adapterKey, scale: chosen ? chosen.scale : 0, content,
          usage: promptTokens !== null && completionTokens !== null ? { prompt_tokens: promptTokens, completion_tokens: completionTokens } : null,
        },
      }, timing)
    } finally {
      inFlight = false
      end()
    }
  }

  return { discover: () => discoveryOf(deps.host.adapterView()), chat }
}
