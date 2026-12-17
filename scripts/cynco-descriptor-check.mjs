// scripts/cynco-descriptor-check.mjs
// Holds a profile against its model's descriptor (model.yaml) the way an engine's start does, without
// a start: no llama-server is loaded, nothing is downloaded, nothing is written (F304). Until this
// script a typo in a descriptor was found at the next engine start, which for the phone engine means
// a dashboard that does not come up and a reason that is only in the engine log.
//
//   bun --no-install scripts/cynco-descriptor-check.mjs <profile>
//   bun --no-install scripts/cynco-descriptor-check.mjs <profile> --descriptor <path>
//   bun --no-install scripts/cynco-descriptor-check.mjs --descriptor <path>
//
// <profile> alone: the start of an engine on that profile, with the descriptor beside its model.
// With --descriptor, that file stands in for the installed one: a draft is checked before it is
// copied into the models folder (a copy there changes the models record every unattended starter
// compares; README, "Adding a model"). --descriptor alone: the descriptor against every profile
// that names its model, and by its own rules when none does. <path> is a model.yaml, the folder
// that holds one, or a descriptor under another name (a shipped copy from engine/llama/descriptors).
//
// Every rule is the engine's own function, called in the order `bootstrapProvider` calls it, and
// every refusal is that function's sentence: `loadModelDescriptor` (the file, its keys, its family,
// its name), `resolveBuildBinary` and `resolveBinary` (the build's folder), `readServerVersion` with
// `buildRefusal` (the build the binary reports: `llama-server --version`, which loads no model),
// `resolveModel`, `visionFileFor`, `resolveChatTemplateFile`, `checkProfileAgainstDescriptor` (the profile's reasoning
// effort and context), `capabilityPlan`, `qualificationFor` with `unmeasuredVerdict` (the record an
// unattended run needs) and `spawnRequirementFor` with `evaluateSpawn` (room on the card). There is
// no second copy of a rule here. A file that is not in its model's folder is read from a copy placed
// in a temp folder of that name, so that `loadModelDescriptor` itself reads it as installed.
//
// The engine stops at its first refusal; this lists every one it can still reach, in that order.
//
// The room: the launch is held against the card's whole memory (the card is read once with
// nvidia-smi for its size), so the one refusal here is a launch that can never fit. What the card
// and the host hold at the moment is not judged: an engine's start reads that when it starts, and
// here the live engine's own model would count against the profile.
//
// Not checked, and said in the output: `placement.host_bytes` above the weights file's size and the
// shard files, whose rules are written inside `bootstrapProvider` and not as functions this script
// could call; and the arguments in `server_args`, which only llama-server reads.
//
// Exit codes: 0 nothing refuses the start; 4 an interactive engine starts and an unattended run is
// refused (no qualification record, or no llama-server, which an unattended engine does not
// download); 3 refused; 2 usage; 1 the script itself failed.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { binaryAction, capabilityPlan } from '../engine/bootstrapProvider.js'
import { loadConfig } from '../engine/config.js'
import { placementFor } from '../engine/llama/attentionMemory.js'
import { LLAMA_CPP_BUILD, resolveBinary, resolveBuildBinary } from '../engine/llama/binaryManager.js'
import { buildRefusal, readServerVersion, serverVersionLine } from '../engine/llama/buildVersion.js'
import { MEASURED_DEFAULT_COST } from '../engine/llama/checkpointCost.js'
import { evaluateSpawn, readGpuMemory, spawnRequirementFor } from '../engine/llama/hostResources.js'
import { MODEL_DESCRIPTOR_FILE, checkProfileAgainstDescriptor, loadModelDescriptor, modelFolderFor, parseModelDescriptor, visionFileFor } from '../engine/llama/modelDescriptor.js'
import { resolveChatTemplateFile, resolveModel } from '../engine/llama/modelResolver.js'
import { DEFAULT_CTX_SIZE } from '../engine/llama/processManager.js'
import { launchShape, measuredAttentionFor, qualificationBuild, qualificationFor, qualificationPath, unmeasuredVerdict } from '../engine/llama/qualification.js'
import { isKnownModel } from '../engine/ollama/probe.js'
import { cyncoHome, requireModelsDir } from '../engine/paths.js'
import { listProfiles } from '../engine/profiles/loader.js'
import { resolveProfile } from '../engine/profiles/resolver.js'

const TAG = '[descriptor-check]'

