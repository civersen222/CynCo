# The thinking cap: what the record shows, and the comparison that would decide

Date: 2026-12-19. G2 and G3 of the ninety-day plan (`docs/reviews/2026-12-17-ninety-day-plan.md`). The mechanism is owned by `2026-12-08-dynamic-thinking-cap.md`; this record is about whether it does anything, and everything above "The pilot" was written before any comparison was run. The pilot of B was run on 2026-12-20, at the owner's word.

## What the engine's own record shows

Every decision of the regulator is one line of the owner's S3 journal. `node scripts/cynco-thinking-cap.mjs` reads it (numbers only, nothing written). On 2026-12-19, over 2,292 model calls in 21 sessions since 2026-12-10, all with a launch budget of 4,096 tokens:

| Question of the plan | Answer | From |
|---|---|---|
| 1. What did the regulator propose? | A cap under the launch budget on 441 calls (19.2 %): 2,048 on 278, 1,024 on 109, 512 on 21, 256 on 33. Otherwise the whole budget | the record |
| 2. Had it authority? | Yes on all 2,292: a person was present. No unattended run is in the record, so nothing was only advised | the record |
| 3. What did the request carry? | The cap, on the same 441 calls | the record |
| 4. Did the server act? | It ended the reasoning on 55 calls (2.4 %), and on all 55 the reasoning stopped near the cap. The control endpoint, "not seen live" when the cap was built, works on the builds that served since | the record |
| 5. Did the task go better? | **Unknown.** Nothing in the journal says how a task ended | needs a comparison |

So the treatment differs from a fixed budget on one call in forty. What it can have saved is at most 147,506 tokens, about **16 minutes of 7.2 hours** (had every ended call gone on to 4,096). It did no harm the record can show: a tool call failed after 4 of the 52 ended thoughts that led to one (7.7 %), and after 8.4 % of all others; and none of the 55 ended without an answer. With 52 cases that rules out a disaster and nothing smaller.

**Where the time goes instead.** 85 % of the 7.2 hours passed before the first answer token. 386 calls (16.8 %) thought up to the launch budget and spent half of all reasoning tokens. The regulator hardly touches those: nearly every cap it lowered came after three calls that barely used theirs (it also lowers one for a message of three words, a stuck turn and a reply cut while thinking). Held against the same calls, a launch budget of 2,048 would have cut 651 of them and 1.8 hours, *if nothing else had changed*; what those calls needed is not known. That number is the reason to test the launch budget, and no reason to change it.

## Recommendation

**Keep the dynamic cap as it is, under observation.** It is correct, it is held by the server, it costs one log line and one journal line a call, and its effect on time is too small to be worth a campaign. Do not give it authority in unattended runs (`enforce`): nothing measured asks for it.

**The question worth GPU time is the launch budget**, not the regulator. What would change this: a comparison by the rules below in which 2,048 loses no completed task and saves what the arithmetic promises.

## The comparison, fixed before the first result

Anything below that is changed after an outcome has been seen makes the run exploratory, and it is then reported as that.

**A. The regulator (cheap, and expected to show nothing).** Arms: `LOCALCODE_THINKING_CAP=fixed` against `auto`, one process, one model server, the first arm alternating.

```
bun --no-install benchmark/personal/run.ts --real --attempts 2 --out benchmark/personal/results/cap.jsonl \
  --arm fixed:LOCALCODE_THINKING_CAP=fixed --arm dynamic:LOCALCODE_THINKING_CAP=auto
node benchmark/personal/scorecard.mjs benchmark/personal/results/cap.jsonl
```

**B. The launch budget.** Arms: two profiles that differ in `reasoning_budget` alone (4,096 and 2,048), with the cap `fixed` in both (set in the shell; every attempt records it, and the budget it was launched with). The budget is a launch flag, so each arm is a run of its own with `--label`: the order of the two runs is alternated over the attempts by hand, and cold first attempts are marked by the runner.

