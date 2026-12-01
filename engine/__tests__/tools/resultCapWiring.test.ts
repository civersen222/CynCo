/**
 * The cap on a tool result goes by the context window the model really has
 * (F269). `capToolResult` had two caps from the day it was written, 2,000
 * characters under a 64k window and 4,000 from there up, and nothing ever told
 * the tool runner the window: every result of every run was cut as for 32k,
 * on a model served with 131,072 tokens. In the chat that showed it, ten of
 * twenty-six MakeModel answers lost their middle: the print time, the list of
 * parts, and OpenSCAD's own "Ignoring unknown module".
 */
import { afterAll, describe, expect, it } from 'bun:test'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import { ToolExecutor } from '../../tools/executor.js'
import { capToolResult } from '../../tools/resultCap.js'
import type { LocalCodeConfig } from '../../config.js'
import type { Provider } from '../../provider.js'

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-cap-'))
afterAll(() => { fs.rmSync(DIR, { recursive: true, force: true, maxRetries: 5 }) })

/** A file whose Read result is about 3,000 characters: over the small cap, under the large one. */
const FILE = path.join(DIR, 'notes.txt')
fs.writeFileSync(FILE, Array.from({ length: 60 }, (_, i) => `line ${String(i + 1).padStart(2, '0')} of a file that is read whole`).join('\n') + '\n')

const approve = async () => true
const provider: Provider = {
  name: 'mock',
  async healthCheck() { return true },
  async listModels() { return [] },
  async probeCapabilities() { return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true } },
  async complete() { throw new Error('not used') },
  async *stream() { /* no turn runs here */ },
}
const config = (contextLength: number | undefined): LocalCodeConfig => ({
  baseUrl: 'http://localhost:11434', model: 'test', tier: 'auto', temperature: 0.7, maxOutputTokens: 8192, timeout: 120000,
  contextLength, tools: undefined, noScouts: true,
} as LocalCodeConfig)

describe('capToolResult', () => {
  it('keeps a result under its cap whole, and cuts a longer one in the middle: 2,000 characters under a 64k window, 4,000 from there up', () => {
    const text = 'x'.repeat(3000)
    expect(capToolResult(text, 131072)).toBe(text)
    expect(capToolResult(text, 64000)).toBe(text)
    const cut = capToolResult(text, 32768)
    expect(cut.length).toBe(1500 + '\n...(truncated 1000 chars)...\n'.length + 300)
    expect(cut).toContain('\n...(truncated 1000 chars)...\n')
    expect(capToolResult('x'.repeat(5000), 131072)).toContain('...(truncated 1000 chars)...')
  })
})

describe('the tool runner is told the window', () => {
  it('an executor caps by the window it is given: a number, or a function asked at each call', async () => {
    const small = new ToolExecutor({ cwd: DIR, requestApproval: approve, approveAll: true })
    expect((await small.execute('Read', { file_path: FILE })).output).toContain('...(truncated ')
    const large = new ToolExecutor({ cwd: DIR, requestApproval: approve, approveAll: true, contextLength: 131072 })
    const whole = (await large.execute('Read', { file_path: FILE })).output
    expect(whole).not.toContain('(truncated ')
    expect(whole).toContain('line 30 of a file that is read whole')
    // Asked at each call: the window can change under the executor (a model switch, a settings change).
    let window: number | undefined = 131072
    const live = new ToolExecutor({ cwd: DIR, requestApproval: approve, approveAll: true, contextLength: () => window })
    expect((await live.execute('Read', { file_path: FILE })).output).not.toContain('(truncated ')
    window = 16384
    expect((await live.execute('Read', { file_path: FILE })).output).toContain('...(truncated ')
    window = undefined
    expect((await live.execute('Read', { file_path: FILE })).output).toContain('...(truncated ')
  })

  it('the conversation loop tells its executor the window of its config, and follows a change of it', async () => {
    const loop = new ConversationLoop({ cwd: DIR, config: config(131072), provider, emit: () => {} })
    const executor = (loop as unknown as { executor: ToolExecutor }).executor
    const read = async () => (await executor.execute('Read', { file_path: FILE })).output
    expect(await read()).not.toContain('(truncated ')
    // The loop replaces its config object on a model switch and its fields on a settings change: the cap follows.
    ;(loop as unknown as { config: LocalCodeConfig }).config = config(32768)
    expect(await read()).toContain('...(truncated ')
  })
})
