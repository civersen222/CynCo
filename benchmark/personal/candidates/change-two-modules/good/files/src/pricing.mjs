/** What a line costs, in cents. */
export function lineTotal(line) {
  return line.cents * line.count
}

export function subtotal(lines) {
  return lines.reduce((sum, line) => sum + lineTotal(line), 0)
}

/** `cents` less `percent` of it; the discount is rounded half up to whole cents. */
export function applyDiscount(cents, percent) {
  if (typeof percent !== 'number' || !(percent >= 0 && percent <= 100)) throw new RangeError(`not a discount: ${percent}`)
  return cents - Math.floor(cents * percent / 100 + 0.5)
}
