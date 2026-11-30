/**
 * engine/print3d/fence.ts — a project chat's shell does not run OpenSCAD or
 * Bambu Studio (F258).
 *
 * In the robot chat of 2026-11-29 the model ran `openscad.exe` from the
 * shell 26 times and Bambu Studio 18 times, beside a hundred MakeModel
 * builds, against the rule in its prompt: with an option OpenSCAD does not
 * have (`--export-stl=`), which opens its window and never returns, and with
 * outputs written beside the built files, so it compared a mesh of its own
 * with the one the chat showed and blamed caches. MakeModel is the one way a
 * design is built: it checks what the design reads, measures the result,
 * draws it, says which line made which part, and is what the 3D view shows.
 *
 * `runsPrintProgram` reads a shell command for the natural forms, not every
 * form: the program as a command (bare, by path, behind a call operator or
 * `Start-Process`), OpenSCAD's and Bambu Studio's own build options with the
 * program held in a variable, and an inline one-liner that starts either.
 * `scriptRunsPrintProgram` is the same question of a script about to be
 * written. A command that only names them (a listing, `Get-Process`, the
 * owner's Bambu Studio settings read as text) is not an invocation and is
 * left to the rest of the grader. No imports: the project grader reads this
 * module and nothing here may reach back into it.
 */

export const PRINT_FENCE_REASON = 'OpenSCAD and Bambu Studio are run by MakeModel, never from the shell: a build in the shell is checked by nothing, is not what the chat\'s 3D view shows, and a window it opens never returns — call MakeModel with the .scad file (slice: true for a print-ready file); its result lists every part with the line that made it'

const PROGRAM = /^(?:openscad(?:-nightly)?|bambu[-_]?studio)(?:\.exe|\.com)?$/i
/** Words that only start what follows them. */
const STARTER = /^(?:&|\.|start|start-process|saps|call|exec|nohup|time|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh(?:\.exe)?|bash|sh|\/[a-z]+|-filepath|-wait|-nonewwindow|-passthru|-noprofile|-noninteractive|-command|-c|-windowstyle|hidden|minimized|normal)$/i
/** A command's tokens: a quoted run (one word, its quotes dropped), a separator, or a bare word. */
const TOKEN = /"([^"]*)"|'([^']*)'|([;|&\n{}()])|([^\s;|&{}()"']+)/g
const NAMED = /openscad|bambu[-_ ]?studio/i
/** An OpenSCAD build by its own options, whatever holds the program: an output with `-o` or an `--export…` option, and a design. */
const SCAD_BUILD = /(?:^|\s)(?:-o\b|--export)/i
/** A Bambu Studio command line by options nothing else has. */
const STUDIO_BUILD = /(?:^|\s)--(?:export-3mf|load-settings|load-filaments)\b/i
const INLINE = /(?:^|[;&|]\s*)(?:python3?|py|node|bun|deno|ruby|perl)(?:\.exe)?\s+(?:-\w+\s+)*-[ce]\b/i
const STARTS_PROCESS = /\bsubprocess\b|\bos\.(?:system|popen|startfile|exec\w*|spawn\w*)\b|\bchild_process\b|\bspawn(?:Sync)?\s*\(|\bexec(?:File)?(?:Sync)?\s*\(|\bStart-Process\b|\bInvoke-Expression\b|\bsystem\s*\(|\bBun\.spawn/i

/** Does this shell command run OpenSCAD or Bambu Studio? */
export function runsPrintProgram(command: string, depth = 0): boolean {
  if (!NAMED.test(command) && !/\.scad\b/i.test(command) && !STUDIO_BUILD.test(command)) return false
  if (/\.scad\b/i.test(command) && SCAD_BUILD.test(command)) return true
  if (STUDIO_BUILD.test(command)) return true
  if (INLINE.test(command) && NAMED.test(command) && STARTS_PROCESS.test(command)) return true
  // The word a command starts with: the first one after a separator that is not a starter word.
  let atCommand = true
  for (const m of command.matchAll(TOKEN)) {
    if (m[3] !== undefined) { atCommand = true; continue }
    if (!atCommand) continue
    const word = m[1] ?? m[2] ?? m[4] ?? ''
    if (word === '' || STARTER.test(word)) continue
    atCommand = false
    if (PROGRAM.test(word.replace(/^.*[\\/]/, ''))) return true
    // What `cmd /c "…"`, `powershell -Command "…"` and `bash -c '…'` are handed is a command itself.
    if (m[4] === undefined && /\s/.test(word) && depth < 3 && runsPrintProgram(word, depth + 1)) return true
  }
  return false
}

const SCRIPT_FILE = /\.(?:py|js|mjs|cjs|ts|sh|bash|ps1|psm1|bat|cmd|rb|pl)$/i

/** Would this file, about to be written, run OpenSCAD or Bambu Studio when it is run? Only a script is asked. */
export function scriptRunsPrintProgram(path: string, text: string): boolean {
  if (!SCRIPT_FILE.test(path) || !NAMED.test(text)) return false
  if (/\.(?:sh|bash|ps1|psm1|bat|cmd)$/i.test(path)) return text.split(/\r?\n/).some(line => runsPrintProgram(line))
  return STARTS_PROCESS.test(text)
}
