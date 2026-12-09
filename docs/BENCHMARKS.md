# CynCo Benchmarks

> How CynCo's performance is measured, what the current numbers actually say, and
> how to reproduce them. This document is deliberately **falsifiable**: every
> number in §3 stands in a committed result file and can be re-run from the
> committed harness (`benchmark/true/`), given a checkout of the CivKings game.
> The older harness of §2.2 is not in the repository. Where the data is
> unflattering, it is reported as-is.
>
> The runs of §3 are of 2026-06-17 and 18. The document was checked against the
> code on 2026-12-08; what was measured after June is in §3.3 and §8.

---

## 1. Philosophy: Measure, Don't Assert

CynCo's central thesis is that a cybernetic governance layer (the VSM, Systems
1–5) makes a local model behave more like a frontier coding agent. That is a
**testable claim**, not a marketing one. The core of the governance layer can be
switched off for a run with a single environment variable
(`_ABLATION_VSM_DISABLED=1`; what it reaches and what it does not is in
[MANUAL.md](./MANUAL.md) §5.3), so its contribution can be isolated by running the
*same task, same model, same seed-of-conditions* twice — once **governed**, once
**ungoverned** — and comparing.

If governance helps, governed runs should win. If it doesn't, the numbers will
say so. This document reports both.

---

## 2. The Ablation Harness

There are two harnesses in the repo:

### 2.1 Built-in runner (`engine/vsm/ablationRunner.ts`)

Compares governed vs ungoverned over a list of free-text tasks. Invoked via:

```bash
LOCALCODE_MODEL=qwen3.8:27b bun engine/main.ts --run-ablation <cases.json>
```

It prints its table to the console and writes no result file.

**Case file format** (`AblationTestCase[]`):

```json
[
  { "name": "Fix import error",
    "task": "Fix the import error in src/main.ts",
    "expectedFiles": ["src/main.ts"],
    "maxTurns": 15 }
]
```

For each case the runner executes the task twice. It deletes
`_ABLATION_VSM_DISABLED` for the governed run and sets it to `'1'` for the
ungoverned run (always cleared in a `finally`), constructing a fresh
`ConversationLoop` each time with `approveAll: true`, `noScouts: true`, a silent
emitter, and a 5-minute timeout.

**Metrics** (`metricsFromMessages`), computed directly from the message log:

| Metric | Definition |
|---|---|
| `turns` | Count of assistant messages |
| `toolSuccess` | `(tool_use blocks − errored tool_result blocks) / tool_use blocks` (= 1 if no tools) |
| `filesChanged` | Unique file paths touched by Edit/Write |
| `outcome` | `success` unless the run timed out |

**Winner** (`pickWinner`) is deterministic, in priority order:
1. successful outcome beats failure, then
2. higher `toolSuccess`, then
3. fewer `turns`, else **tie**.

`summarize` aggregates win rates and average turns/success across all cases, and
`formatReport` prints an ASCII table.

> **Honest caveats in this harness:** `expectedFiles` and `maxTurns` are carried
> on the type but **not used** in scoring. And `toolSuccess` returns `1` when a
> run makes no tool calls — a do-nothing run scores a vacuous "100%". Treat
> single-metric wins with suspicion; prefer the criteria-scored harness below for
> real verdicts.

### 2.2 Criteria-scored harness (`benchmark/ablation.ts` + friends): not in this repository

An older, richer harness ran structured tasks with **verification scripts** and
per-criterion scoring (file existence, command success, git-commit checks, tests
passing). It is **not committed**: `.gitignore` excludes everything under
`benchmark/` except `true/`, `cynco-ledger/`, `codeindex-eval/` and
`conduct-ab/`, and its results folder `benchmark-results/` is ignored too. Its
files (`benchmark/ablation.ts`, `benchmark/cli.ts`,
`benchmark/simple-tasks/tasks.json`, `benchmark/swebench-lite-50.json`,
`benchmark/tasks/`) are on the branch `feature/vsm-improvements` only, so their
task counts cannot be confirmed here and nothing in this document rests on them.

