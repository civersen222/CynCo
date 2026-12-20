# The learning loop: acceptance checklist and return point

The owner's brief of 2026-12-20, "Discover missing capabilities and train specialists locally" (TRACE adapted to the
owner's two PCs), worked on branch `claude/dynamic-lora`. The brief itself is not in the repository (a prompt); this file
is the one place the work is picked up from after a context compaction. When this file and the code disagree, the code
and its tests are right and this file is corrected.

**Rules that hold for all of it (the brief's, condensed):** optional capabilities off by default; no unattended GPU job,
no new weights fetched, nothing deployed or published, the live engine and its model untouched; isolated tests only (real
tiny CPU optimiser tests allowed); never pass a real gate with a fixture; say exactly what evidence is missing.

## Current handoff

- **Current work:** phase B done in tests (F343, F344); next phase C, starting with the TRACE selection arithmetic.
- **Next runnable test:** `npx vitest run engine/__tests__/training`.
- **Live prerequisites (owner):** two real LoRA adapters for the served base; a supervised GPU trial; the image box on.

## Build order and state

| Phase | Deliverable | State | Evidence |
|---|---|---|---|
| A | Request-scoped LoRA switcher and the v1 app contract (Appendix A) | done in tests, `ed646c70`; live owed | `docs/decisions/2026-12-20-per-request-lora.md` |
| B1 | Unrelated tasks never form a preference pair | done in tests | F343; `datasetBuilder.test.ts` 3A block |
| B2 | A dry run, a failed or interrupted run cannot install weights | done in tests | F344; `trainingRun.test.ts` |
| B3 | `train_sft.py`: no content preview, every row validated, loss only on the assistant target after the real tokenizer | queued to phase D (needs a tokenizer in a test) | |
| B4 | Split `convert_and_promote.sh` so conversion writes an inert, validated artifact in a job folder | queued | |
| C | Episode records, the TRACE selection arithmetic, generic discovery (Proof A), the compaction proof (Proof B) | queued | |
| D | Seeded practice environments, tiny real CPU training (SFT, GRPO), per-device admission, evaluation, rollback | queued | |
| E | The 18 operations, scheduling and controls, the next inference-engine slice | queued | |
| F | The owner's views, the acceptance command, the reports of section 12 | queued | |

## Owed on hardware or by the owner (never marked done from a fixture)

- Phase A: two real adapters on the served base, `scripts/cynco-adapters.mjs acceptance`.
