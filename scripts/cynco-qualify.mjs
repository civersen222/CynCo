// scripts/cynco-qualify.mjs
// Measures a described model (one with a model.yaml beside its GGUF) on THIS PC and writes its
// qualification record, <CynCo home>/qualified/<model>@<build>.json (engine/llama/qualification.ts).
//
//   bun --no-install scripts/cynco-qualify.mjs <profile> [--ctx <tokens>] [--load-only]
//
// It takes the graphics card the way a daemon one-shot does (gpu-busy.json) and refuses, starting and
// stopping nothing, while anything else holds it: an unattended run, an open integrity baseline, a
// live claim of another process, or a model server answering on the model port. Then it starts the
// model through the engine's own bootstrap, eagerly, on the named profile (at --ctx when given), runs
// seven checks against the live server, and writes the record only when all seven pass:
//   (a) the chat template renders a tool call and its result   (b) it takes a system message after
//   the first turn and the side query's thinking-off kwargs    (c) streamed tool calls arrive whole
//   (d) speed: the agentic bench, three long prompts, the spec-decode counters, and the timing line
//   the engine reads   (e) how much of the model is on the card   (f) the checkpoint cost measured
//   from the server's own lines   (g) a side query's summary comes back as text with thinking off.
// Before (a) the server's own --version must name the build the record is for (the descriptor's
// llama_build, or the pinned build when it names none): the record is evidence an unattended run's
// admission rests on. --load-only stops after the load and says how much of the model is on the card;
// it writes nothing. The server is stopped and the claim given back on every path out, a Ctrl+C or a
// SIGTERM included (exit 130 or 143, no record); the script sits in a kill-on-close job, as the engine
// does, so a crash takes the server with it (F131). Lines are tagged `[qualify]`. The exit codes are
// listed in USAGE below.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadAgenticFixture, runAgenticBench } from '../benchmark/true/benchAgentic.js'
import { RAN_OUT_WHILE_REASONING, runStreamToolcallProbe } from '../benchmark/true/streamToolcallProbe.js'
import { buildSideQueryBody } from '../engine/bridge/sideQuery.js'
import { bootstrapProvider } from '../engine/bootstrapProvider.js'
import { loadConfig } from '../engine/config.js'
import { claimHolds, clearGpuBusy, gpuBusyPath, readGpuBusy, writeGpuBusy } from '../engine/daemon/gpuBusyFile.js'
import { isGpuBusy } from '../engine/daemon/taskRunner.js'
import { openBaselines } from '../engine/integrity.js'
import { attentionBytesPerToken } from '../engine/llama/attentionMemory.js'
import { buildRefusal, parseServerBuild, readServerVersion, serverVersionLine } from '../engine/llama/buildVersion.js'
import { CARD_TOLERANCE_MIB, onCard, readGpuHolders } from '../engine/llama/cardUse.js'
import { checkpointCostFromMeta } from '../engine/llama/checkpointCost.js'
import { readGgufMeta } from '../engine/llama/gguf.js'
import { readGpuMemory, readHostMemory, readProcessMemory } from '../engine/llama/hostResources.js'
import { loadModelDescriptor, modelFolderFor } from '../engine/llama/modelDescriptor.js'
import { DEFAULT_THINKING_OFF_KWARGS } from '../engine/llama/provider.js'
import { answersWithoutKey } from '../engine/llama/serverKey.js'
import {
  attentionFromMemory, launchShapeOfArgs, mergeMemory, nextContext, qualificationBuild, qualificationFor, qualificationPath,
  sameShape, shapeText, templateRaises, writeQualification,
} from '../engine/llama/qualification.js'
import { isContainedRun } from '../engine/missionEnv.js'
import { cyncoHome, guardDir, requireModelsDir } from '../engine/paths.js'
import { resolveProfile } from '../engine/profiles/resolver.js'
import { installKillOnCloseJob } from '../engine/security/jobObject.js'

export const USAGE = [
  'usage: bun --no-install scripts/cynco-qualify.mjs <profile> [--ctx <tokens>] [--load-only]',
  '  Measures the model the profile names, on this PC and its graphics card, and writes its record to',
  '  <CynCo home>/qualified/<model>@<build>.json. The model needs a model.yaml beside its GGUF.',
  '  --ctx <tokens>  start the model at this context (a whole number) instead of the profile\'s',
  '  --load-only     load it, say how much of it is on the card, stop it; no record is written',
  'exit codes:',
  '  0 qualified: the record is written (with --load-only: loaded, and nothing written)',
  '  1 the script itself crashed (a fault in it: the stack is printed)',
  '  2 usage: this text',
  '  3 refused or failed: the line before it says why, and whether a record was written',
  '  130 interrupted by Ctrl+C (SIGINT), 143 stopped by SIGTERM: the server stopped, the card given back,',
  '      and the last line says whether a record was written',
].map(line => `[qualify] ${line}`).join('\n')

/** What the stream probe asks for beyond the launch's reasoning budget: room for the tool call after the reasoning. */
const PROBE_EXTRA_TOKENS = 512

/** How long the claim on the card says the sitting may take; a claim past it does not hold the card. */
export const QUALIFY_CLAIM_MS = 90 * 60_000

const TAG = '[qualify]'
const MIB = 2 ** 20
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const msg = (e) => (e instanceof Error ? e.message : String(e))
const mib = (n) => Math.round(n)