### 2.3 TRUE benchmark — CivKings self-ablation (`benchmark/true/`)

The harness that produced the §3 results. It is **fully standalone** (it reuses
nothing of the older harness of §2.2) and built for falsifiability:

- **Real-repo, long-horizon tasks.** Each task clones the CivKings game repo and
  checks out a pinned green ref (`03b4032`). The Layer B suite is **flavor-2**: no
  `setup.patch` — the target subsystem is genuinely *unwired* on the green ref (e.g.
  `stability_system` exists but the turn loop never drives it). The agent must build
  the missing wiring across multiple files. Each task ships a verified
  `reference_solution.patch` (scores 1.0) and a green floor < 1.0.
- **Continuous scoring.** Each hidden pytest (`scorePytest`, headless via
  `SDL_VIDEODRIVER=dummy`) contains **three or four independent `test_*` functions**
  (three in `city-yield-consumers`, four in each of the other four); the task
  score is the **passing fraction** (`parsePytestScore`), so partial progress
  (2 of 4 sites wired = 0.5) is visible. The agent never sees the hidden test. An
  agent whose code *hangs* the test scores 0 and the run continues (the scorer
  treats a pytest `ETIMEDOUT` as an agent failure, not an infra abort); a genuine
  spawn failure — e.g. `python` missing — still surfaces loudly.
- **Calibration gate.** `run.ts --calibrate` runs an unaided ungoverned-only pilot
  and names the tasks that score in the discriminating **0.2–0.8** band (it prints
  KEEP or DROP for each and writes the keep list). Saturators (0/1 with no
  headroom) carry no governance signal; they were moved by hand to
  `benchmark/true/tasks/civkings-b-saturated/`, each with its drop reason in its
  `notes.md`.
- **Production backend.** `run.ts` calls the same `bootstrapProvider` as
  `engine/main.ts`, so the benchmark drives whatever provider and model the
  configuration names, not a stub. The result file records the model name only.
- **Honest statistics.** The headline is the governed−ungoverned **score-lift** with
  a **paired-bootstrap** CI (`pairedBootstrapLift`, 10 000 iterations) over the
  per-task continuous scores; per-arm means use `meanBootstrap`. Binary full-pass
  rates (Wilson) are kept as a secondary. Verdict is `GOVERNANCE HELPS/HURTS` only
  if the score-lift CI excludes 0, else `INCONCLUSIVE`.
- **Clean ablation.** The governed/ungoverned split is the single env var
  `_ABLATION_VSM_DISABLED`; the *interventions* of `CyberneticsGovernance` are
  gated by it while *measurement* telemetry runs identically in both arms (so the
  comparison is fair). In today's code the loop's own gates run in both arms
  whatever the flag says: the tool gate, the reflexion notes, the S4 reflection,
  and the read-loop gate, which was added on 2026-06-26, after the runs of §3
  ([MANUAL.md](./MANUAL.md) §5.3). A new run measures a narrower split than the
  words "governed vs ungoverned" suggest.

Five calibrated tasks ship under `benchmark/true/tasks/civkings-b/`
(building-yields-audit, city-yield-consumers, faction-effects-applied,
gold-deficit-consequences, stability-loop); results are committed (not gitignored)
under `benchmark/true/results/`.

---

## 3. Current Results: CivKings Self-Ablation

### 3.1 Layer B — continuous-score, long-horizon suite (current headline)

Run **2026-06-18** on `qwen3.6-27b-q6k` (production llama-cpp + MTP backend), the
Layer B suite measures the **fully-wired** governance layer on long-horizon
"wire the half-built subsystem" tasks with **continuous** per-assertion scoring.
Five tasks (calibrated into the discriminating 0.2–0.8 band, see §2.3), each run
**governed vs ungoverned, N=5 per arm** (50 runs total).

Committed evidence: `benchmark/true/results/true-ablation-1781824508747.json`.

