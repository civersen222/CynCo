import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  listProjects, createProjectApi, getProjectApi, patchProjectApi, searchApi,
  listKnowledgeApi, addKnowledgeApi, removeKnowledgeApi,
  listArtifactsApi, promoteArtifactApi,
  listChatsApi, getChatApi, renameChatApi, rescanApi, rescanSettled,
  UPLOAD_MAX_BYTES, type ProjectsDeps,
} from '../../projects/api.js'
import { createProject, readFileIndex } from '../../projects/layout.js'
import { withValidatedSurfaces } from '../../projects/api.js'
import { FILES_ONLY_REASON, INTERRUPTED_REASON, NOT_GENERATED_REASON, originKey, pngPath, recordOrigins, RUN_ID, writeSidecar, type ImageSidecar } from '../../imagegen/store.js'
import { PNG_1X1 } from '../imagegen/mockComfy.js'
import { ingestFile, rescanProject, type IngestEvent } from '../../projects/ingest.js'
import { appendTranscript, newChatFile, readTranscript } from '../../projects/chat.js'
import { pdfWithPages } from './fixtures.js'
import type { EmbedClient } from '../../index/embedClient.js'
import { LookRunner, PENDING_REASON } from '../../vision/lookRunner.js'
import type { LookClient, LookResult } from '../../vision/lookClient.js'

class StubEmbed {
  async embed(_t: string): Promise<number[]> { return new Array(8).fill(0.01) }
  async embedQuery(t: string): Promise<number[]> { return this.embed(t) }
  async embedBatch(ts: string[]): Promise<number[][]> { return Promise.all(ts.map(t => this.embed(t))) }
  get modelName() { return 'stub-model' }
}
const asClient = (s: StubEmbed) => s as unknown as EmbedClient

let home: string, events: IngestEvent[]
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cynco-api-'))
  events = []
})
afterEach(() => { rmSync(home, { recursive: true, force: true }) })

const deps = (): ProjectsDeps => ({ home, embed: asClient(new StubEmbed()), embedModel: 'stub-model', emit: (e) => events.push(e), contextLength: 8192 })

describe('listProjects', () => {
  it('rebuilds a fresh home and reports it', () => {
    const r = listProjects(deps())
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ projects: [], rebuilt: true })
  })
})

describe('createProjectApi', () => {
  it('creates a project and returns its slug', async () => {
    const r = await createProjectApi(deps(), { name: 'Resin Diorama' })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ slug: 'resin-diorama', name: 'Resin Diorama' })
  })
  it('refuses an empty name with 400', async () => {
    const r = await createProjectApi(deps(), { name: '   ' })
    expect(r.status).toBe(400)
    expect(r.body).toMatchObject({ error: 'name is required' })
  })
})

describe('getProjectApi', () => {
  it('404s an unknown project', () => {
    const r = getProjectApi(deps(), 'nope')
    expect(r.status).toBe(404)
    expect(r.body).toMatchObject({ error: 'no such project' })
  })
  it('returns the project with instructions, counts, plan and journal', async () => {
    const d = deps()
    const created = await createProjectApi(d, { name: 'Diorama' })
    const slug = (created.body as { slug: string }).slug
    const r = getProjectApi(d, slug)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ slug, counts: { knowledge: 0, artifacts: 0, chats: 0 } })
  })
})

describe('patchProjectApi', () => {
  it('round-trips the instructions field', async () => {
    const d = deps()
    const created = await createProjectApi(d, { name: 'Diorama' })
    const slug = (created.body as { slug: string }).slug
    const r = await patchProjectApi(d, slug, { instructions: 'Keep notes concise.' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ instructions: 'Keep notes concise.' })
    const after = getProjectApi(d, slug)
    expect(after.body).toMatchObject({ instructions: 'Keep notes concise.' })
  })
})

