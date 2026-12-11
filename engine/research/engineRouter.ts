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

/**
 * What one search may take, all its engines together. Every engine has its own limit (a page load and eight seconds
 * per site in the browser, fifteen seconds for a plain request, thirty for arXiv, twice), and until 2026-12-08
 * nothing bounded their sum: a named arXiv search that timed out twice and then fell through a refused web chain
 * could hold a turn for two minutes, and an automatic search waited for a slow specialist after the web had answered.
 */
export const SEARCH_BUDGET_MS = 45_000

/** `signal` is the turn's Stop; `budgetMs` is for tests (the default is `SEARCH_BUDGET_MS`). */
export type SearchOptions = { signal?: AbortSignal; budgetMs?: number }

/** The search was stopped (the turn's Stop): thrown out of `searchAuto` and `searchNamed`, which no engine failure ever is. */
export class SearchStopped extends Error {
  constructor() {
    super('the search was stopped')
    this.name = 'SearchStopped'
  }
}

const BUDGET_SPENT = 'no answer within the time one search may take'
const NOT_ASKED = 'not asked, the time one search may take was spent'

/** `spent`: a timer ran the budget out. Checked before the clock, which a timer can beat by a millisecond. */
type Budget = { until: number; signal?: AbortSignal; spent?: boolean }
const budgetOf = (opts: SearchOptions): Budget => ({ until: Date.now() + (opts.budgetMs ?? SEARCH_BUDGET_MS), signal: opts.signal })

/**
 * One engine's answer within what is left of the budget. `SearchEngine.search` takes no signal, so an engine that is
 * left behind is not cut off: it ends within its own limits, and its late answer or error is dropped here.
 */
