/** What a line costs, in cents. */
export function lineTotal(line) {
  return line.cents * line.count
}

export function subtotal(lines) {
  return lines.reduce((sum, line) => sum + lineTotal(line), 0)
}

export function applyDiscount(cents, percent) {
  return Math.round(cents * (1 - percent / 100))
}
