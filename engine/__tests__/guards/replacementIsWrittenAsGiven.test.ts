/**
 * A text put in by `.replace` / `.replaceAll` goes in as it was given (F351, and F254 before it).
 *
 * JavaScript reads a replacement STRING before it uses it: `$$` is one dollar, `$&` the matched text, `` $` `` what
 * stands before the match and `$'` what stands after it. Twice that changed text CynCo wrote: on 2026-11-25 a shell was
 * handed `/proc/$/winexename` (F254), and until 2026-12-28 the Edit and MultiEdit tools wrote code that held any of the
 * four wrong, for a regex that ends in `$'` with the rest of the file pasted in, and answered "Edited" (F351).
 *
 * So in production code the replacement of a `.replace` or `.replaceAll` is one of three things:
 *   - text written out at the call, which its author can see (`'$1-$2'` is that author's own choice), also as a sum or
 *     a choice of such texts;
 *   - a function written at the call (`() => text`), which JavaScript puts in unread;
 *   - a name on the list below, with why it can hold none of the four.
 * Anything else (a variable, a template with a value in it, a call) fails here, and the message says what to write. A
 * call that cannot be read at all (its arguments spread from a list, or handed over through `.apply`) fails too.
 *
 * Read with the TypeScript parser, not by a pattern over the text: a pattern cannot follow a first argument that holds
 * brackets, which is most regular expressions.
 *
 * What it does not see: script for the browser that sits inside a template string of a `.ts` file (text, to the
 * parser); a method named `replace` reached through a variable (`const r = s.replace; r(...)`); and a second use, in
 * the same file, of a name the list trusts.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { dirname, join, relative } from 'path'
import { fileURLToPath } from 'url'
import ts from 'typescript'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..')

/** Folders whose code is not production code, or not this project's. */
const SKIP_DIRS = new Set(['node_modules', '.git', '__tests__', 'tests', 'dist', 'build'])

/** A name used as a replacement, and why it can hold none of `$$`, `$&`, `` $` `` and `$'`. */
const KNOWN: Record<string, Record<string, string>> = {
  'engine/index/indexer.ts': { sep: "the path separator of 'path'" },
  'engine/llama/processManager.ts': { sep: "the path separator of 'path'" },
  'scripts/cynco-containment-attacks.mjs': { sep: 'a local of shellJoin: a backslash or a slash' },
  'engine/training/messageSnapshot.ts': { SECRET_MARKER: 'a constant written in that file, with no dollar sign in it' },
  'engine/tools/shellPaths.ts': {
    ITEM_LEAF: "the scan's own mark, one control character",
    DESC: "the scan's own mark, one control character",
    UNREAD: "the scan's own mark, one control character",
  },
  'engine/night/security/model.ts': { asVersion: 'a function, so nothing is read as a pattern' },
}

const REPLACERS = new Set(['replace', 'replaceAll'])

type Found = { file: string; line: number; kind: string; text: string; name: string | null }

/** The script text of a file: the file itself, or the inline scripts of a page with the line each starts on. */
function scriptsOf(file: string, text: string): Array<{ text: string; lineOffset: number }> {
  if (!file.endsWith('.html')) return [{ text, lineOffset: 0 }]
  const out: Array<{ text: string; lineOffset: number }> = []
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const start = m.index + m[0].indexOf('>') + 1
    out.push({ text: m[1], lineOffset: text.slice(0, start).split('\n').length - 1 })
  }
  return out
}

/** An expression without the brackets, `!` and casts around it. */
function bare(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression
  return e
}

/** The method a call names: `x.replace`, `x['replace']`, `(x.replace)`, `x.replace!`. */
function methodOf(callee: ts.Expression): { name: string; on: ts.Expression } | null {
  const e = bare(callee)
  if (ts.isPropertyAccessExpression(e)) return { name: e.name.text, on: e.expression }
  if (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression)) return { name: e.argumentExpression.text, on: e.expression }
  return null
}

