/**
 * engine/projects/layout.ts — a project on disk.
 *
 * One folder per project under the projects home. The folder is the truth;
 * every other record (registry, file indexes, journal) is derived from or
 * appended beside it. Nothing here reaches the engine loop: this module is
 * plain filesystem shape, so it can be tested against a temp dir alone.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, renameSync, unlinkSync, lstatSync, openSync, fstatSync, readSync, closeSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

export type ProjectMeta = { schema: 1; slug: string; name: string; description: string; tags: string[]; createdAt: string }
export type FileOrigin = 'pasted' | 'uploaded' | 'phone' | 'research' | 'artifact' | 'chat' | 'draft'
/** `cut`: how many of the file's chunks the embedding server would not read whole (their vector covers their first part; F330). Absent when none. */
export type FileRecord = { sha256: string; addedAt: string; origin: FileOrigin; indexed: boolean; reason?: string; chunks?: number; cut?: number; embedModel?: string }
export type FileIndex = { files: Record<string, FileRecord> }
export type JournalEvent =
  | 'created' | 'knowledge.added' | 'knowledge.removed' | 'knowledge.unindexed'
  | 'artifact.saved' | 'artifact.unindexed' | 'artifact.removed' | 'artifact.promoted' | 'chat.opened' | 'chat.renamed'
  | 'index.rebuilt' | 'history.failed' | 'registry.rebuilt' | 'image.generated' | 'image.failed'
  | 'draft.added' | 'draft.accepted' | 'draft.discarded' | 'model.built'

export const INSTRUCTIONS_HINT = '<!-- Standing instructions for every chat in this project. Write them below this line. -->\n'
export const PLAN_TEMPLATE = '# Plan\n\n<!-- One checkbox item per line: - [ ] item -->\n'

export function projectsHome(env: NodeJS.ProcessEnv = process.env): string {
  const v = env.LOCALCODE_PROJECTS_HOME
  return v && v.trim() ? v : join(homedir(), 'cynco-projects')
}

export function slugify(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/g, '')
  return s || 'project'
}

