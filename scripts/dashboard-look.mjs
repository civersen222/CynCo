/**
 * The look check: opens the dashboard's page in a real browser at a phone's sizes and at the desk's, and measures it.
 * Run by hand by whoever changes how the page looks; the suite and CI do not run it.
 *
 *   bun --no-install scripts/dashboard-look.mjs [--pictures <folder>] [--only <part of a case's name>]
 *
 * It starts the preview (`dashboard-preview.ts`, invented data, no engine) in its own process on a port the system
 * picks, and the Edge or Chrome installed on this PC with no window, a profile folder of its own in the system's temp
 * folder and its debugging port, which the system picks too. It loads no page but the preview's. The rules, the cases
 * and what is printed are in `dashboard-look-rules.mjs`, which the suite tests; here is what needs a browser.
 *
 * The browser is owned from its start (`ownProcessTree`: a Job Object), so it ends with this process however that ends.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assemblePage, partAt } from '../engine/dashboard/page.ts'
import { ownProcessTree } from '../engine/processTree.ts'
import { LIVE_PORTS, PRESS_EXCEPTIONS, casesFor, conversationShare, exceptedIn, judgeCase, lineOfPage, picturesRefusal, portRefused, shareTable } from './dashboard-look-rules.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PAGE_DIR = join(ROOT, 'engine', 'dashboard', 'page')

const HELP = `usage: bun --no-install scripts/dashboard-look.mjs [--pictures <folder>] [--only <part of a case's name>]

Opens the dashboard's page with invented data in the Edge or Chrome of this PC (no window) as a phone at 360x702,
384x749, 390x760 and 430x838, as a phone with its keyboard open at 384x420, and as the desk at 1280x800: the chat in
its states, every screen, reached by a press on its row in the menu, and a card that comes while the menu, a sheet or the
right-hand bar is open over the chat. It fails when
  1. the page throws or logs an error, or a scene does not play to its end;
  2. the page is wider than its window, or something pressable leaves it, or is cut off, at a side;
  3. in a chat with no card the conversation has under 80% of the height at 360x702, 390x760 or 430x838, or something
     stands there beside the top bar, the conversation and the message box;
  4. a button of a waiting card is not fully on the screen or something covers it, or the top bar or the message box of a phone's chat is not fully on the screen;
  5. on a wide window the page is taller than the window, a screen has no row in the menu or its row does not show it,
     or the desk's chat has no right-hand bar;
  6. under 900 px wide, or on a phone's page of any width, something pressable is under 44 px high (excepted: ${PRESS_EXCEPTIONS.map(e => `${e.what}, because ${e.why}`).join('; ')});
  7. the last control of Config cannot be pressed, because the bar at the foot of the screen lies over it.

  --pictures <folder>  one picture a case, <case>.png, over one of that name; not inside the repository
  --only <text>        only the cases with this in their name

exit code: 0 passed; 1 a breach; 2 it could not run (no browser, the browser or the preview did not start, a wrong
argument, stopped), and it says which.

What it does not cover:
  - The owner's phone: its browser, its real keyboard, its edges, touch. This is this PC's browser at a phone's size. A
    phone's browser may keep a text field at a width of its own where this one shrinks it, which is what cut off Stop on
    2026-12-30: guards/dashboardLayoutRules.test.ts holds that rule. Only a look at the phone itself covers the rest.
  - Real data in shapes the preview's invented data does not have.
  - What a desk-only button does: the preview draws it, and it does nothing there.
  - What opens over a screen (the menu's own rows, the sheets), the tabs inside a screen, and the list of
    projects (with a project's chat open, the row of Projects shows that project's page).
  - Whether it looks good: --pictures is for that.`

/** It could not run: said, and exit 2. */
class CannotRun extends Error {}
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ── The browser ──

