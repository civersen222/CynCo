/**
 * engine/backup/walk.ts: how many files a source holds tonight, and which folders the settings mean.
 *
 * Nothing here enters a link: every entry's kind comes from `listEntries` (engine/realPath.ts), which
 * also knows the junctions `lstat` takes for folders. A deletion once travelled through one (F242).
 */
import { join } from 'node:path'
import { isLinkEntry, listEntries } from '../realPath.js'
import { jobFor, splitEach } from './plan.js'
import type { BackupConfig, CopyJob, SourceSpec } from './plan.js'

const errorCode = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? 'no error code'
const fold = (s: string): string => (process.platform === 'win32' ? s.toLowerCase() : s)

/**
 * The files under `root`, without the folders named in `excludeDirs` (at any depth, in any case, as
 * robocopy's /XD reads them) and without links. A root that is itself a link counts as not there. A
 * folder that cannot be listed counts nothing (the count errs towards "it shrank") and is told in
 * `unlisted`, which is absent when there is none: no files and one such folder is not an empty source.
 * `inGit` (absent when none) is how many of `files` lie in a folder named `.git`: git packs its own
 * store into a few files by itself, so `mirrorVerdict` compares the files outside it.
 * `links` (absent when none) is how many links were met, whatever their name: none was entered.
 */
export function countFiles(root: string, excludeDirs: readonly string[]): { exists: boolean; files: number; unlisted?: number; inGit?: number; links?: number } {
  if (isLinkEntry(root) === true) return { exists: false, files: 0 }
  const excluded = new Set(excludeDirs.map(d => d.toLowerCase()))
  const waiting = [{ dir: root, git: false }]
  let files = 0
  let inGit = 0
  let unlisted = 0
  let links = 0
  for (let at = waiting.pop(); at !== undefined; at = waiting.pop()) {
    let entries: ReturnType<typeof listEntries>
    try {
      entries = listEntries(at.dir)
    } catch (e) {
      const code = errorCode(e)
      if (at.dir === root && (code === 'ENOENT' || code === 'ENOTDIR')) return { exists: false, files: 0 }
      unlisted++
      continue
    }
    for (const e of entries) {
      if (e.kind === 'link') links++
      else if (e.kind === 'file') {
        files++
        if (at.git) inGit++
      } else if (e.kind === 'dir' && !excluded.has(e.name.toLowerCase())) {
        waiting.push({ dir: join(at.dir, e.name), git: at.git || e.name.toLowerCase() === '.git' })
      }
    }
  }
  return { exists: true, files, ...(unlisted > 0 ? { unlisted } : {}), ...(inGit > 0 ? { inGit } : {}), ...(links > 0 ? { links } : {}) }
}

/** What a folder an `each` or a `reposUnder` looks at turned out to be. */
type Match = { from: string } | 'link' | 'no-repo' | 'other'

/** `base` followed down through `segments`, when each of them is a real folder there. Throws what `listEntries` throws. */
function folderBelow(base: string, segments: readonly string[]): Match {
  let at = base
  for (const segment of segments) {
    const hit = listEntries(at).find(e => fold(e.name) === fold(segment))
    if (hit === undefined || hit.kind === 'file') return 'other'
    if (hit.kind === 'link') return 'link'
    at = join(at, hit.name)
  }
  return { from: at }
}

/** What an `each` or a `reposUnder` source finds: the folder to list, the names it passes over, and what a child is. */
function searchOf(spec: SourceSpec): { root: string; skipped: Set<string>; match: (child: string) => Match } | null {
  if ('each' in spec) {
    const split = splitEach(spec.each)
    return split && { root: split.base, skipped: new Set(), match: child => folderBelow(child, split.after) }
  }
  if ('reposUnder' in spec) {
    return {
      root: spec.reposUnder,
      skipped: new Set((spec.skip ?? []).map(fold)),
      match: child => (listEntries(child).some(e => e.name === '.git') ? { from: child } : 'no-repo'),
    }
  }
  return null
}

/**
 * Tonight's jobs. A new project or repository is covered from its first night because the folders are
 * looked for each time. Notes name a source and an error code, never a path.
 * Beside the jobs it names what is not one: `links` (a folder that is a link and was not looked into), `noRepo` (one
 * under a `reposUnder` root without a repository) and `unlisted` (a source, or one folder of it, that could not be
 * looked into, so that nobody can say what is there).
 */
export function expandSources(config: BackupConfig): { jobs: CopyJob[]; databases: Array<{ name: string; files: string[] }>; notes: string[]; links: string[]; unlisted: string[]; noRepo: string[] } {
  const jobs: CopyJob[] = []
  const databases: Array<{ name: string; files: string[] }> = []
  const notes: string[] = []
  const links: string[] = []
  const unlisted: string[] = []
  const noRepo: string[] = []
  for (const spec of config.sources) {
    if ('databases' in spec) {
      databases.push({ name: spec.name, files: [...spec.databases] })
      continue
    }
    if ('path' in spec) {
      // Still a job, so that the night says "missing" (countFiles) instead of passing over it.
      if (isLinkEntry(spec.path) === true) notes.push(`${spec.name}: its folder is a link, and the backup follows none`)
      jobs.push(jobFor(config, spec.name, spec.path, spec))
      continue
    }
    const search = searchOf(spec)
    if (search === null) {
      notes.push(`${spec.name}: its pattern has not exactly one * segment`)
      continue
    }
    if (isLinkEntry(search.root) === true) {
      unlisted.push(spec.name)
      notes.push(`${spec.name}: its folder is a link, and the backup follows none`)
      continue
    }
    let children: ReturnType<typeof listEntries>
    try {
      children = listEntries(search.root).filter(e => e.kind !== 'file' && !search.skipped.has(fold(e.name))).sort((a, b) => (a.name < b.name ? -1 : 1))
    } catch (e) {
      unlisted.push(spec.name)
      notes.push(`${spec.name}: its folder could not be listed (${errorCode(e)})`)
      continue
    }
    let found = 0
    for (const { name, kind } of children) {
      const full = `${spec.name}/${name}`
      try {
        const hit = kind === 'link' ? 'link' : search.match(join(search.root, name))
        if (hit === 'link') links.push(full)
        else if (hit === 'no-repo') noRepo.push(full)
        else if (hit !== 'other') {
          jobs.push(jobFor(config, full, hit.from, spec))
          found++
        }
      } catch (e) {
        unlisted.push(full)
        notes.push(`${full}: could not be looked into (${errorCode(e)})`)
      }
    }
    if (found === 0) notes.push(`${spec.name}: found no folder to copy`)
  }
  return { jobs, databases, notes, links, unlisted, noRepo }
}
