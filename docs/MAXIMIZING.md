# Getting the Most Out of CynCo

> Practical guidance for extracting maximum value from CynCo on local hardware.
> Assumes you've read the [USER_GUIDE.md](./USER_GUIDE.md). Internals are in
> [MANUAL.md](./MANUAL.md); performance evidence is in [BENCHMARKS.md](./BENCHMARKS.md).

---

## 1. Choose the Right Model

The single biggest lever. You want a model with **native tool use** and ideally
**native thinking** and a large context. CynCo knows what a model can do from its
name (a table of known models) or from its `model.yaml`, not by testing it.

- **Reference model:** `qwen3.8:27b` (Qwen3.8-27B) — native tools, native
  thinking, large context. It is what the shipped profile runs and what CynCo is
  developed and measured on. The models by job, Qwen4 among them: README →
  "Choosing the main model".
- **Strong alternative:** `gemma4:31b`.
- Models with only **simulated** tool use (the engine parses tool calls from
  text) work but are less reliable on multi-step tool sequences. Under Ollama
  every model is run this way unless `LOCALCODE_NATIVE_TOOLS=true`; llama.cpp
  uses the model's native tool calls.

A model's tier (`basic`/`standard`/`advanced`) follows its tool-use capability
and is reported when a session starts. It gates nothing by itself: every tool
and workflow is offered to any model that can call tools. `/tools` lists the
tools and which of them ask for approval.

---

## 2. Match the Backend to Your Hardware

Three providers, picked with `LOCALCODE_PROVIDER` or a profile's `provider`:
Ollama, llama.cpp, and `openai-compat` for a model server CynCo does not run
(README → "Other model servers, and one task per command").

### Ollama (simplest)
```bash
ollama pull qwen3.8:27b
ollama pull nomic-embed-text   # the code index's embedding model; without it search runs on keywords
LOCALCODE_MODEL=qwen3.8:27b bun engine/main.ts
```
Good default. Manages model loading for you.

### llama.cpp (`llama-server`) for maximum throughput
Use a GGUF you control (e.g. a Q6_K quant) and a profile to set runtime params —
GPU layers, batch size, flash attention, and **speculative decoding** (MTP /
draft models) which can substantially raise tokens/sec on capable GPUs.

```yaml
# ~/.cynco/profiles/fast.yaml
name: fast
model: qwen3.6                  # the model's folder under the models folder: ~/.cynco/models/qwen3.6/
model_file: qwen3.6-Q6_K.gguf   # a file name inside that folder, not a path
runtime:
  flash_attn: true
  spec_type: draft-mtp
  spec_draft_n: 3
  reasoning_budget: 256
```
```bash
LOCALCODE_PROVIDER=llama-cpp LOCALCODE_PROFILE=fast bun engine/main.ts
```

`gpu_layers` and `batch_size` are left out on purpose: unset, every layer goes
to the GPU (999) and the batch is 2048, and a profile that names smaller numbers
runs slower, not faster. Name them only when the card runs out of memory. A
variable beats the profile for each of these knobs (`LOCALCODE_SPEC_TYPE`,
`LOCALCODE_GPU_LAYERS`, …). The profile CynCo itself runs on, with the context
length and the template and reasoning keys a Qwen3.8 needs, and what a new model
needs beside its GGUF (a `model.yaml`): README → "Recommended: llama.cpp Direct
Provider with MTP Speculative Decoding" and "Adding a model: write a descriptor".

**GPU sizing:** a 24–32 GB GPU comfortably runs a ~27B model at Q6_K with room
for context (README → Hardware Expectations has the table). All layers go to the
GPU unless `gpu_layers` says fewer. On a multi-GPU rig, keep the model on the
largest card.

---

## 3. Tune Context Management

Context is finite; CynCo compacts automatically, but you control the thresholds.

- `LOCALCODE_CONTEXT_LENGTH` (or a profile's `context_length`, which the variable
  beats) — the context window. Unset, llama.cpp runs at 131,072 tokens and
  Ollama at what the loaded model runs at; the shipped profile says 65,536.
- Context thresholds (profile `context_management`; the TUI's Settings screen
  does not reach the engine for these):
  - `warning_threshold` (default 0.4) — a turn that starts with more of the
    window than this in use is compacted first.
  - `hard_limit` (default 0.8) — over this the engine reports the context as
    exceeded (a warning on screen). It does not force a compaction: inside a
    turn compaction runs at a fixed 0.75 of the window.
- The context bar and the sidebar show utilization (`/context` is not built);
  `/compact` compresses on demand before a big task.

**Tip:** start large tasks with a fresh, compacted context. The agent works best
when recent, relevant material dominates the window.

---

## 4. Use the Right Mode for the Job

- **Workspace** for hands-on development where you want to see and approve each
  step.
