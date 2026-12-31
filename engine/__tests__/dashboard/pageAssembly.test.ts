/**
 * The dashboard's page is kept as parts and joined once at engine start
 * (engine/dashboard/page.ts). These are the joiner's own rules, each on a folder
 * of its own: what it joins, what it refuses by name, and what the engine serves
 * when the folder is broken. The real page's folder is held by
 * guards/dashboardPageParts.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { basename, dirname, join } from 'path'
import { PAGE_OUTLINE, PageAssemblyError, assemblePage, loadPage, partAt } from '../../dashboard/page.js'
import { DASHBOARD_PAGE_DIR } from '../helpers/dashboardPage.js'

const made: string[] = []
afterEach(() => { while (made.length) rmSync(made.pop()!, { recursive: true, force: true }) })

/** A page folder with these files; `page.html` is the outline. */
function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cynco-page-'))
  made.push(dir)
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

/** The error a join throws, or null when it joined. */
function refusal(files: Record<string, string>): PageAssemblyError | null {
  try { assemblePage(folder(files)); return null } catch (e) {
    if (e instanceof PageAssemblyError) return e
    throw e
  }
}

describe('assemblePage: the page from its parts', () => {
  it('the outline is page.html', () => {
    expect(PAGE_OUTLINE).toBe('page.html')
  })

  it('joins the parts in the order named, byte for byte, with CRLF line ends', () => {
    const page = assemblePage(folder({
      'page.html': 'A\r\n/*@part s/one.css*/\r\nB\r\n<!--@part h/two.html-->\r\nC\r\n',
      's/one.css': '1\r\n',
      'h/two.html': '2\r\n2b\r\n',
    }))
    expect(page.html).toBe('A\r\n1\r\nB\r\n2\r\n2b\r\nC\r\n')
    expect(page.parts).toEqual(['s/one.css', 'h/two.html'])
    expect(page.unnamed).toEqual([])
  })

  it('joins the same page with LF line ends and adds no line break of its own', () => {
    const page = assemblePage(folder({
      'page.html': 'A\n/*@part s/one.css*/\nB\n<!--@part h/two.html-->\nC\n',
      's/one.css': '1\n',
      'h/two.html': '2\n2b\n',
    }))
    expect(page.html).toBe('A\n1\nB\n2\n2b\nC\n')
  })

  it('takes spaces and tabs around a naming line, and replaces the whole line', () => {
    const page = assemblePage(folder({ 'page.html': 'A\n  \t/*@part s/one.css*/ \t\nB\n', 's/one.css': '1\n' }))
    expect(page.html).toBe('A\n1\nB\n')
  })

  it('a part with no final line break is given one, of the outline\'s kind', () => {
    // A last line that is a comment must not swallow the first line of what follows.
    const lf = assemblePage(folder({ 'page.html': 'A\n/*@part s/one.js*/\nNEXT\n', 's/one.js': '// last' }))
    expect(lf.html).toBe('A\n// last\nNEXT\n')
    const crlf = assemblePage(folder({ 'page.html': 'A\r\n/*@part s/one.js*/\r\nNEXT\r\n', 's/one.js': '// last' }))
    expect(crlf.html).toBe('A\r\n// last\r\nNEXT\r\n')
  })

  it('refuses a folder with no outline, naming it', () => {
    const e = refusal({ 's/one.css': '1\n' })
    expect(e?.file).toBe('page.html')
    expect(e?.message).toContain('page.html')
  })

  it('refuses a named part that is missing, naming it', () => {
    const e = refusal({ 'page.html': 'A\n/*@part s/gone.css*/\n' })
    expect(e?.file).toBe('s/gone.css')
    expect(e?.message).toContain('s/gone.css')
  })

  it('refuses a part named twice', () => {
    const e = refusal({ 'page.html': '/*@part s/one.js*/\n/*@part s/one.js*/\n', 's/one.js': 'var a = 1;\n' })
    expect(e?.file).toBe('s/one.js')
    expect(e?.message).toMatch(/twice/)
  })

  it('refuses a part that itself names a part: one level only', () => {
    const e = refusal({ 'page.html': '/*@part s/one.js*/\n', 's/one.js': '/*@part s/two.js*/\n', 's/two.js': 'var b = 2;\n' })
    expect(e?.file).toBe('s/one.js')
  })

  it('refuses a path that leaves the folder, is absolute, or names the outline', () => {
    expect(refusal({ 'page.html': '/*@part ../one.js*/\n' })?.file).toBe('page.html')
    expect(refusal({ 'page.html': '/*@part s/../../one.js*/\n' })?.file).toBe('page.html')
    expect(refusal({ 'page.html': '/*@part /one.js*/\n' })?.file).toBe('page.html')
    expect(refusal({ 'page.html': '<!--@part page.html-->\n' })?.file).toBe('page.html')
  })

  it('refuses a line that means to name a part and is malformed, with its line number', () => {
    // Served as it stands, such a line is a comment and its part is silently left out.
    const malformed = ['/*@part  s/one.css*/', '/*@part s\\one.css*/', 'x /*@part s/one.css*/', '<!-- @part s/one.css -->', '/*@part s/one.css*/ x',
      '/*@parts/one.css*/', '/*@Part s/one.css*/', '/*@parts s/one.css*/', '/*@PART s/one.css*/']
    for (const line of malformed) {
      const e = refusal({ 'page.html': 'A\n' + line + '\n', 's/one.css': '1\n' })
      expect(e, line).not.toBeNull()
      expect(e!.file).toBe('page.html')
      expect(e!.message).toContain('line 2')
    }
  })

  it('refuses a part that is empty: an interrupted write would leave one', () => {
    const e = refusal({ 'page.html': 'A\n/*@part s/one.js*/\nB\n', 's/one.js': '' })
    expect(e?.file).toBe('s/one.js')
    expect(e?.message).toMatch(/empty/)
  })

  it('refuses an outline that is empty or blank', () => {
    expect(refusal({ 'page.html': '', 's/one.js': 'var a = 1;\n' })?.file).toBe('page.html')
    expect(refusal({ 'page.html': '\r\n  \r\n', 's/one.js': 'var a = 1;\n' })?.message).toMatch(/empty/)
  })

  it('refuses a part named in another case than its file has', () => {
    // On a disk that ignores case the read succeeds, and on one that does not the part is missing:
    // the page would be whole on this PC and broken on the next.
    const e = refusal({ 'page.html': '/*@part s/One.js*/\n', 's/one.js': 'var a = 1;\n' })
    expect(e).not.toBeNull()
    expect(e!.file).toBe('s/One.js')
  })

  it('refuses one file named under two spellings of its case', () => {
    const e = refusal({ 'page.html': '/*@part s/one.js*/\n/*@part s/ONE.js*/\n', 's/one.js': 'var a = 1;\n' })
    expect(e).not.toBeNull()
    expect(e!.file).toBe('s/ONE.js')
    expect(e!.message).toMatch(/twice/)
  })

  it('a refusal names the file from the page folder, never the folder\'s own place on the disk', () => {
    // The reason is served to a client that holds no token: it must not carry the owner's path.
    for (const files of [
      { 'page.html': 'A\n/*@part s/gone.css*/\n' } as Record<string, string>,
      { 's/one.css': '1\n' } as Record<string, string>,
    ]) {
      const dir = folder(files)
      let message = ''
      try { assemblePage(dir) } catch (e) { message = e instanceof Error ? e.message : String(e) }
      expect(message).not.toBe('')
      expect(message).not.toContain(basename(dir))
    }
  })

  it('lists a file the outline does not name, and still joins', () => {
    const page = assemblePage(folder({ 'page.html': '/*@part s/one.css*/\n', 's/one.css': '1\n', 's/old.css': 'x\n', 'notes.txt': 'n\n' }))
    expect(page.html).toBe('1\n')
    expect(page.unnamed).toEqual(['notes.txt', 's/old.css'])
  })
})

