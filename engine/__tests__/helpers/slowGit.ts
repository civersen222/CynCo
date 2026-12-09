/**
 * A git that takes its time, and a watch on the event loop while it runs, for tests of code that must not
 * hold the loop during a git call (F225: the dashboard, the phone and a Stop are answered from the one loop
 * the call is made on).
 *
 * `slowGit(dir, seconds)` writes one program named `git` into `dir` (`git.cmd` on Windows, a shell script
 * elsewhere). It writes `B <arguments>` to a log when it begins, waits, runs the real git with the same
 * arguments, and writes `E` when that has ended: every answer is the real one, late. `use()` puts `dir`
 * first on this process's PATH, which is where a shell-string `git ...` finds it, and returns the undo.
 *
 * `watch()` is the measurement. A timer on the loop looks at the log every 20 ms and counts the ticks it
 * makes while a call is open (a `B` with no `E` yet), per call. Code that holds the loop for a git call
 * (`execSync`) gives that call no tick at all, because the timer cannot run until the call has returned;
 * code that waits for git with the loop free gives it about fifty. The count is taken inside each call, so
 * a loaded machine, on which every timer is late, does not change the answer: the full suite runs beside
 * other suites on this PC, and a bound on the loop's longest pause failed there for no fault of the code.
 *
 * It does not wait for `git config`: `harnessGitEnv` lists a repository's filter drivers with a git of its
 * own before the call it protects (`engine/harnessGit.ts`, `repoFilterDrivers`), and that listing is
 * synchronous to this day. On Windows it is started by the full path of `git.exe` and never meets this
 * program; elsewhere it is started by the bare name and does, and is not counted as a slow call.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { harnessGitBin } from '../../harnessGit.js'

/** What the loop saw of the slow calls made while it was watched. */
export type LoopSeen = {
  /** The slow calls that began and ended under the watch, oldest first, each with the ticks made while it was open. */
  calls: { args: string; ticks: number }[]
  /** The calls among them during which the timer ticked fewer than `MIN_TICKS_IN_A_CALL` times: the loop was held. */
  held: string[]
}

export type SlowGit = {
  /** Put the slow git first on PATH; the returned function puts PATH back. */
  use: () => () => void
  /** The argument lines of the calls made so far, oldest first. */
  calls: () => string[]
  /** How many calls began while another was still open: two gits at once. */
  overlaps: () => number
  /** Start watching the loop; `stop()` says what it saw of the slow calls made meanwhile. */
  watch: () => { stop: () => LoopSeen }
}

/** A loop that is free ticks about fifty times in a one-second call; a held one, never. */
export const MIN_TICKS_IN_A_CALL = 3

/** `config` and `-C` (the filter listing's form) are passed straight through. */
const isSlow = (args: string): boolean => !/^(config|-C)(\s|$)/i.test(args)

function realGit(): string {
  if (process.platform === 'win32') return harnessGitBin(process.env)
  return execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim()
}

type Entry = { n: number; args: string; ended: boolean; overlapped: boolean }

function readLog(log: string): Entry[] {
  if (!existsSync(log)) return []
  const out: Entry[] = []
  for (const raw of readFileSync(log, 'utf-8').split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('B')) out.push({ n: out.length + 1, args: line.slice(1).trim(), ended: false, overlapped: out.some(e => !e.ended) })
    else if (line === 'E') {
      // Calls made one after another: an end belongs to the oldest call still open.
      const open = out.find(e => !e.ended)
      if (open) open.ended = true
    }
  }
  return out
}

export function slowGit(dir: string, seconds: number): SlowGit {
  mkdirSync(dir, { recursive: true })
  const real = realGit()
  const log = join(dir, 'calls.log')
  if (process.platform === 'win32') {
    // `ping -n N` waits N - 1 seconds; `timeout` refuses to run without a console.
    writeFileSync(join(dir, 'git.cmd'), [
      '@echo off',
      `>>"${log}" echo B %*`,
      `if /i not "%~1"=="config" if /i not "%~1"=="-C" ping -n ${seconds + 1} 127.0.0.1 >nul`,
      `"${real}" %*`,
      'set SLOWGIT_RC=%ERRORLEVEL%',
      `>>"${log}" echo E`,
      'exit /b %SLOWGIT_RC%',
      '',
    ].join('\r\n'))
  } else {
    const file = join(dir, 'git')
    writeFileSync(file, [
      '#!/bin/sh',
      `echo "B $*" >> "${log}"`,
      `case "$1" in config|-C) ;; *) sleep ${seconds} ;; esac`,
      `"${real}" "$@"`,
      'rc=$?',
      `echo E >> "${log}"`,
      'exit $rc',
      '',
    ].join('\n'))
    chmodSync(file, 0o755)
  }
  return {
    use: () => {
      const before = process.env.PATH
      process.env.PATH = `${dir}${delimiter}${before ?? ''}`
      return () => { process.env.PATH = before }
    },
    calls: () => readLog(log).map(e => e.args),
    overlaps: () => readLog(log).filter(e => e.overlapped).length,
    watch: () => {
      const from = readLog(log).length
      const ticks = new Map<number, number>()
      const timer = setInterval(() => {
        const open = readLog(log).find(e => !e.ended)
        if (open && open.n > from) ticks.set(open.n, (ticks.get(open.n) ?? 0) + 1)
      }, 20)
      return {
        stop: () => {
          clearInterval(timer)
          const calls = readLog(log)
            .filter(e => e.n > from && e.ended && isSlow(e.args))
            .map(e => ({ args: e.args, ticks: ticks.get(e.n) ?? 0 }))
          return { calls, held: calls.filter(c => c.ticks < MIN_TICKS_IN_A_CALL).map(c => `${c.args} (${c.ticks} ticks)`) }
        },
      }
    },
  }
}
