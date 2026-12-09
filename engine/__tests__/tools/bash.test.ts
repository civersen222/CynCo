import { describe, expect, it } from 'bun:test'
import { bashDefaultTimeoutMs, bashMaxTimeoutMs, bashTool, bashToolEnv, failedOutput, formatBashFailure, longCommandRefusal } from '../../tools/impl/bash.js'
import { getShellInfo } from '../../tools/shellInfo.js'
import { tmpdir } from 'os'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'

// A realistic red pytest run: the traceback legitimately contains the word
// AttributeError, and the process exits non-zero. Nothing here is a harness
// fault — the suite ran and reported results.
const PYTEST_RED_OUTPUT = [
  '============================= test session starts ==============================',
  'platform win32 -- Python 3.11.5, pytest-8.0.0, pluggy-1.4.0',
  'collected 12 items',
  '',
  'tests/test_econ.py ..F.......F.                                          [100%]',
  '',
  '=================================== FAILURES ===================================',
  '_______________________________ test_build_wonder ______________________________',
  '',
  '    def test_build_wonder():',
  '        city = make_city()',
  '>       assert city.wonder.happiness == 3',
  "E       AttributeError: 'NoneType' object has no attribute 'happiness'",
  '',
  'tests/test_econ.py:42: AttributeError',
  '=========================== short test summary info ============================',
  "FAILED tests/test_econ.py::test_build_wonder - AttributeError: 'NoneType'",
  '2 failed, 10 passed in 3.1s',
].join('\n')

const SCRIPT_CRASH_OUTPUT = [
  'Traceback (most recent call last):',
  '  File "myscript.py", line 7, in <module>',
  '    print(cfg.name)',
  "AttributeError: 'NoneType' object has no attribute 'name'",
].join('\n')

describe('Bash tool', () => {
  it('has correct metadata', () => {
    expect(bashTool.name).toBe('Bash')
    expect(bashTool.tier).toBe('approval')
  })

  it('executes a command and returns stdout', async () => {
    const result = await bashTool.execute({ command: 'echo hello' }, tmpdir())
    expect(result.isError).toBe(false)
    expect(result.output.trim()).toBe('hello')
  })

  it('returns stderr on failure', async () => {
    const result = await bashTool.execute({ command: 'ls /nonexistent_dir_xyz' }, tmpdir())
    expect(result.isError).toBe(true)
  })

  it('respects timeout', async () => {
    const result = await bashTool.execute({ command: 'sleep 30', timeout: 1000 }, tmpdir())
    expect(result.isError).toBe(true)
    expect(result.output).toContain('timeout')
  }, 10000)

  /**
   * A killed command returned the bare sentence "Error: command timeout after
   * 60000ms" and nothing else. Two of the Wave 4 agent's Bash errors were this,
   * on a target suite measured at ~52s: it had asked for 60s (the default is
   * 120s), lost the race, and got back zero information — not the partial pytest
   * report, not the fact that it may ask for up to 600s. So it had no way to tell
   * "my command hangs" from "my budget was too small", which are opposite fixes.
   */
  it('a timeout says what the budget was, that it can be raised, and how far the command got', async () => {
    const cmd = 'node -e "process.stdout.write(\'collected 12 items\'); setTimeout(()=>{},60000)"'
    const result = await bashTool.execute({ command: cmd, timeout: 1500 }, tmpdir())
    expect(result.isError).toBe(true)
    expect(result.output).toContain('1500ms')
    expect(result.output).toContain('600000')
    expect(result.output).toContain('collected 12 items')
  }, 20000)
})

