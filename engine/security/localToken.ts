/**
 * Local capability tokens for the bridge and the dashboard.
 *
 * Both servers bind loopback, and loopback was treated as the whole defence.
 * It is not. A browser is already inside loopback: a page load could open a
 * WebSocket to the bridge, displace the TUI, and send a UserMessageCommand to
 * an agent that has Bash; and it could POST to the dashboard's /config/* routes
 * whether or not it could read the reply. Neither needed a network hop.
 *
 * So the servers ask for a secret this process minted. Shape follows
 * Millwright's ApiKey { name, team, key_hash, scopes }: ONE record type with a
 * scope vector, not one type per capability. What a holder may do is data on the
 * record, so adding a capability does not add a branch to every call site.
 *
 * The secrets are stored, not hashed. Hashing protects a server operator from
 * seeing user credentials; here the engine both mints and verifies, and the TUI
 * needs the cleartext to send. A hash would only mean keeping the cleartext
 * somewhere else as well.
 */

import { randomBytes, timingSafeEqual } from 'crypto'
import { mkdirSync, readFileSync, writeFileSync, chmodSync, renameSync, readdirSync, unlinkSync, statSync } from 'fs'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { cyncoHome } from '../paths.js'

export const TOKEN_FILENAME = 'tokens.json'

/**
 * - `bridge`      drive the agent over the WS bridge. This is Bash. Only the TUI.
 * - `inference`   read governance/session/thinking data and the event stream.
 * - `management`  mutate engine and governance config.
 */
export type TokenScope = 'bridge' | 'inference' | 'management'

export type LocalToken = {
  name: string
  scopes: TokenScope[]
  secret: string
  /** A paired device (phone): what the owner called it when pairing. */
  label?: string
  /** A paired device: when it was paired, ISO 8601. */
  createdAt?: string
  /**
   * A paired device: when a request last arrived with its secret, ISO 8601.
   * Exact in memory; written to the file at most once per `LAST_SEEN_PERSIST_MS`.
   * Absent on a record paired before 2026-11-11, which counts from `createdAt`.
   */
  lastSeenAt?: string
  /**
   * A paired device: the page address (`scheme://host[:port]`) its browser last
   * opened a socket from. The device token lives in that browser per origin, so
   * this is the address that opens the dashboard for it and not the pairing
   * screen; kept here so a restarted engine still knows it (the wait push links
   * its notification to it).
   */
  origin?: string
}

/** `origin` when it is exactly a page address — http(s), no credentials, no path or query — else null. */
function pageAddress(origin: unknown): string | null {
  if (typeof origin !== 'string' || origin.length === 0 || origin.length > 300) return null
  let u: URL
  try { u = new URL(origin) } catch { return null }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password) return null
  return u.origin === origin ? origin : null
}

/**
 * Every paired device's record is named `device-<8 hex>`. The prefix is the
 * whole of the distinction: a device holds the same `inference` scope as the
 * dashboard page, and is told apart only so that it can be listed and revoked
 * one at a time. The three minted records keep their fixed names.
 */
export const DEVICE_PREFIX = 'device-'
export const DEVICE_LABEL_MAX = 40

/**
 * A paired device that no request has come from for this long is forgotten:
 * a phone that was replaced, a browser profile nobody opens any more. Idle, not
 * absolute — the phone in daily use never meets it. A constant, not a variable:
 * re-pairing costs one six-digit code at the desk, and a second way to
 * configure how long a credential lives is one more thing to get wrong.
 */
export const DEVICE_IDLE_EXPIRY_MS = 30 * 24 * 60 * 60_000
/** How stale the file's copy of `lastSeenAt` may get before a request refreshes it. */
export const LAST_SEEN_PERSIST_MS = 60 * 60_000

/**
 * What the dashboard shows about a paired device — never its secret.
 * `lastSeenAt` is null for a record paired before it was recorded; `expiresAt`
 * is when the device will be forgotten if nothing arrives from it meanwhile.
 */
export type DeviceSummary = { name: string; label: string; createdAt: string | null; lastSeenAt: string | null; expiresAt: string | null }

type TokenFile = { version: 1; tokens: LocalToken[] }

const REQUIRED_SCOPES: TokenScope[] = ['bridge', 'inference', 'management']

