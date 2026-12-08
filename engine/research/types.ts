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
