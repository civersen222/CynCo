/**
 * engine/projects/extract/epub.ts — a book as one segment per spine chapter.
 *
 * A book is hostile input, like a web page (F307). Until 2026-12-08 a chapter
 * was read by patterns that run from an opening tag to its `>` or to its
 * closing tag: tried at each of thousands of `<script>` or `<h1>` that never
 * end, each scanned the rest of the chapter (60,000 took seconds on the
 * engine's event loop, and the time grows with the square). An entity past the
 * last code point threw out of the extractor, so did a bad `%` escape in a
 * manifest href, and the archive was inflated whole, whatever its entries
 * declared. Now every scan is one walk (`engine/research/pageText.ts`), the
 * decoder is the page reader's, which never throws, and only the container,
 * the OPF and the spine's chapters are inflated, each under the zip reader's
 * caps (`zip.ts`).
 */
import { decodeEntities, elementSpan, removeSections, replaceTags } from '../../research/pageText.js'
import type { Extractor, Segment } from './types.js'
import { readZip } from './zip.js'

const CONTAINER = 'META-INF/container.xml'
const utf8 = (bytes: Uint8Array): string => new TextDecoder('utf-8').decode(bytes)
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e))

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`)) ?? tag.match(new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`))
  return m ? m[1] : null
}

/** Every `<name ...>` tag of an XML text. A tag's end is found once, by `indexOf`; one that never ends ends the list. */
function tagsNamed(xml: string, name: string): string[] {
  const open = new RegExp(`<${name}(?=[\\s>/])`, 'gi')
  const out: string[] = []
  for (let m = open.exec(xml); m; m = open.exec(xml)) {
    const end = xml.indexOf('>', m.index)
    if (end === -1) break
    out.push(xml.slice(m.index, end + 1))
    open.lastIndex = end + 1
  }
  return out
}

/** A manifest href as the archive names the file; a `%` that escapes nothing is kept as written. */
function hrefPath(href: string): string {
  try {
    return decodeURIComponent(href)
  } catch (e) {
    console.log(`[projects] epub manifest href "${href.slice(0, 80)}" is not a valid escape (${said(e)}); taken as written`)
    return href
  }
}

/** The closing tags that end a paragraph. */
const PARAGRAPH_END = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'tr', 'section', 'article', 'br'])

/** An element's text on one line: its tags dropped, its entities decoded. */
function inlineText(html: string): string {
  return decodeEntities(replaceTags(html, () => '', '')).replace(/\s+/g, ' ').trim()
}

/** XHTML → paragraphs: block elements become paragraph breaks, every other tag is dropped. */
function htmlToText(html: string): string {
  const body = removeSections(elementSpan(html, 'body', 'first') ?? html, ['script', 'style'], true)
  const text = replaceTags(body, (name, closing) => (closing && PARAGRAPH_END.has(name) ? '\n\n' : name === 'br' ? '\n' : ''), '')
  // Every run of blanks that is not a line break becomes one space first, so no pattern below is retried along a run.
  return decodeEntities(text).replace(/[^\S\n]+/g, ' ').split(/\n\s*\n/).map(p => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean).join('\n\n')
}

export const extractEpub: Extractor = async (bytes, fileName) => {
  const archive = new Uint8Array(bytes)
  const one = (name: string): Uint8Array | undefined => readZip(archive, { want: n => n === name }).get(name)
  let container: Uint8Array | undefined
  try { container = one(CONTAINER) } catch (e) { return { ok: false, reason: `not a zip/epub: ${said(e)}` } }
  if (!container) return { ok: false, reason: 'epub has no META-INF/container.xml' }
  const rootfile = tagsNamed(utf8(container), 'rootfile')[0]
  const opfPath = rootfile ? attr(rootfile, 'full-path') : null
  let opfBytes: Uint8Array | undefined
  try { opfBytes = opfPath ? one(opfPath) : undefined } catch (e) { return { ok: false, reason: `unreadable epub: ${said(e)}` } }
  if (!opfPath || !opfBytes) return { ok: false, reason: 'epub names no readable OPF' }
  const opf = utf8(opfBytes)
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : ''
  const manifest = new Map<string, string>()
  for (const item of tagsNamed(opf, 'item')) {
    const id = attr(item, 'id'), href = attr(item, 'href')
    if (id && href) manifest.set(id, base + hrefPath(href))
  }
  const spine = tagsNamed(opf, 'itemref').map(t => attr(t, 'idref')).filter((x): x is string => !!x)
  if (spine.length === 0) return { ok: false, reason: 'epub spine is empty' }
  // Only the spine's chapters are inflated (a book's pictures and fonts are never touched), under the reader's caps.
  const wanted = new Set(spine.map(idref => manifest.get(idref)).filter((p): p is string => !!p))
  let files: Map<string, Uint8Array>
  try { files = readZip(archive, { want: n => wanted.has(n) }) } catch (e) { return { ok: false, reason: `unreadable epub: ${said(e)}` } }
  const segments: Segment[] = []
  for (const idref of spine) {
    const path = manifest.get(idref)
    const data = path ? files.get(path) : undefined
    if (!data) continue
    const html = utf8(data)
    const title = inlineText(elementSpan(html, 'title', 'first') ?? '') || inlineText(elementSpan(html, 'h1', 'first') ?? '') || idref
    const text = htmlToText(html)
    if (text) segments.push({ heading: [fileName, title], chapter: title, text })
  }
  if (segments.length === 0) return { ok: false, reason: 'no extractable text' }
  return { ok: true, segments }
}
