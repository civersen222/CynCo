/**
 * Embedding client for the semantic code index.
 *
 * Two things here were wrong, and they compounded.
 *
 * The first is the endpoint. `main.ts` built the project indexer with
 * `new ProjectIndexer(cwd, config.baseUrl)` — the *chat* base URL. Under the
 * Ollama provider that is `http://localhost:11434` and it happens to be right.
 * Under the llama.cpp direct provider it is the llama-server port, so the
 * indexer POSTed `/api/embed` at a server that has no such route and every
 * embed failed, while the other five construction sites (recall, saveLearning,
 * the conversation-loop health probe, indexResearch) used the built-in Ollama
 * default and pointed somewhere else entirely. The same engine embedded against
 * two different endpoints depending on which line of code asked.
 * `embedBaseUrlFor` is now the single answer to "where do embeddings come
 * from", and it forwards the chat URL only when the chat provider is the one
 * that also serves embeddings.
 *
 * The second is the dialect. This file spoke only Ollama's `/api/embed`, so
 * "automatic vector indexing" was unreachable for anyone not running Ollama,
 * and the failure was silent — retrieval quietly degraded to keyword search.
 * `llama-server --embeddings` and most other local servers expose the
 * OpenAI-shaped `/v1/embeddings`, so both are spoken now: the first one that
 * answers is remembered for the rest of the process, and `LOCALCODE_EMBED_API`
 * pins it when a server would rather not be probed.
 *
 * What is NOT claimed: that a chat model can embed. A generation server only
 * answers `/v1/embeddings` if it was started with `--embeddings`, and a
 * code-specialised embedding model is a better answer than a 27B generalist
 * either way. This makes the capability reachable and its absence audible; it
 * does not conjure an embedding model that isn't running.
 */
import { existsSync, readFileSync } from 'node:fs'
import { runContainment } from '../containment.js'
import { embedKeyFile } from '../paths.js'

export type EmbedDialect = 'ollama' | 'openai'

/**
 * Where embeddings come from, given the chat configuration.
 *
 * `LOCALCODE_EMBED_BASE_URL` wins outright — it is the knob for "my embedding
 * server is somewhere else", which is the common case once the chat model is
 * llama.cpp. Otherwise the chat URL is reused only under the Ollama provider,
 * because that is the only provider whose URL is also an embedding endpoint.
 * Everything else falls back to the local Ollama default, which is a guess, but
 * a guess at a well-known port rather than at a port known to be wrong.
 */
export function embedBaseUrlFor(config?: { provider?: string; baseUrl?: string }): string {
  const explicit = process.env.LOCALCODE_EMBED_BASE_URL
  if (explicit) return explicit
  if (config?.provider === 'ollama' && config.baseUrl) return config.baseUrl
  return 'http://localhost:11434'
}

/** An HTTP-level failure from an embedding endpoint, with the body kept. */
class EmbedHttpError extends Error {
  constructor(readonly status: number, readonly body: string, url: string) {
    super(`Embed request failed (${status}) at ${url}: ${body.slice(0, 200)}`)
  }
}

/**
 * What an embedding server says when one input is longer than its window, with the two numbers when it gives them
 * (llama-server: `input (2854 tokens) is too large to process. increase the physical batch size (current batch
 * size: 2048)`; older builds say it without the numbers). Null for any other failure.
 */
function inputTooLong(err: unknown): { tokens?: number; limit?: number } | null {
  if (!(err instanceof EmbedHttpError)) return null
  if (!/too large to process|larger than the max context|exceeds the (?:available )?context/i.test(err.body)) return null
  const tokens = /input \((\d+) tokens\)/i.exec(err.body)
  const limit = /batch size: (\d+)/i.exec(err.body)
  return { ...(tokens ? { tokens: Number(tokens[1]) } : {}), ...(limit ? { limit: Number(limit[1]) } : {}) }
}

/** One input that was cut: its place in the request, its length in characters, and how much of it was embedded (F330). */
export type EmbedCut = { index: number; chars: number; kept: number }

/** How many times one input is cut before the client gives up on it. */
const MAX_INPUT_CUTS = 5

/** The first `keep` characters of a text, ended at a blank where one is near and never inside a surrogate pair. */
function firstPart(text: string, keep: number): string {
  let end = Math.max(1, Math.min(keep, text.length - 1))
  for (let i = end; i > end - 200 && i > 0; i--) {
    const c = text.charCodeAt(i)
    if (c === 32 || c === 10 || c === 9 || c === 13) { end = i; break }
  }
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end--
  return text.slice(0, Math.max(1, end))
}

