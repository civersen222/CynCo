import type { ToolImpl, ToolResult } from '../types.js'
import { wrapUntrusted } from '../untrusted.js'
import { getAllEngines, initEngines } from '../../research/engines/registry.js'
import { searchAuto, searchNamed, SearchStopped, type NamedOutcome } from '../../research/engineRouter.js'
import { scoreResults, deduplicateResults } from '../../research/resultScorer.js'
import type { SearchEngine, SearchResult } from '../../research/types.js'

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

/** What the named engine said when it gave nothing, as the start of a sentence. */
function namedSaid(o: NamedOutcome): string {
  return o.named === 'failed' ? `${o.engine} could not search (${o.namedReason})` : `${o.engine} has no results for this query`
}

/**
 * The line above results that are not the named engine's own (left by F289: `engine: arxiv` came back with a general
 * engine's results, or with Wikipedia's word matches, and nothing said they were not arXiv's).
 */
export function namedFallbackText(o: NamedOutcome): string {
  if (o.wikipediaOnly) {
    const why = o.notes.length > 0 ? ` (${o.notes.join('; ')})` : ''
    return `Note: ${namedSaid(o)}, and no web search engine answered${why}. The results below are Wikipedia's matches for its words only, and may have nothing to do with the question.`
  }
  return `Note: ${namedSaid(o)}. The results below are from a general web search instead, not from ${o.engine}.`
}

/** What the model is told when a named engine and the general web search behind it both gave nothing: each part as what it was. */
export function namedNoResultsText(query: string, o: NamedOutcome): string {
  const webRan = o.notes.length === 0
  if (o.named === 'failed') {
    if (webRan) return `${o.engine} could not search (${o.namedReason}), and a general web search found nothing for: "${query}"`
    return noResultsText(query, [`${o.engine}: ${o.namedReason}`, ...o.notes])
  }
  if (webRan) return `No results found for: "${query}"`
  return `${o.engine} has no results for: "${query}"\nThe general web search could not run: ${o.notes.join('; ')}.\n` +
    'That part is not about the wording of the query, so rewording it will not help there.'
}

/**
 * One WebSearch call. `engines` is the tests' stand-in for the registry: with it, no built-in engine is made and
 * nothing reaches the network.
 */
export async function runWebSearch(input: Record<string, unknown>, signal?: AbortSignal, engines?: SearchEngine[]): Promise<ToolResult> {
  const query = input.query as string
  const numResults = Math.min((input.num_results as number) ?? 5, 10)
  const engineName = (input.engine as string) ?? 'auto'

  let all = engines
  if (!all) {
    ensureEngines()
    all = getAllEngines()
  }
  if (all.length === 0) return { output: `No search engines available for: "${query}"`, isError: false }

  try {
    // A name that is no engine here is an automatic search (until 2026-12-08 it was a plain DuckDuckGo search).
    const named = engineName === 'auto' ? undefined : all.find(e => e.name === engineName)
    if (named) {
      const outcome = await searchNamed(query, named, all, numResults, { signal })
      if (outcome.named === 'results') return { output: formatSearchOutput(query, outcome.results), isError: false }
      console.log(`[search] "${query}": ${namedSaid(outcome)}${outcome.notes.length > 0 ? `; ${outcome.notes.join('; ')}` : ''}`)
      if (outcome.results.length === 0) return { output: namedNoResultsText(query, outcome), isError: false }
      return { output: `${namedFallbackText(outcome)}\n${formatSearchOutput(query, outcome.results)}`, isError: false }
    }

    // One general web search, and the best specialist beside it when the query asks for one.
    const outcome = await searchAuto(query, all, numResults, { signal })
    if (outcome.notes.length > 0) console.log(`[search] "${query}": ${outcome.notes.join('; ')}`)
    // Score, deduplicate, and rank
    const results = deduplicateResults(scoreResults(outcome.results, query)).slice(0, numResults)
    if (results.length === 0) return { output: noResultsText(query, outcome.notes), isError: false }
    const listed = formatSearchOutput(query, results)
    return { output: outcome.wikipediaOnly ? `${wikipediaOnlyText(outcome.notes)}\n${listed}` : listed, isError: false }
  } catch (err) {
    if (err instanceof SearchStopped) return { output: `The search was stopped before it answered: "${query}"`, isError: true }
    return { output: `Search failed: ${err instanceof Error ? err.message : String(err)}`, isError: true }
  }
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
  execute: (input, _cwd, signal) => runWebSearch(input, signal),
}
