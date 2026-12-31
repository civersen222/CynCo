/**
 * How what CynCo draws inside an answer fits the page: the RenderUI views, the 3D view, the enlarged picture and an
 * answer's markdown. Read from the style text, as `guards/dashboardLayoutRules.test.ts` reads the frame's; what a
 * browser makes of it is looked at in pictures (`scripts/dashboard-preview.ts`).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { DASHBOARD_PAGE_DIR } from '../helpers/dashboardPage.js'

const PARTS = ['genui-surface.css', 'genui-components.css', 'markdown.css']
const read = (folder: string, part: string): string => readFileSync(join(DASHBOARD_PAGE_DIR, folder, part), 'utf-8').replace(/\r\n/g, '\n')
const css = PARTS.map(p => read('styles', p)).join('\n').replace(/\/\*[\s\S]*?\*\//g, '')

/** The body of the `@media` block that begins with `head`, or of a rule. */
function blockOf(text: string, head: string): string {
  const start = text.indexOf(head)
  expect(start, head).toBeGreaterThan(-1)
  let depth = 0
  for (let i = text.indexOf('{', start); i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return text.slice(text.indexOf('{', start) + 1, i)
  }
  throw new Error('a block that does not end: ' + head)
}
/** What the rules whose selector list holds exactly `selector` declare, later rules last. */
const declared = (text: string, selector: string): string =>
  [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1]!.split(/,(?![^(]*\))/).some(s => s.trim() === selector)).map(m => m[2]!.trim()).join(' ')

describe('the look of what is drawn in an answer', () => {
  it('writes no colour out but the tones, which stand in one place', () => {
    const tones = blockOf(css, ':root')
    const rest = css.replace(tones, '')
    // The one other: what darkens the page behind an enlarged picture.
    expect(rest.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi)).toEqual(['rgba(0, 0, 0, .8)'])
    for (const name of new Set([...css.matchAll(/var\((--[a-z0-9-]+)\)/g)].map(m => m[1]!))) {
      expect(read('styles', 'tokens.css') + tones, `${name} is not a variable of the page`).toContain(`${name}:`)
    }
  })

  it('a chart is not drawn as an icon: the frame gives every svg an outline, and a chart takes it off', () => {
    expect(read('styles', 'frame.css')).toMatch(/\.app svg \{[^}]*stroke: currentColor/)
    // Two classes, so it wins over `.app svg` whatever the order of the parts.
    expect(declared(css, '.app .genui-svg')).toMatch(/fill: currentColor; stroke: none/)
    for (const mark of ['genui-tick', 'genui-gridline', 'genui-axis', 'genui-slice']) {
      expect(declared(css, `.genui-svg .${mark}`), mark).toMatch(/(?:fill|stroke): var\(--/)
      expect(read('scripts', 'genui-core.js') + read('scripts', 'genui-renderers.js')).toContain(`'class': '${mark}'`)
    }
  })

  it('a wide table scrolls in its box, and its columns do not shrink to a letter', () => {
    expect(declared(css, '.genui-table-wrap')).toContain('overflow-x: auto')
    expect(declared(css, '.genui-table td')).toContain('overflow-wrap: break-word')
    for (const at of ['.chat-msg-assistant', '.genui-md']) {
      expect(declared(css, `${at} table`)).toMatch(/display: block;[^}]*max-width: 100%;[^}]*overflow-x: auto/)
      expect(declared(css, `${at} td`)).toContain('overflow-wrap: break-word')
    }
  })

  it('under 900 px, and for a finger on any width, everything a view lets one press is a finger high', () => {
    const phone = blockOf(read('styles', 'genui-components.css'), '@media (max-width: 899px), (pointer: coarse)')
    // A rule of a class with a height of its own wins over the page's `button { min-height }`, so each is named here.
    for (const pressed of ['.genui-btn', '.genui-model-btn', '.genui-ed-btn', '.genui-image-load', '.genui-lightbox-btn', '.genui-chip', '.genui-tab', '.genui-section-toggle',
      '.genui-list-btn', '.genui-issues-btn', '.genui-ed-row span', '.genui-option', '.genui-chips .genui-option', '.genui-check', '.genui-switch', '.genui-range', '.genui-link']) {
      expect(declared(phone, pressed), pressed).toContain('min-height: var(--tap)')
    }
    // And no button of a renderer has a class that is not one of them.
    const known = [...phone.matchAll(/\.(genui-[a-z-]+)/g)].map(m => m[1]!)
    const js = ['genui-pictures.js', 'genui-renderers.js', 'genui-surfaces.js', 'model3d-view.js', 'model3d-parts.js', 'model3d-edit-panel.js'].map(p => read('scripts', p)).join('\n')
    const buttons = [...js.matchAll(/genuiEl\('button', '([^' ]+)/g)].map(m => m[1]!)
    expect(buttons.length).toBeGreaterThan(10)
    for (const b of buttons) if (b !== 'genui-image-open') expect(known, b).toContain(b)
  })

  it('a slider of a view is its own, and not one of Config\'s stretched over a finger\'s height', () => {
    // `input[type="range"]` counts as one class and one element; a rule of one class loses to it.
    const track = declared(css, '.genui-field .genui-range')
    expect(track).toContain('background: none')
    expect(track).toContain('appearance: none')
    expect(declared(css, '.genui-field .genui-range::-webkit-slider-thumb')).toContain('background: var(--accent)')
  })

  it('the enlarged picture gives way to its words and its buttons', () => {
    expect(declared(css, '.genui-lightbox-img')).toMatch(/flex: 0 1 auto; min-height: 0/)
    expect(declared(css, '.genui-lightbox-actions')).toContain('flex: none')
  })
})
