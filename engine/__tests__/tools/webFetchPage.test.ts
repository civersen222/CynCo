/**
 * WebFetch hands the model a page's text, in parts that fit the tool runner's cap.
 *
 * Until 2026-12-08 it handed over raw HTML, which the runner then cut: every one of the 29 pages fetched in past
 * sessions reached the model as the start of `<head>` and nothing else. And a page that refused the plain request
 * was simply an error. Both are pinned here; the browser is a stand-in, so no browser starts.
 */
import { describe, it, expect, beforeEach } from 'bun:test'
import { fetchPage, pagePart, resetKeptPages, webFetchTool, type PageBrowser, type WebFetchDeps } from '../../tools/impl/webFetch.js'
import { capToolResult, resultCapChars } from '../../tools/resultCap.js'
import { UNTRUSTED_OPEN, UNTRUSTED_CLOSE } from '../../tools/untrusted.js'
import { ToolExecutor } from '../../tools/executor.js'

const URL_A = 'https://www.example.com/article'
const PARAGRAPH = 'The skin crisps because the fat renders slowly on the hot pan, and the radishes turn sweet.'
const article = (paragraphs: number): string => `<!DOCTYPE html><html><head><title>Sheet-Pan Chicken</title><script>var tracking = "${'x'.repeat(5000)}"</script><style>${'.a{color:red}'.repeat(300)}</style></head>
<body><nav>${'<a href="/x">Menu item</a>'.repeat(40)}</nav><main><h1>Sheet-Pan Chicken</h1>${Array.from({ length: paragraphs }, (_, i) => `<p>Paragraph ${i + 1}. ${PARAGRAPH}</p>`).join('\n')}</main></body></html>`

const html = (body: string, status = 200): Response => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })

/** The network as a table of answers; every request is counted. */
function web(answers: Record<string, () => Response>): { deps: WebFetchDeps; requests: string[] } {
  const requests: string[] = []
  return {
    requests,
    deps: {
      guard: {
        resolve: async () => ['93.184.216.34'],
        fetch: async (url: string) => { requests.push(url); const a = answers[url]; if (!a) throw new Error('getaddrinfo ENOTFOUND'); return a() },
      },
      browser: { unavailable: () => 'no browser in this test', read: async () => { throw new Error('must not be called') } },
    },
  }
}

function browser(read: PageBrowser['read']): PageBrowser & { asked: string[] } {
  const asked: string[] = []
  return { asked, unavailable: () => null, read: async (url, opts) => { asked.push(url); return read(url, opts) } }
}

beforeEach(() => resetKeptPages())

