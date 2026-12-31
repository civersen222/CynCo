/**
 * What the look check (`scripts/dashboard-look.mjs`) asks of the dashboard's page: its cases, its rules, and what it
 * prints. Pure but for `picturesRefusal`, which follows links on the disk. No browser here, so the suite holds every
 * rule on made-up measurements (`engine/__tests__/dashboard/lookRules.test.ts`).
 *
 * A measurement (`measurePage` in the check makes it) is, for one case, lengths in CSS pixels from the window's top left:
 *   errors      [{ text, at: { file, line } | null }]   what the page threw or logged as an error
 *   played      did the scene's messages all arrive and the page come to rest
 *   shown       the screen that is on the screen, or null
 *   page        { width, height, wide: [{ name, by, element }], tall: [{ name, by }] }
 *               the window as the page sees it, and what holds the page and is wider or taller inside than itself
 *   top, conversation, composer, rightbar   a box { x, y, w, h, seen } or null; `seen`: all of it in the window, uncovered
 *   standing    names of what is drawn in the chat screen beside the top bar, the conversation and the message box
 *   opened      in a case with `over`: did the press on it open something, before the card came; else null. `still`: is it open after it
 *   foot        on Config, whose foot holds a bar: { name, reached, atEnd } of the last control before that bar: can it be
 *               pressed once the browser has scrolled to it, and at the screen's end; null when there is no bar
 *   screens     the screens the asker has; `rows`: those with a row in the menu that can be seen now
 *   controls    [{ name, x, y, w, h, seen, cut, card, inline }]   everything pressable that is drawn, by its pressable box;
 *               `cut` names what cuts it at a side, `card` says it is a button of the docked card, `inline` a link in a text
 */
import { hostname, networkInterfaces } from 'node:os'
import { realInside } from '../engine/realPath.ts'

/** CynCo's own services: the bridge, the dashboard, the lens, the phone's listener, the model server. */
export const LIVE_PORTS = [9160, 9161, 9163, 9165, 8081]
export const portRefused = port => !Number.isInteger(port) || port < 1 || port > 65_535 || LIVE_PORTS.includes(port)

/** From this width the page is laid out for a desk. */
const WIDE = 900
/** From this width the desk's chat has its bar beside the conversation; under it the bar opens over it. */
const WITH_BAR = 1200
/** What a finger needs, and the part of a pixel a browser's sums may be off by. */
const TAP = 44, OFF = 0.5
const SHARE_LEAST = 0.8

/** The phone's sizes, the conversation's share of each before the new look (design, section 2), and whether it is held to 80%. */
const PHONE_SIZES = [
  { width: 360, height: 702, before: 46.6, held: true },
  { width: 384, height: 749, before: 53.8, held: false },
  { width: 390, height: 760, before: 54.5, held: true },
  { width: 430, height: 838, before: 58.7, held: true },
]
const KEYBOARD_OPEN = { width: 384, height: 420, before: 17.6, held: false }

const PHONE_SCENES = ['idle', 'running', 'approval', 'question', 'reconnecting', 'longword', 'subagents']
/** A keyboard takes the most when a card is open; `idle` is there for the table, beside the number from before. */
const KEYBOARD_SCENES = ['approval', 'question', 'idle']
const DESK_SCENES = ['idle', 'running', 'approval', 'coding']
/** A card comes while something is open over the chat: what is pressed to open it, on each layout. */
const CARD_OVER = [['phone', 384, 749, '#menuBtn'], ['phone', 384, 749, '#plusBtn'], ['desk', 1280, 800, '#plusBtn'], ['desk', 1280, 800, '#chatNameBtn'], ['desk', 1000, 800, '#topAction']]

/** Controls that may be lower than a finger, with why. Their width and place are judged like any other's. */
export const PRESS_EXCEPTIONS = [
  { what: 'a link inside a sentence', is: c => c.inline, why: 'it is as high as its line of text; 44 px would push the lines of the sentence apart' },
]

/** Every case, for the screens a phone and the desk have by the page's own table. */
export function casesFor({ phone, desk }) {
  const cases = []
  const add = (as, width, height, screen, scene) =>
    cases.push({ name: `${as} ${width}x${height} ${screen}${screen === 'chat' ? ' ' + scene : ''}`, as, width, height, screen, scene })
  const others = screens => screens.filter(s => s !== 'chat')
  for (const { width, height } of PHONE_SIZES) {
    for (const scene of PHONE_SCENES) add('phone', width, height, 'chat', scene)
    for (const screen of others(phone)) add('phone', width, height, screen, 'idle')
  }
  for (const scene of KEYBOARD_SCENES) add('phone', KEYBOARD_OPEN.width, KEYBOARD_OPEN.height, 'chat', scene)
  for (const scene of DESK_SCENES) add('desk', 1280, 800, 'chat', scene)
  for (const screen of others(desk)) add('desk', 1280, 800, screen, 'idle')
  // Layout follows the width, abilities follow who asks: each on the other's window.
  add('desk', 700, 800, 'chat', 'idle')
  add('phone', 1280, 800, 'chat', 'idle')
  for (const screen of others(phone)) add('phone', 1280, 800, screen, 'idle')
  for (const [as, width, height, over] of CARD_OVER) cases.push({ name: `${as} ${width}x${height} chat card over ${over}`, as, width, height, screen: 'chat', scene: 'running', over })
  return cases
}

