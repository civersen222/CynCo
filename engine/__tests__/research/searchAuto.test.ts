/**
 * An automatic search: one general web search, the best specialist beside it, Wikipedia only as the last resort and
 * marked, and a search that could not run told apart from a query with no results.
 *
 * The numbers behind it (session journals, 2026-11): of 178 searches, 78 came back as Wikipedia's word matches
 * alone ("IPhone 5s" for a Black Friday query, "Malware" for a trade-in one) and 37 as nothing, each time because
 * DuckDuckGo had answered with its human check and nothing said so.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { searchAuto, searchWithFallback, scoreEngines, WEB_ORDER } from '../../research/engineRouter.js'
import { SearchUnavailable, type SearchEngine, type SearchResult } from '../../research/types.js'
import { DuckDuckGoEngine } from '../../research/engines/duckduckgo.js'
import { noResultsText, wikipediaOnlyText } from '../../tools/impl/webSearch.js'

const hit = (source: string, n = 1): SearchResult[] => Array.from({ length: n }, (_, i) => ({ title: `${source} ${i + 1}`, url: `https://${source}.example/${i + 1}`, snippet: `from ${source}`, source }))

function engine(name: string, domains: string[], answer: SearchResult[] | Error): SearchEngine & { asked: number } {
  const e = {
    name, description: name, domains, asked: 0,
    search: async () => { e.asked++; if (answer instanceof Error) throw answer; return answer },
    healthCheck: async () => true,
  }
  return e
}

const specialists = (): Array<SearchEngine & { asked: number }> => [
  engine('wikipedia', ['reference', 'general', 'encyclopedia'], hit('wikipedia', 3)),
  engine('arxiv', ['academic', 'cs', 'physics', 'math', 'papers'], hit('arxiv', 2)),
  engine('github', ['code', 'repos'], hit('github', 2)),
]

describe('searchAuto', () => {
  it('asks the browser first and stops there when it answers: one web search, not two', async () => {
    const browser = engine('browser', ['general', 'web'], hit('duckduckgo', 5))
    const ddg = engine('duckduckgo', ['general', 'web'], hit('duckduckgo', 5))
    const others = specialists()
    const out = await searchAuto('Verizon Black Friday 2026 deals flagship phone promotions', [ddg, browser, ...others], 5)
    expect(out.results.map(r => r.source)).toEqual(Array(5).fill('duckduckgo'))
    expect(out.notes).toEqual([])
    expect(out.wikipediaOnly).toBe(false)
    expect(browser.asked).toBe(1)
    expect(ddg.asked).toBe(0)
    expect(others.map(e => e.asked)).toEqual([0, 0, 0])
  })

  it('a SearXNG server, when one answers, comes before the browser', async () => {
    const searxng = engine('searxng', ['general', 'web', 'meta'], hit('searxng', 3))
    const browser = engine('browser', ['general', 'web'], hit('duckduckgo', 5))
    const out = await searchAuto('anything at all', [browser, searxng], 5)
    expect(out.results[0].source).toBe('searxng')
    expect(browser.asked).toBe(0)
    expect(WEB_ORDER).toEqual(['searxng', 'browser', 'duckduckgo'])
  })

  it('falls to the plain DuckDuckGo request when there is no browser here, saying nothing about it', async () => {
    const browser = engine('browser', ['general', 'web'], new SearchUnavailable('browser', 'neither Edge nor Chrome is installed', true))
    const searxng = engine('searxng', ['general', 'web', 'meta'], [])
    const ddg = engine('duckduckgo', ['general', 'web'], hit('duckduckgo', 4))
    const out = await searchAuto('weeknight dinner ideas', [searxng, browser, ddg], 5)
    expect(out.results.length).toBe(4)
    expect(out.notes).toEqual([])
  })

  it('when every web engine is refused, Wikipedia answers as the last resort, marked, with the reasons', async () => {
    const browser = engine('browser', ['general', 'web'], new SearchUnavailable('browser', 'DuckDuckGo asked for a human check; Bing asked for a human check'))
    const ddg = engine('duckduckgo', ['general', 'web'], new SearchUnavailable('duckduckgo', 'DuckDuckGo asked for a human check'))
    const [wikipedia, arxiv, github] = specialists()
    const out = await searchAuto('Verizon trade-in values Pixel 7 Pro amount', [browser, ddg, wikipedia, arxiv, github], 5)
    expect(out.wikipediaOnly).toBe(true)
    expect(out.results.every(r => r.source === 'wikipedia')).toBe(true)
    expect(out.notes).toEqual(['browser: DuckDuckGo asked for a human check; Bing asked for a human check', 'duckduckgo: DuckDuckGo asked for a human check'])
  })

  it('nothing anywhere: empty, with why each engine gave nothing', async () => {
    const browser = engine('browser', ['general', 'web'], new SearchUnavailable('browser', 'DuckDuckGo asked for a human check'))
    const ddg = engine('duckduckgo', ['general', 'web'], new Error('fetch failed'))
    const wikipedia = engine('wikipedia', ['reference', 'general', 'encyclopedia'], [])
    const out = await searchAuto('zzqx unfindable', [browser, ddg, wikipedia], 5)
    expect(out).toEqual({ results: [], notes: ['browser: DuckDuckGo asked for a human check', 'duckduckgo: fetch failed'], wikipediaOnly: false })
  })

  it('a query with no results on the web is just that: no notes, and Wikipedia is still tried', async () => {
    const browser = engine('browser', ['general', 'web'], [])
    const ddg = engine('duckduckgo', ['general', 'web'], [])
    const wikipedia = engine('wikipedia', ['reference', 'general', 'encyclopedia'], [])
    expect(await searchAuto('zzqx unfindable', [browser, ddg, wikipedia], 5)).toEqual({ results: [], notes: [], wikipediaOnly: false })
  })

  it('a specialist joins only on two keyword hits: one word is not a subject', async () => {
    const browser = engine('browser', ['general', 'web'], hit('duckduckgo', 3))
    const [wikipedia, arxiv, github] = specialists()
    const all = [browser, wikipedia, arxiv, github]
    // "review" alone sent a phone question to arXiv: "Storage Options and Endogenous Commodity Prices".
    const phone = await searchAuto('OnePlus 15 review price specs display size RAM storage options', all, 5)
    expect(phone.results.every(r => r.source === 'duckduckgo')).toBe(true)
    expect(arxiv.asked).toBe(0)
    const paper = await searchAuto('arxiv paper on sparse attention', all, 5)
    expect(arxiv.asked).toBe(1)
    expect(paper.results.map(r => r.source)).toEqual(['duckduckgo', 'duckduckgo', 'duckduckgo', 'arxiv', 'arxiv'])
    expect(scoreEngines('arxiv paper on sparse attention', all).get('arxiv')).toBeGreaterThanOrEqual(2)
    expect(github.asked).toBe(0)
    expect(wikipedia.asked).toBe(0)
  })

  it('a specialist that answers when the web does not is shown with the web\'s reasons', async () => {
    const browser = engine('browser', ['general', 'web'], new SearchUnavailable('browser', 'DuckDuckGo asked for a human check'))
    const [wikipedia, arxiv] = specialists()
    const out = await searchAuto('arxiv paper on sparse attention', [browser, wikipedia, arxiv], 5)
    expect(out.results.every(r => r.source === 'arxiv')).toBe(true)
    expect(out.notes).toEqual(['browser: DuckDuckGo asked for a human check'])
    expect(out.wikipediaOnly).toBe(false)
    expect(wikipedia.asked).toBe(0)
  })
})

describe('an engine named outright', () => {
  it('still falls back through the general chain, the browser before the plain request', async () => {
    const arxiv = engine('arxiv', ['academic'], [])
    const browser = engine('browser', ['general', 'web'], hit('bing', 2))
    const ddg = engine('duckduckgo', ['general', 'web'], hit('duckduckgo', 2))
    const results = await searchWithFallback('q', arxiv, [arxiv, ddg, browser], 5)
    expect(results[0].source).toBe('bing')
    expect(ddg.asked).toBe(0)
  })
})

describe('what the model is told', () => {
  it('a query with no results reads as before', () => {
    expect(noResultsText('zzqx', [])).toBe('No results found for: "zzqx"')
  })
  it('a search that could not run says why, and that rewording will not help', () => {
    const text = noResultsText('Pixel 11 price', ['browser: DuckDuckGo asked for a human check'])
    expect(text).toContain('The web search could not run for: "Pixel 11 price"')
    expect(text).toContain('Why: browser: DuckDuckGo asked for a human check.')
    expect(text).toContain('rewording it will not help')
    expect(text).not.toContain('No results found')
  })
  it('Wikipedia-only results carry their warning', () => {
    expect(wikipediaOnlyText(['duckduckgo: DuckDuckGo asked for a human check'])).toContain("Wikipedia's matches for its words only")
  })
})

describe('the plain DuckDuckGo request', () => {
  afterEach(() => vi.unstubAllGlobals())
  const fast = (): DuckDuckGoEngine => { const e = new DuckDuckGoEngine(); (e as unknown as { minDelayMs: number }).minDelayMs = 1; return e }

  it('a human check is said at once, with one request and no retry', async () => {
    let requests = 0
    vi.stubGlobal('fetch', async () => { requests++; return new Response('<div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too.</div>', { status: 202 }) })
    const err = await fast().search('q').catch(e => e)
    expect(err).toBeInstanceOf(SearchUnavailable)
    expect(err.reason).toContain('asked for a human check')
    expect(requests).toBe(1)
  })

  it('an empty results page is no results, with one request', async () => {
    let requests = 0
    vi.stubGlobal('fetch', async () => { requests++; return new Response('<html><body>No results.</body></html>', { status: 200 }) })
    expect(await fast().search('q')).toEqual([])
    expect(requests).toBe(1)
  })

  it('a network error is tried once more, then said', async () => {
    let requests = 0
    vi.stubGlobal('fetch', async () => { requests++; throw new Error('socket hang up') })
    await expect(fast().search('q')).rejects.toMatchObject({ name: 'SearchUnavailable', reason: 'DuckDuckGo could not be reached' })
    expect(requests).toBe(2)
  })

  it('an advertisement is not a result, and a redirect link is unwrapped', () => {
    const block = (href: string, title: string): string => `<div class="result results_links web-result"><h2 class="result__title"><a class="result__a" href="${href}">${title}</a></h2><a class="result__snippet" href="#">A snippet that is long enough to pass the length filter easily.</a></div>`
    const html = block('https://duckduckgo.com/y.js?ad_domain=chicagotribune.com&amp;ad_provider=bingv7a', 'Top 5 Keyboards') + block('//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fkeyboards&amp;rut=1', 'Real result')
    expect(new DuckDuckGoEngine().parseResults(html, 5).map(r => [r.title, r.url])).toEqual([['Real result', 'https://example.com/keyboards']])
  })
})
