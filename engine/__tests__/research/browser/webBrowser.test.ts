/**
 * CynCo's browser against a stand-in for a browser's control port (a real WebSocket server that answers the
 * DevTools commands the driver sends). What is pinned is the order and the refusals: downloads are denied before
 * any page opens, an address that is not public is never navigated to, a human check is said and not answered,
 * and two callers never steer the one tab at once.
 */
import { describe, it, expect, afterEach } from 'bun:test'
import { WebSocketServer } from 'ws'
import { WebBrowser, HumanCheckAsked, findBrowser, launchArgs, webBrowserUnavailable, type Launched } from '../../../research/browser/webBrowser.js'
import { CdpConnection } from '../../../research/browser/cdp.js'
import type { GuardProxy } from '../../../research/browser/guardProxy.js'
import { cleanResults, unwrapRedirect, SEARCH_SITES } from '../../../research/browser/searchPage.js'
import { BrowserSearchEngine } from '../../../research/engines/browserSearch.js'
import { SearchUnavailable } from '../../../research/types.js'

type Command = { id: number; method: string; params: any; sessionId?: string }
type Page = { html?: string; results?: unknown[]; text?: string; title?: string; errorText?: string }

const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const c of cleanup.splice(0)) await c() })

/** A stand-in browser: one page target, pages by address, every command recorded. */
async function fakeBrowser(pages: Record<string, Page> | ((url: string) => Page)): Promise<{ wsUrl: string; commands: Command[]; navigated: () => string[]; stopped: () => number; launched: Launched; dropConnection: () => void }> {
  const commands: Command[] = []
  let current = 'about:blank'
  let stops = 0
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>(r => server.once('listening', () => r()))
  const sockets = new Set<import('ws').WebSocket>()
  const pageFor = (url: string): Page => (typeof pages === 'function' ? pages(url) : pages[url]) ?? {}
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('message', (data) => {
      const cmd = JSON.parse(String(data)) as Command
      commands.push(cmd)
      const reply = (result: unknown): void => socket.send(JSON.stringify({ id: cmd.id, result }))
      switch (cmd.method) {
        case 'Target.getTargets': return reply({ targetInfos: [{ targetId: 'T1', type: 'page' }] })
        case 'Target.attachToTarget': return reply({ sessionId: 'S1' })
        case 'Page.navigate': {
          current = cmd.params.url
          const page = pageFor(current)
          reply(page.errorText ? { errorText: page.errorText } : { frameId: 'F1' })
          if (!page.errorText) socket.send(JSON.stringify({ method: 'Page.loadEventFired', params: {}, sessionId: 'S1' }))
          return
        }
        case 'Runtime.evaluate': {
          const page = pageFor(current)
          const expr = String(cmd.params.expression)
          const value = expr.includes('outerHTML')
            ? JSON.stringify({ url: current, title: page.title ?? '', html: page.html ?? '' })
            : JSON.stringify({ results: page.results ?? [], text: page.text ?? '', title: page.title ?? '' })
          return reply({ result: { type: 'string', value } })
        }
        default: return reply({})
      }
    })
  })
  cleanup.push(() => new Promise<void>((r) => { for (const s of sockets) s.terminate(); server.close(() => r()) }))
  const port = (server.address() as { port: number }).port
  return {
    wsUrl: `ws://127.0.0.1:${port}/devtools/browser/x`,
    commands,
    navigated: () => commands.filter(c => c.method === 'Page.navigate').map(c => c.params.url as string),
    stopped: () => stops,
    launched: { wsUrl: `ws://127.0.0.1:${port}/devtools/browser/x`, stop: async () => { stops++ } },
    dropConnection: () => { for (const s of sockets) s.terminate() },
  }
}

const fakeProxy = (): GuardProxy => ({ port: 45678, refusals: () => 0, close: async () => {} })

function browserOn(fake: { launched: Launched }, extra: Partial<ConstructorParameters<typeof WebBrowser>[0]> = {}): { browser: WebBrowser; launches: number[]; clock: { t: number } } {
  const launches: number[] = []
  const clock = { t: 0 }
  const browser = new WebBrowser({
    launch: async (proxyPort) => { launches.push(proxyPort); return fake.launched },
    startProxy: async () => fakeProxy(),
    sleep: async (ms) => { clock.t += ms },
    now: () => clock.t,
    ...extra,
  })
  cleanup.push(() => browser.stop())
  return { browser, launches, clock }
}

const ARTICLE = `<html><head><title>Trade-in terms</title><script>var x = "<!--"</script></head><body><nav>Shop Plans</nav><main><h1>Device trade-in</h1><p>${'A cracked screen lowers the credit. '.repeat(20)}</p></main></body></html>`