export const USAGE = [
  'usage: bun --no-install scripts/cynco-descriptor-check.mjs <profile> [--descriptor <path>]',
  '       bun --no-install scripts/cynco-descriptor-check.mjs --descriptor <path>',
  '  Runs the checks an engine\'s start runs on a profile and its model\'s descriptor (model.yaml), and prints',
  '  each refusal in the engine\'s words. Loads no model, downloads nothing, writes nothing.',
  '  <profile>            the start of an engine on that profile',
  '  --descriptor <path>  a model.yaml, its folder, or a descriptor file under another name. With a profile it',
  '                       stands in for the one beside the profile\'s model; alone it is held against every',
  '                       profile that names its model',
  'exit codes:',
  '  0 nothing refuses the start',
  '  4 an interactive engine starts; an unattended run (a mission, a daemon task) is refused',
  '  3 refused: each line that says REFUSED is one refusal',
  '  2 usage: this text',
  '  1 the script itself failed (a fault in it: the stack is printed)',
].map(line => `${TAG} ${line}`).join('\n')

const msg = (e) => (e instanceof Error ? e.message : String(e))
/** A model's folder name and a descriptor's name are one name in any letters (as `loadModelDescriptor` compares them). */
const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase()
/** A host that was not read: `evaluateSpawn` never refuses on a reading it does not have. */
const NO_HOST_READING = { totalPhysMib: 0, availPhysMib: 0, commitLimitMib: 0, commitFreeMib: 0, source: 'unavailable' }

function parseArgs(argv) {
  let profile = null
  let descriptor = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--descriptor') {
      const v = argv[++i]
      if (v === undefined || descriptor !== null) return null
      descriptor = v
    } else if (a.startsWith('-') || profile !== null) return null
    else profile = a
  }
  return profile === null && descriptor === null ? null : { profile, descriptor }
}

/**
 * The descriptor a path names, read by the engine's loader. `wantFolder` is the folder the engine would
 * find it in (the profile's model folder), or null when no profile says. A model.yaml that sits in that
 * folder is read where it is. Anything else is read from a copy at `<temp>/<folder>/model.yaml`, so the
 * loader's own rules (its name is its folder's name, a look-alike file name) apply to it as installed;
 * with no profile the folder is the descriptor's own `name`. Throws the loader's refusal, or a sentence
 * starting `--descriptor:` for a path that names nothing.
 */
function loadGiven(given, wantFolder, io) {
  let st
  try {
    st = statSync(given)
  } catch (e) {
    throw new Error(`--descriptor: ${given} does not exist`, { cause: e })
  }
  const isDir = st.isDirectory()
  const file = isDir ? join(given, MODEL_DESCRIPTOR_FILE) : given
  const realDir = resolve(isDir ? given : dirname(given))
  const inItsFolder = isDir || basename(given) === MODEL_DESCRIPTOR_FILE
  if (inItsFolder && (wantFolder === null || sameName(basename(realDir), wantFolder))) {
    const d = loadModelDescriptor(realDir)
    if (!d) throw new Error(`--descriptor: no ${MODEL_DESCRIPTOR_FILE} in ${realDir}`)
    return d
  }
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (e) {
    throw new Error(`--descriptor: ${file} cannot be read (${e?.code ?? msg(e)})`, { cause: e })
  }
  // With no profile the folder is the descriptor's own name: parsed here first, and a file the engine
  // cannot parse is refused in the engine's words, naming the file that was given.
  const folder = wantFolder ?? parseModelDescriptor(text, file).name
  const dir = join(io.stageRoot(), folder)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, MODEL_DESCRIPTOR_FILE), text)
  io.say(`${file} is read from a copy at ${join(dir, MODEL_DESCRIPTOR_FILE)}, as the engine would read it beside the model`)
  const d = loadModelDescriptor(dir)
  if (!d) throw new Error(`--descriptor: the copy of ${file} could not be read back`)
  return d
}

/**
 * The llama-server a start would run and, for a descriptor that names a build, whether it is that build
 * (`bootstrapProvider`, step 1). `llamaServer` is LOCALCODE_LLAMA_SERVER, which outranks the
 * descriptor's build and is held to it.
 */
