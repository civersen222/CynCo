// A Stop still ends a turn that is waiting on git (F225).
//
// The workspace snapshot after a tool batch, the path signatures around a Bash call and the end-of-task git
// facts are awaited now, where they used to hold the event loop. Then a Stop pressed during one of them
// could not even be received until git had returned; now it is received at once, and the turn must end as
// stopped at its next check, as it always did: no further model call, `message.complete` with "aborted",
// and the loop free for the next message.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { resetEventBus } from '../../vsm/eventBus.js'
import { globalContract } from '../../tools/contract.js'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import type { StreamEvent } from '../../types.js'
import { defaultConfig, mockProvider, textResponse, toolCall } from '../harness/liveHarness.js'
import { slowGit } from '../helpers/slowGit.js'

describe('a Stop while the tool batch is being tracked', () => {
  let root = ''
  let tempDir = ''
  let restorePath: () => void = () => {}

  beforeEach(() => {
    delete process.env._ABLATION_VSM_DISABLED
    resetEventBus()
    // As in vsm/snapshotLive.test.ts: a live, incomplete contract with enforcement off, so the scripted
    // provider's done-text ends the turn instead of being answered with another model call.
    globalContract.clear()
    globalContract.create('snapshotStop', '', ['never checked by this test'])
    globalContract.setEnforcementEnabled(false)
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-snapshot-stop-'))
    tempDir = path.join(root, 'work')
    fs.mkdirSync(tempDir)
    fs.writeFileSync(path.join(tempDir, 'target.txt'), 'original content\n')
    vi.stubGlobal('fetch', async (url: any) => {
      const u = String(url)
      if (u.includes('/api/chat')) return new Response(JSON.stringify({ message: { content: 'Progress: 7\nConfidence: 6\nTool Quality: 8\nStuckness: 2' } }), { status: 200 })
      if (u.includes('/api/ps')) return new Response(JSON.stringify({ models: [] }), { status: 200 })
      throw new Error(`snapshotStop fetch stub intercepted unexpected URL: ${u}`)
    })
  })

  afterEach(() => {
    restorePath()
    restorePath = () => {}
    vi.unstubAllGlobals()
    globalContract.clear()
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  })

  it('is received while git runs, and the turn ends as aborted with no further model call', async () => {
    const git = slowGit(path.join(root, 'slow-bin'), 1)
    const events: any[] = []
    const doneText = 'task complete: the new content has been written to the target file as requested; all done.'
    const responses: Array<() => Generator<StreamEvent>> = [
      () => toolCall(1, 'Write', { file_path: path.join(tempDir, 'target.txt').replace(/\\/g, '/'), content: 'modified by model\n' }),
      () => textResponse(doneText),
      () => textResponse(doneText),
    ]
    const provider = mockProvider(responses)
    let stopAskedAt = 0
    let stopSeenWhileGitRan = false
    let loop!: ConversationLoop
    loop = new ConversationLoop({
      config: defaultConfig(),
      provider,
      cwd: tempDir,
      emit: (e: any) => {
        events.push(e)
        // The Write has run: from here on git is slow (the batch's `add -A` comes next), and the owner
        // presses Stop 300 ms into it.
        if (e.type === 'tool.complete' && stopAskedAt === 0) {
          stopAskedAt = -1
          restorePath = git.use()
          setTimeout(() => {
            stopAskedAt = performance.now()
            // A timer firing here at all is the Stop being received while git runs: with a synchronous git
            // it could not fire before the batch had been tracked.
            stopSeenWhileGitRan = git.calls().length > 0 && events.every(x => x.type !== 'snapshot.taken')
            loop.abort()
          }, 300)
        }
      },
    })
    loop.setCwd(tempDir)

    await loop.handleUserMessage('please write the new content to that file')

    expect(stopAskedAt).toBeGreaterThan(0)
    expect(stopSeenWhileGitRan).toBe(true)
    expect(fs.readFileSync(path.join(tempDir, 'target.txt'), 'utf8')).toBe('modified by model\n')
    // The turn ended as stopped: one model call, never the second, and the loop is free.
    expect(provider.callCount()).toBe(1)
    const complete = events.filter(e => e.type === 'message.complete')
    expect(complete.map(e => e.stopReason)).toEqual(['aborted'])
    expect(loop.isProcessing).toBe(false)
    // What was started is finished, not torn: the batch was tracked and can be undone.
    restorePath()
    restorePath = () => {}
    expect(events.filter(e => e.type === 'snapshot.taken')).toHaveLength(1)
    expect((await loop.undoLastBatch()).ok).toBe(true)
    expect(fs.readFileSync(path.join(tempDir, 'target.txt'), 'utf8')).toBe('original content\n')
  }, 120_000)
})
