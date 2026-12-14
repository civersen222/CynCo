# engine/night

## Purpose

The night shift: what CynCo does while nobody uses the PC (the owner, 2026-12-14: "a check-in kind of thing at night when nothing is happening"). The gate decides when a night job may run and ends it when the PC stops being quiet; the jobs read and report through the dashboard's Notices tab (`engine/notices.ts`). The first and so far only job is the security watch (System 3*, the audit channel): what listens on this PC, what starts with it, CynCo's own doors, Windows' own protection and the repository's packages, compared each night with what the owner has taken as normal. Design shared by the night jobs: `docs/decisions/2026-12-14-night-shift-design.md`; this package's record, with the six questions, what leaves the PC and what it costs: `docs/decisions/2026-12-14-night-gate-and-security-watch.md`.

Switch: `LOCALCODE_NIGHT_SHIFT` in the daemon's environment, read in one place (`nightShiftMode`, `shift.ts:34`): `on` (default), `offline` (the jobs run and nothing leaves the PC: the package look-up is left out and said as not read), `off`. Nothing depends on it: with the shift off or dead, everything else runs the same.

## Key files

| File | What |
|---|---|
| `gate.ts` | The window (`inWindow`, `gate.ts:32`), the night a moment belongs to (`nightOf`), the decision over readings (`quietVerdict`, `gate.ts:64`, pure), the processor meter (`CpuMeter`, `gate.ts:96`), the readers on this PC (`liveReaders`, `gate.ts:125`: the box reporter's `readIdleSeconds`, `readEngine` + `readInferenceToken`, `readBusyClaim`, `openBaselines`, the daemon's `activity` count) and `readQuiet` (`gate.ts:148`). |
| `shift.ts` | The daemon's hook `nightShift` (`shift.ts:207`), the state file (`loadShiftState`, `shift.ts:62`; `saveShiftState`), `isDue` (`shift.ts:90`), the three-nights notice (`missedNotice`, `shift.ts:103`) and `runJobProcess` (`shift.ts:144`): the job's process, its tree owned through `ownedExec`, below normal priority, cut when quiet ends. |
| `jobs.ts` | The job table `NIGHT_JOBS` (`jobs.ts:23`: id, period, cap, cores) and `runNamedJob` (`jobs.ts:31`), what the job's process runs. |
| `run.ts` | The command line: `--status`, `--job <id> [--print]`; the daemon starts `--job <id>` as the job's process. |
| `security/windowsReadings.ts` | The one batched PowerShell that reads Windows (`batchScript`, `engine/night/security/windowsReadings.ts:184`; `runBatch`, `engine/night/security/windowsReadings.ts:192`) and its parsers (`parseBatch`, `engine/night/security/windowsReadings.ts:261`; `parseTailscaleStatus`, `parseServeStatus`). |
| `security/firewall.ts` | The firewall reader's parts of the batch (`FIREWALL_PARTS`), which rules apply to a listener (`rulesFor`, `engine/night/security/firewall.ts:133`), the phrase beside each program (`firewallPhrase`, `engine/night/security/firewall.ts:193`), what it means (`PHRASE_MEANS`) and a rule's line on later nights (`ruleLine`). |
| `security/packages.ts` | The lock files' packages (`npmPackages`, `pythonPackages`) asked of OSV (`knownHoles`, `engine/night/security/packages.ts:113`; `readPackages`, `engine/night/security/packages.ts:136`). |
| `security/model.ts` | Items and their keys (`itemsOf`, `engine/night/security/model.ts:76`), the comparison (`changesFrom`, `engine/night/security/model.ts:125`; `acceptChanges`), what is wrong whatever the baseline (`problemsOf`, `engine/night/security/model.ts:156`), what was not read, and the words (`firstLookNotice`, `changesNotice`). Pure. |
| `security/watch.ts` | One run (`runSecurityWatch`, `engine/night/security/watch.ts:153`), its state file, the readers of CynCo's own doors (`readDevices`, `engine/night/security/watch.ts:71`; the latch through `haltState`, the models record through `checkModelsRecord`) and `readThisPc` (`engine/night/security/watch.ts:106`). |

## Important types & functions

- **`quietVerdict`** (`gate.ts:64`) — quiet only when every reading says so; a reading that cannot be taken (null) is not quiet. While a job runs its own cores are allowed for on top of `QUIET_CPU_PCT`.
- **`nightShift`** (`shift.ts:207`) — the hook: switch, three-nights notice, the due job, a minute of processor measurement, the verdict, the run, the record. Never throws; one `[night]` line in the daemon's log for what it did.
- **`runJobProcess`** (`shift.ts:144`) — the job's process with its tree owned from the start; looks at quiet every `LOOK_MS`; ends `done`, `failed`, `cut` or `timed-out`, with the job's last line of output.
- **`runSecurityWatch`** (`engine/night/security/watch.ts:153`) — first look, or the answers applied, the changes, the problems, one notice or none.

