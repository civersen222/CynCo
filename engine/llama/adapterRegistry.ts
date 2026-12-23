/**
 * The owner's registry of LoRA adapters for one served model (docs/decisions/2026-12-20-per-request-lora.md).
 *
 * `adapters.yaml`, beside the model's GGUF in its own folder of the models folder, the operator's file: which text LoRA
 * files may be loaded beside this exact weights file, under which versioned key, at which scale. The engine reads it,
 * never writes it, and reads it only when `LOCALCODE_LLAMA_ADAPTERS=on`; with the switch off nothing here runs and the
 * launch is what it was. What a launch makes of it is an `AdapterPlan`:
 *
 *   off       the switch is off
 *   none      no registry beside the model
 *   invalid   the registry cannot be used as a whole: it is not valid YAML, a key is unknown, a key is used twice, two
 *             entries are one file, or it was qualified for another weights file. Nothing of it is loaded.
 *   planned   these entries passed every check and are loaded; `rejected` are the ones that did not, each with why
 *
 * A file is loaded only when every one of these holds: a plain relative path under the folder's `adapters/` (no `..`,
 * no drive, no colon, no comma, which llama-server's `--lora` splits on, no link or junction on the way, a `.gguf`
 * file); its SHA-256 is the registry's; its GGUF header says it is a LoRA adapter (`general.type: adapter`,
 * `adapter.type: lora`) for the base's architecture; and every tensor it changes is a tensor of the base model with
 * the matching outer dimensions. Compatibility is never inferred from a name: the registry names the weights file and
 * its size it was qualified with, and a different file is refused as a whole.
 *
 * Nothing in a request can register a file or change a scale: the HTTP routes take a key, and the key's file and
 * scale are these.
 */
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { parse } from 'yaml'
import { readGgufTensors, type GgufTensorTable } from './gguf.js'

export const ADAPTERS_FILE = 'adapters.yaml'
/** The folder beside the model that adapter files must be in. */
export const ADAPTERS_ROOT = 'adapters'
/** A key: a name and its version, immutable once used (`borin.v1`). */
export const ADAPTER_KEY_RE = /^[a-z0-9][a-z0-9-]{0,47}\.v[0-9]{1,4}$/
/** The public identity of the base the registry was qualified with, as discovery shows it. */
export const BASE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,127}$/
export const MAX_ADAPTERS = 16
/** The largest scale a registry may give. Above 1 is allowed for an adapter trained with a small alpha; above 2 is not. */
export const MAX_ADAPTER_SCALE = 2
const MAX_ADAPTER_BYTES = 4 * 1024 ** 3

export type AdapterEntry = {
  key: string
  /** As the registry writes it, relative to the model's folder: what may be said in a log line. */
  file: string
  /** The absolute path llama-server is given; never said outside the engine log. */
  path: string
  scale: number
  bytes: number
  sha256: string
}
export type AdapterRegistry = {
  baseId: string
  revision: string
  /** The first 16 hex of the registry file's SHA-256: a launch's registry, told apart from the file as it is now. */
  fingerprint: string
  /** The registry file's path. */
  file: string
  entries: AdapterEntry[]
  rejected: Array<{ key: string; why: string }>
}
export type AdapterPlan =
  | { state: 'off' }
  | { state: 'none'; why: string }
  | { state: 'invalid'; why: string }
  | { state: 'planned'; registry: AdapterRegistry }

/** The switch: `LOCALCODE_LLAMA_ADAPTERS=on`. Anything else, unset included, is off. */
export function adaptersSwitchOn(env: Record<string, string | undefined> = process.env): boolean {
  return env.LOCALCODE_LLAMA_ADAPTERS === 'on'
}

/** The registry's file paths a launch gives llama-server, or undefined when the plan loads none. */
export function plannedAdapterPaths(plan: AdapterPlan | undefined): string[] | undefined {
  return plan?.state === 'planned' && plan.registry.entries.length > 0 ? plan.registry.entries.map(e => e.path) : undefined
}

