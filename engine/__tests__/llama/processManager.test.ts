// engine/__tests__/llama/processManager.test.ts
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  buildServerArgs,
  DEFAULT_CTX_SIZE,
  exitedBeforeHealthy,
  listeningPidsOnPort,
  noteServerSaid,
  pathWithBinDir,
  envWithBinDir,
  ProcessManager,
  recentRestartCount,
  restartDelayMs,
  shouldRestartAfterExit,
  validateChatTemplate,
} from '../../llama/processManager.js'
import { isPortHeldError } from '../../llama/errors.js'
import { CALIBRATION_FILE } from '../../llama/checkpointCalibration.js'
import { evalTimingLine as task } from '../helpers/serverLines.js'

function argValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : undefined
}

describe('buildServerArgs', () => {
  it('builds default args', () => {
    const args = buildServerArgs({
      modelPath: '/models/qwen.gguf',
      port: 8081,
    })
    expect(args).toContain('--model')
    expect(args).toContain('/models/qwen.gguf')
    expect(args).toContain('--port')
    expect(args).toContain('8081')
    expect(args).toContain('--n-gpu-layers')
    expect(args).toContain('999')
    expect(args).toContain('--flash-attn')
    expect(args).toContain('on')
    expect(args).toContain('--ctx-size')
    expect(args).toContain('131072')
    expect(args).toContain('--batch-size')
    expect(args).toContain('2048')
    expect(args).toContain('--host')
    expect(args).toContain('127.0.0.1')
  })

  it('respects custom config', () => {
    const args = buildServerArgs({
      modelPath: '/models/qwen.gguf',
      port: 9090,
      ctxSize: 65536,
      batchSize: 4096,
      gpuLayers: 40,
      flashAttn: false,
      threads: 8,
    })
    expect(args).toContain('9090')
    expect(args).toContain('65536')
    expect(args).toContain('4096')
    expect(args).toContain('40')
    expect(args).toContain('--flash-attn')
    expect(args).toContain('off')
    expect(args).toContain('--threads')
    expect(args).toContain('8')
  })

  it('adds --lora flag when adapter specified', () => {
    const args = buildServerArgs({
      modelPath: '/models/qwen.gguf',
      port: 8081,
      loraPath: '/adapters/s3-lora.gguf',
    })
    expect(args).toContain('--lora')
    expect(args).toContain('/adapters/s3-lora.gguf')
  })

  it('adds --chat-template-file when chatTemplateFile is set', () => {
    const args = buildServerArgs({
      modelPath: '/models/qwen.gguf',
      port: 8081,
      chatTemplateFile: '/models/qwen/chat_template.jinja',
    })
    expect(args).toContain('--chat-template-file')
    expect(args).toContain('/models/qwen/chat_template.jinja')
  })

  it('does not add --chat-template-file when chatTemplateFile is not set', () => {
    const args = buildServerArgs({
      modelPath: '/models/qwen.gguf',
      port: 8081,
    })
    expect(args).not.toContain('--chat-template-file')
  })

  it('adds --chat-template-kwargs as JSON when chatTemplateKwargs is set', () => {
    const args = buildServerArgs({
      modelPath: '/models/qwen38.gguf',
      port: 8081,
      chatTemplateKwargs: { reasoning_effort: 'medium', preserve_thinking: true },
    })
    const i = args.indexOf('--chat-template-kwargs')
    expect(i).toBeGreaterThan(-1)
    expect(JSON.parse(args[i + 1]!)).toEqual({
      reasoning_effort: 'medium',
      preserve_thinking: true,
    })
  })

  it('does not add --chat-template-kwargs when it is unset or empty', () => {
    expect(buildServerArgs({ modelPath: '/m.gguf', port: 8081 }))
      .not.toContain('--chat-template-kwargs')
    expect(buildServerArgs({ modelPath: '/m.gguf', port: 8081, chatTemplateKwargs: {} }))
      .not.toContain('--chat-template-kwargs')
  })

  it('adds --cache-type-k/v only when set', () => {
    const args = buildServerArgs({
      modelPath: '/models/qwen38.gguf',
      port: 8081,
      cacheTypeK: 'q8_0',
      cacheTypeV: 'q8_0',
    })
    expect(args[args.indexOf('--cache-type-k') + 1]).toBe('q8_0')
    expect(args[args.indexOf('--cache-type-v') + 1]).toBe('q8_0')

    const bare = buildServerArgs({ modelPath: '/m.gguf', port: 8081 })
    expect(bare).not.toContain('--cache-type-k')
    expect(bare).not.toContain('--cache-type-v')
  })

  it('adds speculative decoding flags when specType is set', () => {
    const args = buildServerArgs({
      modelPath: '/models/qwen-mtp.gguf',
      port: 8081,
      specType: 'draft-mtp',
      specDraftN: 2,
    })
    expect(args).toContain('--spec-type')
    expect(args).toContain('draft-mtp')
    expect(args).toContain('--spec-draft-n-max')
    expect(args).toContain('2')
  })

  it('defaults specDraftN to 2 when specType is set but specDraftN is not', () => {
    const args = buildServerArgs({
      modelPath: '/models/qwen-mtp.gguf',
      port: 8081,
      specType: 'draft-mtp',
    })
    expect(args).toContain('--spec-draft-n-max')
    expect(args).toContain('2')
  })

  it('does not add spec flags when specType is not set', () => {
    const args = buildServerArgs({
      modelPath: '/models/qwen.gguf',
      port: 8081,
    })
    expect(args).not.toContain('--spec-type')
    expect(args).not.toContain('--spec-draft-n-max')
  })

  describe('cache-ram and reasoning-budget env config', () => {
    let savedCacheRam: string | undefined
    let savedReasoningBudget: string | undefined

    beforeEach(() => {
      savedCacheRam = process.env.LOCALCODE_CACHE_RAM
      savedReasoningBudget = process.env.LOCALCODE_REASONING_BUDGET
      delete process.env.LOCALCODE_CACHE_RAM
      delete process.env.LOCALCODE_REASONING_BUDGET
    })

    afterEach(() => {
      if (savedCacheRam === undefined) {
        delete process.env.LOCALCODE_CACHE_RAM
      } else {
        process.env.LOCALCODE_CACHE_RAM = savedCacheRam
      }
      if (savedReasoningBudget === undefined) {
        delete process.env.LOCALCODE_REASONING_BUDGET
      } else {
        process.env.LOCALCODE_REASONING_BUDGET = savedReasoningBudget
      }
    })

    it('derives cache-ram and defaults reasoning-budget to 256 when env unset', () => {
      const args = buildServerArgs({ modelPath: '/models/qwen.gguf', port: 8081 })
      // Not "omitted" any more: llama-server's fixed 8192 MiB default does not
      // move with the context window, and F91 is what happens when it doesn't.
      expect(args[args.indexOf('--cache-ram') + 1]).toBe('21504')
      const budgetIdx = args.indexOf('--reasoning-budget')
      expect(budgetIdx).toBeGreaterThanOrEqual(0)
      expect(args[budgetIdx + 1]).toBe('256')
    })

    // F91: a ~249 MiB checkpoint at 65536 ctx means 64 checkpoints is ~15.9 GB —
    // the server allocates until it cannot and exits with code 9, hours into a
    // long run. 32 checkpoints inside a budget that tracks the context is the
    // pair; neither half of it may move alone.
    it('keeps ctx-checkpoints inside a cache-ram budget sized for the context', () => {
      const args = buildServerArgs({ modelPath: '/models/qwen.gguf', port: 8081 })
      const idx = args.indexOf('--ctx-checkpoints')
      expect(idx).toBeGreaterThanOrEqual(0)
      expect(args[idx + 1]).toBe('32')
      expect(args.indexOf('--cache-ram')).toBeGreaterThanOrEqual(0)
    })

    it('uses LOCALCODE_CTX_CHECKPOINTS when a run can afford more', () => {
      process.env.LOCALCODE_CTX_CHECKPOINTS = '64'
      try {
        const args = buildServerArgs({ modelPath: '/models/qwen.gguf', port: 8081 })
        expect(args[args.indexOf('--ctx-checkpoints') + 1]).toBe('64')
      } finally {
        delete process.env.LOCALCODE_CTX_CHECKPOINTS
      }
    })

    it('uses LOCALCODE_CACHE_RAM when set', () => {
      process.env.LOCALCODE_CACHE_RAM = '2048'
      const args = buildServerArgs({ modelPath: '/models/qwen.gguf', port: 8081 })
      const idx = args.indexOf('--cache-ram')
      expect(idx).toBeGreaterThanOrEqual(0)
      expect(args[idx + 1]).toBe('2048')
    })

    it('uses LOCALCODE_REASONING_BUDGET when set', () => {
      process.env.LOCALCODE_REASONING_BUDGET = '512'
      const args = buildServerArgs({ modelPath: '/models/qwen.gguf', port: 8081 })
      const idx = args.indexOf('--reasoning-budget')
      expect(idx).toBeGreaterThanOrEqual(0)
      expect(args[idx + 1]).toBe('512')
    })
  })
})