## Data flow

Daemon `housekeep()` (hourly) → `nightShift` → `sayMissed` for each job → due job inside the window? → `CpuMeter` over a minute → `readQuiet` → `quietVerdict` → `runJobProcess(bun --no-install engine/night/run.ts --job security-watch)` with `stillQuiet` every 5 s → the record in `<home>/night/shift.json`.

The job's process: `runNamedJob` → `readThisPc` (one PowerShell, the token file, the guard folder, the models record, OSV) → `runSecurityWatch` → `<home>/night/security-watch.json` and at most one notice in `<home>/notices/`.

## Gotchas

- **Reads and reports.** Nothing in the package stops a process, closes a port, removes a task, revokes a device or changes a setting, and nothing needs administrator rights. The batch script is checked by a test for any command that changes something. A reading that fails is a line under "Not read tonight" in the notice, never left out; a kind that was not read is not compared, so a failed reading never reads as everything gone.
- **The only request that leaves the PC** is the OSV look-up (`packages.ts`): public package names and versions of a public repository, User-Agent `security-watch`, no token. A summary is asked only for a hole that is new tonight (the ids already in `normal` are handed to the reader), so a quiet night is one request; a hole's item line therefore names the hole and not its summary. A failure is one `[security-watch]` log line and a `not read`. Reading the repository's code-scanning findings from GitHub would need a token and is not built.
- **The firewall phrase is read, not tested.** It says whether an enabled allow rule that names the listener's program or port exists on a profile in use and from where, a block rule, or no rule and the default; it does not weigh service or app-package rules, interfaces, edge traversal or a domain's policy, and the notice says so in one sentence. To an account without administrator rights the CIM address filters are denied: the policy object (`HNetCfg.FwPolicy2`) is what gives the remote addresses, and `Get-NetFirewallRule` the app packages (by group or display name). The decision record's section "The firewall reader" holds the details and the cost.
- **Noise control is in the keys.** A listener on a port of Windows' dynamic range (49152 and up) is keyed `dynamic`, a per-user service without its sign-in suffix, an address by its network class (loopback, every network, the tailnet, the local network), never the address itself. A listener or a tailnet peer that went away is not a change; a task, a Run entry, a service, an account, an administrator, a device, a share or a served route that went away is.
- **The owner's answer is the teachback.** "That was me, or I know about it" takes exactly the changes the answered words named into `normal` at the next run (`asked` in the state). "I don't know this: keep warning me" keeps them in every notice, marked, until they go away. A first look answered No is thrown away and taken again the next night. A problem (protection off, the token file open to others, the desk port served on the tailnet, F209) is said every night it is there, whatever was answered.
- **One open notice.** A later night renews the open notice in place (`postNotice`: the same id); a night with nothing changed and nothing wrong withdraws it. The first look's notice is separate (`security-watch-first-<date>`).
- **A check that stops is said.** Three days without a finished run of a nightly job leave one notice naming what held it each night (`held` in the state: the gate's reasons), or that no night was recorded at all; it is withdrawn after the next finished run.
- **The processor reading.** `os.cpus()` summed over all cores; a minute is measured before a start. Off Windows or in a reader that cannot answer, the gate stays shut: no reading, no start.
- **The engine read is the one in the phone engine's seat** (bridge port `LOCALCODE_WS_PORT`, default 9160, dashboard + 1). A second engine elsewhere is covered only by the processor and the input readings. Dispatched missions are covered by their open integrity baseline.
- **The job's environment** is the daemon's without its ntfy credentials (`withoutPhoneCredentials`, shared with the daemon's one-shots): a night job reports through a notice, never to the phone.
- **No model.** The card check and the 60-minute model budget of the design are the next job's to add; no job here loads the model.
- **Packaged-app hazard.** A process inside a packaged app may see a private copy of `HKCU` and `%APPDATA%`; the daemon runs outside one and reads the real ones. The tests read none of this PC.
- Pinned by `engine/__tests__/night/shift.test.ts` (the gate, the state, the switch, the hook in `daemon/main.ts`, a real tree cut), `securityReadings.test.ts` (parsers, OSV) and `securityWatch.test.ts` (the model, the words, answers across nights).
