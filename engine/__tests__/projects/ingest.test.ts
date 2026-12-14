import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync, openSync, ftruncateSync, closeSync, symlinkSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createProject, readFileIndex, readJournal } from '../../projects/layout.js'
import { ingestFile, ingestChat, removeFromIndex, rescanProject, openProjectStore, proseEmbedModel, PROJECT_DB_FILES, removeProjectStore, MAX_FILE_BYTES, type IngestEvent, type LookSource } from '../../projects/ingest.js'
import { pdfWithPages, scannedPdf } from './fixtures.js'
import type { EmbedClient } from '../../index/embedClient.js'

class StubEmbed { calls = 0; constructor(private fail = false) {}
  async embed(_t: string): Promise<number[]> { this.calls++; if (this.fail) throw new Error('connect ECONNREFUSED'); return new Array(768).fill(0.01) }
  async embedQuery(t: string): Promise<number[]> { return this.embed(t) }
  async embedBatch(ts: string[]): Promise<number[][]> { return Promise.all(ts.map(t => this.embed(t))) }
  get modelName() { return 'stub-model' }
}
const asClient = (s: StubEmbed) => s as unknown as EmbedClient

let home: string, slug: string, dir: string, events: IngestEvent[]
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cynco-ingest-'))
  slug = createProject(home, { name: 'Ingest' }).slug
  dir = join(home, slug)
  events = []
})
afterEach(() => { rmSync(home, { recursive: true, force: true }) })
const deps = (embed: StubEmbed | null) => ({ home, embed: embed ? asClient(embed) : null, embedModel: 'stub-model', emit: (e: IngestEvent) => events.push(e), now: () => '2026-10-05T00:00:00.000Z' })

