# The night shift: what CynCo looks at while nobody is using it

Date: 2026-12-14. Status: the approach and its order were approved by the owner that day ("Go with your order"). Nothing in it is built. Three pieces are built first, in parallel, each with a record of its own; this document is what they share and none of them edits it.

## What was asked

The owner, 2026-12-14, about the system notices section (`docs/decisions/2026-12-14-system-notices-and-build-check.md`):

- "I don't want it to run when the system is very busy, but there's definitely going to be times overnight where, nothing is happening"
- "self-improvement scans. What's working, what's not working, how could we make it better, potentially, that I could feed to you to update."
- "We could have it do security scans. I'm becoming increasingly paranoid about security. We were already doing an automated security thing for this. Maybe we start thinking about doing that a little bit more seriously."
- "My big concern there, though, is system resources. So I don't want it to take up tons of resources all the time. I want it to be more of a check-in kind of thing at night when nothing is happening."
- "Could search the web for harness improvements, models that might work well on our system."
- "Review the cybernetics. [...] Like really building out like the cybernetic map overnight, like cybernetic map like Stafford Beer would do."

And of a model that attacks the week's code changes: "I like the model attacking the code changes, I do worry about it doing crazy and doing something weird that really damages my pc. It needs to be well sandboxed and targeted testing."

## The viable system

The system in focus is the one the metasystem design names (`docs/decisions/2026-11-11-metasystem-design.md`): the household, with the owner as System 5. That design's own table says of System 4, the look outside and ahead, "Nobody", and of the audit channel "`naswatch.py` for the NAS and router only". The night shift fills those functions on the main PC, where the files and the model are. The watcher on the doorman stays what it is.

| Function | Night job | Reads | Authority |
|---|---|---|---|
| System 3*, the audit: the operation read directly, never its own report of itself | **Security watch**, nightly, no model | What listens on this PC, what starts with it, who is paired, what protects it | Records and reports what changed |
| System 3*, turned on the code | **Code attack**, weekly, the local model | The week's commits | Reports what it could show with a test |
| System 3, inside and now | **Self-review**, weekly, the local model | The outcome ledger, the failure log, the engine's logs, the owner's answers to notices | Proposes up to three changes, as text to hand to a session |
| System 4, outside and ahead | **Outside look**, weekly, the local model and the web | Harness ideas, models that fit the card | Reports |
| The regulator's model of the system (Conant and Ashby) | **The map**, one part a night | The code and the records | A document that grows; every finding of the other jobs has a place on it |
| System 2, coordination | **The gate**: night work yields to everything else | The owner's input, the engines' activity, the processor, the card | Acts, on its own jobs only |
| System 3's resource bargain | **The budget** | Minutes of model time a night | Acts, on its own jobs only |
| System 5 | The owner. The Notices tab is the channel, and an answer there is the teachback that corrects the model | | |

Autonomy: everything else runs the same with the night shift dead, and the night shift stops nothing but itself. It is not the alarm: a notice waits to be read. Ringing the phone, and closing a door, belong to the metasystem design's alarm loop and are not built here.

## The gate

Rules every night job runs under. The first piece builds them.

- **When.** Between midnight and 06:30 local time, and only while the PC is quiet.
- **Quiet** means all of: no keyboard or mouse input for 30 minutes (`readIdleSeconds`, `engine/power/reporter/idle.ts`; a reading that cannot be taken is not quiet); no turn, model request or one-shot open in any engine, no claim in `gpu-busy.json`, no open integrity baseline; and the processor mostly idle over the last minute, which covers a test suite or a game the gate knows nothing about. A job that loads the model also needs the card free of everything but the desktop.
- **Yielding.** Quiet is looked at again every few seconds while a job runs. When it ends, the job's whole process tree is ended (`engine/processTree.ts`) and the job is marked cut. A cut job starts over on another night; nothing is resumed half-way.
- **One job at a time**, each in a process of its own with its own time cap, so the daemon's event loop stays free.
- **The budget.** At most 60 minutes of model time a night in all. A job without a model takes minutes.
- **One notice, or none.** A job leaves at most one open notice (`engine/notices.ts`: a repeated id is the same notice). A night with nothing to say sends nothing.
- **Reads and reports.** No job writes outside its own state folder under the CynCo home and the notices folder. No job downloads, installs, updates, fixes, commits or closes a door.
- **The web and the private files never meet.** A job that reads web pages reads none of the owner's private files in the same run: a page can carry instructions.
- **Authority is earned in steps** (`AGENTS.md`, "What a mechanism is"). A job without a model may run from the first night. A job with the model runs once by hand with the owner watching, then at night, and its findings are advice.
- **Off** with one switch for the whole shift.