describe('failedOutput (which stream the model actually gets to see)', () => {
  // pytest writes its report to stdout. pygame/SDL, libpng, plugin warnings and
  // deprecation notices routinely write to stderr. Choosing `stderr || stdout`
  // means one line of unrelated noise hides the entire test report.
  it('keeps stdout when stderr also has content', () => {
    const out = failedOutput('hello from SDL\n', PYTEST_RED_OUTPUT, 1)
    expect(out).toContain('2 failed')
    expect(out).toContain('hello from SDL')
  })

  it('still reports stderr when stdout is empty', () => {
    expect(failedOutput('NameError: name x is not defined\n', '', 1)).toContain('NameError')
  })

  it('falls back to the exit code when both streams are empty', () => {
    expect(failedOutput('', '', 137)).toContain('137')
  })

  // Gilded I4d2b3g. Every Bash call in that run came back as the single line
  // `Command exited with code 66` — no stream, no signal, no shell named. The
  // run read that as its own mistake, rewrote the command eight times, and
  // never learned that `Write-Host "hello"` was failing too. A failure that
  // prints nothing at all is the one case where the tool must volunteer what
  // it knows, because the model has nothing else to reason from.
  it('names the shell when a failure produced no output at all', () => {
    const out = failedOutput('', '', 66, 'shell=powershell.exe, signal=none')
    expect(out).toContain('66')
    expect(out).toContain('powershell.exe')
    expect(out).toContain('no output')
  })

  it('tells the model that a no-output failure is not the command it wrote', () => {
    const out = failedOutput('', '', 66, 'shell=powershell.exe, signal=none')
    expect(out).toContain('not that the command was wrong')
  })

  it('reports the signal when the shell was killed rather than exiting', () => {
    const out = failedOutput('', '', null, 'shell=powershell.exe, signal=SIGKILL')
    expect(out).toContain('SIGKILL')
  })

  // The timeout branch reuses this to show whatever was collected before the
  // kill, and there the explanation is already known and is the opposite one:
  // the command DID run, it ran too long. Handing it "the shell failed to run
  // it" would contradict the sentence it is pasted underneath.
  it('offers no shell theory when the caller already knows why it died', () => {
    const out = failedOutput('', '', null, undefined, 'nothing')
    expect(out).toBe('nothing')
  })

  // The diagnosis banner is applied on top of failedOutput's text, and it must
  // not swallow the one message that carries the whole explanation.
  it('the no-output explanation survives formatBashFailure', () => {
    const out = formatBashFailure('python --version',
      failedOutput('', '', 66, 'shell=powershell.exe, signal=none'))
    expect(out).toContain('no output')
    expect(out).toContain('powershell.exe')
  })

  // The circuit breaker quotes the original error back through `.slice(0, 300)`,
  // and this explanation matters most in exactly the case that trips it: three
  // silent failures in a row. If it does not fit, the mechanism reacting to the
  // retry loop decapitates the one message that would have ended it.
  it('fits inside the 300 characters the circuit breaker quotes back', () => {
    const out = formatBashFailure('python --version',
      failedOutput('', '', 66, 'shell=powershell.exe, signal=none'))
    expect(out.slice(0, 300)).toContain('not that the command was wrong')
  })

  it('a red pytest run with stderr noise is not mistaken for a runtime error', () => {
    const out = failedOutput('libpng warning: iCCP known incorrect sRGB profile\n', PYTEST_RED_OUTPUT, 1)
    expect(out).not.toContain('[ERROR:')
  })
})

describe('formatBashFailure (no diagnosis banner on test-runner output)', () => {
  it('returns red pytest output verbatim — no [ERROR: runtime] banner', () => {
    const out = formatBashFailure('python -m pytest tests/ -q', PYTEST_RED_OUTPUT)
    expect(out).not.toContain('[ERROR:')
    expect(out).toBe(PYTEST_RED_OUTPUT)
  })

  it('still diagnoses a genuine crash from a non-test command', () => {
    const out = formatBashFailure('python myscript.py', SCRIPT_CRASH_OUTPUT)
    expect(out).toContain('[ERROR: runtime]')
    expect(out).toContain(SCRIPT_CRASH_OUTPUT)
  })

  it('still diagnoses a pytest command that never ran a suite (collection error)', () => {
    const collectionError = [
      'ImportError while loading conftest',
      'ModuleNotFoundError: No module named "gilded"',
      'errors during collection',
    ].join('\n')
    const out = formatBashFailure('python -m pytest tests/', collectionError)
    expect(out).toContain('[ERROR:')
  })

  it('returns red vitest output verbatim', () => {
    const vitestRed = [
      'FAIL  engine/__tests__/foo.test.ts > does a thing',
      "TypeError: Cannot read properties of undefined (reading 'x')",
      ' Test Files  1 failed | 20 passed (21)',
      '      Tests  2 failed | 130 passed (132)',
    ].join('\n')
    const out = formatBashFailure('npx vitest run', vitestRed)
    expect(out).not.toContain('[ERROR:')
  })
})