function parseArgs(argv) {
  let profile = null
  let ctx = null
  let loadOnly = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--ctx') {
      const v = argv[++i]
      if (v === undefined || !/^\d+$/.test(v) || Number(v) < 1) return null
      ctx = Number(v)
    } else if (a === '--load-only') loadOnly = true
    else if (a.startsWith('-') || profile !== null) return null
    else profile = a
  }
  return profile === null ? null : { profile, ctx, loadOnly }
}

/**
 * Takes the graphics card for a GPU sitting, or says why not, starting and stopping nothing.
 * o: { profile, env, argv, guard, port, now, readBusy, writeBusy, clearBusy, isGpuBusy, openBaselines }.
 * `release()` clears the claim only while it is still this process's, never throws, and answers
 * null or the sentence of what it could not do.
 */
export async function takeCard(o) {
  if (isContainedRun(o.env, o.argv)) {
    return { ok: false, why: 'this is an unattended run (a mission\'s environment or --run-task); a GPU sitting is held only by hand, at a terminal' }
  }
  let open
  try {
    open = o.openBaselines(o.guard)
  } catch (e) {
    return { ok: false, why: `${msg(e)}; a GPU sitting is not held while it cannot be told whether a mission or daemon task is running` }
  }
  if (open.length > 0) {
    return { ok: false, why: `a mission or daemon task is running (${open.map(b => b.runId).join(', ')}); a GPU sitting is never held during one` }
  }
  let claim
  try {
    claim = o.readBusy()
  } catch (e) {
    return { ok: false, why: `gpu-busy.json could not be read (${msg(e)}); nothing was stopped` }
  }
  if (claim && claim.pid !== process.pid && claimHolds(claim, o.now().getTime())) {
    return { ok: false, why: `the graphics card is held by ${claim.triggerId} (${claim.task}), pid ${claim.pid}, since ${claim.startedAt}; nothing was stopped` }
  }
  let busy
  try {
    busy = await o.isGpuBusy()
  } catch (e) {
    return { ok: false, why: `whether the card is in use could not be told (${msg(e)}); nothing was stopped` }
  }
  if (busy) {
    // isGpuBusy answers yes or no to four questions (engine/daemon/taskRunner.ts); the first, a live claim of another
    // process, was refused above by name, so the sentence names the other three.
    return {
      ok: false,
      why: `the card is in use: a model server answers on port ${o.port}, or a chat model is loaded (a llama-server runs that is not an embedding server), `
        + 'or a program holds 4 GiB or more of the card (a game, ComfyUI); the live engine\'s model unloads when it has been idle; nothing was stopped',
    }
  }
  const info = { task: 'qualify', triggerId: `qualify:${o.profile}`, startedAt: o.now().toISOString(), timeoutMs: QUALIFY_CLAIM_MS, pid: process.pid }
  try {
    o.writeBusy(info)
  } catch (e) {
    return { ok: false, why: `the claim on the card could not be written to gpu-busy.json (${msg(e)})` }
  }
  return {
    ok: true,
    release() {
      try {
        if (o.readBusy()?.pid === process.pid) o.clearBusy()
        return null
      } catch (e) {
        return `the claim on the card could not be given back (${msg(e)}): remove gpu-busy.json from the CynCo home by hand`
      }
    },
  }
}

// ---- what the steps send ----

const WORDS = ('amber basin cedar delta ember fjord glacier harbor island juniper kestrel lantern meadow nectar orchard '
  + 'pebble quarry river saddle timber umber valley willow yarrow zephyr anchor bramble copper drift falcon granite heron '
  + 'indigo jasper kettle lichen marble nettle osprey pine quill rowan slate thistle upland vessel wren yonder').split(' ')

/** About `chars` characters of words drawn by a seeded xorshift, so no two fillers share a prefix and none repeats itself. */
function filler(chars, seed) {
  let s = (Math.imul(seed + 1, 2654435761) >>> 0) || 1
  const parts = []
  let n = 0
  while (n < chars) {
    s ^= s << 13; s >>>= 0
    s ^= s >>> 17
    s ^= s << 5; s >>>= 0
    const w = WORDS[s % WORDS.length]
    parts.push(w)
    n += w.length + 1
  }
  return parts.join(' ')
}

/** A fixed text of about 2,000 tokens (forty days of a lock keeper's log) for the side query of step (g). */
const SUMMARY_TEXT = (() => {
  const jobs = ['greased the upper gate hinges', 'cleared weed from the lower sluice', 'repainted the balance beams',
    'replaced a cracked paddle on the east side', 'checked the level against the gauge board', 'mended the towpath fence',
    'wrote up the passage of a hire boat', 'ran the backup pump for an hour', 'cut back the willows by the weir', 'measured the silt below the cill']
  const weather = ['dry and still', 'wet, with a strong west wind', 'cold, with frost on the beams', 'warm and bright', 'grey, with light rain']
  const boats = [3, 7, 2, 11, 5, 8, 0, 4, 9, 6]
  const days = []
  for (let day = 1; day <= 40; day++) {
    days.push(`Day ${day}. The weather was ${weather[day % weather.length]}. The keeper ${jobs[day % jobs.length]} and ${jobs[(day * 3 + 1) % jobs.length]}. `
      + `${boats[day % boats.length]} boats went through the lock, and the water above the gates stayed ${day % 7 === 0 ? 'a hand lower than usual until the evening' : 'where it should be'}.`)
  }
  return `The log of the keeper of a lock on a small canal, forty days of it.\n\n${days.join('\n')}`
})()

