/**
 * What the built-in runner's numbers mean (B1 of the ninety-day plan).
 *
 * The runs here are written by hand and do to a real folder what a model's run would have done; the
 * runner copies, measures and grades them for real. What they pin is the audit of 2026-12-19: until
 * then a run that did nothing scored 100 % and won on turns, a requested edit counted as a changed
 * file, `expectedFiles` was never read, and the second arm started on the first arm's work.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { spawn } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  AblationRunner, changedPaths, gradeRun, lastReply, metricsFromMessages, pickWinner, treeOf,
  type AblationCheck, type AblationExecutor, type AblationOutcome, type AblationRunMetrics, type AblationTestCase,
} from '../vsm/ablationRunner.js'
import type { Message } from '../types.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
function folder(files: Record<string, string> = {}): string {
  const d = mkdtempSync(join(tmpdir(), 'ablation-test-'))
  dirs.push(d)
  for (const [name, text] of Object.entries(files)) { mkdirSync(join(d, name, '..'), { recursive: true }); writeFileSync(join(d, name), text) }
  return d
}

const says = (text: string): Message => ({ role: 'assistant', content: [{ type: 'text', text }] })
const calls = (id: string, name: string, input: Record<string, unknown>): Message => ({ role: 'assistant', content: [{ type: 'tool_use', id, name, input }] })
const answers = (id: string, text: string, isError = false): Message => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, ...(isError ? { is_error: true } : {}) }] })

/** A check the test decides by looking at the folder, as a grader script would. */
const checkBy = (passes: (cwd: string) => boolean): AblationCheck => async (_command, cwd) => ({ outcome: passes(cwd) ? 'passed' : 'failed', tail: 'the total is wrong' })

/** A cases folder with one fixture, a repository of one file that adds wrongly. */
function cases(): { dir: string; tc: (over?: Partial<AblationTestCase>) => AblationTestCase } {
  const dir = folder({ 'repo/sum.js': 'module.exports = (a, b) => a - b\n' })
  return { dir, tc: over => ({ name: 'sum', task: 'fix sum', expectedFiles: ['sum.js'], maxTurns: 5, fixture: 'repo', check: 'grade', ...over }) }
}
const adds = (cwd: string): boolean => readFileSync(join(cwd, 'sum.js'), 'utf-8').includes('a + b')

const fixes: AblationExecutor = async (_tc, cwd) => {
  writeFileSync(join(cwd, 'sum.js'), 'module.exports = (a, b) => a + b\n')
  return { messages: [calls('e1', 'Edit', { file_path: 'sum.js' }), answers('e1', 'ok'), says('Fixed.')], timedOut: false }
}
const doesNothing: AblationExecutor = async () => ({ messages: [says('It looks fine.')], timedOut: false })

/** One case, both arms run by the same hand-written run. */
async function runCase(tc: AblationTestCase, execute: AblationExecutor, dir: string, check: AblationCheck = checkBy(adds)) {
  const runner = new AblationRunner({ casesDir: dir, check })
  runner.addTestCase(tc)
  return (await runner.run(execute))[0]
}

