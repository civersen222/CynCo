/**
 * engine/codeattack/attack.ts: one code attack, from the refusals to the notice.
 *
 * The order, and where each layer of the box comes from (docs/decisions/2026-12-14-code-attack.md):
 *
 * 1. `boxRefusals`: every reason the box would refuse a run now (the integrity latch, the models
 *    record, an orphaned baseline, the tool-call audit, the sandbox root, an unprotected volume, Bun and
 *    Windows for the low-integrity launcher, Node for the tests, the packages, a busy card). Any one,
 *    and nothing is made: no folder, no clone, no model.
 * 2. The target (target.ts). Nothing testable changed: nothing is made either.
 * 3. The work folder, the clone at the pinned commit with the harness's git, the copy of the packages
 *    (workspace.ts), and a listing of the clone with each file's hash.
 * 4. No baseline of its own: each contained phase has its integrity pair under its own run id, as the
 *    daemon's one-shots do (the model's in step 5, the tests' in step 7), taken in a process of its own
 *    (`baselineInChild`) and settled once that phase's processes are dead. The two never overlap.
 * 5. The model, as a daemon one-shot: `TaskRunner` runs `engine/main.ts --run-task` with the tools
 *    pinned to Read, Grep, Glob and Write, a turn cap and a time cap, in a `daemon-task` sandbox the
 *    child adopts before the model loads. The clone is not labelled low: the model's writes go through
 *    the Write tool in the engine, behind the path check.
 * 6. The clone listed again. A changed or removed file, a link, or anything in `.git`: nothing of the
 *    run is used. A file added outside the claims folder is removed and named.
 * 7. The claims taken in (claims.ts) and proved one by one (prove.ts) in a `grader` sandbox of this
 *    process, the test's text read for each shown claim.
 * 8. Released, settled, the work folder removed without following a link, the notice posted, and the
 *    pinned commit kept as the last attack's (only for a run that was not stopped).
 *
 * Every step after 3 runs inside one try whose finally settles and removes, whatever ended the run.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import {
  establishContainment, listUnprotectedVolumes, acknowledgedVolumes, mintRunId, releaseContainment, LAUNCHER_UNAVAILABLE,
  type RunContainment,
} from '../containment.js'
import { checkModelsRecord, haltRefusal, openBaselines, orphanRefusal, settleRun } from '../integrity.js'
import { auditRefusal, toolAudit, type ToolAudit } from '../audit/toolAudit.js'
import { sandboxRoot } from '../paths.js'
import { postNotice, type NoticeInput } from '../notices.js'
import { harnessGitBin, harnessGitEnv } from '../harnessGit.js'
import { TaskRunner, GpuBusyError, baselineInChild, isGpuBusy } from '../daemon/taskRunner.js'
import type { TaskFileInput, TaskOutcome } from '../daemon/types.js'
import { attackPrompt, CLAIM_LIMITS, CLAIMS_DIR, CLAIMS_FILE, takeClaims, type TakenClaims } from './claims.js'
import { findNode, proveClaims, readRoots, writeShim, type Proof, type ProveDeps } from './prove.js'
import { harnessGitIn, planTarget, readLastAttack, recordAttack, type Git, type Target } from './target.js'
import { copyPackages, diffTrees, makeWorkFolder, removeWorkFolder, snapshotTree, type WorkFolder } from './workspace.js'
import { attackNotice, type AttackSummary } from './notice.js'

/** The run's own caps. The model's turns and minutes, and one test's seconds (claims.ts). */
export const ATTACK_LIMITS = {
  modelMinutes: 30,
  turns: 60,
} as const

/** The tools the model is given, and no other: it can read and write files, and run nothing. */
export const ATTACK_TOOLS: readonly string[] = ['Read', 'Grep', 'Glob', 'Write']

export interface Refusal { layer: 'containment' | 'integrity' | 'audit' | 'tests' | 'card'; reason: string }

