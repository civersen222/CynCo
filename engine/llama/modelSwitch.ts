/**
 * A model switch on a running engine (model-choice design, section 5; slice M3; F292).
 *
 * `/model <name>`, `profile.activate` and the dashboard's model list all end here. A switch activates another
 * profile: profiles stay the one way to say which model runs. It is made between turns and never inside one, and
 * it either happens or is refused by name; the model's label never changes without its server.
 *
 * In order, and nothing is stopped before the last step:
 *   1. who holds the card (`cardHeldBy`): an unattended run's own engine, a turn or a model request of this
 *      engine, a daemon task's claim in `gpu-busy.json`, a mission or daemon task with an open integrity baseline;
 *   2. the profile: it must exist and be readable, and name a model for llama.cpp;
 *   3. the launch: `planLlamaLaunch` (`engine/bootstrapProvider.ts`), the very checks an engine start runs, so an
 *      unknown dialect, a missing build, a profile value the descriptor rules out and the rest are refused in the
 *      same words; a model with no qualification record is planned with its notice, for a chat;
 *   4. the conversation: one that holds more than the other model's context is refused, since it could not be
 *      rendered for it;
 *   5. the process manager's `switchModel`, which refuses a launch that can never fit, still with nothing stopped,
 *      and otherwise saves the slot, stops, starts and waits for health, putting the old model back when the new
 *      one does not start.
 * After a switch that took, the engine's own state follows (`adopt`) and the choice is kept for the next engine
 * start (`keep`, `servingChoice.ts`).
 *
 * This module decides and words; it starts no process itself. `bootstrapProvider` wires the real readers.
 */
import type { LocalCodeConfig } from '../config.js'
import type { LlamaLaunch } from '../bootstrapProvider.js'
import type { ModelSwitchResult, ProcessManagerConfig } from './processManager.js'
import type { ActivitySnapshot } from '../power/activity.js'
import { PROFILE_NAME_RE } from './servingChoice.js'
import { APP_LOAD_ACTIVITY } from './appLoad.js'

/** What an engine serves: the profile it was started on or last switched to, its model, and the context it is served with. */
export type ServingModel = { profile: string | null; model: string; contextLength: number | null }

/**
 * What a switch answered. `message` is the whole sentence for the chat. `ok` is true when the engine serves, or
 * will load, what was asked for (`switched`, `next-load`, `same`); `refused` stopped nothing; `failed` tried and
 * says in its message which model serves now. `serving` is what serves after the call.
 */
export type ModelSwitchOutcome = {
  kind: 'switched' | 'next-load' | 'same' | 'refused' | 'failed'
  ok: boolean
  message: string
  serving: ServingModel
}

export type ModelSwitchDeps = {
  /** What this engine serves now. */
  serving: () => ServingModel
  /** Who holds the card, as a sentence, or null when nobody does (`cardHeldBy` over the live readers). */
  heldBy: () => string | null
  /** The profile names there are, for the refusal that names them. */
  profiles: () => string[]
  /** The configuration the engine would start with on `profile`; throws when the profile is not there or unusable. */
  configFor: (profile: string) => LocalCodeConfig
  /** The launch for that configuration, with every check an engine start runs; throws each refusal by name. */
  plan: (config: LocalCodeConfig, profile: string) => Promise<LlamaLaunch>
  manager: {
    switchModel(next: ProcessManagerConfig, opts?: { load?: 'if-running' | 'always' }): Promise<ModelSwitchResult>
    launch(): { binary: string; args: string[] }
    launchOf(next: ProcessManagerConfig): { binary: string; args: string[] }
  }
  /** A lazy engine loads on the first request: with no server up, a switch only changes what loads next. */
  lazy: boolean
  /** A variable of this process that outranks every profile's model, as a sentence, or null. */
  pinnedByEnv: () => string | null
  /** The engine's own state follows the model that serves: the configuration in place, the provider's facts. */
  adopt: (profile: string, config: LocalCodeConfig, launch: LlamaLaunch) => void
  /** Keeps the choice for the next engine start; why not, when it could not be kept. */
  keep: (profile: string) => string | null
  /** Marks the switch as work in progress (holds the PC awake, keeps the idle unload away); returns its end. */
  begin: () => () => void
  log?: (line: string) => void
}