describe('Bash tool banner suppression (end to end)', () => {
  // The output is base64-carried so the same command string is valid in bash,
  // pwsh and powershell.
  const emit = (text: string) =>
    `node -e "process.stdout.write(Buffer.from('${Buffer.from(text).toString('base64')}','base64').toString()); process.exit(1)"`

  /**
   * A directory whose `npm test` fails with the given output.
   *
   * This used to be `node -e "…" python -m pytest tests/` — the trailing argv
   * ran nothing and existed only so that a substring search for "pytest" would
   * find one. That search was the defect: it also found the word in `rg -n
   * pytest docs/brief.md` and in a commit message, and invented a test result
   * from each. Detection is anchored at command position now, so the fixture
   * has to name a runner where a runner actually goes. `npm test` is one, it
   * needs nothing installed, and the command really does run and really does
   * exit non-zero.
   */
  function npmTestDir(output: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'banner-e2e-'))
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'banner-e2e', version: '1.0.0', private: true,
      scripts: { test: emit(output) },
    }))
    return dir
  }

  it('a failing test run comes back without the diagnosis banner', async () => {
    const result = await bashTool.execute({ command: 'npm test' }, npmTestDir(PYTEST_RED_OUTPUT))
    // A non-zero exit is still an error result — only the banner is gone.
    expect(result.isError).toBe(true)
    expect(result.output).not.toContain('[ERROR:')
    expect(result.output).toContain('2 failed, 10 passed')
  }, 60000)

  it('a failing plain script still gets the diagnosis banner', async () => {
    const result = await bashTool.execute({ command: emit(SCRIPT_CRASH_OUTPUT) }, tmpdir())
    expect(result.isError).toBe(true)
    expect(result.output).toContain('[ERROR: runtime]')
  }, 20000)
})

describe('Bash tool — redirecting the model to the purpose-built tool', () => {
  it('a successful file read carries the Read hint and every byte of output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bash-hint-'))
    const file = join(dir, 'sample.py')
    writeFileSync(file, 'def alpha():\n    return 1\n')

    // PowerShell on Windows, bash elsewhere; toolHints' READ_COMMANDS knows both.
    const read = process.platform === 'win32' ? 'Get-Content' : 'cat'
    const result = await bashTool.execute({ command: `${read} "${file}"` }, dir)

    expect(result.isError).toBe(false)
    expect(result.output).toContain('Read tool')
    expect(result.output).toContain('def alpha()')
  }, 20000)

  it('a real command gets no hint at all', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bash-hint-'))
    const result = await bashTool.execute({ command: 'echo done' }, dir)
    expect(result.isError).toBe(false)
    expect(result.output).not.toContain('Note: prefer')
  }, 20000)
})

/**
 * The unit tests in shellInfo.test.ts prove the translation; this proves it is
 * wired in. Deliberately not conditioned on the host shell: the POSIX env prefix
 * is what briefs are written with, and after this change it has to work on every
 * shell CynCo runs on — natively on bash, by translation on either PowerShell.
 */
describe('Bash tool — a POSIX env-var prefix runs instead of being refused', () => {
  // No `||` in here, deliberately. The first version of this probe read
  // `process.env.X || 'unset'` and came back refused: the operator scan is
  // textual and does not know that `||` inside a quoted JS argument is not a
  // shell operator. That direction of error is the safe one — it falls through
  // to the instructive message rather than mistranslating — but it is a real
  // limit worth pinning here so nobody reads a future failure as a regression.
  const readVar = 'node -e "process.stdout.write(String(process.env.CYNCO_PROBE))"'

  it('sets the variable for the command', async () => {
    const result = await bashTool.execute({ command: `CYNCO_PROBE=hello ${readVar}` }, tmpdir())
    expect(result.isError).toBe(false)
    expect(result.output).toContain('hello')
  }, 20000)

  it('still refuses — with the rewrite named — when a second command follows', async () => {
    const result = await bashTool.execute(
      { command: `CYNCO_PROBE=hello ${readVar}; echo after` },
      tmpdir(),
    )
    if (getShellInfo().isPowerShell) {
      expect(result.isError).toBe(true)
      expect(result.output).toContain('$env:CYNCO_PROBE="hello"')
    } else {
      expect(result.isError).toBe(false)
    }
  }, 20000)
})

/**
 * The default budget is 120s, and the mission the engine spends most of its
 * life running has a test suite that takes 135.
 *
 * Measured on the Stage 11I money-supply run: five Bash calls died with
 * "command timeout after 120000ms" and zero bytes collected, every one of them
 * `python -m pytest gilded/tests`. Half that mission's stated job was "bring
 * the suite back to 16 failures or fewer", and the model could not once see
 * the number it was being graded on. Ten minutes of wall clock went to killed
 * processes, but the cost that mattered was the missing measurement.
 *
 * The operator ALREADY raises this cap — `scripts/dispatch-mission.sh` exports
 * CYNCO_CHECK_TIMEOUT_MS=600000 so the driver's copy of the gate can finish.
 * The model's copy of the same command was still capped at two minutes, which
 * is the Wave 9d finding (`commandTimeoutMs`, contractVerify.ts:283) one layer
 * down: the cap was raised where the operator could see it and left alone
 * where the work happens.
 *
 * `timeout` passed on the call still wins, and the 600s ceiling still holds —
 * this only moves the floor that applies when the model says nothing.
 */