describe('searchApi', () => {
  it('searches within a project scope and across all projects, and skips a deleted folder', async () => {
    const d = deps()
    const a = (await createProjectApi(d, { name: 'Alpha' })).body as { slug: string }
    const b = (await createProjectApi(d, { name: 'Beta' })).body as { slug: string }
    await addKnowledgeApi(d, a.slug, { name: 'notes.md', text: '# Notes\n\nResin curing takes 24 hours.\n' })

    const scoped = await searchApi(d, a.slug, 'resin', null, null)
    expect(scoped.status).toBe(200)
    expect((scoped.body as { hits: unknown[] }).hits.length).toBeGreaterThan(0)

    const global1 = await searchApi(d, null, 'resin', null, null)
    expect(global1.status).toBe(200)
    expect((global1.body as { hits: unknown[] }).hits.length).toBeGreaterThan(0)

    // b's folder disappears from under the (still-cached) registry.
    rmSync(join(home, b.slug), { recursive: true, force: true })
    const global2 = await searchApi(d, null, 'resin', null, null)
    expect(global2.status).toBe(200)
    expect((global2.body as { skipped: { slug: string; reason: string }[] }).skipped).toContainEqual({ slug: b.slug, reason: 'project folder missing' })
    // Two createProjectApi + a knowledge add spawn ~15 git processes; under
    // full-suite load on Windows that ran past the 5 s default (final review M5).
  }, 30000)

  it('400s an empty query', async () => {
    const r = await searchApi(deps(), null, '  ', null, null)
    expect(r.status).toBe(400)
  })
})

describe('knowledge: add/list/remove', () => {
  it('pastes text, indexing it', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const r = await addKnowledgeApi(d, slug, { name: 'notes.md', text: '# Notes\n\nSome content here.\n' })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ name: 'notes.md', indexed: true })
    const list = listKnowledgeApi(d, slug)
    expect(list.status).toBe(200)
    expect((list.body as { files: Record<string, unknown> }).files['notes.md']).toBeDefined()
  })

  it('uploads bytes of a real PDF, indexing it', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const r = await addKnowledgeApi(d, slug, { name: 'manual.pdf', bytes: pdfWithPages(['Hello from page one.']) })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ indexed: true })
  })

  it('refuses an unsupported file type with 415', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const r = await addKnowledgeApi(d, slug, { name: 'deck.pptx', bytes: new Uint8Array([1, 2, 3]) })
    expect(r.status).toBe(415)
    expect(r.body).toEqual({ error: 'unsupported file type .pptx' })
  })

  it('refuses a file over UPLOAD_MAX_BYTES with 413', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const r = await addKnowledgeApi(d, slug, { name: 'big.md', bytes: new Uint8Array(UPLOAD_MAX_BYTES + 1) })
    expect(r.status).toBe(413)
  })

  it('404s removing an unknown knowledge file', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const r = await removeKnowledgeApi(d, slug, 'ghost.md')
    expect(r.status).toBe(404)
    expect(r.body).toMatchObject({ error: 'no such knowledge file' })
  })

  it('removes a known knowledge file', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    await addKnowledgeApi(d, slug, { name: 'notes.md', text: 'content\n' })
    const r = await removeKnowledgeApi(d, slug, 'notes.md')
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ removed: 'notes.md' })
  })
})

