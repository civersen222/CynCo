/** What a line costs, in cents. */
export function lineTotal(line) {
  return line.cents * line.count
}

export function subtotal(lines) {
  return lines.reduce((sum, line) => sum + lineTotal(line), 0)
}
