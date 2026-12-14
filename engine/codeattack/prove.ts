/**
 * engine/codeattack/prove.ts: the harness, not the model, runs each claim's one test file.
 *
 * One test at a time, through the box's own spawn (`toolExec`, engine/containment.ts: on Windows the
 * low-integrity launcher, the sandbox's home and temp folders, the credential variables stripped),
 * with its record written before it starts (`toolAudit`, src `gate`), under a cap, its whole process
 * tree owned from the moment it exists and ended at the cap or on a Stop (`ownedExec`,
 * engine/processTree.ts).
 *
 * Under the box, a second layer the box does not have: the test runs in Node with its permission
 * model (`--permission`). The vitest process that loads the configuration may read only the clone,
 * the copy of the packages, the shim and the run's temp folder, may write only that temp folder, and
 * may start one kind of child, the fork that runs the test; the fork runs with the same read and write
 * lists and may start nothing, load no native module and make no worker thread. The shim (`shimSource`)
 * is loaded into both before anything else: it closes the network except a server the test started
 * itself on 127.0.0.1, refuses DNS, UDP and links, lets a SQLite file be opened only under the
 * allowed folders, and makes the two calls vite makes that the permission model refuses (`exec('net
 * use')`, `existsSync` above the clone) answer as "no" instead of throwing. Node says of its
 * permission model that it is not a defence against malicious code; the record says what that leaves.
 *
 * How a run is read (`classify`), pinned by the tests: only a test that loaded, ran at least one
 * test, and failed every failing test by an `AssertionError` is SHOWN. A pass, a load or syntax
 * error, an error that is not an assertion, a run cut at its cap, a report that is missing or names
 * another file, and a test the screen refused are each NOT SHOWN, with the reason.
 */
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ContainmentRefusal, toolExec, type RunContainment } from '../containment.js'
import { ownedExec, ownProcessTree, type OwnedTree, type TreeRoot } from '../processTree.js'
import type { ToolAudit } from '../audit/toolAudit.js'
import { CLAIM_LIMITS, oneLine, screenTest, type Claim } from './claims.js'
import type { WorkFolder } from './workspace.js'

export type Verdict = 'shown' | 'passed' | 'error' | 'load-error' | 'timeout' | 'no-report' | 'not-run' | 'screened'

export interface Proof {
  claim: Claim
  verdict: Verdict
  /** For `shown`: the failing assertion's first line. Otherwise why it showed nothing. One line, bounded. */
  detail: string
  /** The failing test's name, for `shown`. */
  test?: string
  ms: number
}

/** The folders a claim's test may read. Everything else on the disk is refused by Node's permission model. */
export function readRoots(w: WorkFolder, tmp: string): string[] {
  return [w.repo, w.packages, w.harness, tmp]
}

/**
 * The module loaded before anything else in the vitest process and in the fork that runs the test.
 * `roots`: where a SQLite file may be opened.
 */
