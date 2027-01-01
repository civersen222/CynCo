# The Harness Leaderboard: what it measures and what that asks of a change

The owner's standing goal since 2026-12-05: "any time we make modifications to cynco ... I want to be in the top of this harness contest. This is the only way we can be objective." The board is https://huggingface.co/spaces/harness-hub/harness-leaderboard.

The facts below were read on 2026-12-05 and 2026-12-06 (board v0.1.16). **Read the board again before you quote a number from here**: the task set, the model list and the scores move, and a session that plans against a stale bar plans against nothing. The owning texts in the repository are `docs/decisions/2026-12-05-harness-leaderboard-plan.md` (the plan, the steps left and where each stands, and what the board asked of a new harness when it was last read) and `docs/decisions/2026-12-06-remote-provider-and-one-task.md`; this page is a working summary of them, and when they disagree with it, they are right.

## What the board measures

- **Tasks:** Terminal-Bench 2.1 (87 of 89 tasks, internet on) and DeepSWE v1.1 (offline): 198 tasks, three attempts each.
- **Score:** macro-average resolve rate with a 95% interval; ties are settled by paired bootstrap. Cost and wall time are metered by a proxy that holds the key.
- **Same model for every harness.** For Qwen4-35B-A3B-FP8 (SGLang, a 1,048,576-token window, temperature 1.0) the top on 2026-12-05 was Claude Code at 62.1, tied with OpenHands SDK at 62.0; the last was 48.3. Harness order on Qwen4 barely matched other models (rank correlation 0.05), so a result on another model says little.
- **How a harness runs:** as a Harbor installed agent: an install script and one headless command per task, in a disposable Docker container, talking OpenAI Chat Completions to the board's metering proxy. Settings stay as shipped.

## What voids a result

- Reading hidden tests, upstream fixes or other transcripts. 47 Qwen4 passes on one task were voided for reading the upstream fix. CynCo must never be given a way to fetch a task's answer, and a prompt or tool change must not make it more likely to go looking.
- Calling another model. That includes an embedding server: in a board run `LOCALCODE_EMBED_BASE_URL` stays unset and nothing in the container answers on 11434, so the code index runs on keywords and symbols.

## The board's path through CynCo

A board run is `printf %s <task> | bun --no-install engine/oneTask.ts`, inside a Linux container, with `LOCALCODE_PROVIDER=openai-compat`. So the code a board run executes is:

- `engine/oneTask.ts`, the conversation loop (`engine/bridge`), the model-calling core (`engine/engine`), the tools (`engine/tools`), the governance layer (`engine/vsm`, `engine/s5`), context compaction (`engine/context`), the code index without embeddings (`engine/index`, `engine/retrieval`), the `openai-compat` provider (`engine/providers`), the system prompt, and tool-call repair.

And it does **not** execute:

- the llama.cpp provider and process manager (`engine/llama`), Ollama, the dashboard and phone access, the daemon, missions and their containment, projects, images, 3D printing, vision, the TUI, wakefulness.

A change off the board's path can still be useful to the owner day to day. It does not move the number, and the change description should say so in those words. Example: the dynamic thinking cap of 2026-12-08 acts only under llama.cpp (no other provider enforces a cap), so as built it does nothing on the board.

Three properties of a board run that catch out changes tested only in a chat on this PC:

- It is **unattended and single-task**: nobody answers a question, approves a tool or says "go on". Anything that waits for a person, or that only acts "where a person is present", is absent there.
- It is **metered**: every model call costs time and money on the proxy. An extra side query per iteration is a cost on every one of 594 runs.
- It runs in **a stranger's container**: Debian, Ubuntu, sometimes Alpine; no GPU, no CynCo home from this PC, no profiles folder.

## Where CynCo stands (2026-12-09)

- Built and merged (pull request 282): the `openai-compat` provider and the one-task command (D1, D4). The one-task command has not yet run end to end against a live model.
- Not yet: the 1070 Ti box onboarded with Linux and Docker Engine (D2), the SSH reverse tunnel from this PC to it (D3), one real task in a container, the pilot-subset measurement against mini-swe-agent as the yardstick, the Harbor adapter and a pinned release (D5).
- **No local number exists.** Until the pilot subset runs, every claim that a change helps on the board is a hypothesis.
- **A local number will not be the board's.** The board serves Qwen4 as FP8 on SGLang; this PC serves an NVFP4 file on llama.cpp. A local run compares one CynCo against another, or CynCo against a yardstick harness run the same way. It does not predict the board's score.
- Docker never runs on this PC. The task containers need the other machine.

Named in the decision record as the first things to measure on the pilot subset:

- Earlier thinking is not sent back to the model (the board's notes say that cost another harness about 20 points on another model).
- Governance on against governance off.
- The side query's thinking-off kwargs under SGLang, and sampling at the board's temperature of 1.0.

## What to write about a change

One of these four, in the outcome statement and again in the pull request:

1. **On the board's path, expected to raise the resolve rate** (or lower time or cost at the same rate). Say by what mechanism, on which kind of task, and what measurement would show it: the pilot subset with the change on and off, the same model, enough attempts for the interval to separate. Until that is run it is a hypothesis.
2. **On the board's path, protects the rate.** It removes a way a run dies or wastes its budget (a stall, a crash, a loop, a timeout, a cut reply). Say which failure, and cite where it was seen (an F-number, a log line).
3. **Makes measuring possible.** The box, the tunnel, the adapter, the transcript, the phone view of a run.
4. **Off the board's path.** Say what it is for instead.

If a change is in class 1 or 2 only on the llama.cpp path, name what it would take to act on the board's path too, and put that in `docs/NOW.md`.

## Before a change that touches the board's path

- Does it add a model call per iteration or per task? Count it.
- Does it change the prompt prefix between turns? A stable prefix is what makes the server's cache work; the proxy meters every re-read token.
- Does it wait for a person anywhere?
- Does it need this PC's home, profiles, GPU or services?
- Could it lead the model toward a task's answer material?
- Was it tried on the model the board serves, at the board's settings? Qwen4's behaviour has surprised this project more than once; the owner's reports of how it behaves have each turned out to be real defects.
