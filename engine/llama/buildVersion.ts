/**
 * The llama.cpp build a model's descriptor names (`llama_build`), asked of the binary that will run
 * instead of assumed from the folder it sits in. `readServerVersion` runs `<binary> --version` with its
 * process tree owned and a cap (a binary that hangs is ended, never waited on); `parseServerBuild` reads
 * the build number from its answer (the commit is never compared); `buildRefusal` is the sentence
 * bootstrap refuses with when the two differ, or when the binary could not be asked or read.
 * Bootstrap loads this module only for a model with a descriptor that names a build: a folder without
 * `model.yaml` runs no `--version`.
 */
import { execFile } from 'child_process'
import { dirname } from 'path'
import { ownedExec, ownProcessTree } from '../processTree.js'
import { pathWithBinDir } from './processManager.js'
import { MODEL_DESCRIPTOR_FILE } from './modelDescriptor.js'

/** How long `--version` may take before its process tree is ended. */
export const VERSION_CAP_MS = 20_000

/** How much of an answer to `--version` is read; a longer one ends the program (exec's `maxBuffer`). */
const VERSION_ANSWER_MAX_BYTES = 1024 * 1024

/**
 * A failed answer carries `timedOut` only when the binary did not answer within the cap: the one failure that may
 * pass by itself (a disk or a virus scan slow on a new binary), which bootstrap does not page as standing.
 */
export type VersionAnswer = { ok: true; text: string } | { ok: false; why: string; timedOut?: true }

/** 'version: 9529 (96fbe0039)' -> 'b9529'; 'version: 1.1.0-dev (build 12973, commit 59b716523)' -> 'b12973'; else null. */
export function parseServerBuild(text: string): string | null {
  const line = versionLine(text)
  if (line === null) return null
  const rest = line.slice('version:'.length).trim()
  const tagged = /\(build (\d+)/.exec(rest)
  if (tagged) return `b${tagged[1]}`
  const leading = /^(\d+) \(/.exec(rest)
  return leading ? `b${leading[1]}` : null
}

/** The first line of an answer that starts with `version:`, trimmed; null when there is none. */
function versionLine(text: string): string | null {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('version:')) return line
  }
  return null
}

/** Runs `<binary> --version` owned and capped; stdout and stderr together. Never throws. */
export async function readServerVersion(binaryPath: string, o: { capMs?: number; argv?: string[] } = {}): Promise<VersionAnswer> {
  const capMs = o.capMs ?? VERSION_CAP_MS
  const binDir = dirname(binaryPath)
  let r
  try {
    r = await ownedExec(
      callback => execFile(binaryPath, o.argv ?? ['--version'], {
        cwd: binDir,
        env: { ...process.env, PATH: pathWithBinDir(process.env.PATH, binDir) },
        encoding: 'utf-8',
        windowsHide: true,
        maxBuffer: VERSION_ANSWER_MAX_BYTES,
      }, callback),
      { capMs, own: ownProcessTree },
    )
  } catch (e) {
    // ownedExec rejects only when the start itself threw: nothing ran.
    return { ok: false, why: `could not be started (${(e as Error).message})` }
  }
  if (r.timedOut) return { ok: false, why: `did not answer within ${capMs} ms; it was ended`, timedOut: true }
  // exec ended it for printing more than it reads: it started, and answered at length.
  if (r.overran) return { ok: false, why: `its answer to --version was longer than ${VERSION_ANSWER_MAX_BYTES / 2 ** 20} MiB; it was ended` }
  const err = r.err as (Error & { code?: unknown }) | null
  // A string code is the start's own failure (ENOENT, EACCES, ...); a numeric one is the program's
  // exit status, and what it printed is still its answer.
  if (err && typeof err.code === 'string') return { ok: false, why: `could not be started (${err.code})` }
  return { ok: true, text: `${r.stdout}\n${r.stderr}` }
}

/**
 * Null when the binary reports `wanted`; otherwise the whole refusal sentence. `pinned`: the descriptor names no
 * llama_build and `wanted` is the pinned build (`LLAMA_CPP_BUILD`), which runs from bin-brain or bin, not bin-<build>.
 */
export function buildRefusal(o: { binaryPath: string; wanted: string; descriptorFile: string; answer: VersionAnswer; pinned?: boolean }): string | null {
  const server = `LOCALCODE_LLAMA_SERVER, when set, must name a llama-server of build ${o.wanted}`
  const todo = o.pinned
    ? `put a llama-server of build ${o.wanted} in the bin-brain or bin folder of the CynCo home, or name the build it runs on as llama_build in ${o.descriptorFile}; ${server}`
    : `install build ${o.wanted} in the bin-${o.wanted} folder of the CynCo home, or correct llama_build in ${o.descriptorFile}; ${server}`
  const says = o.pinned
    ? `${MODEL_DESCRIPTOR_FILE} at ${o.descriptorFile} names no llama_build, so the pinned build ${o.wanted} is wanted`
    : `${MODEL_DESCRIPTOR_FILE} at ${o.descriptorFile} says llama_build: ${o.wanted}`
  if (!o.answer.ok) {
    return `llama-server at ${o.binaryPath} could not be asked its build (${o.answer.why}), and ${says}: ${todo}`
  }
  const build = parseServerBuild(o.answer.text)
  if (build === o.wanted) return null
  if (build === null) {
    const shown = (o.answer.text.trim().split(/\r?\n/)[0] ?? '').slice(0, 200)
    return `llama-server at ${o.binaryPath} answered --version with "${shown}": its answer could not be read as a build, and ${says}: ${todo}`
  }
  return `llama-server at ${o.binaryPath} reports build ${build} ("${versionLine(o.answer.text)}"), but ${says}: ${todo}`
}

/** The answer's `version:` line, for the log line that says the build was verified. */
export function serverVersionLine(answer: VersionAnswer): string | null {
  return answer.ok ? versionLine(answer.text) : null
}