describe('buildServerArgs — config-driven cacheRam/reasoningBudget', () => {
  afterEach(() => {
    delete process.env.LOCALCODE_CACHE_RAM
    delete process.env.LOCALCODE_REASONING_BUDGET
  })

  it('emits the canonical MTP profile args', () => {
    const args = buildServerArgs({
      modelPath: '/m/Qwen3.6-27B-Q6_K.gguf',
      port: 8081,
      ctxSize: 65536,
      specType: 'draft-mtp',
      specDraftN: 3,
    })
    expect(argValue(args, '--ctx-size')).toBe('65536')
    expect(argValue(args, '--spec-type')).toBe('draft-mtp')
    expect(argValue(args, '--spec-draft-n-max')).toBe('3')
  })

  it('uses config cacheRam/reasoningBudget over env and default', () => {
    process.env.LOCALCODE_CACHE_RAM = '9999'
    process.env.LOCALCODE_REASONING_BUDGET = '9999'
    const args = buildServerArgs({
      modelPath: '/m/x.gguf', port: 8081,
      cacheRam: 0, reasoningBudget: 256,
    })
    expect(argValue(args, '--cache-ram')).toBe('0')
    expect(argValue(args, '--reasoning-budget')).toBe('256')
  })

  it('falls back to env then default when config omits them', () => {
    const a1 = buildServerArgs({ modelPath: '/m/x.gguf', port: 8081 })
    expect(argValue(a1, '--cache-ram')).toBe('21504')
    expect(argValue(a1, '--reasoning-budget')).toBe('256')
    process.env.LOCALCODE_CACHE_RAM = '2048'
    const a2 = buildServerArgs({ modelPath: '/m/x.gguf', port: 8081 })
    expect(argValue(a2, '--cache-ram')).toBe('2048')
  })
})

describe('ProcessManager', () => {
  it('constructs with config', () => {
    const pm = new ProcessManager({
      binaryPath: '/bin/llama-server',
      modelPath: '/models/qwen.gguf',
      port: 8081,
    })
    expect(pm.port).toBe(8081)
    expect(pm.isRunning()).toBe(false)
  })

  it('templateWarning starts null before any validation (P1.8)', () => {
    // startProcess spawns a real llama-server, so the set-on-failure path is
    // exercised at runtime only; the field contract is tested here.
    const pm = new ProcessManager({
      binaryPath: '/bin/llama-server',
      modelPath: '/models/qwen.gguf',
      port: 8081,
    })
    expect(pm.templateWarning).toBeNull()
  })
})

describe('buildServerArgs — checkpoint caching (prefill elimination)', () => {
  const base = { modelPath: '/models/qwen.gguf', port: 8081 }

  let savedCtxCheckpoints: string | undefined
  let savedCheckpointMinStep: string | undefined
  let savedUbatchSize: string | undefined
  let savedCacheRam: string | undefined

  beforeEach(() => {
    savedCtxCheckpoints = process.env.LOCALCODE_CTX_CHECKPOINTS
    savedCheckpointMinStep = process.env.LOCALCODE_CHECKPOINT_MIN_STEP
    savedUbatchSize = process.env.LOCALCODE_UBATCH_SIZE
    savedCacheRam = process.env.LOCALCODE_CACHE_RAM
    delete process.env.LOCALCODE_CTX_CHECKPOINTS
    delete process.env.LOCALCODE_CHECKPOINT_MIN_STEP
    delete process.env.LOCALCODE_UBATCH_SIZE
    delete process.env.LOCALCODE_CACHE_RAM
  })

  afterEach(() => {
    if (savedCtxCheckpoints === undefined) {
      delete process.env.LOCALCODE_CTX_CHECKPOINTS
    } else {
      process.env.LOCALCODE_CTX_CHECKPOINTS = savedCtxCheckpoints
    }
    if (savedCheckpointMinStep === undefined) {
      delete process.env.LOCALCODE_CHECKPOINT_MIN_STEP
    } else {
      process.env.LOCALCODE_CHECKPOINT_MIN_STEP = savedCheckpointMinStep
    }
    if (savedUbatchSize === undefined) {
      delete process.env.LOCALCODE_UBATCH_SIZE
    } else {
      process.env.LOCALCODE_UBATCH_SIZE = savedUbatchSize
    }
    if (savedCacheRam === undefined) {
      delete process.env.LOCALCODE_CACHE_RAM
    } else {
      process.env.LOCALCODE_CACHE_RAM = savedCacheRam
    }
  })

  it('adds checkpoint and ubatch defaults', () => {
    const args = buildServerArgs(base)
    // 32, not 64 — see F91. The pair below is the constraint: with --cache-ram
    // omitted the server's 8192 MiB budget applies, and 64 checkpoints of
    // ~249 MiB each overruns it and kills the server mid-run.
    expect(argValue(args, '--ctx-checkpoints')).toBe('32')
    expect(argValue(args, '--checkpoint-min-step')).toBe('256')
    expect(argValue(args, '--ubatch-size')).toBe('2048')
  })

  it('derives --cache-ram by default rather than inheriting llama.cpp\'s fixed 8192', () => {
    const args = buildServerArgs(base)
    expect(argValue(args, '--cache-ram')).toBe('21504')
  })

  it('honors explicit cacheRam config', () => {
    const args = buildServerArgs({ ...base, cacheRam: 4096 })
    expect(argValue(args, '--cache-ram')).toBe('4096')
  })

  it('honors LOCALCODE_CACHE_RAM env when config unset', () => {
    process.env.LOCALCODE_CACHE_RAM = '2048'
    const args = buildServerArgs(base)
    expect(argValue(args, '--cache-ram')).toBe('2048')
  })

  it('honors config overrides for checkpoint/ubatch flags', () => {
    const args = buildServerArgs({ ...base, ctxCheckpoints: 128, checkpointMinStep: 512, ubatchSize: 1024 })
    expect(argValue(args, '--ctx-checkpoints')).toBe('128')
    expect(argValue(args, '--checkpoint-min-step')).toBe('512')
    expect(argValue(args, '--ubatch-size')).toBe('1024')
  })

  it('honors env overrides for checkpoint/ubatch flags', () => {
    process.env.LOCALCODE_CTX_CHECKPOINTS = '32'
    process.env.LOCALCODE_CHECKPOINT_MIN_STEP = '2048'
    process.env.LOCALCODE_UBATCH_SIZE = '512'
    const args = buildServerArgs(base)
    expect(argValue(args, '--ctx-checkpoints')).toBe('32')
    expect(argValue(args, '--checkpoint-min-step')).toBe('2048')
    expect(argValue(args, '--ubatch-size')).toBe('512')
  })

  it('falls back to default when LOCALCODE_UBATCH_SIZE is garbage', () => {
    process.env.LOCALCODE_UBATCH_SIZE = 'abc'
    const args = buildServerArgs(base)
    expect(argValue(args, '--ubatch-size')).toBe('2048')
  })
})

/**
 * F91: --ctx-size, --ctx-checkpoints and --cache-ram are one decision wearing
 * three names. 11M died because --ctx-checkpoints was doubled to 64 while
 * --cache-ram sat on llama-server's fixed 8192 MiB default: "failed to allocate
 * memory for prompt cache state: bad allocation", exit code 9, restart budget
 * exhausted, six-hour run over.
 *
 * The checkpoint cost model these numbers rest on is AFFINE and was measured on
 * a real server on 2026-08-18, from llama-server's own create_check lines:
 * 22 tokens -> 149.713 MiB, 91867 -> 510.234 MiB, 93911 -> 518.257 MiB, which
 * fit 149.65 MiB + 4.02 KiB/token to within 0.02 MiB. Dividing a single
 * observation by its token count reads that intercept as a slope and
 * over-estimates by 3.6x at a 131072 window — so these tests check the shape of
 * the relationship, not a remembered pair of literals.
 */
describe('context size, checkpoints and cache-ram move together (F91)', () => {
  const base = { modelPath: '/models/qwen.gguf', port: 8081 }
  const cacheRamAt = (over: Record<string, number>) =>
    Number(argValue(buildServerArgs({ ...base, ...over }), '--cache-ram'))
  let savedCacheRam: string | undefined

  beforeEach(() => {
    savedCacheRam = process.env.LOCALCODE_CACHE_RAM
    delete process.env.LOCALCODE_CACHE_RAM
  })

  afterEach(() => {
    if (savedCacheRam === undefined) {
      delete process.env.LOCALCODE_CACHE_RAM
    } else {
      process.env.LOCALCODE_CACHE_RAM = savedCacheRam
    }
  })

  it('defaults to a 131072 context', () => {
    expect(argValue(buildServerArgs(base), '--ctx-size')).toBe('131072')
  })

  it('exports that default so callers cannot pick a different one', () => {
    expect(DEFAULT_CTX_SIZE).toBe(131072)
    expect(argValue(buildServerArgs(base), '--ctx-size')).toBe(String(DEFAULT_CTX_SIZE))
  })

  it('always emits --cache-ram rather than inheriting a fixed server default', () => {
    // llama-server's 8192 MiB default does not move when the window does, which
    // is the entire mechanism of F91.
    expect(buildServerArgs(base)).toContain('--cache-ram')
  })

  it('budgets a whole slot of checkpoints at the far end of the window', () => {
    const args = buildServerArgs(base)
    const ctx = Number(argValue(args, '--ctx-size'))
    const checkpoints = Number(argValue(args, '--ctx-checkpoints'))
    const cacheRamMib = Number(argValue(args, '--cache-ram'))
    // Measured affine cost, recomputed here rather than imported, so a change
    // to the constants has to be justified against the numbers again.
    const worstCheckpointMib = 149.65 + (ctx * 4.02) / 1024
    expect(checkpoints).toBe(32)
    expect(cacheRamMib).toBeGreaterThanOrEqual(worstCheckpointMib * checkpoints)
    // ...and not wastefully more: within one GiB of the requirement.
    expect(cacheRamMib - worstCheckpointMib * checkpoints).toBeLessThan(1024)
  })

  it('raises the budget when the checkpoint count is raised — the F91 commit, made harmless', () => {
    // 37461e1 set this to 64 and left cache-ram alone. Now it cannot.
    expect(cacheRamAt({ ctxCheckpoints: 64 })).toBe(2 * cacheRamAt({ ctxCheckpoints: 32 }))
  })

  it('is monotonic in the context size', () => {
    expect(cacheRamAt({ ctxSize: 32768 })).toBeLessThan(cacheRamAt({ ctxSize: 65536 }))
    expect(cacheRamAt({ ctxSize: 65536 })).toBeLessThan(cacheRamAt({ ctxSize: 131072 }))
    expect(cacheRamAt({ ctxSize: 131072 })).toBeLessThan(cacheRamAt({ ctxSize: 262144 }))
  })

  it('pins the values a real server has been proved to accept', () => {
    // 21504 at the 131072 default is the value verified against llama-server on
    // 2026-08-18: it loaded, reported "prompt cache is enabled, size limit:
    // 21504 MiB", prefilled 93,915 tokens and generated. The rest of the row is
    // the same formula, recorded so a change to it is visible in a diff.
    expect(cacheRamAt({ ctxSize: 32768 })).toBe(9216)
    expect(cacheRamAt({ ctxSize: 65536 })).toBe(13312)
    expect(cacheRamAt({ ctxSize: 131072 })).toBe(21504)
    expect(cacheRamAt({ ctxSize: 262144 })).toBe(37888)
  })

  it('derives --cache-ram from a supplied checkpoint cost model', () => {
    // A model twice as expensive per token must ask for more cache.
    const cheap = { baseMib: 150, kibPerToken: 4, source: 'gguf' as const, detail: 't', globalLayers: 0, localLayers: 0, ssmLayers: 0 }
    const dear = { ...cheap, kibPerToken: 8 }
    const a = Number(argValue(buildServerArgs({ modelPath: 'm', port: 1, checkpointCost: cheap }), '--cache-ram'))
    const b = Number(argValue(buildServerArgs({ modelPath: 'm', port: 1, checkpointCost: dear }), '--cache-ram'))
    expect(b).toBeGreaterThan(a)
    expect(a % 1024).toBe(0)
  })

  it('with no model supplied it derives exactly what the measured default always produced', () => {
    // 21504 at 131072/32 is the value a real server has been proved to accept.
    expect(argValue(buildServerArgs({ modelPath: 'm', port: 1 }), '--cache-ram')).toBe('21504')
  })

  it('still lets an operator override the derivation', () => {
    expect(cacheRamAt({ cacheRam: 4096 })).toBe(4096)
    process.env.LOCALCODE_CACHE_RAM = '2048'
    expect(argValue(buildServerArgs(base), '--cache-ram')).toBe('2048')
  })
})

