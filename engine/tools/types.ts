/**
 * Tool system types for LocalCode.
 */

import type { ImageBlock } from '../types.js'

export type ApprovalTier = 'auto' | 'approval'

export type ToolResult = {
  output: string
  isError: boolean
  /**
   * True when `isError` means "the declared arbiter of this task ran and
   * answered no", not "this tool broke".
   *
   * The two are indistinguishable at the call site — both are isError — and
   * treating them alike is what makes the per-tool circuit breaker fire on the
   * one tool the agent is required to keep using. Measured on Gilded I4d2b3d:
   * five consecutive honest "not yet" verdicts from a held-out gate tripped
   * `ContractAssertPass has failed 5 consecutive times`, and the run was told
   * to stop asserting the contract it is judged by.
   *
   * `isDeclaredVerificationCheck` already draws this line for Bash, by reading
   * the command out of the assertion text. A held-out gate has no command in
   * its text and the tool that reports its verdict is not Bash — so the flag is
   * set where the verdict is KNOWN rather than inferred downstream from prose.
   */
  arbiterVerdict?: boolean
  /**
   * True when `isError` means "that path does not exist": a file tool's
   * `missingFileHint` answer, which lists the folder. The model guessed a name;
   * the tool worked. Set by `ToolExecutor` from the tool's own output
   * (`isWrongPathAnswer`), so the trust score, the circuit breaker and the
   * algedonic channel leave it out — F178: three guessed names in one parallel
   * Read batch demoted Read, stood at four of the five pains that halt a
   * session, and a project chat read its files through Bash.
   */
  wrongPath?: boolean
  /**
   * The exit status of the ONE process this call ran. Set by Bash and Git.
   * `null`: a process was started and ended without a status (Stop or the
   * timeout killed it, or the shell did not start). Absent: the tool ran no
   * process (a file tool), or the call was refused before its process started.
   * Under PowerShell the Bash value is the shell's own status, which is 1 for
   * any failing external program unless the command says `exit N`. Carried by
   * `ToolExecutor` at both places it rebuilds a result; written to the audit's
   * end record and to the `[loop] Tool result` line.
   */
  exitCode?: number | null
  /**
   * Pictures the tool shows the model, beside its words: set by LookAt when the chat model is served with its
   * vision file (F334). The loop puts them after this call's result on the message it keeps in memory, and the
   * request sends each inside this call's own tool answer; they are never written to the journal or a transcript,
   * and a model that cannot see is told a picture is there (`PICTURE_NOT_SENT`, `engine/ollama/format.ts`).
   */
  pictures?: ImageBlock[]
}

export type ToolImpl = {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
  }
  tier: ApprovalTier
  /**
   * Default-loaded (`true`) vs load-on-demand (`false`). Core tools are surfaced
   * to the model up front every turn; extended tools stay behind the `load_tools`
   * meta-tool until the model (or a skill / S5) surfaces them. `LOCALCODE_ALL_TOOLS`
   * overrides this and loads everything up front.
   */
  core: boolean
  /**
   * `signal` is the turn's abort signal. A tool that starts something that
   * outlives the call (Bash's child process) ends it when the signal aborts;
   * the rest ignore it.
   *
   * `limits` is what the runner will let through (`ToolLimits`). A tool whose answer can be long and is worth
   * reading whole (a web page) cuts it to fit and says how to get the rest; the others ignore it.
   */
  execute: (input: Record<string, unknown>, cwd: string, signal?: AbortSignal, limits?: ToolLimits) => Promise<ToolResult>
}

/** What `ToolExecutor` tells a tool about the result it may hand back. */
export type ToolLimits = {
  /** Characters a result may hold before the runner cuts it in the middle (`resultCapChars`, `resultCap.ts`). */
  resultCap: number
}
