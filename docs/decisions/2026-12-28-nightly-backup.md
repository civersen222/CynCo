# The nightly backup: a program of its own that only copies, and will not copy a disaster

Date: 2026-12-28. Status: built with its tests; read by an independent reviewer, who found it not ready, and whose findings are fixed with a test each (below, "What the review found"). Not live until its pull request is merged and the steps under "Going live" are done with the owner.

## What was asked

The owner, 2026-12-28, deciding what CynCo needs before anything else is built on it: a nightly backup of everything on this PC that cannot be made again, with earlier nights kept. The design was settled with the owner one question at a time and approved before any code was written.

Before this, nothing on the PC was backed up. Work that exists nowhere else lives in the projects folder, in CynCo's own data folder, in the notes an assistant keeps between sessions, and in repositories with commits that were never pushed.

## What the owner can do afterwards

- **Read one line on the dashboard's Windows tab**: `Backup: last good night 2026-12-29 03:12, 214 files changed.` A good night that is more than 36 hours old stops reading as good: `Backup: no good backup since 2026-12-27 03:10. See Notices.`
- **Be told when a night fails**: one notice on the Notices tab that names the folder and says why, taken back by itself when a backup finishes again. After three nights without a complete backup, one message a day on the phone.
- **Answer with a button** when a folder holds far fewer files than at its last good copy, is empty, or is gone: yes, that is right, or no, leave the backup as it is. Nothing is copied from such a folder until the owner has said yes.
- **Be told what vanished**: a folder that was copied before and is no longer found keeps its copy, and one notice says so.
- **Get a file back** by opening the backup folder, which holds each source as plain folders and files.
- **Ask what a night would do**: `bun --no-install engine/backup/run.ts --plan` prints every folder, where it would go and whether it would be copied, and copies and writes nothing.

## The owner's decisions

1. **Getting a file back is browsing a folder.** No restore program: the copy is plain files. Earlier nights are whatever the target itself keeps of them (snapshots, where it makes them); the backup program neither makes nor removes one.
2. **Everything that cannot be made again is copied**; what can be downloaded or built again (programs, models, caches, package folders, CynCo's own undo stores) is left out.
3. **What is copied** is the owner's list, in a settings file in CynCo's data folder and never in this repository: single folders, every folder that matches a pattern, every git repository directly under a folder (so a new one is covered from its first night), and live databases.
4. **It runs as the signed-in user**, with that user's access to the target; no account is made for it.
5. **It runs at 03:00, only while the owner is signed in**, and never wakes the PC. A night missed because the PC was asleep or off runs when it next can.

## How it works

- **A program of its own.** `engine/backup/run.ts` needs neither the engine nor the daemon. A Task Scheduler task starts it with no window (`scripts/cynco-backup-task.ps1`, `scripts/backup-nightly.cmd`, the windowless start of F350). While a night runs it keeps the PC awake.
- **It only copies.** Nothing of the owner's on the PC is deleted, moved or changed. What it writes is the copy under the target, its own state under `<CynCo home>/backup/` (the status, a lock, a work folder with the staged databases and robocopy's reports), its notices, and its log. (One thing that was measured: saving a database that nobody has open leaves two empty helper files beside it, which SQLite makes for any reader.)
- **It will not copy a disaster.** Each source is a mirror, and a mirror repeats a deletion. So before a source is mirrored its files are counted, and a source that is missing, empty, or cut to under half of its last good copy is not mirrored: its copy stays as it was and the owner is asked. There is no size under which the rule does not hold. The count leaves out git's own store (`.git`), which git packs into a few files by itself; a healthy repository would otherwise read as one that lost its files.
- **The rule does not depend on its own record.** What a source is compared with is the count at its last good copy, from the status file; when that record is lost or damaged, it is the copy at the target itself.
- **It writes and deletes through no link.** robocopy's `/XJ` keeps it from following a link in the source; at the target robocopy would write and purge through one, so a copy that is a link, holds one or lies below one is refused before robocopy starts. The count enters no link (`listEntries`, `engine/realPath.ts`). On 2026-11-22 a deletion travelled through a junction (F242); a copy must not.
- **A copy counts only when robocopy finished.** A robocopy ended from outside exits with the same code as one that copied files, so a good exit code counts only with the summary robocopy writes last.
- **Live databases are saved whole.** Each is written by SQLite's own `VACUUM INTO` beside its last good copy and moved over it, so a copy is never half-written and a failed night keeps the earlier one. A copy under half the size of the one before keeps that one beside it.
- **It checks the target first**: a marker file must be at its root (so an unreachable target, or the wrong folder, is refused), it must not be a link, and it must have room. Otherwise nothing is copied and every source says why.
- **One failure does not stop the rest.** Each source ends as copied, empty, skipped or failed, with a reason that holds no path. A source with even one file that could not be read is not counted as a good copy, and says how many.
- **The owner's answer is acted on.** The runner asks on the Notices tab and reads the answer at its next run. A yes is for what was asked and shown: a smaller folder is copied once, if it still holds at least half of what the question showed; an empty or a gone one is taken as right and its copy kept. A no leaves the copy alone and is asked again the next night. A source the owner has answered about is held back, and the night still counts as good, with the held folders named in the dashboard's line.
- **The status file** (`<CynCo home>/backup/status.json`) is written however the night ends. The dashboard and the daemon read it; neither runs anything.
- **The daemon's hourly look** (`backupCheck`, `engine/backup/overdue.ts`) posts and takes back the trouble notice and sends the phone message. It also catches what the program itself cannot say: the nights that never ran, and settings that have vanished.

