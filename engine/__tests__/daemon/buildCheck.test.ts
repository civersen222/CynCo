// The daily build check (engine/daemon/buildCheck.ts, buildNotice.ts; the owner, 2026-12-14). What GitHub says is
// what it answered on 2026-12-14, cut down to the fields the check reads and with the e-mail lines taken out
// (fixtures/llama-releases: the last two releases, the 296 commits up to b13267, the 13 published advisories).
// No case here calls GitHub, runs a llama-server or reads this PC's own home.
import { afterAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BUILD_CHECK_KEY, MAX_COMMIT_PAGES, NOTICE_PREFIX, advisoriesOf, buildCheckEnabled, buildCheckOnceADay, commitsSince, cudaRuntimeVersion, installedBuilds,
  newestRelease, readThisPc, runBuildCheck, startOptions, type ThisPc,
} from '../../daemon/buildCheck.js'
import { buildNotice, cudaAsset, materialChanges, newAdvisories, plainTitle, type BuildFacts, type Commit } from '../../daemon/buildNotice.js'
import { answerNotice, listNotices } from '../../notices.js'
import { LLAMA_SERVER_BINARY } from '../../llama/binaryManager.js'
import { saveLastPaged } from '../../daemon/housekeeping.js'

const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'llama-releases')
const recorded = (name: string) => JSON.parse(readFileSync(join(FIX, `${name}.json`), 'utf8'))
const RELEASES = recorded('releases'), COMMITS = recorded('commits'), ADVISORIES = recorded('advisories')
const commits: Commit[] = COMMITS.map((c: any) => ({ sha: c.sha, message: c.commit.message, date: c.commit.committer.date }))
const commit = (message: string, sha = 'a'.repeat(40)): Commit => ({ sha, message, date: '2026-12-10T00:00:00Z' })

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'cynco-buildcheck-')); dirs.push(d); return d }

const FLAGS = ['--ctx-size', '--ctx-checkpoints', '--cache-ram', '--checkpoint-min-step', '--reasoning-budget', '--slot-save-path', '--spec-type', '--top-k']
const DAILY = { model: 'qwen4-35b-a3b-nvfp4', profiles: ['qwen4-nvfp4', 'default', 'daemon'], build: 12973, architecture: 'qwen4exp', tokPerSec: 245.8 }
/** The owner's PC on that day, with the builds it had before b13267 was installed. */
const PC: ThisPc = {
  served: [DAILY], flags: FLAGS, driver: '621.47', cudaRuntime: '13.5.37', bun: '1.3.13',
  pinned: { build: 'b9529', models: ['qwen3.6-27b-nvfp4', 'qwen3.8-27b-nvfp4'] },
  installed: [{ folder: 'bin', build: 9529, commit: '96fbe0039' }, { folder: 'bin-b12973', build: 12973, commit: '59b716523' }, { folder: 'bin-brain', build: 9529, commit: '96fbe0039' }],
  rows: [],
}
const ROW = { provider: 'llama-cpp', contextLength: 131072, contextNative: null, notQualified: null, unusable: null, serving: false }
const UNCENSORED = { ...ROW, profile: 'qwen4-uncensored', model: 'qwen4-35b-a3b-uncensored', build: 'b13267', qualified: { at: '2026-12-14T16:21:51.382Z', build: 'b13267', tokPerSec: 412.7 } }

/** A stand-in for GitHub: what it was asked, and the recorded answers (or the case's own). */
function github(over: { releases?: unknown; commits?: any[]; advisories?: unknown; status?: (path: string) => number } = {}) {
  const asked: Array<{ path: string; headers: Record<string, string> }> = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const u = new URL(url)
    const path = u.pathname.replace('/repos/ggml-org/llama.cpp', '') + u.search
    asked.push({ path: `${u.origin}|${path}`, headers: init.headers as Record<string, string> })
    const status = over.status?.(path) ?? 200
    if (status !== 200) return new Response('{"message":"no"}', { status })
    if (path.startsWith('/releases')) return Response.json(over.releases ?? RELEASES)
    if (path.startsWith('/security-advisories')) return Response.json(over.advisories ?? ADVISORIES)
    const page = Number(u.searchParams.get('page')), per = Number(u.searchParams.get('per_page'))
    return Response.json((over.commits ?? COMMITS).slice((page - 1) * per, page * per))
  }) as unknown as typeof fetch
  return { fetchImpl, asked }
}
const NOW = '2026-12-14T18:00:00.000Z'
const check = (home: string, over: Partial<Parameters<typeof runBuildCheck>[0]> = {}, now = NOW) =>
  runBuildCheck({ home, fetchImpl: github().fetchImpl, now: () => new Date(now), log: () => {}, platform: 'win32', thisPc: async () => PC, ...over })

