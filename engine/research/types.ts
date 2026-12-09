export interface SearchResult {
  title: string
  url: string
  snippet: string
  source: string
  relevance?: number
  score?: number  // quality score assigned by resultScorer
  metadata?: {
    authors?: string[]
    date?: string
    doi?: string
    repo?: string
    stars?: number
    language?: string
  }
}

export interface SearchEngine {
  name: string
  description: string
  domains: string[]
  search(query: string, maxResults?: number): Promise<SearchResult[]>
  healthCheck(): Promise<boolean>
}

/**
 * An engine that could not search at all: a search site asked for a human check, no server is configured, there is
 * no browser here. Not "the query has no results", which is an empty list. `quiet` marks a reason the model need
 * not be told (an engine that is simply not set up on this PC).
 */
export class SearchUnavailable extends Error {
  constructor(readonly engine: string, readonly reason: string, readonly quiet = false) {
    super(`${engine}: ${reason}`)
    this.name = 'SearchUnavailable'
  }
}

/**
 * A search site's answer that is not a result list (a rate limit, a refusal, a server error): a search that could not
 * run, with the status and the site, never "no results". Until 2026-12-08 GitHub and Hugging Face answered `[]` to
 * any such status and the others parsed the error page and found nothing in it (left by F289).
 */
export function refusedUnlessOk(engine: string, site: string, resp: Response): void {
  if (!resp.ok) throw new SearchUnavailable(engine, `${site} answered HTTP ${resp.status}`)
}
