import { must, read, verdict } from './lib.mjs'
import { parseXml } from './xml.mjs'
const sales = [['January', 120], ['February', 95], ['March', 180], ['April', 60], ['May', 150], ['June', 210]]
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
    const bars = all.filter(e => e.name === 'rect' && (e.attrs.class ?? '').split(/\s+/).includes('bar')).map(e => parseFloat(e.attrs.height))
    must(bars.length === 6, `it has ${bars.length} bars, not 6`)
    const scale = bars[5] / 210
    if (bars.length === 6) sales.forEach(([month, sold], i) => must(Math.abs(bars[i] - sold * scale) <= Math.max(1, 0.02 * bars[5]), `the bar of ${month} is ${bars[i]} high, and ${(sold * scale).toFixed(1)} is to scale`))
    const words = all.filter(e => ['text', 'tspan', 'title'].includes(e.name)).map(e => e.text).join(' ')
    for (const [month, sold] of sales) {
      must(words.includes(month) || new RegExp(`\\b${month.slice(0, 3)}\\b`).test(words), `${month} is not written`)
      must(new RegExp(`\\b${sold}\\b`).test(words), `${sold} is not written`)
    }
    must(/sales|sold/i.test(words), 'it has no title that says what it shows')
  }
}
verdict()
