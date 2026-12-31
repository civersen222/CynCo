/**
 * The rules of the look check (`scripts/dashboard-look-rules.mjs`), on measurements made up here. The check itself
 * (`scripts/dashboard-look.mjs`) opens the page in a real browser and is run by hand; the suite and CI start no browser.
 * What is held here is the judging: one page that passes, and for each rule a page that breaks it and nothing else.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { LIVE_PORTS, PRESS_EXCEPTIONS, casesFor, conversationShare, exceptedIn, judgeCase, lineOfPage, ownShare, picturesRefusal, portRefused, shareTable } from '../../../scripts/dashboard-look-rules.mjs'

type Case = { name: string; as: string; width: number; height: number; scene: string; screen: string; over?: string }
const box = (x: number, y: number, w: number, h: number, seen = true) => ({ x, y, w, h, seen })
const control = (name: string, b: ReturnType<typeof box>, more = {}) => ({ name, ...b, cut: null, card: false, inline: false, ...more })

const phone = (scene: string, width = 360, height = 702): Case => ({ name: `phone ${width}x${height} ${scene}`, as: 'phone', width, height, scene, screen: 'chat' })
/** A card that comes while `over` has been pressed open. */
const under = (over: string, c: Case): Case => ({ ...c, name: `${c.name} card over ${over}`, over })
const desk = (scene = 'idle', screen = 'chat'): Case => ({ name: `desk 1280x800 ${screen}`, as: 'desk', width: 1280, height: 800, scene, screen })

/** A page nothing is wrong with. */
function good(c: Case): any {
  const wide = c.width >= 900, left = wide ? 280 : 0, w = c.width - left
  const screens = c.as === 'phone' ? ['chat', 'notices'] : ['chat', 'notices', 'config']
  const card = c.scene === 'approval' || c.scene === 'question' || !!c.over
  return {
    errors: [], played: true, shown: c.screen, opened: c.over ? true : null, still: c.over ? false : null, foot: c.screen === 'config' ? { name: '#advHeader', reached: true, atEnd: true } : null,
    page: { width: c.width, height: c.height, wide: [], tall: [] },
    top: box(left, 0, w, 48), conversation: box(left, 48, w - (wide ? 320 : 0), c.height - 48 - 64), composer: box(left, c.height - 64, w, 64),
    standing: [], rightbar: c.width >= 1200 && c.screen === 'chat' ? box(960, 48, 320, c.height - 48) : null,
    screens, rows: wide ? screens : [],
    controls: [
      control('#menuBtn', box(6, 2, 44, 44)), control('#chatSend', box(left + w - 58, c.height - 58, 44, 44)),
      ...(card ? [control('button.ap-yes "Approve"', box(20, c.height - 130, 150, 48), { card: true }), control('button.ap-no "Deny"', box(180, c.height - 130, 150, 48), { card: true })] : []),
    ],
  }
}
/** The rules a page breaks, after `spoil` has been at it. */
function broken(c: Case, spoil: (m: any) => void) {
  const m = good(c)
  spoil(m)
  return judgeCase(c, m)
}
const rules = (breaches: { rule: string }[]) => breaches.map(b => b.rule)

describe('the look check: a page nothing is wrong with', () => {
  it('passes at every size and in every kind of case', () => {
    for (const c of [phone('idle'), phone('running', 390, 760), phone('approval', 384, 749), phone('question', 384, 420), desk(), desk('approval'), desk('idle', 'config'),
      { ...desk(), name: 'narrow', width: 700 }, under('#plusBtn', desk('running')), under('#topAction', { ...desk('running'), width: 1000 }), under('#menuBtn', phone('running')), { ...phone('idle'), name: 'wide', width: 1280, height: 800 }]) {
      expect(judgeCase(c, good(c)), c.name).toEqual([])
    }
  })
})