export function uniqueSlug(name: string, taken: (slug: string) => boolean): string {
  const base = slugify(name)
  if (!taken(base)) return base
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${base.slice(0, 64 - String(n).length - 1)}-${n}`
    if (!taken(candidate)) return candidate
  }
  throw new Error(`no free slug for "${name}"`)
}

/** The one spelling of a valid slug; `projectDir`/`readProject` refuse anything
 *  else so a slug carrying `../` or a path separator can never resolve
 *  outside the projects home, whatever the caller (an API handler, a tool,
 *  a direct unit test) decoded it from. */
export const SLUG_RE = /^[a-z0-9-]{1,64}$/

export function projectDir(home: string, slug: string): string {
  if (!SLUG_RE.test(slug)) throw new Error(`bad slug: ${slug}`)
  return join(home, slug)
}

export function sha256Of(buf: Uint8Array | string): string {
  return createHash('sha256').update(buf).digest('hex')
}

// The three real-path functions live in engine/realPath.ts, so that core packages can use
// them without importing this package; they are re-exported here for every existing importer.
import { isInside, realPathOf, realInside } from '../realPath.js'
export { isInside, realPathOf, realInside }

/**
 * Where `<area>/` really leads when it is not a folder of this project, or null when it is (it is made when it is
 * missing). A junction planted there would carry a write, and the index beside it, out of the project. The one check
 * for the upload routes (`api.ts`) and the project tools (`tools.ts`).
 */
export function areaFolderFault(dir: string, area: 'knowledge' | 'artifacts'): string | null {
  const path = join(dir, area)
  mkdirSync(path, { recursive: true })
  const real = realInside(dir, path)
  return real.inside && lstatSync(path).isDirectory() ? null : real.real
}

/** The name every area's own file index uses; no artifact or knowledge file may take it. */
export const RESERVED_FILE_NAME = 'index.json'
export function isReservedFileName(name: string): boolean {
  return basename(name).toLowerCase() === RESERVED_FILE_NAME
}

/** The rename and the wait between its tries; tests hand in their own to inject a refusal. */
export type RenameOps = { rename?: (from: string, to: string) => void; wait?: (ms: number) => void }

/** What Windows answers a rename with while another handle holds the target without sharing its deletion. */
const HELD_TARGET = new Set(['EPERM', 'EBUSY', 'EACCES'])
/** The waits between the tries of one rename, in milliseconds: seven more tries, 158 ms in all. */
export const RENAME_WAITS_MS: readonly number[] = [2, 4, 8, 16, 32, 48, 48]

/** A wait that holds this thread: the writers here are synchronous, and the waits are a few milliseconds. */
function waitSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * Rename a finished temp file over its target. On Windows the rename is refused for as long as another handle holds
 * the target (git reading `index.json` for the history commit of the write before, a virus scanner, the search
 * indexer), and it is free again within milliseconds, so a refusal of that kind is tried again after each of
 * `RENAME_WAITS_MS` (F308: seen 2026-11-08 as about one failure in five of the image service's test under load,
 * `EPERM … rename images/index.json.tmp-… -> images/index.json`, and never on Linux). Any other failure, and the
 * last refusal, is thrown, with the temp file removed first. Off Windows those codes mean a permission that will not
 * change; the tries then cost their 158 ms once and the same error is thrown.
 */
function renameIntoPlace(tmp: string, path: string, ops: RenameOps): void {
  const rename = ops.rename ?? renameSync
  const wait = ops.wait ?? waitSync
  for (let attempt = 0; ; attempt++) {
    try {
      rename(tmp, path)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code
      if (code && HELD_TARGET.has(code) && attempt < RENAME_WAITS_MS.length) {
        wait(RENAME_WAITS_MS[attempt])
        continue
      }
      if (attempt > 0) console.log(`[projects] ${path} could not be replaced after ${attempt + 1} tries: ${e instanceof Error ? e.message : String(e)}`)
      try { unlinkSync(tmp) } catch (cleanup) { console.log(`[projects] could not remove ${tmp}: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`) }
      throw e
    }
  }
}

/**
 * Every JSON write here: a fresh file under an unguessable temp name, created `wx` (which never follows a link
 * planted there), then renamed into place (`renameIntoPlace`), so a link planted at the target is replaced, never
 * written through, and a reader never sees half a file. A rename that fails for good removes the temp file.
 */
export function writeJsonAtomic(path: string, value: unknown, ops: RenameOps = {}): void {
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' })
  renameIntoPlace(tmp, path, ops)
}

/** `writeJsonAtomic` for a file's bytes, with the same temp file and the same rename. Every upload lands through this. */
export function writeBytesAtomic(path: string, bytes: Uint8Array, ops: RenameOps = {}): void {
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  writeFileSync(tmp, bytes, { flag: 'wx' })
  renameIntoPlace(tmp, path, ops)
}

export function createProject(home: string, input: { name: string; description?: string; instructions?: string; tags?: string[] }): ProjectMeta {
  mkdirSync(home, { recursive: true })
  const slug = uniqueSlug(input.name, s => existsSync(join(home, s)))
  const dir = join(home, slug)
  const meta: ProjectMeta = {
    schema: 1, slug, name: input.name.trim(), description: (input.description ?? '').trim(),
    tags: [...(input.tags ?? [])].map(t => t.trim()).filter(Boolean), createdAt: new Date().toISOString(),
  }
  for (const sub of ['knowledge', 'chats', 'artifacts', 'inbox', join('.cynco', 'index')]) mkdirSync(join(dir, sub), { recursive: true })
  writeJsonAtomic(join(dir, 'project.json'), meta)
  const instr = (input.instructions ?? '').trim()
  writeFileSync(join(dir, 'instructions.md'), instr ? instr + '\n' : INSTRUCTIONS_HINT, 'utf8')
  writeJsonAtomic(join(dir, 'knowledge', 'index.json'), { files: {} })
  writeJsonAtomic(join(dir, 'artifacts', 'index.json'), { files: {} })
  writeFileSync(join(dir, 'plan.md'), PLAN_TEMPLATE, 'utf8')
  writeFileSync(join(dir, '.gitignore'), '.cynco/\n', 'utf8')
  writeFileSync(join(dir, 'journal.md'), '', 'utf8')
  appendJournal(dir, 'created', `${meta.name} (${slug})`)
  return meta
}

export function readProject(home: string, slug: string): ProjectMeta | null {
  if (!SLUG_RE.test(slug)) return null
  const p = join(home, slug, 'project.json')
  if (!existsSync(p)) return null
  try {
    const meta = JSON.parse(readFileSync(p, 'utf8')) as ProjectMeta
    return meta && meta.schema === 1 && typeof meta.slug === 'string' ? meta : null
  } catch (e) {
    console.log(`[projects] unreadable project.json at ${p}: ${e instanceof Error ? e.message : String(e)}`)
    return null
  }
}

export function writeProject(home: string, meta: ProjectMeta): void {
  writeJsonAtomic(join(home, meta.slug, 'project.json'), meta)
}

export function readInstructions(home: string, slug: string): string {
  const p = join(home, slug, 'instructions.md')
  if (!existsSync(p)) return ''
  const raw = readFileSync(p, 'utf8')
  return raw.startsWith('<!--') ? raw.replace(/^<!--[\s\S]*?-->\s*/, '').trim() : raw.trim()
}

export function writeInstructions(home: string, slug: string, text: string): void {
  const t = text.trim()
  writeFileSync(join(home, slug, 'instructions.md'), t ? t + '\n' : INSTRUCTIONS_HINT, 'utf8')
}

/**
 * The records of `files`, keyed by file name, in an object with no prototype: a file may be named `__proto__`,
 * `constructor` or `toString` (a project chat's shell may write any file inside the project), and on a plain object
 * `files['__proto__'] = record` sets the prototype instead of recording the file, and `files['toString']` answers a
 * built-in for a file never recorded (code scanning review 2026-12-14). Every reader and writer of an area's index
 * goes through this function; `index.json` on disk is unchanged.
 */
function ownFiles(files: unknown): FileIndex['files'] {
  const out = Object.create(null) as FileIndex['files']
  if (files && typeof files === 'object') {
    for (const k of Object.keys(files)) out[k] = (files as FileIndex['files'])[k]
  }
  return out
}

export function readFileIndex(dir: string, area: 'knowledge' | 'artifacts'): FileIndex {
  const p = join(dir, area, 'index.json')
  if (!existsSync(p)) return { files: ownFiles(null) }
  try {
    const v = JSON.parse(readFileSync(p, 'utf8')) as FileIndex
    return v && typeof v.files === 'object' && v.files ? { ...v, files: ownFiles(v.files) } : { files: ownFiles(null) }
  } catch (e) {
    console.log(`[projects] unreadable ${area}/index.json at ${p}: ${e instanceof Error ? e.message : String(e)}`)
    return { files: ownFiles(null) }
  }
}

export function writeFileIndex(dir: string, area: 'knowledge' | 'artifacts', index: FileIndex): void {
  mkdirSync(join(dir, area), { recursive: true })
  writeJsonAtomic(join(dir, area, 'index.json'), index)
}

export function appendJournal(dir: string, event: JournalEvent, detail: string, now: () => string = () => new Date().toISOString()): void {
  journalAppend(join(dir, 'journal.md'), `- ${now()} ${event} — ${detail.replace(/\r?\n/g, ' ')}\n`)
}

export function readJournal(dir: string, limit = 200): { at: string; event: string; detail: string }[] {
  const text = journalRead(join(dir, 'journal.md'))
  if (text === null) return []
  const out: { at: string; event: string; detail: string }[] = []
  for (const line of text.split('\n')) {
    const m = line.match(/^- (\S+) (\S+) — (.*)$/)
    if (m) out.push({ at: m[1], event: m[2], detail: m[3] })
  }
  return out.reverse().slice(0, limit)
}

// ─── the journal file is the engine's, but the model can plant anything at its name ───

/** `readJournal` reads at most this much, from the end: the History tab wants the newest lines, and a planted multi-gigabyte file must not be loaded whole. */
export const JOURNAL_READ_CAP = 8 * 1024 * 1024

/**
 * Why the engine must not write to or read `journal.md` here, or null when it
 * is a regular file or absent (the append creates it). The model can write
 * anywhere in a project, links included (`gradeProjectCall` grades `ln -s` as
 * safe), so a link planted at `journal.md` would carry the engine's own append
 * out of the project — the one thing the file-tool fence forbids the model —
 * and a FIFO or a device there would block the engine's thread on the write
 * or the read (review of F174; the image store guards its files the same way).
 * `lstat`, never `stat`: a link must be seen as a link, not as its target.
 */
function journalFault(p: string): string | null {
  try {
    const st = lstatSync(p)
    if (st.isSymbolicLink()) return 'journal.md in the project is a link; the engine writes and reads only a regular file there'
    if (!st.isFile()) return 'journal.md in the project is not a regular file; the engine writes and reads only a regular file there'
    return null
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return null
    console.log(`[projects] lstat ${p} failed: ${(e as Error).message}`)
    return `journal.md in the project could not be checked (${code ?? (e as Error).message})`
  }
}

/** Append one line, or drop it with the reason logged: a journal line is a record, never worth breaking the write it records. */
function journalAppend(p: string, line: string): void {
  const fault = journalFault(p)
  if (fault) { console.log(`[projects] ${fault} — the journal line was not written: ${line.trim()}`); return }
  try {
    appendFileSync(p, line, 'utf8')
  } catch (e) {
    console.log(`[projects] journal.md append failed (${(e as Error).message}) — the journal line was not written: ${line.trim()}`)
  }
}

/**
 * The journal text, or null when there is none to read. Opened non-blocking
 * and checked on the open descriptor (a FIFO's plain read waits for a writer
 * that never comes); over `JOURNAL_READ_CAP` only the tail is read and the cut
 * first line dropped, so the newest entries still reach the History tab.
 */
function journalRead(p: string): string | null {
  const fault = journalFault(p)
  if (fault) { console.log(`[projects] ${fault} — not read`); return null }
  let fd: number
  try {
    fd = openSync(p, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.log(`[projects] journal.md could not be opened: ${(e as Error).message}`)
    return null
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) { console.log('[projects] journal.md in the project is not a regular file — not read'); return null }
    let start = 0
    if (st.size > JOURNAL_READ_CAP) {
      start = st.size - JOURNAL_READ_CAP
      console.log(`[projects] journal.md is ${st.size} bytes, over the ${JOURNAL_READ_CAP}-byte cap; reading its tail`)
    }
    const buf = Buffer.alloc(st.size - start)
    let n = 0
    while (n < buf.length) {
      const r = readSync(fd, buf, n, buf.length - n, start + n)
      if (r === 0) break
      n += r
    }
    const text = buf.subarray(0, n).toString('utf8')
    return start === 0 ? text : text.slice(text.indexOf('\n') + 1)
  } catch (e) {
    console.log(`[projects] reading journal.md failed: ${(e as Error).message}`)
    return null
  } finally {
    try {
      closeSync(fd)
    } catch (e) {
      console.log(`[projects] closing journal.md failed: ${(e as Error).message}`)
    }
  }
}
