import type { ToolImpl, ToolLimits, ToolResult } from '../types.js'
import { wrapUntrusted } from '../untrusted.js'
import { looksLikeHtml, looksLikeHumanCheck, pageToText } from '../../research/pageText.js'
import { webBrowser, webBrowserUnavailable } from '../../research/browser/webBrowser.js'

/**
 * One part of a host, in any spelling `inet_aton` accepts: decimal, 0x-hex or
 * leading-zero octal. `http://0x7f.1/` is loopback and the dotted-quad test
 * never saw it.
 */
function hostPart(s: string): number | null {
  if (s === '') return null
  let n: number
  if (/^0[xX][0-9a-fA-F]+$/.test(s)) n = parseInt(s, 16)
  else if (/^0[0-7]+$/.test(s)) n = parseInt(s, 8)
  // A leading zero that is not valid octal is not a number at all: `08` is an
  // error to inet_aton, not decimal 8. Reading it as decimal would make this
  // parser disagree with the resolver about what the host is.
  else if (/^0\d/.test(s)) return null
  else if (/^\d+$/.test(s)) n = parseInt(s, 10)
  else return null
  return Number.isFinite(n) && n >= 0 ? n : null
}

/**
 * A host as a 32-bit IPv4 address, or null if it is not one.
 *
 * `inet_aton` accepts a, a.b, a.b.c and a.b.c.d: the last part fills every byte
 * the leading parts did not. So 2130706433, 0x7f000001, 0177.0.0.1 and 127.1
 * are all 127.0.0.1, and every one of them reached the network before this.
 */
export function ipv4Address(host: string): number | null {
  const parts = host.split('.')
  if (parts.length > 4) return null
  const nums: number[] = []
  for (const p of parts) {
    const n = hostPart(p)
    if (n === null) return null
    nums.push(n)
  }
  const last = nums.pop()
  if (last === undefined) return null
  if (nums.some(n => n > 255)) return null
  if (last >= Math.pow(256, 4 - nums.length)) return null
  let addr = last
  for (let i = 0; i < nums.length; i++) addr += nums[i] * Math.pow(256, 3 - i)
  return addr
}

/**
 * An IPv6 address (no brackets, lower case, no zone id) as its eight 16-bit
 * groups, or null if the text is not one. Every spelling comes out the same:
 * `::1`, `0:0:0:0:0:0:0:1` and `0000::0001` are one address, and a dotted
 * IPv4 tail (`::ffff:127.0.0.1`) is two groups. WHATWG rewrites a URL's
 * `[::ffff:127.0.0.1]` to `[::ffff:7f00:1]` before anything here sees it; a
 * resolver's answer arrives however the resolver spelled it.
 */
