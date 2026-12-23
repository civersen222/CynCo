/**
 * The one way the learning loop replaces a file it shares (engine/learning/files.ts): the whole new content, or the
 * old file as it was, and no temporary file left by a write that failed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { atomicWrite } from '../../learning/files.js'

const dirs: string[] = []
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'cynco-atomic-')); dirs.push(d); return d }
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

describe('atomicWrite', () => {
  it('replaces the file whole and leaves nothing beside it', () => {
    const dir = scratch()
    const file = join(dir, 'policy.json')
    writeFileSync(file, 'old')
    atomicWrite(file, 'the new content')
    expect(readFileSync(file, 'utf-8')).toBe('the new content')
    expect(readdirSync(dir)).toEqual(['policy.json'])
  })

  it('a write that cannot land throws, leaves what was there as it was, and removes its temporary file', () => {
    const dir = scratch()
    // What stands at the target cannot be replaced by a file: a folder that is not empty.
    const target = join(dir, 'policy.json')
    mkdirSync(join(target, 'inner'), { recursive: true })
    expect(() => atomicWrite(target, 'the new content')).toThrow()
    expect(readdirSync(dir)).toEqual(['policy.json'])
    expect(readdirSync(target)).toEqual(['inner'])
  })

  it('a folder that is not there: throws, and nothing is made', () => {
    const dir = scratch()
    expect(() => atomicWrite(join(dir, 'missing', 'policy.json'), 'x')).toThrow()
    expect(readdirSync(dir)).toEqual([])
  })
})
