/**
 * Core model-calling function for CynCo.
 *
 * Streams a completion from the Ollama provider and yields events
 * in the OpenAI-compatible streaming format:
 *   1. StreamEvent — wraps each SSE chunk
 *   2. AssistantMessage — assembled when generation completes
 */

import { randomUUID } from 'crypto'
import type { SystemPrompt, ThinkingConfig } from '../types.js'
import { applyCapabilityOverride, type Provider, type ModelCapabilities, type CompletionRequest } from '../provider.js'
import type { StreamEvent as LocalStreamEvent, ToolDefinition } from '../types.js'
import type { LocalCodeConfig } from '../config.js'
import { OllamaProvider } from '../ollama/client.js'
import { loadConfig as defaultLoadConfig } from '../config.js'
import { resolveCapabilities as defaultResolveCapabilities } from '../ollama/probe.js'
import { buildSimulatedToolPrompt } from '../ollama/simulated.js'
import { convertMessages, convertTools, buildSystemPrompt } from './messageConvert.js'
import type { ToolLike } from './messageConvert.js'
import { translateStream } from './streamTranslator.js'
import { filterTools } from './toolFilter.js'
import { repairToolCall, MALFORMED_KEY, isTruncatedJson } from './toolCallRepair.js'
import { cyncoHome } from '../paths.js'

// ─── Output Types ──────

type AssistantMessage = {
  type: 'assistant'
  uuid: string
  timestamp: string
  message: {
    id: string
    model: string
    role: 'assistant'
    stop_reason: string | null
    stop_sequence: string
    type: 'message'
    usage: {
      input_tokens: number
      output_tokens: number
      cache_creation_input_tokens: number
      cache_read_input_tokens: number
    }
    content: unknown[]
    container: null
    context_management: null
  }
  requestId: string | undefined
  [key: string]: unknown
}

type StreamEvent = {
  type: 'stream_event'
  event: unknown
  ttftMs?: number
}

type SystemAPIErrorMessage = {
  type: 'system'
  subtype: 'api_retry'
  [key: string]: unknown
}

type Options = {
  model: string
  [key: string]: unknown
}

// Internal message types
type Message = { type?: string; role?: string; content?: unknown[]; [key: string]: unknown }

// Tool type matching the upstream Tool interface shape
type ToolInput = {
  name: string
  description: string
  inputJSONSchema?: { type: 'object'; properties?: Record<string, unknown>; required?: string[] }
  [key: string]: unknown
}

// ─── Dependency Injection ───────────────────────────────────────

/** Default provider factory — creates OllamaProvider from env or default URL. */
function defaultGetProvider(): Provider {
  const baseUrl = process.env.LOCALCODE_BASE_URL ?? 'http://localhost:11434'
  return new OllamaProvider({ baseUrl })
}

export type CallModelDeps = {
  getProvider?: () => Provider
  loadConfig?: () => LocalCodeConfig
  resolveCapabilities?: (model: string) => ModelCapabilities
}

// ─── Retryable Error Detection ──────────────────────────────────

/**
 * Transport failures worth another attempt.
 *
 * TWO vocabularies, because an error taxonomy is a claim about a runtime and
 * this file used to make the claim about the wrong one. The E-prefixed names
 * are libuv/Node's. The bare CamelCase names are Bun's, which is what actually
 * executes here — measured, not inferred:
 *
 *   bun -e 'await fetch("http://127.0.0.1:59999/")'
 *   -> code "ConnectionRefused", message "Unable to connect. Is the computer
 *      able to access the url?"
 *
 * F22: with only the Node names present, that error matched nothing. Its code
 * is not ECONNREFUSED, and its message contains neither 'fetch failed' nor
 * 'Connection refused' — "ConnectionRefused" is one word, the old substring
 * test was for two. So the commonest transient failure this engine can suffer,
 * the inference server not answering, was classified as permanent. UI Wave 7h
 * run 2 lost 59 turns of committed-nothing work to exactly that.
 *
 * Nothing failed loudly when the runtime changed: the predicate simply began
 * answering "no" to everything and the retry path went unreachable.
 */
