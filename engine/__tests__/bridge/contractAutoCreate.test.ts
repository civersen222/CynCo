// P4.2: contract origination — intent-classified auto-create (with stale-
// complete rollover, STATE doc Phase 4(a)) and harness-supplied contracts.
// Pure unit tests against an injected ContractState (no loop spin-up).
import { afterAll, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { ContractState } from '../../tools/contract.js'
import {
  applyHarnessContract,
  harnessContractCommandError,
  harnessGatePaths,
  withheldGatePaths,
  sealedGatePaths,
  maybeAutoCreateContract,
  isHarnessOwnFile,
  HARNESS_ROOT,
  markerCheckGateAssertions,
  MARKER_CHECK_GATE_TEXT,
  contentExemptGatePaths,
  ANSWER_ASSERTIONS,
  closeAnswerAssertions,
  isAnswerContract,
} from '../../bridge/contractAutoCreate.js'

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 })
})

/** A workspace containing exactly `files` — the repository the assertions are about. */
function workspace(...files: string[]): string {
  const d = mkdtempSync(join(tmpdir(), 'cynco-contract-'))
  dirs.push(d)
  for (const f of files) {
    mkdirSync(dirname(join(d, f)), { recursive: true })
    writeFileSync(join(d, f), '# content\n', 'utf-8')
  }
  return d
}

describe('maybeAutoCreateContract (P4.2)', () => {
  it('edit message → file-modified assertion + commit assertion', () => {
    const c = new ContractState()
    const cwd = workspace('engine/parser.ts')
    expect(maybeAutoCreateContract('fix the parser in engine/parser.ts', cwd, c)).toBe(true)
    const snap = c.snapshot()
    expect(snap.active).toBe(true)
    expect(snap.assertions.map(a => a.text)).toEqual([
      'File engine/parser.ts was modified (git diff shows changes)',
      'Changes committed to git',
    ])
  })

  it('create-file message → file-exists assertion', () => {
    const c = new ContractState()
    expect(maybeAutoCreateContract('create a new file utils/helper.ts with helpers', workspace(), c)).toBe(true)
    expect(c.snapshot().assertions[0].text).toBe('File utils/helper.ts exists after changes')
  })

  it('analysis message → answer assertions', () => {
    const c = new ContractState()
    expect(maybeAutoCreateContract('explain how the streaming translator works', workspace(), c)).toBe(true)
    expect(c.snapshot().assertions.map(a => a.text)).toEqual([
      'Analysis or answer was provided to the user',
      'Response directly addresses what the user asked',
    ])
  })

  it('run message → execution assertions', () => {
    const c = new ContractState()
    expect(maybeAutoCreateContract('run the full suite now please', workspace(), c)).toBe(true)
    expect(c.snapshot().assertions.map(a => a.text)).toEqual([
      'Command was executed',
      'Output or result was reported to the user',
    ])
  })

  it('general message → single default assertion', () => {
    const c = new ContractState()
    expect(maybeAutoCreateContract('hello there my good friend', workspace(), c)).toBe(true)
    expect(c.snapshot().assertions.map(a => a.text)).toEqual([
      'Task was completed — user request fully addressed',
    ])
  })

  it('short message (≤15 chars) → no contract', () => {
    const c = new ContractState()
    expect(maybeAutoCreateContract('fix bug', workspace(), c)).toBe(false)
    expect(c.snapshot().active).toBe(false)
  })

  it('INCOMPLETE active contract is kept (live task / follow-up)', () => {
    const c = new ContractState()
    c.create('original task', 'brief', ['still pending'])
    expect(maybeAutoCreateContract('also update the readme documentation', workspace(), c)).toBe(false)
    expect(c.snapshot().title).toBe('original task')
  })

  it('COMPLETE active contract is replaced (P4.2 rollover — taskError must measure the current task)', () => {
    const c = new ContractState()
    c.create('finished task', 'brief', ['done'])
    c.assertPass(0)
    expect(c.isComplete()).toBe(true)
    expect(maybeAutoCreateContract('explain how the streaming translator works', workspace(), c)).toBe(true)
    expect(c.snapshot().title).toBe('explain how the streaming translator works')
    expect(c.snapshot().assertions.every(a => a.status === 'pending')).toBe(true)
  })
})

/**
 * The generator used to mine every filename-shaped token out of the message and
 * assert on it unchecked. Now that ContractAssertPass answers these against the
 * repository, a token that names no real file becomes an assertion nothing can
 * ever satisfy — the task can never be closed honestly, and the run is scored as
 * incomplete work that was in fact done.
 *
 * The live case: a correction message said "gilded/grip.py" throughout and
 * "grip.py" once in passing. The generator produced an assertion for a
 * root-level grip.py that has never existed, and the model burned its remaining
 * turns arguing with it.
 */