describe('partAt: which file a line of the joined page came from', () => {
  it('maps a line of the joined page to its file and the line in that file', () => {
    const page = assemblePage(folder({
      'page.html': 'A\r\n/*@part s/one.css*/\r\nB\r\n<!--@part h/two.html-->\r\nC\r\n',
      's/one.css': '1\r\n',
      'h/two.html': '2\r\n2b\r\n',
    }))
    expect(partAt(page, 1)).toEqual({ file: 'page.html', line: 1 })
    expect(partAt(page, 2)).toEqual({ file: 's/one.css', line: 1 })
    expect(partAt(page, 3)).toEqual({ file: 'page.html', line: 3 })
    expect(partAt(page, 4)).toEqual({ file: 'h/two.html', line: 1 })
    expect(partAt(page, 5)).toEqual({ file: 'h/two.html', line: 2 })
    expect(partAt(page, 6)).toEqual({ file: 'page.html', line: 5 })
    expect(partAt(page, 7)).toBeNull()
    expect(partAt(page, 0)).toBeNull()
    expect(partAt(page, 99)).toBeNull()
  })

  it('holds for every line of the real page: the line it names says the same', () => {
    const page = assemblePage(DASHBOARD_PAGE_DIR)
    const files = new Map([PAGE_OUTLINE, ...page.parts].map(f => [f, readFileSync(join(DASHBOARD_PAGE_DIR, f), 'utf-8').split(/\r?\n/)] as const))
    const wrong: string[] = []
    page.html.split(/\r?\n/).forEach((text, i, all) => {
      if (i === all.length - 1 && text === '') return // after the last line break there is no line
      const at = partAt(page, i + 1)
      if (!at || files.get(at.file)?.[at.line - 1] !== text) wrong.push(`${i + 1}: ${at ? `${at.file}:${at.line}` : 'no part'}`)
    })
    expect(wrong).toEqual([])
  })
})