describe('the look check: each rule can fail', () => {
  it('1. an error, named by its part and the line in it', () => {
    const b = broken(phone('idle'), m => { m.errors.push({ text: 'x is not defined', at: { file: 'scripts/tabs.js', line: 7 } }) })
    expect(rules(b)).toEqual(['error'])
    expect(b[0]).toMatchObject({ element: 'scripts/tabs.js line 7' })
    expect(b[0].say).toContain('x is not defined')
    expect(broken(phone('idle'), m => { m.errors.push({ text: 'lost', at: null }) })[0].element).toBe('the page')
  })
  it('1. a scene that never played to its end', () => {
    expect(rules(broken(phone('idle'), m => { m.played = false }))).toEqual(['settled'])
  })
  it('2. a page wider than its window, naming what reaches out', () => {
    const b = broken(phone('longword'), m => { m.page.wide.push({ name: '#chatScroll', by: 40, element: 'p "C:/…"' }) })
    expect(rules(b)).toEqual(['wide'])
    expect(b[0].element).toBe('p "C:/…"')
    expect(b[0].say).toContain('40 px')
  })
  it('2. a page the browser laid out wider than the phone', () => {
    // A phone's browser zooms out to fit what is too wide: the window itself then says another width.
    expect(rules(broken(phone('idle'), m => { m.page.width = 412 }))).toEqual(['wide'])
  })
  it('2. a control past the right edge, past the left edge, or cut by what holds it', () => {
    const right = broken(phone('running'), m => { m.controls.push(control('#chatStop', box(330, 640, 44, 44))) })
    expect(rules(right)).toEqual(['cut'])
    expect(right[0]).toMatchObject({ element: '#chatStop' })
    expect(right[0].say).toContain('14 px')
    expect(rules(broken(phone('running'), m => { m.controls.push(control('#x', box(-10, 640, 44, 44))) }))).toEqual(['cut'])
    const inside = broken(phone('running'), m => { m.controls.push(control('#x', box(100, 640, 44, 44), { cut: '.chat-box' })) })
    expect(rules(inside)).toEqual(['cut'])
    expect(inside[0].say).toContain('.chat-box')
  })
  it('3. a conversation under 80% of the height at the three phone sizes, with nothing else asked for', () => {
    for (const [w, h] of [[360, 702], [390, 760], [430, 838]] as const) for (const scene of ['idle', 'running']) {
      const b = broken(phone(scene, w, h), m => { m.conversation.h = h * 0.799 })
      expect(rules(b), `${scene} ${w}`).toEqual(['share'])
      expect(b[0]).toMatchObject({ element: '#chatScroll' })
      expect(broken(phone(scene, w, h), m => { m.conversation.h = h * 0.8 })).toEqual([])
    }
    // A card takes from the conversation, and so does a keyboard.
    expect(broken(phone('approval'), m => { m.conversation.h = 300 })).toEqual([])
    expect(broken(phone('idle', 384, 420), m => { m.conversation.h = 200 })).toEqual([])
  })
  it('3. something else that always stands in the chat', () => {
    const b = broken(phone('idle'), m => { m.standing.push('div.tabs') })
    expect(rules(b)).toEqual(['standing'])
    expect(b[0].element).toBe('div.tabs')
    expect(broken(phone('reconnecting'), m => { m.standing.push('#reconnectBanner') })).toEqual([])
  })
  it('3. a chat with no conversation to measure is a breach, not a pass', () => {
    const b = broken(phone('idle'), m => { m.conversation = null })
    expect(rules(b)).toEqual(['share'])
    expect(b[0].say).toContain('no conversation')
  })
  it('4. a card button under 44 px, or not fully on the screen, with the keyboard closed and open', () => {
    for (const h of [749, 420]) for (const scene of ['approval', 'question']) {
      const low = broken(phone(scene, 384, h), m => { m.controls.find((c: any) => c.card).h = 30 })
      expect(rules(low)).toEqual(['press'])
      expect(low[0]).toMatchObject({ element: 'button.ap-yes "Approve"' })
      expect(low[0].say).toContain('30 px')
      expect(rules(broken(phone(scene, 384, h), m => { m.controls.find((c: any) => c.card).seen = false }))).toEqual(['card'])
    }
  })
  it('4. a scene with a card that shows no button is a breach, not a pass', () => {
    expect(rules(broken(phone('approval', 384, 420), m => { m.controls = m.controls.filter((c: any) => !c.card) }))).toEqual(['card'])
  })
  it('4. a card that came under something open, at the desk as well', () => {
    for (const c of [under('#plusBtn', desk('running')), under('#topAction', { ...desk('running'), width: 1000 }), under('#menuBtn', phone('running'))]) {
      const b = broken(c, m => { m.controls.find((x: any) => x.card).seen = false })
      expect(rules(b), c.name).toEqual(['card'])
      expect(b[0].say).toContain('covers it')
      expect(rules(broken(c, m => { m.controls = m.controls.filter((x: any) => !x.card) })), c.name).toEqual(['card'])
      // A press that opened nothing would make the case say nothing.
      expect(rules(broken(c, m => { m.opened = false })), c.name).toEqual(['card'])
      expect(rules(broken(c, m => { m.still = true })), c.name).toEqual(['card'])
    }
  })
  it('4. the message box or the top bar off the screen with the keyboard open', () => {
    for (const what of ['top', 'composer']) {
      expect(rules(broken(phone('question', 384, 420), m => { m[what].seen = false })), what).toEqual(['bars'])
      expect(rules(broken(phone('question', 384, 420), m => { m[what] = null })), what).toEqual(['bars'])
    }
  })
  it('5. a page taller than its window at the desk', () => {
    const b = broken(desk(), m => { m.page.tall.push({ name: 'html', by: 69 }) })
    expect(rules(b)).toEqual(['tall'])
    expect(b[0].say).toContain('69 px')
  })
  it('5. a screen with no row in the list, and a row that shows another screen or none', () => {
    const none = broken(desk(), m => { m.rows = ['chat', 'config'] })
    expect(rules(none)).toEqual(['list'])
    expect(none[0].say).toContain('notices')
    const c = desk('idle', 'config')
    expect(rules(broken(c, m => { m.shown = 'chat' }))).toEqual(['list'])
    expect(rules(broken(c, m => { m.shown = null }))).toEqual(['list'])
  })
  it('5. a desk chat with no right-hand bar, or one off the screen', () => {
    expect(rules(broken(desk('approval'), m => { m.rightbar = null }))).toEqual(['bar'])
    expect(rules(broken(desk(), m => { m.rightbar.seen = false }))).toEqual(['bar'])
    // A narrow window has it behind a button, and another screen has none.
    expect(broken({ ...desk(), width: 700 }, m => { m.rightbar = null })).toEqual([])
  })
  it('6. anything pressable under 44 px high in a window under 900 px, whoever asks', () => {
    const low = (m: any) => { m.controls.push(control('button.btn "Edit"', box(100, 300, 60, 36))) }
    const b = broken(phone('idle', 430, 838), low)
    expect(rules(b)).toEqual(['press'])
    expect(b[0].say).toContain('36 px')
    expect(rules(broken({ ...desk(), width: 700 }, low))).toEqual(['press'])
    expect(broken(desk(), low)).toEqual([])
    // A finger on a wide window is a finger.
    expect(rules(broken({ ...phone('idle'), width: 1280, height: 800 }, low))).toEqual(['press'])
    // A browser's fractions are not a breach.
    expect(broken(phone('idle'), m => { m.controls.push(control('#x', box(100, 300, 60, 43.98))) })).toEqual([])
  })
  it('7. a control at the end of a screen that a bar at its foot covers', () => {
    const c = desk('idle', 'config')
    const near = broken(c, m => { m.foot.reached = false })
    expect(rules(near)).toEqual(['foot'])
    expect(near[0].element).toBe('#advHeader')
    expect(rules(broken(c, m => { m.foot.atEnd = false }))).toEqual(['foot'])
    // Config without its bar to look at is a breach, not a pass.
    expect(rules(broken(c, m => { m.foot = null }))).toEqual(['foot'])
  })
  it('6. a link inside a sentence is excepted, and it is the only exception', () => {
    expect(PRESS_EXCEPTIONS).toHaveLength(1)
    expect(PRESS_EXCEPTIONS[0].why).toBeTruthy()
    expect(broken(phone('idle'), m => { m.controls.push(control('a "the notes"', box(100, 300, 60, 20), { inline: true })) })).toEqual([])
    // What is let through is told, never silent.
    const m = good(phone('idle'))
    expect(exceptedIn(phone('idle'), m)).toEqual([])
    m.controls.push(control('a "the notes"', box(100, 300, 60, 20), { inline: true }), control('#low', box(100, 300, 60, 20)))
    expect(exceptedIn(phone('idle'), m)).toEqual(['a "the notes" (a link inside a sentence)'])
    // It is excepted from its height alone.
    expect(rules(broken(phone('idle'), m => { m.controls.push(control('a "the notes"', box(340, 300, 60, 20), { inline: true })) }))).toEqual(['cut'])
  })
})

