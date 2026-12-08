/**
 * CynCo's own browser window: the installed Edge (or Chrome) with a profile of its own, steered over the DevTools
 * protocol, used for two things only: asking a search site a question, and reading a page.
 *
 * Why it exists (2026-12-08): DuckDuckGo answers a program's third search in a row with a "prove you are human"
 * page, and 115 of 178 searches in past sessions came back empty or with unrelated Wikipedia pages. Measured the
 * same day from the same address: the request the engine sends was challenged, Edge without a window was
 * challenged (DuckDuckGo, Google) or served junk (Bing), and an ordinary Edge window got ten results from
 * DuckDuckGo and from Bing on every query. So the window is an ordinary one, placed off screen, with the browser's
 * own user agent: nothing about it is disguised. A page that asks for a human check is reported as such and never
 * answered.
 *
 * What holds it: every request goes through the web guard (`guardProxy.ts`), so no page can send it to this PC,
 * the home network or the tailnet; downloads are denied; an address the model names is checked (`validateUrl`)
 * before it is opened; one page at a time; the process is owned from its start (`ownProcessTree`) and closed after
 * five idle minutes. It is not used in an unattended run (`runContainment`): the run's box does not cover a
 * browser, and WebFetch's plain fetch serves there.
 *
 * Switch: `LOCALCODE_WEB_BROWSER` = `off`, or the path of a Chromium browser; unset means the installed Edge or
 * Chrome on Windows and none elsewhere.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { cyncoHome } from '../../paths.js'
import { runContainment } from '../../containment.js'
import { ownProcessTree } from '../../processTree.js'
import { validateUrl } from '../../tools/impl/webFetch.js'
import { pageToText, looksLikeHumanCheck } from '../pageText.js'
import { CdpConnection } from './cdp.js'
import { startGuardProxy, type GuardProxy } from './guardProxy.js'
import { cleanResults, EXTRACT_RESULTS_JS, READ_PAGE_JS, SEARCH_SITES, type RawResult } from './searchPage.js'

export type BrowserChoice = { path: string } | { none: string }

/** Which browser program this engine may start, or why none. */
export function findBrowser(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): BrowserChoice {
  const set = (env.LOCALCODE_WEB_BROWSER ?? '').trim()
  if (set.toLowerCase() === 'off') return { none: 'the browser is switched off (LOCALCODE_WEB_BROWSER=off)' }
  if (set) return exists(set) ? { path: set } : { none: `LOCALCODE_WEB_BROWSER names ${set}, which does not exist` }
  if (platform !== 'win32') return { none: 'no browser is looked for on this system (name one in LOCALCODE_WEB_BROWSER)' }
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter((r): r is string => !!r)
  for (const program of ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe']) {
    for (const root of roots) {
      const path = win32.join(root, program) // Windows paths whatever host asks: the host's own join put a `/` in on Linux
      if (exists(path)) return { path }
    }
  }
  return { none: 'neither Edge nor Chrome is installed' }
}

/** Why this engine has no browser to use, or null when it has one. */
export function webBrowserUnavailable(
  contained: boolean = runContainment() !== null,
  choice: BrowserChoice = findBrowser(),
): string | null {
  if (contained) return 'the browser is not used in an unattended run'
  return 'none' in choice ? choice.none : null
}

/**
 * The browser's command line. The proxy lines are the web guard: `<-loopback>` takes away the browser's built-in
 * rule that loopback addresses skip the proxy, so a request for 127.0.0.1 reaches the guard and is refused there.
 * The window is an ordinary one, off screen; the three throttling switches keep a page loading in a window nobody
 * looks at.
 */
export function launchArgs(profileDir: string, proxyPort: number): string[] {
  return [
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    `--proxy-server=http://127.0.0.1:${proxyPort}`,
    '--proxy-bypass-list=<-loopback>',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--mute-audio',
    '--hide-crash-restore-bubble',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--window-position=-32000,-32000',
    '--window-size=1280,900',
    'about:blank',
  ]
}

