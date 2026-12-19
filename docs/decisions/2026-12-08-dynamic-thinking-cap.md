# The thinking cap is set by the viable system, call by call

Date: 2026-12-08. Asked for by the owner that evening: "we should make the thinking token cap dynamic in the cybernetic system".

Status: built as one slice (the regulator, its wiring, its record, the dashboard row). **A hypothesis** in the sense of `AGENTS.md`, "What a mechanism is": it is correct (its tests pass) and nothing has yet shown it effective. The measurement that would is named below and is owed. Nothing here has run on the card.

## What the owner can do afterwards, and how to see it

- Every model call of a chat gets a thinking cap decided for that call, between a floor of 256 tokens and the profile's `reasoning_budget`, which is now the ceiling.
- The Governance pane has a row, **Thinking Cap**, beside Stuck Turns: `2048 of 4096 tokens — the last 3 calls each acted and none thought past 482 tokens, an eighth or less of the cap of 4096: half of it`. The engine log has the same sentence, one `[thinking-cap]` line before each model call.
- `LOCALCODE_THINKING_CAP=fixed` is exactly what ran before: the launch budget alone, no decision, nothing recorded.
- `~/.cynco/training/s3-decisions.jsonl` holds one line per decision (`decision.kind: "thinking-cap"`) with what was sensed, what was decided and what the call then did.

## The viable system

**The system in focus** is one agent: one `CyberneticsGovernance` (`engine/vsm/cyberneticsGovernance.ts`). Since slice 0 of `2026-11-30-cybernetic-inference-engine-design.md` its node has two operational units, **generating** (the model call, which turns context into tokens) and **acting** (the tools). One level up, the agent is itself an operational unit of the engine the owner runs, and the owner's profile is policy to it. One level down, generating has its own regulation inside llama-server (the sampler, the launch budget), which CynCo does not reach into.

**The cap is a resource.** Tokens spent reasoning are time on the card before the first answer token. What a unit may spend is not a constant of the unit: it is the resource bargain between the unit and the metasystem that answers for the whole, which is Beer's System 3. So the cap belongs to the agent's S3, limited by S4's look ahead and S5's policy, and it travels to generating on the pair's S3 command channel.

| System | Its part in the cap | Where it lives |
|---|---|---|
| S1, generating | Spends the reasoning. Decides for itself how to think inside the cap: nothing here touches the template, the effort level or the prompt. | llama-server, reached through `LlamaCppProvider` |
| S1, acting | Its results are evidence: a tool call that failed says the last thought was not enough. | `CyberneticsGovernance.onToolResult` |
| S2 | Nothing. No signal passes between generating and acting about the cap (slice 0 reads this channel as carrying nothing, and that stays true). | |
| S3 | **Owns the cap.** Decides it before each call from what the agent has sensed. | `decideThinkingCap` (`engine/vsm/thinkingCap.ts`), state in `CyberneticsGovernance` |
| S3* | A sporadic audit of one thing: did the server end the reasoning near the cap S3 asked it to hold (`capHeld`). Two caps not held and S3 stops lowering for the session and says so. | `sealThinkingCall` |
| S4 | The outlook that limits S3: a new message from outside is new variety whose need is unknown, so it gets the whole budget; a hard task by the engine's own measure says so in advance. | `classifyTask` (the variety engine's own classifier) |
| S5 | The bounds, the switch and the authority: the ceiling is the owner's profile, the floor is fixed, an unattended run is only advised until the operator says otherwise. | the profile's `reasoning_budget`, `LOCALCODE_THINKING_CAP` |

**The loop.**

```
                 S5 policy: floor 256, ceiling = profile reasoning_budget, the switch, who may act
                                   |
   S4 outlook: new message? ------>|
   hard or trivial by classifyTask |
                                   v
   sensed by the agent        +---------+   S3 command channel            +------------+
   (stuck count, tool   ----> |   S3    | ---- request.thinking --------> | generating |
   results, task error,       | decides |      budget_tokens              | (the model |
   the last calls' readings)  +---------+      -> reasoning_control       |   call)    |
            ^                                  -> control endpoint        +------------+
            |                                                                   |
            |        S1 upward channel: the provider's count of the reasoning   |
            +------- and what it did about a cap, the stop reason, the tool ----+
                     calls made, time to first answer token
```

