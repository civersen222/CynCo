# Every terminal window on this PC, with the programs in it, and three things done to one of them: hide, show, close.
# The dashboard's Windows tab reads and acts through this script (engine\dashboard\windowsApi.ts), and it can be run
# by hand when the engine is down (F350).
#
#   scripts\cynco-windows.ps1                 the windows as lines, for a person
#   scripts\cynco-windows.ps1 list -Json      the same reading as one JSON document
#   scripts\cynco-windows.ps1 hide  -Hwnd <n> -ProcessId <n> -Started <text>
#   scripts\cynco-windows.ps1 show  -Hwnd <n> -ProcessId <n> -Started <text>
#   scripts\cynco-windows.ps1 close -Hwnd <n> -ProcessId <n> -Started <text>
#
# What a terminal window is here: a Windows Terminal window, a classic console window, or a Git Bash (mintty) window.
# A window is listed whether it is on screen, minimized or hidden.
#
# How a window is tied to the programs in it. A console is asked itself: this process attaches to the console of a
# program for a moment (AttachConsole), reads which window that console has (GetConsoleWindow) and which programs
# share it (GetConsoleProcessList), and lets go. Windows Terminal owns the window of each console it shows, so the
# console's window names the Terminal window. Nothing is matched by title or by start time: on 2026-12-23 two
# programs in two windows had started in the same second, and three of seven consoles named their host and not
# their program as the window's owner. A Git Bash window is the one window no console names: its own program
# (mintty) draws it, and the programs in it talk to it through Git's own terminals, which Windows does not see
# (measured 2026-12-23: a program started in one had no console, and its parent by Windows' count was not mintty).
# Such a window is listed with mintty alone, and what runs in it is not read. A program that runs as
# administrator or as the system cannot be asked from
# an ordinary shell, and the answer does not tell it from a program with no console (measured the same day: "the
# handle is invalid" for both). So a terminal window none of whose programs could be asked is listed with no
# program, which the page reads as "could not be read", and every program of this session whose command line
# Windows does not show an ordinary shell is named under `unreadable`. Nothing is guessed at.
#
# hide, show and close act on the window only while it is still that program's: -ProcessId and -Started are what
# `list` said of a program in it (a process number goes to another program once its own has ended, as does a window
# number). hide and show change what is on screen and end nothing. close asks the window to close, which is what
# its X does: the programs in it are ended by Windows. This script closes whatever terminal window it is told to.
# That a CynCo service's window is not closed, and the service stopped by scripts\cynco-services.ps1 instead, is
# the dashboard's rule (engine\dashboard\windowsApi.ts); at a terminal it is the owner's own choice.
#
# A window's title and every command line are shown with what looks like a secret taken out (Hide-Secrets): a
# console's title is often the command that runs in it.
#
# It answers one line for an action: "hidden", "shown", "closed", or "NOT done: <why>" with exit code 3.
# Keep every string literal ASCII: Windows PowerShell 5.1 reads this file as ANSI.
param(
  [ValidateSet('list', 'hide', 'show', 'close')] [string] $Action = 'list',
  [long] $Hwnd = 0,
  [int] $ProcessId = 0,
  [string] $Started = '',
  [switch] $Json
)
$ErrorActionPreference = 'Stop'