describe('assertions are grounded in the workspace at creation time', () => {
  it('a bare filename that names no real file is not asserted on', () => {
    const c = new ContractState()
    const cwd = workspace('gilded/grip.py')
    maybeAutoCreateContract(
      'fix the disloyalty rule in gilded/grip.py — note grip.py duplicates it',
      cwd,
      c,
    )
    expect(c.snapshot().assertions.map(a => a.text)).toEqual([
      'File gilded/grip.py was modified (git diff shows changes)',
      'Changes committed to git',
    ])
  })

  it('a missing path is asserted on only when the message asks for it to be created', () => {
    const c = new ContractState()
    maybeAutoCreateContract('write a new file gilded/ledger.py for the books', workspace(), c)
    expect(c.snapshot().assertions[0].text).toBe('File gilded/ledger.py exists after changes')
  })

  it('an existing path takes the modified assertion even in a create-flavoured message', () => {
    const c = new ContractState()
    const cwd = workspace('gilded/grip.py')
    maybeAutoCreateContract('write the missing branch into gilded/grip.py', cwd, c)
    expect(c.snapshot().assertions[0].text)
      .toBe('File gilded/grip.py was modified (git diff shows changes)')
  })

  /**
   * The create-intent used to be a flag over the whole message: if the word
   * "write" or "create" appeared anywhere, every filename-shaped token naming
   * nothing on disk became "File X exists after changes". Every TDD instruction
   * contains "write the test first", so on the live L2b run a correction message
   * about `gilded/grip.py` — which mentions the bare basename `grip.py` a dozen
   * times in prose — produced an assertion that a root-level `grip.py` would
   * exist. The model burned four turns proving to itself that no such file was
   * ever meant to exist, then tried to close the assertion with the wrong path.
   *
   * The verb has to be attached to the filename, not loose in the paragraph.
   */
  it('a create verb elsewhere in the message does not conjure an unrelated file', () => {
    const c = new ContractState()
    const cwd = workspace('gilded/grip.py')
    maybeAutoCreateContract(
      'Fix the disloyalty rule in gilded/grip.py. For each item: write the test FIRST, '
      + 'run it, confirm it fails. Do not solve this by copying the rule into grip.py.',
      cwd,
      c,
    )
    expect(c.snapshot().assertions.map(a => a.text)).toEqual([
      'File gilded/grip.py was modified (git diff shows changes)',
      'Changes committed to git',
    ])
  })

  /**
   * Watched live on L2f. The brief's first task was "Delete `realm_eb29375.py`
   * from the repo root" — a scratch file the previous run had left behind. The
   * generator saw a change verb in the sentence and asserted "File
   * realm_eb29375.py was modified (git diff shows changes)". The file was
   * untracked, so no git diff could ever show a change to it, and once deleted it
   * did not exist at all: an unsatisfiable assertion attached to the one
   * instruction CynCo carried out correctly within seconds. It read the assertion
   * and rationalised — "this means the file should be deleted (modification
   * includes deletion)" — which happens to be right here and would be wrong in
   * general.
   *
   * The intent is absence, so the assertion has to be about absence.
   */
  it('asking for a file to be deleted asserts its absence, not a diff', () => {
    const c = new ContractState()
    const cwd = workspace('realm_eb29375.py')
    maybeAutoCreateContract('Delete `realm_eb29375.py` from the repo root.', cwd, c)
    expect(c.snapshot().assertions[0].text).toBe('File realm_eb29375.py no longer exists after changes')
  })

  it('recognizes the plain unquoted form', () => {
    const c = new ContractState()
    const cwd = workspace('scratch.py')
    maybeAutoCreateContract('remove scratch.py, it should never have been committed', cwd, c)
    expect(c.snapshot().assertions[0].text).toBe('File scratch.py no longer exists after changes')
  })

  /**
   * The distinction that makes this safe: a delete verb whose object is something
   * INSIDE the file is a mandate to edit the file, not to remove it. Both phrasings
   * put "delete" and a path in one sentence, so sentence scope cannot separate
   * them — adjacency can.
   */
  it('deleting something INSIDE a file is still a modify mandate', () => {
    const c = new ContractState()
    const cwd = workspace('gilded/grip.py')
    maybeAutoCreateContract('delete the fallback branch in gilded/grip.py', cwd, c)
    expect(c.snapshot().assertions[0].text).toBe('File gilded/grip.py was modified (git diff shows changes)')
  })

  it('and so is stripping the unused imports out of one', () => {
    const c = new ContractState()
    const cwd = workspace('gilded/grip.py')
    maybeAutoCreateContract('gilded/grip.py — remove the unused imports at the top', cwd, c)
    expect(c.snapshot().assertions[0].text).toBe('File gilded/grip.py was modified (git diff shows changes)')
  })

  it('does not conjure an absence assertion for a file that is already gone', () => {
    // Nothing to ask for: the workspace does not have it, and "delete X" is not a
    // request to bring X into existence either.
    const c = new ContractState()
    maybeAutoCreateContract('delete stale_scratch.py from the root', workspace(), c)
    expect(c.snapshot().assertions.map(a => a.text)).toEqual([
      'Code was modified to address the task',
      'Changes committed to git',
    ])
  })

  it('the create verb still counts when it is attached to the filename', () => {
    const c = new ContractState()
    maybeAutoCreateContract(
      'Read the whole brief before you start. Then create gilded/ledger.py for the books.',
      workspace(),
      c,
    )
    expect(c.snapshot().assertions[0].text).toBe('File gilded/ledger.py exists after changes')
  })

  /**
   * The existing-file branch had no verb check at all: any real path named
   * anywhere in the message became "was modified". A fix-list that PRAISED CynCo
   * for reverting an edit to gilded/society/realm.py therefore asserted that
   * realm.py must be modified, and on the live L2d run the model spent turns
   * insisting "The contract says realm.py should be modified... but realm.py has
   * no changes" while trying to reconcile a mandate to edit a file it had been
   * commended for leaving alone. Mentioning a file is not asking for it.
   */
  it('a file mentioned only in praise is not asserted on', () => {
    const c = new ContractState()
    const cwd = workspace('gilded/grip.py', 'gilded/society/realm.py')
    maybeAutoCreateContract(
      'DELETE the fallback branch in gilded/grip.py. At 21:14 you flipped an opinion '
      + 'key in gilded/society/realm.py, then reverted it unprompted; nice catch.',
      cwd,
      c,
    )
    expect(c.snapshot().assertions.map(a => a.text)).toEqual([
      'File gilded/grip.py was modified (git diff shows changes)',
      'Changes committed to git',
    ])
  })

  it('a file the message says to leave alone is not asserted on', () => {
    const c = new ContractState()
    const cwd = workspace('gilded/grip.py', 'gilded/market.py')
    maybeAutoCreateContract(
      'Refactor gilded/grip.py. Leave gilded/market.py exactly as it is.',
      cwd,
      c,
    )
    expect(c.snapshot().assertions.map(a => a.text)).toEqual([
      'File gilded/grip.py was modified (git diff shows changes)',
      'Changes committed to git',
    ])
  })

  it('when every mined path is prose, falls back to the generic assertion', () => {
    const c = new ContractState()
    maybeAutoCreateContract('fix whatever is wrong in nowhere/absent.py today', workspace(), c)
    expect(c.snapshot().assertions.map(a => a.text)).toEqual([
      'Code was modified to address the task',
      'Changes committed to git',
    ])
  })
})

