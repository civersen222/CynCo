import { describe, it, expect } from 'bun:test'
import { extractFile, extractorFor, ACCEPTED_EXTS } from '../../projects/extract/index.js'
import { extractMarkdown } from '../../projects/extract/markdown.js'
import { extractPdfWith, PDF_MAX_MS, PDF_MAX_PAGES } from '../../projects/extract/pdf.js'
import { getDocumentProxy } from 'unpdf'
import { imageSegments } from '../../projects/extract/image.js'
import { strToU8, zipSync } from 'fflate'
import { pdfWithPages, scannedPdf, epubWithChapters } from './fixtures.js'

const enc = (s: string) => new TextEncoder().encode(s)

describe('markdown/text', () => {
  it('splits by heading path and keeps a .txt as one segment under its name', async () => {
    const md = '# Bread\n\nIntro para.\n\n## Starter\n\nFeed daily.\n\n### Timing\n\nTwelve hours.\n\n## Bake\n\nHot oven.\n'
    const r = await extractMarkdown(enc(md), 'bread.md')
    if (!r.ok) throw new Error(r.reason)
    expect(r.segments.map(s => s.heading)).toEqual([['Bread'], ['Bread', 'Starter'], ['Bread', 'Starter', 'Timing'], ['Bread', 'Bake']])
    expect(r.segments[1].text).toBe('Feed daily.')
    const t = await extractMarkdown(enc('plain notes\nsecond line'), 'notes.txt')
    if (!t.ok) throw new Error(t.reason)
    expect(t.segments).toEqual([{ heading: ['notes.txt'], text: 'plain notes\nsecond line' }])
  })
  it('text before the first heading is a segment under the file name', async () => {
    const r = await extractMarkdown(enc('preamble\n\n# H\n\nbody'), 'x.md')
    if (!r.ok) throw new Error(r.reason)
    expect(r.segments[0]).toEqual({ heading: ['x.md'], text: 'preamble' })
  })
  it('refuses an empty file by name', async () => {
    const r = await extractMarkdown(enc('   \n'), 'empty.md')
    expect(r).toEqual({ ok: false, reason: 'empty file' })
  })
})

describe('pdf', () => {
  it('yields one segment per page with page numbers', async () => {
    const r = await extractFile(pdfWithPages(['Resin cures in twenty-four hours.', 'Sand the base before priming.']), 'guide.pdf')
    if (!r.ok) throw new Error(r.reason)
    expect(r.segments).toHaveLength(2)
    expect(r.segments[0]).toMatchObject({ page: 1, heading: ['guide.pdf', 'page 1'] })
    expect(r.segments[0].text).toContain('Resin cures')
    expect(r.segments[1].text).toContain('Sand the base')
  })
  it('a scan with no text layer is refused with the spec reason', async () => {
    const r = await extractFile(scannedPdf(), 'scan.pdf')
    expect(r).toEqual({ ok: false, reason: 'no extractable text' })
  })
  it('garbage bytes are refused with a reason, not a throw', async () => {
    const r = await extractFile(enc('not a pdf'), 'bad.pdf')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/pdf/i)
  })

  // S7 of the 2026-10-30 review: a PDF had a size cap at the upload route and nothing else. Every page was read at
  // once, however many there were and however long it took, and the opened document was never released.
  const five = () => pdfWithPages(['Page one.', 'Page two.', 'Page three.', 'Page four.', 'Page five.'])
  it('the caps are 2,000 pages and 60 seconds (S7)', () => {
    expect([PDF_MAX_PAGES, PDF_MAX_MS]).toEqual([2000, 60_000])
  })
  it('reads no more than its page cap and says which pages it left (S7)', async () => {
    const r = await extractPdfWith(five(), 'long.pdf', { maxPages: 3 })
    if (!r.ok) throw new Error(r.reason)
    expect(r.segments.map(s => s.page)).toEqual([1, 2, 3, undefined])
    expect(r.segments[3]).toEqual({ heading: ['long.pdf', 'pages not read'], text: '… pages 4 to 5 of 5 were not read: only the first 3 pages of a file are read.' })
    const one = await extractPdfWith(five(), 'long.pdf', { maxPages: 4 })
    if (!one.ok) throw new Error(one.reason)
    expect(one.segments[4].text).toBe('… page 5 of 5 was not read: only the first 4 pages of a file are read.')
  })
  it('stops between pages when its time is spent and says which pages it left (S7)', async () => {
    // The clock is read once when the reading starts and once before each page: 400 ms a reading here.
    let t = 0
    const r = await extractPdfWith(five(), 'slow.pdf', { maxMs: 1000, now: () => (t += 400) })
    if (!r.ok) throw new Error(r.reason)
    expect(r.segments.map(s => s.page)).toEqual([1, 2, undefined])
    expect(r.segments[2]).toEqual({ heading: ['slow.pdf', 'pages not read'], text: '… pages 3 to 5 of 5 were not read: reading this file took longer than 1 s.' })
  })
  it('a file whose time is spent before any page is read is refused with that reason (S7)', async () => {
    let t = 0
    expect(await extractPdfWith(five(), 'slow.pdf', { maxMs: 1000, now: () => (t += 5000) })).toEqual({ ok: false, reason: 'no page was read: reading this file took longer than 1 s' })
  })
  it('a file within both caps reads as before, with no note (S7)', async () => {
    const r = await extractPdfWith(five(), 'ok.pdf', { maxPages: 5, maxMs: 60_000 })
    if (!r.ok) throw new Error(r.reason)
    expect(r.segments.map(s => [s.page, s.text])).toEqual([[1, 'Page one.'], [2, 'Page two.'], [3, 'Page three.'], [4, 'Page four.'], [5, 'Page five.']])
  })
  it('the opened document is released when the reading is done, cut short or refused (S7)', async () => {
    const opened: Array<Awaited<ReturnType<typeof getDocumentProxy>>> = []
    const open = async (bytes: Uint8Array) => { const pdf = await getDocumentProxy(bytes); opened.push(pdf); return pdf }
    await extractPdfWith(five(), 'a.pdf', { open })
    await extractPdfWith(five(), 'b.pdf', { open, maxPages: 2 })
    await extractPdfWith(scannedPdf(), 'c.pdf', { open })
    expect(opened.map(pdf => pdf.loadingTask.destroyed)).toEqual([true, true, true])
  })
})

