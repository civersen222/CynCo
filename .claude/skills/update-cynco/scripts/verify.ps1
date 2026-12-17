# The end-of-change verification for CynCo, in one command, under the shared suite lock.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File .claude\skills\update-cynco\scripts\verify.ps1 -Owner "my-session"
#
# Runs, in the repository or worktree it is started in (or -Repo): the full engine suite (npx vitest run), the strict
# type-check (npm run typecheck), the wiring audit (npm run audit:wiring) and the TUI suite (python -m pytest in tui\),
# then prints one summary to paste into a pull request. Exit 0 only when every one of them passed.
#
# Why a lock: several sessions' full suites at once fail each other by timeouts (2026-12-08: 32, 52, 271 and 281
# failures under load; the same commit alone: none). The lock is a folder, C:\tmp\cynco-suite-lock, with owner.txt in it.
# A lock whose owner says "coordinator: GPU measurement" is waited for however long it takes; any other older than
# 30 minutes is stale and is removed. The lock is given back whatever happens.
#
# It starts no engine and no model and touches no service. It takes about four minutes on a quiet PC.
param(
  [string] $Repo = '',
  [string] $Owner = 'a Claude session',
  [string] $OutDir = '',
  [switch] $SkipTui
)

if ($Repo -eq '') { $Repo = (& git rev-parse --show-toplevel 2>$null) }
if (-not $Repo -or -not (Test-Path (Join-Path $Repo 'engine'))) { Write-Output "verify: not a CynCo checkout: '$Repo'"; exit 2 }
$Repo = (Resolve-Path $Repo).Path
if ($OutDir -eq '') { $OutDir = Join-Path $env:TEMP ("cynco-verify\" + (Get-Date -Format 'yyyyMMdd-HHmmss')) }
New-Item -ItemType Directory -Force $OutDir | Out-Null

# A fresh worktree has no node_modules of its own; the type-check guard looks for typescript in the worktree itself.
$tsc = Join-Path $Repo 'node_modules\typescript\bin\tsc'
if (-not (Test-Path $tsc)) {
  Write-Output "verify: $Repo has no node_modules\typescript, so the type-check guard will fail in the suite."
  Write-Output "        Copy it from the main checkout (a local copy, nothing is downloaded; never a junction):"
  Write-Output "        Copy-Item -Recurse C:\Users\civer\localcode\node_modules\typescript `"$Repo\node_modules\typescript`""
}

$lock = 'C:\tmp\cynco-suite-lock'
$taken = $false
for ($i = 0; $i -lt 240 -and -not $taken; $i++) {
  try {
    New-Item -ItemType Directory $lock -ErrorAction Stop | Out-Null
    $taken = $true
  } catch {
    # The holder may be between making the folder and writing owner.txt, or may have just removed it.
    try { $holder = (Get-Content (Join-Path $lock 'owner.txt') -Raw -ErrorAction Stop).Trim() } catch { $holder = "owner.txt not readable: $($_.Exception.Message)" }
    # No age read means the lock is not called stale: it is waited for, never removed on a guess.
    try { $age = (Get-Date) - (Get-Item $lock -ErrorAction Stop).CreationTime } catch { $age = $null }
    if ($holder -notmatch 'coordinator: GPU measurement' -and $age -ne $null -and $age.TotalMinutes -gt 30) {
      Write-Output "verify: stale lock ($([int]$age.TotalMinutes) min, owner: $holder): removing it"
      Remove-Item -Recurse -Force $lock -Confirm:$false
    } else {
      Write-Output "verify: the suite lock is held ($holder); trying again in a minute"
      Start-Sleep -Seconds 60
    }
  }
}
if (-not $taken) { Write-Output 'verify: the suite lock was not taken; nothing ran'; exit 3 }

$result = [ordered]@{}
try {
  Set-Content (Join-Path $lock 'owner.txt') "$Owner, $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" -Encoding utf8
  Set-Location $Repo
  $head = (& git rev-parse --short HEAD)
  $dirty = @(& git status --short).Count
  $others = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*vitest.mjs*' }).Count
  $from = Get-Date -Format 'HH:mm'

  cmd /c "npx vitest run > `"$OutDir\suite.log`" 2>&1"
  $suiteExit = $LASTEXITCODE
  $suite = @(Select-String -Path "$OutDir\suite.log" -Pattern '^\s*(Test Files|Tests)\s' | ForEach-Object { $_.Line.Trim() -replace '\s+', ' ' })
  $failed = @(Select-String -Path "$OutDir\suite.log" -Pattern '^\s*FAIL\s' | ForEach-Object { $_.Line.Trim() } | Select-Object -Unique)

  cmd /c "npm run typecheck > `"$OutDir\typecheck.log`" 2>&1"
  $typeExit = $LASTEXITCODE

  cmd /c "npm run audit:wiring > `"$OutDir\audit.log`" 2>&1"
  $auditExit = $LASTEXITCODE
  $audit = @(Select-String -Path "$OutDir\audit.log" -Pattern '^\s*(Test Files|Tests)\s' | ForEach-Object { $_.Line.Trim() -replace '\s+', ' ' })

  $tuiExit = $null
  $tui = 'not run (-SkipTui)'
  if (-not $SkipTui) {
    Set-Location (Join-Path $Repo 'tui')
    cmd /c "python -m pytest tests -q > `"$OutDir\tui.log`" 2>&1"
    $tuiExit = $LASTEXITCODE
    $tui = (Get-Content "$OutDir\tui.log" | Where-Object { $_.Trim() -ne '' } | Select-Object -Last 1)
    Set-Location $Repo
  }
  $to = Get-Date -Format 'HH:mm'

  Write-Output ''
  Write-Output "CynCo verification on $head ($dirty uncommitted change(s)), $(Get-Date -Format 'yyyy-MM-dd') $from to $to, alone under the suite lock"
  Write-Output "  other vitest processes at the start: $others"
  Write-Output "  full suite     exit $suiteExit   $($suite -join '; ')"
  foreach ($f in $failed) { Write-Output "    $f" }
  Write-Output "  type-check     exit $typeExit"
  Write-Output "  wiring audit   exit $auditExit   $($audit -join '; ')"
  if ($SkipTui) { Write-Output "  TUI suite      $tui" } else { Write-Output "  TUI suite      exit $tuiExit   $tui" }
  Write-Output "  logs: $OutDir"
  if ($failed.Count -gt 0) {
    Write-Output '  A failure is settled by root cause, never by its age. If it is a timeout, run the failed files again alone'
    Write-Output '  (npx vitest run <files>) and say both results.'
  }
  $ok = ($suiteExit -eq 0) -and ($typeExit -eq 0) -and ($auditExit -eq 0) -and ($SkipTui -or $tuiExit -eq 0)
  if ($ok) { $code = 0 } else { $code = 1 }
} finally {
  Remove-Item -Recurse -Force $lock -Confirm:$false -ErrorAction SilentlyContinue
}
exit $code
