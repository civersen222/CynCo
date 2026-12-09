/**
 * The thinking-cap regulator: System 3's resource bargain with generating.
 *
 * How many tokens a model call may spend reasoning before its first answer token is a
 * resource the agent gives its operational unit generating for one call. It was one fixed
 * number, the profile's `reasoning_budget`. Here it is decided per call from what the
 * agent has already sensed, inside a floor and a ceiling that are policy. The design, the
 * loop it closes and what would show it effective: docs/decisions/2026-12-08-dynamic-thinking-cap.md.
 *
 * This file is the decision alone: pure functions, no I/O, no clock. Who senses, who
 * carries the decision to the model call and who records it is `CyberneticsGovernance`
 * (`decideThinkingCap`, `observeThinkingCall`) and the conversation loop.
 *
 * The numbers below are constants and not governance parameters, for the reason
 * `channelLoads.ts` gives for its own: the population perturbs governance parameters, and
 * a policy bound that a population member can move is not a policy. They become
 * parameters when a measurement gives a reason to tune one.
 */

/**
 * The least the regulator ever gives a call: the engine's own default launch budget
 * (`reasoningBudgetArg`, engine/config.ts). The stuck tier's 64 (`STUCK_THINKING_CAP`,
 * engine/engine/callModel.ts) is below it and is not the regulator's: the smaller of the
 * two reaches the request.
 */
export const THINKING_CAP_FLOOR = 256
/** `classifyTask`'s complexity from which a task counts as hard: debugging (5), multi-step (6), architectural (8). */
export const HARD_TASK_COMPLEXITY = 5
/** A message of the lowest complexity is trivial only when it is this short ("thanks", "ok", "go on"). */
export const TRIVIAL_MAX_WORDS = 3
/** A call that acted having used this share of its cap or less had thought to spare. */
export const SPARE_FRACTION = 0.25
/** After this many caps the model server did not hold, the regulator stops lowering for the session. */
export const UNHELD_LIMIT = 2
/** No stuck count halves further than this; the floor is reached long before. */
const MAX_STUCK_HALVINGS = 16

export type ThinkingCapBounds = { floor: number; ceiling: number }

/**
 * The policy's bounds from the launch's `--reasoning-budget`. A request-level cap can only
 * end reasoning earlier than the launch budget does, so that number is the ceiling by
 * construction, and no bound is stated for a launch that is unlimited (-1), has thinking
 * off (0) or is not a whole number: then nothing is decided and the launch flag stands.
 */
export function thinkingCapBounds(launchBudget: number | null | undefined): ThinkingCapBounds | null {
  if (typeof launchBudget !== 'number' || !Number.isInteger(launchBudget) || launchBudget <= 0) return null
  return { floor: Math.min(THINKING_CAP_FLOOR, launchBudget), ceiling: launchBudget }
}

/** What came back from one sealed model call: the regulator's evidence about its last decision. */
export type ThinkingCallReading = {
  /** The cap the regulator had decided for that call. */
  cap: number
  /** Reasoning tokens the call spent; null when nothing measured them. */
  reasoningTokens: number | null
  /** The reasoning reached the cap on the request and the server was asked to end it. */
  endedByCap: boolean
  /** The reply was cut at the output limit with no answer token: it was still reasoning (F269). */
  cutWhileReasoning: boolean
  /** Tool calls the reply made. */
  toolCalls: number
  /** A tool call of that reply failed. */
  toolsFailed: boolean
}

export type ThinkingCapSignals = {
  bounds: ThinkingCapBounds
  /** This is the first model call after a message from outside (a person, a driver). */
  newTurn: boolean
  /** The engine's own complexity of that message (`classifyTask`, 1 to 8); null when it was not classified. */
  taskComplexity: number | null
  /** Words in that message; null when unknown. */
  messageWords: number | null
  /** Turns without progress, by the governance's stuck count. */
  stuckTurns: number
  /** The last sealed call; null when there is none to read. */
  previous: ThinkingCallReading | null
  /** The contract's task error is rising (`TaskModel`'s CUSUM alarm). */
  taskErrorRising: boolean
  /** Caps the model server did not hold this session (`capHeld`). */
  unheldCaps: number
}

export type ThinkingCapRule =
  | 'unheld' | 'stuck' | 'hard-task' | 'trivial' | 'new-turn' | 'no-reading'
  | 'cut-reasoning' | 'cap-reached' | 'tool-failed' | 'task-error' | 'spare' | 'hold'

