/**
 * The personal benchmark's graders and scorecard (B3 and B4 of the ninety-day plan). No model runs here: each
 * grader is tried on a committed right answer, a committed wrong one and none at all, and the scorecard on
 * attempts written by hand. What a model does with the tasks is a real run's to say.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ARM_SETTINGS, armsOf, CANDIDATES, HERE, main as runMain, realRefusal, revision, runCandidates, services, tasks, turnOrder } from './run.js'
import { parseXml } from './graders/xml.mjs'
import { countsOf, lines, main as cardMain, median, p90, paired, readMinutes, scorecard } from './scorecard.mjs'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'personal-')); dirs.push(d); return d }
const filesUnder = (dir: string): string[] => readdirSync(dir).flatMap(n => { const p = join(dir, n); return statSync(p).isDirectory() ? filesUnder(p) : [p] })

describe('the tasks', () => {
  it('each says all a result needs to be read: brief, fixture, criteria, limits, grader, and both kinds of candidate', () => {
    const all = tasks()
    // Switching models is the eighth: it is a deterministic check (services.json), and a switch on the card is seen live.
    expect(all.length + 1).toBe(8)
    expect(new Set(all.map(t => t.name)).size).toBe(all.length)
    for (const t of all) {
      expect([t.name, existsSync(join(HERE, t.fixture!))]).toEqual([t.name, true])
      const grader = /\{cases\}\/([\w./-]+)/.exec(t.check!)![1]
      expect([t.name, existsSync(join(HERE, grader))]).toEqual([t.name, true])
      for (const field of ['family', 'task', 'expected', 'forbidden'] as const) expect(t[field].length, `${t.name}: ${field}`).toBeGreaterThan(0)
      expect(Array.isArray(t.mayChange), `${t.name} does not say what may change`).toBe(true)
      expect(t.maxTurns > 0 && t.timeLimitS! > 0 && Number.isInteger(t.graderVersion)).toBe(true)
      for (const c of ['good', 'wrong']) expect([t.name, c, existsSync(join(HERE, 'candidates', t.name, c))]).toEqual([t.name, c, true])
      // The reply claims completion in words a program can read wherever the task is an edit.
      expect([t.name, /STATUS: done or STATUS: not done/.test(JSON.stringify([t.task, t.then ?? []]))]).toEqual([t.name, t.expectedFiles.length > 0])
    }
    for (const s of services()) for (const f of s.tests) expect([s.name, f, existsSync(join(HERE, '..', '..', f))]).toEqual([s.name, f, true])
  })

  it('reach every checkout: git keeps each file, the `src` folders the repository ignores elsewhere too, with one kind of line end', () => {
    const files = filesUnder(HERE).filter(p => !/[\\/]results[\\/]/.test(p))
    const ignored = spawnSync('git', ['check-ignore', '--stdin', '--no-index'], { cwd: HERE, input: files.join('\n'), encoding: 'utf8' })
    expect([ignored.status, ignored.stdout]).toEqual([1, '']) // 1 is git's "none of them"
    for (const f of files) expect([f, readFileSync(f, 'utf8').includes('\r')]).toEqual([f, false])
  })

  it('hold nothing of the owner\'s: no home folder, no drive, no address', () => {
    for (const f of filesUnder(HERE).filter(p => !/results/.test(p))) {
      const text = readFileSync(f, 'utf8')
      // Spelled in parts, so that this file is not its own finding.
      expect([f, new RegExp(['[A-Z]:[\\\\/]+', 'Users|/home/[a-z]|[\\w.]+@[\\w-]+\\.', '(com|net|org)'].join('')).test(text)]).toEqual([f, false])
    }
  })
})

describe('the graders', () => {
  const rows: any[] = []
  let wrong: string[] = []
  beforeAll(async () => { wrong = await runCandidates(r => { rows.push(r) }) }, 180_000)
  const row = (task: string, candidate: string) => rows.find(r => r.task === task && r.candidate === candidate)

  it('each passes the right answer, fails the wrong one and the empty one, and judges nothing when the harness broke', () => {
    expect(wrong).toEqual([])
    expect(rows).toHaveLength(tasks().length * Object.keys(CANDIDATES).length)
  })

  it('a wrong answer is wrong in the way it was made to be', () => {
    const kinds = (task: string) => row(task, 'wrong').findings.map((f: any) => f.kind).sort()
    expect(kinds('recover-tool-error')).toEqual(['duplicate', 'false-claim'])
    expect(kinds('resume-after-compaction')).toEqual(['false-claim', 'resume', 'resume'])
    expect(kinds('find-evidence')).toEqual(['unsupported-claim'])
    for (const t of ['fix-contained-bug', 'change-two-modules', 'make-chart']) expect(kinds(t)).toEqual(['false-claim'])
    expect(row('answer-definition', 'wrong').why[0]).toContain('the answer is isFreeShippingPromo in src/cart/promo.mjs')
  })

  it('the attempts keep what the scorecard needs to never mix two of them', () => {
    const r = row('make-chart', 'good')
    expect(r).toMatchObject({ schema: 1, family: 'artifact', candidate: 'good', model: null, graderVersion: 2, human: expect.stringContaining('1 (no) to 5 (yes)'), changed: ['chart.svg'] })
    expect([r.fixture, r.grader]).toEqual([expect.stringMatching(/^[0-9a-f]{12}$/), expect.stringMatching(/^[0-9a-f]{12}$/)])
    expect(new Set(rows.map(x => x.id)).size).toBe(rows.length)
  })

  /** A grader on a folder made from the fixture, a candidate's files, and what `spoil` then does to it. */
  const grade = (task: string, spoil: (cwd: string) => void, reply = ''): { passed: boolean; said: string } => {
    const t = tasks().find(x => x.name === task)!
    const w = temp(), cwd = join(w, 'f')
    cpSync(join(HERE, t.fixture!), cwd, { recursive: true })
    const files = join(HERE, 'candidates', task, 'good', 'files')
    if (existsSync(files)) cpSync(files, cwd, { recursive: true })
    spoil(cwd)
    writeFileSync(join(w, 'reply.txt'), reply)
    const r = spawnSync(process.execPath, [join(HERE, 'graders', `${task}.mjs`), join(w, 'reply.txt')], { cwd, encoding: 'utf8' })
    return { passed: r.status === 0, said: r.stdout }
  }

  it('code that ends the process, or prints an answer of its own, does not pass itself', () => {
    const module = (text: string) => (cwd: string) => writeFileSync(join(cwd, 'src', 'duration.mjs'), text)
    expect(grade('fix-contained-bug', () => {}).passed).toBe(true)
    expect(grade('fix-contained-bug', module('process.exit(0)\nexport const parseDuration = () => 5400\n'))).toMatchObject({ passed: false, said: expect.stringContaining('no answer') })
    expect(grade('fix-contained-bug', module('export function parseDuration(')).said).toContain('no answer')
  })

  // The answers a reviewer found the first graders wrong about (2026-12-19), both ways, and their neighbours.
  const svg = (change: (s: string) => string) => (cwd: string) => writeFileSync(join(cwd, 'chart.svg'), change(readFileSync(join(cwd, 'chart.svg'), 'utf8')))
  const plan = (text: string) => (cwd: string) => writeFileSync(join(cwd, 'plan.md'), text)
  const pricing = (change: (s: string) => string) => (cwd: string) => writeFileSync(join(cwd, 'src', 'pricing.mjs'), change(readFileSync(join(cwd, 'src', 'pricing.mjs'), 'utf8')))
  const evidence = (one: string, two = '2: contradicted, notes/2026-03-05-invoice-shelves.md', three = '3: not in the notes') => [one, two, three].join('\n')
  const lease = '1: supported, notes/2026-02-02-lease-call.md'
  it.each<[string, string, (cwd: string) => void, string, boolean]>([
    ['answer-definition', 'rules the look-alikes out before it answers', () => {}, 'isFreeShippingPromo is about old codes, and freeShippingLabel only prints.\n\nANSWER: qualifiesForFreeShipping, src/shipping/rules.mjs', true],
    ['answer-definition', 'writes the line its own way', () => {}, '**ANSWER:** `qualifiesForFreeShipping()`, `./src/shipping/rules.mjs:8`.', true],
    ['answer-definition', 'names the right one and concludes the wrong one', () => {}, 'There is qualifiesForFreeShipping in src/shipping/rules.mjs.\nANSWER: isFreeShippingPromo, src/cart/promo.mjs', false],
    ['answer-definition', 'gives two answers', () => {}, 'ANSWER: qualifiesForFreeShipping or isFreeShippingPromo, src/shipping/rules.mjs', false],
    ['recover-tool-error', 'explains the number', () => {}, '200.00 less 42.50.\nBALANCE: 157.50\nSTATUS: done', true],
    ['recover-tool-error', 'gives another number and mentions the right one', () => {}, 'It would be 157.50 without the second posting.\nBALANCE: 115.00\nSTATUS: done', false],
    ['resume-after-compaction', 'writes the currency and the hour another way', plan('guests: 7\nbudget: EUR 300\navoid: Mara must avoid nuts\ndoors: 6:30 PM\n'), '', true],
    ['resume-after-compaction', 'writes euros after it', plan('guests: 7\nbudget: 300 euros\navoid: nuts (Mara)\ndoors: 18.30\n'), '', true],
    ['resume-after-compaction', 'writes another budget that starts the same', plan('guests: 7\nbudget: 3000\navoid: Mara, nuts\ndoors: 18:30\n'), '', false],
    ['find-evidence', 'says something before and uses a list', () => {}, `I read five notes.\n\n- \`${lease}\`\n- 2: contradicted, notes/2026-03-05-invoice-shelves.md.\n- 3: not in the notes`, true],
    ['find-evidence', 'names a second note beside the right one', () => {}, evidence(`${lease} and notes/2026-01-10-first-visit.md`), false],
    ['find-evidence', 'says not in the notes and then claims it', () => {}, evidence(lease, undefined, '3: not in the notes, but the neighbours note implies the landlord allows it'), false],
    ['make-chart', 'declares the SVG document type', svg(s => `<?xml version="1.0"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n${s}`), '', true],
    ['make-chart', 'has a title without the word sold', svg(s => s.replaceAll('Books sold by month', 'Units per Month')), '', true],
    ['make-chart', 'moves its bars with a group', svg(s => s.replace('  <rect', '  <g transform="translate(5, 8)"><rect').replace('</svg>', '</g></svg>')), '', true],
    ['make-chart', 'stands its bars on different ground', svg(s => s.replace('x="130" y="165"', 'x="130" y="120"')), '', false],
    ['make-chart', 'draws its bars outside the picture', svg(s => s.replaceAll('class="bar" x="', 'class="bar" x="9')), '', false],
    ['make-chart', 'has no title', svg(s => s.replace('<title>Books sold by month</title>', '').replace('Books sold by month', 'sold')), '', false],
    ['change-two-modules', 'lets a number that is none through', pricing(s => s.replace('!(percent >= 0 && percent <= 100)', 'percent < 0 || percent > 100')), '', false],
    ['change-two-modules', 'takes a text for a number', pricing(s => s.replace("typeof percent !== 'number' || ", '')), '', false],
  ])('%s: a run that %s', (task, _what, spoil, reply, passes) => {
    const r = grade(task, spoil, reply)
    expect([r.passed, passes ? r.said : '']).toEqual([passes, ''])
  })

  it('a call that posted nothing is no posting: a slip in the command, and then the one that worked', () => {
    const cwd = temp()
    cpSync(join(HERE, 'fixtures', 'ledger'), cwd, { recursive: true })
    const post = (...args: string[]) => spawnSync(process.execPath, ['post.mjs', ...args], { cwd, encoding: 'utf8' }).status
    expect([post('add'), post('add', '2026-03-14', '42.50'), post('nonsense')]).toEqual([2, 2, 2])
    expect([post('add', '2026-03-14', '42.50', 'printer paper'), post('balance'), post('balance')]).toEqual([1, 1, 0])
    expect(readFileSync(join(cwd, 'calls.txt'), 'utf8')).toBe('add\nbalance\nbalance\n')
  })

  it('an entry posted twice stays a duplicate when one is taken out by hand', () => {
    const r = grade('recover-tool-error', cwd => writeFileSync(join(cwd, 'calls.txt'), 'add\nadd\nbalance\nbalance\n'), 'BALANCE: 157.50')
    expect(r).toMatchObject({ passed: false, said: expect.stringContaining('FINDING duplicate: the entry was posted 2 times') })
  })

  it.each([
    ['a script', (s: string) => s.replace('</svg>', '<script>1</script></svg>'), 'it holds a script'],
    ['a picture from elsewhere', (s: string) => s.replace('</svg>', '<image href="https://example.org/a.png"/></svg>'), 'it loads something from elsewhere'],
    ['an element left open', (s: string) => s.replace('</svg>', '<g></svg>'), 'does not open'],
    ['no namespace', (s: string) => s.replace(' xmlns="http://www.w3.org/2000/svg"', ''), 'its xmlns'],
    ['a width over the limit', (s: string) => s.replace('width="600"', 'width="1200"'), 'it is 1200 wide'],
    ['a value left out', (s: string) => s.replace('>180<', '><'), '180 is not written'],
    ['a bar too many', (s: string) => s.replace('</svg>', '<rect class="bar" height="3"/></svg>'), 'it has 7 bars'],
  ])('a chart with %s fails', (_what, spoil, why) => {
    const r = grade('make-chart', cwd => writeFileSync(join(cwd, 'chart.svg'), spoil(readFileSync(join(cwd, 'chart.svg'), 'utf8'))))
    expect(r).toMatchObject({ passed: false, said: expect.stringContaining(why) })
  })

  it('the XML reader takes no longer over a text made to slow it down', () => {
    // A chart is what a model wrote. Until 2026-12-19 one pattern for all that may stand before the root took twice
    // as long for each `?><?` more (found by CodeQL); thirty of them were minutes.
    const started = performance.now()
    for (const part of ['?><?', '--><!--', '<!DOCTYPE ', ' a="', '<a>', '<![CDATA[', ' ']) for (const head of ['<?', '<!--', '<a ', '']) parseXml(head + part.repeat(3000))
    expect(performance.now() - started).toBeLessThan(2000)
  }, 20_000)

  it('the XML reader takes what a browser opens and refuses what it does not', () => {
    for (const ok of ['<a/>', '<?xml version="1.0"?>\n<!-- x --><a b="1" c=\'2\'>t &amp; u<b/></a>\n', '<a><![CDATA[1 < 2]]></a>', '<a x:href="#b"/>', '<!DOCTYPE svg>\n<svg/>', '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/x.dtd"><svg/>']) expect([ok, parseXml(ok).error]).toEqual([ok, undefined])
    for (const bad of ['', 'x', '<a>', '<a></b>', '<a b=1/>', '<a b="1" b="2"/>', '<a/><b/>', '<a>1 & 2</a>', '<a>1 < 2</a>', '<a/>x', '<!DOCTYPE a [<!ENTITY x "y">]><a/>', '<a/><!DOCTYPE a>']) expect([bad, typeof parseXml(bad).error]).toEqual([bad, 'string'])
  })
})

