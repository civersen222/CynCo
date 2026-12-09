type ErrorType = 'syntax' | 'runtime' | 'permission' | 'not_found' | 'timeout' | 'dependency' | 'unknown'
type Diagnosis = { type: ErrorType; hint: string; formatted: string }

const PATTERNS: Array<{ type: ErrorType; pattern: RegExp; hint: string }> = [
  { type: 'syntax', pattern: /SyntaxError|parse error|unexpected token|unexpected end/i, hint: 'Check syntax near the indicated line' },
  { type: 'dependency', pattern: /ModuleNotFoundError|Cannot find module|ImportError|no module named/i, hint: 'Install the missing package first' },
  // F317: a missing key and an index past the end had the sentence of the entry below, which is not true of either.
  { type: 'runtime', pattern: /KeyError/i, hint: 'A key that is not there: check which keys the mapping has' },
  { type: 'runtime', pattern: /IndexError/i, hint: 'An index outside the sequence: check its length' },
  { type: 'runtime', pattern: /TypeError|ReferenceError|NullPointerException|segfault|SIGSEGV|AttributeError|NameError/i, hint: 'Variable or function may be undefined or wrong type' },
  { type: 'permission', pattern: /EACCES|Permission denied|Operation not permitted|EPERM/i, hint: 'Check file permissions or run with elevated access' },
  { type: 'not_found', pattern: /command not found|ENOENT|No such file|not recognized as/i, hint: 'Check the command/path exists and is spelled correctly' },
  { type: 'timeout', pattern: /timed? out|exceeded|SIGKILL|SIGTERM/i, hint: 'Command took too long — try a simpler version or add limits' },
]

const TRACEBACK_HEADER = /Traceback \(most recent call last\):\s*$/

/**
 * The part of `output` a diagnosis is read from (F317). A Python traceback quotes the program: its file paths, the
 * source line of every frame, and every exception that was handled before the one that ended the run. A name found
 * there (`except KeyError:` in a quoted line, a folder called `TypeErrorDemo`) says nothing about what went wrong, and
 * the banner it earned was put in front of a traceback that ended with another error. So from the first traceback
 * header to the last traceback's own error line, only that error line is read: the first line at the left margin
 * after the last header. What was printed before the first traceback and after that line is read as before. With no
 * traceback, or one cut before its error line, the whole output is read, as before.
 */
function diagnosable(output: string): string {
  const lines = output.split('\n')
  const first = lines.findIndex(l => TRACEBACK_HEADER.test(l))
  if (first === -1) return output
  let last = first
  for (let i = lines.length - 1; i > first; i--) {
    if (TRACEBACK_HEADER.test(lines[i]!)) { last = i; break }
  }
  for (let i = last + 1; i < lines.length; i++) {
    const line = lines[i]!
    if (line.trim() !== '' && !/^\s/.test(line)) return [...lines.slice(0, first), ...lines.slice(i)].join('\n')
  }
  return output
}

export function diagnoseError(stderr: string): Diagnosis {
  const read = diagnosable(stderr)
  for (const { type, pattern, hint } of PATTERNS) {
    if (pattern.test(read)) return { type, hint, formatted: `[ERROR: ${type}] ${hint}\n\n${stderr}` }
  }
  // No pattern matched, so no diagnosis was made. The old banner —
  // "[ERROR: unknown] Check the error output above" — said nothing the output
  // did not already say, and it said it in the voice of a diagnosis. A
  // verification harness that ran correctly and answered "no" came back to the
  // model headed as an engine-level error, which teaches the model to distrust
  // its own gate. Return the output unchanged: absence of a diagnosis is a
  // legitimate result, and a plausible-sounding label is not.
  return { type: 'unknown', hint: 'Check the error output above', formatted: stderr }
}
