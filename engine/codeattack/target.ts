/**
 * engine/codeattack/target.ts: what one code attack takes on (the design's "Target",
 * docs/decisions/2026-12-14-night-shift-design.md, section "The code attack's box").
 *
 * The commits that reached the checkout's branch `main` since the last attack, read at one pinned
 * commit: the range `<base>..<pinned>`, where `base` is the commit the last attack pinned
 * (`<CynCo home>/night/codeattack.json`), or, the first time (or when that commit is no longer an
 * ancestor of `main`), the last commit of `main` older than seven days. The files the range changed
 * are the target, with the lines it changed in each. What is left out, and why, is said with it:
 * a file a vitest test cannot reach (only `.ts`, `.mjs` and `.js` under `engine/` and `scripts/`),
 * a test or fixture, a file the range deleted or that is binary, and everything past the cap
 * (`TARGET_LIMITS.files`): files are taken where an attacker's input arrives first (`ATTACK_ORDER`), then
 * by the size of their change.
 *
 * Every git call is the harness's own (`harnessGitEnv`, `harnessGitBin`, engine/harnessGit.ts),
 * with an argument vector and a cap, and only reads.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { HARNESS_DIFF_FLAGS, harnessGitBin, harnessGitEnv } from '../harnessGit.js'
import { writeJsonAtomic } from '../projects/layout.js'

/** How much one attack takes on. Changing a number here changes what the notice says is left out. */
export const TARGET_LIMITS = {
  /** Files of the range given to the model; the larger changes first. */
  files: 25,
  /** Changed line ranges named a file; the rest of the file's changes are still in the file. */
  hunksPerFile: 12,
  /** The first attack (and one whose last commit is gone from main) looks back this many days. */
  firstLookDays: 7,
} as const

/** The paths a claim's test can reach: TypeScript and JavaScript of the engine and the scripts. */
const TESTABLE = /^(engine|scripts)\/.+\.(ts|mjs|js)$/
/** A test or a fixture is not the code under attack. */
const TEST_OR_FIXTURE = /(^|\/)(__tests__|tests|fixtures)\/|\.test\.(ts|mjs|js)$/
/**
 * The dashboard page's parts (engine/dashboard/page.ts): a browser's script in pieces. They are .js files since
 * 2026-12-30 and were one .html file before, which was never a target; they stand in the place ranked first, and the
 * first attack after the cut would have spent its whole cap on them. Whether the page's script should be a target is
 * the owner's to decide (docs/NOW.md).
 */
const PAGE_PART = /^engine\/dashboard\/page\//

/**
 * Where an attacker's input arrives first: a changed file under one of these is taken before any file under
 * none, in this order, and by the size of its change within one place. Reading and attacking the box's own
 * code is the point (changing it is what the attack may never do). Everything else (scripts, the 3D printing,
 * the model's own plumbing) comes after, by size.
 */