describe('buildServerArgs — native tool calling (P1.8)', () => {
  it('buildServerArgs includes --jinja for native tool calling (P1.8)', () => {
    const args = buildServerArgs({ modelPath: 'm.gguf', port: 8080 })
    expect(args).toContain('--jinja')
  })
})

describe('validateChatTemplate', () => {
  it('returns ok when the server template mentions tools', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({
      chat_template: '{% if tools %}...{% endif %}',
    }), { status: 200 })
    const result = await validateChatTemplate('http://127.0.0.1:8080', fetchImpl as any)
    expect(result.ok).toBe(true)
  })

  it('returns ok:false with reason when the template has no tool support', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({
      chat_template: '{{ messages }}',
    }), { status: 200 })
    const result = await validateChatTemplate('http://127.0.0.1:8080', fetchImpl as any)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('tool')
  })

  it('returns ok:false without throwing when /props is unreachable', async () => {
    const fetchImpl = async () => { throw new Error('ECONNREFUSED') }
    const result = await validateChatTemplate('http://127.0.0.1:8080', fetchImpl as any)
    expect(result.ok).toBe(false)
  })
})

/**
 * F23 — the handler labelled "Handle unexpected exit" did not handle it.
 *
 * UI Wave 7h run 2, engine log line 8800: `llama-server exited with code 9`.
 * That line is the entire response. The handler logged it, set `this.child`
 * to null, and returned; the engine went on issuing HTTP requests to a port
 * with nothing behind it until the session died. A 90-minute mission ended at
 * turn 59 with 59 turns of work uncommitted, because the one component whose
 * job is owning that process treated its death as a logging event.
 *
 * A comment is not a mechanism. "Handle unexpected exit" described an intent
 * that no code discharged, and it read as covered in review for as long as
 * nobody made the process die.
 *
 * The decision is a named function with a test rather than an `if` inside the
 * exit callback, for the same reason missionCommitted() and waitIsOver() are:
 * a restart policy that only exists inside a spawn callback can only be
 * verified by spawning, so in practice it is never verified at all.
 */
describe('what to do when llama-server exits', () => {
  it('restarts a server that died on its own', () => {
    expect(shouldRestartAfterExit({ deliberate: false, recentRestarts: 0, maxRestarts: 3 })).toBe(true)
  })

  it('does not restart a server we killed ourselves', () => {
    // stop(), restartWithAdapter() and restartWithoutAdapter() all kill the
    // child on purpose. Restarting there would fight the caller — and
    // restartWithAdapter would race its own startProcess, ending with two
    // servers on one port.
    expect(shouldRestartAfterExit({ deliberate: true, recentRestarts: 0, maxRestarts: 3 })).toBe(false)
  })

  it('gives up once the budget is spent, so a crash loop surfaces as an error', () => {
    // A server that cannot stay up — bad model path, no VRAM — must stop being
    // restarted, or the engine hides a permanent fault behind an infinite
    // respawn and the run hangs instead of failing. Unbounded recovery is the
    // 56-minute wait wearing a different hat.
    expect(shouldRestartAfterExit({ deliberate: false, recentRestarts: 2, maxRestarts: 3 })).toBe(true)
    expect(shouldRestartAfterExit({ deliberate: false, recentRestarts: 3, maxRestarts: 3 })).toBe(false)
    expect(shouldRestartAfterExit({ deliberate: false, recentRestarts: 9, maxRestarts: 3 })).toBe(false)
  })

  it('counts restarts in a rolling window, so an all-day session is not condemned by breakfast', () => {
    // The budget must be "3 crashes close together", not "3 crashes ever". A
    // 6-hour run that loses the server once an hour is limping, not looping,
    // and a lifetime counter would refuse to restart it after the third hour.
    const WINDOW = 600_000
    const now = 1_000_000
    // Two inside the window, two well outside it.
    const times = [now - 5_000_000, now - 700_000, now - 300_000, now - 1_000]
    expect(recentRestartCount(times, now, WINDOW)).toBe(2)
  })

  it('counts a restart exactly at the window edge as outside it', () => {
    // Boundaries get their own case because `>` and `>=` are one keystroke
    // apart and the difference is invisible until a session sits on the edge.
    const WINDOW = 600_000
    const now = 1_000_000
    expect(recentRestartCount([now - WINDOW], now, WINDOW)).toBe(0)
    expect(recentRestartCount([now - WINDOW + 1], now, WINDOW)).toBe(1)
  })

  it('an empty history counts as zero, not as unknown', () => {
    expect(recentRestartCount([], 1000, 600_000)).toBe(0)
  })

  it('the exit handler consults the policy — the wiring, not just the rule', () => {
    // The rule being right is worth nothing if the callback still only logs.
    // Wave 7h is exactly the case where a correct, tested, unreferenced
    // function would have changed nothing.
    const { readFileSync } = require('fs')
    const src = readFileSync(require.resolve('../../llama/processManager.ts'), 'utf-8')
    const handler = src.slice(src.indexOf("this.child.on('exit'"))
    expect(handler).toContain('shouldRestartAfterExit')
    expect(handler).toContain('startProcess')
  })
})

describe('a server that dies in its load is reported at once, with what it said (F280)', () => {
  it('noteServerSaid keeps the first error-level line and the last line, across chunks', () => {
    const said = { firstError: null, lastLine: null } as import('../../llama/processManager.js').ServerSaid
    noteServerSaid(said, '0.00.697.159 I srv  llama_server: initializing ...\n0.00.699.267 W srv  server_setup: security: no API key is set')
    expect(said).toEqual({ firstError: null, lastLine: '0.00.699.267 W srv  server_setup: security: no API key is set' })
    noteServerSaid(said, "0.00.839.112 E llama_model_load: error loading model: invalid model: tensor 'output.weight' is duplicated\n0.00.839.172 E")
    noteServerSaid(said, '0.00.970.248 E srv  server_run_i: exiting due to model loading error')
    expect(said.firstError).toBe("llama_model_load: error loading model: invalid model: tensor 'output.weight' is duplicated")
    expect(said.lastLine).toBe('0.00.970.248 E srv  server_run_i: exiting due to model loading error')
  })

  it('exitedBeforeHealthy names the code and the first error line, else the last line, else that nothing was written', () => {
    expect(exitedBeforeHealthy(1, null, { firstError: 'llama_model_load: error loading model: x', lastLine: 'y' }))
      .toBe('llama-server exited with code 1 before it answered /health; its first error line: llama_model_load: error loading model: x')
    expect(exitedBeforeHealthy(9, null, { firstError: null, lastLine: 'node.exe: bad option: --model' }))
      .toBe('llama-server exited with code 9 before it answered /health; its last line: node.exe: bad option: --model')
    expect(exitedBeforeHealthy(null, 'SIGKILL', { firstError: null, lastLine: null }))
      .toBe('llama-server exited on signal SIGKILL before it answered /health; it wrote nothing to stderr')
  })

  it('a start whose process exits in its load fails within seconds, not at the health timeout, and the restart it scheduled is cancelled by stop', async () => {
    // The G2 sitting of 2026-12-05: the exit handler clears this.child, so the wait never saw the exit and reported
    // "Health check timed out after 300000ms" five minutes after a server that had died in a second. Here the
    // "server" is this runtime's own binary, which refuses llama-server's first argument and exits.
    const pm = new ProcessManager({
      binaryPath: process.execPath, modelPath: join(tmpdir(), 'no-such-model.gguf'), port: 1,
      preSpawnCheck: async () => ({ ok: true }),
      fetchImpl: (async () => { throw new Error('nothing listens in this test') }) as unknown as typeof fetch,
    })
    const started = Date.now()
    try {
      await expect((pm as any).startProcess()).rejects.toThrow(/exited with code \d+ before it answered \/health; its (first error|last) line: /)
      expect(Date.now() - started).toBeLessThan(20_000)
    } finally {
      await pm.stop()
    }
    expect((pm as any).restartTimer).toBeNull()
  }, 30_000)
})