What is **sensed**, all of it measured before this change: the stuck count; whether a tool call failed since the last call; the contract's task error trend (`TaskModel`'s CUSUM alarm); whether the last reply was cut at the output cap while still reasoning (F269). New: the provider's count of each call's reasoning and its report on a cap it carried.

What is **decided**: one number of tokens inside the bounds, and the reason in words.

**The channel down**: the loop passes the cap as the call's thinking budget; `LlamaCppProvider.stream` counts the streamed reasoning and asks llama-server once to end it (`POST /v1/chat/completions/control`, F270). This is the mechanism a stuck turn's cap already used. Slice 0's count of the S3 command channel takes the cap as one more request term (`GeneratingTerms.thinkingCapped`).

**What comes back** to tell S3 whether it was right: for every call that reasoned, the provider reports on a usage-only stream chunk the cap the request carried, the reasoning tokens it counted and whether it asked the server to end them. Reasoning ended by the cap means the cap was too low for that call. Three calls in a row that acted with an eighth of the cap used mean it is generous. A reply cut at the output limit while still reasoning means it was too high to stop a runaway. A tool call that then failed is the answer's own evidence. Time to first answer token is recorded with each decision.

**Autonomy of the part.** The floor is what S3 may never take from generating. The cap bounds a quantity; it prescribes nothing about how the unit thinks. And S3 lowers only on evidence: a call whose reasoning is ended early cannot be given it back, and the next call is the earliest a raise can help. That asymmetry shapes every rule below.

## Who set a cap before this change

`localCallModel` (`engine/engine/callModel.ts`) is the only code that sets `request.thinking`. `disabled` becomes `{ enabled: false }` (no production caller passes it); `adaptive` becomes `{ enabled: true }` with no budget; a stuck turn (three or more turns without progress) gets `budget_tokens: 64` (`STUCK_THINKING_CAP`), or the smaller of 64 and a configured budget. The conversation loop and the sub-agent both passed `adaptive`. The side query does not use `request.thinking` at all: it sends the model's thinking-off template kwargs on its own request. `openai-compat` reads only `enabled: false`; the Ollama provider reads nothing. So before this change the one per-request cap was the stuck tier's 64, and the launch's `--reasoning-budget` (4096 in every profile on this PC) bounded everything else.

## The signals, each tested against the code

| Candidate | Verdict | Measured by | Effect |
|---|---|---|---|
| Reasoning ended by the cap on the last call | **kept** | the provider's report (`endAsked`) | the whole budget (rule `cap-reached`) |
| A hard task by the engine's own measure | **kept** | `classifyTask` complexity 5 and above (debugging, multi-step, architectural), on the first call after a message | the whole budget (`hard-task`) |
| A failed tool call | **kept** | `onToolResult` with `success: false`, a governance denial excepted | the whole budget (`tool-failed`) |
| A repeated tool call | **folded into stuck** | the stuck count already counts repeated fingerprints | see stuck |
| A contract assertion that failed | **kept**, as the trend | `TaskModel`'s `errorTrend === 'rising'` | the whole budget (`task-error`) |
| High token entropy at the start of the answer | **rejected** for this slice | the uncertainty trace is off in every unattended run and unvalidated as a signal (`brainFrame`: "validated on the ledger before anything reads it") | none |
| A stuck loop that thinking has not broken | **kept, from the second stuck turn** | the governance's stuck count | halved for each stuck turn after the first, down to the floor (`stuck`); at three the stuck tier's own 64 is smaller and wins |
| A trivial exchange | **kept, strictly** | `classifyTask` complexity 1 **and** at most three words | half the budget (`trivial`) |
| A run of routine steps | **added** | the last three calls each made a tool call, none failed, and none thought past an eighth of the cap | half of that cap (`spare`) |
| A reply cut while reasoning | **added** | stop reason `max_tokens` with no answer delta (F269) | half of that cap (`cut-reasoning`) |
| A side query | **not the regulator's** | it sends thinking off itself, on its own request (`engine/bridge/sideQuery.ts`) | unchanged |
| An unattended run near its wall-clock limit | **rejected** | the loop does not know a run's wall-clock limit: the dispatch script and the driver hold it | none |
| A context close to its budget | **rejected** | earlier reasoning is not sent back (`engine/ollama/format.ts`, decision sheet row 16), a call's output is bounded by `max_output_tokens`, and compaction owns the window: no measured basis for cutting thought there | none |