describe('the default timeout is the operator\'s to raise', () => {
  const clear = () => {
    delete process.env.CYNCO_BASH_TIMEOUT_MS
    delete process.env.CYNCO_CHECK_TIMEOUT_MS
  }

  it('is two minutes when the operator has said nothing', () => {
    clear()
    expect(bashDefaultTimeoutMs()).toBe(120_000)
  })

  it('reads CYNCO_BASH_TIMEOUT_MS', () => {
    clear()
    process.env.CYNCO_BASH_TIMEOUT_MS = '300000'
    expect(bashDefaultTimeoutMs()).toBe(300_000)
    clear()
  })

  it('falls back to CYNCO_CHECK_TIMEOUT_MS, because it is the same command', () => {
    // The driver runs the held-out gate under this variable and the model runs
    // the suite the gate wraps. An operator who raised one meant both.
    clear()
    process.env.CYNCO_CHECK_TIMEOUT_MS = '450000'
    expect(bashDefaultTimeoutMs()).toBe(450_000)
    clear()
  })

  it('prefers the more specific variable when both are set', () => {
    clear()
    process.env.CYNCO_BASH_TIMEOUT_MS = '200000'
    process.env.CYNCO_CHECK_TIMEOUT_MS = '450000'
    expect(bashDefaultTimeoutMs()).toBe(200_000)
    clear()
  })

  it('ignores a value that would mean "wait forever"', () => {
    // 0 and NaN both make exec() drop the timeout entirely. That is the exact
    // failure the cap exists to prevent, so a bad value is ignored rather than
    // obeyed.
    for (const bad of ['0', '-1', 'soon', '']) {
      clear()
      process.env.CYNCO_BASH_TIMEOUT_MS = bad
      expect(bashDefaultTimeoutMs()).toBe(120_000)
    }
    clear()
  })

  it('lets the environment raise the ceiling above ten minutes (F142)', () => {
    // The wave-13 dispatch exported 1500000 for a 22-minute suite and every
    // call was still cut at 600000. An operator who raises the variable above
    // the ceiling meant the ceiling.
    clear()
    process.env.CYNCO_BASH_TIMEOUT_MS = '1500000'
    expect(bashMaxTimeoutMs()).toBe(1_500_000)
    expect(bashDefaultTimeoutMs()).toBe(1_500_000)
    clear()
  })

  it('the ceiling is ten minutes when the operator has said nothing', () => {
    clear()
    expect(bashMaxTimeoutMs()).toBe(600_000)
    clear()
  })

  it('a value below the default ceiling lowers the default, not the ceiling', () => {
    clear()
    process.env.CYNCO_BASH_TIMEOUT_MS = '300000'
    expect(bashDefaultTimeoutMs()).toBe(300_000)
    expect(bashMaxTimeoutMs()).toBe(600_000)
    clear()
  })

  it('does not let the environment raise the ceiling past an hour', () => {
    clear()
    process.env.CYNCO_BASH_TIMEOUT_MS = '99999999'
    expect(bashMaxTimeoutMs()).toBe(3_600_000)
    expect(bashDefaultTimeoutMs()).toBe(3_600_000)
    clear()
  })

  it('still lets an explicit timeout win, and still caps it', async () => {
    clear()
    process.env.CYNCO_BASH_TIMEOUT_MS = '600000'
    // A raised floor must not stop the model asking for a SHORTER budget on a
    // command it expects to hang; otherwise every probe costs ten minutes.
    const result = await bashTool.execute({ command: 'sleep 30', timeout: 1000 }, tmpdir())
    expect(result.isError).toBe(true)
    expect(result.output).toContain('1000ms')
    clear()
  }, 20000)

  it('tells the model the budget it actually has', () => {
    // The schema description is the only place the model learns the default.
    // If it says 120000 while the floor is 300000, the model rations a budget
    // it does not have — the mirror of the Stage 11C finding, where a 3-second
    // check described as "a few minutes" was called twice in 911 calls.
    clear()
    process.env.CYNCO_BASH_TIMEOUT_MS = '300000'
    const desc = (bashTool.inputSchema as any).properties.timeout.description
    expect(desc).toContain('300000')
    clear()
  })
})

