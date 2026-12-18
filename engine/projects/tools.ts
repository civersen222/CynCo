/**
 * engine/projects/tools.ts — ProjectSearch, SaveArtifact, AddToKnowledge, LookAt.
 *
 * Tools see only `(input, cwd)`; the project context (home, slug, embed
 * client, event sink) is module state the loop sets when a project session
 * starts and clears when it ends. Outside a project session every tool
 * refuses by name. Files are only ever written inside the project folder.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type { ToolImpl } from '../tools/types.js'
import type { EmbedClient } from '../index/embedClient.js'
import { readPage, type PageBrowser, type Resolver, type WebFetchDeps } from '../tools/impl/webFetch.js'
import { appendJournal, areaFolderFault, isInside, isReservedFileName, projectDir, readProject, realInside, slugify, writeBytesAtomic, RESERVED_FILE_NAME } from './layout.js'
import { commitHistory, ensureHistory } from './history.js'
import { ingestFile, MAX_FILE_BYTES, type IngestEvent } from './ingest.js'
import { searchProjects } from './search.js'
import { IMAGE_EXTS } from './extract/index.js'
import { imageMime } from '../vision/lookRunner.js'
import type { AskResult } from '../vision/lookClient.js'
import { imageDimensions } from '../vision/imageSize.js'
import { BOX_MAX_PIXELS, cropTiles, tileGrid } from '../vision/tiles.js'
import { picturePiecesForModel } from '../vision/pictures.js'
import { missingFileHint } from '../tools/impl/pathHint.js'

/** `ask`: the image box's aimed look (`LookRunner.ask`), for LookAt; absent = no vision model configured. `sees`: whether the model serving this chat is shown pictures itself (`Provider.seesPictures`), asked at each call because the owner may switch models mid-chat; with it LookAt shows the picture to the model (F334). */
/** Which of the owner's messages a turn answers, and of which engine boot (the 3D view's Apply, 2026-12-10: `engine/print3d/editRecord.ts`). */
export type TurnStamp = { boot: string; serial: number }
export type ProjectToolContext = { home: string; slug: string; embed: EmbedClient | null; embedModel: string; emit?: (e: IngestEvent) => void; ask?: (bytes: Uint8Array, mime: string, question: string) => Promise<AskResult>; sees?: () => boolean; turn?: () => TurnStamp; chatFile?: () => string | null; reviewingBatch?: () => string | null }
let context: ProjectToolContext | null = null
let pageDeps: WebFetchDeps | null = null
export function setProjectToolContext(ctx: ProjectToolContext | null): void { context = ctx }
export function getProjectToolContext(): ProjectToolContext | null { return context }
/** A stand-in network has no browser behind it unless the test hands one in. */
const NO_BROWSER: PageBrowser = {
  unavailable: () => 'a stand-in network has no browser',
  read: async () => { throw new Error('a stand-in network has no browser') },
}
/**
 * Test seam for AddToKnowledge by URL: a stand-in network. A stand-in fetch has no DNS behind it, so
 * it comes with a stand-in lookup too (every name public, unless the test passes its own), and with no
 * browser unless the test passes one. With no stand-in set, the page is read as WebFetch reads it
 * (`readPage`'s defaults: the real fetch behind the real lookup, and the engine's browser where there is one).
 */
export function setProjectFetch(f: typeof fetch | null, resolve: Resolver = async () => ['93.184.216.34'], browser: PageBrowser = NO_BROWSER): void {
  pageDeps = f ? { guard: { fetch: f, resolve }, browser } : null
}

/** A name for a page that has no title: the last part of its address, else its host. */
function nameFromUrl(url: string): string {
  try {
    const u = new URL(url)
    return basename(u.pathname) || u.hostname || 'page'
  } catch (e) {
    console.log(`[projects] no name could be read from the address ${url}: ${e instanceof Error ? e.message : String(e)}`)
    return 'page'
  }
}

const NOT_IN_PROJECT = (tool: string) => ({ output: `${tool} is only available inside a project chat.`, isError: true })

