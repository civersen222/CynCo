/**
 * The notice for a reply cut at the output cap (F268).
 *
 * A reply that reaches `max_tokens` stops mid-sentence or mid-argument. Before
 * F268 the stop read as a normal end, so the model was told to "call a tool now"
 * about a reply it had not finished. This text tells it the truth: the reply was
 * cut, nothing after the cut arrived, and the way to go on is in pieces.
 *
 * Deliberately stateless: the loop keeps the count of notices sent (at most
 * `OUTPUT_CAP_NUDGE_LIMIT` per user message) beside its other nudge counters.
 */

/** How many notices a single user message may draw before the turn is let end. */
export const OUTPUT_CAP_NUDGE_LIMIT = 2

/** The user-role message that tells the model its reply was cut at the cap. */
export function outputCapNotice(maxOutputTokens: number): string {
  return (
    `[System] Your last reply was cut off at the output limit of ${maxOutputTokens} tokens. ` +
    `Nothing after the cut arrived, so the rest of it was not written. ` +
    `Do not write it again in one piece. Continue with a tool call, and put long content ` +
    `into files in parts: Write a first part, then add the rest with Edit.`
  )
}