// Final review I1 / T6 N2: the mission keys are the HARNESS's, not the model's.
// `LOCALCODE_MISSION_CHECK` names the check command and `CYNCO_MARKER_CHECK`
// the driver's marker check (the suite gate with its sealed baseline): neither
// may reach the shell the model runs commands in.
describe('bashToolEnv — what the model\'s shell inherits', () => {
  it('drops LOCALCODE_MISSION_* and CYNCO_MARKER_CHECK*, keeps the rest, forces UTF-8', () => {
    const env = bashToolEnv({
      PATH: '/usr/bin',
      LOCALCODE_MISSION_CHECK: 'python gate.py', LOCALCODE_MISSION_MARKER: 'm', LOCALCODE_MISSION_CWD: 'C:/r', LOCALCODE_MISSION_BASE: 'abc',
      CYNCO_MARKER_CHECK: 'CHK_SUITE_BASELINE=C:/h/.cynco/heldout/c/b.txt python g.py', CYNCO_MARKER_CHECK_TIMEOUT_MS: '1800000',
      CYNCO_BASH_TIMEOUT_MS: '300000', LOCALCODE_APPROVE_ALL: 'true',
    })
    expect(Object.keys(env).filter(k => k.startsWith('LOCALCODE_MISSION_') || k.startsWith('CYNCO_MARKER_CHECK'))).toEqual([])
    expect(env.PATH).toBe('/usr/bin')
    expect(env.CYNCO_BASH_TIMEOUT_MS).toBe('300000')
    expect(env.LOCALCODE_APPROVE_ALL).toBe('true')
    expect(env.PYTHONIOENCODING).toBe('utf-8')
    expect(env.PYTHONUTF8).toBe('1')
  })

  it('is the env the Bash tool runs with', async () => {
    const prev = process.env.CYNCO_MARKER_CHECK
    process.env.CYNCO_MARKER_CHECK = 'secret-marker-check-7f2'
    try {
      const shell = getShellInfo()
      const command = shell.isPowerShell ? 'Write-Output "MC=$env:CYNCO_MARKER_CHECK"' : 'echo "MC=$CYNCO_MARKER_CHECK"'
      const result = await bashTool.execute({ command }, tmpdir())
      expect(result.output).toContain('MC=')
      expect(result.output).not.toContain('secret-marker-check-7f2')
    } finally {
      if (prev === undefined) delete process.env.CYNCO_MARKER_CHECK; else process.env.CYNCO_MARKER_CHECK = prev
    }
  }, 20000)
})