/** A replacement JavaScript does not read for a dollar sign its author did not write. */
function putInAsGiven(arg: ts.Expression): boolean {
  const e = bare(arg)
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return true
  if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return true
  if (ts.isObjectLiteralExpression(e)) return true // an options object: the call is no text replacement
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) return putInAsGiven(e.left) && putInAsGiven(e.right)
  if (ts.isConditionalExpression(e)) return putInAsGiven(e.whenTrue) && putInAsGiven(e.whenFalse)
  return false
}

/** Every `.replace` / `.replaceAll` of a source text whose replacement is neither written out nor a function. */
function replacementsRead(file: string, source: string): Found[] {
  const found: Found[] = []
  for (const part of scriptsOf(file, source)) {
    const kind = /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS
    const sf = ts.createSourceFile(file, part.text, ts.ScriptTarget.Latest, true, kind)
    const say = (node: ts.Node, what: string, arg: ts.Node | null): void => {
      const e = arg !== null && ts.isExpression(arg) ? bare(arg) : null
      found.push({
        file,
        line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1 + part.lineOffset,
        kind: what,
        text: (arg ?? node).getText().replace(/\s+/g, ' ').slice(0, 80),
        name: e !== null && ts.isIdentifier(e) ? e.text : null,
      })
    }
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const m = methodOf(node.expression)
        const through = m !== null && (m.name === 'call' || m.name === 'apply') ? methodOf(m.on) : null
        if (m !== null && REPLACERS.has(m.name)) {
          if (node.arguments.some(a => ts.isSpreadElement(a))) say(node, 'SpreadElement', null)
          else if (node.arguments.length >= 2 && !putInAsGiven(node.arguments[1])) say(node, ts.SyntaxKind[bare(node.arguments[1]).kind], node.arguments[1])
        } else if (m !== null && through !== null && REPLACERS.has(through.name)) {
          // text.replace.call(text, what, value): the same call with its arguments one further on.
          if (m.name === 'apply' || node.arguments.some(a => ts.isSpreadElement(a))) say(node, m.name === 'apply' ? 'apply' : 'SpreadElement', null)
          else if (node.arguments.length >= 3 && !putInAsGiven(node.arguments[2])) say(node, ts.SyntaxKind[bare(node.arguments[2]).kind], node.arguments[2])
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return found
}

function productionFiles(): string[] {
  const files: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) { if (!SKIP_DIRS.has(name)) walk(p); continue }
      if (/\.([cm]?[tj]s|html)$/.test(name) && !/\.d\.[cm]?ts$/.test(name)) files.push(p)
    }
  }
  for (const top of ['engine', 'scripts']) walk(join(ROOT, top))
  return files
}

const rel = (p: string): string => relative(ROOT, p).replace(/\\/g, '/')

