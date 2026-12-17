// scripts/cynco-descriptor-check.mjs: the checks an engine's start runs on a profile and its model's
// descriptor, without a start (F304). What these tests hold it to is the ENGINE's words: for each
// refusal, the real `bootstrapProvider` is run on the same folders and its sentence is compared with the
// check's. Nothing can start: the process manager's class is a fake, and a "binary" is a text file that
// holds its --version answer (fixtures/describedModels.mjs).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../../engine/llama/processManager.js', async (importOriginal) => {
  const real = await importOriginal()
  class ProcessManager {
    constructor() {}
    async ensureRunning() {}
    async stop() {}
    isRunning() { return false }
  }
  return { ...real, ProcessManager }
})
vi.mock('../../engine/llama/buildVersion.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readServerVersion: async (p) => (await import('./fixtures/describedModels.mjs')).readStandInVersion(p),
}))

import { main, USAGE } from '../cynco-descriptor-check.mjs'
import { bootstrapProvider } from '../../engine/bootstrapProvider.js'
import { loadConfig } from '../../engine/config.js'
import { MEASURED_DEFAULT_COST } from '../../engine/llama/checkpointCost.js'
import { evaluateSpawn, spawnRequirementFor } from '../../engine/llama/hostResources.js'
import { writeQualification } from '../../engine/llama/qualification.js'
import { LLAMA_SERVER_BINARY } from '../../engine/llama/binaryManager.js'
import { MISSION_ENV_KEYS } from '../../engine/missionEnv.js'
import { Q38, Q4, Q4N, Q38_PROFILE, Q4_PROFILE, enterWorld, leaveWorlds, shippedDescriptor, modelWorld } from './fixtures/describedModels.mjs'

/**
 * Qwen4's shipped descriptor (the Q4_K_M file's) without its placement block: the fixture's weights file
 * is a header of a few hundred bytes, and the engine refuses a `host_bytes` above the file's size before
 * it reaches the checks compared below. That refusal has its own case. The third model, the NVFP4 file,
 * runs on the fixture's own descriptor since 2026-12-14, when the shipped one moved to another build: it
 * is here as a second model on the SAME build as the first (fixtures/describedModels.mjs).
 */
const withoutPlacement = (model) => shippedDescriptor(model).replace(/^placement:\r?\n(?:[ \t]+.*\r?\n)+/m, '')
const Q4_YAML = withoutPlacement(Q4.model)
const Q4N_YAML = Q4N.descriptor
const world = (o = {}) => modelWorld({ ...o, descriptors: { [Q4.model]: Q4_YAML, [Q4N.model]: Q4N_YAML, ...(o.descriptors ?? {}) } })
const CARD_MIB = 32607

/** The check, with its lines; the card it is shown is nearly full, as it is while the live engine's model is loaded. */
async function check(argv, { totalMib = CARD_MIB, gpu } = {}) {
  const lines = []
  const code = await main(argv, {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
    readGpu: async () => gpu ?? { totalMib, usedMib: totalMib - 500, freeMib: 500, source: 'nvidia-smi' },
  })
  const after = (mark) => lines.filter(l => l.includes(mark)).map(l => l.slice(l.indexOf(mark) + mark.length))
  return { code, lines, text: lines.join('\n'), refused: after(' REFUSED: '), unattended: after(' UNATTENDED RUNS ONLY: ') }
}

/** What the engine itself says when it is started on the environment as it stands: its refusal, or null when it starts. */
async function engineSays() {
  try {
    await bootstrapProvider(loadConfig())
    return null
  } catch (e) {
    return e.message
  }
}

/** A qualification record for the fixture's model, so the record rule passes. */
function qualify(w, m) {
  const file = join(w.modelDir(m), m.gguf)
  writeQualification(w.home, {
    schema: 1, model: m.model, build: m.build, serverVersion: 'fixture', weightsFile: m.gguf, weightsBytes: readFileSync(file).length,
    at: '2026-12-05T00:00:00.000Z', commit: 'fixture', profile: m.profile, contexts: [131072], launch: [],
    template: { raises: [] }, toolcalls: { requests: 24, pass: 24, drop: 0, other: 0, error: 0 },
    agentic: { turns: 12, sessions: 2, misses: 0, ttftSlopeMsPer1k: 0, decodeTps: 100 }, speed: [],
    memory: [], attentionBytesPerToken: null, checkpoint: { baseMib: 60, kibPerToken: 2, headerBaseMib: 60, headerKibPerToken: 2 },
    sideQuery: { chars: 100 }, draft: null,
  })
}

