/**
 * F287, the page's half: an approval card the engine answered without this page (no answer within five
 * minutes, a Stop, another page's click) kept its Approve and Deny buttons, which then sent an answer
 * nobody waited for. Seen on the live dashboard on 2026-12-05 after the first card of a turn timed out.
 * The card now closes when its tool's result arrives while it is still open, with that result.
 *
 * No DOM harness: the page's own function runs against small stubs.
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../dashboard/index.html'), 'utf-8')

function scripts(): string {
  const out: string[] = []
  const re = /<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) out.push(m[1])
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

function makeCard(tool: string, resolved: boolean) {
  const attrs: Record<string, string> = { 'data-req': `r-${tool}`, 'data-tool': tool }
  const classes = new Set<string>(['chat-approval', ...(resolved ? ['resolved'] : [])])
  const btns: any = { innerHTML: '<button class="ap-yes">Approve</button><button class="ap-no">Deny</button>', children: [] as any[] }
  btns.appendChild = (el: any) => { btns.children.push(el) }
  const card: any = {
    getAttribute: (k: string) => attrs[k] ?? null,
    classList: { add: (c: string) => classes.add(c), contains: (c: string) => classes.has(c) },
    querySelector: (sel: string) => (sel === '.ap-btns' ? btns : null),
  }
  return { card, classes, btns }
}

function page(cards: ReturnType<typeof makeCard>[]) {
  const document = {
    querySelectorAll: (sel: string) => (sel === '.chat-approval[data-req]' ? cards.map(c => c.card) : []),
    createElement: () => ({ className: '', textContent: '' }),
  }
  const make = new Function('document', fnSource('closeOpenApprovalCards') + '\nreturn closeOpenApprovalCards;')
  return make(document) as (toolName: string, output: string) => void
}

describe('dashboard: an approval card answered without this page (F287)', () => {
  it('the card records its tool, and tool.complete closes the open cards of that tool', () => {
    const js = scripts()
    expect(fnSource('appendApprovalCard')).toContain("card.setAttribute('data-tool', event.toolName || '')")
    const arm = js.slice(js.indexOf("case 'tool.complete'"), js.indexOf("case 'tool.complete'") + 2500)
    expect(arm).toContain('closeOpenApprovalCards(name, toolResultText(event))')
  })

  it('closes an open card of the tool with the result and leaves no button', () => {
    const bash = makeCard('Bash', false)
    page([bash])('Bash', 'Not run: Bash waited 5 minutes for the user\'s approval and nobody answered.')
    expect(bash.classes.has('resolved')).toBe(true)
    expect(bash.btns.innerHTML).toBe('')
    expect(bash.btns.children).toHaveLength(1)
    expect(bash.btns.children[0].textContent).toBe("answered without this page: Not run: Bash waited 5 minutes for the user's approval and nobody answered.")
  })

  it('leaves a card this page answered, and the cards of other tools, as they are', () => {
    const answered = makeCard('Bash', true)
    const write = makeCard('Write', false)
    page([answered, write])('Bash', 'output')
    expect(answered.btns.children).toHaveLength(0)
    expect(write.classes.has('resolved')).toBe(false)
    expect(write.btns.innerHTML).toContain('Approve')
  })

  it('cuts a long result to 200 characters', () => {
    const bash = makeCard('Bash', false)
    page([bash])('Bash', 'x'.repeat(500))
    expect(bash.btns.children[0].textContent).toBe('answered without this page: ' + 'x'.repeat(200))
  })
})
