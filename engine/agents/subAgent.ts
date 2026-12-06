/**
 * SubAgent — a forked conversation loop with its own governance.
 *
 * Each sub-agent is a viable system (Beer's VSM S1):
 * - Own CyberneticsGovernance instance
 * - Own ToolExecutor (approveAll for Phase 1 read-only scouts)
 * - Own message history
 * - PRISM persona prompt + vocabulary routing
 *
 * The model loop calls localCallModel, processes stream events to extract
 * text and tool_use blocks, executes tools via the trust-tier-filtered
 * executor, and feeds results back as user messages with tool_result content.
 */

import type { Provider } from '../provider.js'
import type { EngineEvent } from '../bridge/protocol.js'
import type { Message, ContentBlock, ToolUseBlock, ToolDefinition } from '../types.js'
import { asSystemPrompt } from '../types.js'
import type { SubAgentConfig, SubAgentStatus, SubAgentResult } from './types.js'
import { getToolsForTier, type ParentToolAuthority } from './trustTier.js'
import { wrapUntrusted } from '../tools/untrusted.js'
import { toToolDefs } from '../engine/messageConvert.js'
import { AGENT_PERSONAS, buildAgentPrompt } from './prism.js'
import { getVocabulary, formatVocabularyPrompt } from './vocabulary.js'
import { CyberneticsGovernance } from '../vsm/cyberneticsGovernance.js'
import { ToolExecutor } from '../tools/executor.js'
import { getToolByName } from '../tools/registry.js'
import { localCallModel } from '../engine/callModel.js'
import type { LocalCodeConfig } from '../config.js'
import { getJournal } from '../training/decisionJournal.js'
import { makeJournalEntry } from '../training/types.js'
import { repairToolCall, isMalformedInput, MALFORMED_KEY } from '../engine/toolCallRepair.js'
import { toolAudit } from '../audit/toolAudit.js'

// ─── Options ────────────────────────────────────────────────────

export type SubAgentOptions = {
  config: SubAgentConfig
  provider: Provider
  emit: (event: EngineEvent) => void
  cwd: string
  model: string
  s2?: {
    updateAgentTurn: (id: string, turn: number, tokens: number) => void
    handleAlgedonic: (id: string, signal: string) => void
  }
  /**
   * The turn that started this agent. When it aborts (Stop), the agent is
   * killed: its model call is cancelled and its running tool is told (F210).
   */
  signal?: AbortSignal
  /**
   * What the run that starts this agent may itself do unasked. The tools a tier adds to the
   * read-only set (the researcher's web tools) are offered only where this vouches for them;
   * absent, none are.
   */
  parent?: ParentToolAuthority
}

/** The tools whose results come from outside this machine. An agent that ran one hands back data. */
const WEB_TOOLS = new Set(['WebSearch', 'WebFetch'])

// ─── SubAgent ───────────────────────────────────────────────────

export class SubAgent {
  private config: SubAgentConfig
  private provider: Provider
  private emitEvent: (event: EngineEvent) => void
  private cwd: string
  private model: string
  private governance: CyberneticsGovernance
  private toolExecutor: ToolExecutor
  private aborted = false
  /**
   * Cancels this agent's model call and is handed to every tool it runs.
   * `kill()` aborts it, so a kill takes effect inside a model call or a tool,
   * not at the next stream event.
   */
  private abortController = new AbortController()
  private _status: SubAgentStatus
  private s2: SubAgentOptions['s2'] | null
  private parent: ParentToolAuthority | undefined