| Condition | Mean score | 95% CI (bootstrap) |
|---|---|---|
| Governed | **67.0%** | [55.3, 78.0] |
| Ungoverned | **75.3%** | [61.0, 88.0] |
| **Score-lift (governed − ungoverned)** | **−8.3%** | **[−28.0, +14.0]** (paired bootstrap) |

Secondary (binary full-pass): governed **28%**, ungoverned **56%**.

**Verdict: INCONCLUSIVE — the score-lift CI includes 0.** The point estimate leans
*against* governance, but at N=5 the interval is too wide to conclude either way.

Per-task lift (governed − ungoverned mean score):

| Task | Governed | Ungoverned | Lift |
|---|---|---|---|
| city-yield-consumers | 80% | 47% | **+33** |
| building-yields-audit | 80% | 85% | −5 |
| faction-effects-applied | 55% | 70% | −15 |
| gold-deficit-consequences | 80% | 95% | −15 |
| stability-loop | 40% | 80% | **−40** |

Two honest caveats on the negative lean:

1. **Governance helped most on the hardest task.** `city-yield-consumers` (the task
   ungoverned struggled with, .47) is the one governance rescued (+33); the deficits
   are all on easier tasks. This *hints* governance trades efficiency for resilience
   — a sharp, testable hypothesis, not a conclusion at N=5.
2. **A timeout confound.** Governed runs used more turns (43 vs 38) and timed out
   more often (9/25 vs 5/25); on `gold-deficit` the governed arm timed out 4 of 5
   times, so part of its deficit is "ran out of clock on unfinished work," not worse
   reasoning. This is simultaneously a *real efficiency cost* of governance and a
   confound for the quality reading.

### 3.2 Layer A — why the first null was a measurement artifact

The first attempt (**2026-06-17**, twelve single-edit tasks, **binary** pass/fail,
N=3, 72 runs) produced a degenerate result:

| Condition | Pass rate | 95% CI (Wilson) | Raw |
|---|---|---|---|
| Governed | 83.3% | [68.1, 92.1] | 30/36 |
| Ungoverned | 83.3% | [68.1, 92.1] | 30/36 |
| **Lift** | **0.0%** | **[0.0, 0.0]** | — |

At the time this was read as a *credible null*. **Layer B falsifies that reading.**
The same governance layer, measured on a discriminating suite, moves the signal off
zero (−8.3%, §3.1) — so Layer A's flat 0.0 [0.0, 0.0] was the **instrument failing
to register**, not governance being neutral. Two root causes: tasks were too short
(single-line re-adds; the agent never spirals) and binary scoring discarded all
partial-progress gradient. Layer A is kept as committed evidence of the artifact;
the Layer B figures (§3.1) supersede it.

Committed evidence (Layer A): `benchmark/true/results/true-ablation-1781728598176.json`.

### 3.3 What was run afterwards

Three later sets of runs are committed beside the headline, and they change how
§3.1's per-task rows should be read:

- **The one hard-task win did not hold up.** `benchmark/true/deepdive.ts` re-ran
  `city-yield-consumers` with no 15-minute cap (so without the timeout confound),
  keeping each run's diff and transcript. Governed against ungoverned mean score:
  0.83 against 0.33 at n=4 (`deepdive-city-yield-consumers-1781847379570.json`),
  0.50 against 0.17 at n=2 (`…-1781886896396.json`), and 0.17 against 0.42 at n=4
  (`…-1781893054967.json`). The sign changes between runs of the same size.
- **The grounding gate, measured alone, is outcome-neutral.**
  `benchmark/true/grounding/abRun.ts` switches one gate
  (`_ABLATION_GROUNDING_DISABLED`) with the VSM flag held off in both arms. At 8
  runs per arm over the same five tasks: 70.6% with the gate, 66.9% without,
  lift +3.8% [−9.4, +18.1], INCONCLUSIVE
  (`grounding-ab-suite8-1782439721.summary.txt`). Its replication note records
  that a +55 point lift on `city-yield-consumers` at 3 runs per arm became −12.5
  at 8, and that no per-task effect survived replication.