/** When a device's idle clock started (ms): when it was last seen, else when it paired; null when the record says neither. */
function idleFrom(t: LocalToken): number | null {
  const at = Date.parse(t.lastSeenAt ?? t.createdAt ?? '')
  return Number.isFinite(at) ? at : null
}

function mint(): TokenFile {
  const secret = () => randomBytes(32).toString('hex')
  return {
    version: 1,
    tokens: [
      // The TUI, and nothing else. Held by a local process, never by a page.
      { name: 'tui', scopes: ['bridge'], secret: secret() },
      // Injected into the dashboard's own HTML at request time, so the page gets
      // it for free and a hostile page cannot read that response cross-origin.
      { name: 'dashboard', scopes: ['inference'], secret: secret() },
      // Printed once at startup and pasted by hand. A config mutation should
      // cost one deliberate action.
      { name: 'admin', scopes: ['inference', 'management'], secret: secret() },
    ],
  }
}

function isUsable(parsed: unknown): parsed is TokenFile {
  if (typeof parsed !== 'object' || parsed === null) return false
  const f = parsed as TokenFile
  if (f.version !== 1 || !Array.isArray(f.tokens)) return false
  const held = new Set(f.tokens.flatMap(t => t?.scopes ?? []))
  return f.tokens.every(t => typeof t?.secret === 'string' && t.secret.length > 0)
    && REQUIRED_SCOPES.every(s => held.has(s))
}

/**
 * Tighten the file to the current user.
 *
 * chmod 0600 is close to a no-op on Windows — it clears the read-only bit and
 * nothing more, so claiming the file is protected on the strength of it would be
 * a claim nobody measured. icacls is what actually removes inherited access, so
 * on win32 that is what runs. A failure is logged rather than swallowed: the
 * file still exists and the engine still starts, but nobody should believe it is
 * locked down when it is not.
 */
