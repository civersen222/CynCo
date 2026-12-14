@echo off
rem CynCo box reporter (Task Scheduler, at logon): this PC tells the watcher on the doorman what
rem it is doing: awake and asleep with what woke it, each GPU, what model is loaded and whether
rem anything uses it, who holds the GPU, which services answer, the owner's idle time, job runs.
rem It is a process of its own, not part of the engine; it listens on nothing and changes nothing
rem (docs/decisions/2026-11-11-metasystem-design.md, slice 1; engine\power\CLAUDE.md).
rem The watcher's address: LOCALCODE_WATCHER_URL, the doorman's tailnet address unless already set.
rem Registered/started/stopped by scripts\cynco-services.ps1 (service name: watch).
if "%LOCALCODE_WATCHER_URL%"=="" set LOCALCODE_WATCHER_URL=http://100.110.117.10:9171
cd /d C:\Users\civer\localcode
rem Wave 15: the rotation's own refusal or failure line goes to box-reporter.rotate.log; Task Scheduler drops
rem standard error, and redirecting it to the log itself would hold the log open so it is never rotated.
call "%~dp0rotate-log.cmd" "%USERPROFILE%\.cynco\box-reporter.log" 2>> "%USERPROFILE%\.cynco\box-reporter.rotate.log"
bun --no-install engine\power\reporter\main.ts >> "%USERPROFILE%\.cynco\box-reporter.log" 2>&1 & call exit /b %%errorlevel%%
rem F331: the line above ends the script itself. cmd.exe reads a batch file again after every command, from the byte
rem it had reached, so without that ending a launcher replaced by a pull while its service ran went on in the NEW file
rem once the service ended. The exit code stays the service's own, which Task Scheduler keeps as the task's last
rem result: call reads errorlevel when the service has ended (a bare exit /b answers 0, measured 2026-12-14).
rem These remarks stand below the line on purpose, and nothing may be put above it in the same change: a shell that
rem started the text of before reads on from where that text ended, which is inside the ending, and leaves with it.
