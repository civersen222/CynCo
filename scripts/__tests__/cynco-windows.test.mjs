// scripts/cynco-windows.ps1 (F350): every terminal window on this PC with the programs in it, and hide, show and
// close for one of them, which the dashboard's Windows tab reads and acts through.
//
// Run for real, on Windows only. Every window it is tried on is this test's own: a console started hidden and moved
// off every screen before anything shows it, a hidden Git Bash window, and a console with no window. The reading
// lists the owner's own windows too and is read-only; no action here names a window that is not the test's.
//
// The test's programs wait until they are ended, and end by themselves after ten minutes whatever happens. They do
// not run for a fixed few seconds: on 2026-12-24, in a full run of the suite on a PC that had just woken, one
// reading took 72 seconds, and a window that lived 39 seconds was gone before the reading that was to find it came
// back (five cases failed for it). A case ends its window through the script's own `close`; what is left at the end
// is ended by its mark (`engine/__tests__/helpers/markedProcesses.ts`), never by a number. The programs run in the
// Windows folder, never in a temp folder of this file's: a folder a program runs in cannot be removed.
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { endMarked, newMark } from '../../engine/__tests__/helpers/markedProcesses.js'

const REPO = resolve(import.meta.dirname, '..', '..')
const SCRIPT = join(REPO, 'scripts', 'cynco-windows.ps1')
const text = readFileSync(SCRIPT, 'utf8').replace(/\r\n/g, '\n')
const win = process.platform === 'win32'
/** One script run may take over a minute under a full suite's load; a case makes several. */
const RUN_MS = 240_000
const CASE_MS = 900_000

const roots = []
const marks = []
afterAll(() => {
  for (const m of marks.splice(0)) endMarked(m)
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true, maxRetries: 5 })
})
function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'cynco-windows-'))
  roots.push(root)
  return root
}
function mark(label) {
  const m = newMark(label)
  marks.push(m)
  return m
}
/** Runs a PowerShell file of this test's own; answers its output lines. */
function runFile(lines, args = []) {
  const root = scratch()
  const file = join(root, 'case.ps1')
  writeFileSync(file, lines.join('\r\n'))
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, ...args], { cwd: root, encoding: 'utf8', timeout: RUN_MS, windowsHide: true })
  expect(r.status, `${r.stdout}${r.stderr}`).toBe(0)
  return r.stdout.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '')
}
/** The script itself, with its output on a pipe, as the engine runs it. */
function script(args) {
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, ...args], { cwd: REPO, encoding: 'utf8', timeout: RUN_MS, windowsHide: true, maxBuffer: 32 * 1024 * 1024 })
  return { status: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() }
}
function list() {
  const r = script(['list', '-Json'])
  expect(r.status, `${r.out.slice(0, 400)}${r.err}`).toBe(0)
  return JSON.parse(r.out)
}
/** Every program the reading names, whichever console it is in. */
const allClients = (doc) => [...doc.windows.flatMap(w => w.consoles), ...doc.background].flatMap(c => c.clients)
/** The window one of whose programs carries `m` in its command line, or undefined. */
const windowMarked = (doc, m) => doc.windows.find(w => w.consoles.some(c => c.clients.some(p => p.cmd.includes(m))))
const act = (action, w, p) => script([action, '-Hwnd', String(w.hwnd), '-ProcessId', String(p.pid), '-Started', p.started])

/**
 * The program every fixture runs: it sets its console's title to its first argument, waits to be ended, and ends by
 * itself after ten minutes. Its last argument is the test's mark, which is how it is found and, at the end, ended.
 */
function sleeper() {
  const file = join(scratch(), 'sleeper.js')
  writeFileSync(file, 'process.title = process.argv[2]\nsetInterval(() => {}, 1000)\nsetTimeout(() => process.exit(0), 600000)\n')
  return file
}
const quoted = (s) => `'"${s}"'`

