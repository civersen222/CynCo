/**
 * From an approved candidate to a routed call (engine/learning/route.ts): residency only for the approved file the
 * server holds, checked; routing only for a resident active version and only with learning on; and the real loop's
 * compaction naming the specialist's adapter, or neutral, and recording the route it took.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cyncoHome } from '../../paths.js'
import { Candidates, type Registry } from '../../learning/candidates.js'
import { adoptResident, routeFor } from '../../learning/route.js'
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
    approved(c, 'compactor-v1')
    approved(new Candidates(home), 'compactor-v2', 'b'.repeat(64))
    ok(c.register({ key: 'compactor-v3', specialist: 'compactor', sha256: 'c'.repeat(64), parent: 'p', scope: 'compaction' }, { now: T, expect: c.read().revision }))
    const r = adoptResident(home, { generation: 'g7', baseId: 'qwen4', adapters: [{ key: 'compactor-v1', sha256: SHA }, { key: 'compactor-v2', sha256: 'f'.repeat(64) }, { key: 'compactor-v3', sha256: 'c'.repeat(64) }] }, { now: T + 1 })
    expect(r.resident).toEqual(['compactor-v1'])
    expect(r.skipped).toEqual([{ key: 'compactor-v2', why: 'the file the server holds is not the approved one' }])
    expect(c.read().versions['compactor-v3'].state).toBe('trained')
    expect(c.read().active.compactor.key).toBe('compactor-v1')
  })

  it('an approval is enough: the approved version the server then holds becomes resident, with both steps in its history; a recommended one never does', () => {
    const c = new Candidates(home)
    ok(c.register({ key: 'compactor-v1', specialist: 'compactor', sha256: SHA, parent: 'p', scope: 'compaction' }, { now: T, expect: c.read().revision }))
    for (const to of ['evaluated', 'recommended'] as const) ok(c.move('compactor-v1', to, { now: T, expect: c.read().revision, by: 'learning', why: 'step' }))
    const held = { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor-v1', sha256: SHA }] }
    expect(adoptResident(home, held, { now: T + 1 })).toEqual({ resident: [], skipped: [] })
    expect(c.read().versions['compactor-v1'].state).toBe('recommended')
    ok(c.move('compactor-v1', 'approved', { now: T + 2, expect: c.read().revision, by: 'owner', why: 'yes', approval: { sha256: SHA, scope: 'compaction' } }))
    expect(adoptResident(home, held, { now: T + 3 }).resident).toEqual(['compactor-v1'])
    expect(c.read().versions['compactor-v1'].history.slice(-2).map(h => h.to)).toEqual(['pending-reload', 'resident'])
    expect(c.read().active.compactor.key).toBe('compactor-v1')
  })

  it('a key the server does not hold waits, and says why', () => {
    approved(new Candidates(home), 'compactor-v1')
    expect(adoptResident(home, { generation: 'g1', baseId: 'b', adapters: [] }, { now: T }).skipped).toEqual([{ key: 'compactor-v1', why: 'the server does not hold it (is it in adapters.yaml?)' }])
  })
})

describe('routing', () => {
  const resident = () => { approved(new Candidates(home), 'compactor-v1'); adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor-v1', sha256: SHA }] }, { now: T }) }

  it('learning off: neutral, whatever the registry holds', () => {
    resident()
    expect(routeFor('compaction', { home, env: {} })).toEqual({ adapter: null, why: null })
    expect(routeFor('compaction', { home, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ adapter: 'compactor-v1', why: null })
  })

  it('no specialist for the operation, or none active: neutral', () => {
    expect(routeFor('compaction', { home, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ adapter: null, why: null })
    resident()
    expect(routeFor('planning', { home, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ adapter: null, why: null })
  })

  it('an active entry naming a version that is not resident (a registry edited by hand, or left mid-change): neutral, and said', () => {
    resident()
    const c = new Candidates(home)
    const r = c.read()
    r.versions['compactor-v1'].state = 'revoked'
    writeFileSync(c.file, JSON.stringify(r))
    expect(routeFor('compaction', { home, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ adapter: null, why: 'compactor-v1 is revoked, not resident' })
  })

  it('disabled or rolled back: neutral at once', () => {
    resident()
    const c = new Candidates(home)
    ok(c.disable('compactor', { now: T + 1, expect: c.read().revision, why: 'the owner said stop' }))
    expect(routeFor('compaction', { home, env: { LOCALCODE_LEARNING: 'observe' } })).toEqual({ adapter: null, why: null })
  })
})

describe('the real loop\'s compaction', () => {
  /** A provider that answers as the llama.cpp provider would: the neutral list, and one checked adapter or none. */
  function llamaLike(holds: string | null): Provider {
    return {
      name: 'llama-cpp',
      async healthCheck() { return true },
      async listModels() { return [] },
      async probeCapabilities(): Promise<ModelCapabilities> { return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true } },
      async complete() { throw new Error('not used') },
      async *stream(_r: CompletionRequest) { /* not used */ },
      async ready() {},
      serverHeaders: () => ({}),
      neutralLora: () => [{ id: 4, scale: 0 }, { id: 7, scale: 0 }],
      loraFor: (key: string) => (key === holds ? [{ id: 4, scale: 0 }, { id: 7, scale: 0.75 }] : undefined),
    } as unknown as Provider
  }

  async function compactOnce(holds: string | null): Promise<{ bodies: any[]; loop: any; cwd: string }> {
    const cwd = tempDir('route-loop-')
    const loop: any = makeLoop({ cwd, provider: llamaLike(holds) })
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
    approved(new Candidates(home), 'compactor-v1')
    adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor-v1', sha256: SHA }] }, { now: T })
    const { bodies } = await compactOnce('compactor-v1')
    expect(bodies).toHaveLength(1)
    expect(bodies[0].lora).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0.75 }])
  }, 30000)

  it('the episode of a routed compaction names its adapter', async () => {
    process.env.LOCALCODE_LEARNING = 'observe'
    approved(new Candidates(home), 'compactor-v1')
    adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor-v1', sha256: SHA }] }, { now: T })
    const cwd = tempDir('route-scope-')
    const loop: any = makeLoop({ cwd, provider: llamaLike('compactor-v1') })
    loop.config.provider = 'llama-cpp'
    loop.config.port = 1
    policyFor(cwd)
    for (let i = 0; i < 12; i++) add(loop, { role: i % 2 ? 'assistant' : 'user', content: [{ type: 'text', text: `msg ${i}. ${'x'.repeat(200)}` }] })
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ choices: [{ message: { content: 'THE SUMMARY' } }] }), { status: 200 }))
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await loop.compactOnRequest('compact')
    const e = new EpisodeStore(home).read().episodes.find(x => x.operation === COMPACTION)
    expect(e?.route.adapter).toBe('compactor-v1')
  }, 30000)

  it('the server does not hold it now (another generation): neutral, and said', async () => {
    process.env.LOCALCODE_LEARNING = 'observe'
    approved(new Candidates(home), 'compactor-v1')
    adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor-v1', sha256: SHA }] }, { now: T })
    const { bodies } = await compactOnce(null)
    expect(bodies[0].lora).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0 }])
  }, 30000)

  it('learning off: every request neutral, as before', async () => {
    delete process.env.LOCALCODE_LEARNING
    approved(new Candidates(home), 'compactor-v1')
    adoptResident(home, { generation: 'g7', baseId: 'b', adapters: [{ key: 'compactor-v1', sha256: SHA }] }, { now: T })
    const { bodies } = await compactOnce('compactor-v1')
    expect(bodies[0].lora).toEqual([{ id: 4, scale: 0 }, { id: 7, scale: 0 }])
  }, 30000)
})