function ipv6Groups(v6: string): number[] | null {
  let text = v6
  const tail = text.slice(text.lastIndexOf(':') + 1)
  if (tail.includes('.')) {
    const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(tail)
    if (!octets || octets.slice(1).some(o => Number(o) > 255)) return null
    const [a, b, c, d] = octets.slice(1).map(Number)
    text = `${text.slice(0, text.length - tail.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const part = (s: string): number[] | null => {
    if (s === '') return []
    const groups = s.split(':')
    if (!groups.every(g => /^[0-9a-f]{1,4}$/.test(g))) return null
    return groups.map(g => parseInt(g, 16))
  }
  const head = part(halves[0])
  const rest = halves.length === 2 ? part(halves[1]) : []
  if (head === null || rest === null) return null
  if (halves.length === 1) return head.length === 8 ? head : null
  const gap = 8 - head.length - rest.length
  if (gap < 1) return null
  return [...head, ...new Array<number>(gap).fill(0), ...rest]
}

/** Reject URLs targeting private/internal networks (SSRF protection). */
export function validateUrl(urlStr: string): { ok: boolean; reason?: string } {
  let parsed: URL
  try {
    parsed = new URL(urlStr)
  } catch {
    return { ok: false, reason: 'Invalid URL' }
  }

  // Only allow http/https
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `Blocked scheme: ${parsed.protocol}` }
  }

  const host = parsed.hostname.toLowerCase()
  if (host === '') return { ok: false, reason: 'Blocked: no host' }
  if (host === 'localhost' || host === 'localhost.localdomain' || host.endsWith('.local')) {
    return { ok: false, reason: `Blocked host: ${host}` }
  }

  // WHATWG keeps the brackets on an IPv6 hostname. The old code tested
  // `host.startsWith('fc')` against every host, which blocked fcbank.com and
  // let ::ffff:127.0.0.1 through — wrong in both directions.
  if (host.startsWith('[') && host.endsWith(']')) {
    const why = blockedIpv6(host.slice(1, -1))
    return why ? { ok: false, reason: `Blocked: ${why}` } : { ok: true }
  }

  const addr = ipv4Address(host)
  if (addr !== null) {
    const why = blockedIpv4(addr)
    if (why) return { ok: false, reason: `Blocked: ${why}` }
  }

  return { ok: true }
}

/** Why this address is off limits, or '' if it is routable public space. */
function blockedIpv4(addr: number): string {
  const a = (addr >>> 24) & 255
  const b = (addr >>> 16) & 255
  if (a === 0) return 'this-network (0/8)'
  if (a === 127) return 'loopback'
  if (a === 10) return 'private (10/8)'
  if (a === 172 && b >= 16 && b <= 31) return 'private (172.16/12)'
  if (a === 192 && b === 168) return 'private (192.168/16)'
  if (a === 169 && b === 254) return 'link-local (169.254/16)'
  if (a === 100 && b >= 64 && b <= 127) return 'carrier-grade NAT (100.64/10)'
  if (a >= 224) return 'multicast/reserved'
  return ''
}

/**
 * Why this IPv6 address (no brackets, lower case) is off limits, or '' if it is
 * not; text that is not an IPv6 address is 'not an address'.
 *
 * Its own ranges: loopback and unspecified, unique-local (fc00::/7), link-local
 * (fe80::/10) and the older site-local (fec0::/10). And three ways it can carry
 * an IPv4 address, each held to the IPv4 ranges: IPv4-mapped and
 * IPv4-compatible (the last 32 bits behind 96 zero bits, with or without
 * ffff), NAT64 (64:ff9b::/96, and the local-use 64:ff9b:1::/48: the last 32
 * bits) and 6to4 (2002::/16: bits 16 to 48). The last three ranges came on
 * 2026-11-17 with the owner's yes (decision sheet, row 17): until then
 * `64:ff9b::7f00:1` was a way to write 127.0.0.1 that nothing refused.
 */
function blockedIpv6(v6: string): string {
  const g = ipv6Groups(v6)
  if (g === null) return 'not an address'
  const v4At = (i: number) => g[i] * 65536 + g[i + 1]
  const carried = (label: string, v4: number) => { const why = blockedIpv4(v4); return why ? `${label} ${why}` : '' }
  const leadingZeros = (n: number) => g.slice(0, n).every(x => x === 0)

  if (leadingZeros(7) && g[7] <= 1) return 'IPv6 loopback'
  if ((g[0] & 0xfe00) === 0xfc00) return 'IPv6 unique-local'
  if ((g[0] & 0xffc0) === 0xfe80) return 'IPv6 link-local'
  if ((g[0] & 0xffc0) === 0xfec0) return 'IPv6 site-local'
  if (leadingZeros(5) && (g[5] === 0xffff || g[5] === 0)) return carried('IPv4-mapped', v4At(6))
  if (g[0] === 0x64 && g[1] === 0xff9b && (g[2] === 1 || g.slice(2, 6).every(x => x === 0))) return carried('NAT64', v4At(6))
  if (g[0] === 0x2002) return carried('6to4', v4At(1))
  return ''
}

/**
 * Why an address a resolver handed back is off limits, or '' if it is not: the
 * same ranges a literal address in a URL is held to. An answer that is not an
 * address at all is refused rather than connected to.
 */
export function blockedAddress(address: string): string {
  const a = address.trim().toLowerCase().replace(/%.*$/, '') // an IPv6 zone id is not part of the address
  if (a.includes(':')) return blockedIpv6(a)
  const v4 = ipv4Address(a)
  return v4 === null ? 'not an address' : blockedIpv4(v4)
}

export const MAX_REDIRECTS = 5
/** How many of a name's addresses are tried before the fetch gives up. */
const MAX_ADDRESSES_TRIED = 2

/** Every address a host name has. */
export type Resolver = (host: string) => Promise<string[]>
/** One request. `address` is the checked address of the URL's host (null when the host is itself an address). */
export type GuardedFetch = (url: string, init: RequestInit, address: string | null) => Promise<Response>
export type FetchGuardOptions = {
  /** The request itself; the default connects to the address it is handed. A stand-in ignores it. */
  fetch?: GuardedFetch | typeof fetch
  /** The name lookup; the default is the system's. A test that passes `fetch` passes this too. */
  resolve?: Resolver
  maxRedirects?: number
}

export const systemResolve: Resolver = async (host) => {
  const { lookup } = await import('node:dns/promises')
  return (await lookup(host, { all: true, verbatim: true })).map(a => a.address)
}

/**
 * Where a request for `url` goes when it must reach `address` and nothing else:
 * the same URL with the address as its host, the name it was asked under as the
 * `Host` header, and that name again for the TLS handshake and the certificate
 * check. Pure.
 */
export function pinTarget(url: string, address: string): { url: string; host: string; serverName: string } {
  const u = new URL(url)
  const host = u.host
  const serverName = u.hostname
  u.hostname = address.includes(':') ? `[${address}]` : address
  return { url: u.toString(), host, serverName }
}

/**
 * The default request: `fetch`, connected to the address that was checked.
 *
 * Checking a name's address and then handing the name to `fetch` leaves a gap:
 * `fetch` looks the name up again, and a DNS server that answers a public
 * address the first time and 127.0.0.1 the second walks through it. So the
 * request goes to the address, with the name in `Host` and in the TLS
 * handshake. Measured under Bun 1.3.13 against a public site (2026-11-17): the
 * right name connects and is served, a wrong name fails the handshake, and no
 * name fails it too, so the certificate is still checked against the name.
 * (`tls` is Bun's option; the engine runs under Bun.)
 */
export const pinnedFetch: GuardedFetch = (url, init, address) => {
  if (address === null) return fetch(url, init)
  const pin = pinTarget(url, address)
  const headers = new Headers(init.headers)
  headers.set('Host', pin.host)
  return fetch(pin.url, { ...init, headers, tls: { serverName: pin.serverName } } as RequestInit)
}

/**
 * Fetch with every hop validated, not just the one the caller typed, and every
 * name resolved before anything connects to it.
 *
 * `fetch` follows redirects itself, so validating only the supplied URL bought
 * nothing: a public host that answers 302 with `Location: http://127.0.0.1:9161/`
 * put the loopback response in the model's hands. Redirects are therefore taken
 * manually and each destination goes back through `validateUrl`.
 *
 * `validateUrl` reads the URL and nothing else, so a public-looking name that
 * resolves to 127.0.0.1 or to a tailnet address passed it (the 2026-10-27
 * review's item 6). Each hop's name is now looked up first: if ANY of its
 * addresses is in a range a literal address would be refused for, the hop is
 * refused before a request is made, and otherwise the request is sent to an
 * address that was checked (`pinnedFetch`). IPv4 addresses are tried first and
 * a second address is tried when the first cannot be reached, because a pinned
 * request has no fallback of its own. A name that does not resolve throws, as
 * the fetch of it always did.
 *
 * `fetch` and `resolve` are injectable so a redirect chain and a hostile DNS
 * answer can both be measured without a network.
 */
export async function fetchGuarded(
  urlStr: string,
  opts: FetchGuardOptions = {},
): Promise<{ ok: true; response: Response } | { ok: false; reason: string }> {
  const doFetch = (opts.fetch ?? pinnedFetch) as GuardedFetch
  const resolve = opts.resolve ?? systemResolve
  const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS
  let current = urlStr
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const check = validateUrl(current)
    if (!check.ok) return { ok: false, reason: check.reason ?? 'Blocked' }

    const host = new URL(current).hostname
    // A host that is itself an address was judged by validateUrl; only a name has anything to look up.
    let addresses: Array<string | null> = [null]
    if (!host.startsWith('[') && ipv4Address(host) === null) {
      const found = await resolve(host)
      if (found.length === 0) throw new Error(`no address found for ${host}`)
      for (const address of found) {
        const why = blockedAddress(address)
        if (why) return { ok: false, reason: `Blocked: ${host} resolves to ${address} (${why})` }
      }
      addresses = [...found.filter(a => !a.includes(':')), ...found.filter(a => a.includes(':'))].slice(0, MAX_ADDRESSES_TRIED)
    }

    let response: Response | null = null
    let failure: unknown = null
    for (const address of addresses) {
      try {
        response = await doFetch(current, {
          headers: { 'User-Agent': 'CynCo/1.0' },
          redirect: 'manual',
          signal: AbortSignal.timeout(30000),
        }, address)
        break
      } catch (err) {
        failure = err
      }
    }
    if (!response) throw failure

    if (response.status < 300 || response.status > 399) return { ok: true, response }
    const location = response.headers.get('location')
    if (!location) return { ok: true, response }
    current = new URL(location, current).toString()
  }
  return { ok: false, reason: `too many redirects (>${maxRedirects})` }
}

/** A page as the tool keeps it between two calls: its text whole, so the next part needs no second request. */
type KeptPage = { title: string; text: string; at: number }

const PAGE_KEEP_MS = 10 * 60_000
const PAGE_KEEP_MAX = 24
const keptPages = new Map<string, KeptPage>()

/** Forget every kept page (tests). */
export function resetKeptPages(): void {
  keptPages.clear()
}

function keptPage(key: string, now: number): KeptPage | null {
  const page = keptPages.get(key)
  if (!page) return null
  if (now - page.at > PAGE_KEEP_MS) { keptPages.delete(key); return null }
  return page
}

function keepPage(key: string, page: KeptPage): void {
  keptPages.delete(key)
  keptPages.set(key, page)
  while (keptPages.size > PAGE_KEEP_MAX) keptPages.delete(keptPages.keys().next().value as string)
}

/** The browser as WebFetch uses it: why there is none here (or null), and one page read. */
export type PageBrowser = {
  unavailable: () => string | null
  read: (url: string, opts: { links: boolean; signal?: AbortSignal }) => Promise<{ url: string; title: string; text: string }>
}
export type WebFetchDeps = { guard?: FetchGuardOptions; browser?: PageBrowser; now?: () => number }

const liveBrowser: PageBrowser = {
  unavailable: () => webBrowserUnavailable(),
  read: (url, opts) => webBrowser().read(url, opts),
}

/** A plain request these statuses answer is often answered properly to a browser: a login wall is not among them. */
const BROWSER_WORTH_TRYING = new Set([403, 406, 429, 451, 503])
/** A page whose HTML is this long and whose text is this short draws itself with scripts. */
const SHELL_HTML_MIN = 2000
const SHELL_TEXT_MAX = 200
/** What a result may hold when the caller does not say (the cap of a 64k-token window and up). */
const DEFAULT_RESULT_CAP = 4000

type Loaded = { ok: true; page: KeptPage } | { ok: false; output: string }

async function load(url: string, links: boolean, signal: AbortSignal | undefined, deps: WebFetchDeps): Promise<Loaded> {
  const browser = deps.browser ?? liveBrowser
  const now = deps.now ?? Date.now
  /** Read the page in the browser; `otherwise` is the answer when there is no browser or it fails too. */
  const throughBrowser = async (why: string, otherwise: Loaded): Promise<Loaded> => {
    if (browser.unavailable() !== null) return otherwise
    try {
      const page = await browser.read(url, { links, signal })
      console.log(`[web-fetch] ${hostName(url)} read through the browser (${why})`)
      if (page.text.length === 0) return otherwise
      return { ok: true, page: { title: page.title, text: page.text, at: now() } }
    } catch (err) {
      const said = err instanceof Error ? err.message : String(err)
      console.log(`[web-fetch] ${hostName(url)}: the browser did not help (${said})`)
      // A human check is the real answer, whatever the plain request said.
      return /human check/.test(said) ? { ok: false, output: `Fetch error: ${said}` } : otherwise
    }
  }

  let resp: Response
  try {
    const result = await fetchGuarded(url, deps.guard)
    // A refused address is refused for the browser too: nothing is retried.
    if (!result.ok) return { ok: false, output: `URL blocked: ${result.reason}` }
    resp = result.response
  } catch (err) {
    const said = err instanceof Error ? err.message : String(err)
    return throughBrowser(`the plain request failed: ${said}`, { ok: false, output: `Fetch error: ${said}` })
  }

  if (!resp.ok) {
    const plain: Loaded = { ok: false, output: `HTTP ${resp.status}: ${resp.statusText}` }
    return BROWSER_WORTH_TRYING.has(resp.status) ? throughBrowser(`HTTP ${resp.status} to the plain request`, plain) : plain
  }

  const body = await resp.text()
  if (!looksLikeHtml(body, resp.headers.get('content-type'))) return { ok: true, page: { title: '', text: body, at: now() } }
  const { title, text } = pageToText(body, { baseUrl: url, links })
  const plain: Loaded = { ok: true, page: { title, text, at: now() } }
  if (text.length < 1500 && looksLikeHumanCheck(`${title}\n${text}`)) {
    return throughBrowser('the plain request met a human check', { ok: false, output: `Fetch error: ${hostName(url)} asked for a human check, which CynCo does not answer` })
  }
  if (text.length < SHELL_TEXT_MAX && body.length > SHELL_HTML_MIN) return throughBrowser('the page draws itself with scripts', plain)
  return plain
}

function hostName(url: string): string {
  try { return new URL(url).hostname } catch { return 'the site' }
}

/**
 * One part of a page, sized to what the tool runner lets through.
 *
 * The runner cuts a result past its cap in the middle (`capToolResult`), which for a page meant the model got the
 * first lines and the last three hundred characters and never knew what lay between. So the part is cut here, at
 * a line end where one is near, and the line under it says where the next part starts.
 */
export function pagePart(url: string, page: { title: string; text: string }, start: number, cap: number): ToolResult {
  const total = page.text.length
  if (total === 0) return { output: wrapUntrusted(url, page.title ? `Title: ${page.title}\n(this page has no readable text)` : '(this page has no readable text)'), isError: false }
  if (start >= total) return { output: `Nothing at start=${start}: this page's text is ${total} characters long.`, isError: true }
  const head = page.title ? `Title: ${page.title.slice(0, 200)}\n` : ''
  const onward = (end: number): string =>
    end < total ? `\n[Characters ${start} to ${end} of ${total}. To read on, call WebFetch with the same url and start=${end}.]`
      : start > 0 ? `\n[Characters ${start} to ${total} of ${total}: the end of this page.]` : ''
  const fixed = wrapUntrusted(url, head).length + onward(total).length + String(total).length * 2 + 80
  const room = Math.max(400, cap - fixed)
  let end = Math.min(total, start + room)
  if (end < total) {
    const lineEnd = page.text.lastIndexOf('\n', end)
    if (lineEnd > start + room * 0.6) end = lineEnd
  }
  return { output: wrapUntrusted(url, head + page.text.slice(start, end).trim()) + onward(end), isError: false }
}

export type PageRead = { ok: true; title: string; text: string } | { ok: false; output: string }

/**
 * One web page as its title and its readable text: the plain guarded request, `pageToText` on what comes back, the
 * engine's browser where the site refused the plain request, and the ten-minute keep. The one way a page is read:
 * WebFetch pages from it and AddToKnowledge files it (F306), so a page the model has just read is saved as the text
 * it read, without a second request. Never throws; `output` is the sentence the model gets.
 */
export async function readPage(url: string, opts: { links?: boolean; signal?: AbortSignal } = {}, deps: WebFetchDeps = {}): Promise<PageRead> {
  const links = opts.links === true
  const now = deps.now ?? Date.now
  const key = `${links ? 'links' : 'text'} ${url}`
  try {
    const kept = keptPage(key, now())
    if (kept) return { ok: true, title: kept.title, text: kept.text }
    const loaded = await load(url, links, opts.signal, deps)
    if (!loaded.ok) return loaded
    keepPage(key, loaded.page)
    return { ok: true, title: loaded.page.title, text: loaded.page.text }
  } catch (err) {
    return { ok: false, output: `Fetch error: ${err instanceof Error ? err.message : String(err)}` }
  }
}

export async function fetchPage(
  input: Record<string, unknown>,
  signal?: AbortSignal,
  limits?: ToolLimits,
  deps: WebFetchDeps = {},
): Promise<ToolResult> {
  const url = String(input.url ?? '')
  const start = Math.max(0, Math.floor(Number(input.start) || 0))
  const cap = limits?.resultCap ?? DEFAULT_RESULT_CAP
  const page = await readPage(url, { links: input.links === true, signal }, deps)
  if (!page.ok) return { output: page.output, isError: true }
  // A page is data, however it is worded (S4, 2026-11-06): see tools/untrusted.ts.
  return pagePart(url, page, start, cap)
}

export const webFetchTool: ToolImpl = {
  name: 'WebFetch',
  description: 'Open a web page and return its readable text: the article itself, without scripts, menus and markup. A long page comes in parts; the result says how to get the next part with `start`. A site that refuses a plain request is read in a real browser window instead. Only public HTTP/HTTPS addresses.',
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The address to open (public HTTP/HTTPS only)' },
      start: { type: 'number', description: 'Where in the page\'s text to start, in characters (default 0). Use the number the previous part named to read on.' },
      links: { type: 'boolean', description: 'Keep each link\'s address in brackets after its text, to follow a page\'s links (default false)' },
    },
    required: ['url'],
  },
  tier: 'auto',
  core: false,
  execute: (input, _cwd, signal, limits) => fetchPage(input, signal, limits),
}