function findBrowser() {
  const places = []
  for (const [vendor, exe] of [['Microsoft\\Edge', 'msedge.exe'], ['Google\\Chrome', 'chrome.exe']]) {
    for (const root of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
      if (root) places.push(join(root, vendor, 'Application', exe))
    }
  }
  const found = places.find(p => existsSync(p))
  if (!found) throw new CannotRun(`no browser found. Looked for: ${places.join(', ') || 'Edge and Chrome under Program Files, and this PC names no such folder'}`)
  return found
}

/** What the check started and has to end. Filled as things start, so an end at any moment ends what there is. */
const started = { preview: null, tree: null, browser: null, profile: null, cdp: null }

async function startBrowser() {
  const exe = findBrowser()
  const profile = started.profile = mkdtempSync(join(tmpdir(), 'cynco-look-'))
  const child = started.browser = spawn(exe, [
    '--headless=new', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--mute-audio',
    // Nothing of the browser's own goes out, and no name but this PC's address leads anywhere.
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps', '--disable-extensions', '--no-pings',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    // Several pages are measured at once, and each must run as if it were in front.
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true })
  started.tree = ownProcessTree(child, line => console.error(line))
  let failed = null
  child.once('error', e => { failed = e.message })
  // The browser writes the port it was given, and the address of its door, into its profile.
  const file = join(profile, 'DevToolsActivePort')
  for (const until = Date.now() + 20_000; ;) {
    if (failed || child.exitCode !== null) throw new CannotRun(`the browser did not start (${failed ?? `it ended with code ${child.exitCode}`}): ${exe}`)
    const [port, path] = existsSync(file) ? readFileSync(file, 'utf-8').split('\n') : []
    if (port && path) {
      if (portRefused(Number(port))) throw new CannotRun(`the browser's debugging port is ${port}, which this check does not talk to`)
      return connect(`ws://127.0.0.1:${port}${path.trim()}`)
    }
    if (Date.now() > until) throw new CannotRun(`the browser did not start: no debugging port after 20 s: ${exe}`)
    await sleep(50)
  }
}

/** The DevTools protocol over one socket: `send` for the browser, `session` for one page of it. */
function connect(url) {
  const ws = new WebSocket(url)
  const waiting = new Map(), hearing = new Map()
  let next = 0, over = null
  const end = why => {
    over = over ?? why
    for (const w of waiting.values()) w.reject(new CannotRun(over))
    waiting.clear()
  }
  ws.onmessage = e => {
    const m = JSON.parse(String(e.data))
    if (m.id === undefined) { hearing.get(m.sessionId)?.(m.method, m.params); return }
    const w = waiting.get(m.id)
    waiting.delete(m.id)
    if (m.error) w?.reject(new CannotRun(`the browser refused ${w.method}: ${m.error.message}`))
    else w?.resolve(m.result)
  }
  ws.onclose = () => end('the browser went away')
  const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
    if (over) { reject(new CannotRun(over)); return }
    const id = ++next
    const timer = setTimeout(() => { waiting.delete(id); reject(new CannotRun(`the browser did not answer ${method} in 30 s`)) }, 30_000)
    waiting.set(id, { method, resolve: r => { clearTimeout(timer); resolve(r) }, reject: e => { clearTimeout(timer); reject(e) } })
    ws.send(JSON.stringify({ id, method, params, sessionId }))
  })
  const cdp = {
    send,
    session: (sessionId, hear) => { hearing.set(sessionId, hear); return (method, params) => send(method, params, sessionId) },
    forget: sessionId => { hearing.delete(sessionId) },
  }
  return new Promise((resolve, reject) => {
    ws.onopen = () => resolve(cdp)
    ws.onerror = () => { end('the browser\'s debugging port does not answer'); reject(new CannotRun(over)) }
  })
}

// ── One case ──

/** Runs before the page's own script: a socket to anything but the preview is not opened (the list of blocked addresses holds requests, not sockets). */
function ownSocketsOnly() {
  const Raw = window.WebSocket
  window.WebSocket = class extends Raw {
    constructor(url, protocols) {
      const { host } = new URL(url, location.href)
      if (host !== location.host) throw new Error(`it opens a socket to ${host}, and a page asks only the engine that served it`)
      super(url, protocols)
    }
  }
}