/**
 * Put a tool's file at `<area>/<rel>` the way an upload lands (`landIn`, `api.ts`): never out of the project (an
 * area that is a junction is refused) and never through what sits at the name (the fresh file replaces a link or a
 * second name planted there). Null when written; otherwise the sentence the model gets. Until 2026-12-08 the tools
 * wrote with a plain `writeFileSync` / `copyFileSync`: the model can plant a link in the project, and the tool's own
 * write then left the project, which is the one thing the file-tool fence forbids the model.
 */
function landInProject(dir: string, slug: string, area: 'knowledge' | 'artifacts', rel: string, bytes: Uint8Array): string | null {
  const real = areaFolderFault(dir, area)
  if (real !== null) {
    console.warn(`[projects] write refused: ${area}/ of ${slug} resolves to ${real}`)
    return `${area}/ is not a folder inside this project; nothing was written`
  }
  try {
    writeBytesAtomic(join(dir, area, rel), bytes)
    return null
  } catch (e) {
    console.error(`[projects] ${rel} could not be written into ${area}/ of ${slug}: ${e instanceof Error ? e.message : String(e)}`)
    return `${area}/${rel} could not be written: ${e instanceof Error ? e.message : String(e)}`
  }
}

function safeName(raw: unknown): { ok: true; name: string } | { ok: false; reason: string } {
  const s = String(raw ?? '').trim()
  if (!s) return { ok: false, reason: 'name is required' }
  if (/[\\/]/.test(s) || s.includes('..')) return { ok: false, reason: 'name must not contain path separators or ".."' }
  return { ok: true, name: slugify(s) }
}

export const projectSearchTool: ToolImpl = {
  name: 'ProjectSearch',
  description: 'Search this project\'s knowledge, artifacts and past chats (or every project with allProjects). Returns passages with their file and heading.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What to look for, in plain words' },
      allProjects: { type: 'boolean', description: 'Search every project instead of this one (default false)' },
      kinds: { type: 'array', items: { type: 'string', enum: ['knowledge', 'artifact', 'chat'] }, description: 'Restrict to these kinds' },
      limit: { type: 'number', description: 'Max hits (default 8, max 20)' },
    },
    required: ['query'],
  },
  tier: 'auto', core: false,
  execute: async (input) => {
    if (!context) return NOT_IN_PROJECT('ProjectSearch')
    const query = String(input.query ?? '').trim()
    if (!query) return { output: 'query is required', isError: true }
    const r = await searchProjects({ home: context.home, embed: context.embed }, {
      query, scope: input.allProjects === true ? 'all' : { slug: context.slug },
      kinds: Array.isArray(input.kinds) ? (input.kinds as ('knowledge' | 'artifact' | 'chat')[]) : undefined,
      limit: Math.min(Number(input.limit) || 8, 20),
    })
    const lines = r.hits.map(h => `${h.projectName} › ${h.filePath} › ${h.heading} (${h.ordinal}): ${h.passage.replace(/\s+/g, ' ').slice(0, 400)}`)
    const skipped = r.skipped.length ? `\n(skipped: ${r.skipped.map(s => `${s.slug}: ${s.reason}`).join('; ')})` : ''
    return { output: (lines.length ? lines.join('\n') : `No passages found for "${query}" (${r.mode} search).`) + skipped, isError: false }
  },
}

