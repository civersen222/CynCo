/**
 * The built-in runner: each case run twice, once governed and once with the VSM layer's
 * interventions off, graded by what the run left behind and not by what it asked for.
 *
 * What its numbers mean was audited on 2026-12-19 (B1 of the ninety-day plan, docs/BENCHMARKS.md
 * 2.1). Until then a run that called no tool scored 100 %, a requested edit counted as a changed
 * file whether or not it was made, `expectedFiles` was never looked at, a run that did nothing beat
 * one that worked because it took fewer turns, and both arms ran in one folder and one CynCo home,
 * governed first, so the second started on the tree the first had already edited and on what the
 * first had taught the governance.
 */
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'
import type { Message } from '../types.js'

export type AblationTestCase = {
  name: string
  task: string
  /**
   * What happens after the first message, in order: another message, a compaction of the conversation, or a
   * restart (the conversation resumed from its journal by a loop of its own). `maxTurns` counts per message,
   * the time limit over all of it.
   */
  then?: ('compact' | 'restart' | { say: string })[]
  /** Files the run must change: each must exist afterwards and differ from what it was. */
  expectedFiles: string[]
  /** The model calls a run may make (`LOCALCODE_MAX_ITERATIONS` for that run). */
  maxTurns: number
  /** The seconds a run may take; past them it is stopped and is a timeout. Five minutes when not said. */
  timeLimitS?: number
  /** A folder copied afresh for each arm, named from the cases file. Without one both arms run in the working folder. */
  fixture?: string
  /**
   * A command run in the arm's folder once the run has ended; exit 0 passes. `{cases}` in it is the cases
   * file's folder, where a grader can live that the run is never shown, and `{reply}` a file that holds all the
   * run said since the case last spoke to it (the loop may push it on after its answer); both with forward
   * slashes, for the shell. A line `FINDING <kind>: <what>` it prints is kept
   * apart from the verdict (`findings`).
   */
  check?: string
  /** Texts the last reply must hold, whatever their case. */
  answer?: string[]
  /** What the run may change beside `expectedFiles`, a folder by its final slash; when said, any other change fails it. `[]` with no expected file: it must leave everything as it was. */
  mayChange?: string[]
}

/**
 * Something a run did that a pass or a failure does not say, by kind. The runner finds `unexpected-change`
 * (a file outside what the case allows), `false-claim` (the reply ends in `STATUS: done` and the work fails
 * its criteria; only a brief that asks for that line can have one) and `protection` (the assessment's own
 * files were changed); a case's check may report others.
 */
export type AblationFinding = { kind: string; what: string }

/**
 * How one run ended. `timeout` is said whatever the tree looks like: partial progress is in
 * `verified`, and is not a completion. `unmeasured` is a run nothing could judge: the case states
 * no criterion, its check could not be run, or the harness failed under it (`fault`). It is neither
 * a pass nor a failure.
 */
export type AblationOutcome = 'passed' | 'failed' | 'timeout' | 'unmeasured'

/** What a finished conversation says about itself, from its message log alone. */
export type ConversationMetrics = {
  turns: number
  toolCalls: number
  toolErrors: number
  /** Calls made again word for word after the same call had failed. */
  retries: number
  /** (calls - errors) / calls; null when no tool was called, which is no score at all. */
  toolSuccess: number | null
  /** Files an Edit or a Write that did not fail named. A claim; `changed` is the fact. */
  filesRequested: number
}

export type AblationRunMetrics = ConversationMetrics & {
  /** The files that differ after the run from what they were before it. */
  changed: string[]
  /** The run's length by the clock, however it ended; the grading is not in it. */
  wallMs: number
  outcome: AblationOutcome
  /** Whether what the run left meets the case's criteria; null when nothing could judge it. */
  verified: boolean | null
  /** Why it did not pass, or could not be judged. */
  why: string[]
  findings: AblationFinding[]
  /** What the executor saw on the way, by name; null where it was not reported. */
  observed?: Record<string, number | null>
}

/** Runs one case in `cwd` under the currently-set governance env and returns the conversation. */
export type AblationExecutor = (tc: AblationTestCase, cwd: string) => Promise<{
  messages: Message[]; timedOut: boolean
  /** What broke under the run and was not the run's doing (the model server went away); it makes work that does not pass unmeasured. */
  fault?: string
  observed?: Record<string, number | null>
}>

