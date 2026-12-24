# CynCo background services on this PC: the headless phone engine, the embedding server, the liveness daemon,
# the box reporter (it tells the watcher on the doorman what this PC is doing) and the dynasty approval listener; plus ntfy, which runs on the doorman and is shown as reachable or not. Each is a Task Scheduler task that
# starts at logon; this script is the one place to see whether they are actually running,
# and to start, stop or register them without hunting through Task Scheduler.
#
#   scripts\cynco-services.ps1                 status (default)
#   scripts\cynco-services.ps1 start           start every stopped service (under the integrity latch the daemon is not started: bun scripts\cynco-guard.mjs status)
#   scripts\cynco-services.ps1 start -WhatIf   say what start would do, and start nothing
#   scripts\cynco-services.ps1 stop            stop every running service
#   scripts\cynco-services.ps1 start engine    start/stop one by its short name
#   scripts\cynco-services.ps1 register engine create the logon task when it is missing (engine, embed, daemon, watch;
#                                              the dynasty tasks are owned by fantasyman\dynasty\ops), and set an
#                                              existing one's priority to normal when it is not (F264)
#   scripts\cynco-services.ps1 start embed -UnlessStopped   start it only if it was not stopped on purpose (the daemon's watch;
#                                                           `engine` too, and then never beside another engine)
#   scripts\cynco-services.ps1 register engine -Window      the old way: its task runs the launcher itself, which opens a
#                                              terminal window. Without -Window a task starts its service with no window (F350)
#   scripts\cynco-services.ps1 status -Json    the services as one JSON document, for the dashboard's Windows tab
#                                              (engine\dashboard\windowsApi.ts): each row's state, process and words,
#                                              with no integrity line, log size or last line of a log
#
# No terminal window (F350, 2026-12-23): until then each task ran its launcher (a .cmd) as the signed-in user, so
# Windows gave each service a console window on the desktop, opened in Windows Terminal under the title
# "C:\Windows\SYSTEM32\cmd.exe": four blank windows nobody could tell apart, since every launcher sends what its
# service prints to a log, and closing one ended its service. The task setting -Hidden hides a task in Task
# Scheduler's own list and never hid a window. A task now runs Windows' console host with no window, which runs
# scripts\start-windowless.cmd, which runs the launcher: `register` writes that action, corrects the action of a task
# registered before, and `status` names a task that would still open a window. What each service is for, and what
# ends with it, are the For and Ends words of its row below: the dashboard's Windows tab shows them.
#
# What a task's own settings do not do (F330, read from Task Scheduler's history on 2026-12-14): RestartCount and
# RestartInterval start a task again only when it could not be started. A service whose program ends, with whatever
# exit code, is "successfully completed" there and stays down until the next logon. `register` sets nothing that
# changes this: a trigger that repeats every minute would, and it would also undo every `stop`. The embedding server
# is therefore watched by the liveness daemon (engine/daemon/embedWatch.ts), which runs `start embed -UnlessStopped`
# within a minute after it stops answering; a stop by this script or in Task Scheduler is left alone. So is the phone
# engine since F343 (engine/daemon/engineWatch.ts, `start engine -UnlessStopped`): it ended by itself on 2026-12-22 and
# nothing answered the dashboard for a day. The daemon and the box reporter have no such watch.
#
# Status reads the task's own state (Running/Ready), the process behind it when
# it can be matched by its image and command line, and the last line of its log.
#
# Stop answers one line per service (F318): "stopped" when its task was running or its process was listed and that
# process is seen gone afterwards; "not running" when neither was; "NOT stopped: pid N is still running (<why>)" when
# the listed process is still there (it could not be opened, or did not end). It exits 0 in each case.
param(
  [ValidateSet('status', 'start', 'stop', 'register')] [string] $Action = 'status',
  [string] $Only = '',
  # A process never to match: the desk engine passes its own pid, since it is a `bun engine\main.ts` too
  # (engine/power/siblingEngine.ts) and must not read itself as the phone engine or stop itself.
  [int] $ExcludePid = 0,
  # Exercise the start branch against the task list without starting a task (used by the test of the
  # integrity latch refusal). start only.
  [switch] $WhatIf,
  # Start a service only if it was not stopped on purpose: its task ended by this script's stop or in Task
  # Scheduler, or disabled (F330). For a supervisor, which must never undo a stop. start only.
  [switch] $UnlessStopped,
  # Register a task the old way, with the launcher itself as its action, which opens a terminal window (F350).
  # register only.
  [switch] $Window,
  # Print the status as one JSON document and nothing else. status only.
  [switch] $Json
)