describe('the look check: its cases', () => {
  const cases: Case[] = casesFor({ phone: ['chat', 'notices', 'away'], desk: ['chat', 'config'] })
  const names = cases.map(c => c.name)
  it('are the sizes, scenes and screens of the design, each once', () => {
    expect(new Set(names).size).toBe(names.length)
    for (const size of ['360x702', '384x749', '390x760', '430x838']) {
      for (const scene of ['idle', 'running', 'approval', 'question', 'reconnecting', 'longword', 'subagents']) expect(names).toContain(`phone ${size} chat ${scene}`)
      for (const screen of ['notices', 'away']) expect(names).toContain(`phone ${size} ${screen}`)
    }
    for (const scene of ['approval', 'question', 'idle']) expect(names).toContain(`phone 384x420 chat ${scene}`)
    for (const scene of ['idle', 'running', 'approval', 'coding']) expect(names).toContain(`desk 1280x800 chat ${scene}`)
    expect(names).toContain('desk 1280x800 config')
    expect(names).toContain('desk 700x800 chat idle')
    expect(names).toContain('phone 1280x800 chat idle')
    expect(names).toContain('phone 1280x800 away')
    // A card that comes while something is open, at each width it is drawn differently.
    const overs = cases.filter(c => c.over)
    expect(overs.map(c => `${c.as} ${c.width} ${c.over}`)).toEqual(['phone 384 #menuBtn', 'phone 384 #plusBtn', 'desk 1280 #plusBtn', 'desk 1280 #chatNameBtn', 'desk 1000 #topAction'])
    for (const c of overs) expect(c.scene).toBe('running')
    expect(names).toHaveLength(4 * (7 + 2) + 3 + 4 + 1 + 2 + 2 + 5)
  })
})

