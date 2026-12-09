// The two described models of the CynCo PC as they were installed on 2026-12-08, laid out in a temp
// folder: a CynCo home with one profile each and the binaries folders side by side (bin, bin-brain,
// bin-b12973), and a models folder outside it with each model's shipped descriptor as its model.yaml.
// No model and no llama-server: a weights file is a GGUF header and nothing else, and a "binary" is a
// text file holding the line the real one answers `--version` with (measured 2026-12-04,
// engine/llama/CLAUDE.md), which a test's `readServerVersion` stand-in reads back.
//
// Shared by the ledger row's test (F303), the descriptor check's (F304) and the smoke campaign's (F305).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LLAMA_SERVER_BINARY } from '../../../engine/llama/binaryManager.js'
import { ggufBytes, QWEN38_HEADER, QWEN4_HEADER } from '../../../engine/__tests__/helpers/ggufBytes.js'

const REPO = fileURLToPath(new URL('../../..', import.meta.url))

/** A descriptor as the repository ships it (engine/llama/descriptors/<name>.yaml). */
export const shippedDescriptor = (name) => readFileSync(join(REPO, 'engine', 'llama', 'descriptors', `${name}.yaml`), 'utf8')

export const Q38 = { profile: 'qwen38', model: 'qwen3.8-27b-nvfp4', gguf: 'Qwen3.8-27B-NVFP4-MTP-VERY-HIGH.gguf', build: 'b9529', header: QWEN38_HEADER }
export const Q4 = { profile: 'qwen4', model: 'qwen4-35b-a3b', gguf: 'Qwen4-35B-A3B-Q4_K_M.gguf', build: 'b12973', header: QWEN4_HEADER }

/** The Qwen3.8 profile: the keys the owner's profile sets that a start reads. */
export const Q38_PROFILE = [
  `name: ${Q38.profile}`,
  'provider: llama-cpp',
  `model: ${Q38.model}`,
  `model_file: ${Q38.gguf}`,
  'context_length: 131072',
  'runtime:',
  '  chat_template_kwargs: { reasoning_effort: medium }',
  '',
].join('\n')
/** The Qwen4 profile is the repository's own example (README, "Adding a model"). */
export const Q4_PROFILE = readFileSync(join(REPO, 'docs', 'serving', 'qwen4-35b-a3b.profile.yaml'), 'utf8')

/** What the llama-server of a binaries folder answers to --version. */
export function versionLineOf(bin) {
  const n = /^bin-b(\d+)$/.exec(bin)?.[1]
  return !n || n === '9529' ? 'version: 9529 (96fbe0039)' : `version: 1.1.0-dev (build ${n}, commit 59b716523)`
}

/** `readServerVersion` for a stand-in binary: its content is its answer. */
export const readStandInVersion = async (binaryPath) => ({ ok: true, text: readFileSync(binaryPath, 'utf8') })

const worlds = []

/**
 * Lays the world out and answers its paths. `bins`: the binaries folders that exist. `descriptors`: the
 * model.yaml text per model name (`null` = none); the shipped one when a model is not named.
 * `profiles`: extra or replacing profile texts by name.
 */
export function twoModelWorld({ bins = ['bin', 'bin-brain', 'bin-b12973'], descriptors = {}, profiles = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cynco-two-models-'))
  worlds.push(root)
  const home = join(root, 'home'), models = join(root, 'models')
  for (const m of [Q38, Q4]) {
    const dir = join(models, m.model)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, m.gguf), ggufBytes(m.header))
    const text = m.model in descriptors ? descriptors[m.model] : shippedDescriptor(m.model)
    if (text !== null) writeFileSync(join(dir, 'model.yaml'), text)
  }
  for (const bin of bins) {
    mkdirSync(join(home, bin), { recursive: true })
    writeFileSync(join(home, bin, LLAMA_SERVER_BINARY), versionLineOf(bin))
  }
  mkdirSync(join(home, 'profiles'), { recursive: true })
  for (const [name, text] of Object.entries({ [Q38.profile]: Q38_PROFILE, [Q4.profile]: Q4_PROFILE, ...profiles })) {
    writeFileSync(join(home, 'profiles', `${name}.yaml`), text)
  }
  return { root, home, models, modelDir: (m) => join(models, m.model), binary: (bin) => join(home, bin, LLAMA_SERVER_BINARY) }
}

/** The variables a start under this world reads; every one is put back by `restoreEnv`. */
const WORLD_KEYS = ['CYNCO_HOME', 'LOCALCODE_MODELS_DIR', 'LOCALCODE_PROFILE', 'LOCALCODE_LLAMA_SERVER', 'LOCALCODE_MODEL_PATH', 'LOCALCODE_MODEL', 'LOCALCODE_PROVIDER', 'LOCALCODE_CONTEXT_LENGTH']
let saved = null

/** Points this process at the world, on the named profile (null: none named); `extra` sets or (undefined) clears more of the keys. */
export function enterWorld(world, profile, extra = {}) {
  if (saved === null) saved = Object.fromEntries(WORLD_KEYS.map(k => [k, process.env[k]]))
  for (const k of WORLD_KEYS) delete process.env[k]
  Object.assign(process.env, { CYNCO_HOME: world.home, LOCALCODE_MODELS_DIR: world.models }, profile ? { LOCALCODE_PROFILE: profile } : {})
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
}

/** Puts the environment back and removes every world made since the last call (an afterEach). */
export function leaveWorlds() {
  if (saved !== null) {
    for (const k of WORLD_KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    saved = null
  }
  for (const r of worlds.splice(0)) rmSync(r, { recursive: true, force: true })
}
