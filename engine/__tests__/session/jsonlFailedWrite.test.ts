/**
 * A journal write that fails part-way, and the store that goes on writing (R1).
 *
 * A disk that fills inside a write leaves the start of a record in the file and
 * no line end. The same store instance writes the next record: it must start
 * on a line of its own, or it is lost with the cut one. `jsonlDurability.test.ts`
 * covers a file another process left cut; this is the store's own failed write,
 * which only the `fs` call itself can produce, so that one call is stood in for:
 * it writes the first bytes for real and then throws, as a full disk does.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync, rmSync } from 'fs'
import { JSONLStore } from '../../session/jsonlStore.js'

const disk = vi.hoisted(() => ({
  real: null as null | ((path: string, data: string) => void),
  fail: null as null | ((path: string, data: string) => void),
}))
vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs')>()
  disk.real = (path, data) => real.appendFileSync(path, data)
  const appendFileSync = (path: unknown, data: unknown, ...rest: unknown[]): void => {
    if (disk.fail) return disk.fail(String(path), String(data))
    return (real.appendFileSync as (...a: unknown[]) => void)(path, data, ...rest)
  }
  return { ...real, appendFileSync, default: { ...real, appendFileSync } }
})

type Msg = { role: 'user' | 'assistant' | 'system'; content: any[] }
const user = (text: string): Msg => ({ role: 'user', content: [{ type: 'text', text }] })

const made: string[] = []
afterEach(() => { disk.fail = null; for (const f of made.splice(0)) if (existsSync(f)) rmSync(f) })

describe('a write that failed part-way', () => {
  it('does not take the same store\'s next record with it', () => {
    const id = `r1-failed-write-${process.pid}-${Date.now()}`
    const s = new JSONLStore(id)
    made.push(s.path)
    s.appendMessage(user('one'))

    // The disk fills inside the write: the record's first bytes are in the file, its end is not.
    disk.fail = (path, data) => { disk.real!(path, data.slice(0, 30)); throw new Error('ENOSPC: no space left on device') }
    expect(() => s.appendMessage(user('two, never whole'))).toThrow('ENOSPC')
    expect(readFileSync(s.path, 'utf-8').endsWith('\n')).toBe(false)

    // The disk has room again, and the same store writes on.
    disk.fail = null
    s.appendMessage(user('three'))
    s.appendMessage(user('four'))
    expect(new JSONLStore(id).loadMessages()).toEqual([user('one'), user('three'), user('four')])
    // One line was needed to end the cut record, and only one.
    expect(readFileSync(s.path, 'utf-8').split('\n').filter(l => l.trim())).toHaveLength(4)
  })
})
