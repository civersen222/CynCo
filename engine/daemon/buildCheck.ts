/**
 * engine/daemon/buildCheck.ts: once a day, is the llama.cpp build a served model runs on behind the newest one?
 * When it is and something this PC uses changed between the two, one system notice says what, with what speaks for
 * and against, and asks (`engine/notices.ts`; the words are `buildNotice.ts`). The owner asked for it on 2026-12-14.
 *
 * It asks and nothing else: it downloads no build, edits no descriptor, starts no qualification and loads no model.
 * What it runs here: `<bin*>/llama-server --version` for each installed build (its tree owned and capped,
 * `readServerVersion`) and one `nvidia-smi` query. What leaves this PC: GET requests to GitHub's public API for
 * ggml-org/llama.cpp (the releases, the published security advisories, and the newest build's own commit list),
 * with no token, a generic User-Agent, and neither the installed build nor anything else of this PC in them. The
 * changes between the two builds are the first (newest - installed) commits of that list, because llama.cpp
 * numbers a build by the length of its history; the next commit must be the one the installed binary names, or
 * the list is not used.
 *
 * Switched off with LOCALCODE_BUILD_CHECK=off. The daemon calls `buildCheckOnceADay` from its hourly housekeeping.
 * By hand: `bun --no-install engine/daemon/buildCheck.ts --print` prints the notice and writes nothing; without
 * `--print` it is kept, as the daemon's run would. Design: docs/decisions/2026-12-14-system-notices-and-build-check.md.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../config.js'
import { LLAMA_CPP_BUILD, LLAMA_SERVER_BINARY } from '../llama/binaryManager.js'
import { parseServerBuild, readServerVersion, serverVersionLine, type VersionAnswer } from '../llama/buildVersion.js'
import { readGgufMeta } from '../llama/gguf.js'
import { loadModelDescriptor, modelFolderFor } from '../llama/modelDescriptor.js'
import { modelRows, type ModelRow } from '../llama/modelList.js'
import { resolveModel } from '../llama/modelResolver.js'
import { buildServerArgs } from '../llama/processManager.js'
import { readServingChoice } from '../llama/servingChoice.js'
import { listNotices, postNotice, withdrawNotice, type NoticeInput } from '../notices.js'
import { cyncoHome, requireModelsDir } from '../paths.js'
import { runSmi } from '../power/reporter/gpu.js'
import { listProfiles } from '../profiles/loader.js'
import { buildNotice, cudaAsset, newAdvisories, type Advisory, type BuildFacts, type Commit, type Release, type ServedModel } from './buildNotice.js'

const DAY_MS = 86_400_000
/** Every notice of this check; what follows it is the day it was first asked. */
export const NOTICE_PREFIX = 'llama-build-'
/** After an answer the question rests this long, whatever the answer: llama.cpp publishes several builds a day. */
export const REST_AFTER_ANSWER_MS = 14 * DAY_MS
/** The key of the day's run in the daemon's record of pages (`daemon-paged.json`), so a restart does not run it again. */
export const BUILD_CHECK_KEY = 'llama.cpp build check'

const API = 'https://api.github.com/repos/ggml-org/llama.cpp'
const REQUEST_MS = 30_000
const PER_PAGE = 100
/** 3,000 commits, about three months of llama.cpp; GitHub gives an address without a token 60 requests an hour. */
export const MAX_COMMIT_PAGES = 30
/** The profiles that serve by name: what a mission or the desk engine runs on, and the daemon's own (scripts/run-daemon.cmd). */
const SERVING_PROFILES = ['default', 'daemon']

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const buildNumber = (build: string | null): number | null => { const m = /^b(\d+)$/.exec(build ?? ''); return m ? Number(m[1]) : null }

/** The one read site of the switch: on unless it says otherwise. */
export function buildCheckEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !['off', 'false', '0'].includes((env.LOCALCODE_BUILD_CHECK ?? 'on').trim().toLowerCase())
}

