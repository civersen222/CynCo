import { describe, it, expect } from 'bun:test'
import { pageToText, looksLikeHtml, looksLikeHumanCheck, decodeEntities, MAX_PAGE_CHARS } from '../../research/pageText.js'

const PAGE = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"><title>Sheet-Pan Chicken &amp; Radishes | Serious Eats</title>
<script>window.dataLayer = [{ "secret": "tracking" }];</script>
<style>.nav { color: red }</style>
</head><body>
<nav><a href="/recipes">Recipes</a><a href="/login">Sign in</a></nav>
<header><div class="logo">Serious Eats</div></header>
<main>
<article>
<h1>Sheet-Pan Chicken Thighs</h1>
<p>Roast the thighs at <b>450&deg;F</b> until the skin is crisp&hellip; about 35&nbsp;minutes.</p>
<ul><li>8 chicken thighs</li><li>1 bunch radishes</li></ul>
<table><tr><th>Step</th><th>Time</th></tr><tr><td>Roast</td><td>35 min</td></tr></table>
<p>See also <a href="/brining?x=1&amp;y=2">our guide to brining</a>.</p>
<p>${'The skin crisps because the fat renders slowly on the hot pan. '.repeat(8)}</p>
</article>
</main>
<aside>Subscribe to our newsletter</aside>
<footer>Copyright 2026</footer>
<script>trackPageView()</script>
</body></html>`

describe('pageToText', () => {
  it('gives the article, not the head: no script, no style, no navigation, no footer', () => {
    const { title, text } = pageToText(PAGE)
    expect(title).toBe('Sheet-Pan Chicken & Radishes | Serious Eats')
    expect(text).toContain('# Sheet-Pan Chicken Thighs')
    expect(text).toContain('Roast the thighs at 450°F until the skin is crisp... about 35 minutes.')
    expect(text).toContain('- 8 chicken thighs')
    expect(text).toContain('Roast | 35 min')
    for (const gone of ['dataLayer', 'tracking', 'color: red', 'Sign in', 'newsletter', 'Copyright', 'trackPageView', '<', 'DOCTYPE']) {
      expect(text).not.toContain(gone)
    }
  })

  it('starts with the page content, so a cut after a few thousand characters still holds it', () => {
    const { text } = pageToText(PAGE)
    expect(text.indexOf('Sheet-Pan Chicken Thighs')).toBeLessThan(5)
  })

  it('keeps link addresses only when asked, made absolute', () => {
    expect(pageToText(PAGE).text).toContain('See also our guide to brining.')
    const linked = pageToText(PAGE, { links: true, baseUrl: 'https://www.seriouseats.com/sheet-pan' }).text
    expect(linked).toContain('our guide to brining (https://www.seriouseats.com/brining?x=1&y=2)')
  })

  it('drops links that lead nowhere a fetch could go', () => {
    const html = '<body><p><a href="javascript:alert(1)">run</a> <a href="#top">top</a> <a href="mailto:a@b.c">mail</a> <a>bare</a></p></body>'
    const text = pageToText(html, { links: true, baseUrl: 'https://example.com/' }).text
    expect(text).toBe('run top mail bare')
  })

  it('keeps the whole body when the page marks no main part', () => {
    const { text } = pageToText('<html><body><div id="specs"><h2>Display</h2><p>6.78 inches</p></div><footer>x</footer></body></html>')
    expect(text).toBe('# Display\n\n6.78 inches')
  })

  it('keeps the body when <main> is an empty shell a script would have filled', () => {
    const html = `<body><main><div id="root"></div></main><div><p>${'Real words outside the shell. '.repeat(20)}</p></div></body>`
    expect(pageToText(html).text).toContain('Real words outside the shell.')
  })

  it('a script that is never closed takes the rest of the page, and does not hang', () => {
    const hostile = '<body><p>before</p>' + '<script>x'.repeat(20000) + '<!--'.repeat(20000)
    const t0 = Date.now()
    expect(pageToText(hostile).text).toBe('before')
    expect(Date.now() - t0).toBeLessThan(2000)
  })

  it('a "<!--" inside a script is not a comment: the page after it is still read', () => {
    // Found live on 2026-12-08: a real page came back with no text at all for this.
    const html = '<body><script>var open = "<!--"; go()</script><p>The trade-in terms follow.</p><!-- a real comment <script> --><p>Second paragraph.</p></body>'
    expect(pageToText(html).text).toBe('The trade-in terms follow.\n\nSecond paragraph.')
  })

  it('a <title> written inside a comment or a script is not the title', () => {
    const html = '<html><head><!-- <title>the generic default</title> is overwritten below --><script>var t = "<title>nope</title>"</script><title>The real title</title></head><body><p>Words.</p></body></html>'
    expect(pageToText(html)).toEqual({ title: 'The real title', text: 'Words.' })
  })

  it('an element without its closing tag loses only its opening tag, thousands of them in one pass', () => {
    expect(pageToText('<body><p>one</p><embed src="x.swf"><svg><p>two</p><aside><p>three</p></body>').text).toBe('one\n\ntwo\n\nthree')
    const hostile = '<body><p>before</p>' + '<svg><aside><nav><dialog>'.repeat(20000) + '<p>after</p></body>'
    const t0 = Date.now()
    expect(pageToText(hostile).text).toBe('before\n\nafter')
    expect(Date.now() - t0).toBeLessThan(2000)
  })

  it('unclosed links by the thousand are linear too', () => {
    const hostile = '<body>' + '<a href="/x">t '.repeat(30000) + '</body>'
    const t0 = Date.now()
    pageToText(hostile, { links: true, baseUrl: 'https://example.com/' })
    expect(Date.now() - t0).toBeLessThan(2000)
  })

  // F307: the scans were linear only while every tag had its `>`. A `<a ` that never ends was scanned to the end of
  // the page from each of its thousands of openers (60 KB took 0.9 s, measured 2026-12-08; the 2 MB bound would have
  // held the engine's event loop for minutes), and so were a bare `<`, a `<main ` or `<title ` that never ends, the
  // closing tags left once every `>` was removed with the navigation, and one long table row's trailing bars.
  it.each([
    ['opening tags that never end', '<html><body><p>before</p>' + '<a '.repeat(40000)],
    ['a marked main part whose tag never ends', '<html><body><p>before</p>' + '<main '.repeat(30000)],
    ['titles that never end', '<html>' + '<title '.repeat(30000)],
    ['a "<" that starts no tag, by the thousand', '<html><body><p>before</p>' + '< '.repeat(80000)],
    ['closing tags that never end, once the navigation took every ">" with it', '<html><body>' + ('<nav>x</nav' + ' '.repeat(20)).repeat(15000)],
    ['one table row of empty cells and then a word', '<html><body><table><tr>' + '<td></td>'.repeat(60000) + 'x</tr></table>'],
  ])('%s: the page is still read in one pass (F307)', (_name, page) => {
    const t0 = Date.now()
    pageToText(page, { links: true, baseUrl: 'https://example.com/' })
    expect(Date.now() - t0).toBeLessThan(2000)
  })

  it('a page cut in the middle of a tag ends with its last words, not with half a tag (F307)', () => {
    const cut = '<body><p>Last words.</p><a class="more" href="https://example.com/a-very-long-addr'
    expect(pageToText(cut).text).toBe('Last words.')
    expect(pageToText(cut, { links: true, baseUrl: 'https://example.com/' }).text).toBe('Last words.')
    expect(pageToText('<html><head><title>Half a tit').title).toBe('Half a tit')
    expect(pageToText('<html><head><title class="x').title).toBe('')
  })

  it('a "<" that starts no tag is text, as in a browser (F307)', () => {
    expect(pageToText('<body><p>when 1 < 2 and 3 > 2, x <3 y</p></body>').text).toBe('when 1 < 2 and 3 > 2, x <3 y')
  })

  it('a table row keeps the bars between its cells and loses the ones after its last', () => {
    expect(pageToText('<body><table><tr><td>Roast</td><td>35 min</td><td></td><td> </td></tr><tr><td>a | b |</td></tr></table></body>').text).toBe('Roast | 35 min\n\na | b')
  })

  it('reads no more than its bound of a huge page', () => {
    const huge = '<body><p>start</p>' + 'x'.repeat(MAX_PAGE_CHARS + 5000) + '<p>THE END</p></body>'
    expect(pageToText(huge).text).not.toContain('THE END')
  })
})

describe('decodeEntities', () => {
  it('decodes named and numbered entities and never yields a control character', () => {
    expect(decodeEntities('a &amp; b &#39;c&#x27; &lt;d&gt; &unknown; &#0; &#10;')).toBe("a & b 'c' <d> &unknown;    ")
  })
})

describe('looksLikeHtml', () => {
  it('goes by the content type first, then by the first bytes', () => {
    expect(looksLikeHtml('{"a":1}', 'application/json')).toBe(false)
    expect(looksLikeHtml('<html><body>x</body></html>', 'application/json')).toBe(false)
    expect(looksLikeHtml('plain words', 'text/html; charset=utf-8')).toBe(true)
    expect(looksLikeHtml('<!DOCTYPE html><html>', null)).toBe(true)
    expect(looksLikeHtml('{ "@context": [] }', null)).toBe(false)
  })
})

describe('looksLikeHumanCheck', () => {
  it('knows the pages that ask for a person', () => {
    expect(looksLikeHumanCheck('Unfortunately, bots use DuckDuckGo too. Please complete the following challenge to confirm this search was made by a human.')).toBe(true)
    expect(looksLikeHumanCheck('Our systems have detected unusual traffic from your computer network.')).toBe(true)
    expect(looksLikeHumanCheck('Verifying you are human. This may take a few seconds.')).toBe(true)
  })
  it('an ordinary page is not one', () => {
    expect(looksLikeHumanCheck('Sheet-pan chicken thighs with radishes. Roast at 450 degrees.')).toBe(false)
  })
})
