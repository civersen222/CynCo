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
 * The page itself, running (helpers/runningPage.ts), drawing the recorded frames. Since 2026-12-30 a thought is one
 * step of the folded line between two pieces of an answer.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { dashboardPage } from '../helpers/dashboardPage.js'
import { runPage } from '../helpers/runningPage.js'

const here = dirname(fileURLToPath(import.meta.url))
const html = dashboardPage()
const RECORDED = JSON.parse(readFileSync(join(here, '../fixtures/answered-question-chats.json'), 'utf8')).turns

/** The declarations of one CSS selector in the page's style block, spaces removed. */
function cssOf(selector: string): string {
  const style = /<style\b[^>]*>([\s\S]*?)<\/style>/i.exec(html)![1]!
  const at = style.split(/\r?\n/).findIndex(l => l.trimStart().startsWith(selector + ' {'))
  expect(at, `no rule for ${selector}`).toBeGreaterThan(-1)
  const rest = style.split(/\r?\n/).slice(at).join('\n')
  return rest.slice(rest.indexOf('{') + 1, rest.indexOf('}')).replace(/\s+/g, '')
}

async function pane() {
  const p = runPage()
  await p.connect()
  const messages = p.el('chatMessages')
  return {
    messages,
    thinking: (text: string) => p.frames({ type: 'stream.thinking', text }),
    /** An answer, streamed; the page renders it on its next frame. */
    answer: async (text: string) => { p.frames({ type: 'stream.token', text }); await p.pass(50) },
    /** Open every line of steps, as a reader who wants to see them does. */
    unfold: async () => { for (const l of messages.querySelectorAll('.steps-line')) await p.press(l) },
    press: p.press,
    /**
     * What a reader of the pane is shown: the answers, and of the steps their
     * folded line, or what stands behind it when it is open: every element's
     * text except the text of a thinking block that has not been opened (its
     * rule is `display:none`).
     */
    shown: (): string[] => messages.children.flatMap(c => {
      if (!c.classList.contains('chat-steps')) return [c.getAttribute('data-raw') ?? c.textContent]
      if (c.querySelector('.steps-list')!.hidden) return [c.querySelector('.steps-words')!.textContent]
      return c.querySelectorAll('.chat-thinking').map(t => t.children.filter(k => t.classList.contains('expanded') || !k.classList.contains('chat-thinking-text')).map(k => k.textContent).join(''))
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

  it('the recorded turn: neither planning line is shown, and each thinking block says what it is', async () => {
    const p = await pane()
    // What the loop streamed for the answering call and the call after the nudge, in order.
    for (const piece of [planning.slice(0, 20), planning.slice(20)]) p.thinking(piece)
    await p.answer(textOf(turn.calls[3]))
    p.thinking(thinkingOf(turn.calls[4]))

    expect(p.shown()).toEqual(['Thought', textOf(turn.calls[3]), 'Thought'])
    await p.unfold()
    const shown = p.shown()
    expect(shown).toEqual(['Thinking', textOf(turn.calls[3]), 'Thinking'])
    expect(shown.join('\n')).not.toContain(planning)
    expect(shown.join('\n')).not.toContain(afterNudge)
  })

  it('the text is still there: a click opens the block, a second click closes it', async () => {
    const p = await pane()
    p.thinking(planning)
    await p.unfold()
    const block = p.messages.querySelector('.chat-thinking')!
    expect(block.children.map(c => c.className)).toEqual(['chat-thinking-label', 'chat-thinking-text'])
    expect(block.lastElementChild!.textContent).toBe(planning)
    await p.press(block.firstElementChild!)
    expect(p.shown()).toEqual(['Thinking' + planning])
    await p.press(block.firstElementChild!)
    expect(p.shown()).toEqual(['Thinking'])
  })

  it('frames of one thought join one block; a thought after the answer is a block of its own', async () => {
    const p = await pane()
    p.thinking('Best result: official documentation ')
    p.thinking('on github.com. Fetching it now.')
    const blocks = () => p.messages.querySelectorAll('.chat-thinking')
    expect(blocks()).toHaveLength(1)
    expect(blocks()[0]!.lastElementChild!.textContent).toBe('Best result: official documentation on github.com. Fetching it now.')
    expect(blocks()[0]!.firstElementChild!.textContent).toBe('Thinking')
    await p.answer('An answer.')
    p.thinking('Contract complete.')
    expect(p.messages.children.map(c => c.className)).toEqual(['chat-steps', 'chat-msg chat-msg-assistant', 'chat-steps'])
    expect(blocks()[1]!.lastElementChild!.textContent).toBe('Contract complete.')
  })

  it('the style sheet hides the text of a closed block and shows it in an open one', () => {
    expect(cssOf('.chat-thinking-text')).toContain('display:none')
    expect(cssOf('.chat-thinking.expanded .chat-thinking-text')).toContain('display:block')
    // The block itself is no longer a clipped line of its own text.
    expect(cssOf('.chat-thinking-label')).not.toContain('max-height')
    // Nor is its text, once open: a long one scrolls inside its box, and no rule of the block, on any width, cuts it.
    expect(cssOf('.chat-thinking-text')).toContain('overflow:auto')
    expect(cssOf('.chat-thinking-text')).toContain('white-space:pre-wrap')
    const style = /<style\b[^>]*>([\s\S]*?)<\/style>/i.exec(html)![1]!.replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = [...style.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => /\.chat-thinking(?![\w-])|\.chat-thinking-text/.test(m[1]!))
    expect(rules.length).toBeGreaterThan(1)
    for (const [, selector, body] of rules) {
      const said = body!.replace(/\s+/g, '')
      expect(said, selector!.trim()).not.toMatch(/overflow(-[xy])?:(hidden|clip)|text-overflow|line-clamp|white-space:nowrap/)
      if (!selector!.includes('.chat-thinking-text')) expect(said, selector!.trim()).not.toMatch(/(?:^|;)(max-)?height:/)
    }
  })
})
