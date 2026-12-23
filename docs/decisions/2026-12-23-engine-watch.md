# The daemon starts the phone engine again (2026-12-23)

Status: built, not yet run on the live daemon. Failure log: F343. Owning text: `engine/daemon/CLAUDE.md`, "The phone engine is started again".

## What the owner can do afterwards

Open the dashboard, at the desk or on the phone, and get an answer, also after the engine has ended by itself: within about a minute it is running again, and the Notices tab says that it happened, when, and with which exit code. Seen in the daemon's log as `[engine-watch] ... started it again (its program had ended with exit code 1) (start 1 of 3)`.

It does not change CynCo's score on the Harness Leaderboard: a board run starts no daemon and no phone engine. It is useful (the owner uses the dashboard daily) and correct (tested); nothing about it is measured.

## What happened

On 2026-12-22 at 17:29:17 the program of the task "CynCo headless engine" ended with exit code 1. Task Scheduler recorded it as completed and started nothing, because it starts a task again only when it could not be started (F330). The owner noticed a stale Notices tab the next afternoon. What ended the engine was not found.

## The six questions

1. **What concrete problem.** A service that ends by itself stays down until the next logon, and the engine is the service everything the owner sees depends on.
2. **Why the existing thing is insufficient.** Task Scheduler's restart setting does not cover a program that ended. The daemon's watch covered the embedding server only, and its document named the phone engine as not covered.
3. **What it adds.** No new process, store or protocol. The embedding watch's machine is now `engine/daemon/serviceWatch.ts` with two users. New state: one key in the daemon's record of pages sent (`phone-engine` in `daemon-paged.json`) and one notice per start in `<CynCo home>/notices/`. New authority: the daemon may start the phone engine's logon task, through the same script and switch (`start engine -UnlessStopped`) that already start the embedding server. Failure modes: a start nobody wants, which three rules of the script prevent (a task ended on purpose or disabled is left; an engine that runs, the phone engine's own or any other in its place, is never started beside; a task that is not registered is left); and a start that does not hold, which ends after three with one page a day.
4. **How it is verified.** `engine/__tests__/daemon/engineWatch.test.ts` drives the watch with a made-up clock, engine and script answer through each case. `scripts/__tests__/cynco-services-unless-stopped.test.mjs` lifts the script's own lines and runs them in a PowerShell of the test's own against made-up tasks and processes. `embedWatch.test.ts` passes unchanged over the shared machine. Not yet done: the watch against the live task.
5. **How it is disabled, recovered or removed.** `LOCALCODE_ENGINE_WATCH=off` in the daemon's environment, and the daemon restarted: exactly the behaviour of before. `scripts\cynco-services.ps1 stop engine` holds against the watch. Removing it is one import and two lines in `engine/daemon/main.ts`.
6. **Who maintains it.** Whoever changes how an engine is stopped on purpose: a new way to stop the phone engine that does not go through its task would look to the watch like an engine that ended by itself. The three that exist (a dispatch, the desk engine, `stop engine`) go through the task.

## What it costs

One GET of a few hundred bytes to the dashboard every 20 seconds, answered without a token (`/manifest.webmanifest`). A start runs one PowerShell of the services script, which reads the process list.

## What it does not cover

The cause of the engine's end. A desk engine that was ended hard, which leaves the phone engine stopped on purpose. An engine ended by hand in Task Manager, which comes back. The box reporter and the daemon itself. A dispatch that begins in the seconds between the engine's own end and the watch's second look can meet the engine the watch starts; one of the two is then refused by name (F236).