export type Launched = { wsUrl: string; stop: () => Promise<void> }
export type Launch = (proxyPort: number) => Promise<Launched>

const READY_WAIT_MS = 20_000

/** The control address a browser wrote into its profile folder, or null while it has not. */
function controlAddress(portFile: string): string | null {
  if (!existsSync(portFile)) return null
  const [port, wsPath] = readFileSync(portFile, 'utf8').trim().split('\n')
  return port && wsPath ? `ws://127.0.0.1:${port}${wsPath}` : null
}

/**
 * A browser an earlier engine left running on this profile would swallow the new start: the program hands its
 * command line to the running one and ends, and the running one still points at a web guard that is gone. It is
 * CynCo's own (the profile folder is), so it is asked to close first.
 */
async function closeLeftover(portFile: string, log: (line: string) => void): Promise<void> {
  const address = controlAddress(portFile)
  // Nothing answering there is the usual case: the file is left over, the browser is not.
  const old = address ? await CdpConnection.connect(address, 1500).catch(() => null) : null
  if (old) {
    await Promise.race([old.send('Browser.close').catch(() => {}), new Promise(r => setTimeout(r, 2000))])
    await Promise.race([old.closed, new Promise(r => setTimeout(r, 2000))])
    old.close()
    log('[web-browser] closed a browser an earlier engine left on this profile')
  }
  rmSync(portFile, { force: true })
}

/**
 * Start the browser program and wait for its control port.
 *
 * The process that is started is not the browser: Edge starts the browser as a child of it and ends within a few
 * hundredths of a second with exit code 0 (measured 2026-12-08, Edge 158). So an early exit says nothing, the
 * control port is what is waited for, and the tree is owned at the start so that the Job Object holds the real
 * browser: a kill by the started pid alone left it running.
 */
export function launcherFor(path: string, profileDir: string, log: (line: string) => void): Launch {
  return async (proxyPort) => {
    mkdirSync(profileDir, { recursive: true })
    const portFile = join(profileDir, 'DevToolsActivePort')
    await closeLeftover(portFile, log)
    const child = spawn(path, launchArgs(profileDir, proxyPort), { stdio: 'ignore' })
    const tree = ownProcessTree(child, log)
    let spawnError: Error | null = null
    child.once('error', (err) => { spawnError = err })
    const deadline = Date.now() + READY_WAIT_MS
    for (;;) {
      if (spawnError) { tree.release(); throw new Error(`the browser could not be started (${(spawnError as Error).message})`) }
      const wsUrl = controlAddress(portFile)
      if (wsUrl) return { wsUrl, stop: () => tree.kill() }
      if (Date.now() > deadline) { await tree.kill(); throw new Error('the browser did not become ready in 20 s') }
      await new Promise(r => setTimeout(r, 100))
    }
  }
}

/** A page that asked its visitor to prove they are a person. CynCo does not answer one. */
export class HumanCheckAsked extends Error {
  constructor(readonly where: string) {
    super(`${where} asked for a human check, which CynCo does not answer`)
    this.name = 'HumanCheckAsked'
  }
}

export type PageRead = { url: string; title: string; text: string }
export type BrowserSearch = { site: string | null; results: RawResult[]; notes: string[] }

export type WebBrowserDeps = {
  launch: Launch
  startProxy?: () => Promise<GuardProxy>
  log?: (line: string) => void
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  idleMs?: number
}

const LOAD_WAIT_MS = 20_000
const SETTLE_MS = 1200
const RESULTS_WAIT_MS = 8000
const RESULTS_POLL_MS = 400
export const IDLE_STOP_MS = 5 * 60_000

type Live = { cdp: CdpConnection; sessionId: string; launched: Launched; proxy: GuardProxy }

export class WebBrowser {
  private live: Live | null = null
  private starting: Promise<Live> | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private readonly log: (line: string) => void
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number

