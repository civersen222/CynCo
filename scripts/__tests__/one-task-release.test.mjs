// What the one-file Linux build packs (scripts/one-task/build-release.mjs), and who may build and check it. The
// build itself runs on CI only; here its list is held against what the one-task command can really reach.
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gitBash } from '../../engine/apps/gitBash.js'
import { ARCHIVE, buildRefusal, isLeftOut, releaseList } from '../one-task/build-release.mjs'
import { bunFlags, bunfig, launcher } from '../one-task/launcher.mjs'
import { CHECK_FILES, buildWithOneRetry, driverExitCode, keepRelease, refusal } from '../one-task/run-container-check.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const list = releaseList()

describe('what the release holds', () => {
  it('the command, the launcher, the runtime, the packages and what the engine reads beside its code', () => {
    expect(list).toEqual(expect.arrayContaining([
      'cynco-one-task', 'bin/bun', 'bunfig.toml', 'VERSION', 'LICENSE', 'package.json', 'node_modules/',
      'engine/oneTask.ts', 'engine/profiles/templates/default.yaml', 'engine/skills/builtins/tdd/SKILL.md',
    ]))
  })

  it('no test, no fixture and nothing of the repository outside engine/', () => {
    expect(list.filter(f => /__tests__|fixtures\/|\.test\.|(^|\/)tests\/|(^|\/)test_/.test(f))).toEqual([])
    expect(list.filter(f => !f.startsWith('engine/'))).toEqual(['LICENSE', 'VERSION', 'bin/bun', 'bunfig.toml', 'cynco-one-task', 'node_modules/', 'package.json'])
    // Two that only sound like tests are the engine's own.
    expect(isLeftOut('engine/bestOfN/testDetector.ts')).toBe(false)
    expect(list).toContain('engine/vsm/testDrivenGov.ts')
  })

  it('not the data only a test reads, and not the package documents; the skills the engine does read stay', () => {
    // Both are in the repository, so their absence from the list is the filter's work.
    for (const f of ['engine/tools/bashEffect.vectors.json', 'engine/tools/CLAUDE.md']) {
      expect(existsSync(join(ROOT, f)), f).toBe(true)
      expect(list, f).not.toContain(f)
    }
    expect(list.filter(f => f.endsWith('CLAUDE.md'))).toEqual([])
    expect(list.filter(f => f.endsWith('SKILL.md')).length).toBeGreaterThan(5)
  })

  it('`--list` prints that list and builds nothing', () => {
    const r = spawnSync('bun', ['--no-install', join(ROOT, 'scripts/one-task/build-release.mjs'), '--list'], { cwd: ROOT, encoding: 'utf8', windowsHide: true })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout.trim().split(/\r?\n/)).toEqual(list)
  }, 30_000)

  it('every file the one-task command can import is in it, and every package is one of production\'s', () => {
    const packed = new Set(list)
    const packages = Object.keys(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).dependencies)
    const builtin = new Set([...builtinModules, 'bun', 'bun:sqlite', 'bun:ffi', 'bun:jsc'])
    const seen = new Set()
    const missing = []
    const foreign = new Map()
    const queue = ['engine/oneTask.ts']
    while (queue.length) {
      const file = queue.pop()
      if (seen.has(file)) continue
      seen.add(file)
      if (!packed.has(file)) missing.push(file)
      if (!/\.(ts|mjs|js)$/.test(file)) continue
      // Static imports, re-exports, `await import('x')` and `require('x')`. Reads too much (text that only looks like an
      // import), so a path that names no file is passed over, and a package name must look like one.
      for (const m of readFileSync(join(ROOT, file), 'utf8').matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"]([^'"\n]+)['"]/g)) {
        const spec = m[1]
        if (!spec.startsWith('.')) {
          const name = spec.replace(/^node:/, '').split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/')
          if (/^(@[\w-]+\/)?[a-z][\w:.-]*$/.test(name) && !builtin.has(name) && !packages.includes(name)) foreign.set(name, file)
          continue
        }
        const at = posix.join(dirname(file), spec)
        const found = [at, at.replace(/\.js$/, '.ts'), `${at}.ts`, `${at}/index.ts`].find(p => existsSync(join(ROOT, p)) && statSync(join(ROOT, p)).isFile())
        if (found) queue.push(found)
      }
    }
    // A floor, so that a pattern that stopped matching cannot pass as "nothing missing".
    expect(seen.size).toBeGreaterThan(300)
    expect(missing).toEqual([])
    // The vendored library's own name, in its header comment.
    foreign.delete('@cybernetics/core')
    expect([...foreign]).toEqual([])
  })
})

