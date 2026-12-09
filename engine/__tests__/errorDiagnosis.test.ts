import { describe, it, expect } from 'vitest'
import { diagnoseError } from '../tools/errorDiagnosis.js'

describe('diagnoseError', () => {
  it('classifies SyntaxError', () => {
    const result = diagnoseError('SyntaxError: Unexpected token } at line 10')
    expect(result.type).toBe('syntax')
    expect(result.hint).toBe('Check syntax near the indicated line')
  })

  it('classifies parse error as syntax', () => {
    const result = diagnoseError('parse error: unexpected token near "end"')
    expect(result.type).toBe('syntax')
  })

  it('classifies ModuleNotFoundError as dependency', () => {
    const result = diagnoseError('ModuleNotFoundError: No module named "requests"')
    expect(result.type).toBe('dependency')
    expect(result.hint).toBe('Install the missing package first')
  })

  it('classifies Cannot find module as dependency', () => {
    const result = diagnoseError("Error: Cannot find module './missing'")
    expect(result.type).toBe('dependency')
  })

  it('classifies Permission denied as permission', () => {
    const result = diagnoseError('bash: /etc/shadow: Permission denied')
    expect(result.type).toBe('permission')
    expect(result.hint).toBe('Check file permissions or run with elevated access')
  })

  it('classifies EACCES as permission', () => {
    const result = diagnoseError('Error: EACCES: permission denied, open "/root/file"')
    expect(result.type).toBe('permission')
  })

  it('classifies command not found as not_found', () => {
    const result = diagnoseError('bash: foobar: command not found')
    expect(result.type).toBe('not_found')
    expect(result.hint).toBe('Check the command/path exists and is spelled correctly')
  })

  it('classifies ENOENT as not_found', () => {
    const result = diagnoseError('Error: ENOENT: no such file or directory, open "/missing/path"')
    expect(result.type).toBe('not_found')
  })

  it('classifies TypeError as runtime', () => {
    const result = diagnoseError("TypeError: Cannot read properties of undefined (reading 'foo')")
    expect(result.type).toBe('runtime')
    expect(result.hint).toBe('Variable or function may be undefined or wrong type')
  })

  it('classifies ReferenceError as runtime', () => {
    const result = diagnoseError('ReferenceError: myVar is not defined')
    expect(result.type).toBe('runtime')
  })

  it('classifies AttributeError as runtime', () => {
    const result = diagnoseError("AttributeError: 'NoneType' object has no attribute 'foo'")
    expect(result.type).toBe('runtime')
  })

  it('classifies timeout patterns', () => {
    const result = diagnoseError('Error: Command timed out after 30000ms')
    expect(result.type).toBe('timeout')
    expect(result.hint).toContain('too long')
  })

  it('classifies SIGKILL as timeout', () => {
    const result = diagnoseError('Process killed: SIGKILL')
    expect(result.type).toBe('timeout')
  })

  it('classifies unknown errors', () => {
    const result = diagnoseError('Some random error message with no pattern')
    expect(result.type).toBe('unknown')
    expect(result.hint).toBe('Check the error output above')
  })

  it('includes original stderr in formatted output', () => {
    const stderr = 'SyntaxError: unexpected token at line 5'
    const result = diagnoseError(stderr)
    expect(result.formatted).toContain(stderr)
    expect(result.formatted).toContain('[ERROR: syntax]')
  })

  it('formats unknown as the output itself, with no banner', () => {
    // A banner is a claim. "[ERROR: unknown] Check the error output above" adds
    // nothing to the output it is stapled to, and it asserts a diagnosis that
    // was not made: a verification harness that ran fine and answered "no" came
    // back to the model headed as an error. Say nothing rather than say wrong.
    const stderr = 'some weird error'
    const result = diagnoseError(stderr)
    expect(result.formatted).toBe(stderr)
    expect(result.formatted).not.toContain('[ERROR:')
  })

  it('returns type, hint, and formatted fields', () => {
    const result = diagnoseError('TypeError: oops')
    expect(result).toHaveProperty('type')
    expect(result).toHaveProperty('hint')
    expect(result).toHaveProperty('formatted')
  })

  it('matches first pattern when multiple could match', () => {
    // syntax comes before runtime in PATTERNS — SyntaxError matches syntax first
    const result = diagnoseError('SyntaxError: unexpected token')
    expect(result.type).toBe('syntax')
  })
})

/**
 * F317. A project chat that read a .3mf with Python got "[ERROR: runtime] Variable or function may be undefined or
 * wrong type" in front of its tracebacks (2026-12-01). Measured with the real Bash tool on 2026-12-08: the banner
 * came for KeyError and IndexError, where that sentence is not true, and for any traceback whose quoted source, file
 * path or earlier handled exception held one of the names, whatever error the program ended with. A Python traceback
 * is diagnosed by the error it ends with, and the hint for a missing key or index says so.
 */
