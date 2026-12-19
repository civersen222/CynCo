// Whether a text is XML a browser opens, read strictly: one root, every element closed in order, every
// attribute quoted and given once, no bare & or <. Enough for the charts of this benchmark; a document type is
// taken in front of the root (SVG 1.1 has one) and entities of its own are refused, since nothing here needs them.
const NAME = '[A-Za-z_][\\w.:-]*'
const ENTITY = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/
const plain = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

/** `{ root, all }`, every element with its name, attributes, own text and the element it stands in; or `{ error }`. */
export function parseXml(text) {
  const all = [], open = []
  let root = null, at = 0
  const fail = (why) => ({ error: `${why} (line ${text.slice(0, at).split('\n').length})` })
  text = text.replace(/^\uFEFF/, '')
  const token = new RegExp(`<!--(?:(?!--)[\\s\\S])*-->|<\\?[\\s\\S]*?\\?>|<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|<(/?)(${NAME})((?:\\s+${NAME}\\s*=\\s*(?:"[^"<]*"|'[^'<]*'))*)\\s*(/?)>|[^<]+`, 'y')
  const doctype = /<!DOCTYPE\s[^\[>]*>/y
  let typed = false
  while (at < text.length) {
    if (!root && !typed && text.startsWith('<!DOCTYPE', at)) {
      doctype.lastIndex = at
      const type = doctype.exec(text)
      if (type) { typed = true; at += type[0].length; continue }
    }
    token.lastIndex = at
    const m = token.exec(text)
    if (!m) return fail(`not XML at "${text.slice(at, at + 30).split('\n')[0]}"`)
    const [whole, cdata, closing, name, attributes, empty] = m
    if (name === undefined) {
      if (whole.startsWith('<!--') || whole.startsWith('<?')) { at += whole.length; continue }
      if (cdata === undefined && ENTITY.test(whole)) return fail('a bare &')
      if (open.length) open.at(-1).text += cdata ?? plain(whole)
      else if (whole.trim()) return fail('text outside the root')
    } else if (closing) {
      if (attributes || empty || open.pop()?.name !== name) return fail(`</${name}> closes nothing that is open`)
    } else {
      if (!open.length && root) return fail('a second root')
      const attrs = {}
      for (const [, key, a, b] of attributes.matchAll(new RegExp(`(${NAME})\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'g'))) {
        if (key in attrs) return fail(`${key} is given twice`)
        if (ENTITY.test(a ?? b)) return fail('a bare &')
        attrs[key] = plain(a ?? b)
      }
      const element = { name, attrs, text: '', parent: open.at(-1) ?? null }
      all.push(element)
      root ??= element
      if (!empty) open.push(element)
    }
    at += whole.length
  }
  if (open.length) return fail(`<${open.at(-1).name}> is not closed`)
  return root ? { root, all } : fail('no element')
}
