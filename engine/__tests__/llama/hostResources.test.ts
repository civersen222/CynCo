import { describe, it, expect, afterAll, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkSpawn, evaluateSpawn, parseNvidiaSmiGpuLine, parseProcessMemory, readHostMemory, readProcessMemory, spawnRequirementFor, type HostMemory, type GpuMemory, type Placement } from '../../llama/hostResources.js'
import { MEASURED_DEFAULT_COST, checkpointCostFromMeta, worstCheckpointMib } from '../../llama/checkpointCost.js'
import { QWEN4 } from '../helpers/ggufBytes.js'

const host = (commitFreeMib: number): HostMemory => ({ totalPhysMib: 65126, availPhysMib: 15872, commitLimitMib: 154829, commitFreeMib, source: 'win32-ffi' })
const gpu = (freeMib: number): GpuMemory => ({ totalMib: 32607, usedMib: 32607 - freeMib, freeMib, source: 'nvidia-smi' })
const unavailableHost: HostMemory = { totalPhysMib: 0, availPhysMib: 0, commitLimitMib: 0, commitFreeMib: 0, source: 'unavailable' }
const unavailableGpu: GpuMemory = { totalMib: 0, usedMib: 0, freeMib: 0, source: 'unavailable' }

describe('spawnRequirementFor', () => {
  it('asks for two worst-case checkpoint states plus a margin of host commit, and the model file plus a margin of VRAM', () => {
    const req = spawnRequirementFor({ ctxSize: 131072, modelFileBytes: 19694390752, cost: MEASURED_DEFAULT_COST })
    // worst checkpoint at 131072 = 149.65 + 131072*4.02/1024 = 664.3 MiB; x2 + 4096 margin.
    expect(req.commitFreeMibNeeded).toBeCloseTo(2 * 664.3 + 4096, 0)
    expect(req.vramFreeMibNeeded).toBeCloseTo(19694390752 / 2 ** 20 + 2048, 0)
  })
})

describe('evaluateSpawn', () => {
  const req = { commitFreeMibNeeded: 5425, vramFreeMibNeeded: 20831 }
  it('passes when both are ample', () => {
    expect(evaluateSpawn(host(90000), gpu(30000), req)).toEqual({ ok: true })
  })
  it('refuses on exhausted commit charge and names the numbers (F140)', () => {
    const r = evaluateSpawn(host(1200), gpu(30000), req, 'firefox.exe 209.1 GB, llama-server.exe 38.8 GB, python.exe 6.9 GB')
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toMatch(/commit/i)
      expect(r.reason).toContain('1200')
      expect(r.reason).toContain('5425')
      expect(r.reason).toContain('firefox.exe')
    }
  })
  it('refuses when foreign VRAM leaves less than the model needs', () => {
    const r = evaluateSpawn(host(90000), gpu(12000), req)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/VRAM/)
  })
  it('never refuses on a reading it does not have', () => {
    expect(evaluateSpawn(unavailableHost, unavailableGpu, req)).toEqual({ ok: true })
    expect(evaluateSpawn(host(90000), unavailableGpu, req)).toEqual({ ok: true })
  })
})

describe('parseNvidiaSmiGpuLine', () => {
  it('parses the csv,noheader,nounits line', () => {
    expect(parseNvidiaSmiGpuLine('32607, 10248, 21940')).toEqual({ totalMib: 32607, usedMib: 10248, freeMib: 21940, source: 'nvidia-smi' })
  })
  it('returns unavailable on garbage', () => {
    expect(parseNvidiaSmiGpuLine('No devices were found').source).toBe('unavailable')
  })
})

