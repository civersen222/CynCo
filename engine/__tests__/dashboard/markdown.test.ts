/**
 * The chat pane's markdown renderer (generative UI, design §5).
 *
 * Assistant prose used to be `textContent` under `white-space: pre-wrap`; it is
 * now rendered by `mdToHtml`, the one place in the page that turns model text
 * into innerHTML. These cases pin the contract that makes that safe: the input
 * is escaped BEFORE any markup is recognised, links keep only http(s) hrefs,
 * and unclosed emphasis/brackets stay literal while a reply is still streaming.
 *
 * No DOM harness: the functions are lifted out of the dashboard page (the same source
 * the browser loads) and run against the page's own `escHtml`.
 */
import { describe, it, expect } from 'bun:test'
import { dashboardPage } from '../helpers/dashboardPage.js'

const html = dashboardPage()

function scripts(): string {
  const out: string[] = []
  const re = /<script([^>]*)>([\s\S]*?)<\/script\s*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) out.push(m[2])
  return out.join('\n')
}

/** The contiguous markdown section of the page script, between its two headers. */
function markdownSection(): string {
  const js = scripts()
  const start = js.indexOf('// ── Markdown (assistant prose)')
  const end = js.indexOf('// ── Generative UI (RenderUI surfaces)')
  expect(start, 'markdown section header not found').toBeGreaterThan(-1)
  expect(end, 'generative UI section header not found').toBeGreaterThan(start)
  return js.slice(start, end)
}

/** One top-level `function name(` … `}` from the page, by brace matching. */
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

const build = new Function(
  fnSource('escHtml') + '\n' + markdownSection() +
  '\nreturn { mdToHtml: mdToHtml, safeUrl: safeUrl, mdInline: mdInline, mdTableRow: mdTableRow };')
const { mdToHtml, safeUrl, mdInline, mdTableRow } = build() as {
  mdToHtml: (s: string) => string; safeUrl: (s: string) => string; mdInline: (s: string) => string; mdTableRow: (s: string) => string[]
}

describe('dashboard markdown: the page defines the renderer', () => {
  it('defines safeUrl, mdInline, mdTableRow and mdToHtml in the markdown section', () => {
    const section = markdownSection()
    for (const fn of ['safeUrl', 'mdInline', 'mdTableRow', 'mdToHtml']) {
      expect(section).toContain(`function ${fn}(`)
    }
  })

  it('assistant prose goes through mdToHtml with the raw text kept in data-raw', () => {
    const append = fnSource('appendChatMsg')
    expect(append).toContain("role === 'assistant'")
    expect(append).toContain("div.setAttribute('data-raw'")
    expect(append).toContain('div.innerHTML = mdToHtml(text)')
    // the stream arm appends to data-raw and re-renders once per animation frame
    const js = scripts()
    expect(js).toContain('mdStreamAppend(lastEl, event.text)')
    expect(fnSource('mdScheduleRender')).toContain('requestAnimationFrame(mdFlushStream)')
    expect(fnSource('mdScheduleRender')).toContain('else mdFlushStream()')
    // message.complete flushes a render still queued
    expect(js).toContain('mdFlushStream();')
    // the save-as-artifact snippet and the empty check read the raw text, not the rendered preview
    expect(fnSource('markSaveableReplies')).toContain("div.getAttribute('data-raw')")
    expect(fnSource('saveAsArtifact')).toContain('replyReference(msgIndex')
    expect(fnSource('replyReference')).toContain("div.getAttribute('data-raw')")
    expect(fnSource('replyReference')).not.toContain('div.textContent.trim().slice(0, 120)')
  })

  it('replaces pre-wrap on .chat-msg-assistant with block styles for markdown and the genui Markdown block', () => {
    expect(html).not.toMatch(/\.chat-msg-assistant\s*\{[^}]*white-space:\s*pre-wrap/)
    for (const sel of ['.chat-msg-assistant p, .genui-md p', '.chat-msg-assistant pre, .genui-md pre',
      '.chat-msg-assistant table, .genui-md table', '.chat-msg-assistant blockquote, .genui-md blockquote',
      '.chat-msg-assistant hr, .genui-md hr', '.chat-msg-assistant a, .genui-md a']) {
      expect(html).toContain(sel)
    }
  })
})

