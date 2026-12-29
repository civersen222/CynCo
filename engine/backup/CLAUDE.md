# engine/backup

## Purpose

The nightly backup (the owner, 2026-12-28): every night a program of its own mirrors the folders the owner named to a share, and will not copy a disaster. It only copies: nothing of the owner's on the PC is deleted, moved or changed. What it writes is the copy under the target, its own state under `<CynCo home>/backup/`, its questions and notices in the notices folder, and its log. It needs neither the engine nor the daemon. Why it is built this way, what the owner decided, what an independent review found and what it does not cover: `docs/decisions/2026-12-28-nightly-backup.md`.

Switched on by two things, both by hand: the settings file `<CynCo home>/backup/config.json` (never in this repository: it names the owner's folders and the share) and the Task Scheduler task `CynCo nightly backup` (`scripts/cynco-backup-task.ps1 register`, from the main checkout; every day at 03:00, no window, F350). Where no backup was ever set up (no settings file and no status file) every part is silent. There is no `LOCALCODE_*` variable. Nothing depends on it. To switch it off for good: `scripts\cynco-backup-task.ps1 unregister`, then remove the settings file and the status file; settings that vanish while a status file is there are reported as trouble, on purpose.

By hand: `bun --no-install engine/backup/run.ts --plan` says what a night would do, and copies and writes nothing. `--accept <name>` takes a source as it is tonight though it shrank (for an empty one: that is right). Exit codes: 0 a good night, or a backup is already running; 1 something was not copied; 2 a command line or settings that cannot be used.

## Key files

| File | What |
|---|---|
| `plan.ts` | Pure: the settings read and checked (`parseConfig`, `plan.ts:95`: four kinds of source, full paths only, folder names without separators or wildcards; `platformFault`, `plan.ts:127`), a job per folder (`jobFor`, `plan.ts:145`), the refusal of a target inside a source (`overlapFault`, `plan.ts:169`), robocopy's arguments, summary and exit code (`robocopyArgs`, `plan.ts:180`; `readSummary`, `plan.ts:199`; `robocopyOutcome`, `plan.ts:211`), and the rule (`mirrorVerdict`, `plan.ts:237`). |
| `walk.ts` | `countFiles` (`walk.ts:24`): the files under a folder, entering no link, with how many lie in a `.git` folder, how many links were met and how many folders could not be listed. `expandSources` (`walk.ts:93`): tonight's jobs, found each night, so a new project or repository is covered from its first night; beside them the folders that are links, that hold no repository, or that could not be looked into. |
| `databases.ts` | `stageDatabases` (`databases.ts:65`): each live SQLite file written whole by `VACUUM INTO` beside its last good copy and moved over it; a copy under half the size of the one before keeps that one as `<name>.larger` (`keepLarger`, `databases.ts:23`). |
| `copy.ts` | `mirror` (`copy.ts:50`): the package's one process start, robocopy, its tree owned and capped (`MIRROR_CAP_MS`, `copy.ts:18`), its report in a file. |
| `status.ts` | The status file (`BackupStatus`, `status.ts:26`; `readStatus`, `status.ts:75`; `writeStatus`, `status.ts:95`) and every sentence made from it: `summaryLine` (`status.ts:127`), `sourceLine` (`status.ts:154`), `dashboardLine` (`status.ts:170`). None holds a path or the share's name. |
| `run.ts` | One night: `runBackup` (`run.ts:433`), with the lock (`takeLock`, `run.ts:133`), the target check (`targetFault`, `run.ts:82`), the look at the copy that stands at the target (`lookAtCopy`, `run.ts:106`), what tonight does with a source (`decide`, `run.ts:119`), the questions (`settleQuestions`, `run.ts:354`) and the notice about what changed (`tellChanges`, `run.ts:399`). Also the command line. |
| `overdue.ts` | The daemon's hourly look: `overdueVerdict` (`overdue.ts:42`, pure) and `backupCheck` (`overdue.ts:148`): one notice while there is trouble, one phone page a day after three nights. |

Outside the package: `scripts/cynco-backup-task.ps1` and `scripts/backup-nightly.cmd` (the task and its launcher; the launcher writes `backup.log` in `.cynco` under the user profile, whatever `CYNCO_HOME` says, rotated at each start), one call in `housekeep` (`engine/daemon/main.ts`), the optional `backup` field of the Windows tab's view and the name a running backup has there (`engine/dashboard/windowsApi.ts`), and the helper that keeps the PC awake (`engine/power/awake.ts`, started by the command line for as long as a night runs).

## The settings file

`{ "target": "\\\\nas\\backup", "marker": ".cynco-backup-target", "minFreeGB": 50, "sources": [...] }`. A source has a `name` (lower-case letters, digits, hyphens; it is the folder's name under the target) and exactly one of:

- `"path": "C:\\data\\projects"`: one folder.
- `"each": "C:\\data\\notes\\*\\memory"`: one job for every folder that matches; exactly one `*`, a whole folder name. Jobs are named `<name>/<the folder that matched>`.
- `"reposUnder": "C:\\data\\code"`, with an optional `"skip": [...]`: one job for every folder directly under it that holds a `.git`.
- `"databases": ["C:\\data\\app\\app.db"]`: live SQLite files, saved whole first. Two files of one source may not share a file name.

`excludeDirs` are folder names left out at any depth; `excludeFiles` may use wildcards. `DEFAULT_EXCLUDED_DIRS` (`plan.ts:19`) is always left out: package and cache folders, CynCo's undo stores, and the backup's own work folder. What is copied is copied as plain files: a source that holds keys or tokens puts them on the target, readable by whoever can read the target.

## How a night goes

1. The settings are read (`parseConfig`). A file that cannot be used ends the program with 2 and leaves the status as it was; the daemon's look says so within the hour.
2. The lock `<CynCo home>/backup/running.lock` is taken. A live one ends this run with 0; one whose process is gone, or that is twelve hours old, is set aside by a rename and replaced. From here to the end the PC is kept awake.
3. The owner's answers on the Notices tab are read (`asked` in the status: which question belongs to which source, what it showed, what it was about, what the owner said).
4. The target is checked: its marker file must be there, it must not be a link, and it must have `minFreeGB` free. Otherwise nothing is copied and every source says why. A target inside a source (or the other way round) writes that as the night's problem and ends with 2.
5. For each source: the copy that stands at the target is counted (`lookAtCopy`); the source is counted and judged (`decide`); only then is it mirrored. Databases are saved to `<CynCo home>/backup/.cynco-backup-work/staging/<name>` first and that folder is mirrored.
6. The questions are settled, what changed is told, and the status is written, however the night ended.

A source ends as `copied`; `empty` (it holds no file and there is no copy of it to lose: nothing is copied, and that is fine); `skipped` (`missing`, `empty`, or `shrank`: under half of its baseline; the copy at the target is left as it was); or `failed`. The baseline is the files at its last good copy, from the status; without a record of one it is the copy at the target itself, so a lost or damaged status file does not switch the rule off. There is no number under which the rule does not hold: the small folders are the ones that cannot be made again. The night is good when nothing else went wrong (`problems`) and every source is `copied`, `empty`, or skipped and held back at the owner's word (`isGood`, `status.ts:124`).

## The owner's side

- **The dashboard's Windows tab** shows `dashboardLine`: the last good night and how many folders are held back at the owner's word, or since when there is no good night, or that the settings are gone. A good night over `STALE_AFTER_MS` (`status.ts:163`, 36 hours) old no longer reads as good, so a task that stopped running does not read as a backup that works.
- **A trouble notice** (`backup-trouble-<day of the last good backup>`, the daemon's) while the settings cannot be used or are gone, the record cannot be read, the last night was not good, or the last good backup is over 36 hours old. It is renewed with each night's words and taken back when a backup has finished again. Once the owner has marked it seen, the next one comes on a later day.
- **A phone page**, `CynCo: no complete backup for three nights`, once a day after 84 hours (three nights, and twelve hours for the third to end or to run late), recorded in the daemon's `daemon-paged.json` under `backup-overdue` only when the server took it.
- **A question** (`backup-smaller-...`, the runner's) for a source that shrank, is empty, or is gone and was copied before. It is one of three kinds and a yes is a yes to that kind only.
  - Smaller, yes: the next night that can copy it does, once, if the folder still holds at least half of what the question showed.
  - Empty, yes: an empty folder is right; nothing is copied and the copy is kept until the folder holds files again.
  - Gone, yes: it is gone on purpose; the copy is kept and nothing more is asked while it stays gone.
  - No, to any of them: the copy is left alone, the source is held back, and the question is asked again the next night, so a yes is always one press away.
  - A source the owner has answered about is **held**: it is not copied, its copy is kept, and the night still counts as good, with the held folders named in the dashboard's line. Without that, a no would be a phone page every day.
  - A source that is missing and was never copied (a wrong path in the settings) gets no question: that is trouble.
- **A notice that asks nothing** (`backup-noticed-<day>`, the runner's), `The backup noticed a change`: folders under an `each` or `reposUnder` source that were copied before and are not found any more (their copies are kept), one that became a link or lost its repository, and a database whose copy is far smaller than the one before.

## Gotchas

- **A mirror repeats a deletion.** Nothing may call `mirror` for a source `mirrorVerdict` did not pass; an empty source is never mirrored, accepted or not. Pinned by "a disaster is not copied" in `engine/__tests__/backup/run.test.ts`.
- **robocopy's `/XJ` guards the source only.** At the target robocopy writes and purges through a link. So a job whose copy at the target is a link, holds a link, lies below one, or could not be listed is `failed` before robocopy starts, and a target that is itself a link fails every source. The count enters no link either (`listEntries`, `engine/realPath.ts`). A source whose own folder is a link is `failed`. A link higher up the path the settings name is the owner's own naming, and is followed.
- **The count leaves out `.git`.** git packs its own store into a few files by itself, which would read as a repository that lost its files. The baseline, a source's `files` and the numbers in a question are all the files outside it (`comparedFiles`, `plan.ts:227`); emptiness is judged on all files.
- **A count that could not list a folder never lowers the baseline** (the result's `files` is null), and a source that looks smaller or empty under such a count is `failed`, not asked about.
- **robocopy's report goes to a file** (`/UNILOG`, under `.cynco-backup-work/logs/`, removed before each run): with `/MT` it prints a line for every file it removes in spite of `/NFL`, which would overrun any buffer, and those lines hold paths. Only the last 64 KiB are read, for the summary.
- **An exit code from 0 to 7 counts only with the summary.** robocopy's exit code is a set of bits, and `execFile` calls every code but 0 an error; but a robocopy ended from outside (Task Manager) exits with 1, which is also "files copied". The summary is the last thing robocopy writes. It is read by its shape (`/BYTES` makes its three count rows six whole numbers each), not by its words, which are in the language of Windows. One file that could not be read makes the code 8 or more: that source is `failed` for the night and says how many files.
- **The work folder is in `DEFAULT_EXCLUDED_DIRS`** because the CynCo home is itself a source: robocopy must not copy its own open report, or the staged databases twice.
- **Paths are judged by their own form, not by the platform**: a path that starts with a single `/` is POSIX, everything else Windows, so the planner's tests mean the same on the Linux runner. On Windows such a path is refused (`platformFault`).
- **`copy.ts` holds the one process start**, a row of the containment guard's table (`engine/__tests__/guards/containmentWiring.test.ts`): not contained, because it is never started by an unattended run. An injected function here is never called `run`, `exec` or `spawn`.
- **Task Scheduler's last result is the console host's**, 0 even when the backup failed. The backup's own exit code is the last line of `backup.log`.
- **The task runs only while the owner is signed in, and never wakes the PC**; a missed night runs when the PC is next available. The daemon's look has the same limit, so after a restart nobody signs in to, nothing is said until somebody does.
- **Settings that vanish are trouble, not "never set up"**, as long as a status file is there or this daemon has seen settings since it started (`backup-settings-seen` in the daemon's record of pages, and beside it in memory, because that record forgets entries a day old). A daemon started more than a day after both files went is silent.
- **Saving a database nobody has open** leaves two empty helper files (`-shm`, `-wal`) beside it, which SQLite makes for any reader of a database in that mode.
- **The dashboard reads the status silently** (`dashboardLine` passes its own `log`): the tab asks every twenty seconds.
- **`import` `status.ts`, not `run.ts`**, from anything the engine serves: `run.ts` loads the database driver and the notices.
- **The free space of a big share is asked for in big numbers** (`freeFrom`, `run.ts:546`). The system call behind `statfsSync` counts blocks in 32 bits. For the real share, with several terabytes free in blocks of 1 KiB, Bun's plain numbers answered -1, which read as "nearly full" and would have stopped every night (F356, seen in the first dry run). A count below zero is "not known": the night runs and notes it. The big-number form answers the most the count holds (4 TiB for such blocks) when more is free and the exact figure when less is, which is all `minFreeGB` needs.
- **Every source's copy at the target is walked every night**, for the links and for the baseline. On a share that is a listing of every folder over the network; how long it takes there was not measured before go-live.
