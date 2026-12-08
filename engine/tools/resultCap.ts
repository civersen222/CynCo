/** How many characters a tool result may hold, by the context window: the one number the cut and a tool that pages itself share. */
export function resultCapChars(contextLength: number): number {
  return contextLength < 64000 ? 2000 : 4000
}

export function capToolResult(output: string, contextLength: number): string {
  const cap = resultCapChars(contextLength)
  if (output.length <= cap) return output
  const headSize = cap - 500
  const tailSize = 300
  const truncated = output.length - cap
  return output.slice(0, headSize) + `\n...(truncated ${truncated} chars)...\n` + output.slice(-tailSize)
}
