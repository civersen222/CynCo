/**
 * The model's thinking is not drawn as chat text (F299).
 *
 * On 2026-12-08 the first chat served by Qwen4 showed, between a WebFetch row
 * and the answer, the line "Summarize in two sentences, including the URL.",
 * and after the answer "The user is saying to call a tool right now. ...".
 * Both are `thinking` blocks in the session journal (session-1796778249947,
 * events 16 and 18): the server's reasoning channel, the provider, the stream
 * translator and the loop each kept them apart from the answer, and the loop
 * sent them as `stream.thinking`. The page drew a thinking block as its text,
 * dim and cut to one line, with nothing that said what it was. Qwen3.8 thinks
 * before every reply and at length ("The user wants ..."), which reads as
 * thinking; Qwen4 thinks in one short imperative line, which reads as a stray
 * line of the answer.
 *
 * The page's own functions, lifted by text, drawing the recorded frames into a
 * small stand-in for the Chat pane.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { dashboardPage } from '../helpers/dashboardPage.js'

const here = dirname(fileURLToPath(import.meta.url))
const html = dashboardPage()
const RECORDED = JSON.parse(readFileSync(join(here, '../fixtures/answered-question-chats.json'), 'utf8')).turns

function scripts(): string {
  const out: string[] = []
  const re = /<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) out.push(m[1]!)
  return out.join('\n')
}
function fnSource(name: string): string {
  const js = scripts()
  const start = js.indexOf(`function ${name}(`)
  expect(start, `function ${name} not found`).toBeGreaterThan(-1)
  const close = /\r?\n\}\r?\n/.exec(js.slice(start))
  expect(close).not.toBeNull()
  return js.slice(start, start + close!.index + close![0].length)
}
/** The declarations of one CSS selector in the page's style block, spaces removed. */
function cssOf(selector: string): string {
  const style = /<style\b[^>]*>([\s\S]*?)<\/style>/i.exec(html)![1]!
  const at = style.split(/\r?\n/).findIndex(l => l.trimStart().startsWith(selector + ' {'))
  expect(at, `no rule for ${selector}`).toBeGreaterThan(-1)
  const rest = style.split(/\r?\n/).slice(at).join('\n')
  return rest.slice(rest.indexOf('{') + 1, rest.indexOf('}')).replace(/\s+/g, '')
}

/** As much of an element as the two page functions use. */
class El {
  className = ''
  dataset: Record<string, string> = {}
  children: El[] = []
  onclick: (() => void) | null = null
  scrollTop = 0
  scrollHeight = 0
  private own = ''
  constructor(readonly tag: string) {}
  get classes(): string[] { return this.className.split(/\s+/).filter(Boolean) }
  classList = {
    toggle: (c: string) => { this.className = this.classes.includes(c) ? this.classes.filter(x => x !== c).join(' ') : [...this.classes, c].join(' ') },
    contains: (c: string) => this.classes.includes(c),
  }
  appendChild(child: El): El { this.children.push(child); return child }
  get firstChild(): El | null { return this.children[0] ?? null }
  get lastChild(): El | null { return this.children[this.children.length - 1] ?? null }
  get lastElementChild(): El | null { return this.lastChild }
  get textContent(): string { return this.children.length ? this.children.map(c => c.textContent).join('') : this.own }
  set textContent(v: string) { this.children = []; this.own = v }
  querySelector(sel: string): El | null {
    if (sel !== '.chat-thinking:last-child') throw new Error(`unexpected selector ${sel}`)
    const last = this.lastChild
    return last && last.classes.includes('chat-thinking') ? last : null
  }
  querySelectorAll(sel: string): El[] {
    if (sel !== '.chat-thinking') throw new Error(`unexpected selector ${sel}`)
    return this.children.filter(c => c.classes.includes('chat-thinking'))
  }
}