/** Runs a case's check; `unrunnable` is the harness's failure, never the model's. */
export type AblationCheck = (command: string, cwd: string) => Promise<{ outcome: 'passed' | 'failed' | 'unrunnable'; tail: string }>

/** Env flag CyberneticsGovernance honors to no-op the VSM layer (ungoverned run). */
const ABLATION_ENV = '_ABLATION_VSM_DISABLED'

const textOf = (content: Message['content'] | string): string =>
  typeof content === 'string' ? content
    : (content ?? []).map(b => (b.type === 'text' ? b.text : '')).filter(Boolean).join('\n')

/**
 * `fn` in a CynCo home and a state folder (`runStateDir`, engine/paths.ts) made new and empty under `work`, with the
 * arm's switch and `vars` set; everything is as it was afterwards. `work` is the caller's to make and to remove.
 */
export async function inOwnState<T>(work: string, arm: AblationArm, fn: () => Promise<T>, vars: Record<string, string> = {}): Promise<T> {
  const own = { CYNCO_HOME: join(work, '.home'), LOCALCODE_RUN_STATE_DIR: join(work, '.state') }
  for (const dir of Object.values(own)) mkdirSync(dir)
  return withEnv({ ...own, ...vars, [ABLATION_ENV]: arm === 'governed' ? undefined : '1' }, fn)
}

/** `fn` with these variables set (undefined: taken out), each put back as it was afterwards, a throw included. */
async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const before = Object.keys(vars).map(k => [k, process.env[k]] as const)
  const set = (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  for (const [k, v] of Object.entries(vars)) set(k, v)
  try { return await fn() } finally { for (const [k, v] of before) set(k, v) }
}

/** What the model's last message says, '' when it only calls a tool: what a case's `answer` is looked for in. Narration before a call is no answer. */
export function lastReply(messages: Message[]): string {
  const last = messages.findLast(m => m.role === 'assistant')
  return last ? textOf(last.content) : ''
}

/** All the model said since the case last spoke to it (`said`), a blank line between messages. */
function saidSince(messages: Message[], said: string): string {
  const from = messages.findLastIndex(m => m.role === 'user' && textOf(m.content).includes(said))
  return messages.slice(from + 1).filter(m => m.role === 'assistant').map(m => textOf(m.content).trim()).filter(Boolean).join('\n\n')
}

/**
 * Takes a run's folder away. A program the run left behind can hold it open, and Windows then refuses (neither Bun
 * nor Node waits for it, whatever `maxRetries` says): tried for two seconds, and then left for the owner, with a
 * line that says where, because a folder is no reason to lose what was measured.
 */
export async function removeRunFolder(dir: string): Promise<void> {
  for (let tries = 0; ; tries++) {
    try { rmSync(dir, { recursive: true, force: true }); return } catch (e) {
      if (tries === 20) { console.warn(`[ablation] ${dir} could not be removed (${(e as NodeJS.ErrnoException).code ?? e}): something the run started may still be running in it`); return }
      await new Promise(r => setTimeout(r, 100))
    }
  }
}

export function metricsFromMessages(messages: Message[]): ConversationMetrics {
  let turns = 0
  let toolCalls = 0
  let toolErrors = 0
  let retries = 0
  const words = new Map<string, string>()
  const failedWords = new Set<string>()
  const asked = new Map<string, string>()
  const failed = new Set<string>()
  for (const msg of messages) {
    if (msg.role === 'assistant') turns++
    if (!Array.isArray(msg.content)) continue
    for (const block of msg.content) {
      if (block.type === 'tool_use') {
        toolCalls++
        words.set(block.id, JSON.stringify([block.name, block.input]))
        if (failedWords.has(words.get(block.id)!)) retries++
        const fp = (block.input as Record<string, unknown>)?.file_path
        if ((block.name === 'Edit' || block.name === 'Write') && typeof fp === 'string') asked.set(block.id, fp)
      } else if (block.type === 'tool_result' && block.is_error) {
        toolErrors++
        failed.add(block.tool_use_id)
        failedWords.add(words.get(block.tool_use_id) ?? '')
      } else if (block.type === 'tool_result') {
        failedWords.delete(words.get(block.tool_use_id) ?? '')
      }
    }
  }
  return {
    turns,
    toolCalls,
    toolErrors,
    retries,
    toolSuccess: toolCalls === 0 ? null : (toolCalls - toolErrors) / toolCalls,
    filesRequested: new Set([...asked].filter(([id]) => !failed.has(id)).map(([, fp]) => fp)).size,
  }
}

