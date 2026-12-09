/**
 * A web page as the text a person would read on it.
 *
 * Until 2026-12-08 WebFetch handed the model a page's raw HTML, and the tool
 * runner then cut it to its cap: of 29 pages fetched in past sessions, every
 * one reached the model as the start of its `<head>` and nothing of the
 * article. This is the one place a page becomes text, for a page fetched
 * directly and for one read out of the browser alike.
 *
 * Every scan here is linear in the page: a page is hostile input, and a lazy
 * `[\s\S]*?` behind an opening tag that is never closed is quadratic on the
 * engine's event loop (F225). So elements are removed by walking from one
 * opening tag to its closing tag with two sticky positions, never by one
 * regular expression over the pair.
 *
 * The same holds for a tag's own end (F307): `<a[^>]*>` tried at each of
 * thousands of `<a ` that never reach a `>` scans to the end of the page every
 * time. So no pattern here runs from a `<` to its `>`: a pattern finds where a
 * tag starts, and `indexOf('>')` finds where it ends, once. A tag that never
 * ends holds the rest of the page, as in a browser.
 */

/** Longer pages are cut here before anything is scanned (about 2 million characters). */
export const MAX_PAGE_CHARS = 2_000_000

/** Is this body an HTML page (and not JSON, plain text, XML data)? */
export function looksLikeHtml(body: string, contentType?: string | null): boolean {
  const type = (contentType ?? '').toLowerCase()
  if (type.includes('html')) return true
  if (type.includes('json') || type.startsWith('text/plain') || type.includes('csv')) return false
  return /<!doctype html|<html[\s>]|<body[\s>]|<head[\s>]/i.test(body.slice(0, 4000))
}

const RAW_TEXT = new Set(['script', 'style'])

/**
 * Comments and whole elements removed in ONE pass, in the order the page has them. The order matters: a script
 * holds raw text, so a `<!--` inside one is not a comment (the first build removed comments first, met a `<!--`
 * in a script's string and dropped the rest of a real page), and an opening tag inside a comment is not an
 * element. A comment, a script or a style that is never closed holds the rest of the page, as it does in a
 * browser; any other element that is never closed loses only its opening tag. That a tag has no closing tag left
 * is remembered, so a page with thousands of unclosed elements is still read in one pass.
 */
export function removeSections(html: string, tags: string[], comments: boolean): string {
  const opener = new RegExp(`${comments ? '<!--|' : ''}<(${tags.join('|')})(?=[\\s>/])`, 'gi')
  const closers = new Map<string, RegExp>()
  const neverClosed = new Set<string>()
  let out = ''
  let at = 0
  for (;;) {
    opener.lastIndex = at
    const start = opener.exec(html)
    if (!start) { out += html.slice(at); break }
    out += html.slice(at, start.index) + ' '
    if (start[1] === undefined) {
      const end = html.indexOf('-->', start.index + 4)
      if (end === -1) break
      at = end + 3
      continue
    }
    const tag = start[1].toLowerCase()
    let end = -1
    if (!neverClosed.has(tag)) {
      let close = closers.get(tag)
      if (!close) { close = new RegExp(`</${tag}\\s*>`, 'gi'); closers.set(tag, close) }
      close.lastIndex = opener.lastIndex
      if (close.exec(html)) end = close.lastIndex
      else neverClosed.add(tag)
    }
    if (end !== -1) { at = end; continue }
    if (RAW_TEXT.has(tag)) break
    const tagEnd = html.indexOf('>', opener.lastIndex)
    if (tagEnd === -1) break
    at = tagEnd + 1
  }
  return out
}

/**
 * The inside of the first `<tag>` up to the last `</tag>` (or, with `upTo: 'first'`, up to the first one after it),
 * or null when the page has none. The opening tag's end is looked for once: when it has none, no later one has.
 */