# The reading and every action detach this process from its own console. Run by hand, that console is the window
# the owner is typing in, so the work is then done in a child whose output is a pipe, and its lines are passed on.
# The lines for a person are always made from a child's JSON.
if (($Action -eq 'list' -and -not $Json) -or -not [Console]::IsOutputRedirected) {
  $pass = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath, $Action)
  if ($Hwnd) { $pass += @('-Hwnd', "$Hwnd") }
  if ($ProcessId) { $pass += @('-ProcessId', "$ProcessId") }
  if ($Started) { $pass += @('-Started', $Started) }
  if ($Action -ne 'list') { & powershell @pass | ForEach-Object { Write-Output $_ }; exit $LASTEXITCODE }
  $out = & powershell @pass -Json
  if ($LASTEXITCODE -ne 0 -or -not $out) { Write-Output 'the windows could not be read'; exit 1 }
  if ($Json) { Write-Output $out; exit 0 }
  $doc = ($out -join "`n") | ConvertFrom-Json
  $when = { param($iso) if ($iso) { ([datetime]$iso).ToLocalTime().ToString('yyyy-MM-dd HH:mm') } else { '?' } }
  Write-Output ("Terminal windows: {0}" -f @($doc.windows).Count)
  foreach ($w in @($doc.windows)) {
    Write-Output ("  {0,-9} {1,-16} hwnd {2}  ""{3}""" -f $w.state, $w.host, $w.hwnd, $w.title)
    foreach ($c in @($w.consoles)) {
      $from = (@($c.chain) | ForEach-Object { $_.name }) -join ' <- '
      Write-Output ("            {0} [{1}] since {2}{3}" -f $c.root.name, $c.root.pid, (& $when $c.root.started), $(if ($from) { "  started by: $from" } else { '  its starter has ended' }))
      Write-Output ("            {0}" -f $c.root.cmd)
      $others = @($c.clients | Where-Object { $_.pid -ne $c.root.pid } | ForEach-Object { $_.name }) -join ', '
      if ($others) { Write-Output ("            running in it: {0}" -f $others) }
      Write-Output ("            to act on it: cynco-windows.ps1 hide|show|close -Hwnd {0} -ProcessId {1} -Started {2}" -f $w.hwnd, $c.root.pid, $c.root.started)
    }
    if (-not @($w.consoles).Count) { Write-Output '            the programs in it could not be read' }
  }
  Write-Output ("Programs with a console and no window: {0}" -f @($doc.background).Count)
  if (@($doc.unreadable).Count) { Write-Output ("Could not be read (they run as administrator or as the system): {0}" -f ((@($doc.unreadable) | ForEach-Object { $_.name } | Sort-Object -Unique) -join ', ')) }
  exit 0
}

# From here on the output is a pipe or a file. The stream is opened before the console is let go of, so the answer
# is written to where this process was told to write, whatever happens to its console handles meanwhile.
$stdout = [Console]::OpenStandardOutput()
function Write-Answer([string]$text) {
  $bytes = [Text.Encoding]::UTF8.GetBytes($text + "`n")
  $stdout.Write($bytes, 0, $bytes.Length); $stdout.Flush()
}