export type ThinkingCapDecision = {
  /** Tokens, a whole number inside the bounds. */
  cap: number
  rule: ThinkingCapRule
  /** Why, in words the owner reads on the dashboard and in the log. */
  reason: string
  /** Against the cap of the last sealed call, or the ceiling when there was none. */
  moved: 'raised' | 'lowered' | 'held'
}

/**
 * Did the server end the reasoning at the cap? The control request leaves at the cap and
 * the reasoning stops about thirty chunks later (measured on b9529), and a chunk can carry
 * several tokens, so the cap is approximate: half the cap again and 64 tokens are allowed.
 */
export function capHeld(cap: number, reasoningTokens: number): boolean {
  return reasoningTokens <= cap * 1.5 + 64
}

/**
 * The cap for the next model call. The first rule that applies decides.
 *
 * Lowering is only ever done on evidence, never on a guess about a message: a call whose
 * reasoning is ended early cannot be given it back, and the next call is the earliest a
 * raise can help. So a new message gets the whole budget unless it is trivial by a strict
 * measure, and inside a turn the cap comes down only after a call that acted with thought
 * to spare, or in a stuck loop.
 */
export function decideThinkingCap(s: ThinkingCapSignals): ThinkingCapDecision {
  const { floor, ceiling } = s.bounds
  const prev = s.previous
  const from = prev ? prev.cap : ceiling
  const decide = (wanted: number, rule: ThinkingCapRule, reason: string): ThinkingCapDecision => {
    const cap = Math.max(floor, Math.min(ceiling, Math.floor(wanted)))
    return { cap, rule, reason, moved: cap > from ? 'raised' : cap < from ? 'lowered' : 'held' }
  }

  if (s.unheldCaps >= UNHELD_LIMIT) {
    return decide(ceiling, 'unheld', `the model server did not end reasoning at ${s.unheldCaps} caps this session: the profile's budget of ${ceiling} stands`)
  }
  if (s.stuckTurns >= 1) {
    const halvings = Math.min(s.stuckTurns, MAX_STUCK_HALVINGS)
    return decide(ceiling / 2 ** halvings, 'stuck', `stuck for ${s.stuckTurns} turn${s.stuckTurns === 1 ? '' : 's'}: thinking has not broken the loop, so each stuck turn halves it`)
  }
  if (s.newTurn) {
    if (s.taskComplexity !== null && s.taskComplexity >= HARD_TASK_COMPLEXITY) {
      return decide(ceiling, 'hard-task', `a hard task by the engine's own measure (complexity ${s.taskComplexity}): the whole budget`)
    }
    if (s.taskComplexity !== null && s.taskComplexity <= 1 && s.messageWords !== null && s.messageWords <= TRIVIAL_MAX_WORDS) {
      return decide(ceiling / 2, 'trivial', `a message of ${s.messageWords} word${s.messageWords === 1 ? '' : 's'} and the lowest complexity: half the budget`)
    }
    return decide(ceiling, 'new-turn', 'a new message, and what it needs is not known yet: the whole budget')
  }
  if (!prev) {
    return decide(ceiling, 'no-reading', `no reading of the last call: the profile's budget of ${ceiling}`)
  }
  if (prev.cutWhileReasoning) {
    return decide(prev.cap / 2, 'cut-reasoning', `the last reply was cut at the output limit while still reasoning (cap ${prev.cap}): half of it`)
  }
  if (prev.endedByCap) {
    const spent = prev.reasoningTokens === null ? '' : ` after about ${prev.reasoningTokens} tokens`
    return decide(ceiling, 'cap-reached', `the last call's reasoning was ended by its cap of ${prev.cap}${spent}: the whole budget`)
  }
  if (prev.toolsFailed) {
    return decide(ceiling, 'tool-failed', 'a tool call failed: working out why gets the whole budget')
  }
  if (s.taskErrorRising) {
    return decide(ceiling, 'task-error', 'the contract\'s task error is rising: the whole budget')
  }
  if (prev.toolCalls > 0 && prev.reasoningTokens !== null && prev.reasoningTokens <= prev.cap * SPARE_FRACTION) {
    return decide(prev.cap / 2, 'spare', `the last call acted after ${prev.reasoningTokens} of ${prev.cap} tokens of thought: half of that cap`)
  }
  return decide(prev.cap, 'hold', `nothing sensed since the last call says more or less: the cap stays at ${Math.max(floor, Math.min(ceiling, Math.floor(prev.cap)))}`)
}