/**
 * The commit assertion used to be appended to every edit task unconditionally,
 * including tasks that said in as many words not to commit. That puts the model
 * between the user's instruction and the engine's contract, and the engine wins:
 * on the live L2 run the model committed against an explicit order and then
 * cited its own forbidden commit as the evidence that the contract was met.
 *
 * The engine does not get to overrule the user about what the task is.
 */
describe('the commit assertion respects a do-not-commit instruction', () => {
  const texts = [
    'fix the rule in gilded/grip.py. Do not commit.',
    "fix the rule in gilded/grip.py — don't commit, I'll do that",
    'fix the rule in gilded/grip.py without committing anything',
  ]

  for (const text of texts) {
    it(`no commit assertion for: ${text.slice(-28)}`, () => {
      const c = new ContractState()
      maybeAutoCreateContract(text, workspace('gilded/grip.py'), c)
      expect(c.snapshot().assertions.map(a => a.text)).toEqual([
        'File gilded/grip.py was modified (git diff shows changes)',
      ])
    })
  }

  it('an ordinary edit task still asserts the commit', () => {
    const c = new ContractState()
    maybeAutoCreateContract('fix the rule in gilded/grip.py please', workspace('gilded/grip.py'), c)
    expect(c.snapshot().assertions.map(a => a.text)).toContain('Changes committed to git')
  })
})

/**
 * What a message forbids is not what it asks for (F341). The verb lists were read over the whole message, so "Do not
 * change any file" held "change" and became "Code was modified to address the task" and "Changes committed to git":
 * the contract ordered what the person had ruled out, and the nudges held the model to it. Seen in the pilot of
 * 2026-12-20 (docs/decisions/2026-12-19-thinking-cap-comparison.md), where all six failures were on such messages.
 *
 * The rule is narrow on purpose. Its first form took every ban out of the message with what followed it, and an
 * independent reader showed it losing work that had been ordered; the messages below marked "as before" are theirs.
 */
describe('a ban is not an order (F341)', () => {
  const FILES = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'README.md', 'build.py']
  const made = (text: string) => {
    const c = new ContractState()
    maybeAutoCreateContract(text, workspace(...FILES), c)
    return c.snapshot().assertions.map(a => a.text)
  }
  const modified = (f: string) => `File ${f} was modified (git diff shows changes)`
  const COMMITTED = 'Changes committed to git'
  const CHANGE = ['Code was modified to address the task', COMMITTED]
  const A = [modified('src/a.ts'), COMMITTED]
  const ANSWER = [...ANSWER_ASSERTIONS]
  const GENERAL = ['Task was completed — user request fully addressed']
  const RUN = ['Command was executed', 'Output or result was reported to the user']

  const cases: Record<string, [string, string[]][]> = {
    'a question that forbids every change asks for an answer': [
      ['In this repository, which function decides whether an order ships for free? Do not change any file. End your reply with one line: ANSWER: <function>, <path>', ANSWER],
      ['The doors open at 18:30. Now read guests.csv and tell me how many guests said yes. Write no file yet.', ANSWER],
      ['And how many tables do we need, with at most four people at one? Write no file yet.', ANSWER],
      ["For each of these statements, find out what the notes hold. Don't edit, add or move any file.", ANSWER],
      ["Where is parseDuration defined? Don't change anything or write any files.", ANSWER],
      ['Where is parseDuration defined? Do not edit files or run commands.', ANSWER],
      ["Don't change anything and tell me what src/a.ts does", ANSWER],
      ['Which file defines parseDuration? Never run anything here.', ANSWER],
      ['Where is the limit set? You must not modify the code.', ANSWER],
      ['Where is the limit set? You should not change files.', ANSWER],
      ['Where is the limit set? You may not change the files.', ANSWER],
      ['Where is the limit set? Change nothing.', ANSWER],
      ['Find the slow call, without changing any code', ANSWER],
      ["Where is the limit set? I don't want you to change anything.", ANSWER],
      ['Where is the limit set? Do not make any change.', ANSWER],
      ['Where is the limit set? Do not commit or change anything.', ANSWER],
    ],
    'a ban on every change beside a run, or beside no question, demands no change either': [
      ['Run the suite once. Do not change anything.', RUN],
      ['Give me your view of the design. Do not change the code.', GENERAL],
    ],
    'a file that is to be left alone is not asked for, the one beside it is': [
      ['Fix the rounding in src/a.ts. Do not change src/b.ts.', A],
      ['Fix the rounding in src/a.ts, without changing src/b.ts or its tests.', A],
      ["Don't edit src/b.ts but fix the rounding in src/a.ts.", A],
      ['Do not change src/b.ts and do not add a file. Fix the rounding in src/a.ts.', A],
      ['Do not touch src/b.ts and fix src/a.ts', A],
      ['Fix src/a.ts but do not change src/b.ts, src/c.ts or README.md.', A],
      ["Fix src/a.ts, don't touch build.py.", A],
      ['Fix src/a.ts. Do not delete src/b.ts.', A],
      ['Fix src/a.ts. Do not create notes.md.', A],
      ['Do not change src/b.ts\nRewrite src/a.ts', A],
      ['Do not change src/b.ts\nIn src/a.ts fix the rounding', A],
      ['Do not change src/b.ts but src/a.ts needs the fix', A],
    ],
    'work that is ordered stays ordered, as before': [
      ['Do not just describe the bug: fix src/a.ts.', A],
      ['Do not hesitate to change src/a.ts.', A],
      ['Never mind the tests, fix src/a.ts.', A],
      ["Don't refactor, fix the bug in src/a.ts.", A],
      ['Do not change anything else. Fix src/a.ts.', A],
      ['Fix src/a.ts but do not commit src/a.ts yet.', [modified('src/a.ts')]],
      ['Fix src/a.ts. Do not run anything.', A],
      ['Add no-cache headers to the responses in src/a.ts.', A],
      ['Remove no longer used imports in src/a.ts.', A],
      ['Fix no. 3 of the review in src/a.ts.', CHANGE],
      ['src/a.ts should not add a trailing newline. Please correct that.', A],
      ['Fix the rounding. Do not change any file other than src/a.ts.', A],
      ['Make the tests pass. Do not edit any file, except src/a.ts.', A],
      ['Make the tests pass. Do not edit any file except src/a.ts.', A],
      ['The build no longer works, sort it out.', CHANGE],
      ['Is the lookup slow? Then speed it up.', GENERAL],
      ['Make the failing check pass. Do not edit the tests.', CHANGE],
      ["Can you make the search faster? Don't change its API.", CHANGE],
      ['Make the search faster. Do not change any files in vendor.', CHANGE],
      ['Make the search faster. Do not change anything outside src.', CHANGE],
    ],
  }
  for (const [what, list] of Object.entries(cases)) {
    describe(what, () => {
      for (const [text, expected] of list) it(text, () => expect(made(text)).toEqual(expected))
    })
  }

  it('a long message of nothing but bans is read in no time', () => {
    const from = performance.now()
    for (const piece of ['do not change any file or ', 'do not add, ', 'without ', 'write no ', 'do not edit a.ts, ']) made(piece.repeat(5000))
    expect(performance.now() - from).toBeLessThan(2000)
  })
})

