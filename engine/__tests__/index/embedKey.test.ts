/**
 * F330: CynCo's own embedding server asks for a key.
 *
 * It listens on 127.0.0.1, and a web page open in a browser on this PC is inside that: on 2026-12-14 the live server
 * answered `Origin: https://example.com` with that origin allowed on /props, /slots and the embeddings route, its
 * preflight granted. The launcher (`scripts/run-embed-server.cmd`) mints a key once into the logon user's state
 * folder and hands it to the server by file; every engine of that user reads the same file and sends it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { EmbedClient, embedOutage, embedOutageNotice, resetEmbedWarning } from '../../index/embedClient.js'
import { embedKeyFile } from '../../paths.js'

const realFetch = globalThis.fetch
const KEY = 'a'.repeat(64)
let dir: string, keyFile: string
let sent: { url: string; authorization: string | null }[]
/** The key the stand-in server was started with; null: started without one, so it ignores what it is sent. */
let serverKey: string | null

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cynco-embed-key-'))
  keyFile = join(dir, 'embed-server.key')
  sent = []
  serverKey = KEY
  process.env.LOCALCODE_EMBED_API = 'openai'
  delete process.env.LOCALCODE_EMBED_BASE_URL
  resetEmbedWarning()
  globalThis.fetch = (async (input: any, init?: any) => {
    const authorization = new Headers(init?.headers).get('authorization')
    sent.push({ url: String(input), authorization })
    if (serverKey !== null && authorization !== `Bearer ${serverKey}`) {
      return new Response(JSON.stringify({ error: { message: 'Invalid API Key', type: 'authentication_error', code: 401 } }), { status: 401 })
    }
    return new Response(JSON.stringify({ data: [{ index: 0, embedding: [1, 2] }] }), { status: 200 })
  }) as typeof fetch
})
afterEach(() => {
  globalThis.fetch = realFetch
  delete process.env.LOCALCODE_EMBED_API
  resetEmbedWarning()
  rmSync(dir, { recursive: true, force: true })
})

describe('the key of CynCo\'s own embedding server', () => {
  it('is in the logon user\'s own state folder, whatever CYNCO_HOME says: the server belongs to the user, not to one engine', () => {
    const before = process.env.CYNCO_HOME
    process.env.CYNCO_HOME = dir
    try { expect(embedKeyFile()).toBe(join(homedir(), '.cynco', 'embed-server.key')) } finally {
      if (before === undefined) delete process.env.CYNCO_HOME; else process.env.CYNCO_HOME = before
    }
  })

  it('is sent with the request, read without the line end the launcher wrote', async () => {
    writeFileSync(keyFile, `${KEY}\n`)
    expect(await new EmbedClient('http://127.0.0.1:9165', undefined, { keyFile }).embed('resin')).toEqual([1, 2])
    expect(sent.map(s => s.authorization)).toEqual([`Bearer ${KEY}`])
  })

  it('is read for each request, so a server started again with another key needs no engine restart', async () => {
    const client = new EmbedClient('http://127.0.0.1:9165', undefined, { keyFile })
    serverKey = null
    expect(await client.embed('resin')).toEqual([1, 2]) // no key file yet, and a server started without one
    serverKey = KEY
    writeFileSync(keyFile, KEY)
    expect(await client.embed('resin')).toEqual([1, 2])
    expect(sent.map(s => s.authorization)).toEqual([null, `Bearer ${KEY}`])
  })

  it('goes to a server on this PC only: an embedding server on another machine is never sent it', async () => {
    writeFileSync(keyFile, KEY)
    serverKey = null
    await new EmbedClient('http://192.168.0.47:11434', undefined, { keyFile }).embed('resin')
    await new EmbedClient('http://127.0.0.1.example.com:9165', undefined, { keyFile }).embed('resin')
    expect(sent.map(s => s.authorization)).toEqual([null, null])
  })

  it.each([['another key than the server was started with', 'b'.repeat(64)], ['no key file at all', null]])('refused with %s, the notice says that the key is the reason and what puts it right, not that the server does not answer', async (_, key) => {
    if (key !== null) writeFileSync(keyFile, key)
    await expect(new EmbedClient('http://127.0.0.1:9165', undefined, { keyFile }).embed('resin')).rejects.toThrow(/401/)
    const notice = embedOutageNotice(embedOutage()!)
    expect(notice).toBe('Semantic search is off: the embedding server at http://127.0.0.1:9165 refused CynCo: the key it was started with is not the one in .cynco\\embed-server.key. Search uses keywords until it is back. To start it again on this PC: scripts\\cynco-services.ps1 stop embed, then scripts\\cynco-services.ps1 start embed')
    expect(notice).not.toContain('b'.repeat(64))
  })
})
