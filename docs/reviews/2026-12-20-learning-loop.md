# The learning loop: acceptance checklist and return point

The owner's brief of 2026-12-20, "Discover missing capabilities and train specialists locally" (TRACE adapted to the
owner's two PCs), worked on branch `claude/dynamic-lora`. The brief itself is not in the repository (a prompt); this file
is the one place the work is picked up from after a context compaction. When this file and the code disagree, the code
and its tests are right and this file is corrected.

**Rules that hold for all of it (the brief's, condensed):** optional capabilities off by default; no unattended GPU job,
no new weights fetched, nothing deployed or published, the live engine and its model untouched; isolated tests only (real
tiny CPU optimiser tests allowed); never pass a real gate with a fixture; say exactly what evidence is missing.

## Current handoff

- **Current work:** phase C done in tests (C1 to C4) and the review's twelve findings fixed; phase D: D1 (tiny CPU trainer) and D2 (practice environments) done in tests. D3 (job envelope, admission, spool, executor) done in tests and run for real on the CPU. D3b (the learning night job) done and run for real. D4 (comparison and the candidate registry) done in tests. E1 (approved candidate to routed compaction) done in tests. Next: the owner's controls and view (F: a Learning tab, approve/hold/disable/rollback, the acceptance command), then the remaining operations; D3c (the image box as a worker) needs the second PC; a real candidate needs a training run on the served parent with the owner.
- **Next runnable tests:** `npx vitest run engine/__tests__/learning engine/__tests__/training` and `python -m pytest engine/learning/py -q`.
- **Live prerequisites (owner):** two real LoRA adapters for the served base; a supervised GPU trial; the image box on.

## Build order and state

| Phase | Deliverable | State | Evidence |
|---|---|---|---|
| A | Request-scoped LoRA switcher and the v1 app contract (Appendix A) | done in tests, `ed646c70`; live owed | `docs/decisions/2026-12-20-per-request-lora.md` |
| B1 | Unrelated tasks never form a preference pair | done in tests | F343; `datasetBuilder.test.ts` 3A block |
| B2 | A dry run, a failed or interrupted run cannot install weights | done in tests | F344; `trainingRun.test.ts` |
| B3 | `train_sft.py`: no content preview, every row validated, loss only on the assistant target after the real tokenizer | queued to phase D (needs a tokenizer in a test) | |
| B4 | Split `convert_and_promote.sh` so conversion writes an inert, validated artifact in a job folder | queued | |
| C1 | The TRACE selection arithmetic (7.2) | done in tests, `20900e99` | `traceSelection.test.ts`: the brief's two fixtures, boundaries, retries, safeguards |
| C2 | Decision episodes at the task boundary, off by default, owner-scoped (6) | done in tests | `episodes.test.ts`, `episodeWiring.test.ts` (real loop) |
| C3 | Discovery (7.1) with Proof A in scripted mode and its controls | done in tests | `proofA.test.ts` (15), `blindRun.test.ts` (4); 16 of 16 deliberate breaks caught |
| C3b | Proof A's model-backed blind run | command built; run owed | `engine/learning/blindRun.ts`; needs a model server the owner names |
| R | The independent review of B and C1 to C3 (12 findings, 10 confirmed by running or reading) | fixed with tests | F343 and F344 extended; `engine/learning/CLAUDE.md`, the review paragraph |
| C4 | Proof B: a correction survives compaction (offline, through the real loop and compaction) | done in tests | `proofB.test.ts` (6); 6 of 6 deliberate breaks caught; the later chain (job to rollback) is D and E |
| D2 | Seeded practice environments, two families, one interpreter, an independent scorer, family validation | done in tests | `practice.test.ts` (14); 8 of 8 deliberate breaks caught |
| D3 | The job envelope, admission, the spool between executors, the executor | done in tests | `jobs.test.ts` (13); 12 of 12 breaks caught; ran for real: two CPU jobs end to end (spool, admission, owned child, acceptance), about 3 s each |
| D3b | The learning night job on the existing gate: standing authorization by recipe, memory and disk read now, one notice | done in tests and run for real | `learningNight.test.ts` (7); 7 of 8 breaks caught (the eighth is the spool's schema check); `night/run.ts --job learning` ran both CPU recipes against a scratch home in 6.3 s |
| D4 | Matched comparison (pass, reject, keep-simpler, scoped, insufficient) and the candidate registry with rollback | done in tests | `evaluation.test.ts` (17); 14 of 15 breaks caught (the 15th, the write's atomicity, needs a crash mid-write: pinned by reading) |
| E1 | From an approved candidate to a routed compaction: residency on the server's check, routing only with learning on, the episode records the route | done in tests | `route.test.ts` (10), `adapterDispatch.test.ts` (+2 on the stand-in server); 7 of 8 breaks caught (the eighth is defense behind the cleared check) |
| D3c | The image box as a worker (pull-based, its own readers: its picture queue, its card) and the two-host smoke test | queued; needs the image box | |
| D1 | Tiny real CPU training: LoRA SFT and GRPO in PyTorch alone | done in tests | `engine/learning/py/test_tiny_trainer.py` (12), `python -m pytest engine/learning/py -q` |
| D | Seeded practice environments, tiny real CPU training (SFT, GRPO), per-device admission, evaluation, rollback | queued | |
| E | The 18 operations, scheduling and controls, the next inference-engine slice | queued | |
| F | The owner's views, the acceptance command, the reports of section 12 | queued | |

## Owed on hardware or by the owner (never marked done from a fixture)

- Phase A: two real adapters on the served base, `scripts/cynco-adapters.mjs acceptance`.
- C3b: the blind run of Proof A against a real local model, with the GPU free and the owner's word: `bun --no-install engine/learning/blindRun.ts --base-url http://127.0.0.1:<port>/v1 --model <name> --key-file <path> --no-think` (a scratch llama-server or the apps route is the owner's choice). It writes `blind-run.json`; a miss is reported as a miss.