  constructor(private readonly deps: WebBrowserDeps) {
    this.log = deps.log ?? (() => {})
    this.sleep = deps.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
    this.now = deps.now ?? Date.now
  }

  get running(): boolean { return this.live !== null }

  /** One page at a time: the browser has one tab, and two callers must not steer it at once. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.then(() => undefined, () => undefined)
    return run
  }

  private async ensure(): Promise<Live> {
    if (this.live && this.live.cdp.isOpen) return this.live
    if (this.starting) return this.starting
    this.starting = this.start().finally(() => { this.starting = null })
    return this.starting
  }

  private async start(): Promise<Live> {
    const proxy = await (this.deps.startProxy ?? (() => startGuardProxy({ log: this.log })))()
    let launched: Launched | null = null
    let cdp: CdpConnection | null = null
    try {
      launched = await this.deps.launch(proxy.port)
      cdp = await CdpConnection.connect(launched.wsUrl)
      // Before any page is opened: a page can start a download by itself, and nothing here wants a file.
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' })
      const { targetInfos } = await cdp.send('Target.getTargets')
      const page = (Array.isArray(targetInfos) ? targetInfos : []).find((t: { type?: string }) => t.type === 'page')
      const targetId: string = page?.targetId ?? (await cdp.send('Target.createTarget', { url: 'about:blank' })).targetId
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
      await cdp.send('Page.enable', {}, sessionId)
      await cdp.send('Runtime.enable', {}, sessionId)
      const connection = cdp
      connection.on((msg) => {
        // A page's alert or "leave this page?" would hold every later command.
        if (msg.method === 'Page.javascriptDialogOpening' && msg.sessionId === sessionId) {
          connection.send('Page.handleJavaScriptDialog', { accept: false }, sessionId).catch(() => {})
        }
      })
      const live: Live = { cdp, sessionId, launched, proxy }
      this.live = live
      void cdp.closed.then(() => { if (this.live === live) void this.teardown(live, 'the browser went away') })
      this.log('[web-browser] started')
      return live
    } catch (err) {
      cdp?.close()
      if (launched) await launched.stop().catch(() => {})
      await proxy.close().catch(() => {})
      throw err
    }
  }

  private async teardown(live: Live, why: string): Promise<void> {
    if (this.live === live) this.live = null
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null }
    if (live.cdp.isOpen) {
      await Promise.race([live.cdp.send('Browser.close').catch(() => {}), this.sleep(2000)])
      live.cdp.close()
    }
    await live.launched.stop().catch(() => {})
    await live.proxy.close().catch(() => {})
    this.log(`[web-browser] stopped (${why}); the web guard refused ${live.proxy.refusals()} request(s)`)
  }

  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    const live = this.live
    if (!live) return
    this.idleTimer = setTimeout(() => {
      void this.exclusive(async () => { if (this.live === live) await this.teardown(live, 'idle') })
    }, this.deps.idleMs ?? IDLE_STOP_MS)
    // The timer must not keep a process alive that has nothing else to do (the one-task command).
    ;(this.idleTimer as { unref?: () => void }).unref?.()
  }

  /** Stop the browser now. Safe when it is not running. */
  stop(): Promise<void> {
    return this.exclusive(async () => { if (this.live) await this.teardown(this.live, 'stopped') })
  }

  private async open(live: Live, url: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new Error('stopped')
    const check = validateUrl(url)
    if (!check.ok) throw new Error(`URL blocked: ${check.reason ?? 'not a public web address'}`)
    const loaded = live.cdp.waitFor('Page.loadEventFired', live.sessionId, LOAD_WAIT_MS)
    const nav = await live.cdp.send('Page.navigate', { url }, live.sessionId)
    if (nav?.errorText) throw new Error(`the page could not be opened (${nav.errorText})`)
    await loaded
    if (signal?.aborted) throw new Error('stopped')
  }