/**
 * The label a running switch carries in the activity registry (kind `request`, a kind the box reporter and the
 * watcher already know): `cardHeldBy` names a second switch asked meanwhile as that, not as some other request.
 */
export const SWITCH_ACTIVITY = 'model-switch'

const count = (n: number) => n.toLocaleString('en-US')
/** A reason as a sentence: refusals come from many writers, some with a full stop and some without. */
const sentence = (s: string) => { const t = s.trim(); return /[.!?]$/.test(t) ? t : `${t}.` }
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * Who holds the card, from this engine's point of view, or null. A picture being made is not asked: it is the
 * image box's card. The order is the order of certainty: what this process is, what it has open, what another
 * process claimed, what a starter left open.
 */
export function cardHeldBy(o: {
  contained: boolean
  activities: ActivitySnapshot[]
  busy: { triggerId: string; task: string } | null
  openRuns: string[]
}): string | null {
  if (o.contained) return 'this engine is running an unattended run (a mission or a daemon task), which keeps the model it was started on'
  if (o.activities.some(a => a.kind === 'turn')) return 'a turn is running; stop it or wait for it to end'
  if (o.activities.some(a => a.kind === 'oneshot')) return 'a scheduled task of this engine is running'
  if (o.activities.some(a => a.kind === 'request' && a.label === SWITCH_ACTIVITY)) return 'a model switch is already running; wait for it to end'
  if (o.activities.some(a => a.kind === 'request' && a.label === APP_LOAD_ACTIVITY)) return 'the model is being loaded because an app asked for it; wait for it to end'
  if (o.activities.some(a => a.kind === 'request')) return 'a request to the model is in flight (a compaction, a side query or a sub-agent); wait for it to end'
  if (o.busy) return `the graphics card is held by a scheduled task (${o.busy.triggerId}: ${o.busy.task}); the model is switched when it has ended`
  if (o.openRuns.length > 0) {
    const more = o.openRuns.length > 1 ? ` and ${o.openRuns.length - 1} more` : ''
    return `a mission or daemon task is running (${o.openRuns[0]}${more}); the model is switched when it has ended`
  }
  return null
}

/**
 * The profile a typed name means: a profile of that name, else the one profile whose model has that name. A name
 * several profiles share as their model, or one nothing has, is refused with the names there are.
 */
export function resolveSwitchTarget(name: string, rows: Array<{ profile: string; model: string | null }>): { profile: string } | { refusal: string } {
  const asked = name.trim()
  if (rows.some(r => r.profile === asked)) return { profile: asked }
  const byModel = rows.filter(r => r.model === asked)
  if (byModel.length === 1) return { profile: byModel[0].profile }
  if (byModel.length > 1) {
    return { refusal: `${byModel.length} profiles run a model named "${asked}" (${byModel.map(r => r.profile).join(', ')}); name the profile` }
  }
  const known = rows.map(r => r.model ? `${r.profile} (${r.model})` : r.profile).join(', ')
  return { refusal: `there is no profile named "${asked}", and no profile runs a model of that name. Profiles here: ${known || 'none'}` }
}

