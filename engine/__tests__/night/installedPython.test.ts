// The security watch's reading of the Python packages installed on this PC (engine/night/security/packages.ts, F333):
// which packages the repository's lists name, what an interpreter says is installed, everything those packages need,
// and what OSV is asked. The listings are made up; one case asks a real interpreter about a folder of its own.
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  LIST_PROGRAM, PYTHON_FILES, installedPackages, listPython, parsePythonListing, pythonPackages, pythonRequirements, readInstalledPython, type Dist, type PythonListing,
} from '../../night/security/packages.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'cynco-night-python-')); dirs.push(d); return d }
const dist = (name: string, version: string, requires: string[] = []): Dist => ({ name, version, requires })

describe('what a Python list names', () => {
  it('a pyproject: the dependencies and every optional list, written on one line or on many', () => {
    const toml = [
      '[build-system]', 'requires = ["hatchling"]', '',
      '[project]', 'name = "x"', 'classifiers = ["Topic :: Software"]',
      'dependencies = [', '  "textual>=1.0.0,<2",  # the screen', '  # "gone==1.0",', '  "psycopg[binary]>=3.1",', "  'httpx==0.27.0'", ']', '',
      '[project.optional-dependencies]', 'dev = ["pytest>=8.0", "textual-dev"]', 'docs = []', '',
      '[project.scripts]', 'x = "x:main"', '',
      '[tool.pytest.ini_options]', 'testpaths = ["tests"]', '',
      '[dependency-groups]', 'lint = ["ruff==0.5.0"]', '',
    ].join('\r\n')
    expect(pythonRequirements(toml, 'x/pyproject.toml')).toEqual(['textual>=1.0.0,<2', 'psycopg[binary]>=3.1', 'httpx==0.27.0', 'pytest>=8.0', 'textual-dev', 'ruff==0.5.0'])
    const p = pythonPackages(toml, 'x/pyproject.toml')
    expect(p.pinned.map(x => `${x.name} ${x.version}`)).toEqual(['httpx 0.27.0', 'ruff 0.5.0'])
    expect(p.unpinned).toEqual(['textual', 'psycopg', 'pytest', 'textual-dev'])
  })

  it('the repository\'s own lists: each one is read whole, and what the scripts and the language server need is named', () => {
    const names = Object.fromEntries(PYTHON_FILES.map(f => [f, pythonPackages(readFileSync(join(ROOT, f), 'utf8'), f).unpinned]))
    expect(names['tui/pyproject.toml']).toEqual(expect.arrayContaining(['textual', 'httpx', 'pytest', 'textual-dev']))
    expect(names['jlens/pyproject.toml']).toEqual(expect.arrayContaining(['torch', 'transformers', 'pytest']))
    // Imported by scripts/*.py and engine/training/scripts, or started by engine/lsp: a package in no list is never asked about.
    expect(names['scripts/requirements.txt']).toEqual(expect.arrayContaining(['numpy', 'scikit-learn', 'python-lsp-server', 'datasets', 'repeng', 'trl', 'unsloth', 'sentence-transformers']))
    expect(names['scripts/requirements.txt']).not.toContain('hatchling')
  })
})

