/**
 * The page's own functions against hostile frames (GitHub code scanning, review of 2026-12-14:
 * docs/reviews/2026-12-14-code-scanning-triage.md).
 *
 * - A project file named `__proto__` (a name the model can give a file it writes into `knowledge/`, or one the
 *   owner drops there) reached `projectsState.knowledge[name]`, which for that name is `Object.prototype`: the
 *   page then wrote `indexed`, `reason` and `chunks` onto every object in it (alerts 45 to 47).
 * - The approval card's risk, a diff's hunk header and a citation's numbers were written into innerHTML as they
 *   came. The engine sends only its own values there (a fixed word, line counts, numbers), so nothing reached
 *   them; the page now writes them so that nothing else could either (alerts 2, 8 and 10).
 *
 * No DOM harness: the functions are lifted out of the dashboard page and run against small stubs.
 */
import { describe, expect, it } from 'bun:test'
import { dashboardPage } from '../helpers/dashboardPage.js'
import { runPage } from '../helpers/runningPage.js'

const html = dashboardPage()

function scripts(): string {
  const out: string[] = []
  const re = /<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) out.push(m[1])
  return out.join('\n')
}

/** One top-level `function name(` ... `}` from the page, by brace matching. */
function fnSource(name: string): string {
  const js = scripts()
  const start = js.indexOf('function ' + name + '(')
  expect(start, `function ${name} not found`).toBeGreaterThan(-1)
  let depth = 0
  for (let i = js.indexOf('{', start); i < js.length; i++) {
    if (js[i] === '{') depth++
    else if (js[i] === '}') { depth--; if (depth === 0) return js.slice(start, i + 1) }
  }
  throw new Error('unbalanced braces for ' + name)
}

/** An element stub: what the lifted functions set on it is kept, and every child it is given. */
function element(): any {
  const el: any = {
    innerHTML: '', className: '', style: {}, dataset: {}, children: [] as any[], attrs: {} as Record<string, string>,
    scrollTop: 0, scrollHeight: 0,
    setAttribute(k: string, v: string) { el.attrs[k] = String(v) },
    getAttribute(k: string) { return k in el.attrs ? el.attrs[k] : null },
    appendChild(c: any) { el.children.push(c); return c },
    querySelector() { return element() },
    querySelectorAll() { return [] },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
  }
  return el
}

const POLLUTED = ['indexed', 'reason', 'chunks'] as const

function cleanPrototypes(): void {
  for (const k of POLLUTED) {
    delete (Object.prototype as any)[k]
    delete (Function.prototype as any)[k]
  }
}

describe('a project file whose name is an Object property (alerts 45 to 47)', () => {
  function ingestPage(knowledge: Record<string, unknown>) {
    const calls: string[] = []
    const projectsState: any = { slug: 'yard', active: null, chatToasted: {}, names: {}, knowledge, artifacts: {} }
    const make = new Function('projectsState', 'calls',
      'function appendChatMsg() {}\nfunction indexedLabel() { return "" }\nfunction projToast() {}\n' +
      'function renderKnowledgeList() { calls.push("render") }\nfunction renderArtifactsList() { calls.push("render") }\n' +
      'function loadKnowledge(s) { calls.push("loadKnowledge " + s) }\nfunction loadArtifacts(s) { calls.push("loadArtifacts " + s) }\n' +
      'function loadProjectChats() {}\n' +
      fnSource('onProjectIngest') + '\nreturn onProjectIngest;')
    return { ingest: make(projectsState, calls) as (e: unknown) => void, calls }
  }

  for (const name of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    it(`knowledge/${name} changes no prototype and is asked for like any new file`, () => {
      try {
        const { ingest, calls } = ingestPage({})
        ingest({ type: 'project.ingest', slug: 'yard', filePath: `knowledge/${name}`, kind: 'knowledge', indexed: false, reason: 'no content rule for (no extension)', chunks: 0 })
        for (const k of POLLUTED) {
          expect(({} as any)[k], `Object.prototype.${k}`).toBeUndefined()
          expect((function () {} as any)[k], `Function.prototype.${k}`).toBeUndefined()
        }
        expect(calls).toEqual(['loadKnowledge yard'])
      } finally {
        cleanPrototypes()
      }
    })
  }

  it('a file already listed is still updated in place', () => {
    const rec: any = { indexed: false }
    const { ingest, calls } = ingestPage({ 'notes.md': rec })
    ingest({ type: 'project.ingest', slug: 'yard', filePath: 'knowledge/notes.md', kind: 'knowledge', indexed: true, chunks: 3 })
    expect(rec).toMatchObject({ indexed: true, chunks: 3 })
    expect(calls).toEqual(['render'])
  })
})

describe('values the engine sends as its own are written as such (alerts 2, 8, 10)', () => {
  const HOSTILE = '"><img src=x onerror=alert(1)>'

  function page(names: string[]) {
    const msgs = element()
    const doc = { getElementById: () => msgs, createElement: () => element() }
    const make = new Function('document', fnSource('escHtml') + '\nfunction respondApproval() {}\nfunction closeChatThinking() {}\nvar DIFF_MAX_LINES = 300;\n' +
      names.map(fnSource).join('\n') + '\nreturn {' + names.map(n => `${n}: ${n}`).join(', ') + '};')
    return { fns: make(doc) as Record<string, (...a: unknown[]) => unknown>, msgs }
  }

  it('the approval card takes its risk class from the three risks only', async () => {
    const p = runPage()
    await p.connect()
    p.eval(`appendApprovalCard(${JSON.stringify({ requestId: 'r1', toolName: 'Bash', description: 'd', risk: 'high' + HOSTILE })})`)
    p.eval(`appendApprovalCard(${JSON.stringify({ requestId: 'r2', toolName: 'Bash', description: 'd', risk: 'HIGH' })})`)
    const cards = p.el('chatDock').children
    expect(cards).toHaveLength(2)
    expect(cards[0]!.innerHTML).not.toContain('<img')
    expect(cards[0]!.innerHTML).toContain('<span class="ap-risk medium">')
    expect(cards[1]!.innerHTML).toContain('<span class="ap-risk high">high</span>')
  })

  it("a diff's hunk header is written as numbers", async () => {
    const p = runPage()
    await p.connect()
    p.eval(`appendChatDiff('a.ts', ${JSON.stringify(HOSTILE)}, ${JSON.stringify([{ oldStart: HOSTILE, oldLines: 1, newStart: 1, newLines: 2, lines: [{ kind: 'add', text: 'x' }] }])})`)
    expect(p.el('chatMessages').querySelectorAll('img')).toHaveLength(0)
    const detail = p.doc.querySelector('.chat-tool-detail')!
    expect(detail.innerHTML).not.toContain('<img')
    expect(detail.innerHTML).toContain('@@ -NaN,1 +1,2 @@')
  })

  it("a citation's number and ordinal are written as numbers", () => {
    const { fns, msgs } = page(['renderChatCitations'])
    fns.renderChatCitations({ citations: [{ n: HOSTILE, filePath: 'knowledge/a.md', heading: '', ordinal: HOSTILE }, { n: 2, filePath: 'b.md', heading: 'H', ordinal: 4 }] })
    expect(msgs.innerHTML).not.toContain('<img')
    expect(msgs.innerHTML).toContain('[2] b.md &rsaquo; H (4)')
  })
})
