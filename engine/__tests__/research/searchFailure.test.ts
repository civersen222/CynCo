/**
 * What was left of "search failure semantics" (the 2026-10-27 review's item 5) after F289: F289 made a human check a
 * search that could not run, said at once, and gave the automatic search its reasons. Left were the engines that
 * read a refusal as "no results" (GitHub and Hugging Face answered `[]` to any status that was not 200, which is
 * what GitHub's rate limit for requests without a key looks like; arXiv, PubMed and Wikipedia parsed an error page
 * and found nothing in it), a SearXNG server that is not configured reading as an empty answer when it is named,
 * and the time one search may take: every engine had its own limit and nothing bounded their sum, nor did a Stop.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { searchAuto, searchNamed, SEARCH_BUDGET_MS } from '../../research/engineRouter.js'
import { SearchUnavailable, type SearchEngine, type SearchResult } from '../../research/types.js'
import { GitHubEngine } from '../../research/engines/github.js'
import { HuggingFaceEngine } from '../../research/engines/huggingface.js'
import { ArXivEngine } from '../../research/engines/arxiv.js'
import { PubMedEngine } from '../../research/engines/pubmed.js'
import { WikipediaEngine } from '../../research/engines/wikipedia.js'
import { SearXNGEngine } from '../../research/engines/searxng.js'
import { runWebSearch } from '../../tools/impl/webSearch.js'

const hit = (source: string, n = 1): SearchResult[] => Array.from({ length: n }, (_, i) => ({ title: `${source} ${i + 1}`, url: `https://${source}.example/${i + 1}`, snippet: `from ${source}`, source }))

describe('a search site that refuses is a search that could not run, not a query with no results', () => {
  afterEach(() => vi.unstubAllGlobals())
  const answering = (status: number, body = '<html><body>Too many requests</body></html>') => {
    let requests = 0
    vi.stubGlobal('fetch', async () => { requests++; return new Response(body, { status, headers: { 'content-type': 'text/html' } }) })
    return () => requests
  }

  it.each([
    ['github', () => new GitHubEngine(), 403, 'GitHub answered HTTP 403'],
    ['huggingface', () => new HuggingFaceEngine(), 429, 'Hugging Face answered HTTP 429'],
    ['pubmed', () => new PubMedEngine(), 429, 'PubMed answered HTTP 429'],
    ['wikipedia', () => new WikipediaEngine(), 503, 'Wikipedia answered HTTP 503'],
    ['searxng', () => new SearXNGEngine('http://searx.example'), 403, 'the SearXNG server answered HTTP 403'],
  ] as Array<[string, () => SearchEngine, number, string]>)('%s', async (name, make, status, reason) => {
    answering(status)
    const err = await make().search('sparse attention').catch(e => e)
    expect(err).toBeInstanceOf(SearchUnavailable)
    expect(err).toMatchObject({ engine: name, reason, quiet: false })
  })

  it('arxiv: a refusal is said after one request; only a request that fails outright is tried again', async () => {
    const requests = answering(503)
    await expect(new ArXivEngine().search('sparse attention')).rejects.toMatchObject({ name: 'SearchUnavailable', engine: 'arxiv', reason: 'arXiv answered HTTP 503' })
    expect(requests()).toBe(1)
    let failed = 0
    vi.stubGlobal('fetch', async () => { failed++; throw new Error('socket hang up') })
    await expect(new ArXivEngine().search('sparse attention')).rejects.toThrow('socket hang up')
    expect(failed).toBe(2)
  })

  it('a SearXNG server that is not configured is not asked: quiet in an automatic search, said when it is named', async () => {
    const requests = answering(200, '{"results":[]}')
    const searxng = new SearXNGEngine('')
    await expect(searxng.search('q')).rejects.toMatchObject({ name: 'SearchUnavailable', quiet: true, reason: 'no SearXNG server is configured here (LOCALCODE_SEARXNG_URL)' })
    expect(requests()).toBe(0)
    const browser: SearchEngine = { name: 'browser', description: '', domains: ['general', 'web'], search: async () => hit('bing', 2), healthCheck: async () => true }
    expect((await searchAuto('q', [searxng, browser], 5)).notes).toEqual([])
    const named = await runWebSearch({ query: 'q', engine: 'searxng' }, undefined, [searxng, browser])
    expect(named.output.split('\n')[0]).toBe('Note: searxng could not search (no SearXNG server is configured here (LOCALCODE_SEARXNG_URL)). The results below are from a general web search instead, not from searxng.')
  })
})

describe('one search has one time budget, and a Stop ends the wait', () => {
  /** An engine that answers after `ms`, or never. */
  function slow(name: string, domains: string[], ms: number | null, answer: SearchResult[] = []): SearchEngine & { asked: number } {
    const e = {
      name, description: name, domains, asked: 0,
      search: () => { e.asked++; return new Promise<SearchResult[]>(resolve => { if (ms !== null) setTimeout(() => resolve(answer), ms) }) },
      healthCheck: async () => true,
    }
    return e
  }

  it('the budget is 45 seconds', () => {
    expect(SEARCH_BUDGET_MS).toBe(45_000)
  })

  it('an engine that does not answer within the budget is left, said, and the engines after it are not asked', async () => {
    const browser = slow('browser', ['general', 'web'], null)
    const ddg = slow('duckduckgo', ['general', 'web'], 0, hit('duckduckgo', 2))
    const wikipedia = slow('wikipedia', ['reference', 'general'], 0, hit('wikipedia', 2))
    const t0 = Date.now()
    const out = await searchAuto('q', [browser, ddg, wikipedia], 5, { budgetMs: 60 })
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(out.results).toEqual([])
    expect(out.notes).toEqual([
      'browser: no answer within the time one search may take',
      'duckduckgo: not asked, the time one search may take was spent',
      'wikipedia: not asked, the time one search may take was spent',
    ])
    expect([ddg.asked, wikipedia.asked]).toEqual([0, 0])
  })

  it('a slow specialist does not hold back web results past the budget', async () => {
    const browser = slow('browser', ['general', 'web'], 0, hit('bing', 3))
    const arxiv = slow('arxiv', ['academic', 'papers'], null)
    const t0 = Date.now()
    const out = await searchAuto('arxiv paper on sparse attention', [browser, arxiv], 5, { budgetMs: 60 })
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(arxiv.asked).toBe(1)
    expect(out.results.map(r => r.source)).toEqual(['bing', 'bing', 'bing'])
  })

  it('a named engine shares the budget with the web search behind it', async () => {
    const arxiv = slow('arxiv', ['academic'], null)
    const browser = slow('browser', ['general', 'web'], 0, hit('bing', 2))
    const out = await searchNamed('q', arxiv, [arxiv, browser], 5, { budgetMs: 60 })
    expect(out).toMatchObject({ named: 'failed', namedReason: 'no answer within the time one search may take', results: [] })
    expect(out.notes).toEqual(['browser: not asked, the time one search may take was spent'])
    expect(browser.asked).toBe(0)
  })

  // A timer can fire a millisecond before Date.now() reaches the time it was set for (the clocks differ): the budget
  // then still looked a millisecond long, and the web search behind a timed-out named engine was asked and answered
  // (a full suite run under load, 2026-12-11). The clock here is held a millisecond short of the deadline.
  it('a budget a timer spent is spent, whatever the clock says a moment later', async () => {
    const real = Date.now.bind(Date)
    const t0 = real()
    let calls = 0
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => (++calls <= 2 ? t0 : t0 + 59))
    try {
      const arxiv = slow('arxiv', ['academic'], null)
      const browser = slow('browser', ['general', 'web'], 0, hit('bing', 2))
      const out = await searchNamed('q', arxiv, [arxiv, browser], 5, { budgetMs: 60 })
      expect(out).toMatchObject({ named: 'failed', results: [] })
      expect(browser.asked).toBe(0)
    } finally { spy.mockRestore() }
  })

  it('a Stop ends the wait at once: nothing further is asked and the tool says the search was stopped', async () => {
    const stop = new AbortController()
    const browser = slow('browser', ['general', 'web'], null)
    const ddg = slow('duckduckgo', ['general', 'web'], 0, hit('duckduckgo', 2))
    const t0 = Date.now()
    const pending = runWebSearch({ query: 'q' }, stop.signal, [browser, ddg])
    setTimeout(() => stop.abort(), 30)
    const r = await pending
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(r).toEqual({ output: 'The search was stopped before it answered: "q"', isError: true })
    expect(ddg.asked).toBe(0)
  })

  it('a search that answers in time is untouched by the budget', async () => {
    const browser = slow('browser', ['general', 'web'], 5, hit('bing', 2))
    expect(await searchAuto('q', [browser], 5, { budgetMs: 5000 })).toEqual({ results: hit('bing', 2), notes: [], wikipediaOnly: false })
  })
})
