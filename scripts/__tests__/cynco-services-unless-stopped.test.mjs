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

// F343: the same switch starts the phone engine for the daemon's watch. Two things more are the script's then: an
// engine is never started beside another engine in its place, whichever slash that one was started with, and the
// start says what Task Scheduler kept of the run that ended, for the watch's log and notice.
/** The one line that reads another engine in the service's place. */
function seatLine() {
  const lines = text.split('\n').filter(l => /^\s*if \(\$UnlessStopped -and \$s\.Seat\) \{/.test(l))
  expect(lines).toHaveLength(1)
  return lines[0].trim()
}
/** The lines from the exit code to the answer, comments left out. */
function startedLines() {
  const from = text.indexOf("      $ended = ''\n")
  const to = text.indexOf('\n', text.indexOf('Write-Output "$($s.Name): started$ended"'))
  expect(from).toBeGreaterThan(-1)
  expect(to).toBeGreaterThan(from)
  return text.slice(from, to).split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
}
/** Runs a PowerShell file of this test's own and gives its lines. */
function lines(name, body) {
  const root = mkdtempSync(join(tmpdir(), `cynco-services-${name}-`))
  roots.push(root)
  const file = join(root, `${name}.ps1`)
  writeFileSync(file, body.join('\r\n'))
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { cwd: root, encoding: 'utf8', timeout: 60_000, windowsHide: true })
  expect(r.status, `${r.stdout}${r.stderr}`).toBe(0)
  return r.stdout.split(/\r?\n/).filter(l => l.trim() !== '').map(l => l.trim())
}

describe('cynco-services.ps1 start engine -UnlessStopped as text (F343)', () => {
  it('the engine row reads an engine started with either slash as in its place, and a one-shot as not', () => {
    const row = text.split('\n').find(l => l.includes("Name = 'engine'"))
    expect(row).toContain("Seat = 'engine[\\\\/]main\\.ts(?!.*--run-task)'")
    // What `stop engine` ends stays the phone engine's own command line.
    expect(row).toContain("Match = 'engine\\\\main\\.ts(?!.*--run-task)'")
  })
  it('the seat is looked at after a stop on purpose is known and before anything is started', () => {
    const start = text.slice(text.indexOf("    'start' {\n"), text.indexOf("    'stop' {\n"))
    const at = (s) => { const i = start.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i }
    expect(at('if ($UnlessStopped) {')).toBeLessThan(at('if ($UnlessStopped -and $s.Seat)'))
    expect(at('if ($UnlessStopped -and $s.Seat)')).toBeLessThan(at('would start (-WhatIf)'))
    expect(at('$ended = " (its program had ended with exit code')).toBeLessThan(at('Start-ScheduledTask -TaskName'))
  })
})

describe.skipIf(!win)('cynco-services.ps1 start engine -UnlessStopped, the lifted lines, against made-up processes (F343)', () => {
  /** What the seat line says for each list of `[image, command line]`, or `would start`. */
  const seat = (unless, lists) => lines('seat', [
    `$UnlessStopped = $${unless}`,
    "$s = @{ Name = 'engine'; Images = @('bun.exe'); Seat = 'engine[\\\\/]main\\.ts(?!.*--run-task)' }",
    ...lists.flatMap((procs) => [
      `$procs = @(${procs.map(([image, cmd], i) => `[pscustomobject]@{ Name = '${image}'; ProcessId = ${4000 + i}; CommandLine = '${cmd}' }`).join(', ')})`,
      "switch ('start') { 'start' {",
      `  ${seatLine()}`,
      "  'would start'",
      '} }',
    ]),
  ])

  it('a mission engine or one started by hand is in its place; a one-shot, an editor on the file and the daemon are not', () => {
    expect(seat('true', [
      [['bun.exe', 'bun engine/main.ts']],                                    // a mission's engine, started by Git Bash
      [['bun.exe', '"C:\\x\\bun.exe" --no-install engine\\main.ts']],          // a desk engine
      [['bun.exe', 'bun --no-install engine/main.ts --run-task C:\\t.json']], // a daemon one-shot
      [['Code.exe', 'code engine/main.ts'], ['bun.exe', 'bun --no-install engine\\daemon\\main.ts']],
      [],
    ])).toEqual([
      'engine: already running (pid 4000): another engine is in its place',
      'engine: already running (pid 4000): another engine is in its place',
      'would start', 'would start', 'would start',
    ])
  }, 120_000)

  it('without the switch nothing of this is asked: a start by hand is the owner\'s', () => {
    expect(seat('false', [[['bun.exe', 'bun engine/main.ts']]])).toEqual(['would start'])
  }, 120_000)

  it('the answer names the exit code Task Scheduler kept, for the supervisor only', () => {
    const block = (unless, result) => [`$UnlessStopped = $${unless}`, `$task = [pscustomobject]@{ Result = [uint32]${result} }`, ...startedLines()]
    expect(lines('started', [
      'function Get-ScheduledTaskInfo { param([Parameter(ValueFromPipeline = $true)] $InputObject) process { [pscustomobject]@{ LastTaskResult = $InputObject.Result } } }',
      'function Start-ScheduledTask { param($TaskName) }',
      "$s = @{ Name = 'engine'; Task = 'made up' }",
      ...block('true', 1), ...block('true', 3221225786), ...block('false', 1),
    ])).toEqual([
      'engine: started (its program had ended with exit code 1)',
      'engine: started (its program had ended with exit code 3221225786)',
      'engine: started',
    ])
  }, 120_000)
})