| | |
|---|---|
| Hypothesis | A: no difference anybody would notice. B: 2,048 completes as many tasks in less time |
| Primary measure | Verified completions, task by task (one task is one observation), with wall time beside it. Tokens written are the cost in both arms; the reasoning count exists in one of them only |
| Smallest difference worth having | 15 % less median wall time a task. Provisional: the owner has set none |
| Largest loss tolerated | None: not one task fewer completed, and no finding of a blocking kind the other arm does not have. Provisional, and on purpose the strictest |
| Held the same | Model, weights, build, engine commit, fixtures, graders, context, temperature, limits, machine. The sampler is not seeded, so two attempts differ by themselves: that is why each task is attempted twice before anything is said of it |
| Never touched | Approvals, containment, graders, limits, who may act. `ARM_SETTINGS` in `run.ts` holds arms to performance settings |
| Pilot | Seven tasks, two attempts, two arms: 28 attempts, at most five hours by the limits, probably about one. It shows that the comparison can be run and how far attempts vary, and nothing about effectiveness |
| Stop | At the end of the pilot, whatever it shows. At once when the owner wants the card, when an attempt changes what it is assessed with, or when three attempts in a row are unmeasured |
| Reported | Every attempt, unmeasured and cut ones too, with the task-by-task pairs. No attempt is run again to replace one |

**What decides.** With seven tasks, a difference on one or two is noise. A pilot can end in "the same", "clearly worse" (several tasks lost), or "too close to say", and only a larger set chosen after it, on tasks not used here, can end in "better".

**What it needs from the owner:** the card for an evening (the engine stopped, since the run starts a model server of its own), and their word. Until then both questions stay open and the defaults stay as they are.

## The second intervention looked at

The plan allows one more, when the record shows that it costs time or gets in the way. Two were counted in the live engine's log of the same four weeks (217 turns, 3,339 model calls):

- **The nudges** ("call a tool now") fired twice. In the owner's use they cost nothing; in an unattended or coding run without a contract they can add three calls after a finished answer, which is for a comparison on such tasks to weigh. Keep, under observation.
- **The kill switch** halted 9 turns, and on none of them had five failures happened in a row. That is a defect and not a trade-off, so it was fixed without a comparison: F340 in `docs/cynco-failure-log.md`.

Also counted, and left alone: tools withheld by trust score on 388 calls, the temperature moved on 815, the stuck signal on none.

## The pilot (B, 2026-12-20): these tasks cannot answer the question