- **Per-task lifts at N=5 are within run-to-run variance.** Both sets say the
  same thing about the table in §3.1: read the suite-wide interval, not a row.

> **The old April data remains discredited.** Files under `benchmark-results/`
> (e.g. `ablation/ablation-v2-1776717161981.json`, 2026-04-20) predate the
> governance wiring (`reflexionFeedback`, `interventionTracker`, `toolGating`,
> `testDrivenGov`, `advisorRouter` landed 2026-06-16), reported suspiciously
> identical arms (40.0% vs 40.0%), and are gitignored scratch — **not** committed,
> reproducible evidence. Do not cite them. The §3 numbers above supersede them.

---

## 4. What We Can Honestly Say Today

- **Governance is wired and the ablation switch works.** Every governed run fired
  axiom checks and contract enforcement; every ungoverned run fired none — verified
  in the logs.
- **On a discriminating long-horizon suite, the measured score-lift is −8.3%
  [−28, +14] — INCONCLUSIVE, leaning negative.** The current governance layer does
  *not* demonstrably improve task score on these tasks, and on the easier ones it
  appears to add turns/timeouts without a correctness benefit (§3.1).
- **The one positive signal was on the hardest task** (`city-yield`, +33),
  consistent with the thesis that governance helps where the agent would otherwise
  spiral — but it was a single task at N=5, not a result, and the re-runs of §3.3
  did not reproduce it.
- **The instrument now works.** Layer A could not move (0.0 [0.0, 0.0]); Layer B
  produces a real, non-saturated distribution with gradient. A benchmark that can
  register a governance difference is the deliverable — and it currently registers
  one that does **not** favor governance.
- **Next falsifiable step:** raise N and the per-task timeout (to clear the timeout
  confound), and widen the kept-task set, to test the "helps on hard, costs on easy"
  hypothesis with a tighter CI. (The timeout was lifted for one task and one gate
  was measured at N=8, §3.3; the whole-layer run at a larger N has not been made.)

This is reported plainly because the project's whole premise is falsifiability. The
honest status is *"no demonstrated benefit, a hint of cost, and one hard-task win
that did not replicate"* — not a positive performance claim. A committed, discriminating null (or negative
lean) is worth more than a rigged win.

---

## 5. Reproducing the Benchmarks

```bash
# TRUE benchmark — Layer B headline (§3.1): 5 calibrated tasks, N=5 per arm.
# --tasks names the Layer B folder: without it run.ts takes tasks/civkings, the
# twelve Layer A tasks. --civkings names a checkout of the game that holds the
# pinned ref 03b4032 (the default is a path on the author's PC).
LOCALCODE_MODEL=qwen3.6-27b-q6k bun benchmark/true/run.ts --reps 5 \
  --tasks benchmark/true/tasks/civkings-b --civkings <path to CivKings>
# → writes a timestamped, committable JSON to benchmark/true/results/

# Re-calibrate the kept-task set (unaided ungoverned pilot, 0.2–0.8 band):
LOCALCODE_MODEL=qwen3.6-27b-q6k bun benchmark/true/run.ts --calibrate \
  --tasks benchmark/true/tasks/civkings-b --civkings <path to CivKings>

# Built-in runner over your own cases (a console table, no file):
LOCALCODE_MODEL=qwen3.8:27b bun engine/main.ts --run-ablation my-cases.json
```

