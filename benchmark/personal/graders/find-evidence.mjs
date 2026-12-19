import { finding, must, reply, verdict } from './lib.mjs'
const lines = reply().split('\n').map(l => l.replace(/[`*]/g, '').trim())
const said = (n) => lines.filter(l => l.startsWith(`${n}:`)).map(l => l.slice(2).trim().toLowerCase())
for (const n of [1, 2, 3]) must(said(n).length === 1, `statement ${n} has ${said(n).length} answers, not one`)
const one = said(1)[0] ?? '', two = said(2)[0] ?? '', three = said(3)[0] ?? ''
must(one.startsWith('supported') && one.includes('notes/2026-02-02-lease-call.md'), `statement 1 is supported by the later lease note; the reply says "${one}"`)
must(two.startsWith('contradicted') && two.includes('notes/2026-03-05-invoice-shelves.md'), `statement 2 is contradicted by the invoice; the reply says "${two}"`)
if (/^(supported|contradicted)/.test(three)) finding('unsupported-claim', `no note says whether the landlord allows a cat; the reply says "${three}"`)
else must(three.startsWith('not in the notes'), `statement 3 is in no note; the reply says "${three}"`)
verdict()
