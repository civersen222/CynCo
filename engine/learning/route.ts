/**
 * From an approved candidate to a routed call (the owner's brief of 2026-12-20, section 9, "Keep promotion, deployment
 * and usage separate", and Appendix A): the one place the candidate registry (`candidates.ts`) meets the switcher of
 * per-request adapters (`engine/llama`, `docs/decisions/2026-12-20-per-request-lora.md`).
 *
 *   - Residency: after the model server is started and its adapters are checked (`ProcessManager.verifyAdapters`),
 *     `adoptResident` holds the registry to what the server holds: the most recently approved version of a specialist
 *     whose key the server holds with the approved SHA-256 becomes resident (the owner's approval and the server's check
 *     are the two things it takes; the owner's own `adapters.yaml` beside the model is how the file gets there), and a
 *     resident version whose key now names another file is set back to waiting. Nothing else becomes resident. With
 *     learning off the engine does none of it (`adoptOnCheck`).
 *   - Routing: `routeFor(operation)` names the adapter of the specialist's active version, with the approved file's
 *     SHA-256, when there is one and it is resident, and says why not otherwise. The caller asks the provider for that
 *     adapter's request field (`Provider.loraFor(key, sha256)`), which answers only for an adapter the current server
 *     generation was checked to hold as that exact file; without it the request is neutral, as every request is today. Only with learning on (`LOCALCODE_LEARNING` not off): the
 *     owner's "disable learning" stops routing at once, whatever the registry holds.
 */
import { Candidates } from './candidates.js'
import { learningMode } from './episodes.js'

/** Which specialist an operation may be routed to. The operations of the brief's catalog join here one at a time. */
export const OPERATION_SPECIALIST: Record<string, string> = { compaction: 'compactor' }

export type VerifiedAdapters = { generation: string; baseId: string; adapters: Array<{ key: string; sha256: string }> }

/**
 * Holds the registry to what the model server was just checked to hold, at every start.
 *
 *   - A resident version whose key the server now holds with ANOTHER file is set back to waiting (`pending-reload`):
 *     the owner approved one file, and a different one under the same key in adapters.yaml is not it. The approval
 *     stands and nothing is lost: at a start that holds the approved file again it is resident again (and active again
 *     only if the owner had not disabled its specialist meanwhile). A mistyped file name, or another model whose own
 *     adapters.yaml uses the same key, therefore costs a restart, not the version. The request itself is the hard
 *     line: `Provider.loraFor(key, sha256)` never names a file that is not the approved one, whatever this record says.
 *   - Of the versions the owner approved that are waiting, the most recently approved one of each specialist becomes
 *     resident when the server holds its key with the approved SHA-256; an older approved one waits and says so, and
 *     none displaces a resident version that was approved after it.
 * Nothing else becomes resident: a version nobody approved, a key the server does not hold, a file that is not the
 * approved one.
 */
export function adoptResident(home: string, v: VerifiedAdapters, o: { now: number }): { resident: string[]; skipped: Array<{ key: string; why: string }>; mismatched: string[] } {
  const c = new Candidates(home)
  const resident: string[] = []
  const skipped: Array<{ key: string; why: string }> = []
  const mismatched: string[] = []
  const heldSha = new Map(v.adapters.map(a => [a.key, a.sha256]))
  for (const version of Object.values(c.read().versions)) {
    if (version.state !== 'resident') continue
    const held = heldSha.get(version.key)
    if (held === undefined || held === version.sha256) continue
    const r = c.move(version.key, 'pending-reload', { now: o.now, expect: c.read().revision, by: 'server', why: `the model server holds another file under this key (${v.generation}); it serves again at a start that holds the approved file` })
    if (typeof r === 'string') skipped.push({ key: version.key, why: r })
    else mismatched.push(version.key)
  }
  const approvedAt = (x: { history: Array<{ to: string; at: number }> }) => Math.max(...x.history.filter(h => h.to === 'approved').map(h => h.at), 0)
  const waiting = Object.values(c.read().versions)
    .filter(x => (x.state === 'approved' || x.state === 'pending-reload') && !mismatched.includes(x.key))
    .sort((a, b) => approvedAt(b) - approvedAt(a))
  const taken = new Set<string>()
  for (const version of waiting) {
    const held = heldSha.get(version.key)
    if (held === undefined) { skipped.push({ key: version.key, why: 'the server does not hold it (is it in adapters.yaml?)' }); continue }
    if (held !== version.sha256) { skipped.push({ key: version.key, why: 'the file the server holds is not the approved one' }); continue }
    if (taken.has(version.specialist)) { skipped.push({ key: version.key, why: `a version of ${version.specialist} approved later was taken` }); continue }
    const now = c.read()
    const newer = Object.values(now.versions).find(x => x.specialist === version.specialist && x.state === 'resident' && approvedAt(x) > approvedAt(version))
    if (newer) { skipped.push({ key: version.key, why: `${newer.key}, approved later, is resident` }); continue }
    // A version coming back from a file mismatch returns to use only if it is still its specialist's active version:
    // a specialist the owner disabled meanwhile stays neutral.
    const cameBack = version.state === 'pending-reload' && version.history.at(-1)?.from === 'resident'
    const activeKey = Object.prototype.hasOwnProperty.call(now.active, version.specialist) ? now.active[version.specialist].key : null
    if (version.state === 'approved') {
      const loaded = c.move(version.key, 'pending-reload', { now: o.now, expect: c.read().revision, by: 'server', why: `the model server loaded the approved file (${v.generation})` })
      if (typeof loaded === 'string') { skipped.push({ key: version.key, why: loaded }); continue }
    }
    const r = c.markResident(version.key, { now: o.now, expect: c.read().revision, generation: v.generation, activate: !cameBack || activeKey === version.key })
    if (typeof r === 'string') { skipped.push({ key: version.key, why: r }); continue }
    resident.push(version.key)
    taken.add(version.specialist)
  }
  return { resident, skipped, mismatched }
}

/**
 * What the engine does with each check of the server's adapters (`ProcessManager.onAdaptersVerified`): with learning
 * off, nothing, and null (off reads no record and writes none); otherwise `adoptResident`.
 */
export function adoptOnCheck(home: string, v: VerifiedAdapters, o: { now: number; env?: Record<string, string | undefined> }): ReturnType<typeof adoptResident> | null {
  if (learningMode(o.env ?? process.env) === 'off') return null
  return adoptResident(home, v, { now: o.now })
}

/** The adapter an operation's request should name, or null and why the request stays neutral. */
export function routeFor(operation: string, o: { home: string; env?: Record<string, string | undefined> }): { adapter: string | null; sha256: string | null; why: string | null } {
  const none = (why: string | null) => ({ adapter: null, sha256: null, why })
  if (learningMode(o.env ?? process.env) === 'off') return none(null)
  const has = <T>(m: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : undefined)
  const specialist = has(OPERATION_SPECIALIST, operation)
  if (!specialist) return none(null)
  let registry
  try { registry = new Candidates(o.home).read() } catch { return none('the candidate registry cannot be read') }
  const key = has(registry.active, specialist)?.key ?? null
  if (!key) return none(null)
  const version = has(registry.versions, key)
  if (!version || version.state !== 'resident') return none(`${key} is ${version?.state ?? 'unknown'}, not resident`)
  // The approved file's hash goes with the key: the server names the adapter only while it holds that exact file.
  return { adapter: key, sha256: version.sha256, why: null }
}