describe('a file whose name is an Object property (code scanning review 2026-12-14)', () => {
  // A project chat's shell may write any file inside the project, so a file in knowledge/ can be named `__proto__`.
  // The file index was a plain object keyed by name: `files['__proto__'] = record` set the object's prototype instead
  // of recording the file, and `files['toString']` answered a built-in for a file never recorded.
  const NAMES = ['__proto__', 'constructor', 'toString']
  const PROPS = ['sha256', 'addedAt', 'origin', 'indexed', 'reason', 'chunks']
  const ownKeys = (o: unknown) => Object.keys(o as object).sort()

  it('is recorded in index.json, listed, removable, and changes no prototype', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const dir = join(home, slug)
    // Nothing recorded yet: a built-in name is not a known file.
    for (const n of NAMES) expect((await removeKnowledgeApi(d, slug, n)).status, `remove ${n} before it exists`).toBe(404)
    for (const n of NAMES) writeFileSync(join(dir, 'knowledge', n), 'some text\n')
    await rescanProject(d, slug)
    const onDisk = JSON.parse(readFileSync(join(dir, 'knowledge', 'index.json'), 'utf8')) as { files: Record<string, unknown> }
    expect(ownKeys(onDisk.files)).toEqual([...NAMES].sort())
    for (const n of NAMES) expect(Object.getOwnPropertyDescriptor(onDisk.files, n)?.value).toMatchObject({ indexed: false })
    const listed = listKnowledgeApi(d, slug).body as { files: Record<string, unknown> }
    expect(ownKeys(listed.files)).toEqual([...NAMES].sort())
    expect(JSON.parse(JSON.stringify(listed)).files).toHaveProperty(['__proto__'])
    for (const n of NAMES) {
      const r = await removeKnowledgeApi(d, slug, n)
      expect(r.status, `remove ${n}`).toBe(200)
      expect(existsSync(join(dir, 'knowledge', n))).toBe(false)
    }
    const after = JSON.parse(readFileSync(join(dir, 'knowledge', 'index.json'), 'utf8')) as { files: Record<string, unknown> }
    expect(ownKeys(after.files)).toEqual([])
    for (const p of PROPS) expect(({} as Record<string, unknown>)[p], `Object.prototype.${p}`).toBeUndefined()
    expect(readFileIndex(dir, 'knowledge').files['toString']).toBeUndefined()
  })
})

describe('artifacts: list/promote', () => {
  it('lists an artifact indexed by hand, then promotes it into knowledge', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const dir = join(home, slug)
    writeFileSync(join(dir, 'artifacts', 'plan.md'), '# Plan\n\nBuild the base first.\n', 'utf8')
    await ingestFile(d, slug, 'artifact', 'plan.md', 'artifact')

    const list = listArtifactsApi(d, slug)
    expect(list.status).toBe(200)
    expect((list.body as { files: Record<string, unknown> }).files['plan.md']).toBeDefined()

    const promoted = await promoteArtifactApi(d, slug, 'plan.md')
    expect(promoted.status).toBe(200)
    expect(promoted.body).toMatchObject({ promoted: 'plan.md' })
    expect(readFileIndex(dir, 'knowledge').files['plan.md']).toBeDefined()
  })

  it('404s promoting an unknown artifact', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const r = await promoteArtifactApi(d, slug, 'ghost.md')
    expect(r.status).toBe(404)
  })

  it('refuses index.json, "." / "..", and a directory by name with 400, leaving knowledge/index.json intact (final review I1)', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const dir = join(home, slug)
    writeFileSync(join(dir, 'artifacts', 'plan.md'), '# Plan\n\nBase first.\n', 'utf8')
    await ingestFile(d, slug, 'artifact', 'plan.md', 'artifact')
    const before = readFileSync(join(dir, 'knowledge', 'index.json'), 'utf8')
    for (const name of ['index.json', 'Index.JSON']) {
      const r = await promoteArtifactApi(d, slug, name)
      expect(r, name).toEqual({ status: 400, body: { error: '"index.json" is the project\'s own file index, not an artifact' } })
    }
    for (const name of ['.', '..', '']) {
      const r = await promoteArtifactApi(d, slug, name)
      expect(r.status, JSON.stringify(name)).toBe(400)
      expect((r.body as { error: string }).error).toMatch(/^not an artifact name/)
    }
    mkdirSync(join(dir, 'artifacts', 'drafts'))
    expect(await promoteArtifactApi(d, slug, 'drafts')).toEqual({ status: 400, body: { error: 'not a file: artifacts/drafts' } })
    expect(readFileSync(join(dir, 'knowledge', 'index.json'), 'utf8')).toBe(before)
  }, 30000)
})

