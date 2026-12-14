# Choosing a model: more than one model in CynCo, and Qwen4

**Date:** 2026-12-03 · **Owner:** civer · **Status:** design, approved by the owner on 2026-12-03 with the recommended options ("Download them both. Remove old other models if necessary for room. Go Ruth recommendations", read as: go with the recommendations). The downloads of decision 1 were made the same day into `C:\cynco-staging\qwen4-2026-12-03` and match their publishers' checksums; no model was removed. Slice M1 was built on branch `claude/cybernetic-inference-engine-6b48d8` from a plan kept locally.

What the owner asked, on the day `Qwen/Qwen4-35B-A3B` was released: "Let's continue the engine work and make sure we can use this model, select different models easily in cynco and prepare for qwen4 27b". Everything below that is the author's proposal; the choices that are the owner's are listed at the end.

This design is about the harness and works with llama-server as it is. The engine design (`2026-11-30-cybernetic-inference-engine-design.md`) builds on it: the same model descriptor drives the new unit.

## Intent

The owner picks a model as easily as picking a chat. A new model is a descriptor, a download and a qualification run on this PC, not edits scattered over the engine. Which model serves which kind of work becomes a decision CynCo records and can learn from.

## Where this sits in the viable system

The system in focus is **this PC's CynCo** (its units are the workloads). The world of released models is one domain of its environment, and a fast-changing one.

| Function | For models | Today |
|---|---|---|
| System 4: outside and then | Knowing which models exist and what each is worth on this card | Nobody. The owner reads a model card. |
| System 3*: audit | Measuring a model directly here; a model card is not evidence | Two benchmarks run by hand; no record kept per model |
| System 3: inside and now | Which model serves which workload | One profile for everything |
| System 2: coordination | One card: no switch under a running turn, a load waits its turn | The lazy load and `gpu-busy.json`, for one model |
| System 5: policy | What may be downloaded, what is the default, who may switch | The owner, by editing files |
| Algedonic | A model that fails or crawls says so | A crawl is said in the chat since F268; a model with no tools says nothing |

One level down, a change of model is a change of *operation* for the unit that generates. Its management, channels and terms stay; the descriptor tells it what it is now running.

## What exists (read 2026-12-03)

- **A model is chosen once, at engine start**, by a profile (`~/.cynco/profiles/*.yaml`, `LOCALCODE_PROFILE`, else `default.yaml`). The phone engine runs `default.yaml`, the daemon `daemon.yaml`, a dispatched mission whatever its caller's environment says.
- **`/model <name>` does not switch a model under llama.cpp.** `ConversationLoop.updateModel` changes a label; the server keeps its one loaded file. `docs/USER_GUIDE.md` presents it as a switch, and S5's "switch the model" decision calls the same relabel.
- **There is no picker.** The dashboard has no model or profile control, and refuses `/model` on purpose. `profile.activate` answers "will activate on next restart" and nothing sends it. `Provider.listModels` lists the models folder and nothing calls it.
- **`ProcessManager` cannot restart on another model file.** Its model path and its memory-cost model are fixed in the constructor.
- **A model the capability table does not know gets no tools at all**, silently (`engine/ollama/probe.ts`: names are matched by prefix; `qwen4-…` matches nothing and resolves to `toolUse: 'none'`). The profile field that would override it, `capabilities`, is read by nothing. So is `system_prompt_append`.
- **The memory check before a start is "file size plus 2 GiB of VRAM"** (`engine/llama/hostResources.ts`). It knows nothing of weights that stay in host memory.
- **One llama.cpp build for everything**: `b9529` of June 2026, with the patched brain build preferred when present.
- **What assumes Qwen3.8 outside the profiles**: the side query's `enable_thinking: false`; the reasoning efforts `low | medium | xhigh`; the reasoning budget default of 256; the memory-cost default measured on Qwen3.8; the brain's layer list `24,32,40,48,56`; the lens computed for Qwen3.6; the dashboard's context slider ending at 131072; the routing rule `contextLength <= 65536`; README figures.
- **No procedure for bringing in a model**, and no code that downloads one. Downloads are the owner's call (`engine/bootstrapProvider.ts`).

## Qwen4-35B-A3B: the facts

From the model card, its config, the Hub listings and llama.cpp's repository, read 2026-12-03.