/** The part of the window's height the conversation has, 0 to 1; null on another screen, or when there is none. */
export function conversationShare(c, m) {
  if (c.screen !== 'chat' || !m.conversation) return null
  const { y, h } = m.conversation
  return Math.max(0, Math.min(c.height, y + h) - Math.max(0, y)) / c.height
}

const px = n => `${Math.round(n * 10) / 10} px`
const percent = n => `${(Math.round(n * 1000) / 10).toFixed(1)}%`

/** What is wrong with one case: [{ rule, element, say }], empty when nothing is. */
export function judgeCase(c, m) {
  const out = []
  const breach = (rule, element, say) => out.push({ rule, element, say })
  const wide = c.width >= WIDE, chat = c.screen === 'chat'
  const card = chat && (c.scene === 'approval' || c.scene === 'question' || !!c.over)

  // 1. Nothing is thrown or logged as an error, and the scene played.
  for (const e of m.errors) breach('error', e.at ? `${e.at.file} line ${e.at.line}` : 'the page', e.text)
  if (!m.played) breach('settled', 'the page', 'the scene did not play to its end, so what was measured is not the scene')

  // 2. The page is as wide as its window, and no control leaves it at a side.
  if (Math.abs(m.page.width - c.width) > OFF) breach('wide', 'the page', `the browser laid the page out ${px(m.page.width)} wide in a window of ${px(c.width)}`)
  for (const w of m.page.wide) breach('wide', w.element, `${w.name} is ${px(w.by)} wider inside than on the screen; this reaches furthest out`)
  for (const b of m.controls) {
    const past = Math.max(-b.x, b.x + b.w - c.width)
    if (past > OFF) breach('cut', b.name, `${px(past)} of it is past the ${-b.x === past ? 'left' : 'right'} edge of the window`)
    else if (b.cut) breach('cut', b.name, `it is cut off at the side by ${b.cut}`)
  }

  // 3. In a chat at rest the conversation has the screen, and nothing else stands there.
  const size = PHONE_SIZES.find(s => s.width === c.width && s.height === c.height)
  if (chat && size?.held && (c.scene === 'idle' || c.scene === 'running')) {
    const share = conversationShare(c, m)
    if (share === null) breach('share', '#chatScroll', 'there is no conversation on the screen')
    else if (share < SHARE_LEAST - 1e-9) breach('share', '#chatScroll', `the conversation has ${percent(share)} of the height, and ${percent(SHARE_LEAST)} is the least`)
    for (const name of m.standing) breach('standing', name, 'it stands in the chat all the time, beside the top bar, the conversation and the message box')
  }

  // 4. A card's buttons are all on the screen (their height is rule 6), and so are the two bars, keyboard or not.
  if (c.over && !m.opened) breach('card', c.over, 'a press on it opened nothing, so this case says nothing of a card that comes while something is open')
  else if (c.over && m.still) breach('card', c.over, 'what it opened is still open after a card came, over the chat the card is in')
  if (card) {
    const buttons = m.controls.filter(b => b.card)
    if (buttons.length === 0) breach('card', '#chatDock', 'the scene has a card and no button of one is on the page')
    for (const b of buttons) if (!b.seen) breach('card', b.name, `it is not fully on the screen (${px(b.y)} to ${px(b.y + b.h)} of ${px(c.height)}), or something covers it`)
  }
  if (chat && !wide) {
    for (const [b, name] of [[m.top, 'the top bar'], [m.composer, 'the message box']]) if (!b || !b.seen) breach('bars', name, 'it is not fully on the screen, or something covers it')
  }

  // 5. The desk: one window high, every screen in the list, and the bar beside the chat.
  if (wide) {
    for (const t of m.page.tall) breach('tall', t.name, `it is ${px(t.by)} taller inside than its window`)
    for (const s of m.screens) if (!m.rows.includes(s)) breach('list', 'the menu', `the screen ${s} has no row in it`)
    if (chat && c.as === 'desk' && c.width >= WITH_BAR && (!m.rightbar || !m.rightbar.seen)) breach('bar', '#rightbar', 'the chat has no right-hand bar on the screen')
  }
  if (m.shown !== c.screen) breach('list', 'the menu', `the row of ${c.screen} was pressed and ${m.shown === null ? 'no screen' : m.shown} is shown`)

  // 6. What a finger presses is as high as a finger: in every narrow window, and on a phone's or a tablet's screen of any width.
  if (!wide || c.as === 'phone') {
    for (const b of m.controls) {
      if (b.h < TAP - OFF && !PRESS_EXCEPTIONS.some(e => e.is(b))) breach('press', b.name, `it is ${px(b.h)} high to press, and ${TAP} px is the least`)
    }
  }

  // 7. The bar at Config's foot covers no control for good.
  if (c.screen === 'config') {
    if (!m.foot) breach('foot', '.apply-bar', 'Config has no bar at its foot, or no control before it, to look at')
    else if (!m.foot.reached) breach('foot', m.foot.name, 'scrolled to, it is under the bar at the foot of the screen, which takes the press')
    else if (!m.foot.atEnd) breach('foot', m.foot.name, 'at the end of the screen it is still under the bar at its foot')
  }
  return out
}

