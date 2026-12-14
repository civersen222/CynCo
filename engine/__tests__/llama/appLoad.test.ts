// An app asks CynCo to load its model (F332): the rules, in order, and every sentence an app is answered with.
//
// The owner's apps are answered by CynCo's model server while it is loaded (the apps' key, F328), and until F332
// nothing but a CynCo chat could load it: an app that found the port silent had a second server of the same model
// started for it. `loadForApp` is the engine's own lazy load, asked for by an app: it loads into a free port only,
// never for an unattended run's engine, and gives up at its cap without stopping a load that has begun.
import { describe, expect, it } from 'vitest'
import { APP_LOAD_ACTIVITY, createAppLoader, loadForApp, type AppLoadDeps } from '../../llama/appLoad.js'
import type { ModelState } from '../../llama/processManager.js'

const SERVING = { profile: 'qwen4-uncensored', model: 'qwen4-35b-a3b-uncensored', contextLength: 131072 }

/** A stand-in engine whose state follows its gate, as the process manager's does: cold until a load has ended. */
function deps(over: Partial<AppLoadDeps> & { starts?: ModelState } = {}): AppLoadDeps & { said: string[]; begun: number; ended: number; asked: AbortSignal[]; now: ModelState } {
  const d = {
    said: [] as string[], begun: 0, ended: 0, asked: [] as AbortSignal[],
    now: over.starts ?? ('cold' as ModelState),
    serving: () => SERVING,
    state: () => d.now,
    portHeld: async () => false,
    ready: async (signal: AbortSignal) => { d.asked.push(signal); d.now = 'warm' },
    contained: () => false,
    begin: () => { d.begun++; return () => { d.ended++ } },
    capMs: 1000,
    log: (line: string) => { d.said.push(line) },
    ...over,
  }
  return d
}

describe('loadForApp', () => {
  it('a model that is loaded is said to be, and nothing is asked of the load', async () => {
    const d = deps({ starts: 'warm' })
    expect(await loadForApp(d)).toEqual({
      kind: 'already', ok: true, serving: SERVING,
      message: 'qwen4-35b-a3b-uncensored (profile qwen4-uncensored) is loaded already.',
    })
    expect(d.asked).toEqual([])
    expect(d.begun).toBe(0)
  })

  it('a cold model is loaded by the engine\'s own lazy load, as work in progress for as long as it takes', async () => {
    let during = -1
    const d = deps()
    d.ready = async (signal) => { d.asked.push(signal); during = d.begun - d.ended; d.now = 'warm' }
    const out = await loadForApp(d)
    expect(out).toEqual({
      kind: 'loaded', ok: true, serving: SERVING,
      message: 'qwen4-35b-a3b-uncensored (profile qwen4-uncensored, context 131,072 tokens) is loaded.',
    })
    expect(d.asked).toHaveLength(1)
    expect(during).toBe(1) // counted as activity while the load ran: the idle unload starts counting when it ends
    expect([d.begun, d.ended]).toEqual([1, 1])
    expect(d.said).toEqual(['[app-load] an app asked for the model: loaded qwen4-35b-a3b-uncensored'])
    expect(APP_LOAD_ACTIVITY).toBe('app-model-load')
  })

  it('a load that is already under way is joined, not refused', async () => {
    for (const starts of ['loading', 'waiting'] as const) {
      const d = deps({ starts, portHeld: async () => true }) // the port is not asked about: our own load is on it, or waiting for it
      expect((await loadForApp(d)).kind, starts).toBe('loaded')
      expect(d.asked).toHaveLength(1)
    }
  })

  it('"loaded" is not said of an engine whose gate opened with no server up (an eager engine between a crash and its restart)', async () => {
    const d = deps()
    d.ready = async (signal) => { d.asked.push(signal) } // the gate opens; nothing came up
    const out = await loadForApp(d)
    expect(out).toMatchObject({ kind: 'refused', ok: false })
    expect(out.message).toBe('Not loaded: this engine\'s model server is not up (it is being started again, or its start failed). Ask again in a minute.')
    expect(d.said).toEqual(['[app-load] an app asked for the model: the gate opened and no model server is up (cold)'])
    expect([d.begun, d.ended]).toEqual([1, 1])
  })

  it('an engine that runs an unattended run loads for nobody else', async () => {
    const d = deps({ contained: () => true })
    const out = await loadForApp(d)
    expect(out).toMatchObject({ kind: 'refused', ok: false })
    expect(out.message).toBe('Not loaded: this engine is running an unattended run (a mission or a daemon task) and loads its model for that run only.')
    expect(d.asked).toEqual([])
  })

  it('another model server on the port is left alone: an app is never the reason CynCo stops one', async () => {
    const d = deps({ portHeld: async () => true })
    const out = await loadForApp(d)
    expect(out).toMatchObject({ kind: 'refused', ok: false })
    expect(out.message).toBe('Not loaded: another model server answers on CynCo\'s model port. CynCo takes the port for its own work only; ask that server, or stop it and ask again.')
    expect(d.asked).toEqual([])
    expect(d.begun).toBe(0)
  })

  it('past its cap the wait is given up and the caller told to ask again; the load\'s own signal is aborted', async () => {
    const d = deps({ capMs: 30 })
    d.ready = (signal) => { d.asked.push(signal); return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))) }
    const out = await loadForApp(d)
    expect(out).toMatchObject({ kind: 'waiting', ok: false, serving: SERVING })
    expect(out.message).toBe('Not loaded yet: qwen4-35b-a3b-uncensored did not come up within 0 s. Something else may hold the graphics card (a scheduled task, another model). Ask again in a minute.')
    expect(d.asked[0]!.aborted).toBe(true)
    expect([d.begun, d.ended]).toEqual([1, 1])
  })

  it('a load the engine refuses is answered with the engine\'s own reason', async () => {
    const d = deps()
    d.ready = async () => { throw new Error('refused: the graphics card has 2,100 MiB free and this model takes 27,040 MiB') }
    const out = await loadForApp(d)
    expect(out).toEqual({
      kind: 'refused', ok: false, serving: SERVING,
      message: 'Not loaded: refused: the graphics card has 2,100 MiB free and this model takes 27,040 MiB.',
    })
    expect([d.begun, d.ended]).toEqual([1, 1])
    expect(d.said).toEqual(['[app-load] an app asked for the model: refused: the graphics card has 2,100 MiB free and this model takes 27,040 MiB'])
  })
})

describe('createAppLoader: an app that knocks and comes back', () => {
  it('knocks that arrive during a load share it: one load, one entry among the work in progress, one answer', async () => {
    const d = deps()
    let release = () => {}
    d.ready = (signal) => { d.asked.push(signal); return new Promise<void>(r => { release = () => { d.now = 'warm'; r() } }) }
    const load = createAppLoader(d)
    const first = load()
    await Promise.resolve()
    const second = load()
    const third = load()
    expect(second).toBe(first)
    expect(third).toBe(first)
    await new Promise(r => setTimeout(r, 5))
    expect([d.asked.length, d.begun, d.ended]).toEqual([1, 1, 0])
    release()
    expect((await third).kind).toBe('loaded')
    expect([d.asked.length, d.begun, d.ended]).toEqual([1, 1, 1])
  })

  it('the first knock after an answer asks afresh, after a refusal too', async () => {
    let held = true
    const d = deps({ portHeld: async () => held })
    const load = createAppLoader(d)
    expect((await load()).kind).toBe('refused')
    held = false
    expect((await load()).kind).toBe('loaded')
    expect((await load()).kind).toBe('already')
    expect(d.asked).toHaveLength(1)
  })
})
