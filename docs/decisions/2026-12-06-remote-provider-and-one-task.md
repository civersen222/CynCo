# A provider for someone else's model server, and a command that does one task

Date: 2026-12-06. Status: built (step 2 of the leaderboard plan, the lead's notes `docs/superpowers/plans/2026-12-05-harness-leaderboard.md`, which are not in the repository), on branch `claude/leaderboard-provider`, with its tests. The one-task command has not yet run end to end against a live model: its live run is step 3, in a Linux container on the 1070 Ti box.

## What was asked

The owner's standing goal since 2026-12-05: every change to CynCo is judged by its standing on the Hugging Face Harness Leaderboard (Terminal-Bench 2.1 and DeepSWE, one model for every harness, the harness the only difference), and when CynCo is tested there it should top it clearly. The board reaches every harness through an OpenAI Chat Completions metering proxy and runs it as one command per task in a disposable Docker container (Harbor). CynCo could do neither. The owner answered four decisions on 2026-12-06, each the recommended option:

- **D1.** Bring back a provider for a remote OpenAI-compatible server (it was removed on 2026-12-03 because nothing used it; now the board does).
- **D2.** The task containers run on the 1070 Ti box under Linux, with Docker Engine (never Docker Desktop), after the box is onboarded.
- **D3.** The box reaches the model on the 5090 through an SSH reverse tunnel opened from this PC: the model server stays on loopback, and nothing new listens on the tailnet.
- **D4.** "The container is the box": the one-task command refuses to start anywhere but inside a Linux container, so it can never become a way around CynCo's own box (F242) on this PC.

D5 (publish a Harbor adapter and a pinned release) waits for step 6.

## What the owner can do afterwards

Configure CynCo to talk to any OpenAI-compatible server (SGLang, vLLM, a metering proxy, llama-server's `/v1`) with `LOCALCODE_PROVIDER=openai-compat`, `LOCALCODE_BASE_URL=http://host:port/v1` and, when the server wants one, `LOCALCODE_API_KEY`; and, inside a Linux container, run one task the way the board runs every harness:

```
printf %s "<task>" | bun --no-install engine/oneTask.ts [--transcript <file>] [--timeout-s <seconds>]
```

It works in the current folder until the task is done, writes a JSONL transcript (every engine event but the streamed tokens, the start and the end with the messages), and exits 0 (finished), 1 (ended without finishing: a halt, an engine error, the iteration or time limit, no model turn) or 2 (refused before any model call).

How it is seen to work, today: the tests below, among them a whole run through the real conversation loop and the real provider against a model server on port 0 (a Bash call with a long output, a Write, then "Done."), which also shows that the task's folder holds only the task's file afterwards. In step 3: one real task in a container on the 1070 Ti box, against the 5090 through the tunnel.

## The mechanism

- **`OpenAICompatProvider`** (`engine/providers/openaiCompat.ts`; `engine/providers/CLAUDE.md` owns the detail). The base URL includes `/v1`, as `OPENAI_BASE_URL` does for every OpenAI client. Streams under the stall clock (F235), asks for usage, throws on an error chunk, turns a busy answer (429, 502, 503, 504) into a code the model call retries (`callModel`'s retry set) and any other refusal into an error with the server's words. Two fallbacks, once per session each and said in the log: `tool_choice: 'required'` refused → `auto`; the thinking-off template kwargs refused → none. Sends nothing only llama-server understands. The key goes only into the `Authorization` header: never logged, never in a refusal, and stripped from every tool's environment in every mode (`ALWAYS_STRIP`, `engine/containment.ts`), because the one-task command has no run context and the key there is the board's.
- **`bootstrapRemote`** (`engine/bootstrapProvider.ts`): starts nothing; refuses no model, an unknown model without `capabilities.tool_use` (F276), and a run with no context window (none set and no `max_model_len` from `/models`) by name instead of guessing.
- **The side query** goes through the provider for this server (never to Ollama's `/api/chat`), and the S4 reflection is throttled to every tenth iteration as for llama.cpp, since each is a whole metered prompt (`engine/bridge/CLAUDE.md`).
- **The one-task command** (`engine/oneTask.ts`): a separate entry, not `main.ts`, so no dashboard, daemon, bridge socket, migration or containment adoption runs. It refuses first by place (D4: not Linux, WSL, or a Linux with no container marker: `/.dockerenv`, `/run/.containerenv` or a container in `/proc/1/cgroup`; no variable switches this off), then a bad time limit, an empty task, a configuration error, a provider other than `openai-compat`, a bootstrap refusal, and a run folder or transcript inside the task's folder. The loop is built as the daemon's one-shot builds it (the same S5 choice, approvals given, no scouts), with no mission marker: a marker would make it a contained run, which needs this PC's box and would refuse every tool. The first message is the task as given, then that nobody will answer a question, then the rule never to look up the answer (the upstream fix, a published solution, a copy of the benchmark, another run's transcript, the hidden tests), because the board fails a run that does.
- **Nothing of CynCo's in the task's folder** (`runStateDir()`, `engine/paths.ts`). A first whole run left `.git` (the snapshot's `git init`), `.cynco-snapshots`, `.cynco/index`, `.cynco-debug.json` and `.cynco-stream.log` there, and a long Bash output would have left `.cynco-bash-output.txt`. The grader reads that folder, and Terminal-Bench has tasks about git. For its run the command sets `LOCALCODE_RUN_STATE_DIR` to `<CynCo home>/one-task/<start time>/state`: the code index (`indexDirFor`), the debug files and the long Bash output go there, and no workspace snapshot is taken. The same change moved a long Bash output in a project chat from the user's project folder to `<project>/.cynco/`, where the other debug files already went.

## The six questions

1. **What concrete problem.** CynCo cannot be measured on the board the owner chose as the objective judge: it has no way to talk to the board's proxy and no command the board can run.
2. **Why the existing thing is insufficient.** The llama.cpp provider sends requests only llama-server understands (slots, `/tokenize`, logprobs, GBNF, the reasoning-end control) and owns its server's process; the Ollama client speaks Ollama's own API. `main.ts` starts the dashboard, the bridge socket, the start-up migration and, for an unattended run, this PC's containment, none of which belongs in a board's container. The class removed on 2026-12-03 had no stall clock, ignored a refused request and asked for no usage, so it was rewritten, not restored.
3. **What state, dependencies and failure modes it adds.** Two variables read again or anew: `LOCALCODE_API_KEY` (into `LocalCodeConfig.apiKey`) and `LOCALCODE_RUN_STATE_DIR` (set by the command for its own process; set by hand it gives any session the same no-files-in-the-folder behaviour, and no undo). No new process on this PC, no listener, no dependency. A run writes `<CynCo home>/one-task/<time>/` (transcript and state). Failure modes: a server that answers neither `/models` nor the window (refused by name); a server that refuses the thinking-off kwargs (the fallback; thinking then stays on in a side query, which F92 says can empty a compaction summary: measured in step 3); a run killed by its container (the transcript is appended line by line, so it keeps what happened).
4. **How it is verified.** `engine/__tests__/providers/openaiCompat.test.ts` (14 cases against a real HTTP server: the wire body and key, refusals, busy codes, error chunks, stalls before the first byte and mid-stream with the connection closed, both fallbacks, the side query's post, `/models`), `providers/factory.test.ts`, `providers/abortCancelsRequest.test.ts` (a Stop cancels the request), `bootstrapRemote.test.ts`, `config.test.ts` (the key is read and never in a refusal), `bridge/sideQueryRemote.test.ts`, `oneTask.test.ts` (the place, every refusal, the prompt, a whole run, a refusing server, a signal, the clean task folder), `index/indexDirFor.test.ts`, and `containment.test.ts` (the key never reaches a tool). Step 3 is the live check.
5. **How it is disabled, recovered or removed.** Nothing runs unless asked: the provider only when `provider: openai-compat` is configured, the command only when started in a container. Removing it is deleting `openaiCompat.ts`, `oneTask.ts`, `bootstrapRemote`, the name in `names.ts`, the side-query branch, the four retry codes, and `runStateDir` with its three readers.
6. **Who maintains it.** The owner and the agents working on the leaderboard plan; the provider is owned by `engine/providers/CLAUDE.md`, the command by its header and this record.

## Review triggers met

- **An environment variable:** `LOCALCODE_RUN_STATE_DIR` (new) and `LOCALCODE_API_KEY` (read again). The README inventory is regenerated from the read sites.
- **Cross-cutting behaviour:** where the debug files, the code index and a long Bash output go, and whether a snapshot is taken, depend on one variable. Unset, everything is as before, except a project chat's long Bash output, which moved out of the user's project folder.
- **A separately running process:** the one-task command is a second entry point, but it runs only inside a Linux container, never on this PC, and starts no server.
- **Network:** CynCo sends requests to a server it does not run, at the configured base URL. Nothing new listens anywhere; on this PC the model server stays on loopback (D3: the tunnel carries the box's requests to it).

## What it does not do yet, and what is to measure (step 3 and later)

- **Earlier thinking is not sent back.** `toOpenAIMessages` drops the thinking of earlier turns (the owner's decision row 16 of `docs/reviews/2026-11-30-unwired-code-decisions.md`: measure per model). The board's own notes say not sending earlier reasoning back cost OpenHands about 20 points on another model, so this is among the first things to measure on the pilot subset.
- **The side query's thinking-off kwargs on Qwen4.** `bootstrapRemote` sets no `reasoningOff`, so the side query sends its default `{ enable_thinking: false, preserve_thinking: false }`. Qwen4's template under llama-server refuses `enable_thinking: false` beside an effort other than `off`; under SGLang that is unmeasured. If it is refused, the fallback sends no kwargs and the summary may come back empty (F92): check in step 3 and give the remote configuration its model's off kwargs if so.
- **No embedding server may be called on the board** ("calling another model" is cheating). The code index embeds through `embedBaseUrlFor`, which in a board run is `http://localhost:11434` unless `LOCALCODE_EMBED_BASE_URL` is set: it must stay unset, and nothing in the task container may answer on 11434, so the index runs on keywords and symbols. Step 3 checks the container's network.
- **Sampling.** The board serves Qwen4 at temperature 1.0 (a lower one made it reason until the time limit for Mistral Vibe); the configuration a board run uses must set `temperature: 1.0`.
- **The context window locally.** llama-server's `/v1/models` gives no `max_model_len`, so against it `LOCALCODE_CONTEXT_LENGTH` must be set (the bootstrap refuses otherwise); SGLang and vLLM give it.
- **S5 in a one-task run** decides with interactive semantics (no mission environment). Whether governance helps on the board is a hypothesis, measured with and without on the pilot subset.
- **Installing in a stranger's container** (Bun and the engine on Debian, Ubuntu, sometimes Alpine) and the Harbor adapter are steps 3 and 6.