Add-Type @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class CynCoWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool FreeConsole();
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint GetConsoleProcessList(uint[] list, uint count);
  public class W { public long Hwnd; public string Title; public string Class; public bool Visible; public bool Minimized; public uint Pid; public long Owner; }
  public class C { public bool Ok; public int Error; public long Hwnd; public uint[] Pids; }
  public static string ClassOf(long h) { var c = new StringBuilder(256); GetClassName(new IntPtr(h), c, 256); return c.ToString(); }
  public static long OwnerOf(long h) { return GetWindow(new IntPtr(h), 4).ToInt64(); }
  public static uint PidOf(long h) { uint pid; GetWindowThreadProcessId(new IntPtr(h), out pid); return pid; }
  public static List<W> Windows() {
    var list = new List<W>();
    EnumWindows((h, l) => {
      var t = new StringBuilder(512); GetWindowText(h, t, 512);
      var c = new StringBuilder(256); GetClassName(h, c, 256);
      uint pid; GetWindowThreadProcessId(h, out pid);
      list.Add(new W { Hwnd = h.ToInt64(), Title = t.ToString(), Class = c.ToString(), Visible = IsWindowVisible(h), Minimized = IsIconic(h), Pid = pid, Owner = GetWindow(h, 4).ToInt64() });
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static void Detach() { FreeConsole(); }
  // The console of one program: its window and every program that shares it. This process must hold no console.
  public static C Probe(uint pid) {
    var c = new C();
    if (!AttachConsole(pid)) { c.Ok = false; c.Error = Marshal.GetLastWin32Error(); c.Pids = new uint[0]; return c; }
    c.Ok = true; c.Hwnd = GetConsoleWindow().ToInt64();
    var buf = new uint[128]; uint n = GetConsoleProcessList(buf, (uint)buf.Length);
    if (n > buf.Length) { buf = new uint[n]; n = GetConsoleProcessList(buf, (uint)buf.Length); }
    if (n > buf.Length) { n = 0; }
    c.Pids = new uint[n]; Array.Copy(buf, c.Pids, (int)n);
    FreeConsole();
    return c;
  }
}
"@

# The classes of a terminal window, and what each is called.
$TerminalClasses = @{ 'CASCADIA_HOSTING_WINDOW_CLASS' = 'Windows Terminal'; 'ConsoleWindowClass' = 'console window'; 'mintty' = 'Git Bash window' }

# A command line or a title with what looks like a secret taken out, cut to 300 characters: it is shown on a page.
# What it reads: an Authorization header and a bearer; a password in an address and after curl's -u; the value of a
# switch whose name holds token, secret, password, pwd, credential, key, auth or pairing (--api-key x, /password:x),
# quoted or not; a name given a value (token=x, "api_key": "x"); and any unbroken run of forty letters, digits,
# dashes and underscores. What it does not read: a password glued to its switch (mysql -pVALUE), and a secret that
# is only a word among words. It hides too much rather than too little: a switch such as --max-tokens loses its
# number, and a forty-character folder name is hidden.
function Hide-Secrets([string]$s) {
  if (-not $s) { return '' }
  $value = '(?:"[^"]*"|''[^'']*''|\S+)'
  $s = $s -replace '(?i)(authorization["'':=\s]+(?:(?:bearer|basic)\s+)?|\bbearer\s+)\S+', '$1<hidden>'
  $s = $s -replace '(://[^/\s:@"'']+):[^@\s/"'']+@', '$1:<hidden>@'
  $s = $s -replace '(?i)((?:^|\s)(?:-u|--user)\s+[^\s:"'']+):\S+', '$1:<hidden>'
  # A switch, and a name given a value (F354). Each name is taken whole, once, from where it starts, and only a name
  # that a value follows is then asked whether it holds a secret's word. Before, the second of these looked for the
  # word from every place in a piece and read on from each to the piece's end: one encoded command of 28,000
  # characters, which is how PowerShell is often started, took a minute, and every reading of the windows with it.
  # The first read a long switch again for every secret's word in it. What each hides is meant to be what it hid
  # before. "pairing code" is the one name with a space in it: it is read as two pieces from the start of the
  # first, never by looking back from "code", because a look back reads what an earlier match has already taken as
  # its value (token=pairing code=x would hide x, and take the next name as a value).
  $s = $s -replace ('(?i)((?:^|(?<=[\s"'']))(?:--?|/)(?>[\w-]*)(?=[=:]|\s)(?<=(?:token|secret|passw(?:or)?d|pwd|credential|key|auth|pairing)[\w-]*)(?:[=:]|\s+))' + $value), '$1<hidden>'
  $s = $s -replace ('(?i)((?<![\w-])(?:(?>[\w-]+)(?<=pairing) (?=code)(?>[\w-]+)(?=["'']?\s*[=:])|(?>[\w-]+)(?=["'']?\s*[=:])(?<=(?:token|secret|passw(?:or)?d|credential|api[-_]?key|authkey|pairing[-_]?code)[\w-]*))["'']?\s*[=:]\s*)' + $value), '$1<hidden>'
  $s = $s -replace '(?<![A-Za-z0-9_\-])[A-Za-z0-9_\-]{40,}(?![A-Za-z0-9_\-])', '<hidden>'
  if ($s.Length -gt 300) { $s = $s.Substring(0, 300) + '...' }
  return $s
}

$me = (Get-Process -Id $PID)
$session = [int]$me.SessionId
$byPid = @{}
foreach ($p in (Get-CimInstance Win32_Process)) {
  $byPid[[int]$p.ProcessId] = [pscustomobject]@{
    pid = [int]$p.ProcessId; ppid = [int]$p.ParentProcessId; name = "$($p.Name)"; cmd = (Hide-Secrets "$($p.CommandLine)"); readable = [bool]$p.CommandLine
    started = $(if ($p.CreationDate) { $p.CreationDate.ToUniversalTime().ToString('o') } else { $null }); session = [int]$p.SessionId
  }
}
# The window state in one word.
function Get-State($w) { if (-not $w.Visible) { 'hidden' } elseif ($w.Minimized) { 'minimized' } else { 'open' } }
# The terminal window a console's own window belongs to: itself when it is a classic console window, the window
# that owns it when that is a Windows Terminal window, and 0 when the console has no terminal window.
function Resolve-Terminal([long]$consoleHwnd) {
  if (-not $consoleHwnd) { return 0 }
  $class = [CynCoWin]::ClassOf($consoleHwnd)
  if ($class -eq 'ConsoleWindowClass') { return $consoleHwnd }
  if ($class -eq 'PseudoConsoleWindow') { $owner = [CynCoWin]::OwnerOf($consoleHwnd); if ($owner -and [CynCoWin]::ClassOf($owner) -eq 'CASCADIA_HOSTING_WINDOW_CLASS') { return $owner } }
  return 0
}
# The parents of a program, nearest first, as far as they are still running: a parent that started after its child
# is another program that was given the number of one that has ended, and the walk stops there.
function Get-Chain($p) {
  $out = @(); $cur = $p; $n = 0
  while ($cur -and $n -lt 8) {
    $par = $byPid[[int]$cur.ppid]
    if (-not $par -or $par.pid -eq $cur.pid) { break }
    if ($par.started -and $cur.started -and ([datetime]$par.started -gt [datetime]$cur.started)) { break }
    $out += [ordered]@{ pid = $par.pid; name = $par.name; started = $par.started }
    $cur = $par; $n++
  }
  return , $out
}

# The tasks of Task Scheduler that are not Windows' own, so a program a task started can be given the task's name.
# Read before this process lets go of its console: a cmdlet that reports progress fails without one (measured
# 2026-12-23: "The handle is invalid ... while getting console output buffer information").
$tasks = @()
if ($Action -eq 'list') {
  try { $tasks = @(Get-ScheduledTask | Where-Object { $_.TaskPath -notlike '\Microsoft\*' } | ForEach-Object { $a = @($_.Actions)[0]; [ordered]@{ name = "$($_.TaskName)"; execute = "$($a.Execute)"; arguments = "$($a.Arguments)" } }) }
  catch { $tasks = @() }
}

# From here to the end nothing but .NET and plain pipeline commands: this process has no console.
[CynCoWin]::Detach()

if ($Action -ne 'list') {
  if (-not $Hwnd -or -not $ProcessId -or -not $Started) { Write-Answer 'NOT done: -Hwnd, -ProcessId and -Started are all needed: what list said of the window and of a program in it'; exit 3 }
  $h = New-Object IntPtr $Hwnd
  $class = if ([CynCoWin]::IsWindow($h)) { [CynCoWin]::ClassOf($Hwnd) } else { '' }
  if (-not $TerminalClasses.ContainsKey($class)) { Write-Answer 'NOT done: that window is gone, or is not a terminal window'; exit 3 }
  $p = $byPid[$ProcessId]
  if (-not $p -or $p.started -ne $Started) { Write-Answer 'NOT done: the program the list named is no longer running, so the window may be another one now'; exit 3 }
  # Is the window still that program's: its console's window is the window. A Git Bash window is drawn by its own
  # program (mintty) and no console names it, so there the named program must be mintty itself, as the list has it.
  # For no other window is the window's own program taken: naming Windows Terminal's would otherwise pass for
  # every Terminal window, whatever is in it (the review of 2026-12-23).
  $probe = [CynCoWin]::Probe([uint32]$ProcessId)
  $its = if ($probe.Ok) { Resolve-Terminal $probe.Hwnd } else { 0 }
  $ofGitBash = ($class -eq 'mintty') -and ([int][CynCoWin]::PidOf($Hwnd) -eq $ProcessId)
  if ($its -ne $Hwnd -and -not $ofGitBash) { Write-Answer 'NOT done: that window is no longer the window of the program the list named'; exit 3 }
  switch ($Action) {
    'hide' {
      [void][CynCoWin]::ShowWindow($h, 0)
      if ([CynCoWin]::IsWindowVisible($h)) { Write-Answer 'NOT done: the window was asked to hide and is still on screen (a program that runs as administrator does not take this from an ordinary one)'; exit 3 }
      Write-Answer 'hidden'
    }
    'show' {
      # 4 restores a minimized window and 8 shows a hidden one where it was, neither taking the keyboard from the
      # program the owner is typing in; the window is then put above the others, again without the keyboard
      # (0 = the top, 0x13 = keep its place and size, do not activate).
      [void][CynCoWin]::ShowWindow($h, $(if ([CynCoWin]::IsIconic($h)) { 4 } else { 8 }))
      [void][CynCoWin]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, 0, 0, 0x13)
      if (-not [CynCoWin]::IsWindowVisible($h)) { Write-Answer 'NOT done: the window was asked to show and is still hidden (a program that runs as administrator does not take this from an ordinary one)'; exit 3 }
      Write-Answer 'shown'
    }
    'close' {
      # WM_CLOSE: what the window's X sends.
      if (-not [CynCoWin]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) { Write-Answer 'NOT done: the window did not take the request to close (a program that runs as administrator does not take this from an ordinary one)'; exit 3 }
      $until = (Get-Date).AddSeconds(8)
      while ([CynCoWin]::IsWindow($h) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 200 }
      if ([CynCoWin]::IsWindow($h)) { Write-Answer 'NOT done: the window was asked to close and is still there after 8 seconds (it may be asking a question on screen)'; exit 3 }
      Write-Answer 'closed'
    }
  }
  exit 0
}

# list: ask every program of this session for its console, once per console.
$consoles = @(); $seen = @{}
foreach ($p in ($byPid.Values | Where-Object { $_.session -eq $session -and $_.pid -ne $PID } | Sort-Object started)) {
  if ($seen[$p.pid]) { continue }
  $seen[$p.pid] = $true
  $r = [CynCoWin]::Probe([uint32]$p.pid)
  # Not answered: it has no console, it ended meanwhile, or it runs as administrator or as the system.
  if (-not $r.Ok) { continue }
  $clients = @($r.Pids | Where-Object { $_ -ne $PID } | ForEach-Object { $byPid[[int]$_] } | Where-Object { $_ } | Sort-Object started)
  foreach ($c in $clients) { $seen[$c.pid] = $true }
  if (-not $clients.Count) { continue }
  $consoles += [pscustomobject]@{ terminal = (Resolve-Terminal $r.Hwnd); root = $clients[0]; clients = $clients }
}
function ConvertTo-Console($c) {
  [ordered]@{
    root = [ordered]@{ pid = $c.root.pid; name = $c.root.name; cmd = $c.root.cmd; started = $c.root.started }
    clients = @($c.clients | ForEach-Object { [ordered]@{ pid = $_.pid; ppid = $_.ppid; name = $_.name; cmd = $_.cmd; started = $_.started } })
    chain = (Get-Chain $c.root)
  }
}
$windows = @()
foreach ($w in ([CynCoWin]::Windows() | Where-Object { $TerminalClasses.ContainsKey($_.Class) })) {
  $mine = @($consoles | Where-Object { $_.terminal -eq $w.Hwnd })
  $cons = @($mine | ForEach-Object { ConvertTo-Console $_ })
  $owner = $byPid[[int]$w.Pid]
  # A Git Bash window: no console names it, so it is listed with its own program alone (the header says why).
  if (-not $cons.Count -and $w.Class -eq 'mintty' -and $owner) { $cons = @(ConvertTo-Console ([pscustomobject]@{ root = $owner; clients = @($owner) })) }
  $windows += [ordered]@{
    hwnd = $w.Hwnd; host = $TerminalClasses[$w.Class]; title = (Hide-Secrets ("$($w.Title)".Trim())); state = (Get-State $w)
    owner = $(if ($owner) { [ordered]@{ pid = $owner.pid; name = $owner.name; started = $owner.started } } else { $null })
    consoles = $cons
  }
}
# A console with no terminal window: started with none (as CynCo's services and their helpers are), or shown inside
# another program's own window.
$background = @($consoles | Where-Object { -not $_.terminal } | ForEach-Object { ConvertTo-Console $_ })
# What an ordinary shell is not shown: the programs of this session with no command line to read.
$unreadable = @($byPid.Values | Where-Object { $_.session -eq $session -and -not $_.readable } | Sort-Object name | ForEach-Object { [ordered]@{ pid = $_.pid; name = $_.name; started = $_.started } })
Write-Answer (ConvertTo-Json -InputObject ([ordered]@{ takenAt = (Get-Date).ToUniversalTime().ToString('o'); windows = @($windows); background = @($background); unreadable = @($unreadable); tasks = @($tasks) }) -Depth 8 -Compress)
exit 0
