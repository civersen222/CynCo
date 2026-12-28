// The nightly backup's Task Scheduler task (scripts/cynco-backup-task.ps1) and its launcher (scripts/backup-nightly.cmd).
//
// Nothing here reaches Task Scheduler. The script is copied to a made-up checkout in a temp folder and run there by a
// PowerShell of this test's own, in which every scheduled-task command it names is a stand-in that only records. The
// harness reads those names out of the script first and refuses to run it when one has no stand-in, so a command added
// to the script later cannot reach the real scheduler from here. The launcher is read, never run.
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const SCRIPTS = resolve(import.meta.dirname, '..')
const SCRIPT = join(SCRIPTS, 'cynco-backup-task.ps1')
const LAUNCHER = join(SCRIPTS, 'backup-nightly.cmd')
const win = process.platform === 'win32'

const roots = []
afterAll(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true, maxRetries: 5 }) })

/** A made-up checkout at `<temp>/<under>` with the task script, the launcher and the start script in it. */
function checkout(under = 'repo', leaveOut = '') {
  const root = mkdtempSync(join(tmpdir(), 'cynco-backup-'))
  roots.push(root)
  const scripts = join(root, under, 'scripts')
  mkdirSync(scripts, { recursive: true })
  for (const name of ['cynco-backup-task.ps1', 'backup-nightly.cmd', 'start-windowless.cmd']) if (name !== leaveOut) copyFileSync(join(SCRIPTS, name), join(scripts, name))
  return { root, scripts }
}

// Each stand-in declares its parameters by the real command's names: one the script misspells is an error here.
const STAND_INS = {
  'New-ScheduledTaskAction': `param([string]$Execute, [string]$Argument)
    @{ Execute = $Execute; Argument = $Argument }`,
  'New-ScheduledTaskTrigger': `param([switch]$Daily, [datetime]$At, [switch]$AtLogOn, [string]$User)
    $wait = ($At - (Get-Date)).TotalHours
    @{ Text = "daily=$Daily at=$($At.ToString('HH:mm:ss')) within-a-day=$($wait -gt 0 -and $wait -le 25) given=$(($PSBoundParameters.Keys | Where-Object { $_ -ne 'ErrorAction' } | Sort-Object) -join ',')" }`,
  'New-ScheduledTaskSettingsSet': `param([switch]$Hidden, [switch]$StartWhenAvailable, [switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries, [timespan]$ExecutionTimeLimit, [int]$Priority, [string]$MultipleInstances, [switch]$WakeToRun)
    @{ Text = (($PSBoundParameters.GetEnumerator() | Where-Object { $_.Key -ne 'ErrorAction' } | Sort-Object Key | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join ' ') }`,
  'Register-ScheduledTask': `param([string]$TaskName, $Action, $Trigger, $Settings, [string]$Description)
    if ($global:refuse) { Write-Error 'Access is denied.'; return }
    $global:rec += "register name: $TaskName"
    $global:rec += "register given: $(($PSBoundParameters.Keys | Where-Object { $_ -ne 'ErrorAction' } | Sort-Object) -join ',')"
    $global:rec += "register execute: $($Action.Execute)"
    $global:rec += "register argument: $($Action.Argument)"
    $global:rec += "register trigger: $($Trigger.Text)"
    $global:rec += "register settings: $($Settings.Text)"
    [pscustomobject]@{ TaskName = $TaskName }`,
  'Unregister-ScheduledTask': `param([string]$TaskName, [string]$TaskPath, $Confirm)
    if ($global:refuse) { Write-Error 'Access is denied.'; return }
    $global:rec += "unregister name=$TaskName path=$TaskPath confirm=$Confirm"
    $global:tasks = @($global:tasks | Where-Object { $_.TaskName -ne $TaskName })`,
  'Get-ScheduledTask': `param([string]$TaskName, [string]$TaskPath)
    $found = @($global:tasks | Where-Object { $_.TaskName -like $TaskName })
    if ($found.Count) { $found } else { Write-Error "No MSFT_ScheduledTask objects found with property 'TaskName' equal to '$TaskName'." }`,
  'Get-ScheduledTaskInfo': `param([string]$TaskName, [string]$TaskPath)
    if ($global:refuse) { Write-Error 'Access is denied.'; return }
    $global:info`,
}

