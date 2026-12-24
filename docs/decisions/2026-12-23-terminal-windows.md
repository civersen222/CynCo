# Terminal windows: CynCo's services open none, and one tab names and controls the rest

Date: 2026-12-23. Status: live since 2026-12-24 (below, "The rollout"). Built with its tests, read by an independent reviewer whose findings are fixed, and merged as pull request 332 (F350; numbered F343 on its branch until main took that number).

## What was asked

The owner, 2026-12-23: "one thing i'm hating is a large number of what im assuming are cynco related terminal windows constantly being open. i have no way to know what most of them are for. i need to know and be able to control all terminal windows. let's see what's open right now and build this functionality for command and control over them".

## What was open

Read on 2026-12-23 at 15:49, with nothing closed or changed. Seven terminal windows, all inside one Windows Terminal program:

| Title it showed | What it was | Whose |
|---|---|---|
| `C:\Windows\SYSTEM32\cmd.exe` | the engine (dashboard, phone, chat model) | CynCo |
| `C:\Windows\SYSTEM32\cmd.exe` | the daemon | CynCo |
| `C:\Windows\SYSTEM32\cmd.exe` | the embedding server | CynCo |
| `C:\Windows\SYSTEM32\cmd.exe` | the box reporter | CynCo |
| `C:\Windows\SYSTEM32\cmd.exe` | the dynasty approval listener | Fantasyman |
| `C:\Windows\system32\cmd.exe - scripts\start.cmd` | ScreenPlayer | ScreenPlayer |
| `Windows PowerShell` | an empty prompt | the owner |

Five of seven carried the same title. CynCo's four were blank: every launcher sends what its service prints to a log. Closing one ended its service.

Why they were there: each service's Task Scheduler task ran its launcher (a `.cmd`) as the signed-in user, so Windows gave it a console window, and Windows 11 opens that in Windows Terminal under the name of `cmd.exe`. The tasks carry the setting `-Hidden`, which hides a task in Task Scheduler's own list and never hid a window.

The eighteen `node.exe` processes of that afternoon were not CynCo's: fourteen were the Claude desktop app's PDF-viewer helper (two for each session and two for the app), one a session's watcher on a mission, three a session's test run. None had a window.

## What the owner can do afterwards

- **Sign in and see no CynCo terminal window.** The engine, the daemon, the embedding server and the box reporter start with no window at all.
- **Open the dashboard's Windows tab**, at the desk or on the phone, and read:
  - each background service, with what it is for, since when it runs, what it runs now, and (at the desk) the end of its log;
  - every terminal window on the PC, with whose it is, what is in it, what started it and since when;
  - the programs that run with a console and no window, counted by whose they are;
  - the programs an ordinary program is not shown, by name.
- **At the desk, press a button**: Hide or Show any terminal window, Close one that is no service's, Stop or Start a service. Stop and Close first say what will end and ask.
- **With the engine down**, run `scripts\cynco-windows.ps1` for the same list as lines, with the command that hides, shows or closes each window.

## The owner's three decisions

Asked on one sheet on 2026-12-23, each with what it does. All three answers were the recommended one.

1. **CynCo's four service windows: no window at all.** Not named and minimized (four taskbar entries would stay, and blank), and not hidden with a Show button (more to build, for the same lines the log has).
2. **Windows that are not CynCo's: hide, show and close.** Close asks first, says what will end, and does what the window's X does. Not hide and show only, and not a list with no buttons.
3. **Fantasyman's approval listener keeps its window, labelled.** It prints into its window and keeps no log, and its task belongs to Fantasyman's own scripts. The tab names it and gives it Hide and Stop. Making it windowless is a change in that project.

Mine, said to the owner and not asked: the one place is the dashboard, as a tab. The desk widget stays the way to start an engine when none runs, since the dashboard rides the engine.

## What existed, and why it is not enough

- `scripts/cynco-services.ps1 status` named each service and its log's last line, at a terminal. It did not know that a service has a window, and knew nothing of a window that is not a service's.
- The desk widget shows whether CynCo and Fantasyman run, with a button each. It names no window.
- The box reporter tells the watcher which services answer. It reads ports, not windows.
- Task Manager lists processes. It does not say which window is whose, or what would end with it.

## The mechanism

### A service starts with no window

A task's action is now Windows' own console host, started with no window, which runs a one-line script, which runs the launcher:

```
conhost.exe --headless cmd.exe /d /c "<checkout>\scripts\start-windowless.cmd" run-daemon.cmd daemon.log
```

