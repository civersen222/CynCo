/**
 * The rules of a model switch on a running engine (model-choice design, slice M3; F292): who holds the card, which
 * profile a name means, and what each outcome says and changes. The process manager and the launch plan are
 * stand-ins here; `modelSwitch.test.ts` shows the manager against a stand-in server, and `bootstrapSwitch.test.ts`
 * the real launch plan's refusals reaching the answer.
 */
import { describe, expect, it } from 'vitest'
import { cardHeldBy, resolveSwitchTarget, switchToProfile, type ModelSwitchDeps, type ServingModel } from '../../llama/modelSwitch.js'
import type { LocalCodeConfig } from '../../config.js'
import type { LlamaLaunch } from '../../bootstrapProvider.js'
import type { ModelSwitchResult, ProcessManagerConfig } from '../../llama/processManager.js'

const Q38 = { profile: 'default', model: 'qwen3.8-27b-nvfp4', contextLength: 131072 }
const Q4 = { profile: 'qwen4', model: 'qwen4-35b-a3b', contextLength: 262144 }

/** A stand-in engine serving Qwen3.8, with a `qwen4` profile beside its `default`. */
function engine(over: Partial<ModelSwitchDeps> & { result?: ModelSwitchResult; notice?: string } = {}) {
  let serving: ServingModel = { ...Q38 }
  const calls: string[] = []
  const switched: Array<{ next: ProcessManagerConfig; load: string | undefined }> = []
  const configs: Record<string, Partial<LocalCodeConfig>> = {
    default: { provider: 'llama-cpp', model: Q38.model, contextLength: Q38.contextLength },
    qwen4: { provider: 'llama-cpp', model: Q4.model, contextLength: Q4.contextLength },
    cloud: { provider: 'ollama', model: 'qwen3:14b' },
    empty: { provider: 'llama-cpp', model: undefined },
  }
  const launchFor = (model: string): ProcessManagerConfig => ({ binaryPath: `/bin/${model}/llama-server`, modelPath: `/models/${model}.gguf`, port: 1 })
  const argsOf = (c: ProcessManagerConfig) => ({ binary: c.binaryPath, args: ['--model', c.modelPath] })
  const deps: ModelSwitchDeps = {
    serving: () => serving,
    heldBy: () => null,
    profiles: () => Object.keys(configs),
    configFor: (profile) => {
      if (!(profile in configs)) throw new Error(`Profile not found: ${profile}`)
      return configs[profile] as LocalCodeConfig
    },
    plan: async (config) => ({
      managerConfig: { ...launchFor(config.model!), ...(over.notice ? { loadNotice: over.notice } : {}) },
      contextLength: config.contextLength!, capabilityOverride: undefined, reasoningOff: undefined,
      loadNotice: over.notice, modelsDir: '/models', adaptersDir: '/adapters',
    } satisfies LlamaLaunch),
    manager: {
      switchModel: async (next, opts) => { switched.push({ next, load: opts?.load }); return over.result ?? { kind: 'switched' } },
      launch: () => ({ ...argsOf(launchFor(serving.model)) }),
      launchOf: (next) => argsOf(next),
    },
    lazy: true,
    pinnedByEnv: () => null,
    adopt: (profile, config, launch) => { calls.push(`adopt ${profile}`); serving = { profile, model: config.model!, contextLength: launch.contextLength } },
    keep: (profile) => { calls.push(`keep ${profile}`); return null },
    begin: () => { calls.push('begin'); return () => { calls.push('end') } },
    log: () => {},
    ...over,
  }
  return { deps, calls, switched, serving: () => serving }
}