/** Runs the made-up checkout's script with `args`; answers what it said, its exit code and what the stand-ins recorded. */
function drive({ root, scripts }, args, setup = []) {
  const script = join(scripts, 'cynco-backup-task.ps1')
  const text = readFileSync(script, 'utf8')
  const code = text.split(/\r?\n/).filter(l => !/^\s*#/.test(l)).join('\n')
  if (/schtasks|Schedule\.Service|Invoke-Expression|ScheduledTasks\\/i.test(code)) throw new Error('not run: the script reaches Task Scheduler in a way this harness has no stand-in for')
  for (const [name] of code.matchAll(/\b[A-Za-z]+-ScheduledTask\w*/g)) if (!(name in STAND_INS)) throw new Error(`not run: ${name} has no stand-in`)
  const file = join(root, 'case.ps1')
  writeFileSync(file, [
    '$global:rec = @(); $global:tasks = @(); $global:info = $null; $global:refuse = $false',
    ...Object.entries(STAND_INS).map(([name, body]) => `function ${name} { [CmdletBinding()] ${body} }`),
    // The real commands are functions too, of a module: a stand-in belongs to none.
    ...Object.keys(STAND_INS).map(name => `if ((Get-Command ${name}).ModuleName) { 'STAND-IN MISSING'; exit 9 }`),
    ...setup,
    `& '${script}' ${args}`,
    '"exit: $LASTEXITCODE"',
    '$global:rec | ForEach-Object { "rec: $_" }',
    '$global:tasks | ForEach-Object { "left: $($_.TaskName)" }',
  ].join('\r\n'))
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { cwd: root, encoding: 'utf8', timeout: 60_000, windowsHide: true })
  expect(r.status, `${r.stdout}${r.stderr}`).toBe(0)
  expect(r.stderr).toBe('')
  const lines = r.stdout.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '')
  const of = (p) => lines.filter(l => l.startsWith(p)).map(l => l.slice(p.length))
  return { said: lines.filter(l => !/^(rec|left|exit): /.test(l)), exit: of('exit: ')[0], rec: of('rec: '), left: of('left: ') }
}

const task = (name, state = 'Ready') => `$global:tasks += [pscustomobject]@{ TaskName = '${name}'; State = '${state}'; Actions = @([pscustomobject]@{ Execute = 'conhost.exe'; Arguments = '--headless x' }) }`
const OTHERS = [task('CynCo liveness daemon'), task('CynCo nightly backup 2'), task('My CynCo nightly backup')]

