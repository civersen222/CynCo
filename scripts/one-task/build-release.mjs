// The Linux build of CynCo in one file: cynco-one-task-linux-x64.tar.gz and its .sha256, the shape the Harness
// Leaderboard installs a harness from (docs/decisions/2026-12-05-harness-leaderboard-plan.md, step 1). Nothing
// is published: CI builds it, installs it into a clean container and runs one task there.
//
//   bun --no-install scripts/one-task/build-release.mjs --out <folder>   on Linux x64, with npm and the network
//   bun --no-install scripts/one-task/build-release.mjs --list           anywhere: what it would pack, building nothing
//
// What is in it, unpacked straight into the install folder (the archive has no folder of its own on top):
//   cynco-one-task   the launcher (POSIX sh); `--version` prints VERSION
//   bin/bun          the Bun that runs this script
//   bunfig.toml      the release's own Bun settings (see `launcher`)
//   engine/          git's list of engine/ without the tests and what only they read
//   node_modules/    the production packages, `npm ci` from the lock file, no install scripts run
//   package.json, VERSION, LICENSE
//
// engine/ needs nothing from outside itself and node_modules on this path: every file `engine/oneTask.ts` can
// reach is under engine/ (scripts/__tests__/one-task-release.test.mjs follows the imports), the grammars and
// sqlite-vec's library are resolved from node_modules, and the profile template and built-in skills are beside
// their code. The three imports of scripts/ in the engine are the dashboard's, which a one-task run never loads.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ARCHIVE = 'cynco-one-task-linux-x64.tar.gz'
const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const COPIED = ['package.json', 'LICENSE']

/** Tests, their fixtures, and the one data file only a test reads. */
const TEST_ONLY = [
  /(^|\/)__tests__\//,
  /^engine\/cybernetics-core\/tests\//,
  /\.test\.(ts|mjs|js)$/,
  /(^|\/)test_[^/]*\.py$/,
  /^engine\/tools\/bashEffect\.vectors\.json$/,
]
export const isTestOnly = (path) => TEST_ONLY.some(r => r.test(path))

/**
 * The launcher. It answers `--version` itself and otherwise becomes the release's Bun on the one-task command,
 * in the folder it was called from, which is the task's. Two flags keep that folder's own files out of the
 * harness: started in a folder, Bun reads its `.env` into the environment and runs what its `bunfig.toml`
 * preloads (both measured with Bun 1.3.13 on 2027-01-01), and a task's repository may hold either.
 */
export const launcher = [
  '#!/bin/sh',
  '# CynCo, one task: the task on stdin, work in the current folder until it is done, exit.',
  'here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P) || exit 2',
  'if [ "${1:-}" = "--version" ]; then',
  '  exec cat "$here/VERSION"',
  'fi',
  'exec "$here/bin/bun" --no-install --no-env-file --config="$here/bunfig.toml" "$here/engine/oneTask.ts" "$@"',
  '',
].join('\n')

/** The release's Bun settings: no package is ever fetched, and the task folder's settings are not read. */
export const bunfig = ['[install]', 'auto = "disable"', ''].join('\n')

/** What the build makes itself, so git does not list it. */
const generated = (version) => ({ 'cynco-one-task': launcher, 'bunfig.toml': bunfig, VERSION: version })

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.error?.message ?? r.stderr}`)
  return r.stdout
}

/** The repository's files that go into the release: git's list, so nothing a checkout merely has lying in it. */
export function repositoryFiles(root = ROOT) {
  const files = git(root, ['ls-files', '-z', '--', 'engine', ...COPIED]).split('\0').filter(Boolean)
  const kept = files.filter(f => !isTestOnly(f)).sort()
  for (const needed of ['engine/oneTask.ts', ...COPIED]) {
    if (!kept.includes(needed)) throw new Error(`git does not list ${needed}, which the release cannot be without`)
  }
  return kept
}

/** Everything the release holds, with the two parts that are not single files named as folders. */
export function releaseList(root = ROOT) {
  return [...Object.keys(generated('')), 'bin/bun', ...repositoryFiles(root), 'node_modules/'].sort()
}

/** Why this machine cannot build the release, or null. */
export function buildRefusal({ platform, arch, bun }) {
  if (platform !== 'linux' || arch !== 'x64') return `the release holds the Bun that builds it, so it is built on Linux x64 only, and this is ${platform} ${arch}`
  if (!bun) return 'run it with Bun (bun --no-install scripts/one-task/build-release.mjs): the release holds the Bun that runs this script'
  return null
}

function run(program, args, opts) {
  const r = spawnSync(program, args, { stdio: 'inherit', ...opts })
  if (r.status !== 0) throw new Error(`${program} ${args[0]} failed (${r.error?.message ?? r.signal ?? `exit ${r.status}`})`)
}

/** Build the release into `out` and return the archive's path and hash. Linux x64 under Bun only. */
export function buildRelease(out, { root = ROOT, npmTimeoutMs = 150_000 } = {}) {
  const refusal = buildRefusal({ platform: process.platform, arch: process.arch, bun: process.versions.bun })
  if (refusal) throw new Error(refusal)
  const commit = git(root, ['rev-parse', 'HEAD']).trim()
  const when = git(root, ['log', '-1', '--format=%ct']).trim()
  const version = `cynco ${JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version} (${commit})\n`

  const stage = mkdtempSync(join(tmpdir(), 'cynco-release-'))
  try {
    for (const f of [...repositoryFiles(root), 'package-lock.json']) {
      mkdirSync(dirname(join(stage, f)), { recursive: true })
      copyFileSync(join(root, f), join(stage, f))
    }
    run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: stage, timeout: npmTimeoutMs })
    rmSync(join(stage, 'package-lock.json'))
    for (const [name, text] of Object.entries(generated(version))) writeFileSync(join(stage, name), text)
    chmodSync(join(stage, 'cynco-one-task'), 0o755)
    mkdirSync(join(stage, 'bin'))
    copyFileSync(process.execPath, join(stage, 'bin', 'bun'))
    chmodSync(join(stage, 'bin', 'bun'), 0o755)

    mkdirSync(out, { recursive: true })
    const archive = join(out, ARCHIVE)
    // The same commit and packages give the same listing: sorted, one owner, the commit's own time.
    run('tar', ['--sort=name', `--mtime=@${when}`, '--owner=0', '--group=0', '--numeric-owner', '-I', 'gzip -n', '-cf', archive,
      '-C', stage, ...readdirSync(stage).sort()], { timeout: 120_000 })
    const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex')
    writeFileSync(`${archive}.sha256`, `${sha256}  ${ARCHIVE}\n`)
    return { archive, sha256, bytes: statSync(archive).size, version: version.trim() }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

function main(argv) {
  if (argv.includes('--list')) {
    console.log(releaseList().join('\n'))
    return 0
  }
  const i = argv.indexOf('--out')
  const out = i === -1 ? undefined : argv[i + 1]
  if (!out) {
    console.error('usage: bun --no-install scripts/one-task/build-release.mjs --out <folder> | --list')
    return 2
  }
  const refusal = buildRefusal({ platform: process.platform, arch: process.arch, bun: process.versions.bun })
  if (refusal) {
    console.error(`[release] refused: ${refusal}`)
    return 2
  }
  const made = buildRelease(resolve(out))
  console.log(`[release] ${made.version}: ${made.archive}, ${(made.bytes / 1e6).toFixed(1)} MB, sha256 ${made.sha256}`)
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
