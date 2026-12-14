// F330: the daemon's watch starts the embedding server again when it does not answer, through this script. A stop on
// purpose must hold: `start <name> -UnlessStopped` leaves a service whose task was ended, by hand or by this script's
// `stop`, or is disabled, as it is. Task Scheduler keeps that itself: the last result of a task that was ended is
// 267014 (SCHED_S_TASK_TERMINATED), where a program that died leaves its exit code.
//
// The line is lifted from the script and run in a PowerShell of this test's own against tasks made up here: nothing is
// asked of Task Scheduler, and no task is started, stopped or changed.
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

/** The one line that leaves a stopped service alone. */
function unlessLine() {
  const lines = text.split('\n').filter(l => /^\s*if \(\$UnlessStopped\) \{/.test(l))
  expect(lines).toHaveLength(1)
  return lines[0].trim()
}

describe('cynco-services.ps1 start -UnlessStopped as text (F330)', () => {
  it('the look comes after the process and the registration are known and before the task is started', () => {
    const start = text.slice(text.indexOf("    'start' {\n"), text.indexOf("    'stop' {\n"))
    const at = (s) => { const i = start.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i }
    const look = at('if ($UnlessStopped)')
    expect(at('already running (pid')).toBeLessThan(look)
    expect(at('not registered')).toBeLessThan(look)
    expect(look).toBeLessThan(at('would start (-WhatIf)'))
    expect(look).toBeLessThan(at('Start-ScheduledTask -TaskName'))
  })
  it('is refused with any other action, as -WhatIf is', () => {
    expect(text).toContain("if ($UnlessStopped -and $Action -ne 'start') { Write-Error '-UnlessStopped applies to start only'; exit 2 }")
  })
})

describe.skipIf(!win)('cynco-services.ps1 start -UnlessStopped, the lifted line, against made-up tasks (F330)', () => {
  /** What the line says of each `[state, last result]`, or `would start`. */
  function run(unless, cases) {
    const root = mkdtempSync(join(tmpdir(), 'cynco-services-unless-'))
    roots.push(root)
    const file = join(root, 'unless.ps1')
    writeFileSync(file, [
      `$UnlessStopped = $${unless}`,
      'function Get-ScheduledTaskInfo { param([Parameter(ValueFromPipeline = $true)] $InputObject) process { [pscustomobject]@{ LastTaskResult = $InputObject.Result } } }',
      "$s = @{ Name = 'embed' }",
      ...cases.flatMap(([state, result]) => [
        `$task = [pscustomobject]@{ State = '${state}'; Result = [uint32]${result} }`,
        "switch ('start') { 'start' {",
        `  ${unlessLine()}`,
        "  'would start'",
        '} }',
      ]),
    ].join('\r\n'))
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { cwd: root, encoding: 'utf8', timeout: 60_000, windowsHide: true })
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0)
    return r.stdout.split(/\r?\n/).filter(l => l.trim() !== '').map(l => l.trim())
  }

  it('a task that was ended or is disabled is left; one whose program ended by itself or was killed is started', () => {
    const ended = "embed: left stopped: its task was ended on purpose (this script's stop, or End in Task Scheduler)"
    expect(run('true', [
      ['Ready', 267014], ['Ready', 2147943691], ['Disabled', 1],
      ['Ready', 1],          // a kill by name: 2026-12-12
      ['Ready', 3221225786], // its console window closed
      ['Ready', 0],
    ])).toEqual([ended, ended, 'embed: left stopped: its task is disabled', 'would start', 'would start', 'would start'])
  }, 120_000)

  it('without the switch a start by hand starts it whatever its last result', () => {
    expect(run('false', [['Ready', 267014]])).toEqual(['would start'])
  }, 120_000)
})