**Not in the design the owner approved, and added while it was built:** the questions with their answers (the design had a notice; the owner does not use a terminal, and the only other way to say "that is right" is a command line), held sources, git's own store left out of the count, the dashboard line going stale after 36 hours, the notice about what vanished, and the name a running backup has on the Windows tab.

## What the review found

An independent reviewer read the branch before the pull request, with robocopy and Bun run between scratch folders, and found it not ready. Each of these was then reproduced by a failing test and fixed:

- A lost status file switched the rule off: a folder cut from 30 files to 3 was mirrored, and the night read as good.
- A robocopy ended in Task Manager was recorded as a good copy, with 2,249 of 30,000 files at the target.
- A junction inside the copy at the target was purged through: the files behind it were deleted.
- Folders of under twenty files were outside the rule. The plan had added that floor; the approved design has none, and the small folders are the ones that cannot be made again.
- Whole folders deleted under a `reposUnder` or `each` source gave a good night and told nobody.
- A deleted settings file read as "never set up", and everything went quiet.
- A no, or a folder removed on purpose, became a phone message every day with no way out.
- A database an app had made anew, empty, replaced its good copy on a good night.
- A malformed source name was echoed, path and all, into the notice and the phone message.
- The phone message could go out during the third night's own run.

Smaller ones fixed in the same pass: a partial count could lower what later nights are compared with; two backups that both found a stale lock could both run; a status file of another shape could stop the program before it wrote a new one; a target inside a source ended with an exit code and no word to the owner.

## The six questions

1. **What concrete problem?** Nothing on this PC was backed up, and on 2026-11-22 folders of the owner's were deleted by a run.
2. **Why is what exists not enough?** Nothing existing copies anything off the PC. The night shift is the wrong home for it: it runs only when the PC is quiet, one job at a time, inside the box of an unattended run, whose whole point is that it cannot reach the owner's folders; and a backup must not wait on the daemon or the engine being up.
3. **What does it add?** One Task Scheduler task; one folder of state; robocopy as a started program, its process tree owned and capped at six hours; the keep-awake helper for as long as a night runs; one call in the daemon's hourly housekeeping; one optional field on the Windows tab's view; and a second sender of system notices, the runner, for its questions. Its failure modes are the ones listed under "What it does not cover".
4. **How is it verified?** By tests written first (the planner and the rule with made-up counts; the walk and the target check with real junctions; robocopy itself between temp folders, including a file nobody may read and three hundred deletions at once; whole nights with a stand-in copier and with the real one; the scheduled task against stand-in cmdlets), then by a dry run on the real settings, the first real night read with the owner, and a restore drill: a scratch file deleted on the PC and brought back from the copy of the night before.
5. **How is it switched off, recovered or removed?** `scripts\cynco-backup-task.ps1 unregister` removes the task and nothing else; removing the settings file and the status file makes every part silent. The copies at the target stay. A lock left by a run that died is replaced by the next one.
6. **Who maintains it?** `engine/backup/CLAUDE.md` is its document. The owner sees its state every day without asking.

## What it does not cover

- **It runs only while the owner is signed in, and only while the PC is on.** After a restart nobody signs in to, no backup runs; the notice and the phone message come from the daemon, which has the same limit. The dashboard line is what says so on the next look.
- **It is one copy.** If the target stands in the same building as the PC, fire and theft are not covered; a copy elsewhere is a later decision.
- **The copy is plain files.** A source that holds keys or tokens puts them on the target, readable by whoever can read the target. Which sources to name is the owner's choice.
- **A file in use can fail a night.** A source with one file that could not be read is reported and tried again the next night. No tolerance was built; the first real nights show whether one is needed.
- **A loss inside `.git` alone** is not caught by the half-its-files rule, because that store is left out of the count.
- **A link is not followed**, so a folder the owner deliberately redirected with a junction must be named by its real path. A link higher up the path the settings name is the owner's own naming, and is followed.
- **Two paths to one folder** (a mapped drive and its share name) are not seen as the same when the settings are checked for a target inside a source.
- **The count is of files, not of what is in them.** A file that was overwritten with nonsense is copied as it is.
- **A damaged status file can send one phone message that is not true**: for that one night the clock of the last good backup falls back to the day the settings were written.
- **A yes is acted on at the next backup, not at once**, and only at the desk: the phone shows notices without their buttons.
- **A daemon started more than a day after the settings and the status both went** says nothing: it has nothing left to know a backup by.
- **Every source's copy at the target is listed every night.** How long that takes on a network share was not measured before go-live.
- **Rebuilding the PC from the copy** is not a command. The steps are a document still to be written.

Not tried by any test, and to be looked at when it goes live: the real scheduler taking the task and showing no window; a real share, and one that drops out in the middle of a copy; whether the six-hour limit ends the whole tree; a PC that would really have fallen asleep; the Windows tab in a browser; an answer pressed on the real Notices tab; the phone message.

Looked at since: the first dry run against a real share (2026-12-29) read the share's free space as below zero and would have refused every source as "nearly full" (F356, fixed: `engine/backup/CLAUDE.md`, the gotcha on free space).

## Going live

Each step at the owner's word, after the merge: pull the main checkout and restart the daemon (the hourly look) and the engine (the page); write the settings file and the marker file; read a `--plan` together; decide whether the task should wake the PC at 03:00 (built: it does not); register the task from the main checkout (the nightly security watch will name the new task once: the answer is "That was me"); read the first night together; do the restore drill.