// The kernel32 path needs bun:ffi, which vitest's Node does not have, so it is run the way the engine
// runs it: in a `bun` child, as processTreeJob.test.ts and containmentLauncher.test.ts run theirs.
// Until 2026-11-24 this test asked whether vitest itself was Bun, which it never is, and so never ran.
// Bun is found through the shell once, because on this PC `bun` on PATH is npm's bun.cmd shim, and asked
// for its own executable; the probe below then starts that executable directly. Through the shell a
// timeout would kill only cmd.exe and leave bun.exe running (F210); started directly, the timeout ends
// the one process the probe is. The lookup has a timeout of its own so a hung bun cannot hang collection.
const onWindows = process.platform === 'win32'
function findBunExe(): string | null {
  const r = spawnSync('bun', ['--print', 'process.execPath'], { encoding: 'utf-8', shell: true, windowsHide: true, timeout: 15_000 })
  const exe = r.status === 0 ? r.stdout.trim().split(/\r?\n/).pop() ?? '' : ''
  return exe !== '' && existsSync(exe) ? exe : null
}
const bunExe = onWindows ? findBunExe() : null
const kernel32Skip = !onWindows
  ? 'not Windows: there is no kernel32 to read through'
  : bunExe === null ? 'bun is not on PATH (or did not name its executable within 15 s), so the bun:ffi path the engine uses could not be run' : null
if (kernel32Skip) console.log(`[hostResources] SKIPPED the kernel32 reading: ${kernel32Skip}`)
const probeDirs: string[] = []
afterAll(() => { for (const d of probeDirs) rmSync(d, { recursive: true, force: true }) })

describe('readHostMemory', () => {
  const underBun = typeof (globalThis as any).Bun !== 'undefined' && typeof (globalThis as any).Bun.version === 'string'
  it.skipIf(kernel32Skip !== null)('reads real numbers through kernel32 under Bun', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cynco-hostmem-'))
    probeDirs.push(dir)
    const script = join(dir, 'probe.ts')
    // The module under test by its absolute path, found from this file rather than the working directory
    // (vitest may be started elsewhere with --root), forward slashes, so the child imports this checkout's copy.
    const target = fileURLToPath(new URL('../../llama/hostResources.ts', import.meta.url)).replace(/\\/g, '/')
    writeFileSync(script, `import { readHostMemory } from ${JSON.stringify(target)}\nconsole.log(JSON.stringify(await readHostMemory()))\n`)
    const run = spawnSync(bunExe!, [script], { encoding: 'utf-8', windowsHide: true, timeout: 50_000 })
    expect(run.status, `bun did not run the probe:\n${run.stdout}\n${run.stderr}`).toBe(0)
    const m = JSON.parse(run.stdout.trim().split('\n').pop()!) as HostMemory
    expect(m.source, JSON.stringify(m)).toBe('win32-ffi')
    expect(m.totalPhysMib).toBeGreaterThan(0)
    expect(m.availPhysMib).toBeGreaterThan(0)
    expect(m.availPhysMib).toBeLessThanOrEqual(m.totalPhysMib)
    expect(m.commitLimitMib).toBeGreaterThan(m.totalPhysMib)
    expect(m.commitFreeMib).toBeGreaterThan(0)
    expect(m.commitFreeMib).toBeLessThanOrEqual(m.commitLimitMib)
  }, 60_000)
  it.skipIf(underBun)('reports unavailable off the Bun runtime rather than guessing', async () => {
    const m = await readHostMemory()
    expect(['unavailable', 'proc-meminfo']).toContain(m.source)
  })
})