- **The launchers are not changed.** A service's shell reads its launcher by byte offset for as long as the service runs (F331), so a launcher is not edited for this.
- **Everything a service starts shares its console**, which has no window. The repository has about forty places that start a helper without asking for a hidden window, counting on their parent's console (the independent audit of 2026-12-23): with no console at all each would open a window of its own. A console with no window keeps them as they are.
- **The exit code goes to the log.** The console host answers 0 whatever its program answered (measured: 0 for a program that exited 7), so Task Scheduler's last result no longer carries a service's exit code. `start-windowless.cmd` writes `[launcher] <launcher> ended with exit code N (<date> <time>)` to the service's log when the service has ended by itself. `start <name> -UnlessStopped` is not affected: it reads the result Task Scheduler itself sets for a task that was ended.
- **Two plain names, and one quoted path.** The console host passes a quote inside an argument on as `\"`, which `cmd.exe` does not read (measured: a quoted log path with a space in it was never written). So the script is handed a launcher's file name and a log's file name, and finds the folders itself. A checkout path with a space works; one that holds a character `cmd.exe` reads as its own (`&`, `(`, `)`, `^`) is refused by name at `register`, and nothing is registered.
- **`register`** writes that action for a new task and corrects the action of a task registered before, as it corrects its priority. `register <name> -Window` puts the launcher back as the action. `status` says under a service's row when its task would still open a window.

### The reading

`scripts/cynco-windows.ps1 list -Json` asks each console itself: it attaches to a program's console for a moment, reads which window that console has and which programs share it, and lets go. Windows Terminal owns the window of each console it shows, so the console's window names the Terminal window.

Nothing is matched by a window's title or by a start time. On the afternoon of the reading two programs in two windows had started in the same second, and three of seven consoles named their host and not their program as the window's owner.

`scripts/cynco-services.ps1 status -Json` is the services as one document, with three words added to each row of the script's one table: whose it is, what it is for, what ends with it. It carries each row's state, process and start, and no integrity line, log size or last line of a log.

Two things about the reading that were found by trying:

- **A Git Bash window is the one window no console names.** Its own program (mintty) draws it, and the programs in it talk to it through Git's own terminals, which Windows does not see: a program started in one had no console, and its parent by Windows' count was not mintty. Such a window is listed with mintty alone, and the tab says that what runs in it is not shown.
- **A title is a command line.** A console's title is often the command that runs in it, so a title is shown with what looks like a secret taken out, as a command line is, and neither is sent to a client off this PC.

### What a window means

`engine/dashboard/windowsApi.ts`, from those two readings and the apps registry, in this order:

1. a service's (one of its programs is the service's own, or was started by it, or is what the service's task runs);
2. the desk widget's own hidden console;
3. the window an app's Desktop icon opened;
4. a Claude session's;
5. a folder of the owner's (an app of the registry, this checkout, or a folder directly under the home folder that its programs run from);
6. the owner's own (a shell opened from Windows Terminal or the desktop);
7. not attributed, with what it runs.

A terminal window none of whose programs could be asked is listed as not readable: it may run as administrator. It gets no button.

A Windows Terminal window with several tabs holds several consoles. It is a service's when any of its tabs is, whichever tab is first, and its other tabs are named in its row.

### The buttons

| Route | Who | What it does |
|---|---|---|
| `GET /api/windows` | the read scope: the desk and a paired phone | the list; a client off this PC is sent no command line and no window title |
| `POST /api/windows/act` | a client on this PC | hide, show or close one window, through `cynco-windows.ps1` |
| `POST /api/windows/service` | a client on this PC | stop or start one service, through `cynco-services.ps1 stop\|start <name>` |
| `GET /api/windows/log` | a client on this PC | the last sixty lines of one service's log, without the lines that name a token, a password or the pairing code |

- **A window is acted on only while it is still that program's.** A request names the window and a program in it with that program's start time, as the list did; the script asks the program's console again and refuses when the window is another one now. A process number goes to another program once its own has ended (F255).
- **A service's window is never closed.** The service is stopped, which is the script's own stop: it asks the box reporter to say goodbye first, ends the listed process through a handle checked against its start time, and says "stopped" only of what it sees gone (F318).
- **An engine is never started from a page.** One serves the page already, and a second would take the model from it (F182).
- **Stopping the engine that serves the page** answers first and stops 400 ms later, since the stop ends the process that would answer.
- **No button is taken while an unattended run is under way.** A contained run reaches the dashboard like any program on this PC (the network is open to it), and the route proves a request came from this PC, never that the owner clicked. So every button is refused while this engine is itself an unattended run, an integrity baseline is open, or a containment is live: the gate main's Learning tab uses (`controlsHeldBy`, `engine/learning/held.ts`). A gate that cannot be read holds. The list is still shown, and a phone is not told which run holds the buttons.
- **An engine that is not the phone engine leaves itself out.** The services script reads an engine by its command line, which a desk engine shares. Such an engine hands the script its own process number to leave out (`-ExcludePid`), as the desk hand-over does, so its page never shows itself as the service or ends itself through a kill that runs no exit hook.