// F242, slice S5: the exit code of the one process the call ran rides on the result (types.ts).
describe('Bash exitCode', () => {
  it('is 0 on success and the shell status on failure', async () => {
    const ok = await bashTool.execute({ command: 'echo hello' }, tmpdir())
    expect(ok.exitCode).toBe(0)
    const bad = await bashTool.execute({ command: 'exit 3' }, tmpdir())
    expect(bad.isError).toBe(true)
    expect(bad.exitCode).toBe(3)
  })

  it('is null when Stop or the timeout ended the command', async () => {
    const timedOut = await bashTool.execute({ command: 'sleep 30', timeout: 1000 }, tmpdir())
    expect(timedOut.isError).toBe(true)
    expect(timedOut.exitCode).toBeNull()
    const ac = new AbortController()
    const running = bashTool.execute({ command: 'sleep 30' }, tmpdir(), ac.signal)
    setTimeout(() => ac.abort(), 500)
    const stopped = await running
    expect(stopped.output).toContain('stopped')
    expect(stopped.exitCode).toBeNull()
  }, 20000)

  /**
   * N130 (docs/NOW.md backlog): under `powershell -Command` a native program's failing exit code reached the
   * model as 1 whatever the program returned (measured 2026-11-24 with this tool: `cmd /c exit 3`, git's 129
   * and pytest's 4 all answered 1; `; exit $LASTEXITCODE` carried each, but also answered 0 for a failed cmdlet
   * and for a program that does not exist, so that is not what the tool appends). A command whose last element
   * is a native program now carries the program's code; a cmdlet last is as before (1).
   */
  it.skipIf(!getShellInfo().isPowerShell)('a native program last carries its own exit code; a cmdlet or a missing program last still reads 1 (PowerShell only)', async () => {
    const codes: Array<[string, number | null, boolean]> = []
    for (const command of [
      'cmd /c exit 3', 'git --no-such-option', 'cmd /c exit 5 > $null', 'Write-Output a; cmd /c exit 4',
      'Get-Item C:\\no-such-item-of-this-test', 'cmd /c exit 3; Get-Item C:\\no-such-item-of-this-test',
      'no-such-program-of-this-test', 'cmd /c exit 0', 'cmd /c exit 3 | Out-Null',
    ]) {
      const r = await bashTool.execute({ command }, tmpdir())
      codes.push([command, r.exitCode ?? null, r.isError])
    }
    expect(codes).toEqual([
      ['cmd /c exit 3', 3, true], ['git --no-such-option', 129, true], ['cmd /c exit 5 > $null', 5, true], ['Write-Output a; cmd /c exit 4', 4, true],
      ['Get-Item C:\\no-such-item-of-this-test', 1, true], ['cmd /c exit 3; Get-Item C:\\no-such-item-of-this-test', 1, true],
      ['no-such-program-of-this-test', 1, true], ['cmd /c exit 0', 0, false], ['cmd /c exit 3 | Out-Null', 1, true],
    ])
  }, 60000)

  // Wave 15b. P3-F7: a native program that exits 0 while `$?` is false (Windows PowerShell 5.1 with the program's
  // stderr redirected; measured `q=False l=0`) reads 1, as before wave 15. And a missing program last reads 1 even
  // when an earlier program of the same command left a code (the first build reported the earlier 3).
  it.skipIf(!getShellInfo().isPowerShell)('a zero exit with $? false reads 1, and a missing program last never reports an earlier program\'s code (PowerShell only)', async () => {
    const codes: Array<[string, number | null, boolean]> = []
    for (const command of [
      'cmd /c "echo x 1>&2" 2> $null', 'cmd /c exit 3; no-such-program-of-this-test', 'cmd /c exit 3\nno-such-program-of-this-test',
      'cmd /c exit 3; cmd /c exit 4', 'cmd /c exit 3; cmd /c exit 0',
    ]) {
      const r = await bashTool.execute({ command }, tmpdir())
      codes.push([command, r.exitCode ?? null, r.isError])
    }
    expect(codes).toEqual([
      ['cmd /c "echo x 1>&2" 2> $null', 1, true], ['cmd /c exit 3; no-such-program-of-this-test', 1, true], ['cmd /c exit 3\nno-such-program-of-this-test', 1, true],
      ['cmd /c exit 3; cmd /c exit 4', 4, true], ['cmd /c exit 3; cmd /c exit 0', 0, false],
    ])
  }, 60000)

  // Wave 15c (N6): the reset is not placed in front of a last statement that reads `$LASTEXITCODE` or `$?`, so the
  // model's own command sees the status the statement before it left, as written.
  it.skipIf(!getShellInfo().isPowerShell)('a last statement that reads $LASTEXITCODE sees the earlier program\'s code (PowerShell only)', async () => {
    const r = await bashTool.execute({ command: 'cmd /c exit 3; cmd /c echo code=$LASTEXITCODE' }, tmpdir())
    expect(r.output).toContain('code=3')
    expect(r.exitCode).toBe(0)
  }, 30000)

  it('is absent when the call was refused before a process started', async () => {
    const blocked = await bashTool.execute({ command: 'rm -rf /' }, tmpdir())
    expect(blocked.output.startsWith('Blocked:')).toBe(true)
    expect('exitCode' in blocked).toBe(false)
    const ac = new AbortController()
    ac.abort()
    const late = await bashTool.execute({ command: 'echo x' }, tmpdir(), ac.signal)
    expect('exitCode' in late).toBe(false)
  })
})

/**
 * F60's success path, after a trailing `2>&1` was stripped (PowerShell only: a POSIX shell merges the
 * streams itself and the tool strips nothing there).
 *
 * Measured 2026-11-24 with this tool and no run context: `cmd /c rem` answered `(no output)`, and
 * `cmd /c rem 2>&1` answered "Command exited with code 0, no output on either stream. Nothing printed at
 * all usually means the shell or environment failed to run it, ...". The stripped success path asked
 * `failedOutput` for its silent text and replaced a bare `Command exited with code 0` with `(no output)`,
 * but `failedOutput` has not returned that bare line since its silent-case text was written (F66, a few
 * days after F60). So every silent success a model wrote with a trailing merge (`git add -A 2>&1`) told
 * it that its shell had failed, the very misreading F66's text exists to prevent on a real failure.
 */