describe('ingestFile', () => {
  it('indexes a markdown file: record, chunks, journal, event', async () => {
    writeFileSync(join(dir, 'knowledge', 'bread.md'), '# Bread\n\n## Starter\n\nFeed it daily with equal parts flour and water.\n', 'utf8')
    const ev = await ingestFile(deps(new StubEmbed()), slug, 'knowledge', 'bread.md', 'pasted')
    expect(ev).toEqual({ slug, filePath: 'knowledge/bread.md', kind: 'knowledge', indexed: true, chunks: 1 })
    expect(readFileIndex(dir, 'knowledge').files['bread.md']).toMatchObject({ origin: 'pasted', indexed: true, chunks: 1, embedModel: 'stub-model', addedAt: '2026-10-05T00:00:00.000Z' })
    const store = openProjectStore(dir)
    const rows = store.allChunks(['knowledge'])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ filePath: 'knowledge/bread.md', name: 'Bread › Starter', startLine: 1, endLine: 1 })
    expect(store.getMeta('embed_model')).toBe('stub-model')
    store.close()
    expect(readJournal(dir)[0]).toMatchObject({ event: 'knowledge.added', detail: 'bread.md (pasted) — 1 chunk(s)' })
    expect(events).toEqual([ev])
  })
  // S7: the 50 MiB cap was the upload route's. A file put into the folder by hand was read whole, whatever its size.
  const oversize = (rel: string): void => { const fd = openSync(join(dir, 'knowledge', rel), 'w'); ftruncateSync(fd, MAX_FILE_BYTES + 1); closeSync(fd) }
  it('a file over the size cap that was put into the folder by hand is recorded unindexed, and is not read (S7)', async () => {
    oversize('huge.md')
    const embed = new StubEmbed()
    const ev = await ingestFile(deps(embed), slug, 'knowledge', 'huge.md', 'uploaded')
    expect(ev).toEqual({ slug, filePath: 'knowledge/huge.md', kind: 'knowledge', indexed: false, reason: 'larger than 52428800 bytes (52428801): not read' })
    expect(readFileIndex(dir, 'knowledge').files['huge.md']).toMatchObject({ sha256: '', indexed: false, reason: 'larger than 52428800 bytes (52428801): not read' })
    expect(readJournal(dir)[0]).toMatchObject({ event: 'knowledge.unindexed' })
    expect(embed.calls).toBe(0)
    expect(events).toEqual([ev])
  })
  it('a rescan does not read an oversize picture to look at it (S7)', async () => {
    oversize('huge.png')
    const started: string[] = []
    const looks: LookSource = { recent: () => null, start: (_slug, rel) => { started.push(rel) }, pending: () => null }
    const counts = await rescanProject(deps(new StubEmbed()), slug, looks)
    expect(counts).toEqual({ files: 1, indexed: 0, unindexed: 1 })
    expect(started).toEqual([])
    expect(readFileIndex(dir, 'knowledge').files['huge.png']).toMatchObject({ indexed: false, reason: 'larger than 52428800 bytes (52428801): not read' })
  })
  it('a scanned PDF is kept, recorded unindexed with the reason, journaled and emitted', async () => {
    writeFileSync(join(dir, 'knowledge', 'scan.pdf'), scannedPdf())
    const ev = await ingestFile(deps(new StubEmbed()), slug, 'knowledge', 'scan.pdf', 'uploaded')
    expect(ev).toEqual({ slug, filePath: 'knowledge/scan.pdf', kind: 'knowledge', indexed: false, reason: 'no extractable text' })
    expect(readFileIndex(dir, 'knowledge').files['scan.pdf']).toMatchObject({ indexed: false, reason: 'no extractable text' })
    expect(readJournal(dir)[0]).toMatchObject({ event: 'knowledge.unindexed' })
    expect(existsSync(join(dir, 'knowledge', 'scan.pdf'))).toBe(true)
  })
  it('embedding failure keeps every chunk keyword-searchable, records the reason, and leaves the file for rescan', async () => {
    writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n\ntext here\n', 'utf8')
    const ev = await ingestFile(deps(new StubEmbed(true)), slug, 'knowledge', 'a.md', 'pasted')
    expect(ev.indexed).toBe(false)
    expect(ev.reason).toMatch(/^embeddings unavailable: /)
    expect(ev.reason).toMatch(/kept for keyword search/)
    expect(ev.chunks).toBe(1)
    expect(readFileIndex(dir, 'knowledge').files['a.md']).toMatchObject({ indexed: false, chunks: 1 })
    // the phone's docx must be findable by project search even while the embedding server is down
    const store = openProjectStore(dir)
    expect(store.allChunks(['knowledge'])).toHaveLength(1)
    store.close()
    expect(readJournal(dir)[0]).toMatchObject({ event: 'knowledge.unindexed', detail: expect.stringMatching(/keyword/) })
  })
  // F330: a chunk the embedding server cut is in the index by its first part only, and the index says so.
  it('a chunk embedded by its first part only is counted in the file record and said in the journal', async () => {
    writeFileSync(join(dir, 'knowledge', 'dense.md'), '# A\n\ndense text\n\n# B\n\nplain text\n', 'utf8')
    const embed = new StubEmbed()
    const cutting = { ...embed, embed: async (t: string, _s?: AbortSignal, onCut?: (c: { index: number; chars: number; kept: number }) => void) => {
      if (t.includes('dense')) onCut?.({ index: 0, chars: 9000, kept: 4000 })
      return embed.embed(t)
    } }
    const ev = await ingestFile(deps(cutting as unknown as StubEmbed), slug, 'knowledge', 'dense.md', 'pasted')
    expect(ev).toMatchObject({ indexed: true, chunks: 2 })
    expect(readFileIndex(dir, 'knowledge').files['dense.md']).toMatchObject({ indexed: true, chunks: 2, cut: 1 })
    expect(readJournal(dir)[0]).toMatchObject({ event: 'knowledge.added', detail: 'dense.md (pasted) — 2 chunk(s); 1 of them longer than the embedding server reads: such a chunk\'s vector covers its first part, keywords find the rest' })
  })
  it('no embed client at all indexes keyword-only rows (empty embedding)', async () => {
    writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n\ntext here\n', 'utf8')
    const ev = await ingestFile(deps(null), slug, 'knowledge', 'a.md', 'pasted')
    expect(ev.indexed).toBe(true)
    expect(ev.reason).toBeUndefined()
  })
  it('re-ingesting replaces the old rows (no duplicates) and a PDF gets page ordinals', async () => {
    writeFileSync(join(dir, 'knowledge', 'g.pdf'), pdfWithPages(['Page one text about resin.', 'Page two text about sanding.']))
    await ingestFile(deps(new StubEmbed()), slug, 'knowledge', 'g.pdf', 'uploaded')
    await ingestFile(deps(new StubEmbed()), slug, 'knowledge', 'g.pdf', 'uploaded')
    const store = openProjectStore(dir)
    const rows = store.allChunks(['knowledge'])
    expect(rows.map(r => [r.startLine, r.name])).toEqual([[1, 'g.pdf › page 1'], [2, 'g.pdf › page 2']])
    store.close()
  })
  it('a model change rebuilds the store and journals index.rebuilt', async () => {
    writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n\ntext\n', 'utf8')
    await ingestFile(deps(new StubEmbed()), slug, 'knowledge', 'a.md', 'pasted')
    const other = { ...deps(new StubEmbed()), embedModel: 'other-model' }
    await ingestFile(other, slug, 'knowledge', 'a.md', 'pasted')
    expect(readJournal(dir).some(e => e.event === 'index.rebuilt' && /stub-model → other-model/.test(e.detail))).toBe(true)
    const store = openProjectStore(dir)
    expect(store.getMeta('embed_model')).toBe('other-model')
    store.close()
  })
  it('a rebuild removes project.db with its WAL sidecars, never leaving the old model\'s frames to replay (final review M4)', async () => {
    expect([...PROJECT_DB_FILES]).toEqual(['project.db', 'project.db-wal', 'project.db-shm'])
    writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n\ntext\n', 'utf8')
    await ingestFile(deps(new StubEmbed()), slug, 'knowledge', 'a.md', 'pasted')
    // What a second connection open at close leaves behind: sidecars no
    // checkpoint folded in. (SQLite itself rewrites stand-in sidecars when the
    // old store is opened, so the removal is checked on plain files.)
    const idx = join(dir, '.cynco', 'index')
    const scratch = mkdtempSync(join(tmpdir(), 'cynco-store-'))
    mkdirSync(join(scratch, '.cynco', 'index'), { recursive: true })
    for (const f of PROJECT_DB_FILES) writeFileSync(join(scratch, '.cynco', 'index', f), 'old model', 'utf8')
    removeProjectStore(scratch)
    expect(PROJECT_DB_FILES.filter(f => existsSync(join(scratch, '.cynco', 'index', f)))).toEqual([])
    rmSync(scratch, { recursive: true, force: true })
    // and the rebuild is the one that calls it, not a lone rm of project.db
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'projects', 'ingest.ts'), 'utf8')
    const rebuild = src.slice(src.indexOf('function openForModel('), src.indexOf('async function writeChunks('))
    expect(rebuild).toContain('removeStore(dir)')
    expect(rebuild).not.toContain('rmSync(')
    expect(src.match(/deps\.removeStore \?\? removeProjectStore/g)).toHaveLength(2) // ingestFile and ingestChat
    await ingestFile({ ...deps(new StubEmbed()), embedModel: 'other-model' }, slug, 'knowledge', 'a.md', 'pasted')
    expect(existsSync(idx)).toBe(true)
    const store = openProjectStore(dir)
    expect(store.getMeta('embed_model')).toBe('other-model')
    expect(store.allChunks(['knowledge'])).toHaveLength(1)
    store.close()
  })
  it('a rebuild that cannot remove the old store is an unindexed reason, never a throw, and keeps the old store (spec §11)', async () => {
    writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n\ntext\n', 'utf8')
    await ingestFile(deps(new StubEmbed()), slug, 'knowledge', 'a.md', 'pasted')
    const busy = (_dir: string) => { throw new Error("EBUSY: resource busy or locked, unlink 'project.db'") }
    const reason = "index rebuild failed: EBUSY: resource busy or locked, unlink 'project.db'"
    events.length = 0
    const ev = await ingestFile({ ...deps(new StubEmbed()), embedModel: 'other-model', removeStore: busy }, slug, 'knowledge', 'a.md', 'pasted')
    expect(ev).toEqual({ slug, filePath: 'knowledge/a.md', kind: 'knowledge', indexed: false, reason })
    expect(events).toEqual([ev])
    expect(readFileIndex(dir, 'knowledge').files['a.md']).toMatchObject({ indexed: false, reason })
    expect(readJournal(dir)[0]).toMatchObject({ event: 'knowledge.unindexed', detail: `a.md (pasted) — not indexed: ${reason}` })
    expect(readJournal(dir).some(e => e.event === 'index.rebuilt')).toBe(false)
    // a chat turn takes the same path
    const chat = await ingestChat({ ...deps(new StubEmbed()), embedModel: 'other-model', removeStore: busy }, slug, '20261005T120000-x.jsonl', 'X', [{ user: 'q', assistant: 'a' }])
    expect(chat).toEqual({ slug, filePath: 'chats/20261005T120000-x.jsonl', kind: 'chat', indexed: false, reason })
    // the old store is intact for the next rescan
    const store = openProjectStore(dir)
    expect(store.getMeta('embed_model')).toBe('stub-model')
    expect(store.allChunks(['knowledge'])).toHaveLength(1)
    store.close()
  })
  it('an artifact that fails to index is journaled artifact.unindexed, and its removal artifact.removed (final review M3)', async () => {
    writeFileSync(join(dir, 'artifacts', 'plan.md'), '# Plan\n\nsteps\n', 'utf8')
    const ev = await ingestFile(deps(new StubEmbed(true)), slug, 'artifact', 'plan.md', 'chat')
    expect(ev.indexed).toBe(false)
    expect(readJournal(dir)[0]).toMatchObject({ event: 'artifact.unindexed', detail: expect.stringMatching(/^plan\.md \(chat\) — not indexed: embeddings unavailable: /) })
    writeFileSync(join(dir, 'artifacts', 'photo.png'), new Uint8Array([1, 2, 3]))
    await ingestFile(deps(new StubEmbed()), slug, 'artifact', 'photo.png', 'chat')
    expect(readJournal(dir)[0]).toMatchObject({ event: 'artifact.unindexed', detail: 'photo.png (chat) — not indexed: no vision model configured' })
    await removeFromIndex(deps(new StubEmbed()), slug, 'artifact', 'plan.md')
    expect(readJournal(dir)[0]).toMatchObject({ event: 'artifact.removed', detail: 'plan.md removed' })
    expect(readJournal(dir).some(e => e.event === 'artifact.saved')).toBe(false)
  })
})