let cutSaid = false

let unavailableWarned = false

/** No embedding endpoint answers, since `since`; `detail` is the last reason. */
export type EmbedOutage = { baseUrl: string; detail?: string; since: number }

/**
 * The outage as a state, for the chat (F215). The log line below is said once
 * per process and only in the log: on 2026-11-11 the embedding service was down
 * for hours, the engine wrote the line at every project open, and nothing told
 * the owner. `ConversationLoop` reads this after each turn's retrieval and says
 * it in the chat once, and once more when the server answers again.
 */
let outage: EmbedOutage | null = null

export function embedOutage(): EmbedOutage | null {
  return outage
}

const LOCAL_HOST = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i

/** One sentence for the chat: what is off, where, what still works, and on this PC how to start it. */
export function embedOutageNotice(o: EmbedOutage): string {
  // F330: the server is up and wants another key than the one in the file (or there is no file). A start reads the file,
  // and makes it where it is missing.
  if (LOCAL_HOST.test(o.baseUrl) && o.detail?.startsWith('Embed request failed (401)')) {
    return `Semantic search is off: the embedding server at ${o.baseUrl} refused CynCo: the key it was started with is not the one in .cynco\\embed-server.key. Search uses keywords until it is back. To start it again on this PC: scripts\\cynco-services.ps1 stop embed, then scripts\\cynco-services.ps1 start embed`
  }
  const why = o.detail ? ` (${o.detail})` : ''
  const start = LOCAL_HOST.test(o.baseUrl) ? ' To start it on this PC: scripts\\cynco-services.ps1 start embed' : ''
  return `Semantic search is off: the embedding server at ${o.baseUrl} does not answer${why}. Search uses keywords until it is back.${start}`
}

export const EMBED_BACK_NOTICE = 'Semantic search is back: the embedding server answers again.'

/** An embedding came back: any outage is over, and the next one is logged again. */
function noteEmbedAnswered(baseUrl: string): void {
  if (!outage) return
  outage = null
  unavailableWarned = false
  console.log(`[embed] the embedding endpoint at ${baseUrl} answers again — semantic search is back on`)
}

/**
 * Say once, out loud, that the semantic index is not available.
 *
 * The degradation was already published on `context.status`, which a dashboard
 * reader sees and a terminal user does not. A user who followed the README's
 * "automatic vector indexing" was getting ripgrep and no sentence anywhere told
 * them so.
 */
export function warnEmbedUnavailable(baseUrl: string, detail?: string): void {
  if (!outage) outage = { baseUrl, ...(detail ? { detail } : {}), since: Date.now() }
  if (unavailableWarned) return
  unavailableWarned = true
  console.log(
    `[embed] No embedding endpoint answered at ${baseUrl}` +
    (detail ? ` (${detail})` : '') +
    `. Semantic code search is OFF for this session — retrieval falls back to keyword search.`
  )
  console.log(
    `[embed] Fix: run an embedding server and point LOCALCODE_EMBED_BASE_URL at it ` +
    `(Ollama: \`ollama pull nomic-embed-text\`; llama.cpp: start llama-server with --embeddings). ` + // the default model; jina-code-embeddings-0.5b
    `LOCALCODE_EMBED_API=ollama|openai pins the wire format.`
  )
}

/** Test seam: forget that the warning has been issued, and any outage. */
export function resetEmbedWarning(): void {
  unavailableWarned = false
  outage = null
  cutSaid = false
}

/**
 * The model the code index embeds with when nothing names one. It is the model
 * Ollama's library has and the one CynCo's own embedding server serves
 * (`scripts/run-embed-server.cmd`), so a fresh install finds it.
 *
 * Until 2026-11-17 the default was `jina-code-embeddings-0.5b`, which Ollama's
 * library does not have: every session on Ollama asked for it, was told it was
 * missing, fell back to this one and fired one background pull that could not
 * succeed (F233 i). The jina model is opt-in now: serve it and set
 * `LOCALCODE_EMBED_MODEL`. A model asked for and missing still falls back here.
 */
export const DEFAULT_EMBED_MODEL = 'nomic-embed-text'

export class EmbedClient {
  private baseUrl: string
  private model: string
  private fallbackModel = DEFAULT_EMBED_MODEL
  private pullAttempted = false
  /** The wire format that last answered. Null until one has. */
  private dialect: EmbedDialect | null = null
  /** Where the key of CynCo's own embedding server is. */
  private keyFile: string

