/**
 * A daemon one-shot whose engine cannot start says why in its outcome when the cause stands (final fix wave of
 * slice M2, I2): a model that cannot serve the run as configured is `REFUSED: model: <message>`, which the daemon
 * pages at once, once a day; a failure that may pass (the card or the host busy at the start, a server that crashed
 * or timed out while starting) writes nothing and stays an ordinary failure in the streak, as before.
 *
 * The record rule and the descriptor refusals are pinned against the real bootstrap in bootstrapDescriptor.test.ts;
 * here the process manager's own start failures, the daemon's reading of the outcome, and the line in engine/main.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProcessManager } from '../../llama/processManager.js'
import { evaluateSpawn, type GpuMemory, type HostMemory, type SpawnCheck } from '../../llama/hostResources.js'
import { AdapterNotFoundError, ModelNotFoundError, modelRefusal, ServerStartError } from '../../llama/errors.js'
import { MissionRunner } from '../../daemon/missionRunner.js'
import { MissionLedger } from '../../daemon/missionLedger.js'
import type { MissionConfig, TaskOutcome } from '../../daemon/types.js'

// The real ensureRunning on port 1, as processManager.test.ts runs it: nothing answers /health there, and the port
// kill reads an empty listing, so no process is ended by a test (F255).
const noPortKill = { platform: 'win32', netstat: () => '', listenerAges: async () => [], taskkill: () => { throw new Error('a test reached the port kill') }, log: () => {} }

async function startFailure(check: SpawnCheck): Promise<unknown> {
  const pm = new ProcessManager({ binaryPath: join(tmpdir(), 'no-such-llama-server.exe'), modelPath: 'm.gguf', port: 1, preSpawnCheck: async () => check })
  pm.portKill = noPortKill
  try {
    await pm.ensureRunning()
  } catch (e) {
    return e
  }
  throw new Error('the start did not fail')
}

const host: HostMemory = { totalPhysMib: 65536, availPhysMib: 40000, commitLimitMib: 100000, commitFreeMib: 60000, source: 'win32-ffi' }
const card: GpuMemory = { totalMib: 32607, usedMib: 2607, freeMib: 30000, source: 'nvidia-smi' }
const need = { commitFreeMibNeeded: 20000, vramFreeMibNeeded: 20000 }

describe('what the process manager\'s start failures are to a one-shot\'s outcome', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => { vi.restoreAllMocks() })

  it('a launch that can never fit on the card stands: REFUSED: model: with the refusal in its own words', async () => {
    const check = evaluateSpawn(host, card, { ...need, vramExpectedMib: 44669, vramDetail: 'weights 21048 MiB, attention 23621 MiB' })
    expect(check.ok).toBe(false)
    const err = await startFailure(check)
    expect(err).toBeInstanceOf(ServerStartError)
    expect(modelRefusal(err)).toMatch(/^REFUSED: model: Failed to start llama-server on port 1: refused: this launch can never fit on this card: 44669 MiB expected of 32607 MiB in all/)
  })

  it.each([
    ['VRAM held by other processes', evaluateSpawn(host, { ...card, freeMib: 4000, usedMib: 28607 }, need)],
    ['host commit charge short', evaluateSpawn({ ...host, commitFreeMib: 1200 }, card, need)],
  ])('%s may pass: no outcome is written for it', async (_what, check) => {
    expect(check.ok).toBe(false)
    const err = await startFailure(check)
    expect(err).toBeInstanceOf(ServerStartError)
    expect(modelRefusal(err)).toBeNull()
  })

  it('a GGUF or a LoRA adapter that is not there stands, by its error\'s name (residual pass, item 2)', () => {
    const gguf = new ModelNotFoundError('m', 'C:/models/m')
    expect(modelRefusal(gguf)).toBe(`REFUSED: model: ${gguf.message}`)
    const adapter = new AdapterNotFoundError('coder', 'C:/adapters/coder.gguf')
    expect(modelRefusal(adapter)).toBe('REFUSED: model: LoRA adapter \'coder\' not found at C:/adapters/coder.gguf')
  })

  it('a server that could not be started, or that died or timed out while starting, may pass too', async () => {
    expect(modelRefusal(await startFailure({ ok: true }))).toBeNull()
    expect(modelRefusal(new ServerStartError(8081, 'Process exited with code 3221225477'))).toBeNull()
    expect(modelRefusal(new ServerStartError(8081, 'Health check timed out after 300000ms'))).toBeNull()
    expect(modelRefusal(new Error('fetch failed'))).toBeNull()
    expect(modelRefusal('a string')).toBeNull()
  })
})

describe('the daemon pages a model refusal at once, and leaves a failure that may pass to the streak', () => {
  const config: MissionConfig = {
    id: 'digest', goal: 'Digest the news', leagues: [],
    triggers: [{ id: 'news', kind: 'interval', everyMinutes: 120, precheck: 'none', missedPolicy: 'skip', prompt: 'Check news' }],
    trustLadder: {}, commands: {},
  }
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cynco-model-refusal-'))
    mkdirSync(join(dir, 'digest'))
    writeFileSync(join(dir, 'digest', 'mission.json'), JSON.stringify(config), 'utf-8')
  })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  async function fireWith(outcome: TaskOutcome): Promise<any[]> {
    const published: any[] = []
    const ledger = MissionLedger.load(join(dir, 'digest'))
    ledger.setNextFire('news', new Date(2026, 5, 11, 11, 59).toISOString())
    const runner = new MissionRunner(ledger, {
      runTask: async () => outcome,
      publish: async (p: any) => { published.push(p); return true },
      publishRecommendation: async () => true,
      fetchMflSnapshot: async () => 'h', fetchRosterSnapshot: async () => 'r',
      now: () => new Date(2026, 5, 11, 12, 0, 0),
    } as any)
    await runner.tick()
    expect(ledger.recentRuns(1)[0].ok).toBe(false)
    return published
  }

  it('REFUSED: model: pages once, at normal priority, with the refusal', async () => {
    const error = "REFUSED: model: model 'q' has no qualification record for llama.cpp build b9529 on this PC (no record at Q). Measure it at a terminal: bun --no-install scripts/cynco-qualify.mjs default"
    expect(await fireWith({ ok: false, summary: '', recommendations: [], error })).toEqual([{ title: 'CynCo refused a run of mission digest', message: error }])
  })

  it('a start that failed for a reason that may pass is not paged on its first failure', async () => {
    expect(await fireWith({ ok: false, summary: '', recommendations: [], error: 'Engine exited with code 1' })).toEqual([])
  })
})

describe('engine/main.ts writes the refusal to a one-shot\'s outcome when the bootstrap throws', () => {
  it('the one bootstrap call sits in a try whose catch writes modelRefusal(err) to the outcome, then throws on', () => {
    const src = readFileSync(join(process.cwd(), 'engine', 'main.ts'), 'utf8')
    expect(src.match(/bootstrapProvider\(config\)/g)).toHaveLength(1)
    expect(src).toMatch(/try \{\s*booted = await bootstrapProvider\(config\)\s*\} catch \(err\) \{[\s\S]*?const refused = modelRefusal\(err\)[\s\S]*?if \(oneShotTask && refused\)[\s\S]*?writeOutcome\(oneShotTask\.outcomePath, \{ ok: false, summary: '', recommendations: \[\], error: refused \}\)[\s\S]*?throw err\s*\}/)
  })
})