| | |
|---|---|
| Licence, release | Apache-2.0; created on the Hub 2026-12-03 |
| Size | 57 billion parameters: 35 B mixture-of-experts with about 3 B active per token, plus a 20 B n-gram embedding table and a 2 B guess-ahead head |
| Shape | 40 layers, hidden size 2048: 30 Gated DeltaNet layers and 10 sparse-attention layers (every fourth); 256 experts, 8 routed and 1 shared per token; a vision encoder |
| Context | 1,048,576 tokens, native |
| Vocabulary | 248,320, with the same ids for the control tokens as Qwen3.8 |
| Prompt format | The same family as Qwen3.8: `<|im_start|>` roles, `<think>`, tool calls as `<tool_call><function=…><parameter=…>` |
| Differences that matter | Reasoning effort is `xhigh`, `high`, `low` or `off` (no `medium`); `enable_thinking: false` together with an effort other than `off` raises an error; the published template allows a system message mid-conversation |
| Sampling (card) | thinking: temperature 1.0, top-p 0.95, top-k 20 |
| llama.cpp | Supported from build `b12969` (merged 2026-12-03). The GGUF architecture is `qwen4exp`. Windows CUDA 13.5 and 12.4 builds are published for `b12973`, a pre-release |
| GGUF files (`ggml-org`) | Q4_K_M 36.0 GB; Q6_K 51.0 GB; Q8_0 59.4 GB; guess-ahead head separately, 1.3 GB at Q4_K_M |
| Qwen4 27B | Not released. Only community repositories carry that name. llama.cpp's converter maps the dense Qwen4 classes to the same `qwen4exp` architecture |

**The vendor's chart** (its own figure; several rows are cited from third parties), against the model CynCo runs today:

| | Qwen4-35B-A3B | Qwen3.8-27B |
|---|---|---|
| DeepSWE v1.1 | 61.8 | 42.2 |
| Terminal Bench 4.1 | 21.2 | 5.6 |
| NL2Repo | 51.7 | 42.3 |
| FrontierCode-AA 2.0 | 16.1 | 14.9 |
| APEX Agents v1.1 | 59.0 | 47.5 |

**On this PC** (RTX 5090 with 32 GB, 64 GB of RAM, 404 GB free on C:). These are estimates from the config, to be replaced by measurement:

- The Q4_K_M file is larger than the card. It runs only because the n-gram table (about a third of the file) is read on demand from disk and memory (`--lazy-mode`), leaving roughly 21 to 24 GB of weights for the card.
- Attention memory is about 20 KB per token at 16-bit, so about 5 GB at 262,144 tokens and about 21 GB at the full million. A first target of 262,144 fits; a million needs 8-bit attention memory, experts in host memory, or both.
- CynCo's start check would refuse the file today (36 GB plus 2 against a 32 GB card).
- Speed is unknown here. Three billion active parameters suggest it writes faster than the dense 27B; that is a guess until measured.
- Upstream has open reports of guess-ahead (`draft-mtp`) failing on this architecture, so the first run is without it.

## Goals (observable)

1. An engine started on Qwen4-35B-A3B answers a chat turn with a tool call, compacts, and passes the two existing probes.
2. On the desk dashboard the owner picks another qualified model and the next turn is answered by it, with the conversation kept.
3. `/model` either switches or refuses by name. It never relabels.
4. A model CynCo cannot drive properly (unknown prompt dialect, no room, missing build) is refused by name before it is loaded.
5. Each model on this PC has a qualification record: what it was measured at, on which build, on what date.
6. When Qwen4 27B is released, using it is a descriptor, a download and a qualification run. If it needs code, that is recorded as a finding.

## Non-goals

- Automatic choice of a model by a rule. It stays a hypothesis; this design only makes it recordable and wireable.
- Models outside the Qwen prompt family.
- Pictures and video in a prompt; the vision encoder is not loaded.
- Moving Qwen3.x off `b9529`, or porting the brain patch to the new build.
- A model switch from the phone (see the decisions).

## Anti-goals

- A second way to say which model runs, beside profiles.
- A model added by editing constants in the engine.
- Losing what works: Qwen3.8 on `b9529` with the brain build stays exactly as it is.
- A model usable for unattended runs before it has been measured here.
- A download nobody approved.

## Approaches

| Way | What it is | Trade |
|---|---|---|
| Profiles only | Add a `qwen4` profile, move the whole of CynCo to the new llama.cpp build | The move is recorded as a project (F238): the brain patch rebased over about 3,400 builds, every measured number retaken. It risks the working setup to try a new model. |
| **A descriptor per model, builds side by side** (picked) | Facts about a model live beside its files; each model names the build it needs; Qwen3.x stays on `b9529` | New models arrive without touching what works. Costs a descriptor format and a second binaries folder. The brain is unavailable on models that need the new build, until its patch is ported. |
| A different server for new models | Run Qwen4 under another engine through an OpenAI-compatible provider | A second lifecycle and no GPU arbitration; rejected. |

