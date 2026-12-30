/**
 * The dashboard's page, from its parts.
 *
 * The page a browser gets is one document with one style sheet and one script,
 * as it always was. On disk it is a folder (`engine/dashboard/page/`): an
 * outline, `page.html`, and the parts it names, each a file small enough to be
 * read whole. Until 2026-12-30 it was one file of 578 KB, more than the context
 * of the local model that has to maintain it.
 *
 * A line of the outline that is, apart from spaces and tabs around it,
 *
 *     <!--@part screens/chat.html-->
 *
 * in the markup, or the same path in a block comment in the style and the script
 * (slash, star, `@part scripts/events.js`, star, slash),
 *
 * is replaced, line break included, by that file's text. Nothing else is done to
 * any byte, but for one case: a part that does not end in a line break is given
 * one, so that a last line which is a comment cannot swallow the first line of
 * the part after it. The script's parts share one scope because they end up in
 * one `<script>`, exactly as the functions of the one file did.
 *
 * What is refused, by name, because serving it would be a page that is wrong:
 * no outline or an empty one, a named part that is missing or empty (an
 * interrupted write leaves one), a part named twice (a second `const` of the
 * same name ends the whole script), a part named in another case than its file
 * has (found on this PC's disk, missing on one that tells case apart), a part
 * that itself names a part (one level only), and a line of the outline that
 * holds `@part` in any case and is not a naming line (it would be served as a
 * comment, and its part silently left out).
 *
 * What is not refused: a file in the folder that the outline does not name, and
 * a folder in it that cannot be listed. The page is whole without them, so they
 * are listed (`unnamed`), the engine logs them, and the suite fails on them
 * (guards/dashboardPageParts.test.ts).
 *
 * A refusal names a file by its path from the page folder and gives the
 * system's error by its code, never by its message: the reason is served to a
 * client that holds no token, and the system's message carries the folder's
 * place on the owner's disk.
 *
 * Pure: no socket, no clock. `DashboardServer` calls `loadPage` once, in its
 * constructor; tests read the same page through
 * `engine/__tests__/helpers/dashboardPage.ts`.
 */
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'

/** The outline's file name, at the top of the page folder. */
export const PAGE_OUTLINE = 'page.html'

/** A run of lines of the joined page that came from one file. Lines count from 1. */
export type PageSegment = { file: string; firstLine: number; lines: number; fileFirstLine: number }

export type AssembledPage = {
  /** The page as served, before `serveIndex` puts the token script into it. */
  html: string
  /** The parts in the order the outline names them, with forward slashes. */
  parts: string[]
  /** Where each line of `html` came from, in order. */
  segments: PageSegment[]
  /** What is in the folder and named by no line of the outline, sorted: files, and a folder that could not be listed, with why. */
  unnamed: string[]
}

/** The page cannot be put together; `file` is the outline or the part at fault, relative to the folder. */
export class PageAssemblyError extends Error {
  readonly file: string
  constructor(file: string, message: string) {
    super(message)
    this.name = 'PageAssemblyError'
    this.file = file
  }
}

const NAMING_LINE = /^[ \t]*(?:<!--@part ([A-Za-z0-9_./-]+)-->|\/\*@part ([A-Za-z0-9_./-]+)\*\/)[ \t]*$/
/** A line of the outline that speaks of a part at all, however it is spelled; one that is not a naming line is a mistake. */
const MENTIONS_PART = /@part/i

/** A text as its lines, each with its own line break (the last may have none). */
function linesOf(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

const withoutBreak = (line: string): string => line.replace(/\r?\n$/, '')
const breakOf = (line: string): string => (/\r\n$/.test(line) ? '\r\n' : /\n$/.test(line) ? '\n' : '')

/** The system's word for what went wrong (ENOENT, EISDIR, EPERM), which names no path. */
function codeOf(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code) ? code : 'an error with no code'
}

function readPart(dir: string, file: string, why: string): string {
  try {
    return readFileSync(join(dir, ...file.split('/')), 'utf-8')
  } catch (e) {
    throw new PageAssemblyError(file, `${why} ${file} cannot be read (${codeOf(e)})`)
  }
}

/**
 * Everything under the folder, relative to it with forward slashes: its files,
 * and for a folder that cannot be listed its name with why. A link is never
 * entered. It does not throw: what it finds is for telling, not for serving.
 */
function filesUnder(dir: string, prefix = ''): string[] {
  let entries
  try {
    entries = readdirSync(join(dir, ...prefix.split('/').filter(Boolean)), { withFileTypes: true })
  } catch (e) {
    return [`${prefix || '.'}/ (cannot be listed: ${codeOf(e)})`]
  }
  const out: string[] = []
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...filesUnder(dir, rel))
    else out.push(rel)
  }
  return out
}