describe('chats, removal, rescan', () => {
  it('ingestChat indexes turn pairs under the title and replaces on re-ingest', async () => {
    await ingestChat(deps(new StubEmbed()), slug, '20261005T120000-resin.jsonl', 'Resin', [{ user: 'How much?', assistant: '400 ml' }])
    await ingestChat(deps(new StubEmbed()), slug, '20261005T120000-resin.jsonl', 'Resin', [{ user: 'How much?', assistant: '400 ml' }, { user: 'Brand?', assistant: 'Any' }])
    const store = openProjectStore(dir)
    expect(store.allChunks(['chat']).map(r => r.startLine)).toEqual([1, 2])
    store.close()
  })
  it('removeFromIndex drops rows and the record and journals', async () => {
    writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n\ntext\n', 'utf8')
    await ingestFile(deps(new StubEmbed()), slug, 'knowledge', 'a.md', 'pasted')
    await removeFromIndex(deps(new StubEmbed()), slug, 'knowledge', 'a.md')
    const store = openProjectStore(dir); expect(store.allChunks()).toHaveLength(0); store.close()
    expect(readFileIndex(dir, 'knowledge').files['a.md']).toBeUndefined()
    expect(readJournal(dir)[0]).toMatchObject({ event: 'knowledge.removed' })
  })
  it('two files read at the same time both keep their record: the index is read again when each one is written (F309)', async () => {
    // An upload during a rescan, or two photos from the phone: each ingest waits on the embedding server in between.
    writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n\ntext a\n', 'utf8')
    writeFileSync(join(dir, 'knowledge', 'b.md'), '# B\n\ntext b\n', 'utf8')
    const d = deps(new StubEmbed())
    await Promise.all([ingestFile(d, slug, 'knowledge', 'a.md', 'pasted'), ingestFile(d, slug, 'knowledge', 'b.md', 'uploaded')])
    expect(Object.keys(readFileIndex(dir, 'knowledge').files).sort()).toEqual(['a.md', 'b.md'])
  })
  it('a rescan reports each file as it is done, and a file that cannot be read does not end it (F309)', async () => {
    writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n\ntext\n', 'utf8')
    writeFileSync(join(dir, 'knowledge', 'b.png'), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]))
    writeFileSync(join(dir, 'knowledge', 'c.md'), '# C\n\ntext\n', 'utf8')
    const looks: LookSource = { recent: () => { throw new Error('the look store is unreadable') }, start: () => {}, pending: () => null }
    const progress: Array<[number, number]> = []
    const r = await rescanProject(deps(new StubEmbed()), slug, looks, (done, files) => progress.push([done, files]))
    expect(r).toEqual({ files: 3, indexed: 2, unindexed: 1 })
    expect(progress).toEqual([[0, 3], [1, 3], [2, 3], [3, 3]])
    expect(events.map(e => [e.filePath, e.indexed, e.reason])).toEqual([
      ['knowledge/a.md', true, undefined],
      ['knowledge/b.png', false, 'rescan failed: the look store is unreadable'],
      ['knowledge/c.md', true, undefined],
    ])
    expect(readJournal(dir).some(e => e.event === 'knowledge.unindexed' && e.detail === 'b.png — not indexed: rescan failed: the look store is unreadable')).toBe(true)
  })
  it('a rescan reads this project\'s own files only: a link inside knowledge/ that leads out of the project is not followed (F309)', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'cynco-outside-'))
    try {
      writeFileSync(join(outside, 'secret.md'), '# Secret\n\nnot this project\'s\n', 'utf8')
      writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n\ntext\n', 'utf8')
      symlinkSync(outside, join(dir, 'knowledge', 'h'), 'junction')
      symlinkSync(join(outside, 'gone'), join(dir, 'knowledge', 'dangling'), 'junction')
      const r = await rescanProject(deps(new StubEmbed()), slug)
      expect(r).toEqual({ files: 1, indexed: 1, unindexed: 0 })
      expect(Object.keys(readFileIndex(dir, 'knowledge').files)).toEqual(['a.md'])
      const store = openProjectStore(dir)
      expect(store.allChunks(['knowledge']).map(c => c.filePath)).toEqual(['knowledge/a.md'])
      store.close()
    } finally {
      rmSync(join(dir, 'knowledge', 'h'), { recursive: false, force: true })
      rmSync(join(dir, 'knowledge', 'dangling'), { recursive: false, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })
  it('rescanProject ingests every file in knowledge and artifacts and reports counts', async () => {
    writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n\ntext\n', 'utf8')
    writeFileSync(join(dir, 'knowledge', 'photo.jpg'), new Uint8Array([1, 2, 3]))
    writeFileSync(join(dir, 'artifacts', 'plan.md'), '# Plan\n\nsteps\n', 'utf8')
    const r = await rescanProject(deps(new StubEmbed()), slug)
    expect(r).toEqual({ files: 3, indexed: 2, unindexed: 1 })
    expect(readFileIndex(dir, 'knowledge').files['photo.jpg']).toMatchObject({ indexed: false, reason: 'no vision model configured', origin: 'uploaded' })
  })
})

