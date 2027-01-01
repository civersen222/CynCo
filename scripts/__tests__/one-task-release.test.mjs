// What the one-file Linux build packs (scripts/one-task/build-release.mjs), and who may build and check it. The
// build itself runs on CI only; here its list is held against what the one-task command can really reach.
import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildRefusal, bunfig, isTestOnly, launcher, releaseList } from '../one-task/build-release.mjs'
import { CHECK_FILES, refusal } from '../one-task/run-container-check.mjs'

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
    expect(isTestOnly('engine/bestOfN/testDetector.ts')).toBe(false)
    expect(list).toContain('engine/vsm/testDrivenGov.ts')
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
  it('is LF, starts with sh, and keeps the task folder\'s .env and bunfig.toml out of the harness', () => {
    expect(launcher.startsWith('#!/bin/sh\n')).toBe(true)
    expect(launcher + bunfig).not.toContain('\r')
    expect(launcher).toContain('exec "$here/bin/bun" --no-install --no-env-file --config="$here/bunfig.toml" "$here/engine/oneTask.ts" "$@"')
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

  it('the image is given every file the check imports, and the Dockerfile names the archive the build makes', () => {
    const check = readFileSync(join(ROOT, 'scripts/one-task/container-check.mjs'), 'utf8')
    for (const m of check.matchAll(/['"]\.\/([\w-]+\.(?:mjs|json))['"]/g)) expect(CHECK_FILES).toContain(m[1])
    expect(CHECK_FILES.every(f => existsSync(join(ROOT, 'scripts/one-task', f)))).toBe(true)
    expect(readFileSync(join(ROOT, 'scripts/one-task/Dockerfile'), 'utf8')).toContain('sha256sum --check --strict cynco-one-task-linux-x64.tar.gz.sha256')
  })
})