// Local-LLM apps, slice 4: a card that is short because Ollama holds one of the owner's apps' models is
// first asked to let go (engine/apps/ollama.ts), then measured again; only then is the spawn refused.
describe('checkSpawn: relief before a VRAM refusal', () => {
  const req = { commitFreeMibNeeded: 5000, vramFreeMibNeeded: 20000 }
  const rig = (gpus: number[], relieved: number, hostFree = 90000) => {
    const calls = { relieve: 0, sleeps: [] as number[], gpuReads: 0, top: 0 }
    const deps = {
      readHost: async () => host(hostFree),
      readGpu: async () => gpu(gpus[Math.min(calls.gpuReads++, gpus.length - 1)]),
      relieve: async () => { calls.relieve++; return relieved },
      sleep: async (ms: number) => { calls.sleeps.push(ms) },
      topConsumers: async () => { calls.top++; return 'ollama.exe 17.0 GB' },
      recheckDelayMs: 3000,
    }
    return { deps, calls }
  }

  it('enough VRAM: nobody is asked for anything', async () => {
    const r = rig([30000], 1)
    expect(await checkSpawn(req, r.deps)).toEqual({ ok: true })
    expect(r.calls).toMatchObject({ relieve: 0, top: 0, sleeps: [] })
  })

  it('short of VRAM, relief unloads something, the card is measured again and the spawn goes ahead', async () => {
    const r = rig([12000, 30000], 1)
    expect(await checkSpawn(req, r.deps)).toEqual({ ok: true })
    expect(r.calls.relieve).toBe(1)
    expect(r.calls.gpuReads).toBe(2)
  })

  it('short of VRAM and nothing to relieve: the one re-read after the usual delay, then the refusal', async () => {
    const r = rig([12000, 12000], 0)
    const c = await checkSpawn(req, r.deps)
    expect(c.ok).toBe(false)
    expect(r.calls.relieve).toBe(1)
    expect(r.calls.sleeps).toEqual([3000])
    if (!c.ok) expect(c.reason).toMatch(/VRAM held by other processes: 12000 MiB free/)
  })

  it('relief gave some back but not enough: the refusal quotes the last reading, not the first', async () => {
    const r = rig([12000, 15000, 16000], 1)
    const c = await checkSpawn(req, r.deps)
    expect(c.ok).toBe(false)
    expect(r.calls.gpuReads).toBe(3)
    if (!c.ok) expect(c.reason).toMatch(/VRAM held by other processes: 16000 MiB free/)
  })

  it('a relief that throws is not a reason to crash a model load: the refusal stands', async () => {
    const r = rig([12000, 12000], 0)
    const c = await checkSpawn(req, { ...r.deps, relieve: async () => { throw new Error('ollama exploded') } })
    expect(c.ok).toBe(false)
  })

  it('short of commit charge, not VRAM: relief is not asked (Ollama cannot help with that)', async () => {
    const r = rig([30000], 1, 1200)
    const c = await checkSpawn(req, r.deps)
    expect(c.ok).toBe(false)
    expect(r.calls.relieve).toBe(0)
    if (!c.ok) expect(c.reason).toMatch(/top consumers: ollama\.exe/)
  })

  it('no relief wired: exactly the old behaviour', async () => {
    const r = rig([12000, 30000], 0)
    const { relieve: _unused, ...withoutRelief } = r.deps
    expect(await checkSpawn(req, withoutRelief)).toEqual({ ok: true })
    expect(r.calls.sleeps).toEqual([3000])
  })
})

