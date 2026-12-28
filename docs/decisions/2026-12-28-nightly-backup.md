# The nightly backup: a program of its own that only copies, and will not copy a disaster

Date: 2026-12-28. Status: built with its tests and read by an independent reviewer; not live until its pull request is merged and the steps under "Going live" are done with the owner.

## What was asked

The owner, 2026-12-28, deciding what CynCo needs before anything else is built on it: a nightly backup of everything on this PC that cannot be made again, to the storage box in the house, with earlier nights kept. The design was settled with the owner one question at a time and approved before any code was written.

Before this, nothing on the PC was backed up. Work that exists nowhere else lives in the projects folder, in CynCo's own data folder, in the notes an assistant keeps between sessions, and in repositories with commits that were never pushed.

## What the owner can do afterwards

- **Read one line on the dashboard's Windows tab**: `Backup: last good night 2026-12-29 03:12, 214 files changed.` A good night that is more than 36 hours old stops reading as good: `Backup: no good backup since 2026-12-27 03:10. See Notices.`
- **Be told when a night fails**: one notice on the Notices tab that names the folder and says why, withdrawn by itself when a backup finishes again. After three nights without a complete backup, one message a day on the phone.
- **Answer with a button** when a folder holds far fewer files than at its last good copy, or is empty: "Yes, copy it as it is now" or "No, leave the backup as it is". The next night acts on the answer. A yes is for the folder as the question showed it: one that has lost most of that since, or is empty by then, is asked about again. A no leaves the copy alone and is asked again the next night, so a yes is always one press away.
- **Get a file back** by opening the backup folder on the storage box, which holds each source as plain folders and files, or an earlier night's snapshot of it.
- **Ask what a night would do**: `bun --no-install engine/backup/run.ts --plan` prints every folder, where it would go and whether it would be copied, and copies and writes nothing.

## The owner's decisions