/** One line for the engine log: what this launch makes of the registry. No path but the registry file's. */
export function describeAdapterPlan(plan: AdapterPlan): string {
  switch (plan.state) {
    case 'off': return 'per-request adapters are off (LOCALCODE_LLAMA_ADAPTERS is not on)'
    case 'none': return `per-request adapters are on and none are registered: ${plan.why}`
    case 'invalid': return `per-request adapters are on and the registry is not used: ${plan.why}`
    case 'planned': {
      const r = plan.registry
      const loaded = r.entries.map(e => `${e.key} (scale ${e.scale})`).join(', ') || 'none'
      const refused = r.rejected.map(x => `${x.key}: ${x.why}`).join('; ')
      return `per-request adapters on ${r.baseId}, registry ${r.fingerprint}: loading ${loaded}${refused ? `; refused ${refused}` : ''}`
    }
  }
}

const fold = (s: string): string => (process.platform === 'win32' ? s.toLowerCase() : s)
/** What went wrong reading a file, without its path: the system's code, else the reader's own message (which names none). */
const brief = (e: unknown): string => (e as NodeJS.ErrnoException)?.code ?? (e instanceof Error ? e.message : String(e))
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

class RegistryError extends Error {}

function strictKeys(map: Record<string, unknown>, allowed: string[], where: string): void {
  for (const key of Object.keys(map)) if (!allowed.includes(key)) throw new RegistryError(`${where}has an unknown key "${key}"`)
  for (const key of allowed) if (!(key in map)) throw new RegistryError(`${where}lacks "${key}"`)
}

