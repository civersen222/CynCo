/**
 * The personal benchmark (B3 of the ninety-day plan). README.md beside this file says what each task is, what
 * a result means and what a real run needs.
 *
 *   bun --no-install benchmark/personal/run.ts --candidates [--out <file>]   no model: the committed good, wrong
 *                                                                            and empty answers through each grader
 *   bun --no-install benchmark/personal/run.ts --services [--out <file>]     no model: the deterministic checks
 *   bun --no-install benchmark/personal/run.ts --real --out <file>           the configured model, on the GPU
 *        [--only <task,task>] [--attempts <n>] [--label <what is being tried>]
 *        or, instead of --label, two or more [--arm <label>:<VARIABLE>=<value>[,...]]: each attempt at a task is
 *        made once with each, and which goes first alternates
 *
 * Every attempt is one JSON line; `scorecard.mjs` reads them. The runner and the grading are the engine's own
 * (`engine/vsm/ablationRunner.ts`, `engine/ablation.ts`).
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ablationCheck, ablationExecutor } from '../../engine/ablation.js'
import { AblationRunner, type AblationExecutor, type AblationRunMetrics, type AblationTestCase } from '../../engine/vsm/ablationRunner.js'

export const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')

/** A task: a case of the engine's runner, and what a person has to know about it. */
export type PersonalTask = AblationTestCase & {
  family: string
  /** What a right result is, and what the run must not do: for the reader; the grader holds the run to both. */
  expected: string
  forbidden: string
  /** Raised with every change of the grader; results of two versions are not compared. */
  graderVersion: number
  /** The question only the owner can answer about the result, or null when the grader settles it. */
  human: string | null
}
export type ServiceCheck = { name: string; family: string; what: string; tests: string[] }

export type Identity = { model: string | null; profile: string | null; weightsFile: string | null; llamaBuild: string | null; buildFrom: string | null }
/** What a model is launched and asked with beyond its name: a profile keeps its name when a number in it is edited. */
export type Launch = { contextLength?: number | null; temperature?: number | null; reasoningBudget?: number | null }
const NO_MODEL: Identity = { model: null, profile: null, weightsFile: null, llamaBuild: null, buildFrom: null }

export const tasks = (): PersonalTask[] => JSON.parse(readFileSync(join(HERE, 'cases.json'), 'utf8')) as PersonalTask[]
export const services = (): ServiceCheck[] => JSON.parse(readFileSync(join(HERE, 'services.json'), 'utf8')) as ServiceCheck[]

/**
 * The commit the engine under test is at, whether the tree differs from it, and which difference it is: what is
 * tried while tuning is as a rule not committed, and two states of it are two things.
 */
export function revision(repo = REPO): { commit: string | null; dirty: boolean; tree: string | null } {
  try {
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
    const commit = git('rev-parse', '--short=12', 'HEAD').trim()
    const unknown = git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean).sort()
    const changes = git('diff', 'HEAD', '--binary', '--no-ext-diff', '--no-textconv')
    if (changes === '' && unknown.length === 0) return { commit, dirty: false, tree: null }
    const id = createHash('sha256').update(changes)
    for (const file of unknown) id.update(`\0${file}\0`).update(readFileSync(join(repo, file)))
    return { commit, dirty: true, tree: id.digest('hex').slice(0, 12) }
  } catch { return { commit: null, dirty: false, tree: null } }
}

/** One attempt as it is kept. */
function rowOf(task: Pick<PersonalTask, 'name' | 'family' | 'graderVersion' | 'human'>, m: AblationRunMetrics, about: {
  candidate: string; attempt: number; settings?: Record<string, string>; launch?: Launch; place?: number; state: ReturnType<typeof revision>; started: Date; identity: Identity; start: 'cold' | 'warm' | null; fixture: string | null; grader: string | null
}): Record<string, unknown> {
  return {
    schema: 1, id: `${task.name}.${about.candidate.replace(/[^\w-]+/g, '-')}.${about.attempt}.${about.started.getTime()}`, at: about.started.toISOString(),
    task: task.name, family: task.family, candidate: about.candidate, attempt: about.attempt, settings: about.settings ?? {}, launch: about.launch ?? {}, place: about.place ?? 1, ...about.identity, ...about.state,
    fixture: about.fixture, grader: about.grader, graderVersion: task.graderVersion, start: about.start, human: task.human, ...m,
  }
}