/** Join the page folder into the one document a browser is served. Throws `PageAssemblyError`, and nothing else. */
export function assemblePage(dir: string): AssembledPage {
  const outline = readPart(dir, PAGE_OUTLINE, 'the outline')
  if (outline.trim() === '') throw new PageAssemblyError(PAGE_OUTLINE, `the outline ${PAGE_OUTLINE} is empty`)
  const outlineLines = linesOf(outline)
  const fallbackBreak = breakOf(outlineLines[0] ?? '') || '\n'

  const pieces: string[] = []
  const parts: string[] = []
  const segments: PageSegment[] = []
  let joinedLine = 1

  const add = (file: string, text: string, fileFirstLine: number): void => {
    const lines = linesOf(text).length
    const last = segments[segments.length - 1]
    if (last && last.file === file && last.fileFirstLine + last.lines === fileFirstLine) last.lines += lines
    else segments.push({ file, firstLine: joinedLine, lines, fileFirstLine })
    joinedLine += lines
    pieces.push(text)
  }

  outlineLines.forEach((line, i) => {
    const text = withoutBreak(line)
    const m = NAMING_LINE.exec(text)
    if (!m) {
      if (MENTIONS_PART.test(text)) {
        throw new PageAssemblyError(PAGE_OUTLINE, `${PAGE_OUTLINE} line ${i + 1} speaks of a part and is not a naming line: ${text.trim()} (a naming line is, alone on its line, <!--@part path--> or /*@part path*/ with @part in small letters, one space, and a path of letters, digits, _ - . and /)`)
      }
      add(PAGE_OUTLINE, line, i + 1)
      return
    }
    const file = (m[1] ?? m[2])!
    const steps = file.split('/')
    if (file === PAGE_OUTLINE || steps.some(s => s === '' || s === '.' || s === '..')) {
      throw new PageAssemblyError(PAGE_OUTLINE, `${PAGE_OUTLINE} line ${i + 1} names ${file}: a part is a file inside the page folder, named by its path from there`)
    }
    const before = parts.find(p => p.toLowerCase() === file.toLowerCase())
    if (before !== undefined) {
      throw new PageAssemblyError(file, `${PAGE_OUTLINE} line ${i + 1} names ${file} twice${before === file ? '' : ` (as ${before} before: names that differ only in case are one file on this PC's disk)`}: a part is in the page once`)
    }
    let part = readPart(dir, file, `${PAGE_OUTLINE} line ${i + 1} names a part that is not there:`)
    if (part === '') throw new PageAssemblyError(file, `${file} is empty: a part holds something, and a write that was cut short leaves an empty file`)
    if (linesOf(part).some(l => NAMING_LINE.test(withoutBreak(l)))) {
      throw new PageAssemblyError(file, `${file} names a part itself: only ${PAGE_OUTLINE} names parts`)
    }
    // A last line with no break would run into the next part's first line; as a comment it would swallow it.
    if (!part.endsWith('\n')) part += breakOf(line) || fallbackBreak
    parts.push(file)
    add(file, part, 1)
  })

  // What the folder holds, for two things: a named part must be spelled as its file is, and the rest is told.
  const found = filesUnder(dir)
  const spelled = new Set(found)
  const anyCase = new Map(found.map(f => [f.toLowerCase(), f] as const))
  for (const file of parts) {
    const onDisk = anyCase.get(file.toLowerCase())
    if (!spelled.has(file) && onDisk !== undefined) {
      throw new PageAssemblyError(file, `${PAGE_OUTLINE} names ${file} and the file is ${onDisk}: name it as it is spelled, or a disk that tells case apart does not find it`)
    }
  }
  const named = new Set(parts)
  const unnamed = found.filter(f => f !== PAGE_OUTLINE && !named.has(f)).sort()
  return { html: pieces.join(''), parts, segments, unnamed }
}

/** The file and the line in it that a line of the joined page came from; null for a line the page does not have. Asked by the look check (`scripts/dashboard-look.mjs`) to name where an error was thrown. */
export function partAt(page: Pick<AssembledPage, 'segments'>, line: number): { file: string; line: number } | null {
  for (const s of page.segments) {
    if (line >= s.firstLine && line < s.firstLine + s.lines) return { file: s.file, line: s.fileFirstLine + (line - s.firstLine) }
  }
  return null
}

const asText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/**
 * The page the engine serves: the joined page, or, when the folder is broken,
 * one plain page that says why. The engine does not refuse to start over it:
 * its routes and sockets are whole. `GET /` answers with no token asked, on
 * the phone's listener too, so the page says only what a refusal says (a file
 * by its path from the page folder); anything else that went wrong is in the
 * log alone. The suite joins the real folder on every run, so a pull request
 * does not bring this state; it is for a half-finished pull or a hand edit.
 */
export function loadPage(dir: string, log: (line: string) => void = console.log): string {
  try {
    const page = assemblePage(dir)
    if (page.unnamed.length > 0) {
      log(`[dashboard] in the page folder and named by no line of ${PAGE_OUTLINE}, so not served: ${page.unnamed.join(', ')}`)
    }
    return page.html
  } catch (e) {
    const refused = e instanceof PageAssemblyError
    const reason = e instanceof Error ? e.message : String(e)
    log(`[dashboard] the page could not be put together: ${reason}`)
    return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">' +
      '<title>CynCo Governance Dashboard</title></head>' +
      '<body style="font-family:system-ui,sans-serif;background:#1e1e1e;color:#d4d4d4;padding:24px;line-height:1.5">' +
      '<h1 style="font-size:20px">CynCo\'s page could not be put together</h1>' +
      `<p>${asText(refused ? reason : 'An error that the engine\'s log names.')}</p>` +
      '<p>The engine itself is running. The page is kept as parts in engine/dashboard/page and read once, when the engine starts: ' +
      'put the part right and start the engine again.</p></body></html>'
  }
}
