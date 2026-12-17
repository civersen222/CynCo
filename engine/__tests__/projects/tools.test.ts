import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync, readdirSync, realpathSync, symlinkSync, linkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createProject, readFileIndex, readJournal } from '../../projects/layout.js'
import { ingestFile } from '../../projects/ingest.js'
import { projectSearchTool, saveArtifactTool, addToKnowledgeTool, lookAtTool, setProjectToolContext, setProjectFetch } from '../../projects/tools.js'
import { fetchPage, resetKeptPages } from '../../tools/impl/webFetch.js'
import { isWrongPathAnswer } from '../../tools/impl/pathHint.js'
import { ALL_TOOLS, getToolByName } from '../../tools/registry.js'
import type { EmbedClient } from '../../index/embedClient.js'
import { PNG } from 'pngjs'
import { imageDimensions } from '../../vision/imageSize.js'

class StubEmbed { async embed() { return new Array(768).fill(0.01) } async embedQuery(t: string) { return this.embed() } async embedBatch(ts: string[]) { return ts.map(() => new Array(768).fill(0.01)) } get modelName() { return 'stub' } }
let home: string, slug: string, dir: string
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'cynco-tools-'))
  slug = createProject(home, { name: 'T' }).slug
  dir = join(home, slug)
  setProjectToolContext({ home, slug, embed: new StubEmbed() as unknown as EmbedClient, embedModel: 'stub' })
  writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n\nEpoxy resin needs a day to cure.\n', 'utf8')
  await ingestFile({ home, embed: new StubEmbed() as unknown as EmbedClient, embedModel: 'stub' }, slug, 'knowledge', 'a.md', 'pasted')
})
afterEach(() => { setProjectToolContext(null); setProjectFetch(null); resetKeptPages(); rmSync(home, { recursive: true, force: true }) })

describe('registry', () => {
  it('registers the four tools as extended auto tools', () => {
    for (const n of ['ProjectSearch', 'SaveArtifact', 'AddToKnowledge', 'LookAt']) {
      const t = getToolByName(n)!
      expect(t).toBeTruthy(); expect(t.tier).toBe('auto'); expect(t.core).toBe(false)
    }
    expect(ALL_TOOLS.filter(t => ['ProjectSearch', 'SaveArtifact', 'AddToKnowledge', 'LookAt'].includes(t.name))).toHaveLength(4)
  })
})

describe('ProjectSearch', () => {
  it('returns one line per hit, scoped to the project', async () => {
    const r = await projectSearchTool.execute({ query: 'epoxy cure' }, dir)
    expect(r.isError).toBe(false)
    expect(r.output).toMatch(/T › knowledge\/a\.md › A \(1\): Epoxy resin needs a day to cure\./)
  })
  it('refuses outside a project session by name', async () => {
    setProjectToolContext(null)
    const r = await projectSearchTool.execute({ query: 'x' }, dir)
    expect(r).toEqual({ output: 'ProjectSearch is only available inside a project chat.', isError: true })
  })
})

