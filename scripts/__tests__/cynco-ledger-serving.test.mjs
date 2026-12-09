// M4 of the model-choice design (docs/decisions/2026-12-03-model-choice-design.md, section 6): every
// ledger row names the model that served the mission and the llama.cpp build it ran on, so two models
// can be compared on the same brief (F303). The model is the engine's own word (`session.ready.model`);
// the build is the one the model's descriptor names, which the engine verified on its binary before it
// started. No model runs here: the two models are the fixture's (fixtures/describedModels.mjs).
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMissionCollector, buildMissionRecord } from '../cynco-ledger.mjs'
import { readLedger } from '../cynco-ledger-shards.mjs'
import { servingFromEnv, servedLine } from '../cynco-serving.mjs'
import { LLAMA_CPP_BUILD } from '../../engine/llama/binaryManager.js'
import { Q38, Q4, Q4N, Q38_PROFILE, Q4_PROFILE, enterWorld, leaveWorlds, shippedDescriptor, modelWorld } from './fixtures/describedModels.mjs'

afterEach(leaveWorlds)

/** A mission's frames as far as the row's naming goes: what the engine said it is, and one turn. */
function missionOn(model) {
  const c = createMissionCollector(() => 1000)
  c.ingest({ type: 'session.ready', model, contextLength: 131072, capabilities: ['s5-earned-only', 'contained-tools'] })
  c.ingest({ type: 'tool.start', toolName: 'Read', toolId: 't1', input: {} })
  c.ingest({ type: 'message.complete', stopReason: 'end_turn' })
  return c
}
const rowOf = (collector) => buildMissionRecord(collector, { missionId: 'brief-1', outcome: 'landed', serving: servingFromEnv({ said: collector.model }) })

