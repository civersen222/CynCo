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

// F343: the same switch starts the phone engine for the daemon's watch. The script then answers for more than a stop:
// an engine is never started beside another engine, whichever slash that one was started with; a task whose last run
// cannot be read, or that Task Scheduler calls running, is not started; and "started" says what Task Scheduler kept of
// the run that ended, for the watch's log and notice.
//
// Here the whole start branch is lifted from the script, with the engine's own row and the line that finds its
// process, and run in a PowerShell of this test's own against tasks and processes made up here. Start-ScheduledTask
// is a stand-in that says it was called.

/** The body of the script's `'start' { ... }` case, comments left out. */
function startBranch() {
  const open = "    'start' {\n"
  const body = text.slice(text.indexOf(open) + open.length, text.indexOf("    'stop' {\n")).split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'))
  expect(body.pop()).toBe('}')
  expect(body.some(l => l.startsWith('Start-ScheduledTask -TaskName'))).toBe(true)
  return body
}
/** A service's row as the script writes it, and the line that finds its process among `$procs`. */
function rowOf(name) {
  const row = text.split('\n').find(l => l.trim().startsWith(`@{ Name = '${name}';`))
  expect(row, name).toBeDefined()
  return row.trim().replace(/,$/, '')
}
function procLine() {
  const found = text.split('\n').filter(l => /^\s*\$proc = \$procs \|/.test(l))
  expect(found).toHaveLength(1)
  return found[0].trim()
}

/**
 * What the start branch says for each case: `{ unless, state, result, procs }`, where `result` is the task's last
 * result (null: it cannot be read) and `procs` a list of `[image, command line]`. One answer line a case, with
 * `(task started)` before it when the task was started.
 */
function start(service, cases) {
  const root = mkdtempSync(join(tmpdir(), 'cynco-services-start-'))
  roots.push(root)
  const file = join(root, 'start.ps1')
  const branch = startBranch()
  writeFileSync(file, [
    "$repo = 'C:\\made-up'; $WhatIf = $false; $guardRefusal = $null; $daemonRefused = $false",
    'function Get-ScheduledTaskInfo { param([Parameter(ValueFromPipeline = $true)] $InputObject) process { if ($null -ne $InputObject.Result) { [pscustomobject]@{ LastTaskResult = $InputObject.Result } } } }',
    "function Start-ScheduledTask { param($TaskName) Write-Output '(task started)' }",
    `$s = ${rowOf(service)}`,
    ...cases.flatMap(c => [
      `$UnlessStopped = $${c.unless ?? true}`,
      `$task = [pscustomobject]@{ State = '${c.state ?? 'Ready'}'; Result = ${c.result === null ? '$null' : `[uint32]${c.result ?? 1}`} }`,
      `$procs = @(${(c.procs ?? []).map(([image, cmd], i) => `[pscustomobject]@{ Name = '${image}'; ProcessId = ${4000 + i}; CommandLine = '${cmd}' }`).join(', ')})`,
      procLine(),
      "Write-Output '--'",
      "switch ('start') { 'start' {",
      ...branch,
      '} }',
    ]),
  ].join('\r\n'))
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { cwd: root, encoding: 'utf8', timeout: 90_000, windowsHide: true })
  expect(r.status, `${r.stdout}${r.stderr}`).toBe(0)
  expect(r.stderr.trim(), r.stderr).toBe('')
  const answers = []
  for (const line of r.stdout.split(/\r?\n/).map(l => l.trim()).filter(Boolean)) {
    if (line === '--') answers.push([])
    else answers[answers.length - 1].push(line)
  }
  expect(answers).toHaveLength(cases.length)
  return answers.map(a => a.join(' | '))
}

const MISSION = ['bun.exe', 'bun engine/main.ts']                                        // started by Git Bash: a forward slash
const PHONE = ['bun.exe', '"C:\\x\\bun.exe" --no-install engine\\main.ts']               // the task's own command line
const ONE_SHOT = ['bun.exe', 'bun --no-install engine/main.ts --run-task C:\\t.json']
const STARTED = '(task started) | engine: started'