describe('reading a page', () => {
  it('denies downloads before it opens anything, reads the text, and leaves the tab blank', async () => {
    const fake = await fakeBrowser({ 'https://example.com/terms': { html: ARTICLE, title: 'Trade-in terms' } })
    const { browser, launches } = browserOn(fake)
    const page = await browser.read('https://example.com/terms')
    expect(page.title).toBe('Trade-in terms')
    expect(page.text.startsWith('# Device trade-in')).toBe(true)
    expect(page.text).not.toContain('Shop Plans')
    const methods = fake.commands.map(c => c.method)
    expect(methods.indexOf('Browser.setDownloadBehavior')).toBeGreaterThan(-1)
    expect(methods.indexOf('Browser.setDownloadBehavior')).toBeLessThan(methods.indexOf('Page.navigate'))
    expect(fake.commands.find(c => c.method === 'Browser.setDownloadBehavior')!.params).toEqual({ behavior: 'deny' })
    expect(fake.navigated()).toEqual(['https://example.com/terms', 'about:blank'])
    expect(launches).toEqual([45678])
  })

  it('never navigates to an address that is not a public web address', async () => {
    const fake = await fakeBrowser({})
    const { browser } = browserOn(fake)
    for (const url of ['http://127.0.0.1:9161/', 'http://localhost:9161/api/session', 'http://[::1]/', 'http://100.101.192.101:9161/', 'http://192.168.0.165:5000/',
      'file:///C:/Users/x/.ssh/id_rsa', 'edge://settings', 'chrome://version', 'javascript:alert(1)', 'data:text/html,<p>x</p>', 'not a url']) {
      await expect(browser.read(url), url).rejects.toThrow(/URL blocked/)
    }
    expect(fake.navigated().filter(u => u !== 'about:blank')).toEqual([])
  })

  it('says a human check was asked for, and answers none', async () => {
    const check = '<html><head><title>Just a moment...</title></head><body><p>Verifying you are human. This may take a few seconds.</p></body></html>'
    const fake = await fakeBrowser({ 'https://walled.example/': { html: check } })
    const { browser } = browserOn(fake)
    await expect(browser.read('https://walled.example/')).rejects.toBeInstanceOf(HumanCheckAsked)
    // Nothing was typed, clicked or evaluated beyond reading the page.
    expect(fake.commands.some(c => /^Input\./.test(c.method))).toBe(false)
  })

  it('a page the guard or the network refuses is an error that names why', async () => {
    const fake = await fakeBrowser({ 'https://gone.example/': { errorText: 'net::ERR_TUNNEL_CONNECTION_FAILED' } })
    const { browser } = browserOn(fake)
    await expect(browser.read('https://gone.example/')).rejects.toThrow(/could not be opened \(net::ERR_TUNNEL_CONNECTION_FAILED\)/)
  })

  it('waits once more for a page that has not drawn itself yet', async () => {
    let asked = 0
    const fake = await fakeBrowser((url) => url === 'about:blank' ? {} : { html: ++asked < 2 ? '<html><body><div id="root"></div></body></html>' : ARTICLE })
    const { browser } = browserOn(fake)
    const page = await browser.read('https://app.example/')
    expect(page.text).toContain('A cracked screen lowers the credit.')
  })

  it('two callers take the one tab in turn', async () => {
    const fake = await fakeBrowser({ 'https://a.example/': { html: ARTICLE }, 'https://b.example/': { html: ARTICLE } })
    const { browser } = browserOn(fake)
    await Promise.all([browser.read('https://a.example/'), browser.read('https://b.example/')])
    expect(fake.navigated()).toEqual(['https://a.example/', 'about:blank', 'https://b.example/', 'about:blank'])
    expect(fake.commands.filter(c => c.method === 'Browser.setDownloadBehavior').length).toBe(1)
  })

  it('starts again after the browser went away, and stops what it started', async () => {
    const fake = await fakeBrowser({ 'https://a.example/': { html: ARTICLE } })
    const { browser, launches } = browserOn(fake)
    await browser.read('https://a.example/')
    fake.dropConnection()
    await new Promise(r => setTimeout(r, 50))
    expect(browser.running).toBe(false)
    expect(fake.stopped()).toBe(1)
    await browser.read('https://a.example/')
    expect(launches.length).toBe(2)
    await browser.stop()
    expect(fake.stopped()).toBe(2)
    expect(browser.running).toBe(false)
  })

  it('closes itself after its idle time', async () => {
    const fake = await fakeBrowser({ 'https://a.example/': { html: ARTICLE } })
    const { browser } = browserOn(fake, { idleMs: 30 })
    await browser.read('https://a.example/')
    expect(browser.running).toBe(true)
    await new Promise(r => setTimeout(r, 200))
    expect(browser.running).toBe(false)
    expect(fake.commands.some(c => c.method === 'Browser.close')).toBe(true)
  })
})