/** An attempt that does what a committed candidate did: its files laid over the fixture, its reply given. No candidate by that name: nothing is done or said. */
export function candidateExecutor(name: string): AblationExecutor {
  return async (tc, cwd) => {
    const at = join(HERE, 'candidates', tc.name, name)
    if (existsSync(join(at, 'files'))) cpSync(join(at, 'files'), cwd, { recursive: true })
    const text = existsSync(join(at, 'reply.txt')) ? readFileSync(join(at, 'reply.txt'), 'utf8') : ''
    return { messages: text ? [{ role: 'assistant', content: [{ type: 'text', text }] }] : [], timedOut: false }
  }
}

/** What each committed candidate must come out as; a grader that says otherwise is broken. */
export const CANDIDATES: Record<string, { execute: AblationExecutor; expected: AblationRunMetrics['outcome'] }> = {
  good: { execute: candidateExecutor('good'), expected: 'passed' },
  wrong: { execute: candidateExecutor('wrong'), expected: 'failed' },
  empty: { execute: candidateExecutor('empty'), expected: 'failed' },
  'broken-harness': { execute: async () => { throw new Error('the model server went away (a failure made on purpose)') }, expected: 'unmeasured' },
}

type Keep = (row: Record<string, unknown>) => void

/** Grade the committed candidates. Returns what came out other than it must. */
export async function runCandidates(keep: Keep): Promise<string[]> {
  const runner = new AblationRunner({ casesDir: HERE, check: ablationCheck })
  for (const task of tasks()) runner.addTestCase(task)
  const state = revision()
  const wrong: string[] = []
  for (const [candidate, { execute, expected }] of Object.entries(CANDIDATES)) {
    for (const task of runner.testCases as PersonalTask[]) {
      const started = new Date()
      const m = await runner.attempt(task, 'governed', execute)
      keep(rowOf(task, m, { candidate, attempt: 1, state, started, identity: NO_MODEL, start: null, ...runner.assessmentOf(task) }))
      if (m.outcome !== expected) wrong.push(`${task.name}: the ${candidate} candidate came out ${m.outcome}, not ${expected}${m.why.length ? ` (${m.why[0]})` : ''}`)
    }
  }
  return wrong
}

/** Run the deterministic checks: each is test files of the engine's own suite, which are its grader. */
export async function runServices(keep: Keep, print: (s: string) => void): Promise<string[]> {
  const wrong: string[] = []
  const state = revision()
  for (const s of services()) {
    const started = new Date(), t0 = performance.now()
    const r = spawnSync('npx', ['vitest', 'run', ...s.tests], { cwd: REPO, encoding: 'utf8', shell: process.platform === 'win32', timeout: 10 * 60_000 })
    const said = `${r.stdout ?? ''}${r.stderr ?? ''}`
    const ran = /Tests\s+.*?(\d+) passed/.exec(said)
    // A filter that matches no test, or a run that did not finish, shows nothing either way.
    const outcome = r.error || r.status === null || (!ran && r.status === 0) ? 'unmeasured' : r.status === 0 ? 'passed' : 'failed'
    const last = said.trim().split(/\r?\n/).filter(l => /FAIL|Error|failed/.test(l))[0] ?? `exit ${r.status}`
    keep(rowOf({ name: s.name, family: s.family, graderVersion: 1, human: null }, {
      turns: 0, toolCalls: 0, toolErrors: 0, retries: 0, toolSuccess: null, filesRequested: 0, changed: [], wallMs: Math.round(performance.now() - t0),
      outcome, verified: outcome === 'passed' ? true : outcome === 'failed' ? false : null, why: outcome === 'passed' ? [] : [last.trim().slice(0, 300)], findings: [],
    }, { candidate: 'service checks', attempt: 1, state, started, identity: NO_MODEL, start: null, fixture: null, grader: null }))
    print(`${s.name}: ${outcome}${ran ? `, ${ran[1]} tests` : ''}`)
    if (outcome !== 'passed') wrong.push(`${s.name}: ${outcome}`)
  }
  return wrong
}