describe('a mission on each profile: its row names the model and the llama.cpp build (F303)', () => {
  it.each([
    ['Qwen3.8, whose descriptor names the pinned build', Q38],
    ['Qwen4, whose descriptor names a build of its own', Q4],
    ['a third model: Qwen4 as another file, in a folder and under a profile of its own, on the same build', Q4N],
  ])('%s', (_what, m) => {
    enterWorld(modelWorld({ models: [Q38, Q4, Q4N] }), m.profile)
    const row = rowOf(missionOn(m.model))
    expect(row.model).toBe(m.model)
    expect(row.llamaBuild).toBe(m.build)
    expect(row.serving).toEqual({ profile: m.profile, provider: 'llama-cpp', descriptor: m.model, weightsFile: m.gguf, buildFrom: 'descriptor', why: null, modelsSaid: [m.model] })
  })

  it('three models installed, one brief on each: three rows, each told from the others by its model', () => {
    const world = modelWorld({ models: [Q38, Q4, Q4N] })
    const rows = [Q38, Q4, Q4N].map((m) => { enterWorld(world, m.profile); return rowOf(missionOn(m.model)) })
    expect(rows.map(r => `${r.model}@${r.llamaBuild}`)).toEqual(['qwen3.8-27b-nvfp4@b9529', 'qwen4-35b-a3b@b12973', 'qwen4-35b-a3b-nvfp4@b12973'])
    expect(new Set(rows.map(r => r.model)).size).toBe(3)
  })

  it('two weights files under one model name: the rows agree on model and build and differ in the file they name', () => {
    // A second GGUF in Qwen4's folder, chosen by a second profile's model_file: one name, one descriptor, two files.
    const other = 'Qwen4-35B-A3B-Q6_K.gguf'
    const world = modelWorld({ profiles: { 'qwen4-q6': Q4_PROFILE.replace('name: qwen4', 'name: qwen4-q6').replace(`model_file: ${Q4.gguf}`, `model_file: ${other}`) } })
    writeFileSync(join(world.modelDir(Q4), other), readFileSync(join(world.modelDir(Q4), Q4.gguf)))
    enterWorld(world, Q4.profile)
    const a = rowOf(missionOn(Q4.model))
    enterWorld(world, 'qwen4-q6')
    const b = rowOf(missionOn(Q4.model))
    expect([a.model, a.llamaBuild]).toEqual([b.model, b.llamaBuild])
    expect([a.serving.weightsFile, b.serving.weightsFile]).toEqual([Q4.gguf, other])
    expect([a.serving.profile, b.serving.profile]).toEqual(['qwen4', 'qwen4-q6'])
  })

  it('the same brief on the two profiles gives two rows that differ in model and build and can be told apart', () => {
    const world = modelWorld()
    enterWorld(world, Q38.profile)
    const a = rowOf(missionOn(Q38.model))
    enterWorld(world, Q4.profile)
    const b = rowOf(missionOn(Q4.model))
    expect([a.missionId, b.missionId]).toEqual(['brief-1', 'brief-1'])
    expect([`${a.model}@${a.llamaBuild}`, `${b.model}@${b.llamaBuild}`]).toEqual(['qwen3.8-27b-nvfp4@b9529', 'qwen4-35b-a3b@b12973'])
  })

  it('the row survives the ledger file: written as a line and read back with both names', () => {
    enterWorld(modelWorld(), Q4.profile)
    const dir = mkdtempSync(join(tmpdir(), 'cynco-ledger-serving-'))
    try {
      // A row from before the fields, then one with them: both are read, and the old one says nothing.
      const before = { schema: 1, missionId: 'old-1', outcome: 'landed', engineCapabilities: null }
      writeFileSync(join(dir, 'missions.jsonl'), `${JSON.stringify(before)}\n${JSON.stringify(rowOf(missionOn(Q4.model)))}\n`)
      const [old, fresh] = readLedger(dir)
      expect(old.missionId).toBe('old-1')
      expect([old.model, old.llamaBuild, old.serving]).toEqual([undefined, undefined, undefined])
      expect([fresh.model, fresh.llamaBuild]).toEqual([Q4.model, Q4.build])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the model is the engine\'s word, never the shell\'s', () => {
  it('the collector keeps the name session.ready carried, and a replay of the frame adds nothing', () => {
    const c = createMissionCollector()
    expect(c.model).toBeNull()
    c.ingest({ type: 'session.ready', model: 'qwen4-35b-a3b' })
    c.ingest({ type: 'session.ready', model: 'qwen4-35b-a3b' })
    expect(c.model).toBe('qwen4-35b-a3b')
    expect(c.modelsSaid).toEqual(['qwen4-35b-a3b'])
  })

  it('a second name during the mission is listed; the row keeps the one the mission was dispatched on', () => {
    enterWorld(modelWorld(), Q4.profile)
    const c = missionOn(Q4.model)
    c.ingest({ type: 'session.ready', model: Q38.model })
    const row = rowOf(c)
    expect(row.model).toBe(Q4.model)
    expect(row.serving.modelsSaid).toEqual([Q4.model, Q38.model])
  })

  it('an engine that named no model: null, and no build is read from this environment for it', () => {
    enterWorld(modelWorld(), Q4.profile)
    const c = createMissionCollector()
    c.ingest({ type: 'session.ready', capabilities: [] })
    const row = rowOf(c)
    expect(row.model).toBeNull()
    expect(row.llamaBuild).toBeNull()
    expect(row.serving.why).toMatch(/the engine never named its model/)
  })

  it('a row built by a caller that passed no reading says so with null, as a row without the fields does not', () => {
    const row = buildMissionRecord(missionOn(Q4.model), { missionId: 'x' })
    expect(row.model).toBe(Q4.model)
    expect(row.llamaBuild).toBeNull()
    expect(row.serving).toBeNull()
  })
})

describe('the build is named only where something names it', () => {
  it('this environment names another model than the engine said: no build, and why', () => {
    enterWorld(modelWorld(), Q38.profile)
    const s = servingFromEnv({ said: Q4.model })
    expect(s.llamaBuild).toBeNull()
    expect(s.buildFrom).toBeNull()
    expect(s.why).toContain(`names model ${Q38.model} and the engine said ${Q4.model}`)
  })

  it('a descriptor that names no build: the pinned build, marked as not the descriptor\'s word', () => {
    enterWorld(modelWorld({ descriptors: { [Q38.model]: `name: ${Q38.model}\nfamily: qwen-chatml\n` } }), Q38.profile)
    expect(servingFromEnv({ said: Q38.model })).toMatchObject({ llamaBuild: LLAMA_CPP_BUILD, buildFrom: 'pinned', descriptor: Q38.model, why: null })
  })

  it('no model.yaml beside the model: nothing names the build, and the weights file is still named', () => {
    const world = modelWorld({ descriptors: { [Q38.model]: null } })
    enterWorld(world, Q38.profile)
    const s = servingFromEnv({ said: Q38.model })
    expect([s.llamaBuild, s.buildFrom, s.descriptor]).toEqual([null, null, null])
    expect(s.weightsFile).toBe(Q38.gguf)
    expect(s.why).toContain(`no model.yaml in ${world.modelDir(Q38)}`)
  })

  it('a weights file that cannot be told (the profile names one that is not there): null with the reason, and the build stands', () => {
    enterWorld(modelWorld({ profiles: { [Q4.profile]: Q4_PROFILE.replace(`model_file: ${Q4.gguf}`, 'model_file: Gone.gguf') } }), Q4.profile)
    const s = servingFromEnv({ said: Q4.model })
    expect(s).toMatchObject({ weightsFile: null, llamaBuild: Q4.build, buildFrom: 'descriptor' })
    expect(s.why).toMatch(/the weights file could not be told \(No GGUF found for 'qwen4-35b-a3b' at .*Gone\.gguf/)
  })

  it('a descriptor the engine would refuse: no build, and the engine\'s own sentence as the reason', () => {
    enterWorld(modelWorld({ descriptors: { [Q38.model]: `name: ${Q38.model}\nfamily: qwen9\n` } }), Q38.profile)
    const s = servingFromEnv({ said: Q38.model })
    expect(s.llamaBuild).toBeNull()
    expect(s.why).toMatch(/unknown family "qwen9": this engine drives qwen-chatml/)
  })

  it('another provider: no llama.cpp build of CynCo\'s serves it', () => {
    enterWorld(modelWorld({ profiles: { ollama: 'name: ollama\nprovider: ollama\nmodel: qwen3.6:27b\n' } }), 'ollama')
    const s = servingFromEnv({ said: 'qwen3.6:27b' })
    expect(s).toMatchObject({ profile: 'ollama', provider: 'ollama', llamaBuild: null, buildFrom: null })
    expect(s.why).toMatch(/provider ollama/)
  })

  it('LOCALCODE_MODEL_PATH naming another model\'s weights: the build is that folder\'s, and the row says whose', () => {
    const world = modelWorld()
    enterWorld(world, Q38.profile, { LOCALCODE_MODEL_PATH: join(world.modelDir(Q4), Q4.gguf) })
    const s = servingFromEnv({ said: Q38.model })
    expect(s).toMatchObject({ llamaBuild: Q4.build, buildFrom: 'descriptor', descriptor: Q4.model, weightsFile: Q4.gguf })
    expect(s.why).toContain(`the engine calls the model ${Q38.model}`)
    expect(s.why).toContain(Q4.model)
  })

  it('no profile named: the reading is the default profile\'s, as the engine\'s is', () => {
    enterWorld(modelWorld({ profiles: { default: Q38_PROFILE.replace('name: qwen38', 'name: default') } }), null)
    expect(servingFromEnv({ said: Q38.model })).toMatchObject({ profile: 'default', llamaBuild: Q38.build, buildFrom: 'descriptor' })
  })

  it('the shipped descriptors of the two installed models name the builds the fixture expects', () => {
    expect(shippedDescriptor(Q38.model)).toMatch(/^llama_build: b9529$/m)
    expect(shippedDescriptor(Q4.model)).toMatch(/^llama_build: b12973$/m)
  })
})

describe('the driver writes the reading on the row and says it where the operator looks', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const driver = readFileSync(join(here, '..', 'cynco-mission-driver.mjs'), 'utf8')

  it('the record is built with the reading, held against the name the engine said', () => {
    expect(driver).toMatch(/import \{ servingFromEnv, servedLine \} from '\.\/cynco-serving\.mjs'/)
    expect(driver).toMatch(/serving: servingFromEnv\(\{ said: collector\.model \}\)/)
    expect(driver).toMatch(/console\.log\(`\[ledger\] \$\{servedLine\(record\)\}`\)/)
  })

  it('the line names both, and says what is not known instead of leaving it out', () => {
    enterWorld(modelWorld(), Q4.profile)
    expect(servedLine(rowOf(missionOn(Q4.model)))).toBe('served by qwen4-35b-a3b (Qwen4-35B-A3B-Q4_K_M.gguf) on llama.cpp b12973 (profile qwen4; the build is the one its model.yaml names)')
    enterWorld(modelWorld({ descriptors: { [Q38.model]: null } }), Q38.profile)
    expect(servedLine(rowOf(missionOn(Q38.model)))).toMatch(/^served by qwen3\.8-27b-nvfp4 \(Qwen3\.8-27B-NVFP4-MTP-VERY-HIGH\.gguf\) on a llama\.cpp build nothing names \(profile qwen38; no model\.yaml in /)
    expect(servedLine(buildMissionRecord(createMissionCollector(), { missionId: 'x' }))).toBe('served by a model the engine never named; the build was not read')
  })
})
