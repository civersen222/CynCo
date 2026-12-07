/**
 * Where the code index lives (`indexDirFor`): in `<root>/.cynco/index` as it always has, or, in a run that
 * keeps nothing in the folder it works in (`LOCALCODE_RUN_STATE_DIR`, set by the one-task command), under
 * that run's state folder, one store per root. A benchmark's grader reads the task's folder after the run.
 */
import { describe, expect, it, afterEach, afterAll } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ProjectIndexer, indexDirFor } from '../../index/indexer.js'
import { runStateDir } from '../../paths.js'

const dirs: string[] = []
const tempDir = (tag: string) => { const d = mkdtempSync(join(tmpdir(), `cynco-indexdir-${tag}-`)); dirs.push(d); return d }
const before = process.env.LOCALCODE_RUN_STATE_DIR
afterEach(() => {
  if (before === undefined) delete process.env.LOCALCODE_RUN_STATE_DIR
  else process.env.LOCALCODE_RUN_STATE_DIR = before
})
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })

describe('runStateDir', () => {
  it('is null unset or blank, and the value otherwise', () => {
    expect(runStateDir({})).toBeNull()
    expect(runStateDir({ LOCALCODE_RUN_STATE_DIR: '  ' })).toBeNull()
    expect(runStateDir({ LOCALCODE_RUN_STATE_DIR: '/root/.cynco/one-task/x/state' })).toBe('/root/.cynco/one-task/x/state')
  })
})

describe('indexDirFor', () => {
  it('is <root>/.cynco/index when no run state folder is set', () => {
    delete process.env.LOCALCODE_RUN_STATE_DIR
    expect(indexDirFor(join('a', 'repo'))).toBe(join('a', 'repo', '.cynco', 'index'))
  })

  it('is one store per root under the run state folder, and the indexer opens it there', () => {
    const state = tempDir('state')
    const root = tempDir('root')
    process.env.LOCALCODE_RUN_STATE_DIR = state
    const a = indexDirFor(root)
    const b = indexDirFor(tempDir('other'))
    expect(a.startsWith(join(state, 'index'))).toBe(true)
    expect(a).not.toBe(b)
    expect(indexDirFor(join(root, '.'))).toBe(a)

    const ix = new ProjectIndexer(root)
    ix.close()
    expect(existsSync(join(a, 'project.db'))).toBe(true)
    expect(readdirSync(root)).toEqual([])
  })
})
