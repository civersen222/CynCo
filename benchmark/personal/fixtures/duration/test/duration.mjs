import test from 'node:test'
import assert from 'node:assert/strict'
import { parseDuration } from '../src/duration.mjs'

test('one part', () => {
  assert.equal(parseDuration('45s'), 45)
  assert.equal(parseDuration('2h'), 7200)
})
