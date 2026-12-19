# Working on the owner's PC: the live system and the hazards that have cost sessions time

The owner uses CynCo on this PC every day. A session that changes CynCo works beside a running system, and most of the time lost to something other than the change itself was lost here.

## The live system

| What | Where | Rule |
|---|---|---|
| Phone engine (headless) | bridge 9160, dashboard 9161, HTTPS proxy 9443 | Never stopped, restarted or sent a message without the owner's word |
| Model server | 8081, on the RTX 5090 | Never loaded, unloaded or pointed anywhere else; the card is the live engine's |
| Embedding server | 9165 | Left alone |
| Daemon, box reporter, approval listener | Task Scheduler tasks | Left alone |
| CynCo home | `C:\Users\civer\.cynco` | Read only. Never write there or under `C:\cynco-models` |
| Camera drive | `D:` | Nothing goes there: no logs, backups or working files |

- **Reading is fine, and often the fastest way to the truth**: the engine log (`~/.cynco/engine-headless.log`), a binary's `--help` and `--version`, a copy of the governance database (`~/.cynco/governance/governance.db` with its `-wal` and `-shm`; the 0-byte `~/.cynco/governance.db` is not it). Never print a token or a pairing code from a log: filter those lines out.
- **No second engine** as a way of testing. A test engine on this PC has loaded a model through Ollama, and one with a scratch home downloads a model server and unloads the image PC's models. What a test needs from an engine, it gets from the real loop against a stand-in server on port 0. If a second engine is truly needed, README's "A second engine beside a live one" lists every setting it takes, and it is the owner's call.
- **No Docker Desktop, ever**, and no suggestion of it. No download and no package install without the owner's yes.
- **What needs the card or a restart is written down as owed**, with what to look for, and not done.

## After the owner merges

The engine runs from the main checkout, `C:\Users\civer\localcode`. A merge on GitHub changes nothing on this PC until that checkout is pulled and the engine restarted. When the owner asks for it:

1. `scripts\cynco-services.ps1` (bare) shows what is running. Check that no daemon task holds the card (`~/.cynco/gpu-busy.json` absent) and no mission is running. Say what a restart will end before ending it.
2. `git -C C:\Users\civer\localcode pull --ff-only origin main`.
3. `scripts\cynco-services.ps1 stop engine`, then `start engine`. Restart the daemon too only when `engine/daemon/` changed. A docs-only merge needs none.
4. The dashboard answers on `http://127.0.0.1:9161` within seconds; read the first screen of the engine log. With a lazy model the start says "llama-cpp's model is not loaded until a request needs it (lazy)": the model loads at the first message. "NOT reachable" at start is now a fault: an eager engine whose server is not running, or another provider's server down (F337). An engine from before F337 said "NOT reachable" at every lazy start.

## Shell and files

- The Bash tool is Git Bash; the owner's shell is Windows PowerShell 5.1 (no `&&`, no ternary). A bare `bash` from PowerShell is WSL. In PowerShell 5.1 a trailing `2>&1` on a native program turns its stderr lines into errors and reports failure for a command that succeeded.
- **A heredoc loses one level of backslashes.** A regex or a `\n` written through a heredoc arrives changed, and once became a backspace byte in source. Write anything with escapes through the file tools, or put the script in a file and run the file.
- **The working tree is CRLF** (`core.autocrlf=true`). A script that edits a file reads it with `newline=''`, finds its line ending, and writes it back the same way.
- `engine/` and `tui/` hold embedded git folders: run git from the repository root only.
- **Never `git stash`**: the stash is shared by every worktree and session. Set work aside with a commit on your branch.
- `.claude/` is excluded in this clone's `.git/info/exclude`. A new file of this skill is added with `git add -f`.

## Tests on this PC

- **Full suites run one at a time**, under the lock folder `C:\tmp\cynco-suite-lock`. `scripts/verify.ps1` of this skill takes it, runs everything and gives it back. Five suites at once on 2026-12-08 produced 271 and 281 failures on commits that pass alone. The lock is a convention the sessions of that day kept; `docs/NOW.md` leaves it to the owner whether it becomes a rule. Keep it all the same: it costs nothing, and a session that ignores it breaks the others' runs.
- **Hold no Git Bash open while a suite runs, not even a loop that waits for it: wait from PowerShell, or for the notification.** Git Bash keeps one `/tmp` for the user as long as any of its processes lives. A shell that joins during one run keeps that run's temp folder as `/tmp` after the run deleted it, and every `bash.exe` the next run starts says `warning: could not find /tmp`; four guards of `containmentWiring.test.ts` failed so on 2026-12-19, minutes after passing on the same tree (reproduced on purpose).
- A failure in a full run is read after its files were run again alone. A timeout under load and a real failure look the same in the summary line.
- **A fresh worktree has no `node_modules`.** Packages resolve from the main checkout by walking up, but the type-check guard looks in the worktree itself. Copy `C:\Users\civer\localcode\node_modules\typescript` into the worktree's ignored `node_modules\` (a local copy; never a junction, since removing the worktree would walk into the main checkout's packages).
- The suite's setup refuses `fetch` to the live service ports and clears the shell's `LOCALCODE_*` variables. A test server asks for port 0.
- A test that runs whole turns of the real loop takes one to three seconds alone and several times that in a full run: give its file a stated timeout instead of living under the 5-second default.

## Documents and guards

- **Line references.** The package documents cite `file.ts:123`, and a guard fails when the named symbol is more than two lines from that line. One added line in `engine/bridge/conversationLoop.ts` moves about ninety references in eleven documents. Write the code the way it reads best, then run `python .claude/skills/update-cynco/scripts/shift_pins.py <sha the documents were last right at> --write`. Run it before adding new references of your own, and check by hand any text a merge with `main` brought in. Run it once per commit: a second run against the same base moves every reference it moved again (2026-12-18, R3: twelve references, nine the guard caught and three within its two lines of slack). After the source changes again, give it the commit you last ran it at only if that commit holds those documents; otherwise put the moved lines back first.
- **The README's variable inventory is generated** (`node scripts/generate-env-docs.mjs`; it writes, `--check` only compares). A read site written as `env.X || 'default'` keeps its default in the table; one that goes through a helper reads "not derived".
- A new `governance.status` field or protocol event has guards that count them (`engine/__tests__/guards/`).

## Pull requests on this repository

- Always against `main`, never stacked on another branch: a stacked one was merged into its parent branch and never reached `main`.
- CI's run can read "success" while the full Linux suite failed: that job is advisory. Read the jobs.
- With several sessions working, `main` moves under you. Merge it in (never rebase, never force-push), run the guards on the merged tree, and expect conflicts in `docs/NOW.md`, `docs/cynco-failure-log.md` and `README.md`: keep both sides.
- Never merge a pull request and never switch auto-merge on. The owner merges on GitHub.

## Long work

- Before ending a turn with work still running in the background, ask the app to keep the PC awake; it has idle-slept under a running workflow.
- Other sessions leave notes in the shared notes folder the starting session names. Read them first, and leave what the next session needs there.