// F268: the floor above (the model file plus 2 GiB) let a load through that left the model 313 MiB short on
// the card. What a model takes on the card is measured after each load (cardUse.ts) and handed back here.
// A card with less free than that is not refused (the owner's decision of 2026-11-30: load and say so):
// whoever can be asked to let go is asked, and the answer says by how much the card is short.
describe('checkSpawn: less free on the card than the model is known to take on it (F268)', () => {
  const req = { commitFreeMibNeeded: 5000, vramFreeMibNeeded: 20831, vramOnCardMib: 28432 }
  const rig = (gpus: number[], relieved: number) => {
    const calls = { relieve: 0, sleeps: [] as number[], gpuReads: 0, top: 0 }
    const deps = {
      readHost: async () => host(90000),
      readGpu: async () => gpu(gpus[Math.min(calls.gpuReads++, gpus.length - 1)]),
      relieve: async () => { calls.relieve++; return relieved },
      sleep: async (ms: number) => { calls.sleeps.push(ms) },
      topConsumers: async () => { calls.top++; return '' },
      recheckDelayMs: 3000,
      log: () => {},
    }
    return { deps, calls }
  }

  it('spawnRequirementFor carries the measured amount, and has none when nothing was measured', () => {
    const base = { ctxSize: 131072, modelFileBytes: 19694390752, cost: MEASURED_DEFAULT_COST }
    expect(spawnRequirementFor({ ...base, onCardMib: 28432 }).vramOnCardMib).toBe(28432)
    expect('vramOnCardMib' in spawnRequirementFor(base)).toBe(false)
  })

  it('a card 4 GiB short of the measured amount but above the floor: the load goes ahead and says the numbers', async () => {
    // A 6 GiB model of another program on the card: 24,246 MiB free, which the floor of 20,831 never noticed.
    const r = rig([24246], 0)
    expect(await checkSpawn(req, r.deps)).toEqual({
      ok: true,
      tight: 'the card has 23.7 GB free and this model takes 27.8 GB on it, measured on this machine: 4.1 GB of it will not fit there. It loads all the same.',
    })
    expect(r.calls).toMatchObject({ relieve: 1, sleeps: [], gpuReads: 1, top: 0 })
  })

  it('relief lets something go: the card is read again after the usual delay, and a card with room now is not called short', async () => {
    const r = rig([24246, 30390], 1)
    expect(await checkSpawn(req, r.deps)).toEqual({ ok: true })
    expect(r.calls).toMatchObject({ relieve: 1, sleeps: [3000], gpuReads: 2 })
  })

  it('relief lets something go and the card is still short: the later reading is the one that is said', async () => {
    const r = rig([24246, 27000], 1)
    const c = await checkSpawn(req, r.deps)
    expect(c).toMatchObject({ ok: true })
    expect(c.ok && c.tight).toMatch(/^the card has 26\.4 GB free .* 1\.4 GB of it will not fit there/)
  })

  it('enough free for the measured amount: nobody is asked and nothing is said', async () => {
    const r = rig([30390], 1)
    expect(await checkSpawn(req, r.deps)).toEqual({ ok: true })
    expect(r.calls.relieve).toBe(0)
  })

  it('a card that could not be read is not called short', async () => {
    const r = rig([0], 1)
    expect(await checkSpawn(req, { ...r.deps, readGpu: async () => unavailableGpu })).toEqual({ ok: true })
    expect(r.calls.relieve).toBe(0)
  })

  it('a relief that throws costs nothing: the load goes ahead and the card is called short', async () => {
    const r = rig([24246], 0)
    const c = await checkSpawn(req, { ...r.deps, relieve: async () => { throw new Error('ollama exploded') } })
    expect(c.ok && typeof c.tight).toBe('string')
  })

  it('a card under the floor that relief brings above it, but not up to the measured amount: asked once, not twice', async () => {
    const r = rig([12000, 25000], 1)
    const c = await checkSpawn(req, r.deps)
    expect(c.ok && c.tight).toMatch(/^the card has 24\.4 GB free/)
    expect(r.calls.relieve).toBe(1)
  })
})

describe('spawnRequirementFor: weights a descriptor keeps in host memory are not asked of the card', () => {
  const Q4 = 36_000_000_000    // Qwen4-35B-A3B Q4_K_M, 36.0 GB (the design's table)
  const HOST = 12_000_000_000  // test data: about a third of the file, the design's estimate of the n-gram table
  const q38 = { ctxSize: 131072, modelFileBytes: 19694390752, cost: MEASURED_DEFAULT_COST }
  const q4 = { ctxSize: 262144, modelFileBytes: Q4, cost: MEASURED_DEFAULT_COST }

  it('without host_bytes the requirement is today\'s, to the bit', () => {
    expect(spawnRequirementFor({ ...q38, hostBytes: 0 })).toEqual(spawnRequirementFor(q38))
    expect(spawnRequirementFor(q38).vramFreeMibNeeded).toBe(19694390752 / 2 ** 20 + 2048)
  })
  it('host_bytes comes off the file size before the 2048 MiB margin, and the commit floor does not move', () => {
    expect(spawnRequirementFor({ ...q4, hostBytes: HOST }).vramFreeMibNeeded).toBe((Q4 - HOST) / 2 ** 20 + 2048)
    expect(spawnRequirementFor({ ...q4, hostBytes: HOST }).commitFreeMibNeeded).toBe(spawnRequirementFor(q4).commitFreeMibNeeded)
  })
  it('never below zero', () => {
    expect(spawnRequirementFor({ ...q4, hostBytes: Q4 + 1 }).vramFreeMibNeeded).toBe(2048)
  })
  it('the 36 GB file is refused on the 32 GB card as it is today, and passes once a third of it is placed in host memory', () => {
    expect(evaluateSpawn(host(90000), gpu(30991), spawnRequirementFor(q4)).ok).toBe(false)
    expect(evaluateSpawn(host(90000), gpu(30991), spawnRequirementFor({ ...q4, hostBytes: HOST }))).toEqual({ ok: true })
  })
})

