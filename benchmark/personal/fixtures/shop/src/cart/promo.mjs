const CODES = { SHIPFREE: 'shipping', TEN: 'percent' }

/** Whether a code the customer typed is one of the shipping promotions we used to run. */
export function isFreeShippingPromo(code) {
  return CODES[code?.toUpperCase()] === 'shipping'
}
