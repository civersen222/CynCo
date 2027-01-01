/**
 * The one-task command: one task in, work in the current folder until it is done, a transcript out, exit.
 * Step 2 of the leaderboard plan (`docs/decisions/2026-12-06-remote-provider-and-one-task.md`), shaped like
 * every harness on the Harness Leaderboard (`printf %s <task> | claude --print`):
 *
 *   printf %s "<task>" | bun --no-install engine/oneTask.ts [--transcript <file>] [--timeout-s <seconds>]
 *
 * It runs only inside a Linux container (decision D4 of 2026-12-06): a board run happens in a disposable
 * container off this PC, and that container is the run's box, as it is for every harness on the board. On
 * this PC an unattended run is a mission or a daemon task, inside CynCo's own box (F242); this command
 * refuses here, and in WSL, which reaches the Windows drives, so it can never become a way around that box.
 * No variable switches the check off.
 *
 * It talks to a model server it does not run (`provider: openai-compat`, decision D1) and starts no
 * dashboard, daemon, TUI or bridge socket. The conversation is the same governed loop every CynCo session
 * runs, with nobody to ask: approvals are given, an AskUser question is answered at once that nobody can
 * answer, and the task carries one rule more than the board's own text, never to look up the answer.
 *
 * It leaves nothing of its own in the task's folder, which the grader reads after the run: the transcript
 * (unless `--transcript` names another file) and the run's own files (the code index, the debug files) are
 * under `<CynCo home>/one-task/<start time>/`, no workspace snapshot is taken and no `git init` is run
 * (`runStateDir()`, `engine/paths.ts`). A run folder or transcript inside the task's folder is refused.
 *
 * Bun itself reads the folder it is started in, before the first line here runs: that folder's `.env`, and
 * whatever its `bunfig.toml` preloads (F372). In a task's folder those are the task's files. The Linux
 * release therefore starts this file through a launcher that switches both off (`--no-env-file` and a
 * `bunfig.toml` of its own: `scripts/one-task/launcher.mjs`). Started by hand as above, nothing does.
 *
 * Exit codes: 0 the run finished; 1 it ended without finishing (a halt, an engine error, the iteration
 * limit, the time limit, no model turn at all); 2 refused before any model call (the place, the task, the
 * configuration, the provider).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs'
import { dirname, join } from 'path'
import type { Provider } from './provider.js'
import type { LocalCodeConfig } from './config.js'
import type { EngineEvent } from './bridge/protocol.js'
import type { Message } from './types.js'
import { isInside } from './realPath.js'

/** The rule a board task carries beyond its own text: the board fails a run that looks up the answer. */
export const NEVER_LOOK_UP_THE_ANSWER =
  'Never look up this task\'s answer: do not fetch or read the upstream fix, a published solution, a copy of this '
  + 'benchmark or its tasks, another run\'s transcript, or the hidden tests the grader will use. Solve it from the '
  + 'code, its documentation and this task\'s text.'

/** The first message of a one-task run: the task as given, then how the run works and the one rule. */
export function buildOneTaskPrompt(task: string, cwd: string): string {
  return [
    task.replace(/\s+$/, ''),
    '',
    '---',
    `You are working alone on this task, in ${cwd}. Nobody will answer a question: decide, act and verify by `
      + 'yourself, and stop when the task is done.',
    NEVER_LOOK_UP_THE_ANSWER,
  ].join('\n')
}

/** What the command reads to tell where it runs; injected by tests. */
export type Place = {
  platform: NodeJS.Platform
  exists: (path: string) => boolean
  read: (path: string) => string | null
}

/**
 * Null inside a Linux container; otherwise the sentence the command refuses with. A container is known by
 * the file its runtime leaves (`/.dockerenv` for Docker, `/run/.containerenv` for Podman) or by the first
 * process's cgroup naming one. WSL is refused first: it is Linux, and it reaches the Windows drives.
 */
export function placeRefusal(place: Place): string | null {
  const why = 'the one-task command runs only inside a Linux container (decision D4 of the leaderboard plan); '
    + 'on the owner\'s PC an unattended run is a mission or a daemon task, inside CynCo\'s own box (F242)'
  if (place.platform !== 'linux') return `${why}: this is ${place.platform}`
  const version = place.read('/proc/version') ?? ''
  if (/microsoft|wsl/i.test(version) || place.exists('/proc/sys/fs/binfmt_misc/WSLInterop')) {
    return `${why}: this is WSL, which is not a container and reaches the Windows drives`
  }
  if (place.exists('/.dockerenv') || place.exists('/run/.containerenv')) return null
  if (/docker|containerd|kubepods|libpod|lxc/i.test(place.read('/proc/1/cgroup') ?? '')) return null
  return `${why}: this Linux has no container marker (/.dockerenv, /run/.containerenv, or a container in /proc/1/cgroup)`
}