describe('chats: list/rename', () => {
  it('lists a chat and renames it', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const dir = join(home, slug)
    const { file } = newChatFile(dir, 'How much resin do I need?')

    const list = listChatsApi(d, slug)
    expect(list.status).toBe(200)
    expect((list.body as { chats: { file: string }[] }).chats.map(c => c.file)).toContain(file)

    const renamed = await renameChatApi(d, slug, file, { title: 'Resin quantities' })
    expect(renamed.status).toBe(200)
    expect(renamed.body).toMatchObject({ file, title: 'Resin quantities' })
  })

  it('reads one chat transcript; 404s an unknown chat or project; basenames the file', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const dir = join(home, slug)
    const { file } = newChatFile(dir, 'How much resin do I need?')
    appendTranscript(dir, file, { role: 'user', content: [{ type: 'text', text: 'How much resin do I need?' }] })
    appendTranscript(dir, file, { role: 'assistant', content: [{ type: 'text', text: 'About 2 L.' }] })

    const r = getChatApi(d, slug, file)
    expect(r.status).toBe(200)
    const body = r.body as { header: { title: string }; messages: { role: string }[] }
    expect(body.header.title).toBe('How much resin do I need?')
    expect(body.messages.map(m => m.role)).toEqual(['user', 'assistant'])
    // a path in the file name is reduced to its basename, never followed
    expect(getChatApi(d, slug, `../../${slug}/chats/${file}`).status).toBe(200)

    expect(getChatApi(d, slug, 'ghost.jsonl')).toEqual({ status: 404, body: { error: 'no such chat' } })
    expect(getChatApi(d, 'nope', file)).toEqual({ status: 404, body: { error: 'no such project' } })
    expect(getChatApi(d, '../x', file).status).toBe(400)
  })

  it('404s renaming an unknown chat', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const r = await renameChatApi(d, slug, 'ghost.jsonl', { title: 'x' })
    expect(r.status).toBe(404)
  })
})