/** What `boxRefusals` asks; each answer is a reason, or null. Injected by the tests. */
export interface BoxProbe {
  platform: NodeJS.Platform
  bun: boolean
  latch: () => string | null
  models: () => string | null
  orphan: () => string | null
  audit: () => string | null
  sandboxRootExists: () => string | null
  volumes: () => string | null
  node: () => string | null
  packages: () => string | null
  card: () => Promise<string | null>
}

/** The probe of this PC: the same checks, in the daemon's order (F242, ruling 3.13), and those the attack adds. */
export function liveProbe(checkout: string, env: Record<string, string | undefined> = process.env): BoxProbe {
  return {
    platform: process.platform,
    bun: typeof (globalThis as { Bun?: { version?: string } }).Bun?.version === 'string',
    latch: () => haltRefusal(),
    models: () => checkModelsRecord(),
    orphan: () => orphanRefusal(),
    audit: () => auditRefusal({ by: 'task-runner' }),
    sandboxRootExists: () => existsSync(sandboxRoot()) ? null
      : `the sandbox root ${sandboxRoot()} is not an existing folder; create it once with scripts/cynco-containment-setup.ps1`,
    volumes: () => {
      try {
        const acked = acknowledgedVolumes(env)
        const v = listUnprotectedVolumes().find(x => !acked.includes(x.root))
        return v ? `${v.root} (${v.fileSystem}) cannot be protected by integrity labels and is not acknowledged; detach it (the camera drive) before the run` : null
      } catch (e) {
        return `the attached volumes could not be listed (${e instanceof Error ? e.message : String(e)}), so it is not known whether one of them is unprotected`
      }
    },
    node: () => findNode(env, [checkout]) ? null : 'no Node.js (node.exe) was found on PATH; a claim\'s test runs on Node under its permission model',
    packages: () => existsSync(join(checkout, 'node_modules', 'vitest', 'vitest.mjs')) ? null
      : `the checkout ${checkout} has no installed packages (node_modules\\vitest); they are copied for the tests and never downloaded`,
    card: async () => (await isGpuBusy().catch(() => false))
      ? 'the card is busy (a model server answers on the model port, or another process holds the card or claims it); the attack waits for an idle card and stops no other model'
      : null,
  }
}

/** Every reason the box would refuse a run now, in order. Empty: the run may start. */
export async function boxRefusals(p: BoxProbe): Promise<Refusal[]> {
  const out: Refusal[] = []
  const add = (layer: Refusal['layer'], reason: string | null) => { if (reason) out.push({ layer, reason }) }
  if (p.platform !== 'win32') add('containment', 'the code attack runs only on Windows, where the box of unattended runs has its kernel layer (a low-integrity token)')
  if (!p.bun) add('containment', LAUNCHER_UNAVAILABLE('not Bun'))
  add('integrity', p.latch())
  add('integrity', p.models())
  add('integrity', p.orphan())
  add('audit', p.audit())
  add('containment', p.sandboxRootExists())
  add('containment', p.volumes())
  add('tests', p.node())
  add('tests', p.packages())
  add('card', await p.card())
  return out
}

export interface AttackDeps {
  home: string
  checkout: string
  workRoot: string
  /** The installed packages copied beside the clone; default the checkout's node_modules. */
  packages?: string
  probe: BoxProbe
  log?: (line: string) => void
  now?: () => Date
  /** Git in the checkout (for the target); default the harness's. */
  git?: Git
  /** Makes the clone; default `git clone --no-hardlinks` with the harness's git. */
  clone?: (w: WorkFolder, pinned: string) => void
  /** The model phase; default a `TaskRunner` one-shot (`engine/main.ts --run-task`). */
  runModel?: (input: TaskFileInput, w: WorkFolder) => Promise<TaskOutcome>
  /**
   * The integrity pair of the tests' phase, under the grader sandbox's run id (`liveIntegrity`: `baselineInChild` and
   * `settleRun`). The model's phase has its own pair, under its child's run id, inside `oneShotModel`.
   */
  integrity?: IntegrityPair
  establish?: typeof establishContainment
  release?: typeof releaseContainment
  audit?: (ctx: RunContainment) => ToolAudit | null
  node?: string
  prove?: (claims: Parameters<typeof proveClaims>[0], d: ProveDeps) => Promise<Proof[]>
  proveSeams?: Pick<ProveDeps, 'own' | 'capMs'>
  post?: (n: NoticeInput) => void
  signal?: AbortSignal
  modelTimeoutMs?: number
}

