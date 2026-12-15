/**
 * engine/night/security/packages.ts: the repository's own packages asked of a public vulnerability database (OSV,
 * https://osv.dev), the one request of the security watch that leaves this PC.
 *
 * What is sent: POST https://api.osv.dev/v1/querybatch with the public name and version of each package the
 * repository's lock files pin, and for a package that has a known hole, GET /v1/vulns/<id> for its summary. No token,
 * no cookie, the User-Agent `security-watch`, and nothing of this PC: the packages are those of a public repository.
 * A request that fails makes the reading `not read`, said in the notice and in one line of the log.
 *
 * The owner's decision (2026-12-14): on, with the night shift. `LOCALCODE_NIGHT_SHIFT=offline` keeps the watch and
 * leaves this request out (`engine/night/shift.ts`, `nightShiftMode`).
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Read } from './windowsReadings.js'

export type Pkg = { ecosystem: 'npm' | 'PyPI'; name: string; version: string; from: string }
/** `summary` is null for a hole the watch already knew: its summary was not asked again. */
export type Hole = { id: string; pkg: string; version: string; summary: string | null }
export type PackageReading = { asked: number; holes: Hole[]; unpinned: string[] }

/** The lock files and requirement lists this repository keeps, relative to its root: every one git knows (`guards/packagesAreChecked.test.ts`). */
export const LOCK_FILES = ['package-lock.json', 'engine/cybernetics-core/package-lock.json']
export const PYTHON_FILES = ['tui/pyproject.toml', 'jlens/pyproject.toml', 'scripts/requirements.txt']

const OSV = 'https://api.osv.dev/v1'
const REQUEST_MS = 30_000
/** OSV takes up to 1,000 queries in one batch. */
const BATCH = 1000
/** Summaries asked for in one night, for holes new tonight; a new hole past this is named by its id alone. */
export const MAX_DETAILS = 40

/** Every package an npm lock file (version 2 or 3) pins, without the root project itself. Pure. */
export function npmPackages(lock: unknown, from: string): Pkg[] {
  const packages = (lock as { packages?: Record<string, { version?: unknown; link?: unknown }> } | null)?.packages
  if (!packages || typeof packages !== 'object') throw new Error(`${from} has no "packages" (a lock file of version 2 or 3 was expected)`)
  const seen = new Set<string>()
  const out: Pkg[] = []
  for (const [path, p] of Object.entries(packages)) {
    if (path === '' || p?.link === true || typeof p?.version !== 'string') continue
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
    const key = `${name}@${p.version}`
    if (!name || seen.has(key)) continue
    seen.add(key)
    out.push({ ecosystem: 'npm', name, version: p.version, from })
  }
  return out
}

/**
 * The Python packages a requirements list or a pyproject's dependencies pin with `==`, and the names given only as a
 * range (they cannot be asked: which version is installed is not written down). Pure.
 */
