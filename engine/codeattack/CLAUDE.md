# engine/codeattack

## Purpose
The code attack, piece 3 of the night shift (`docs/decisions/2026-12-14-night-shift-design.md`): the local model looks at the commits that reached `main` since the last attack, in a throwaway clone, as an attacker, and claims flaws, each with one test file; the harness, not the model, runs each test inside the box of unattended runs and posts one notice saying what was shown. A command run by hand: `bun --no-install engine/codeattack/run.ts [--plan]`. Nothing else starts it (no daemon trigger, no night gate, no variable). What it can and cannot do, what "shown" proves, the owner's decisions and the steps of the supervised first run: `docs/decisions/2026-12-14-code-attack.md`.

## Key files
| File | Role |
|---|---|
| `run.ts` | The command. `--plan` prints the target and every refusal the box would give now (`planText`) and starts no run; otherwise installs the kill-on-close job, turns Ctrl+C into a Stop, and calls `runAttack` with the live probe, the one-shot model and the live integrity pair. Exit 0 done or nothing to do, 1 stopped, 2 refused or a bad command line. |
| `attack.ts` | The run in order: `boxRefusals` over a `BoxProbe` (the daemon's refusals in the daemon's order, then Windows and Bun for the launcher, unprotected volumes, Node and the packages for the tests, a busy card), the target, the work folder, the clone, the model as a `TaskRunner` one-shot (`oneShotModel`) with its own integrity pair under its child's run id, the clone listed again, the claims taken and proved in a `grader` sandbox with its own pair under that sandbox's run id, then remove, notice, record. |
| `target.ts` | `planTarget`: the range `<base>..<pinned>` of the checkout's own `main` (the last attack's commit, or the last commit older than seven days), the files a vitest test can reach with their changed line ranges, taken where an attacker's input arrives first (`ATTACK_ORDER`) and then by size, capped (`TARGET_LIMITS`), and what is left out with why. The dashboard page's parts (`engine/dashboard/page/`) are left out: they are a browser's script in pieces, `.js` files since 2026-12-30 and one `.html` file before, which was never a target; whether the page's script should be one is the owner's to decide (`docs/NOW.md`). `readLastAttack` / `recordAttack`: `<CynCo home>/night/codeattack.json`. Harness git only, read only. |
| `workspace.ts` | The work folder `<temp>/codeattack-<run id>/` (clone `repo/`, packages copy `node_modules/`, `harness/`, `task/`, `state/`), `copyPackages` (no `.bin` folders, which are links off Windows and which the harness does not use; any other link in the packages refuses), `snapshotTree` / `diffTrees` (what the model changed, with hashes), `removeWorkFolder` (never enters a link). |
| `claims.ts` | `attackPrompt` (the task's two texts), `takeClaims` (the model's `claims.json`, strict: harness ids, real paths inside the clone or dropped, capped, every string one bounded line), `screenTest` (an import outside `ALLOWED_IMPORTS` or a name that reaches a program, a native module, the loader or links: not run). |
| `prove.ts` | `proveClaims`: one test at a time through `toolExec` (the launcher on Windows), recorded by the audit first (src `gate`), owned by `ownedExec` and its cap; `testCommand` (Node under `--permission`, vitest from the copied packages, forks with the same permissions, a JSON report); `shimSource` (the network, DNS, UDP, links and SQLite closed; two vite calls answered instead of thrown); `classify`. |
| `notice.ts` | `attackNotice`: shown first with the test's text, then claimed-and-not-shown one line each, then what was not taken and what was left out. Null when there is nothing to say. |

