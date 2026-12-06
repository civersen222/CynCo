// Symbol-on-line scan for the per-package CLAUDE.md docs (Phase 4 final
// review, M1). packageDocs.test.ts already checks that every `file.ts:N` ref
// names a real file with at least N lines — which a ref pointing at the wrong
// line passes. This scan checks every form that ties a symbol to a line
// (`Sym` (`file.ts:N`), `Sym`, `file.ts:N` and the others SYMBOL_REF lists,
// bold or not, .ts or .mjs): the last identifier of `Sym` (before any call
// parens) must appear within LINE_SLACK lines of N, allowing for decorators,
// JSDoc-free export lines and a signature wrapped over two lines. Bare refs
// (no symbol in front) are left to the length check.
//
//   bun engine/__tests__/guards/packageDocSymbolScan.mjs --write
//
// regenerates packageDocSymbolBaseline.json (the ratchet's allowance) — only
// after fixing refs, never to admit a new wrong one.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const here = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(here, '..', '..', '..')
const ENGINE = join(ROOT, 'engine')
const SKIP = new Set(['__tests__', 'cybernetics-core'])
export const LINE_SLACK = 2
export const BASELINE_PATH = join(here, 'packageDocSymbolBaseline.json')

/**
 * Every form the package docs use to tie a symbol to a line, the symbol bold or not, the file `.ts` or `.mjs`, an
 * optional `-M` range end: what stands between the symbol's closing backtick and the pin's opening one. Final fix
 * wave of slice M2, item 13: the comma form was read by neither this scan nor fix-doc-line-pins. Its residual pass,
 * item 5: `Sym`, defined at and `Sym()` in were not read either, and a pin behind the first was stale; the forms
 * after them are every other phrase in the docs whose words say the pin is the symbol's own line. Words that say
 * less (`Sym` (its second look at `f.ts:N`), a call or a statement inside) are no form: such a pin stays bare.
 */
const SEPARATORS = [
  /\s*\(/,                                  // `Sym` (`f.ts:N`), the commonest
  /,\s*/,                                   // `Sym`, `f.ts:N`, also inside parentheses
  /\s+at\s+/,                               // `Sym` at `f.ts:N`
  /\s+/,                                    // `Sym` `f.ts:N`, a second pin in one pair of parentheses
  /,?\s+defined\s+at\s+/,                   // `Sym`, defined at `f.ts:N`
  /\s+in\s+/,                               // `Sym()` in `f.ts:N`
  /\s+is\s+at\s+/,                          // `Sym` is at `f.ts:N`
  /\s*\(see\s+/,                            // `Sym` (see `f.ts:N`)
  /\s*=\s*[^`\n,()]{1,20},\s*/,             // `Sym` = 120 s, `f.ts:N`: a constant and its value
  /\s+-?\d[\d.]*(?:,[^`\n()]{1,40})?\s*\(/, // `Sym` 50 (`f.ts:N`); `Sym` 0.2, one S3 quantum (`f.ts:N`)
  /\s*\(-?\d[\d.]*,\s*/,                    // `Sym` (0.8, `f.ts:N`)
  /\s+(?:branch|flag|handler)(?:,\s*|\s*\()/, // the `Sym` branch, `f.ts:N`; the `Sym` handler (`f.ts:N`)
].map(r => r.source)
const SYMBOL_REF = new RegExp(`\`([^\`\\n]+)\`\\*{0,2}(?:${SEPARATORS.join('|')})\`([A-Za-z0-9_./-]+\\.(?:ts|mjs)):(\\d+)(?:-\\d+)?\``, 'g')

/** A pin or a file name in front of a pin names no symbol: (`a.ts:3`, `b.ts:10`) and (`gpu.ts`, `gpu.ts:53`). */
const NOT_A_SYMBOL = /\.(?:ts|mjs|js|tsx|json|md)(?::\d+(?:-\d+)?)?$/

/** The symbol refs of a doc's text, in order, as { sym, file, line, at }: `at` is the offset of the pin's file name. */
export function symbolRefsIn(text) {
  const out = []
  for (const m of text.matchAll(SYMBOL_REF)) {
    const [whole, sym, file, line] = m
    if (NOT_A_SYMBOL.test(sym)) continue
    out.push({ sym, file, line: Number(line), at: m.index + whole.lastIndexOf('`' + file + ':') + 1 })
  }
  return out
}

/** The identifier a ref must find on its line: the last one before any call parens. */
export function identifierOf(sym) {
  const ids = sym.split('(')[0].match(/[A-Za-z_$][\w$]*/g)
  return ids ? ids[ids.length - 1] : null
}

/** Does `ident` appear on line `n` (1-based) of `lines`, give or take LINE_SLACK? */
export function onLine(lines, n, ident) {
  const word = new RegExp(`(^|[^\\w$])${ident.replace(/\$/g, '\\$')}([^\\w$]|$)`)
  for (let i = Math.max(1, n - LINE_SLACK); i <= Math.min(lines.length, n + LINE_SLACK); i++) {
    if (word.test(lines[i - 1])) return true
  }
  return false
}

function packages() {
  return readdirSync(ENGINE)
    .filter(d => !SKIP.has(d) && statSync(join(ENGINE, d)).isDirectory() && existsSync(join(ENGINE, d, 'CLAUDE.md')))
    .sort()
}

/** Every symbol ref whose symbol is not on (or near) its line, as `<pkg>/CLAUDE.md: Sym @ file.ts:N`. */
export function misplacedRefs() {
  const out = []
  for (const p of packages()) {
    const text = readFileSync(join(ENGINE, p, 'CLAUDE.md'), 'utf-8')
    for (const { sym, file, line } of symbolRefsIn(text)) {
      const ident = identifierOf(sym)
      if (!ident) continue
      const path = file.includes('/') ? join(ROOT, file) : join(ENGINE, p, file)
      // A missing file is packageDocs.test.ts's finding, not this one.
      if (!existsSync(path)) continue
      const lines = readFileSync(path, 'utf-8').split('\n')
      if (!onLine(lines, line, ident)) out.push(`${p}/CLAUDE.md: ${sym} @ ${file}:${line}`)
    }
  }
  return [...new Set(out)].sort()
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href && process.argv.includes('--write')) {
  const refs = misplacedRefs()
  writeFileSync(BASELINE_PATH, JSON.stringify(refs, null, 2) + '\n')
  console.log(`Baseline written: ${refs.length} misplaced symbol refs`)
}