// ─── This PC ────────────────────────────────────────────────────────────────────────────────────

export type Installed = { folder: string; build: number | null; commit: string | null }
export type ThisPc = Pick<BuildFacts, 'served' | 'pinned' | 'flags' | 'driver' | 'cudaRuntime' | 'bun'> & { installed: Installed[]; rows: ModelRow[] }

/** Every `bin*` folder of the CynCo home with a llama-server, and the build its binary reports. */
export async function installedBuilds(home: string, ask: (binary: string) => Promise<VersionAnswer> = readServerVersion): Promise<Installed[]> {
  const out: Installed[] = []
  const folders = existsSync(home) ? readdirSync(home).filter(f => /^bin($|-)/.test(f) && existsSync(join(home, f, LLAMA_SERVER_BINARY))).sort() : []
  for (const folder of folders) {
    const a = await ask(join(home, folder, LLAMA_SERVER_BINARY))
    out.push({
      folder, build: a.ok ? buildNumber(parseServerBuild(a.text)) : null,
      // 'version: 9529 (96fbe0039)' or 'version: 1.1.0-dev (build 12973, commit 59b716523)'
      commit: /([0-9a-f]{7,40})\)\s*$/.exec(serverVersionLine(a) ?? '')?.[1] ?? null,
    })
  }
  return out
}

/** '13.5.37' from the description NVIDIA puts in its runtime ("NVIDIA CUDA Runtime, Version 13.5.37"), or null. Pure. */
export function cudaRuntimeVersion(dll: Buffer): string | null {
  const mark = Buffer.from('NVIDIA CUDA Runtime, Version ', 'utf16le')
  const at = dll.indexOf(mark)
  if (at < 0) return null
  return /^\d+(\.\d+)+/.exec(dll.subarray(at + mark.length, at + mark.length + 40).toString('utf16le'))?.[0] ?? null
}

function runtimeBeside(folder: string): string | null {
  const dll = readdirSync(folder).find(f => /^cudart64_\d+\.dll$/i.test(f))
  return dll ? cudaRuntimeVersion(readFileSync(join(folder, dll))) : null
}

/** Every long option the engine can start llama-server with, and those of the given models' descriptors. */
export function startOptions(descriptorArgs: string[]): string[] {
  const all = buildServerArgs({
    modelPath: 'x', port: 1, threads: 1, loraPath: 'x', chatTemplateFile: 'x', chatTemplateKwargs: { x: 1 }, cacheTypeK: 'x', cacheTypeV: 'x',
    specType: 'x', slotSavePath: 'x', shards: ['x'], extraArgs: descriptorArgs,
  })
  return [...new Set(all.map(a => a.split('=')[0]!).filter(a => /^--[a-z]/.test(a)))]
}