describe('what is installed', () => {
  const dists = [
    dist('Tool_Kit', '1.2.0', ['helper>=2', 'screen; extra == "ui"', 'absent>=1; python_version < "3.10"', 'Base.Lib[fast] (>=1.0)']),
    dist('helper', '2.1.0', ['tool-kit']),
    dist('screen', '0.1.0'),
    dist('base-lib', '4.0', ["speedup>=1; extra == 'fast'", 'slow; extra == "slow"']),
    dist('speedup', '1.1'), dist('slow', '9'),
    dist('game-engine', '2.5.7'),
  ]

  it('the packages named and everything they need, by the extras asked; nothing else that is installed', () => {
    const r = installedPackages(dists, ['tool-kit>=1'], 'installed, Python 3.14')
    expect(r.pkgs.map(p => `${p.ecosystem} ${p.name} ${p.version} ${p.from}`)).toEqual([
      'PyPI Tool_Kit 1.2.0 installed, Python 3.14', 'PyPI helper 2.1.0 installed, Python 3.14',
      'PyPI base-lib 4.0 installed, Python 3.14', 'PyPI speedup 1.1 installed, Python 3.14',
    ])
    expect(r.missing).toEqual([])
  })

  it('an extra asked after the package was already walked is still followed', () => {
    const names = (wanted: string[]): string[] => installedPackages(dists, wanted, 'x').pkgs.map(p => p.name).sort()
    expect(names(['base-lib', 'base-lib[slow]'])).toEqual(['base-lib', 'slow'])
    expect(names(['tool-kit[ui]'])).toContain('screen')
  })

  it('a package named and not installed is said, spelled as the list spells it; one only a package needs is not', () => {
    expect(installedPackages(dists, ['Textual_Dev>=1', 'helper'], 'x').missing).toEqual(['Textual_Dev'])
  })

  it('of two copies of a package the first on the path is the one that runs', () => {
    expect(installedPackages([dist('pip', '26.3'), dist('pip', '25.3')], ['pip'], 'x').pkgs.map(p => p.version)).toEqual(['26.3'])
  })

  it('a listing that is not one is refused', () => {
    expect(parsePythonListing('{"version":"3.14.3","dists":[{"name":"pip","version":"26.3","requires":[]}]}')).toEqual({ version: '3.14.3', dists: [dist('pip', '26.3')] })
    expect(() => parsePythonListing('Python was not found')).toThrow()
    expect(() => parsePythonListing('{"version":"3.14.3","dists":[]}')).toThrow(/no package/)
  })
})

describe('the reading', () => {
  const repo = (): string => {
    const root = scratch()
    mkdirSync(join(root, 'tui'))
    writeFileSync(join(root, 'tui', 'pyproject.toml'), '[project]\ndependencies = ["tool-kit>=1", "not-here"]\n')
    return root
  }
  const listing = (version: string, dists: Dist[]): PythonListing => ({ version, dists })
  const A = listing('3.14.3', [dist('tool-kit', '1.2.0', ['helper']), dist('helper', '2.1.0'), dist('pip', '26.3'), dist('game-engine', '2.5.7')])

  it('asks OSV about the installed versions, the installer with them, and names nothing else of this PC', async () => {
    const asked: unknown[] = []
    const fetchImpl = (async (url: string, init: RequestInit) => {
      if (!url.endsWith('/querybatch')) return Response.json({ summary: 'A hole' })
      asked.push(JSON.parse(String(init.body)))
      return Response.json({ results: [{}, { vulns: [{ id: 'GHSA-aaaa' }] }, {}] })
    }) as unknown as typeof fetch
    const lines: string[] = []
    const r = await readInstalledPython({ root: repo(), pythons: ['python'], fetchImpl, offline: false, log: l => lines.push(l), list: async () => A })
    expect(asked).toEqual([{ queries: [
      { package: { name: 'tool-kit', ecosystem: 'PyPI' }, version: '1.2.0' },
      { package: { name: 'helper', ecosystem: 'PyPI' }, version: '2.1.0' },
      { package: { name: 'pip', ecosystem: 'PyPI' }, version: '26.3' },
    ] }])
    expect(r).toEqual({ ok: true, value: {
      asked: 3, pythons: ['3.14.3'], missing: ['not-here'],
      holes: [{ id: 'GHSA-aaaa', pkg: 'helper (installed, Python 3.14)', version: '2.1.0', summary: 'A hole' }],
    } })
    expect(lines).toEqual(['[security-watch] Python 3.14.3: 3 packages CynCo uses are installed and were asked at OSV, 1 of them with known holes; not installed: not-here'])
  })

  it('two interpreters that hold the same packages are asked once; a package is missing only when neither has it', async () => {
    let queries = 0
    const fetchImpl = (async (_: string, init: RequestInit) => {
      const n = (JSON.parse(String(init.body)) as { queries: unknown[] }).queries.length
      queries += n
      return Response.json({ results: Array.from({ length: n }, () => ({})) })
    }) as unknown as typeof fetch
    const B = listing('3.14.4', [...A.dists.slice(0, 2), dist('pip', '25.3'), dist('not-here', '1.0')])
    const r = await readInstalledPython({ root: repo(), pythons: ['python', 'other'], fetchImpl, offline: false, log: () => {}, list: async p => (p === 'python' ? A : B) })
    expect(queries).toBe(5)
    expect(r).toEqual({ ok: true, value: { asked: 5, pythons: ['3.14.3', '3.14.4'], missing: [], holes: [] } })
  })

  it('an interpreter that does not answer, a failed request and "offline" are each "not read", never "no hole"', async () => {
    const never = (async () => { throw new Error('asked') }) as unknown as typeof fetch
    const base = { root: repo(), pythons: ['python'], offline: false, log: () => {} }
    expect(await readInstalledPython({ ...base, fetchImpl: never, list: async () => { throw new Error('python is not on PATH') } })).toEqual({ ok: false, why: 'python is not on PATH' })
    expect(await readInstalledPython({ ...base, fetchImpl: (async () => new Response('no', { status: 503 })) as unknown as typeof fetch, list: async () => A }))
      .toEqual({ ok: false, why: 'the look-up at OSV failed (/v1/querybatch answered 503)' })
    expect(await readInstalledPython({ ...base, offline: true, fetchImpl: never, list: async () => A })).toEqual({ ok: false, why: 'the look-up is switched off (LOCALCODE_NIGHT_SHIFT=offline)' })
  })
})

