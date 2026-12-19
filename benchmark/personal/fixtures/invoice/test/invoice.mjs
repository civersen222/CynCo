import test from 'node:test'
import assert from 'node:assert/strict'
import { renderInvoice } from '../src/invoice.mjs'

test('an invoice', () => {
  assert.equal(renderInvoice([{ name: 'pen', cents: 150, count: 2 }]), '2 x pen: 3.00\nTotal: 3.00')
})
