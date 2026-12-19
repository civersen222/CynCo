# CynCo Technical Manual

> Engineering reference for the CynCo (LocalCode) engine and runtime. This manual
> describes the system as it exists in the current codebase. For end-user
> instructions see [USER_GUIDE.md](./USER_GUIDE.md); for performance data see
> [BENCHMARKS.md](./BENCHMARKS.md); for tuning see [MAXIMIZING.md](./MAXIMIZING.md).

---

## 1. What CynCo Is

**CynCo** (the root package is `cynco`; the older name *LocalCode* lives on in the
TUI's package, `localcode-tui`, and in the `LOCALCODE_*` settings) is an AI coding
assistant, in a terminal and in a browser, that runs against **local LLMs**. It
offers the same surface as a cloud coding agent (file editing, shell execution,
code search, git, sub-agents) while sending every token to a model you host
yourself, via [Ollama](https://ollama.com) or
[llama.cpp](https://github.com/ggml-org/llama.cpp), or to an OpenAI-compatible
server you name (`openai-compat`, §4). Beyond the model, the web tools
(`WebSearch`, `WebFetch`) are what reaches outside the machine.

The project is named for **Project Cybersyn** (Chile, 1971–73) and is built on
Stafford Beer's **Viable System Model (VSM)**. The VSM is not branding: a live
cybernetic governance layer (Systems 1–5) observes and steers every turn of the
agent loop. See §5.

**Design goals:**
- **Local-first.** Inference runs on your own hardware by default, and no API key
  is needed (`openai-compat` takes an optional one, for a server elsewhere).
- **Falsifiable governance.** The core of the VSM layer can be switched off for an
  engine run (`_ABLATION_VSM_DISABLED=1`, read once at start) so its effect is
  measurable, not assumed. §5.3 says what the switch does not reach.
- **Self-improving.** Decisions are logged as training data so the S5 policy
  model can be fine-tuned from real governance traces. None has been trained yet
  (README → "Training data and fine-tuned models").

---

## 2. Two-Process Architecture

At its core CynCo is two cooperating processes connected by a WebSocket. Around
them stand the browser dashboard (a client of the engine in its own right: chat,
approvals, projects, missions), the model server, the embedding server and the
liveness daemon; `AGENTS.md` has the map of every subsystem and its document.

```
┌─────────────────────────────────┐     WebSocket       ┌──────────────────────┐
│  TypeScript Engine              │◄───────────────────►│  Python TUI          │
│  (Bun runtime)                  │   port 9160 (def.)  │  (Textual framework) │
│                                 │                     │                      │
│  engine/main.ts (entry)         │  ──── Protocol ──── │  tui/localcode_tui/  │
│  engine/bridge/server.ts        │  stream.token       │    app.py, bridge.py │
│  engine/bridge/                 │  tool.start/complete│    screens/          │
│    conversationLoop.ts          │  approval.request   │    widgets/          │
│  engine/engine/callModel.ts     │  governance.alert   │                      │
│  engine/ollama/client.ts        │  user.message       │                      │
│       ↓ HTTP                    │  /slash commands    │                      │
│  Ollama / llama-server          │                     │                      │
└─────────────────────────────────┘                     └──────────────────────┘
```

- **Engine** (`engine/`, TypeScript on Bun): owns the agent loop, model calls,
  tool execution, governance, memory, and indexing. Can run headless.
- **TUI** (`tui/`, Python + Textual): renders chat, sidebar, approvals, and
  guided/vibe screens. It is a thin client — all intelligence lives in the engine.
- **Bridge**: a Bun WebSocket server (`engine/bridge/server.ts`) on
  `127.0.0.1:9160` by default. Binds to `LOCALCODE_BRIDGE_HOST`. It takes one
  client, wants the local token, and refuses any request that carries an
  `Origin` header, so no browser page can speak to it. An engine on the default
  port with the default home keeps to 9160: when the port is held it asks again
  for ten seconds and then exits with the reason (F236). Only a second engine,
  on another port or home, walks to the next port or the one after. A browser
  **dashboard** is served on `port + 1` (default 9161), bound to
  `LOCALCODE_DASHBOARD_HOST` (README → Phone access for the phone listener).

The protocol is defined twice in parallel and must stay in sync:
`engine/bridge/protocol.ts` (TypeScript) and `tui/localcode_tui/protocol.py`
(Python). Events flow engine→TUI (`stream.token`, `tool.start`, `tool.complete`,
`approval.request`, `governance.alert`, `session.ready`, …) and commands flow
TUI→engine (`user.message`, `abort`, `approval.response`, `/slash` commands,
`config.*`, `vibe.*`, …).

---

## 3. Engine Startup (`engine/main.ts`)

On launch the engine:

1. **Ensures ripgrep is on PATH** (Windows) for the Grep tool.
2. **Loads config** via `loadConfig()` — environment variables over a YAML
   profile (`LOCALCODE_PROFILE`, or `default` when it names none). See
   [§10](#10-configuration).
3. **Initializes a provider** (§4): llama-cpp (spawns/manages a `llama-server`
   process) or Ollama / OpenAI-compatible HTTP endpoint. The context length is
   the profile's `context_length` or `LOCALCODE_CONTEXT_LENGTH`; with neither,
   llama-cpp uses 131,072, Ollama is asked what the loaded model runs at
   (32,768 otherwise), and `openai-compat` reads the server's own figure.
4. **Dispatches one-shot modes** if a CLI flag is present (and then exits):
   - `--run-task <file.json>` — execute a single mission headless.
   - `--export-training <out.jsonl>` — dump S5 decision history as JSONL.
   - `--run-ablation <cases.json>` — A/B governed vs ungoverned (see BENCHMARKS).
5. **Discovers language servers** (TypeScript, Python, SQL, Rust, Go, C) for
   context.
6. **Builds the S5 orchestrator** (rule-based by default; a model if
   `LOCALCODE_S5_MODEL` is set, and none has been trained) and the decision
   journal.
7. **Starts the WebSocket bridge** (default port 9160), builds the conversation
   loop, and starts the **dashboard** HTTP server (port+1).
8. **Runs a health check**, emits `session.ready`, and **auto-indexes** the
   project for semantic search if the index is stale.

Signal handlers (SIGTERM/SIGINT) close the open trajectory, record the session
outcome, flush the governance predictions, write the audit log, close the
indexes and stop what the engine started (llama-server, the sidecars) before
exit. Nothing is back-filled at shutdown: a task is labelled when it ends.

### CLI flags & key environment variables

| Flag / Var | Purpose |
|---|---|
| `--run-task <file>` | One-shot mission from a JSON task file |
| `--export-training <path>` | Export the S5 journal (`~/.cynco/training/s5-decisions.jsonl`), joined to session outcomes from `governance.db` and filtered to viable sessions → JSONL |
| `--run-ablation <path>` | Governed vs ungoverned A/B over a case file |
| `LOCALCODE_MODEL` | Model name (e.g. `qwen3.8:27b`, `gemma4:31b`). Not required: the profile names one, and the shipped `default` profile names `qwen3.8:27b` |
| `LOCALCODE_PROVIDER` | `ollama`, `llama-cpp` or `openai-compat` (a server CynCo does not run: README, "Other servers"); any other name is refused at start. The shipped profile says `ollama`; with no profile value the built-in is `llama-cpp` |
| `LOCALCODE_BASE_URL` | Backend URL (default `http://localhost:11434`) |
| `LOCALCODE_WS_PORT` | Bridge port (default 9160) |
| `LOCALCODE_BRIDGE_HOST` | Bridge bind host (default `127.0.0.1`) |
| `LOCALCODE_DASHBOARD_HOST` | Dashboard bind host(s) (default `127.0.0.1`) — see README → Phone access |
| `LOCALCODE_DASHBOARD_PROXY_PORT` | Unset by default. A loopback port for `tailscale serve` to forward the HTTPS name to; every client on it must be a paired device — see README → Phone access → HTTPS |
| `LOCALCODE_DASHBOARD_WAKE_URL` | Unset by default. The doorman's https wake address (`https://doorman.<tailnet>.ts.net/wake?target=main`): the phone app knocks there when the PC does not answer — see README → Phone access → Waking the PC from the phone |
| `LOCALCODE_CONTEXT_LENGTH` | Override context window (tokens); it beats a profile's `context_length` |
| `LOCALCODE_PROFILE` | YAML profile name (`default` when unset) |
| `LOCALCODE_S5_MODEL` | A fine-tuned S5 model (else rule-based; none has been trained) |
| `_ABLATION_VSM_DISABLED` | `1` switches off the core of the VSM layer for this engine run (for ablation; §5.3 says what stays on) |
| `LOCALCODE_REFLEXION` | `0` disables error-correction feedback notes |
| `LOCALCODE_HYBRID_SEARCH` | `0` disables BM25+vector fusion: vector results alone, and keyword search when there are none |
| `LOCALCODE_REPO_MAP` | Default-on: injects a PageRank repo map on the first user turn (capped to ~2k tokens). Set `0` to disable |

These are the ones this manual talks about. Every variable the engine reads, with
its default and its profile key, is in README → Configuration, whose inventory is
generated from the read sites.

---

## 4. Model Backend

The provider abstraction lives in `engine/provider.ts` (interface);
`engine/bootstrapProvider.ts` selects and starts the provider the configuration
names, and `engine/providers/factory.ts` constructs one by name. A provider
exposes `listModels`, `probeCapabilities`, `complete`, `stream`, and
`healthCheck`.

| Provider | Implementation | Endpoint |
|---|---|---|
| `ollama` | `OllamaProvider` (`engine/ollama/client.ts`) | `POST /v1/chat/completions` (Ollama's OpenAI-compatible route, streaming) |
| `llama-cpp` | `LlamaCppProvider` (`engine/llama/provider.ts`) | `POST /v1/chat/completions` on a `llama-server` CynCo starts and manages (`engine/llama/CLAUDE.md`) |
| `openai-compat` | `OpenAICompatProvider` (`engine/providers/openaiCompat.ts`) | `POST <base>/chat/completions` on a server CynCo does not run, with an optional key (`engine/providers/CLAUDE.md`) |

**Capabilities** (`engine/ollama/probe.ts`) come from a table that maps a model
family to what it can do (tool use: `native`/`simulated`/`none`; thinking; vision;
context window); under llama-cpp a model's `model.yaml` and a profile's
`capabilities` stand above the table. Nothing is probed at run time. The **tier**
derives from tool-use capability:

- `native` tool use → **advanced**
- `simulated` → **standard**
- `none` → **basic**

Models without native tool support use **simulated** tool calling: the engine
parses tool calls out of the model's text rather than a structured API field.
Under Ollama every tool-capable model is run this way unless
`LOCALCODE_NATIVE_TOOLS=true`; llama-cpp is native unless
`LOCALCODE_SIMULATED_TOOLS=true` (`engine/engine/callModel.ts`). The shipped
profile runs `qwen3.8:27b`; which model serves what is in README → Models.

---

## 5. The VSM Governance Layer

The governance layer is the architectural heart of CynCo. It implements Beer's
Viable System Model as a live controller wrapped around the agent loop, in
`engine/vsm/cyberneticsGovernance.ts` (the `CyberneticsGovernance` class). It is
**not only advisory** — it can restrict tools, inject signals, lower temperature,
and trip a kill switch. S5's decisions are the part that has to earn it: a
decision is applied only when its rules have earned authority, and is recorded
and shown otherwise (`engine/s5/ruleAuthority.ts`; README → "Governance (VSM
S1–S5)" says which rules can act today).

### 5.1 The five systems

| System | Role | Where it lives |
|---|---|---|
| **S1** Operations | The tool executions themselves | `classifyParallelBatches` and `executeOneTool` in the loop; `ToolExecutor` |
| **S2** Coordination | Anti-oscillation, scheduling, GPU queue | `S2Coordinator`, `advisorRouter` (S2) |
| **S3** Operations mgmt | Resource allocation: which tools, when to compact | `ToolGating`, `ContextCompressor`, `TestDrivenGovernor` |
| **S3\*** Audit | Quality spot-checks, catch confident errors | `advisorRouter` (S3*), `reflexionFeedback` |
| **S4** Intelligence | Environment scanning, task classification | `S4Reflector`, `advisorRouter` (S4) |
| **S5** Policy | Identity, expertise, the final decision | `S5Orchestrator`, `IdentityGuard` |

### 5.2 Sub-components

These modules were each individually wired into the live loop (see the Phase 2
PR) and are exercised every turn unless a flag gates them:

- **`interventionTracker.ts`** — records each intervention (nudge, temperature
  drop, contract, tool restriction) and whether it *succeeded* (defined as the
  turn ending un-stuck), and feeds `/governance report`. One intervention reads
  its own rate back before it fires again: the grounding gate
  (`shouldIntervene('grounding')` in the loop). The others are recorded only.
- **`toolGating.ts`** — `ToolGating` tracks per-tool repetition; after a
  consecutive-use threshold it restricts the offending tool (never restricting
  `Bash`/`Glob`/`Grep`/`Ls`). The pure helper `applyToolGate(tools, restricted)`
  is the final deterministic gate applied to the per-iteration tool list, and it
  refuses to empty the list.
- **`testDrivenGov.ts`** — `TestDrivenGovernor` counts consecutive edits; after
  the threshold the pure helper `shouldNudgeTests(gov, {flagOn, workflowActive})`
  emits a **soft** "run your tests" nudge. Opt-in via `LOCALCODE_TDD_GOV=1`,
  suppressed while a formal workflow owns the test phase.
- **`reflexionFeedback.ts`** — `withReflexion(tool, isError, output, truncated)`
  appends an error-specific self-correction note to a failed tool result
  (e.g. "Edit string not found — re-Read the file first"). Always on unless
  `LOCALCODE_REFLEXION=0`.
- **`advisorRouter.ts`** (in `engine/agents/`, not `engine/vsm/`) — fires the
  relevant VSM advisors (S2–S5) as separate model inferences and appends their
  guidance to the conversation as a user message. Opt-in via
  `LOCALCODE_ADVISORS=1`. `runAdvisors(state, askModel)` is the pure
  orchestrator.
- **`predictionTracker.ts`** — tracks eight falsifiable hypotheses (H1–H8) about
  whether interventions actually change behavior, with Wilson-score confidence
  intervals. See BENCHMARKS §6 for its current (limited) reliability.

### 5.3 The ablation switch

The constructor reads the kill switch once:

```ts
this._ablated = process.env._ABLATION_VSM_DISABLED === '1'
```

When ablated, four methods of `CyberneticsGovernance` return early: the
per-tool-result hook after its basic counts, the end-of-turn hook after its
measurements, the kill switch, and the thinking cap's decision. Everything else
runs in both conditions. Traced on 2026-12-19, at the point where each thing
reaches the model or an action:

| | Governed | Ungoverned | Switch of its own |
|---|---|---|---|
| **The stuck count** rises on repetition | yes | stays 0 for the whole run | |
| the "you are repeating" message (3 and up), "STOP" (10, 15), the halt at 15 | yes | never | |
| the tool gate's stuck half (2 and up); another temperature and reasoning cut to 64 tokens (3 and up); S5 asked again (5 and up) | yes | never | |
| **Kill switch** on failures in a row | yes | never | |
| **Thinking cap** decided per call | yes, with llama.cpp | launch budget alone | `LOCALCODE_THINKING_CAP` |
| **Temperature** moved by the variety of the last ten tool calls | yes | **yes** | `LOCALCODE_VARIETY_CONTROL=false` |
| **S5's decision** before each message | yes | **yes**, on a report whose governance part never moves | `LOCALCODE_S5_ENFORCE=false`, and the rule verdicts |
| **Nudges**: "call a tool now" after prose, the contract made from the message and its rounds, the summary, budget and commit notices | yes | **yes** | |
| **Read-loop gate**, grounding gate, commit scope, the tool gate's overuse half, tools withheld by trust score | yes | **yes** | |
| **S4 reflection** (every tenth call on llama.cpp), reflexion notes | yes | **yes** | `LOCALCODE_REFLEXION=0` for the notes |
| Variety, fingerprints, novelty, progress, task error, regulator fidelity, channel loads | measured | measured | |
| Homeostat, feedback control, drift, predictions, the measurements table | measured | not measured | |

So the flag isolates **stuck detection with everything hung on it, the kill
switch and the thinking cap**, and not "the governance layer". A run that never
repeats itself three times and never fails five times in a row differs between
the conditions in the thinking cap and, from its second message on, in what S5
reads (drift, the S3/S4 balance and the tool mode move only when governed). What
fires in a run is in its log
(`[vsm]`, `[governance]`, `[thinking-cap]`); a comparison that does not say how
often the two differed says nothing about governance.

Both harnesses that flip the flag (`--run-ablation`, `benchmark/true/`) give each
run an empty CynCo home with the owner's rule verdicts, a state folder, no
contract, the default parameters and no count of reads without the code index
(`freshStart`, `engine/ablation.ts`). Until
2026-12-19 they did not: an unfinished contract of one run was still open in the
next, the arms shared the owner's home, and `benchmark/true/` ran all governed
runs of a task first. An empty home has no evolved strategy, trust scores,
learnings, skills or custom instructions, so neither condition is quite the
owner's engine. Left between runs of one process: pages WebFetch keeps, a program
a run left running, what is known of an embedding server that is down, the model
server's prompt cache (it changes times, so the order alternates), and the
sampler, which is not seeded.

---

## 6. The Conversation Loop (`engine/bridge/conversationLoop.ts`)

`ConversationLoop` is the core agentic loop. The high-level flow of a user turn:

1. **Ingest** the user message; append to history and the JSONL session journal.
2. **Context preparation**: compaction check (compress if over threshold),
   optional read-only **scout** dispatch (S2, capped), **CodeIndex** semantic
   search injection, optional **repo map** injection, `.cynco-state.md` and prior
   **learnings** injection, first-message project audit, custom `system.md`
   instructions, governance stuck-signal injection, active contract context, and
   any workflow system-prompt override.
3. **Governance before the model call**, which shapes what the model is offered
   and sent:
   - **S5** `S5Orchestrator.makeDecision`, once per user message, may restrict
     tools or change the context action when its decision is enforced (§5); the
     priority it sets is logged and acted on by nothing.
   - **S3** `shouldNudgeTests` may inject a TDD nudge.
   - **S4** `runAdvisors` may inject advisor guidance.
   - **S3** `applyToolGate` restricts a tool the model keeps repeating.
4. **Call the model** (streaming). Collect streamed tokens and tool calls.
5. **Execute tools**: **S1** groups the calls (parallel reads, sequential
   writes); then for each call — the read-loop gate and the other refusal
   checks, request approval (unless auto-approve), execute, truncate output per
   `TOOL_OUTPUT_LIMITS`, apply `withReflexion` on error, record success/latency,
   run the post-execution governance hook, and emit `tool.start` and
   `tool.complete` (there is no progress event).
6. **Feed results** back into context and **loop** until the model stops or an
   abort is signalled.

Key methods: `handleUserMessage`, `runModelLoop` (which calls the model through
`localCallModel`, `engine/engine/callModel.ts`), `executeOneTool`,
`getGovernance`, `getMessages`, `buildHandoff`, `resume`, `setCwd`,
`startWorkflow`; `engine/bridge/CLAUDE.md` pins each to its line. The S5 decision orchestrator lives in `engine/s5/orchestrator.ts`
(`RuleBasedS5` default, `ModelS5` when `LOCALCODE_S5_MODEL` names a model). It writes each
decision's measured outcome to the decision journal; it keeps no rule weights
(README, "Governance (VSM S1–S5)").

---

## 7. Tools (`engine/tools/`)

`ALL_TOOLS` (`engine/tools/registry.ts`) contains **35 tools**. The list, and
which are offered every turn (20 core) and which are loaded on demand (15
extended, through `load_tools` or a skill), is in README → "Tools (35
built-in)"; `engine/tools/CLAUDE.md` has each implementation. Each tool has an
approval tier:

- `approval` (the user must confirm): the eight that change files or run
  commands, which are Write, Edit, MultiEdit, ApplyPatch, ReplaceFunction,
  NotebookEdit, Bash and Git. Git is one tier for every subcommand, a
  `git status` included.
- `auto` (no prompt): the other 27. Most only read (Read, Glob, Grep, Ls,
  CodeIndex, ImageView, the web tools). Some write all the same, inside a
  bound of their own: `SaveArtifact` and `AddToKnowledge` in a project's
  folder, `IndexResearch` into the code index, `SaveLearning` into the
  learnings store, `MakeModel` under a project's `models/`. `SubAgent`,
  `CollectAgent` and the four contract tools are `auto` too.

The gate reads the tier and nothing else (`shouldAutoApprove`,
`engine/tools/approvalGate.ts`); approve-all answers every card with yes, except
for a download and a file that holds secrets, which it refuses.

`ToolExecutor` (`engine/tools/executor.ts`) dispatches calls through the approval
gate, enforces output limits, and records outcomes for governance.
`ToolScorer` (`engine/tools/toolScorer.ts`) persists per-tool success rates to
`~/.cynco/tool-scores.json`.

---

## 8. Supporting Subsystems

- **Memory / continuity** (`engine/memory/`): `lifecycle.ts` loads prior handoffs
  and a project ledger at session start and writes a handoff (goal, files
  modified, and a status: in progress, complete, blocked or abandoned) at
  session end, under
  `~/.cynco/continuity/<project_hash>/`. Recent learnings are injected per turn.
- **Code index** (`engine/index/`): SQLite store of tree-sitter chunks +
  embeddings, asked of an embedding server in whichever dialect it answers
  (Ollama's `/api/embed` or the OpenAI-shaped `/v1/embeddings`). Query uses
  **Reciprocal Rank Fusion** of vector and BM25 results
  (`LOCALCODE_HYBRID_SEARCH`, default on). `repoMapBuilder.ts` (`buildRepoGraph`,
  `formatRepoMap`) computes an import-graph PageRank for the repo map, which is
  on by default and injected on the first user turn (`LOCALCODE_REPO_MAP=0`
  switches it off).
- **Vibe loop** (`engine/vibe/`): `VibeLoopEngine` is a state machine
  (`understand` → `teachback` → `build` → `report` → `next`, with `escalation`
  beside them) that asks one clarifying question per turn, tracks confidence,
  has the user confirm a plain-language account of what will be built before the
  build opens, then builds autonomously and reports in plain language. This is
  CynCo's guided mode for non-engineers.
- **Context compression** (`engine/context/`): `ContextCompressor` summarizes the
  oldest messages via a side-query. Two triggers: before a turn, when the
  estimate is over the profile's warning threshold (0.4 of the window by
  default), and inside the loop at a fixed 0.75. `/compact` runs the same
  compaction on request (`engine/context/CLAUDE.md`).
- **Agents** (`engine/agents/`): `SubAgent` isolated loops with personas, each
  on the read-only tool set; `S2Coordinator` reads GPU utilization and manages
  the agent queue. What a sub-agent can and cannot do, and what that GPU
  reading is worth off Ollama: README → Sub-Agents.
- **Decision records** — three different things, easy to confuse:
  `engine/decisions/logger.ts` writes per-turn telemetry to
  `~/.cynco/decisions/YYYY-MM-DD.jsonl` (tools called, latency, tokens);
  `engine/training/decisionJournal.ts` writes the VSM training journal to
  `~/.cynco/training/s{1-5}-decisions.jsonl` and is what `--export-training`
  reads; `DecisionLogEntry` in `engine/s5/types.ts` is neither — it is an
  in-memory list the S5 orchestrator keeps so `/s5` can print recent decisions,
  and it is never written to disk.
- **Profiles** (`engine/profiles/`): YAML profile loading with inheritance from
  `~/.cynco/profiles/` (and project-local `.cynco/profiles/`, higher priority),
  and last from the profiles that ship with the engine
  (`engine/profiles/templates/`), so a fresh clone resolves a model.
- **Workflows** (`engine/workflows/`): phase-based structured tasks
  (`/tdd`, `/debug`, `/review`, `/plan`, `/brainstorm`, `/critique`, `/research`)
  that constrain the tool set per phase.
- **The Brain** (`engine/brain/`): dashboard tab exposing model cognition.
  Thinking tokens are persisted per turn (`conversationLoop.ts` finalizeTurn) and
  per-token entropy is computed from top-8 logprobs (default-on in an
  interactive session; off in a one-shot and an unattended mission unless
  `LOCALCODE_ENTROPY_TRACE=1`). With setup, a J-lens sidecar (`jlens/`, port
  9163, started only with `LOCALCODE_JLENS=on`) plus a patched llama-server
  activation tap add a live concept workspace; `activationsConsumer.ts`
  detects the tier (`live` / `record-only` / `entropy-only`) at startup and
  looks again every ten seconds. See README "The Brain".

What this manual does not describe, each with the document that does:

- **Containment of unattended runs** (the sandbox, the path check before every
  tool call, the tool-call audit, the integrity latch): `engine/tools/CLAUDE.md`,
  "Containment of unattended runs", and
  `docs/decisions/2026-11-23-mission-containment.md`.
- **Contracts and sealed gates** (a contract made for a task, its enforcement
  rounds, files a run may not read or change): `engine/bridge/CLAUDE.md`,
  `engine/tools/CLAUDE.md`.
- **llama.cpp serving** (`ProcessManager`, model descriptors, the qualification
  record, lazy load and idle unload) and **a server CynCo does not run**
  (`openai-compat`): `engine/llama/CLAUDE.md`, `engine/providers/CLAUDE.md`.
- **The dashboard as a client, local tokens and phone access**:
  `engine/dashboard/CLAUDE.md`, README → Local tokens, README → Phone access.
- **The daemon, missions and one-shots**, and the one-task command
  (`engine/oneTask.ts`): `engine/daemon/CLAUDE.md`, README → Always-on missions.
- **Projects** (non-code projects, their chats and tools):
  `engine/projects/CLAUDE.md`.
- **Skills and on-demand tool loading**: `engine/skills/CLAUDE.md`,
  `engine/tools/CLAUDE.md`.
- **Generative UI, pictures, vision and 3D printing**: `engine/genui/CLAUDE.md`,
  `engine/imagegen/CLAUDE.md`, `engine/vision/CLAUDE.md`,
  `engine/print3d/CLAUDE.md`.
- **Wakefulness, the owner's other local-LLM apps, the watcher**:
  `engine/power/CLAUDE.md`, `engine/apps/CLAUDE.md`, `scripts/doorman/CLAUDE.md`.
- **Research, training data, best-of-N, retrieval**: `engine/research/CLAUDE.md`,
  `engine/training/CLAUDE.md`, `engine/bestOfN/CLAUDE.md`,
  `engine/retrieval/CLAUDE.md`.

`AGENTS.md` is the full map, one row per subsystem.

---

## 9. Persistence & On-Disk Layout

| Path | Purpose |
|---|---|
| `~/.cynco/profiles/` | Global YAML profiles |
| `.cynco/profiles/` | Project-local profiles (override global) |
| `~/.cynco/continuity/<hash>/` | Session handoffs + project ledger |
| `~/.cynco/decisions/*.jsonl` | Per-turn telemetry (tools called, latency, tokens), one file per day |
| `~/.cynco/training/s{1-5}-decisions.jsonl` | The VSM training journal, one file per system; `s5-decisions.jsonl` is the S5 decision journal |
| `~/.cynco/tool-scores.json` | Per-tool success scores |
| `~/.cynco/governance/governance.db` | VSM outcomes / per-turn metrics (SQLite) |
| `~/.cynco/models/` | GGUF models, one folder per model (llama-cpp); `LOCALCODE_MODELS_DIR` names another place |
| `~/.cynco/bin/`, `~/.cynco/bin-brain/`, `~/.cynco/bin-<build>/` | `llama-server` builds: the stock one, the patched one, and one a model descriptor asks for |

`~/.cynco` is the CynCo home; `CYNCO_HOME` names another.

---

## 10. Configuration

Configuration is `LOCALCODE_*` environment variables over a YAML profile, plus a
few `CYNCO_*` variables that say where things are (`CYNCO_HOME` among them);
**no API key is ever required**. README → Configuration owns the list: the
shortlist with defaults, the generated inventory of every variable, and the
`CYNCO_*` table. See the table in §3 for the ones this manual talks about, and
[MAXIMIZING.md](./MAXIMIZING.md) for how to combine them for best results. Import convention: engine imports use `.js` extensions (Bun),
and the engine runs under `bun`, not `node`. Tests run under **vitest**
(`npx vitest run`), not `bun test`.