$repo = 'C:\Users\civer\localcode'
# F264: the priority every task of this script starts its service at. Task Scheduler's own default is 7: below-normal
# CPU priority and low disk priority, which the service's children inherit (the chat model's server among them).
# Under it, on 2026-11-30, a test suite run on this PC left the phone engine's event loop blocked for 144 seconds in
# one stretch and about four minutes in all: the dashboard and the phone got no answer. 4 is the first of Task
# Scheduler's three normal levels (4 to 6): normal CPU, disk and memory priority, what a program started by hand gets.
$TaskPriority = 4
# The embed row names its port (F330): another of the owner's projects may run an embedding server of its own (dndai
# does, on 8082), and read as this one it would be what `stop embed` ends and why `start embed` says "already running".
$services = @(
  @{ Name = 'engine';   Task = 'CynCo headless engine';     Match = 'engine\\main\.ts(?!.*--run-task)'; Seat = '(^|[\s"''\\/])engine[\\/]main\.ts(?=["''\s]|$)(?!.*--run-task)'; Images = @('bun.exe'); Log = "$env:USERPROFILE\.cynco\engine-headless.log"; Register = @{ Action = (Join-Path $repo 'scripts\run-headless-engine.cmd'); Description = 'CynCo headless phone engine: dashboard behind the doorman, cold GPU until a message needs the model' }; Owner = 'CynCo'; For = 'The dashboard at 127.0.0.1:9161, the phone''s access and the chat model'; Ends = 'the dashboard (this page with it), the phone''s access, any chat under way and the loaded model' },
  @{ Name = 'embed';    Task = 'CynCo embed server';        Match = '(cynco-embed-server|llama-server).*--embeddings.*--port 9165\b'; Images = @('cynco-embed-server.exe', 'llama-server.exe'); Log = "$env:USERPROFILE\.cynco\embed-server.log"; Register = @{ Action = (Join-Path $repo 'scripts\run-embed-server.cmd'); Description = 'CynCo embedding server: llama-server --embeddings on 127.0.0.1:9165 (nomic-embed-text, CPU) for every engine''s project and code index' }; Owner = 'CynCo'; For = 'Search by meaning in projects and code (the embedding server, port 9165)'; Ends = 'search by meaning: searches go by keywords until it is started again' },
  @{ Name = 'daemon';   Task = 'CynCo liveness daemon';     Match = 'engine\\daemon\\main'; Images = @('bun.exe'); Log = "$env:USERPROFILE\.cynco\daemon.log"; Register = @{ Action = (Join-Path $repo 'scripts\run-daemon.cmd'); Description = 'CynCo liveness daemon: triggers, one-shots, phone commands, and the hourly page for an oversized service log' }; Owner = 'CynCo'; For = 'Scheduled missions, phone commands, pages to the phone, and the watch that starts the embedding server again when it stops'; Ends = 'scheduled missions (none starts while it is stopped), phone commands, pages to the phone, and the watch over the embedding server' },
  @{ Name = 'watch';    Task = 'CynCo box reporter';        Match = 'engine\\power\\reporter\\main'; Images = @('bun.exe'); Log = "$env:USERPROFILE\.cynco\box-reporter.log"; Goodbye = 'engine\power\reporter\main.ts'; Register = @{ Action = (Join-Path $repo 'scripts\run-box-reporter.cmd'); Description = 'CynCo box reporter: pushes this PC''s state (awake and asleep, GPUs, model, services, jobs) to the watcher on the doorman; listens on nothing, changes nothing' }; Owner = 'CynCo'; For = 'Tells the watcher on the doorman mini PC what this PC is doing'; Ends = 'the reports to the watcher, which then shows this PC as not watched; nothing on this PC depends on it' },
  @{ Name = 'ntfy';     Remote = '100.110.117.10'; Port = 8090; Note = 'on the doorman (docker compose, /opt/doorman/ntfy)'; Owner = 'the doorman'; For = 'Carries CynCo''s and Fantasyman''s messages to the phone; it runs on the doorman mini PC, not on this PC'; Ends = '' },
  @{ Name = 'listener'; Task = 'Dynasty approval listener'; Match = 'approval_listener\.py'; Images = @('python.exe', 'pythonw.exe'); Log = ''; Owner = 'Fantasyman'; For = 'Waits for your approve and reject replies to Fantasyman''s dynasty-league proposals'; Ends = 'approvals and rejections sent from the phone: none is heard until it is started again' }
)
if ($Only) { $services = $services | Where-Object { $_.Name -eq $Only }; if (-not $services) { Write-Error "no service named '$Only' (engine, embed, daemon, watch, ntfy, listener)"; exit 2 } }

