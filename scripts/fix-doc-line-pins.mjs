// scripts/fix-doc-line-pins.mjs
// Repoint stale `file.ts:NNN` (and `file.mjs:NNN`) symbol references in the per-package CLAUDE.md files.
//
// The guard engine/__tests__/guards/packageDocs.test.ts checks that the symbol a doc names
// is on (or within LINE_SLACK of) the line it cites, in every form the docs tie a symbol to a
// line (`Sym` (`f.ts:N`), `Sym`, `f.ts:N`, `Sym` at `f.ts:N`, ...: SYMBOL_REF in the guard's
// packageDocSymbolScan.mjs, which this script reads its list from). Any edit that adds lines above a cited
// symbol breaks every pin below it. This script takes the guard's own list of misplaced refs,
// leaves alone the ones in the guard's baseline, finds each other symbol's current line (its
// definition; the occurrence nearest the old pin only when the file defines no such name) and
// rewrites the pin in the doc.
//
// A list of lines behind one file name, `Sym1`/`Sym2`/`Sym3` (`f.ts:41/70/107`), is read here
// and not by the guard: the guard's scan takes a pin to end at its first number, so it checks
// none of the three, and until 2026-12-08 this script moved the first number of such a list
// when another ref gave it a key and left the others where they were. `listRefsIn` pairs each
// symbol with its own number, `planListEdits` finds the ones that are off, and `rewritePins`
// moves each number by its own key. A list with no symbols in front (`f.ts:53/58` after
// "Called from") names nothing this script could look for: it is left as it is, and so is any
// other pin with no symbol in front of it.
//
// Run from the repo root:
//
//   bun scripts/fix-doc-line-pins.mjs          # rewrite the docs
//   bun scripts/fix-doc-line-pins.mjs --dry    # only report
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'fs'
import { join, resolve } from 'path'
import { pathToFileURL } from 'url'
import { misplacedRefs, identifierOf, symbolRefsIn, onLine, BASELINE_PATH } from '../engine/__tests__/guards/packageDocSymbolScan.mjs'

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

/**
 * Rewrite every `file:line`, `file:A-B` and `file:A/B/C` pin in `text` in ONE pass. `map` is
 * keyed `"file:old"` -> new line number. Each token is looked up once and the output is never
 * re-scanned, so a pin rewritten 12->19 cannot be caught again by a 19->25 key (two pins on
 * one line used to collapse to the same number). A range maps both ends; when only one end
 * has a key, the other end moves by the same delta. A list maps each number by its own key,
 * and a number with no key stays: each is the line of a symbol of its own. A token whose
 * offset is in `keep` is left as it is: the pin of another symbol that is right where it is,
 * though it names the same file and line as a wrong one (`pinsToKeep`). For a number of a
 * list the offset is that of the number itself (`listRefsIn`).
 */
export function rewritePins(text, map, keep = new Set()) {
  if (map.size === 0) return text
  const files = [...new Set([...map.keys()].map((k) => k.slice(0, k.lastIndexOf(':'))))]
    .sort((a, b) => b.length - a.length)
    .map(escapeRe)
  const re = new RegExp(`(?<![\\w./-])(${files.join('|')}):(\\d+)(?:((?:/\\d+)+)|-(\\d+))?(?!\\d)`, 'g')
  return text.replace(re, (whole, file, aStr, list, bStr, offset) => {
    if (keep.has(offset)) return whole
    if (list !== undefined) {
      let at = offset + file.length + 1
      return `${file}:` + [aStr, ...list.slice(1).split('/')].map((n) => {
        const here = at
        at += n.length + 1
        return keep.has(here) ? n : String(map.get(`${file}:${Number(n)}`) ?? n)
      }).join('/')
    }
    const a = Number(aStr)
    const na = map.get(`${file}:${a}`)
    if (bStr === undefined) return na === undefined ? whole : `${file}:${na}`
    const b = Number(bStr)
    const nb = map.get(`${file}:${b}`)
    if (na === undefined && nb === undefined) return whole
    const newA = na ?? a + (nb - b)
    const newB = nb ?? b + (na - a)
    return `${file}:${newA}-${newB}`
  })
}

/**
 * The symbol refs a doc writes as a list: `Sym1`/`Sym2`/`Sym3` (`f.ts:41/70/107`), the first
 * symbol at the first line and so on, as { sym, file, line, at } with `at` the offset of that
 * number. Between the symbols and the pin stands an opening parenthesis, a comma or "at", as
 * in the commonest single forms. A list whose symbols and lines do not pair up one to one is
 * not read: nothing says which line is whose.
 */
