/**
 * engine/night/security/packages.ts: the packages CynCo uses asked of a public vulnerability database (OSV,
 * https://osv.dev), the one thing of the security watch that leaves this PC.
 *
 * Two readings. `readPackages`: the exact versions the repository's lock files pin; `npm run audit:packages` and CI
 * ask it too. `readInstalledPython`, on this PC only: the repository gives its Python packages as ranges, so what runs
 * is what is installed; the interpreters CynCo starts are asked what they hold, and the packages the repository's
 * Python lists name are looked up in it, with everything they need (F333).
 *
 * What is sent: POST https://api.osv.dev/v1/querybatch with the public name and version of each of those packages, and
 * for one that has a known hole, GET /v1/vulns/<id> for its summary. No token, no cookie, the User-Agent
 * `security-watch`. What else is installed on this PC (another program's packages) is never sent.
 * A request that fails makes the reading `not read`, said in the notice and in one line of the log.
 *
 * The owner's decision (2026-12-14): on, with the night shift. `LOCALCODE_NIGHT_SHIFT=offline` keeps the watch and
 * leaves this request out (`engine/night/shift.ts`, `nightShiftMode`).
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ownProcessTree, ownedExec } from '../../processTree.js'
import type { Read } from './windowsReadings.js'

export type Pkg = { ecosystem: 'npm' | 'PyPI'; name: string; version: string; from: string }
/** `summary` is null for a hole the watch already knew: its summary was not asked again. */
export type Hole = { id: string; pkg: string; version: string; summary: string | null }
export type PackageReading = { asked: number; holes: Hole[]; unpinned: string[] }

/** The lock files and requirement lists this repository keeps, relative to its root: every one git knows (`guards/packagesAreChecked.test.ts`). */
export const LOCK_FILES = ['package-lock.json', 'engine/cybernetics-core/package-lock.json']
export const PYTHON_FILES = ['tui/pyproject.toml', 'jlens/pyproject.toml', 'scripts/requirements.txt']

const OSV = 'https://api.osv.dev/v1'
const OFFLINE_WHY = 'the look-up is switched off (LOCALCODE_NIGHT_SHIFT=offline)'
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

/** The lists of a pyproject that name packages to install: `dependencies`, and each list of the optional ones. */
const TOML_TABLES = /^(project\.optional-dependencies|dependency-groups)$/

