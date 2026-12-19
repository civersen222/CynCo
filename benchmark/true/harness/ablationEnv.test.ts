import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cyncoHome } from '../../../engine/paths.js'
import { globalContract } from '../../../engine/tools/contract.js'
import { withAblationEnv } from './ablationEnv.js'

const KEY = '_ABLATION_VSM_DISABLED'

describe('withAblationEnv', () => {
  it('each run has an empty CynCo home of its own and no contract of the run before it; the home is back and the copy gone afterwards', async () => {
    const home = cyncoHome(), seen: string[] = []
    for (const governed of [true, false]) {
      await withAblationEnv(governed, async () => {
        seen.push(cyncoHome())
        expect(readdirSync(cyncoHome()).filter(f => f !== 'datasets')).toEqual([])
        expect(globalContract.isActive()).toBe(false)
        writeFileSync(join(cyncoHome(), 'tool-scores.json'), '{}')
        globalContract.create('unfinished', 'this run\'s own', ['never met'])
      })
    }
    expect(new Set([home, ...seen]).size).toBe(3)
    expect(seen.map(s => existsSync(s))).toEqual([false, false])
    expect(cyncoHome()).toBe(home)
    expect(globalContract.isActive()).toBe(false)
  })

  beforeEach(() => { delete process.env[KEY] })

  it('sets the flag to "1" inside the ungoverned arm', async () => {
    let seen: string | undefined
    await withAblationEnv(false, async () => { seen = process.env[KEY] })
    expect(seen).toBe('1')
  })

  it('deletes the flag inside the governed arm', async () => {
    process.env[KEY] = '1'
    let present = true
    await withAblationEnv(true, async () => { present = KEY in process.env })
    expect(present).toBe(false)
  })

  it('clears the flag after an ungoverned arm completes', async () => {
    await withAblationEnv(false, async () => {})
    expect(KEY in process.env).toBe(false)
  })

  it('clears the flag even when the body throws', async () => {
    await expect(
      withAblationEnv(false, async () => { throw new Error('boom') }),
    ).rejects.toThrow('boom')
    expect(KEY in process.env).toBe(false)
  })

  it('returns the body result', async () => {
    const r = await withAblationEnv(true, async () => 42)
    expect(r).toBe(42)
  })
})