describe('the launcher', () => {
  const dirs = []
  afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })

  it('run by a real sh, finds its folder by its own path, through a link, and through a link to a link', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cynco-launcher-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'install'))
    mkdirSync(join(dir, 'bin'))
    writeFileSync(join(dir, 'install', 'cynco-one-task'), launcher)
    writeFileSync(join(dir, 'install', 'VERSION'), 'cynco of the test\n')
    const sh = process.platform === 'win32' ? gitBash() : '/bin/sh'
    expect(sh, 'no Git for Windows, whose sh runs the launcher here').toBeTruthy()
    // One link with a whole path and one with a path beside it. Git's sh makes links of its own that need no right.
    const script = 'ln -s "$PWD/install/cynco-one-task" bin/whole && ln -s whole bin/beside && '
      + 'for f in install/cynco-one-task bin/whole bin/beside; do sh "$f" --version || echo "failed: $f"; done'
    const r = spawnSync(sh, ['-c', script], { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...process.env, MSYS: 'winsymlinks:sys' } })
    expect(r.stdout.trim().split(/\r?\n/), r.stderr).toEqual(Array(3).fill('cynco of the test'))
  }, 30_000)

  it('is LF, starts with sh, and keeps the task folder\'s .env and bunfig.toml out of the harness', () => {
    expect(launcher.startsWith('#!/bin/sh\n')).toBe(true)
    expect(launcher + bunfig).not.toContain('\r')
    expect(launcher).toContain('exec "$here/bin/bun" "--no-install" "--no-env-file" "--config=$here/bunfig.toml" "$here/engine/oneTask.ts" "$@"')
    // The flags the container check tries against the traps are these very ones.
    expect(bunFlags('/i')).toEqual(['--no-install', '--no-env-file', '--config=/i/bunfig.toml'])
  })
})

