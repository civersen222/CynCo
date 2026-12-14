// engine/llama/serverKey.ts
// The key CynCo's own llama-server takes requests with (F328). Without one it answers any page open in a browser on
// this PC: llama-server grants every origin, so a page could spend the model, read /props and /slots, and save,
// restore or erase the conversation's slot. A page cannot know a key that was minted for this start.
//
// The process manager mints one per server start and passes it as `--api-key`; whoever sends that server a request
// adds `keyHeaders`. It is held in memory only: nothing writes it to disk or to a log, and it ends with its server.
import { randomBytes } from 'crypto'

/**
 * A new key: 256 random bits, then a fixed end. b9529 and the brain build write a key's last four characters to their
 * log at start (`api_keys: ****ynco`), and the fixed end is what they get. No comma: llama-server splits on one.
 */
export function mintServerKey(): string {
  return `${randomBytes(32).toString('hex')}-cynco`
}

/** The header that carries `key`, the one place it is written; none without a key. */
export function keyHeaders(key: string | null | undefined): Record<string, string> {
  return key ? { Authorization: `Bearer ${key}` } : {}
}

/**
 * Takes the variables llama-server reads keys from out of a server's environment, which is a copy of the engine's. A
 * key from the environment is added to the one on the command line and not replaced by it, whatever the server's own
 * warning says: with both set, both opened b9529, b12973 and b13267 (asked on 2026-12-14). Windows names variables
 * without regard to case.
 */
export function dropInheritedKeys(env: Record<string, string | undefined>): void {
  for (const name of Object.keys(env)) {
    if (/^LLAMA_(API_KEY|ARG_API_KEY_FILE)$/i.test(name)) delete env[name]
  }
}