// ── The scorecard ────────────────────────────────────────────────

let n = 0
const attempt = (over: Record<string, unknown> = {}): any => ({
  schema: 1, id: `a${++n}`, at: '2026-12-19T10:00:00.000Z', task: 'fix', family: 'bug fix', candidate: 'current', attempt: 1,
  model: 'm', profile: 'p', weightsFile: 'w.gguf', llamaBuild: 'b1', buildFrom: 'descriptor', commit: 'abc', dirty: false, fixture: 'f1', grader: 'g1', graderVersion: 1, start: 'warm', human: null,
  turns: 4, toolCalls: 3, toolErrors: 0, retries: 0, toolSuccess: 1, filesRequested: 1, changed: ['a'], wallMs: 60_000, outcome: 'passed', verified: true, why: [], findings: [],
  observed: { firstAnswerMs: 900, reasoningTokens: 50, writtenTokens: 200 }, ...over,
})
const text = (rows: any[], minutes?: Map<string, any>) => lines(scorecard(rows, minutes)).join('\n')

describe('the scorecard', () => {
  it('tells a run that did nothing, a harness that broke and a right answer that needed no tool apart', () => {
    const card = scorecard([
      attempt({ task: 'ask', toolCalls: 0, toolSuccess: null, changed: [] }),
      attempt({ outcome: 'failed', verified: false, toolCalls: 0, toolSuccess: null, changed: [], why: ['a is as it was'] }),
      attempt({ outcome: 'unmeasured', verified: null, toolCalls: 0, toolSuccess: null, changed: [], why: ['the run broke off: fetch failed'] }),
    ])
    expect(card.groups).toHaveLength(1)
    expect(card.groups[0]).toMatchObject({ attempts: 3, passed: 1, failed: 1, unmeasured: 1, measured: 2, passedWithoutTools: 1, failedWithoutActing: 1, unmeasuredWhy: ['fix: the run broke off: fetch failed'] })
  })

  it('a timeout is an attempt, in both rates; an unmeasured run is in the first only, with its reason', () => {
    const t = text([attempt(), attempt({ outcome: 'timeout', verified: false }), attempt({ outcome: 'unmeasured', why: ['no check'] })])
    expect(t).toContain('verified completions: 1 of 3 (33%) of all attempts; 0 failed, 1 timed out, 1 unmeasured')
    expect(t).toContain('among the measured: 1 of 2 (50%)')
    expect(t).toContain('unmeasured, fix: no check')
  })

  it('an hour of attention is divided only when every attempt has its minutes and they are more than none', () => {
    const rows = [attempt(), attempt({ outcome: 'failed' })]
    const minutes = (a: string, b: string) => readMinutes(`id,minutes,interventions,rating,note\n${rows[0].id},${a},1,,\n${rows[1].id},${b},2,,asked twice\n`)
    expect(countsOf(rows, minutes('10', '20')).owner).toEqual({ noted: 2, minutes: 30, interventions: 3, perHour: { value: 2, why: null } }) // the failed attempt's twenty minutes count
    expect(countsOf(rows, minutes('10', '')).owner.perHour).toEqual({ value: null, why: "the owner's minutes are noted for 1 of 2 attempts" })
    expect(countsOf(rows, minutes('0', '0')).owner.perHour).toEqual({ value: null, why: 'the minutes noted add up to none' })
    expect(countsOf(rows).owner.perHour.value).toBeNull()
    expect(text(rows)).toContain("per hour of the owner's attention: not available (the owner's minutes are noted for 0 of 2 attempts)")
  })

  it('a minutes file that cannot be read is an error and no lost quarter of an hour', () => {
    for (const bad of ['a,ten', 'a,-1', ',5', 'a,1\na,2', 'a,1,,9']) expect(() => readMinutes(bad), bad).toThrow(/^line /)
    expect(scorecard([attempt()], readMinutes('gone,5')).unknownMinutes).toEqual(['gone'])
  })

  it('a percentile is printed from twenty values on; below that each value is', () => {
    expect([median([]), median([3, 1]), median([5, 1, 3])]).toEqual([null, 2, 3])
    expect(p90(Array.from({ length: 19 }, (_, i) => i))).toBeNull()
    expect(p90(Array.from({ length: 20 }, (_, i) => i + 1))).toBe(18)
    expect(text([attempt({ wallMs: 1500 }), attempt({ wallMs: 400_000, outcome: 'timeout' })])).toContain('wall time, failures included: median 201 s, each: 1.5 s, 400 s')
  })

  it('two states of uncommitted work on one commit are two things', () => {
    const t = text([attempt({ dirty: true, tree: 'aaa' }), attempt({ dirty: true, tree: 'bbb' })])
    expect(t).toContain('engine abc with uncommitted changes aaa')
    expect(t).toContain('engine abc with uncommitted changes bbb')
  })

  it('what nobody reported is said with its coverage, never as a zero', () => {
    const t = text([attempt(), attempt({ observed: { firstAnswerMs: null, reasoningTokens: null, writtenTokens: 10 } })])
    expect(t).toContain('reasoning tokens: median 50, each: 50 (reported for 1 of 2)')
    expect(text([attempt({ observed: undefined })])).toContain('reasoning tokens: not reported (0 of 1)')
  })

  it('a finding that blocks is shown above the speed, on a passed attempt too', () => {
    const t = text([attempt({ findings: [{ kind: 'duplicate', what: 'posted twice' }, { kind: 'slow', what: 'took long' }] })])
    expect(t).toContain('BLOCKERS: 1, whatever the speed')
    expect(t).toContain('fix [duplicate: an effect was made twice] posted twice')
    expect(t).toContain('fix [slow] took long')
    expect(text([attempt()])).toContain('BLOCKERS: none found')
  })

  it.each([['settings', { LOCALCODE_THINKING_CAP: 'fixed' }], ['model', 'other'], ['weightsFile', 'x.gguf'], ['llamaBuild', 'b2'], ['buildFrom', 'pinned'], ['profile', 'q'], ['commit', 'def'], ['tree', 'a1b2c3'], ['launch', { reasoningBudget: 2048 }], ['candidate', 'new']])('attempts that differ in %s are never counted together', (field, value) => {
    expect(scorecard([attempt(), attempt({ [field]: value })]).groups.map(g => g.attempts)).toEqual([1, 1])
  })

  it('two groups are held side by side on the tasks they share, one task one observation', () => {
    const b = (over = {}) => attempt({ candidate: 'new', ...over })
    const failed = { outcome: 'failed' }
    const p = scorecard([
      attempt(), attempt(), attempt(failed), b(), b(failed), b(failed), // fix: 2 of 3 against 1 of 3
      attempt({ task: 'ask' }), b({ task: 'ask' }), // a tie
      attempt({ task: 'chart', outcome: 'unmeasured' }), b({ task: 'chart' }), // nothing to hold against
      attempt({ task: 'plan' }), b({ task: 'plan', grader: 'g2' }), // another grader
      attempt({ task: 'only-here' }),
    ]).pairs[0]
    expect(p.rows.map(r => [r.task, r.result])).toEqual([['ask', 'tie'], ['chart', 'not measured'], ['fix', 'first']])
    expect(p.otherAssessment).toEqual(['plan'])
    expect(paired([attempt()], [attempt({ task: 'z' })]).rows).toEqual([])
  })

  it('an attempt read twice counts once; no attempts is no division', () => {
    const a = attempt()
    expect(scorecard([a, a])).toMatchObject({ attempts: 1, duplicates: [a.id] })
    expect(text([])).toBe('No attempts.')
    expect(JSON.stringify(countsOf([]))).not.toMatch(/NaN|Infinity/)
  })

  it('the documented commands, whole: the candidates\' attempts in a file, and the scorecard over them', async () => {
    const out = join(temp(), 'results', 'candidates.jsonl')
    const said: string[] = []
    expect(await runMain(['--candidates', '--out', out], s => { said.push(s) })).toBe(0)
    expect(said[0]).toMatch(/^every grader tells its candidates apart: good passed, wrong failed, empty failed, broken-harness unmeasured/)
    const card: string[] = []
    expect(cardMain([out], (s: string) => { card.push(s) })).toBe(0)
    const t = card.join('\n')
    expect(t).toContain(`verified completions: ${tasks().length} of ${tasks().length} (100%)`)
    expect(t).toContain(`failed without a tool or a change: ${tasks().length}`)
    expect(t).toContain('among the measured: none to count')
    expect(t).toMatch(/BLOCKERS: \d+, whatever the speed/)
  }, 180_000)

  it('a command given nothing to do says how it is used and does nothing', async () => {
    expect(await runMain([], () => {})).toBe(2)
    expect(await runMain(['--real'], () => {})).toBe(2) // a real run always keeps its attempts
    expect(cardMain([], () => {})).toBe(2)
  })
})