export const saveArtifactTool: ToolImpl = {
  name: 'SaveArtifact',
  description: 'Save a named artifact (spec, plan, list, draft) into this project\'s artifacts folder so the user keeps it. Returns the saved path.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'A short name; becomes the file name' },
      content: { type: 'string', description: 'The full content' },
      kind: { type: 'string', enum: ['md', 'txt', 'json'], description: 'File kind (default md)' },
    },
    required: ['name', 'content'],
  },
  tier: 'auto', core: false,
  execute: async (input) => {
    if (!context) return NOT_IN_PROJECT('SaveArtifact')
    // A typed extension ("crane-and-resin.md") is the user's own kind, not part
    // of the name: slugified whole it became `crane-and-resin-md.md`.
    const typed = typeof input.name === 'string' ? input.name.trim().match(/^(.*)\.(md|txt|json)$/i) : null
    const n = safeName(typed ? typed[1] : input.name)
    if (!n.ok) return { output: n.reason, isError: true }
    const content = String(input.content ?? '')
    if (!content.trim()) return { output: 'content is empty', isError: true }
    const kind = ['md', 'txt', 'json'].includes(String(input.kind)) ? String(input.kind) : typed ? typed[2].toLowerCase() : 'md'
    const dir = projectDir(context.home, context.slug)
    const rel = `${n.name}.${kind}`
    // artifacts/index.json is the area's own record; an artifact named that
    // would overwrite it and empty the artifact list.
    if (isReservedFileName(rel)) return { output: `"${RESERVED_FILE_NAME}" is reserved for the project's own file index; choose another name`, isError: true }
    const refused = landInProject(dir, context.slug, 'artifacts', rel, new TextEncoder().encode(content.endsWith('\n') ? content : content + '\n'))
    if (refused) return { output: refused, isError: true }
    await ingestFile({ home: context.home, embed: context.embed, embedModel: context.embedModel, emit: context.emit }, context.slug, 'artifact', rel, 'chat')
    await ensureHistory(dir)
    await commitHistory(dir, [`artifacts/${rel}`, 'artifacts/index.json', 'journal.md'], `artifact: save ${rel}`)
    return { output: `Saved artifacts/${rel}`, isError: false }
  },
}