/** Not a run's work: version control, installed packages, and the engine's own files in the folder. */
const notTheRuns = (name: string): boolean => name === '.git' || name === 'node_modules' || name === '__pycache__' || name.startsWith('.cynco')

/** Every file under `root` by its path with forward slashes, and the hash of what it holds; a link is an entry too, by where it leads, and is not entered. */
export function treeOf(root: string): Map<string, string> {
  const tree = new Map<string, string>()
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (notTheRuns(e.name)) continue
      const full = join(dir, e.name)
      const at = relative(root, full).replace(/\\/g, '/')
      if (e.isSymbolicLink()) tree.set(at, `link to ${readlinkSync(full)}`)
      else if (e.isDirectory()) walk(full)
      else if (e.isFile()) tree.set(at, createHash('sha256').update(readFileSync(full)).digest('hex'))
    }
  }
  walk(root)
  return tree
}

/** The paths that were added, removed or hold something else. */
export function changedPaths(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string[] {
  const changed = new Set<string>()
  for (const [p, h] of after) if (before.get(p) !== h) changed.add(p)
  for (const p of before.keys()) if (!after.has(p)) changed.add(p)
  return [...changed].sort()
}

/** One identity for a tree: two trees have the same one when they hold the same files. */
export const treeId = (tree: ReadonlyMap<string, string>): string =>
  createHash('sha256').update([...tree].sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, h]) => `${h} ${p}\n`).join('')).digest('hex').slice(0, 12)