if ($WhatIf -and $Action -ne 'start') { Write-Error '-WhatIf applies to start only'; exit 2 }
if ($UnlessStopped -and $Action -ne 'start') { Write-Error '-UnlessStopped applies to start only'; exit 2 }
if ($Window -and $Action -ne 'register') { Write-Error '-Window applies to register only'; exit 2 }
if ($Json -and $Action -ne 'status') { Write-Error '-Json applies to status only'; exit 2 }
# F242: under the integrity latch (or with no usable guard folder) the daemon is not started. Every
# other service starts, with one warning line: the dashboard must be reachable exactly then.
$guardRefusal = $null
$daemonRefused = $false
# The plain status shows the integrity latch too (review of wave 5): with the daemon down, nothing else
# on this PC says that a latch stands.
if ($Action -eq 'start' -or ($Action -eq 'status' -and -not $Json)) {
  $guardLine = ''; $guardExit = 3
  try {
    # Collect first, read the exit code afterwards: after a pipe that closes early $LASTEXITCODE is -1.
    $out = & bun --no-install (Join-Path $PSScriptRoot 'cynco-guard.mjs') status --quiet 2>&1; $guardExit = $LASTEXITCODE
    $guardLine = ($out | Select-Object -First 1)
  } catch { $guardLine = "the guard check did not run ($($_.Exception.Message))" }
  if ($Action -eq 'status') {
    $shown = if ($guardLine) { "$guardLine" } else { "the guard check did not answer (exit $guardExit)" }
    Write-Output ("{0,-9} {1}" -f 'integrity', $shown)
  } elseif ($guardExit -ne 0) {
    $guardRefusal = "$guardLine"
    if (-not $guardRefusal) { $guardRefusal = "the guard check did not answer (exit $guardExit)" }
    Write-Output "warning: $guardRefusal"
  }
}

# The last non-empty line of a file, read from its last 4 KiB (shared read: the service keeps appending). '' when unreadable.
function Get-LastLine([string]$path) {
  try {
    $fs = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete)
    try {
      $n = [int][Math]::Min(4096, $fs.Length)
      [void]$fs.Seek(-$n, [IO.SeekOrigin]::End)
      $buf = New-Object byte[] $n
      $got = $fs.Read($buf, 0, $n)
      $lines = [Text.Encoding]::UTF8.GetString($buf, 0, $got) -split "`r?`n" | Where-Object { $_.Trim() -ne '' }
      if ($lines) { return @($lines)[-1] } else { return '' }
    } finally { $fs.Dispose() }
  } catch { return '' }
}