/** Runs in the page: where to press `selector`, scrolled to; null when it is not drawn. */
function pressPoint(selector) {
  const el = document.querySelector(selector)
  if (!el || !el.checkVisibility({ visibilityProperty: true })) return null
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  const r = el.getBoundingClientRect()
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

/** Runs in the page: until what slides in has arrived and a frame has been drawn. What pulses for ever is not waited for. */
async function atRest() {
  const ends = document.getAnimations().filter(a => a.effect && Number.isFinite(a.effect.getComputedTiming().endTime))
  await Promise.race([Promise.allSettled(ends.map(a => a.finished)), new Promise(r => setTimeout(r, 2000))])
  await document.fonts.ready
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
}

/** Runs in the page: the measurements `judgeCase` judges (`dashboard-look-rules.mjs` says what each is). */
function measurePage(W, H) {
  const $ = s => document.querySelector(s)
  const drawn = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && el.checkVisibility({ visibilityProperty: true }) }
  const nameOf = el => {
    if (el.id) return '#' + el.id
    if (el === document.documentElement) return 'html'
    const words = (el.getAttribute('aria-label') || el.innerText || el.placeholder || '').replace(/\s+/g, ' ').trim()
    const home = el.parentElement && el.parentElement.closest('[id]')
    const more = ['name', 'type', 'data-act'].filter(a => el.hasAttribute(a)).map(a => `[${a}=${el.getAttribute(a)}]`).join('')
    return `${home ? `#${home.id} ` : ''}${el.tagName.toLowerCase()}${[...el.classList].map(c => '.' + c).join('')}${words ? '' : more}${words ? ` "${words.length > 40 ? words.slice(0, 40) + '...' : words}"` : ''}`
  }
  // These hold a whole screen: each scrolls down, and one that can be moved sideways is a page that is too wide.
  const HOLDERS = 'html, body, #app, #main, #side, #side .scroll, .tab-content, .screen-body, .chat-container, #chatScroll, #chatDock, .chat-approval, .sheet'
  const movesSideways = el => /auto|scroll/.test(getComputedStyle(el).overflowX) && !el.matches(HOLDERS) && el.scrollWidth > el.clientWidth + 1

  /** Fully in the window, not scrolled or cut out of what holds it, and nothing over it (its middle and corners). */
  const seen = el => {
    const r = el.getBoundingClientRect()
    if (!drawn(el) || r.left < -0.5 || r.top < -0.5 || r.right > W + 0.5 || r.bottom > H + 0.5) return false
    for (let a = el.parentElement; a; a = a.parentElement) {
      if (getComputedStyle(a).overflowY === 'visible') continue
      const b = a.getBoundingClientRect()
      if (r.left < b.left - 0.5 || r.top < b.top - 0.5 || r.right > b.right + 0.5 || r.bottom > b.bottom + 0.5) return false
    }
    const dx = Math.min(5, r.width / 2), dy = Math.min(5, r.height / 2)
    return [[r.left + r.width / 2, r.top + r.height / 2], [r.left + dx, r.top + dy], [r.right - dx, r.top + dy], [r.left + dx, r.bottom - dy], [r.right - dx, r.bottom - dy]]
      .every(([x, y]) => { const hit = document.elementFromPoint(x, y); return hit && el.contains(hit) })
  }
  const boxOf = el => {
    if (!el || !drawn(el)) return null
    const r = el.getBoundingClientRect()
    return { x: r.x, y: r.y, w: r.width, h: r.height, seen: seen(el) }
  }

  const wide = [], tall = []
  for (const el of document.querySelectorAll(HOLDERS)) { // from the outside in: what one holder reports, those in it do not say again
    const by = el.scrollWidth - (el === document.documentElement ? W : el.clientWidth)
    if (by <= 1 || !drawn(el)) continue
    let far = null, right = -Infinity
    for (const x of el.querySelectorAll('*')) {
      if (!drawn(x)) continue
      let inner = false
      for (let a = x.parentElement; a && a !== el && !inner; a = a.parentElement) inner = getComputedStyle(a).overflowX !== 'visible'
      const r = x.getBoundingClientRect().right
      if (!inner && r > right + 0.5) { far = x; right = r }
    }
    const element = nameOf(far ?? el)
    if (!wide.some(w => w.element === element)) wide.push({ name: nameOf(el), by, element })
  }
  for (const s of ['html', '#app', '#main']) {
    const el = $(s)
    const by = el ? Math.max(el.scrollHeight, el.getBoundingClientRect().height) - (s === 'html' ? H : Math.min(H, el.clientHeight)) : 0
    if (by > 1 && tall.length === 0) tall.push({ name: nameOf(el), by })
  }

  // What is drawn in the chat beside the three things that may be, topmost first; and what does not scroll with the conversation.
  const standing = [], keeps = ['.top', '#chatScroll', '#chatComposer'].map($)
  const visit = el => {
    if (keeps.includes(el) || Number(getComputedStyle(el).opacity) < 0.01) return
    const r = el.getBoundingClientRect()
    if (keeps.some(k => k && el.contains(k)) || r.width === 0 || r.height === 0) { for (const c of el.children) visit(c); return }
    if (drawn(el) && r.right > 0 && r.bottom > 0 && r.left < W && r.top < H) standing.push(nameOf(el))
  }
  const active = $('.tab-content.active')
  if (active && active.id === 'tab-chat') {
    visit(document.body)
    for (const el of keeps[1] ? keeps[1].querySelectorAll('*') : []) {
      if (/sticky|fixed/.test(getComputedStyle(el).position) && [el, ...el.querySelectorAll('*')].some(drawn)) standing.push(nameOf(el))
    }
  }

  const PRESSED = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [onclick], [tabindex="0"], ' +
    ['button', 'link', 'switch', 'checkbox', 'radio', 'tab', 'menuitem', 'option', 'slider'].map(r => `[role="${r}"]`).join(', ')
  const controls = []
  for (const el of document.body.querySelectorAll('*')) {
    const style = getComputedStyle(el)
    // A row that only a script makes pressable has no tag to know it by; its pointer says so.
    const pointer = style.cursor === 'pointer' && getComputedStyle(el.parentElement).cursor !== 'pointer' && !el.matches('label')
    if (!(el.matches(PRESSED) || pointer) || style.pointerEvents === 'none') continue
    // A box or a switch is pressed on the label round it too, and may be nothing of its own.
    const label = el.matches('input[type="checkbox"], input[type="radio"]') ? el.closest('label') : null
    const place = label && label.getBoundingClientRect().height >= el.getBoundingClientRect().height ? label : el
    if (!drawn(place)) continue
    const r = place.getBoundingClientRect()
    let left = r.left, right = r.right, cut = null
    for (let a = place.parentElement; a; a = a.parentElement) {
      if (getComputedStyle(a).overflowX === 'visible') continue
      const b = a.getBoundingClientRect()
      if (movesSideways(a)) { left = Math.min(Math.max(left, b.left), b.right); right = Math.max(Math.min(right, b.right), left) } // reached by moving it: judged by the part that shows
      else if (left < b.left - 0.5 || right > b.right + 0.5) { cut = nameOf(a); break }
    }
    const card = !!el.closest('#chatDock') && el.tagName === 'BUTTON'
    const besideWords = [...el.parentElement.childNodes].some(n => n.nodeType === 3 && /[\p{L}\d]{2}/u.test(n.data))
    controls.push({ name: nameOf(el), x: left, y: r.y, w: right - left, h: r.height, cut, card, seen: card && seen(el), inline: el.tagName === 'A' && style.display === 'inline' && besideWords })
  }

  const showing = [...document.querySelectorAll('.tab-content')].filter(drawn).map(el => el.getAttribute('data-screen'))
  return {
    shown: showing.join(' and ') || null,
    page: { width: window.innerWidth, height: window.innerHeight, wide, tall },
    top: boxOf($('.top')), conversation: boxOf($('#chatScroll')), composer: boxOf($('#chatComposer')), rightbar: boxOf($('#rightbar')),
    standing, controls,
    screens: typeof remoteTabSet === 'function' ? remoteTabSet(!!window.__CYNCO_REMOTE) : [],
    rows: [...document.querySelectorAll('#side .nav[data-screen]')].filter(el => drawn(el) && el.getBoundingClientRect().right > 0).map(el => el.getAttribute('data-screen')),
  }
}

