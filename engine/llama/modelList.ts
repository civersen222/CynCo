/**
 * The model list (model-choice design, section 5; slice M3; F292): one row a profile, read from the three places
 * the facts live. The profile says which model, how much context and on which provider (`configFor`, the
 * configuration an engine would start with on it). The model's `model.yaml` says its build and its native context
 * (`loadModelDescriptor`). Its qualification record says whether it was measured on this PC, when, on which build
 * and how fast it wrote (`qualificationFor`). Nothing here starts anything, asks a binary its version or reads a
 * weights file beyond its size: the checks that can refuse a launch are asked when the row is picked
 * (`planLlamaLaunch`, through `modelSwitch.ts`), and a row only says what its files already show.
 *
 * `/model <name>` resolves its name against the same rows (`resolveSwitchTarget`), and the dashboard draws them
 * (`GET /api/models`, `modelRowsHtml` in the page).
 */
import { statSync } from 'fs'
import { basename } from 'path'
import type { LocalCodeConfig } from '../config.js'
import type { ModelInfo } from '../provider.js'
import { loadModelDescriptor, modelFolderFor } from './modelDescriptor.js'
import { resolveModel } from './modelResolver.js'
import { qualificationBuild, qualificationFor } from './qualification.js'
import { DEFAULT_CTX_SIZE } from './processManager.js'

export type ModelRow = {
  profile: string
  /** The provider the profile runs on, with this process's environment on top, as a start would read it. */
  provider: string | null
  model: string | null
  /** The context the model is served with on this profile. */
  contextLength: number | null
  /** The llama.cpp build its descriptor names; null when it names none (the pinned build) or has no descriptor. */
  build: string | null
  contextNative: number | null
  /** Measured on this PC: when, on which build, and the agentic median it wrote at. Null: not measured, and `notQualified` says why. */
  qualified: { at: string; build: string; tokPerSec: number | null } | null
  notQualified: string | null
  /** Why this row cannot be picked on this engine, as far as its files show; null when it can be asked for. */
  unusable: string | null
  /** This engine serves it now. */
  serving: boolean
}

export type ModelRowDeps = {
  profiles: () => string[]
  configFor: (profile: string) => LocalCodeConfig
  /** The models folder; throws when it is not usable (a relative LOCALCODE_MODELS_DIR). */
  modelsDir: () => string
  home: string
  servingProfile: string | null
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** One row a profile, sorted by name. A profile that cannot be read is a row that says so, never a missing one. */
export function modelRows(deps: ModelRowDeps): ModelRow[] {
  const rows: ModelRow[] = []
  for (const profile of deps.profiles()) {
    const row: ModelRow = {
      profile, provider: null, model: null, contextLength: null, build: null, contextNative: null,
      qualified: null, notQualified: null, unusable: null, serving: profile === deps.servingProfile,
    }
    rows.push(row)
    let config: LocalCodeConfig
    try {
      config = deps.configFor(profile)
    } catch (e) {
      row.unusable = `the profile cannot be read: ${errorText(e)}`
      continue
    }
    row.provider = config.provider
    row.model = config.model ?? null
    if (config.provider !== 'llama-cpp') {
      row.contextLength = config.contextLength ?? null
      row.unusable = `runs on the provider "${config.provider}": a change of provider is made by starting the engine on this profile`
      continue
    }
    row.contextLength = config.contextLength ?? DEFAULT_CTX_SIZE
    if (!config.model) { row.unusable = 'the profile names no model'; continue }
    let modelPath: string
    try {
      const modelsDir = deps.modelsDir()
      const descriptor = loadModelDescriptor(modelFolderFor(config.model, modelsDir, config.modelPath))
      modelPath = resolveModel(config.model, modelsDir, config.modelPath, config.modelFile)
      if (!descriptor) {
        row.notQualified = 'the model has no model.yaml, so no record is kept for it'
        continue
      }
      row.build = descriptor.llamaBuild ?? null
      row.contextNative = descriptor.contextNative ?? null
      const build = qualificationBuild(descriptor.llamaBuild)
      const found = qualificationFor(deps.home, { model: descriptor.name, build, weightsFile: basename(modelPath), weightsBytes: statSync(modelPath).size })
      if ('record' in found) {
        const tps = found.record.agentic?.decodeTps
        row.qualified = { at: found.record.at, build: found.record.build, tokPerSec: typeof tps === 'number' && Number.isFinite(tps) ? tps : null }
      } else {
        row.notQualified = found.missing
      }
    } catch (e) {
      row.unusable = errorText(e)
    }
  }
  return rows.sort((a, b) => (a.profile < b.profile ? -1 : a.profile > b.profile ? 1 : 0))
}

/**
 * The model folders that hold a GGUF and that no profile names: installed, and not selectable until a profile
 * names them. The provider's `listModels` is the reader of the folder (`LlamaCppProvider.listModelsSync`).
 */
export function unprofiledModels(installed: ModelInfo[], rows: ModelRow[]): string[] {
  const named = new Set(rows.map(r => r.model?.split(':')[0]).filter((m): m is string => !!m))
  return installed.map(m => m.name).filter(name => !named.has(name)).sort()
}
