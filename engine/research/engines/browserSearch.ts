import { SearchUnavailable, type SearchEngine, type SearchResult } from '../types.js'
import { webBrowser, webBrowserUnavailable, type WebBrowser } from '../browser/webBrowser.js'

/**
 * General web search in CynCo's own browser window (`browser/webBrowser.ts`): DuckDuckGo, then Bing. The one
 * general engine that a search site's bot check does not stop, because it is an ordinary browser.
 */
export class BrowserSearchEngine implements SearchEngine {
  name = 'browser'
  description = 'Web search in a real browser window (DuckDuckGo, then Bing)'
  domains = ['general', 'web']

  constructor(
    private readonly browser: () => Pick<WebBrowser, 'search'> = webBrowser,
    private readonly unavailable: () => string | null = webBrowserUnavailable,
  ) {}

  async search(query: string, maxResults = 5): Promise<SearchResult[]> {
    const why = this.unavailable()
    if (why) throw new SearchUnavailable(this.name, why, true)
    const answer = await this.browser().search(query, maxResults)
    if (answer.results.length === 0) {
      // Every site showed an empty page: the query has no results. Anything else is a search that did not happen.
      if (answer.notes.length > 0 && answer.notes.every(n => n.endsWith('showed no results'))) return []
      throw new SearchUnavailable(this.name, answer.notes.join('; ') || 'the browser showed no results page')
    }
    return answer.results.map(r => ({ title: r.title, url: r.url, snippet: r.snippet, source: answer.site ?? this.name }))
  }

  async healthCheck(): Promise<boolean> {
    return this.unavailable() === null
  }
}