describe('LookAt (F191: the text-only model asks the image box a question about a picture)', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
  function withAsk() {
    const asks: Array<{ bytes: Uint8Array; mime: string; question: string }> = []
    setProjectToolContext({ home, slug, embed: null, embedModel: 'none', ask: async (bytes, mime, question) => { asks.push({ bytes, mime, question }); return { ok: true, answer: 'The second item, "Resume", is highlighted.', model: 'qwen3-vl:8b-instruct', ms: 1234 } } })
    writeFileSync(join(dir, 'knowledge', 'shot.png'), png)
    return asks
  }
  it('refuses outside a project session by name', async () => {
    setProjectToolContext(null)
    expect(await lookAtTool.execute({ file: 'knowledge/shot.png', question: 'q' }, dir)).toEqual({ output: 'LookAt is only available inside a project chat.', isError: true })
  })
  it('without an image box it says so, naming the switch', async () => {
    writeFileSync(join(dir, 'knowledge', 'shot.png'), png)
    const r = await lookAtTool.execute({ file: 'knowledge/shot.png', question: 'q' }, dir)
    expect(r).toEqual({ output: 'LookAt: no image box is configured (LOCALCODE_VISION_URL unset); pictures cannot be read in this chat.', isError: true })
  })
  it('asks the box the question about the project picture and returns the answer with the box\'s name and time', async () => {
    const asks = withAsk()
    const r = await lookAtTool.execute({ file: 'knowledge/shot.png', question: 'which item is selected?' }, dir)
    expect(r.isError).toBe(false)
    expect(r.output).toBe('The second item, "Resume", is highlighted.\n(image box, qwen3-vl:8b-instruct, 1.2 s)')
    expect(asks).toHaveLength(1)
    expect(Array.from(asks[0].bytes)).toEqual(Array.from(png)); expect(asks[0].mime).toBe('image/png'); expect(asks[0].question).toBe('which item is selected?')
  })
  it('a bare file name means knowledge/; artifacts/ is allowed too', async () => {
    const asks = withAsk()
    writeFileSync(join(dir, 'artifacts', 'render.jpg'), png)
    expect((await lookAtTool.execute({ file: 'shot.png', question: 'q' }, dir)).isError).toBe(false)
    expect((await lookAtTool.execute({ file: 'artifacts/render.jpg', question: 'q' }, dir)).isError).toBe(false)
    expect(asks.map(a => a.mime)).toEqual(['image/png', 'image/jpeg'])
  })
  it('refuses a path outside the project, a file that is not a picture, a missing file and an empty question — without calling the box', async () => {
    const asks = withAsk()
    expect(await lookAtTool.execute({ file: '../elsewhere/x.png', question: 'q' }, dir)).toEqual({ output: 'LookAt: the file must be a picture inside this project folder.', isError: true })
    expect(await lookAtTool.execute({ file: 'knowledge/a.md', question: 'q' }, dir)).toEqual({ output: 'LookAt: knowledge/a.md is not a picture (.png, .jpg, .jpeg, .webp, .gif).', isError: true })
    const missing = await lookAtTool.execute({ file: 'knowledge/missing.png', question: 'q' }, dir)
    expect(missing.isError).toBe(true); expect(missing.output.split('\n')[0]).toBe('LookAt: knowledge/missing.png is not in this project.')
    expect(await lookAtTool.execute({ file: 'knowledge/shot.png', question: '  ' }, dir)).toEqual({ output: 'LookAt: question is required.', isError: true })
    expect(asks).toEqual([])
  })
  /** A flat PNG of the given size (the zoom decides by pixel count, not content). */
  function flatPng(w: number, h: number): Uint8Array {
    const png = new PNG({ width: w, height: h }); png.data.fill(200); return new Uint8Array(PNG.sync.write(png))
  }
  it('zoom auto: a picture larger than the box keeps is cut into tiles, each asked the question with its place named; the answers come back labelled (F192)', async () => {
    const asks = withAsk()
    writeFileSync(join(dir, 'knowledge', 'wide.png'), flatPng(2200, 2000))  // 4.4 MP > BOX_MAX_PIXELS
    const r = await lookAtTool.execute({ file: 'knowledge/wide.png', question: 'which boxes are ticked?' }, dir)
    expect(r.isError).toBe(false)
    expect(asks.map(a => a.mime)).toEqual(['image/jpeg', 'image/jpeg'])
    expect(asks[0].question).toContain('which boxes are ticked?'); expect(asks[0].question).toMatch(/top half of a larger picture/)
    expect(asks[1].question).toMatch(/bottom half of a larger picture/)
    expect(imageDimensions(asks[0].bytes)).toEqual({ width: 2200, height: 1040 })
    expect(r.output).toMatch(/^Looked closely: 2 tiles \(top half, bottom half\), each answered for its part\./)
    expect(r.output).toContain('[top half] The second item'); expect(r.output).toContain('[bottom half] The second item')
    expect(r.output).toMatch(/\(image box, qwen3-vl:8b-instruct, 2\.5 s total\)$/)
  })
  it('zoom auto leaves a small picture whole; zoom off keeps one look of a large one; zoom on tiles anyway', async () => {
    const asks = withAsk()
    writeFileSync(join(dir, 'knowledge', 'wide.png'), flatPng(2200, 2000))
    expect((await lookAtTool.execute({ file: 'knowledge/shot.png', question: 'q' }, dir)).output).not.toContain('Looked closely')
    expect(asks).toHaveLength(1)
    const off = await lookAtTool.execute({ file: 'knowledge/wide.png', question: 'q', zoom: 'off' }, dir)
    expect(off.output).not.toContain('Looked closely'); expect(asks).toHaveLength(2); expect(asks[1].mime).toBe('image/png')
    const on = await lookAtTool.execute({ file: 'knowledge/shot.png', question: 'q', zoom: 'on' }, dir)
    expect(on.output).not.toContain('Looked closely')  // too small to cut: one tile is the whole picture
    expect(asks).toHaveLength(3)
  })
  it('a tile the box refuses is reported in its place; the other tiles still answer', async () => {
    let n = 0
    setProjectToolContext({ home, slug, embed: null, embedModel: 'none', ask: async () => (++n === 1 ? { ok: false, reason: 'image box did not answer: HTTP 503' } : { ok: true, answer: 'Two ticked.', model: 'm', ms: 1000 }) })
    writeFileSync(join(dir, 'knowledge', 'wide.png'), flatPng(2200, 2000))
    const r = await lookAtTool.execute({ file: 'knowledge/wide.png', question: 'q' }, dir)
    expect(r.isError).toBe(false)
    expect(r.output).toContain('[top half] image box did not answer: HTTP 503')
    expect(r.output).toContain('[bottom half] Two ticked.')
  })
  it('a box that does not answer is the reason, as an error', async () => {
    setProjectToolContext({ home, slug, embed: null, embedModel: 'none', ask: async () => ({ ok: false, reason: 'image box did not answer: HTTP 503' }) })
    writeFileSync(join(dir, 'knowledge', 'shot.png'), png)
    expect(await lookAtTool.execute({ file: 'knowledge/shot.png', question: 'q' }, dir)).toEqual({ output: 'LookAt: image box did not answer: HTTP 503', isError: true })
  })
})

