/**
 * Candidate versions and their transitions (the owner's brief of 2026-12-20, section 9, "Keep promotion, deployment
 * and usage separate"): one registry file, `<CynCo home>/learning/candidates.json`, written whole (a temporary file and
 * a rename, so an interrupted update leaves the previous registry), with a revision number every change must name
 * (two decisions made on the same revision: the second is refused).
 *
 *   trained → evaluated → recommended → approved → pending-reload → resident → revoked
 *                       ↘ rejected (stays rejected until new evidence is named)       ↘ superseded (a newer one is resident)
 *   any of trained, evaluated, pending-reload → failed
 *
 * Approval is the owner's, of the exact version (its sha-256) and scope: an approval naming other weights or another
 * scope is stale and refused. Approval never makes a file resident: only `markResident` does, with the generation of
 * the model server that verified it (the switcher of phase A). A version key is never reused for other weights. The
 * active version of a specialist is what routing may select; `disable` sets it to neutral at once; `rollback` goes to
 * the previous resident version still usable, or to neutral; `enable` puts a specialist back on its resident version
 * after a disable; a new version made active within `cooldownMs` of the last change is refused (no rapid alternation),
 * which a disable, and an enable of the same resident version, are not.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { atomicWrite } from './files.js'
import { ADAPTER_KEY_RE } from '../llama/adapterRegistry.js'

/** A specialist's name: plain, so it is never a path, a flag or a name every object has. */
export const SPECIALIST_RE = /^[a-z][a-z0-9-]{0,47}$/

/** An entry of a registry map that is its own: `constructor` and `__proto__` name nothing. */
const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

export type CandidateState = 'trained' | 'evaluated' | 'recommended' | 'rejected' | 'approved' | 'pending-reload' | 'resident' | 'superseded' | 'revoked' | 'failed'

const NEXT: Record<CandidateState, CandidateState[]> = {
  trained: ['evaluated', 'failed'],
  evaluated: ['recommended', 'rejected', 'failed'],
  recommended: ['approved', 'rejected'],
  rejected: ['evaluated'],
  approved: ['pending-reload', 'revoked'],
  'pending-reload': ['resident', 'revoked', 'failed'],
  // Back to waiting when the model server turns out to hold another file under its key (route.ts): reversible, the
  // approval stands, and it serves again at a start that holds the approved file.
  resident: ['revoked', 'superseded', 'pending-reload'],
  superseded: ['resident', 'revoked'],
  revoked: [],
  failed: [],
}

export type Transition = { from: CandidateState | null; to: CandidateState; at: number; by: 'owner' | 'learning' | 'server'; why: string }
export type Version = { key: string; specialist: string; sha256: string; parent: string; scope: string; state: CandidateState; generation: string | null; history: Transition[] }
export type Registry = { schema: 'cynco-candidates/1'; revision: number; versions: Record<string, Version>; active: Record<string, { key: string | null; since: number; previous: Array<string | null> }> }

export const COOLDOWN_MS = 6 * 3_600_000

export class Candidates {
  readonly file: string
  constructor(home: string, private readonly cooldownMs = COOLDOWN_MS) { this.file = join(home, 'learning', 'candidates.json') }

  read(): Registry {
    if (!existsSync(this.file)) return { schema: 'cynco-candidates/1', revision: 0, versions: {}, active: {} }
    const r = JSON.parse(readFileSync(this.file, 'utf-8')) as Registry
    if (r.schema !== 'cynco-candidates/1') throw new Error('the candidate registry is of another schema; nothing is changed')
    return r
  }

  private write(r: Registry, expect: number): Registry | string {
    const now = this.read()
    if (now.revision !== expect) return `the registry changed (revision ${now.revision}, the decision was made on ${expect}); decide again`
    const next = { ...r, revision: expect + 1 }
    mkdirSync(dirname(this.file), { recursive: true })
    atomicWrite(this.file, JSON.stringify(next, null, 2))
    return next
  }

  register(v: { key: string; specialist: string; sha256: string; parent: string; scope: string }, o: { now: number; expect: number }): Registry | string {
    // The key is the one the owner's adapters.yaml will name, so it is held to that file's rule from the start.
    if (!ADAPTER_KEY_RE.test(v.key)) return `${JSON.stringify(v.key)} is not a version key (a name and its version, as adapters.yaml takes it: compactor.v1)`
    if (!SPECIALIST_RE.test(v.specialist)) return `${JSON.stringify(v.specialist)} is not a specialist's name`
    if (!/^[0-9a-f]{64}$/.test(v.sha256)) return 'the sha256 is not one'
    const r = this.read()
    const old = own(r.versions, v.key)
    if (old && old.sha256 !== v.sha256) return `version ${v.key} exists with other weights; a version key is never reused`
    if (old) return `version ${v.key} is registered already`
    r.versions[v.key] = { ...v, state: 'trained', generation: null, history: [{ from: null, to: 'trained', at: o.now, by: 'learning', why: 'the job completed' }] }
    return this.write(r, o.expect)
  }