describe('the program an interpreter runs', () => {
  it('reads and prints, and changes nothing', () => {
    expect(LIST_PROGRAM).not.toMatch(/\b(open|write|remove|unlink|rmtree|rename|subprocess|system|Popen|exec|eval|urlopen|socket)\b/)
  })

  it('a program that is not there is said by name', async () => {
    await expect(listPython('cynco-no-such-python')).rejects.toThrow('cynco-no-such-python is not on PATH')
  })

  const hasPython = spawnSync('python', ['-c', 'import sys; sys.exit(sys.version_info < (3, 10))'], { windowsHide: true }).status === 0
  it.skipIf(!hasPython)('a real interpreter lists a package folder with its needs, skips pip\'s leftover folders, and writes nothing', async () => {
    const site = scratch()
    const put = (folder: string, name: string, version: string, extra = ''): void => {
      mkdirSync(join(site, folder))
      writeFileSync(join(site, folder, 'METADATA'), `Metadata-Version: 2.1\nName: ${name}\nVersion: ${version}\n${extra}`)
    }
    put('cynco_made_up-1.5.dist-info', 'cynco-made-up', '1.5', 'Requires-Dist: cynco-other>=1\nProvides-Extra: x\nRequires-Dist: cynco-third; extra == "x"\n')
    put('~ynco_leftover-1.0.dist-info', 'cynco-leftover', '1.0')
    const l = await listPython('python', { ...process.env, PYTHONPATH: site })
    expect(l.version).toMatch(/^3\.\d+\.\d+/)
    const mine = l.dists.filter(d => d.name.startsWith('cynco-'))
    expect(mine.map(d => [d.name, d.version])).toEqual([['cynco-made-up', '1.5']])
    expect(mine[0]!.requires.map(r => r.replace(/\s/g, ''))).toEqual(['cynco-other>=1', 'cynco-third;extra=="x"'])
    expect(readdirSync(site).sort()).toEqual(['cynco_made_up-1.5.dist-info', '~ynco_leftover-1.0.dist-info'])
  })
})
