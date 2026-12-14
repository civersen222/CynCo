# The open code-scanning findings, judged (2026-12-14)

Piece 2 of the night-shift design (`docs/decisions/2026-12-14-night-shift-design.md`). GitHub's default code scanning (CodeQL) runs weekly on this public repository. On 2026-12-14 it had 60 findings open, all from its analysis of `main` at `92d2c425`; nothing in CynCo had reported or judged them. Each is judged here from the analysis itself (the data-flow path CodeQL recorded, read from the analysis's SARIF) and the code, and the real ones outside the box's own code are fixed in the same pull request.

## In plain words

- **5 are real.** Three are one flaw in the dashboard page: a project file named `__proto__` made the page write onto every object it holds (it mislabels files until a reload; no script runs). Two are the CI workflow, whose token was allowed more than it needs. All five are fixed.
- **One more, found on the way and fixed:** the engine's own record of a project's files had the same `__proto__` flaw as the page (no alert names it; section "The engine's file index" below).
- **6 are not reachable.** The code does what CodeQL says, but nothing an attacker shapes gets to it: three values the page writes unescaped are numbers or a fixed word the engine itself sends, and three are text clean-ups of search results that are never shown as HTML. All six were changed anyway, where it cost a line: the page writes those values as numbers and a fixed word now, and one of the clean-ups decoded an entity twice, which was a fidelity bug.
- **20 are false positives.** The flagged path does not exist as CodeQL draws it. Nine of them, in the dashboard page, come from one pattern: a function that rendered quoted text swapped the page's escape function for one that escapes nothing, for the length of one synchronous call. CodeQL rightly could not prove the swap harmless, so every place that escapes through that function looked unescaped. The swap is gone, which should close those nine and three of the not-reachable ones.
- **29 are in test code** (tests, fixtures and the repository's own guard scanners). None runs in the engine; they are listed for dismissal.
- **Nothing in the box's own code is real.** Five findings sit in it (`engine/containment.ts`, `engine/tools/shellPaths.ts`, `scripts/cynco-containment-acceptance.mjs`); each is a false positive, so no change to it is proposed.
- **The package check** (`npm audit`) lists 7 vulnerable packages. Six are the test runner and its build tool, which run only for the test suite; one, `ws`, is listed as a dependency but nothing outside the tests loads it. Every one has a fix within the version ranges `package.json` already allows. Nothing was upgraded: that is an install.

The attackers each finding was judged against: a web page open in the owner's browser on this PC; a device on the tailnet, paired or not; a web page, search result or file the model reads; the model itself in an unattended run; text written by strangers that sits in the repository.

How the page is reached, which most of the judgements rest on (`engine/dashboard/server.ts`, `access.ts`, README "Local tokens" and "Phone access"): the page is served on loopback with the inference token in it; every `/api/*` route and the socket need that token or a paired device's; a web page in another origin cannot read the page, the token or any answer (no CORS grant); a device off this PC that has not paired gets the page with no token and can only pair. What reaches the page's `innerHTML` therefore comes from the engine (its socket frames and route answers), and the engine's frames carry what the model wrote, file names, tool output and error text: those are attacker-shaped, so every sink was followed to what feeds it.

## All findings

Lines are those of `main` at `92d2c425`, where GitHub reports them. "Closed by" is the change in this pull request that should make GitHub close the alert; the section after the pull request's own analysis says which it did close.

| # | Rule | File:line | Verdict | Evidence | Done |
|---|---|---|---|---|---|
| 1 | py/redos | `tui/tests/test_except_pass_ratchet.py:10` | test-only | A test's own ratchet pattern over this repository's Python files | Dismiss: used in tests |
| 2 | js/xss | `engine/dashboard/index.html:4873` | not reachable | `risk` written into a class unescaped, but it is `getToolRisk`'s `low`/`medium`/`high` (`engine/tools/approvalGate.ts`); the rest of the path is the escHtml swap | Class picked from the three risks; closed by the swap fix and this |
| 3 | js/xss | `engine/dashboard/index.html:5435` | false positive | Question and options are escaped; the path exists only through the escHtml swap (`index.html:5819`) | Swap removed |
| 4 | js/xss | `engine/dashboard/index.html:5521` | false positive | `escHtml(text)`; the three recorded paths (socket frame, error text, project slug from the address bar) all pass the swap | Swap removed |
| 5 | js/xss | `engine/dashboard/index.html:5529` | false positive | `mdToHtml` escapes before any markup; the path passes the swap | Swap removed |
| 6 | js/xss | `engine/dashboard/index.html:5552` | false positive | Tool name and target escaped; the path passes the swap | Swap removed |
| 7 | js/xss | `engine/dashboard/index.html:5591` | false positive | Path and change type escaped; the path passes the swap | Swap removed |
| 8 | js/xss | `engine/dashboard/index.html:5628` | not reachable | A diff's hunk header numbers unescaped, but `buildDiffHunks` (`engine/bridge/conversationLoop.ts`) makes them as counts; line text is escaped | Written through `Number()` |
| 10 | js/xss | `engine/dashboard/index.html:9885` | not reachable | A citation's `n` and `ordinal` unescaped, but they are a counter and the store's ordinal (`engine/projects/retrieval.ts`); file and heading escaped | Written through `Number()` |
| 11 | js/xss-through-exception | `engine/dashboard/index.html:5521` | false positive | An error message reaches `escHtml(text)`; the path passes the swap | Swap removed |
| 12 | js/xss-through-exception | `engine/dashboard/index.html:5529` | false positive | Same, through `mdToHtml` | Swap removed |
| 14 | js/xss-through-dom | `engine/dashboard/index.html:5521` | false positive | The owner's own typing, escaped; the path passes the swap | Swap removed |
| 15 | js/xss-through-dom | `engine/dashboard/index.html:5529` | false positive | Same, through `mdToHtml` | Swap removed |
| 17 | js/incomplete-multi-character-sanitization | `engine/__tests__/dashboard/genui.test.ts:110` | test-only | A test's own tag strip | Dismiss: used in tests |
| 21 | js/incomplete-multi-character-sanitization | `engine/research/engines/duckduckgo.ts:6` | not reachable | The tag strip is a text clean-up for the model, not a sanitizer: no result title or snippet is rendered as HTML (none in `index.html`; reports are rendered by `mdToHtml`, which escapes) | Left; dismiss: won't fix |
| 22 | js/incomplete-multi-character-sanitization | `engine/research/engines/wikipedia.ts:35` | not reachable | Same, for Wikipedia snippets | Left; dismiss: won't fix |
| 23 | js/incomplete-sanitization | `engine/__tests__/guards/envVarScan.mjs:171` | test-only | A guard scanner; the escaped value is an identifier matched by `[A-Za-z_$][\w$]*`, which holds no backslash | Dismiss: used in tests |
| 24 | js/incomplete-sanitization | `engine/__tests__/guards/packageDocSymbolScan.mjs:72` | test-only | A guard scanner; the escaped value is a symbol name from a package doc | Dismiss: used in tests |
| 26 | js/incomplete-sanitization | `engine/genui/intent.ts:104` | false positive | Escapes the constant `UI_ACTION_PREFIX` (`'[UI action]'`, `engine/genui/actions.ts`) | Dismiss: false positive |
| 27 | js/incomplete-sanitization | `scripts/__tests__/cynco-campaign-verdict.test.mjs:390` | test-only | A test's expected-line pattern from its own constants | Dismiss: used in tests |
| 28 | js/incomplete-sanitization | `scripts/__tests__/cynco-campaign-verdict.test.mjs:390` | test-only | Same | Dismiss: used in tests |
| 29 | js/incomplete-sanitization | `scripts/__tests__/cynco-hindcast-signals.test.mjs:359` | test-only | Same | Dismiss: used in tests |
| 30 | js/incomplete-sanitization | `scripts/codeindex-eval.mjs:226` | false positive | Escapes `|` in a markdown table cell of a local evaluation report; the text is the evaluation's own query set and index results, and a backslash can at worst misalign a cell of that report | Dismiss: false positive |
| 31 | js/incomplete-sanitization | `scripts/codeindex-eval.mjs:226` | false positive | Same | Dismiss: false positive |
| 32 | js/incomplete-sanitization | `scripts/codeindex-eval.mjs:237` | false positive | Same | Dismiss: false positive |
| 33 | js/incomplete-sanitization | `scripts/codeindex-eval.mjs:237` | false positive | Same | Dismiss: false positive |
| 35 | js/double-escaping | `engine/research/engines/duckduckgo.ts:6` | not reachable | `&amp;` was decoded before `&lt;`, so the text `&lt;b&gt;` became `<b>`; plain text for the model, never HTML | `&amp;` decoded last (fidelity fix) |
| 36 | js/bad-tag-filter | `engine/__tests__/dashboard/askCard.test.ts:21` | test-only | A test lifting the page's own scripts | Dismiss: used in tests |
| 37 | js/bad-tag-filter | `engine/__tests__/dashboard/access.test.ts:181` | test-only | Same | Dismiss: used in tests |
| 38 | js/bad-tag-filter | `engine/__tests__/dashboard/markdown.test.ts:22` | test-only | Same | Dismiss: used in tests |
| 39 | js/bad-tag-filter | `engine/__tests__/dashboard/phoneAccess.test.ts:109` | test-only | Same | Dismiss: used in tests |
| 40 | js/bad-tag-filter | `engine/__tests__/dashboard/scopes.test.ts:140` | test-only | Same | Dismiss: used in tests |
| 41 | js/bad-tag-filter | `engine/__tests__/dashboard/projectsView.test.ts:51` | test-only | Same | Dismiss: used in tests |
| 42 | js/bad-tag-filter | `engine/__tests__/dashboard/genui.test.ts:36` | test-only | Same | Dismiss: used in tests |
| 43 | js/bad-tag-filter | `engine/__tests__/dashboard/sessionRoute.test.ts:133` | test-only | Same | Dismiss: used in tests |
| 44 | js/bad-tag-filter | `engine/__tests__/guards/dashboardScriptParses.test.ts:31` | test-only | Same | Dismiss: used in tests |
| 45 | js/prototype-polluting-assignment | `engine/dashboard/index.html:10320` | **real** | A file named `__proto__` in a project's `knowledge/` makes `map[name]` Object.prototype | Fixed: own entries only |
| 46 | js/prototype-polluting-assignment | `engine/dashboard/index.html:10321` | **real** | Same | Fixed |
| 47 | js/prototype-polluting-assignment | `engine/dashboard/index.html:10322` | **real** | Same | Fixed |
| 48 | js/stack-trace-exposure | `engine/dashboard/server.ts:382` | false positive | The four answers carry `e.message` (or `String(e)` of a thrown non-Error), never `e.stack`, and only to a holder of the inference token, which already reads every transcript | Dismiss: false positive |
| 53 | js/redos | `engine/__tests__/guards/emptyCatchScan.mjs:9` | test-only | A guard scanner over this repository's own source | Dismiss: used in tests |
| 54 | js/redos | `engine/__tests__/guards/emptyCatchScan.mjs:9` | test-only | Same | Dismiss: used in tests |
| 56 | actions/missing-workflow-permissions | `.github/workflows/ci.yml:27` | **real** | The `guards` job ran with the repository's default token | Fixed: `permissions: contents: read` |
| 57 | actions/missing-workflow-permissions | `.github/workflows/ci.yml:47` | **real** | The `suite` job, same | Fixed |
| 63 | js/clear-text-logging | `scripts/__tests__/cynco-acceptance-real-denials.test.mjs:349` | test-only | A Windows-only test prints an `icacls` error that holds the account name, into the local test output | Dismiss: used in tests |
| 64 | js/clear-text-logging | `scripts/__tests__/cynco-containment-acceptance.test.mjs:555` | test-only | Same | Dismiss: used in tests |
| 65 | js/biased-cryptographic-random | `engine/__tests__/audit/bypassSites.test.ts:49` | test-only | Random test names; the bias is irrelevant | Dismiss: used in tests |
| 66 | js/biased-cryptographic-random | `engine/__tests__/audit/toolAudit.test.ts:84` | test-only | Same | Dismiss: used in tests |
| 67 | js/regex-injection | `engine/tools/shellPaths.ts:952` | false positive (box) | The pattern is built from a PowerShell function name matched by `[A-Za-z_][\w-]*`, which holds no metacharacter but `-`, and `-` is escaped | No change; dismiss: false positive |
| 68 | js/regex-injection | `engine/tools/shellPaths.ts:4754` | false positive (box) | Built from a `for` loop variable matched by `^%%?[A-Za-z]$`, a single letter once its `%` are stripped | No change; dismiss: false positive |
| 69 | js/shell-command-injection-from-environment | `engine/__tests__/integrity.test.ts:2233` | test-only | A test's temp folder in a command it runs | Dismiss: used in tests |
| 70 | js/shell-command-injection-from-environment | `engine/__tests__/tools/protectedPaths.test.ts:6712` | test-only | Same | Dismiss: used in tests |
| 71 | js/shell-command-injection-from-environment | `engine/__tests__/tools/protectedPaths.test.ts:6762` | test-only | Same | Dismiss: used in tests |
| 72 | js/shell-command-injection-from-environment | `engine/containment.ts:726` | false positive (box) | `toolExec` is the Bash tool's contained exec: running a command is its job, after the path check and the audit. The recorded source is a test's temp folder (`protectedPaths.test.ts:70`) | No change; dismiss: false positive |
| 73 | js/incomplete-sanitization | `engine/__tests__/guards/containmentWiring.test.ts:62` | test-only | A guard counting calls of a fixed list of names | Dismiss: used in tests |
| 74 | js/incomplete-sanitization | `engine/tools/shellPaths.ts:947` | false positive (box) | Same value as #67: a name that can hold no backslash | No change; dismiss: false positive |
| 75 | js/useless-regexp-character-escape | `scripts/cynco-containment-acceptance.mjs:3352` | false positive (box) | `\${env:...}` is in a template literal, where the backslash is what keeps `${` literal; CodeQL linked it to the regex of #67, which is built from a function name only | No change; dismiss: false positive |
| 76 | js/bad-code-sanitization | `engine/__tests__/fixtures/bypassTrees.ts:130` | test-only | A fixture writing attack programs for the containment tests on purpose | Dismiss: used in tests |
| 77 | js/bad-code-sanitization | `engine/__tests__/fixtures/bypassTrees.ts:260` | test-only | Same | Dismiss: used in tests |
| 78 | js/redos | `engine/__tests__/guards/containmentWiring.test.ts:1805` | test-only | A guard's pattern over this repository's own scripts | Dismiss: used in tests |

Counts: real 5 (45, 46, 47, 56, 57); not reachable 6 (2, 8, 10, 21, 22, 35); false positive 20 (3 to 7, 11, 12, 14, 15, 26, 30 to 33, 48, 67, 68, 72, 74, 75); test-only 29.

The test-only verdicts that touch the repository's own scanners (23, 24, 53, 54, 73, 78) assume the repository is the input. A stranger's pull request could carry a file shaped to make one of those patterns slow; the worst it does is slow or time out that pull request's own CI run, on GitHub's runner, and on this PC only when the owner runs the suite on that branch.

## The real ones

### A project file named `__proto__` (alerts 45, 46, 47) — fixed

The dashboard keeps a list of each project's files, keyed by file name, and updates an entry when the engine reports that a file was read. In JavaScript every plain list like that has a few hidden built-in names; `__proto__` is the one that leads to the template every object in the page is made from. A file with exactly that name in a project's `knowledge/` folder made the page write three of its fields (`indexed`, `reason`, `chunks`) onto that template, so every object in the page inherited them, and files named `constructor` or `toString` were taken as already listed and never shown.

Who could do it: the model in a project chat, whose shell and file tools may write inside the project folder (a path inside it is judged safe: `gradeProjectCall`, `engine/projects/binding.ts`; the project tools turn a name into a slug and could not), so also a web page or file that talks the model into it; or anything that drops a file into the folder. The next rescan reports every file of the folder, whatever its name (`rescanProject`, `engine/projects/ingest.ts`). What it could do: make the page show wrong states for files (not indexed, a reason that is not true) until it is reloaded. It runs no script, reads nothing and sends nothing; the values written are the engine's own.

Fixed in `onProjectIngest` (`engine/dashboard/index.html`): an entry is updated only when the list has it as its own. `engine/__tests__/dashboard/pageInjection.test.ts` runs the page's function with `knowledge/__proto__`, `constructor`, `toString` and `hasOwnProperty`; it failed before the change (Object.prototype.indexed was set) and passes after.

### The CI workflow's token (alerts 56, 57) — fixed

The workflow that runs the tests on every pull request had no line saying what its GitHub token may do, so it got the repository's default. If a step of it were ever compromised (an action whose version tag someone moved, a package's install script), that step would hold a token that, depending on the repository's default, may be able to write to the code, the pull requests or the releases. The jobs only need to read the code.

