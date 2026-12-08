import { SearchUnavailable, type SearchEngine, type SearchResult } from './types.js'

const DOMAIN_KEYWORDS: Record<string, string[]> = {
  academic: ['paper', 'research', 'study', 'journal', 'cite', 'citation', 'literature', 'review', 'preprint'],
  cs: ['algorithm', 'machine learning', 'neural', 'deep learning', 'nlp', 'computer science', 'transformer'],
  physics: ['quantum', 'particle', 'relativity', 'cosmology', 'astrophysics'],
  math: ['theorem', 'proof', 'algebra', 'topology', 'calculus'],
  biomedical: ['disease', 'drug', 'clinical', 'patient', 'treatment', 'medical', 'health', 'gene', 'therapy'],
  medicine: ['diagnosis', 'symptom', 'surgery', 'pharmaceutical'],
  code: ['library', 'framework', 'package', 'npm', 'pip', 'crate', 'implementation', 'github', 'repository', 'repo',
         'open source', 'self-hosted', 'tool', 'agent', 'assistant', 'coding', 'terminal', 'cli', 'llm', 'model', 'ollama', 'llama'],
  repos: ['open source', 'stars', 'fork', 'self-hosted'],
  technical: ['api', 'sdk', 'documentation', 'docs'],
  reference: ['what is', 'definition', 'overview', 'introduction', 'explain', 'history', 'meaning'],
  general: [],
  web: [],
  meta: [],
  encyclopedia: ['wiki', 'encyclopedia'],
  science: ['experiment', 'hypothesis', 'theory'],
  papers: ['arxiv', 'proceedings', 'conference'],
  models: ['fine-tune', 'gguf', 'lora', 'huggingface', 'weights', 'checkpoint', 'qlora'],
  datasets: ['dataset', 'benchmark', 'training data'],
  ml: ['machine learning', 'neural', 'deep learning', 'transformer', 'attention'],
  ai: ['ai', 'artificial intelligence', 'llm', 'language model', 'chatbot'],
}

/**
 * Whole word or phrase match, case-insensitive: 'repo' must not match inside 'report', nor 'ai' inside 'Raiders'.
 * Plurals and -ed forms still count ('papers', 'libraries', 'fine-tuned'), and so does a version number right
 * after the keyword ('llama3'); no keyword ends in a digit. The -d ending is only for keywords ending in 'e', so
 * 'aid' is not 'ai' + 'd'.
 */
const keywordPatterns = new Map<string, RegExp>()
function inflected(kw: string): string {
  const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (/[^aeiou]y$/.test(kw)) return `${escaped.slice(0, -1)}(?:y|ies|ied)`
  if (kw.endsWith('e')) return `${escaped}(?:s|d)?`
  return `${escaped}(?:s|es|ed)?`
}
function hasKeyword(q: string, kw: string): boolean {
  let re = keywordPatterns.get(kw)
  if (!re) {
    re = new RegExp(`(^|[^a-z0-9])${inflected(kw)}($|[^a-z])`)
    keywordPatterns.set(kw, re)
  }
  return re.test(q)
}

/** Each engine's score for a query: one point per keyword of its domains that the query holds, and never less than 0.5 for a general engine. */
export function scoreEngines(query: string, engines: SearchEngine[]): Map<string, number> {
  const q = query.toLowerCase()
  const scores = new Map<string, number>()

  for (const engine of engines) {
    let score = 0
    for (const domain of engine.domains) {
      const keywords = DOMAIN_KEYWORDS[domain]
      if (keywords) {
        for (const kw of keywords) {
          if (hasKeyword(q, kw)) score++
        }
      }
      if (domain === 'general' || domain === 'web' || domain === 'meta') {
        score = Math.max(score, 0.5)
      }
    }
    scores.set(engine.name, score)
  }
  return scores
}

export function routeQuery(query: string, engines: SearchEngine[]): SearchEngine[] {
  if (engines.length === 0) return []
  const scores = scoreEngines(query, engines)

  return engines
    .filter(e => (scores.get(e.name) ?? 0) > 0)
    .sort((a, b) => (scores.get(b.name) ?? 0) - (scores.get(a.name) ?? 0))
}

/** Fallback engine chain: general-purpose engines to try when the primary returns 0 results. */
const GENERAL_FALLBACK_ORDER = ['searxng', 'browser', 'duckduckgo', 'wikipedia']

