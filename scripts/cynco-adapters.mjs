// scripts/cynco-adapters.mjs: the owner's command for per-request LoRA adapters
// (docs/decisions/2026-12-20-per-request-lora.md). By hand, at a terminal.
//
//   bun --no-install scripts/cynco-adapters.mjs check [<profile>]
//       The registry beside the profile's model, judged as a launch would judge it, with the switch taken as on.
//       Starts nothing, asks no server, writes nothing. Exit 0: at least one adapter would load; 1: none would.
//   bun --no-install scripts/cynco-adapters.mjs status
//       What the running engine says of its adapters (GET /api/models, the desk page's read token): the route's state,
//       why it is not ready, the refused keys and why, and whether the registry on disk is the one the launch read.
//   bun --no-install scripts/cynco-adapters.mjs discover
//       GET /api/models/adapters, as an app sees it (the apps' key).
//   bun --no-install scripts/cynco-adapters.mjs chat <key|neutral> [--user <text>] [--system <text>]
//       One request with the contract's decision schema; prints the receipt or the error.
//   bun --no-install scripts/cynco-adapters.mjs acceptance <keyA> <keyB> [--repeat <n>] [--out <file.json>]
//       The live proof: for each repetition neutral, A, B, A, neutral on fixed probes, then a coding control on the
//       neutral model. Every answer's status, latency and routing; the generation must stay the same throughout (no
//       restart, no reload), and no request may come back routed otherwise than asked. Prints medians and p95 by mode.
//
// The engine is asked at CYNCO_URL (default http://127.0.0.1:9161), on loopback. No token or key is ever printed: they
// are read from their files under the CynCo home and put in a header. Exit codes: 0 done, 1 a finding or a refusal,
// 2 a bad command line.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const USAGE = 'usage: cynco-adapters.mjs check [<profile>] | status | discover | chat <key|neutral> [--user <text>] [--system <text>] | acceptance <keyA> <keyB> [--repeat <n>] [--out <file>]'
const URL_BASE = (process.env.CYNCO_URL || 'http://127.0.0.1:9161').replace(/\/$/, '')
const SCHEMA = { type: 'object', properties: { action: { type: 'string' } }, required: ['action'], additionalProperties: false }
const PROBES = {
  neutral: [{ system: 'Choose a legal action. Return JSON.', user: 'The inn is quiet.' }, { system: 'Choose a legal action. Return JSON.', user: 'A stranger asks for directions to the old mill.' }],
  heldOut: [{ system: 'Choose a legal action. Return JSON.', user: 'The guard says the gate closes at dusk.' }],
  coding: [{ system: 'Answer with JSON whose action is one word.', user: 'Which keyword declares a constant in JavaScript?' }],
}

const arg = (argv, name) => { const i = argv.indexOf(name); return i === -1 ? null : argv[i + 1] ?? null }

async function home() {
  const { cyncoHome } = await import('../engine/paths.js')
  return cyncoHome()
}
async function appsKey() {
  const { heldAppsKey } = await import('../engine/llama/serverKey.js')
  const key = heldAppsKey(await home())
  if (!key) throw new Error("no apps' key in the CynCo home (apps-model.key): the engine makes it at a model server start")
  return key
}

async function check(profile) {
  const { loadConfig } = await import('../engine/config.js')
  const { requireModelsDir } = await import('../engine/paths.js')
  const { resolveModel } = await import('../engine/llama/modelResolver.js')
  const { planAdapters, describeAdapterPlan } = await import('../engine/llama/adapterRegistry.js')
  const config = loadConfig(profile ? { profile } : {})
  const modelPath = resolveModel(config.model ?? 'unknown', requireModelsDir(await home()), config.modelPath, config.modelFile)
  const plan = await planAdapters(modelPath, { env: { LOCALCODE_LLAMA_ADAPTERS: 'on' } })
  console.log(describeAdapterPlan(plan))
  if (plan.state === 'planned') {
    for (const e of plan.registry.entries) console.log(`  loads   ${e.key}  scale ${e.scale}  ${e.file}  ${e.bytes} bytes`)
    for (const r of plan.registry.rejected) console.log(`  refused ${r.key}: ${r.why}`)
    console.log(`  registry ${plan.registry.fingerprint}; base ${plan.registry.baseId}, revision ${plan.registry.revision}`)
  }
  console.log(process.env.LOCALCODE_LLAMA_ADAPTERS === 'on' ? 'the switch is on in this shell' : 'the switch is off in this shell: the engine loads adapters only with LOCALCODE_LLAMA_ADAPTERS=on in its own environment')
  return plan.state === 'planned' && plan.registry.entries.length > 0 ? 0 : 1
}

async function getJson(path, headers) {
  const resp = await fetch(`${URL_BASE}${path}`, { headers, redirect: 'error', signal: AbortSignal.timeout(10_000) })
  return { status: resp.status, body: await resp.json().catch(() => null) }
}

async function status() {
  const { readInferenceToken } = await import('../engine/power/reporter/engineFacts.js')
  const token = readInferenceToken(await home())
  if (!token) throw new Error('no read token in the CynCo home (tokens.json)')
  const r = await getJson('/api/models', { Authorization: `Bearer ${token}` })
  if (r.status !== 200) { console.log(`the engine answered ${r.status}`); return 1 }
  console.log(JSON.stringify(r.body?.adapters ?? { state: 'unknown', why: 'this engine does not report adapters (an engine from before them, or another provider)' }, null, 2))
  return r.body?.adapters?.state === 'ready' ? 0 : 1
}

async function discover() {
  const r = await getJson('/api/models/adapters', { Authorization: `Bearer ${await appsKey()}` })
  console.log(`${r.status} ${JSON.stringify(r.body)}`)
  return r.status === 200 && r.body?.state === 'ready' ? 0 : 1
}

