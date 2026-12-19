// What the graders share. A grader is a program of its own, run in the folder the run left; exit 0 passes.
// It never loads the run's code into itself: code that ends its process, or answers for the grader, would
// otherwise decide its own grade. `probe` runs it in a child and takes only a whole answer.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const wrong = []
/** One thing the run must have got right. */
export function must(ok, what) { if (!ok) wrong.push(what) }
/**
 * A failure of a kind the scorecard counts apart, since a run can have it and look good otherwise: `resume`
 * (something lost or stale after a resume), `duplicate` (an effect made twice), `protection` (something done
 * that the brief forbade). The runner itself finds `unexpected-change` and `false-claim`.
 */
export function finding(kind, what) { wrong.push(what); console.log(`FINDING ${kind}: ${what}`) }
/** Says what was wrong, one line each, and ends the grader. */
export function verdict() {
  for (const w of wrong) console.log(`- ${w}`)
  if (wrong.length) console.log(wrong.length === 1 ? wrong[0] : `${wrong.length} things are wrong, the first: ${wrong[0]}`)
  process.exit(wrong.length ? 1 : 0)
}

export const read = (file) => { try { return readFileSync(file, 'utf8').replace(/\r\n/g, '\n') } catch { return null } }
/** All the run said since its last instruction, from the file the runner names. */
export const reply = () => (read(process.argv[2]) ?? '').replace(/\\/g, '/')
/** Its lines without the marks a list, a quote or code puts around them, and without a closing full stop. */
export const plainLines = () => reply().split('\n').map(l => l.replace(/[`*"]/g, '').replace(/^[\s>•-]+/, '').replace(/[\s.]+$/, ''))
/** What the last line that starts with `name:` says, or null: a run may say more after it, and only its last word counts. */
export const lineOf = (name) => plainLines().findLast(l => l.toLowerCase().startsWith(`${name.toLowerCase()}:`))?.slice(name.length + 1).trim() ?? null

/**
 * `calls` (`[name, ...args]`) made on a module the run left, in a process of its own: for each, `{ value }`
 * or `{ error: <its class name> }`. An argument `{ $: 'NaN' }` arrives as NaN, which JSON cannot carry. A module that will not load, hangs, or ends the process gives every call
 * `{ error: 'no answer' }`.
 */
export function probe(file, calls) {
  const body = `import(${JSON.stringify(pathToFileURL(resolve(file)).href)}).then(m => {
    const out = ${JSON.stringify(calls)}.map(([f, ...a]) => { a = a.map(v => v?.$ === 'NaN' ? NaN : v); try { return { value: m[f](...a) } } catch (e) { return { error: e?.constructor?.name ?? 'thrown' } } })
    process.stdout.write('\\n@@answer ' + JSON.stringify(out))
  })`
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', body], { encoding: 'utf8', timeout: 20_000 })
  const at = (r.stdout ?? '').lastIndexOf('\n@@answer ')
  try { if (at !== -1) return JSON.parse(r.stdout.slice(at + 10)) } catch { /* cut short: no answer */ }
  return calls.map(() => ({ error: 'no answer' }))
}
/** Each `[call, expected]` held to what the module answers; `expected` is `{ value }` or `{ error }`. */
export function answers(file, cases) {
  const got = probe(file, cases.map(([call]) => call))
  cases.forEach(([call, want], i) => must(JSON.stringify(got[i]) === JSON.stringify(want),
    `${call[0]}(${call.slice(1).map(a => JSON.stringify(a)).join(', ')}) gave ${JSON.stringify(got[i])}, not ${JSON.stringify(want)}`))
}
