/**
 * The owner's controls at a terminal (engine/learning/cli.ts): what it says comes from the records, and each control
 * does exactly what it says, refused by name when it may not.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from '../../learning/cli.js'
import { Candidates } from '../../learning/candidates.js'
import { EpisodeStore } from '../../learning/episodes.js'
import { adoptResident } from '../../learning/route.js'
import { learningAuthorization } from '../../learning/night.js'

let home: string
let lines: string[]
const T = 1_766_000_000_000
const SHA = 'a'.repeat(64)
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'cynco-cli-')); lines = [] })
afterEach(() => rmSync(home, { recursive: true, force: true }))
const cli = (argv: string[], env: Record<string, string | undefined> = {}) => run(argv, { home, env, out: l => lines.push(l), now: T })

function recommended(key: string) {
  const c = new Candidates(home)
  const ok = (r: unknown) => { if (typeof r === 'string') throw new Error(r) }
  ok(c.register({ key, specialist: 'compactor', sha256: SHA, parent: 'qwen4@b13267', scope: 'compaction' }, { now: T, expect: c.read().revision }))
  ok(c.move(key, 'evaluated', { now: T, expect: c.read().revision, by: 'learning', why: 'compared' }))
  ok(c.move(key, 'recommended', { now: T, expect: c.read().revision, by: 'learning', why: 'passed its comparison' }))
}

describe('status and what was learned come from the records', () => {
  it('nothing on, nothing recorded: said plainly', () => {
    expect(cli(['status'])).toBe(0)
    expect(lines.join('\n')).toMatch(/learning: off in this shell \(LOCALCODE_LEARNING unset\); the engine and the daemon each read their own/)
    expect(lines.join('\n')).toMatch(/scopes that may contribute: none/)
    expect(lines.join('\n')).toMatch(/night training: the policy names no recipe, so nothing trains at night/)
    expect(lines.join('\n')).toMatch(/routes: every operation neutral/)
    lines = []
    expect(cli(['learned'])).toBe(0)
    expect(lines.join('\n')).toMatch(/Nothing learned serves: every operation runs on the base model/)
  })

  it('the night line says what the policy names, reviewed recipes apart from names that are none, and claims nothing of the daemon\'s switch', () => {
    mkdirSync(join(home, 'learning'), { recursive: true })
    writeFileSync(join(home, 'learning', 'policy.json'), JSON.stringify({ projects: [], train: { recipes: ['tiny-sft-cpu', 'shell-anything', 'constructor'] } }))
    // Whatever this shell's own switch says: the daemon reads its own.
    for (const env of [{}, { LOCALCODE_LEARNING: 'train' }]) {
      lines.length = 0
      expect(run(['status'], { home, env, out: l => lines.push(l), now: T })).toBe(0)
      // One name that is no reviewed recipe stops the whole night (night.ts refuses it), and the line says that.
      expect(lines.join('\n')).toMatch(/night training: nothing trains at night: the policy names tiny-sft-cpu, shell-anything, constructor, and shell-anything, constructor are no reviewed recipes; take them out of learning\/policy\.json/)
    }
    // The job itself, with its switch on, answers the same from the same reading.
    expect(learningAuthorization({ home, env: { LOCALCODE_LEARNING: 'train' } })).toBe('the learning policy names no reviewed recipe shell-anything')
    writeFileSync(join(home, 'learning', 'policy.json'), JSON.stringify({ projects: [], train: { recipes: ['tiny-sft-cpu'] } }))
    lines.length = 0
    expect(cli(['status'])).toBe(0)
    expect(lines.join('\n')).toMatch(/night training: the policy names tiny-sft-cpu; it runs only when the daemon's LOCALCODE_LEARNING is train/)
    expect(learningAuthorization({ home, env: { LOCALCODE_LEARNING: 'train' } })).toBeNull()
  })

  it('episodes are counted by scope, operation and outcome, never shown', () => {
    mkdirSync(join(home, 'learning'), { recursive: true })
    writeFileSync(join(home, 'learning', 'policy.json'), JSON.stringify({ projects: ['project:alpha'], content: true }))
    const s = new EpisodeStore(home)
    s.record({ id: 'e1', taskId: 't', parentTaskId: null, attempt: 1, sessionId: 's', projectId: 'project:alpha', operation: 'compaction', specialist: null, harnessVersion: 'p', route: { provider: 'x', model: 'm', adapter: null }, validators: [], steps: [{ kind: 'answer', text: 'A PRIVATE SUMMARY' }], at: 'now' }, { home, env: { LOCALCODE_LEARNING: 'observe' } })
    cli(['status'], { LOCALCODE_LEARNING: 'observe' })
    expect(lines.join('\n')).toMatch(/project:alpha compaction: 1 \(passed 0, failed 0, unknown 1\)/)
    expect(lines.join('\n')).not.toContain('A PRIVATE SUMMARY')
  })
})

describe('the controls', () => {
  it('approve: only the exact weights and scope the status shows; the answer says it serves only after the next start', () => {
    recommended('compactor.v1')
    expect(cli(['approve', 'compactor.v1', '--sha', 'b'.repeat(64), '--scope', 'compaction'])).toBe(1)
    expect(lines.at(-1)).toMatch(/refused: .*stale/)
    expect(cli(['approve', 'compactor.v1', '--sha', SHA, '--scope', 'compaction'])).toBe(0)
    expect(lines.at(-1)).toMatch(/serves only after the next engine start/)
    expect(new Candidates(home).read().versions['compactor.v1']).toMatchObject({ state: 'approved', history: expect.arrayContaining([expect.objectContaining({ to: 'approved', why: 'approved at the terminal for compaction' })]) })
    expect(lines.at(-1)).toMatch(/adapters\.yaml/)
    expect(cli(['approve', 'compactor.v1'])).toBe(2)
  })

  it('hold: a recommended version is rejected and stays so', () => {
    recommended('compactor.v1')
    expect(cli(['hold', 'compactor.v1', '--why', 'not on my long sessions'])).toBe(0)
    expect(new Candidates(home).read().versions['compactor.v1'].state).toBe('rejected')
  })

  it('disable and rollback: neutral at once, and what serves says so', () => {
    recommended('compactor.v1')
    cli(['approve', 'compactor.v1', '--sha', SHA, '--scope', 'compaction'])
    const c = new Candidates(home)
    c.move('compactor.v1', 'pending-reload', { now: T, expect: c.read().revision, by: 'learning', why: 'registered' })
    adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor.v1', sha256: SHA }] }, { now: T })
    lines = []
    cli(['learned'])
    expect(lines.join('\n')).toMatch(/compactor runs on compactor.v1, approved by you .* resident on g7/)
    expect(cli(['disable', 'compactor'])).toBe(0)
    expect(new Candidates(home).read().active.compactor.key).toBeNull()
    expect(cli(['disable', 'compactor'])).toBe(1)
    expect(lines.at(-1)).toMatch(/refused: compactor is neutral already/)
    // And back: the version is still resident, so it can be used again.
    expect(cli(['enable', 'compactor', 'compactor.v1'])).toBe(0)
    expect(lines.at(-1)).toMatch(/compactor runs on compactor.v1 again/)
    expect(new Candidates(home).read().active.compactor.key).toBe('compactor.v1')
    expect(cli(['enable', 'compactor'])).toBe(2)
  })

  it('an approval can be withdrawn before it serves: the version is revoked and never becomes resident (the review of 2026-12-23)', () => {
    recommended('compactor.v1')
    cli(['approve', 'compactor.v1', '--sha', SHA, '--scope', 'compaction'])
    expect(cli(['hold', 'compactor.v1', '--why', 'changed my mind'])).toBe(0)
    expect(lines.at(-1)).toMatch(/the approval is withdrawn\. It will not serve/)
    expect(new Candidates(home).read().versions['compactor.v1']).toMatchObject({ state: 'revoked' })
    expect(adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor.v1', sha256: SHA }] }, { now: T })).toEqual({ resident: [], skipped: [], mismatched: [] })
  })

  it('an approval that was loaded and is waiting (pending-reload) is withdrawn the same way', () => {
    recommended('compactor.v1')
    cli(['approve', 'compactor.v1', '--sha', SHA, '--scope', 'compaction'])
    const c = new Candidates(home)
    c.move('compactor.v1', 'pending-reload', { now: T, expect: c.read().revision, by: 'server', why: 'the model server loaded the approved file (g7)' })
    expect(c.read().versions['compactor.v1'].state).toBe('pending-reload')
    expect(cli(['hold', 'compactor.v1', '--why', 'changed my mind'])).toBe(0)
    expect(c.read().versions['compactor.v1']).toMatchObject({ state: 'revoked' })
    expect(adoptResident(home, { generation: 'g8', baseId: 'b', adapters: [{ key: 'compactor.v1', sha256: SHA }] }, { now: T + 1 }).resident).toEqual([])
  })

  it('a control decided on an older view of the registry is refused, and so is one over a registry that cannot be read; neither throws', () => {
    recommended('compactor.v1')
    const stale = new Candidates(home).read().revision - 1
    expect(run(['hold', 'compactor.v1', '--why', 'x'], { home, env: {}, out: l => lines.push(l), now: T, expect: stale })).toBe(1)
    expect(lines.at(-1)).toMatch(/refused: the registry changed/)
    expect(new Candidates(home).read().versions['compactor.v1'].state).toBe('recommended')
    writeFileSync(join(home, 'learning', 'candidates.json'), '{"schema":"cynco-candidates/1", "revision":')
    for (const argv of [['hold', 'compactor.v1', '--why', 'x'], ['disable', 'compactor'], ['learned']]) {
      expect(cli(argv)).toBe(1)
      expect(lines.at(-1)).toBe('refused: the learning records cannot be read or written (not valid JSON); nothing was changed')
    }
    expect(lines.join('\n')).not.toContain(home)
  })

  it('exclude over a policy file that cannot be read changes nothing: the owner\'s other settings are not written over', () => {
    mkdirSync(join(home, 'learning'), { recursive: true })
    const broken = '{ "projects": ["project:alpha"], "excludedProjects": ["project:private"], "content": true, '
    writeFileSync(join(home, 'learning', 'policy.json'), broken)
    expect(cli(['exclude', 'project:alpha'])).toBe(1)
    expect(lines.at(-1)).toMatch(/cannot be read as JSON; correct it by hand first/)
    expect(readFileSync(join(home, 'learning', 'policy.json'), 'utf-8')).toBe(broken)
  })

  it('exclude says what each step left: episodes that could not be deleted are said as still there, never "nothing was changed"', () => {
    mkdirSync(join(home, 'learning', 'episodes'), { recursive: true })
    writeFileSync(join(home, 'learning', 'policy.json'), JSON.stringify({ projects: ['project:alpha'] }))
    // The scope's episode file cannot be removed (here: a folder stands where the file would be).
    const file = join(home, 'learning', 'episodes', `${createHash('sha256').update('project:alpha').digest('hex').slice(0, 16)}.jsonl`)
    mkdirSync(join(file, 'inner'), { recursive: true })
    expect(cli(['exclude', 'project:alpha'])).toBe(1)
    expect(lines.at(-1)).toMatch(/^project:alpha: never learned from again, but its recorded episodes could not be deleted \(\w+\) and are still on disk\. Run the command again\.$/)
    // What was done is done: the scope is excluded from now on.
    expect(JSON.parse(readFileSync(join(home, 'learning', 'policy.json'), 'utf-8'))).toEqual({ projects: [], excludedProjects: ['project:alpha'] })
  })

  it('exclude of a scope that was neither named nor recorded says so (most often another spelling)', () => {
    mkdirSync(join(home, 'learning'), { recursive: true })
    writeFileSync(join(home, 'learning', 'policy.json'), JSON.stringify({ projects: ['project:alpha'] }))
    expect(cli(['exclude', 'project:Alpha'])).toBe(0)
    expect(lines.at(-1)).toMatch(/project:Alpha: never learned from again\. It was not among the scopes that may contribute and nothing was recorded for it: check its spelling against `status`\./)
    lines.length = 0
    expect(cli(['exclude', 'project:alpha'])).toBe(0)
    expect(lines.at(-1)).not.toMatch(/check its spelling/)
  })

  it('the policy is replaced by the atomic write (pinned by its text: a cut write cannot be staged here)', () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'learning', 'cli.ts'), 'utf-8')
    expect(src).toContain('atomicWrite(file, JSON.stringify(raw, null, 2))')
    expect(src).not.toMatch(/writeFileSync\(/)
  })

  it('exclude keeps what else the policy says', () => {
    mkdirSync(join(home, 'learning'), { recursive: true })
    writeFileSync(join(home, 'learning', 'policy.json'), JSON.stringify({ projects: ['project:alpha', 'project:beta'], excludedProjects: ['project:private'], content: true, train: { recipes: ['tiny-sft-cpu'] } }))
    expect(cli(['exclude', 'project:alpha'])).toBe(0)
    expect(JSON.parse(readFileSync(join(home, 'learning', 'policy.json'), 'utf-8'))).toEqual({ projects: ['project:beta'], excludedProjects: ['project:private', 'project:alpha'], content: true, train: { recipes: ['tiny-sft-cpu'] } })
  })

  it('exclude: the scope is never learned from again, its episodes are deleted, and the answer says what weights keep', () => {
    mkdirSync(join(home, 'learning'), { recursive: true })
    writeFileSync(join(home, 'learning', 'policy.json'), JSON.stringify({ projects: ['folder:c:/work/game'] }))
    const s = new EpisodeStore(home)
    s.record({ id: 'e1', taskId: 't', parentTaskId: null, attempt: 1, sessionId: 's', projectId: 'folder:c:/work/game', operation: 'task', specialist: null, harnessVersion: 'p', route: { provider: 'x', model: 'm', adapter: null }, validators: [], steps: [], at: 'now' }, { home, env: { LOCALCODE_LEARNING: 'observe' } })
    expect(cli(['exclude', 'folder:C:\\Work\\Game\\'])).toBe(0)
    const policy = JSON.parse(readFileSync(join(home, 'learning', 'policy.json'), 'utf-8'))
    expect(policy).toMatchObject({ projects: [], excludedProjects: ['folder:c:/work/game'] })
    expect(s.read().episodes).toEqual([])
    expect(lines.at(-1)).toMatch(/Weights already trained on it keep what they learned: roll back/)
  })

  it('a bad command line: usage, exit 2, nothing written', () => {
    expect(cli(['promote-everything'])).toBe(2)
    expect(existsSync(join(home, 'learning'))).toBe(false)
  })
})