# F350: the action a service's task has when it starts its service with no terminal window, or (-Window) the old
# one, the launcher itself. Windows' console host is started with no window and runs scripts\start-windowless.cmd,
# which is handed two plain file names: the launcher's and its log's. Nothing in the line is quoted but the path of
# that script, because the console host passes a quote inside an argument on as \" and cmd.exe does not read that;
# and cmd.exe keeps a quoted program path only when no character of it is one of its own (& ( ) ^ and the like), so
# such a path, or a name that is not a plain file name, is refused by name and nothing is registered.
$Conhost = Join-Path $env:SystemRoot 'System32\conhost.exe'
$Windowless = Join-Path $repo 'scripts\start-windowless.cmd'
function Get-WantedAction($s, [bool]$window) {
  if ($window) { return @{ Execute = $s.Register.Action; Arguments = '' } }
  $launcher = Split-Path -Leaf $s.Register.Action
  $log = Split-Path -Leaf $s.Log
  if (-not (Test-Path -LiteralPath $Windowless)) { return @{ Refusal = "$Windowless is not there: bring the checkout at $repo up to date, or register it with a window: cynco-services.ps1 register $($s.Name) -Window" } }
  if ($Windowless -notmatch '^[A-Za-z]:\\[A-Za-z0-9 ._\\-]+$') { return @{ Refusal = "the path $Windowless holds a character cmd.exe reads as its own; register it with a window: cynco-services.ps1 register $($s.Name) -Window" } }
  if ($launcher -notmatch '^[A-Za-z0-9._-]+\.cmd$' -or $log -notmatch '^[A-Za-z0-9._-]+\.log$') { return @{ Refusal = "its launcher ($launcher) or its log ($log) is not a plain file name" } }
  if ((Split-Path -Parent $s.Register.Action) -ne (Split-Path -Parent $Windowless) -or (Split-Path -Parent $s.Log) -ne "$env:USERPROFILE\.cynco") { return @{ Refusal = "its launcher is not beside start-windowless.cmd, or its log is not in .cynco under the user profile" } }
  return @{ Execute = $Conhost; Arguments = ('--headless cmd.exe /d /c "{0}" {1} {2}' -f $Windowless, $launcher, $log) }
}

$procs = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.ProcessId -ne $ExcludePid }
# -Json: the rows of the status, collected and printed once at the end.
$rows = @()