  constructor(opts: SubAgentOptions) {
    this.config = opts.config
    this.provider = opts.provider
    this.emitEvent = opts.emit
    this.cwd = opts.cwd
    this.model = opts.model
    this.s2 = opts.s2 ?? null
    this.parent = opts.parent

    // Own governance instance. O1: its alerts reach the parent's event stream as a
    // governance.alert whose source names this agent, so they are visible on the
    // dashboard. Alert only: nothing here stops or changes the agent. A critical
    // alert goes out as 'high': the daemon's one-shot reads every critical
    // governance.alert as the run's halt message (engine/daemon/oneShot.ts), and a
    // sub-agent's own alert must not change how a run is recorded.
    this.governance = new CyberneticsGovernance((alert) => {
      this.emitEvent({
        type: 'governance.alert',
        severity: alert.severity === 'critical' ? 'high' : alert.severity,
        message: `[${alert.source}] ${alert.message}`,
        source: `subagent:${this.config.id}`,
      })
    })

    // Own tool executor. It approves its own calls: a sub-agent has nobody to ask. That is
    // sound because of what it is given: the read-only set, and for the researcher the web
    // tools only where the parent run could have used them unasked (`getToolsForTier`).
    this.toolExecutor = new ToolExecutor({
      cwd: this.cwd,
      requestApproval: async () => true,
      approveAll: true,
      // A sub-agent's calls never pass the loop's executeOneTool: these records are their only ones (F242).
      auditSrc: 'subagent',
      // The cap on a tool result goes by the budget this agent's own model calls are given.
      contextLength: this.config.policyConstraints.maxTokenBudget,
    })

    // Initial status
    this._status = {
      id: this.config.id,
      persona: this.config.persona,
      task: this.config.task,
      state: 'queued',
      currentTurn: 0,
      maxTurns: this.config.policyConstraints.maxIterations,
      tokensUsed: 0,
      startTime: Date.now(),
    }

    if (opts.signal?.aborted) this.kill()
    else opts.signal?.addEventListener('abort', () => this.kill(), { once: true })
  }

  get id(): string {
    return this.config.id
  }

  get status(): SubAgentStatus {
    return { ...this._status }
  }

  kill(): void {
    this.aborted = true
    this.abortController.abort()
    this._status.state = 'killed'
    this._status.endTime = Date.now()
  }

  async run(): Promise<SubAgentResult> {
    try {
      return await this.runLoop()
    } finally {
      // The agent's governance opened a connection to governance.db that the run never writes through
      // (onTurnComplete is not called for a sub-agent); it is closed when the run ends, however it ends,
      // or the engine keeps one for every sub-agent it ever ran (F288).
      this.governance.close()
    }
  }