async function checkBinary({ descriptor, llamaServer, home }, io) {
  let binaryPath = null
  try {
    const own = descriptor && !llamaServer ? resolveBuildBinary(home, descriptor.llamaBuild) : null
    if (own) binaryPath = own
    else {
      const binDir = join(home, 'bin')
      const brainBinDir = join(home, 'bin-brain')
      binaryPath = resolveBinary(llamaServer, binDir, brainBinDir)
      if (!binaryPath) {
        io.say(`no llama-server under ${binDir} or ${brainBinDir}: an interactive engine downloads build ${LLAMA_CPP_BUILD} at its start; nothing is downloaded here`)
        const action = binaryAction({ binaryPath: null, unattended: true, binDir, brainBinDir })
        if (action.kind === 'refuse') io.unattended(action.message)
      }
    }
  } catch (e) {
    io.refuse(msg(e))
    return
  }
  if (!binaryPath) return
  if (!descriptor?.llamaBuild) {
    io.say(`binary ${binaryPath}: its build is not asked (${descriptor ? 'the descriptor names none' : 'no descriptor'})`)
    return
  }
  const answer = await io.readServerVersion(binaryPath)
  const refusal = buildRefusal({ binaryPath, wanted: descriptor.llamaBuild, descriptorFile: descriptor.file, answer })
  if (refusal) io.refuse(refusal)
  else io.say(`build ${descriptor.llamaBuild} verified on ${binaryPath}: ${serverVersionLine(answer)}`)
}

/**
 * The start of an engine on one profile, as far as it can be followed without starting anything, in
 * `bootstrapProvider`'s order. `load(modelDir)` reads the descriptor: the engine's loader, or the given
 * descriptor standing in for the installed one.
 */