describe('searching', () => {
  const ddg = SEARCH_SITES[0].url('sheet pan chicken')
  const bing = SEARCH_SITES[1].url('sheet pan chicken')
  const hit = { title: 'Sheet-Pan Chicken Thighs', url: 'https://www.seriouseats.com/sheet-pan-chicken', snippet: 'Sheet-Pan Chicken Thighs Crisp skin, spring vegetables.' }

  it('the first site that shows results answers, and the second is never opened', async () => {
    const fake = await fakeBrowser({ [ddg]: { results: [hit, { title: 'Ad', url: 'https://duckduckgo.com/y.js?ad_domain=x.com', snippet: '' }] } })
    const { browser } = browserOn(fake)
    const r = await browser.search('sheet pan chicken', 5)
    expect(r).toEqual({ site: 'duckduckgo', results: [{ title: 'Sheet-Pan Chicken Thighs', url: 'https://www.seriouseats.com/sheet-pan-chicken', snippet: 'Crisp skin, spring vegetables.' }], notes: [] })
    expect(fake.navigated()).toEqual([ddg, 'about:blank'])
  })

  it('a human check on the first site sends the search to the next, and the note says so', async () => {
    const fake = await fakeBrowser({ [ddg]: { text: 'Unfortunately, bots use DuckDuckGo too. Please complete the following challenge.' }, [bing]: { results: [hit] } })
    const { browser } = browserOn(fake)
    const r = await browser.search('sheet pan chicken', 5)
    expect(r.site).toBe('bing')
    expect(r.results.length).toBe(1)
    expect(r.notes).toEqual(['DuckDuckGo asked for a human check'])
    expect(fake.commands.some(c => /^Input\./.test(c.method))).toBe(false)
  })

  it('waits for results that arrive late, and gives up on an empty page after its wait', async () => {
    let polls = 0
    const fake = await fakeBrowser((url) => url === ddg ? { results: ++polls >= 3 ? [hit] : [] } : {})
    const { browser } = browserOn(fake)
    expect((await browser.search('sheet pan chicken', 5)).results.length).toBe(1)
    expect(polls).toBe(3)

    const empty = await fakeBrowser({})
    const second = browserOn(empty)
    const none = await second.browser.search('sheet pan chicken', 5)
    expect(none).toEqual({ site: null, results: [], notes: ['DuckDuckGo showed no results', 'Bing showed no results'] })
  })
})

describe('the search engine on top of the browser', () => {
  const answer = (a: { site: string | null; results: any[]; notes: string[] }) => () => ({ search: async () => a })
  it('names the site that answered as the source', async () => {
    const engine = new BrowserSearchEngine(answer({ site: 'bing', results: [{ title: 'T', url: 'https://x.example/', snippet: 's' }], notes: ['DuckDuckGo asked for a human check'] }), () => null)
    expect(await engine.search('q')).toEqual([{ title: 'T', url: 'https://x.example/', snippet: 's', source: 'bing' }])
  })
  it('empty pages everywhere are "no results"; a human check is "could not search"', async () => {
    const empty = new BrowserSearchEngine(answer({ site: null, results: [], notes: ['DuckDuckGo showed no results', 'Bing showed no results'] }), () => null)
    expect(await empty.search('q')).toEqual([])
    const blocked = new BrowserSearchEngine(answer({ site: null, results: [], notes: ['DuckDuckGo asked for a human check', 'Bing showed no results'] }), () => null)
    await expect(blocked.search('q')).rejects.toMatchObject({ name: 'SearchUnavailable', reason: 'DuckDuckGo asked for a human check; Bing showed no results', quiet: false })
  })
  it('with no browser on this PC it is quietly unavailable and starts nothing', async () => {
    let started = 0
    const engine = new BrowserSearchEngine(() => { started++; throw new Error('must not start') }, () => 'neither Edge nor Chrome is installed')
    const err = await engine.search('q').catch(e => e)
    expect(err).toBeInstanceOf(SearchUnavailable)
    expect(err.quiet).toBe(true)
    expect(await engine.healthCheck()).toBe(false)
    expect(started).toBe(0)
  })
})