1. **Getting a file back is browsing a folder.** No restore program: the copy is plain files, and earlier nights are the storage box's own snapshots (thirty of them, made by the box each morning after the backup; the backup program neither makes nor removes one).
2. **Everything that cannot be made again is copied**; what can be downloaded or built again (programs, models, caches, package folders, CynCo's own undo stores) is left out.
3. **What is copied** is the owner's list, in a settings file in CynCo's data folder and never in this repository: single folders, every folder that matches a pattern, every git repository directly under a folder (so a new one is covered from its first night), and live databases.
4. **No separate account** is made for the backup; it writes with the signed-in user's own access to the share.
5. **It runs at 03:00, only while the owner is signed in**, and never wakes the PC. A night missed because the PC was asleep or off runs when it next can.

## How it works

- **A program of its own.** `engine/backup/run.ts` needs neither the engine nor the daemon. A Task Scheduler task starts it with no window (`scripts/cynco-backup-task.ps1`, `scripts/backup-nightly.cmd`, the windowless start of F350).
- **It only copies.** It writes under the target and under `<CynCo home>/backup/`. Nothing on the PC is deleted, moved or changed. (One exception that was measured: saving a database that nobody has open leaves two empty helper files beside it, which SQLite makes for any reader.)
- **It will not copy a disaster.** Each source is a mirror, and a mirror repeats a deletion. So before a source is mirrored its files are counted, and a source that is missing, empty after holding twenty files or more, or cut to under half of its last good copy is not mirrored that night: its copy stays as it was, the night is not a good one, and the owner is asked. The count leaves out git's own store (`.git`), which git packs into a few files by itself; a healthy repository would otherwise read as one that lost its files.
- **It follows no link.** robocopy runs with `/XJ`, and the count enters nothing that is a link (`listEntries`, `engine/realPath.ts`). On 2026-11-22 a deletion travelled through a junction (F242); a copy must not.
- **Live databases are saved whole.** Each is written by SQLite's own `VACUUM INTO` beside its last good copy and moved over it, so a copy is never half-written and a failed night keeps the earlier one.
- **It checks the target first**: a marker file must be at its root (so an unreachable share, or the wrong folder, is refused), and it must have room. Otherwise nothing is copied and every source says why.
- **One failure does not stop the rest.** Each source ends as copied, empty, skipped or failed, with a reason that holds no path. A folder that cannot be listed is a failure, never "empty". A source with even one file that could not be read is not counted as a good copy, and says how many.
- **The status file** (`<CynCo home>/backup/status.json`) is written however the night ends. The dashboard and the daemon read it; neither runs anything.
- **The daemon's hourly look** (`backupCheck`, `engine/backup/overdue.ts`) posts and withdraws the notice and sends the phone message. It also catches the nights that never ran, which the program itself cannot. The question about a smaller folder is the runner's own: it is the one that reads the answer.
- **Not in the design the owner approved, and added while it was built:** the question with its two answers (the design had a notice; the owner does not use a terminal, and the only other way to say "that is right" is a command line), git's own store left out of the count, the dashboard line going stale after 36 hours, and the name a running backup has on the Windows tab.

## The six questions

1. **What concrete problem?** Nothing on this PC was backed up, and on 2026-11-22 folders of the owner's were deleted by a run.
2. **Why is what exists not enough?** Nothing existing copies anything off the PC. The night shift is the wrong home for it: it runs only when the PC is quiet, one job at a time, inside the box of an unattended run, whose whole point is that it cannot reach the owner's folders; and a backup must not wait on the daemon or the engine being up.
3. **What does it add?** One Task Scheduler task; one folder of state (`<CynCo home>/backup/`: the settings, the status, a lock, and a work folder with the staged databases and robocopy's reports); robocopy as a started program, its process tree owned and capped at six hours; one call in the daemon's hourly housekeeping; one optional field on the Windows tab's view; and a second sender of system notices, the runner, for its questions. Its failure modes are the ones listed under "What it does not cover".
4. **How is it verified?** By tests written first (the planner and the rules with made-up counts; the walk with real junctions; robocopy itself between temp folders, including a file nobody may read and three hundred deletions at once; whole nights with a stand-in copier and with the real one; the scheduled task against stand-in cmdlets), then by a dry run on the real settings, the first real night read with the owner, and a restore drill: a scratch file deleted on the PC and brought back from the night's snapshot.
5. **How is it switched off, recovered or removed?** `scripts\cynco-backup-task.ps1 unregister` removes the task and nothing else. With no settings file every part is silent: no line, no notice, no message. The copies on the storage box stay. A lock left by a run that died is replaced by the next one.
6. **Who maintains it?** `engine/backup/CLAUDE.md` is its document. The owner sees its state every day without asking.

## What it does not cover

- **It runs only while the owner is signed in, and only while the PC is on.** After a restart nobody signs in to, no backup runs; the notice and, after three nights, the phone message come from the daemon, which has the same limit. The dashboard line is what says so on the next look.
- **The storage box is in the same house.** Fire, theft and a fault of the box itself are not covered; a copy outside the house is a later decision.
- **A damaged status file** costs that night its comparison and can send one phone message that is not true: the clock of the last good backup falls back to the day the settings were written.
- **A yes is acted on at the next backup, not at once**, and only at the desk: the phone shows notices without their buttons.
- **A file in use can fail a night.** A source with one file that could not be read is reported and tried again the next night. No tolerance was built; the first real nights show whether one is needed.
- **A loss inside `.git` alone** is not caught by the half-its-files rule, because that store is left out of the count. The snapshots still hold the earlier nights.
- **A link is not followed**, so a folder the owner deliberately redirected with a junction must be named by its real path, and files that exist only as cloud placeholders are not copied.
- **Two paths to one folder** (a mapped drive and its share name) are not seen as the same when the settings are checked for a target inside a source.
- **robocopy's summary is read in English.** On a Windows in another language the number of changed files is "not known"; nothing else depends on it.
- **Rebuilding the PC from the copy** is not a command. The steps are a document still to be written.
- **The count is of files, not of what is in them.** A file that was overwritten with nonsense is copied as it is; the earlier night's snapshot is where the good one is.

## Going live

Each step at the owner's word, after the merge: pull the main checkout and restart the daemon (the hourly look) and the engine (the page); write the settings file and the marker file; read a `--plan` together; register the task from the main checkout (the nightly security watch will name the new task once: the answer is "That was me"); read the first night together; do the restore drill.
