@echo off
rem Runs one CynCo service launcher with no terminal window (F343): scripts\start-windowless.cmd <launcher> <log>
rem   <launcher>  a launcher's file name in this folder, for example run-daemon.cmd
rem   <log>       its log's file name under .cynco in the user profile, for example daemon.log
rem
rem It is what a service's Task Scheduler task runs, through Windows' own console host started with no window:
rem   conhost.exe --headless cmd.exe /d /c "<this file>" <launcher> <log>
rem scripts\cynco-services.ps1 register writes that action. The launcher and everything it starts share a console
rem that has no window, so nothing appears on the desktop and nothing is there to close by accident.
rem
rem Both names are plain file names on purpose. The console host passes its command line on with any quote inside
rem an argument written as \", which cmd.exe does not read (measured 2026-12-23: a quoted log path with a space in it
rem was never written). Two plain names need no quotes at all; the folders come from this file's own place and from
rem USERPROFILE, quoted here.
rem
rem The console host answers 0 whatever its program answered (measured the same day: 0 for a program that exited
rem 7), so the task's last result no longer carries the service's exit code. The line below writes it to the
rem service's log instead, when the service has ended by itself. A service that is stopped leaves no such line:
rem its shell is ended with it.
rem
rem One command line, as in the launchers (F331): cmd.exe parses it whole before the service starts and leaves on
rem it, so a pull that replaces this file while a service runs is never read by that service's shell.
call "%~dp0%~1" & call echo [launcher] %~1 ended with exit code %%errorlevel%% (%%date%% %%time%%) >> "%USERPROFILE%\.cynco\%~2" & exit /b
