// engine/llama/provider.ts
import {
  applyCapabilityOverride, type CapabilityOverride, type Provider, type CompletionRequest, type ModelCapabilities, type ModelInfo,
} from '../provider.js'
import type { CompletionResponse, StreamEvent } from '../types.js'
import {
  toOpenAIMessages, toOpenAITools, fromOpenAIResponse,
  fromOpenAIStreamChunk, parseSSELine,
} from '../ollama/format.js'
import { resolveCapabilities } from '../ollama/probe.js'
import type { ProcessManager } from './processManager.js'
import { activity, type ActivityRegistry } from '../power/activity.js'
import { resolveAdapter } from './modelResolver.js'
import { FAMILY_CAPABILITIES, loadModelDescriptor } from './modelDescriptor.js'
import { StreamWatchdog, StreamStalledError, STREAM_FIRST_BYTE_MS, STREAM_IDLE_MS } from '../providers/streamWatchdog.js'
import * as fs from 'fs'
import * as path from 'path'

/** Pull a human-readable message out of an SSE error payload (string or {message}). */
function extractErrorMessage(err: unknown): string {
  if (typeof err === 'string') {
    try { err = JSON.parse(err) } catch { return err as string }
  }
  const msg = (err as any)?.message
  return typeof msg === 'string' ? msg : JSON.stringify(err)
}

export type LlamaCppProviderConfig = {
  primaryUrl: string
  adapterUrl?: string
  modelName: string
  modelsDir: string
  adaptersDir?: string
  processManager?: ProcessManager
  /** Lazy load (LOCALCODE_LLAMA_LAZY): awaited before every request; undefined = the server is up from boot. */
  ensureReady?: (signal?: AbortSignal) => Promise<void>
  /** Where in-flight requests register as activity (idle unload, hold-awake). Default: the process-wide registry. */
  activity?: ActivityRegistry
  /** Ask for per-token top-8 logprobs (Brain tier-1 trace). Default true; the
   *  bootstrap turns it off for one-shots and unattended missions, where it
   *  costs ~60% of decode speed and nothing reads it (missionEnv.ts). */
  uncertaintyTrace?: boolean
  /** F235: the stall limits (`STREAM_FIRST_BYTE_MS`, `STREAM_IDLE_MS`); tests set them in milliseconds. */
  streamFirstByteMs?: number
  streamIdleMs?: number
  /** F235: called once when a stream is cut for silence, before the error is thrown. The bootstrap
   *  stops (lazy) or restarts (eager) the server that stalled: a server that wedged a slot once is not
   *  trusted with the next request. Never awaited by the stream. */
  onStreamStall?: (err: StreamStalledError) => void
  /** The template kwargs that turn thinking off for this model (its descriptor's `reasoning.off`); absent = `DEFAULT_THINKING_OFF_KWARGS`. */
  reasoningOff?: Record<string, string | number | boolean>
}

/** Maximum number of entries stored in the countTokens memoization cache. */
export const COUNT_TOKENS_CACHE_BOUND = 512

/**
 * The template kwargs that turn thinking off for a model whose descriptor names none (`reasoning.off`): one value,
 * read by this provider, the agentic bench (`benchmark/true/benchAgentic.ts`) and the qualification script
 * (`scripts/cynco-qualify.mjs`). The side query's own default (`engine/bridge/sideQuery.ts`) also carries
 * `preserve_thinking: false` and stays its own.
 */
export const DEFAULT_THINKING_OFF_KWARGS = Object.freeze({ enable_thinking: false })

// F235: the stall clock and its limits are shared with the Ollama provider
// (engine/providers/streamWatchdog.ts); the names stay importable from here.
export { StreamStalledError, STREAM_FIRST_BYTE_MS, STREAM_IDLE_MS }

