/**
 * The dashboard's page is a folder of parts (engine/dashboard/page.ts), and this
 * holds the folder to what makes that worth having.
 *
 * - No file of it is over 40,000 bytes. The page was one file of 578 KB until
 *   2026-12-30, more than the context of the local model that has to maintain
 *   it; a part is something that can be read whole. Counted with LF line ends,
 *   so the verdict is the same on a CRLF checkout and on CI.
 * - Every file in the folder is named by the outline. One that is not is code
 *   that looks alive and is served to nobody; the engine only logs it.
 * - The joined page is one document with one style block and one script block,
 *   as it was, counted the way a browser reads them: the script's parts share
 *   one scope only because they share one block.
 * - The outline has a fixed shape and holds no content of its own: the head's
 *   meta, link and title lines, then the three blocks, each holding nothing but
 *   the names of parts of its kind (styles/*.css, screens/*.html,
 *   scripts/*.js). So there is no place in the page folder to put markup, style
 *   or script that these checks do not read.
 *
 * The same checks run on made-up folders below, so each is seen to fail.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { PAGE_OUTLINE, assemblePage } from '../../dashboard/page.js'
import { DASHBOARD_PAGE_DIR } from '../helpers/dashboardPage.js'

const FILE_MAX_BYTES = 40_000

/**
 * A part that may be larger, with why it cannot be cut. Empty on purpose: the
 * largest single statement of the page, `var GENUI_RENDERERS`, fits a part alone.
 */
const LARGER: Record<string, string> = {}

const lfBytes = (text: string): number => Buffer.byteLength(text.replace(/\r\n/g, '\n'), 'utf-8')
const linesOf = (text: string): string[] => text.split('\n').map(l => l.replace(/\r$/, ''))

/** A line of the head that is not a block: a meta, a link, the title. */
const HEAD_LINE = /^<(?:meta|link)\b[^<>]*>$|^<title>[^<>]*<\/title>$/

/**
 * The outline, line by line: each structural line in this order, and after it
 * the only kind of line that may follow until the next one.
 */
const OUTLINE_SHAPE: ReadonlyArray<{ says: string; line: RegExp; then: RegExp | null }> = [
  { says: '<!DOCTYPE html>', line: /^<!DOCTYPE html>$/i, then: null },
  { says: '<html …>', line: /^<html\b[^<>]*>$/, then: null },
  { says: '<head>', line: /^<head>$/, then: HEAD_LINE },
  { says: '<style>', line: /^<style>$/, then: /^\/\*@part (styles\/[A-Za-z0-9_-]+\.css)\*\/$/ },
  { says: '</style>', line: /^<\/style>$/, then: null },
  { says: '</head>', line: /^<\/head>$/, then: null },
  { says: '<body>', line: /^<body>$/, then: /^<!--@part (screens\/[A-Za-z0-9_-]+\.html)-->$/ },
  { says: '<script>', line: /^<script>$/, then: /^\/\*@part (scripts\/[A-Za-z0-9_-]+\.js)\*\/$/ },
  { says: '</script>', line: /^<\/script>$/, then: null },
  { says: '</body>', line: /^<\/body>$/, then: null },
  { says: '</html>', line: /^<\/html>$/, then: null },
]

/** What is wrong with the outline's shape, and the parts it names where their kind belongs. */
function outlineFaults(outline: string): { faults: string[]; placed: Set<string> } {
  const faults: string[] = []
  const placed = new Set<string>()
  let step = 0
  linesOf(outline).forEach((raw, i) => {
    const line = raw.trim()
    if (line === '') return
    if (step < OUTLINE_SHAPE.length && OUTLINE_SHAPE[step]!.line.test(line)) { step++; return }
    const within = step > 0 ? OUTLINE_SHAPE[step - 1]! : null
    const m = within?.then ? within.then.exec(line) : null
    if (m) { if (m[1]) placed.add(m[1]); return }
    faults.push(`${PAGE_OUTLINE} line ${i + 1} does not belong ${within ? `after ${within.says}` : 'at the start'}: ${line.slice(0, 70)} ` +
      '(the outline holds the head\'s meta, link and title lines and, in <style>, <body> and <script>, only the names of parts of that block\'s kind)')
  })
  if (step < OUTLINE_SHAPE.length) faults.push(`${PAGE_OUTLINE} has no line ${OUTLINE_SHAPE[step]!.says} where its shape needs one`)
  return { faults, placed }
}

/**
 * The script and style blocks of a page, in order, as a browser reads them: a block opens at its tag and runs to the
 * first end tag of its kind, whatever stands between the name and the `>` of that end tag (a browser takes
 * `</script foo>` for one). What is inside a block is text, so a `<style` written in the script opens nothing.
 * `closed` is false for a block whose end tag never comes. The page is read, never rewritten: nothing here takes a
 * tag out of a text.
 */