## Decided design

### 1. A descriptor beside the model

`C:\cynco-models\<name>\model.yaml` holds the facts that are the model's, not the owner's preferences: the files (weights, a separate guess-ahead file, extra shards); the llama.cpp build it needs; the prompt dialect and its particulars (the efforts it accepts, how thinking is turned off for a side query, how tool results are framed); the native context; the card's sampling; what stays in host memory; which layers the brain may read. The models folder is already protected and hashed, so a run cannot edit a descriptor.

Profiles keep what they hold now (which model, how much context, temperature, effort) and stay the one way to say which model runs. A profile value the descriptor rules out, such as `reasoning_effort: medium` on Qwen4, is a refusal at start, not an error from the server hours into a run.

### 2. Builds side by side

Binaries live in a folder per build. `resolveBinary` takes the build from the descriptor. `b9529` and its brain build stay where they are for Qwen3.x. A missing build is a named refusal that says what to download.

### 3. A memory check that knows placement

The start check counts what goes on the card (weights that are not left in host memory, attention memory at the asked context, the guess-ahead head) and what goes in RAM, from the descriptor and the file's header. The numbers it uses are replaced by measured ones at qualification.

### 4. Qualification: measure the model here

One script, run with the owner's word because it takes the card:

1. The template's `raise_exception` conditions listed, and the profile checked against them.
2. A rendered prompt with a mid-conversation system message, and a side query, both accepted.
3. `benchmark/true/streamToolcallProbe.ts`: no dropped tool call.
4. `benchmark/true/benchAgentic.ts`, and write speed at three context sizes.
5. Memory at load, on the card and in RAM, at each context size tried.
6. The checkpoint-cost fit for this file.

The result is a record per model and build. A model without one can be picked for a chat, with a notice; it cannot serve an unattended run. That is the rule experimental policy already follows in CynCo: authority is earned.

### 5. A real switch, and a picker

`ProcessManager` gains "restart on another model": save the conversation's state, stop, start on the other descriptor with its own cost model and state folder, wait for health. `/model <name>` and S5's decision call that. The conversation continues: history is kept as CynCo's own messages and is rendered again for the new model. A switch is refused while a turn, a mission or a daemon task holds the card.

The desk dashboard's Config tab gets a model list: name, context, qualified or not, measured speed. `Provider.listModels` finally has a caller.

### 6. A model per kind of work

A profile may name a model for chat, for missions, for the daemon and for side queries. The default is one model for all, as today. The ledger row names the model and build of each mission, so that models can be compared on the same campaign. With two models on the box, S5's rule W2 has something to choose between; it stays advisory.

### What this wires

Found unwired on the way, and connected by this design: `/model` under llama.cpp; S5's model switch; `Provider.listModels`; `profile.activate`; the profile field `capabilities`; the silent "no tools" for an unknown family, which becomes a refusal.

## Slices

**M1: descriptors, builds side by side, the refusals.** Qwen3.8 and Qwen3.6 get descriptors and nothing about them changes. An unknown family, a ruled-out profile value, a missing build and a file that cannot fit are each refused by name. *Shown by:* tests; the live engine starting exactly as before.

**M2: Qwen4-35B-A3B on this PC.** The new build and the model downloaded with the owner's yes; the descriptor and a `qwen4` profile; the qualification script and its first record. Context starts at 262,144 and is raised by measurement. *Shown by:* goal 1, on a second engine, with the owner watching the first chat.

**M3: the switch and the picker.** *Shown by:* goals 2 and 3 on the desk.

**M4: a model per kind of work, on the ledger.** *Shown by:* one mission each on Qwen3.8 and Qwen4 for the same brief, both rows naming their model.

**M5: Qwen4 27B, when it exists.** A descriptor, a download, a qualification record.

## Predictions that can fail

| | Prediction | It fails if |
|---|---|---|
| Q1 | Qwen4-35B-A3B at Q4_K_M loads on the 5090 at 262,144 tokens with all experts on the card. | It needs experts in host memory to load. |
| Q2 | It writes faster than Qwen3.8's 83.6 tok/s on mission-like turns. | It does not. |
| Q3 | On the same campaign brief it passes more often than Qwen3.8. | The ledger shows no difference. The vendor's chart is not evidence for CynCo's missions. |