const RETRYABLE_ERROR_CODES = new Set([
  // Node / libuv
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  // Bun
  'ConnectionRefused',
  'ConnectionClosed',
  'ConnectionTimedOut',
  'FailedToOpenSocket',
  // A server CynCo does not run, or its proxy, answering busy or restarting (`busyCode`,
  // engine/providers/openaiCompat.ts). A refusal of any other status carries no code and is not retried.
  'HTTP_429',
  'HTTP_502',
  'HTTP_503',
  'HTTP_504',
])

/**
 * Message-level fallbacks, for the case where the code is absent entirely.
 * Deliberately narrow: widening this predicate too far converts a permanent
 * fault — a malformed grammar, an over-length context — into a retry loop that
 * looks like a hang, which is a worse failure than the one being fixed.
 */
const RETRYABLE_ERROR_MESSAGES = [
  'fetch failed',
  'Connection refused',
  'Unable to connect',
  'socket connection was closed',
]

/**
 * F51: the inference server is up, answering, and not ready yet.
 *
 * Everything above this line describes a connection that did not happen. A 503
 * is the opposite shape: the socket opens, the server replies, and the reply is
 * "not yet". `provider.ts` raises it as a plain `Error` with no `code`, and its
 * message contains none of the four substrings above — so both vocabularies
 * answer "no" and a load window reads as a permanent fault.
 *
 * Measured on Gilded Wave 10 (engine_20260801_f49b.log, lines 4367-4416). The
 * sequence was, in order:
 *
 *   llama-server exited with code 9      (mid prompt_save, a 2863 MiB checkpoint)
 *   transport failed (Unable to connect) — retry 1/4 in 2000ms   <- this worked
 *   restarting llama-server (1/3 in window)
 *   llama_server: loading model
 *   [loop] ERROR: llama-server HTTP 503: {"message":"Loading model", ...}
 *   ... 7.04s later ...  llama_server: model loaded / server is listening
 *
 * So the process supervisor recovered, the transport retry recovered, and the
 * session died anyway — in the two-second gap between them, on the one error
 * neither layer claimed. A supervisor whose restart is guaranteed to be killed
 * by the loop inside its own restart window can never recover anything.
 *
 * The BUDGET was already right and never got to run: the comment below sized it
 * against exactly this event, and 4+8+16 = 28s of patience remained when the
 * throw happened, against a 7.04s load. Three cold starts in the logs measure
 * 7.001s, 7.140s and 7.772s. Nothing here changes the budget; the defect was
 * entirely in the predicate.
 *
 * Narrow on purpose, per the warning above. 503 ALONE is not enough — a proxy
 * in front of a permanently dead upstream serves 503 forever, and retrying that
 * is the hang this file is trying not to cause. The status and a loading marker
 * together are a claim the server is making about itself: come back shortly.
 */
const LOADING_STATUS = 'HTTP 503'
const LOADING_MARKERS = ['Loading model', 'unavailable_error']

function isModelLoading(message: string): boolean {
  return message.includes(LOADING_STATUS) && LOADING_MARKERS.some(m => message.includes(m))
}

export function isRetryableError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const code = (err as any).code
  if (typeof code === 'string' && RETRYABLE_ERROR_CODES.has(code)) return true
  if (isModelLoading(err.message)) return true
  return RETRYABLE_ERROR_MESSAGES.some(m => err.message.includes(m))
}

/**
 * How many times to re-issue a request the transport refused, and how long to
 * wait between attempts.
 *
 * Sized against the thing being waited for: llama-server reloads a 16 GB model
 * in tens of seconds, so a retry budget that expires in two seconds would only
 * confirm the server is still down. Exponential from 2s gives 2+4+8+16 = 30s of
 * patience across four retries, which covers a restart without turning a truly
 * dead server into an unbounded spin — the give-up is what keeps this a fix
 * rather than a relocation of the 56-minute wait.
 */