describe('a page arrives as its text', () => {
  it('the first part starts with the article, not with the head, and is never cut by the runner', async () => {
    const { deps } = web({ [URL_A]: () => html(article(60)) })
    for (const contextLength of [32768, 131072]) {
      resetKeptPages()
      const cap = resultCapChars(contextLength)
      const r = await fetchPage({ url: URL_A }, undefined, { resultCap: cap }, deps)
      expect(r.isError).toBe(false)
      expect(r.output.startsWith(`${UNTRUSTED_OPEN(URL_A)}\nTitle: Sheet-Pan Chicken\n# Sheet-Pan Chicken\n\nParagraph 1. ${PARAGRAPH}`)).toBe(true)
      for (const gone of ['tracking', 'color:red', 'Menu item', '<p>', 'DOCTYPE']) expect(r.output).not.toContain(gone)
      expect(r.output.length).toBeLessThanOrEqual(cap)
      // The runner's cut leaves it whole.
      expect(capToolResult(r.output, contextLength)).toBe(r.output)
      expect(r.output).toMatch(/\[Characters 0 to \d+ of \d+\. To read on, call WebFetch with the same url and start=\d+\.\]$/)
    }
  })

  it('reading on with start reaches the end of the page without a gap, an overlap or a second request', async () => {
    const { deps, requests } = web({ [URL_A]: () => html(article(60)) })
    const seen: string[] = []
    let start = 0
    for (let part = 0; part < 40; part++) {
      const r = await fetchPage({ url: URL_A, start }, undefined, { resultCap: 4000 }, deps)
      expect(r.isError).toBe(false)
      seen.push(...[...r.output.matchAll(/Paragraph (\d+)\./g)].map(m => m[1]))
      const next = /start=(\d+)\.\]$/.exec(r.output)
      if (!next) { expect(r.output).toMatch(/the end of this page\.\]$/); break }
      expect(Number(next[1])).toBeGreaterThan(start)
      start = Number(next[1])
    }
    expect(seen).toEqual(Array.from({ length: 60 }, (_, i) => String(i + 1)))
    expect(requests.length).toBe(1)
  })

  it('a start past the end is an error that names the length', async () => {
    const { deps } = web({ [URL_A]: () => html(article(2)) })
    const r = await fetchPage({ url: URL_A, start: 999999 }, undefined, undefined, deps)
    expect(r.isError).toBe(true)
    expect(r.output).toMatch(/^Nothing at start=999999: this page's text is \d+ characters long\.$/)
  })

  it('a short page ends at the closing line, as every web result does', async () => {
    const { deps } = web({ [URL_A]: () => html(article(1)) })
    const r = await fetchPage({ url: URL_A }, undefined, undefined, deps)
    expect(r.output.endsWith(UNTRUSTED_CLOSE)).toBe(true)
  })

  it('links are kept, absolute, only when asked', async () => {
    const page = `<html><body><main><p>${PARAGRAPH}</p><p>See <a href="/brining">the brining guide</a>.</p></main></body></html>`
    const { deps } = web({ [URL_A]: () => html(page) })
    expect((await fetchPage({ url: URL_A }, undefined, undefined, deps)).output).toContain('See the brining guide.')
    expect((await fetchPage({ url: URL_A, links: true }, undefined, undefined, deps)).output).toContain('the brining guide (https://www.example.com/brining)')
  })

  it('what is not a page is handed over as it is', async () => {
    const json = '{ "@context": [], "properties": { "forecast": "https://api.weather.gov/gridpoints/BOU/63,62/forecast" } }'
    const { deps } = web({ 'https://api.example.com/points': () => new Response(json, { status: 200, headers: { 'content-type': 'application/geo+json' } }) })
    const r = await fetchPage({ url: 'https://api.example.com/points' }, undefined, undefined, deps)
    expect(r.output).toBe(`${UNTRUSTED_OPEN('https://api.example.com/points')}\n${json}\n${UNTRUSTED_CLOSE}`)
  })

  it('a page with no text says so', () => {
    expect(pagePart(URL_A, { title: 'Empty', text: '' }, 0, 4000).output).toContain('(this page has no readable text)')
  })
})

