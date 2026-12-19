# The thinking cap: what the record shows, and the comparison that would decide

Date: 2026-12-19. G2 and G3 of the ninety-day plan (`docs/reviews/2026-12-17-ninety-day-plan.md`). The mechanism is owned by `2026-12-08-dynamic-thinking-cap.md`; this record is about whether it does anything, and it was written before any comparison was run. No model was run for it.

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