### An app's model server, started again by CynCo

When CynCo gives the graphics card back to an app whose entry asks for it, it starts that app's model server through Windows' management service, so the server is nobody's child (`launchOutsideJob`, `engine/apps/displace.ts`). The package document said such a process had no window, from a reading of the process's own window handle, which is 0 for every console program: its window is its console host's. It did have one. On 2026-12-24 the reader of this change listed a Terminal window titled `C:\Windows\system32\cmd.exe`, open, started by `WmiPrvSE.exe`, for exactly that call (the suite's stand-in app, which made one at every full run).

The start now asks for the console's window hidden (`ShowWindow = 0`). The window still exists, hidden, so the tab lists it with whose it is, and it can be shown or closed there. Measured: started the old way, a terminal window; started this way, a hidden console window.

### What the daemon's watch reads

Main's engine watch (F343, `engine/daemon/engineWatch.ts`) starts the phone engine again when it ended by itself, through `start engine -UnlessStopped`, and puts what the script says of the ended run into the owner's notice.

- **A stop from the tab is not undone by it.** The tab's Stop is the script's own `stop`, which ends the task through Task Scheduler; the watch leaves such a task stopped. A service's window cannot be closed from the tab, so the tab cannot make a service look as if it ended by itself.
- **The exit code comes from the log.** Task Scheduler keeps the console host's exit code, which is 0 whatever the service answered, and the notice reads 0 as "an engine that was asked to quit". Under a windowless task `start -UnlessStopped` takes the code and the time from the launcher's line at the end of the service's log; where the log does not end with that line it says the code is not known.

## The six questions

1. **What concrete problem.** Four blank windows nobody could tell apart, each of which ended a service when closed, and no place that says whose any terminal window is.
2. **Why the existing thing is insufficient.** Above, "What existed".
3. **What it adds.** Two scripts (`start-windowless.cmd`, `cynco-windows.ps1`), one module (`windowsApi.ts`), four routes, one tab. No persistent store, no environment variable, no process that keeps running, no dependency. Its failure modes: a service that does not start windowless on some Windows (then `register <name> -Window`); a console that cannot be asked (said, not guessed); a reading that fails (the page says which, and shows the other).
4. **How it is verified.** Below.
5. **How it is switched off or removed.** `register <name> -Window` for each service puts back the launcher as the action. The tab reads and does nothing unless a button is pressed; removing the tab's button and the route's gate removes it.
6. **Who maintains it.** Whoever changes how a service starts keeps `cynco-services.ps1` and `start-windowless.cmd` in step, which `scripts/__tests__/cynco-services-windowless.test.mjs` holds; whoever adds a service adds its three words to the table, which the same test asks for.

## What it does on the harness leaderboard

Nothing. A leaderboard run is one command in a Linux container and starts no service of this PC. This is for the owner's daily use of the PC.

## How it was verified

- **Measured on this PC, 2026-12-23:** a program started through `conhost.exe --headless` had no window, and neither had a helper it started without asking for a hidden one; the same program started the old way opened an eighth Terminal window for as long as it ran, so the check sees a window when there is one.
- **The action the script builds is run for real** against a stub launcher that ends the way the launchers do: it runs, and its exit code is in its log, in a checkout whose path holds a space too.
- **The reading and the three actions are run for real** against a console window of the test's own, started hidden and moved off every screen: listed, shown, hidden, closed, and refused once the window is no longer that program's.
- **The routes run on the real server**: the read scope, the refusals off this PC, the bodies refused, a service's window not closed, the engine not started, the stop that answers first.
- **The page's own functions** are lifted from `index.html` and run on the rows the engine sends.
- **An independent review** of the branch, by a reviewer who was given the diff and this record and not the author's conclusions, found no way for a client off this PC to act, read a log or put an argument on a command line. It found three things of weight, all fixed here with a test each: a window's title was sent to the phone and held the command that ran in it; `register` wrote the new action by the task's name and then the priority on the task as it had been read, old action included, and said both were done; and a service in a later tab of a Terminal window left that window with a Close button. Its smaller findings are fixed too, among them: naming Windows Terminal's own program passed the script's identity check for every Terminal window; the reading's own helper showed as something the engine runs; a desk engine read itself as the service.
- **Each test written after its code was shown to fail** with the line under it broken, one line at a time (twenty-five lines).
- **The full run found two more things, on 2026-12-24.** Five cases of the window script's own tests failed in it: under the run's load, on a PC that had just woken, one reading took 72 seconds, and the test's window lived 39. The test's windows now wait until the test ends them. And that run's reading listed the terminal window of the section above, which is how it was found.
- **Tried against the real windows:** a page server on port 19161 with the two real scripts behind it (a page only: no model, no engine, services not touched) listed the seven windows of that afternoon with the right program in each; Show, Hide and Close were pressed on a console of the session's own; the engine's log was shown with 132 lines left out for naming a token.