// F174: a reloaded chat's prompted Images get the picture state they have
// now, found through images/index.json by "<chatFile>#<toolId>#<elementId>".
describe('chats: generated pictures on reload', () => {
  const DONE = 'a'.repeat(32), QUEUED = 'b'.repeat(32), STALE = 'c'.repeat(32), GONE = 'd'.repeat(32)
  const sidecar = (key: string, over: Partial<ImageSidecar> = {}): ImageSidecar => ({
    schema: 1, key, status: 'done', runId: RUN_ID, prompt: 'p', negative: 'n', alt: 'A', seed: 1, width: 1024, height: 768, steps: 40, cfg: 6,
    sampler: 'dpmpp_2m', scheduler: 'karras', checkpoint: 'auto', workflow: { source: 'builtin', sha256: 'builtin-1' }, apiPrompt: null,
    comfy: { host: 'pc:8188', promptId: 'x', outputs: [] }, queuedAt: '2026-10-10T00:00:00.000Z',
    origin: { chatFile: 'c.jsonl', toolId: 'toolu_1', elementId: 'a-img', surfaceId: 'paths' }, ...over,
  })
  const img = (prompt: string, extra: Record<string, unknown> = {}) => ({ type: 'Image', props: { prompt, alt: prompt }, ...extra })
  const raw = { root: 'g', elements: {
    g: { type: 'Grid', props: { columns: 3 }, children: ['a-img', 'b-img', 'c-img', 'd-img', 'e-img', 'f-img'] },
    'a-img': img('stone path'),
    'b-img': img('timber path'),
    'c-img': img('gravel path'),
    // the model cannot write the annotation itself: validateSpec drops it, and no origin names this one
    'd-img': img('brick path', { image: { status: 'done', key: DONE, slug: 'x', w: 1, h: 1 } }),
    'e-img': { type: 'Image', props: { src: 'https://example.com/t.jpg', alt: 'URL picture' } },
    'f-img': img('moss path'),
  } }

  function setup() {
    const slug = createProject(home, { name: 'Garden' }).slug
    const dir = join(home, slug)
    const { file } = newChatFile(dir, 'Show me some path designs')
    appendTranscript(dir, file, { role: 'user', content: [{ type: 'text', text: 'Show me some path designs' }] })
    appendTranscript(dir, file, { role: 'assistant', content: [
      { type: 'tool_use', id: 'toolu_1', name: 'RenderUI', input: { surface: 'paths', spec: raw } },
      { type: 'tool_use', id: 'toolu_2', name: 'RenderUI', input: { surface: 'paths', spec: raw } },
    ] })
    writeSidecar(dir, sidecar(DONE))
    writeFileSync(pngPath(dir, DONE), PNG_1X1)
    writeSidecar(dir, sidecar(QUEUED, { status: 'queued' }))
    writeSidecar(dir, sidecar(STALE, { status: 'running', runId: 'an-engine-that-stopped' }))
    writeSidecar(dir, sidecar(GONE))   // done, but its PNG was deleted
    const o = (elementId: string) => originKey({ chatFile: file, toolId: 'toolu_1', elementId })
    recordOrigins(dir, [[o('a-img'), DONE], [o('b-img'), QUEUED], [o('c-img'), STALE], [o('f-img'), GONE]])
    return { slug, dir, file }
  }
  const imagesOf = (body: unknown, call: number) => {
    const els = ((body as any).messages[1].content[call].input.spec.elements) as Record<string, { image?: unknown }>
    return Object.fromEntries(Object.entries(els).map(([id, el]) => [id, el.image]))
  }

  it('getChatApi serves each prompted Image with its stored state: done, queued, interrupted, not generated, PNG missing', () => {
    const { slug, dir, file } = setup()
    const before = readFileSync(join(dir, 'chats', file), 'utf8')
    const r = getChatApi(deps(), slug, file)
    expect(r.status).toBe(200)
    const base = { slug, w: 1024, h: 768 }
    expect(imagesOf(r.body, 0)).toEqual({
      g: undefined,
      'a-img': { status: 'done', key: DONE, ...base },
      'b-img': { status: 'queued', key: QUEUED, ...base },
      'c-img': { status: 'failed', key: STALE, ...base, reason: INTERRUPTED_REASON },
      'd-img': { status: 'off', reason: NOT_GENERATED_REASON },
      'e-img': undefined,
      'f-img': { status: 'failed', key: GONE, ...base, reason: `images/${GONE}.png is missing` },
    })
    // the origin names the call: the same element ids in another call were never generated
    expect(Object.values(imagesOf(r.body, 1)).filter(Boolean)).toEqual(Array(5).fill({ status: 'off', reason: NOT_GENERATED_REASON }))
    expect(readFileSync(join(dir, 'chats', file), 'utf8')).toBe(before)
  })

  it('a picture made from a photo comes back on reload like a generated one (F199): an outline with and without a request, an edit and a variation each get their stored state', () => {
    const slug = createProject(home, { name: 'Porch' }).slug
    const dir = join(home, slug)
    const { file } = newChatFile(dir, 'Give me a tracing sheet of this photo')
    const from = (transform: string, prompt?: string) => ({ type: 'Image', props: { source: 'knowledge/porch.jpg', transform, alt: transform, ...(prompt ? { prompt } : {}) } })
    const spec = { root: 'g', elements: {
      g: { type: 'Grid', props: { columns: 2 }, children: ['sheet', 'guided', 'edit', 'vary'] },
      sheet: from('outline'), guided: from('outline', 'mark the horizon line'), edit: from('edit', 'remove the lens flare'), vary: from('vary', 'add a pergola'),
    } }
    appendTranscript(dir, file, { role: 'user', content: [{ type: 'text', text: 'Give me a tracing sheet of this photo' }] })
    appendTranscript(dir, file, { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'RenderUI', input: { surface: 'sheets', spec } }] })
    const keys = { sheet: '1'.repeat(32), guided: '2'.repeat(32), edit: '3'.repeat(32), vary: '4'.repeat(32) }
    for (const key of Object.values(keys)) { writeSidecar(dir, sidecar(key)); writeFileSync(pngPath(dir, key), PNG_1X1) }
    recordOrigins(dir, Object.entries(keys).map(([elementId, key]) => [originKey({ chatFile: file, toolId: 'toolu_1', elementId }), key] as [string, string]))
    const r = getChatApi(deps(), slug, file)
    expect(r.status).toBe(200)
    const base = { status: 'done', slug, w: 1024, h: 768 }
    expect(imagesOf(r.body, 0)).toEqual({
      g: undefined,
      sheet: { ...base, key: keys.sheet }, guided: { ...base, key: keys.guided }, edit: { ...base, key: keys.edit }, vary: { ...base, key: keys.vary },
    })
  })

  it('the one-argument call is unchanged: no picture state at all, even with records on disk', () => {
    const { dir, file } = setup()
    const one = withValidatedSurfaces(readTranscript(dir, file)!) as any
    const els = Object.values(one.messages[1].content[0].input.spec.elements) as Record<string, unknown>[]
    expect(els.length).toBe(7)
    expect(els.some(el => 'image' in el)).toBe(false)
  })

  it('an unreadable index reads as "not generated" for every picture, never a throw', () => {
    const { slug, dir, file } = setup()
    writeFileSync(join(dir, 'images', 'index.json'), '{ not json', 'utf8')
    const r = getChatApi(deps(), slug, file)
    expect(r.status).toBe(200)
    const states = Object.values(imagesOf(r.body, 0)).filter(Boolean)
    expect(states).toEqual(Array(5).fill({ status: 'off', reason: NOT_GENERATED_REASON }))
  })
})

