# The first real benchmark task: one script, a second machine with Docker, and a rehearsal first

Date: 2027-01-01. Status: built with its tests and rehearsed once with no model ("The first rehearsal" at the end says what that showed). **It has never run against a model**: no card claim and no model server has been started with it.

It is steps 3 to 6 of the leaderboard plan (`2026-12-05-harness-leaderboard-plan.md`, "Where it stands") for one task. What it does on the board: nothing by itself. It makes measuring possible, by showing what breaks when the one-task command meets a real model in a real task's container. One task is not a score.

## What the owner can do afterwards

- **Read one page about a run.** Each run leaves a folder on this PC, `<CynCo home>/leaderboard/runs/<date and time>/`. Its `summary.md` says whether CynCo finished, whether the task's own checks passed, how many minutes and model calls it took, what broke, what was measured beside the stand-in model's figures from CI (`scripts/one-task/baseline.json`), and what is left on the second machine. Beside it are the transcript, CynCo's output, every request the model was sent, and the model server's log.
- **See the whole run before it happens.** `bun --no-install scripts/one-task/real-task.mjs --plan ...` prints every step with its commands, what refuses the run now and what it would download. It starts nothing.
- **Try everything but the model.** `--rehearse` runs every step with the stand-in model server of the container check in the model's place: no graphics card, no claim, no model. It passes only when every step and every undo ran, nothing of the run is left on the second machine, CynCo exited 0, the stand-in's script was played to its end through the tunnel, and the task's checks were called and said "failed", because a stand-in solves nothing.

The command's own usage lists its arguments and exit codes. The Linux build it installs is the one CI tested: the job "one task in a Linux container (no model)" keeps it as the artifact `one-task-release` for fourteen days.

## How it works

1. It refuses early, by name: a release that is not the one its hash names, a task folder without its instruction or tests, something on the run's port (18781), a second machine or a Docker that does not answer, a container or a scratch folder of an earlier run.
2. It lays out one scratch folder on the second machine and builds one layer on the task's published image: the system packages the board allows, and the release, its SHA-256 checked. This is the only step there that uses the internet.
3. It starts the container idle, with the task's own limits (one processor, 2 GB) and **no network at all**. Two folders are mounted: the logs, and the one the tunnel's socket file appears in.
4. Only then it takes the graphics card, with the claim the qualification command uses (`takeCard`, `scripts/cynco-qualify.mjs`; task `leaderboard-task`, forty minutes), and starts the profile `qwen4-nvfp4` through the engine's own start, on a port of its own. Nothing of the profile is changed. While the claim stands the live engine waits, and so do the owner's chats.
5. One ssh connection carries one socket file on the second machine to the model server on this PC's loopback. If ssh makes no socket file, the same connection forwards a port on that machine's own loopback and a few lines of Python join a socket file to it.
6. In the container a forwarder (`scripts/one-task/real-task/forwarder.mjs`) listens where the board's meter would and passes each request to the socket file. It writes down each request and the status of its answer, and never the key. Then the one command of the board's shape runs in the task's folder.
7. After CynCo has ended, the task's tests are copied into the container and its test functions are called directly.
8. The logs come back. Whatever reached this PC is searched for the model server's key, also when the copy or the run broke off, and a file that holds it is dropped and named.
9. Every step that began is undone in reverse, on every way out: a failure, a step past its limit, Ctrl+C. The model server or the tunnel ending during the run fails it at once.
10. The summary is written last, always.

The key reaches the container in a file that only the account there can read, given to `docker exec --env-file` and deleted as soon as the command has started. It is on no command line and in no line that is printed or kept. The task's reference answer is never read, copied or named: of the task's folder only `instruction.md` and `tests` are opened.

The code: the order and the undo are `scripts/one-task/real-task/steps.mjs`, every command line and file text `commands.mjs`, what is read from a run and the page `facts.mjs`, the card and the model server `card.mjs`, ssh and scp `remote.mjs`, all beside it.

## The six questions