function pane() {
  const messages = new El('div')
  const document = { getElementById: (id: string) => (id === 'chatMessages' ? messages : null), createElement: (tag: string) => new El(tag) }
  const make = new Function('document', `${fnSource('appendChatThinking')}\n${fnSource('closeChatThinking')}\nreturn { appendChatThinking, closeChatThinking };`)
  const page = make(document) as { appendChatThinking: (t: string) => void; closeChatThinking: () => void }
  return {
    messages,
    thinking: (text: string) => page.appendChatThinking(text),
    /** An answer bubble, as the page's `stream.token` arm makes one: it closes the open thinking block first. */
    answer: (text: string) => { page.closeChatThinking(); const d = new El('div'); d.className = 'chat-msg chat-msg-assistant'; d.textContent = text; messages.appendChild(d) },
    /**
     * What a reader of the pane is shown: every element's text except the text
     * of a thinking block that has not been opened (its rule is `display:none`).
     */
    shown: (): string[] => messages.children.map(c => {
      // A block that is nothing but its own text shows that text (the page before F299).
      if (!c.classes.includes('chat-thinking') || c.children.length === 0) return c.textContent
      return c.children.filter(k => c.classes.includes('expanded') || !k.classes.includes('chat-thinking-text')).map(k => k.textContent).join('')
    }),
  }
}

const thinkingOf = (call: any): string => call.content.filter((b: any) => b.type === 'thinking').map((b: any) => b.text).join('')
const textOf = (call: any): string => call.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('')

describe('dashboard: the model\'s thinking is a labelled block, closed until it is opened (F299)', () => {
  const turn = RECORDED.moeCache
  const planning = 'Summarize in two sentences, including the URL.'
  const afterNudge = 'The user is saying to call a tool right now. The previous task is complete'

  it('the journal holds the two lines as thinking, not as answer text', () => {
    expect(thinkingOf(turn.calls[3])).toBe(planning)
    expect(thinkingOf(turn.calls[4]).startsWith(afterNudge)).toBe(true)
    expect(textOf(turn.calls[3])).not.toContain(planning)
  })

  it('the recorded turn: neither planning line is shown, and each thinking block says what it is', () => {
    const p = pane()
    // What the loop streamed for the answering call and the call after the nudge, in order.
    for (const piece of [planning.slice(0, 20), planning.slice(20)]) p.thinking(piece)
    p.answer(textOf(turn.calls[3]))
    p.thinking(thinkingOf(turn.calls[4]))

    const shown = p.shown()
    expect(shown).toEqual(['Thinking', textOf(turn.calls[3]), 'Thinking'])
    expect(shown.join('\n')).not.toContain(planning)
    expect(shown.join('\n')).not.toContain(afterNudge)
  })

  it('the text is still there: a click opens the block, a second click closes it', () => {
    const p = pane()
    p.thinking(planning)
    const block = p.messages.children[0]!
    expect(block.children.map(c => c.className)).toEqual(['chat-thinking-label', 'chat-thinking-text'])
    expect(block.lastChild!.textContent).toBe(planning)
    block.onclick!.call(block)
    expect(p.shown()).toEqual(['Thinking' + planning])
    block.onclick!.call(block)
    expect(p.shown()).toEqual(['Thinking'])
  })

  it('frames of one thought join one block; a thought after the answer is a block of its own', () => {
    const p = pane()
    p.thinking('Best result: official documentation ')
    p.thinking('on github.com. Fetching it now.')
    expect(p.messages.children).toHaveLength(1)
    expect(p.messages.children[0]!.lastChild!.textContent).toBe('Best result: official documentation on github.com. Fetching it now.')
    expect(p.messages.children[0]!.firstChild!.textContent).toBe('Thinking')
    p.answer('An answer.')
    p.thinking('Contract complete.')
    expect(p.messages.children.map(c => c.className)).toEqual(['chat-thinking', 'chat-msg chat-msg-assistant', 'chat-thinking'])
    expect(p.messages.children[2]!.lastChild!.textContent).toBe('Contract complete.')
  })

  it('the style sheet hides the text of a closed block and shows it in an open one', () => {
    expect(cssOf('.chat-thinking-text')).toContain('display:none')
    expect(cssOf('.chat-thinking.expanded .chat-thinking-text')).toContain('display:block')
    // The block itself is no longer a clipped line of its own text.
    expect(cssOf('.chat-thinking')).not.toContain('max-height:20px')
  })
})