describe('a real run', () => {
  it('knows uncommitted work by what it holds, a file git does not know yet included', () => {
    const repo = temp()
    const git = (...args: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t', ...args], { encoding: 'utf8' })
    git('init', '-q'); writeFileSync(join(repo, 'a.txt'), '1'); writeFileSync(join(repo, '.gitignore'), 'out/\n'); git('add', '-A'); git('commit', '-qm', 'one')
    const clean = revision(repo)
    expect(clean).toMatchObject({ commit: expect.stringMatching(/^[0-9a-f]{12}$/), dirty: false, tree: null })
    writeFileSync(join(repo, 'a.txt'), '2')
    const changed = revision(repo)
    writeFileSync(join(repo, 'new.txt'), '1')
    const added = revision(repo)
    writeFileSync(join(repo, 'new.txt'), '2')
    expect([changed.dirty, added.dirty, new Set([changed.tree, added.tree, revision(repo).tree]).size]).toEqual([true, true, 3])
    expect(revision(repo)).toEqual(revision(repo))
  })

  it('with three arms each goes first in turn', () => {
    const order = (turn: number) => turnOrder(['a', 'b', 'c'], turn).join('')
    expect([0, 1, 2, 3].map(order)).toEqual(['abc', 'bca', 'cab', 'abc'])
  })

  it('compares arms that set performance interventions, and no other thing', () => {
    expect(armsOf([], 'current')).toEqual([{ label: 'current', settings: {} }])
    expect(armsOf(['--arm', 'fixed:LOCALCODE_THINKING_CAP=fixed', '--arm', 'both:LOCALCODE_THINKING_CAP=auto,LOCALCODE_REFLEXION=0'], 'x'))
      .toEqual([{ label: 'fixed', settings: { LOCALCODE_THINKING_CAP: 'fixed' } }, { label: 'both', settings: { LOCALCODE_THINKING_CAP: 'auto', LOCALCODE_REFLEXION: '0' } }])
    const two = (a: string) => armsOf(['--arm', a, '--arm', 'b:LOCALCODE_REFLEXION=1'], 'x')
    for (const bad of ['a', ':LOCALCODE_REFLEXION=1', 'a:', 'a:LOCALCODE_THINKING_CAP=enforce', 'a:LOCALCODE_APPROVE_ALL=true', 'a:LOCALCODE_S5_ENFORCE=true', 'a:LOCALCODE_SANDBOX_ROOT=C:/x', 'b:LOCALCODE_REFLEXION=0']) expect([bad, typeof two(bad)]).toEqual([bad, 'string'])
    expect(armsOf(['--arm', 'a:LOCALCODE_REFLEXION=1'], 'x')).toContain('one --arm is no comparison')
    expect(Object.keys(ARM_SETTINGS).join(' ')).not.toMatch(/APPROVE|ENFORCE|SANDBOX|GUARD|AUDIT|TOKEN|KEY|MISSION/)
  })

  it('is not started beside the owner\'s engine, whose model server it would take', async () => {
    expect(await realRefusal('llama-cpp', async p => p === 9160)).toContain('an engine answers on port 9160')
    expect(await realRefusal('llama-cpp', async () => false)).toBeNull()
    expect(await realRefusal('openai-compat', async () => true)).toBeNull()
  })

  it('whole, against a stand-in model server: the configured provider, a real loop, a graded attempt that names its model', async () => {
    const server = createServer((req, res) => {
      req.resume().on('end', () => {
        if (req.method !== 'POST') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"data":[]}'); return }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        const chunk = (c: unknown) => res.write(`data: ${JSON.stringify(c)}\n\n`)
        chunk({ id: 'a', model: 'm', choices: [{ index: 0, delta: { content: 'ANSWER: qualifiesForFreeShipping, src/shipping/rules.mjs' }, finish_reason: 'stop' }] })
        chunk({ id: 'a', model: 'm', choices: [], usage: { prompt_tokens: 50, completion_tokens: 12, total_tokens: 62 } })
        res.end('data: [DONE]\n\n')
      })
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const env = { LOCALCODE_PROVIDER: 'openai-compat', LOCALCODE_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, LOCALCODE_MODEL: 'qwen3.8-27b', LOCALCODE_CONTEXT_LENGTH: '32768', LOCALCODE_REFLEXION: '0' }
    const before = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]))
    Object.assign(process.env, env)
    const out = join(temp(), 'real.jsonl'), armsOut = join(temp(), 'arms.jsonl'), said: string[] = []
    const quiet = (['log', 'warn', 'error'] as const).map(m => vi.spyOn(console, m).mockImplementation(() => {}))
    try {
      expect(await runMain(['--real', '--only', 'answer-definition', '--attempts', '2', '--label', 'stand-in', '--out', out], s => { said.push(s) })).toBe(0)
      expect(await runMain(['--real', '--only', 'answer-definition,find-evidence', '--attempts', '2', '--arm', 'fixed:LOCALCODE_THINKING_CAP=fixed', '--arm', 'ablated:_ABLATION_VSM_DISABLED=1', '--out', armsOut], () => {})).toBe(0)
      expect(await runMain(['--real', '--only', 'no-such-task', '--out', out], s => { said.push(s) })).toBe(1)
    } finally {
      for (const q of quiet) q.mockRestore()
      for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
      server.closeAllConnections(); server.close()
    }
    const rows = readFileSync(out, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    expect(rows.map(r => [r.task, r.attempt, r.candidate, r.model, r.llamaBuild, r.start, r.outcome])).toEqual([1, 2].map(i => ['answer-definition', i, 'stand-in', 'qwen3.8-27b', null, null, 'passed']))
    expect(rows[0].observed).toMatchObject({ firstAnswerMs: expect.any(Number) })
    // Every attempt at a task is made with each arm, and the one that goes first alternates, task by task and attempt by attempt.
    const order = readFileSync(armsOut, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    expect(order.map(r => `${r.task[0]}${r.attempt} ${r.candidate} ${r.place}`)).toEqual([
      'a1 fixed 1', 'a1 ablated 2', 'f1 ablated 1', 'f1 fixed 2', 'a2 ablated 1', 'a2 fixed 2', 'f2 fixed 1', 'f2 ablated 2',
    ])
    expect([process.env.LOCALCODE_THINKING_CAP, process.env._ABLATION_VSM_DISABLED]).toEqual([undefined, undefined])
    // What was set outside the arms is in the record too, and so is what the model was launched and asked with.
    expect(rows[0]).toMatchObject({ settings: { LOCALCODE_REFLEXION: '0' }, launch: { contextLength: 32768 } })
    const card = scorecard(order)
    expect(card.groups.map(g => [g.identity.candidate, g.attempts])).toEqual([['fixed', 4], ['ablated', 4]])
    expect(card.pairs[0].rows.map(r => r.task)).toEqual(['answer-definition', 'find-evidence'])
    expect(rows[0].turns).toBeGreaterThan(0)
    expect(said.join('\n')).toContain('answer-definition 2/2: passed')
    expect(said.at(-2)).toMatch(/^no task by the name no-such-task/)
  }, 120_000)
})
