// scripts/cynco-serving.mjs
// Which llama.cpp build served a mission, for its ledger row (M4 of the model-choice design,
// docs/decisions/2026-12-03-model-choice-design.md, section 6; F303).
//
// The row's `model` is the engine's own word: the name its `session.ready` carried, kept by the
// collector (scripts/cynco-ledger.mjs). No frame of the protocol carries the build, so the build is
// read here, by the mission driver, from what the engine read at its start: the profile
// (`loadConfig`), the models folder (`requireModelsDir`) and the model's descriptor
// (`loadModelDescriptor`), each through the engine's own function. dispatch-mission.sh starts the
// engine and the driver from one shell, so the two read one environment; the reading is held against
// the name the engine said, and an environment that names another model gives no build at all.
//
// What the build is worth: a descriptor's `llama_build` was asked of the binary that ran before the
// model was loaded, and an engine whose binary reports another build does not start
// (`buildRefusal`, engine/llama/buildVersion.ts), so a mission that ran on a described model ran on
// that build (`buildFrom: 'descriptor'`). A descriptor that names no build is held to the pinned
// one, which the start does not ask the binary about (`buildFrom: 'pinned'`). With no descriptor
// nothing names the build, and it is null: never the pinned build by assumption.
//
// The weights file is named too (`weightsFile`, by the engine's `resolveModel`): a model name is a
// folder, a folder can hold more than one GGUF (two quantisations chosen by two profiles'
// `model_file`), and two such missions agree on model and build and differ only in the file.
//
// Nothing here starts a process, and nothing here throws: a reading that cannot be taken is a
// reason in `why`, because the ledger row must be written either way.
import { loadConfig } from '../engine/config.js'
import { basename } from 'node:path'
import { loadModelDescriptor, modelFolderFor, MODEL_DESCRIPTOR_FILE } from '../engine/llama/modelDescriptor.js'
import { resolveModel } from '../engine/llama/modelResolver.js'
import { qualificationBuild } from '../engine/llama/qualification.js'
import { cyncoHome, requireModelsDir } from '../engine/paths.js'

const msg = (e) => (e instanceof Error ? e.message : String(e))
/** The folder a model name is looked up in: its name without an Ollama-style tag, in any letters (as `loadModelDescriptor` compares). */
const folderName = (model) => String(model).split(':')[0].toLowerCase()

/**
 * The driver's reading of what served: `{ profile, provider, descriptor, weightsFile, llamaBuild,
 * buildFrom, why }`. `said` is the model the engine named at session.ready (null when it named none).
 * `profile` is the name the engine's start reads (`LOCALCODE_PROFILE`, else `default`); `descriptor` the
 * `name` of the model.yaml beside the weights; `weightsFile` the GGUF's file name; `buildFrom` is
 * `descriptor`, `pinned` or null; `why` says what stood in the way of a field that is null, or that the
 * names differ.
 */
export function servingFromEnv({ said = null } = {}) {
  const out = { profile: process.env.LOCALCODE_PROFILE || 'default', provider: null, descriptor: null, weightsFile: null, llamaBuild: null, buildFrom: null, why: null }
  try {
    const config = loadConfig()
    out.provider = config.provider
    if (config.provider !== 'llama-cpp') return { ...out, why: `provider ${config.provider}: no llama.cpp build of CynCo's serves it` }
    if (said === null) return { ...out, why: 'the engine never named its model, so this environment\'s reading has nothing to be held against' }
    if (config.model !== said) {
      return { ...out, why: `this driver's environment names model ${config.model ?? '(none)'} and the engine said ${said}: the driver was not started with the engine's environment, so no build is read from it` }
    }
    const modelsDir = requireModelsDir(cyncoHome())
    const dir = modelFolderFor(config.model, modelsDir, config.modelPath)
    // The file the engine's resolver takes: LOCALCODE_MODEL_PATH, the profile's model_file, or the folder's one GGUF.
    const whys = []
    try {
      out.weightsFile = basename(resolveModel(config.model, modelsDir, config.modelPath, config.modelFile))
    } catch (e) {
      whys.push(`the weights file could not be told (${msg(e)})`)
    }
    const d = loadModelDescriptor(dir)
    if (!d) return { ...out, why: [`no ${MODEL_DESCRIPTOR_FILE} in ${dir}: nothing names the build this model runs on`, ...whys].join('; ') }
    // LOCALCODE_MODEL_PATH names the weights outright, whatever the profile calls the model.
    if (folderName(said) !== d.name.toLowerCase()) whys.unshift(`the engine calls the model ${said}; the weights it was given are ${d.name}'s (${d.file}), and the build is that model's`)
    return {
      ...out,
      descriptor: d.name,
      llamaBuild: qualificationBuild(d.llamaBuild),
      buildFrom: d.llamaBuild ? 'descriptor' : 'pinned',
      why: whys.length ? whys.join('; ') : null,
    }
  } catch (e) {
    return { ...out, why: msg(e) }
  }
}

/** One line for the driver's log: what the row says served the mission, and what it could not say. */
export function servedLine(record) {
  const s = record.serving
  if (!record.model && !s) return 'served by a model the engine never named; the build was not read'
  const model = `${record.model ?? 'a model the engine never named'}${s?.weightsFile ? ` (${s.weightsFile})` : ''}`
  const build = record.llamaBuild ? `llama.cpp ${record.llamaBuild}` : 'a llama.cpp build nothing names'
  if (!s) return `served by ${model} on ${build} (no reading of the build was taken)`
  const how = s.why ?? (s.buildFrom === 'descriptor' ? 'the build is the one its model.yaml names' : 'its model.yaml names no build: the pinned one, which the start does not ask the binary about')
  return `served by ${model} on ${build} (profile ${s.profile}; ${how})`
}
