/**
 * A search site's results page, read: which sites CynCo's browser asks, the script that lifts the results out of
 * the page, and the cleaning of what it lifts (advertisements out, the site's own redirect links unwrapped).
 * Everything but the script's text is pure.
 */

export type RawResult = { title: string; url: string; snippet: string }

export type SearchSite = { name: string; label: string; own: RegExp; url: (query: string) => string }

/** Asked in this order; the next one only when the one before gave nothing or asked for a human check. */
export const SEARCH_SITES: SearchSite[] = [
  { name: 'duckduckgo', label: 'DuckDuckGo', own: /(^|\.)duckduckgo\.com$/i, url: q => `https://duckduckgo.com/?q=${encodeURIComponent(q)}&ia=web` },
  { name: 'bing', label: 'Bing', own: /(^|\.)(bing\.com|msn\.com|microsoft\.com|microsofttranslator\.com)$/i, url: q => `https://www.bing.com/search?q=${encodeURIComponent(q)}` },
]

/**
 * Run in the results page. DuckDuckGo's and Bing's own result markup first; on any other layout, every link that
 * is or holds a heading. Answers JSON: the results, the start of the page's text (to tell a human check from an
 * empty page) and its title.
 */
export const EXTRACT_RESULTS_JS = `(() => {
  const out = [];
  const seen = new Set();
  const add = (a, box) => {
    if (!a || !a.href || !/^https?:/.test(a.href) || seen.has(a.href)) return;
    const title = (a.innerText || a.textContent || '').trim().split('\\n')[0].slice(0, 200);
    if (!title) return;
    seen.add(a.href);
    const snippet = box ? (box.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 500) : '';
    out.push({ title, url: a.href, snippet });
  };
  for (const art of document.querySelectorAll('article[data-testid="result"]')) {
    add(art.querySelector('a[data-testid="result-title-a"]') || art.querySelector('h2 a'), art.querySelector('[data-result="snippet"]'));
  }
  for (const li of document.querySelectorAll('li.b_algo')) {
    add(li.querySelector('h2 a'), li.querySelector('.b_caption p') || li.querySelector('p'));
  }
  if (out.length === 0) {
    for (const h of document.querySelectorAll('h2, h3')) {
      add(h.querySelector('a[href]') || h.closest('a[href]'), h.closest('li, article') || h.parentElement);
    }
  }
  const text = ((document.body && document.body.innerText) || '').slice(0, 3000);
  return JSON.stringify({ results: out.slice(0, 40), text, title: document.title });
})()`

/** Run in any page: where it ended up, its title and its rendered HTML (bounded). */
export const READ_PAGE_JS = `JSON.stringify({ url: location.href, title: document.title, html: document.documentElement ? document.documentElement.outerHTML.slice(0, 2000000) : '' })`

function fromBase64Url(text: string): string | null {
  try {
    const b64 = text.replace(/-/g, '+').replace(/_/g, '/')
    return Buffer.from(b64 + '='.repeat((4 - (b64.length % 4)) % 4), 'base64').toString('utf8')
  } catch { return null }
}

/**
 * The address a result link really leads to: a search site's redirect link unwrapped, an advertisement or a link
 * that is not http(s) answered with null.
 */
export function unwrapRedirect(href: string, depth = 0): string | null {
  let url: URL
  try { url = new URL(href.replace(/&amp;/g, '&').replace(/^\/\//, 'https://')) } catch { return null }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  const host = url.hostname.toLowerCase()
  if (/(^|\.)duckduckgo\.com$/.test(host)) {
    if (url.pathname === '/y.js' || url.searchParams.has('ad_domain') || url.searchParams.has('ad_provider')) return null
    if (url.pathname.startsWith('/l/')) {
      const target = url.searchParams.get('uddg')
      return target && depth < 2 ? unwrapRedirect(target, depth + 1) : null
    }
  }
  if (/(^|\.)bing\.com$/.test(host)) {
    if (url.pathname.startsWith('/aclk') || url.pathname.startsWith('/aclick')) return null
    if (url.pathname.startsWith('/ck/')) {
      const u = url.searchParams.get('u') ?? ''
      const target = u.startsWith('a1') ? fromBase64Url(u.slice(2)) : null
      return target && depth < 2 ? unwrapRedirect(target, depth + 1) : null
    }
  }
  return url.toString()
}

/** The results worth showing: real addresses outside the search site itself, each once, the title out of its snippet. */
export function cleanResults(raw: unknown, own: RegExp, max: number): RawResult[] {
  if (!Array.isArray(raw)) return []
  const out: RawResult[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (out.length >= max) break
    if (!item || typeof item !== 'object') continue
    const { title, url, snippet } = item as Record<string, unknown>
    if (typeof title !== 'string' || typeof url !== 'string') continue
    const address = unwrapRedirect(url)
    if (!address) continue
    let host: string
    try { host = new URL(address).hostname } catch { continue }
    if (own.test(host)) continue
    const key = address.replace(/#.*$/, '').replace(/\/$/, '')
    if (seen.has(key)) continue
    seen.add(key)
    const cleanTitle = title.replace(/\s+/g, ' ').trim().slice(0, 200)
    if (!cleanTitle) continue
    let text = typeof snippet === 'string' ? snippet.replace(/\s+/g, ' ').trim() : ''
    if (text.startsWith(cleanTitle)) text = text.slice(cleanTitle.length).trim()
    out.push({ title: cleanTitle, url: address, snippet: text.slice(0, 400) })
  }
  return out
}
