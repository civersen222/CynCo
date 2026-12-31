/**
 * The dashboard's page with invented data, for working on how it looks: no engine, no model, nothing of anybody's.
 *
 *   bun --no-install scripts/dashboard-preview.ts [--port 0]
 *
 * prints `preview: http://127.0.0.1:<port>/` and serves until its process ends (Ctrl+C).
 *
 *   /?as=phone|desk&scene=<name>[&screen=<name>][&open=menu|about|plus]
 *       the page as the engine serves it (`assemblePage`, joined again at each load, so a change to a part shows on
 *       reload). `as` is who asks: a paired phone or this PC. `scene` is what the engine is doing (`PREVIEW_SCENES`).
 *       `screen` opens that screen once the page has connected, as a press on its row in the menu would; `open` then
 *       presses the menu button, or the top bar's right-hand one (what explains the screen; on the chat, its bar), or the message box's plus.
 *   /frame?w=384&h=749&src=<the address above, encoded>[&wait=3000]
 *       that page in a frame of exactly that size, for a picture: a headless browser window is never under about
 *       500 px wide. A headless browser takes its picture once a page has loaded, which is before a scene has played:
 *       `wait` keeps this one loading for so many milliseconds. Its title counts the errors of the page inside it.
 *
 * Every error the page throws or logs is printed here too, as `preview: page error: ...`.
 *
 * It stands in for `DashboardServer` and is not it: it answers on 127.0.0.1 only, checks no token, reads no setting and
 * no file outside the repository, and takes every write without changing anything (`dashboard-preview-data.ts`). What a
 * page is sent over the socket, and in which order, is what `DashboardServer` sends (its socket's `open`, `broadcast`),
 * through the engine's own `ReplayBuffer`.
 */
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { EngineEvent } from '../engine/bridge/protocol.js'
import { appIconPng, isAppIconSize, webManifest } from '../engine/dashboard/installable.js'
import { assemblePage } from '../engine/dashboard/page.js'
import { ReplayBuffer, parseCursor, type ReplayCursor } from '../engine/dashboard/replay.js'
import {
  BRAIN_FRAMES, BRAIN_TIER, FIRST_CHAT, NO_TURN, PREVIEW_SCENES, answerPreview, factsAfter, openedBy, replyTo,
  type BoundChat, type BrainFrame, type SceneName, type TurnFacts,
} from './dashboard-preview-data.js'

const PAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'engine', 'dashboard', 'page')
/** The ports CynCo's own services listen on: a preview there would be taken for one of them. */
const NOT_THESE = [9160, 9161, 9163, 9165, 8081]
/** Between two frames of a scene: quick enough for a picture, slow enough to see it move. */
const FRAME_MS = 40
/** The longest `wait` of a frame: under the ten idle seconds Bun gives a request. */
const WAIT_MAX_MS = 8000
/** How many loaded pages are remembered; the oldest is forgotten first. */
const PAGES_KEPT = 50

type Who = 'phone' | 'desk'
type Socket = { send: (json: string) => void; close: (code?: number, reason?: string) => void; data: SocketData }
type SocketData = { page: Page; cursor: ReplayCursor | null }

const whoOf = (q: URLSearchParams): Who => (q.get('as') === 'phone' ? 'phone' : 'desk')
const sceneOf = (q: URLSearchParams): SceneName | null => {
  const name = q.get('scene') || 'idle'
  return Object.hasOwn(PREVIEW_SCENES, name) ? (name as SceneName) : null
}

