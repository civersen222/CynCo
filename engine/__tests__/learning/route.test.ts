/**
 * From an approved candidate to a routed call (engine/learning/route.ts): residency only for the approved file the
 * server holds, checked; routing only for a resident active version and only with learning on; and the real loop's
 * compaction naming the specialist's adapter, or neutral, and recording the route it took.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cyncoHome } from '../../paths.js'
import { Candidates, type Registry } from '../../learning/candidates.js'
import { adoptOnCheck, adoptResident, routeFor } from '../../learning/route.js'
import { EpisodeStore, scopeOf } from '../../learning/episodes.js'
import { COMPACTION } from '../../learning/compactionEpisodes.js'
import { add, makeLoop, removeTempDirs, tempDir } from '../session/resumeHarness.js'
import type { CompletionRequest, ModelCapabilities, Provider } from '../../provider.js'

const T = 1_766_000_000_000
const SHA = 'a'.repeat(64)
let home: string
const saved = process.env.LOCALCODE_LEARNING
beforeEach(() => { home = cyncoHome(); rmSync(join(home, 'learning'), { recursive: true, force: true }) })
afterEach(() => {
  if (saved === undefined) delete process.env.LOCALCODE_LEARNING; else process.env.LOCALCODE_LEARNING = saved
  vi.unstubAllGlobals(); vi.restoreAllMocks()
  rmSync(join(home, 'learning'), { recursive: true, force: true })
  removeTempDirs()
})

const ok = (r: Registry | string): Registry => { if (typeof r === 'string') throw new Error(r); return r }
/** A version taken to approved and waiting for the next start. */
function approved(c: Candidates, key: string, sha = SHA) {
  ok(c.register({ key, specialist: 'compactor', sha256: sha, parent: 'qwen4@b13267', scope: 'compaction' }, { now: T, expect: c.read().revision }))
  for (const to of ['evaluated', 'recommended'] as const) ok(c.move(key, to, { now: T, expect: c.read().revision, by: 'learning', why: 'step' }))
  ok(c.move(key, 'approved', { now: T, expect: c.read().revision, by: 'owner', why: 'yes', approval: { sha256: sha, scope: 'compaction' } }))
  ok(c.move(key, 'pending-reload', { now: T, expect: c.read().revision, by: 'learning', why: 'registered for the next start' }))
}