/** What is installed and what serves, from the same files the model list reads. Starts no server and loads no model. */
export async function readThisPc(home: string, log: (line: string) => void, ask?: (binary: string) => Promise<VersionAnswer>): Promise<ThisPc> {
  const modelsDir = requireModelsDir(home)
  const profiles = listProfiles()
  const configFor = (profile: string) => loadConfig({ profile })
  const rows = modelRows({ profiles: () => profiles, configFor, modelsDir: () => modelsDir, home, servingProfile: null })
  const usable = rows.filter(r => r.provider === 'llama-cpp' && r.model !== null && r.unusable === null)
  const names = [readServingChoice(home, log)?.profile, ...SERVING_PROFILES]
  const served: ServedModel[] = []
  const args: string[] = []
  for (const name of [...new Set(names)]) {
    const row = usable.find(r => r.profile === name)
    // A model whose descriptor names no build runs on the pinned one, and moving that is a decision of its own.
    const build = buildNumber(row?.build ?? null)
    if (!row || build === null || row.build === LLAMA_CPP_BUILD) continue
    const same = served.find(s => s.model === row.model && s.build === build)
    if (same) { same.profiles.push(row.profile); continue }
    let architecture: string | null = null
    try {
      const c = configFor(row.profile)
      args.push(...(loadModelDescriptor(modelFolderFor(c.model!, modelsDir, c.modelPath))?.serverArgs ?? []))
      architecture = readGgufMeta(resolveModel(c.model!, modelsDir, c.modelPath, c.modelFile)).architecture || null
    } catch (e) {
      log(`[build-check] the architecture of ${row.model} could not be read (${errorText(e)}); changes are not matched against it`)
    }
    served.push({ model: row.model!, profiles: [row.profile], build, architecture, tokPerSec: row.qualified?.tokPerSec ?? null })
  }
  const installed = await installedBuilds(home, ask)
  const oldest = Math.min(...served.map(s => s.build))
  const beside = installed.find(i => i.build === oldest)
  let cudaRuntime: string | null = null
  try { cudaRuntime = beside ? runtimeBeside(join(home, beside.folder)) : null } catch (e) { log(`[build-check] the CUDA runtime in ${beside!.folder} could not be read: ${errorText(e)}`) }
  const driver = await runSmi(['--query-gpu=driver_version', '--format=csv,noheader'])
    .then(t => /^\s*([\d.]+)/.exec(t)?.[1] ?? null, e => { log(`[build-check] nvidia-smi did not name the driver: ${errorText(e)}`); return null })
  return {
    served, installed, rows, driver, cudaRuntime, flags: startOptions(args), bun: process.versions.bun ?? null,
    pinned: { build: LLAMA_CPP_BUILD, models: [...new Set(usable.filter(r => (r.build ?? LLAMA_CPP_BUILD) === LLAMA_CPP_BUILD).map(r => r.model!))].sort() },
  }
}

// ─── The publisher ──────────────────────────────────────────────────────────────────────────────