describe('mdToHtml', () => {
  it('paragraphs and soft breaks', () => {
    expect(mdToHtml('a\nb\n\nc')).toBe('<p>a<br>b</p><p>c</p>')
  })
  it('headings', () => {
    expect(mdToHtml('# T\n## U\n#### V')).toBe('<h1>T</h1><h2>U</h2><h4>V</h4>')
    expect(mdToHtml('##### not')).toBe('<p>##### not</p>')
  })
  it('inline', () => {
    expect(mdToHtml('**b** *i* _j_ `c` ~~s~~')).toBe('<p><strong>b</strong> <em>i</em> <em>j</em> <code>c</code> <del>s</del></p>')
    expect(mdToHtml('snake_case_name stays')).toBe('<p>snake_case_name stays</p>')
    expect(mdToHtml('2*3*4')).toBe('<p>2*3*4</p>')
  })
  it('code fences, with and without a closing fence, no inline markup inside', () => {
    expect(mdToHtml('```ts\nconst a = **x**;\n```\nafter')).toBe('<pre><code class="lang-ts">const a = **x**;</code></pre><p>after</p>')
    expect(mdToHtml('```\nopen **still**')).toBe('<pre><code>open **still**</code></pre>')
  })
  it('lists, nested one level, task items', () => {
    expect(mdToHtml('- a\n- b\n  - c\n- d')).toBe('<ul><li>a</li><li>b<ul><li>c</li></ul></li><li>d</li></ul>')
    expect(mdToHtml('1. x\n2. y')).toBe('<ol><li>x</li><li>y</li></ol>')
    expect(mdToHtml('- [ ] todo\n- [x] done')).toContain('<li class="task done">')
  })
  // F351. The nested list was put into its parent item as a replacement string,
  // which JavaScript reads for `$$`, `$&`, `` $` `` and `$'`: a nested item about
  // a shell or a regex was drawn with those characters gone or with markup in
  // their place.
  it('a nested item is drawn as written when it holds $$, $&, $\' or $`', () => {
    expect(mdToHtml('- a\n  - pid $$ end')).toBe('<ul><li>a<ul><li>pid $$ end</li></ul></li></ul>')
    expect(mdToHtml('- a\n  - x $& y')).toBe('<ul><li>a<ul><li>x $&amp; y</li></ul></li></ul>')
    expect(mdToHtml("- a\n  - re '^a$' end")).toBe("<ul><li>a<ul><li>re '^a$' end</li></ul></li></ul>")
    expect(mdToHtml('- a\n  - tick $` end')).toBe('<ul><li>a<ul><li>tick $` end</li></ul></li></ul>')
  })
  it('tables', () => {
    expect(mdToHtml('| a | b |\n|---|---|\n| 1 | 2 |')).toBe('<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td class="num">1</td><td class="num">2</td></tr></tbody></table>')
    expect(mdToHtml('| a | b |\nnot a table')).toBe('<p>| a | b |<br>not a table</p>')
  })
  it('a cell that is a number is marked, for the code font; words with a number in them are not', () => {
    const marked = (cell: string) => mdToHtml(`| a |\n|---|\n| ${cell} |`).includes('<td class="num">')
    for (const n of ['1', '-3', '2.4 m', '1,200', '$60', '12%', '18 kg', '10:20', '0.9']) expect(marked(n), n).toBe(true)
    for (const w of ['Oak', '3 boards', '2.4 m x 1.2 m', 'H1', '', '2026 was dry', '**8**']) expect(marked(w), w).toBe(false)
  })
  it('blockquote and rule', () => {
    expect(mdToHtml('> q **b**\n> more')).toBe('<blockquote><p>q <strong>b</strong><br>more</p></blockquote>')
    expect(mdToHtml('---')).toBe('<hr>')
  })
  it('links: only http(s), labels escaped, autolinks', () => {
    expect(mdToHtml('[x](https://a.b/c?d=1&e=2)')).toBe('<p><a href="https://a.b/c?d=1&amp;e=2" target="_blank" rel="noopener noreferrer">x</a></p>')
    expect(mdToHtml('[x](javascript:alert(1))')).toBe('<p>[x](javascript:alert(1))</p>')
    expect(mdToHtml('see https://a.b/c.')).toBe('<p>see <a href="https://a.b/c" target="_blank" rel="noopener noreferrer">https://a.b/c</a>.</p>')
  })
  it('escapes HTML first: no tag from the model survives', () => {
    expect(mdToHtml('<img src=x onerror=alert(1)>')).toBe('<p>&lt;img src=x onerror=alert(1)&gt;</p>')
    expect(mdToHtml('**<script>**')).toBe('<p><strong>&lt;script&gt;</strong></p>')
    expect(mdToHtml('[<b>x</b>](https://a.b)')).toBe('<p><a href="https://a.b" target="_blank" rel="noopener noreferrer">&lt;b&gt;x&lt;/b&gt;</a></p>')
    expect(mdToHtml('`<i>`')).toBe('<p><code>&lt;i&gt;</code></p>')
    const tricky = mdToHtml('[x](https://a.b" onclick="alert(1))')
    expect(tricky).not.toMatch(/onclick="/)
    expect(tricky).not.toMatch(/<a [^>]*onclick/)
    expect(mdToHtml('see https://a.b"x')).toBe('<p>see <a href="https://a.b" target="_blank" rel="noopener noreferrer">https://a.b</a>&quot;x</p>')
  })
  it('unclosed emphasis stays literal (streaming)', () => {
    expect(mdToHtml('**bold start')).toBe('<p>**bold start</p>')
    expect(mdToHtml('[label](https://a')).toBe('<p>[label](https://a</p>')
  })
  it('safeUrl', () => {
    expect(safeUrl('https://x.y/z')).toBe('https://x.y/z')
    expect(safeUrl('HTTP://x.y')).toBe('HTTP://x.y')
    expect(safeUrl('javascript:alert(1)')).toBe('')
    expect(safeUrl('data:text/html,<b>')).toBe('')
    expect(safeUrl('https://x.y/a b')).toBe('')
  })
  it('empty and null input', () => {
    expect(mdToHtml('')).toBe('')
    expect(mdToHtml(null as unknown as string)).toBe('')
  })
  it('mdInline on escaped text and mdTableRow cells (used by the genui Text and Table paths)', () => {
    expect(mdInline('a **b** `c`')).toBe('a <strong>b</strong> <code>c</code>')
    expect(mdTableRow('| a | b |')).toEqual(['a', 'b'])
    expect(mdTableRow('a|b')).toEqual(['a', 'b'])
  })
  it('the page escHtml still escapes after a blockquote renders', () => {
    mdToHtml('> q')
    expect(mdToHtml('<b>')).toBe('<p>&lt;b&gt;</p>')
  })
  it('a link inside a blockquote is written exactly as the same link outside one (code scanning, 2026-12-14)', () => {
    // The model typed `&lt;` and `&quot;` as text inside an address. Outside a quote the href keeps them as text;
    // inside one the quote used to be rendered with escHtml swapped for a function that escapes nothing, so the
    // href came out `?q=&lt;`, which the browser reads as `<`: the same words made two different links.
    for (const link of ['[x](https://a.b/?q=&lt;)', '[x](https://a.b/?q=&quot;y)', 'see https://a.b/?q=&lt;z']) {
      expect(mdToHtml('> ' + link)).toBe('<blockquote>' + mdToHtml(link) + '</blockquote>')
    }
  })
  it('the page never assigns to escHtml: every escape in it is the one function (code scanning, 2026-12-14)', () => {
    // A page-wide escHtml that some code swaps for an identity function makes every innerHTML that relies on it
    // only as safe as the swap; GitHub's code scanning flagged twelve sinks for that reason alone.
    expect(scripts()).not.toMatch(/(^|[^\w$.])escHtml\s*=(?!=)/m)
  })
})

describe('streamed assistant prose renders at most once per animation frame', () => {
  /** A bubble as the stream arm sees it: data-raw plus the rendered innerHTML. */
  function bubble() {
    const attrs: Record<string, string> = {}
    return {
      innerHTML: '', renders: 0,
      parentNode: {},
      getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
      setAttribute: (k: string, v: string) => { attrs[k] = v },
    }
  }
  /** How often the conversation was told that something was added at its end. */
  let followed = 0
  function pageWith(raf: ((fn: () => void) => void) | undefined) {
    const make = new Function('requestAnimationFrame', 'chatFollow', fnSource('escHtml') + '\n' + markdownSection() +
      '\nreturn { mdStreamAppend: mdStreamAppend, mdScheduleRender: mdScheduleRender, mdFlushStream: mdFlushStream };')
    return make(raf, () => { followed++ }) as { mdStreamAppend: (d: unknown, t: string) => void; mdScheduleRender: (d: unknown) => void; mdFlushStream: () => void }
  }

  it('with requestAnimationFrame: tokens accumulate in data-raw and one frame renders them all', () => {
    const frames: (() => void)[] = []
    followed = 0
    const page = pageWith(fn => { frames.push(fn) })
    const a = bubble()
    page.mdStreamAppend(a, '# Ti')
    page.mdStreamAppend(a, 'tle\n\n**bo')
    page.mdStreamAppend(a, 'ld**')
    expect(a.getAttribute('data-raw')).toBe('# Title\n\n**bold**')
    expect(a.innerHTML).toBe('')
    expect(frames).toHaveLength(1)
    frames[0]()
    expect(a.innerHTML).toBe('<h1>Title</h1><p><strong>bold</strong></p>')
    expect(followed).toBe(1)
    // a second bubble starting inside the same frame does not eat the first one's tail
    const b = bubble()
    page.mdStreamAppend(a, ' tail')
    b.setAttribute('data-raw', 'second')
    page.mdScheduleRender(b)
    expect(frames).toHaveLength(2)
    frames[1]()
    expect(a.innerHTML).toBe('<h1>Title</h1><p><strong>bold</strong> tail</p>')
    expect(b.innerHTML).toBe('<p>second</p>')
  })

  it('without requestAnimationFrame the render is immediate; mdFlushStream renders what a frame still owes', () => {
    const page = pageWith(undefined)
    const a = bubble()
    page.mdStreamAppend(a, 'now')
    expect(a.innerHTML).toBe('<p>now</p>')
    const frames: (() => void)[] = []
    const queued = pageWith(fn => { frames.push(fn) })
    const c = bubble()
    queued.mdStreamAppend(c, 'pending')
    expect(c.innerHTML).toBe('')
    queued.mdFlushStream() // what message.complete does
    expect(c.innerHTML).toBe('<p>pending</p>')
    frames[0]() // the late frame finds nothing left to do
    expect(c.innerHTML).toBe('<p>pending</p>')
  })
})

/** How many anchors opened, and every href value. */
function anchorsOf(out: string): { opens: number; hrefs: string[] } {
  return { opens: (out.match(/<a /g) ?? []).length, hrefs: [...out.matchAll(/href="([^"]*)"/g)].map(m => m[1]) }
}

// Final review (security lens): the autolink pass once ran over the href the
// link pass had just written and put a second anchor inside its quotes, so
// model text could add attributes, an event handler included, to an <a>.
describe('mdInline never re-processes the markup it generated', () => {
  it('a link URL holding "(" and a second URL never puts an anchor inside an href', () => {
    for (const md of [
      '[x](https://a.example/p(https://b.example/data-probe=1)',
      'see [docs](https://a.example/p(https://b.example/onmouseover=location=/javascript:alert%281%29/.source//) here',
      '[see https://b.example/x](https://a.example/y)',
    ]) {
      const out = mdToHtml(md)
      const { opens, hrefs } = anchorsOf(out)
      expect(opens, out).toBe(1)
      for (const h of hrefs) expect(h, out).not.toMatch(/[<>"]/)
      // The anchor's attributes, read the way a parser would: quoted values
      // blanked out, so URL text inside href cannot pass for an attribute.
      const tag = out.match(/<a [^>]*>/)![0].replace(/"[^"]*"/g, '""')
      expect([...tag.matchAll(/\s([a-z-]+)=/g)].map(m => m[1]), out).toEqual(['href', 'target', 'rel'])
    }
  })

  it('emphasis never runs over generated tags: target="_blank" and underscores in URLs survive', () => {
    const pep = mdToHtml('See [PEP 8](https://peps.python.org/pep-0008/): use a trailing underscore, e.g. class_ or type_.')
    expect(pep).toContain('target="_blank"')
    expect(pep).toContain('class_ or type_')
    expect(mdToHtml('[static](https://site.dev/_static_/app.js)')).toContain('href="https://site.dev/_static_/app.js"')
    expect(mdToHtml('_see [the docs](https://x.y/a) for details_')).toBe('<p><em>see <a href="https://x.y/a" target="_blank" rel="noopener noreferrer">the docs</a> for details</em></p>')
    expect(mdToHtml('[**bold** label](https://x.y)')).toBe('<p><a href="https://x.y" target="_blank" rel="noopener noreferrer"><strong>bold</strong> label</a></p>')
  })
})