/** One model call that ran under a decision, as the loop hands it over when the call seals. */
export type ThinkingCallSealed = {
  signals: ThinkingCapSignals
  decision: ThinkingCapDecision
  /** The cap was put on the request (when it was below the ceiling); false in an advised run. */
  enforced: boolean
  /** In the vocabulary of engine/s5/ruleAuthority.ts. */
  authority: 'earned' | 'advisory' | 'legacy'
  unattended: boolean
  /** The provider's report on the cap the request carried; null when it carried none. */
  report: { cap: number; spent: number; endAsked: boolean } | null
  /** Reasoning tokens by the loop's own count, read when the provider reported none. */
  reasoningTokens: number | null
  stopReason: string
  toolCalls: number
  /** Answer tokens (text and tool-call arguments) by the loop's count. */
  answerTokens: number
  /** From the request to the first answer token; null when no answer token came. */
  firstAnswerMs: number | null
  wallMs: number
}

/** The cap in force and why, with what the call did under it: what `governance.status` carries. */
export type ThinkingCapSnapshot = {
  cap: number
  floor: number
  ceiling: number
  rule: ThinkingCapRule
  reason: string
  moved: 'raised' | 'lowered' | 'held'
  enforced: boolean
  authority: 'earned' | 'advisory' | 'legacy'
  /** The cap the request carried as the provider reported it back (the stuck tier's when that was smaller); null when the launch budget alone bounded the call. */
  onRequest: number | null
  reasoningTokens: number | null
  /** The provider asked the server to end the reasoning. */
  endedByCap: boolean
  /** Whether the reasoning then stopped near the cap; null when no cap was reached. */
  held: boolean | null
  firstAnswerMs: number | null
}

/**
 * Seal one call: the reading the next decision takes as evidence, what the status frame shows,
 * the journal entry (inputs, decision, outcome), and whether the server failed to hold the cap.
 *
 * An advised call carried no cap, so nothing ended its reasoning; whether the advised cap would
 * have is recorded (`wouldHaveEnded`) and the reading takes it as ended, so that the regulator
 * runs in shadow as it would run with authority and its record can be held against the fixed cap.
 */
export function sealThinkingCall(call: ThinkingCallSealed): {
  reading: Omit<ThinkingCallReading, 'toolsFailed'>
  snapshot: ThinkingCapSnapshot
  journal: { input: Record<string, unknown>; decision: Record<string, unknown>; outcome: Record<string, unknown> }
  unheld: boolean
} {
  const { signals, decision } = call
  const { floor, ceiling } = signals.bounds
  const onRequest = call.report ? call.report.cap : null
  const reasoningTokens = call.report ? call.report.spent : call.reasoningTokens
  const endedByCap = call.report?.endAsked === true
  const wouldHaveEnded = onRequest === null && decision.cap < ceiling && reasoningTokens !== null && reasoningTokens >= decision.cap
  const held = endedByCap && onRequest !== null ? capHeld(onRequest, reasoningTokens ?? 0) : null
  const cutWhileReasoning = call.stopReason === 'max_tokens' && call.answerTokens === 0 && (reasoningTokens ?? 0) > 0
  return {
    reading: { cap: decision.cap, reasoningTokens, endedByCap: endedByCap || wouldHaveEnded, cutWhileReasoning, toolCalls: call.toolCalls },
    snapshot: {
      cap: decision.cap, floor, ceiling, rule: decision.rule, reason: decision.reason, moved: decision.moved,
      enforced: call.enforced, authority: call.authority, onRequest, reasoningTokens, endedByCap, held, firstAnswerMs: call.firstAnswerMs,
    },
    journal: {
      input: {
        floor, ceiling, newTurn: signals.newTurn, taskComplexity: signals.taskComplexity, messageWords: signals.messageWords,
        stuckTurns: signals.stuckTurns, taskErrorRising: signals.taskErrorRising, unheldCaps: signals.unheldCaps,
        previous: signals.previous, unattended: call.unattended,
      },
      decision: {
        kind: 'thinking-cap', cap: decision.cap, rule: decision.rule, reason: decision.reason, moved: decision.moved,
        enforced: call.enforced, authority: call.authority, onRequest,
      },
      outcome: {
        reasoningTokens, endedByCap, wouldHaveEnded, held, cutWhileReasoning, stopReason: call.stopReason,
        toolCalls: call.toolCalls, answerTokens: call.answerTokens, firstAnswerMs: call.firstAnswerMs, wallMs: call.wallMs,
      },
    },
    unheld: held === false,
  }
}
