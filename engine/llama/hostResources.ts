/**
 * What the machine can give a llama-server BEFORE we spawn it.
 *
 * F140: llama-server died six times on `failed to allocate memory for prompt
 * cache state: bad allocation` because a browser had taken the whole Windows
 * commit charge; each restart re-hit the wall, the restart budget was spent in
 * 14 minutes, and the run ended as a fault 55 minutes early. Quartermaster
 * re-derives placement from live free memory at every spawn and REFUSES rather
 * than crashing. This module is that refusal: measure, compare to what this
 * launch needs, and say exactly why when the answer is no.
 *
 * Readings come with a `source`; 'unavailable' means "could not measure", and
 * evaluateSpawn never refuses on a number it does not have.
 */
import { readFileSync, existsSync } from 'fs'
import { execFile } from 'child_process'
import { worstCheckpointMib, type CheckpointCostModel } from './checkpointCost.js'

export type HostMemory = {
  totalPhysMib: number
  availPhysMib: number
  /** Commit limit = physical + pagefile; what every allocation on the box draws from. */
  commitLimitMib: number
  commitFreeMib: number
  source: 'win32-ffi' | 'proc-meminfo' | 'unavailable'
}

export type GpuMemory = { totalMib: number; usedMib: number; freeMib: number; source: 'nvidia-smi' | 'unavailable' }

export type SpawnRequirement = {
  commitFreeMibNeeded: number
  /** The floor a spawn is refused under: the model file plus a margin. */
  vramFreeMibNeeded: number
  /** What this model was measured to take on the card (cardUse.ts, F268). Never a reason to refuse. */
  vramOnCardMib?: number
}
/** `tight`: the spawn goes ahead with less free on the card than the model is known to take on it, said for the log. */
export type SpawnCheck = { ok: true; tight?: string } | { ok: false; reason: string }

const MIB = 2 ** 20

function unavailableHost(): HostMemory {
  return { totalPhysMib: 0, availPhysMib: 0, commitLimitMib: 0, commitFreeMib: 0, source: 'unavailable' }
}

function unavailableGpu(): GpuMemory {
  return { totalMib: 0, usedMib: 0, freeMib: 0, source: 'unavailable' }
}

export async function readHostMemory(): Promise<HostMemory> {
  const bun = (globalThis as any).Bun
  if (process.platform === 'win32' && typeof bun !== 'undefined' && typeof bun.version === 'string') {
    try {
      // Computed specifier: vitest's Node-side graph must not try to resolve bun:ffi.
      const ffiModule = 'bun:ffi'
      const { dlopen, FFIType, ptr } = await import(ffiModule)
      const k = dlopen('kernel32.dll', { GlobalMemoryStatusEx: { args: [FFIType.ptr], returns: FFIType.i32 } })
      // MEMORYSTATUSEX: dwLength, dwMemoryLoad, ullTotalPhys, ullAvailPhys, ullTotalPageFile,
      // ullAvailPageFile, ullTotalVirtual, ullAvailVirtual, ullAvailExtendedVirtual = 64 bytes.
      const buf = new ArrayBuffer(64)
      const dv = new DataView(buf)
      dv.setUint32(0, 64, true)
      if (!k.symbols.GlobalMemoryStatusEx(ptr(buf))) return unavailableHost()
      const q = (o: number) => Number(dv.getBigUint64(o, true)) / MIB
      return { totalPhysMib: q(8), availPhysMib: q(16), commitLimitMib: q(24), commitFreeMib: q(32), source: 'win32-ffi' }
    } catch { return unavailableHost() }
  }
  if (existsSync('/proc/meminfo')) {
    try {
      const text = readFileSync('/proc/meminfo', 'utf-8')
      const kb = (name: string) => { const m = new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(text); return m ? Number(m[1]) / 1024 : 0 }
      const limit = kb('CommitLimit'), committed = kb('Committed_AS')
      return { totalPhysMib: kb('MemTotal'), availPhysMib: kb('MemAvailable'), commitLimitMib: limit, commitFreeMib: Math.max(0, limit - committed), source: 'proc-meminfo' }
    } catch { return unavailableHost() }
  }
  return unavailableHost()
}

