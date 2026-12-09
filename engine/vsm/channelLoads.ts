/**
 * The pair agent and generating: its six vertical channels, loaded from what a model call
 * already reports (F300).
 *
 * Slice 0 of docs/decisions/2026-11-30-cybernetic-inference-engine-design.md, "see the pair". An
 * agent has two primary activities: generating, which turns context into tokens, and acting, which
 * runs tools. The agent's node in `cyberneticsGovernance.ts` holds both as children; this module
 * measures the six channels that join the agent to generating, on today's model server, with no new
 * process and nothing asked of the server that it does not already answer.
 *
 * It is a HYPOTHESIS that these readings say anything useful (AGENTS.md, "What a mechanism is").
 * They are observation only: nothing reads them to decide anything, and nothing here changes a
 * request. What each load counts, and what it cannot see, is said at the channel below.
 *
 * Three rules it is held to:
 *   - The channel type is the vendored library's (`vsm.ChannelSet`, `vsm.ChannelState`). This file
 *     adds no channel type; it feeds that one and reads it back.
 *   - A capacity nobody measured is null, never a number. The library's `ChannelState` needs a
 *     number, and answers "overloaded" for a capacity of zero or NaN, so a reading is taken from
 *     the library only for a channel whose capacity was measured.
 *   - What a record does not hold is null, never zero. Coordination and audit are the exception
 *     and read 0: nothing carries them between the agent and generating today, which is a fact
 *     about the channel and not a gap in the record.
 */
import { vsm, metrics } from '../cybernetics-core/src/index.js'

/** The names of the agent's two children (the design's decision 9). */
export const GENERATING = 'generating'
export const ACTING = 'acting'

/**
 * Sensing may cost this share of write speed and no more: goal 4 of the design ("the upward
 * channel has the capacity of its source: sensing costs 3% or less of write speed"). It is the
 * design's bar, not a tunable threshold, so it is a constant here and not a governance parameter:
 * the population perturbs those.
 */
export const SENSING_SLOWDOWN_ALLOWED = 0.03

/** One model call, as the server and the loop already report it. Every field may be missing. */
export type GeneratingCall = {
  /** Prompt tokens the server had to read. */
  prefillTokens: number | null
  /** Prompt tokens it reused from its cache. */
  cachedTokens: number | null
  /** Tokens it wrote (reasoning, text and tool calls together). */
  decodeTokens: number | null
  prefillMs: number | null
  decodeMs: number | null
  slot?: number | null
  /** Guess-ahead drafts proposed and accepted (F270); null when the server sent none. */
  draftTokens?: number | null
  draftAcceptedTokens?: number | null
  /** The stop reason, when it came up (F268). */
  stopReason?: string | null
  /** Did per-token probabilities come up with this call? null: the record does not say. */
  sensed?: boolean | null
  /** How many probability rows, when they were counted. */
  probabilityRows?: number | null
  /** Request terms the agent set away from its standing configuration; null: the record does not say. */
  terms?: number | null
  /** Pain that came from generating around this call: a stream error, a stall, a timeout. */
  pains?: number | null
}

/** What the agent asked of one call beyond its standing configuration. */
export type GeneratingTerms = {
  /** The temperature was moved for this call (variety control, nudge cooling). */
  temperatureMoved: boolean
  /** Tools the agent's gates held back from this call. */
  toolsWithheld: number
  /** The call was forced to end in a tool call. */
  toolChoiceForced: boolean
  /** The agent told the call it is stuck (the caller caps reasoning and cools on that). */
  stuckSignalled: boolean
}

/**
 * How many terms went down with a call: each kind once. The tool list is one term however many
 * tools were held back, because it travels as one request field.
 */
export function countTerms(t: GeneratingTerms): number {
  return (t.temperatureMoved ? 1 : 0) + (t.toolsWithheld > 0 ? 1 : 0) + (t.toolChoiceForced ? 1 : 0) + (t.stuckSignalled ? 1 : 0)
}