async function checkStart({ profile, config, home, load }, io) {
  const rt = config.runtime
  const ctxSize = config.contextLength ?? DEFAULT_CTX_SIZE
  const modelName = config.model ?? 'unknown'
  io.say(`profile ${profile}: model ${config.model ?? '(none named)'}, provider ${config.provider}, context ${ctxSize}${config.contextLength ? '' : ' (the engine\'s default: the profile names none)'}`)
  if (config.provider !== 'llama-cpp') {
    io.say(`profile ${profile} runs on ${config.provider}: no ${MODEL_DESCRIPTOR_FILE} is read on that path, and nothing of a described model's start is refused there`)
    return
  }
  let modelsDir
  try {
    modelsDir = requireModelsDir(home)
  } catch (e) {
    io.refuse(msg(e))
    return
  }

  // 0. The model's own facts. A descriptor that is there and unusable ends the engine's start here;
  // the weights and the chat template below do not depend on it and are still looked at.
  const modelDir = modelFolderFor(modelName, modelsDir, config.modelPath)
  let descriptor = null
  let descriptorRead = true
  try {
    descriptor = load(modelDir)
    io.say(descriptor
      ? `descriptor ${descriptor.file}: family ${descriptor.family}, llama_build ${descriptor.llamaBuild ?? `not named (the pinned build ${LLAMA_CPP_BUILD} is wanted)`}`
      : `no ${MODEL_DESCRIPTOR_FILE} in ${modelDir}: the model is driven by the name table and the profile alone`)
  } catch (e) {
    io.refuse(msg(e))
    descriptorRead = false
  }
  // Without the descriptor's facts the room would be counted as for a model that has none.
  let roomUnknown = descriptorRead ? null : 'the descriptor could not be used'

  // 1. The binary, and the build it reports.
  if (descriptorRead) await checkBinary({ descriptor, llamaServer: config.llamaServer, home }, io)

  // 2. The weights file.
  let modelPath = null
  let fileBytes = 0
  try {
    modelPath = resolveModel(modelName, modelsDir, config.modelPath, config.modelFile)
    fileBytes = statSync(modelPath).size
    io.say(`weights ${modelPath} (${fileBytes} bytes)`)
  } catch (e) {
    io.refuse(msg(e))
  }

  // The record for this file on this build, and where the rest of the model's memory goes.
  let found = null
  let build = null
  let placement
  let visionFile
  if (descriptor && modelPath) {
    try {
      visionFile = visionFileFor(descriptor, modelPath, config.capabilities?.vision)
      if (visionFile) io.say(`vision file ${visionFile} (${statSync(visionFile).size} bytes)`)
      else if (descriptor.vision) io.say('vision: off in this profile (capabilities.vision: false); the vision file is not loaded')
    } catch (e) {
      io.refuse(msg(e))
    }
    build = qualificationBuild(descriptor.llamaBuild)
    found = qualificationFor(home, { model: descriptor.name, build, weightsFile: basename(modelPath), weightsBytes: fileBytes })
    const specType = process.env.LOCALCODE_SPEC_TYPE || rt?.specType || undefined
    let measuredBytesPerToken = null
    if ('record' in found) {
      const measured = measuredAttentionFor(found.record, launchShape({ cacheTypeK: rt?.cacheTypeK, cacheTypeV: rt?.cacheTypeV, specType, shards: descriptor.shards, vision: visionFile }))
      if (measured.why) io.say(`the record's measured attention memory is not used for this launch: ${measured.why}`)
      measuredBytesPerToken = measured.bytesPerToken
    }
    try {
      placement = placementFor({
        modelPath, shardPaths: (descriptor.shards ?? []).map(n => join(dirname(modelPath), n)), cacheTypeK: rt?.cacheTypeK, cacheTypeV: rt?.cacheTypeV,
        measuredBytesPerToken, log: (l) => io.say(l.replace(/^\[llama-cpp\] /, '')),
      })
      if (visionFile) placement.visionBytes = statSync(visionFile).size
    } catch (e) {
      roomUnknown = `the model's memory could not be laid out (${msg(e)})`
    }
  }

  // The chat template, ahead of the profile's asks, as in the engine.
  if (modelPath) {
    try {
      resolveChatTemplateFile(rt?.chatTemplateFile, modelPath)
    } catch (e) {
      io.refuse(msg(e))
    }
  }

  // The profile's asks held against the descriptor. One function with two rules, which throws at the
  // first: it is asked once for each, so that a profile wrong on both is told both.
  if (descriptor) {
    for (const asked of [{ reasoningEffort: rt?.chatTemplateKwargs?.reasoning_effort, contextLength: 0 }, { reasoningEffort: undefined, contextLength: ctxSize }]) {
      try {
        checkProfileAgainstDescriptor(descriptor, asked)
      } catch (e) {
        io.refuse(msg(e))
      }
    }
  }

  // What the model can do (F276).
  if (descriptorRead) {
    const plan = capabilityPlan({ modelName, modelDir, family: descriptor?.family ?? null, profile: config.capabilities, tableKnows: isKnownModel(modelName), vision: visionFile !== undefined })
    if (plan.kind === 'refuse') io.refuse(plan.message)
  }

  // A described model is measured on this PC before it serves an unattended run.
  if (descriptor && found) {
    const verdict = unmeasuredVerdict({ found, contained: true, model: descriptor.name, build, profile })
    if (verdict.kind === 'refuse') io.unattended(verdict.message)
    else io.say(`measured on this PC: the record at ${qualificationPath(home, descriptor.name, build)}`)
  }

  // Room on the card: the pre-spawn check's own arithmetic and sentence, against the card's whole memory.
  if (modelPath) {
    if (roomUnknown) io.say(`room: not judged: ${roomUnknown}`)
    else {
      const req = spawnRequirementFor({ ctxSize, modelFileBytes: fileBytes, cost: MEASURED_DEFAULT_COST, hostBytes: descriptor?.hostBytes, placement })
      const gpu = await io.readGpu()
      if (gpu.source === 'unavailable') io.say('room: not judged: the card could not be read (nvidia-smi)')
      else {
        const check = evaluateSpawn(NO_HOST_READING, { ...gpu, usedMib: 0, freeMib: gpu.totalMib }, req)
        if (!check.ok) io.refuse(check.reason)
        else if (req.vramExpectedMib !== undefined) io.say(`room: ${Math.round(req.vramExpectedMib)} MiB expected on the card of ${gpu.totalMib} (${req.vramDetail})`)
        else io.say(`room: the floor is ${Math.round(req.vramFreeMibNeeded)} MiB of the card's ${gpu.totalMib} (the weights file and 2048 MiB: without a descriptor nothing more is counted)`)
      }
    }
  }

  const inline = descriptor
    ? `placement.host_bytes against the size of the weights file${descriptor.shards ? ', the shard files' : ''} (rules written inside the engine's start, engine/bootstrapProvider.ts, not as functions), the arguments in server_args (only llama-server reads them), `
    : ''
  io.say(`not checked here: ${inline}the host's commit charge and what the card holds at this moment (an engine reads both when it starts)`)
}

