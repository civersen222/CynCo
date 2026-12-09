import { exec } from 'child_process'
import { harnessGitEnv } from '../harnessGit.js'
import { existsSync, mkdirSync, unlinkSync, writeFileSync, readFileSync } from 'fs'
import { join, isAbsolute } from 'path'
import type { SnapshotHash, DiffResult, FileDiff, FileStatus } from './types.js'

type Env = Record<string, string | undefined>

/**
 * Git-based workspace snapshot system.
 *
 * Creates a separate bare git repo inside `.cynco-snapshots/` so snapshots
 * never interfere with any user-level git repo in the workspace.  All git
 * commands are executed with `GIT_DIR` / `GIT_WORK_TREE` pointed at the
 * snapshot repo and the workspace respectively.
 *
 * Every operation is asynchronous (F225). The engine answers the dashboard,
 * the phone and a Stop from the one event loop this is called on, and until
 * 2026-12-08 every git here ran with `execSync`: the first `git add -A` held
 * that loop for about five seconds at each engine start, and each tool batch
 * paid for an `add -A` and a `write-tree` the same way. The commands, their
 * shell, their environment and their answers are what they were; only the
 * waiting moved off the loop.
 *
 * Synchronous calls could not overlap; asynchronous ones can (an undo asked
 * for while a batch is being tracked), and two gits on one index collide on
 * its lock. So the operations of one snapshot run one after another, in the
 * order they were asked for (`serial`).
 */
export class WorkspaceSnapshot {
  private readonly workDir: string
  private readonly gitDir: string
  /** The end of the queue: settles when the operation asked for last has ended, and never rejects. */
  private tail: Promise<unknown> = Promise.resolve()

  constructor(workDir: string) {
    this.workDir = workDir
    this.gitDir = join(workDir, '.cynco-snapshots')
  }

  // ── helpers ────────────────────────────────────────────────────────────

  /** Run `op` when every operation asked for before it has ended, whether it succeeded or not. */
  private serial<T>(op: () => Promise<T>): Promise<T> {
    const next = this.tail.then(op)
    // A failure is the caller's to see, on `next`; the queue itself goes on.
    this.tail = next.then(() => undefined, () => undefined)
    return next
  }

  /**
   * Ensure `entry` is present in `<gitDir>/info/exclude` without overwriting
   * any lines that are already there.  Creates the file (and its parent dir)
   * if they don't yet exist.
   */
  private ensureExcludeEntry(entry: string): void {
    const excludeDir = join(this.gitDir, 'info')
    const excludeFile = join(excludeDir, 'exclude')
    if (!existsSync(excludeDir)) {
      mkdirSync(excludeDir, { recursive: true })
    }
    let existing = ''
    try { existing = readFileSync(excludeFile, 'utf-8') } catch { /* will create */ }
    const lines = new Set(existing.split('\n').map(l => l.trim()).filter(Boolean))
    if (!lines.has(entry)) {
      const sep = existing === '' || existing.endsWith('\n') ? '' : '\n'
      writeFileSync(excludeFile, existing + sep + entry + '\n')
    }
  }