// A console window of this test's own: started hidden, then moved off every screen, so that `show` shows it to nobody.
const consoleFixture = (m) => [
  'Add-Type @"',
  'using System; using System.Runtime.InteropServices; using System.Text;',
  'public static class Fx {',
  '  public delegate bool EnumProc(IntPtr h, IntPtr l);',
  '  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);',
  '  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);',
  '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);',
  '  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);',
  '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);',
  '  public static long Find(uint pid) { long found = 0; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid) { var c = new StringBuilder(64); GetClassName(h, c, 64); if (c.ToString() == "ConsoleWindowClass") { found = h.ToInt64(); return false; } } return true; }, IntPtr.Zero); return found; }',
  '}',
  '"@',
  // Its title carries what looks like a secret, as a console's title carries the command that runs in it.
  `$p = Start-Process -FilePath '${process.execPath}' -ArgumentList ${quoted(sleeper())}, ${quoted('cynco-windows-test --token abc123')}, '${m}' -WindowStyle Hidden -WorkingDirectory $env:SystemRoot -PassThru`,
  '$h = 0; $until = (Get-Date).AddSeconds(60)',
  'while (-not $h -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 100; $h = [Fx]::Find([uint32]$p.Id) }',
  // 0x15: keep its size and its place among the windows, do not activate it.
  'if ($h) { [void][Fx]::SetWindowPos((New-Object IntPtr $h), [IntPtr]::Zero, -30000, -30000, 0, 0, 0x15) }',
  // The taskbar: a real window of this session that is no terminal window.
  '"$($p.Id) $h $([Fx]::FindWindow(\'Shell_TrayWnd\', $null).ToInt64())"',
]

describe('cynco-windows.ps1 as text (F350)', () => {
  it('hide, show and close need the window and a program in it as the list named them', () => {
    expect(text).toContain("if (-not $Hwnd -or -not $ProcessId -or -not $Started) { Write-Answer 'NOT done: -Hwnd, -ProcessId and -Started are all needed")
  })
  it('the identity of the window is checked before the action, and the action is one of three', () => {
    const at = (s) => { const i = text.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i }
    expect(at('that window is no longer the window of the program the list named')).toBeLessThan(at("switch ($Action) {"))
    expect(text).toContain("[ValidateSet('list', 'hide', 'show', 'close')] [string] $Action = 'list'")
  })
  it('show does not take the keyboard from the program the owner is typing in', () => {
    expect(text).not.toContain('SetForegroundWindow')
    // 4 and 8: Windows' "show, do not activate" for a minimized and for a hidden window.
    expect(text).toContain('[void][CynCoWin]::ShowWindow($h, $(if ([CynCoWin]::IsIconic($h)) { 4 } else { 8 }))')
  })
  it('only a Git Bash window is taken as its own program\'s: no other window is acted on for naming the program that draws it', () => {
    // The review of 2026-12-23: naming Windows Terminal's own program passed for every Terminal window.
    expect(text).toContain("$ofGitBash = ($class -eq 'mintty') -and ([int][CynCoWin]::PidOf($Hwnd) -eq $ProcessId)")
    expect(text).toContain('if ($its -ne $Hwnd -and -not $ofGitBash) {')
    expect(text.match(/PidOf\(\$Hwnd\)/g)).toHaveLength(1)
  })
  it('a title is shown as a command line is: with what looks like a secret taken out', () => {
    expect(text).toContain('title = (Hide-Secrets ("$($w.Title)".Trim()))')
  })
  it('close sends what the window\'s X sends and ends no program by itself', () => {
    expect(text).toContain('[CynCoWin]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)')
    for (const word of ['taskkill', 'Stop-Process', '.Kill()', 'TerminateProcess']) expect(text.includes(word), word).toBe(false)
  })
  it('is ASCII: Windows PowerShell 5.1 reads it as ANSI', () => {
    // eslint-disable-next-line no-control-regex
    expect(/[^\x00-\x7f]/.test(text)).toBe(false)
  })
})

