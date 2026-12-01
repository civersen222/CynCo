/**
 * The finish chunk of a streamed reply (llama-server sends it on a chunk of its
 * own, with no usage and an empty delta) yields a message_delta carrying the
 * stop reason (F268). Before, it yielded nothing, so a reply cut at the output
 * cap read as a normal end.
 */
import { describe, expect, it } from 'vitest'
import { fromOpenAIStreamChunk } from '../../ollama/format.js'

const finish = (reason: string | null, extra: Record<string, unknown> = {}) => ({
  id: 'c', model: 'm',
  choices: [{ index: 0, delta: {}, finish_reason: reason }],
  ...extra,
}) as any

describe('fromOpenAIStreamChunk finish chunk (F268)', () => {
  it('a finish chunk of length yields max_tokens', () => {
    const events = fromOpenAIStreamChunk(finish('length'))
    expect(events).toEqual([{ type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: {} }])
  })

  it('a finish chunk of stop yields end_turn and one of tool_calls yields tool_use', () => {
    expect((fromOpenAIStreamChunk(finish('stop'))[0] as any).delta.stop_reason).toBe('end_turn')
    expect((fromOpenAIStreamChunk(finish('tool_calls'))[0] as any).delta.stop_reason).toBe('tool_use')
  })

  it('a chunk with no finish reason yields no stop event', () => {
    const events = fromOpenAIStreamChunk({
      id: 'c', model: 'm', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }],
    } as any)
    expect(events.some(e => e.type === 'message_delta')).toBe(false)
  })

  it('a usage-only chunk still yields its message_delta with an empty stop reason', () => {
    const events = fromOpenAIStreamChunk({
      id: 'c', model: 'm', choices: [],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    } as any)
    expect(events).toHaveLength(1)
    expect((events[0] as any).delta.stop_reason).toBe('')
    expect((events[0] as any).usage.input_tokens).toBe(3)
  })

  it('a chunk that carries usage and a finish reason keeps one usage event (no second stop event)', () => {
    const events = fromOpenAIStreamChunk(finish('length', { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }))
    const deltas = events.filter(e => e.type === 'message_delta')
    expect(deltas).toHaveLength(1)
    expect((deltas[0] as any).usage.input_tokens).toBe(3)
  })
})