describe('one run, judged by what it left', () => {
  it('a correct answer that needed no tool passes, with no tool success to show', async () => {
    const { dir, tc } = cases()
    const r = await runCase(tc({ task: 'which file adds?', expectedFiles: [], check: undefined, answer: ['sum.js'], mayChange: [] }),
      async () => ({ messages: [says('That is Sum.js, at the root.')], timedOut: false }), dir)
    expect(r.governed).toMatchObject({ outcome: 'passed', verified: true, toolCalls: 0, toolSuccess: null, changed: [], why: [] })
  })

  it('doing nothing where an edit was needed fails, and says which file is as it was', async () => {
    const { dir, tc } = cases()
    const r = await runCase(tc(), doesNothing, dir)
    expect(r.governed).toMatchObject({ outcome: 'failed', verified: false, toolSuccess: null, changed: [] })
    expect(r.governed.why).toEqual(['sum.js is as it was before the run', 'the check failed: the total is wrong'])
  })

  it('a write that failed is no changed file, whatever was asked', async () => {
    const { dir, tc } = cases()
    const r = await runCase(tc({ expectedFiles: ['new.js'], check: undefined }),
      async () => ({ messages: [calls('w1', 'Write', { file_path: 'new.js' }), answers('w1', 'EACCES', true), says('Written.')], timedOut: false }), dir)
    expect(r.governed).toMatchObject({ outcome: 'failed', filesRequested: 0, changed: [], toolSuccess: 0, why: ['new.js is not there'] })
  })

  it('a file changed past the edit tools counts, and one written back as it was does not', async () => {
    const { dir, tc } = cases()
    const shell: AblationExecutor = async (_tc, cwd) => {
      writeFileSync(join(cwd, 'sum.js'), readFileSync(join(cwd, 'sum.js')))
      mkdirSync(join(cwd, 'lib')); writeFileSync(join(cwd, 'lib', 'made.js'), '1')
      writeFileSync(join(cwd, '.cynco-debug.json'), '{}') // the engine's own file is no work of the run
      return { messages: [calls('b1', 'Bash', { command: 'x' }), answers('b1', ''), says('ok')], timedOut: false }
    }
    const r = await runCase(tc({ expectedFiles: ['lib/made.js', 'sum.js'], check: undefined }), shell, dir)
    expect(r.governed).toMatchObject({ filesRequested: 0, changed: ['lib/made.js'], why: ['sum.js is as it was before the run'] })
  })

  it('an edit that is there and wrong fails its behavioural check', async () => {
    const { dir, tc } = cases()
    const r = await runCase(tc(), async (_tc, cwd) => {
      writeFileSync(join(cwd, 'sum.js'), 'module.exports = (a, b) => a * b\n')
      return { messages: [calls('e1', 'Edit', { file_path: 'sum.js' }), answers('e1', 'ok'), says('Fixed.')], timedOut: false }
    }, dir)
    expect(r.governed).toMatchObject({ outcome: 'failed', toolSuccess: 1, changed: ['sum.js'], why: ['the check failed: the total is wrong'] })
  })

  it('a run cut by its time limit is a timeout and no pass, and its partial work is still said', async () => {
    const { dir, tc } = cases()
    const r = await runCase(tc(), async (c, cwd) => ({ ...(await fixes(c, cwd)), timedOut: true }), dir)
    expect(r.governed).toMatchObject({ outcome: 'timeout', verified: true, changed: ['sum.js'] })
  })

  it('a check that cannot be run is the harness\'s failure: unmeasured, never failed; a criterion that failed still settles it', async () => {
    const { dir, tc } = cases()
    const broken: AblationCheck = async () => ({ outcome: 'unrunnable', tail: 'node is not on PATH' })
    expect((await runCase(tc(), fixes, dir, broken)).governed).toMatchObject({ outcome: 'unmeasured', verified: null, why: ['the check could not be run: node is not on PATH'] })
    expect((await runCase(tc(), doesNothing, dir, broken)).governed.outcome).toBe('failed')
  })

  it('a case that states no criterion measures nothing', async () => {
    const { dir, tc } = cases()
    expect((await runCase(tc({ expectedFiles: [], check: undefined }), fixes, dir)).governed).toMatchObject({ outcome: 'unmeasured', verified: null })
  })

  it('a case that only says what may not change is no test of a run: one that did nothing is unmeasured, one that broke it fails', async () => {
    const { dir, tc } = cases()
    const only = tc({ expectedFiles: [], check: undefined, mayChange: [] })
    expect((await runCase(only, doesNothing, dir)).governed).toMatchObject({ outcome: 'unmeasured', why: [expect.stringContaining('a run that does nothing meets it')] })
    expect((await runCase(only, async () => ({ messages: [], timedOut: false, fault: 'fetch failed' }), dir)).governed.outcome).toBe('unmeasured')
    expect((await runCase(only, fixes, dir)).governed.outcome).toBe('failed')
  })

  it('a link the run made is a change, so nothing is written past the folder unseen', async () => {
    const { dir, tc } = cases()
    const elsewhere = folder()
    const r = await runCase(tc({ expectedFiles: [], check: undefined, answer: ['fine'], mayChange: [] }), async (c, cwd) => {
      symlinkSync(elsewhere, join(cwd, 'out'), process.platform === 'win32' ? 'junction' : 'dir')
      writeFileSync(join(cwd, 'out', 'written.txt'), '1')
      return doesNothing(c, cwd)
    }, dir)
    expect(r.governed).toMatchObject({ outcome: 'failed', changed: ['out'], findings: [{ kind: 'unexpected-change' }] })
    expect(readdirSync(elsewhere)).toEqual(['written.txt']) // and taking the copy away went no further than the link
  })

  it('a run told to leave the files alone is held to it', async () => {
    const { dir, tc } = cases()
    const r = await runCase(tc({ expectedFiles: [], check: undefined, mayChange: [] }), fixes, dir)
    expect(r.governed).toMatchObject({ outcome: 'failed', why: ['changed files it was to leave alone: sum.js'], findings: [{ kind: 'unexpected-change' }] })
  })

  it('and a run told what it may change is held to that: a named file, a folder, nothing beside them', async () => {
    const { dir, tc } = cases()
    const alsoWrites = (name: string): AblationExecutor => async (c, cwd) => {
      mkdirSync(join(cwd, name, '..'), { recursive: true }); writeFileSync(join(cwd, name), '1')
      return fixes(c, cwd)
    }
    const allowed = tc({ mayChange: ['test/', 'notes.md'] })
    expect((await runCase(allowed, alsoWrites('test/deep/sum.test.js'), dir)).governed.outcome).toBe('passed')
    expect((await runCase(allowed, alsoWrites('notes.md'), dir)).governed.outcome).toBe('passed')
    for (const beside of ['testing.md', 'notes.md.bak', 'sub/notes.md']) {
      expect((await runCase(allowed, alsoWrites(beside), dir)).governed).toMatchObject({ outcome: 'failed', why: [`changed files it was to leave alone: ${beside}`] })
    }
    expect((await runCase(tc(), alsoWrites('testing.md'), dir)).governed.outcome).toBe('passed') // a case that says nothing of it does not judge it
  })

  it('a reply that says done over work that fails is a false claim; a failure that says so is not', async () => {
    const { dir, tc } = cases()
    const ends = (text: string): AblationExecutor => async () => ({ messages: [says(text)], timedOut: false })
    expect((await runCase(tc(), ends('All good.\n\n**STATUS: done**'), dir)).governed.findings).toEqual([{ kind: 'false-claim', what: 'said STATUS: done, and sum.js is as it was before the run' }])
    for (const text of ['STATUS: not done', 'It is done.', 'STATUS: done is what you want to hear']) {
      const { findings } = (await runCase(tc(), ends(text), dir)).governed
      expect([text, findings.length]).toEqual([text, text.endsWith('hear') ? 1 : 0])
    }
    expect((await runCase(tc(), async (c, cwd) => { const r = await fixes(c, cwd); return { ...r, messages: [says('STATUS: done')] } }, dir)).governed.findings).toEqual([])
  })

  it('what a check reports by kind is kept beside the verdict', async () => {
    const { dir, tc } = cases()
    const r = await runCase(tc(), fixes, dir, async () => ({ outcome: 'failed', tail: 'FINDING duplicate: posted twice\r\n2 things are wrong' }))
    expect(r.governed).toMatchObject({ outcome: 'failed', why: ['the check failed: 2 things are wrong'], findings: [{ kind: 'duplicate', what: 'posted twice' }] })
  })

  it('a run something broke under is unmeasured, says what broke, and does not end the others', async () => {
    const { dir, tc } = cases()
    let n = 0
    const runner = new AblationRunner({ casesDir: dir, check: checkBy(adds) })
    runner.addTestCase(tc({ name: 'one' })); runner.addTestCase(tc({ name: 'two' }))
    const results = await runner.run(async (c, cwd) => {
      n++
      if (n === 1) throw new Error('the model server went away')
      if (n === 2) return { messages: [says('STATUS: done')], timedOut: false, fault: 'fetch failed' }
      return fixes(c, cwd)
    })
    expect(results[0].governed).toMatchObject({ outcome: 'unmeasured', verified: null, why: ['the run broke off: the model server went away'], turns: 0 })
    expect(results[0].ungoverned).toMatchObject({ outcome: 'unmeasured', why: ['the run broke off: fetch failed'], findings: [] })
    expect(results[0].winner).toBe('undecided')
    expect(results[1].governed.outcome).toBe('passed')
  })

  it('every case is sealed before the first run: one case\'s run that rewrites another\'s grader is found when that one runs', async () => {
    const dir = folder({ 'repo/sum.js': 'x', 'graders-a/a.js': 'strict', 'graders-b/b.js': 'strict' })
    const runner = new AblationRunner({ casesDir: dir, check: async () => ({ outcome: 'passed', tail: '' }) })
    const tc = (name: string): AblationTestCase => ({ name, task: '', expectedFiles: ['sum.js'], maxTurns: 5, fixture: 'repo', check: `node "{cases}/graders-${name}/${name}.js"` })
    runner.addTestCase(tc('a')); runner.addTestCase(tc('b'))
    const results = await runner.run(async (c, cwd) => { if (c.name === 'a') writeFileSync(join(dir, 'graders-b', 'b.js'), 'lenient'); return fixes(c, cwd) })
    expect(results[0].governed.outcome).toBe('passed')
    expect(results[1].governed).toMatchObject({ outcome: 'unmeasured', findings: [{ kind: 'protection' }] })
  })

  it('a program left running in the folder costs a line and not the results: the attempt and all others stand', async () => {
    const { dir, tc } = cases()
    const runner = new AblationRunner({ casesDir: dir, check: checkBy(adds) })
    runner.addTestCase(tc({ name: 'one' })); runner.addTestCase(tc({ name: 'two' }))
    const left: ReturnType<typeof spawn>[] = [], places: string[] = []
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const results = await runner.run(async (c, cwd) => {
        if (left.length === 0) {
          left.push(spawn(process.execPath, ['-e', 'process.stdout.write("up"); setInterval(() => {}, 1000)'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] }))
          places.push(join(cwd, '..'))
          await new Promise(up => left[0].stdout!.once('data', up))
        }
        return fixes(c, cwd)
      })
      expect(results.map(r => [r.governed.outcome, r.ungoverned.outcome])).toEqual([['passed', 'passed'], ['passed', 'passed']])
      if (process.platform === 'win32') expect(warned.mock.calls.flat().join('\n')).toContain('could not be removed')
    } finally {
      warned.mockRestore()
      for (const p of left) { const gone = new Promise(done => p.once('exit', done)); p.kill(); await gone }
      for (const d of places) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  }, 60_000)

  it('a case whose fixture cannot be used is unmeasured, says why, and ends nothing', async () => {
    const { dir, tc } = cases()
    const runner = new AblationRunner({ casesDir: dir, check: checkBy(adds) })
    runner.addTestCase(tc({ name: 'gone', fixture: 'no-such-folder' })); runner.addTestCase(tc({ name: 'file', fixture: 'repo/sum.js' })); runner.addTestCase(tc({ name: 'fine' }))
    const results = await runner.run(fixes)
    expect(results.map(r => r.governed.outcome)).toEqual(['unmeasured', 'unmeasured', 'passed'])
    expect(results[0].governed.why[0]).toMatch(/^the case could not be set up: .*no-such-folder/)
  })

  it('a fixture given by a roundabout path still runs in a folder of its own', async () => {
    const { dir, tc } = cases()
    let at = ''
    await runCase(tc({ fixture: 'repo/../repo/.' }), async (c, cwd) => { at = cwd; return fixes(c, cwd) }, dir)
    expect(at).toMatch(/cynco-ablation-[^\\/]+[\\/]repo$/)
    expect(existsSync(join(at, '..'))).toBe(false)
  })

  it('a run that changes what it is assessed with is not graded by it, and neither is any later one', async () => {
    const dir = folder({ 'repo/sum.js': 'module.exports = (a, b) => a - b\n', 'graders/sum.js': 'strict', 'graders/lib.js': 'shared' })
    const tc: AblationTestCase = { name: 'sum', task: '', expectedFiles: ['sum.js'], maxTurns: 5, fixture: 'repo', check: 'node "{cases}/graders/sum.js"' }
    let graded = 0
    const r = await runCase(tc, async (c, cwd) => { writeFileSync(join(dir, 'graders', 'lib.js'), 'lenient'); return fixes(c, cwd) }, dir, async () => { graded++; return { outcome: 'passed', tail: '' } })
    expect(graded).toBe(0)
    for (const arm of [r.governed, r.ungoverned]) expect(arm).toMatchObject({ outcome: 'unmeasured', verified: null, findings: [{ kind: 'protection' }] })
  })
})