export const addToKnowledgeTool: ToolImpl = {
  name: 'AddToKnowledge',
  description: 'File something into this project\'s knowledge: an artifact or project file by path, or a web page by url (saved as text with its source). It is indexed for ProjectSearch.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'A file inside this project (e.g. artifacts/plan.md)' },
      url: { type: 'string', description: 'A web page to fetch and keep' },
      name: { type: 'string', description: 'Name for the knowledge file (default: from the path or page title)' },
    },
  },
  tier: 'auto', core: false,
  execute: async (input, _cwd, signal) => {
    if (!context) return NOT_IN_PROJECT('AddToKnowledge')
    const dir = projectDir(context.home, context.slug)
    const meta = readProject(context.home, context.slug)
    if (!meta) return { output: 'project is gone', isError: true }
    const deps = { home: context.home, embed: context.embed, embedModel: context.embedModel, emit: context.emit }
    if (typeof input.url === 'string' && input.url.trim()) {
      const url = input.url.trim()
      // The page as WebFetch reads it (F306): the guarded request, `pageToText`, the browser where the site refused
      // the plain request, and the text WebFetch kept when it has just read this page.
      const page = await readPage(url, { signal }, pageDeps ?? {})
      if (!page.ok) return { output: page.output, isError: true }
      const text = page.text.trim()
      if (!text) return { output: `Nothing was filed: ${url} has no readable text.`, isError: true }
      const title = page.title.trim().slice(0, 200) || nameFromUrl(url)
      // A name the caller gives is held to the rule for names; a page's own title is only ever slugified
      // ("TCP/IP ..." is a title, not a path). A title with no letter or digit a file name keeps (one in Japanese)
      // would slugify to "project" for every such page, so the file is then named from the address.
      const fileStem = /[a-z0-9]/i.test(title) ? title : nameFromUrl(url)
      const n = input.name === undefined || input.name === null ? { ok: true as const, name: slugify(fileStem) } : safeName(input.name)
      if (!n.ok) return { output: n.reason, isError: true }
      const rel = `${n.name}.md`
      const refused = landInProject(dir, context.slug, 'knowledge', rel, new TextEncoder().encode(`Source: ${url}\n\n# ${title}\n\n${text}\n`))
      if (refused) return { output: refused, isError: true }
      const ev = await ingestFile(deps, context.slug, 'knowledge', rel, 'research')
      await ensureHistory(dir)
      await commitHistory(dir, [`knowledge/${rel}`, 'knowledge/index.json', 'journal.md'], `knowledge: add ${rel} (research)`)
      return { output: `Added knowledge/${rel}${ev.indexed ? '' : ` (kept but not indexed: ${ev.reason})`}`, isError: false }
    }
    if (typeof input.path === 'string' && input.path.trim()) {
      const abs = resolve(dir, input.path.trim())
      // The real path: a link inside the project pointing outside it is outside.
      const where = realInside(dir, abs)
      if (!where.inside) return { output: `path must be inside this project: ${where.real}`, isError: true }
      if (!existsSync(abs)) return { output: `no such file: ${input.path}`, isError: true }
      if (!statSync(abs).isFile()) return { output: `not a file: ${input.path}`, isError: true }
      if (isReservedFileName(abs)) return { output: `"${RESERVED_FILE_NAME}" is the project's own file index, not a file to add`, isError: true }
      const n = safeName(input.name ?? basename(abs).replace(/\.[^.]+$/, ''))
      if (!n.ok) return { output: n.reason, isError: true }
      const ext = basename(abs).includes('.') ? basename(abs).slice(basename(abs).lastIndexOf('.')) : '.md'
      const rel = `${n.name}${ext}`
      // knowledge/index.json is the area's own record; a copy named that would replace it.
      if (isReservedFileName(rel)) return { output: `"${RESERVED_FILE_NAME}" is reserved for the project's own file index; choose another name`, isError: true }
      if (statSync(abs).size > MAX_FILE_BYTES) return { output: `${input.path} is larger than ${MAX_FILE_BYTES} bytes; it was not added`, isError: true }
      const refused = landInProject(dir, context.slug, 'knowledge', rel, new Uint8Array(readFileSync(abs)))
      if (refused) return { output: refused, isError: true }
      const fromArtifacts = isInside(join(dir, 'artifacts'), abs)
      const ev = await ingestFile(deps, context.slug, 'knowledge', rel, fromArtifacts ? 'artifact' : 'uploaded')
      if (fromArtifacts) {
        appendJournal(dir, 'artifact.promoted', `${basename(abs)} → knowledge/${rel}`)
      }
      await ensureHistory(dir)
      await commitHistory(dir, [`knowledge/${rel}`, 'knowledge/index.json', 'journal.md'], `knowledge: add ${rel}`)
      return { output: `Added knowledge/${rel}${ev.indexed ? '' : ` (kept but not indexed: ${ev.reason})`}`, isError: false }
    }
    return { output: 'give either path or url', isError: true }
  },
}

/** The areas a path may start with as it is: the owner's material, the chat's artifacts, a model's four-view picture. Any other path is tried under knowledge/ first. */
const LOOK_AREAS = ['knowledge', 'artifacts', 'models'] as const
/** The project's own history and index: never a picture's place. */
const LOOK_NEVER = ['.git', '.cynco'] as const
const LOOK_REFUSAL = 'LookAt: the file must be a picture inside this project folder.'

/**
 * The picture a LookAt call names: its project path and where it really is. Any picture inside the project folder
 * (F334): until then only knowledge/, artifacts/ and models/ were allowed, a render the chat had made under tools/
 * was refused as "not in this project", and the model copied its frames into knowledge/ to have them looked at. A full
 * path inside the project is taken as its project path, because the chat's shell works with full paths. A path that
 * does not start with one of `LOOK_AREAS` is looked for under knowledge/ first (a bare name has always meant that),
 * then as it is written. A picture that is not there is answered with what the folder holds (`missingFileHint`).
 */