  // LOCALCODE_EMBED_API is deliberately NOT read here. Seeding `dialect` from it
  // would make `dialectUsed` claim a server had answered before one had, and it
  // would leave the pin enforced in two places — `dialectOrder` is the one that
  // actually stops the probe when the pinned dialect *fails*, so it holds the
  // rule alone.
  constructor(baseUrl = 'http://localhost:11434', model = DEFAULT_EMBED_MODEL, opts: { pinModel?: boolean; keyFile?: string } = {}) {
    this.keyFile = opts.keyFile ?? embedKeyFile()
    this.baseUrl = process.env.LOCALCODE_EMBED_BASE_URL ?? baseUrl
    this.model = opts.pinModel ? model : (process.env.LOCALCODE_EMBED_MODEL ?? model)
  }

  async embed(text: string, signal?: AbortSignal, onCut?: (cut: EmbedCut) => void): Promise<number[]> {
    const results = await this.embedBatch([text], signal, onCut)
    return results[0]
  }

  /**
   * Embed a QUERY (asymmetric retrieval). nomic-embed-text documents
   * `search_query:` as required on the query side; jina-code-embeddings uses a
   * task instruction. Documents keep their raw embedding — the query-side
   * prefix is the documented usage for these models, and the eval
   * before/after (benchmark/codeindex-eval/) catches regressions empirically.
   */
  async embedQuery(text: string, signal?: AbortSignal): Promise<number[]> {
    return this.embed(this.queryPrefix() + text, signal)
  }

  private queryPrefix(): string {
    if (this.model.startsWith('nomic-')) return 'search_query: '
    if (this.model.includes('jina-code')) return 'Find the most relevant code snippet given the following query:\n'
    return ''
  }