/** The strings of every such list in a pyproject's text, whether it is written on one line or on many. Pure. */
function tomlRequirements(text: string): string[] {
  const out: string[] = []
  let table = ''
  let taking: boolean | null = null // null: outside a list; else whether this list names packages
  for (const line of text.split(/\r?\n/)) {
    let rest = line
    if (taking === null) {
      const header = /^\s*\[([^[\]]+)\]\s*(#.*)?$/.exec(line)
      if (header) { table = header[1]!.replace(/[\s"']/g, ''); continue }
      const key = /^\s*["']?([A-Za-z0-9_-]+)["']?\s*=\s*\[/.exec(line)
      if (!key) continue
      taking = key[1] === 'dependencies' || TOML_TABLES.test(table)
      rest = line.slice(key[0].length)
    }
    // A string, a comment or the list's end: a bracket inside a string ("psycopg[binary]") is the string's.
    for (const m of rest.matchAll(/"([^"]*)"|'([^']*)'|#.*|\]/g)) {
      if (m[0] === ']') { taking = null; break }
      const value = m[1] ?? m[2]
      if (value !== undefined && taking) out.push(value)
    }
  }
  return out
}

/** The requirements a pyproject or a requirements list names, each as it is written ("psycopg[binary]>=3.1"). Pure. */
export function pythonRequirements(text: string, from: string): string[] {
  return from.endsWith('.toml') ? tomlRequirements(text)
    : text.split(/\r?\n/).map(l => l.replace(/#.*/, '').trim()).filter(l => l && !l.startsWith('-'))
}

/** A requirement's name, its extras, and the rest (the versions and the marker); null when it is not one. */
function requirementParts(line: string): { name: string; extras: string[]; rest: string } | null {
  const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[([^\]]*)\])?\s*(.*)$/.exec(line)
  return m && { name: m[1]!, extras: (m[2] ?? '').split(',').map(x => pyName(x.trim())).filter(Boolean), rest: m[3]!.trim() }
}

/** A Python package's name as the index compares it: `Tool_Kit`, `tool.kit` and `tool-kit` are one package. */
const pyName = (name: string): string => name.replace(/[-_.]+/g, '-').toLowerCase()

/**
 * The Python packages a requirements list or a pyproject's dependencies pin with `==`, and the names given only as a
 * range (the repository does not say which version that is; `readInstalledPython` asks what is installed). Pure.
 */
export function pythonPackages(text: string, from: string): { pinned: Pkg[]; unpinned: string[] } {
  const pinned: Pkg[] = []
  const unpinned: string[] = []
  for (const line of pythonRequirements(text, from)) {
    const r = requirementParts(line)
    if (!r) continue
    const pin = /^==\s*([A-Za-z0-9.+!_-]+)\s*(;.*)?$/.exec(r.rest)
    if (pin) pinned.push({ ecosystem: 'PyPI', name: r.name, version: pin[1]!, from })
    else unpinned.push(r.name)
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
  if (o.offline) return { ok: false, why: OFFLINE_WHY }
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

// ─── The Python packages installed on this PC ───────────────────────────────────────────────────

/** One installed package as the interpreter lists it; `requires` are its own requirements, as written. */
export type Dist = { name: string; version: string; requires: string[] }
export type PythonListing = { version: string; dists: Dist[] }
/** `pythons`: the interpreters' versions. `missing`: packages the repository's lists name that none of them holds. */
export type InstalledReading = { asked: number; holes: Hole[]; pythons: string[]; missing: string[] }

/** Asked about beside what the lists name: it installs all of the others, and no list names it. */
const INSTALLER = 'pip'

/**
 * What an interpreter runs to say what it holds: its standard library reads the folders it imports from. It prints and
 * changes nothing. A folder that starts with `~` is what pip left of a package it could not delete, not an installed one.
 */
export const LIST_PROGRAM = `
import importlib.metadata, json, platform
dists = []
for d in importlib.metadata.distributions():
    name = d.metadata['Name']
    if name and d.version and not getattr(getattr(d, '_path', None), 'name', '').startswith('~'):
        dists.append({'name': name, 'version': d.version, 'requires': d.requires or []})
print(json.dumps({'version': platform.python_version(), 'dists': dists}))
`

/** An interpreter's answer. Throws when it is not one: an interpreter that holds no package at all was not read. Pure. */
export function parsePythonListing(text: string): PythonListing {
  const j = JSON.parse(text) as PythonListing | null
  if (typeof j?.version !== 'string' || !Array.isArray(j.dists)) throw new Error('its answer is not a list of packages')
  if (j.dists.length === 0) throw new Error('it names no package')
  return j
}

const LIST_CAP_MS = 60_000

/** Ask the interpreter `python` what it holds. Throws with the reason when it gives no answer. */
export async function listPython(python: string, env: NodeJS.ProcessEnv = process.env): Promise<PythonListing> {
  const end = await ownedExec(
    // The folder it is started in is not one it imports from, and it leaves no compiled file behind.
    cb => execFile(python, ['-c', LIST_PROGRAM], { windowsHide: true, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8', env: { ...env, PYTHONSAFEPATH: '1', PYTHONDONTWRITEBYTECODE: '1' } }, cb),
    { capMs: LIST_CAP_MS, own: root => ownProcessTree(root, () => {}) },
  )
  if (end.timedOut) throw new Error(`${python} did not say what is installed within ${LIST_CAP_MS / 1000} s and was ended`)
  if (end.err) {
    if ((end.err as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`${python} is not on PATH`)
    const said = end.stderr.trim().split(/\r?\n/).pop()
    throw new Error(`${python} could not say what is installed${said ? `: ${said}` : ''}`)
  }
  try {
    return parsePythonListing(end.stdout)
  } catch (e) {
    throw new Error(`what ${python} says is installed could not be read (${e instanceof Error ? e.message : String(e)})`)
  }
}

/**
 * Of the packages installed, those `wanted` names and everything they need, as their own metadata says; and the names
 * wanted that are not installed. A need behind an extra is followed when that extra is asked for; any other condition
 * (a version of Python, a system) is not weighed: what it rules out is not installed, or is installed and runs. Pure.
 */
export function installedPackages(dists: Dist[], wanted: string[], from: string): { pkgs: Pkg[]; missing: string[] } {
  const have = new Map<string, Dist>()
  // The same package twice: the first on the path is the one that is imported.
  for (const d of dists) if (!have.has(pyName(d.name))) have.set(pyName(d.name), d)
  const walked = new Map<string, Set<string>>()
  const walk = (name: string, extras: string[]): void => {
    const d = have.get(name)
    if (!d) return
    const before = walked.get(name)
    if (before && extras.every(x => before.has(x))) return
    const on = new Set([...(before ?? []), ...extras])
    walked.set(name, on)
    for (const line of d.requires) {
      const r = requirementParts(line)
      if (!r) continue
      const behind = [...r.rest.matchAll(/\bextra\s*==\s*["']([^"']+)["']/g)].map(m => pyName(m[1]!))
      if (behind.length === 0 || behind.some(x => on.has(x))) walk(pyName(r.name), r.extras)
    }
  }
  const missing: string[] = []
  for (const line of wanted) {
    const r = requirementParts(line)
    if (!r) continue
    if (!have.has(pyName(r.name))) missing.push(r.name)
    walk(pyName(r.name), r.extras)
  }
  return { pkgs: [...walked.keys()].map(n => ({ ecosystem: 'PyPI', name: have.get(n)!.name, version: have.get(n)!.version, from })), missing: [...new Set(missing)] }
}

/**
 * The reading: what is installed, in the interpreters `pythons`, of the packages the repository's Python lists name and
 * what those need, and the known holes in it; or why it was not read. One interpreter that does not answer makes the
 * whole reading `not read`, with which one. Never throws.
 */
export async function readInstalledPython(o: {
  root: string; pythons: string[]; fetchImpl: typeof fetch; offline: boolean; log: (line: string) => void
  known?: ReadonlySet<string>; list?: (python: string) => Promise<PythonListing>
}): Promise<Read<InstalledReading>> {
  if (o.offline) return { ok: false, why: OFFLINE_WHY }
  const notRead = (why: string): Read<InstalledReading> => {
    o.log(`[security-watch] the installed Python packages were not checked: ${why}`)
    return { ok: false, why }
  }
  const pkgs = new Map<string, Pkg>()
  const pythons: string[] = []
  let missing: string[] | null = null
  try {
    const wanted = PYTHON_FILES.map(f => [f, join(o.root, f)] as const).filter(([, p]) => existsSync(p))
      .flatMap(([f, p]) => pythonRequirements(readFileSync(p, 'utf8'), f))
    for (const python of o.pythons) {
      const l = await (o.list ?? listPython)(python)
      // The minor version only: an update of Python itself does not make every hole a new one.
      const r = installedPackages(l.dists, [...wanted, INSTALLER], `installed, Python ${l.version.split('.').slice(0, 2).join('.')}`)
      for (const p of r.pkgs) pkgs.set(`${pyName(p.name)} ${p.version} ${p.from}`, p)
      pythons.push(l.version)
      missing = missing === null ? r.missing : missing.filter(n => r.missing.includes(n))
    }
  } catch (e) {
    return notRead(e instanceof Error ? e.message : String(e))
  }
  try {
    const holes = await knownHoles([...pkgs.values()], o.fetchImpl, o.known)
    const bad = new Set(holes.map(h => `${h.pkg} ${h.version}`)).size
    o.log(`[security-watch] Python ${pythons.join(' and ')}: ${pkgs.size} packages CynCo uses are installed and were asked at OSV, ${bad ? `${bad} of them with known holes` : 'no known hole'}${missing?.length ? `; not installed: ${missing.join(', ')}` : ''}`)
    return { ok: true, value: { asked: pkgs.size, pythons, missing: missing ?? [], holes } }
  } catch (e) {
    return notRead(`the look-up at OSV failed (${e instanceof Error ? e.message : String(e)})`)
  }
}