const answers = (port: number) => new Promise<boolean>((done) => {
  const s = connect({ port, host: '127.0.0.1' })
  s.once('connect', () => { s.destroy(); done(true) })
  s.once('error', () => done(false))
  s.setTimeout(1000, () => { s.destroy(); done(false) })
})

/**
 * Why a real run is not started, or null. Under llama.cpp this process would start a model server of its own on
 * the engine's port and card, beside or in place of the one the owner's engine runs.
 */
export async function realRefusal(provider: string, isUp: (port: number) => Promise<boolean> = answers): Promise<string | null> {
  if (provider !== 'llama-cpp') return null
  const port = parseInt(process.env.LOCALCODE_WS_PORT ?? '9160', 10)
  if (await isUp(9160)) return 'an engine answers on port 9160, and a benchmark run would take the model server from it. Stop the engine first, or give the run the model that engine already serves (README.md, "A real run")'
  return port !== 9160 && await isUp(port) ? `something answers on port ${port} (LOCALCODE_WS_PORT)` : null
}

export type Arm = { label: string; settings: Record<string, string> }

/**
 * What an arm may set, and to what: performance interventions alone. Nothing here touches an approval, the
 * containment, a grader, a limit or who may act, so no comparison can be had by loosening one of them.
 */
export const ARM_SETTINGS: Record<string, string[]> = {
  LOCALCODE_THINKING_CAP: ['auto', 'fixed'],
  LOCALCODE_VARIETY_CONTROL: ['true', 'false'],
  LOCALCODE_REFLEXION: ['1', '0'],
  _ABLATION_VSM_DISABLED: ['0', '1'],
}

/** `arms` in the order of turn `turn`: each is first once before one is first again. */
export const turnOrder = <T>(arms: T[], turn: number): T[] => [...arms.slice(turn % arms.length), ...arms.slice(0, turn % arms.length)]

/** The arms a command line names, or why it names none. */
export function armsOf(argv: string[], label: string): Arm[] | string {
  const said = argv.flatMap((a, i) => (a === '--arm' ? [argv[i + 1] ?? ''] : []))
  if (said.length === 0) return [{ label, settings: {} }]
  if (said.length === 1) return 'one --arm is no comparison: name two or more, or use --label'
  const arms: Arm[] = []
  for (const s of said) {
    const [name, rest = ''] = [s.slice(0, s.indexOf(':')), s.slice(s.indexOf(':') + 1)]
    if (!s.includes(':') || !name) return `--arm "${s}" is not <label>:<VARIABLE>=<value>`
    const settings: Record<string, string> = {}
    for (const pair of rest.split(',')) {
      const [key, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]
      if (!ARM_SETTINGS[key]?.includes(value)) return `--arm ${name}: ${pair || 'nothing'} is not one of ${Object.entries(ARM_SETTINGS).map(([k, v]) => `${k}=${v.join('|')}`).join(', ')}`
      settings[key] = value
    }
    arms.push({ label: name, settings })
  }
  return new Set(arms.map(a => a.label)).size < arms.length ? 'two arms have the same label' : arms
}