describe('residency: only the approved file the server holds, checked', () => {
  it('the approved version whose file the server holds becomes resident and active; another file, a missing key, an unapproved one do not', () => {
    const c = new Candidates(home)
    approved(c, 'compactor.v1')
    approved(new Candidates(home), 'compactor.v2', 'b'.repeat(64))
    ok(c.register({ key: 'compactor.v3', specialist: 'compactor', sha256: 'c'.repeat(64), parent: 'p', scope: 'compaction' }, { now: T, expect: c.read().revision }))
    const r = adoptResident(home, { generation: 'g7', baseId: 'qwen4', adapters: [{ key: 'compactor.v1', sha256: SHA }, { key: 'compactor.v2', sha256: 'f'.repeat(64) }, { key: 'compactor.v3', sha256: 'c'.repeat(64) }] }, { now: T + 1 })
    expect(r.resident).toEqual(['compactor.v1'])
    expect(r.skipped).toEqual([{ key: 'compactor.v2', why: 'the file the server holds is not the approved one' }])
    expect(c.read().versions['compactor.v3'].state).toBe('trained')
    expect(c.read().active.compactor.key).toBe('compactor.v1')
  })

  it('an approval is enough: the approved version the server then holds becomes resident, with both steps in its history; a recommended one never does', () => {
    const c = new Candidates(home)
    ok(c.register({ key: 'compactor.v1', specialist: 'compactor', sha256: SHA, parent: 'p', scope: 'compaction' }, { now: T, expect: c.read().revision }))
    for (const to of ['evaluated', 'recommended'] as const) ok(c.move('compactor.v1', to, { now: T, expect: c.read().revision, by: 'learning', why: 'step' }))
    const held = { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor.v1', sha256: SHA }] }
    expect(adoptResident(home, held, { now: T + 1 })).toEqual({ resident: [], skipped: [], mismatched: [] })
    expect(c.read().versions['compactor.v1'].state).toBe('recommended')
    ok(c.move('compactor.v1', 'approved', { now: T + 2, expect: c.read().revision, by: 'owner', why: 'yes', approval: { sha256: SHA, scope: 'compaction' } }))
    expect(adoptResident(home, held, { now: T + 3 }).resident).toEqual(['compactor.v1'])
    expect(c.read().versions['compactor.v1'].history.slice(-2).map(h => h.to)).toEqual(['pending-reload', 'resident'])
    expect(c.read().active.compactor.key).toBe('compactor.v1')
  })

  it('a key the server does not hold waits, and says why', () => {
    approved(new Candidates(home), 'compactor.v1')
    expect(adoptResident(home, { generation: 'g1', baseId: 'b', adapters: [] }, { now: T }).skipped).toEqual([{ key: 'compactor.v1', why: 'the server does not hold it (is it in adapters.yaml?)' }])
  })
})

describe('a version in use is held to its approved file at every start (the reviews of 2026-12-23)', () => {
  const OTHER = 'f'.repeat(64)
  const start = (gen: string, adapters: Array<{ key: string; sha256: string }>, now: number) => adoptResident(home, { generation: gen, baseId: 'b', adapters }, { now })

  it('the key now names another file: the version is set back to waiting, nothing routes to it, and it is said', () => {
    approved(new Candidates(home), 'compactor.v1')
    expect(start('g7', [{ key: 'compactor.v1', sha256: SHA }], T).resident).toEqual(['compactor.v1'])
    // The owner's adapters.yaml is changed to name another file under the same key; the engine is started again.
    expect(start('g8', [{ key: 'compactor.v1', sha256: OTHER }], T + 1)).toEqual({ resident: [], skipped: [], mismatched: ['compactor.v1'] })
    const c = new Candidates(home)
    expect(c.read().versions['compactor.v1']).toMatchObject({ state: 'pending-reload' })
    expect(c.read().versions['compactor.v1'].history.at(-1)).toMatchObject({ from: 'resident', by: 'server', why: expect.stringMatching(/holds another file under this key \(g8\)/) })
    expect(routeFor('compaction', { home, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ adapter: null, sha256: null, why: 'compactor.v1 is pending-reload, not resident' })
  })

  it('it costs a restart, not the version: at a start that holds the approved file again it serves again', () => {
    approved(new Candidates(home), 'compactor.v1')
    start('g7', [{ key: 'compactor.v1', sha256: SHA }], T)
    start('g8', [{ key: 'compactor.v1', sha256: OTHER }], T + 1)
    // Still the wrong file: it waits, and says why.
    expect(start('g9', [{ key: 'compactor.v1', sha256: OTHER }], T + 2)).toEqual({ resident: [], skipped: [{ key: 'compactor.v1', why: 'the file the server holds is not the approved one' }], mismatched: [] })
    // The yaml is corrected.
    expect(start('g10', [{ key: 'compactor.v1', sha256: SHA }], T + 3)).toEqual({ resident: ['compactor.v1'], skipped: [], mismatched: [] })
    expect(new Candidates(home).read().versions['compactor.v1']).toMatchObject({ state: 'resident', generation: 'g10' })
    expect(routeFor('compaction', { home, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ adapter: 'compactor.v1', sha256: SHA, why: null })
  })

  it('a specialist the owner disabled meanwhile stays neutral when its version comes back', () => {
    const c = new Candidates(home)
    approved(c, 'compactor.v1')
    start('g7', [{ key: 'compactor.v1', sha256: SHA }], T)
    start('g8', [{ key: 'compactor.v1', sha256: OTHER }], T + 1)
    ok(c.disable('compactor', { now: T + 2, expect: c.read().revision, why: 'the owner said stop' }))
    expect(start('g9', [{ key: 'compactor.v1', sha256: SHA }], T + 3).resident).toEqual(['compactor.v1'])
    expect(c.read().versions['compactor.v1'].state).toBe('resident')
    expect(c.read().active.compactor.key).toBeNull()
    expect(routeFor('compaction', { home, env: { LOCALCODE_LEARNING: 'observe' } }).adapter).toBeNull()
  })

  it('a version that comes back never displaces one the owner approved after it', () => {
    const c = new Candidates(home, 0)
    approved(c, 'compactor.v1')
    start('g7', [{ key: 'compactor.v1', sha256: SHA }], T)
    start('g8', [{ key: 'compactor.v1', sha256: OTHER }], T + 1)
    // A newer version is approved and becomes resident while v1 waits.
    const B = 'b'.repeat(64)
    ok(c.register({ key: 'compactor.v2', specialist: 'compactor', sha256: B, parent: 'p', scope: 'compaction' }, { now: T + 2, expect: c.read().revision }))
    for (const to of ['evaluated', 'recommended'] as const) ok(c.move('compactor.v2', to, { now: T + 2, expect: c.read().revision, by: 'learning', why: 'step' }))
    ok(c.move('compactor.v2', 'approved', { now: T + 60_000, expect: c.read().revision, by: 'owner', why: 'yes', approval: { sha256: B, scope: 'compaction' } }))
    // Seven hours on (a new active version is not taken within the cooldown of the last one).
    const HOUR = 3_600_000
    expect(start('g9', [{ key: 'compactor.v2', sha256: B }], T + 7 * HOUR).resident).toEqual(['compactor.v2'])
    // Later both files are in the yaml: the older approval does not take the specialist back.
    const r = start('g10', [{ key: 'compactor.v1', sha256: SHA }, { key: 'compactor.v2', sha256: B }], T + 14 * HOUR)
    expect(r).toEqual({ resident: [], skipped: [{ key: 'compactor.v1', why: 'compactor.v2, approved later, is resident' }], mismatched: [] })
    expect(c.read().active.compactor.key).toBe('compactor.v2')
    expect(Object.values(c.read().versions).filter(v => v.state === 'resident').map(v => v.key)).toEqual(['compactor.v2'])
  })

  it('a start that does not hold the key at all, or holds the same file, changes nothing', () => {
    approved(new Candidates(home), 'compactor.v1')
    start('g7', [{ key: 'compactor.v1', sha256: SHA }], T)
    const before = readFileSync(join(home, 'learning', 'candidates.json'), 'utf-8')
    expect(start('g8', [], T + 1)).toEqual({ resident: [], skipped: [], mismatched: [] })
    expect(start('g9', [{ key: 'compactor.v1', sha256: SHA }], T + 2)).toEqual({ resident: [], skipped: [], mismatched: [] })
    expect(readFileSync(join(home, 'learning', 'candidates.json'), 'utf-8')).toBe(before)
  })

  it('with learning off the engine\'s check reads nothing and writes nothing; with it on it adopts; and the engine calls that', () => {
    approved(new Candidates(home), 'compactor.v1')
    const before = readFileSync(join(home, 'learning', 'candidates.json'), 'utf-8')
    const checked = { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor.v1', sha256: SHA }] }
    for (const env of [{}, { LOCALCODE_LEARNING: '' }, { LOCALCODE_LEARNING: 'off' }, { LOCALCODE_LEARNING: 'yes' }]) {
      expect(adoptOnCheck(home, checked, { now: T, env })).toBeNull()
    }
    expect(readFileSync(join(home, 'learning', 'candidates.json'), 'utf-8')).toBe(before)
    expect(adoptOnCheck(home, checked, { now: T, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ resident: ['compactor.v1'], skipped: [], mismatched: [] })
    // The wiring: the process manager's hook is this function, set before the check is replayed.
    const main = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'main.ts'), 'utf-8')
    const hook = main.indexOf('pm.onAdaptersVerified = (v: VerifiedAdapters) => {')
    expect(hook).toBeGreaterThan(0)
    expect(main.slice(hook, hook + 400)).toContain('const r = adoptOnCheck(cyncoHome(), v, { now: Date.now() })')
    expect(main.indexOf('pm.replayAdaptersVerified?.()')).toBeGreaterThan(hook)
  })

  it('two approved versions of one specialist: the one approved later is taken, the other waits and says why', () => {
    const c = new Candidates(home, 0)
    approved(c, 'compactor.v1')
    // Approved a minute later.
    ok(c.register({ key: 'compactor.v2', specialist: 'compactor', sha256: 'b'.repeat(64), parent: 'p', scope: 'compaction' }, { now: T, expect: c.read().revision }))
    for (const to of ['evaluated', 'recommended'] as const) ok(c.move('compactor.v2', to, { now: T, expect: c.read().revision, by: 'learning', why: 'step' }))
    ok(c.move('compactor.v2', 'approved', { now: T + 60_000, expect: c.read().revision, by: 'owner', why: 'yes', approval: { sha256: 'b'.repeat(64), scope: 'compaction' } }))
    const r = adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor.v1', sha256: SHA }, { key: 'compactor.v2', sha256: 'b'.repeat(64) }] }, { now: T + 120_000 })
    expect(r.resident).toEqual(['compactor.v2'])
    expect(r.skipped).toEqual([{ key: 'compactor.v1', why: 'a version of compactor approved later was taken' }])
    expect(c.read().active.compactor.key).toBe('compactor.v2')
  })
})

describe('routing', () => {
  const resident = () => { approved(new Candidates(home), 'compactor.v1'); adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor.v1', sha256: SHA }] }, { now: T }) }

  it('learning off: neutral, whatever the registry holds', () => {
    resident()
    expect(routeFor('compaction', { home, env: {} })).toEqual({ adapter: null, sha256: null, why: null })
    // With the key goes the approved file's hash: the server names the adapter only while it holds that file.
    expect(routeFor('compaction', { home, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ adapter: 'compactor.v1', sha256: SHA, why: null })
  })

  it('no specialist for the operation, or none active: neutral', () => {
    expect(routeFor('compaction', { home, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ adapter: null, sha256: null, why: null })
    resident()
    expect(routeFor('planning', { home, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ adapter: null, sha256: null, why: null })
    // A name every object has is no operation.
    expect(routeFor('constructor', { home, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ adapter: null, sha256: null, why: null })
  })

  it('an active entry naming a version that is not resident (a registry edited by hand, or left mid-change): neutral, and said', () => {
    resident()
    const c = new Candidates(home)
    const r = c.read()
    r.versions['compactor.v1'].state = 'revoked'
    writeFileSync(c.file, JSON.stringify(r))
    expect(routeFor('compaction', { home, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ adapter: null, sha256: null, why: 'compactor.v1 is revoked, not resident' })
  })

  it('disabled or rolled back: neutral at once', () => {
    resident()
    const c = new Candidates(home)
    ok(c.disable('compactor', { now: T + 1, expect: c.read().revision, why: 'the owner said stop' }))
    expect(routeFor('compaction', { home, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ adapter: null, sha256: null, why: null })
  })
})

describe('the real loop\'s compaction', () => {
  /** A provider that answers as the llama.cpp provider would: the neutral list, and one checked adapter or none. */
  function llamaLike(holds: string | null | (() => string | null), heldSha: string = SHA, ready?: () => void): Provider {
    return {
      name: 'llama-cpp',
      async healthCheck() { return true },
      async listModels() { return [] },
      async probeCapabilities(): Promise<ModelCapabilities> { return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true } },
      async complete() { throw new Error('not used') },
      async *stream(_r: CompletionRequest) { /* not used */ },
      async ready() { ready?.() },
      serverHeaders: () => ({}),
      neutralLora: () => [{ id: 4, scale: 0 }, { id: 7, scale: 0 }],
      // As the process manager answers: only for the key it holds, and only as the file that was checked.
      loraFor: (key: string, sha256?: string) => (key === (typeof holds === 'function' ? holds() : holds) && (sha256 === undefined || sha256 === heldSha) ? [{ id: 4, scale: 0 }, { id: 7, scale: 0.75 }] : undefined),
    } as unknown as Provider
  }

  async function compactOnce(holds: string | null | (() => string | null), heldSha: string = SHA, ready?: () => void): Promise<{ bodies: any[]; loop: any; cwd: string }> {
    const cwd = tempDir('route-loop-')
    const loop: any = makeLoop({ cwd, provider: llamaLike(holds, heldSha, ready) })
    loop.config.provider = 'llama-cpp'
    loop.config.port = 1
    for (let i = 0; i < 12; i++) add(loop, { role: i % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `msg ${i}. ${'x'.repeat(200)}` }] })
    const bodies: any[] = []
    vi.stubGlobal('fetch', async (url: unknown, init?: { body?: string }) => {
      if (!String(url).endsWith('/v1/chat/completions')) return new Response('', { status: 404 })
      bodies.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ choices: [{ message: { content: 'THE SUMMARY' } }] }), { status: 200 })
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await loop.compactOnRequest('compact')
    return { bodies, loop, cwd }
  }

  function policyFor(cwd: string) {
    mkdirSync(join(home, 'learning'), { recursive: true })
    writeFileSync(join(home, 'learning', 'policy.json'), JSON.stringify({ projects: [scopeOf({ projectSlug: null, cwd })] }))
  }

  it('a resident specialist the server holds: the summary request names it at its scale, the rest at zero', async () => {
    process.env.LOCALCODE_LEARNING = 'observe'
    approved(new Candidates(home), 'compactor.v1')
    adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor.v1', sha256: SHA }] }, { now: T })
    const { bodies } = await compactOnce('compactor.v1')
    expect(bodies).toHaveLength(1)
    expect(bodies[0].lora).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0.75 }])
  }, 30000)

  it('the episode of a routed compaction names its adapter', async () => {
    process.env.LOCALCODE_LEARNING = 'observe'
    approved(new Candidates(home), 'compactor.v1')
    adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor.v1', sha256: SHA }] }, { now: T })
    const cwd = tempDir('route-scope-')
    const loop: any = makeLoop({ cwd, provider: llamaLike('compactor.v1') })
    loop.config.provider = 'llama-cpp'
    loop.config.port = 1
    policyFor(cwd)
    for (let i = 0; i < 12; i++) add(loop, { role: i % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `msg ${i}. ${'x'.repeat(200)}` }] })
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ choices: [{ message: { content: 'THE SUMMARY' } }] }), { status: 200 }))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await loop.compactOnRequest('compact')
    const e = new EpisodeStore(home).read().episodes.find(x => x.operation === COMPACTION)
    expect(e?.route.adapter).toBe('compactor.v1')
  }, 30000)

  it('the server does not hold it now (another generation): neutral, and said', async () => {
    process.env.LOCALCODE_LEARNING = 'observe'
    approved(new Candidates(home), 'compactor.v1')
    adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor.v1', sha256: SHA }] }, { now: T })
    const { bodies } = await compactOnce(null)
    expect(bodies[0].lora).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0 }])
  }, 30000)

  it('the adapter is asked for when the request is sent: a model loaded for this very request is routed, one gone by then is not', async () => {
    process.env.LOCALCODE_LEARNING = 'observe'
    approved(new Candidates(home), 'compactor.v1')
    adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor.v1', sha256: SHA }] }, { now: T })
    // A cold lazy engine: the server holds nothing until `ready` has loaded the model.
    let held: string | null = null
    const cold = await compactOnce(() => held, SHA, () => { held = 'compactor.v1' })
    expect(cold.bodies[0].lora).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0.75 }])
    // The reverse: held when the compaction began, restarted without it before the request left.
    held = 'compactor.v1'
    const gone = await compactOnce(() => held, SHA, () => { held = null })
    expect(gone.bodies[0].lora).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0 }])
  }, 30000)

  it('the server holds the key as another file than the approved one: neutral', async () => {
    process.env.LOCALCODE_LEARNING = 'observe'
    approved(new Candidates(home), 'compactor.v1')
    adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor.v1', sha256: SHA }] }, { now: T })
    const { bodies } = await compactOnce('compactor.v1', 'f'.repeat(64))
    expect(bodies[0].lora).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0 }])
  }, 30000)

  it('learning off: every request neutral, as before', async () => {
    delete process.env.LOCALCODE_LEARNING
    approved(new Candidates(home), 'compactor.v1')
    adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor.v1', sha256: SHA }] }, { now: T })
    const { bodies } = await compactOnce('compactor.v1')
    expect(bodies[0].lora).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0 }])
  }, 30000)
})
