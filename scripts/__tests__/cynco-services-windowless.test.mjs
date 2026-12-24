// F350: every CynCo service showed a terminal window. Its Task Scheduler task ran its launcher (a .cmd) as the
// signed-in user, Windows gave that a console window, and Windows 11 opened it in Windows Terminal under the title
// "C:\Windows\SYSTEM32\cmd.exe": four blank windows nobody could tell apart (every launcher sends what its service
// prints to a log), and closing one ended its service. The task setting -Hidden never hid a window: it hides the task
// in Task Scheduler's own list. scripts/cynco-services.ps1 now registers a task whose action is Windows' console host
// started with no window, which runs scripts/start-windowless.cmd, which runs the launcher; `register` corrects a
// task registered before, and `status` names one that would still open a window.
//
// Nothing here asks Task Scheduler to change anything: the function and the lines are lifted from the script and run
// in a PowerShell of this test's own against tasks made up here, with a Set-ScheduledTask that only records. One
// case runs the action the function builds for real, against a stub launcher in a temp folder: the console host is
// started, no window is opened by construction, and the stub's own log says what ran.
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..', '..')
const SCRIPT = join(REPO, 'scripts', 'cynco-services.ps1')
const WRAPPER = join(REPO, 'scripts', 'start-windowless.cmd')
const text = readFileSync(SCRIPT, 'utf8').replace(/\r\n/g, '\n')
const wrapperText = readFileSync(WRAPPER, 'utf8')
const win = process.platform === 'win32'