describe('who may build it and check it', () => {
  const ci = { platform: 'linux', arch: 'x64', bun: '1.3.13' }

  it('the build: Linux x64 under Bun, and nowhere else', () => {
    expect(buildRefusal(ci)).toBeNull()
    expect(buildRefusal({ ...ci, platform: 'win32' })).toContain('this is win32 x64')
    expect(buildRefusal({ ...ci, arch: 'arm64' })).toContain('this is linux arm64')
    expect(buildRefusal({ ...ci, bun: undefined })).toContain('run it with Bun')
  })

  it('the check: refused off Linux and in WSL without asking Docker anything, and where no Docker answers', () => {
    let asked = 0
    const at = (more) => refusal({ ...ci, procVersion: () => 'Linux version 6.8.0-azure', dockerAnswers: () => { asked++; return true }, ...more })
    expect(at({ platform: 'win32' })).toContain('this is win32')
    expect(at({ procVersion: () => 'Linux version 5.15-microsoft-standard-WSL2' })).toContain('this is WSL')
    expect(asked).toBe(0)
    expect(at({})).toBeNull()
    expect(asked).toBe(1)
    expect(at({ dockerAnswers: () => false })).toContain('does not start one')
  })

  it('the driver exits 0 only for a container that exited 0 and a check that wrote its summary', () => {
    expect(driverExitCode(0, true)).toBe(0)
    expect(driverExitCode(1, true)).toBe(1)
    expect(driverExitCode(137, true)).toBe(1)
    expect(driverExitCode(0, false)).toBe(1)
  })

  it('an image that does not build is tried once more, in the time that is left', () => {
    let at = 0
    const tries = (codes, each) => {
      at = 0
      const limits = []
      const code = buildWithOneRetry((limit) => { limits.push(limit); at += each; return codes[limits.length - 1] }, 1000, () => at)
      return { code, limits }
    }
    expect(tries([0], 100)).toEqual({ code: 0, limits: [1000] })
    expect(tries([1, 0], 100)).toEqual({ code: 0, limits: [1000, 900] })
    expect(tries([1, 2, 0], 100)).toEqual({ code: 2, limits: [1000, 900] })
    expect(tries([1, 0], 1000)).toEqual({ code: 1, limits: [1000] })
  })

  it('the release is kept beside the logs, with its hash, before the build folder is removed', () => {
    const work = mkdtempSync(join(tmpdir(), 'cynco-keep-release-'))
    try {
      const context = join(work, 'context')
      mkdirSync(context)
      const bytes = Buffer.from([0x1f, 0x8b, 0, 255, 10, 13])
      writeFileSync(join(context, ARCHIVE), bytes)
      writeFileSync(join(context, `${ARCHIVE}.sha256`), `abc  ${ARCHIVE}\n`)
      const kept = keepRelease(context, work)
      rmSync(context, { recursive: true })
      expect(kept).toEqual({ archive: join(work, 'release', ARCHIVE), sha256File: join(work, 'release', `${ARCHIVE}.sha256`) })
      expect(readFileSync(kept.archive).equals(bytes)).toBe(true)
      expect(readFileSync(kept.sha256File, 'utf8')).toBe(`abc  ${ARCHIVE}\n`)
    } finally {
      rmSync(work, { recursive: true, force: true, maxRetries: 5 })
    }
  })

  it('a build folder without the archive is an error that names the file', () => {
    const work = mkdtempSync(join(tmpdir(), 'cynco-keep-release-'))
    try {
      expect(() => keepRelease(join(work, 'context'), work)).toThrow(ARCHIVE)
      expect(() => keepRelease(join(work, 'context'), work)).toThrow('is not in the build folder')
    } finally {
      rmSync(work, { recursive: true, force: true, maxRetries: 5 })
    }
  })

  it('the driver keeps it once the image was built, whatever the check then says, and CI uploads that folder', () => {
    const driver = readFileSync(join(ROOT, 'scripts/one-task/run-container-check.mjs'), 'utf8')
    const main = driver.slice(driver.indexOf('function main('))
    const at = (text) => { const i = main.indexOf(text); expect(i, text).toBeGreaterThan(-1); return i }
    expect(at('buildWithOneRetry(')).toBeLessThan(at('keepRelease(context, work)'))
    expect(at('keepRelease(context, work)')).toBeLessThan(at("docker(['run'"))
    const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n')
    expect(ci).toMatch(/if: success\(\)\n\s+with:\n\s+name: one-task-release\n\s+path: \$\{\{ runner\.temp \}\}\/one-task\/release\n\s+retention-days: 14\n/)
  })

  it('the image is given every file the check imports, and the Dockerfile names the archive the build makes', () => {
    const sources = CHECK_FILES.filter(f => f.endsWith('.mjs')).map(f => readFileSync(join(ROOT, 'scripts/one-task', f), 'utf8')).join('\n')
    for (const m of sources.matchAll(/['"]\.\/([\w-]+\.(?:mjs|json))['"]/g)) expect(CHECK_FILES).toContain(m[1])
    expect(CHECK_FILES.every(f => existsSync(join(ROOT, 'scripts/one-task', f)))).toBe(true)
    expect(readFileSync(join(ROOT, 'scripts/one-task/Dockerfile'), 'utf8')).toContain('sha256sum --check --strict cynco-one-task-linux-x64.tar.gz.sha256')
  })
})
