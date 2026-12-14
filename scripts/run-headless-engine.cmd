@echo off
rem CynCo headless phone engine (Task Scheduler, at logon): the dashboard behind the doorman.
rem Starts COLD — the model loads on the first message and unloads after 15 min idle
rem (docs/decisions/2026-11-08-wakefulness-design.md, slice 2). LOCALCODE_DASHBOARD_HOST is the
rem permanent user variable (127.0.0.1,<tailscale ip>), so the phone listener binds too.
rem Registered/started/stopped by scripts\cynco-services.ps1 (service name: engine).
set LOCALCODE_PROVIDER=llama-cpp
set LOCALCODE_LLAMA_LAZY=true
rem No brain sidecar / activation tap on the phone engine (nobody watches the Brain tab from a phone).
set LOCALCODE_BRAIN=off
rem The model this engine serves is the owner's last choice: the dashboard's model list and /model keep it in
rem %USERPROFILE%\.cynco\serving-profile.json, and the engine reads that file at its start (engine\llama\servingChoice.ts,
rem slice M3 of docs\decisions\2026-12-03-model-choice-design.md). A LOCALCODE_PROFILE set before this script runs
rem outranks the file. Until a choice has been made here this engine starts on profiles\qwen4-nvfp4.yaml (Qwen4-35B-A3B
rem NVFP4, the owner's word of 2026-12-08): the next line names it only while the file does not exist, so the first choice
rem made in the list is the last word this line has. With the file deleted and this line taken out, the engine
rem serves profiles\default.yaml (Qwen3.8-27B).
if "%LOCALCODE_PROFILE%"=="" if not exist "%USERPROFILE%\.cynco\serving-profile.json" set LOCALCODE_PROFILE=qwen4-nvfp4
if "%LOCALCODE_LLAMA_IDLE_UNLOAD_MS%"=="" set LOCALCODE_LLAMA_IDLE_UNLOAD_MS=900000
rem While a daemon one-shot owns the 5090, answer on the 4070 Ti Super box's Ollama (slice 2b).
if "%LOCALCODE_FALLBACK_URL%"=="" set LOCALCODE_FALLBACK_URL=http://192.168.0.47:11434
if "%LOCALCODE_FALLBACK_MODEL%"=="" set LOCALCODE_FALLBACK_MODEL=qwen3:14b
rem Tell the phone when an approval or a question waits with nobody connected (engine\daemon\waitPush.ts).
rem Same ntfy the daemon uses, on the doorman; set CYNCO_NTFY_URL to another address to move it.
if "%CYNCO_NTFY_URL%"=="" set CYNCO_NTFY_URL=http://100.110.117.10:8090
cd /d C:\Users\civer\localcode
rem Wave 15: the rotation's own refusal or failure line goes to engine-headless.rotate.log; Task Scheduler drops
rem standard error, and redirecting it to the log itself would hold the log open so it is never rotated.
call "%~dp0rotate-log.cmd" "%USERPROFILE%\.cynco\engine-headless.log" 2>> "%USERPROFILE%\.cynco\engine-headless.rotate.log"
bun --no-install engine\main.ts >> "%USERPROFILE%\.cynco\engine-headless.log" 2>&1 & call exit /b %%errorlevel%%
rem F331: the line above ends the script itself. cmd.exe reads a batch file again after every command, from the byte
rem it had reached, so without that ending a launcher replaced by a pull while its service ran went on in the NEW file
rem once the service ended. The exit code stays the service's own, which Task Scheduler keeps as the task's last
rem result: call reads errorlevel when the service has ended (a bare exit /b answers 0, measured 2026-12-14).
rem These remarks stand below the line on purpose, and nothing may be put above it in the same change: a shell that
rem started the text of before reads on from where that text ended, which is inside the ending, and leaves with it.