describe('cynco-services.ps1 start engine -UnlessStopped as text (F343)', () => {
  it('the engine row reads an engine by its path, started with either slash, and a one-shot as none', () => {
    const row = rowOf('engine')
    expect(row).toContain("Seat = '(^|[\\s\"''\\\\/])engine[\\\\/]main\\.ts(?=[\"''\\s]|$)(?!.*--run-task)'")
    // What `stop engine` ends stays the phone engine's own command line.
    expect(row).toContain("Match = 'engine\\\\main\\.ts(?!.*--run-task)'")
  })
  it('a stop on purpose is read first, then another engine, and both before anything is started', () => {
    const branch = startBranch().join('\n')
    const at = (s) => { const i = branch.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i }
    expect(at('if ($UnlessStopped) {')).toBeLessThan(at('if ($UnlessStopped -and $s.Seat)'))
    expect(at('if ($UnlessStopped -and $s.Seat)')).toBeLessThan(at('would start (-WhatIf)'))
    expect(at('would start (-WhatIf)')).toBeLessThan(at('Start-ScheduledTask -TaskName'))
  })
})

describe.skipIf(!win)('cynco-services.ps1 start -UnlessStopped, the whole start branch, against made-up tasks and processes (F343)', () => {
  it('an engine that ended by itself is started, and the answer names the exit code Task Scheduler kept', () => {
    expect(start('engine', [{ result: 1 }, { result: 3221225786 }, { result: 0 }])).toEqual([
      `${STARTED} (its program had ended with exit code 1)`,
      `${STARTED} (its program had ended with exit code 3221225786)`,
      `${STARTED} (its program had ended with exit code 0)`,
    ])
  }, 120_000)

  it('a task ended on purpose, disabled, or whose last run cannot be read is left stopped', () => {
    expect(start('engine', [{ result: 267014 }, { result: 2147943691 }, { state: 'Disabled', result: 1 }, { result: null }])).toEqual([
      "engine: left stopped: its task was ended on purpose (this script's stop, or End in Task Scheduler)",
      "engine: left stopped: its task was ended on purpose (this script's stop, or End in Task Scheduler)",
      'engine: left stopped: its task is disabled',
      'engine: left stopped: what Task Scheduler kept of its last run could not be read',
    ])
  }, 120_000)

  it('a task Task Scheduler calls running is not started a second time, listed process or not; one that never ran is started with no exit code to name', () => {
    expect(start('engine', [{ state: 'Running', result: 267009 }, { state: 'Ready', result: 267009 }, { result: 267011 }])).toEqual([
      'engine: already running (Task Scheduler says its task is running)',
      'engine: already running (Task Scheduler says its task is running)',
      STARTED,
    ])
  }, 120_000)

  it('another engine in its place is never started beside; a one-shot, an editor on the file and another program\'s main.ts are no engine', () => {
    expect(start('engine', [
      { procs: [MISSION] },
      { procs: [PHONE] },
      { procs: [ONE_SHOT] },
      { procs: [['Code.exe', 'code engine/main.ts'], ['bun.exe', 'bun --no-install engine\\daemon\\main.ts'], ['bun.exe', 'bun myengine/main.ts'], ['bun.exe', 'bun engine/main.tsx']] },
    ])).toEqual([
      'engine: already running (pid 4000): another engine is in its place',
      'engine: already running (pid 4000)',
      `${STARTED} (its program had ended with exit code 1)`,
      `${STARTED} (its program had ended with exit code 1)`,
    ])
  }, 120_000)

  it('without the switch a start by hand is as before: no seat, no last result, no exit code in its answer', () => {
    expect(start('engine', [{ unless: false, result: 267014, procs: [MISSION] }, { unless: false, state: 'Running', result: 267009 }, { unless: false, result: null }, { unless: false, procs: [PHONE] }])).toEqual([
      STARTED, STARTED, STARTED, 'engine: already running (pid 4000)',
    ])
  }, 120_000)

  it('the embedding server\'s row has no seat: it is started for an exit code and left for a stop, as F330 has it', () => {
    expect(start('embed', [{ result: 1, procs: [MISSION] }, { result: 267014 }])).toEqual([
      '(task started) | embed: started (its program had ended with exit code 1)',
      "embed: left stopped: its task was ended on purpose (this script's stop, or End in Task Scheduler)",
    ])
  }, 120_000)
})
