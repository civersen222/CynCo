/**
 * The dashboard's page is a folder of parts (engine/dashboard/page.ts), and this
 * holds the folder to what makes that worth having.
 *
 * - No part is over 40,000 bytes. The page was one file of 578 KB until
 *   2026-12-30, more than the context of the local model that has to maintain
 *   it; a part is something that can be read whole. Counted with LF line ends,
 *   so the verdict is the same on a CRLF checkout and on CI.
 * - Every file in the folder is named by the outline. One that is not is code
 *   that looks alive and is served to nobody; the engine only logs it.
 * - The joined page is one document with one style sheet and one script, as it
 *   was: the script's parts share one scope only because they share one block.
 * - The outline's style and script blocks hold naming lines and nothing else,
 *   and each kind of part lives in its own folder.
 *
 * The same checks run on made-up folders below, so each is seen to fail.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { PAGE_OUTLINE, assemblePage } from '../../dashboard/page.js'
import { DASHBOARD_PAGE_DIR } from '../helpers/dashboardPage.js'

const PART_MAX_BYTES = 40_000

/**
 * A part that may be larger, with why it cannot be cut. Empty on purpose: the
 * largest single statement of the page, `var GENUI_RENDERERS`, fits a part alone.
 */
const LARGER: Record<string, string> = {}

const lfBytes = (text: string): number => Buffer.byteLength(text.replace(/\r\n/g, '\n'), 'utf-8')
const linesOf = (text: string): string[] => text.split('\n').map(l => l.replace(/\r$/, ''))

/** Everything wrong with a page folder, in words; empty for a folder that is as it should be. */
function partFaults(dir: string): string[] {
  const faults: string[] = []
  const page = assemblePage(dir)
  const read = (file: string): string => readFileSync(join(dir, ...file.split('/')), 'utf-8')

  for (const file of page.unnamed) faults.push(`${file} is in the folder and named by no line of ${PAGE_OUTLINE}`)

  for (const file of [PAGE_OUTLINE, ...page.parts]) {
    const text = read(file)
    if (text.charCodeAt(0) === 0xfeff) faults.push(`${file} starts with a byte-order mark`)
    if (file === PAGE_OUTLINE) continue
    if (!text.endsWith('\n')) faults.push(`${file} does not end in a line break`)
    if (lfBytes(text) > PART_MAX_BYTES && LARGER[file] === undefined) {
      faults.push(`${file} is ${lfBytes(text)} bytes, over ${PART_MAX_BYTES}: cut it between two whole statements, rules or elements`)
    }
  }

  const joined = linesOf(page.html)
  for (const tag of ['<style>', '<script>']) {
    const n = joined.filter(l => l === tag).length
    if (n !== 1) faults.push(`the joined page has ${n} lines that are ${tag}, not 1`)
  }

  // The outline: each block names parts of its own kind and holds nothing else.
  const outline = linesOf(read(PAGE_OUTLINE))
  const at = (line: string, last = false): number => (last ? outline.lastIndexOf(line) : outline.indexOf(line))
  const blocks: Array<[string, number, number, RegExp, boolean]> = [
    ['<style>', at('<style>'), at('</style>'), /^\/\*@part (styles\/[A-Za-z0-9_-]+\.css)\*\/$/, true],
    ['<body>', at('<body>'), at('<script>'), /^<!--@part (screens\/[A-Za-z0-9_-]+\.html)-->$/, true],
    ['<script>', at('<script>'), at('</script>', true), /^\/\*@part (scripts\/[A-Za-z0-9_-]+\.js)\*\/$/, true],
  ]
  const placed = new Set<string>()
  for (const [name, from, to, naming] of blocks) {
    if (from < 0 || to < 0 || to <= from) { faults.push(`${PAGE_OUTLINE} has no ${name} block`); continue }
    for (let i = from + 1; i < to; i++) {
      const m = naming.exec(outline[i]!.trim())
      if (m) placed.add(m[1]!)
      else faults.push(`${PAGE_OUTLINE} line ${i + 1}, inside ${name}, is not a line that names a part of that block's kind: ${outline[i]!.trim().slice(0, 60)}`)
    }
  }
  for (const file of page.parts) {
    if (!placed.has(file)) faults.push(`${file} is named outside the block of its kind (styles/*.css in <style>, screens/*.html in <body>, scripts/*.js in <script>)`)
  }
  return faults
}

const made: string[] = []
afterEach(() => { while (made.length) rmSync(made.pop()!, { recursive: true, force: true }) })

/** A small page folder that is as it should be, with `more` files laid over it. */
function folder(more: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'cynco-page-guard-'))
  made.push(dir)
  const files: Record<string, string> = {
    'page.html': '<html>\n<head>\n<style>\n/*@part styles/a.css*/\n</style>\n</head>\n<body>\n<!--@part screens/a.html-->\n<script>\n/*@part scripts/a.js*/\n</script>\n</body>\n</html>\n',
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
      expect(size, `${file} fits now: take it out of the table`).toBeGreaterThan(PART_MAX_BYTES)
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

  it('name a part that does not end in a line break, and one that starts with a byte-order mark', () => {
    expect(partFaults(folder({ 'styles/a.css': 'body { margin: 0; }' }))).toEqual([expect.stringContaining('styles/a.css does not end in a line break')])
    expect(partFaults(folder({ 'scripts/a.js': '\ufeffvar a = 1;\n' }))).toEqual([expect.stringContaining('scripts/a.js starts with a byte-order mark')])
  })

  it('name code written into the outline, and a part named in the wrong block', () => {
    const inline = folder({ 'page.html': '<html>\n<head>\n<style>\n/*@part styles/a.css*/\n</style>\n</head>\n<body>\n<!--@part screens/a.html-->\n<script>\nvar loose = 1;\n/*@part scripts/a.js*/\n</script>\n</body>\n</html>\n' })
    expect(partFaults(inline)).toEqual([expect.stringContaining('line 10, inside <script>')])
    const wrong = folder({ 'page.html': '<html>\n<head>\n<style>\n/*@part styles/a.css*/\n/*@part scripts/a.js*/\n</style>\n</head>\n<body>\n<!--@part screens/a.html-->\n<script>\n</script>\n</body>\n</html>\n' })
    expect(partFaults(wrong).join(' | ')).toContain('scripts/a.js is named outside the block of its kind')
  })

  it('name a second script block', () => {
    const two = folder({ 'screens/a.html': '<div></div>\n<script>\nvar b = 2;\n</script>\n' })
    expect(partFaults(two).join(' | ')).toContain('the joined page has 2 lines that are <script>, not 1')
  })
})