/**
 * Search with fallback: if the primary engine returns 0 results,
 * try the next general-purpose engine in the chain.
 */
export async function searchWithFallback(
  query: string,
  primaryEngine: SearchEngine,
  allEngines: SearchEngine[],
  maxResults: number,
): Promise<SearchResult[]> {
  const results = await primaryEngine.search(query, maxResults).catch(() => [] as SearchResult[])
  if (results.length > 0) return results

  // Primary returned nothing — try fallback engines
  const fallbackNames = GENERAL_FALLBACK_ORDER.filter(n => n !== primaryEngine.name)
  const engineMap = new Map(allEngines.map(e => [e.name, e]))

  for (const name of fallbackNames) {
    const fallback = engineMap.get(name)
    if (!fallback) continue
    try {
      const fbResults = await fallback.search(query, maxResults)
      if (fbResults.length > 0) return fbResults
    } catch {
      continue
    }
  }
  return []
}

/**
 * The general web engines, in the order an automatic search asks them: a SearXNG server when one is configured,
 * CynCo's own browser window, and last the plain DuckDuckGo request, which DuckDuckGo answers with a human check
 * after a few searches in a row.
 */
export const WEB_ORDER = ['searxng', 'browser', 'duckduckgo']
/** A specialist (arXiv, GitHub, PubMed, Hugging Face, Wikipedia) joins an automatic search only on this many keyword hits. */
export const SPECIALIST_MIN_SCORE = 2

export type SearchOutcome = {
  results: SearchResult[]
  /** Why an engine that was asked gave nothing; empty when the web search answered. */
  notes: string[]
  /** True when the results are Wikipedia matches only, because no web engine answered. */
  wikipediaOnly: boolean
}

async function ask(engine: SearchEngine, query: string, maxResults: number, notes: string[]): Promise<SearchResult[]> {
  try {
    return await engine.search(query, maxResults)
  } catch (err) {
    if (err instanceof SearchUnavailable) {
      if (!err.quiet) notes.push(`${err.engine}: ${err.reason}`)
    } else {
      notes.push(`${engine.name}: ${err instanceof Error ? err.message : String(err)}`)
    }
    return []
  }
}

/**
 * An automatic search: ONE general web search (the first engine of `WEB_ORDER` that answers) and, beside it, the
 * best specialist when the query clearly asks for one.
 *
 * Until 2026-12-08 an automatic search ran the two best-scored engines, and Wikipedia counted as a general engine:
 * whenever DuckDuckGo answered with its human check, the result was Wikipedia's word matches or nothing (115 of
 * 178 searches in past sessions), and nothing told the model the web search had not run, so it reworded the query
 * again and again. Now Wikipedia is asked only as the last resort, its results are marked as such, and the notes
 * say which engine could not search and why.
 */
export async function searchAuto(query: string, engines: SearchEngine[], maxResults: number): Promise<SearchOutcome> {
  const notes: string[] = []
  const byName = new Map(engines.map(e => [e.name, e]))
  const scores = scoreEngines(query, engines)
  const specialist = engines
    .filter(e => !WEB_ORDER.includes(e.name) && (scores.get(e.name) ?? 0) >= SPECIALIST_MIN_SCORE)
    .sort((a, b) => (scores.get(b.name) ?? 0) - (scores.get(a.name) ?? 0))[0]
  const specialistNotes: string[] = []
  const special = specialist ? ask(specialist, query, maxResults, specialistNotes) : Promise.resolve([] as SearchResult[])

  let web: SearchResult[] = []
  for (const name of WEB_ORDER) {
    const engine = byName.get(name)
    if (!engine) continue
    web = await ask(engine, query, maxResults, notes)
    if (web.length > 0) break
  }
  const fromSpecialist = await special
  if (web.length > 0) return { results: [...web, ...fromSpecialist], notes: [], wikipediaOnly: false }
  if (fromSpecialist.length > 0) return { results: fromSpecialist, notes, wikipediaOnly: specialist?.name === 'wikipedia' }

  const wikipedia = byName.get('wikipedia')
  if (wikipedia && wikipedia !== specialist) {
    const matches = await ask(wikipedia, query, maxResults, notes)
    if (matches.length > 0) return { results: matches, notes, wikipediaOnly: true }
  }
  return { results: [], notes: [...notes, ...specialistNotes], wikipediaOnly: false }
}