export class LlamaCppProvider implements Provider {
  readonly name = 'llama-cpp'
  private primaryUrl: string
  private adapterUrl: string | undefined
  private activeAdapterId: string | null = null
  private modelName: string
  private modelsDir: string
  private adaptersDir: string
  private processManager: ProcessManager | undefined
  /** Memoization cache: text → token count. FIFO eviction when over COUNT_TOKENS_CACHE_BOUND. */
  private tokenCache: Map<string, number> = new Map()
  private readonly tokenCacheBound: number
  /** Sticky: stock llama-server (≥b9529) rejects logprobs with tools+stream.
   *  Tier 1 must degrade, never break the turn — set on first rejection. */
  private logprobsUnsupported = false
  private readonly uncertaintyTrace: boolean
  /** Set when this server refuses tool_choice 'required'; later calls send 'auto'. */
  private toolChoiceUnsupported = false
  private readonly ensureReady: ((signal?: AbortSignal) => Promise<void>) | undefined
  private readonly activity: ActivityRegistry
  private readonly streamFirstByteMs: number
  private readonly streamIdleMs: number
  private readonly onStreamStall: ((err: StreamStalledError) => void) | undefined
  private reasoningOff: Record<string, string | number | boolean> | undefined
  capabilityOverride?: (model: string) => CapabilityOverride | undefined // set by bootstrapProvider from the model's descriptor or the profile

  constructor(config: LlamaCppProviderConfig & { tokenCacheBound?: number }) {
    this.streamFirstByteMs = config.streamFirstByteMs ?? STREAM_FIRST_BYTE_MS
    this.streamIdleMs = config.streamIdleMs ?? STREAM_IDLE_MS
    this.onStreamStall = config.onStreamStall
    this.reasoningOff = config.reasoningOff
    this.ensureReady = config.ensureReady
    this.activity = config.activity ?? activity
    this.primaryUrl = config.primaryUrl.replace(/\/$/, '')
    this.adapterUrl = config.adapterUrl?.replace(/\/$/, '')
    this.modelName = config.modelName
    this.modelsDir = config.modelsDir
    this.uncertaintyTrace = config.uncertaintyTrace ?? true
    this.adaptersDir = config.adaptersDir ?? path.join(path.dirname(config.modelsDir), 'adapters')
    this.processManager = config.processManager
    this.tokenCacheBound = config.tokenCacheBound ?? COUNT_TOKENS_CACHE_BOUND
  }

  /** The template kwargs that turn thinking off: the descriptor's map when the model names its own, else `DEFAULT_THINKING_OFF_KWARGS`. */
  thinkingOffKwargs(): Record<string, string | number | boolean> {
    return this.reasoningOff ? { ...this.reasoningOff } : { ...DEFAULT_THINKING_OFF_KWARGS }
  }

  /**
   * The model behind this provider's server has changed (a model switch, F292). What the provider was told about
   * the old model is replaced, and what it learned from the old model's server is dropped: the token counts are the
   * old tokenizer's, the two sticky refusals (logprobs with tools, tool_choice 'required') are the old build's, and
   * an adapter was loaded on the old base model.
   */
  serve(model: { modelName: string; reasoningOff?: Record<string, string | number | boolean>; capabilityOverride?: CapabilityOverride }): void {
    this.modelName = model.modelName
    this.reasoningOff = model.reasoningOff
    const override = model.capabilityOverride
    this.capabilityOverride = override ? () => override : undefined
    this.tokenCache.clear()
    this.logprobsUnsupported = false
    this.toolChoiceUnsupported = false
    this.activeAdapterId = null
  }

  /**
   * What every request passes before it is sent: a model switch in flight is waited for, on an eager engine too,
   * so the request is answered by the model the switch leaves (F292); then the lazy load, when the engine is lazy.
   * A Stop ends either wait with the request's abort error.
   */
  private async gate(signal?: AbortSignal): Promise<void> {
    await this.processManager?.settled?.(signal)
    if (this.ensureReady) await this.ensureReady(signal)
  }

  // ─── URL routing ─────────────────────────────────────────────

  getBaseUrl(): string {
    if (this.activeAdapterId && this.adapterUrl) {
      return this.adapterUrl
    }
    return this.primaryUrl
  }

  getCompletionsUrl(): string {
    return `${this.getBaseUrl()}/v1/chat/completions`
  }

  /**
   * What a request to CynCo's own llama-server must carry: the key of the server that is up (F328), or nothing when
   * this provider was given no process manager. For a caller that posts to that server itself (`Provider.serverHeaders`);
   * asked after `ready`, at each request, since the next start has another key.
   */
  serverHeaders(): Record<string, string> {
    return this.processManager?.serverHeaders?.() ?? {}
  }