export async function switchToProfile(profile: string, deps: ModelSwitchDeps, opts: { contextUsed?: number | null } = {}): Promise<ModelSwitchOutcome> {
  const log = deps.log ?? ((line: string) => console.log(line))
  const before = deps.serving()
  const refused = (reason: string): ModelSwitchOutcome => {
    log(`[model-switch] to ${profile}: refused: ${reason}`)
    return { kind: 'refused', ok: false, message: `Not switched to ${profile}: ${sentence(reason)} ${before.model} still serves.`, serving: before }
  }

  // A name is looked up as a file name: one that is not a profile name names no profile, whoever sent it.
  if (!PROFILE_NAME_RE.test(profile)) return refused(`"${profile}" is not a profile name (letters, digits, dots, dashes and underscores)`)

  const held = deps.heldBy()
  if (held) return refused(held)

  const pinned = deps.pinnedByEnv()
  if (pinned) return refused(pinned)

  let config: LocalCodeConfig
  try {
    config = deps.configFor(profile)
  } catch (e) {
    const known = deps.profiles()
    if (!known.includes(profile)) return refused(`there is no profile named "${profile}". Profiles here: ${known.join(', ') || 'none'}`)
    return refused(`profile "${profile}" cannot be used: ${errorText(e)}`)
  }
  if (config.provider !== 'llama-cpp') {
    return refused(`profile "${profile}" runs on the provider "${config.provider}", and this engine serves llama.cpp; a change of provider is made by starting the engine on that profile`)
  }
  if (!config.model) return refused(`profile "${profile}" names no model`)

  let launch: LlamaLaunch
  try {
    launch = await deps.plan(config, profile)
  } catch (e) {
    return refused(errorText(e))
  }

  const now = deps.manager.launch()
  const then = deps.manager.launchOf(launch.managerConfig)
  if (now.binary === then.binary && JSON.stringify(now.args.filter(notLora(now.args))) === JSON.stringify(then.args)) {
    // Nothing to restart; what the profile holds beside the launch (its temperature, its tool scoping) is applied,
    // as activating a profile means, and the choice is the last one made.
    deps.adopt(profile, config, launch)
    deps.keep(profile)
    const serving = deps.serving()
    log(`[model-switch] to ${profile}: the same launch as the one serving; nothing restarted`)
    return { kind: 'same', ok: true, message: `${serving.model} (profile ${profile}) is what this engine serves already; nothing was restarted.`, serving }
  }

  const used = opts.contextUsed
  if (typeof used === 'number' && used > launch.contextLength) {
    return refused(`the conversation holds about ${count(used)} tokens, and ${config.model} is served with ${count(launch.contextLength)} on this profile, so it could not be handed over whole. Start a new chat, or compact this one first (/compact in the terminal app)`)
  }

  const end = deps.begin()
  let result: ModelSwitchResult
  try {
    // The notice is said with the switch's own answer, below, not a second time at the load.
    const { loadNotice: _said, ...managerConfig } = launch.managerConfig
    result = await deps.manager.switchModel(managerConfig, { load: deps.lazy ? 'if-running' : 'always' })
  } catch (e) {
    end()
    return refused(`the switch itself failed before anything was started: ${errorText(e)}`)
  }
  try {
    if (result.kind === 'refused') return refused(result.reason)
    if (result.kind === 'failed') {
      const tail = result.serving === 'previous'
        ? `${before.model} was started again and serves as before.`
        : `${before.model} did not come back either: ${sentence(result.restoreError ?? 'no reason given')} No model is loaded now; ${deps.lazy ? `the next message tries to load ${before.model}` : 'restart the engine, or switch again'}.`
      log(`[model-switch] to ${profile}: failed: ${result.reason}; serving ${result.serving}`)
      return { kind: 'failed', ok: false, message: `${config.model} did not start: ${sentence(result.reason)} ${tail}`, serving: before }
    }
    deps.adopt(profile, config, launch)
    const notKept = deps.keep(profile)
    const serving = deps.serving()
    const what = `${serving.model} (profile ${profile}, context ${count(launch.contextLength)} tokens)`
    const head = result.kind === 'switched'
      ? `Switched to ${what}. The conversation is kept: the next message is answered by ${serving.model}.`
      : `${what} is the model now. No model was loaded, so nothing was stopped: it loads with the next message, and the conversation is kept.`
    // The notice is written to follow a log prefix ("model 'x' has not been measured ..."); here it starts a sentence.
    const notice = launch.loadNotice ? ` ${sentence(launch.loadNotice.charAt(0).toUpperCase() + launch.loadNotice.slice(1))}` : ''
    const kept = notKept ? ` The choice could not be kept for the next engine start: ${sentence(notKept)}` : ''
    log(`[model-switch] to ${profile}: ${result.kind} (${serving.model}, context ${launch.contextLength})`)
    return { kind: result.kind, ok: true, message: head + notice + kept, serving }
  } finally {
    end()
  }
}

/** Drops `--lora <path>` from a launch's arguments: an adapter is loaded on top of a launch, not part of the profile. */
function notLora(args: string[]): (arg: string, i: number) => boolean {
  const at = args.indexOf('--lora')
  return (_arg, i) => at < 0 || (i !== at && i !== at + 1)
}