describe('which browser, and how it is started', () => {
  const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  const env = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }
  it('finds the installed Edge on Windows, Chrome when there is no Edge, and looks nowhere else by itself', () => {
    expect(findBrowser(env, 'win32', p => p === edge)).toEqual({ path: edge })
    expect(findBrowser(env, 'win32', p => p.endsWith('chrome.exe') && p.includes('AppData'))).toEqual({ path: 'C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe' })
    expect('none' in findBrowser(env, 'win32', () => false)).toBe(true)
    expect('none' in findBrowser(env, 'linux', () => true)).toBe(true)
  })
  it('LOCALCODE_WEB_BROWSER switches it off or names the program', () => {
    expect(findBrowser({ ...env, LOCALCODE_WEB_BROWSER: 'off' }, 'win32', () => true)).toEqual({ none: 'the browser is switched off (LOCALCODE_WEB_BROWSER=off)' })
    expect(findBrowser({ LOCALCODE_WEB_BROWSER: '/usr/bin/chromium' }, 'linux', p => p === '/usr/bin/chromium')).toEqual({ path: '/usr/bin/chromium' })
    expect('none' in findBrowser({ LOCALCODE_WEB_BROWSER: '/nowhere' }, 'linux', () => false)).toBe(true)
  })
  it('an unattended run has no browser, whatever is installed', () => {
    expect(webBrowserUnavailable(true, { path: edge })).toBe('the browser is not used in an unattended run')
    expect(webBrowserUnavailable(false, { path: edge })).toBeNull()
    expect(webBrowserUnavailable(false, { none: 'neither Edge nor Chrome is installed' })).toBe('neither Edge nor Chrome is installed')
  })
  it('the command line sends every request through the guard, loopback included, and hides nothing about the browser', () => {
    const args = launchArgs('C:\\home\\web-browser', 45678)
    expect(args).toContain('--proxy-server=http://127.0.0.1:45678')
    expect(args).toContain('--proxy-bypass-list=<-loopback>')
    expect(args).toContain('--user-data-dir=C:\\home\\web-browser')
    expect(args).toContain('--remote-debugging-port=0')
    expect(args.some(a => /^--headless/.test(a))).toBe(false)
    expect(args.some(a => /^--user-agent/.test(a))).toBe(false)
    expect(args.some(a => /no-sandbox|disable-web-security|ignore-certificate/.test(a))).toBe(false)
  })
})

describe('result links', () => {
  it('unwraps the search sites\' own redirect links and drops advertisements', () => {
    expect(unwrapRedirect('//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&amp;rut=abc')).toBe('https://example.com/a?b=1')
    expect(unwrapRedirect('https://duckduckgo.com/y.js?ad_domain=chicagotribune.com&amp;ad_provider=bingv7a')).toBeNull()
    expect(unwrapRedirect(`https://www.bing.com/ck/a?!&&p=x&u=a1${Buffer.from('https://example.com/page').toString('base64url')}&ntb=1`)).toBe('https://example.com/page')
    expect(unwrapRedirect('https://www.bing.com/aclk?ld=x')).toBeNull()
    expect(unwrapRedirect('javascript:void(0)')).toBeNull()
    expect(unwrapRedirect('https://example.com/plain')).toBe('https://example.com/plain')
  })
  it('keeps real results once each, outside the search site, up to the number asked for', () => {
    const raw = [
      { title: 'DuckDuckGo settings', url: 'https://duckduckgo.com/settings', snippet: '' },
      { title: ' A  page ', url: 'https://example.com/a/', snippet: 'A page with words about it' },
      { title: 'Same page again', url: 'https://example.com/a#part', snippet: '' },
      { title: '', url: 'https://example.com/untitled', snippet: '' },
      { title: 'B', url: 'https://example.org/b', snippet: 'second' },
      { title: 'C', url: 'https://example.net/c', snippet: 'third' },
      'not an object', null,
    ]
    expect(cleanResults(raw, SEARCH_SITES[0].own, 2)).toEqual([
      { title: 'A page', url: 'https://example.com/a/', snippet: 'with words about it' },
      { title: 'B', url: 'https://example.org/b', snippet: 'second' },
    ])
    expect(cleanResults('nonsense', SEARCH_SITES[0].own, 5)).toEqual([])
  })
})

describe('the control connection', () => {
  it('matches answers to commands, passes events on, and fails what is pending when the browser goes', async () => {
    const fake = await fakeBrowser({})
    const cdp = await CdpConnection.connect(fake.wsUrl)
    expect(await cdp.send('Target.attachToTarget', { targetId: 'T1' })).toEqual({ sessionId: 'S1' })
    const event = cdp.waitFor('Page.loadEventFired', 'S1', 2000)
    await cdp.send('Page.navigate', { url: 'https://example.com/' }, 'S1')
    expect((await event)?.method).toBe('Page.loadEventFired')
    expect(await cdp.waitFor('Never.happens', 'S1', 20)).toBeNull()
    fake.dropConnection()
    await cdp.closed
    expect(cdp.isOpen).toBe(false)
    await expect(cdp.send('Page.enable')).rejects.toThrow(/closed/)
  })
  it('says so when nothing answers on the control port', async () => {
    await expect(CdpConnection.connect('ws://127.0.0.1:1/devtools/browser/x', 2000)).rejects.toThrow()
  })
})