async function ask(path: string, fetchImpl: typeof fetch): Promise<unknown> {
  const r = await fetchImpl(`${API}${path}`, {
    headers: { 'User-Agent': 'build-check', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(REQUEST_MS),
  })
  if (!r.ok) throw new Error(`GitHub answered ${r.status} for ${path}`)
  return r.json()
}

const listOf = (v: unknown, what: string): Array<Record<string, any>> => {
  if (!Array.isArray(v)) throw new Error(`GitHub's ${what} are not a list`)
  return v
}

/** The highest `bNNNNN` release that is out and holds a Windows CUDA archive: one still being filled does not, nor does a `v1.x` one. Pure. */
export function newestRelease(releases: unknown): Release | null {
  const found = listOf(releases, 'releases').flatMap(r => {
    const build = buildNumber(String(r.tag_name))
    if (build === null || r.draft === true || typeof r.published_at !== 'string' || !Array.isArray(r.assets)) return []
    const assets = r.assets.map((a: Record<string, any>) => ({ name: String(a.name), size: Number(a.size), digest: typeof a.digest === 'string' ? a.digest : null }))
    return cudaAsset(assets, null) ? [{ tag: String(r.tag_name), build, publishedAt: r.published_at, url: String(r.html_url ?? ''), assets }] : []
  })
  return found.sort((a, b) => b.build - a.build)[0] ?? null
}

/** The published advisories, newest first. Pure. */
export function advisoriesOf(answer: unknown): Advisory[] {
  return listOf(answer, 'advisories').filter(a => typeof a.ghsa_id === 'string' && typeof a.published_at === 'string').map(a => ({
    id: a.ghsa_id, severity: String(a.severity ?? 'severity not said'), summary: String(a.summary ?? ''), publishedAt: a.published_at,
    patched: (Array.isArray(a.vulnerabilities) ? a.vulnerabilities : []).map((v: Record<string, any>) => String(v?.patched_versions ?? '')).filter(Boolean).join('; '),
  })).sort((x, y) => (x.publishedAt < y.publishedAt ? 1 : -1))
}

/**
 * The commits after the installed build, newest first, and the installed build's own date. `commit` is what the
 * installed binary says it was built from: when the list's commit in that place is another one, the numbers do not
 * line up and nothing may be quoted.
 */
export async function commitsSince(newest: Release, from: { build: number; commit: string | null }, fetchImpl: typeof fetch):
  Promise<{ commits: Commit[]; unread: number; date: string | null }> {
  const between = newest.build - from.build
  const all: Commit[] = []
  for (let page = 1; page <= MAX_COMMIT_PAGES && all.length <= between; page++) {
    const got = listOf(await ask(`/commits?sha=${newest.tag}&per_page=${PER_PAGE}&page=${page}`, fetchImpl), 'commits')
    all.push(...got.map(c => ({ sha: String(c.sha), message: String(c.commit?.message ?? ''), date: String(c.commit?.committer?.date ?? '') })))
    if (got.length < PER_PAGE) break
  }
  const own = all[between]
  if (own && from.commit !== null && !own.sha.startsWith(from.commit)) {
    throw new Error(`the publisher's history does not line up: ${between} changes before ${newest.tag} stands ${own.sha.slice(0, 9)}, and the installed b${from.build} says ${from.commit}`)
  }
  return { commits: all.slice(0, between), unread: Math.max(0, between - all.length), date: own?.date || null }
}

// ─── The check ──────────────────────────────────────────────────────────────────────────────────

export type BuildCheckResult = { line: string; notice: NoticeInput | null }
export type BuildCheckOptions = {
  home: string
  fetchImpl: typeof fetch
  /** Make the notice and keep nothing: no file is written and a resting question is made all the same. */
  dry?: boolean
  now?: () => Date
  log?: (line: string) => void
  platform?: NodeJS.Platform
  thisPc?: () => Promise<ThisPc>
}

/** One run. Throws when the publisher cannot be read or does not line up; the caller says so in the log. */
export async function runBuildCheck(o: BuildCheckOptions): Promise<BuildCheckResult> {
  const now = o.now ?? (() => new Date())
  const log = o.log ?? ((line: string) => console.log(line))
  // The archives it names are the Windows ones.
  if ((o.platform ?? process.platform) !== 'win32') return { line: 'not run: it reads the Windows builds only', notice: null }
  const pc = await (o.thisPc ?? (() => readThisPc(o.home, log)))()
  if (pc.served.length === 0) return { line: `no served model names a llama.cpp build of its own (the pinned ${LLAMA_CPP_BUILD} is moved by hand)`, notice: null }
  const from = Math.min(...pc.served.map(s => s.build))
  const newest = newestRelease(await ask('/releases?per_page=30', o.fetchImpl))
  if (!newest) throw new Error('none of llama.cpp\'s last 30 releases is a build with a Windows CUDA archive')

  const mine = listNotices(o.home, { prefix: NOTICE_PREFIX }).notices
  const open = mine.find(n => n.closed === null)
  if (newest.build <= from) {
    if (open && !o.dry) {
      const why = withdrawNotice(o.home, open.id, `what serves here runs on b${from}, and ${newest.tag} is the newest.`, now)
      if (why) log(`[build-check] the open notice could not be taken back: ${why}`)
    }
    return { line: `b${from} is the newest (${newest.tag} published)`, notice: null }
  }

  const commit = pc.installed.find(i => i.build === from)?.commit ?? null
  const changes = await commitsSince(newest, { build: from, commit }, o.fetchImpl)
  const advisories = await ask('/security-advisories?state=published&sort=published&direction=desc&per_page=30', o.fetchImpl).then(advisoriesOf)
    .catch(e => { log(`[build-check] llama.cpp's security advisories could not be read: ${errorText(e)}`); return null })
  const measured = new Map(pc.rows.flatMap(r => {
    const build = buildNumber(r.qualified?.build ?? null)
    const tps = r.qualified?.tokPerSec
    return r.model && build !== null && build > from && typeof tps === 'number' ? [[`${r.model}@${build}`, { model: r.model, build, at: r.qualified!.at, tokPerSec: tps }] as const] : []
  }))
  const words = buildNotice({
    served: pc.served, pinned: pc.pinned, flags: pc.flags, driver: pc.driver, cudaRuntime: pc.cudaRuntime, bun: pc.bun,
    installed: pc.installed.map(({ folder, build }) => ({ folder, build })), measured: [...measured.values()],
    from: { build: from, date: changes.date }, newest, commits: changes.commits, unread: changes.unread, advisories, now: now(),
  })
  const behind = `b${from} is ${newest.build - from} changes behind ${newest.tag}`
  if (!words) return { line: `${behind}, and none of them names something this PC uses: nothing to ask`, notice: null }
  const notice: NoticeInput = { id: open?.id ?? `${NOTICE_PREFIX}${now().toISOString().slice(0, 10).replace(/-/g, '')}`, from: 'build check', ...words }
  if (o.dry) return { line: `${behind}; the notice was made and not kept`, notice }

  if (!open) {
    const answered = mine.map(n => (n.closed && 'answer' in n.closed ? n.closed.at : '')).sort().pop() ?? ''
    const resting = answered !== '' && now().getTime() - new Date(answered).getTime() < REST_AFTER_ANSWER_MS
    if (resting && newAdvisories(advisories ?? [], answered, from).length === 0) {
      return { line: `${behind}; you answered on ${answered.slice(0, 10)}, so it is not asked again before ${new Date(new Date(answered).getTime() + REST_AFTER_ANSWER_MS).toISOString().slice(0, 10)}`, notice: null }
    }
  }
  const kept = postNotice(o.home, notice, now)
  if (!kept.ok) throw new Error(`the notice could not be kept: ${kept.why}`)
  return { line: `${behind}; notice ${notice.id} ${kept.state}`, notice }
}

let running = false
/**
 * The daemon's hook: at most one finished run a day, remembered in the daemon's own record of pages. A run that
 * could not finish is one line in the log and is tried again at the next hourly pass. Never throws.
 */
export async function buildCheckOnceADay(o: {
  home: string; lastRun: Map<string, number>; save: (m: Map<string, number>) => void
  now?: () => number; log?: (line: string) => void; env?: NodeJS.ProcessEnv; run?: () => Promise<BuildCheckResult>
}): Promise<void> {
  const now = o.now ?? Date.now
  const log = o.log ?? ((line: string) => console.log(line))
  const last = o.lastRun.get(BUILD_CHECK_KEY)
  if (running || !buildCheckEnabled(o.env) || (last !== undefined && now() - last < DAY_MS)) return
  running = true
  try {
    const r = await (o.run ?? (() => runBuildCheck({ home: o.home, fetchImpl: fetch, log })))()
    log(`[daemon] build check: ${r.line}`)
    o.lastRun.set(BUILD_CHECK_KEY, now())
    o.save(o.lastRun)
  } catch (e) {
    log(`[daemon] build check not finished, tried again in an hour: ${errorText(e)}`)
  } finally {
    running = false
  }
}

if (import.meta.main) {
  const dry = process.argv.includes('--print')
  runBuildCheck({ home: cyncoHome(), fetchImpl: fetch, dry }).then(
    r => {
      if (r.notice) console.log(`${r.notice.title}\n\n${r.notice.body}\n\n${r.notice.question!.text}\n${r.notice.question!.answers.map(a => `[ ${a.label} ]`).join('  ')}\n`)
      console.log(`[build-check] ${r.line}`)
      process.exit(0)
    },
    e => { console.log(`[build-check] not finished: ${errorText(e)}`); process.exit(1) },
  )
}
