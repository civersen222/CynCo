@echo off
rem CynCo embedding server (Task Scheduler, at logon): our own llama-server serving the
rem nomic-embed-text GGUF on 127.0.0.1:9165 for every engine's project/code index
rem (LOCALCODE_EMBED_BASE_URL=http://127.0.0.1:9165, LOCALCODE_EMBED_API=openai,
rem LOCALCODE_EMBED_MODEL=nomic-embed-text as permanent user variables). CPU only (-ngl 0):
rem a 137M-parameter model needs no GPU, and the GPU must stay cold while the box idles
rem (docs/decisions/2026-11-08-wakefulness-design.md). Replaces Ollama on this PC, which
rem served nothing else (docs/decisions/2026-11-08-embeddings-own-llama-server.md, F187).
rem Registered/started/stopped by scripts\cynco-services.ps1 (service name: embed).
rem The models folder: LOCALCODE_MODELS_DIR when it is set, else .cynco\models under the user profile.
rem The engine's own rule (modelsDir in engine\paths.ts) also follows CYNCO_HOME; this script does not:
rem it serves the logon task, which has none. The value is quoted wherever it is set or used (a folder
rem name may hold & or ^), and one that is not a full path below a drive letter is refused, as the
rem engine refuses it. The embedding GGUF sits in the root of that folder.
rem Wave 15: the rotation's own refusal or failure line goes to embed-server.rotate.log; Task Scheduler drops
rem standard error, and redirecting it to the log itself would hold the log open so it is never rotated.
call "%~dp0rotate-log.cmd" "%USERPROFILE%\.cynco\embed-server.log" 2>> "%USERPROFILE%\.cynco\embed-server.rotate.log"
if not defined LOCALCODE_MODELS_DIR set "LOCALCODE_MODELS_DIR=%USERPROFILE%\.cynco\models"
if not "%LOCALCODE_MODELS_DIR:~1,2%"==":\" goto not_full
set "CYNCO_EMBED_MODEL=%LOCALCODE_MODELS_DIR%\nomic-embed-text-v1.5.f16.gguf"
if exist "%CYNCO_EMBED_MODEL%" goto model_ok
echo [embed] REFUSING to start: "%CYNCO_EMBED_MODEL%" does not exist. LOCALCODE_MODELS_DIR names the models folder; unset means .cynco\models under the user profile. >> "%USERPROFILE%\.cynco\embed-server.log"
exit /b 1
:not_full
echo [embed] REFUSING to start: LOCALCODE_MODELS_DIR "%LOCALCODE_MODELS_DIR%" is not a full path below a drive letter. >> "%USERPROFILE%\.cynco\embed-server.log"
exit /b 1
:model_ok
echo [embed] model "%CYNCO_EMBED_MODEL%" >> "%USERPROFILE%\.cynco\embed-server.log"
rem F242: with the prompt cache on (default 8192 MiB) every embedding request printed the whole
rem cache list, 12,059 lines a request by the time this log reached 26 GB. An embedding server has
rem no use for that cache, so it is off (--cache-ram 0); -lv 2 keeps warnings and errors.
rem F91 (--ctx-size, --ctx-checkpoints and --cache-ram are one decision) governs the chat server;
rem this server has no checkpoints, so 0 here is not a hand-set budget.
rem F268: -ngl 0 keeps the model's layers off the graphics card, and the CUDA runtime of this build
rem still started on it: 662 MiB of this server sat on the card (measured 2026-11-30; 432 MiB with
rem --device none), on a card the chat model fills to within 1 GiB. With the card hidden from CUDA
rem the server holds none of it and answers embeddings as before (measured the same day).
set "CUDA_VISIBLE_DEVICES=-1"
rem F330: the server runs from a copy of llama-server.exe under a name of its own. Ollama's Windows installer runs
rem taskkill /f /t /im "llama-server.exe" before it replaces its files, and Ollama's app updates itself right after a
rem logon: it ended this server on 2026-11-11, 2026-12-04 and 2026-12-12, each time within a minute of the logon, with
rem exit code 1, and Task Scheduler does not start a task again for an exit code. The executable is a 10 KB stub, and
rem its libraries are found beside it, so the copy stays in the same folder; it is made again only when the build's
rem own file differs. Where it cannot be made the server starts under the old name: serving comes first.
set "CYNCO_EMBED_BIN=%USERPROFILE%\.cynco\bin"
set "CYNCO_EMBED_EXE=%CYNCO_EMBED_BIN%\cynco-embed-server.exe"
if exist "%CYNCO_EMBED_EXE%\" goto no_copy
fc /b "%CYNCO_EMBED_BIN%\llama-server.exe" "%CYNCO_EMBED_EXE%" >nul 2>&1
if not errorlevel 1 goto exe_ok
copy /y "%CYNCO_EMBED_BIN%\llama-server.exe" "%CYNCO_EMBED_EXE%" >nul 2>&1
if not errorlevel 1 goto exe_ok
:no_copy
echo [embed] could not make cynco-embed-server.exe beside llama-server.exe; starting as llama-server.exe, which another program's installer can end by that name (F330) >> "%USERPROFILE%\.cynco\embed-server.log"
set "CYNCO_EMBED_EXE=%CYNCO_EMBED_BIN%\llama-server.exe"
:exe_ok
rem F330: the server asks for a key. It listens on 127.0.0.1 only, and a web page open in a browser on this PC is
rem inside that: without a key it answered any origin. The key is minted here once, 64 hex digits, into
rem .cynco\embed-server.key under the user profile; every engine of this user reads it there (embedKeyFile in
rem engine\paths.ts) and sends it. The server is told the file, never the key on its command line. /health answers
rem without it, for the box reporter and the daemon's watch. To replace it: delete the file, then stop and start embed.
rem Where no key can be made the server starts open, as it did before: serving comes first.
set "CYNCO_EMBED_KEY=%USERPROFILE%\.cynco\embed-server.key"
if not exist "%CYNCO_EMBED_KEY%" goto mint
for %%F in ("%CYNCO_EMBED_KEY%") do if %%~zF GEQ 64 goto key_ok
:mint
powershell -NoProfile -NonInteractive -Command "$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [IO.File]::WriteAllText($env:CYNCO_EMBED_KEY, (-join ($b | ForEach-Object { $_.ToString('x2') })) + [char]10)" <nul >nul 2>&1
if not exist "%CYNCO_EMBED_KEY%" goto no_key
for %%F in ("%CYNCO_EMBED_KEY%") do if %%~zF GEQ 64 goto key_ok
:no_key
echo [embed] no key: "%CYNCO_EMBED_KEY%" could not be written, so any program or web page on this PC can ask this server (F330) >> "%USERPROFILE%\.cynco\embed-server.log"
goto start
:key_ok
set "LLAMA_ARG_API_KEY_FILE=%CYNCO_EMBED_KEY%"
:start
"%CYNCO_EMBED_EXE%" --embeddings -m "%CYNCO_EMBED_MODEL%" --host 127.0.0.1 --port 9165 --pooling mean -c 2048 -b 2048 -ub 2048 -ngl 0 --threads 4 --no-webui --cache-ram 0 -lv 2 >> "%USERPROFILE%\.cynco\embed-server.log" 2>&1 & call exit /b %%errorlevel%%
rem F331: the line above ends the script itself. cmd.exe reads a batch file again after every command, from the byte
rem it had reached, so without that ending a launcher replaced by a pull while its service ran went on in the NEW file
rem once the service ended. The exit code stays the service's own, which Task Scheduler keeps as the task's last
rem result: call reads errorlevel when the service has ended (a bare exit /b answers 0, measured 2026-12-14).
rem These remarks stand below the line on purpose, and nothing may be put above it in the same change: a shell that
rem started the text of before reads on from where that text ended, which is inside the ending, and leaves with it.