/** Runs in the page: is something open over the chat? */
function somethingOpen() { return !!frameState.sheet || frameState.drawer }

/** Runs in the page: a message of the engine arrives. */
function hears(frame) { onSocketMessage(JSON.stringify(frame)) }

/** Runs in the page: `foot` of a measurement. It scrolls the screen, so it is the last thing asked. */
function measureFoot() {
  const screen = document.querySelector('.tab-content.active'), bar = screen && screen.querySelector('.apply-bar')
  const last = bar && [...screen.querySelectorAll('button, a[href], input, select, textarea')].filter(el => !bar.contains(el) && el.checkVisibility({ visibilityProperty: true })).pop()
  if (!last) return null
  // Pressed at its middle and just inside its upper and lower edge.
  const pressed = () => { const r = last.getBoundingClientRect(); return [r.top + 1, r.top + r.height / 2, r.bottom - 1].every(y => last.contains(document.elementFromPoint(r.left + r.width / 2, y))) }
  screen.scrollTop = 0
  last.scrollIntoView({ block: 'nearest' })
  const reached = pressed()
  screen.scrollTop = screen.scrollHeight
  return { name: '#' + (last.id || last.className), reached, atEnd: pressed() }
}

/** Open one page of the preview, run `then(page)`, and close it. */
async function withPage(cdp, base, c, then) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext')
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  const errors = [], flying = new Set(), scripts = new Map()
  let frames = 0, heardAt = Date.now()
  const send = cdp.session(sessionId, (method, p) => {
    if (method === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails
      errors.push({ text: (d.exception?.description ?? d.text).split('\n')[0], lines: d.url?.startsWith(base) || !d.stackTrace ? [d.lineNumber + 1] : framesOf(d.stackTrace) })
    } else if (method === 'Runtime.consoleAPICalled' && (p.type === 'error' || p.type === 'assert')) {
      errors.push({ text: 'logged: ' + p.args.map(a => a.value ?? a.description ?? a.type).join(' ').slice(0, 300), lines: framesOf(p.stackTrace) })
    } else if (method === 'Debugger.scriptParsed') { scripts.set(p.scriptId, p.url)
    } else if (method === 'Debugger.paused') {
      // A thrown error the page catches. What a message's handler throws the page says in the console, with the
      // message's type (`onSocketMessage`), and other places say nothing; the debugger sees each, with its line.
      errors.push({ text: `thrown, caught and not told: ${String(p.data?.description ?? p.data?.value ?? p.reason).split('\n')[0]}`, lines: framesOf({ callFrames: p.callFrames.map(f => ({ url: scripts.get(f.location.scriptId) ?? '', lineNumber: f.location.lineNumber })) }) })
      send('Debugger.resume').catch(e => { if (!stopping) console.error(`look: ${e.message}`) })
    } else if (method === 'Log.entryAdded' && p.entry.level === 'error') {
      // The engine of this scene goes away, and the browser says at each try that nobody answers: that is the scene.
      if (preview.PREVIEW_SCENES[c.scene].losesSocket && /^WebSocket connection to /.test(p.entry.text)) return
      errors.push({ text: `the browser: ${p.entry.text}${p.entry.url ? ` (${p.entry.url.replace(base, '/').replace(/([?&])page=.*$/, '')})` : ''}`, lines: framesOf(p.entry.stackTrace) })
    } else if (method === 'Network.webSocketFrameReceived') { frames++; heardAt = Date.now() }
    else if (method === 'Network.requestWillBeSent') {
      flying.add(p.requestId)
      heardAt = Date.now()
      if (/^https?:/.test(p.request.url) && !p.request.url.startsWith(base)) errors.push({ text: `it asks for ${p.request.url.slice(0, 200)}, and a page asks only the engine that served it`, lines: framesOf(p.initiator?.stack) })
    }
    // An answer whose body the page never reads is not told as finished; the bodies are small, and `quiet` waits a while after.
    else if (method === 'Network.responseReceived' || method === 'Network.loadingFinished' || method === 'Network.loadingFailed') { flying.delete(p.requestId); heardAt = Date.now() }
  })
  const framesOf = trace => (trace?.callFrames ?? []).filter(f => f.url.startsWith(base)).map(f => f.lineNumber + 1)
  const run = async (fn, ...args) => {
    const r = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new CannotRun(`the check's own ${fn.name} failed in the page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`)
    return r.result.value
  }
  const page = {
    send, errors, run,
    /** Nothing asked for is still on its way, and nothing has arrived for a while. */
    async quiet(ms, cap) {
      for (const until = Date.now() + cap; Date.now() < until; await sleep(25)) if (flying.size === 0 && Date.now() - heardAt >= ms) return true
      return false
    },
    async played() {
      const all = preview.PREVIEW_SCENES[c.scene].frames.length + preview.BRAIN_FRAMES.length
      for (const until = Date.now() + 12_000, first = Date.now() + 4000; frames < all; await sleep(25)) if (Date.now() > until || (frames === 0 && Date.now() > first)) return false
      return page.quiet(250, 6000)
    },
    async press(selector) {
      const at = await run(pressPoint, selector)
      if (!at) return
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 })
      await run(atRest)
    },
  }
  try {
    for (const domain of ['Runtime', 'Log', 'Page', 'Network']) await send(`${domain}.enable`)
    await send('Debugger.enable')
    await send('Debugger.setPauseOnExceptions', { state: 'caught' })
    await send('Network.setBlockedURLs', { urls: LIVE_PORTS.map(p => `*://*:${p}/*`) })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${ownSocketsOnly})()` })
    await send('Emulation.setDeviceMetricsOverride', { width: c.width, height: c.height, deviceScaleFactor: c.as === 'phone' ? 2 : 1, mobile: c.as === 'phone' })
    await send('Emulation.setTouchEmulationEnabled', { enabled: c.as === 'phone' })
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await send('Page.navigate', { url: `${base}?as=${c.as}&scene=${c.scene}` })
    return await then(page)
  } finally {
    cdp.forget(sessionId)
    await cdp.send('Target.disposeBrowserContext', { browserContextId }).catch(e => { if (!stopping) console.error(`look: a page was not closed: ${e.message}`) })
  }
}

/** Where an error was thrown, in the part it came from: the first of its lines that is a line of the page. */
async function placeOf(lines, base, c, joined) {
  if (lines.length === 0) return null
  const served = await (await fetch(`${base}?as=${c.as}&scene=${c.scene}`)).text()
  for (const line of lines) {
    const own = lineOfPage(served, joined.html, line)
    const at = own === null ? null : partAt(joined, own)
    if (at) return at
  }
  return null
}

async function look(cdp, base, joined, c, pictures) {
  return withPage(cdp, base, c, async page => {
    const played = await page.played()
    if (c.screen !== 'chat') {
      // As a person gets there: the menu's button where the menu is closed, then the row.
      if (c.width < 900) await page.press('#menuBtn')
      await page.press(`#side .nav[data-screen="${c.screen}"]`)
      await page.quiet(250, 6000)
    }
    let opened = null, still = null
    if (c.over) {
      await page.press(c.over)
      opened = await page.run(somethingOpen)
      await page.run(hears, preview.PREVIEW_SCENES.approval.frames.find(f => f.type === 'approval.request'))
      await page.quiet(250, 6000)
      still = await page.run(somethingOpen)
    }
    await page.run(atRest)
    const m = { ...await page.run(measurePage, c.width, c.height), played, opened, still, foot: null, errors: [] }
    if (pictures) {
      const { data } = await page.send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(join(pictures, `${c.name.replace(/#/g, '').replace(/ /g, '-')}.png`), Buffer.from(data, 'base64'))
    }
    if (c.screen === 'config') m.foot = await page.run(measureFoot)
    for (const e of page.errors) m.errors.push({ text: e.text, at: await placeOf(e.lines, base, c, joined) })
    return { case: c, share: conversationShare(c, m), excepted: exceptedIn(c, m), breaches: judgeCase(c, m) }
  })
}