Why "trivial" is strict: the classifier is a keyword list, and every plain question falls through to its lowest class. Halving on that class alone would halve the thinking of most chat questions. The owner's report that a lower effort level "was terrible" on this model is the data behind that caution.

Why "spare" needs three calls and an eighth: the owner's engine log of 2026-12-08 shows consecutive calls of one turn reasoning for 157, 811, 188, 482, 379 and 968 stream chunks. One quiet call says nothing about the next. With three calls and an eighth, a halved cap is still four times the most any of the three used.

Why stuck starts at two: one stuck turn is one repetition, and the count only comes down on a successful write, edit or shell command. In a stretch of read-only work (a project chat reading and searching) one repeated narration would otherwise halve every remaining call of the turn.

A new message that is neither hard nor trivial gets the whole budget (`new-turn`): the first call of every chat turn runs under the number it ran under before. A click delivered at a turn's end is a new message too.

The numbers (256, 5, 3 words, 3 calls, an eighth, 2 stuck turns, 2 unheld caps) are named constants in `engine/vsm/thinkingCap.ts` and not governance parameters, for the reason slice 0 gave for its own constant: the population perturbs governance parameters, and a bound a population member can move is not a policy. They become parameters when a measurement gives a reason to tune one. No twenty-seventh slider.

## The bounds and the launch flag

**One way to configure it: the profile's `reasoning_budget` is the ceiling.** A request-level cap can only end reasoning earlier than the launch's `--reasoning-budget` does, so the launch number is the ceiling by construction and no second field is added. The floor is 256, the engine's own default launch budget, or the ceiling itself when that is lower. `LOCALCODE_REASONING_BUDGET` still outranks the profile, for the launch and for the ceiling alike (`reasoningBudgetArg`, `launchReasoningBudget`, `engine/config.ts`).

**The launch stays a number. `-1` is rejected.** With an unlimited launch the only stop for a runaway would be a control request that is fire-and-forget and may be refused, and `max_output_tokens`. With a number, a control request that fails costs the cap and nothing else: the server ends the reasoning at the launch budget as it did before. With a launch of -1, 0 or anything that is not a positive whole number, no decision is made at all.

