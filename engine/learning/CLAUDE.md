# engine/learning

## Purpose
The learning loop of the owner's brief of 2026-12-20 ("Discover missing capabilities and train specialists locally",
TRACE adapted to the owner's two PCs): from recorded decisions and their outcomes to a discovered capability, a practice
environment, a candidate adapter and the evidence for or against it. It is built in the brief's order and is off by
default; nothing here runs in an ordinary turn, starts a model, downloads anything or changes what serves. The return
point, with what is done, what is owed and what is next, is `docs/reviews/2026-12-20-learning-loop.md`.

## Key files
| File | Role |
|---|---|
| `traceSelection.ts` | The TRACE selection arithmetic (paper section 3.4; brief section 7.2): per capability the error on failure and on success, their gap and the failure coverage, counted once per trajectory with `NA` and `UNKNOWN` outside the applicable denominators; the paper's screen in exact whole-number arithmetic (`referenceScreen`) and the local safeguards for small samples (`localScreen`). Pure. |

## Important types & functions
- **`capabilityStats`** (`traceSelection.ts:81`) — counts and rates for one capability over a cohort; the primary view keeps one prespecified attempt per task (`onePerTask`, the first), the raw view every trajectory. A zero denominator is `null`, never zero.
- **`referenceScreen`** (`traceSelection.ts:104`) — the paper's thresholds, gap at least 0.20 and coverage at least 0.10, compared as fractions so a boundary case is exact.
- **`localScreen`** (`traceSelection.ts:173`) — the paper's screen plus the brief's provisional safeguards (`LOCAL_POLICY`): 10 applicable successes and 10 applicable failures, 3 sessions, 2 of 3 labelling passes, and a positive lower bound of a 95 % interval for the gap from a bootstrap that resamples whole sessions (`groupedGapInterval`, seeded). `candidate`, `exploratory` or `not-selected`, with every reason.

## Gotchas
- **A gap is a hypothesis about what to teach, not a measured gain.** A capability that passes `localScreen` is a candidate for a matched intervention on development cases; it earns nothing on its own.
- **Retries are one observation.** The primary estimate keeps the first attempt of each task; the raw view is reported beside it, never instead of it.
- **Too few sessions is said, not computed around.** With fewer sessions than `minGroupsForInterval` there is no interval, and the capability stays exploratory.
- Pinned by `engine/__tests__/learning/traceSelection.test.ts`, which holds the brief's two fixtures (40 failed and 60 passed: 0.60, 0.10, 0.50, 0.30; and the zero-gap comparison) and the boundary cases.