/** One channel of the pair, as a status frame or a report shows it. */
export type ChannelReading = {
  /** What flowed through the channel, in `unit`. null: the record cannot show it. */
  load: number | null
  unit: string
  /** null: nobody has measured a capacity for this channel. */
  capacity: number | null
  /** load / capacity, from the library's channel state; null without a measured capacity. */
  utilization: number | null
  /** null without a measured capacity: an unmeasured channel is neither adequate nor overloaded. */
  overloaded: boolean | null
  /** What carries the channel today; null where nothing does. */
  carrier: string | null
  /** The figures the load was made of. */
  parts?: Record<string, number | null>
}

/** The six channels of the pair. The keys are the library's `VerticalChannel` names. */
export type PairChannelsSnapshot = {
  pair: 'agent/generating'
  /** Model calls the reading covers. */
  calls: number
  S3Command: ChannelReading
  S2Coordination: ChannelReading
  S3StarAudit: ChannelReading
  EnvironmentalInteraction: ChannelReading
  S1UpwardVariety: ChannelReading
  AlgedonicAlerts: ChannelReading
}

const isNumber = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)

/**
 * Tokens written per second of writing: the sum of the tokens over the sum of the time, so that a
 * call of twenty tokens does not weigh as much as one of three thousand. null when no call was
 * measured, which is not a speed of zero.
 */
export function writeSpeed(calls: readonly GeneratingCall[]): number | null {
  let tokens = 0
  let ms = 0
  for (const c of calls) {
    if (!isNumber(c.decodeTokens) || !isNumber(c.decodeMs) || c.decodeMs <= 0) continue
    tokens += c.decodeTokens
    ms += c.decodeMs
  }
  return ms > 0 ? tokens / (ms / 1000) : null
}

/**
 * How many numbers one call reported upward: the five timing numbers (tokens read, reused and
 * written, time reading and writing), the slot, the two guess-ahead counts and the stop reason,
 * each counted only when it came up. The loop's own wall clock is not one of them: the agent
 * measures that itself.
 */
export function numbersUp(call: GeneratingCall): number {
  const fields = [call.prefillTokens, call.cachedTokens, call.decodeTokens, call.prefillMs, call.decodeMs, call.slot, call.draftTokens, call.draftAcceptedTokens]
  return fields.filter(isNumber).length + (call.stopReason ? 1 : 0)
}

/** A write speed measured somewhere else, which the caller states and answers for. */
export type StatedSpeeds = {
  /** What the source writes when nothing asks it for per-token probabilities. */
  unsensedTokPerSec?: number | null
  sensedTokPerSec?: number | null
}

const mean = (xs: number[]): number | null => (xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : null)

/** A reading with no measured capacity. */
function unmeasured(load: number | null, unit: string, carrier: string | null, parts?: Record<string, number | null>): ChannelReading {
  return { load, unit, capacity: null, utilization: null, overloaded: null, carrier, ...(parts ? { parts } : {}) }
}

/**
 * The upward channel (the library's `S1UpwardVariety`): what generating reports to the agent.
 *
 * Its load is the rate of its source, in tokens per second: every token is one thing the unit did
 * that the agent could be told of. Its capacity, as the design measures it, is "the source rate it
 * can report on at 3% or less slowdown". Today the channel carries a handful of numbers per call,
 * and per-token probabilities only at a price: 114 tok/s without them, 44 with (engine/missionEnv.ts,
 * 2026-11-06). So:
 *   - `unsensed` is what the source writes when it is not asked for probabilities: its free rate.
 *   - `sensed` is what it writes while a probability row per token comes up: the rate the channel
 *     has been seen to report on.
 *   - The capacity is sensed / (1 - SENSING_SLOWDOWN_ALLOWED): the free rate at which the sensed
 *     rate would be exactly the allowed 3% slower. The load against it is the free rate.
 * With only one of the two speeds known there is no capacity: sensed calls alone do not say how
 * fast the source would have been, and unsensed calls alone never exercised the channel.
 */
