/**
 * `/model <name>` switches or refuses by name; it never relabels (model-choice design, goal 3).
 *
 * F277 made the relabel a refusal: under llama.cpp the server kept the model it started with, so a new name only
 * changed the label. Since the real switch (F292) `/model <name>` and `profile.activate` go to
 * `engine/llama/modelSwitch.ts`, which stops one model server and starts another or refuses with nothing stopped
 * (`engine/__tests__/llama/switchToProfile.test.ts`, `engine/__tests__/bootstrapSwitch.test.ts`). What is left of
 * F277 is the loop's own answer to a name handed to it in the middle of a turn, which is what an S5 model decision
 * does: still a refusal, and still never a label. Under Ollama the name is the model of the next request, as before.
 */
import { describe, expect, it, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import { applyProfileConfig, modelSwitchRefusal, PROFILE_FIELDS } from '../../config.js'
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

describe('modelSwitchRefusal: a name handed to the loop itself', () => {
  it('under llama.cpp another model is refused by name: a switch is made between turns, and the name is no label', () => {
    const said = modelSwitchRefusal('llama-cpp', 'qwen3.8-27b-nvfp4', 'qwen4-35b-a3b')
    expect(said).toMatch(/^qwen4-35b-a3b was not loaded/)
    expect(said).toMatch(/a model is switched between turns, by \/model <profile> or the dashboard's model list/)
    expect(said).toMatch(/keeps serving qwen3\.8-27b-nvfp4 until then/)
    expect(said).toMatch(/The name was not taken as a label\.$/)
  })
  it('the serving model\'s own name is nothing to refuse', () => {
    expect(modelSwitchRefusal('llama-cpp', 'qwen3.8-27b-nvfp4', 'qwen3.8-27b-nvfp4')).toBeNull()
  })
  it('under Ollama nothing is refused', () => {
    expect(modelSwitchRefusal('ollama', 'qwen3.8:27b', 'qwen3:14b')).toBeNull()
  })
})

describe('ConversationLoop.updateModel', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'cynco-modelswitch-'))
  dirs.push(cwd)
  const make = (provider: 'llama-cpp' | 'ollama', model: string) => {
    const held = { ...config(), provider, model } as LocalCodeConfig
    return { held, loop: new ConversationLoop({ cwd, provider: mockProvider, emit: () => {}, config: held }) }
  }
  it('under llama.cpp it answers with the refusal and leaves the label alone', () => {
    const { loop, held } = make('llama-cpp', 'qwen3.8-27b-nvfp4')
    expect(loop.updateModel('qwen4-35b-a3b')).toMatch(/qwen4-35b-a3b was not loaded/)
    expect((loop as any).config.model).toBe('qwen3.8-27b-nvfp4')
    expect(held.model).toBe('qwen3.8-27b-nvfp4')
  })
  it('under Ollama the name is taken, in the one config object the entry point holds too', () => {
    const { loop, held } = make('ollama', 'qwen3.8:27b')
    expect(loop.updateModel('qwen3:14b')).toBeNull()
    expect((loop as any).config.model).toBe('qwen3:14b')
    // Not a copy: a model switch and the Config tab change this same object, and the loop must go on reading it.
    expect((loop as any).config).toBe(held)
    expect(held.model).toBe('qwen3:14b')
  })
  it('a switch that changes the config in place is what the loop reads at its next look: model and budget', () => {
    const { loop, held } = make('llama-cpp', 'qwen3.8-27b-nvfp4')
    applyProfileConfig(held, { ...config(), provider: 'llama-cpp', model: 'qwen4-35b-a3b', contextLength: 262144, temperature: 1.0 } as LocalCodeConfig)
    expect((loop as any).config.model).toBe('qwen4-35b-a3b')
    expect((loop as any).config.contextLength).toBe(262144)
    expect((loop as any).config.temperature).toBe(1.0)
  })
})

describe('applyProfileConfig: what a switch replaces, and what it leaves', () => {
  it('the profile\'s fields follow; what the owner switched on in this session and the process\'s own settings stay', () => {
    const target = { ...config(), provider: 'llama-cpp', port: 8081, approveAll: true, model: 'a', contextLength: 131072, systemPromptAppend: 'old' } as LocalCodeConfig
    const next = { ...config(), provider: 'llama-cpp', port: 9999, approveAll: false, model: 'b', contextLength: 262144, systemPromptAppend: undefined, runtime: { reasoningBudget: 4096 } } as LocalCodeConfig
    applyProfileConfig(target, next)
    expect(target.model).toBe('b')
    expect(target.contextLength).toBe(262144)
    expect(target.runtime).toEqual({ reasoningBudget: 4096 })
    expect(target.systemPromptAppend).toBeUndefined()
    expect(target.approveAll).toBe(true) // /approve-all is the session's, not the profile's
    expect(target.port).toBe(8081)
  })
  it('names every field a profile can set', () => {
    // A field added to a profile and to loadConfig without being listed here would silently stay the old model's.
    const profileBacked = read('engine/config.ts').match(/profile\?\.\w+/g)!.map(m => m.slice('profile?.'.length))
    const camel = (s: string) => s.replace(/_(\w)/g, (_m, c: string) => c.toUpperCase())
    const expected = new Set(profileBacked.map(camel).filter(f => !['baseUrl', 'provider'].includes(f)))
    for (const field of expected) expect(PROFILE_FIELDS as readonly string[], `${field} is read from the profile in loadConfig and is not in PROFILE_FIELDS`).toContain(field)
  })
})