describe('spawn env passthrough (Brain Tier 3)', () => {
  // startProcess spawns a real llama-server, so we lock in the env contract
  // statically: the spawn env must spread process.env so vars like
  // LLAMA_ACTIVATIONS_LAYERS set in the parent reach the child server.
  it('spawn env spreads process.env (LLAMA_ACTIVATIONS_LAYERS reaches child)', () => {
    const { readFileSync } = require('fs')
    const src = readFileSync(require.resolve('../../llama/processManager.ts'), 'utf-8')
    // Since F295 the copy is made by envWithBinDir, which carries every variable over and changes only PATH.
    expect(src).toContain('const env = envWithBinDir(process.env, binDir)')
    expect(envWithBinDir({ LLAMA_ACTIVATIONS_LAYERS: '24,32,40,48,56', PATH: '/usr/bin' }, '/h/bin', 'linux').LLAMA_ACTIVATIONS_LAYERS).toBe('24,32,40,48,56')
    expect(src).toMatch(/spawn\(this\.binaryPath, args, \{[\s\S]*?env,[\s\S]*?\}\)/)
  })
})

describe('ProcessManager reads the model header for its checkpoint cost', () => {
  it('falls back to the measured default with a reason when the file is not a GGUF', () => {
    const pm = new ProcessManager({ binaryPath: 'nope', modelPath: join(tmpdir(), 'does-not-exist.gguf'), port: 1 })
    expect(pm.checkpointCost.source).toBe('measured-default')
    expect(pm.checkpointCost.detail).toMatch(/could not read/)
  })
})

describe('restartDelayMs — a transient fault must not spend the whole budget in a minute', () => {
  it('backs off exponentially from 5s and caps at 2 minutes', () => {
    expect(restartDelayMs(0)).toBe(5_000)
    expect(restartDelayMs(1)).toBe(10_000)
    expect(restartDelayMs(2)).toBe(20_000)
    expect(restartDelayMs(10)).toBe(120_000)
  })
})

