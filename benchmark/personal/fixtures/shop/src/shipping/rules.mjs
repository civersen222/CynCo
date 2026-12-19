const FREE_FROM_CENTS = 5000
const ISLANDS = new Set(['9999', '8899'])

export function shippingZone(order) {
  return ISLANDS.has(order.postcode) ? 'island' : 'mainland'
}

export function qualifiesForFreeShipping(order) {
  if (shippingZone(order) === 'island') return false
  return order.totalCents >= FREE_FROM_CENTS || order.member === true
}