export interface AttackResult {
  state: 'refused' | 'nothing' | 'done' | 'stopped'
  refusals: Refusal[]
  target: Target | null
  proofs: Proof[]
  notice: NoticeInput | null
  /** What the removal of the work folder left (empty when it is gone). */
  left: string[]
  why?: string
}

/** The plan: what would be attacked and every refusal now. Makes nothing and starts no run. */
export async function planAttack(d: Pick<AttackDeps, 'home' | 'checkout' | 'probe' | 'git' | 'now'>): Promise<{ target: Target | { refused: string }; refusals: Refusal[] }> {
  const refusals = await boxRefusals(d.probe)
  const target = planTarget({ git: d.git ?? harnessGitIn(d.checkout), last: readLastAttack(d.home), now: d.now?.() })
  return { target, refusals }
}

/** `git clone --no-hardlinks` of the checkout into the work folder, then the pinned commit, with the harness's git. */
export function cloneAt(checkout: string, w: WorkFolder, pinned: string): void {
  const run = (args: string[], cwd: string, env: Record<string, string | undefined>) => execFileSync(harnessGitBin(), args, {
    cwd, env, encoding: 'utf-8', timeout: 300_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  run(['clone', '--no-hardlinks', '--no-checkout', '--quiet', checkout, w.repo], w.dir, harnessGitEnv(process.env))
  run(['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', pinned], w.repo, harnessGitEnv(process.env, { repo: w.repo }))
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The model phase as the daemon runs a one-shot: a child engine, in a sandbox it adopts, its tree owned. */
export function oneShotModel(d: {
  checkout: string; probe: BoxProbe; stop: () => string | null
  /**
   * The integrity pair of the model's run, handed to `TaskRunner`, which takes it under the run id it mints for the
   * child (the id the child's sandbox and its presence tripwire are keyed by) before the child starts, and settles it
   * once the child's tree is dead. Without it the child refuses to boot: its tripwire finds no baseline of its run.
   */
  integrity: IntegrityPair
  /** Test seam: the card check (default `isGpuBusy`, which asks the model port and the card). */
  busy?: () => Promise<boolean>
}): (input: TaskFileInput, w: WorkFolder) => Promise<TaskOutcome> {
  return async (input, w) => {
    const runner = new TaskRunner({
      workDir: w.task, repoRoot: d.checkout, pausePollMs: 2000,
      ...(d.busy ? { isGpuBusyImpl: d.busy } : {}),
      integrity: { before: (runId, cwd, timeoutMs) => d.integrity.before(runId, cwd, timeoutMs), after: (runId, why) => d.integrity.after(runId, why), opened: (runId) => d.integrity.opened?.(runId) ?? false },
      // The latch ends the one-shot's tree within the poll; so does a Stop, through the pause hook (the outcome is
      // PAUSED, which runAttack reads as stopped: nothing here resumes a run).
      halted: () => haltRefusal(),
      shouldPause: () => d.stop() !== null,
      refuse: () => {
        for (const [layer, why] of [['integrity', d.probe.latch()], ['integrity', d.probe.models()], ['audit', d.probe.audit()], ['containment', d.probe.sandboxRootExists()]] as const) {
          if (why) return `${layer}: ${why}`
        }
        return null
      },
      contain: (inp, runId) => establishContainment({ kind: 'daemon-task', runId, missionCwd: inp.cwd!, labelCwd: false }),
      release: (c) => releaseContainment(c),
    })
    // The child engine keeps its own files out of the clone, and stops at the turn cap.
    const saved = { state: process.env.LOCALCODE_RUN_STATE_DIR, turns: process.env.LOCALCODE_MAX_ITERATIONS }
    process.env.LOCALCODE_RUN_STATE_DIR = w.state
    process.env.LOCALCODE_MAX_ITERATIONS = String(ATTACK_LIMITS.turns)
    try {
      return await runner.run(input)
    } catch (e) {
      if (e instanceof GpuBusyError) return { ok: false, summary: '', recommendations: [], error: 'REFUSED: card: the card became busy before the model started' }
      throw e
    } finally {
      if (saved.state === undefined) delete process.env.LOCALCODE_RUN_STATE_DIR; else process.env.LOCALCODE_RUN_STATE_DIR = saved.state
      if (saved.turns === undefined) delete process.env.LOCALCODE_MAX_ITERATIONS; else process.env.LOCALCODE_MAX_ITERATIONS = saved.turns
    }
  }
}

/** The integrity pair of one contained run: the shape `TaskRunner` takes (`opened` lets it settle a baseline a refused child left). */
export interface IntegrityPair {
  before: (runId: string, cwd: string | undefined, timeoutMs: number) => Promise<void>
  after: (runId: string, notConfirmedDead?: string) => Promise<string | null>
  opened?: (runId: string) => boolean
}

/** The integrity pair of this PC, as the daemon has it. */
export function liveIntegrity(checkout: string, page: (p: { title: string; message: string; priority: number }) => Promise<boolean>): IntegrityPair {
  return {
    before: async (runId, cwd, timeoutMs) => {
      const lines = await baselineInChild({ runId, cwd, by: 'codeattack', holderPid: process.pid, maxSeconds: Math.ceil((timeoutMs + 1_800_000) / 1000), repoRoot: checkout })
      for (const l of lines) console.log(`[codeattack] ${l}`)
    },
    after: async (runId, notConfirmedDead) => {
      const c = await settleRun(runId, { by: 'codeattack', page, ...(notConfirmedDead !== undefined ? { notConfirmedDead } : {}) })
      return c.changed || notConfirmedDead !== undefined ? c.publicSummary : null
    },
    opened: (runId) => openBaselines().some(b => b.runId === runId),
  }
}


/** An outcome error that means nothing of the run may be used: a box refusal, the latch, the integrity settle, a Stop. */
const STOPPING = /^(REFUSED|INTEGRITY|STOPPED|PAUSED)\b/

const inClaims = (p: string): boolean => p === CLAIMS_DIR || p.startsWith(`${CLAIMS_DIR}/`)
/** What may stay in the claims folder: the list and one test a claim. Anything else there is removed like a stray. */
const claimsFileOk = (p: string): boolean => p === CLAIMS_DIR || p === `${CLAIMS_DIR}/${CLAIMS_FILE}` || /^engine\/__tests__\/codeattack-claims\/claim-[1-9]\d*\.test\.ts$/.test(p)

/**
 * One code attack. Refused: nothing is made. Otherwise the work folder is made, and whatever ends the
 * run, the integrity baseline is settled and the folder removed before this returns; then the notice
 * is posted and, for a run that was not stopped, the pinned commit is kept as the last attack's.
 */
export async function runAttack(d: AttackDeps): Promise<AttackResult> {
  const log = d.log ?? ((l: string) => console.log(l))
  const refusals = await boxRefusals(d.probe)
  if (refusals.length > 0) {
    for (const r of refusals) log(`[codeattack] REFUSED: ${r.layer}: ${r.reason} — nothing was run`)
    return { state: 'refused', refusals, target: null, proofs: [], notice: null, left: [] }
  }
  const planned = planTarget({ git: d.git ?? harnessGitIn(d.checkout), last: readLastAttack(d.home), now: d.now?.() })
  if ('refused' in planned) {
    log(`[codeattack] REFUSED: target: ${planned.refused} — nothing was run`)
    return { state: 'refused', refusals: [{ layer: 'containment', reason: planned.refused }], target: null, proofs: [], notice: null, left: [] }
  }
  const target = planned
  const at = (d.now ?? (() => new Date()))().toISOString()
  if (target.files.length === 0) {
    log(`[codeattack] nothing to attack: ${target.commits} commit(s) since ${target.base?.slice(0, 12) ?? 'the first commit'}, no file a test can reach`)
    if (target.base !== target.pinned) recordAttack(d.home, { pinned: target.pinned, at })
    return { state: 'nothing', refusals: [], target, proofs: [], notice: null, left: [] }
  }
  if (!d.runModel) throw new Error('runAttack: no model phase was given')

  const runId = mintRunId('codeattack')
  const w = makeWorkFolder(d.workRoot, runId)
  log(`[codeattack] run ${runId}: ${target.files.length} file(s) at ${target.pinned.slice(0, 12)}, work folder ${w.dir}`)
  const s: AttackSummary = { target, modelEnd: null, stopped: null, strayRemoved: [], taken: null, proofs: [], testText: {} }
  const establish = d.establish ?? establishContainment
  const release = d.release ?? releaseContainment
  const modelMs = d.modelTimeoutMs ?? ATTACK_LIMITS.modelMinutes * 60_000
  let tripped: string | null = null

  const body = async (): Promise<void> => {
    (d.clone ?? ((ww, pinned) => cloneAt(d.checkout, ww, pinned)))(w, target.pinned)
    const copied = copyPackages(d.packages ?? join(d.checkout, 'node_modules'), w.packages)
    log(`[codeattack] clone made at ${target.pinned.slice(0, 12)}; ${copied.files} package files copied (${Math.round(copied.bytes / 1e6)} MB), nothing downloaded`)
    const before = snapshotTree(w.repo)
    if (d.signal?.aborted) { s.stopped = 'stopped by the owner before the model started'; return }

    const { context, prompt } = attackPrompt(target, w.repo)
    const input: TaskFileInput = {
      missionId: 'codeattack', triggerId: 'attack', prompt, context, allowedTools: [...ATTACK_TOOLS],
      timeoutMs: modelMs, outcomePath: join(w.task, 'outcome.json'), cwd: w.repo,
    }
    const outcome = await d.runModel!(input, w)
    if (d.signal?.aborted) { s.stopped = 'stopped by the owner while the model ran'; return }
    if (!outcome.ok && outcome.error && STOPPING.test(outcome.error)) { s.stopped = `the model's run ended: ${outcome.error}`; return }
    s.modelEnd = outcome.ok ? null : (outcome.error ?? 'the run did not finish')

    // What the model changed in the clone: an existing entry changed or removed, a link, or anything in .git, and nothing is used.
    const after = snapshotTree(w.repo)
    const diff = diffTrees(before, after)
    const bad = [...diff.changed, ...diff.removed, ...diff.added.filter(p => p === '.git' || p.startsWith('.git/') || after.get(p)?.kind === 'link')]
    if (bad.length > 0) {
      s.stopped = `the model changed the repository outside its place (${bad.slice(0, 5).join(', ')}${bad.length > 5 ? ', ...' : ''})`
      return
    }
    // Added outside its place, or in the claims folder beside the list and the tests: removed, files first, then folders.
    const stray = diff.added.filter(p => !(inClaims(p) && claimsFileOk(p)))
    for (const p of stray.filter(x => after.get(x)?.kind === 'file')) unlinkSync(join(w.repo, ...p.split('/')))
    // A folder that holds the claims folder (engine/__tests__ in a repository without one) stays.
    for (const p of stray.filter(x => after.get(x)?.kind === 'dir' && !CLAIMS_DIR.startsWith(`${x}/`)).sort((a, b) => b.length - a.length)) rmdirSync(join(w.repo, ...p.split('/')))
    s.strayRemoved = stray.filter(x => after.get(x)?.kind === 'file')

    const taken: TakenClaims = takeClaims(w.repo)
    s.taken = taken
    log(`[codeattack] claims: ${taken.claims.length} taken, ${taken.dropped.length} not taken, ${taken.overCap} past the cap${taken.refused ? ` (${taken.refused})` : ''}`)
    if (taken.claims.length === 0) return
    const est = establish({ kind: 'grader', runId: mintRunId('codeattack-prove'), missionCwd: w.repo, labelCwd: false })
    if (!est.ok) { s.stopped = `the claims' tests could not be given a sandbox (${est.reason})`; return }
    const ctx = est.containment
    // The tests' own integrity pair, under the grader sandbox's run id: taken before the first test, settled after
    // the last one's tree is dead and before the sandbox is given back. (The model's pair is TaskRunner's, under its
    // child's run id: oneShotModel.) The two never overlap.
    let baseline = false
    try {
      if (d.integrity) {
        try {
          await d.integrity.before(ctx.runId, w.repo, taken.claims.length * CLAIM_LIMITS.testSeconds * 1000 + 30 * 60_000)
          baseline = true
        } catch (e) {
          s.stopped = `no integrity baseline could be taken for the tests (${errText(e)}); no test was run`
          return
        }
      }
      const shim = writeShim(w, readRoots(w, ctx.sandbox.tmp))
      const node = d.node ?? findNode(process.env, [w.dir, d.checkout])
      if (!node) { s.stopped = 'no Node.js was found for the tests'; return }
      s.proofs = await (d.prove ?? proveClaims)(taken.claims, {
        ctx, w, node, shimUrl: shim.url, audit: (d.audit ?? toolAudit)(ctx), signal: d.signal, log, ...(d.proveSeams ?? {}),
      })
    } finally {
      if (baseline && d.integrity) tripped = await d.integrity.after(ctx.runId)
      const r = release(ctx)
      if (!r.relabelled && r.note) log(`[codeattack] ${r.note}`)
    }
    for (const p of s.proofs) {
      if (p.verdict !== 'shown') continue
      try { s.testText[p.claim.id] = readFileSync(join(w.repo, ...p.claim.test.split('/')), 'utf-8') } catch (e) { log(`[codeattack] the test of ${p.claim.id} could not be read for the notice (${errText(e)})`) }
    }
    if (d.signal?.aborted) s.stopped = 'stopped by the owner while the tests ran'
  }

  let left: string[] = []
  try {
    await body()
  } catch (e) {
    s.stopped = `the run failed: ${errText(e)}`
  } finally {
    left = removeWorkFolder(w.dir, d.workRoot).left
    log(left.length === 0 ? '[codeattack] work folder removed; no link in it was followed' : `[codeattack] the work folder was not removed whole: ${left.slice(0, 5).join('; ')}`)
  }
  if (tripped !== null) s.stopped = `the integrity check after the tests found a change: ${tripped}`
  if (s.stopped !== null) log(`[codeattack] STOPPED: ${s.stopped}; nothing of it is used`)
  const notice = attackNotice(s)
  if (notice) {
    if (d.post) d.post(notice)
    else {
      const r = postNotice(d.home, notice)
      log(r.ok ? `[codeattack] notice ${notice.id}: ${r.state}` : `[codeattack] the notice could not be kept: ${r.why}`)
    }
  }
  if (s.stopped === null) recordAttack(d.home, { pinned: target.pinned, at })
  return { state: s.stopped === null ? 'done' : 'stopped', refusals: [], target, proofs: s.proofs, notice, left, ...(s.stopped ? { why: s.stopped } : {}) }
}