describe('diagnoseError on a Python traceback: the error it ends with decides (F317)', () => {
  const traceback = (...lines: string[]) => ['Traceback (most recent call last):', ...lines].join('\n')
  const OLD_HINT = 'Variable or function may be undefined or wrong type'

  it('a KeyError is a key that is not there, not an undefined variable', () => {
    const out = traceback('  File "<string>", line 1, in <module>', "    d = {}; d['vertices']", '            ~^^^^^^^^^^^^', "KeyError: 'vertices'")
    const r = diagnoseError(out)
    expect(r.type).toBe('runtime')
    expect(r.hint).toBe('A key that is not there: check which keys the mapping has')
    expect(r.formatted).toBe(`[ERROR: runtime] ${r.hint}\n\n${out}`)
    expect(r.formatted).not.toContain(OLD_HINT)
  })

  it('an IndexError is an index outside the sequence', () => {
    const out = traceback('  File "<string>", line 1, in <module>', '    [][3]', '    ~~^^^', 'IndexError: list index out of range')
    const r = diagnoseError(out)
    expect(r.type).toBe('runtime')
    expect(r.hint).toBe('An index outside the sequence: check its length')
    expect(r.formatted).not.toContain(OLD_HINT)
  })

  it('an AttributeError, NameError or TypeError keeps the hint it had', () => {
    for (const last of ["AttributeError: 'NoneType' object has no attribute 'name'", "NameError: name 'cfg' is not defined", "TypeError: unsupported operand type(s) for +: 'int' and 'str'"]) {
      const r = diagnoseError(traceback('  File "myscript.py", line 7, in <module>', '    print(cfg.name)', last))
      expect(r.type, last).toBe('runtime')
      expect(r.hint, last).toBe(OLD_HINT)
    }
  })

  it('a name in a quoted source line or a file path is the program\'s text, not what went wrong', () => {
    const out = traceback(
      '  File "C:\\proj\\KeyErrorDemo\\read3mf.py", line 12, in <module>',
      '    raise ValueError("expected a mesh, not a TypeError or an IndexError")  # was: except KeyError',
      'ValueError: expected a mesh, not this')
    const r = diagnoseError(out)
    expect(r.type).toBe('unknown')
    expect(r.formatted).toBe(out)
  })

  it('an exception that was handled on the way is not the error the program ended with', () => {
    const out = [
      traceback('  File "<string>", line 2, in <module>', "    d = {}['a']", "KeyError: 'a'"),
      '',
      'During handling of the above exception, another exception occurred:',
      '',
      traceback('  File "<string>", line 4, in <module>', "    raise ValueError('bad mesh')", 'ValueError: bad mesh'),
    ].join('\n')
    expect(diagnoseError(out).type).toBe('unknown')
    expect(diagnoseError(out).formatted).toBe(out)
  })

  it('the last error decides in the other direction too', () => {
    const out = [
      traceback('  File "<string>", line 2, in <module>', "    int('x')", "ValueError: invalid literal for int() with base 10: 'x'"),
      '',
      'During handling of the above exception, another exception occurred:',
      '',
      traceback('  File "<string>", line 4, in <module>', '    rows[9]', 'IndexError: list index out of range'),
    ].join('\n')
    expect(diagnoseError(out).hint).toBe('An index outside the sequence: check its length')
  })

  it('what was printed before the traceback and after its last line is still read', () => {
    const body = traceback('  File "<string>", line 1, in <module>', '    1/0', 'ZeroDivisionError: division by zero')
    expect(diagnoseError(body).type).toBe('unknown')
    expect(diagnoseError(`bash: foo: command not found\n${body}`).type).toBe('not_found')
    expect(diagnoseError(`${body}\nbash: foo: command not found`).type).toBe('not_found')
  })

  it('the other types are read from the last line as before', () => {
    expect(diagnoseError(traceback('  File "a.py", line 1, in <module>', '    import numpy', "ModuleNotFoundError: No module named 'numpy'")).type).toBe('dependency')
    expect(diagnoseError(traceback('  File "a.py", line 1, in <module>', "    open('nope.3mf')", "FileNotFoundError: [Errno 2] No such file or directory: 'nope.3mf'")).type).toBe('not_found')
    expect(diagnoseError(traceback('  File "a.py", line 1, in <module>', "    open('C:/x', 'w')", "PermissionError: [Errno 13] Permission denied: 'C:/x'")).type).toBe('permission')
  })

  it('Windows line ends change nothing: Python on this PC prints CRLF', () => {
    const out = traceback('  File "<string>", line 1, in <module>', '    raise ValueError("not a KeyError")', 'ValueError: not this').replace(/\n/g, '\r\n') + '\r\n'
    expect(diagnoseError(out).type).toBe('unknown')
    const key = traceback('  File "<string>", line 1, in <module>', "    d['vertices']", "KeyError: 'vertices'").replace(/\n/g, '\r\n') + '\r\n'
    expect(diagnoseError(key).hint).toBe('A key that is not there: check which keys the mapping has')
  })

  it('a traceback cut before its last line is read whole, as before', () => {
    // No line at the left margin follows the header: there is no last error to go by.
    const cut = 'Traceback (most recent call last):\n  File "verify.py", line 8\n    AttributeError: no attribute'
    expect(diagnoseError(cut).type).toBe('runtime')
  })
})