describe('loadPage: what the engine serves', () => {
  it('returns the joined page and logs nothing for a whole folder', () => {
    const dir = folder({ 'page.html': '<html><head></head>\n/*@part s/one.css*/\n</html>\n', 's/one.css': '1\n' })
    const logged: string[] = []
    expect(loadPage(dir, l => logged.push(l))).toBe('<html><head></head>\n1\n</html>\n')
    expect(logged).toEqual([])
  })

  it('serves the page and logs one line naming a file the outline does not name', () => {
    const dir = folder({ 'page.html': '/*@part s/one.css*/\n', 's/one.css': '1\n', 's/old.css': 'x\n' })
    const logged: string[] = []
    expect(loadPage(dir, l => logged.push(l))).toBe('1\n')
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatch(/^\[dashboard\] /)
    expect(logged[0]).toContain('s/old.css')
  })

  it('serves a plain page that says why, and logs it, when the folder is broken', () => {
    const dir = folder({ 'page.html': '<html><head></head>\n/*@part s/gone.css*/\n</html>\n' })
    const logged: string[] = []
    const html = loadPage(dir, l => logged.push(l))
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatch(/^\[dashboard\] the page could not be put together: /)
    expect(logged[0]).toContain('s/gone.css')
    // serveIndex puts the token script after <head>: the plain page has one.
    expect(html).toContain('<head>')
    expect(html).toContain('s/gone.css')
    expect(html).toContain('The engine itself is running.')
    // Served with no token asked, on the phone's listener too: the owner's path is in neither.
    expect(html).not.toContain(basename(dir))
    expect(logged[0]).not.toContain(basename(dir))
  })

  it('writes the reason into the plain page as text, never as markup', () => {
    const dir = folder({ 'page.html': 'x <!--@part s/one.css-->\n', 's/one.css': '1\n' })
    const html = loadPage(dir, () => {})
    expect(html).toContain('&lt;!--@part s/one.css--&gt;')
    expect(html).not.toContain('<!--@part')
  })
})