/** Why a registry's `file` is not a plain relative path under `adapters/`, or null when it is. */
export function adapterPathProblem(file: unknown): string | null {
  if (typeof file !== 'string' || file.length === 0 || file.length > 200) return 'is not a file name'
  if (file !== file.trim()) return 'begins or ends with a space'
  if (/[\x00-\x1f,:*?"<>|]/.test(file)) return 'has a character a path may not have here (a comma, a colon, a control character)'
  if (isAbsolute(file) || /^[\\/]/.test(file)) return 'is not relative to the model\'s folder'
  const parts = file.split(/[\\/]/)
  if (parts.some(p => p === '' || p === '.' || p === '..')) return 'has an empty, "." or ".." part'
  // Windows drops a space or a dot at the end of a name and keeps one at its start: the file opened would not be the one named.
  if (parts.some(p => p !== p.trim() || p.endsWith('.'))) return 'has a part that begins or ends with a space, or ends with a dot'
  if (parts[0] !== ADAPTERS_ROOT || parts.length < 2) return `is not under ${ADAPTERS_ROOT}/`
  if (!/\.gguf$/i.test(parts.at(-1)!)) return 'is not a .gguf file'
  return null
}

/** Why `path` is not a plain file (or folder) where its path says, with no link or junction on the way, or null. */
function aliasProblem(path: string, kind: 'file' | 'folder' = 'file'): string | null {
  try {
    const st = lstatSync(path)
    if (st.isSymbolicLink()) return 'is a link'
    if (kind === 'file' ? !st.isFile() : !st.isDirectory()) return `is not a plain ${kind}`
    return fold(realpathSync.native(path)) === fold(path) ? null : 'is reached through a link or a junction'
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'does not exist' : `cannot be read (${(e as NodeJS.ErrnoException).code ?? 'error'})`
  }
}

/** The SHA-256 of a file, read in full. Also asked again at every server start (`ProcessManager.verifyAdapters`). */
export async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** An adapter's tensors as LoRA pairs by the tensor they change, or the first tensor that is not one half of a pair. */
export function loraPairs(adapter: GgufTensorTable): Map<string, { a?: number[]; b?: number[] }> | string {
  const pairs = new Map<string, { a?: number[]; b?: number[] }>()
  for (const [name, dims] of adapter.tensors) {
    const m = /^(.+)\.lora_(a|b)$/.exec(name)
    if (!m) return `it holds ${name}, which is not one half of a LoRA pair`
    const pair = pairs.get(m[1]) ?? {}
    pair[m[2] as 'a' | 'b'] = dims
    pairs.set(m[1], pair)
  }
  return pairs
}

/**
 * Why an adapter's GGUF does not fit the base, or null: it must say it is a LoRA adapter for the base's architecture,
 * hold `X.lora_a` and `X.lora_b` in pairs and nothing else, and each X must be a base tensor whose inner dimension is
 * lora_a's and whose outer is lora_b's, with the rank shared. The first problem only, by tensor name.
 */
export function adapterFitProblem(adapter: GgufTensorTable, base: GgufTensorTable): string | null {
  const baseArch = String(base.kv.get('general.architecture') ?? '')
  if (adapter.kv.get('general.type') !== 'adapter') return 'its header does not say it is an adapter (general.type)'
  if (adapter.kv.get('adapter.type') !== 'lora') return `it is not a LoRA adapter (adapter.type ${JSON.stringify(adapter.kv.get('adapter.type') ?? null)})`
  const arch = String(adapter.kv.get('general.architecture') ?? '')
  if (arch !== baseArch) return `it was made for the architecture ${JSON.stringify(arch)}, the model is ${JSON.stringify(baseArch)}`
  if (adapter.tensors.size === 0) return 'it changes no tensor'
  const pairs = loraPairs(adapter)
  if (typeof pairs === 'string') return pairs
  for (const [target, { a, b }] of pairs) {
    if (!a || !b) return `it holds only one half of the pair for ${target}`
    const w = base.tensors.get(target)
    if (!w) return `it changes ${target}, which the model does not have`
    // Two-dimensional on both sides: an expert tensor (three dimensions) is refused, as llama.cpp's use of it was not checked.
    if (a.length !== 2 || b.length !== 2 || w.length !== 2) return `the shapes for ${target} are not two-dimensional (${w.join('x')} in the model)`
    if (a[0] !== w[0] || b[1] !== w[1] || a[1] !== b[0]) return `its shapes for ${target} (${a.join('x')}, ${b.join('x')}) do not fit the model's ${w.join('x')}`
  }
  return null
}

export type AdapterPlanDeps = {
  env?: Record<string, string | undefined>
  /** Test seam: the GGUF reader. */
  readTensors?: (path: string) => GgufTensorTable
}

/**
 * What a launch of the weights file at `modelPath` makes of its folder's registry. Starts nothing, writes nothing,
 * and never throws: every problem is a state with its reason. The SHA-256 of each file is read in full, so a large
 * registry costs a few seconds at a start or a model switch.
 */
export async function planAdapters(modelPath: string, deps: AdapterPlanDeps = {}): Promise<AdapterPlan> {
  if (!adaptersSwitchOn(deps.env)) return { state: 'off' }
  const modelDir = dirname(modelPath)
  const file = join(modelDir, ADAPTERS_FILE)
  if (!existsSync(file)) return { state: 'none', why: `no ${ADAPTERS_FILE} beside the model` }
  // llama-server splits a --lora value on commas, the whole path's included.
  if (modelDir.includes(',')) return { state: 'invalid', why: 'the model\'s folder has a comma in its path, which llama-server would split a --lora file on; move the model' }
  const readTensors = deps.readTensors ?? readGgufTensors
  try {
    const text = readFileSync(file, 'utf-8')
    const fingerprint = createHash('sha256').update(text).digest('hex').slice(0, 16)
    let doc: unknown
    try { doc = parse(text.replace(/^\uFEFF/, '')) } catch (e) { throw new RegistryError(`it is not valid YAML (${(e as Error).message.split('\n')[0]})`) }
    if (!isObject(doc)) throw new RegistryError('it is not a mapping')
    if (doc.version !== 1) throw new RegistryError(`version is ${JSON.stringify(doc.version ?? null)}; this engine reads version 1`)
    strictKeys(doc, ['version', 'base', 'adapters'], '')
    if (!isObject(doc.base)) throw new RegistryError('base is not a mapping')
    strictKeys(doc.base, ['id', 'revision', 'weights_file', 'weights_bytes'], 'base ')
    const { id, revision, weights_file: weightsFile, weights_bytes: weightsBytes } = doc.base
    if (typeof id !== 'string' || !BASE_ID_RE.test(id)) throw new RegistryError('base.id is not a public model identity (letters, digits and . _ : @ / + -, at most 128)')
    if (typeof revision !== 'string' || revision.length === 0 || revision.length > 128 || /[\x00-\x1f]/.test(revision)) throw new RegistryError('base.revision is not a revision (at most 128 characters)')
    if (typeof weightsFile !== 'string' || typeof weightsBytes !== 'number' || !Number.isSafeInteger(weightsBytes)) throw new RegistryError('base.weights_file and base.weights_bytes must be a file name and a whole number')
    const served = { name: basename(modelPath), bytes: statSync(modelPath).size }
    if (fold(weightsFile) !== fold(served.name) || weightsBytes !== served.bytes) {
      throw new RegistryError(`it was qualified for ${weightsFile} of ${weightsBytes} bytes; this launch serves ${served.name} of ${served.bytes} bytes`)
    }
    if (!Array.isArray(doc.adapters)) throw new RegistryError('adapters is not a list')
    if (doc.adapters.length > MAX_ADAPTERS) throw new RegistryError(`it registers ${doc.adapters.length} adapters; at most ${MAX_ADAPTERS} are loaded`)

    const seenKeys = new Set<string>()
    const seenFiles = new Map<string, string>()
    const entries: AdapterEntry[] = []
    const rejected: Array<{ key: string; why: string }> = []
    let base: GgufTensorTable | null = null
    for (const [i, raw] of doc.adapters.entries()) {
      if (!isObject(raw)) throw new RegistryError(`adapters[${i}] is not a mapping`)
      strictKeys(raw, ['key', 'file', 'sha256', 'scale'], `adapters[${i}] `)
      const { key, file: rel, sha256, scale } = raw
      if (typeof key !== 'string' || !ADAPTER_KEY_RE.test(key)) throw new RegistryError(`adapters[${i}].key is not a versioned key such as name.v1`)
      if (seenKeys.has(key)) throw new RegistryError(`the key ${key} is registered twice`)
      seenKeys.add(key)
      if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0 || scale > MAX_ADAPTER_SCALE) throw new RegistryError(`${key}: scale must be a number above 0 and at most ${MAX_ADAPTER_SCALE}`)
      if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(sha256)) throw new RegistryError(`${key}: sha256 is not 64 hex digits`)
      const pathProblem = adapterPathProblem(rel)
      if (pathProblem) throw new RegistryError(`${key}: its file ${pathProblem}`)
      const relFile = rel as string
      const path = join(modelDir, ...relFile.split(/[\\/]/))
      const twin = seenFiles.get(fold(path))
      if (twin) throw new RegistryError(`${key} and ${twin} name one file`)
      seenFiles.set(fold(path), key)

      // From here a problem is this entry's: it is refused and the others are judged on their own.
      const refuse = (why: string) => { rejected.push({ key, why }) }
      const folder = aliasProblem(join(modelDir, ADAPTERS_ROOT), 'folder')
      if (folder) { refuse(`the ${ADAPTERS_ROOT} folder ${folder}`); continue }
      const fileProblem = aliasProblem(path)
      if (fileProblem) { refuse(`${relFile} ${fileProblem}`); continue }
      let bytes: number
      let digest: string
      try {
        bytes = statSync(path).size
        if (bytes === 0 || bytes > MAX_ADAPTER_BYTES) { refuse(`${relFile} is ${bytes} bytes`); continue }
        digest = await sha256Of(path)
      } catch (e) { refuse(`${relFile} cannot be read (${brief(e)})`); continue }
      if (digest !== sha256.toLowerCase()) { refuse(`${relFile} is not the file the registry names (its SHA-256 differs)`); continue }
      let table: GgufTensorTable
      try { table = readTensors(path) } catch (e) { refuse(`${relFile} cannot be read as GGUF (${brief(e)})`); continue }
      try { base ??= readTensors(modelPath) } catch (e) { throw new RegistryError(`the model's own header cannot be read (${brief(e)})`) }
      const fit = adapterFitProblem(table, base)
      if (fit) { refuse(fit); continue }
      entries.push({ key, file: relFile, path, scale, bytes, sha256: sha256.toLowerCase() })
    }
    return { state: 'planned', registry: { baseId: id, revision, fingerprint, file, entries, rejected } }
  } catch (e) {
    if (e instanceof RegistryError) return { state: 'invalid', why: e.message }
    return { state: 'invalid', why: `it could not be read (${brief(e)})` }
  }
}

/** The registry file's fingerprint as it is on disk now, or null when it is not there: a change waits for the next start. */
export function registryFingerprintNow(file: string): string | null {
  try { return createHash('sha256').update(readFileSync(file, 'utf-8')).digest('hex').slice(0, 16) } catch { return null }
}