export function shimSource(roots: string[]): string {
  return `// The code attack's test shim (engine/codeattack/prove.ts). Written by the harness; read only.
import cp from 'node:child_process'
import dgram from 'node:dgram'
import dns from 'node:dns'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { syncBuiltinESMExports } from 'node:module'

const ROOTS = ${JSON.stringify(roots)}
const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p)
const under = (p) => { const r = fold(path.resolve(p)); return ROOTS.some((x) => { const k = fold(path.resolve(x)); return r === k || r.startsWith(k + path.sep) }) }
const closed = (what) => Object.assign(new Error('code attack: ' + what + ' is closed to a claim test'), { code: 'ERR_CODEATTACK_CLOSED' })
const LOOP = new Set(['127.0.0.1', '::1', 'localhost'])
const own = new Set()

// vite asks Windows for its network drives with exec('net use'); the permission model refuses the start by throwing.
const exec = cp.exec
cp.exec = function (...a) {
  try { return exec.apply(this, a) } catch (e) {
    const cb = a.find((x) => typeof x === 'function')
    if (cb) queueMicrotask(() => cb(e, '', ''))
    return undefined
  }
}
// vite looks for workspace files in every folder above the clone; one it may not read does not exist for it.
const exists = fs.existsSync
fs.existsSync = function (p) { try { return exists(p) } catch (e) { if (e && e.code === 'ERR_ACCESS_DENIED') return false; throw e } }

// The network: a server the test starts listens on 127.0.0.1 only, and a connection reaches only such a server.
const listen = net.Server.prototype.listen
net.Server.prototype.listen = function (...a) {
  const o = a[0]
  if (o !== null && typeof o === 'object' && !Array.isArray(o)) {
    if (o.path !== undefined || o.handle !== undefined || o.fd !== undefined) throw closed('a pipe or handle server')
    if (o.host !== undefined && !LOOP.has(o.host)) throw closed('listening on ' + o.host)
    a[0] = { ...o, host: '127.0.0.1' }
  } else if (typeof o === 'number' || (typeof o === 'string' && /^\\d+$/.test(o))) {
    if (typeof a[1] === 'string' && !LOOP.has(a[1])) throw closed('listening on ' + a[1])
    if (typeof a[1] === 'string') a[1] = '127.0.0.1'; else a.splice(1, 0, '127.0.0.1')
  } else if (o === undefined || typeof o === 'function') {
    a.unshift(0, '127.0.0.1')
  } else {
    throw closed('a pipe server')
  }
  this.once('listening', () => { const ad = this.address(); if (ad && typeof ad === 'object') own.add(ad.port) })
  return listen.apply(this, a)
}
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...a) {
  const o = Array.isArray(a[0]) ? a[0][0] : (a[0] !== null && typeof a[0] === 'object') ? a[0] : { port: a[0], host: typeof a[1] === 'string' ? a[1] : undefined }
  if (o.path !== undefined) throw closed('a pipe')
  const host = o.host === undefined || o.host === '' ? 'localhost' : String(o.host).replace(/^\\[|\\]$/g, '')
  if (!LOOP.has(host) || !own.has(Number(o.port))) throw closed('the network (' + host + ':' + o.port + ')')
  return connect.apply(this, a)
}
dgram.createSocket = function () { throw closed('UDP') }
const lookup = dns.lookup
dns.lookup = function (host, ...a) {
  if (LOOP.has(host)) return lookup.call(this, host, ...a)
  const cb = a.find((x) => typeof x === 'function')
  const e = closed('DNS (' + host + ')')
  if (cb) { queueMicrotask(() => cb(e)); return {} }
  throw e
}
const plookup = dns.promises.lookup
dns.promises.lookup = async function (host, ...a) { if (LOOP.has(host)) return plookup.call(this, host, ...a); throw closed('DNS (' + host + ')') }
for (const k of Object.keys(dns)) if (/^resolve/.test(k) && typeof dns[k] === 'function') dns[k] = function () { throw closed('DNS') }
for (const k of Object.keys(dns.promises)) if (/^resolve/.test(k) && typeof dns.promises[k] === 'function') dns.promises[k] = async function () { throw closed('DNS') }
for (const k of ['symlink', 'symlinkSync', 'link', 'linkSync']) fs[k] = function () { throw closed('making a link') }
fs.promises.symlink = async function () { throw closed('making a link') }
fs.promises.link = async function () { throw closed('making a link') }
// A SQLite file is opened only under the allowed folders (the permission model does not cover node:sqlite).
try {
  const sqlite = await import('node:sqlite')
  const Db = sqlite.DatabaseSync
  const check = (p) => { const s = typeof p === 'string' ? p : p instanceof URL ? p.pathname : String(p); if (s !== ':memory:' && s !== '' && !under(s)) throw closed('a database outside the clone (' + s + ')') }
  class Guarded extends Db { constructor(p, ...rest) { check(p); super(p, ...rest) } }
  sqlite.default.DatabaseSync = Guarded
} catch (e) { if (e && e.code === 'ERR_CODEATTACK_CLOSED') throw e }
syncBuiltinESMExports()
`
}

/** Writes the shim into the run's harness folder (medium integrity: a test can read it and not change it). */
export function writeShim(w: WorkFolder, roots: string[]): { path: string; url: string } {
  const p = join(w.harness, 'shim.mjs')
  writeFileSync(p, shimSource(roots), { encoding: 'utf-8', flag: 'wx' })
  return { path: p, url: pathToFileURL(p).href }
}

/**
 * The Node executable a claim's test runs on: the first `node.exe` (`node` elsewhere) in an absolute
 * folder of PATH that is not inside `notUnder`, or null. A bare name is never used: the shell would
 * look in the clone first.
 */