  /**
   * The `lora` CynCo's own requests carry while per-request adapters are loaded on its server: each at zero
   * (`ProcessManager.neutralLora`, docs/decisions/2026-12-20-per-request-lora.md). Undefined otherwise, and then a
   * request's body is what it was before.
   */
  neutralLora(): Array<{ id: number; scale: number }> | undefined {
    return this.processManager?.neutralLora?.()
  }

  /** One checked adapter applied, the rest at zero; undefined when it is not resident on this generation. */
  loraFor(key: string, sha256?: string): Array<{ id: number; scale: number }> | undefined {
    return this.processManager?.loraFor?.(key, sha256)
  }

  /** The headers of this provider's own JSON requests. An adapter's server is not CynCo's to start and is not sent its key. */
  private jsonHeaders(): Record<string, string> {
    return { 'Content-Type': 'application/json', ...(this.getBaseUrl() === this.primaryUrl ? this.serverHeaders() : {}) }
  }

  // Test helpers for adapter state (not part of Provider interface)
  _setActiveAdapter(id: string): void { this.activeAdapterId = id }
  _clearActiveAdapter(): void { this.activeAdapterId = null }

  // ─── Provider interface ──────────────────────────────────────

  async healthCheck(): Promise<boolean> {
    try {
      const resp = await fetch(`${this.getBaseUrl()}/health`, {
        signal: AbortSignal.timeout(5000),
      })
      return resp.ok
    } catch {
      return false
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    return this.listModelsSync()
  }

  listModelsSync(): ModelInfo[] {
    try {
      const entries = fs.readdirSync(this.modelsDir, { withFileTypes: true })
      return entries
        .filter(e => e.isDirectory())
        .filter(e => {
          const modelDir = path.join(this.modelsDir, e.name)
          const files = fs.readdirSync(modelDir)
          return files.some(f => f.endsWith('.gguf'))
        })
        .map(e => this.describeInstalled(e.name))
    } catch {
      return []
    }
  }

  /**
   * One installed model for the list: a model with a `model.yaml` is answered with what its descriptor says (its
   * family's capabilities over the name table's, its native context), as bootstrap answers for the model it serves
   * (`capabilityPlan`); any other from the name table alone. Until 2026-12-08 every folder was answered from the
   * table, so a described model the table does not know was listed as having no tools. A descriptor that cannot be
   * used is said once in the log and the folder is listed from the table: a list never fails on one bad file.
   */
  private describeInstalled(name: string): ModelInfo {
    const table = resolveCapabilities(name)
    try {
      const descriptor = loadModelDescriptor(path.join(this.modelsDir, name))
      if (!descriptor) return { name, capabilities: table }
      return {
        name,
        family: descriptor.family,
        ...(descriptor.contextNative !== undefined ? { context_length: descriptor.contextNative } : {}),
        capabilities: applyCapabilityOverride(table, FAMILY_CAPABILITIES[descriptor.family]),
      }
    } catch (e) {
      console.log(`[llama-cpp] ${name} is listed from the name table: ${e instanceof Error ? e.message : String(e)}`)
      return { name, capabilities: table }
    }
  }

  async probeCapabilities(model: string): Promise<ModelCapabilities> {
    return applyCapabilityOverride(resolveCapabilities(model), this.capabilityOverride?.(model))
  }

  /** True only when the server was started with the model's vision file (bootstrap's capability plan). */
  seesPictures(model: string): boolean {
    return this.capabilityOverride?.(model)?.vision === true
  }

  // A thinking cap (request.thinking.budget_tokens) is enforced only on a streamed
  // request, where the reasoning can be ended mid-stream (F270). A complete()
  // call sends nothing extra: the launch flag is its only bound.
  async complete(request: CompletionRequest): Promise<CompletionResponse> {
    const end = this.activity.begin('request', 'complete')
    try {
      await this.gate(request.signal)
      const body = this.buildRequestBody(request, false)
      const resp = await fetch(this.getCompletionsUrl(), {
        method: 'POST',
        headers: this.jsonHeaders(),
        body: JSON.stringify(body),
        signal: request.signal,
      })
      const oai = await resp.json()
      return fromOpenAIResponse(oai as any)
    } finally {
      end()
    }
  }

  /** The gate `complete` and `stream` pass first (a switch in flight, then the lazy load), for a caller that sends its own request (F286). */
  async ready(signal?: AbortSignal): Promise<void> {
    await this.gate(signal)
  }

  async *stream(request: CompletionRequest): AsyncIterable<StreamEvent> {
    const end = this.activity.begin('request', 'stream')
    try {
      await this.gate(request.signal)
      yield* this.streamBody(request)
    } finally {
      end()
    }
  }

  /**
   * F235: every streamed request runs under a stall clock (`StreamWatchdog`).
   * A cut is reported to `onStreamStall` and thrown as `StreamStalledError`; a
   * Stop (the caller's signal) and every other failure pass through unchanged.
   */
  private async *streamBody(request: CompletionRequest): AsyncIterable<StreamEvent> {
    const watch = new StreamWatchdog(request.signal, this.streamFirstByteMs, this.streamIdleMs)
    try {
      yield* this.streamWatched(request, watch)
    } catch (err) {
      if (!watch.stalled) throw err
      try { this.onStreamStall?.(watch.stalled) } catch (e) {
        console.log(`[llama-cpp] stall recovery hook threw: ${e instanceof Error ? e.message : String(e)}`)
      }
      throw watch.stalled
    } finally {
      watch.dispose()
    }
  }

  private async *streamWatched(request: CompletionRequest, watch: StreamWatchdog): AsyncIterable<StreamEvent> {
    let body = this.buildRequestBody(request, true)

    watch.waitFirstByte()
    let resp = await fetch(this.getCompletionsUrl(), {
      method: 'POST',
      headers: this.jsonHeaders(),
      body: JSON.stringify(body),
      signal: watch.signal,
    })

    // Errors must THROW, not silently end the stream. 2026-06-12 incident:
    // llama-server rejected an oversized request (context overflow) but this
    // path ignored resp.ok — every turn became a silent 0-token end_turn.
    if (!resp.ok) {
      let detail = ''
      try { detail = (await resp.text()).slice(0, 500) } catch (err) { console.log('[llama-cpp] could not read error body:', err) }
      // Stock llama-server (≥b9529) rejects logprobs with tools + stream.
      // The entropy trace (Brain Tier 1) must degrade, not fail the whole
      // turn: drop logprobs for the rest of the session and retry once.
      if (body.logprobs && resp.status === 400 && /logprobs/i.test(detail)) {
        this.logprobsUnsupported = true
        console.log(`[llama-cpp] server rejects logprobs — entropy trace disabled for this session (${detail})`)
        body = this.buildRequestBody(request, true)
        watch.waitFirstByte()
        resp = await fetch(this.getCompletionsUrl(), {
          method: 'POST',
          headers: this.jsonHeaders(),
          body: JSON.stringify(body),
          signal: watch.signal,
        })
        detail = ''
        try { if (!resp.ok) detail = (await resp.text()).slice(0, 500) } catch (err) { console.log('[llama-cpp] could not read error body:', err) }
      }
      // A build that refuses tool_choice 'required' (generative-UI forcing,
      // engine/genui/intent.ts) must cost the forcing, not the turn: send
      // 'auto' for the rest of the session and retry once.
      if (!resp.ok && body.tool_choice === 'required' && resp.status === 400 && /tool_choice/i.test(detail)) {
        this.toolChoiceUnsupported = true
        console.log(`[llama-cpp] server rejects tool_choice 'required' — generative-UI forcing disabled for this session (${detail})`)
        body = this.buildRequestBody(request, true)
        watch.waitFirstByte()
        resp = await fetch(this.getCompletionsUrl(), {
          method: 'POST',
          headers: this.jsonHeaders(),
          body: JSON.stringify(body),
          signal: watch.signal,
        })
        detail = ''
        try { if (!resp.ok) detail = (await resp.text()).slice(0, 500) } catch (err) { console.log('[llama-cpp] could not read error body:', err) }
      }
      if (!resp.ok) {
        throw new Error(`llama-server HTTP ${resp.status}: ${detail || resp.statusText}`)
      }
    }

    yield {
      type: 'message_start',
      message: { id: '', model: request.model, usage: { input_tokens: 0, output_tokens: 0 } },
    }

    const reader = resp.body?.getReader()
    if (!reader) return

    // Thinking cap (F270): the completion id is streamed in every chunk; once the
    // reasoning reaches the cap, one control request asks llama-server to end it.
    const cap = request.thinking?.enabled === true && typeof request.thinking.budget_tokens === 'number' && request.thinking.budget_tokens >= 0
      ? request.thinking.budget_tokens
      : null
    let completionId: string | null = null
    let reasoningDeltas = 0
    let reasoningChars = 0
    let reasoningEndAsked = false

    const decoder = new TextDecoder()
    let buffer = ''
    // Until the first chunk the first-byte clock (armed before the fetch) runs;
    // from then on each read waits under the idle clock, re-armed as it starts,
    // so the time the caller spends on the events yielded below never counts
    // as the server's silence.
    let gotData = false

    while (true) {
      if (gotData) watch.sawData()
      const { done, value } = await reader.read()
      if (done) break
      gotData = true
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''

      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        // llama.cpp emits mid-stream errors as "error: {...}" SSE events,
        // which parseSSELine (data:-only) would silently drop.
        if (trimmed.startsWith('error:')) {
          throw new Error(`llama-server stream error: ${extractErrorMessage(trimmed.slice(6).trim())}`)
        }
        const parsed = parseSSELine(trimmed)
        if (parsed === null) break // [DONE]
        if (parsed === undefined) continue
        // Error payloads inside data: chunks have no choices[] —
        // fromOpenAIStreamChunk would return [] and the error would vanish.
        if ((parsed as any)?.error) {
          throw new Error(`llama-server stream error: ${extractErrorMessage((parsed as any).error)}`)
        }
        const events = fromOpenAIStreamChunk(parsed as any)
        // The reasoning is counted on every stream, capped or not: the count that enforces a cap
        // is the count that reports on the call (below, before message_stop).
        const reasoning = (parsed as any).choices?.[0]?.delta
        const reasoningText: unknown = reasoning?.reasoning_content ?? reasoning?.reasoning
        if (typeof reasoningText === 'string') reasoningChars += reasoningText.length
        for (const event of events) {
          if (event.type === 'content_block_delta' && (event.delta as any).type === 'thinking_delta') reasoningDeltas++
        }
        if (cap !== null) {
          const chunkId = (parsed as any).id
          if (completionId === null && typeof chunkId === 'string' && chunkId) completionId = chunkId
          // A chunk can carry several tokens (MTP), so the delta count alone reads low;
          // the characters give the other bound (about four per token).
          const spent = Math.max(reasoningDeltas, Math.ceil(reasoningChars / 4))
          if (!reasoningEndAsked && completionId !== null && spent >= cap) {
            reasoningEndAsked = true
            this.requestReasoningEnd(completionId, spent, cap)
          }
        }
        for (const event of events) yield event
      }
    }

    // The call's reasoning, and what became of a cap, go back up with the call on a usage-only chunk
    // ('' says nothing about how the turn ended): the thinking-cap regulator reads this as its evidence
    // (engine/vsm/thinkingCap.ts). A stream that neither reasoned nor carried a cap yields what it did before.
    if (cap !== null || reasoningDeltas > 0 || reasoningChars > 0) {
      const spent = Math.max(reasoningDeltas, Math.ceil(reasoningChars / 4))
      yield { type: 'message_delta', delta: { stop_reason: '' }, usage: { reasoning: { cap, spent, endAsked: reasoningEndAsked } } }
    }
    yield { type: 'message_stop' }
    // Periodic slot KV snapshot (bounded-loss on a llama-server crash).
    this.processManager?.noteTurnComplete()
  }

