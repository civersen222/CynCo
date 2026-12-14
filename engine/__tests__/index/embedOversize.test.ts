/**
 * F310 (left by F215): CynCo's embedding service is a llama-server with a window of 2,048 tokens, and it refuses a
 * longer input outright (`input (2854 tokens) is too large to process`, 21 times in its log by 2026-11-11). Ollama,
 * which served embeddings until 2026-11-08, cut such an input itself. The client read the refusal as a server that
 * does not answer: it opened the outage the chat then announces ("Semantic search is off"), probed the other wire
 * format, and threw, so the chunk went into the index with no vector, and so did every chunk of that file after it.
 * A long answer in a project chat is one chunk, which is how a single turn could do it.
 *
 * The server here is a stand-in that counts words as tokens and answers in llama-server's own words.
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { EmbedClient, embedOutage, resetEmbedWarning } from '../../index/embedClient.js'

const realFetch = globalThis.fetch
const WINDOW = 2048
const tokensOf = (text: string): number => (text.trim() ? text.trim().split(/\s+/).length : 0)

type Seen = { path: string; inputs: string[]; status: number }
let seen: Seen[]
/** How the stand-in words its refusal: llama-server's sentence with the numbers, without them, or never accepting. */
let wording: 'numbers' | 'bare' | 'always'

function stubEmbedServer(): void {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(typeof input === 'string' ? input : input?.url ?? input)
    if (!url.startsWith('http://127.0.0.1:9165')) return realFetch(input, init)
    const path = new URL(url).pathname
    const inputs: string[] = JSON.parse(String(init?.body ?? '{}')).input ?? []
    const answer = (status: number, body: unknown): Response => { seen.push({ path, inputs, status }); return new Response(JSON.stringify(body), { status }) }
    // llama-server has no Ollama route.
    if (path !== '/v1/embeddings') return answer(404, { error: { code: 404, message: 'File Not Found', type: 'not_found_error' } })
    if (inputs.length === 0) return answer(500, { error: { code: 500, message: '"prompt" must not be empty', type: 'server_error' } })
    const long = inputs.find(t => wording === 'always' || tokensOf(t) > WINDOW)
    if (long !== undefined) {
      const message = wording === 'bare'
        ? 'input is too large to process. increase the physical batch size'
        : `input (${tokensOf(long)} tokens) is too large to process. increase the physical batch size (current batch size: ${WINDOW})`
      return answer(500, { error: { code: 500, message, type: 'server_error' } })
    }
    return answer(200, { data: inputs.map((t, i) => ({ index: i, embedding: [tokensOf(t), 0.5] })) })
  }) as typeof fetch
}

const words = (n: number, word = 'resin'): string => Array.from({ length: n }, (_, i) => `${word}${i}`).join(' ')

beforeEach(() => {
  process.env.LOCALCODE_EMBED_BASE_URL = 'http://127.0.0.1:9165'
  process.env.LOCALCODE_EMBED_API = 'openai'
  seen = []
  wording = 'numbers'
  resetEmbedWarning()
  stubEmbedServer()
})
afterEach(() => {
  globalThis.fetch = realFetch
  delete process.env.LOCALCODE_EMBED_BASE_URL
  delete process.env.LOCALCODE_EMBED_API
  resetEmbedWarning()
})