Fixed: `.github/workflows/ci.yml` says `permissions: contents: read` for the whole workflow. The npm cache and the uploaded test output use the runner's own cache and artifact service, not this token. `engine/__tests__/guards/workflowPermissions.test.ts` holds every workflow of the repository to read-only (it failed before, passes after), and this pull request's own checks are the proof the jobs still run.

### The engine's file index, the same flaw (found on the way, not a code-scanning alert) — fixed

The engine keeps each project area's list of files (`knowledge/index.json`, `artifacts/index.json`) the same way the page did: an object keyed by file name. Traced, every reader and writer goes through `readFileIndex` (`engine/projects/layout.ts`): ingestion and its record, removal and the rescan (`engine/projects/ingest.ts`), and the listing, upload, duplicate check, removal and promotion routes (`engine/projects/api.ts`). `tools.ts` and `inbox.ts` only name the file, and `engine/imagegen`'s own `images/index.json` is keyed by `chat#tool#element`, which is never a bare built-in name.

With a file named `__proto__` in `knowledge/`, recording it set the in-memory object's prototype instead, so its record never reached `index.json`, and it could not be listed or removed by the page. A file named `toString` or `constructor` that was never recorded looked recorded: removing an unrecorded `__proto__` through the API answered 200 and went on to remove and commit. No other project or process was touched, and nothing ran: the effect was wrong records and a wrong answer.