  // ─── Adapter methods ─────────────────────────────────────────

  async loadAdapter(adapterId: string): Promise<void> {
    if (this.adapterUrl) {
      // Dual-machine mode: just switch URL, no restart
      this.activeAdapterId = adapterId
      console.log(`[llama-cpp] Routed adapter '${adapterId}' to ${this.adapterUrl}`)
      return
    }

    // Single-machine mode: restart server with --lora
    if (!this.processManager) {
      throw new Error('Cannot load adapter: no ProcessManager configured and no LOCALCODE_ADAPTER_URL set')
    }

    const adapterPath = resolveAdapter(adapterId, this.adaptersDir)
    console.log(`[llama-cpp] Restarting server with adapter '${adapterId}'...`)
    await this.processManager.restartWithAdapter(adapterPath)
    this.activeAdapterId = adapterId
    console.log(`[llama-cpp] Adapter '${adapterId}' loaded`)
  }

  async unloadAdapter(): Promise<void> {
    if (!this.activeAdapterId) return

    if (this.adapterUrl) {
      // Dual-machine: just switch back
      this.activeAdapterId = null
      console.log(`[llama-cpp] Routed back to primary server`)
      return
    }

    // Single-machine: restart without adapter
    if (this.processManager) {
      console.log(`[llama-cpp] Restarting server without adapter...`)
      await this.processManager.restartWithoutAdapter()
    }
    this.activeAdapterId = null
  }

