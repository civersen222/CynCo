/**
 * engine/projects/extract/pdf.ts — a PDF as one segment per page, through pdf.js (bundled by unpdf; no canvas, runs
 * under Bun).
 *
 * A PDF is read page by page, under two caps (S7 of the 2026-10-30 review: the only bound was the upload route's
 * size cap, every page was asked for at once however many there were, and the opened document was never released):
 * `PDF_MAX_PAGES` pages, and `PDF_MAX_MS` of reading. What a cap leaves unread is said in a last segment, as the
 * xlsx reader says its row cap, so a search and the model both see that the file goes on.
 *
 * What the time cap does not do: it is read between pages. pdf.js parses on this thread, so one page that takes
 * long is not cut short, and neither is the opening of the document; a reader of its own process would be the way.
 */
import { getDocumentProxy } from 'unpdf'
import type { Extracted, Extractor, Segment } from './types.js'

/** Pages past this one are not read. A 2,000-page file is about a million words, which is already some 2,000 chunks to embed. */
export const PDF_MAX_PAGES = 2000
/** Reading stops between pages once it has taken this long (measured 2026-12-08: 0.3 ms a page of plain text on this PC, so only a pathological file meets it). */
export const PDF_MAX_MS = 60_000

type PdfDocument = Awaited<ReturnType<typeof getDocumentProxy>>
export type PdfReadOptions = {
  maxPages?: number
  maxMs?: number
  /** The clock (tests): read once when the reading starts and once before each page. */
  now?: () => number
  /** Opens the document (tests, to see it released). */
  open?: (bytes: Uint8Array) => Promise<PdfDocument>
}

async function pageText(pdf: PdfDocument, pageNumber: number): Promise<string> {
  const page = await pdf.getPage(pageNumber)
  try {
    const content = await page.getTextContent()
    // The text as unpdf's own `extractText` builds it: each item, and a line break where the page has one.
    return content.items.map(item => ('str' in item && item.str != null ? item.str + (item.hasEOL ? '\n' : '') : '')).join('')
  } finally {
    page.cleanup()
  }
}

export async function extractPdfWith(bytes: Uint8Array, fileName: string, opts: PdfReadOptions = {}): Promise<Extracted> {
  const maxPages = opts.maxPages ?? PDF_MAX_PAGES
  const maxMs = opts.maxMs ?? PDF_MAX_MS
  const now = opts.now ?? Date.now
  const started = now()
  let pdf: PdfDocument | null = null
  try {
    pdf = await (opts.open ?? getDocumentProxy)(new Uint8Array(bytes))
    const total = pdf.numPages
    const segments: Segment[] = []
    let read = 0
    let why = ''
    for (let n = 1; n <= total; n++) {
      if (n > maxPages) { why = `only the first ${maxPages} pages of a file are read`; break }
      if (now() - started > maxMs) { why = `reading this file took longer than ${Math.round(maxMs / 1000)} s`; break }
      const text = (await pageText(pdf, n)).replace(/[ \t]+\n/g, '\n').trim()
      read = n
      if (text.length > 0) segments.push({ heading: [fileName, `page ${n}`], page: n, text })
    }
    if (read === 0 && why) return { ok: false, reason: `no page was read: ${why}` }
    if (segments.length === 0) return { ok: false, reason: 'no extractable text' }
    if (why) {
      const left = read + 1 === total ? `page ${total} of ${total} was` : `pages ${read + 1} to ${total} of ${total} were`
      segments.push({ heading: [fileName, 'pages not read'], text: `… ${left} not read: ${why}.` })
      console.log(`[projects] ${fileName}: ${left} not read (${why})`)
    }
    return { ok: true, segments }
  } catch (e) {
    return { ok: false, reason: `unreadable pdf: ${e instanceof Error ? e.message : String(e)}` }
  } finally {
    // The document holds the whole file and pdf.js's parse of it until it is destroyed.
    if (pdf) await pdf.loadingTask.destroy().catch((e: unknown) => console.log(`[projects] ${fileName}: the pdf document could not be released: ${e instanceof Error ? e.message : String(e)}`))
  }
}

export const extractPdf: Extractor = (bytes, fileName) => extractPdfWith(bytes, fileName)
