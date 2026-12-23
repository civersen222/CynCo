# The learning loop: acceptance checklist and return point

The owner's brief of 2026-12-20, "Discover missing capabilities and train specialists locally" (TRACE adapted to the
owner's two PCs), worked on branch `claude/dynamic-lora`. The brief itself is not in the repository (a prompt); this file
is the one place the work is picked up from after a context compaction. When this file and the code disagree, the code
and its tests are right and this file is corrected.

**Rules that hold for all of it (the brief's, condensed):** optional capabilities off by default; no unattended GPU job,
no new weights fetched, nothing deployed or published, the live engine and its model untouched; isolated tests only (real
tiny CPU optimiser tests allowed); never pass a real gate with a fixture; say exactly what evidence is missing.

## Current handoff

- **Current work:** A to F3 done in tests (2026-12-23: the Learning tab, the acceptance command, the trainer's loss mask
  and the convert stage); the branch is not pushed. Next: the remaining operations of the catalog one at a time behind
  `OPERATION_SPECIALIST`; everything else left needs hardware or the owner (below).
- **Next runnable tests:** `npx vitest run engine/__tests__/learning engine/__tests__/training engine/__tests__/dashboard/learning.test.ts`,
  `python -m pytest engine/learning/py engine/training/scripts -q` and `bun --no-install engine/learning/acceptance.ts`.
- **Live prerequisites (owner):** a first supervised training run on the served parent (its trainable weights, and a
  trainer the owner agrees to install); two real adapters for the served base (phase A's acceptance); the image box on for D3c.

## Build order and state

| Phase | Deliverable | State | Evidence |
|---|---|---|---|
| A | Request-scoped LoRA switcher and the v1 app contract (Appendix A) | done in tests, `ed646c70`; live owed | `docs/decisions/2026-12-20-per-request-lora.md` |
| B1 | Unrelated tasks never form a preference pair | done in tests | F343; `datasetBuilder.test.ts` 3A block |
| B2 | A dry run, a failed or interrupted run cannot install weights | done in tests | F344; `trainingRun.test.ts` |
| B3 | `train_sft.py`: no content preview, every row validated, loss only on the assistant target after the real tokenizer | data path done in tests; the training itself not run | `engine/training/scripts/test_sft_data.py` (10, a real `transformers` tokenizer and chat template built in the test); 7 of 7 breaks caught; the Trainer step needs Unsloth and the parent |
| B4 | Conversion as its own stage: an inert, checked artifact, or nothing | done in tests; no real conversion run | `trainingRun.test.ts` conversion block (real GGUF bytes, and the script itself run under bash with `--gguf`); needs `convert_lora_to_gguf.py` and a trained candidate for a real one |
| C1 | The TRACE selection arithmetic (7.2) | done in tests, `20900e99` | `traceSelection.test.ts`: the brief's two fixtures, boundaries, retries, safeguards |
| C2 | Decision episodes at the task boundary, off by default, owner-scoped (6) | done in tests | `episodes.test.ts`, `episodeWiring.test.ts` (real loop) |
| C3 | Discovery (7.1) with Proof A in scripted mode and its controls | done in tests | `proofA.test.ts`, `blindRun.test.ts`; 16 of 16 deliberate breaks caught |
| C3b | Proof A's model-backed blind run | ran, 2026-12-20, on the owner's word | `docs/reviews/blind-run-2026-12-20/`: both withheld families found, none in the negative control (below) |
| R | The independent review of B and C1 to C3 (12 findings, 10 confirmed by running or reading) | fixed with tests, `71f0a4a0` | F343 and F344 extended; 18 of 18 breaks of the fixes caught |
| C4 | Proof B: a correction survives compaction (offline, through the real loop and compaction) | done in tests | `proofB.test.ts` (6); 6 of 6 breaks caught |
| D1 | Tiny real CPU training: LoRA SFT and GRPO in PyTorch alone | done in tests | `engine/learning/py/test_tiny_trainer.py` (12) |
| D2 | Seeded practice environments, two families, one interpreter, an independent scorer, family validation | done in tests | `practice.test.ts` (14); 8 of 8 breaks caught |
| D3 | The job envelope, admission, the spool between executors, the executor | done in tests, run for real | `jobs.test.ts` (13); 12 of 12 breaks caught; two CPU jobs end to end, about 3 s each |
| D3b | The learning night job on the existing gate, standing authorization by recipe, one notice | done in tests, run for real | `learningNight.test.ts` (7); `night/run.ts --job learning` against a scratch home, 6.3 s |
| D3c | The image box as a worker (pull-based, its own readers) and the two-host smoke test | queued; needs the image box | |
| D4 | Matched comparison and the candidate registry with rollback | done in tests | `evaluation.test.ts` (17); 14 of 15 breaks caught |
| E1 | From an approved candidate to a routed compaction | done in tests, `c904d745` | `route.test.ts` (10), `adapterDispatch.test.ts` (+2); 7 of 8 breaks caught |
| F1 | The owner's controls at a terminal: status, learned, approve, hold, disable, rollback, exclude | done in tests | `cli.test.ts` (7); 5 of 5 breaks caught |
| F2 | A Learning tab on the dashboard over the same records, with the controls on the desk page | done in tests, looked at on a standalone server | `dashboard/learning.test.ts` (13); the real page on port 19161 over a scratch home: the view, Hold back, Disable, Use again and Approve each clicked |
| F3 | The deterministic offline acceptance command across the chain | done, run for real | `bun --no-install engine/learning/acceptance.ts`: 10 passed, 0 failed, 0 not run on this PC (with a real CPU training); `acceptance.test.ts` (5) |
| E2+ | The other operations of the catalog, the governance advisory operations, the next inference-engine slice | queued | |

## Verification (section 12)

Every row is ran and passed, ran and failed, or not run, with the reason.

| Check | Result |
|---|---|
| Full engine suite, type-check, wiring audit, TUI (`verify.ps1`), at each change set | ran and passed, last at E1: 14,621 engine tests (40 skipped, all from before this work), 586 guards, 419 TUI |
| Two runs of the suite failed on Git Bash tests timing out at 5 s under load | ran and failed, fixed: a stated timeout for the block (`baccda62`, `72bdc38d`) |
| Packages at OSV (`npm run audit:packages`) | ran and passed (no package added) |
| Python lanes (`python -m pytest engine/learning/py engine/training/scripts -q`) | ran and passed, 22 |
| The offline acceptance command | ran and passed: 10 of 10, with a real CPU training |
| The Learning tab on a real page (a standalone server over a scratch home, port 19161) | ran: the view and each control clicked; it found three defects, fixed with tests (no way back from a forced neutral, an approval that could never take effect, a page approval recorded as the terminal's) |
| Deliberate breaks of each rule (`break_check.py`) | ran: every rule caught but four, each named in its row (atomic write, two defenses behind a cleared state, one guard the spool already holds) |
| An independent review of the diff | ran once (12 findings, fixed); not run again on D to F1 |
| Learning off: launch, requests and records unchanged | ran and passed (episode wiring, routing, the night job's authorization, the adapter tests) |
| The blind discovery run against a real model, with its negative control | ran and passed, 2026-12-20, 22:55 to 23:11: `qwen4-uncensored` on b13267, the engine's own server through the apps' key (nothing unloaded), thinking off with the descriptor's words, 2,226 calls in 1,023 s |
| A training run on the served parent, its conversion, residency and a routed call on the card | not run: needs the GPU, the parent's trainable weights and the owner |
| The two-host smoke test | not run: needs the image box |
| Rollback on a live server | not run: no candidate exists; ran in tests against the registry and the stand-in server |

## TRACE, the paper against this implementation

| TRACE step | Here | Measured | Blocked or deviating |
|---|---|---|---|
| Contrast successful and failed trajectories, propose capabilities | `discovery.ts`, analyzer prompt with outcomes only, validated proposals, catalog reconciliation | the local model, shown 40 sequences, proposed both withheld behaviours in its own words; in the control its one invented example id was refused | a synthetic corpus of two simple families: this shows the pipeline and this model can find them, not that it finds what your real work lacks |
| Label NA / PRESENT / LACKING with a fixed dictionary | `labelOne`, `labelPass`: outcome hidden, step references required, identical passes counted once | the local model as labeler: on the sealed rows, 85.7 % on the changed-instruction family's 14 rows and 85.7 % on the other 21; 100 % on the lookup family's 10 and 96.0 % on the other 25; three passes that differed | the same model labels and proposes |
| Select by gap at least 0.20 and failure coverage at least 0.10 | `traceSelection.ts`, exact whole-number comparison, the brief's fixtures | the fixtures exactly; blind run: gap 0.823 (interval 0.706 to 0.937), coverage 0.448, and gap 0.870 (0.737 to 1.000), coverage 0.190; control: gap -0.033 (-0.267 to 0.213), chosen in 0 of 3 passes | local safeguards added (10 and 10 applicable, 3 sessions each side, 2 of 3 passes, grouped interval) |
| Synthesize practice environments | `practice.ts`: two families, data interpreted by fixed code, family validation | 60 seeds of each family validate | no generated environment code by design |
| Train with GRPO | `py/tiny_trainer.py` on a tiny seeded model | the rewarded action from 0.036 to 0.25; 307 of 320 groups flat at that reward rate | not on the served model; peft and trl are not installed and were not installed |
| Compose with learned per-block gates | not built | | the research experiment of section 8 is queued |
| Machines | the main PC alone; CPU jobs end to end about 3 s each | no transfer, no second PC | D3c needs the image box |

## What is active on each machine

Nothing from this branch is active anywhere: it is not merged, and the engine and daemon run `main`. After a merge,
everything stays off until the owner sets `LOCALCODE_LEARNING` (observe or train) and writes
`<CynCo home>/learning/policy.json`; routing needs, on top, an approved version the server holds, checked.

## Owed on hardware or by the owner (never marked done from a fixture)

- Phase A: two real adapters on the served base, `scripts/cynco-adapters.mjs acceptance`.
- A first supervised training run on the served parent: which parent and its trainable weights are the owner's to name
  (the GGUF that serves is not a training parent), and `peft`/`trl` (or Unsloth) are not installed here; installing them is
  the owner's call.
- D3c: the image box as a worker, with the two-host smoke test.

## Commands (copy and run; PowerShell; nothing here starts a model)

```powershell
bun --no-install engine/learning/acceptance.ts
```
```powershell
bun --no-install engine/learning/cli.ts status
```
```powershell
python engine/learning/py/tiny_trainer.py --demo sft
```
```powershell
python engine/learning/py/tiny_trainer.py --demo grpo
```
```powershell
$env:CYNCO_HOME = "$env:TEMP\cynco-learning-scratch"; $env:LOCALCODE_LEARNING = "train"; New-Item -ItemType Directory -Force "$env:CYNCO_HOME\learning" | Out-Null; '{"train":{"recipes":["tiny-sft-cpu","tiny-grpo-cpu"]}}' | Set-Content -Encoding utf8 "$env:CYNCO_HOME\learning\policy.json"; bun --no-install engine/night/run.ts --job learning
```