## Important types & functions
- **`runAttack`** (`attack.ts:263`) — the whole run; never throws for a refusal. Every step after the work folder is made runs in one try whose finally settles the baseline and removes the folder.
- **`boxRefusals`** (`attack.ts:104`) and **`liveProbe`** (`attack.ts:75`) — every reason now, in order; any one and nothing is made.
- **`oneShotModel`** (`attack.ts:183`) — the model phase: a `TaskRunner` with `ATTACK_TOOLS` (`attack.ts:55`), `ATTACK_LIMITS` (`attack.ts:49`), a `daemon-task` sandbox with no low label on the clone, the latch and a Stop polled every 2 s; sets `LOCALCODE_RUN_STATE_DIR` and `LOCALCODE_MAX_ITERATIONS` for its child and puts them back.
- **`planTarget`** (`target.ts:140`), **`TARGET_LIMITS`** (`target.ts:24`), **`ATTACK_ORDER`** (`target.ts:52`), **`attackRankOf`** (`target.ts:63`).
- **`takeClaims`** (`claims.ts:84`), **`screenTest`** (`claims.ts:151`), **`CLAIM_LIMITS`** (`claims.ts:22`), **`CLAIMS_DIR`** (`claims.ts:20`).
- **`proveClaims`** (`prove.ts:237`), **`classify`** (`prove.ts:195`), **`testCommand`** (`prove.ts:177`), **`shimSource`** (`prove.ts:56`).
- **`attackNotice`** (`notice.ts:44`), **`removeWorkFolder`** (`workspace.ts:111`).

## Data flow
1. `boxRefusals` → `planTarget` (no file to attack: record the commit, start nothing).
2. `makeWorkFolder` → `cloneAt` (`git clone --no-hardlinks --no-checkout`, then a detached checkout of the pinned commit, harness git) → `copyPackages` → `snapshotTree(repo)`.
3. `TaskRunner.run`: the integrity baseline of the child's run id (`baselineInChild`), then `engine/main.ts --run-task` adopts the `daemon-task` sandbox, `runGovernedLoop` with the four tools; the model writes `claims.json` and `claim-<n>.test.ts` in `CLAIMS_DIR`.
4. `diffTrees`: a changed or removed entry, a link or anything in `.git` stops the run; an added file outside the claims folder (or beside the list and the tests in it) is removed and named.
5. `takeClaims` → `establishContainment({ kind: 'grader', labelCwd: false })` → the tests' baseline under that run id → `writeShim` → `proveClaims` → `settleRun` → release.
6. Finally: `removeWorkFolder`; then `postNotice` and, for a run that was not stopped, `recordAttack`.

## Switched on by
Nothing: the command is run by hand. Absent, nothing else changes. It depends on the box's folders (`LOCALCODE_SANDBOX_ROOT`, `LOCALCODE_GUARD_DIR`, `LOCALCODE_AUDIT_DIR` and their defaults), the models record, Node.js on PATH and the checkout's installed packages; each missing one is a refusal by name.

## Gotchas
- Never changes the box's code (`engine/containment.ts`, `engine/integrity.ts`, `engine/lowIntegrityLauncher.ts`, `engine/harnessGit.ts`, `engine/audit/**`, `engine/tools/**`): its acceptance was run by hand with live fire. Node's permission model and the shim are this package's own layer on top.
- Under vitest's Node the launcher cannot run, so `codeattack.test.ts` switches `lowil` off for its test context; the kernel layer is exercised by `codeattackBox.test.ts` under Bun (`boxFixture.ts`), Windows only.
- vite asks `exec('net use')` and `existsSync` above the clone; under `--permission` both throw, so the shim answers them as an error and as "no". `--configLoader=runner` keeps vite from writing its bundled config into the packages folder, which a test may not write.
- vitest drops `--permission` for its worker threads, so the tests run in forks, each given the permissions again through `--execArgv`; the vitest process itself needs `--allow-child-process` and `--allow-addons` (its bundler is native) and runs only the pinned commit's own configuration.
- The child's presence tripwire reads `<guard>/manifests/<its run id>.before.json` and refuses to boot without it: the model's baseline must be under the run id `TaskRunner` mints (its `integrity` option), never one of the attack's own. `codeattackChild.test.ts` starts the real child to hold this.
- A path-check refusal of the model's Write does not end the one-shot; the clone listing after the run is what decides what is used.
- The tests clear an outer vitest's `VITEST*` variables around a run, so the inner vitest never reads the outer one's worker settings (a run by hand has none).