const TOOL = { type: 'function', function: { name: 'read_file', description: 'Read a file.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } }

/** `ask` is `runSteps`' own fetch, which adds the server's key. */
async function postJson(ask, url, body, signal) {
  const res = await ask(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch (e) {
    data = { unparsed: msg(e) }
  }
  return { ok: res.ok, status: res.status, data, text }
}

const serverSays = (r) => `HTTP ${r.status}: ${r.data?.error?.message ?? r.text.slice(0, 300)}`

/** One streamed completion read to its end: what the server said it evaluated and how fast it wrote. */
async function timedCompletion(ask, url, body, signal) {
  const res = await ask(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal })
  if (!res.ok) {
    const text = await res.text()
    let said = text.slice(0, 300)
    try { said = JSON.parse(text)?.error?.message ?? said } catch (e) { said = `${said} (${msg(e)})` }
    throw new Error(`HTTP ${res.status}: ${said}`)
  }
  if (!res.body) throw new Error('the server answered with no body')
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let usage = null
  let timings = null
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const raw of lines) {
      const line = raw.trim()
      if (line.startsWith('error:')) throw new Error(`the stream ended with an error: ${line.slice(6).trim().slice(0, 300)}`)
      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') continue
      const chunk = JSON.parse(payload)
      if (chunk.error) throw new Error(`the stream ended with an error: ${chunk.error.message ?? JSON.stringify(chunk.error)}`)
      if (chunk.usage) usage = chunk.usage
      if (chunk.timings) timings = chunk.timings
    }
  }
  return { promptTokens: usage?.prompt_tokens, tokPerSec: timings?.predicted_per_second }
}

/** The spec-decode counters of /metrics (names with draft or spec in them), or why they could not be read. */
async function readMetrics(ask, base) {
  try {
    const res = await ask(`${base}/metrics`, { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) return { why: `HTTP ${res.status}` }
    const values = {}
    for (const line of (await res.text()).split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue
      const m = /^([A-Za-z_:][\w:]*(?:\{[^}]*\})?)\s+(\S+)/.exec(line)
      if (m && /draft|spec/i.test(m[1]) && Number.isFinite(Number(m[2]))) values[m[1]] = Number(m[2])
    }
    return { values }
  } catch (e) {
    return { why: msg(e) }
  }
}

function argAfter(args, flag) {
  const i = args.indexOf(flag)
  return i >= 0 ? args[i + 1] : undefined
}

/**
 * After a throw: whether the record this sitting was writing ({ file, at }, or null before the write) is on disk,
 * read from the file itself (its `at` is this sitting's), never from a flag the write would have set.
 */
function whatWasWritten(writing) {
  if (!writing || !existsSync(writing.file)) return 'no record was written'
  try {
    return JSON.parse(readFileSync(writing.file, 'utf8'))?.at === writing.at
      ? `the record was written before the failure: ${writing.file}`
      : 'no record was written; an earlier record of this model is as it was'
  } catch (e) {
    return `whether the record was written is unknown: ${writing.file} could not be read (${msg(e)})`
  }
}

/**
 * The seven checks against the live server, stopping at the first that fails; an exception in a step
 * is that step's failure. c: { provider, pm, config, descriptor, ctx, out, gpuBefore, readGpuMemory,
 * readGpuHolders, readProcessMemory, agenticFixture, stopped? }; once `stopped()` is true no further step starts.
 * Starts and stops nothing.
 */