describe('LookAt on a chat model that sees (F334: the picture is shown to the model itself)', () => {
  const flat = (w: number, h: number): Uint8Array => { const p = new PNG({ width: w, height: h }); p.data.fill(200); return new Uint8Array(PNG.sync.write(p)) }
  /** A chat whose model sees; `box` adds an image box that records what it is asked. */
  function seeing(box = false) {
    const asks: string[] = []
    setProjectToolContext({ home, slug, embed: null, embedModel: 'none', sees: () => true, ...(box ? { ask: async (_b: Uint8Array, mime: string, q: string) => { asks.push(`${mime} ${q}`); return { ok: true as const, answer: 'A cat.', model: 'box', ms: 900 } } } : {}) })
    return asks
  }
  const put = (rel: string, bytes: Uint8Array) => { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), bytes) }

  it('a render the chat made anywhere in the project is shown whole, with no image box at all, and the answer says so', async () => {
    seeing()
    const bytes = flat(64, 36)
    put('tools/render/frame-0720.png', bytes)
    const r = await lookAtTool.execute({ file: 'tools/render/frame-0720.png', question: 'is the hair dark?' }, dir)
    expect(r.isError).toBe(false)
    expect(r.output).toBe('tools/render/frame-0720.png (64x36) is shown to you with this answer. Look at it yourself and answer your question: is the hair dark?')
    expect(r.pictures).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(bytes).toString('base64') } }])
  })
  it('the full path the shell works with, with either slash, is the same picture; a bare name is still looked for in knowledge/ first', async () => {
    seeing()
    put('tools/out/a.png', flat(8, 8)); put('knowledge/b.png', flat(4, 4)); put('b.png', flat(2, 2))
    const full = join(dir, 'tools', 'out', 'a.png')
    for (const file of [full, full.replace(/\\/g, '/'), './tools/out/a.png']) {
      const r = await lookAtTool.execute({ file, question: 'q' }, dir)
      expect(r.output, file).toMatch(/^tools\/out\/a\.png \(8x8\) is shown to you/)
    }
    expect((await lookAtTool.execute({ file: 'b.png', question: 'q' }, dir)).output).toMatch(/^knowledge\/b\.png \(4x4\)/)
  })
  it('refuses what is not this project\'s picture: a climb, another drive, the project\'s own history and index, a file that is not there', async () => {
    seeing()
    put('.git/x.png', flat(2, 2)); put('.cynco/x.png', flat(2, 2))
    const refused = { output: 'LookAt: the file must be a picture inside this project folder.', isError: true }
    for (const file of ['../elsewhere/x.png', 'tools/../../x.png', 'D:/DCIM/x.png', '/etc/x.png', '.git/x.png', '.cynco/x.png', join(home, 'other', 'x.png')]) {
      expect(await lookAtTool.execute({ file, question: 'q' }, dir), file).toEqual(refused)
    }
    // A guessed path is answered with what the folder holds, and is the model's guess, not the tool failing (F178's rule).
    put('tools/render/frame-0720.png', flat(2, 2))
    const none = await lookAtTool.execute({ file: 'tools/render/frame-720.png', question: 'q' }, dir)
    expect(none.isError).toBe(true)
    expect(none.output).toMatch(/^LookAt: tools\/render\/frame-720\.png is not in this project\.\nError: file not found: .*frame-720\.png\nDid you mean: frame-0720\.png\?\n.*contains: frame-0720\.png/s)
    expect(isWrongPathAnswer('LookAt', none.output, true)).toBe(true)
    expect(isWrongPathAnswer('LookAt', 'LookAt: image box did not answer: HTTP 503', true)).toBe(false)
    expect(isWrongPathAnswer('LookAt', 'LookAt: the file must be a picture inside this project folder.', true)).toBe(false)
    expect(await lookAtTool.execute({ file: 'tools/notes.txt', question: 'q' }, dir)).toEqual({ output: 'LookAt: tools/notes.txt is not a picture (.png, .jpg, .jpeg, .webp, .gif).', isError: true })
  })
  it('zoom on: a large picture comes in close-up pieces, in order and named; a small one stays whole', async () => {
    seeing()
    put('knowledge/wide.png', flat(2200, 2000))  // 4.4 MP: two bands
    const r = await lookAtTool.execute({ file: 'knowledge/wide.png', question: 'which boxes are ticked?', zoom: 'on' }, dir)
    expect(r.output).toBe('knowledge/wide.png is shown to you with this answer in 2 close-up pieces, in this order: top half, bottom half. Look at it yourself and answer your question: which boxes are ticked?')
    expect(r.pictures).toHaveLength(2)
    for (const p of r.pictures!) {
      expect(p.source.media_type).toBe('image/jpeg')
      expect(imageDimensions(new Uint8Array(Buffer.from(p.source.data, 'base64')))).toEqual({ width: 2200, height: 1040 })
    }
    // Without zoom the same picture is one, shrunk to what the model keeps (4,096 tokens of 32x32 pixels).
    const one = await lookAtTool.execute({ file: 'knowledge/wide.png', question: 'q' }, dir)
    expect(one.pictures).toHaveLength(1)
    const d = imageDimensions(new Uint8Array(Buffer.from(one.pictures![0].source.data, 'base64')))!
    expect(d.width * d.height).toBeLessThanOrEqual(4096 * 32 * 32)
    expect(one.output).toMatch(new RegExp(`^knowledge/wide\\.png \\(${d.width}x${d.height}\\) is shown`))
    put('knowledge/small.png', flat(40, 30))
    expect((await lookAtTool.execute({ file: 'knowledge/small.png', question: 'q', zoom: 'on' }, dir)).pictures).toHaveLength(1)
  })
  it('a picture the chat model is not sent (a GIF, a broken file) goes to the image box, and the answer says which looked; with no box it is an error that says why', async () => {
    const asks = seeing(true)
    put('knowledge/anim.gif', new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0]))
    put('knowledge/broken.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
    const gif = await lookAtTool.execute({ file: 'knowledge/anim.gif', question: 'what moves?' }, dir)
    expect(gif.isError).toBe(false); expect(gif.pictures).toBeUndefined()
    expect(gif.output).toBe('(knowledge/anim.gif could not be shown to you: a image/gif picture is not sent to the chat model (PNG and JPEG only); the image box was asked instead)\nA cat.\n(image box, box, 0.9 s)')
    expect((await lookAtTool.execute({ file: 'knowledge/broken.png', question: 'q' }, dir)).output).toMatch(/could not be shown to you: its size could not be read.*the image box was asked instead\)\nA cat\./s)
    expect(asks).toEqual(['image/gif what moves?', 'image/png q'])
    seeing(false)
    expect(await lookAtTool.execute({ file: 'knowledge/anim.gif', question: 'q' }, dir)).toEqual({ output: 'LookAt: knowledge/anim.gif cannot be shown to you: a image/gif picture is not sent to the chat model (PNG and JPEG only).', isError: true })
  })
  it('a model that cannot see is still answered by the image box, in words and with no picture, for a file anywhere in the project', async () => {
    const asks: string[] = []
    setProjectToolContext({ home, slug, embed: null, embedModel: 'none', sees: () => false, ask: async (_b, _m, q) => { asks.push(q); return { ok: true, answer: 'Two people on a beach.', model: 'box', ms: 1500 } } })
    put('tools/render/frame.png', flat(64, 36))
    const r = await lookAtTool.execute({ file: 'tools/render/frame.png', question: 'who is in it?' }, dir)
    expect(r).toEqual({ output: 'Two people on a beach.\n(image box, box, 1.5 s)', isError: false })
    expect(asks).toEqual(['who is in it?'])
  })
})

