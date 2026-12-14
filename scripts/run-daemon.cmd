@echo off
rem CynCo liveness daemon (Task Scheduler, at logon): triggers, one-shots, phone commands, and the
rem hourly page for an oversized service log. It loads no model itself (engine\daemon\main.ts).
rem The daemon requires CYNCO_NTFY_URL: the doorman's address unless already set. A token, when the
rem server needs one, is the permanent user variable CYNCO_NTFY_TOKEN and is never written here.
rem Registered/started/stopped by scripts\cynco-services.ps1 (service name: daemon).
rem What it can touch besides starting the daemon: scripts\rotate-log.cmd renames daemon.log to
rem daemon.log.1 in the same folder when it is over 50 MiB (F242), and nothing else.
if "%CYNCO_NTFY_URL%"=="" set CYNCO_NTFY_URL=http://100.110.117.10:8090
set LOCALCODE_PROVIDER=llama-cpp
rem The doorman address the wake schedule is sent to, and the daemon's own profile, as the launcher
rem this one replaced set them (decision sheet item 18): without the first the PC is not woken for a
rem pass, and without the second a one-shot runs on default.yaml instead of daemon.yaml.
if "%CYNCO_DOORMAN_URL%"=="" set CYNCO_DOORMAN_URL=http://100.110.117.10:9170
if "%LOCALCODE_PROFILE%"=="" set LOCALCODE_PROFILE=daemon
cd /d "%~dp0.."
rem Wave 15: the rotation's own refusal or failure line goes to daemon.rotate.log; Task Scheduler drops
rem standard error, and redirecting it to the log itself would hold the log open so it is never rotated.
call "%~dp0rotate-log.cmd" "%USERPROFILE%\.cynco\daemon.log" 2>> "%USERPROFILE%\.cynco\daemon.rotate.log"
bun --no-install engine\daemon\main.ts >> "%USERPROFILE%\.cynco\daemon.log" 2>&1 & call exit /b %%errorlevel%%
rem F331: the line above ends the script itself. cmd.exe reads a batch file again after every command, from the byte
rem it had reached, so without that ending a launcher replaced by a pull while its service ran went on in the NEW file
rem once the service ended. The exit code stays the service's own, which Task Scheduler keeps as the task's last
rem result: call reads errorlevel when the service has ended (a bare exit /b answers 0, measured 2026-12-14).
rem These remarks stand below the line on purpose, and nothing may be put above it in the same change: a shell that
rem started the text of before reads on from where that text ended, which is inside the ending, and leaves with it.
