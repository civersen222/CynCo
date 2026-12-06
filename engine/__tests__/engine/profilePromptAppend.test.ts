/**
 * A profile's system_prompt_append reaches the model once, in the static part of
 * the prompt, and the prompt stays byte-stable across turns.
 */
import { describe, expect, it, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ConversationLoop } from '../../bridge/conversationLoop.js'
import { withProfileAppend } from '../../engine/systemPromptText.js'
import type { Provider, ModelCapabilities, CompletionRequest } from '../../provider.js'
import type { StreamEvent } from '../../types.js'
import type { LocalCodeConfig } from '../../config.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })

function config(): LocalCodeConfig {
  return {
    baseUrl: 'http://localhost:11434', model: 'test-model', tier: 'auto', temperature: 0.7,
    maxOutputTokens: 8192, timeout: 120000, contextLength: 131072, tools: undefined, noScouts: true, approveAll: true,
  } as LocalCodeConfig
}

async function turns(append: string | undefined, n: number) {
  const cwd = mkdtempSync(join(tmpdir(), 'cynco-append-'))
  dirs.push(cwd)
  const requests: CompletionRequest[] = []
  const provider: Provider = {
    name: 'mock',
    async healthCheck() { return true },
    async listModels() { return [] },
    async probeCapabilities(): Promise<ModelCapabilities> {
      return { tier: 'advanced', toolUse: 'native', thinking: 'none', vision: false, jsonMode: true, contextLength: 32768, streaming: true }
    },
    async complete() { throw new Error('not implemented') },
    async *stream(r: CompletionRequest): AsyncGenerator<StreamEvent> {
      requests.push(r)
      yield { type: 'message_start', message: { id: 'm', model: 'test-model', usage: { input_tokens: 10, output_tokens: 0 } } } as any
      yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } } as any
      yield { type: 'message_stop' } as any
    },
  } as Provider
  const loop = new ConversationLoop({
    cwd, provider, emit: () => {},
    config: { ...config(), ...(append ? { systemPromptAppend: append } : {}) },
  })
  for (let i = 0; i < n; i++) await loop.handleUserMessage('hello')
  return requests
}

describe('withProfileAppend', () => {
  const parts = ['ROLE', '', 'Working directory: C:/w']
  it('unset, blank or not text: the same array, untouched', () => {
    expect(withProfileAppend(parts, undefined)).toBe(parts)
    expect(withProfileAppend(parts, '  \n')).toBe(parts)
    expect(withProfileAppend(parts, 7 as any)).toBe(parts)
  })
  it('set: one blank line and the text, last, trimmed', () => {
    expect(withProfileAppend(parts, 'Answer in Danish.\n')).toEqual([...parts, '', 'Answer in Danish.'])
  })
})

describe('system_prompt_append reaches the model, once, in the stable part of the prompt', () => {
  const TEXT = 'Answer in Danish.'
  it('a real turn carries it exactly once, and the prompt up to its end is byte-identical on the next turn', async () => {
    const requests = await turns(TEXT, 2)
    expect(requests.length).toBeGreaterThan(1)
    const [a, b] = [String(requests[0].system), String(requests[requests.length - 1].system)]
    expect(a.split(TEXT).length - 1).toBe(1)
    expect(b.slice(0, b.indexOf(TEXT) + TEXT.length)).toBe(a.slice(0, a.indexOf(TEXT) + TEXT.length))
  })
  it('without the field the prompt does not carry it', async () => {
    expect(String((await turns(undefined, 1))[0].system)).not.toContain(TEXT)
  })
})

describe('system_prompt_append in a project chat (the project branch of the wrapper in conversationLoop)', () => {
  const TEXT = 'Answer in Danish.'
  it('the project prompt carries it exactly once, after the project text; without the field it does not', async () => {
    const { createProject } = await import('../../projects/layout.js')
    const { openBinding } = await import('../../projects/binding.js')
    const { makeLoop } = await import('../projects/loopScaffold.js')
    const { setProjectToolContext } = await import('../../projects/tools.js')
    try {
      for (const append of [TEXT, undefined]) {
        const home = mkdtempSync(join(tmpdir(), 'cynco-append-proj-'))
        dirs.push(home)
        const slug = createProject(home, { name: 'Append', instructions: 'Metric.' }).slug
        const { loop, calls } = makeLoop({ script: [], config: append ? { systemPromptAppend: append } : {} })
        const b = await openBinding({ home, slug, embed: null, embedModel: 'none', contextLength: 32768 })
        if (!b.ok) throw new Error(b.reason)
        await loop.startProjectSession(b.binding, b.messages)
        await loop.handleUserMessage('hello')
        const sys = String(calls[0].systemPrompt)
        expect(sys).toContain('<PROJECT>')
        if (append) {
          expect(sys.split(TEXT).length - 1).toBe(1)
          expect(sys.indexOf(TEXT)).toBeGreaterThan(sys.indexOf('Metric.'))
        } else {
          expect(sys).not.toContain(TEXT)
        }
      }
    } finally {
      setProjectToolContext(null)
    }
  })
})