/**
 * Thinking budget for a turn that has been stuck (three or more turns without
 * progress). The provider ends the reasoning block once this many tokens have
 * streamed (F270, see engine/llama/provider.ts). Exported so the test can name it.
 * Kept at 64 by the owner's decision of 2026-12-03 (decision sheet row 1,
 * docs/reviews/2026-11-30-unwired-code-decisions.md); the number is still to be
 * settled from the ledger's stuck-turn counts before and after.
 */
export const STUCK_THINKING_CAP = 64

const MAX_TRANSPORT_RETRIES = 4
const RETRY_BASE_DELAY_MS = 2000

// ─── Session Shutdown ──────────────────────────────────────────

let shutdownRegistered = false

function registerShutdownHook() {
  if (shutdownRegistered) return
  shutdownRegistered = true

  const gracefulShutdown = async () => {
    try {
      const { onSessionEnd } = await import('../memory/lifecycle.js')
      const os = await import('os')
      const path = await import('path')
      const crypto = await import('crypto')
      const projectHash = crypto.createHash('md5').update(process.cwd()).digest('hex').slice(0, 8)
      const baseDir = path.join(cyncoHome(), 'continuity', projectHash)
      await onSessionEnd(baseDir, process.cwd().split('/').pop() || 'unknown', {
        goal: 'Session ended normally',
        now: 'Clean shutdown',
        status: 'complete',
      })
    } catch {
      // Best effort
    }
  }

  process.on('SIGTERM', gracefulShutdown)
  process.on('SIGINT', gracefulShutdown)
  process.on('beforeExit', gracefulShutdown)
}

// ─── Main Function ──────────────────────────────────────────────

/** The transport-retry backoff, ended early by a Stop. */
function backoff(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>(resolve => {
    if (signal?.aborted) { resolve(); return }
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve() }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done)
  })
}