  /**
   * Embed `text` but never block longer than `timeoutMs`. On timeout (or any
   * embed failure) resolves `undefined` so callers fall back to lexical recall.
   *
   * The deadline CANCELS the work; it does not walk away from it. The previous
   * version raced the embed against a timer, swallowed the loser's rejection,
   * and left everything downstream of it running: the HTTP request, the
   * fallback-model probe, and the fire-and-forget `pullModel` — each of which
   * narrates to the console. Under vitest that console traffic arrived after the
   * worker had begun tearing down, which vitest reports as
   * `EnvironmentTeardownError: Closing rpc while "onUserConsoleLog" was pending`
   * and which made `npm test` exit 1 with every test passing. The old comment
   * here claimed the detach had settled it; it had settled the rejection half
   * only, and the measurement disagreed with the comment.
   *
   * Silence after an abort is also the honest report. A cancelled request did
   * not fail — nothing was learned about the server — so "no embedding endpoint
   * answered" would be a claim this code is not entitled to make.
   */
  async embedWithDeadline(
    text: string,
    timeoutMs = Number(process.env.LOCALCODE_RECALL_EMBED_TIMEOUT_MS ?? 4000),
  ): Promise<number[] | undefined> {
    const abort = new AbortController()
    const embedPromise = this.embed(text, abort.signal)
    embedPromise.catch(() => { /* detach: swallow a late rejection from the losing race side */ })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs)
    })
    try {
      return await Promise.race([embedPromise, timeout])
    } catch {
      return undefined
    } finally {
      if (timer) clearTimeout(timer)
      // On the success path the request has already settled and this is a
      // no-op; on the timeout path it is the whole point.
      abort.abort()
    }
  }

  /**
   * One vector per text, in order. `onCut` is told of each text the server would not read whole: its vector stands
   * for its first part, so a caller that keeps an index can say what that index left out (F330).
   */
  async embedBatch(texts: string[], signal?: AbortSignal, onCut?: (cut: EmbedCut) => void): Promise<number[][]> {
    // Nothing to embed is nothing to ask. llama-server refuses a request with no inputs, and that refusal read as a
    // server that does not answer: the re-index of a file with no chunks told the chat that semantic search was off (F330).
    if (texts.length === 0) return []
    try {
      return await this.embedWith(this.model, texts, signal, onCut)
    } catch (err) {
      // No abort check here, deliberately. `embedWith` refuses to go on once
      // the signal is aborted, so what reaches this catch after a cancellation
      // is an abort error — not a missing model — and falls through to the
      // rethrow below without narrating or starting a pull. A second check for
      // the same rule would be a mechanism no test could observe failing, and
      // an unfalsifiable guard is worse than none: it looks like protection.
      if (this.model !== this.fallbackModel && this.isModelMissing(err)) {
        const wanted = this.model
        console.log(`[embed] "${wanted}" unavailable — falling back to ${this.fallbackModel}`)
        this.model = this.fallbackModel
        if (runContainment() !== null) {
          // F242, entry 4.M5: a background pull writes ~/.ollama/models, which is FROZEN during this run.
          if (!this.pullAttempted) console.log(`[embed] "${wanted}" is not pulled in the background: this is a contained run and a pull would change a protected folder`)
          this.pullAttempted = true
        } else if (!this.pullAttempted && this.dialectOrder()[0] === 'ollama') {
          this.pullAttempted = true
          // Fire-and-forget: pull the configured model in the background so a
          // later session gets it. THIS call is served by the fallback below.
          // Only Ollama has a pull API; there is nothing to call on an
          // OpenAI-shaped server, and inventing one would be a fabricated fix.
          this.pullModel(wanted).then((ok) => {
            if (ok) console.log(`[embed] "${wanted}" pulled — future sessions will use it`)
          })
        }
        return await this.embedWith(this.model, texts, signal, onCut)
      }
      throw err
    }
  }

  /**
   * Did the server answer "I do not have that model", as opposed to "I do not
   * have that route"?
   *
   * The distinction is the whole reason both dialects can be probed. A bare
   * status check would read llama-server's 404 for `/api/embed` as a missing
   * model, swap to the fallback model, and fail again the same way — never
   * reaching the endpoint that would have worked.
   */
  private isModelMissing(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err)
    return /model/i.test(msg) && /not found|does not exist|unknown model/i.test(msg)
  }

  /** The dialects to try, in order, for this call. */
  private dialectOrder(): EmbedDialect[] {
    const pinned = process.env.LOCALCODE_EMBED_API
    if (pinned === 'ollama' || pinned === 'openai') return [pinned]
    if (this.dialect) return [this.dialect, this.dialect === 'ollama' ? 'openai' : 'ollama']
    return ['ollama', 'openai']
  }

  private async embedWith(model: string, texts: string[], signal?: AbortSignal, onCut?: (cut: EmbedCut) => void): Promise<number[][]> {
    let lastErr: unknown
    for (const dialect of this.dialectOrder()) {
      try {
        const out = await this.post(dialect, model, texts, signal)
        this.dialect = dialect
        noteEmbedAnswered(this.baseUrl)
        return out
      } catch (err) {
        // The single place cancellation is honoured above the wire, and so the
        // one that has to carry the whole rule: stop probing, do not narrate,
        // do not fall back, do not start a background pull. A cancelled request
        // also taught us nothing about the server, so continuing to the
        // "no embedding endpoint answered" verdict below would be a judgement
        // on a server that was never allowed to answer.
        if (signal?.aborted) throw err
        // A server that refused an input for its length answered: it is the right server and it is up. No other
        // wire format is probed and no outage is opened; the input is cut to the server's window (F310).
        const tooLong = inputTooLong(err)
        if (tooLong) {
          this.dialect = dialect
          noteEmbedAnswered(this.baseUrl)
          return await this.embedCut(dialect, model, texts, tooLong, signal, onCut)
        }
        // A server that answered about the model is the right server; do not
        // go looking for another one, let the fallback-model path handle it.
        if (this.isModelMissing(err)) {
          if (dialect === 'ollama') {
            console.log(`[embed] Model "${model}" not installed. Run: ollama pull ${model}`)
            console.log(`[embed] Continuing without vector search — keyword fallback only.`)
          }
          throw err
        }
        lastErr = err
      }
    }
    // No abort check here either: the loop above throws on the first cancelled
    // dialect, so a cancelled call never reaches this line.
    warnEmbedUnavailable(this.baseUrl, lastErr instanceof Error ? lastErr.message : undefined)
    throw lastErr
  }

  /**
   * The inputs of a request the server refused because one of them is longer than its window (F310), one by one:
   * an input that fits is embedded whole, and one that does not is cut to its first part until the server takes it.
   *
   * CynCo's embedding service is a llama-server with a window of 2,048 tokens. Ollama, which served embeddings until
   * 2026-11-08, cut a longer input itself; llama-server refuses it, and until 2026-12-08 the client read that as a
   * server that does not answer: the chat announced that semantic search was off, the chunk was stored with no
   * vector, and so was every chunk of the file after it. The cut is by the server's own numbers (tokens sent, tokens
   * allowed) where it gives them, and by half where it does not. The vector then stands for the input's first part;
   * the stored text is whole, so keyword search still finds the rest.
   */
  private async embedCut(dialect: EmbedDialect, model: string, texts: string[], first: { tokens?: number; limit?: number }, signal?: AbortSignal, onCut?: (cut: EmbedCut) => void): Promise<number[][]> {
    const out: number[][] = []
    // With one input the refusal already seen is about it; in a batch it is not known which input it was about.
    for (const [index, text] of texts.entries()) {
      out.push(await this.embedOneCut(dialect, model, text, texts.length === 1 ? first : null, signal, kept => onCut?.({ index, chars: text.length, kept })))
    }
    return out
  }

  private async embedOneCut(dialect: EmbedDialect, model: string, text: string, known: { tokens?: number; limit?: number } | null, signal: AbortSignal | undefined, onCut: (kept: number) => void): Promise<number[]> {
    let cut = text
    let refusal = known
    for (let cuts = 0; ; cuts++) {
      if (refusal) {
        if (cuts >= MAX_INPUT_CUTS || cut.length <= 1) {
          throw new Error(`an input of ${text.length} characters is too long for the embedding server at ${this.baseUrl} even cut to ${cut.length} characters`)
        }
        // Nine tenths of what the server's own count allows, by characters; half when it gave no count.
        const share = refusal.tokens && refusal.limit && refusal.tokens > refusal.limit ? (refusal.limit / refusal.tokens) * 0.9 : 0.5
        cut = firstPart(cut, Math.floor(cut.length * share))
      }
      try {
        const [vector] = await this.post(dialect, model, [cut], signal)
        if (cut.length < text.length) onCut(cut.length)
        if (cut.length < text.length && !cutSaid) {
          cutSaid = true
          console.log(`[embed] an input of ${text.length} characters was longer than the embedding server's window${refusal?.limit ? ` of ${refusal.limit} tokens` : ''}: its first ${cut.length} characters were embedded, and the text itself is stored whole. Said once; later inputs are cut the same way.`)
        }
        return vector ?? []
      } catch (err) {
        if (signal?.aborted) throw err
        refusal = inputTooLong(err)
        if (!refusal) throw err
      }
    }
  }

  /**
   * The header that opens CynCo's own embedding server, or none (F330). Read for each request: the server can be
   * started again, with a key minted since, while this engine runs. A server on another machine is never sent it.
   * A server started without a key ignores the header.
   */
  private keyHeader(): Record<string, string> {
    if (!LOCAL_HOST.test(this.baseUrl) || !existsSync(this.keyFile)) return {}
    const key = readFileSync(this.keyFile, 'utf8').trim()
    return key ? { Authorization: `Bearer ${key}` } : {}
  }

  /** One request in one wire format. Throws EmbedHttpError on a non-2xx. */
  private async post(dialect: EmbedDialect, model: string, texts: string[], signal?: AbortSignal): Promise<number[][]> {
    const url = dialect === 'ollama' ? `${this.baseUrl}/api/embed` : `${this.baseUrl}/v1/embeddings`
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.keyHeader() },
      body: JSON.stringify({ model, input: texts }),
      signal,
    })

    if (!resp.ok) throw new EmbedHttpError(resp.status, await resp.text(), url)

    const data: any = await resp.json()
    if (dialect === 'ollama') return data.embeddings ?? []
    // OpenAI returns [{ index, embedding }]; the order is not guaranteed to
    // match the input, and the index is there precisely to say so.
    const rows: any[] = data.data ?? []
    const out: number[][] = []
    rows.forEach((r, i) => { out[typeof r.index === 'number' ? r.index : i] = r.embedding ?? [] })
    return out
  }

  get fallbackModelName(): string { return this.fallbackModel }

  /** The wire format that answered, or null if nothing has been asked yet. */
  get dialectUsed(): EmbedDialect | null { return this.dialect }

  /** Pull an embedding model from Ollama. Never throws — logs and returns false. */
  private async pullModel(model: string): Promise<boolean> {
    try {
      console.log(`[embed] Pulling ${model}...`)
      const resp = await fetch(`${this.baseUrl}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, stream: false }),
      })
      if (resp.ok) {
        console.log(`[embed] Successfully pulled ${model}`)
        return true
      }
      const err = await resp.text()
      console.log(`[embed] Pull failed: ${err}`)
      return false
    } catch (e) {
      console.log(`[embed] Pull error: ${e}`)
      return false
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      const result = await this.embed('test')
      return result.length > 0
    } catch {
      return false
    }
  }

  get modelName(): string {
    return this.model
  }

  get baseUrlUsed(): string {
    return this.baseUrl
  }
}