Fixed in one place: `readFileIndex` gives back the records in an object with no prototype, which holds any name as an ordinary entry; `index.json` keeps its format. `engine/__tests__/projects/api.test.ts` ingests files named `__proto__`, `constructor` and `toString` through the real rescan, reads `index.json`, lists them through the API, removes each, and checks that no prototype changed and that a built-in name is not a known file before it exists. It failed before the change (an unrecorded `__proto__` was removed with 200) and passes after.

## Changed though not real

- **The escape swap** (`mdToHtmlEscaped`). Rendering a quoted part of a reply replaced the page's `escHtml` with a function that escapes nothing and restored it afterwards. That is safe as long as nothing in the quoted text is decoded before it is "escaped" again, and one thing was: a link's address has its `&amp;` turned back into `&` before it is written, so inside a quote a model that typed `&lt;` in an address got a `<` in the link. The address still could not end its attribute (a character reference never ends a quoted attribute), so no script; but the same words made two different links, and every escape in the page could only be trusted as far as that swap. `mdToHtml` now takes a flag for text that is already escaped; nothing assigns to `escHtml` (`engine/__tests__/dashboard/markdown.test.ts`, failed before, passes after).
- **Values the page wrote as they came** (alerts 2, 8, 10): the approval card's risk class is picked from the three risks, and the diff header and citation numbers go through `Number()` (`pageInjection.test.ts`).
- **DuckDuckGo's entity decoding** (alert 35): `&amp;` is decoded last, so each entity is decoded once (`engine/__tests__/research/engines/duckduckgo.test.ts`).

