/**
 * F287: an approval card nobody answered was answered `false`, the same as the user's Deny, and the model
 * read "Tool call denied by user". On the live engine on 2026-12-05 the model then reasoned that the user had
 * refused its command and tried another. The card had waited five minutes with nobody at the page. Now the
 * wait answers 'unanswered', and the model reads that nobody answered and nobody denied it.
 */
import { describe, it, expect, vi, afterEach, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ToolExecutor, APPROVAL_WAIT_MS, approvalRefusalText, type ApprovalAnswer, type RequestApprovalFn } from '../../tools/executor.js'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import type { Provider, ModelCapabilities } from '../../provider.js'
import type { LocalCodeConfig } from '../../config.js'
import type { EngineEvent } from '../../bridge/protocol.js'

const cwd = mkdtempSync(join(tmpdir(), 'cynco-approval-'))
afterAll(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 5 }))
afterEach(() => vi.useRealTimers())

function executorAnswering(answer: ApprovalAnswer, grader?: ConstructorParameters<typeof ToolExecutor>[0]['grader']) {
  const asked: string[] = []
  const ex = new ToolExecutor({ cwd, requestApproval: async (tool) => { asked.push(tool); return answer }, ...(grader ? { grader } : {}) })
  return { ex, asked }
}

describe('what the model reads for a call that was not approved (F287)', () => {
  it('an unanswered card says nobody answered and nobody denied it, and nothing runs', async () => {
    const { ex, asked } = executorAnswering('unanswered')
    const r = await ex.execute('Bash', { command: 'echo ran-it' })
    expect(asked).toEqual(['Bash'])
    expect(r.isError).toBe(true)
    expect(r.output).toBe(approvalRefusalText('Bash', 'unanswered'))
    expect(r.output).toContain('Not run: Bash waited 5 minutes')
    expect(r.output).toContain('nobody answered')
    expect(r.output).toContain('did not deny it')
    expect(r.output).not.toContain('denied by user')
    expect(r.output).not.toContain('ran-it')
  })

  it("the user's Deny still reads as a denial", async () => {
    const { ex } = executorAnswering(false)
    const r = await ex.execute('Bash', { command: 'echo ran-it' })
    expect(r).toEqual({ output: 'Tool call denied by user: Bash', isError: true })
  })

  it('a project chat (grader) gives the same unanswered answer', async () => {
    const { ex, asked } = executorAnswering('unanswered', () => ({ level: 'risky', reason: 'r' }))
    const r = await ex.execute('Bash', { command: 'echo ran-it' })
    expect(asked).toEqual(['Bash'])
    expect(r.output).toContain('nobody answered')
    expect(r.output).not.toContain('ran-it')
  })

  it('an approval runs the call', async () => {
    const { ex } = executorAnswering(true)
    const r = await ex.execute('Bash', { command: 'echo ran-it' })
    expect(r.isError).toBe(false)
    expect(r.output).toContain('ran-it')
  })
})

function config(): LocalCodeConfig {
  return {
    baseUrl: 'http://localhost:11434', model: 'test-model', tier: 'auto', temperature: 0.7,
    maxOutputTokens: 8192, timeout: 120000, contextLength: 131072, tools: undefined, noScouts: true, approveAll: false,
    provider: 'llama-cpp', port: 0,
  } as LocalCodeConfig
}

function stubProvider(): Provider {
  return {
    name: 'mock',
    async healthCheck() { return true },
    async listModels() { return [] },
    async probeCapabilities(): Promise<ModelCapabilities> {
      return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true }
    },
    async complete() { throw new Error('not implemented') },
    async *stream() { /* unused */ },
  } as unknown as Provider
}

function loopRig() {
  const events: EngineEvent[] = []
  const loop = new ConversationLoop({ cwd, emit: (e: EngineEvent) => { events.push(e) }, config: config(), provider: stubProvider() })
  const requestApproval = (loop as unknown as { executor: { requestApproval: RequestApprovalFn } }).executor.requestApproval
  const requestId = () => (events.find(e => e.type === 'approval.request') as { requestId: string } | undefined)?.requestId
  return { loop, events, requestApproval, requestId }
}

describe("the loop's approval card (F287)", () => {
  it('waits APPROVAL_WAIT_MS (five minutes), then answers unanswered and is no longer pending', async () => {
    vi.useFakeTimers()
    const { loop, requestApproval } = loopRig()
    let answer: ApprovalAnswer | undefined
    void requestApproval('Bash', { command: 'x' }, 'high').then(a => { answer = a })
    expect(loop.pendingDecisions()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(APPROVAL_WAIT_MS - 1)
    expect(answer).toBeUndefined()
    expect(loop.pendingDecisions()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(answer).toBe('unanswered')
    expect(loop.pendingDecisions()).toHaveLength(0)
    expect(APPROVAL_WAIT_MS).toBe(300_000)
  })

  it("a Deny before the wait ends is the user's false, and the wait's end changes nothing after it", async () => {
    vi.useFakeTimers()
    const { loop, requestApproval, requestId } = loopRig()
    let answer: ApprovalAnswer | undefined
    void requestApproval('Bash', { command: 'x' }, 'high').then(a => { answer = a })
    loop.handleApprovalResponse(requestId()!, false)
    await vi.advanceTimersByTimeAsync(APPROVAL_WAIT_MS)
    expect(answer).toBe(false)
  })

  it('an Approve before the wait ends is true', async () => {
    vi.useFakeTimers()
    const { loop, requestApproval, requestId } = loopRig()
    let answer: ApprovalAnswer | undefined
    void requestApproval('Bash', { command: 'x' }, 'high').then(a => { answer = a })
    loop.handleApprovalResponse(requestId()!, true)
    await vi.advanceTimersByTimeAsync(APPROVAL_WAIT_MS)
    expect(answer).toBe(true)
  })
})