  activeAdapter(): string | null {
    return this.activeAdapterId
  }

  /**
   * Count tokens using llama-server's /tokenize endpoint.
   *
   * Memoized per text string with FIFO eviction at tokenCacheBound entries.
   * Conversation messages are immutable once appended, so the cache hit rate
   * is high: only the newest message requires a network round-trip each turn.
   *
   * On any error (fetch failure, non-ok, malformed JSON): returns chars/4
   * heuristic and does NOT cache the fallback so a transient hiccup doesn't
   * poison future calls.
   */
  async countTokens(text: string, signal?: AbortSignal): Promise<number> {
    if (text.length === 0) return 0

    const cached = this.tokenCache.get(text)
    if (cached !== undefined) return cached
    // Every model call counts its context first, so on a lazy engine this is where a turn meets the
    // wait for the model port, and on any engine a model switch in flight. A Stop ends it with the
    // heuristic, uncached; the caller's next step sees the same signal (F204).
    try { await this.gate(signal) } catch (e) {
      if (signal?.aborted) return Math.ceil(text.length / 4)
      throw e
    }

    try {
      const resp = await fetch(`${this.getBaseUrl()}/tokenize`, {
        method: 'POST',
        headers: this.jsonHeaders(),
        body: JSON.stringify({ content: text }),
        signal: AbortSignal.timeout(5000),
      })
      if (!resp.ok) return Math.ceil(text.length / 4)
      const data = await resp.json() as { tokens?: number[] }
      if (!Array.isArray(data.tokens)) return Math.ceil(text.length / 4)
      const count = data.tokens.length

      // FIFO eviction: Map preserves insertion order — delete the oldest key
      // when the cache would exceed the bound.
      if (this.tokenCache.size >= this.tokenCacheBound) {
        const firstKey = this.tokenCache.keys().next().value
        if (firstKey !== undefined) this.tokenCache.delete(firstKey)
      }
      this.tokenCache.set(text, count)
      return count
    } catch {
      // Never cache the fallback — transient errors must not poison the cache.
      return Math.ceil(text.length / 4)
    }
  }

