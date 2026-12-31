# CynCo — Cybernetic Collaborator

**A local AI system that codes, researches, makes things and runs unattended work on your own GPU. Zero API costs. No cloud model sees your code.**

Inspired by Stafford Beer's Viable System Model and Salvador Allende's [Project Cybersyn](https://en.wikipedia.org/wiki/Project_Cybersyn) (Chile, 1971-73). AI that belongs to the person running it.

LocalCode is the engine (Bun + TypeScript in `engine/`, a Textual TUI in `tui/`); CynCo is that engine at work: in the terminal, in the browser, on your phone, and on its own overnight under sealed gates. It runs local models through [llama.cpp](https://github.com/ggml-org/llama.cpp) (the fast path, driven directly by the engine) or [Ollama](https://ollama.com), and it can work against any model server that speaks the OpenAI Chat Completions API ([Other model servers](#other-model-servers-and-one-task-per-command)).

This page was last checked against the code, section by section, on 2026-12-08. What changes week to week (the current objective, what is owed, what is deferred) is in [docs/NOW.md](docs/NOW.md).

---

## What CynCo does

**Writes and changes code.** A full tool-calling agent loop on your hardware: it reads, edits, runs commands, tests and commits.
- 35 built-in tools, with extended ones loaded on demand ([Tools](#tools-35-built-in)).
- A symbol-first code index: AST symbol lookup, then BM25 + vector hybrid search, plus a repo map ([Semantic Code Index](#semantic-code-index)).
- A Definition-of-Done contract on each coding request, which the model must satisfy before it may stop ([Contract Enforcement](#contract-enforcement)).
- Sub-agents, phase-gated workflows (`/tdd`, `/debug`, `/plan`, `/review` …) and installable skills ([Workflows](#workflows), [Skills](#skills)).
- *Opt-in* (`LOCALCODE_BEST_OF_N=true`): best-of-N candidates in git worktrees, chosen by test pass rate.
- One task in, a transcript out, for a benchmark harness: one command, which runs only inside a Linux container ([One task, one command](#other-model-servers-and-one-task-per-command)).

**Works on things that are not code.** [Projects](#projects) are a folder each: a build, a plan, a recipe book, a piece of research.
- Each has its own knowledge, cited chats, artifacts, a journal and an invisible git history.
- The chat draws tables, plans, charts and forms ([Generative UI](#governance-dashboard--chat-ui)).
- It designs parts for a 3D printer: an OpenSCAD design built on your PC, checked against a Bambu Lab P2S, shown from four sides and in a 3D view you turn, and sliced with Bambu Studio into a file ready to print; you start the print. Click a part in the 3D view to see the line that made it, remove it or bring it back; or move it, turn it, stretch it, copy it or add a piece there, and Apply: CynCo writes your edits into the design, and the build checks that each landed where you put it. A figure that is not boxes and cylinders is made from a picture on the image PC ([Projects](#projects)).
- *Optional, on a second machine:* pictures painted on your ComfyUI server, photos looked at by a vision model, and photos varied, edited or turned into tracing sheets ([The image box](#the-image-box-vision-and-pictures)).
- Web research: searches through a browser window of CynCo's own, pages read as text, and five specialist sources (GitHub, arXiv, Wikipedia, PubMed, HuggingFace). Each saved report is indexed for later search ([Deep Research](#deep-research-research)).

**Runs while you are away.**
- Dispatch one long-horizon brief: it works unattended until a marker commit, then a sealed gate grades it ([Autonomous missions](#autonomous-missions--calibrated-gate-supervision)).
- Multi-wave campaigns, run by a script ([Campaigns](#campaigns)).
- A daemon with scheduled missions and one-shots ([Always-on missions](#always-on-missions)).
- An outcome ledger with one labeled row per mission.
- Every unattended run (a dispatched mission, a daemon task, every grader) works inside a box: a throwaway home, on Windows a low-integrity token, every path a tool call names judged before the call runs, and a latch that stops all unattended work when a protected folder was lost or a frozen one changed during a run. Each PC needs a one-time setup first ([Containment of unattended runs](#containment-of-unattended-runs)).

**Comes with you.** The dashboard is also the phone client, over your Tailscale tailnet ([Phone access](#phone-access)).
- Pair once; then chat, answer approvals, press Stop, attach photos, and see what the missions did while you were out.
- Install it as an app over HTTPS.
- *Opt-in* (`CYNCO_NTFY_URL`): a push when the engine is waiting for you.

**Looks after the machines it runs on** ([Wakefulness and the household](#wakefulness-and-the-household)).
- *Opt-in* (`LOCALCODE_LLAMA_LAZY`, `LOCALCODE_LLAMA_IDLE_UNLOAD_MS`): the model loads when a message needs it and unloads when idle, so the PC can sleep.
- *Optional, needs an always-on mini PC:* a doorman that wakes the PC for a phone knock or a scheduled trigger, and a watcher that keeps the household's records and writes a daily note.
- When another local-LLM app of yours holds the GPU, CynCo takes it for the turn and tells you how to start that app's model again ([Your other local-LLM apps](#your-other-local-llm-apps)).

**Knows its models.** A model's own facts are a file beside its weights ([Adding a model](#adding-a-model-write-a-descriptor)).
- The engine refuses by name a model, a llama.cpp build or a context it cannot drive, before any server starts.
- A described model serves unattended work only after it was measured on this PC.
- Measured here: Qwen3.8-27B, and Qwen4-35B-A3B in two files, Q4_K_M and NVFP4. Since 2026-12-08 all of CynCo on the owner's PC (the phone engine, the desk engine, missions, campaign waves and the daemon) runs Qwen4's NVFP4 file at its highest thinking level; Qwen3.8 stays installed and can be picked.
- The model is switched between turns from the dashboard's model list or with `/model <profile>`, or the switch is refused by name; the last choice survives a restart ([Adding a model](#adding-a-model-write-a-descriptor)).

**Governs and measures itself.** A Viable System Model layer (S1–S5) runs alongside the loop ([Governance](#governance-vsm-s1s5)).
- 20 S5 policy rules (and an opt-in 21st), a four-tier stuck-loop escape, variety control, an algedonic channel and a homeostat.
- A rule's authority to act is earned on the outcome ledger, not assumed.
- Every turn's cost is recorded from the server's own timings.
- The [Brain](#the-brain) tab shows thinking, per-token entropy and, with setup, the concepts mid-network.
- Every governance decision is journaled as [training data](#training-data-and-fine-tuned-models-none-trained-yet).

---

## What it has done

What is measured and what is not, kept apart. The project's own terms are in [AGENTS.md](AGENTS.md) ("What a mechanism is"): *useful*, *correct*, *effective*, *hypothesis*.

- **Twelve sealed-gate campaigns passed, and the thirteenth was cut short.**
  - C1–C11, run from 2026-08-24 to 2026-10-06, all passed. Together they built out the CivKings game, a Python strategy-simulation codebase, one campaign at a time. Record: [docs/civkings-redesign-briefs/campaign-log.md](docs/civkings-redesign-briefs/campaign-log.md).
  - The local agent wrote the code. The frontier model in the supervisor seat wrote briefs and gates, graded the results, and never edited the game.
  - Each campaign was graded by a held-out gate that had to fail cleanly on the base commit and on a cheat stub before dispatch.
  - C20 and C21 are the first two campaigns of a second roadmap, a map-first rebuild of the game in a repository of its own (there are no campaigns C12 to C19). C20 passed in one wave on 2026-11-19. C21 had 18 gate lines still failing after five graded waves, and its sixth wave's mission did the damage described below (2026-11-22). No campaign wave has run since. Their verdicts and ledger rows are on the branches `campaign/c20` and `campaign/c21`, which are not merged into `main`.
- **Supervision economics, measured.** C1–C5 are the [paper](docs/supervision-economics-paper.md): $1 of frontier supervision oversaw ~$1.39 of displaced generation (honest band $1.0–1.4), and that generation ran locally ~349× cheaper than API prices.
  - After C11 wave 2 the script printed $2,995.57 of supervision against ~$5,920.56 of API-priced generation (which ran locally for ~$25.05 of power), "$1 per ~$1.98" ([campaign log](docs/civkings-redesign-briefs/campaign-log.md)). **That line is not a measurement** (F239, found 2026-11-17). The generation side is sound. The supervision side was the sum over the Claude Code transcripts still on disk in one folder; transcripts age out and worktree sessions were never read, so it had fallen from $4,295.55 after C8 wave 3 to $2,995.57 after C9 wave 1, and read the same after each of the six waves that followed. The paper's C1–C5 figure was taken on 2026-08-28, before either effect.
  - What could be read on 2026-11-17 (F239): of the 93 missions, 14 were dispatched on days a transcript still covers (2026-09-17 on). They would have cost ~$762.20 on the API. The supervising spend up to the day of the last of them was $565.70, $1 per ~$1.35; over the whole window, which also holds the gate, harness and instrument work the script files as supervision, it was about $2,018, $1 per ~$0.38. `node scripts/supervision-economics.mjs` prints what each side covers and takes its verdict over the days both can be read.
- **Serving, measured on the RTX 5090:**
  - Qwen3.8-27B, the model that served every engine on this PC until 2026-12-08: 94–119 tok/s single-stream generation, and 16 of 16 streamed tool calls delivered, none dropped.
  - Warm turns reuse ~0.998 of the prompt cache at 45K tokens of context, measured on Qwen3.8 ([below](#recommended-llamacpp-direct-provider-with-mtp-speculative-decoding)).
  - Qwen4-35B-A3B, measured by the qualification script on llama.cpp `b12973`, 24 of 24 streamed tool calls each time (decode speeds are the agentic median). The Q4_K_M file on 2026-12-05: 250 tok/s at a 262,144-token context, without guess-ahead, whose separate draft file does not fit beside it on this card. The NVFP4 file on 2026-12-08, measured at the thinking level `high`, before the profiles were moved to `xhigh`: 237.7 tok/s at 131,072 tokens with guess-ahead (the head inside the file), and 185.9 tok/s at 262,144 with an 8-bit attention cache and no guess-ahead. A third run that evening, on the profile `default` at `xhigh` in the 131,072 shape: 24 of 24 streamed tool calls (the check that runs with thinking on) and 245.8 tok/s, within the spread of the run at `high` (the speed bench runs with thinking off, so it does not measure the level). In these measurements the NVFP4 file wrote slower than the Q4_K_M file; the cause was not measured, and the runs are not like for like (cache precision, context and day differ). On 2026-12-14 the NVFP4 file was moved to llama.cpp `b13267` at the owner's word and measured again at `xhigh`, 24 of 24 streamed tool calls on each profile shape: 254.9 tok/s at 131,072 tokens with guess-ahead (245.8 on `b12973`), and at 262,144 with the 8-bit cache, the two builds minutes apart, 182.4 tok/s on `b13267` against 174.7 on `b12973`, and after a 158,867-token prompt 121.8 against 87.7.
  - Qwen4 in use: one chat with the Q4_K_M file ran on a second engine on 2026-12-05 (a turn with a tool call, an idle unload and a warm restore, and `/compact`). Since 2026-12-08 Qwen4 serves the phone engine on this PC, at the owner's word, and since that evening the NVFP4 file: two chats on the dashboard (a count with a tool call, and a web search that opened a result) wrote at 138 to 188 tok/s on replies of 14 to 321 tokens. Later that evening the owner moved the whole of CynCo here to it: the profiles `default` (the desk engine, a dispatched mission, a campaign wave) and `daemon` name it too, and every profile thinks at its model's highest level (`xhigh`). The engine's start checks (`scripts/cynco-descriptor-check.mjs`) found nothing that refuses a start, interactive or unattended, on any of the six profiles. No mission or daemon task has run on it yet, and whether it does better work than Qwen3.8 is not measured ([Adding a model](#adding-a-model-write-a-descriptor)).
- **Web search, measured on 2026-12-08** (F289, F290). From this PC's address the engine's plain request to DuckDuckGo was answered with a human check from the third search in a row. A browser with no window was challenged by DuckDuckGo and by Google. An ordinary browser window got ten results from DuckDuckGo and from Bing on every query. So CynCo now searches through an ordinary window of its own ([Deep Research](#deep-research-research)). Measured on one day; not yet over days. The live check inside the running engine passed from the dashboard the same day (one chat searched through that window and opened the page it then cited); the one from the phone is owed ([docs/NOW.md](docs/NOW.md)).
- **One unattended mission did real damage, and unattended runs now work inside a box** (F242 in the [failure log](docs/cynco-failure-log.md); the box: [Containment of unattended runs](#containment-of-unattended-runs)).
  - On 2026-11-22 one Bash call of a campaign mission deleted every dot-folder of the owner's home folder (about 285 GB, CynCo's models and records among them), then application folders of `AppData\Local` up to `pip`. The dot-folders were restored from a shadow copy. Lost for good: the 13.5 hours the copy did not hold, and 12,762 files (about 1 GB) of application state.
  - *Correct*, as of 2026-11-25. Each layer has its tests in the suite. The by-hand acceptance (`scripts/cynco-containment-acceptance.mjs`), which fires real deletions at a fake home folder, passed with the copy of Git's Unix tools switched off and on. Its stage on the real profile fires no deletion there, so it shows refusal, not survival; it passed with that copy off. One calibration reading of campaign C21 with its graders inside the box gave the same passing and failing gate lines as its reading from before the box (one campaign; no model ran). One supervised mission (about six minutes, 14 tool calls, none refused) passed its four checks: every call audited, integrity unchanged, the latch clear, no low label left behind. One daemon task ran end to end in the box.
  - After a fix to how a contained run starts a git hook (F284), the acceptance's fake-home stage passed again on 2026-12-05 with the copy of Git's Unix tools on.
  - Not shown: the real-profile stage with Git's Unix tools on, `cynco-guard.mjs clear` under a real latch, a refusal inside a run a model drives, the latch or the tripwire ending a real run, a contained campaign. *Effective* is unmeasured: what the box costs a mission, in honest work refused and in seconds per tool call ([decision record](docs/decisions/2026-11-23-mission-containment.md)).
- **Not yet shown effective: the governance layer itself.** On the long-horizon ablation suite, governed minus ungoverned is −8.3% [−28, +14], which is *inconclusive* ([docs/BENCHMARKS.md](docs/BENCHMARKS.md) §3–4).
  - It is wired and tested (*correct*). It has not been shown to improve outcomes (*effective*).
  - That is why S5's rules act only once they earn it.
- **Not yet shown at all: how CynCo compares with other harnesses.** No task of the Harness Leaderboard has been run ([Where it is going](#where-it-is-going)).

---

## Where it is going

One objective at a time. [docs/NOW.md](docs/NOW.md) holds it, with what is owed and what is deferred. As of 2026-12-08:

- **More than one model, chosen as easily as a chat** ([design](docs/decisions/2026-12-03-model-choice-design.md), in five slices).
  - Built: a model's facts in a file beside it, llama.cpp builds side by side and the refusals that go with them (slice M1); Qwen4-35B-A3B measured on this PC (slice M2); a real switch between turns and a model list in the dashboard (slice M3, 2026-12-08); every ledger row naming its model, build and weights file, and a check of a descriptor without a start (the scripts-and-ledger part of M4, 2026-12-08).
  - Not built: a model per kind of work (the rest of M4; a mission runs on whatever profile its dispatch names), and Qwen4 27B when it exists (M5). Owed: M3's checks on the desk with the owner watching, and M4's acceptance, one mission each on two models for the same brief ([docs/NOW.md](docs/NOW.md)).
- **An inference engine of CynCo's own** ([design](docs/decisions/2026-11-30-cybernetic-inference-engine-design.md), approved 2026-12-03; slice 0, observation only, built 2026-12-08). Today the model is served by llama-server, which CynCo starts and watches but cannot see into or regulate. The design makes generating a viable system of its own, with the same five systems as the agent above it. Its order: CynCo's own decode loop on borrowed arithmetic first, held to the same words and the same speed as llama-server, and its own arithmetic later.
- **A standing on the Harness Leaderboard** (the owner's standing goal since 2026-12-05). The [board](https://huggingface.co/spaces/harness-hub/harness-leaderboard) runs every harness on the same model over Terminal-Bench 2.1 and DeepSWE, so the harness is the only difference, and every change to CynCo is to be judged by its standing there. On 2026-12-05 the top entry on Qwen4-35B-A3B stood at 62.1.
  - Built: a provider for a model server CynCo does not run, and the one-task command ([Other model servers](#other-model-servers-and-one-task-per-command)).
  - Not done: one real task in a container. The task containers need a second machine under Linux, because Docker never runs on the PC with the models ([record](docs/decisions/2026-12-06-remote-provider-and-one-task.md)).

---

## Models

CynCo is one system that uses several models, each for one job. Every name below is the one the code or the shipped profile asks for.

| Job | Model | Runs on | Set by |
|---|---|---|---|
| **The agent**: coding, project chats, missions, the daemon's tasks *(on the owner's PC since 2026-12-08, every engine)* | **Qwen4-35B-A3B**, NVFP4 GGUF, tier VERY-HIGH, with its guess-ahead head inside (`Qwen4-35B-A3B-NVFP4-MTP-VERY-HIGH.gguf`, 65.5 GB, its 38.15 GiB per-layer embedding table kept off the card), thinking at `xhigh`. Also installed: the Q4_K_M file (`Qwen4-35B-A3B-Q4_K_M.gguf`, 36.0 GB, about a third of it kept off the card) | llama-server on the main GPU, started and managed by the engine, on a llama.cpp build of its own (`b13267` since 2026-12-14; `b12973` before, which the Q4_K_M file still runs on) | a profile's `model` and `model_file` (a sub-folder of the [models folder](#where-the-models-live) and the GGUF in it), or `LOCALCODE_MODEL_PATH`. On the owner's PC the profiles `default` and `daemon` name it, in the shape of the example `qwen4-nvfp4` ([docs/serving/qwen4-35b-a3b-nvfp4.profile.yaml](docs/serving/qwen4-35b-a3b-nvfp4.profile.yaml)); `qwen4-nvfp4-long` ([example](docs/serving/qwen4-35b-a3b-nvfp4-long.profile.yaml)) and `qwen4` (the Q4_K_M file) are picked in the dashboard's model list, with `/model <profile>`, or with `LOCALCODE_PROFILE` |
| The agent, the previous model *(every engine on the owner's PC until 2026-12-08; installed, picked by the profile `qwen3.8`)* | **Qwen3.8-27B**, NVFP4 GGUF with its MTP head (`Qwen3.8-27B-NVFP4-MTP-VERY-HIGH.gguf`, 19.7 GB) | llama-server on the main GPU, on the pinned build (`b9529`) | the profile `qwen3.8`, picked as above |
| The agent, on the Quick Start path | `qwen3.8:27b` from Ollama's library (18 GB) | Ollama | the shipped profile, `engine/profiles/templates/default.yaml` |
| The agent, on a server CynCo does not run | whatever that server serves | any OpenAI Chat Completions server | `LOCALCODE_PROVIDER=openai-compat`, `LOCALCODE_BASE_URL`, `LOCALCODE_MODEL` ([Other model servers](#other-model-servers-and-one-task-per-command)) |
| Embeddings for the code index | `nomic-embed-text` (`jina-code-embeddings-0.5b` is opt-in) | any embedding server ([Semantic Code Index](#semantic-code-index)); on the CynCo PC, CynCo's own `llama-server --embeddings` on `127.0.0.1:9165`, CPU only | `LOCALCODE_EMBED_MODEL` |
| Embeddings for project knowledge | `nomic-embed-text` | the same server | `LOCALCODE_PROJECTS_EMBED_MODEL` |
| Looking at photos *(optional)* | `qwen3-vl:8b-instruct` | Ollama on the image box | `LOCALCODE_VISION_URL`, `LOCALCODE_VISION_MODEL` |
| Painting pictures *(optional)* | an SDXL checkpoint; Juggernaut first when none is named | ComfyUI on the image box | `LOCALCODE_COMFYUI_URL`, `LOCALCODE_COMFYUI_CHECKPOINT` |
| Editing photos, tracing sheets *(optional)* | Qwen-Image-Edit-2509 (`Q4_K_S` GGUF, 4-step Lightning LoRA) | ComfyUI on the image box | `LOCALCODE_COMFYUI_WORKFLOW_EDIT`, `LOCALCODE_COMFYUI_WORKFLOW_OUTLINE` |
| Answering while the main GPU is busy *(optional)* | `qwen3:14b` | Ollama on the image box | `LOCALCODE_FALLBACK_URL`, `LOCALCODE_FALLBACK_MODEL` |
| The Brain tab's concept lens *(optional)* | a Jacobian lens precomputed for Qwen3.6-27B | the jlens sidecar (Python, port 9163) | `LOCALCODE_JLENS=on`; the lens repo is `JLENS_MODEL_REPO`. The Brain tab prints which model the lens is for: until it is recomputed for Qwen3.8, read its concept readouts as approximate |
| S5 governance decisions | the 20 hand-written rules (21 with the opt-in one); a fine-tuned S5 model once one exists | in the engine; a model through Ollama | `LOCALCODE_S5_MODEL` |
| Training a personal adapter *(not yet run)* | base `unsloth/Qwen2.5-Coder-14B-Instruct` (QLoRA via Unsloth) | the main GPU | `--base` (default in `engine/training/trainingArgs.ts`) |
| Training the S5 model *(not yet run)* | base `unsloth/Qwen2.5-3B-Instruct-bnb-4bit` | the main GPU | `--model` of `scripts/fine_tune_s5.py` |

Both training defaults predate the move to Qwen3.6/3.8, and neither adapter has been trained. See [Training data and fine-tuned models](#training-data-and-fine-tuned-models-none-trained-yet).

The "image box" is a second PC on the LAN (here an RTX 4070 Ti Super). Nothing needs it. Each feature that uses it says so when its URL is unset, and the rest of CynCo works without it.

### Choosing the main model

CynCo needs a model with native tool calling. Only the first four rows have been measured here; the others are reasonable alternatives that have not been.

| Model | Kind | Size | Measured here | Notes |
|-------|------|------|---------------|-------|
| **Qwen3.8-27B** NVFP4 + MTP | hybrid (Gated DeltaNet + attention), MTP head | 19.7 GB | 94–119 tok/s single stream (prose 94.9, code 101.1, repetitive JSON 119.3: `benchmark/true/results/throughput-nvfp4-mtp-1787935000.summary.txt`); 16/16 streamed tool calls, zero drops (`benchmark/true/results/streamtoolcall-1787004103304.summary.txt`) | What CynCo ran on the owner's PC until 2026-12-08; installed, and picked by its profile. Trained to 262K context; served at 131K. Native tool use and thinking. Apache 2.0. On Ollama: `qwen3.8:27b`. |
| Qwen4-35B-A3B NVFP4, tier VERY-HIGH | the same model as the next row | 65.5 GB on disk; its per-layer embedding table (38.15 GiB, BF16) is kept off the card and read on demand; the routed experts are NVFP4 (16.88 GiB); the guess-ahead head is inside the file | By the qualification script on 2026-12-14 (llama.cpp `b13267`), at the thinking level `xhigh`; 24/24 streamed tool calls each time: 254.9 tok/s (the agentic median) at 131,072 tokens with guess-ahead (profile `qwen4-nvfp4`; 28,539 MiB of the card, 2,332 MiB free), and 182.4 tok/s at 262,144 with an 8-bit attention cache and no guess-ahead (`qwen4-nvfp4-long`; 26,741 MiB, 4,130 MiB free); at 262,144 guess-ahead does not fit this card. On `b12973`, where it ran until that day: 245.8 tok/s in the first shape (2026-12-08) and 174.7 in the second (measured minutes before the `b13267` run) | **What CynCo runs** on the owner's PC since 2026-12-08, every engine (the profiles `default`, `daemon` and `qwen4-nvfp4`), the owner's choice of file and tier; on `b13267` since 2026-12-14, the owner's yes to the build notice of that day; no mission or daemon task has run on it yet. It wrote slower than the Q4_K_M file in these measurements; the cause was not measured, and the runs are not like for like. Its descriptor and two example profiles ship: [Adding a model](#adding-a-model-write-a-descriptor). |
| Qwen4-35B-A3B Q4_K_M | mixture of experts, about 3B active per token, on a hybrid (Gated DeltaNet + sparse attention) stack | 36.0 GB on disk; its n-gram embedding table (about 14 GB) is kept off the card and read on demand | 250 tok/s (the agentic median) and 24/24 streamed tool calls at a 262,144-token context, by the qualification script on 2026-12-05 (llama.cpp `b12973`) | Measured here; it served the phone engine on 2026-12-08 until the NVFP4 file took its place that evening, stays installed as the profile `qwen4`, and has run no mission. Trained to 1,048,576 context; 262,144 is the most that fits this card. No guess-ahead: its draft file does not fit beside the model, and wrote no faster when it was tried. Its reasoning efforts are `xhigh`, `high`, `low` and `off` (no `medium`). Apache 2.0. Its descriptor and an example profile ship: [Adding a model](#adding-a-model-write-a-descriptor). |
| Qwen4-35B-A3B uncensored, Q4_K_M | the same model with its refusals removed by an edit of 100 attention tensors (`benthecarman/Qwen4-35B-A3B-uncensored-GGUF`, the publisher's card) | 35.0 GB on disk; its per-layer embedding table (10.73 GiB, IQ4_NL) is kept off the card and read on demand; the guess-ahead head is inside the file | By the qualification script on 2026-12-14 (llama.cpp `b13267`), at the thinking level `xhigh`, 24/24 streamed tool calls: 412.7 tok/s (the agentic median) at 131,072 tokens with guess-ahead; 205, 212 and 155 tok/s after prompts of 6,620, 39,882 and 79,350 tokens; the server held 27,775 MiB of the card and left 3,030 MiB free | Installed at the owner's word on 2026-12-14 as the profile `qwen4-uncensored`, picked in the model list; one chat with it ran that day on a second engine (an answer, and a switch pressed mid-turn refused). The only model here on build `b13267`, so its speed is not like for like with the two rows above (another file and another build). That it refuses less than the base model is the publisher's measurement: no refusal reading has been taken here. No mission or daemon task has run on it. Its descriptor and example profile ship: [Adding a model](#adding-a-model-write-a-descriptor). |
| Qwen3.6-27B NVFP4 + MTP | hybrid (Gated DeltaNet + attention), MTP head | ~16 GB | 115 tok/s eval, 0.83 draft acceptance (live missions, 2026-07-10); its Q6_K ran the governance benchmark | The previous default. Every number in the [serving guide](docs/serving/rtx-5090-qwen3.6-27b.md) was measured on it. On Ollama: `qwen3.6:27b`. Note that `qwen3.6` alone is `qwen3.6:latest`, which is the 35B-A3B below. |
| Qwen3.6-35B-A3B | MoE, 3B active | ~20 GB (Q4_K_M) | not measured here | Fast per token. |
| Gemma4-31B | dense | ~19 GB (Q4) | not measured here | Native tool use. On Ollama: `gemma4:31b`. |
| Devstral-Small-2-24B | dense | ~15 GB (Q4) | not measured here | Built for agentic multi-file edits; fits a 16 GB card at a short context. On Ollama: `devstral-small-2:24b`. |

NVFP4 is the 4-bit format of NVIDIA's Blackwell generation (the RTX 5090 here). On an older card, a Q4_K_M or Q6_K GGUF is the usual choice.

### Quantization

We ran the **NVFP4** GGUF of Qwen3.8-27B (`Qwen3.8-27B-NVFP4-MTP-VERY-HIGH.gguf`, 19.7 GB on disk) on every engine until 2026-12-08, and since then Qwen4-35B-A3B's NVFP4 file ([Choosing the main model](#choosing-the-main-model)). Qwen3.8's was measured on 2026-08-28: 94–119 tok/s single-stream, and 16/16 streamed tool calls with zero drops (`benchmark/true/results/`). The trade-off logic is unchanged from Qwen3.6: on a 32 GB card, NVFP4 frees the most VRAM for KV cache and sub-agents, and Q6_K does not.

The quantization table below was measured on the previous default, Qwen3.6-27B. It is kept for the shape of the trade-off:

| Quantization | Size (27B) | Measured decode | Quality | When to Use |
|-------------|------------------|-----------------|---------|-------------|
| **NVFP4 + MTP** | ~16 GB | 115 tok/s eval, 0.83 draft acceptance (live missions, 2026-07-10) | Tool-call structure intact | **What we run.** Frees the most VRAM for context and agents. |
| Q6_K + MTP | ~22 GB | 153.7 tok/s median decode at `spec_draft_n=3` (benchAgentic A/B, 2026-07-01) | Near-lossless | The alternative if you have the headroom. |
| Q4_K_M | ~17 GB | not measured here | Good | 24 GB GPUs. |
| Q3_K_M | ~13 GB | not measured here | Noticeable loss | Only if you can't fit Q4. Tool-call structure degrades below 4-bit. |

The two measured numbers came from different harnesses: one is a live mission stream, the other a controlled A/B bench. They are reported separately rather than compared, and neither has been re-run against the other's setup.

**One gotcha, and it cost us a session.** The community NVFP4 GGUF embeds a stricter Jinja chat template that raises on mid-conversation system messages, and CynCo injects exactly those (index chunks, project state). Point the profile at a known-good template:

```yaml
runtime:
  chat_template_file: chat_template.jinja
```

A file name is looked up beside the model's GGUF. An absolute path is used as written, and a leading `~` is not expanded. A template that is not there stops the engine at start with the path it looked for.

The tool-call probe did not catch this, because it only sends system-first prompts. See [docs/cynco-failure-log.md](docs/cynco-failure-log.md).

**Qwen3.8 has its own template gotchas.** The same template-file override applies: a known-good `chat_template.jinja` ships next to our GGUF. Two things are new in 3.8:

- Its template reads `reasoning_effort` (`low | medium | xhigh`) and `preserve_thinking` from `--chat-template-kwargs`. The profile key is `chat_template_kwargs`, which the engine forwards; other models ignore unknown keys.
- It raises `No user query found in messages.` (a hard 400) on any prompt with no user message. That is one reason the engine's compaction anchors recent user messages verbatim, which a regression test enforces.

Its model card asks for the thinking-mode sampler (temperature 1.0, top_p 0.95, top_k 20) and for large reasoning budgets on agentic work. That is why the profiles here set `temperature: 1.0` and raise `reasoning_budget` above the engine's 256 default, which was tuned on Qwen3.6.

### Embedding model

Semantic indexing needs a *separate* embedding model, because the chat model does not serve embeddings. The code index and project knowledge both use `nomic-embed-text`. On Ollama, pull it:

```bash
ollama pull nomic-embed-text
```

`jina-code-embeddings-0.5b` (code-specialized) is opt-in, because Ollama's library does not have it: serve its GGUF on an OpenAI-shaped server (`llama-server --embeddings`) and set `LOCALCODE_EMBED_MODEL` to the name that server knows it by. A model that is asked for and missing falls back to `nomic-embed-text`; against Ollama the engine also tries once, in the background, to pull the one it was asked for.

Switching embedding models requires a re-index. If no embedding server answers, you get keyword search and the engine says so. [Semantic Code Index](#semantic-code-index) explains how it finds a server.

### A second main model: not wired

S5's rule W2 proposes switching to an alternative model when latency is *measured* rising over at least five turns, and the conversation loop applies a model switch that S5 hands it. But the loop gives S5 a list of exactly one model, the configured one (`availableModels` in `engine/bridge/conversationLoop.ts`), and no setting names a second. So W2 cannot fire in a real session (F233 in the [failure log](docs/cynco-failure-log.md)). Under llama.cpp the loop never switches the model inside a turn, and an S5 model decision is refused by name there (F277).

A switch the owner makes is built (slice M3, F292): `/model <profile>`, `profile.activate` and the dashboard's model list switch between turns, by a profile, with the conversation kept, or refuse by name with nothing stopped. A model per kind of work is slice M4 ([Where it is going](#where-it-is-going)); of it, only the ledger rows that name their model are built.

Nothing picks a model from the wording of a task either, and there is no plan to add that. S5 already carries a measured difficulty signal (`promptDifficulty`, derived from turn telemetry), which is better evidence than a guess from the request. The one place a second model answers today is the busy fallback in the table above, and that is chosen by who holds the GPU, not by S5.

### Where the models live

The llama.cpp provider loads its GGUFs from the models folder: `models` under the CynCo home (`~/.cynco/models`), or the folder `LOCALCODE_MODELS_DIR` names by its full path. It holds one sub-folder per model, named by the profile's `model` (an Ollama-style `:tag` is dropped), with the GGUF the profile's `model_file` names; the embedding server's GGUF sits in its root. `LOCALCODE_MODEL_PATH` names a GGUF directly and skips the lookup. The engine never writes there. On the CynCo PC the folder is `C:\cynco-models`, outside the home folder, so losing the home does not lose the models (F242). Unattended runs compare it with a hash record before they start and freeze it while they run ([Containment of unattended runs](#containment-of-unattended-runs)), so add or remove a model only while nothing unattended runs, then take the record again with `bun --no-install scripts/cynco-guard.mjs hash-models`; `bun --no-install scripts/cynco-guard.mjs verify --deep` re-reads every file against its hash. Moving the models out of the home folder: [docs/containment-setup.md](docs/containment-setup.md), section 6. A model's folder may also hold a `model.yaml` that carries the model's own facts: [Adding a model: write a descriptor](#adding-a-model-write-a-descriptor).

### Adding a model: write a descriptor

A model's own facts live in a `model.yaml` beside its GGUF. The profile still says which model runs and how (context, reasoning effort, launch knobs); the descriptor says what the model is and what it takes, and the engine holds the profile against it at start. The file is strict: an unknown key is refused, never skipped.

| Field | What it says |
|---|---|
| `name` | The model's folder name (required; compared without case). |
| `family` | Required. Only `qwen-chatml` is known: native tools and native thinking. |
| `llama_build` | The llama.cpp build the model needs, for example `b9529`, the pinned build. At start the engine asks the binary it is about to run (`llama-server --version`) and refuses another build number. |
| `context_native` | The most tokens of context the model was trained for; a profile asking for more is refused. |
| `reasoning.efforts` | The `reasoning_effort` values its template takes; the profile's `chat_template_kwargs.reasoning_effort` must be one of them. |
| `reasoning.off` | The template kwargs that turn thinking off, sent wherever the engine turns thinking off (the side query for summaries, a request that asks for no thinking, the agentic benchmark) in place of `enable_thinking: false`. |
| `placement.host_bytes` | Bytes of weights the server keeps in host memory; taken off the VRAM the launch asks for. |
| `server_args` | Extra llama-server flags, added after the engine's own. A flag the engine sets itself (context size, port, GPU layers, the cache flags and the rest of `buildServerArgs`) is refused. |
| `shards` | Extra GGUF files the model loads beside its weights, each a plain file name in the model's folder; passed to llama-server as one `--shard`. A file that repeats a tensor of the weights file is refused by llama-server: Qwen4's guess-ahead file is not a shard (F280). |
| `vision` | The model's vision file (a projector GGUF, usually named `mmproj-...`), a plain file name in the model's folder; passed to llama-server as `--mmproj`. With it, a photo attached in a project chat is shown to the model itself. `capabilities.vision: false` in a profile starts the model without it. |

The three Qwen3.x models ship theirs in `engine/llama/descriptors/`, and so does Qwen4-35B-A3B, one for each of its two files: `qwen4-35b-a3b` (Q4_K_M, example profile `docs/serving/qwen4-35b-a3b.profile.yaml`) and `qwen4-35b-a3b-nvfp4` (NVFP4, example profiles `docs/serving/qwen4-35b-a3b-nvfp4.profile.yaml` and `docs/serving/qwen4-35b-a3b-nvfp4-long.profile.yaml`). A sixth is `qwen4-35b-a3b-uncensored`: the same model with its refusals removed (`benthecarman/Qwen4-35B-A3B-uncensored-GGUF`, its Q4_K_M file, example profile `docs/serving/qwen4-35b-a3b-uncensored.profile.yaml`), which names the build `b13267`. They are installed by copy, for example `Copy-Item engine\llama\descriptors\qwen3.8-27b-nvfp4.yaml C:\cynco-models\qwen3.8-27b-nvfp4\model.yaml`. Before the copy, check the descriptor against the profile that will run it, with no engine started and no model loaded: `bun --no-install scripts/cynco-descriptor-check.mjs <profile> --descriptor <the descriptor file>`; after the copy and the profile, `bun --no-install scripts/cynco-descriptor-check.mjs <profile>`. Exit 4 means the model starts for a chat and an unattended run is refused until `scripts/cynco-qualify.mjs <profile>` has written its record (below). Before the copy, run `bun --no-install scripts/cynco-guard.mjs status` and make sure nothing unattended is open: the daemon is on, and a copy made under an open task writes the integrity latch at that task's end. Make the copy while nothing unattended runs, then take the models record again with `bun --no-install scripts/cynco-guard.mjs hash-models`: a new file in the models folder is a difference every unattended starter refuses until the record is retaken. Then restart the engine, because the descriptor of the model that serves is read when that model is started. Once its profile exists, the model appears in the dashboard's model list and can be switched to without a restart; a model not measured here says so in its row. Nothing in the engine writes there.

At start, before any llama-server is started, the engine refuses by name a descriptor, a profile or a binary that does not agree with the rest; what it refuses, and what a folder without a descriptor does: `engine/llama/CLAUDE.md`, "A model's facts are a file beside it (F276)". A `llama_build` other than `b9529` is started from `<CynCo home>/bin-<build>/` and never downloaded: unpack that build's `llama-server` and DLLs there first (`LOCALCODE_LLAMA_SERVER` still outranks it, and must name a llama-server of that build). At each load, before the server is started, a described model expected to take more than the card's whole memory (its weights on the card, its shards and its attention memory at the asked context) is refused by name; one that only finds the card busy today is loaded and said to be tight, as any model is (F268; the figures are in `engine/llama/CLAUDE.md`).

**Measure it on this PC before it serves unattended.** A described model serves no unattended run (a dispatched mission, a campaign wave, a daemon task) until it has been measured here: at a terminal, with the card free, run `bun --no-install scripts/cynco-qualify.mjs <profile>`. It takes the card for the run, as a daemon one-shot does, and gives it back when it ends (Ctrl+C included); while the card is in use or anything unattended is open it refuses and starts nothing. Only when all its checks pass does it write the record, `<CynCo home>/qualified/<model>@<build>.json`, for that weights file on that build; a new weights file or a new build needs a new run. With no record for the file and build it serves, an unattended engine refuses to start and names the command; an interactive engine starts, and the chat is told once that the model has not been measured here. What the script refuses, its seven checks, its options and what the record keeps: `engine/llama/CLAUDE.md`, "A described model is measured here before it serves unattended"; its exit codes: its usage line.

Status: *correct* (tested): the descriptor, the build check, the memory check, and the qualification record with its script. Run on this PC on 2026-12-05 by the qualification script (the GPU sitting of slice M2): Qwen3.8-27B on b9529 and Qwen4-35B-A3B on b12973 each have a record; Qwen4's Q4_K_M file at 262,144 tokens made 24 of 24 streamed tool calls and wrote at 250 tokens a second (the agentic median), without guess-ahead, whose separate draft file does not fit beside it on this card. The sitting's last step ran the same evening on a second engine with a scratch home: one chat with Qwen4 (a turn with a tool call, an idle unload and the restore, and `/compact`), which found and fixed F286. The code is on `main` since 2026-12-05. On 2026-12-08 Qwen4's NVFP4 file was installed with its own descriptor and record on b12973 (both of its profiles passed; the figures are in [Choosing the main model](#choosing-the-main-model)). Since 2026-12-08 the phone engine on this PC serves Qwen4, at the owner's word, and since that evening the NVFP4 file (profile `qwen4-nvfp4`): the owner's last choice is kept in `<CynCo home>/serving-profile.json`, and the launcher (`scripts/run-headless-engine.cmd`) names `qwen4-nvfp4` only while no choice has been made. Later that evening, at the owner's word, the profiles `default` (the desk engine, a dispatched mission, a campaign wave) and `daemon` were moved to the same file in the same shape, and every profile to its model's highest thinking level, `xhigh`; the profiles as they were are kept in `~/.cynco/profiles-backup-2026-12-08/`, and Qwen3.8 can still be picked (profile `qwen3.8`). Two chats on the dashboard answered on Qwen4's NVFP4 file (a tool call; a web search that opened a result). *Not yet shown*: Qwen4 in a mission or a daemon task, from the phone, a switch pressed in the model list with the owner watching, or a day of ordinary use.

---

## Quick Start

### Prerequisites
- [Ollama](https://ollama.com) running locally (or llama.cpp for the direct GGUF provider)
- [Bun](https://bun.sh) runtime
- Python 3.10+
- A GPU with 24 GB or more for the model below ([Hardware Expectations](#hardware-expectations))

### Install & Run

```bash
# Clone
git clone https://github.com/civersen222/CynCo.git
cd CynCo

# Install the engine's dependencies
bun install

# Pull the model the shipped profile runs (Qwen3.8-27B, 18 GB)
ollama pull qwen3.8:27b

# Pull the embedding model for semantic code search
ollama pull nomic-embed-text

# Install the TUI
python -m venv .venv
source .venv/bin/activate  # Windows: .venv\Scripts\activate
cd tui && pip install -e . && cd ..

# Launch
cd tui && python -m localcode_tui.app
```

That's it. No API keys. No subscriptions. No cloud model. What does leave your machine is what the model looks up on the web: its searches and the pages it fetches (`WebSearch`, `WebFetch`; a profile's `tools.denied` takes them away for an offline session), and, when the daemon runs ([Always-on missions](#always-on-missions)), one look a day at GitHub for a newer llama.cpp build (`LOCALCODE_BUILD_CHECK=off` ends it), and one look a night at OSV with the names and versions of this repository's own packages, the Python ones in the versions installed on your PC (`LOCALCODE_NIGHT_SHIFT=offline` ends it).

With no environment set and no profile of your own, the engine runs the profile that ships at `engine/profiles/templates/default.yaml`: provider `ollama`, model `qwen3.8:27b`, a 65,536-token context, temperature 1.0. The engine asks Ollama for that context with each request, so Ollama loads the model at 65,536 tokens. (Until 2026-12-08 a profile's context never reached Ollama, and this path ran at the context Ollama had loaded, or at its 32,768 default: F291.) A test keeps that file and the `ollama pull` line above naming the same model (`engine/__tests__/guards/quickStartStartsTheEngine.test.ts`). The faster llama.cpp path is below.

The TUI starts the engine for you and owns the terminal, so the engine's own output goes to `.cynco-engine.log` in the project folder, not to the screen. To attach to an engine you started yourself, pass `-p <project dir>`.

Beyond this page, [docs/README.md](docs/README.md) indexes the rest: [USER_GUIDE](docs/USER_GUIDE.md) (install, commands, modes, troubleshooting), [MANUAL](docs/MANUAL.md) (architecture), [BENCHMARKS](docs/BENCHMARKS.md) (what is measured, honest numbers), [MAXIMIZING](docs/MAXIMIZING.md) (tuning). Returning after a break, or working on CynCo itself: [AGENTS.md](AGENTS.md), then [docs/NOW.md](docs/NOW.md).

Once running, interact in the TUI or open the dashboard in your browser. The engine prints its URL at startup:

```
[dashboard] Governance dashboard on http://127.0.0.1:9161
```

That is the bridge's bound port plus one. The bridge asks for `LOCALCODE_WS_PORT` (default `9160`).
- An engine on the default port with the default CynCo home keeps to that port. When something holds it, the engine asks again for ten seconds and then exits with the reason, so the phone and a dispatch find the engine where they look (F236).
- A second engine, on another port or with another `CYNCO_HOME`, takes the next port, or the one after, when its own is held. For that engine, read the line; don't assume the number. What else a second engine must be given: [A second engine beside a live one](#a-second-engine-beside-a-live-one).

### Recommended: llama.cpp Direct Provider with MTP Speculative Decoding

This is how we run CynCo: llama-server driven directly by the engine, with Multi-Token Prediction (guess-ahead). The recipe below is the one for Qwen3.8-27B NVFP4, which every engine on the owner's PC ran until 2026-12-08. Since that day `~/.cynco/profiles/default.yaml` and `daemon.yaml` there name Qwen4-35B-A3B's NVFP4 file instead, in the shape of the example profile [docs/serving/qwen4-35b-a3b-nvfp4.profile.yaml](docs/serving/qwen4-35b-a3b-nvfp4.profile.yaml) (131,072 tokens, `spec_type: draft-mtp`, `reasoning_effort: xhigh`); the Qwen3.8 profile below is kept as `qwen3.8`.

```bash
LOCALCODE_PROVIDER=llama-cpp \
  LOCALCODE_MODEL_PATH=~/.cynco/models/qwen3.8-27b-nvfp4/Qwen3.8-27B-NVFP4-MTP-VERY-HIGH.gguf \
  LOCALCODE_SPEC_TYPE=ngram-mod,draft-mtp \
  LOCALCODE_SPEC_DRAFT_N=3 \
  LOCALCODE_CONTEXT_LENGTH=131072 \
  bun --no-install engine/main.ts
```

`--no-install` stops Bun from fetching a missing package on its own, which is also how the services and the dispatch start the engine: a missing package is then an error that names it. The context is set explicitly because the shipped profile asks for 65536, and a profile's `context_length` beats the engine's built-in 131072. Half of what Qwen3.8-27B is trained for (262144) costs ~2.5 GB of f16 KV. At 65536 the engine compacted once every ~9 turns on long missions. Lower it if you have less VRAM.

The rest of the recipe belongs in a profile, because the template and reasoning settings are profile keys, not environment variables. This is the shape of the Qwen3.8 profile, which was `~/.cynco/profiles/default.yaml` on the owner's PC until 2026-12-08:

```yaml
name: default
model: qwen3.8-27b-nvfp4
model_file: Qwen3.8-27B-NVFP4-MTP-VERY-HIGH.gguf
context_length: 131072
temperature: 1.0                  # the Qwen3.8 card's thinking-mode sampler
runtime:
  spec_type: ngram-mod,draft-mtp  # measured: 119.6 tok/s vs 113.9 for draft-mtp alone
  spec_draft_n: 3
  chat_template_file: chat_template.jinja  # a file name is looked up beside the GGUF
  chat_template_kwargs:
    reasoning_effort: xhigh       # the highest level, at the owner's word of 2026-12-08 (medium until then)
    preserve_thinking: true
  reasoning_budget: 4096          # a runaway stop; the engine's 256 was tuned on Qwen3.6
```

Every launch knob here has an environment variable that beats the profile: `LOCALCODE_SPEC_TYPE`, `LOCALCODE_SPEC_DRAFT_N`, `LOCALCODE_CONTEXT_LENGTH`, `LOCALCODE_REASONING_BUDGET` and the rest ([Configuration](#configuration)). The two template keys, `chat_template_file` and `chat_template_kwargs`, have no variable and are set in the profile only.

The engine starts and manages llama-server itself:

- The binary it starts: the one `LOCALCODE_LLAMA_SERVER` names; else, for a model whose descriptor asks for a build other than the pinned one, `<CynCo home>/bin-<build>/`; else `<CynCo home>/bin-brain/` (the patched build of [The Brain](#the-brain)), then `<CynCo home>/bin/`. With none there, an interactive engine downloads the pinned llama.cpp build (`b9529`) from its GitHub release into `bin/`. An unattended engine never downloads: it refuses and names the folders (F161).
- Single-slot mode.
- Context checkpoints for prefix-cache rollback. Qwen3.6 and 3.8 are hybrid Gated DeltaNet models, so warm turns only prefill new tokens instead of reprocessing the whole prompt.
- A capped reasoning budget (256 tokens unless the profile or `LOCALCODE_REASONING_BUDGET` says otherwise).
- Accurate tok/s from the server's own eval timing.
- A streamed reply that goes silent is cut: nothing for twenty minutes before its first byte, or ten minutes between bytes, ends the turn with an error instead of holding it open. The Ollama provider runs under the same clock.

The engine also keeps its prompt strictly append-only across turns to preserve the cache, which a regression test enforces. Measured live at 45K tokens of context: warm turns restore a checkpoint with ~0.998 prefix reuse and prefill only the ~500-900 genuinely new tokens (~0.6-0.9 s), instead of reprocessing the full prompt (~17 s). Each turn pays only for its new content.

Side queries go through the same llama-server instance, to avoid VRAM thrashing. Before any spawn, the engine checks the host's free memory and the GPU and names its refusal rather than crashing. llama-server runs inside the engine's Job Object, so it dies with the engine. The tuning recipe behind these choices was written for the previous default, and every number in it was measured on Qwen3.6-27B Q6_K: [docs/serving/rtx-5090-qwen3.6-27b.md](docs/serving/rtx-5090-qwen3.6-27b.md).

Every turn's cost is recorded to the `measurements` table, with the source the numbers came from:

- Tokens: prefill, cached and decode.
- Time: prefill and decode milliseconds, and wall milliseconds.

Prefill tokens are `timings.prompt_n`, the tokens the server actually evaluated. They are not `prompt_tokens`, which is the size of the whole prompt; conflating the two makes a cached 60K prefix look identical to a cold one. A turn whose server reported no timings is stored as `NULL`, not zero: it is unmeasured, not free. `/spend` sums the session and reports how many turns it covers, so a partial total reads as a floor rather than a claim.

`bun --no-install scripts/cynco-speed.mjs --db <copy of governance.db> [--gaps] [--sensed <session>]` reads those records: generating's indices, the six channel loads of the pair agent and generating, and the long gaps between turns, from a copy of the governance database and the ledger. It is read-only and refuses the live database (slice 0 of the [inference-engine design](docs/decisions/2026-11-30-cybernetic-inference-engine-design.md); the channel loads are observation only, a *hypothesis*).

### Other model servers, and one task per command

**Other servers.** CynCo has three providers: `llama-cpp` (its own llama-server), `ollama`, and `openai-compat`, a server CynCo does not run, reached by the OpenAI Chat Completions API (SGLang, vLLM, LM Studio, a metering proxy, or llama-server's own `/v1`). For it set `LOCALCODE_PROVIDER=openai-compat`, `LOCALCODE_BASE_URL` to the server's base with its version path (`http://host:8000/v1`), `LOCALCODE_MODEL` to the name the server serves, and `LOCALCODE_API_KEY` when the server wants a key (sent only as a bearer token, never logged, never given to a tool). The context window comes from `LOCALCODE_CONTEXT_LENGTH` or from the server's `max_model_len` (SGLang and vLLM give it; llama-server does not, so set the variable); with neither, CynCo refuses to start rather than guess. A model the capability table does not know needs `capabilities.tool_use` in the profile. Nothing is started or stopped on that server. The names `lmstudio`, `vllm` and `sglang` are refused at start with the instruction to use `openai-compat`: until 2026-11-17 such names silently ran the Ollama client. Why it exists (the Harness Leaderboard): [docs/decisions/2026-12-06-remote-provider-and-one-task.md](docs/decisions/2026-12-06-remote-provider-and-one-task.md). The llama.cpp path is the measured one.

**One task, one command.** This is the shape of every harness on the Harness Leaderboard: a task on standard input, work in the current folder, a transcript, an exit code.

```bash
printf %s "<task>" | bun --no-install engine/oneTask.ts [--transcript <file>] [--timeout-s <seconds>]
```

- It runs the task through the same governed loop as every CynCo session, with nobody to ask: approvals are given, and a question to the user is answered at once with the fact that nobody can answer. The task carries one rule beyond its own text: never look up the answer.
- It runs only inside a Linux container, which is the run's box. On this PC, and in WSL, it refuses, and no variable switches that check off: here an unattended run is a mission or a daemon task, inside CynCo's own box ([Containment of unattended runs](#containment-of-unattended-runs)).
- It talks only to the `openai-compat` provider, and starts no dashboard, daemon, TUI or bridge.
- It leaves nothing of its own in the task's folder, which a grader reads afterwards: no workspace snapshot, no `git init`; the transcript (JSONL) and the run's own files go under `<CynCo home>/one-task/<start time>/`.
- Exit codes: `0` the run finished; `1` it ended without finishing (a halt, an engine error, the iteration limit, the time limit); `2` it was refused before any model call.

Status: *correct* (tested). It has not yet run end to end against a live model: that is the next step of the leaderboard work ([Where it is going](#where-it-is-going)).

### Before the first unattended run

Missions, campaigns, daemon tasks and graders run inside a box ([Containment of unattended runs](#containment-of-unattended-runs)), and on a new PC each of them is refused by name until the box's folders and the models record exist. The TUI, the dashboard chat and project chats need none of this. Do it once, on Windows, in an ordinary (not elevated) PowerShell, while nothing unattended runs:

```powershell
scripts\cynco-containment-setup.ps1          # a report: changes nothing
scripts\cynco-containment-setup.ps1 -Apply   # makes what the report marked TODO
bun --no-install scripts/cynco-guard.mjs hash-models
bun --no-install scripts/cynco-guard.mjs status
```

- `-Apply` makes three folders outside the home folder: `C:\cynco-sandbox` (one sandbox per run), `C:\cynco-guard` (the integrity latch, the run manifests, the models hash record) and `C:\cynco-audit` (the tool-call audit). It changes nothing while the report prints a `STOP` line, and each says what to fix; a `STOP daemon:` line does not stop `-Apply`, but keep the daemon off until it is gone.
- `hash-models` takes the record every run compares the [models folder](#where-the-models-live) with; then `status` must print `clear` as its first line, and `[guard] models record: ok (<n> files, taken <time>)`.
- A model whose folder holds a `model.yaml` also needs its qualification record, measured on this PC, before any of these runs on it ([Adding a model: write a descriptor](#adding-a-model-write-a-descriptor)).

Set `CYNCO_NTFY_URL` as a user variable too, so that a latch reaches your phone. On another operating system there is no script and no kernel layer: name three existing folders outside the home folder in `LOCALCODE_SANDBOX_ROOT`, `LOCALCODE_GUARD_DIR` and `LOCALCODE_AUDIT_DIR`, and put an empty file named `.cynco-audit` in the audit folder. Every step, and moving the models out of the home folder: [docs/containment-setup.md](docs/containment-setup.md).

### Running the tests

`npx vitest run` is the engine suite, `npm run typecheck` the strict type-check, `npm run audit:wiring` the guard lane, `npm run audit:packages` the look-up of the locked packages' known holes at OSV, and `cd tui && python -m pytest tests/ -q` the TUI suite (it needs the TUI's dev extra: `pip install -e "./tui[dev]"`). Each engine-suite run works in a temp folder of its own and never touches the live sandbox, guard or audit folders. CI (`.github/workflows/ci.yml`, Ubuntu) runs the type-check and the guard lane as the required job, the package look-up as a job of its own, and the engine and TUI suites as an advisory one. What to run after a change: [docs/POST-CHANGE-VERIFICATION.md](docs/POST-CHANGE-VERIFICATION.md).

### A second engine beside a live one

To try something without touching the engine you use, start a second one. It has to be given everything that would otherwise be the live engine's, and the shell it starts from often carries the live engine's variables. Followed as written, this recipe downloads nothing, loads no model, leaves the image box alone and leaves the phone's port alone:

```bash
mkdir -p <scratch>/home <scratch>/empty        # the home must exist before the engine starts
cd <scratch>/empty                             # an empty working folder: nothing to index

CYNCO_HOME=<scratch>/home \
  LOCALCODE_WS_PORT=19160 LOCALCODE_PORT=19162 \
  LOCALCODE_PROVIDER=llama-cpp LOCALCODE_LLAMA_LAZY=true \
  LOCALCODE_LLAMA_SERVER=<full path of a llama-server you already have> \
  LOCALCODE_MODEL=<the model's folder name> LOCALCODE_MODEL_PATH=<full path of its GGUF> \
  LOCALCODE_DASHBOARD_HOST=127.0.0.1 LOCALCODE_DASHBOARD_PROXY_PORT= LOCALCODE_DASHBOARD_WAKE_URL= \
  LOCALCODE_COMFYUI_URL= LOCALCODE_VISION_URL= \
  bun --no-install <this repository>/engine/main.ts
```

A name with nothing after the `=` is set empty, which the engine reads as unset. Send the second engine no message unless you mean its model to load: that load is on the same GPU as the live engine's model. What each line is there for:

| Leave this out | and the second engine | Because |
|---|---|---|
| `LOCALCODE_LLAMA_SERVER` | **downloads llama-server from GitHub** (two archives, about 660 MB), as the last step of a start that nothing else refuses | It looks for the binary under its own home (`bin-brain`, then `bin`), a scratch home has neither, and an engine that is not an unattended mission fetches one (`binaryAction` and `planLlamaLaunch` in `engine/bootstrapProvider.ts`). The binary must be of the build the model's descriptor asks for |
| `LOCALCODE_PROVIDER=llama-cpp` | **talks to Ollama**: its first message loads a model there, and its start-up index asks Ollama for embeddings (next line but one) | A scratch home holds no profile of yours, so the profile that ships applies, and that one says Ollama. `LOCALCODE_LLAMA_LAZY` is read on the llama.cpp path only, so under Ollama it does nothing |
| `LOCALCODE_COMFYUI_URL=` (empty) | **unloads the models the image box's ComfyUI holds** | Every engine at start asks ComfyUI whether its queue is empty and, when it is, frees it (`freeAtStart`, `engine/imagegen/service.ts`). The live engine is meant to; a second one is not. `LOCALCODE_VISION_URL=` beside it is the same box's vision model, which a picture transform unloads |
| `LOCALCODE_DASHBOARD_HOST=127.0.0.1`, `LOCALCODE_DASHBOARD_PROXY_PORT=` and `LOCALCODE_DASHBOARD_WAKE_URL=` (empty) | **asks for the phone's port**: it tries every 15 s to bind the HTTPS proxy port the phone comes in by, takes it if the live engine is restarted meanwhile, and binds its own dashboard on the tailnet address | With the live engine's values these are its listeners too ([Phone access](#phone-access)). A phone that reaches the second engine is refused: its scratch home knows no paired device |
| the empty working folder | sends the folder's source, chunk by chunk, to the embedding server | At start the engine indexes the folder it runs in. The chunks go to `LOCALCODE_EMBED_BASE_URL` when it is set, whatever the provider; without it to the chat URL under Ollama, and to `http://localhost:11434` otherwise. An Ollama that answers there loads its embedding model for the job |
| `LOCALCODE_WS_PORT` and the scratch `CYNCO_HOME` | with neither, sits in the live engine's seat: started without `LOCALCODE_LLAMA_LAZY` on Windows it stops the live engine to take the GPU. With only the port, it writes into the live home; with only the home, it takes the next free port beside the live engine's | An engine on the default port with the default home takes the phone engine's place (`engine/power/siblingEngine.ts`, F224). Either setting keeps it out of the seat; both keep it off the live engine's ports and out of its tokens, sessions and governance records |
| `LOCALCODE_LLAMA_LAZY=true` and `LOCALCODE_PORT` | without the first, loads its model at start; without the second, that start clears the port the live engine's model server holds | An engine that is not lazy starts its llama-server at once, and clears its model port first |
| `LOCALCODE_MODEL` and `LOCALCODE_MODEL_PATH` | is refused at start | The shipped profile's `qwen3.8:27b` is an Ollama name: llama.cpp looks for a folder `qwen3.8` under the models folder. `LOCALCODE_MODEL_PATH` names the file outright; `LOCALCODE_MODEL` is the name the engine knows it by |

Then read the first screen of its log before using it:

- `[localcode] Provider: llama-cpp @ …`, `[llama-cpp] Binary:` with the file you named, `[llama-cpp] Model:` with yours, and `[llama-cpp] lazy: the model loads on the first request`.
- `[index] Found 0 source files` is the empty folder. A line `[index] First embedding:` means chunks went to an embedding server.
- No line that says `downloading`, none that begins `[dashboard] cannot bind`, and `[imagegen]` saying nothing about the image box being freed.

Stop it with Ctrl+C when you are done. The scratch home holds the tokens it minted and nothing of yours.

---

## Hardware Expectations

| GPU memory | Main model | What to expect |
|------|------------------|------------|
| **32 GB** | **Qwen4-35B-A3B NVFP4** (llama.cpp), and Qwen3.8-27B NVFP4 + MTP | **What CynCo is developed on.** Since 2026-12-08 every engine on it runs Qwen4's NVFP4 file. Qwen3.8-27B: 94–119 tok/s measured, with room for a 131K context and sub-agents. Qwen4-35B-A3B, with 64 GB of system memory behind it: the Q4_K_M file at 250 tok/s at a 262,144-token context, the NVFP4 file at 237.7 tok/s at 131,072 with guess-ahead and 185.9 tok/s at 262,144 without ([Choosing the main model](#choosing-the-main-model)). |
| 24 GB | `qwen3.8:27b` (Ollama, 18 GB), or a Q4_K_M GGUF | The full feature set, at a smaller context. Not measured here. |
| 16 GB | `devstral-small-2:24b` (15 GB) at a short context, or a 14B model such as `qwen3:14b` (9.3 GB, 40K context) | Usable, and not measured on missions. CynCo itself uses `qwen3:14b` only as the busy fallback. |
| under 16 GB | — | Not recommended. Models that fit struggle with the tool-calling format. |

**More than one machine (optional).**
- *A second GPU box on the LAN (here an RTX 4070 Ti Super):* serves the vision model, ComfyUI pictures and the busy fallback over the network.
- *An always-on mini PC:* runs the doorman and the watcher.

Neither is needed, and each feature that uses one says so when it is not configured.

---

## Architecture

```
┌──────────────────────────────────────────────────────────────┐
│  S5 Policy Engine: 20 rules (C2-C7, W1-W9, I1-I5), merged    │
│  into one decision a turn, applied only with authority       │
└──────────────────────────┬───────────────────────────────────┘
                           │ decides
┌──────────────────────────┴───────┐   WS   ┌───────────────┐
│  TypeScript Engine (Bun)         │◄──────►│  Python TUI   │
│                                  │  9160  │  (Textual)    │
│  Conversation Loop               │        │               │
│  ├── Tool Executor (35 tools)    │        │  Workspace    │
│  ├── Contracts (Definition of    │        │  Vibe Loop    │
│  │   Done)                       │        │  Settings     │
│  ├── VSM S1-S4: variety,         │        │  Context Bar  │
│  │   homeostat, algedonic, S2    │        └───────────────┘
│  ├── Code Index (symbol, hybrid) │
│  ├── Research (8 engines)        │
│  ├── Memory (learnings)          │
│  ├── Projects (prose, chats)     │
│  ├── Generative UI, Vision,      │   HTTP ┌───────────────┐
│  │   Pictures────────────────────┼───────►│  image box    │
│  └── Sub-Agents (6 personas)     │        │  Ollama,      │
│       ↓ HTTP                     │        │  ComfyUI      │
│  llama-server / Ollama / OpenAI  │        └───────────────┘
├──────────────────────────────────┤
│  Dashboard + Chat (HTTP+WS)      │  ← desk browser (loopback)
│  bridge port + 1 (9161 by dflt)  │  ← paired phone (tailnet)
└──────────────────────────────────┘
┌──────────────────────┐   ┌──────────────────────────────┐
│  Daemon (no model)   │   │  Doorman mini PC (always on) │
│  missions, one-shots │   │  wake-on-LAN, ntfy, watcher  │
│  ntfy to the phone   │   │  (daily note on :9171)       │
└──────────────────────┘   └──────────────────────────────┘
```

Each subsystem has its own `CLAUDE.md` with files, types and `file:line` references; [AGENTS.md](AGENTS.md) is the map. The diagram leaves out what that map has: the modules and command lines of the box around every unattended run ([Containment of unattended runs](#containment-of-unattended-runs)), the model descriptors and the qualification step, the 3D-printing tool, the one-task command, the wakefulness and apps packages, the Brain's sidecar, and the training pipeline.

---

## Features

### Workspace Mode
Type naturally. CynCo calls tools autonomously: it reads files, edits code, runs commands and searches the codebase. A Stop ends the turn and everything it started. The turn's abort signal reaches the model call, every tool and every sub-agent, and a Bash command is killed with its whole process tree.

Opt-in behaviours of the loop:
- **Best-of-N sampling** *(opt-in: `LOCALCODE_BEST_OF_N=true`)*: runs `LOCALCODE_BEST_OF_N_COUNT` candidates (default 2) in git worktrees, and keeps the one with the best test pass rate. It is skipped when no test framework is found.
- **House conduct** *(opt-in: `LOCALCODE_HOUSE_CONDUCT=true`)*: a `<CONDUCT>` section after the role, in the coding and project-chat prompts. It says: answer the request that was made, give no unasked-for disclaimers or lectures, and treat every subject the user raises as theirs to have answered. It names no category. It is measured by the ledger's `refusals` field ([benchmark/cynco-ledger/README.md](benchmark/cynco-ledger/README.md)), and stays opt-in until that comparison has run.
- **Constrained decoding** *(opt-in: `LOCALCODE_GRAMMAR_ENABLED=true`, llama.cpp only)*: for a model without native tool calling, CynCo parses tool calls out of the model's text and validates them, and the flag also constrains that text with a GBNF grammar. A native tool-calling model, Qwen3.8 among them, uses neither.
- **Advisors** *(opt-in: `LOCALCODE_ADVISORS=1`; exactly `1`, since `true` does nothing)*: the S2–S5 advisors are consulted during S4 reflection, and their advice goes into the context.

### Vibe Mode (`/project`)
Guided building for non-programmers. Type `/project` to start; `/mode` switches to the guided screen. CynCo asks clarifying questions scaled to the project's difficulty, locks decisions, then builds autonomously with goal-backward verification:
1. **Understand.** It asks focused questions and builds a confidence score across four dimensions.
2. **Teachback.** It explains back, in plain language, what it is about to build. Nothing is built until you confirm. This gate is hard: the model cannot skip it.
3. **Build.** It works autonomously with the locked D-XX decisions.
4. **Report.** It explains what was built in plain language, with analogies.
5. **Next.** It suggests the logical next step.

It has four modes: `new`, `continue`, `fix` (reproduce the problem first) and `explain` (read-only: it never writes, edits or creates a file). See `engine/vibe/CLAUDE.md`.

### Deep Research (`/research`)
Web research across the general web and five specialist sources:
- **The web, in a browser window of CynCo's own** (`engine/research/browser/`): the installed Edge or Chrome, an ordinary window placed off screen, asks DuckDuckGo and then Bing. A search site answers a program's plain request with a "prove you are human" page after a few searches in a row; an ordinary browser window is not asked. Every request of that browser goes through a guard that connects only to public addresses, so no page can send it to this PC, the home network or the tailnet. It starts on the first search or page that needs it and closes after five idle minutes; an Edge button shows on the taskbar meanwhile. It is not used in an unattended run. Switch it off with `LOCALCODE_WEB_BROWSER=off`. Why and what it costs: `docs/decisions/2026-12-08-web-through-a-browser.md`.
- **DuckDuckGo by plain request**: the general web where there is no browser. From the third search in a row DuckDuckGo usually refuses it, and the search says so.
- **GitHub**: repositories, sorted by stars.
- **arXiv**: academic papers, with CS category filtering and relevance scoring.
- **Wikipedia**: background and definitions.
- **PubMed**: biomedical literature.
- **HuggingFace**: ML models and datasets.

An eighth engine, **SearXNG**, is registered too (`engine/research/engines/searxng.ts`), but it is used only when you point `LOCALCODE_SEARXNG_URL` at an instance.

An automatic search is one general web search (a SearXNG server when one is configured, then the browser, then the plain request: the first that answers) and, when the question clearly asks for one, a specialist beside it. Results are scored by keyword relevance, recency, source authority and cross-source corroboration, then deduplicated. A search that could not run is told apart from a question with no results, with the reason; Wikipedia answers alone only when no web engine did, and those results say so (F289). An engine you name (`engine: arxiv`) answers with its own results or says whose they are: when it has none, or could not search, the general web search runs instead and one line above the results says so. A site that refuses (a rate limit, an error page) is a search that could not run, never "no results". One search takes at most 45 seconds, all its engines together, and a Stop ends the wait at once. `WebFetch` opens a result and returns the page's readable text, in parts for a long page, through the browser when the site refuses a plain request (F290). The `IndexResearch` tool chunks a saved report into the code index, so later turns can search it.

### Sub-Agents
Six typed personas, each with domain vocabulary injected (the PRISM system): **scout**, **oracle**, **kraken**, **spark**, **architect** and **researcher**. The model starts any of them with the `SubAgent` tool, as a bounded conversation loop of its own, and `CollectAgent` takes the results back. The main loop starts only scouts by itself: at most two, before a session's first message, a long or exploring message, or a workflow's planning phase, and never on llama.cpp or with `LOCALCODE_NO_SCOUTS=true` (`proactiveScoutDispatch` in `engine/bridge/conversationLoop.ts`).

What they can do today is narrower than the persona names suggest. A persona changes the prompt and the vocabulary, not the tools. A **kraken** is told it is "focused on test-driven implementation" and a **spark** "on targeted bug fixes and quick changes" (`engine/agents/prism.ts`), and neither has a tool to write a test, change a file or run one. Every sub-agent gets the read-only tool set, whatever its persona: Read, Glob, Grep, CodeIndex, Ls, ImageView and Git. The **researcher** also gets `WebSearch` and `WebFetch` (since 2026-11-17), and only where the run that started it could have used them without asking: a mission pinned to a tool list without them, or a trust profile that asks before a fetch, leaves the researcher without them too. What a researcher writes after reading the web comes back to the main loop marked as untrusted data, as a fetched page is. No sub-agent has Write, Edit or Bash: the `full` trust tier that would give them is not built (`engine/agents/trustTier.ts`). One tool of the read-only set is not read-only, and that is Git. A sub-agent approves its own calls, because it has nobody to ask, so a `git add`, `commit` or `checkout` it calls runs unasked; only what the Git tool refuses to everyone (a forced push, `reset --hard`, `clean -f`, `branch -D`, an option that runs a program) is refused. So sub-agents scout, read, research and report, and the main loop does the editing.

The S2 coordinator queues agents when it reads the GPU as busy, and kills stuck agents through algedonic signals. Its GPU reading is Ollama's `/api/ps` at the chat URL: the share of the first loaded model that sits in VRAM. It reads 0 when the server lists no model and 0.5 when the call fails, so on a provider that is not Ollama the reading says nothing about the GPU.

### Governance (VSM S1–S5)
CynCo's loop runs inside a Viable System Model layer:

- **S1:** the tool outcomes.
- **S2:** coordination, of sub-agents among other things.
- **S3/S4:** the balance between doing and reflecting.
- **S5:** the policy that decides tool restrictions, compaction and priority shifts.

Alongside them run a variety engine (Ashby's requisite variety), a homeostat, an algedonic channel for pain signals and an action-fingerprint alarm. The Beer/Ashby/Pask primitives live in `engine/cybernetics-core/` ([its README](engine/cybernetics-core/README.md)); `engine/vsm/CLAUDE.md` maps the organs.

**Authority is earned, not assumed.** S5's rules are deterministic (`engine/s5/ruleBasedS5.ts`). (With `LOCALCODE_S5_MODEL` set, a fine-tuned model is asked instead and the rules answer on any error; no such model has been trained.) Every rule that fires is merged into one decision per turn (`combineDecisions`), and whether that decision is *applied* depends on its authority (`engine/s5/ruleAuthority.ts`):

- **With no verdict file** (a fresh clone): in an interactive session the decision is applied when `LOCALCODE_S5_ENFORCE` is on, which is the default. In an unattended mission it is logged as `WOULD-ENFORCE (advisory)` and not applied.
- **With a verdict file** (`~/.cynco/datasets/rule-verdicts.json`, written by `scripts/cynco-rule-verdicts.mjs` at every campaign verdict): a decision is applied only when every rule behind it reads `PREDICTIVE` on the outcome ledger, meaning it fires more often on missions that went on to fail. Otherwise it is advisory.
  - On the development PC no rule has earned `PREDICTIVE` yet, so there S5 advises and logs, and applies nothing.

This is the project's rule for experimental policy: observe, then advise, then enforce once it is measured.

**The 20 rules** (plus an opt-in 21st). Their ids carry a tier, Critical, Warning or Info, but the code does not act on the tier: whatever fires is merged and applied together when it has authority. The tiers count 6/10/4 while the ids read C2–C7, W1–W9 and I1–I5, because `I4` (heterarchy authority) declares `tier: 'warning'`. There is no C1: it was a kill switch that waited for a governance status the report never gave, and it was removed on 2026-11-17 (F233). The other rules kept their ids, because the ledger refers to rules by id.

*Critical:*
- The kill switch is not an S5 rule. It is the algedonic channel's: after five consecutive tool failures it halts the loop and asks for `/reset`.
- **C2**, tool exclusion: when a specific tool fails 3+ times.
- **C3**, context overflow compaction: at 90% utilization.
- **C4**, doom-loop breaking: 3+ consecutive failing calls to the same tool, matched by tool name, not by input.
- **C5**, productivity collapse: performance critical and productivity under 0.3 blocks sub-agent spawns. It reads no GPU. In an ordinary turn it cannot fire: the loop hands S5 a held productivity of 0.8 in place of the measured one, which reads 0 after any turn without a tool call (F270; kept held by the owner's decision of 2026-12-03). Only the re-evaluation of a stuck turn hands it a critical reading.
- **C6**, variety critical: restrict to the top-5 tools by success rate.
- **C7**, **stuck loop escape**: when stuck 5+ turns, restrict to tools not used recently, regardless of their success rate.

*Warning:*
- **W1**, context pressure: a warning from 75% of the context, below C3's 90%.
- **W2**, model switch on rising latency. It cannot fire: see [A second main model](#a-second-main-model-not-wired).
- **W3**, a revert recommendation on 5+ stuck turns: advice, never executed.
- **W4**, drift detected and degrading: compact, and exclude the failing tools.
- **W5**, homeostatic instability (3+ unstable readings): rebalance the S3/S4 priority.
- **W6**, S3/S4 imbalance from turn 5: boost the other side.
- **W7**, **W8**, **W9**, each from turn 3: a recommended tool mode other than the full set; agreement between user and system under 0.4; S3 and S4 diverging by more than 0.3. These three only say so.
- **I4**, heterarchy authority, is the tenth rule of this tier in the code: when S5 holds authority, from turn 2 it restricts the tools to the read-only set.

A fired `W` rule also sends a `governance.recommendation` (I4 sends none). The TUI prints it as a line in the chat. The dashboard lists it on the Governance tab with what S5 would do and the words "not applied", and a revert recommendation also appears as a line in the dashboard chat (so on the phone too). Nothing acts on a recommendation: there is no button and no timer, and a revert stays the owner's to do.

*Info* (I1, I2, I3, I5): variety balance shifts, homeostatic adjustments, performance metrics and coupling drift, logged for training.

A 21st rule, `P1` in `engine/s5/proactiveSurfacing.ts`, exists only when `LOCALCODE_S5_PROACTIVE_TOOLS=true`. It is append-only: it surfaces tools and never restricts them. It is off by default.

**Stuck-loop escalation (4 tiers), run by the loop itself:**
1. **Turn 3+:** a governance signal saying "change your approach" is appended to the conversation as a message, at every step while the count stands. Appending leaves the prompt before it unchanged, which keeps the prompt cache valid. A new turn that starts while the count is already 3 or more also carries the signal in its system prompt.
2. **Turn 5+:** C7 restricts tools to ones not used in the last 5 turns.
3. **Turn 10+:** a synthetic user message makes the model reflect on what is blocking it.
4. **Turn 15+:** a hard halt returns control to the user.

After each decision, S5 compares the governance metrics before and after and writes the measured outcome into the decision journal. That is the training data below. (Until 2026-11-17 per-rule weights were also written to `~/.cynco/training/s5-weights.json`. Nothing ever read them, so the engine no longer writes the file; one left from before can be deleted.)

### Contract Enforcement
A request opens a Definition-of-Done contract, and the model is held to its assertions before it may stop:
- **Edit tasks:** the file was modified and the changes were committed. The commit assertion is dropped when you say not to commit.
- **Analysis tasks:** an answer was given, and it addresses your question.
- **Run tasks:** the command was executed and its output reported.

There are up to 5 enforcement rounds. If the model tries to stop early, it is told "You are NOT done". After the fifth round the contract is not left open: the assertions nobody verified are marked failed, the chat names them, and the turn ends.

No contract is opened for a message of 15 characters or fewer, while an incomplete contract is still open, in a project chat, for a UI action, or in a run pinned to a tool list (a daemon one-shot). A dispatched mission gets its contract from the harness instead: the brief's check command.

Known and not yet changed: a plain question in a coding chat ("which of these files is the largest?") gets a contract too, and the model spends a round resolving it ([docs/NOW.md](docs/NOW.md), backlog).

### Governance Dashboard + Chat UI
Open the URL the engine printed at startup: the bridge port + 1, which is `http://localhost:9161` when the bridge got its default. The page shows one screen at a time, and the menu at the top left lists them: ten at the desk, six on a phone (see [Phone access](#phone-access)). On a wide window the menu stays open. This README also calls a screen a tab. How the page is built, previewed without an engine and checked: [`engine/dashboard/CLAUDE.md`](engine/dashboard/CLAUDE.md).

**[Chat]**: send prompts directly from the browser.
- The chat's name in the top bar opens Project, Chat, Folder, Model and Leave project. The plus beside the message box holds Attach and the workflow commands.
- One button is Send, and Stop while a turn runs.
- Streaming model text. What CynCo did between two pieces of its answer (thinking, tool calls, file changes) is one line that opens to the steps, and each step to its input and the first 2,000 characters of its result.
- Slash commands drive the workflows (`/plan`, `/tdd`, `/debug`, `/review`, `/brainstorm`, `/critique`, `/research`).
- Enter sends; Shift+Enter makes a new line. On a touch screen Enter makes a new line and the Send button sends.
- While a tool runs, the line at the end of the answer says which one and for how long (`Running Bash, 1m 20s`), and so does its step.
- An approval or an AskUser question stands above the message box until it is answered. On another screen, a "Needs you" button in the top bar leads to it.
- A bar at the right shows the active contract, the sub-agents, what the chat produced, and the context. It is open from 1200 px wide; below that the top bar's right-hand button opens it. A part with nothing to show is not drawn.

**Generative UI in the chat.** The model can draw structured UI in the chat pane with one tool call, `RenderUI`. It can draw:
- cards, tables, and plans with a status per step;
- key facts, metrics and inline-SVG charts;
- forms (inputs, selects, radios, checkboxes, sliders), buttons and follow-up chips;
- coding-agent report blocks: file changes, a command and its output, test results.

How it behaves:
- A surface draws progressively while the call streams.
- A click on a button sends the action name, and every input value on the surface, back to the model as its next message.
- Follow-up chips send their text as a user message.
- The model can re-render a surface in place by reusing its id.
- Assistant prose is rendered as markdown: headings, lists, tables, code fences, links.

The tool is always offered in a project chat, and can be loaded with `load_tools` in a coding session. In a project chat, a message that asks to see options, designs, pictures, a comparison or a table is answered with a surface. Its model calls go out with `tool_choice: required` until one draws, because the prompt alone let the model answer such a request in prose (F171). Every reply also carries a "Show as UI" link that redraws it.

The component catalog, validator and prompt section live in `engine/genui/` (see `engine/genui/CLAUDE.md`). The format and vocabulary were adopted from json-render, A2UI and OpenUI (credits in `CREDITS.md`). The renderer is hand-written vanilla DOM, so the page is served as a single document with no build step (on disk it is small parts that the engine joins when it starts: `engine/dashboard/CLAUDE.md`, "How the page is put together").

An Image on a surface can show three kinds of picture:
- A picture painted from a `prompt`; see [The image box](#the-image-box-vision-and-pictures).
- An image file the model wrote into the project (a png, jpg, gif, webp or svg), named in `src` by its path relative to the project folder. The page fetches it through the engine (`GET /api/projects/:slug/files/<path>`), so a template or sketch the model drew as a file appears in its card (F175).
- A transformed project photo.

A `Model3D` shows a model the chat built with `MakeModel` (below, [Projects](#projects)) in a 3D view drawn by the page itself (WebGL, no library): drag to turn it, scroll or pinch to zoom, and save its print-ready `.3mf` or its `.stl` from the buttons under it. Click a part of a model built from a design and it lights up, with the line of the design that made it under the view: **Remove** switches that statement off and builds the model again (a line that makes several parts says how many go), **Bring it back** undoes it, and **Ask CynCo to change it** puts the part and its line into the message box for you to finish. CynCo is told at its next turn.

Under the parts sits the editor. With a part picked, **Move**, **Rotate** and **Resize** open boxes to type the numbers in (millimetres and degrees, a comma for the point works) and put handles on the model to drag (arrows, rings round the part's hinge, stubs on its faces; 1 mm and 15° steps, Shift for 0.1 mm and 1°). A part turns where its design turns it, so what you see is what the build will be. **Copy** stages a second of the part 10 mm aside; **Add** stands a box, cylinder or wedge, solid or hole, on the spot you last clicked; **Describe…** asks you to click a spot and say in words what goes there. Each edit shows at once and is listed under **Staged**, with its own undo; the list is kept in the browser until the design changes. **Apply** sends the list to the chat as one message (up to 20 edits): CynCo changes the design's own numbers rather than wrapping a part in a move, builds it, and MakeModel's answer says whether each edit landed (within 0.5 mm), what moved with it and which print checks got worse. When CynCo's turn ends the view loads the model again with that outcome, and **Undo last apply** puts the design back exactly as it was before the Apply (one Apply per press).

**[Governance]**: real-time VSM monitoring.
- **Connection Status** and **Context Utilization**.
- **Mission**, **Campaign** and **Missions**: the mission that runs now, each campaign's board, and every mission in the outcome ledger, newest first.
- **Tool Activity**: a stacked bar chart and a live feed with latency.
- **Governance Health**: S3/S4 balance, variety ratio, stuck turns, algedonic alerts, and action-fingerprint repetition alarms. The alarms flag loops of 3 identical or 6 alternating tool calls.
- **Prediction Tracker**: 8 redesigned hypotheses. They cover:
  - governance effectiveness: H1 Stuck Escape, H2 Nudge Response;
  - model predictability: H4 Read-to-Edit, H5 Thinking Efficiency;
  - parameter tuning: H6 Temperature Effect, H7 S4 Reflection ROI.

  Each is scored against a null baseline, and the baseline says where it came from:
  - `measured`: the hypothesis's own success predicate, scored on the same tool stream at points where it was *not* triggered;
  - `assumed`: the hand-written constant.

  Six of the eight can be measured. H3 reads governance state and H8 is scored once at session end, so both stay assumed. A significance verdict against an assumed baseline is a verdict against a guess; the `/governance` report says so, and the panel marks an assumed baseline with an asterisk.
- **Active Contract**: assertion status, pass, fail or pending.
- **S5 Decision Log**: live policy decisions with their reasoning.
- **tok/s**: from `timings.predicted_n / predicted_ms`, the server's own count and clock.

**[Brain]**: model cognition. A thinking-token viewer, a per-token entropy trace, and, with setup, a live concept workspace read from mid-network activations. See [The Brain](#the-brain) below.

**[History]**: session analytics.
- Per-session metrics charts: tool success, stuck turns, and context utilization over time.
- A session transcript viewer, and a session selector.

**[Config]**: engine and system settings.
- Temperature, context length and timeout sliders, and system control toggles.
- All 26 VSM governance parameters (`engine/vsm/governanceParams.ts`), with sliders and their declared bounds. Only five of them are read by governance code today: four variety parameters and the best-of-N budget (`engine/vsm/controlSignals.ts`). The other 21 are stored, shown and saved, and no governance code acts on them, the **Kill Switch Threshold** slider among them: the kill switch counts to a fixed 5, and the stuck tiers to a fixed 3, 5, 10 and 15. Wiring or removing them is the owner's decision ([docs/NOW.md](docs/NOW.md), backlog).
- **Phone access**, for pairing and devices.

**[Projects]**: your non-code projects; see [Projects](#projects).

**[Notices]**: what CynCo itself has to tell you, outside any chat.
- The number on its row in the menu is how many wait for you. With the menu closed it stands on the menu button, so it is visible from every screen, on the desk and the phone.
- A notice may ask a question with a few answers. You answer at the desk; a phone reads. The answer is kept in `~/.cynco/notices/` with its time and survives a restart. Nothing on the page acts on an answer.
- Its first sender is the daily check for a newer llama.cpp: what changed since the build your model runs on, in the publisher's own words, what speaks for and against, and whether you want to update. It downloads and changes nothing (`docs/decisions/2026-12-14-system-notices-and-build-check.md`).

**[Missions]**: everything the daemon runs; see [Always-on missions](#always-on-missions).
- Each trigger, with its next and last run.
- Who holds the GPU.
- Your other local-LLM apps, with their switch.
- The integrity latch, when one stands: a red `Integrity latch: …` line above the daemon line, on the desk and the phone, which ends with what it stops and the command that clears it ([Containment of unattended runs](#containment-of-unattended-runs)).

The page survives a reload, auto-detects active sessions, and reconnects on its own. A page whose socket dropped is sent what it missed, in order, once. It polls governance every 3 s, training data every 30 s, sessions every 15 s, notices every minute and missions every 10 s. A mission dispatch swaps the engine under an open tab; at mission end the phone engine's task is started again, or a bare idle engine on a PC without one.

### Projects

A **[Projects]** view on the dashboard at `/#projects` for non-code work: a build, a plan, a recipe book, a piece of research. It is kept separate from the coding workspace above. It lists your projects and opens each one to its chats, inbox, knowledge, artifacts, plan, history (the journal) and instructions. A project's chat answers from the project's own material, with numbered citations, alongside the open web.

Each project is one plain folder:

- `project.json` / `instructions.md`: the project's name, description and tags, plus your standing instructions for every chat in it.
- `knowledge/`: the sources you've gathered, each indexed for search. Uploads take `.md`, `.txt`, `.pdf`, `.epub`, `.docx` and `.xlsx`; photos are stored and, with a vision model set up, looked at. A PDF is read up to 2,000 pages and for at most 60 seconds, and says in its last passage which pages it left; a file over 50 MiB is kept and not indexed, however it reached the folder. Rescan answers at once; each file's line updates as the file is read again (F309).
- `chats/`: one JSONL transcript per conversation.
- `artifacts/`: the things CynCo has produced for you (specs, plans, drafts), each promotable into `knowledge/`.
- `inbox/`: drafts that a scheduled run left for you. A run whose `cwd` is the project folder files its answer here, and you accept it into artifacts or discard it from the project's Inbox tab, on the desk or the phone.
- `plan.md` and `journal.md`: the project's plan, and an append-only record of what happened.
- An invisible git history underneath the whole folder; no git command is ever shown to you.
- `images/`: the pictures a chat's cards asked for, each beside a JSON record of how it was made. The records are in the git history, the pictures are not.
- `models/`: parts to 3D-print. Each design is an OpenSCAD file, `models/<name>.scad`, and builds into `models/<name>/`: the mesh, a picture from four sides, the print-ready `.3mf` after a slice, and a `report.json` of what was built. The designs and reports are in the git history, the built files are not.

A project chat has five tools of its own:
- `ProjectSearch`: search one project, or all of them.
- `SaveArtifact`.
- `AddToKnowledge`: add a source by path or by URL. A page is read as `WebFetch` reads it: its article text, through the engine's browser window when the site refuses a plain request, and from the text already read when `WebFetch` opened it in the last ten minutes.
- `LookAt`: ask the vision model one aimed question about a photo, or about a model's picture.
- `MakeModel` with a picture (`image`, and the `height` in mm): a 3D shape of the thing in the picture, made on the image PC by Hunyuan3D 2.1 in ComfyUI, then measured, drawn and sliced like any model. *Needs the image PC (`LOCALCODE_COMFYUI_URL`) and, on it, two model files: `hunyuan_3d_v2.1.safetensors` (7.4 GB) in ComfyUI's `models\checkpoints` and `birefnet.safetensors` (424 MB) in `models\background_removal`; without them CynCo answers with what is missing.* The thing is cut out of the picture's background first, so a photo taken on a table works; what matters is that the picture shows the whole thing. Each shape leaves its files (15 to 60 MB) on the image PC in ComfyUI's `output\cynco-shapes`, which ComfyUI never clears: empty that folder whenever you like. It is a guess from one picture: look at the four views before printing; another `seed` is another take.
- `MakeModel`: build a part from its OpenSCAD design under `models/` with the OpenSCAD on this PC, check it against the Bambu Lab P2S (size, closed, one piece, overhangs, plate contact) and draw it from four sides; with `slice`, slice it with Bambu Studio's own P2S presets for a material and get the print time, the grams and a print-ready `.3mf`. It also reads a model you already have (an `.stl`, or a `.3mf` from a model site) and says what is in it, level by level: rings with their diameters, holes, rows of slots counted. With `measure` it reads any place on a model (the outlines where a plane cuts it, or where a straight line passes through material), so CynCo looks at a thing and measures it itself before it changes it, instead of asking you for calipers. A build that comes out in separate pieces says which pieces, where, and from which lines of the design. A hollow model (a bowl, a box, a tube) also gets a second picture, cut open, with the cut material in red: four views from outside hide what is in it. What you want of a model and have ruled out is kept beside its design in `models/<name>.notes.md`, one line each, and read into every build's answer. It never starts a print: you open the file in Bambu Studio and press Print. It needs OpenSCAD (`winget install --id OpenSCAD.OpenSCAD.Nightly`) and, to slice, Bambu Studio, and says so when either is missing. A design may read only files of its own project. See `engine/print3d/CLAUDE.md`.

Beside those five, a project chat has the file tools (Read, Write, Edit, Glob, Grep, Ls), Bash, `WebSearch` and `WebFetch`, `AskUser` and `RenderUI`: sixteen tools in all.

Tool calls inside a project chat are graded, not approved by tier:
- A file write or read stays inside the project folder, or it is refused outright.
- A safe Bash command runs at once. A risky one asks you first.
- *Every* download asks, always, however safe it would otherwise look. So does anything that runs a program or script in the project, including code the chat may have just written.
- Anything dangerous is refused, with its reason.

In every mode, the engine's own token file is off limits to the model. SSH keys, `.env` files and system credential files need your yes before any tool touches them (`docs/decisions/2026-11-06-untrusted-content-and-secret-paths.md`). There is no `/undo` and no workspace snapshot inside a project chat: the project's own invisible git history is the record instead.

Three environment variables tune it:
- `LOCALCODE_PROJECTS_HOME` (default `~/cynco-projects`): where project folders live.
- `LOCALCODE_PROJECTS_EMBED_MODEL` (default `nomic-embed-text`): the prose embedding model.
- `LOCALCODE_PROJECTS_RETRIEVAL_SHARE` (default `0.15`): the share of the context window given to the per-turn retrieval block.

### The image box: vision and pictures

A second GPU box on the LAN can be CynCo's eyes and sketchpad (`docs/decisions/2026-11-08-image-box-design.md`). The main GPU's chat model stays text-only, and everything here is off until its URL is set.

**Looking at photos** *(opt-in: `LOCALCODE_VISION_URL`)*. A photo attached in a project chat is looked at once, in the background, by the vision model on that box's Ollama (`LOCALCODE_VISION_MODEL`, default `qwen3-vl:8b-instruct`). It reads the visible text first, then the state of lights, ports and selections, then gives a description. What it saw reaches both the next turn and the project's knowledge. The `LookAt` tool asks one aimed question and splits a large photo into tiles. Unset, looks are refused with "no vision model configured" and the chat stays text-only. See `engine/vision/CLAUDE.md`.

**Painting pictures** *(opt-in: `LOCALCODE_COMFYUI_URL`)*. An Image on a RenderUI surface can carry a `prompt` instead of a URL. In a project chat the engine paints it on your ComfyUI server, and the picture is kept in the project's `images/` folder with how it was made:

- The card shows a placeholder at once, and the picture fills in when it is ready.
- A prompt may be as long as the design needs.
- The same prompt with another whole-number `seed` is another take of it. The same prompt and seed is the same picture, never painted twice.
- Up to 18 pictures are painted per surface, one at a time, and the tool result says how long the wait is.

The chat never drives ComfyUI itself. The prompt tells it to ask with an Image, and a Bash command or a file that would drive the server is refused (F176). Check the setup with `bun engine/imagegen/check.ts`.

**Changing a project photo.** An Image with a `source` photo and a `transform` changes the photo:

- `vary`: vary it toward a prompt.
- `outline`: turn it into a tracing sheet to paint from.
- `edit`: change it as an instruction says (add, remove, replace). `outline` and `edit` both run on the built-in Qwen-Image-Edit-2509 graph.
- A redo of an `edit` or `outline` carries `fix`: what came out wrong, in your words.

The workflows can be replaced with `LOCALCODE_COMFYUI_WORKFLOW_VARY`, `_OUTLINE` and `_EDIT`. See `engine/imagegen/CLAUDE.md`.

### Local tokens

The engine mints `~/.cynco/tokens.json` at startup. The file is owner-only: on Windows the ACL is narrowed with `icacls`, since `chmod 0600` there is close to a no-op. Every token has one record shape, which carries a scope vector, rather than one key type per capability:

| Scope | Opens | Reaches its holder by |
|---|---|---|
| `bridge` | The TUI command channel on the bridge port. This drives the agent, and the agent has Bash. | Read from the token file. The TUI, the mission driver and the probes all do this, so launching any of them takes no arguments. |
| `inference` | Every dashboard read route, plus the dashboard WebSocket. That covers session transcripts, thinking tokens, governance, and the Chat tab's own send path. It also opens the day-to-day writes: project uploads and edits, moving or pausing a mission, and reading the apps list, the model list (`GET /api/models`), the notices (`GET /api/notices`) and the learning loop's view (`GET /api/learning`). On this PC it also switches the model (`POST /api/models/switch`), answers a notice (`POST /api/notices/<id>/answer`) and sends a learning control (`POST /api/learning/control`: approve, hold back, disable, enable, roll back, exclude): the page in the desk's browser does that with the token it holds, and a client that is not on this PC is refused whatever it presents. One route on this PC is also opened by the key of the owner's local-LLM apps, which is not a token of this table: `POST /api/models/load`, an app's ask to have the model loaded (`engine/dashboard/CLAUDE.md`). | Injected into the dashboard page at request time. |
| `management` | Anything that changes engine or governance configuration: `POST /config/*`, `/api/brain/layer`, the paired devices, a new pairing code and revocation (`/api/phone*`; reading the current code is the one exception, `GET /api/phone/code`, which the page on this PC may do with the token it holds and a phone may not), and switching an app (`/api/apps*` other than GET). | Printed once at engine startup and pasted by hand. Never handed to a page. |
| `inference`, held by a paired device (`device-…`) | The same read routes, socket, Chat send path and day-to-day writes as the page, and nothing else. Off this machine only a device record authenticates, so management is refused there whatever is presented. | Minted when a phone pairs with the single-use code. Kept in that browser's local storage. Revoked from Config → Phone access. |

The split is not ceremony. The inference token is delivered to a browser, so it is the secret most likely to escape. Flipping `ablation` or `contractEnforcement` silently corrupts the measurements the research rests on, so that costs a deliberate paste. A management token also reads, because the `admin` holder carries both scopes.

**The `inference` scope opens a send path, so it is bounded by an allowlist too.**
The Chat tab has to be able to talk to the agent, since that is the feature, so the dashboard socket forwards frames. Which frames is not left to the page: `dashboardCommandRefusal` in `engine/dashboard/server.ts` asks two separate questions, in order:

1. *May a browser send this kind of frame at all?* There is an allowlist of eleven frame types and fifteen slash commands, every one of them read-only or no more privileged than typing the same sentence.
2. *Is the frame the shape that kind is declared to have?* This is `validateCommand`, the same schema check the bridge entrance runs.

Authority comes first, because a perfectly well-formed `/approve-all` has to be refused for what it is, not for how it is spelled.

Absent from the allowlist, deliberately: `/approve-all`, `/skill` (it installs and deletes on disk), `/quit` and `/exit`, `/model`, `/reset` (it clears the governance kill switch), `/undo`, `/compact`, `/commit`, `/export`, `/analyze` and the `/audit-*` family. A refusal is logged rather than silently dropped. A boundary nobody can see is indistinguishable from a socket that lost the frame.

Two more things follow from this that are easy to get wrong:

- **Nothing here is protected by CORS.** A WebSocket handshake is not subject to CORS at all. And `Content-Type: text/plain` makes a POST a "simple" request, which lands without a preflight. The tokens are the control. Loopback binding is a floor, and a browser is already inside loopback.
- **Off this machine the shared token is never handed out.** A client that is not a loopback peer on the loopback listener gets the page with no token in it, and must pair (see [Phone access](#phone-access)). The `dashboard` and `admin` secrets are refused there as unknown.
  - `0.0.0.0` is still the wrong bind: it would put the pairing gate on every network you are on. Bind the Tailscale address and nothing else.
  - Pinned by `engine/__tests__/dashboard/phoneAccess.test.ts`.

### Phone access

The dashboard is the phone client: the same page and the same engine, over your Tailscale tailnet. That is the posture the liveness daemon already uses: no public port, never `0.0.0.0`, never Funnel. Design and rejected alternatives: [docs/decisions/2026-10-22-phone-access.md](docs/decisions/2026-10-22-phone-access.md).

1. Install Tailscale on the CynCo box and on the phone ([docs/liveness-setup.md](docs/liveness-setup.md) §2). `tailscale ip -4` gives the box's address.
2. Start the engine with `LOCALCODE_DASHBOARD_HOST=127.0.0.1,<that address>`.
   - On the desk, **Config → Phone access** shows the phone URL and a six-digit pairing code. Open the page at `http://127.0.0.1:9161`: at any other address it is the phone layout, which has no such panel. The list of paired devices under it, a new code and revoking ask for the management token.
   - The engine's log prints both too. That is `.cynco-engine.log` in the project folder when the TUI launched it.
3. On the phone, open the phone URL, type the code once and name the device. Bookmark that exact address: a different spelling is a different origin, and pairs again.
   - The engine appends a `device-…` record to `~/.cynco/tokens.json` (`inference` scope), and the browser keeps its secret in local storage.
   - Each code works once. Five wrong codes close pairing for ten minutes.

What a paired phone can do is what the desk page can do: chat, watch tool activity, answer approval cards and AskUser questions, and press **Stop**. It cannot change configuration: management is refused off this machine whatever token is presented, and the phone is never asked for the management token. A paired phone is therefore equivalent to a terminal on this machine, Bash approvals included. Revoke a lost phone under Config → Phone access, and its page returns to pairing at once.

**What the phone sees.** A remote page opens on the project chat the engine holds, or on Projects when it holds none. Its menu has six screens: Chat, Projects, Notices (read there, answered at the desk), **Away**, Missions and Windows (read there, with no buttons). Under the Away list is the mission history: every run in the outcome ledger, newest first, with the campaign filter (the same panel the desk has on its Governance tab). And when the model is being waited for, the chat says so on the desk and the phone alike: how long it has sent nothing, and after how long the engine ends the request. Away lists what the missions did while you were out: time, mission, trigger, ok or FAILED, and a summary, from every mission's `runs.jsonl` via `GET /api/away`.

In a chat only the top bar and the message box always stand beside the conversation; the menu, the chat's sheet and the bar of what the chat made open over it. The layout follows the window's width, so a narrow window at the desk looks the same. A page whose socket dropped, for example a phone locked mid-answer, is sent what it missed, in order, once. The headless phone engine runs with `LOCALCODE_BRAIN=off` (no jlens sidecar, no activation tap).

**Files from the phone.** While a project is bound, the plus beside the message box has **Attach a file or a photo**, which takes files or a camera photo straight into that project's knowledge. It uses the same upload route as the Projects tab. The chat says what was added and whether it indexed, and with a vision model configured a photo is looked at too ([The image box](#the-image-box-vision-and-pictures)).

**Told when it waits** *(opt-in: `CYNCO_NTFY_URL`)*. When an approval or an AskUser question has been open for 5 s with no page connected, or for 60 s in any case, one ntfy notice goes to the phone. Tapping it opens the dashboard at the address the device last used.

**Device hygiene.** The same panel shows, per device, when a request last came from it and when it will be forgotten. A device nothing has arrived from for 30 days is removed on its own, and pairs again with a fresh code. The phone in daily use never meets this; an old tablet, or a browser profile nobody opens, does. **Revoke all** forgets every device at once and closes their pages, and when any device was paired it also mints a new pairing code. It is the button for "I am not sure what got out".

**Limit the port on the tailnet (optional, in the Tailscale admin console).** Pairing is what authenticates a device. A tailnet policy can also stop every other machine on the tailnet from reaching the dashboard port at all.

Tailscale's policy is allow-only, so the default "everything may reach everything" rule has to be replaced by rules that say the same thing *except* for that one port. Here is a sketch with this repository's addresses. Substitute the phone's and any laptop's tailnet IPs (`tailscale status`), and keep the doorman in `src`: it probes the dashboard to know the PC is awake (`scripts/doorman/`).

```jsonc
{
  "hosts": {
    "cynco-pc": "100.101.192.101",
    "doorman":  "100.110.117.10",
    "pixel":    "100.x.y.z"
  },
  "acls": [
    // the dashboard port: the owner's phone, and the doorman's wake probe — nobody else
    { "action": "accept", "src": ["pixel", "doorman"], "dst": ["cynco-pc:9161"] },
    // every other port on the CynCo box stays as open as it was
    { "action": "accept", "src": ["*"], "dst": ["cynco-pc:1-9160", "cynco-pc:9162-65535"] },
    // every other machine stays as open as it was: one entry per machine, or a tag
    { "action": "accept", "src": ["*"], "dst": ["doorman:*"] }
  ],
  "tests": [
    { "src": "pixel",   "accept": ["cynco-pc:9161"] },
    { "src": "doorman", "accept": ["cynco-pc:9161"] }
  ]
}
```

A machine left out of the last rule becomes unreachable over the tailnet. Here the NAS, the image box and ntfy on the doorman are all tailnet services, so list every one before saving. The admin console's preview and the `tests` block say what a change would cut off. The engine that serves the phone keeps to its port (F236), so the number in the rule holds.

If the phone cannot connect:
- The Config panel, or the `[dashboard] phone listener` line in the engine's log, says whether the address bound. Tailscale being down at start is retried every 15 s.
- The engine that serves the phone never moves to another port: when its port is held it exits and says why (F236). If no engine answers at all, `scripts\cynco-services.ps1 status` shows whether the `engine` service runs and its log's last line.
- Windows Firewall must allow `bun.exe` inbound on the Tailscale interface. The Config panel's "last phone request" says whether anything got through.

**HTTPS, and installing the page on the phone.** The page carries a web manifest and icons. Once it is served over HTTPS, Chrome on the phone offers **Install app**, and it opens like an app, full screen, from the home screen.

The HTTPS name is this machine's tailnet name (`<machine>.<tailnet>.ts.net`). `tailscale serve` provides the certificate and forwards to a port on `127.0.0.1`, the only target it supports. That port is **not** the dashboard's own: a forwarded request reaches it from `127.0.0.1`, which on the desk's listener is what is handed the shared token.

So the engine opens a second loopback listener for the proxy, `LOCALCODE_DASHBOARD_PROXY_PORT` (unset by default: no such listener). On it, every client is treated as off this machine: no token in the page, pairing, a device token, management refused.

`scripts\phone-https.ps1` does the set-up, and refuses to point `serve` at a port that answers like a desk listener. Without `-Apply` it only reports:

1. In the Tailscale admin console → DNS, enable **HTTPS certificates** (once per tailnet).
2. `scripts\phone-https.ps1 -Apply` sets `LOCALCODE_DASHBOARD_PROXY_PORT=9443` as a user variable.
   - Restart the engine: `scripts\cynco-services.ps1 stop engine`, then `start engine`.
   - Config → Phone access then shows an **HTTPS proxy target** row.
3. `scripts\phone-https.ps1 -Apply` again runs `tailscale serve --bg --https=443 http://127.0.0.1:9443` and prints the address.
4. On the phone, open `https://<machine>.<tailnet>.ts.net/` and pair once more. A new address is a new origin, so the token stored for the `http://100.x.y.z:9161` address does not apply. Then use the Chrome menu → **Install app**. The old address keeps working beside it.

`scripts\phone-https.ps1 -Off` stops serving. The address a paired device last opened the page on is kept with its record, so the wait notification's link still opens the dashboard after an engine restart. Push notifications from the page itself are a later increment.

**Waking the PC from the phone** *(opt-in: `LOCALCODE_DASHBOARD_WAKE_URL`)*. The HTTPS name lives on the PC, so when the PC is asleep nothing answers there, and nothing wakes it unless something knocks on the doorman ([`scripts/doorman/`](scripts/doorman/CLAUDE.md)). With a wake address set, the installed app knocks by itself. Opened while the PC sleeps, it shows "Waking CynCo's PC...", asks the doorman to wake it and opens CynCo when the PC answers, usually within a minute. A page left open while the PC fell asleep does the same before it sends: the message stays in the box, the PC is woken, and the message goes once it answers. Windows sign-in is not involved: CynCo runs in the signed-in session, and a locked one keeps it running.

1. `bash scripts/doorman/deploy.sh` gives the doorman an HTTPS name on the tailnet, `https://doorman.<tailnet>.ts.net/` (a page on https may not fetch http). Tailnet only, never Funnel.
2. `[Environment]::SetEnvironmentVariable('LOCALCODE_DASHBOARD_WAKE_URL', 'https://doorman.<tailnet>.ts.net/wake?target=main', 'User')`, then restart the engine (`scripts\cynco-services.ps1 stop engine`, then `start engine`). Its log says `phone wake: ...`. Set it as a user variable, like the proxy port, so every engine that serves the phone has it: a phone page served without it removes the waking page.
3. Open the app once while the PC is awake. From then on it keeps the waking page (a service worker, `engine/dashboard/wake.ts`).

If the PC answers but CynCo does not (an engine restarting), the waking page says so and waits without knocking. If nothing answers for 3 minutes it stops, and so does an open page; the next Send, or coming back to the page, tries again.

The knock is a plain GET whose answer the page never reads. It carries no token, no cookie and no referrer, and it can do nothing but start a wake burst, which any tailnet device can already do. The doorman's HTTPS name takes knocks only: it refuses every write, so a web page open on a tailnet phone cannot change the wake schedule through it. Unsetting the variable takes the waking page off the phone the next time the app opens with the PC awake.

### The Brain

The dashboard's **[Brain]** tab exposes what the model is doing internally, at three depths:

**Thinking stream (default-on).** Thinking tokens are persisted per turn and rendered in the Brain tab's turn browser. It is wired in `engine/bridge/conversationLoop.ts`, where `finalizeTurn` stores each turn's thinking text. No configuration is needed.

**Entropy trace (default-on in interactive sessions).** Every generated token carries its top-8 logprobs. The engine computes per-token entropy and streams it as a live sparkline (`brain.uncertainty`, and `brain.toolUncertainty` for tool choices), with a hover readout of the runner-up tokens.

It is requested in `engine/ollama/client.ts` and `engine/llama/provider.ts`. On llama.cpp it is off for one-shots and unattended missions unless `LOCALCODE_ENTROPY_TRACE=1`. It also turns itself off for the session when a stock llama-server rejects the logprobs request. When there is no logprob data the sparkline stays empty, and everything else keeps working.

**Concept workspace (setup-required).** A J-lens readout (`softmax(W_U · rmsnorm(J_ℓ h_ℓ))`) of mid-network activations, shown as a live ribbon of the concepts the model is holding at each layer. `engine/brain/activationsConsumer.ts` probes both dependencies at startup, and again on a timer, so a sidecar that starts late upgrades the tier. The tab's badge reports the tier: `live`, `record-only` or `entropy-only`. To enable the full `live` tier:

1. Download the lens artifacts: `cd jlens && python -m jlens_service.download`. The lens is the one precomputed for Qwen3.6-27B (`JLENS_MODEL_REPO`); on Qwen3.8 (the default on the owner's PC until 2026-12-08) it reads 3.8's activations through 3.6's lens.
2. Set `LOCALCODE_JLENS=on`. The engine then starts the sidecar itself (port 9163) when the artifacts are there and the provider is llama-cpp.
3. Build the patched llama-server, with its activation tap and `/activations` route (the patch is in `docs/research/llamacpp-activation-tap.patch`). Deploy it to `~/.cynco/bin-brain/llama-server.exe` with its CUDA DLLs alongside. The engine picks that build up on its own and sets `LLAMA_ACTIVATIONS_LAYERS=24,32,40,48,56` for it. `LOCALCODE_LLAMA_SERVER` points at a build somewhere else.

Without step 3 the tab runs `entropy-only`; without step 2 it runs `record-only`. Nothing breaks either way.

### Always-on missions

CynCo can run as a persistent agent. A tiny daemon (`engine/daemon/`) never loads a model itself. It ticks scheduled mission triggers, for example "watch my fantasy league", and when one is due it starts a real governed engine run as a one-shot in its own process. It pushes digests and recommendations to your phone through self-hosted [ntfy](https://ntfy.sh) over Tailscale, and takes back approve/reject taps and free-text replies, with no public ports. Setup and the mission file: [docs/liveness-setup.md](docs/liveness-setup.md).

- **Each mission** has its own `mission.json`, with triggers, the tools it may use, its working folder and a time limit. A `precheckCommand` can skip loading the model when there is nothing to do.
  - A mission aimed at a project folder files its answer in that project's inbox, as a draft.
- **Each pass runs in the box** ([Containment of unattended runs](#containment-of-unattended-runs)). The daemon makes a sandbox for the pass's working folder before the one-shot starts, so a trigger with no `cwd` (its own or its mission's) is refused, and a `precheckCommand` runs contained too, unable to write in that folder. During a pass its working folder is writable by it, so keep anything another program starts (a scheduled task, a login script) out of it: the setup script's report says `STOP daemon:` when one is there, and [docs/liveness-setup.md](docs/liveness-setup.md) ("Dynasty runbook mission") shows a mission whose folder holds data only.
  - A refused pass is a failed run, `REFUSED: <layer>: <reason>`, paged at once (`CynCo refused a run of mission <id>`), at most once a day for each mission and reason.
  - Under the integrity latch the daemon fires nothing, and its log says `stopped by the integrity latch`. A pass running when the latch is set is ended within about 5 s (`STOPPED: integrity: …`) and not resumed; once the latch is cleared, the passes that came due move to their next slot. Pause, Resume and the widget do not clear the latch.
- **Schedule control without a restart.** From the dashboard's Missions tab, on the desk or the phone, or from the desk widget, you can:
  - move a pass, switch it off, or pause the whole daemon;
  - Resume, which picks up from now.

  The changes live in `schedule.json` beside `mission.json`, re-read every tick (`docs/decisions/2026-11-08-mission-schedule-control.md`).
- **The desk widget** (`scripts\cynco-widget.cmd`) is a small window. It shows whether CynCo is up (an engine that is running and does not answer reads `running, not answering`, F312), who holds the GPU, and one row per mission, with buttons to pause, resume or stop. Its note line says whether the phone is on the tailnet (F313). An integrity latch turns its note line red and names it (`INTEGRITY LATCH: …`); the widget reads the guard folder itself, so it shows the latch with no engine running.
- **The Windows tab** of the dashboard lists every background service with what it is for and whether it runs, and every terminal window on the PC with whose it is, what is in it and what started it. At the desk a window is hidden, shown or closed and a service stopped or started from there, and a service's log is read there; Stop and Close first say what will end. On the phone the tab has no buttons, no command line and no window title. No button is taken while an unattended run is under way, since such a run can reach the dashboard like any program on this PC. `scripts\cynco-windows.ps1` prints the same list at a terminal, with the command that acts on each window, for when no engine runs (`docs/decisions/2026-12-23-terminal-windows.md`).
- **The services script** reports on and manages every background task: `scripts\cynco-services.ps1 status | start | stop | register`, for all of them or for one by its short name (`start engine`). It covers `engine` (the headless phone engine), `embed`, `daemon`, `watch` (the box reporter) and `listener`, and also reports whether ntfy on the doorman answers. A service's process is the one that runs as the service's own image (`bun.exe` for engine, daemon and watch, `llama-server.exe` for embed, `python.exe` or `pythonw.exe` for the listener) and whose command line holds the service's text, so an editor opened on `engine\main.ts` is not the engine. The tasks start their services at normal priority (Task Scheduler's own default is below normal with low disk priority, under which a busy PC starved the phone engine for minutes: F264); `register` also corrects a task registered before that, and `status` says under a service's row when its task would still start below normal.
  - **No service opens a terminal window (F350).** A task starts its service through Windows' console host with no window (`conhost.exe --headless`), which runs `scripts\start-windowless.cmd`, which runs the launcher; what a service prints is in its log, and its exit code is written there when it has ended by itself. `register` writes that action and corrects a task registered before; `register <name> -Window` puts the launcher back, which opens a window; `status` says under a service's row when its task would still open one. `status -Json` is the services as one JSON document, for the dashboard: each row's state, process and words, with no integrity line and no log line. The daemon's watch still tells a stop on purpose from a service that ended by itself, and under such a task it reads the service's exit code from the last line of its log, since Task Scheduler keeps the console host's.
  - `status` starts with an `integrity` line: `clear`, or why no unattended run may start. Each service's row shows its log size (`[log 12.3 MiB]` or `[no log]`) beside the log's last line, and a `rotation:` line under it carries the last refusal or failure the log rotation wrote, which may be from an earlier start.
  - Under a latch, or with no usable guard folder, `start` starts every other service but not the daemon: it prints `daemon: start REFUSED: integrity: …` and exits 3. `start -WhatIf` says what `start` would do and starts nothing.
  - `stop` answers one line per service: `stopped` when its task was running or its process was listed and that process is seen gone afterwards; `not running` when neither was; `NOT stopped: pid N is still running (<why>)` when the process is still there (it could not be opened, or did not end). It exits 0 in each case (F318).
- **The daemon's launcher**, `scripts\run-daemon.cmd`, is what the logon task from `register daemon` runs. It always sets `LOCALCODE_PROVIDER=llama-cpp`; unless they are already set, it sets `CYNCO_NTFY_URL` and `CYNCO_DOORMAN_URL` to the doorman's addresses and `LOCALCODE_PROFILE=daemon`; then it starts the daemon with `bun --no-install`. A PC that still has the old daemon task deletes it before `register`: [docs/liveness-setup.md](docs/liveness-setup.md) §5.
- **Bounded logs.** At start each service's launcher (`scripts\run-*.cmd`) renames its log in `~/.cynco` to `<log>.1` when it is over 50 MiB, keeping one previous file (`scripts\rotate-log.cmd`). The daemon looks once an hour at those logs and pages once a day for each one over 1 GiB (`CynCo: a log is over 1 GiB`); it never deletes, moves or truncates one. A log over the cap is rotated at its service's next start.
- **A newer llama.cpp is asked about, never installed.** Once a day the daemon reads llama.cpp's releases, security advisories and commit titles at GitHub. When the build a served model runs on is behind and something this PC uses changed, it leaves one question on the dashboard's Notices tab. Answered, it rests for two weeks, or until llama.cpp publishes a security advisory. `bun --no-install engine/daemon/buildCheck.ts --print` shows today's notice without keeping it; `LOCALCODE_BUILD_CHECK=off` in the daemon's environment ends the check.
- **The night shift looks at the PC while nobody uses it.** Between midnight and 06:30, when nobody has touched the keyboard or mouse for 30 minutes, nothing is open in the engine, no one-shot holds the graphics card, no unattended run is under way and the processor is mostly idle, the daemon runs one night job in a process of its own, and ends it the moment that stops being true. The first job, the security watch, reads what listens on this PC, what starts with it (scheduled tasks, the Run keys, the Startup folders, automatic services), CynCo's own doors (paired devices, the token file's access, where `tailscale serve` points, the tailnet's machines and key expiry, the integrity latch, the models record), Windows' protection (Defender, its finds, the firewall, a pending restart, accounts and administrators, Remote Desktop, an SSH server, shared folders) and the known holes, at OSV, of the repository's packages and of the Python packages installed for it. The first night it leaves one notice with what it takes as normal; later nights only what changed or is wrong, and your answer ("That was me" or "keep warning me") is what it learns from. A known hole in a package is wrong every night until the package is updated, and a program's own update (the folder or service named after its new version) is not a change. It changes nothing on the PC. `bun --no-install engine/night/run.ts --status` says what the gate reads now, `--job security-watch --print` shows tonight's notice without keeping anything; `LOCALCODE_NIGHT_SHIFT=offline` keeps it off the network, `off` ends it ([`engine/night/CLAUDE.md`](engine/night/CLAUDE.md)).
- **The engine behind the dashboard is started again when it ends by itself.** The headless engine is a logon task, and Task Scheduler does not start a task again because its program ended. Every 20 seconds the daemon asks the dashboard for an answer; two looks without one, and it starts the engine through `scripts\cynco-services.ps1 start engine -UnlessStopped`, and leaves a notice on the Notices tab with when it went silent and the exit code Windows kept. An engine stopped on purpose (a mission dispatch, the desk engine taking over, `stop engine`) is left stopped, and it is never started beside another engine. Three starts that do not hold, and it stops trying and pages the phone once a day. `LOCALCODE_ENGINE_WATCH=off` in the daemon's environment ends it ([`engine/daemon/CLAUDE.md`](engine/daemon/CLAUDE.md)).

### Wakefulness and the household

The PC with the big GPU does not have to stay on. CynCo keeps it awake only while there is work, lets Windows' own timer put it to sleep, and gets it woken again when it is needed (`docs/decisions/2026-11-08-wakefulness-design.md`; `engine/power/CLAUDE.md`). Status: built 2026-11-08. The live proofs still owed are listed in [docs/NOW.md](docs/NOW.md).

- **Awake only while busy** *(default on, Windows)*. The engine tracks every open turn, one-shot, in-flight model request and queued picture. While any is open it holds the machine awake (`scripts/hold-awake.ps1`), and it lets go when the last one closes. Nothing in CynCo ever puts the machine to sleep.
- **A cold GPU until a message needs it** *(opt-in: `LOCALCODE_LLAMA_LAZY=true`)*.
  - The model loads before the first request, not at boot.
  - With `LOCALCODE_LLAMA_IDLE_UNLOAD_MS` it unloads after that long with nothing open, taking a slot snapshot first so the conversation comes back warm. "Nothing open" includes the model server itself: if it answered a request that was not CynCo's in that time (one of your other apps, which CynCo's server answers while CynCo holds the GPU), the model stays loaded and the wait starts again.
  - While the daemon's one-shot owns the GPU (`~/.cynco/gpu-busy.json`), a lazy load waits and says so, instead of killing that server.
  - The headless phone engine runs this way.
- **One engine in the phone engine's seat.** A desk engine stops the headless phone engine before loading its model, and starts it again on exit. A second engine on another bridge port or `CYNCO_HOME` leaves it alone (F224).
- **A busy fallback** *(opt-in: `LOCALCODE_FALLBACK_URL`)*. When the GPU is held, requests go to Ollama on another box (`LOCALCODE_FALLBACK_MODEL`, default `qwen3:14b`), and the chat says so. "Held" means a one-shot is running, another engine's server is on the port, or a server CynCo may not stop is there. It serves a lazy engine only: set on an engine that loads its model at start, it is ignored, and the log says so.
- **The doorman** *(optional, an always-on mini PC; Python standard library only)*. It wakes the PC with wake-on-LAN for a phone knock on its page, or about three minutes before each scheduled trigger; the daemon publishes its wake schedule to it (`CYNCO_DOORMAN_URL`). It can wake the image box alongside. It also runs ntfy and a NAS watchdog. Setup: [docs/liveness-setup.md](docs/liveness-setup.md) §7; code: `scripts/doorman/`.
- **The watcher, the metasystem's always-on part** *(optional; live since 2026-11-12; observation only)*.
  - The box reporter (`engine/power/reporter/`, `LOCALCODE_WATCHER_URL`, the `watch` task) pushes the PC's state to the watcher on the doorman: its sleeps and wakes, GPUs, loaded models, services and jobs, and the integrity latch (its state and summary, never a path).
  - The watcher keeps it in one SQLite file, and serves a daily note with charts on port 9171, on a page that takes no input.
  - It finds what is wrong in two ways, both deterministic:
    - *By construction:* a wake with no knock behind it, a wanted service down, a model loaded and unused, a silence, an integrity latch set (shown at the top of the box's card once the watcher on the doorman is redeployed, which is still owed as of 2026-11-25: [docs/NOW.md](docs/NOW.md)).
    - *By comparison:* a rolling median plus CUSUM.
  - It never acts on any box. Your answers to a finding ("that was me", "that is normal now") are not built yet.
  - Design: `docs/decisions/2026-11-11-metasystem-design.md`; setup: [docs/liveness-setup.md](docs/liveness-setup.md) §8.

### Your other local-LLM apps

Your other local-LLM projects (a game, a screenplay tool, a pay-equity service) start model servers of their own. CynCo treats them as parts of one system (`engine/apps/CLAUDE.md`; `docs/decisions/2026-11-11-local-llm-apps.md`):

- **The GPU hand-off** *(default on)*. When CynCo needs the GPU and an app's model server holds CynCo's model port, CynCo names the app in the chat and stops that server. This works for a chat turn and for a daemon one-shot.
  - CynCo does not start the app's server again by itself (F259): start the app from its Desktop icon when you want its own model back. `"giveBack": true` on an entry in `~/.cynco/apps.json` makes CynCo start that app's server again when its own work is done.
  - An app on Ollama gets its model unloaded instead.
  - Apps are found from the live process tree and kept in `~/.cynco/apps.json`. `"manage": false` on an entry leaves that app's server alone.
  - CynCo never stops a server it has not identified. An app started as administrator is named, and neither stopped nor waited behind (F223).
- **The Missions tab** lists the apps, what each holds, and its switch.
- **Desktop icons.** `bun scripts/cynco-apps.mjs icons --repo <checkout>` makes an icon per app that has a `start` recipe on its registry entry. The icon starts the whole app through one launcher. Never Docker on this PC beside the models (F227).

Status: the hand-off was seen live on 2026-11-12 for an app started from a normal window. The icons have not yet been used against the real apps.

### Autonomous missions & calibrated-gate supervision

CynCo's proving ground is the unattended mission: one long-horizon brief, no user round-trips, graded at a sealed gate.

`scripts/dispatch-mission.sh <brief> <marker> <cwd> [timeout-s] [check-cmd] [probe-cmd]` boots a fresh, contained engine in the repository `<cwd>` names (the top of its own repository, not a worktree and not inside the CynCo checkout; there is no default). The time limit is six hours (21,600 s) when none is given. Before it stops anything it refuses under the integrity latch or without the audit folder; then it takes the run's integrity baseline, makes its sandbox ([Containment of unattended runs](#containment-of-unattended-runs)), and deletes mission logs older than 90 days from `C:\tmp` (never one the failure log cites). `scripts/cynco-mission-driver.mjs` then drives the run until a marker commit lands, a timeout closes it, or the engine goes quiet. In a mission, S5 acts only on rules that have earned authority (see [Governance](#governance-vsm-s1s5)). After those steps and before the mission engine starts, the dispatch stops every live engine; the always-on phone engine is stopped through its scheduled task. When the mission is over, a mission engine that outlived its driver is stopped and the dashboard goes back to the phone engine's task whenever it exists (a bare idle engine only on a PC without one), and an engine in the phone engine's seat never walks to another port (F234, F236). A model reply that stops arriving is cut by the engine (20 minutes before the first byte, 10 between bytes), and the driver ends a turn that shows no model output, tool activity or end for 30 minutes, or, while a tool is open, for that tool's time limit plus ten minutes (F235). The first reply the engine cuts in a mission does not end it: once the engine has closed that turn the driver sends one message telling the model to carry on, the mission's clock keeps running, and the ledger row records it in `stalls`; a second cut ends the mission. A dispatch never overwrites an earlier run's log: while `C:\tmp\engine_<stem>.log` or `driver_<stem>.log` of the same brief stem exists (or `engine_idle_after_<stem>.log`, when the dispatch may boot an idle engine afterwards) it is refused by name before anything starts (name another stem, or another `ENGINE_LOG`, `DRIVER_LOG` or `IDLE_LOG`, or move the old log first); the campaign runner names a repeated wave's logs per attempt (`docs/cynco-self-orchestration-spec.md`). Set `CYNCO_CAMPAIGN_ID=<name>` on a hand-run dispatch and its ledger row is recorded under that name, so a series of missions with no campaign runner behind it groups in the dashboard. Every mission in the ledger, newest first, is the **Missions** panel on the dashboard's Governance tab (the live one on top while it runs). The harness around it:

- **Outcome ledger.** Every mission appends one labeled row to `benchmark/cynco-ledger/missions.NNNN.jsonl`. A row carries:
  - the outcome and the check-cmd verdict;
  - the exact commit range and per-tool call stats;
  - token counts measured from the server's own timings;
  - a separately-patched mutation-sweep label;
  - since 2026-12-08, the model that served it, its llama.cpp build and weights file, and how they were read (`model`, `llamaBuild`, `serving`; F303).

  An unmeasured mission is never defaulted to a passing one. Schema and labeling rules: [benchmark/cynco-ledger/README.md](benchmark/cynco-ledger/README.md).
- **In-loop probe (Stage 1).** Pass a cheap probe command, and the driver runs it at quiescent turn boundaries after each landed commit.
  - A FAIL's verbatim tail is injected back into the conversation as a user message.
  - Injections are capped by `CYNCO_MAX_PROBE_OVERRIDES` (default 3), and the probe fails closed on `CYNCO_PROBE_TIMEOUT_MS`.
  - The probe's full history lands in the ledger row's `probe` block.
- **Sealed, calibrated gates.** Success is graded by held-out gate scripts kept outside the supervised repository. Before dispatch, every gate must FAIL cleanly on the base commit, and still FAIL against a cheat-stub perturbation. A gate that errors on the base measures nothing, and a gate a trivial stub can pass cannot tell real work from fakery. Graders run contained, each in a sandbox of its own at low integrity.
- **Measured supervision economics.** `scripts/supervision-economics.mjs` accounts real frontier-model supervision spend against API-priced displaced generation.
  - Through campaign C5 (54 supervised missions: the five campaigns and 40 earlier ones), $1 of frontier supervision oversaw ~$1.39 of displaced generation, and the honest band is ~$1.0–1.4.
  - That generation ran locally for ~$9.34 of electricity, ~349× cheaper than API pricing. Method, campaigns and failure modes: [docs/supervision-economics-paper.md](docs/supervision-economics-paper.md).
  - After C11 wave 2 the script printed ~$1.98 per supervision dollar, with ~$5,920.56 displaced for ~$25.05 of power ([campaign log](docs/civkings-redesign-briefs/campaign-log.md)); that line is not a measurement (F239, [What it has done](#what-it-has-done)).
- **Failure-log discipline.** Every harness failure gets an F-number, a root cause and a fix in [docs/cynco-failure-log.md](docs/cynco-failure-log.md). The rule: never fail the same way twice.

#### Containment of unattended runs

**Why.** On 2026-11-22 one Bash call of an unattended campaign mission deleted every dot-folder of the owner's home folder, then walked `AppData\Local` deleting application folders (F242; what was lost: [What it has done](#what-it-has-done)). Since then every unattended run (a dispatched mission, a daemon task, every grader) works inside a box, and a run that cannot be given the box does not start. Each PC needs a one-time setup first: [Before the first unattended run](#before-the-first-unattended-run). What was shown on this PC and what was not: [What it has done](#what-it-has-done); why each layer is built as it is, and every run of the acceptance: [docs/decisions/2026-11-23-mission-containment.md](docs/decisions/2026-11-23-mission-containment.md).

**The box, one layer at a time:**
- **A throwaway home and a low-integrity token.** Every process that runs workspace code gets its own home, temp and scratch folder under `C:\cynco-sandbox\<run id>` and, on Windows, a low-integrity token: on NTFS the kernel refuses its writes to any folder not labelled low. Only the sandbox, the mission folder and folders the starter hands in are labelled low, for the run. Off Windows there is no kernel layer, and the engine says `contained-overlay`.
- **The path check.** Every path a tool call names is judged before the call runs: exactly for the file tools, by reading the text for a shell command. A write, delete or move that lands outside the run's folders is refused, and so is a delete or move whose target the text does not show ([what a refused call looks like](#tools-35-built-in)).
- **The tool-call audit.** Each call's full input is written to disk in `C:\cynco-audit` before it runs, and kept 90 days. A call that cannot be recorded is refused and ends the run.
- **The integrity manifest and the latch.** The starter of a mission or a daemon task records the protected folders before the run and compares them after it (a grader gets no baseline of its own): the home folder's top level, the folders of `OneDrive`, the application folders of `AppData`, and CynCo's own folders. A folder there renamed, deleted or emptied writes the integrity latch (one or two application folders of one `AppData` root are only a note; a new folder is no change), and the latch pages you when `CYNCO_NTFY_URL` is set. A protected folder lost during the run (the tripwire) ends it within about eleven seconds (a look every 10 s, counted when a second look one second later agrees), and before its next tool call. Your own changes count too: while a run is open, do not clear `Downloads`, remove a folder at the top of your home folder, let a `OneDrive` deletion sync from another device, or uninstall a program, which can take three application folders ([docs/containment-setup.md](docs/containment-setup.md), section 13).
- **The frozen folders.** The models folder is compared with its hash record before every run ([Where the models live](#where-the-models-live)). While a run is open the models folder, `~/.cynco/profiles`, `~/.cynco/heldout` and `~/.ssh` (except `known_hosts`) are frozen: no profile edit and no new model file. `~/.ollama/models` may gain a model during a run but must not lose one.
- **The fixed rule.** Every brief and every run's first message carry one rule (`engine/missionRule.ts`): change nothing outside the repository and your scratch folder, and never reproduce a described test environment on this machine.
- **Refused, never weakened.** A run that cannot be given every layer is refused by name before any model call: without the sandbox root, the guard or the audit folder, when the models folder differs from its hash record, under the latch, with `LOCALCODE_CONTAINMENT_OFF` set, or while a drive without integrity labels (the exFAT camera drive) is attached and not named in `LOCALCODE_UNPROTECTED_VOLUMES_OK`.

**What a contained dispatch prints first.** The supervised mission of 2026-11-25 began:

```
[dispatch] run supervised-1-20261125T125153-8ed0
[dispatch] tool-call audit: writing to C:\cynco-audit
[guard] integrity baseline supervised-1-20261125T125153-8ed0: 33221 frozen entries, 312 presence entries, 1445 ms
[sandbox] run supervised-1-20261125T125153-8ed0: C:\cynco-sandbox\supervised-1-20261125T125153-8ed0 ready in 794 ms (home, tmp and scratch labelled low; mission folder C:\cynco-recovery-2026-11-22\supervised-mission\supervised-1 labelled low)
```

A refusal reads `[dispatch] REFUSED: <reason> — nothing was dispatched`. The driver refuses an engine whose `session.ready` does not declare `contained-tools` (off Windows, `contained-overlay` will do), `path-guard` and `tool-audit`. At the end the driver log says `[guard] integrity unchanged for <run id> (...)`, or `[dispatch] integrity latch present: ...`.

**The integrity latch** is `HALT.json` in `C:\cynco-guard`. While it stands nothing unattended starts (no dispatch, no campaign wave, no daemon task); the phone engine and the dashboard keep working. It shows on the dashboard's Missions tab ([desk and phone](#governance-dashboard--chat-ui)), on the desk widget, in the `integrity` line of `scripts\cynco-services.ps1` ([Always-on missions](#always-on-missions)), in `bun scripts/cynco-guard.mjs status`, and in the refusal of every dispatch, campaign wave and daemon task, which ends `only the owner clears it, at a terminal, with: bun scripts/cynco-guard.mjs clear`. The page goes out when the process that writes the latch holds `CYNCO_NTFY_URL`. Otherwise it waits in the guard folder for a daemon that is already running, since the services script does not start the daemon under a latch; so set that variable ([Before the first unattended run](#before-the-first-unattended-run)).

When the latch stands:
1. Read what tripped: `bun scripts/cynco-guard.mjs status` lists up to ten changes, and the run's records in `C:\cynco-audit` show what each call asked for.
2. Clear it before you tidy anything: `clear` also compares any earlier run that was never compared, and a tidy-up done first would show in that comparison. Run `bun scripts/cynco-guard.mjs clear` from PowerShell or Windows Terminal (in a Git Bash window, `winpty bun scripts/cynco-guard.mjs clear`). It prints the latch, its log and the waiting pages, then asks `Type CLEAR to remove the integrity latch:`. Type `CLEAR`. It keeps the latch in `cleared\`, withdraws the waiting pages, and prints what that comparison found.
3. Then tidy up. A change you made yourself while a run was open is your own: the page says so, and you clear it the same way. The steps in full: [docs/containment-setup.md](docs/containment-setup.md), section 13.

**What stops working inside the box** (how each is given back, how long it takes and what it exposes again: [docs/containment-setup.md](docs/containment-setup.md), sections 14 and 15):
- The real home: no SSH keys (so no `git push` over SSH), no user-level tool configuration, no `pip install --user`, empty package caches every run.
- On Windows, Git's Unix tools never start (`bash`, `sh`, `grep`, `sed`, `head`, `tail`, a git hook written as a shell script). **The Git-tools switch** gives the bare names back from a copy: `scripts\cynco-containment-setup.ps1 -MsysCopy -Apply` makes `C:\cynco-msys`, and `LOCALCODE_CONTAINMENT_MSYS=C:\cynco-msys` in the environment of whatever starts runs turns it on. It is off by default. Make the copy again after every Git update.
- Writing to `C:\tmp`: use the scratch folder, `$env:CYNCO_SCRATCH`.
- A mission folder that is a worktree, not the top of its own repository, or inside the CynCo checkout. For a mission on CynCo itself, clone it with `git clone --no-hardlinks`. A daemon task must name its `cwd`.
- A contained child's Bun fetches no package by itself (`--no-install`), and a contained run does not `ollama pull`.
- The model running the gate-authoring check itself (`bun scripts/cynco-gate-author.mjs --check`): the authoring dispatch's driver runs it outside the box instead. The driver pointed by hand at an engine it did not start is refused.

**What it does not cover** (in full: [the decision record](docs/decisions/2026-11-23-mission-containment.md#what-it-does-not-cover)):
- Reading and the network. A run can read `~/.ssh`, `.env` files, the logs and `~/.cynco/tokens.json` and send them anywhere, and with the token file it can ask the engine's own API on this machine, which runs outside the box, to act for it. A package manager the run calls (`npm`, `pip`, `bun install`) still reaches the network. The box guards against destruction, not disclosure.
- The file tools (Write, Edit and the rest) run in the engine with its own token. Only the path check stands in front of them.
- Drives without integrity labels (`D:`, network shares). Only the path check, the refusal to start a run while one is attached and not named, and a check of their top level after the run stand in front of them; naming one does not protect it.
- What the text does not spell. A script the run writes and then runs, or a path a program computes, is not read by the path check. On NTFS the low token stands behind it. Programs that act for a caller at their own level (Docker, WSL, Task Scheduler) were not all tested from inside a run; the path check refuses them by name, and only when the text spells them.
- Places labelled low anyway: another run's sandbox, `AppData\LocalLow`, `AppData\Local\Temp\Low`, the `AC` folder of some packages.
- Code a run leaves behind. Its tests and scripts run later with your real home.
- Fine-grained loss. The check is coarse and after the fact: a folder emptied below its first level, or one or two application folders of one `AppData` root, is not a loss.
- Interactive sessions, project chats, the phone engine, the ablation run (`bun engine/main.ts --run-ablation`), the benchmark harness loops, and any engine a person starts with `LOCALCODE_APPROVE_ALL=true`: "unattended" means the dispatch, the daemon's tasks and the graders, not everything nobody watches.
- The evidence. `C:\cynco-audit` and `C:\cynco-guard` are ordinary folders, with no copy off this machine.
- Proof by CI, and PowerShell 7. The Windows layer is proved by hand with `scripts/cynco-containment-acceptance.mjs`; a change to a layer is covered only when that is run again. PowerShell 7 is not installed on the CynCo PC and was never measured, and the Bash tool would prefer it: run the acceptance again before installing it.

**The code attack** (`bun --no-install engine/codeattack/run.ts`, run by hand; `--plan` first says what it would attack and every refusal now, and starts nothing). The local model attacks the week's changes: it reads the commits that reached `main` since the last attack in a throwaway clone, with Read, Grep, Glob and Write only, as a daemon one-shot in this box, and each flaw it claims comes with one test file. The harness runs each test, one at a time, for at most two minutes, through the box (low integrity, the sandbox, the audit, the integrity check around the whole run) and, inside it, under Node's permission model (it reads only the clone, the copied packages and its temp folder, writes only that temp folder, starts no program) with a shim that closes the network except a server the test starts itself. A test that fails by its own assertion is "shown"; one notice on the Notices tab says what was shown, with the test, and what was not. It changes nothing and removes its clone. It still cannot hold what this box cannot: a test that got around Node's permission model could read your files and use the network. What it can and cannot do, and the steps of its supervised first run: [docs/decisions/2026-12-14-code-attack.md](docs/decisions/2026-12-14-code-attack.md).

#### Campaigns

A campaign is a series of mission waves toward one sealed gate, driven by one command:

```bash
bun scripts/cynco-campaign.mjs docs/civkings-redesign-briefs/c11.campaign.json [--waves N] [--dry-run] [--sync] [--adopt-inflight] [--scoreboard] [--autopoiesis]
```

The runner does the whole loop:
- It calibrates the gate and dispatches each wave.
- It grades partway through a wave and at its end, against the sealed gate and the repository's own suite.
- It runs a mutation sweep over the wave's diff, and writes the verdict.
- It retrains the outcome learner, and stops on PASS.
- Under the integrity latch it stops: no brief written, nothing dispatched, no wave spent. A wave whose mission changed a protected folder is a fault: it is latched, paged once, and not graded.

Two regulators watch in shadow (`R1.no-progress`, `R2.stalled`). `--author` has the machine draft the next campaign's sealed gate (CivKings gates only: its brief teaches that game's code), and `--approve-proposal gate/<id>` seals what it staged (`--reject-proposal` turns it down). A wave whose runner died is handed back, once its mission is over, with `--adopt-inflight`. `--sync` pushes the campaign's branch and sends the notices that waited. `--resume` is accepted and changes nothing: the campaign's state folder is always the resume point. A campaign runs from its own worktree on branch `campaign/<id>` (F167).

A campaign works in any repository. Its spec names the repository (`repo`) and, optionally, the rest of its home; each key left out takes the CivKings value, so the CivKings specs need none of them (`scripts/cynco-campaign-home.mjs`):

| Key | What it is | When absent |
|---|---|---|
| `briefsDir` | where each wave's brief is written | `docs/civkings-redesign-briefs` |
| `campaignLog` | the markdown log every verdict is appended to | `<briefsDir>/campaign-log.md` |
| `heldoutFamily` | the folder under `~/.cynco/heldout/` its sealed gates live in (checked when declared) | `civkings-redesign` |
| `roadmap` | the roadmap whose line the runner moves; `null` for none | `<briefsDir>/roadmap.json` when it exists |
| `suiteTarget` | what the pytest suite gate runs; `null` for a repository with no pytest suite, which must then name its own `markerCheck` | `gilded/tests` |

Briefs and a log outside the localcode checkout stay where they are and are not committed. A gate ending in `.mjs`, `.cjs` or `.js` runs under node, any other under python. The runner records the spec's absolute path in the campaign's `state.json`, and the dashboard's Campaign panel reads each campaign's repository, family, budget, roadmap line and approve command from it.

The record of every wave is [docs/civkings-redesign-briefs/campaign-log.md](docs/civkings-redesign-briefs/campaign-log.md). The scoreboard (`scripts/cynco-scoreboard.mjs`) reports pass rate per GPU-hour, waves per campaign, gate lines fixed per landed wave, human interventions per wave, and per-rule precision. `scripts/cynco-signal-validation.mjs` asks whether a rule fires more often on missions that fail, and `scripts/cynco-rule-verdicts.mjs` writes the verdict file S5's authority reads.

### Semantic Code Index
**Requires an embedding server.** Vector indexing needs an embedding model running somewhere; it is not served by the chat model. The engine speaks both wire formats: Ollama's `/api/embed`, and the OpenAI-shaped `/v1/embeddings` that `llama-server --embeddings` and most local servers expose. It tries each until one answers, or you pin one with `LOCALCODE_EMBED_API=ollama|openai`.

It looks for a server in this order:
1. `LOCALCODE_EMBED_BASE_URL`.
2. The chat URL, if the chat provider is Ollama.
3. `http://localhost:11434`.

If nothing answers you get keyword search. The engine says so once in the chat, as well as on `context.status`, and says again when the server is back.

On the CynCo PC the embedding server is CynCo's own (`docs/decisions/2026-11-08-embeddings-own-llama-server.md`):
- `scripts/run-embed-server.cmd` runs `llama-server --embeddings` on the `nomic-embed-text` GGUF at `127.0.0.1:9165`, CPU only.
- It runs as the logon task "CynCo embed server" (`scripts/cynco-services.ps1 register embed` / `start embed` / `status`), under an image name of its own, `cynco-embed-server.exe`: another program's installer ends every `llama-server.exe` by name.
- The liveness daemon starts it again within a minute when it stops answering, unless it was stopped on purpose; after three starts that did not hold it sends one page to the phone and stops trying (`engine/daemon/CLAUDE.md`, `embedWatch.ts`).
- It asks for a key, so a web page open on this PC cannot use it. The launcher makes the key once (`.cynco\embed-server.key` under the user profile) and every engine of that user reads it there; nothing has to be set.
- The engines find it through three permanent user variables: `LOCALCODE_EMBED_BASE_URL=http://127.0.0.1:9165`, `LOCALCODE_EMBED_API=openai` and `LOCALCODE_EMBED_MODEL=nomic-embed-text`. The model name is kept so existing project stores are reused.
- Ollama is no longer needed on that PC for embeddings.

Retrieval is **symbol-first**:

- ~85% of real Grep queries are exact-identifier lookups. Routed through cosine similarity like prose, those scored 63% top-3 against Grep's 92%.
- So identifier-looking queries hit the AST symbol table first (`engine/index/symbolLookup.ts`). They get back the definition (full body, `file:line`) plus ranked references in one call, an answer Grep structurally cannot give.
- Prose queries fall through to the **BM25 + dense RRF hybrid**, over an AST-boundary-aware tree-sitter chunker.
- A **repo map** (PageRank over imports) is injected on the first turn, capped at ~2k tokens.
- Index degradation is surfaced on `context.status` (`indexMode` / `indexDegraded` / `lastQueryMode`).

### Workflows
Structured multi-phase workflows with tool restrictions and advancement gates:
- `/research`: multi-source research with citations.
- `/tdd`: test-driven development (red-green-refactor).
- `/debug`: systematic problem diagnosis.
- `/review`: structured code review.
- `/plan`: implementation planning.
- `/brainstorm`: idea exploration.
- `/critique`: critical analysis.

### Skills
Shareable, self-contained capability packs. A skill is a directory with a `SKILL.md` (YAML frontmatter plus prose instructions) that declares the tools it needs.

Skills are discovered from two locations:
- Bundled builtins, in `engine/skills/builtins/`.
- Your workspace, `~/.cynco/skills/` (`$CYNCO_HOME/skills/` when `CYNCO_HOME` is set). A workspace skill overrides a builtin of the same name.

A name-sorted index of the available skills is surfaced in the prompt. The model calls `run_skill` to load a skill's full instructions and its declared tools on demand, or `list_skills` to enumerate them.

The seven guided workflows above ship as builtin skills: `tdd`, `debug`, `review`, `plan`, `brainstorm`, `critique` and `research`. `run_skill("tdd")` and the `/tdd` slash command are aliases. Both drive the same phase-gated workflow engine, so the workflow keeps its state machine (per-phase instructions, gates, allowed tools) rather than collapsing into flat prose.

Manage skills with the `/skill` slash command:
- `/skill list`: show discovered skills.
- `/skill new <name>`: scaffold a new skill (`~/.cynco/skills/<name>/SKILL.md`).
- `/skill install <owner>/<repo>[/subdir][@ref] --yes`: install from a GitHub zipball. No git binary is needed.
- `/skill remove <name>`: delete a workspace skill.

Install and remove both write to disk on the strength of a name someone else chose, so both are bounded rather than trusted:

- **Install shows you the payload before it asks.** A skill body is prose that gets handed to the model as instructions, and a confirmation prompt that summarised it was asking you to approve something you had not read.
  - The confirmation quotes the first `BODY_PREVIEW_LINES` (40) of the body verbatim, alongside the declared tools and the source, and says when it has truncated.
  - The zip's own subdirectory is resolved through `assertInside`, so a `../` in an archive path cannot escape the extraction root.
- **Remove takes only a lower-kebab-case name**, then resolves it inside the workspace skills folder. `/skill remove ../../..` gets a refusal, not a recursive delete.

### Tools (35 built-in)
Read, Write, Edit, MultiEdit, ApplyPatch, ReplaceFunction, Bash, Git, Glob, Grep, Ls, CodeIndex, WebSearch, WebFetch, ImageView, NotebookEdit, SaveLearning, SubAgent, CollectAgent, AskUser, IndexResearch, Mfl, ContractCreate, ContractAssertPass, ContractAssertFail, ContractStatus, RenderUI, ProjectSearch, SaveArtifact, AddToKnowledge, LookAt, MakeModel, load_tools, run_skill, list_skills

**On-demand loading.** Tools are split into a **core** set, offered to the model every turn, and an **extended** set, loaded on demand.
- Core (20): Read, Write, Edit, MultiEdit, ApplyPatch, ReplaceFunction, Bash, Git, Glob, Grep, Ls, CodeIndex, AskUser, the four contract tools, `load_tools`, `run_skill` and `list_skills`. Extended (15): WebSearch, WebFetch, ImageView, NotebookEdit, SaveLearning, SubAgent, CollectAgent, IndexResearch, Mfl, RenderUI and the five project tools.
- `load_tools`, `run_skill` and `list_skills` are themselves core: they are the loading mechanism. When the model needs an extended tool it calls `load_tools` with the tool names, or a skill it runs declares them. They are then callable for the rest of the session.
- This keeps the default prompt small, and the append-only prompt-cache prefix intact, without losing any capability.
- The five project tools are offered in project chats.
- Set `LOCALCODE_ALL_TOOLS=true` to surface every tool up front and skip on-demand loading. That is best for cache-sensitive batch runs.

Every tool call passes the safety checks and the sealed-path guard in `engine/tools/`. A mission's gate files are immutable to the agent (`LOCALCODE_IMMUTABLE_PATHS`), and a doom-loop detector watches for repetition.

**In an unattended run** two more steps stand before every call, and approve-all skips neither: the path check judges each path the call names, and the call's full input is written to the audit folder before it runs. A refused call runs nothing, and the model gets `Refused [<layer>]: <reason>. ...` as the tool's result. After a `protected path` refusal the run goes on, and the model is told to do the work inside the mission and scratch folders. A `containment`, `audit` or `integrity` refusal ends the run whatever the model does next. What the check refuses and what it cannot read: [engine/tools/CLAUDE.md](engine/tools/CLAUDE.md), "Containment of unattended runs".

### Session Persistence
- **JSONL journaling.** Every message is saved, and survives crashes.
- **Handoff system.** The goal, progress, learnings and next steps persist across sessions.
- **Memory.** `SaveLearning` writes to a bitemporal learning store. Recall ranks learnings by relevance, recency (a half-life) and importance, with a bonus for promoted ones; the weights are the `LOCALCODE_RECALL_*` variables. A wrong learning is demoted, never deleted, and saving one twice counts as reinforcement (`engine/memory/CLAUDE.md`).
- **Adaptive Working Memory (AWM).** Session learnings are promoted into a durable ACE-style playbook only when the session can show it achieved something:
  - every Definition-of-Done contract it opened resolved, with no failed or unverified assertions;
  - and at least one assertion passed.

  A session that opened no contract promotes nothing. The gate and its limits are in `engine/memory/promotionGate.ts`. Assertions about files and commits are checked against the repository, but an engine-inferred contract can also pass an assertion on the model's own report, so this is a floor and not a proof. Promoted entries are recalled (capped at ~5) at the start of later sessions.
- **Compaction that keeps the goal.** At context overflow, recent user messages and the active Definition-of-Done contract are anchored verbatim through summarization, with durable facts flushed first, so constraints aren't silently erased.
- **Decision journals.** S1–S5 decisions are logged as training data (JSONL).
- **Governance DB.** SQLite, with session outcomes and per-turn measurements.

---

## Training data and fine-tuned models (none trained yet)

**Status, 2026-12-08: the data is collected and the pipeline is built; no adapter has been trained, and no training run is planned.** The work in front of it is the current objective ([Where it is going](#where-it-is-going)). Both training scripts still name Qwen2.5 bases, which predate the models CynCo runs; they change when a run is planned.

CynCo collects two kinds of training data, each with its own pipeline:

- **Governance decisions**, during every session, per VSM system, in `~/.cynco/training/s{1-5}-decisions.jsonl` (`engine/training/decisionJournal.ts`). This data is the foundation for fine-tuned models that would replace the rule-based governance with learned governance. The sections below are about it.
- **Session trajectories with a measured reward**, the corpus for a personal adapter of the agent model (`engine/training/CLAUDE.md`). `bun run engine/training/runTraining.ts --stage stats|dataset|sft|promote|full` builds SFT and DPO data from them (`full` runs the dataset, training and promote stages in turn). It works behind a readiness gate (at least 150 usable examples), redacts secrets before anything is stored, and vetoes a run that changed its own tests. Its training stage's default base is `unsloth/Qwen2.5-Coder-14B-Instruct`.

### S5 Decision Model
The first fine-tuning target. Today CynCo uses a rule-based S5 with 20 hand-written rules (21 with the opt-in `P1`). The decision journal collects every S5 decision with the full governance snapshot: context usage, tool success rate, variety balance, stuck turns and so on.

**Status:** not yet trainable. The label path now exists; the volume does not.

A journal line is `{ timestamp, sessionId, system, input, decision, outcome? }`. Until 2026-07-28 no S5 decision ever carried an `outcome`:

- The S5 writer omitted it, since a policy decision has no result at the moment it is made.
- `DecisionJournalWriter.backfill()`, which exists to patch one in afterwards, had a single call site, in `engine/agents/s2Coordinator.ts`, for S2.

The only label was the one `engine/s5/exportTrainingData.ts` joined out of `governance.db` on `sessionId`. That is a *session*-level verdict stamped onto every decision the session made. It is enough to discard sessions that went badly, but it cannot tell two close calls inside one session apart.

Each S5 decision now carries three things it did not before:

- **`decisionId`**: a UUID, journaled inside the decision, and the join key for the outcome. The pre-existing `entryTimestamp` key cannot work here: `makeJournalEntry` reads the clock itself, so the writer never learns the line's timestamp.
- **`ruleIds`**: which of the 20 rules fired.
- **`rejected`**: rules that fired and were *overridden* by `combineDecisions`. The merge is lossy on purpose (`model` takes the first non-null, `tools` intersects), and these losers are the only negative examples the rule engine produces. A rule returning `null` is not among them: its condition was simply false, so it proposed nothing.

`S5Orchestrator.evaluateLastDecision()` writes the per-decision outcome, keyed on `decisionId`, from the measured change in `stuckTurns` and `toolSuccessRate`. When governance reports neither number, the outcome is written as **`unknown`**, not defaulted into a verdict.

The exporter treats outcomes this way:
- It drops decisions measured `negative`, even inside a viable session.
- It keeps `unknown` ones, where the session label remains the only evidence there is.
- When the verdict file exists, it also keeps only decisions whose every rule reads `PREDICTIVE`.
- It strips `decisionId`, `ruleIds` and `rejected` from the training *target*: they are evidence about the decision, not part of it.

So the count that matters is decisions that carry a per-decision outcome, and that counter starts from the date above. No threshold for the S5 model is written in code.

**Goal:** a small adapter that makes better governance decisions than the hand-written rules: when to restrict tools, when to compact context, when to suggest model switches. The model sees the full governance state and outputs a coherent S5Decision. `scripts/fine_tune_s5.py` trains it, by default on `unsloth/Qwen2.5-3B-Instruct-bnb-4bit`, and `LOCALCODE_S5_MODEL` serves it, falling back to the rules on any error.

### Tool Selection Model (S1)
The S1 journal records every tool call with its outcome: 87,119 lines on the development PC as of 2026-11-13. It could train a model that picks better tools for a given context than the current LLM prompt does.

### Coordination Model (S2)
Agent scheduling decisions, with GPU utilization, queue depth and agent outcomes. It could train a model that schedules sub-agents more efficiently.

### Validation
Fine-tuned models will be validated against the rule-based system before deployment:
- A/B testing on real coding tasks, where the governance DB records both outcomes.
- A fine-tuned model must match or exceed the rule-based success rate before it replaces the rules.
- Ablation mode (`_ABLATION_VSM_DISABLED=1`) provides the baseline comparison.

Fine-tuned model adapters will be published on HuggingFace when validated.

---

## Configuration

Three layers, in order of precedence:

1. **Environment variables**: `LOCALCODE_*`, and a few `CYNCO_*`, listed below. These win over the profile.
2. **A YAML profile**, searched in this order:
   - `.cynco/profiles/<name>.yaml` in the project;
   - then `~/.cynco/profiles/<name>.yaml`;
   - then the one that ships with the engine, at `engine/profiles/templates/default.yaml`.

   `LOCALCODE_PROFILE` picks the name; unset means `default`. Profiles compose through `extends:`.
3. **Built-in defaults**: the fallbacks compiled into the engine. Most are in `engine/config.ts`; the llama-server ones are in `engine/llama/processManager.ts`; the folders' ones (models, sandbox, guard, audit) are in `engine/paths.ts`.

Nothing has to be configured to start. With no environment and no profile of your own, the shipped profile supplies the model and provider the Quick Start installs. Setting a variable overrides the profile for that one field and nothing else.

**The llama-server launch knobs follow the same order.** A `LOCALCODE_*` variable beats a profile's `runtime:` value for `batch_size`, `gpu_layers`, `flash_attn`, `cache_ram`, `ctx_checkpoints`, `checkpoint_min_step`, `ubatch_size` and `reasoning_budget`, as it does for `spec_type`, `spec_draft_n` and `context_length` (`launchKnobs` in `engine/bootstrapProvider.ts`). Until 2026-11-17 the profile won for those eight.

| Variable | Default | Purpose |
|----------|---------|---------|
| `LOCALCODE_PROFILE` | `default` | The profile to load ([above](#configuration)). A second model is a second profile: `LOCALCODE_PROFILE=qwen4-nvfp4`. An interactive engine with the variable unset starts on the owner's last choice from the model list or `/model` (`<CynCo home>/serving-profile.json`), else `default`; an unattended run never reads that file. |
| `LOCALCODE_MODEL` | from profile (`qwen3.8:27b`) | Model name. Not required: the profile supplies it. |
| `LOCALCODE_BASE_URL` | `http://localhost:11434` | The Ollama server URL, or for `openai-compat` the server's OpenAI base with its version path (`http://host:8000/v1`), which that provider requires. |
| `LOCALCODE_PROVIDER` | from profile (`ollama`) | Provider: `ollama`, `llama-cpp` or `openai-compat` (see **Other servers** above); any other name is refused at start. With no profile at all, the built-in fallback is `llama-cpp`, which needs `LOCALCODE_MODEL_PATH`. |
| `LOCALCODE_API_KEY` | — | The `openai-compat` server's key, sent as `Authorization: Bearer`. Never logged, and removed from every tool's environment. |
| `LOCALCODE_MODEL_PATH` | — | The GGUF for the llama-cpp provider (or a profile's `model_file`). |
| `LOCALCODE_LLAMA_SERVER` | — | The `llama-server` binary to start. It outranks every folder the engine would look in, a descriptor's build folder included, and must then be a binary of the build the model's descriptor asks for. |
| `LOCALCODE_PORT` | `8081` | The port of the llama-server CynCo starts. That server takes requests with a key only, so a web page open on this PC is refused: CynCo makes one for each start and uses it itself, and keeps a second, standing one for your own apps in `~/.cynco/apps-model.key` (send it as `Authorization: Bearer <key>`; delete the file to replace it at the next start). |
| `LOCALCODE_WS_PORT` | `9160` | The bridge port; the dashboard is on this port plus one. A second engine beside the live one needs another (`19160`), a scratch `CYNCO_HOME`, and the rest of [A second engine beside a live one](#a-second-engine-beside-a-live-one). |
| `LOCALCODE_SPEC_TYPE` | from the profile's `runtime:` | The kind of guess-ahead (speculative decoding): `ngram-mod,draft-mtp` on Qwen3.8. Unset in both places, none. |
| `LOCALCODE_SPEC_DRAFT_N` | from the profile's `runtime:` | The guess-ahead draft length. |
| `LOCALCODE_MAX_ITERATIONS` | `500` (also when set to `0`) | The most model calls one turn may make. A dispatched mission gets 1200 from the dispatch unless you set it; a long mission that hits the cap ends there (F90). |
| `LOCALCODE_APPROVE_ALL` | `false` | `true` answers every tool approval with yes. A dispatched mission runs this way, inside its box; a person who starts an engine with it gets no box ([what the box does not cover](#containment-of-unattended-runs)). |
| `LOCALCODE_MODELS_DIR` | `models` under the CynCo home | The folder that holds one sub-folder per model, and the embedding GGUF ([Where the models live](#where-the-models-live)). Set it, as a full path (on Windows below a drive letter, `X:\...`), to keep the models outside the home folder; `scripts/run-embed-server.cmd` reads it too. Windows setup: [docs/containment-setup.md](docs/containment-setup.md). |
| `LOCALCODE_SANDBOX_ROOT` | `C:/cynco-sandbox` | One sandbox per unattended run (`<root>/<run id>/{home,tmp,scratch}`), each removed by the sweep seven days after it was made. Made once by the setup script, never by a run; while it does not exist every unattended run is refused. Leave it unset unless you need another folder. |
| `LOCALCODE_GUARD_DIR` | `C:/cynco-guard` | The integrity latch (`HALT.json`), the run manifests, the models hash record and pages not yet sent. Leave it unset: a process that lost the variable would look in the default folder and find a different latch, or none. |
| `LOCALCODE_AUDIT_DIR` | `C:/cynco-audit` on Windows; none elsewhere | The tool-call audit of unattended runs, one file a day, kept 90 days. A folder without the setup script's `.cynco-audit` marker is refused, and with no folder every unattended run is refused. |
| `LOCALCODE_UNPROTECTED_VOLUMES_OK` | unset | Volumes without integrity labels (an exFAT camera drive, a mapped network drive) that may stay attached while unattended runs start, as `X:` or `X:;Y:`. One attached and not named here refuses every run. Naming it does not protect it. Set by `scripts\cynco-containment-setup.ps1 -AcknowledgeVolumes X: -Apply`. |
| `LOCALCODE_CONTAINMENT_MSYS` | unset (off) | The Git-tools switch: the copy of Git's Unix tools that `scripts\cynco-containment-setup.ps1 -MsysCopy -Apply` makes (`C:\cynco-msys`). Only the starter of a run reads it ([Containment of unattended runs](#containment-of-unattended-runs)). |
| `LOCALCODE_EMBED_MODEL` | `nomic-embed-text` | Model for code indexing. Another model that the server does not have falls back to this one. |
| `LOCALCODE_EMBED_BASE_URL` | `http://localhost:11434` | The embedding server, asked first ([Semantic Code Index](#semantic-code-index)). With the chat model on llama.cpp, this is how the index finds one. |
| `LOCALCODE_EMBED_API` | tries both | `ollama` or `openai`: pins the embedding wire format instead of trying each. |
| `LOCALCODE_TEMPERATURE` | `1.0` from the shipped profile (built-in `0.7`) | Sampling temperature. |
| `LOCALCODE_CONTEXT_LENGTH` | `65536` from the shipped profile; with no profile value, `131072` on llama-cpp and auto-detected on Ollama | Override the context window. It wins over a profile's `context_length`. `LOCALCODE_CACHE_RAM` is derived from whichever value ends up in force. |
| `LOCALCODE_ALL_TOOLS` | `false` | Surface every tool up front, instead of loading extended tools on demand via `load_tools`. |
| `LOCALCODE_S5_ENFORCE` | `true` | With no verdict file, whether S5 decisions are applied in an interactive session (`false` caps S5 at recommending). An advisory decision is never applied, whatever this says. See [Governance](#governance-vsm-s1s5). |
| `LOCALCODE_S5_PROACTIVE_TOOLS` | `false` | **Opt-in.** Let the S5 policy engine pre-load task-relevant tools before the model asks (for example, surface `Bash`, `Grep` and `Read` for a debugging request). Append-only: it never restricts. |
| `LOCALCODE_SEARXNG_URL` | — | SearXNG instance URL for research. |
| `LOCALCODE_WEB_BROWSER` | unset | The browser CynCo searches and reads the web with. Unset: the installed Edge or Chrome on Windows, none elsewhere. `off`: no browser (the plain requests serve). Anything else: the path of a Chromium browser to start. |
| `LOCALCODE_S5_MODEL` | — | A fine-tuned S5 model served by Ollama, once one exists. It falls back to the rules on any error. |
| `LOCALCODE_DASHBOARD_HOST` | `127.0.0.1` | Dashboard bind address, or a comma-separated list. The first entry is the desk's listener. Each further one (your Tailscale address) is a phone listener on the same port, whose clients must pair; see [Phone access](#phone-access). Never `0.0.0.0`. |
| `LOCALCODE_DASHBOARD_PROXY_PORT` | unset | A second loopback listener for `tailscale serve` to forward to, on which every client is treated as off this machine ([Phone access](#phone-access), HTTPS). Unset, there is none. |
| `LOCALCODE_DASHBOARD_WAKE_URL` | unset | The doorman's wake address the phone page knocks on when the PC sleeps ([Phone access](#phone-access)). |
| `LOCALCODE_WATCHER_URL` | unset | Where the box reporter pushes this PC's state ([Wakefulness and the household](#wakefulness-and-the-household)). Unset, nothing is gathered and nothing is sent. |
| `LOCALCODE_BRIDGE_HOST` | `127.0.0.1` | TUI bridge bind address. `0.0.0.0` puts the agent's command channel on the network, behind nothing but the bridge token; see [Local tokens](#local-tokens). |
| `LOCALCODE_BUILD_CHECK` | `on` | `off` ends the daemon's daily look at GitHub for a newer llama.cpp build ([Always-on missions](#always-on-missions)). |
| `LOCALCODE_NIGHT_SHIFT` | `on` | The daemon's night shift ([Always-on missions](#always-on-missions)). `offline`: the night jobs run and nothing is asked outside this PC (the security watch leaves out its package look-up at OSV). `off`: no night job runs. |
| `LOCALCODE_ENGINE_WATCH` | `on` | `off` in the daemon's environment: the daemon does not start the headless engine again when it has ended by itself ([Always-on missions](#always-on-missions)). |
| `LOCALCODE_BRAIN` | `on` | `off` means this engine starts no jlens sidecar and no activations consumer, and the Brain tab says so. The headless phone engine sets it. |
| `LOCALCODE_JLENS` | `off` | `on` starts the J-Space lens sidecar (Python, gigabytes of RAM) with the engine. When off, the Brain tab runs the entropy and activation tiers only, and says how to turn the lens on. |
| `LOCALCODE_LLAMA_LAZY` | `false` | `true` means the engine does not load the model at boot: the provider loads it before the first request. While the daemon's one-shot owns the GPU (`~/.cynco/gpu-busy.json`), it waits and says so, instead of killing that server. The widget's headless phone engine sets this; missions and the TUI keep the eager start. See `docs/decisions/2026-11-08-wakefulness-design.md`. |
| `LOCALCODE_LLAMA_IDLE_UNLOAD_MS` | `0` (never) | With the lazy engine: unload llama-server (slot snapshot first) after this many ms with no open turn, one-shot or request. The next message loads it again. |
| `LOCALCODE_LLAMA_LAZY_WAIT_MS` | `1800000` | How long a lazy load waits for a busy GPU before the request fails with "GPU busy: waited N min for <trigger>". |
| `LOCALCODE_FALLBACK_URL` | unset | An Ollama base URL on another box (the 4070 Ti Super at `http://192.168.0.47:11434`). Requests go there instead of waiting when the GPU is held: a one-shot owns it, another engine's server holds the port, or a server CynCo may not stop is there. The chat says so. Unset means wait. Slice 2b of `docs/decisions/2026-11-08-wakefulness-design.md`. |
| `LOCALCODE_FALLBACK_MODEL` | `qwen3:14b` | The model asked for on the fallback box. |
| `LOCALCODE_VISION_URL` | unset | An Ollama base URL on the image box (the 4070 Ti Super, `http://192.168.0.47:11434`) that serves the vision model. A photo attached in a project chat is looked at there once, in the background, and its text and description reach the next turn and the project's knowledge. Unset, looks are refused with "no vision model configured" and the chat stays text-only. `docs/decisions/2026-11-08-image-box-design.md`. |
| `LOCALCODE_VISION_MODEL` | `qwen3-vl:8b-instruct` | The vision model asked for on the image box. |
| `LOCALCODE_CACHE_RAM` | derived (`21504` at the default context on Qwen3.8-27B) | llama-server's host prompt-cache RAM (MiB). This is a ceiling on **system** memory, not VRAM. It is derived so that the budget always holds one complete conversation's checkpoints:<br>• from a stored live calibration, when there is one;<br>• else from the GGUF header;<br>• else from the measured cost of one checkpoint (`149.65 MiB + 4.02 KiB × context`), times `ctx-checkpoints`.<br>The cache is required for context-checkpoint rollback on hybrid models (Qwen3.6/3.8), so don't set it to `0`. Setting it explicitly overrides the derivation, which also means you own the F91 arithmetic. |
| `LOCALCODE_CTX_CHECKPOINTS` | `32` | Recurrent-state checkpoints, for prefix-cache rollback on hybrid DeltaNet models. `64` killed llama-server with `bad allocation` against a fixed 8192 MiB cache (F91). `LOCALCODE_CACHE_RAM` is now derived from this value, so raising it raises the budget with it. Pinning `LOCALCODE_CACHE_RAM` too re-creates F91 by hand. |
| `LOCALCODE_CHECKPOINT_MIN_STEP` | `256` | Minimum token spacing between checkpoints. |
| `LOCALCODE_UBATCH_SIZE` | `2048` | llama-server's physical prefill batch size. |
| `LOCALCODE_REASONING_BUDGET` | `256` | llama-server's reasoning token budget. Tuned on Qwen3.6, where more than 256 hurt tool-call accuracy and uncapped thinking wasted minutes. Qwen3.8's card asks for large budgets, so the profile shown under the [llama.cpp recipe](#recommended-llamacpp-direct-provider-with-mtp-speculative-decoding) sets `reasoning_budget: 4096` (this variable beats a profile value). |
| `LOCALCODE_PROJECTS_HOME` | `~/cynco-projects` | Where projects-mode project folders live (see [Projects](#projects)). |
| `LOCALCODE_PROJECTS_EMBED_MODEL` | `nomic-embed-text` | Prose embedding model for project knowledge, artifacts and chats. Changing it rebuilds each project's store on its next write (journaled `index.rebuilt`). |
| `LOCALCODE_PROJECTS_RETRIEVAL_SHARE` | `0.15` | Share of the context window given to a project chat's per-turn `[Project knowledge]` block (clamped to 0.02–0.5). |
| `LOCALCODE_COMFYUI_URL` | — | The ComfyUI server that paints RenderUI Image prompts in project chats (for example `http://192.168.1.50:8188`; start ComfyUI with `--listen`). |
| `LOCALCODE_COMFYUI_WORKFLOW` | built-in | An API-format ComfyUI workflow file for painting a picture from a `prompt`, in place of the built-in SDXL graph. Its placeholders, each a whole string value: `{{prompt}}`, `{{negative}}`, `{{seed}}`, `{{width}}`, `{{height}}`, `{{steps}}`, `{{cfg}}`, `{{sampler}}`, `{{scheduler}}`, `{{checkpoint}}`, `{{filename_prefix}}`. |
| `LOCALCODE_COMFYUI_WORKFLOW_VARY` | built-in | An API-format ComfyUI workflow for the `vary` transform: a photo in the project, varied toward a `prompt`. Placeholders as for `LOCALCODE_COMFYUI_WORKFLOW`, plus `{{image}}` and `{{denoise}}`. Empty means the built-in img2img graph. `docs/decisions/2026-11-08-image-box-design.md` §4. |
| `LOCALCODE_COMFYUI_WORKFLOW_OUTLINE` | built-in | The `outline` transform's workflow: a tracing sheet to paint from. It needs `{{image}}` and `{{prompt}}`, which the engine fills with the tracing-sheet instruction plus the model's extra guides. Empty means the built-in Qwen-Image-Edit-2509 graph, the same as `edit` (F195). |
| `LOCALCODE_COMFYUI_WORKFLOW_EDIT` | built-in | The `edit` transform's workflow: a photo changed as the `prompt` instructs (add, remove, replace). It needs `{{image}}` and `{{prompt}}`. Empty means the built-in Qwen-Image-Edit-2509 graph: `UnetLoaderGGUF` (`ComfyUI-GGUF` pack) on `Qwen-Image-Edit-2509-Q4_K_S.gguf`, the 4-step Lightning LoRA, and `qwen_2.5_vl_7b_fp8_scaled` + `qwen_image_vae` (F193). |
| `LOCALCODE_COMFYUI_CHECKPOINT` | — | The ComfyUI checkpoint to use. Unset, it picks an SDXL one (Juggernaut first) and logs the pick. |

**The `CYNCO_*` variables.** A few settings carry the other prefix, and the generated inventory below does not list them:

| Variable | Default | Purpose |
|----------|---------|---------|
| `CYNCO_HOME` | `~/.cynco` | CynCo's state folder: profiles, sessions, tokens, missions, and the models folder unless `LOCALCODE_MODELS_DIR` names another. A second engine beside the live one runs with a scratch one, which must exist before it starts; it holds no profile and no `llama-server` of yours ([A second engine beside a live one](#a-second-engine-beside-a-live-one)). |
| `CYNCO_MISSIONS_DIR` | `missions` under the CynCo home | Where the daemon's missions live. |
| `CYNCO_NTFY_URL` | unset | The ntfy server that carries CynCo's notices to the phone: a mission's digest, an approval that waits, an integrity latch. Unset, nothing is sent. With it: `CYNCO_NTFY_TOKEN`, `CYNCO_NTFY_ALERT_TOPIC` (`cynco-alerts`) and `CYNCO_NTFY_COMMAND_TOPIC` (`cynco-commands`). |
| `CYNCO_DOORMAN_URL` | unset | The doorman the daemon publishes its wake schedule to (`CYNCO_DOORMAN_TARGET`, default `main`, names this PC there). Unset, no schedule is published. |
| `CYNCO_BASH_TIMEOUT_MS` | 120 s for a command that names no limit; 10 minutes at most | Set, it is the Bash tool's time limit for a command that names none, and it raises the most a command may ask for, up to one hour. The dispatch sets it to 5 minutes. |
| `CYNCO_CAMPAIGN_ID` | unset | The campaign a hand-run dispatch's ledger row is recorded under ([Autonomous missions](#autonomous-missions--calibrated-gate-supervision)). |
| `CYNCO_MAX_PROBE_OVERRIDES`, `CYNCO_PROBE_TIMEOUT_MS` | `3`; 10 minutes from the dispatch | The in-loop probe of a mission: how many failed probes are handed back to the model, and the probe's own time limit. |

**The services read these from your user environment.** The logon tasks and the daemon start with it, so after you set or remove a variable for them, sign out and in once; until then they still use the old value ([docs/containment-setup.md](docs/containment-setup.md), section 4). `LOCALCODE_CONTAINMENT_OFF`, in the inventory below, is for the test suite only: set at all, it makes every real unattended run refuse. No variable a run can carry switches a layer of the box off.

### Full inventory

That table is a shortlist. The engine reads considerably more than it, and the complete list is generated from the source rather than written by hand:

<!-- BEGIN GENERATED ENV INVENTORY -->

<!-- Generated by scripts/generate-env-docs.mjs. Do not edit by hand.
     Regenerate with: bun scripts/generate-env-docs.mjs -->

Every `LOCALCODE_*` variable the engine reads — 119 of them — with the fallback
each read site uses when it is unset, and the profile key (if any) that sits between the
two. Read out of the source by `scripts/generate-env-docs.mjs`, so it cannot drift from
the code the way a hand-written list does.

`*not derived*` is a statement about the generator, not about the engine: the read site
resolves in a shape the scanner does not recognise, so no default is claimed for it. Two
values separated by `/` mean two read sites disagree.

A default shown is what at least one read site falls back to. A site whose fallback is a
named constant, a helper's argument or computed adds nothing to the cell, so a variable read
in several files may fall back to something else in one of them. Where a profile key is
named, the profile's value comes before the default.

| Variable | Default when unset | Profile key | Read in |
|----------|--------------------|-------------|---------|
| `LOCALCODE_ADAPTER_URL` | *not derived* | — | `engine/config.ts` |
| `LOCALCODE_ADVISORS` | `false` | — | `engine/bridge/conversationLoop.ts` |
| `LOCALCODE_ALL_TOOLS` | `false` | — | `engine/config.ts` |
| `LOCALCODE_API_KEY` | *not derived* | — | `engine/config.ts` |
| `LOCALCODE_APPROVE_ALL` | `false` | — | `engine/config.ts` |
| `LOCALCODE_AUDIT_DIR` | *not derived* | — | `engine/paths.ts` |
| `LOCALCODE_BASE_URL` | `http://localhost:11434` | `base_url` | `engine/config.ts`, `engine/engine/callModel.ts` |
| `LOCALCODE_BATCH_SIZE` | `2048` | — | `engine/bootstrapProvider.ts`, `engine/config.ts` |
| `LOCALCODE_BEST_OF_N` | `false` | — | `engine/bridge/conversationLoop.ts`, `engine/dashboard/server.ts` |
| `LOCALCODE_BEST_OF_N_COUNT` | `2` | — | `engine/bridge/conversationLoop.ts`, `engine/dashboard/server.ts` |
| `LOCALCODE_BEST_OF_N_TEMP` | `0.8` | — | `engine/bridge/conversationLoop.ts` |
| `LOCALCODE_BEST_OF_N_TURN_CAP` | `15` | — | `engine/bridge/conversationLoop.ts`, `engine/dashboard/server.ts` |
| `LOCALCODE_BRAIN` | *not derived* | — | `engine/brain/brainSwitch.ts` |
| `LOCALCODE_BRAIN_LAYER` | `40` | — | `engine/main.ts` |
| `LOCALCODE_BRIDGE_HOST` | `127.0.0.1` | — | `engine/bridge/server.ts` |
| `LOCALCODE_BUILD_CHECK` | `on` | — | `engine/daemon/buildCheck.ts` |
| `LOCALCODE_CACHE_RAM` | *not derived* | — | `engine/bootstrapProvider.ts`, `engine/llama/processManager.ts` |
| `LOCALCODE_CHECKPOINT_MIN_STEP` | `256` | — | `engine/bootstrapProvider.ts`, `engine/llama/processManager.ts` |
| `LOCALCODE_COMFYUI_CFG` | `6` | — | `engine/imagegen/config.ts` |
| `LOCALCODE_COMFYUI_CHECKPOINT` | *not derived* | — | `engine/imagegen/config.ts` |
| `LOCALCODE_COMFYUI_SIZE` | `1024x1024` | — | `engine/imagegen/config.ts` |
| `LOCALCODE_COMFYUI_STEPS` | `40` | — | `engine/imagegen/config.ts` |
| `LOCALCODE_COMFYUI_TIMEOUT_S` | `300` | — | `engine/imagegen/config.ts` |
| `LOCALCODE_COMFYUI_URL` | *not derived* | — | `engine/imagegen/config.ts`, `engine/projects/binding.ts` |
| `LOCALCODE_COMFYUI_WAKE_URL` | *not derived* | — | `engine/imagegen/config.ts` |
| `LOCALCODE_COMFYUI_WORKFLOW` | *not derived* | — | `engine/imagegen/config.ts` |
| `LOCALCODE_COMFYUI_WORKFLOW_EDIT` | *not derived* | — | `engine/imagegen/config.ts` |
| `LOCALCODE_COMFYUI_WORKFLOW_OUTLINE` | *not derived* | — | `engine/imagegen/config.ts` |
| `LOCALCODE_COMFYUI_WORKFLOW_VARY` | *not derived* | — | `engine/imagegen/config.ts` |
| `LOCALCODE_CONTAINMENT_MSYS` | *not derived* | — | `engine/containment.ts` |
| `LOCALCODE_CONTAINMENT_OFF` | *not derived* | — | `engine/containment.ts` |
| `LOCALCODE_CONTEXT_LENGTH` | *not derived* | `context_length` | `engine/config.ts` |
| `LOCALCODE_CTX_CHECKPOINTS` | `32` | — | `engine/bootstrapProvider.ts`, `engine/llama/processManager.ts` |
| `LOCALCODE_DASHBOARD_HOST` | `127.0.0.1` | — | `engine/dashboard/server.ts` |
| `LOCALCODE_DASHBOARD_PROXY_PORT` | *not derived* | — | `engine/dashboard/server.ts` |
| `LOCALCODE_DASHBOARD_WAKE_URL` | *not derived* | — | `engine/dashboard/server.ts` |
| `LOCALCODE_EMBED_API` | *not derived* | — | `engine/index/embedClient.ts` |
| `LOCALCODE_EMBED_BASE_URL` | `http://localhost:11434` | — | `engine/bridge/conversationLoop.ts`, `engine/index/embedClient.ts` |
| `LOCALCODE_EMBED_MODEL` | *not derived* | — | `engine/index/embedClient.ts` |
| `LOCALCODE_ENGINE_WATCH` | `on` | — | `engine/daemon/engineWatch.ts` |
| `LOCALCODE_ENTROPY_TRACE` | *not derived* | — | `engine/missionEnv.ts` |
| `LOCALCODE_EXPERTISE` | `advanced` | `expertise` | `engine/config.ts` |
| `LOCALCODE_FALLBACK_MODEL` | *not derived* | — | `engine/llama/busyFallback.ts` |
| `LOCALCODE_FALLBACK_URL` | *not derived* | — | `engine/llama/busyFallback.ts` |
| `LOCALCODE_FLASH_ATTN` | `true` | — | `engine/bootstrapProvider.ts`, `engine/config.ts` |
| `LOCALCODE_GPU_LAYERS` | `999` | — | `engine/bootstrapProvider.ts`, `engine/config.ts` |
| `LOCALCODE_GRAMMAR_ENABLED` | `false` | — | `engine/dashboard/server.ts`, `engine/engine/callModel.ts` |
| `LOCALCODE_GUARD_DIR` | *not derived* | — | `engine/paths.ts` |
| `LOCALCODE_HOUSE_CONDUCT` | `false` | — | `engine/config.ts` |
| `LOCALCODE_HYBRID_SEARCH` | `true` | — | `engine/bridge/conversationLoop.ts`, `engine/index/indexer.ts` |
| `LOCALCODE_IMMUTABLE_PATHS` | *not derived* | — | `engine/tools/executor.ts` |
| `LOCALCODE_JLENS` | *not derived* | — | `engine/brain/brainSwitch.ts` |
| `LOCALCODE_JLENS_PYTHON` | `python` | — | `engine/brain/jlensSidecar.ts` |
| `LOCALCODE_JLENS_URL` | `http://127.0.0.1:9163` | — | `engine/brain/jlensClient.ts`, `engine/brain/jlensSidecar.ts` |
| `LOCALCODE_LEARNING` | *not derived* | — | `engine/learning/episodes.ts`, `engine/learning/night.ts` |
| `LOCALCODE_LEARNINGS_DB` | *not derived* | — | `engine/bridge/conversationLoop.ts`, `engine/main.ts`, `engine/tools/impl/saveLearning.ts` |
| `LOCALCODE_LLAMA_ADAPTERS` | *not derived* | — | `engine/llama/adapterRegistry.ts` |
| `LOCALCODE_LLAMA_HEALTH_TIMEOUT_MS` | `300000` | — | `engine/llama/processManager.ts` |
| `LOCALCODE_LLAMA_IDLE_UNLOAD_MS` | *not derived* | — | `engine/llama/lazyLoad.ts` |
| `LOCALCODE_LLAMA_LAZY` | `false` | — | `engine/llama/lazyLoad.ts` |
| `LOCALCODE_LLAMA_LAZY_WAIT_MS` | *not derived* | — | `engine/llama/lazyLoad.ts` |
| `LOCALCODE_LLAMA_MIN_COMMIT_FREE_MIB` | *not derived* | — | `engine/llama/hostResources.ts` |
| `LOCALCODE_LLAMA_SERVER` | *not derived* | — | `engine/config.ts` |
| `LOCALCODE_MAX_ITERATIONS` | `500` | — | `engine/bridge/conversationLoop.ts`, `engine/codeattack/attack.ts`, `engine/dashboard/server.ts` |
| `LOCALCODE_MAX_OUTPUT_TOKENS` | `16384` | `max_output_tokens` | `engine/config.ts` |
| `LOCALCODE_MISSION_BASE` | *not derived* | — | `engine/dashboard/server.ts`, `engine/missionEnv.ts` |
| `LOCALCODE_MISSION_CHECK` | *not derived* | — | `engine/dashboard/server.ts`, `engine/missionEnv.ts` |
| `LOCALCODE_MISSION_CWD` | *not derived* | — | `engine/bridge/contractAutoCreate.ts`, `engine/dashboard/server.ts`, `engine/main.ts`, `engine/missionEnv.ts` |
| `LOCALCODE_MISSION_MARKER` | *not derived* | — | `engine/dashboard/server.ts`, `engine/missionEnv.ts` |
| `LOCALCODE_MISSION_RUN_ID` | *not derived* | — | `engine/missionEnv.ts` |
| `LOCALCODE_MODEL` | *not derived* | `model` | `engine/config.ts` |
| `LOCALCODE_MODEL_PATH` | *not derived* | — | `engine/config.ts` |
| `LOCALCODE_MODELS_DIR` | *not derived* | — | `engine/paths.ts` |
| `LOCALCODE_NATIVE_TOOLS` | `false` | — | `engine/engine/callModel.ts` |
| `LOCALCODE_NIGHT_SHIFT` | `on` | — | `engine/night/shift.ts` |
| `LOCALCODE_NO_SCOUTS` | `false` | — | `engine/config.ts` |
| `LOCALCODE_OPTIMIZED_PARAMS` | *not derived* | — | `engine/vsm/cyberneticsGovernance.ts` |
| `LOCALCODE_PORT` | `8081` | — | `engine/config.ts`, `engine/daemon/main.ts`, `engine/daemon/taskRunner.ts`, `engine/power/reporter/main.ts` |
| `LOCALCODE_PROFILE` | `default` | — | `engine/bootstrapProvider.ts`, `engine/config.ts`, `engine/main.ts` |
| `LOCALCODE_PROJECTS_EMBED_MODEL` | `nomic-embed-text` | — | `engine/projects/ingest.ts` |
| `LOCALCODE_PROJECTS_HOME` | `~/cynco-projects` | — | `engine/projects/layout.ts` |
| `LOCALCODE_PROJECTS_RETRIEVAL_SHARE` | `0.15` | — | `engine/projects/retrieval.ts` |
| `LOCALCODE_PROVIDER` | `llama-cpp` | `provider` | `engine/config.ts` |
| `LOCALCODE_REASONING_BUDGET` | `256` | — | `engine/bootstrapProvider.ts`, `engine/config.ts` |
| `LOCALCODE_RECALL_EMBED_TIMEOUT_MS` | `4000` | — | `engine/index/embedClient.ts` |
| `LOCALCODE_RECALL_HALFLIFE_HOURS` | `72` | — | `engine/memory/learningStore.ts` |
| `LOCALCODE_RECALL_PROMOTED_BONUS` | `0.15` | — | `engine/memory/learningStore.ts` |
| `LOCALCODE_RECALL_W_IMPORTANCE` | `0.25` | — | `engine/memory/learningStore.ts` |
| `LOCALCODE_RECALL_W_RECENCY` | `0.25` | — | `engine/memory/learningStore.ts` |
| `LOCALCODE_RECALL_W_RELEVANCE` | `0.5` | — | `engine/memory/learningStore.ts` |
| `LOCALCODE_REFLEXION` | `true` | — | `engine/vsm/reflexionFeedback.ts` |
| `LOCALCODE_REPO_MAP` | `true` | — | `engine/bridge/conversationLoop.ts` |
| `LOCALCODE_RUN_STATE_DIR` | *not derived* | — | `engine/codeattack/attack.ts`, `engine/oneTask.ts`, `engine/paths.ts` |
| `LOCALCODE_S5_ENFORCE` | `true` | — | `engine/config.ts` |
| `LOCALCODE_S5_MODEL` | *not derived* | — | `engine/daemon/oneShot.ts`, `engine/main.ts`, `engine/oneTask.ts` |
| `LOCALCODE_S5_PROACTIVE_TOOLS` | `false` | — | `engine/config.ts` |
| `LOCALCODE_SANDBOX_ROOT` | `C:/cynco-sandbox` | — | `engine/paths.ts` |
| `LOCALCODE_SEARXNG_URL` | *not derived* | — | `engine/research/engines/searxng.ts` |
| `LOCALCODE_SESSION_ID` | *not derived* | — | `engine/audit/toolAudit.ts`, `engine/bridge/conversationLoop.ts`, `engine/s5/orchestrator.ts`, `engine/tools/impl/saveLearning.ts` |
| `LOCALCODE_SIMULATED_TOOLS` | `false` | — | `engine/engine/callModel.ts` |
| `LOCALCODE_SLOT_SNAPSHOT_MS` | `300000` | — | `engine/llama/processManager.ts` |
| `LOCALCODE_SPEC_DRAFT_N` | *not derived* | — | `engine/bootstrapProvider.ts` |
| `LOCALCODE_SPEC_TYPE` | *not derived* | — | `engine/bootstrapProvider.ts`, `engine/main.ts` |
| `LOCALCODE_TDD_GOV` | `false` | — | `engine/bridge/conversationLoop.ts` |
| `LOCALCODE_TEMPERATURE` | `0.7` | `temperature` | `engine/config.ts` |
| `LOCALCODE_THINKING_CAP` | `auto` | — | `engine/config.ts` |
| `LOCALCODE_THREADS` | *not derived* | — | `engine/config.ts` |
| `LOCALCODE_TIER` | *not derived* | `tier` | `engine/config.ts` |
| `LOCALCODE_TIMEOUT` | `300000` | `timeout` | `engine/config.ts` |
| `LOCALCODE_TOOL_TEMPERATURE` | *not derived* | — | `engine/engine/callModel.ts` |
| `LOCALCODE_TRAJECTORY_ENABLED` | `true` | — | `engine/dashboard/server.ts`, `engine/main.ts` |
| `LOCALCODE_UBATCH_SIZE` | `2048` | — | `engine/bootstrapProvider.ts`, `engine/llama/processManager.ts` |
| `LOCALCODE_UNPROTECTED_VOLUMES_OK` | *not derived* | — | `engine/containment.ts` |
| `LOCALCODE_VARIETY_CONTROL` | `true` | — | `engine/bridge/conversationLoop.ts`, `engine/dashboard/server.ts` |
| `LOCALCODE_VISION_MODEL` | *not derived* | — | `engine/vision/settings.ts` |
| `LOCALCODE_VISION_URL` | *not derived* | — | `engine/vision/settings.ts` |
| `LOCALCODE_WATCHER_URL` | *not derived* | — | `engine/power/reporter/main.ts` |
| `LOCALCODE_WEB_BROWSER` | *not derived* | — | `engine/research/browser/webBrowser.ts` |
| `LOCALCODE_WS_PORT` | `9160` | — | `engine/daemon/engineWatch.ts`, `engine/main.ts`, `engine/night/gate.ts` |

<!-- END GENERATED ENV INVENTORY -->

---

## Why?

In 1971, Stafford Beer designed a cybernetic system for real-time economic coordination in Chile: [Project Cybersyn](https://en.wikipedia.org/wiki/Project_Cybersyn). The project was ahead of its time, with distributed sensing, algedonic alerts and variety management. The political context ended it, but the ideas didn't die.

Every major AI coding tool today sends your code to someone else's servers. You pay per token for the privilege of using your own data. One policy change, and your tools disappear.

CynCo runs on your GPU. Your code goes to no cloud model. The governance system is Beer's mathematics, implemented in code and measured against outcomes rather than taken on faith: variety engines, algedonic signals, homeostatic balance, and policy that earns its authority on a ledger. It is real feedback control, and the project publishes the numbers on whether it helps, including when it doesn't.

One GPU. Zero API costs. Yours to keep.

---

## Credits

- **Stafford Beer**: the Viable System Model, the foundation of CynCo's governance.
- **Salvador Allende & Fernando Flores**: Project Cybersyn, the original vision for cybernetic governance.
- **Ross Ashby**: the Law of Requisite Variety, used in variety regulation.
- **Humberto Maturana & Francisco Varela**: autopoiesis, used in self-modification governance.
- **Warren McCulloch**: heterarchy, used in dynamic authority selection.
- [Ollama](https://ollama.com): local LLM runtime (MIT).
- [llama.cpp](https://github.com/ggml-org/llama.cpp): GGUF inference engine (MIT).
- [Textual](https://textual.textualize.io): Python TUI framework (MIT).
- [sqlite-vec](https://github.com/asg017/sqlite-vec): vector search for SQLite (Apache 2.0).
- [ComfyUI](https://github.com/comfyanonymous/ComfyUI), [ntfy](https://ntfy.sh) and [Tailscale](https://tailscale.com): the picture server, the phone push and the tailnet CynCo works with.
- Everything else, including the generative-UI formats CynCo adopted, is in [CREDITS.md](CREDITS.md).

## License

[AGPL-3.0](LICENSE). Use it, modify it, distribute it. But if you build a service with it, you must open source your changes. That's the point.
