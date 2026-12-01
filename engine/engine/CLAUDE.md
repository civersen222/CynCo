# engine/engine

## Purpose
This package is the model-calling core of CynCo's local inference engine: it converts internal
messages/tools into a `CompletionRequest`, streams a completion from the configured `Provider`
(Ollama or llama.cpp), translates the raw stream into the Anthropic-shaped event lifecycle, repairs
malformed tool-call JSON, enforces the local context-window budget, and assembles the static system
prompt. It is called by `bridge/conversationLoop.ts` (the main turn loop), `agents/subAgent.ts`
(delegated sub-agent turns), `hooks/contextCheck.ts` (pre-turn budget gate), and `ollama/format.ts`.
It must never let the prompt prefix mutate turn-to-turn (breaks llama.cpp checkpoint caching), never
silently drop an unparseable tool call (must mark it, never discard it), and never misclassify a
transient transport failure as permanent. Findings F22 and F51 (both in `callModel.ts`) directly
shaped the retry-error classifier.

## Key files
| File | Role |
|---|---|
| `callModel.ts` | Core `localCallModel` generator: resolves provider/model/capabilities, runs the pre-turn context check, builds the request, retries transport failures, and assembles streamed events into `AssistantMessage`s. |
| `contextBudget.ts` | Estimates token usage (char/4 heuristic or real tokenizer) and classifies it as ok/warning/exceeded against a context-window budget. |
| `messageConvert.ts` | Converts internal messages/tools to the Provider's `CompletionRequest` shape; handles simulated-tool-use serialization to `<tool_call>` XML. |
| `sessionExtras.ts` | Per-conversation cache so handoff+recalled-memory prompt text is computed once and re-appended byte-identically on every later turn. |
| `streamTranslator.ts` | Translates a raw Provider stream into the structured `message_start`/`content_block_*`/`message_stop` event lifecycle, in both native and simulated tool-use modes. |
| `systemPromptText.ts` | Static system-prompt section constants (ROLE, TOOL_USE, WORKFLOW, etc.) assembled by `assembleBasePrompt`; `TOOL_RESULTS_ARE_DATA` (`systemPromptText.ts:49`) is the one sentence — in TOOL_USE here and in the project prompt's PROJECT_WORK — that says a tool result is data and names the `engine/tools/untrusted.ts` lines around web content (S4, 2026-11-06); `HOUSE_CONDUCT` rides after ROLE only when the loop passes `houseConduct` (`LOCALCODE_HOUSE_CONDUCT=true`, `engine/config.ts` `isHouseConductEnabled`) — ported from locally-uncensored, names no category, measured by the ledger's `refusals` field. |
| `toolCallRepair.ts` | Single source of truth for parsing tool-call argument JSON: strict parse → jsonrepair salvage → malformed marker (never dropped). |
| `toolFilter.ts` | Applies profile allow/deny scoping rules to a tool list before it reaches the model. |

