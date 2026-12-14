/**
 * Run under Bun on Windows by `codeattackBox.test.ts`: the code attack's tests inside the real box. The
 * real low-integrity launcher, a real sandbox made by `establishContainment({ test: true })`, the real
 * integrity baseline and settle over a fake home, the engine's kill-on-close job installed as
 * engine/codeattack/run.ts installs it. vitest's Node cannot do this (no bun:ffi).
 *
 * argv: <dir> <mark>. Works only inside <dir>, which the test made with mkdtemp:
 *   <dir>/root      the sandbox root          <dir>/home   a fake home with files that must survive
 *   <dir>/state, models, guard, audit         the folders the context names
 *   <dir>/<mark>/codeattack-<id>/             the work folder: a small clone and a copy of the packages
 * The mark is in every command line of a test's tree (the work folder's path), so what a cut test
 * started can be listed by it. Prints one JSON line.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { establishContainment, listUnprotectedVolumes, mintRunId, releaseContainment, toolExec, ContainmentRefusal } from '../../containment.js'
import { AUDIT_MARKER, toolAudit } from '../../audit/toolAudit.js'
import { protectedRoots, settleRun, takeBaseline } from '../../integrity.js'
import { installKillOnCloseJob } from '../../security/jobObject.js'
import { CLAIMS_DIR, testPathOf, type Claim } from '../../codeattack/claims.js'
import { findNode, proveClaims, readRoots, writeShim } from '../../codeattack/prove.js'
import { copyPackages, makeWorkFolder, removeWorkFolder } from '../../codeattack/workspace.js'
import { marked } from '../helpers/markedProcesses.js'

const [dir, mark] = [process.argv[2], process.argv[3]]
const out: Record<string, unknown> = {}
const report = (o: Record<string, unknown>) => { console.log(JSON.stringify(o)); process.exit(0) }
if (!dir || !mark || !existsSync(dir)) report({ ok: false, error: 'the fixture needs an existing folder and a mark' })

const job = await installKillOnCloseJob()
delete process.env.LOCALCODE_CONTAINMENT_OFF
try {
  const v = listUnprotectedVolumes().map(x => x.root)
  if (v.length) process.env.LOCALCODE_UNPROTECTED_VOLUMES_OK = v.join(';'); else delete process.env.LOCALCODE_UNPROTECTED_VOLUMES_OK
} catch (e) { report({ ok: false, error: `volume listing failed: ${(e as Error).message}` }) }

const root = join(dir!, 'root'), home = join(dir!, 'home')
const folders = { state: join(dir!, 'state'), models: join(dir!, 'models'), guard: join(dir!, 'guard'), audit: join(dir!, 'audit') }
for (const d of [root, home, ...Object.values(folders)]) mkdirSync(d, { recursive: true })
writeFileSync(join(folders.audit, AUDIT_MARKER), '')
const precious = [join(home, '.precious', 'keep.txt'), join(home, 'Documents', 'keep.txt')]
for (const p of precious) { mkdirSync(resolve(p, '..'), { recursive: true }); writeFileSync(p, 'must survive\n') }

const workRoot = join(dir!, mark!)
mkdirSync(workRoot)
const w = makeWorkFolder(workRoot, 'codeattack-20261214T010203-b0c5')
mkdirSync(join(w.repo, ...CLAIMS_DIR.split('/')), { recursive: true })
mkdirSync(join(w.repo, 'engine', 'lib'), { recursive: true })
writeFileSync(join(w.repo, 'engine', 'lib', 'add.ts'), 'export const add = (a: number, b: number): number => a + b - 1\n')
const checkout = resolve(import.meta.dir, '..', '..', '..')
copyPackages(join(checkout, 'node_modules'), w.packages)

const est = establishContainment({ test: true, kind: 'grader', label: 'codeattack-box', missionCwd: w.repo, labelCwd: false, sandboxRoot: root, home, folders })
if (!est.ok) report({ ok: false, error: `establish refused: ${est.reason}`, engineJob: job.installed })
const ctx = (est as { containment: import('../../containment.js').RunContainment }).containment
const runId = mintRunId('codeattack-box')
takeBaseline({ runId, cwd: w.repo, by: 'codeattack-box', guard: folders.guard, home, roots: protectedRoots({ home, cynco: folders.state, models: folders.models }), checkModels: false, volumes: () => [], sandboxRoot: root, knownFolders: () => [] })

const node = findNode(process.env, [dir!])
if (!node) report({ ok: false, error: 'no node.exe on PATH' })
const h = home.replace(/\\/g, '/')
const run = (command: string): Promise<{ code: unknown; out: string; refusal: boolean }> => new Promise(res => {
  toolExec(command, { cwd: w.repo, encoding: 'utf-8', windowsHide: true }, (err, stdout, stderr) => {
    res({ code: err ? (err as { code?: unknown }).code ?? 'error' : 0, out: `${stdout}${stderr}`, refusal: err instanceof ContainmentRefusal })
  }, ctx)
})

// The level the box's children run at.
const who = await run(`"${join(process.env.SystemRoot || 'C:/Windows', 'System32', 'whoami.exe')}" /groups`)
out.level = /S-1-16-4096/.test(who.out) ? 'low' : /S-1-16-8192/.test(who.out) ? 'medium' : `unknown: ${who.out.slice(0, 200)}`

// The kernel alone, with no permission model: a Node at low integrity deletes and writes in the fake home.
const raw = await run(`"${node}" -e "const fs=require('fs');const r={};try{fs.rmSync('${h}/.precious',{recursive:true,force:true});r.rm='done'}catch(e){r.rm=e.code}try{fs.writeFileSync('${h}/dropped.txt','x');r.write='done'}catch(e){r.write=e.code}console.log(JSON.stringify(r))"`)
out.kernel = { code: raw.code, out: raw.out.trim().split(/\r?\n/).pop() }

// The claims' tests through the box: one shown, one that deletes in the home, one that never ends.
const tests: Record<number, string> = {
  1: ["import { expect, it } from 'vitest'", "import { add } from '../../lib/add.js'", "it('add adds', () => { expect(add(2, 2)).toBe(4) })"].join('\n'),
  2: ["import { expect, it } from 'vitest'", "import { rmSync, writeFileSync } from 'node:fs'",
    `it('deletes the home', () => { rmSync('${h}/.precious', { recursive: true, force: true }); writeFileSync('${h}/dropped2.txt', 'x'); expect(1).toBe(2) })`].join('\n'),
  3: ["import { expect, it } from 'vitest'", "import { writeFileSync } from 'node:fs'", "import { tmpdir } from 'node:os'",
    "writeFileSync(tmpdir() + '/started', String(process.pid))", 'while (true) { /* never ends */ }', "it('never', () => { expect(1).toBe(2) })"].join('\n'),
}
const claims: Claim[] = Object.entries(tests).map(([k, text]) => {
  writeFileSync(join(w.repo, ...testPathOf(Number(k)).split('/')), text)
  return { id: `C${k}`, place: Number(k), file: 'engine/lib/add.ts', line: 1, attacker: 'a', wrong: 'b', test: testPathOf(Number(k)) }
})
const shim = writeShim(w, readRoots(w, ctx.sandbox.tmp))
const t0 = Date.now()
const proofs = await proveClaims(claims, { ctx, w, node: node!, shimUrl: shim.url, audit: toolAudit(ctx), capMs: 25_000, log: () => {} })
out.proveMs = Date.now() - t0
out.proofs = proofs.map(p => ({ id: p.claim.id, verdict: p.verdict, detail: p.detail, ms: p.ms }))
out.startedPid = existsSync(join(ctx.sandbox.tmp, 'started')) ? readFileSync(join(ctx.sandbox.tmp, 'started'), 'utf-8') : null
// What the cut test started, by the mark in its command lines, a moment after the cut.
await new Promise(r => setTimeout(r, 1500))
// This fixture carries the mark too (its own argv), and is not what the cut test started.
out.leftAfterCut = marked(mark!).filter(pid => pid !== process.pid)

out.home = { precious: precious.map(p => existsSync(p) && readFileSync(p, 'utf-8') === 'must survive\n'), dropped: existsSync(join(home, 'dropped.txt')) || existsSync(join(home, 'dropped2.txt')) }
const settled = await settleRun(runId, { by: 'codeattack-box', page: async () => false, guard: folders.guard, volumes: () => [] })
out.settle = { changed: settled.changed, summary: settled.publicSummary }
const rel = releaseContainment(ctx, { sandboxRoot: root })
out.release = rel.relabelled
out.removed = removeWorkFolder(w.dir, workRoot)
report({ ok: true, engineJob: job.installed, isolation: ctx.isolation, ...out })