// ── The run ──

/** This checkout, and the one it is a worktree of. */
function repositories() {
  const git = join(ROOT, '.git')
  let of = null
  try { of = /^gitdir: (.*)[\\/]\.git[\\/]worktrees[\\/]/.exec(readFileSync(git, 'utf-8')) } catch (e) { void e /* a folder: this is the main checkout */ }
  return of ? [ROOT, of[1]] : [ROOT]
}

function argumentsOf(args) {
  const o = { pictures: null, only: null, help: false }
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--help') o.help = true
    else if ((args[i] === '--pictures' || args[i] === '--only') && args[i + 1] !== undefined) o[args[i].slice(2)] = args[++i]
    else throw new CannotRun(`${args[i]} is not understood, or something is missing after it (--help says how it is run)`)
  }
  return o
}

/** The preview's own modules: loaded in `run`, so that one that does not load is "could not run" and not a breach. */
let preview = null

/** Cases by name, the sizes of one state together: "phone chat idle (360x702, 384x749)". */
function bySize(names) {
  const sizes = new Map()
  for (const name of names) {
    const [, as, size, what] = /^(\S+) (\S+) (.*)$/.exec(name) ?? [null, name, '', '']
    const key = `${as} ${what}`.trim()
    sizes.set(key, [...(sizes.get(key) ?? []), size].filter(Boolean))
  }
  return [...sizes].map(([key, at]) => key + (at.length > 0 ? ` (${at.join(', ')})` : '')).join('; ')
}