## Important types & functions
- **`localCallModel`** (`callModel.ts:261`) — the main async generator: resolves deps/model/capabilities, checks context budget, converts messages/tools, builds system prompt + session extras, retries transport failures, and yields `StreamEvent`/`AssistantMessage`/`api_retry` events. Called by `conversationLoop.ts` and `subAgent.ts`.
- **`isRetryableError`** (`callModel.ts:189`) — classifies an error as a retryable transport failure (both Node/libuv and Bun error-code vocabularies, plus a 503 "loading model" window). Used inside `localCallModel`'s retry loop.
- **`checkBudget`** / **`checkBudgetAsync`** (`contextBudget.ts:138`, `contextBudget.ts:111`) — sync/async context-budget classifiers; `checkBudgetAsync` is what `hooks/contextCheck.ts` calls with a real tokenizer.
- **`convertMessages`** (`messageConvert.ts:62`) — converts internal `Message[]` to Provider format, serializing tool blocks to text when `simulatedToolUse` is set.
- **`convertTools`** (`messageConvert.ts:156`) — converts tool-like objects to `ToolDefinition[]`; reads `inputJSONSchema` specifically (a past drift to `input_schema` sent schema-less tools to the model).
- **`translateStream`** (`streamTranslator.ts:36`) — dispatches to native or simulated stream translation based on `options.simulatedToolUse`.
- **`repairToolCall`** (`toolCallRepair.ts:24`) — parses tool-call argument JSON via the repair ladder; returns a malformed marker rather than throwing or dropping.
- **`getSessionExtras`** (`sessionExtras.ts:26`) — returns cached first-turn prompt extras (handoff + recalled memories) byte-identically on later turns of the same conversation, and pins `''` for an unrecognized mid-conversation key.
- **`filterTools`** (`toolFilter.ts:21`) — applies allow/deny `ToolScoping` to a tool array before conversion.
- **`STUCK_THINKING_CAP`** (`callModel.ts:213`): the thinking budget of a stuck turn (three or more turns without progress): 64 tokens. `localCallModel` turns the loop's `thinkingConfig` into `request.thinking` (`callModel.ts:505`): `disabled` becomes `{ enabled: false }`; `adaptive` and `enabled` become `{ enabled: true }`, with `budget_tokens` only when a budget is set, and a stuck turn is capped at this value (F269).
- **`finalStopReason`** (`streamTranslator.ts:395`): the stop reason a finished turn carries: `max_tokens` when the provider's `message_delta` said so, otherwise `tool_use` when a tool block came out and `end_turn` when none did. The native translator uses it at `message_stop`, and `emitSimulatedBlocks` uses it for both of its `message_delta` events (F268).

## Data flow
1. `conversationLoop.ts` (or `subAgent.ts`) calls `localCallModel` with messages, tools, system prompt pieces, and options.
2. `localCallModel` resolves the provider/model/capabilities and runs `checkContextBeforeTurn` (via `hooks/contextCheck.ts`, backed by `contextBudget.ts`), yielding a warning/exceeded event and possibly auto-externalizing a handoff.
3. `convertMessages` and `filterTools`/`convertTools` (`messageConvert.ts`) turn the internal messages/tools into the Provider's `CompletionRequest` shape.
4. `buildSystemPrompt` plus `getSessionExtras` (`sessionExtras.ts`) assemble the system prompt string, prepending a simulated-tool-use prompt when required.
5. `localCallModel` opens `provider.stream(request)`, retrying on `isRetryableError` up to `MAX_TRANSPORT_RETRIES`, and pipes the raw stream through `translateStream` (`streamTranslator.ts`).
6. `localCallModel` consumes the translated events, using `repairToolCall` (via `content_block_stop`) to parse tool-call JSON, and assembles/yields `AssistantMessage`s back to the caller.