/** Every profile, by the engine's own reading, whose model folder is the descriptor's name. */
function profilesNaming(name, home, io) {
  const modelsDir = requireModelsDir(home)
  const naming = []
  for (const profile of listProfiles()) {
    process.env.LOCALCODE_PROFILE = profile
    let config
    try {
      config = loadConfig()
    } catch (e) {
      io.say(`profile ${profile} could not be read (${msg(e)}): it is not held against this descriptor`)
      continue
    }
    if (config.provider !== 'llama-cpp' || !config.model) continue
    if (sameName(basename(modelFolderFor(config.model, modelsDir, config.modelPath)), name)) naming.push({ profile, config })
  }
  return naming
}

export async function main(argv, deps = {}) {
  const out = deps.out ?? ((line) => console.log(line))
  const err = deps.err ?? ((line) => console.error(line))
  const args = parseArgs(argv)
  if (!args) {
    err(USAGE)
    return 2
  }
  const home = deps.home ?? cyncoHome()
  let refusals = 0
  let unattended = 0
  let stageRoot = null
  // One stream for every line of a check: the refusals are read in the order the engine would meet
  // them, among the lines that say what was looked at, and two streams lose that order in a file.
  const io = {
    say: (line) => out(`${TAG} ${line}`),
    refuse: (sentence) => { refusals++; out(`${TAG} REFUSED: ${sentence}`) },
    unattended: (sentence) => { unattended++; out(`${TAG} UNATTENDED RUNS ONLY: ${sentence}`) },
    readGpu: deps.readGpu ?? readGpuMemory,
    readServerVersion: deps.readServerVersion ?? readServerVersion,
    stageRoot: () => (stageRoot ??= mkdtempSync(join(tmpdir(), 'cynco-descriptor-check-'))),
  }
  // loadConfig reads the profile's name from the environment; it is put back on every path out.
  const profileBefore = process.env.LOCALCODE_PROFILE
  try {
    if (args.profile !== null) {
      let config
      try {
        // resolveProfile first: loadConfig falls back to the defaults when a named profile is not found.
        resolveProfile(args.profile)
        process.env.LOCALCODE_PROFILE = args.profile
        config = loadConfig()
      } catch (e) {
        io.refuse(`profile ${args.profile} could not be loaded: ${msg(e)}`)
        return 3
      }
      const given = args.descriptor
      const load = given === null ? loadModelDescriptor : (modelDir) => loadGiven(given, basename(modelDir), io)
      await checkStart({ profile: args.profile, config, home, load }, io)
    } else {
      let descriptor
      let naming
      try {
        descriptor = loadGiven(args.descriptor, null, io)
        io.say(`descriptor ${descriptor.file}: name ${descriptor.name}`)
        naming = profilesNaming(descriptor.name, home, io)
      } catch (e) {
        io.refuse(msg(e))
        return 3
      }
      if (naming.length === 0) {
        io.say(`no profile names model ${descriptor.name}: the descriptor's own rules passed, and its build is looked for; a profile's asks, the weights and the room on the card were not checked`)
        await checkBinary({ descriptor, llamaServer: process.env.LOCALCODE_LLAMA_SERVER || undefined, home }, io)
      }
      for (const { profile, config } of naming) {
        io.say(`held against profile ${profile}`)
        process.env.LOCALCODE_PROFILE = profile
        await checkStart({ profile, config, home, load: () => descriptor }, io)
      }
    }
    const subject = args.profile !== null ? `profile ${args.profile}` : `descriptor ${args.descriptor}`
    if (refusals > 0) {
      io.say(refusals === 1 ? `${subject}: 1 refusal: the engine does not start` : `${subject}: ${refusals} refusals: the engine stops at the first`)
      return 3
    }
    if (unattended > 0) {
      io.say(`${subject}: an interactive engine starts; an unattended run (a mission, a daemon task) is refused`)
      return 4
    }
    io.say(`OK: ${subject}: nothing refuses this model's start, interactive or unattended`)
    return 0
  } finally {
    if (profileBefore === undefined) delete process.env.LOCALCODE_PROFILE
    else process.env.LOCALCODE_PROFILE = profileBefore
    if (stageRoot !== null) rmSync(stageRoot, { recursive: true, force: true })
  }
}

const isMain = import.meta.main ?? (process.argv[1] ? resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)) : false)
if (isMain) {
  try {
    process.exit(await main(process.argv.slice(2)))
  } catch (e) {
    console.error(`${TAG} the check itself failed: ${e instanceof Error ? e.stack : String(e)}`)
    process.exit(1)
  }
}
