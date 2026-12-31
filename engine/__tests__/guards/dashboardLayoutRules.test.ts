/**
 * Rules of the dashboard's layout that can be read from its text.
 *
 * On 2026-12-30 the owner's Stop button was cut off the right edge of their
 * phone: a phone browser gives a text field a width of its own, a flex row
 * does not shrink a child under that width unless it is told to
 * (`min-width: 0`), and the message box was never told. No test looked at
 * layout. This one does not either, not as a browser would (that is the look
 * check, run by hand); it holds the page to the rules that can be read:
 *
 * - every text field carries a class that lets it shrink;
 * - the top bar and the message box leave the conversation at least 80% of a
 *   360 x 702 page, by the two named heights;
 * - no rule of the frame or the chat is wider than a phone, outside the desk
 *   layout;
 * - nothing stands in the chat screen all the time but what the design names;
 * - what is `hidden` is not drawn, and what is one asker's only is not drawn
 *   for the other: every screen rests on these two;
 * - what is 44 px to a finger is so for a finger on any width, not only in a
 *   narrow window;
 * - Config's bar takes no press outside itself and covers no control for good.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { DASHBOARD_PAGE_DIR, dashboardPage } from '../helpers/dashboardPage.js'

/** The classes a text field may carry. Each lets its field shrink; `.field` is the one for a new field. */
const FIELD_CLASSES = ['field', 'chat-input', 'cwd-input', 'ask-input', 'genui-input', 'genui-select', 'genui-textarea', 'genui-ed-field']

/** Not text fields: nothing is typed in them, and they have a size of their own. */
const NOT_TEXT = ['checkbox', 'radio', 'range', 'file', 'hidden', 'color', 'button', 'submit']

/** A field that may go without a class of the list, by a piece of its tag, with why. */
const FIELD_EXCEPTIONS: Record<string, string> = {}

/** Fields the renderers build with `genuiEl('input', '<class>')` that are not text fields. */
const GENUI_NOT_TEXT = ['genui-radio', 'genui-checkbox', 'genui-switch-input', 'genui-range']

/** The style text of a page, comments out. */
function styleOf(page: string): string {
  return (/<style>([\s\S]*?)<\/style>/.exec(page)?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '')
}

type Rule = { selector: string; body: string; media: string | null }

/** The rules of a style text, each with the @media it stands in. */
function rulesOf(css: string, media: string | null = null): Rule[] {
  const out: Rule[] = []
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  let at = 0
  while (at < text.length) {
    const open = text.indexOf('{', at)
    if (open < 0) break
    let depth = 1, end = open + 1
    while (end < text.length && depth > 0) { const c = text[end++]; if (c === '{') depth++; else if (c === '}') depth-- }
    const selector = text.slice(at, open).trim(), body = text.slice(open + 1, end - 1)
    if (selector.startsWith('@media')) out.push(...rulesOf(body, selector))
    else if (!selector.startsWith('@')) out.push({ selector, body, media })
    at = end
  }
  return out
}

