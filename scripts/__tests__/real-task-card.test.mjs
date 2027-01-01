// The card and the model server of a real run (scripts/one-task/real-task/card.mjs), with a double for every
// dependency: no claim is written, nothing is started. `takeCard` itself is the real one of scripts/cynco-qualify.mjs,
// over doubles for what it reads. That a model comes up this way no test shows; only the run itself does.
import { describe, expect, it } from 'vitest'
import { startModelServer } from '../one-task/real-task/card.mjs'

const NOW = new Date('2027-01-01T12:00:00Z')
const PROFILE = { model: 'the-model', context_length: 131072 }

/** Doubles that write down the order they were used in. A dependency this file did not give is an error, never the real one. */
function doubles(over = {}) {
  const order = []
  let claim = null
  let key = 'key-one'
  let running = true
  const env = { LOCALCODE_PORT: '8081', LOCALCODE_LLAMA_LAZY: 'true', LOCALCODE_LLAMA_IDLE_UNLOAD_MS: '600000', OTHER: 'x' }
  const said = []
  const fakeConsole = { log: (...a) => said.push(['console', ...a]), error: () => {}, warn: () => {} }
  const pm = {
    serverHeaders: () => ({ Authorization: `Bearer ${key}` }), isRunning: () => running,
    stop: async () => { order.push('stop'); running = false },
  }
  const deps = {
    log: line => said.push(line), console: fakeConsole, argv: ['bun', 'real-task.mjs'], guard: 'C:/no-guard', now: () => NOW, pollMs: 5, retryMs: 5,
    portAnswers: async (port) => { order.push(`look at ${port}`); return false },
    openBaselines: () => { order.push(`baselines with port ${env.LOCALCODE_PORT}`); return [] },
    isGpuBusy: async () => { order.push(`card asked with port ${env.LOCALCODE_PORT}, profile ${env.LOCALCODE_PROFILE ?? 'none'}`); return false },
    readBusy: () => claim, writeBusy: (info) => { order.push('claim'); claim = info }, clearBusy: () => { order.push('give back'); claim = null },
    installJob: async () => { order.push('job'); return { installed: true, reason: 'a double' } },
    resolveProfile: (name) => { order.push(`profile ${name}`); return PROFILE },
    loadConfig: () => { order.push(`config with port ${env.LOCALCODE_PORT}, lazy ${env.LOCALCODE_LLAMA_LAZY ?? 'gone'}, idle ${env.LOCALCODE_LLAMA_IDLE_UNLOAD_MS ?? 'gone'}, profile ${env.LOCALCODE_PROFILE}`); return { provider: 'llama-cpp', model: 'the-model', contextLength: 131072, port: Number(env.LOCALCODE_PORT) } },
    bootstrap: async () => { order.push('start'); fakeConsole.log('[llama-server] loading', 3) },
    processManager: () => pm,
    ...over,
  }
  const strict = new Proxy(deps, { get: (t, k) => { if (typeof k === 'string' && !(k in t)) throw new Error(`deps.${k} was read but this test did not give it`); return t[k] } })
  return { deps: strict, env, order, said, fakeConsole, pm, claim: () => claim, setKey: (k) => { key = k }, setRunning: (v) => { running = v } }
}
const start = (d, more = {}) => startModelServer({ env: d.env, deps: d.deps, ...more })