  // ─── Private ─────────────────────────────────────────────────

  /**
   * Ask llama-server to end the reasoning block of a running completion (F270).
   * Fire and forget: the read loop never waits for it, nothing here throws into
   * the stream, and the outcome is one log line. A refusal or a failure leaves
   * the completion running, as it would without a cap.
   */
  private requestReasoningEnd(id: string, spent: number, cap: number): void {
    const head = `[llama-cpp] thinking cap: asked the server to end reasoning after ~${spent} tokens (cap ${cap})`
    const url = `${this.getBaseUrl()}/v1/chat/completions/control`
    fetch(url, {
      method: 'POST',
      headers: this.jsonHeaders(),
      body: JSON.stringify({ id, action: 'reasoning_end' }),
      signal: AbortSignal.timeout(5000),
    })
      .then(async (resp) => {
        let answer: any = null
        try { answer = await resp.json() } catch (err) { console.log(`${head}: refused: HTTP ${resp.status}, no JSON answer (${err instanceof Error ? err.message : String(err)})`) ; return }
        if (resp.ok && answer?.success === true) { console.log(`${head}: ok`); return }
        const message = typeof answer?.message === 'string' ? answer.message : `HTTP ${resp.status}`
        console.log(`${head}: refused: ${message}`)
      })
      .catch((err) => {
        console.log(`${head}: failed: ${err instanceof Error ? err.message : String(err)}`)
      })
  }