/** At once: enough to be quick, few enough that a page's own timers still run on time. */
const PAGES_AT_ONCE = 4

async function run() {
  const o = argumentsOf(process.argv.slice(2))
  if (o.help) { console.log(HELP); return 0 }
  let pictures = null
  if (o.pictures !== null) {
    pictures = resolve(o.pictures)
    const refused = picturesRefusal(pictures, repositories())
    if (refused) throw new CannotRun(refused)
    try { mkdirSync(pictures, { recursive: true }) } catch (e) { throw new CannotRun(`the pictures' folder cannot be made: ${e.message}`) }
  }
  const from = Date.now()

  let joined
  try {
    preview = { ...await import('./dashboard-preview.ts'), ...await import('./dashboard-preview-data.ts') }
    joined = assemblePage(PAGE_DIR)
    started.preview = preview.startPreview(0, line => { if (!line.startsWith('preview: page error:')) console.log(line) })
  } catch (e) { throw new CannotRun(`the preview did not start: ${e.message}`) }
  if (portRefused(started.preview.port)) throw new CannotRun(`the preview was given port ${started.preview.port}, which this check does not talk to`)
  const base = `http://127.0.0.1:${started.preview.port}/`
  const cdp = started.cdp = await startBrowser()

  // The screens of each, by the page's own table; a page too broken to say has its chat's cases, and those say why.
  const screens = {}, unknown = []
  for (const as of ['phone', 'desk']) {
    screens[as] = await withPage(cdp, base, { as, width: 1280, height: 800, scene: 'idle' }, async page => {
      await page.played()
      return page.run(function screensOf() { return typeof SCREENS === 'undefined' || typeof remoteTabSet !== 'function' ? [] : SCREENS.map(s => s.name).filter(n => remoteTabSet(!!window.__CYNCO_REMOTE).includes(n)) })
    })
    if (screens[as].length === 0) unknown.push({ rule: 'list', element: 'the page', say: `it has no table of the screens of ${as === 'phone' ? 'a phone' : 'the desk'}, so they were not looked at`, name: as })
  }
  const all = casesFor(screens)
  const cases = o.only === null ? all : all.filter(c => c.name.includes(o.only))
  if (cases.length === 0) throw new CannotRun(`no case has "${o.only}" in its name. The cases: ${all.map(c => c.name).join('; ')}`)

  const width = Math.max(...cases.map(c => c.name.length))
  const results = new Array(cases.length)
  let next = 0, told = 0
  await Promise.all(Array.from({ length: PAGES_AT_ONCE }, async () => {
    while (next < cases.length) {
      const i = next++
      results[i] = await look(cdp, base, joined, cases[i], pictures)
      for (; results[told]; told++) {
        const r = results[told]
        console.log(`${r.case.name.padEnd(width)}  ${(r.breaches.length === 0 ? 'ok' : `${r.breaches.length} breach${r.breaches.length === 1 ? '' : 'es'}`).padEnd(12)}${r.share === null ? '' : `conversation ${(r.share * 100).toFixed(1)}%`}`.trimEnd())
      }
    }
  }))

  console.log('\n' + shareTable(results).join('\n') + '\n')
  if (pictures) console.log(`pictures: ${pictures}`)
  const excepted = [...new Set(results.flatMap(r => r.excepted))]
  if (excepted.length > 0) console.log(`lower than 44 px and let through: ${excepted.join('; ')}`)
  // The same thing in many cases is said once, with the cases.
  const said = new Map()
  for (const b of [...unknown, ...results.flatMap(r => r.breaches.map(b => ({ ...b, name: r.case.name })))]) {
    const key = `[${b.rule}] ${b.element}: ${b.say}`
    said.set(key, [...(said.get(key) ?? []), b.name])
  }
  const seconds = Math.round((Date.now() - from) / 1000)
  const what = `${cases.length} cases${cases.length === all.length ? '' : `, of ${all.length} there are`}, ${seconds} s`
  if (said.size === 0) { console.log(`passed (${what})`); return 0 }
  for (const [key, names] of said) console.log(`${key}\n    in ${bySize([...new Set(names)])}`)
  console.log(`\nnot passed: ${said.size} breach${said.size === 1 ? '' : 'es'} in ${results.filter(r => r.breaches.length > 0).length} of ${what}`)
  return 1
}