describe.skipIf(!win)('cynco-windows.ps1: a command line is shown without what looks like a secret (F350)', () => {
  it('hides a token, a key, a bearer, a password in an address and a long opaque string, leaves an ordinary line as it is, and cuts a long one', () => {
    const fn = /^function Hide-Secrets\(\[string\]\$s\) \{\n[\s\S]*?\n\}\n/m.exec(text)
    expect(fn).not.toBeNull()
    const out = runFile([
      fn[0],
      "Hide-Secrets 'bun engine\\main.ts --token abc123 --port 9160'",
      "Hide-Secrets 'curl -H \"Authorization: Bearer xyz.789\" http://127.0.0.1:9161/api/session'",
      "Hide-Secrets 'tool --api-key=sk_live_1 --password hunter2 run'",
      "Hide-Secrets 'tool --password \"correct horse battery\" --secret-key abc --authkey def --key ghi /pwd:jkl run'",
      "Hide-Secrets 'psql postgresql://owner:hunter2@127.0.0.1:5433/db'",
      "Hide-Secrets 'curl -u owner:hunter2 http://127.0.0.1:9161/api/session?token=abc123&x=1'",
      "Hide-Secrets 'env API_KEY=abc \"pairing code\": 123-456 secret: xyz'",
      "Hide-Secrets 'bash -c \"pwd && ls\" C:/Users/x/keys/file.txt /home/x/tokens/file.txt'",
      "Hide-Secrets ('powershell -EncodedCommand ' + ('QUJD' * 20))",
      "Hide-Secrets 'C:\\Windows\\SYSTEM32\\cmd.exe /c \"\"C:\\Users\\x\\localcode\\scripts\\run-daemon.cmd\"\"'",
      "(Hide-Secrets ('a ' * 400)).Length",
      "'[' + (Hide-Secrets '') + ']'",
    ])
    expect(out).toEqual([
      'bun engine\\main.ts --token <hidden> --port 9160',
      'curl -H "Authorization: Bearer <hidden> http://127.0.0.1:9161/api/session',
      'tool --api-key=<hidden> --password <hidden> run',
      // A quoted value is hidden whole, and a switch that holds key, secret, auth or pwd has its value hidden.
      'tool --password <hidden> --secret-key <hidden> --authkey <hidden> --key <hidden> /pwd:<hidden> run',
      'psql postgresql://owner:<hidden>@127.0.0.1:5433/db',
      'curl -u owner:<hidden> http://127.0.0.1:9161/api/session?token=<hidden>',
      'env API_KEY=<hidden> "pairing code": <hidden> secret: <hidden>',
      // A bare word is no switch, and a path is no switch: nothing is hidden here.
      'bash -c "pwd && ls" C:/Users/x/keys/file.txt /home/x/tokens/file.txt',
      'powershell -EncodedCommand <hidden>',
      'C:\\Windows\\SYSTEM32\\cmd.exe /c ""C:\\Users\\x\\localcode\\scripts\\run-daemon.cmd""',
      '303',
      '[]',
    ])
  }, 120_000)

  // F354: one program with a very long argument in one piece (an encoded PowerShell command is about 28,000 letters
  // and digits with nothing between them) made every reading take about a minute, for as long as that program ran:
  // a pattern that looked for a secret's name tried every place in the piece as a start, and from each one read to
  // the piece's end. The time is taken inside the script's own program, so what starting PowerShell costs is not in it.
  it('a command line with one very long piece is read in the time a short one takes, and hidden the same way (F354)', () => {
    const fn = /^function Hide-Secrets\(\[string\]\$s\) \{\n[\s\S]*?\n\}\n/m.exec(text)
    expect(fn).not.toBeNull()
    const out = runFile([
      fn[0],
      // Real base64 of a real script, as -EncodedCommand carries it, and the worst a pattern can be given: a
      // secret's name over and over with nothing between.
      // 201 times: a length that base64 ends without padding, so the piece is letters and digits and nothing else.
      "$piece = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes('Get-ChildItem C:\\data -Recurse | Sort-Object Length; ' * 201))",
      "$names = 'token' * 5400",
      "'pieces ' + [int]($piece.Length -gt 27000) + ' ' + [int]($piece -notmatch '[^A-Za-z0-9]') + ' ' + $names.Length",
      '$sw = [Diagnostics.Stopwatch]::StartNew()',
      "Hide-Secrets ('powershell -NoProfile -EncodedCommand ' + $piece)",
      "Hide-Secrets ('tool ' + $piece + '_token=abc123 run')",
      "Hide-Secrets ('tool --' + $piece + '-key abc123 run')",
      "Hide-Secrets ('tool ' + $names + ' run')",
      "Hide-Secrets ('tool ' + $names + '=abc123 run')",
      "Hide-Secrets ('tool --' + $names + '.x abc123')",
      "Hide-Secrets ('tool /' + $piece)",
      "'in time ' + [int]($sw.Elapsed.TotalSeconds -lt 5)",
    ])
    expect(out).toEqual([
      'pieces 1 1 27000',
      'powershell -NoProfile -EncodedCommand <hidden>',
      // The value after a name that holds "token" is hidden, and so is the name, being over forty in a row.
      'tool <hidden>=<hidden> run',
      // A switch whose name ends in "key": its value is hidden, and the switch with it.
      'tool <hidden> <hidden> run',
      // No value follows the name: only the forty-in-a-row rule applies.
      'tool <hidden> run',
      'tool <hidden>=<hidden> run',
      // A dot ends the switch's name, so what follows is not its value: the name is hidden, the word after it stays.
      'tool <hidden>.x abc123',
      // A slash starts a switch, and this one's name runs to the end of the line with no value after it: nothing is
      // hidden as a switch's value, and the piece is hidden for being over forty in a row.
      'tool /<hidden>',
      'in time 1',
    ])
  }, 240_000)

  // The review of F354: "pairing code" is the one secret's name with a space in it. A first rewrite asked for the
  // name by looking back from "code", and so read the "pairing" that an earlier match had already hidden as its
  // value: `code=` became a secret's name, took the next name as its value, and that name's own value stayed in
  // view. Each line is what the script answered before the rewrite.
  it('a hidden value that ends in "pairing" does not make the "code" after it a secret\'s name (F354)', () => {
    const fn = /^function Hide-Secrets\(\[string\]\$s\) \{\n[\s\S]*?\n\}\n/m.exec(text)
    expect(fn).not.toBeNull()
    const out = runFile([
      fn[0],
      "Hide-Secrets 'secret: pairing code: password: hunter2'",
      "Hide-Secrets 'token=pairing code=password = secret123'",
      "Hide-Secrets 'token=pairing code=x'",
      "Hide-Secrets 'auth_token: pairing code: 123-456'",
      "Hide-Secrets 'token=\"pairing\" code=x'",
      "Hide-Secrets 'my pairing code=123'",
      "Hide-Secrets 'xpairing code : \"a b\" c'",
      "Hide-Secrets 'PAIRING CODE: 99 token=PAIRING code=7'",
    ])
    expect(out).toEqual([
      'secret: <hidden> code: password: <hidden>',
      'token=<hidden> code=password = <hidden>',
      'token=<hidden> code=x',
      'auth_token: <hidden> code: 123-456',
      'token=<hidden> code=x',
      // The name itself, with its one space, is still a secret's name, whatever stands before it.
      'my pairing code=<hidden>',
      'xpairing code : <hidden> c',
      'PAIRING CODE: <hidden> token=<hidden> code=7',
    ])
  }, 120_000)
})