// An Image whose src is a relative image path shows a file the model wrote
// into the project (dashboard transcript, 2026-10-11). A reload annotates it
// the way the live frame did: the file state with the slug and path, the src
// taken out of props — whether or not the file is there now (the route says).
describe('chats: file Images on reload', () => {
  const raw = { root: 'g', elements: {
    g: { type: 'Grid', props: { columns: 2 }, children: ['t-img', 'u-img', 'p-img', 'f-img'] },
    't-img': { type: 'Image', props: { src: './tower/templates/tower_v1.1_30in.svg', alt: 'Tower template' } },
    'u-img': { type: 'Image', props: { src: 'https://example.com/t.jpg', alt: 'URL picture' } },
    'p-img': { type: 'Image', props: { prompt: 'stone path', alt: 'Stone path' } },
    // the model cannot write the state itself: validateSpec drops it and the path is annotated afresh
    'f-img': { type: 'Image', props: { src: 'sketches/front.png', alt: 'Front' }, image: { status: 'file', slug: 'x', path: '../../etc/passwd.png' } },
  } }

  function setup() {
    const slug = createProject(home, { name: 'Towers' }).slug
    const dir = join(home, slug)
    const { file } = newChatFile(dir, 'Show me the templates')
    appendTranscript(dir, file, { role: 'user', content: [{ type: 'text', text: 'Show me the templates' }] })
    appendTranscript(dir, file, { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'RenderUI', input: { surface: 'templates', spec: raw } }] })
    return { slug, dir, file }
  }
  const elementsOf = (body: unknown) => (body as any).messages[1].content[0].input.spec.elements as Record<string, unknown>

  it('getChatApi serves each file Image with its file state and no src, beside the generated and URL ones', () => {
    const { slug, dir, file } = setup()
    const before = readFileSync(join(dir, 'chats', file), 'utf8')
    const r = getChatApi(deps(), slug, file)
    expect(r.status).toBe(200)
    const els = elementsOf(r.body)
    expect(els['t-img']).toEqual({ type: 'Image', props: { alt: 'Tower template' }, image: { status: 'file', slug, path: 'tower/templates/tower_v1.1_30in.svg' } })
    expect(els['f-img']).toEqual({ type: 'Image', props: { alt: 'Front' }, image: { status: 'file', slug, path: 'sketches/front.png' } })
    expect(els['u-img']).toEqual({ type: 'Image', props: { src: 'https://example.com/t.jpg', alt: 'URL picture' } })
    expect(els['p-img']).toEqual({ type: 'Image', props: { prompt: 'stone path', alt: 'Stone path' }, image: { status: 'off', reason: NOT_GENERATED_REASON } })
    expect(readFileSync(join(dir, 'chats', file), 'utf8')).toBe(before)
    expect(FILES_ONLY_REASON).toBe('files are shown in project chats only')
  })

  it('the one-argument call leaves the path as the src and sets no state', () => {
    const { dir, file } = setup()
    const one = withValidatedSurfaces(readTranscript(dir, file)!) as any
    const els = one.messages[1].content[0].input.spec.elements
    expect(els['t-img']).toEqual({ type: 'Image', props: { src: 'tower/templates/tower_v1.1_30in.svg', alt: 'Tower template' } })
    expect(els['f-img']).toEqual({ type: 'Image', props: { src: 'sketches/front.png', alt: 'Front' } })
  })
})