let exitListeners = []
beforeEach(() => {
  exitListeners = process.listeners('beforeExit')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  for (const l of process.listeners('beforeExit')) if (!exitListeners.includes(l)) process.removeListener('beforeExit', l)
  delete globalThis.__llamaProcessManager
  vi.restoreAllMocks()
  leaveWorlds()
})

describe('from a profile: each refusal of a start, in the engine\'s own words', () => {
  it.each([
    ['an unknown dialect (family)', Q4, () => world({ descriptors: { [Q4.model]: `name: ${Q4.model}\nfamily: qwen5-chat\n` } }), /unknown family "qwen5-chat": this engine drives qwen-chatml/],
    ['a build that is not installed', Q4, () => world({ bins: ['bin', 'bin-brain'] }), /llama\.cpp build b12973 is not installed: .*bin-b12973 does not exist/],
    ['a reasoning effort the descriptor rules out', Q4, () => world({ profiles: { [Q4.profile]: Q4_PROFILE.replace('reasoning_effort: high', 'reasoning_effort: medium') } }), /reasoning_effort "medium" is not one this model takes: .* lists xhigh, high, low, off/],
    // One token above the native context: over the descriptor's limit, and within the card (18,432 MiB expected).
    ['a context above the model\'s native one', Q38, () => world({ profiles: { [Q38.profile]: Q38_PROFILE.replace('context_length: 131072', 'context_length: 262145') } }), /context length 262145 is above this model's native 262144/],
    ['a model.yaml that is not YAML', Q38, () => world({ descriptors: { [Q38.model]: 'name: [unclosed' } }), /cannot be used: it is not valid YAML/],
    ['a name that is not its folder', Q38, () => world({ descriptors: { [Q38.model]: shippedDescriptor('qwen3.6-27b-nvfp4') } }), /name is "qwen3\.6-27b-nvfp4" but the folder is "qwen3\.8-27b-nvfp4"/],
    ['a flag the engine sets itself', Q38, () => world({ descriptors: { [Q38.model]: shippedDescriptor(Q38.model) + "server_args: ['--ctx-size', '4096']\n" } }), /server_args names --ctx-size, which the engine sets itself/],
    ['a key this engine does not read (a typo)', Q38, () => world({ descriptors: { [Q38.model]: shippedDescriptor(Q38.model).replace('context_native', 'context_natve') } }), /unknown key "context_natve"/],
  ])('%s', async (_what, m, make, shape) => {
    const w = make()
    qualify(w, m)
    enterWorld(w, m.profile)
    const said = await engineSays()
    expect(said).toMatch(shape)
    const r = await check([m.profile])
    expect(r.refused).toEqual([said])
    expect(r.code).toBe(3)
  })

  it('a binary that reports another build than the descriptor names', async () => {
    const w = world()
    writeFileSync(w.binary('bin-b12973'), 'version: 9529 (96fbe0039)')
    qualify(w, Q4)
    enterWorld(w, Q4.profile)
    const said = await engineSays()
    expect(said).toMatch(/reports build b9529 .* but model\.yaml at .* says llama_build: b12973/)
    expect((await check([Q4.profile])).refused).toEqual([said])
  })

  it('LOCALCODE_LLAMA_SERVER outranks the descriptor\'s build, and is held to it', async () => {
    const w = world()
    qualify(w, Q4)
    enterWorld(w, Q4.profile, { LOCALCODE_LLAMA_SERVER: w.binary('bin-brain') })
    const said = await engineSays()
    expect(said).toMatch(/bin-brain.* reports build b9529/)
    expect((await check([Q4.profile])).refused).toEqual([said])
  })

  it('a model.yml beside the model, and a model the table does not know with no descriptor at all', async () => {
    const w = world({ descriptors: { [Q38.model]: null } })
    writeFileSync(join(w.modelDir(Q38), 'model.yml'), shippedDescriptor(Q38.model))
    enterWorld(w, Q38.profile)
    let said = await engineSays()
    expect(said).toMatch(/model\.yml is there under a name the engine does not read/)
    expect((await check([Q38.profile])).refused).toEqual([said])

    const w2 = world({ descriptors: { [Q4.model]: null } })
    enterWorld(w2, Q4.profile)
    said = await engineSays()
    expect(said).toMatch(/model 'qwen4-35b-a3b' needs a model\.yaml/)
    expect((await check([Q4.profile])).refused).toEqual([said])
  })

  it('no weights file, and a chat template that is not there', async () => {
    const w = world()
    qualify(w, Q38)
    rmSync(join(w.modelDir(Q38), Q38.gguf))
    enterWorld(w, Q38.profile)
    let said = await engineSays()
    expect(said).toMatch(/No GGUF found for 'qwen3\.8-27b-nvfp4'/)
    expect((await check([Q38.profile])).refused).toEqual([said])

    const w2 = world({ profiles: { [Q38.profile]: Q38_PROFILE.replace('runtime:', 'runtime:\n  chat_template_file: missing.jinja') } })
    qualify(w2, Q38)
    enterWorld(w2, Q38.profile)
    said = await engineSays()
    expect(said).toMatch(/chat_template_file 'missing\.jinja' was looked for at/)
    expect((await check([Q38.profile])).refused).toEqual([said])
  })

  it('no room: a launch above the card\'s whole memory is refused with the pre-spawn check\'s sentence, whatever the card holds now', async () => {
    const w = world()
    qualify(w, Q38)
    enterWorld(w, Q38.profile)
    // The header's arithmetic at 131,072 tokens is 8,192 MiB, and the floor on a header-only file 2,048: 10,240 in all.
    const r = await check([Q38.profile], { totalMib: 8000 })
    expect(r.refused).toHaveLength(1)
    expect(r.refused[0]).toMatch(/^this launch can never fit on this card: 10240 MiB expected of 8000 MiB in all \(weights on the card 0 MiB \+ attention at 131072 tokens 8192 MiB \(header\) \+ 2048 MiB\)\. Lower context_length/)
    // The engine's own function on the same figures, an empty card of that size: one sentence, not a second rule.
    const placement = { shardBytes: 0, attentionBytesPerToken: 65536, attentionFrom: 'header' }
    const req = spawnRequirementFor({ ctxSize: 131072, modelFileBytes: readFileSync(join(w.modelDir(Q38), Q38.gguf)).length, cost: MEASURED_DEFAULT_COST, hostBytes: 0, placement })
    const engine = evaluateSpawn({ source: 'unavailable', totalPhysMib: 0, availPhysMib: 0, commitLimitMib: 0, commitFreeMib: 0 }, { totalMib: 8000, usedMib: 0, freeMib: 8000, source: 'nvidia-smi' }, req)
    expect(r.refused[0]).toBe(engine.reason)
    expect(r.code).toBe(3)
    // On the real card's size the same launch has room, though 500 MiB of it are free at this moment.
    const fits = await check([Q38.profile])
    expect(fits.refused).toEqual([])
    expect(fits.text).toMatch(/room: 10240 MiB expected on the card of 32607/)
  })

  it('the vision file: one that is missing is refused as the engine refuses it, one that is there is counted on the card, and a profile that switches sight off needs none', async () => {
    const off = Q4_PROFILE + '\ncapabilities: { vision: false }\n'
    const w = world({ descriptors: { [Q4.model]: Q4_YAML + '\nvision: eyes.gguf\n' }, profiles: { blind: off } })
    qualify(w, Q4)
    enterWorld(w, Q4.profile)
    const said = await engineSays()
    expect(said).toMatch(/vision names eyes\.gguf, and .*eyes\.gguf is not there/)
    expect((await check([Q4.profile])).refused).toEqual([said])

    enterWorld(w, 'blind')
    expect(await engineSays()).toBeNull()
    const blind = await check(['blind'])
    expect(blind.refused).toEqual([])
    expect(blind.text).toContain('vision: off in this profile')
    expect(blind.text).not.toMatch(/\+ vision file/)

    writeFileSync(join(w.modelDir(Q4), 'eyes.gguf'), Buffer.alloc(3 * 1024 * 1024))
    enterWorld(w, Q4.profile)
    expect(await engineSays()).toBeNull()
    const sees = await check([Q4.profile])
    expect(sees.refused).toEqual([])
    expect(sees.text).toMatch(/vision file .*eyes\.gguf \(3145728 bytes\)/)
    expect(sees.text).toMatch(/room: \d+ MiB expected on the card .* \+ vision file 3 MiB/)
  })

  it('more than one refusal: every one is listed, in the order the engine would meet them', async () => {
    // One token above the native context: over the descriptor's limit, and still within the card (22,528 MiB expected).
    const w = world({ bins: ['bin', 'bin-brain'], profiles: { [Q4.profile]: Q4_PROFILE.replace('reasoning_effort: high', 'reasoning_effort: medium').replace('context_length: 262144', 'context_length: 1048577') } })
    enterWorld(w, Q4.profile)
    const r = await check([Q4.profile])
    expect(r.refused).toHaveLength(3)
    expect(r.refused[0]).toBe(await engineSays())
    expect(r.refused[1]).toMatch(/reasoning_effort "medium" is not one this model takes/)
    expect(r.refused[2]).toMatch(/context length 1048577 is above this model's native 1048576/)
    expect(r.text).toMatch(/profile qwen4: 3 refusals: the engine stops at the first/)
  })
})

describe('a start that is not refused', () => {
  it.each([['Qwen3.8', Q38], ['Qwen4', Q4]])('%s with its record: every check named, exit 0', async (_which, m) => {
    const w = world()
    qualify(w, m)
    enterWorld(w, m.profile)
    expect(await engineSays()).toBeNull()
    const r = await check([m.profile])
    expect(r.refused).toEqual([])
    expect(r.unattended).toEqual([])
    expect(r.code).toBe(0)
    expect(r.text).toContain(`profile ${m.profile}: model ${m.model}, provider llama-cpp`)
    expect(r.text).toContain(`descriptor ${join(w.modelDir(m), 'model.yaml')}: family qwen-chatml, llama_build ${m.build}`)
    expect(r.text).toMatch(new RegExp(`build ${m.build} verified on .*llama-server`))
    expect(r.text).toContain(`weights ${join(w.modelDir(m), m.gguf)}`)
    expect(r.text).toMatch(/measured on this PC: the record at .*qualified/)
    expect(r.text).toMatch(/OK: profile \w+: nothing refuses this model's start, interactive or unattended/)
    expect(r.lines.every(l => l.startsWith('[descriptor-check] '))).toBe(true)
  })

  it('the pinned build is taken from bin-brain, as the engine takes it', async () => {
    const w = world()
    qualify(w, Q38)
    enterWorld(w, Q38.profile)
    expect((await check([Q38.profile])).text).toContain(`build b9529 verified on ${w.binary('bin-brain')}`)
  })

  it('a described model with no record: an interactive engine starts, an unattended run is refused, exit 4', async () => {
    const w = world()
    enterWorld(w, Q4.profile)
    const r = await check([Q4.profile])
    expect(r.refused).toEqual([])
    expect(r.code).toBe(4)
    // The engine's own refusal of a mission on the same folders.
    for (const k of MISSION_ENV_KEYS) process.env[k] = 'x'
    let said
    try {
      said = await engineSays()
    } finally {
      for (const k of MISSION_ENV_KEYS) delete process.env[k]
    }
    expect(said).toMatch(/has no qualification record for llama\.cpp build b12973 on this PC .*cynco-qualify\.mjs qwen4/)
    expect(r.unattended).toEqual([said])
    expect(r.text).toMatch(/profile qwen4: an interactive engine starts; an unattended run \(a mission, a daemon task\) is refused/)
  })

  it('no llama-server at all: nothing is downloaded, and the unattended refusal is the engine\'s', async () => {
    const w = world({ bins: [], descriptors: { [Q38.model]: null }, profiles: { [Q38.profile]: Q38_PROFILE + 'capabilities: { tool_use: native }\n' } })
    enterWorld(w, Q38.profile)
    const r = await check([Q38.profile])
    expect(r.code).toBe(4)
    expect(r.text).toMatch(/no llama-server under .*: an interactive engine downloads build b9529 at its start; nothing is downloaded here/)
    expect(r.unattended).toHaveLength(1)
    expect(r.unattended[0]).toMatch(/^F161: no llama-server under .* an unattended engine does not download/)
    expect(existsSync(join(w.home, 'bin', LLAMA_SERVER_BINARY))).toBe(false)
  })

  it('another provider: nothing of a described model\'s start applies, and it says so', async () => {
    const w = world({ profiles: { ollama: 'name: ollama\nprovider: ollama\nmodel: qwen3.6:27b\n' } })
    enterWorld(w, 'ollama')
    const r = await check(['ollama'])
    expect(r.code).toBe(0)
    expect(r.text).toMatch(/profile ollama runs on ollama: no model\.yaml is read on that path/)
  })

  it('says what it does not check: the rules that are written inside the engine\'s start and not as functions', async () => {
    // The shipped Qwen4 descriptor on the fixture's header-only weights: host_bytes is far above the file's size.
    const w = modelWorld()
    qualify(w, Q4)
    enterWorld(w, Q4.profile)
    expect(await engineSays()).toMatch(/placement\.host_bytes is 14080315392, but the weights file .* is \d+ bytes/)
    const r = await check([Q4.profile])
    expect(r.refused).toEqual([])
    expect(r.text).toMatch(/not checked here: placement\.host_bytes against the size of the weights file/)
  })

  it('a card that cannot be read: the room is not judged, and that is said', async () => {
    const w = world()
    qualify(w, Q38)
    enterWorld(w, Q38.profile)
    const r = await check([Q38.profile], { gpu: { totalMib: 0, usedMib: 0, freeMib: 0, source: 'unavailable' } })
    expect(r.code).toBe(0)
    expect(r.text).toMatch(/room: not judged: the card could not be read \(nvidia-smi\)/)
  })

  it('writes nothing: the home and the models folder hold what they held', async () => {
    const w = world()
    qualify(w, Q4)
    enterWorld(w, Q4.profile)
    const listing = () => [w.home, w.models].flatMap(d => readdirSync(d, { recursive: true }).map(String)).sort()
    const before = listing()
    await check([Q4.profile])
    await check(['--descriptor', join(w.modelDir(Q4), 'model.yaml')])
    expect(listing()).toEqual(before)
  })
})

describe('from a descriptor: the same refusals, the descriptor held against every profile that names its model', () => {
  /** A descriptor file under a name of its own, outside the models folder: a draft, or a shipped copy. */
  function draft(w, name, text) {
    const dir = join(w.root, 'drafts')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${name}.yaml`)
    writeFileSync(file, text)
    return file
  }
  /** The engine's sentence once `text` is installed as `m`'s model.yaml, the installed file's path named. */
  async function engineSaysWith(w, m, text) {
    const installed = join(w.modelDir(m), 'model.yaml')
    writeFileSync(installed, text)
    enterWorld(w, m.profile)
    return { said: await engineSays(), installed }
  }
  const stagedFile = (r) => /read from a copy at (.*model\.yaml),/.exec(r.text)?.[1]

  it('an unknown dialect in a draft: refused before any profile is looked at, naming the draft itself', async () => {
    const w = world()
    const text = `name: ${Q4.model}\nfamily: qwen5-chat\n`
    const file = draft(w, Q4.model, text)
    enterWorld(w, null)
    const r = await check(['--descriptor', file])
    const { said, installed } = await engineSaysWith(w, Q4, text)
    expect(r.refused).toEqual([said.replaceAll(installed, file)])
    expect(r.code).toBe(3)
  })

  it('the installed model.yaml, a build that is not there: the profile that names the model is found and refused', async () => {
    const w = world({ bins: ['bin', 'bin-brain'] })
    qualify(w, Q4)
    enterWorld(w, Q4.profile)
    const said = await engineSays()
    enterWorld(w, null)
    const r = await check(['--descriptor', join(w.modelDir(Q4), 'model.yaml')])
    expect(r.text).toContain(`held against profile ${Q4.profile}`)
    expect(r.text).not.toContain(`held against profile ${Q38.profile}`)
    expect(r.refused).toEqual([said])
    // The folder is as good as the file.
    expect((await check(['--descriptor', w.modelDir(Q4)])).refused).toEqual([said])
  })

  it('a draft that rules out the profile\'s effort: the engine\'s sentence, with the copy it was read from named', async () => {
    const w = world()
    qualify(w, Q4)
    const text = Q4_YAML.replace("efforts: [xhigh, high, low, 'off']", "efforts: [xhigh, low, 'off']")
    const file = draft(w, 'qwen4-draft', text)
    enterWorld(w, null)
    const r = await check(['--descriptor', file])
    expect(r.text).toContain(`${file} is read from a copy at `)
    const copy = stagedFile(r)
    const { said, installed } = await engineSaysWith(w, Q4, text)
    expect(said).toMatch(/reasoning_effort "high" is not one this model takes/)
    expect(r.refused).toEqual([said.replaceAll(installed, copy)])
    // The copy is gone when the check is over.
    expect(existsSync(copy)).toBe(false)
  })

  it('no room, from a descriptor', async () => {
    const w = world()
    qualify(w, Q38)
    enterWorld(w, null)
    const r = await check(['--descriptor', join(w.modelDir(Q38), 'model.yaml')], { totalMib: 8000 })
    expect(r.refused).toHaveLength(1)
    expect(r.refused[0]).toMatch(/^this launch can never fit on this card: 10240 MiB expected of 8000 MiB in all/)
  })

  it('a profile and a descriptor together: the descriptor stands in for the one beside the profile\'s model', async () => {
    const w = world()
    qualify(w, Q38)
    enterWorld(w, null)
    // Qwen4's descriptor offered for the Qwen3.8 profile: the engine's rule that a descriptor's name is its folder's.
    const r = await check([Q38.profile, '--descriptor', draft(w, 'other', Q4_YAML)])
    expect(r.refused).toHaveLength(1)
    expect(r.refused[0]).toMatch(/name is "qwen4-35b-a3b" but the folder is "qwen3\.8-27b-nvfp4": a descriptor's name is its folder's name/)
    // A descriptor that could not be used is not counted as no descriptor: the room is left unjudged.
    expect(r.text).toContain('room: not judged: the descriptor could not be used')
    expect(r.text).not.toMatch(/without a descriptor nothing more is counted/)
    // A draft of its own model with a context the profile exceeds.
    const tight = shippedDescriptor(Q38.model).replace('context_native: 262144', 'context_native: 65536')
    const r2 = await check([Q38.profile, '--descriptor', draft(w, 'tight', tight)])
    expect(r2.refused).toHaveLength(1)
    expect(r2.refused[0]).toMatch(/context length 131072 is above this model's native 65536/)
  })

  it('a descriptor no profile names: its own rules and its build are checked, and what was not is said', async () => {
    const w = world({ bins: ['bin', 'bin-brain'] })
    const text = 'name: qwen5-9b\nfamily: qwen-chatml\nllama_build: b20000\n'
    enterWorld(w, null)
    const r = await check(['--descriptor', draft(w, 'qwen5-9b', text)])
    expect(r.text).toMatch(/no profile names model qwen5-9b/)
    expect(r.refused).toHaveLength(1)
    expect(r.refused[0]).toMatch(/^llama\.cpp build b20000 is not installed: .*bin-b20000 does not exist/)
    expect(r.code).toBe(3)
  })
})

// Nothing in the check counts models or takes a model's name for its file: a profile is checked with the
// folder its `model:` names and the file its `model_file:` names, and a descriptor is held against the
// profiles whose model folder is its own. A third described model arrived on the CynCo PC on 2026-12-08
// (Qwen4 as an NVFP4 file, in a folder and under a profile of its own, on Qwen4's build).
describe('more than two models, and more than one weights file under a model name', () => {
  const heldAgainst = (r) => r.lines.filter(l => l.includes(' held against profile ')).map(l => l.split(' held against profile ')[1])
  /** What the engine says to a mission started on the profile as the environment stands. */
  async function engineSaysToAMission() {
    for (const k of MISSION_ENV_KEYS) process.env[k] = 'x'
    try {
      return await engineSays()
    } finally {
      for (const k of MISSION_ENV_KEYS) delete process.env[k]
    }
  }

  it('a third described model on a profile of its own is checked like the others', async () => {
    const w = world({ models: [Q38, Q4, Q4N] })
    qualify(w, Q4N)
    enterWorld(w, Q4N.profile)
    expect(await engineSays()).toBeNull()
    const r = await check([Q4N.profile])
    expect(r.refused).toEqual([])
    expect(r.code).toBe(0)
    expect(r.text).toContain(`profile ${Q4N.profile}: model ${Q4N.model}, provider llama-cpp, context 262144`)
    expect(r.text).toContain(`weights ${join(w.modelDir(Q4N), Q4N.gguf)}`)
    expect(r.text).toContain(`build b12973 verified on ${w.binary('bin-b12973')}`)
    // Its record is its own: Qwen4's record at the same build does not stand in for it.
    const w2 = world({ models: [Q38, Q4, Q4N] })
    qualify(w2, Q4)
    enterWorld(w2, Q4N.profile)
    const r2 = await check([Q4N.profile])
    expect(r2.code).toBe(4)
    expect(r2.unattended).toEqual([await engineSaysToAMission()])
    expect(r2.unattended[0]).toMatch(/model 'qwen4-35b-a3b-nvfp4' has no qualification record for llama\.cpp build b12973/)
  })

  it('a descriptor is held against the profiles of its own folder only, though two models share a build and the start of a name', async () => {
    const w = world({ models: [Q38, Q4, Q4N] })
    for (const m of [Q38, Q4, Q4N]) qualify(w, m)
    enterWorld(w, null)
    const nvfp4 = await check(['--descriptor', join(w.modelDir(Q4N), 'model.yaml')])
    expect(heldAgainst(nvfp4)).toEqual([Q4N.profile])
    expect(nvfp4.code).toBe(0)
    const q4 = await check(['--descriptor', join(w.modelDir(Q4), 'model.yaml')])
    expect(heldAgainst(q4)).toEqual([Q4.profile])
    expect(q4.code).toBe(0)
  })

  it('two weights files under one model name: each profile is checked with its own file, and the record covers only the file it was measured on', async () => {
    const other = 'Qwen4-35B-A3B-Q6_K.gguf'
    const w = world({ profiles: { 'qwen4-q6': Q4_PROFILE.replace('name: qwen4', 'name: qwen4-q6').replace(`model_file: ${Q4.gguf}`, `model_file: ${other}`) } })
    writeFileSync(join(w.modelDir(Q4), other), readFileSync(join(w.modelDir(Q4), Q4.gguf)))
    qualify(w, Q4)
    enterWorld(w, null)
    const r = await check(['--descriptor', w.modelDir(Q4)])
    expect(heldAgainst(r)).toEqual([Q4.profile, 'qwen4-q6'])
    expect(r.text).toContain(`weights ${join(w.modelDir(Q4), Q4.gguf)}`)
    expect(r.text).toContain(`weights ${join(w.modelDir(Q4), other)}`)
    expect(r.refused).toEqual([])
    expect(r.code).toBe(4)
    enterWorld(w, 'qwen4-q6')
    const said = await engineSaysToAMission()
    expect(said).toMatch(/is for Qwen4-35B-A3B-Q4_K_M\.gguf of \d+ bytes; this file is Qwen4-35B-A3B-Q6_K\.gguf of \d+ bytes.*cynco-qualify\.mjs qwen4-q6/)
    expect(r.unattended).toEqual([said])
    // The profile whose file the record is for starts unattended as well.
    enterWorld(w, Q4.profile)
    expect((await check([Q4.profile])).code).toBe(0)
  })
})

describe('the command line', () => {
  it('no argument, an unknown flag, two profiles: the usage, exit 2', async () => {
    for (const argv of [[], ['--what'], ['a', 'b'], ['--descriptor']]) {
      const r = await check(argv)
      expect(r.code).toBe(2)
      expect(r.text).toBe(USAGE)
    }
  })

  it('a profile that does not exist, and a descriptor path that does not: refused by name, exit 3', async () => {
    enterWorld(world(), null)
    const r = await check(['no-such-profile'])
    expect(r.code).toBe(3)
    expect(r.refused).toEqual(['profile no-such-profile could not be loaded: Profile not found: no-such-profile'])
    const missing = join(tmpdir(), 'cynco-no-such-descriptor.yaml')
    const r2 = await check(['--descriptor', missing])
    expect(r2.code).toBe(3)
    expect(r2.refused).toEqual([`--descriptor: ${missing} does not exist`])
  })
})