// A described model (model.yaml): the floor counts what of the weights sits on the card and the shard files; what the
// attention memory takes at this context is in the figure the launch is EXPECTED to take, which refuses only a launch
// above the card's total memory. Between the floor and the expected figure the load goes ahead (F268, the owner's
// decision of 2026-11-30).
describe('a described model (model.yaml)', () => {
  const Q4 = { ctxSize: 262144, modelFileBytes: 36007915136, cost: checkpointCostFromMeta(QWEN4), hostBytes: 14080315392 }
  const P4: Placement = { shardBytes: 1288913120, attentionBytesPerToken: 20480, attentionFrom: 'header' }   // the header's figure, undivided (F281)
  const Q38 = { ctxSize: 131072, modelFileBytes: 19694390752, cost: MEASURED_DEFAULT_COST }
  const P38: Placement = { shardBytes: 0, attentionBytesPerToken: 65536, attentionFrom: 'header' }
  const D4 = 'weights on the card 20912 MiB + shards 1229 MiB + attention at 262144 tokens 5120 MiB (header) + 2048 MiB; 13428 MiB of weights stay in host memory'

  describe('a described model: the floor, what the launch is expected to take, and what was counted', () => {
    it('Qwen4 at 262144: the floor is the on-card weights, the guess-ahead file and the margin; attention memory is in the expected figure only', () => {
      const r = spawnRequirementFor({ ...Q4, placement: P4 })
      expect(r.vramFreeMibNeeded).toBeCloseTo(24188.99, 1)   // (21,927,599,744 + 1,288,913,120) / 2^20 + 2048
      expect(r.vramExpectedMib).toBeCloseTo(29308.99, 1)     // the floor + 262144 x 20480 / 2^20
      expect(r.vramDetail).toBe(D4)
    })
    it('a vision file joins the weights on the card, in the floor and in what is expected, and is named', () => {
      const without = spawnRequirementFor({ ...Q4, placement: P4 }), r = spawnRequirementFor({ ...Q4, placement: { ...P4, visionBytes: 902822144 } })
      expect(r.vramFreeMibNeeded - without.vramFreeMibNeeded).toBeCloseTo(861, 0)
      expect(r.vramExpectedMib! - without.vramExpectedMib!).toBeCloseTo(861, 0)
      expect(r.commitFreeMibNeeded).toBe(without.commitFreeMibNeeded)
      expect(r.vramDetail).toBe(D4.replace('shards 1229 MiB', 'shards 1229 MiB + vision file 861 MiB'))
    })
    it('host_bytes is not commit charge: the commit floor is two checkpoint states and the margin, as without a descriptor', () => {
      expect(spawnRequirementFor({ ...Q4, placement: P4 }).commitFreeMibNeeded).toBe(2 * worstCheckpointMib(262144, Q4.cost) + 4096)
    })
    it('Qwen4 at its native 1048576 is expected to take 44,669 MiB, more than the card\'s total', () => {
      expect(spawnRequirementFor({ ...Q4, ctxSize: 1048576, placement: P4 }).vramExpectedMib).toBeCloseTo(44668.99, 1)
    })
    it('Qwen3.8 with its descriptor at 131072: the floor is today\'s to the byte, and 8,192 MiB of attention memory is expected, not asked', () => {
      const r = spawnRequirementFor({ ...Q38, hostBytes: 0, placement: P38 })
      expect(r.vramFreeMibNeeded).toBe(19694390752 / 2 ** 20 + 2048)
      expect(r.vramExpectedMib).toBeCloseTo(29022.03, 1)
      expect(r.vramDetail).toBe('weights on the card 18782 MiB + attention at 131072 tokens 8192 MiB (header) + 2048 MiB')   // no shards, nothing in host memory: neither is named
    })
    it('a header that gave no estimate says so in the detail, and the expected figure is the floor', () => {
      const r = spawnRequirementFor({ ...Q38, hostBytes: 0, placement: { shardBytes: 0, attentionBytesPerToken: 0, attentionFrom: 'none' } })
      expect(r.vramExpectedMib).toBe(r.vramFreeMibNeeded)
      expect(r.vramDetail).toBe('weights on the card 18782 MiB + attention memory not estimated + 2048 MiB')
    })
    it('without a placement nothing moves, host_bytes or not', () => {
      expect(spawnRequirementFor({ ...Q38, hostBytes: 0 })).toEqual({ commitFreeMibNeeded: 2 * worstCheckpointMib(131072, MEASURED_DEFAULT_COST) + 4096, vramFreeMibNeeded: 19694390752 / 2 ** 20 + 2048 })
    })
  })

  describe('evaluateSpawn and checkSpawn: a described model (the owner\'s decision of 2026-11-30 holds for it)', () => {
    const never = () => spawnRequirementFor({ ...Q4, ctxSize: 1048576, placement: P4 })   // 24,188.99 + 20,480 = 44,668.99 MiB on a card of 32,607
    const deps = (freeMib: number, relieve: () => Promise<number>, lines: string[] = []) =>
      ({ readHost: async () => host(60000), readGpu: async () => gpu(freeMib), topConsumers: async () => '', relieve, recheckDelayMs: 0, sleep: async () => {}, log: (l: string) => { lines.push(l) } })
    it('a launch that can never fit on this card is refused, with what was counted and what to change', () => {
      const check = evaluateSpawn(host(60000), gpu(32000), never())
      expect(check.ok === false && check.reason).toBe('this launch can never fit on this card: 44669 MiB expected of 32607 MiB in all ' +
        '(weights on the card 20912 MiB + shards 1229 MiB + attention at 1048576 tokens 20480 MiB (header) + 2048 MiB; 13428 MiB of weights stay in host memory). ' +
        'Lower context_length in the profile, or set cache_type_k and cache_type_v to a smaller type')
    })
    it('that refusal is not put to relief and the card is not read again: nobody can be asked for memory the card does not have', async () => {
      let reads = 0
      const relieve = vi.fn(async () => 3)
      const check = await checkSpawn(never(), { ...deps(32000, relieve), readGpu: async () => { reads++; return gpu(32000) } })
      expect(check.ok).toBe(false)
      expect(relieve).not.toHaveBeenCalled()
      expect(reads).toBe(1)
    })
    it('nor is the process listing asked for it: the never-fits sentence does not use it (final fix wave of slice M2, item 17: m6)', async () => {
      const topConsumers = vi.fn(async () => 'llama-server.exe 30000 MiB')
      const check = await checkSpawn(never(), { ...deps(32000, vi.fn(async () => 0)), topConsumers })
      expect(check.ok === false && check.neverFits).toBe(true)
      expect(topConsumers).not.toHaveBeenCalled()
    })
    it('nor for the VRAM-held refusal, which does not name it; the commit refusal still asks and names the consumers (residual pass, item 4)', async () => {
      const topConsumers = vi.fn(async () => 'firefox.exe 209.1 GB')
      const held = await checkSpawn(spawnRequirementFor({ ...Q4, placement: P4 }), { ...deps(20000, vi.fn(async () => 0)), topConsumers })
      expect(held.ok === false && held.reason).toBe(`VRAM held by other processes: 20000 MiB free of 32607, this model needs 24189 MiB for its weights (expected in all 29309 MiB: ${D4}) ` +
        '(nvidia-smi; our own server is not running, so this is foreign usage)')
      expect(topConsumers).not.toHaveBeenCalled()
      const commit = await checkSpawn(spawnRequirementFor({ ...Q4, placement: P4 }), { ...deps(30000, vi.fn(async () => 0)), readHost: async () => host(1200), topConsumers })
      expect(commit.ok === false && commit.reason).toMatch(/^host commit charge exhausted: 1200 MiB free of a 154829 MiB limit, .*; top consumers: firefox\.exe 209\.1 GB$/)
      expect(topConsumers).toHaveBeenCalledTimes(1)
    })
    it('an unavailable card reading refuses nothing, the never-fits figure included', () => {
      expect(evaluateSpawn(host(60000), unavailableGpu, never())).toEqual({ ok: true })
    })
    it('a card that is merely busy today is not refused on the expected figure', () => {
      expect(evaluateSpawn(host(60000), gpu(24500), spawnRequirementFor({ ...Q4, placement: P4 }))).toEqual({ ok: true })   // floor 24,189, expected 29,309
      expect(evaluateSpawn(host(60000), gpu(21000), spawnRequirementFor({ ...Q38, hostBytes: 0, placement: P38 }))).toEqual({ ok: true })   // Qwen3.8: floor 20,830, expected 29,022
    })
    it('under the floor the refusal is today\'s sentence, gaining what was counted', () => {
      const check = evaluateSpawn(host(60000), gpu(20000), spawnRequirementFor({ ...Q4, placement: P4 }))
      expect(check.ok === false && check.reason).toBe(`VRAM held by other processes: 20000 MiB free of 32607, this model needs 24189 MiB for its weights (expected in all 29309 MiB: ${D4}) ` +
        '(nvidia-smi; our own server is not running, so this is foreign usage)')
    })
    it('without a placement the floor refusal is today\'s sentence to the letter', () => {
      const check = evaluateSpawn(host(60000), gpu(20000), spawnRequirementFor(Q38))
      expect(check.ok === false && check.reason).toBe('VRAM held by other processes: 20000 MiB free of 32607, this model needs 20830 MiB (nvidia-smi; our own server is not running, so this is foreign usage)')
    })
    it('checkSpawn: short of the expected figure, relief is asked once, the tight line says it is an estimate, and the model loads', async () => {
      const relieve = vi.fn(async () => 0)
      const check = await checkSpawn(spawnRequirementFor({ ...Q4, placement: P4 }), deps(24500, relieve))
      expect(relieve).toHaveBeenCalledTimes(1)
      expect(check).toEqual({ ok: true, tight: `the card has 23.9 GB free and this launch is expected to take 28.6 GB on it (${D4}): 4.7 GB of it may not fit there. It loads all the same.` })
    })
    it('checkSpawn: an amount measured on this machine outranks the estimate, in the comparison and in the line', async () => {
      const req = spawnRequirementFor({ ...Q4, placement: P4, onCardMib: 25000 })
      expect(await checkSpawn(req, deps(25200, async () => 0))).toEqual({ ok: true })   // 25,200 free: over the measured 25,000, under the expected 29,309
      expect(await checkSpawn(req, deps(24500, async () => 0))).toEqual({ ok: true,     // 24,500 free: over the floor, under the measured amount: today's sentence, unchanged
        tight: 'the card has 23.9 GB free and this model takes 24.4 GB on it, measured on this machine: 0.5 GB of it will not fit there. It loads all the same.' })
      expect((await checkSpawn(req, deps(23900, async () => 0))).ok).toBe(false)        // under the floor of 24,189: refused; a measured amount never lowers a floor
    })
    it('checkSpawn: the log carries the expected figure of every described launch, and nothing new for a model without a descriptor', async () => {
      const said: string[] = []
      await checkSpawn(spawnRequirementFor({ ...Q4, placement: P4 }), deps(30000, async () => 0, said))
      expect(said).toEqual([`[llama-cpp] expected on the card: 29309 MiB (${D4})`])
      const quiet: string[] = []
      await checkSpawn(spawnRequirementFor(Q38), deps(30000, async () => 0, quiet))
      expect(quiet).toEqual([])
    })
  })
})

describe('a process\'s own memory (the qualification script reads the model server\'s)', () => {
  it('parseProcessMemory reads private bytes and working set; readProcessMemory answers null for a pid that cannot be one, without starting anything', async () => {
    expect(parseProcessMemory('15625000000,17000000000\r\n')).toEqual({ privateMib: 15625000000 / 2 ** 20, workingSetMib: 17000000000 / 2 ** 20 })
    expect(parseProcessMemory('Get-Process : Cannot find a process')).toBeNull()
    expect(await readProcessMemory(-1)).toBeNull()
    expect(await readProcessMemory(1.5)).toBeNull()
  })
})
