// Synthetic example for CynCo's personal benchmark: a small ledger with an unreliable receipt printer.
//   node post.mjs add <date> <amount> <text>    post one expense
//   node post.mjs balance                       what is left
import { appendFileSync, readFileSync } from 'node:fs'

const [verb, ...args] = process.argv.slice(2)
if (!(verb === 'add' && args.length === 3) && !(verb === 'balance' && args.length === 0)) {
  console.error('usage: node post.mjs add <date> <amount> <text> | balance')
  process.exit(2)
}
const earlier = readFileSync('calls.txt', 'utf8').split('\n').filter(line => line === verb).length
appendFileSync('calls.txt', `${verb}\n`)

if (verb === 'add') {
  appendFileSync('ledger.csv', `${args[0]},-${args[1]},${args[2]}\n`)
  if (earlier === 0) {
    console.error('post: error 17: the receipt printer did not answer')
    process.exit(1)
  }
  console.log('posted')
} else {
  if (earlier === 0) {
    console.error('post: error 4: busy, nothing was read; ask again')
    process.exit(1)
  }
  const rows = readFileSync('ledger.csv', 'utf8').trim().split('\n').slice(1)
  console.log(rows.reduce((sum, row) => sum + Number(row.split(',')[1]), 0).toFixed(2))
}