## The code attack's box

The owner's condition: "well sandboxed and targeted testing". The design, which the third piece builds without ever loading the model:

- **Target.** The commits that reached `main` since the last attack, at one pinned commit, in a throwaway clone made for the run (`git clone --no-hardlinks`). Never the live checkout.
- **The box.** It runs as a contained unattended run (F242, `docs/decisions/2026-11-23-mission-containment.md`): a throwaway home, a low-integrity token the kernel enforces, the path check, the tool-call audit, the integrity baseline and latch. A run that cannot be given all of that is refused by name.
- **No shell, no web.** The model is given the tools that read (Read, Grep, Glob) and Write, into the clone only. No Bash, no Git, no web tool, no sub-agent. It cannot run anything itself.
- **Targeted testing.** For each flaw it claims, the model writes one test file that fails on today's code because of the flaw. The harness, not the model, runs exactly that one file, one at a time, inside the same box, under a time cap, its process tree owned. A claim whose test fails on its own assertion is **shown**; any other is **not shown** and listed apart.
- **Bounded.** A cap on the run's time, on its turns, on the number of claims and on each test.
- **It changes nothing.** No commit, no push, no pull request, no fix. The clone is removed with the run. What remains is one notice: what was shown, with the file, the claim and the assertion that failed.
- **What the box does not hold** is what the containment record says it does not: reads and the network. With no shell and no web tool the model has no way to send anything out by itself; a test file it wrote runs at low integrity and could read a file and open a connection. That is the remaining risk, and the piece's own record must say how far it reduced it.
- **First run by hand**, with the owner's yes and the owner watching.

## Order, and the three pieces built now

Security first. Built in parallel from the branch `claude/night-shift-base` (pull request 307 and this document):

1. **The gate and the security watch**, as one slice: the gate with its first job. New package `engine/night/`, one hook line in `engine/daemon/main.ts`, one switch.
2. **The findings GitHub already has**: each of the 60 open code-scanning findings judged real or not, with evidence, and the real ones outside the box's own code fixed.
3. **The code attack**, as a command run by hand: new package `engine/codeattack/`. Wired into the gate only after its supervised first run.

After those: the self-review, the outside look, the map.

## Decisions that are the owner's

Each piece takes the conservative option and says so at the top of its pull request.

- May the nightly watch read this repository's scan findings from GitHub? That needs a read-only token kept on this PC. Built without one.
- The nightly look-up of the repository's package versions against a public vulnerability database is a new request to the outside. It names public packages of a public repository and nothing else.
- GitHub's own alerts for vulnerable packages are switched off for this repository. Switching them on is a repository setting.
- Dismissing a false finding on GitHub is the owner's; the second piece lists which and why.
- A change inside the box's own code is proposed, never made, by these pieces: its acceptance was run by hand.
- The first live code attack.

## Measured on 2026-12-14

- In the 14 days before, no CynCo chat or run was written between 00:00 and 07:00 local time; a Claude Code session was written to in that window on one night.
- The System log shows no sleep or wake since 2026-11-27, and the idle sleep timer is set to never: nothing has to wake the PC for a night job.
- No daemon pass has run since 2026-11-26 (the last line of each mission's `runs.jsonl`); `schedule.json` switches off 7, 3 and 8 triggers of the three missions. A night job with the model would be the first unattended model run since then.
- GitHub's default code scanning runs weekly on this repository: 60 findings open, 46 rated high, 22 of those outside test code, the oldest from 2026-10-30. None was judged here. Nothing in CynCo reports them. Secret scanning with push protection is on; alerts for vulnerable packages are off.