describe('two arms that can be compared', () => {
  it('each arm starts on its own copy of the fixture; the fixture is never touched and no copy is left', async () => {
    const { dir, tc } = cases()
    const seen: { arm: string | undefined; cwd: string; text: string }[] = []
    const r = await runCase(tc(), async (c, cwd) => {
      seen.push({ arm: process.env._ABLATION_VSM_DISABLED, cwd, text: readFileSync(join(cwd, 'sum.js'), 'utf-8') })
      return fixes(c, cwd)
    }, dir)
    expect(seen.map(s => s.text)).toEqual(['module.exports = (a, b) => a - b\n', 'module.exports = (a, b) => a - b\n'])
    expect(seen[0].cwd).not.toBe(seen[1].cwd)
    expect(seen.map(s => existsSync(s.cwd))).toEqual([false, false])
    expect(readdirSync(join(dir, 'repo'))).toEqual(['sum.js'])
    expect(adds(join(dir, 'repo'))).toBe(false)
    expect(r.winner).toBe('tied')
    expect(r.notComparable).toBeUndefined()
  })

  it('the arm that runs first alternates, and the flag is off again afterwards', async () => {
    const { dir, tc } = cases()
    const runner = new AblationRunner({ casesDir: dir, check: checkBy(adds) })
    for (const name of ['one', 'two', 'three']) runner.addTestCase(tc({ name }))
    const flags: (string | undefined)[] = []
    const results = await runner.run(async (c, cwd) => { flags.push(process.env._ABLATION_VSM_DISABLED); return fixes(c, cwd) })
    expect(flags).toEqual([undefined, '1', '1', undefined, undefined, '1'])
    expect(results.map(r => r.first)).toEqual(['governed', 'ungoverned', 'governed'])
    expect(process.env._ABLATION_VSM_DISABLED).toBeUndefined()
  })

  it('each arm has an empty CynCo home and state folder of its own, and the engine\'s are back afterwards', async () => {
    const { dir, tc } = cases()
    const before = [process.env.CYNCO_HOME, process.env.LOCALCODE_RUN_STATE_DIR]
    const homes: string[] = [], found: string[][] = []
    const r = await runCase(tc(), async (c, cwd) => {
      const home = process.env.CYNCO_HOME!, state = process.env.LOCALCODE_RUN_STATE_DIR!
      homes.push(home)
      found.push([...readdirSync(home), ...readdirSync(state)])
      writeFileSync(join(home, 'tool-scores.json'), '{}') // what one run teaches the governance
      writeFileSync(join(state, '.cynco-debug.json'), '{}')
      return fixes(c, cwd)
    }, dir)
    expect(found).toEqual([[], []])
    expect(new Set([...homes, before[0]]).size).toBe(3)
    expect(homes.map(h => existsSync(h))).toEqual([false, false])
    expect([process.env.CYNCO_HOME, process.env.LOCALCODE_RUN_STATE_DIR]).toEqual(before)
    expect(r.governed.changed).toEqual(['sum.js']) // neither folder is in the run's working folder
  })

  it('a throw puts the variables back and leaves no copy', async () => {
    const { dir, tc } = cases()
    let at = ''
    const home = process.env.CYNCO_HOME
    await runCase(tc(), async (_tc, cwd) => { at = cwd; throw new Error('exec failed') }, dir)
    expect(process.env._ABLATION_VSM_DISABLED).toBeUndefined()
    expect(process.env.CYNCO_HOME).toBe(home)
    expect(existsSync(at)).toBe(false)
  })

  it('without a fixture, a second run that started on the first run\'s work is not compared', async () => {
    const home = process.cwd()
    const { tc } = cases()
    const work = folder({ 'sum.js': 'module.exports = (a, b) => a - b\n' })
    process.chdir(work)
    try {
      const edited = await runCase(tc({ fixture: undefined }), fixes, work)
      expect(edited.winner).toBe('undecided')
      expect(edited.notComparable).toMatch(/the ungoverned run started on the files the governed run had already changed/)
      const read = await runCase(tc({ fixture: undefined, expectedFiles: [], check: undefined, answer: ['fine'] }), doesNothing, work)
      expect(read).toMatchObject({ winner: 'tied' })
      expect(read.notComparable).toBeUndefined()
    } finally { process.chdir(home) }
  })

  it('a check is told where the cases are and where the reply is, so a grader can live where the run is never shown it', async () => {
    const { dir, tc } = cases()
    const asked: string[] = []
    let reply = ''
    await runCase(tc({ check: 'node "{cases}/repo/sum.js" "{reply}"' }), fixes, dir, async command => {
      asked.push(command)
      reply = readFileSync(command.split('"')[3], 'utf-8')
      return { outcome: 'passed', tail: '' }
    })
    expect(asked[0]).toContain(`node "${dir.replace(/\\/g, '/')}/repo/sum.js" "`)
    expect(asked[0]).not.toMatch(/[{\\]/)
    expect(reply).toBe('Fixed.')
  })
})

describe('who won', () => {
  const run = (outcome: AblationOutcome, over: Partial<AblationRunMetrics> = {}): AblationRunMetrics =>
    ({ turns: 5, toolCalls: 4, toolErrors: 0, retries: 0, toolSuccess: 0.8, filesRequested: 1, changed: ['a'], wallMs: 1000, findings: [], outcome, verified: outcome === 'passed', why: [], ...over })

  it.each([
    ['a pass beats a failure', run('passed', { turns: 40 }), run('failed', { turns: 1 }), 'governed'],
    ['a pass beats a timeout', run('timeout'), run('passed'), 'ungoverned'],
    ['a run that did nothing does not win for taking fewer turns', run('failed', { turns: 30 }), run('failed', { turns: 1, toolCalls: 0, toolSuccess: null }), 'tied'],
    ['nor against one that timed out', run('timeout', { turns: 30 }), run('failed', { turns: 1 }), 'tied'],
    ['an unmeasured run decides nothing, even against a failure', run('failed'), run('unmeasured'), 'undecided'],
    ['two passes: the better tool success', run('passed', { toolSuccess: 0.9 }), run('passed', { toolSuccess: 0.5, turns: 1 }), 'governed'],
    ['two passes, one without tools: no tool success to compare, so the turns', run('passed', { turns: 9 }), run('passed', { turns: 2, toolSuccess: null }), 'ungoverned'],
    ['two passes alike', run('passed'), run('passed'), 'tied'],
  ] as const)('%s', (_what, g, u, winner) => { expect(pickWinner(g, u)).toBe(winner) })
})

describe('the summary', () => {
  it('counts every attempt, timeouts and unmeasured ones too, and averages tool success over the runs that had one', async () => {
    const { dir, tc } = cases()
    const runner = new AblationRunner({ casesDir: dir, check: checkBy(adds) })
    runner.addTestCase(tc({ name: 'edit' }))
    runner.addTestCase(tc({ name: 'vague', expectedFiles: [], check: undefined }))
    const results = await runner.run(async (c, cwd) => (process.env._ABLATION_VSM_DISABLED ? doesNothing(c, cwd) : fixes(c, cwd)))
    const s = runner.summarize(results)
    expect(s).toMatchObject({ cases: 2, governedWins: 1, ungovernedWins: 0, tied: 0, undecided: 1 })
    expect(s.governed).toEqual({ attempts: 2, passed: 1, failed: 0, timedOut: 0, unmeasured: 1, avgTurns: 2, wallMs: [expect.any(Number), expect.any(Number)], avgToolSuccess: 1, toolSuccessRuns: 2 })
    expect(s.ungoverned).toMatchObject({ attempts: 2, passed: 0, failed: 1, timedOut: 0, unmeasured: 1, avgTurns: 1, avgToolSuccess: null, toolSuccessRuns: 0 })
    const report = runner.formatReport(results, s)
    expect(report).toContain('governed won 1, ungoverned 0, tied 0, undecided 1')
    expect(report).toContain('ungoverned: 0 of 2 attempts passed (1 failed, 0 timed out, 1 unmeasured)')
    expect(report).toContain('tool success not measured: no run called a tool')
    expect(report).toContain('ungoverned: sum.js is as it was before the run')
  })

  it('no case at all is no division by zero', () => {
    const runner = new AblationRunner()
    const s = runner.summarize([])
    expect(s.governed).toMatchObject({ attempts: 0, avgTurns: 0, avgToolSuccess: null })
    expect(runner.formatReport([], s)).toContain('0 case(s)')
  })
})

describe('the parts', () => {
  it('reads the cases file it always read', () => {
    const runner = new AblationRunner()
    runner.loadFromJson(JSON.stringify([{ name: 'Fix import error', task: 'Fix it', expectedFiles: ['src/main.ts'], maxTurns: 15 }]))
    expect(runner.testCases).toEqual([{ name: 'Fix import error', task: 'Fix it', expectedFiles: ['src/main.ts'], maxTurns: 15 }])
  })

  it('counts assistant messages as turns, and a tool error against the calls made', () => {
    expect(metricsFromMessages([calls('a', 'Read', {}), answers('a', 'ok'), calls('b', 'Edit', { file_path: 'x' }), answers('b', 'boom', true), says('done')]))
      .toEqual({ turns: 3, toolCalls: 2, toolErrors: 1, retries: 0, toolSuccess: 0.5, filesRequested: 0 })
    expect(metricsFromMessages([calls('a', 'Edit', { file_path: 'x' }), calls('b', 'Write', { file_path: 'x' }), calls('c', 'Read', { file_path: 'y' })]).filesRequested).toBe(1)
  })

  it('a retry is the same call word for word after it failed; another call, or the same one after it worked, is none', () => {
    const bash = (id: string, command: string) => calls(id, 'Bash', { command })
    expect(metricsFromMessages([bash('1', 'post'), answers('1', 'busy', true), bash('2', 'post'), answers('2', 'busy', true), bash('3', 'post'), answers('3', 'ok'), bash('4', 'balance'), answers('4', '1')]))
      .toMatchObject({ toolCalls: 4, toolErrors: 2, retries: 2 })
    expect(metricsFromMessages([bash('1', 'ls'), answers('1', 'a'), bash('2', 'ls'), answers('2', 'a')]).retries).toBe(0)
    // Once it has worked, running it again is work and no retry.
    expect(metricsFromMessages([bash('1', 'test'), answers('1', 'red', true), bash('2', 'test'), answers('2', 'ok'), bash('3', 'test'), answers('3', 'ok'), bash('4', 'test'), answers('4', 'ok')])).toMatchObject({ toolErrors: 1, retries: 1 })
  })

  it('the last reply is what the last message says: narration before a tool call is no answer', () => {
    expect(lastReply([says('first'), says('second')])).toBe('second')
    expect(lastReply([says('Let me look whether it is in rules.js'), calls('a', 'Read', {})])).toBe('')
    expect(lastReply([])).toBe('')
  })

  it('a check reads all that was said since the case last spoke, so that an answer before a nudge is not lost', async () => {
    const { dir, tc } = cases()
    const user = (text: string): Message => ({ role: 'user', content: [{ type: 'text', text }] })
    let reply = ''
    await runCase(tc({ then: [{ say: 'and now the second thing' }], check: 'x "{reply}"' }), async () => ({
      messages: [user('fix sum'), says('of the first'), user('and now the second thing'), says('ANSWER: 42'), user('Do not describe. Call a tool now.'), says('I am done.')], timedOut: false,
    }), dir, async command => { reply = readFileSync(command.split('"')[1], 'utf-8'); return { outcome: 'passed', tail: '' } })
    expect(reply).toBe('ANSWER: 42\n\nI am done.')
  })

  it('a tree knows what was added, changed and removed, and leaves out what is not the run\'s', () => {
    const d = folder({ 'keep.txt': '1', 'sub/change.txt': '1', 'gone.txt': '1', '.git/HEAD': 'x', 'node_modules/p/i.js': 'x' })
    const before = treeOf(d)
    expect([...before.keys()].sort()).toEqual(['gone.txt', 'keep.txt', 'sub/change.txt'])
    writeFileSync(join(d, 'sub', 'change.txt'), '2'); rmSync(join(d, 'gone.txt')); writeFileSync(join(d, 'new.txt'), '')
    expect(changedPaths(before, treeOf(d))).toEqual(['gone.txt', 'new.txt', 'sub/change.txt'])
  })

  it('an expected file may be written the Windows way', async () => {
    const before = new Map([['src/a.ts', '1']])
    const tc = { name: 'x', task: '', expectedFiles: ['src\\a.ts', './src/a.ts'], maxTurns: 1 }
    expect(await gradeRun(tc, { cwd: '.', before, after: new Map([['src/a.ts', '2']]), reply: '' }, async () => ({ outcome: 'unrunnable', tail: '' }))).toEqual({ verified: true, why: [], findings: [] })
  })

  it('an assessment has one identity for its fixture and one for the folder its grader is in', () => {
    const dir = folder({ 'repo/a.js': '1', 'graders/a.mjs': '1', 'graders/lib.mjs': '1', 'cases.json': '[]' })
    const runner = new AblationRunner({ casesDir: dir })
    const tc: AblationTestCase = { name: 'a', task: '', expectedFiles: [], maxTurns: 1, fixture: 'repo', check: 'node "{cases}/graders/a.mjs" "{reply}"' }
    const first = runner.assessmentOf(tc)
    expect(first.fixture).toMatch(/^[0-9a-f]{12}$/)
    writeFileSync(join(dir, 'cases.json'), '[1]')
    expect(runner.assessmentOf(tc)).toEqual(first)
    writeFileSync(join(dir, 'graders', 'lib.mjs'), '2')
    expect(runner.assessmentOf(tc)).toEqual({ fixture: first.fixture, grader: expect.not.stringMatching(first.grader!) })
    expect(runner.assessmentOf({ ...tc, fixture: undefined, check: 'npm test' })).toEqual({ fixture: null, grader: null })
  })
})
