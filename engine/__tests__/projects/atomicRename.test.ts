/**
 * F308: `writeJsonAtomic` and `writeBytesAtomic` rename a finished temp file over their target, once. On Windows
 * that rename is refused (EPERM, EBUSY or EACCES) for as long as another handle holds the target without sharing
 * its deletion: git reading `index.json` for the history commit of the write before, a virus scanner, the search
 * indexer. Seen 2026-11-08 as about one failure in five of the image service's "more than three generating" test
 * (`EPERM: operation not permitted, rename images/index.json.tmp-… -> images/index.json`), never on Linux. The
 * write threw, and `writeJsonAtomic` left its temp file behind.
 *
 * The refusal is injected here: no test can hold a file open from a second process on every host.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeJsonAtomic, writeBytesAtomic, RENAME_WAITS_MS } from '../../projects/layout.js'
import { readRegistry, upsertRegistry } from '../../projects/registry.js'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cynco-rename-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

const refusal = (code: string): NodeJS.ErrnoException => Object.assign(new Error(`${code}: operation not permitted, rename`), { code })

/** A rename that is refused `times` times with `code`, then done for real; every wait is recorded. */
function held(times: number, code = 'EPERM') {
  const waits: number[] = []
  let tries = 0
  return {
    waits,
    tries: () => tries,
    ops: {
      rename: (from: string, to: string) => { tries++; if (tries <= times) throw refusal(code); renameSync(from, to) },
      wait: (ms: number) => { waits.push(ms) },
    },
  }
}

describe('a rename Windows refuses while another handle holds the target (F308)', () => {
  it.each(['EPERM', 'EBUSY', 'EACCES'])('writeJsonAtomic tries again after %s, and the file lands whole', (code) => {
    const target = join(dir, 'index.json')
    writeFileSync(target, '{"old":true}\n')
    const h = held(2, code)
    writeJsonAtomic(target, { files: { 'a.md': 1 } }, h.ops)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ files: { 'a.md': 1 } })
    expect(h.tries()).toBe(3)
    expect(h.waits).toEqual(RENAME_WAITS_MS.slice(0, 2))
    expect(readdirSync(dir)).toEqual(['index.json'])
  })

  it('writeBytesAtomic tries again the same way', () => {
    const target = join(dir, 'photo.png')
    const h = held(1)
    writeBytesAtomic(target, new Uint8Array([1, 2, 3]), h.ops)
    expect([...readFileSync(target)]).toEqual([1, 2, 3])
    expect(h.waits).toEqual(RENAME_WAITS_MS.slice(0, 1))
  })

  it('the waits are short and bounded: under a quarter of a second in all', () => {
    expect(RENAME_WAITS_MS.length).toBeGreaterThanOrEqual(5)
    expect(RENAME_WAITS_MS.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(250)
  })

  it('a target that stays held is given up on after the last wait: the error is thrown, the old file stands, no temp file is left', () => {
    const target = join(dir, 'index.json')
    writeFileSync(target, '{"old":true}\n')
    const h = held(1000)
    expect(() => writeJsonAtomic(target, { files: {} }, h.ops)).toThrow(/EPERM/)
    expect(h.waits).toEqual(RENAME_WAITS_MS)
    expect(h.tries()).toBe(RENAME_WAITS_MS.length + 1)
    expect(readFileSync(target, 'utf8')).toBe('{"old":true}\n')
    expect(readdirSync(dir)).toEqual(['index.json'])
    const bytes = held(1000)
    expect(() => writeBytesAtomic(join(dir, 'photo.png'), new Uint8Array([1]), bytes.ops)).toThrow(/EPERM/)
    expect(readdirSync(dir)).toEqual(['index.json'])
  })

  it('any other failure is thrown at once, with no wait, and leaves no temp file', () => {
    const h = held(1000, 'EXDEV')
    expect(() => writeJsonAtomic(join(dir, 'index.json'), { files: {} }, h.ops)).toThrow(/EXDEV/)
    expect(h.waits).toEqual([])
    expect(h.tries()).toBe(1)
    expect(readdirSync(dir)).toEqual([])
  })

  it('the real wait works on this runtime: one refusal costs one short wait and the write still lands', () => {
    const target = join(dir, 'index.json')
    let tries = 0
    const t0 = Date.now()
    writeJsonAtomic(target, { ok: true }, { rename: (from, to) => { tries++; if (tries === 1) throw refusal('EBUSY'); renameSync(from, to) } })
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ ok: true })
    expect(Date.now() - t0).toBeLessThan(1000)
  })

  it('the registry is written the same way: no fixed temp name is left beside it', () => {
    upsertRegistry(dir, { slug: 'a', name: 'A', description: '', tags: [], createdAt: '2026-12-08T00:00:00.000Z', lastOpenedAt: null, path: join(dir, 'a') })
    expect(readdirSync(dir)).toEqual(['registry.json'])
    expect(readRegistry(dir, { heal: false }).registry.projects.map(p => p.slug)).toEqual(['a'])
  })
})
