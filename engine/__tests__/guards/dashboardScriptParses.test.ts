/**
 * The dashboard's inline script must PARSE.
 *
 * F150. A review fix wave wrote `fails.join('` + a literal newline + `')` into
 * the Campaign panel — a JS string cannot span a line — and that single
 * SyntaxError takes the whole `<script>` block with it: no websocket, no chat,
 * no Governance panel, no Campaign panel. The page still serves 200 and still
 * renders its HTML shell, so nothing downstream notices.
 *
 * Nothing caught it. Every dashboard guard in this repo is either a source-TEXT
 * check (`eventCoverage.test.ts` asserts a `case` arm is present as a string)
 * or extracts ONE function and runs it (`governancePoll.test.ts`) — both of
 * which are perfectly happy inside a file the browser will refuse to parse.
 *
 * So: parse every inline block, whole. This is the cheapest possible check and
 * it is the one that was missing.
 *
 * Since 2026-12-30 the page is kept as parts and joined at engine start
 * (engine/dashboard/page.ts). What is parsed here is the joined page, the text a
 * browser gets: the script's parts are one block there, and a fault can lie in
 * one part or between two (a name declared twice with `const`). The message
 * says which, by compiling each script part alone as well.
 */
import { afterEach, describe, it, expect } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { assemblePage } from '../../dashboard/page.js'
import { DASHBOARD_PAGE_DIR } from '../helpers/dashboardPage.js'

type Block = { startLine: number; body: string; attrs: string }

/** Every `<script …>…</script>` in the file, with the line its tag opens on. */
function inlineScripts(html: string): Block[] {
  const out: Block[] = []
  const re = /<script([^>]*)>([\s\S]*?)<\/script\s*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1] ?? ''
    // `src` blocks have no body of their own; a non-JS type (importmap,
    // text/template) is not script for the parser either.
    if (/\bsrc\s*=/i.test(attrs)) continue
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase()
    if (type && !['text/javascript', 'application/javascript', 'module'].includes(type)) continue
    out.push({ attrs, body: m[2], startLine: html.slice(0, m.index).split('\n').length })
  }
  return out
}

/** The parser's refusal of a script text, or null when it compiles. Nothing is run. */
function refusalOf(body: string): string | null {
  try {
    // Compiles the body without running it. A SyntaxError anywhere in the
    // block throws here, exactly as the browser's parser would refuse it.
    new Function(body)
    return null
  } catch (e) {
    return e instanceof Error ? `${e.name}: ${e.message}` : String(e)
  }
}

/**
 * What is wrong with the scripts of a page folder, in words, one entry a block
 * that does not parse; empty when every block parses.
 */
function scriptFaults(dir: string): string[] {
  const page = assemblePage(dir)
  const faults: string[] = []
  for (const block of inlineScripts(page.html)) {
    const error = refusalOf(block.body)
    if (error === null) continue
    const alone = page.parts
      .filter(file => file.endsWith('.js'))
      .map(file => ({ file, error: refusalOf(readFileSync(join(dir, ...file.split('/')), 'utf-8')) }))
      .filter(p => p.error !== null)
    const where = alone.length > 0
      ? `It is in ${alone.map(p => `${p.file} (${p.error})`).join(', ')}.`
      : 'Every script part compiles alone, so the fault lies between two parts: a name declared twice with const, let or class, or a statement cut in two.'
    faults.push(`the page's <script> opening at line ${block.startLine} of the joined page does not parse — ` +
      `the browser drops the ENTIRE block, so the dashboard loads with no behaviour at all. ${error}. ${where}`)
  }
  return faults
}

const made: string[] = []
afterEach(() => { while (made.length) rmSync(made.pop()!, { recursive: true, force: true }) })

/** A page folder whose script is these two parts. */
function folder(a: string, b: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cynco-page-parse-'))
  made.push(dir)
  const files: Record<string, string> = {
    'page.html': '<html>\n<body>\n<script>\n/*@part scripts/a.js*/\n/*@part scripts/b.js*/\n</script>\n</body>\n</html>\n',
    'scripts/a.js': a,
    'scripts/b.js': b,
  }
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

describe('the dashboard page: every inline script parses', () => {
  const blocks = inlineScripts(assemblePage(DASHBOARD_PAGE_DIR).html)

  it('finds the inline script at all — an empty sweep would pass vacuously', () => {
    expect(blocks.length, 'no inline <script> found in the dashboard page').toBeGreaterThan(0)
    // The dashboard is one big inline block, joined from its parts; were it
    // ever more than one, every block is checked below.
    expect(blocks.some(b => b.body.length > 1000)).toBe(true)
  })

  it('has no syntax error', () => {
    expect(scriptFaults(DASHBOARD_PAGE_DIR)).toEqual([])
  })
})

describe('the check itself, on made-up pages', () => {
  it('passes a page whose parts parse together', () => {
    expect(scriptFaults(folder('var a = 1;\n', 'function b() { return a; }\n'))).toEqual([])
  })

  it('names the part that does not parse', () => {
    // F150's own shape: a string that runs over the end of its line.
    const faults = scriptFaults(folder('var a = 1;\n', "var b = fails.join('\n');\n"))
    expect(faults).toHaveLength(1)
    expect(faults[0]).toContain('SyntaxError')
    expect(faults[0]).toContain('It is in scripts/b.js (')
    expect(faults[0]).not.toContain('scripts/a.js')
  })

  it('says so when each part parses alone and the joined script does not', () => {
    const faults = scriptFaults(folder('const twice = 1;\n', 'const twice = 2;\n'))
    expect(faults).toHaveLength(1)
    expect(faults[0]).toContain('Every script part compiles alone')
  })
})