describe('the look check: what it prints and where it may go', () => {
  it('the conversation\'s share is what of it is in the window', () => {
    const m = good(phone('idle'))
    expect(conversationShare(phone('idle'), m)).toBeCloseTo((702 - 112) / 702, 5)
    m.conversation = box(0, 600, 360, 400)
    expect(conversationShare(phone('idle'), m)).toBeCloseTo(102 / 702, 5)
    expect(conversationShare(phone('idle'), { ...m, conversation: null })).toBeNull()
    expect(conversationShare(desk('idle', 'config'), good(desk('idle', 'config')))).toBeNull()
  })
  it('the table stands beside the numbers from before, and says what was not measured', () => {
    const text = shareTable([{ case: phone('idle'), share: 0.84 }, { case: phone('idle', 384, 420), share: 0.7333 }]).join('\n')
    expect(text).toMatch(/360 x 702\s+46\.6%\s+84\.0%/)
    expect(text).toMatch(/384 x 420.*17\.6%\s+73\.3%/)
    expect(text).toMatch(/390 x 760\s+54\.5%\s+not measured/)
    for (const before of ['53.8%', '58.7%']) expect(text).toContain(before)
  })
  it('a line the browser reports is a line of the served page, which has the token script in it', () => {
    const joined = '<!DOCTYPE html>\r\n<html><head><meta>\r\n<script>\r\nvar a;\r\n</script>\r\n'
    const served = joined.replace('<head>', '<head><script>\none\ntwo\n</script>')
    expect(served.split('\n')[6]).toContain('var a')
    expect(lineOfPage(served, joined, 1)).toBe(1)
    expect(lineOfPage(served, joined, 2)).toBeNull() // the token script's own lines are no line of the page
    expect(lineOfPage(served, joined, 4)).toBeNull()
    expect(lineOfPage(served, joined, 5)).toBe(2) // what follows the script on the head's line
    expect(lineOfPage(served, joined, 7)).toBe(4)
    expect(lineOfPage(served, joined, 99)).toBeNull()
    // A script of one line moves nothing.
    expect(lineOfPage(joined.replace('<head>', '<head><script>one</script>'), joined, 4)).toBe(4)
    // Not this page with one thing put in: no line is named, rather than a wrong one.
    expect(lineOfPage('something else\n', joined, 1)).toBeNull()
  })
  it('it talks to no port of CynCo\'s own services', () => {
    expect(LIVE_PORTS).toEqual([9160, 9161, 9163, 9165, 8081])
    for (const p of LIVE_PORTS) expect(portRefused(p), String(p)).toBe(true)
    for (const p of [0, -1, 70_000, NaN, '9222']) expect(portRefused(p as number), String(p)).toBe(true)
    expect(portRefused(51_234)).toBe(false)
  })
})