describe('what the publisher says', () => {
  it('the newest build is the highest bNNNNN that is out with a Windows CUDA archive; a v1.x release and one still being filled are not builds', () => {
    expect(newestRelease(RELEASES)).toMatchObject({ tag: 'b13267', build: 13267, publishedAt: '2026-12-14T15:03:36Z' })
    const more = [{ tag_name: 'v1.1.1', published_at: 'x', assets: [{ name: 'notes.txt', size: 1 }] }, { tag_name: 'b13300', published_at: '2026-12-15T00:00:00Z', assets: [] },
      { ...RELEASES[0], tag_name: 'b13299', draft: true }, ...[...RELEASES].reverse()]
    expect(newestRelease(more)!.tag).toBe('b13267')
    expect(newestRelease([])).toBeNull()
    expect(() => newestRelease({ message: 'rate limit' })).toThrow(/releases/)
  })

  it('the changes between two builds are the first (newest - installed) commits of the newest one\'s list', async () => {
    const g = github()
    const r = await commitsSince(newestRelease(RELEASES)!, { build: 12973, commit: '59b716523' }, g.fetchImpl)
    expect(r.commits).toHaveLength(294)
    expect(r.commits[0]!.message).toMatch(/^CUDA: use q4_0 and q8_0 K\/V in the tile kernel \(#31234\)/)
    expect(r).toMatchObject({ unread: 0, date: '2026-12-03T21:43:35Z' })
    expect(g.asked).toHaveLength(3)
  })

  it('a history that does not line up with the installed binary is refused: nothing is quoted from the wrong range', async () => {
    await expect(commitsSince(newestRelease(RELEASES)!, { build: 12974, commit: '59b716523' }, github().fetchImpl)).rejects.toThrow(/does not line up.*59b716523/)
  })

  it('a build too far behind to read whole says how many changes were not read', async () => {
    const newest = { ...newestRelease(RELEASES)!, build: 12973 + MAX_COMMIT_PAGES * 100 + 50 }
    const endless = Array.from({ length: MAX_COMMIT_PAGES * 100 + 500 }, (_, i) => ({ sha: String(i), commit: { message: `x (#${i})`, committer: { date: '2026-12-01T00:00:00Z' } } }))
    const g = github({ commits: endless })
    const r = await commitsSince(newest, { build: 12973, commit: null }, g.fetchImpl)
    expect(g.asked).toHaveLength(MAX_COMMIT_PAGES)
    expect(r).toMatchObject({ unread: 50, date: null })
  })

  it('the requests carry no token, a generic name, and nothing of this PC: not even the installed build', async () => {
    const g = github()
    await check(scratch(), { fetchImpl: g.fetchImpl })
    expect(g.asked.length).toBeGreaterThan(3)
    for (const a of g.asked) {
      expect(a.path).toMatch(/^https:\/\/api\.github\.com\|\/(releases|commits|security-advisories)\?/)
      expect(a.path).not.toMatch(/12973|9529|qwen|civer/i)
      expect(Object.keys(a.headers).sort()).toEqual(['Accept', 'User-Agent'])
      expect(a.headers['User-Agent']).toBe('build-check')
    }
  })
})

describe('which changes touch this PC', () => {
  const groupOf = (message: string, architectures = ['qwen4exp']) => materialChanges([commit(message)], { flags: FLAGS, architectures }).groups[0]?.heading ?? null

  it('by the title\'s own area: the CUDA code, the server, templates and tool calls', () => {
    expect(groupOf('CUDA: fix int warp_reduce_sum for width != 32 (#34212)')).toMatch(/^CUDA/)
    expect(groupOf('ggml : BF16 for the DSV4 hc_pre and hc_post ops (CPU, CUDA) and CUDA REPEAT (#34062)')).toMatch(/^CUDA/)
    expect(groupOf('server : keep a stop request made while the model loads (#33901)')).toBe('The server')
    expect(groupOf('vendor: update BoringSSL to 0.20261208.0 (#34162)')).toBe('The server')
    expect(groupOf('chat : fix empty string parameter in qwen3-coder parser (#33772)')).toBe('Chat template and tool calls')
    expect(groupOf('common : preserve properties when oneOf or anyOf share schema root (#33897) (#33927)')).toBe('Chat template and tool calls')
  })

  it('by the served file\'s architecture, named anywhere in the text, and only as a whole word', () => {
    expect(groupOf('CUDA: fuse the GDN conv state and prologue chains (#33868)\n\nthe layers of the recurrent models (Qwen3.6, qwen4exp):')).toMatch(/architecture of your model's file \(qwen4exp\)/)
    expect(groupOf('model : add qwen4exp2 (#1)')).toBeNull()
    expect(groupOf('llama : something for all (#1)', ['llama'])).toBeNull()
  })

  it('by an option CynCo starts the server with, spelled out or called by its name', () => {
    expect(groupOf('common : raise a default (#1)\n\n--cache-ram now starts at 16384.')).toMatch(/start options/)
    expect(groupOf('server: thin out old context checkpoints by the min-step spacing (#34101)')).toMatch(/start options/)
    expect(groupOf('common : add --cache-ram-disk (#1)')).toBeNull()
  })

  it('what speaks of security or takes something out comes first', () => {
    expect(groupOf('vocab: fix the int32 overflow of the detokenized length (#33802)')).toMatch(/^Security/)
    expect(groupOf('gguf : check the count (#1)\n\nReads out of bounds before this.')).toMatch(/^Security/)
    expect(groupOf('server: remove legacy mmproj_model loading event (#33676)')).toMatch(/^Called a breaking change/)
    expect(groupOf('common : new defaults (#1)\n\nBreaking change: -fa is gone')).toMatch(/^Called a breaking change/)
  })

  it('not what runs on other hardware, the server\'s web page, pictures and sound, or the project\'s own tools', () => {
    for (const t of ['vulkan: clamp rms_norm_mul_rope read to avoid OOB (#33705)', 'ui: tool permission modes under the chat form (#33962)', 'CUDA/HIP: support gdn prolog fusion on non-warp32 machines (#34076)',
      'ggml-cuda: preserve signed Q8 values on HIP targets with unsigned char (#33585)', 'mtmd: prevent Chatterbox heap overwrite during tensor readback (#33812)', 'vendor, mtmd: add PNM and TGA back to wuffs (#34512)',
      'server-tools : add AIX fallback for pipe2 (#34278)', 'common: return freed state blobs to the system on Apple platforms (#34106)\n\npast --cache-ram', 'scripts : support --ple and --shard in moe-cache-tune.py (#34176)',
      'model : rename Kolibri to Bienenelfe (#34301)', 'docs: fix typo (#33944)']) expect(groupOf(t), t).toBeNull()
  })

  it('each change is in one group, and every change is counted', () => {
    const r = materialChanges(commits.slice(0, 294), { flags: FLAGS, architectures: ['qwen4exp'] })
    expect(r.quoted + r.others).toBe(294)
    expect(r.groups.reduce((n, g) => n + g.titles.length + g.more, 0)).toBe(r.quoted)
    expect(r.groups.map(g => [g.heading.split(' ')[0], g.titles.length + g.more])).toEqual([['Security', 2], ['Called', 2], ['What', 1], ['The', 10], ['Chat', 11], ['The', 13], ['CUDA', 22]])
    const titles = r.groups.flatMap(g => g.titles)
    expect(new Set(titles).size).toBe(titles.length)
    for (const t of titles) expect(commits.some(c => c.message.startsWith(t.replace(/…$/, '')))).toBe(true)
  })

  it('a title is quoted as one plain line, with the commit when it names no pull request', () => {
    const bidi = String.fromCharCode(0x202e), esc = String.fromCharCode(27)
    expect(plainTitle(`CUDA: a${bidi}b${esc}[31m  c (#1)\nmore`)).toBe('CUDA: a b [31m c (#1)')
    expect(plainTitle('x'.repeat(500))).toHaveLength(160)
    expect(materialChanges([commit('CUDA: quick fix', '0123456789abcdef')], { flags: [], architectures: [] }).groups[0]!.titles).toEqual(['CUDA: quick fix (commit 012345678)'])
  })
})

describe('the advisories the publisher put out', () => {
  const all = advisoriesOf(ADVISORIES)
  it('none of the recorded ones is newer than b12973', () => {
    expect(all[0]).toMatchObject({ id: 'GHSA-j8rj-fmpv-wcxw', severity: 'critical' })
    expect(newAdvisories(all, '2026-12-03T21:43:35Z', 12973)).toEqual([])
  })
  it('a newer one counts, unless it says the installed build has the fix already', () => {
    const a = (patched: string) => ({ id: 'GHSA-x', severity: 'high', summary: 's', publishedAt: '2026-12-10T00:00:00Z', patched })
    expect(newAdvisories([a('>= b13100')], '2026-12-03T21:43:35Z', 12973)).toHaveLength(1)
    expect(newAdvisories([a('')], '2026-12-03T21:43:35Z', 12973)).toHaveLength(1)
    expect(newAdvisories([a('b12900')], '2026-12-03T21:43:35Z', 12973)).toEqual([])
  })
})

describe('the archive named', () => {
  it('is the CUDA version that is here, with its runtime archive; without one here, the newest', () => {
    const assets = newestRelease(RELEASES)!.assets
    expect(cudaAsset(assets, '13.5.37')).toMatchObject({ server: { name: 'llama-b13267-bin-win-cuda-13.5-x64.zip', size: 249168451 }, cuda: '13.5', runtime: { name: 'cudart-llama-bin-win-cuda-13.5-x64.zip' } })
    expect(cudaAsset(assets, '12.4.127')!.server.name).toBe('llama-b13267-bin-win-cuda-12.4-x64.zip')
    expect(cudaAsset(assets, null)!.cuda).toBe('13.5')
    expect(cudaAsset(assets.filter(a => !/win-cuda/.test(a.name)), '13.5.37')).toBeNull()
  })
})

describe('the notice', () => {
  const facts = (over: Partial<BuildFacts> = {}): BuildFacts => ({
    ...PC, installed: PC.installed, from: { build: 12973, date: '2026-12-03T21:43:35Z' }, newest: newestRelease(RELEASES)!, commits: commits.slice(0, 294), unread: 0,
    advisories: advisoriesOf(ADVISORIES), measured: [{ model: 'qwen4-35b-a3b-uncensored', build: 13267, at: '2026-12-14T16:21:51.382Z', tokPerSec: 412.7 }], now: new Date(NOW), ...over,
  })

  it('says what runs, how far behind it is, and asks', () => {
    const n = buildNotice(facts())!
    expect(n.title).toBe('llama.cpp b13267 is out, and your model runs on b12973')
    expect(n.body).toMatch(/^qwen4-35b-a3b-nvfp4 runs on llama\.cpp b12973, of 2026-12-03\. The newest build is b13267, published 2026-12-14 15:03 UTC, 294 changes later\. 61 of them name something this PC uses/)
    expect(n.question).toEqual({ text: 'Update qwen4-35b-a3b-nvfp4 from b12973?', answers: [{ id: 'update', label: 'Yes, to b13267' }, { id: 'not-now', label: 'Not now' }] })
    expect(n.body.length).toBeLessThan(20_000)
  })

  it('names the download with its size and digest, the qualification, what stays, and how old the build is', () => {
    const body = buildNotice(facts())!.body
    const against = body.slice(body.indexOf('\nAGAINST\n'))
    expect(against).toContain('llama-b13267-bin-win-cuda-13.5-x64.zip, 249 MB, sha256 279713af21bac6d4d254b9d6639bdb0d1f64f69e2d86febec71e1d084647647c')
    expect(against).toMatch(/A qualification run on the new build for qwen4-35b-a3b-nvfp4/)
    expect(against).toContain('what stays on b9529: the brain\'s build, qwen3.6-27b-nvfp4 and qwen3.8-27b-nvfp4.')
    expect(against).toContain('2 changes above are called breaking or take something out of the server. Whether CynCo rests on it was not looked at.')
    expect(body.slice(body.indexOf('\nFOR\n'), body.indexOf('\nAGAINST\n'))).toMatch(/The changes above: 2 that speak of security or memory safety, 1 to what CynCo's start options set, 10 to your model's architecture, 11 to chat templates and tool calls, 13 to the server and 22 to the CUDA code\.\n/)
    expect(against).toContain('b13267 was 3 hours old when this was written.')
    expect(against).toMatch(/A yes is kept here and starts nothing by itself/)
  })

  it('cites the one measurement as what it is, and claims nothing about versions nobody looked up', () => {
    const body = buildNotice(facts())!.body
    expect(body).toContain('Measured here on 2026-12-14: another file, qwen4-35b-a3b-uncensored, wrote at 412.7 tok/s on b13267 (agentic median), where the record of qwen4-35b-a3b-nvfp4 on b12973 says 245.8. Not like for like: it is a different file.')
    expect(body).toContain('NVIDIA driver 621.47, CUDA runtime 13.5.37 (beside b12973), bun 1.3.13. Whether newer ones exist was not looked up.')
    expect(body).not.toMatch(/faster|safer|better|improve/i)
    expect(buildNotice(facts({ measured: [] }))!.body).not.toContain('Measured here')
  })

  it('a newest build that is here already needs no download', () => {
    const n = buildNotice(facts({ installed: [...PC.installed, { folder: 'bin-b13267', build: 13267 }] }))!
    expect(n.body).toContain('b13267 is installed already (bin-b13267), so nothing has to be downloaded.')
    expect(n.body).not.toContain('A download you approve')
    expect(n.question.answers.map(a => a.id)).toEqual(['update', 'not-now'])
  })

  it('a newer build that is here, with a still newer one out, is an answer of its own', () => {
    const newest = { ...newestRelease(RELEASES)!, tag: 'b13290', build: 13290 }
    const n = buildNotice(facts({ newest, installed: [...PC.installed, { folder: 'bin-b13267', build: 13267 }] }))!
    expect(n.question.answers).toEqual([{ id: 'update', label: 'Yes, to b13290' }, { id: 'installed', label: 'Yes, to b13267, installed already' }, { id: 'not-now', label: 'Not now' }])
    expect(n.body).toContain('A download you approve')
  })

  it('another CUDA version than the one here needs its runtime archive too', () => {
    expect(buildNotice(facts({ cudaRuntime: '14.0.1' }))!.body).toMatch(/built for CUDA 13\.5 and the runtime here is 14\.0\.1, so its runtime archive too: cudart-llama-bin-win-cuda-13\.5-x64\.zip, 426 MB, sha256 c2bf4cc2/)
  })

  it('a new advisory is quoted first, with the publisher\'s own word on the fix', () => {
    const advisories = [{ id: 'GHSA-new', severity: 'high', summary: 'Heap overflow in llama-server', publishedAt: '2026-12-12T00:00:00Z', patched: '>= b13200' }, ...advisoriesOf(ADVISORIES)]
    const n = buildNotice(facts({ advisories }))!
    expect(n.body).toContain('Security advisories published by llama.cpp since b12973: 1\n- GHSA-new, high: Heap overflow in llama-server. Fixed in, as published: >= b13200')
    expect(buildNotice(facts({ advisories: null }))!.body).toContain('security advisories could not be read this time')
  })

  it('nothing this PC uses changed: nothing to ask, unless there is an advisory', () => {
    const other = [commit('vulkan: a (#1)'), commit('docs : b (#2)')]
    expect(buildNotice(facts({ commits: other }))).toBeNull()
    expect(buildNotice(facts({ commits: other, advisories: [{ id: 'GHSA-new', severity: 'high', summary: 's', publishedAt: '2026-12-12T00:00:00Z', patched: '' }] }))!.body).toContain('GHSA-new')
  })
})

describe('one run of the check', () => {
  it('leaves one notice, asked and open', async () => {
    const home = scratch()
    const r = await check(home)
    expect(r.line).toBe('b12973 is 294 changes behind b13267; notice llama-build-20261214 new')
    const l = listNotices(home)
    expect(l.open).toBe(1)
    expect(l.notices[0]).toMatchObject({ id: 'llama-build-20261214', from: 'build check', question: { answers: [{ id: 'update' }, { id: 'not-now' }] } })
  })

  it('the next day, not answered yet, it is the same notice with the newer words', async () => {
    const home = scratch()
    await check(home)
    expect((await check(home, {}, '2026-12-15T18:00:00.000Z')).line).toMatch(/notice llama-build-20261214 renewed$/)
    const l = listNotices(home)
    expect(l.notices).toHaveLength(1)
    expect(l.notices[0]!.body).toContain('b13267 was 27 hours old')
  })

  it('answered, it rests fourteen days, and then asks again as a new notice', async () => {
    const home = scratch()
    await check(home)
    answerNotice(home, 'llama-build-20261214', { answer: 'not-now', at: NOW }, () => new Date('2026-12-14T20:00:00.000Z'))
    expect((await check(home, {}, '2026-12-27T20:00:00.000Z')).line).toBe('b12973 is 294 changes behind b13267; you answered on 2026-12-14, so it is not asked again before 2026-12-28')
    expect(listNotices(home).open).toBe(0)
    expect((await check(home, {}, '2026-12-29T18:00:00.000Z')).line).toMatch(/notice llama-build-20261229 new$/)
    expect(listNotices(home).open).toBe(1)
  })

  it('an advisory published after the answer is asked about at once', async () => {
    const home = scratch()
    await check(home)
    answerNotice(home, 'llama-build-20261214', { answer: 'not-now', at: NOW }, () => new Date('2026-12-14T20:00:00.000Z'))
    const advisories = [{ ghsa_id: 'GHSA-new', severity: 'critical', summary: 'RCE', published_at: '2026-12-16T00:00:00Z', vulnerabilities: [{ patched_versions: 'b13300' }] }, ...ADVISORIES]
    await check(home, { fetchImpl: github({ advisories }).fetchImpl }, '2026-12-16T18:00:00.000Z')
    expect(listNotices(home).notices[0]).toMatchObject({ id: 'llama-build-20261216', closed: null, body: expect.stringContaining('GHSA-new') })
  })

  it('once the served model is on the newest build, the open question is taken back', async () => {
    const home = scratch()
    await check(home)
    const r = await check(home, { thisPc: async () => ({ ...PC, served: [{ ...DAILY, build: 13267 }] }) })
    expect(r.line).toBe('b13267 is the newest (b13267 published)')
    expect(listNotices(home).notices[0]!.closed).toMatchObject({ withdrawn: 'what serves here runs on b13267, and b13267 is the newest.' })
  })

  it('the figure measured on a newer build comes from the qualification records the model list reads', async () => {
    const home = scratch()
    const r = await check(home, { thisPc: async () => ({ ...PC, rows: [UNCENSORED, { ...UNCENSORED, profile: 'second' }] }) })
    expect(r.notice!.body.match(/Measured here on/g)).toHaveLength(1)
    expect(r.notice!.body).toContain('wrote at 412.7 tok/s on b13267')
  })

  it('--print makes the notice and keeps nothing, a resting question too', async () => {
    const home = scratch()
    expect((await check(home, { dry: true })).notice!.title).toContain('b13267')
    expect(listNotices(home).notices).toEqual([])
    await check(home)
    answerNotice(home, 'llama-build-20261214', { answer: 'not-now', at: NOW })
    expect((await check(home, { dry: true })).notice).not.toBeNull()
  })

  it('advisories that cannot be read are said in the notice; releases or commits that cannot be read end the run', async () => {
    const r = await check(scratch(), { fetchImpl: github({ status: p => (p.startsWith('/security') ? 404 : 200) }).fetchImpl })
    expect(r.notice!.body).toContain('could not be read this time')
    const home = scratch()
    await expect(check(home, { fetchImpl: github({ status: p => (p.startsWith('/releases') ? 403 : 200) }).fetchImpl })).rejects.toThrow(/GitHub answered 403/)
    await expect(check(home, { fetchImpl: github({ status: p => (p.startsWith('/commits') ? 500 : 200) }).fetchImpl })).rejects.toThrow(/GitHub answered 500/)
    expect(listNotices(home).notices).toEqual([])
  })

  it('asks GitHub nothing where there is nothing to compare: no served model with a build of its own, or not Windows', async () => {
    const g = github()
    expect((await check(scratch(), { fetchImpl: g.fetchImpl, thisPc: async () => ({ ...PC, served: [] }) })).notice).toBeNull()
    expect((await check(scratch(), { fetchImpl: g.fetchImpl, platform: 'linux' })).line).toMatch(/Windows builds only/)
    expect(g.asked).toEqual([])
  })
})

describe('what is here', () => {
  it('each bin* folder with a llama-server, and the build and commit its binary reports', async () => {
    const home = scratch()
    for (const f of ['bin', 'bin-b13267', 'bin-brain', 'bin-empty', 'binary-notes']) mkdirSync(join(home, f))
    for (const f of ['bin', 'bin-b13267', 'bin-brain', 'binary-notes']) writeFileSync(join(home, f, LLAMA_SERVER_BINARY), '')
    const got = await installedBuilds(home, async binary => binary.includes('bin-b13267') ? { ok: true, text: 'load_backend: loaded\nversion: 1.1.1-dev (build 13267, commit fe1563f36)\nbuilt with' }
      : binary.includes('bin-brain') ? { ok: false, why: 'did not answer' } : { ok: true, text: 'version: 9529 (96fbe0039)\n' })
    expect(got).toEqual([{ folder: 'bin', build: 9529, commit: '96fbe0039' }, { folder: 'bin-b13267', build: 13267, commit: 'fe1563f36' }, { folder: 'bin-brain', build: null, commit: null }])
    expect(await installedBuilds(join(home, 'not-there'))).toEqual([])
  })

  it('the CUDA runtime\'s version is NVIDIA\'s own description of the file', () => {
    expect(cudaRuntimeVersion(Buffer.concat([Buffer.from([1, 2, 3]), Buffer.from('NVIDIA CUDA Runtime, Version 13.5.37 \0x', 'utf16le')]))).toBe('13.5.37')
    expect(cudaRuntimeVersion(Buffer.from('nothing'))).toBeNull()
  })

  it('the options are the ones buildServerArgs gives the server, and the descriptor\'s', () => {
    const o = startOptions(['--top-k', '20', '--top-p=0.95'])
    for (const f of ['--ctx-size', '--cache-ram', '--ctx-checkpoints', '--reasoning-budget', '--jinja', '--spec-type', '--slot-save-path', '--chat-template-kwargs', '--top-k', '--top-p']) expect(o).toContain(f)
    for (const f of o) expect(f).toMatch(/^--[a-z][a-z-]*$/)
  })

  it('what serves is read from the profiles, the descriptors and the owner\'s last choice', async () => {
    const home = scratch(), models = scratch()
    const saved = { CYNCO_HOME: process.env.CYNCO_HOME, LOCALCODE_MODELS_DIR: process.env.LOCALCODE_MODELS_DIR }
    const profile = (name: string, model: string) => writeFileSync(join(home, 'profiles', `${name}.yaml`), `name: ${name}\nprovider: llama-cpp\nmodel: ${model}\ncontext_length: 4096\n`)
    const model = (name: string, build: string | null) => {
      mkdirSync(join(models, name))
      writeFileSync(join(models, name, 'm.gguf'), 'not a real gguf')
      writeFileSync(join(models, name, 'model.yaml'), `name: ${name}\nfamily: qwen-chatml\n${build ? `llama_build: ${build}\n` : ''}server_args: [--top-k, '20']\n`)
    }
    mkdirSync(join(home, 'profiles'))
    model('daily', 'b12973'); model('old', null); model('newer', 'b13267')
    profile('default', 'daily'); profile('daemon', 'daily'); profile('chat', 'newer'); profile('qwen3', 'old')
    writeFileSync(join(home, 'serving-profile.json'), JSON.stringify({ profile: 'chat', at: 'x' }))
    process.env.CYNCO_HOME = home
    process.env.LOCALCODE_MODELS_DIR = models
    const lines: string[] = []
    try {
      const pc = await readThisPc(home, l => lines.push(l), async () => ({ ok: false, why: 'not asked here' }))
      expect(pc.served).toEqual([
        { model: 'newer', profiles: ['chat'], build: 13267, architecture: null, tokPerSec: null },
        { model: 'daily', profiles: ['default', 'daemon'], build: 12973, architecture: null, tokPerSec: null },
      ])
      expect(pc.pinned).toEqual({ build: 'b9529', models: ['old'] })
      expect(pc.flags).toContain('--top-k')
      // The stand-in weights are no GGUF: said, and the run goes on without the architecture.
      expect(lines.join('\n')).toMatch(/architecture of daily could not be read/)
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    }
  })
})

describe('once a day from the daemon', () => {
  function hook(run: () => Promise<{ line: string; notice: null }>, env: NodeJS.ProcessEnv = {}) {
    let t = 1_000_000_000_000
    const lines: string[] = [], lastRun = new Map<string, number>(), saves: number[] = []
    let runs = 0
    return { lines, lastRun, saves, runs: () => runs, advance: (h: number) => { t += h * 3_600_000 }, now: () => t,
      pass: () => buildCheckOnceADay({ home: 'x', lastRun, save: m => { saves.push(m.size) }, now: () => t, log: l => lines.push(l), env, run: async () => { runs++; return run() } }) }
  }

  it('runs once, remembers it where the daemon keeps its pages, and runs again a day later', async () => {
    const h = hook(async () => ({ line: 'b13267 is the newest', notice: null }))
    await h.pass(); await h.pass(); h.advance(23); await h.pass()
    expect(h.runs()).toBe(1)
    expect(h.lines).toEqual(['[daemon] build check: b13267 is the newest'])
    expect(h.saves).toEqual([1])
    h.advance(1); await h.pass()
    expect(h.runs()).toBe(2)
    // The record the daemon writes keeps it within the day, so a restart does not run it again.
    const file = join(scratch(), 'daemon-paged.json')
    saveLastPaged(file, h.lastRun, h.now, () => {})
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ [BUILD_CHECK_KEY]: h.now() })
  })

  it('a run that could not finish is one line, never a throw, and the next hour tries again', async () => {
    const h = hook(async () => { throw new Error('GitHub answered 403 for /releases?per_page=30') })
    await h.pass()
    expect(h.lines).toEqual(['[daemon] build check not finished, tried again in an hour: GitHub answered 403 for /releases?per_page=30'])
    expect(h.lastRun.size).toBe(0)
    h.advance(1); await h.pass()
    expect(h.runs()).toBe(2)
  })

  it('is on unless LOCALCODE_BUILD_CHECK switches it off', async () => {
    expect(buildCheckEnabled({})).toBe(true)
    expect(buildCheckEnabled({ LOCALCODE_BUILD_CHECK: 'on' })).toBe(true)
    for (const v of ['off', 'OFF', ' off ', 'false', '0']) expect(buildCheckEnabled({ LOCALCODE_BUILD_CHECK: v })).toBe(false)
    const h = hook(async () => ({ line: 'x', notice: null }), { LOCALCODE_BUILD_CHECK: 'off' })
    await h.pass()
    expect(h.runs()).toBe(0)
    expect(h.lines).toEqual([])
  })

  it('the daemon calls it from its hourly housekeeping', () => {
    const main = readFileSync(join(FIX, '../../../../daemon/main.ts'), 'utf8')
    const body = main.slice(main.indexOf('const housekeep = '), main.indexOf('const housekeeping = setInterval(housekeep'))
    expect(body).toMatch(/void buildCheckOnceADay\(\{ home: cyncoHome\(\), lastRun: lastPaged, save: savePaged \}\)/)
    expect(NOTICE_PREFIX).toBe('llama-build-')
  })
})