describe('the callers (source pins: main.ts cannot be imported, and S5 needs a firing rule)', () => {
  const main = read('engine/main.ts')
  it('/model under llama.cpp goes to the switch, by a profile\'s name or its model\'s, and never writes the label itself', () => {
    const block = main.slice(main.indexOf("case '/model':"), main.indexOf("case '/approve-all':"))
    expect(block).toMatch(/const target = resolveSwitchTarget\(args, booted\.models\.rows\(\)\)/)
    expect(block).toMatch(/else await switchModel\(target\.profile\)/)
    expect(block).not.toMatch(/config\.model = /)
    expect(block).not.toMatch(/model: args/)
  })
  it('profile.activate is the same switch, and no longer promises a restart nothing read', () => {
    const block = main.slice(main.indexOf("case 'profile.activate':"), main.indexOf("case 'session.end':"))
    expect(block).toMatch(/await switchModel\(String\(\(command as any\)\.name \?\? ''\)\)/)
    expect(main).not.toMatch(/will activate on next restart/)
  })
  it('the answer reaches both clients, and the label is the model that serves', () => {
    const announce = main.slice(main.indexOf('function announceModelSwitch'), main.indexOf('async function switchModel'))
    expect(announce).toContain('[System] ${outcome.message}')
    expect(announce).toMatch(/emitSessionReadyAgain\(\)/)
    expect(announce).toMatch(/source: 'llama-cpp', message: outcome\.message/)
    expect(announce).toMatch(/type: 'model\.serving' as const/)
    const again = main.slice(main.indexOf('function emitSessionReadyAgain'), main.indexOf('function announceModelSwitch'))
    expect(again).toMatch(/model: config\.model!/)
    expect(again).toMatch(/contextLength: config\.contextLength \?\? contextLength/)
  })
  it('the switch hands over the size of the conversation, so one that would not fit is refused', () => {
    expect(main).toMatch(/booted\.models\.switchTo\(profile, \{ contextUsed: loop\.contextUsed \}\)/)
  })
  it('both ways a budget is set (the terminal app and the Config tab) are held to the context the model server has', () => {
    const calls = main.match(/handleConfigUpdate\(config, [^\n]*\)/g)!
    expect(calls).toHaveLength(2)
    for (const call of calls) expect(call).toContain('{ servedContext: booted.models?.servedContext() }')
  })
  it('S5: the decision goes through updateModel, the only place the loop writes the label', () => {
    const src = read('engine/bridge/conversationLoop.ts')
    expect(src).toMatch(/const refused = this\.updateModel\(decision\.model\)/)
    expect(src.match(/this\.config\.model = /g)).toHaveLength(1)
    expect(src).not.toMatch(/this\.config = \{ \.\.\.this\.config/)
  })
  it('the chat-template warning is read from a handle that outlives the global (F294)', () => {
    // R3 widened the handle's type (its `modelState`, read by the start-up check); the handle is the same one.
    expect(main).toMatch(/const llamaPm: \{ templateWarning: string \| null[^}]*\} \| null = \(globalThis as any\)\.__llamaProcessManager \?\? null/)
    // The handle is taken before the global is deleted, and no reader asks the global after that.
    const removal = 'delete (globalThis as any).__llamaProcessManager'
    const taken = main.indexOf('const llamaPm:')
    const deleted = main.indexOf(removal)
    expect(taken).toBeGreaterThan(-1)
    expect(taken).toBeLessThan(deleted)
    expect(main.slice(deleted + removal.length)).not.toContain('__llamaProcessManager')
  })
  it('the user guide says /model switches, or refuses by name', () => {
    const row = read('docs/USER_GUIDE.md').split('\n').find(l => l.startsWith('| `/model <name>`'))!
    expect(row).toMatch(/llama\.cpp: switches to that profile/)
    expect(row).toMatch(/refused by name with nothing stopped/)
    expect(row).toMatch(/conversation is kept/)
  })
})