  /**
   * Ensure the WORKSPACE's own git repository ignores the snapshot store.
   *
   * `ensureExcludeEntry` above hides `.cynco-snapshots` from the SNAPSHOT
   * repo's index, which is the only place it was ever hidden. The workspace is
   * usually a git repository too, and to that repository a bare git repo simply
   * appeared inside the working tree. A mission told to commit its work runs
   * `git add -A` and takes the engine's entire snapshot store with it.
   *
   * Measured on 2026-08-01: a civkings worktree carried 2167 staged paths of
   * `.localcode-snapshots/` — objects, hooks, index and all — added by a
   * mission doing exactly what it was told.
   *
   * Written to `info/exclude`, never to `.gitignore`. `.gitignore` is a TRACKED
   * file: writing to it would put the engine's own housekeeping into the user's
   * diff, which is the same class of contamination one level down.
   *
   * `--git-common-dir`, not `--git-dir`: in a linked worktree the git dir is
   * `…/.git/worktrees/<name>` and `info/exclude` is read from the COMMON dir.
   * Excluding into the per-worktree dir would write a file git never reads and
   * report success.
   *
   * Best effort throughout. A workspace that is not a git repository has
   * nothing to protect, and a snapshot must never fail because of it.
   */
  private async ensureHostIgnoresSnapshotDir(): Promise<void> {
    // NOT this.env(): that points GIT_DIR at the snapshot repo, which is the
    // one repository this must not ask.
    const env = { ...process.env } as Record<string, string>
    delete env.GIT_DIR
    delete env.GIT_WORK_TREE
    let commonDir: string
    try {
      commonDir = (await this.run('git rev-parse --git-common-dir', harnessGitEnv(env))).trim()
    } catch {
      return // not a git repository — nothing to protect
    }
    if (!commonDir) return
    if (!isAbsolute(commonDir)) commonDir = join(this.workDir, commonDir)
    try {
      const dir = join(commonDir, 'info')
      const file = join(dir, 'exclude')
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      const existing = existsSync(file) ? readFileSync(file, 'utf-8') : ''
      const lines = new Set(existing.split('\n').map(l => l.trim()).filter(Boolean))
      // Anchored and directory-suffixed: `/.cynco-snapshots/` matches the store
      // at the repository root and nothing else. A bare `.cynco-snapshots`
      // would also hide a file of that name the user wrote anywhere in the
      // tree, and an exclude broad enough to hide the engine's leavings is
      // broad enough to hide the work.
      if (lines.has('/.cynco-snapshots/')) return
      const sep = existing === '' || existing.endsWith('\n') ? '' : '\n'
      writeFileSync(file, existing + sep + '/.cynco-snapshots/\n')
    } catch (err) {
      // Never fail a snapshot over housekeeping — but say so, because the
      // silent form of this failure is the workspace quietly staying
      // committable, which is the defect this method exists to close.
      console.log(`[snapshot] could not exclude the snapshot store from the workspace repo: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  /** Common env vars that redirect git to our snapshot repo. */
  private env(): Record<string, string> {
    return {
      ...process.env,
      GIT_DIR: this.gitDir,
      GIT_WORK_TREE: this.workDir,
    } as Record<string, string>
  }

  /**
   * The one place this class starts a process: a shell string in the work folder, with the event
   * loop free while it runs (`exec`, not `execSync`: F225). Answers what the command printed.
   * Rejects where `execSync` threw (a non-zero exit, no git on PATH, more output than the default
   * cap). The error carries what the command wrote to stderr, as a property and in its message
   * (`Command failed: <command>` and the text), whatever the runtime puts there itself: `track`
   * reads both, to find an embedded repository and to tell a store that needs making again. No
   * time limit, as before: a git that never ends leaves its operation waiting, and the loop
   * answering.
   */
  private run(command: string, env: Env): Promise<string> {
    return new Promise<string>((done, fail) => {
      const child = exec(command, { cwd: this.workDir, env: env as NodeJS.ProcessEnv, windowsHide: true }, (err, stdout, stderr) => {
        if (err) {
          const text = String(stderr)
          const e = err as Error & { stderr?: string }
          e.stderr = text
          if (text.trim() && !e.message.includes(text.trim())) e.message = `${e.message}\n${text}`
          fail(e)
        } else {
          done(String(stdout))
        }
      })
      // `execSync` handed git a pipe with nothing in it; no command here reads one, and none may wait on it.
      child.stdin?.end()
    })
  }

  /**
   * Run a git command inside the snapshot repo context. The snapshot repository lives inside the
   * work folder, so a run can write its config: harness git (F242) keeps its hooks, monitor and
   * pager off. GIT_DIR is set, so no work-tree pin is added. The filter drivers that repository
   * defines are listed and blanked only for the two commands that convert work-tree content
   * (`add`, `checkout-index`); the rest read or write objects and the index only, and the
   * listing costs one more git process per call (harnessGit.ts, the `{ repo }` rule).
   */
  private async git(args: string): Promise<string> {
    const convertsContent = /^(add|checkout-index)\b/.test(args)
    const out = await this.run(`git ${args}`, harnessGitEnv(this.env(), convertsContent ? { repo: this.workDir } : {}))
    return out.trim()
  }

  /** `git init --bare` of the snapshot store. Not `this.git`: there is no repository to point GIT_DIR at yet. */
  private async initBare(): Promise<void> {
    await this.run(`git init --bare "${this.gitDir}"`, harnessGitEnv(process.env))
  }

  // ── private helpers ────────────────────────────────────────────────────

  /**
   * Parse stderr/message text from a failed `git add -A` to extract paths of
   * embedded git repos, add them to info/exclude, and drop any gitlinks already
   * staged. Returns true if at least one path was excluded (caller should retry).
   */
  private async excludeEmbeddedRepos(errText: string): Promise<boolean> {
    const paths = new Set<string>()

    // Pattern: error: 'foo/' does not have a commit checked out
    const noCommitRe = /error: '(.+?)' does not have a commit checked out/g
    let m: RegExpExecArray | null
    while ((m = noCommitRe.exec(errText)) !== null) {
      paths.add(m[1].replace(/\\/g, '/').replace(/\/$/, ''))
    }

    // Pattern: warning: adding embedded git repository: foo
    const embeddedRe = /warning: adding embedded git repository: (.+)/g
    while ((m = embeddedRe.exec(errText)) !== null) {
      paths.add(m[1].trim().replace(/\\/g, '/').replace(/\/$/, ''))
    }

    if (paths.size === 0) return false

    // Read existing exclude file so we can deduplicate
    const excludeFile = join(this.gitDir, 'info', 'exclude')
    let existing = ''
    try { existing = readFileSync(excludeFile, 'utf-8') } catch { /* will create */ }

    const existingLines = new Set(existing.split('\n').map(l => l.trim()).filter(Boolean))

    const toAppend: string[] = []
    for (const p of paths) {
      const entry = p.endsWith('/') ? p : `${p}/`
      if (!existingLines.has(entry)) {
        toAppend.push(entry)
        existingLines.add(entry)
      }
    }

    if (toAppend.length > 0) {
      const newContent = existing.endsWith('\n') || existing === ''
        ? existing + toAppend.join('\n') + '\n'
        : existing + '\n' + toAppend.join('\n') + '\n'
      writeFileSync(excludeFile, newContent)
    }

    // Drop any gitlinks already staged (ignore failures — may not be in index yet)
    for (const p of paths) {
      try {
        await this.git(`rm -r --cached --ignore-unmatch -- "${p}"`)
      } catch {
        // ignore
      }
    }

    return true
  }

  // ── public API ─────────────────────────────────────────────────────────

  /**
   * Initialise the snapshot repository.
   * Safe to call multiple times — creates or repairs the repo as needed.
   */
  init(): Promise<void> {
    return this.serial(() => this.initNow())
  }

  private async initNow(): Promise<void> {
    const headPath = join(this.gitDir, 'HEAD')
    const needsInit = !existsSync(this.gitDir) || !existsSync(headPath)

    if (needsInit) {
      mkdirSync(this.gitDir, { recursive: true })
      // --bare keeps things lightweight — no working tree inside the snapshot dir
      await this.initBare()
      // Exclude the snapshot repo itself from being tracked
      this.ensureExcludeEntry('.cynco-snapshots')
    }
    // Snapshots must be byte-exact: with the (Windows-default) global
    // core.autocrlf=true, checkout-index would rewrite LF as CRLF on restore,
    // silently changing every text file. Pin it off in the snapshot repo.
    // Unconditional so pre-existing snapshot repos get repaired too.
    try { await this.git('config core.autocrlf false') } catch { /* best effort */ }
    // Unconditional for the same reason: every snapshot store created before
    // this existed is sitting in a workspace that can still commit it.
    await this.ensureHostIgnoresSnapshotDir()
  }

  /**
   * Stage every file in the workspace and write a tree object.
   * Returns the tree hash — a content-addressable snapshot of the workspace.
   * Auto-initializes the repo if needed (handles "not a git repository" errors).
   */
  track(): Promise<SnapshotHash> {
    return this.serial(() => this.trackNow())
  }

  private async trackNow(): Promise<SnapshotHash> {
    try {
      try {
        await this.git('add -A')
      } catch (addErr) {
        // Check if the failure is due to embedded git repos
        const errText = (() => {
          if (addErr instanceof Error) {
            const asAny = addErr as any
            const stderr = asAny.stderr instanceof Buffer
              ? asAny.stderr.toString()
              : typeof asAny.stderr === 'string' ? asAny.stderr : ''
            return addErr.message + '\n' + stderr
          }
          return String(addErr)
        })()

        if (await this.excludeEmbeddedRepos(errText)) {
          // Retry once after excluding embedded repos
          await this.git('add -A')
        } else {
          // Unrelated failure — let outer catch handle it
          throw addErr
        }
      }
      const hash = await this.git('write-tree')
      return hash as SnapshotHash
    } catch (e) {
      // If git commands fail (e.g., repo corrupted or not initialized), re-init and retry
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.includes('not a git repository') || msg.includes('fatal')) {
        console.log(`[snapshot] Git error, re-initializing: ${msg.slice(0, 100)}`)
        // Force re-init by removing the check
        try {
          await this.initBare()
          this.ensureExcludeEntry('.cynco-snapshots')
          try { await this.git('config core.autocrlf false') } catch { /* best effort */ }
          await this.ensureHostIgnoresSnapshotDir()
          // Retry
          await this.git('add -A')
          const hash = await this.git('write-tree')
          return hash as SnapshotHash
        } catch (retryErr) {
          console.log(`[snapshot] Re-init failed: ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`)
          throw retryErr
        }
      }
      throw e
    }
  }

  /**
   * Compute a structured diff between two snapshots.
   *
   * Uses `git diff-tree -r --numstat` which outputs lines of the form:
   *   additions\tdeletions\tpath
   *
   * Binary files show `-` for additions/deletions — we record them as 0.
   */
  diff(from: SnapshotHash, to: SnapshotHash): Promise<DiffResult> {
    return this.serial(() => this.diffNow(from, to))
  }

  private async diffNow(from: SnapshotHash, to: SnapshotHash): Promise<DiffResult> {
    if (from === to) {
      return { files: [], totalAdditions: 0, totalDeletions: 0, hasChanges: false }
    }

    try {
      const raw = await this.git(`diff-tree -r --numstat ${from} ${to}`)
      if (!raw) {
        return { files: [], totalAdditions: 0, totalDeletions: 0, hasChanges: false }
      }

      let totalAdditions = 0
      let totalDeletions = 0
      const files: FileDiff[] = []

      for (const line of raw.split('\n')) {
        if (!line.trim()) continue
        const parts = line.split('\t')
        if (parts.length < 3) continue

        const additions = parts[0] === '-' ? 0 : parseInt(parts[0], 10)
        const deletions = parts[1] === '-' ? 0 : parseInt(parts[1], 10)
        const path = parts.slice(2).join('\t') // handles paths with tabs (unlikely but safe)

        // Determine status by looking at additions/deletions heuristic,
        // but diff-tree --numstat doesn't directly say added/modified/deleted.
        // We need --diff-filter or a second pass.  Instead, use diff-tree
        // with --name-status in a separate call for accuracy.
        let status: FileStatus = 'modified'
        // We'll fix status below after a --name-status pass.

        files.push({ path, status, additions, deletions })
        totalAdditions += additions
        totalDeletions += deletions
      }

      // Second pass: get accurate status letters
      try {
        const statusRaw = await this.git(`diff-tree -r --name-status ${from} ${to}`)
        const statusMap = new Map<string, FileStatus>()
        for (const line of statusRaw.split('\n')) {
          if (!line.trim()) continue
          const tab = line.indexOf('\t')
          if (tab === -1) continue
          const letter = line.slice(0, tab).trim()
          const filePath = line.slice(tab + 1).trim()
          if (letter === 'A') statusMap.set(filePath, 'added')
          else if (letter === 'D') statusMap.set(filePath, 'deleted')
          else statusMap.set(filePath, 'modified')
        }
        for (const f of files) {
          f.status = statusMap.get(f.path) ?? f.status
        }
      } catch {
        // status pass failed — keep 'modified' defaults
      }

      return {
        files,
        totalAdditions,
        totalDeletions,
        hasChanges: files.length > 0,
      }
    } catch {
      return { files: [], totalAdditions: 0, totalDeletions: 0, hasChanges: false }
    }
  }

  /**
   * Restore the workspace to the state captured in a snapshot.
   *
   * 1. `git read-tree <hash>` — point the index at the snapshot tree
   * 2. `git checkout-index -a -f` — overwrite workspace files from the index
   * 3. Delete files that exist on disk but aren't in the snapshot
   */
  restore(hash: SnapshotHash): Promise<void> {
    return this.serial(() => this.restoreNow(hash))
  }

  private async restoreNow(hash: SnapshotHash): Promise<void> {
    // Point index at the target tree
    await this.git(`read-tree ${hash}`)

    // Force-checkout all files from the index
    await this.git('checkout-index -a -f')

    // Remove files that weren't part of the snapshot
    try {
      const extras = await this.git('ls-files --others --exclude-standard')
      if (extras) {
        for (const relPath of extras.split('\n')) {
          if (!relPath.trim()) continue
          const absPath = join(this.workDir, relPath.trim())
          try {
            unlinkSync(absPath)
          } catch {
            // file may already be gone — ignore
          }
        }
      }
    } catch {
      // ls-files failed — best-effort restore already done
    }
  }
}