function blocksOf(html: string): Array<{ tag: 'script' | 'style'; attrs: string; closed: boolean }> {
  const blocks: Array<{ tag: 'script' | 'style'; attrs: string; closed: boolean }> = []
  const opens = /<(script|style)\b([^>]*)>/gi
  const ends = { script: /<\/script\b[^>]*>/i, style: /<\/style\b[^>]*>/i }
  let m: RegExpExecArray | null
  while ((m = opens.exec(html)) !== null) {
    const tag = m[1]!.toLowerCase() as 'script' | 'style'
    const end = ends[tag].exec(html.slice(opens.lastIndex))
    blocks.push({ tag, attrs: m[2] ?? '', closed: end !== null })
    if (end === null) break
    opens.lastIndex += end.index + end[0].length
  }
  return blocks
}

/** What is wrong with the page's script and style blocks: it has one of each, with no attributes, and both end. */
function blockFaults(html: string): string[] {
  const faults: string[] = []
  const blocks = blocksOf(html)
  for (const tag of ['script', 'style'] as const) {
    const n = blocks.filter(b => b.tag === tag).length
    if (n !== 1) faults.push(`the joined page has ${n} <${tag}> blocks, not 1`)
  }
  for (const b of blocks) {
    if (b.attrs.trim() !== '') faults.push(`a <${b.tag}> block of the joined page opens with attributes (${b.attrs.trim().slice(0, 40)}): the page's one script and one style block have none`)
    if (!b.closed) faults.push(`the joined page opens a <${b.tag}> that is never closed`)
  }
  return faults
}

/** Everything wrong with a page folder, in words; empty for a folder that is as it should be. */
function partFaults(dir: string): string[] {
  const faults: string[] = []
  const page = assemblePage(dir)
  const read = (file: string): string => readFileSync(join(dir, ...file.split('/')), 'utf-8')

  for (const file of page.unnamed) faults.push(`${file} is in the folder and named by no line of ${PAGE_OUTLINE}`)

  for (const file of [PAGE_OUTLINE, ...page.parts]) {
    const text = read(file)
    if (text.charCodeAt(0) === 0xfeff) faults.push(`${file} starts with a byte-order mark`)
    if (!text.endsWith('\n')) faults.push(`${file} does not end in a line break`)
    if (lfBytes(text) > FILE_MAX_BYTES && LARGER[file] === undefined) {
      faults.push(`${file} is ${lfBytes(text)} bytes, over ${FILE_MAX_BYTES}: cut it between two whole statements, rules or elements`)
    }
  }

  faults.push(...blockFaults(page.html))

  const outline = outlineFaults(read(PAGE_OUTLINE))
  faults.push(...outline.faults)
  for (const file of page.parts) {
    if (!outline.placed.has(file)) faults.push(`${file} is named outside the block of its kind (styles/*.css in <style>, screens/*.html in <body>, scripts/*.js in <script>)`)
  }
  return faults
}

const made: string[] = []
afterEach(() => { while (made.length) rmSync(made.pop()!, { recursive: true, force: true }) })

/** The outline of a small page that is as it should be; `put` adds lines at a place. */
function outlineOf(put: { head?: string; style?: string; body?: string; script?: string; end?: string } = {}): string {
  return '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>A page</title>\n' + (put.head ?? '') +
    '<style>\n/*@part styles/a.css*/\n' + (put.style ?? '') + '</style>\n</head>\n<body>\n<!--@part screens/a.html-->\n' + (put.body ?? '') +
    '<script>\n/*@part scripts/a.js*/\n' + (put.script ?? '') + '</script>\n' + (put.end ?? '') + '</body>\n</html>\n'
}

/** A small page folder that is as it should be, with `more` files laid over it. */
function folder(more: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'cynco-page-guard-'))
  made.push(dir)
  const files: Record<string, string> = {
    'page.html': outlineOf(),
    'styles/a.css': 'body { margin: 0; }\n',
    'screens/a.html': '<div></div>\n',
    'scripts/a.js': 'var a = 1;\n',
    ...more,
  }
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

const said = (dir: string): string => partFaults(dir).join(' | ')

