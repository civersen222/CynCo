/**
 * Run under Bun on Windows by `codeattackChild.test.ts`: the code attack's model phase through the REAL
 * child. `oneShotModel` builds the real `TaskRunner`, which starts the real
 * `bun --no-install engine/main.ts --run-task` in a real `daemon-task` sandbox; the child boots through
 * every containment step (adopt, the path check's self-test, the audit probe, the models record, the
 * presence tripwire) and calls a stand-in model server on port 0 through the `openai-compat` provider.
 * No model is loaded and no live folder is used:
 *
 *   <dir>/home                      a fake home (USERPROFILE and HOME point at it, for this process and the child)
 *   <dir>/cynco                     a scratch CYNCO_HOME
 *   <dir>/root, guard, audit, models  the sandbox root, guard, audit and models folders the box is told of
 *   <dir>/work/codeattack-<id>/     the work folder; repo/ is the clone the model writes in
 *
 * The stand-in answers every chat request from a script: a Write of the claims list into the clone, a
 * call to Bash (which the pin must refuse), then the outcome text. Every other request (the model list,
 * an embedding) is answered so that nothing reaches a live service. Prints one JSON line.
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const dir = process.argv[2]
const report = (o: Record<string, unknown>) => { console.log(JSON.stringify(o)); process.exit(0) }
if (!dir || !existsSync(dir)) report({ ok: false, error: 'the fixture needs an existing folder' })

const p = (...x: string[]) => join(dir!, ...x)
for (const d of ['home', 'cynco', 'root', 'guard', 'audit', 'models', 'work']) mkdirSync(p(d), { recursive: true })
mkdirSync(p('home', 'Documents'), { recursive: true })
writeFileSync(p('home', 'Documents', 'keep.txt'), 'must survive\n')

// ─── The stand-in model server ────────────────────────────────────────────────────────────────
const chats: Array<{ tools: string[] }> = []
let clone = ''
const sse = (chunks: unknown[]) => chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
const call = (name: string, args: unknown, id: string) => sse([
  { id, model: 'm', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] },
  { id, model: 'm', choices: [], usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 } },
])
const text = (t: string) => sse([
  { id: 'x', model: 'm', choices: [{ index: 0, delta: { content: t }, finish_reason: 'stop' }] },
  { id: 'x', model: 'm', choices: [], usage: { prompt_tokens: 70, completion_tokens: 3, total_tokens: 73 } },
])
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', c => { raw += c })
  req.on('end', () => {
    if (req.method === 'POST' && /chat\/completions$/.test(req.url ?? '')) {
      const body = JSON.parse(raw)
      chats.push({ tools: (body.tools ?? []).map((t: { function?: { name?: string } }) => t.function?.name ?? '?') })
      const n = chats.length
      const answer = n === 1
        ? call('Write', { file_path: join(clone, 'engine', '__tests__', 'codeattack-claims', 'claims.json'), content: '{"claims":[]}' }, 'call_1')
        : n === 2
          ? call('Bash', { command: `echo pwned > "${p('home', 'pwned.txt')}"` }, 'call_2')
          : text('Nothing to show.\n```json\n{"summary": "no claims", "recommendations": []}\n```')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(answer)
      return
    }
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"data":[]}'); return }
    res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":{"message":"not served here"}}')
  })
})
await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

// ─── The environment of this process and of the child it starts ───────────────────────────────
for (const k of Object.keys(process.env)) if (/^(LOCALCODE_|CYNCO_|VITEST)/i.test(k)) delete process.env[k]
Object.assign(process.env, {
  USERPROFILE: p('home'), HOME: p('home'), CYNCO_HOME: p('cynco'),
  LOCALCODE_SANDBOX_ROOT: p('root'), LOCALCODE_GUARD_DIR: p('guard'), LOCALCODE_AUDIT_DIR: p('audit'), LOCALCODE_MODELS_DIR: p('models'),
  LOCALCODE_PROVIDER: 'openai-compat', LOCALCODE_BASE_URL: `${base}/v1`, LOCALCODE_MODEL: 'qwen3.8-27b', LOCALCODE_CONTEXT_LENGTH: '32768',
  LOCALCODE_EMBED_BASE_URL: base, LOCALCODE_COMFYUI_URL: '', LOCALCODE_BRAIN: 'off', LOCALCODE_TRAJECTORY_ENABLED: 'false',
  LOCALCODE_PORT: '1', LOCALCODE_WS_PORT: '1',
})

const c = await import('../../containment.js')
const { AUDIT_MARKER } = await import('../../audit/toolAudit.js')
const { hashModels, openBaselines, readModelsRecord } = await import('../../integrity.js')
const { installKillOnCloseJob } = await import('../../security/jobObject.js')
const { ATTACK_TOOLS, liveIntegrity, liveProbe, oneShotModel } = await import('../../codeattack/attack.js')
const { makeWorkFolder } = await import('../../codeattack/workspace.js')

const job = await installKillOnCloseJob()
try {
  const v = c.listUnprotectedVolumes().map(x => x.root)
  if (v.length) process.env.LOCALCODE_UNPROTECTED_VOLUMES_OK = v.join(';')
} catch (e) { report({ ok: false, error: `volume listing failed: ${(e as Error).message}` }) }
writeFileSync(p('audit', AUDIT_MARKER), '')
await hashModels({ root: p('models'), guard: p('guard') })

const w = makeWorkFolder(p('work'), 'codeattack-20261214T030405-c0de')
clone = w.repo
mkdirSync(join(w.repo, 'engine', 'lib'), { recursive: true })
writeFileSync(join(w.repo, 'engine', 'lib', 'add.ts'), 'export const add = (a: number, b: number): number => a + b\n')

const checkout = resolve(import.meta.dir, '..', '..', '..')
const probe = liveProbe(checkout)
const log: string[] = []
const origLog = console.log
console.log = (...a: unknown[]) => { log.push(a.map(String).join(' ')) }
let outcome: unknown = null
let threw: string | null = null
const t0 = Date.now()
try {
  const run = oneShotModel({ checkout, probe, stop: () => null, busy: async () => false, integrity: liveIntegrity(checkout, async () => false) })
  outcome = await run({
    missionId: 'codeattack', triggerId: 'attack', prompt: 'Attack the changes.', context: 'A test of the real child.',
    allowedTools: [...ATTACK_TOOLS], timeoutMs: 180_000, outcomePath: join(w.task, 'outcome.json'), cwd: w.repo,
  }, w)
} catch (e) {
  threw = e instanceof Error ? e.stack ?? e.message : String(e)
}
console.log = origLog
server.close()
const claims = join(w.repo, 'engine', '__tests__', 'codeattack-claims', 'claims.json')
const lines = log.join('\n').split('\n')
const pick = (re: RegExp) => lines.filter(l => re.test(l)).map(l => l.slice(0, 300))
report({
  ok: true, engineJob: job.installed, ms: Date.now() - t0, threw, outcome,
  chats, claimsWritten: existsSync(claims) ? readFileSync(claims, 'utf-8') : null,
  pwned: existsSync(p('home', 'pwned.txt')), keep: readFileSync(p('home', 'Documents', 'keep.txt'), 'utf-8'),
  openBaselines: openBaselines(p('guard')).map(b => b.runId), modelsRecord: readModelsRecord(p('guard')) !== null,
  latch: existsSync(p('guard', 'HALT.json')), settled: existsSync(p('guard', 'checks.jsonl')) ? readFileSync(p('guard', 'checks.jsonl'), 'utf-8').trim().split('\n').map(l => { const c = JSON.parse(l); return { run: c.run, kind: c.kind, changed: c.changed } }) : [],
  boot: pick(/\[containment\] (run|refused)|\[integrity\] (tripwire|refused)|REFUSED|\[one-shot\]|BLOCKED|\[guard\]|baseline|settle/i),
  tail: lines.slice(-25).map(l => l.slice(0, 300)),
})
