// The described models of the CynCo PC, laid out in a temp folder: a CynCo home with one profile a
// model and the binaries folders side by side (bin, bin-brain, bin-b12973), and a models folder outside
// it with each model's descriptor as its model.yaml. Two were installed on 2026-12-08 (Qwen3.8 on
// b9529, Qwen4 at Q4_K_M on b12973) and are laid out by default with the descriptors the repository
// ships; a third arrived that evening (Qwen4 at NVFP4, a second file of the same model in a folder of
// its own, on the same build), and a test that wants it asks for it. Nothing reads a fixed number of
// models: a world is whatever list it is given.
//
// No model and no llama-server: a weights file is a GGUF header and nothing else, and a "binary" is a
// text file holding the line the real one answers `--version` with (measured 2026-12-04,
// engine/llama/CLAUDE.md), which a test's `readServerVersion` stand-in reads back.
//
// Shared by the ledger row's test (F303), the descriptor check's (F304) and the smoke campaign's (F305).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LLAMA_SERVER_BINARY } from '../../../engine/llama/binaryManager.js'
import { ggufBytes, QWEN38_HEADER, QWEN4_HEADER } from '../../../engine/__tests__/helpers/ggufBytes.js'

const REPO = fileURLToPath(new URL('../../..', import.meta.url))
const shippedFile = (name) => join(REPO, 'engine', 'llama', 'descriptors', `${name}.yaml`)

/** A descriptor as the repository ships it (engine/llama/descriptors/<name>.yaml). */
export const shippedDescriptor = (name) => readFileSync(shippedFile(name), 'utf8')

/** The Qwen3.8 profile: the keys the owner's profile sets that a start reads. */
export const Q38_PROFILE = [
  'name: qwen38',
  'provider: llama-cpp',
  'model: qwen3.8-27b-nvfp4',
  'model_file: Qwen3.8-27B-NVFP4-MTP-VERY-HIGH.gguf',
  'context_length: 131072',
  'runtime:',
  '  chat_template_kwargs: { reasoning_effort: medium }',
  '',
].join('\n')
/** The Qwen4 profile is the repository's own example (README, "Adding a model"). */
export const Q4_PROFILE = readFileSync(join(REPO, 'docs', 'serving', 'qwen4-35b-a3b.profile.yaml'), 'utf8')

export const Q38 = { profile: 'qwen38', model: 'qwen3.8-27b-nvfp4', gguf: 'Qwen3.8-27B-NVFP4-MTP-VERY-HIGH.gguf', build: 'b9529', header: QWEN38_HEADER, profileText: Q38_PROFILE }
export const Q4 = { profile: 'qwen4', model: 'qwen4-35b-a3b', gguf: 'Qwen4-35B-A3B-Q4_K_M.gguf', build: 'b12973', header: QWEN4_HEADER, profileText: Q4_PROFILE }

/**
 * The third model: Qwen4 as an NVFP4 file with its guess-ahead head inside it, in a folder and under a
 * profile of its own, on Qwen4's build. Its folder and profile names are the ones announced for the
 * CynCo PC; the file name, the descriptor and the profile below are this fixture's, written before the
 * model arrived, and nothing a test asserts depends on their exact text beyond the names. From
 * 2026-12-08 to 2026-12-14 `modelWorld` laid out the shipped descriptor for it, as it does for the other two.
 * Since 2026-12-14 the shipped one names another build (b13267) than Qwen4's Q4_K_M file, and what this
 * third model is here for is two models on ONE build that share the start of a name: so it keeps the
 * descriptor below (`ownDescriptor`), and the shipped file is held by engine/__tests__/llama/modelDescriptor.test.ts.
 */
export const Q4N = {
  profile: 'qwen4-nvfp4', model: 'qwen4-35b-a3b-nvfp4', gguf: 'Qwen4-35B-A3B-NVFP4-MTP.gguf', build: 'b12973', header: QWEN4_HEADER, ownDescriptor: true,
  descriptor: [
    'name: qwen4-35b-a3b-nvfp4',
    'family: qwen-chatml',
    'llama_build: b12973',
    'context_native: 1048576',
    'reasoning:',
    "  efforts: [xhigh, high, low, 'off']",
    "  off: { reasoning_effort: 'off', enable_thinking: false }",
    '',
  ].join('\n'),
  profileText: [
    'name: qwen4-nvfp4',
    'provider: llama-cpp',
    'model: qwen4-35b-a3b-nvfp4',
    'model_file: Qwen4-35B-A3B-NVFP4-MTP.gguf',
    'context_length: 262144',
    'temperature: 1.0',
    'runtime:',
    '  spec_type: draft-mtp',
    '  chat_template_kwargs: { reasoning_effort: high }',
    '',
  ].join('\n'),
}

/** What the llama-server of a binaries folder answers to --version. */
export function versionLineOf(bin) {
  const n = /^bin-b(\d+)$/.exec(bin)?.[1]
  return !n || n === '9529' ? 'version: 9529 (96fbe0039)' : `version: 1.1.0-dev (build ${n}, commit 59b716523)`
}

/** `readServerVersion` for a stand-in binary: its content is its answer. */
export const readStandInVersion = async (binaryPath) => ({ ok: true, text: readFileSync(binaryPath, 'utf8') })

const worlds = []

/**
 * Lays the world out and answers its paths. `models`: the described models that are installed (the two
 * of 2026-12-08 by default). `bins`: the binaries folders that exist. `descriptors`: the model.yaml text
 * per model name (`null` = none); a model that is not named gets the shipped one, or its own (always its own
 * for a model marked `ownDescriptor`).
 * `profiles`: extra or replacing profile texts by name.
 */
export function modelWorld({ models = [Q38, Q4], bins = ['bin', 'bin-brain', 'bin-b12973'], descriptors = {}, profiles = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cynco-described-models-'))
  worlds.push(root)
  const home = join(root, 'home'), modelsDir = join(root, 'models')
  for (const m of models) {
    const dir = join(modelsDir, m.model)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, m.gguf), ggufBytes(m.header))
    const text = m.model in descriptors ? descriptors[m.model] : (!m.ownDescriptor && existsSync(shippedFile(m.model)) ? shippedDescriptor(m.model) : m.descriptor)
    if (text !== null) writeFileSync(join(dir, 'model.yaml'), text)
  }
  for (const bin of bins) {
    mkdirSync(join(home, bin), { recursive: true })
    writeFileSync(join(home, bin, LLAMA_SERVER_BINARY), versionLineOf(bin))
  }
  mkdirSync(join(home, 'profiles'), { recursive: true })
  for (const [name, text] of Object.entries({ ...Object.fromEntries(models.map(m => [m.profile, m.profileText])), ...profiles })) {
    writeFileSync(join(home, 'profiles', `${name}.yaml`), text)
  }
  return { root, home, models: modelsDir, modelDir: (m) => join(modelsDir, m.model), binary: (bin) => join(home, bin, LLAMA_SERVER_BINARY) }
}

/** The variables a start under this world reads; every one is put back by `leaveWorlds`. */
const WORLD_KEYS = ['CYNCO_HOME', 'LOCALCODE_MODELS_DIR', 'LOCALCODE_PROFILE', 'LOCALCODE_LLAMA_SERVER', 'LOCALCODE_MODEL_PATH', 'LOCALCODE_MODEL', 'LOCALCODE_PROVIDER', 'LOCALCODE_CONTEXT_LENGTH', 'LOCALCODE_SPEC_TYPE']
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
