/**
 * An app asks CynCo to load its model (F332; `POST /api/models/load`, `engine/dashboard/server.ts`).
 *
 * The owner's apps are answered by CynCo's model server while it is loaded: they send the apps' key (F328). Until
 * F332 only CynCo's own work loaded it, so an app that found the model port silent had nothing to ask, and a second
 * server of the very same model was started for it on CynCo's port. The owner, 2026-12-14: "Screenplayer should just
 * use the same model loaded into cynco."
 *
 * This is the engine's own lazy load (`createLazyEnsureReady`, `ProcessManager.ensureRunningLazy`), asked for by an
 * app instead of by a chat. In order, and nothing is started before the last step:
 *   1. an engine that runs an unattended run loads for that run only;
 *   2. a model that is loaded is said to be;
 *   3. another model server on the port is left alone. CynCo takes its port from a server for its own work (F202,
 *      `engine/apps`); an app is never the reason it stops one, so the load is refused and the app asks that server;
 *   4. the lazy load, with its own rules (a daemon one-shot is waited behind, a load that can never fit is refused by
 *      name), counted as work in progress while it runs, so the idle unload starts counting when it has ended;
 *   5. the caller is not kept longer than `capMs`: the wait is given up and the app told to ask again. A load that has
 *      already begun runs to its end (F204), so the next ask usually finds the model loaded;
 *   6. "loaded" is said only of a server that is up when the gate has opened.
 *
 * Nothing here is given the asking request's own signal, on purpose: an app may knock, hang up and come back, and
 * the load it asked for goes on for at most `capMs`. An app that does so knocks again every few seconds, so the
 * engine asks through `createAppLoader`: one ask at a time, and whoever knocks during it is given its answer.
 *
 * This module decides and words; it starts no process. `bootstrapProvider` wires the live readers.
 */
import type { ServingModel } from './modelSwitch.js'
import type { ModelState } from './processManager.js'

/** `ok` is true when the model is loaded after the call (`loaded`, `already`). `message` is the whole sentence. */
export type ModelLoadOutcome = {
  kind: 'loaded' | 'already' | 'refused' | 'waiting'
  ok: boolean
  message: string
  serving: ServingModel
}

export type AppLoadDeps = {
  /** What this engine serves now, or will load. */
  serving: () => ServingModel
  /** The model server's state (`ProcessManager.modelState`). */
  state: () => ModelState
  /** Does anything answer on the model port (`ProcessManager.isPortOccupied`); asked only while our own server is not up. */
  portHeld: () => Promise<boolean>
  /** The engine's lazy gate (`LlamaCppProvider.ready`): resolves when the model server is up, rejects with why not. */
  ready: (signal: AbortSignal) => Promise<void>
  /** Does this engine run an unattended run (`isContainedRun`); asked at each ask. */
  contained: () => boolean
  /** Marks the load as work in progress (holds the PC awake, keeps the idle unload away); returns its end. */
  begin: () => () => void
  /** How long a caller is kept waiting. */
  capMs: number
  log?: (line: string) => void
}

/** The label a load asked for by an app carries in the activity registry (kind `request`). */
export const APP_LOAD_ACTIVITY = 'app-model-load'
/** How long `POST /api/models/load` keeps its caller: a cold 65 GB file took under a minute on this PC. */
export const APP_LOAD_CAP_MS = 240_000

const count = (n: number) => n.toLocaleString('en-US')
/** A reason as a sentence: refusals come from many writers, some with a full stop and some without. */
const sentence = (s: string) => { const t = s.trim(); return /[.!?]$/.test(t) ? t : `${t}.` }
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * One ask at a time: a caller that arrives while an ask is running shares it and gets its answer, and the first
 * caller after it has ended asks afresh. Without this every knock of an app that polls would be a wait of its own,
 * with its own cap and its own entry among the work in progress, for as long as the model takes.
 */
export function createAppLoader(deps: AppLoadDeps): () => Promise<ModelLoadOutcome> {
  let running: Promise<ModelLoadOutcome> | null = null
  return () => {
    if (!running) {
      const mine: Promise<ModelLoadOutcome> = loadForApp(deps).finally(() => { if (running === mine) running = null })
      running = mine
    }
    return running
  }
}

export async function loadForApp(deps: AppLoadDeps): Promise<ModelLoadOutcome> {
  const log = deps.log ?? ((line: string) => console.log(line))
  const serving = deps.serving()
  const profile = serving.profile ? `profile ${serving.profile}` : 'no profile'
  const refused = (reason: string): ModelLoadOutcome => ({ kind: 'refused', ok: false, message: `Not loaded: ${sentence(reason)}`, serving })

  if (deps.contained()) return refused('this engine is running an unattended run (a mission or a daemon task) and loads its model for that run only')

  const state = deps.state()
  if (state === 'warm') return { kind: 'already', ok: true, message: `${serving.model} (${profile}) is loaded already.`, serving }

  // Our own server is not up. Whatever answers on the port now is somebody else's: an app is never the reason it is stopped.
  if (state === 'cold' && await deps.portHeld()) {
    return refused('another model server answers on CynCo\'s model port. CynCo takes the port for its own work only; ask that server, or stop it and ask again')
  }

  const end = deps.begin()
  const stop = new AbortController()
  const cap = setTimeout(() => stop.abort(), deps.capMs)
  try {
    await deps.ready(stop.signal)
    // The gate of an engine that loads at its start is open whatever its server does: between a crash and the
    // restart it has no server, and "loaded" would be a sentence about nothing.
    if (deps.state() !== 'warm') {
      log(`[app-load] an app asked for the model: the gate opened and no model server is up (${deps.state()})`)
      return refused('this engine\'s model server is not up (it is being started again, or its start failed). Ask again in a minute')
    }
    log(`[app-load] an app asked for the model: loaded ${serving.model}`)
    const loaded = deps.serving()
    return {
      kind: 'loaded', ok: true, serving: loaded,
      message: `${loaded.model} (${loaded.profile ? `profile ${loaded.profile}` : 'no profile'}${loaded.contextLength ? `, context ${count(loaded.contextLength)} tokens` : ''}) is loaded.`,
    }
  } catch (e) {
    if (stop.signal.aborted) {
      log(`[app-load] an app asked for the model: not up within ${Math.round(deps.capMs / 1000)} s; the caller was told to ask again`)
      return {
        kind: 'waiting', ok: false, serving,
        message: `Not loaded yet: ${serving.model} did not come up within ${Math.round(deps.capMs / 1000)} s. Something else may hold the graphics card (a scheduled task, another model). Ask again in a minute.`,
      }
    }
    log(`[app-load] an app asked for the model: ${errorText(e)}`)
    return refused(errorText(e))
  } finally {
    clearTimeout(cap)
    end()
  }
}
