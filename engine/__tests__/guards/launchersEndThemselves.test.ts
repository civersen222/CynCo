// A service launcher ends itself on the line that runs its service (F331).
//
// cmd.exe does not read a batch file once: it opens the file again after every command and goes on at the byte it
// had reached. A launcher sits on its last line for days, the line that runs the service. When `git pull` puts a new
// launcher in its place meanwhile, the old shell, once its service ends, reads on in the NEW file from the OLD
// offset and runs whatever stands there. On 2026-12-14 that started a second embedding server outside its task the
// moment the first was stopped. A line that ends the script itself is parsed whole before the service starts, so the
// shell leaves when the service does and never reads the file again. The ending is `& call exit /b %%errorlevel%%`:
// a bare `& exit /b` leaves too and answers 0 whatever the service answered, and the task's last result is what
// `cynco-services.ps1 start embed -UnlessStopped` tells a stop on purpose from a death by (F330).
import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const scripts = join(process.cwd(), 'scripts')
const launchers = readdirSync(scripts).filter(f => /^run-.*\.cmd$/.test(f)).sort()
const ENDING = '& call exit /b %%errorlevel%%'

/** The lines of a batch file that are commands: no blank line, no remark, no label. */
function commands(text: string): string[] {
  return text.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '' && !/^(rem\b|::|@?echo off$|:[A-Za-z_])/i.test(l))
}

describe('every service launcher leaves with its service (F331)', () => {
  it('there are launchers to hold to this', () => {
    expect(launchers).toEqual(expect.arrayContaining(['run-daemon.cmd', 'run-embed-server.cmd', 'run-headless-engine.cmd']))
  })

  it.each(launchers)('%s: the line that runs the service ends the script with the service\'s exit code, and is the last command', (name) => {
    const last = commands(readFileSync(join(scripts, name), 'utf8')).pop() ?? ''
    expect(last.endsWith(` 2>&1 ${ENDING}`), `${name} must end on the line that runs its service: <the service> >> <its log> 2>&1 ${ENDING}; it ends: ${last.slice(-60)}`).toBe(true)
  })
})

describe.skipIf(process.platform !== 'win32')('what cmd.exe does with a batch file replaced under it', () => {
  /**
   * Runs `first` as a batch file, replaces the file with `then` (by default `first` itself) plus a line that writes a
   * marker, and says whether the marker was written and what the shell exited with.
   */
  async function replacedWhileRunning(first: string, then = first): Promise<{ ranNewTail: boolean; code: number | null }> {
    const dir = mkdtempSync(join(tmpdir(), 'cynco-launcher-'))
    try {
      const bat = join(dir, 'launcher.cmd')
      const marker = join(dir, 'ran-the-new-tail.txt')
      writeFileSync(bat, `@echo off\r\n${first}\r\n`)
      const child = spawn('cmd.exe', ['/d', '/c', bat], { cwd: dir, windowsHide: true, stdio: 'ignore' })
      const ended = new Promise<number | null>(resolve => child.once('exit', c => resolve(c)))
      // While the service still runs (it waits about three seconds), the file gets a longer text with the same start.
      await new Promise(r => setTimeout(r, 800))
      writeFileSync(bat, `@echo off\r\n${then}\r\nrem a remark below the line, as the launchers have\r\necho ran> "${marker}"\r\n`)
      const code = await ended
      return { ranNewTail: existsSync(marker), code }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    }
  }
  // The "service": it waits about three seconds and exits with 7.
  const service = 'cmd /d /c "ping -n 4 127.0.0.1 >nul & exit 7"'

  it('a launcher whose last line only runs its service goes on in the new file, and answers for that file\'s tail: the fault', async () => {
    expect(await replacedWhileRunning(service)).toEqual({ ranNewTail: true, code: 0 })
  }, 30_000)

  it('ended as the launchers end, it runs nothing of the new file and answers with the service\'s exit code', async () => {
    expect(await replacedWhileRunning(`${service} ${ENDING}`)).toEqual({ ranNewTail: false, code: 7 })
  }, 30_000)

  it('a shell that started the text of before, replaced by the text with the ending while its service runs, leaves with the service\'s exit code', async () => {
    // What a pull of this very change does to the launchers that are running: everything before the ending is the
    // old text byte for byte, so the old shell reads on from inside the ending and runs `call exit /b`.
    expect(await replacedWhileRunning(service, `${service} ${ENDING}`)).toEqual({ ranNewTail: false, code: 7 })
  }, 30_000)

  it('a bare "& exit /b" also leaves, and loses the exit code: why the launchers do not end that way', async () => {
    expect(await replacedWhileRunning(`${service} & exit /b`)).toEqual({ ranNewTail: false, code: 0 })
  }, 30_000)
})