async function answerWithin(engine: SearchEngine, query: string, maxResults: number, budget: Budget): Promise<SearchResult[]> {
  if (budget.signal?.aborted) throw new SearchStopped()
  const left = budget.until - Date.now()
  if (budget.spent || left <= 0) throw new SearchUnavailable(engine.name, NOT_ASKED)
  const search = engine.search(query, maxResults)
  search.catch(() => { /* detach: a late rejection of the engine that was left behind */ })
  let timer: ReturnType<typeof setTimeout> | undefined
  let onStop: (() => void) | undefined
  try {
    return await Promise.race([
      search,
      new Promise<never>((_, reject) => { timer = setTimeout(() => { budget.spent = true; reject(new SearchUnavailable(engine.name, BUDGET_SPENT)) }, left) }),
      new Promise<never>((_, reject) => {
        onStop = () => reject(new SearchStopped())
        budget.signal?.addEventListener('abort', onStop, { once: true })
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
    if (onStop) budget.signal?.removeEventListener('abort', onStop)
  }
}

async function ask(engine: SearchEngine, query: string, maxResults: number, notes: string[], budget: Budget): Promise<SearchResult[]> {
  try {
    return await answerWithin(engine, query, maxResults, budget)
  } catch (err) {
    if (err instanceof SearchStopped) throw err
    if (err instanceof SearchUnavailable) {
      if (!err.quiet) notes.push(`${err.engine}: ${err.reason}`)
    } else {
      notes.push(`${engine.name}: ${err instanceof Error ? err.message : String(err)}`)
    }
    return []
  }
}

/** The general web search: the first engine of `WEB_ORDER` that answers. `skip` is an engine the caller has asked already. */
async function firstWeb(query: string, byName: Map<string, SearchEngine>, maxResults: number, notes: string[], budget: Budget, skip?: SearchEngine): Promise<SearchResult[]> {
  for (const name of WEB_ORDER) {
    const engine = byName.get(name)
    if (!engine || engine === skip) continue
    const web = await ask(engine, query, maxResults, notes, budget)
    if (web.length > 0) return web
  }
  return []
}

/** Wikipedia's word matches: the last resort when no web engine answered, and marked as such by the caller. `skip` as above. */
async function wikipediaLast(query: string, byName: Map<string, SearchEngine>, maxResults: number, notes: string[], budget: Budget, skip?: SearchEngine): Promise<SearchResult[]> {
  const wikipedia = byName.get('wikipedia')
  return wikipedia && wikipedia !== skip ? ask(wikipedia, query, maxResults, notes, budget) : []
}

export type NamedOutcome = SearchOutcome & {
  /** The engine the model named. */
  engine: string
  /** What that engine answered: results (they are `results`), an empty list (the query has none there), or nothing because it could not search. */
  named: 'results' | 'empty' | 'failed'
  /** Why it could not search; '' unless `named` is `failed`. */
  namedReason: string
}

/**
 * A search with an engine the model named (`engine: arxiv`): that engine, and when it gives nothing the general web
 * search an automatic search runs, Wikipedia last and marked. The outcome says whose the results are.
 *
 * Until 2026-12-08 this was `searchWithFallback`: the named engine's own failure was swallowed into an empty list,
 * the chain behind it ended in Wikipedia, and what came back was a bare list, so the model read a general engine's
 * results, or Wikipedia's word matches, as the answer of the engine it had asked (left by F289).
 */
export async function searchNamed(query: string, named: SearchEngine, engines: SearchEngine[], maxResults: number, opts: SearchOptions = {}): Promise<NamedOutcome> {
  const budget = budgetOf(opts)
  let results: SearchResult[] = []
  // The named engine's refusal is always said, a quiet one too: the model asked for this engine by name.
  let reason: string | null = null
  try {
    results = await answerWithin(named, query, maxResults, budget)
  } catch (err) {
    if (err instanceof SearchStopped) throw err
    reason = err instanceof SearchUnavailable ? err.reason : err instanceof Error ? err.message : String(err)
  }
  if (results.length > 0) return { engine: named.name, named: 'results', namedReason: '', results, notes: [], wikipediaOnly: false }
  const said = { engine: named.name, named: reason === null ? 'empty' as const : 'failed' as const, namedReason: reason ?? '' }
  const notes: string[] = []
  const byName = new Map(engines.map(e => [e.name, e]))
  const web = await firstWeb(query, byName, maxResults, notes, budget, named)
  // The notes say why a web engine gave nothing; they are of no interest once one of them answered.
  if (web.length > 0) return { ...said, results: web, notes: [], wikipediaOnly: false }
  const matches = await wikipediaLast(query, byName, maxResults, notes, budget, named)
  return { ...said, results: matches, notes, wikipediaOnly: matches.length > 0 }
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
export async function searchAuto(query: string, engines: SearchEngine[], maxResults: number, opts: SearchOptions = {}): Promise<SearchOutcome> {
  const budget = budgetOf(opts)
  const notes: string[] = []
  const byName = new Map(engines.map(e => [e.name, e]))
  const scores = scoreEngines(query, engines)
  const specialist = engines
    .filter(e => !WEB_ORDER.includes(e.name) && (scores.get(e.name) ?? 0) >= SPECIALIST_MIN_SCORE)
    .sort((a, b) => (scores.get(b.name) ?? 0) - (scores.get(a.name) ?? 0))[0]
  const specialistNotes: string[] = []
  const special = specialist ? ask(specialist, query, maxResults, specialistNotes, budget) : Promise.resolve([] as SearchResult[])
  special.catch(() => { /* detach: a Stop that the web search below reports first */ })

  const web = await firstWeb(query, byName, maxResults, notes, budget)
  const fromSpecialist = await special
  if (web.length > 0) return { results: [...web, ...fromSpecialist], notes: [], wikipediaOnly: false }
  if (fromSpecialist.length > 0) return { results: fromSpecialist, notes, wikipediaOnly: specialist?.name === 'wikipedia' }

  const matches = await wikipediaLast(query, byName, maxResults, notes, budget, specialist)
  if (matches.length > 0) return { results: matches, notes, wikipediaOnly: true }
  return { results: [], notes: [...notes, ...specialistNotes], wikipediaOnly: false }
}