const MERGE_STRIPPED = getShellInfo().isPowerShell
describe('Bash tool — a trailing 2>&1 on a success (F60)', () => {
  it.skipIf(!MERGE_STRIPPED)(
    'a silent success answers (no output) with the merge exactly as without it (skipped where the shell is not PowerShell: nothing is stripped there)',
    async () => {
      // One native program and one PowerShell statement, both silent and both exit 0.
      for (const command of ['cmd /c rem', '$null = 1']) {
        const plain = await bashTool.execute({ command }, tmpdir())
        const merged = await bashTool.execute({ command: `${command} 2>&1` }, tmpdir())
        expect(plain).toMatchObject({ isError: false, exitCode: 0, output: '(no output)' })
        expect(merged).toMatchObject({ isError: false, exitCode: 0, output: '(no output)' })
        expect(merged.output).not.toContain('failed to run it')
      }
    },
    30000,
  )

  it.skipIf(!MERGE_STRIPPED)(
    'a merged success that prints still answers with both streams, stdout first (skipped where the shell is not PowerShell: nothing is stripped there)',
    async () => {
      const both = await bashTool.execute({ command: 'cmd /c "echo OUT-LINE & echo ERR-LINE 1>&2" 2>&1' }, tmpdir())
      expect(both).toMatchObject({ isError: false, exitCode: 0 })
      expect(both.output).toContain('OUT-LINE')
      expect(both.output).toContain('ERR-LINE')
      expect(both.output.indexOf('OUT-LINE')).toBeLessThan(both.output.indexOf('ERR-LINE'))
      // Only stderr printed: it is the answer, not "(no output)".
      const errOnly = await bashTool.execute({ command: 'cmd /c "echo ERR-ONLY 1>&2" 2>&1' }, tmpdir())
      expect(errOnly).toMatchObject({ isError: false, exitCode: 0 })
      expect(errOnly.output).toContain('ERR-ONLY')
      expect(errOnly.output).not.toContain('(no output)')
    },
    30000,
  )

  it.skipIf(!MERGE_STRIPPED)(
    'a silent FAILURE with the merge keeps the shell-failure text: only the success path changed (skipped where the shell is not PowerShell: nothing is stripped there)',
    async () => {
      // PowerShell's own `exit 3`. (A native program's code is carried too since 2026-11-24, when the
      // command ends in one: the "Bash exitCode" block above; under `-Command` alone it read 1.)
      const failed = await bashTool.execute({ command: 'exit 3 2>&1' }, tmpdir())
      expect(failed).toMatchObject({ isError: true, exitCode: 3 })
      expect(failed.output).toContain('no output on either stream')
    },
    30000,
  )
})

// Wave 19 (measured 2026-11-25 with the real tool, phase3\w19\scratch\c\out\longcmd*.out): a command over about
// 32,700 characters made the tool throw (spawn: ENAMETOOLONG) instead of answering, and Git's bash and sh run only
// the first 8,190 or so characters of a `-c` text and exit 0 (a payload of 8,200 characters lost its last line,
// with no error). The tool now refuses both by name before anything starts, and names the file form, which runs whole.
describe('longCommandRefusal: which commands Windows would cut or cannot carry (any host)', () => {
  const long = (head: string) => `${head} '# ${'x'.repeat(8_100)}'`
  it('refuses a POSIX shell given more than 8,000 characters, and anything over 32,000, on win32 only', () => {
    for (const c of [long('bash -c'), long('sh -c'), long("& 'C:\\Program Files\\Git\\bin\\bash.exe' -c"), long('bash.exe -lc'), long('wsl bash -c'),
      long('/usr/bin/sh -c'), long('cd x; zsh -c')]) {
      expect(longCommandRefusal(c, c, 'win32'), c.slice(0, 30)).toContain("Git's bash and sh run only the first")
      expect(longCommandRefusal(c, c, 'linux'), c.slice(0, 30)).toBeNull()
    }
    // Not a shell word: a script name, ssh, an option; and a POSIX shell with a short text.
    for (const c of [long('python run.sh'), long('ssh host'), long('mytool --shell'), long('Write-Output bashful'), "bash -c 'make test'"]) {
      expect(longCommandRefusal(c, c, 'win32'), c.slice(0, 30)).toBeNull()
    }
    const huge = `# ${'x'.repeat(32_001)}`
    expect(longCommandRefusal(huge, huge, 'win32')).toContain('longer than one Windows command line carries')
    expect(longCommandRefusal(huge, huge, 'linux')).toBeNull()
    // What reaches the shell counts: the preamble and the exit-code lines too.
    expect(longCommandRefusal('x', huge, 'win32')).toContain('longer than one Windows command line carries')
  })

  // 19b, C19-6: the shell word in any case (Windows names are not case-sensitive), and the bound itself: a command of
  // exactly 8,001 characters is refused and one of 8,000 is not (every row above was 8,110 or more).
  it('reads the shell word in any case, and refuses from 8,001 characters on (19b)', () => {
    const upper = `& 'C:\\Program Files\\Git\\bin\\BASH.EXE' -c '# ${'x'.repeat(8_050)}'`
    expect(longCommandRefusal(upper, upper, 'win32')).toContain("Git's bash and sh run only the first")
    const exactly = (n: number) => { const head = "bash -c '# "; return `${head}${'x'.repeat(n - head.length - 1)}'` }
    expect(exactly(8_001).length).toBe(8_001)
    expect(longCommandRefusal(exactly(8_001), exactly(8_001), 'win32')).toContain("Git's bash and sh run only the first")
    expect(exactly(8_000).length).toBe(8_000)
    expect(longCommandRefusal(exactly(8_000), exactly(8_000), 'win32')).toBeNull()
  })

  // F314: the function took no shell, so at a site that starts its command through cmd (exec with no shell named:
  // best-of-N's test runs, the tsc form of LSP diagnostics, the daemon precheck) a command of about 8,170 to 32,000
  // characters passed the check, and cmd answered "The command line is too long." with exit 1, running nothing
  // (measured again 2026-12-08 through exec: 8,150 characters ran whole, 8,170 and more ran nothing). Asked for cmd,
  // it refuses from 8,001 characters on.
  it('F314: asked for a site that starts its command through cmd, refuses from 8,001 characters on, whatever the command names', () => {
    const plain = (n: number) => `echo ${'x'.repeat(n - 'echo '.length)}`
    expect(plain(8_001).length).toBe(8_001)
    const CMD = 'cmd runs nothing of a command line over about 8,150 characters'
    expect(longCommandRefusal(plain(8_001), plain(8_001), 'win32', 'cmd')).toContain(CMD)
    expect(longCommandRefusal(plain(31_000), plain(31_000), 'win32', 'cmd')).toContain(CMD)
    expect(longCommandRefusal(plain(8_001), plain(8_001), 'win32', 'cmd')).toContain('is 8001 characters long')
    expect(longCommandRefusal(plain(8_000), plain(8_000), 'win32', 'cmd')).toBeNull()
    // Not asked for cmd (the Bash tool, the contract check: PowerShell carries it), nothing changes.
    expect(longCommandRefusal(plain(8_001), plain(8_001), 'win32')).toBeNull()
    expect(longCommandRefusal(plain(31_000), plain(31_000), 'win32')).toBeNull()
    // Off Windows nothing is refused, asked for cmd or not.
    expect(longCommandRefusal(plain(31_000), plain(31_000), 'linux', 'cmd')).toBeNull()
    // Past one Windows command line the first reason stands, and a command that names a POSIX shell keeps the
    // answer it had at every site (the file form it names is the way out there too).
    expect(longCommandRefusal(plain(32_001), plain(32_001), 'win32', 'cmd')).toContain('longer than one Windows command line carries')
    expect(longCommandRefusal(long('bash -c'), long('bash -c'), 'win32', 'cmd')).toContain("Git's bash and sh run only the first")
    expect(longCommandRefusal("bash -c 'make test'", "bash -c 'make test'", 'win32', 'cmd')).toBeNull()
  })
})