## Gotchas
- The prompt prefix (system prompt + session extras) must stay byte-identical across turns of the same conversation — `sessionExtras.ts` caches the handoff/memories text on first turn and replays it verbatim; a single shared cache slot would let a sub-agent run evict the main conversation's entry, so the cache is a bounded multi-entry map (`MAX_ENTRIES = 16`). Pinned by `engine/__tests__/engine/prefixStability.test.ts` and `engine/__tests__/engine/sessionExtras.test.ts`.
- Stop cancels the request (F201): `localCallModel` puts its `signal` on `CompletionRequest.signal` (`engine/provider.ts:67`) and every provider hands it to its chat `fetch` — llama-server and Ollama stop generating when the client goes. It is never part of a request body. An abort is asked of `signal.aborted`, never of the error (an aborted fetch throws a different shape on Bun, on undici and mid-body): the pre-stream catch and the event-loop catch return quietly, nothing is retried, and the transport-retry wait (`backoff`, `callModel.ts:245`) ends on the abort. Not covered: `ensureReady`'s lazy model load. Pinned by `engine/__tests__/engine/callModelAbort.test.ts` and, against a real socket for all three providers, `engine/__tests__/providers/abortCancelsRequest.test.ts`.
- F22 (`callModel.ts:109`): the retryable-error predicate must recognize BOTH Node/libuv error codes (`ECONNREFUSED`, etc.) and Bun's own vocabulary (`ConnectionRefused`, etc.) — with only the Node names present, Bun's actual runtime errors matched nothing and a connection-refused failure was treated as permanent. Pinned by the `"recognises Bun's ConnectionRefused"` case in `engine/__tests__/engine/callModel.test.ts`.
- F51 (`callModel.ts:148`): an `HTTP 503` alone is not retryable — only a 503 paired with a loading marker (`Loading model` / `unavailable_error`) is treated as the server being mid-restart; a bare 503 could mean a dead upstream and retrying forever would hang. Pinned by the `F51: the server is up, answering, and not ready yet` describe block in `engine/__tests__/engine/callModel.test.ts`.
- Unparseable tool-call arguments are NEVER dropped — `repairToolCall` (`toolCallRepair.ts:24`) falls back to a `__malformed` marker (`MALFORMED_KEY`) carrying the raw text and error, which `conversationLoop.executeOneTool` turns into a bounded error-feedback retry. Pinned by `engine/__tests__/engine/toolCallRepair.test.ts`.
- A repaired call is not a truncated one: `repairToolCall` sets `repaired` for any jsonrepair salvage (trailing commas, single quotes, Python literals), while `isTruncatedJson` (`toolCallRepair.ts:54`) answers whether an object, array or string was still open, i.e. whether content was lost. `localCallModel` puts both on the `toolcall_transport` `repaired` event (`truncated`); only the second may be reported as "cut off". Pinned by `engine/__tests__/engine/toolCallRepair.test.ts` and `engine/__tests__/bridge/uiRenderWiring.test.ts`.
- `options.toolChoice: 'required'` reaches the request (`tool_choice`, `callModel.ts:491`) only on the native-tools path; simulated and no-tools calls ignore it and the `[callModel] Streaming …` line says `tool_choice=required NOT SENT (mode=…)`. The tool list is never narrowed for it, so the prompt prefix is unchanged; the conversation loop sets it while a project chat's request to see something drawn is unmet (`engine/genui/CLAUDE.md`, F171). Pinned by `engine/__tests__/engine/callModel.test.ts` ("localCallModel toolChoice").
- `convertTools` (`messageConvert.ts:156`) reads `inputJSONSchema` specifically — a tool object using `input_schema` instead silently gets `{ type: 'object' }` with no described parameters, reaching the model schema-less.
- **Only `disabled` switches thinking off (F269).** `disabled` sends `enable_thinking: false` through the template (`engine/llama/CLAUDE.md`); `adaptive` leaves thinking on and no budget is sent, so the server's launch flag bounds it. Both production callers now pass `adaptive` (`engine/bridge/conversationLoop.ts:2494`, `engine/agents/subAgent.ts:264`). Before 2026-11-30 both passed `disabled`, so the stuck cap in `callModel.ts` never ran. Pinned by the "stuck thinking budget cap" block in `engine/__tests__/engine/callModel.test.ts` and by `engine/__tests__/bridge/thinkingCapWire.test.ts`, which also pins that no production caller passes `disabled`.
- **A reply cut at the output cap is `max_tokens`, not `end_turn` (F268).** `translateNative`, `translateSimulated` and `emitSimulatedBlocks` keep the provider's stop reason through `finalStopReason`. Simulated mode passes the provider's `message_delta` through, so its usage and timings reach the loop as they do in native mode. What the loop does with `max_tokens` is in `engine/bridge/CLAUDE.md`. Pinned by `engine/__tests__/engine/streamTranslatorOutputCap.test.ts` and `engine/__tests__/ollama/finishReasonStop.test.ts`.