describe.skipIf(!win)('cynco-windows.ps1, run for real against a hidden console window of this test\'s own (F350)', () => {
  /** The test's window: its root program's number, the window's, and the taskbar's. */
  let mine = { pid: 0, hwnd: 0, taskbar: 0 }
  const m = win ? mark('console') : ''
  beforeAll(() => {
    const [line] = runFile(consoleFixture(m))
    const [pid, hwnd, taskbar] = line.split(' ').map(Number)
    mine = { pid, hwnd, taskbar }
  }, CASE_MS)

  /** The test's window and its root program as the reading has them now. */
  function find(doc) {
    const w = windowMarked(doc, m)
    return { w, root: w?.consoles[0]?.root }
  }

  it('the fixture made a console window', () => {
    expect(mine.pid).toBeGreaterThan(0)
    expect(mine.hwnd, 'the hidden console window of the fixture was not found').toBeGreaterThan(0)
  })

  it('list -Json: one document; the test\'s window is in it, hidden, with its program, and no secret in its title or its command line', () => {
    const doc = list()
    expect(Object.keys(doc)).toEqual(['takenAt', 'windows', 'background', 'unreadable', 'tasks'])
    expect(Number.isNaN(Date.parse(doc.takenAt))).toBe(false)
    for (const w of doc.windows) {
      expect(Object.keys(w)).toEqual(['hwnd', 'host', 'title', 'state', 'owner', 'consoles'])
      expect(['Windows Terminal', 'console window', 'Git Bash window']).toContain(w.host)
      expect(['open', 'minimized', 'hidden']).toContain(w.state)
    }
    const { w, root } = find(doc)
    expect(w, 'the test\'s window is not in the list').toBeDefined()
    expect(w).toMatchObject({ hwnd: mine.hwnd, host: 'console window', state: 'hidden' })
    expect(w.consoles).toHaveLength(1)
    expect(root).toMatchObject({ pid: mine.pid, name: 'node.exe' })
    expect(Number.isNaN(Date.parse(root.started))).toBe(false)
    expect(w.consoles[0].clients.map(p => p.name.toLowerCase())).toEqual(['node.exe'])
    expect(Array.isArray(w.consoles[0].chain)).toBe(true)
    // A console's title is the command that runs in it, or what that command set: neither it nor the command line
    // carries the secret, anywhere in the reading.
    expect(w.title).toBe('cynco-windows-test --token <hidden>')
    expect(root.cmd).toContain('--token <hidden>')
    expect(JSON.stringify(doc)).not.toContain('abc123')
    // A program is in one console only, and no command line is longer than the cut.
    const clients = allClients(doc)
    expect(new Set(clients.map(p => p.pid)).size).toBe(clients.length)
    for (const p of clients) expect(p.cmd.length).toBeLessThanOrEqual(303)
    // This test's own runner has a console and no terminal window of its own making: it is somewhere in the reading.
    expect(clients.some(p => p.pid === process.pid), 'the test runner itself is not in the reading').toBe(true)
  }, CASE_MS)

  it('the lines for a person name the same window, with the command that acts on it', () => {
    const r = script([])
    expect(r.status, r.err).toBe(0)
    expect(r.out).toMatch(/^Terminal windows: \d+/)
    expect(r.out).toContain(`hwnd ${mine.hwnd}`)
    expect(r.out).toMatch(new RegExp(`to act on it: cynco-windows\\.ps1 hide\\|show\\|close -Hwnd ${mine.hwnd} -ProcessId ${mine.pid} -Started \\S+`))
    expect(r.out).toMatch(/Programs with a console and no window: \d+/)
  }, CASE_MS)

  it('an action is refused, and nothing changes, unless the window is still that program\'s', () => {
    const doc = list()
    const { w, root } = find(doc)
    const refused = (r, why) => { expect(r.status, r.out).toBe(3); expect(r.out).toContain(`NOT done: ${why}`) }
    refused(script(['hide', '-Hwnd', String(w.hwnd), '-ProcessId', String(root.pid)]), '-Hwnd, -ProcessId and -Started are all needed')
    // Another start time: the number went to another program.
    refused(act('close', w, { pid: root.pid, started: '2001-01-01T00:00:00.0000000Z' }), 'the program the list named is no longer running')
    // A number no window has.
    refused(act('close', { hwnd: 7 }, root), 'that window is gone, or is not a terminal window')
    // A real window that is no terminal window: the taskbar. Asked to show, which changes nothing of a taskbar that
    // is there, so that nothing would happen to it even with every check of the script gone.
    expect(mine.taskbar, 'the taskbar\'s window was not found').toBeGreaterThan(0)
    refused(act('show', { hwnd: mine.taskbar }, root), 'that window is gone, or is not a terminal window')
    // A real program with a console, and not this window's: the test runner itself.
    const runner = allClients(doc).find(p => p.pid === process.pid)
    refused(act('close', w, runner), 'that window is no longer the window of the program the list named')
    const after = find(list())
    expect(after.w).toMatchObject({ hwnd: mine.hwnd, state: 'hidden' })
  }, CASE_MS)

  it('show puts it on screen, hide takes it off, and the reading says which', () => {
    const { w, root } = find(list())
    const shown = act('show', w, root)
    expect(shown, shown.err).toMatchObject({ status: 0, out: 'shown' })
    expect(find(list()).w.state).toBe('open')
    const hidden = act('hide', w, root)
    expect(hidden, hidden.err).toMatchObject({ status: 0, out: 'hidden' })
    expect(find(list()).w.state).toBe('hidden')
  }, CASE_MS)

  it('close closes it, as its X does: the window is gone and so is the program that was in it', async () => {
    const { w, root } = find(list())
    const closed = act('close', w, root)
    expect(closed, closed.err).toMatchObject({ status: 0, out: 'closed' })
    // Windows ends a console's programs when its window closes; give it a moment to be seen gone.
    let doc = list()
    for (let i = 0; i < 20 && allClients(doc).some(p => p.cmd.includes(m)); i++) {
      await new Promise(r => setTimeout(r, 500))
      doc = list()
    }
    expect(doc.windows.some(x => x.hwnd === mine.hwnd)).toBe(false)
    expect(allClients(doc).some(p => p.cmd.includes(m))).toBe(false)
    // Asked again, it is refused: nothing by that number is the listed program any more.
    const again = act('hide', w, root)
    expect(again.status).toBe(3)
  }, CASE_MS)
})

