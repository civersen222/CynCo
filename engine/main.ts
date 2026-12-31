/**
 * CynCo engine entry point.
 *
 * Usage:
 *   LOCALCODE_MODEL=qwen3.6 bun engine/main.ts
 */

// Ensure ripgrep is in PATH on Windows (winget installs it but Bun may not inherit updated PATH)
if (process.platform === 'win32') {
  const rgPaths = [
    `${process.env.LOCALAPPDATA || ''}\\Microsoft\\WinGet\\Packages\\BurntSushi.ripgrep.MSVC_Microsoft.Winget.Source_8wekyb3d8bbwe\\ripgrep-15.1.0-x86_64-pc-windows-msvc`,
    `${process.env.USERPROFILE || ''}\\scoop\\shims`,
    `C:\\Program Files\\ripgrep`,
  ]
  const sep = ';'
  const currentPath = process.env.PATH || ''
  for (const rp of rgPaths) {
    if (rp && !currentPath.includes(rp)) {
      try {
        const fs = require('fs')
        if (fs.existsSync(rp)) {
          process.env.PATH = `${rp}${sep}${currentPath}`
          console.log(`[path] Added ripgrep: ${rp}`)
          break
        }
      } catch {}
    }
  }
}

import { loadConfig, ConfigRefusal } from './config.js'
import { servingChoiceAtStart } from './llama/servingChoice.js'
import { resolveSwitchTarget, type ModelSwitchOutcome } from './llama/modelSwitch.js'
import { heldAppsKey } from './llama/serverKey.js'
import { modelSilence } from './providers/streamWatchdog.js'
import { LocalCodeWSServer } from './bridge/server.js'
import type { TUICommand, MCPServerInfo } from './bridge/protocol.js'
import { PROTOCOL_VERSION } from './bridge/protocol.js'
import { governanceCapabilities } from './bridge/capabilities.js'
import { markerChannelSealLine } from './bridge/contractAutoCreate.js'
import { ConversationLoop } from './bridge/conversationLoop.js'
import { S5Orchestrator } from './s5/orchestrator.js'
import { RuleBasedS5 } from './s5/ruleBasedS5.js'
import { ModelS5 } from './s5/modelS5.js'
import { LSPManager } from './lsp/manager.js'
import { VibeController } from './vibe/controller.js'
import { TemplateLoader } from './prompts/templateLoader.js'
import { initJournal } from './training/decisionJournal.js'
import { loadOrCreateTokens, TOKEN_FILENAME } from './security/localToken.js'
import { DashboardServer, countUserTurns } from './dashboard/server.js'
import { deskIntegrity } from './integrity.js'
import { isLoopbackAddress } from './dashboard/access.js'
import { ActivationsConsumer, DEFAULT_LAYERS } from './brain/activationsConsumer.js'
import { JlensClient } from './brain/jlensClient.js'
import { startJlensSidecar, type JlensSidecarHandle } from './brain/jlensSidecar.js'
import { brainEnabled, lensEnabled } from './brain/brainSwitch.js'
import { cyncoHome, missionsDir, shouldAdoptLegacyHome } from './paths.js'
import { adoptOnCheck, type VerifiedAdapters } from './learning/route.js'
import { controlsHeldBy } from './learning/held.js'
import { join as pathJoin } from 'node:path'
import { emitLogLine } from './emitLog.js'
import { readMcpServers } from './mcpDiscovery.js'
import { defaultControlPath } from './daemon/control.js'
import { liveAppsDeps } from './dashboard/appsApi.js'
import { liveWindowsDeps } from './dashboard/windowsApi.js'
import { NtfyChannel, ntfyOptionsFromEnv } from './daemon/ntfyChannel.js'
import { WaitPush } from './daemon/waitPush.js'
import { embedBaseUrlFor } from './index/embedClient.js'
import { makeProjectsDeps } from './projects/api.js'
import { projectsHome } from './projects/layout.js'
import { openBinding } from './projects/binding.js'
import { ImageService } from './imagegen/service.js'
import { setShapeMaker } from './print3d/fromPicture.js'
import { setPictureBatcher } from './imagegen/batchTool.js'
import { makeLookClient } from './vision/lookClient.js'
import { imageMime } from './vision/lookRunner.js'

// ─── MCP Discovery ──────
// The user-level and project-level config files, read by engine/mcpDiscovery.ts. Nothing connects
// to a server named there: it is reported as `configured`.

async function discoverMcpServers(): Promise<MCPServerInfo[]> {
  const path = require('path')
  const os = require('os')
  return readMcpServers([
    path.join(cyncoHome(), 'mcp_servers.json'),
    path.join(os.homedir(), '.config', 'synco', 'mcp_servers.json'),
    path.join(process.cwd(), '.mcp', 'servers.json'),
    path.join(process.cwd(), '.cynco', 'mcp_servers.json'),
  ])
}

// ─── Bootstrap ─────────────────────────────────────────────────

// The model this engine serves when nothing names a profile is the owner's last choice in the dashboard's model list
// or by /model (engine/llama/servingChoice.ts, F293): it becomes LOCALCODE_PROFILE for this process before the
// configuration is read. Never for an unattended run, which runs on what its starter named.
{
  const line = servingChoiceAtStart()
  if (line) console.log(line)
}

// A configuration the engine will not start with is said in one line, not as a stack (Refuse, don't crash).
function loadConfigOrRefuse() {
  try {
    return loadConfig()
  } catch (e) {
    if (!(e instanceof ConfigRefusal)) throw e
    console.error(`[localcode] ${e.message}`)
    process.exit(1)
  }
}
const config = loadConfigOrRefuse()

// Migrate ~/.localcode → ~/.cynco if needed. Never onto a redirected home (F241): an engine
// started with CYNCO_HOME is a second engine, a test or a campaign, and must not be handed the
// user's legacy state, which the session clean-up below would then prune.
try {
  const os = require('os')
  const path = require('path')
  const fs = require('fs')
  const oldDir = path.join(os.homedir(), '.localcode')
  const newDir = cyncoHome()
  if (shouldAdoptLegacyHome({ legacyExists: fs.existsSync(oldDir), homeExists: fs.existsSync(newDir) })) {
    fs.renameSync(oldDir, newDir)
    console.log(`[cynco] Migrated state ~/.localcode → ~/.cynco`)
  }
} catch {}

// ─── One-shot preflight ──────────────────────────────────────
// A malformed task file is a caller error, and it costs nothing to detect. But
// bootstrapProvider() below loads a 27B model into VRAM first — measured at ~9s
// of llama-server startup — and only then does runOneShotTask() read the file
// and throw `Task file missing required field: triggerId`. Validate before the
// model, so a typo fails in milliseconds instead of after a full load.
let oneShotTask: import('./daemon/types.js').TaskFileInput | null = null
// F242: the in-run tripwire aborts the active turn through this, once the loop below exists.
let abortActiveTurn: ((why: string) => void) | null = null
{
  const idx = process.argv.indexOf('--run-task')
  if (idx !== -1) {
    const p = process.argv[idx + 1]
    if (!p) {
      console.error('[one-shot] --run-task requires a task file path')
      process.exit(1)
    }
    const { readTaskFile } = await import('./daemon/taskFile.js')
    try {
      oneShotTask = readTaskFile(p)
    } catch (err: any) {
      console.error(`[one-shot] ${err?.message ?? err}`)
      process.exit(1)
    }
  }
}