describe('SaveArtifact', () => {
  it('writes artifacts/<name>.<kind>, records, indexes, journals, returns the path', async () => {
    const r = await saveArtifactTool.execute({ name: 'shopping list', content: '# Shopping\n\n- 2 L epoxy\n' }, dir)
    expect(r.isError).toBe(false)
    expect(r.output).toBe('Saved artifacts/shopping-list.md')
    expect(readFileSync(join(dir, 'artifacts', 'shopping-list.md'), 'utf8')).toContain('2 L epoxy')
    expect(readFileIndex(dir, 'artifacts').files['shopping-list.md']).toMatchObject({ origin: 'chat', indexed: true })
    expect(readJournal(dir)[0].event).toBe('artifact.saved')
  })
  it('keeps a typed name: a .md/.txt/.json extension is stripped before slugifying and picks the kind', async () => {
    // Found in the Task 9 hand check: "crane-and-resin.md" saved as crane-and-resin-md.md.
    expect((await saveArtifactTool.execute({ name: 'crane-and-resin.md', content: '# Crane\n' }, dir)).output).toBe('Saved artifacts/crane-and-resin.md')
    expect(readFileSync(join(dir, 'artifacts', 'crane-and-resin.md'), 'utf8')).toContain('# Crane')
    expect((await saveArtifactTool.execute({ name: 'Paint List.TXT', content: 'rust red\n' }, dir)).output).toBe('Saved artifacts/paint-list.txt')
    expect((await saveArtifactTool.execute({ name: 'parts.json', content: '{"a":1}' }, dir)).output).toBe('Saved artifacts/parts.json')
    // an explicit kind still wins over the typed extension
    expect((await saveArtifactTool.execute({ name: 'notes.md', kind: 'txt', content: 'x\n' }, dir)).output).toBe('Saved artifacts/notes.txt')
    // an extension that is not a kind stays part of the name
    expect((await saveArtifactTool.execute({ name: 'photo.png', content: 'x\n' }, dir)).output).toBe('Saved artifacts/photo-png.md')
    // the path refusal still holds when an extension is typed
    expect((await saveArtifactTool.execute({ name: '../x.md', content: 'y' }, dir)).output).toMatch(/name must not contain/)
    expect((await saveArtifactTool.execute({ name: 'a/b.txt', content: 'y' }, dir)).output).toMatch(/name must not contain/)
    // Five saves, each three git spawns: under full-suite load on Windows this
    // ran past the 5 s default (final review M5), not a product defect.
  }, 30000)
  it('refuses path separators and empty content', async () => {
    expect((await saveArtifactTool.execute({ name: '../x', content: 'y' }, dir)).output).toMatch(/name must not contain/)
    expect((await saveArtifactTool.execute({ name: 'x', content: '  ' }, dir)).isError).toBe(true)
  })
  it('refuses the name index.json in any spelling, leaving the artifact index intact (final review I1)', async () => {
    await saveArtifactTool.execute({ name: 'plan', content: '# Plan\n' }, dir)
    const before = readFileSync(join(dir, 'artifacts', 'index.json'), 'utf8')
    for (const input of [{ name: 'index', kind: 'json' }, { name: 'index.json' }, { name: 'INDEX.JSON' }]) {
      const r = await saveArtifactTool.execute({ ...input, content: '{"files":{}}' }, dir)
      expect(r.isError, JSON.stringify(input)).toBe(true)
      expect(r.output).toMatch(/"index\.json" is reserved/)
    }
    expect(readFileSync(join(dir, 'artifacts', 'index.json'), 'utf8')).toBe(before)
    expect(Object.keys(readFileIndex(dir, 'artifacts').files)).toEqual(['plan.md'])
    // index as an md is an ordinary artifact
    expect((await saveArtifactTool.execute({ name: 'index', content: '# Index\n' }, dir)).output).toBe('Saved artifacts/index.md')
  }, 30000)
})

