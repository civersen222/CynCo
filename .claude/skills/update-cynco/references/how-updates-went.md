# How updates to CynCo have gone: the record behind this skill

Read on 2026-12-09 from `docs/cynco-failure-log.md` (F1 to F321), the owner's saved corrections and the hand-over notes of the parallel sessions of 2026-12-08. Counts are approximate, taken from the entries' titles and rules. The failure log is the source; when an F-number here and the log disagree, the log is right. Add to this page when a new way of going wrong shows up twice.

## Contents

1. Nine ways a change went wrong
2. What caught defects before they shipped
3. The owner's standing corrections
4. Two places where the rules pull against each other

## 1. Nine ways a change went wrong

Ranked by how often they recurred and what they cost. Each has the rule the log drew from it.

**1. A test, a stand-in or a gate that could not fail (about 30 entries).**
- F31: 27 green tests; the call site was reverted and they stayed green.
- F244: 160 tests in eleven files had been run by nothing for six months.
- F254: the expected value was built by the operation under test.
- F231: a proof that passed only in the checkout it was written in.
- F321's review: a stand-in model server that sent no usage chunk, so the loop never ran the branch it runs against the real server, and two defects could not show.
- Rule: "a test that does not run is not a passing test" (F244); "an expected value is never built by the operation under test" (F254).

**2. Built, and connected to nothing (about 20; F270 alone lists ten).**
- F270: the stuck thinking cap, the guess-ahead counts and the S2 alerts were written and reached no live caller.
- F25: an authorization branch, tested, that dispatch could not reach.
- F181: missions pinned to tools that were never offered to them.
- Rule: "a mechanism is finished when a test at the layer where the work happens fails without the wiring. A test that calls the function with the input the caller should have built proves the function, not the caller" (F270).

**3. A claim that nothing checked against the code path (about 22).**
- F23: "Handle unexpected exit" was a comment, not a mechanism.
- F86: the log said "19 tools" while none were sent.
- F291: the README and its guard said 65,536; the model ran at 32,768.
- F320: four guides described commands the code does not have.
- Briefs and work orders too: F296, a brief's recipe for a second engine loaded a model on the card.
- Rule: "a setting is checked where it is used, not where it is resolved" (F291).

**4. Fixed or verified at the wrong layer, or at one of several sites (about 20).**
- F42 and F111: the operator raised a cap; its twin was still capped.
- F27: a fix applied to one of three identical readers.
- F290: a tool's answer was never tested after the runner cut it.
- Rule: "when the same operation exists three times, the bug is in all three: make it one before fixing it" (F210); "prove a Stop fix at the level the turn runs" (F204).

**5. "Measured nothing" read as a result (about 25).**
- F21: a crashed run with an unmeasured outcome was labelled reward 0.9882.
- F228: "No entries" twice, for two reasons, and neither meant there were none.
- F249: "no match" for a process id taken as "the process is gone".
- F282: a measured cost of zero refused as invalid.
- F321: a count whose two terms overlapped read a call that was all thought as half thought, on every call, for months, with both numbers printed side by side in the log.
- Rule: "'nothing found' is evidence only when the same read is shown to find something that is known to be there" (F228).

**6. The work disturbed the live engine, a model or the owner's data (about 20; the costliest single events).**
- F224: a smoke engine stopped the phone engine for nine and a half minutes.
- F241: a scratch engine adopted the owner's old home folder and deleted 53 session journals.
- F240: a test run emptied the live datasets.
- F296: a second engine loaded a model on the RTX 5090 through Ollama.
- Rule: "a helper that may start an engine is given the whole recipe, or is told to start none" (F296).

**7. A red or flaky run misread (about 8, and six of the eleven hand-over notes).**
- F245: three failures reported for two days as "the same as before this work"; their one cause was a deleted tool.
- F207: a different test timed out on each run.
- 2026-12-08: 32, 52, 271 and 281 failures under load on commits that pass alone.
- Rule: "no failing test is acceptable, whatever its age" (F245).