// F309: the route awaited the whole rescan. Bun.serve drops a connection that has been idle for ten seconds, so on
// a project with a handful of files (found 2026-11-08 on `pc-wakefulness`) the work finished on the engine and the
// page saw its socket drop. The answer now comes at once; each file's `project.ingest` event is the progress.
describe('rescanApi', () => {
  it('answers at once with what it started, reads every file behind the answer, and each file reports through its ingest event (F309)', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const dir = join(home, slug)
    writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n\ntext\n', 'utf8')
    writeFileSync(join(dir, 'knowledge', 'photo.jpg'), new Uint8Array([1, 2, 3]))
    writeFileSync(join(dir, 'artifacts', 'plan.md'), '# Plan\n\nsteps\n', 'utf8')
    const r = await rescanApi(d, slug)
    expect(r).toEqual({ status: 202, body: { state: 'started', files: 3, done: 0 } })
    expect(await rescanSettled(home, slug)).toEqual({ files: 3, indexed: 2, unindexed: 1 })
    expect(events.map(e => [e.filePath, e.indexed])).toEqual([['knowledge/a.md', true], ['knowledge/photo.jpg', false], ['artifacts/plan.md', true]])
    expect(await rescanSettled(home, slug)).toBeNull()
  })

  it('a second request while one runs starts nothing: it says how far the running one is (F309)', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Diorama' })).body as { slug: string }).slug
    const dir = join(home, slug)
    writeFileSync(join(dir, 'knowledge', 'a.md'), '# A\n\ntext\n', 'utf8')
    writeFileSync(join(dir, 'knowledge', 'b.md'), '# B\n\ntext\n', 'utf8')
    // An embedding server that answers only when the test lets it: each file waits on its own gate.
    const gates: Array<() => void> = []
    let embeds = 0
    d.embed = { embed: () => { embeds++; return new Promise<number[]>(res => gates.push(() => res(new Array(8).fill(0.01)))) } } as unknown as EmbedClient
    const until = async (cond: () => boolean) => { for (let i = 0; i < 400 && !cond(); i++) await new Promise(res => setTimeout(res, 5)) }
    expect((await rescanApi(d, slug)).body).toEqual({ state: 'started', files: 2, done: 0 })
    await until(() => gates.length === 1)
    expect(await rescanApi(d, slug)).toEqual({ status: 202, body: { state: 'running', files: 2, done: 0 } })
    gates[0]()
    await until(() => gates.length === 2)
    expect((await rescanApi(d, slug)).body).toEqual({ state: 'running', files: 2, done: 1 })
    gates[1]()
    expect(await rescanSettled(home, slug)).toEqual({ files: 2, indexed: 2, unindexed: 0 })
    expect(embeds).toBe(2)
    // Once it is over, the next request starts a new one.
    expect((await rescanApi(d, slug)).body).toEqual({ state: 'started', files: 2, done: 0 })
    await until(() => gates.length === 3); gates[2]()
    await until(() => gates.length === 4); gates[3]()
    await rescanSettled(home, slug)
  })

  it('a project with nothing to read answers 200 with zero counts, and starts nothing (F309)', async () => {
    const d = deps()
    const slug = ((await createProjectApi(d, { name: 'Empty' })).body as { slug: string }).slug
    expect(await rescanApi(d, slug)).toEqual({ status: 200, body: { state: 'done', files: 0, indexed: 0, unindexed: 0 } })
    expect(await rescanSettled(home, slug)).toBeNull()
  })

  it('404s an unknown project', async () => {
    const r = await rescanApi(deps(), 'ghost')
    expect(r.status).toBe(404)
  })
})