describe('epub', () => {
  it('yields one segment per spine chapter with the chapter title, markup stripped', async () => {
    const r = await extractFile(epubWithChapters([
      { title: 'Starters', html: '<h1>Starters</h1><p>Feed <b>daily</b>.</p><p>Keep warm.</p>' },
      { title: 'Loaves', html: '<h1>Loaves</h1><p>Shape &amp; proof.</p>' },
    ]), 'book.epub')
    if (!r.ok) throw new Error(r.reason)
    expect(r.segments.map(s => s.chapter)).toEqual(['Starters', 'Loaves'])
    expect(r.segments[0].heading).toEqual(['book.epub', 'Starters'])
    expect(r.segments[0].text).toBe('Starters\n\nFeed daily.\n\nKeep warm.')
    expect(r.segments[1].text).toBe('Loaves\n\nShape & proof.')
  })
  it('a zip without container.xml is refused by name', async () => {
    const r = await extractFile(epubWithChapters([]).slice(0, 10), 'broken.epub')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/epub|zip/i)
  })
})

// F307: a book is hostile input like a web page, and its chapters were read by patterns that are quadratic on a tag
// or an element that never ends, by a decoder that threw on an entity past the last code point, and out of an
// archive inflated whole whatever its entries declared.
describe('epub: a hostile book (F307)', () => {
  /** An epub from its raw files, for the shapes `epubWithChapters` would wrap in a well-formed page. */
  const rawEpub = (opf: string, files: Record<string, string>): Uint8Array => zipSync({
    'mimetype': strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8('<?xml version="1.0"?><container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>'),
    'content.opf': strToU8(opf),
    ...Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])),
  }, { level: 0 })
  const oneChapterOpf = '<package><manifest><item id="c1" href="c1.xhtml"/></manifest><spine><itemref idref="c1"/></spine></package>'

  it('a chapter of scripts that never close is read in one pass and keeps the words before them', async () => {
    const book = epubWithChapters([{ title: 'One', html: '<p>Real words.</p>' + '<script>x '.repeat(60000) }])
    const t0 = Date.now()
    const r = await extractFile(book, 'book.epub')
    expect(Date.now() - t0).toBeLessThan(2000)
    if (!r.ok) throw new Error(r.reason)
    expect(r.segments.map(s => s.text)).toEqual(['Real words.'])
  })
  it('headings and manifest items that never end are read in one pass too', async () => {
    const book = rawEpub(oneChapterOpf + '<item '.repeat(40000), { 'c1.xhtml': '<html><body><p>Real words.</p>' + '<h1>x '.repeat(40000) })
    const t0 = Date.now()
    const r = await extractFile(book, 'book.epub')
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(r.ok).toBe(true)
  })
  it('an entity past the last code point and a bad escape in a file name are text, never a throw', async () => {
    const opf = '<package><manifest><item id="c1" href="c1.xhtml"/><item id="c2" href="%zz.xhtml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>'
    const r = await extractFile(rawEpub(opf, { 'c1.xhtml': '<html><head><title>Caf&#233;</title></head><body><p>Caf&#233; &#99999999999; &#x110000; &amp; done.</p></body></html>' }), 'book.epub')
    if (!r.ok) throw new Error(r.reason)
    expect(r.segments).toHaveLength(1)
    expect(r.segments[0].chapter).toBe('Café')
    expect(r.segments[0].text).toMatch(/^Café .*& done\.$/)
  })
  it('a chapter that declares itself larger than the cap is refused by name, before it is inflated', async () => {
    const book = Buffer.from(epubWithChapters([{ title: 'One', html: '<p>Small.</p>' }]))
    // Rewrite the central directory's uncompressed size of the chapter to 100 MiB.
    let patched = 0
    for (let p = book.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); p !== -1; p = book.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), p + 4)) {
      const name = book.toString('utf8', p + 46, p + 46 + book.readUInt16LE(p + 28))
      if (name === 'OEBPS/ch1.xhtml') { book.writeUInt32LE(100 * 1024 * 1024, p + 24); patched++ }
    }
    expect(patched).toBe(1)
    const r = await extractFile(new Uint8Array(book), 'book.epub')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/OEBPS\/ch1\.xhtml too large/)
  })
  it('a chapter\'s title falls back to its first heading, then to its id, and a "<" that starts no tag is text', async () => {
    const opf = '<package><manifest><item id="c1" href="c1.xhtml"/><item id="c2" href="c2.xhtml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>'
    const r = await extractFile(rawEpub(opf, {
      'c1.xhtml': '<html><head><title></title></head><body><h1>The <i>first</i> loaf</h1><p>When 1 < 2, proof longer.</p><h1>Second</h1></body></html>',
      'c2.xhtml': '<html><body><p>No heading here.</p></body></html>',
    }), 'book.epub')
    if (!r.ok) throw new Error(r.reason)
    expect(r.segments.map(s => s.chapter)).toEqual(['The first loaf', 'c2'])
    expect(r.segments[0].text).toBe('The first loaf\n\nWhen 1 < 2, proof longer.\n\nSecond')
  })
})