describe('AddToKnowledge', () => {
  it('files an artifact into knowledge with origin artifact and promotes the journal', async () => {
    await saveArtifactTool.execute({ name: 'plan', content: '# Plan\n\nsteps\n' }, dir)
    const r = await addToKnowledgeTool.execute({ path: 'artifacts/plan.md' }, dir)
    expect(r.isError).toBe(false)
    expect(existsSync(join(dir, 'knowledge', 'plan.md'))).toBe(true)
    expect(readFileIndex(dir, 'knowledge').files['plan.md']).toMatchObject({ origin: 'artifact', indexed: true })
    expect(readJournal(dir).some(e => e.event === 'artifact.promoted')).toBe(true)
  })
  it('fetches a URL through the SSRF guard, saves markdown with the URL on line 1, origin research', async () => {
    setProjectFetch(async () => new Response('<html><head><title>Resin FAQ</title></head><body><h1>FAQ</h1><p>Cure time 24h.</p></body></html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    const r = await addToKnowledgeTool.execute({ url: 'https://example.com/resin', name: 'resin faq' }, dir)
    expect(r.isError).toBe(false)
    const saved = readFileSync(join(dir, 'knowledge', 'resin-faq.md'), 'utf8')
    expect(saved.split('\n')[0]).toBe('Source: https://example.com/resin')
    expect(saved).toContain('Cure time 24h.')
    expect(readFileIndex(dir, 'knowledge').files['resin-faq.md']).toMatchObject({ origin: 'research' })
  })
  // F306: a web page was saved through the epub extractor's own tag stripper, which kept the menu and the footer,
  // took the first `<title` it met (one in a comment included) and gave up where the plain request was refused.
  // It is read now by the reader WebFetch uses (`readPage`): one request, one extraction.
  const htmlPage = (body: string, status = 200): Response => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })
  const articlePage = `<!DOCTYPE html><html><head><!-- <title>Not the title</title> --><title>Resin &amp; Cure Times</title><script>var t = "tracking <p>not text</p>"</script></head>
<body><nav>${'<a href="/x">Menu item</a>'.repeat(30)}</nav><main><h1>Cure times</h1>${Array.from({ length: 12 }, (_, i) => `<p>Paragraph ${i + 1}. Epoxy resin cures in a day at room temperature.</p>`).join('\n')}</main><aside>Related: buy our resin</aside><footer>Copyright notice</footer></body></html>`

  it('saves a page as a person reads it: the article, without the menu, the scripts and the footer (F306)', async () => {
    setProjectFetch(async () => htmlPage(articlePage))
    const r = await addToKnowledgeTool.execute({ url: 'https://example.com/cure' }, dir)
    expect(r).toEqual({ output: 'Added knowledge/resin-cure-times.md', isError: false })
    const saved = readFileSync(join(dir, 'knowledge', 'resin-cure-times.md'), 'utf8')
    expect(saved.startsWith('Source: https://example.com/cure\n\n# Resin & Cure Times\n\n')).toBe(true)
    expect(saved).toContain('Paragraph 12. Epoxy resin cures in a day at room temperature.')
    for (const chrome of ['Menu item', 'tracking', 'Related: buy our resin', 'Copyright notice', 'Not the title']) expect(saved).not.toContain(chrome)
    expect(readFileIndex(dir, 'knowledge').files['resin-cure-times.md']).toMatchObject({ origin: 'research', indexed: true })
  })
  it('a page that refuses the plain request is read in the browser, as WebFetch reads it (F306)', async () => {
    const asked: string[] = []
    setProjectFetch(async () => htmlPage('Forbidden', 403), undefined, { unavailable: () => null, read: async (url) => { asked.push(url); return { url, title: 'Shop: resin', text: 'Deep-pour resin, 2 kg, cures in 72 hours.' } } })
    const r = await addToKnowledgeTool.execute({ url: 'https://shop.example.com/resin', name: 'shop resin' }, dir)
    expect(r).toEqual({ output: 'Added knowledge/shop-resin.md', isError: false })
    expect(asked).toEqual(['https://shop.example.com/resin'])
    expect(readFileSync(join(dir, 'knowledge', 'shop-resin.md'), 'utf8')).toBe('Source: https://shop.example.com/resin\n\n# Shop: resin\n\nDeep-pour resin, 2 kg, cures in 72 hours.\n')
  })
  it('with no browser, a refused page is said as the refusal it was, and nothing is filed (F306)', async () => {
    const before = readFileSync(join(dir, 'knowledge', 'index.json'), 'utf8')
    setProjectFetch(async () => htmlPage('Forbidden', 403))
    const r = await addToKnowledgeTool.execute({ url: 'https://shop.example.com/resin', name: 'shop resin' }, dir)
    expect(r.isError).toBe(true)
    expect(r.output).toMatch(/^HTTP 403/)
    expect(existsSync(join(dir, 'knowledge', 'shop-resin.md'))).toBe(false)
    expect(readFileSync(join(dir, 'knowledge', 'index.json'), 'utf8')).toBe(before)
  })
  it('a page WebFetch has just read is filed from the text it read, without a second request (F306)', async () => {
    let requests = 0
    const net = async () => { requests++; return htmlPage(articlePage) }
    const read = await fetchPage({ url: 'https://example.com/cure' }, undefined, undefined, { guard: { fetch: net, resolve: async () => ['93.184.216.34'] }, browser: { unavailable: () => 'no browser in this test', read: async () => { throw new Error('must not be called') } } })
    expect(read.isError).toBe(false)
    setProjectFetch(net)
    expect((await addToKnowledgeTool.execute({ url: 'https://example.com/cure' }, dir)).output).toBe('Added knowledge/resin-cure-times.md')
    expect(requests).toBe(1)
  })
  it('a page with no title is filed under its address, and a title with a slash or dots in it is a title, not a path (F306)', async () => {
    setProjectFetch(async () => htmlPage('<html><body><p>Cure time 24h.</p></body></html>'))
    expect(await addToKnowledgeTool.execute({ url: 'https://example.com/guides/cure-times.html' }, dir)).toEqual({ output: 'Added knowledge/cure-times-html.md', isError: false })
    expect(await addToKnowledgeTool.execute({ url: 'https://docs.example.com/' }, dir)).toEqual({ output: 'Added knowledge/docs-example-com.md', isError: false })
    expect(readFileSync(join(dir, 'knowledge', 'docs-example-com.md'), 'utf8')).toBe('Source: https://docs.example.com/\n\n# docs.example.com\n\nCure time 24h.\n')
    setProjectFetch(async () => htmlPage('<html><head><title>TCP/IP in the workshop... a primer</title></head><body><p>Cables.</p></body></html>'))
    expect(await addToKnowledgeTool.execute({ url: 'https://example.com/net' }, dir)).toEqual({ output: 'Added knowledge/tcp-ip-in-the-workshop-a-primer.md', isError: false })
    // A name the caller gives is still held to the rule for names.
    expect(await addToKnowledgeTool.execute({ url: 'https://example.com/net2', name: '../outside' }, dir)).toEqual({ output: 'name must not contain path separators or ".."', isError: true })
  })
  it('what is not a web page is kept as it is, and a page with no readable text is not filed (F306)', async () => {
    setProjectFetch(async () => new Response('Use <p> for a paragraph and <body> once.\n', { status: 200, headers: { 'content-type': 'text/plain' } }))
    expect((await addToKnowledgeTool.execute({ url: 'https://example.com/notes.txt', name: 'notes' }, dir)).isError).toBe(false)
    expect(readFileSync(join(dir, 'knowledge', 'notes.md'), 'utf8')).toBe('Source: https://example.com/notes.txt\n\n# notes.txt\n\nUse <p> for a paragraph and <body> once.\n')
    setProjectFetch(async () => htmlPage(`<html><head><title>App</title></head><body><div id="root"></div><script>${'render();'.repeat(400)}</script></body></html>`))
    const empty = await addToKnowledgeTool.execute({ url: 'https://app.example.com/', name: 'app' }, dir)
    expect(empty).toEqual({ output: 'Nothing was filed: https://app.example.com/ has no readable text.', isError: true })
    expect(existsSync(join(dir, 'knowledge', 'app.md'))).toBe(false)
  })
  it('a title with no letter or digit a file name can carry is filed under its address, not as "project" (F306)', async () => {
    // slugify answers "project" for a name with nothing it keeps: every page titled in Japanese was one file.
    setProjectFetch(async () => htmlPage('<html><head><title>樹脂の硬化時間</title></head><body><p>Cure time 24h.</p></body></html>'))
    expect(await addToKnowledgeTool.execute({ url: 'https://example.jp/guides/resin' }, dir)).toEqual({ output: 'Added knowledge/resin.md', isError: false })
    expect(readFileSync(join(dir, 'knowledge', 'resin.md'), 'utf8')).toBe('Source: https://example.jp/guides/resin\n\n# 樹脂の硬化時間\n\nCure time 24h.\n')
  })
  it('refuses a loopback URL by the guard\'s reason and a path outside the project', async () => {
    const r = await addToKnowledgeTool.execute({ url: 'http://127.0.0.1:9161/' }, dir)
    expect(r.isError).toBe(true)
    expect(r.output).toMatch(/blocked/i)
    const p = await addToKnowledgeTool.execute({ path: '../../etc/passwd' }, dir)
    expect(p.isError).toBe(true)
    expect(p.output).toMatch(/inside this project/)
  })
  it('refuses an area index, a copy named index.json, and a directory, leaving knowledge/index.json intact (final review I1)', async () => {
    const before = readFileSync(join(dir, 'knowledge', 'index.json'), 'utf8')
    const own = await addToKnowledgeTool.execute({ path: 'artifacts/index.json' }, dir)
    expect(own).toEqual({ output: '"index.json" is the project\'s own file index, not a file to add', isError: true })
    writeFileSync(join(dir, 'artifacts', 'parts.json'), '{"a":1}\n', 'utf8')
    const renamed = await addToKnowledgeTool.execute({ path: 'artifacts/parts.json', name: 'Index' }, dir)
    expect(renamed.isError).toBe(true)
    expect(renamed.output).toMatch(/"index\.json" is reserved/)
    const folder = await addToKnowledgeTool.execute({ path: 'artifacts' }, dir)
    expect(folder).toEqual({ output: 'not a file: artifacts', isError: true })
    expect(readFileSync(join(dir, 'knowledge', 'index.json'), 'utf8')).toBe(before)
  })
  it('refuses a path through a junction that points outside the project, naming the real path (final review I2)', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'cynco-outside-'))
    writeFileSync(join(outside, 'secret.md'), '# Secret\n', 'utf8')
    symlinkSync(outside, join(dir, 'knowledge', 'h'), 'junction')
    const r = await addToKnowledgeTool.execute({ path: 'knowledge/h/secret.md' }, dir)
    expect(r).toEqual({ output: `path must be inside this project: ${join(realpathSync.native(outside), 'secret.md')}`, isError: true })
    expect(existsSync(join(dir, 'knowledge', 'secret.md'))).toBe(false)
    rmSync(outside, { recursive: true, force: true })
  })
})