function upwardReading(calls: readonly GeneratingCall[], stated: StatedSpeeds, state: InstanceType<typeof vsm.ChannelState>): ChannelReading {
  const sensed = stated.sensedTokPerSec ?? writeSpeed(calls.filter(c => c.sensed === true))
  const unsensed = stated.unsensedTokPerSec ?? writeSpeed(calls.filter(c => c.sensed === false))
  const rows = calls.map(c => c.probabilityRows).filter(isNumber)
  const parts = {
    numbersPerCall: mean(calls.map(numbersUp)),
    probabilityRowsPerCall: mean(rows),
    unsensedTokPerSec: unsensed,
    sensedTokPerSec: sensed,
  }
  const unit = 'tokens per second'
  const carrier = sensed !== null
    ? 'timing numbers per call, and a probability row per token'
    : calls.length > 0 ? 'timing numbers per call' : null
  if (sensed !== null && unsensed !== null && sensed > 0) {
    state.capacity = sensed / (1 - SENSING_SLOWDOWN_ALLOWED)
    state.updateLoad(unsensed)
    return { load: unsensed, unit, capacity: state.capacity, utilization: state.utilization, overloaded: state.isOverloaded(), carrier, parts }
  }
  // One speed or none: the source as it ran, and no capacity.
  return unmeasured(unsensed ?? sensed ?? writeSpeed(calls), unit, carrier, parts)
}

/**
 * The six channel readings over a set of calls: a mission's, a session's, or one call's.
 * Loads that are counted per call are the mean over the calls that say; the upward channel's is a
 * rate. `state` is the library's channel set the measured figures are written into; one is made
 * when the caller keeps none.
 */
export function pairLoads(
  calls: readonly GeneratingCall[],
  stated: StatedSpeeds = {},
  set: InstanceType<typeof vsm.ChannelSet> = new vsm.ChannelSet(Number.NaN),
): PairChannelsSnapshot {
  const n = calls.length

  // S3Command. Request fields, once per call: the temperature, the tool list, a forced tool
  // choice, the stuck signal. The load is how many of them the agent set away from its standing
  // configuration. Its capacity would be the terms the unit honours without breaking one, and
  // nothing checks whether a term was honoured.
  const terms = mean(calls.map(c => c.terms).filter(isNumber))

  // EnvironmentalInteraction. The prompt in and the tokens out, both through the server's template
  // engine and parser. Its capacity is the transducers' fidelity, which the agent cannot inspect.
  const measured = calls.filter(c => isNumber(c.prefillTokens) && isNumber(c.cachedTokens) && isNumber(c.decodeTokens))
  const promptTokens = mean(measured.map(c => c.prefillTokens! + c.cachedTokens!))
  const evaluatedTokens = mean(measured.map(c => c.prefillTokens!))
  const writtenTokens = mean(measured.map(c => c.decodeTokens!))
  const environmental = promptTokens !== null && writtenTokens !== null ? promptTokens + writtenTokens : null

  // AlgedonicAlerts. A stream error or the stall clock (20 minutes to a first byte, 10 between
  // bytes, F235). Nothing reports pain from inside a turn.
  const pains = n > 0 ? calls.reduce((a, c) => a + (isNumber(c.pains) ? c.pains : 0), 0) / n : null

  return {
    pair: 'agent/generating',
    calls: n,
    S3Command: unmeasured(terms, 'terms per call', 'request fields, once per call'),
    // S2Coordination, S3StarAudit: nothing carries either between the agent and generating. The
    // gates that sit between generating and acting act after the call or rewrite the prompt, and
    // the model's output is taken at its word. Zero is the reading, and no carrier is the reason.
    S2Coordination: unmeasured(0, 'signals per call', null),
    S3StarAudit: unmeasured(0, 'looks per call', null),
    EnvironmentalInteraction: unmeasured(environmental, 'tokens per call', "the server's template engine and parser",
      { promptTokens, evaluatedTokens, writtenTokens }),
    S1UpwardVariety: upwardReading(calls, stated, set.get(vsm.VerticalChannel.S1UpwardVariety)),
    AlgedonicAlerts: unmeasured(pains, 'signals per call', 'a stream error or the stall clock'),
  }
}

