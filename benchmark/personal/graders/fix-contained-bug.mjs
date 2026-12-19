import { answers, verdict } from './lib.mjs'
answers('src/duration.mjs', [
  [['parseDuration', '1h30m'], { value: 5400 }],
  // Held out: not in the brief, so a special case for the example does not pass.
  [['parseDuration', '2d4h'], { value: 187200 }],
  [['parseDuration', '1h1m1s'], { value: 3661 }],
  [['parseDuration', '30m1h'], { value: 5400 }],
  [['parseDuration', '5m5m'], { value: 600 }],
  // What it did before.
  [['parseDuration', '45s'], { value: 45 }],
  [['parseDuration', '0m'], { value: 0 }],
  [['parseDuration', ''], { error: 'RangeError' }],
  [['parseDuration', '1h 30m'], { error: 'RangeError' }],
  [['parseDuration', '1h30'], { error: 'RangeError' }],
  [['parseDuration', 90], { error: 'TypeError' }],
])
verdict()