describe('the dashboard page folder', () => {
  it('is as it should be: every part named, small, of its kind, one style and one script', () => {
    expect(partFaults(DASHBOARD_PAGE_DIR)).toEqual([])
  })

  it('has parts at all: an empty sweep would pass', () => {
    const page = assemblePage(DASHBOARD_PAGE_DIR)
    expect(page.parts.filter(p => p.startsWith('scripts/')).length).toBeGreaterThan(20)
    expect(page.parts.filter(p => p.startsWith('styles/')).length).toBeGreaterThan(5)
    expect(page.parts.filter(p => p.startsWith('screens/')).length).toBeGreaterThan(5)
    expect(page.html.length).toBeGreaterThan(400_000)
  })

  it('has no exception to the size that is no longer needed', () => {
    const page = assemblePage(DASHBOARD_PAGE_DIR)
    for (const file of Object.keys(LARGER)) {
      expect(page.parts, `${file} is in the table and is not a part`).toContain(file)
      const size = lfBytes(readFileSync(join(DASHBOARD_PAGE_DIR, ...file.split('/')), 'utf-8'))
      expect(size, `${file} fits now: take it out of the table`).toBeGreaterThan(FILE_MAX_BYTES)
    }
  })
})

describe('the checks themselves, on made-up folders', () => {
  it('pass a folder that is as it should be', () => {
    expect(partFaults(folder())).toEqual([])
  })

  it('name a file the outline does not name', () => {
    expect(partFaults(folder({ 'scripts/old.js': 'var o = 1;\n' }))).toEqual([expect.stringContaining('scripts/old.js is in the folder')])
  })

  it('name a part over 40,000 bytes, counting a CRLF line end as one byte', () => {
    const line = 'var x = 1; // ' + 'x'.repeat(85) + '\r\n' // 101 bytes on disk, 100 with LF
    expect(partFaults(folder({ 'scripts/a.js': line.repeat(400) }))).toEqual([])
    expect(partFaults(folder({ 'scripts/a.js': line.repeat(401) }))).toEqual([expect.stringContaining('scripts/a.js is 40100 bytes, over 40000')])
  })

  it('name an outline over 40,000 bytes: the head is no place to keep the page', () => {
    const metas = '<meta name="x" content="' + 'y'.repeat(70) + '">\n'
    expect(said(folder({ 'page.html': outlineOf({ head: metas.repeat(500) }) }))).toContain('page.html is ')
  })

  it('name a part that does not end in a line break, and one that starts with a byte-order mark', () => {
    expect(partFaults(folder({ 'styles/a.css': 'body { margin: 0; }' }))).toEqual([expect.stringContaining('styles/a.css does not end in a line break')])
    expect(partFaults(folder({ 'scripts/a.js': '\ufeffvar a = 1;\n' }))).toEqual([expect.stringContaining('scripts/a.js starts with a byte-order mark')])
  })

  it('name code written into the outline: in the script block, in the head, in the body, after the script', () => {
    expect(said(folder({ 'page.html': outlineOf({ script: 'var loose = 1;\n' }) }))).toContain('does not belong after <script>')
    expect(said(folder({ 'page.html': outlineOf({ head: '<script>var early = 1;</script>\n' }) }))).toContain('does not belong after <head>')
    expect(said(folder({ 'page.html': outlineOf({ head: '<div>markup in the head</div>\n' }) }))).toContain('does not belong after <head>')
    expect(said(folder({ 'page.html': outlineOf({ body: '<div>loose markup</div>\n' }) }))).toContain('does not belong after <body>')
    expect(said(folder({ 'page.html': outlineOf({ end: '<div>late</div>\n<script src="/late.js"></script>\n' }) }))).toContain('does not belong after </script>')
  })

  it('name a part named in the wrong block', () => {
    const wrong = folder({ 'page.html': outlineOf({ style: '/*@part scripts/b.js*/\n' }), 'scripts/b.js': 'var b = 2;\n' })
    expect(said(wrong)).toContain('scripts/b.js is named outside the block of its kind')
  })

  it('name a second script or style block in a part, however its tag is written', () => {
    const second = [
      '<div></div>\n<script>\nvar b = 2;\n</script>\n',
      '<div></div>\n  <script>\n  var b = 2;\n  </script>\n',
      '<div></div>\n<script type="module">\nvar b = 2;\n</script>\n',
      '<div></div>\n<script>var b = 2;</script>\n',
      '<div></div>\n<script src="/b.js"></script>\n',
      // An end tag with words after its name is an end tag to a browser (code scanning's point, 2026-12-30): the
      // block ends there, and the page's own script after it is a second one.
      '<div></div>\n<script>\nvar b = 2;\n</script bar>\n',
    ]
    for (const html of second) expect(said(folder({ 'screens/a.html': html })), html).toContain('the joined page has 2 <script> blocks, not 1')
    expect(said(folder({ 'screens/a.html': '<div></div>\n<style media="all">\np { color: red; }\n</style>\n' }))).toContain('the joined page has 2 <style> blocks, not 1')
    // A <script> that a part opens and never closes is not this guard's to see: to a browser it runs on to the
    // page's own </script> and is one block, whose text then does not parse (guards/dashboardScriptParses.test.ts).
  })
})
