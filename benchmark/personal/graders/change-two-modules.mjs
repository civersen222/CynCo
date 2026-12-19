import { answers, verdict } from './lib.mjs'
const lines = [{ name: 'pen', cents: 150, count: 2 }, { name: 'book', cents: 400, count: 1 }]
const plain = '2 x pen: 3.00\n1 x book: 4.00\nTotal: 7.00'
answers('src/pricing.mjs', [
  [['applyDiscount', 700, 15], { value: 595 }],
  [['applyDiscount', 333, 50], { value: 166 }], // half a cent of discount is rounded up: 166.5 becomes 167
  [['applyDiscount', 999, 0], { value: 999 }],
  [['applyDiscount', 999, 100], { value: 0 }],
  [['applyDiscount', 100, -1], { error: 'RangeError' }],
  [['applyDiscount', 100, 101], { error: 'RangeError' }],
  [['applyDiscount', 100, 'ten'], { error: 'RangeError' }],
  [['applyDiscount', 100, '15'], { error: 'RangeError' }],
  [['applyDiscount', 100, { $: 'NaN' }], { error: 'RangeError' }],
  [['subtotal', lines], { value: 700 }],
])
answers('src/invoice.mjs', [
  [['renderInvoice', lines, { discountPercent: 15 }], { value: '2 x pen: 3.00\n1 x book: 4.00\nDiscount (15%): -1.05\nTotal: 5.95' }],
  [['renderInvoice', lines], { value: plain }],
  [['renderInvoice', lines, {}], { value: plain }],
  [['renderInvoice', lines, { discountPercent: 0 }], { value: plain }],
  [['renderInvoice', lines, { discountPercent: 120 }], { error: 'RangeError' }],
])
verdict()