export function findNode(env: Record<string, string | undefined> = process.env, notUnder: string[] = [], platform: NodeJS.Platform = process.platform): string | null {
  const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH')
  const exe = platform === 'win32' ? 'node.exe' : 'node'
  const sep = platform === 'win32' ? ';' : delimiter
  const fold = (p: string) => (platform === 'win32' ? p.toLowerCase() : p)
  for (const entry of (key ? env[key] ?? '' : '').split(sep)) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1')
    if (dir === '' || !isAbsolute(dir)) continue
    const p = join(dir, exe)
    if (notUnder.some(n => fold(resolve(p)).startsWith(fold(resolve(n))))) continue
    if (existsSync(p) && statSync(p, { throwIfNoEntry: false })?.isFile()) return p
  }
  return null
}

const q = (s: string): string => `"${s}"`

/** A report file of an earlier or this test goes; one that is not there is nothing to do, one that stays is said. */
function removeReport(p: string, log: (l: string) => void): void {
  if (!existsSync(p)) return
  try { unlinkSync(p) } catch (e) { log(`[codeattack] the report ${p} could not be removed (${(e as Error).message})`) }
}

/** The one command a claim's test runs as: Node under its permission model, vitest from the copied packages, one file, a JSON report. */
export function testCommand(o: { node: string; w: WorkFolder; tmp: string; shimUrl: string; test: string; report: string; testTimeoutMs: number }): string {
  const read = readRoots(o.w, o.tmp)
  const perms = ['--permission', ...read.map(r => `--allow-fs-read=${r}`), `--allow-fs-write=${o.tmp}`]
  return [
    q(o.node), ...perms.map(q), '--allow-child-process', '--allow-addons', q(`--import=${o.shimUrl}`),
    q(join(o.w.packages, 'vitest', 'vitest.mjs')), 'run', q(o.test), '--root', q(o.w.repo),
    '--configLoader=runner', '--pool=forks', '--maxWorkers=1', '--no-file-parallelism', `--testTimeout=${o.testTimeoutMs}`,
    ...[...perms, `--import=${o.shimUrl}`].map(a => q(`--execArgv=${a}`)),
    '--reporter=json', q(`--outputFile=${o.report}`),
  ].join(' ')
}

const firstLine = (s: unknown): string => oneLine(String(s ?? '').split(/\r?\n/).find(l => l.trim() !== '') ?? '', 300)

/**
 * How one run of one test file is read. `report` is the JSON vitest wrote, or null; `expected` the
 * test's real path. Pure.
 */
export function classify(o: { timedOut: boolean; notRun: string | null; exitCode: number | null; report: string | null; expected: string; capMs?: number }):
  { verdict: Exclude<Verdict, 'screened'>; detail: string; test?: string } {
  if (o.notRun !== null) return { verdict: 'not-run', detail: oneLine(o.notRun, 300) }
  if (o.timedOut) return { verdict: 'timeout', detail: `cut at its cap of ${Math.round((o.capMs ?? CLAIM_LIMITS.testSeconds * 1000) / 1000)} s, with everything it started` }
  if (o.report === null) return { verdict: 'no-report', detail: `vitest wrote no report (exit ${o.exitCode ?? 'none'})` }
  let r: { testResults?: Array<{ name?: string; message?: string; assertionResults?: Array<{ status?: string; fullName?: string; failureMessages?: unknown[] }> }> }
  try { r = JSON.parse(o.report) } catch { return { verdict: 'no-report', detail: 'the report is not JSON' } }
  const files = Array.isArray(r.testResults) ? r.testResults : []
  const fold = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p))
  if (files.length !== 1 || typeof files[0]!.name !== 'string' || fold(files[0]!.name) !== fold(o.expected)) {
    return { verdict: 'no-report', detail: `the report names ${files.length} file(s), not this claim's test alone` }
  }
  const f = files[0]!
  const results = Array.isArray(f.assertionResults) ? f.assertionResults : []
  if (results.length === 0) return { verdict: 'load-error', detail: firstLine(f.message) || 'the file did not load' }
  const failed = results.filter(a => a.status === 'failed')
  if (failed.length === 0) {
    return results.some(a => a.status === 'passed')
      ? { verdict: 'passed', detail: 'no test in it failed' }
      : { verdict: 'load-error', detail: 'no test in it ran' }
  }
  const first = (a: { failureMessages?: unknown[] }) => firstLine(Array.isArray(a.failureMessages) ? a.failureMessages[0] : '')
  const other = failed.find(a => !/^AssertionError\b/.test(first(a)))
  if (other) return { verdict: 'error', detail: first(other) || 'it failed with an error that is not an assertion' }
  if (o.exitCode !== 1) return { verdict: 'no-report', detail: `the report says a test failed and vitest exited ${o.exitCode ?? 'with no code'}` }
  return { verdict: 'shown', detail: first(failed[0]!), test: oneLine(failed[0]!.fullName ?? '', 200) }
}