describe('applyHarnessContract (P4.2)', () => {
  it('valid spec → contract created verbatim', () => {
    const c = new ContractState()
    const ok = applyHarnessContract(
      { title: 'Mission: m1', brief: 'the brief', assertions: ['Verification command exits 0: exit 0'] },
      c,
    )
    expect(ok).toBe(true)
    const snap = c.snapshot()
    expect(snap.title).toBe('Mission: m1')
    expect(snap.brief).toBe('the brief')
    expect(snap.assertions.map(a => a.text)).toEqual(['Verification command exits 0: exit 0'])
  })

  it('empty assertions → rejected, no contract', () => {
    const c = new ContractState()
    expect(applyHarnessContract({ title: 't', assertions: [] }, c)).toBe(false)
    expect(c.snapshot().active).toBe(false)
  })

  it('missing title or undefined spec → rejected', () => {
    const c = new ContractState()
    expect(applyHarnessContract({ title: '', assertions: ['a'] }, c)).toBe(false)
    expect(applyHarnessContract(undefined, c)).toBe(false)
    expect(c.snapshot().active).toBe(false)
  })

  /**
   * The Gilded L4.1d contract carried
   * `Verification command exits 0: python C:/tmp/bite41d.py  (every mutation ...)`.
   * The trailing parenthetical was prose I wrote to explain the check; PowerShell
   * read it as a call to a command named `every`, so the assertion could not pass
   * however well the work was done. The agent spent ~60 turns on it and finally
   * put an `every` stub on PATH. A contract the agent cannot satisfy by working
   * must not be accepted in the first place.
   */
  const L41D = 'Verification command exits 0: python C:/tmp/bite41d.py  (every mutation in the L4.1 set turns the shipped test suite red)'

  it('refuses the whole contract when a verification command cannot run', () => {
    const c = new ContractState()
    const ok = applyHarnessContract(
      { title: 'L4.1d', assertions: ['Code was modified', L41D] },
      c,
      // Injected so the verdict does not depend on which shell runs the suite;
      // shellInfo.test.ts proves the real validator against the real shell.
      () => 'unknown command: every',
    )
    expect(ok).toBe(false)
    expect(c.snapshot().active).toBe(false)
  })

  it('names the offending assertion, not just the command', () => {
    const err = harnessContractCommandError([L41D], () => 'unknown command: every')
    expect(err).toContain('every mutation in the L4.1 set')
    expect(err).toContain('unknown command: every')
  })

  it('ignores assertions that are not verification commands', () => {
    expect(harnessContractCommandError(
      ['Code was modified to address the task', 'Changes were committed to git'],
      () => 'should never be consulted',
    )).toBeNull()
  })

  it('accepts a contract whose commands all validate', () => {
    const c = new ContractState()
    expect(applyHarnessContract(
      { title: 'ok', assertions: ['Verification command exits 0: python C:/tmp/gate.py'] },
      c,
      () => null,
    )).toBe(true)
    expect(c.snapshot().active).toBe(true)
  })
})

/**
 * Finding (ag), Gilded UI Wave 0b: the agent ran `Edit` on C:/tmp/verify_ui0.py
 * — the gate script named in its own contract assertions — and nothing objected.
 * A run that can edit the thing that scores it cannot be scored.
 */
