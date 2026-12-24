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
  [switch] $UnlessStopped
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
  @{ Name = 'engine';   Task = 'CynCo headless engine';     Match = 'engine\\main\.ts(?!.*--run-task)'; Seat = '(^|[\s"''\\/])engine[\\/]main\.ts(?=["''\s]|$)(?!.*--run-task)'; Images = @('bun.exe'); Log = "$env:USERPROFILE\.cynco\engine-headless.log"; Register = @{ Action = (Join-Path $repo 'scripts\run-headless-engine.cmd'); Description = 'CynCo headless phone engine: dashboard behind the doorman, cold GPU until a message needs the model' } },
  @{ Name = 'embed';    Task = 'CynCo embed server';        Match = '(cynco-embed-server|llama-server).*--embeddings.*--port 9165\b'; Images = @('cynco-embed-server.exe', 'llama-server.exe'); Log = "$env:USERPROFILE\.cynco\embed-server.log"; Register = @{ Action = (Join-Path $repo 'scripts\run-embed-server.cmd'); Description = 'CynCo embedding server: llama-server --embeddings on 127.0.0.1:9165 (nomic-embed-text, CPU) for every engine''s project and code index' } },
  @{ Name = 'daemon';   Task = 'CynCo liveness daemon';     Match = 'engine\\daemon\\main'; Images = @('bun.exe'); Log = "$env:USERPROFILE\.cynco\daemon.log"; Register = @{ Action = (Join-Path $repo 'scripts\run-daemon.cmd'); Description = 'CynCo liveness daemon: triggers, one-shots, phone commands, and the hourly page for an oversized service log' } },
  @{ Name = 'watch';    Task = 'CynCo box reporter';        Match = 'engine\\power\\reporter\\main'; Images = @('bun.exe'); Log = "$env:USERPROFILE\.cynco\box-reporter.log"; Goodbye = 'engine\power\reporter\main.ts'; Register = @{ Action = (Join-Path $repo 'scripts\run-box-reporter.cmd'); Description = 'CynCo box reporter: pushes this PC''s state (awake and asleep, GPUs, model, services, jobs) to the watcher on the doorman; listens on nothing, changes nothing' } },
  @{ Name = 'ntfy';     Remote = '100.110.117.10'; Port = 8090; Note = 'on the doorman (docker compose, /opt/doorman/ntfy)' },
  @{ Name = 'listener'; Task = 'Dynasty approval listener'; Match = 'approval_listener\.py'; Images = @('python.exe', 'pythonw.exe'); Log = '' }
)
if ($Only) { $services = $services | Where-Object { $_.Name -eq $Only }; if (-not $services) { Write-Error "no service named '$Only' (engine, embed, daemon, watch, ntfy, listener)"; exit 2 } }

if ($WhatIf -and $Action -ne 'start') { Write-Error '-WhatIf applies to start only'; exit 2 }
if ($UnlessStopped -and $Action -ne 'start') { Write-Error '-UnlessStopped applies to start only'; exit 2 }
# F242: under the integrity latch (or with no usable guard folder) the daemon is not started. Every
# other service starts, with one warning line: the dashboard must be reachable exactly then.
$guardRefusal = $null
$daemonRefused = $false
# The plain status shows the integrity latch too (review of wave 5): with the daemon down, nothing else
# on this PC says that a latch stands.
if ($Action -eq 'start' -or $Action -eq 'status') {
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

$procs = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.ProcessId -ne $ExcludePid }

foreach ($s in $services) {
  if ($s.Remote) {
    # -WhatIf touches nothing, the network included.
    if ($WhatIf) { Write-Output "$($s.Name): runs on the doorman; not asked (-WhatIf)"; continue }
    # A service that lives on the doorman: no task here, only reachability over the tailnet.
    $up = $false
    try { $c = New-Object Net.Sockets.TcpClient; $up = $c.ConnectAsync($s.Remote, $s.Port).Wait(1500) -and $c.Connected; $c.Close() } catch {}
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
      # F264: a task registered before the priority was set here keeps Task Scheduler's default until it is corrected; its next start runs at the new one.
      if ($task) { $was = [int]$task.Settings.Priority; if ($was -ne $TaskPriority) { $task.Settings.Priority = $TaskPriority; Set-ScheduledTask -InputObject $task | Out-Null; Write-Output "$($s.Name): task '$($s.Task)' already registered; its priority is now $TaskPriority (was $was) - stop and start it for that to take hold" } else { Write-Output "$($s.Name): task '$($s.Task)' already registered" }; break }
      $act = New-ScheduledTaskAction -Execute $s.Register.Action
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
      # Wave 15 (NOW.md:91): the rotation's own refusal or failure line, which the launcher writes beside the log.
      if ($s.Log) {
        $rot = $s.Log -replace '\.log$', '.rotate.log'
        $rl = if (Test-Path -LiteralPath $rot) { Get-LastLine $rot } else { $null }
        if ($rl) { Write-Output ("{0,-9} rotation: {1}" -f '', $rl) }
      }
    }
  }
}
if ($daemonRefused) { exit 3 }