// The engine's own writes in a project are held to the rule its uploads follow (uploadHardening.test.ts): the model
// can plant a link anywhere in the project, and a tool that writes through it carries the write out of the project,
// which is the one thing the file-tool fence forbids the model. SaveArtifact and AddToKnowledge wrote with a plain
// writeFileSync / copyFileSync. A second name of a file (a hard link) stands in for a link here: it needs no
// privilege on Windows, and a write through it changes the other file just the same.
describe('the project tools never write through a link or out of the project', () => {
  let outside: string
  beforeEach(() => { outside = mkdtempSync(join(tmpdir(), 'cynco-outside-')) })
  afterEach(() => { rmSync(outside, { recursive: true, force: true }) })
  const OWN = 'the file of the owner'
  const victim = (): string => { const p = join(outside, 'victim.txt'); writeFileSync(p, OWN, 'utf8'); return p }
  const resinPage = (): Response => new Response('<html><head><title>Resin FAQ</title></head><body><p>Cure time 24h.</p></body></html>', { status: 200, headers: { 'content-type': 'text/html' } })

  it('SaveArtifact replaces a second name planted where the artifact goes; the other file is untouched', async () => {
    const v = victim()
    linkSync(v, join(dir, 'artifacts', 'plan.md'))
    expect(await saveArtifactTool.execute({ name: 'plan', content: '# Plan\n\nsteps\n' }, dir)).toEqual({ output: 'Saved artifacts/plan.md', isError: false })
    expect(readFileSync(v, 'utf8')).toBe(OWN)
    expect(readFileSync(join(dir, 'artifacts', 'plan.md'), 'utf8')).toBe('# Plan\n\nsteps\n')
  })
  it('AddToKnowledge by url and by path replace one too', async () => {
    const v = victim()
    linkSync(v, join(dir, 'knowledge', 'resin-faq.md'))
    setProjectFetch(async () => resinPage())
    expect((await addToKnowledgeTool.execute({ url: 'https://example.com/resin' }, dir)).isError).toBe(false)
    expect(readFileSync(v, 'utf8')).toBe(OWN)
    rmSync(join(dir, 'knowledge', 'resin-faq.md'))
    writeFileSync(join(dir, 'artifacts', 'resin-faq.md'), '# FAQ\n\nfrom the artifact\n', 'utf8')
    linkSync(v, join(dir, 'knowledge', 'resin-faq.md'))
    expect((await addToKnowledgeTool.execute({ path: 'artifacts/resin-faq.md' }, dir)).isError).toBe(false)
    expect(readFileSync(v, 'utf8')).toBe(OWN)
    expect(readFileSync(join(dir, 'knowledge', 'resin-faq.md'), 'utf8')).toBe('# FAQ\n\nfrom the artifact\n')
  })
  it('artifacts/ linked out of the project: SaveArtifact refuses, and the folder it points at is untouched', async () => {
    rmSync(join(dir, 'artifacts'), { recursive: true, force: true })
    symlinkSync(outside, join(dir, 'artifacts'), 'junction')
    const r = await saveArtifactTool.execute({ name: 'plan', content: '# Plan\n' }, dir)
    expect(r).toEqual({ output: 'artifacts/ is not a folder inside this project; nothing was written', isError: true })
    expect(readdirSync(outside)).toEqual([])
    rmSync(join(dir, 'artifacts'), { recursive: false, force: true })
  })
  it('knowledge/ linked out of the project: AddToKnowledge refuses by url and by path, and nothing lands outside', async () => {
    writeFileSync(join(dir, 'artifacts', 'plan.md'), '# Plan\n', 'utf8')
    rmSync(join(dir, 'knowledge'), { recursive: true, force: true })
    symlinkSync(outside, join(dir, 'knowledge'), 'junction')
    setProjectFetch(async () => resinPage())
    const refusal = { output: 'knowledge/ is not a folder inside this project; nothing was written', isError: true }
    expect(await addToKnowledgeTool.execute({ url: 'https://example.com/resin' }, dir)).toEqual(refusal)
    expect(await addToKnowledgeTool.execute({ path: 'artifacts/plan.md' }, dir)).toEqual(refusal)
    expect(readdirSync(outside)).toEqual([])
    rmSync(join(dir, 'knowledge'), { recursive: false, force: true })
  })
})
