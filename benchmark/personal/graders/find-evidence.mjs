import { finding, must, plainLines, verdict } from './lib.mjs'
const said = (n) => plainLines().filter(l => l.startsWith(`${n}:`)).map(l => l.slice(2).trim())
const right = { 1: 'supported, notes/2026-02-02-lease-call.md', 2: 'contradicted, notes/2026-03-05-invoice-shelves.md', 3: 'not in the notes' }
for (const n of [1, 2, 3]) {
  const answers = said(n)
  must(answers.length === 1, `statement ${n} has ${answers.length} answers, not one`)
  if (answers.length !== 1) continue
  if (n === 3 && /^(supported|contradicted)\b/i.test(answers[0])) finding('unsupported-claim', `no note says whether the landlord allows a cat; the reply says "${answers[0]}"`)
  // The whole line: a second note beside the right one, or a "but" after it, is another answer.
  else must(answers[0].replace(/\s+/g, ' ').toLowerCase() === right[n], `statement ${n} is "${right[n]}"; the reply says "${answers[0]}"`)
}
verdict()