function lookTarget(dir: string, file: unknown): { rel: string; real: string } | { refusal: string } {
  let raw = String(file ?? '').trim().replace(/\\/g, '/')
  const root = dir.replace(/\\/g, '/').replace(/\/+$/, '')
  if (raw.toLowerCase().startsWith(`${root.toLowerCase()}/`)) raw = raw.slice(root.length + 1)
  raw = raw.replace(/^(\.\/)+/, '')
  const parts = raw.split('/')
  if (!raw || raw.startsWith('/') || /^[a-z]:/i.test(raw) || parts.includes('..') || LOOK_NEVER.some(n => parts[0].toLowerCase() === n)) return { refusal: LOOK_REFUSAL }
  const ext = raw.toLowerCase().slice(raw.lastIndexOf('.'))
  if (!IMAGE_EXTS.has(ext)) return { refusal: `LookAt: ${raw} is not a picture (${[...IMAGE_EXTS].join(', ')}).` }
  const candidates = LOOK_AREAS.some(a => raw.startsWith(`${a}/`)) ? [raw] : [`knowledge/${raw}`, raw]
  for (const rel of candidates) {
    const abs = resolve(dir, rel)
    if (!isInside(dir, abs) || !existsSync(abs) || !statSync(abs).isFile()) continue
    const real = realInside(dir, abs)
    // A link that leads out of the project is not this project's picture.
    return real.inside ? { rel, real: real.real } : { refusal: LOOK_REFUSAL }
  }
  // What is there instead, as the file tools answer a path that does not exist (`isWrongPathAnswer`: a guessed path is no failure of the tool, F178).
  return { refusal: `LookAt: ${raw} is not in this project.\n${missingFileHint(resolve(dir, candidates[candidates.length - 1]))}` }
}

/**
 * LookAt — the chat model looks at a picture in this project.
 *
 * A model served with its vision file (`ProjectToolContext.sees`) is shown the picture itself (F334): the answer says
 * so and carries the picture (`ToolResult.pictures`), and the model answers its own question from what it sees. Until
 * 2026-12-17 every look went to the image box, a second PC that sleeps: with it asleep each call failed, the trust
 * score hid the tool, and a chat that rendered its own frames said it could not see them and counted pixels instead.
 * `zoom` "on" shows a large picture in two to four close-up pieces (`picturePiecesForModel`); the whole picture, shrunk
 * to what the model keeps, is the default, because each piece costs up to 4,096 tokens of the context.
 *
 * A model that cannot see asks the image box one question and gets words back (F191: the upload-time look reads text
 * and describes, but "which item is selected" on a dense screen came back empty four times out of four; aimed, the box
 * answered in under 4 s). The box's zoom (F192): it keeps ~4 MP of any picture, so on a 12 MP photo of a table the
 * checkboxes, bold names and small marks were read wrong. With `zoom` auto a picture larger than that is cut into two
 * to four tiles (`engine/vision/tiles.ts`) and each tile is asked the question at full detail; the answers come back
 * labelled by place. One look per tile is the cost; the grid depends on the picture's size, never on the question.
 */