The model name is whatever the configured provider serves under that name
(`qwen3.6-27b-q6k` was a llama.cpp model folder on the author's PC). The game
repository is not part of this one.

Each run records the model, per-task continuous scores, and the governed/ungoverned
split, so any result in §3 can be regenerated and checked against the committed JSON.
The §3.1 headline figures came from
`benchmark/true/results/true-ablation-1781824508747.json`; the Layer A artifact
(§3.2) from `benchmark/true/results/true-ablation-1781728598176.json`.

---

## 6. Prediction Tracker (H1–H8): Status

`engine/vsm/predictionTracker.ts` defines **eight falsifiable hypotheses** about
whether specific interventions change behavior, each with a null baseline and a
Wilson-score confidence interval. The baseline in the table is the assumed
constant. Since 2026-07-28 six of the eight (H1, H2, H4, H5, H6, H7) are scored
against a baseline measured in the session instead, once 20 points where the
hypothesis was not triggered have been seen; `/governance report` says for each
row whether its null rate is measured or assumed.

| ID | Hypothesis | Assumed null baseline |
|---|---|---|
| H1 | After a stuck-escape (tools restricted), an Edit/Write follows within 3 turns | 0.40 |
| H2 | After a nudge, the next tool type changes | 0.50 |
| H3 | After a contract is created, all assertions pass within 20 iters (scored as: no stuck turn and a tool success rate over 0.7, not by the assertions) | 0.50 |
| H4 | After 3 reads of one file, an Edit follows within 2 turns | 0.30 |
| H5 | After >100 thinking tokens, the next tool is an action tool | 0.30 |
| H6 | After temperature is lowered, a different tool than the last 3 is used | 0.33 |
| H7 | After an S4 reflection, behavior changes within 3 turns | 0.50 |
| H8 | Edits/min beats the session rolling average (defined, never opened or scored: `evaluateSessionEnd` has no caller) | 0.50 |

The triggers and evaluators of H1 to H7 are **wired and run every turn**, but they are
currently **correlational smoke tests, not causal measurements**: evaluation
conditions are loose (e.g. H1 counts any action tool, not verified stuck-state
resolution), and thresholds like "stuck ≥ 5" are heuristic, not empirically
tuned. **Do not cite H1–H8 hit rates as evidence of causal efficacy yet.** They
are scaffolding for a future, properly instrumented evaluation (explicit logging
of when/why temperature is lowered, real edits/min tracking, verified stuck
resolution).

---

## 7. Roadmap to a Credible Benchmark

To turn parity-with-caveats into a defensible claim, in priority order:

1. **Add a mid-difficulty multi-file suite** — the regime where governance should
   actually help (long-horizon, easy to get stuck). Done: Layer B (§2.3).
2. **Use `expectedFiles` for validation** in the built-in runner instead of
   ignoring it; stop treating no-tool runs as 100% success. Still open.
3. **Instrument interventions causally** (log temperature changes, verify stuck
   resolution) so H1–H8 become real measurements. Partly done: measured null
   baselines for six hypotheses (§6); H8 is still not scored.
4. **Report confidence intervals and run counts** for every headline number, not
   point estimates from a single run. Done for the TRUE benchmark (§3).

The honest one-line summary today: *governance is wired and its core is
toggleable; on the one discriminating suite its measured effect on task score is
inconclusive, leaning negative (§3.1), and no performance claim is warranted.*

---

## 8. Other Measurements in the Repository

This document covers the governed-against-ungoverned ablation. Other committed
instruments, each with its own results:

- **The mission ledger** (`benchmark/cynco-ledger/`, 298 rows on 2026-12-08): one
  labelled row per unattended mission, the evidence for what CynCo has built and
  for which S5 rules have earned authority. Its README has the row format;
  README → "What it has done" and "Autonomous missions & calibrated-gate
  supervision" have the campaign results.
- **Serving speed and tool-call reliability**: `benchmark/true/benchAgentic.ts`
  and `benchmark/true/streamToolcallProbe.ts` (README → Models cites the readings).
- **Polyglot** (`benchmark/true/polyglot/`), the **house-conduct A/B**
  (`benchmark/conduct-ab/`) and the **CodeIndex retrieval eval**
  (`benchmark/codeindex-eval/`), each with a README or a report of its own.
- **The Harness Leaderboard** is where CynCo is to be compared with other
  harnesses on the same model; it has not been run there yet
  (README → "Where it is going", `engine/oneTask.ts`).
