export function totalCents(items) {
  return items.reduce((sum, i) => sum + i.cents * i.count, 0)
}