const roots = []
afterAll(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true, maxRetries: 5 }) })
function scratch(prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

/** The one line of the script that matches, trimmed. */
function line(re) {
  const lines = text.split('\n').filter(l => re.test(l))
  expect(lines, String(re)).toHaveLength(1)
  return lines[0].trim()
}
/** The function that says what action a service's task should have, as the script has it. */
function wantedActionFunction() {
  const m = /^function Get-WantedAction\(\$s, \[bool\]\$window\) \{\n[\s\S]*?\n\}\n/m.exec(text)
  expect(m, 'function Get-WantedAction').not.toBeNull()
  return m[0]
}
const registerLine = () => line(/^\s*if \(\$task\) \{ \$has = @\(\$task\.Actions\)\[0\]; if \("\$\(\$has\.Execute\)" -ne \$want\.Execute/)
const opensLine = () => line(/^\s*if \(\$task\) \{ \$has = @\(\$task\.Actions\)\[0\]; if \(\$s\.Register\) \{/)
const windowLine = () => line(/^\s*if \(\$opens -and \$s\.Register\) \{ Write-Output/)

/** Runs `body` (PowerShell lines) in a PowerShell of this test's own, in `root`; answers its output lines. */
function run(root, body, env = process.env) {
  const file = join(root, 'case.ps1')
  writeFileSync(file, body.join('\r\n'))
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { cwd: root, env, encoding: 'utf8', timeout: 60_000, windowsHide: true })
  expect(r.status, `${r.stdout}${r.stderr}`).toBe(0)
  return r.stdout.split(/\r?\n/).filter(l => l.trim() !== '').map(l => l.trim())
}
/** A made-up checkout and home under `root`: the scripts folder (with the start script unless `bare`) and .cynco. */
function world(root, { bare = false } = {}) {
  const repo = join(root, 'repo')
  const home = join(root, 'home')
  mkdirSync(join(repo, 'scripts'), { recursive: true })
  mkdirSync(join(home, '.cynco'), { recursive: true })
  if (!bare) copyFileSync(WRAPPER, join(repo, 'scripts', 'start-windowless.cmd'))
  return { repo, home }
}
/** The lines that set up what Get-WantedAction reads, as the script sets them, for a made-up checkout and home. */
function preamble(w) {
  return [
    `$repo = '${w.repo}'`,
    `$env:USERPROFILE = '${w.home}'`,
    line(/^\$Conhost = /),
    line(/^\$Windowless = /),
    wantedActionFunction(),
    'function Show($w) { if ($w.Refusal) { "REFUSED: $($w.Refusal)" } else { "$($w.Execute) | $($w.Arguments)" } }',
  ]
}
const DAEMON = "$s = @{ Name = 'daemon'; Task = 'CynCo liveness daemon'; Log = \"$env:USERPROFILE\\.cynco\\daemon.log\"; Register = @{ Action = (Join-Path $repo 'scripts\\run-daemon.cmd') } }"

describe('scripts/start-windowless.cmd as text (F350, F331)', () => {
  /** The lines of a batch file that are commands: no blank line, no remark. */
  const commands = wrapperText.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '' && !/^(rem\b|::|@?echo off$)/i.test(l))

  it('is one command line, so the shell that runs it never reads the file again (F331)', () => {
    expect(commands).toHaveLength(1)
  })
  it('runs the launcher beside itself, writes the exit code to the log under .cynco, and leaves on that line', () => {
    const [only] = commands
    expect(only.startsWith('call "%~dp0%~1" & call echo [launcher] %~1 ended with exit code %%errorlevel%% ')).toBe(true)
    expect(only).toContain(' >> "%USERPROFILE%\\.cynco\\%~2" ')
    expect(only.endsWith('& exit /b')).toBe(true)
  })
  it('has Windows line endings: cmd.exe is what reads it', () => {
    // In the repository the file is LF; a checkout on Windows (core.autocrlf) makes it CRLF. Either way no bare CR.
    expect(/\r(?!\n)/.test(wrapperText)).toBe(false)
  })
})

describe('cynco-services.ps1 as text: a task starts its service with no terminal window (F350)', () => {
  it('a new task is registered with the wanted action, never with the launcher outright', () => {
    expect(text).toContain('$act = New-ScheduledTaskAction @wantArgs')
    expect(text).not.toContain('New-ScheduledTaskAction -Execute $s.Register.Action')
  })
  it('the action of an existing task is corrected before the line that ends the register branch for it', () => {
    const register = text.slice(text.indexOf("    'register' {\n"), text.indexOf("    'start' {\n"))
    const at = (s) => { const i = register.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i }
    expect(at('$want = Get-WantedAction $s ([bool]$Window)')).toBeLessThan(at('if ($task) { $has = @($task.Actions)[0];'))
    expect(at('if ($task) { $has = @($task.Actions)[0];')).toBeLessThan(at('if ($task) { $was = [int]$task.Settings.Priority;'))
    expect(at('if ($want.Refusal)')).toBeLessThan(at('if ($task) { $has = @($task.Actions)[0];'))
  })
  it('-Window and -Json are refused with any other action', () => {
    expect(text).toContain("if ($Window -and $Action -ne 'register') { Write-Error '-Window applies to register only'; exit 2 }")
    expect(text).toContain("if ($Json -and $Action -ne 'status') { Write-Error '-Json applies to status only'; exit 2 }")
  })
  it('every row says in plain words whose it is, what it is for and what ends with it', () => {
    const rows = text.split('\n').filter(l => /^\s*@\{ Name = '/.test(l))
    expect(rows.map(l => /Name = '(\w+)'/.exec(l)[1])).toEqual(['engine', 'embed', 'daemon', 'watch', 'ntfy', 'listener'])
    for (const row of rows) {
      const name = /Name = '(\w+)'/.exec(row)[1]
      expect(/; Owner = '[^']+'/.test(row), `${name}: Owner`).toBe(true)
      expect(/; For = '(?:[^']|'')+'/.test(row), `${name}: For`).toBe(true)
      expect(/; Ends = '(?:[^']|'')*'/.test(row), `${name}: Ends`).toBe(true)
    }
    // A service on this PC ends something when it is stopped, and the row says what.
    for (const row of rows.filter(l => !/Remote = /.test(l))) expect(/; Ends = '(?:[^']|''){20,}'/.test(row), row.slice(0, 40)).toBe(true)
  })
})

describe.skipIf(!win)('cynco-services.ps1: the action a task should have, the lifted function (F350)', () => {
  it('with no window: the console host, started headless, runs the start script with two plain names', () => {
    const root = scratch('cynco-services-windowless-')
    const w = world(root)
    const out = run(root, [...preamble(w), DAEMON, 'Show (Get-WantedAction $s $false)', 'Show (Get-WantedAction $s $true)'])
    expect(out).toEqual([
      `${join(process.env.SystemRoot, 'System32', 'conhost.exe')} | --headless cmd.exe /d /c "${join(w.repo, 'scripts', 'start-windowless.cmd')}" run-daemon.cmd daemon.log`,
      // -Window: the launcher itself, as every task had it until 2026-12-23.
      `${join(w.repo, 'scripts', 'run-daemon.cmd')} |`,
    ])
  }, 120_000)

  it('refuses by name what it cannot start that way, and registers nothing', () => {
    const amp = scratch('cynco-services & windowless-')
    const wAmp = world(amp)
    expect(run(amp, [...preamble(wAmp), DAEMON, 'Show (Get-WantedAction $s $false)'])).toEqual([
      `REFUSED: the path ${join(wAmp.repo, 'scripts', 'start-windowless.cmd')} holds a character cmd.exe reads as its own; register it with a window: cynco-services.ps1 register daemon -Window`,
    ])
    const bare = scratch('cynco-services-windowless-')
    const wBare = world(bare, { bare: true })
    expect(run(bare, [...preamble(wBare), DAEMON, 'Show (Get-WantedAction $s $false)'])).toEqual([
      `REFUSED: ${join(wBare.repo, 'scripts', 'start-windowless.cmd')} is not there: bring the checkout at ${wBare.repo} up to date, or register it with a window: cynco-services.ps1 register daemon -Window`,
    ])
    const root = scratch('cynco-services-windowless-')
    const w = world(root)
    expect(run(root, [
      ...preamble(w),
      "$s = @{ Name = 'daemon'; Log = \"$env:USERPROFILE\\.cynco\\daemon.log\"; Register = @{ Action = (Join-Path $repo 'scripts\\run daemon.cmd') } }",
      'Show (Get-WantedAction $s $false)',
      "$s = @{ Name = 'daemon'; Log = 'C:\\elsewhere\\daemon.log'; Register = @{ Action = (Join-Path $repo 'scripts\\run-daemon.cmd') } }",
      'Show (Get-WantedAction $s $false)',
      "$s = @{ Name = 'daemon'; Log = \"$env:USERPROFILE\\.cynco\\daemon.log\"; Register = @{ Action = 'C:\\elsewhere\\run-daemon.cmd' } }",
      'Show (Get-WantedAction $s $false)',
    ])).toEqual([
      'REFUSED: its launcher (run daemon.cmd) or its log (daemon.log) is not a plain file name',
      'REFUSED: its launcher is not beside start-windowless.cmd, or its log is not in .cynco under the user profile',
      'REFUSED: its launcher is not beside start-windowless.cmd, or its log is not in .cynco under the user profile',
    ])
  }, 120_000)
})

describe.skipIf(!win)('cynco-services.ps1 register: the lifted line that corrects a task registered before (F350)', () => {
  /** What `register` says of a made-up task whose action is `execute` `args`, and what Task Scheduler would be handed. */
  function register(window, tasks) {
    const root = scratch('cynco-services-windowless-')
    const w = world(root)
    return run(root, [
      ...preamble(w),
      `$Window = $${window}`,
      '$script:handed = @()',
      'function New-ScheduledTaskAction { param($Execute, $Argument) [pscustomobject]@{ Execute = $Execute; Arguments = $Argument } }',
      'function Set-ScheduledTask { param($TaskName, $Action) $script:handed += "$TaskName <- $($Action.Execute) $($Action.Arguments)".Trim() }',
      DAEMON,
      ...tasks.flatMap(([execute, args]) => [
        `$task = [pscustomobject]@{ Actions = @([pscustomobject]@{ Execute = ${execute}; Arguments = ${args} }) }`,
        '$want = Get-WantedAction $s ([bool]$Window)',
        '$wantArgs = @{ Execute = $want.Execute }; if ($want.Arguments) { $wantArgs.Argument = $want.Arguments }',
        registerLine(),
        "'-'",
      ]),
      '$script:handed | ForEach-Object { "handed: $_" }',
    ]).map(l => l.split(w.repo).join('<repo>'))
  }
  const conhost = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'conhost.exe')
  const headless = '--headless cmd.exe /d /c "<repo>\\scripts\\start-windowless.cmd" run-daemon.cmd daemon.log'

  it('a task that runs its launcher itself is corrected and the owner is told to stop and start it; one already right is left alone', () => {
    expect(register('false', [
      ["(Join-Path $repo 'scripts\\run-daemon.cmd')", '$null'],
      ['$want.Execute', '$want.Arguments'],
      // A stale form of the windowless action (other arguments) is corrected too.
      ['$want.Execute', "'--headless cmd.exe /c something-else'"],
    ])).toEqual([
      "daemon: task 'CynCo liveness daemon' now starts its service with no terminal window - stop and start it for that to take hold",
      '-',
      '-',
      "daemon: task 'CynCo liveness daemon' now starts its service with no terminal window - stop and start it for that to take hold",
      '-',
      `handed: CynCo liveness daemon <- ${conhost} ${headless}`,
      `handed: CynCo liveness daemon <- ${conhost} ${headless}`,
    ])
  }, 120_000)

  it('-Window puts the launcher back as the action', () => {
    expect(register('true', [['$Conhost', "'--headless cmd.exe /d /c x run-daemon.cmd daemon.log'"], ["(Join-Path $repo 'scripts\\run-daemon.cmd')", "''"]])).toEqual([
      "daemon: task 'CynCo liveness daemon' now opens a terminal window when it starts its service - stop and start it for that to take hold",
      '-',
      '-',
      'handed: CynCo liveness daemon <- <repo>\\scripts\\run-daemon.cmd',
    ])
  }, 120_000)
})

describe.skipIf(!win)('cynco-services.ps1 status: the lifted lines that name a task which would open a window (F350)', () => {
  it('says it of a task of this script\'s that runs its launcher itself, and of no other', () => {
    const root = scratch('cynco-services-windowless-')
    const w = world(root)
    const out = run(root, [
      ...preamble(w),
      'foreach ($c in @(',
      "  @{ label = 'launcher itself'; own = $true; execute = (Join-Path $repo 'scripts\\run-daemon.cmd'); args = $null },",
      "  @{ label = 'windowless'; own = $true; execute = $null; args = $null },",
      "  @{ label = 'no task'; own = $true; none = $true },",
      "  @{ label = 'another script: a launcher'; own = $false; execute = 'C:\\Users\\x\\fantasyman\\dynasty\\ops\\run_listener.cmd'; args = $null },",
      "  @{ label = 'another script: headless'; own = $false; execute = $Conhost; args = '--headless cmd.exe /c x' }",
      ')) {',
      `  ${DAEMON}`,
      '  if (-not $c.own) { $s.Remove(\'Register\') }',
      '  $want = Get-WantedAction @{ Name = \'daemon\'; Log = "$env:USERPROFILE\\.cynco\\daemon.log"; Register = @{ Action = (Join-Path $repo \'scripts\\run-daemon.cmd\') } } $false',
      '  $task = if ($c.none) { $null } elseif ($c.label -eq \'windowless\') { [pscustomobject]@{ Actions = @([pscustomobject]@{ Execute = $want.Execute; Arguments = $want.Arguments }) } } else { [pscustomobject]@{ Actions = @([pscustomobject]@{ Execute = $c.execute; Arguments = $c.args }) } }',
      '  $opens = $false',
      `  ${opensLine()}`,
      '  "$($c.label): opens=$opens"',
      `  ${windowLine()}`,
      '}',
    ])
    expect(out).toEqual([
      'launcher itself: opens=True',
      'window: this service opens a terminal window when it starts - run: cynco-services.ps1 register daemon, then stop and start it',
      'windowless: opens=False',
      'no task: opens=False',
      // The dynasty listener's task is Fantasyman's: it is read as opening a window, and this script does not offer to register it.
      'another script: a launcher: opens=True',
      'another script: headless: opens=False',
    ])
  }, 120_000)
})

describe.skipIf(!win)('the action the script builds, run for real against a stub launcher (F350)', () => {
  /**
   * A made-up checkout with the real start script and a stub launcher that ends the way CynCo's do (F331): it writes
   * a line, runs a "service" that exits 7, and leaves with that code. Answers the stub's log after the console host
   * was run with the arguments the script's own function built.
   *
   * The console host is started by PowerShell's Start-Process, which hands it no standard handles, as Task Scheduler
   * hands a task's program none. Started by Node it is given pipes (or NUL) as its standard input and output, takes
   * them for a terminal's two ends, reads the end of input as the terminal hanging up and ends its program before it
   * ran a line (measured 2026-12-23: status 0 and no log, with pipes and with 'ignore').
   */
  function startWindowless(prefix) {
    const root = scratch(prefix)
    const w = world(root)
    writeFileSync(join(w.repo, 'scripts', 'run-stub.cmd'), [
      '@echo off',
      'echo [stub] started >> "%USERPROFILE%\\.cynco\\stub.log"',
      'cmd /d /c "ping -n 2 127.0.0.1 >nul & exit 7" >> "%USERPROFILE%\\.cynco\\stub.log" 2>&1 & call exit /b %%errorlevel%%',
      '',
    ].join('\r\n'))
    const out = run(root, [
      ...preamble(w),
      "$s = @{ Name = 'stub'; Log = \"$env:USERPROFILE\\.cynco\\stub.log\"; Register = @{ Action = (Join-Path $repo 'scripts\\run-stub.cmd') } }",
      '$want = Get-WantedAction $s $false',
      'Show $want',
      // The arguments exactly as the task would carry them: one string, no quoting of this test's own.
      '$p = Start-Process -FilePath $want.Execute -ArgumentList $want.Arguments -PassThru',
      'if ($p.WaitForExit(45000)) { "exit=$($p.ExitCode)" } else { "STILL RUNNING after 45 s" }',
    ])
    expect(out[0].toLowerCase().startsWith(`${join(process.env.SystemRoot, 'System32', 'conhost.exe').toLowerCase()} | --headless cmd.exe /d /c `), out[0]).toBe(true)
    const log = join(w.home, '.cynco', 'stub.log')
    return { exit: out[1], lines: existsSync(log) ? readFileSync(log, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(Boolean) : [], root }
  }

  it('the launcher runs, and its exit code is in its log when it has ended (the console host itself answers 0)', () => {
    const r = startWindowless('cynco-services-windowless-')
    expect(r.lines[0]).toBe('[stub] started')
    expect(r.lines[1]).toMatch(/^\[launcher\] run-stub\.cmd ended with exit code 7 \(.+\)$/)
    expect(r.lines).toHaveLength(2)
    expect(r.exit).toBe('exit=0')
  }, 120_000)

  it('the same in a checkout and a home whose folder names hold a space', () => {
    const r = startWindowless('cynco services windowless ')
    expect(r.root).toContain(' ')
    expect(r.lines[0]).toBe('[stub] started')
    expect(r.lines[1]).toMatch(/^\[launcher\] run-stub\.cmd ended with exit code 7 \(.+\)$/)
  }, 120_000)
})

describe.skipIf(!win)('cynco-services.ps1 status -Json, run for real and read-only (F350)', () => {
  it('prints one JSON document with every row in plain words, and asks no integrity guard', () => {
    const root = scratch('cynco-services-json-')
    const home = join(root, 'home')
    mkdirSync(join(home, '.cynco'), { recursive: true })
    mkdirSync(join(home, 'AppData', 'Local'), { recursive: true })
    // -Only daemon: the doorman's service is not asked, so nothing reaches the network.
    const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, 'status', '-Only', 'daemon', '-Json'], { cwd: root, env: { ...process.env, USERPROFILE: home, HOME: home }, encoding: 'utf8', timeout: 90_000, windowsHide: true })
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0)
    const lines = r.stdout.split(/\r?\n/).filter(l => l.trim() !== '')
    expect(lines, r.stdout).toHaveLength(1)
    const doc = JSON.parse(lines[0])
    expect(Object.keys(doc)).toEqual(['services'])
    expect(doc.services).toHaveLength(1)
    const [daemon] = doc.services
    expect(Object.keys(daemon)).toEqual(['name', 'task', 'owner', 'for', 'ends', 'remote', 'state', 'registered', 'registers', 'pid', 'since', 'log', 'window'])
    expect(daemon).toMatchObject({ name: 'daemon', task: 'CynCo liveness daemon', owner: 'CynCo', remote: null, registers: true, log: join(home, '.cynco', 'daemon.log') })
    expect(daemon.for).toMatch(/^Scheduled missions/)
    expect(['running', 'stopped', 'not registered']).toContain(daemon.state)
    expect(['none', 'opens']).toContain(daemon.window)
    // A running service has a process number and a start time; one that is not has neither.
    if (daemon.state === 'running') { expect(daemon.pid).toBeGreaterThan(0); expect(Number.isNaN(Date.parse(daemon.since))).toBe(false) } else { expect(daemon.pid).toBeNull(); expect(daemon.since).toBeNull() }
  }, 120_000)

  it('is refused with another action, before anything is asked or started', () => {
    const root = scratch('cynco-services-json-')
    // ntfy runs on the doorman and -WhatIf touches nothing: were -Json let through, this would answer 0 and one line about ntfy.
    const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, 'start', '-Only', 'ntfy', '-WhatIf', '-Json'], { cwd: root, encoding: 'utf8', timeout: 90_000, windowsHide: true })
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(2)
    // PowerShell wraps an error's text at the width of its console.
    expect(`${r.stdout}${r.stderr}`.replace(/\s+/g, ' ')).toContain('-Json applies to status only')
    expect(r.stdout).not.toContain('ntfy')
  }, 120_000)
})
