# CynCo User Guide

> How to install, launch, and work with CynCo — the local AI coding assistant.
> For internals see [MANUAL.md](./MANUAL.md); for getting the most out of it see
> [MAXIMIZING.md](./MAXIMIZING.md).

---

## 1. What You Get

CynCo is a coding assistant that runs **on your own hardware**. It edits
files, runs commands, searches your codebase, drives git, and starts read-only
sub-agents, all powered by a local model through Ollama or llama.cpp. The model
needs no cloud API and no API key. Two things do leave the machine: a web search
or a fetched page, when the model uses `WebSearch` or `WebFetch` (both run
without asking), and the model requests themselves if you point CynCo at a
server elsewhere (the `openai-compat` provider, README → "Other model servers,
and one task per command").

There are two ways to work:

- **Workspace mode** — a developer chat with full tool access and a live sidebar.
  This is the default.
- **Guided / Vibe mode** — for non-engineers. CynCo asks you questions, then
  builds the thing and explains what it did in plain language.

---

## 2. Prerequisites

1. **A model backend**, one of:
   - **Ollama** (simplest): install from [ollama.com](https://ollama.com), then
     pull a model. Recommended: `ollama pull qwen3.8:27b`, the model the shipped
     profile runs. For semantic code search also `ollama pull nomic-embed-text`,
     the code index's embedding model; without it search falls back to
     keywords, saying so in the chat and on `context.status`.
   - **llama.cpp** (`llama-server`) with a local GGUF file — see MAXIMIZING.md.
2. **Bun** (the engine runtime), then `bun install` in the repository root for
   the engine's dependencies.
3. **Python 3.10+** (the TUI), then `cd tui && pip install -e .` for the TUI's
   own packages. The whole install, line by line: README → Quick Start.

> Model note: use `qwen3.8:27b` (what the shipped profile runs), `qwen3.6:27b` or
> `gemma4:31b`. A bare `qwen3.6` is `qwen3.6:latest` in Ollama's library, which
> is the 35B-A3B MoE, not the 27B. CynCo does not test a model to learn what it
> can do (tool use, thinking): it looks the name up in a table of known models
> (`engine/ollama/probe.ts`), and on llama.cpp reads the model's `model.yaml`
> (README → "Adding a model: write a descriptor"). On llama.cpp a name with
> neither, and no `capabilities.tool_use` in the profile, is refused at start.
> The context size comes from the profile or `LOCALCODE_CONTEXT_LENGTH`; with
> neither, Ollama is asked what the loaded model runs at (32,768 otherwise) and
> llama.cpp gets 131,072.

---

## 3. Launching CynCo

From the repository root:

```bash
cd tui && python -m localcode_tui.app
```

This starts the TUI. Once you have picked a project it starts the engine in the
background and connects over WebSocket (port 9160). The engine's own output goes
to `.cynco-engine.log` in the project folder, not to the screen.

What happens on first launch:

1. The **Project Picker** appears. Choose the directory you want to work in.
   The last ten projects are remembered. With `--project <dir>` (`-p`) there is
   no picker and the TUI starts no engine: it connects to one you started
   yourself.
2. The engine boots, runs a health check against your model, and indexes the
   project for semantic search when its index is out of date.
3. You land in **Workspace**. The bar at the top shows context usage; the
   sidebar shows the active model.

**On a PC that already runs an engine on port 9160** (the headless engine that
serves the dashboard and the phone, `scripts/run-headless-engine.cmd`): picking a
project in the TUI ends that engine and starts its own in its place
(`stop_stale_engine` in `tui/localcode_tui/screens/project_picker.py`). On such
a PC use the dashboard (section 10) instead of the TUI.

To run the **engine only** (headless, no UI):

```bash
bun engine/main.ts
```

It runs the profile `default` (README → Configuration); `LOCALCODE_MODEL=<name>`
names another model.

---

## 4. Slash Commands

Type these in the TUI's chat input. The in-app `/help` lists most of them. The
dashboard's chat takes the workflow commands and `/cancel` only
([section 10](#10-the-browser-dashboard)).

**Chat & navigation**
| Command | Action |
|---|---|
| `/help` | Show the commands |
| `/stop` (or `Ctrl+X`) | Stop the model mid-generation |
| `/clear` | Clear the chat panel on screen (the model keeps the conversation) |
| `/copy` (or `Ctrl+Y`) | Copy the last response to the clipboard |
| `/mode` | Switch to Guided (`Ctrl+W` switches both ways) |
| `/settings` (or `Ctrl+,`) | Open settings (does not open as of 2026-12-08: [section 8](#8-profiles--settings)) |
| `/profile new` | Open the Profile Wizard |
| `/export` | Write the conversation to a Markdown file (`/export json` for JSON) |
| `/quit` (or `/exit`, `Ctrl+Q`) | Exit |

**Model**
| Command | Action |
|---|---|
| `/model` | Pick a model interactively: under llama.cpp the engine's profiles (the one serving is marked), under Ollama the models Ollama has installed. The chat says the engine was asked; whether it switched is the engine's own `[System]` line and the label that follows it |
| `/model <name>` | llama.cpp: switches to that profile (or to the one profile whose model has that name): the model that serves is stopped, the other one is loaded and the conversation is kept, or the switch is refused by name with nothing stopped (a turn or a scheduled task is running, the profile is not there, the model cannot be driven as configured). The browser dashboard has the same switch as a list: press the chat's name at the top, then the model's name; or Config, Models. Ollama: the next request goes to that model |

**Tools & approvals**
| Command | Action |
|---|---|
| `/tools` | List tools and their approval tiers |
| `/approve-all` | Approve tool calls without asking for the rest of the session. A download (`curl`, `pip install`, `npm install`, …) and a file that holds secrets are then refused, not run |
| `/reset` | Clear a governance stop (the kill switch and the stuck counter). It does not clear the conversation |

**Context**
| Command | Action |
|---|---|
| `/context` | Not built: it answers "feature coming". The context bar and the sidebar show the usage |
| `/compact` | Manually compact the conversation |
| `/spend` | This session's token and time cost |

**Code & git**
| Command | Action |
|---|---|
| `/read <path>` | Read a file (e.g. `/read src/foo.ts`) |
| `/search <term>` | Search the codebase |
| `/git` | Git status + recent changes |
| `/commit` | Help create a commit from staged changes |
| `/diff` | Show the diff of modified files |
| `/undo` | Revert the last batch of file writes (from the workspace snapshot) |
| `/analyze` | Bring the project code index up to date (files that did not change are skipped) |

**Workflows** (structured, multi-phase — tools are constrained per phase)
| Command | Workflow |
|---|---|
| `/tdd` | Test-driven development |
| `/debug` | Systematic debugging |
| `/review` | Code review |
| `/plan` | Implementation planning |
| `/brainstorm` | Idea exploration |
| `/critique` | Critical analysis |
| `/research` | Deep research with web sources + citations |
| `/cancel` | Cancel the active workflow |

**Agents & projects**
| Command | Action |
|---|---|
| `/agent` | Not built: it answers "coming". Sub-agents are started by the model (the `SubAgent` tool), not by a command; what they can do: README → Sub-Agents |
| `/project` | Start guided project building (vibe loop; in an empty folder, the Project Wizard first) |
| `/skill list` | The installed skills; `/skill new`, `install`, `remove` manage them (README → Skills) |
| `/governance report` | The governance predictions' hit rates and the intervention outcomes |
| `/s5` | Which S5 is deciding, and its last decision |

A command the engine does not know is looked up as a prompt template of that name
and sent as a message when one exists.

---

## 5. Screens & Modes

| Screen | What you do there |
|---|---|
| **Project Picker** | Choose the working directory |
| **Workspace** | Free-form developer chat with tools + sidebar (default) |
| **Guided** | Menu: New project / Work on existing / Fix a bug / Learn |
| **Vibe Loop** | Q&A → autonomous build → plain-language report (non-engineers) |
| **Project Wizard** | Research → brainstorm → design → plan for a new project |
| **Settings** | Model, temperature, context, tier, theme, tools, profiles |
| **Model Picker** | Choose what the engine can switch to: its profiles under llama.cpp, Ollama's installed models under Ollama |
| **Profile Wizard** | Create a reusable YAML profile |

Toggle Workspace ↔ Guided with `Ctrl+W`; `/mode` goes from Workspace to Guided.
A session always opens in Workspace.

---

## 6. The Workspace UI

```
┌──────────────────────────────────────────┬────────────────────┐
│ Context bar: context %                   │                    │
├──────────────────────────────────────────┤  Context Sidebar   │
│  Chat (you, assistant, tool activity,    │  · Session info    │
│  governance signals)                     │  · Files in context│
│                                          │  · Tool log        │
│  Worker animation while generating       │  · Sub-agents      │
│                                          │  · Memory (prior)  │
│  Command palette (/) + input             │  · Workflow status │
│                                          │  · Governance health│
├──────────────────────────────────────────┴────────────────────┤
│ Tool activity: the tools running now                          │
└────────────────────────────────────────────────────────────────┘
```

The sidebar is your window into what the agent is doing: the active model and
its context size, which files it has read, every tool call and its result,
sub-agent status, recalled memories from past sessions, the active workflow
phase, and governance health (context %, tool success rate, stuck-turn count,
tokens/sec). Its GPU line is read from Ollama on `localhost:11434` and stays
empty under llama.cpp.

---

## 7. Tool Approval & Safety

Tools fall into two approval tiers:

- **auto** — run without a prompt: the reading and information tools (Read,
  Grep, Glob, Ls, CodeIndex, web search and fetch), and also SubAgent, the
  contract tools and the project tools. `/tools` lists every tool with its tier.
- **approval** — the eight that change files or run commands: Write, Edit,
  MultiEdit, ApplyPatch, ReplaceFunction, NotebookEdit, Bash and Git. Git asks
  for every call, a `git status` included.

When the agent wants an `approval` tool, an **approval dialog** appears showing the
tool name, a description of what it will do, and a risk level. Choose **Allow**
(`a` / Enter) or **Deny** (`d`). Denying lets the agent try a different approach
rather than aborting. A request nobody answers for five minutes is given up: the
model is told that nobody answered, not that you said no.

To stop confirming for a session, use `/approve-all`. A download and a file that
holds secrets are not covered: under approve-all they are refused. (For
unattended/headless runs the engine can auto-approve, but interactive use
defaults to asking.)

---

## 8. Profiles & Settings

**Settings** (`/settings`, `Ctrl+,`). As of 2026-12-08 the TUI's Settings screen
does not open: the call that opens it hands the screen an argument it does not
take (`SettingsScreen(initial_config=…)`, `tui/localcode_tui/screens/workspace.py`),
which raises an error. Until that is fixed, set things in a profile. Of what the
screen offers, the running engine takes four as a live change: temperature, max
output tokens, timeout and context length (`engine/bridge/configHandlers.ts`). It
refuses the rest by name (model, tier, theme, the context thresholds), and the
screen's tool switches are not sent. Under llama.cpp a model is changed in the
profile, not in the running session.

**Profiles** are reusable YAML files in `~/.cynco/profiles/` (or project-local
`.cynco/profiles/`, which take priority). They support inheritance via `extends`.
A profile can pin the model, runtime params, capabilities, and an allow/deny tool
list:

```yaml
name: my-profile
extends: base-profile      # optional
model: qwen3.8:27b
temperature: 0.5
context_length: 32768
tools:
  allowed: [Read, Write, Edit, Bash, Git]
  denied: [WebSearch]
```

Create one through the **Profile Wizard** (`/profile new`) or by hand. The engine
runs the profile `LOCALCODE_PROFILE` names, and `default` when it names none; with
no `default.yaml` of your own, the one that ships with the engine. Environment
variables override profile values. Every key, and the order in which the layers
apply: README → Configuration.

Your **expertise level** (a profile's `expertise:`, or `LOCALCODE_EXPERTISE`;
advanced unless set): for beginner and intermediate the TUI explains each tool
call in plain language, and for beginner the engine blocks a tool call it
classes as dangerous.

---

## 9. Memory Across Sessions

CynCo remembers prior sessions per project. At the start of a task it injects
what it learned before (the goal, files touched, open threads); at the end it
writes a handoff. You'll see recalled memory in the sidebar. Use the
**SaveLearning** behavior (the agent does this automatically, and you can ask it
to) to record durable lessons.

---

## 10. The Browser Dashboard

While a session runs, open the URL the engine printed at startup
(`[dashboard] Governance dashboard on http://127.0.0.1:9161`; under the TUI that
line is in the project's `.cynco-engine.log`) for a richer view. An engine on the
default port keeps to it: 9161 is where the dashboard is, and only a second
engine on another port or home has it elsewhere (README → Quick Start).

**Finding your way.** The page shows one screen at a time. The **menu** (the button
at the top left) lists them all; on a wide window it stays open at the left, and the
button hides it. While a project's chat is open, the menu also has **New chat** and
that project's chats. The button at the top right explains the screen you are on,
where there is something to explain; in a chat it opens what the chat made (below).
The browser's or the phone's Back closes what is open over a screen first, then goes
back to the screen before.

**In a chat.**

- **The chat's name** at the top opens a small sheet: Project, Chat, Folder (where
  CynCo works; you can change it in the coding chat only), Model, and **Leave
  project**. On the PC, press the model's name there for the list to switch from.
- **The plus** beside the message box holds **Attach a file or a photo** (in a
  project chat) and the workflows (Plan, Test first, Debug, ...). A workflow puts
  its command in the message box; add your task and send. **Cancel workflow** is
  there too.
- **One button** at the right of the message box is **Send**, and **Stop** while
  CynCo works. Stop ends the model's answer and a command that is running. If you
  type meanwhile, Send shows beside Stop; a message cannot go until CynCo is done,
  so it stays in the box, and you send it then.
- **What CynCo did** is one line, such as "Read 3 files, ran 1 command". Press it to
  see each step, and press a step to see what it did. While CynCo works, a line at
  the end of the answer says what it is doing and for how long.
- **An approval or a question** stands above the message box until it is answered.
  If you are on another screen, **Needs you** shows at the top; press it to get there.
- **The bar at the right** (open on a wide window; otherwise the button at the top
  right opens it) shows what CynCo set out to do, its sub-agents, what the chat
  produced, and how full its memory of the conversation is. A part with nothing in
  it is not shown.
- Opening another chat, starting a new one or leaving a project ends an answer that
  is still being written, so the page asks first.

**The screens** (other parts of this guide call them tabs):

- **Chat** — the same conversation in the browser. Of the slash commands it sends
  the workflow ones and `/cancel`; a command that belongs to the TUI, such as
  `/reset`, is not sent, and the page says so.
- **Notices** — what CynCo itself has to tell you, outside any chat. The number on
  its row in the menu, and on the menu button when the menu is closed, is how many
  still wait for you. Some ask a question: read it, then press
  an answer; it is kept, and nothing on the page acts on it. Whoever asked reads
  it later: the nightly backup does what you answered at its next run (section
  11), while the daily check whether a newer llama.cpp is out only records your
  answer and never updates anything. Answer on this PC; a phone shows the
  notices without the buttons.
- **Governance** — live VSM graphs (S3/S4 balance, tool success, stuck turns,
  the S5 decision log). The row **Thinking Cap** says how many tokens the last
  model call was given to reason with, out of the profile's `reasoning_budget`,
  and why ("a tool call failed: working out why gets the whole budget"). CynCo
  sets it call by call; start the engine with `LOCALCODE_THINKING_CAP=fixed` to
  have the profile's number alone, as before.
- **Brain** — the model's per-token uncertainty and what the lens reads (README →
  The Brain).
- **History** — per-session analytics.
- **Config** — live parameter sliders, the **Models** list and **Phone access**.
  A change here needs the management token, except a model switch: on this PC
  the Models list switches with no token to paste (nothing is switched while a
  turn or a scheduled task is running).
- **Projects** — non-code projects: their chats, knowledge, artifacts and Inbox
  (README → Projects).
- **Missions** — the daemon's scheduled passes: move, switch off or pause one
  (README → Always-on missions).
- **Windows** — every background service and every terminal window on the PC,
  with whose it is; at the desk you can stop, start, hide, show or close one.
  Above the services, one line says how the nightly backup stands, when one is
  set up (section 11).

- **Learning** — what CynCo has recorded of your work to learn from, and the
  controls for it.

What each screen holds in detail: README → Governance Dashboard + Chat UI.

### From your phone

The same page works from a phone on your Tailscale tailnet. Set-up (the engine's
listener, the pairing code, revocation, troubleshooting): README → Phone access.

A phone has six of the screens: Chat, Projects, Notices, Away (what the scheduled
missions did while you were out), Missions and Windows. It opens on the project chat
CynCo is in, or on Projects when there is none.

On the phone, Enter inserts a newline and the Send button sends. The red Stop button
ends the running turn and what it started: the model call is cancelled and a running
command is killed. If the screen
locks mid-turn the page reconnects on wake, fills in what the turn produced while it
was away (text, tool rows, pictures, in order), and redraws any approval card still
waiting. If the engine was restarted meanwhile, a project chat is redrawn from its
stored messages and the page says a turn ended unseen.

**Inbox.** Work a scheduled run did for a project while you were away waits in that project's
**Inbox** tab as a draft: read it, then **Accept** (it becomes an artifact of the project) or
**Discard**. The Away tab's first line says which projects have drafts waiting. How to aim a
scheduled run at a project: `docs/liveness-setup.md` → "A trigger aimed at a project". Configuration changes stay on the computer.
The security boundary and troubleshooting: README → Local tokens, and README → Phone access.

---

## 11. Backups

When a nightly backup is set up, CynCo copies the folders you named to the
backup folder every night at 03:00, while you are signed in to Windows. It only
copies: nothing of yours on the PC is changed.

- **Is it working?** The dashboard's Windows tab says so in one line, such as
  `Backup: last good night 2026-12-29 03:12, 214 files changed.` If it says
  `no good backup since ...`, the Notices tab says which folder and why. After
  three nights without a complete backup your phone gets one message a day.
- **Getting a file back.** Open the backup folder in File Explorer. Each thing
  that is backed up is a plain folder there, with your files as they were last
  night: copy the file back to where it belongs. For how a file was on an
  earlier night, open the earlier nights that the place the backup lives on
  keeps of that folder (its snapshots), and pick the night.
- **"Is this folder meant to be this much smaller?"** A folder that suddenly
  holds under half of its files, or none, or is gone, is not copied, so a
  deletion on the PC is not repeated in the backup. The Notices tab asks you.
  **Yes**: that is right. A smaller folder is copied as it is now at the next
  backup; an empty or a gone one keeps its copy and you are not asked again.
  **No**: the backup is left as it is, the earlier files are still there to
  copy back, and the question comes again the next night, so you can still say
  yes. Either way the dashboard's line then says that the folder is held back
  at your word, and you get no warnings about it.
- **"The backup noticed a change."** A folder that was backed up before and is
  no longer on the PC keeps its copy; this notice tells you which one. It asks
  nothing.
- **What it does not do.** It does not run while you are signed out or the PC
  is off, and it does not wake the PC; a missed night runs when the PC is next
  on. It is one copy: it does not replace a second one kept somewhere else.

What is copied and where is in the backup's settings file; the details are in
`engine/backup/CLAUDE.md` and `docs/decisions/2026-12-28-nightly-backup.md`.

## 12. Troubleshooting

- **"Model not found" / health check fails** — confirm the backend is running
  (`ollama list`) and that `LOCALCODE_MODEL` matches an installed model.
- **Engine won't connect** — read the project's `.cynco-engine.log`. When another
  engine holds port 9160, an engine on the default port and home asks for it for
  ten seconds and then exits, saying `[ws] Port 9160 in use`; it does not move
  to 9161 or 9162 (only a second engine on another port or home does). Stop the
  other engine, or use it.
- **Slow first response** — the project is being indexed, or, on llama.cpp, the
  model is being loaded; subsequent queries are faster. Semantic search wants
  `nomic-embed-text`; without it, search runs on keywords only.
- **Agent seems stuck** — give it time; long Read/search sequences are normal
  work, not a hang. Governance will nudge or restrict tools if it truly loops.
- **Can't read the engine console** — the TUI owns the terminal; check log files
  rather than expecting console output.
