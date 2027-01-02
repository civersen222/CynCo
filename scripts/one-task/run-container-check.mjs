// The host's side of the one-task container check: build the release, build the image, run it with no network,
// hand out the logs and exit with the check's code (docs/decisions/2026-12-05-harness-leaderboard-plan.md, "How
// step 1 is checked"). CI's job "one task in a Linux container (no model)" runs it:
//
//   bun --no-install scripts/one-task/run-container-check.mjs --work <folder>
//
// The logs are in <folder>/logs afterwards, and the release that was checked, with its .sha256, in
// <folder>/release. Exit codes: 0 passed; 1 the check failed, or something in it did;
// 2 refused. It refuses anywhere but a Linux machine with a running Docker Engine, starts nothing when it
// refuses, and never tries to start Docker: Docker does not run on the owner's PC.
import { spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ARCHIVE, buildRefusal, buildRelease } from './build-release.mjs'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const IMAGE = 'cynco-one-task-check'
const CONTAINER = 'cynco-one-task-check-run'
/** What the check needs inside the container; the rest of this folder is the host's. */
export const CHECK_FILES = ['container-check.mjs', 'stand-in-server.mjs', 'evaluate.mjs', 'launcher.mjs', 'baseline.json']
// Together with the release's own npm and tar limits these stay under the CI job's 20 minutes. The image's limit
// is for both tries of its build.
const IMAGE_LIMIT_MS = 420_000
const RUN_LIMIT_MS = 300_000

/**
 * Why the check cannot run here, as one sentence, or null. Docker is asked only on a Linux that is not WSL,
 * where the docker command may be Docker Desktop's.
 */
export function refusal({ platform, arch, bun, procVersion, dockerAnswers }) {
  const release = buildRefusal({ platform, arch, bun })
  if (release) return release
  if (/microsoft|wsl/i.test(procVersion())) return 'this is WSL, and the check runs only on a Linux machine with Docker Engine'
  if (!dockerAnswers()) return 'no Docker Engine answers here, and this script does not start one'
  return null
}

function docker(args, timeout) {
  const r = spawnSync('docker', args, { stdio: 'inherit', timeout })
  if (r.error?.code === 'ETIMEDOUT') throw new Error(`docker ${args[0]} did not finish in ${Math.round(timeout / 1000)} s and was stopped`)
  if (r.error) throw r.error
  return r.status ?? 1
}

/**
 * Build the image, and once more when it fails: what fails in it is most often the Debian mirror. Both tries share
 * one limit. `build` is given the time left and returns an exit code; one that runs out of time throws, and is not
 * tried again. Returns the last exit code.
 */
export function buildWithOneRetry(build, limitMs, now = Date.now) {
  const until = now() + limitMs
  const first = build(limitMs)
  const left = until - now()
  if (first === 0 || left <= 0) return first
  console.log(`[one-task check] the image did not build (exit ${first}); trying once more`)
  return build(left)
}

/** This script's exit code: the container's 0 counts only when the check got as far as writing its summary. */
export function driverExitCode(containerCode, summaryWritten) {
  return containerCode === 0 && summaryWritten ? 0 : 1
}

/** The folder docker builds from: the Dockerfile, the release and the check's scripts, and nothing else. */
function makeContext(context) {
  mkdirSync(join(context, 'check'), { recursive: true })
  copyFileSync(join(HERE, 'Dockerfile'), join(context, 'Dockerfile'))
  for (const f of CHECK_FILES) copyFileSync(join(HERE, f), join(context, 'check', f))
  buildRelease(context)
}

/**
 * Copy the release and its .sha256 out of the build folder, which the driver deletes, into <work>/release. The file
 * a run elsewhere installs is then the very one this check installed.
 */
export function keepRelease(contextDir, workDir) {
  const names = [ARCHIVE, `${ARCHIVE}.sha256`]
  for (const name of names) if (!existsSync(join(contextDir, name))) throw new Error(`${name} is not in the build folder ${contextDir}`)
  const folder = join(workDir, 'release')
  mkdirSync(folder, { recursive: true })
  const [archive, sha256File] = names.map((name) => {
    copyFileSync(join(contextDir, name), join(folder, name))
    return join(folder, name)
  })
  return { archive, sha256File }
}

function main(argv) {
  const i = argv.indexOf('--work')
  const given = i === -1 ? undefined : argv[i + 1]
  if (!given) {
    console.error('usage: bun --no-install scripts/one-task/run-container-check.mjs --work <folder>')
    return 2
  }
  const why = refusal({
    platform: process.platform, arch: process.arch, bun: process.versions.bun,
    procVersion: () => readFileSync('/proc/version', 'utf8'),
    dockerAnswers: () => spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { timeout: 30_000 }).status === 0,
  })
  if (why) {
    console.error(`[one-task check] refused: ${why}`)
    return 2
  }
  const work = resolve(given)
  const context = join(work, 'context')
  const logs = join(work, 'logs')
  if (existsSync(context) || existsSync(logs)) {
    console.error(`[one-task check] refused: ${work} holds an earlier check; give a new folder`)
    return 2
  }
  mkdirSync(logs, { recursive: true })
  makeContext(context)

  if (buildWithOneRetry(left => docker(['build', '-t', IMAGE, context], left), IMAGE_LIMIT_MS) !== 0) throw new Error('the image did not build: the release does not install, or the Debian mirror did not answer')
  keepRelease(context, work)
  let code
  try {
    // --init: a process the run leaves behind is collected when it ends, as on any machine with an init.
    code = docker(['run', '--rm', '--init', '--network', 'none', '--name', CONTAINER, '-v', `${logs}:/logs/agent`, IMAGE], RUN_LIMIT_MS)
  } catch (e) {
    // The limit ends the docker command, not the container it started.
    spawnSync('docker', ['rm', '-f', CONTAINER], { timeout: 30_000 })
    throw e
  }
  const summary = join(logs, 'check-summary.md')
  const written = existsSync(summary)
  if (!written) console.error(`[one-task check] the check wrote no summary (docker run exited ${code}): it did not get as far as judging the run`)
  if (written && process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, readFileSync(summary, 'utf8'))
  rmSync(context, { recursive: true, force: true })
  return driverExitCode(code, written)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let code = 1
  try {
    code = main(process.argv.slice(2))
  } catch (e) {
    console.error(`[one-task check] failed: ${e.message}`)
  }
  process.exit(code)
}