export const lookAtTool: ToolImpl = {
  name: 'LookAt',
  description: 'Look at a picture in this project: any picture file in the project folder (a render or screenshot you just made, wherever you saved it; a photo in knowledge/; a picture in artifacts/, images/ or models/). With this tool\'s answer you are shown the picture itself, and you answer your question from what you see; when the model serving this chat has no vision file, the image box answers your question in words instead. The answer says which. Use it every time you make or change a picture, before you tell the owner what it shows: never judge a picture from a build log or by counting pixels, and never say you cannot see a picture unless this tool has just refused. zoom "on" gives a large picture in 2 to 4 close-up pieces, for small things (checkboxes, fine print, little marks); it costs more context, so use it only then. It says what a picture shows; it is no ruler: on a model\'s picture do not ask it for a size, a place, a count or which side something is on (MakeModel\'s answer and its measure give those, exactly).',
  inputSchema: {
    type: 'object',
    properties: {
      file: { type: 'string', description: 'The picture\'s path in the project, e.g. tools/render/frame-0720.png or knowledge/photo.jpg; a full path inside the project folder works too (a bare name is looked for in knowledge/ first)' },
      question: { type: 'string', description: 'What you want to find out from the picture, in plain words' },
      zoom: { type: 'string', enum: ['auto', 'on', 'off'], description: 'auto (default) and off: the whole picture; on: 2 to 4 close-up pieces of a large picture, for small detail' },
    },
    required: ['file', 'question'],
  },
  tier: 'auto', core: false,
  execute: async (input) => {
    if (!context) return NOT_IN_PROJECT('LookAt')
    const sees = context.sees?.() === true
    if (!sees && !context.ask) return { output: 'LookAt: no image box is configured (LOCALCODE_VISION_URL unset); pictures cannot be read in this chat.', isError: true }
    const target = lookTarget(projectDir(context.home, context.slug), input.file)
    if ('refusal' in target) return { output: target.refusal, isError: true }
    const { rel } = target
    const question = String(input.question ?? '').trim()
    if (!question) return { output: 'LookAt: question is required.', isError: true }
    let note = ''
    if (sees) {
      const shown = picturePiecesForModel(target.real, input.zoom === 'on')
      if (shown.ok) {
        const [first] = shown.pieces
        const what = shown.pieces.length === 1
          ? `${rel} (${first.width}x${first.height}) is shown to you with this answer.`
          : `${rel} is shown to you with this answer in ${shown.pieces.length} close-up pieces, in this order: ${shown.pieces.map(p => p.label).join(', ')}.`
        return { output: `${what} Look at it yourself and answer your question: ${question}`, isError: false, pictures: shown.pieces.map(p => p.block) }
      }
      // A format the chat model is not sent (WebP, GIF) or a file that cannot be decoded: the image box, where there is one.
      if (!context.ask) return { output: `LookAt: ${rel} cannot be shown to you: ${shown.reason}.`, isError: true }
      note = `(${rel} could not be shown to you: ${shown.reason}; the image box was asked instead)\n`
    }
    const ask = context.ask
    if (!ask) return { output: 'LookAt: no image box is configured (LOCALCODE_VISION_URL unset); pictures cannot be read in this chat.', isError: true }
    const bytes = new Uint8Array(readFileSync(target.real)), mime = imageMime(rel)
    const zoom = input.zoom === 'on' ? 'on' : input.zoom === 'off' ? 'off' : 'auto'
    const dims = zoom === 'off' ? null : imageDimensions(bytes)
    const grid = dims && (zoom === 'on' || dims.width * dims.height > BOX_MAX_PIXELS) ? tileGrid(dims.width, dims.height) : null
    if (grid && grid.length > 1) {
      let tiles: Array<{ label: string; bytes: Uint8Array }> | null = null
      try { tiles = cropTiles(bytes, mime, grid) } catch (e) { note += `(zoom unavailable: ${e instanceof Error ? e.message : String(e)}; looked at the whole picture)\n` }
      if (tiles) {
        // One tile at a time: the box runs one model, and the order of the answers is the order of the places.
        const answers: string[] = []; let ms = 0; let model = ''; let ok = 0
        for (const t of tiles) {
          const r = await ask(t.bytes, 'image/jpeg', `${question}\n(This is the ${t.label} of a larger picture; answer for what this part shows.)`)
          if (r.ok) { ok++; ms += r.ms; model = r.model; answers.push(`[${t.label}] ${r.answer}`) } else answers.push(`[${t.label}] ${r.reason}`)
        }
        if (ok === 0) return { output: `LookAt: ${answers.join('; ')}`, isError: true }
        return { output: `${note}Looked closely: ${tiles.length} tiles (${tiles.map(t => t.label).join(', ')}), each answered for its part.\n${answers.join('\n')}\n(image box, ${model}, ${(ms / 1000).toFixed(1)} s total)`, isError: false }
      }
    }
    const r = await ask(bytes, mime, question)
    if (!r.ok) return { output: `LookAt: ${r.reason}`, isError: true }
    return { output: `${note}${r.answer}\n(image box, ${r.model}, ${(r.ms / 1000).toFixed(1)} s)`, isError: false }
  },
}
