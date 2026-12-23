/**
 * The owner's controls at a terminal (engine/learning/cli.ts): what it says comes from the records, and each control
 * does exactly what it says, refused by name when it may not.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run } from '../../learning/cli.js'
import { Candidates } from '../../learning/candidates.js'
import { EpisodeStore } from '../../learning/episodes.js'
import { adoptResident } from '../../learning/route.js'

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
    expect(lines.join('\n')).toMatch(/learning: off \(LOCALCODE_LEARNING unset\)/)
    expect(lines.join('\n')).toMatch(/scopes that may contribute: none/)
    expect(lines.join('\n')).toMatch(/night training: LOCALCODE_LEARNING is not train/)
    expect(lines.join('\n')).toMatch(/routes: every operation neutral/)
    lines = []
    expect(cli(['learned'])).toBe(0)
    expect(lines.join('\n')).toMatch(/Nothing learned serves: every operation runs on the base model/)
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
    recommended('compactor-v1')
    expect(cli(['approve', 'compactor-v1', '--sha', 'b'.repeat(64), '--scope', 'compaction'])).toBe(1)
    expect(lines.at(-1)).toMatch(/refused: .*stale/)
    expect(cli(['approve', 'compactor-v1', '--sha', SHA, '--scope', 'compaction'])).toBe(0)
    expect(lines.at(-1)).toMatch(/serves only after the next engine start/)
    expect(new Candidates(home).read().versions['compactor-v1']).toMatchObject({ state: 'approved', history: expect.arrayContaining([expect.objectContaining({ to: 'approved', why: 'approved at the terminal for compaction' })]) })
    expect(lines.at(-1)).toMatch(/adapters\.yaml/)
    expect(cli(['approve', 'compactor-v1'])).toBe(2)
  })

  it('hold: a recommended version is rejected and stays so', () => {
    recommended('compactor-v1')
    expect(cli(['hold', 'compactor-v1', '--why', 'not on my long sessions'])).toBe(0)
    expect(new Candidates(home).read().versions['compactor-v1'].state).toBe('rejected')
  })

  it('disable and rollback: neutral at once, and what serves says so', () => {
    recommended('compactor-v1')
    cli(['approve', 'compactor-v1', '--sha', SHA, '--scope', 'compaction'])
    const c = new Candidates(home)
    c.move('compactor-v1', 'pending-reload', { now: T, expect: c.read().revision, by: 'learning', why: 'registered' })
    adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor-v1', sha256: SHA }] }, { now: T })
    lines = []
    cli(['learned'])
    expect(lines.join('\n')).toMatch(/compactor runs on compactor-v1, approved by you .* resident on g7/)
    expect(cli(['disable', 'compactor'])).toBe(0)
    expect(new Candidates(home).read().active.compactor.key).toBeNull()
    expect(cli(['disable', 'compactor'])).toBe(1)
    expect(lines.at(-1)).toMatch(/refused: compactor is neutral already/)
    // And back: the version is still resident, so it can be used again.
    expect(cli(['enable', 'compactor', 'compactor-v1'])).toBe(0)
    expect(lines.at(-1)).toMatch(/compactor runs on compactor-v1 again/)
    expect(new Candidates(home).read().active.compactor.key).toBe('compactor-v1')
    expect(cli(['enable', 'compactor'])).toBe(2)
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
