/**
 * F277: `/model <name>` and S5's model decision refuse by name under llama.cpp, where a
 * switch would only change the label; under Ollama the label (and the next request) change.
 */
import { describe, expect, it, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import { modelSwitchRefusal } from '../../config.js'
import type { Provider, ModelCapabilities } from '../../provider.js'
import type { LocalCodeConfig } from '../../config.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')

function config(): LocalCodeConfig {
  return {
    baseUrl: 'http://localhost:11434', model: 'test-model', tier: 'auto', temperature: 0.7,
    maxOutputTokens: 8192, timeout: 120000, contextLength: 131072, tools: undefined, noScouts: true, approveAll: true,
  } as LocalCodeConfig
}

const mockProvider = {
  name: 'mock',
  async healthCheck() { return true },
  async listModels() { return [] },
  async probeCapabilities(): Promise<ModelCapabilities> {
    return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true }
  },
  async complete() { throw new Error('not implemented') },
  async *stream() { /* no turn is run here */ },
} as unknown as Provider

describe('modelSwitchRefusal (F277)', () => {
  it('under llama.cpp another model is refused by name, with what is loaded and what to do', () => {
    const said = modelSwitchRefusal('llama-cpp', 'qwen3.8-27b-nvfp4', 'qwen4-35b-a3b-q4km')
    expect(said).toMatch(/^qwen4-35b-a3b-q4km was not loaded/)
    expect(said).toMatch(/keeps the model it started with \(qwen3\.8-27b-nvfp4\)/)
    expect(said).toMatch(/restart the engine/)
  })
  it('the loaded model\'s own name is nothing to refuse', () => {
    expect(modelSwitchRefusal('llama-cpp', 'qwen3.8-27b-nvfp4', 'qwen3.8-27b-nvfp4')).toBeNull()
  })
  it('under Ollama nothing is refused', () => {
    expect(modelSwitchRefusal('ollama', 'qwen3.8:27b', 'qwen3:14b')).toBeNull()
  })
})

describe('ConversationLoop.updateModel', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'cynco-modelswitch-'))
  dirs.push(cwd)
  const loop = (provider: 'llama-cpp' | 'ollama', model: string) =>
    new ConversationLoop({ cwd, provider: mockProvider, emit: () => {}, config: { ...config(), provider, model } as LocalCodeConfig })
  it('under llama.cpp it answers with the refusal and leaves the label alone', () => {
    const l = loop('llama-cpp', 'qwen3.8-27b-nvfp4')
    expect(l.updateModel('qwen4-35b-a3b-q4km')).toMatch(/qwen4-35b-a3b-q4km was not loaded/)
    expect((l as any).config.model).toBe('qwen3.8-27b-nvfp4')
  })
  it('under Ollama it relabels, as before', () => {
    const l = loop('ollama', 'qwen3.8:27b')
    expect(l.updateModel('qwen3:14b')).toBeNull()
    expect((l as any).config.model).toBe('qwen3:14b')
  })
})

describe('the two callers read the answer (source pins: main.ts cannot be imported, and S5 needs a firing rule)', () => {
  it('/model: the label, config.model and session.ready follow the answer', () => {
    const main = read('engine/main.ts')
    const block = main.slice(main.indexOf("case '/model':"), main.indexOf("case '/approve-all':"))
    expect(block).toMatch(/const refused = loop\.updateModel\(args\)/)
    expect(block).toMatch(/if \(!refused\) config\.model = args/)
    expect(block).toContain('[System] ${refused}')
    expect(block).toMatch(/model: config\.model!/)
    expect(block).not.toMatch(/model: args/)
  })
  it('S5: the decision goes through updateModel, the only place the label is written', () => {
    const src = read('engine/bridge/conversationLoop.ts')
    expect(src).toMatch(/const refused = this\.updateModel\(decision\.model\)/)
    expect(src.match(/this\.config = \{ \.\.\.this\.config, model \}/g)).toHaveLength(1)
  })
  it('the user guide no longer calls /model a switch under llama.cpp', () => {
    const row = read('docs/USER_GUIDE.md').split('\n').find(l => l.startsWith('| `/model <name>`'))!
    expect(row).toMatch(/llama\.cpp/)
    expect(row).toMatch(/refused/)
  })
})