## What it does not cover

- **How Task Scheduler itself starts the console host** is not run by a test: no test registers a task. A test starts the console host with no standard handles, as a task's program is started. Started by Node with pipes it ends its program before a line runs, which the test's header records. The first real start is the one after `register`, on the owner's word, the embedding server first.
- **`--headless` is not a documented switch** of `conhost.exe`. It is what Windows Terminal and every pseudo console use; a Windows that drops it would leave a service not starting, which `status` shows and `register -Window` undoes.
- **A terminal that runs as administrator** is listed and cannot be read or acted on from an ordinary program.
- **A terminal inside another program's window** (an editor's built-in terminal) is counted among the programs with no window: it has no window of its own.
- **Hide and Show on a Windows Terminal window** were not tried: the tests and the trial used classic console windows, since every Terminal window on the PC was the owner's or a running service's.
- **The log's filter is by word.** A line that names a token, a password or the pairing code is left out whole, which also leaves out ordinary lines that count tokens.
- **A task reads as running while a leftover helper lives.** The console host ends when the last program of its console has ended, not when the service has (measured: 12.1 s for a helper that outlived its shell by that long). Under the old registration the task ended with the launcher's shell. So after a service has ended by itself, Task Scheduler calls its task running for as long as a helper that shared its console still runs, and the daemon's watch waits that long before it starts the service again. The engine's helpers end with it (F131); the daemon's own are probes of a few seconds.
- **The nightly security watch will report four changed tasks.** It compares what starts with the PC with what the owner took as normal, and after `register` each of the four tasks runs `conhost.exe --headless ...` where it ran its launcher. That notice is this change, and is to be taken as normal.
- **What runs in a Git Bash window is not read**, as said above.
- **A secret is hidden by its form.** A password glued to its switch (`mysql -pVALUE`) or a secret that is only a word among words is not recognised; and too much is hidden rather than too little (a switch such as `--max-tokens` loses its number).
- **A reading is slow when the PC is very busy.** It asks each console in turn, and a console answers when its host gets processor time: 1.2 seconds on a quiet PC with forty consoles, 72 seconds once during a full run of the suite. The page's reading gives up after 60 seconds and says that it could not be read.
- **The page's own drawing is not run by a test.** The functions that say what a row holds and which buttons it has are; the ones that build the elements are read as text, as on the other tabs.

## The rollout (2026-12-24)

At the owner's word after the merge. Before it: the engine idle since the evening before with no model loaded, no mission running, no claim on the graphics card, and the pull changing none of the launchers.

| Service | First start through Task Scheduler | Seen |
|---|---|---|
| embedding server | came back in two tries | port 9165 answers; `svchost.exe` started `conhost.exe`, which started `cmd.exe`, which started the server; no window |
| box reporter | came back | said goodbye to the watcher first, then reported again |
| daemon | came back | its two watches started (the embedding server, the engine) |
| engine | the dashboard answered about a second after the start | an ordinary first screen of log, the model not loaded (lazy) |

- **Each task was read back after `register`**: the new action, and its trigger, user, priority, time limit and restart count as before.
- **The window reader listed eight terminal windows before and four after**: the owner's PowerShell, ScreenPlayer, Fantasyman's listener and the desk widget's hidden console. All four services were among the programs with no window.
- **On the live tab**: the four services read "It runs with no window"; Hide and Show worked on a Windows Terminal window of the session's own (3.6 and 3.3 seconds), which no test and no trial had covered; Close asked first and closed it; the box reporter was stopped and started from the tab, and the question said what ends; the engine's log was shown with 140 lines left out.

## What is owed

Each when it next happens by itself: the tab on the phone (the list, and no button); a `[launcher] ... ended with exit code` line in a log after a service ended by itself; after a give-back, the app's server on the tab as a hidden console window; the security watch's notice about four changed tasks, to be taken as normal. `docs/NOW.md` holds this.