describe('a replacement text is put in as it was given (F351)', () => {
  it('the reader finds a replacement that is a value, however the call is written', () => {
    const src = [
      'const a = s.replace(x, y)',                    // a variable
      'const b = s.replace(/(a)(b)/g, `<${y}>`)',      // a template with a value in it
      "const c = s.replace('k', '<' + y + '>')",       // a sum with a value in it
      "const d = s.replaceAll('k', f(y))",             // a call
      "const e = s.replace(/x/, ok ? y : 'none')",     // a choice with a value in it
      "const f = s['replace'](x, y)",                  // the method named in brackets
      'const g = (s.replace)(x, y)',                   // in brackets
      'const h = s.replace!(x, y)',                    // behind a !
      'const i = s.replace(x, (y as string))',         // a value behind a cast
      'const j = s.replace(...args)',                  // arguments nobody can read here
      'const k = s.replace.call(s, x, y)',             // through .call
      'const l = s.replace.apply(s, [x, y])',          // through .apply
    ].join('\n')
    const got = replacementsRead('sample.ts', src)
    expect(got.map(f => f.line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    expect(got.map(f => f.kind)).toEqual([
      'Identifier', 'TemplateExpression', 'BinaryExpression', 'CallExpression', 'ConditionalExpression',
      'Identifier', 'Identifier', 'Identifier', 'Identifier', 'SpreadElement', 'Identifier', 'apply',
    ])
    expect(got[0].name).toBe('y')
    expect(got[8].name).toBe('y')
  })

  it('the reader passes a replacement written out at the call, and a function', () => {
    const src = [
      "const a = s.replace(/(a)(b)/g, '$2$1')",           // written out: its author sees the dollars
      'const b = s.replace(x, () => y)',                  // a function
      'const c = s.replace(x, function () { return y })', // a function
      'const d = s.replaceAll(x, `plain`)',               // written out
      'const e = s.replace(x, (() => y))',                // a function in brackets
      "const f = s.replace(x, 'a' as string)",            // written out, behind a cast
      "const g = s.replace(x, 'a' + 'b')",                // a sum of texts written out
      "const h = s.replace(x, ok ? 'a' : 'b')",           // a choice of texts written out
      'const i = el.replace(html, { html: true })',       // not a text replacement: an options object
      "location.replace('/pair')",                        // not a text replacement: one argument
      'const j = s.replace.call(s, x, () => y)',          // through .call, a function
    ].join('\n')
    expect(replacementsRead('sample.ts', src)).toEqual([])
  })

  it('the reader reads the inline script of a page, with the line of the page, and a .mts file as TypeScript', () => {
    const page = '<html>\n<head></head>\n<body>\n<script>\nvar a = 1;\nvar b = s.replace(x, y);\n</script>\n</body>\n</html>'
    expect(replacementsRead('page.html', page).map(f => f.line)).toEqual([6])
    expect(replacementsRead('tool.mts', 'const a: string = s.replace(x, y as string)').map(f => f.name)).toEqual(['y'])
  })

  it('no production file hands .replace or .replaceAll a value as its replacement', () => {
    const files = productionFiles()
    // The kinds of file a narrower walk once left out are in it: a .mts file, a page with a script of its own, and
    // the dashboard page's script, which is kept as parts (engine/dashboard/page/scripts/*.js) since 2026-12-30.
    // The last is asked for by its folder: "an index.html is among them" stayed true on the doorman's page alone.
    expect(files.some(f => f.endsWith('.mts'))).toBe(true)
    expect(files.some(f => f.endsWith('.html'))).toBe(true)
    expect(files.filter(f => rel(f).startsWith('engine/dashboard/page/scripts/') && f.endsWith('.js')).length).toBeGreaterThan(20)
    const offenders: string[] = []
    for (const file of files) {
      const name = rel(file)
      for (const f of replacementsRead(name, readFileSync(file, 'utf-8'))) {
        if (f.name !== null && KNOWN[name]?.[f.name] !== undefined) continue
        offenders.push(`${name}:${f.line}  ${f.text}`)
      }
    }
    expect(offenders, [
      'JavaScript reads a replacement STRING for $$, $&, $` and $\', so a value put in that way can come out changed (F351).',
      'Write the replacement as a function, `text.replace(what, () => value)`, which is put in unread.',
      'A name that can hold none of the four (a constant of the file, a function) goes on the KNOWN list of this guard with why.',
      ...offenders,
    ].join('\n')).toEqual([])
  }, 60_000)

  it('the list of known names is honest: each is still used as a replacement in its file', () => {
    const stale: string[] = []
    for (const [name, names] of Object.entries(KNOWN)) {
      const used = new Set(replacementsRead(name, readFileSync(join(ROOT, name), 'utf-8')).map(f => f.name))
      for (const n of Object.keys(names)) if (!used.has(n)) stale.push(`${name}: ${n}`)
    }
    expect(stale, `Listed in KNOWN and no longer a replacement there; take them off the list:\n${stale.join('\n')}`).toEqual([])
  }, 60_000)
})
