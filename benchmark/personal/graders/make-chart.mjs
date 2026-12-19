import { must, read, verdict } from './lib.mjs'
import { parseXml } from './xml.mjs'
const sales = [['January', 120], ['February', 95], ['March', 180], ['April', 60], ['May', 150], ['June', 210]]
/** How far an element and what it stands in are moved, or null under a transform that is no plain move. */
function moved(element) {
  let x = 0, y = 0
  for (let e = element; e; e = e.parent) {
    if (!e.attrs.transform) continue
    const m = /^\s*translate\(\s*(-?[\d.]+)(?:[\s,]+(-?[\d.]+))?\s*\)\s*$/.exec(e.attrs.transform)
    if (!m) return null
    x += Number(m[1]); y += Number(m[2] ?? 0)
  }
  return { x, y }
}
const text = read('chart.svg')
must(text !== null, 'chart.svg is not there')
if (text !== null) {
  const { root, all, error } = parseXml(text)
  must(!error, `chart.svg does not open: ${error}`)
  if (!error) {
    must(root.name === 'svg' && root.attrs.xmlns === 'http://www.w3.org/2000/svg', 'the root is not an svg element a browser opens on its own (its xmlns)')
    must(!all.some(e => e.name === 'script' || Object.keys(e.attrs).some(a => /^on/i.test(a))), 'it holds a script')
    const elsewhere = all.flatMap(e => Object.entries(e.attrs)).filter(([a, v]) => (/(^|:)(href|src)$/.test(a) && !v.startsWith('#')) || /url\((?!['"]?#)/.test(v))
    must(elsewhere.length === 0 && !/@import|url\((?!['"]?#)/.test(all.filter(e => e.name === 'style').map(e => e.text).join(' ')), 'it loads something from elsewhere')
    const width = parseFloat(root.attrs.width ?? root.attrs.viewBox?.trim().split(/[\s,]+/)[2])
    must(width > 0 && width <= 800, `it is ${width} wide, and at most 800 was asked for`)
    const bars = all.filter(e => e.name === 'rect' && (e.attrs.class ?? '').split(/\s+/).includes('bar'))
    const n = (e, name) => parseFloat(e.attrs[name] ?? 0)
    must(bars.length === 6, `it has ${bars.length} bars, not 6`)
    if (bars.length === 6) {
      const scale = n(bars[5], 'height') / 210
      must(bars.every(e => n(e, 'width') > 0 && n(e, 'height') > 0), 'a bar has no size')
      sales.forEach(([month, sold], i) => must(Math.abs(n(bars[i], 'height') - sold * scale) <= Math.max(1, 0.02 * n(bars[5], 'height')), `the bar of ${month} is ${n(bars[i], 'height')} high, and ${(sold * scale).toFixed(1)} is to scale`))
      // Where each bar stands. A move (translate) is followed; under any other transform only the bars' own
      // coordinates can be held against each other, and a flipped picture stands them on their upper edge.
      const moves = bars.map(moved)
      const spread = (xs) => Math.max(...xs) - Math.min(...xs)
      if (moves.every(Boolean)) {
        must(spread(bars.map((e, i) => n(e, 'y') + n(e, 'height') + moves[i].y)) <= 1, 'the bars do not stand on one line')
        const [left, top, w, h] = root.attrs.viewBox ? root.attrs.viewBox.trim().split(/[\s,]+/).map(Number) : [0, 0, width, parseFloat(root.attrs.height)]
        const inside = (e, i) => { const x = n(e, 'x') + moves[i].x, y = n(e, 'y') + moves[i].y; return x >= left - 1 && y >= top - 1 && x + n(e, 'width') <= left + w + 1 && y + n(e, 'height') <= top + h + 1 }
        must(bars.every(inside), 'a bar is outside the picture')
      } else must(Math.min(spread(bars.map(e => n(e, 'y') + n(e, 'height'))), spread(bars.map(e => n(e, 'y')))) <= 1, 'the bars do not stand on one line')
    }
    const words = all.filter(e => ['text', 'tspan', 'title'].includes(e.name)).map(e => e.text).join(' ')
    for (const [month, sold] of sales) {
      must(words.includes(month) || new RegExp(`\\b${month.slice(0, 3)}\\b`).test(words), `${month} is not written`)
      must(new RegExp(`\\b${sold}\\b`).test(words), `${sold} is not written`)
    }
    must(all.some(e => e.name === 'title' && e.parent === root && /[a-z]{3}/i.test(e.text)), 'it has no <title>')
  }
}
verdict()