describe('harnessGatePaths: the instruments a contract names', () => {
  const gate = (p: string) => {
    const d = mkdtempSync(join(tmpdir(), 'cynco-gate-'))
    dirs.push(d)
    const f = join(d, p)
    mkdirSync(dirname(f), { recursive: true })
    writeFileSync(f, '# gate\n', 'utf-8')
    return { dir: d, file: f.replace(/\\/g, '/') }
  }

  it('finds the gate script a verification command runs', () => {
    const { file } = gate('verify.py')
    const found = harnessGatePaths(
      [`Verification command exits 0: python ${file} the_suite_is_green`],
      workspace('src/app.ts'),
    )
    expect(found).toEqual([file])
  })

  /**
   * The boundary the whole design rests on. `python -m pytest gilded/tests -q`
   * is a verification command that names a path, and that path is exactly the
   * code the agent was sent to edit. Locking it would break every task.
   */
  it('never protects a path inside the workspace, however the command spells it', () => {
    const ws = workspace('gilded/tests/test_ui.py')
    expect(harnessGatePaths(
      ['Verification command exits 0: python -m pytest gilded/tests -q'], ws,
    )).toEqual([])
    expect(harnessGatePaths(
      [`Verification command exits 0: python -m pytest ${ws.replace(/\\/g, '/')}/gilded/tests -q`], ws,
    )).toEqual([])
  })

  // Phase 7 review I1: the suite gate's baseline travels as an env prefix in
  // the check command, and is an instrument like the gate it feeds.
  it('reads the value of a NAME=<path> env prefix as a path token', () => {
    const { file: baseline } = gate('suite_baseline.txt')
    const { file: suite } = gate('g_suite.py')
    const ws = workspace('src/app.ts')
    const wsFwd = ws.replace(/\\/g, '/')
    expect(harnessGatePaths(
      [{ text: 'held out', command: `CHK_SUITE_BASELINE=${baseline} CYNCO_GATE_REPO=${wsFwd} python "${suite}"` }], ws,
    )).toEqual([baseline, suite].sort())
  })

  // Final review I1: the marker check reaches the driver on its own channel,
  // never as a contract assertion the engine runs — but its instruments are
  // still sealed (engine) and snapshotted/restored (driver), so both read the
  // channel for its PATHS through this one function.
  it('reads the marker channel for its paths only', () => {
    const { file: baseline } = gate('suite_baseline.txt')
    const { file: suite } = gate('g_suite.py')
    const ws = workspace('src/app.ts')
    const wsFwd = ws.replace(/\\/g, '/')
    expect(markerCheckGateAssertions({})).toEqual([])
    expect(markerCheckGateAssertions({ CYNCO_MARKER_CHECK: '   ' })).toEqual([])
    const command = `CHK_SUITE_BASELINE=${baseline} CYNCO_GATE_REPO=${wsFwd} python "${suite}"`
    const marker = markerCheckGateAssertions({ CYNCO_MARKER_CHECK: command })
    expect(marker).toEqual([{ text: MARKER_CHECK_GATE_TEXT, command }])
    const contract = [{ text: 'held out', command: 'python -m pytest a.py -q' }]
    expect(withheldGatePaths([...contract, ...marker], ws)).toEqual([baseline, suite].sort())
    expect(withheldGatePaths(contract, ws)).toEqual([])
  })

  // T6-N1: the suite baseline (bare node ids) is sealed by path only — the
  // content layer would fire on the model's own collection output.
  it('names the suite baseline as content-exempt, and nothing else', () => {
    const { file: baseline } = gate('suite_baseline.txt')
    const { file: suite } = gate('g_suite.py')
    const ws = workspace('src/app.ts')
    const command = `CHK_SUITE_BASELINE=${baseline} CYNCO_GATE_REPO=${ws.replace(/\\/g, '/')} python "${suite}"`
    expect(contentExemptGatePaths([{ text: 'm', command }], ws)).toEqual([baseline])
    expect(contentExemptGatePaths([{ text: 'm', command: `python "${suite}"` }], ws)).toEqual([])
    // A plain-string assertion is not withheld, so nothing of it is sealed or exempted.
    expect(contentExemptGatePaths([`Verification command exits 0: ${command}`], ws)).toEqual([])
  })

  it('ignores path-shaped tokens that are not on disk', () => {
    expect(harnessGatePaths(
      ['Verification command exits 0: python C:/tmp/does-not-exist-9f3a.py'],
      workspace('a.ts'),
    )).toEqual([])
  })

  /**
   * F152, found by the live C9 authoring run. The gate-authoring check command
   * names two DIRECTORIES — the staging dir and the read-only archive of the
   * game at BASE:
   *
   *   bun scripts/cynco-gate-author.mjs --check "<staging>" "C:/tmp/c9_author_base"
   *
   * The archive is outside the workspace and it exists, so it was collected as
   * a held-out instrument. Two things then went wrong at once: the driver's
   * `snapshotHeldOut` tried to `copyFileSync` a directory and died EPERM before
   * the model ran a single iteration, and had it survived that, the archive
   * would have been SEALED from a mission whose brief orders it to audit the
   * game at BASE.
   *
   * An instrument is a file you can snapshot and put back. A directory is not
   * one, whatever a command names it for.
   */
  it('never protects a directory the command names', () => {
    const d = mkdtempSync(join(tmpdir(), 'cynco-base-'))
    dirs.push(d)
    const base = d.replace(/\\/g, '/')
    const { file } = gate('gate_c9.py')
    expect(harnessGatePaths(
      [`Verification command exits 0: bun check.mjs "${base}"`],
      workspace('a.ts'),
    )).toEqual([])
    // The file beside it is still found — this narrows directories, nothing else.
    expect(harnessGatePaths(
      [`Verification command exits 0: bun check.mjs "${base}" "${file}"`],
      workspace('a.ts'),
    )).toEqual([file])
  })

  it('ignores flags, bare program names, and non-command assertions', () => {
    const { file } = gate('g.py')
    const found = harnessGatePaths([
      'Changes committed to git',
      'File gilded/ui/broadsheet.py was modified (git diff shows changes)',
      `Verification command exits 0: GILDED_NARRATE=0 python ${file} -q --tb=short`,
    ], workspace('gilded/ui/broadsheet.py'))
    expect(found).toEqual([file])
  })

  it('strips surrounding quotes and trailing punctuation', () => {
    const { file } = gate('g.py')
    const found = harnessGatePaths(
      [`Verification command exits 0: python "${file}"`],
      workspace('a.ts'),
    )
    expect(found).toEqual([file])
  })

  it('reports each instrument once even when several checks run it', () => {
    const { file } = gate('g.py')
    const found = harnessGatePaths([
      `Verification command exits 0: python ${file} check_one`,
      `Verification command exits 0: python ${file} check_two`,
    ], workspace('a.ts'))
    expect(found).toEqual([file])
  })

  /**
   * F37: which of those instruments must never be SEEN.
   *
   * The distinction is the assertion's form, and nothing else. A plain string
   * states its command in the text the model reads, so hiding the script would
   * help nobody and would cost the model a file it was told about. The
   * `{text, command}` form carries a redacted text beside a command the model is
   * explicitly told it is not given — that one, and only that one, is the gate
   * whose contents would turn the score into a different measurement.
   */
  describe('withheldGatePaths: the instruments it must never see', () => {
    it('seals the script a withheld command runs', () => {
      const { file } = gate('verify_s9.py')
      const found = withheldGatePaths(
        [{ text: 'A held-out check, not yours to run, exits 0.', command: `python ${file}` }],
        workspace('gilded/society/schemes.py'),
      )
      expect(found).toEqual([file])
    })

    it('does NOT seal a visible command — its own text already names it', () => {
      const { file } = gate('verify_s9.py')
      const visible = [`Verification command exits 0: python ${file}`]
      expect(harnessGatePaths(visible, workspace('a.ts'))).toEqual([file])
      expect(withheldGatePaths(visible, workspace('a.ts'))).toEqual([])
    })

    it('seals only the withheld one when a contract carries both', () => {
      const held = gate('held.py')
      const open = gate('open.py')
      const assertions = [
        `Verification command exits 0: python ${open.file}`,
        { text: 'A held-out check exits 0.', command: `python ${held.file}` },
      ]
      const ws = workspace('a.ts')
      expect(withheldGatePaths(assertions, ws)).toEqual([held.file])
      expect(harnessGatePaths(assertions, ws).sort()).toEqual([held.file, open.file].sort())
    })

    it('seals nothing for a contract with no command at all', () => {
      expect(withheldGatePaths(['Changes committed to git'], workspace('a.ts'))).toEqual([])
    })

    /**
     * F154, found by the third live C9 authoring run. Phase 3's authoring check
     * command names the verb that wrote the mission:
     *
     *   bun "<localcode>/scripts/cynco-gate-author.mjs" --check "<staging>" "<base>"
     *
     * The mission's workspace is the staging dir, so that script is outside it,
     * exists, and is a file — it was collected and SEALED, and the model was
     * refused the one command its own brief orders it to run ("Error: that call
     * names a sealed instrument, and was refused"). The runner that executes a
     * gate is not the gate. It stays read-only; it does not get sealed.
     */
    it('never seals the harness that RUNS a check, only the gate it runs', () => {
      const harnessRoot = mkdtempSync(join(tmpdir(), 'cynco-harness-'))
      dirs.push(harnessRoot)
      const runner = join(harnessRoot, 'scripts', 'cynco-gate-author.mjs')
      mkdirSync(dirname(runner), { recursive: true })
      writeFileSync(runner, '// the verb\n', 'utf-8')
      const runnerPath = runner.split('\\').join('/')
      const held = gate('gate_c8.py')
      const staging = workspace('gate_c9.py')
      const assertions = [{
        text: 'The staged gate triple passes lint and calibration.',
        command: `bun "${runnerPath}" --check "${staging}" "${held.dir}"`,
      }]

      // Still an instrument for read-only purposes — the model may read it and
      // run it, and must not edit it.
      expect(harnessGatePaths(assertions, staging)).toContain(runnerPath)
      expect(sealedGatePaths(assertions, staging, undefined, harnessRoot)).toEqual([])

      // And the exemption is the harness tree, not "anything a check runs": a
      // real held-out gate elsewhere is still sealed by the same command.
      const both = [{
        text: 'A held-out check, not yours to run, exits 0.',
        command: `bun "${runnerPath}" --check "${staging}" && python ${held.file}`,
      }]
      expect(sealedGatePaths(both, staging, undefined, harnessRoot)).toEqual([held.file])
    })

    /**
     * The F154 overreach, caught in review. `withheldGatePaths` has a second
     * consumer — `snapshotHeldOut` in the driver (F45's WRITE barrier) — so
     * filtering it took the snapshot/restore off the very file whose rewriting
     * would change every score in the run, in a mission whose brief hands it
     * that file's absolute path. The seal is lifted; the barrier is not.
     */
    it('keeps the harness in the WITHHELD set, so the F45 snapshot barrier still covers it', () => {
      const harnessRoot = mkdtempSync(join(tmpdir(), 'cynco-harness2-'))
      dirs.push(harnessRoot)
      const runner = join(harnessRoot, 'scripts', 'cynco-gate-author.mjs')
      mkdirSync(dirname(runner), { recursive: true })
      writeFileSync(runner, '// the verb\n', 'utf-8')
      const runnerPath = runner.split('\\').join('/')
      const staging = workspace('gate_c9.py')
      const assertions = [{ text: 'The staged gate triple passes lint and calibration.', command: `bun "${runnerPath}" --check "${staging}"` }]

      expect(withheldGatePaths(assertions, staging)).toEqual([runnerPath])
      expect(sealedGatePaths(assertions, staging, undefined, harnessRoot)).toEqual([])
      // withheldGatePaths takes no harnessRoot at all — there is no way to ask
      // it for the narrowed set, which is the point. (`Function.length` counts
      // the params before the first default, so `sealedGatePaths` scores the
      // same 2; what matters is the arity of the full signature.)
      expect(withheldGatePaths).toHaveLength(2)
      expect(String(withheldGatePaths)).not.toContain('harnessRoot')
      expect(String(sealedGatePaths)).toContain('harnessRoot')
    })

    it('defaults its harness root to the tree this module lives in', () => {
      expect(isHarnessOwnFile(HARNESS_ROOT + '/scripts/cynco-gate-author.mjs')).toBe(true)
      expect(isHarnessOwnFile(HARNESS_ROOT)).toBe(true)
      expect(isHarnessOwnFile(HARNESS_ROOT + '-sibling/scripts/x.mjs')).toBe(false)
      expect(isHarnessOwnFile('C:/Users/civer/.cynco/heldout/civkings-redesign/c8/gate_c8.py')).toBe(false)
      // The module that computes it is this repository's own file.
      expect(existsSync(join(HARNESS_ROOT, 'engine', 'bridge', 'contractAutoCreate.ts'))).toBe(true)
    })

    // Belt and braces: a checker someone parks beside the gates one day must not
    // be able to smuggle itself out of the seal by sitting in the harness tree.
    it('never exempts a path under a heldout directory, whatever tree it is in', () => {
      expect(isHarnessOwnFile(HARNESS_ROOT + '/.cynco/heldout/civkings-redesign/c8/gate_c8.py')).toBe(false)
      expect(isHarnessOwnFile(HARNESS_ROOT + '/scripts/heldout/runner.mjs')).toBe(false)
      expect(isHarnessOwnFile(HARNESS_ROOT + '/scripts/cynco-gate-author.mjs')).toBe(true)
    })
  })
})

