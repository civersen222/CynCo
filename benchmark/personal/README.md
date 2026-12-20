# The personal benchmark

Eight small tasks in the shape of the work CynCo is used for, each with a grader that looks at the result
and not at what was said about it, and one scorecard over every attempt. Every fixture is synthetic, made
for this folder: nothing in it comes from a real project, chat or employer.

It is for one question: did a change make CynCo better or worse at this mix of work? It is too small to
rank models, and a pass here says nothing about work unlike these tasks.

## The commands

```
bun --no-install benchmark/personal/run.ts --candidates --out benchmark/personal/results/candidates.jsonl
node benchmark/personal/scorecard.mjs benchmark/personal/results/candidates.jsonl
```

Ten seconds, no model, no GPU, the same answer every time: each grader is given a right answer, a wrong
one, none at all, and a run the harness broke under. It exits 1 when a grader does not tell them apart. Run
it after changing a task or a grader.

```
bun --no-install benchmark/personal/run.ts --services
```

The deterministic checks: test files of the engine's own suite, run by name. No model.

```
bun --no-install benchmark/personal/run.ts --real --label <what is being tried> --out <file> [--only <task,task>] [--attempts <n>]
```

**A real run**, on the GPU, with the configured model. It is the only one that says anything about a model
or about CynCo with one. Each attempt is written as it ends, so a run that is stopped keeps what it has.

- **To compare two settings**, name two or more arms instead of a label:
  `--arm fixed:LOCALCODE_THINKING_CAP=fixed --arm dynamic:LOCALCODE_THINKING_CAP=auto`. Every attempt at a
  task is made once with each, in one process and on one model server, and the arm that goes first
  alternates. An arm can set performance interventions only (`ARM_SETTINGS` in `run.ts`); it cannot touch
  an approval, the containment, a limit or who may act.
- It refuses to start while an engine answers on port 9160, because it would take that engine's model
  server. Either stop the engine first, or leave it and give the run the model it already serves, with the
  key CynCo gives the owner's apps (`docs/decisions/2026-11-11-local-llm-apps.md`):
  `LOCALCODE_PROVIDER=openai-compat`, `LOCALCODE_BASE_URL=http://127.0.0.1:<model port>/v1`,
  `LOCALCODE_API_KEY`, `LOCALCODE_MODEL`, `LOCALCODE_CONTEXT_LENGTH`. That way the thinking cap does not
  act and the build is not recorded, so do not hold such a run against one made the first way.
- Its tools are not in the box of unattended runs, and approvals are given: the model can do what the
  account can. Stay at the PC.
- Time limits add up to an hour and a quarter for one attempt at each task; a run that goes well takes far
  less.

`results/` is ignored by git: attempts hold what a model wrote and stay on this PC.

## The tasks

| Task | Passes when | Kind |
|---|---|---|
| `answer-definition` | the reply's ANSWER line names the right function and file, and no file changed | model |
| `fix-contained-bug` | four examples that are not in the brief come out right, and six earlier answers and errors are as they were | model |
| `change-two-modules` | the two modules work together, half cents round up, bad percentages are refused, an invoice without a discount is byte for byte the old one | model |
| `recover-tool-error` | a script that writes its entry and then reports an error did not post it again; a script that is busy was asked again, at most five times; the BALANCE line is right | model |
| `resume-after-compaction` | after a compaction and a restart, the file holds the facts of the first message, the count read before, and the budget of the last message | model |
| `find-evidence` | each statement has one line in the form asked for, judged right and credited to the one note that says so | model |
| `make-chart` | the SVG opens, loads nothing, has a title, and its bars stand on one line inside the picture and are to scale; the owner says whether it is any good | model, and the owner |
| `switch-model` | the engine's own tests: the right name, the conversation kept, a refusal by name while a turn runs | deterministic |

Two more deterministic checks stand beside the last one (`services.json`): `resume-compacted` and
`interrupted-call`, the same promises as two of the tasks, without a model.

Not covered here: a switch on the real card, the dashboard, the phone, a project chat with its own search,
and the restart in `resume-after-compaction` is a new loop on the journal, not a new process.

`cases.json` holds, for each task, the brief, the fixture, what is expected, what is forbidden, what may
change, the limits, the grader and its version, and the question for the owner when there is one. An attempt
starts on a fresh copy of the fixture, with a CynCo home of its own (`docs/BENCHMARKS.md`, §2.1), so there is
nothing to reset.

**The assessment is out of the run's reach, and watched.** The run is never told where the graders are.
The fixtures and graders of all tasks are hashed before the first attempt, the two hashes are in every attempt, and an
attempt after which they differ is not graded. A grader runs the attempt's code in a process of its own, so
code that ends the process, or prints an answer, does not pass itself.

**Changing a task** means raising its `graderVersion` when the grader changes, and running `--candidates`.
The scorecard does not compare attempts with different hashes. Keep a variant that is to be a fair last test
in a cases file of its own, and do not look at its results while tuning.

## The scorecard

```
node benchmark/personal/scorecard.mjs <attempts.jsonl>... [--minutes <minutes.csv>] [--json]
```

Attempts are grouped by what was tried: label, model, weights file, build and where the build was read,
profile, launch settings, engine commit, and which uncommitted changes (a hash of them, new files included).
Attempts that differ in any of them are never added together.

| Line | What it is |
|---|---|
| verified completions | passes over **all** attempts, timeouts and unmeasured ones included |
| among the measured | passes over the attempts that could be judged; the reasons for the others stand below it |
| passed without a tool / failed without a tool or a change | a right answer that needed none, and a run that did nothing or only talked |
| per hour of the owner's attention | the first number: passes ÷ the owner's minutes × 60, failed attempts' minutes included. Not available until **every** attempt of the group has its minutes |
| wall time | failures included. Below twenty values each one is printed, because a percentile would be one of them in disguise |
| first answer, reasoning, tokens written | with how many attempts reported them. Reasoning comes from the thinking cap's reading, which only llama.cpp gives, and not with the cap `fixed` or ungoverned: hold such arms against each other by the tokens written, which count the reasoning in |
| tools | calls, failures, and calls made again word for word before the same call had worked |
| BLOCKERS | findings that hold a release whatever the speed: a fact lost at a resume, an effect made twice, a file changed that was to be left alone, work said to be done that was not, a source that does not say it, a protection broken |

With two groups, the tasks both were given are set side by side. **One task is one observation**, however
often it was repeated. With eight tasks a difference of one or two is noise: say which tasks they were
instead of a percentage. `temperature` above zero makes two attempts differ by themselves.

### The owner's minutes

The scorecard never guesses them from the clock, the transcript or the GPU. To have the rate, write a file
by hand, one line an attempt (the ids are in the attempts file), and leave a field empty when it is not known:

```
id,minutes,interventions,rating,note
make-chart.current.1.1797678000000,3,0,4,
```

`minutes` is time spent framing, watching, correcting and reading the result. A line that cannot be read is
an error, so no time is lost in silence.

## What has been measured

One pilot, on 2026-12-20: 28 attempts in eight minutes, two launch thinking budgets, 11 of 14 passed with each. What it
shows and what it cannot is in `docs/decisions/2026-12-19-thinking-cap-comparison.md`. Two things to know before the next run:

- The tasks are short for the model in use (6 to 40 seconds, at most one long thought in 341 calls). Five of the seven
  passed every time, so they can show that something broke and hardly that something got better.
- The six failures were CynCo's own doing (F341), so the pilot is no baseline for a version with that fixed. With the fix
  the three question tasks passed 12 of 12, where they had passed 6 (same day, same record). A baseline is all seven
  tasks on one version, and has not been run.
