import type { ToolImpl } from '../types.js'
import { wrapUntrusted } from '../untrusted.js'
import { getEngine, getAllEngines, initEngines } from '../../research/engines/registry.js'
import { searchAuto, searchWithFallback } from '../../research/engineRouter.js'
import { scoreResults, deduplicateResults } from '../../research/resultScorer.js'
import type { SearchResult } from '../../research/types.js'

let initialized = false

function ensureEngines(): void {
  if (!initialized) {
    initEngines()
    initialized = true
  }
}

/**
 * The result list as the model sees it: numbered entries inside the untrusted
 * block (S4, 2026-11-06, tools/untrusted.ts) — a snippet is a quotation from a
 * page nobody vetted, and the block says so.
 */
export function formatSearchOutput(query: string, results: SearchResult[]): string {
  const formatted = results.map((r, i) => {
    const meta = r.metadata
    const authorLine = meta?.authors?.length ? `\n   Authors: ${meta.authors.join(', ')}` : ''
    const dateLine = meta?.date ? `\n   Date: ${meta.date}` : ''
    const starsLine = meta?.stars != null && meta.stars > 0 ? `\n   Stars: ${meta.stars.toLocaleString()}` : ''
    const scoreLine = r.score != null ? ` (score: ${r.score})` : ''
    return `${i + 1}. ${r.title}${scoreLine}\n   ${r.url}\n   [${r.source}] ${r.snippet}${starsLine}${authorLine}${dateLine}`
  }).join('\n\n')
  return wrapUntrusted(`web search: "${query}"`, `Search results for "${query}":\n\n${formatted}`)
}

/**
 * What the model is told when a search gave nothing. The two cases are kept apart, because they call for opposite
 * next steps: a query with no results is worth rewording, a search that could not run is not (in past sessions
 * the model reworded one query a dozen times against a search site that was refusing every one).
 */
export function noResultsText(query: string, notes: string[]): string {
  if (notes.length === 0) return `No results found for: "${query}"`
  return `The web search could not run for: "${query}"\nWhy: ${notes.join('; ')}.\n` +
    'This is not about the wording of the query, so rewording it will not help. Open a site you already know with WebFetch, or tell the user the search is not working right now.'
}

/** The line above results that are Wikipedia's word matches and nothing else. */
export function wikipediaOnlyText(notes: string[]): string {
  const why = notes.length > 0 ? ` (${notes.join('; ')})` : ''
  return `Note: no web search engine answered this query${why}. The results below are Wikipedia's matches for its words only, and may have nothing to do with the question.`
}

export const webSearchTool: ToolImpl = {
  name: 'WebSearch',
  description: 'Search the web using multiple search engines. Returns relevant snippets from search results. Use this to research topics, find documentation, or look up how things work.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'The search query' },
      num_results: { type: 'number', description: 'Number of results to return (default: 5, max: 10)' },
      engine: {
        type: 'string',
        enum: ['auto', 'browser', 'duckduckgo', 'searxng', 'arxiv', 'wikipedia', 'github', 'pubmed', 'huggingface'],
        default: 'auto',
        description: 'Search engine to use. "auto" routes to best engine(s) based on query.',
      },
    },
    required: ['query'],
  },
  tier: 'auto',
  core: false,
  execute: async (input) => {
    const query = input.query as string
    const numResults = Math.min((input.num_results as number) ?? 5, 10)
    const engineName = (input.engine as string) ?? 'auto'

    ensureEngines()

    try {
      let results: SearchResult[]
      let notes: string[] = []
      let wikipediaOnly = false

      if (engineName === 'auto') {
        const allEngines = getAllEngines()
        if (allEngines.length === 0) {
          return { output: `No search engines available for: "${query}"`, isError: false }
        }
        // One general web search, and the best specialist beside it when the query asks for one.
        const outcome = await searchAuto(query, allEngines, numResults)
        notes = outcome.notes
        wikipediaOnly = outcome.wikipediaOnly
        if (notes.length > 0) console.log(`[search] "${query}": ${notes.join('; ')}`)

        // Score, deduplicate, and rank
        const scored = scoreResults(outcome.results, query)
        results = deduplicateResults(scored).slice(0, numResults)
      } else {
        const allEngines = getAllEngines()
        const engine = getEngine(engineName)
        if (!engine) {
          const ddg = getEngine('duckduckgo')
          if (!ddg) return { output: `No search engines available`, isError: true }
          results = await searchWithFallback(query, ddg, allEngines, numResults)
        } else {
          results = await searchWithFallback(query, engine, allEngines, numResults)
        }
      }

      if (results.length === 0) {
        return { output: noResultsText(query, notes), isError: false }
      }

      const listed = formatSearchOutput(query, results)
      return { output: wikipediaOnly ? `${wikipediaOnlyText(notes)}\n${listed}` : listed, isError: false }
    } catch (err) {
      return {
        output: `Search failed: ${err instanceof Error ? err.message : String(err)}`,
        isError: true,
      }
    }
  },
}
