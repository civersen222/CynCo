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
3. **What it adds.** No new process, store or protocol. The embedding watch's machine is now `engine/daemon/serviceWatch.ts` with two users. New state: one key in the daemon's record of pages sent (`phone-engine` in `daemon-paged.json`) and one notice for an outage it ends in `<CynCo home>/notices/`. New authority: the daemon may start the phone engine's logon task, through the same script and switch (`start engine -UnlessStopped`) that already start the embedding server. Failure modes: a start nobody wants, which the script's rules prevent (a task ended on purpose, disabled, or whose last result cannot be read is left; an engine that runs is never started beside, be it the phone engine's own process, a task Task Scheduler calls running, or any other engine of this user; a task that is not registered is left); and a start that does not hold, which ends after three with one page a day.
4. **How it is verified.** `engine/__tests__/daemon/engineWatch.test.ts` drives the watch with a made-up clock, engine and script answer through each case. `scripts/__tests__/cynco-services-unless-stopped.test.mjs` lifts the script's whole start branch, with the engine's own row, and runs it in a PowerShell of the test's own against made-up tasks and processes. An independent reader went over the first version and found nine faults, each fixed with a test (the failure log, F343). `embedWatch.test.ts` passes over the shared machine with its own cases unchanged. Not yet done: the watch against the live task.
5. **How it is disabled, recovered or removed.** `LOCALCODE_ENGINE_WATCH=off` in the daemon's environment, and the daemon restarted: exactly the behaviour of before. `scripts\cynco-services.ps1 stop engine` holds against the watch. Removing it is one import and two lines in `engine/daemon/main.ts`.
6. **Who maintains it.** Whoever changes how an engine is stopped on purpose: a new way to stop the phone engine that does not go through its task would look to the watch like an engine that ended by itself. The ones that exist (the desk engine, `stop engine`, the widget, and a dispatch that finds the engine running) go through the task.

## What it costs

One GET of a few hundred bytes to the dashboard every 20 seconds, answered without a token (`/manifest.webmanifest`). A start runs one PowerShell of the services script, which reads the process list.

## What it does not cover

The cause of the engine's end. A desk engine that was ended hard, which leaves the phone engine stopped on purpose. An engine that was asked to quit, or ended by hand in Task Manager, which comes back. The box reporter and the daemon itself. A dispatch marks the task only when it finds the engine running: begun while the phone engine was already down by itself, a mission or a campaign can see the watch start the phone engine in a gap in which no engine runs; the next dispatch stops it through its task, and a start that meets a mission's engine is refused by name (F236). An engine started as administrator, whose command line the daemon cannot read, is not seen as an engine.