// The image box (docs/decisions/2026-11-08-image-box-design.md §3): an image upload
// answers at once and the look runs behind it.
describe('addKnowledgeApi with an image', () => {
  const look = { text: 'UEFI: USB, Partition 1', state: '', description: 'A boot menu.', model: 'qwen3-vl:8b-instruct', ms: 900 }
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
  function withRunner(d: ProjectsDeps) {
    let release!: (r: LookResult) => void
    const client = { look: () => new Promise<LookResult>(res => { release = res }) } as unknown as LookClient
    d.looks = new LookRunner({ client, finish: (slug, rel, input) => ingestFile(d, slug, 'knowledge', rel, 'uploaded', { lookInput: input }), log: () => {} })
    return { release: (r: LookResult) => release(r) }
  }
  it('answers 201 at once with the pending record; the look finishes behind it and the record turns indexed', async () => {
    const d = deps(); const { slug } = createProject(home, { name: 'Pics' }); const h = withRunner(d)
    const r = await addKnowledgeApi(d, slug, { name: 'Boot Menu.JPG', bytes: jpg })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ name: 'boot-menu.jpg', indexed: false, reason: PENDING_REASON, event: null })
    // the loop learns of the picture now, not when the look lands (final review C1)
    expect(events).toEqual([{ slug, filePath: 'knowledge/boot-menu.jpg', kind: 'knowledge', indexed: false, reason: PENDING_REASON }])
    h.release({ ok: true, look })
    await d.looks!.pending(slug, 'boot-menu.jpg')
    expect(readFileIndex(join(home, slug), 'knowledge').files['boot-menu.jpg']).toMatchObject({ indexed: true, chunks: 2 })
    expect(events).toHaveLength(2)
    expect(events[1]).toMatchObject({ filePath: 'knowledge/boot-menu.jpg', indexed: true })
  })
  it('without a runner the upload is today\'s synchronous path and says no vision model is configured', async () => {
    const d = deps(); const { slug } = createProject(home, { name: 'Pics' })
    const r = await addKnowledgeApi(d, slug, { name: 'a.jpg', bytes: jpg })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ indexed: false, reason: 'no vision model configured' })
  })
  it('rescan re-looks an image through the runner', async () => {
    const d = deps(); const { slug } = createProject(home, { name: 'Pics' }); const h = withRunner(d)
    writeFileSync(join(home, slug, 'knowledge', 'old.jpg'), jpg)
    expect((await rescanApi(d, slug)).body).toEqual({ state: 'started', files: 1, done: 0 })
    await new Promise(r => setTimeout(r, 10)); h.release({ ok: true, look })
    expect(await rescanSettled(home, slug)).toEqual({ files: 1, indexed: 1, unindexed: 0 })
    expect(readFileIndex(join(home, slug), 'knowledge').files['old.jpg']).toMatchObject({ indexed: true, chunks: 2 })
  })
})
