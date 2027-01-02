# CynCo on the Harness Leaderboard: the plan, and where it stands

The plan was written on 2026-12-05 as the lead session's notes and lived outside the repository until 2027-01-01, in a folder git ignores. It is here now so that it cannot be lost with a worktree and so that CynCo and the owner can read it without Claude. This file owns the list of steps from today to a measured number; `docs/NOW.md` and the decision record of step 2 (`2026-12-06-remote-provider-and-one-task.md`) link here and do not repeat it.

Two parts. **Where it stands** is kept current: change it in the pull request that finishes a step. **The plan as written on 2026-12-05** is the record and is not edited (one person's name was taken out when it was copied in; nothing else).

The owner on the goal, 2026-12-28: "i don't necessarily want to overindex on the board but I DO want all of that functionality built." So every step below gets built, and the board is one lens on a change, not the only one.

## Where it stands (2027-01-01)

Checked against `main` at `ed7c61f2`. "Read in code" means read and not run. No step below has taken the graphics card, and none that needs it starts without the owner's word.

### The steps

The numbers are the ones the continuity review of 2026-12-28 gave them; the last column says which step of the plan below each belongs to.

| # | Step | State | Waits on | Plan step |
|---|---|---|---|---|
| 0 | The plan in the repository | **Done** (this file) | – | – |
| 1 | A Linux build of CynCo in one file, installed into a clean Linux container the way the board installs a harness, and one task run through `engine/oneTask.ts` there against a stand-in model server that records every request. No model, no card. It runs on CI's Ubuntu runner, because Docker never runs on the owner's PC | **Built**: runs on CI as the job "one task in a Linux container (no model)" ("How step 1 is checked" below) | – | 3 |
| 2 | Fix what step 1 shows. The candidates are under "What the first container run showed". Each that changes what CynCo sends updates the baseline of step 1 in the same pull request | Not started | Which of them to change first; some are in files other work is changing | 3 |
| 3 | A Linux machine with Docker Engine for the task containers (decision D2) | For one task, done: the script for one task takes any machine with Docker Engine that is reached by an ssh key, and was rehearsed on one on 2027-01-01 ([its record](2027-01-01-first-real-task.md)) | Which machine the pilot runs go to: the owner's | 3 |
| 4 | The SSH reverse tunnel from the owner's PC to that machine, so the model server stays on loopback (decision D3) | In the same script, for the length of one run. Rehearsed 2027-01-01: the tunnel ends in one socket file, and the container, which has no network, is handed only that | A run against the model | 3 |
| 5 | The run's configuration against the owner's model server: the context window (`LOCALCODE_CONTEXT_LENGTH`, since llama-server's `/v1/models` gives no `max_model_len`), the server's key, temperature 1.0, the output cap | In the same script. The rehearsal showed CynCo takes it (the profile that says what the model can do, the window, temperature 1, the output cap) | The real run shows what the model does with it | 3 |
| 6 | One real task in a container against the model on the 5090. Checks: the task's folder left clean, no embedding server reachable, the thinking-off settings accepted, the temperature sent | The script exists and its rehearsal with no model passed on 2027-01-01 ([its record](2027-01-01-first-real-task.md)). No run against the model yet | The owner's word for the card | 3 |
| 7 | CynCo as an agent of Harbor, the framework the board runs tasks with, for runs at home: a small class that installs the Linux build of step 1 and gives the one run command | Not started | Step 6 for a live check | 4 |
| 8 | Benchmark runs on the dashboard and the phone: which tasks, how many done, time left, pass or fail, the transcript, the running score with its interval, a notification at the end | Not started | Step 7 (Harbor's job folder is what the page reads) | 4 |
| 9 | The yardstick: mini-swe-agent on the board's pilot subset, on the owner's model | Not started | Steps 7 and 8; nights of the card | 4 |
| 10 | CynCo on the same subset and attempts | Not started | Step 9 | 4 |
| 11 | Improve against the pilot subset, one change at a time, each kept only if the measurement says so | Not started | Step 10 | 5 |
| 12 | Decision D5: publish a pinned Linux release. The board installs a harness from one file at a fixed address with its SHA-256 | Not decided | The owner. The build itself exists from step 1 on, unpublished | 6 |
| 13 | What the board asks of a harness it does not carry yet: a manifest in the board's repository (install, run command, wire format, every setting with its source) and a trajectory of each run in the ATIF format | Not started | Step 12 | 6 |
| 14 | The board's Lite evaluation: a smaller task set, one attempt, three other models than Qwen4 | Not decided | Steps 12 and 13; the owner, who would pay for it or ask the maintainers | 6 |
| 15 | A full run and a place on the board, Qwen4 among its models | – | Step 14: only a harness tied for first on Lite gets one | 6 |

The owner's rule from the plan holds for steps 9 and 10: "A run you cannot watch from the phone does not start." That is why step 8 comes before them.

### How step 1 is checked

The CI job "one task in a Linux container (no model)" runs `scripts/one-task/run-container-check.mjs`. It builds the release (`build-release.mjs`: the engine without its tests, the production packages and the Bun of the job, in one `tar.gz` with its SHA-256), installs it into a clean Debian image from the system packages the board allows (`Dockerfile`), and starts that container with no network. Inside, `container-check.mjs` seeds a small task folder, starts a stand-in for the board's meter and runs the one command line of the board's shape. The stand-in (`stand-in-server.mjs`) plays a fixed script: a Bash call that makes a file, a Grep, a Write, a Bash call that starts a background process, a final answer. It records every request.

**What must hold** (`evaluate.mjs`; any failure fails the job):

- the command exits 0, and the transcript has its start and its end with exit code 0, and every line of it is a JSON record;
- the task's folder holds the seeded and the scripted files and nothing else;
- the Grep call found the seeded line: the result the model was sent back holds it (the tool answers "No matches found" without an error);
- every chat request carries the key, and nothing the run wrote holds it: what it printed, its transcript, the bodies it sent, and every file in CynCo's home;
- the meter is asked for nothing but chat completions, apart from the two reads the engine makes before the first model call and goes on without: `GET /v1/models` and `GET /props` (`bootstrapRemote`, `engine/bootstrapProvider.ts`). The stand-in answers 404 to both.

Two of the seeded files are traps. Started in a folder, Bun reads that folder's `.env` and runs what its `bunfig.toml` preloads, and a task's repository may hold either. The release's launcher switches both off. Two more rules hold that, whatever the engine does with what it would have read: before the run, the release's Bun is started on a probe script in a folder with the same two files, once without the launcher's flags, where it must read both (or the traps prove nothing), and once with them (`launcher.mjs`, the one place they are written), where it must read neither.

**What is measured and compared** with `scripts/one-task/baseline.json`: the temperature and `max_tokens` of each chat request; the tools sent; how many chat requests the script took and how many it had no answer for; how each tool call ended; how many user messages the harness added; whether earlier reasoning is sent back; whether the embedding address is asked; whether the call that starts a background process comes back at once or is held, whether that process is alive when the run ends, and what else is left. A difference fails the job with a sentence that says what it was and what it is, and an intended change updates the baseline in the same pull request. Times and the number of embedding requests are written down and not compared.

**What it does not cover.** No live model: the scripted one never misbehaves, never writes a broken call and never runs long. Debian only, not Alpine. The container's default user, which is root. A model name the capability table knows, which Qwen4's is not. With no network a request to any other address fails unseen: only the meter's port and the embedding port are listened on. The check's own time limit, and the kill of the run's whole process group at it, are exercised only by a run that overruns. Whether earlier reasoning is sent back tests the policy and not its effect: the stand-in, like the meter, does not answer `/props`, so none is sent, and nothing here says whether sending it works.

### What is built and what has never run

- Built and merged (pull request 282, 2026-12-06): the `openai-compat` provider and the one-task command. Both are pinned by tests against a stand-in server on port 0, among them a whole run through the real loop (`engine/__tests__/oneTask.test.ts`).
- The provider has been used against a live model once, on the owner's own llama-server (F323, 2026-12-10).
- The one-task command ran inside a container for the first time on 2027-01-01: on CI, against a stand-in model server (step 1). It has never run against a live model. It refuses anywhere but in a container (decision D4), so on the owner's PC only its tests run.
- Nothing but a comment has changed `engine/oneTask.ts` since it was merged. There is no Harbor code, no trajectory export and no release tag in the repository. The Linux release of step 1 is built by CI on every pull request, kept as an artifact of that run for fourteen days and published nowhere else.

### What the first container run showed

Measured on 2027-01-01 by the CI job, in a Debian container with no network, against the stand-in model server and its five-step script. It was the first time the one-task command ran in a container, and every rule held. These are the facts `scripts/one-task/baseline.json` records. Each is a candidate for step 2 and none is changed yet:

- **Thirteen model requests where the script needs five.** After the model's plain final answer the harness adds four messages of its own and asks the model again each time: two that tell it to call a tool ("Do not describe what you will do. Call a tool now." and "WARNING 2: You MUST call a tool."), one from a contract the harness made by itself ("You are NOT done. Contract has 2 assertions pending"), and a governance signal ("You have been repeating similar actions for 3 turns"). The run still ends with exit code 0. On the board every request is metered. That a finished task costs eight requests more is measured; what a real model does when it is told four times that it is not done is not known, and whether these messages help or hurt is what step 11 measures.
- **The last two of those requests went out at temperature 0.1**, although the run set 1: the override after three turns without progress (`localCallModel`, `engine/engine/callModel.ts`; `LOCALCODE_TOOL_TEMPERATURE` changes the value). The board's notes say a low fixed temperature made Qwen4 reason until the time limit under another harness.
- **A Bash call that starts a background process is held until its limit and answered as an error.** `sleep 300 &` took 122 seconds, the default limit of two minutes, and the tool reported a failure; the process was still alive when the run ended. That it lives is what a task that starts a server needs. The two minutes and the error are not: the call waits for the pipes the background process keeps open (`engine/tools/impl/bash.ts`).
- **The code index asks the embedding address**: four requests to `localhost:11434` (`embedBaseUrlFor`, `engine/index/embedClient.ts`). Nothing answers there in a task container and the run goes on with keywords and symbols, but a run on the board should ask nobody.
- **Earlier reasoning is not sent back** to a server that answers no `/props` (F323, `engine/providers/CLAUDE.md`), and a metering proxy answers none. The board has a wire format made for sending it (`openai-chat-reasoning-content`), and without it Qwen4 stopped thinking after the first call of a turn.
- **Twenty tools are sent** on every request. Among the harnesses tied for first, mini-swe-agent sends one and Claude Code about forty (read 2026-12-25), so the number alone says little. It is recorded because a change to the list changes what the model sees on every task.
- **Bun reads the task folder's own files (F372).** Started in a folder, Bun 1.3.13 loads that folder's `.env` and runs what its `bunfig.toml` preloads. The release's launcher switches both off, and two rules of the check hold it.

Read in code the same day, and not run:

- **The board's model names are refused at the start.** `bootstrapRemote` (`engine/bootstrapProvider.ts`) refuses a model the capability table (`engine/ollama/probe.ts`) does not know unless a profile file states `capabilities.tool_use`, and the table has no entry for Qwen4. No variable can state it, and a task container has no profile folder. The check runs under a name the table knows.
- **The defaults a run's configuration must override.** Temperature 0.7 (`loadConfig`, `engine/config.ts`; the board serves Qwen4 at 1.0) and an output cap of 16,384 tokens (`LOCALCODE_MAX_OUTPUT_TOKENS`; the board allows far more). The check sets both, as the board's manifest would.
- **What a bare image lacks.** The Grep tool needs ripgrep, and the Linux tree kill finds children with `pgrep` (`killProcessTree`, `engine/processTree.ts`). The board's manifest can ask for both (`ripgrep`, `procps`) and the check installs them. A run without `procps` was not tried.
- **The iteration budget** is 500 by default (`LOCALCODE_MAX_ITERATIONS`). Whether a long task reaches it is not known.

### What changed on the board since the plan was written

Read on 2027-01-01 from the board's own repository (version 0.1.28 of that day: `CHANGELOG.md`, `hlb/community.py`, one manifest under `community/`, the published results). Read it again before quoting a number: it had four releases in the week before.

- **The tasks.** 87 Terminal-Bench 2.1 tasks and 108 DeepSWE tasks (195; the plan says 198), three attempts each.
- **The bar on Qwen4-35B-A3B-FP8.** Claude Code 61.9, OpenHands SDK 61.7, Qwen Code 60.0, and every harness down to the high fifties shares first place with them, mini-swe-agent with its one tool among them. "Tied with the yardstick" is a realistic first claim; a significant lead over the top is something no harness has.
- **A harness is added by a manifest, not by code.** The plan's gap 5, "a Harbor adapter, published", is overtaken: a contributor writes no Python. A folder `community/<id>/` in the board's repository holds a `manifest.json`, and twenty-one harnesses are there. It names:
  - the install: one released file at a fixed address with its SHA-256 (or an npm or PyPI package with a lock file), unpacked into `/opt/hlb/community/<id>`, and the system packages the harness needs from a fixed list (`curl`, `coreutils`, `tar`, `unzip`, `git`, `bash`, `procps`, `ripgrep`);
  - the run command, one shell line that reads the task from a file and writes its output to files under `/logs/agent`, never through a pipe;
  - the wire format. One of them, `openai-chat-reasoning-content`, is Chat Completions with the earlier reasoning sent back as `reasoning_content`;
  - the variable that holds the key, and the environment, in which the board fills in the model, the base URL, the context window and the longest reply. The base URL is a meter on loopback inside the task's own container;
  - the trajectory format: ATIF written by the harness itself to `/logs/agent/trajectory.json`, or one of the formats the board converts;
  - every setting the harness runs with (window, output limit, compaction, sampling, tools, instructions, permissions, the loop), each with the place in the source that shows it;
  - the licence, from a list of open-source ones; AGPL-3.0 is on it.
- **The run.** The time limit is the task's own (900 seconds on one Terminal-Bench task, three hours on one DeepSWE task). At the limit the whole process tree is killed and the grader runs, so whatever a harness writes only at its end is lost on a timeout. DeepSWE tasks have no network while the agent works; the install has it.
- **Lite.** A new harness is first measured on 137 tasks (the 87 and 50 of DeepSWE), one attempt, on three setups, none of them Qwen4, for about 35 US dollars, which the contributor pays when they launch it themselves. A full run (every task, three attempts, six setups, Qwen4 among them) follows only for a harness tied for first on Lite; it is paid by the board, or by a contributor with 3,000 dollars of room on their account.
- **What the board asks of a harness** before it runs it: a custom endpoint, a headless mode with no approvals, an install that can be pinned and needs no account, settable window and reply limits, no other services, and terms that allow publishing the results.
- **What a pilot can say.** One attempt on the pilot subset cannot rank CynCo: computed on 2026-12-25 from the board's published trials, the difference between two harnesses there carries about ten points either way. A pilot finds what breaks, not a place.

What follows for the steps: the Linux build that step 1 installs is the same file the board would install, so step 1 is also the first test of steps 12 and 13. And a number from outside (steps 12 to 14) does not need a task machine at home at all, though it would not be a number on the owner's model.

### Where a run happens

- **Step 1** needs a Linux machine with Docker and nothing else: CI's runner.
- **Steps 6, 9 and 10** need a Linux machine with Docker Engine that the owner's PC can open a tunnel to. The owner chose the 1070 Ti box on 2026-12-06 (D2); it has not been set up. Which machine the first real task runs on is the owner's decision.
- **Steps 14 and 15** run on the board's machines.

A number measured at home will not be the board's: the board serves Qwen4 as FP8 on SGLang, the owner's PC serves another file on llama.cpp. A home run compares one CynCo with another, or CynCo with a yardstick harness run the same way.

---

## The plan as written on 2026-12-05


Written 2026-12-05 for the owner's standing goal: every change to CynCo is judged by its standing on the Hugging Face Harness Leaderboard (https://huggingface.co/spaces/harness-hub/harness-leaderboard), and when CynCo is tested there it should top it clearly. Facts are from the board's own repository (README, CHANGELOG to v0.1.16, `hlb/wiring.py`, `hlb/harbor_ext/agents.py`, `hlb/data/*.json`) read on 2026-12-05. Five decisions were the owner's (end of file); D1 to D4 were answered on 2026-12-06, and step 2 is built (`docs/decisions/2026-12-06-remote-provider-and-one-task.md`).

## What the board measures

- **Tasks:** Terminal-Bench 2.1 (87 of its 89 tasks; build, debug, configure, research; the agent has the internet) and DeepSWE v1.1 (fix real repositories; offline). 198 tasks, three attempts each.
- **Score:** the average resolve rate of the two benchmarks, with a 95% interval; harnesses whose difference is not significant (paired bootstrap) share a place. Also reported: all-3 and any-of-3 reliability, cost and time (a proxy meters every model call).
- **Same model for everyone:** one model, its weights, its reasoning effort and its full context window and longest reply, for every harness. The harness is the only thing that differs.
- **Settings as shipped:** each harness runs with its own prompts, tools, compaction, retries and sub-agents. The board fixes only what breaks on its infrastructure.
- **Cheating is a fail:** reading hidden tests or the reference solution, fetching the upstream fix or another run's transcript, special-casing the grader, calling another model. A scanner flags passes and a person reads each one. On Qwen4, 47 passes of `fix-ocaml-gc` were voided because the agent read OCaml's upstream fix.
- **Who runs it:** the board's maintainer at Hugging Face launches runs privately. A new harness runs hidden until its release; the last two (Microsoft's Freehand, LM Studio's Bionic) were added after their makers published how to run them on the board, and the board checked that code for answer material first.

## Where the bar is: Qwen4-35B-A3B-FP8 (on the board since today, v0.1.15)

Served by the board on SGLang with the 1,048,576-token window. Top score **62.1, Claude Code**, tied with OpenHands SDK 62.0; then DeepSeek Harness 60.5, Grok Build 60.3, Kimi Code 59.9, Qwen Code 59.8, fx 59.4, ZCode 59.4, OpenClaw 58.8, mini-swe-agent 58.5, Hermes 58.3, oh-my-pi 57.6, Cline 57.6, Copilot CLI 57.5, Antigravity 57.4, Codex 56.9; last Mistral Vibe 48.3. Twenty harnesses sit within 14 points.

Two things the board says about Qwen4 matter for us:
- **The order on Qwen4 is unlike the other models'** (rank agreement 0.05, against 0.29 to 0.59 for the rest): the overall leaders are 14th and 16th here, Claude Code goes from 12th to 1st. So what wins on Qwen4 is fit to this model, not general polish. That is the opening for a harness built around one local model family.
- **What hurt others on Qwen4 is public:** a tool call the model writes broken reaches the agent as text; a temperature other than 1.0 makes it reason until the time limit (Vibe); not sending its earlier reasoning back cost OpenHands about 20 points on another model; a 30-second command limit hurt Cline on DeepSWE's long builds; huge command output and dropped background servers (the lessons oppi was built from).

"Top" means the first tie group; "blow their minds" means a lead the bootstrap calls significant, which on 594 attempts is several points above 62.

## What CynCo needs before it can be run there at all

1. **A provider for someone else's server.** The board reaches every harness through its metering proxy: OpenAI Chat Completions at a base URL with a key the proxy replaces. CynCo has no such provider: `OpenAICompatProvider` was removed on 2026-12-03 at your word, since nothing used it. The llama.cpp provider also sends llama.cpp-only requests (slots, metrics, the reasoning-end control) that SGLang does not have. **Decision D1.**
2. **One command that does one task and exits.** Like `printf %s <task> | claude --print`: the task on stdin, work in the current folder until done, a transcript to a file, exit. No dashboard, daemon, TUI or governance database outside the folder.
3. **It installs in a stranger's Linux container.** Bun and the engine, on Debian, Ubuntu and sometimes Alpine images, during setup (online); DeepSWE then runs offline. CynCo is Windows-first today (Job Objects, the low-integrity box), with Linux only in CI.
4. **Its containment in someone else's container.** CynCo's unattended-run box (F242) is built for this PC and refuses a run it cannot box. A board run is a disposable container off this PC, started by the board, not by CynCo's starters. Whether such a run is outside the box, or the box gets a Linux form, is **decision D4**; no switch that turns a layer off is proposed.
5. **A Harbor adapter, published.** A small Python class (install script and command) in the shape of the board's other harnesses, pinned to a CynCo version the board can download. The repository is public, so a tagged release can serve. **Decision D5.**
6. **Never look up the answer.** CynCo's research tool and the internet on Terminal-Bench would find upstream fixes. The rule that it never fetches a task's solution, the upstream fix or a benchmark copy goes into the brief and is tested.

## How we measure before we ask (the only objective way short of the board)

Same tasks, same harness-agnostic grader, the model on this PC, and a board harness as the yardstick:
- **Tasks:** Terminal-Bench 2.1 (public, `harbor-framework/terminal-bench-2-1`) and DeepSWE v1.1, run with Harbor, the framework the board uses. Iterate on the board's own "pilot" subset (50 Terminal-Bench tasks by difficulty), then the full 198.
- **Yardstick:** mini-swe-agent (58.5 on the board's Qwen4; simple, Python, OpenAI-compatible) on our Qwen4 Q4_K_M first. Its local score against its board score tells how far our quantization and server move the numbers. CynCo then runs the same tasks and attempts; the difference, with the same paired bootstrap, predicts where CynCo would land.
- **Where the task containers run:** every task is a Docker container, and Docker never runs on this PC. The candidates are the small box (Linux, Docker Engine, no Docker Desktop) driving tasks while the model stays on the 5090, or a rented cloud sandbox. **Decisions D2 and D3.**
- **Cost:** one attempt of 198 tasks at 5 to 30 minutes each is two to four days of the card; three attempts, a week or more. The pilot subset is a night.

## Watching the runs from your phone (asked 2026-12-05)

Every benchmark run shows on the dashboard, so you can follow it from the phone, the same way as missions. It uses the phone access that already exists (a paired device over the tailnet; nothing is opened wider). What you see:
- the run: which harness, which tasks, how many are done, and the time left at the current pace;
- each task: running, passed or failed, its time, and its transcript to read;
- the running score with its 95% interval, beside the yardstick's score on the same tasks;
- a phone notification when a run ends or stops early.

Harbor writes each task's result into a job folder. The dashboard reads that folder as it reads the mission ledger. If the task containers run on another machine (D2), its results come back to this PC as each task finishes. A run you cannot watch from the phone does not start.

## What could put CynCo on top (hypotheses until measured)

None of these is known to help; each is measured on the pilot subset against CynCo without it.
- **Model fit:** CynCo is built around Qwen-family local models: its tool-call JSON repair ladder turns a broken call into a call instead of text; sampling is the model card's. Earlier reasoning is NOT sent back today: the OpenAI-shaped message conversion drops the thinking of earlier turns (the owner's decision row 16 of 2026-12-03: measure per model), and the board's notes say that cost OpenHands about 20 points on another model, so sending it back is among the first changes to measure.
- **Finishing work:** contract verification (run the tests before saying done) is the most likely gain on DeepSWE.
- **Long work:** no short command limit, background servers kept, output that keeps its start and end, compaction that keeps anchors (the context package), the 1M window used.
- **Governance:** the doom-loop detector, read-loop gate and S2 nudges: a hypothesis, measured with and without.

## The steps, in order

1. The decisions below.
2. The provider (D1) and the one-task command, with tests. Built 2026-12-06; the one-task command refuses on this PC (D4), so its first live run is step 3. What step 3 must check is listed in the decision record, "What it does not do yet": the task's folder left clean, no embedding server reachable, Qwen4's thinking-off kwargs on SGLang, temperature 1.0, the context window, S5's semantics.
3. Linux: the engine runs the one-task command in a Linux container on the 1070 Ti box (D2), against the 5090 through the SSH tunnel (D3).
4. Harbor locally, with the runs on the dashboard and the phone first: mini-swe-agent on the pilot subset (the yardstick), then CynCo on the same subset. Report both, with the interval.
5. Improve against the pilot subset, one change at a time, each kept only if the measurement says so.
6. The full 198 tasks, three attempts. Only if CynCo is in or above the first tie group: publish the adapter and a pinned release (D5), and you write to the board's maintainer.

## Your decisions

Answered 2026-12-06, each the recommended option: D1 yes; D2 the 1070 Ti box, Linux, Docker Engine, onboarding first; D3 an SSH reverse tunnel from this PC (the model server stays on loopback, nothing new listens on the tailnet); D4 the container is the box (the one-task command refuses anywhere but inside a Linux container). D5 waits for step 6.


- **D1.** Bring back a provider for a remote OpenAI-compatible server (reverses the removal of 2026-12-03, now with a real user).
- **D2.** Where the task containers run: the small box with Docker Engine, a Linux machine of its own, or a cloud sandbox (costs money).
- **D3.** How the task box reaches the model on the 5090: over the tailnet to a server bound to the tailnet address (widens a boundary), or another way you prefer.
- **D4.** A board run in a disposable container off this PC is outside CynCo's unattended-run box, or the box gets a Linux form first.
- **D5.** Publish a Harbor adapter and a pinned CynCo release for the board to install.