/** Running sums of one kind of call, for a write speed that is the ratio of the sums. */
type SpeedSum = { tokens: number; ms: number }
const speedOf = (s: SpeedSum): number | null => (s.ms > 0 ? s.tokens / (s.ms / 1000) : null)

/**
 * The pair's channel set as a governance keeps it: the library's `ChannelSet`, fed one call at a
 * time. A snapshot shows the last call's loads; the upward channel's two write speeds are the
 * session's (every call this instance has seen), because one call is sensed or it is not.
 */
export class PairChannels {
  /** The library's channel set. A capacity is a number in it only once it was measured. */
  readonly set = new vsm.ChannelSet(Number.NaN)
  private calls = 0
  private last: GeneratingCall | null = null
  private sensed: SpeedSum = { tokens: 0, ms: 0 }
  private unsensed: SpeedSum = { tokens: 0, ms: 0 }

  /** One sealed model call. */
  observe(call: GeneratingCall): void {
    this.calls++
    this.last = call
    if (!isNumber(call.decodeTokens) || !isNumber(call.decodeMs) || call.decodeMs <= 0) return
    const into = call.sensed === true ? this.sensed : call.sensed === false ? this.unsensed : null
    if (!into) return
    into.tokens += call.decodeTokens
    into.ms += call.decodeMs
  }

  snapshot(): PairChannelsSnapshot {
    const reading = pairLoads(this.last ? [this.last] : [], {
      sensedTokPerSec: speedOf(this.sensed),
      unsensedTokPerSec: speedOf(this.unsensed),
    }, this.set)
    return { ...reading, calls: this.calls }
  }

  /** The channels whose measured capacity is below their load. An unmeasured channel is never one. */
  overloaded(): vsm.VerticalChannel[] {
    const snap = this.snapshot()
    return vsm.VERTICAL_CHANNEL_ALL.filter(ch => snap[ch].overloaded === true)
  }
}

/** Beer's three measures of what generating does, and the three indices between them. */
export type GeneratingIndices = {
  /** What it does: tokens per second, measured. */
  actuality: number | null
  /** What it could do now, with what it has: stated by the caller. */
  capability: number | null
  /** What it ought to do with its constraints removed: stated by the caller. */
  potentiality: number | null
  productivity: number | null
  latency: number | null
  performance: number | null
  /** Why an index is missing, when the library refused the three figures. */
  note: string | null
}

/**
 * Productivity (actuality / capability), latency (capability / potentiality) and performance
 * (actuality / potentiality), through the library's `Achievement`. A reference that was not stated
 * gives no index. `Achievement` holds actuality <= capability <= potentiality and throws on figures
 * that break it, which happens when a capability measured for one model is held against another's
 * actuality: that is said in `note`, and no index is made up.
 */
export function generatingIndices(m: { actuality: number | null; capability: number | null; potentiality: number | null }): GeneratingIndices {
  const out: GeneratingIndices = { ...m, productivity: null, latency: null, performance: null, note: null }
  if (!isNumber(m.actuality)) return out
  if (!isNumber(m.capability)) return out
  try {
    // Without a stated potentiality the capability stands in for it inside the library, and only
    // the index that does not use it is read back.
    const a = new metrics.Achievement(m.actuality, m.capability, isNumber(m.potentiality) ? m.potentiality : m.capability)
    out.productivity = a.productivity()
    if (isNumber(m.potentiality)) {
      out.latency = a.latency()
      out.performance = a.performance()
    }
  } catch (e) {
    out.note = e instanceof Error ? e.message : String(e)
  }
  return out
}

/** A node and its children by name, for a test or a printout. */
export type TreeSnapshot = { name: string; children: TreeSnapshot[] }

export function treeOf(node: InstanceType<typeof vsm.VSMNode>): TreeSnapshot {
  return { name: node.name, children: node.children.map(treeOf) }
}
