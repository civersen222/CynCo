// engine/llama/serverKey.ts
// The key CynCo's own llama-server takes requests with (F328). Without one it answers any page open in a browser on
// this PC: llama-server grants every origin, so a page could spend the model, read /props and /slots, and save,
// restore or erase the conversation's slot. A page cannot know a key that was minted for this start.
//
// The process manager mints one per server start and hands it over as `LLAMA_API_KEY` in that server's environment;
// whoever sends the server a request adds `keyHeaders`. It is never an argument: a command line is in every process
// listing, and CynCo and the sessions that work on it read, print and keep those. It is held in memory only: nothing
// writes it to disk or to a log, and it ends with its server.
//
// The owner's own apps are answered by the same server while CynCo holds their port, and they cannot know a key of one
// start. They have a standing one (`appsKey`), in a file they read; CynCo's own requests never use it.
import { randomBytes } from 'crypto'
import { readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { cyncoHome } from '../paths.js'
import { restrictToOwner } from '../security/localToken.js'

/**
 * A new key: 256 random bits, then a fixed end. llama-server writes a key's last four characters to its log at start
 * (`api_keys: ****ynco`; b12973 and b13267 only at verbosity 4, which a qualification run sets), and the fixed end is
 * what it gets. No comma: llama-server splits on one.
 */
export function mintServerKey(): string {
  return `${randomBytes(32).toString('hex')}-cynco`
}

/**
 * The standing key of the owner's apps, beside their registry (`apps.json`) in the CynCo home: the key and nothing else.
 * A file of its own and not a record of `tokens.json`, which holds the keys to the terminal app and the dashboard, and
 * is deleted to replace those: an app should neither read them nor be cut off with them.
 */
export const APPS_KEY_FILENAME = 'apps-model.key'

/**
 * That key, made the first time it is asked for. To replace it: delete the file; the next server start makes another,
 * and the old one opens nothing from then on. A file that holds anything but a key made here is said by its path, never
 * by what it holds, and is neither used nor written over: one weak or doubled key would open the server to whoever
 * guesses it. Null then, and when no file can be made: the server starts with its own key alone and the apps are refused.
 */
export function appsKey(dir: string = cyncoHome()): string | null {
  const file = join(dir, APPS_KEY_FILENAME)
  const refused = (why: string): null => {
    console.log(`[llama-cpp] the owner's apps get no key to the model server: ${file} ${why}`)
    return null
  }
  const read = (): string | null => {
    const held = readFileSync(file, 'utf-8').trim()
    return /^[0-9a-f]{64}-cynco$/.test(held) ? held : refused('does not hold a key CynCo made; delete it, and the next start makes one')
  }
  try { return read() } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return refused(`could not be read (${(e as NodeJS.ErrnoException).code ?? 'unknown error'})`)
  }
  try {
    const key = mintServerKey()
    writeFileSync(file, key, { encoding: 'utf-8', mode: 0o600, flag: 'wx' }) // never over another engine's, made meanwhile
    restrictToOwner(file)
    console.log(`[llama-cpp] made the key the owner's apps send the model server: ${file}`)
    return key
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code !== 'EEXIST') return refused(`could not be made (${code ?? 'unknown error'})`)
    try { return read() } catch { return refused('could not be read') }
  }
}

/**
 * The apps' key as it stands in its file, or null: no file, one that cannot be read, or one that holds anything but
 * a key CynCo made. Unlike `appsKey` it never makes one and says nothing: it is asked for a request that has not
 * shown who sent it yet (`POST /api/models/load`, F332), and a request must not be what creates a credential.
 */
export function heldAppsKey(dir: string = cyncoHome()): string | null {
  try {
    const held = readFileSync(join(dir, APPS_KEY_FILENAME), 'utf-8').trim()
    return /^[0-9a-f]{64}-cynco$/.test(held) ? held : null
  } catch {
    return null // no file, or not readable: no key
  }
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