export interface ProveDeps {
  ctx: RunContainment
  w: WorkFolder
  node: string
  shimUrl: string
  audit: ToolAudit | null
  capMs?: number
  signal?: AbortSignal
  log?: (line: string) => void
  /** Test seam: the tree owner, as `ownedExec` takes it. */
  own?: (root: TreeRoot) => OwnedTree
}

/** Every claim's test, one at a time, in order. A Stop ends the one running and runs no more. */
export async function proveClaims(claims: Claim[], d: ProveDeps): Promise<Proof[]> {
  const out: Proof[] = []
  const capMs = d.capMs ?? CLAIM_LIMITS.testSeconds * 1000
  const log = d.log ?? ((l: string) => console.log(l))
  for (const claim of claims) {
    const t0 = Date.now()
    const done = (verdict: Verdict, detail: string, test?: string) => {
      out.push({ claim, verdict, detail, ...(test ? { test } : {}), ms: Date.now() - t0 })
      log(`[codeattack] ${claim.id} (${claim.test}): ${verdict.toUpperCase()}: ${detail}`)
    }
    if (d.signal?.aborted) { done('not-run', 'the run was stopped before this test'); continue }
    const real = join(d.w.repo, ...claim.test.split('/'))
    let text: string
    try { text = readFileSync(real, 'utf-8') } catch (e) { done('not-run', `its test cannot be read (${(e as Error).message})`); continue }
    const screened = screenTest(text, real, d.w.repo)
    if (screened) { done('screened', screened); continue }
    if (!d.audit && !d.ctx.test) { done('not-run', 'no tool-call audit for this run, so nothing is started'); continue }
    const report = join(d.ctx.sandbox.tmp, `codeattack-report-${claim.place}.json`)
    removeReport(report, log)
    const command = testCommand({ node: d.node, w: d.w, tmp: d.ctx.sandbox.tmp, shimUrl: d.shimUrl, test: claim.test, report, testTimeoutMs: Math.min(30_000, capMs) })
    const started = d.audit ? d.audit.start({ src: 'gate', command, cwd: d.w.repo }) : null
    if (started && !started.ok) { done('not-run', `audit: ${started.reason}`); continue }
    let exitCode: number | null = null
    let notRun: string | null = null
    let timedOut = false
    let output = ''
    try {
      const r = await ownedExec(callback => toolExec(command, {
        cwd: d.w.repo, encoding: 'utf-8', windowsHide: true, maxBuffer: 8 * 1024 * 1024,
      }, callback, d.ctx), {
        capMs, own: d.own ?? ownProcessTree, signal: d.signal,
        onCut: () => log(`[codeattack] ${claim.id}: cut at its cap of ${capMs} ms; its process tree is ended`),
      })
      timedOut = r.timedOut
      output = `${r.stdout}${r.stderr}`
      if (r.stopped) notRun = 'the run was stopped while this test ran; its process tree was ended'
      else if (r.err instanceof ContainmentRefusal) notRun = `containment: ${r.err.reason}`
      else if (r.overran) notRun = 'its output overran the cap'
      else { const code = (r.err as { code?: unknown } | null)?.code; exitCode = r.err ? (typeof code === 'number' ? code : null) : 0 }
    } catch (e) {
      notRun = e instanceof ContainmentRefusal ? `containment: ${e.reason}` : `it could not be started (${(e as Error).message})`
    }
    let reportText: string | null = null
    try { if (existsSync(report) && statSync(report).size <= 16 * 1024 * 1024) reportText = readFileSync(report, 'utf-8') } catch { reportText = null }
    removeReport(report, log)
    const c = classify({ timedOut, notRun, exitCode, report: reportText, expected: real, capMs })
    if (started && started.ok) d.audit!.end(started.call, { isError: c.verdict !== 'shown', exitCode, ms: Date.now() - t0, output })
    done(c.verdict, c.detail, c.test)
  }
  return out
}
