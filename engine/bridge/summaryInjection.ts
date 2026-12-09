/**
 * Helpers for deciding when to inject a summary-request message into a conversation
 * that has completed tool use but produced no explanatory text from the model.
 *
 * See design spec: docs/superpowers/specs/2026-04-16-ux-completion-design.md §3
 */

import type { Message } from '../types.js'

const SUMMARY_TEXT_THRESHOLD_CHARS = 40

/**
 * Decide whether the current exiting turn warrants an injected summary request.
 *
 * Returns true iff ALL of:
 *   - stop reason is 'end_turn' (natural completion, not error/abort/truncation)
 *   - at least one tool was used at some point in this session (runModelLoop invocation)
 *   - the model's final assistant text, after whitespace strip, is < 40 chars
 *   - we have not already injected a summary during this session (single-shot)
 */
export function shouldInjectSummary(
  assistantText: string,
  stopReason: string,
  toolsUsedInSession: string[],
  alreadyInjected: boolean,
): boolean {
  if (alreadyInjected) return false
  if (stopReason !== 'end_turn') return false
  if (toolsUsedInSession.length === 0) return false
  const stripped = assistantText.trim()
  if (stripped.length >= SUMMARY_TEXT_THRESHOLD_CHARS) return false
  return true
}

/**
 * The tools a summary is asked about: the ones that did the user's work.
 *
 * RenderUI is left out because a turn whose only tool drew the answer is a
 * prose answer already: narrating a card under the card is noise. The contract
 * tools are left out because they are the engine's bookkeeping, not work the
 * user asked for (F298): on 2026-12-08 the request read "summarize what you
 * just did with the Bash, ContractAssertPass tools", and the model answered
 * with a paragraph about marking contract assertions as passed. A turn that
 * called nothing else has nothing to summarise.
 */
export function summaryTools(toolsUsedInSession: string[]): string[] {
  return toolsUsedInSession.filter(t => t !== 'RenderUI' && !t.startsWith('Contract'))
}

/**
 * Build a user message that asks the model to summarize what it just did.
 */
export function buildSummaryInjectionMessage(toolsUsedInSession: string[]): Message {
  const unique = Array.from(new Set(toolsUsedInSession))
  let phrasing: string
  if (unique.length === 0) {
    phrasing = 'Before we wrap up, briefly summarize what you just accomplished — 2–3 sentences is plenty.'
  } else if (unique.length === 1) {
    phrasing = `Before we wrap up, briefly summarize what you just did with the ${unique[0]} tool — 2–3 sentences is plenty.`
  } else {
    const list = unique.join(', ')
    phrasing = `Before we wrap up, briefly summarize what you just did with the ${list} tools — 2–3 sentences is plenty.`
  }
  return {
    role: 'user',
    content: [{ type: 'text', text: phrasing }],
  }
}