## The box's own code

Five findings sit in the containment of unattended runs (F242): 67, 68, 72, 74 in `engine/tools/shellPaths.ts` and `engine/containment.ts`, and 75 in `scripts/cynco-containment-acceptance.mjs`. Each was traced; none is real (the table gives the evidence), so **no change to the box's code is proposed**. Two notes for whoever next edits it, as text only:

- `functionParams` in `shellPaths.ts` escapes only `-` in the name it puts into a pattern. That is complete only because the name's pattern (`[A-Za-z_][\w-]*`) admits nothing else. If that pattern is ever widened (PowerShell allows more characters in a function name, such as `.`), the escape must become a full one (`s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')`) in the same change.
- The same holds for the loop variable at `shellPaths.ts:4754`: it is safe because `^%%?[A-Za-z]$` admits one letter.

## To dismiss on GitHub

GitHub's form takes one of "False positive", "Used in tests" or "Won't fix" and a comment. The fixed ones (2 to 8, 10 to 12, 14, 15, 35, 45 to 47, 56, 57) should close by themselves when this pull request reaches `main` and the next analysis runs; dismiss only what is left open of these:

- **Used in tests** (29): 1, 17, 23, 24, 27, 28, 29, 36, 37, 38, 39, 40, 41, 42, 43, 44, 53, 54, 63, 64, 65, 66, 69, 70, 71, 73, 76, 77, 78. Comment: "Test or guard code; not loaded by the engine. Judged in docs/reviews/2026-12-14-code-scanning-triage.md."
- **False positive** (11): 26 ("escapes a constant"), 30, 31, 32, 33 ("markdown cell escape in a local evaluation report"), 48 ("message only, never the stack, and only to an inference-token holder"), 67 and 74 ("name matched by [A-Za-z_][\w-]*"), 68 ("a single letter"), 72 ("the Bash tool's exec; source is a test temp folder"), 75 ("the escape keeps ${ literal in a template literal").
- **Won't fix** (2): 21, 22 ("text clean-up for the model, never rendered as HTML").

## What the package check said

`npm audit --package-lock-only` on 2026-12-14 (it reads `package-lock.json` and asks the npm registry about these public packages; nothing was installed): 7 vulnerable packages, 5 rated high and 2 moderate, none critical. All have a fix within the ranges `package.json` already allows, so `npm update <package>` (or `npm audit fix`, without `--force`) would change `package-lock.json` only. None was upgraded: an upgrade is an install and is the owner's.

| Package (locked) | Kind | What the advisories say | Fixed in | Who it touches |
|---|---|---|---|---|
| `ws` 8.20.0 | dependency | Uninitialized memory disclosure; two memory-exhaustion denials of service (GHSA-58qx-3vcg-4xpx, GHSA-96hv-2xvq-fx4p, GHSA-37g9-w4hg-h9qr) | 8.23.0 (8.23.2 is current) | Listed as a dependency, but nothing outside the tests loads it: the engine's sockets are Bun's own. Tests only, in practice; anyone installing the package gets it. |
| `vitest` 4.1.5, `@vitest/mocker` 4.1.5 | dev | Arbitrary file read and code injection through the mocker's dev server (GHSA-82fw-gwwq-j7x9, GHSA-qxg6-89mg-rqv8) | 4.1.12 | The test runner, during a test run only |
| `vite` 8.0.10 | dev (through vitest) | `server.fs` bypasses, cross-origin script through custom middleware, `launch-editor` flaws on Windows (seven advisories) | after 8.1.5 | Only while a vite dev server runs; the suite uses vite to transform, not to serve |
| `postcss` 8.5.13 | dev (through vite) | A `sourceMappingURL` in a style sheet can read a `.map` file elsewhere (GHSA-fxqj-rqcc-2cmp, GHSA-r28c-9q8g-f849) | after 8.5.22 | Test tooling |
| `nanoid` 3.3.12 | dev (through postcss) | A custom generator can loop for ever on size 0 or a negative size | 3.3.18 | Test tooling |
| `source-map-js` 1.2.1 | dev (through postcss) | A crafted source map can block the event loop | 1.2.2 | Test tooling |

In plain words: nothing the engine runs for the owner is affected; the test tooling is, and an update within the allowed ranges fixes it. The one choice worth the owner's eye is `ws`: moving it to `devDependencies` would say what it is, and updating it to 8.23 removes the advisories either way.

**The TUI's Python packages** (`tui/pyproject.toml`: textual, websockets, pyyaml, rich, httpx, and pytest and textual-dev for development) are pinned only by ranges and have no lock file, so what is checked is whatever is installed. Neither `pip-audit` nor `safety` is installed on this PC, and installing one is an install, so they were not checked. `pip-audit` (PyPA) against the TUI's environment would be the check; GitHub's own alerts for vulnerable packages, which would cover both lock files, are off for this repository (a repository setting, the owner's).

## This pull request's own analysis

Pull request 310, commit `95e6e3a4`: all three CodeQL analyses (actions, JavaScript/TypeScript, Python) passed with **0 results**, and the guard lane and the full suite passed on Linux.

What that confirms and what it does not. GitHub runs a pull request's CodeQL only over the lines the pull request changes (the analysis carries the `pr-diff-range` extension). So 0 results says that no finding is left, and none is new, on any changed line: the workflow's jobs (56, 57), the risk class (2), the hunk header (8), the citation numbers (10), the own-entry lookup that guards 45 to 47, the blockquote call and `mdToHtml`'s escape (the swap behind 3 to 7, 11, 12, 14, 15) and DuckDuckGo's decoding (35). It does **not** record any of the 60 alerts as fixed: their instances on `refs/pull/310/head` are not listed at all, and most of the XSS sinks (`innerHTML = ...` at 5435, 5521, 5529, 5552, 5591) and the three assignments of 45 to 47 sit on lines this pull request does not touch, which the diff-range analysis does not look at. Which alerts close is therefore known only after the merge, when the weekly analysis of `main` (or one started from the Security tab) runs over the whole file. Expected to close: 2 to 8, 10 to 12, 14, 15, 35, 45 to 47, 56, 57. If any of the XSS family stays open, it is because CodeQL still cannot see that `escHtml` sanitizes, and it is then a false positive to dismiss with the reason in the table.