**8. Git and pull-request mechanics (about 9, plus three incidents in the owner's notes).**
- F214: a squash onto a moved `main` would have reverted a pull request merged a minute earlier.
- F135: `git -C` fell through to the parent repository.
- A pull request stacked on another's branch was merged into that branch and never reached `main`.
- A branch green locally was red on CI, which tests the merge with a moved `main`.
- Rule: read the pushed file list; merge `main` in and test the merged tree before the pull request.

**9. A decision of the owner's taken for them (rare in the log, frequent in the owner's corrections).**
- F227: a launch recipe would have started Docker Desktop.
- F259: another app's 39 GB model server was started again ten times in two days, for an app nobody was using.
- A quantization chosen for the owner inside "the recommendations".
- Rule: "what an app's documents say it needs is a question for the owner, not a step" (F227).

## 2. What caught defects before they shipped

- **A reader who did not write the change.** F278, F304, F305, F321. In F321 a reviewer given the diff and no conclusions found six defects in work whose 13,434 tests were green, the largest of them months older than the change.
- **A live sitting on the real hardware.** F279 to F283 and F286 came out of one GPU sitting; F253 and F254 out of live-fire runs.
- **Break it and see red.** F31 (the call site reverted, 27 still passed), F40 (16 of 16 mutations killed), and every entry that says "seen failing first".
- **A document read line by line against the source.** F233, F291, F320. A read-only sweep of the source: F269, F270.
- **A fresh checkout** (F231), **the pushed diff read** (F214), **a control query known not to be empty** (F228).
- **The owner's hedged hunch checked with data.** F289 began with the owner noticing CynCo "not doing well searching the internet". Each "feels off" report about the model's behaviour has turned out to be a real defect.

## 3. The owner's standing corrections

In the owner's words where the notes quote them.

1. No failing test is acceptable, "EVEN IF THEY WERE PRESENT 'BEFORE YOUR WORK'". Gated and skipped tests count. Root cause first.
2. "Always always always fix the things you find", in the same work. Deleting things is not covered by this.
3. "give me the reason you're removing something before removing it so i can decide". "Dead" can mean unwired: wire it or ask.
4. "YOU START IT": take the step that is yours in the same turn, then verify, instead of describing how it could be done.
5. Never fold a choice of the owner's into "the recommendations": "WHEN DID I SAY TO CHOOSE THAT?" Model, quantization and build are theirs.
6. "the user should always approve downloads."
7. "i'm sick of this start and stop shit": finish the line first, bring decisions once, one pull request, one restart, one live check.
8. An outage is a cost. Keep everyday use on, probe the machine before building, cap the reviews.
9. Say first what a restart or sign-out will end: "that restarted my pc in the middle of work".
10. No Docker Desktop on this PC: it takes the memory the models need.
11. "DO NOT BACK ANYTHING UP TO D": it is the camera drive.
12. "be skeptical though because i can make mistakes. don't just implement if it will harm": check a work order's claims against the code first.
13. "Committed" is not "done". The wire check is blocking: every new symbol is imported and called on a live path.
14. "nothin unwired or optional is ever optional": when a prerequisite is missing, create it; do not quietly skip the feature.
15. A design shows the viable system first: S1 to S5 at every level, the channels, the autonomy of the parts, on the existing `engine/vsm` module.

## 4. Two places where the rules pull against each other

- **Merging.** An older note says "merge on your own"; the later one (2026-12-08) says a merge still needs the owner's word for that pull request. The later one stands: open the pull request, never merge it.
- **Something found on the way.** `AGENTS.md` sends adjacent finds to the backlog in `docs/NOW.md`; correction 2 says fix them. Read together: a *defect* is fixed in the same work, an *idea* goes to the backlog. When the fix itself is a decision (it removes something, or it changes a measured signal that other records depend on), fix what is safely yours, and bring the rest to the owner as one question with what each answer does. F321 went this way: parked first, and the owner's answers were "Fix it here" and "Mark it".
