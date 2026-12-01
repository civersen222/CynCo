import { describe, it, expect, afterAll } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MEASURED_FILE, readMeasured, writeMeasured } from '../../llama/measuredStore.js'

const dirs: string[] = []
const fresh = () => { const d = mkdtempSync(join(tmpdir(), 'cynco-measured-')); dirs.push(d); return d }
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

describe('measuredStore: what this machine measured of a model, kept between engine starts', () => {
  it('a model nothing was measured of reads as nothing, and reading creates no file', () => {
    const dir = fresh()
    expect(readMeasured(dir, 'qwen.gguf')).toEqual({})
    expect(existsSync(join(dir, MEASURED_FILE))).toBe(false)
  })

  it('keeps the usual speed and the card records of each context size, per model file, in a folder it makes', () => {
    const dir = join(fresh(), 'llama')
    writeMeasured(dir, 'qwen.gguf', { tokPerSec: 36.5 })
    writeMeasured(dir, 'qwen.gguf', { card: { ctx: 131072, records: [{ totalMib: 29804, onCardMib: 28432 }, { totalMib: 27000, onCardMib: 26100 }] } })
    writeMeasured(dir, 'qwen.gguf', { card: { ctx: 65536, records: [{ totalMib: 27000, onCardMib: 25700 }] } })
    writeMeasured(dir, 'other.gguf', { tokPerSec: 90 })
    const m = readMeasured(dir, 'qwen.gguf')
    expect(m.tokPerSec).toBe(36.5)
    expect(m.card?.['131072']).toEqual([{ totalMib: 29804, onCardMib: 28432 }, { totalMib: 27000, onCardMib: 26100 }])
    expect(m.card?.['65536']).toEqual([{ totalMib: 27000, onCardMib: 25700 }])
    expect(typeof m.at).toBe('string')
    expect(readMeasured(dir, 'other.gguf')).toMatchObject({ tokPerSec: 90 })
    expect(readMeasured(dir, 'other.gguf').card).toBeUndefined()
  })

  it('a file that is not JSON, or values that are not measurements, read as nothing, and the next write replaces the file', () => {
    const dir = fresh()
    writeFileSync(join(dir, MEASURED_FILE), '{ not json')
    expect(readMeasured(dir, 'qwen.gguf')).toEqual({})
    writeFileSync(join(dir, MEASURED_FILE), JSON.stringify({ 'qwen.gguf': { tokPerSec: -3, card: { '131072': [{ totalMib: 'big', onCardMib: 1 }], '65536': 'none' } } }))
    expect(readMeasured(dir, 'qwen.gguf')).toEqual({})
    writeMeasured(dir, 'qwen.gguf', { tokPerSec: 40 })
    expect(JSON.parse(readFileSync(join(dir, MEASURED_FILE), 'utf-8'))['qwen.gguf'].tokPerSec).toBe(40)
  })

  it('a folder that cannot be written is said through warn and never thrown', () => {
    const dir = fresh()
    const blocked = join(dir, 'a-file')
    writeFileSync(blocked, 'x')
    const warned: string[] = []
    expect(() => writeMeasured(join(blocked, 'llama'), 'qwen.gguf', { tokPerSec: 40 }, m => warned.push(m))).not.toThrow()
    expect(warned).toHaveLength(1)
    expect(warned[0]).toMatch(/\[llama-cpp\] could not keep what was measured/)
  })
})