describe('routing', () => {
  it('an extractor that throws is a refusal with its reason, never a throw out of extractFile (F307)', async () => {
    // A numeric entity past the last code point: String.fromCodePoint throws a RangeError inside the docx reader.
    const docx = zipSync({ 'word/document.xml': strToU8('<w:document><w:body><w:p><w:r><w:t>Price &#99999999999; each</w:t></w:r></w:p></w:body></w:document>') }, { level: 0 })
    const r = await extractFile(docx, 'prices.docx')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toMatch(/^could not be read: /)
  })
  it('maps extensions and names the refusal for the rest', async () => {
    expect([...ACCEPTED_EXTS].sort()).toEqual(['.docx', '.epub', '.gif', '.jpeg', '.jpg', '.markdown', '.md', '.pdf', '.png', '.txt', '.webp', '.xlsx'])
    expect(extractorFor('A.MD')).not.toBeNull()
    expect(extractorFor('x.pptx')).toBeNull()
    expect(await extractFile(enc('x'), 'x.pptx')).toEqual({ ok: false, reason: 'no extractor for .pptx' })
    expect(await extractFile(enc('x'), 'photo.jpg')).toEqual({ ok: false, reason: 'no vision model configured' })
  })
})

// A photo is text the image box read off it plus a description (design: image box, section 3).
describe('image', () => {
  const look = { text: 'UEFI: USB, Partition 1', state: 'second line highlighted', description: 'A boot menu on a monitor.', model: 'qwen3-vl:8b-instruct', ms: 2100 }
  it('with a look: a text segment and a description segment, headed by the file name', async () => {
    expect(imageSegments(look, 'boot.jpg')).toEqual([
      { heading: ['boot.jpg', 'text'], text: 'UEFI: USB, Partition 1' },
      { heading: ['boot.jpg', 'description'], text: 'second line highlighted\n\nA boot menu on a monitor.' },
    ])
    expect(await extractFile(enc('x'), 'boot.jpg', { look })).toEqual({ ok: true, segments: imageSegments(look, 'boot.jpg') })
  })
  it('a photo with no readable text still yields one description segment, never zero', () => {
    const segs = imageSegments({ ...look, text: '', state: '' }, 'yard.jpg')
    expect(segs).toEqual([{ heading: ['yard.jpg', 'description'], text: 'A boot menu on a monitor.' }])
  })
  it('a failed look is the failure reason; no look input is the configuration refusal', async () => {
    expect(await extractFile(enc('x'), 'a.png', { failure: 'image box did not answer: timed out' })).toEqual({ ok: false, reason: 'image box did not answer: timed out' })
    expect(await extractFile(enc('x'), 'a.webp')).toEqual({ ok: false, reason: 'no vision model configured' })
  })
})
