@echo off
rem CynCo nightly backup (Task Scheduler, every day at 03:00): one run of engine\backup\run.ts, which copies the
rem folders named in .cynco\backup\config.json to the share and ends. It only copies.
rem Registered and removed by scripts\cynco-backup-task.ps1, which starts it through scripts\start-windowless.cmd:
rem that writes one line with the exit code to the log after this script has ended. What the backup prints is sent
rem to the log here, as in every launcher.
rem Not named run-*.cmd: that name is kept for the services that stay up (scripts\cynco-services.ps1).
cd /d "%~dp0.."
rem The rotation's own refusal or failure line goes to backup.rotate.log: redirecting it to the log itself would hold
rem the log open, so it is never rotated.
call "%~dp0rotate-log.cmd" "%USERPROFILE%\.cynco\backup.log" 2>> "%USERPROFILE%\.cynco\backup.rotate.log"
bun --no-install engine\backup\run.ts >> "%USERPROFILE%\.cynco\backup.log" 2>&1 & call exit /b %%errorlevel%%
rem F331: the line above ends the script itself, with the backup's own exit code, so a pull that replaces this file
rem while a backup runs is never read by the shell that runs it. No command may be put below it.