const MINTTY = 'C:\\Program Files\\Git\\usr\\bin\\mintty.exe'
describe.skipIf(!win || !existsSync(MINTTY))('a Git Bash window: listed with its own program, and acted on by that program\'s name alone (F350)', () => {
  it('a hidden Git Bash window of this test\'s own is read as one, hidden again when asked, refused to another program, and closed', async () => {
    // Started hidden, with no question at its end. Its title is the mark, so the program that draws it carries the
    // mark in its command line. This case closes it and waits to see it gone: a Git Bash program that outlived the
    // run would keep the run's temp folder as Git Bash's /tmp (F346).
    const m = mark('gitbash')
    runFile([
      `Start-Process -FilePath '${MINTTY}' -ArgumentList '-w', 'hide', '-o', 'ConfirmExit=no', '-t', '${m}', '-e', '/usr/bin/sleep', '600' -WorkingDirectory $env:SystemRoot`,
      'Start-Sleep -Milliseconds 2500',
      "'started'",
    ])
    const doc = list()
    const w = doc.windows.find(x => x.title === m)
    expect(w, 'the Git Bash window is not in the list').toBeDefined()
    expect(w).toMatchObject({ host: 'Git Bash window', state: 'hidden' })
    // No console names it: it is listed with the program that draws it, and that program is in no console.
    expect(w.consoles).toHaveLength(1)
    expect(w.consoles[0].clients.map(p => p.name.toLowerCase())).toEqual(['mintty.exe'])
    expect(w.consoles[0].root.pid).toBe(w.owner.pid)
    const clients = allClients(doc)
    expect(new Set(clients.map(p => p.pid)).size).toBe(clients.length)
    const hidden = act('hide', w, w.consoles[0].root)
    expect(hidden, hidden.err).toMatchObject({ status: 0, out: 'hidden' })
    // Named with another program (this test's runner), it is not that program's window.
    const runner = clients.find(p => p.pid === process.pid)
    const other = act('close', w, runner)
    expect(other.status).toBe(3)
    expect(other.out).toContain('NOT done: that window is no longer the window of the program the list named')
    expect(list().windows.some(x => x.hwnd === w.hwnd), 'the refused close closed it').toBe(true)
    const closed = act('close', w, w.consoles[0].root)
    expect(closed, closed.err).toMatchObject({ status: 0, out: 'closed' })
    let gone = false
    for (let i = 0; i < 40 && !gone; i++) {
      await new Promise(r => setTimeout(r, 500))
      gone = !list().windows.some(x => x.hwnd === w.hwnd)
    }
    expect(gone, 'the Git Bash window of this test was still listed after it was closed').toBe(true)
  }, CASE_MS)
})