describe('cardHeldBy: who holds the card', () => {
  const free = { contained: false, activities: [], busy: null, openRuns: [] }
  it('nobody', () => expect(cardHeldBy(free)).toBeNull())
  it('an unattended run\'s own engine keeps its model', () => {
    expect(cardHeldBy({ ...free, contained: true })).toMatch(/unattended run .* keeps the model it was started on/)
  })
  it('a turn of this engine', () => {
    expect(cardHeldBy({ ...free, activities: [{ kind: 'turn', since: 0 }] })).toMatch(/^a turn is running/)
  })
  it('a model request of this engine (a compaction, a sub-agent)', () => {
    expect(cardHeldBy({ ...free, activities: [{ kind: 'request', since: 0 }] })).toMatch(/request to the model is in flight/)
  })
  it('a daemon task\'s claim in gpu-busy.json, by its name', () => {
    expect(cardHeldBy({ ...free, busy: { triggerId: 'mfl-dynasty/weekly', task: 'weekly digest' } })).toMatch(/held by a scheduled task \(mfl-dynasty\/weekly: weekly digest\)/)
  })
  it('a mission or daemon task with an open integrity baseline, by its run', () => {
    expect(cardHeldBy({ ...free, openRuns: ['c21-w6-20261208T101500-ab12', 'x'] })).toMatch(/a mission or daemon task is running \(c21-w6-20261208T101500-ab12 and 1 more\)/)
  })
  it('a switch that is still running, said as that and not as some other request', () => {
    expect(cardHeldBy({ ...free, activities: [{ kind: 'request', label: 'model-switch', since: 0 }] })).toBe('a model switch is already running; wait for it to end')
    // A load an app asked for (F332) is named as that, not as a compaction, a side query or a sub-agent.
    expect(cardHeldBy({ ...free, activities: [{ kind: 'request', label: 'app-model-load', since: 0 }] })).toBe('the model is being loaded because an app asked for it; wait for it to end')
  })
  it('a picture being made is the image box\'s card, not this one', () => {
    expect(cardHeldBy({ ...free, activities: [{ kind: 'picture', since: 0 }] })).toBeNull()
  })
})

describe('resolveSwitchTarget: the profile a typed name means', () => {
  const rows = [{ profile: 'default', model: 'qwen3.8-27b-nvfp4' }, { profile: 'qwen4', model: 'qwen4-35b-a3b' }, { profile: 'daemon', model: 'qwen3.8-27b-nvfp4' }]
  it('a profile\'s own name', () => expect(resolveSwitchTarget('qwen4', rows)).toEqual({ profile: 'qwen4' }))
  it('the name of the model one profile runs', () => expect(resolveSwitchTarget('qwen4-35b-a3b', rows)).toEqual({ profile: 'qwen4' }))
  it('a model several profiles run is refused with their names', () => {
    const r = resolveSwitchTarget('qwen3.8-27b-nvfp4', rows) as { refusal: string }
    expect(r.refusal).toMatch(/2 profiles run a model named "qwen3\.8-27b-nvfp4" \(default, daemon\); name the profile/)
  })
  it('a name nothing has is refused with the profiles there are', () => {
    const r = resolveSwitchTarget('gemma4', rows) as { refusal: string }
    expect(r.refusal).toMatch(/no profile named "gemma4", and no profile runs a model of that name/)
    expect(r.refusal).toContain('qwen4 (qwen4-35b-a3b)')
  })
})

