/**
 * One message from the engine, and what happens when the page's own handling of it throws.
 *
 * Until 2026-12-30 the socket's `onmessage` wrapped everything in one `try` with an empty `catch` ("ignore
 * malformed messages"): a message that was not JSON was ignored, which is right, and so was every error the
 * page's own handler threw, which hid a broken handler from the console, from the preview's count of page
 * errors and from the look check. A handler that throws is now said in the console and the page goes on.
 *
 * The page function is lifted out of the dashboard page by its text and run with stand-ins.
 */
import { describe, expect, it } from 'vitest'
import { dashboardPage } from '../helpers/dashboardPage.js'

const html = dashboardPage()

/** The source of a top-level function of the page, by brace matching. */
function lift(name: string): string {
  const start = html.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('function ' + name + ' not found in the dashboard page')
  let depth = 0
  for (let i = html.indexOf('{', start); i < html.length; i++) {
    if (html[i] === '{') depth++
    else if (html[i] === '}' && --depth === 0) return html.slice(start, i + 1)
  }
  throw new Error('function ' + name + ' does not end')
}

type Calls = { handled: string[]; rendered: number; errors: string[] }

/** `onSocketMessage` with the page's other functions replaced: `handle` is what handling a message does. */
function page(handle: (event: { type: string }) => void, redraw: () => void = () => {}): { send: (data: string) => void; calls: Calls } {
  const calls: Calls = { handled: [], rendered: 0, errors: [] }
  const send = new Function('handleEvent', 'render', 'console', `${lift('onSocketMessage')}; return onSocketMessage;`)(
    (event: { type: string }) => { calls.handled.push(event.type); handle(event) },
    () => { calls.rendered++; redraw() },
    { error: (line: string) => { calls.errors.push(String(line)) } },
  ) as (data: string) => void
  return { send, calls }
}

describe('a message from the engine', () => {
  it('is handled and the page redrawn', () => {
    const p = page(() => {})
    p.send(JSON.stringify({ type: 'stream.token', text: 'x' }))
    expect(p.calls).toEqual({ handled: ['stream.token'], rendered: 1, errors: [] })
  })

  it('that is not JSON is ignored, as before: nothing is handled and nothing is said', () => {
    const p = page(() => {})
    expect(() => p.send('{"type": "stream.tok')).not.toThrow()
    expect(p.calls).toEqual({ handled: [], rendered: 0, errors: [] })
  })

  it('whose handler throws is said in the console with the message\'s type, and the next message is still handled', () => {
    const p = page(event => { if (event.type === 'tool.start') throw new Error('rows is undefined') })
    expect(() => p.send(JSON.stringify({ type: 'tool.start', toolId: 't1' }))).not.toThrow()
    expect(p.calls.errors).toHaveLength(1)
    expect(p.calls.errors[0]).toContain('tool.start')
    expect(p.calls.errors[0]).toContain('rows is undefined')
    p.send(JSON.stringify({ type: 'stream.token', text: 'x' }))
    expect(p.calls.handled).toEqual(['tool.start', 'stream.token'])
    expect(p.calls.errors).toHaveLength(1)
  })

  it('whose redraw throws is said too', () => {
    const p = page(() => {}, () => { throw new Error('no such panel') })
    expect(() => p.send(JSON.stringify({ type: 'governance.status' }))).not.toThrow()
    expect(p.calls.errors).toHaveLength(1)
    expect(p.calls.errors[0]).toContain('no such panel')
  })

  it('reaches the page only through that function: the socket has no catch of its own that could swallow it', () => {
    const connect = lift('connectWS')
    expect(connect).toContain('onSocketMessage(evt.data)')
    expect(connect).not.toMatch(/catch \(e\) \{ \/\* ignore malformed messages \*\/ \}/)
  })
})