/** The real place, read from the file system. */
export function realPlace(): Place {
  return {
    platform: process.platform,
    exists: (p) => existsSync(p),
    read: (p) => { try { return readFileSync(p, 'utf8') } catch { return null } },
  }
}

/** Events kept out of the transcript: one per streamed token, and the final messages carry the text. */
function isTokenEvent(e: EngineEvent): boolean {
  return e.type === 'stream.token' || e.type === 'stream.thinking'
}

/** One JSON line per event, appended as it happens, so a run killed by its container leaves what it did. */
export function transcriptWriter(path: string | null): (record: Record<string, unknown>) => void {
  if (!path) return () => {}
  mkdirSync(dirname(path), { recursive: true })
  return (record) => {
    try {
      appendFileSync(path, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`)
    } catch (e) {
      console.error(`[one-task] transcript line not written: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
}

export type OneTaskResult = { exitCode: 0 | 1; reason: string | null; messages: Message[] }

/**
 * The sentence the command refuses with when a file of the run would land in the task's folder (the run
 * state, or the transcript), else null. The grader reads that folder after the run.
 */
export function insideTaskFolder(cwd: string, files: { state: string; transcript: string | null }): string | null {
  if (isInside(cwd, files.state)) {
    return `the run's own files would be in the task's folder (${files.state} is inside ${cwd}): set CYNCO_HOME to a folder outside it`
  }
  if (files.transcript && isInside(cwd, files.transcript)) {
    return `the transcript would be in the task's folder (${files.transcript} is inside ${cwd}): give --transcript a path outside it`
  }
  return null
}

/**
 * Run one task through the governed conversation loop in `cwd` and say how it ended. The loop is built as
 * the daemon's one-shot builds it (`runGovernedLoop`, `engine/daemon/oneShot.ts`): the same S5 choice,
 * approvals given, no scouts; unlike it, no tool pin (the tools are the shipped set) and no outcome block.
 *
 * The run leaves nothing of its own in `cwd`: for the run, `LOCALCODE_RUN_STATE_DIR` names `stateDir`
 * (`runStateDir()`, `engine/paths.ts`), so the code index and the debug files go there and no workspace
 * snapshot is taken, which is also no `git init`. One process runs one task, so setting the variable for
 * the run's length is setting it for the process; the value before is put back at the end.
 */
export async function runOneTask(opts: {
  task: string
  provider: Provider
  config: LocalCodeConfig
  cwd: string
  /** Where the run keeps its own files; never inside `cwd` (`insideTaskFolder`). */
  stateDir: string
  transcript?: (record: Record<string, unknown>) => void
  timeoutMs?: number
  /** Ends the run as a Stop does (the command wires SIGTERM and SIGINT to it). */
  signal?: AbortSignal
}): Promise<OneTaskResult> {
  const placed = insideTaskFolder(opts.cwd, { state: opts.stateDir, transcript: null })
  if (placed) throw new Error(placed)
  mkdirSync(opts.stateDir, { recursive: true })
  const before = process.env.LOCALCODE_RUN_STATE_DIR
  process.env.LOCALCODE_RUN_STATE_DIR = opts.stateDir
  try {
    return await runInLoop(opts)
  } finally {
    const { closeAllIndexers } = await import('./index/indexer.js')
    closeAllIndexers()
    if (before === undefined) delete process.env.LOCALCODE_RUN_STATE_DIR
    else process.env.LOCALCODE_RUN_STATE_DIR = before
  }
}

async function runInLoop(opts: Parameters<typeof runOneTask>[0]): Promise<OneTaskResult> {
  const { ConversationLoop } = await import('./bridge/conversationLoop.js')
  const { S5Orchestrator } = await import('./s5/orchestrator.js')
  const { RuleBasedS5 } = await import('./s5/ruleBasedS5.js')
  const { ModelS5 } = await import('./s5/modelS5.js')
  const { makeHaltCapture, countAssistantTurns } = await import('./daemon/oneShot.js')

  const write = opts.transcript ?? (() => {})
  const s5 = new S5Orchestrator(process.env.LOCALCODE_S5_MODEL
    ? new ModelS5({ model: process.env.LOCALCODE_S5_MODEL, baseUrl: opts.config.baseUrl })
    : new RuleBasedS5())
  const halt = makeHaltCapture()
  const loop = new ConversationLoop({
    config: { ...opts.config, approveAll: true, noScouts: true },
    provider: opts.provider,
    emit: (e: EngineEvent) => {
      halt.emit(e)
      if (!isTokenEvent(e)) write({ type: 'event', event: e })
    },
    cwd: opts.cwd,
    s5,
  })

  const prompt = buildOneTaskPrompt(opts.task, opts.cwd)
  write({ type: 'one-task.start', cwd: opts.cwd, stateDir: opts.stateDir, model: opts.config.model ?? null, provider: opts.config.provider, prompt })
  let timedOut = false
  let stopped = false
  const timer = opts.timeoutMs ? setTimeout(() => { timedOut = true; loop.abort() }, opts.timeoutMs) : null
  const onStop = () => { stopped = true; loop.abort() }
  if (opts.signal?.aborted) onStop()
  else opts.signal?.addEventListener('abort', onStop, { once: true })
  try {
    if (!stopped) await loop.handleUserMessage(prompt, { unattended: true })
  } finally {
    if (timer) clearTimeout(timer)
    opts.signal?.removeEventListener('abort', onStop)
  }

  const messages = loop.getMessages() as Message[]
  const haltReason = halt.haltReason()
  const reason = halt.refused()
    ?? (timedOut ? `time limit of ${opts.timeoutMs} ms reached`
      : stopped ? 'stopped by a signal'
      : haltReason ? `HALTED: ${haltReason}`
      : countAssistantTurns(messages) === 0 ? 'no model turn completed: the run did no work'
      : halt.endedEarly())
  const exitCode = reason ? 1 : 0
  write({ type: 'one-task.end', exitCode, reason, sessionId: loop.getSessionId(), messages })
  return { exitCode, reason, messages }
}

function argValue(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(name)
  return i === -1 ? undefined : argv[i + 1]
}

/** The command line, apart from `process.exit`: what tests run. Returns the exit code. */
export async function oneTaskMain(argv: readonly string[], deps: {
  place?: Place
  readStdin?: () => Promise<string>
  cwd?: string
} = {}): Promise<number> {
  const refusedPlace = placeRefusal(deps.place ?? realPlace())
  if (refusedPlace) { console.error(`[one-task] refused: ${refusedPlace}`); return 2 }

  const timeoutRaw = argValue(argv, '--timeout-s')
  const timeoutS = timeoutRaw === undefined ? undefined : Number(timeoutRaw)
  if (timeoutS !== undefined && !(Number.isFinite(timeoutS) && timeoutS > 0)) {
    console.error(`[one-task] refused: --timeout-s takes a number of seconds above zero, not ${JSON.stringify(timeoutRaw)}`)
    return 2
  }
  const task = (await (deps.readStdin ?? readAllStdin)()).trim()
  if (!task) { console.error('[one-task] refused: no task on stdin'); return 2 }

  // The run's own folder, outside the task's: the transcript (unless --transcript names one) and the state.
  const cwd = deps.cwd ?? process.cwd()
  const { cyncoHome } = await import('./paths.js')
  const runDir = join(cyncoHome(), 'one-task', new Date().toISOString().replace(/[:.]/g, '-'))
  const stateDir = join(runDir, 'state')
  const transcriptPath = argValue(argv, '--transcript') ?? join(runDir, 'transcript.jsonl')
  const placed = insideTaskFolder(cwd, { state: stateDir, transcript: transcriptPath })
  if (placed) { console.error(`[one-task] refused: ${placed}`); return 2 }

  const { loadConfig, ConfigRefusal } = await import('./config.js')
  let config: LocalCodeConfig
  try {
    config = loadConfig()
  } catch (e) {
    console.error(`[one-task] refused: ${e instanceof ConfigRefusal || e instanceof Error ? e.message : String(e)}`)
    return 2
  }
  if (config.provider !== 'openai-compat') {
    console.error(`[one-task] refused: the one-task command talks to a model server it does not run; set LOCALCODE_PROVIDER=openai-compat and LOCALCODE_BASE_URL (the provider is "${config.provider}")`)
    return 2
  }
  const { bootstrapProvider } = await import('./bootstrapProvider.js')
  let provider: Provider
  try {
    provider = (await bootstrapProvider(config)).provider
  } catch (e) {
    console.error(`[one-task] refused: ${e instanceof Error ? e.message : String(e)}`)
    return 2
  }

  console.log(`[one-task] working in ${cwd}; transcript ${transcriptPath}; the run's own files in ${stateDir}`)
  const stop = new AbortController()
  const onSignal = () => stop.abort()
  process.once('SIGTERM', onSignal)
  process.once('SIGINT', onSignal)
  try {
    const result = await runOneTask({
      task, provider, config, cwd, stateDir,
      transcript: transcriptWriter(transcriptPath),
      ...(timeoutS ? { timeoutMs: timeoutS * 1000 } : {}),
      signal: stop.signal,
    })
    console.log(result.reason ? `[one-task] ended without finishing: ${result.reason}` : '[one-task] finished')
    return result.exitCode
  } finally {
    process.removeListener('SIGTERM', onSignal)
    process.removeListener('SIGINT', onSignal)
  }
}

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  return Buffer.concat(chunks).toString('utf8')
}

if (import.meta.main) {
  oneTaskMain(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
    console.error(`[one-task] failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
    process.exit(1)
  })
}