/** The names of what `PRESS_EXCEPTIONS` let through in one case, so that a run says what it did not hold to a finger's height. */
export function exceptedIn(c, m) {
  if (c.width >= WIDE && c.as !== 'phone') return []
  return PRESS_EXCEPTIONS.flatMap(e => m.controls.filter(b => b.h < TAP - OFF && e.is(b)).map(b => `${b.name} (${e.what})`))
}

/** The conversation's share now beside before, for `[{ case, share }]`; a chat with no card counts. */
export function shareTable(results) {
  const lines = ['the conversation\'s share of the height, in a chat with nothing running and no card:', `  ${'page'.padEnd(26)}${'before'.padStart(8)}${'now'.padStart(14)}`]
  for (const s of [...PHONE_SIZES, KEYBOARD_OPEN]) {
    const hit = results.find(r => r.case.as === 'phone' && r.case.width === s.width && r.case.height === s.height && r.case.scene === 'idle' && r.case.screen === 'chat')
    const now = !hit || hit.share === null ? 'not measured' : percent(hit.share)
    lines.push(`  ${`${s.width} x ${s.height}${s === KEYBOARD_OPEN ? ' (keyboard)' : ''}`.padEnd(26)}${`${s.before.toFixed(1)}%`.padStart(8)}${now.padStart(14)}`)
  }
  return lines
}

/**
 * The line of the joined page behind line `line` of the served one, which has a script put in after `<head>` (the
 * engine's token, or the preview's prelude); null for a line of that script, for a line there is not, and when the
 * served page is not the joined one with something put in there. Lines count from 1.
 */
export function lineOfPage(served, joined, line) {
  const at = joined.indexOf('<head>') + '<head>'.length
  const before = joined.slice(0, at), after = joined.slice(at)
  if (at < '<head>'.length || served.length < joined.length || !served.startsWith(before) || !served.endsWith(after)) return null
  const breaks = text => text.split('\n').length - 1
  const head = breaks(before) + 1, added = breaks(served.slice(at, served.length - after.length))
  if (added > 0 && line >= head && line < head + added) return null
  const own = line > head ? line - added : line
  const lines = breaks(joined) + (joined.endsWith('\n') ? 0 : 1)
  return own >= 1 && own <= lines ? own : null
}

/** What this machine answers to in a network path. */
const ownNames = () => [hostname(), hostname().slice(0, 15), ...Object.values(networkInterfaces()).flatMap(of => (of ?? []).map(a => a.address))]

/**
 * Does `path` name a share of this machine itself (`\\\\localhost\\C$\\...`)? Such a path leads to this PC's own folders and
 * resolves to itself, so no comparison with a repository's path sees where it lands. `names`: the machine's own. Pure.
 */
export function ownShare(path, names) {
  const share = /^\\\\(?:[?.]\\UNC\\)?([^\\]+)(?:\\|$)/i.exec(String(path).replace(/\//g, '\\'))
  if (!share) return false
  /** One spelling an address: "127.1" and "0::1" are read as a browser reads them. */
  const plain = host => { try { return new URL(`http://${host.includes(':') ? `[${host.replace(/%.*$/, '')}]` : host}/`).hostname } catch (e) { void e /* no address: the name as it is */; return host } }
  // A name may carry a port (`@80`), and an IPv6 address is written with dashes and its zone behind an `s`.
  const said = share[1].toLowerCase().replace(/@.*$/, '').replace(/\.$/, '')
  const literal = /^([0-9a-f-]+)(?:s\w+)?\.ipv6-literal\.net$/.exec(said)
  const host = plain(literal ? literal[1].replace(/-/g, ':') : said)
  return host === '[::1]' || /^127\./.test(host) || ['localhost', ...names].map(n => plain(n.toLowerCase())).some(n => host === n || (/[a-z]/.test(n) && !n.startsWith('[') && host.startsWith(n + '.')))
}

/** Why pictures may not be written to `folder`, or null: not inside any of `repositories`, by where it really lies, and not through a share of this machine. */
export function picturesRefusal(folder, repositories) {
  const share = where => `${where} is one of this machine's own shares, which can lead into the repository: give the folder by its path on the disk`
  const names = ownNames()
  if (ownShare(folder, names)) return share(folder)
  for (const repository of repositories) {
    const { inside, real } = realInside(repository, folder)
    if (ownShare(real, names)) return share(`${folder} (${real})`) // a drive letter mapped to one
    if (inside) return `${folder} is inside the repository (${real}): give a folder outside it`
  }
  return null
}