foreach ($s in $services) {
  if ($s.Remote) {
    # -WhatIf touches nothing, the network included.
    if ($WhatIf) { Write-Output "$($s.Name): runs on the doorman; not asked (-WhatIf)"; continue }
    # A service that lives on the doorman: no task here, only reachability over the tailnet.
    $up = $false
    try { $c = New-Object Net.Sockets.TcpClient; $up = $c.ConnectAsync($s.Remote, $s.Port).Wait(1500) -and $c.Connected; $c.Close() } catch {}
    if ($Json) { $rows += [ordered]@{ name = $s.Name; task = $null; owner = $s.Owner; for = $s.For; ends = $s.Ends; remote = "$($s.Remote):$($s.Port)"; state = $(if ($up) { 'up' } else { 'down' }); registered = $false; registers = $false; pid = $null; since = $null; log = ''; window = 'none' }; continue }
    if ($Action -eq 'status') { Write-Output ("{0,-9} {1,-22} {2}" -f $s.Name, $(if ($up) { "UP on $($s.Remote):$($s.Port)" } else { 'DOWN (doorman)' }), $s.Note) }
    else { Write-Output "$($s.Name): runs on the doorman - use scripts/doorman/deploy.sh (or ssh cynco@$($s.Remote) and docker compose in /opt/doorman/ntfy)" }
    continue
  }
  $task = Get-ScheduledTask -TaskName $s.Task -ErrorAction SilentlyContinue
  # F255: a row's process is one of the images it runs as, with its text in the command line. The text alone let any
  # image through (an editor opened on engine\main.ts was the "engine" that stop engine stopped).
  $proc = $procs | Where-Object { $s.Images -contains $_.Name } | Where-Object { $_.CommandLine -match $s.Match } | Select-Object -First 1
  switch ($Action) {
    'register' {
      if (-not $s.Register) { Write-Output "$($s.Name): registration is owned elsewhere (not this script)"; break }
      $want = Get-WantedAction $s ([bool]$Window)
      # A task that cannot be given the windowless action is said why. A new one is not registered; one that exists keeps its action and still has its priority corrected below.
      if ($want.Refusal) { Write-Output "$($s.Name): $(if ($task) { 'its task keeps its action, which opens a terminal window' } else { 'NOT registered' }): $($want.Refusal)"; if (-not $task) { break } }
      $wantArgs = @{ Execute = "$($want.Execute)" }; if ($want.Arguments) { $wantArgs.Argument = $want.Arguments }
      # F350: a task registered before runs its launcher itself, which opens a terminal window; its action is corrected here, and its next start runs the new one. It is changed on the task as it was read, the object the priority correction below writes too: written by the task's name here, the old action came back with that second write (the review of 2026-12-23).
      if ($task -and -not $want.Refusal) { $has = @($task.Actions)[0]; if ("$($has.Execute)" -ne $want.Execute -or "$($has.Arguments)" -ne $want.Arguments) { $has.Execute = $want.Execute; $has.Arguments = $(if ($want.Arguments) { $want.Arguments } else { $null }); Set-ScheduledTask -InputObject $task | Out-Null; Write-Output "$($s.Name): task '$($s.Task)' $(if ($Window) { 'now opens a terminal window when it starts its service' } else { 'now starts its service with no terminal window' }) - stop and start it for that to take hold" } }
      # F264: a task registered before the priority was set here keeps Task Scheduler's default until it is corrected; its next start runs at the new one.
      if ($task) { $was = [int]$task.Settings.Priority; if ($was -ne $TaskPriority) { $task.Settings.Priority = $TaskPriority; Set-ScheduledTask -InputObject $task | Out-Null; Write-Output "$($s.Name): task '$($s.Task)' already registered; its priority is now $TaskPriority (was $was) - stop and start it for that to take hold" } else { Write-Output "$($s.Name): task '$($s.Task)' already registered" }; break }
      $act = New-ScheduledTaskAction @wantArgs
      $trig = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
      $set = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden -Priority $TaskPriority
      Register-ScheduledTask -TaskName $s.Task -Action $act -Trigger $trig -Settings $set -Description $s.Register.Description | Out-Null
      Write-Output "$($s.Name): registered '$($s.Task)' (at logon)"
    }
    'start' {
      if ($guardRefusal -and $s.Name -eq 'daemon') { Write-Output "daemon: start REFUSED: integrity: $guardRefusal"; $daemonRefused = $true; break }
      if ($proc) { Write-Output "$($s.Name): already running (pid $($proc.ProcessId))"; break }
      if (-not $task) { Write-Output "$($s.Name): task '$($s.Task)' not registered" + $(if ($s.Register) { " - run: cynco-services.ps1 register $($s.Name)" } else { '' }); break }
      # 267014 is SCHED_S_TASK_TERMINATED, which Task Scheduler keeps as the last result of a task that was ended;
      # 2147943691 is the return code its history gives for the program it ended then. A program that exited by itself
      # or was killed leaves its own exit code there. F343: the look answers for a supervisor, so what it cannot
      # establish is a no. A last result that cannot be read (Get-ScheduledTaskInfo answers nothing when the query
      # fails, and nothing read as a number is 0, which is no stop) leaves the task stopped; a task Task Scheduler calls
      # running (its state, or 267009, SCHED_S_TASK_RUNNING) is not started a second time, whether or not its process
      # was listed yet: a start that another script made a moment ago would otherwise be answered "started" here.
      $last = $null
      if ($UnlessStopped) { if ($task.State -eq 'Disabled') { Write-Output "$($s.Name): left stopped: its task is disabled"; break }; try { $last = ($task | Get-ScheduledTaskInfo).LastTaskResult } catch { $last = $null }; if ($null -eq $last) { Write-Output "$($s.Name): left stopped: what Task Scheduler kept of its last run could not be read"; break }; if (@(267014, 2147943691) -contains [int64]$last) { Write-Output "$($s.Name): left stopped: its task was ended on purpose (this script's stop, or End in Task Scheduler)"; break }; if ($task.State -eq 'Running' -or [int64]$last -eq 267009) { Write-Output "$($s.Name): already running (Task Scheduler says its task is running)"; break } }
      # F343: a supervisor never starts a service beside another process in its place. A mission's engine, or one started
      # by hand from Git Bash, runs `bun engine/main.ts` with a forward slash, which the row's Match (the phone engine's
      # own command line, what `stop` ends) does not read; the phone engine started beside it would take its ports or be
      # refused by it (F236). Seat reads either slash, as a path (not `myengine/main.ts`), the way
      # scripts/cynco-engine-sweep.mjs does; a daemon one-shot (--run-task) is in neither. It is any engine of this user,
      # wherever it listens: a command line does not say which port an engine took.
      if ($UnlessStopped -and $s.Seat) { $other = $procs | Where-Object { $s.Images -contains $_.Name -and $_.CommandLine -match $s.Seat } | Select-Object -First 1; if ($other) { Write-Output "$($s.Name): already running (pid $($other.ProcessId)): another engine is in its place"; break } }
      if ($WhatIf) { Write-Output "$($s.Name): would start (-WhatIf)"; break }
      # F343: for the supervisor's log and its notice, what Task Scheduler kept of the run that ended: the program's own
      # exit code (F330: 1 is also what a kill from outside leaves), read above, before the start replaces it. A task
      # that has never run (267011, SCHED_S_TASK_HAS_NOT_RUN) has none to name.
      $ended = ''
      if ($UnlessStopped -and $null -ne $last -and [int64]$last -ne 267011) { $ended = " (its program had ended with exit code $([int64]$last))" }
      # F350: a task that starts its service with no window runs the console host, and Task Scheduler keeps the console
      # host's exit code, which is 0 whatever the service answered (measured 2026-12-23): read as it is, a service that
      # was ended from outside would be reported as one that was asked to quit. The service's own code is in the last
      # line of its log, which scripts\start-windowless.cmd writes when the service has ended by itself. Where the log
      # does not end with that line the code is not known, and that is what is said.
      if ($ended -and "$(@($task.Actions)[0].Execute)" -match '(?i)\\conhost\.exe$') { $tail = $(if ($s.Log) { Get-LastLine $s.Log } else { '' }); if ("$tail" -match '^\[launcher\] \S+ ended with exit code (-?\d+) \((.*)\)\s*$') { $ended = " (its program had ended with exit code $($Matches[1]), at $($Matches[2].Trim()) by the last line of its log)" } else { $ended = " (its program's exit code is not known: its task starts it with no window, which keeps no exit code, and its log does not end with the launcher's line)" } }
      Start-ScheduledTask -TaskName $s.Task
      Write-Output "$($s.Name): started$ended"
    }
    'stop' {
      if ($s.Goodbye -and $proc) {
        # Windows ends a task's process outright. A service that can say it is stopping is asked to
        # first: the box reporter tells the watcher, which then shows this box as not watched and
        # not as gone silent (F232). No answer in ten seconds, and it is stopped anyway.
        Push-Location $repo
        try { & bun --no-install $s.Goodbye --stop | ForEach-Object { Write-Output "$($s.Name): $_" } }
        catch { Write-Output "$($s.Name): could not ask it to stop first ($($_.Exception.Message)); stopping it anyway" }
        finally { Pop-Location }
      }
      $taskRan = [bool]($task -and $task.State -eq 'Running')
      if ($taskRan) { Stop-ScheduledTask -TaskName $s.Task }
      # F255: $proc was listed when this script started; the goodbye and the task stop above may each have ended it
      # since, and its number may be another process's now. So it is opened (the handle keeps the number its own),
      # its start time is compared with the listed creation time, and only the process listed is ended, through that
      # handle; one that is gone, another one, or one that cannot be opened is not stopped.
      # $why is what kept this line from ending the listed process, for the answer below (F318).
      $why = ''
      if ($proc) { try { $h = [System.Diagnostics.Process]::GetProcessById([int]$proc.ProcessId); [void]$h.Handle; if ([math]::Abs(($h.StartTime - $proc.CreationDate).TotalMilliseconds) -lt 5) { $h.Kill(); if (-not $h.WaitForExit(10000)) { $why = 'it was ended through its handle and had not gone after 10 s' } } else { $why = 'the process that has its number now is not the one listed' } } catch { $why = $_.Exception.Message } }
      # F318: "stopped" is said of what is seen gone, never of what was tried. Until 2026-12-08 this branch printed
      # "stopped" for every registered task and every listed process: for a service that was not running, and for a
      # process that could not be opened (one running as administrator, F223) and so was never ended. The listed
      # process is looked for once more, by its number AND its creation time (a number that went to another process
      # is not it): still listed, it is NOT stopped, with why. A task that was not running, with no process listed,
      # is "not running". The exit code is 0 either way, as before: the dispatch and the desk hand-off log the line.
      $still = $proc -and @(Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$proc.ProcessId)" | Where-Object { $_.CreationDate -eq $proc.CreationDate }).Count -gt 0
      if ($still) { Write-Output "$($s.Name): NOT stopped: pid $($proc.ProcessId) is still running ($(if ($why) { $why } else { 'it is still listed after it was ended' }))" }
      elseif ($proc -or $taskRan) { Write-Output "$($s.Name): stopped" }
      else { Write-Output "$($s.Name): not running" }
    }
    default {
      # F350: does this service's task start it with no terminal window. 'opens' is said of a task of this script's whose action is not the windowless one, and of a task this script does not register (the dynasty listener's runs its launcher itself).
      $opens = $false; $cannot = ''
      if ($task) { $has = @($task.Actions)[0]; if ($s.Register) { $want = Get-WantedAction $s $false; $cannot = "$($want.Refusal)"; $opens = [bool]($want.Refusal -or "$($has.Execute)" -ne $want.Execute -or "$($has.Arguments)" -ne $want.Arguments) } else { $opens = "$($has.Execute)" -notmatch '(?i)\\conhost\.exe$' } }
      if ($Json) { $rows += [ordered]@{ name = $s.Name; task = $s.Task; owner = $s.Owner; for = $s.For; ends = $s.Ends; remote = $null; state = $(if (-not $task) { 'not registered' } elseif ($proc) { 'running' } else { 'stopped' }); registered = [bool]$task; registers = [bool]$s.Register; pid = $(if ($proc) { [int]$proc.ProcessId } else { $null }); since = $(if ($proc -and $proc.CreationDate) { $proc.CreationDate.ToUniversalTime().ToString('o') } else { $null }); log = "$($s.Log)"; window = $(if (-not $task) { 'none' } elseif ($opens) { 'opens' } else { 'none' }) }; break }
      $state = if (-not $task) { 'NOT REGISTERED' } elseif ($proc) { "RUNNING (pid $($proc.ProcessId))" } else { 'STOPPED' }
      $last = ''
      # Wave 15 (NOW.md:94): the log's size, so a log growing toward its cap is seen before the daily page.
      $size = ''
      if ($s.Log) {
        $item = Get-Item -LiteralPath $s.Log -ErrorAction SilentlyContinue
        # One form on every Windows (wave 15b): a decimal point and no group separator, whatever the culture.
        $size = if ($item) { '[log ' + ([double]($item.Length / 1MB)).ToString('F1', [System.Globalization.CultureInfo]::InvariantCulture) + ' MiB] ' } else { '[no log] ' }
      }
      # The last line from the last 4 KiB only: Get-Content -Tail reads a log with no line break back to its start
      # (measured 2026-11-24: over 90 s for 3 MiB of one line), and a service log can be gigabytes.
      if ($s.Log -and (Test-Path $s.Log)) { $last = Get-LastLine $s.Log; if ($last.Length -gt 110) { $last = $last.Substring(0, 110) + '...' } }
      Write-Output ("{0,-9} {1,-22} {2}{3}" -f $s.Name, $state, $size, $last)
      # F264: a task of this script's that would start below normal priority is said, with what corrects it.
      if ($task -and $s.Register -and [int]$task.Settings.Priority -gt 6) { Write-Output ("{0,-9} priority: {1}, below normal (Task Scheduler's default): a busy PC starves this service - run: cynco-services.ps1 register {2}, then stop and start it" -f '', [int]$task.Settings.Priority, $s.Name) }
      # F350: a task of this script's that would still open a terminal window is said, with what corrects it.
      if ($opens -and $s.Register) { if ($cannot) { Write-Output ("{0,-9} window: this service opens a terminal window when it starts, and register cannot change that here: {1}" -f '', $cannot) } else { Write-Output ("{0,-9} window: this service opens a terminal window when it starts - run: cynco-services.ps1 register {1}, then stop and start it" -f '', $s.Name) } }
      # Wave 15 (NOW.md:91): the rotation's own refusal or failure line, which the launcher writes beside the log.
      if ($s.Log) {
        $rot = $s.Log -replace '\.log$', '.rotate.log'
        $rl = if (Test-Path -LiteralPath $rot) { Get-LastLine $rot } else { $null }
        if ($rl) { Write-Output ("{0,-9} rotation: {1}" -f '', $rl) }
      }
    }
  }
}
if ($Json) { Write-Output (ConvertTo-Json -InputObject ([ordered]@{ services = @($rows) }) -Depth 4 -Compress) }
if ($daemonRefused) { exit 3 }