export function pythonPackages(text: string, from: string): { pinned: Pkg[]; unpinned: string[] } {
  const lines = from.endsWith('.toml')
    ? [...text.matchAll(/^\s*"([^"]+)"\s*,?\s*$/gm)].map(m => m[1]!)
    : text.split(/\r?\n/).map(l => l.replace(/#.*/, '').trim()).filter(l => l && !l.startsWith('-'))
  const pinned: Pkg[] = []
  const unpinned: string[] = []
  for (const line of lines) {
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(.*)$/.exec(line)
    if (!m) continue
    const pin = /^==\s*([A-Za-z0-9.+!_-]+)\s*(;.*)?$/.exec(m[3]!.trim())
    if (pin) pinned.push({ ecosystem: 'PyPI', name: m[1]!, version: pin[1]!, from })
    else unpinned.push(m[1]!)
  }
  return { pinned, unpinned }
}

/** What the repository at `root` pins. A file that is not there is skipped; one that cannot be read throws. */
export function repoPackages(root: string): { pkgs: Pkg[]; unpinned: string[] } {
  const pkgs: Pkg[] = []
  const unpinned: string[] = []
  for (const f of LOCK_FILES) {
    const p = join(root, f)
    if (existsSync(p)) pkgs.push(...npmPackages(JSON.parse(readFileSync(p, 'utf8')), f))
  }
  for (const f of PYTHON_FILES) {
    const p = join(root, f)
    if (!existsSync(p)) continue
    const r = pythonPackages(readFileSync(p, 'utf8'), f)
    pkgs.push(...r.pinned)
    unpinned.push(...r.unpinned.map(n => `${n} (${f})`))
  }
  return { pkgs, unpinned }
}

async function ask(fetchImpl: typeof fetch, url: string, body?: unknown): Promise<unknown> {
  const r = await fetchImpl(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'User-Agent': 'security-watch', Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(REQUEST_MS),
  })
  if (!r.ok) throw new Error(`${new URL(url).pathname} answered ${r.status}`)
  return r.json()
}

/** The first line of an advisory's summary, or of its details, as plain text. Pure. */
export function holeSummary(v: unknown): string {
  const j = (v ?? {}) as { summary?: unknown; details?: unknown; aliases?: unknown }
  const text = typeof j.summary === 'string' && j.summary.trim() ? j.summary : typeof j.details === 'string' ? j.details : ''
  const line = (text.split('\n').find(l => l.trim()) ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()
  const cve = Array.isArray(j.aliases) ? j.aliases.find((a): a is string => typeof a === 'string' && a.startsWith('CVE-')) : undefined
  const cut = line.length > 160 ? `${line.slice(0, 159)}…` : line
  return [cut, cve].filter(Boolean).join(', ') || 'no summary given'
}

/**
 * Ask OSV about `pkgs`. The summary is asked only for a hole whose id is not in `known` (lower case): a night with no
 * new hole is one request. Throws when a request fails; the caller makes that a `not read`.
 */
export async function knownHoles(pkgs: Pkg[], fetchImpl: typeof fetch, known: ReadonlySet<string> = new Set()): Promise<Hole[]> {
  const found: Array<{ id: string; pkg: Pkg }> = []
  for (let i = 0; i < pkgs.length; i += BATCH) {
    const chunk = pkgs.slice(i, i + BATCH)
    const answer = await ask(fetchImpl, `${OSV}/querybatch`, { queries: chunk.map(p => ({ package: { name: p.name, ecosystem: p.ecosystem }, version: p.version })) })
    const results = (answer as { results?: Array<{ vulns?: Array<{ id?: unknown }> }> } | null)?.results
    if (!Array.isArray(results) || results.length !== chunk.length) throw new Error('OSV answered a batch of another length than was asked')
    results.forEach((r, k) => { for (const v of r?.vulns ?? []) if (typeof v?.id === 'string') found.push({ id: v.id, pkg: chunk[k]! }) })
  }
  const holes: Hole[] = []
  const asked = new Map<string, string>()
  for (const f of found) {
    let summary: string | null = null
    if (!known.has(f.id.toLowerCase())) {
      summary = asked.get(f.id) ?? (asked.size < MAX_DETAILS ? holeSummary(await ask(fetchImpl, `${OSV}/vulns/${encodeURIComponent(f.id)}`)) : 'not looked up tonight')
      asked.set(f.id, summary)
    }
    holes.push({ id: f.id, pkg: `${f.pkg.name} (${f.pkg.from})`, version: f.pkg.version, summary })
  }
  return holes
}

/** The reading: the repository's packages and their known holes, or why it was not read. Never throws. */
export async function readPackages(o: { root: string; fetchImpl: typeof fetch; offline: boolean; log: (line: string) => void; known?: ReadonlySet<string> }): Promise<Read<PackageReading>> {
  if (o.offline) return { ok: false, why: 'the look-up is switched off (LOCALCODE_NIGHT_SHIFT=offline)' }
  try {
    const { pkgs, unpinned } = repoPackages(o.root)
    if (pkgs.length === 0) return { ok: false, why: `no lock file was found in ${o.root}` }
    return { ok: true, value: { asked: pkgs.length, holes: await knownHoles(pkgs, o.fetchImpl, o.known), unpinned } }
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e)
    o.log(`[security-watch] the packages could not be asked of OSV: ${why}`)
    return { ok: false, why: `the look-up at OSV failed (${why})` }
  }
}
