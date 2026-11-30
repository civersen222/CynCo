// F264: every CynCo service ran at Task Scheduler's default priority, 7: below-normal CPU, low disk priority and a
// low memory priority, inherited by its children. On 2026-11-30 a test suite run on this PC left the phone engine's
// event loop blocked for 144 seconds in one stretch (the loop watch's own lines), and nothing in the repository had
// chosen that priority. scripts/cynco-services.ps1 now registers its tasks at 4 (normal), corrects an existing task
// on `register`, and says so under a service's row in `status`.
//
// The script's `register` and `status` are never run here against Task Scheduler: the settings line is read as text,
// and the two lines that act on a task are lifted and run in a PowerShell of this test's own against tasks made up
// here, with a `Set-ScheduledTask` that only records what it was handed.
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..', '..')
const text = readFileSync(join(REPO, 'scripts', 'cynco-services.ps1'), 'utf8').replace(/\r\n/g, '\n')
const win = process.platform === 'win32'

const roots = []
afterAll(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }) })

/** The one line of the script that matches, trimmed. */
function line(re) {
  const lines = text.split('\n').filter(l => re.test(l))
  expect(lines, String(re)).toHaveLength(1)
  return lines[0].trim()
}
const settingsLine = () => line(/^\s*\$set = New-ScheduledTaskSettingsSet /)
const correctLine = () => line(/^\s*if \(\$task\) \{ \$was = \[int\]\$task\.Settings\.Priority;/)
const statusLine = () => line(/^\s*if \(\$task -and \$s\.Register -and \[int\]\$task\.Settings\.Priority -gt 6\)/)

/** Runs `body` (PowerShell lines) in a PowerShell of this test's own; answers its output lines. */
function run(body) {
  const root = mkdtempSync(join(tmpdir(), 'cynco-services-priority-'))
  roots.push(root)
  const file = join(root, 'case.ps1')
  writeFileSync(file, body.join('\r\n'))
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { cwd: root, encoding: 'utf8', timeout: 60_000, windowsHide: true })
  expect(r.status, `${r.stdout}${r.stderr}`).toBe(0)
  return r.stdout.split(/\r?\n/).filter(l => l.trim() !== '').map(l => l.trim())
}

describe('cynco-services.ps1 as text: the priority its tasks start at is chosen, and it is a normal one (F264)', () => {
  it('one number, 4, and the settings of a new task carry it', () => {
    expect(line(/^\$TaskPriority = /)).toBe('$TaskPriority = 4')
    expect(settingsLine()).toContain(' -Priority $TaskPriority')
    // Task Scheduler's normal levels are 4 to 6; 7 and 8 are below normal with low disk priority, 9 and 10 idle.
    const n = Number(/= (\d+)$/.exec(line(/^\$TaskPriority = /))[1])
    expect(n).toBeGreaterThanOrEqual(4)
    expect(n).toBeLessThanOrEqual(6)
  })

  it('register corrects a task that is already there, and status says when one would start below normal', () => {
    expect(correctLine()).toContain('Set-ScheduledTask -InputObject $task')
    expect(correctLine()).toContain('$task.Settings.Priority = $TaskPriority')
    expect(statusLine()).toContain('cynco-services.ps1 register {2}')
  })
})

describe.skipIf(!win)('cynco-services.ps1: the two lines that act on a task\'s priority, run against made-up tasks (F264)', () => {
  it('register sets a task at 7 or 9 to 4 and says the service must be restarted; a task at 4 is left alone', () => {
    const out = run([
      line(/^\$TaskPriority = /),
      '$script:handed = @()',
      'function Set-ScheduledTask { param($InputObject) $script:handed += [int]$InputObject.Settings.Priority }',
      "$s = @{ Name = 'engine'; Task = 'CynCo headless engine'; Register = @{} }",
      'foreach ($p in 7, 4, 9) {',
      '  $task = [pscustomobject]@{ Settings = [pscustomobject]@{ Priority = $p } }',
      "  switch ('register') { 'register' {",
      `    ${correctLine()}`,
      "    'NOT REACHED: the line ends the register branch for a task that exists'",
      '  } }',
      '  "left at $($task.Settings.Priority)"',
      '}',
      '"handed=$($script:handed -join \',\')"',
    ])
    expect(out).toEqual([
      "engine: task 'CynCo headless engine' already registered; its priority is now 4 (was 7) - stop and start it for that to take hold",
      'left at 4',
      "engine: task 'CynCo headless engine' already registered",
      'left at 4',
      "engine: task 'CynCo headless engine' already registered; its priority is now 4 (was 9) - stop and start it for that to take hold",
      'left at 4',
      // Task Scheduler was handed the task twice, each time already carrying 4.
      'handed=4,4',
    ])
  }, 120_000)

  it('status names the priority of a task of this script\'s that would start below normal, and says nothing of one at normal, of a task this script does not register, or of no task', () => {
    const out = run([
      'foreach ($c in @(@{ p = 7; own = $true; name = \'daemon\' }, @{ p = 4; own = $true; name = \'engine\' }, @{ p = 6; own = $true; name = \'embed\' }, @{ p = 7; own = $false; name = \'listener\' }, @{ p = $null; own = $true; name = \'watch\' }, @{ p = 9; own = $true; name = \'watch\' })) {',
      '  $task = if ($null -ne $c.p) { [pscustomobject]@{ Settings = [pscustomobject]@{ Priority = $c.p } } } else { $null }',
      '  $s = @{ Name = $c.name }',
      '  if ($c.own) { $s.Register = @{} }',
      `  ${statusLine()}`,
      '}',
    ])
    expect(out).toEqual([
      "priority: 7, below normal (Task Scheduler's default): a busy PC starves this service - run: cynco-services.ps1 register daemon, then stop and start it",
      "priority: 9, below normal (Task Scheduler's default): a busy PC starves this service - run: cynco-services.ps1 register watch, then stop and start it",
    ])
  }, 120_000)
})
