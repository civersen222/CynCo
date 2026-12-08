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
function removeSections(html: string, tags: string[], comments: boolean): string {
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

/** The inside of the first `<tag>` up to the last `</tag>`, or null when the page has none. */
function elementSpan(html: string, tag: string): string | null {
  const open = new RegExp(`<${tag}(?=[\\s>/])[^>]*>`, 'i').exec(html)
  if (!open) return null
  const close = new RegExp(`</${tag}\\s*>`, 'gi')
  let end = -1
  close.lastIndex = open.index
  for (let m = close.exec(html); m; m = close.exec(html)) end = m.index
  return end > open.index ? html.slice(open.index + open[0].length, end) : null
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
  const open = /<a(?=[\s>/])([^>]*)>/gi
  const close = /<\/a\s*>/gi
  let out = ''
  let at = 0
  for (;;) {
    open.lastIndex = at
    const start = open.exec(html)
    if (!start) { out += html.slice(at); break }
    out += html.slice(at, start.index)
    close.lastIndex = open.lastIndex
    const end = close.exec(html)
    if (!end) { out += html.slice(start.index); break }
    const inner = html.slice(open.lastIndex, end.index)
    const href = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(start[1])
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
  const titleMatch = /<title[^>]*>([^<]{0,500})/i.exec(html)
  const title = decodeEntities((titleMatch?.[1] ?? '').replace(/\s+/g, ' ').trim())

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

function stripChrome(html: string): string {
  return removeSections(html, ['nav', 'footer', 'aside'], false)
}

function toText(html: string, opts: { baseUrl?: string; links?: boolean }): string {
  const linked = opts.links ? rewriteLinks(html, opts.baseUrl) : html
  const spaced = linked.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)(?=[\s>/])[^>]*>/g, (_whole, slash: string, name: string) => {
    const tag = name.toLowerCase()
    if (/^h[1-6]$/.test(tag)) return slash ? '\n' : '\n\n# '
    if (tag === 'li') return slash ? '' : '\n- '
    if (tag === 'td' || tag === 'th') return slash ? ' | ' : ''
    return BLOCK.has(tag) ? '\n' : ''
  }).replace(/<[^>]*>/g, ' ')
  return decodeEntities(spaced)
    .replace(/[ \t\f\v ]+/g, ' ')
    .split(/\r?\n/).map(line => line.trim().replace(/( ?\|)+$/, '').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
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