- **Workflows** (`/tdd`, `/debug`, `/review`, `/plan`, `/brainstorm`, `/critique`,
  `/research`) when the task has a natural structure. Workflows constrain the tool
  set per phase, which keeps the model focused and reduces thrashing. `/tdd`
  enforces test-first; `/debug` enforces root-cause-before-fix.
- **Vibe loop** (`/project`) for greenfield or non-engineer work — answer its
  questions and let it build.
- **Sub-agents** to parallelize independent research or exploration without
  polluting your main context. The model starts them itself (the `SubAgent`
  tool; `/agent` is not built), so ask for one in words: a `scout` for read-only
  codebase exploration, a `researcher` for multi-source web research. They read
  and report and do not edit files (README → Sub-Agents).

---

## 5. Governance & Feature Flags

CynCo's governance is on by default and mostly invisible. Several behaviors are
**opt-in flags** so you can turn them on deliberately (and so their effect stays
measurable — see BENCHMARKS):

| Flag | Effect | When to use |
|---|---|---|
| `LOCALCODE_TDD_GOV=1` | Soft "run your tests" nudge after several edits | Disciplined TDD outside a formal workflow |
| `LOCALCODE_ADVISORS=1` | Fires VSM advisors (S2–S5) and hands their guidance to the model as a message (on llama.cpp every tenth iteration) | Hard tasks where extra oversight helps |
| `LOCALCODE_REPO_MAP` | On by default: a PageRank repo map goes into the first turn's context. `0` disables it | Leave on (default) |
| `LOCALCODE_HYBRID_SEARCH` | `0` disables BM25+vector fusion | Leave on (default) for best search |
| `LOCALCODE_REFLEXION` | `0` disables error-correction notes | Leave on (default) |
| `_ABLATION_VSM_DISABLED=1` | Switches off the core of the VSM layer (MANUAL §5.3 says what stays on) | A/B testing only — not for normal use |

Turn `ADVISORS` and `TDD_GOV` on when you want maximum guardrails on a tricky
task; leave them off for speed on simple ones. Each advisor is an extra model
inference, so they add latency.

`/governance report` shows which interventions actually worked (success rate per
intervention type; the sample count is this session's, the rate also carries
earlier sessions' counts) — useful for deciding whether the extra oversight is
paying off for your workload.

---

## 6. Profiles: Set It Once

Encode your preferred setup as a profile so you don't re-type flags. Profiles
support `extends` for a base + variants (e.g. `fast`, `careful`, `research`), and
can scope tools with `allowed`/`denied`. Project-local `.cynco/profiles/` override
global `~/.cynco/profiles/`, so a repo can ship its own recommended config.

Example "careful" profile that lowers temperature and denies web access for an
offline, deterministic-leaning session:

```yaml
name: careful
extends: fast
temperature: 0.3
tools:
  denied: [WebSearch, WebFetch]
```

---

## 7. Lean on Memory & Indexing

- **Let it index.** The engine indexes the project when it starts, if the index
  is out of date; after that, `CodeIndex` gives the model fast, relevant context.
  Bring it up to date with `/analyze` after large changes.
- **Cross-session memory** means CynCo recalls prior goals and learnings per
  project. Long-running work benefits — it picks up where it left off. Don't fight
  it by constantly clearing; let handoffs accumulate.
- **Hybrid search** (default on) fuses keyword and semantic retrieval, which is
  more robust than either alone — keep it enabled.

---

## 8. Workflow for a Big Task (recommended recipe)

1. `/compact` (or start fresh) for a clean context.
2. `/analyze` if the codebase changed since last session.
3. `/plan` to get an implementation plan first — review it.
4. For risky/large work, set `LOCALCODE_ADVISORS=1` and (if TDD)
   `LOCALCODE_TDD_GOV=1` before launching the engine.
5. Execute in Workspace, approving tools as you go (or `/approve-all` once you
   trust the plan).
6. `/governance report` afterward to see what governance did.
7. `/commit` to land the work.

---

## 9. Help the Project: Contribute Benchmark Data

CynCo's value proposition is falsifiable (see BENCHMARKS). The most useful thing a
power user can do is **run ablations on real tasks** and contribute the results:

```bash
LOCALCODE_MODEL=qwen3.8:27b bun engine/main.ts --run-ablation your-cases.json
```

The runner prints its table to the console and writes no file, so keep the
output. Give each case a `fixture` and a `check`: without them a pair often cannot
be compared, or judged (BENCHMARKS §2.1 says how). The instrument the
project's own numbers come from is `benchmark/true/` (BENCHMARKS §2.3 and §5).

Mid-difficulty, multi-file tasks — where staying un-stuck matters — are exactly
the data the project most needs to prove (or disprove) governance's value.