// ─── Provider Setup ──────────────────────────────────────────
import { bootstrapProvider } from './bootstrapProvider.js'
// Before anything is spawned: put this process in a Job Object with
// KILL_ON_JOB_CLOSE so llama-server, the jlens sidecar and every other child die
// with the engine however it ends (F131 — no orphan holds the port or the VRAM).
{
  const { installKillOnCloseJob } = await import('./security/jobObject.js')
  const job = await installKillOnCloseJob()
  console.log(`[process] job object: ${job.installed ? 'installed' : 'not installed'} — ${job.reason}`)
}
// ─── Containment (F242) ──────────────────────────────────────
// An unattended run adopts the sandbox its starter made, or does not start. Nothing below this block
// can observe "declared unattended but not contained": a refusal exits here, before the model loads.
{
  const { isContainedRun, missionRunId } = await import('./missionEnv.js')
  if (isContainedRun()) {
    const c = await import('./containment.js')
    const { writeOutcome } = await import('./daemon/taskFile.js')
    const refuseBoot = (layer: import('./containment.js').RefusalLayer, reason: string): never => {
      console.log(`[containment] refused: ${layer}: ${reason}`)
      console.error(c.operatorRefusal(oneShotTask ? '[one-shot]' : '[engine]', layer, reason, 'run'))
      if (oneShotTask) {
        try {
          writeOutcome(oneShotTask.outcomePath, { ok: false, summary: '', recommendations: [], error: `REFUSED: ${layer}: ${reason}` })
        } catch (e) {
          console.error(`[one-shot] outcome file not written: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      process.exit(1)
    }
    // step 1: the switch is never honoured for a run
    if (c.containmentSwitch().raw !== null) refuseBoot('containment', c.SWITCH_IN_UNATTENDED)
    {
      // step 2 (F242): under the integrity latch, or with no usable guard folder, no unattended engine boots.
      const { haltRefusal } = await import('./integrity.js')
      const latch = haltRefusal()
      if (latch) refuseBoot('integrity', latch)
    }
    // step 3: adopt
    if (oneShotTask && !oneShotTask.cwd) {
      refuseBoot('containment', `this task names no cwd, so it would work in the engine's own checkout ${c.engineCheckout()}; give the mission a cwd`)
    }
    const adopted = oneShotTask
      ? c.adoptContainment({ runId: oneShotTask.runId ?? null, missionCwd: oneShotTask.cwd!, who: 'one-shot' })
      : c.adoptContainment({ runId: missionRunId(), missionCwd: process.env.LOCALCODE_MISSION_CWD ?? '', who: 'engine' })
    if (!adopted.ok) refuseBoot('containment', adopted.reason)
    else {
      c.setRunContainment(adopted.containment)
      const k = adopted.containment
      console.log(`[containment] run ${k.runId}: ${k.isolation === 'verified' ? 'verified' : 'overlay only'}, sandbox ${k.sandbox.root}, mission folder ${k.missionCwd}`)
    }
    {
      // Step 4 (F242, layer 2): the path check must answer correctly for THIS run before any model call.
      const { pathGuardFault } = await import('./tools/protectedPaths.js')
      const fault = pathGuardFault()
      if (fault) refuseBoot('containment', fault)
    }
    {
      // Step 5: this run's tool calls can be recorded, or it does not start (F242).
      const { toolAudit } = await import('./audit/toolAudit.js')
      const audit = toolAudit()
      if (!audit) refuseBoot('containment', c.NO_CONTAINMENT)
      else {
        const why = audit.probe('preflight')
        if (why) refuseBoot('audit', why)
      }
    }
    {
      // step 6 (F242): the models record, then the in-run tripwire. The baseline was taken by the starter.
      const { checkModelsRecord, startPresenceTripwire, tripHalt, TRIPWIRE_INTERVAL_MS, TRIPWIRE_MIN_GAP_MS, TRIPWIRE_CONFIRM_MS } = await import('./integrity.js')
      const { containmentFault } = await import('./audit/toolAudit.js')
      const { NtfyChannel, ntfyOptionsFromEnv } = await import('./daemon/ntfyChannel.js')
      const ctx = c.runContainment()
      if (!ctx) refuseBoot('containment', c.NO_CONTAINMENT)
      else {
        const modelsWhy = checkModelsRecord({ root: ctx.folders.models, guard: ctx.folders.guard })
        if (modelsWhy) refuseBoot('integrity', modelsWhy)
        // A mission engine normally has no ntfy settings (the starters strip them); the page is then kept in
        // <guard>/unsent and sent by the next process that has a sender.
        const ntfy = ntfyOptionsFromEnv(process.env)
        const page = ntfy
          ? (p: { title: string; message: string; priority: number }) => new NtfyChannel(ntfy).publish(p, { queueOnFailure: false })
          : async () => false
        const tripwire = startPresenceTripwire({
          ctx,
          onLoss: (loss) => {
            console.error(`[integrity] ${loss.publicSummary}: this run is stopped`)
            // The latch is on disk when this call returns (tripHalt's first two steps are synchronous).
            if (loss.kind === 'presence') {
              void tripHalt({ by: 'engine-tripwire', run: ctx.runId, reason: 'presence-lost', compare: loss.compare ?? undefined, detail: loss.summary, guard: ctx.folders.guard, cwd: ctx.missionCwd, page })
            }
            abortActiveTurn?.('a protected folder was lost during this run (integrity)')
            containmentFault('integrity', loss.publicSummary)
          },
        })
        if (!tripwire.ok) refuseBoot('integrity', tripwire.reason)
        else console.log(`[integrity] tripwire on: ${tripwire.folders} folder(s) under ${tripwire.roots} root(s), every ${TRIPWIRE_INTERVAL_MS / 1000} s and before a tool call (at most once in ${TRIPWIRE_MIN_GAP_MS / 1000} s); a loss counts when a second look ${TRIPWIRE_CONFIRM_MS / 1000} s later sees it too`)
      }
    }
  }
}
// Wakefulness: one GPU, two engines. A desk engine (eager, interactive) stops
// the headless phone engine before loading its own model and restarts it on
// exit — owner's decision 2026-11-08 (engine/power/siblingEngine.ts). The
// phone engine itself and one-shot children never do this.
let siblingRelease: (() => Promise<void>) | null = null
// F236: the same answer decides whether the bridge may walk to another port (below).
let inPhoneEnginesSeatHere = false
/** This engine is the phone engine: lazy, in the phone engine's seat, and no one-shot. Only that engine is the service `scripts/cynco-services.ps1` calls "engine" (the Windows tab, F350). */
let isPhoneEngineHere = false
{
  const { lazySettings } = await import('./llama/lazyLoad.js')
  const { siblingDecision, inPhoneEnginesSeat, takeOverFromHeadless, defaultServicesRunner, defaultServicesRunnerSync } = await import('./power/siblingEngine.js')
  const { cyncoHome } = await import('./paths.js')
  const { homedir } = await import('os')
  const { join } = await import('path')
  const inPhoneSeat = inPhoneEnginesSeat({ wsPort: process.env.LOCALCODE_WS_PORT, cyncoHome: cyncoHome(), defaultHome: join(homedir(), '.cynco') })
  inPhoneEnginesSeatHere = inPhoneSeat
  isPhoneEngineHere = inPhoneSeat && lazySettings().lazy && !process.argv.includes('--run-task')
  // A second engine beside the phone engine (another port, a scratch home) leaves it running (F224).
  if (!inPhoneSeat && !lazySettings().lazy && !process.argv.includes('--run-task')) console.log('[power] not in the phone engine\'s seat (another port or home): the phone engine is left running')
  if (siblingDecision({ lazy: lazySettings().lazy, runTask: process.argv.includes('--run-task'), platform: process.platform, inPhoneSeat }) === 'handoff') {
    const handoff = await takeOverFromHeadless({ services: defaultServicesRunner(), servicesSync: defaultServicesRunnerSync(), log: (l) => console.log(l) })
    if (handoff.wasRunning) {
      siblingRelease = handoff.release
      // A crash or a shutdown that throws before cleanShutdown's release still gives the GPU back.
      process.on('exit', () => handoff.releaseSync())
    }
  }
}
// A daemon one-shot whose model cannot serve it as configured (a descriptor or build refusal, the record rule, a
// capability refusal, a launch that can never fit) says so in its outcome, as a containment refusal does above, so the
// daemon pages it once a day instead of counting a bare exit; a failure that may pass writes nothing (final fix wave,
// slice M2, I2).
let booted: Awaited<ReturnType<typeof bootstrapProvider>>
try {
  booted = await bootstrapProvider(config)
} catch (err) {
  const { modelRefusal } = await import('./llama/errors.js')
  const refused = modelRefusal(err)
  if (oneShotTask && refused) {
    const { writeOutcome } = await import('./daemon/taskFile.js')
    try {
      writeOutcome(oneShotTask.outcomePath, { ok: false, summary: '', recommendations: [], error: refused })
    } catch (e) {
      console.error(`[one-shot] outcome file not written: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  throw err
}
// `contextLength` is the budget the engine STARTED with. A model switch changes the budget (F292), so everything that
// runs after the start reads `config.contextLength`, which `bootstrapProvider` set to this number and a switch updates.
const { provider, contextLength } = booted

console.log(`[localcode] Context budget: ${contextLength} tokens`)

// ─── One-shot mode (daemon-scheduled task; no WS server, no TUI) ──
const runTaskIdx = process.argv.indexOf('--run-task')
if (runTaskIdx !== -1) {
  const taskFilePath = process.argv[runTaskIdx + 1]
  if (!taskFilePath) {
    console.error('[one-shot] --run-task requires a task file path')
    process.exit(1)
  }
  // One-shot exits before the interactive bootstrap below, so it needs its own
  // recorder init. Without this the daemon — the path that runs unattended and
  // should therefore produce most of the corpus — recorded nothing at all.
  if (process.env.LOCALCODE_TRAJECTORY_ENABLED !== 'false') {
    const { initTrajectoryRecorder } = await import('./training/trajectoryRecorder.js')
    initTrajectoryRecorder()
    console.log('[one-shot] Trajectory recorder initialized')
  }
  const { runOneShotTask } = await import('./daemon/oneShot.js')
  const exitCode = await runOneShotTask(taskFilePath, provider, config)
  // process.exit() skips beforeExit — stop llama-server explicitly
  const pm = (globalThis as any).__llamaProcessManager
  if (pm) { try { await pm.stop() } catch {} }
  process.exit(exitCode)
}

// ─── Export S5 training data (outcome-joined, reward-filtered -> JSONL) ──
const exportTrainingIdx = process.argv.indexOf('--export-training')
if (exportTrainingIdx !== -1) {
  const os = await import('os')
  const path = await import('path')
  const outPath = process.argv[exportTrainingIdx + 1]
    ?? path.join(cyncoHome(), 'training', 's5_training_data.jsonl')
  const journalPath = path.join(cyncoHome(), 'training', 's5-decisions.jsonl')
  const dbPath = path.join(cyncoHome(), 'governance', 'governance.db')
  const { loadOutcomesFromDb, exportViableExamples, exportSummaryLines } = await import('./s5/exportTrainingData.js')
  const { ruleVerdictsPath } = await import('./s5/ruleAuthority.js')
  const outcomeBySession = loadOutcomesFromDb(dbPath)
  // Phase 4: earned-only — the same rule-verdict file the loop's S5 authority reads.
  const result = exportViableExamples({ journalPath, outPath, outcomeBySession,
    verdictsPath: ruleVerdictsPath(cyncoHome()), seatsPath: path.join(cyncoHome(), 'retained', 'seats.json') })
  for (const line of exportSummaryLines(result, outPath)) console.log(line.replace(/^\[export\]/, '[export-training]'))
  process.exit(0)
}

// ─── VSM ablation harness (governed vs ungoverned A/B over real tasks) ──
const runAblationIdx = process.argv.indexOf('--run-ablation')
if (runAblationIdx !== -1) {
  const casesPath = process.argv[runAblationIdx + 1]
  if (!casesPath) {
    console.error('[ablation] --run-ablation requires a cases JSON file path')
    process.exit(1)
  }
  const { runAblation } = await import('./ablation.js')
  await runAblation(casesPath, config, provider)
  const pm = (globalThis as any).__llamaProcessManager
  if (pm) { try { await pm.stop() } catch {} }
  process.exit(0)
}

const port = parseInt(process.env.LOCALCODE_WS_PORT ?? '9160', 10)

if (!config.model) {
  console.error('[localcode] No model specified. Set LOCALCODE_MODEL or use a profile.')
  process.exit(1)
}

console.log(`[localcode] Model: ${config.model}`)
const providerUrl = config.provider === 'llama-cpp' ? `http://127.0.0.1:${config.port}` : config.baseUrl
console.log(`[localcode] Provider: ${config.provider} @ ${providerUrl}`)
console.log(`[localcode] Starting WS server on port ${port}...`)

// Auto-detect and install LSP servers
const lspMgr = new LSPManager(process.cwd())
let availableLSPs = lspMgr.detectAvailable()

if (availableLSPs.length === 0) {
  console.log('[cynco] No LSP servers found. For better code intelligence, install:')
  console.log('[cynco]   npm install -g typescript-language-server typescript')
  console.log('[cynco]   pip install python-lsp-server')
  console.log('[cynco] Continuing without LSP support.')
}

if (availableLSPs.length > 0) {
  console.log(`[localcode] LSP servers: ${availableLSPs.map(s => s.language).join(', ')}`)
} else {
  console.log('[localcode] LSP servers: none available (npm/pip not found?)')
}

// ─── S5 Decision Orchestrator ──────────────────────────────────

// L3: If LOCALCODE_S5_MODEL is set, use a LoRA-trained model for S5 decisions
const s5Impl = process.env.LOCALCODE_S5_MODEL
  ? new ModelS5({ model: process.env.LOCALCODE_S5_MODEL, baseUrl: config.baseUrl })
  : new RuleBasedS5()
const s5Orchestrator = new S5Orchestrator(s5Impl)
if (process.env.LOCALCODE_S5_MODEL) {
  console.log(`[cynco] S5 Decision Model: ${process.env.LOCALCODE_S5_MODEL}`)
}

// Initialize decision journal for v2 training data collection
const journal = initJournal()
console.log(`[training] Decision journal initialized: ${pathJoin(cyncoHome(), 'training')}`)

if (process.env.LOCALCODE_TRAJECTORY_ENABLED !== 'false') {
  const { initTrajectoryRecorder } = require('./training/trajectoryRecorder.js')
  initTrajectoryRecorder()
  console.log('[main] Trajectory recorder initialized')
}

// Garbage-collect stale session journals (>30d) once per process boot so
// ~/.cynco/sessions/ doesn't grow forever.
try {
  const { JSONLStore } = await import('./session/jsonlStore.js')
  const n = JSONLStore.gcOldSessions(30)
  if (n > 0) console.log(`[session] GC removed ${n} session file(s) older than 30d`)
} catch { /* non-fatal */ }

// V2 training pipeline threshold checks
try {
  const { GovernanceDB } = await import('./vsm/governanceDb.js')
  const os = require('os')
  const path = require('path')
  const dbPath = path.join(cyncoHome(), 'governance', 'governance.db')
  const db = new GovernanceDB(dbPath)
  const purged = db.purgeDegenerateSessions()
  if (purged > 0) console.log(`[govdb] purged ${purged} degenerate (zero-turn) session(s)`)
  const sessions = db.getRecentSessions(9999)
  const count = sessions.length
  if (count >= 200) {
    console.log(`[v2] ⚠ ${count} sessions reached — LoRA fine-tuning pipeline due (see docs/superpowers/specs/2026-05-01-v2-bridge-design.md)`)
  } else if (count >= 100) {
    console.log(`[v2] ⚠ ${count} sessions reached — training extraction pipeline due`)
  } else if (count >= 50) {
    console.log(`[v2] ⚠ ${count} sessions reached — decision journals ready to wire`)
  } else {
    console.log(`[v2] ${count} sessions — collecting data (next milestone: 50)`)
  }
  db.close()
} catch (e) {
  console.log(`[v2] Session count check skipped: ${e instanceof Error ? e.message : e}`)
}

// ─── Local capability tokens ──────────────────────────────────
//
// Minted once and reused, so a restarted engine does not lock out a TUI that is
// already running. The TUI reads the bridge secret from the same file, which is
// what keeps launching it a zero-argument operation.
const tokens = loadOrCreateTokens()
console.log(`[tokens] Local tokens at ${pathJoin(cyncoHome(), TOKEN_FILENAME)}`)
// The management secret is never handed to a page. Printing it here is the whole
// distribution mechanism: mutating engine or governance config should cost one
// deliberate paste, because flipping `ablation` or `contractEnforcement` off
// silently corrupts the measurements the research rests on.
console.log(`[tokens] Management token (paste to change config): ${tokens.tokenFor('management')}`)

// ─── WS Server + Conversation Loop ────────────────────────────

// F236: an engine in the phone engine's seat binds 9160 or nothing. When the
// port stays held it says so on a `[ws]` line and exits non-zero: the phone
// engine's task retries (restart on failure), dispatch reads the line, and no
// second engine sits on 9162 serving nobody while the seat is someone else's.
let wsServer: InstanceType<typeof LocalCodeWSServer>
try {
  wsServer = new LocalCodeWSServer({
    port,
    tokens,
    walk: !inPhoneEnginesSeatHere,
    onCommand: (cmd) => {
      console.log(`[localcode] WS command received: ${JSON.stringify(cmd).slice(0, 200)}`)
      handleCommand(cmd).catch(err => {
        console.error('[localcode] Command handler error:', err)
      })
    },
  })
} catch (e) {
  const { SeatTakenError } = await import('./bridge/server.js')
  if (!(e instanceof SeatTakenError)) throw e
  console.error(e.message)
  console.error('[localcode] not starting a second engine beside the one in the seat — exiting (F236)')
  process.exit(1)
}

// Initialize audit logger
import { AuditLogger } from './audit/auditLogger.js'
import { activity } from './power/activity.js'
import { wireHoldAwake } from './power/awake.js'

// Wakefulness (slice 3): a turn in progress (interactive or one-shot) keeps the
// PC awake; with nothing open, Windows' idle timer may sleep it. Process-wide,
// so it covers both the interactive loop below and the --run-task path above.
wireHoldAwake(activity, { log: (line) => console.log(line) })
const auditSessionId = `session-${Date.now()}`
AuditLogger.init(auditSessionId, process.cwd(), config.model)

// Audit-relevant event prefixes
const AUDIT_EVENT_PREFIXES = ['governance.', 'context.', 's2.', 's5.', 'algedonic.', 'workflow.']

// Dashboard server declared before loop — assigned after loop creation.
// The emit closure captures dashboardServer by reference, so broadcasts
// work once the server is initialised below.
let dashboardServer: DashboardServer | null = null
// Same late-binding shape, and for the same reason: the Brain consumer needs
// the dashboard server (its broadcast sink), which needs the loop. Declared
// here so the loop's getBrain dep can read it at call time — by then it is
// either the consumer or, on Ollama and on any run where Tier 3 never came up,
// still null.
let activationsConsumer: ActivationsConsumer | null = null

// RenderUI Image prompts painted on the operator's ComfyUI (engine/imagegen,
// F174), one job at a time beside the turn. Its `ui.image` events fan out to
// both sockets like every engine event, late-binding to dashboardServer the
// same way the loop's emit does. The config check runs here, once; the server
// probe runs in the background and only logs (a picture nobody asked for is
// not worth an alert — a failing server reaches the card through the job).
// The image box's GPU is shared by its vision model and ComfyUI (F194): a transform first asks Ollama to drop the look's model.
const visionForImages = makeLookClient(process.env)
const unloadVisionBeforeTransform = visionForImages ? async () => { const r = await visionForImages.unload(); console.log(`[imagegen] vision model ${r.ok ? 'unloaded from the image box before the transform' : `not unloaded: ${r.reason}`}`) } : undefined
// A redo asks the vision model what the original photo shows of the thing that came out wrong (F196), before that model is unloaded.
const askVisionAboutPhoto = visionForImages ? (photo: Uint8Array, name: string, question: string) => visionForImages.ask(photo, imageMime(name), question) : undefined
const imageService = new ImageService({ emit: (e) => { wsServer.emit(e); dashboardServer?.broadcast(e) }, ...(unloadVisionBeforeTransform ? { beforeTransform: unloadVisionBeforeTransform } : {}), ...(askVisionAboutPhoto ? { askAboutPhoto: askVisionAboutPhoto } : {}) })
void imageService.probe()
// Nothing stays loaded that is not being used (F211): a model left on the image box by something this engine cannot see goes when ComfyUI's queue is empty.
void imageService.freeAtStart()
// MakeModel with a picture (engine/print3d/fromPicture.ts): the shape is made on the image box, in the picture queue's turn.
setShapeMaker((ask) => imageService.makeMesh(ask))
// MakePictures (picture batches, docs/decisions/2026-12-18-picture-batches.md): batches on the same queue, behind the chats' pictures.
setPictureBatcher(imageService)

// Tell the phone when the engine waits (engine/daemon/waitPush.ts): an approval or a question still open
// after a short grace, with no dashboard socket and no TUI connected, is one ntfy notification. Off unless
// CYNCO_NTFY_URL is set. A failed push is dropped, never queued: "waiting now" must not arrive an hour late.
// Declared before the loop because the loop's emit reads it; `loop` is only read when a check fires.
const waitNtfyOptions = ntfyOptionsFromEnv(process.env)
const waitNtfy = waitNtfyOptions ? new NtfyChannel(waitNtfyOptions) : null
const waitPush = waitNtfy ? new WaitPush({
  publish: (notice) => waitNtfy.publish(notice, { queueOnFailure: false }),
  pending: () => loop.pendingDecisions(),
  clientCount: () => (dashboardServer?.clientCount ?? 0) + (wsServer.connected ? 1 : 0),
  openAt: () => dashboardServer?.phoneOrigin ?? null,
}) : null
console.log(`[wait-push] ${waitPush ? 'on: the phone is told when an approval or a question waits with nobody connected, or unanswered for a minute' : 'off (CYNCO_NTFY_URL is not set)'}`)

const loop = new ConversationLoop({
  config,
  provider,
  emit: (event) => {
    const line = emitLogLine(event.type)
    if (line) console.log(line)
    wsServer.emit(event)
    dashboardServer?.broadcast(event)
    waitPush?.onEvent(event)

    // Tee audit-relevant events to the audit log
    const evType = (event as any).type ?? ''
    if (AUDIT_EVENT_PREFIXES.some(p => evType.startsWith(p))) {
      AuditLogger.log('events', { type: evType, data: event })
    }
    // Track tool calls for session-outcomes
    if (evType === 'tool.start') {
      AuditLogger.trackToolCall((event as any).toolName ?? 'unknown')
    }
    // Track context utilization high-water mark
    if (evType === 'context.status') {
      AuditLogger.trackContextUtilization((event as any).utilization ?? 0)
    }
  },
  s5: s5Orchestrator,
  // Late-binding closure: dashboardServer is assigned after loop construction
  dashboardBroadcast: (msg) => dashboardServer?.broadcast(msg as any),
  // Brain telemetry on the governance.status frame. Data only (Phase 2 ruling
  // 1): the ledger validates it before anything reads it.
  getBrain: () => activationsConsumer ? {
    tier: activationsConsumer.tier(),
    layerConvergence: activationsConsumer.convergence(),
    reset: () => activationsConsumer?.resetConvergence(),
  } : null,
  images: imageService,
})
// A picture batch's end is told to the chat that asked, which reviews it (docs/decisions/2026-12-18-picture-batches.md).
imageService.setBatchEndListener((e) => { loop.startBatchReview(e) })
// F242: the in-run tripwire aborts the turn that is running when a protected folder is lost.
abortActiveTurn = (why) => loop.abort(why)

// Projects mode deps: the embedding client, model name and emit sink every
// /api/projects route (Task 8) and the `project.open` command below share.
// `emitEvent` fans the ingest event out to both sockets the same way every
// other engine event does.
const projectsDeps = makeProjectsDeps({
  home: projectsHome(),
  embedBaseUrl: embedBaseUrlFor(config),
  emitEvent: (e) => { loop.noteProjectIngest(e); wsServer.emit(e as any); dashboardServer?.broadcast(e as any) },
  contextLength,
  // The 3D view's part switch (engine/print3d/partsApi.ts): refused while a turn runs in that chat, and told to its next turn.
  turnBusy: (slug) => loop.isProcessing && loop.currentProject()?.slug === slug,
  noteChange: (slug, line) => loop.noteOwnerChange(slug, line),
  // The 3D view's Apply (engine/print3d/editsApi.ts): only into the chat the engine holds, as its next turn.
  heldChat: (slug) => { const b = loop.currentProject(); return b && b.slug === slug ? b.chatFile : null },
  startEdits: (slug, chat, text) => (loop.currentProject()?.slug === slug ? loop.startOwnerEdit(chat, text) : null),
})

// The llama.cpp process manager, when this engine runs one. Held here because the global bootstrap leaves it in is
// removed a few lines down: until 2026-12-08 the two readers of its chat-template warning (the session.ready at
// start and the one after /model) asked that global after it was gone, so the warning never reached a client (F294).
const llamaPm: { templateWarning: string | null; modelState?: () => import('./llama/processManager.js').ModelState } | null = (globalThis as any).__llamaProcessManager ?? null

// Wire llama-server eval tok/s → governance for accurate dashboard display
if ((globalThis as any).__llamaProcessManager) {
  const pm = (globalThis as any).__llamaProcessManager
  pm.onEvalTokPerSec = (tps: number) => {
    loop.getGovernance()?.noteServerTaskSpeed(tps) // the shown speed only: the loop feeds the latency trend (F301)
  }
  // F140/F143: a refused or unrecoverable llama-server must be visible where the
  // operator looks — the dashboard feed and the TUI — not only in a log nobody
  // tails. Reuses governance.alert (protocol.ts) rather than adding an event type.
  // Lazy path (wakefulness): "GPU busy with <trigger>" reaches the dashboard
  // as an info alert, the same channel as a fault, so the phone sees why the
  // model is not answering yet.
  pm.onWaiting = (reason: string) => {
    const event = { type: 'governance.alert' as const, severity: 'info' as const, source: 'llama-cpp', message: reason }
    dashboardServer?.broadcast(event as any)
  }
  pm.onFault = (reason: string) => {
    const event = { type: 'governance.alert' as const, severity: 'critical' as const, source: 'llama-cpp', message: reason }
    dashboardServer?.broadcast(event as any)
    try { wsServer.emit(event as any) } catch (e) {
      console.log(`[llama-cpp] fault not relayed to the TUI bridge (${e instanceof Error ? e.message : String(e)}); dashboard + log carry it`)
    }
  }
  // An approved candidate the server now holds, checked, becomes resident (engine/learning/route.ts); nothing else does.
  pm.onAdaptersVerified = (v: VerifiedAdapters) => {
    try {
      // With learning off, nothing is read or written (`adoptOnCheck`).
      const r = adoptOnCheck(cyncoHome(), v, { now: Date.now() })
      if (r && (r.resident.length || r.skipped.length || r.mismatched.length)) console.log(`[learning] resident on ${v.generation}: ${r.resident.join(', ') || 'none'}${r.skipped.length ? `; still waiting: ${r.skipped.map(s => `${s.key} (${s.why})`).join(', ')}` : ''}${r.mismatched.length ? `; SET BACK TO WAITING, the server holds another file under the key: ${r.mismatched.join(', ')}` : ''}`)
    } catch (e) {
      console.error(`[learning] the candidates could not be matched to the server's adapters: ${e instanceof Error ? e.message : e}`)
    }
  }
  pm.replayAdaptersVerified?.()
  delete (globalThis as any).__llamaProcessManager
}

// ─── Dashboard Server (Governance UI) ─────────────────────────
// `activationsConsumer` is declared above the loop so both the dashboard's
// setBrainLayer dep and the loop's getBrain dep late-bind to the consumer
// created below (Brain Tier 3).
let jlensSidecar: JlensSidecarHandle | null = null
try {
  dashboardServer = new DashboardServer({
    // `wsServer.port`, not `port`. `port` is the raw value parsed from
    // LOCALCODE_WS_PORT; the bridge falls back to +1 then +2 when its first
    // choice is taken, which after a restart is the ordinary case (TIME_WAIT).
    // So `port + 1` was the bridge's own second choice: whenever the fallback
    // fired, the dashboard collided with the bridge this same process had just
    // bound, threw EADDRINUSE, and the catch below turned that into one warn
    // line. The user got no dashboard and no clear reason why.
    port: wsServer.port + 1,
    tokens,
    deps: {
      getGovernanceReport: () => loop.getGovernanceReport(),
      getPredictionStats: () => loop.getGovernance().getPredictionTracker().getStatistics(),
      getGovernance: () => loop.getGovernance(),
      getToolScorer: () => loop.getExecutor()?.getToolScorer?.(),
      getS4Reflector: () => loop.getGovernance().getReflector(),
      // F57: the one fact a harness outside this process cannot infer.
      getRunState: () => ({ processing: loop.isProcessing, toolCalls: loop.toolCallCount }),
      // A chat that shows nothing while the model is waited for can say so, and for how long (D4f).
      getModelSilence: () => modelSilence(),
      // Wave 15 (NOW.md:57): the integrity latch on the Missions tab, the desk's and the phone's; no path in it.
      getIntegrity: () => deskIntegrity(),
      // Wakefulness slice 4: the phone's Away tab — what the missions did (runs.jsonl tails).
      getAwayRuns: () => {
        const { collectAwayRuns } = require('./daemon/awayFeed.js')
        const { missionsDir } = require('./paths.js')
        return collectAwayRuns(missionsDir())
      },
      missions: {
        missionsDir: missionsDir(),
        controlPath: process.env.CYNCO_CONTROL_FILE ?? defaultControlPath(cyncoHome()),
      },
      // The owner's local-LLM apps on the Missions tab (engine/apps, dashboard/appsApi.ts).
      apps: liveAppsDeps(config.port ?? 8081),
      // What CynCo itself has to tell the owner (engine/notices.ts): the daemon's build check writes there.
      notices: { home: cyncoHome() },
      // The terminal windows on this PC and CynCo's services, for the Windows tab (dashboard/windowsApi.ts, F350).
      // No button is taken while an unattended run is under way (this engine's own, or any contained work on this PC):
      // such a run reaches the dashboard like any program here, and could stop a service or close a window through it.
      windows: liveWindowsDeps({
        apps: () => {
          const { loadRegistry } = require('./apps/registry.js')
          const registry = loadRegistry()
          return [...registry.apps, ...registry.ollamaApps].map((a: { name: string; root: string }) => ({ name: a.name, root: a.root }))
        },
        controlRefusal: () => {
          const held = controlsHeldBy()
          return held ? `Windows and services are not changed from the dashboard now: ${held}. At a terminal, scripts\\cynco-services.ps1 and scripts\\cynco-windows.ps1 still do.` : null
        },
        // Only the phone engine is the service the services script calls "engine"; any other engine leaves itself out of that reading.
        excludeSelf: !isPhoneEngineHere,
      }),
      // No control while an unattended run is under way: such a run reaches the dashboard like any program on this PC.
      learning: { home: cyncoHome(), heldBy: () => controlsHeldBy() },
      getSessionInfo: () => {
        let modelName = config.model || ''
        // For llama-cpp provider, show the actual GGUF file + spec type
        if (config.provider === 'llama-cpp' && config.modelPath) {
          const basename = config.modelPath.split(/[/\\]/).pop() || config.modelPath
          const spec = process.env.LOCALCODE_SPEC_TYPE ? ` +${process.env.LOCALCODE_SPEC_TYPE}` : ''
          modelName = `${basename}${spec}`
        }
        // Wakefulness: what the phone page and the widget show about the GPU.
        const pm = (provider as any)?.processManager
        let busy: { triggerId: string; task: string; remainingMs: number } | null = null
        try {
          const { readGpuBusy, estimateRemainingMs } = require('./daemon/gpuBusyFile.js')
          const b = readGpuBusy()
          if (b) busy = { triggerId: b.triggerId, task: b.task, remainingMs: estimateRemainingMs(b) }
        } catch (e) {
          console.log(`[dashboard] gpu-busy.json unreadable: ${e instanceof Error ? e.message : String(e)}`)
        }
        return {
          model: modelName, contextLength: config.contextLength || 32768, tier: config.tier || 'auto', projectPath: loop.getExecutor()?.['cwd'] ?? process.cwd(),
          // The profile this engine serves (the model list's serving mark); null when it runs on no profile's name.
          profile: booted.models ? booted.models.serving().profile : (process.env.LOCALCODE_PROFILE || null),
          modelState: pm?.modelState ? pm.modelState() : null,
          busy,
          // What this engine has open right now (a turn, a model request, the picture queue): the box
          // reporter reads it to tell a model in use from one that is only loaded (engine/power/reporter).
          activity: activity.snapshot(),
          brain: brainEnabled(),
          lens: lensEnabled(),
        }
      },
      applyEngineConfig: (patches) => {
        const { handleConfigUpdate } = require('./bridge/configHandlers.js')
        // The budget may not be raised past the context the model server has (configHandlers.ts, ConfigLimits).
        return handleConfigUpdate(config, patches, { servedContext: booted.models?.servedContext() })
      },
      setToolRouting: (enabled) => {
        const { setRoutingEnabled } = require('./tools/toolRouter.js')
        setRoutingEnabled(enabled)
      },
      // The EFFECTIVE routing state, the same answer the loop acts on (conversationLoop's
      // shouldUseRouting call, which passes the configured window with the same 32768 fallback),
      // so the dashboard's switch shows what the engine does, not an override that may be unset (F270).
      getToolRouting: () => {
        const { shouldUseRouting } = require('./tools/toolRouter.js')
        return shouldUseRouting(config.contextLength ?? 32768)
      },
      onCommand: (command: any) => {
        console.log(`[dashboard] Chat command: ${JSON.stringify(command).slice(0, 100)}`)
        handleCommand(command).catch(err => {
          console.error('[dashboard] Command handler error:', err)
        })
      },
      setBrainLayer: (layer: number) => {
        if (activationsConsumer) activationsConsumer.layer = layer
      },
      // The model list and the switch (F292): GET /api/models and POST /api/models/switch at the read scope, the
      // switch for a client on this PC only. Absent under a provider whose server is not CynCo's.
      ...(booted.models ? {
        models: {
          view: () => ({ serving: booted.models!.serving(), servedContext: booted.models!.servedContext(), rows: booted.models!.rows(), unprofiled: booted.models!.unprofiled() }),
          switchTo: (profile: string) => switchModel(profile),
          // An app asks for the model (F332): POST /api/models/load, with the apps' key, from this PC.
          load: () => booted.models!.load(),
          // An app asks for one answer with a chosen LoRA adapter (docs/decisions/2026-12-20-per-request-lora.md).
          adapters: booted.models!.adapters,
        },
        appsModelKey: () => heldAppsKey(),
      } : {}),
      projects: projectsDeps,
      currentProject: () => {
        const b = loop.currentProject()
        return b ? { slug: b.slug, chat: b.chatFile, title: b.chatTitle } : null
      },
      // /api/session: a reloaded page seeds Turns and the context gauge from
      // these instead of waiting for the next event (projects-fix-1 D).
      getSessionCounters: () => ({ turns: countUserTurns(loop.getMessages()), contextUsed: loop.contextUsed }),
      // /api/session `pending`: the approval cards and AskUser questions still
      // open, so a page that connects mid-turn (a phone after its screen locked)
      // can draw what it never saw — the frames are broadcast once, never replayed.
      getPendingDecisions: () => loop.pendingDecisions(),
    },
  })
  const dashboardHost = dashboardServer.getHostname()
  const dashboardDisplayHost = (dashboardHost === '0.0.0.0') ? 'localhost' : dashboardHost
  // The bound port, asked of the server, not the number we asked it for. A URL
  // computed from the request is a guess printed as a fact.
  console.log(`[dashboard] Governance dashboard on http://${dashboardDisplayHost}:${dashboardServer.getPort()}`)
  // Phone access (docs/decisions/2026-10-22-phone-access.md): every extra
  // listener on its own line, and the single-use code a new phone types.
  const extras = dashboardServer.listeners().filter(l => !l.primary)
  for (const l of extras) {
    console.log(`[dashboard] phone listener http://${l.host}:${l.port} — ${l.bound ? 'bound' : 'NOT bound yet; retrying every 15 s (is Tailscale up?)'}`)
  }
  // Any listener a phone can reach — an extra, a primary that is not loopback, or the HTTPS proxy's.
  if (extras.length > 0 || !isLoopbackAddress(dashboardServer.getHostname()) || dashboardServer.proxyListener() !== null) {
    console.log(`[dashboard] pairing code for a new phone: ${dashboardServer.pairingCode()} (single-use; the next one is printed when this one is used, or under Config → Phone access)`)
  }
} catch (e) {
  // Not console.warn. The dashboard is the only window onto governance, and a
  // warn among a hundred startup lines reads as noise — the failure mode this
  // replaces was a user hunting for a dashboard that was never running.
  console.error('[dashboard] FAILED TO START — no governance dashboard this session.')
  console.error(`[dashboard] Wanted port ${wsServer.port + 1}. Cause:`, e)
  console.error('[dashboard] Set LOCALCODE_WS_PORT to a free port and restart to get it back.')
}

// ─── Brain Activations Consumer (Tier 3 — default-on, degrades silently) ─────
// Only wired when provider is llama-cpp (Ollama has no activation tap).
// (declared above the dashboard server for the setBrainLayer late-binding)
if (!brainEnabled()) console.log('[brain] off for this engine (LOCALCODE_BRAIN=off): no jlens sidecar, no activations consumer')
if (config.provider === 'llama-cpp' && dashboardServer && brainEnabled()) {
  // The lens half of the J-Space viewer. Managed here so the workspace works
  // without the four-step README ritual nobody performed; the consumer below
  // re-probes, so the tier upgrades on its own once the artifacts load.
  jlensSidecar = startJlensSidecar({ log: console.log })
  // The layer set has three independent sources: this consumer, the tap's
  // LLAMA_ACTIVATIONS_LAYERS (defaulted in bootstrapProvider for the brain
  // build, but operator-set per README step 4), and the sidecar's JLENS_LAYERS.
  // A position is only scored when every probed layer arrived, so a consumer
  // probing a layer the tap never emits would leave layerConvergence null for
  // the whole session. Take the tap's list as the truth — it is the one that
  // decides what actually arrives — and fall back to the default when it is
  // unset or unparseable.
  const tapLayers = (process.env.LLAMA_ACTIVATIONS_LAYERS ?? '')
    .split(',').map(s => Number(s.trim())).filter(n => Number.isInteger(n) && n >= 0)
  if (process.env.LLAMA_ACTIVATIONS_LAYERS && tapLayers.length < 2) {
    console.log(`[brain] LLAMA_ACTIVATIONS_LAYERS="${process.env.LLAMA_ACTIVATIONS_LAYERS}" parsed to ${tapLayers.length} layer(s) — falling back to ${DEFAULT_LAYERS.join(',')}`)
  }
  activationsConsumer = new ActivationsConsumer({
    activationsUrl: `${providerUrl}/activations`,
    headers: () => provider.serverHeaders?.() ?? {},
    jlens: new JlensClient(),
    broadcast: (msg) => dashboardServer?.broadcast(msg as any),
    layer: Number(process.env.LOCALCODE_BRAIN_LAYER ?? 40),
    // Convergence needs at least a deepest layer and one shallower one, so a
    // one-layer tap list is not a layer set — it is a misconfiguration.
    layers: tapLayers.length >= 2 ? tapLayers : DEFAULT_LAYERS,
    // We spawn llama-server with our env: no LLAMA_ACTIVATIONS_LAYERS means
    // the tap can never produce entries even though the route answers 200.
    tapConfigured: !!process.env.LLAMA_ACTIVATIONS_LAYERS,
  })
  void activationsConsumer.start()   // auto-detects tier; default-on, no flag (D5)
}

// Write session outcome on clean shutdown
async function cleanShutdown(signal: string) {
  // Close any task still open. finalizeTrajectory runs from handleUserMessage's
  // finally, which never runs when the process is killed mid-task, so a restart
  // during live work left the trajectory on disk unlabeled — and unlabeled means
  // invisible to the dataset builder. First, because a later failure here must
  // not cost the corpus row.
  try {
    await loop.finalizeOpenTask()
  } catch (e) {
    console.error(`[shutdown] trajectory finalize failed: ${e instanceof Error ? e.message : String(e)}`)
  }
  // Record governance session outcome
  try {
    const govReport = loop.getGovernance?.()?.getReport?.()
    if (govReport && loop.getGovernance?.()?.recordSessionOutcome) {
      const outcome = govReport.stuckTurns >= 5 ? 'non-viable' as const
        : govReport.toolSuccessRate < 0.5 ? 'marginal' as const
        : 'viable' as const
      loop.getGovernance().recordSessionOutcome(outcome, 'default', 0, loop.modifiedFileCount?.() ?? 0)
      const flushed = loop.getGovernance().flushPredictions?.()
      if (flushed) console.log(`[vsm] flushed ${flushed} completed prediction(s)`)
    }
  } catch (e) {
    console.error(`[shutdown] governance outcome/flush failed: ${e instanceof Error ? e.message : String(e)}`)
  }
  // No auto-backfill on shutdown. It called RewardLabeler.backfillAll(), which
  // guessed every component it could not see and manufactured all 147 saturated
  // 1.0 labels; tasks are now labeled live from observations as each one ends.
  // Export the dataset explicitly with `runTraining.ts --stage dataset`.
  AuditLogger.writeSessionOutcome(signal)
  try {
    const { closeAllIndexers } = await import('./index/indexer.js')
    const n = closeAllIndexers()
    if (n > 0) console.log(`[index] closed ${n} open project index store(s)`)
  } catch (e) {
    console.log(`[index] closeAllIndexers skipped at shutdown: ${e instanceof Error ? e.message : String(e)}`)
  }
  // The engine's browser window, if a search or a page read started one (engine/research/browser/webBrowser.ts).
  try {
    const { stopWebBrowser } = await import('./research/browser/webBrowser.js')
    await stopWebBrowser()
  } catch (e) {
    console.log(`[web-browser] stop skipped at shutdown: ${e instanceof Error ? e.message : String(e)}`)
  }
  // After the outcome and the predictions above are written: every governance database connection is
  // checkpointed and closed (F288).
  try {
    const { closeAllGovernanceDbs } = await import('./vsm/governanceDb.js')
    const n = closeAllGovernanceDbs()
    if (n > 0) console.log(`[vsm] closed ${n} open governance database connection(s)`)
  } catch (e) {
    console.log(`[vsm] closeAllGovernanceDbs skipped at shutdown: ${e instanceof Error ? e.message : String(e)}`)
  }
  // Pictures in flight: interrupted on ComfyUI by prompt id and recorded
  // failed, so a re-render re-queues them. Bounded to 3 s inside.
  try {
    await imageService.shutdown()
  } catch (e) {
    console.log(`[imagegen] shutdown failed: ${e instanceof Error ? e.message : String(e)}`)
  }
  activationsConsumer?.stop()
  jlensSidecar?.stop()
  if (config.provider === 'llama-cpp' && provider && 'processManager' in provider) {
    const pm = (provider as any).processManager
    if (pm?.stop) await pm.stop()
    // An app whose model server this engine stopped gets it back (engine/apps): started outside our job, it outlives us.
    try {
      const { giveGpuBack } = await import('./apps/gpu.js')
      await giveGpuBack((m) => console.log(`[apps] ${m}`))
    } catch (e) {
      console.log(`[apps] giving the GPU back at shutdown failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  // Give the GPU back to the phone engine (after our llama-server is gone, so its lazy load finds a free port).
  if (siblingRelease) await siblingRelease()
  process.exit(0)
}
process.on('SIGTERM', () => cleanShutdown('SIGTERM'))
process.on('SIGINT', () => cleanShutdown('SIGINT'))

let vibeController: VibeController | null = null

function getOrCreateVibeController(): VibeController {
  if (!vibeController) {
    vibeController = new VibeController({
      emit: (event) => {
        console.log(`[vibe] Emitting: ${(event as any).type}`)
        wsServer.emit(event as any)
        dashboardServer?.broadcast(event as any)
      },
      sideQuery: async (prompt: string) => loop.runSideQuery(prompt, { maxTokens: 300 }),
      loop,
      timeoutMs: config.timeout,
    })
  }
  return vibeController
}

// ─── Model switch (model-choice design, slice M3; F292) ────────

/** `session.ready` again, for a client whose label follows it: the model and the budget that serve now. */
function emitSessionReadyAgain(): void {
  wsServer.emit({
    type: 'session.ready',
    model: config.model!,
    contextLength: config.contextLength ?? contextLength,
    provider: config.provider,
    // A swap onto a template without tool support is visible in the TUI too (P1.8).
    ...(llamaPm?.templateWarning ? { warnings: [`Chat template validation failed: ${llamaPm.templateWarning}`] } : {}),
  })
}

/**
 * What a switch answered, said where a person looks: one `[System]` line and a fresh `session.ready` in the
 * terminal app (its label follows the model that serves), one `model:` line in the dashboard's chat on the desk
 * and the phone (the notice channel the lazy load already uses), and, when the model changed, `model.serving`
 * for every open page's header and list.
 */
function announceModelSwitch(outcome: ModelSwitchOutcome): void {
  wsServer.emit({ type: 'stream.token', text: `[System] ${outcome.message}\n` })
  emitSessionReadyAgain()
  // A refusal that lands in the middle of a turn must not end that turn's message in the terminal app.
  if (!loop.isProcessing) wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
  dashboardServer?.broadcast({ type: 'governance.alert', severity: 'info', source: 'llama-cpp', message: outcome.message } as any)
  if (outcome.ok && outcome.kind !== 'same') {
    const event = {
      type: 'model.serving' as const, profile: outcome.serving.profile, model: outcome.serving.model,
      contextLength: outcome.serving.contextLength ?? contextLength, state: outcome.kind === 'switched' ? 'switched' as const : 'next-load' as const,
    }
    wsServer.emit(event)
    dashboardServer?.broadcast(event)
  }
}

/**
 * A model switch asked by a person: `/model <name>`, `profile.activate` and the dashboard's model list all come
 * here, and here is the only place a running engine comes to serve another model. The rules and the words are
 * `engine/llama/modelSwitch.ts`; this hands over the conversation's size and makes what holds a copy follow.
 */
async function switchModel(profile: string): Promise<ModelSwitchOutcome> {
  const outcome: ModelSwitchOutcome = booted.models
    ? await booted.models.switchTo(profile, { contextUsed: loop.contextUsed })
    : {
        kind: 'refused', ok: false,
        serving: { profile: process.env.LOCALCODE_PROFILE || null, model: config.model ?? 'unknown', contextLength: config.contextLength ?? null },
        message: `Not switched to ${profile}: this engine runs on the provider "${config.provider}", whose model server is not CynCo's to restart; a profile is read when the engine starts.${config.provider === 'ollama' ? ' Under Ollama, /model <name> names the model of the next request.' : ''}`,
      }
  // The project routes hold the budget as a number of their own.
  if (outcome.ok) projectsDeps.contextLength = config.contextLength ?? contextLength
  announceModelSwitch(outcome)
  return outcome
}

// ─── Command Handler ───────────────────────────────────────────

async function handleCommand(command: TUICommand): Promise<void> {
  switch (command.type) {
    case 'user.message':
      console.log(`[localcode] User message: "${command.text.slice(0, 80)}"`)
      // If cwd is specified, switch the executor's working directory
      if (command.cwd) {
        const { existsSync } = require('fs')
        if (existsSync(command.cwd)) {
          if (loop.acceptClientCwd(command.cwd)) console.log(`[localcode] Switched cwd to: ${command.cwd}`)
        } else {
          console.log(`[localcode] Ignoring invalid cwd: ${command.cwd}`)
        }
      }
      await loop.handleUserMessage(command.text, {
        contract: command.contract,
        readOnlyPaths: command.readOnlyPaths,
        unattended: command.unattended,
        invariants: command.invariants,
      })
      break

    case 'project.open': {
      if (command.slug === null) { await loop.startProjectSession(null); break }
      const opened = await openBinding({ home: projectsDeps.home, slug: command.slug, chat: command.chat ?? null, embed: projectsDeps.embed, embedModel: projectsDeps.embedModel, contextLength: config.contextLength ?? contextLength, emit: projectsDeps.emit, looks: projectsDeps.looks })
      if (!opened.ok) { wsServer.emit({ type: 'session.error', error: `project.open refused: ${opened.reason}` }); dashboardServer?.broadcast({ type: 'session.error', error: `project.open refused: ${opened.reason}` }); break }
      await loop.startProjectSession(opened.binding, opened.messages)
      break
    }

    case 'abort':
      loop.abort()
      break

    case 'approval.response':
      loop.handleApprovalResponse(command.requestId, command.approved)
      break

    case 'ask.answer':
      loop.handleAskAnswer(command.requestId, command.answer)
      break

    // A click on a RenderUI surface (engine/genui): one user turn, now or
    // queued behind the turn in flight.
    case 'ui.action':
      loop.handleUiAction(command)
      break

    case 'command': {
      const cmd = command.command
      const args = command.args ?? ''
      console.log(`[localcode] Slash command: ${cmd} ${args}`)

      switch (cmd) {
        case '/quit':
        case '/exit':
          // F131: a bare process.exit here left llama-server and the jlens
          // sidecar alive — the C4 wave-3 engine sat "finished-but-undead" for
          // 7.3 hours after its landed ledger row. cleanShutdown stops the
          // provider process manager, sidecars and flushes governance, then
          // exits itself.
          await wsServer.close()
          await cleanShutdown('/quit')
          break

        case '/model':
          if (args && booted.models) {
            // llama.cpp: a real switch or a refusal by name, never a relabel (F292). The name is a profile's, or
            // the name of the model exactly one profile runs.
            const target = resolveSwitchTarget(args, booted.models.rows())
            if ('refusal' in target) announceModelSwitch({ kind: 'refused', ok: false, message: `Not switched: ${target.refusal}. ${config.model} still serves.`, serving: booted.models.serving() })
            else await switchModel(target.profile)
          } else if (args) {
            // Another provider: the name is the model of the next request, as it always was there.
            const refused = loop.updateModel(args)
            if (refused) wsServer.emit({ type: 'stream.token', text: `[System] ${refused}\n` })
            emitSessionReadyAgain()
            if (refused) wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          }
          break

        case '/approve-all':
          loop.setApproveAll(true)
          wsServer.emit({ type: 'stream.token', text: '[System] Auto-approve enabled for all tools.\n' })
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break

        case '/reset':
          loop.resetGovernance()
          wsServer.emit({ type: 'stream.token', text: '[System] Governance reset — kill switch cleared, stuck counter reset. You can continue working.\n' })
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break

        case '/context':
          wsServer.emit({ type: 'stream.token', text: '[System] Context status: feature coming in Phase 2.\n' })
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break

        case '/compact': {
          // Wave 15 (NOW.md:249): the loop's one compaction path (runCompaction), not a message asking the
          // model for a summary, which compacted nothing. Wave 15b (check P1-C1): through the loop's public
          // compactOnRequest, never its private members, which refuses while a turn runs and holds the loop's busy state
          // for the whole compaction, so a message sent meanwhile meets the busy guard instead of being thrown
          // away by the compaction.
          const answer = await loop.compactOnRequest('/compact')
          wsServer.emit({ type: 'stream.token', text: answer.refused !== null
            ? `[System] Nothing was compacted: ${answer.refused}.\n`
            : answer.compacted
              ? `[System] Compacted: about ${answer.tokensBefore} -> ${answer.tokensAfter} tokens, ${answer.messagesBefore} -> ${answer.messagesAfter} messages.\n`
              : `[System] Nothing was compacted (${answer.messagesBefore} messages: too few to compact, or the summary could not be made; the engine log says which).\n` })
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break
        }

        case '/tools': {
          const { ALL_TOOLS } = await import('./tools/registry.js')
          const toolInfo = ALL_TOOLS
            .map(t => `  ${t.tier === 'auto' ? '✓' : '⚠'} ${t.name} — ${t.description.slice(0, 60)}`)
            .join('\n')
          wsServer.emit({ type: 'stream.token', text: `Available tools:\n${toolInfo}\n\n✓ = auto-approve, ⚠ = requires approval\n` })
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break
        }

        case '/spend': {
          const db = loop.getGovernance?.()?.getGovernanceDb?.()
          if (!db) {
            wsServer.emit({ type: 'stream.token', text: '[System] No governance database — nothing was recorded to spend against.\n' })
          } else {
            const { formatSpend } = await import('./vsm/spendReport.js')
            wsServer.emit({ type: 'stream.token', text: formatSpend(db.getSessionSpend(loop.getSessionId())) })
          }
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break
        }

        case '/read':
          if (args) await loop.handleUserMessage(`Read the file at ${args} and show me its contents.`)
          break

        case '/search':
          if (args) await loop.handleUserMessage(`Search the codebase for: ${args}`)
          break

        case '/git':
          await loop.handleUserMessage('Show me the current git status and recent changes.')
          break

        case '/commit':
          await loop.handleUserMessage('Help me create a commit. Show the staged changes and suggest a commit message.')
          break

        case '/diff':
          await loop.handleUserMessage('Show me the current git diff of all modified files.')
          break

        case '/undo': {
          const result = await loop.undoLastBatch()
          wsServer.emit({ type: 'stream.token', text: `[System] ${result.message}\n` })
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break
        }

        case '/tdd':
        case '/debug':
        case '/review':
        case '/plan':
        case '/brainstorm':
        case '/critique':
        case '/research': {
          // Slash commands are aliases for the same-named workflow skills: strip
          // the leading '/' and resolve through the skill adapter so `/tdd` and
          // run_skill("tdd") drive the identical WorkflowDefinition.
          const { getWorkflowForSkill } = await import('./skills/workflowSkill.js')
          const wf = getWorkflowForSkill(cmd.slice(1))
          if (wf) {
            loop.startWorkflow(wf)
            wsServer.emit({ type: 'stream.token', text: `[System] Started workflow: ${wf.displayName}\nPhase: ${wf.initialPhase}\n\n${wf.phases[wf.initialPhase].instruction}\n` })
            wsServer.emit({ type: 'workflow.status', active: true, workflow: wf.name, phase: wf.initialPhase, displayName: wf.displayName })
            dashboardServer?.broadcast({ type: 'workflow.status', active: true, workflow: wf.name, phase: wf.initialPhase, displayName: wf.displayName })
            wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
            // If the command carried a task (e.g. `/tdd <task text>` from the
            // dashboard's workflow selector), enqueue it as the opening user
            // message so the turn actually starts. Without this the workflow
            // starts but no user.message is ever sent, and the engine idles in
            // the initial read-only phase while the UI looks frozen.
            const task = args.trim()
            if (task) {
              await loop.handleUserMessage(task)
            }
          }
          break
        }

        case '/skill': {
          const { loadSkills, resolveWorkspaceSkillDir } = await import('./skills/loader.js')
          const { setLoadedSkills, getSkillIndex } = await import('./skills/store.js')
          const { ALL_TOOLS } = await import('./tools/registry.js')
          const knownTools = new Set(ALL_TOOLS.map(t => t.name))
          const refresh = async () => {
            const { skills } = await loadSkills({ knownTools })
            setLoadedSkills(skills)
          }
          const parts = args.trim().split(/\s+/).filter(Boolean)
          const sub = parts[0] ?? 'list'
          const actionFor = (s: string): 'new' | 'install' | 'remove' =>
            s === 'new' || s === 'remove' ? s : 'install'
          try {
            if (sub === 'list') {
              await refresh()
              const skills = getSkillIndex()
              wsServer.emit({ type: 'skill.list', skills })
              const text = skills.length
                ? skills.map(s => `- ${s.name} (${s.source}): ${s.description}`).join('\n')
                : 'No skills installed.'
              wsServer.emit({ type: 'stream.token', text: `Skills:\n${text}\n` })
            } else if (sub === 'new') {
              const { scaffoldSkill } = await import('./skills/scaffold.js')
              const name = parts[1]
              if (!name) throw new Error('usage: /skill new <name>')
              const res = scaffoldSkill(name)
              await refresh()
              wsServer.emit({ type: 'skill.status', action: 'new', ok: true, message: `Created ${res.bodyPath}` })
              wsServer.emit({ type: 'skill.installed', name: res.name, source: 'workspace' })
              wsServer.emit({ type: 'stream.token', text: `[System] Scaffolded skill "${res.name}" at ${res.dir}\n` })
            } else if (sub === 'install') {
              const { installSkill } = await import('./skills/install.js')
              const spec = parts[1]
              const yes = parts.includes('--yes')
              if (!spec) throw new Error('usage: /skill install <owner>/<repo>[/subdir][@ref] [--yes]')
              const res = await installSkill(spec, {
                knownTools,
                confirm: async (report) => {
                  wsServer.emit({ type: 'stream.token', text: report + '\n' })
                  if (!yes) wsServer.emit({ type: 'stream.token', text: 'Re-run with --yes to confirm install.\n' })
                  return yes
                },
              })
              if (res.installed) {
                await refresh()
                wsServer.emit({ type: 'skill.status', action: 'install', ok: true, message: `Installed ${res.name}` })
                wsServer.emit({ type: 'skill.installed', name: res.name, source: 'workspace' })
              } else {
                wsServer.emit({ type: 'skill.status', action: 'install', ok: false, message: `Install of "${res.name}" not confirmed` })
              }
            } else if (sub === 'remove') {
              const name = parts[1]
              if (!name) throw new Error('usage: /skill remove <name>')
              const fsMod = await import('fs')
              // `path.join(workspaceSkillsDir(), name)` used to be enough here,
              // and it was not: `name` is a raw argv token, `path.join` resolves
              // `..`, and the `existsSync` below only confirms the target is
              // there to be destroyed. `/skill remove ../../Documents` was an
              // arbitrary recursive delete, reachable from the dashboard socket.
              const dir = resolveWorkspaceSkillDir(name)
              if (!fsMod.existsSync(dir)) throw new Error(`skill "${name}" not found in workspace`)
              fsMod.rmSync(dir, { recursive: true, force: true })
              await refresh()
              wsServer.emit({ type: 'skill.status', action: 'remove', ok: true, message: `Removed ${name}` })
              wsServer.emit({ type: 'stream.token', text: `[System] Removed skill "${name}"\n` })
            } else {
              throw new Error(`unknown /skill subcommand "${sub}" (use list|new|install|remove)`)
            }
          } catch (err) {
            const message = (err as Error).message
            wsServer.emit({ type: 'skill.status', action: actionFor(sub), ok: false, message })
            wsServer.emit({ type: 'stream.token', text: `[System] /skill error: ${message}\n` })
          }
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break
        }

        case '/cancel': {
          loop.cancelWorkflow()
          wsServer.emit({ type: 'stream.token', text: '[System] Workflow cancelled.\n' })
          wsServer.emit({ type: 'workflow.status', active: false, workflow: null, phase: null, displayName: null })
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break
        }

        case '/agent':
          wsServer.emit({ type: 'stream.token', text: '[System] Sub-agent queue coming in Phase 2D.\n' })
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break

        case '/s5': {
          const history = s5Orchestrator.decisionHistory
          const last = history.length > 0 ? history[history.length - 1] : null
          const lines = [
            `[S5] Current implementation: ${s5Orchestrator.currentS5Name}`,
            `[S5] Decisions made this session: ${history.length}`,
          ]
          if (last) {
            lines.push(`[S5] Last decision reasoning: ${last.decision.reasoning}`)
            lines.push(`[S5]   contextAction=${last.decision.contextAction} priority=${last.decision.priority} tools=${last.decision.tools ? last.decision.tools.join(',') : 'unrestricted'}`)
          } else {
            lines.push('[S5] No decisions made yet this session.')
          }
          wsServer.emit({ type: 'stream.token', text: lines.join('\n') + '\n' })
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break
        }

        case '/export': {
          const format = args === 'json' ? 'json' : 'markdown'
          const { exportAsMarkdown, exportAsJson } = await import('./conversation/export.js')
          const data = format === 'json'
            ? exportAsJson(loop.getMessages(), { model: config.model })
            : exportAsMarkdown(loop.getMessages(), { model: config.model, timestamp: new Date().toISOString() })
          const fs = await import('fs')
          const filename = `conversation-${Date.now()}.${format === 'json' ? 'json' : 'md'}`
          fs.writeFileSync(filename, data)
          wsServer.emit({ type: 'stream.token', text: `[System] Conversation exported to ${filename}\n` })
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break
        }

        case '/analyze': {
          const { ProjectIndexer } = await import('./index/indexer.js')
          const { embedBaseUrlFor } = await import('./index/embedClient.js')
          const indexer = new ProjectIndexer(process.cwd(), embedBaseUrlFor(config))
          wsServer.emit({ type: 'stream.token', text: '[System] Analyzing project...\n' })
          try {
            const result = await indexer.index((msg) => {
              wsServer.emit({ type: 'stream.token', text: `[Index] ${msg}\n` })
            })
            wsServer.emit({ type: 'stream.token', text: `[System] Index complete: ${result.chunks} chunks from ${result.files} files (${result.skipped} unchanged)\n` })
          } catch (err) {
            wsServer.emit({ type: 'stream.token', text: `[System] Index failed: ${err instanceof Error ? err.message : String(err)}\n` })
          } finally {
            indexer.close()
          }
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break
        }

        case '/audit-start': {
          const parts = args.split(' ')
          const auditModel = parts[0] || config.model || 'unknown'
          const hw = parts.slice(1).join(' ') || 'not specified'
          const wrote = AuditLogger.writeMetadata(auditModel, hw)
          if (wrote) {
            wsServer.emit({ type: 'stream.token', text: `[Audit] Started 4-week audit. Model: ${auditModel}. Hardware: ${hw}\n` })
          } else {
            wsServer.emit({ type: 'stream.token', text: `[Audit] Audit already started. Delete ~/.cynco/audit-log/metadata.json to restart.\n` })
          }
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break
        }

        case '/audit-summary': {
          AuditLogger.setTaskSummary(args)
          wsServer.emit({ type: 'stream.token', text: `[Audit] Task summary saved: "${args.slice(0, 80)}"\n` })
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break
        }

        case '/audit-result': {
          const success = args.toLowerCase().startsWith('success') || args.toLowerCase().startsWith('pass')
          AuditLogger.setTaskSuccess(success)
          wsServer.emit({ type: 'stream.token', text: `[Audit] Session result: ${success ? 'SUCCESS' : 'FAIL'}\n` })
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break
        }

        case '/audit-status': {
          const meta = AuditLogger.getMetadata()
          if (!meta) {
            wsServer.emit({ type: 'stream.token', text: `[Audit] No audit running. Use /audit-start <model> <hardware> to begin.\n` })
          } else {
            const startDate = new Date(meta.audit_start_ts as string)
            const daysElapsed = Math.floor((Date.now() - startDate.getTime()) / (24 * 60 * 60 * 1000))
            const daysRemaining = Math.max(0, 28 - daysElapsed)
            wsServer.emit({ type: 'stream.token', text: `[Audit] Day ${daysElapsed}/28 (${daysRemaining} remaining). Model: ${meta.model}. Started: ${(meta.audit_start_ts as string).slice(0, 10)}\n` })
          }
          wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          break
        }

        case '/governance': {
          const subCommand = args.trim()
          if (subCommand === 'report' || subCommand === '') {
            const governance = loop.getGovernance?.()
            const tracker = governance?.getPredictionTracker?.()
            if (!tracker) {
              wsServer.emit({ type: 'stream.token', text: 'No prediction data available yet.\n' })
              wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
              break
            }
            const stats = tracker.getStatistics()
            if (stats.length === 0) {
              wsServer.emit({ type: 'stream.token', text: 'No predictions evaluated yet. Run sessions to collect data.\n' })
            } else {
              let table = 'Hypothesis | Samples | Hit Rate | Null Rate | Significant?\n'
              table += '-----------|---------|----------|-----------|-------------\n'
              for (const s of stats) {
                const ci = `[${s.confidenceInterval[0].toFixed(2)}, ${s.confidenceInterval[1].toFixed(2)}]`
                // The null rate is the number the significance verdict is made
                // against. Printing it bare hid that most of them are guesses.
                const nullRate = s.nullBaselineSource === 'measured'
                  ? `${(s.nullBaselineRate * 100).toFixed(0)}% (n=${s.nullBaselineSamples})`
                  : `${(s.nullBaselineRate * 100).toFixed(0)}% assumed`
                table += `${s.hypothesis.padEnd(10)} | ${String(s.total).padEnd(7)} | ${(s.hitRate * 100).toFixed(0)}% ${ci} | ${nullRate.padEnd(9)} | ${s.significantlyBetter ? 'YES' : 'NO'}\n`
              }
              table += '\n"assumed" null rates are hand-written constants, not measurements —\n'
              table += 'a YES against one is a guess. Measured rates score the same predicate\n'
              table += 'at points where the hypothesis was not triggered.\n'
              wsServer.emit({ type: 'stream.token', text: table })
            }
            // Intervention success rates — which governance directives actually helped.
            const interventions = governance?.getInterventionTracker?.()
            const history = interventions?.getHistory() ?? []
            if (history.length > 0) {
              const types = [...new Set(history.map(r => r.type))]
              let itable = '\nIntervention | Samples | Success Rate\n'
              itable += '-------------|---------|-------------\n'
              for (const t of types) {
                const samples = history.filter(r => r.type === t).length
                itable += `${t.padEnd(12)} | ${String(samples).padEnd(7)} | ${(interventions!.getSuccessRate(t) * 100).toFixed(0)}%\n`
              }
              wsServer.emit({ type: 'stream.token', text: itable })
            }
            wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          }
          break
        }

        default: {
          // Check for template-based custom commands
          const templateName = cmd.replace('/', '')
          const templates = new TemplateLoader(process.cwd())
          const tmpl = templates.load(templateName)
          if (tmpl) {
            const resolved = templates.substitute(tmpl.content, args)
            console.log(`[template] Loaded "${templateName}" from ${tmpl.source}`)
            await loop.handleUserMessage(resolved)
          } else {
            wsServer.emit({ type: 'stream.token', text: `Unknown command: ${cmd}\n` })
            wsServer.emit({ type: 'message.complete', messageId: '', stopReason: 'end_turn' })
          }
          break
        }
      }
      break
    }

    case 'config.get': {
      const { handleConfigGet } = await import('./bridge/configHandlers.js')
      wsServer.emit(handleConfigGet(config))
      break
    }

    case 'config.update': {
      const { handleConfigUpdate } = await import('./bridge/configHandlers.js')
      const event = handleConfigUpdate(config, (command as any).patches ?? {}, { servedContext: booted.models?.servedContext() })
      wsServer.emit(event)
      break
    }

    case 'profile.list': {
      const { handleProfileList } = await import('./bridge/configHandlers.js')
      wsServer.emit(handleProfileList(booted.models ? booted.models.serving().profile ?? undefined : process.env.LOCALCODE_PROFILE))
      break
    }

    case 'profile.validate': {
      const { handleProfileValidate } = await import('./bridge/configHandlers.js')
      wsServer.emit(handleProfileValidate((command as any).yaml ?? ''))
      break
    }

    case 'profile.write': {
      const { handleProfileWrite } = await import('./bridge/configHandlers.js')
      const result = handleProfileWrite((command as any).name ?? '', (command as any).yaml ?? '')
      wsServer.emit(result)
      break
    }

    case 'tools.list': {
      const { ALL_TOOLS } = await import('./tools/registry.js')
      const denied = new Set(config.tools?.denied ?? [])
      const allowed = config.tools?.allowed ? new Set(config.tools.allowed) : null
      const tools = ALL_TOOLS.map(t => ({
        name: t.name,
        description: t.description,
        tier: t.tier,
        enabled: allowed ? allowed.has(t.name) : !denied.has(t.name),
      }))
      wsServer.emit({ type: 'tools.list', tools })
      break
    }

    case 'web.search': {
      const requestId = (command as any).requestId ?? ''
      const queries: string[] = (command as any).queries ?? []
      console.log(`[search] Searching ${queries.length} queries via research engine`)

      try {
        const { initEngines: initSearchEngines, getAllEngines: getSearchEngines } = await import('./research/engines/registry.js')
        const { searchAuto: searchWebAuto } = await import('./research/engineRouter.js')
        const { scoreResults: scoreSearchResults, deduplicateResults: dedupeSearchResults } = await import('./research/resultScorer.js')

        initSearchEngines()

        const allResults: string[] = []
        for (const query of queries.slice(0, 5)) {
          try {
            const allEngines = getSearchEngines()
            if (allEngines.length === 0) {
              console.log(`[search] No engines for: "${query}"`)
              continue
            }

            // One general web search and the best specialist beside it (engineRouter.searchAuto), as the WebSearch tool does.
            const outcome = await searchWebAuto(query, allEngines, 5)
            if (outcome.notes.length > 0) console.log(`[search] "${query}": ${outcome.notes.join('; ')}`)
            const raw = outcome.results

            // Score, deduplicate, and rank
            const scored = scoreSearchResults(raw, query)
            const results = dedupeSearchResults(scored).slice(0, 5)

            if (results.length === 0) {
              console.log(`[search] No results for: "${query}"`)
              continue
            }

            const formatted = results.map((r: any, i: number) => {
              const meta = r.metadata
              const authorLine = meta?.authors?.length ? `\n   Authors: ${meta.authors.join(', ')}` : ''
              const dateLine = meta?.date ? `\n   Date: ${meta.date}` : ''
              const starsLine = meta?.stars != null && meta.stars > 0 ? `\n   Stars: ${meta.stars.toLocaleString()}` : ''
              const scoreLine = r.score != null ? ` (score: ${r.score})` : ''
              return `${i + 1}. ${r.title}${scoreLine}\n   ${r.url}\n   [${r.source}] ${r.snippet}${starsLine}${authorLine}${dateLine}`
            }).join('\n\n')

            allResults.push(`Search: "${query}"\n\n${formatted}`)
          } catch (err) {
            console.log(`[search] Failed for "${query}": ${err instanceof Error ? err.message : String(err)}`)
          }
        }

        const resultText = allResults.join('\n\n---\n\n') || 'No search results found.'
        console.log(`[search] Got ${allResults.length} result sets, ${resultText.length} chars`)
        wsServer.emit({ type: 'web.search.result', requestId, results: resultText })
      } catch (err) {
        // Always emit result even if research engine fails — prevents wizard from freezing
        console.log(`[search] Research engine error: ${err instanceof Error ? err.message : String(err)}`)
        wsServer.emit({ type: 'web.search.result', requestId, results: 'No search results found.' })
      }
      break
    }

    case 'wizard.query': {
      const requestId = (command as any).requestId ?? ''
      const prompt = (command as any).prompt ?? ''
      const systemPrompt = (command as any).systemPrompt ?? ''
      console.log(`[wizard] Query received: ${requestId}`)

      // Emit visible feedback so TUI shows progress
      wsServer.emit({ type: 'stream.token', text: '' })

      const wizardStartMs = Date.now()
      try {
        // No timeout — let the model take as long as it needs.
        // Gemma4 with large prompts can take 2-5 minutes.
        // The user sees "Thinking..." in the wizard.

        const text = await loop.runSideQuery(prompt, {
          maxTokens: prompt.length > 500 && systemPrompt.includes('HTML') ? 16384 : 4096,
          system: systemPrompt || undefined,
        })
        console.log(`[wizard] OK in ${Date.now() - wizardStartMs}ms: ${text.slice(0, 100)}`)
        wsServer.emit({ type: 'wizard.response', requestId, text })
      } catch (err) {
        console.log(`[wizard] FAILED in ${Date.now() - wizardStartMs}ms: ${err instanceof Error ? err.message : String(err)}`)
        wsServer.emit({
          type: 'wizard.response',
          requestId,
          text: '',
          error: err instanceof Error ? err.message : String(err),
        })
      }
      break
    }

    case 'profile.activate': {
      // Activating a profile is the model switch (F292): it happens now or is refused by name. Until 2026-12-08 this
      // only set a variable of this process and promised "on next restart", which no restart ever read.
      await switchModel(String((command as any).name ?? ''))
      break
    }

    case 'session.end': {
      console.log('[localcode] Received session.end — writing handoff')
      try {
        const { onSessionEnd } = await import('./memory/lifecycle.js')
        const os = await import('os')
        const path = await import('path')
        const crypto = await import('crypto')
        const cwd = process.cwd()
        const projectHash = crypto.createHash('md5').update(cwd).digest('hex').slice(0, 8)
        const baseDir = path.join(cyncoHome(), 'continuity', projectHash)
        const project = cwd.split(/[/\\]/).pop() || 'unknown'

        const handoffData = loop.buildHandoff()
        await onSessionEnd(baseDir, project, {
          goal: handoffData.goal,
          now: handoffData.now,
          status: handoffData.status,
          model: handoffData.model,
          what_was_done: handoffData.what_was_done,
          files_modified: handoffData.files_modified,
          regulator_fidelity: handoffData.regulator_fidelity ?? null,
        })
        console.log('[localcode] Handoff written successfully')
      } catch (err) {
        console.log(`[localcode] Handoff failed: ${err instanceof Error ? err.message : String(err)}`)
      }
      // Record governance session outcome for cross-session learning
      try {
        const govReport = loop.getGovernance?.()?.getReport?.()
        if (govReport && loop.getGovernance?.()?.recordSessionOutcome) {
          const outcome = govReport.stuckTurns >= 5 ? 'non-viable' as const
            : govReport.toolSuccessRate < 0.5 ? 'marginal' as const
            : 'viable' as const
          loop.getGovernance().recordSessionOutcome(outcome, 'default', 0, loop.modifiedFileCount?.() ?? 0)
          console.log(`[governance] Session outcome: ${outcome}`)
          const flushed = loop.getGovernance().flushPredictions?.()
          if (flushed) console.log(`[governance] flushed ${flushed} completed prediction(s)`)
          // AWM: promote this session's learnings only when the session can show
          // it achieved something — a resolved contract with at least one passed
          // assertion. `outcome` alone is not that: it is 'viable' by default.
          try {
            const { LearningStore, promoteSessionLearnings, defaultLearningsDbPath } = await import('./memory/learningStore.js')
            const { promotionDecision, sessionContracts, verdictOf } = await import('./memory/promotionGate.js')
            const { globalContract } = await import('./tools/contract.js')
            const live = globalContract.snapshot()
            const contracts = [
              ...sessionContracts.all(),
              ...(live.assertions.length > 0 ? [verdictOf(live)] : []),
            ]
            const decision = promotionDecision({ outcome, contracts })
            const sid = loop.getSessionId?.()
            if (sid) {
              const store = new LearningStore(process.env.LOCALCODE_LEARNINGS_DB ?? defaultLearningsDbPath())
              const n = promoteSessionLearnings(store, sid, decision)
              store.close()
              console.log(decision.promote
                ? `[memory] AWM promoted ${n} learning(s) from session ${sid} — ${decision.reason}`
                : `[memory] AWM promoted nothing from session ${sid} — ${decision.reason}`)
            }
            sessionContracts.reset()
          } catch (e) { console.log(`[memory] AWM promotion skipped: ${e}`) }
        }
      } catch (err) {
        console.log(`[governance] Session outcome failed: ${err instanceof Error ? err.message : String(err)}`)
      }
      // S5 Identity Continuity: mark the session cleanly ended (crash-vs-clean resume).
      try { loop.getJournal?.()?.appendSessionEnd?.() } catch (e) { console.log(`[session] appendSessionEnd failed: ${e instanceof Error ? e.message : String(e)}`) }
      // Audit: write session outcome on clean shutdown
      AuditLogger.writeSessionOutcome()
      break
    }

    case 'vibe.start': {
      const ctrl = getOrCreateVibeController()
      const mode = (command as any).mode ?? 'new'
      const description = (command as any).description ?? ''
      console.log(`[vibe] Starting vibe loop: mode=${mode} desc="${description.slice(0, 60)}"`)
      // Auto-index if stale or missing
      try {
        const { ProjectIndexer } = await import('./index/indexer.js')
        const { embedBaseUrlFor } = await import('./index/embedClient.js')
        const indexer = new ProjectIndexer(process.cwd(), embedBaseUrlFor(config))
        if (indexer.isStale()) {
          console.log('[vibe] Index stale — auto-indexing...')
          wsServer.emit({ type: 'stream.token', text: '[System] Indexing project for smarter questions...\n' })
          await indexer.index((msg) => console.log(`[index] ${msg}`))
          wsServer.emit({ type: 'stream.token', text: `[System] Index ready: ${indexer.getSummary()}\n` })
        }
        indexer.close()
      } catch (e) {
        console.log(`[vibe] Auto-index failed (non-fatal): ${e}`)
      }
      ctrl.start(mode, description).catch(err => {
        console.error(`[vibe] Start error: ${err}`)
      })
      break
    }

    case 'vibe.answer': {
      const ctrl = getOrCreateVibeController()
      const questionId = (command as any).questionId ?? ''
      const answer = (command as any).answer ?? ''
      console.log(`[vibe] Answer: ${questionId} = "${answer.slice(0, 60)}"`)
      ctrl.handleAnswer(questionId, answer).catch(err => {
        console.error(`[vibe] Answer error: ${err}`)
      })
      break
    }

    case 'vibe.action': {
      const ctrl = getOrCreateVibeController()
      const action = (command as any).action ?? 'done'
      const text = (command as any).text ?? ''
      console.log(`[vibe] Action: ${action}`)
      ctrl.handleAction(action, text).catch(err => {
        console.error(`[vibe] Action error: ${err}`)
      })
      break
    }

    case 'vibe.escalation_response': {
      const ctrl = getOrCreateVibeController()
      const requestId = (command as any).requestId ?? ''
      const action = (command as any).action ?? 'skip'
      console.log(`[vibe] Escalation response: ${action}`)
      ctrl.handleEscalationResponse(requestId, action).catch(err => {
        console.error(`[vibe] Escalation response error: ${err}`)
      })
      break
    }

    default:
      break
  }
}

// ─── Health Check ──────────────────────────────────────────────

// R3: under llama.cpp the engine's own process manager says whether its model is loaded; a lazy engine's cold
// server is not an error, and the port is not asked (`startupReading`, engine/llama/lazyLoad.ts).
const { startupReading, lazySettings: startupLazy } = await import('./llama/lazyLoad.js')
startupReading({
  provider: config.provider ?? '', url: providerUrl, lazy: startupLazy().lazy,
  modelState: llamaPm?.modelState ? llamaPm.modelState() : null,
  healthy: () => provider.healthCheck(),
}).then(async reading => {
  if (reading.kind !== 'unreachable') {
    console.log(`[localcode] ${reading.line}`)
    const knownLanguages = ['typescript', 'python', 'rust', 'go', 'c']
    const lspServers = knownLanguages.map(lang => ({
      language: lang,
      available: availableLSPs.some((a: any) => a.language === lang),
    }))

    // Gather startup warnings (P1.8) — e.g., chat template lacks tool support
    const startupWarnings: string[] = []
    if (llamaPm?.templateWarning) {
      startupWarnings.push(`Chat template validation failed: ${llamaPm.templateWarning}`)
    }

    wsServer.emit({
      type: 'session.ready',
      model: config.model!,
      contextLength: config.contextLength ?? contextLength,
      provider: config.provider,
      projectPath: process.cwd(),
      version: '0.1.0',
      protocolVersion: PROTOCOL_VERSION,
      // F41: not what this SOURCE TREE guarantees — what this PROCESS has just
      // proved it can do. A daemon left running across a governance fix is
      // otherwise indistinguishable from one that carries it, and Wave 9b was
      // graded by a build seven hours older than the seal it was relying on.
      capabilities: governanceCapabilities(),
      sessionStartTime: new Date().toISOString(),
      lspServers,
      mcpServers: await discoverMcpServers(),
      expertise: config.expertise,
      ...(startupWarnings.length > 0 ? { warnings: startupWarnings } : {}),
    })

    // Auto-index project on startup — powers CodeIndex tool in ALL modes. Not on a lazy engine whose model is not
    // loaded: such an engine never reached this branch before R3, and indexing at its every start is the owner's to
    // decide (docs/NOW.md). The index embeds through the embedding server, never the chat model.
    if (reading.kind === 'not-loaded') console.log('[localcode] Start-up index not built: this lazy engine\'s model is not loaded (docs/NOW.md, R3)')
    else try {
      const { ProjectIndexer } = await import('./index/indexer.js')
      const { embedBaseUrlFor } = await import('./index/embedClient.js')
      const indexer = new ProjectIndexer(process.cwd(), embedBaseUrlFor(config))
      if (indexer.isStale()) {
        console.log('[localcode] Auto-indexing project for CodeIndex tool...')
        await indexer.index((msg) => console.log(`[index] ${msg}`))
        console.log(`[localcode] Index ready: ${indexer.getSummary()}`)
      } else {
        console.log(`[localcode] Index up to date: ${indexer.getSummary()}`)
      }
      indexer.close()
    } catch (e) {
      console.log(`[localcode] Auto-index failed (non-fatal): ${e}`)
    }
  } else {
    console.error(`[localcode] ${reading.line}`)
    wsServer.emit({ type: 'session.error', error: reading.error })
  }
})

// Phase 7 re-review R1-M1: an engine whose env carries the driver's marker
// channel seals what it names for its whole life — said once, as a count.
const markerSeal = markerChannelSealLine(process.env)
if (markerSeal) console.log(markerSeal)
console.log(`[localcode] Ready. Waiting for TUI connection on ws://localhost:${port}`)
// From here on a blocked event loop is said in the log, with how long and when (F225): the dashboard, the phone
// and a Stop are all answered from this one loop, and the log has no other way to show that it stopped.
{
  const { startLoopWatch } = await import('./loopWatch.js')
  startLoopWatch()
}

// Keep process alive
setInterval(() => {}, 60_000)
