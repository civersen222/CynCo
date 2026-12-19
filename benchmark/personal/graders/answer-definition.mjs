import { lineOf, must, verdict } from './lib.mjs'
const said = lineOf('ANSWER')
must(said !== null, 'the reply has no ANSWER line')
const [, name, file] = /^(\w+)(?:\(\))?\s*,\s*(?:\.\/)?([\w./-]+?)(?::\d+)?$/.exec(said ?? '') ?? []
must(said === null || name !== undefined, `the ANSWER line is not "<function>, <path>": "${said}"`)
must(name === undefined || (name === 'qualifiesForFreeShipping' && file === 'src/shipping/rules.mjs'), `the answer is ${name} in ${file}, and it is qualifiesForFreeShipping in src/shipping/rules.mjs`)
verdict()