export function elementSpan(html: string, tag: string, upTo: 'last' | 'first' = 'last'): string | null {
  const open = new RegExp(`<${tag}(?=[\\s>/])`, 'i').exec(html)
  if (!open) return null
  const openEnd = html.indexOf('>', open.index)
  if (openEnd === -1) return null
  const close = new RegExp(`</${tag}\\s*>`, 'gi')
  let end = -1
  close.lastIndex = openEnd + 1
  for (let m = close.exec(html); m; m = close.exec(html)) {
    end = m.index
    if (upTo === 'first') break
  }
  return end === -1 ? null : html.slice(openEnd + 1, end)
}

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...',
  rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', copy: '(c)', reg: '(R)', trade: '(TM)', deg: '°',
  times: 'x', bull: '-', middot: '-', frac12: '1/2', frac14: '1/4', frac34: '3/4', euro: 'EUR', pound: 'GBP',
}

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,10});/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ' '
      // A control character or the scan's own line break is never smuggled in through an entity.
      if (code < 32 || (code >= 0x7f && code <= 0x9f)) return ' '
      try { return String.fromCodePoint(code) } catch { return ' ' }
    }
    return NAMED[body.toLowerCase()] ?? whole
  })
}

const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'header', 'footer', 'aside', 'nav', 'ul', 'ol', 'table', 'tr',
  'blockquote', 'pre', 'figure', 'figcaption', 'form', 'dl', 'dt', 'dd', 'hr', 'br', 'thead', 'tbody', 'details', 'summary'])

/** Every link as `text (address)`, addresses made absolute; one pass, an unclosed link ends the rewriting. */
function rewriteLinks(html: string, baseUrl: string | undefined): string {
  const open = /<a(?=[\s>/])/gi
  const close = /<\/a\s*>/gi
  let out = ''
  let at = 0
  for (;;) {
    open.lastIndex = at
    const start = open.exec(html)
    if (!start) { out += html.slice(at); break }
    out += html.slice(at, start.index)
    // The tag's end is looked for once, never by a pattern from each `<a` (F307); a link tag that never ends is
    // left for the tag pass, which drops it with the rest of the page.
    const openEnd = html.indexOf('>', open.lastIndex)
    if (openEnd === -1) { out += html.slice(start.index); break }
    close.lastIndex = openEnd + 1
    const end = close.exec(html)
    if (!end) { out += html.slice(start.index); break }
    const inner = html.slice(openEnd + 1, end.index)
    const href = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(html.slice(open.lastIndex, openEnd))
    const raw = decodeEntities((href?.[1] ?? href?.[2] ?? href?.[3] ?? '').trim())
    let address = ''
    if (raw && !raw.startsWith('#') && !/^(javascript|mailto|tel|data):/i.test(raw)) {
      try { address = new URL(raw, baseUrl).toString() } catch { address = '' }
    }
    out += address && /^https?:/.test(address) ? `${inner} (${address}) ` : inner
    at = close.lastIndex
  }
  return out
}

export type PageText = { title: string; text: string }

/**
 * The page's title and its readable text. The page's main part is taken when it marks one (`<main>`, `<article>`)
 * and that part holds real text; otherwise the whole body without its navigation, header, footer and side columns.
 * With `links`, each link in that text keeps its address in brackets, so a page can be followed.
 */
export function pageToText(input: string, opts: { baseUrl?: string; links?: boolean } = {}): PageText {
  let html = input.length > MAX_PAGE_CHARS ? input.slice(0, MAX_PAGE_CHARS) : input
  // Comments and scripts go first, then the title is read: a `<title>` written inside a comment is not the title
  // (seen live: a page whose head explains its own title tags in a comment).
  html = removeSections(html, ['script', 'style'], true)
  const title = decodeEntities(titleText(html).replace(/\s+/g, ' ').trim())

  // `embed` is not here: it has no closing tag, and the tag-to-text pass drops it like any other tag.
  html = removeSections(html, ['noscript', 'template', 'svg', 'iframe', 'canvas', 'select', 'dialog', 'object', 'head'], false)
  const whole = toText(stripChrome(html), opts)
  let text = whole
  for (const tag of ['main', 'article']) {
    const span = elementSpan(html, tag)
    if (!span) continue
    const part = toText(stripChrome(span), opts)
    // The marked part is the page when it holds real text; a page whose <main> is an empty shell keeps its body.
    if (part.length >= 400 || part.length >= whole.length * 0.5) { text = part; break }
  }
  return { title, text }
}