describe.skipIf(process.platform !== 'win32')('Bash tool — a command a Windows command line would cut or cannot carry', () => {
  const GIT_BASH = 'C:\\Program Files\\Git\\usr\\bin\\bash.exe'
  it('a command longer than one command line carries is refused by name, not thrown', async () => {
    const r = await bashTool.execute({ command: `# ${'x'.repeat(40_000)}\nWrite-Output done` }, tmpdir())
    expect(r.isError).toBe(true)
    expect(r.output).toContain('longer than one Windows command line carries')
    expect(r.output).toContain('Write tool')
    expect('exitCode' in r).toBe(false)
  }, 30000)
  it('a POSIX shell handed a -c text Git\'s bash would cut is refused by name, and the same text from a file runs whole', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cynco-bash-long-'))
    try {
      const cut = await bashTool.execute({ command: `& '${GIT_BASH}' -c '# ${'x'.repeat(8_300)}\necho END-$((1+1))'` }, dir)
      expect(cut.isError).toBe(true)
      expect(cut.output).toContain("Git's bash and sh run only the first")
      expect(cut.output).toContain('bash <file>')
      expect('exitCode' in cut).toBe(false)
      // By full path only: a bare `bash` can be the WSL launcher, which this test must never start.
      for (const c of [`& 'C:\\Program Files\\Git\\usr\\bin\\sh.exe' -c '# ${'x'.repeat(8_300)}'`, `& 'C:\\Program Files\\Git\\bin\\bash.exe' --norc -c '# ${'x'.repeat(8_300)}'`]) {
        expect((await bashTool.execute({ command: c }, dir)).output, c.slice(0, 20)).toContain("Git's bash and sh run only the first")
      }
      // A long PowerShell command that starts no POSIX shell runs, and so does the script from a file.
      const ps = await bashTool.execute({ command: `# ${'x'.repeat(8_300)}\nWrite-Output ('END-' + 'PS')` }, dir)
      expect(ps).toMatchObject({ isError: false, exitCode: 0 })
      expect(ps.output).toContain('END-PS')
      writeFileSync(join(dir, 'long.sh'), `# ${'x'.repeat(30_000)}\necho END-$((1+1))\n`)
      const file = await bashTool.execute({ command: `& '${GIT_BASH}' long.sh` }, dir)
      expect(file.output).toContain('END-2')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60000)
})