describe('ingestFile with a look (image box)', () => {
  const look = { text: 'UEFI: USB, Partition 1', state: '', description: 'A boot menu.', model: 'qwen3-vl:8b-instruct', ms: 1200 }
  it('a looked-at photo is indexed with its two chunks', async () => {
    writeFileSync(join(dir, 'knowledge', 'boot.jpg'), Buffer.from([0xff, 0xd8, 0xff, 1]))
    const ev = await ingestFile(deps(new StubEmbed()), slug, 'knowledge', 'boot.jpg', 'uploaded', { lookInput: { look } })
    expect(ev).toEqual({ slug, filePath: 'knowledge/boot.jpg', kind: 'knowledge', indexed: true, chunks: 2 })
    expect(readFileIndex(dir, 'knowledge').files['boot.jpg']).toMatchObject({ indexed: true, chunks: 2 })
    const store = openProjectStore(dir)
    expect(store.allChunks(['knowledge']).map(c => c.name)).toEqual(['boot.jpg › text', 'boot.jpg › description'])
    store.close()
  })
  it('a failed look is recorded with its reason and journaled, and the file stays for a rescan', async () => {
    writeFileSync(join(dir, 'knowledge', 'dark.jpg'), Buffer.from([0xff, 0xd8, 0xff, 2]))
    const ev = await ingestFile(deps(new StubEmbed()), slug, 'knowledge', 'dark.jpg', 'uploaded', { lookInput: { failure: 'image box did not answer: timed out' } })
    expect(ev).toMatchObject({ indexed: false, reason: 'image box did not answer: timed out' })
    expect(readJournal(dir)[0]).toMatchObject({ event: 'knowledge.unindexed' })
    expect(existsSync(join(dir, 'knowledge', 'dark.jpg'))).toBe(true)
  })
})

describe('proseEmbedModel', () => {
  it('defaults to nomic-embed-text and honours LOCALCODE_PROJECTS_EMBED_MODEL', () => {
    expect(proseEmbedModel({})).toBe('nomic-embed-text')
    expect(proseEmbedModel({ LOCALCODE_PROJECTS_EMBED_MODEL: 'bge-m3' })).toBe('bge-m3')
  })
})