describe('switchToProfile: it switches', () => {
  it('a warm switch: the manager is handed the launch, the engine adopts it, the choice is kept, the chat is told', async () => {
    const e = engine()
    const out = await switchToProfile('qwen4', e.deps)
    expect(out.kind).toBe('switched')
    expect(out.ok).toBe(true)
    expect(out.message).toBe('Switched to qwen4-35b-a3b (profile qwen4, context 262,144 tokens). The conversation is kept: the next message is answered by qwen4-35b-a3b.')
    expect(out.serving).toEqual(Q4)
    expect(e.switched).toHaveLength(1)
    expect(e.switched[0].next.modelPath).toBe('/models/qwen4-35b-a3b.gguf')
    expect(e.switched[0].load).toBe('if-running') // a lazy engine: with no server up, only the next load changes
    expect(e.calls).toEqual(['begin', 'adopt qwen4', 'keep qwen4', 'end'])
  })

  it('a lazy engine with no model loaded: nothing is stopped, and the answer says so', async () => {
    const e = engine({ result: { kind: 'next-load' } })
    const out = await switchToProfile('qwen4', e.deps)
    expect(out.kind).toBe('next-load')
    expect(out.ok).toBe(true)
    expect(out.message).toMatch(/^qwen4-35b-a3b \(profile qwen4, context 262,144 tokens\) is the model now\. No model was loaded, so nothing was stopped: it loads with the next message/)
    expect(e.calls).toEqual(['begin', 'adopt qwen4', 'keep qwen4', 'end'])
  })

  it('an eager engine asks the manager to start the other model whatever was running', async () => {
    const e = engine({ lazy: false })
    await switchToProfile('qwen4', e.deps)
    expect(e.switched[0].load).toBe('always')
  })

  it('a model with no qualification record is switched to, with its notice in the answer and not said twice', async () => {
    const notice = "model 'qwen4-35b-a3b' has not been measured on this PC on llama.cpp build b12973 (no record); it is served for this chat, but an unattended run would be refused"
    const e = engine({ notice })
    const out = await switchToProfile('qwen4', e.deps)
    expect(out.kind).toBe('switched')
    expect(out.message).toContain(` M${notice.slice(1)}.`) // it starts a sentence here
    expect(e.switched[0].next.loadNotice).toBeUndefined() // the manager is not left owing the same notice to the chat
  })

  it('a choice that could not be kept is said, and the switch stands', async () => {
    const e = engine({ keep: () => 'C:/x/serving-profile.json could not be written (EACCES)' })
    const out = await switchToProfile('qwen4', e.deps)
    expect(out.ok).toBe(true)
    expect(out.message).toMatch(/The choice could not be kept for the next engine start: C:\/x\/serving-profile\.json could not be written \(EACCES\)\.$/)
  })

  it('the profile already serving restarts nothing', async () => {
    const e = engine()
    const out = await switchToProfile('default', e.deps)
    expect(out.kind).toBe('same')
    expect(out.ok).toBe(true)
    expect(out.message).toBe('qwen3.8-27b-nvfp4 (profile default) is what this engine serves already; nothing was restarted.')
    expect(e.switched).toHaveLength(0)
  })
})

