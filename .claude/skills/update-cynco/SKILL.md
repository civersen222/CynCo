---
name: update-cynco
description: How to change CynCo (also called LocalCode, Synco or the engine; the local coding-agent engine in C:\Users\civer\localcode) so that the change is right the first time and counts toward the owner's goal, the top of the Hugging Face Harness Leaderboard. Use this skill before any work on the CynCo repository, whether it is a bug fix, a feature, a governance or VSM change, a prompt or tool change, the llama.cpp or remote provider, the dashboard, profiles, missions, benchmarks or documents, a review, a merge or a restart, a work order for other sessions, or deciding what to work on next. Use it even when the change looks small, and even when the request names only a file or a symptom.
---

# Changing CynCo

`AGENTS.md` is the rulebook for this repository: the subsystem map, the invariants, "How to change CynCo", "What a mechanism is". This skill does not repeat it. It is the order of work, and the checks the record shows get skipped, drawn from 321 logged failures, the owner's corrections and the hand-over notes of the sessions that came before you. `references/how-updates-went.md` has that record with its F-numbers; read it once, and again when something below seems like ceremony.

Two things decide whether an update was a good one. The owner can use what you built and nothing they relied on broke. And CynCo is closer to the top of the leaderboard, or you said plainly that this change is not about that.

## The one question: what does this do on the board?

The owner's standing goal: "any time we make modifications to cynco ... I want to be in the top of this harness contest. This is the only way we can be objective." The board runs every harness on the same model over 198 tasks, three attempts each, and CynCo runs there as one command per task through the remote provider, unattended, in a container.

Before any design, put the change in one of four classes, and say it in the outcome statement and again in the pull request. Say it to the owner in words ("this does not change CynCo's score on the board", "this stops runs that end without finishing, which the board counts as failures"), not as a class number they have never seen defined:

1. **On the board's path, expected to raise the resolve rate** (or lower time or cost at the same rate): by what mechanism, on which kind of task, and what measurement would show it.
2. **On the board's path, protects the rate**: it removes a way a run dies or wastes its budget. Name the failure and where it was seen.
3. **Makes measuring possible**: the box, the tunnel, the adapter, the transcript.
4. **Off the board's path**: useful to the owner for something else. Say what.

Most of the engine is not on the board's path: the llama.cpp provider, the dashboard, the daemon, missions, projects, images are not. A change there can be exactly what the owner asked for and still be class 4. What goes wrong is not saying so: a week of work that reads like progress toward the board and moves nothing on it. `references/leaderboard.md` has what the board measures, what voids a result, which code a board run executes, and the questions to ask of a change on that path. No local number exists yet, so every class 1 claim is a hypothesis until one does.

When you are asked what to work on next, the same question ranks the candidates: what stands between CynCo and a first measured number comes before anything that would tune a number nobody has.

## The work, in order

### 1. Orient

Read `AGENTS.md`, `docs/NOW.md` (the current objective and what is owed), the package `CLAUDE.md` of what you will touch, and the other sessions' notes if the session that started you names a notes folder. Then `references/this-pc.md`: the owner uses CynCo on this PC every day, and the costliest failures in the log are sessions that disturbed the live engine, loaded a model or wrote into the owner's data while testing something else.

### 2. Say the outcome

What the owner can do afterwards and how they will see it works, in terms they can check: a row on the dashboard, a line in the log, a command that now succeeds. Then the class from the section above. Then which of `AGENTS.md`'s four words applies: useful, correct, effective, or hypothesis. An idea whose effect nobody measured is a hypothesis however well it is tested, and it says how it would be shown effective.

### 3. Look at the real thing before designing

About twenty-two logged failures are a claim nothing checked against the code path: a comment that was not a mechanism, a log line that said "19 tools" while none were sent, a guide describing commands that do not exist. Briefs and work orders are claims too, including the one that started you and including the owner's: "be skeptical though because i can make mistakes. don't just implement if it will harm."