  /** A transition the graph allows, by whom it may be made, with its reason; approval names the exact weights and scope. */
  move(key: string, to: CandidateState, o: { now: number; expect: number; by: Transition['by']; why: string; approval?: { sha256: string; scope: string } }): Registry | string {
    const r = this.read()
    const v = own(r.versions, key)
    if (!v) return `no version ${key}`
    if (to === 'resident') return 'a version becomes resident only through markResident, with the generation that verified it'
    if (!NEXT[v.state].includes(to)) return `${key} is ${v.state}; it cannot become ${to}`
    if (to === 'approved') {
      if (o.by !== 'owner') return 'only the owner approves a version'
      if (!o.approval || o.approval.sha256 !== v.sha256 || o.approval.scope !== v.scope) return 'the approval names other weights or another scope: it is stale, and nothing is approved'
    }
    if (v.state === 'rejected' && !/^new evidence: /.test(o.why)) return `${key} was rejected; it is evaluated again only on new evidence, named ("new evidence: ...")`
    v.history.push({ from: v.state, to, at: o.now, by: o.by, why: o.why })
    v.state = to
    if (to === 'revoked' && own(r.active, v.specialist)?.key === key) this.setActive(r, v.specialist, null, o.now)
    return this.write(r, o.expect)
  }

  /**
   * The model server verified this version in its generation `generation`: it is resident and becomes the active one.
   * `activate: false` makes it resident and leaves what its specialist runs on as it is (a version coming back while
   * the owner has its specialist disabled).
   */
  markResident(key: string, o: { now: number; expect: number; generation: string; activate?: boolean }): Registry | string {
    const r = this.read()
    const v = own(r.versions, key)
    if (!v) return `no version ${key}`
    if (v.state !== 'pending-reload' && v.state !== 'superseded') return `${key} is ${v.state}; only an approved version loaded for the next start becomes resident`
    const activate = o.activate !== false
    const cur = own(r.active, v.specialist)
    if (activate && cur && cur.key !== key && o.now - cur.since < this.cooldownMs) return `the active version of ${v.specialist} changed less than ${Math.round(this.cooldownMs / 3_600_000)} h ago; no rapid alternation`
    // One resident version a specialist: every other one, active or disabled, is superseded by this one.
    for (const old of Object.values(r.versions)) {
      if (old.specialist !== v.specialist || old.key === key || old.state !== 'resident') continue
      old.history.push({ from: 'resident', to: 'superseded', at: o.now, by: 'server', why: `${key} is resident` })
      old.state = 'superseded'
    }
    v.history.push({ from: v.state, to: 'resident', at: o.now, by: 'server', why: `verified in generation ${o.generation}` })
    v.state = 'resident'
    v.generation = o.generation
    if (activate) this.setActive(r, v.specialist, key, o.now)
    return this.write(r, o.expect)
  }

  private setActive(r: Registry, specialist: string, key: string | null, now: number): void {
    const cur = own(r.active, specialist)
    r.active[specialist] = { key, since: now, previous: [...(cur?.previous ?? []), ...(cur ? [cur.key] : [])].slice(-10) }
  }

  /** Neutral at once, whatever the cooldown: stopping use is always allowed. */
  disable(specialist: string, o: { now: number; expect: number; why: string }): Registry | string {
    const r = this.read()
    if (!own(r.active, specialist)?.key) return `${specialist} is neutral already`
    this.setActive(r, specialist, null, o.now)
    return this.write(r, o.expect)
  }

  /**
   * The owner puts a specialist back on its resident version after a `disable`: the version is the one the server holds,
   * checked, so nothing is loaded and nothing new serves. Refused for a version that is not resident or is another
   * specialist's.
   */
  enable(specialist: string, key: string, o: { now: number; expect: number }): Registry | string {
    const r = this.read()
    const v = own(r.versions, key)
    if (!v) return `no version ${key}`
    if (v.specialist !== specialist) return `${key} is a version of ${v.specialist}, not ${specialist}`
    const active = own(r.active, specialist)?.key ?? null
    if (active === key) return `${specialist} already runs on ${key}`
    if (active) return `${specialist} runs on ${active}; disable it or roll it back first`
    if (v.state !== 'resident') return `${key} is ${v.state}, not resident`
    this.setActive(r, specialist, key, o.now)
    return this.write(r, o.expect)
  }

  /**
   * Back to the most recent earlier version that is still usable (superseded, never revoked, failed or rejected), or to
   * neutral when there is none. Within the cooldown only a rollback to neutral is made.
   */
  rollback(specialist: string, o: { now: number; expect: number; why: string }): { registry: Registry; to: string | null } | string {
    const r = this.read()
    const cur = own(r.active, specialist)
    if (!cur) return `${specialist} has no active version`
    const earlier = [...cur.previous].reverse().find(k => k !== null && k !== cur.key && own(r.versions, k)?.state === 'superseded') ?? null
    const target = o.now - cur.since < this.cooldownMs ? null : earlier
    // The version the specialist is on: the active one, or, after a disable, the resident one it was taken off. A
    // rollback withdraws it either way, so a disabled specialist never ends with two resident versions.
    const curVersion = cur.key ? own(r.versions, cur.key) : Object.values(r.versions).find(x => x.specialist === specialist && x.state === 'resident')
    if (curVersion) {
      curVersion.history.push({ from: curVersion.state, to: 'revoked', at: o.now, by: 'owner', why: o.why })
      curVersion.state = 'revoked'
    }
    const v = target ? own(r.versions, target) : undefined
    if (target && v) {
      v.history.push({ from: 'superseded', to: 'resident', at: o.now, by: 'owner', why: `rollback: ${o.why}` })
      v.state = 'resident'
    }
    this.setActive(r, specialist, target, o.now)
    const w = this.write(r, o.expect)
    return typeof w === 'string' ? w : { registry: w, to: target }
  }
}
