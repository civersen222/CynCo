/**
 * The stop reason of a reply the provider cut at the output cap (F268) survives
 * the translator, in native and simulated mode. Before, a provider's
 * `max_tokens` was dropped at message_stop (native) and every provider
 * message_delta was dropped (simulated), so a cut reply reached the loop as a
 * normal end.
 */
import { describe, expect, it } from 'vitest'
import { translateStream } from '../../engine/streamTranslator.js'
import type { StreamEvent } from '../../types.js'

async function* fromArray<T>(items: T[]): AsyncIterable<T> {
  for (const item of items) yield item
}

async function collect(source: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = []
  for await (const e of source) out.push(e)
  return out
}

const start: StreamEvent = { type: 'message_start', message: { id: 'm', model: 'x', usage: { input_tokens: 1, output_tokens: 0 } } } as any
const finalDeltas = (events: StreamEvent[]) => events.filter(e => e.type === 'message_delta') as any[]

describe('native mode keeps the provider stop reason (F268)', () => {
  it('a provider max_tokens reaches the final message_delta', async () => {
    const out = await collect(translateStream(fromArray<StreamEvent>([
      start,
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'cut off' } } as any,
      { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: {} } as any,
      { type: 'message_stop' },
    ])))
    expect(finalDeltas(out).at(-1).delta.stop_reason).toBe('max_tokens')
  })

  it('a cut reply that holds a tool call still says max_tokens (the loop decides what to run)', async () => {
    const out = await collect(translateStream(fromArray<StreamEvent>([
      start,
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'Write', input: {} } } as any,
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"a":' } } as any,
      { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: {} } as any,
      { type: 'message_stop' },
    ])))
    expect(finalDeltas(out).at(-1).delta.stop_reason).toBe('max_tokens')
  })

  it('without a provider stop reason the result is unchanged: tool_use with a tool block, end_turn without', async () => {
    const withTool = await collect(translateStream(fromArray<StreamEvent>([
      start,
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name: 'Read', input: {} } } as any,
      { type: 'message_stop' },
    ])))
    expect(finalDeltas(withTool).at(-1).delta.stop_reason).toBe('tool_use')
    const plain = await collect(translateStream(fromArray<StreamEvent>([
      start,
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } } as any,
      { type: 'message_stop' },
    ])))
    expect(finalDeltas(plain).at(-1).delta.stop_reason).toBe('end_turn')
  })
})

describe('simulated mode keeps the provider stop reason and usage (F268)', () => {
  it('a provider max_tokens reaches the final message_delta', async () => {
    const out = await collect(translateStream(fromArray<StreamEvent>([
      start,
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'half a plan' } } as any,
      { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: {} } as any,
      { type: 'message_stop' },
    ]), { simulatedToolUse: true }))
    expect(finalDeltas(out).at(-1).delta.stop_reason).toBe('max_tokens')
  })

  it('an empty reply cut at the cap is max_tokens too', async () => {
    const out = await collect(translateStream(fromArray<StreamEvent>([
      start,
      { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: {} } as any,
      { type: 'message_stop' },
    ]), { simulatedToolUse: true }))
    expect(finalDeltas(out).at(-1).delta.stop_reason).toBe('max_tokens')
  })

  it('the provider usage message_delta passes through (it used to be dropped)', async () => {
    const out = await collect(translateStream(fromArray<StreamEvent>([
      start,
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hi' } } as any,
      { type: 'message_delta', delta: { stop_reason: '' }, usage: { input_tokens: 42, output_tokens: 9 } } as any,
      { type: 'message_stop' },
    ]), { simulatedToolUse: true }))
    const usage = finalDeltas(out).find(d => d.usage?.input_tokens === 42)
    expect(usage).toBeDefined()
    expect(usage.usage.output_tokens).toBe(9)
    // the reply without a provider stop reason still ends as end_turn
    expect(finalDeltas(out).at(-1).delta.stop_reason).toBe('end_turn')
  })
})