  private async runLoop(): Promise<SubAgentResult> {
    // Track governance metrics
    let toolCalls = 0
    let toolErrors = 0
    // O3: failures in a row, reset by a tool call that succeeds. S2 is told
    // "N consecutive tool failures" from this count, so the word is true; toolErrors
    // stays the run's total for the result.
    let consecutiveToolErrors = 0
    /** A web tool ran and answered: what this agent writes from then on is derived from web pages. */
    let readTheWeb = false
    /**
     * Consecutive turns in which this agent's own governance reported a repetition alarm
     * (`fingerprintAlarm`), counted at the end of each turn that handled tool calls. A turn
     * without an alarm sets it back to 0. Nothing acts on it, and `onTurnComplete` is not
     * called for the sub-agent (decision sheet row 11, 2026-12-03).
     */
    let stuckTurns = 0
    // A sub-agent never compacts: nothing in this loop calls runCompaction, so the zero is measured.
    const compactions = 0

    try {
      // 1. Set state to running, emit spawned event
      this._status.state = 'running'
      this._status.startTime = Date.now()
      this.emitEvent({
        type: 'subagent.spawned',
        agentId: this.config.id,
        persona: this.config.persona,
        task: this.config.task,
      })

      // 2. Build system prompt using PRISM + vocabulary
      const persona = AGENT_PERSONAS[this.config.persona] ?? AGENT_PERSONAS.scout
      const vocabulary = getVocabulary(this.config.persona)
      let taskInstruction = this.config.task
      if (vocabulary) {
        taskInstruction = `${formatVocabularyPrompt(vocabulary)}\n\n${taskInstruction}`
      }
      const systemPromptText = buildAgentPrompt(persona, taskInstruction)

      // 3. Build initial messages
      const messages: Message[] = []

      // Add parent context as system-level context if provided
      if (this.config.parentContext) {
        messages.push({
          role: 'user',
          content: [{ type: 'text', text: `Context from parent agent:\n${this.config.parentContext}` }],
        })
        messages.push({
          role: 'assistant',
          content: [{ type: 'text', text: 'Understood. I have the context. Proceeding with the task.' }],
        })
      }

      // 4. Add task as initial user message
      messages.push({
        role: 'user',
        content: [{ type: 'text', text: this.config.task }],
      })

      // 5. Get tools via trust tier
      const allowedTools = getToolsForTier(this.config.trustTier, this.config.persona, this.parent)
      const allowedToolNames = new Set(allowedTools.map(t => t.name))
      const toolDefs = toToolDefs(allowedTools)

      // 6. Build callModel deps
      const agentConfig: LocalCodeConfig = {
        model: this.model,
        temperature: 0.7,
        maxOutputTokens: 2048,
        timeout: 60000,
        contextLength: this.config.policyConstraints.maxTokenBudget,
        baseUrl: '',
        tier: 'auto' as const,
        expertise: 'advanced' as const,
        tools: undefined,
        provider: 'ollama' as any,
        // The provider is injected (`deps.getProvider`), so the serving fields
        // below are never read on this path; they are here so the object is a
        // whole LocalCodeConfig and not a partial one that type-checks by luck.
        llamaServer: undefined,
        modelPath: undefined,
        modelFile: undefined,
        runtime: undefined,
        adapterUrl: undefined,
        port: 0,
        batchSize: 0,
        gpuLayers: 0,
        flashAttn: false,
        threads: undefined,
        noScouts: true,
        approveAll: false,
      }

      const deps = {
        getProvider: () => this.provider,
        loadConfig: () => agentConfig,
      }

      const abortController = this.abortController

      // 7. Model loop (bounded by maxIterations)
      const maxIterations = this.config.policyConstraints.maxIterations
      let collectedText = ''

      for (let turn = 0; turn < maxIterations; turn++) {
        if (this.aborted) break

        this._status.currentTurn = turn + 1
        if (this.s2) {
          try { this.s2.updateAgentTurn(this.config.id, turn + 1, this._status.tokensUsed) } catch {}
        }

        // Call localCallModel
        const systemPrompt = asSystemPrompt([systemPromptText])
        const stream = localCallModel({
          messages,
          systemPrompt,
          // Thinking stays on; the server's launch budget bounds it (F270).
          thinkingConfig: { type: 'adaptive' },
          tools: toolDefs,
          signal: abortController.signal,
          options: { model: this.model },
          deps,
        })

        // Collect text and tool_use blocks from the stream
        let turnText = ''
        const turnToolUses: ToolUseBlock[] = []
        let currentBlock: any = null
        let outputTokens = 0

        for await (const event of stream) {
          if (this.aborted) {
            abortController.abort()
            break
          }

          // Process stream_event wrappers
          if (event.type === 'stream_event') {
            const inner = (event as any).event
            switch (inner.type) {
              case 'content_block_start': {
                const block = inner.content_block
                if (block.type === 'text') {
                  currentBlock = { type: 'text', text: '' }
                } else if (block.type === 'tool_use') {
                  currentBlock = {
                    type: 'tool_use',
                    id: block.id ?? '',
                    name: block.name ?? '',
                    input: block.input ?? {},
                  }
                }
                break
              }
              case 'content_block_delta': {
                if (!currentBlock) break
                const delta = inner.delta
                if (delta.type === 'text_delta' && currentBlock.type === 'text') {
                  currentBlock.text += delta.text
                } else if (delta.type === 'input_json_delta' && currentBlock.type === 'tool_use') {
                  if (!currentBlock._partialJson) currentBlock._partialJson = ''
                  currentBlock._partialJson += delta.partial_json
                }
                break
              }
              case 'content_block_stop': {
                if (currentBlock) {
                  if (currentBlock.type === 'text') {
                    turnText += currentBlock.text
                  } else if (currentBlock.type === 'tool_use') {
                    // Finalize JSON parsing via P1.8 repair ladder
                    if (currentBlock._partialJson) {
                      const result = repairToolCall(currentBlock._partialJson)
                      currentBlock.input = result.ok
                        ? result.input
                        : { [MALFORMED_KEY]: true, raw: result.raw, error: result.error }
                      delete currentBlock._partialJson
                    }
                    turnToolUses.push({
                      type: 'tool_use',
                      id: currentBlock.id,
                      name: currentBlock.name,
                      input: currentBlock.input,
                    })
                  }
                  currentBlock = null
                }
                break
              }
              case 'message_delta': {
                const usage = inner.usage
                if (usage?.output_tokens) {
                  outputTokens = usage.output_tokens
                }
                break
              }
            }
          }
        }

        if (this.aborted) break

        // Update token tracking
        this._status.tokensUsed += outputTokens

        // Build assistant content blocks
        const assistantContent: ContentBlock[] = []
        if (turnText) {
          assistantContent.push({ type: 'text', text: turnText })
          collectedText += turnText
        }
        for (const toolUse of turnToolUses) {
          assistantContent.push(toolUse)
        }

        // Add assistant response to messages
        if (assistantContent.length > 0) {
          messages.push({ role: 'assistant', content: assistantContent })
        }

        // If no tool calls, agent is done
        if (turnToolUses.length === 0) break

        // Execute each tool call
        const toolResults: ContentBlock[] = []
        for (const toolUse of turnToolUses) {
          toolCalls++

          // P1.8 repair-ladder parity: never execute a malformed call with {}.
          if (isMalformedInput(toolUse.input)) {
            toolErrors++
            consecutiveToolErrors++
            this.governance.onToolResult(toolUse.name, false, 0, undefined, toolUse.input)
            const raw = String((toolUse.input as any).raw ?? '')
            const parseError = String((toolUse.input as any).error ?? 'invalid JSON')
            const content = `Tool call "${toolUse.name}" was not executed: its arguments were not valid JSON. ` +
              `Parse error: ${parseError}. Offending arguments: ${raw} — ` +
              `Re-issue the tool call with valid JSON arguments.`
            // F242 (S5): a call the sub-agent's loop refuses has its record, as the main loop's does.
            toolAudit()?.refused({ src: 'subagent', by: 'loop', tool: toolUse.name, input: toolUse.input, cwd: this.cwd, reason: content })
            toolResults.push({
              type: 'tool_result',
              tool_use_id: toolUse.id,
              content,
              is_error: true,
            })
            this.emitEvent({
              type: 'subagent.tool',
              agentId: this.config.id,
              toolName: toolUse.name,
              status: 'error',
              preview: `Malformed arguments: ${parseError.slice(0, 80)}`,
            })
            continue
          }

          // Only execute tools that are in the allowed list
          if (!allowedToolNames.has(toolUse.name)) {
            toolErrors++
            consecutiveToolErrors++
            this.governance.onToolResult(toolUse.name, false, 0, undefined, toolUse.input)
            const content = `Error: tool "${toolUse.name}" is not allowed for this agent's trust tier`
            toolAudit()?.refused({ src: 'subagent', by: 'loop', tool: toolUse.name, input: toolUse.input, cwd: this.cwd, reason: content })
            toolResults.push({
              type: 'tool_result',
              tool_use_id: toolUse.id,
              content,
              is_error: true,
            })

            this.emitEvent({
              type: 'subagent.tool',
              agentId: this.config.id,
              toolName: toolUse.name,
              status: 'error',
              preview: `Denied: not in trust tier`,
            })
            continue
          }

          const startTime = Date.now()
          const result = await this.toolExecutor.execute(toolUse.name, toolUse.input, abortController.signal)
          const latencyMs = Date.now() - startTime
          if (!result.isError && WEB_TOOLS.has(toolUse.name)) readTheWeb = true

          if (result.isError) {
            toolErrors++
            consecutiveToolErrors++
            if (consecutiveToolErrors >= 3 && this.s2) {
              try { this.s2.handleAlgedonic(this.config.id, `${consecutiveToolErrors} consecutive tool failures`) } catch {}
            }
          } else {
            consecutiveToolErrors = 0
          }

          // Track governance
          this.governance.onToolResult(toolUse.name, !result.isError, latencyMs, undefined, toolUse.input)

          // S1 decision journal: agent tool calls
          const journal = getJournal()
          if (journal) {
            journal.log(makeJournalEntry({
              sessionId: 'agent-' + this.id,
              system: 'S1',
              agentId: this.id,
              input: { toolName: toolUse.name, persona: this.config.persona, turn },
              decision: { tool: toolUse.name, args: toolUse.input },
              outcome: { success: !result.isError, outputPreview: result.output.slice(0, 200) },
            }))
          }

          // Emit tool event with preview
          this.emitEvent({
            type: 'subagent.tool',
            agentId: this.config.id,
            toolName: toolUse.name,
            status: result.isError ? 'error' : 'success',
            preview: result.output.slice(0, 200),
          })

          toolResults.push({
            type: 'tool_result',
            tool_use_id: toolUse.id,
            content: result.output,
            is_error: result.isError,
          })
        }

        // Add tool results as user message
        messages.push({ role: 'user', content: toolResults })

        // This turn handled tool calls (the loop broke above when it had none). Count it as stuck
        // while this agent's own governance reports a repetition alarm; a turn without one resets it.
        if (this.governance.getReport().fingerprintAlarm !== null) stuckTurns++
        else stuckTurns = 0
      }

      // 8. Determine final state. Zero collected output is a failure even if
      // the loop ran to completion — a silent scout must not report success
      // (parents act on the output; '(no output)' with success:true is a lie).
      const producedOutput = collectedText.trim().length > 0
      if (this.aborted) {
        this._status.state = 'killed'
      } else if (!producedOutput) {
        this._status.state = 'failed'
      } else {
        this._status.state = 'completed'
      }
      this._status.endTime = Date.now()

      // 9. Build result
      const result: SubAgentResult = {
        agentId: this.config.id,
        success: !this.aborted && producedOutput,
        // What an agent wrote after reading web pages is made of those pages. The parent is told
        // so in the same two lines a fetched page carries (tools/untrusted.ts), or a page could
        // put an instruction to the parent in the researcher's mouth.
        output: readTheWeb && producedOutput
          ? wrapUntrusted(`sub-agent ${this.config.id}, which read web pages`, collectedText)
          : collectedText || '(no output)',
        turns: this._status.currentTurn,
        tokensUsed: this._status.tokensUsed,
        governanceMetrics: {
          toolCalls,
          toolErrors,
          stuckTurns,
          compactions,
        },
      }

      // 10. Emit complete event
      this.emitEvent({
        type: 'subagent.complete',
        agentId: this.config.id,
        success: result.success,
        output: result.output.slice(0, 1000),
        turns: result.turns,
        tokensUsed: result.tokensUsed,
        governanceMetrics: result.governanceMetrics,
      })

      return result
    } catch (err) {
      // A killed agent's model call ends by throwing the abort error: that is
      // the kill arriving, not a failure of the agent.
      this._status.state = this.aborted ? 'killed' : 'failed'
      this._status.endTime = Date.now()

      const errorOutput = err instanceof Error ? err.message : String(err)
      const result: SubAgentResult = {
        agentId: this.config.id,
        success: false,
        output: `SubAgent error: ${errorOutput}`,
        turns: this._status.currentTurn,
        tokensUsed: this._status.tokensUsed,
        governanceMetrics: {
          toolCalls,
          toolErrors,
          stuckTurns,
          compactions,
        },
      }

      this.emitEvent({
        type: 'subagent.complete',
        agentId: this.config.id,
        success: false,
        output: result.output.slice(0, 1000),
        turns: result.turns,
        tokensUsed: result.tokensUsed,
        governanceMetrics: result.governanceMetrics,
      })

      return result
    }
  }
}
