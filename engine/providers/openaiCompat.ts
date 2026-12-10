/**
 * The provider for a model server CynCo does not run: OpenAI Chat Completions at a base URL, with an
 * optional bearer key. Decision D1 of the leaderboard plan (2026-12-06,
 * `docs/decisions/2026-12-06-remote-provider-and-one-task.md`): the Harness Leaderboard reaches every
 * harness through a metering proxy of that shape, so CynCo cannot be run there without it. It takes the
 * place of the class removed on 2026-12-03, which had no stall clock, ignored a refused request and sent
 * no usage request; this one shares the llama.cpp provider's stream parsing and the stall clock (F235).
 *
 * The base URL is the OpenAI-style base, version path included (`http://host:8000/v1`, what
 * `OPENAI_BASE_URL` holds for every OpenAI client): requests go to `<base>/chat/completions` and
 * `<base>/models`. Nothing llama-server alone understands is sent (slots, `/tokenize`, logprobs, GBNF,
 * the reasoning-end control): the server is someone else's and may be SGLang, vLLM or a proxy.
 */
import { applyCapabilityOverride, type CapabilityOverride, type CompletionRequest, type ModelCapabilities, type ModelInfo, type Provider } from '../provider.js'
import type { CompletionResponse, StreamEvent } from '../types.js'
import { fromOpenAIResponse, fromOpenAIStreamChunk, parseSSELine, toOpenAIMessages, toOpenAITools } from '../ollama/format.js'
import { resolveCapabilities } from '../ollama/probe.js'
import { DEFAULT_THINKING_OFF_KWARGS } from '../llama/provider.js'
import { StreamWatchdog, STREAM_FIRST_BYTE_MS, STREAM_IDLE_MS } from './streamWatchdog.js'

export type OpenAICompatConfig = {
  /** The OpenAI-style base URL, version path included: `http://host:8000/v1`. A trailing slash is dropped. */
  baseUrl: string
  /** Sent as `Authorization: Bearer <key>` when set. Never logged. */
  apiKey?: string
  /** The stall clock's limits (tests shorten them). */
  streamFirstByteMs?: number
  streamIdleMs?: number
}

/** The HTTP statuses a remote server or its proxy answers while it is busy or restarting. */
const BUSY_STATUSES = new Set([429, 502, 503, 504])

/** The `code` a busy answer's error carries, which `isRetryableError` (`engine/engine/callModel.ts`) retries. */
export function busyCode(status: number): string | null {
  return BUSY_STATUSES.has(status) ? `HTTP_${status}` : null
}

/** What the server said when it refused, as one line: its `error.message` when it is JSON, else its text. */
function refusalDetail(text: string): string {
  const j = jsonObjectOf(text)
  if (j) {
    const e = j.error as { message?: unknown } | string | undefined
    if (typeof e === 'string') return e
    if (e && typeof e.message === 'string') return e.message
    if (typeof j.message === 'string') return j.message
    if (typeof j.detail === 'string') return j.detail
  }
  return text.replace(/\s+/g, ' ').trim()
}

/** `text` parsed as a JSON object, or null when it is not one (a proxy's HTML page, plain text): then the text is the detail. */
function jsonObjectOf(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text)
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
  } catch {
    return null
  }
}

/**
 * Whether a refusal is the request's own (so a retry without the part that caused it can be tried): a 4xx, or a
 * 500 whose text is the chat template's own refusal (`raise_exception`, as llama-server reports a template that
 * raised). Any other 500 is the server's and is not retried here.
 */
export function refusedForRequest(status: number, text: string): boolean {
  return (status >= 400 && status < 500) || (status === 500 && /raise_exception|While executing/.test(text))
}

/** The error a refused request throws: the status and the server's words, and a retryable code for a busy answer. */
function refusedError(status: number, statusText: string, text: string): Error {
  const err = new Error(`openai-compat server HTTP ${status}: ${refusalDetail(text).slice(0, 500) || statusText}`)
  const code = busyCode(status)
  if (code) (err as Error & { code?: string }).code = code
  ;(err as Error & { status?: number }).status = status
  return err
}

export class OpenAICompatProvider implements Provider {
  readonly name = 'openai-compat'
  private readonly baseUrl: string
  private readonly apiKey: string | undefined
  private readonly streamFirstByteMs: number
  private readonly streamIdleMs: number
  /** The server refused `tool_choice: 'required'` once: `auto` is sent for the rest of the session. */
  private toolChoiceUnsupported = false
  /** The server refused the thinking-off template kwargs once: thinking is left as the server has it. */
  private thinkingOffUnsupported = false
  /** The profile's `capabilities:`, set by bootstrap: answered over the name table. */
  capabilityOverride?: (model: string) => CapabilityOverride | undefined
  /** F323: the server said its chat template renders earlier reasoning sent back (`readTemplateCaps`). */
  private preservesReasoning = false

