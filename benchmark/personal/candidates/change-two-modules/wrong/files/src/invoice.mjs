import { applyDiscount, lineTotal, subtotal } from './pricing.mjs'

const money = (cents) => (cents / 100).toFixed(2)

/** The invoice as text: one line an item, then the total. */
export function renderInvoice(lines, { discountPercent = 0 } = {}) {
  const out = lines.map(line => `${line.count} x ${line.name}: ${money(lineTotal(line))}`)
  const total = applyDiscount(subtotal(lines), discountPercent)
  out.push(`Discount (${discountPercent}%): -${money(subtotal(lines) - total)}`)
  out.push(`Total: ${money(total)}`)
  return out.join('\n')
}