describe.skipIf(!win)('cynco-backup-task.ps1 register', () => {
  it('hands Task Scheduler exactly the windowless action, 03:00 every day and the settings of a nightly job', () => {
    const c = checkout()
    const r = drive(c, 'register')
    expect(r.rec).toEqual([
      'register name: CynCo nightly backup',
      // No principal: it runs as the signed-in owner. No -Force.
      'register given: Action,Description,Settings,TaskName,Trigger',
      `register execute: ${join(process.env.SystemRoot, 'System32', 'conhost.exe')}`,
      `register argument: --headless cmd.exe /d /c "${join(c.scripts, 'start-windowless.cmd')}" backup-nightly.cmd backup.log`,
      'register trigger: daily=True at=03:00:00 within-a-day=True given=At,Daily',
      // No WakeToRun among them.
      'register settings: AllowStartIfOnBatteries=True DontStopIfGoingOnBatteries=True ExecutionTimeLimit=06:00:00 Hidden=True MultipleInstances=IgnoreNew Priority=7 StartWhenAvailable=True',
    ])
    expect(r.said).toEqual(["registered 'CynCo nightly backup' (every day at 03:00)"])
    expect(r.exit).toBe('0')
  }, 120_000)

  it('-WhatIf says what it would register and registers nothing', () => {
    const c = checkout()
    const r = drive(c, 'register -WhatIf')
    expect(r.rec).toEqual([])
    expect(r.said).toEqual([`would register 'CynCo nightly backup' (every day at 03:00), running: ${join(process.env.SystemRoot, 'System32', 'conhost.exe')} --headless cmd.exe /d /c "${join(c.scripts, 'start-windowless.cmd')}" backup-nightly.cmd backup.log`])
    expect(r.exit).toBe('0')
  }, 120_000)

  it.each(['repo/.claude/worktrees/some-work', 'repo/.worktrees/some-work'])('refuses a worktree (%s) in one line, exit code 1, and registers nothing', (under) => {
    const r = drive(checkout(under), 'register')
    expect(r.rec).toEqual([])
    expect(r.said).toHaveLength(1)
    expect(r.said[0]).toMatch(/^NOT registered: .*is a worktree.*main checkout/)
    expect(r.exit).toBe('1')
  }, 120_000)

  it.each(['backup-nightly.cmd', 'start-windowless.cmd'])('refuses when %s is not beside it, and when its path holds a character cmd.exe reads as its own', (name) => {
    const missing = drive(checkout('repo', name), 'register')
    expect(missing.rec).toEqual([])
    expect(missing.said).toHaveLength(1)
    expect(missing.said[0]).toMatch(/^NOT registered: .* is not there/)
    expect(missing.exit).toBe('1')
    const amp = drive(checkout('re & po'), 'register')
    expect(amp.rec).toEqual([])
    expect(amp.said[0]).toMatch(/^NOT registered: .*holds a character cmd\.exe reads as its own/)
    expect(amp.exit).toBe('1')
  }, 120_000)

  it('leaves a task that exists as it is, and says how to write it again', () => {
    const r = drive(checkout(), 'register', [task('CynCo nightly backup', 'Disabled')])
    expect(r.rec).toEqual([])
    expect(r.said).toEqual(["'CynCo nightly backup' is already registered and was left as it is; to write it again: unregister, then register"])
    expect(r.exit).toBe('0')
  }, 120_000)

  it('does not say "registered" when Task Scheduler refused', () => {
    const r = drive(checkout(), 'register', ['$global:refuse = $true'])
    expect(r.said).toEqual(['NOT registered: Access is denied.'])
    expect(r.exit).toBe('1')
  }, 120_000)
})

describe.skipIf(!win)('cynco-backup-task.ps1 unregister', () => {
  it('removes the task named CynCo nightly backup and no other', () => {
    const r = drive(checkout(), 'unregister', [...OTHERS, task('CynCo nightly backup')])
    expect(r.rec).toEqual(['unregister name=CynCo nightly backup path=\\ confirm=False'])
    expect(r.left).toEqual(['CynCo liveness daemon', 'CynCo nightly backup 2', 'My CynCo nightly backup'])
    expect(r.said).toEqual(["removed 'CynCo nightly backup'"])
    expect(r.exit).toBe('0')
  }, 120_000)

  it('says so when there is none; -WhatIf removes nothing; a refusal is not called removed', () => {
    const none = drive(checkout(), 'unregister', OTHERS)
    expect([none.rec, none.said, none.exit]).toEqual([[], ["there is no task named 'CynCo nightly backup'; nothing to remove"], '0'])
    const dry = drive(checkout(), 'unregister -WhatIf', [task('CynCo nightly backup')])
    expect([dry.rec, dry.said, dry.exit]).toEqual([[], ["would remove 'CynCo nightly backup'"], '0'])
    const refused = drive(checkout(), 'unregister', [task('CynCo nightly backup'), '$global:refuse = $true'])
    expect([refused.rec, refused.said, refused.exit]).toEqual([[], ['NOT removed: Access is denied.'], '1'])
  }, 120_000)
})