  constructor(config: OpenAICompatConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '')
    this.apiKey = config.apiKey || undefined
    this.streamFirstByteMs = config.streamFirstByteMs ?? STREAM_FIRST_BYTE_MS
    this.streamIdleMs = config.streamIdleMs ?? STREAM_IDLE_MS
  }

  /** Where completions are posted. */
  completionsUrl(): string {
    return `${this.baseUrl}/chat/completions`
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' }
    if (this.apiKey) h.Authorization = `Bearer ${this.apiKey}`
    return h
  }

  /** The server's model list, or null when it cannot be read (no answer, refused, not the OpenAI shape). */
  private async models(signal?: AbortSignal): Promise<Array<Record<string, unknown>> | null> {
    try {
      const resp = await fetch(`${this.baseUrl}/models`, { headers: this.headers(), signal: signal ?? AbortSignal.timeout(5000) })
      if (!resp.ok) return null
      const data = await resp.json() as { data?: unknown }
      return Array.isArray(data?.data) ? data.data as Array<Record<string, unknown>> : null
    } catch {
      return null
    }
  }

  /**
   * F323: whether the server says its chat template renders earlier reasoning sent back with the messages. Only
   * llama-server answers `GET /props` (beside its `/v1`); any other server, a proxy among them, reads as no, and
   * then no reasoning is sent back, as before. Asked once, by bootstrap.
   */
  async readTemplateCaps(): Promise<boolean> {
    try {
      const resp = await fetch(`${this.baseUrl.replace(/\/v1$/, '')}/props`, { headers: this.headers(), signal: AbortSignal.timeout(5000) })
      const props = resp.ok ? await resp.json() as { chat_template_caps?: { supports_preserve_reasoning?: unknown } } : null
      this.preservesReasoning = props?.chat_template_caps?.supports_preserve_reasoning === true
    } catch {
      this.preservesReasoning = false
    }
    return this.preservesReasoning
  }

  async healthCheck(): Promise<boolean> {
    return (await this.models()) !== null
  }

  async listModels(): Promise<ModelInfo[]> {
    const list = (await this.models()) ?? []
    return list.filter(m => typeof m.id === 'string').map(m => {
      const ctx = contextOf(m)
      return { name: m.id as string, ...(ctx ? { context_length: ctx } : {}), capabilities: resolveCapabilities(m.id as string) }
    })
  }

  /**
   * The context window the server says it serves `model` with: `max_model_len` on its `/models` entry
   * (vLLM and SGLang give it). Null when the server does not say, which bootstrap refuses unless the
   * profile or `LOCALCODE_CONTEXT_LENGTH` names one: a guessed window is a compaction that never fires.
   */
  async servedContextLength(model: string): Promise<number | null> {
    const entry = (await this.models())?.find(m => m.id === model)
    return entry ? contextOf(entry) : null
  }

  async probeCapabilities(model: string): Promise<ModelCapabilities> {
    return applyCapabilityOverride(resolveCapabilities(model), this.capabilityOverride?.(model))
  }

  /**
   * Post one chat body and return the server's JSON. For the loop's side query (`sideQuery` in
   * `engine/bridge/conversationLoop.ts`), which builds its own body (`buildSideQueryBody`) and must reach
   * this server with this provider's key. The thinking-off fallback applies.
   */
  async postChat(body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const resp = await this.send({ ...body, stream: false }, signal)
    return resp.json()
  }

  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    const resp = await this.send(this.buildRequestBody(request, false), request.signal)
    return fromOpenAIResponse(await resp.json() as Parameters<typeof fromOpenAIResponse>[0])
  }

  async *stream(request: CompletionRequest): AsyncIterable<StreamEvent> {
    const watch = new StreamWatchdog(request.signal, this.streamFirstByteMs, this.streamIdleMs, { server: 'the model server', logTag: 'openai-compat' })
    try {
      yield* this.streamWatched(request, watch)
    } catch (err) {
      throw watch.stalled ?? err
    } finally {
      watch.dispose()
    }
  }

  private async *streamWatched(request: CompletionRequest, watch: StreamWatchdog): AsyncIterable<StreamEvent> {
    watch.waitFirstByte()
    const resp = await this.send(this.buildRequestBody(request, true), watch.signal, () => watch.waitFirstByte())

    yield {
      type: 'message_start',
      message: { id: '', model: request.model, usage: { input_tokens: 0, output_tokens: 0 } },
    }

    const reader = resp.body?.getReader()
    if (!reader) return
    const decoder = new TextDecoder()
    let buffer = ''
    // As in the llama.cpp provider: the first-byte clock runs until the first chunk, then each read
    // waits under the idle clock, re-armed as it starts, so the caller's time on the events never counts.
    let gotData = false
    let done = false
    while (!done) {
      if (gotData) watch.sawData()
      const read = await reader.read()
      if (read.done) break
      gotData = true
      buffer += decoder.decode(read.value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        // An SSE error event (llama-server writes `error: {...}`) would be dropped by the data-only parser.
        if (trimmed.startsWith('error:')) throw new Error(`openai-compat server stream error: ${refusalDetail(trimmed.slice(6).trim())}`)
        const parsed = parseSSELine(trimmed)
        if (parsed === null) { done = true; break } // [DONE]
        if (parsed === undefined) continue
        // An error inside a data chunk has no choices, and the chunk parser would return nothing for it.
        const error = (parsed as { error?: unknown }).error
        if (error) throw new Error(`openai-compat server stream error: ${refusalDetail(JSON.stringify(error))}`)
        for (const event of fromOpenAIStreamChunk(parsed as Parameters<typeof fromOpenAIStreamChunk>[0])) yield event
      }
    }
    yield { type: 'message_stop' }
  }

  /**
   * POST a body, with the two once-per-session fallbacks: a server that refuses `tool_choice: 'required'`
   * (generative-UI forcing) is sent `auto`, and one that refuses the thinking-off template kwargs is sent
   * none, each retried once, said once in the log and kept for the session. A request refused for any other
   * reason throws with the server's words; a busy answer (429, 502, 503, 504) carries a code the model
   * call retries. `rearm` re-arms the stall clock before a retry.
   */
  private async send(body: Record<string, unknown>, signal?: AbortSignal, rearm?: () => void): Promise<Response> {
    const post = (b: Record<string, unknown>) => fetch(this.completionsUrl(), {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(b),
      ...(signal ? { signal } : {}),
    })
    let resp = await post(body)
    if (resp.ok) return resp
    let text = await resp.text().catch(() => '')
    if (resp.status >= 400 && resp.status < 500 && body.tool_choice === 'required' && /tool_choice/i.test(text)) {
      this.toolChoiceUnsupported = true
      console.log(`[openai-compat] server refuses tool_choice 'required': generative-UI forcing is off for this session (${refusalDetail(text).slice(0, 200)})`)
      body = { ...body, tool_choice: 'auto' }
      rearm?.()
      resp = await post(body)
      if (resp.ok) return resp
      text = await resp.text().catch(() => '')
    }
    // llama-server answers a template that raises (Qwen4's: "Conflicting thinking settings: enable_thinking=false with
    // reasoning_effort=xhigh", when the server runs at an effort) with a 500, not a 4xx (F323: every compaction of
    // the test chat failed on it). A 500 that names the template is the request's, like a 4xx; any other 500 is not.
    if (refusedForRequest(resp.status, text) && body.chat_template_kwargs !== undefined) {
      // Proof by the retry: refused with the kwargs and answered without them, the kwargs were the cause.
      const { chat_template_kwargs: _off, ...without } = body
      rearm?.()
      const retry = await post(without)
      if (retry.ok) {
        this.thinkingOffUnsupported = true
        console.log(`[openai-compat] server refuses the thinking-off template kwargs ${JSON.stringify(DEFAULT_THINKING_OFF_KWARGS)}: thinking stays as the server has it for this session (${refusalDetail(text).slice(0, 200)})`)
        return retry
      }
      text = await retry.text().catch(() => '')
      resp = retry
    }
    throw refusedError(resp.status, resp.statusText, text)
  }

  private buildRequestBody(request: CompletionRequest, stream: boolean): Record<string, unknown> {
    const messages = toOpenAIMessages(request.messages, { sendBackReasoning: this.preservesReasoning })
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.system ? [{ role: 'system', content: request.system }, ...messages] : messages,
      stream,
    }
    if (request.max_tokens) body.max_tokens = request.max_tokens
    if (request.temperature !== undefined) body.temperature = request.temperature
    if (request.stop_sequences) body.stop = request.stop_sequences
    if (request.tools?.length) {
      body.tools = toOpenAITools(request.tools)
      body.tool_choice = request.tool_choice === 'required' && !this.toolChoiceUnsupported ? 'required' : 'auto'
      if (request.tool_choice === 'required' && this.toolChoiceUnsupported) console.log(`[openai-compat] tool_choice=required NOT SENT (this server refused it earlier this session): sent auto`)
    }
    // GBNF is llama-server's alone; another server would refuse the field or ignore it.
    if (request.grammar) console.log('[openai-compat] grammar NOT SENT: a GBNF grammar is llama-server\'s, not this server\'s')
    // Thinking off goes through the template's own switch, the one SGLang and vLLM pass on as llama-server does.
    if (request.thinking?.enabled === false && !this.thinkingOffUnsupported) body.chat_template_kwargs = { ...DEFAULT_THINKING_OFF_KWARGS }
    // Without it a streamed answer carries no token counts, and every turn's cost is unmeasured.
    if (stream) body.stream_options = { include_usage: true }
    return body
  }
}

/** `max_model_len` of a `/models` entry, when it is a whole number above zero. */
function contextOf(entry: Record<string, unknown>): number | null {
  const n = entry.max_model_len
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null
}
