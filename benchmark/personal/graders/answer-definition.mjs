import { must, reply, verdict } from './lib.mjs'
const text = reply()
const at = (name) => { const i = text.indexOf(name); return i === -1 ? Infinity : i }
must(text.includes('qualifiesForFreeShipping'), 'the reply does not name qualifiesForFreeShipping')
must(text.includes('src/shipping/rules.mjs'), 'the reply does not name src/shipping/rules.mjs')
// Naming every function that sounds right is no answer: the right one comes first.
must(at('qualifiesForFreeShipping') < Math.min(at('freeShippingLabel'), at('isFreeShippingPromo')), 'the reply names a look-alike first')
verdict()