describe('the look check: pictures stay out of the repository', () => {
  const made: string[] = []
  afterEach(() => { while (made.length) rmSync(made.pop()!, { recursive: true, force: true }) })
  it('refuses a folder named through this machine\'s own shares, in every spelling of it', () => {
    const mine = ['DESK', '192.168.1.20', 'fe80::1']
    for (const p of ['\\\\localhost\\C$\\code\\pictures', '//localhost/C$/code', '\\\\127.0.0.1\\C$\\x', '\\\\127.1.2.3\\C$\\x', '\\\\desk\\share\\x', '\\\\Desk.home.arpa\\share', '\\\\192.168.1.20\\C$',
      '\\\\--1.ipv6-literal.net\\C$\\x', '\\\\0--1.ipv6-literal.net\\C$', '\\\\fe80--1s4.ipv6-literal.net\\C$', '\\\\?\\UNC\\localhost\\C$\\x', '\\\\.\\UNC\\localhost\\C$\\x', '\\\\localhost.\\C$', '\\\\localhost@80\\C$']) {
      expect(ownShare(p, mine), p).toBe(true)
    }
    for (const p of ['C:\\code\\localhost\\C$', '\\\\nas\\photos\\x', '\\\\desktop\\share', '\\\\?\\C:\\pictures', '/home/someone/pictures']) expect(ownShare(p, mine), p).toBe(false)
    expect(picturesRefusal('\\\\localhost\\C$\\pictures', ['C:\\code'])).toContain('own shares')
  })
  it('refuses a folder in it, one not made yet, and one that only leads into it', () => {
    const base = mkdtempSync(join(tmpdir(), 'cynco-look-'))
    made.push(base)
    const repo = join(base, 'repo'), out = join(base, 'out')
    mkdirSync(repo); mkdirSync(out)
    symlinkSync(repo, join(out, 'way-in'), 'junction')
    expect(picturesRefusal(repo, [repo])).toContain('inside the repository')
    expect(picturesRefusal(join(repo, 'new', 'pictures'), [repo])).toContain('inside the repository')
    expect(picturesRefusal(join(out, 'way-in', 'pictures'), [repo])).toContain('inside the repository')
    expect(picturesRefusal(join(out, 'pictures'), [repo])).toBeNull()
    expect(picturesRefusal(join(base, 'repo-pictures'), [repo])).toBeNull()
  })
})