export function restrictToOwner(path: string): void {
  try {
    chmodSync(path, 0o600)
  } catch (e) {
    console.warn(`[tokens] chmod failed on ${path}: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (process.platform !== 'win32') return
  const user = process.env.USERNAME
  if (!user) {
    console.warn(`[tokens] USERNAME unset — cannot restrict ACLs on ${path}; it may be readable by other local accounts`)
    return
  }
  try {
    execFileSync('icacls', [path, '/inheritance:r', '/grant:r', `${user}:F`], { stdio: 'ignore' })
  } catch (e) {
    console.warn(`[tokens] icacls failed on ${path}: ${e instanceof Error ? e.message : String(e)} — the file may be readable by other local accounts`)
  }
}

/**
 * Keep the home folder to its owner. It holds the token file, the session
 * journals and the audit log, and on POSIX it is made by whichever code first
 * writes into it, under the process's umask: usually 0755, listable and
 * readable by every local account (the 2026-10-30 review's S8). Group and
 * other access is taken away; a folder that is already as tight or tighter is
 * left alone.
 *
 * Nothing is done on Windows, on purpose. The home is under the user's
 * profile, whose access list already keeps other accounts out, and replacing
 * the inherited list on a folder that holds the models, the binaries and the
 * scheduled tasks' state (`icacls /inheritance:r`, as `restrictToOwner` does
 * for the one token file) is an untested way to lock something out of it.
 *
 * Never throws: a home that cannot be tightened is said in the log and the
 * engine starts.
 */
export function restrictHomeToOwner(dir: string, platform: NodeJS.Platform = process.platform): 'tightened' | 'left' | 'windows-profile' | 'failed' {
  if (platform === 'win32') return 'windows-profile'
  try {
    if ((statSync(dir).mode & 0o077) === 0) return 'left'
    chmodSync(dir, 0o700)
    return 'tightened'
  } catch (e) {
    console.warn(`[tokens] could not restrict ${dir} to its owner: ${e instanceof Error ? e.message : String(e)}; it may be readable by other local accounts`)
    return 'failed'
  }
}

export class TokenSet {
  /**
   * `path` is where the set was read from, and where `addDevice`/`revokeDevice`
   * write it back. A set built without one (tests that never pair) can still
   * verify; it just cannot persist, and says so.
   */
  constructor(private readonly file: TokenFile, private readonly path: string | null = null) {
    for (const t of file.tokens) {
      const at = Date.parse(t.lastSeenAt ?? '')
      if (t.name.startsWith(DEVICE_PREFIX) && Number.isFinite(at)) this.seenWritten.set(t.name, at)
    }
  }

  /** Per device, the `lastSeenAt` (ms) the file holds as far as this process knows — what throttles `touchDevice`'s writes. */
  private readonly seenWritten = new Map<string, number>()

  /** The secret to present for `scope`, or null if nothing holds it. */
  tokenFor(scope: TokenScope): string | null {
    return this.file.tokens.find(t => t.scopes.includes(scope))?.secret ?? null
  }

  /**
   * Does `presented` belong to a holder of `scope`?
   *
   * Compared byte-for-byte in constant time against every holder of the scope.
   * Unequal lengths short-circuit — the length of a fixed 64-char hex secret is
   * not the part worth hiding, and timingSafeEqual throws on a length mismatch.
   */
  verify(presented: string | null | undefined, scope: TokenScope): boolean {
    return this.match(presented, t => t.scopes.includes(scope))
  }

  /**
   * Is `presented` a secret this process minted, whatever its scopes?
   *
   * Lets a caller separate "I do not know you" from "I know you and you may not
   * do this" — 401 from 403. Says nothing about authorization on its own.
   */
  isKnown(presented: string | null | undefined): boolean {
    return this.match(presented, () => true)
  }

  private match(presented: string | null | undefined, eligible: (t: LocalToken) => boolean): boolean {
    return this.holderMatching(presented, eligible) !== null
  }

  /**
   * The record `presented` is the secret of, or null. Same constant-time walk
   * as `verify`; this is what lets the dashboard know WHICH device opened a
   * socket, so revoking that device can close it.
   */
  holderOf(presented: string | null | undefined): LocalToken | null {
    return this.holderMatching(presented, () => true)
  }

  private holderMatching(presented: string | null | undefined, eligible: (t: LocalToken) => boolean): LocalToken | null {
    if (!presented) return null
    const given = Buffer.from(presented, 'utf-8')
    let hit: LocalToken | null = null
    for (const t of this.file.tokens) {
      if (!eligible(t)) continue
      const expected = Buffer.from(t.secret, 'utf-8')
      if (expected.length !== given.length) continue
      // No early return: keep comparing so the work does not depend on which
      // holder matched.
      if (timingSafeEqual(expected, given)) hit = t
    }
    return hit
  }

  // ── Paired devices ────────────────────────────────────────────────

  /** Every paired device, oldest first, without secrets. */
  devices(): DeviceSummary[] {
    return this.file.tokens
      .filter(t => t.name.startsWith(DEVICE_PREFIX))
      .map(t => {
        const from = idleFrom(t)
        return {
          name: t.name,
          label: t.label ?? '',
          createdAt: t.createdAt ?? null,
          lastSeenAt: t.lastSeenAt ?? null,
          expiresAt: from === null ? null : new Date(from + DEVICE_IDLE_EXPIRY_MS).toISOString(),
        }
      })
  }

  /**
   * A request arrived with this device's secret. Memory is exact; the file is
   * refreshed only when its copy is more than `LAST_SEEN_PERSIST_MS` old, so a
   * read route does not become a write (and an `icacls` spawn) per request.
   * Never throws: the request this rode on is not a write, and a stale
   * `lastSeenAt` on disk only makes a device expire a little early after a
   * restart.
   */
  touchDevice(name: string, now: Date = new Date()): void {
    if (!name.startsWith(DEVICE_PREFIX)) return
    const record = this.file.tokens.find(t => t.name === name)
    if (!record) return
    record.lastSeenAt = now.toISOString()
    if (now.getTime() - (this.seenWritten.get(name) ?? 0) < LAST_SEEN_PERSIST_MS) return
    // Remembered before the write: a file that cannot be written is retried in an hour, not on every request.
    this.seenWritten.set(name, now.getTime())
    try {
      this.persistDeviceFacts()
    } catch (e) {
      console.warn(`[tokens] last-seen for ${name} could not be written: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /**
   * The page address this device's browser opened a socket from. Written when
   * it is new for the device (a first socket, or a move to another address such
   * as the https name) and not otherwise. True when it changed. Never throws,
   * for the reason `touchDevice` does not: it rides a socket opening.
   */
  setDeviceOrigin(name: string, origin: string): boolean {
    if (!name.startsWith(DEVICE_PREFIX)) return false
    const record = this.file.tokens.find(t => t.name === name)
    const clean = pageAddress(origin)
    if (!record || clean === null || record.origin === clean) return false
    record.origin = clean
    try {
      this.persistDeviceFacts()
    } catch (e) {
      console.warn(`[tokens] page address for ${name} could not be written: ${e instanceof Error ? e.message : String(e)}`)
    }
    return true
  }

  /**
   * Where the phone opens the dashboard: the page address of the device seen
   * most recently, or null when no device has opened a socket from a page yet.
   * A value that is not a page address (a file edited by hand) is not returned.
   */
  lastDeviceOrigin(): string | null {
    let best: { at: number; origin: string } | null = null
    for (const t of this.file.tokens) {
      if (!t.name.startsWith(DEVICE_PREFIX)) continue
      const origin = pageAddress(t.origin)
      if (origin === null) continue
      const at = idleFrom(t) ?? 0
      if (best === null || at > best.at) best = { at, origin }
    }
    return best?.origin ?? null
  }

  /**
   * Forget every device idle for `DEVICE_IDLE_EXPIRY_MS` and return their
   * names (the dashboard closes their sockets). Memory first, as in
   * `revokeDevice`. A write that fails is logged, not thrown: the device is
   * refused from now on either way, and if it returns with the next engine
   * start, the first check expires it again — its `lastSeenAt` is as old.
   */
  expireIdleDevices(now: Date = new Date()): string[] {
    const gone = this.file.tokens
      .filter(t => t.name.startsWith(DEVICE_PREFIX))
      .filter(t => { const from = idleFrom(t); return from !== null && now.getTime() - from >= DEVICE_IDLE_EXPIRY_MS })
      .map(t => t.name)
    if (gone.length === 0) return gone
    this.file.tokens = this.file.tokens.filter(t => !gone.includes(t.name))
    try {
      this.persist(this.file.tokens)
    } catch (e) {
      console.error(`[tokens] ${gone.join(', ')} expired in memory, but the token file could not be rewritten: ${e instanceof Error ? e.message : String(e)}`)
    }
    return gone
  }

  /**
   * Forget every device at once — a lost phone when the owner is not sure
   * which record it was, or a clean slate. Returns the names that went. Memory
   * first; a failed write is thrown to the caller to say, as in `revokeDevice`.
   */
  revokeAllDevices(): string[] {
    const gone = this.file.tokens.filter(t => t.name.startsWith(DEVICE_PREFIX)).map(t => t.name)
    if (gone.length === 0) return gone
    this.file.tokens = this.file.tokens.filter(t => !t.name.startsWith(DEVICE_PREFIX))
    this.persist(this.file.tokens)
    return gone
  }

  /**
   * Mint an `inference`-scoped record for a device that just paired, write the
   * file, and return the record (the caller hands the secret to that device
   * once). `inference` and nothing more: a phone drives the agent through the
   * same allowlisted frames as the dashboard page and never changes config.
   */
  addDevice(label: string, now: Date = new Date()): LocalToken {
    const clean = label.replace(/[^\x20-\x7e]/g, '').trim().slice(0, DEVICE_LABEL_MAX) || 'phone'
    let name = ''
    do { name = DEVICE_PREFIX + randomBytes(4).toString('hex') } while (this.file.tokens.some(t => t.name === name))
    const record: LocalToken = {
      name,
      scopes: ['inference'],
      secret: randomBytes(32).toString('hex'),
      label: clean,
      createdAt: now.toISOString(),
      // Pairing is itself a request from the device.
      lastSeenAt: now.toISOString(),
    }
    // Written first, remembered second: a write that fails leaves no phantom
    // device in memory (counted, listed, and flushed to disk by a later write
    // with a secret nobody holds).
    const next = [...this.file.tokens, record]
    this.persist(next)
    this.file.tokens = next
    this.seenWritten.set(name, now.getTime())
    return record
  }

  /**
   * Forget a device. True when a record went; false when no device of that name
   * exists (the three minted records cannot be revoked here — they are not
   * devices, and removing one would strand the TUI or the page).
   */
  revokeDevice(name: string): boolean {
    if (!name.startsWith(DEVICE_PREFIX)) return false
    const before = this.file.tokens.length
    // Memory first — the device is refused from this instant whatever the
    // file does — then the write, whose failure is thrown to the caller to say.
    this.file.tokens = this.file.tokens.filter(t => t.name !== name)
    if (this.file.tokens.length === before) return false
    this.persist(this.file.tokens)
    return true
  }

  /**
   * Write the whole file: to a sibling temp file, then rename over the
   * original, so the TUI — which reads this file at connect time — and a child
   * engine never see a half-written set. Owner-only permissions are re-applied
   * because the renamed file is a new file.
   */
  private persist(tokens: LocalToken[]): void {
    if (this.path === null) {
      console.warn('[tokens] token set has no file path — a device change was not persisted')
      return
    }
    this.writeFile({ version: 1, tokens })
  }

  /**
   * Refresh what the file says each device was last seen doing — `lastSeenAt`
   * and `origin` — and nothing else. The file is read again first and only
   * records it already holds are changed, by name: this write happens on a
   * read path, and writing this process's whole list back would drop a device
   * another process (a second engine on the same home) paired since this one
   * loaded the file. Pairing and revoking still write the list this process
   * holds — they are the owner acting, here.
   */
  private persistDeviceFacts(): void {
    if (this.path === null) return
    const onDisk: unknown = JSON.parse(readFileSync(this.path, 'utf-8'))
    if (!isUsable(onDisk)) throw new Error('the token file on disk is not one the engine could load')
    const mine = new Map(this.file.tokens.filter(t => t.name.startsWith(DEVICE_PREFIX)).map(t => [t.name, t]))
    for (const t of onDisk.tokens) {
      const m = mine.get(t.name)
      if (!m || t.secret !== m.secret) continue
      if (m.lastSeenAt) t.lastSeenAt = m.lastSeenAt
      if (m.origin) t.origin = m.origin
    }
    this.writeFile(onDisk)
  }

  private writeFile(next: TokenFile): void {
    if (this.path === null) return
    if (!isUsable(next)) throw new Error('refusing to write a token file the engine could not load again')
    // Restricted BEFORE the rename: the ACL travels with the file, so a crash
    // between write and rename leaves a straggler that is already owner-only
    // (and `loadOrCreateTokens` sweeps stragglers).
    const tmp = `${this.path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf-8', mode: 0o600 })
    restrictToOwner(tmp)
    renameSync(tmp, this.path)
  }
}

/**
 * Read `<dir>/tokens.json`, or mint and persist it.
 *
 * A file that cannot be parsed, or that predates a scope we now need, is
 * replaced. Rotating secrets locks out a TUI that is already running, but the
 * alternative is refusing to start, and a bad token file must not be the thing
 * that stops the engine coming up.
 */
/** A `tokens.json.<pid>.tmp` left by a crash between write and rename holds every secret; remove it. */
function sweepStragglers(base: string): void {
  let names: string[]
  try { names = readdirSync(base) } catch (e) {
    console.warn(`[tokens] could not list ${base}: ${e instanceof Error ? e.message : String(e)}`)
    return
  }
  for (const n of names) {
    if (!n.startsWith(TOKEN_FILENAME + '.') || !n.endsWith('.tmp')) continue
    try { unlinkSync(join(base, n)); console.warn(`[tokens] removed straggler ${n}`) } catch (e) {
      console.warn(`[tokens] could not remove straggler ${n}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
}

export function loadOrCreateTokens(dir?: string): TokenSet {
  const base = dir ?? cyncoHome()
  mkdirSync(base, { recursive: true, mode: 0o700 })
  restrictHomeToOwner(base)
  const path = join(base, TOKEN_FILENAME)
  sweepStragglers(base)

  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8'))
    if (isUsable(parsed)) return new TokenSet(parsed, path)
  } catch (e) {
    // ENOENT on a first run is the ordinary path and says nothing. Anything else
    // means a token file exists and could not be read, and minting over it will
    // lock out every client already holding the old secret — that must be said
    // out loud rather than swallowed.
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.warn(`[tokens] ${path} unreadable (${e instanceof Error ? e.message : String(e)}) — minting a replacement; running clients must reconnect`)
    }
  }

  const file = mint()
  writeFileSync(path, JSON.stringify(file, null, 2) + '\n', { encoding: 'utf-8', mode: 0o600 })
  restrictToOwner(path)
  return new TokenSet(file, path)
}