/** Every text field of the page's text, markup and the strings of its script alike: its tag, and its classes. */
function fieldsOf(page: string): { tag: string; classes: string[] }[] {
  const fields: { tag: string; classes: string[] }[] = []
  for (const m of page.matchAll(/<(input|textarea|select)\b[^>]*/g)) {
    const tag = m[0]
    if (m[1] === 'input' && NOT_TEXT.includes(/\btype="([a-z]+)"/.exec(tag)?.[1] ?? 'text')) continue
    fields.push({ tag, classes: (/\bclass="([^"]*)"/.exec(tag)?.[1] ?? '').split(/\s+/).filter(Boolean) })
  }
  // The renderers build theirs one element at a time.
  for (const m of page.matchAll(/genuiEl\('(?:input|textarea|select)',\s*(?:'([^']*)'|([^,)]+))[^)]*\)/g)) {
    const classes = (m[1] ?? '').split(/\s+/).filter(Boolean)
    if (classes.some(c => GENUI_NOT_TEXT.includes(c))) continue
    fields.push({ tag: m[0], classes })
  }
  for (const m of page.matchAll(/createElement\('(?:input|textarea|select)'\)/g)) fields.push({ tag: m[0], classes: [] })
  return fields
}

/** What is wrong with the page's text fields, in words. */
function fieldFaults(page: string): string[] {
  const rules = rulesOf(styleOf(page))
  const faults: string[] = []
  for (const f of fieldsOf(page)) {
    if (f.classes.some(c => FIELD_CLASSES.includes(c))) continue
    if (Object.keys(FIELD_EXCEPTIONS).some(piece => f.tag.includes(piece))) continue
    faults.push(`a text field with no class of the list: ${f.tag.replace(/\s+/g, ' ').slice(0, 110)}`)
  }
  for (const c of FIELD_CLASSES) {
    const shrinks = rules.some(r => r.media === null && r.selector.split(',').some(s => s.trim() === '.' + c) && /(?:^|;)\s*min-width:\s*0\s*(?:;|$)/.test(r.body))
    if (!shrinks) faults.push(`.${c} does not declare min-width: 0`)
  }
  return faults
}

/** A named length of the page in px, or null. */
function pxOf(page: string, name: string): number | null {
  const m = new RegExp(`${name}:\\s*(\\d+(?:\\.\\d+)?)px`).exec(styleOf(page))
  return m ? Number(m[1]) : null
}

/** Widths over a phone's in rules that a phone is given. */
function tooWide(css: string): string[] {
  return rulesOf(css).filter(r => !/min-width:\s*900px/.test(r.media ?? '')).flatMap(r =>
    [...r.body.matchAll(/(?:^|;)\s*((?:min-)?width):\s*([^;]*)/g)]
      .filter(d => [...d[2]!.matchAll(/(\d+(?:\.\d+)?)px/g)].some(n => Number(n[1]) > 360))
      .map(d => `${r.selector} { ${d[1]}: ${d[2]!.trim()} }`))
}

/** The elements standing directly in the first element whose tag holds `opening`: id or first class, and whether hidden. */
function childrenOf(page: string, opening: string): { name: string; hidden: boolean }[] {
  const start = page.indexOf(opening)
  if (start < 0) return []
  const VOID = ['input', 'br', 'img', 'meta', 'link', 'hr', 'path', 'rect', 'circle']
  const out: { name: string; hidden: boolean }[] = []
  let depth = 0
  // A comment is read as one token and passed over, so a tag written inside one opens nothing. The page's text is
  // read, never rewritten: nothing here takes a comment out of it.
  const text = page.slice(page.lastIndexOf('<', start))
  for (const m of text.matchAll(/<!--[\s\S]*?-->|<(\/?)([a-z][a-z0-9]*)\b((?:"[^"]*"|[^">])*)>/gi)) {
    if (m[2] === undefined) continue
    if (m[1]) { depth--; if (depth === 0) break; continue }
    const attrs = m[3]!
    if (depth === 1) out.push({ name: /\bid="([^"]+)"/.exec(attrs)?.[1] ?? '.' + (/\bclass="([^"\s]+)/.exec(attrs)?.[1] ?? m[2]), hidden: /\shidden(?:\s|=|$)/.test(attrs) })
    if (!VOID.includes(m[2]!.toLowerCase()) && !attrs.trimEnd().endsWith('/')) depth++
  }
  return out
}

/** What may always stand in the chat screen, under the top bar (design 8.3). */
const CHAT_KEEPS = ['chatScroll', 'chatDock', 'chatComposer']

describe('the layout rules of the dashboard', () => {
  it('every text field can shrink: it carries a class of the list, and each class declares min-width: 0', () => {
    expect(fieldFaults(dashboardPage())).toEqual([])
    // The reading finds the fields it is about, in the markup, in a script's string and in a renderer's call.
    const tags = fieldsOf(dashboardPage()).map(f => f.tag).join('\n')
    for (const known of ['id="chatInput"', 'id="chatCwd"', 'id="projectsSearch"', 'class="ask-input"', 'name="cron"', "genuiEl('textarea', 'genui-textarea')"]) expect(tags).toContain(known)
  })

  it('the top bar and the message box leave the conversation 80% of a 360 x 702 page', () => {
    const page = dashboardPage()
    const bar = pxOf(page, '--bar-h'), composer = pxOf(page, '--composer-min')
    expect(bar, '--bar-h is a length in px').not.toBeNull()
    expect(composer, '--composer-min is a length in px').not.toBeNull()
    expect((702 - bar! - composer!) / 702).toBeGreaterThanOrEqual(0.8)
    // Named and used, or the sum is about nothing.
    expect(styleOf(page)).toMatch(/height:\s*var\(--bar-h\)/)
    expect(styleOf(page)).toMatch(/min-height:\s*var\(--composer-min\)/)
  })

  it('no rule of the frame or the chat is wider than a phone outside the desk layout', () => {
    for (const part of ['frame.css', 'chat.css']) expect(tooWide(readFileSync(join(DASHBOARD_PAGE_DIR, 'styles', part), 'utf-8')), part).toEqual([])
  })

  it('nothing stands in the chat screen all the time but the conversation, the dock and the message box', () => {
    const standing = childrenOf(dashboardPage(), 'class="chat-container"').filter(c => !c.hidden).map(c => c.name)
    expect(standing).toEqual(CHAT_KEEPS)
    // The conversation is what scrolls in the first; what a turn is doing stands at its end, and only while one runs.
    const inScroll = childrenOf(dashboardPage(), 'id="chatScroll"').filter(c => !c.hidden).map(c => c.name)
    expect(inScroll).toEqual(['chatMessages', 'chatCitations', '.chat-latest'])
  })
})

/** The declarations of the rules outside any @media whose selector is exactly `selector`. */
function plain(css: string, selector: string): string {
  return rulesOf(css).filter(r => r.media === null && r.selector.replace(/\s+/g, ' ') === selector).map(r => r.body.replace(/\s+/g, ' ').trim()).join(' ')
}

/** Rules that make something a finger's height in a narrow window only. */
function narrowOnly(css: string): string[] {
  return rulesOf(css).filter(r => r.media !== null && /max-width:\s*899px/.test(r.media) && !/pointer:\s*coarse/.test(r.media) && /min-height:\s*(var\(--tap\)|4[4-9]px)/.test(r.body)).map(r => r.selector)
}

describe('what is drawn at all', () => {
  const css = styleOf(dashboardPage())
  it('what is hidden is not drawn, whatever a class says of its display', () => {
    expect(plain(css, '[hidden]')).toBe('display: none !important;')
    // Nothing says otherwise with the same force.
    expect(rulesOf(css).filter(r => /display:\s*(?!\s|none)[^;]*!important/.test(r.body)).map(r => r.selector)).toEqual([])
  })
  it('what is the desk\'s only is not drawn on a phone\'s page, nor what is the phone\'s only at the desk', () => {
    expect(plain(css, 'body.remote .desk-only, body:not(.remote) .phone-only')).toBe('display: none !important;')
  })
})

describe('what a finger presses', () => {
  const COARSE = '@media (max-width: 899px), (pointer: coarse)'
  it('is 44 px high for a finger on any width, as in every window under 900 px', () => {
    const css = styleOf(dashboardPage())
    expect(narrowOnly(css)).toEqual([])
    const tall = rulesOf(css).filter(r => r.media === COARSE).map(r => r.selector)
    for (const known of ['.nav', '.proj-tab', '.toggle-row', '.adv-tab-btn', '.chat-line-btn', '#needsYou::after']) expect(tall.some(s => s.includes(known)), known).toBe(true)
    expect(tall.some(s => s.startsWith('button, .btn,'))).toBe(true)
  })
  it('can fail', () => {
    expect(narrowOnly('@media (max-width: 899px) { .a { min-height: var(--tap); } .b { color: red; } }')).toEqual(['.a'])
    expect(narrowOnly(`${COARSE} { .a { min-height: 44px; } }`)).toEqual([])
  })
})

describe('Reset and Apply at the foot of Config', () => {
  it('the part that is see-through takes no press, and what is scrolled to stops above the bar', () => {
    const css = styleOf(dashboardPage())
    // The bar itself is opaque; what fades above it is a drawing.
    expect(plain(css, '.apply-bar')).toContain('background: var(--bg)')
    expect(plain(css, '.apply-bar')).not.toContain('gradient')
    const fade = plain(css, '.apply-bar::before')
    expect(fade).toContain('linear-gradient(transparent')
    expect(fade).toContain('pointer-events: none')
    expect(plain(css, '#tab-config')).toMatch(/scroll-padding-bottom: \d+px/)
  })
})

describe('the rules can fail', () => {
  const page = (style: string, body: string): string => `<style>\n${style}\n</style>\n${body}`
  const all = '.' + FIELD_CLASSES.join(', .') + ' { color: red; min-width: 0; }'

  it('a field with no class, one built in a string, and one built by a renderer', () => {
    expect(fieldFaults(page(all, '<textarea class="field"></textarea><input type="range"><input type="file">'))).toEqual([])
    expect(fieldFaults(page(all, '<input id="a" type="search">'))).toEqual(['a text field with no class of the list: <input id="a" type="search"'])
    expect(fieldFaults(page(all, `x = '<select name="day">' + y`))).toHaveLength(1)
    expect(fieldFaults(page(all, `genuiEl('input', 'other')`))).toHaveLength(1)
    expect(fieldFaults(page(all, `genuiEl('input', cls)`))).toHaveLength(1)
    expect(fieldFaults(page(all, `document.createElement('textarea')`))).toHaveLength(1)
  })
  it('a class of the list that does not shrink, or only on some widths', () => {
    expect(fieldFaults(page(all.replace('min-width: 0', 'min-width: 80px'), ''))).toHaveLength(FIELD_CLASSES.length)
    expect(fieldFaults(page(`@media (max-width: 600px) { ${all} }`, ''))).toHaveLength(FIELD_CLASSES.length)
  })
  it('a width over 360 px, unless it stands in the desk layout', () => {
    expect(tooWide('.a { width: 400px; }')).toEqual(['.a { width: 400px }'])
    expect(tooWide('.a { color: red; min-width: 361px }')).toHaveLength(1)
    expect(tooWide('@media (max-width: 899px) { .a { width: 400px; } }')).toHaveLength(1)
    expect(tooWide('@media (min-width: 900px) { .a { width: 400px; } } .b { max-width: 800px; width: 360px; }')).toEqual([])
  })
  it('one more thing in the chat screen is seen, and a hidden one is not counted', () => {
    const at = '<div class="chat-container"><div id="a"><i></i></div><!-- <p id="no"> --><p class="b c" hidden></p><input id="d"><b></b></div><p id="after"></p>'
    expect(childrenOf(at, 'class="chat-container"')).toEqual([{ name: 'a', hidden: false }, { name: '.b', hidden: true }, { name: 'd', hidden: false }, { name: '.b', hidden: false }])
  })
})