  private buildRequestBody(request: CompletionRequest, stream: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: request.model,
      // F323: a template that renders earlier reasoning gets the recent reasoning back, or the model copies the empty
      // thinking it is shown instead and stops thinking (engine/ollama/format.ts, reasoningSentBack).
      messages: toOpenAIMessages(request.messages, { sendBackReasoning: this.processManager?.preservesReasoning === true, sendPictures: this.seesPictures(request.model) }),
      stream,
    }

    if (request.max_tokens) body.max_tokens = request.max_tokens
    if (request.temperature !== undefined) body.temperature = request.temperature
    if (request.stop_sequences) body.stop = request.stop_sequences
    if (request.tools?.length) {
      body.tools = toOpenAITools(request.tools)
      body.tool_choice = request.tool_choice === 'required' && !this.toolChoiceUnsupported ? 'required' : 'auto'
      // Per call, not just once: the loop's own lines still say the call was
      // forced, and only this one knows the server refused it.
      if (request.tool_choice === 'required' && this.toolChoiceUnsupported) console.log(`[llama-cpp] tool_choice=required NOT SENT (this server refused it earlier this session) — sent auto`)
    }
    if (request.grammar) {
      body.grammar = request.grammar
      // Lazy grammar: sample unconstrained (reasoning, prose) until the
      // trigger appears, then enforce the grammar. Without this, the text
      // rule blocks <think>/</think> and the model EOSes at 0 tokens.
      // Trigger type 2 = PATTERN (WORD requires a preserved tokenizer token).
      body.grammar_lazy = true
      body.grammar_triggers = [{ type: 2, value: '<tool_call>' }]
    }
    if (request.system) {
      body.messages = [
        { role: 'system', content: request.system },
        ...(body.messages as unknown[]),
      ]
    }

    // Thinking. enabled: false is sent through the template's own switch (the
    // same one engine/bridge/sideQuery.ts uses). Changing it changes the
    // generation prompt, so it is sent only when asked, never by default.
    if (request.thinking?.enabled === false) {
      body.chat_template_kwargs = this.thinkingOffKwargs()
    }
    // A thinking cap (F270): llama-server ends the reasoning block of a
    // streamed completion on request, through the control endpoint, once the
    // streamed reasoning reaches the budget. The launch flag is the only
    // thing that bounds it otherwise. No cap, no new field.
    if (stream && request.thinking?.enabled === true && typeof request.thinking.budget_tokens === 'number' && request.thinking.budget_tokens >= 0) {
      body.reasoning_control = true
    }

    // Tier-1 uncertainty trace (Brain): on for interactive engines, off for
    // one-shots and unattended missions (config.uncertaintyTrace, decided in
    // bootstrapProvider): top-8 logprobs per token cost 114 -> 44 tok/s on the
    // patched server. Also skipped once the server has rejected the
    // combination (stock >=b9529 with tools+stream).
    if (stream && this.uncertaintyTrace && !this.logprobsUnsupported) {
      body.logprobs = true
      body.top_logprobs = 8
    }

    if (stream) {
      // Without this llama-server sends NO usage chunk at all, every turn's
      // TurnCost stays null, and the supervision-economics ledger records the
      // whole mission as unmeasured (verified against b9529: the final chunk
      // then carries usage AND the timings block — prompt_n/predicted_n/
      // cache_n — which parseTurnCost maps to source 'server-timings').
      body.stream_options = { include_usage: true }
    }

    // Per-request adapters loaded on CynCo's own server: this request names each at zero, so it is never adapted.
    const neutral = this.getBaseUrl() === this.primaryUrl ? this.neutralLora() : undefined
    if (neutral?.length) body.lora = neutral
    return body
  }
}