- Trace the real path: the entry point, the component that owns the state, its dependents, its failure paths, the tests that pin it. A name or a README sentence is not evidence.
- Read the artifact itself: the engine log, the binary's `--help`, the file on disk, the recorded numbers. Twice in one week the decisive fact was sitting in the live log (reading is always allowed; `references/this-pc.md`).
- When a read comes back empty, show that the same read finds something known to be there before you treat empty as an answer. "Measured nothing" has been taken for "measured zero" about twenty-five times.
- When the same operation exists in several places, find all of them before fixing one.
- For a symptom, list every path in the code that can produce it before you choose a fix, and say which ones the fix closes. A fix of the first cause found, with a second path left open, is the "one of three readers" failure (F27) again: the owner sees the symptom come back and the fix looks like it never worked.

### 4. Design the smallest complete change

- Reach for what exists. A new mechanism answers `AGENTS.md`'s six questions, in a sentence of the commit or, when it is consequential, a short record in `docs/decisions/`.
- A design that touches governance shows the viable system first: which system owns the decision, what is sensed, on which channel the decision travels, what comes back to say it was right. It is built on `engine/vsm`, never beside it.
- Unmeasured policy earns authority in steps: observe, advise, enforce. The pattern is S5's (`engine/s5/ruleAuthority.ts`). Acting where a person is present and only recording in an unattended run has been the shape that fits. Remember that a board run is unattended.
- One switch, through the existing mechanism (a `LOCALCODE_*` variable), and off means exactly the behaviour of before.
- One vertical slice: behaviour, interface, failure handling and tests, usable end to end. Nothing built and left unconnected: "a mechanism is finished when a test at the layer where the work happens fails without the wiring."

Collect what is the owner's to decide (the list is further down) and bring it once, on one sheet, each with what each answer does and your recommendation. Carry on with everything that does not depend on the answer.

### 5. Build with tests that can fail

About thirty logged failures are a test, a stand-in or a gate that could not fail.

- Write the test first and watch it fail for the reason you expect. For a wiring change, the test runs at the layer where the work happens: the real loop, not the function called with the input the caller should have built.
- **A stand-in behaves like the thing it stands for.** A stand-in model server sends what the real one sends: the usage chunk, the timings, the finish reason, a token a chunk. One that sent none of these hid two defects behind 13,434 green tests.
- An expected value is never built by the operation under test.
- A test written after its code has proved nothing until the line under it was broken once. `scripts/break_check.py` breaks one line, runs the tests that should notice, and puts the line back.
- A test that runs whole turns of the real loop gets a stated timeout for its file; under a full suite's load the 5-second default has failed tests that pass alone.
- Run targeted test files while you work. The full suite comes once, at the end.

### 6. Have it read by someone who did not write it

Before the pull request, hand the diff to a fresh reviewer: a subagent given the diff range, the design record as a claim to check, and the areas to probe, and not given your conclusions. Ask for defects with file, line and a concrete failing scenario, and for tests that would pass with the feature broken.

This is the step with the best record. Independent reviews found F278, F304, F305 and F321, the last of them a defect months older than the change under review, in work whose whole suite was green. Your own reading of your own diff finds what you already suspected. Then verify what the reviewer says before acting on it, and fix what holds in the same work.

### 7. Verify once, alone