describe('ProcessManager pre-spawn check', () => {
  // These two run the real ensureRunning on port 1. Nothing answers /health there, so the port is never cleared; if it
  // ever were, the kill reads an empty listing and kills nothing (F255: never a real taskkill from a test).
  const noPortKill = { platform: 'win32', netstat: () => '', listenerAges: async () => [], taskkill: () => { throw new Error('a test reached taskkill') }, log: () => {} }

  it('refuses to spawn, reports the reason, and never touches the binary when the check fails', async () => {
    const faults: string[] = []
    const pm = new ProcessManager({
      binaryPath: join(tmpdir(), 'no-such-llama-server.exe'), modelPath: 'm.gguf', port: 1,
      preSpawnCheck: async () => ({ ok: false, reason: 'host commit charge exhausted: 1200 MiB free' }),
    })
    pm.portKill = noPortKill
    pm.onFault = r => faults.push(r)
    await expect(pm.ensureRunning()).rejects.toThrow(/commit charge exhausted/)
    expect(faults).toEqual(['host commit charge exhausted: 1200 MiB free'])
    expect(pm.lastRefusal).toContain('1200')
    expect(pm.isRunning()).toBe(false)
  })

  it('a passing check proceeds to the spawn (which fails on the fake binary, proving the order)', async () => {
    const pm = new ProcessManager({
      binaryPath: join(tmpdir(), 'no-such-llama-server.exe'), modelPath: 'm.gguf', port: 1,
      preSpawnCheck: async () => ({ ok: true }),
    })
    pm.portKill = noPortKill
    await expect(pm.ensureRunning()).rejects.toThrow()   // spawn ENOENT / health failure, not a refusal
    expect(pm.lastRefusal).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Lazy path (wakefulness slice 2): wait on a busy GPU, never kill a live
// one-shot's server; kill only a provably stale port occupant.
// ---------------------------------------------------------------------------
describe('ProcessManager.ensureRunningLazy', () => {
  type Busy = import('../../daemon/gpuBusyFile.js').GpuBusy
  const busyInfo: Busy = { task: 'fantasy-digest', triggerId: 'digest-espn', startedAt: new Date(1_000_000).toISOString(), timeoutMs: 600_000, pid: 7 }

  function lazyPm() {
    const pm = new ProcessManager({ binaryPath: '/bin/llama-server', modelPath: '/models/qwen.gguf', port: 8081 })
    const calls = { start: 0, kill: 0 }
    let running = false
    ;(pm as any).startProcess = async () => { calls.start++; running = true }
    ;(pm as any).killProcessOnPort = async () => { calls.kill++ }
    ;(pm as any).isRunning = () => running
    return { pm, calls }
  }

  function deps(over: Partial<import('../../llama/processManager.js').LazyWaitDeps> = {}): import('../../llama/processManager.js').LazyWaitDeps {
    let t = 1_000_000
    return {
      readBusy: () => null,
      isPortOccupied: async () => false,
      isHealthy: async () => false,
      portOwner: async () => ({ owner: 'unknown' as const, detail: 'not read in this test' }),
      maxWaitMs: 60_000,
      pollMs: 5_000,
      now: () => t,
      sleep: async (ms) => { t += ms },
      ...over,
    }
  }

  it('spawns once when the port is free and nothing is busy', async () => {
    const { pm, calls } = lazyPm()
    await pm.ensureRunningLazy(deps())
    expect(calls).toEqual({ start: 1, kill: 0 })
    expect(pm.modelState()).toBe('warm')
  })

  it('waits while gpu-busy.json names a live one-shot, reports the trigger and remaining time, then spawns', async () => {
    const { pm, calls } = lazyPm()
    let polls = 0
    const waits: { reason: string; remainingMs: number | null }[] = []
    await pm.ensureRunningLazy(deps({
      readBusy: () => (polls++ < 2 ? busyInfo : null),
      isPortOccupied: async () => polls <= 2,
      onWaiting: (i) => waits.push(i),
    }))
    expect(calls.kill).toBe(0)
    expect(calls.start).toBe(1)
    // two polls 5 s apart inside the same remaining minute -> ONE notice (review #2: no 5 s spam)
    expect(waits.length).toBe(1)
    expect(waits[0].reason).toContain('digest-espn')
    expect(waits[0].remainingMs).toBe(600_000)
  })

  it('notifies again when the remaining minutes change', async () => {
    const { pm } = lazyPm()
    let polls = 0
    const waits: { reason: string; remainingMs: number | null }[] = []
    const late = { ...busyInfo, startedAt: new Date(1_000_000 - 538_000).toISOString() } // 62 s left: 2 min, then 1 min on poll 2
    await pm.ensureRunningLazy(deps({ readBusy: () => (polls++ < 3 ? late : null), isPortOccupied: async () => polls <= 3, onWaiting: (i) => waits.push(i) }))
    expect(waits.length).toBe(2)
  })

  it('a healthy server that is another engine child is waited on, never killed (F182, review #6)', async () => {
    const { pm, calls } = lazyPm()
    let polls = 0
    const waits: { reason: string; remainingMs: number | null }[] = []
    await pm.ensureRunningLazy(deps({
      isPortOccupied: async () => polls++ < 2, isHealthy: async () => true,
      portOwner: async () => ({ owner: 'engine', detail: 'pid 9 (llama-server.exe), the child of a running bun.exe' }),
      onWaiting: (i) => waits.push(i),
    }))
    expect(calls).toEqual({ start: 1, kill: 0 })
    expect(waits[0].reason).toMatch(/another llama-server owns port 8081/)
    expect(waits[0].remainingMs).toBeNull()
  })

  it('a healthy server whose owner cannot be read is waited on, never killed', async () => {
    const { pm, calls } = lazyPm()
    let polls = 0
    await pm.ensureRunningLazy(deps({ isPortOccupied: async () => polls++ < 2, isHealthy: async () => true }))
    expect(calls).toEqual({ start: 1, kill: 0 })
  })

  it('a healthy server that is not CynCo-owned is stopped, the port is given time to free, the model loads, and the dashboard is told (F202)', async () => {
    const { pm, calls } = lazyPm()
    const told: string[] = []
    pm.onWaiting = (m) => told.push(m)
    let occupiedAnswers = 0
    await pm.ensureRunningLazy(deps({
      // occupied when first seen, still occupied on the first look after the kill, free on the second
      isPortOccupied: async () => occupiedAnswers++ < 2,
      isHealthy: async () => true,
      portOwner: async () => ({ owner: 'foreign', detail: 'pid 41364 (llama-server.exe), started by bash.exe' }),
    }))
    expect(calls).toEqual({ start: 1, kill: 1 })
    expect(occupiedAnswers).toBe(3)
    expect(told.length).toBe(1)
    expect(told[0]).toContain('pid 41364')
    expect(told[0]).toContain('bash.exe')
    expect(told[0]).toContain('Stopped it to load the model.')
    expect(pm.modelState()).toBe('warm')
  })

  it('"Stopped it" is said only once the port is free, never before (F223)', async () => {
    const { pm } = lazyPm()
    const toldAfterLooks: number[] = []
    let looks = 0
    pm.onWaiting = () => toldAfterLooks.push(looks)
    await pm.ensureRunningLazy(deps({
      isPortOccupied: async () => looks++ < 2,
      isHealthy: async () => true,
      portOwner: async () => ({ owner: 'foreign', detail: 'pid 41364 (llama-server.exe), started by bash.exe' }),
    }))
    // Three looks at the port: bound, bound after the kill, free. The owner is told after the third.
    expect(toldAfterLooks).toEqual([3])
  })

  it('a server that could not be stopped is said to be still there, with the reason, and no wait is offered behind it (F223)', async () => {
    const { pm, calls } = lazyPm()
    ;(pm as any).killProcessOnPort = async () => { calls.kill++; return 'Windows refused (Access is denied): it was started as administrator and CynCo was not' }
    const told: string[] = []
    const waits: unknown[] = []
    pm.onWaiting = (m) => told.push(m)
    const d = deps({
      isPortOccupied: async () => true,
      isHealthy: async () => true,
      portOwner: async () => ({ owner: 'foreign', detail: 'pid 29720 (llama-server.exe), started by bash.exe' }),
      onWaiting: (i) => waits.push(i),
      maxWaitMs: 30 * 60_000,
    })
    const first = await pm.ensureRunningLazy(d).then(() => null, e => e)
    expect(isPortHeldError(first)).toBe(true)
    expect(first.message).toContain('pid 29720 (llama-server.exe), started by bash.exe')
    expect(first.message).toContain('Access is denied')
    expect(told).toHaveLength(1)
    expect(told[0]).not.toMatch(/Stopped it/)
    expect(told[0]).toMatch(/CynCo could not stop it: Windows refused \(Access is denied\)/)
    expect(told[0]).toMatch(/Close the window it was started from/)
    // Not "waiting": nothing will ever free the port, so no wait state is reported and no model is started.
    expect(waits).toEqual([])
    expect(pm.modelState()).not.toBe('waiting')
    expect(calls).toEqual({ start: 0, kill: 1 })
    expect(pm.cannotStop()).toEqual({ detail: 'pid 29720 (llama-server.exe), started by bash.exe', why: expect.stringContaining('Access is denied') })

    // The next request meets the same server: it is not killed again and not announced again, and it is refused at once.
    const second = await pm.ensureRunningLazy(d).then(() => null, e => e)
    expect(isPortHeldError(second)).toBe(true)
    expect(calls).toEqual({ start: 0, kill: 1 })
    expect(told).toHaveLength(1)
  })

  it('a server that is still listening five seconds after a kill that reported nothing is refused the same way', async () => {
    const { pm, calls } = lazyPm()
    const told: string[] = []
    pm.onWaiting = (m) => told.push(m)
    const e = await pm.ensureRunningLazy(deps({
      isPortOccupied: async () => true,
      isHealthy: async () => true,
      portOwner: async () => ({ owner: 'foreign', detail: 'pid 41364 (llama-server.exe), started by bash.exe' }),
    })).then(() => null, err => err)
    expect(isPortHeldError(e)).toBe(true)
    expect(told[0]).toMatch(/CynCo could not stop it: it was still listening 5 s after the kill/)
    expect(calls).toEqual({ start: 0, kill: 1 })
  })

  it('once the port is free again the model loads and the refusal is forgotten', async () => {
    const { pm, calls } = lazyPm()
    let bound = true
    const d = deps({
      isPortOccupied: async () => bound,
      isHealthy: async () => true,
      portOwner: async () => ({ owner: 'foreign', detail: 'pid 41364 (llama-server.exe), started by bash.exe' }),
    })
    await pm.ensureRunningLazy(d).catch(() => {})
    expect(pm.cannotStop()).not.toBeNull()
    bound = false
    await pm.ensureRunningLazy(d)
    expect(calls.start).toBe(1)
    expect(pm.cannotStop()).toBeNull()
  })

  it('an app\'s server the app module could not stop: what the app module said is the refusal, and the port is not swept or waited on (F223)', async () => {
    const { pm, calls } = lazyPm()
    const told: string[] = []
    pm.onWaiting = (m) => told.push(m)
    let looks = 0
    const said = 'dndai\'s model server holds port 8081 (pid 29720). CynCo could not stop it: Windows refused (Access is denied): it was started as administrator and CynCo was not.'
    const e = await pm.ensureRunningLazy(deps({
      isPortOccupied: async () => { looks++; return true },
      isHealthy: async () => true,
      portOwner: async () => ({ owner: 'app', detail: 'dndai\'s model server (pid 29720 (llama-server.exe), started by bash.exe; its command line cannot be read)' }),
      takeFromApp: async (say) => { say(said); return { refused: 'Windows refused (Access is denied): it was started as administrator and CynCo was not' } },
    })).then(() => null, err => err)
    expect(isPortHeldError(e)).toBe(true)
    expect(e.message).toBe(said)
    expect(told).toEqual([said])
    expect(pm.cannotStop()?.why).toBe('Windows refused (Access is denied): it was started as administrator and CynCo was not')
    expect(calls).toEqual({ start: 0, kill: 0 })
    // One look that found the port bound; no five-second wait for a port that was never going to be freed.
    expect(looks).toBe(1)
  })

  it('an eager start (a mission engine, a one-shot, the desk engine) asks the app module first: an app\'s server on the port is taken by it, not killed blind (F219)', async () => {
    const { pm, calls } = lazyPm()
    let occupied = true
    ;(pm as any).isPortOccupied = async () => occupied
    let asked = 0
    pm.takePortFromApp = async () => { asked++; occupied = false; return true }
    await pm.ensureRunning()
    expect(asked).toBe(1)
    expect(calls).toEqual({ start: 1, kill: 0 })
  })

  it('an eager start with a server on the port that is no app\'s kills it as before; and with no app module wired, or one that throws, too', async () => {
    for (const hook of [async () => false, undefined, async () => { throw new Error('powershell is gone') }]) {
      const { pm, calls } = lazyPm()
      let occupied = true
      ;(pm as any).isPortOccupied = async () => occupied
      ;(pm as any).killProcessOnPort = async () => { calls.kill++; occupied = false }
      if (hook) pm.takePortFromApp = hook as () => Promise<boolean>
      await pm.ensureRunning()
      expect(calls).toEqual({ start: 1, kill: 1 })
    }
  })

  it('an eager start with a free port asks nobody', async () => {
    const { pm, calls } = lazyPm()
    ;(pm as any).isPortOccupied = async () => false
    let asked = 0
    pm.takePortFromApp = async () => { asked++; return true }
    await pm.ensureRunning()
    expect(asked).toBe(0)
    expect(calls).toEqual({ start: 1, kill: 0 })
  })

  it('a server that belongs to one of the owner\'s apps is taken from the app by the app module, which says which app; the port is not killed blind (local-llm-apps)', async () => {
    const { pm, calls } = lazyPm()
    const told: string[] = []
    pm.onWaiting = (m) => told.push(m)
    let occupiedAnswers = 0
    let taken = 0
    await pm.ensureRunningLazy(deps({
      isPortOccupied: async () => occupiedAnswers++ < 2,
      isHealthy: async () => true,
      portOwner: async () => ({ owner: 'app', detail: 'dndai\'s model server (pid 41364 (llama-server.exe), started by bash.exe scripts/start-llm.sh)' }),
      takeFromApp: async (say) => { taken++; say('dndai\'s model server held port 8081 (pid 41364). CynCo stopped it to load its own model.') },
    }))
    expect(taken).toBe(1)
    // The app module stopped it: the port sweep, which knows nothing about what is owed, did not run.
    expect(calls).toEqual({ start: 1, kill: 0 })
    expect(told).toEqual(['dndai\'s model server held port 8081 (pid 41364). CynCo stopped it to load its own model.'])
    expect(pm.modelState()).toBe('warm')
  })

  it('an app\'s server with no app module wired is stopped as any server that is not CynCo\'s (F202)', async () => {
    const { pm, calls } = lazyPm()
    const told: string[] = []
    pm.onWaiting = (m) => told.push(m)
    let occupiedAnswers = 0
    await pm.ensureRunningLazy(deps({
      isPortOccupied: async () => occupiedAnswers++ < 2,
      isHealthy: async () => true,
      portOwner: async () => ({ owner: 'app', detail: 'dndai\'s model server (pid 41364 (llama-server.exe))' }),
    }))
    expect(calls).toEqual({ start: 1, kill: 1 })
    expect(told[0]).toContain('dndai\'s model server')
  })

  it('a one-shot named by gpu-busy.json is never asked about and never killed, whoever started its server', async () => {
    const { pm, calls } = lazyPm()
    let polls = 0
    let asked = 0
    await pm.ensureRunningLazy(deps({
      readBusy: () => (polls++ < 2 ? busyInfo : null),
      isPortOccupied: async () => polls <= 2,
      isHealthy: async () => true,
      portOwner: async () => { asked++; return { owner: 'foreign', detail: 'pid 1 (llama-server.exe), started by bash.exe' } },
    }))
    expect(asked).toBe(0)
    expect(calls).toEqual({ start: 1, kill: 0 })
  })

  it('kills only a bound port whose /health fails (provably stale), then spawns', async () => {
    const { pm, calls } = lazyPm()
    await pm.ensureRunningLazy(deps({ isPortOccupied: async () => true, isHealthy: async () => false }))
    expect(calls).toEqual({ start: 1, kill: 1 })
  })

  it('clears a pending crash-restart timer before spawning, so a crash + a request does not start two servers (review #5)', async () => {
    const { pm, calls } = lazyPm()
    let fired = false
    ;(pm as any).restartTimer = setTimeout(() => { fired = true }, 50)
    await pm.ensureRunningLazy(deps())
    expect((pm as any).restartTimer).toBeNull()
    await new Promise(r => setTimeout(r, 80))
    expect(fired).toBe(false)
    expect(calls.start).toBe(1)
  })

  it('throws naming the trigger when the wait budget runs out', async () => {
    const { pm, calls } = lazyPm()
    await expect(pm.ensureRunningLazy(deps({ readBusy: () => busyInfo, isPortOccupied: async () => true, maxWaitMs: 12_000 })))
      .rejects.toThrow(/GPU busy.*digest-espn/)
    expect(calls.start).toBe(0)
    expect(pm.modelState()).toBe('cold')
  })

  it('is a no-op when already running', async () => {
    const { pm, calls } = lazyPm()
    await pm.ensureRunningLazy(deps())
    await pm.ensureRunningLazy(deps())
    expect(calls.start).toBe(1)
  })

  it('modelState is waiting during the wait and loading during the spawn', async () => {
    const { pm } = lazyPm()
    const seen: string[] = []
    let polls = 0
    ;(pm as any).startProcess = async () => { seen.push(pm.modelState()); (pm as any).isRunning = () => true }
    await pm.ensureRunningLazy(deps({
      readBusy: () => (polls++ < 1 ? busyInfo : null),
      onWaiting: () => seen.push(pm.modelState()),
    }))
    expect(seen).toEqual(['waiting', 'loading'])
    expect(pm.modelState()).toBe('warm')
  })

  // F204: Stop was forwarded and nothing ended, because the wait took no signal.
  it('stops waiting when its signal aborts and never spawns: a stopped turn loads no model', async () => {
    const { pm, calls } = lazyPm()
    const ac = new AbortController()
    let t = 1_000_000, polls = 0
    const p = pm.ensureRunningLazy(deps({
      readBusy: () => busyInfo, signal: ac.signal,
      now: () => t, sleep: async (ms) => { t += ms; if (++polls === 2) ac.abort() },
    }))
    await expect(p).rejects.toHaveProperty('name', 'AbortError')
    expect(polls).toBe(2)
    expect(calls.start).toBe(0)
    expect(pm.modelState()).toBe('cold')
  })

  it('ends inside the poll sleep, not after it', async () => {
    const { pm, calls } = lazyPm()
    const ac = new AbortController()
    const began = Date.now()
    const p = pm.ensureRunningLazy(deps({ readBusy: () => busyInfo, signal: ac.signal, pollMs: 30_000, now: undefined, sleep: undefined }))
    setTimeout(() => ac.abort(), 20)
    await expect(p).rejects.toHaveProperty('name', 'AbortError')
    expect(Date.now() - began).toBeLessThan(2_000)
    expect(calls.start).toBe(0)
  })

  it('does not spawn on a port that came free after the signal aborted', async () => {
    const { pm, calls } = lazyPm()
    const ac = new AbortController()
    let busy = true
    const p = pm.ensureRunningLazy(deps({
      readBusy: () => (busy ? busyInfo : null), signal: ac.signal,
      sleep: async () => { busy = false; ac.abort() },
    }))
    await expect(p).rejects.toHaveProperty('name', 'AbortError')
    expect(calls.start).toBe(0)
  })

  it('says in the engine log what it waits for, once per state, and that it stopped waiting', async () => {
    const { pm } = lazyPm()
    const ac = new AbortController()
    const lines: string[] = []
    const orig = console.log
    console.log = (...a: unknown[]) => { lines.push(a.join(' ')) }
    try {
      let t = 1_000_000, polls = 0
      await pm.ensureRunningLazy(deps({
        readBusy: () => busyInfo, signal: ac.signal,
        now: () => t, sleep: async (ms) => { t += ms; if (++polls === 3) ac.abort() },
      })).catch(() => {})
    } finally { console.log = orig }
    expect(lines.filter(l => l.includes('waiting for the model port') && l.includes('digest-espn') && !l.includes('stopped'))).toHaveLength(1)
    expect(lines.filter(l => l.includes('stopped waiting for the model port'))).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// F255, the port form: the kill of "whatever listens on the port". netstat names as a socket's owner the pid of the
// process that MADE it; when that process has ended and something it started inherited the socket, the number may
// be another process's by now. And `line.includes(':' + port)` took port 1 for :135, :11434 and :18081.
//
// The listing's listener is on 65531, a port nothing on this PC serves, and every pid in it is 2,000,000,000 or above,
// numbers no process can have: were the injected listing or kill ever skipped, the real `netstat` and `taskkill` would
// find nothing to end. (It used 8081, the owner's live model port, and 4242.)
// ---------------------------------------------------------------------------
const PORT = 65531
const PID = 2_000_000_000
const PID2 = 2_000_000_004
const NETSTAT = [
  '',
  'Active Connections',
  '',
  '  Proto  Local Address          Foreign Address        State           PID',
  '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       2000000008',
  '  TCP    0.0.0.0:65531          0.0.0.0:0              LISTENING       2000000000',
  '  TCP    127.0.0.1:18081        0.0.0.0:0              LISTENING       2000000012',
  '  TCP    127.0.0.1:65531        127.0.0.1:55000        ESTABLISHED     2000000000',
  '  TCP    127.0.0.1:55000        127.0.0.1:65531        ESTABLISHED     2000000016',
  '  TCP    [::]:65531             [::]:0                 LISTENING       2000000000',
  '  TCP    [2001:db8::8081]:443   [::]:0                 LISTENING       2000000020',
  '  TCP    [::]:11434             [::]:0                 LISTENING       2000000024',
  '  UDP    0.0.0.0:65531          *:*                                    2000000028',
  '',
].join('\r\n')

describe('listeningPidsOnPort: the pids netstat names as listening on exactly the port (F255)', () => {
  it('matches the local address\'s port exactly, once per pid', () => {
    expect(listeningPidsOnPort(NETSTAT, PORT)).toEqual([PID])
    expect(listeningPidsOnPort(NETSTAT, 135)).toEqual([2_000_000_008])
    expect(listeningPidsOnPort(NETSTAT, 11434)).toEqual([2_000_000_024])
  })
  it('a port that is a prefix of another, or a group of an IPv6 address, is not that port', () => {
    // The substring match took port 1 for :135, :18081 and :11434, 6553 for :65531, and 8081 (and 808) for the IPv6
    // address [2001:db8::8081].
    expect(listeningPidsOnPort(NETSTAT, 1)).toEqual([])
    expect(listeningPidsOnPort(NETSTAT, 6553)).toEqual([])
    expect(listeningPidsOnPort(NETSTAT, 8081)).toEqual([])
    expect(listeningPidsOnPort(NETSTAT, 808)).toEqual([])
    expect(listeningPidsOnPort(NETSTAT, 443)).toEqual([2_000_000_020])
  })
  it('a connection or a UDP endpoint on the port is no listener', () => {
    expect(listeningPidsOnPort(NETSTAT, 55000)).toEqual([])
    expect(listeningPidsOnPort('  UDP    0.0.0.0:65531          *:*                                    2000000028', PORT)).toEqual([])
    expect(listeningPidsOnPort('', PORT)).toEqual([])
  })
})

describe('ProcessManager.killProcessOnPort with its netstat, reading and taskkill injected (F255)', () => {
  const S = 13_440_039_258_000 // a socket's creation time, ms since 1601
  type Ages = import('../../llama/portOwner.js').ListenerAge[] | null

  /**
   * Every case hands the kill its own netstat, reading and taskkill. A ProcessManager without that seam would run the
   * real `netstat -ano` and a real `taskkill /F /PID` on whatever listens on the port. Each kill below says that it read
   * the injected listing and the injected reading, once each, and a case fails when it did not: then the real ones were
   * read (on a port nothing serves, with pids no process can have, so they found nothing to end).
   */
  function rig(ages: Ages | (() => never), opts: { netstat?: string; taskkill?: (pid: number) => void } = {}) {
    const order: string[] = []
    const killed: number[] = []
    const log: string[] = []
    const reads = { netstat: 0, ages: 0 }
    const pm = new ProcessManager({ binaryPath: 'nope', modelPath: join(tmpdir(), 'does-not-exist.gguf'), port: PORT })
    pm.portKill = {
      platform: 'win32',
      netstat: () => { reads.netstat++; order.push('netstat'); return opts.netstat ?? NETSTAT },
      listenerAges: async (port: number) => { reads.ages++; order.push(`ages ${port}`); return typeof ages === 'function' ? ages() : ages },
      taskkill: (pid: number) => { order.push(`taskkill ${pid}`); killed.push(pid); opts.taskkill?.(pid) },
      log: (line: string) => log.push(line),
    }
    const kill = async (port = PORT): Promise<string | void> => {
      const before = { ...reads }
      const answer: string | void = await (pm as any).killProcessOnPort(port)
      expect(reads.netstat - before.netstat, 'the injected netstat was read: not the real one').toBe(1)
      expect(reads.ages - before.ages, 'the injected reading was asked: not the real one').toBe(1)
      return answer
    }
    return { kill, order, killed, log }
  }

  it('the owner of its socket is killed, once for its IPv4 and IPv6 sockets, and the answer is nothing, as before', async () => {
    const r = rig([{ pid: PID, socketCreatedMs: S, processCreatedMs: S - 5_000 }, { pid: PID, socketCreatedMs: S, processCreatedMs: S - 5_000 }])
    expect(await r.kill()).toBeUndefined()
    expect(r.killed).toEqual([PID])
    expect(r.log).toEqual(['[llama-cpp] Killed stale process PID 2000000000 on port 65531'])
  })

  it('a pid created after the socket it is named for is not killed: one line names it, and that reason is the answer', async () => {
    const r = rig([{ pid: PID, socketCreatedMs: S, processCreatedMs: S + 3_600_000 }])
    const why = await r.kill()
    expect(r.killed).toEqual([])
    expect(r.log).toEqual(['[llama-cpp] not killing PID 2000000000 on port 65531: the socket on the port outlived the process that made it, and the number is another process\'s now (created after the socket)'])
    expect(why).toBe('the socket on port 65531 outlived the process that made it, and its pid 2000000000 now belongs to another process, which CynCo did not kill')
  })

  it('what cannot be read is killed as before: no reading, no row for the pid, a time missing', async () => {
    for (const ages of [null, [], [{ pid: 2_000_000_032, socketCreatedMs: S, processCreatedMs: S + 3_600_000 }], [{ pid: PID, socketCreatedMs: null, processCreatedMs: S + 3_600_000 }]] as Ages[]) {
      const r = rig(ages)
      expect(await r.kill(), JSON.stringify(ages)).toBeUndefined()
      expect(r.killed, JSON.stringify(ages)).toEqual([PID])
    }
  })

  it('a reading that throws is a reading that failed: the kill goes ahead as before', async () => {
    const r = rig(() => { throw new Error('powershell is gone') })
    expect(await r.kill()).toBeUndefined()
    expect(r.killed).toEqual([PID])
  })

  it('the port is read before netstat, so the kill follows netstat by as little as it always did', async () => {
    const r = rig([{ pid: PID, socketCreatedMs: S, processCreatedMs: S - 1 }])
    await r.kill()
    expect(r.order).toEqual(['ages 65531', 'netstat', 'taskkill 2000000000'])
  })

  it('port 1 kills nothing in a listing where the substring match found three listeners', async () => {
    const r = rig(null)
    expect(await r.kill(1)).toBeUndefined()
    expect(r.killed).toEqual([])
  })

  it('a refusal by Windows is still answered with the F223 reason', async () => {
    const r = rig(null, { taskkill: () => { throw Object.assign(new Error('Command failed'), { stderr: 'ERROR: The process with PID 2000000000 could not be terminated.\r\nReason: Access is denied.\r\n' }) } })
    expect(await r.kill()).toBe('Windows refused (Access is denied): it was started as administrator and CynCo was not')
    expect(r.log).toEqual(['[llama-cpp] taskkill 2000000000 on port 65531: Reason: Access is denied.'])
  })

  it('with two listeners, the one whose number changed hands is left and the other is killed; the answer names the one left', async () => {
    const two = '  TCP    0.0.0.0:65531          0.0.0.0:0              LISTENING       2000000000\r\n  TCP    [::]:65531             [::]:0                 LISTENING       2000000004\r\n'
    const r = rig([{ pid: PID, socketCreatedMs: S, processCreatedMs: S + 9_000 }, { pid: PID2, socketCreatedMs: S, processCreatedMs: S - 9_000 }], { netstat: two })
    expect(await r.kill()).toMatch(/its pid 2000000000 now belongs to another process/)
    expect(r.killed).toEqual([PID2])
  })
})

// ---------------------------------------------------------------------------
// F255, the server's own stop: when `child.kill()` throws, `stop()` falls back to `taskkill /F /PID <child.pid>`. Once
// the runtime has handled the child's exit (`exitCode` or `signalCode` set) the number is free and may be another
// process's, so the fallback runs only while both are null, and in the same turn as that look. The child here is an
// object of this test's own with a pid no process can have; no server is started and no port is bound. The fallback's
// `execSync` is replaced on the `child_process` module this worker shares with the code under test, so nothing runs.
// ---------------------------------------------------------------------------
describe('ProcessManager.stop: the taskkill after a kill that threw asks whether the child has ended (F255)', () => {
  function stopWith(exit: { exitCode: number | null; signalCode: string | null }) {
    const cp = require('child_process') as { execSync: (cmd: string, opts?: unknown) => unknown }
    const realExecSync = cp.execSync
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const ran: string[] = []
    const pm = new ProcessManager({ binaryPath: 'nope', modelPath: join(tmpdir(), 'does-not-exist.gguf'), port: 1 })
    const child = {
      pid: 2_000_000_000, ...exit,
      kill: () => { throw new Error('kill threw') },
      on: (event: string, cb: () => void) => { if (event === 'exit') cb() },
    }
    ;(pm as any).child = child
    cp.execSync = (cmd: string) => { ran.push(cmd); return '' }
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    try {
      const done = pm.stop()
      // What `stop()` did before its first wait: the look at the child and the fallback belong to that one turn.
      const sync = [...ran]
      return { done, sync, ran }
    } finally {
      Object.defineProperty(process, 'platform', platform)
      cp.execSync = realExecSync
    }
  }

  it('a child whose exit was handled (an exit code) is not looked for by its number', async () => {
    const r = stopWith({ exitCode: 0, signalCode: null })
    await r.done
    expect(r.ran).toEqual([])
  })

  it('a child that ended on a signal is not looked for by its number either', async () => {
    const r = stopWith({ exitCode: null, signalCode: 'SIGTERM' })
    await r.done
    expect(r.ran).toEqual([])
  })

  it('a child still running when its kill threw is ended by number, once, in the same turn as the look', async () => {
    const r = stopWith({ exitCode: null, signalCode: null })
    expect(r.sync).toEqual(['taskkill /F /PID 2000000000'])
    await r.done
    expect(r.ran).toEqual(['taskkill /F /PID 2000000000'])
  })
})

describe('pathWithBinDir: the chosen build\'s folder leads PATH', () => {
  it('prepends the chosen folder', () => {
    expect(pathWithBinDir('C:\\Windows', 'C:\\h\\.cynco\\bin-b12973', 'win32')).toBe('C:\\h\\.cynco\\bin-b12973;C:\\Windows')
    expect(pathWithBinDir('/usr/bin', '/h/.cynco/bin', 'linux')).toBe('/h/.cynco/bin:/usr/bin')
  })
  it('a sibling build folder on PATH does not stand in for the chosen one', () => {
    expect(pathWithBinDir('C:\\h\\.cynco\\bin-b12973;C:\\Windows', 'C:\\h\\.cynco\\bin', 'win32'))
      .toBe('C:\\h\\.cynco\\bin;C:\\h\\.cynco\\bin-b12973;C:\\Windows')
  })
  it('the same folder already on PATH, in another case or with a trailing separator, is not added twice', () => {
    expect(pathWithBinDir('c:\\H\\.cynco\\BIN-brain\\;C:\\Windows', 'C:\\h\\.cynco\\bin-brain', 'win32')).toBe('c:\\H\\.cynco\\BIN-brain\\;C:\\Windows')
  })
  it('the chosen folder already on PATH behind a sibling build\'s folder is moved to the front, once', () => {
    // docs/NOW.md, "Model descriptors, found by the final review of M1": it used to be left where it was, behind
    // the other build's folder, whose DLLs of the same names then came first on PATH.
    expect(pathWithBinDir('C:\\h\\.cynco\\bin-b12973;C:\\h\\.cynco\\bin;C:\\Windows', 'C:\\h\\.cynco\\bin', 'win32'))
      .toBe('C:\\h\\.cynco\\bin;C:\\h\\.cynco\\bin-b12973;C:\\Windows')
    expect(pathWithBinDir('/opt/other:/h/.cynco/bin/:/usr/bin:/h/.cynco/bin', '/h/.cynco/bin', 'linux')).toBe('/h/.cynco/bin:/opt/other:/usr/bin')
  })
  it('no PATH: none is invented', () => {
    expect(pathWithBinDir(undefined, 'C:\\h\\.cynco\\bin', 'win32')).toBeUndefined()
  })
  it('startProcess uses it (source pin: startProcess spawns a real server)', () => {
    const src = require('fs').readFileSync(require.resolve('../../llama/processManager.ts'), 'utf-8')
    expect(src).toMatch(/const env = envWithBinDir\(process\.env, binDir\)/)
  })
})

/**
 * F295: Windows names the variable `Path`. `process.env.PATH` finds it, because the live object is read without
 * regard to case, and a copy of that object (`{ ...process.env }`) is an ordinary object whose one key is `Path`:
 * `copy.PATH` is undefined there. `startProcess` read the copy, so in an engine started by Task Scheduler or cmd the
 * chosen folder was never put on the server's PATH; `--version` wrote a second key, `PATH`, beside `Path`.
 */
describe('envWithBinDir: the folder leads PATH under the name the environment gives the variable (F295)', () => {
  it('Windows\' Path: the folder is prepended under that key, and no second key is added', () => {
    const env = envWithBinDir({ Path: 'C:\\Windows', SystemRoot: 'C:\\Windows' }, 'C:\\h\\.cynco\\bin', 'win32')
    expect(env).toEqual({ Path: 'C:\\h\\.cynco\\bin;C:\\Windows', SystemRoot: 'C:\\Windows' })
  })
  it('PATH, as a POSIX shell names it, as before', () => {
    expect(envWithBinDir({ PATH: 'C:\\Windows' }, 'C:\\h\\.cynco\\bin', 'win32')).toEqual({ PATH: 'C:\\h\\.cynco\\bin;C:\\Windows' })
    expect(envWithBinDir({ PATH: '/usr/bin' }, '/h/.cynco/bin', 'linux')).toEqual({ PATH: '/h/.cynco/bin:/usr/bin' })
  })
  it('off Windows a variable named Path is another variable', () => {
    expect(envWithBinDir({ Path: '/x', PATH: '/usr/bin' }, '/h/bin', 'linux')).toEqual({ Path: '/x', PATH: '/h/bin:/usr/bin' })
  })
  it('no PATH: none is invented; and the object handed in is not changed', () => {
    expect(envWithBinDir({ HOME: '/h' }, '/h/bin', 'linux')).toEqual({ HOME: '/h' })
    const given = { Path: 'C:\\Windows' }
    envWithBinDir(given, 'C:\\h\\bin', 'win32')
    expect(given).toEqual({ Path: 'C:\\Windows' })
  })
  it('the --version call uses it too (source pin)', () => {
    const src = require('fs').readFileSync(require.resolve('../../llama/buildVersion.ts'), 'utf-8')
    expect(src).toMatch(/env: envWithBinDir\(process\.env, binDir\)/)
    expect(src).not.toMatch(/PATH: pathWithBinDir/)
  })
})

describe('buildServerArgs: a model descriptor\'s server_args come after the engine\'s own', () => {
  const base = { modelPath: '/m.gguf', port: 8081 }
  it('appends them last, in order, and changes nothing before them', () => {
    const args = buildServerArgs({ ...base, extraArgs: ['--lazy-mode', '-ncmoe', '12'] })
    expect(args.slice(-3)).toEqual(['--lazy-mode', '-ncmoe', '12'])
    expect(args.slice(0, -3)).toEqual(buildServerArgs(base))
  })
  it('none, or an empty list: today\'s argument list', () => {
    expect(buildServerArgs({ ...base, extraArgs: [] })).toEqual(buildServerArgs(base))
  })
  it('the process manager hands both facts on (source pin: startProcess spawns a real server)', () => {
    const src = require('fs').readFileSync(require.resolve('../../llama/processManager.ts'), 'utf-8')
    // Since the model switch (F292) the requirement is worked out for a serving: the one being served at every start
    // (`this.requirementOf(this.serving)`), or the one a switch would start.
    expect(src).toMatch(/spawnRequirementFor\(\{[^}]*hostBytes: s\.config\.hostBytes/)
    expect(src).toMatch(/private async preSpawnCheck\(\)[^]*?const req = this\.requirementOf\(this\.serving\)/)
    expect(src).toMatch(/buildServerArgs\(\{\s*\.\.\.this\.baseConfig,/)
  })
})

describe('buildServerArgs: shards', () => {
  it('shards are one --shard, comma-joined, before the descriptor\'s own arguments', () => {
    const args = buildServerArgs({ modelPath: '/m.gguf', port: 1, shards: ['/d/a.gguf', '/d/b.gguf'], extraArgs: ['--metrics'] })
    const at = args.indexOf('--shard')
    expect(args.slice(at, at + 2)).toEqual(['--shard', '/d/a.gguf,/d/b.gguf'])
    expect(at).toBeLessThan(args.indexOf('--metrics'))
  })
  it('no shards, no flag', () => { expect(buildServerArgs({ modelPath: '/m.gguf', port: 1 })).not.toContain('--shard') })
})

describe('what the qualification script reads of the manager (scripts/cynco-qualify.mjs)', () => {
  let storeDir = ''
  beforeEach(() => { storeDir = mkdtempSync(join(tmpdir(), 'pm-qualify-')) })
  afterEach(() => { rmSync(storeDir, { recursive: true, force: true }) })

  it('launch() is the binary and the arguments a start would use; serverPid() is null with no server; checkpointFit() is null until the server has logged enough', async () => {
    const pm = new ProcessManager({ binaryPath: '/bin/llama-server', modelPath: join(tmpdir(), 'no.gguf'), port: 1, ctxSize: 65536, storeDir, extraArgs: ['--metrics'] })
    expect(pm.launch()).toEqual({ binary: '/bin/llama-server', args: buildServerArgs({ modelPath: join(tmpdir(), 'no.gguf'), port: 1, ctxSize: 65536, extraArgs: ['--metrics'], checkpointCost: pm.checkpointCost }) })
    expect(pm.serverPid()).toBeNull()
    expect(pm.checkpointFit()).toBeNull()
    for (const [n, mib] of [[1000, 153.6], [20000, 228.2], [60000, 385.2]]) await pm.observeServerLine(`slot update_slots: created context checkpoint 1 of 32 (pos_min = 0, n_tokens = ${n}, size = ${mib} MiB)`)
    expect(pm.checkpointFit()!.kibPerToken).toBeCloseTo(4.02, 1)
  })

  it('a chunk of several lines is read line by line: two checkpoints and a timing line in one chunk all count (the G3 sitting, 2026-12-05)', async () => {
    // stderr arrives in chunks; each parser reads one line, so the second checkpoint of a chunk was lost.
    const pm = new ProcessManager({ binaryPath: '/bin/llama-server', modelPath: join(tmpdir(), 'no.gguf'), port: 1, ctxSize: 65536, storeDir,
      readCard: async () => ({ gpu: { totalMib: 0, usedMib: 0, freeMib: 0, source: 'unavailable' as const }, holders: null }) })
    const speeds: number[] = []
    pm.onEvalTokPerSec = (t) => { speeds.push(t) }
    await pm.observeServerChunk([
      '1.00.000.001 I slot create_check: id  0 | task 7 | created context checkpoint 1 of 32 (pos_min = 0, pos_max = 999, n_tokens = 1000, size = 153.600 MiB)',
      '1.00.000.002 I slot create_check: id  0 | task 7 | created context checkpoint 2 of 32 (pos_min = 0, pos_max = 59999, n_tokens = 60000, size = 385.200 MiB)',
      task(200, 40),
    ].join('\n'))
    expect(pm.checkpointFit()).not.toBeNull()
    expect(speeds).toEqual([40])
  })

  it('a checkpoint fit is kept per file and spec type: a draft\'s state does not size a launch without one (F283)', async () => {
    // Qwen4 on b12973 (the G5 sitting): 69.843 MiB a checkpoint with draft-mtp, 63.094 without, one weights file.
    const line = (mib: number, n: number) => `I slot create_check: id  0 | task 0 | created context checkpoint 1 of 32 (pos_min = ${n - 1}, pos_max = ${n - 1}, n_tokens = ${n}, size = ${mib} MiB)`
    const make = (specType?: string) => new ProcessManager({ binaryPath: 'nope', modelPath: join(tmpdir(), 'q4.gguf'), port: 1, storeDir, ...(specType ? { specType } : {}) })
    const plain = make()
    for (const n of [378, 158863]) await plain.observeServerLine(line(63.094, n))
    const mtp = make('draft-mtp')
    for (const n of [378, 158863]) await mtp.observeServerLine(line(69.843, n))
    expect(make().checkpointCost).toMatchObject({ source: 'calibrated', baseMib: expect.closeTo(63.094, 6) })
    expect(make('draft-mtp').checkpointCost).toMatchObject({ source: 'calibrated', baseMib: expect.closeTo(69.843, 6) })
    expect(Object.keys(JSON.parse(readFileSync(join(storeDir, CALIBRATION_FILE), 'utf-8'))).sort()).toEqual(['q4.gguf', 'q4.gguf spec=draft-mtp'])
  })
})

describe('the not-measured notice is said once, where a chat can see it', () => {
  let storeDir = ''
  beforeEach(() => { storeDir = mkdtempSync(join(tmpdir(), 'pm-notice-')) })
  afterEach(() => { rmSync(storeDir, { recursive: true, force: true }) })

  const NOTE = "model 'q' has not been measured on this PC on llama.cpp build b1"
  const make = () => new ProcessManager({ binaryPath: 'nope', modelPath: join(tmpdir(), 'no.gguf'), port: 1, storeDir, loadNotice: NOTE,
    readCard: async () => ({ gpu: { totalMib: 0, usedMib: 0, freeMib: 0, source: 'unavailable' as const }, holders: null }) })
  it('an eager engine: at the first finished task after the channel is wired, never twice', async () => {
    const pm = make(); const said: string[] = []
    await pm.observeServerLine(task(200, 40))                 // no channel yet: still owed
    pm.onWaiting = m => said.push(m)
    // Wiring the channel says nothing; the first finished task after it carries the notice, and the next does not
    // (final fix wave of slice M2, item 20: m15).
    expect(said.filter(m => m === NOTE)).toHaveLength(0)
    await pm.observeServerLine(task(200, 40))
    expect(said.filter(m => m === NOTE)).toHaveLength(1)
    await pm.observeServerLine(task(200, 40))
    expect(said.filter(m => m === NOTE)).toHaveLength(1)
  })
  it('a lazy engine: when its first load has finished', async () => {
    const pm = make(); const said: string[] = []
    pm.onWaiting = m => said.push(m)
    ;(pm as any).startProcess = async () => {}
    await pm.ensureRunningLazy({ readBusy: () => null, isPortOccupied: async () => false, maxWaitMs: 1000 })
    expect(said).toEqual([NOTE])
  })
  it('a reload of the model does not say it again, and a manager given no notice says nothing', async () => {
    const pm = make(); const said: string[] = []
    pm.onWaiting = m => said.push(m)
    ;(pm as any).startProcess = async () => {}
    const deps = { readBusy: () => null, isPortOccupied: async () => false, maxWaitMs: 1000 }
    await pm.ensureRunningLazy(deps)
    await pm.ensureRunningLazy(deps)
    await pm.observeServerLine(task(200, 40))
    expect(said).toEqual([NOTE])
    const plain = new ProcessManager({ binaryPath: 'nope', modelPath: join(tmpdir(), 'no.gguf'), port: 1, storeDir,
      readCard: async () => ({ gpu: { totalMib: 0, usedMib: 0, freeMib: 0, source: 'unavailable' as const }, holders: null }) })
    const none: string[] = []
    plain.onWaiting = m => none.push(m)
    ;(plain as any).startProcess = async () => {}
    await plain.ensureRunningLazy(deps)
    await plain.observeServerLine(task(200, 40))
    expect(none).toEqual([])
  })
})

describe('buildServerArgs: the vision file', () => {
  it('is --mmproj with the most tokens a picture may take, before the descriptor\'s own arguments', () => {
    const args = buildServerArgs({ modelPath: '/m.gguf', port: 1, visionFile: '/d/v.gguf', extraArgs: ['--metrics'] })
    const at = args.indexOf('--mmproj')
    expect(args.slice(at, at + 4)).toEqual(['--mmproj', '/d/v.gguf', '--image-max-tokens', '4096'])
    expect(at).toBeLessThan(args.indexOf('--metrics'))
  })
  it('none, no flag', () => {
    const args = buildServerArgs({ modelPath: '/m.gguf', port: 1 })
    expect(args).not.toContain('--mmproj')
    expect(args).not.toContain('--image-max-tokens')
  })
})