Read on 2026-12-05, in the GPU sitting of slice M2 (records `qwen4-35b-a3b@b12973.json` and `qwen3.8-27b-nvfp4@b9529.json`, written by `scripts/cynco-qualify.mjs`). **Q1 held:** at 262,144 tokens the server put the whole model on the card except `per_layer_token_embd` (13,428 MiB, the n-gram table the design meant for host memory); no expert went to host memory, and the card had 1,233 MiB free after the load. **Q2 held:** on the same agentic fixture (12 turns, 2 sessions) Qwen4 wrote at 252 tok/s (median) where Qwen3.8 with its guess-ahead wrote at 164.9, and at 79,668 tokens of prompt at 167 tok/s where Qwen3.8 wrote 88.3 at 79,339. Qwen4's guess-ahead did not fit beside it on the card (its file loads only as a draft model of its own; `engine/llama/descriptors/qwen4-35b-a3b.yaml`), so these figures are without it. Q3 is not read yet.

## Decisions for the owner

1. **Downloads for M2.** llama.cpp `b12973` for Windows with CUDA 13.5: two archives, about 235 MB and 426 MB. The model: `ggml-org/Qwen4-35B-A3B-GGUF`, Q4_K_M, 36.0 GB, and its guess-ahead file, 1.3 GB. At this line's usual 2.2 MB/s from the Hub that is close to five hours. *Nothing is fetched without your yes.* `b12973` is marked a pre-release; a later stable build would be taken if one appears first.
2. **Which quantization.** Q4_K_M from llama.cpp's own organisation is proposed as the first: one file, the reference conversion. An NVFP4 GGUF with the guess-ahead head, the kind CynCo runs for Qwen3.8, does not exist yet.
3. **How much context to aim for.** 262,144 first, then as far as measurement allows. The full million costs memory the card does not have beside the weights.
4. **GPU sittings for qualification**, by the same rule as the engine design: announced, never during a mission or daemon task, on your word for each sitting.
5. **A switch from the phone.** Today the phone may chat and read and may not change configuration. *Recommended: desk only at first.*
6. **The brain on Qwen4.** Unavailable until the activation patch is ported to the new build. *Recommended: accept the gap; port when the brain work resumes.*
7. **Order against the engine work.** *Recommended: M1 to M3 first, since they put the new model in your hands within days and the engine's own slices take longer; the engine's slice 0 needs no GPU and can run beside them.*

## Left to the builder

The descriptor's field names; the binaries folder layout; how the qualification record is stored; how the switch is cut into `ProcessManager` (together with the server-kind seam of the engine design); the picker's layout; the wording of each refusal.

## Amendment 2026-12-14: the desk switches with the page's own token

Slice M3 put `POST /api/models/switch` at the management scope, so the first switch of a browser sitting asked for the management token, which a headless engine prints only in its log. The owner on 2026-12-14: "when switching models cynco asks for a management token, I do not want to have to do that and should be able to switch models freely as long as one isn't actively thinking." Asked whether the phone should switch too, the owner answered "This PC only", so decision 5 stands.

- *What changed.* The route answers a client that is **local and holds the inference token**, the token the desk page is served with, and nobody else: the same two checks, in the same order, as `GET /api/phone/code` (`docs/decisions/2026-10-22-phone-access.md`, amendment 2026-11-17).
- *Why this is not a wider door.* The inference token already drives the agent from the Chat tab, and the agent has Bash. A local page that can send a turn could always do more than choose which installed profile serves. The switch takes a profile's name and nothing else: it cannot name a file, a flag or a download, and a profile that is not installed is refused.
- *Who is refused.* A paired phone holds the inference scope and is still refused (403, "the model is switched on the CynCo PC only"). Off this machine the shared tokens are unknown as on every route (401). The proxy listener treats every peer as remote, so nothing reaches the switch through `tailscale serve`.
- *What keeps a switch out of a turn.* Not the token, then or now: `cardHeldBy` (`engine/llama/modelSwitch.ts`) refuses while a turn, a model request, a scheduled task, a daemon claim or an open mission holds the card, and says which.
- *What stays management.* Every other write on the Config tab (`POST /config/*`), the apps switch and phone administration.
- *How it is undone.* One line of the gate in `engine/dashboard/server.ts`; `engine/__tests__/dashboard/modelList.test.ts` pins both sides.
