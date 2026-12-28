# engine/backup

## Purpose

The nightly backup (the owner, 2026-12-28): every night a program of its own mirrors the folders the owner named to a share, and will not copy a disaster. It only copies: it writes under the target, under `<CynCo home>/backup/` and, for its questions, in the notices folder; nothing on the PC is deleted, moved or changed. It needs neither the engine nor the daemon. Why it is built this way, what the owner decided and what it does not cover: `docs/decisions/2026-12-28-nightly-backup.md`.

Switched on by two things, both by hand: the settings file `<CynCo home>/backup/config.json` (never in this repository: it names the owner's folders and the share) and the Task Scheduler task `CynCo nightly backup` (`scripts/cynco-backup-task.ps1 register`, from the main checkout; every day at 03:00, no window, F350). With no settings file every part is silent: the program exits 2 with one line, the dashboard has no line, the daemon posts nothing. There is no `LOCALCODE_*` variable. Nothing depends on it; `scripts\cynco-backup-task.ps1 unregister` removes the task and nothing else.

By hand: `bun --no-install engine/backup/run.ts --plan` says what a night would do, and copies and writes nothing. `--accept <name>` takes a source as it is though it shrank (for an empty one: that is right). Exit codes: 0 a good night, or a backup is already running; 1 something was not copied; 2 a command line or settings that cannot be used.

## Key files

| File | What |
|---|---|
| `plan.ts` | Pure: the settings read and checked (`parseConfig`, `plan.ts:96`: four kinds of source, full paths only, folder names without separators or wildcards), a job per folder (`jobFor`, `plan.ts:136`), the refusal of a target inside a source (`overlapFault`, `plan.ts:160`), robocopy's arguments and exit code (`robocopyArgs`, `plan.ts:171`; `robocopyOutcome`, `plan.ts:186`), its summary (`filesChanged`, `plan.ts:205`; `filesFailed`, `plan.ts:211`), and the rule (`mirrorVerdict`, `plan.ts:231`). |
| `walk.ts` | `countFiles` (`walk.ts:23`): a source's files tonight, entering no link, with how many lie in a `.git` folder and how many folders could not be listed. `expandSources` (`walk.ts:88`): tonight's jobs, found each night, so a new project or repository is covered from its first night. |
| `databases.ts` | `stageDatabases` (`databases.ts:45`): each live SQLite file written whole by `VACUUM INTO` beside its last good copy and moved over it. |
| `copy.ts` | `mirror` (`copy.ts:51`): the package's one process start, robocopy, its tree owned and capped (`MIRROR_CAP_MS`, `copy.ts:18`), its report in a file. |
| `status.ts` | The status file (`BackupStatus`, `status.ts:16`; `readStatus`, `status.ts:56`; `writeStatus`, `status.ts:76`) and every sentence made from it: `summaryLine` (`status.ts:105`), `sourceLine` (`status.ts:130`), `dashboardLine` (`status.ts:145`). None holds a path or the share's name. |
| `run.ts` | One night: `runBackup` (`run.ts:298`), with the lock (`takeLock`, `run.ts:104`), the target check (`targetFault`, `run.ts:74`), what tonight does with a source (`decide`, `run.ts:90`) and the questions (`settleQuestions`, `run.ts:257`). Also the command line. |
| `overdue.ts` | The daemon's hourly look: `overdueVerdict` (`overdue.ts:30`, pure) and `backupCheck` (`overdue.ts:120`): one notice while there is trouble, one phone page a day after three nights. |

Outside the package: `scripts/cynco-backup-task.ps1` and `scripts/backup-nightly.cmd` (the task and its launcher; the log is `backup.log` in the CynCo home, rotated at each start), one call in `housekeep` (`engine/daemon/main.ts`), and the optional `backup` field of the Windows tab's view (`engine/dashboard/windowsApi.ts`).

## The settings file

`{ "target": "\\\\nas\\backup", "marker": ".cynco-backup-target", "minFreeGB": 50, "sources": [...] }`. A source has a `name` (lower-case letters, digits, hyphens; it is the folder's name under the target) and exactly one of:

- `"path": "C:\\data\\projects"`: one folder.
- `"each": "C:\\data\\notes\\*\\memory"`: one job for every folder that matches; exactly one `*`, a whole folder name. Jobs are named `<name>/<the folder that matched>`.
- `"reposUnder": "C:\\data\\code"`, with an optional `"skip": [...]`: one job for every folder directly under it that holds a `.git`.
- `"databases": ["C:\\data\\app\\app.db"]`: live SQLite files, saved whole first. Two files of one source may not share a file name.

`excludeDirs` are folder names left out at any depth; `excludeFiles` may use wildcards. `DEFAULT_EXCLUDED_DIRS` (`plan.ts:19`) is always left out: package and cache folders, CynCo's undo stores, and the backup's own work folder.

## How a night goes

1. The settings are read (`parseConfig`); a file that cannot be used ends the program with 2 and leaves the status as it was.
2. The lock `<CynCo home>/backup/running.lock` is taken. A live one ends this run with 0; one whose process is gone, or that is twelve hours old, is replaced.
3. The owner's answers on the Notices tab are read: a yes makes that source accepted for tonight.
4. The target is checked: its marker file must be there, and it must have `minFreeGB` free. Otherwise nothing is copied and every source says why.
5. Each source is counted and judged (`decide`), and only then mirrored. Databases are saved to `<CynCo home>/backup/.cynco-backup-work/staging/<name>` first and that folder is mirrored.
6. The status is written, however the night ended, and the questions are settled.

A source ends as `copied`; `empty` (it holds no file and held under twenty at its last good copy: nothing is copied, and that is fine); `skipped` (`missing`, `empty` after twenty or more, `shrank`: under half of its last good copy; the copy at the target is left as it was); or `failed` (robocopy's own failure, a folder that could not be listed, a database that could not be saved, a target that cannot be used). The night is good only when every source is `copied` or `empty` and nothing else went wrong (`problems`).

## The owner's side

- **The dashboard's Windows tab** shows `dashboardLine`: the last good night, or since when there is none. A good night over `STALE_AFTER_MS` (`status.ts:138`, 36 hours) old no longer reads as good, so a task that stopped running does not read as a backup that works.
- **A notice** (`backup-trouble-<day of the last good backup>`) while the settings cannot be used, the record cannot be read, the last night was not good, or the last good backup is over 36 hours old. It is renewed with each night's words and taken back when a backup has finished again. Once the owner has marked it seen, the next one comes on a later day.
- **A phone page**, `CynCo: no complete backup for three nights`, once a day after 72 hours, recorded in the daemon's `daemon-paged.json` under `backup-overdue` only when the server took it.
- **A question** (`backup-smaller-...`) for a source that shrank or was emptied, posted by the runner. Yes: the next night that can copy it does, once, and only if the folder still holds at least half of what the question showed (a yes to a smaller folder is not a yes to an empty one). No: the copy is left alone and the question is asked again the next night. A question whose matter has ended is taken back. The status keeps which question belongs to which source (`asked`).

## Gotchas

- **A mirror repeats a deletion.** Nothing may call `mirror` for a source `mirrorVerdict` did not pass; an empty source is never mirrored, accepted or not. Pinned by "a disaster is not copied" in `engine/__tests__/backup/run.test.ts`.
- **The count leaves out `.git`.** git packs its own store into a few files by itself, which would read as a repository that lost its files. `goodFiles`, a source's `files` and the numbers in a question are all the files outside it (`comparedFiles`, `plan.ts:222`); emptiness is judged on all files.
- **No link is followed**, by the count (`listEntries`, `engine/realPath.ts`) or by robocopy (`/XJ`). A source whose own folder is a link counts as missing.
- **robocopy's report goes to a file** (`/UNILOG`, under `.cynco-backup-work/logs/`, replaced each night): with `/MT` it prints a line for every file it removes in spite of `/NFL`, which would overrun any buffer, and those lines hold paths. Only the last 64 KiB are read, for the summary.
- **robocopy's exit code is a set of bits**, and `execFile` calls every code but 0 an error: 0 to 7 are a copy that worked. One file that could not be read makes it 8 or more: that source is `failed` for the night and says how many files.
- **The work folder is in `DEFAULT_EXCLUDED_DIRS`** because the CynCo home is itself a source: robocopy must not copy its own open report, or the staged databases twice.
- **Paths are judged by their own form, not by the platform**: a path that starts with a single `/` is POSIX, everything else Windows, so the planner's tests mean the same on the Linux runner.
- **`copy.ts` holds the one process start**, a row of the containment guard's table (`engine/__tests__/guards/containmentWiring.test.ts`): not contained, because it is never started by an unattended run. An injected function here is never called `run`, `exec` or `spawn`.
- **Task Scheduler's last result is the console host's**, 0 even when the backup failed. The backup's own exit code is the last line of `backup.log`.
- **The task runs only while the owner is signed in, and never wakes the PC**; a missed night runs when the PC is next available. The daemon's look has the same limit, so after a restart nobody signs in to, nothing is said until somebody does.
- **Saving a database nobody has open** leaves two empty helper files (`-shm`, `-wal`) beside it, which SQLite makes for any reader of a database in that mode.
- **A damaged status file** costs that night its comparison (every source is copied, and the night is not counted as good) and can cause one phone page: the clock of the last good backup falls back to the settings file's date.
- **The dashboard reads the status silently** (`dashboardLine` passes its own `log`): the tab asks every twenty seconds.
- **`import` `status.ts`, not `run.ts`**, from anything the engine serves: `run.ts` loads the database driver and the notices.