**What this buys the owner.** Today's 4096 is a compromise: it is the runaway stop and the depth limit at once. With the cap following need below it, the profile's number can be raised (a profile edit and a restart, the owner's) without every routine step inheriting the larger runaway.

**What was found about build b12973**, which serves now:

- `llama-server.exe --version`: `version: 1.1.0-dev (build 12973, commit 59b716523)`.
- `--help`: `--reasoning-budget N  token budget for thinking: -1 for unrestricted, 0 for immediate end, N>0 for token budget (default: -1)`, and a `--reasoning-budget-message`. The help text says nothing about a control endpoint or a per-request field: those are API, not flags.
- The build's own files contain the strings `completions/control`, `reasoning_control` and `thinking_budget_tokens` (`llama-server-impl.dll`) and `reasoning_end` (`llama-common.dll`), as b9529's do.
- The source at tag `b12973` of `ggml-org/llama.cpp` registers the route: `ctx_http.post("/v1/chat/completions/control", ex_wrapper(routes.post_control));` (read verbatim). That the tag is commit `59b716523` was not checked.
- The same source, **read through a summarising fetch and not verbatim**, reads `reasoning_budget_tokens`, else `thinking_budget_tokens`, from the request body always, and falls back to the launch option only when the body gives neither. If so, b9529's rule (the field is read only at launch -1; `tools/server/server-common.cpp` lines 1125 to 1128, confirmed in the local b9529 checkout) is gone on b12973, and a request could name its own budget, larger than the launch's included.
- **Not seen live on b12973:** the control endpoint, and that body field.

So this slice sends what was verified live on b9529 (`reasoning_control: true` and one control request) and does not send a budget field. If a live check confirms the body field on b12973, the server's own budget could replace the control request and make the cap exact; the ceiling would then have to be held by the engine, because the launch flag would no longer bound a request that names its own.

## How the three caps combine

1. A request with thinking **off** (the side query, on its own request) has no reasoning to cap.
2. Otherwise **the smallest wins**: the regulator's cap is the call's budget, and `callModel` takes the smaller of it and the stuck tier's 64 (`STUCK_THINKING_CAP`) from three stuck turns on. The stuck tier is kept as it was, by the owner's decision of 2026-12-03.
3. The launch budget is under both.

A regulator's cap equal to the ceiling puts nothing on the request: that call's body is byte for byte what it was before.

## How it earns authority

The project's rule is observe, then advise, then enforce, and S5's split is the pattern (`engine/s5/ruleAuthority.ts`: its `Authority` and `isEnforced` are what the loop uses).

- **Where a person is present** the decision is applied from the first day (`legacy`: the operator's switch for an operator who is there, can see the row and can switch it off).
- **In an unattended run** (a mission, a daemon task) it is `advisory`: decided, logged and journaled, and not put on the request. Nothing measured has earned it the right to act where nobody watches, and a mission's ledger row must stay comparable with the rows before it. An advised decision is run in shadow exactly as an applied one: whether the advised cap would have ended the reasoning is recorded (`wouldHaveEnded`), so the unattended runs the owner already makes are the control arm.
- **`LOCALCODE_THINKING_CAP=enforce`** is the operator's word for an unattended run: the treatment arm.
- An unattended run can never be given more than its profile allows, in any mode, because no request raises the launch budget.

S5's verdict file is not read for this: on this PC it exists, and a file that holds no row for the regulator would make it advisory everywhere, the opposite of what was asked. When a measured verdict exists, that is where it would be read.

**The switch** is one variable, `LOCALCODE_THINKING_CAP`: unset or `auto` (above), `enforce`, `fixed`. A value that names none of them is read as `fixed`, the state that changes nothing, and logged once.

## The record, and what would show it effective

Each decision is one line of the S3 decision journal (`getJournal()`, `~/.cynco/training/s3-decisions.jsonl`), the store that already holds S3's per-event decisions as (input, decision, outcome). The measurements table of `governance.db` was the other candidate; it is a row of numbers per call with a migration per column, and a decision with its reason in words is not that.

- `input`: floor, ceiling, whether the call was the first after a message, the message's complexity and word count, stuck turns, the task-error trend, unheld caps, the run of calls that acted, the previous call's reading, unattended or not;
- `decision`: `kind: "thinking-cap"`, the cap, the rule, the reason, whether it moved, enforced or advised, the cap the request carried;
- `outcome`: reasoning tokens, ended by the cap, would have been ended, held, cut while reasoning, the stop reason, tool calls, answer deltas, milliseconds to the first answer token, wall milliseconds.

The same reading rides `governance.status` as `thinkingCap`.

**The measurement**, on the same task set (the agentic bench, a campaign's missions, or the Harness Leaderboard's tasks once CynCo runs them), two arms: unattended at the default (the fixed cap, with the shadow record) against `enforce`.

- Effective means: the task outcome is not worse (the confidence interval of the difference includes no meaningful loss) **and** wall time or reasoning tokens per task are lower. Or, with the ceiling raised in both arms: the outcome is better at no more time than the fixed 4096.
- The early reading, from the shadow record alone: how often the advised cap would have ended a call's reasoning, and whether the calls after those went well. A high rate on calls that were going well says the lowering rules are too eager.

## The six questions

1. **What concrete problem.** One number serves every call. It was chosen as a runaway stop (an uncapped pass thought for 5.7 minutes and made one tool call) and it is also the depth limit of the step that needs depth.
2. **Why the existing thing is insufficient.** The launch flag is fixed for the life of the server. The one per-request cap is the stuck tier's: one number for one situation.
3. **State, dependencies, failure modes.** State: four fields in each governance (the last call's reading, a tools-failed flag, the run of calls that acted, a count of unheld caps) and one flag in the loop. Depends on llama-server's control endpoint. Failure modes: a needed thought is ended early (one call, then the whole budget); the server does not end reasoning (logged by the provider, recorded as not held, lowering stops after two).
4. **How it is verified.** `engine/__tests__/vsm/thinkingCap.test.ts` (the rules, the bounds over 207,360 signal combinations, the sealing), `engine/__tests__/vsm/thinkingCapGovernance.test.ts` (what one governance senses between two calls), `engine/__tests__/bridge/dynamicThinkingCap.test.ts` (the real loop and the real provider against a stand-in server that ends each stream with llama-server's usage and timings chunk: falls, rises, a failed tool call, a reply cut while reasoning, the stuck tier's 64, unattended advised and in shadow, a mission engine, `enforce`, `fixed`, a server without the endpoint), `engine/__tests__/llama/thinkingCap.test.ts` (the provider's report), `engine/__tests__/thinkingCapSwitch.test.ts`, `engine/__tests__/dashboard/thinkingCapRow.test.ts`.
5. **How it is disabled, recovered or removed.** `LOCALCODE_THINKING_CAP=fixed`. Removal: delete `engine/vsm/thinkingCap.ts`, the two governance methods (`decideThinkingCap`, `observeThinkingCall`) with their four fields, the loop's two helpers, the frame field and the dashboard row; the provider's report can stay or go.
6. **Who maintains it.** Whoever maintains `engine/vsm`; `engine/vsm/CLAUDE.md` owns what it does.

## What it costs, and what is uncertain

- One log line and one journal line per model call. One more stream event for every call that reasons.
- **A needed thought ended early.** `spare` brings the cap down inside a turn to no less than four times what the last three calls used. A step that then needs more is ended at the cap, and the call after it gets the whole budget. Whether that one call costs more than the runaway stop saves is the hypothesis.
- **The count of reasoning is an estimate.** The provider counts stream chunks, or a quarter of the characters when that is more, because a chunk under guess-ahead carries several tokens. It is the same count that enforces a cap, so a cap and its reading agree with each other; neither is the server's own token count, which arrives only for the whole completion.
- **The cap is approximate.** The control request leaves at the cap and the reasoning stopped about 30 chunks later on b9529. `capHeld` allows half the cap again and 192 tokens before it calls a cap not held.
- **A count of unheld caps outlives a model switch** within one engine: the governance is not told of a switch. A restart clears it.
- The ceiling is the launch budget of a server this engine launched. An engine pointed at a server someone else started assumes that number. A call the busy fallback routes to Ollama is recorded as applied though nothing enforces it there.
- Sub-agents are not regulated: they keep the launch budget and the stuck tier.
- Only llama.cpp enforces a cap, so under Ollama and `openai-compat` no decision is made.

## What an independent review changed, the same evening

The first form of this slice was read by a second reviewer before the pull request. What it found, and what was done:

- **The loop's own count of thinking tokens reads about half the true number (F321).** The server's usage chunk overwrites the loop's answer count with the whole completion, so the reasoning is in both terms of the share. The regulator read that figure for every call without a cap. Now the provider reports its own count for every call that reasons, and the regulator reads only that. The figure itself was fixed the next morning at the owner's word: see "Found on the way".
- **The rule for a reply cut while reasoning could never fire** against a real server, for the same cause. The loop now keeps the answer deltas in a counter of their own.
- **A click delivered at a turn's end** was not treated as a new message. It is.
- **An overrun of the stuck tier's 64 was counted against the regulator** and could switch its lowering off for the session. Only the regulator's own cap is audited, and the allowance grew from 64 to 192 tokens.
- **One stuck turn halved the cap** and the count does not come down in read-only work. Stuck now acts from two.
- **One quiet call lowered the cap.** With the log's six-fold swings between consecutive calls that was too eager: `spare` now needs three calls and an eighth.
- The stand-in server of the wire test sent no usage chunk, so none of the first two findings could show in it. It sends one now, and each new behaviour's test was checked by breaking the line under it.

## Found on the way

- **F321** (`docs/cynco-failure-log.md`): the half-count above. It fed the homeostat's S4 pressure and hypothesis H5's trigger. Left open on 2026-12-08 as the owner's decision, and fixed on 2026-12-09 at the owner's word, in the same pull request: the share is now taken from deltas no usage chunk overwrites, so a call that is nearly all thought reads so. The step is marked: the engine moved to signals version 3 with the fix, also at the owner's word. The hindcast was left on v2 and so leaves new missions out, counted, until v3 has enough of them for a frozen holdout; that and the rule verdicts' pooling of v2 and v3 for two rules are on `docs/NOW.md`.
- `LOCALCODE_REASONING_BUDGET` set to nothing, with a profile that names no budget, reached llama-server as `--reasoning-budget ''` (`??` does not catch an empty string). It is now read as unset. Never seen to happen; pinned by `thinkingCapSwitch.test.ts`.

## Owed

- ~~One live chat on the card: the control endpoint on b12973 has not been seen to answer.~~ Seen since: in the owner's chats from 2026-12-10 to 18 the cap ended the reasoning of 55 calls, and all 55 stopped near it (`docs/decisions/2026-12-19-thinking-cap-comparison.md`). One unattended task with the shadow record is still owed.
- The measurement above.
- The ledger's collector (`scripts/cynco-ledger.mjs`) does not keep `thinkingCap` from the status frame; the journal has it by session.