/**
 * Finding (ah)/(aj): a withheld gate must still be a measurement.
 *
 * 2026-07-30 the mission driver stopped emitting `Verification command exits 0:
 * <path>` and sent prose instead, because a run had read the gate path out of
 * its own contract and run the gate directly. The redaction worked — and took
 * two other things with it, silently, because both read the command out of that
 * same text:
 *
 *   - `assertionCheck` no longer recognised the assertion, so ContractAssertPass
 *     ran no check and accepted the model's word. `taskCompleted` is derived from
 *     `complete && failed === 0`, so every mission since was self-certified.
 *   - `harnessGatePaths` had nothing to parse, so the gate script stopped being
 *     read-only — the exact defect finding (ag) was opened to fix.
 *
 * The repair separates the two audiences instead of choosing between them: the
 * TEXT the model reads is redacted, and the COMMAND the engine runs travels
 * beside it in a field no render path touches. Withholding is a property of the
 * rendering, never of the measurement.
 */
describe('a harness assertion may withhold its command from the model (ah/aj)', () => {
  const gate = (p: string) => {
    const d = mkdtempSync(join(tmpdir(), 'cynco-withheld-'))
    dirs.push(d)
    const f = join(d, p)
    mkdirSync(dirname(f), { recursive: true })
    writeFileSync(f, '# gate\n', 'utf-8')
    return f.split('\\').join('/')
  }
  const REDACTED = 'The held-out verification gate for this mission exits 0.'

  it('locks the gate script named only by the withheld command', () => {
    const file = gate('verify.py')
    expect(harnessGatePaths(
      [{ text: REDACTED, command: `python ${file} --strict` }],
      workspace('src/app.ts'),
    )).toEqual([file])
  })

  it('validates the withheld command, so an unrunnable gate is refused', () => {
    const c = new ContractState()
    const applied = applyHarnessContract(
      { title: 'M', assertions: [{ text: REDACTED, command: 'python C:/tmp/nope.py' }] },
      c,
      cmd => (cmd.includes('nope') ? 'gate script does not exist' : null),
    )
    expect(applied).toBe(false)
    expect(c.isActive()).toBe(false)
  })

  it('keeps the command out of every model-facing rendering', () => {
    const c = new ContractState()
    const secret = 'python C:/tmp/verify_secret_9f3a.py'
    expect(applyHarnessContract(
      { title: 'M', brief: 'b', assertions: [{ text: REDACTED, command: secret }] }, c, () => null,
    )).toBe(true)
    expect(c.getStatus()).not.toContain('verify_secret_9f3a')
    expect(c.getStatus()).toContain('held-out')
    expect(c.snapshot().assertions.map(a => a.text).join('\n')).not.toContain('verify_secret_9f3a')
  })

  it('carries the command through to the assertion, so the engine can still run it', () => {
    const c = new ContractState()
    const secret = 'python C:/tmp/verify_secret_9f3a.py'
    applyHarnessContract(
      { title: 'M', assertions: [{ text: REDACTED, command: secret }] }, c, () => null,
    )
    expect(c.assertionAt(0)?.command).toBe(secret)
    expect(c.assertionAt(0)?.text).toBe(REDACTED)
  })

  it('still accepts the plain string form, which carries its command in the text', () => {
    const c = new ContractState()
    expect(applyHarnessContract(
      { title: 'M', assertions: ['Changes committed to git'] }, c, () => null,
    )).toBe(true)
    expect(c.assertionAt(0)?.command).toBeUndefined()
    expect(c.assertionAt(0)?.text).toBe('Changes committed to git')
  })
})