export function parseNvidiaSmiGpuLine(line: string): GpuMemory {
  const m = /^\s*(\d+),\s*(\d+),\s*(\d+)\s*$/.exec(line.split('\n')[0] ?? '')
  if (!m) return unavailableGpu()
  return { totalMib: Number(m[1]), usedMib: Number(m[2]), freeMib: Number(m[3]), source: 'nvidia-smi' }
}

/**
 * Free VRAM as nvidia-smi reports it. In August 2026 llama.cpp's OWN VMM
 * allocations were invisible to this query, so the pre-spawn check reads it
 * BEFORE our server is up. On 2026-11-30 the used figure did include the loaded
 * model (30,649 MiB with 28,432 MiB of it the server's), and the slow-model
 * notice quotes the free figure after a load (F268). How much each program
 * holds is not in this query: cardUse.ts reads that.
 */
export function readGpuMemory(): Promise<GpuMemory> {
  return new Promise(resolve => {
    try {
      execFile('nvidia-smi', ['--query-gpu=memory.total,memory.used,memory.free', '--format=csv,noheader,nounits'],
        { timeout: 5000, encoding: 'utf-8', windowsHide: true },
        (err, stdout) => resolve(err ? unavailableGpu() : parseNvidiaSmiGpuLine(String(stdout))))
    } catch { resolve(unavailableGpu()) }
  })
}

/** The top committers by paged memory, for the refusal message. Windows only; '' elsewhere or on error. */
export function topCommitConsumers(n = 3): Promise<string> {
  if (process.platform !== 'win32') return Promise.resolve('')
  return new Promise(resolve => {
    execFile('powershell', ['-NoProfile', '-Command',
      `Get-Process | Sort-Object PagedMemorySize64 -Descending | Select-Object -First ${n} | ForEach-Object { "$($_.ProcessName).exe $([math]::Round($_.PagedMemorySize64/1GB,1)) GB" }`],
      { timeout: 8000, encoding: 'utf-8', windowsHide: true },
      (err, stdout) => resolve(err ? '' : String(stdout).trim().split(/\r?\n/).filter(Boolean).join(', ')))
  })
}

/**
 * What this launch needs free. Commit: two worst-case checkpoint states (the
 * prompt-cache save that failed in F140 was one such state) plus a 4 GiB margin
 * for the server's own heap. VRAM: the model file (gpuLayers=999 in this stack) less
 * `hostBytes`, the weights a model's descriptor says stay in host memory (zero without
 * one), never below zero, plus 2 GiB for compute buffer and draft. LOCALCODE_LLAMA_MIN_COMMIT_FREE_MIB
 * raises the commit floor — an operator lever, and the way a refusal is forced
 * on purpose to test the path end to end.
 *
 * The VRAM floor is far under what the server takes (F268: 20.3 GiB asked, 27.8 GiB
 * on the card), and stays where it is: the owner's decision of 2026-11-30 is to load
 * and say so, not to refuse. `onCardMib`, the amount measured after an earlier load,
 * rides along as `vramOnCardMib` for `checkSpawn` to ask for relief on and to name.
 */
export function spawnRequirementFor(input: { ctxSize: number; modelFileBytes: number; cost: CheckpointCostModel; onCardMib?: number; hostBytes?: number }): SpawnRequirement {
  const envFloor = Number(process.env.LOCALCODE_LLAMA_MIN_COMMIT_FREE_MIB)
  const commit = 2 * worstCheckpointMib(input.ctxSize, input.cost) + 4096
  return {
    commitFreeMibNeeded: Number.isFinite(envFloor) && envFloor > 0 ? Math.max(commit, envFloor) : commit,
    vramFreeMibNeeded: Math.max(0, input.modelFileBytes - (input.hostBytes ?? 0)) / MIB + 2048,
    ...(input.onCardMib !== undefined && input.onCardMib > 0 ? { vramOnCardMib: input.onCardMib } : {}),
  }
}

/** Has the card less free than the model is known to take on it? False on a number that was not measured. */
function shortOnCard(gpu: GpuMemory, req: SpawnRequirement): boolean {
  return gpu.source !== 'unavailable' && req.vramOnCardMib !== undefined && gpu.freeMib < req.vramOnCardMib
}