describe('starting the model server', () => {
  it('(1) is refused when something answers on the run\'s port, and nothing is taken', async () => {
    const d = doubles({ portAnswers: async () => true })
    await expect(start(d)).rejects.toThrow('18781')
    expect(d.order).toEqual([])
  })

  it('(2) takes the card with the run\'s own claim, while the variable still names the live engine\'s port', async () => {
    const d = doubles()
    await start(d)
    expect(d.order.slice(0, 4)).toEqual(['look at 18781', 'baselines with port 8081', 'card asked with port 8081, profile none', 'claim'])
    expect(d.claim()).toEqual({ task: 'leaderboard-task', triggerId: 'leaderboard-task:qwen4-nvfp4', startedAt: NOW.toISOString(), timeoutMs: 40 * 60_000, pid: process.pid })
  })

  it('(3) only then names its own profile and port, and takes the lazy load and the idle unload away', async () => {
    const d = doubles()
    await start(d)
    expect(d.order.indexOf('claim')).toBeLessThan(d.order.indexOf('config with port 18781, lazy gone, idle gone, profile qwen4-nvfp4'))
  })

  it('(4) sits in a kill-on-close job before anything is started; without one it says so and goes on', async () => {
    const d = doubles()
    await start(d)
    expect(d.order.indexOf('job')).toBeLessThan(d.order.indexOf('start'))
    const n = doubles({ installJob: async () => ({ installed: false, reason: 'no such thing here' }) })
    await start(n)
    expect(n.said).toContainEqual(expect.stringContaining('not installed: no such thing here'))
    expect(n.order).toContain('start')
  })

  it('(5) the profile is resolved by name first, then the configuration, then the engine\'s own start', async () => {
    const d = doubles()
    await start(d)
    expect(d.order.slice(-3)).toEqual(['profile qwen4-nvfp4', expect.stringMatching(/^config/), 'start'])
  })

  it('(6) hands on the key and the port, and says when the server ended or came back with another key', async () => {
    const d = doubles()
    const m = await start(d)
    expect([m.key(), m.port, m.model]).toEqual(['key-one', 18781, 'the-model'])
    d.setKey('key-two')
    expect(await m.ended).toMatch(/model server ended.*started again with another key/)
    expect(m.key()).toBe('key-one')
    const g = doubles()
    const n = await start(g)
    g.setRunning(false)
    expect(await n.ended).toMatch(/model server ended/)
  })

  it('(7) stop() stops it, release() gives the card back, and a stop on purpose is not "ended"', async () => {
    const d = doubles()
    const m = await start(d)
    await m.stop()
    d.setRunning(false)
    expect(d.claim()).not.toBeNull()
    m.release()
    expect(d.order.slice(-2)).toEqual(['stop', 'give back'])
    // Looked at again until it was found down twice.
    expect(d.order.filter(x => x === 'stop')).toHaveLength(3)
    expect(d.claim()).toBeNull()
    expect(await Promise.race([m.ended, new Promise(r => setTimeout(() => r('silent'), 30))])).toBe('silent')
  })

  it('a server that crashed and is coming back during the stop is waited for and stopped, before the card is given back', async () => {
    const d = doubles({ retryMs: 5 })
    const m = await start(d)
    // Its process is gone and the process manager is looking at the card before it starts the next one.
    d.setRunning(false)
    setTimeout(() => { d.order.push('it came back'); d.setRunning(true) }, 60)
    await m.stop()
    m.release()
    const back = d.order.indexOf('it came back')
    expect(back).toBeGreaterThan(-1)
    expect(d.order.slice(back)).toContain('stop')
    expect(d.order.at(-1)).toBe('give back')
    expect(d.pm.isRunning()).toBe(false)
  })

  it('a server that crashed and never comes back does not hold the stop for ever', async () => {
    const d = doubles({ retryMs: 1 })
    const m = await start(d)
    d.setRunning(false)
    await m.stop()
    expect(d.order.filter(x => x === 'stop')).toHaveLength(30)
  })

  it('a refused card starts nothing, and its sentence is passed on unchanged', async () => {
    const d = doubles({ isGpuBusy: async () => true })
    const before = { ...d.env }
    await expect(start(d)).rejects.toThrow(/^the card is in use: a model server answers on port 8081/)
    expect(d.order).not.toContain('claim')
    expect(d.order).not.toContain('start')
    expect(d.env).toEqual(before)
  })

  it('the environment is put back after stop and release, and so is the console', async () => {
    const d = doubles()
    const before = { ...d.env }
    const log = d.fakeConsole.log
    const m = await start(d)
    expect(d.env.LOCALCODE_PORT).toBe('18781')
    await m.stop()
    m.release()
    expect(d.env).toEqual(before)
    expect(d.fakeConsole.log).toBe(log)
  })
})

describe('a start that goes wrong', () => {
  const failures = {
    'the job': { installJob: async () => { throw new Error('it broke') } },
    'the profile': { resolveProfile: () => { throw new Error('it broke') } },
    'the configuration': { loadConfig: () => { throw new Error('it broke') } },
    'the load': { bootstrap: async () => { throw new Error('it broke') } },
    'no process manager': { processManager: () => undefined },
  }
  for (const [name, over] of Object.entries(failures)) {
    it(`${name}: the card is given back before the error is passed on`, async () => {
      const d = doubles(over)
      const before = { ...d.env }
      await expect(start(d)).rejects.toThrow(name === 'no process manager' ? 'no process manager' : 'it broke')
      expect(d.order).toContain('claim')
      expect(d.order.at(-1)).toBe('give back')
      expect(d.env).toEqual(before)
    })
  }

  it('a server that failed in its load is stopped, so that nothing starts it again', async () => {
    const d = doubles(failures['the load'])
    await expect(start(d)).rejects.toThrow()
    expect(d.order.slice(-2)).toEqual(['stop', 'give back'])
  })

  it('a variable of the shell that changes what the profile says is refused by name', async () => {
    const pinned = doubles({ loadConfig: () => ({ provider: 'llama-cpp', model: 'another', contextLength: 131072, port: 18781 }) })
    await expect(start(pinned)).rejects.toThrow('LOCALCODE_MODEL')
    const shorter = doubles({ loadConfig: () => ({ provider: 'llama-cpp', model: 'the-model', contextLength: 4096, port: 18781 }) })
    await expect(start(shorter)).rejects.toThrow('LOCALCODE_CONTEXT_LENGTH')
    const elsewhere = doubles({ loadConfig: () => ({ provider: 'ollama', model: 'the-model', contextLength: 131072, port: 18781 }) })
    await expect(start(elsewhere)).rejects.toThrow('ollama')
    for (const d of [pinned, shorter, elsewhere]) expect(d.order).not.toContain('start')
  })

  it('a stop during the load ends the server and gives the card back, also when the load goes on for a while', async () => {
    const stop = new AbortController()
    let finish
    const d = doubles({ bootstrap: () => new Promise((r) => { finish = r }) })
    const asked = start(d, { signal: stop.signal })
    asked.catch(() => {})
    await new Promise(r => setTimeout(r, 10))
    stop.abort(new Error('stopped by hand'))
    await new Promise(r => setTimeout(r, 20))
    // The load has not ended yet: the card is still held, because a server may still be there.
    expect(d.order).toContain('stop')
    expect(d.order).not.toContain('give back')
    finish()
    await expect(asked).rejects.toThrow('stopped by hand')
    expect(d.order.slice(-2)).toEqual(['stop', 'give back'])
  })
})

describe('what the start prints', () => {
  it('goes to the log, without the key', async () => {
    const d = doubles({ bootstrap: async () => { d.fakeConsole.log('[llama-server] loading', 3, { a: 1 }); d.fakeConsole.error('bad key-one') } })
    await start(d)
    expect(d.said).toContain('[llama-server] loading 3 { a: 1 }')
    expect(d.said).toContain('bad <the key>')
    expect(d.said.filter(Array.isArray)).toEqual([])
  })
})