describe('an input longer than the embedding server\'s window (F310)', () => {
  it('is cut to its first part and embedded, in one more request', async () => {
    const text = words(3000)
    const vector = await new EmbedClient().embed(text)
    const accepted = seen.filter(s => s.status === 200)
    expect(accepted).toHaveLength(1)
    const sent = accepted[0].inputs[0]
    expect(text.startsWith(sent)).toBe(true)
    expect(tokensOf(sent)).toBeLessThanOrEqual(WINDOW)
    // Most of the window is used: the cut is by the server's own numbers, not a blind halving.
    expect(tokensOf(sent)).toBeGreaterThan(WINDOW * 0.8)
    expect(vector).toEqual([tokensOf(sent), 0.5])
    expect(seen.map(s => s.status)).toEqual([500, 200])
    // The cut ends at a word, not inside one.
    expect(text[sent.length]).toBe(' ')
  })

  it('opens no outage: the server answered, and semantic search is not off', async () => {
    await new EmbedClient().embed(words(3000))
    expect(embedOutage()).toBeNull()
  })

  it('does not go looking for another wire format: the refusal came from the right server', async () => {
    delete process.env.LOCALCODE_EMBED_API
    await new EmbedClient().embed(words(3000))
    expect(seen.map(s => [s.path, s.status])).toEqual([['/api/embed', 404], ['/v1/embeddings', 500], ['/v1/embeddings', 200]])
  })

  it('in a batch only the long input is cut: the others are embedded whole, each vector in its place', async () => {
    const short = 'Epoxy resin needs a day to cure.'
    const vectors = await new EmbedClient().embedBatch([short, words(2600), 'Sand the base before priming.'])
    expect(vectors.map(v => v[0])).toEqual([7, expect.any(Number), 5])
    expect(vectors[1][0]).toBeLessThanOrEqual(WINDOW)
    expect(vectors[1][0]).toBeGreaterThan(WINDOW * 0.8)
    expect(seen.filter(s => s.status === 200).map(s => s.inputs.length)).toEqual([1, 1, 1])
  })

  it('a text whose first part is denser than the rest is cut again until it fits', async () => {
    // 2,500 one-letter words, then 1,500 long ones: by characters the first cut still holds too many tokens.
    const text = `${Array.from({ length: 2500 }, () => 'a').join(' ')} ${words(1500, 'polyurethane')}`
    const vector = await new EmbedClient().embed(text)
    expect(vector[0]).toBeLessThanOrEqual(WINDOW)
    expect(vector[0]).toBeGreaterThan(WINDOW * 0.5)
    expect(seen.filter(s => s.status === 500).length).toBeGreaterThanOrEqual(2)
  })

  it('a server that does not say the numbers: the input is halved until it fits', async () => {
    wording = 'bare'
    const vector = await new EmbedClient().embed(words(3000))
    expect(vector[0]).toBeLessThanOrEqual(WINDOW)
    expect(vector[0]).toBeGreaterThan(WINDOW * 0.5)
  })

  it('an input the server refuses however short it is cut is an error that says so, after a bounded number of tries, and still no outage', async () => {
    wording = 'always'
    await expect(new EmbedClient().embed(words(3000))).rejects.toThrow(/too long for the embedding server/)
    expect(seen.length).toBeLessThanOrEqual(8)
    expect(embedOutage()).toBeNull()
  })

  it('an input that fits is sent once, whole, as before', async () => {
    const text = words(1500)
    await new EmbedClient().embed(text)
    expect(seen).toEqual([{ path: '/v1/embeddings', inputs: [text], status: 200 }])
  })

  it('a server that is down is still an outage: only a refusal for length is not', async () => {
    globalThis.fetch = (async () => { throw new TypeError('fetch failed') }) as typeof fetch
    await expect(new EmbedClient().embed(words(3000))).rejects.toThrow()
    expect(embedOutage()).not.toBeNull()
  })
})

// F330: the index has to be able to say what it left out, so the client tells its caller which inputs were cut.
describe('the caller is told which inputs were cut, and to how much (F330)', () => {
  it('one report per input that was cut, by its place in the request; none for an input sent whole', async () => {
    const cuts: { index: number; chars: number; kept: number }[] = []
    const long = words(2600)
    await new EmbedClient().embedBatch(['Epoxy resin needs a day to cure.', long], undefined, c => cuts.push(c))
    expect(cuts).toHaveLength(1)
    expect(cuts[0]).toMatchObject({ index: 1, chars: long.length })
    expect(cuts[0].kept).toBeGreaterThan(0)
    expect(cuts[0].kept).toBeLessThan(long.length)
    const sent = seen.filter(s => s.status === 200).at(-1)!.inputs[0]
    expect(cuts[0].kept).toBe(sent.length)
  })
})

/**
 * F330: a file with nothing to index was asked for as a request with no inputs. llama-server answers that 500,
 * `"prompt" must not be empty`; the client read it as a server that does not answer and the chat was told that
 * semantic search was off (2026-12-08 and 09, three times: `[index] Re-indexed engine\\daemon\\types.ts: 0 chunks`).
 */
describe('a request with no inputs', () => {
  it('is not sent: there is nothing to embed, and no outage is opened', async () => {
    expect(await new EmbedClient().embedBatch([])).toEqual([])
    expect(seen).toEqual([])
    expect(embedOutage()).toBeNull()
  })
})