export async function* localCallModel({
  messages,
  systemPrompt,
  thinkingConfig,
  tools,
  signal,
  options,
  deps,
}: {
  messages: Message[]
  systemPrompt: SystemPrompt
  thinkingConfig: ThinkingConfig
  tools: readonly ToolInput[]
  signal: AbortSignal
  options: Options
  deps?: CallModelDeps
}): AsyncGenerator<StreamEvent | AssistantMessage | SystemAPIErrorMessage, void> {
  registerShutdownHook()

  // 1. Resolve dependencies
  const provider = (deps?.getProvider ?? defaultGetProvider)()
  const config = (deps?.loadConfig ?? defaultLoadConfig)()
  const resolveCaps = deps?.resolveCapabilities ?? defaultResolveCapabilities

  // 2. Resolve model
  const model = options.model || config.model
  if (!model) {
    throw new Error(
      'No model specified. Set LOCALCODE_MODEL environment variable or pass model in options.'
    )
  }

  // 3. Resolve capabilities
  const capabilities = applyCapabilityOverride(resolveCaps(model), provider.capabilityOverride?.(model))
  // Ollama override: force simulated tool use to bypass Ollama bugs
  // (Go struct serialization, stripped tool history, wrong template renderer)
  // unless LOCALCODE_NATIVE_TOOLS=true is explicitly set.
  const ollamaSimulatedOverride = provider.name === 'ollama'
    && capabilities.toolUse !== 'none'
    && process.env.LOCALCODE_NATIVE_TOOLS !== 'true'
  // llama-cpp default is NATIVE (P1.8): llama-server runs with --jinja and
  // handles tools/tool_calls natively. LOCALCODE_SIMULATED_TOOLS=true is the
  // kill switch back to prompt-engineered <tool_call> XML.
  const llamaSimulatedOverride = provider.name === 'llama-cpp'
    && capabilities.toolUse !== 'none'
    && process.env.LOCALCODE_SIMULATED_TOOLS === 'true'
  const simulatedToolUse = ollamaSimulatedOverride || llamaSimulatedOverride
    || capabilities.toolUse === 'simulated'
  const noToolUse = capabilities.toolUse === 'none'

  // 3b. Pre-turn context check
  const { checkContextBeforeTurn } = await import('../hooks/contextCheck.js')
  const contextCheck = await checkContextBeforeTurn(messages as any, config, provider.countTokens ? (text: string) => provider.countTokens!(text, signal) : undefined) // with the turn's signal: on a lazy engine the count waits for the model port too (F204)

  if (contextCheck.budget.status === 'exceeded') {
    yield {
      type: 'stream_event' as const,
      event: {
        type: 'context_budget_exceeded',
        utilization: contextCheck.budget.utilization,
        action: contextCheck.action,
      },
    }
  } else if (contextCheck.budget.status === 'warning') {
    yield {
      type: 'stream_event' as const,
      event: {
        type: 'context_budget_warning',
        utilization: contextCheck.budget.utilization,
        action: contextCheck.action,
      },
    }

    // Auto-externalize: build a content-rich handoff from the active contract
    // (passed/failed/pending assertions → done/failed/next_steps) so the next
    // session inherits real state, not a placeholder.
    try {
      const { onSessionEnd } = await import('../memory/lifecycle.js')
      const { globalContract } = await import('../tools/contract.js')
      const { handoffFromContract } = await import('../memory/handoff.js')
      const os = await import('os')
      const path = await import('path')
      const crypto = await import('crypto')
      const projectHash = crypto.createHash('md5').update(process.cwd()).digest('hex').slice(0, 8)
      const baseDir = path.join(cyncoHome(), 'continuity', projectHash)

      const handoff = globalContract.isActive()
        ? handoffFromContract(globalContract.snapshot(), {
            utilization: contextCheck.budget.utilization,
            model: config.model,
          })
        : {
            goal: 'Auto-externalized at ' + Math.round(contextCheck.budget.utilization * 100) + '% context',
            now: 'Context warning threshold reached',
            status: 'in_progress' as const,
            context_at_exit: contextCheck.budget.utilization,
          }

      await onSessionEnd(baseDir, process.cwd().split('/').pop() || 'unknown', handoff)
    } catch {
      // Externalization failed -- continue anyway
    }
  }

  // 4. Convert messages (serialize tool blocks to text in simulated mode)
  const convertedMessages = convertMessages(messages as any, { simulatedToolUse })

  // 5. Filter tools by profile scoping, then convert
  const scopedTools = filterTools(tools as readonly ToolInput[], config.tools)
  const toolLikes: ToolLike[] = scopedTools.map(t => ({
    name: t.name,
    description: t.description,
    inputJSONSchema: t.inputJSONSchema,
  }))
  const toolDefs: ToolDefinition[] = convertTools(toolLikes)

  // 6. Build system prompt
  let system = buildSystemPrompt(systemPrompt)

  // 7. Handle simulated tool use: prepend tool prompt to system
  if (simulatedToolUse && toolDefs.length > 0) {
    const simPrompt = buildSimulatedToolPrompt(toolDefs)
    system = simPrompt + '\n\n' + system
  }

  // 7b+7c. Session extras (handoff + recalled memories) — computed once per
  // conversation and re-appended byte-identically on every subsequent call so
  // the prompt prefix stays stable for llama.cpp checkpoint caching.
  let sessionContextForProtocol: any = null
  let recalledMemoriesForProtocol: any[] = []
  console.log(`[callModel] Step 7b/7c: session extras (messages=${messages.length})`)
  const { getSessionExtras } = await import('./sessionExtras.js')
  const firstUserMsg = messages.find(m => m.role === 'user')
  const conversationKey = firstUserMsg?.content?.map((b: any) => b.text || '').join(' ') ?? ''
  const extras = await getSessionExtras(conversationKey, messages.length <= 2, async () => {
    let out = ''
    // Handoff (previously step 7b)
    try {
      const { onSessionStart } = await import('../memory/lifecycle.js')
      const os = await import('os')
      const path = await import('path')
      const crypto = await import('crypto')
      const projectHash = crypto.createHash('md5').update(process.cwd()).digest('hex').slice(0, 8)
      const baseDir = path.join(cyncoHome(), 'continuity', projectHash)
      const state = await onSessionStart(baseDir, process.cwd().split('/').pop() || 'unknown')
      if (state.recentHandoffs.length > 0) {
        const lastHandoff = state.recentHandoffs[state.recentHandoffs.length - 1]
        const { formatHandoffForPrompt } = await import('../memory/handoff.js')
        out += `\n\n${formatHandoffForPrompt(lastHandoff.handoff)}`
        try {
          const { formatSessionContext } = await import('../bridge/memoryEvents.js')
          const fs = await import('fs')
          let handoffDate = new Date()
          try {
            const stat = fs.statSync(lastHandoff.path)
            handoffDate = stat.mtime
          } catch {}
          const highPriorityThreads = state.ledger.open_threads
            .filter(t => t.priority === 'high' || t.priority === 'medium')
            .slice(0, 5)
          sessionContextForProtocol = formatSessionContext(
            lastHandoff.handoff,
            highPriorityThreads,
            handoffDate,
          )
        } catch (e) { console.log(`[memory] session-context build failed: ${e instanceof Error ? e.message : String(e)}`) }
      }
    } catch (e) {
      console.log(`[memory] lifecycle unavailable: ${e instanceof Error ? e.message : String(e)}`)
    }
    // Recalled memories (previously step 7c)
    try {
      const { recallMemories, formatRecalledMemories } = await import('../memory/recall.js')
      const lastUserMsg = messages.filter(m => m.role === 'user').pop()
      const queryText = lastUserMsg?.content?.map((b: any) => b.text || '').join(' ') || ''
      if (queryText) {
        const memories = await recallMemories(queryText, 5)
        const section = formatRecalledMemories(memories)
        if (section) {
          out += '\n\n' + section
        }
        try {
          const { formatRecalledForProtocol } = await import('../bridge/memoryEvents.js')
          recalledMemoriesForProtocol = formatRecalledForProtocol(memories)
        } catch {}
      }
    } catch {
      // Memory system unavailable
    }
    return out
  })
  system += extras

  // Yield memory data for the conversation loop to emit as protocol events
  // This MUST happen BEFORE the provider.stream() call to satisfy ordering guarantee
  if (recalledMemoriesForProtocol.length > 0 || sessionContextForProtocol) {
    yield {
      type: 'stream_event' as const,
      event: {
        type: 'memory_data',
        memories: recalledMemoriesForProtocol,
        sessionContext: sessionContextForProtocol,
      },
    }
  }

  // 8. Build CompletionRequest
  // Temperature override: stuck >= 3 → force low temperature for tool accuracy
  const stuckTurns = (options as any).stuckTurns ?? 0
  let effectiveTemperature = config.temperature
  if (stuckTurns >= 3) {
    const toolTemp = process.env.LOCALCODE_TOOL_TEMPERATURE
    effectiveTemperature = toolTemp ? parseFloat(toolTemp) : 0.1
    console.log(`[callModel] Stuck ${stuckTurns} turns → temperature override to ${effectiveTemperature}`)
  }

  const request: CompletionRequest = {
    model,
    messages: convertedMessages,
    system,
    temperature: effectiveTemperature,
    // Bound a single turn. A runaway turn once reached 44k tokens and was ended
    // only by the server truncating at its context ceiling.
    max_tokens: config.maxOutputTokens,
    // The turn's abort signal rides with the request, so the provider's fetch
    // can be cancelled: Stop closes the connection and the server stops
    // generating, where it used to end the loop and leave the GPU working
    // (F201). Not part of the body any provider sends.
    signal,
  }

  // Include tools only for native tool use
  if (!noToolUse && !simulatedToolUse && toolDefs.length > 0) {
    request.tools = toolDefs
    // A caller that needs this call to end in a tool call (generative-UI
    // forcing, engine/genui/intent.ts) passes toolChoice 'required'. Only the
    // native path can honour it; simulated and no-tools calls ignore it.
    if ((options as any).toolChoice === 'required') request.tool_choice = 'required'
  }

  // Thinking. 'disabled' switches it off for this request (the provider sends
  // enable_thinking false). 'adaptive' leaves it on and the server's launch
  // budget bounds it, so no budget is sent. 'enabled' sends its own budget.
  // Until F270 only 'enabled' reached the request, and no caller passed it.
  if (thinkingConfig.type === 'disabled') {
    request.thinking = { enabled: false }
  } else {
    const configuredBudget = thinkingConfig.type === 'enabled' ? thinkingConfig.budgetTokens : undefined
    // Cap thinking when stuck: extended thinking degrades tool accuracy. A
    // base that is unbounded (adaptive, or a negative budget) takes the cap.
    const stuck = stuckTurns >= 3
    const budget = stuck
      ? (configuredBudget === undefined || configuredBudget < 0 ? STUCK_THINKING_CAP : Math.min(configuredBudget, STUCK_THINKING_CAP))
      : configuredBudget
    if (stuck) console.log(`[callModel] Stuck ${stuckTurns} turns → thinking budget capped at ${budget} tokens`)
    request.thinking = budget === undefined ? { enabled: true } : { enabled: true, budget_tokens: budget }
  }

  // Add GBNF grammar for constrained decoding on simulated tool use.
  // OPT-IN (default off): with a valid grammar, llama-server's peg-native
  // chat parser consumes the output into reasoning_content/tool_calls fields
  // that the stream translator doesn't read yet (engine sees 0 tokens), and
  // grammar+reasoning-budget can crash the server. Re-enable once the
  // translator handles server-side parsed output.
  if (simulatedToolUse && process.env.LOCALCODE_GRAMMAR_ENABLED === 'true') {
    try {
      const { generateGBNF } = await import('../decoding/grammarEmitter.js')
      const { ALL_TOOLS } = await import('../tools/registry.js')
      const activeTools = ALL_TOOLS.filter(t => toolDefs.some(td => td.name === t.name))
      const grammar = generateGBNF(activeTools)
      if (grammar && provider.name === 'llama-cpp') {
        request.grammar = grammar
      }
    } catch (e) {
      console.log(`[callModel] Grammar generation failed, continuing without: ${e}`)
    }
  }

  // 9. Stream from provider and translate
  // Say which tool MODE is in force, not just how many tools exist. An unknown
  // model family resolves to toolUse:'none', which sends no tools array at all
  // — and the old wording ("19 tools") reported the registry count either way,
  // so a whole run could go by producing prose while the log looked healthy.
  const toolMode = noToolUse
    ? (provider.capabilityOverride?.(model)?.toolUse === 'none'
      ? 'NO TOOLS SENT (the profile or descriptor says tool_use none)'
      : 'NO TOOLS SENT (model family unknown to the capability table)')
    : simulatedToolUse ? 'simulated' : 'native'
  const toolChoiceNote = (options as any).toolChoice === 'required'
    ? (request.tool_choice === 'required' ? ', tool_choice=required' : `, tool_choice=required NOT SENT (mode=${toolMode})`)
    : ''
  console.log(`[callModel] Streaming from provider with ${convertedMessages.length} messages, ${toolDefs.length} tools, mode=${toolMode}${toolChoiceNote}`)

  // Open the stream, retrying transport failures until something comes back or
  // the budget runs out.
  //
  // The retry lives HERE, around the first pull, and nowhere else. Two reasons.
  // First, `provider.stream()` is an async generator: calling it constructs the
  // generator and returns immediately, so a refused connection cannot throw at
  // the call — it throws on the first `.next()`. The try/catch that used to
  // wrap the call alone could therefore never fire for the failure it named.
  // Second, once a single event has been delivered the request is no longer
  // safely repeatable: re-issuing it would replay text the caller has already
  // consumed. Before the first event there is nothing to duplicate, and after
  // it a transport failure is a real interruption that must surface.
  const retryBaseMs = (options as any).retryBaseDelayMs ?? RETRY_BASE_DELAY_MS
  let iterator: AsyncIterator<any>
  let firstEvent: IteratorResult<any>
  // The provider's stream() holds a `request` activity (engine/power) in a
  // finally that only runs when its iterator is closed. We pull that iterator
  // by hand below, so a consumer that stops early (Stop on the phone, an abort)
  // returns THIS generator, not the provider's — unless the finally at the
  // bottom closes it. Wakefulness review, 2026-11-08.
  let openIterator: AsyncIterator<any> | null = null
  for (let attempt = 0; ; attempt++) {
    try {
      const it = translateStream(provider.stream(request), { simulatedToolUse, model })[Symbol.asyncIterator]()
      const first = await it.next()
      iterator = it
      openIterator = it
      firstEvent = first
      break
    } catch (err) {
      // A Stop is an end, not a transport failure: nothing to retry and
      // nothing to report. Asked of the signal, not of the error — an aborted
      // fetch throws a different shape on Bun, on undici, and mid-body.
      if (signal?.aborted) return
      if (!isRetryableError(err) || attempt >= MAX_TRANSPORT_RETRIES) throw err
      const message = err instanceof Error ? err.message : String(err)
      const delay = retryBaseMs * 2 ** attempt
      console.log(`[callModel] transport failed (${message}) — retry ${attempt + 1}/${MAX_TRANSPORT_RETRIES} in ${delay}ms`)
      // Emitted before the re-issue, not instead of it. As a consolation prize
      // for giving up, this event told the trajectory a retry had happened when
      // none had; ahead of a real attempt it is evidence that one did.
      yield {
        type: 'system' as const,
        subtype: 'api_retry' as const,
        message,
      }
      await backoff(delay, signal)
      if (signal?.aborted) return
    }
  }

  // 11. Process translated events
  let messageId = ''
  let messageModel = model
  let lastAssistantMessage: AssistantMessage | null = null
  const contentBlocks: unknown[] = []
  let currentBlock: Record<string, unknown> | null = null
  let ttftMs: number | undefined

  try {
    for (let step = firstEvent; !step.done; step = await iterator.next()) {
      const event = step.value
      // Wrap every event in a stream_event envelope
      const streamEvent: StreamEvent = {
        type: 'stream_event',
        event,
        ...(ttftMs === undefined && event.type === 'content_block_delta'
          ? { ttftMs: 0 }
          : {}),
      }
      yield streamEvent

      // Track time-to-first-token
      if (ttftMs === undefined && event.type === 'content_block_delta') {
        ttftMs = 0 // placeholder — real TTFT would be measured with performance.now()
      }

      // Process specific event types for AssistantMessage assembly
      switch (event.type) {
        case 'message_start': {
          messageId = event.message.id
          messageModel = event.message.model || model
          break
        }

        case 'content_block_start': {
          // Start tracking a new content block
          const block = event.content_block
          if (block.type === 'text') {
            currentBlock = { type: 'text', text: '' }
          } else if (block.type === 'tool_use') {
            currentBlock = {
              type: 'tool_use',
              id: (block as any).id ?? randomUUID(),
              name: (block as any).name ?? '',
              input: (block as any).input ?? {},
            }
          } else if (block.type === 'thinking') {
            currentBlock = {
              type: 'thinking',
              text: (block as any).text ?? '',
            }
          } else {
            currentBlock = { ...block }
          }
          break
        }

        case 'content_block_delta': {
          if (!currentBlock) break
          const delta = event.delta
          if (delta.type === 'text_delta' && currentBlock.type === 'text') {
            currentBlock.text = (currentBlock.text as string) + delta.text
          } else if (delta.type === 'input_json_delta' && currentBlock.type === 'tool_use') {
            // Accumulate JSON — for simplicity, try to parse at block stop
            const existing = (currentBlock as any)._partialJson ?? ''
            ;(currentBlock as any)._partialJson = existing + delta.partial_json
          } else if (delta.type === 'thinking_delta' && currentBlock.type === 'thinking') {
            currentBlock.text = (currentBlock.text as string) + delta.thinking
          }
          break
        }

        case 'content_block_stop': {
          if (currentBlock) {
            // Finalize tool_use block: parse accumulated JSON via the repair
            // ladder (P1.8). Unrepairable input is MARKED, never dropped —
            // conversationLoop turns the marker into an error-feedback retry.
            if (currentBlock.type === 'tool_use' && (currentBlock as any)._partialJson) {
              const raw = (currentBlock as any)._partialJson as string
              const result = repairToolCall(raw)
              if (result.ok) {
                currentBlock.input = result.input
                if (result.repaired) {
                  console.log(`[callModel] Repaired malformed JSON args for ${currentBlock.name}`)
                  yield {
                    type: 'stream_event' as const,
                    event: {
                      type: 'toolcall_transport',
                      stage: 'repaired',
                      toolId: currentBlock.id as string,
                      toolName: currentBlock.name as string,
                      // Cut off, not merely untidy (trailing comma, quotes):
                      // only this one means the call lost content.
                      truncated: isTruncatedJson(raw),
                      detail: `jsonrepair salvaged ${raw.length}-char args${isTruncatedJson(raw) ? ' (truncated)' : ''}`,
                    } as any,
                  }
                }
              } else {
                console.log(`[callModel] Unrepairable args for ${currentBlock.name}: ${result.error}`)
                currentBlock.input = { [MALFORMED_KEY]: true, raw: result.raw, error: result.error }
              }
              delete (currentBlock as any)._partialJson
            }

            contentBlocks.push({ ...currentBlock })
            currentBlock = null
          }

          // Assemble and yield AssistantMessage
          const assistantMsg: AssistantMessage = {
            type: 'assistant',
            uuid: randomUUID(),
            timestamp: new Date().toISOString(),
            message: {
              id: messageId,
              model: messageModel,
              role: 'assistant',
              stop_reason: null, // mutated later at message_delta
              stop_sequence: '',
              type: 'message',
              usage: {
                input_tokens: 0,
                output_tokens: 0,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 0,
              },
              content: [...contentBlocks],
              container: null,
              context_management: null,
            },
            requestId: undefined,
          }

          lastAssistantMessage = assistantMsg
          yield assistantMsg
          break
        }

        case 'message_delta': {
          // Mutate the last AssistantMessage in-place
          if (lastAssistantMessage) {
            // '' means "this chunk says nothing about how the turn ended" — the
            // usage-only chunk llama-server sends last. Don't let it erase a
            // real stop reason. See finding (n) in bridge/contextFloor.ts.
            const chunkStopReason = (event as any).delta.stop_reason
            if (chunkStopReason) lastAssistantMessage.message.stop_reason = chunkStopReason
            const usage = (event as any).usage
            if (usage) {
              if (usage.output_tokens !== undefined) {
                lastAssistantMessage.message.usage.output_tokens = usage.output_tokens
              }
              if (usage.input_tokens !== undefined) {
                lastAssistantMessage.message.usage.input_tokens = usage.input_tokens
              }
            }
          }
          break
        }

        default:
          break
      }
    }
  } catch (err) {
    // Stopped mid-stream: the provider's read rejected because its request was
    // cancelled. The consumer asked for that; it is not a cut and not an error.
    if (signal?.aborted) return
    if (isRetryableError(err)) {
      yield {
        type: 'system' as const,
        subtype: 'api_retry' as const,
        message: err instanceof Error ? err.message : String(err),
      }
      return
    }
    throw err
  } finally {
    if (openIterator?.return) {
      try {
        await openIterator.return(undefined)
      } catch (e) {
        console.log(`[callModel] provider stream close failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }
}
