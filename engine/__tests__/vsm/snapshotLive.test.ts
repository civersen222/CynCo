import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { resetEventBus } from '../../vsm/eventBus.js'
import { globalContract } from '../../tools/contract.js'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
// @ts-ignore — untyped harness module
import { createMissionCollector } from '../../../scripts/cynco-ledger.mjs'

import type { StreamEvent } from '../../types.js'
import { defaultConfig, mockProvider, textResponse, toolCall } from '../harness/liveHarness.js'

// ── Proving test: after-batch snapshot fires organically ──────────────

describe('snapshot surfacing — loop level', () => {
  let tempDir = ''
  let targetFile = ''

  beforeEach(() => {
    // Ablation env var must be absent so CyberneticsGovernance activates.
    delete process.env._ABLATION_VSM_DISABLED
    // Fresh event bus per test — the singleton accumulates otherwise.
    resetEventBus()
    // Contract enforcement off for the session: auto-created "pending"
    // assertions can never be satisfied by the mock provider, and enforcement
    // would answer each done-text with another model call. Switching it off on
    // an empty contract does not hold: the loop auto-creates a contract from the
    // user message and ContractState.create() switches enforcement back on
    // (193299fe). The loop keeps a live, incomplete contract instead, so one is
    // made first and enforcement is switched off after it.
    globalContract.clear()
    globalContract.create('snapshotLive', '', ['never checked by this test'])
    globalContract.setEnforcementEnabled(false)

    // The snapshot attaches to THIS temp dir — never the repo root, where
    // initSnapshot would `git add -A` the whole repo into a live
    // .cynco-snapshots/ from real CynCo sessions.
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-snapshot-live-'))
    targetFile = path.join(tempDir, 'target.txt')
    fs.writeFileSync(targetFile, 'original content\n')

    // Loud URL-guard fetch stub: default reflection frequency is 8 so a
    // 2-iteration session never reflects, but S2 polls /api/ps and any stray
    // fetch must fail loudly instead of hitting the network.
    vi.stubGlobal('fetch', async (url: any) => {
      const u = String(url)
      if (u.includes('/api/chat')) {
        return new Response(
          JSON.stringify({
            message: { content: 'Progress: 7\nConfidence: 6\nTool Quality: 8\nStuckness: 2' },
          }),
          { status: 200 },
        )
      }
      if (u.includes('/api/ps')) {
        return new Response(JSON.stringify({ models: [] }), { status: 200 })
      }
      throw new Error(`snapshotLive fetch stub intercepted unexpected URL: ${u}`)
    })
  })

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5 })
    vi.unstubAllGlobals()
  })

  it('scripted Write batch fires the after-batch snapshot, lands in the ledger turn record, and undoLastBatch reverts the file', async () => {
    const { ConversationLoop } = await import('../../bridge/conversationLoop.js')

    const filePath = targetFile.replace(/\\/g, '/')
    const events: any[] = []

    // Timeline:
    //   iter 1 (i=0): provider call → toolCall Write → execute (approveAll) →
    //                 after-batch snapshot block fires → snapshot.taken
    //   iter 2 (i=1): provider call → textResponse done → end_turn
    // Spare done-texts follow in case governance nudges add extra model calls.
    const doneText = 'task complete — the new content has been written to the target file as requested; all done.'
    const responses: Array<() => Generator<StreamEvent>> = [
      () => toolCall(1, 'Write', { file_path: filePath, content: 'modified by model\n' }),
      () => textResponse(doneText),
      () => textResponse(doneText),
      () => textResponse(doneText),
    ]

    const provider = mockProvider(responses)

    const loop = new ConversationLoop({
      config: defaultConfig(),
      provider,
      emit: (e) => events.push(e),
      // CRITICAL: the constructor runs initSnapshot(opts.cwd ?? process.cwd())
      // — without this, construction itself would stage the repo root.
      cwd: tempDir,
    })
    // Production re-root path (main.ts user.message handler): executor, LSP,
    // and snapshot all point at the project dir before the message runs.
    loop.setCwd(tempDir)

    // Classifies as file_operation ("write"/"file").
    await loop.handleUserMessage('please write the new content to that file')

    // The loop must not have been halted by the kill switch — if it was, the
    // scripted Write is failing (temp dir setup or approval broken).
    const halted = events.filter((e: any) => e.type === 'message.complete' && e.stopReason === 'halted')
    expect(halted.length).toBe(0)

    // The after-batch snapshot block fired organically with a real git diff.
    const taken = events.filter((e: any) => e.type === 'snapshot.taken')
    expect(taken.length).toBeGreaterThanOrEqual(1)
    expect(taken[0].filesChanged).toBeGreaterThanOrEqual(1)
    expect(taken[0].hash).not.toBe(taken[0].prevHash)

    // The Write actually landed on disk.
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('modified by model\n')

    // And the snapshot lands in a ledger turn record via the real collector.
    const collector = createMissionCollector(() => 1000)
    for (const e of events) collector.ingest(e)
    expect(collector.turns.some((t: any) => t.snapshot && t.snapshot.hash === taken[0].hash)).toBe(true)

    // /undo path: revert the batch, file back to original, restore event out.
    const result = await loop.undoLastBatch()
    expect(result.ok).toBe(true)
    expect(fs.readFileSync(targetFile, 'utf8')).toBe('original content\n')
    expect(events.some((e: any) => e.type === 'snapshot.restored' && e.hash === taken[0].prevHash)).toBe(true)
  }, 60000)
})
