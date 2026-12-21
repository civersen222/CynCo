/**
 * The decision episode is recorded by the real loop at the task boundary, and only when the owner asked for it
 * (the brief of 2026-12-20, section 6; section 12: "Learning off ... no new private capture").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import { cyncoHome } from '../../paths.js'
import { initTrajectoryRecorder } from '../../training/trajectoryRecorder.js'
import { globalContract } from '../../tools/contract.js'
import { EpisodeStore, scopeOf } from '../../learning/episodes.js'
import type { Provider, ModelCapabilities, CompletionRequest } from '../../provider.js'
import type { StreamEvent } from '../../types.js'
import type { LocalCodeConfig } from '../../config.js'

// The suite's own CynCo home (a temp folder of this run: engine/__tests__/setup/suiteRunFolder.ts); only its
// learning folder is written here, and removed after each test.
let home: string, cwd: string, traj: string
const saved = process.env.LOCALCODE_LEARNING
beforeEach(() => {
  home = cyncoHome()
  rmSync(join(home, 'learning'), { recursive: true, force: true })
  cwd = mkdtempSync(join(tmpdir(), 'cynco-learncwd-'))
  traj = mkdtempSync(join(tmpdir(), 'cynco-learntraj-'))
  globalContract.clear()
})
afterEach(() => {
  if (saved === undefined) delete process.env.LOCALCODE_LEARNING; else process.env.LOCALCODE_LEARNING = saved
  globalContract.clear()
  rmSync(join(home, 'learning'), { recursive: true, force: true })
  for (const d of [cwd, traj]) rmSync(d, { recursive: true, force: true, maxRetries: 5 })
})

const config = (): LocalCodeConfig => ({
  baseUrl: 'http://localhost:11434', provider: 'ollama', model: 'test-model', tier: 'auto', temperature: 0.7, maxOutputTokens: 8192,
  timeout: 120000, contextLength: 131072, tools: undefined, noScouts: true, approveAll: true,
} as LocalCodeConfig)

function* text(t: string): Generator<StreamEvent> {
  yield { type: 'message_start', message: { id: 'm', model: 'test-model', usage: { input_tokens: 10, output_tokens: 0 } } } as any
  yield { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } as any
  yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } } as any
  yield { type: 'content_block_stop', index: 0 } as any
  yield { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } } as any
  yield { type: 'message_stop' } as any
}

const provider = (): Provider => ({
  name: 'mock',
  async healthCheck() { return true },
  async listModels() { return [] },
  async probeCapabilities(): Promise<ModelCapabilities> { return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true } },
  async complete() { throw new Error('not used') },
  async *stream(_r: CompletionRequest): AsyncGenerator<StreamEvent> { yield* text('The answer is 4.') },
})

async function oneTask(): Promise<void> {
  initTrajectoryRecorder(traj)
  const loop = new ConversationLoop({ cwd, config: config(), provider: provider(), emit: () => {}, allowedTools: ['Read'] })
  await loop.handleUserMessage('What is two plus two?')
}

function policy(projects: string[]): void {
  mkdirSync(join(home, 'learning'), { recursive: true })
  writeFileSync(join(home, 'learning', 'policy.json'), JSON.stringify({ projects }))
}

describe('the loop records a decision episode at the task boundary', () => {
  it('learning off: a policy naming this folder, and still nothing written', async () => {
    delete process.env.LOCALCODE_LEARNING
    policy([scopeOf({ projectSlug: null, cwd })])
    await oneTask()
    expect(existsSync(new EpisodeStore(home).dir)).toBe(false)
  }, 30000)

  it('observing, the folder not in the policy: nothing written', async () => {
    process.env.LOCALCODE_LEARNING = 'observe'
    policy(['folder:somewhere/else'])
    await oneTask()
    expect(existsSync(new EpisodeStore(home).dir)).toBe(false)
  }, 30000)

  it('a learning store that cannot be written costs the task nothing: the turn ends, the reward is labelled, the failure is logged', async () => {
    process.env.LOCALCODE_LEARNING = 'observe'
    policy([scopeOf({ projectSlug: null, cwd })])
    // A file where the episodes folder should be: every write of the store throws.
    writeFileSync(join(home, 'learning', 'episodes'), 'not a folder')
    const errors: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')) })
    try {
      await oneTask()
    } finally { spy.mockRestore() }
    expect(errors.join('\n')).toMatch(/\[learning\] The episode of task-[^ ]+ was not recorded/)
    expect(readdirSync(join(traj, 'rewards')).filter(f => f.endsWith('.reward.json'))).toHaveLength(1)
  }, 30000)

  it('observing, the folder in the policy: one task episode with no text, its route and its measured outcome', async () => {
    process.env.LOCALCODE_LEARNING = 'observe'
    policy([scopeOf({ projectSlug: null, cwd })])
    await oneTask()
    const { episodes } = new EpisodeStore(home).read()
    expect(episodes).toHaveLength(1)
    expect(episodes[0]).toMatchObject({
      operation: 'task', specialist: null, steps: [], content: false, projectId: scopeOf({ projectSlug: null, cwd }),
      route: { provider: 'ollama', model: 'test-model', adapter: null },
      // A question with no authored contract: the labeler measured no completion, and unknown is what is written.
      outcome: 'unknown', outcomes: 1,
    })
    expect(episodes[0].harnessVersion).toMatch(/^p-[0-9a-f]{12}$/)
    expect(JSON.stringify(episodes[0])).not.toContain('two plus two')
  }, 30000)
})
