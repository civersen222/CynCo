/**
 * Error types for the llama-cpp provider.
 *
 * Each error includes actionable messages to help users diagnose
 * and fix common issues with local llama.cpp model serving.
 */

export class BinaryNotFoundError extends Error {
  readonly name = 'BinaryNotFoundError' as const
  readonly searchedPaths: string[]

  constructor(searchedPaths: string[]) {
    const pathList = searchedPaths.length > 0
      ? `\nSearched:\n${searchedPaths.map(p => `  - ${p}`).join('\n')}`
      : ''
    super(
      `llama-server binary not found.${pathList}\n` +
      `Set LOCALCODE_LLAMA_SERVER to the path, or let LocalCode download it automatically.`
    )
    this.searchedPaths = searchedPaths
  }
}

export class ModelNotFoundError extends Error {
  readonly name = 'ModelNotFoundError' as const
  readonly model: string

  constructor(model: string, searchDir: string) {
    super(
      `No GGUF found for '${model}' at ${searchDir}. The models folder is the one LOCALCODE_MODELS_DIR names, or models under the CynCo home when that is unset. If this machine keeps its models somewhere else, the variable did not reach this process: open a new terminal, or sign out and in. Otherwise put the model there, or set LOCALCODE_MODEL_PATH.`
    )
    this.model = model
  }
}

/**
 * The model port is held by a server CynCo tried to stop and could not (it runs as administrator, F223).
 * Nothing will free the port, so the lazy path refuses with this instead of waiting; the small-model
 * fallback, where it is set up, answers the request that met it (`busyFallback.ts`).
 */
export class PortHeldError extends Error {
  readonly name = 'PortHeldError' as const
  readonly port: number

  constructor(port: number, message: string) {
    super(message)
    this.port = port
  }
}

export function isPortHeldError(e: unknown): e is PortHeldError {
  return e instanceof Error && e.name === 'PortHeldError'
}

export class ServerStartError extends Error {
  readonly name = 'ServerStartError' as const
  readonly port: number
  /** The pre-spawn check refused a launch that can never fit on the card: it stands until the profile changes. */
  readonly neverFits: boolean

  constructor(port: number, reason: string, neverFits = false) {
    super(`Failed to start llama-server on port ${port}: ${reason}`)
    this.port = port
    this.neverFits = neverFits
  }
}

/**
 * A model this run cannot be served on as configured, whatever the machine is doing: the qualification record rule,
 * a capability refusal (F276), a contained run with no llama-server binary (it does not download), a
 * LOCALCODE_MODEL_PATH that names no file, a model folder with several .gguf files and no `model_file`, and a
 * `chat_template_file` that is not there. The message is the whole sentence.
 */
export class ModelRefusalError extends Error {
  readonly name = 'ModelRefusalError' as const
}

/**
 * The outcome a daemon one-shot writes when its engine could not start for a cause that stands until the owner
 * changes something: `REFUSED: model: <message>` for a `ModelDescriptorError` (every descriptor refusal, and the
 * build check except a `--version` that did not answer in time), a `BuildNotInstalledError`, a `ModelRefusalError`
 * (the record rule, a capability refusal, a contained run with no binary, a LOCALCODE_MODEL_PATH that names no file,
 * several .gguf files and no `model_file`, a missing `chat_template_file`), a `ModelNotFoundError` (no GGUF), an
 * `AdapterNotFoundError` and the never-fits refusal. Null for anything that may pass by itself (VRAM held by other
 * processes, host commit charge short, a server that crashed or timed out at start, a `--version` that timed out)
 * and for any other error. By name, as `isPortHeldError`.
 */
export function modelRefusal(err: unknown): string | null {
  if (!(err instanceof Error)) return null
  const stands = err.name === 'ModelDescriptorError' || err.name === 'BuildNotInstalledError' || err.name === 'ModelRefusalError'
    || err.name === 'ModelNotFoundError' || err.name === 'AdapterNotFoundError'
    || (err.name === 'ServerStartError' && (err as ServerStartError).neverFits === true)
  return stands ? `REFUSED: model: ${err.message}` : null
}

export class AdapterNotFoundError extends Error {
  readonly name = 'AdapterNotFoundError' as const
  readonly adapterName: string

  constructor(adapterName: string, expectedPath: string) {
    super(`LoRA adapter '${adapterName}' not found at ${expectedPath}`)
    this.adapterName = adapterName
  }
}

/** A model.yaml that cannot be used. The message is the whole sentence, naming the file. */
export class ModelDescriptorError extends Error {
  readonly name = 'ModelDescriptorError' as const
  readonly file: string

  constructor(file: string, message: string) {
    super(message)
    this.file = file
  }
}

/** A model.yaml names a llama.cpp build that is not unpacked beside the others. */
export class BuildNotInstalledError extends Error {
  readonly name = 'BuildNotInstalledError' as const
  readonly build: string
  readonly dir: string

  constructor(build: string, dir: string, missing: string) {
    super(
      `llama.cpp build ${build} is not installed: ${missing}. A model whose model.yaml names a build is started from ${dir} and nowhere else, and that build is never downloaded: unpack its llama-server and DLLs there, or set LOCALCODE_LLAMA_SERVER.`,
    )
    this.build = build
    this.dir = dir
  }
}

// ─── Type Guards ─────────────────────────────────────────────────

export function isBinaryNotFoundError(err: unknown): err is BinaryNotFoundError {
  return err instanceof BinaryNotFoundError
}

export function isModelNotFoundError(err: unknown): err is ModelNotFoundError {
  return err instanceof ModelNotFoundError
}