const gb = (mib: number) => `${(mib / 1024).toFixed(1)} GB`

function tightLine(gpu: GpuMemory, onCardMib: number): string {
  return `the card has ${gb(gpu.freeMib)} free and this model takes ${gb(onCardMib)} on it, measured on this machine: ` +
    `${gb(onCardMib - gpu.freeMib)} of it will not fit there. It loads all the same.`
}

export function evaluateSpawn(host: HostMemory, gpu: GpuMemory, req: SpawnRequirement, topConsumers = ''): SpawnCheck {
  if (host.source !== 'unavailable' && host.commitFreeMib < req.commitFreeMibNeeded) {
    return { ok: false, reason:
      `host commit charge exhausted: ${Math.round(host.commitFreeMib)} MiB free of a ${Math.round(host.commitLimitMib)} MiB limit, ` +
      `this launch needs ${Math.round(req.commitFreeMibNeeded)} MiB (two checkpoint states + margin)` +
      (topConsumers ? `; top consumers: ${topConsumers}` : '') }
  }
  if (gpu.source !== 'unavailable' && gpu.freeMib < req.vramFreeMibNeeded) {
    return { ok: false, reason:
      `VRAM held by other processes: ${gpu.freeMib} MiB free of ${gpu.totalMib}, this model needs ${Math.round(req.vramFreeMibNeeded)} MiB ` +
      `(nvidia-smi; our own server is not running, so this is foreign usage)` }
  }
  return { ok: true }
}

export type CheckSpawnDeps = {
  readHost: () => Promise<HostMemory>
  readGpu: () => Promise<GpuMemory>
  topConsumers: () => Promise<string>
  /**
   * Asked once when the card is short: free what can be freed by asking (engine/apps/ollama.ts asks
   * Ollama to unload the models it holds for the owner's apps). Resolves to how many things let go.
   */
  relieve?: () => Promise<number>
  sleep?: (ms: number) => Promise<void>
  /** VRAM is released a moment after a process dies or a model unloads; one re-read after this long. */
  recheckDelayMs: number
  log?: (line: string) => void
}

/**
 * The pre-spawn check (F140) with its two second chances for VRAM: whoever can be asked to let go is
 * asked (`relieve`), and the card is read once more after `recheckDelayMs`, because memory comes back a
 * beat after its owner lets go. Commit charge gets neither: nobody can be asked for that.
 *
 * A spawn that passes the floor with less free on the card than the model is known to take on it
 * (`vramOnCardMib`, F268) is not refused. Relief is asked for it too, once per check, the card is read
 * again when something let go, and a card that is still short is named in `tight`.
 */
export async function checkSpawn(req: SpawnRequirement, deps: CheckSpawnDeps): Promise<SpawnCheck> {
  const log = deps.log ?? console.log
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  const [host, gpu0] = await Promise.all([deps.readHost(), deps.readGpu()])
  let gpu = gpu0
  let asked = false
  const relieve = async (): Promise<number> => {
    asked = true
    try {
      return (await deps.relieve?.()) ?? 0
    } catch (e) {
      log(`[llama-cpp] asking for GPU memory back failed: ${e instanceof Error ? e.message : String(e)}`)
      return 0
    }
  }
  let check = evaluateSpawn(host, gpu, req)
  if (!check.ok && /VRAM/.test(check.reason)) {
    if ((await relieve()) > 0) {
      gpu = await deps.readGpu()
      check = evaluateSpawn(host, gpu, req)
    }
    if (!check.ok) {
      // A server that just died, or a model that was just unloaded, releases its VRAM a beat later.
      await sleep(deps.recheckDelayMs)
      gpu = await deps.readGpu()
      check = evaluateSpawn(host, gpu, req)
    }
  }
  // Only pay for the process listing when we are about to refuse.
  if (!check.ok) return evaluateSpawn(host, gpu0, req, await deps.topConsumers())
  if (!shortOnCard(gpu, req)) return check
  if (!asked && (await relieve()) > 0) {
    await sleep(deps.recheckDelayMs)
    gpu = await deps.readGpu()
    if (!shortOnCard(gpu, req)) return check
  }
  return { ok: true, tight: tightLine(gpu, req.vramOnCardMib as number) }
}