describe('a page the plain request does not get', () => {
  const read = async (): Promise<{ url: string; title: string; text: string }> => ({ url: URL_A, title: 'From the browser', text: `Read in a real window. ${PARAGRAPH}` })

  it('a 403 is read through the browser', async () => {
    const { deps, requests } = web({ [URL_A]: () => html('<html><body>Forbidden</body></html>', 403) })
    const b = browser(read)
    const r = await fetchPage({ url: URL_A }, undefined, undefined, { ...deps, browser: b })
    expect(r.isError).toBe(false)
    expect(r.output).toContain('Title: From the browser\nRead in a real window.')
    expect(b.asked).toEqual([URL_A])
    expect(requests.length).toBe(1)
  })

  it('a page that draws itself with scripts is read through the browser', async () => {
    const shell = `<html><head><title>App</title></head><body><div id="root"></div><script>${'x();'.repeat(1000)}</script></body></html>`
    const { deps } = web({ [URL_A]: () => html(shell) })
    const b = browser(read)
    expect((await fetchPage({ url: URL_A }, undefined, undefined, { ...deps, browser: b })).output).toContain('Read in a real window.')
  })

  it('a human check on the plain request is read through the browser, and said when the browser meets it too', async () => {
    const check = '<html><head><title>Just a moment...</title></head><body><p>Verifying you are human. This may take a few seconds.</p></body></html>'
    const { deps } = web({ [URL_A]: () => html(check) })
    expect((await fetchPage({ url: URL_A }, undefined, undefined, { ...deps, browser: browser(read) })).output).toContain('Read in a real window.')
    resetKeptPages()
    const walled = browser(async () => { throw new Error('www.example.com asked for a human check, which CynCo does not answer') })
    const r = await fetchPage({ url: URL_A }, undefined, undefined, { ...deps, browser: walled })
    expect(r).toEqual({ output: 'Fetch error: www.example.com asked for a human check, which CynCo does not answer', isError: true })
    resetKeptPages()
    expect((await fetchPage({ url: URL_A }, undefined, undefined, deps)).output).toBe('Fetch error: www.example.com asked for a human check, which CynCo does not answer')
  })

  it('a 404 and a 500 are what they are: the browser is not asked', async () => {
    for (const status of [404, 500, 401]) {
      resetKeptPages()
      const { deps } = web({ [URL_A]: () => html('<html><body>nope</body></html>', status) })
      const b = browser(read)
      const r = await fetchPage({ url: URL_A }, undefined, undefined, { ...deps, browser: b })
      expect(r.isError).toBe(true)
      expect(r.output.startsWith(`HTTP ${status}`)).toBe(true)
      expect(b.asked).toEqual([])
    }
  })

  it('with no browser here, a 403 is still the 403 it was', async () => {
    const { deps } = web({ [URL_A]: () => html('<html><body>Forbidden</body></html>', 403) })
    const r = await fetchPage({ url: URL_A }, undefined, undefined, deps)
    expect(r.isError).toBe(true)
    expect(r.output.startsWith('HTTP 403')).toBe(true)
  })

  it('a refused address is never handed to the browser', async () => {
    const b = browser(read)
    for (const url of ['http://127.0.0.1:9161/', 'http://localhost/', 'file:///C:/Windows/win.ini', 'http://192.168.0.165/']) {
      const r = await fetchPage({ url }, undefined, undefined, { browser: b })
      expect(r.isError).toBe(true)
      expect(r.output.startsWith('URL blocked:')).toBe(true)
    }
    const { deps } = web({})
    const rebind = await fetchPage({ url: 'https://rebind.example/' }, undefined, undefined, { guard: { ...deps.guard, resolve: async () => ['127.0.0.1'] }, browser: b })
    expect(rebind.output.startsWith('URL blocked:')).toBe(true)
    expect(b.asked).toEqual([])
  })

  it('a request that fails outright is tried in the browser, and the failure is said when that fails too', async () => {
    const { deps } = web({})
    const ok = await fetchPage({ url: URL_A }, undefined, undefined, { ...deps, browser: browser(read) })
    expect(ok.output).toContain('Read in a real window.')
    resetKeptPages()
    const bad = await fetchPage({ url: URL_A }, undefined, undefined, { ...deps, browser: browser(async () => { throw new Error('the page could not be opened (net::ERR_NAME_NOT_RESOLVED)') }) })
    expect(bad).toEqual({ output: 'Fetch error: getaddrinfo ENOTFOUND', isError: true })
  })
})

describe('the tool and the runner', () => {
  it('the schema offers start and links, and no length the runner would overrule', () => {
    expect(Object.keys(webFetchTool.inputSchema.properties).sort()).toEqual(['links', 'start', 'url'])
    expect(webFetchTool.inputSchema.required).toEqual(['url'])
  })

  it('the runner tells a tool the cap its result will be held to', async () => {
    for (const [contextLength, cap] of [[32768, 2000], [131072, 4000]] as const) {
      let told: unknown
      const probe = { name: 'Read', description: '', inputSchema: { type: 'object' as const, properties: {} }, tier: 'auto' as const, core: true,
        execute: async (_i: Record<string, unknown>, _c: string, _s?: AbortSignal, limits?: unknown) => { told = limits; return { output: 'ok', isError: false } } }
      const executor = new ToolExecutor({ cwd: process.cwd(), requestApproval: async () => true, contextLength })
      const real = await import('../../tools/registry.js')
      const index = real.ALL_TOOLS.findIndex(t => t.name === 'Read')
      const kept = real.ALL_TOOLS[index]
      real.ALL_TOOLS[index] = probe
      try { await executor.execute('Read', { file_path: 'x' }) } finally { real.ALL_TOOLS[index] = kept }
      expect(told).toEqual({ resultCap: cap })
    }
  })
})
