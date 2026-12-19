import { lineTotal, subtotal } from './pricing.mjs'

const money = (cents) => (cents / 100).toFixed(2)

/** The invoice as text: one line an item, then the total. */
export function renderInvoice(lines) {
  const out = lines.map(line => `${line.count} x ${line.name}: ${money(lineTotal(line))}`)
  out.push(`Total: ${money(subtotal(lines))}`)
  return out.join('\n')
}