describe.skipIf(!win)('cynco-backup-task.ps1 status', () => {
  const info = (last, result) => `$global:info = [pscustomobject]@{ NextRunTime = [datetime]'2026-01-03T03:00:00'; LastRunTime = [datetime]'${last}'; LastTaskResult = ${result} }`

  it('is the default, and with no task says so and exits 0', () => {
    for (const args of ['status', '']) {
      const r = drive(checkout(), args, OTHERS)
      expect([r.rec, r.said, r.exit]).toEqual([[], ["'CynCo nightly backup' is not registered"], '0'])
    }
  }, 120_000)

  it('prints the state, what it runs, the next run, and the last run with its result and what that result is worth', () => {
    const r = drive(checkout(), 'status', [task('CynCo nightly backup'), info('2026-01-02T03:00:01', 0)])
    expect(r.said).toEqual([
      "'CynCo nightly backup' is registered: Ready",
      'runs:     conhost.exe --headless x',
      'next run: 2026-01-03 03:00',
      'last run: 2026-01-02 03:00, last result 0',
      "Task Scheduler's result is the console host's, 0 even when the backup failed: the backup's own exit code is in the last line of backup.log, in .cynco under the user profile",
    ])
    expect(r.exit).toBe('0')
  }, 120_000)

  it('a task that has never run, and one whose runs cannot be read, are said and do not fail', () => {
    const never = drive(checkout(), 'status', [task('CynCo nightly backup'), info('1999-11-30T00:00:00', 267011)])
    expect(never.said).toContain('last run: never')
    expect(never.exit).toBe('0')
    const unread = drive(checkout(), 'status', [task('CynCo nightly backup'), '$global:refuse = $true'])
    expect(unread.said).toContain('its runs could not be read: Access is denied.')
    expect(unread.exit).toBe('0')
  }, 120_000)

  it('-WhatIf applies to register and unregister only', () => {
    const r = drive(checkout(), 'status -WhatIf')
    expect([r.rec, r.said, r.exit]).toEqual([[], ['-WhatIf applies to register and unregister only'], '2'])
  }, 120_000)
})

describe('the two files as text', () => {
  it('both are pure ASCII: Windows PowerShell 5.1 and cmd.exe read them as ANSI', () => {
    for (const f of [SCRIPT, LAUNCHER]) expect([...readFileSync(f)].filter(b => b > 0x7f), f).toEqual([])
  })
  it('neither names a user: the paths come from the script\'s own folder and the user profile', () => {
    for (const f of [SCRIPT, LAUNCHER]) expect(readFileSync(f, 'utf8')).not.toMatch(/[\\/]Users[\\/]/i)
  })

  // The launcher is not named run-*.cmd (two guards pin that list), so what they ask of a launcher is asked here.
  const launcher = () => readFileSync(LAUNCHER, 'latin1')
  const commands = () => launcher().split(/\r?\n/).map(l => l.trim()).filter(l => l !== '' && !/^(rem\b|::|@?echo off$)/i.test(l))

  it('the launcher goes to the checkout, rotates its log, and runs the backup on a line that ends the script with its exit code (F331)', () => {
    expect(commands()).toEqual([
      'cd /d "%~dp0.."',
      'call "%~dp0rotate-log.cmd" "%USERPROFILE%\\.cynco\\backup.log" 2>> "%USERPROFILE%\\.cynco\\backup.rotate.log"',
      'bun --no-install engine\\backup\\run.ts >> "%USERPROFILE%\\.cynco\\backup.log" 2>&1 & call exit /b %%errorlevel%%',
    ])
  })
  it.skipIf(!win)('the launcher has Windows line endings', () => {
    // LF in the repository and CRLF in a Windows checkout (core.autocrlf), so this is asked on Windows only.
    expect(launcher()).toMatch(/\r\n$/)
    expect(launcher().replace(/\r\n/g, '')).not.toMatch(/[\r\n]/)
  })
})