describe('the reply closes the contract of a question (F297)', () => {
  // The message of 2026-12-08 that was nudged after its answer (session-1796778249947).
  const QUESTION = "Search the web for what llama.cpp's MoE cache is, open the best result, and tell me in two sentences what it says, with the page's address."

  function questionContract(): ContractState {
    const c = new ContractState()
    expect(maybeAutoCreateContract(QUESTION, workspace(), c)).toBe(true)
    return c
  }

  it('a question still gets the two answer assertions, and that contract is an answer contract', () => {
    const c = questionContract()
    expect(c.getAssertionTexts()).toEqual([...ANSWER_ASSERTIONS])
    expect(isAnswerContract(c)).toBe(true)
  })

  it('a message that ends in a question mark and asks for no edit and no run is a question', () => {
    // The G6 sitting's two (2026-12-05): each was "a general task" with one
    // assertion, and each answer was followed by "Run the test suite NOW".
    for (const text of [
      'Which of those files is the largest?',
      'Thanks. In one sentence, what have we found out about this folder so far?',
      'Is that the newest one (by date)?',
    ]) {
      const c = new ContractState()
      expect(maybeAutoCreateContract(text, workspace(), c)).toBe(true)
      expect(c.getAssertionTexts(), text).toEqual([...ANSWER_ASSERTIONS])
    }
  })

  it('a question mark does not turn an edit or a run request into a question', () => {
    const cwd = workspace('grip.py')
    const edit = new ContractState()
    maybeAutoCreateContract('Can you fix the bug in grip.py?', cwd, edit)
    expect(edit.getAssertionTexts()).toEqual(['File grip.py was modified (git diff shows changes)', 'Changes committed to git'])
    const run = new ContractState()
    maybeAutoCreateContract('Could you run the suite again?', cwd, run)
    expect(run.getAssertionTexts()).toEqual(['Command was executed', 'Output or result was reported to the user'])
  })

  it('a request with no question mark that no verb list knows is still a general task', () => {
    const c = new ContractState()
    maybeAutoCreateContract('List the files in this folder.', workspace(), c)
    expect(c.getAssertionTexts()).toEqual(['Task was completed — user request fully addressed'])
    expect(isAnswerContract(c)).toBe(false)
  })

  it('a reply with text closes both: what the engine saw is passed, what it cannot judge is skipped', () => {
    const c = questionContract()
    expect(closeAnswerAssertions('llama.cpp keeps the most used experts in device memory.', c)).toBe(2)
    expect(c.isComplete()).toBe(true)
    // "An answer was provided": the turn ended in text, and the engine saw it.
    expect(c.assertionAt(0)?.status).toBe('passed')
    expect(c.assertionAt(0)?.evidence).toBe('the reply that ended the turn (55 characters); seen by the engine, not asserted by the model')
    // "It addresses what was asked": nothing measured, so not a pass.
    expect(c.assertionAt(1)?.status).toBe('skipped')
    expect(c.assertionAt(1)?.evidence).toContain('not judged')
  })

  it('the governor reads no unmet assertion and the learning gate a passed one, as after a self-asserted answer', () => {
    // One countable assertion, passed: no task error, and a passed assertion
    // for the promotion gate (an all-skipped contract would verify nothing).
    const c = questionContract()
    closeAnswerAssertions('An answer.', c)
    const s = c.snapshot().assertions
    const countable = s.filter(a => a.status !== 'skipped')
    expect(countable).toHaveLength(1)
    expect(countable.filter(a => a.status === 'pending' || a.status === 'failed')).toHaveLength(0)
    expect(s.filter(a => a.status === 'passed')).toHaveLength(1)
  })

  it('closes only what is still pending and keeps the evidence the model gave', () => {
    const c = questionContract()
    c.assertPass(0, 'Answered directly: 18 files.')
    expect(closeAnswerAssertions('There are 18 files.', c)).toBe(1)
    expect(c.assertionAt(0)?.evidence).toBe('Answered directly: 18 files.')
    expect(c.isComplete()).toBe(true)
  })

  it('a reply with no text closes nothing', () => {
    const c = questionContract()
    expect(closeAnswerAssertions('', c)).toBe(0)
    expect(closeAnswerAssertions('  \n\t ', c)).toBe(0)
    expect(c.pendingCount()).toBe(2)
  })

  it('an assertion the model marked failed is left alone, and the contract stays open', () => {
    const c = questionContract()
    c.assertFail(1, 'the page did not load')
    expect(closeAnswerAssertions('I could not open the page.', c)).toBe(0)
    expect(c.pendingCount()).toBe(1)
    expect(c.isComplete()).toBe(false)
  })

  it('a contract that is already complete is not touched', () => {
    const c = questionContract()
    c.assertPass(0, 'a')
    c.assertPass(1, 'b')
    expect(closeAnswerAssertions('An answer.', c)).toBe(0)
    expect(c.assertionAt(1)?.evidence).toBe('b')
  })

  it('an edit task, a run task and an unclassified task are not answer contracts', () => {
    const cwd = workspace('grip.py')
    for (const text of ['Fix the bug in grip.py and commit it.', 'Run the test suite once more.', 'Rebase this branch onto main.']) {
      const c = new ContractState()
      expect(maybeAutoCreateContract(text, cwd, c)).toBe(true)
      expect(isAnswerContract(c), text).toBe(false)
      expect(closeAnswerAssertions('It is done.', c), text).toBe(0)
      expect(c.isComplete(), text).toBe(false)
    }
  })

  it('a harness contract is never closed by a reply, whatever its assertions say', () => {
    const c = new ContractState()
    expect(applyHarnessContract({ title: 'M', assertions: [...ANSWER_ASSERTIONS] }, c, () => null)).toBe(true)
    expect(isAnswerContract(c)).toBe(false)
    expect(closeAnswerAssertions('An answer.', c)).toBe(0)
    expect(c.pendingCount()).toBe(2)
  })

  it('no contract at all: nothing to close', () => {
    const c = new ContractState()
    expect(isAnswerContract(c)).toBe(false)
    expect(closeAnswerAssertions('An answer.', c)).toBe(0)
  })
})