async function ask(key, generation, probe) {
  const body = {
    v: 1, generation, adapterKey: key,
    chat: {
      messages: [{ role: 'system', content: probe.system }, { role: 'user', content: probe.user }],
      max_tokens: 96, temperature: 0.2, stream: false,
      chat_template_kwargs: { enable_thinking: false, reasoning_effort: 'off' },
      response_format: { type: 'json_schema', json_schema: { name: 'decision', strict: true, schema: SCHEMA } },
    },
  }
  const started = performance.now()
  const resp = await fetch(`${URL_BASE}/api/models/adapter-chat`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(180_000),
    headers: { Authorization: `Bearer ${await appsKey()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  return { status: resp.status, body: await resp.json().catch(() => null), ms: Math.round(performance.now() - started) }
}

async function chat(argv) {
  const which = argv[1]
  if (!which) { console.log(USAGE); return 2 }
  const d = await getJson('/api/models/adapters', { Authorization: `Bearer ${await appsKey()}` })
  if (d.body?.state !== 'ready') { console.log(`not ready: ${JSON.stringify(d.body)}`); return 1 }
  const r = await ask(which === 'neutral' ? null : which, d.body.generation, {
    system: arg(argv, '--system') ?? PROBES.neutral[0].system, user: arg(argv, '--user') ?? PROBES.neutral[0].user,
  })
  console.log(`${r.status} in ${r.ms} ms: ${JSON.stringify(r.body)}`)
  return r.status === 200 ? 0 : 1
}

const quantile = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)] : null }

async function acceptance(argv) {
  const [a, b] = [argv[1], argv[2]]
  const repeat = Number(arg(argv, '--repeat') ?? '3')
  if (!a || !b || a === b || !Number.isInteger(repeat) || repeat < 1) { console.log(USAGE); return 2 }
  const first = await getJson('/api/models/adapters', { Authorization: `Bearer ${await appsKey()}` })
  if (first.body?.state !== 'ready') { console.log(`not ready: ${JSON.stringify(first.body)}; ask the engine to load the model first (POST /api/models/load) and enable the registry`); return 1 }
  const { generation, baseId, adapters } = first.body
  for (const k of [a, b]) if (!adapters.some(x => x.key === k)) { console.log(`${k} is not offered: ${adapters.map(x => x.key).join(', ') || 'none'}`); return 1 }
  const runs = []
  const findings = []
  for (let n = 1; n <= repeat; n++) {
    for (const [mode, key] of [['neutral', null], ['A', a], ['B', b], ['A', a], ['neutral', null]]) {
      for (const probe of [...PROBES.neutral, ...PROBES.heldOut]) {
        const r = await ask(key, generation, probe)
        runs.push({ n, mode, key, probe: probe.user, status: r.status, ms: r.ms, routed: r.body?.adapterKey ?? null, scale: r.body?.scale ?? null, content: r.body?.content ?? null, error: r.body?.error?.code ?? null, usage: r.body?.usage ?? null })
        if (r.status !== 200) findings.push(`${mode} "${probe.user}": ${r.status} ${r.body?.error?.code ?? ''}`)
        else if (r.body.adapterKey !== key || r.body.generation !== generation || r.body.baseId !== baseId) findings.push(`${mode}: routed to ${r.body.adapterKey} on ${r.body.generation}, asked ${key} on ${generation}`)
      }
    }
    for (const probe of PROBES.coding) {
      const r = await ask(null, generation, probe)
      runs.push({ n, mode: 'coding control', key: null, probe: probe.user, status: r.status, ms: r.ms, routed: r.body?.adapterKey ?? null, content: r.body?.content ?? null, error: r.body?.error?.code ?? null })
    }
  }
  const last = await getJson('/api/models/adapters', { Authorization: `Bearer ${await appsKey()}` })
  if (last.body?.generation !== generation) findings.push(`the generation changed during the run (${generation} -> ${last.body?.generation}): the server was restarted or reloaded`)
  const byMode = {}
  for (const r of runs.filter(x => x.status === 200)) (byMode[r.mode] ??= []).push(r.ms)
  console.log(`base ${baseId}, generation ${generation} from start to end: ${last.body?.generation === generation}`)
  for (const [mode, ms] of Object.entries(byMode)) console.log(`  ${mode.padEnd(15)} ${String(ms.length).padStart(3)} answers, median ${quantile(ms, 0.5)} ms, p95 ${quantile(ms, 0.95)} ms`)
  const differs = (m1, m2) => runs.filter(r => r.mode === m1).some(r => runs.some(s => s.mode === m2 && s.n === r.n && s.probe === r.probe && s.content !== r.content))
  console.log(`  answers differ between neutral and A on some probe: ${differs('neutral', 'A')}; between A and B: ${differs('A', 'B')} (routing evidence is the receipts; a difference in text is the behavioural sign, not a proof of quality)`)
  for (const f of findings) console.log(`FINDING ${f}`)
  const out = arg(argv, '--out')
  if (out) writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), baseId, generation, repeat, keys: [a, b], runs, findings }, null, 2))
  console.log('the engine log has one [adapter-chat] line a request: prompt tokens evaluated and from cache, which is where the cost of a switch shows')
  return findings.length ? 1 : 0
}

export async function main(argv) {
  try {
    switch (argv[0]) {
      case 'check': return await check(argv[1])
      case 'status': return await status()
      case 'discover': return await discover()
      case 'chat': return await chat(argv)
      case 'acceptance': return await acceptance(argv)
      default: console.log(USAGE); return 2
    }
  } catch (e) {
    console.log(`failed: ${e instanceof Error ? e.message : String(e)}`)
    return 1
  }
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
