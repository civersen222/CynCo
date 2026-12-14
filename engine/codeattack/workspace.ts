/**
 * engine/codeattack/workspace.ts: the folder one code attack works in, and how it goes away.
 *
 *   <work root>/codeattack-<run id>/
 *     repo/          the throwaway clone at the pinned commit (`git clone --no-hardlinks`): the run's
 *                    mission folder. Never labelled low: the model writes into it through the Write
 *                    tool, which runs in the engine at medium integrity behind the path check, and a
 *                    claim's test, at low integrity, can read it and write nothing in it.
 *     node_modules/  a copy of the checkout's installed packages, made here with no download. Node and
 *                    vite find packages in a parent folder of the clone, so the clone needs no packages
 *                    of its own. Medium integrity: a low process can read it and write nothing in it,
 *                    so no test changes what the next test loads, and nothing in it leads back to the
 *                    live checkout's own folder.
 *     harness/       the test shim (prove.ts), medium.
 *     task/, state/  the one-shot's task and outcome files, and its run state (LOCALCODE_RUN_STATE_DIR),
 *                    so nothing of the engine's lands in the clone.
 *
 * The work root is the harness's temp folder unless a caller names another. Everything here is
 * removed with the run by `removeWorkFolder`, a walk that never enters a link: a link planted
 * anywhere in the folder is removed as an entry, and what it points to is not touched.
 */
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { listEntries } from '../realPath.js'

export const WORK_PREFIX = 'codeattack-'
/** The checkout's packages folder holds about 2,500 files (2026-12-14); a copy of far more is refused. */
export const PACKAGES_MAX_ENTRIES = 50_000

export interface WorkFolder { dir: string; repo: string; packages: string; harness: string; task: string; state: string }

export function workFolderOf(root: string, runId: string): WorkFolder {
  const dir = join(resolve(root), `${WORK_PREFIX}${runId}`)
  return { dir, repo: join(dir, 'repo'), packages: join(dir, 'node_modules'), harness: join(dir, 'harness'), task: join(dir, 'task'), state: join(dir, 'state') }
}

/** Creates the folder (never one that exists) and its harness folders; the clone and the copy make their own. */
export function makeWorkFolder(root: string, runId: string): WorkFolder {
  const w = workFolderOf(root, runId)
  mkdirSync(w.dir)
  for (const d of [w.harness, w.task, w.state]) mkdirSync(d)
  return w
}

/**
 * The checkout's `node_modules` copied to `to`, file by file, without its `.bin` folders (command shims,
 * links off Windows, which the harness does not use). Any other link is a refusal (a copy would carry it,
 * and a test would then reach whatever it points to); so is a tree past the cap.
 * Throws with the reason.
 */
export function copyPackages(from: string, to: string, maxEntries = PACKAGES_MAX_ENTRIES): { files: number; bytes: number } {
  let files = 0
  let bytes = 0
  let seen = 0
  const walk = (src: string, dst: string): void => {
    mkdirSync(dst)
    for (const e of listEntries(src)) {
      if (++seen > maxEntries) throw new Error(`the packages folder ${from} holds more than ${maxEntries} entries; it is not copied`)
      const s = join(src, e.name), d = join(dst, e.name)
      // The command shims: npm makes them links off Windows. The harness starts vitest by its own path and needs none.
      if (e.name === '.bin' && e.kind !== 'file') continue
      if (e.kind === 'link') throw new Error(`the packages folder holds a link (${s}); it is not copied, because a test would reach what it points to`)
      if (e.kind === 'dir') { walk(s, d); continue }
      copyFileSync(s, d)
      files++
      bytes += lstatSync(d).size
    }
  }
  walk(from, to)
  return { files, bytes }
}

export type Entry = { kind: 'file' | 'dir' | 'link'; size: number; hash: string }

/** Every entry under `dir`, by forward-slash relative path: files with their size and SHA-256; links never entered. */
export function snapshotTree(dir: string): Map<string, Entry> {
  const out = new Map<string, Entry>()
  const walk = (abs: string, rel: string): void => {
    for (const e of listEntries(abs)) {
      const p = join(abs, e.name), r = rel ? `${rel}/${e.name}` : e.name
      if (e.kind === 'link') { out.set(r, { kind: 'link', size: 0, hash: '' }); continue }
      if (e.kind === 'dir') { out.set(r, { kind: 'dir', size: 0, hash: '' }); walk(p, r); continue }
      const bytes = readFileSync(p)
      out.set(r, { kind: 'file', size: bytes.length, hash: createHash('sha256').update(bytes).digest('hex') })
    }
  }
  walk(dir, '')
  return out
}

export interface TreeDiff { added: string[]; changed: string[]; removed: string[] }

export function diffTrees(before: Map<string, Entry>, after: Map<string, Entry>): TreeDiff {
  const added: string[] = [], changed: string[] = [], removed: string[] = []
  for (const [k, a] of after) {
    const b = before.get(k)
    if (!b) added.push(k)
    else if (b.kind !== a.kind || b.size !== a.size || b.hash !== a.hash) changed.push(k)
  }
  for (const k of before.keys()) if (!after.has(k)) removed.push(k)
  return { added: added.sort(), changed: changed.sort(), removed: removed.sort() }
}

/**
 * Removes a work folder by a walk that never enters a link: a link (a symbolic link, a junction of
 * either form) is removed as an entry of its folder, and its target is not touched. Refuses a
 * folder that is not a `codeattack-<run id>` folder directly in `root`. Never throws: what could not
 * be removed is named in `left`.
 */
export function removeWorkFolder(dir: string, root: string): { removed: boolean; left: string[] } {
  const abs = resolve(dir)
  const fold = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)
  if (fold(dirname(abs)) !== fold(resolve(root)) || !basename(abs).startsWith(WORK_PREFIX)) {
    return { removed: false, left: [`${abs} is not a ${WORK_PREFIX}* folder directly in ${root}; nothing was removed`] }
  }
  const left: string[] = []
  const walk = (d: string): void => {
    let entries: ReturnType<typeof listEntries>
    try { entries = listEntries(d) } catch (e) { left.push(`${d} (${(e as Error).message})`); return }
    for (const { name, kind } of entries) {
      const p = join(d, name)
      try {
        if (kind === 'link') {
          // A junction or a link to a folder goes with rmdir, a link to a file with unlink; neither enters it.
          try { rmdirSync(p) } catch { unlinkSync(p) }
        } else if (kind === 'dir') {
          walk(p)
          rmdirSync(p)
        } else {
          // git keeps its pack files read-only, which Windows will not unlink: the attribute goes first.
          try { unlinkSync(p) } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EPERM') throw e
            chmodSync(p, 0o666)
            unlinkSync(p)
          }
        }
      } catch (e) {
        left.push(`${p} (${(e as Error).message})`)
      }
    }
  }
  try { lstatSync(abs) } catch { return { removed: true, left } }
  walk(abs)
  try { rmdirSync(abs) } catch (e) { left.push(`${abs} (${(e as Error).message})`) }
  return { removed: left.length === 0, left }
}
