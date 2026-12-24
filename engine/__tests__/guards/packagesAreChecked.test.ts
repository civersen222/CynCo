/**
 * No package this repository names goes unchecked for known holes (F333).
 *
 * The vendored library's lock file kept nine vulnerable packages from the repository's first commit until the
 * nightly security watch listed them: nothing asked about packages when the code changed, and the one look that
 * did (2026-12-14) fixed the root lock file and wrote the other one down for later. Three things hold that shut:
 * every lock file and Python dependency list git knows is one the reader asks about, a package.json has a lock file
 * beside it (a range alone cannot be asked), and the check runs in CI on every pull request. The check itself asks
 * the network, so it is a command (`npm run audit:packages`) and not a case of this suite.
 */
import { describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { packagesCheck } from '../../night/run.js'
import { LOCK_FILES, PYTHON_FILES } from '../../night/security/packages.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

/** Files that say which packages are installed, in any form this repository could start using. */
const NPM_LOCK = /^(package-lock\.json|npm-shrinkwrap\.json)$/
const PYTHON_LIST = /^(pyproject\.toml|requirements[^/]*\.txt)$/
const OTHER_LOCK = /^(yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|uv\.lock|Pipfile(\.lock)?|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/

/** The files of `files` the reader does not ask about, each with what to do. Pure. */
function unwatched(files: string[], lockFiles: string[], pythonFiles: string[]): string[] {
  const all = new Set(files)
  return files.flatMap(f => {
    const name = basename(f)
    if (NPM_LOCK.test(name) && !lockFiles.includes(f)) return [`${f}: add it to LOCK_FILES (engine/night/security/packages.ts)`]
    if (PYTHON_LIST.test(name) && !pythonFiles.includes(f)) return [`${f}: add it to PYTHON_FILES (engine/night/security/packages.ts)`]
    if (OTHER_LOCK.test(name)) return [`${f}: the reader (engine/night/security/packages.ts) cannot read this kind of lock file; teach it to`]
    if (name === 'package.json' && !all.has(posix.join(posix.dirname(f), 'package-lock.json'))) return [`${f}: commit its package-lock.json; a range cannot be asked about`]
    return []
  })
}

describe('every package file of the repository is asked about', () => {
  it('the matcher: names what is not listed, what cannot be read and what has no lock file', () => {
    const files = ['package.json', 'package-lock.json', 'sub/package.json', 'sub/package-lock.json', 'bare/package.json', 'py/pyproject.toml', 'py/requirements-dev.txt', 'rust/Cargo.lock', 'docs/package.json.md']
    expect(unwatched(files, ['package-lock.json'], ['py/pyproject.toml']).map(l => l.split(':')[0])).toEqual(['sub/package-lock.json', 'bare/package.json', 'py/requirements-dev.txt', 'rust/Cargo.lock'])
  })

  it('no package file git knows is left out, and no listed file is gone', () => {
    const r = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
    expect(r.status, String(r.stderr)).toBe(0)
    const files = String(r.stdout).split('\0').filter(f => f && existsSync(join(ROOT, f)))
    expect(files.length).toBeGreaterThan(500)
    expect(unwatched(files, LOCK_FILES, PYTHON_FILES)).toEqual([])
    expect([...LOCK_FILES, ...PYTHON_FILES].filter(f => !files.includes(f))).toEqual([])
  })
})

describe('the check is run', () => {
  it('npm run audit:packages is the check, and CI runs it on every pull request with nothing that hides its failure', () => {
    const scripts = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts
    expect(scripts['audit:packages']).toBe('bun --no-install engine/night/run.ts --packages')
    type Step = { run?: string; 'continue-on-error'?: unknown; if?: unknown }
    const ci = parse(readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')) as { on: Record<string, unknown>; jobs: Record<string, { steps: Step[]; 'continue-on-error'?: unknown; if?: unknown }> }
    expect(Object.keys(ci.on)).toContain('pull_request')
    const jobs = Object.values(ci.jobs).filter(j => j.steps.some(s => s.run?.trim() === 'npm run audit:packages'))
    expect(jobs).toHaveLength(1)
    const step = jobs[0]!.steps.find(s => s.run?.trim() === 'npm run audit:packages')!
    expect([jobs[0]!['continue-on-error'], jobs[0]!.if, step['continue-on-error'], step.if]).toEqual([undefined, undefined, undefined, undefined])
  })
})

/**
 * Every package a program needs before its first line runs: the packages its modules import, followed through the
 * imports that are loaded at start (`import ... from`, `export ... from`; a type-only import is erased, and an
 * `import()` inside a function is not loaded until it is reached). Each with the chain of files that leads to it.
 */
function packagesLoadedAtStart(entry: string): string[] {
  const STATIC = /^[ \t]*(?:import|export)[ \t]+(?!type\b)(?:[\w$*\s,]+|[\w$\s,]*\{[^}]*\}[\w$\s,]*)[ \t\n]+from[ \t]+['"]([^'"]+)['"]|^[ \t]*import[ \t]+['"]([^'"]+)['"]/gm
  const builtin = (spec: string) => spec.startsWith('node:') || spec === 'bun' || spec.startsWith('bun:') || builtinModules.includes(spec)
  const cameFrom = new Map<string, string | null>([[entry, null]])
  const found: string[] = []
  const queue = [entry]
  while (queue.length) {
    const file = queue.shift()!
    const text = readFileSync(join(ROOT, file), 'utf8')
    for (const m of text.matchAll(STATIC)) {
      const spec = (m[1] ?? m[2])!
      if (!spec.startsWith('.')) {
        if (builtin(spec)) continue
        const chain = [file]
        while (cameFrom.get(chain.at(-1)!)) chain.push(cameFrom.get(chain.at(-1)!)!)
        found.push(`${spec} <- ${chain.join(' <- ')}`)
        continue
      }
      const target = posix.join(posix.dirname(file), spec)
      const next = [target.replace(/\.js$/, '.ts'), target, `${target}.ts`, posix.join(target, 'index.ts')].find(c => /\.(ts|mjs|js)$/.test(c) && existsSync(join(ROOT, c)))
      if (next && !cameFrom.has(next)) { cameFrom.set(next, file); queue.push(next) }
    }
  }
  return found.sort()
}

describe('the check starts where nothing is installed', () => {
  it('the reader of imports: follows what is loaded at start, names a package with the files that lead to it, and leaves out what is not loaded', () => {
    // This test file itself imports `yaml` at its top, a type nowhere, and builtins by both spellings.
    const self = 'engine/__tests__/guards/packagesAreChecked.test.ts'
    const needs = packagesLoadedAtStart(self)
    expect(needs).toContain(`yaml <- ${self}`)
    expect(needs.filter(n => /^(node:|fs|path|bun)/.test(n))).toEqual([])
    // Followed through a relative import, with the chain.
    expect(packagesLoadedAtStart('engine/llama/modelResolver.ts')).toContain('yaml <- engine/llama/modelDescriptor.ts <- engine/llama/modelResolver.ts')
  })

  it('CI runs the check with no package installed, so the program it starts loads none (2026-12-23: the night runner had come to need yaml)', () => {
    // The job's own words: nothing between the runtime's setup and the check installs anything.
    const ci = parse(readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')) as { jobs: Record<string, { steps: Array<{ run?: string; uses?: string }> }> }
    const job = Object.values(ci.jobs).find(j => j.steps.some(s => s.run?.trim() === 'npm run audit:packages'))!
    expect(job.steps.map(s => s.run?.trim() ?? s.uses?.split('@')[0])).toEqual(['actions/checkout', 'oven-sh/setup-bun', 'npm run audit:packages'])
    expect(packagesLoadedAtStart('engine/night/run.ts')).toEqual([])
  })
})

describe('what the check answers', () => {
  const inRepo = async (answer: (url: string) => Response): Promise<{ code: number; lines: string[]; asks: number }> => {
    const root = mkdtempSync(join(tmpdir(), 'cynco-packages-check-'))
    try {
      writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/left-pad': { version: '1.3.0' } } }))
      const lines: string[] = []
      let asks = 0
      const fetchImpl = (async (url: string) => { if (url.endsWith('/querybatch')) asks++; return answer(url) }) as unknown as typeof fetch
      const code = await packagesCheck({ root, fetchImpl, log: l => lines.push(l), waitMs: 1 })
      return { code, lines, asks }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
  }

  it('no known hole: 0, and how many were asked', async () => {
    const r = await inRepo(() => Response.json({ results: [{}] }))
    expect(r.code).toBe(0)
    expect(r.lines.join('\n')).toContain('1 package versions asked at OSV: no known hole')
  })

  it('a known hole: 1, with the package, its lock file and the hole named', async () => {
    const r = await inRepo(url => (url.endsWith('/querybatch') ? Response.json({ results: [{ vulns: [{ id: 'GHSA-aaaa' }] }] }) : Response.json({ summary: 'A hole' })))
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('left-pad (package-lock.json) 1.3.0: 1 known hole (GHSA-aaaa); for one: A hole')
  })

  it('a look-up that keeps failing is never a pass: asked three times, then 1 and "not checked"', async () => {
    const r = await inRepo(() => new Response('no', { status: 503 }))
    expect([r.code, r.asks]).toEqual([1, 3])
    expect(r.lines.at(-1)).toContain('not checked')
  })

  it('one that fails once and then answers is the answer', async () => {
    let n = 0
    const r = await inRepo(() => (n++ === 0 ? new Response('no', { status: 503 }) : Response.json({ results: [{}] })))
    expect([r.code, r.asks]).toEqual([0, 2])
  })
})