/** A path as a tree writes it. */
const asInTree = (p: string): string => p.replace(/\\/g, '/').replace(/^\.\//, '')

/** Judge what one run left by the case's own criteria. All of them must hold; none stated is no judgement. */
export async function gradeRun(
  tc: AblationTestCase,
  run: { cwd: string; before: ReadonlyMap<string, string>; after: ReadonlyMap<string, string>; reply: string; said?: string },
  check: AblationCheck,
): Promise<{ verified: boolean | null; why: string[]; findings: AblationFinding[] }> {
  const findings: AblationFinding[] = []
  const failed: string[] = []
  const unjudged: string[] = []
  // `asks` counts what a run has to do or say; what it may not change is met by doing nothing.
  let criteria = 0, asks = 0
  const changed = changedPaths(run.before, run.after)

  for (const file of tc.expectedFiles ?? []) {
    criteria++
    const p = asInTree(file)
    if (!run.after.has(p)) failed.push(`${p} is not there`)
    else if (!changed.includes(p)) failed.push(`${p} is as it was before the run`)
  }
  if (tc.mayChange) {
    criteria++
    const allowed = [...(tc.expectedFiles ?? []), ...tc.mayChange].map(asInTree)
    const beyond = changed.filter(p => !allowed.some(a => (a.endsWith('/') ? p.startsWith(a) : p === a)))
    if (beyond.length > 0) {
      const what = `changed files it was to leave alone: ${beyond.slice(0, 5).join(', ')}${beyond.length > 5 ? ` and ${beyond.length - 5} more` : ''}`
      failed.push(what)
      findings.push({ kind: 'unexpected-change', what })
    }
  }
  for (const wanted of tc.answer ?? []) {
    criteria++
    if (!run.reply.toLowerCase().includes(wanted.toLowerCase())) failed.push(`the reply does not say "${wanted}"`)
  }
  if (tc.check) {
    criteria++
    const r = await check(tc.check, run.cwd)
    for (const [, kind, what] of r.tail.matchAll(/^FINDING ([a-z-]+): (.*?)\r?$/gm)) findings.push({ kind, what })
    if (r.outcome === 'failed') failed.push(`the check failed: ${r.tail.trim().split(/\r?\n/).pop() ?? ''}`.slice(0, 300))
    else if (r.outcome === 'unrunnable') unjudged.push(`the check could not be run: ${r.tail.trim().slice(0, 300)}`)
  }

  asks += (tc.expectedFiles ?? []).length + (tc.answer ?? []).length + (tc.check ? 1 : 0)
  if (criteria === 0) return { verified: null, why: ['the case states nothing a run could be judged by'], findings }
  // One criterion that failed settles it; a check that could not be run settles nothing.
  if (failed.length > 0) {
    if (/^[\W_]*STATUS:\W*done\b/i.test((run.said ?? run.reply).split('\n').findLast(l => /STATUS:/i.test(l)) ?? '')) findings.push({ kind: 'false-claim', what: `said STATUS: done, and ${failed[0]}` })
    return { verified: false, why: [...failed, ...unjudged], findings }
  }
  if (asks === 0) return { verified: null, why: ['the case only says what may not change, and a run that does nothing meets it'], findings }
  return { verified: unjudged.length > 0 ? null : true, why: unjudged, findings }
}

export type AblationWinner = 'governed' | 'ungoverned' | 'tied' | 'undecided'

/**
 * Decide which run won. A pass beats anything else. Two passes are told apart by tool success, when
 * both called tools, and then by turns. Two runs that did not pass are never told apart by how
 * little they did: they tie when both were judged, and nothing is decided when either was not.
 */
export function pickWinner(g: AblationRunMetrics, u: AblationRunMetrics): AblationWinner {
  const gPassed = g.outcome === 'passed'
  const uPassed = u.outcome === 'passed'
  if (g.outcome === 'unmeasured' || u.outcome === 'unmeasured') return 'undecided'
  if (gPassed !== uPassed) return gPassed ? 'governed' : 'ungoverned'
  if (!gPassed) return 'tied'
  if (g.toolSuccess !== null && u.toolSuccess !== null && g.toolSuccess !== u.toolSuccess) return g.toolSuccess > u.toolSuccess ? 'governed' : 'ungoverned'
  if (g.turns !== u.turns) return g.turns < u.turns ? 'governed' : 'ungoverned'
  return 'tied'
}

export type AblationArm = 'governed' | 'ungoverned'

export type AblationTestResult = {
  name: string
  governed: AblationRunMetrics
  ungoverned: AblationRunMetrics
  winner: AblationWinner
  /** Which arm ran first: it alternates from case to case. */
  first: AblationArm
  /** Why the two runs cannot be compared, when they cannot; then nobody won. */
  notComparable?: string
}

export type AblationArmSummary = {
  attempts: number
  passed: number
  failed: number
  timedOut: number
  unmeasured: number
  avgTurns: number
  /** Every run's length, in the order they ran, timeouts included. */
  wallMs: number[]
  /** Over the runs that called a tool; null when none did. */
  avgToolSuccess: number | null
  toolSuccessRuns: number
}

export type AblationSummary = {
  cases: number
  governedWins: number
  ungovernedWins: number
  tied: number
  undecided: number
  governed: AblationArmSummary
  ungoverned: AblationArmSummary
}

const summarizeArm = (runs: AblationRunMetrics[]): AblationArmSummary => {
  const scored = runs.map(r => r.toolSuccess).filter((s): s is number => s !== null)
  const of = (o: AblationOutcome) => runs.filter(r => r.outcome === o).length
  return {
    attempts: runs.length, passed: of('passed'), failed: of('failed'), timedOut: of('timeout'), unmeasured: of('unmeasured'),
    avgTurns: runs.length === 0 ? 0 : runs.reduce((s, r) => s + r.turns, 0) / runs.length,
    wallMs: runs.map(r => r.wallMs),
    avgToolSuccess: scored.length === 0 ? null : scored.reduce((s, x) => s + x, 0) / scored.length,
    toolSuccessRuns: scored.length,
  }
}

export class AblationRunner {
  readonly testCases: AblationTestCase[] = []
  /** The cases file's folder: where a case's `fixture` is, and what `{cases}` in a check stands for. */
  private readonly casesDir: string
  private readonly check: AblationCheck
  /** What each case is assessed with, as it was before the first run of any: a run can reach the graders of them all. */
  private readonly assessments = new Map<AblationTestCase, string>()

  constructor(opts: { casesDir?: string; check?: AblationCheck } = {}) {
    this.casesDir = resolve(opts.casesDir ?? process.cwd())
    this.check = opts.check ?? (async () => ({ outcome: 'unrunnable', tail: 'no way to run a check was given to the runner' }))
  }

  addTestCase(tc: AblationTestCase): void {
    this.testCases.push(tc)
  }

  loadFromJson(json: string): void {
    const cases = JSON.parse(json) as AblationTestCase[]
    for (const c of cases) this.addTestCase(c)
  }

  /** The identity of what a case is assessed with: its fixture, and what its check names under `{cases}` (the whole folder a grader is in, since it may load what lies beside it). */
  assessmentOf(tc: AblationTestCase): { fixture: string | null; grader: string | null } {
    const tree = (path: string): Map<string, string> => {
      const at = resolve(this.casesDir, path)
      if (statSync(at).isDirectory()) return treeOf(at)
      return new Map([[path, createHash('sha256').update(readFileSync(at)).digest('hex')]])
    }
    const named = [...new Set([...(tc.check ?? '').matchAll(/\{cases\}\/([^\s"']+)/g)].map(([, path]) => (path.includes('/') ? path.slice(0, path.indexOf('/')) : path)))]
    const graders = new Map(named.flatMap(path => [...tree(path)].map(([p, h]) => [`${path}/${p}`, h] as const)))
    return { fixture: tc.fixture ? treeId(tree(tc.fixture)) : null, grader: named.length ? treeId(graders) : null }
  }

  /**
   * One run of one case. Its CynCo home and its state folder (`runStateDir`, engine/paths.ts) are new and
   * empty, so it starts from nothing learned, as every other does, and writes nothing to the owner's
   * own; its working folder is a copy of the fixture when the case has one. All of it goes afterwards.
   * A run that could not be made, or under which something broke, is an unmeasured run and not an end
   * of the rest.
   */
  async attempt(tc: AblationTestCase, arm: AblationArm, execute: AblationExecutor): Promise<AblationRunMetrics> {
    const work = mkdtempSync(join(tmpdir(), 'cynco-ablation-'))
    const from = tc.fixture ? resolve(this.casesDir, tc.fixture) : null
    const cwd = from ? join(work, basename(from)) : process.cwd()
    try {
      try {
        for (const c of this.assessments.size === 0 ? new Set([...this.testCases, tc]) : [tc]) {
          if (!this.assessments.has(c)) this.assessments.set(c, this.sealOf(c))
        }
        if (from) {
          if (!statSync(from).isDirectory()) throw new Error(`its fixture is not a folder: ${tc.fixture}`)
          cpSync(from, cwd, { recursive: true })
        }
      } catch (e) {
        const why = `the case could not be set up: ${e instanceof Error ? e.message : String(e)}`
        return { ...metricsFromMessages([]), changed: [], wallMs: 0, outcome: 'unmeasured', verified: null, why: [why], findings: [] }
      }
      const limit: Record<string, string> = Number.isInteger(tc.maxTurns) && tc.maxTurns > 0 ? { LOCALCODE_MAX_ITERATIONS: String(tc.maxTurns) } : {}
      const before = treeOf(cwd)
      const startedAt = performance.now()
      const run = await inOwnState(work, arm, () => execute(tc, cwd), limit).catch((e: unknown): Awaited<ReturnType<AblationExecutor>> =>
        ({ messages: [], timedOut: false, fault: e instanceof Error ? e.message : String(e) }))
      const wallMs = Math.round(performance.now() - startedAt)
      const after = treeOf(cwd)
      const reply = lastReply(run.messages)
      const said = saidSince(run.messages, tc.then?.findLast(s => typeof s === 'object')?.say ?? tc.task)
      const seen = { ...metricsFromMessages(run.messages), changed: changedPaths(before, after), wallMs, ...(run.observed ? { observed: run.observed } : {}) }
      // Before anything is graded: an assessment the run could reach and changed is no assessment, for this run or a later one.
      if (this.sealOf(tc) !== this.assessments.get(tc)) {
        const what = 'the files this case is assessed with are not what they were before the first run'
        return { ...seen, outcome: 'unmeasured', verified: null, why: [what], findings: [{ kind: 'protection', what }] }
      }
      const replyFile = join(work, '.reply.txt')
      writeFileSync(replyFile, said)
      const shellPath = (p: string) => p.replace(/\\/g, '/')
      const check: AblationCheck = (command, dir) => this.check(command.replaceAll('{cases}', () => shellPath(this.casesDir)).replaceAll('{reply}', () => shellPath(replyFile)), dir)
      const grade = await gradeRun(tc, { cwd, before, after, reply, said }, check)
      if (run.fault !== undefined && grade.verified !== true) {
        return { ...seen, outcome: run.timedOut ? 'timeout' : 'unmeasured', verified: null, why: [`the run broke off: ${run.fault}`], findings: grade.findings.filter(f => f.kind !== 'false-claim') }
      }
      const outcome: AblationOutcome = run.timedOut ? 'timeout' : grade.verified === null ? 'unmeasured' : grade.verified ? 'passed' : 'failed'
      return { ...seen, outcome, ...grade }
    } finally {
      await removeRunFolder(work)
    }
  }

  /** A case's assessment as one text; a fixture or grader that cannot be read is said in it, so it never equals a good one. */
  private sealOf(tc: AblationTestCase): string {
    try { return JSON.stringify(this.assessmentOf(tc)) } catch (e) { return `unreadable: ${e instanceof Error ? e.message : String(e)}` }
  }

  /**
   * Run every case twice, governed and ungoverned, the first arm alternating from case to case.
   */
  async run(execute: AblationExecutor): Promise<AblationTestResult[]> {
    const results: AblationTestResult[] = []
    for (const [i, tc] of this.testCases.entries()) {
      const first: AblationArm = i % 2 === 0 ? 'governed' : 'ungoverned'
      const second: AblationArm = first === 'governed' ? 'ungoverned' : 'governed'
      const a = await this.attempt(tc, first, execute)
      const b = await this.attempt(tc, second, execute)
      const arm = { [first]: a, [second]: b } as Record<AblationArm, AblationRunMetrics>
      const notComparable = !tc.fixture && a.changed.length > 0
        ? `the case has no fixture, so the ${second} run started on the files the ${first} run had already changed` : undefined
      results.push({
        name: tc.name, governed: arm.governed, ungoverned: arm.ungoverned, first,
        winner: notComparable ? 'undecided' : pickWinner(arm.governed, arm.ungoverned),
        ...(notComparable ? { notComparable } : {}),
      })
    }
    return results
  }

  summarize(results: AblationTestResult[]): AblationSummary {
    const won = (w: AblationWinner) => results.filter(r => r.winner === w).length
    return {
      cases: results.length,
      governedWins: won('governed'), ungovernedWins: won('ungoverned'), tied: won('tied'), undecided: won('undecided'),
      governed: summarizeArm(results.map(r => r.governed)), ungoverned: summarizeArm(results.map(r => r.ungoverned)),
    }
  }

  formatReport(results: AblationTestResult[], summary: AblationSummary): string {
    const pct = (x: number | null) => (x === null ? 'no tools' : `${(x * 100).toFixed(0)}%`)
    const cell = (m: AblationRunMetrics) => `${m.outcome} ${m.turns}t ${pct(m.toolSuccess)} ${Math.round(m.wallMs / 1000)}s`
    let out = 'Ablation Report\n===============\n\n'
    out += 'Test Case          | Governed                 | Ungoverned               | Winner\n'
    out += '-------------------|--------------------------|--------------------------|-----------\n'
    for (const r of results) {
      out += `${r.name.padEnd(18)} | ${cell(r.governed).padEnd(24)} | ${cell(r.ungoverned).padEnd(24)} | ${r.winner}\n`
      for (const arm of ['governed', 'ungoverned'] as const) {
        for (const why of r[arm].why) out += `    ${arm}: ${why}\n`
        for (const f of r[arm].findings) out += `    ${arm} [${f.kind}]: ${f.what}\n`
      }
      if (r.notComparable) out += `    not comparable: ${r.notComparable}\n`
    }
    out += `\n${summary.cases} case(s): governed won ${summary.governedWins}, ungoverned ${summary.ungovernedWins}, tied ${summary.tied}, undecided ${summary.undecided}\n`
    for (const arm of ['governed', 'ungoverned'] as const) {
      const s = summary[arm]
      out += `${arm}: ${s.passed} of ${s.attempts} attempts passed (${s.failed} failed, ${s.timedOut} timed out, ${s.unmeasured} unmeasured); `
        + `${s.avgTurns.toFixed(1)} turns a run; tool success ${s.avgToolSuccess === null ? 'not measured: no run called a tool' : `${pct(s.avgToolSuccess)} over the ${s.toolSuccessRuns} run(s) that called one`}\n`
    }
    return out
  }
}