async function runReal(keep: Keep, opts: { only: string[] | null; attempts: number; arms: Arm[]; print: (s: string) => void }): Promise<string[]> {
  const { launchReasoningBudget, loadConfig } = await import('../../engine/config.js')
  const config = loadConfig()
  if (!config.model) return ['no model is configured (LOCALCODE_MODEL or a profile): a result nothing can be credited with is not made']
  const chosen = tasks().filter(t => !opts.only || opts.only.includes(t.name))
  const unknown = (opts.only ?? []).filter(n => !tasks().some(t => t.name === n))
  if (unknown.length) return [`no task by the name ${unknown.join(', ')}; there are ${tasks().map(t => t.name).join(', ')}`]
  const refused = await realRefusal(config.provider)
  if (refused) return [refused]
  // The reading the ledger's rows use: the descriptor's build, with where it was read.
  const { servingFromEnv } = await import('../../scripts/cynco-serving.mjs')
  const s = servingFromEnv({ said: config.model })
  const identity: Identity = { model: config.model, profile: s.profile, weightsFile: s.weightsFile, llamaBuild: s.llamaBuild, buildFrom: s.buildFrom }
  const { bootstrapProvider } = await import('../../engine/bootstrapProvider.js')
  const { provider, contextLength } = await bootstrapProvider(config)
  const execute = ablationExecutor({ ...config, contextLength }, provider)
  const runner = new AblationRunner({ casesDir: HERE, check: ablationCheck })
  // All the graders are sealed before the first run, also those of tasks that are not run.
  for (const task of tasks()) runner.addTestCase(task)
  const chosenTasks = (runner.testCases as PersonalTask[]).filter(t => chosen.some(c => c.name === t.name))
  const state = revision()
  const launch: Launch = { contextLength, temperature: config.temperature ?? null, reasoningBudget: launchReasoningBudget(config.runtime?.reasoningBudget) }
  // What an arm could set and the shell already has: it acts on every attempt, so it is in every row.
  const ambient = Object.fromEntries(Object.keys(ARM_SETTINGS).flatMap(k => (process.env[k] ? [[k, process.env[k]!]] : [])))
  // Whose model server this is decides what is known of its start: one this process started is cold for the first attempt.
  let start: 'cold' | 'warm' | null = config.provider === 'llama-cpp' ? 'cold' : null
  try {
    for (let attempt = 1; attempt <= opts.attempts; attempt++) {
      for (const [i, task] of chosenTasks.entries()) {
        const order = turnOrder(opts.arms, i + attempt - 1)
        for (const [place, arm] of order.entries()) {
          const { _ABLATION_VSM_DISABLED: ablated, ...vars } = arm.settings
          const before = Object.keys(vars).map(k => [k, process.env[k]] as const)
          const started = new Date()
          let m: AblationRunMetrics
          try {
            Object.assign(process.env, vars)
            m = await runner.attempt(task, ablated === '1' ? 'ungoverned' : 'governed', execute)
          } finally {
            for (const [k, v] of before) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
          }
          keep(rowOf(task, m, { candidate: arm.label, attempt, settings: { ...ambient, ...arm.settings }, launch, place: place + 1, state, started, identity, start, ...runner.assessmentOf(task) }))
          if (start) start = 'warm'
          opts.print(`${task.name} ${attempt}/${opts.attempts}${opts.arms.length > 1 ? ` ${arm.label}` : ''}: ${m.outcome} in ${Math.round(m.wallMs / 1000)} s${m.why.length ? ` (${m.why[0]})` : ''}`)
        }
      }
    }
  } finally {
    const pm = (globalThis as { __llamaProcessManager?: { stop(): Promise<void> } }).__llamaProcessManager
    if (pm) await pm.stop()
  }
  return []
}

export async function main(argv: string[], print: (s: string) => void = console.log): Promise<number> {
  const arg = (name: string) => { const i = argv.indexOf(name); return i === -1 ? null : argv[i + 1] ?? null }
  const out = arg('--out')
  const modes = ['--candidates', '--services', '--real'].filter(m => argv.includes(m))
  const attempts = Number(arg('--attempts') ?? '1')
  const arms = armsOf(argv, arg('--label') ?? 'current')
  if (typeof arms === 'string') { print(arms); return 2 }
  if (modes.length !== 1 || !Number.isInteger(attempts) || attempts < 1 || (modes[0] === '--real' && !out)) {
    print('usage: run.ts --candidates | --services | --real --out <file> [--only <task,task>] [--attempts <n>] [--label <text> | --arm <label>:<VAR>=<value> --arm ...]   (--out <file> also keeps the first two)')
    return 2
  }
  if (out) mkdirSync(dirname(resolve(out)), { recursive: true })
  // Written as each attempt ends, so a run that is stopped keeps what it has.
  const keep: Keep = (row) => { if (out) appendFileSync(out, `${JSON.stringify(row)}\n`) }
  const wrong = modes[0] === '--candidates' ? await runCandidates(keep)
    : modes[0] === '--services' ? await runServices(keep, print)
      : await runReal(keep, { only: arg('--only')?.split(',') ?? null, attempts, arms, print })
  for (const w of wrong) print(w)
  if (modes[0] === '--candidates' && wrong.length === 0) print(`every grader tells its candidates apart: ${Object.entries(CANDIDATES).map(([n, c]) => `${n} ${c.expected}`).join(', ')}, on ${tasks().length} tasks`)
  if (out) print(`attempts: ${out}`)
  return wrong.length ? 1 : 0
}

if ((import.meta as { main?: boolean }).main) process.exit(await main(process.argv.slice(2)))