describe('switchToProfile: refused by name, with nothing stopped', () => {
  const refusedWith = async (over: Parameters<typeof engine>[0], profile: string, opts?: { contextUsed?: number | null }) => {
    const e = engine(over)
    const out = await switchToProfile(profile, e.deps, opts)
    expect(out.kind).toBe('refused')
    expect(out.ok).toBe(false)
    expect(e.switched).toHaveLength(0) // the manager was never asked: nothing was stopped
    expect(e.calls).not.toContain('adopt ' + profile)
    expect(e.calls).not.toContain('keep ' + profile)
    expect(out.serving).toEqual(Q38)
    expect(out.message).toMatch(/qwen3\.8-27b-nvfp4 still serves\.$/)
    return out.message
  }

  it('while a turn holds the card', async () => {
    expect(await refusedWith({ heldBy: () => 'a turn is running; stop it or wait for it to end' }, 'qwen4'))
      .toBe('Not switched to qwen4: a turn is running; stop it or wait for it to end. qwen3.8-27b-nvfp4 still serves.')
  })
  it('a profile that does not exist, with the profiles there are', async () => {
    expect(await refusedWith({}, 'gemma')).toMatch(/there is no profile named "gemma"\. Profiles here: default, qwen4, cloud, empty\./)
  })
  it('a profile on another provider', async () => {
    expect(await refusedWith({}, 'cloud')).toMatch(/profile "cloud" runs on the provider "ollama", and this engine serves llama\.cpp/)
  })
  it('a name that is not a profile name is refused before any file is looked for', async () => {
    let looked = false
    const said = await refusedWith({ configFor: () => { looked = true; throw new Error('should not be asked') } }, '../../secrets')
    expect(said).toBe('Not switched to ../../secrets: "../../secrets" is not a profile name (letters, digits, dots, dashes and underscores). qwen3.8-27b-nvfp4 still serves.')
    expect(looked).toBe(false)
  })
  it('a profile that names no model', async () => {
    expect(await refusedWith({}, 'empty')).toMatch(/profile "empty" names no model/)
  })
  it('what the launch plan refuses, in the plan\'s own words', async () => {
    const said = 'llama.cpp build b12973 is not installed: C:/home/bin-b12973/llama-server.exe is not there'
    expect(await refusedWith({ plan: async () => { throw new Error(said) } }, 'qwen4')).toBe(`Not switched to qwen4: ${said}. qwen3.8-27b-nvfp4 still serves.`)
  })
  it('a variable of this process that pins the model', async () => {
    expect(await refusedWith({ pinnedByEnv: () => 'LOCALCODE_MODEL is set in this engine\'s environment and outranks every profile\'s model' }, 'qwen4')).toMatch(/LOCALCODE_MODEL is set/)
  })
  it('a conversation longer than the other model\'s context', async () => {
    const e = engine()
    e.deps.serving = () => ({ ...Q4 })
    e.deps.manager.launch = () => ({ binary: '/bin/qwen4-35b-a3b/llama-server', args: ['--model', '/models/qwen4-35b-a3b.gguf'] })
    const out = await switchToProfile('default', e.deps, { contextUsed: 180000 })
    expect(out.kind).toBe('refused')
    expect(out.message).toMatch(/the conversation holds about 180,000 tokens, and qwen3\.8-27b-nvfp4 is served with 131,072 on this profile/)
    expect(e.switched).toHaveLength(0)
  })
  it('a conversation that fits is not refused for its length', async () => {
    const e = engine()
    const out = await switchToProfile('qwen4', e.deps, { contextUsed: 120000 })
    expect(out.kind).toBe('switched')
  })
  it('the manager\'s own refusal (a launch that can never fit) is passed on', async () => {
    const e = engine({ result: { kind: 'refused', reason: 'this launch can never fit on this card: 40000 MiB expected of 32607 MiB in all' } })
    const out = await switchToProfile('qwen4', e.deps)
    expect(out.kind).toBe('refused')
    expect(out.message).toMatch(/^Not switched to qwen4: this launch can never fit on this card/)
    expect(e.calls).toEqual(['begin', 'end']) // nothing adopted, nothing kept
  })
})

describe('switchToProfile: a start that fails', () => {
  it('says the model it had was started again, adopts nothing and keeps nothing', async () => {
    const e = engine({ result: { kind: 'failed', reason: 'Failed to start llama-server on port 8081: llama-server exited with code 1 before it answered /health', serving: 'previous' } })
    const out = await switchToProfile('qwen4', e.deps)
    expect(out.kind).toBe('failed')
    expect(out.ok).toBe(false)
    expect(out.message).toBe('qwen4-35b-a3b did not start: Failed to start llama-server on port 8081: llama-server exited with code 1 before it answered /health. qwen3.8-27b-nvfp4 was started again and serves as before.')
    expect(out.serving).toEqual(Q38)
    expect(e.calls).toEqual(['begin', 'end'])
  })
  it('says so when the model it had did not come back either', async () => {
    const e = engine({ result: { kind: 'failed', reason: 'refused: VRAM held by other processes', serving: 'none', restoreError: 'refused: VRAM held by other processes' } })
    const out = await switchToProfile('qwen4', e.deps)
    expect(out.message).toMatch(/qwen3\.8-27b-nvfp4 did not come back either: refused: VRAM held by other processes\. No model is loaded now; the next message tries to load qwen3\.8-27b-nvfp4\.$/)
    expect(e.serving()).toEqual(Q38)
  })
})
