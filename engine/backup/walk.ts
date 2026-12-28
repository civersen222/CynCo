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
 */
export function countFiles(root: string, excludeDirs: readonly string[]): { exists: boolean; files: number; unlisted?: number; inGit?: number } {
  if (isLinkEntry(root) === true) return { exists: false, files: 0 }
  const excluded = new Set(excludeDirs.map(d => d.toLowerCase()))
  const waiting = [{ dir: root, git: false }]
  let files = 0
  let inGit = 0
  let unlisted = 0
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
      if (e.kind === 'file') {
        files++
        if (at.git) inGit++
      } else if (e.kind === 'dir' && !excluded.has(e.name.toLowerCase())) {
        waiting.push({ dir: join(at.dir, e.name), git: at.git || e.name.toLowerCase() === '.git' })
      }
    }
  }
  return { exists: true, files, ...(unlisted > 0 ? { unlisted } : {}), ...(inGit > 0 ? { inGit } : {}) }
}

/** The names of the real folders directly in `dir`, sorted. Throws what `listEntries` throws. */
function foldersIn(dir: string): string[] {
  return listEntries(dir).filter(e => e.kind === 'dir').map(e => e.name).sort()
}

/** `base` followed down through `segments`, or null when one of them is not a real folder there. */
function folderBelow(base: string, segments: readonly string[]): string | null {
  let at = base
  for (const segment of segments) {
    const hit = foldersIn(at).find(name => fold(name) === fold(segment))
    if (hit === undefined) return null
    at = join(at, hit)
  }
  return at
}

/** What an `each` or a `reposUnder` source finds: the folder to list, and what a child must be to count. */
function searchOf(spec: SourceSpec): { root: string; match: (child: string, name: string) => string | null } | null {
  if ('each' in spec) {
    const split = splitEach(spec.each)
    return split && { root: split.base, match: child => folderBelow(child, split.after) }
  }
  if ('reposUnder' in spec) {
    const skipped = new Set((spec.skip ?? []).map(fold))
    return {
      root: spec.reposUnder,
      match: (child, name) => (!skipped.has(fold(name)) && listEntries(child).some(e => e.name === '.git') ? child : null),
    }
  }
  return null
}

/**
 * Tonight's jobs. A new project or repository is covered from its first night because the folders are
 * looked for each time. Notes name a source and an error code, never a path.
 */
export function expandSources(config: BackupConfig): { jobs: CopyJob[]; databases: Array<{ name: string; files: string[] }>; notes: string[] } {
  const jobs: CopyJob[] = []
  const databases: Array<{ name: string; files: string[] }> = []
  const notes: string[] = []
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
      notes.push(`${spec.name}: its folder is a link, and the backup follows none`)
      continue
    }
    let children: string[]
    try {
      children = foldersIn(search.root)
    } catch (e) {
      notes.push(`${spec.name}: its folder could not be listed (${errorCode(e)})`)
      continue
    }
    let found = 0
    for (const name of children) {
      try {
        const from = search.match(join(search.root, name), name)
        if (from === null) continue
        jobs.push(jobFor(config, `${spec.name}/${name}`, from, spec))
        found++
      } catch (e) {
        notes.push(`${spec.name}/${name}: could not be looked into (${errorCode(e)})`)
      }
    }
    if (found === 0) notes.push(`${spec.name}: found no folder to copy`)
  }
  return { jobs, databases, notes }
}