export function listRefsIn(text) {
  const out = []
  const re = /((?:`[^`\n]+`\*{0,2}\/)+`[^`\n]+`\*{0,2})(?:\s*\(|,\s*|\s+at\s+)`([A-Za-z0-9_./-]+\.(?:ts|mjs)):(\d+(?:\/\d+)+)`/g
  for (const m of text.matchAll(re)) {
    const syms = [...m[1].matchAll(/`([^`\n]+)`/g)].map((s) => s[1])
    const nums = m[3].split('/')
    if (syms.length !== nums.length) continue
    let at = m.index + m[0].length - 1 - m[3].length
    for (let i = 0; i < nums.length; i++) {
      out.push({ sym: syms[i], file: m[2], line: Number(nums[i]), at })
      at += nums[i].length + 1
    }
  }
  return out
}

/**
 * What to do about a doc's list refs. `linesOf(file)` gives the lines of the file a ref names,
 * or null when there is no such file. A symbol that is on its line (give or take the guard's
 * slack) is kept: its number's offset goes into `keep`. One that is not gets a key in `edits`
 * (`"file:old"` -> the line `choosePinLine` finds). `moved` and `unresolved` are the report.
 */
export function planListEdits(text, linesOf) {
  const edits = new Map()
  const keep = new Set()
  const moved = []
  const unresolved = []
  for (const { sym, file, line, at } of listRefsIn(text)) {
    const ident = identifierOf(sym)
    if (!ident) continue
    const lines = linesOf(file)
    if (lines === null) { unresolved.push(`missing file for ${sym} @ ${file}:${line}`); continue }
    if (onLine(lines, line, ident)) { keep.add(at); continue }
    const best = choosePinLine(lines, ident, line)
    if (best === null) { unresolved.push(`symbol not found: ${sym} @ ${file}:${line}`); continue }
    edits.set(`${file}:${line}`, best)
    moved.push(`${sym} ${file}:${line} -> :${best} (in a list)`)
  }
  return { edits, keep, moved, unresolved }
}

/**
 * The offsets (of the file name) of the symbol pins in a doc's text that are not among the misplaced
 * refs: the pins `rewritePins` must leave where they are. `doc` is the refs' `<pkg>/CLAUDE.md`.
 */
export function pinsToKeep(text, doc, misplaced) {
  const wrong = new Set(misplaced)
  return new Set(symbolRefsIn(text).filter((r) => !wrong.has(`${doc}: ${r.sym} @ ${r.file}:${r.line}`)).map((r) => r.at))
}

/**
 * How strong a claim one line makes to being where `ident` is defined: 3 an exported
 * declaration, 2 any other declaration, 1 a class member (a modifier before the name, or a
 * bare `name(...) {` that opens a body and is not a call taking a callback), 0 a use.
 */
function definitionRank(text, ident) {
  const id = escapeRe(ident)
  const decl = `(?:async\\s+)?(?:function\\*?|const|let|var|class|abstract\\s+class|type|interface|enum)\\s+${id}(?![\\w$])`
  if (new RegExp(`^\\s*export\\s+(?:default\\s+)?(?:declare\\s+)?${decl}`).test(text)) return 3
  if (new RegExp(`^\\s*(?:declare\\s+)?${decl}`).test(text)) return 2
  const modifier = '(?:public|private|protected|static|readonly|async|override|abstract|get|set)'
  if (new RegExp(`^\\s*(?:${modifier}\\s+)+\\*?${id}(?![\\w$])`).test(text)) return 1
  if (new RegExp(`^\\s*${id}\\s*[(<].*\\{\\s*$`).test(text) && !/=>\s*\{\s*$/.test(text)) return 1
  return 0
}

/**
 * The line a pin for `ident` should name, in a file given as its lines; null when the name
 * is nowhere in it. The definition wins over any use, and among lines of equal standing the
 * one nearest the old pin wins. Nearest-occurrence alone was wrong after a large shift: with
 * 44 lines gone from bash.ts it moved a pin from 139 to a use at 148, past the definition
 * at 95 (2026-11-11).
 */
export function choosePinLine(lines, ident, old) {
  const word = new RegExp(`(^|[^\\w$])${escapeRe(ident)}([^\\w$]|$)`)
  let best = null
  let bestRank = -1
  for (let n = 1; n <= lines.length; n++) {
    const text = lines[n - 1]
    if (!word.test(text)) continue
    const rank = definitionRank(text, ident)
    if (rank > bestRank || (rank === bestRank && Math.abs(n - old) < Math.abs(best - old))) {
      best = n
      bestRank = rank
    }
  }
  return best
}

/**
 * A ref in the guard's baseline is one the guard already allows to be off. Moving it puts
 * it on another line that may be just as wrong (three were, 2026-11-11) and makes the
 * ratchet read it as fixed. It is reported and left where it is.
 */
export function splitBaselined(refs, baseline) {
  const allowed = new Set(baseline)
  return { todo: refs.filter((r) => !allowed.has(r)), skipped: refs.filter((r) => allowed.has(r)) }
}

function readBaseline() {
  try {
    return JSON.parse(readFileSync(BASELINE_PATH, 'utf-8'))
  } catch (e) {
    console.log(`no baseline read from ${BASELINE_PATH} (${e instanceof Error ? e.message : String(e)}); every misplaced ref is treated as new`)
    return []
  }
}

function main() {
  const ROOT = process.cwd()
  const ENGINE = join(ROOT, 'engine')
  const dry = process.argv.includes('--dry')

  const { todo: refs, skipped } = splitBaselined(misplacedRefs(), readBaseline())
  for (const ref of skipped) console.log(`left alone (in the guard's baseline): ${ref}`)

  const edits = new Map() // docPath -> Map<"file:old", new>
  const docOf = new Map() // docPath -> "<pkg>/CLAUDE.md", as the refs name it
  const listKeeps = new Map() // docPath -> offsets of the list numbers that are right
  let unresolved = 0
  let listMoves = 0

  // The list refs, which the guard's scan does not read: every package doc is looked at.
  for (const pkg of readdirSync(ENGINE).sort()) {
    const pkgDir = join(ENGINE, pkg)
    const docPath = join(pkgDir, 'CLAUDE.md')
    if (pkg === '__tests__' || pkg === 'cybernetics-core' || !statSync(pkgDir).isDirectory() || !existsSync(docPath)) continue
    const doc = `${pkg}/CLAUDE.md`
    const plan = planListEdits(readFileSync(docPath, 'utf-8'), (file) => {
      const target = file.includes('/') ? join(ROOT, file) : join(pkgDir, file)
      return existsSync(target) ? readFileSync(target, 'utf-8').split('\n') : null
    })
    for (const line of plan.moved) console.log(`${doc}: ${line}`)
    for (const line of plan.unresolved) console.log(`${doc}: ${line}`)
    unresolved += plan.unresolved.length
    listMoves += plan.moved.length
    listKeeps.set(docPath, plan.keep)
    if (plan.edits.size > 0) { edits.set(docPath, plan.edits); docOf.set(docPath, doc) }
  }

  if (refs.length === 0 && listMoves === 0) {
    console.log(unresolved ? `no misplaced refs, ${unresolved} unresolved` : 'no misplaced refs')
    return unresolved ? 1 : 0
  }

  for (const ref of refs) {
    const m = /^(.+?\/CLAUDE\.md): (.+) @ (.+?):(\d+)$/.exec(ref)
    if (!m) { console.log(`cannot parse: ${ref}`); unresolved++; continue }
    const [, doc, sym, file, oldStr] = m
    const old = Number(oldStr)
    const pkgDir = join(ENGINE, doc.replace(/\/CLAUDE\.md$/, ''))
    const target = file.includes('/') ? join(ROOT, file) : join(pkgDir, file)
    if (!existsSync(target)) { console.log(`missing file for ${ref}`); unresolved++; continue }
    const lines = readFileSync(target, 'utf-8').split('\n')
    const best = choosePinLine(lines, identifierOf(sym), old)
    if (best === null) { console.log(`symbol not found: ${ref}`); unresolved++; continue }
    const docPath = join(pkgDir, 'CLAUDE.md')
    if (!edits.has(docPath)) { edits.set(docPath, new Map()); docOf.set(docPath, doc) }
    const key = `${file}:${old}`
    const prev = edits.get(docPath).get(key)
    if (prev !== undefined && prev !== best) console.log(`conflict in ${doc}: ${key} -> ${prev} and ${best} (${sym}); keeping ${prev}`)
    else edits.get(docPath).set(key, best)
    console.log(`${doc}: ${sym} ${file}:${old} -> :${best}`)
  }

  for (const [docPath, map] of edits) {
    const before = readFileSync(docPath, 'utf-8')
    // A right pin of another symbol that names the same file and line as a wrong one stays (item 13 of slice M2's final fix wave),
    // and so does a right number of a list.
    const keep = new Set([...pinsToKeep(before, docOf.get(docPath), refs), ...(listKeeps.get(docPath) ?? [])])
    const text = rewritePins(before, map, keep)
    if (!dry) writeFileSync(docPath, text, 'utf-8')
  }
  console.log(`${refs.length + listMoves} refs, ${unresolved} unresolved${dry ? ' (dry run, nothing written)' : ''}`)
  return unresolved ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exit(main())
}
