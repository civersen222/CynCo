/**
 * From an approved candidate to a routed call (the owner's brief of 2026-12-20, section 9, "Keep promotion, deployment
 * and usage separate", and Appendix A): the one place the candidate registry (`candidates.ts`) meets the switcher of
 * per-request adapters (`engine/llama`, `docs/decisions/2026-12-20-per-request-lora.md`).
 *
 *   - Residency: after the model server is started and its adapters are checked (`ProcessManager.verifyAdapters`),
 *     `adoptResident` makes resident every version the owner approved (`approved`, or `pending-reload`) whose key is
 *     one the server holds with the same SHA-256: the owner's approval and the server's check are the two things it
 *     takes, and the owner's own `adapters.yaml` beside the model is how the file gets there. Nothing else becomes
 *     resident: a file that changed, a version not approved, a key the server does not hold.
 *   - Routing: `routeFor(operation)` names the adapter of the specialist's active version when there is one and it is
 *     resident, and says why not otherwise. The caller asks the provider for that adapter's request field
 *     (`Provider.loraFor`), which answers only for an adapter the current server generation was checked to hold; without
 *     it the request is neutral, as every request is today. Only with learning on (`LOCALCODE_LEARNING` not off): the
 *     owner's "disable learning" stops routing at once, whatever the registry holds.
 */
import { Candidates } from './candidates.js'
import { learningMode } from './episodes.js'

/** Which specialist an operation may be routed to. The operations of the brief's catalog join here one at a time. */
export const OPERATION_SPECIALIST: Record<string, string> = { compaction: 'compactor' }

export type VerifiedAdapters = { generation: string; baseId: string; adapters: Array<{ key: string; sha256: string }> }

/** The versions that became resident on this server generation; the reasons the others did not, when they waited. */
export function adoptResident(home: string, v: VerifiedAdapters, o: { now: number }): { resident: string[]; skipped: Array<{ key: string; why: string }> } {
  const c = new Candidates(home)
  const resident: string[] = []
  const skipped: Array<{ key: string; why: string }> = []
  for (const version of Object.values(c.read().versions)) {
    if (version.state !== 'approved' && version.state !== 'pending-reload') continue
    const held = v.adapters.find(a => a.key === version.key)
    if (!held) { skipped.push({ key: version.key, why: 'the server does not hold it (is it in adapters.yaml?)' }); continue }
    if (held.sha256 !== version.sha256) { skipped.push({ key: version.key, why: 'the file the server holds is not the approved one' }); continue }
    if (version.state === 'approved') {
      const loaded = c.move(version.key, 'pending-reload', { now: o.now, expect: c.read().revision, by: 'server', why: `the model server loaded the approved file (${v.generation})` })
      if (typeof loaded === 'string') { skipped.push({ key: version.key, why: loaded }); continue }
    }
    const r = c.markResident(version.key, { now: o.now, expect: c.read().revision, generation: v.generation })
    if (typeof r === 'string') skipped.push({ key: version.key, why: r })
    else resident.push(version.key)
  }
  return { resident, skipped }
}

/** The adapter an operation's request should name, or null and why the request stays neutral. */
export function routeFor(operation: string, o: { home: string; env?: Record<string, string | undefined> }): { adapter: string | null; why: string | null } {
  if (learningMode(o.env ?? process.env) === 'off') return { adapter: null, why: null }
  const specialist = OPERATION_SPECIALIST[operation]
  if (!specialist) return { adapter: null, why: null }
  let registry
  try { registry = new Candidates(o.home).read() } catch (e) { return { adapter: null, why: `the candidate registry cannot be read: ${(e as Error).message}` } }
  const key = registry.active[specialist]?.key ?? null
  if (!key) return { adapter: null, why: null }
  const version = registry.versions[key]
  if (!version || version.state !== 'resident') return { adapter: null, why: `${key} is ${version?.state ?? 'unknown'}, not resident` }
  return { adapter: key, why: null }
}