`scripts/verify.ps1` takes the shared suite lock, runs the full engine suite, the type-check, the wiring audit and the TUI suite, gives the lock back, and prints one summary to paste into the pull request:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .claude\skills\update-cynco\scripts\verify.ps1 -Owner "<your session>"
```

It takes about four minutes and starts no engine and no model. Run it in the background and keep the PC awake while it runs.

No failing test is acceptable, one that failed before your work included: "EVEN IF THEY WERE PRESENT 'BEFORE YOUR WORK'". Three failures waved through as old once hid a deleted tool for two days. Find the root cause. If a failure is a timeout, run its files again alone and report both results. Report every check as ran and passed, ran and failed, or not run; never as passed by implication.

### 8. Write it down where it is owned

- One document owns each fact: the package `CLAUDE.md`, a README section, the user guide. Other places link to it.
- A failure you found, old or new, yours or not, goes in `docs/cynco-failure-log.md` with where, how, why, the fix and the rule. Cite the F-number in the change.
- What needs the card, a restart or the owner goes in `docs/NOW.md` as owed, with what to look for.
- Line references in the package documents move when the source does: `python .claude/skills/update-cynco/scripts/shift_pins.py <sha the documents were last right at> --write`. Write the code the way it reads best and let the script move the numbers.

### 9. Ship

- Merge `origin/main` into your branch if it moved (a merge, never a rebase), run the guards on the merged tree, then push and open the pull request against `main`, never against another branch.
- The description says: what changed, how it was tested with the numbers from `verify.ps1`, the leaderboard class, the review triggers of `AGENTS.md` that the diff meets, what is uncertain, what it costs to keep, what is owed.
- Never merge it and never switch auto-merge on. The owner merges on GitHub.
- A merge changes nothing on this PC until the main checkout is pulled and the engine restarted. That is the owner's word to give; the steps are in `references/this-pc.md`. After it, read the first screen of the engine log, and read the log again once the owner has used the change: that is the live check.

### 10. Report

Lead with what the owner can open: the pull request and its state. Then what changed, what was verified with numbers, what was not verified, and what waits on them. Quote real lines and numbers from the files; an invented example reads as something that happened.

## When the owner asks for the plan first

A plan is the work above, written before it is done, so it carries every step and not only the design: what the owner will see; in words, what it does on the board; what you read and what it showed (with the file, the symbol, the log line); every path to the symptom and which ones the change closes; the test that will fail first and at which layer; the independent review; the verification; where it ends (a pull request the owner merges, and the restart that is theirs to give); and, last, the questions only the owner can answer, each with your recommendation. A plan that stops at the design leaves the owner to guess the rest, and the rest is where the record says updates went wrong. When they asked for the plan first, building waits for their word; reading and checking do not.

## What is the owner's to decide, and what is yours

Ask first, with the evidence and what each answer does:

- Removing, disabling or rewriting a capability. "Dead" can mean unwired: wire it, or ask.
- Widening a security boundary: binding beyond loopback, a weaker token scope, a new allowlisted frame.
- The model, the quantization, the llama.cpp build, a profile's values. Never fold these into "the recommendations".
- Any download or package install. Docker Desktop is never an option.
- Stopping or restarting the live engine, the model server or the PC. Say first what it will end.
- Changing what a recorded signal means, or anything else the ledger's rows are compared on.
- Merging a pull request.

Everything else is yours, and the owner wants it done, not described: "YOU START IT." Do not stop to ask whether to continue, do not offer a plan in place of the work, and do not split what can be one pull request, one restart and one live check into several.

## Found on the way

A defect you find while doing something else is fixed in the same work: "always always always fix the things you find." An idea goes to the backlog in `docs/NOW.md`. When the fix is itself one of the decisions above, fix what is safely yours and bring the rest as one question; do not park the defect.

## What is in this skill

| File | Read or run it when |
|---|---|
| `references/leaderboard.md` | Classing a change; touching the loop, tools, prompts, governance, context or the remote provider; planning what to work on |
| `references/this-pc.md` | Before the first command; before any test that needs an engine; at merge and restart time; when a shell command misbehaves |
| `references/how-updates-went.md` | Once at the start; when deciding whether a check is worth its time; when writing a brief for another session |
| `scripts/verify.ps1` | The end-of-change verification, under the suite lock |
| `scripts/break_check.py` | Proving that a test written after its code can fail |
| `scripts/shift_pins.py` | Moving the documents' `file:line` references after source edits |

When you write a brief for another session, give it this skill by name, the outcome and its class, what you already ruled out, and the whole recipe for anything that could start an engine, or the instruction to start none.