export async function runSteps(c) {
  const measured = {}
  const base = c.provider.getBaseUrl()
  // The server takes requests with its key only (F328). Asked at each request, so that no step holds one.
  const ask = (url, init = {}) => fetch(url, { ...init, headers: { ...init.headers, ...c.provider.serverHeaders() } })
  const model = c.config.model
  const offKwargs = c.descriptor.reasoningOff
  const say = (step, line) => c.out(`${TAG} (${step}) ${line}`)
  let evalLines = 0
  const prevEval = c.pm.onEvalTokPerSec
  c.pm.onEvalTokPerSec = (tps) => { evalLines++; prevEval?.(tps) }

  const steps = {
    async a() {
      if (c.pm.templateWarning) return `the server's own check of the chat template says: ${c.pm.templateWarning}`
      const open = await answersWithoutKey(base)
      if (open) return open
      const res = await ask(`${base}/props`, { signal: AbortSignal.timeout(60_000) })
      if (!res.ok) return `GET /props answered HTTP ${res.status}`
      const props = await res.json()
      const template = props?.chat_template ?? props?.default_generation_settings?.chat_template
      if (typeof template !== 'string' || template.trim() === '') return '/props names no chat template'
      measured.raises = templateRaises(template)
      const render = await postJson(ask, `${base}/apply-template`, {
        messages: [
          { role: 'system', content: 'You are a coding assistant with tools.' },
          { role: 'user', content: 'Read the file README.md.' },
          { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"README.md"}' } }] },
          { role: 'tool', tool_call_id: 'call_1', content: '# CynCo' },
          { role: 'user', content: 'What does it say?' },
        ],
        tools: [TOOL],
      }, AbortSignal.timeout(60_000))
      if (!render.ok) return `the template does not render a conversation with a tool call and its result: ${serverSays(render)}`
      say('a', `the template renders a tool call and its result; it raises ${measured.raises.length}: ${measured.raises.map(r => `"${r.message}" when ${r.condition || 'always'}`).join('; ') || 'nothing'}`)
      return null
    },
    async b() {
      const mid = await postJson(ask, `${base}/apply-template`, {
        messages: [
          { role: 'user', content: 'Hello.' },
          { role: 'assistant', content: 'Hello. What shall I do?' },
          { role: 'system', content: 'The working folder changed.' },
          { role: 'user', content: 'Go on.' },
        ],
      }, AbortSignal.timeout(60_000))
      if (!mid.ok) return `the template refuses a system message after the first turn, which the engine sends mid-conversation: ${serverSays(mid)}`
      const side = buildSideQueryBody({ prompt: 'Say hello.', maxTokens: 16, model, offKwargs })
      const off = await postJson(ask, `${base}/apply-template`, { messages: side.messages, chat_template_kwargs: side.chat_template_kwargs }, AbortSignal.timeout(60_000))
      if (!off.ok) {
        return offKwargs
          ? `the template refuses the thinking-off kwargs ${JSON.stringify(side.chat_template_kwargs)} (the descriptor's reasoning.off): ${serverSays(off)}`
          : `the model's descriptor names no reasoning.off, so the side query sends ${JSON.stringify(side.chat_template_kwargs)}, and the template refuses it: ${serverSays(off)}`
      }
      say('b', `the template takes a system message after the first turn, and thinking off as ${JSON.stringify(side.chat_template_kwargs)}`)
      return null
    },
    async c() {
      // The launch's reasoning budget and room for the call after it, so a turn is not cut while it still reasons. A
      // budget that is not a number of tokens (-1 is unlimited) bounds nothing: a real turn of that launch is cut only
      // at the engine's own cap on a turn (config.maxOutputTokens), so the probe asks for that.
      const budgetArg = argAfter(measured.launch.args, '--reasoning-budget')
      const budget = budgetArg !== undefined && /^\d+$/.test(budgetArg) ? Number(budgetArg) : null
      const maxTokens = budget !== null ? budget + PROBE_EXTRA_TOKENS : c.config.maxOutputTokens
      say('c', budget !== null
        ? `the stream probe asks for ${maxTokens} tokens: the launch's reasoning budget of ${budget} and ${PROBE_EXTRA_TOKENS} more`
        : `${budgetArg === undefined ? 'the launch sets no --reasoning-budget' : `the launch's --reasoning-budget is ${budgetArg}, not a number of tokens`}: the stream probe asks for ${maxTokens} tokens, the engine's own cap on a turn`)
      const r = await runStreamToolcallProbe(c.provider, { model, repeat: 3, temperature: 0.6, maxTokens, log: (l) => say('c', l.trim()) })
      const n = r.counts
      measured.toolcalls = { requests: n.PASS + n.DROP + n.OTHER + n.ERROR, pass: n.PASS, drop: n.DROP, other: n.OTHER, error: n.ERROR }
      if (n.DROP > 0 || n.ERROR > 0) {
        const errors = r.lines.filter(l => /\bERROR\b/.test(l)).map(l => l.trim())
        const ranOut = r.drops.filter(d => d.includes(`: ${RAN_OUT_WHILE_REASONING}`)).length
        const dropped = ranOut > 0
          ? `${n.DROP} dropped, ${ranOut} of them because the turn ${RAN_OUT_WHILE_REASONING} at max_tokens ${maxTokens}, and`
          : `${n.DROP} dropped and`
        return `streamed tool calls were dropped or failed: ${dropped} ${n.ERROR} failed of ${measured.toolcalls.requests} (${[...r.drops, ...errors].slice(0, 3).join('; ')})`
      }
      say('c', `${n.PASS} of ${measured.toolcalls.requests} streamed requests made a whole tool call; ${n.OTHER} answered in text`)
      return null
    },
    async d() {
      const before = await readMetrics(ask, base)
      const fixture = c.agenticFixture
      const ag = await runAgenticBench({
        url: c.provider.getCompletionsUrl(), headers: c.provider.serverHeaders(), model, fixture, sessions: 2, maxTokens: 150, offKwargs,
        log: (l) => { const t = l.trim(); if (t) say('d', t) },
      })
      const hits = ag.aggregated.filter(t => !t.missed).map(t => t.decodeTps).sort((p, q) => p - q)
      const decodeTps = hits.length ? hits[Math.floor(hits.length / 2)] : NaN
      if (!Number.isFinite(decodeTps)) return `the agentic bench measured no decode speed (${ag.misses} of its turns missed their tool call)`
      measured.agentic = { turns: fixture.length, sessions: 2, misses: ag.misses, ttftSlopeMsPer1k: Math.round(ag.slope * 10) / 10, decodeTps }
      say('d', `agentic: ${fixture.length} turns in each of 2 sessions, ${ag.misses} tool-call misses, first token ${measured.agentic.ttftSlopeMsPer1k} ms later per 1K prompt tokens, ${decodeTps} tok/s (median)`)

      const sample = filler(20_000, 0)
      const tok = await postJson(ask, `${base}/tokenize`, { content: sample }, AbortSignal.timeout(60_000))
      const count = Array.isArray(tok.data?.tokens) ? tok.data.tokens.length : 0
      if (!tok.ok || count === 0) return `/tokenize did not count the filler: ${tok.ok ? 'no tokens came back' : serverSays(tok)}`
      const charsPerToken = sample.length / count
      measured.speed = []
      for (const [i, share] of [0.05, 0.3, 0.6].entries()) {
        const text = filler(Math.floor(Math.floor(c.ctx * share) * charsPerToken), i + 1)
        const r = await timedCompletion(ask, c.provider.getCompletionsUrl(), {
          model, messages: [{ role: 'user', content: `${text}\n\nGo on with this list of words.` }],
          max_tokens: 256, ignore_eos: true, temperature: 0.3, stream: true, stream_options: { include_usage: true },
          chat_template_kwargs: offKwargs ?? { ...DEFAULT_THINKING_OFF_KWARGS },
        }, AbortSignal.timeout(30 * 60_000))
        if (!Number.isFinite(r.promptTokens) || !Number.isFinite(r.tokPerSec)) {
          return `the speed after a prompt of ${Math.round(share * 100)} % of the context is not a number (prompt_tokens ${r.promptTokens}, timings.predicted_per_second ${r.tokPerSec})`
        }
        measured.speed.push({ promptTokens: r.promptTokens, tokPerSec: r.tokPerSec })
        say('d', `${Math.round(r.tokPerSec * 10) / 10} tok/s after ${r.promptTokens} prompt tokens (${Math.round(share * 100)} % of ${c.ctx})`)
      }
      const after = before.values ? await readMetrics(ask, base) : before
      if (before.values && after.values) {
        measured.draft = {}
        for (const [k, v] of Object.entries(after.values)) if (k in before.values) measured.draft[k] = v - before.values[k]
        say('d', `spec-decode counters over this step: ${JSON.stringify(measured.draft)}`)
      } else {
        measured.draft = null
        say('d', `/metrics did not answer (${after.why}); the spec-decode counters are not recorded (llama-server gives them with --metrics)`)
      }
      if (evalLines === 0) return 'the engine never read a finished task\'s speed (pm.onEvalTokPerSec never fired): the timing line of this build was not read'
      say('d', `the engine read ${evalLines} timing lines of this build`)
      return null
    },
    async e() {
      const after = await c.readGpuMemory()
      if (c.gpuBefore.source === 'unavailable' || after.source === 'unavailable') return `the card cannot be read (nvidia-smi gave no answer ${c.gpuBefore.source === 'unavailable' ? 'before' : 'after'} the load)`
      const pid = c.pm.serverPid()
      const holders = await c.readGpuHolders()
      // Fails closed: a model part of which Windows keeps off the card is what this step is for, and it cannot be
      // seen without the server's own row.
      const unknown = 'whether all of the model is on the card is unknown'
      if (!holders) return `${unknown}: the card's per-program counters could not be read`
      const own = onCard(holders, pid).own
      if (!own) return `${unknown}: the card's counters have no row for the model server (pid ${pid})`
      const mem = pid === null ? null : await c.readProcessMemory(pid)
      if (!mem) say('e', `the memory of the model server (pid ${pid}) could not be read; the record carries nulls for it`)
      measured.memoryRow = {
        ctx: c.ctx, cardFreeBeforeMib: c.gpuBefore.freeMib, cardFreeAfterMib: after.freeMib,
        onCardMib: own.dedicatedMib, sharedMib: own.sharedMib,
        ramPrivateMib: mem ? mem.privateMib : null, ramWorkingSetMib: mem ? mem.workingSetMib : null,
        shape: launchShapeOfArgs(measured.launch.args),
      }
      // Shared memory is not by itself a part of the model kept off the card. A healthy load holds some there of its
      // own accord: Qwen3.8 at 131,072 held 1,372 MiB with the card 2,677 MiB short of full and wrote at its usual
      // speed (the sitting of 2026-12-05), as F268's healthy load of 2026-11-30 did. Windows keeps a part of a model
      // off the card only while the card has no room for it, and moves it back once there is room (F268, 19:26:48).
      // A first load has no earlier record of the same total to be held against (`cardFit`), so the one thing to
      // read is room: the step passes when the card has room for all the server holds in shared memory, and fails
      // closed when it has not, because a part kept off the card for lack of room cannot then be told from the rest.
      if (after.freeMib < own.sharedMib + CARD_TOLERANCE_MIB) {
        return `${unknown}: the server holds ${mib(own.sharedMib)} MiB in shared memory and the card has ${after.freeMib} MiB free, `
          + `less than that and ${CARD_TOLERANCE_MIB} MiB more, so a part of the model kept off the card for lack of room cannot be told from the rest `
          + `(${mib(own.dedicatedMib)} MiB is on the card, of ${after.totalMib})`
      }
      say('e', `the server holds ${mib(own.dedicatedMib)} MiB on the card and ${mib(own.sharedMib)} MiB in shared memory, which the card has room for `
        + `(${after.freeMib} MiB free); before the load the card had ${c.gpuBefore.freeMib} MiB free of ${after.totalMib}`
        + (mem ? `; the server's private memory is ${mib(mem.privateMib)} MiB, ${mib(mem.workingSetMib)} MiB of it in RAM` : ''))
      return null
    },
    async f() {
      const fit = c.pm.checkpointFit()
      if (!fit) return 'no checkpoint line of this build was read, or the ones read were under 2,000 tokens apart: what a checkpoint costs here is not measured'
      let meta
      try {
        meta = readGgufMeta(measured.modelPath)
      } catch (e) {
        return `the GGUF header of ${measured.modelPath} could not be read: ${msg(e)}`
      }
      measured.meta = meta
      const header = checkpointCostFromMeta(meta)
      measured.checkpoint = { baseMib: fit.baseMib, kibPerToken: fit.kibPerToken, headerBaseMib: header.baseMib, headerKibPerToken: header.kibPerToken }
      const cost = c.pm.checkpointCost
      say('f', `a checkpoint costs ${fit.baseMib.toFixed(1)} MiB + ${fit.kibPerToken.toFixed(2)} KiB a token as measured here; the header says ${header.baseMib.toFixed(1)} MiB + ${header.kibPerToken.toFixed(2)} KiB; the launch used ${cost.baseMib.toFixed(1)} MiB + ${cost.kibPerToken.toFixed(2)} KiB (${cost.source})`)
      return null
    },
    async g() {
      const body = buildSideQueryBody({ prompt: `${SUMMARY_TEXT}\n\nSummarise the text above in three sentences.`, maxTokens: 4000, model, offKwargs })
      const r = await postJson(ask, c.provider.getCompletionsUrl(), body, AbortSignal.timeout(30 * 60_000))
      if (!r.ok) return `the side query was refused: ${serverSays(r)}`
      const message = r.data?.choices?.[0]?.message
      const content = typeof message?.content === 'string' ? message.content.trim() : ''
      if (!content) {
        const reasoning = typeof message?.reasoning_content === 'string' ? message.reasoning_content.trim() : ''
        return `the side query's summary came back empty${reasoning ? `, and its text is only in reasoning_content (${reasoning.length} characters): thinking is not off with ${JSON.stringify(body.chat_template_kwargs)}` : ''}`
      }
      measured.sideQuery = { chars: content.length }
      say('g', `the side query's summary is ${content.length} characters of text with thinking off: "${content.slice(0, 120).replace(/\s+/g, ' ')}${content.length > 120 ? '...' : ''}"`)
      return null
    },
  }

  try {
    measured.launch = c.pm.launch()
    measured.modelPath = argAfter(measured.launch.args, '--model')
    if (!measured.modelPath) throw new Error(`the launch names no --model: ${[measured.launch.binary, ...measured.launch.args].join(' ')}`)
    for (const step of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
      if (c.stopped?.()) return { ok: false, step, why: 'interrupted before this step', measured }
      let why
      try {
        why = await steps[step]()
      } catch (e) {
        why = msg(e)
      }
      if (why) return { ok: false, step, why, measured }
    }
    return { ok: true, measured }
  } finally {
    c.pm.onEvalTokPerSec = prevEval
  }
}

export async function main(argv, deps = {}) {
  // A key deps does not have is the production default; a test's deps has every key.
  const pick = (key, make) => { const v = deps[key]; return v === undefined ? make() : v }
  const out = pick('out', () => (line) => console.log(line))
  const err = pick('err', () => (line) => console.error(line))
  const args = parseArgs(argv)
  if (!args) { err(USAGE); return 2 }
  const env = pick('env', () => process.env)
  const processArgv = pick('processArgv', () => process.argv)
  const home = pick('home', () => cyncoHome())
  const guard = pick('guard', () => guardDir(env))
  const now = pick('now', () => () => new Date())
  const refuse = (why) => { err(`${TAG} REFUSED: ${why}`); return 3 }

  // loadConfig reads the environment, so the profile, the eager start and --ctx go in first. The idle unload
  // goes with the lazy switch: a sitting's model must not be unloaded between its steps.
  env.LOCALCODE_PROFILE = args.profile
  delete env.LOCALCODE_LLAMA_LAZY
  delete env.LOCALCODE_LLAMA_IDLE_UNLOAD_MS
  if (args.ctx !== null) env.LOCALCODE_CONTEXT_LENGTH = String(args.ctx)
  // Step (f) reads the server's "created context checkpoint" lines, which b12973 writes only at trace
  // verbosity (4; its default is 3) and b9529 at its default. llama-server reads LLAMA_ARG_LOG_VERBOSITY,
  // and the bootstrap spawns it with this environment; one the shell set is kept (the GPU sitting of
  // slice M2, G3: F282).
  if (env.LLAMA_ARG_LOG_VERBOSITY === undefined) env.LLAMA_ARG_LOG_VERBOSITY = '4'

  let config
  try {
    // resolveProfile first: loadConfig falls back to the defaults when a named profile is not found.
    config = await pick('loadConfig', () => () => { resolveProfile(args.profile); return loadConfig() })()
  } catch (e) {
    return refuse(`profile ${args.profile} could not be loaded: ${msg(e)}`)
  }
  if (config.provider !== 'llama-cpp') return refuse(`profile ${args.profile} runs on ${config.provider}; a qualification measures a model llama-server serves`)
  let found
  try {
    found = await pick('loadDescriptor', () => (cfg, h) => {
      const dir = modelFolderFor(cfg.model ?? 'unknown', requireModelsDir(h), cfg.modelPath)
      return { dir, descriptor: loadModelDescriptor(dir) }
    })(config, home)
  } catch (e) {
    return refuse(`the model's descriptor cannot be used: ${msg(e)}`)
  }
  if (!found.descriptor) return refuse(`no model.yaml in ${found.dir}; a qualification record is kept for a described model only`)
  const descriptor = found.descriptor

  // Every dependency is read before the card is taken, so nothing between the claim and the
  // finally that gives it back can fail on reading one.
  const readGpu = pick('readGpuMemory', () => readGpuMemory)
  const readHost = pick('readHostMemory', () => readHostMemory)
  const readHolders = pick('readGpuHolders', () => readGpuHolders)
  const readMemory = pick('readProcessMemory', () => readProcessMemory)
  const readVersion = pick('readServerVersion', () => readServerVersion)
  const readCommit = pick('commit', () => () => execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf-8', timeout: 10_000, windowsHide: true }))
  const bootstrap = pick('bootstrap', () => (cfg) => bootstrapProvider(cfg))
  const getPm = pick('processManager', () => () => globalThis.__llamaProcessManager)
  const signals = pick('signals', () => process)
  const installJob = pick('installJob', () => installKillOnCloseJob)
  const agenticFixture = pick('agenticFixture', () => loadAgenticFixture(12))
  // The commit the record names is the code that runs, so it is read now, before the card is taken: read after
  // the steps, with the server holding 50 GB of this PC's memory, git ran past its 10 s (the G1 sitting, 2026-12-05).
  let commit
  try {
    commit = String(readCommit()).trim() || 'unknown'
  } catch (e) {
    commit = 'unknown'
    out(`${TAG} the commit of this checkout could not be read (${msg(e)}); the record says unknown`)
  }
  const card = await takeCard({
    profile: args.profile, env, argv: processArgv, guard, port: env.LOCALCODE_PORT || '8081', now,
    readBusy: pick('readBusy', () => () => readGpuBusy(gpuBusyPath(home))),
    writeBusy: pick('writeBusy', () => (info) => writeGpuBusy(info, gpuBusyPath(home))),
    clearBusy: pick('clearBusy', () => () => clearGpuBusy(gpuBusyPath(home))),
    isGpuBusy: pick('isGpuBusy', () => () => isGpuBusy()),
    openBaselines: pick('openBaselines', () => (g) => openBaselines(g)),
  })
  if (!card.ok) return refuse(card.why)

  // From here the card is held. SIGINT or SIGTERM ends the sitting as a failure does: the server
  // stopped, the claim given back, no record; said once, and a second signal adds nothing. Without a
  // handler the runtime would exit at once, before the finally below that gives the card back.
  let interrupted = null
  let wake = () => {}
  const interruption = new Promise((r) => { wake = r })
  const handlers = ['SIGINT', 'SIGTERM'].map((signal) => [signal, () => {
    if (interrupted) return
    interrupted = { signal, code: signal === 'SIGINT' ? 130 : 143 }
    err(`${TAG} interrupted (${signal}): stopping the model server and giving the card back`)
    wake()
  }])
  for (const [signal, handler] of handlers) signals.on(signal, handler)
  // After a signal what the sitting would still say is the stop's own consequence (a request to a
  // server that is gone): it is not said.
  const sayOut = (line) => { if (!interrupted) out(line) }
  const sayErr = (line) => { if (!interrupted) err(line) }

  let started = false
  let pm = null
  let recorded = null
  // The record about to be written ({ file, at }); after a throw the file says whether it was.
  let writing = null
  const sitting = async () => {
    try {
      sayOut(`${TAG} the card is held for this sitting (gpu-busy.json, qualify:${args.profile}, at most ${QUALIFY_CLAIM_MS / 60_000} minutes)`)
      const gpuBefore = await readGpu()
      const hostBefore = await readHost()
      sayOut(`${TAG} before the load the card has ${gpuBefore.freeMib} MiB free of ${gpuBefore.totalMib} (${gpuBefore.source}); this PC has ${mib(hostBefore.totalPhysMib)} MiB of RAM`)
      // As engine/main.ts does (F131): in a kill-on-close job the server dies with this script, a crash
      // or a kill included. A job that cannot be installed is said, and the sitting goes on, as there.
      const job = await installJob()
      sayOut(`${TAG} job object: ${job.installed ? 'installed' : 'not installed'} — ${job.reason}`)
      sayOut(`${TAG} starting ${config.model} on profile ${args.profile}${args.ctx !== null ? ` at --ctx ${args.ctx}` : ''}, eagerly`)
      started = true
      let boot
      try {
        boot = await bootstrap(config)
      } catch (e) {
        sayErr(`${TAG} FAILED at the load: ${msg(e)}`)
        sayErr(`${TAG} no record was written`)
        return 3
      }
      pm = getPm() ?? null
      if (!pm) {
        sayErr(`${TAG} FAILED at the load: the bootstrap left no process manager to measure`)
        sayErr(`${TAG} no record was written`)
        return 3
      }
      const ctx = boot.contextLength

      if (args.loadOnly) {
        const after = await readGpu()
        const holders = await readHolders()
        const pid = pm.serverPid()
        const own = holders ? onCard(holders, pid).own : null
        const free = after.source === 'unavailable' ? 'the card itself could not be read' : `the card has ${after.freeMib} MiB free of ${after.totalMib}`
        sayOut(own
          ? `${TAG} loaded at ${ctx}: ${mib(own.dedicatedMib)} MiB on the card, ${mib(own.sharedMib)} MiB shared; ${free}`
          : `${TAG} loaded at ${ctx}: the server's own share of the card could not be read (${holders ? `no row for pid ${pid}` : 'the counters could not be read'}); ${free}`)
        return 0
      }

      // The build check, after the load and before (a). The record is evidence an unattended run's
      // admission rests on, and it is named for a build: the server's own --version must report that
      // build, or the pass fails here and the record is not touched.
      const binary = pm.launch().binary
      const build = qualificationBuild(descriptor.llamaBuild)
      const version = await readVersion(binary)
      const refusal = buildRefusal({ binaryPath: binary, wanted: build, descriptorFile: descriptor.file, answer: version, pinned: !descriptor.llamaBuild })
      if (refusal) {
        sayErr(`${TAG} FAILED at the build check: ${refusal}; this record would be for build ${build}: ${qualificationPath(home, descriptor.name, build)}`)
        sayErr(`${TAG} no record was written; an earlier record of this model, if there is one, is as it was`)
        return 3
      }
      const serverVersion = serverVersionLine(version)
      sayOut(`${TAG} the server reports build ${parseServerBuild(version.text)} ("${serverVersion}"), the build this record is for`)

      const r = await runSteps({
        provider: boot.provider, pm, config, descriptor, ctx, out: sayOut, gpuBefore,
        readGpuMemory: readGpu, readGpuHolders: readHolders, readProcessMemory: readMemory, agenticFixture,
        stopped: () => interrupted !== null,
      })
      if (!r.ok) {
        sayErr(`${TAG} FAILED at (${r.step}): ${r.why}`)
        sayErr(`${TAG} no record was written; an earlier record of this model, if there is one, is as it was`)
        return 3
      }

      const m = r.measured
      const weightsFile = basename(m.modelPath)
      const weightsBytes = statSync(m.modelPath).size
      const earlier = qualificationFor(home, { model: descriptor.name, build, weightsFile, weightsBytes })
      const prior = 'record' in earlier ? earlier.record : null
      if (!prior && !earlier.missing.startsWith('no record at')) sayOut(`${TAG} the earlier record is not carried over: ${earlier.missing}`)
      // Rows of another launch shape are not kept: what a launch takes on the card beside its context depends on
      // its cache types, its spec type and its shards, so two shapes are never paired.
      const shape = m.memoryRow.shape
      const dropped = (prior?.memory ?? []).filter(r => !sameShape(r.shape, shape))
      if (dropped.length > 0) {
        const whys = [...new Set(dropped.map(r => (r.shape
          ? `measured on a launch of ${shapeText(r.shape)}`
          : 'written before a row kept the shape of its launch')))]
        const one = dropped.length === 1
        sayOut(`${TAG} ${dropped.length} memory ${one ? 'row' : 'rows'} of the earlier record ${one ? 'is' : 'are'} dropped: ${one ? 'it was' : 'they were'} ${whys.join('; ')}, and this launch is of ${shapeText(shape)}`)
      }
      const memory = mergeMemory(prior, m.memoryRow, weightsBytes)
      const record = {
        schema: 1, model: descriptor.name, build, serverVersion, weightsFile, weightsBytes,
        at: now().toISOString(), commit, profile: args.profile,
        // The contexts the kept rows were measured at: a dropped row's context is no longer measured.
        contexts: [...new Set(memory.map(r => r.ctx))].sort((p, q) => p - q),
        launch: [m.launch.binary, ...m.launch.args],
        template: { raises: m.raises },
        toolcalls: m.toolcalls,
        agentic: m.agentic,
        speed: m.speed,
        memory,
        attentionBytesPerToken: attentionFromMemory(memory),
        checkpoint: m.checkpoint,
        sideQuery: m.sideQuery,
        draft: m.draft,
      }
      // Nothing between this look and the write awaits, so a signal cannot fall between them.
      if (interrupted) return interrupted.code
      writing = { file: qualificationPath(home, record.model, record.build), at: record.at }
      const file = writeQualification(home, record)
      recorded = file

      // The files beside the weights that go on the card: the shards, and the vision file when the launch has one.
      const shards = [...(argAfter(m.launch.args, '--shard') ?? '').split(','), argAfter(m.launch.args, '--mmproj') ?? ''].filter(Boolean)
      const shardBytes = shards.reduce((n, p) => n + statSync(p).size, 0)
      const hostBytes = descriptor.hostBytes ?? 0
      const next = nextContext({
        rows: memory,
        weightsOnCardMib: Math.max(0, weightsBytes - hostBytes + shardBytes) / MIB,
        headerBytesPerToken: attentionBytesPerToken(m.meta, { k: config.runtime?.cacheTypeK, v: config.runtime?.cacheTypeV })?.bytesPerToken ?? 0,
        contextNative: descriptor.contextNative ?? m.meta.contextLength,
        hostTotalMib: hostBefore.totalPhysMib,
        hostBytesMib: hostBytes / MIB,
        cost: pm.checkpointCost,
      })
      sayOut(`${TAG} measured at ${record.contexts.join(', ')}; attention memory ${record.attentionBytesPerToken === null ? 'not measured yet (it takes loads at two contexts)' : `${record.attentionBytesPerToken} bytes a token`}`)
      sayOut('stay' in next
        ? `${TAG} next context: stay at ${ctx}: ${next.stay}`
        : `${TAG} next context: --ctx ${next.ctx} with ${next.ctxCheckpoints} checkpoints (${next.why})`)
      sayOut(`${TAG} QUALIFIED: ${file}`)
      return 0
    } catch (e) {
      sayErr(`${TAG} FAILED: ${msg(e)}`)
      sayErr(`${TAG} ${whatWasWritten(writing)}`)
      return 3
    }
  }

  let code
  try {
    // A signal ends the wait for the sitting; the sitting is left where it is (the server it talks
    // to is stopped below), and the process exits when main returns.
    code = await Promise.race([sitting(), interruption])
  } finally {
    // Said only when it goes wrong: a pass ends on its QUALIFIED line.
    if (started) {
      const p = pm ?? getPm()
      if (p) {
        try {
          await p.stop()
        } catch (e) {
          err(`${TAG} the model server could not be stopped: ${msg(e)}`)
        }
      }
    }
    const note = card.release()
    if (note) err(`${TAG} ${note}`)
    for (const [signal, handler] of handlers) signals.off(signal, handler)
  }
  if (interrupted) {
    err(recorded ? `${TAG} the record was written before the signal: ${recorded}` : `${TAG} no record was written`)
    return interrupted.code
  }
  return code
}

// bun sets import.meta.main; node 24 does too. The argv comparison is the fallback for a runtime that
// sets neither, and fileURLToPath is the only correct file:// to Windows path conversion.
const isMain = import.meta.main ?? (process.argv[1] ? resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url)) : false)
if (isMain) {
  main(process.argv.slice(2)).then(c => process.exit(c)).catch(e => { console.error(`[qualify] ${e?.stack ?? e}`); process.exit(1) })
}