- **What concrete problem?** The one-task command has never met a real model in a container, and the container check on CI cannot show it: whether the model takes what CynCo sends, what it does when CynCo's reminders speak after its final answer, whether a real task ends, how long it takes.
- **Why is what exists not enough?** The container check has no model. The qualification command has the card and the model, and no container. Harbor, the board's framework, would need its own packages on the second machine and an agent class for CynCo first, and gives its containers a network that reaches the house; it is the tool for a pilot, step 7.
- **What state, dependencies and failure modes does it add?** State: a folder for each run on this PC, and Docker's cached images on the second machine, which the summary names with the two commands that remove them. Dependencies: ssh and scp on this PC, Docker Engine and an account reached by key on the other; no package. Failure modes: a link that drops (the run fails; the logs are fetched and each removal is tried three times; logs that could not be brought back are left in the run's folder there on purpose; what stays is named, and the next run refuses until the earlier run's container and folder are gone); a machine that loses power mid-run (the claim names a dead process and counts for nothing; the container and its folder stay until they are removed by hand).
- **How is it verified?** The pure parts and the order by tests on this PC, with a double for every effect and each step made to fail, to hang and to be stopped in turn. What only another machine can show, by a rehearsal. The model's part, by the run itself.
- **How is it disabled, recovered or removed?** It is never started by anything but a person. Deleting `scripts/one-task/real-task.mjs`, its folder and its tests removes it; nothing else uses them.
- **Who maintains it?** Whoever takes the leaderboard plan further. When Harbor runs the tasks (step 7) the container, the grading and the summary are its job, and what stays is the claim, the model server and the tunnel.

## Review triggers it meets

- **A separately running process**: a model server and an ssh tunnel on this PC, started by hand for one run, in a kill-on-close job, and ended by the run.
- **Network**: one outgoing ssh connection at a time for commands, and one that carries the tunnel. Nothing new listens on any network: the model server is on this PC's loopback, the socket file is in a folder only the account there can enter, and the container has no network.
- **Authority**: it starts and removes containers, and builds an image, on another machine. It removes only what carries its own run's name.

## What it does not cover

- **One task, `fix-git`, once.** No score, no second attempt, no comparison with another harness.
- **The grade is not the official one.** The official runner has to be installed from the internet, which the container does not have. A test that needs it (a fixture, a class) makes the run "not graded". It also needs a `python3` in the task's image; a run refuses without one before the card is taken.
- **No Harbor**, no trajectory in the board's format, no page on the dashboard.
- **Earlier reasoning is sent back here**, because llama-server says its template takes it, and on the board's meter it would not be. The summary says which happened.
- **CynCo stops itself at 870 seconds**, thirty before the task's limit, so that its last transcript line is written. The board ends a harness at the limit without a warning.
- **What only a second machine can show was shown once, by the first rehearsal**: the tunnel's socket file, the forwarder under Bun on Linux, the image, the container's limits, the removal. The tunnel's fallback was not needed there and is unproven. A rehearsal never shows that the grader can say "passed".
- **The start of the model server is unproven until the real run**: its tests have a double for every dependency.
- **A mission must not be dispatched during a run**: its start ends the model servers it finds. The daemon's own tasks wait for the claim.

## Owed, each on the owner's word

1. Two downloads: the release from CI to this PC (about 56 MB), and on the second machine the task's image (155.7 MB) with the Debian packages of the layer (about 25 MB).
2. The rehearsal.
3. The card for about twenty minutes, asked for only after a rehearsal has passed.

## The first rehearsal (2027-01-01)

Run once on the day it was built, at the owner's word for the downloads it needs, with the stand-in model server in the model's place: no graphics card, no claim, no model. The client was Windows' own OpenSSH 9.5; the second machine ran Ubuntu 24.04 with Docker Engine 29.1.3 and an OpenSSH server on its defaults. The task was Terminal-Bench 2.1's `fix-git`, from its published image.

It passed: all six checks of a rehearsal held.

- Every step ran and every undo ran, in 1.3 minutes (laying out 31 s, the image 29 s, the run itself 8 s).
- The socket-file tunnel came up in a second: the fallback was not needed and so was not exercised.
- CynCo exited 0 in a container with no network, one processor and 2 GB, and the stand-in's whole script reached it through the forwarder, the socket file and the tunnel: 13 model requests, the same number, temperatures, output limits, tools and harness messages as the no-model check on CI measures.
- The grader called both of the task's test functions, and both said failed, as they must when a scripted stand-in does not solve the task.
- Afterwards the second machine held no container, no scratch folder and no socket file of the run (looked at again by hand). Docker's cached images stayed, as the summary says.

What it did not show: the fallback tunnel; a link that drops mid-run; the undo after a failure on a real machine; the card claim and the model server (`card.mjs` has still never run); the grader saying "passed"; anything about a real model.

One change came out of that day. The run's port was 18081, and on the day of the rehearsal another program was serving a model on that very port of the owner's PC: a second engine started by hand tends to be given it. A rehearsal does not use the port, and a real run would have refused, as designed. The port is 18781 now.
