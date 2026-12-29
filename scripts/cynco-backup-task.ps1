# The nightly backup's Task Scheduler task: every day at 03:00 it runs scripts\backup-nightly.cmd with no terminal
# window (engine\backup\run.ts, which only copies). Run this from the main checkout: the task runs the checkout it was
# registered from.
#
#   scripts\cynco-backup-task.ps1                      status (default): the task, its next run and its last run
#   scripts\cynco-backup-task.ps1 register             create the task; one that exists is left as it is
#   scripts\cynco-backup-task.ps1 register -WhatIf     say what register would create, and create nothing
#   scripts\cynco-backup-task.ps1 unregister           remove the task (and no other); the copies and the log stay
#   scripts\cynco-backup-task.ps1 unregister -WhatIf   say what unregister would remove, and remove nothing
#
# It is not a row of cynco-services.ps1 on purpose: that script's `start` starts every stopped service, which would
# start a backup, and its `status` would call a job that ran and ended "STOPPED".
# Exit codes: 0 done, or nothing to do; 1 refused, or Task Scheduler refused; 2 a command line it does not accept.
# ASCII only: Windows PowerShell 5.1 reads this file as ANSI.
param(
  [ValidateSet('status', 'register', 'unregister')] [string] $Action = 'status',
  [switch] $WhatIf
)

$TaskName = 'CynCo nightly backup'
$Launcher = 'backup-nightly.cmd'
$Log = 'backup.log'
if ($WhatIf -and $Action -eq 'status') { Write-Output '-WhatIf applies to register and unregister only'; exit 2 }

# Task Scheduler's root folder only, where register puts it.
$task = Get-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction SilentlyContinue

if ($Action -eq 'status') {
  if (-not $task) { Write-Output "'$TaskName' is not registered"; exit 0 }
  Write-Output "'$TaskName' is registered: $($task.State)"
  $does = @($task.Actions)[0]
  Write-Output "runs:     $($does.Execute) $($does.Arguments)"
  try {
    $info = Get-ScheduledTaskInfo -TaskName $TaskName -TaskPath '\' -ErrorAction Stop
    $next = if ($info.NextRunTime) { $info.NextRunTime.ToString('yyyy-MM-dd HH:mm') } else { 'none' }
    Write-Output "next run: $next"
    # 267011 is SCHED_S_TASK_HAS_NOT_RUN; the time beside it is a made-up one in 1999.
    if (-not $info.LastRunTime -or [int64]$info.LastTaskResult -eq 267011) { Write-Output 'last run: never'; exit 0 }
    Write-Output "last run: $($info.LastRunTime.ToString('yyyy-MM-dd HH:mm')), last result $($info.LastTaskResult)"
    Write-Output "Task Scheduler's result is the console host's, 0 even when the backup failed: the backup's own exit code is in the last line of $Log, in .cynco under the user profile"
  } catch { Write-Output "its runs could not be read: $($_.Exception.Message)" }
  exit 0
}

if ($Action -eq 'unregister') {
  if (-not $task) { Write-Output "there is no task named '$TaskName'; nothing to remove"; exit 0 }
  if ($WhatIf) { Write-Output "would remove '$TaskName'"; exit 0 }
  try { Unregister-ScheduledTask -TaskName $TaskName -TaskPath '\' -Confirm:$false -ErrorAction Stop } catch { Write-Output "NOT removed: $($_.Exception.Message)"; exit 1 }
  Write-Output "removed '$TaskName'"
  exit 0
}

# register. The task keeps pointing at the folder it was registered from, and a worktree is removed when its work is done.
$here = [IO.Path]::GetFullPath($PSScriptRoot)
if ("$here\" -match '\\\.claude\\worktrees\\|\\\.worktrees\\') { Write-Output "NOT registered: $here is a worktree, which will be removed one day; run this from the main checkout"; exit 1 }
# The action is the one scripts\cynco-services.ps1 gives a service (F350): Windows' console host, started with no
# window, runs start-windowless.cmd, which is handed two plain file names. A path that holds a character of
# cmd.exe's own (& ( ) ^ and the like) would not be read as a path there, so it is refused.
$windowless = Join-Path $here 'start-windowless.cmd'
foreach ($needed in $windowless, (Join-Path $here $Launcher)) { if (-not (Test-Path -LiteralPath $needed)) { Write-Output "NOT registered: $needed is not there: bring this checkout up to date"; exit 1 } }
if ($windowless -notmatch '^[A-Za-z]:\\[A-Za-z0-9 ._\\-]+$') { Write-Output "NOT registered: the path $windowless holds a character cmd.exe reads as its own"; exit 1 }
$conhost = Join-Path $env:SystemRoot 'System32\conhost.exe'
$arguments = '--headless cmd.exe /d /c "{0}" {1} {2}' -f $windowless, $Launcher, $Log

if ($task) { Write-Output "'$TaskName' is already registered and was left as it is; to write it again: unregister, then register"; exit 0 }
if ($WhatIf) { Write-Output "would register '$TaskName' (every day at 03:00), running: $conhost $arguments"; exit 0 }

# The first run is the next 03:00, never one already past: with StartWhenAvailable a start time in the past could be
# taken for a missed night and run at once.
$at = [datetime]::Today.AddHours(3)
if ($at -le (Get-Date)) { $at = $at.AddDays(1) }
try {
  # No principal, as in cynco-services.ps1: it runs as the signed-in user. Nothing here wakes the PC. Priority 7 is
  # Task Scheduler's own default, below normal: a copy in the night gives way to everything else.
  $act = New-ScheduledTaskAction -Execute $conhost -Argument $arguments -ErrorAction Stop
  $trig = New-ScheduledTaskTrigger -Daily -At $at -ErrorAction Stop
  $set = New-ScheduledTaskSettingsSet -Hidden -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 6) -Priority 7 -MultipleInstances IgnoreNew -ErrorAction Stop
  Register-ScheduledTask -TaskName $TaskName -Action $act -Trigger $trig -Settings $set -Description 'CynCo nightly backup: copies the folders named in the backup settings to the share; deletes and changes nothing on this PC' -ErrorAction Stop | Out-Null
} catch { Write-Output "NOT registered: $($_.Exception.Message)"; exit 1 }
Write-Output "registered '$TaskName' (every day at 03:00)"
exit 0