let stopping = false
/** End what this check started, by the handles it has; nothing is looked for by name. */
async function cleanUp() {
  stopping = true
  const { browser, tree, cdp, profile } = started
  if (browser && browser.exitCode === null && browser.signalCode === null) {
    // Asked first, so that it lets go of its files; then ended, with everything it started.
    if (cdp) await Promise.race([cdp.send('Browser.close').catch(e => void e), sleep(1000)])
    for (const until = Date.now() + 2000; browser.exitCode === null && Date.now() < until;) await sleep(25)
  }
  if (tree) await tree.kill()
  started.preview?.stop()
  if (!profile) return
  for (let i = 0; ; i++) {
    try { rmSync(profile, { recursive: true, force: true }); return } catch (e) {
      if (i === 40) { console.error(`look: the browser's profile folder could not be removed: ${profile} (${e.code ?? e.message})`); return }
      await sleep(100)
    }
  }
}

if (import.meta.main) {
  let ending = null
  const end = code => (ending ??= cleanUp().finally(() => process.exit(code)))
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, () => { if (!ending) console.error('look: stopped, not finished'); void end(2) })
  run().then(end, e => {
    if (ending) return
    console.error(e instanceof CannotRun ? `look: could not run: ${e.message}` : `look: could not run: ${e?.stack ?? e}`)
    return end(2)
  })
}
