// engine/llama/serverKey.ts
// The key CynCo's own llama-server takes requests with (F328). Without one it answers any page open in a browser on
// this PC: llama-server grants every origin, so a page could spend the model, read /props and /slots, and save,
// restore or erase the conversation's slot. A page cannot know a key that was minted for this start.
//
// The process manager mints one per server start and hands it over as `LLAMA_API_KEY` in that server's environment;
// whoever sends the server a request adds `keyHeaders`. It is never an argument: a command line is in every process
// listing, and CynCo and the sessions that work on it read, print and keep those. It is held in memory only: nothing
// writes it to disk or to a log, and it ends with its server.
import { randomBytes } from 'crypto'

/**
 * A new key: 256 random bits, then a fixed end. llama-server writes a key's last four characters to its log at start
 * (`api_keys: ****ynco`; b12973 and b13267 only at verbosity 4, which a qualification run sets), and the fixed end is
 * what it gets. No comma: llama-server splits on one.
 */
export function mintServerKey(): string {
  return `${randomBytes(32).toString('hex')}-cynco`
}

/** The header that carries `key`, the one place it is written; none without a key. */
export function keyHeaders(key: string | null | undefined): Record<string, string> {
  return key ? { Authorization: `Bearer ${key}` } : {}
}

/**
 * Takes the variables llama-server reads keys from out of a server's environment, which is a copy of the engine's, so
 * that the key put there next is the only one: every key it is given opens it, a key file's too. Windows names variables
 * without regard to case, so one left under another spelling could stand in for the new one.
 */
export function dropInheritedKeys(env: Record<string, string | undefined>): void {
  for (const name of Object.keys(env)) {
    if (/^LLAMA_(API_KEY|ARG_API_KEY_FILE)$/i.test(name)) delete env[name]
  }
}

/**
 * Whether the server at `baseUrl` answers a request that carries no key: the sentence that says so, or null when it
 * refuses (or does not answer, which other checks name). A build that dropped an option would not start with it; one
 * that stops reading a variable starts as ever, answers everyone, and answers CynCo's own requests too, so nothing else
 * would show it. Asked once at each start, and by the qualification script, which fails on it.
 */
export async function answersWithoutKey(baseUrl: string): Promise<string | null> {
  try {
    const resp = await fetch(`${baseUrl}/props`, { signal: AbortSignal.timeout(5000) })
    await resp.arrayBuffer() // read to its end, so that the connection is free again
    if (!resp.ok) return null
  } catch {
    return null
  }
  return 'the model server answers requests without its key, so any web page open on this PC can use it: this build does not read LLAMA_API_KEY (F328)'
}