/** The first `<title>`'s text up to the next tag, at most 500 characters; '' when there is none or its tag never ends. */
function titleText(html: string): string {
  const open = /<title(?=[\s>/])/i.exec(html)
  if (!open) return ''
  const openEnd = html.indexOf('>', open.index)
  if (openEnd === -1) return ''
  const text = html.slice(openEnd + 1, openEnd + 501)
  const next = text.indexOf('<')
  return next === -1 ? text : text.slice(0, next)
}

function stripChrome(html: string): string {
  return removeSections(html, ['nav', 'footer', 'aside'], false)
}

function toText(html: string, opts: { baseUrl?: string; links?: boolean }): string {
  const linked = opts.links ? rewriteLinks(html, opts.baseUrl) : html
  const spaced = replaceTags(linked, (name, closing) => {
    if (/^h[1-6]$/.test(name)) return closing ? '\n' : '\n\n# '
    if (name === 'li') return closing ? '' : '\n- '
    if (name === 'td' || name === 'th') return closing ? ' | ' : ''
    return BLOCK.has(name) ? '\n' : ''
  })
  return decodeEntities(spaced)
    .replace(/[ \t\f\v ]+/g, ' ')
    .split(/\r?\n/).map(line => withoutTrailingBars(line.trim())).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const TAG_NAME = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)(?=[\s>/])/y

/**
 * Every tag replaced by what `mark` answers for it (its name in lower case, and whether it is a closing tag); a tag
 * with no such name (a doctype, a processing instruction, `<a:b>`) becomes `other`, a space unless the caller says. One walk: a tag's end is found
 * by `indexOf`, so the walk is linear whatever the page holds (F307). A `<` that starts no tag (`1 < 2`, `<3`) is
 * text, and a tag that never ends takes the rest of the page with it, both as in a browser.
 */
export function replaceTags(html: string, mark: (name: string, closing: boolean) => string, other = ' '): string {
  let out = ''
  let at = 0
  for (;;) {
    const lt = html.indexOf('<', at)
    if (lt === -1) return out + html.slice(at)
    const next = html.charCodeAt(lt + 1)
    const letter = (next >= 65 && next <= 90) || (next >= 97 && next <= 122)
    if (!letter && next !== 47 && next !== 33 && next !== 63) { // not a letter, `/`, `!` or `?`: text
      out += html.slice(at, lt + 1)
      at = lt + 1
      continue
    }
    out += html.slice(at, lt)
    const gt = html.indexOf('>', lt + 1)
    if (gt === -1) return out
    TAG_NAME.lastIndex = lt
    const named = TAG_NAME.exec(html)
    out += named ? mark(named[2].toLowerCase(), named[1] === '/') : other
    at = gt + 1
  }
}

/** A line without the cell bars (and the spaces between them) at its end, taken off from the end: no pattern is retried from every bar (F307). */
function withoutTrailingBars(line: string): string {
  let end = line.length
  for (;;) {
    let i = end
    while (i > 0 && line.charCodeAt(i - 1) === 32) i--
    if (i === 0 || line[i - 1] !== '|') break
    end = i - 1
  }
  return end === line.length ? line : line.slice(0, end).trim()
}

const HUMAN_CHECK = [
  /bots use duckduckgo too/i,
  /confirm this search was made by a human/i,
  /unusual traffic from your computer network/i,
  /verify(ing)? (that )?you('re| are) (a )?human/i,
  /are you a robot/i,
  /complete the (following )?(challenge|captcha|security check)/i,
  /please solve the challenge/i,
  /checking (if the site connection is secure|your browser before accessing)/i,
  /enable javascript and cookies to continue/i,
  /press (and|&) hold/i,
  /access to this page has been denied/i,
  /one more step.{0,40}(captcha|security check)/i,
]

/**
 * Does this page ask its visitor to prove they are a person? Callers ask only of a page that has no results or
 * almost no text: an article that mentions a captcha is not one. CynCo does not answer such a check; it says the
 * site asked and goes elsewhere.
 */
export function looksLikeHumanCheck(text: string): boolean {
  const head = text.slice(0, 3000)
  return HUMAN_CHECK.some(re => re.test(head))
}