  private async evaluate(live: Live, expression: string): Promise<any> {
    const r = await live.cdp.send('Runtime.evaluate', { expression, returnByValue: true }, live.sessionId)
    if (r?.exceptionDetails) throw new Error('the page could not be read')
    try { return JSON.parse(String(r?.result?.value ?? 'null')) } catch { return null }
  }

  /** Leave nothing running in the window between two uses (a video, a timer, a socket). */
  private async blank(live: Live): Promise<void> {
    await live.cdp.send('Page.navigate', { url: 'about:blank' }, live.sessionId).catch(() => {})
  }

  /** Open a page and give back its readable text. */
  read(url: string, opts: { links?: boolean; signal?: AbortSignal } = {}): Promise<PageRead> {
    return this.exclusive(async () => {
      const live = await this.ensure()
      try {
        await this.open(live, url, opts.signal)
        await this.sleep(SETTLE_MS)
        let page = await this.pageText(live, opts.links)
        if (page.text.length < 200 && !looksLikeHumanCheck(page.text)) {
          // A page that draws itself with scripts may not have drawn yet.
          await this.sleep(2500)
          page = await this.pageText(live, opts.links)
        }
        if (page.text.length < 1500 && looksLikeHumanCheck(`${page.title}\n${page.text}`)) throw new HumanCheckAsked(hostOf(page.url || url))
        return page
      } finally {
        await this.blank(live)
        this.touch()
      }
    })
  }

  private async pageText(live: Live, links: boolean | undefined): Promise<PageRead> {
    const raw = (await this.evaluate(live, READ_PAGE_JS)) ?? {}
    const pageUrl = typeof raw.url === 'string' ? raw.url : ''
    const { title, text } = pageToText(typeof raw.html === 'string' ? raw.html : '', { baseUrl: pageUrl || undefined, links })
    return { url: pageUrl, title: title || (typeof raw.title === 'string' ? raw.title : ''), text }
  }

  /** Ask the search sites in order; the first that shows results answers. */
  search(query: string, max: number, signal?: AbortSignal): Promise<BrowserSearch> {
    return this.exclusive(async () => {
      const live = await this.ensure()
      const notes: string[] = []
      try {
        for (const site of SEARCH_SITES) {
          try {
            await this.open(live, site.url(query), signal)
            const deadline = this.now() + RESULTS_WAIT_MS
            for (;;) {
              const page = (await this.evaluate(live, EXTRACT_RESULTS_JS)) ?? {}
              const results = cleanResults(page.results, site.own, max)
              if (results.length > 0) return { site: site.name, results, notes }
              if (looksLikeHumanCheck(`${page.title ?? ''}\n${page.text ?? ''}`)) { notes.push(`${site.label} asked for a human check`); break }
              if (this.now() >= deadline) { notes.push(`${site.label} showed no results`); break }
              if (signal?.aborted) throw new Error('stopped')
              await this.sleep(RESULTS_POLL_MS)
            }
          } catch (err) {
            if (signal?.aborted) throw err
            notes.push(`${site.label}: ${err instanceof Error ? err.message : String(err)}`)
            if (!live.cdp.isOpen) break
          }
        }
        return { site: null, results: [], notes }
      } finally {
        await this.blank(live)
        this.touch()
      }
    })
  }
}

function hostOf(url: string): string {
  try { return new URL(url).hostname } catch { return 'the site' }
}

let shared: WebBrowser | null = null

/** The engine's one browser. Ask `webBrowserUnavailable()` first: this throws when there is none to start. */
export function webBrowser(): WebBrowser {
  if (shared) return shared
  const choice = findBrowser()
  if ('none' in choice) throw new Error(choice.none)
  const log = (line: string): void => console.log(line)
  shared = new WebBrowser({ launch: launcherFor(choice.path, join(cyncoHome(), 'web-browser'), log), log })
  return shared
}

/** Stop the engine's browser if it runs (engine shutdown). */
export async function stopWebBrowser(): Promise<void> {
  if (shared) await shared.stop()
}
