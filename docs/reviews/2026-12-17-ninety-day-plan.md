# The 90-day improvement plan: handoff and work items

The owner's standing engineering instructions of 2026-12-17 (six phases: reliability, maintainability,
measurement, governance tests, simplification, optimization). They run beside the current objective in
`docs/NOW.md` and do not replace it. This file is the one return point: the handoff on top, one row a
work item below, evidence in the documents that own it. When this file and the code disagree, the code
and its tests are right and this file is corrected.

## Current handoff

- **Current work:** R1, a resumed run keeps what a compaction kept (F334). Branch
  `claude/cynco-90-day-agent-r1-2901d5`, based on `957c4e32`. Built, tested and documented; not
  committed, pushed or merged (the owner's word). Files: `engine/session/jsonlStore.ts`,
  `engine/context/compressor.ts`, `engine/bridge/conversationLoop.ts`, `engine/daemon/taskRunner.ts`,
  two call sites in `engine/main.ts`, eight files under `engine/__tests__/session/` (seven test files
  and their harness), two cases in `engine/__tests__/context/runCompaction.test.ts`, the empty-catch
  baseline, `engine/context/CLAUDE.md`, a clause in `engine/daemon/CLAUDE.md`, the failure log,
  `docs/NOW.md`, and the moved line references of the package documents.
- **Last confirmed fact:** twenty messages `msg 0.` to `msg 19.`, `/compact`, a fresh reader of the
  journal. Before: the loop held 10 messages (summary, 5 anchors, `msg 16.` to `msg 19.`), the reader
  gave back 1 (the summary); the test failed with `expected [] to deeply equal [ 16, 17, 18, 19 ]`.
  After: the reader and the real `resume` give back the same 10, and an eleventh added after the
  resume is appended once. `engine/__tests__/session/resumeAfterCompaction.test.ts`, first test.
- **Next action:** R2. Open `engine/session/repairTail.ts` (`danglingToolResults`) and its caller in
  `ConversationLoop.resume`. Expect to find that the synthetic result says "interrupted before it ran"
  for a call whose effect is in fact unknown (a write may have reached disk before its result was
  journalled), and that only a dangling call in the last message is repaired. Start with a failing
  test: a `Write` whose file exists on disk and whose result was never journalled.
- **Remaining uncertainty:** the live check of R1 is owed (below, "Live observations"). The decisions
  that are the owner's are listed under "For the owner".
- **Return after exploration:** nothing is parked.

## Work items

Status is of the automated evidence only: `queued`, `active`, `blocked`, `verified`, `superseded`.
What was seen on the live engine is a separate section.

| Item | What it is | Status | Evidence |
|---|---|---|---|
| R1 | A compacted conversation, stopped and resumed, is the one that was live | verified (tests); live check owed | `engine/context/CLAUDE.md`, "What the journal holds for a compaction"; F334 |
| R2 | An interrupted tool call is reported as what is known about it | queued | |
| R3 | The terminal, dashboard and phone say which model is serving | queued | |
| M1 | Where two paths can disagree, from R1 to R3 | queued (notes below) | |
| M2 | One responsibility extracted with characterization tests | queued | |
| B1 | What the existing benchmark numbers mean | queued | |
| B2 | The model comparison beside the pooled report | queued | |
| B3 | A small repeatable personal benchmark | queued | |
| B4 | The scorecard, defined before tuning | queued | |
| G1 | What changes between the two ablation conditions | queued | |
| G2 | The dynamic thinking budget as the first experiment | queued | |
| G3 | A comparison that could change a mind | queued | |
| S1 | The expensive mechanisms, classified | queued | |
| S2 | One simplification with evidence | queued | |
| O1 | The most consequential observed bottleneck | queued | |
| O2 | Validation and the final report | queued | |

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

- R1: nothing has been seen on the live engine. Owed, with the owner watching and nothing unattended
  running: a daemon task paused after a compaction, resumed, paused and resumed again. Each time read
  `[session] Journal:` twice (the second names the first run's journal), `[one-shot] resumed <that id>`
  and never `could not resume`, and `[session] Resumed <id>: N messages` (N is the summary, the anchors
  and the tail, more than 1). A line `unreadable record(s) skipped` means the pause cut a record
  mid-write: note the count; the run goes on from the whole records.

## Notes for M1 (where two paths can disagree), collected while tracing R1

| State | Writer | Reader | Where they can disagree |
|---|---|---|---|
| The conversation | `addMessage` (memory and journal) and the direct `this.messages` splices, pushes and reassignments (memory only) | `resume` through `loadMessages` | A context block, a stuck-turn redirect or a correction pushed without `addMessage` is in memory and not in the file until a compaction record holds it. A best-of-N rollback restores memory; whether candidates' messages stay in the file is not checked yet. |
| A compaction | `compactNow` (`accept`, then the record, then the replacement) | `loadMessages` | Closed by R1 for the record. Nothing checks that no message was added to the array while the summary was awaited; none is known to be. |
| File operations | `FileOperationTracker.record`, journalled only inside a compaction record | `resume` through `loadFileOps` | Operations after the last compaction are lost on resume. `diffClean` and every training row's `filesTouched` read the tracker. |
| The summary message | `contextSummaryMessage` | the model, every call | It carries the whole task's file operations as JSON with timestamps, and only grows. Unmeasured: its share of the prompt on a long mission. |

## For the owner

1. **Commit, push and pull request for R1** wait for your word; this prompt gives none.
2. **A resume command for a chat on the desk** does not exist. R1's outcome as you wrote it ("compact a
   chat, stop the engine, resume it") is true today for a paused daemon task only. Building the command
   is a new capability and is yours to ask for; the journal is now fit to carry it.
3. **The live check above** needs the daemon and a task that compacts; say when.
4. **A journal that cannot be written, in an unattended run.** Today the run goes on in memory, the
   engine log says so and nobody is paged (the alert is `high`; only `critical` stops a one-shot or a
   mission). Stopping such a run is a change of what an unattended run does and is yours to decide.
   Recommendation: leave it as it is until R2 has made an interrupted call honest, then decide with
   that in hand, because the harm of a lost record is a resumed run repeating a call that did run.

## Found on the way, not part of R1 (the next small change)

- **The dashboard's session transcript viewer shows "No messages found" for every journal.** Its
  handler reads `role` on the journal's records, which hold it under `data`
  (`engine/dashboard/index.html`, the callback of `/api/sessions/<id>/transcript`). Read in the source,
  not yet seen on the page. Cheapest test: lift the rendering into a pure function, hand it two real
  journal records, expect two lines. It is a page change, so it goes live with an engine restart.

## Ideas captured (cheapest informative test first)

- **File operations journalled as they happen.** Test: resume a journal after an `Edit` with no
  compaction and ask the tracker. Stop investing if no consumer after a resume reads them.
- **The file-operations line in the summary message, bounded.** Test: on one long mission's journal,
  the characters of `[File Operations: …]` against the whole compacted conversation. Stop if it is
  under a few percent.
