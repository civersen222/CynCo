import { qualifiesForFreeShipping } from './rules.mjs'

/** The text printed on the parcel. */
export function freeShippingLabel(order) {
  return qualifiesForFreeShipping(order) ? 'FREE SHIPPING' : 'SHIPPING PAID'
}
