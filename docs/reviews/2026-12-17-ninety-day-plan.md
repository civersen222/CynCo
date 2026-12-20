# The 90-day improvement plan: handoff and work items

The owner's standing engineering instructions of 2026-12-17 (six phases: reliability, maintainability,
measurement, governance tests, simplification, optimization). They run beside the current objective in
`docs/NOW.md` and do not replace it. This file is the one return point: the handoff on top, one row a
work item below, evidence in the documents that own it. When this file and the code disagree, the code
and its tests are right and this file is corrected.

## Current handoff

- **Current work:** every phase has been worked through once, and the pilot of G3 was run on the card on
  2026-12-20. It led to F341, fixed and checked on the card the same day; the owner asked for its pull request,
  merge and restart. What is left needs the owner: the rest of the live checks. The plan's work is pull request 328
  (merged 2026-12-19, branch `claude/cynco-90-day-agent-r1-2901d5`) and, for F341, the branch
  `claude/f341-a-ban-is-not-an-order`. Its failure entries are F335 (R1), F336 (R2), F337 to F339 (R3), F340 (O1)
  and F341 (G3's pilot); the first three commits call F335 to F337 by the numbers they had before `main` took F334.
- **Last confirmed fact:** in the pilot both launch budgets passed 11 of 14, and one call in 341 was long enough
  for the two to differ, so it says nothing about them. All six failures were on messages that forbid changes,
  for which CynCo's own contract demanded modified code and a commit. With that fixed the same three tasks passed
  12 of 12, where they had passed 6 (F341).
- **Next action:** see that F341 is live (the engine runs a `main` that holds `withoutBansOnAll`); then the owner's
  decisions under "For the owner".
- **Remaining uncertainty:** two parts have been seen on the live engine (R3's start-up line, F339), the rest has not. F341 was measured on three tasks made with such messages in them, and on nothing else.
- **Return after exploration:** nothing is parked.

## Work items

Status is of the automated evidence only: `queued`, `active`, `blocked`, `verified`, `superseded`.
What was seen on the live engine is a separate section.

| Item | What it is | Status | Evidence |
|---|---|---|---|
| R1 | A compacted conversation, stopped and resumed, is the one that was live | verified (tests), committed `6fc92e5f`; live check owed | `engine/context/CLAUDE.md`, "What the journal holds for a compaction"; F335 |
| R2 | An interrupted tool call is reported as what is known about it | verified (tests), committed `49ac19b0`; live check owed | `engine/bridge/CLAUDE.md`, "A resumed run is told what is known about a call"; F336 |
| R3 | The terminal, dashboard and phone say which model is serving | verified (tests), committed; live check owed | `engine/bridge/CLAUDE.md`, "What the terminal app is told about the model, and by whom"; F337, F338, F339. The dashboard and the phone needed no change: each outcome of a switch has its own sentence and the phone is display only (`dashboard/modelList.test.ts`) |
| M1 | Where two paths can disagree, from R1 to R3 | verified | "M1 and M2" below: the calls the loop refuses itself, seven copies of one account |
| M2 | One responsibility extracted with characterization tests | verified (tests) | `refuseCall`, `engine/bridge/CLAUDE.md`; `engine/__tests__/bridge/refusedCalls.test.ts` |
| B1 | What the existing benchmark numbers mean | verified (tests); no model run | `docs/BENCHMARKS.md` §2.1; `engine/__tests__/ablationRunner.test.ts`, `ablation.test.ts` |
| B2 | The model comparison beside the pooled report | verified (tests, and the 298 committed rows) | `scripts/cynco-model-breakdown.mjs`; `benchmark/cynco-ledger/README.md`, "The breakdown by what served each mission" |
| B3 | A small repeatable personal benchmark | verified (tests); no model run | `benchmark/personal/README.md` |
| B4 | The scorecard, defined before tuning | verified (tests); no baseline, no owner minutes | `benchmark/personal/scorecard.mjs`, same README |
| G1 | What changes between the two ablation conditions | verified (tests); the table is from the code, not from a run | `docs/MANUAL.md` §5.3; `freshStart` in `engine/ablation.ts` |
| G2 | The dynamic thinking budget as the first experiment | four of its five questions answered from 2,292 recorded calls; the fifth needs a real run | `docs/decisions/2026-12-19-thinking-cap-comparison.md`; `scripts/cynco-thinking-cap.mjs` |
| G3 | A comparison that could change a mind | pilot run 2026-12-20: "too close to say", the tasks are too short to tell; led to F341 | the same record, "The pilot" |
| S1 | The expensive mechanisms, classified | done, for what this plan touched | "S1" below |
| S2 | One simplification with evidence | verified (tests, and the same output before and after) | "S2" below |
| O1 | The most consequential observed bottleneck | verified (tests, and the nine recorded turns replayed) | F340 |
| O2 | Validation and the final report | partial: no model was run on the version from before this plan | "The final report" below |

## R1 in one screen

**What the owner can do now.** A daemon task that was paused after a compaction resumes with the
conversation it had: the summary, its pinned brief and requests, the list of what it committed and the
last messages verbatim, with every tool call still paired with its result. On the leaderboard this is
off the board's path: a board run is one task in one process and never resumes a journal.

**What was wrong, and the choice made.** The journal's compaction record held the summary alone. The
record now carries `kept`, the messages the loop held beside the summary, by value. References to the
message records already in the file were considered and refused: the conversation in memory is not
those records one for one (context blocks a turn never journals, pruned reads, the trimmed tail,
anchors that are in no record), so an index would name the wrong messages. Cost: the kept messages are
in the file twice, at most one compacted conversation a record (2,312 then 2,602 characters a record
over six compactions of a 200-character text chat, flat from the second on).

**Four more defects on the same boundary, fixed with it:** a record cut off mid-write took the next
record with it; a compaction that replaced nothing still closed the file tracker's window (and after a
swap, the other conversation's); a swapped-in conversation inherited the previous one's file tracker;
and a task paused twice started over, because a resumed engine announced only the empty journal its
loop was built with and the daemon parked the task under that one.

**The independent review** (a fresh reviewer given the diff and the claims, not the conclusions) found
the last of those, which predates this work, and one gap in the fix itself: a conversation swapped in
while the compaction measured the task's commits was summarized and the compaction reported as
applied. Both were reproduced by a failing test and then fixed. It also named five tests that could
pass with their feature broken; three were rewritten (the store's own failed write, the count of
unreadable records, the reader from before the change run word for word on a new file), each then
shown to fail with its line broken. Two stand as they are and are named for what they are: "whose
summary failed" passed before the change too (it pins behaviour that was already right), and the
picture case places the picture by hand, as the loop does, and not through a project turn.

**Limits.** A record from before the change resumes from its summary alone, as it did: what it kept
was never written. Pictures and the per-turn project knowledge block are deliberately not in the file.
File operations after the last compaction are in no record. A message whose own write failed is
missing until the next compaction record. A chat on the desk or the phone has no resume command: the
only production caller of `resume` is the daemon's one-shot (`engine/daemon/oneShot.ts`).

**Going back.** `git revert` of the change. No journal is rewritten by either version, and the older
reader reads a new record as it read every record (the summary alone).

## R2 in one screen

**What the owner can do now.** A daemon task paused while it was running tools resumes knowing what
happened to each call: a finished call keeps its own result; a running one is said to be of unknown
effect, with "check before repeating" (or "safe to run again" for a call that only reads, and what
the file shows for a Write); a call that never started or was waiting for approval is said not to have
run. Nothing is claimed that the journal does not record. Off the leaderboard's path: a board run is
never paused and resumed.

**What was wrong.** The loop journals a reply's calls with the reply and their results only when the
whole batch is done. The resume repair answered every call left between the two "interrupted before it
ran ... Re-issue it", which invited repeating a Write already on disk or a command that had finished.

**What changed.** A receipt per call in the journal: `listed` with the reply, `asked` before an approval
card, `started` before the tool's first effect (hooks in the executor, after every check and approval),
`result` as soon as each call of the batch ends. The repair answers by the first that holds. A call
whose start cannot be written is refused unless it only reads, so "did not run" can be trusted.

**The independent review** found five defects in the first version, each reproduced by a failing test
and fixed before commit: a guard pin the hook broke; a call left open when a message after its reply
answered its sibling (the output-cap path); a `started` that failed to write and then read "did not
run"; an id a server used again picking up an earlier call's result; a line of JSON that is not a record
making `resume` throw. Also from it, said plainly in the owning text: no resumed run can meet the
"waiting for approval" case today, because the daemon's runs approve all and refuse downloads and
secret paths instead of asking.

**Costs and limits.** Every tool result is in the journal twice. On a disk the journal cannot be
written to, a call that changes something is refused where it used to run unrecorded (reads go on); the
owner is told once. `started` is not fsynced: a power cut (not a kill) can lose it. A journal written
before R2 has no receipts and its calls are answered "No record says whether this call ran".

**Going back.** Revert the change. A journal with receipts reads the same to the older reader (it
skips `tool` records); the older repair would answer its open calls as it always did.

## Last verification (2026-12-20, F341, uncommitted on `a2e2bcb8`)

`verify.ps1`, alone under the suite lock, 09:14 to 09:18: engine suite 903 files, 14,309 passed, 40 skipped;
type-check; wiring audit 585 passed; TUI 419 passed, 1 skipped. `npm run audit:packages`: 163 versions, no known
hole. Break checks: 18, all caught (three were missed first and have a test now). An independent reader found the
first form of the fix worse than the fault; what was changed for it is in F341.

## Verification of the review's fixes to B1 to O1 (2026-12-19, uncommitted on `d613656e`)

`verify.ps1`, alone under the suite lock, 12:07 to 12:11: engine suite 903 files, 14,255 passed, 40
skipped; type-check; wiring audit 585 passed; TUI 419 passed, 1 skipped. The run before it, over F340, the
thinking-cap report and S2 (11:49, on `1fe6777a`): 14,219 passed, nothing failed. Break checks on the
review's fixes: 18, of which 17 caught; the one missed (NaN handed to a grader) has a case of its own now
and is caught. `origin/main` had not moved and the branch merges cleanly.

On CI's Linux the run read "success" while the advisory full suite in it had failed on one test of this branch: the
ledger breakdown read the 170 MB ledger six times over and passed the 5 s of a test (6.4 s there, 1.5 s here). It
parses the ledger once now and counts its lines in the bytes.

## The independent review of B1 to O1 (2026-12-19)

A fresh reader with the diff and the claims, who ran probes of their own. **Held:** the halts (the replay is
faithful to the loop; all nine halt with the old rule put back, none with the new), the counts from the log
and the journal, and that no file of the owner's can be deleted by a run. **Found and fixed, each with a
failing test first:** a program a run left running made the whole command throw and lose every result; a
run could rewrite the grader of a case that came later; a slip in a command was counted as a second posting;
a case that only says what may not change was passed by a run that did nothing; a link a run made was not
seen; graders that passed a wrong answer in eight ways and failed a right one in five; the scorecard pooled
two states of uncommitted work; a counter leaked between runs; retries were counted after a success; a
missing ledger folder read as an empty one; and the halt rule still charged any new message in a chat that
once held a disagreement. **Corrected in words:** five sentences of this plan's documents that said more than
was shown. One claim was wrong outright and had been found meanwhile: "none of the 55 ended thoughts was
followed by a failed tool call" (it is 4 of 52, as often as after other calls).

## Verification of G1 (2026-12-19, uncommitted on `99fc6d27`)

`verify.ps1`, alone under the suite lock, 11:38 to 11:41: engine suite 902 files, 14,204 passed, 40
skipped; type-check; wiring audit 585 passed; TUI 419 passed, 1 skipped. Both leaks (an unfinished
contract and a moved parameter reaching the next run; S5's authority missing from a new home) failed a
test first.

## Verification of B1 to B4 (2026-12-19, uncommitted on `aa5e674a`)

`verify.ps1`, alone under the suite lock, 11:32 to 11:35: engine suite 14,199 passed, 40 skipped, **one
failed**: two fixtures of the personal benchmark were named `*.test.mjs` and no include glob named them
(`testFilesIncluded.test.ts`; the wiring audit failed on the same test). They are plain files under
`test/` now, which `node --test` finds; the guards, the personal benchmark and the three new test files
passed after it (the full suite ran again with G1, below). Type-check clean; TUI 419 passed, 1 skipped.
Break checks: 24, of which 23 caught; the one missed (a file a run may change is matched by its whole name)
has its test now. `--candidates` and the scorecard were run by hand as documented.

## Verification of M2 and the review's fixes to R3 (2026-12-19, uncommitted on `fa43e6ef`)

`verify.ps1`, alone under the suite lock, 11:17 to 11:20: engine suite 899 files, 14,111 passed, 40
skipped; type-check; wiring audit 585 passed; TUI 419 passed, 1 skipped. `npm run audit:packages`: 163
versions, no known hole. Break checks on `refuseCall`: seven of mine and five of the independent
reader's, all caught. Each defect the reader named failed a test before it was fixed.

## Verification of the rest of R3 (2026-12-19, uncommitted on the merge `2643d72e`)

`verify.ps1`, alone under the suite lock, 10:58 to 11:01: engine suite 898 files, 14,101 passed, 40
skipped; type-check; wiring audit 585 passed; TUI 409 passed, 1 skipped, in 12 s where it took 18 (the
terminal's bridge no longer dials `localhost`). Break checks, each with the tests passing unbroken
first: seven, all caught; one was missed at first (the app's own close) and has its assertion now. The
merge itself was verified at 10:48 to 10:51; its wiring audit failed four guards because a Git Bash of
this session held a deleted temp folder as `/tmp`, reproduced on purpose and noted in the update
skill's PC notes, and passed with none open.

## Verification of R3's first slice (2026-12-18, the final tree, uncommitted on `49ac19b0`)

`verify.ps1`, alone under the suite lock, 10:04 to 10:08: engine suite exit 0, 897 files, 14,085 passed,
40 skipped (as many as before; the new files skip nothing); type-check exit 0; wiring audit exit 0, 585
passed; TUI exit 0, 397 passed, 1 skipped (`tests\test_job_object.py:108`, "POSIX no-op path").
`npm run audit:packages`: 163 versions, no known hole. `git diff --check` clean. The run before it
(10:00) failed on one file of this change, `modelPickWire.test.ts`, which did not parse (an apostrophe
in a test's title): its three tests had not run, and a break check against it had read CAUGHT because
the file failed with nothing broken. Fixed, and every break check against that file run again with the
file passing unbroken first. `break_check.py` now runs the tests unbroken first and refuses when they
fail (`BASELINE FAILS`), and matches a two-line `--old` in a CRLF file, which it could not before.

## Verification of R2 (2026-12-18, the final tree, uncommitted on `6fc92e5f`)

`.claude\skills\update-cynco\scripts\verify.ps1`, alone under the suite lock, no other vitest process
at the start, 08:49 to 08:52: engine suite exit 0, 895 files passed, 14,077 tests passed, 40 skipped
(as many as in R1's run; the three new files skip nothing); type-check exit 0; wiring audit exit 0, 585 passed; TUI exit 0,
378 passed, 1 skipped (`tests\test_job_object.py:108`, "POSIX no-op path"). `npm run audit:packages`:
163 versions asked at OSV, no known hole. `git diff --check` clean. Break checks, each caught: the
`listed`, `started`, both `asked` hooks (by hand: the two lines are the same text), each call's `result`
in sequential and parallel batches, the Write disk check, resume passing the receipts, an unrecordable
start refusing, reads running regardless, reused ids starting afresh, the folder a Write ran in, a gone
folder saying nothing, calls answered after their reply, lines that are not records.

## Verification of R1 (2026-12-17, the final tree, uncommitted on `957c4e32`)

Run with `.claude\skills\update-cynco\scripts\verify.ps1`, alone under the suite lock, no other vitest
process at the start, 22:56 to 22:59:

| Check | Exit | Result |
|---|---|---|
| Engine suite (`npx vitest run`) | 0 | 892 files passed; 14,055 tests passed, 40 skipped |
| Type-check (`npm run typecheck`) | 0 | no error |
| Wiring audit (`npm run audit:wiring`) | 0 | 56 files, 585 tests passed |
| TUI suite (`python -m pytest tests/ -q -rs` in `tui`) | 0 | 378 passed, 1 skipped |
| Package look-up (`npm run audit:packages`) | 0 | 163 versions asked at OSV, no known hole; the Python ranges are printed as not asked |
| `git diff --check` | 0 | clean |

An earlier full run on the tree before the review's fixes passed too (889 files, 14,050 tests). One
run was started from the `tui` folder by mistake, found no test files and tested nothing; it is not
counted. Skipped, named by a run with the verbose reporter (14,055 passed, 40 skipped again): 40 engine
tests in 19 files, none in a file this change touches or adds. By what their own names say they need:
a file symbolic link this Windows account may not make (the containment acceptance, `containment`,
`integrity`, `imagegen/service` and `imagegen/store`, `rotate-log`, `uploadHardening`, `journalFence`,
`imageRoute`, `fileRoute`, `logCap`); another operating system (`jobObject` off Windows, `localToken`
POSIX permissions, `cynco-no-follow-walks` POSIX permissions, `daemon/precheck` off Windows, one
`cynco-sandbox` case that is `skipIf(isWin)`); a service or files that are not here (`ollama/client`
against a real Ollama, the polyglot exercises and their container). None of those gates opens with what this process has.
The TUI's one: `tests\test_job_object.py:108`, "POSIX no-op path". Seven break checks (one production
line broken, the tests run, the line put back) were each caught.

## Live observations (not test results)

- **2026-12-19, 15:03, engine and daemon restarted on `df1e74e9` (pull request 328 merged).** Seen: the first
  screen of the phone engine's log says "model is not loaded until a request needs it (lazy)" and no "NOT
  reachable" (R3); the History pane's transcript shows messages for each of the 12 newest of 100 sessions, where
  every one read "No messages found" (F339; rows counted, no text read); both services answered within 6 s.
  Not seen yet: a chat with a model on this version, and so nothing of F340 in real use.
- R3, still owed: in the
  terminal app, /model with no name lists the engine's profiles, a pick says "Asked the engine..." and
  the engine's own `[System]` line follows.
- R1: nothing has been seen on the live engine. Owed, with the owner watching and nothing unattended
  running: a daemon task paused after a compaction, resumed, paused and resumed again. Each time read
  `[session] Journal:` twice (the second names the first run's journal), `[one-shot] resumed <that id>`
  and never `could not resume`, and `[session] Resumed <id>: N messages` (N is the summary, the anchors
  and the tail, more than 1). A line `unreadable record(s) skipped` means the pause cut a record
  mid-write: note the count; the run goes on from the whole records.

## The final report (O2, 2026-12-19)

Written before the pilot of 2026-12-20. Where it says that no model was run, the pilot has run one since, on the new
version only: 22 of 28 attempts passed, and what stood in the way of the other six is F341. With that fixed, the three
tasks they were on and beside passed 12 of 12.

**1. What the owner can do now that they could not.**

- Trust a paused task to come back whole: after a compaction, and with a tool call cut off in the middle,
  the resumed run knows what it knew and is told only what is known about the call (F335, F336).
- Read in the terminal which model serves, from the engine and not from a guess, and be told when the
  engine is gone and when something typed went nowhere (F337, F338).
- Finish a chat that had two tool errors in it: the kill switch no longer stops those (F340).
- Read a past session in the dashboard (F339).
- Ask what a benchmark number means, from a runner in which a run that does nothing does not pass (B1 to B4).

**2. Baseline and candidate.** Baseline `main` at `957c4e32`, candidate this branch. **No model was run on
either**, so there are no pass counts, times or costs of real work to set side by side, and no owner
minutes. What was compared on both versions, with no model in it:

| | Before | After |
|---|---|---|
| The nine turns the live kill switch halted, replayed | 9 halted | 0 halted; five real failures in a row still halt |
| A run that does nothing, on `--run-ablation` | tool success 100 %, "success" | failed, with the file that is as it was |
| Second arm of a pair | starts on the first one's edits | starts on the fixture |
| Terminal's connect | 2.02 s | 0.001 s |
| Engine tests | 14,055 passing at R1 | 14,255 passing |

**3. Failures found and fixed:** F335 to F340, each with its test in its entry, and the two leaks of G1.
Remaining gaps: every live check under "Live observations"; the launch budget question; `make-chart` and
the other tasks have met no model, so whether they are too easy or too hard is unknown.

**4. Governance.** *Hurt:* the kill switch, by a miscount, now fixed. *Did next to nothing observable:* the
dynamic thinking cap (55 of 2,292 calls, at most 16 minutes of 7.2 hours), the nudges (2 in 217 turns), the
stuck signal (none). *Still needs a real measurement:* whether any of it makes a task go better, the
launch budget and the temperature moves (815 of 3,339 calls). The trust score withheld one tool, `LookAt`, on
388 calls, mostly because the image box was slow (idea 2).

**5. Simpler, experimental, and how to undo.** Simpler: a refused call has one account where there were
seven (M2), and which files the ledger is and in what order is said in one place where it was in three (S2). Experimental: nothing new acts on a turn.
Each item is its own commit on this branch and can be reverted alone; no file of the owner's was
rewritten. Journals written by this branch read the same to the engine before it (R1, R2).

**6. The three next ideas worth most.**

1. *The launch thinking budget at 2,048.* 17 % of calls think up to 4,096 and spend half of all reasoning.
   Cheap test: comparison B of the record. Stop if one task is lost.
2. *A tool is hidden because another machine was slow.* Every one of the 388 calls that were offered fewer
   tools lacked the same one, `LookAt`, in 17 turns; 20 of its 31 failures were the image box not answering
   in time, and the model went back to it whenever it was offered. Since pull request 326 the chat model is
   shown the pictures itself, so this may be over. Cheap test: count `Demoted tools excluded` in the engine
   log a week after the next restart. Stop if it is gone; otherwise a time-out of a service is no evidence
   against a tool, and the score should not take it.
3. *A resume command for a desk chat.* The journal can carry it since R1. Cheap test: resume one real chat
   by hand in a scratch home and read whether the model goes on sensibly. Stop if the owner starts new
   chats anyway.

**How the owner said it would be judged:**

| Criterion | State | Evidence |
|---|---|---|
| Continuity | demonstrated in tests, through fresh loops on the same journal and a second compaction; **unmeasured live** | F335, F336; `session/resumeAcceptance.test.ts` |
| Honest controls | demonstrated in tests on the terminal and the dashboard; **unmeasured live** | F337 to F339 |
| Measurable usefulness | partial (2026-12-20). A question that forbids changes: 6 of 12 passed before F341, 12 of 12 after, in a third of the time, on tasks made for the benchmark. On the owner's own work: the kill switch repair, on their recorded turns. No governance mechanism was shown to help | `docs/decisions/2026-12-19-thinking-cap-comparison.md`, F340, F341 |
| Maintainability | demonstrated | M2, S2 |
| Room to explore | demonstrated for this plan: this page is the way back in | this page |
| Honest limits | demonstrated | every "owed" and "unmeasured" above |

## S1: what this plan touched, classified

| Mechanism | Value to the owner | Correct | Effective | Cost | Authority | Decision |
|---|---|---|---|---|---|---|
| Kill switch (five failures) | ends a turn whose world is broken | was not: F340; is now | unknown | 9 turns of 217 in four weeks, each needing the owner | stops a turn | keep, improved |
| Dynamic thinking cap | none seen yet; they asked for it | yes, 55 of 55 held by the server | unknown; at most 16 min of 7.2 h | two log lines a call, about 300 lines of code | shortens one thought | keep under observation |
| Launch thinking budget, 4,096 | stops a runaway | yes | unknown | half of all reasoning goes to calls that reach it | ends a thought | investigate (comparison B) |
| Stuck signal and its tiers | stops a loop | yes | unknown | none: never fired in 217 turns | redirects, halts at 15 | keep: a rare recovery path |
| Nudges without a contract | pushes a run that only talks | yes | unknown | 2 in 217 turns here; up to three calls after a finished coding answer | adds a message | keep under observation |
| Trust score withholding tools | | it counts a slow service against the tool | unknown | `LookAt` withheld on 388 calls in 17 turns | withholds a tool | improve if it goes on (idea 2) |
| Temperature by variety | | yes | unknown | moves on a quarter of calls; nothing else | moves the sampler | keep under observation |
| Tool receipts in the journal (R2) | a resume that repeats nothing | yes | shown on cut-off runs in tests | every result is in the journal twice | none | keep |

## S2: the simplification

The mission ledger is split over files, and four scripts read it, each with its own idea of which files and
in what order. One sorted by name, so its record 1 was the ledger's 194th, and said in a comment that it
read in order; another claimed "oldest file first" and did not. `cynco-signal-validation.mjs` and
`cynco-speed.mjs` now take the files from `cynco-ledger-shards.mjs`, whose format it is.
`supervision-economics.mjs` keeps its own rule, because it leaves the first file out on purpose and says so.
The validation's three reports over the committed ledger are the same, byte for byte, before and after. The
cost that is gone: a change to how the ledger is split is made in one place instead of three.

## B1 to B4 in one screen

**What the owner can do now.** Ask three questions of the records without believing a number that means
something else: what did a governed and an ungoverned run leave behind (`--run-ablation`), what served each
mission and how did those end (`node scripts/cynco-model-breakdown.mjs`), and how does CynCo do on a small
fixed mix of tasks (`benchmark/personal/`).

**What was found.** All four claims of the plan about the built-in runner were true. Two more were not
known: its two arms shared one working folder, so the second started on the first one's edits, and one
CynCo home, the owner's own, so it read what the first had taught the governance and wrote journals there.
Nothing stored rests on those numbers. In the ledger, 42 missions ran out of time and not 5, because a
mission that landed a commit first is filed as landed; and none of the 298 rows names its model, so no
statement about a model can be made from history. While building B3: the repository's `src/` ignore rule
would have left three fixtures empty on every other checkout.

**What it costs.** One module (`engine/ablation.ts`, taken out of `main.ts`), two scripts, one folder of
tasks. The suite grows by about 20 seconds of one worker.

**What only a real run can say:** whether the tasks discriminate (none too easy, none too hard for the
model in use), the time and tokens they take, whether the briefs read the way they were meant, and
everything about a model or about governance.

## M1 and M2 in one screen

**The source of disagreement chosen.** A call the loop refuses itself. Evidence, not size: the same nine
steps were written out at seven places in `executeOneTool`, and the record shows what that cost. The
refusals once reached governance from none of them (202 refused Reads, report `tools=0.95 stuck=0`); the
pacing clocks, then the audit (F242), each had to be added to every copy; the comment beside them said
six where there were seven; one of the seven was ever run by a test, the rest were held by counting lines
of source; and R2 had to read all of them to know how a call can end. The other candidates in the table
below cost less: the conversation's memory-only writes are bounded by R1's record, and how a turn ends
has five places with five different meanings.

**What changed.** One function, `refuseCall`, with what the model is told, what the page and the audit
keep when that differs, and whether the page already heard that the call began. First a test that drives
each refusal through the real loop and checks every step in order, passing on the seven copies; then the
function; then the same test, unchanged. The loop is 72 lines shorter. Adding a step to a refusal is one
edit where it was seven, and a refusal's whole account can be tested directly, which it could not.

**What it costs.** Nothing at run time. A refusal that needs a different account has to say so in the
function's options instead of quietly leaving a step out.

**Left apart on purpose:** malformed arguments, the AskUser redirect and `dropToolBatch`, whose accounts
are different and are pinned as different.

## Notes for M1 (where two paths can disagree), collected while tracing R1 and R2

| State | Writer | Reader | Where they can disagree |
|---|---|---|---|
| The conversation | `addMessage` (memory and journal) and the direct `this.messages` splices, pushes and reassignments (memory only) | `resume` through `loadMessages` | A context block, a stuck-turn redirect or a correction pushed without `addMessage` is in memory and not in the file until a compaction record holds it. A best-of-N rollback restores memory; whether candidates' messages stay in the file is not checked yet. |
| A compaction | `compactNow` (`accept`, then the record, then the replacement) | `loadMessages` | Closed by R1 for the record. Nothing checks that no message was added to the array while the summary was awaited; none is known to be. |
| File operations | `FileOperationTracker.record`, journalled only inside a compaction record | `resume` through `loadFileOps` | Operations after the last compaction are lost on resume. `diffClean` and every training row's `filesTouched` read the tracker. |
| A tool call's outcome | `executeOneTool` and its many early answers, `dropToolBatch`, the output-cap path; journalled together at the batch's end, receipts as it goes (R2) | `resume` through `danglingToolResults` | A call can be answered in three places before the batch's message (the reply's own path, `dropToolBatch`, the batch); the repair now reads whatever answered it, but the loop's own answers still have no single owner. |
| The summary message | `contextSummaryMessage` | the model, every call | It carries the whole task's file operations as JSON with timestamps, and only grows. Unmeasured: its share of the prompt on a long mission. |

## For the owner

1. The merge (pull request 328) and the restart of the engine and the daemon were done at your word on 2026-12-19.
   Three things you will notice: chats are no longer halted after two errors (F340), the terminal says when the engine
   is gone, and the session transcript shows something.
1a. **The card** is not needed for anything at the moment: the pilot of B was run on
   2026-12-20, and B itself needs longer tasks first (`docs/decisions/2026-12-19-thinking-cap-comparison.md`).
2. **A resume command for a chat on the desk** does not exist. R1's outcome as you wrote it ("compact a
   chat, stop the engine, resume it") is true today for a paused daemon task only. Building the command
   is a new capability and is yours to ask for; the journal is now fit to carry it.
3. **The live check above** needs the daemon and a task that compacts; say when.
4. **A lazy engine's start-up index** (R3). Such an engine never built its code index at start, because
   its start-up check failed first; now it reaches that point and still skips it, said in one log line.
   Building it costs an index of the working folder through the embedding server at every start of the
   phone engine. Recommendation: leave it off until a chat's CodeIndex use on the phone engine is seen
   to suffer from a stale index.
5. **A failed lazy load reads `cold`** in `/api/session`, like a model not loaded on purpose (R3). A state
   of its own would change a signal the box reporter sends to the watcher, whose baselines were learned
   on today's four states. Recommendation: say the failure in the chat (it already is, as the request's
   error) and leave the signal as it is.
6. **A journal that cannot be written, in an unattended run.** Today the run goes on in memory, the
   engine log says so and nobody is paged (the alert is `high`; only `critical` stops a one-shot or a
   mission). Stopping such a run is a change of what an unattended run does and is yours to decide.
   Recommendation: leave it as it is until R2 has made an interrupted call honest, then decide with
   that in hand, because the harm of a lost record is a resumed run repeating a call that did run.

## Found on the way, not part of R1 (the next small change)

- The session transcript viewer: fixed, F339.

## Ideas captured (cheapest informative test first)

- **File operations journalled as they happen.** Test: resume a journal after an `Edit` with no
  compaction and ask the tracker. Stop investing if no consumer after a resume reads them.
- **The file-operations line in the summary message, bounded.** Test: on one long mission's journal,
  the characters of `[File Operations: …]` against the whole compacted conversation. Stop if it is
  under a few percent.