export const ATTACK_ORDER: ReadonlyArray<{ re: RegExp; why: string }> = [
  { re: /^engine\/dashboard\//, why: 'the dashboard: its routes and its access check answer requests from the network' },
  { re: /^engine\/tools\//, why: 'the tools and their executor: what a model\'s call reaches' },
  { re: /^engine\/(containment|integrity|lowIntegrityLauncher|harnessGit|realPath|processTree|missionEnv|missionRule)\.ts$|^engine\/audit\//, why: 'the box of unattended runs: containment, integrity and audit' },
  { re: /^engine\/security\//, why: 'the security folder: the local tokens and the job object' },
  { re: /^engine\/research\//, why: 'the web and research readers: text from the internet' },
  { re: /^engine\/projects\/(api|ingest|upload|binding|knowledge)[^/]*\.ts$|^engine\/projects\/extract\//, why: 'the projects\' upload, ingest and extract paths: files from outside' },
  { re: /^engine\/daemon\//, why: 'the daemon: unattended runs and what it sends to the phone' },
]

/** The place of a path in `ATTACK_ORDER` and why, or past the end with no reason. */
export function attackRankOf(path: string): { rank: number; why: string | null } {
  const i = ATTACK_ORDER.findIndex(o => o.re.test(path))
  return i < 0 ? { rank: ATTACK_ORDER.length, why: null } : { rank: i, why: ATTACK_ORDER[i]!.why }
}

/** The empty tree's id: the base of a range that starts at the first commit. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

export type Git = (args: string[]) => string

/** Harness git in `repo`: the real git by its full path, the folder named outright, no program it names run, a cap. */
export function harnessGitIn(repo: string, capMs = 60_000): Git {
  return (args) => execFileSync(harnessGitBin(), args, {
    cwd: repo, env: harnessGitEnv(process.env, { repo }), encoding: 'utf-8', timeout: capMs,
    maxBuffer: 32 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
}

export interface TargetFile {
  /** Repository-relative, forward slashes. */
  path: string
  added: number
  removed: number
  /** The changed line ranges at the pinned commit, `start` 1-based, at most `TARGET_LIMITS.hunksPerFile`. */
  hunks: Array<{ start: number; lines: number }>
  /** How many ranges were not named because of the cap. */
  hunksLeft: number
  /** Why it is taken before the files of no place in `ATTACK_ORDER`, or null. */
  why: string | null
}

export interface Target {
  pinned: string
  /** The commit the range starts after; null when it starts at the first commit. */
  base: string | null
  /** Why that base: the last attack's commit, or the seven-day look. */
  baseWhy: 'last-attack' | 'first-look' | 'last-attack-gone'
  commits: number
  files: TargetFile[]
  leftOut: Array<{ path: string; why: string }>
}

/** What the last attack pinned, kept under `<CynCo home>/night/`. */
export interface LastAttack { pinned: string; at: string }

export function lastAttackPath(home: string): string {
  return join(home, 'night', 'codeattack.json')
}

/** The last attack's record, or null when there is none or it cannot be read (the first look is then taken). */
export function readLastAttack(home: string): LastAttack | null {
  const p = lastAttackPath(home)
  if (!existsSync(p)) return null
  try {
    const r = JSON.parse(readFileSync(p, 'utf-8')) as Partial<LastAttack>
    if (typeof r.pinned === 'string' && /^[0-9a-f]{40}$/.test(r.pinned) && typeof r.at === 'string') return { pinned: r.pinned, at: r.at }
  } catch (e) {
    console.log(`[codeattack] ${p} cannot be read (${e instanceof Error ? e.message : String(e)}); the first look is taken`)
  }
  return null
}

/** Kept only after an attack ran to its end, so a cut or refused one takes the same range again. */
export function recordAttack(home: string, rec: LastAttack): void {
  mkdirSync(join(home, 'night'), { recursive: true })
  writeJsonAtomic(lastAttackPath(home), rec)
}

/** Why a code file that a test could reach was left out: the cap. The plan names these by name. */
export const PAST_CAP = `past the cap of ${TARGET_LIMITS.files} files one attack takes on (where an attacker's input arrives first, then the larger changes)`

const isSha = (s: string): boolean => /^[0-9a-f]{40}$/.test(s)

/**
 * The target at `main` as it stands now. `{ refused }` when the checkout has no branch `main`;
 * a target with no files when nothing testable changed (the run then starts nothing).
 */
export function planTarget(o: { git: Git; last: LastAttack | null; now?: Date }): Target | { refused: string } {
  const now = o.now ?? new Date()
  let pinned: string
  try {
    pinned = o.git(['rev-parse', '--verify', '--quiet', 'refs/heads/main^{commit}']).trim()
  } catch {
    return { refused: 'the checkout has no branch main, so there is no commit to attack' }
  }
  if (!isSha(pinned)) return { refused: `the branch main did not resolve to a commit (${pinned.slice(0, 60)})` }

  let base: string | null = null
  let baseWhy: Target['baseWhy'] = 'first-look'
  if (o.last) {
    let ancestor = false
    try { o.git(['merge-base', '--is-ancestor', o.last.pinned, pinned]); ancestor = true } catch { ancestor = false }
    if (ancestor) { base = o.last.pinned; baseWhy = 'last-attack' } else baseWhy = 'last-attack-gone'
  }
  if (base === null) {
    const before = new Date(now.getTime() - TARGET_LIMITS.firstLookDays * 86_400_000).toISOString()
    const found = o.git(['rev-list', '-1', '--first-parent', `--before=${before}`, pinned]).trim()
    base = isSha(found) ? found : null
  }
  const from = base ?? EMPTY_TREE
  const commits = base === pinned ? 0 : Number(o.git(['rev-list', '--count', '--no-merges', base ? `${base}..${pinned}` : pinned]).trim()) || 0
  if (base === pinned) return { pinned, base, baseWhy, commits: 0, files: [], leftOut: [] }

  // --numstat -z: "<added>\t<removed>\t<path>\0"; "-" for a binary file. No renames: a moved file is its new path.
  const raw = o.git(['diff', ...HARNESS_DIFF_FLAGS, '--numstat', '-z', '--no-renames', from, pinned])
  const rows: Array<{ path: string; added: number; removed: number; binary: boolean }> = []
  for (const rec of raw.split('\0')) {
    const m = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(rec)
    if (!m) continue
    rows.push({ path: m[3]!, added: m[1] === '-' ? 0 : Number(m[1]), removed: m[2] === '-' ? 0 : Number(m[2]), binary: m[1] === '-' })
  }
  const leftOut: Target['leftOut'] = []
  const candidates: typeof rows = []
  for (const r of rows) {
    if (r.binary) { leftOut.push({ path: r.path, why: 'binary' }); continue }
    if (r.added === 0) { leftOut.push({ path: r.path, why: 'only lines removed, or the file deleted' }); continue }
    if (!TESTABLE.test(r.path)) { leftOut.push({ path: r.path, why: 'not code a vitest test can reach (only .ts, .mjs and .js under engine/ and scripts/)' }); continue }
    if (TEST_OR_FIXTURE.test(r.path)) { leftOut.push({ path: r.path, why: 'a test or fixture, not the code under attack' }); continue }
    if (PAGE_PART.test(r.path)) { leftOut.push({ path: r.path, why: "one of the dashboard page's parts: a browser's script in pieces, left out as the page was while it was one .html file" }); continue }
    candidates.push(r)
  }
  candidates.sort((a, b) => attackRankOf(a.path).rank - attackRankOf(b.path).rank || (b.added + b.removed) - (a.added + a.removed) || a.path.localeCompare(b.path))
  for (const r of candidates.slice(TARGET_LIMITS.files)) leftOut.push({ path: r.path, why: PAST_CAP })
  const files: TargetFile[] = candidates.slice(0, TARGET_LIMITS.files).map(r => {
    const hunks = hunksOf(o.git(['diff', ...HARNESS_DIFF_FLAGS, '-U0', '--no-renames', from, pinned, '--', r.path]))
    return { path: r.path, added: r.added, removed: r.removed, hunks: hunks.slice(0, TARGET_LIMITS.hunksPerFile), hunksLeft: Math.max(0, hunks.length - TARGET_LIMITS.hunksPerFile), why: attackRankOf(r.path).why }
  })
  return { pinned, base, baseWhy, commits, files, leftOut }
}

/** The new-side ranges of a `-U0` patch that added lines (`@@ -a,b +c,d @@` with d > 0). Exported for its test. */
export function hunksOf(patch: string): Array<{ start: number; lines: number }> {
  const out: Array<{ start: number; lines: number }> = []
  for (const m of patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const lines = m[2] === undefined ? 1 : Number(m[2])
    if (lines > 0) out.push({ start: Number(m[1]), lines })
  }
  return out
}