/** The invented engine behind one loaded page: its turn, the chat it holds, and the numbered frames of a reconnect. */
class Page {
  facts: TurnFacts = NO_TURN
  project: BoundChat | null = FIRST_CHAT
  gone = false
  private readonly replay = new ReplayBuffer()
  private readonly sockets = new Set<Socket>()
  private queue: (EngineEvent | BrainFrame)[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private begun = false

  constructor(readonly scene: SceneName) {
    this.facts = { ...NO_TURN, processing: true }
    if (PREVIEW_SCENES[scene].coding) this.project = null
  }

  /** What `DashboardServer` sends a socket that opens, in its order; then, the first time, the scene. */
  open(ws: Socket): void {
    this.sockets.add(ws)
    ws.send(JSON.stringify(BRAIN_TIER))
    const missed = this.replay.since(ws.data.cursor)
    for (const json of missed.frames) ws.send(json)
    ws.send(this.state('connect', { replayed: missed.frames.length, resumed: missed.known && !missed.gap, gap: missed.gap }))
    if (this.project) ws.send(JSON.stringify({ type: 'project.opened', ...this.project }))
    if (this.begun) return
    this.begun = true
    // The brain's trace runs beside the turn, as it does in the engine.
    const frames: (EngineEvent | BrainFrame)[] = [...PREVIEW_SCENES[this.scene].frames]
    BRAIN_FRAMES.forEach((f, i) => frames.splice(Math.min(3 + i * 2, frames.length - 1), 0, f))
    this.play(frames)
  }

  close(ws: Socket): void { this.sockets.delete(ws) }

  /** A frame the page sent. */
  take(command: { type?: unknown; approved?: unknown; slug?: unknown; chat?: unknown }): void {
    if (command.type === 'project.open') {
      const opened = openedBy(command)
      if (opened.type === 'project.opened') {
        // The turn of the conversation that is left is stopped, and says so, before the other one opens (`startProjectSession`).
        this.queue = []
        if (this.facts.processing) for (const e of replyTo({ type: 'abort' }, PREVIEW_SCENES[this.scene])) this.broadcast(e)
        this.facts = NO_TURN
        this.project = opened.slug === null ? null : { slug: opened.slug, chat: opened.chat, title: opened.title }
      }
      this.broadcast(opened)
      return
    }
    const reply = replyTo(command, PREVIEW_SCENES[this.scene])
    if (reply.length === 0) return
    if (command.type === 'abort') { if (!this.facts.processing) return; this.queue = [] }
    this.facts = { ...this.facts, processing: true }
    this.play(reply)
  }

  /** The preview is ending: nothing more is played. */
  end(): void { if (this.timer) clearTimeout(this.timer); this.timer = null; this.queue = [] }

  private play(frames: (EngineEvent | BrainFrame)[]): void {
    this.queue.push(...frames)
    if (this.timer) return
    const next = (): void => {
      const frame = this.queue.shift()
      if (frame) this.broadcast(frame)
      this.timer = this.queue.length > 0 ? setTimeout(next, FRAME_MS) : null
      if (!this.timer && PREVIEW_SCENES[this.scene].losesSocket) this.lose()
    }
    this.timer = setTimeout(next, FRAME_MS)
  }

  private lose(): void {
    this.gone = true
    for (const ws of this.sockets) ws.close()
  }

  private state(reason: 'connect' | 'reset', r: { replayed: number; resumed: boolean; gap: boolean }): string {
    return JSON.stringify({ type: 'replay.state', reason, ...this.replay.state(), ...r })
  }

  private broadcast(frame: EngineEvent | BrainFrame): void {
    if (frame.type === 'project.opened') {
      this.replay.reset()
      this.toAll(this.state('reset', { replayed: 0, resumed: false, gap: false }))
    }
    if (!frame.type.startsWith('brain.')) this.facts = factsAfter(this.facts, frame as EngineEvent)
    this.toAll(this.replay.record(frame as Record<string, unknown>) ?? JSON.stringify(frame))
  }

  private toAll(json: string): void { for (const ws of this.sockets) ws.send(json) }
}

/**
 * Put before every script of the page, where `DashboardServer.serveIndex` puts the token. Beside the three values it
 * tells the preview which loaded page is asking (the page itself has no word for that), prints the page's errors, and
 * opens `screen`.
 */
function prelude(as: Who, page: string, scene: SceneName, screen: string | null, open: string | null): string {
  return `<script>
window.__CYNCO_TOKEN = 'preview';
window.__CYNCO_REMOTE = ${as === 'phone'};
window.__CYNCO_WAKE_URL = null;
(function () {
  var mine = 'page=${page}&as=${as}&scene=${scene}';
  var screen = ${JSON.stringify(screen)}, press = ${JSON.stringify(open === 'menu' ? 'menuBtn' : open === 'about' ? 'topAction' : open === 'plus' ? 'plusBtn' : null)};
  var rawFetch = window.fetch, RawSocket = window.WebSocket, rawError = console.error;
  function tagged(url) { return url + (url.indexOf('?') < 0 ? '?' : '&') + mine; }
  function tell(what) {
    rawFetch('/preview/error', { method: 'POST', body: String(what).slice(0, 2000) }).catch(function (e) { console.log('[preview] ' + e.message); });
    if (parent !== window) parent.postMessage({ previewError: String(what).slice(0, 300) }, location.origin);
  }
  window.fetch = function (input, init) { return rawFetch(typeof input === 'string' && input.charAt(0) === '/' ? tagged(input) : input, init); };
  window.WebSocket = class extends RawSocket {
    constructor(url, protocols) {
      super(tagged(url), protocols);
      this.addEventListener('message', function (e) {
        if (!(screen || press) || String(e.data).indexOf('"replay.state"') < 0) return;
        var name = screen, button = press; screen = press = null;
        setTimeout(function () { if (name) switchTab(name); if (button) document.getElementById(button).click(); }, 250);
      });
    }
  };
  window.addEventListener('error', function (e) { tell(e.message + ' at line ' + e.lineno); });
  window.addEventListener('unhandledrejection', function (e) { tell('unhandled rejection: ' + (e.reason && e.reason.message || e.reason)); });
  console.error = function () { tell(Array.prototype.join.call(arguments, ' ')); rawError.apply(console, arguments); };
})();
</script>`
}

/**
 * An address of this preview, and nothing a browser reads as another host's: it drops a tab and a line break and reads a
 * backslash as a slash, so `/<tab>/host` is `//host`.
 */
const ownAddress = (src: string): boolean => /^\/(?!\/)[^\\\p{Cc}]*$/u.test(src) && new URL(src, 'http://preview.invalid').origin === 'http://preview.invalid'

/** One page of the preview in a frame of an exact size; its title says how many errors the page inside had. */
function framed(src: string, w: number, h: number, wait: number): string {
  const quoted = src.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>preview: no error</title><script>
var errors = [];
addEventListener('message', function (e) {
  if (e.origin !== location.origin || !e.data || !e.data.previewError) return;
  errors.push(e.data.previewError);
  document.title = 'preview: ' + errors.length + (errors.length === 1 ? ' error: ' : ' errors: ') + errors.join(' | ');
});
</script></head><body style="margin:0;background:#000;overflow:hidden"><iframe src="${quoted}" style="position:absolute;left:0;top:0;width:${w}px;height:${h}px;border:0"></iframe>${wait > 0 ? `<img src="/preview/wait?ms=${wait}" alt="" style="display:none">` : ''}</body></html>`
}

const html = (body: string, status = 200): Response => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
const plain = (body: string, status: number): Response => new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })

/** Serve the preview on `port` of 127.0.0.1 (0: the system picks). */
export function startPreview(port: number, log: (line: string) => void = () => {}): { readonly port: number; stop: () => void } {
  if (NOT_THESE.includes(port)) throw new Error(`port ${port} is one CynCo's own services use: give the preview another, or none`)
  const pages = new Map<string, Page>()
  let count = 0

  /** The loaded page a request names; made on first sight, so an address asked by hand works too. */
  const pageOf = (q: URLSearchParams, scene: SceneName): Page => {
    const id = q.get('page') ?? 'by-hand'
    let page = pages.get(id)
    if (!page) {
      page = new Page(scene)
      pages.set(id, page)
      for (const [old, p] of pages) { if (pages.size <= PAGES_KEPT) break; p.end(); pages.delete(old) }
    }
    return page
  }

  const server = Bun.serve<SocketData>({
    port,
    hostname: '127.0.0.1',
    async fetch(req, srv) {
      const url = new URL(req.url)
      const q = url.searchParams
      const scene = sceneOf(q)
      if (scene === null) return plain(`no such scene. The scenes: ${Object.entries(PREVIEW_SCENES).map(([name, s]) => `${name} (${s.about})`).join('; ')}`, 400)

      if (url.pathname === '/ws') {
        const page = pageOf(q, scene)
        // The engine that went away does not come back: the page goes on trying, as it does against a stopped one.
        if (page.gone) return plain('the engine of this scene is gone', 503)
        return srv.upgrade(req, { data: { page, cursor: parseCursor(q) } }) ? undefined : plain('WebSocket upgrade failed', 400)
      }
      if (req.method === 'GET' && url.pathname === '/') {
        const screen = q.get('screen')
        if (screen !== null && !/^[a-z]{1,20}$/.test(screen)) return plain('a screen is named by its tab, in small letters', 400)
        const { html: page, unnamed } = assemblePage(PAGE_DIR)
        if (unnamed.length > 0) log(`preview: in the page folder and served to nobody: ${unnamed.join(', ')}`)
        return html(page.replace('<head>', () => '<head>' + prelude(whoOf(q), `p${++count}`, scene, screen, q.get('open'))))
      }
      if (req.method === 'GET' && url.pathname === '/frame') {
        const src = q.get('src') ?? '', w = Number(q.get('w')), h = Number(q.get('h')), wait = Number(q.get('wait') ?? 0)
        if (!ownAddress(src)) return plain('src is an address of this preview, from its first slash, encoded', 400)
        if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > 8000 || h > 8000) return plain('w and h are the size in pixels', 400)
        if (!Number.isInteger(wait) || wait < 0 || wait > WAIT_MAX_MS) return plain(`wait is milliseconds, ${WAIT_MAX_MS} at most`, 400)
        return html(framed(src, w, h, wait))
      }
      if (req.method === 'GET' && url.pathname === '/preview/wait') {
        await new Promise(resolve => setTimeout(resolve, Math.min(WAIT_MAX_MS, Number(q.get('ms')) || 0)))
        return new Response(null, { status: 204 })
      }
      // Asked by a browser for the frame, which names no icon.
      if (req.method === 'GET' && url.pathname === '/favicon.ico') return new Response(null, { status: 204 })
      if (req.method === 'POST' && url.pathname === '/preview/error') {
        // It goes to a terminal: one line, and no character a terminal obeys.
        log(`preview: page error: ${(await req.text()).slice(0, 2000).replace(/\p{Cc}+/gu, ' ')}`)
        return new Response(null, { status: 204 })
      }
      if (req.method === 'GET' && url.pathname === '/manifest.webmanifest') return new Response(JSON.stringify(webManifest()), { headers: { 'Content-Type': 'application/manifest+json' } })
      const icon = Number(/^\/icon-(\d{2,4})\.png$/.exec(url.pathname)?.[1])
      if (req.method === 'GET' && isAppIconSize(icon)) return new Response(new Uint8Array(appIconPng(icon)), { headers: { 'Content-Type': 'image/png' } })

      let body: unknown = {}
      if (req.method !== 'GET') {
        const type = req.headers.get('content-type') ?? ''
        // An upload is named by its file; the bytes are not read further.
        if (type.startsWith('multipart/form-data')) { const f = (await req.formData()).get('file'); body = { name: f instanceof File ? f.name : '' } }
        else try { body = await req.json() } catch (e) { log(`preview: ${req.method} ${url.pathname} came with no JSON (${e instanceof Error ? e.message : String(e)})`) }
      }
      // Only a request that names its page speaks for one; any other is answered by an engine at rest.
      const page = pages.get(q.get('page') ?? '')
      const a = answerPreview({
        method: req.method, path: url.pathname, query: q, body, as: whoOf(q), now: new Date(),
        facts: page?.facts ?? NO_TURN, project: page ? page.project : FIRST_CHAT,
      })
      if (a.status === 404) log(`preview: no answer for ${req.method} ${url.pathname}`)
      if (a.bytes) return new Response(new Uint8Array(a.bytes), { status: a.status, headers: { 'Content-Type': a.type ?? 'application/octet-stream', 'Cache-Control': 'no-store' } })
      return new Response(JSON.stringify(a.body), { status: a.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
    },
    websocket: {
      open(ws) { ws.data.page.open(ws as unknown as Socket) },
      message(ws, message) {
        let command: unknown
        try { command = JSON.parse(String(message)) } catch (e) { log(`preview: a frame that is not JSON (${e instanceof Error ? e.message : String(e)})`); return }
        if (command && typeof command === 'object') ws.data.page.take(command)
      },
      close(ws) { ws.data.page.close(ws as unknown as Socket) },
    },
  })
  return {
    get port() { return server.port ?? 0 },
    stop() { for (const p of pages.values()) p.end(); server.stop(true) },
  }
}

if ((import.meta as { main?: boolean }).main) {
  const args = process.argv.slice(2)
  const at = args.indexOf('--port')
  const port = at < 0 ? 0 : Number(args[at + 1])
  if (args.length !== (at < 0 ? 0 : 2) || !Number.isInteger(port) || port < 0 || port > 65_535) {
    console.error('usage: bun --no-install scripts/dashboard-preview.ts [--port 0]')
    process.exit(2)
  }
  const preview = startPreview(port, line => console.log(line))
  console.log(`preview: http://127.0.0.1:${preview.port}/`)
  console.log(`preview: process ${process.pid}; scenes: ${Object.keys(PREVIEW_SCENES).join(', ')}`)
}
