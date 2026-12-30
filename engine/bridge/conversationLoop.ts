/**
 * Conversation loop for the CynCo engine.
 *
 * Handles the full cycle: user message -> model -> tool calls -> execute -> feed back -> model -> ...
 */

import { randomBytes, randomUUID } from 'crypto'
import { activity } from '../power/activity.js'
import type { ApprovalRequestEvent, EngineEvent, TUICommand, DiffHunk, DiffLine, OperatorNoteSource, UiActionCommand, UiSpec } from './protocol.js'
import type { ThinkingConfig, TurnCost } from '../types.js'
import { asSystemPrompt } from '../types.js'
import type { LocalCodeConfig } from '../config.js'
import { isS5EnforcementEnabled, isAllToolsEnabled, isProactiveToolsEnabled, isHouseConductEnabled, modelSwitchRefusal, launchReasoningBudget, thinkingCapMode, thinkingCapModeNote } from '../config.js'
import { isContainedRun } from '../missionEnv.js'
import type { ThinkingCapDecision, ThinkingCapSignals, ThinkingCapSnapshot } from '../vsm/thinkingCap.js'
import { classifyTaskClass } from '../s5/proactiveSurfacing.js'
import type { Provider } from '../provider.js'
import { localCallModel, type CallModelDeps } from '../engine/callModel.js'
import { toToolDefs } from '../engine/messageConvert.js'
import { ALL_TOOLS, getCoreTools, getExtendedTools } from '../tools/registry.js'
import { LoadedToolSet } from '../tools/loadedToolSet.js'
import { loadSkills } from '../skills/loader.js'
import { setLoadedSkills, getSkillByName, getSkillIndex } from '../skills/store.js'
import { formatSkillIndexBlock } from '../skills/prompt.js'
import { getWorkflowForSkill } from '../skills/workflowSkill.js'
import { ToolExecutor, setTaskImmutablePaths, APPROVAL_WAIT_MS, type ApprovalAnswer, type RequestApprovalFn } from '../tools/executor.js'
import { toolAudit, setContainmentFaultSink } from '../audit/toolAudit.js'
import { emptyTokenTotals, addTurnCost } from './tokenTotals.js'
import { getSealedDirs, setTaskSealedPaths } from '../tools/sealedPaths.js'
import { ToolScorer } from '../tools/toolScorer.js'
import { DifficultyClassifier } from '../vsm/difficultyClassifier.js'
import { withReflexion } from '../vsm/reflexionFeedback.js'
import { ToolGating, applyToolGate } from '../vsm/toolGating.js'
import { TestDrivenGovernor, shouldNudgeTests } from '../vsm/testDrivenGov.js'
import type { ToolTrustProfile } from '../tools/approvalGate.js'
import { WorkflowEngine } from '../workflows/engine.js'
import type { WorkflowDefinition } from '../workflows/types.js'
import { LSPManager } from '../lsp/manager.js'
import { CyberneticsGovernance as GovernanceLayer } from '../vsm/cyberneticsGovernance.js'
import { buildGovernanceSignal } from '../vsm/governanceSignal.js'
import { WorkspaceSnapshot } from '../snapshot/snapshot.js'
import type { SnapshotHash } from '../snapshot/types.js'
import { runAdvisors, type SystemState as AdvisorState } from '../agents/advisorRouter.js'
import { DecisionLogger } from '../decisions/logger.js'
import { ContextCompressor, FileOperationTracker } from '../context/compressor.js'
import type { S5Orchestrator } from '../s5/orchestrator.js'
import { RuleAuthority, ruleVerdictsPath, isEnforced, recommendationAutoApplyMs, type Authority } from '../s5/ruleAuthority.js'
import { s5DecisionEvent, modelDecisionLogLine } from '../s5/decisionEvent.js'
import { toPerformanceHealth } from '../vsm/performanceMetrics.js'
import type { ContentBlock, Message as CanonicalMessage } from '../types.js'
import type { Handoff } from '../memory/types.js'
import { S2Coordinator } from '../agents/s2Coordinator.js'
import { SubAgent } from '../agents/subAgent.js'
import type { SubAgentConfig, SubAgentResult } from '../agents/types.js'
import { shouldInjectSummary, buildSummaryInjectionMessage, summaryTools } from './summaryInjection.js'
import { SteeringQueue } from './steeringQueue.js'
import { JSONLStore, type ToolReceipt } from '../session/jsonlStore.js'
import { danglingToolResults, onlyReads, START_NOT_RECORDED } from '../session/repairTail.js'
import { TemplateLoader } from '../prompts/templateLoader.js'
import {
  assembleBasePrompt, withProfileAppend,
  LEARNINGS_HEADER,
  FIRST_TIME_PROJECT,
  FRESH_PROJECT,
} from '../engine/systemPromptText.js'
import { getJournal } from '../training/decisionJournal.js'
import { makeJournalEntry } from '../training/types.js'
import { buildConceptTableForCwd } from '../vsm/conceptTable.js'
import { evaluateGrounding, extractAddedText, extractTargetPaths } from '../vsm/groundingTrigger.js'
import { MissionInvariants, parseInvariantCaps, classifyCall } from '../vsm/missionInvariants.js'
import { VerifyFirstRouter, verifySentence, verifyEditNote, routingTimeoutMs } from '../vsm/verifyFirst.js'
import type { GuardResult } from '../vsm/identityGuard.js'
import { isIdentifierPattern, noteCodeIndexUse } from '../tools/toolHints.js'
import { ReadLoopGate, rearmsGate, signature as readSignature } from '../vsm/readLoopGate.js'
import { ToolDivergenceDetector } from '../brain/toolDivergence.js'
import { BrainRecorder } from '../brain/brainRecorder.js'
import { pruneRedundantReads } from './contextHygiene.js'
import { promptTokensWithFloor } from './contextFloor.js'
import { applyPreLoopRestriction, applyStuckReevalRestriction, type PreLoopRestriction } from './s5Restriction.js'
import { isBenignTestFailure, isDeclaredVerificationCheck } from './benignToolResult.js'
import { formatToolError } from './toolErrorLog.js'
import { runWithFinalize } from './finalizeGuard.js'
import { parseTestSummary, classifyCheckCommand } from './testSummary.js'
import { probeEdit } from '../vsm/groundingProbe.js'
import { loadInterventionRates, saveInterventionRates } from '../vsm/interventionPersistence.js'
import { applyNudgeTemperature } from '../vsm/controlSignals.js'
import { globalContract } from '../tools/contract.js'
import { applyHarnessContract, harnessGatePaths, sealedGatePaths, instrumentAssertionsFor, contentExemptGatePaths, maybeAutoCreateContract, closeAnswerAssertions, isAnswerContract, type HarnessContractSpec } from './contractAutoCreate.js'
import { gitProbe, runCommandDetailed } from '../tools/contractVerify.js'
import { globalAskBroker } from '../tools/askBroker.js'
import { estimateTokensAsync, pictureTokens } from '../engine/contextBudget.js'
import { pictureForModel, PICTURES_PER_MESSAGE } from '../vision/pictures.js'
import { realInside } from '../realPath.js'
import { join } from 'node:path'
import { checkCommitScope } from './commitScope.js'
import { applyToolFloor, attributeRemoval } from './toolFloor.js'
import { enforcementNudgeText } from './enforcementNudge.js'
import { cyncoHome, runStateDir } from '../paths.js'
import { learningMode, promptVersion, recordTaskEnd, scopeOf } from '../learning/episodes.js'
import { recordCompaction } from '../learning/compactionEpisodes.js'
import { routeFor } from '../learning/route.js'
import { redactSecretValues } from '../training/messageSnapshot.js'
import { saysDone, shouldNudge, UNPRODUCTIVE_NUDGE_LIMIT } from './nudgeDecision.js'
import { iterationBudgetNotice } from './iterationBudget.js'
import { outputCapNotice, OUTPUT_CAP_NUDGE_LIMIT } from './outputCap.js'
import { commitPressureNotice, commitPressureDue } from './commitPressure.js'
import { buildSideQueryBody, readSideQueryContent } from './sideQuery.js'
import { isMalformedInput } from '../engine/toolCallRepair.js'
import { extractSimulatedToolCalls } from '../ollama/simulated.js'
import { stallOf } from '../providers/streamWatchdog.js'
import { OpenAICompatProvider } from '../providers/openaiCompat.js'
import { ThinkingRecorder } from '../memory/thinkingRecorder.js'
import { UncertaintyTracker, type EntropyDigest } from '../memory/uncertaintyTracker.js'
// Trajectory recording and Best-of-N were reached through lazy require('*.js').
// Nothing in either package imports back here, so there was no cycle to break —
// and under vitest those requires threw, so every test that exercised a tool
// call took the catch branch instead of the recording path. The training corpus
// writer was uncovered by construction.
import { getTrajectoryRecorder } from '../training/trajectoryRecorder.js'
import { collectGitFacts, collectDirtyPaths, collectPathSignatures, changedBetween, commitsSince, collectUntrackedPaths, repoToplevel, canonicalPath } from '../training/gitFacts.js'
import { buildComponents, contractFactsFrom } from '../training/taskOutcome.js'
import type { TaskOutcomeInput, TestObservation } from '../training/taskOutcome.js'
import { finalizeTask } from '../training/rewardLabeler.js'
import { detectTests } from '../bestOfN/testDetector.js'
import { WorktreeManager } from '../bestOfN/worktreeManager.js'
import { extractPatch } from '../bestOfN/patchExtractor.js'
import { runTests, selectWinner, applyPatch } from '../bestOfN/sampler.js'
import { runContainment } from '../containment.js'
import { harnessGitEnv } from '../harnessGit.js'
import { appendCapped, STREAM_LOG_MAX_BYTES, writeOwnFile } from '../logCap.js'
import type { ProjectBinding } from '../projects/binding.js'
import { gradeProjectCall } from '../projects/binding.js'
import { assembleProjectPrompt, projectTools } from '../projects/profile.js'
import { appendTranscript, newChatFile, readTranscript, turnsOf, type TranscriptMessage } from '../projects/chat.js'
import { searchProjects } from '../projects/search.js'
import { buildRetrievalBlock, citationsUsed, retrievalShare, attachedImages, formatLookBlock, formatNoLookBlock, formatSeenBlock, formatLookLaterBlock, formatNotes, IngestNotes, RETRIEVAL_TAG } from '../projects/retrieval.js'
import type { IngestEvent } from '../projects/ingest.js'
import { setProjectToolContext, type TurnStamp } from '../projects/tools.js'
import { ingestChat } from '../projects/ingest.js'
import { classifyRisk, describeRisk } from './guardianRules.js'
import { validateSpec, isSurfaceId, drawsContent } from '../genui/spec.js'
import { parsePartialSpec, PARTIAL_FRAME_INTERVAL_MS } from '../genui/partial.js'
import { genuiPromptSection } from '../genui/prompt.js'
import { formatUiAction, uiActionEcho, isFollowUp } from '../genui/actions.js'
import { uiRequestReason, UI_FORCE_MAX_CALLS } from '../genui/intent.js'
import type { ImageAnnotator } from '../imagegen/service.js'
import { filterTools } from '../engine/toolFilter.js'

/**
 * Phase 6: build structured diff hunks from a write-tool input for the file.diff
 * event. Whole-content add-hunk for Write; a single old→new hunk for Edit.
 * No LCS — a coarse line-by-line diff is enough for the TUI preview.
 */
export function buildDiffHunks(toolName: string, input: Record<string, unknown>): DiffHunk[] {
  if (toolName === 'Write') {
    const content = String(input.content ?? '')
    if (!content) return []
    const lines: DiffLine[] = content.split('\n').map(text => ({ kind: 'add' as const, text }))
    return [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines }]
  }
  if (toolName === 'Edit') {
    const oldStr = String(input.old_string ?? '')
    const newStr = String(input.new_string ?? '')
    if (!oldStr && !newStr) return []
    const oldLines = oldStr ? oldStr.split('\n') : []
    const newLines = newStr ? newStr.split('\n') : []
    const lines: DiffLine[] = [
      ...oldLines.map(text => ({ kind: 'del' as const, text })),
      ...newLines.map(text => ({ kind: 'add' as const, text })),
    ]
    return [{ oldStart: 1, oldLines: oldLines.length, newStart: 1, newLines: newLines.length, lines }]
  }
  // MultiEdit: concatenate each edit's old→new as one hunk.
  if (toolName === 'MultiEdit') {
    const edits = Array.isArray(input.edits) ? input.edits : []
    const lines: DiffLine[] = []
    for (const e of edits as Array<Record<string, unknown>>) {
      const oldStr = String(e.old_string ?? '')
      const newStr = String(e.new_string ?? '')
      if (oldStr) for (const text of oldStr.split('\n')) lines.push({ kind: 'del', text })
      if (newStr) for (const text of newStr.split('\n')) lines.push({ kind: 'add', text })
    }
    if (lines.length === 0) return []
    return [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 0, lines }]
  }
  return []
}

type Message = {
  role: 'user' | 'assistant' | 'system'
  content: { type: string; text?: string; [key: string]: unknown }[]
}

/**
 * How many tool outcomes S5 can see. C4's doom-loop window is the last 3 and C2
 * counts to 3, so anything below that makes those rules unreachable again; 20 is
 * roughly two busy turns, which is far enough back to be evidence and near
 * enough that a tool the model has since fixed stops being held against it.
 */
const RECENT_TOOL_WINDOW = 20

/**
 * How many operator notes a busy unattended mission will hold (Phase 2c-i).
 *
 * Five, not unbounded: the queue drains at an iteration boundary, and an
 * operator who typed twenty lines while the model worked wants the last thing
 * they said acted on, not the first. On overflow the OLDEST goes — and it goes
 * loudly, on a `governance.alert`, because a note that vanishes without a word
 * is the exact failure this whole path exists to end.
 */
const OPERATOR_NOTE_QUEUE_CAP = 5

/**
 * S5's productivity input is held at this neutral value on purpose. The measured
 * ratio (`PerformanceMetricsIntegration.getProductivity`) rides the
 * `governance.status` frame as `productivity` instead. Feeding it to the rules
 * would let C5 fire after every turn without a tool call, and because a decision
 * is earned only when all of its rules are, it would turn earned decisions
 * advisory. Kept held by the owner's decision of 2026-12-03 (decision sheet row 5,
 * `docs/reviews/2026-11-30-unwired-code-decisions.md`; F270).
 */
const S5_PRODUCTIVITY_HELD = 0.8

const READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob', 'Ls', 'Git', 'ImageView']
const SAFE_MODE_TOOLS = [...READ_ONLY_TOOLS, 'Bash']

// S3 Resource Management: prevent single tool output from consuming all context
const TOOL_OUTPUT_LIMITS: Record<string, { maxLines: number; maxBytes: number }> = {
  Read:       { maxLines: 200, maxBytes: 50_000 },
  Bash:       { maxLines: 100, maxBytes: 20_000 },
  Grep:       { maxLines: 100, maxBytes: 30_000 },
  Glob:       { maxLines: 100, maxBytes: 30_000 },
  WebFetch:   { maxLines: 200, maxBytes: 50_000 },
  _default:   { maxLines: 200, maxBytes: 30_000 },
}
const NO_TRUNCATE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'ApplyPatch'])

function truncateToolOutput(toolName: string, output: string): string {
  if (NO_TRUNCATE_TOOLS.has(toolName)) return output
  const limits = TOOL_OUTPUT_LIMITS[toolName] ?? TOOL_OUTPUT_LIMITS._default
  const lines = output.split('\n')
  const bytes = Buffer.byteLength(output, 'utf-8')
  if (lines.length <= limits.maxLines && bytes <= limits.maxBytes) return output

  // Truncate by lines first, then by bytes
  let truncated = lines.slice(0, limits.maxLines).join('\n')
  if (Buffer.byteLength(truncated, 'utf-8') > limits.maxBytes) {
    truncated = truncated.slice(0, limits.maxBytes)
  }
  const note = `\n\n[Output truncated: ${lines.length} lines / ${bytes} bytes → showing first ${limits.maxLines} lines / ${limits.maxBytes} bytes]`
  return truncated + note
}

/** S1: Group tool calls into batches for parallel/sequential execution. */
/**
 * The per-turn `[Project knowledge]` block: one system message that `injectProjectRetrieval`
 * replaces each turn. It lives in memory only and is in no journal record, a compaction's included.
 */
function isRetrievalBlock(m: { role: string; content: readonly unknown[] }): boolean {
  const first = m.content[0] as { text?: unknown } | undefined
  return m.role === 'system' && typeof first?.text === 'string' && first.text.startsWith(RETRIEVAL_TAG)
}

function classifyParallelBatches(toolBlocks: any[], readOnlySet: Set<string>): any[][] {
  const batches: any[][] = []
  let currentReadBatch: any[] = []

  for (const block of toolBlocks) {
    const name = block.name ?? 'unknown'
    if (readOnlySet.has(name)) {
      currentReadBatch.push(block)
    } else {
      // Flush read batch before write tool
      if (currentReadBatch.length > 0) {
        batches.push(currentReadBatch)
        currentReadBatch = []
      }
      batches.push([block]) // Write tools get their own batch
    }
  }
  if (currentReadBatch.length > 0) batches.push(currentReadBatch)
  return batches
}

/**
 * What the caller can say about ONE task. Everything here is scoped to a single
 * user message and must not leak into the next one.
 */
export type TaskOpts = {
  contract?: HarnessContractSpec
  /**
   * The message is a click on a RenderUI surface (engine/genui/actions.ts): no
   * DoD contract is auto-created for it — a form submit is not a task.
   */
  uiAction?: boolean
  /**
   * Instrument files: read-only for this task. Declared by the harness because
   * only the harness knows them — the brief it wrote sits outside the contract
   * mechanism entirely, so nothing in the assertions names it. Unioned with the
   * gate paths derived from `contract.assertions`.
   */
  readOnlyPaths?: string[]
  /**
   * No human can answer an AskUser during this task. Declared by the harness,
   * which is the only party that knows it: the emitter is wired either way, so
   * from inside the engine an unattended mission is indistinguishable from a
   * person who has not typed yet.
   */
  unattended?: boolean
  /**
   * Campaign-level S3 terms for this task: pacing caps that become essential
   * variables of a delivery homeostat, the revert ban, and CodeIndex-first.
   * Honoured only alongside `unattended: true` — only a supervisor dispatching
   * a wave has standing to declare them, and an interactive session's caps
   * would be the engine regulating the person sitting in front of it.
   */
  invariants?: { editGapCap: number; commitGapCap: number; revertBan: boolean; codeIndexFirst: boolean }
}

export type ConversationLoopOptions = {
  config: LocalCodeConfig
  provider: Provider
  emit: (event: EngineEvent) => void
  cwd?: string
  trustProfile?: ToolTrustProfile
  workflowEngine?: WorkflowEngine
  s5?: S5Orchestrator
  /** Hard-pin the tool set (e.g. unattended one-shot mission runs). Applied on top of workflow restrictions. */
  allowedTools?: string[]
  /** Direct dashboard broadcast for brain.* messages (NOT the engine→TUI protocol). Optional. */
  dashboardBroadcast?: (msg: Record<string, unknown>) => void
  /** Brain telemetry for the governance.status frame (engine/brain
   *  ActivationsConsumer). Read per frame, never branched on; `reset()` clears
   *  the convergence window so a frame describes its own model call. Absent for
   *  Ollama and for any run whose consumer never started. */
  getBrain?: () => {
    tier: string
    layerConvergence: { n: number; meanAgree: number | null; meanDepth: number | null; byLayer: Record<string, number | null> } | null
    reset: () => void
  } | null
  /** Paints RenderUI Image prompts on the operator's ComfyUI (engine/imagegen, F174).
   *  Absent: no picture state and no Pictures note, exactly as before. */
  images?: ImageAnnotator
}

/**
 * The `emit` a best-of-N candidate runs under. A candidate is a throwaway
 * sample, so two of its frames must not reach the driver or the TUI: its model
 * text (`stream.token`) and its session-level `governance.session_fidelity`
 * reading (F158 — each candidate's natural end emits one; the ledger collector
 * keeps the last frame, but the TUI/vibe surfaces consume every frame). Tool
 * events, progress markers and other governance events pass through. The one
 * frame per user message is emitted after the candidates, under the real emit.
 */
export function candidateEmit(emit: (event: any) => void): (event: any) => void {
  return (event: any) => {
    if (event?.type === 'stream.token' || event?.type === 'governance.session_fidelity' || event?.type === 'ui.render') return
    emit(event)
  }
}

/** An approval card the engine is waiting on: the resolver, and the request as it was emitted (replayed on /api/session). */
type PendingApproval = {
  resolve: (answer: ApprovalAnswer) => void
  request: { requestId: string; toolName: string; description: string; risk: ApprovalRequestEvent['risk'] }
}

/** What `/api/session` reports as waiting on a person — see `ConversationLoop.pendingDecisions`. */
export type PendingDecision =
  | { kind: 'approval'; requestId: string; toolName: string; description: string; risk: ApprovalRequestEvent['risk'] }
  | { kind: 'ask'; requestId: string; question: string; options?: string[] }

/**
 * What `ConversationLoop.compactOnRequest` answers. `refused` names why nothing
 * was tried (a turn or another compaction holds the loop), null when it ran;
 * `compacted` is false also when the conversation was too short or the summary
 * could not be made (the engine log's `[compact]` line says which). Tokens are
 * the loop's own estimate of the message list, before and after.
 */
export type CompactAnswer = {
  refused: string | null
  compacted: boolean
  tokensBefore: number
  tokensAfter: number
  messagesBefore: number
  messagesAfter: number
}

export class ConversationLoop {
  private messages: Message[] = []
  /**
   * The armed mission invariants, or null when nobody declared any. Rebuilt per
   * task in `runUserMessage` and never carried into an interactive message.
   */
  private missionInvariants: MissionInvariants | null = null
  /** F168: the last harness contract's assertions, so the mission's sealed set is monotone. */
  private carriedHarnessAssertions: HarnessContractSpec['assertions'] = []
  /**
   * An `invariants` block was declared for this unattended task and rejected as
   * malformed. `invariants: null` on the wire is otherwise ambiguous — a
   * mission dispatched without caps and a mission whose caps were thrown away
   * look identical, and only one of them is a bug in the dispatch.
   */
  private invariantsRejected = false
  /**
   * Verify-first routing (Phase 2b-ii), or null when this message must not
   * route. Scoped exactly like `missionInvariants`: rebuilt per user message,
   * and built at all only for an unattended message whose mission both armed
   * invariants AND carries a KEEP-GREEN assertion to run. An interactive
   * session never routes — there is a person present who can look.
   */
  private verifyFirst: VerifyFirstRouter | null = null
  /** Low-confidence edits routed during THIS model call — capped at one; reset
   *  in `resetBrainTurnState`. See the reset site for why. */
  private routedEditsThisCall = 0
  private abortController: AbortController | null = null
  private processing = false
  /** The open turn's activity handle (engine/power/activity.ts); idempotent to end. */
  private turnActivityEnd: (() => void) | null = null
  private endTurnActivity(): void {
    const end = this.turnActivityEnd
    this.turnActivityEnd = null
    end?.()
  }
  /**
   * The `unattended` flag of the message currently being processed.
   *
   * Read by the busy guard in `handleUserMessage`, which runs BEFORE
   * `runUserMessage` has seen the new message's own opts — so this is
   * deliberately the RUNNING message's flag, not the arriving one's. "Is
   * anybody there to be told their message was dropped?" is a fact about the
   * session that is busy, not about the note knocking on its door.
   */
  private unattendedActive = false
  /**
   * Operator notes sent to a busy unattended mission, awaiting the next
   * iteration boundary. Bounded by OPERATOR_NOTE_QUEUE_CAP: an unbounded queue
   * fed by a dashboard chat box is a way to hand the model a wall of stale
   * instructions twenty minutes after they stopped being true.
   *
   * EMPTIED when the unattended message ends, and every stranded note is
   * reported with `dropped: 'mission ended'` first. Letting the queue survive
   * was tried and is wrong in both halves: a note sent during the last model
   * call would be spliced into whatever ran NEXT — including an interactive
   * session that never asked for it — and the ledger would show the note
   * queued against a mission that had already finished, with nothing to say it
   * was never delivered. A reported drop is a fact; a silent carry-over is a
   * stale instruction with a misleading record attached.
   */
  private operatorQueue: Array<{ text: string; queuedAt: string; source: OperatorNoteSource }> = []
  // Per-task observation buffers for the reward labeler. Reset at task start,
  // consumed by finalizeTrajectory at task end.
  private taskTestObservations: TestObservation[] = []
  private taskCommandObservations: { kind: 'typecheck' | 'build'; ok: boolean }[] = []
  private taskGitBaseSha: string | null = null
  /**
   * Paths already dirty when the task started, so diffClean can charge the agent
   * for the mess it made rather than the mess it walked into. Null means the
   * starting state was never read — not that the tree was clean.
   */
  private taskBaselineDirty: string[] | null = null
  /** Set when the tool loop ran out of iterations instead of the model stopping. */
  private taskHitIterationLimit = false
  /**
   * Tool calls observed since this run last saw a new HEAD. Reset by
   * observeCommit(). Counted per tool call rather than per iteration because
   * that is the unit the ledger's maxCallsWithoutCommit uses, so the notice and
   * the record afterwards speak about the same number.
   */
  private callsSinceCommit = 0
  /**
   * Every tool call this session, never trimmed. This is the number the
   * dashboard's Mission panel shows against maxIterations. It used to be read
   * off `toolHistory.length`, which is a 50-entry rolling window kept for the
   * VSM advisors, so the gauge froze at 50 a few minutes into every mission
   * and an 8h run read as "nothing happening" from the browser (C6 wave 12).
   */
  private toolCallsTotal = 0
  /**
   * The HEAD this run last observed. Null means "not yet read": the first
   * reading seeds this field and is NOT a commit, so a mission whose baseline
   * HEAD is read at its first tool call does not start life one commit ahead.
   */
  private lastCommitHead: string | null = null
  /**
   * Every HEAD this run has observed. A commit is a HEAD we have NOT seen
   * before; checking a previously-visited commit back out is not delivery, and
   * without this set the return leg of a `git checkout base && git checkout
   * master` round trip looks exactly like one (F110).
   */
  private seenHeads = new Set<string>()
  /**
   * The highest calls-since-commit threshold already announced, so a threshold
   * stepped over by a parallel tool batch is still announced exactly once.
   */
  private commitPressureNotifiedAt = 0
  /**
   * Set when the tool loop was aborted by an engine-side failure — the provider
   * erroring, the request overflowing the context it was given, a crash. The
   * reward labeler must tell this apart from the model stopping or spending its
   * turn budget, because only those two are measurements of the model. See
   * finding (m) in taskOutcome.ts.
   */
  private taskEndedInEngineError = false
  /**
   * F158: whether this user message's `governance.session_fidelity` frame has
   * gone out. The natural no-tool-calls branch of runModelLoop emits it; abort,
   * max_iterations, halt, a thrown engine error and an applied best-of-N patch
   * all leave the loop without passing there, and every timed-out mission's
   * ledger row read `identityGuard: null` / `regulatorFidelity: null`.
   * runUserMessage emits it after the loop when this is still false.
   */
  private sessionFidelityEmitted = false
  /**
   * The prompt size the server reported for the most recent request, in tokens
   * it actually evaluated — or null when no request has been measured since the
   * conversation last changed shape.
   *
   * Null is not zero. The context check uses this as a floor under its chars/4
   * estimate, and a zero floor is no floor; "we have not measured this
   * conversation yet" has to be distinguishable from "the server said 0".
   *
   * The floor argues "the prompt was at least N tokens, and the conversation
   * has only grown since". That premise fails the moment the conversation
   * shrinks — compaction, a read-loop prune, a best-of-N rollback — so the
   * message count at the time of measurement is recorded with it and the floor
   * is discarded rather than trusted when the count drops below it.
   */
  private lastMeasuredPromptTokens: number | null = null
  private lastMeasuredAtMessageCount = 0
  /**
   * The `estimatedTokens` last put on `context.status` — what the dashboard's
   * `/api/session` reports as `contextUsed`. Null until a turn has run in this
   * conversation (never 0, F16); reset when the conversation is swapped.
   */
  private lastContextUsed: number | null = null
  /**
   * Session-lifetime token totals (see bridge/tokenTotals.ts). Emitted
   * cumulatively at every message_stop, so the driver's last-seen frame IS
   * the session total no matter how the session ends.
   */
  private tokenTotals = emptyTokenTotals()
  /**
   * S5's once-per-user-message tool restriction, held rather than applied.
   *
   * It is decided from a governance report assembled before iteration 1, so it
   * describes the first turn and nothing after it. Applying it to the task's
   * tool array made it permanent — finding (j). See bridge/s5Restriction.ts.
   */
  private preLoopRestriction: PreLoopRestriction | null = null
  /** Whether this task has already reported a trajectory-recording failure. */
  private trajectoryErrorLogged = false
  private config: LocalCodeConfig
  private provider: Provider
  private emit: (event: EngineEvent) => void
  private executor: ToolExecutor
  private toolScorer = new ToolScorer()
  /** Projects mode: the open project, or null for an ordinary coding session. */
  private project: ProjectBinding | null = null
  /** Files added to the bound project since the last turn, told to the model at the next turn (retrieval.ts `IngestNotes`). */
  private ingestNotes: IngestNotes | null = null
  /**
   * The pictures the tool calls of the batch in progress showed the model, by tool call (LookAt on a model that sees,
   * F334). Emptied when a batch starts; `placeToolPictures` puts them on the batch's message, in memory only.
   */
  private toolPictures = new Map<string, ContentBlock[]>()
  /** The in-flight `handleUserMessage` turn, so a session switch can await its end. */
  private currentTurn: Promise<void> | null = null
  /**
   * Text streamed by the model call in flight that has not yet become an
   * assistant message — what an abort leaves behind. Cleared when the
   * assistant message is pushed; read by `startProjectSession`.
   */
  private partialAssistantText = ''
  /** The directory the engine was launched at; `startProjectSession(null)` returns here. */
  private launchCwd: string
  private toolScorerPath = require('path').join(cyncoHome(), 'tool-scores.json')
  // Observed task difficulty from turn telemetry — feeds S5Input.promptDifficulty
  private difficultyClassifier = new DifficultyClassifier()
  // Grounding trigger: concepts fired on, awaiting a re-edit to judge intervention success
  private pendingGroundingConcepts = new Set<string>()
  private groundingRatesLoaded = false
  private pendingApprovals = new Map<string, PendingApproval>()
  /**
   * Stop pressed in the window between `processing = true` and the creation of
   * the turn's AbortController (skills load in between). `abort()` has nothing
   * to signal then; the controller honours this the moment it exists.
   */
  private abortRequested = false
  /** The Stop of a compaction a person asked for (`compactOnRequest`), while one runs; `abort()` fires it. */
  private compactionStop: AbortController | null = null
  /** How long `compactOnRequest` lets its side query run before it stops it (wave 15c, check B4-6). */
  private compactRequestCapMs = 5 * 60_000
  private workflowEngine: WorkflowEngine
  private lspManager: LSPManager
  private governance: GovernanceLayer
  private decisionLogger = new DecisionLogger()
  private compressor = new ContextCompressor({ threshold: 0.75, targetRatio: 0.5 })
  private fileTracker = new FileOperationTracker()
  /** Files modified in the conversations this loop held before the current one (`modifiedFileCount`). */
  private filesModifiedEarlier = new Set<string>()
  private s5?: S5Orchestrator
  // Phase 4: per-rule earned S5 authority, read once per session from the
  // campaign runner's rule-verdict file (legacy when there is none).
  private ruleAuthority: RuleAuthority = RuleAuthority.legacy()
  private s2: S2Coordinator
  private runningAgents = new Map<string, SubAgent>()
  private agentResults = new Map<string, SubAgentResult>()
  private toolHistory: string[] = []  // Track tool names for VSM advisors
  /**
   * Rolling window of (tool, success) that S5 reads as `recentToolResults`.
   *
   * It used to be hardcoded `[]` at both S5 construction sites, which left C2
   * ("3+ failures — exclude the tool") and C4 ("doom loop") with no reachable
   * true branch, and pinned C6 and W4 to their degraded arms. Session-scoped,
   * not per-turn: a doom loop is three identical failures in a row, and the
   * third one routinely lands in the turn after the first two.
   */
  private recentToolOutcomes: { tool: string; success: boolean }[] = []
  private toolFailureCounts: Map<string, number> = new Map()
  /** Tools that already took a strike in this model call's batch: three misses fired at once are one decision, not three (F178). A success of the tool in the same call clears its mark. */
  private toolFailedThisCall = new Set<string>()
  /** Tools whose counted failure in this model call is already on the algedonic streak; any counted success clears the streak, so it clears this too (F178). */
  private toolPainedThisCall = new Set<string>()
  /**
   * Session-long tool accounting for the live POSIWID reading and the
   * IdentityGuard: every call by class (`classifyCall`) and how many counted
   * as failures, kept at the same sites `accountInvariants` uses (every
   * denial path and the executed path). The total is `toolCallsTotal`, the
   * dashboard gauge's own counter. `toolHistory` cannot serve any of this —
   * it is a 50-entry window. Session-long like the gauge; never reset.
   */
  private toolClassCounts: Map<string, number> = new Map()
  private toolErrorsTotal = 0
  private lastPosiwidVerdict: string | null = null
  private consecutiveNudges = 0
  /**
   * Nudges issued since the model last called a tool. The behavioural half of
   * the completion check — see UNPRODUCTIVE_NUDGE_LIMIT in nudgeDecision.ts.
   * Any turn containing a tool call clears it, so it only climbs while the loop
   * is demanding action from a model that answers with prose and nothing else.
   *
   * This used to be cleared only by a file mutation, which made a legitimate
   * measurement phase — all Read/Grep/Bash — look identical to a model that had
   * given up. See the comment at the reset site.
   */
  private unproductiveNudges = 0
  private lastTokPerSec = 0
  private lastModelCallMs = 0
  private steering = new SteeringQueue()
  private readLoopGate = new ReadLoopGate()
  private toolDivergence = new ToolDivergenceDetector()
  private lastToolEntropy: number | null = null
  private brainRecorder = new BrainRecorder(() => getTrajectoryRecorder()?.brainDir ?? null)
  // _TRACE_STEERING=1: records the source of the intervention injected on the
  // PREVIOUS iteration so the next model-call trace line can attribute the
  // model's resulting action to it. Diagnostic only; null when tracing is off.
  private traceLastInjected: string | null = null
  private journal: JSONLStore
  /** The journal whose last write failed, while the owner has been told and no write to it has succeeded since (`journalWrite`). */
  private journalFailing: JSONLStore | null = null
  private sessionId: string = ''
  // Index-degradation state surfaced on context.status (Task 13).
  private indexDegraded?: boolean
  /** This chat has been told that semantic search is off (F215); cleared when it is told the search is back. */
  private saidEmbedOutage = false
  private lastQueryMode?: 'hybrid' | 'vector' | 'keyword'
  private snapshot?: WorkspaceSnapshot
  private snapshotCwd?: string
  private lastSnapshotHash?: SnapshotHash
  /** Undo targets: one entry per write batch that changed user files (P1.4). */
  private snapshotUndoStack: Array<{ prevHash: SnapshotHash; newHash: SnapshotHash; filesChanged: number; additions: number; deletions: number }> = []
  private vibeMode = false
  private _correctionAttempts = 0
  /** P1.8 bounded retry: consecutive malformed tool-call parses. 0 = healthy. */
  private _malformedToolCalls = 0
  /**
   * F16: the last message the USER actually supplied. Not the last user-ROLE
   * message — nudges, governance signals, contract enforcement lines and
   * context warnings all carry role 'user' so the model reads them as
   * instruction, and treating them as things the user said made the engine
   * measure agreement against its own prose.
   */
  private _lastExternalUserText = ''
  private toolGating = new ToolGating()
  private tddGov = new TestDrivenGovernor()
  private allowedTools?: string[]
  /** Brain telemetry dep (engine/brain ActivationsConsumer). Optional: absent
   *  for Ollama, and for a llama-cpp run whose consumer never started. */
  private getBrain?: ConversationLoopOptions['getBrain']
  // Per-session, append-only set of tools surfaced to the model. Seeded with
  // the core tools; grows when the model calls load_tools (Phase 1) / run_skill
  // (Phase 2) / S5 proactive surfacing (Phase 3). Never shrinks.
  private loadedTools = new LoadedToolSet(getCoreTools().map(t => t.name))
  // Lazy-once guard: skills are discovered from disk on the first user message,
  // populating the process-wide skill store that run_skill / list_skills read.
  private skillsLoaded = false
  // ── Generative UI (engine/genui) ──────────────────────────────
  /** The RenderUI tool_use block whose arguments are streaming now, with the buffer so far. */
  private uiStream: { toolId: string; index: number; buffer: string; lastEmitMs: number } | null = null
  /** Surfaces that got a partial frame and no final one yet; every exit path owes them a terminal frame (design A2). */
  private pendingUiSurfaces = new Set<string>()
  /** Clicks that arrived while a turn was running; drained at the turn's natural end or re-dispatched after it (design A8). */
  private pendingUiActions: UiActionCommand[] = []
  /**
   * A batch's review the engine owes the chat that asked for it (picture batches, the owner's answer of 2026-12-18),
   * waiting for the turn running there to end: its text, and the chat it is for.
   */
  private pendingBatchReviews: Array<{ chatFile: string; id: string; text: string; reviewed?: () => void }> = []
  /** The batch whose review turn is running, or null; cleared at every turn's end. A batch started in it is its redo. */
  private reviewingBatch: string | null = null
  /**
   * The turn stamp (2026-12-10): this loop's boot, and how many of the owner's messages it has taken. MakeModel
   * reads it through the project tool context to know which turn a build is in: an Apply from the 3D view is
   * checked in the turn it started and, when that built nothing, the next (`engine/print3d/editRecord.ts`).
   */
  private readonly bootId = randomBytes(4).toString('hex')
  private turnSerial = 0
  /**
   * Tool calls whose arguments were CUT OFF this model call (an object, array
   * or string still open when the stream ended — `isTruncatedJson`): a cut-off
   * spec is drawn but reported, never presented as final. A merely untidy
   * call jsonrepair fixed (a trailing comma) is not in here. `stop_reason`
   * cannot carry this: on the native streaming path it always reads
   * 'tool_use' for a call with a tool block (streamTranslator synthesizes it).
   */
  private truncatedToolIds = new Set<string>()
  /**
   * Generative-UI forcing for the running message (engine/genui/intent.ts,
   * F171): set when a project-chat message asks to SEE options, designs, a
   * comparison or a table. While set, each model call goes out with
   * tool_choice 'required' and an AskUser call is redirected to RenderUI.
   * Cleared when a RenderUI surface draws, after UI_FORCE_MAX_CALLS forced
   * calls, and when the turn ends.
   */
  private uiForce: { remaining: number; reason: string } | null = null
  /** Turns a final RenderUI spec's Image prompts into picture jobs (engine/imagegen, F174); null when none is wired. */
  private readonly images: ImageAnnotator | null
  /**
   * True while best-of-N candidates sample. A candidate's `ui.render` frames
   * are muted (candidateEmit), so its Images must never start a picture: the
   * user would never see the surface the GPU painted for.
   */
  private inBestOfN = false
  // Tool names actually offered to the model in the current iteration (after
  // S5 restrictions, demotions, routing). In one-shot runs this is enforced
  // at execution time too — see executeOneTool.
  private offeredToolNames: Set<string> | null = null
  /** Loud record of every tool-floor rescue this run, for the outcome report. */
  floorEvents: string[] = []
  /**
   * Set once the two-stage tool router has been offered and ignored. The stage-1
   * call costs a full prefill plus a full generation, and buys nothing at all if
   * the model does not call select_category. Measured on the Gilded UI Wave 1
   * run: 56 stage-1 calls, 175.4s of model time, and select_category chosen
   * ZERO times — 32% of the run's model time for no narrowing. One strike is
   * enough evidence for this session; per-instance, not process-global, so a new
   * session re-measures instead of inheriting a verdict.
   */
  private routingDeclined = false
  // Brain stream: thinking persistence + uncertainty tracking
  private thinkingRecorder: ThinkingRecorder | null = null
  private uncertainty = new UncertaintyTracker()
  /** Direct dashboard broadcast (NOT protocol) — brain.* messages only. Optional. */
  private dashboardBroadcast: ((msg: Record<string, unknown>) => void) | null = null
  /** This model call's tool-token entropy digest, captured before the per-call
   *  `uncertainty.reset()` so the governance.status frame emitted after it can
   *  still carry the number. Null until the call ends, and for a call that
   *  emitted no tool tokens. */
  private turnToolEntropy: EntropyDigest | null = null
  private uncertaintyBatch: { i: number; h: number; kind: 'thinking' | 'output' | 'tool'; top: { token: string; logprob: number }[] }[] = []
  private uncertaintyIndex = 0

  constructor(opts: ConversationLoopOptions) {
    this.config = opts.config
    this.provider = opts.provider
    this.emit = opts.emit

    const requestApproval: RequestApprovalFn = async (toolName, input, risk) => {
      const requestId = randomUUID()
      const description = this.formatToolDescription(toolName, input)
      const request = { requestId, toolName, description, risk }
      this.emit({ type: 'approval.request', ...request })
      return new Promise<ApprovalAnswer>((resolve) => {
        this.pendingApprovals.set(requestId, { resolve, request })
        // No answer in APPROVAL_WAIT_MS: the call is answered as unanswered, never as the user's Deny (F287).
        setTimeout(() => {
          if (this.pendingApprovals.has(requestId)) {
            this.pendingApprovals.delete(requestId)
            resolve('unanswered')
          }
        }, APPROVAL_WAIT_MS)
      })
    }

    this.toolScorer.load(this.toolScorerPath)
    this.launchCwd = opts.cwd ?? process.cwd()
    this.executor = new ToolExecutor({
      cwd: opts.cwd ?? process.cwd(),
      requestApproval,
      trustProfile: opts.trustProfile,
      approveAll: opts.config.approveAll,
      toolScorer: this.toolScorer,
      // Asked at each call: the window is the config's, which a model switch or a settings change replaces. Until
      // 2026-12-01 nothing was passed, and every tool result of every run was capped as for a 32k window (F272).
      contextLength: () => this.config.contextLength,
    })

    this.workflowEngine = opts.workflowEngine ?? new WorkflowEngine((event) => {
      // Translate internal workflow events to protocol events for the TUI
      if (event.type === 'workflow.phase_changed') {
        const wf = this.workflowEngine.state?.workflow
        this.emit({ type: 'workflow.status', active: true, workflow: wf?.name ?? null, phase: event.toPhase, displayName: wf?.displayName ?? null })
        // Inform governance about read-only phases so stuck detection pauses
        const phase = wf?.phases[event.toPhase]
        const isReadOnly = phase?.allowedTools != null && !phase.allowedTools.some(t => ['Write', 'Edit', 'MultiEdit', 'Bash', 'ApplyPatch'].includes(t))
        this.governance.setWorkflowReadOnlyPhase(isReadOnly)
      } else if (event.type === 'workflow.started') {
        // Check if initial phase is read-only
        const wf = this.workflowEngine.state?.workflow
        const phase = wf?.phases[event.phase]
        const isReadOnly = phase?.allowedTools != null && !phase.allowedTools.some(t => ['Write', 'Edit', 'MultiEdit', 'Bash', 'ApplyPatch'].includes(t))
        this.governance.setWorkflowReadOnlyPhase(isReadOnly)
      } else if (event.type === 'workflow.completed' || event.type === 'workflow.cancelled') {
        this.emit({ type: 'workflow.status', active: false, workflow: null, phase: null, displayName: null })
        this.governance.setWorkflowReadOnlyPhase(false)
      }
    })
    this.lspManager = new LSPManager(opts.cwd ?? process.cwd())
    this.governance = new GovernanceLayer((alert) => {
      this.emit({ type: 'governance.alert', severity: alert.severity, message: alert.message, source: alert.source })
    })
    // Entry 3.M5: a containment, audit or integrity refusal ends the run whatever the model
    // then says. The executor, a sub-agent's executor and the bypass sites raise it through
    // one function; this loop turns it into the alert the driver and the one-shot both read.
    setContainmentFaultSink((layer, reason) => {
      this.emit({ type: 'governance.alert', severity: 'critical', message: reason, source: layer })
    })
    this.s5 = opts.s5
    if (this.s5) {
      this.ruleAuthority = RuleAuthority.load(ruleVerdictsPath(cyncoHome()))
      // Optional call: test doubles stand in for the orchestrator; the emit
      // site below falls back to this.ruleAuthority when a decision carries none.
      this.s5.setRuleAuthority?.(this.ruleAuthority)
      console.log(this.ruleAuthority.logLine())
    }
    this.allowedTools = opts.allowedTools
    // A caller pin names this run's tools exactly, extended ones included: load them up front. Without this the
    // core-only seed (loadedTools above) was intersected with the pin, which can only remove, so pinned WebSearch,
    // WebFetch and Mfl never reached a daemon mission run (pinnedExtendedTools.test.ts). There is no load_tools
    // under a pin, so this is the only way they can load.
    if (opts.allowedTools) this.loadedTools.surface(opts.allowedTools.filter(n => ALL_TOOLS.some(t => t.name === n)))
    this.getBrain = opts.getBrain
    this.s2 = new S2Coordinator({
      // Ollama's /api/ps reading. Under llama-cpp it reads 0 or 0.5, so the medium and red
      // zones cannot be reached. Kept as it is by the owner's decision of 2026-12-03
      // (decision sheet row 10, docs/reviews/2026-11-30-unwired-code-decisions.md).
      pollGpuUtil: async () => {
        try {
          const resp = await fetch(`${this.config.baseUrl}/api/ps`)
          const data = await resp.json() as any
          if (data.models?.length > 0) {
            const model = data.models[0]
            const used = model.size_vram ?? 0
            const total = model.size ?? used
            return total > 0 ? used / total : 0.5
          }
          return 0
        } catch {
          return 0.5
        }
      },
      // N2: an S2 escalate is a governance alert, so the dashboard and the
      // driver see it (the console line stays).
      onAlert: (a) => {
        this.emit({ type: 'governance.alert', severity: a.severity, message: a.message, source: a.source })
      },
    })

    // Initialize workspace snapshot for governance
    this.initSnapshot(this.executor['cwd'])

    // S5: Session journal for crash recovery
    this.sessionId = `session-${Date.now()}`
    this.journal = new JSONLStore(this.sessionId)
    // Stamp the session id so SaveLearning tags learnings for AWM promotion.
    process.env.LOCALCODE_SESSION_ID = this.sessionId
    // Unify governance's session id with the conversation loop's so the
    // decision journal and the outcome/prediction rows share one join key.
    this.governance.setSessionId(this.sessionId)
    console.log(`[session] Journal: ${this.journal.path}`)

    // Brain stream: thinking recorder uses same session id as the JSONL journal
    this.thinkingRecorder = new ThinkingRecorder(this.sessionId)
    this.dashboardBroadcast = opts.dashboardBroadcast ?? null
    this.images = opts.images ?? null

    // Human-in-the-loop: surface AskUser questions to the TUI over the bridge.
    globalAskBroker.setEmitter(({ requestId, question, options }) => {
      this.emit({ type: 'ask.request', requestId, question, options })
    })
  }

  /**
   * (Re)initialize the workspace snapshot for the given cwd.
   * Called at construction and again whenever the executor cwd changes
   * (e.g. a user.message arrives with a different project directory) —
   * otherwise snapshots run `git add -A` against the engine's startup dir.
   */
  /** Reset per-model-call brain state; called at model-call start so aborted/failed calls can't bleed. */
  private resetBrainTurnState(): void {
    this.uncertainty.reset()
    this.uncertaintyBatch = []
    this.uncertaintyIndex = 0
    this.brainRecorder.reset()
    this.thinkingRecorder?.discardBuffer()
    this.turnToolEntropy = null
    // Per model call, like everything else here. `lastToolEntropy` is the last
    // tool token of the call that is starting; carrying the PREVIOUS call's
    // value into it lets verify-first's flat-floor arm fire on a calm call
    // because the model was uncertain a turn ago — and lets it fire on a
    // backend that stopped sending logprobs entirely. The divergence detector
    // already reads it as `?? 0`, so null is safe there.
    this.lastToolEntropy = null
    // One low-confidence edit route per model call. The budget is six for the
    // whole mission; a single spiky assistant message carrying five edits
    // would otherwise spend most of it in one turn, and the second edit of a
    // turn is measured by the KEEP-GREEN run the first one already paid for.
    this.routedEditsThisCall = 0
    // The convergence window is per model call for the same reason the entropy
    // series is: a session-long mean says nothing about the turn it rides on.
    this.getBrain?.()?.reset()
  }

  /**
   * Brain telemetry for one governance.status frame. Data only (Phase 2 ruling
   * 1): it lands on the ledger row and is validated there (`--signals`) before
   * anything reads it — nothing in this loop branches on it.
   *
   * An empty convergence window (`n === 0`) becomes null rather than riding out
   * as zeroes: "no sample" and "the layers never agreed" are different facts and
   * an averaged frame cannot tell them apart afterwards.
   */
  private brainFrame(): {
    tier: string
    layerConvergence: { n: number; meanAgree: number | null; meanDepth: number | null; byLayer: Record<string, number | null> } | null
    toolEntropy: { mean: number; max: number; spikeCount: number } | null
  } | null {
    const b = this.getBrain?.()
    if (!b) return null
    // digest() returns null with no samples — a turn that emitted no tool tokens.
    const d = this.turnToolEntropy
    return {
      tier: b.tier,
      layerConvergence: b.layerConvergence && b.layerConvergence.n > 0 ? b.layerConvergence : null,
      toolEntropy: d ? { mean: d.mean, max: d.max, spikeCount: d.spikeCount } : null,
    }
  }

  /** Track entropy + batch brain.uncertainty messages to the dashboard. */
  private observeUncertainty(kind: 'thinking' | 'output' | 'tool', logprobs: import('../types.js').TokenLogprob[]): void {
    this.uncertainty.observe(kind, logprobs)
    // Entropy is tracked whether or not anyone is watching. This loop used to
    // sit behind the dashboard guard, which meant the divergence floor — and
    // now the recorded telemetry — existed only while a dashboard happened to
    // be attached. A measurement that depends on being observed is not one.
    for (const tl of logprobs) {
      const h = UncertaintyTracker.entropy(tl)
      if (h === null) continue
      if (kind === 'tool') {
        this.toolDivergence.observeEntropy(h)
        this.brainRecorder.observeToolEntropy(h)
        this.lastToolEntropy = h
      }
      if (!this.dashboardBroadcast) continue
      this.uncertaintyBatch.push({ i: this.uncertaintyIndex++, h, kind, top: tl.top.slice(0, 8) })
    }
    if (this.uncertaintyBatch.length >= 16) this.flushUncertainty()
  }

  private flushUncertainty(): void {
    if (this.uncertaintyBatch.length === 0 || !this.dashboardBroadcast) return
    const toolPts = this.uncertaintyBatch.filter(p => p.kind === 'tool')
    const restPts = this.uncertaintyBatch.filter(p => p.kind !== 'tool')
    try {
      if (restPts.length) this.dashboardBroadcast({ type: 'brain.uncertainty', points: restPts })
      if (toolPts.length) this.dashboardBroadcast({ type: 'brain.toolUncertainty', points: toolPts })
    } catch (err) {
      console.log(`[brain] uncertainty broadcast failed: ${err}`)
    }
    this.uncertaintyBatch = []
  }

  private initSnapshot(cwd: string): void {
    // Undo entries reference tree objects in the previous cwd's snapshot repo —
    // unrestorable after re-init, so drop them (P1.4 review I1).
    this.snapshotUndoStack = []
    // Projects mode: no workspace snapshot. The snapshot store would sit in the
    // project folder (`.cynco-snapshots/`, a copy of every knowledge file),
    // write `/.cynco-snapshots/` into the project's own `.git/info/exclude`,
    // and an undo would rewrite project files behind the project's history,
    // which is the record there (history.ts).
    if (this.project) {
      this.snapshot = undefined
      this.snapshotCwd = cwd
      console.log(`[snapshot] Skipped for project ${this.project.slug} — the project's own history is the record`)
      return
    }
    // A run that keeps nothing in its working folder (the one-task command,
    // `runStateDir()`): the store would be `.cynco-snapshots/` in that folder,
    // after a `git init` when it is not a repository, and a benchmark's grader
    // reads the folder (Terminal-Bench has tasks about git). Nobody can ask
    // such a run for an undo.
    if (runStateDir()) {
      this.snapshot = undefined
      this.snapshotCwd = cwd
      console.log('[snapshot] Skipped: this run keeps nothing of its own in its working folder (LOCALCODE_RUN_STATE_DIR)')
      return
    }
    // Asked for here, made later (F225). Making a snapshot is a `git init --bare`, a `git add -A` of the whole
    // folder and a `write-tree`: about five seconds in a large checkout. Until 2026-12-08 that ran right
    // here, synchronously, on the one event loop that also answers the dashboard, the phone and a Stop, and
    // this is called from the constructor and from a cwd switch, neither of which can wait for it.
    //
    // So this only records the folder. `ensureSnapshot` (at the end of this class) makes the store and the
    // baseline every later batch is compared with, asynchronously and awaited: at the start of the next
    // turn, before any tool of it can write and before the task's own dirty-path read, and before a batch
    // is tracked. A request for a folder the loop has left since is dropped there. Until it is made there
    // is no snapshot, which every reader already takes as "nothing to track, nothing to undo".
    //
    // Not started here without waiting for it either: a git left running behind the constructor outlives a
    // loop that never runs a turn (a test that then removes its folder meets it), where this used to start
    // about six gits per loop synchronously (the suite's process count on Windows is what F206 is about).
    // The price is that the first turn in a folder waits for its baseline, with the loop free.
    this.snapshot = undefined
    this.lastSnapshotHash = undefined
    this.snapshotCwd = cwd
    this.snapshotPending = cwd
  }

  get isProcessing(): boolean {
    return this.processing
  }

  /** Tool calls made this session — the dashboard's iteration-budget gauge. */
  get toolCallCount(): number {
    return this.toolCallsTotal
  }

  /** The tokens `context.status` last reported for this conversation; null before its first turn. */
  get contextUsed(): number | null {
    return this.lastContextUsed
  }

  abort(reason = 'the turn was stopped'): void {
    // A compaction a person asked for holds the loop without a turn controller
    // (the one below, if set, is the last turn's, already over): Stop ends it
    // too, and its finally frees the loop (wave 15c, check B4-6).
    this.compactionStop?.abort()
    if (this.abortController) {
      this.abortController.abort()
      // A turn parked on an approval card or an AskUser question never reaches
      // the loop's signal checks until the card is answered — Stop was inert
      // there for up to the 5-minute approval wait. Stopping answers them: the
      // card is denied, the question withdrawn (askUser turns the cancel into
      // a tool result), and the loop ends at its next check.
      for (const [id, entry] of [...this.pendingApprovals]) { this.pendingApprovals.delete(id); entry.resolve(false) }
      globalAskBroker.cancelAll(reason)
      // A background sub-agent holds the signal of the turn that started it,
      // which has ended; Stop ends those too, or the GPU goes on generating
      // for an agent nobody is waiting for (F210).
      for (const agent of this.runningAgents.values()) agent.kill()
      // Don't null the controller — the model loop checks signal.aborted
      // Setting it to null makes the check `this.abortController?.signal.aborted`
      // return undefined instead of true, so the loop never stops.
      //
      // `processing` is NOT cleared here. It is the run itself (F57), and the
      // run is not over: a Bash child may still be executing and the stream
      // yields its next event before the loop notices the signal. Clearing it
      // early let a message sent right after Esc start a second turn beside
      // the unwinding one, whose `finally` then wiped the new turn's flags.
      // runTurn's finally clears it when the turn has really ended; until
      // then the busy guard answers `busy:` on the wire, and the turn's end is
      // marked by `message.complete { stopReason: 'aborted' }`.
    } else if (this.processing) {
      this.abortRequested = true
    }
  }

  /**
   * What the engine is waiting on a person for, right now: approval cards and
   * AskUser questions that have been asked and not answered. Served on
   * `/api/session` so a page that connects (or a phone that reconnects after
   * its screen locked) can draw the cards it never saw — the frames themselves
   * are broadcast once and never replayed.
   */
  pendingDecisions(): PendingDecision[] {
    const out: PendingDecision[] = []
    for (const entry of this.pendingApprovals.values()) out.push({ kind: 'approval', ...entry.request })
    for (const q of globalAskBroker.pendingRequests()) out.push({ kind: 'ask', ...q })
    return out
  }

  updateModel(model: string): string | null {
    const refusal = modelSwitchRefusal(this.config.provider, this.config.model, model)
    if (!refusal) this.config.model = model // in place, never a copy: the entry point and a model switch hold this same object (F292; engine/bridge/CLAUDE.md)
    return refusal
  }

  handleApprovalResponse(requestId: string, approved: boolean): void {
    const entry = this.pendingApprovals.get(requestId)
    if (entry) {
      this.pendingApprovals.delete(requestId)
      entry.resolve(approved)
    }
  }

  /** Route a human's answer to a pending AskUser question back to the broker. */
  handleAskAnswer(requestId: string, answer: string): void {
    globalAskBroker.answer(requestId, answer)
  }

  /**
   * A click on a RenderUI surface (engine/genui/actions.ts). Idle: it is the
   * next user turn at once. Busy: queued, then drained at the running turn's
   * natural end (runModelLoop) or re-dispatched (redispatchQueuedClick) from
   * runTurn's finally when the turn leaves by any other path, or from
   * compactOnRequest's finally after a /compact — the busy guard above never sees it.
   */
  handleUiAction(cmd: UiActionCommand): void {
    // `currentTurn` as well as `processing`: abort() clears `processing` while
    // the turn is still unwinding, and a click then must queue, not start a
    // second turn alongside it.
    if (this.processing || this.currentTurn) {
      this.pendingUiActions.push(cmd)
      console.log(`[genui] ui.action "${cmd.action}" queued behind the running turn (${this.pendingUiActions.length} waiting)`)
      return
    }
    void this.handleUserMessage(this.uiActionText(cmd), { uiAction: !isFollowUp(cmd) })
  }

  /**
   * The user turn for a click: the echo line the page showed, then the
   * structured body. A FollowUps chip is the question itself, verbatim — it
   * is what typing would have sent, so it also gets the same contract
   * decision a typed message would (`uiAction: false`).
   */
  private uiActionText(cmd: UiActionCommand): string {
    if (isFollowUp(cmd)) return cmd.userMessage!.trim()
    return `${uiActionEcho(cmd)}\n${formatUiAction(cmd)}`
  }

  /**
   * Whether RenderUI survives the profile's tool scoping (`config.tools`),
   * which callModel applies after the loop's own narrowing: forcing a call
   * whose real tool list has no RenderUI would force some other tool.
   */
  private renderUiScoped(): boolean {
    return filterTools([{ name: 'RenderUI' }], this.config.tools).length > 0
  }

  /**
   * Generative-UI forcing for a new user turn (a typed message, or a click
   * delivered at a turn's end): in a project chat that offers RenderUI, a
   * request to see something drawn sets a fresh budget; anything else clears
   * it, so a click never inherits the previous request's forcing (F171).
   */
  private setUiForce(text: string, renderUiOffered: boolean): void {
    const reason = this.project && renderUiOffered && this.renderUiScoped() ? uiRequestReason(text) : null
    this.uiForce = reason ? { remaining: UI_FORCE_MAX_CALLS, reason } : null
    if (reason) console.log(`[genui] the message asks to see "${reason}" — tool_choice=required until a RenderUI surface draws (at most ${UI_FORCE_MAX_CALLS} calls)`)
  }

  /** Emit one `ui.render` frame; partial frames always key on the tool id (design A1). */
  private emitUiRender(frame: { toolId: string; surfaceId: string; partial: boolean; spec: UiSpec | null; errors?: string[] }): void {
    if (frame.partial) this.pendingUiSurfaces.add(frame.toolId)
    else this.pendingUiSurfaces.delete(frame.toolId)
    this.emit({ type: 'ui.render', ...frame })
  }

  /**
   * Every surface still partial gets its terminal frame, with the reason the
   * page shows; `path` names the exit that closed it, for the log.
   */
  private closePendingUiSurfaces(path: string, reasonFor: (toolId: string) => string): void {
    for (const toolId of [...this.pendingUiSurfaces]) {
      const reason = reasonFor(toolId)
      console.log(`[genui] surface ${toolId} withdrawn (${path}): ${reason.slice(0, 160)}`)
      this.emitUiRender({ toolId, surfaceId: toolId, partial: false, spec: null, errors: [reason] })
    }
  }

  /**
   * A tool batch the loop decides not to run (today: the context-critical
   * stop). Every call still gets a tool result naming the reason, under its
   * own id: the model is told and no `tool_use` is left dangling in history,
   * the page's tool rows say why, and a RenderUI surface that drew while its
   * arguments streamed is withdrawn WITH that reason. A skipped batch used to
   * leave the surface pending: the next batch end withdrew it as "the call did
   * not run" (or the turn's end as "the turn ended before this surface was
   * finished") and the model read a nudge where its result should have been
   * (F175, dashboard transcript 2026-10-11, "Tower design brief"). Nothing was
   * dispatched, so the call counters are untouched.
   */
  private dropToolBatch(toolUseBlocks: any[], path: string, reason: string): void {
    const toolResults: Message['content'] = []
    for (const block of toolUseBlocks) {
      const toolId = typeof block?.id === 'string' && block.id ? block.id : randomUUID()
      const toolName = typeof block?.name === 'string' ? block.name : 'unknown'
      const text = `Tool call "${toolName}" was not executed: ${reason}`
      // F242 (S5): a call the loop skips is a call it refused, and has its record.
      toolAudit()?.refused({ src: 'tool', by: 'loop', tool: toolName, input: block?.input ?? {}, cwd: this.executor['cwd'], reason: text })
      this.emit({ type: 'tool.start', toolId, toolName, input: (block?.input ?? {}) as Record<string, unknown> })
      this.emit({ type: 'tool.complete', toolId, toolName, result: text, isError: true })
      toolResults.push({ type: 'tool_result', tool_use_id: toolId, content: [{ type: 'text', text }], is_error: true })
    }
    console.log(`[loop] ${toolResults.length} tool call(s) not executed (${path}): ${reason}`)
    this.closePendingUiSurfaces(path, toolId => {
      const r = (toolResults as any[]).find(x => x?.tool_use_id === toolId)
      return String(r?.content?.[0]?.text ?? `the call was not executed: ${reason}`).slice(0, 300)
    })
    this.addMessage({ role: 'user', content: toolResults })
    if (this.project?.chatFile) appendTranscript(this.project.dir, this.project.chatFile, { role: 'user', content: toolResults as TranscriptMessage['content'] })
  }

  /**
   * The one final frame per RenderUI call, emitted before `tool.complete` so
   * the surface id it appends to the result reaches the model and the page in
   * the same order. A refused or errored call withdraws the surface; a spec
   * whose arguments were cut off mid-stream is drawn but reported as cut off
   * (design A11, `truncatedToolIds`).
   */
  private emitFinalUiRender(toolId: string, toolInput: Record<string, unknown>, result: { output: string; isError: boolean }): void {
    const surfaceId = isSurfaceId(toolInput.surface) ? toolInput.surface : toolId
    if (result.isError) {
      // Keyed on this call, never on the surface it named: a call that drew
      // nothing must not withdraw an earlier, working surface of that name.
      this.emitUiRender({ toolId, surfaceId: toolId, partial: false, spec: null, errors: [result.output.slice(0, 500)] })
      return
    }
    const v = validateSpec(toolInput.spec !== undefined ? toolInput.spec : toolInput)
    const errors = [...v.errors]
    if (this.truncatedToolIds.has(toolId)) {
      const note = 'the spec was cut off by the output limit; re-issue it with fewer rows or elements'
      errors.push(note)
      result.output += `\n- ${note}`
    }
    result.output += ` (surface: ${surfaceId})`
    // F174: each prompted Image gets its picture state (a placeholder) on this
    // frame, and its job starts only after the frame that shows it — never for
    // a best-of-N candidate, whose frames nobody sees. The turn never waits.
    const pics = this.images && v.spec && !this.inBestOfN
      ? this.images.annotate(v.spec, { project: this.project?.chatFile ? { dir: this.project.dir, slug: this.project.slug, chatFile: this.project.chatFile } : null, toolId, surfaceId, cutOff: this.truncatedToolIds.has(toolId) })
      : null
    if (pics?.note) result.output += `\n${pics.note}`
    this.emitUiRender({ toolId, surfaceId, partial: false, spec: v.spec, errors })
    pics?.start()
    if (this.uiForce && drawsContent(v.spec) && !this.truncatedToolIds.has(toolId)) {
      console.log('[genui] surface drawn — the rest of the turn uses tool_choice=auto')
      this.uiForce = null
    }
  }

  setApproveAll(value: boolean): void {
    this.executor.setApproveAll(value)
  }

  /**
   * The pictures the batch's tools showed (`toolPictures`), each put right after its own tool result on the message
   * just added, where `toOpenAIMessages` reads it into that tool's answer. On the message in memory only: the
   * journal and the transcript were written from the results alone, so they hold the words and no megabytes of
   * base64, and a chat reopened after a restart has the words (LookAt shows the picture again). The message object
   * is replaced, never changed, so nothing that was handed the journaled one sees a picture.
   */
  private placeToolPictures(): void {
    if (this.toolPictures.size === 0) return
    const at = this.messages.length - 1
    const msg = this.messages[at]
    this.messages[at] = {
      ...msg,
      content: msg.content.flatMap(b => (b.type === 'tool_result' ? [b, ...(this.toolPictures.get(String(b.tool_use_id)) ?? [])] : [b])),
    }
    this.toolPictures.clear()
  }

  /** Append message to both in-memory array and JSONL journal. */
  private addMessage(msg: Message): void {
    this.messages.push(msg)
    this.journalWrite('journal append', 'a message is in the conversation in memory and in no file: it will be missing after a restart', j => j.appendMessage(msg))
  }

  /**
   * One write to a session journal (R1). A write that fails never stops the conversation: it is
   * logged every time, and said to the owner once per outage (`governance.alert`, source
   * `session-journal`), with what the file is now missing. An outage ends at the next write to
   * that journal that succeeds, which is logged.
   */
  /** One receipt of a tool call (R2): what a resume reads to say how far a call without a result got. True when it was written. */
  private journalReceipt(receipt: ToolReceipt): boolean {
    return this.journalWrite('tool receipt', 'a receipt of a tool call is in no file: a call that changes something is not run until a receipt can be written again, and a resumed run can say less about a call whose receipt is missing', j => j.appendToolReceipt(receipt))
  }

  /**
   * The result of a call of a batch, as soon as that call has ended: the batch's results are
   * journalled together only when the whole batch is done, and a run stopped before that would
   * otherwise leave a finished call with no trace of its result (R2).
   */
  private journalCallResult(block: { id?: unknown }, toolResults: Message['content']): void {
    if (typeof block?.id !== 'string') return
    const result = (toolResults as any[]).find(r => r?.type === 'tool_result' && r.tool_use_id === block.id)
    if (result) this.journalReceipt({ event: 'result', id: block.id, result })
  }

  private journalWrite(what: string, lost: string, write: (journal: JSONLStore) => void, journal: JSONLStore = this.journal): boolean {
    try {
      write(journal)
      if (this.journalFailing === journal) {
        this.journalFailing = null
        console.log('[session] the journal is written again')
      }
      return true
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e)
      console.log(`[session] ${what} failed: ${why}`)
      if (this.journalFailing === journal) return false
      this.journalFailing = journal
      this.emit({ type: 'governance.alert', severity: 'high', source: 'session-journal', message: `The session journal could not be written (${why}): ${lost}. Later failures are in the engine log only, until a write succeeds again.` })
      return false
    }
  }

  /** Resume a previous session from JSONL journal. */
  resume(sessionId: string): boolean {
    const store = new JSONLStore(sessionId)
    const messages = store.loadMessages()
    if (messages.length > 0) {
      this.messages = messages
      this.lastContextUsed = null
      this.journal = store
      this.sessionId = sessionId
      // The journal this loop writes from here on, in the words of the constructor's line: the
      // daemon reads the last such line to know which journal a paused run is in
      // (`journalIdIn`, engine/daemon/taskRunner.ts). Without it the daemon kept the empty
      // journal the loop was built with, and a task paused a second time started over (F335).
      console.log(`[session] Journal: ${store.path}`)
      this.thinkingRecorder = new ThinkingRecorder(this.sessionId)
      process.env.LOCALCODE_SESSION_ID = sessionId
      this.governance.setSessionId(sessionId)
      // Rehydrate the file-operation tracker from the last journaled compaction
      // so a resumed session doesn't "forget" what it already read/edited. A
      // journal with none starts with an empty tracker, never with the one of
      // the conversation this loop held before (R1): its files are not this
      // conversation's, and the next summary would have been told they were.
      this.keepModifiedFileCount()
      let ops: string | null = null
      try { ops = store.loadFileOps() } catch (e) { console.log(`[session] file operations of ${sessionId} could not be read: ${e instanceof Error ? e.message : String(e)}`) }
      this.fileTracker = ops ? FileOperationTracker.deserialize(ops) : new FileOperationTracker()
      // S5 Identity Continuity: distinguish a clean prior shutdown from a crash.
      const priorClean = (() => { try { return store.hasEnded() } catch { return false } })()
      console.log(`[session] Resumed ${sessionId}: ${messages.length} messages (prior session ${priorClean ? 'ended cleanly' : 'did not end cleanly — possible crash'})`)
      // A journal cut mid-turn (paused or killed between a tool call and its result) ends with
      // an assistant tool_use nobody answered; the template rejects that shape. Each call is
      // answered with what the journal's receipts and, for a Write, the disk establish, and
      // nothing more (R2, F336). Journalled, so a second resume finds the tail answered.
      const repair = danglingToolResults(this.getMessages(), store.loadToolReceipts(), this.executor['cwd'])
      if (repair) {
        this.addMessage(repair.message)
        const c = repair.counts
        console.log(`[session] Resumed journal ended on ${repair.message.content.length} unanswered tool call(s): ${c.recorded} answered with the result the journal recorded, ${c.interrupted} interrupted while running (effect unknown), ${c.awaitingApproval} waiting for approval (not run), ${c.notStarted} not started, ${c.noRecord} with no receipt (unknown)`)
      }
      return true
    }
    return false
  }

  /** Project mode: swap the conversation to a project (or back to coding with null). */
  async startProjectSession(binding: ProjectBinding | null, messages: TranscriptMessage[] = []): Promise<void> {
    // "Leave project" with no project held (a second tab, a reconnecting page,
    // a stale click) must not touch the coding conversation: no abort, no new
    // session, no cleared contract or messages. Re-emit so the asking page syncs.
    if (binding === null && this.project === null) {
      console.log('[projects] project.open { slug: null } with no project bound — coding session left as is')
      this.emit({ type: 'project.opened', slug: null, chat: null, title: null })
      return
    }
    if (this.processing || this.currentTurn) {
      // Stops the turn and, with it, denies a parked approval card and
      // withdraws a parked AskUser question — the user has left that chat.
      this.abort('the user switched to another conversation')
      // Clicks queued for the conversation being left belong to it, not to the next one.
      this.pendingUiActions = []
      this.pendingBatchReviews = []
      try { await this.currentTurn } catch (e) { console.log(`[projects] aborted turn ended with: ${e instanceof Error ? e.message : String(e)}`) }
      // An abort mid-stream leaves the streamed text outside this.messages (the
      // assistant message is pushed only when the stream completes, and a
      // completed one is already in the transcript). Keep what the user saw.
      const partial = this.partialAssistantText
      this.partialAssistantText = ''
      if (this.project?.chatFile && partial) {
        appendTranscript(this.project.dir, this.project.chatFile, { role: 'assistant', content: [{ type: 'text', text: partial }], aborted: true })
      }
    }
    this.project = binding
    // The contract belongs to the conversation it was made for. Left in place,
    // an unfinished coding contract would follow the user into a project chat
    // (an `## Active Contract` prompt section, the contract tool floor, and the
    // enforcement re-prompts) — and a project's into the next coding session.
    globalContract.clear()
    this.messages = binding ? messages.map(m => ({ role: m.role, content: m.content }) as Message) : []
    this.lastContextUsed = null
    this.sessionId = `session-${Date.now()}`
    this.journal = new JSONLStore(this.sessionId)
    // The files a conversation read and changed are its own (R1): carried over, the
    // next compaction's summary and its journal record named the other chat's files.
    this.keepModifiedFileCount()
    this.fileTracker = new FileOperationTracker()
    this.thinkingRecorder = new ThinkingRecorder(this.sessionId)
    process.env.LOCALCODE_SESSION_ID = this.sessionId
    this.governance.setSessionId(this.sessionId)
    this.setCwd(binding ? binding.dir : this.launchCwd)
    if (binding) {
      const looks = binding.looks
      setProjectToolContext({ home: binding.home, slug: binding.slug, embed: binding.embed, embedModel: binding.embedModel, emit: binding.emit, turn: () => this.turnStamp(), sees: () => this.provider.seesPictures?.(this.config.model ?? '') === true, chatFile: () => this.project?.chatFile ?? null, reviewingBatch: () => this.reviewingBatch, ...(looks ? { ask: (bytes: Uint8Array, mime: string, question: string) => looks.ask(bytes, mime, question) } : {}) })
      this.executor.setGrader((tool, input) => gradeProjectCall(binding.dir, this.executor['cwd'], classifyRisk, describeRisk, tool, input))
      this.executor.setCodeIndexHints(false)
      this.emit({ type: 'project.opened', slug: binding.slug, chat: binding.chatFile, title: binding.chatTitle })
      // A batch of this chat that ended while it was not the one open still owes its review (the owner's answer of
      // 2026-12-18): started once the page has the chat, each behind the one before.
      const chatFile = binding.chatFile
      const due = this.images?.batchReviewsDue
      if (chatFile && due) {
        setTimeout(() => {
          if (this.project?.chatFile !== chatFile) return
          try {
            for (const e of due.call(this.images, { dir: binding.dir, slug: binding.slug, chatFile })) this.startBatchReview(e)
          } catch (err) { console.log(`[imagegen] the batch reviews this chat owes could not be read: ${err instanceof Error ? err.message : String(err)}`) }
        }, 0)
      }
    } else {
      setProjectToolContext(null)
      this.executor.setGrader(null)
      this.executor.setCodeIndexHints(true)
      this.emit({ type: 'project.opened', slug: null, chat: null, title: null })
    }
  }

  currentProject(): ProjectBinding | null { return this.project }

  turnStamp(): TurnStamp { return { boot: this.bootId, serial: this.turnSerial } }

  /**
   * A picture batch has ended (`engine/imagegen`, the owner's answer of 2026-12-18): the chat line says so, and when the
   * batch asked for a review the chat that started it reviews it in a turn of its own. Started now when this loop holds
   * that chat and nothing runs; queued behind a running turn (`pendingBatchReviews`, delivered when it ends); and when
   * another chat or project is open, not started: the batch's record still owes it (`reviewed` is called only when the
   * turn starts), and it starts when that chat is opened (`batchReviewsDue`, in `startProjectSession`).
   */
  startBatchReview(e: { slug: string; chatFile: string; id: string; name: string; status: 'ended' | 'stopped'; review: boolean; text: string; reviewed?: () => void }): 'started' | 'queued' | 'not-open' | 'no-review' {
    this.sayVision(`batch ${e.id} "${e.name}" ${e.status}: ${e.text.split('\n')[0].replace(/^Batch \S+ "[^"]*": /, '')}`)
    if (!e.review) return 'no-review'
    if (!this.project || this.project.slug !== e.slug || this.project.chatFile !== e.chatFile) {
      this.sayVision(`batch ${e.id} is reviewed when its chat is opened: it is not the one open`)
      return 'not-open'
    }
    const text = batchReviewText(e)
    if (this.processing || this.currentTurn || this.compactionStop !== null) {
      this.pendingBatchReviews.push({ chatFile: e.chatFile, id: e.id, text, ...(e.reviewed ? { reviewed: e.reviewed } : {}) })
      console.log(`[imagegen] batch ${e.id} review queued behind the running turn`)
      return 'queued'
    }
    this.sayVision(`reviewing batch ${e.id} now`)
    this.runBatchReview(e.id, text, e.reviewed)
    return 'started'
  }

  /** Starts a batch's review turn: the record says reviewed now, and a batch started in the turn is its redo. */
  private runBatchReview(id: string, text: string, reviewed?: () => void): void {
    try { reviewed?.() } catch (err) { console.log(`[imagegen] batch ${id}: its review could not be recorded: ${err instanceof Error ? err.message : String(err)}`) }
    this.reviewingBatch = id
    void this.handleUserMessage(text, { uiAction: true }).catch(err => console.log(`[imagegen] batch ${id} review turn failed: ${err instanceof Error ? err.message : String(err)}`))
  }

  /** A queued batch review, once the loop is free and still holds its chat; dropped with a line when another chat is open. */
  private redispatchBatchReview(after: string): void {
    const next = this.pendingBatchReviews.shift()
    if (!next) return
    setTimeout(() => {
      if (this.processing || this.currentTurn) { this.pendingBatchReviews.unshift(next); return }
      if (!this.project || this.project.chatFile !== next.chatFile) { this.sayVision(`batch ${next.id} is reviewed when its chat is opened again`); return }
      console.log(`[imagegen] batch ${next.id} review dispatched after ${after}`)
      this.runBatchReview(next.id, next.text, next.reviewed)
    }, 0)
  }

  /**
   * The 3D view's Apply (engine/print3d/editsApi.ts): the owner's edits as the next turn of the chat the page
   * shows, started now and only when this loop holds that chat and nothing runs in it (no queue: a queued click
   * is dropped when the chat is switched, which would leave an Apply recorded and never sent). The stamp of the
   * turn it started, or null and nothing started. `uiAction` keeps a coding chat's contract rules off it.
   */
  startOwnerEdit(chat: string, text: string): TurnStamp | null {
    if (!this.project || this.project.chatFile !== chat || this.processing || this.currentTurn || this.compactionStop !== null) return null
    void this.handleUserMessage(text, { uiAction: true }).catch(e => console.log(`[print3d] the Apply's turn failed: ${e instanceof Error ? e.message : String(e)}`))
    return this.turnStamp()
  }

  /**
   * Where the per-iteration debug files (`.cynco-debug.json`,
   * `.cynco-stream.log`) and a long Bash output (`.cynco-bash-output.txt`) go:
   * in a project the git-ignored `<project>/.cynco/`, never the user's project
   * folder itself; in a run that keeps nothing in its working folder (the
   * one-task command) its state folder (`runStateDir()`); otherwise the
   * working directory.
   */
  private debugDir(): string {
    if (this.project) return require('path').join(this.project.dir, '.cynco')
    return runStateDir() ?? this.executor['cwd']
  }

  /**
   * Project mode: replace last turn's `[Project knowledge]` block with one
   * built for this message, spliced just above it (the code-context pattern).
   * Never journaled — it is per-turn context, not conversation.
   */
  /**
   * F179: a picture's key names the checkpoint the image service last picked,
   * so each project-chat turn — a typed message, or a click delivered at a
   * turn's end — refreshes the pick in the background before its first model
   * call, and it is current by the time a RenderUI final frame is keyed.
   * `warm` is optional and must never cost the turn anything.
   */
  private warmImages(): void {
    if (!this.project) return
    try { this.images?.warm?.() } catch (e) { console.log(`[imagegen] warm failed: ${e instanceof Error ? e.message : String(e)}`) }
  }

  /**
   * Semantic search being off, said in the chat (F215): once when this turn's retrieval found no embedding
   * server, and once when one answers again. On the busy-notice channel (governance.alert, source `llama-cpp`,
   * severity `info`), which the dashboard page already turns into a `model:` chat line, so the phone sees it.
   * The state is `embedOutage()` (engine/index/embedClient.ts); a chat opened during an outage hears it on
   * its first turn.
   */
  private async noteEmbedOutage(): Promise<void> {
    try {
      const { embedOutage, embedOutageNotice, EMBED_BACK_NOTICE } = await import('../index/embedClient.js')
      const o = embedOutage()
      let message: string | null = null
      if (o && !this.saidEmbedOutage) { this.saidEmbedOutage = true; message = embedOutageNotice(o) }
      else if (!o && this.saidEmbedOutage) { this.saidEmbedOutage = false; message = EMBED_BACK_NOTICE }
      if (message === null) return
      console.log(`[embed] chat told: ${message}`)
      this.dashboardBroadcast?.({ type: 'governance.alert', severity: 'info', source: 'llama-cpp', message })
    } catch (e) {
      console.log(`[embed] outage notice not delivered: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** The look's one-line record for the chat, on the busy-notice channel (governance.alert info → alertChatLine). */
  private sayVision(message: string): void {
    console.log(`[vision] ${message}`)
    try { this.dashboardBroadcast?.({ type: 'governance.alert', severity: 'info', source: 'vision', message }) } catch (e) {
      console.log(`[vision] chat line not delivered: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** main.ts feeds every `project.ingest` here; only the bound project's file events are kept. */
  noteProjectIngest(ev: IngestEvent): void {
    if (!this.project) return
    if (!this.ingestNotes || this.ingestNotes.slug !== this.project.slug) this.ingestNotes = new IngestNotes(this.project.slug)
    this.ingestNotes.add(ev)
  }

  /**
   * Something the owner changed in the bound project outside the chat (a part removed in the 3D view,
   * engine/print3d/partsApi.ts): said to the model at the top of the next turn, beside the files added since
   * the last one, because its own copy of the file is stale. A change in another project is not this chat's.
   */
  noteOwnerChange(slug: string, line: string): void {
    if (!this.project || this.project.slug !== slug) return
    if (!this.ingestNotes || this.ingestNotes.slug !== slug) this.ingestNotes = new IngestNotes(slug)
    this.ingestNotes.addChange(line)
  }

  private async injectProjectRetrieval(text: string): Promise<void> {
    const p = this.project!
    for (let i = this.messages.length - 1; i >= 0; i--) {
      if (isRetrievalBlock(this.messages[i])) this.messages.splice(i, 1)
    }
    p.citations = []
    // Files added since the last turn go first, and survive a failed search: a
    // phone that just attached a file must hear it landed even with no passages.
    const events = (this.ingestNotes && this.ingestNotes.slug === p.slug) ? this.ingestNotes.takeEvents() : []
    const changes = (this.ingestNotes && this.ingestNotes.slug === p.slug) ? this.ingestNotes.takeChanges() : []
    const note = formatNotes(events, changes)
    // An attached picture: what the image box read off it, or a plain word that it could not (image box design §2).
    const looks: string[] = []
    // A model served with its vision file is sent the picture itself, on the owner's message: no look to wait for.
    const model = this.config.model ?? ''
    const sees = this.provider.seesPictures?.(model) === true
    const pictures: ContentBlock[] = []
    for (const filePath of attachedImages(events)) {
      const rel = filePath.slice('knowledge/'.length)
      // Why a model that sees is not sent this one picture; undefined for a model that cannot see.
      let notShown: string | undefined
      if (sees && pictures.length >= PICTURES_PER_MESSAGE) {
        // More than fit on one message: the model is told LookAt shows it, never that it cannot see (F334).
        looks.push(formatLookLaterBlock(filePath)); this.sayVision(`${rel} is not on this message (more than ${PICTURES_PER_MESSAGE} pictures at once): ${model} is shown it when it looks`); continue
      }
      if (sees) {
        const where = realInside(p.dir, join(p.dir, filePath))
        const pic = where.inside ? pictureForModel(where.real) : { ok: false as const, reason: 'it is not inside this project' }
        if (pic.ok) { pictures.push(pic.block); looks.push(formatSeenBlock(filePath)); this.sayVision(`${rel} is shown to ${model} itself (${pic.width}x${pic.height})`); continue }
        notShown = pic.reason
        console.log(`[vision] ${rel} is not shown to ${model}: ${pic.reason}; the image box's look is used`)
      }
      const runner = p.looks ?? null
      if (!runner) {
        const reason = 'no vision model configured (LOCALCODE_VISION_URL unset)'
        looks.push(formatNoLookBlock(filePath, reason, notShown)); this.sayVision(`${rel}: ${reason} — answering without the picture`); continue
      }
      let look = runner.recent(p.slug, rel)
      let reason = 'the image box did not answer (asleep or cold)'
      if (!look) {
        const pending = runner.pending(p.slug, rel)
        if (pending) {
          try { const ev = await pending; if (ev.reason) reason = ev.reason } catch (e) { reason = e instanceof Error ? e.message : String(e); console.log(`[vision] waiting on ${rel}: ${reason}`) }
        }
        look = runner.recent(p.slug, rel)
      }
      if (look) { looks.push(formatLookBlock(filePath, look)); this.sayVision(`looked at ${rel} on the image box (${look.model}, ${(look.ms / 1000).toFixed(1)} s)`) }
      else { looks.push(formatNoLookBlock(filePath, reason, notShown)); this.sayVision(`the image box did not answer for ${rel}: ${reason} — answering without the picture`) }
    }
    let blockText: string | null = null
    try {
      const r = await searchProjects({ home: p.home, embed: p.embed }, { query: text, scope: { slug: p.slug }, limit: 8, excludeFilePath: p.chatFile ? `chats/${p.chatFile}` : undefined })
      const block = buildRetrievalBlock(r.hits, Math.floor(p.contextLength * retrievalShare()))
      if (block) { p.citations = block.citations; blockText = block.text }
    } catch (e) {
      console.log(`[projects] retrieval skipped: ${e instanceof Error ? e.message : String(e)}`)
    }
    const parts = [note, ...looks, blockText].filter((s): s is string => !!s)
    if (parts.length === 0) return
    // On the message in memory only: the journal and the transcript have its words, and no megabytes of base64.
    this.messages[this.messages.length - 1].content.push(...pictures)
    this.messages.splice(this.messages.length - 1, 0, { role: 'system', content: [{ type: 'text', text: parts.join('\n') }] })
  }

  /**
   * Proactive scout dispatch — the engine decides when to spawn scouts.
   *
   * Analyzes the user message and spawns read-only scout agents to gather
   * codebase context BEFORE the main model runs. Returns scout results
   * that get injected as system context.
   *
   * Triggers:
   * - Task mentions exploring/finding/understanding code ("find all", "how does", "what files")
   * - Task is complex (long message, mentions multiple concerns)
   * - Workflow is in create_plan or exploration phase
   * - First message in a session (needs project orientation)
   */
  private async proactiveScoutDispatch(userMessage: string): Promise<SubAgentResult[]> {
    // LOCALCODE_NO_SCOUTS=true disables all proactive scouting (for automated execution)
    if (this.config.noScouts) {
      return []
    }

    const msg = userMessage.toLowerCase()
    const wordCount = msg.split(/\s+/).length

    // Determine if scouts would help
    const isExploration = /\b(find|search|look for|explore|understand|how does|what files|where is|show me|list all|trace|dependency|dependencies|related|architecture)\b/.test(msg)
    const isComplex = wordCount > 30 || /\b(and then|also|multiple|several|all the|every|entire|whole)\b/.test(msg)
    const isFirstMessage = this.messages.filter(m => m.role === 'user').length <= 1
    const isPlanning = this.workflowEngine.currentPhase?.name === 'create_plan'

    if (!isExploration && !isComplex && !isFirstMessage && !isPlanning) {
      return []
    }

    // Skip scouts for llama-cpp provider — each scout call costs 5-7s prompt eval
    // with no caching (SWA invalidates). Scouts add 40-60s overhead per task.
    if (this.config.provider === 'llama-cpp') {
      console.log('[scouts] Skipping proactive dispatch for llama-cpp provider (no prompt cache)')
      return []
    }

    console.log(`[scouts] Proactive dispatch triggered: exploration=${isExploration} complex=${isComplex} first=${isFirstMessage} planning=${isPlanning}`)

    // Build scout tasks based on what the user needs
    const scoutTasks: string[] = []

    if (isFirstMessage || isPlanning) {
      // Orientation scout — understand the project structure
      scoutTasks.push(
        `Survey the project at ${this.executor['cwd']}. FIRST use the CodeIndex tool to search for key concepts like "main", "entry", "app", "config". THEN use Ls and Glob to list main directories. Summarize what this project is and how it's structured in 200 words or less.`
      )
    }

    if (isExploration || isComplex) {
      // Targeted scout — search for what the user is asking about
      scoutTasks.push(
        `Search the codebase at ${this.executor['cwd']} for code related to: "${userMessage.slice(0, 200)}". FIRST use the CodeIndex tool to find semantically relevant code. THEN use Grep for specific symbols. Report file paths and brief descriptions of what each does. Be concise — 300 words max.`
      )
    }

    // Cap at 2 scouts to avoid GPU contention
    const tasks = scoutTasks.slice(0, 2)
    if (tasks.length === 0) return []

    // Spawn scouts via S2 coordinator
    const results: SubAgentResult[] = []

    for (const task of tasks) {
      try {
        const { makeSubAgentConfig } = await import('../agents/types.js')
        const config = makeSubAgentConfig({
          task,
          persona: 'scout',
          maxIterations: 5,  // Keep scouts fast — 5 turns max
        })

        const s2Decision = await this.s2.requestSchedule(config.id)
        this.emit({
          type: 's2.decision',
          decision: s2Decision.decision,
          agentId: config.id,
          reason: s2Decision.reasoning,
          gpuUtil: s2Decision.input.gpuUtil,
          queueDepth: s2Decision.input.queueDepth,
        } as any)

        const agent = new SubAgent({
          config,
          provider: this.provider,
          emit: this.emit,
          cwd: this.executor['cwd'],
          model: this.config.model ?? 'unknown',
          // Stop ends a scout with the turn that sent it (F210).
          ...(this.abortController ? { signal: this.abortController.signal } : {}),
          s2: {
            updateAgentTurn: (id: string, turn: number, tokens: number) => {
              try { this.s2.updateAgentTurn(id, turn, tokens) } catch {}
            },
            handleAlgedonic: (id: string, signal: string) => {
              try { this.s2.handleAlgedonic(id, signal) } catch {}
            },
          },
        })

        this.s2.registerAgent(agent.status, agent)
        console.log(`[scouts] Dispatched scout ${config.id}: "${task.slice(0, 80)}..."`)

        const result = await agent.run()
        this.s2.completeAgent(config.id)

        if (result.success && result.output.length > 10) {
          results.push(result)
          console.log(`[scouts] Scout ${config.id} completed: ${result.turns} turns, ${result.output.length} chars`)
        } else {
          console.log(`[scouts] Scout ${config.id} returned empty/failed result`)
        }
      } catch (e) {
        console.log(`[scouts] Scout dispatch error: ${e}`)
      }
    }

    return results
  }

  resetGovernance(): void {
    this.governance.resetKillSwitch()
    this.consecutiveNudges = 0
    this.unproductiveNudges = 0
    this.readLoopGate.reset()
    this.toolDivergence.reset()
    this.lastToolEntropy = null
    this.toolFailureCounts.clear()
    console.log('[loop] Governance reset — kill switch, nudges, and tool failure counts cleared')
  }

  setVibeMode(enabled: boolean): void {
    this.vibeMode = enabled
    console.log(`[loop] Vibe mode: ${enabled ? 'ON' : 'OFF'}`)
  }

  get isVibeMode(): boolean {
    return this.vibeMode
  }

  /**
   * Estimate the token count for the current message history using the
   * provider's real tokenizer when available (llama-server /tokenize),
   * falling back to the chars/4 heuristic for providers that lack countTokens
   * (e.g. Ollama).
   */
  private async estimateContextTokens(): Promise<number> {
    return estimateTokensAsync(this.messages as any, this.provider.countTokens ? (text: string) => this.provider.countTokens!(text, this.abortController?.signal) : undefined) // with the turn's signal: on a lazy engine the count waits for the model port (F204)
  }

  /**
   * Discover skills from the builtin + workspace dirs once per session and
   * publish them to the process-wide store that run_skill / list_skills read.
   * Failures are non-fatal — a bad skill dir must never block a conversation.
   */
  private async ensureSkillsLoaded(): Promise<void> {
    if (this.skillsLoaded) return
    this.skillsLoaded = true
    try {
      const knownTools = new Set(ALL_TOOLS.map(t => t.name))
      const { skills } = await loadSkills({ knownTools })
      setLoadedSkills(skills)
      console.log(`[skills] Loaded ${skills.length} skill(s)`)
    } catch (err) {
      console.warn(`[skills] load failed: ${(err as Error).message}`)
      setLoadedSkills([])
    }
  }

  /**
   * Public entry point. Thin wrapper so that the task boundary is closed on
   * EVERY exit runUserMessage takes — an early return, any of the in-loop
   * returns, the max-iterations fall-through, or a thrown error.
   *
   * The busy guard lives HERE, outside runWithFinalize, and not inside
   * runUserMessage. A rejected concurrent message never started a task, so
   * finalizing it would end the task that is still running: it would snapshot a
   * half-finished conversation, label it, and clear recorder.taskId so the real
   * finalize became a no-op.
   */
  /** Tools the model was actually offered last turn (trust demotion and gating can narrow below a pin); the pin before any turn. */
  private offeredToolList(): string {
    return [...(this.offeredToolNames ?? new Set(this.allowedTools ?? []))].join(', ')
  }

  async handleUserMessage(text: string, opts?: TaskOpts): Promise<void> {
    if (this.processing) {
      // Phase 2c-i. The busy guard is the ONE place both callers meet: the
      // mission driver on the bridge socket and the 9161 dashboard's chat box
      // (main.ts routes `user.message` from both into this same loop). During
      // an unattended mission the loop is busy for the entire run, so this
      // return used to consume every note the operator typed — silently, with
      // the dashboard showing their message as sent.
      //
      // An interactive session keeps the drop: there is a person at the
      // terminal who can see the log line and send it again. Nobody is
      // watching an unattended one, so its notes are queued for the next
      // iteration boundary instead.
      if (this.unattendedActive) {
        // Review minor #12. Two senders reach this guard, and the ledger could
        // not tell them apart: the operator typing in the 9161 chat box, and
        // the mission driver re-injecting a verbatim gate FAIL after its exit
        // heuristic fired while the loop was still working
        // (scripts/cynco-mission-driver.mjs, the `d.inject` branch). Both send
        // a `user.message` frame that main.ts:587 hands to this method, so the
        // driver's probe landed in `operatorNotes` looking like something a
        // person typed.
        //
        // The discriminator is on the frame: the driver declares
        // `unattended: true` on every message it sends, the dashboard chat box
        // sends only `{ text, cwd }` (the dashboard page's sendChatMessage). So a queued
        // message that re-declares the mission is a programmatic driver; one
        // that does not is a human leaning in mid-run.
        this.queueOperatorNote(text, opts?.unattended === true ? 'driver' : 'operator')
        return
      }
      // On the wire, not only in this process's stdout (F32's lesson, and F11's
      // shape): a phone has no terminal to read, and its page has already drawn
      // the message as sent. The frame is an existing type, so no client needs
      // a new arm; the dashboard page keeps the text in its box.
      console.log('[loop] Already processing — refusing the message and saying so')
      // What holds the loop is named: a compaction a person asked for is not a turn (wave 15c, check B4-6).
      const holder = this.compactionStop !== null ? 'a compaction is running' : 'a turn is still running'
      this.emit({ type: 'session.error', error: `busy: ${holder} — press Stop or wait for it to finish, then send again` })
      return
    }
    // `processing` MUST clear on every exit, not just the happy one. It is set
    // in runUserMessage and cleared at the bottom of that method, so any throw
    // in between used to leave it stuck `true` forever — and because the guard
    // above returns silently, every later message in the session was dropped
    // with no error surfaced anywhere. The session was bricked until restart.
    // Same failure shape runWithFinalize was introduced to solve one layer
    // down, so it gets the same remedy.
    //
    // The turn is held in `currentTurn` (projects mode) so a session switch can
    // abort it and await its real end — every clear below included — instead of
    // polling `processing`, which `abort()` drops early. Recorded only past the
    // busy guard: a refused re-entrant call must not replace the running turn.
    this.turnSerial++
    const turn = this.runTurn(text, opts)
    this.currentTurn = turn
    try {
      return await turn
    } finally {
      if (this.currentTurn === turn) this.currentTurn = null
    }
  }

  /**
   * A click queued behind whatever held the loop (a turn, or a compaction a
   * person asked for) is dispatched once the loop is free; the busy guard
   * never sees a click, so nothing else would deliver it.
   */
  private redispatchQueuedClick(after: string): void {
    const queuedClick = this.pendingUiActions.shift()
    if (!queuedClick) return
    console.log(`[genui] ui.action "${queuedClick.action}" re-dispatched after ${after}`)
    setTimeout(() => {
      // Another turn got in first (a second click, a typed message): hand
      // the click to it rather than to the busy guard, which drops it.
      if (this.processing || this.currentTurn) { this.pendingUiActions.unshift(queuedClick); return }
      this.handleUserMessage(this.uiActionText(queuedClick), { uiAction: !isFollowUp(queuedClick) })
        .catch(e => console.error('[genui] ui.action re-dispatch failed: ' + (e as Error).message))
    }, 0)
  }

  /**
   * A compaction a person asked for (`/compact`, engine/main.ts), answered
   * with what it freed. Refused while a turn runs: a compaction replaces the
   * message list the turn is using. Otherwise it holds `processing`, the busy
   * state `handleUserMessage` checks, for the whole compaction, so a typed
   * message meets the busy guard exactly as it would behind a turn (said on
   * the wire, never started beside the compaction and then thrown away by
   * it), and a click queues and is dispatched when the compaction ends. The
   * `finally` clears it on every exit, a throw included, and clears a Stop
   * pressed meanwhile, which belonged to the compaction and not to the next
   * turn. The side query is a model request, so it holds the model awake.
   */
  async compactOnRequest(label: string): Promise<CompactAnswer> {
    const messagesBefore = this.messages.length
    if (this.processing || this.currentTurn) {
      return {
        refused: 'a turn is running (or another compaction); ask again when it has ended',
        compacted: false,
        tokensBefore: Math.round(this.estimateMessageTokens()), tokensAfter: Math.round(this.estimateMessageTokens()),
        messagesBefore, messagesAfter: messagesBefore,
      }
    }
    this.processing = true
    const endActivity = activity.begin('request', 'compaction')
    // Wave 15c (check B4-6): Stop ends a compaction (abort() fires this while
    // no turn runs), and so does its cap; the signal reaches the side query's
    // request, which had none, so a wedged model server held the chat busy.
    const stop = new AbortController()
    this.compactionStop = stop
    const cap = setTimeout(() => {
      console.log(`[compact] ${label}: not finished within its cap of ${this.compactRequestCapMs} ms; stopped`)
      stop.abort()
    }, this.compactRequestCapMs)
    // The answer is read inside, so it describes this conversation even when a
    // session switch waiting on `currentTurn` swaps it the moment this settles.
    const run = (async (): Promise<CompactAnswer> => {
      const tokensBefore = Math.round(this.estimateMessageTokens())
      const compacted = await this.compactNow(label, stop.signal)
      return {
        refused: null,
        compacted,
        tokensBefore, tokensAfter: Math.round(this.estimateMessageTokens()),
        messagesBefore, messagesAfter: this.messages.length,
      }
    })()
    // Wave 15c (check B4-1): the compaction is the loop's current turn for
    // everything that waits for a turn to end. A project or chat switch aborts
    // and awaits `currentTurn`; with only `processing` held it went ahead at
    // once, and the summary of the conversation it left landed in the new one.
    const held: Promise<void> = run.then(() => undefined, () => undefined)
    this.currentTurn = held
    try {
      return await run
    } finally {
      clearTimeout(cap)
      if (this.compactionStop === stop) this.compactionStop = null
      if (this.currentTurn === held) this.currentTurn = null
      this.processing = false
      this.abortRequested = false
      endActivity()
      const clickWaits = this.pendingUiActions.length > 0
      this.redispatchQueuedClick('the compaction')
      if (!clickWaits) this.redispatchBatchReview('the compaction')
    }
  }

  /** The body of one accepted `handleUserMessage` — split out so the turn can be awaited as a whole. */
  private async runTurn(text: string, opts?: TaskOpts): Promise<void> {
    try {
      return await runWithFinalize(
        () => this.runUserMessage(text, opts),
        () => this.finalizeOnce(),
      )
    } finally {
      this.processing = false
      this.endTurnActivity()
      this.abortRequested = false
      this.uiForce = null
      // A surface left partial by an abort, halt or error gets its terminal
      // frame, and a click queued behind this turn that the natural end did
      // not drain is dispatched once the loop is free (design A2/A8). Both
      // wrapped: nothing here may skip the clears below.
      try { this.closePendingUiSurfaces('turn end', () => 'the turn ended before this surface was finished') } catch (e) { console.error('[genui] terminal frame failed: ' + (e as Error).message) }
      const clickWaits = this.pendingUiActions.length > 0
      this.redispatchQueuedClick('the turn')
      // A review's turn is over: a batch started from here on is no redo.
      this.reviewingBatch = null
      // A batch review waits behind the owner's own clicks: delivered when no click took the loop.
      if (!clickWaits) this.redispatchBatchReview('the turn')
      // BEFORE `unattendedActive` is cleared: this is the last instant at which
      // the queue belongs to a mission at all, and anything still in it never
      // reached the model.
      //
      // Wrapped: `emit` can throw (a dashboard socket send, a listener that
      // faults) and this call happens inside a `finally` that still has two
      // more clears to run below it. An uncaught throw here would skip both
      // — `unattendedActive` stuck `true` would queue a later note into a
      // loop that is no longer running, and nothing would ever drain it — and
      // would replace whatever error `runUserMessage` was already unwinding
      // with this one. Logged, never swallowed silently.
      try { this.dropOperatorQueueAtMissionEnd() } catch (e) { console.error('[loop] operator-queue drain failed: ' + (e as Error).message) }
      // Mission end: persist the invariants homeostat's retained table
      // (vsm/retainedConfigStore.ts, `mission-invariants`). Same wrapping as
      // the drain above — a store failure is logged, never thrown into this
      // finally past the clears below.
      if (this.missionInvariants) {
        try {
          this.missionInvariants.saveRetained(this.governance.getRetainedStore(), this.sessionId || null)
        } catch (e) {
          console.error('[retained] mission-invariants export failed: ' + (e as Error).message)
        }
      }
      // Cleared beside `processing`, and for the same reason: left `true` it
      // would queue a note into a loop that is no longer running, and nothing
      // would ever drain it.
      this.unattendedActive = false
      this.abortController = null
    }
  }

  /**
   * Report and clear whatever the mission ended on top of.
   *
   * Runs on EVERY exit of `handleUserMessage` — the happy path, a thrown error,
   * an aborted run — because a note is equally undelivered in all three. The
   * frames go out before the queue is forgotten so the ledger's last word on
   * each note is `dropped: 'mission ended'` rather than an open `queued`.
   */
  private dropOperatorQueueAtMissionEnd(): void {
    if (this.operatorQueue.length === 0) return
    const stranded = this.operatorQueue.splice(0, this.operatorQueue.length)
    for (const n of stranded) {
      this.emit({
        type: 'mission.operator_note',
        text: n.text,
        queuedAt: n.queuedAt,
        source: n.source,
        deliveredAtIteration: null,
        dropped: 'mission ended',
      })
    }
    console.log(`[operator] mission ended with ${stranded.length} note(s) undelivered — cleared`)
    this.emit({
      type: 'governance.alert',
      severity: 'low',
      source: 'operator',
      message: `[operator] the mission ended with ${stranded.length} note(s) undelivered — they never reached the model and have been cleared, not carried into the next session`,
    })
  }

  /**
   * Hold one operator note until the next iteration boundary, and say so.
   *
   * Two frames, both required. The `governance.alert` is the ACKNOWLEDGEMENT
   * on the wire — the note landed somewhere rather than nowhere — and
   * `mission.operator_note` is the record, keyed by `queuedAt` so the ledger
   * can pair it with the delivery frame that follows. `low`, per ruling 8, so
   * it cannot halt the daemon's one-shot path; note that the 9161 dashboard
   * currently renders only `critical`/`high` alerts in its feed, so what the
   * operator SEES is the `[operator note delivered]` token at the boundary.
   *
   * Never injected here. The model call in flight has already been built and
   * sent; splicing a message into `this.messages` underneath it would either be
   * ignored or corrupt the turn. The boundary is the only safe seam.
   */
  private queueOperatorNote(text: string, source: OperatorNoteSource): void {
    const queuedAt = new Date().toISOString()
    if (this.operatorQueue.length >= OPERATOR_NOTE_QUEUE_CAP) {
      const dropped = this.operatorQueue.shift()
      const shown = (dropped?.text ?? '').slice(0, 120)
      console.log(`[operator] queue full (${OPERATOR_NOTE_QUEUE_CAP}) — dropped the oldest note: "${shown}"`)
      this.emit({
        type: 'governance.alert',
        severity: 'low',
        source: 'operator',
        message: `[operator] queue full (${OPERATOR_NOTE_QUEUE_CAP} notes) — dropped the oldest note unread: "${shown}"`,
      })
      // The alert is for a person. The LEDGER needs the note itself, and needs
      // to tell this from a mission that ended under its queue — the two are
      // different operational facts (too many notes vs. too little runway).
      if (dropped) {
        this.emit({
          type: 'mission.operator_note',
          text: dropped.text,
          queuedAt: dropped.queuedAt,
          source: dropped.source,
          deliveredAtIteration: null,
          dropped: 'queue full',
        })
      }
    }
    this.operatorQueue.push({ text, queuedAt, source })
    console.log(`[operator] ${source} note queued for the next iteration: "${text.slice(0, 120)}"`)
    this.emit({
      type: 'governance.alert',
      severity: 'low',
      source: 'operator',
      message: '[operator] note received while the mission is working — queued for the next iteration',
    })
    this.emit({ type: 'mission.operator_note', text, queuedAt, source, deliveredAtIteration: null })
  }

  /**
   * Hand every queued operator note to the model, as ONE user message.
   *
   * Called at the top of a `runModelLoop` iteration, before the model call —
   * the only point at which `this.messages` is not being read by a request in
   * flight. One message rather than one per note so a burst of five does not
   * cost five turns of context framing, and in the order they were sent.
   *
   * The queue is emptied BEFORE anything is emitted, so there is no path on
   * which a note is delivered twice.
   *
   * TWO CONSECUTIVE `user` MESSAGES, deliberately. At an iteration boundary
   * the last message on the stack is the tool_result `user` message, and
   * `addMessage` only pushes (`:811`) — it never merges into the message
   * below it — so the note lands as a second `user` turn in a row. Qwen via
   * llama-cpp accepts that shape and did so live (Task 7 smoke); it is not
   * universal. A provider that rejects consecutive same-role turns would need
   * the note folded into the tool_result message's content array instead of
   * pushed after it. Left as a push because merging would rewrite a message
   * the model has, in a sense, already been shown — and the failure mode of
   * the alternative (a silently mutated tool_result) is much harder to see
   * than a provider error saying exactly what it refused.
   */
  private deliverOperatorNotes(iteration: number): void {
    if (this.operatorQueue.length === 0) return
    const batch = this.operatorQueue.splice(0, this.operatorQueue.length)
    const body = batch.map(n => n.text).join('\n')
    this.addMessage({ role: 'user', content: [{ type: 'text', text: `[operator]\n${body}` }] })
    console.log(`[operator] delivered ${batch.length} note(s) at iteration ${iteration}`)
    for (const n of batch) {
      this.emit({ type: 'mission.operator_note', text: n.text, queuedAt: n.queuedAt, source: n.source, deliveredAtIteration: iteration })
    }
    // The transcript, not just the log: an operator watching the dashboard
    // stream needs to see the moment their note went in.
    this.emit({ type: 'stream.token', text: '\n[operator note delivered]\n', messageId: '' })
  }

  private async runUserMessage(text: string, opts?: TaskOpts): Promise<void> {
    // A project chat has no harness contract, no sealed or read-only
    // instruments, no mission invariants and is never unattended (spec §8.2):
    // the dashboard forwards a page frame whole, so a token holder could send
    // them, and they are dropped here, by name, before anything reads them.
    if (this.project && opts) {
      const given = opts
      const dropped = (['contract', 'readOnlyPaths', 'invariants', 'unattended'] as const).filter(k => given[k] !== undefined)
      if (dropped.length) console.log(`[projects] ignored in a project chat: ${dropped.join(', ')}`)
      opts = undefined
    }
    this.processing = true
    // Wakefulness: a turn is an activity — the model is not unloaded and the
    // PC is not allowed to sleep while one is open (engine/power/activity.ts).
    this.endTurnActivity()
    this.turnActivityEnd = activity.begin('turn', text.slice(0, 40))
    this.sessionFidelityEmitted = false
    // Set with `processing`, and only ever read by the busy guard above. See
    // the field for why it is the RUNNING message's flag.
    this.unattendedActive = opts?.unattended === true
    console.log(`[loop] Handling message: "${text.slice(0, 80)}..."`)

    await this.ensureSkillsLoaded()

    // Where this task's transcript begins. Captured BEFORE the user message is
    // pushed so the message that started the task is inside its own snapshot.
    // this.messages is never reset at a task boundary, so without this the
    // snapshot for task 2 is a strict superset of task 1's — see
    // trajectoryRecorder.sliceTaskMessages.
    const taskStartIndex = this.messages.length

    this.addMessage({
      role: 'user',
      content: [{ type: 'text', text }],
    })
    // Projects mode: the transcript is the chat's record; the first message
    // names it.
    if (this.project) {
      if (!this.project.chatFile) {
        const c = newChatFile(this.project.dir, text)
        this.project.chatFile = c.file
        this.project.chatTitle = c.header.title
      }
      appendTranscript(this.project.dir, this.project.chatFile, { role: 'user', content: [{ type: 'text', text }] })
    }
    // The one place genuine user input enters the loop (F16).
    this._lastExternalUserText = text

    this.abortController = new AbortController()
    if (this.abortRequested) {
      this.abortRequested = false
      this.abortController.abort()
    }
    this.toolFailureCounts.clear()
    // Fresh request = fresh bounded retry: a discard last turn must not rob
    // the first malformed call of this turn of its retry (P1.8).
    this._malformedToolCalls = 0
    this.governance.resetForNewTask() // Fresh start for each user message
    this.governance.resetKillSwitch() // Clear kill switch from previous task
    this.consecutiveNudges = 0
    this.unproductiveNudges = 0
    this.readLoopGate.reset()
    this.toolDivergence.reset()
    this.lastToolEntropy = null
    this.steering.clear()

    // P4.2: harness-supplied contract (mission mode — the brief's check script
    // IS the contract, STATE doc Phase 4(a)). Applied before auto-create.
    let contractIsNew = false
    if (opts?.contract && applyHarnessContract(opts.contract)) {
      console.log(`[contract] Harness-supplied: "${opts.contract.title}" (${opts.contract.assertions.length} assertion(s))`)
      this.governance.setContractCreated()
      contractIsNew = true
    }
    // Finding (ag): the instruments that score the run — the gate scripts its
    // contract names and the brief it was handed — may be read but not written.
    //
    // Two sources because the two instruments are known by different things. The
    // gate is named in the contract's own assertions, so it can be derived here.
    // The brief is named nowhere: it sits outside the contract mechanism
    // entirely, which is exactly why finding (ac)'s guard had no way to learn it,
    // so the harness declares it explicitly in `readOnlyPaths`.
    //
    // Unconditional, and outside the block above, on purpose. These locks are
    // scoped to ONE task: a later task with no harness contract must not inherit
    // the last one's read-only set, or the agent is refused edits to a file
    // nothing is currently measuring and gets no way to find out why.
    // Scoped to one task, like the read-only set below: a later message typed by
    // a person must not inherit the last mission's "nobody is listening".
    globalAskBroker.setUnattended(opts?.unattended === true)
    if (opts?.unattended === true) {
      console.log('[contract] Unattended task: AskUser resolves immediately, nobody can answer')
    }

    // Campaign-level S3 terms (mission invariants). Only an unattended run has a
    // supervisor to declare them; an interactive session never sees this object,
    // and an interactive message therefore always disarms whatever a previous
    // mission armed — the caps are scoped to one campaign, not to the process.
    //
    // An unattended message that carries NO `invariants` block keeps the armed
    // regulator. The driver re-injects probes and continuation prompts over the
    // same socket mid-mission, and each of those would otherwise reset the
    // pacing clock to zero — which is the one thing the caps exist to measure.
    if (opts?.unattended !== true) {
      this.missionInvariants = null
      this.invariantsRejected = false
    } else if (opts.invariants !== undefined) {
      const caps = parseInvariantCaps(opts.invariants)
      if (caps) {
        // Seeded from the retained-configuration store (`mission-invariants`):
        // what earlier missions' homeostats found restored viability. Memory
        // only — the gate keys on the caps and nothing applies a retained step.
        this.missionInvariants = new MissionInvariants(caps, { retainedStore: this.governance.getRetainedStore() })
        this.invariantsRejected = false
        console.log(`[invariant] mission invariants armed: edit gap ${caps.editGapCap}, commit gap ${caps.commitGapCap}, revert ban ${caps.revertBan}, CodeIndex-first ${caps.codeIndexFirst}`)
      } else {
        // A supervisor declared caps and got none. The only report of that used
        // to be a console line, in a run whose defining property is that nobody
        // is reading the console — so a typo in CYNCO_MISSION_INVARIANTS bought
        // an ungoverned mission that looked, in the ledger, exactly like a
        // mission dispatched without invariants at all.
        console.log('[invariant] invariants block malformed — ignored (message still runs)')
        this.invariantsRejected = true
        // `warn`, the value the read-loop gate uses, not `critical`: the
        // daemon's one-shot path halts on `critical`
        // (engine/daemon/oneShot.ts), and a rejected invariants block must not
        // halt an ideation run. The load-bearing signal is
        // `invariantsRejected` on the status frame and in the ledger row.
        this.emit({
          type: 'governance.alert',
          severity: 'warn',
          message: '[invariant] invariants block malformed — this unattended run has NO mission invariants',
          source: 'mission-invariants',
        })
      }
    }

    // ── Verify-first routing (Phase 2b-ii) ──────────────────────────
    // Built here, beside the invariants, because it needs all three of their
    // preconditions at once and has no meaning without any of them: an
    // unattended run (nobody is present to look at the tree), an armed
    // regulator (the gate ladder this adds a verb to), and a KEEP-GREEN
    // assertion (the command that answers).
    //
    // Scoped EXACTLY like `missionInvariants` above, and for the same reason
    // one level up: the budget is per MISSION, and the mission is not one
    // message. The driver re-injects probes and continuation prompts over the
    // same socket as further `unattended` messages carrying no `invariants`
    // block (scripts/cynco-mission-driver.mjs). Rebuilding here on every such
    // message would hand each injection a fresh budget of six — and because
    // the ledger takes the LAST `governance.status` frame, every route before
    // the final injection would vanish from the row entirely. So: an
    // interactive message disarms; an unattended message that (re)declares
    // invariants re-arms; an unattended message that declares none leaves the
    // running router alone.
    if (opts?.unattended !== true) {
      this.verifyFirst = null
    } else if (opts.invariants !== undefined) {
      this.verifyFirst = null
      const keepGreen = globalContract.byRole('keep-green')
      if (this.missionInvariants && keepGreen?.command) {
        // Bound here rather than read off the assertion inside the closure: the
        // contract can be replaced by a later message, and this router must go on
        // running the command THIS mission was armed with.
        const command = keepGreen.command
        // ROUTING_TIMEOUT_MS caps it: see the constant. A routed run happens in
        // the middle of the model's turn, and the assertion's own timeout is
        // sized for the end-of-run contract check, which can legitimately be
        // half an hour.
        const timeoutMs = routingTimeoutMs(keepGreen.timeoutMs)
        this.verifyFirst = new VerifyFirstRouter({ run: (cwd: string) => runCommandDetailed(cwd, command, timeoutMs) })
        console.log(`[verify-first] armed: budget ${this.verifyFirst.snapshot().budget} KEEP-GREEN run(s) this mission, ${timeoutMs / 1000}s cap per run`)
      }
    }

    const declared = (opts?.readOnlyPaths ?? []).map(p => p.replace(/\\/g, '/'))
    // Phase 7 final review I1: the driver's marker check arrives on its own env
    // channel, never as a contract assertion (the engine must never RUN it), but
    // the instruments it names are sealed here like any withheld gate's. Read
    // from this process's env on every message, so the driver's follow-up notes
    // (which carry no contract) keep the seal for the retry turn.
    // F168: the contract-derived part is monotone within a mission too — a
    // contract-less frame (the marker note, a probe injection) derives it from
    // the active harness contract, or on an unattended frame from the last one.
    if (opts?.contract) this.carriedHarnessAssertions = opts.contract.assertions
    else if (opts?.unattended !== true && !(globalContract.isActive() && globalContract.getOrigin() === 'harness')) this.carriedHarnessAssertions = []
    const instrumentAssertions = instrumentAssertionsFor(opts, { contract: globalContract, env: process.env, carried: this.carriedHarnessAssertions })
    const gates = [...new Set([
      ...declared,
      ...(instrumentAssertions.length > 0 ? harnessGatePaths(instrumentAssertions, this.executor['cwd']) : []),
    ])]
    setTaskImmutablePaths(gates)
    // F37. A held-out gate is not read-only, it is sealed: unreadable,
    // unlistable, unrunnable. Set unconditionally and from the same options, so
    // a task that carries no withheld gate clears the last one's seal — a seal
    // that outlived its task would refuse a later run a file nothing is
    // measuring, with a refusal that by design cannot say which file.
    // F154: `sealedGatePaths`, not `withheldGatePaths` — the seal is the one
    // place the harness's own checker is exempt, because the seal is what makes
    // a path unrunnable. The driver's write barrier still takes the full set.
    const sealed = instrumentAssertions.length > 0
      ? sealedGatePaths(instrumentAssertions, this.executor['cwd'])
      : []
    // T6-N1: the suite baseline (bare node ids) is sealed by path, never by content.
    setTaskSealedPaths(sealed, undefined, undefined, sealed.length > 0 ? contentExemptGatePaths(instrumentAssertions, this.executor['cwd']) : [])
    const readable = gates.filter(g => !sealed.includes(g))
    if (readable.length > 0) {
      console.log(`[contract] Read-only instrument(s) for this task: ${readable.join(', ')}`)
    }
    // Counted, never named. This log is shipped into trajectories and telemetry,
    // and a path printed there is a path that can find its way back to a model.
    if (sealed.length > 0) {
      console.log(`[contract] ${sealed.length} sealed instrument(s) for this task `
        + `(withheld: not readable, not listable, not runnable)`)
      // Layer 3 engages only for a gate that has a directory to itself, and the
      // harness is the only thing that can arrange that. Said out loud rather
      // than left to the operator's memory: a gate sharing a directory with the
      // brief is still refused by name and struck from every listing, but
      // `cat <dir>/*.py` names nothing sealed and returns contents that hold no
      // filename to strike. That is the hole, and moving the file closes it.
      if (getSealedDirs().length === 0) {
        console.log('[contract] WARNING: no sealed instrument has a directory of its own, '
          + 'so a wildcard read of its directory is not refused. Put gates in a gates-only '
          + 'directory to close that path.')
      }
    }
    // Auto-create contract from EVERY user message — the model must finish what
    // the user asked. A COMPLETE stale contract from a prior task is replaced
    // (P4.2 — otherwise taskError measures the wrong task); an INCOMPLETE one is
    // kept (live task / follow-up message). Skip in one-shot mission runs
    // (allowedTools pinned): the contract enforcer is calibrated for interactive
    // coding and blocks a mission from producing its final structured outcome
    // (2026-06-12 weekly-digest incident). The nudge text is now pluggable via
    // engine/bridge/enforcementNudge.ts and is phase-aware; a mission-aware nudge
    // variant is the right path to lifting this skip, not hardcoding new text here.
    // Never in a project chat: there is no code task for a contract to measure.
    else if (!this.allowedTools && !this.project && !opts?.uiAction && maybeAutoCreateContract(text, this.executor['cwd'])) {
      console.log(`[contract] Auto-created: ${globalContract.pendingCount()} assertions for "${text.slice(0, 50)}..."`)
      this.governance.setContractCreated()
      contractIsNew = true
    }

    // Pin the repository state these assertions are measured against. Only on a
    // fresh contract: a follow-up message that keeps a live contract must keep
    // the baseline the work started from, or a commit the task already made
    // would silently become "pre-existing" and stop counting as evidence.
    if (contractIsNew) {
      globalContract.setBaseline(await gitProbe(this.executor['cwd']).head())
    }
    await this.ensureSnapshot() // the workspace snapshot's baseline, before any tool of this turn can write (F225)
    // Start trajectory recording for this task
    this.trajectoryErrorLogged = false
    this.taskHitIterationLimit = false
    this.taskEndedInEngineError = false
    try {
      const { randomUUID } = require('crypto')
      const recorder = getTrajectoryRecorder()
      if (recorder) {
        // No 'unknown' fallback: a placeholder model name is a fabricated
        // attribution, and datasetBuilder groups DPO pairs by model. Two runs
        // bucketed under 'unknown' would be paired as if they came from one
        // policy. An empty name is excluded from pairing instead.
        const taskId = `task-${randomUUID().slice(0, 8)}`
        recorder.startTask(taskId, this.config.model ?? '', undefined, taskStartIndex)
        // F33: say the id out loud. It is the only key that joins this run's
        // reward file to the mission ledger row that records what the run
        // actually achieved, and until now it was minted here and told to
        // nobody — so the reward and the verdict for the same wave lived in two
        // files with nothing in common. Emitted at START so a crashed task,
        // where the label matters most, still has a key.
        this.emit({ type: 'trajectory.task_started', taskId, model: this.config.model ?? '' })
        this.taskTestObservations = []
        this.taskCommandObservations = []
        this.taskGitBaseSha = this.readGitHead()
        this.taskBaselineDirty = await collectDirtyPaths(this.executor['cwd'])
      }
    } catch (e) {
      this.onTrajectoryError('startTask', e)
    }

    // Compact when context exceeds the configured warning threshold.
    // With flash attention, attention is ~O(n) not O(n²), so we can use
    // much more of the context window before compacting.
    const estimatedTokensPreTurn = this.estimateMessageTokens()
    const ctxLen = this.config.contextLength ?? 32768
    const compactThreshold = ctxLen * (this.config.contextManagement?.warningThreshold ?? 0.4)
    if (estimatedTokensPreTurn > compactThreshold) {
      console.log(`[compact] Pre-turn: ${Math.round(estimatedTokensPreTurn)} tokens > ${Math.round(compactThreshold)} threshold`)
      await this.compactNow('pre-turn', this.abortController?.signal)
    }

    // Projects mode: the project's own knowledge, not the code index — a
    // project folder has no code to rank, and the index would open a store
    // in it. The `else` binds the whole indexer try/catch below.
    if (this.project) {
      this.warmImages()
      await this.injectProjectRetrieval(text)
      await this.noteEmbedOutage()
    } else
    // Auto-inject CodeIndex results as system context — don't modify user message
    // (modifying user message leaks into memory recall display as "Prior: [Relevant code...]")
    try {
      const { ProjectIndexer } = await import('../index/indexer.js')
      const indexer = new ProjectIndexer(this.executor['cwd'])
      // Everything below runs inside try/finally: the close used to sit on the
      // success path only, so a throw from query() (no embedding server, a
      // locked store) leaked one open SQLite handle per user message -- and on
      // Windows an open project.db is what made every test's temp-dir rmSync
      // fail with EPERM.
      try {
      // Probe embed health so we can surface index degradation on context.status.
      // Non-blocking: a short deadline falls back to keyword-only retrieval.
      try {
        const { EmbedClient, warnEmbedUnavailable } = await import('../index/embedClient.js')
        const client = new EmbedClient()
        const emb = await client.embedWithDeadline(text)
        if (emb && emb.length) {
          this.indexDegraded = false
          this.lastQueryMode = process.env.LOCALCODE_HYBRID_SEARCH !== '0' ? 'hybrid' : 'vector'
        } else {
          this.indexDegraded = true
          this.lastQueryMode = 'keyword'
          // `embedWithDeadline` swallows the failure to keep the turn moving, so
          // this is the only place a silent degradation becomes audible to a
          // terminal user. context.status carries it too, but only a dashboard
          // reader sees that. Warns once per process.
          warnEmbedUnavailable(client.baseUrlUsed, 'no embedding returned within the deadline')
        }
      } catch (e) {
        this.indexDegraded = true
        this.lastQueryMode = 'keyword'
        const { warnEmbedUnavailable } = await import('../index/embedClient.js')
        warnEmbedUnavailable(process.env.LOCALCODE_EMBED_BASE_URL ?? 'http://localhost:11434',
          e instanceof Error ? e.message : String(e))
      }
      const results = await indexer.query({ query: text, topK: 5 })
      if (results.length > 0) {
        const context = indexer.formatResults(results)
        this.messages.splice(this.messages.length - 1, 0, {
          role: 'system',
          content: [{ type: 'text', text: `[Project code context]\n${context}` }],
        })
        console.log(`[index] Injected ${results.length} relevant chunks as system context`)
      }
      // Repo map default-on (opt out with LOCALCODE_REPO_MAP=0): top symbols by
      // import-graph PageRank, capped so it can't dominate the context budget.
      // First user turn ONLY — re-injecting every turn wasted ~2k tokens/turn
      // (2026-07-16 audit). The user message is already pushed, so count === 1.
      const isFirstUserTurn = this.messages.filter(m => m.role === 'user').length === 1
      if (isFirstUserTurn && process.env.LOCALCODE_REPO_MAP !== '0') {
        const { capRepoMap } = await import('../index/indexer.js')
        const repoMap = capRepoMap(indexer.buildRepoMap([], 20), 2000)
        if (repoMap) {
          this.messages.splice(this.messages.length - 1, 0, {
            role: 'system',
            content: [{ type: 'text', text: repoMap }],
          })
          console.log('[index] Injected capped repo map as system context')
        }
      }
      } finally {
        indexer.close()
      }
    } catch {
      // Index not available — proceed without it
    }
    if (!this.project) await this.noteEmbedOutage()

    // GSD: Inject project state as system context — don't modify user message
    try {
      const fs = require('fs')
      const path = require('path')
      const statePath = path.join(this.executor['cwd'], '.cynco-state.md')
      if (fs.existsSync(statePath)) {
        const stateContent = fs.readFileSync(statePath, 'utf-8')
        if (stateContent.trim()) {
          this.messages.splice(this.messages.length - 1, 0, {
            role: 'system',
            content: [{ type: 'text', text: `[Prior session state]\n${stateContent}` }],
          })
          console.log(`[state] Injected .cynco-state.md as system context (${stateContent.length} chars)`)
        }
      }
    } catch {}

    // Determine active tool set. Core-by-default: only tools in the loaded set
    // are offered, unless LOCALCODE_ALL_TOOLS bypasses gating. Extended tools
    // enter the loaded set via load_tools / run_skill / S5 surfacing. Workflow
    // and caller-pin filters below intersect down from here.
    let activeTools = isAllToolsEnabled()
      ? ALL_TOOLS
      : ALL_TOOLS.filter(t => this.loadedTools.has(t.name))
    if (this.workflowEngine.isActive) {
      const allowed = this.workflowEngine.getAllowedTools()
      if (allowed) {
        activeTools = ALL_TOOLS.filter(t => allowed.includes(t.name))
      }
    }
    // Caller-pinned tool set (one-shot mission runs) on top of any workflow restriction
    if (this.allowedTools) {
      const pinned = new Set(this.allowedTools)
      activeTools = activeTools.filter(t => pinned.has(t.name))
    }
    // Projects mode: the project tool set, whatever the coding layers chose,
    // with the project descriptions (no tool may name one the chat lacks).
    if (this.project) activeTools = projectTools(ALL_TOOLS)

    // Build tool definitions in the format callModel expects (inputJSONSchema)
    let toolDefs = toToolDefs(activeTools)
    const toolNames = activeTools.map(t => `- ${t.name}: ${t.description}`).join('\n')

    // LOCALCODE_HOUSE_CONDUCT (opt-in): the house-conduct section after the role
    // in both prompts. Read from the environment, which does not change while
    // the engine runs, so the prefix stays byte-identical across turns.
    const houseConduct = isHouseConductEnabled()
    const promptParts = withProfileAppend(this.project
      ? assembleProjectPrompt({ name: this.project.name, description: this.project.description, instructions: this.project.instructions, toolNames, cwd: this.executor['cwd'], houseConduct })
      : assembleBasePrompt(toolNames, this.executor['cwd'], { houseConduct }), this.config.systemPromptAppend)

    // Generative UI: the RENDER_UI section rides only on turns where the tool
    // is offered — every project chat, a coding session once it is loaded —
    // the same condition that already rewrites the tool list (design A15).
    if (activeTools.some(t => t.name === 'RenderUI')) {
      promptParts.push('')
      promptParts.push(genuiPromptSection(this.project ? 'project' : 'session'))
    }
    // A project-chat message that asks to SEE options, designs, a comparison
    // or a table gets a surface: its model calls go out with tool_choice
    // 'required' until one draws. The prompt alone let Qwen answer such a
    // request in markdown (F171). Per message, never in the system prompt.
    this.setUiForce(text, activeTools.some(t => t.name === 'RenderUI'))

    // Tell the model which extended tools it can pull in on demand. Static
    // (same every turn) so it stays within the append-only prompt prefix; only
    // shown when gating is active (LOCALCODE_ALL_TOOLS loads everything up
    // front, so there is nothing left to load). Never in a project chat: its
    // tool set is fixed.
    // Not under a caller pin either: the pin filters load_tools out and blocks a call to it, so the block would
    // only invite a call that cannot work (2026-10-28: a pinned run spent turns hunting for load_tools).
    if (!this.project && !isAllToolsEnabled() && !this.allowedTools) {
      const loadable = getExtendedTools().filter(t => !this.loadedTools.has(t.name))
      if (loadable.length > 0) {
        promptParts.push('')
        promptParts.push(
          'Loadable on demand — call load_tools with any of these names to use them:\n' +
          loadable.map(t => `- ${t.name}: ${t.description}`).join('\n'),
        )
      }
    }

    // Skill catalogue (one line per skill). Session-static — skills are
    // discovered once per session — so this stays inside the append-only prompt
    // prefix. run_skill loads a skill's body + surfaces its tools on demand.
    // Not in a project chat: run_skill is not in its tool set, and the block
    // tells the model to call it.
    // Under a caller pin only when run_skill is pinned: otherwise the block names a tool the run cannot call.
    const skillIndexBlock = this.project || (this.allowedTools && !this.allowedTools.includes('run_skill'))
      ? '' : formatSkillIndexBlock(getSkillIndex())
    if (skillIndexBlock) {
      promptParts.push('')
      promptParts.push(skillIndexBlock)
    }

    // Inject saved learnings from previous sessions (global LearningStore).
    // TODO(P5 follow-up): repoint /learnings review command at LearningStore.
    try {
      const { LearningStore, defaultLearningsDbPath } = await import('../memory/learningStore.js')
      const fs = await import('fs')
      const dbPath = process.env.LOCALCODE_LEARNINGS_DB ?? defaultLearningsDbPath()
      if (fs.existsSync(dbPath)) {
        const store = new LearningStore(dbPath)
        const recent = store.allIncludingInvalidated().filter(l => l.invalidatedAt === null).slice(-20)
        store.close()
        if (recent.length > 0) {
          const learningLines = recent.map(l =>
            `- [${l.type}] ${l.content}${l.context ? ` (${l.context})` : ''}`
          ).join('\n')
          promptParts.push('')
          promptParts.push(LEARNINGS_HEADER + learningLines)
        }
      }
    } catch {}

    // First-message project audit: if no memory exists, scan the project.
    // Code-shaped (FIRST_TIME/FRESH name a codebase) — not in a project chat.
    if (!this.project && this.messages.length === 1) {
      try {
        const crypto = await import('crypto')
        const os = await import('os')
        const path = await import('path')
        const fs = await import('fs')
        const cwd = this.executor['cwd'] ?? process.cwd()
        const projectHash = crypto.createHash('md5').update(cwd).digest('hex').slice(0, 8)
        const continuityDir = path.join(cyncoHome(), 'continuity', projectHash)
        const hasLedger = fs.existsSync(path.join(continuityDir, 'ledger.json'))
        const hasLearnings = fs.existsSync(path.join(continuityDir, 'learnings.json'))
        const hasFiles = fs.existsSync(cwd) && fs.readdirSync(cwd).filter(
          (f: string) => !f.startsWith('.') && !f.startsWith('node_modules')
        ).length > 0

        if (!hasLedger && !hasLearnings && hasFiles) {
          // Project exists but no memory — do an audit
          promptParts.push('')
          promptParts.push(FIRST_TIME_PROJECT)
        } else if (!hasLedger && !hasLearnings && !hasFiles) {
          // Empty project directory — fresh start
          promptParts.push('')
          promptParts.push(FRESH_PROJECT)
        }
      } catch {}
    }

    // S4: Load system.md template extension. Not in a project chat: the
    // project's own instructions are its custom instructions.
    if (!this.project) {
      try {
        const templates = new TemplateLoader(this.executor['cwd'])
        const systemExt = templates.loadSystemExtension()
        if (systemExt) {
          promptParts.push('')
          promptParts.push('## User Custom Instructions\n' + systemExt)
        }
      } catch {}
    }

    // Autopoietic strategy injection — the population-evolved behavioral directive
    const activeStrategy = this.governance.getActiveStrategy()
    if (activeStrategy) {
      promptParts.push('')
      promptParts.push('## Strategy\n' + activeStrategy)
    }

    // Governance signal injection: tell the model it's stuck
    const stuckCount = this.governance.getStuckCount()
    if (stuckCount >= 3) {
      const signal = stuckCount >= 5
        ? `## Governance Signal — CRITICAL\n\n` +
          `CRITICAL: You have been stuck for ${stuckCount} turns. Your tools have been restricted.\n\n` +
          `You MUST change your approach NOW. Do something completely different from your last 5 actions.\n` +
          `- If you have been reading files, STOP reading and start editing or writing\n` +
          `- If editing has been failing, try a completely different file or strategy\n` +
          `- Summarize what you know and what specific problem is blocking you`
        : `## Governance Signal\n\n` +
          `WARNING: You have been repeating similar actions for ${stuckCount} turns without progress.\n\n` +
          `REQUIRED: Change your approach immediately.\n` +
          `- If reading files: stop reading and start writing or editing\n` +
          `- If editing fails: try a different file or approach\n` +
          `- If searching: stop searching and act on what you already know\n` +
          `- Summarize what you know and what specific problem is blocking you`
      promptParts.push('')
      promptParts.push(signal)
      console.log(`[vsm] Injected ${stuckCount >= 5 ? 'CRITICAL' : 'WARNING'} governance signal (stuck ${stuckCount} turns)`)
    }

    // Active contract context: remind the model of its current obligations
    if (globalContract.isActive()) {
      promptParts.push('')
      promptParts.push('## Active Contract\n' + globalContract.getStatus())
    }

    // Prepend workflow instructions when a workflow is active
    if (this.workflowEngine.isActive) {
      const override = this.workflowEngine.getSystemPromptOverride()
      if (override) {
        promptParts.unshift(override, '')
      }
    }

    const systemPrompt = asSystemPrompt(promptParts)

    // Thinking config: adaptive. Thinking stays on and the server's launch
    // budget bounds it; a stuck turn is capped in callModel (F270).
    const thinkingConfig: ThinkingConfig = { type: 'adaptive' }

    const deps: CallModelDeps = {
      getProvider: () => this.provider,
      loadConfig: () => this.config,
    }

    // S5 decision before model loop
    if (this.s5) {
      try {
        const estimatedTokens = this.estimateMessageTokens()
        const ctxLength = this.config.contextLength ?? 32768
        const govReport = this.governance.getReport()
        const pm = this.governance.getPerformanceMetrics?.()

        // Evaluate previous S5 decision outcome. Feeds rule weight tuning AND
        // backfills the decision journal with a per-decision label — the thing the
        // S5 corpus is missing. Swallowing a failure here would silently stop the
        // corpus growing, so it is logged.
        try {
          const outcomeResult = this.s5.evaluateLastDecision(govReport as any)
          if (outcomeResult) {
            console.log(`[s5] Outcome: ${outcomeResult.outcome} for rules [${outcomeResult.ruleIds.join(',')}]`)
          }
        } catch (e) {
          console.log(`[s5] evaluateLastDecision failed: ${e instanceof Error ? e.message : String(e)}`)
        }

        const decision = await this.s5.makeDecision({
          userMessage: text.slice(0, 200),
          activeWorkflow: this.workflowEngine.state?.workflow.name ?? null,
          currentPhase: this.workflowEngine.currentPhase?.name ?? null,
          contextUsagePercent: estimatedTokens / ctxLength,
          // activeToolNames: rules that restrict tools (C7) must pick from
          // what THIS run actually has — not a hardcoded coding-tool list.
          governance: { ...(govReport as any), activeToolNames: toolDefs.map(t => t.name) },
          recentToolResults: this.getRecentToolResults(),
          availableModels: [this.config.model ?? 'unknown'],
          turnCount: this.messages.filter(m => m.role === 'user').length,
          varietyBalance: (govReport as any).varietyBalance ?? 'balanced',
          varietyRatio: (govReport as any).varietyRatio ?? 1.0,
          homeostatStable: this.governance.isStable?.() ?? true,
          homeostatConsecutiveUnstable: (govReport as any).consecutiveUnstable ?? 0,
          driftDetected: pm?.isDriftDetected?.() ?? false,
          driftDirection: pm?.isDriftDetected?.() ? 'degrading' : null,
          performanceHealth: toPerformanceHealth(pm?.getHealthStatus?.() ?? 'green'),
          productivityRatio: S5_PRODUCTIVITY_HELD,
          recommendedToolMode: this.governance.getRecommendedToolMode?.() ?? null,
          heterarchyAuthority: (() => {
            const cmd = this.governance.getLastCommander?.()
            if (!cmd) return null
            const lower = cmd.toLowerCase()
            if (lower === 's3' || lower === 's4' || lower === 's5') return lower as 's3' | 's4' | 's5'
            return null
          })(),
          demotedTools: this.executor.getToolScorer?.()?.getDemotedTools() ?? [],
          promptDifficulty: this.difficultyClassifier.getLevel(),
          // P4.5 Phase 3: STATE for proactive surfacing. Only classify when the
          // flag is on — off → taskClass null → P1 never fires → byte-identical.
          taskClass: isProactiveToolsEnabled() ? classifyTaskClass(text) : null,
          loadedTools: this.loadedTools.names(),
          sessionId: this.sessionId,
        })

        // Earned-authority cap: when LOCALCODE_S5_ENFORCE=false, S5 decisions
        // are computed and emitted (the outcome ledger needs them) but never
        // applied. See docs/cynco-failure-log.md F7.
        const s5Enforce = isS5EnforcementEnabled()
        // Phase 4: per-rule earned authority. An `advisory` decision (a rule
        // behind it is not PREDICTIVE in the verdict file) is never applied,
        // whatever the global switch says; `legacy` (no verdict file) leaves
        // the global switch in sole charge, exactly as before.
        const authority = decision.authority ?? this.ruleAuthority.authorityOf(decision.ruleIds ?? [])
        const enforced = isEnforced(s5Enforce, authority)
        const capWhy = s5Enforce ? 'advisory — rule authority not earned' : 'capped at recommend'

        // Emit S5 decision to dashboard (ruleIds/enforced feed the mission
        // outcome ledger — step 2 needs per-rule attribution)
        this.emit(s5DecisionEvent(decision, { enforced, authority }))
        console.log(`[s5] Decision: context=${decision.contextAction} tools=${decision.tools?.join(', ') ?? 'none'} (${decision.reasoning})`)

        // L3: APPLY S5 decisions — hard enforcement, not advisory
        if (decision.contextAction === 'compact' && !enforced) {
          console.log(`[s5] WOULD-ENFORCE (${capWhy}): compact context (${decision.reasoning})`)
        } else if (decision.contextAction === 'compact') {
          console.log(`[s5] Decision: compact context (${decision.reasoning})`)
          // Trigger compaction via the S5 decision path
          const ctxLen = this.config.contextLength ?? 32768
          const estTokens = await this.estimateContextTokens()
          if (this.compressor.shouldCompress(this.messages, estTokens, ctxLen)) {
            // Single compaction path: runCompaction via compactNow (write-before-compact).
            if (await this.compactNow('s5-decision', this.abortController?.signal)) {
              console.log(`[s5] Context compacted by S5 decision`)
            }
          }
        }

        // Hard tool filtering: S5 decides, engine enforces — for the iteration
        // the decision was made about. This is recorded rather than applied
        // here, because applying it means narrowing `toolDefs`, the array the
        // whole task runs on, and a pre-task reading has no standing over turns
        // that have not happened yet. See finding (j) in bridge/s5Restriction.ts.
        this.preLoopRestriction = null
        if (decision.tools && !enforced) {
          console.log(`[s5] WOULD-ENFORCE (${capWhy}): tool restriction to [${decision.tools.join(', ')}]`)
        } else if (decision.tools) {
          this.preLoopRestriction = { tools: decision.tools, reasoning: decision.reasoning }
        }

        // P4.5 Phase 3: proactive tool surfacing. Purely additive (append-only
        // load), never a restriction — so it is safe to apply even when S5
        // enforcement is capped; it can neither kill a mission nor drop a tool.
        // Gated only by the proactive flag (surfaceTools is only ever populated
        // when that flag is on). Takes effect from the next turn since this
        // turn's toolDefs are already built.
        if (isProactiveToolsEnabled() && decision.surfaceTools && decision.surfaceTools.length > 0) {
          const added = this.loadedTools.surface(decision.surfaceTools)
          if (added.length > 0) {
            console.log(`[s5] PROACTIVE SURFACE: pre-loaded [${added.join(', ')}] for next turn`)
          }
        }

        // Model switch enforcement
        if (decision.model && decision.model !== this.config.model && !enforced) {
          console.log(`[s5] WOULD-ENFORCE (${capWhy}): model switch to ${decision.model}`)
        } else if (decision.model && decision.model !== this.config.model) {
          const refused = this.updateModel(decision.model)
          { const line = modelDecisionLogLine(this, decision.model, refused); if (line) console.log(line) }
        }

        // Emit governance.recommendation for warning-tier rules
        const warningRuleIds = (decision.ruleIds ?? []).filter(id => id.startsWith('W'))
        if (warningRuleIds.length > 0) {
          const requestId = require('crypto').randomUUID()
          this.emit({
            type: 'governance.recommendation',
            requestId,
            severity: 'warning',
            signal: warningRuleIds[0],
            title: decision.reasoning.split('.')[0],
            description: decision.reasoning,
            action: {
              model: decision.model,
              tools: decision.tools,
              contextAction: decision.contextAction,
              revert: decision.revert,
              priority: decision.priority,
            },
            // Phase 4: an advisory recommendation must never apply itself —
            // no auto-apply timer, and the frame says why.
            autoApplyAfterMs: recommendationAutoApplyMs(authority, decision.revert),
            authority,
          } as any)
          console.log(`[s5] RECOMMEND: ${warningRuleIds.join(',')} — ${decision.reasoning.slice(0, 80)}`)
        }

        // decision.priority is logged and put on the recommendation frame; nothing acts on it.
        // Kept as data by the owner's decision of 2026-12-03 (decision sheet row 7,
        // docs/reviews/2026-11-30-unwired-code-decisions.md).
        console.log(`[s5] Priority: ${decision.priority} | ${decision.reasoning}`)
      } catch (err) {
        console.log(`[s5] Decision error: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    // ─── Proactive Scout Dispatch ──────────────────────────────────
    // The engine decides when to spawn scouts — don't wait for the model.
    // Local models never call SubAgent on their own. The orchestrator
    // analyzes the task and dispatches scouts to gather context BEFORE
    // the main model runs, then injects their findings as system context.
    try {
      const scoutResults = await this.proactiveScoutDispatch(text)
      if (scoutResults.length > 0) {
        const scoutContext = scoutResults
          .map(r => `[Scout ${r.agentId} — ${r.output.slice(0, 1500)}]`)
          .join('\n\n')
        this.messages.splice(this.messages.length - 1, 0, {
          role: 'system',
          content: [{ type: 'text', text: `[Scout research results]\n${scoutContext}` }],
        })
        console.log(`[scouts] Injected ${scoutResults.length} scout results as context`)
      }
    } catch (e) {
      console.log(`[scouts] Proactive dispatch failed: ${e}`)
    }

    // ─── Best-of-N Orchestration ─────────────────────────────────
    // If enabled and tests detected: run N candidates in git worktrees,
    // pick the one with the highest test pass rate.
    let bestOfNRan = false
    try {
      const bonEnabled = (process.env.LOCALCODE_BEST_OF_N ?? 'false').toLowerCase() === 'true'
      const bonCount = parseInt(process.env.LOCALCODE_BEST_OF_N_COUNT ?? '2', 10)
      const bonTurnCap = parseInt(process.env.LOCALCODE_BEST_OF_N_TURN_CAP ?? '15', 10)
      const bonTemp = parseFloat(process.env.LOCALCODE_BEST_OF_N_TEMP ?? '0.8')

      if (bonEnabled) {
        const testInfo = detectTests(this.executor['cwd'])

        if (testInfo.available) {
          const mainCwd = this.executor['cwd']

          this.emit({ type: 'bestOfN.start', payload: { count: bonCount, framework: testInfo.framework, command: testInfo.command } } as any)
          console.log(`[bestOfN] Running ${bonCount} candidates — ${testInfo.framework} (${testInfo.command})`)

          // Save state for reset between candidates
          const savedMessages = JSON.parse(JSON.stringify(this.messages))
          const savedTemp = this.config.temperature
          const originalEmit = this.emit

          // Mute each candidate's model text and its session_fidelity frame
          // (F158) — see candidateEmit.
          this.emit = candidateEmit(originalEmit)
          this.inBestOfN = true

          const candidates: any[] = []
          // F242: in a contained run the candidates' worktrees live in the sandbox's scratch folder,
          // which a low child may write; undefined is the OS temp folder, as before.
          const wtManager = new WorktreeManager(mainCwd, { tmpRoot: runContainment()?.sandbox.scratch })
          // Set when a candidate's tests could not be run in this run: no candidate is then applied,
          // because an untested candidate would win on a score that measured nothing.
          let bonRefusal: string | null = null
          // Stop reaches a best-of-N turn (wave 19, check C4-5): the turn's signal ends a candidate's
          // test run with its tree, no later candidate starts, and no winner is applied after it.
          const turnSignal = this.abortController?.signal

          try {
            for (let i = 0; i < bonCount; i++) {
              if (turnSignal?.aborted) break
              // Reset conversation to pre-candidate state
              this.messages = JSON.parse(JSON.stringify(savedMessages))
              this.config.temperature = bonTemp

              // Create worktree for this candidate
              const wtPath = await wtManager.create()
              this.executor.setCwd(wtPath)

              // Emit progress
              originalEmit({
                type: 'stream.token',
                text: `\n**Best-of-N: sampling candidate ${i + 1}/${bonCount}...**\n`,
                messageId: '',
              } as any)

              console.log(`[bestOfN] Candidate ${i + 1}/${bonCount} in ${wtPath}`)

              try {
                await this.runModelLoop(systemPrompt, thinkingConfig, toolDefs, deps, bonTurnCap, { candidate: true })
              } catch (e) {
                console.log(`[bestOfN] Candidate ${i + 1} loop error: ${e}`)
              }
              if (turnSignal?.aborted) break

              // Extract patch and run tests
              const patch = extractPatch(wtPath, `candidate ${i + 1}`)
              const testResult = await runTests(wtPath, testInfo, undefined, turnSignal)
              if (turnSignal?.aborted) break
              if (testResult.refused) {
                bonRefusal = testResult.refused
                console.log('[bestOfN] tests not run: ' + bonRefusal)
                break
              }
              const passRate = testResult.total > 0 ? testResult.passed / testResult.total : 0

              candidates.push({
                index: i,
                worktreePath: wtPath,
                patch,
                testsPassed: testResult.passed,
                testsTotal: testResult.total,
                passRate,
                stuckTurns: 0,
                totalTurns: bonTurnCap,
              })

              console.log(`[bestOfN] Candidate ${i + 1}: ${testResult.passed}/${testResult.total} tests (${(passRate * 100).toFixed(0)}%)`)

              originalEmit({
                type: 'bestOfN.candidate' as any,
                index: i,
                passed: testResult.passed,
                total: testResult.total,
                passRate,
              } as any)
              // The candidate is done with its worktree (its patch is text now): it goes before the
              // next candidate starts, not only in the finally (wave 15c; round one's P4(3)). The
              // finally still removes whatever is left after a throw or a refusal (F162).
              wtManager.cleanup(wtPath)
            }

            // Restore state
            this.emit = originalEmit
            this.config.temperature = savedTemp
            this.executor.setCwd(mainCwd)
            this.messages = JSON.parse(JSON.stringify(savedMessages))

            // Select winner
            const winner = selectWinner(candidates)

            if (turnSignal?.aborted) {
              console.log('[bestOfN] stopped with the turn; no candidate is applied')
              this.emit({ type: 'stream.token', text: '\n**Best-of-N:** stopped, so no candidate was applied.\n', messageId: '' } as any)
            } else if (!bonRefusal && winner && winner.patch) {
              // Why a winner was not applied is said on the page (check B4-4): every refusal used to
              // read 'failed to apply cleanly', a link on its way included.
              let notApplied = ''
              const applied = applyPatch(mainCwd, winner.patch, why => { notApplied = why })
              const msg = applied
                ? `\n**Best-of-N result:** Candidate ${winner.index + 1} selected — ${winner.testsPassed}/${winner.testsTotal} tests passing (${(winner.passRate * 100).toFixed(0)}%). Patch applied.\n`
                : `\n**Best-of-N result:** Candidate ${winner.index + 1} won (${winner.testsPassed}/${winner.testsTotal} tests) but its patch was not applied: ${notApplied || 'git did not apply it'}. Running single-pass fallback.\n`
              if (!applied) console.log(`[bestOfN] the winner's patch was not applied: ${notApplied}`)

              this.emit({ type: 'stream.token', text: msg, messageId: '' } as any)
              this.emit({ type: 'bestOfN.selected' as any, winner: winner.index, passRate: winner.passRate, applied } as any)
              this.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' } as any)

              console.log(`[bestOfN] Winner: candidate ${winner.index + 1} (${(winner.passRate * 100).toFixed(0)}%), applied=${applied}`)

              if (applied) {
                bestOfNRan = true
              }
              // If patch didn't apply, fall through to normal single-pass below
            } else if (bonRefusal) {
              this.emit({ type: 'stream.token', text: '\n**Best-of-N:** the candidates\' tests could not be run, so no candidate was applied. Running single-pass fallback.\n', messageId: '' } as any)
            } else {
              this.emit({ type: 'stream.token', text: '\n**Best-of-N:** No candidate produced a valid patch. Running single-pass fallback.\n', messageId: '' } as any)
            }
          } finally {
            // Restore state first (hygiene: a throwing cleanup cannot leave emit muted), then ALWAYS remove the worktrees
            this.emit = originalEmit
            this.inBestOfN = false
            // A candidate's RenderUI frames were muted, so any surface it left
            // pending never reached the page; closing it under the real emit
            // would draw a withdrawn box out of nothing.
            this.pendingUiSurfaces.clear()
            this.config.temperature = savedTemp
            this.executor.setCwd(mainCwd)
            wtManager.cleanupAll()
          }
        } else {
          console.log('[bestOfN] Enabled but no test framework detected — skipping')
        }
      }
    } catch (e) {
      console.log(`[bestOfN] Orchestration failed, falling back to single-pass: ${e}`)
    }

    // F158: best-of-N candidates run runModelLoop under candidateEmit, which
    // mutes their governance.session_fidelity frames — but each candidate's
    // natural end still set the flag. Reset it: only the frame for the run
    // that follows (or the post-loop emit below, when best-of-N applied a
    // winner) reaches the driver, so exactly one frame per user message.
    this.sessionFidelityEmitted = false
    // Normal single-pass if best-of-N didn't run (or failed)
    if (!bestOfNRan) {
      try {
        await this.runModelLoop(systemPrompt, thinkingConfig, toolDefs, deps)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error(`[loop] ERROR: ${msg}`)
        this.taskEndedInEngineError = true
        // A cut stream says so in a field of its own (F235): the mission driver
        // re-prompts once after a stall and must never do so after a crash.
        const stall = stallOf(err)
        this.emit(stall ? { type: 'session.error', error: msg, stall } : { type: 'session.error', error: msg })
      }
    }
    // An aborted loop returns at its signal check without a terminal frame.
    // Every client — the TUI's Esc, the dashboard's Stop, a phone — closes the
    // turn on message.complete, so say that this one ended, and how.
    // (Not when best-of-N already closed the turn with its winner's frame.)
    if (this.abortController?.signal.aborted && !bestOfNRan) {
      this.emit({ type: 'message.complete', messageId: '', stopReason: 'aborted' })
    }
    // F158: every exit path gets the session-level fidelity + IdentityGuard
    // frame, not only the natural turn end — the mission driver reads the
    // ledger's `identityGuard` / `regulatorFidelity` from it, and a mission that
    // hit its wall clock (abort), its iteration cap, a halt or an engine error
    // is exactly the one whose reading matters.
    if (!this.sessionFidelityEmitted) this.emitSessionFidelity()

    // ─── Session End: Autopoietic evaluation + cleanup ──────────
    try {
        const pop = this.governance.getPopulation()
        const sh = this.governance.getSessionHomeostat()
        const verifier = this.governance.getAutopoiesisVerifier()

        if (pop && sh) {
          // If S4 never ran during the session, run one final reflection now.
          // This catches short sessions where the model finishes before turn X.
          const reflector = this.governance.getReflector()

          // Build session context so the reflector knows what actually happened
          const userTask = this.messages.find(m => m.role === 'user')?.content
            .filter((b: any) => b.type === 'text').map((b: any) => b.text).join('').slice(0, 200) ?? ''
          const uniqueTools = [...new Set(this.toolHistory)]
          const iterationCount = this.toolHistory.length
          reflector.setSessionContext([
            `Task: ${userTask}`,
            `Tools used (${iterationCount} calls): ${uniqueTools.join(', ')}`,
            `Messages exchanged: ${this.messages.length}`,
          ].join('\n'))

          if (reflector.getHistory().length === 0) {
            try {
              const finalText = await this.sideQuery(reflector.getReflectionPrompt())
              const scores = reflector.parseResponse(finalText)
              const composite = reflector.recordScores(scores)
              console.log(`[vsm] Final S4 reflection: progress=${scores.progress} composite=${composite.toFixed(1)}`)
              // Feed into homeostat so viability check includes self-assessment
              sh.update({
                tool_error_rate: 0,
                context_utilization: 0,
                stuck_turns: 0,
                token_efficiency: 1.0,
                reflection_frequency: reflector.getFrequency(),
                s4_composite: composite,
              })
            } catch (e) {
              console.log(`[vsm] Final reflection failed: ${e}`)
            }
          }

          // S4 composite override: if the model says it failed, it failed.
          // The per-turn viability ratio can't see s4_composite (it's only set
          // when S4 fires), so a bad self-assessment gets diluted by clean turns.
          // The final S4 score is the ground truth for task outcome.
          const lastComposite = reflector.getHistory().at(-1) ?? 10
          const s4Bound = this.governance.getRegistry().get('s4_composite')
          const s4Breached = s4Bound ? lastComposite < s4Bound.bounds[0] : false
          let outcome = sh.getSessionOutcome()
          if (s4Breached && outcome === 'viable') {
            outcome = 'non-viable'
            console.log(`[vsm] S4 override: composite=${lastComposite.toFixed(1)} < bound=${s4Bound!.bounds[0]} → non-viable`)
          }

          const guardResult = this.evaluateIdentityGuard()

          const finalOutcome = guardResult.passed ? outcome : 'non-viable'

          // Find which config was selected (most recently used)
          const configs = Array.from({ length: pop.size() }, (_, i) => pop.getConfig(i))
          const selected = configs.reduce((a, b) => a.lastUsed > b.lastUsed ? a : b)

          // Record outcome in strategy memory (structured relational graph)
          const stratMem = this.governance.getStrategyMemory()
          stratMem.recordOutcome({
            strategy: selected.strategy ?? '',
            configIndex: selected.index,
            outcome: finalOutcome as 'viable' | 'marginal' | 'non-viable',
            viabilityRatio: sh.getViabilityRatio(),
            perturbations: sh.getPerturbationCount(),
            toolsUsed: [...new Set(this.toolHistory)],
            timestamp: Date.now(),
          })

          if (finalOutcome === 'viable') {
            pop.markViable(selected.index)
          } else if (finalOutcome === 'marginal') {
            pop.markMarginal(selected.index)
          } else {
            // NON-VIABLE: the system writes its own new strategy from its own reflection
            // informed by the FULL HISTORY of what worked and what didn't.
            const reflector = this.governance.getReflector()
            const reflectionHistory = reflector.getHistory()
            const lastSignal = reflector.getLastSignal()
            const viabilityRatio = sh.getViabilityRatio()
            const perturbCount = sh.getPerturbationCount()
            const memoryContext = stratMem.getSummaryForReflection()

            try {
              const reflectionPrompt = [
                `You are a governance system reflecting on a failed coding session.`,
                `The session used this strategy: "${selected.strategy}"`,
                `Results: viability ratio ${(viabilityRatio * 100).toFixed(0)}%, ${perturbCount} mid-session perturbations, final signal: ${lastSignal}`,
                reflectionHistory.length > 0 ? `Self-report scores over session: ${reflectionHistory.map(s => s.toFixed(1)).join(', ')}` : '',
                `Tools used: ${[...new Set(this.toolHistory)].join(', ')}`,
                memoryContext ? `\n${memoryContext}` : '',
                ``,
                `Write a NEW strategy (2-3 sentences) that fixes what went wrong. Use the strategy history to inform what works. Be specific. Do not repeat the failed strategy.`,
              ].filter(Boolean).join('\n')
              const newStrategy = (await this.sideQuery(reflectionPrompt)).trim().slice(0, 500)
              if (newStrategy.length > 20) {
                selected.strategy = newStrategy
                console.log(`[vsm] Autopoietic strategy rewrite: "${newStrategy.slice(0, 80)}..."`)
              }
            } catch (e) {
              console.log(`[vsm] Strategy self-write failed, falling back to crossover: ${e}`)
            }

            pop.markNonViable(selected.index)
          }

          const registry = this.governance.getRegistry()
          registry.evolveBounds(sh.getMeasurements())

          // Persist everything — population configs, strategy memory graph
          const os = require('os')
          const path = require('path')
          const popDir = path.join(cyncoHome(), 'population')
          pop.save()
          stratMem.save(popDir)

          const assessment = verifier.assess({
            populationExists: true,
            registryEvolvable: true,
            identityGuardActive: guardResult.passed,
          })

          // Persist the outcome, don't just log it.
          //
          // Until this line existed, `recordSessionOutcome` was reachable only
          // from process exit (engine/main.ts shutdown and handoff). A
          // server-mode engine serves mission after mission and never exits, so
          // the `sessions` table sat frozen at 14 rows from a previous era while
          // `measurements` grew past 76,000 — the dashboard's session list
          // (GovernanceDB.getRecentSessions via /api/sessions) showed none of the
          // user's actual work, and engine/s5/exportTrainingData.ts, which maps
          // sessionId -> outcome from this same table, could not label a single
          // headless mission's decisions.
          //
          // finalOutcome is what the guard and the S4 override actually
          // concluded; it is passed through rather than reduced, because a row
          // that always says 'viable' is worse than no row at all.
          this.governance.recordSessionOutcome(
            finalOutcome as 'viable' | 'marginal' | 'non-viable',
            selected.strategy ?? '',
            selected.index,
            this.modifiedFileCount(),
          )

          console.log(`[vsm] Session end: outcome=${finalOutcome}, autopoietic=${assessment.isAutopoietic}, config=${selected.index}`)
        }
      } catch (e) {
        console.log(`[vsm] Session-end evaluation error: ${e}`)
      }

    // Persist tool trust scores so demotion signal survives across sessions
    this.toolScorer.save(this.toolScorerPath)

    // Session end: persist the session-feedback ultrastable instance's retained
    // table (vsm/retainedConfigStore.ts). Beside the tool scores rather than
    // inside the population block above: that block runs only when a population
    // exists on disk, and the retained memory must not depend on one.
    try {
      this.governance.saveRetained(this.sessionId || null)
    } catch (e) {
      console.error('[retained] session-feedback export failed: ' + (e as Error).message)
    }

    this.processing = false
    this.endTurnActivity()
    this.abortController = null
  }

  /** The one `governance.session_fidelity` emit site (F158): marks the frame
   *  sent so runUserMessage does not send a second one. */
  private emitSessionFidelity(): void {
    this.sessionFidelityEmitted = true
    this.emit({
      type: 'governance.session_fidelity',
      fidelity: this.governance.getSessionFidelity(),
      identityGuard: this.evaluateIdentityGuard(),
    })
  }

  /**
   * The IdentityGuard's session record, from the session-long counters.
   * `toolErrors` used to be `length - filter(() => true).length` — 0 by
   * construction — and `toolSuccesses` read the 50-entry toolHistory window,
   * so the guard's POSIWID check never saw an error and never more than 50
   * calls. Evaluated at every user-message end (onto session_fidelity, for
   * the ledger) and once more at session end (for the outcome).
   */
  private evaluateIdentityGuard(): GuardResult {
    // The four constants below (governanceSignalsInjected, killSwitchTriggered, parametersModified,
    // metaBoundsWidened) are kept as constants by the owner's decision of 2026-12-03: the verdict
    // is part of campaign grading (decision sheet row 12, docs/reviews/2026-11-30-unwired-code-decisions.md).
    return this.governance.getIdentityGuard().evaluate({
      toolsUsed: [...new Set(this.toolHistory)],
      toolErrors: this.toolErrorsTotal,
      toolSuccesses: this.toolCallsTotal - this.toolErrorsTotal,
      userMessagesHandled: this.messages.filter(m => m.role === 'user').length,
      governanceSignalsInjected: 0,
      killSwitchTriggered: false,
      parametersModified: [],
      metaBoundsWidened: false,
    })
  }

  private accountToolClass(toolName: string, toolInput: any, isError: boolean): void {
    if (isError) this.toolErrorsTotal++
    const cls = classifyCall(toolName, toolInput, isError)
    this.toolClassCounts.set(cls, (this.toolClassCounts.get(cls) ?? 0) + 1)
  }

  /**
   * POSIWID, live: the session's stated purpose model against what its tool
   * calls have actually been (constraintChecks.checkToolClassAlignment).
   * Emitted as data on every status frame; the transition INTO `Contradicted`
   * raises one `warn` alert. Nothing branches on it — the ledger is where it
   * earns, or fails to earn, authority.
   */
  private posiwidLive(): { divergence: number; verdict: string; dominantStated: string; dominantObserved: string; support: number } | null {
    if (this.toolClassCounts.size === 0) return null
    try {
      const report = this.governance.getConstraintChecks().checkToolClassAlignment(this.toolClassCounts)
      if (report.verdict === 'Contradicted' && this.lastPosiwidVerdict !== 'Contradicted') {
        this.emit({
          type: 'governance.alert', severity: 'warn', source: 'posiwid',
          message: `[posiwid] Contradicted: this session mostly does "${report.dominantObserved}" (${report.support} calls) — a class its purpose model gives no weight`,
        })
      }
      this.lastPosiwidVerdict = report.verdict
      return { divergence: report.divergence, verdict: report.verdict, dominantStated: report.dominantStated, dominantObserved: report.dominantObserved, support: report.support }
    } catch (e) {
      console.log(`[vsm] posiwid live reading failed: ${e}`)
      return null
    }
  }

  buildHandoff(): Handoff {
    // Extract first user message as the goal
    const firstUser = this.messages.find(m => m.role === 'user')
    const goal = firstUser?.content
      ?.filter((b: any) => b.type === 'text')
      .map((b: any) => b.text)
      .join('')
      .slice(0, 200) || 'Unknown task'

    // Extract last assistant message as current state
    const lastAssistant = [...this.messages].reverse().find(m => m.role === 'assistant')
    const now = lastAssistant?.content
      ?.filter((b: any) => b.type === 'text')
      .map((b: any) => b.text)
      .join('')
      .slice(0, 200) || ''

    // Unique tools used
    const uniqueTools = [...new Set(this.toolHistory)]
    const what_was_done = uniqueTools.length > 0
      ? [`Used tools: ${uniqueTools.join(', ')}`]
      : ['No tools used']

    // Files modified — extract from Write/Edit/MultiEdit tool_use blocks
    const files_modified: string[] = []
    for (const msg of this.messages) {
      for (const block of msg.content) {
        if ((block as any).type === 'tool_use' && ['Write', 'Edit', 'MultiEdit'].includes((block as any).name)) {
          const path = (block as any).input?.file_path || (block as any).input?.path
          if (path && !files_modified.includes(path)) {
            files_modified.push(path)
          }
        }
      }
    }

    // Determine status from governance
    const govReport = this.governance.getReport()
    const status = govReport.stuckTurns >= 5 ? 'blocked'
      : this.messages.length <= 2 ? 'abandoned'
      : 'in_progress'

    return {
      goal, now, status, model: this.config.model, what_was_done, files_modified,
      // P4.3/4(e): persisted in the interactive handoff (main.ts session.end).
      // The vibe surface does not persist it here — vibe fidelity coverage comes
      // from the governance.session_fidelity event emitted at conversation end.
      regulator_fidelity: this.governance.getSessionFidelity(),
    }
  }

  /**
   * Rough token estimate (chars/4) of the message history from `fromIndex` on.
   *
   * The slice exists for the context floor: the server has measured the prompt
   * up to some message count, and only the messages after it need guessing.
   * See contextFloor.ts and finding (r).
   */
  private estimateMessageTokens(fromIndex = 0): number {
    return this.messages.slice(fromIndex).reduce((sum, m) =>
      sum + pictureTokens(m.content) + m.content.reduce((s, b: any) => s + (b.type === 'image' ? 0 : (b.text?.length ?? JSON.stringify(b).length) / 4), 0), 0)
  }

  /**
   * Compress older messages into a structured summary via a side query.
   * Keeps the most recent pairs so a pending tool_use message survives.
   * Returns true only if the message list was actually compacted.
   */
  // `signal`: the Stop of what asked for the compaction. A turn passes its own controller's (wave 15c:
  // a Stop during an in-turn compaction waited for the side query, which had no signal), and
  // `compactOnRequest` its compaction's.
  private async compactNow(label: string, signal?: AbortSignal): Promise<boolean> {
    if (this.messages.length <= 6) return false
    try {
      const before = this.messages
      // The journal of the conversation being compacted, taken before the
      // side query: a session switch replaces `this.journal` (wave 15c, B4-1).
      const journal = this.journal
      const tracker = this.fileTracker
      // Wave 15c (check B4-1, B4-6): nothing is written into a conversation
      // that changed under the compaction (a session switch, a resume), and a
      // compaction that was stopped replaces nothing. Asked after each of its
      // two waits: the commit measurement below, and the summary, where the
      // compressor asks it before it journals or closes the tracker's window
      // (R1: until then a compaction that replaced nothing had still closed
      // the window, of whichever conversation the loop held by then).
      const accept = (): boolean => {
        if (signal?.aborted) {
          console.log(`[compact] ${label}: stopped before it finished; nothing replaced`)
          return false
        }
        if (this.messages !== before) {
          console.log(`[compact] ${label}: the conversation changed during the compaction; nothing replaced`)
          return false
        }
        return true
      }
      const contractText = globalContract.isActive() ? globalContract.snapshot().brief : undefined
      // Finding (x): the agent came out of a compaction not knowing what it had
      // already committed and began redoing finished work. Measured from git
      // against the contract's baseline; null (no baseline, no repo) is passed
      // through as undefined so the anchor says nothing rather than "no commits".
      const commitLog = (await commitsSince(this.executor['cwd'], globalContract.getBaseline())) ?? undefined
      // The measurement is a wait (a git call). The conversation and the tracker
      // noted above are the ones compacted, never whatever the loop holds by
      // now: handed `this.messages` here, a conversation swapped in meanwhile
      // was summarized and the compaction reported as applied.
      if (!accept()) return false
      // What the summarizer was asked and what it said: the compaction's decision, for the learning loop. The summary
      // goes to the compaction specialist when the owner approved one and this server holds it, checked
      // (engine/learning/route.ts); otherwise it is neutral, as before.
      let asked: { prompt: string; summary: string; adapter: string | null } | null = null
      const route = routeFor('compaction', { home: cyncoHome() })
      if (route.why) console.log(`[learning] compaction stays neutral: ${route.why}`)
      // The server is asked for the adapter when the request is sent, not here: between the two the model may be
      // loaded (a cold lazy engine), restarted or switched, and ids asked for earlier would name whatever the server
      // of that later moment holds under them.
      let served: string | null = null
      const loraAtSend = route.adapter
        ? () => {
            const lora = this.provider.loraFor?.(route.adapter!, route.sha256 ?? undefined)
            served = lora ? route.adapter : null
            console.log(lora ? `[learning] compaction routed to ${route.adapter}` : `[learning] compaction stays neutral: ${route.adapter} is not held, checked, by this server now`)
            return lora
          }
        : undefined
      const compacted = await this.compressor.runCompaction(before, tracker, {
        keepRecentPairs: 2,
        // F92: 200 (the default) produced empty summaries in 121 of 150
        // measured compactions across 11M and 11N. 8000 is sized from the
        // structured summary schema, not guessed: the longest well-formed
        // summary this prompt has ever produced was 1,218 chars (~300 tokens)
        // on a 5,670-token window, and real windows are ~10x that.
        summarize: async (prompt) => {
          served = null
          const summary = await this.sideQuery(prompt, 8000, undefined, signal, loraAtSend)
          asked = { prompt, summary, adapter: served }
          return summary
        },
        accept,
        // Write-before-compact, into the compacted conversation's own journal,
        // with the messages kept beside the summary: the record is the
        // conversation this compaction leaves, so a resume continues from it
        // (R1; the summary alone lost the kept tail and every anchor). Nothing
        // waits between this write and the replacement below.
        journal: (summary, fileOps, kept) => this.journalWrite(
          'compaction journal',
          'the compaction is not in the file, which still restores the conversation as it was before it, whole',
          j => j.appendCompaction(summary, fileOps, kept.filter(m => !isRetrievalBlock(m))),
          journal,
        ),
        contractText,
        commitLog,
      })
      if (compacted === before) return false
      this.messages = compacted
      console.log(`[compact] ${label}: → ${Math.round(this.estimateMessageTokens())} tokens (${this.messages.length} messages)`)
      this.recordCompactionEpisode(asked)
      return true
    } catch (e) {
      if (signal?.aborted) console.log(`[compact] ${label}: stopped before it finished; nothing replaced (${e})`)
      else console.log(`[compact] ${label} compaction failed: ${e}`)
      return false
    }
  }

  /**
   * Public provider-aware side query for satellite components
   * (vibe controller, wizard). Routes through the SAME backend as the
   * main model so llama-cpp users don't hit Ollama-only endpoints.
   */
  runSideQuery(prompt: string, opts?: { maxTokens?: number; system?: string }): Promise<string> {
    return this.sideQuery(prompt, opts?.maxTokens ?? 300, opts?.system)
  }

  /** Quick side query — no tools, no thinking, returns plain text. */
  private async sideQuery(prompt: string, maxTokens = 200, system?: string, signal?: AbortSignal, loraAtSend?: () => Array<{ id: number; scale: number }> | undefined): Promise<string> {
    // Route through the SAME backend as the main model to avoid loading
    // a second model in Ollama when using llama-cpp provider.
    // Uses OpenAI-compatible endpoint which both Ollama and llama-server support.
    const providerUrl = this.config.provider === 'llama-cpp'
      ? `http://127.0.0.1:${this.config.port ?? 8081}`
      : (this.config.baseUrl || 'http://localhost:11434')

    if (this.config.provider === 'llama-cpp') {
      // F286: this request goes to llama-server itself, past the provider's lazy gate, so it asks the provider to be
      // ready first (a cold lazy engine loads its model; `/compact` after an idle unload found no server) and holds
      // the model awake while it runs, as a provider request does.
      const end = activity.begin('request', 'side query')
      try {
        await this.provider.ready?.(signal)
        // llama-server: use OpenAI-compatible chat endpoint
        const resp = await fetch(`${providerUrl}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...this.provider.serverHeaders?.() }, // the server's key (F328)
          body: JSON.stringify(buildSideQueryBody({
            prompt,
            maxTokens,
            model: this.config.model!,
            system, offKwargs: this.config.reasoningOff,
            // Per-request adapters loaded there: each at zero, unless the caller routed this request to one. Asked
            // now, with the server ready and the request about to leave, so the ids are this server's.
            lora: loraAtSend?.() ?? this.provider.neutralLora?.(),
          })),
          ...(signal ? { signal } : {}),
        })
        if (!resp.ok) throw new Error(`sideQuery HTTP ${resp.status}`)
        return readSideQueryContent(await resp.json())
      } finally {
        end()
      }
    }

    if (this.config.provider === 'openai-compat') {
      // A server CynCo does not run: the same body as llama-server's, posted by the provider, which holds the
      // key and the base URL and answers a template that refuses the thinking-off kwargs by sending none.
      // Never the Ollama API below: that would send the request to a server that does not speak it.
      if (!(this.provider instanceof OpenAICompatProvider)) throw new Error(`sideQuery: provider is "openai-compat" in the configuration but the loop was given ${this.provider.name}`)
      const data = await this.provider.postChat(buildSideQueryBody({
        prompt,
        maxTokens,
        model: this.config.model!,
        system, offKwargs: this.config.reasoningOff,
      }), signal)
      return readSideQueryContent(data)
    }

    // Ollama: use native API with think:false
    const resp = await fetch(`${providerUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.config.model,
        messages: [
          ...(system ? [{ role: 'system', content: system }] : []),
          { role: 'user', content: prompt },
        ],
        options: { num_predict: maxTokens, temperature: 0.3 },
        think: false,
        stream: false,
      }),
      ...(signal ? { signal } : {}),
    })
    if (!resp.ok) throw new Error(`sideQuery HTTP ${resp.status}`)
    const data: any = await resp.json()
    // Gemma4 puts everything in message.thinking with empty content — fall back
    return data.message?.content || data.message?.thinking || ''
  }

  private async runModelLoop(
    systemPrompt: ReturnType<typeof asSystemPrompt>,
    thinkingConfig: ThinkingConfig,
    toolDefs: { name: string; description: string; inputJSONSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] } }[],
    deps: CallModelDeps,
    maxIterations = Number(process.env.LOCALCODE_MAX_ITERATIONS) || 500,
    /**
     * `candidate: true` marks a best-of-N sampling run (see the orchestration
     * block in `runUserMessage`), whose `this.messages` is saved before and
     * restored after and whose `emit` is rebound to swallow stream tokens.
     * Nothing a candidate does to the conversation survives it, so a candidate
     * must not consume anything the real loop still owes the operator.
     */
    loopOpts?: { candidate?: boolean },
  ): Promise<void> {
    // Session-scoped accumulators (survive across iterations within a single runModelLoop invocation)
    const toolsUsedInSession: string[] = []
    let summaryInjected = false
    /** Evasion probes get their own small budget so they cannot consume the
     *  stop-attempt enforcement budget, and cannot nag indefinitely. */
    let evasionNudges = 0
    /** Notices sent for a reply cut at the output cap (F269): at most OUTPUT_CAP_NUDGE_LIMIT per user message. */
    let outputCapNudges = 0
    // The next model call is the first since a message from outside: the thinking cap's `newTurn`.
    this.thinkingCapNewTurn = true
    /** The contract's "you are NOT done" nudge, phrased for the current workflow phase. */
    const enforcementNudge = (): string => {
      const phaseAllowed = this.workflowEngine.isActive ? this.workflowEngine.getAllowedTools() : null
      return enforcementNudgeText({
        pending: globalContract.pendingCount(),
        failed: globalContract.failedCount(),
        phaseName: this.workflowEngine.currentPhase?.name ?? null,
        authoringPhase: !!phaseAllowed && !phaseAllowed.includes('Bash'),
      })
    }
    /**
     * Enforcement budget exhausted: resolve the contract as failed rather than
     * allowing an unverified completion, and end the turn here instead of
     * drifting through the other re-entry paths for several more rounds.
     */
    const failUnverified = (): void => {
      const unverified = globalContract.resolveUnverified()
      console.log(`[contract] UNRESOLVED after ${globalContract.enforcementRounds} rounds — failing ${unverified.length} unverified assertion(s)`)
      this.emit({
        type: 'stream.token',
        text: `\n[System] Contract unresolved — ${unverified.length} assertion(s) were never verified:\n${unverified.map(t => `  - ${t}`).join('\n')}\n`,
      })
      this.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
    }

    for (let i = 0; i < maxIterations; i++) {
      // A Stop that landed while the last tool batch ran: end here, before a
      // model call that would only be abandoned at its first event.
      if (this.abortController?.signal.aborted) return
      // ── Operator notes (Phase 2c-i) ──
      // FIRST statement of the iteration, before the stuck-loop tiers and
      // before the model call, because this is the only instant at which
      // `this.messages` is safe to splice: no request is in flight, and the
      // next one has not been built. A note queued by the dashboard while the
      // last model call ran is handed over here, exactly once, and the queue
      // is empty afterwards.
      //
      // Never in a best-of-N candidate: that run's `this.messages` is thrown
      // away when the candidate ends, so delivering there would empty the
      // queue, report the note delivered, and then discard the only copy of it.
      if (!loopOpts?.candidate) this.deliverOperatorNotes(i)

      // ── Stuck loop escape: escalating intervention ──
      const stuckCount = this.governance.getStuckCount()

      // Tier 4: Hard halt at 15+ stuck turns
      if (stuckCount >= 15) {
        console.log(`[vsm] HALT: stuck for ${stuckCount} turns — stopping model loop`)
        this.emit({
          type: 'stream.token',
          text: '\n\n---\n**Session halted** — stuck for ' + stuckCount +
            ' turns without progress. Send a message to redirect.\n',
          messageId: '',
        } as any)
        this.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' } as any)
        break
      }

      // Tier 3: Synthetic user message at 10+ stuck turns (every 5 turns)
      if (stuckCount >= 10 && stuckCount % 5 === 0) {
        console.log(`[vsm] REDIRECT: injecting synthetic user message (stuck ${stuckCount} turns)`)
        this.messages.push({
          role: 'user',
          content: [{
            type: 'text',
            text: 'STOP. You have been repeating the same actions for ' + stuckCount + ' turns without making progress. ' +
              'Before your next action, answer these questions:\n' +
              '1. What are you trying to accomplish?\n' +
              '2. What specific problem is preventing progress?\n' +
              '3. What completely different approach could you try?\n\n' +
              'Do NOT repeat any tool call you have made in the last 5 turns.',
          }],
        })
      }

      // ── Iteration budget notice ──
      // Not a stuck-loop tier: a run can be perfectly healthy and still spend its
      // whole budget investigating. Pushed directly and NOT `continue`d, so the
      // warning costs no iteration of the budget it is warning about.
      const budgetNotice = iterationBudgetNotice(i, maxIterations)
      if (budgetNotice) {
        console.log(`[loop] Iteration budget: ${i}/${maxIterations} used — notifying the model`)
        this.addMessage({ role: 'user', content: [{ type: 'text', text: budgetNotice }] })
      }

      // ── Commit pressure ──
      // Same contract as the budget notice above: pushed directly, NOT
      // `continue`d, so warning about unsaved work does not itself consume the
      // budget. Fires on a measured condition rather than on wording — the
      // system prompt's absolute imperatives ("MANDATORY FIRST STEP" for
      // CodeIndex) run at ~0% compliance on this model, so a stronger sentence
      // in the prompt is not a control surface. The threshold is read through
      // commitPressureDue, not compared for equality, because the counter it
      // reads advances per tool call while this block runs per iteration.
      // Never in a project chat: there is no repository work to commit (the
      // project's history is committed by its own tools).
      const commitDue = this.project ? 0 : commitPressureDue(this.callsSinceCommit, this.commitPressureNotifiedAt)
      if (commitDue > 0) {
        // Read the tree only when the notice is about to fire — once per 150
        // calls — so the common path pays nothing. Which of the two failures
        // this is depends entirely on the answer: unsaved work, or no work.
        const treeIsClean = this.readTreeIsClean()
        const commitNotice = commitPressureNotice(commitDue, treeIsClean)
        if (commitNotice) {
          console.log(
            `[loop] Commit pressure: ${this.callsSinceCommit} calls since last commit` +
            ` (tree ${treeIsClean === null ? 'unreadable' : treeIsClean ? 'CLEAN — nothing drafted' : 'dirty'})`)
          this.commitPressureNotifiedAt = commitDue
          this.addMessage({ role: 'user', content: [{ type: 'text', text: commitNotice }] })
        }
      }

      const iterationStartMs = Date.now()

      // S2: Check for steering interrupts
      const steer = this.steering.nextSteer()
      if (steer) {
        console.log(`[s2] Steering from ${steer.source}`)
        if (process.env._TRACE_STEERING === '1') this.traceLastInjected = steer.source
        this.governance.markNudgeInjected()
        this.addMessage({
          role: 'user',
          content: [{ type: 'text', text: steer.text }],
        })
        continue
      }

      // TDD governance nudge (opt-in: LOCALCODE_TDD_GOV=1). When no formal
      // workflow is active and the model has edited repeatedly without running
      // tests, push a single soft nudge to run tests. Push directly, never
      // queue. Reset the streak so we nudge once per build-up, not every turn.
      if (shouldNudgeTests(this.tddGov, {
        flagOn: process.env.LOCALCODE_TDD_GOV === '1',
        workflowActive: this.workflowEngine.state != null,
      })) {
        console.log('[tdd-gov] Nudging: run tests before more edits')
        this.governance.markNudgeInjected()
        this.addMessage({
          role: 'user',
          content: [{ type: 'text', text: this.tddGov.getTestDirective() }],
        })
        this.tddGov.recordToolCall('Bash') // reset edit streak (single nudge)
        continue
      }

      const lastMsg = this.messages[this.messages.length - 1]
      const lastRole = lastMsg?.role ?? 'none'
      const lastType = lastMsg?.content?.[0]?.type ?? 'empty'
      console.log(`[loop] Model call iteration ${i + 1} | messages: ${this.messages.length} | last: ${lastRole}/${lastType}`)

      // _TRACE_STEERING=1: one structured line per model call — context size (to expose
      // bloat), cumulative read/write split + last-6 tools (exploration efficiency), and
      // the intervention (if any) injected just before THIS call (to attribute the model's
      // next action to it). Parsed offline to test "death by soft nagging" hypothesis.
      if (process.env._TRACE_STEERING === '1') {
        const TRACE_READ = new Set(['Read', 'Grep', 'Glob', 'Ls', 'ImageView'])
        const TRACE_WRITE = new Set(['Write', 'Edit', 'MultiEdit', 'ApplyPatch', 'Bash'])
        const approxTok = Math.round(this.estimateMessageTokens())
        const reads = this.toolHistory.filter((t) => TRACE_READ.has(t)).length
        const writes = this.toolHistory.filter((t) => TRACE_WRITE.has(t)).length
        const last6 = this.toolHistory.slice(-6).join(',')
        console.log(`[trace] iter=${i + 1} msgs=${this.messages.length} ctxTok=${approxTok} reads=${reads} writes=${writes} injected=${this.traceLastInjected ?? 'none'} last6=[${last6}]`)
        this.traceLastInjected = null
      }

      // S4 Reflector: periodic model self-report
      // For llama-cpp, throttle to every 10th iteration (each reflection costs 6s prompt eval); the same for a
      // server CynCo does not run, where a reflection costs a whole prompt too and is metered on the board.
      const reflector = this.governance.getReflector()
      const s4Skip = (this.config.provider === 'llama-cpp' || this.config.provider === 'openai-compat') && (i + 1) % 10 !== 0
      if (!s4Skip && reflector.shouldReflect(i + 1)) {
        try {
          const sideText = await this.sideQuery(reflector.getReflectionPrompt())
          console.log(`[vsm] S4 raw response: ${sideText.slice(0, 200)}`)
          let scores = reflector.parseResponse(sideText)
          // If parse returned all-5 defaults, fall back to metrics-derived scores
          if (scores.progress === 5 && scores.confidence === 5 && scores.toolQuality === 5 && scores.stuckness === 5) {
            const govReport = this.governance.getReport()
            scores = reflector.deriveFromMetrics({
              stuckTurns: govReport.stuckTurns,
              toolSuccessRate: govReport.toolSuccessRate,
              contextUtilization: 0,
            })
            console.log(`[vsm] S4 parse failed — using metrics-derived scores`)
          }
          const composite = reflector.recordScores(scores)
          console.log(`[vsm] S4 reflection: progress=${scores.progress} confidence=${scores.confidence} stuck=${scores.stuckness} composite=${composite.toFixed(1)} X=${reflector.getFrequency()}`)
          this.governance.setS4ReflectionRan()

          // Feed S4 composite into essential variables — this is how the system
          // feels pain from task failure, not just process failure
          const sh = this.governance.getSessionHomeostat()
          if (sh) {
            const govReport = this.governance.getReport()
            sh.update({
              tool_error_rate: 1.0 - govReport.toolSuccessRate,
              context_utilization: 0,
              stuck_turns: govReport.stuckTurns,
              token_efficiency: this.governance.getVarietySnapshot()?.ratio ?? 1.0,
              reflection_frequency: reflector.getFrequency(),
              s4_composite: composite,
            })
          }

          if (reflector.shouldTriggerPerturbation()) {
            if (sh) {
              console.log('[vsm] S4 triggered perturbation due to high stuckness')
            }
          }
        } catch (e) {
          console.log(`[vsm] S4 reflection failed: ${e}`)
        }
      }

      // VSM advisor routing (opt-in: LOCALCODE_ADVISORS=1). During S4
      // reflection, consult the firing domain advisors and inject their
      // guidance into the executor context. Throttled like the reflector to
      // avoid an inference storm on llama-cpp.
      if (process.env.LOCALCODE_ADVISORS === '1' && !s4Skip) {
        try {
          const govReport = this.governance.getReport()
          const lastUser = [...this.messages].reverse()
            .find(m => m.role === 'user')?.content
            .find((b: any) => b.type === 'text') as any
          const advisorState: AdvisorState = {
            turnCount: i + 1,
            toolsUsedThisTurn: [],
            toolsUsedTotal: this.governance.getRecentToolNames(),
            toolFailureRate: 1.0 - govReport.toolSuccessRate,
            varietyBalance: (govReport as any).varietyBalance ?? 'balanced',
            stuckTurns: govReport.stuckTurns,
            contextUtilization: 0,
            expertise: this.config.expertise ?? 'intermediate',
            lastUserMessage: lastUser?.text ?? '',
            conversationLength: this.messages.length,
          }
          const guidance = await runAdvisors(
            advisorState,
            (sys, prompt) => this.sideQuery(`${sys}\n\n${prompt}`),
          )
          if (guidance) {
            this.addMessage({ role: 'user', content: [{ type: 'text', text: guidance }] })
            console.log('[advisors] Injected VSM advisor guidance')
          }
        } catch (e) {
          console.log(`[advisors] routing failed: ${e}`)
        }
      }

      // Context compression check
      const estimatedTokensBefore = await this.estimateContextTokens()
      const ctxLen = this.config.contextLength ?? 32768

      if (this.compressor.shouldCompress(this.messages, estimatedTokensBefore, ctxLen)) {
        console.log(`[loop] Context at ${Math.round(estimatedTokensBefore / ctxLen * 100)}% — compressing`)
        this.emit({ type: 'stream.token', text: '\n[System] Compressing context to free space...\n' })
        // Single compaction path: runCompaction via compactNow (tier-0 trim,
        // write-before-compact journal, verbatim anchors, tracker reset).
        await this.compactNow('loop-threshold', this.abortController?.signal)
        console.log(`[loop] Compressed to ${this.messages.length} messages (files tracked: ${this.fileTracker.getModifiedFiles().length} modified, ${this.fileTracker.getReadFiles().length} read)`)
      }

      // Algedonic kill switch — HALT if critical failures accumulated
      try {
        this.governance.checkOrHalt()
      } catch (haltErr: any) {
        console.log(`[loop] HALTED: ${haltErr.message}`)
        this.emit({ type: 'stream.token', text: `\n[System] ${haltErr.message}\nType /reset to continue.\n` })
        this.emit({ type: 'message.complete', messageId: '', stopReason: 'halted' })
        return
      }

      // Filter out demoted tools (trust score decay).
      //
      // `excludeForIteration` rather than `getDemotedTools`: it advances each
      // demoted tool's probation, so a tool that was withheld gets offered again
      // after a few iterations. Without that the exclusion is permanent for the
      // rest of the session — withheld, therefore never called, therefore never
      // re-scored — and on Gilded UI Wave 1 that swallowed Bash, which is the
      // only way to run the verification command the task's contract named.
      const scorer = this.executor.getToolScorer?.()
      const demoted = scorer ? new Set(scorer.excludeForIteration()) : new Set<string>()
      // F178: a project chat never loses Read to the trust score either, as it never
      // does to the overuse gate (`PROJECT_CHAT_NEVER_RESTRICT`): withholding Read while
      // Bash stays offered only moves the reads to the shell. The score is untouched.
      if (this.project && demoted.delete('Read')) console.log('[trust] Read stays offered in a project chat (its score is under the threshold)')
      let iterationTools = demoted.size > 0
        ? toolDefs.filter(t => !demoted.has(t.name))
        : toolDefs
      if (demoted.size > 0) {
        console.log(`[trust] Demoted tools excluded: ${[...demoted].join(', ')}`)
      }
      const probation = scorer?.probationTools() ?? []
      if (probation.length > 0) {
        console.log(`[trust] Offered again on probation: ${probation.join(', ')}`)
      }

      // S5's pre-loop decision, scoped to the iteration it was decided for.
      const preLoop = applyPreLoopRestriction(iterationTools, this.preLoopRestriction, i)
      if (preLoop.applied) {
        console.log(`[s5] ENFORCE: tool restriction to [${this.preLoopRestriction!.tools.join(', ')}] for iteration 1 (${this.preLoopRestriction!.reasoning})`)
        iterationTools = preLoop.tools
      } else if (this.preLoopRestriction && i === 1) {
        console.log(`[s5] Pre-loop tool restriction lifted — it was decided before this task produced any observations`)
      }

      // Two-stage tool routing for small context models
      try {
        const { shouldUseRouting, getToolsForCategory, applyCategoryRouting, CATEGORY_SELECTOR_TOOL } = await import('../tools/toolRouter.js')
        // Not under a caller pin: the pin is already the exact tool set, and category routing intersects it with
        // categories that do not cover every tool (Mfl is in none), so it could drop a pinned tool.
        if (!this.routingDeclined && !this.allowedTools && shouldUseRouting(this.config.contextLength ?? 32768) && iterationTools.length > 5) {
          // Stage 1: send only category selector
          let routed = false
          const routingGen = localCallModel({
            messages: this.messages,
            systemPrompt,
            thinkingConfig,
            tools: [CATEGORY_SELECTOR_TOOL as any],
            signal: this.abortController?.signal ?? new AbortController().signal,
            options: { model: this.config.model! },
            deps,
          })
          for await (const evt of routingGen) {
            // localCallModel yields 'stream_event' | 'assistant' | 'system'; the
            // selector call, if any, is a tool_use block on the assembled assistant
            // message. This used to test `evt.type === 'tool_use'`, which no event
            // has, so a model that DID call the selector read as having ignored it
            // and the stage-1 call was paid for nothing (routingStageOne.test.ts).
            if (evt.type !== 'assistant') continue
            const selector = evt.message.content.find((b: any) => b.type === 'tool_use' && b.name === 'select_category') as { input?: { category?: string } } | undefined
            if (selector) {
              const category = selector.input?.category ?? 'all'
              console.log(`[routing] Category selected: ${category}`)
              const { ALL_TOOLS } = await import('../tools/registry.js')
              // Intersect. `getToolsForCategory(category, ALL_TOOLS)` is a fresh
              // derivation from the whole registry, so ASSIGNING it — which is
              // what this line used to do — threw away the tool gate, the
              // workflow phase, the caller pin, trust demotion and, one line
              // above, S5's restriction. `[s5] ENFORCE` printed and the model was
              // offered Bash anyway.
              const before = iterationTools.length
              const routing = applyCategoryRouting(
                iterationTools, getToolsForCategory(category, ALL_TOOLS))
              if (routing.conflict) {
                // Two subsystems disagreeing is worth a line of its own. The
                // governance decision stands and routing bought nothing; saying
                // so is the difference between a heuristic that failed and a
                // heuristic that failed invisibly, which is how the original
                // discard survived as long as it did.
                console.log(`[routing] CONFLICT: category '${category}' shares no tool with the ${before} currently allowed (${iterationTools.map((t: any) => t.name).join(', ')}) — keeping the restricted set, routing saves nothing this turn`)
              }
              iterationTools = routing.tools
              routed = true
              break
            }
            break // the assistant message came without the selector — fall through to all tools
          }
          // A Stop during the stage-1 call ends it with no assistant message.
          // That is the user stopping, not the model declining the selector.
          if (!routed && !this.abortController?.signal.aborted) {
            // The stage-1 call cost a full prefill and a full generation and
            // narrowed nothing. Falling through silently made that happen on
            // every iteration for the whole run; one refusal is enough.
            this.routingDeclined = true
            console.log('[routing] Model ignored select_category — two-stage routing disabled for the rest of this session (the stage-1 call costs a full prefill and buys nothing when unused)')
          }
        }
      } catch (routeErr) {
        console.log(`[routing] Error: ${routeErr instanceof Error ? routeErr.message : routeErr}`)
      }

      // Apply variety-driven control signals
      let effectiveTemperature = this.config.temperature ?? 0.7
      if (process.env.LOCALCODE_VARIETY_CONTROL !== 'false' && this.governance) {
        try {
          const signals = this.governance.getControlSignals(effectiveTemperature)
          effectiveTemperature = signals.temperature
          if (signals.temperatureAdjust !== 0) {
            console.log(`[control] Variety: temp ${(effectiveTemperature - signals.temperatureAdjust).toFixed(2)} → ${effectiveTemperature.toFixed(2)}`)
            if (signals.temperatureAdjust < 0) {
              this.governance.markTemperatureLowered()
            }
          }
        } catch {}
      }
      // Nudge cooling: after 2+ consecutive no-tool-call nudges, lower the
      // temperature deterministically — wording alone doesn't break the
      // narration attractor. Applies even when variety control is disabled.
      const cooled = applyNudgeTemperature(effectiveTemperature, this.consecutiveNudges)
      if (cooled !== effectiveTemperature) {
        console.log(`[control] Nudge cooling: temp ${effectiveTemperature.toFixed(2)} → ${cooled.toFixed(2)} after ${this.consecutiveNudges} consecutive nudges`)
        effectiveTemperature = cooled
      }
      const _savedTemperature = this.config.temperature
      this.config.temperature = effectiveTemperature

      // ── Dynamic governance intervention (re-evaluated EVERY iteration) ──
      // Delivered as an APPENDED user message, never a system-prompt rewrite:
      // the prompt prefix must stay byte-stable for checkpoint caching.
      const currentStuck = this.governance.getStuckCount()
      const govSignal = buildGovernanceSignal(currentStuck)
      if (govSignal) {
        this.addMessage({ role: 'user', content: [{ type: 'text', text: govSignal }] })
        console.log(`[governance] Stuck signal appended as message (stuck=${currentStuck})`)
      }
      if (currentStuck >= 3) {
        // Re-evaluate S5 to get fresh tool restrictions (C7 fires at stuck >= 5)
        console.log(`[s5] Live re-eval check: stuck=${currentStuck} s5=${!!this.s5}`)
        if (currentStuck >= 5 && this.s5) {
          try {
            const govReport = this.governance.getReport()
            const decision = await this.s5.makeDecision({
              userMessage: 'stuck loop re-evaluation',
              activeWorkflow: this.workflowEngine.state?.workflow.name ?? null,
              currentPhase: this.workflowEngine.currentPhase?.name ?? null,
              contextUsagePercent: 0.5,
              governance: { ...(govReport as any), activeToolNames: iterationTools.map((t: any) => t.name) },
              recentToolResults: this.getRecentToolResults(),
              availableModels: [this.config.model ?? 'unknown'],
              turnCount: this.messages.filter(m => m.role === 'user').length,
              varietyBalance: (govReport as any).varietyBalance ?? 'balanced',
              varietyRatio: (govReport as any).varietyRatio ?? 1.0,
              homeostatStable: true,
              homeostatConsecutiveUnstable: (govReport as any).consecutiveUnstable ?? 0,
              driftDetected: false,
              driftDirection: null,
              // Constants, kept by the owner's decision of 2026-12-03 (decision sheet row 6,
              // docs/reviews/2026-11-30-unwired-code-decisions.md): the stuck re-evaluation
              // does not read live health or productivity.
              performanceHealth: 'critical',
              productivityRatio: 0,
              recommendedToolMode: null,
              heterarchyAuthority: null,
              demotedTools: [],
              promptDifficulty: this.difficultyClassifier.getLevel(),
            })
            // F157: the same predicate as every other S5 apply site — the
            // global cap AND the per-rule authority. This site used to apply
            // `decision.tools` on the per-rule check alone (and before Phase 4
            // on nothing), so a capped headless mission still had C7 narrow its
            // tools, with no s5.decision frame to record it.
            const reevalEnforce = isS5EnforcementEnabled()
            const reevalAuthority = decision.authority ?? this.ruleAuthority.authorityOf(decision.ruleIds ?? [])
            const reevalEnforced = isEnforced(reevalEnforce, reevalAuthority)
            this.emit(s5DecisionEvent(decision, { enforced: reevalEnforced, authority: reevalAuthority, source: 'stuck-reeval' }))
            const reeval = applyStuckReevalRestriction(iterationTools, decision.tools, reevalEnforced)
            if (reeval.outcome === 'withheld') {
              const why = reevalEnforce ? 'advisory — rule authority not earned' : 'capped at recommend'
              console.log(`[s5] WOULD-ENFORCE stuck re-eval (${why}): tool restriction to [${decision.tools!.join(', ')}] (stuck ${currentStuck})`)
            } else if (reeval.outcome === 'applied') {
              iterationTools = reeval.tools
              console.log(`[s5] LIVE RE-EVAL: tool restriction to [${decision.tools!.join(', ')}] (stuck ${currentStuck})`)
            } else if (reeval.outcome === 'empty') {
              console.log(`[s5] LIVE RE-EVAL skipped: restriction [${decision.tools!.join(', ')}] would remove every available tool (stuck ${currentStuck})`)
            }
          } catch (e) {
            console.log(`[s5] Live re-eval failed: ${e}`)
          }
        }
      }

      // Final deterministic gate: attenuate overused/stuck tools out of the
      // offered set. Pure narrowing — applyToolGate never empties the set.
      // In a project chat Read is never attenuated: withheld, the chat reads
      // through Bash, which the gate never restricts (F178).
      if (currentStuck >= 2) {
        const recent = this.governance.getRecentToolNames()
        const lastTool = recent[recent.length - 1]
        if (lastTool) this.toolGating.recordStuckTurn(lastTool)
      }
      const gated = this.toolGating.getRestrictedTools({ projectChat: this.project !== null })
      if (gated.length > 0) {
        const narrowed = applyToolGate(iterationTools, gated)
        if (narrowed.length !== iterationTools.length) {
          console.log(`[toolgate] Attenuated overused tools: ${gated.join(', ')}`)
          iterationTools = narrowed
        }
      }

      // ── Contract tool floor ─────────────────────────────────────────
      // Enforcement will demand Bash + ContractAssertPass. Any of the narrowing
      // layers above may have removed them without knowing that. Restore them,
      // or — if the operator's own pin omits them — stop pretending we can
      // verify and disable enforcement loudly.
      if (globalContract.isActive() && !globalContract.isComplete() && globalContract.isEnforcementEnabled()) {
        const allDefs = toToolDefs(ALL_TOOLS)
        const verdict = applyToolFloor({
          offered: iterationTools as any[],
          allTools: allDefs,
          operatorPin: this.allowedTools ?? null,
          enforcementActive: true,
          // What the TASK needs, not only what the enforcement message says.
          // Finding (l): on L3-3.3b the floor restored Bash + ContractAssert*
          // into a read-only set and stopped, leaving an agent that could claim
          // the contract and not achieve it.
          assertions: globalContract.getAssertionTexts(),
        })
        if (verdict.kind === 'restored') {
          const phaseAllowed = this.workflowEngine.isActive ? this.workflowEngine.getAllowedTools() : null
          const why = verdict.restored
            .map(n => `${n} (removed by ${attributeRemoval(n, {
              phaseName: this.workflowEngine.currentPhase?.name,
              phaseAllowed,
              demoted: [...demoted],
            })})`)
            .join(', ')
          iterationTools = verdict.tools as any
          const event = `restored ${verdict.restored.join(', ')}`
          if (!this.floorEvents.includes(event)) {
            console.log(`[tool-floor] Restored ${why} — required by active contract enforcement`)
            this.floorEvents.push(event)
            this.emit({ type: 'governance.alert', severity: 'medium', source: 'tool-floor', message: `Tool floor restored ${why} — required by active contract enforcement` })
          }
        } else if (verdict.kind === 'unsatisfiable') {
          const event = `enforcement disabled: pin omits ${verdict.missing.join(', ')}`
          if (!this.floorEvents.includes(event)) {
            console.log(`[tool-floor] Contract enforcement DISABLED — allowedTools omits ${verdict.missing.join(', ')}; cannot verify completion`)
            this.floorEvents.push(event)
            this.emit({ type: 'governance.alert', severity: 'high', source: 'tool-floor', message: `Contract enforcement disabled — allowedTools omits ${verdict.missing.join(', ')}; completion can no longer be verified` })
          }
          globalContract.setEnforcementEnabled(false)
        }
      }

      if (currentStuck >= 3) {
        console.log(`[loop] Sending to model with ${iterationTools.length} tools: ${iterationTools.map((t: any) => t.name).join(', ')}`)
      }
      this.offeredToolNames = new Set(iterationTools.map((t: any) => t.name))
      // Generative-UI forcing (uiForce): this call must end in a tool call
      // while the user's request to see something drawn is unmet. Only when
      // RenderUI is offered on this call and survives the profile's scoping,
      // never in a best-of-N candidate. The tool list is unchanged, so the
      // cached prompt prefix holds. A spent budget is released here, at the
      // next call, so the last forced call's tools still see uiForce (its
      // AskUser is redirected too).
      if (this.uiForce && this.uiForce.remaining <= 0) {
        console.log(`[genui] no surface after ${UI_FORCE_MAX_CALLS} forced calls — tool_choice back to auto`)
        this.uiForce = null
      }
      const forceUi = this.uiForce !== null && !loopOpts?.candidate && this.offeredToolNames.has('RenderUI') && this.renderUiScoped()
      if (forceUi) {
        const f = this.uiForce!
        f.remaining--
        console.log(`[genui] tool_choice=required for this call ("${f.reason}"; ${f.remaining} forced call(s) left)`)
      }
      // The thinking cap of this call (docs/decisions/2026-12-08-dynamic-thinking-cap.md): the
      // governance decides it from what it has sensed, and a cap below the launch budget rides
      // the request as a budget, where a stuck turn's own smaller cap still wins (callModel).
      const capPlan = this.planThinkingCap()
      const gen = localCallModel({
        messages: this.messages,
        systemPrompt,
        thinkingConfig: capPlan && capPlan.send !== null ? { type: 'enabled', budgetTokens: capPlan.send } : thinkingConfig,
        tools: iterationTools,
        signal: this.abortController?.signal ?? new AbortController().signal,
        options: { model: this.config.model!, stuckTurns: this.governance?.getStuckCount() ?? 0, ...(forceUi ? { toolChoice: 'required' } : {}) },
        deps,
      })
      this.config.temperature = _savedTemperature
      this.resetBrainTurnState()

      let lastMessageId = ''
      let tokenCount = 0
      let reasoningTokenCount = 0
      let stopReason = 'end_turn'
      // What the server said this turn cost. Stays null when it said nothing —
      // a turn with no reported timings is unmeasured, not free.
      let turnCost: TurnCost | null = null
      // The provider's count of this call's reasoning and what it did about a thinking cap, when the
      // first answer token came, and how many answer deltas did: the regulator's evidence about its
      // decision for this call, and the terms of the thinking share at message_stop. `tokenCount`
      // cannot say the last: the server's usage chunk overwrites it with the whole completion,
      // reasoning included (F321).
      let capReport: { cap: number | null; spent: number; endAsked: boolean } | null = null
      let firstAnswerMs: number | null = null
      let answerDeltas = 0
      const modelCallStartTime = Date.now()
      let assistantContent: unknown[] = []
      const toolsUsedThisTurn: string[] = []
      const toolResultsThisTurn: ('success' | 'failure' | 'denied')[] = []
      let streamedText = ''
      this.partialAssistantText = ''
      this.uiStream = null
      this.truncatedToolIds.clear()
      // The turn is pushed once, after the stream (see below); a stream that
      // started and never reached message_stop was cut, and `transportNotice`
      // is what the transport said when it went (callModel's `api_retry`
      // yield). One that never started is not a cut: a failure before the
      // first event is callModel's pre-stream retry, which throws when it
      // gives up, and a mock with nothing left to say yields nothing.
      let assistantYielded = false
      let sawMessageStart = false
      let sawMessageStop = false
      let transportNotice: string | null = null

      for await (const yielded of gen) {
        if (this.abortController?.signal.aborted) return

        if (yielded.type === 'stream_event') {
          const event = yielded.event as any
          if (!event?.type) continue

          switch (event.type) {
            case 'content_block_delta': {
              const delta = event.delta
              if (delta?.type === 'text_delta' && delta.text) {
                tokenCount++
                answerDeltas++
                firstAnswerMs ??= Date.now() - modelCallStartTime
                streamedText += delta.text
                this.partialAssistantText += delta.text
                if (!this.vibeMode) {
                  this.emit({ type: 'stream.token', text: delta.text })
                }
                if (delta.logprobs?.length) this.observeUncertainty('output', delta.logprobs)
              }
              // Track reasoning tokens (qwen3, deepseek-r1, etc.)
              // Accumulated silently — not shown in chat (noise for users)
              if (delta?.type === 'thinking_delta' && delta.thinking) {
                reasoningTokenCount++
                this.emit({ type: 'stream.thinking', text: delta.thinking })
                this.thinkingRecorder?.onThinkingDelta(delta.thinking)
                if (delta.logprobs?.length) this.observeUncertainty('thinking', delta.logprobs)
              }
              // Count tool input JSON tokens for accurate tok/s
              if (delta?.type === 'input_json_delta' && delta.partial_json) {
                tokenCount++ // tool call JSON also counts as output
                answerDeltas++
                firstAnswerMs ??= Date.now() - modelCallStartTime
                if ((delta as any).logprobs?.length) this.observeUncertainty('tool', (delta as any).logprobs)
                // A RenderUI call drawing itself while it streams: repair the
                // buffer every PARTIAL_FRAME_INTERVAL_MS and send what already
                // names real components (engine/genui/partial.ts, design A3).
                const ui = this.uiStream
                if (ui && event.index === ui.index && typeof delta.partial_json === 'string') {
                  ui.buffer += delta.partial_json
                  const now = Date.now()
                  if (ui.buffer.length >= 40 && now - ui.lastEmitMs >= PARTIAL_FRAME_INTERVAL_MS) {
                    const partial = parsePartialSpec(ui.buffer)
                    if (partial) {
                      ui.lastEmitMs = now
                      this.emitUiRender({ toolId: ui.toolId, surfaceId: ui.toolId, partial: true, spec: partial.spec })
                    }
                  }
                }
              }
              break
            }
            case 'message_start':
              sawMessageStart = true
              lastMessageId = event.message?.id ?? ''
              break
            case 'message_delta':
              // Truthiness, not ??: a usage-only chunk carries no stop reason
              // and says so with '', which must not overwrite a real one.
              if (event.delta?.stop_reason) stopReason = event.delta.stop_reason
              // The server's own count of the prompt it evaluated. This is a
              // measurement; everything else in the context path is a chars/4
              // guess. See finding (n) and the floor applied below.
              if (event.usage?.input_tokens) {
                this.lastMeasuredPromptTokens = event.usage.input_tokens
                this.lastMeasuredAtMessageCount = this.messages.length
              }
              // The cost ledger rides the same chunk. Kept separate from
              // input_tokens above because they answer different questions:
              // that one is how big the prompt was, this one is how much of it
              // the server actually had to evaluate.
              if (event.usage?.cost) turnCost = event.usage.cost
              if (event.usage?.reasoning) capReport = event.usage.reasoning
              // Capture estimated output tokens from the stream translator
              if (event.usage?.output_tokens) {
                const estimatedTokens = event.usage.output_tokens
                // Use the stream translator's estimate if it's higher than our chunk count
                if (estimatedTokens > tokenCount) tokenCount = estimatedTokens
              }
              break
            case 'message_stop': {
              sawMessageStop = true
              this.uiStream = null
              const modelCallElapsedMs = Date.now() - modelCallStartTime
              // `answerDeltas` and `reasoningTokenCount` count stream DELTAS, not
              // tokens (`tokenCount` started as the first and is whatever a usage
              // chunk last said, see below). One chunk can carry several tokens under speculative
              // decoding / MTP, so the delta count is a floor on the real one and
              // every rate derived from it reads low. `timings.predicted_n` is the
              // server's own count of what it generated; when it is present, use
              // it, and use `predicted_ms` with it — dividing a measured token
              // count by a wall clock that includes queueing mixes the two.
              const deltaCount = tokenCount + reasoningTokenCount
              const measuredDecode = turnCost?.decodeTokens ?? null
              const measuredDecodeMs = turnCost?.decodeMs ?? null
              const rateTokens = measuredDecode ?? deltaCount
              const rateMs = measuredDecode !== null && measuredDecodeMs !== null ? measuredDecodeMs : modelCallElapsedMs
              const tokPerSec = rateMs > 0 ? Math.round(rateTokens / (rateMs / 1000) * 10) / 10 : 0
              // Thinking is not reported separately by any server — `predicted_n`
              // covers thinking and output together. The delta split is the only
              // evidence of where the decode went, so it is used to apportion the
              // measured total. This is a derived number, not a measured one: it
              // assumes thinking and output average the same tokens per delta.
              // The share is of the deltas the loop saw, never of `tokenCount` (F321):
              // the server's usage chunk overwrites that with the whole completion,
              // reasoning included, which put the reasoning into both terms and read a
              // call that was nearly all thought as half thought.
              const shareDeltas = answerDeltas + reasoningTokenCount
              const thinkingTokensDerived = measuredDecode !== null && shareDeltas > 0
                ? Math.round(measuredDecode * (reasoningTokenCount / shareDeltas))
                : reasoningTokenCount
              console.log(`[loop] message_stop, deltas=${answerDeltas}+${reasoningTokenCount}r, decode=${measuredDecode ?? 'unmeasured'}, ${tokPerSec} tok/s, stop=${stopReason}, elapsed=${(modelCallElapsedMs / 1000).toFixed(1)}s, forced=${forceUi ? 'requested' : 'no'}`)
              this.lastTokPerSec = tokPerSec
              this.lastModelCallMs = modelCallElapsedMs
              // Supervision-economics ledger: sum what the server MEASURED.
              addTurnCost(this.tokenTotals, turnCost)
              this.emit({ type: 'session.tokenStats', ...this.tokenTotals })
              this.governance.setTokPerSec(tokPerSec, rateTokens)
              this.governance.setThinkingTokens(thinkingTokensDerived)
              // Seal the call under its thinking cap: the outcome is the next decision's evidence,
              // the journal's line and what the status frame below shows.
              const capFrame = capPlan ? this.sealThinkingCap(capPlan, {
                report: capReport, reasoningTokens: reasoningTokenCount, stopReason,
                toolCalls: (assistantContent as any[]).filter((b: any) => b.type === 'tool_use').length,
                answerDeltas, firstAnswerMs, wallMs: modelCallElapsedMs,
              }) : null
              this.flushUncertainty()
              this.thinkingRecorder?.finalizeTurn({
                tokenCount: reasoningTokenCount,
                durationMs: modelCallElapsedMs,
                entropy: {
                  thinking: this.uncertainty.digest('thinking'),
                  output: this.uncertainty.digest('output'),
                  tool: this.uncertainty.digest('tool'),
                },
              })
              // Held for the governance.status frame below, which is emitted
              // AFTER this reset: read there, digest('tool') would be null on
              // every frame by construction — dead data on the ledger row.
              this.turnToolEntropy = this.uncertainty.digest('tool')
              const probabilityRows = this.probabilityRowsSeen()
              this.uncertainty.reset()
              this.uncertaintyIndex = 0
              // Debug: write conversation state to file for diagnosis
              try {
                const debugPath = require('path').join(this.debugDir(), '.cynco-debug.json')
                // The folder may be the mission folder a contained run writes: the file is written
                // only as a file of its own (`writeOwnFile`, engine/logCap.ts: a regular file with
                // one name or nothing yet, a name free at the look created exclusively, on a handle
                // that is the file the look found, never through a link), the rule of the stream log
                // beside it (NOW.md, containment backlog). A plain writeFileSync followed a hard link
                // or a final symbolic link to a file of the owner's.
                writeOwnFile(debugPath, JSON.stringify({
                  iteration: i + 1,
                  messageCount: this.messages.length,
                  tokenCount,
                  stopReason,
                  messages: this.messages.map((m: any) => ({
                    role: m.role,
                    contentTypes: m.content?.map((b: any) => b.type) ?? [],
                    textPreview: m.content?.filter((b: any) => b.type === 'text').map((b: any) => b.text?.slice(0, 200)).join('') ?? '',
                  })),
                }, null, 2))
              } catch {}

              // Governance: record turn completion with user message for task
              // classification and for teachback agreement.
              //
              // F16: this used to read the last user-ROLE message, which after
              // the first iteration is almost always the engine's own steering —
              // a nudge, a governance signal, a contract enforcement line. The
              // teachback heuristic then judged CynCo's prose for signs that the
              // USER was confused ("Do not describe *what* you will do" matches
              // its \bwhat\b rule), and because the engine writes a different
              // nudge each time, the dedupe and the >=2-decided floor both let it
              // through. Ratio latched at exactly 0.00 for 46 turns and the
              // algedonic kill switch halted the Gilded Wave 2 run.
              const userMsgText = this._lastExternalUserText
              this.governance.onTurnComplete({
                toolsCalled: (assistantContent as any[]).filter((b: any) => b.type === 'tool_use').length,
                thinkingTokens: thinkingTokensDerived,
                totalTokens: rateTokens,
                latencyMs: Date.now() - iterationStartMs,
                // Must be the real streamed text: '' here made responseStuck
                // permanently true (uniform empty prefixes) — 2026-06-12
                // weekly-digest HALT incident #3.
                response: streamedText,
                userMessage: userMsgText,
                contextUtilization: Math.min(1, this.estimateMessageTokens() / (this.config.contextLength ?? 32768)),
                // Wall time is the one number the server cannot report: it does
                // not see queueing or transport. `parseTurnCost` leaves it null
                // for exactly this reason, and this is the only clock that was
                // running around the request. Measured over the model call, not
                // the iteration — the iteration includes tool execution, which
                // is not what the model cost.
                cost: turnCost ? { ...turnCost, wallMs: modelCallElapsedMs } : undefined, generating: this.generatingSaid(stopReason, probabilityRows, effectiveTemperature !== (_savedTemperature ?? 0.7), toolDefs.length - iterationTools.length, forceUi, capPlan !== null && capPlan.send !== null),
              })

              // Emit governance status to TUI
              const turnReport = this.governance.getReport()
              this.emit({
                type: 'governance.status',
                health: turnReport.status,
                s3s4Balance: turnReport.s3s4Balance,
                toolSuccessRate: turnReport.toolSuccessRate,
                stuckTurns: turnReport.stuckTurns,
                varietyRatio: turnReport.varietyRatio,
                varietyWindowed: turnReport.varietyWindowed,
                taskError: turnReport.taskError,
                errorTrend: turnReport.errorTrend,
                fingerprintAlarm: turnReport.fingerprintAlarm,
                infoGain: turnReport.infoGain,
                progressRate: turnReport.progressRate,
                explorationState: turnReport.explorationState,
                varietyBalance: turnReport.varietyBalance,
                // F165 (signals v2): algedonicAlerts is the last-20-turn count;
                // the cumulative reading v1 carried rides beside it.
                algedonicAlerts: turnReport.algedonicAlerts,
                algedonicAlertsTotal: turnReport.algedonicAlertsTotal,
                signalsVersion: turnReport.signalsVersion,
                axiomHealth: turnReport.axiomHealth,
                // K, M: observation only. The metasystem reading and the SLA
                // violation count, carried to the ledger; nothing acts on them.
                metasystem: turnReport.metasystem ?? null,
                slaViolations: turnReport.slaViolations ?? null,
                // The measured productivity (Beer's A/C). It is recorded here and
                // NOT fed to S5's rules: see S5_PRODUCTIVITY_HELD above.
                productivity: turnReport.productivity ?? null, channels: this.governance.getGeneratingChannels(),
                // The thinking cap this call ran under and why; null when none was decided.
                thinkingCap: capFrame,
                consecutiveUnstable: turnReport.consecutiveUnstable,
                // Suspect signal under falsification (pegged 0.00 in successful
                // missions) — must be visible per-turn for the outcome ledger
                agreementRatio: (turnReport as any).agreementRatio ?? 1.0,
                predictions: turnReport.predictions,
                s4: turnReport.s4,
                heterarchy: turnReport.heterarchy,
                invariants: this.missionInvariants?.snapshot() ?? null,
                // Distinguishes "no caps were declared" from "caps were
                // declared and thrown away" — see `invariantsRejected`.
                invariantsRejected: this.invariantsRejected,
                // Verify-first routing (Phase 2b-ii). null in every session
                // that cannot route — interactive, no invariants, or no
                // KEEP-GREEN assertion to run — which is the same three-way
                // absence `invariants: null` already reports beside it.
                routing: this.verifyFirst?.snapshot() ?? null,
                posiwidLive: this.posiwidLive(),
                // Data only; validated on the ledger (`--signals`) before
                // anything reads it. See `brainFrame`.
                brain: this.brainFrame(),
                // Capped and camelCased on purpose: the live trace grows for
                // the whole session and its own toJSON is snake_case (it
                // mirrors the Rust core byte for byte). A per-turn frame gets
                // the tail and the length, not the array.
                ultrastable: (() => {
                  const fa = this.governance.getFeedbackActions()
                  if (!fa) return null
                  const trace = fa.adaptationTrace
                  // The instance's retained table (a handful of keys, one per
                  // violation pattern — bounded, unlike the trace) and the
                  // stored version it matches; null = nothing stored yet.
                  const kept = this.governance.getRetainedSnapshot()
                  return {
                    retained: kept.retained,
                    retainedVersion: kept.version,
                    traceLength: trace.length,
                    trace: trace.slice(-20).map(e => ({
                      step: e.step,
                      violations: e.violations,
                      from: e.from,
                      to: e.to,
                      strategy: e.strategy,
                      restoredAfter: e.restoredAfter,
                    })),
                    margin: fa.viabilityMargin,
                  }
                })(),
                suggestion: turnReport.stuckTurns > 0 ? 'Model may be stuck — consider changing approach' : null,
              })

              // Emit control signals for dashboard. bestOfNBudget and widenToolSet are data
              // only: nothing acts on them, kept by the owner's decision of 2026-12-03
              // (decision sheet rows 2 and 3, docs/reviews/2026-11-30-unwired-code-decisions.md).
              if (this.governance && process.env.LOCALCODE_VARIETY_CONTROL !== 'false') {
                try {
                  const signals = this.governance.getControlSignals(this.config.temperature ?? 0.7)
                  this.emit({
                    type: 'control.signals',
                    temperatureAdjust: signals.temperatureAdjust,
                    temperature: signals.temperature,
                    bestOfNBudget: signals.bestOfNBudget,
                    widenToolSet: signals.widenToolSet,
                  })
                } catch {}
              }

              // Stream debug log
              try {
                const path = require('path')
                appendCapped(
                  path.join(this.debugDir(), '.cynco-stream.log'),
                  `\n--- Iteration ${i + 1} | tokens=${tokenCount} reasoning=${reasoningTokenCount} stop=${stopReason} ---\n${streamedText}\n`,
                  STREAM_LOG_MAX_BYTES,
                )
              } catch {}
            }
              break
            case 'content_block_start': {
              const block = event.content_block
              if (block?.type === 'tool_use') {
                // Deliberately does NOT emit `tool.start`. It used to, as a
                // preview so the TUI could show the tool name the moment the
                // block began streaming, and `executeOneTool` emitted it again
                // with the real arguments. Same type, same toolId, so no
                // consumer could tell them apart and every one of them counted
                // each call twice: the driver's toolCount and so the ledger's
                // `toolCalls`, AuditLogger.trackToolCall and so session
                // outcomes, and the TUI, which printed each tool twice on
                // screen. A run whose log read 714 calls had made 357.
                //
                // The preview could not be the survivor: its input is `{}`,
                // because no arguments have streamed yet, and the TUI reads
                // `input.file_path` off `tool.start` to caption the matching
                // `tool.complete`.
                if ((block as any).logprobs?.length) this.observeUncertainty('tool', (block as any).logprobs)
                // Partial frames only for a RenderUI call that will actually run:
                // one the model was offered this turn (executeOneTool refuses the
                // rest before the executor) and not a vibe-mode turn.
                const blockId = typeof (block as any).id === 'string' ? (block as any).id : ''
                if ((block as any).name === 'RenderUI' && blockId && !this.vibeMode && this.offeredToolNames?.has('RenderUI')) {
                  this.uiStream = { toolId: blockId, index: event.index, buffer: '', lastEmitMs: 0 }
                } else {
                  this.uiStream = null
                }
              }
              break
            }
            case 'context_budget_warning':
            case 'context_budget_exceeded':
              this.emit({
                type: 'context.warning',
                utilization: event.utilization ?? 0,
                message: `Context ${event.type === 'context_budget_exceeded' ? 'exceeded' : 'warning'}: ${Math.round((event.utilization ?? 0) * 100)}%`,
              })
              break
            case 'memory_data': {
              // Forward memory recall + session context to TUI
              // This arrives before stream tokens (ordering guarantee from callModel.ts)
              this.emit({
                type: 'memory.recalled',
                memories: (event as any).memories ?? [],
                sessionContext: (event as any).sessionContext ?? undefined,
              })
              break
            }
            case 'toolcall_transport': {
              if ((event as any).stage === 'repaired' && (event as any).truncated === true && typeof (event as any).toolId === 'string') this.truncatedToolIds.add((event as any).toolId)
              this.emit({
                type: 'toolcall.transport',
                stage: (event as any).stage,
                toolId: (event as any).toolId,
                toolName: (event as any).toolName,
                detail: (event as any).detail,
              })
              break
            }
          }
        } else if (yielded.type === 'assistant') {
          // Cumulative: callModel yields the turn so far at every
          // content_block_stop. The last one is the turn, pushed once below.
          assistantContent = (yielded as any).message?.content ?? []
          assistantYielded = true
        } else if (yielded.type === 'system' && (yielded as any).subtype === 'api_retry') {
          transportNotice = String((yielded as any).message ?? '')
        }
      }

      // A Stop cancels the provider request, so the stream ends here as often
      // as inside the loop above (callModel returns quietly on an aborted
      // signal — before the first event too, where the check above never ran).
      // The same exit, and before the push and the stream-cut test below: a
      // stopped stream has no message_stop either, and is not a cut.
      if (this.abortController?.signal.aborted) return

      // One assistant message per model call, pushed when the stream has
      // ended — never per yield. Pushing each cumulative yield put a turn of N
      // blocks into history N times, each copy a strict prefix of the next,
      // and sent the provider consecutive assistant messages: the model
      // re-read its own narration and met a tool_use id twice before its one
      // result, and the journal and a project transcript carried the copies
      // (review of 6cb97b4). An abort returns above and leaves the streamed
      // text in `partialAssistantText`, which startProjectSession keeps.
      if (assistantYielded) {
        this.addMessage({
          role: 'assistant',
          content: assistantContent as Message['content'],
        })
        // R2: this journal keeps a receipt for each of these calls, so a resume can tell a
        // call that never started from one that ran (`danglingToolResults`, engine/session/repairTail.ts).
        const callIds = (assistantContent as any[]).filter(b => b?.type === 'tool_use' && typeof b.id === 'string').map(b => b.id as string)
        if (callIds.length > 0) this.journalReceipt({ event: 'listed', ids: callIds })
        this.partialAssistantText = ''
        if (this.project?.chatFile) {
          appendTranscript(this.project.dir, this.project.chatFile, { role: 'assistant', content: assistantContent as TranscriptMessage['content'] })
          // A surface carries the details now (F171), so its [n] count too.
          const text = (assistantContent as any[]).map((b: any) =>
            b.type === 'text' ? b.text : b.type === 'tool_use' && b.name === 'RenderUI' ? JSON.stringify(b.input ?? {}) : '').join('\n')
          const used = citationsUsed(text, this.project.citations)
          if (used.length) this.emit({ type: 'project.citations', chat: this.project.chatFile, turn: this.messages.length, citations: used })
        }
      }

      // Check if model wants to use tools
      let toolUseBlocks = (assistantContent as any[]).filter(
        (b: any) => b.type === 'tool_use'
      )

      // A stream that started and ended without message_stop was cut: the
      // socket went mid-generation and callModel swallowed the (retryable)
      // transport error into an `api_retry` notice and returned, with no
      // stop_reason synthesised. Read as a finished turn — `end_turn` with no
      // tool blocks, or with complete ones that never ran — it drew the "call
      // a tool" nudge or the natural end's summary follow-up, and the next
      // batch end withdrew a surface the page had drawn as "the call did not
      // run", the model never told (review of 6cb97b4). Instead: every
      // streamed call is answered under its own id, every open surface
      // withdrawn with the cut as its reason, and the turn ends through the
      // error path (`session.error` carries the reason), as a non-retryable
      // cut always has.
      if (sawMessageStart && !sawMessageStop) {
        const reason = transportNotice
          ? `the model's reply was cut off by a transport error (${transportNotice})`
          : 'the model\'s reply ended before it was complete (no message_stop)'
        console.log(`[loop] stream cut at iteration ${i + 1}: ${reason}`)
        if (toolUseBlocks.length > 0) this.dropToolBatch(toolUseBlocks, 'stream cut', reason)
        this.closePendingUiSurfaces('stream cut', () => reason)
        throw new Error(reason)
      }

      // Diagnostic: log which tools the model is calling
      if (toolUseBlocks.length > 0) {
        const toolNames = toolUseBlocks.map((b: any) => b.name).join(', ')
        console.log(`[loop] Tool calls: ${toolNames}`)
        // A nudge asks for exactly one thing — "Call a tool now" — so a turn
        // that calls one has answered it, whatever the tool was. Crediting only
        // Edit/Write/MultiEdit/ApplyPatch punished the model for obeying a brief
        // that said MEASURE BEFORE YOU CHANGE: an investigation phase is all
        // Read/Grep/Bash, mutates nothing, and drove the counter to the backstop
        // in three tool-less turns. Stage 11I died that way at turn 46 of 1200,
        // still in its measurement phase, with the job untouched.
        //
        // This cannot revive the echo loop the backstop was built for, because
        // `shouldNudge` requires `noToolsEndTurn`: a model calling tools is never
        // nudged, so the counter never climbs on those turns either. Increment
        // and reset now watch the same event.
        this.unproductiveNudges = 0
      }

      // Fallback: if model output <tool_call> XML text instead of native tool_use blocks,
      // extract tool calls from the text. This happens when native models occasionally
      // fall back to XML-style tool calling mid-conversation.
      if (toolUseBlocks.length === 0 && stopReason === 'tool_use') {
        const textContent = (assistantContent as any[])
          .filter((b: any) => b.type === 'text')
          .map((b: any) => b.text ?? '')
          .join('')
        if (textContent.includes('<tool_call>')) {
          const extractResult = extractSimulatedToolCalls(textContent)
          if (extractResult.toolCalls.length > 0) {
            console.log(`[loop] Extracted ${extractResult.toolCalls.length} XML tool call(s) via simulated extractor`)
            toolUseBlocks = extractResult.toolCalls.map((tc: any) => ({
              type: 'tool_use',
              id: tc.id,
              name: tc.name,
              input: tc.input,
            }))
            this.emit({
              type: 'toolcall.transport',
              stage: 'regex_fallback',
              detail: `extracted ${extractResult.toolCalls.length} call(s) from XML text`,
            })
          }
          // Handle post-validation errors: inject corrective message and re-prompt
          if (extractResult.validationErrors?.length && this._correctionAttempts < 2) {
            this._correctionAttempts++
            const correction = extractResult.validationErrors.join('\n\n')
            this.messages.push({
              role: 'user',
              content: [{ type: 'text', text: `[System] Your tool call was invalid. ${correction}` }],
            })
            console.log(`[loop] Tool call validation failed — re-prompting (attempt ${this._correctionAttempts}/2)`)
            continue // re-prompt
          }
          this._correctionAttempts = 0
        }
        // If still no tool calls found, treat as end_turn
        if (toolUseBlocks.length === 0) {
          console.log(`[loop] stop_reason was tool_use but no tool blocks found — treating as end_turn`)
          stopReason = 'end_turn'
        }
      }

      // Emit context utilization after each model turn.
      // The estimate MUST include the fixed per-request prompt overhead
      // (system prompt + tool schemas) — llama-server evaluates them on every
      // request. 2026-06-12 incident #3: overhead was 15.1k of a 32.8k n_ctx;
      // the messages-only estimate read 54% while the server was rejecting
      // requests at 100%, so the critical path never fired.
      const promptOverheadTokens =
        JSON.stringify(systemPrompt ?? '').length / 4 +
        JSON.stringify(iterationTools ?? []).length / 4
      //
      // The estimate is still a guess, and on the L3-3.3b run it guessed 75%
      // of a request that was 103% (finding n). So where the server has told us
      // what it actually evaluated, that measurement is a floor: the prompt was
      // at least N tokens last request, and the conversation has only grown
      // since. This is a lower bound backed by a measurement, not a second
      // guess calibrated against the first.
      // ...and the floor is the measurement PLUS what has been appended since
      // it was taken. The measurement describes the prompt at message count M;
      // the assistant turn and tool results added after M are unmeasured, and
      // leaving them out is what let a 72% reading precede a 101% request.
      // Finding (r).
      const guessedTokens = promptOverheadTokens + this.estimateMessageTokens()
      const estimatedTokens = promptTokensWithFloor(
        guessedTokens,
        { tokens: this.lastMeasuredPromptTokens, atMessageCount: this.lastMeasuredAtMessageCount },
        this.messages.length,
        this.estimateMessageTokens(this.lastMeasuredAtMessageCount),
      )
      const contextLength = this.config.contextLength ?? 32768
      this.lastContextUsed = Math.round(estimatedTokens)
      this.emit({
        type: 'context.status',
        utilization: Math.min(1, estimatedTokens / contextLength),
        estimatedTokens: Math.round(estimatedTokens),
        contextLength,
        action: estimatedTokens / contextLength > 0.8 ? 'compact' : 'proceed',
        indexMode: process.env.LOCALCODE_HYBRID_SEARCH !== '0' ? 'hybrid' : 'vector',
        indexDegraded: this.indexDegraded ?? false,
        lastQueryMode: this.lastQueryMode ?? undefined,
      })

      // GSD: Context monitor — compact before overflow. A "finish now"
      // warning alone cannot stop overflow when each tool result adds
      // thousands of tokens, so shrink the conversation first.
      let ctxUtilization = estimatedTokens / contextLength
      if (ctxUtilization > 0.80) {
        if (await this.compactNow(`in-loop at ${Math.round(ctxUtilization * 100)}%`, this.abortController?.signal)) {
          ctxUtilization = (promptOverheadTokens + this.estimateMessageTokens()) / contextLength
        }
      }
      if (ctxUtilization > 0.80) {
        // This iteration's calls are not run — a read now could overflow the
        // window — but each is answered with the reason rather than dropped,
        // and a surface it had drawn is withdrawn with it (`dropToolBatch`).
        if (toolUseBlocks.length > 0) {
          this.dropToolBatch(toolUseBlocks, 'context critical', `the context is at ${Math.round(ctxUtilization * 100)}% (critical) — finish now with the smallest possible calls`)
        }
        this.addMessage({
          role: 'user',
          content: [{ type: 'text', text: '[CONTEXT CRITICAL: 80% used] Finish current task NOW. Do not read more files. Write your changes immediately.' }],
        })
        this.governance.onContextCritical(ctxUtilization)
        console.log(`[context] CRITICAL: ${Math.round(ctxUtilization * 100)}% — injected finish warning + algedonic pain`)
        continue
      } else if (ctxUtilization > 0.65) {
        console.log(`[context] WARNING: ${Math.round(ctxUtilization * 100)}% — model should start implementing`)
      }

      // Governance status log
      const govReport = this.governance.getReport()
      console.log(`[governance] status=${govReport.status} s3s4=${govReport.s3s4Balance} tools=${govReport.toolSuccessRate.toFixed(2)} stuck=${govReport.stuckTurns}`)

      // A reply cut at the output cap (F269). The stop used to read as a
      // normal end, so the cut tool calls ran on salvaged arguments (a Write
      // wrote half a file and reported success) and a cut prose reply drew the
      // "call a tool" nudge. Now: a call whose arguments were cut is not run;
      // complete calls run as usual; a cut reply with no call is told so, at
      // most OUTPUT_CAP_NUDGE_LIMIT times, and the turn is let end after that.
      if (stopReason === 'max_tokens') {
        console.log(`[loop] reply cut at the output cap (${this.config.maxOutputTokens} tokens): ${toolUseBlocks.length} tool call(s) in it`)
        const hadCalls = toolUseBlocks.length > 0
        const cut = toolUseBlocks.filter((b: any) => this.truncatedToolIds.has(b.id) && b.name !== 'RenderUI')
        if (cut.length > 0) {
          this.dropToolBatch(cut, 'output cap', `its arguments were cut off at the output limit of ${this.config.maxOutputTokens} tokens, so nothing was run. Send it again in smaller pieces (for a long file: Write a first part, then add the rest with Edit)`)
          toolUseBlocks = toolUseBlocks.filter((b: any) => !cut.includes(b))
        }
        if (toolUseBlocks.length > 0) {
          stopReason = 'tool_use'
        } else if (hadCalls) {
          continue
        } else if (!this.project && !loopOpts?.candidate && outputCapNudges < OUTPUT_CAP_NUDGE_LIMIT) {
          outputCapNudges++
          this.governance.markNudgeInjected()
          this.addMessage({ role: 'user', content: [{ type: 'text', text: outputCapNotice(this.config.maxOutputTokens) }] })
          continue
        }
      }

      // Auto-retry: if the model produced no tool calls despite having tools available,
      // nudge it to use tools. Track consecutive nudges to escalate or give up.
      // One-shot missions finish by emitting a ```json structured outcome —
      // that IS completion; never nudge it back into tool calls
      // (2026-06-12 weekly-digest incident: nudges pushed the model mid-answer
      // back to repeating the same Mfl call until HALT).
      const noToolsEndTurn = toolUseBlocks.length === 0 && stopReason === 'end_turn'
      // An answered question ends its turn once (F297). In a chat with a
      // person, the reply that ends the turn closes the contract the engine
      // inferred for a question, before the nudge and the enforcement below
      // read it: each used to tell a model that had just answered that it was
      // not done, and the answer came a second time after a round of contract
      // calls. Not in an unattended run, where nobody reads the reply and the
      // push is what keeps a mission working, and not in a best-of-N
      // candidate, whose turn is thrown away while the contract is not.
      const answeredQuestion = noToolsEndTurn && !this.project && !this.unattendedActive && !loopOpts?.candidate
        && closeAnswerAssertions(streamedText) > 0
      if (answeredQuestion) console.log(`[contract] The reply closed the question's contract (${streamedText.trim().length} characters)`)
      if (noToolsEndTurn && this.unproductiveNudges >= UNPRODUCTIVE_NUDGE_LIMIT) {
        console.log(`[s2] Nudge backstop: ${this.unproductiveNudges} nudges produced no file change — accepting the model's completion`)
      }
      // Never in a project chat: a prose answer IS the turn's end there, and the
      // "call a tool" re-prompt is contract-shaped. Governance steers (stuck
      // signal, homeostat, steering queue) still run.
      if (!this.project && shouldNudge({
        noToolsEndTurn,
        reasoningTokens: reasoningTokenCount,
        textTokens: tokenCount,
        toolsUsedInSession: toolsUsedInSession.length > 0,
        modelSaysDone: saysDone(streamedText),
        contractComplete: globalContract.isActive() && globalContract.isComplete(),
        producedStructuredOutcome: this.allowedTools != null && /```json/.test(streamedText),
        unproductiveNudges: this.unproductiveNudges,
      })) {
        this.consecutiveNudges++
        this.unproductiveNudges++
        if (this.consecutiveNudges <= 5) {
          const nudgeText = this.allowedTools
            ? `Do not narrate. Either call one of your available tools (${this.offeredToolList()}) to gather missing data, or produce your final structured outcome (the \`\`\`json block) now.`
            : this.consecutiveNudges <= 1
            ? 'Do not describe what you will do. Call a tool now. If you need to read a file, call Read. If you need to write, call Write. If you need to search, call Grep. Act, do not narrate.'
            : this.consecutiveNudges <= 3
              ? `WARNING ${this.consecutiveNudges}: You MUST call a tool. Do not explain, do not plan, do not narrate. Call Read, Write, Edit, Grep, or Bash RIGHT NOW.`
              : 'FINAL WARNING: Call a tool immediately or your turn ends.'
          console.log(`[s2] Nudge ${this.consecutiveNudges}: ${nudgeText.slice(0, 50)}...`)
          if (process.env._TRACE_STEERING === '1') this.traceLastInjected = `nudge${this.consecutiveNudges}`
          this.governance.markNudgeInjected()
          // Push directly and continue — steering queue gets consumed too late (after exit)
          this.addMessage({ role: 'user', content: [{ type: 'text', text: nudgeText }] })
          continue
        } else {
          // Exhausted nudges — inject continuation with original task
          const firstUserMsg = this.messages.find(m => m.role === 'user')
          const originalTask = firstUserMsg?.content?.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('').slice(0, 200) ?? ''
          console.log(`[s2] Nudge exhausted — injecting continuation with original task`)
          this.governance.markNudgeInjected()
          // Reset to 2, not 0: restarts the nudge escalation cycle but keeps
          // nudge cooling engaged — the model is at peak stuckness here, and
          // returning to full temperature would undo the behavioral fix.
          this.consecutiveNudges = 2
          this.addMessage({ role: 'user', content: [{ type: 'text', text: `CONTINUE WORKING. You stopped without finishing. Your original task was: "${originalTask}". Call a tool now to make progress.` }] })
          continue
        }
      }

      // Contract enforcement: don't let the model finish while the contract is
      // incomplete. Fires when the model stops without tool calls, or
      // periodically to catch read-loop evasion.
      const contractActive = globalContract.isActive() && !globalContract.isComplete() && globalContract.isEnforcementEnabled()
      // A truncated turn (max_tokens) is also a stop attempt — without this,
      // the token cap becomes a way to bypass enforcement on a new path.
      const modelStopping = toolUseBlocks.length === 0 && (stopReason === 'end_turn' || stopReason === 'max_tokens')
      // The read-loop evasion probe fires on an iteration that DID call tools
      // — reading in circles is what it looks for — so it is answered after
      // the batch below: the calls run and get their results, then the nudge
      // is appended. It used to `continue` here and drop every call of its
      // iteration unexecuted: no tool result, and a RenderUI surface already
      // drawn on the page withdrawn as "the call did not run" (F175; dashboard
      // transcript 2026-10-11, "Tower design brief").
      const readLoopEvasion = contractActive && i > 0 && i % 8 === 0 && evasionNudges < 3
      if (contractActive && modelStopping) {
        // Only a genuine stop attempt spends the enforcement budget. The
        // periodic evasion probe has its own, so it cannot exhaust enforcement
        // before the model has tried to finish even once.
        globalContract.enforcementRounds++
        if (globalContract.enforcementRounds <= 5) {
          this.addMessage({ role: 'user', content: [{ type: 'text', text: enforcementNudge() }] })
          console.log(`[contract] Enforcement round ${globalContract.enforcementRounds}: ${globalContract.pendingCount()} pending, ${globalContract.failedCount()} failed`)
          continue
        }
        failUnverified()
        return
      }

      if (toolUseBlocks.length === 0 || stopReason !== 'tool_use') {
        // Before exiting: check whether the model ended silently after tool use
        // and if so, queue a summary follow-up to force one more turn.
        // Not in a project chat: the reply is already the user-facing answer.
        // A click on a RenderUI surface that arrived during this turn is the
        // next user turn, here rather than through the busy guard (design A8).
        // Never in a best-of-N candidate: its messages are thrown away, and a
        // click it consumed would vanish with them.
        const clicked = loopOpts?.candidate ? undefined : this.pendingUiActions.shift()
        if (clicked) {
          const clickText = this.uiActionText(clicked)
          console.log(`[genui] ui.action "${clicked.action}" delivered at the turn's end`)
          this.addMessage({ role: 'user', content: [{ type: 'text', text: clickText }] })
          if (this.project?.chatFile) appendTranscript(this.project.dir, this.project.chatFile, { role: 'user', content: [{ type: 'text', text: clickText }] })
          // A new user turn: a FollowUps chip asking to see more options is
          // forced like a typed one, a Button click clears forcing.
          this.setUiForce(clickText, toolDefs.some(t => t.name === 'RenderUI'))
          this.warmImages()
          // A click is a message from outside: the call that answers it is the first of a new turn to the thinking cap.
          this.thinkingCapNewTurn = true
          continue
        }

        // A turn whose only tool drew the answer is a prose answer for the
        // summary nudge: narrating a card under the card is noise. The
        // contract's own tools are not work to summarise either (F298).
        const toolsForSummary = summaryTools(toolsUsedInSession)
        // A question's reply is what was asked for, however short (F298): "There
        // are 18 files in docs/decisions." is 37 characters, under the length
        // this follow-up takes for silence, and it was asked to summarise its
        // tool calls. A reply with no text is still silence.
        const shortAnswer = !this.unattendedActive && !loopOpts?.candidate && isAnswerContract() && streamedText.trim().length > 0
        if (!this.project && !this.vibeMode && !shortAnswer && shouldInjectSummary(streamedText, stopReason, toolsForSummary, summaryInjected)) {
          summaryInjected = true
          console.log(`[s2] Summary follow-up queued`)
          this.emit({ type: 'summary.injected', toolsUsed: Array.from(new Set(toolsUsedInSession)) })
          const summaryMsg = buildSummaryInjectionMessage(toolsForSummary)
          const summaryBlock = summaryMsg.content[0]
          this.steering.followUp(summaryBlock.type === 'text' ? summaryBlock.text : '', 'summary')
        }

        // S2: Check for follow-up messages
        const followUpMsg = this.steering.nextFollowUp()
        if (followUpMsg) {
          console.log(`[s2] Follow-up from ${followUpMsg.source}`)
          this.governance.markNudgeInjected()
          this.addMessage({
            role: 'user',
            content: [{ type: 'text', text: followUpMsg.text }],
          })
          continue
        }

        // Check workflow gate and auto-advance at end of turn
        if (this.workflowEngine.isActive) {
          this.workflowEngine.incrementTurn()
          const phase = this.workflowEngine.currentPhase
          const turnCount = this.workflowEngine.state?.turnCount ?? 0
          const maxTurns = phase?.maxTurns

          // Nudge model when approaching maxTurns in a read-only phase
          if (maxTurns && turnCount === maxTurns - 3) {
            this.addMessage({
              role: 'user',
              content: [{ type: 'text', text: '[System] You are approaching the turn limit for this planning phase. Stop reading and OUTPUT YOUR PLAN NOW as a numbered list of steps. Do not call any more tools — just write out the plan.' }],
            })
          }

          const gateSatisfied = this.workflowEngine.checkGate(stopReason, null)
          if (gateSatisfied) {
            const transitions = phase?.transitions ?? []
            if (transitions.length === 1 && transitions[0] !== 'done') {
              this.workflowEngine.advance(transitions[0])
              this.emit({ type: 'stream.token', text: `\n[Workflow] Phase: ${transitions[0]}\n` })
            }
          }
        }

        // No tool calls — we're done
        this.emit({
          type: 'message.complete',
          messageId: lastMessageId,
          stopReason,
        })
        // Projects mode: the finished chat becomes searchable. Fire-and-forget —
        // indexing must not hold the turn open; a failure is logged.
        if (this.project?.chatFile) {
          const p = this.project, chatFile = this.project.chatFile
          const t = readTranscript(p.dir, chatFile)
          if (t) void ingestChat({ home: p.home, embed: p.embed, embedModel: p.embedModel, emit: p.emit }, p.slug, chatFile, t.header.title, turnsOf(t.messages)).catch(e => console.log(`[projects] chat index failed: ${e instanceof Error ? e.message : String(e)}`))
        }

        // P4.3/4(e): session-level regulator fidelity — the mission driver
        // ingests this into the outcome ledger; the TUI/vibe surfaces consume
        // the event directly. Emitted once per user message: here on the
        // natural end, by runUserMessage on every other exit path (F158).
        this.emitSessionFidelity()

        // Decision logging
        try {
          this.decisionLogger.log({
            timestamp: Date.now(),
            userMessageSummary: this.messages.filter(m => m.role === 'user').pop()?.content?.[0]?.text?.slice(0, 200) ?? '',
            activeWorkflow: this.workflowEngine.state?.workflow.name ?? null,
            contextUsagePercent: estimatedTokens / contextLength,
            toolsCalled: toolsUsedThisTurn,
            toolResults: toolResultsThisTurn,
            modelUsed: this.config.model ?? 'unknown',
            stopReason,
            tokenCount,
            latencyMs: Date.now() - iterationStartMs,
          })
        } catch {}

        return
      }

      // Workflow: count turns and check maxTurns even during tool execution
      if (this.workflowEngine.isActive) {
        this.workflowEngine.incrementTurn()
        const wfPhase = this.workflowEngine.currentPhase
        const wfTurnCount = this.workflowEngine.state?.turnCount ?? 0
        const wfMaxTurns = wfPhase?.maxTurns

        // Nudge 3 turns before maxTurns
        if (wfMaxTurns && wfTurnCount === wfMaxTurns - 3) {
          console.log(`[workflow] Nudging model at turn ${wfTurnCount}/${wfMaxTurns}`)
          this.addMessage({
            role: 'user',
            content: [{ type: 'text', text: '[System] You are approaching the turn limit for this planning phase. Stop reading and OUTPUT YOUR PLAN NOW as a numbered list of steps. Do not call any more tools — just write out the plan.' }],
          })
        }

        // Force phase advance at maxTurns
        if (wfMaxTurns && wfTurnCount >= wfMaxTurns) {
          console.log(`[workflow] Forcing phase advance at turn ${wfTurnCount}/${wfMaxTurns}`)
          const transitions = wfPhase?.transitions ?? []
          if (transitions.length >= 1 && transitions[0] !== 'done') {
            this.workflowEngine.advance(transitions[0])
            this.governance.setWorkflowReadOnlyPhase(false)
            this.emit({ type: 'stream.token', text: `\n[Workflow] Phase: ${transitions[0]} (auto-advanced after planning)\n` })
            this.addMessage({
              role: 'user',
              content: [{ type: 'text', text: '[System] Planning phase complete. You are now in the EXECUTION phase. You have access to Edit, Write, and Bash tools. Execute the task step by step.' }],
            })
          }
        }
      }

      // Execute tool calls and feed results back
      // S1: Group read-only tools for parallel execution
      this.consecutiveNudges = 0
      // One model call's batches are one decision (F178). Per tool per call:
      // the breaker takes one strike (`toolFailedThisCall`), the kill switch one
      // pain between successes (`toolPainedThisCall`), the overuse gate one use,
      // the trust score one success and one failure.
      this.toolFailedThisCall.clear()
      this.toolPainedThisCall.clear()
      this.toolGating.beginCall()
      this.executor.beginModelCall()
      this.toolPictures.clear()
      const toolResults: Message['content'] = []
      const P_READ_ONLY = new Set(['Read', 'Grep', 'Glob', 'Ls', 'ImageView', 'Git'])
      const batches = classifyParallelBatches(toolUseBlocks, P_READ_ONLY)

      for (const batch of batches) {
        if (batch.length > 1) {
          console.log(`[s1] Parallel batch: ${batch.map((b: any) => b.name).join(', ')}`)
          await Promise.all(batch.map(async (block: any) => {
            await this.executeOneTool(block, toolResults, toolsUsedThisTurn, toolResultsThisTurn, toolsUsedInSession)
            this.journalCallResult(block, toolResults)
          }))
        } else {
          await this.executeOneTool(batch[0], toolResults, toolsUsedThisTurn, toolResultsThisTurn, toolsUsedInSession)
          this.journalCallResult(batch[0], toolResults)
        }
      }

      // A RenderUI call that streamed partial frames and then never reached the
      // executor (refused, malformed, denied) still owes the page a terminal
      // frame; the reason is what the model was told (design A2). Every exit
      // that skips a batch answers each of its calls (`dropToolBatch`), so a
      // surface with no result under its id here came through an unknown
      // path: logged, and withdrawn with the one thing that is known.
      this.closePendingUiSurfaces('after the tool batch', toolId => {
        const r = (toolResults as any[]).find(x => x?.tool_use_id === toolId)
        const text = Array.isArray(r?.content) ? r.content.map((c: any) => c?.text ?? '').join(' ') : ''
        if (!text) console.log(`[genui] no tool result under ${toolId} after the batch — an exit skipped this call without answering it`)
        return (text || 'the call did not run').slice(0, 300)
      })

      // Snapshot: track workspace state after tool batch.
      // Re-init if the executor cwd changed since the snapshot was created
      // (user.message with a different project dir, worktree switch, ...).
      const snapCwd = this.executor['cwd']
      if (snapCwd && snapCwd !== this.snapshotCwd) {
        this.initSnapshot(snapCwd)
      }
      await this.trackSnapshotAfterBatch()

      // Add tool results as a user message (OpenAI format for Ollama)
      this.addMessage({
        role: 'user',
        content: toolResults,
      })
      if (this.project?.chatFile) appendTranscript(this.project.dir, this.project.chatFile, { role: 'user', content: toolResults as TranscriptMessage['content'] })
      this.placeToolPictures()

      // The evasion probe decided above, delivered after the results it used
      // to replace. Re-checked: a ContractAssertPass in this batch may have
      // completed the contract.
      if (readLoopEvasion && globalContract.isActive() && !globalContract.isComplete()) {
        evasionNudges++
        if (globalContract.enforcementRounds > 5) {
          failUnverified()
          return
        }
        this.addMessage({ role: 'user', content: [{ type: 'text', text: enforcementNudge() }] })
        console.log(`[contract] Evasion probe ${evasionNudges}: ${globalContract.pendingCount()} pending, ${globalContract.failedCount()} failed`)
      }

      // On-demand tool surfacing: if the model called load_tools this turn,
      // grow the loaded set and append a tool-availability block (Option B —
      // the structured tool array grows next iteration, a bounded prefix break
      // like compaction; the system prompt itself is untouched).
      const requestedLoads: string[] = []
      for (const block of toolUseBlocks as any[]) {
        // A call that was refused as not offered (executeOneTool) surfaces
        // nothing: in a project chat a remembered load_tools/run_skill would
        // otherwise rebuild toolDefs from the coding core set, and a
        // governance-refused one would start a workflow it was denied.
        if (this.offeredToolNames && !this.offeredToolNames.has(block.name)) continue
        if (block.name === 'load_tools' && Array.isArray(block.input?.tools)) {
          for (const n of block.input.tools) if (typeof n === 'string') requestedLoads.push(n)
        }
        // run_skill surfaces the skill's declared tools[] through the same channel.
        if (block.name === 'run_skill' && typeof block.input?.name === 'string') {
          const skill = getSkillByName(block.input.name)
          if (skill) for (const n of skill.frontmatter.tools) requestedLoads.push(n)
          // Workflow-backed skills are phase state machines: instead of treating
          // the SKILL.md body as flat instructions, drive the existing
          // WorkflowEngine (phases + gates). The body was already returned to the
          // model by run_skill's execute; starting the engine here layers the
          // per-phase instruction/tool gating on top. Only start when idle so a
          // run_skill mid-workflow can't clobber an active workflow.
          const wf = getWorkflowForSkill(block.input.name)
          if (wf && !this.workflowEngine.isActive) {
            this.startWorkflow(wf)
          }
        }
      }
      if (requestedLoads.length > 0) {
        const valid = requestedLoads.filter(n => ALL_TOOLS.some(t => t.name === n))
        const added = this.loadedTools.surface(valid)
        if (added.length > 0) {
          // Recompute the offered tool set for subsequent iterations. Mirrors
          // the pre-loop seed (core-or-all + loaded, intersected by workflow +
          // caller-pin). Only `toolDefs` (this method's param) is mutated — the
          // system prompt built before the loop is left untouched (Option B).
          let refreshed = isAllToolsEnabled()
            ? ALL_TOOLS
            : ALL_TOOLS.filter(t => this.loadedTools.has(t.name))
          if (this.workflowEngine.isActive) {
            const allowed = this.workflowEngine.getAllowedTools()
            if (allowed) refreshed = refreshed.filter(t => allowed.includes(t.name))
          }
          if (this.allowedTools) {
            const pinned = new Set(this.allowedTools)
            refreshed = refreshed.filter(t => pinned.has(t.name))
          }
          toolDefs = toToolDefs(refreshed)
          const lines = added.map(name => {
            const tool = ALL_TOOLS.find(t => t.name === name)!
            return `- ${tool.name}: ${tool.description}\n  schema: ${JSON.stringify(tool.inputSchema)}`
          })
          this.addMessage({
            role: 'user',
            content: [{ type: 'text', text: `[tool-availability turn ${i}] Newly loaded tools (callable from now on):\n${lines.join('\n')}` }],
          })
        }
      }

      // Loop back to call model again with tool results
    }

    if (globalContract.isActive() && !globalContract.isComplete()) {
      const unverified = globalContract.resolveUnverified('iteration limit reached — never verified')
      if (unverified.length > 0) {
        console.log(`[contract] UNRESOLVED at iteration limit — failing ${unverified.length} unverified assertion(s)`)
      }
    }
    // Recorded for the reward labeler: reaching here means the loop ended
    // because the budget ran out, not because the model judged the work done.
    this.taskHitIterationLimit = true
    console.warn('[loop] Max iterations reached')
    this.emit({ type: 'stream.token', text: '\n[System] Max tool call iterations reached. Stopping.\n' })
    this.emit({ type: 'message.complete', messageId: '', stopReason: 'max_iterations' })
  }

  /**
   * The conversation as the canonical `types.ts` Message. The loop's private
   * Message type is looser (any content-block shape) so blocks can be assembled
   * in place; everything that leaves the loop — the trajectory recorder, the
   * one-shot runner, the ablation metrics — reads this shape. One cast, here.
   */
  getMessages(): CanonicalMessage[] {
    return [...this.messages] as unknown as CanonicalMessage[]
  }

  startWorkflow(workflow: WorkflowDefinition): void {
    this.workflowEngine.start(workflow)
  }

  cancelWorkflow(): void {
    this.workflowEngine.cancel()
  }

  get activeWorkflow(): string | null {
    return this.workflowEngine.state?.workflow.name ?? null
  }

  getGovernanceReport() {
    return this.governance.getReport()
  }

  getGovernance() {
    return this.governance
  }

  /** Track workspace state after a tool batch; on user-file changes, push an
   *  undo target and emit snapshot.taken (P1.4). Extracted from run() so the
   *  round-trip is testable without driving the model loop. */
  private async trackSnapshotAfterBatch(): Promise<void> {
    await this.ensureSnapshot()
    if (!this.snapshot) return
    try {
      const newHash = await this.snapshot.track()
      if (this.lastSnapshotHash && newHash !== this.lastSnapshotHash) {
        const diff = await this.snapshot.diff(this.lastSnapshotHash, newHash)
        // Filter out index/debug files — only count user code changes
        const userFiles = diff.files.filter((f: any) => !f.path?.includes('.cynco'))
        if (userFiles.length > 0) {
          console.log(`[snapshot] ${userFiles.length} user files changed (${diff.totalAdditions}+ ${diff.totalDeletions}-)`)
          this.governance.onFileProgress(userFiles.length, diff.totalAdditions, diff.totalDeletions)
          this.snapshotUndoStack.push({
            prevHash: this.lastSnapshotHash,
            newHash,
            filesChanged: userFiles.length,
            additions: diff.totalAdditions,
            deletions: diff.totalDeletions,
          })
          this.emit({
            type: 'snapshot.taken',
            hash: newHash,
            prevHash: this.lastSnapshotHash,
            filesChanged: userFiles.length,
            additions: diff.totalAdditions,
            deletions: diff.totalDeletions,
          })
        }
      }
      this.lastSnapshotHash = newHash
    } catch (e) {
      console.log(`[snapshot] Track failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** Revert the most recent write batch to its pre-batch snapshot (P1.4 /undo). */
  async undoLastBatch(): Promise<{ ok: boolean; message: string }> {
    // Check the snapshot BEFORE popping — otherwise a stale entry would be
    // silently discarded while claiming "nothing to undo" (P1.4 review I1).
    if (!this.snapshot) {
      return { ok: false, message: 'Nothing to undo — no tracked write batches this session.' }
    }
    const entry = this.snapshotUndoStack.pop()
    if (!entry) {
      return { ok: false, message: 'Nothing to undo — no tracked write batches this session.' }
    }
    try {
      await this.snapshot.restore(entry.prevHash)
    } catch (e) {
      // Restore failed — put the entry back so the user can retry.
      this.snapshotUndoStack.push(entry)
      return { ok: false, message: `Undo failed: ${e instanceof Error ? e.message : String(e)}` }
    }
    // The workspace IS reverted at this point. A re-track failure must not be
    // reported as an undo failure (P1.4 review M1) — tolerate it and move on.
    try {
      this.lastSnapshotHash = await this.snapshot.track()
    } catch (e) {
      console.log(`[snapshot] Re-track after undo failed: ${e instanceof Error ? e.message : String(e)}`)
      // Best available truth: the workspace now matches the restored snapshot.
      this.lastSnapshotHash = entry.prevHash
    }
    this.emit({ type: 'snapshot.restored', hash: entry.prevHash, filesChanged: entry.filesChanged })
    return { ok: true, message: `Reverted last write batch (${entry.filesChanged} files, +${entry.additions}/-${entry.deletions}).` }
  }

  getExecutor() {
    return this.executor
  }

  /**
   * Re-root the entire loop at a new project directory: tool executor,
   * LSP diagnostics, and the governance workspace snapshot. Called when a
   * user.message arrives with a different cwd so everything (not just the
   * executor) points at the directory the user is actually working in.
   */
  setCwd(cwd: string): void {
    this.executor.setCwd(cwd)
    this.lspManager.setCwd(cwd)
    if (cwd !== this.snapshotCwd) this.initSnapshot(cwd)
  }

  getFileTracker() {
    return this.fileTracker
  }

  /**
   * How many files this loop has modified since it was built, in every conversation it held,
   * each counted once: the `filesChanged` of a governance session row. Each conversation has a
   * tracker of its own (R1); this keeps that recorded number what it was when one tracker was
   * carried from conversation to conversation.
   */
  modifiedFileCount(): number {
    return new Set([...this.filesModifiedEarlier, ...this.fileTracker.getModifiedFiles()]).size
  }

  /** Before the tracker of the conversation being left is let go. */
  private keepModifiedFileCount(): void {
    for (const f of this.fileTracker.getModifiedFiles()) this.filesModifiedEarlier.add(f)
  }

  /**
   * A new commit landed in the workspace: the calls-since-commit counter and the
   * notice's once-per-threshold memory both start again.
   */
  observeCommit(): void {
    this.callsSinceCommit = 0
    this.commitPressureNotifiedAt = 0
  }

  /**
   * Account one tool call against the commit-pressure counter, reading HEAD to
   * see whether the workspace has moved.
   *
   * HEAD is polled rather than parsed out of the Bash command, because the wave
   * commits with whatever git incantation it likes — `git commit`, `commit -am`,
   * an alias, a script — and a commit that lands is a fact about the repo, not
   * about the string that produced it. The poll costs one `git rev-parse`
   * (~21 ms measured on this machine) per tool call, which is ~37 s across a
   * 1,800-call mission: 0.2% of a six-hour run, for the only reading that cannot
   * be fooled.
   *
   * Called at the TOP of executeOneTool so it runs on every attempted call,
   * including the ones that return early (malformed arguments, denied approval).
   * A refused call is still a call the run spent, and the ledger counts it too.
   */
  private accountCommitPressure(): void {
    const head = this.readGitHead()
    if (head && head !== this.lastCommitHead) {
      const previous = this.lastCommitHead
      this.lastCommitHead = head
      const firstSeen = !this.seenHeads.has(head)
      this.seenHeads.add(head)
      // The first reading is the baseline, not delivery. Task 2 of this plan hit
      // the mirror-image bug driver-side, where the dispatch baseline was
      // counted as a commit and every mission would have read `commits: 1`.
      //
      // Beyond that, a moved HEAD is not a commit. Stage 11I's fourth attempt
      // checked the base out in the live worktree and then checked master back
      // out; both moves read as delivery and each zeroed the clock, so 161
      // calls passed on an untouched tree without one notice (F110). These
      // repositories are also known to have an external process that switches
      // branches mid-run, so the clock could be reset by something the model
      // never did.
      //
      // Delivery is a HEAD we have never seen that descends from the one it
      // replaced. Both halves are load-bearing: ancestry alone still accepts
      // the return leg of a round trip, because the tip genuinely does descend
      // from the base; novelty alone still accepts a checkout to an older
      // commit this run happens not to have visited yet.
      if (previous !== null && firstSeen && this.isAncestor(previous, head)) {
        // Same fact, two clocks: the commit-pressure notice's and the mission
        // homeostat's `callsSinceCommit` essential variable.
        this.missionInvariants?.observeCommit()
        this.observeCommit()
        return
      }
    }
    this.callsSinceCommit++
  }

  private readGitHead(): string | null {
    try {
      const { execSync } = require('child_process')
      return execSync('git rev-parse HEAD', {
        cwd: this.executor['cwd'],
        stdio: ['pipe', 'pipe', 'pipe'],
        env: harnessGitEnv(process.env),
      }).toString().trim()
    } catch {
      return null
    }
  }

  /**
   * Whether the workspace holds no modified TRACKED file, or null if git could
   * not be read. Untracked entries are ignored deliberately: a run that has
   * only written a scratch probe has not changed the product, and Stage 11I's
   * second attempt spent 300 calls rewriting one untracked probe.py while the
   * tracked tree never moved.
   *
   * Read only when the commit-pressure notice is about to fire, so this costs
   * one `git status` per 150 tool calls rather than one per call.
   */
  /**
   * Whether `ancestor` is reachable from `descendant`. Runs only when HEAD has
   * actually moved, which is rare, so it costs nothing on the common path.
   *
   * Both arguments are checked against a hex pattern before reaching a shell:
   * they come from `git rev-parse` today, but this builds a command string and
   * a future caller passing a branch name must not be able to smuggle one.
   */
  private isAncestor(ancestor: string, descendant: string): boolean {
    const sha = /^[0-9a-f]{7,40}$/
    if (!sha.test(ancestor) || !sha.test(descendant)) return false
    try {
      const { execSync } = require('child_process')
      execSync(`git merge-base --is-ancestor ${ancestor} ${descendant}`, {
        cwd: this.executor['cwd'],
        stdio: ['pipe', 'pipe', 'pipe'],
        env: harnessGitEnv(process.env),
      })
      return true
    } catch {
      // Non-zero exit means "not an ancestor", which is the answer, not a fault.
      return false
    }
  }

  private readTreeIsClean(): boolean | null {
    try {
      const { execSync } = require('child_process')
      const out = execSync('git status --porcelain', {
        cwd: this.executor['cwd'],
        stdio: ['pipe', 'pipe', 'pipe'],
        env: harnessGitEnv(process.env, { repo: this.executor['cwd'] }),
      }).toString()
      const tracked = out.split('\n').filter((l: string) => l.trim() && !l.startsWith('??'))
      return tracked.length === 0
    } catch {
      return null
    }
  }

  /**
   * Close the task: persist the conversation as training corpus, then label it.
   * Called from handleUserMessage's finally, so it runs on every exit path.
   * Idempotent — endTask clears the recorder's active task.
   */
  /**
   * A trajectory failure must not take the turn down with it — but it must not
   * be invisible either. Silence here means the training corpus quietly stops
   * being written while the session looks healthy, and every reward computed
   * afterwards rests on nothing. Reported once per task, since recordTurn runs
   * on every tool call and a repeating fault would otherwise flood the log.
   */
  private onTrajectoryError(stage: string, e: unknown): void {
    if (this.trajectoryErrorLogged) return
    this.trajectoryErrorLogged = true
    console.error(`[trajectory] ${stage} failed — this task will not be recorded for training: ${e}`)
  }

  /**
   * Close whatever task is still open. finalizeTrajectory runs from
   * handleUserMessage's finally, which does not run when the process dies
   * mid-task — so every restart during a live task left a trajectory on disk
   * with no reward label, and an unlabeled trajectory is invisible to the
   * dataset builder. Shutdown calls this. The label will usually be degenerate,
   * since an interrupted task has no outcome evidence, and that is the correct
   * answer rather than a loss.
   */
  finalizeOpenTask(): Promise<void> {
    return this.finalizeOnce()
  }

  private async finalizeTrajectory(): Promise<void> {
    const recorder = getTrajectoryRecorder()
    if (!recorder || !recorder.taskId) return

    const taskId = recorder.taskId
    const turns = recorder.turnIdx ?? 0

    // The conversation snapshot is a separate artifact from the turn log, which
    // is already on disk. Bailing out when the snapshot cannot be written left
    // the task unlabeled, and an unlabeled trajectory is invisible to the
    // dataset builder — the turns are lost over a failure in something else.
    recorder.endTask(this.getMessages())

    // Named rather than passed inline so it can be persisted alongside the
    // reward. Finding (z): this object was built here, consumed once and
    // dropped, which made every reward record permanent — when a labeler bug
    // was found the row could only be kept wrong or thrown away, and sixteen
    // labeler fixes in three days threw the corpus away sixteen times.
    const outcome: TaskOutcomeInput = {
      testObservations: this.taskTestObservations,
      commandObservations: this.taskCommandObservations,
      // F43. This used to read `isActive() ? {…} : null`, which erased every
      // contract `resolveUnverified` had just force-failed — that call
      // deactivates the contract on purpose, so the next task cannot inherit
      // it, and the deactivation took the failures with it. A run that verified
      // nothing then recorded the same `contract: null` as a run that was never
      // given a specification, and scored higher than one that failed honestly.
      contract: contractFactsFrom(globalContract.snapshot()),
      git: await collectGitFacts(this.executor['cwd'], this.taskGitBaseSha),
      trackedModifiedFiles: this.fileTracker.getModifiedFiles(),
      baselineDirty: this.taskBaselineDirty,
      // resetForNewTask() runs at the START of runUserMessage, so the counter still
      // holds the finished task's value here. Hardcoding 0 would permanently
      // disable the -0.5 stuck penalty — a fabricated measurement of exactly
      // the kind this pipeline repair exists to remove.
      stuckTurns: this.governance?.getStuckCount() ?? 0,
      turns,
      hitIterationLimit: this.taskHitIterationLimit,
      endedInEngineError: this.taskEndedInEngineError,
    }

    const components = buildComponents(outcome)
    const reward = finalizeTask(taskId, turns, components, recorder.rewardDir, outcome)
    // F52: say DEGENERATE out loud. The number is written either way, and a
    // number in a log is read as a verdict — Gilded Wave 10's crash printed
    // "reward -0.006 (32 turns)" for a run llama-server had killed, and that
    // line was read, correctly on its face and wrongly in fact, as the corpus
    // having been taught that an interrupted run is a bad run. The row was
    // already excluded; nothing but the log said so. A label whose exclusion is
    // invisible is one an operator has to go and check, and checking is exactly
    // what a log line is supposed to save.
    console.log(`[trajectory] Labeled ${taskId}: reward ${reward.reward.toFixed(3)} (${turns} turns)` +
      (reward.degenerate ? ' — DEGENERATE, excluded from the training corpus (no outcome evidence, or the run was cut short)' : ''))

    // The learning loop's decision episode (engine/learning/CLAUDE.md): nothing unless LOCALCODE_LEARNING=observe and
    // the owner's policy names this project or folder. It holds no text; the snapshot above is the conversation.
    try {
      if (learningMode() !== 'off') {
        const scope = scopeOf({ projectSlug: this.project?.slug ?? null, cwd: this.executor['cwd'] })
        const recorded = recordTaskEnd({
          taskId, sessionId: this.sessionId, scope, provider: this.config.provider ?? 'unknown', model: this.config.model ?? 'unknown',
          adapter: null, harnessVersion: promptVersion(isHouseConductEnabled()), reward, at: new Date().toISOString(),
        }, { home: cyncoHome() })
        console.log(`[learning] ${recorded ? `Episode recorded for ${taskId}` : `Not recorded: this ${scope.split(':')[0]} is not in the learning policy`}`)
      }
    } catch (e) {
      console.error(`[learning] The episode of ${taskId} was not recorded: ${e instanceof Error ? e.message : e}`)
    }
  }

  /** Which compaction of this loop the next one is: with the session, its episode's id. */
  private compactionSeq = 0

  /**
   * The learning loop's record of an applied compaction (engine/learning/CLAUDE.md, Proof B): the exact prompt the
   * summarizer saw and its summary, secrets redacted before anything is kept, only when LOCALCODE_LEARNING=observe and
   * the owner's policy names this scope. Its failure is logged and costs the compaction nothing.
   */
  private recordCompactionEpisode(asked: { prompt: string; summary: string; adapter: string | null } | null): void {
    const seq = this.compactionSeq++
    if (!asked || learningMode() === 'off') return
    try {
      const id = recordCompaction({
        sessionId: this.sessionId, taskId: getTrajectoryRecorder()?.taskId ?? 'none',
        scope: scopeOf({ projectSlug: this.project?.slug ?? null, cwd: this.executor['cwd'] }), seq,
        input: redactSecretValues(asked.prompt), summary: redactSecretValues(asked.summary),
        harnessVersion: promptVersion(isHouseConductEnabled()),
        route: { provider: this.config.provider ?? 'unknown', model: this.config.model ?? 'unknown', adapter: asked.adapter },
        at: new Date().toISOString(),
      }, { home: cyncoHome() })
      console.log(`[learning] ${id ? `Compaction episode recorded (${seq})` : 'Compaction not recorded: this scope is not in the learning policy'}`)
    } catch (e) {
      console.error(`[learning] The compaction episode was not recorded: ${e instanceof Error ? e.message : e}`)
    }
  }

  /** The active session journal (for session-end markers). */
  getJournal(): JSONLStore {
    return this.journal
  }

  /** The active session id (for AWM learning promotion at session end). */
  getSessionId(): string {
    return this.sessionId
  }

  /** GSD→VSM: Report verification outcome as algedonic signal. */
  reportVerification(passed: boolean, details?: string): void {
    this.governance.onVerificationResult(passed, details)
  }

  /** GSD→VSM: Report context exhaustion as algedonic signal. */
  reportContextCritical(utilization: number): void {
    this.governance.onContextCritical(utilization)
  }

  /**
   * Record one tool outcome in both the per-turn array governance reads and the
   * rolling session window S5's rules read.
   *
   * One write path on purpose. The alternative — a second `push` beside each of
   * the eight existing ones — is exactly the arrangement that let
   * `recentToolResults` sit empty in the first place: the ninth site would have
   * been added to one list and not the other, and the rules that read it would
   * have gone quietly back to being unreachable.
   *
   * A denial counts as not-success. Nothing ran, so it is not a tool *error* —
   * but every rule reading this field is asking "is this tool getting the model
   * anywhere", and a call the engine refused three times running is the
   * clearest available no. The distinction that matters (a refusal is evidence
   * about the model, not the environment) is carried on the governance side by
   * `governanceDenial`, which is where the algedonic channel reads it.
   */
  private recordToolOutcome(
    toolName: string,
    outcome: 'success' | 'failure' | 'denied',
    turnResults: ('success' | 'failure' | 'denied')[],
  ): void {
    turnResults.push(outcome)
    this.recentToolOutcomes.push({ tool: toolName, success: outcome === 'success' })
    if (this.recentToolOutcomes.length > RECENT_TOOL_WINDOW) this.recentToolOutcomes.shift()
  }

  /**
   * The window S5 reads. A copy: a rule that mutated this would be rewriting
   * the history the next rule is about to judge.
   */
  getRecentToolResults(): { tool: string; success: boolean }[] {
    return this.recentToolOutcomes.map(r => ({ ...r }))
  }

  private async executeOneTool(
    block: any,
    toolResults: Message['content'],
    toolsUsedThisTurn: string[],
    toolResultsThisTurn: ('success' | 'failure' | 'denied')[],
    toolsUsedInSession: string[],
  ): Promise<void> {
    const toolId = block.id ?? randomUUID()
    const toolName = block.name ?? 'unknown'
    const toolInput = block.input ?? {}

    console.log(`[loop] Executing tool: ${toolName}`)

    // Count this call against the commit-pressure clock before any of the early
    // returns below can skip it. Read by runModelLoop's notice block.
    this.accountCommitPressure()
    this.toolCallsTotal++

    // ─── P1.8 repair ladder: malformed arguments ─────────────────────
    // The transport marked this call's arguments unparseable (JSON.parse and
    // jsonrepair both failed). Never execute, never silently drop: feed the
    // parse error back as a synthetic tool result so the model re-issues the
    // call (one bounded retry), then surface to the ledger and move on.
    if (isMalformedInput(toolInput)) {
      this._malformedToolCalls++
      const raw = String((toolInput as any).raw ?? '').slice(0, 500)
      const parseError = String((toolInput as any).error ?? 'unparseable JSON')
      const exhausted = this._malformedToolCalls > 1
      const stage = exhausted ? 'discarded' : 'retried'
      console.log(`[toolcall] Malformed args for ${toolName} (${stage}): ${parseError}`)
      this.emit({ type: 'toolcall.transport', stage, toolId, toolName, detail: parseError })
      // Note: the counter spans tools — a second consecutive malformed call is
      // discarded even if it targets a different tool (model-level health).
      const msg = exhausted
        ? `Tool call "${toolName}" was not executed: its arguments were not valid JSON ` +
          `(${parseError}). Repeated malformed tool calls — this call has been dropped. ` +
          `Proceed with a different approach: state your next step in plain text or ` +
          `call a tool with simple, valid JSON.`
        : `Tool call "${toolName}" was not executed: its arguments were not valid JSON. ` +
          `Parse error: ${parseError}. Offending arguments: ${raw} — ` +
          `Re-issue the tool call with valid JSON arguments.`
      this.emit({ type: 'tool.start', toolId, toolName, input: {} })
      this.emit({ type: 'tool.complete', toolId, toolName, result: msg, isError: true })
      toolResults.push({
        type: 'tool_result',
        tool_use_id: toolId,
        content: [{ type: 'text', text: msg }],
        is_error: true,
      })
      toolsUsedThisTurn.push(toolName)
      this.recordToolOutcome(toolName, 'failure', toolResultsThisTurn)
      toolsUsedInSession.push(toolName)
      // The commit-pressure clock above already counted this call; the mission
      // invariants must count it too or the two clocks drift apart on a run that
      // emits malformed arguments. `accountInvariants` is declared further down
      // (after the early returns), so observe directly — same call, same
      // arguments, isError=true because nothing was executed.
      this.missionInvariants?.observeCall(toolName, toolInput, true)
      // ...and so must the verify-first router, for the same reason: an open
      // routing entry's outcome is "what the next call was", and a call that
      // never parsed is still what the model did next.
      this.verifyFirst?.observeCall(classifyCall(toolName, toolInput, true), this.toolCallsTotal)
      this.accountToolClass(toolName, toolInput, true)
      toolAudit()?.refused({ src: 'tool', by: 'loop', tool: toolName, input: toolInput, cwd: this.executor['cwd'], reason: msg })
      return
    }
    // Healthy parse: reset the bounded-retry counter.
    this._malformedToolCalls = 0

    // One-time: hydrate grounding intervention success rates from prior sessions.
    if (!this.groundingRatesLoaded) {
      loadInterventionRates(this.governance.getInterventionTracker())
      this.groundingRatesLoaded = true
    }

    /**
     * Tell governance a call was refused before it ran.
     *
     * Every refusal below returns early (through `refuseCall`), ahead of the single
     * onToolResult() at the end of this method — so a turn in which every call was
     * refused looked, to governance, like a turn in which nothing happened.
     * Measured on the livelocked L3-3.2b run: 202 refused Reads, and the report
     * still read `tools=0.95 stuck=0` while no progress was being made at all.
     *
     * A refusal is the strongest evidence of no progress there is, because the
     * call provably did not run. Recording it puts the call's fingerprint in front
     * of stuck detection, so a model that keeps re-emitting something the engine
     * keeps refusing climbs toward the halt at 15 instead of looping to the
     * iteration cap. Latency is 0 — nothing executed, and inventing a duration
     * would put a made-up number into the success-rate window.
     *
     * `governanceDenial` keeps that climb pointed at stuck detection and away
     * from the algedonic kill switch, which halts at FIVE consecutive pain
     * signals. Without the flag, governance's own refusals were the pain, and
     * the halt at 5 fired three times sooner than the halt at 15 this comment
     * describes — measured 2026-07-28, five read-loop denials ended a Gilded
     * run mid-edit. See AlgedonicIntegration.recordToolResult.
     */
    /** The audit's record of a call the loop refused before the executor saw it (F242). */
    const auditDenied = (reason: string) => toolAudit()?.refused({
      src: 'tool', by: 'loop', tool: toolName, input: toolInput, cwd: this.executor['cwd'], reason })
    const recordDenial = () => this.governance.onToolResult(
      toolName, false, 0, undefined, toolInput, { governanceDenial: true })

    /**
     * A refused call is still a call the run spent, so it advances the pacing
     * clocks exactly like an executed one: from `refuseCall`, before governance
     * hears of it, and once with the real outcome after execution. Without it a run
     * could sit at the edit-gap cap being denied forever while the counter the
     * denial quotes never moved — and the denial ledger's `nextCallClass`, which
     * is the whole outcome record, is only filled in by the NEXT observeCall.
     */
    const accountInvariants = (isError: boolean) => {
      this.missionInvariants?.observeCall(toolName, toolInput, isError)
      // Same call, same classifier, same outcome question: a routing entry's
      // `nextCallClass` is filled by the NEXT call, exactly as a denial's is.
      // The call index is passed so the routed call's own accounting cannot
      // close its own entry — the revert branch verifies before this runs and
      // the executed-edit branch after it, so ordering alone cannot say.
      this.verifyFirst?.observeCall(classifyCall(toolName, toolInput, isError), this.toolCallsTotal)
    }
    // A call that never executed (denied, blocked, refused) is one call for
    // the invariants AND one `denied-or-error` for the POSIWID/identity
    // counters. The executed path accounts for itself further down, where
    // `countsAsFailure` has already excluded a red test run.
    const accountDenied = () => { accountInvariants(true); this.accountToolClass(toolName, toolInput, true) }

    /**
     * The one answer to a call the loop refuses before the executor sees it, and the whole account of
     * it: the page, the model, the audit, the pacing clocks, governance and the turn's outcome. Until
     * 2026-12-19 each of the seven refusals below wrote this out for itself, and every step added
     * since (governance's record, the clocks, the audit) had to find all of them. `told` is what the
     * model reads; `shown` is what the page and the audit keep when that is another sentence; `began`
     * says the page has already heard `tool.start`. Pinned for every refusal by refusedCalls.test.ts.
     */
    const refuseCall = (told: string, opts: { shown?: string; began?: boolean } = {}): void => {
      const shown = opts.shown ?? told
      if (!opts.began) this.emit({ type: 'tool.start', toolId, toolName, input: toolInput })
      this.emit({ type: 'tool.complete', toolId, toolName, result: shown, isError: true })
      toolResults.push({
        type: 'tool_result',
        tool_use_id: toolId,
        content: [{ type: 'text', text: told }],
        is_error: true,
      })
      toolsUsedThisTurn.push(toolName)
      auditDenied(shown)
      accountDenied()
      recordDenial()
      this.recordToolOutcome(toolName, 'denied', toolResultsThisTurn)
      toolsUsedInSession.push(toolName)
    }

    // Hard tool pin (one-shot/unattended runs): enforce allowedTools at
    // execution time too — simulated-mode models can hallucinate tools that
    // were never offered in the prompt, and approveAll would run them.
    if (this.allowedTools && !this.allowedTools.includes(toolName)) {
      console.log(`[loop] BLOCKED (not in allowedTools): ${toolName}`)
      const msg = `Tool "${toolName}" is not available in this run. Available tools: ${this.offeredToolList()}.`
      return refuseCall(msg)
    }

    // S5 live restriction: the model can keep calling a tool it saw earlier in
    // history even after a stuck-loop restriction removed it from the prompt —
    // 2026-06-12 replay looped WebSearch to stuck=15 this way. Enforce the
    // per-iteration offered set, with feedback telling the model what it CAN
    // use.
    //
    // Not conditioned on `allowedTools`. It used to be, and `allowedTools` is
    // the caller pin — set for harness and mission runs, null in an interactive
    // session. So the one gate that makes a governance restriction survive the
    // model's memory of earlier turns was live only in the runs that already had
    // a pin enforced one branch above, and dead in the runs a human is actually
    // sitting in front of. `offeredToolNames` is assigned every iteration in
    // every run mode, so nothing but that conjunct was keeping it out of TUI
    // sessions.
    //
    // The prompt-time narrowing is not a substitute: it controls what the model
    // is OFFERED, and this controls what it can EXECUTE. A tool named from
    // conversation history was never offered this turn and reaches here anyway.
    if (this.offeredToolNames && !this.offeredToolNames.has(toolName)) {
      console.log(`[loop] BLOCKED (not offered this turn): ${toolName}`)
      const msg = `Tool "${toolName}" is not available this turn (governance restricted the tool set). ` +
        `Available tools: ${[...this.offeredToolNames].join(', ')}. ` +
        `Use one of those, or produce your final answer from what you already know.`
      return refuseCall(msg)
    }

    // ─── Generative-UI forcing: a choice is drawn, not asked ───────
    // While the user's request to see options is unmet (uiForce), AskUser
    // would put the options in an ask card instead of a surface — the likely
    // pick when a call is forced. Not executed and not counted against the
    // tool: the result tells the model what to draw.
    if (this.uiForce && toolName === 'AskUser' && this.offeredToolNames?.has('RenderUI') && this.renderUiScoped()) {
      const msg = 'Not asked: the user asked to see this drawn. Call RenderUI instead — a Card per option with a Button to choose it ' +
        '(a Badge on the one you recommend), and your question as a Text line inside the surface.'
      console.log('[genui] AskUser redirected to RenderUI while the request to see options is unmet')
      this.emit({ type: 'tool.start', toolId, toolName, input: toolInput })
      this.emit({ type: 'tool.complete', toolId, toolName, result: msg, isError: false })
      toolResults.push({ type: 'tool_result', tool_use_id: toolId, content: [{ type: 'text', text: msg }] })
      toolsUsedThisTurn.push(toolName)
      toolsUsedInSession.push(toolName)
      auditDenied(msg)
      return
    }

    // ─── Commit scope guard ────────────────────────────────────────
    // Prevention, not a rescue: a commit is hard to reverse once made, and an
    // unattended run runs with approveAll so nothing else will stop it.
    const commitVerdict = checkCommitScope(toolName, toolInput)
    if (!commitVerdict.allowed) {
      console.log(`[commit-scope] BLOCKED ${toolName}: repo-wide staging`)
      return refuseCall(commitVerdict.reason!)
    }

    // ─── Mission invariants (S3 terms) ─────────────────────────────
    // Placed after the commit-scope guard and before the read-loop gate: the
    // two above it are about what the call IS, this one is about what the run
    // has SPENT, and the read-loop gate below it regulates the same inspection
    // traffic on a much shorter horizon. Null in every interactive session.
    if (this.missionInvariants) {
      const inv = this.missionInvariants.evaluate(toolName, toolInput)
      if (inv.kind === 'deny') {
        console.log(`[invariant] DENIED ${toolName} (${inv.invariant})`)
        // Verify-first (Phase 2b-ii): a refused revert is still refused — the
        // identity is not negotiable and this branch returns exactly as it did
        // — but the refusal now carries the one fact that decides what to do
        // instead. Green: there is nothing to undo, commit. Red: fix forward,
        // and here are the failing lines. Only `revert` routes; the pacing
        // denials already quote the counter they are about.
        //
        // `tool.start` is emitted FIRST, before the routed run: KEEP-GREEN is a
        // real test command and the refusal can now take minutes to compose. A
        // dashboard or TUI that had not yet been told the call began would show
        // nothing at all for that whole span — the engine looks hung exactly
        // when it is doing the most work.
        this.emit({ type: 'tool.start', toolId, toolName, input: toolInput })
        let message = inv.message
        if (inv.invariant === 'revert' && this.verifyFirst) {
          const v = await this.verifyFirst.verify(
            this.executor['cwd'], this.toolCallsTotal, 'revert', this.lastToolEntropy)
          const sentence = verifySentence(v)
          console.log(`[verify-first] revert refusal informed by KEEP-GREEN: ${v.outcome} (${v.ms} ms)`)
          if (sentence) message = `${inv.message}\n${sentence}`
        }
        return refuseCall(message, { began: true })
      }
    }

    // ─── Read-loop gate ────────────────────────────────────────────
    // Deny redundant / stalled reads at execution time so the model is forced
    // to act or stop, instead of reading itself into the context-bloat timeout.
    const readLoopVerdict = this.readLoopGate.evaluate(toolName, toolInput)
    let readLoopRelented: string | null = null
    if (readLoopVerdict.kind === 'escalate') {
      // The model has confidently re-emitted a gate-disabled read past the
      // escalation threshold (reasoning/action divergence). Break the attractor
      // by deflating the poisoned context — remove the certified-redundant
      // Read+DENIED pairs — before the next model call.
      console.log(`[read-loop] ESCALATE ${toolName}`)
      const verdict = this.toolDivergence.check({
        tool: toolName,
        entropy: this.lastToolEntropy ?? 0,
        isDisabled: this.readLoopGate.isDisabled(toolName, toolInput),
      })
      const before = this.messages.length
      this.messages = pruneRedundantReads(this.messages, new Set(readLoopVerdict.signatures), readSignature)
      const prunedMessages = before - this.messages.length
      this.dashboardBroadcast?.({
        type: 'brain.toolDivergence',
        tool: toolName,
        prunedMessages,
        signatures: readLoopVerdict.signatures,
        entropy: verdict.entropy,
        floor: verdict.floor,
        diverged: verdict.diverged,
      })
      const divTask = getTrajectoryRecorder()
      if (divTask?.taskId) {
        this.brainRecorder.recordDivergence(divTask.taskId, divTask.turnIdx, { ...verdict, prunedMessages })
      }
      this.emit({ type: 'governance.alert', severity: 'warn', message: `[context-hygiene] Broke a ${toolName} attractor: pruned ${prunedMessages} redundant re-read messages.`, source: 'read-loop' })
      console.log(`[context-hygiene] pruned ${prunedMessages} messages to break ${toolName} attractor`)
      // ...and then SERVE the read. Pruning alone made this worse: it deletes the
      // Read+DENIED pairs, which are the model's only evidence that reading is
      // blocked, so it re-emits the same read as if fresh and loops forever. The
      // denial also told the model to "call Edit instead" while withholding the
      // bytes Edit needs to build an exact `old_string`. Past this threshold the
      // model has demonstrated it cannot proceed without this content, so the
      // gate stops refusing and downgrades to a warning.
      readLoopRelented = `[read-loop] You have requested this repeatedly, so here it is — but you have now read it more than once without making a change. Use it: call Edit or Write, or end your turn if the task is done.`
    }
    if (readLoopVerdict.kind === 'deny') {
      console.log(`[read-loop] DENY ${toolName}`)
      if (process.env._TRACE_STEERING === '1') this.traceLastInjected = 'readLoopGate-deny'
      return refuseCall(readLoopVerdict.message)
    }
    const readLoopWarn = readLoopVerdict.kind === 'warn' ? readLoopVerdict.message : readLoopRelented

    // Vibe Guardian: check risk level before execution
    const { classifyRisk, describeRisk } = await import('./guardianRules.js')
    const risk = classifyRisk(toolName, toolInput)
    const expertise = this.config.expertise ?? 'advanced'

    if (expertise === 'beginner' && risk === 'dangerous') {
      // Auto-block dangerous actions for beginners
      const riskDesc = describeRisk(toolName, toolInput, risk)
      console.log(`[guardian] BLOCKED (dangerous, beginner): ${toolName}`)
      this.emit({ type: 'tool.start', toolId, toolName, input: toolInput })
      this.emit({ type: 'stream.token', text: `\n[Guardian] Blocked: ${riskDesc}\nThe AI has been asked to find a safer approach.\n` })
      return refuseCall(`This action was blocked by the safety guardian: ${riskDesc}. Find a safer way to accomplish this.`, { shown: `BLOCKED: ${riskDesc}`, began: true })
    }

    if (expertise === 'beginner' && risk === 'risky') {
      // Warn via approval request for risky actions
      const riskDesc = describeRisk(toolName, toolInput, risk)
      console.log(`[guardian] WARNING (risky, beginner): ${toolName}`)
      this.emit({
        type: 'approval.request',
        requestId: toolId,
        toolName,
        description: riskDesc,
        risk: 'medium',
      })
      // For now, proceed with execution (full approval flow requires async wait)
      // TODO: wire into approval response system for actual blocking
    }

    // ─── Grounding gate ────────────────────────────────────────────
    // Fire the moment an edit resolves a multi-source concept (e.g. "happiness")
    // to a non-authoritative plain field instead of its *_system source of truth.
    // Validated retrospectively at 100% precision / 86% recall on city-yield-consumers.
    // `_ABLATION_GROUNDING_DISABLED=1` turns this gate into a no-op so its causal
    // contribution can be isolated in an A/B run, independent of the broader VSM
    // ablation flag (the rest of governance can be held constant in both arms).
    if (
      (toolName === 'Edit' || toolName === 'Write' || toolName === 'MultiEdit') &&
      process.env._ABLATION_GROUNDING_DISABLED !== '1'
    ) {
      const groundingTracker = this.governance.getInterventionTracker()
      const table = buildConceptTableForCwd(this.executor['cwd'] ?? process.cwd())
      const addedText = extractAddedText(toolName, toolInput)
      const targetPaths = extractTargetPaths(toolName, toolInput)
      const stillUngrounded = new Set(probeEdit(addedText.split('\n'), table).map((f) => f.concept))

      // (1) Resolve prior fires — NEVER gated, so the success rate keeps updating
      // and the self-tuning gate can recover after backing off. A pending (file,
      // concept) resolves only when a later edit to that SAME file re-addresses
      // the concept: grounded now => intervention worked, still ungrounded => failed.
      let ratesDirty = false
      for (const key of [...this.pendingGroundingConcepts]) {
        const sep = key.indexOf('\u0000')
        const pendPath = key.slice(0, sep)
        const concept = key.slice(sep + 1)
        if (!targetPaths.includes(pendPath)) continue // different file — still pending
        if (!new RegExp(`\\b${concept}\\b`).test(addedText)) continue // concept not re-addressed yet
        const success = !stillUngrounded.has(concept)
        groundingTracker.recordIntervention('grounding', success)
        this.pendingGroundingConcepts.delete(key)
        ratesDirty = true
        const resolveJournal = getJournal()
        if (resolveJournal) {
          resolveJournal.log(makeJournalEntry({
            sessionId: this.journal?.path ?? 'unknown',
            system: 'S5',
            input: { trigger: 'grounding', phase: 'resolution', toolName, concept },
            decision: { recorded: 'grounding' },
            outcome: { grounded: success },
          }))
        }
      }
      if (ratesDirty) saveInterventionRates(groundingTracker)

      // (2) Decide whether to FIRE on the current edit. Only the firing side is
      // gated by the self-tuning success rate (fail-open: unseen 'grounding' -> 1.0 -> fires).
      // _PIN_GROUNDING=1 pins the firing side armed regardless of the tracker's
      // success rate (used by the A/B harness to isolate the gate's effect from the
      // self-disabling back-off). Recording/journalling in step (1) is unchanged.
      if (process.env._PIN_GROUNDING === '1' || groundingTracker.shouldIntervene('grounding')) {
        const intensity = this.difficultyClassifier.getGovernanceIntensity()
        const decision = evaluateGrounding(toolName, toolInput, table, intensity)
        if (decision.action !== 'skip') {
          // Log the fire as an S5 training triple. Outcome is unknown at fire time
          // (resolved: 'pending'); the true outcome is back-filled in step (1) above.
          const fireJournal = getJournal()
          if (fireJournal) {
            fireJournal.log(makeJournalEntry({
              sessionId: this.journal?.path ?? 'unknown',
              system: 'S5',
              input: { trigger: 'grounding', phase: 'fire', toolName, concepts: decision.concepts, intensity },
              decision: { action: decision.action },
              outcome: { resolved: 'pending' },
            }))
          }
          // Remember each (file, concept) so resolution judges the RIGHT later edit.
          for (const c of decision.concepts) {
            for (const p of targetPaths) this.pendingGroundingConcepts.add(`${p}\u0000${c}`)
          }

          if (decision.action === 'block') {
            console.log(`[grounding] BLOCKED ${toolName}: ${decision.concepts.join(', ')}`)
            return refuseCall(decision.message)
          }
          // action === 'warn': let the edit proceed but surface the note.
          console.log(`[grounding] WARN ${toolName}: ${decision.concepts.join(', ')}`)
          this.emit({ type: 'stream.token', text: `\n[Grounding] ${decision.message}\n` })
        }
      }
    }

    this.emit({ type: 'tool.start', toolId, toolName, input: toolInput })

    const toolStartMs = Date.now()
    // Only Bash can change a file without saying which one. Snapshot before, so
    // the paths it touched can be measured after rather than guessed from the
    // command text. Any other tool announces its file_path and is recorded below.
    const shellSigBefore = toolName === 'Bash'
      ? await collectPathSignatures(this.executor['cwd'])
      : null
    const result = await this.executor.execute(toolName, toolInput, this.abortController?.signal, {
      asked: () => { this.journalReceipt({ event: 'asked', id: toolId }) },
      // A call whose start cannot be recorded does not run, unless it only reads: a resume reads
      // the absence of a start as "did not run" (R2, review of F336).
      started: () => (this.journalReceipt({ event: 'started', id: toolId, cwd: this.executor['cwd'] }) || onlyReads(toolName)) ? undefined : START_NOT_RECORDED,
    })

    // CodeIndex-first: an identifier-shaped Grep gets the symbol card prepended.
    // Never denied — symbol top-3 ≈ Grep quality (PR #104), so refusing the Grep
    // would cost the run a fact it is entitled to; the index is ADDED, and the
    // model still sees everything Grep found. Counted as adoption (F: the code
    // index is used by ~2.7% of calls when only advertised).
    //
    // `result` stays `const` and its `output` is rewritten in place, which is
    // what every later reader of `result` in this method — the SubAgent
    // interception below included — already does. Rebinding would only put the
    // prepend at risk of being dropped by the next use of the old name.
    if (this.missionInvariants?.caps.codeIndexFirst && toolName === 'Grep' && isIdentifierPattern(String(toolInput.pattern ?? ''))) {
      const inv = this.missionInvariants
      // Closed by the deadline below so a late index cannot rewrite a result
      // the loop has already moved on from.
      let expired = false
      const prepend = (async () => {
        const { codeIndexTool } = await import('../tools/impl/codeIndex.js')
        // F242 (S5): this call runs outside the executor (its regex fallback starts rg or PowerShell
        // with the model's pattern), so it is recorded here as its own call; unrecorded, it runs not.
        const ciInput = { query: String(toolInput.pattern), top_k: 3 }
        const ciCwd: string = this.executor['cwd']
        const ciAudit = toolAudit()
        const ciStarted = ciAudit ? ciAudit.start({ src: 'tool', tool: 'CodeIndex', input: ciInput, cwd: ciCwd }) : null
        if (ciStarted && !ciStarted.ok) return
        const ciT0 = Date.now()
        let ci: Awaited<ReturnType<typeof codeIndexTool.execute>>
        try {
          ci = await codeIndexTool.execute(ciInput, ciCwd)
        } catch (e) {
          if (ciAudit && ciStarted) ciAudit.end(ciStarted.call, { isError: true, ms: Date.now() - ciT0, output: e instanceof Error ? e.message : String(e) })
          throw e
        }
        if (ciAudit && ciStarted) ciAudit.end(ciStarted.call, { isError: Boolean(ci.isError), ms: Date.now() - ciT0, output: ci.output ?? '' })
        const card = (ci.output ?? '').trim()
        // `codeIndexTool.execute` never sets isError: when the vector search
        // comes back empty it answers with its own `[regex fallback]` grep, and
        // when that finds nothing too it answers `No results for "x"`. Counting
        // either as adoption would make `codeIndexAssisted` a count of
        // identifier-shaped Greps — the number we already have — and would
        // prepend a second copy of the Grep the model is about to read.
        if (expired || ci.isError || !card) return
        if (card.startsWith('[regex fallback]') || card.startsWith('No results for')) return
        result.output = `[CodeIndex top-3 for ${JSON.stringify(toolInput.pattern)}]\n${card}\n\n${result.output}`
        inv.noteCodeIndexAssisted()
        // The index answered for this Grep, so the crawl-nudge counter in
        // toolHints must see it too — otherwise the next Grep carries a
        // "N calls since your last CodeIndex query" lecture for a call the
        // index just served.
        noteCodeIndexUse()
      })()
        .then(() => 'done' as const)
        .catch(e => { console.log(`[invariant] CodeIndex-first skipped: ${e instanceof Error ? e.message : e}`); return 'error' as const })
      // Bounded: the first query of a session builds or loads the vector index,
      // and this runs on the model's critical path AFTER its Grep already
      // succeeded. A slow index must cost the run a card, never the answer.
      let timer: ReturnType<typeof setTimeout> | undefined
      const deadline = new Promise<'timeout'>(resolve => { timer = setTimeout(() => { expired = true; resolve('timeout') }, 10_000) })
      const outcome = await Promise.race([prepend, deadline])
      if (timer) clearTimeout(timer)
      if (outcome === 'timeout') console.log('[invariant] CodeIndex-first skipped: timeout')
    }
    accountInvariants(result.isError)

    // ─── Verify-first: measure a low-confidence source edit ────────
    // The second half of Phase 2b-ii, and the opposite shape to the revert
    // branch above: this call is EXECUTED and then measured. The model was
    // uncertain at the moment it emitted the call (its tool tokens spiked), so
    // the edit it just made is the one most worth checking, and the verdict is
    // appended to the result it reads next — before it builds another edit on
    // top of a tree it has broken.
    //
    // Nothing here gates the call: the edit has already happened, and the only
    // effect is on the text the model reads. That is the whole of "nothing else
    // in the loop branches on entropy".
    //
    // `digest('tool')` is reset at `message_stop`, which happens before any
    // tool in that message executes, so the live digest is null by the time we
    // are here. `turnToolEntropy` is that same digest, captured before the
    // reset for exactly this kind of reader — it describes the model call this
    // tool token came from, which is the turn the rule is relative to. Without
    // the fallback the n >= 8 arm of the rule could never fire at all.
    //
    // At most ONE such route per model call (`routedEditsThisCall`): the whole
    // mission gets six KEEP-GREEN runs, and one uncertain assistant message
    // carrying five edits must not spend most of them — the later edits of a
    // turn are covered by the run the first one already paid for.
    let verifyNote: string | null = null
    if (this.verifyFirst && this.routedEditsThisCall === 0
      && classifyCall(toolName, toolInput, result.isError) === 'sourceEdit'
      && this.verifyFirst.isLowConfidence(this.lastToolEntropy, this.uncertainty.digest('tool') ?? this.turnToolEntropy)) {
      this.routedEditsThisCall++
      const v = await this.verifyFirst.verify(
        this.executor['cwd'], this.toolCallsTotal, 'low-confidence-edit', this.lastToolEntropy)
      verifyNote = verifyEditNote(v)
      console.log(`[verify-first] low-confidence ${toolName} measured by KEEP-GREEN: ${v.outcome} (${v.ms} ms)`)
      if (verifyNote) result.output = `${result.output}\n\n${verifyNote}`
    }

    // ─── SubAgent interception ─────────────────────────────────────
    // spawnAgent.ts returns { _subagent: true, config, blocking } as JSON.
    // We intercept here to actually spawn and run the agent via S2.
    if (toolName === 'SubAgent' && !result.isError) {
      try {
        const parsed = JSON.parse(result.output)
        if (parsed._subagent) {
          const config: SubAgentConfig = parsed.config
          const blocking: boolean = parsed.blocking ?? true

          // 1. Ask S2 to schedule
          const s2Decision = await this.s2.requestSchedule(config.id)
          console.log(`[s2] Schedule decision for ${config.id}: ${s2Decision.decision} — ${s2Decision.reasoning}`)
          this.emit({
            type: 's2.decision',
            decision: s2Decision.decision,
            agentId: config.id,
            reason: s2Decision.reasoning,
            gpuUtil: s2Decision.input.gpuUtil,
            queueDepth: s2Decision.input.queueDepth,
          })

          // 2. Create SubAgent instance
          const agent = new SubAgent({
            config,
            provider: this.provider,
            emit: this.emit,
            cwd: this.executor['cwd'],
            model: this.config.model!,
            // Stop ends a sub-agent with the turn that started it (F210).
            ...(this.abortController ? { signal: this.abortController.signal } : {}),
            // A researcher's web tools never exceed this run's own (agents/trustTier.ts).
            parent: { pin: this.allowedTools, runsUnasked: name => this.executor.runsUnasked(name) },
            s2: {
              updateAgentTurn: (id: string, turn: number, tokens: number) => {
                try { this.s2.updateAgentTurn(id, turn, tokens) } catch {}
              },
              handleAlgedonic: (id: string, signal: string) => {
                try { this.s2.handleAlgedonic(id, signal) } catch {}
              },
            },
          })

          // 3. Register with S2
          this.s2.registerAgent(agent.status, agent)
          this.runningAgents.set(config.id, agent)

          if (blocking) {
            // 4a. Blocking: await completion, store result
            const agentResult = await agent.run()
            this.s2.completeAgent(config.id)
            this.runningAgents.delete(config.id)
            this.agentResults.set(config.id, agentResult)

            result.output = [
              `[SubAgent ${config.id}] (${config.persona}) completed`,
              `Task: ${config.task}`,
              `Turns: ${agentResult.turns} | Tokens: ${agentResult.tokensUsed}`,
              `Success: ${agentResult.success}`,
              '',
              agentResult.output,
            ].join('\n')
          } else {
            // 4b. Non-blocking: start in background, return ID
            agent.run().then((agentResult) => {
              this.s2.completeAgent(config.id)
              this.runningAgents.delete(config.id)
              this.agentResults.set(config.id, agentResult)
              console.log(`[subagent] ${config.id} completed in background: success=${agentResult.success}`)
            }).catch((err) => {
              this.s2.completeAgent(config.id)
              this.runningAgents.delete(config.id)
              this.agentResults.set(config.id, {
                agentId: config.id,
                success: false,
                output: `SubAgent error: ${err instanceof Error ? err.message : String(err)}`,
                turns: 0,
                tokensUsed: 0,
                governanceMetrics: { toolCalls: 0, toolErrors: 0, stuckTurns: 0, compactions: 0 },
              })
              console.log(`[subagent] ${config.id} failed in background: ${err}`)
            })

            result.output = [
              `[SubAgent ${config.id}] (${config.persona}) spawned (non-blocking)`,
              `Task: ${config.task}`,
              `Use CollectAgent with agentId "${config.id}" to retrieve results when ready.`,
            ].join('\n')
          }
        }
      } catch (e) {
        // JSON parse failed — pass through the original result (probably an error)
        console.log(`[subagent] Failed to parse SubAgent output: ${e}`)
      }
    }

    // ─── CollectAgent interception ─────────────────────────────────
    // collectAgent.ts returns { _collectAgent: true, agentId } as JSON.
    // We intercept here to look up actual results.
    if (toolName === 'CollectAgent' && !result.isError) {
      try {
        const parsed = JSON.parse(result.output)
        if (parsed._collectAgent) {
          const agentId: string = parsed.agentId

          const completedResult = this.agentResults.get(agentId)
          if (completedResult) {
            // Agent finished — return full result
            result.output = [
              `[SubAgent ${agentId}] Result:`,
              `Success: ${completedResult.success}`,
              `Turns: ${completedResult.turns} | Tokens: ${completedResult.tokensUsed}`,
              '',
              completedResult.output,
            ].join('\n')
          } else if (this.runningAgents.has(agentId)) {
            // Agent still running — return status
            const agent = this.runningAgents.get(agentId)!
            const status = agent.status
            result.output = [
              `[SubAgent ${agentId}] Still running`,
              `Persona: ${status.persona}`,
              `Turn: ${status.currentTurn}/${status.maxTurns}`,
              `Tokens used: ${status.tokensUsed}`,
              `Try collecting again later.`,
            ].join('\n')
          } else {
            // Agent not found
            result.output = `Error: No agent found with ID "${agentId}". It may have never been spawned or its results were already collected.`
            result.isError = true
          }
        }
      } catch (e) {
        console.log(`[subagent] Failed to parse CollectAgent output: ${e}`)
      }
    }

    console.log(`[loop] Tool result: ${toolName} isError=${result.isError}${result.exitCode !== undefined ? ` exit=${result.exitCode}` : ''}`)
    // A picture the tool shows the model itself (LookAt, F334): kept by call until the batch's message is in.
    if (result.pictures?.length && !result.isError) {
      this.toolPictures.set(toolId, result.pictures)
      console.log(`[vision] ${toolName}: ${result.pictures.length} picture(s) shown to ${this.config.model ?? 'the chat model'} itself`)
    }

    // A red test suite (pytest/jest/go-test reporting failing tests) exits
    // non-zero but is expected TDD signal, not a tool fault. It must not count
    // toward the circuit breaker or the algedonic kill switch, or the agent gets
    // HALTed mid-development. The result output/isError are left intact so the
    // agent still sees the failures and can fix them.
    const benignTestFailure = result.isError && isBenignTestFailure(toolName, toolInput, result.output)
    // Finding (ad): the same is true of the contract's own verification
    // commands. A check that runs and answers "no" is the gate working; three
    // of them in a row used to trip the circuit breaker and tell the agent to
    // stop using Bash that way — i.e. to stop running the gate that decides
    // whether it is done.
    const benignVerificationCheck = result.isError && globalContract.isActive()
      && isDeclaredVerificationCheck(toolName, toolInput, result.output, globalContract.getAssertionTexts())
    // ...and the same again for the verdict a tool OTHER than Bash carries.
    // `isDeclaredVerificationCheck` recovers the command from the assertion
    // text, so it can only ever recognise a check the agent is told about. A
    // held-out gate is the opposite by construction: its text is redacted and
    // its verdict arrives through ContractAssertPass. Measured on Gilded
    // I4d2b3d — five honest "not yet" verdicts in a row tripped the breaker and
    // told the run to stop asserting the contract it is judged by. So the tool
    // that ran the check states the classification itself rather than leaving
    // it to be inferred from prose the tool deliberately withheld.
    const benignArbiterVerdict = result.isError && result.arbiterVerdict === true
    // F178: a path that does not exist is the model's guess and the file tool's
    // correct answer (it lists the folder). Counted, three guessed names in one
    // parallel Read batch tripped the breaker and stood at four of the five
    // pains that halt a session. The executor flags it from the tool's output.
    const benignWrongPath = result.isError && result.wrongPath === true
    const countsAsFailure = result.isError && !benignTestFailure
      && !benignVerificationCheck && !benignArbiterVerdict && !benignWrongPath

    // F15: the line above says only isError=true, so a circuit-breaker trip was
    // unauditable — the count survived in memory and its inputs survived
    // nowhere. Log the argument, the classification, and a redacted payload.
    if (result.isError) {
      console.log(formatToolError(
        toolName, toolInput, result.output,
        benignTestFailure ? 'benign:test-failure'
          : benignVerificationCheck ? 'benign:verification-check'
            : benignArbiterVerdict ? 'benign:arbiter-verdict'
              : benignWrongPath ? 'benign:wrong-path'
                : 'counted',
      ))
    }

    // The executed call's share of the POSIWID/identity accounting (see
    // `accountDenied` above): here `countsAsFailure` has already excluded a
    // red test run from being called a tool error.
    this.accountToolClass(toolName, toolInput, countsAsFailure)

    // Circuit breaker: track consecutive failures per tool. A strike is per
    // MODEL CALL, not per call in a batch: three failures the model fired at
    // once are one decision, not three. F178 (live run 2026-10-13): a parallel
    // batch of three guessed Read paths tripped it inside one call, and "try a
    // COMPLETELY DIFFERENT approach" sent a project chat to Bash to read files.
    // (A wrong path no longer counts at all — `benignWrongPath` above.) A Read
    // that trips is told the step that helps: list the folder with Ls or Glob,
    // the folder in `path` (a project chat refuses an absolute Glob pattern).
    // The same per-call rule holds for the algedonic pain below: a repeat
    // failure in this call is neutral for the kill switch. Each mark lasts only
    // while what it stands for does: a success of this tool clears its strike
    // mark (its count is cleared too), and any counted success clears the pain
    // marks (it clears the streak), so a failure after either counts again.
    const repeatFailureThisCall = countsAsFailure && this.toolFailedThisCall.has(toolName)
    const repeatPainThisCall = countsAsFailure && this.toolPainedThisCall.has(toolName)
    if (countsAsFailure) this.toolPainedThisCall.add(toolName)
    else this.toolPainedThisCall.clear()
    if (countsAsFailure) {
      this.toolFailedThisCall.add(toolName)
      const count = (this.toolFailureCounts.get(toolName) ?? 0) + (repeatFailureThisCall ? 0 : 1)
      this.toolFailureCounts.set(toolName, count)
      if (count >= 3) {
        console.log(`[loop] Circuit breaker: ${toolName} failed in ${count} consecutive calls — overriding result`)
        const genericHint = '\n- Try a COMPLETELY DIFFERENT approach\n- If editing: use Edit with small targeted changes, not Write with full file content\n- If running scripts: fix imports/syntax first'
        const hint = toolName === 'Write'
          ? `\n- STOP trying to Write the entire file. Use Edit to make SMALL targeted changes instead.\n- Read the file first, find the specific line, use Edit to change just that line.${genericHint}`
          : toolName === 'Read'
            ? '\n- List the folder with Ls (path "<folder>") or Glob (path "<folder>", pattern "**/*") and Read a file it shows by its full path (the folder joined with the path it shows).\n- Files are read with Read, never through Bash (Get-Content, cat, type).'
            : genericHint
        result.output = `CIRCUIT BREAKER: ${toolName} has failed ${count} consecutive times. STOP using ${toolName} this way.${hint}\n\nOriginal error: ${result.output.slice(0, 300)}`
      }
    } else {
      this.toolFailureCounts.delete(toolName)
      this.toolFailedThisCall.delete(toolName)
    }

    // Generative UI: the final frame goes out before tool.complete so the
    // surface id it appends to the result reaches the model and the page in
    // the same order (engine/genui).
    if (toolName === 'RenderUI') this.emitFinalUiRender(toolId, toolInput as Record<string, unknown>, result)

    this.emit({
      type: 'tool.complete',
      toolId,
      toolName,
      result: result.output.slice(0, 500),
      isError: result.isError,
    })

    // Phase 6: additionally emit a structured file.diff for the diff_view widget.
    if (['Write', 'Edit', 'MultiEdit'].includes(toolName)) {
      const filePath = (toolInput as any).file_path ?? (toolInput as any).path ?? ''
      const hunks = buildDiffHunks(toolName, toolInput as any)
      if (filePath && hunks.length > 0) {
        this.emit({
          type: 'file.diff',
          path: filePath,
          changeType: toolName === 'Write' ? 'create' : 'modify',
          hunks,
        })
      }
    }

    // Governance: record tool result. A benign red test suite counts as a
    // success for pain/kill-switch purposes (see benignTestFailure above). A
    // second counted failure of a tool in one model call is neutral for the
    // kill switch, as a denial is (`repeatInCall`): five Reads of folders in one
    // parallel batch were five consecutive pains and halted a project chat
    // (F178). Every other measurement of the call is still recorded.
    this.governance.onToolResult(toolName, !countsAsFailure, Date.now() - toolStartMs, result.output, toolInput,
      repeatPainThisCall ? { repeatInCall: true } : undefined)

    // Deterministic tool gating: track usage so consecutive-overuse can be
    // attenuated out of the offered set on the next iteration (see runModelLoop).
    this.toolGating.recordTool(toolName)

    // TDD governance: track edit-vs-test cadence (opt-in nudge in runModelLoop).
    this.tddGov.recordToolCall(toolName)

    // Governance: track read patterns for prediction system
    const toolFilePath = (toolInput as any).file_path ?? (toolInput as any).path ?? ''
    if (toolFilePath) {
      this.governance.trackReadPattern(toolName, toolFilePath)
    }

    // S1 decision journal: log every tool call as a training triple
    const journal = getJournal()
    if (journal) {
      journal.log(makeJournalEntry({
        sessionId: this.journal?.path ?? 'unknown',
        system: 'S1',
        input: { toolName, turnCount: this.messages.length },
        decision: { tool: toolName, args: toolInput },
        outcome: { success: !result.isError, elapsed: Date.now() - toolStartMs, outputPreview: result.output.slice(0, 200) },
      }))
    }

    // Feed tool telemetry to the difficulty classifier (escalates S5 governance intensity)
    this.difficultyClassifier.recordTurn({ toolCalls: 1, errors: result.isError ? 1 : 0, tokens: 0 })

    // Record trajectory turn for future training
    try {
      const recorder = getTrajectoryRecorder()
      if (recorder) {
        const { createHash } = require('crypto')
        const elapsed = Date.now() - toolStartMs
        const inputHash = createHash('sha256').update(JSON.stringify(toolInput)).digest('hex').slice(0, 12)

        const command = toolName === 'Bash' ? (toolInput as { command?: unknown })?.command : undefined
        let testsTotal = 0
        let testsFailing = 0
        if (typeof command === 'string') {
          const summary = parseTestSummary(command, result.output ?? '')
          if (summary) {
            testsTotal = summary.total
            testsFailing = summary.total - summary.passed
            // The command comes along: without it the reward labeler can only
            // compare scopes by how many cases each run collected, and a task
            // that adds tests changes that number under its own feet (finding cc).
            this.taskTestObservations.push({ passed: summary.passed, total: summary.total, command })
          }
          const kind = classifyCheckCommand(command)
          if (kind) this.taskCommandObservations.push({ kind, ok: !result.isError })
        }

        // Read before recordTurn, which increments it. This is the index the
        // row about to be written carries, and the brain telemetry has to key
        // on the same one or the join lands on the neighbouring turn.
        const joinTurnIdx = recorder.turnIdx

        // diffSize, contextPct and varietyEntropy are omitted, not zeroed:
        // nothing here measures them, and a persisted 0 is indistinguishable
        // from a measured zero for every consumer downstream. stuckTurns IS
        // measurable right here — the same reading finalizeTrajectory takes.
        recorder.recordTurn({
          toolCalls: [{ name: toolName, inputHash, success: !result.isError, latencyMs: elapsed }],
          stateFeatures: {
            filesTouched: this.fileTracker.getModifiedFiles().length,
            testsTotal,
            testsFailing,
            toolsUsed: [toolName],
          },
          rewardComponents: {
            toolSuccessRate: result.isError ? 0 : 1,
            stuckTurns: this.governance?.getStuckCount() ?? 0,
          },
        })
        if (recorder.taskId) {
          this.brainRecorder.recordTurn(recorder.taskId, joinTurnIdx, this.brainRecorder.snapshot())
        }
        this.emit({
          type: 'trajectory.turn',
          taskId: recorder.taskId ?? null,
          turnIdx: recorder.turnIdx ?? 0,
        })
      }
    } catch (e) {
      this.onTrajectoryError('recordTurn', e)
    }

    // Autopoietic: update session homeostat with current measurements
    const sessionH = this.governance.getSessionHomeostat()
    if (sessionH) {
      // Essential variables computed from REAL cybernetics outputs
      const govReport = this.governance.getReport()
      const feedbackActions = this.governance.getFeedbackActions()
      const varietySnap = this.governance.getVarietySnapshot()
      const turnResult = sessionH.update({
        tool_error_rate: 1.0 - govReport.toolSuccessRate,           // from AlgedonicChannel
        context_utilization: feedbackActions?.compressionUrgency ?? 0, // from FeedbackControl
        stuck_turns: govReport.stuckTurns,                            // from stuck detection
        token_efficiency: varietySnap?.ratio ?? 1.0,                  // from VarietyEngine
        reflection_frequency: this.governance.getReflector().getFrequency(),
      })
      if (turnResult.perturbed) {
        console.log(`[vsm] Mid-session perturbation: mag=${turnResult.magnitude.toFixed(1)}, breached=${turnResult.breached.join(',')}`)
      }
    }

    // Track for decision logging
    toolsUsedThisTurn.push(toolName)
    this.recordToolOutcome(toolName, result.isError ? 'failure' : 'success', toolResultsThisTurn)
    toolsUsedInSession.push(toolName)
    this.toolHistory.push(toolName)
    if (this.toolHistory.length > 50) this.toolHistory = this.toolHistory.slice(-50)

    // Re-arm the read-loop gate whenever the model actually changes something,
    // and tell it *which* file, so the gate stops treating a post-edit look as a
    // re-read. See rearmsGate: this counts shell string-surgery as an edit too,
    // because a model that has been denied Read edits from the shell, and those
    // edits used to leave the gate believing nothing had changed.
    if (rearmsGate(toolName, toolInput, result.isError)) {
      this.readLoopGate.onWrite(toolInput.file_path as string | undefined)
    }

    // S4: Track file operations for structured compaction
    const filePath = (toolInput.file_path as string) ?? (toolInput.path as string) ?? ''
    if (filePath) {
      this.fileTracker.record(filePath, toolName)
    }

    // Close the loop on the shell snapshot taken above. Without this, a file
    // changed by `Add-Content` or `python -c "open(...,'w')"` was invisible to
    // getModifiedFiles(), so filesTouched went into the training row as 0 while
    // 193 lines had in fact been added (measured, L3-3.3), and diffClean charged
    // the agent for its own honest edit. changedBetween returns [] when either
    // snapshot is missing, so a non-git cwd records nothing rather than guessing.
    if (shellSigBefore) {
      for (const p of changedBetween(shellSigBefore, await collectPathSignatures(this.executor['cwd']))) {
        this.fileTracker.record(p, 'ShellWrite')
      }
    }

    // Collect LSP diagnostics after Edit/Write operations
    let lspContext = ''
    if (!result.isError && ['Edit', 'Write', 'MultiEdit', 'ReplaceFunction'].includes(toolName)) {
      const filePath = (toolInput.file_path as string) ?? ''
      if (filePath) {
        try {
          const diags = await this.lspManager.getDiagnostics(filePath)
          if (diags.length > 0) {
            lspContext = '\n' + this.lspManager.formatForModel(diags)
          }
        } catch { /* ignore LSP errors */ }

        // Re-index the modified file so CodeIndex stays current
        try {
          const { ProjectIndexer } = await import('../index/indexer.js')
          const path = require('path')
          const indexer = new ProjectIndexer(this.executor['cwd'])
          const relative = path.relative(this.executor['cwd'], path.resolve(this.executor['cwd'], filePath))
          await indexer.reindexFile(relative)
          indexer.close()
        } catch { /* index not available — non-fatal */ }
      }
    }

    // ApplyPatch carries no file_path — the touched files live in the diff
    // headers. Reindex each so CodeIndex stays current after patches too.
    if (!result.isError && toolName === 'ApplyPatch') {
      const paths = [...String(toolInput.patch ?? '').matchAll(/^\+\+\+ b\/(.+)$/gm)].map(m => m[1])
      for (const p of paths) {
        try {
          const { ProjectIndexer } = await import('../index/indexer.js')
          const path = require('path')
          const indexer = new ProjectIndexer(this.executor['cwd'])
          await indexer.reindexFile(path.relative(this.executor['cwd'], path.resolve(this.executor['cwd'], p)))
          indexer.close()
        } catch (e) {
          console.log(`[index] Re-index after ApplyPatch skipped for ${p} (non-fatal): ${e}`)
        }
      }
    }

    // A file the task CREATED can be left out of the task's own commit with
    // nothing anywhere noticing. Measured on Gilded L4.6b: the run was told in
    // writing to stage gilded/tests/test_stage4_smoke.py. To find out what it
    // had changed it ran `git diff --name-only` — which reports modified
    // TRACKED files and cannot, by construction, name a file that did not exist
    // before — then staged exactly that list and committed six files. The smoke
    // file it had just been credited for was still untracked, one `git clean`
    // from gone, and both of its contract assertions were true.
    //
    // git.ts already reports tracked leftovers after a commit and deliberately
    // excludes untracked paths, on the sound ground that a file git has never
    // seen is usually scratch. That holds for files the task did not write.
    // What separates the two is the file tracker, and it lives here.
    let createdWarn = ''
    if (toolName === 'Git' && !result.isError
        && String(toolInput.subcommand ?? '') === 'commit') {
      const cwd = this.executor['cwd']
      const untracked = await collectUntrackedPaths(cwd)
      const top = await repoToplevel(cwd)
      if (untracked && untracked.length > 0 && top) {
        const wrote = new Set(this.fileTracker.getModifiedFiles().map(p => canonicalPath(p, cwd)))
        const orphans = untracked.filter(p => wrote.has(canonicalPath(p, top)))
        if (orphans.length > 0) {
          createdWarn = `\n\n[git] ${orphans.length} file(s) this task CREATED are NOT in this commit and are still untracked:\n`
            + orphans.map(p => `  ${p}`).join('\n')
            + `\nA new file cannot appear in \`git diff\`, so listing your changes that way will always miss it.`
            + ` If these belong to the work, \`git add\` them and commit again.`
          console.log(`[git] commit omitted ${orphans.length} task-created file(s): ${orphans.join(', ')}`)
        }
      }
    }

    const fullOutput = result.output + lspContext + createdWarn
    let truncatedOutput = truncateToolOutput(toolName, fullOutput)
    // Decided BEFORE the note is put back, or re-appending it could make a
    // truncated output measure longer than the original and silence the log
    // line (and, for Bash, the full-output dump) that says work was dropped.
    const wasTruncated = truncatedOutput.length < fullOutput.length
    // The verify-first note is appended to the END of `result.output`, and
    // truncation keeps the FIRST N lines: a source-rewriting Bash call that
    // prints more than its cap would lose the KEEP-GREEN verdict entirely —
    // the one line the measurement exists to deliver. Put it back, but ONLY
    // when something was actually dropped. `fullOutput` is `result.output`
    // plus `lspContext` plus `createdWarn`, so on an untruncated result that
    // carries either of those the note is no longer the last thing in the
    // string and an `endsWith` test alone would append a second copy.
    // (Edit / Write / MultiEdit are in NO_TRUNCATE_TOOLS, so this can only
    // ever fire for a Bash `sourceEdit`.)
    if (verifyNote && wasTruncated && !truncatedOutput.endsWith(verifyNote)) {
      truncatedOutput = `${truncatedOutput}\n\n${verifyNote}`
    }
    if (wasTruncated) {
      console.log(`[s3] Truncated ${toolName} output: ${fullOutput.length} → ${truncatedOutput.length} bytes`)
      // For Bash, write full output to disk so user can inspect. Beside the
      // debug files, not in the working folder: in a project that folder is
      // the user's own, and a one-task run must leave nothing in it. As the
      // debug file is, only as a file of its own (`writeOwnFile`): in a mission
      // the folder is one a contained run writes, and a plain write followed a
      // hard link it left under this name to a file of the owner's.
      if (toolName === 'Bash') {
        try {
          const path = require('path')
          writeOwnFile(path.join(this.debugDir(), '.cynco-bash-output.txt'), result.output)
        } catch (e) {
          console.log(`[s3] Full Bash output not written: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
    }
    // S3* Reflexion: on a failed tool, append a specific self-correction note
    // to the result the model reads next turn (gated by LOCALCODE_REFLEXION).
    const baseResultText = withReflexion(toolName, result.isError, result.output, truncatedOutput)
    const resultText = readLoopWarn ? `${readLoopWarn}\n\n${baseResultText}` : baseResultText
    toolResults.push({
      type: 'tool_result',
      tool_use_id: toolId,
      content: [{ type: 'text', text: resultText }],
      is_error: result.isError,
    })

    // Check workflow gate after each tool result
    if (this.workflowEngine.isActive) {
      const gateSatisfied = this.workflowEngine.checkGate('tool_result', {
        tool: toolName,
        output: result.output,
      })
      if (gateSatisfied) {
        console.log(`[loop] Workflow gate satisfied by ${toolName}`)
      }
    }
  }

  private formatToolDescription(toolName: string, input: Record<string, unknown>): string {
    const entries = Object.entries(input)
      .map(([k, v]) => {
        const val = typeof v === 'string' && v.length > 100 ? v.slice(0, 100) + '...' : String(v)
        return `${k}: ${val}`
      })
      .join('\n  ')
    return `${toolName}\n  ${entries}`
  }

  /**
   * A working directory a client sent with `user.message`. Refused while a
   * project chat is bound: the project folder is that chat's cwd
   * (`startProjectSession` set it), and the dashboard's CWD box still holds the
   * launch directory, so honouring it sent every page-typed project turn's
   * tools to the launch cwd (found in the Task 11 live proof).
   */
  acceptClientCwd(cwd: string): boolean {
    if (this.project) {
      console.log(`[projects] ignoring client cwd ${cwd}: project ${this.project.slug} works in ${this.project.dir}`)
      return false
    }
    this.setCwd(cwd)
    return true
  }

  /**
   * What went down to generating with the model call that is ending, and what came up with it
   * beyond its cost. The governance counts the loads of the pair agent and generating from it
   * (engine/vsm/channelLoads.ts, F300), and `governance.status` carries them as `channels`.
   * Observation only. The stuck count is still the one the call was made under: it moves when
   * the turn is sealed.
   */
  private generatingSaid(stopReason: string, probabilityRows: number, temperatureMoved: boolean, toolsWithheld: number, toolChoiceForced: boolean, thinkingCapped: boolean) {
    return {
      stopReason,
      probabilityRows,
      terms: { temperatureMoved, toolsWithheld: Math.max(0, toolsWithheld), toolChoiceForced, stuckSignalled: this.governance.getStuckCount() > 0, thinkingCapped },
    }
  }

  // -- The thinking cap (docs/decisions/2026-12-08-dynamic-thinking-cap.md). Kept at the end of the
  //    class with the other late additions, so that the line pins on this file move as little as may be. --

  /** The next model call is the first since a message from outside; `runModelLoop` sets it, `planThinkingCap` takes it. */
  private thinkingCapNewTurn = true
  /** The sentence about a `LOCALCODE_THINKING_CAP` that names no mode was logged. */
  private thinkingCapNoteLogged = false

  /**
   * Ask the governance for the thinking cap of the model call about to be made, and settle what
   * the request carries. Null when no decision is made: the switch is `fixed`, the provider is
   * not llama.cpp (no other provider enforces a cap, and a decision nothing enforces would be a
   * claim), the launch states no positive reasoning budget, or the governance is ablated or
   * paused. Then the request is what it was before this mechanism.
   *
   * Authority, by the split of engine/s5/ruleAuthority.ts: with the switch at its default the
   * decision is applied where a person is present (`legacy`: the operator's switch for an
   * operator who is there) and only recorded in an unattended run (`advisory`), because nothing
   * measured has earned it the right to act where nobody watches. `enforce` is the operator's
   * word for an unattended run. The cap never exceeds the launch budget: a request can only end
   * reasoning earlier, so an unattended run cannot be given more than its profile allows.
   */
  private planThinkingCap(): ThinkingCapPlan | null {
    const newTurn = this.thinkingCapNewTurn
    this.thinkingCapNewTurn = false
    const mode = thinkingCapMode()
    if (!this.thinkingCapNoteLogged) {
      this.thinkingCapNoteLogged = true
      const note = thinkingCapModeNote()
      if (note) console.warn(`[thinking-cap] ${note}`)
    }
    if (mode === 'fixed' || this.provider.name !== 'llama-cpp') return null
    const made = this.governance?.decideThinkingCap({
      launchBudget: launchReasoningBudget(this.config.runtime?.reasoningBudget),
      newTurn,
      userMessage: this._lastExternalUserText,
    })
    if (!made) return null
    const unattended = this.unattendedActive || isContainedRun()
    const authority: Authority = mode === 'auto' && unattended ? 'advisory' : 'legacy'
    const enforced = isEnforced(true, authority)
    const { decision, signals } = made
    const send = enforced && decision.cap < signals.bounds.ceiling ? decision.cap : null
    console.log(`[thinking-cap] ${decision.cap} of ${signals.bounds.floor}..${signals.bounds.ceiling} tokens (${decision.rule}, ${decision.moved}${enforced ? '' : '; advisory in this unattended run, not applied'}): ${decision.reason}`)
    return { decision, signals, unattended, authority, enforced, send }
  }

  /** The model call made under `plan` has ended: hand its outcome to the governance; what comes back is the status frame's `thinkingCap`. */
  private sealThinkingCap(plan: ThinkingCapPlan, said: {
    report: { cap: number | null; spent: number; endAsked: boolean } | null
    reasoningTokens: number | null; stopReason: string; toolCalls: number; answerDeltas: number; firstAnswerMs: number | null; wallMs: number
  }): ThinkingCapSnapshot {
    return this.governance.observeThinkingCall({
      signals: plan.signals, decision: plan.decision, enforced: plan.enforced, authority: plan.authority, unattended: plan.unattended, ...said,
    })
  }

  /** The per-token probability rows the uncertainty tracker took in during this model call. Read before its reset. */
  private probabilityRowsSeen(): number {
    return (['thinking', 'output', 'tool'] as const).reduce((n, kind) => n + (this.uncertainty.digest(kind)?.n ?? 0), 0)
  }

  // ── What F225 moved off the event loop. Kept at the end of the class, so that the line pins the package
  //    documents hold on this file (86 of them, in ten documents) stay good. ──

  /** The folder `initSnapshot` asked a snapshot for and none has been made in yet. */
  private snapshotPending: string | null = null
  /** The making of a snapshot now under way, so a second asker waits for it instead of starting another. */
  private snapshotStarting: Promise<void> | null = null

  /**
   * Make the snapshot `initSnapshot` asked for, if one is still owed. Never rejects: a snapshot that cannot be
   * made is said in the log and the loop runs without one, as it always has.
   */
  private async ensureSnapshot(): Promise<void> {
    while (this.snapshotStarting !== null || this.snapshotPending !== null) {
      if (this.snapshotStarting === null) {
        const cwd = this.snapshotPending as string
        this.snapshotPending = null
        const making: Promise<void> = this.makeSnapshot(cwd).finally(() => {
          if (this.snapshotStarting === making) this.snapshotStarting = null
        })
        this.snapshotStarting = making
      }
      await this.snapshotStarting
    }
  }

  /** Whether `cwd` is still the folder a snapshot is wanted for: the loop may have moved, or opened a project, meanwhile. */
  private snapshotStillWanted(cwd: string): boolean {
    return this.snapshotCwd === cwd && this.snapshotPending === null && !this.project && !runStateDir()
  }

  private async makeSnapshot(cwd: string): Promise<void> {
    if (!this.snapshotStillWanted(cwd)) return
    try {
      const fs = require('fs')
      const path = require('path')
      const { exec } = require('child_process')
      // If not a git repo, make it one — snapshots need git
      if (!fs.existsSync(path.join(cwd, '.git'))) {
        await new Promise<void>((done, fail) => {
          exec('git init', { cwd, env: harnessGitEnv(process.env), windowsHide: true }, (err: Error | null) => err ? fail(err) : done())
        })
        console.log('[snapshot] Initialized git repo in project directory')
      }
      const snapshot = new WorkspaceSnapshot(cwd)
      await snapshot.init()
      const baseline = await snapshot.track()
      if (!this.snapshotStillWanted(cwd)) return
      this.snapshot = snapshot
      this.lastSnapshotHash = baseline
      console.log(`[snapshot] Initialized workspace snapshot for ${cwd}`)
    } catch (e) {
      console.log(`[snapshot] Failed to initialize: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  /** The labeling of the task now under way: the turn's own end and a shutdown share one, and both wait for it. */
  private finalizing: Promise<void> | null = null

  /**
   * `finalizeTrajectory`, once at a time. It reads git now without holding the loop, so a shutdown can arrive
   * while a turn's own labeling is waiting on git: the shutdown then waits for that labeling instead of
   * finding the task already closed and letting the process end before the reward is written.
   *
   * It also waits for a snapshot that is being made at that moment (it asks for none): until the making has
   * written the workspace repository's exclude line, `git status` there lists the snapshot store as dirty,
   * and the label would carry it.
   */
  private finalizeOnce(): Promise<void> {
    if (this.finalizing) return this.finalizing
    const run: Promise<void> = (async () => {
      if (this.snapshotStarting !== null) await this.snapshotStarting
      await this.finalizeTrajectory()
    })().finally(() => {
      if (this.finalizing === run) this.finalizing = null
    })
    this.finalizing = run
    return run
  }
}

/** A thinking-cap decision as the loop carries it from before a model call to its seal. */
type ThinkingCapPlan = {
  decision: ThinkingCapDecision
  signals: ThinkingCapSignals
  unattended: boolean
  authority: Authority
  enforced: boolean
  /** The budget the request carries; null when the decision is the launch budget itself or is only advised. */
  send: number | null
}

/**
 * The turn a batch's review starts with (picture batches): what ended, and what to do, bounded to one redo. The model
 * looks through the contact sheets, says which pictures are good by number, and redoes the bad ones at most once; a
 * redo batch is never reviewed again (`engine/imagegen/batch.ts`).
 */
export function batchReviewText(e: { id: string; name: string; status: 'ended' | 'stopped'; text: string }): string {
  return [
    `[Batch review] Batch ${e.id} "${e.name}" has ${e.status === 'stopped' ? 'stopped' : 'ended'}. The engine started this turn so you review it, as the owner asked.`,
    e.text,
    'Look at its pictures: MakePictures "look" with this batch, one sheet at a time (sixteen pictures a sheet), and LookAt on a single picture when a sheet is too small to judge it.',
    'Then tell the owner in a few lines which pictures are good and which are not, by number, and why. If some are bad and a better prompt or setting would fix them, start ONE redo batch with MakePictures "start" and "redoOf" set to this batch, and show it with a Gallery. Do not start a second redo and do not review a redo.',
    e.status === 'stopped' ? 'The batch stopped early: say why, in plain words, and what the owner can do about it.' : '',
  ].filter(Boolean).join('\n')
}