describe.skipIf(!win)('a program started the way CynCo\'s services now are has no terminal window (F350)', () => {
  it('the console host started headless: its program is read, among the programs with no window', () => {
    // Started with no standard handles, as Task Scheduler starts a task's program (cynco-services-windowless.test.mjs says why).
    const m = mark('headless')
    const [line] = runFile([
      `$p = Start-Process -FilePath "$env:SystemRoot\\System32\\conhost.exe" -ArgumentList '--headless', ${quoted(process.execPath)}, ${quoted(sleeper())}, 'cynco-headless', '${m}' -WorkingDirectory $env:SystemRoot -PassThru`,
      'Start-Sleep -Milliseconds 1500',
      '"$($p.Id)"',
    ])
    const host = Number(line)
    expect(host).toBeGreaterThan(0)
    const doc = list()
    const inConsole = (c) => c.clients.some(p => p.cmd.includes(m))
    expect(doc.windows.some(w => w.consoles.some(inConsole)), 'it has a terminal window').toBe(false)
    const mine = doc.background.filter(inConsole)
    expect(mine, 'its console was not read').toHaveLength(1)
    expect(mine[0].clients.map(p => p.name.toLowerCase())).toEqual(['node.exe'])
    // The console host is its parent: the program was started by it, with no window between them.
    expect(mine[0].clients[0].ppid).toBe(host)
  }, CASE_MS)
})
