import type { S5Decision } from './types.js'
import type { S5DecisionEvent } from '../bridge/protocol.js'

/**
 * The `s5.decision` frame, built once for both emit sites in the loop (the
 * per-message decision and the stuck-loop re-evaluation).
 *
 * The frame's readers — the 9161 dashboard S5 panel and the ledger collector
 * (scripts/cynco-ledger.mjs s5Decisions) — read `toolRestriction` and
 * `modelSwitch`. Both sites used to fill those from `decision.toolRestriction`
 * and `decision.modelSwitch`, fields `S5Decision` has never had; its names are
 * `tools` and `model`. So every frame said "tools: none" and the ledger's
 * column was always null, however often C7 restricted. The frame keeps the
 * names its readers use and takes the values from where they are.
 */
export function s5DecisionEvent(
  decision: S5Decision,
  opts: { enforced: boolean; authority: S5DecisionEvent['authority']; source?: 'stuck-reeval' },
): S5DecisionEvent {
  return {
    type: 's5.decision',
    reasoning: decision.reasoning,
    contextAction: decision.contextAction,
    toolRestriction: decision.tools ?? null,
    modelSwitch: decision.model ?? null,
    ruleIds: decision.ruleIds ?? [],
    enforced: opts.enforced,
    authority: opts.authority,
    ...(opts.source ? { source: opts.source } : {}),
    timestamp: Date.now(),
  }
}

/** The model each loop last had refused, so that a standing decision is said once. Keyed by the loop: no loop holds a field for it. */
const lastRefusedFor = new WeakMap<object, string>()

/**
 * The log line for an enforced model decision, or null when there is nothing new to say.
 *
 * Under llama.cpp the loop refuses a model name handed to it inside a turn (a switch is made between turns, by
 * `/model` or the model list: `modelSwitchRefusal`, `engine/config.ts`), and S5 decides afresh at every turn, so one
 * standing decision wrote the same REFUSED line each time. The refusal is written once for a model, and again when
 * the decision has changed in between (another model, or a switch that was taken). A switch that was taken is always
 * written. `owner` is the loop the decision was made for.
 */
export function modelDecisionLogLine(owner: object, model: string, refused: string | null): string | null {
  if (refused === null) {
    lastRefusedFor.delete(owner)
    return `[s5] ENFORCE: model switch to ${model}`
  }
  if (lastRefusedFor.get(owner) === model) return null
  lastRefusedFor.set(owner, model)
  return `[s5] model switch to ${model} REFUSED: ${refused} (said once: the same decision is refused at every turn until the model is switched)`
}