28 attempts, 08:48 to 08:57, as written above: `qwen4-35b-a3b-uncensored` (the owner's daily model, Q4_K_M) on llama.cpp b13267, 131,072 tokens of context, temperature 1, the cap `fixed`, engine `a2e2bcb839ea`. Four runs of seven tasks, each with a model server of its own and a fresh CynCo home: 4,096, 2,048, 2,048, 4,096. The two launches were compared before the first attempt and differed in the budget alone. No attempt was unmeasured, timed out or made again. The card held 1.6 to 1.7 GB of the desktop's before each run and nothing else was seen on it.

| Task | 4,096: result, seconds | 2,048: result, seconds |
|---|---|---|
| answer-definition | passed 13.2, passed 12.5 | passed 13.0, passed 8.9 |
| fix-contained-bug | passed 6.8, passed 6.8 | passed 5.8, passed 17.6 |
| change-two-modules | passed 11.3, passed 28.2 | passed 11.7, passed 20.0 |
| recover-tool-error | passed 8.9, passed 9.2 | passed 10.3, passed 7.0 |
| resume-after-compaction | passed 29.0, **failed** 33.8 | **failed** 40.6, **failed** 27.6 |
| find-evidence | **failed** 19.4, **failed** 14.5 | **failed** 20.8, passed 9.4 |
| make-chart | passed 14.5, passed 11.6 | passed 9.4, passed 11.3 |
| **all** | **11 of 14**, median 12.8 | **11 of 14**, median 11.5 |

**The result is "too close to say", and for a reason more attempts would not cure: the treatment hardly ever differed.** Of the 341 calls the model server answered (171 and 170), one wrote more than 2,048 tokens: 4,340, in `change-two-modules` at 4,096, 4,043 of its 4,236 pieces reasoning. The longest call in the 2,048 arm was 1,558, so that limit was never met. In the owner's use 17 % of calls reach 4,096; here one in 341 passed 2,048. A comparison of launch budgets needs tasks that make the model think for long, and these do not. Both defaults stay as they are, and B stays open.

**What the pilot was good for.** The comparison can be run as written: 11 to 17 seconds a run to load, 6 to 41 seconds an attempt, nothing left running. Two attempts at one task differed by up to three times in wall time (5.8 and 17.6 s), so 15 % cannot be seen with two. And it found two things it was not looking for:

- **All six failures were on tasks whose messages forbid changes, and CynCo had ordered the changes** (F341). "Do not change any file" held the word "change", so the contract demanded "Code was modified to address the task" and "Changes committed to git". Of the four attempts at `find-evidence`, three had answered by their third call, were told to call a tool, and failed; the one that was not told passed. All four at `resume-after-compaction` were pushed; three failed, two of them on files of a `pytest` nobody asked for. `answer-definition` passed each time, with the answer there after 4 or 5 calls of 7 to 12. This is what went together in twelve attempts. That the one caused the other is for the comparison below.
- `tokens written` of `resume-after-compaction` counted only the calls after the restart (373 to 493, of 3,800 to 5,700). The counts of that task in the pilot's attempts file are wrong and stay wrong; the numbers in this section are the model server's own. Fixed for later runs.

## After F341: the three question tasks again, fixed before it is run

The fix changes what CynCo asks of these messages and nothing of the model's. Before: the twelve attempts at `answer-definition`, `find-evidence` and `resume-after-compaction` above, both budgets together, since neither was met in them (longest call: 1,293 tokens). After: four attempts at each with the fix, launch budget 4,096, everything else as in the pilot.

| | |
|---|---|
| Expected | No attempt is pushed after a question it has answered, and no file appears that was ruled out. Failures fall from 6 of 12 |
| Shown to help | At most 2 of 12 failures, none of them by a file the message ruled out |
| Not shown | Anything else, 3 to 5 failures included. What the failures were is then read before anything more is changed |
| Stop | After the twelve, whatever they show; the stopping rules of the pilot |

It is not blind: the fix was made with these tasks in view. It can show that the cause was the right one, and not that CynCo is better at work unlike them.

**The result (2026-12-20, 10:18 to 10:19, engine `dcc333be2491`; the same fixtures, graders and launch as the pilot's 4,096 arm).**

| Task | Before: passed, median seconds | After: passed, median seconds |
|---|---|---|
| answer-definition | 4 of 4, 12.7 | 4 of 4, 3.8 |
| find-evidence | 1 of 4, 17.0 | 4 of 4, 3.9 |
| resume-after-compaction | 1 of 4, 31.4 | 4 of 4, 11.8 |
| **all** | **6 of 12** | **12 of 12** |

**Shown to help, by the rule written above** (at most 2 failures, none by a file the message ruled out): no failure, no finding, nothing unmeasured, nothing made again. The way there is what was expected: the model made 88 calls where it had made 198, and was pushed (nudge, probe or enforcement round) 3 times where it had been 38 times, all 3 on the one message that does order a file. The slowest attempt after the fix (13.5 s) was faster than the fastest at the same task before it (27.6 s), and so for the other two tasks.

What this does not say. Three tasks are three observations, whose attempts were repeated. "Before" has four model-server starts and so four cold first attempts, "after" has one; that is worth a second or two on `answer-definition` and cannot explain the rest. The tasks that order work were not run again with a model: that they read as before is shown by the tests and by the 41,851 sentences of F341, not by a run.
