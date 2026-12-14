/**
 * engine/daemon/buildNotice.ts: what the build check says. Pure: no file, no clock, no request.
 *
 * Every change is the publisher's own commit title, with the pull request number it carries; which changes are
 * quoted is decided by words in the commit (its title, or its text where that is said below), and the heading of
 * each group names that rule, so a heading never claims more than the commit says. What was measured on this PC is
 * said only from a qualification record. Design and limits: docs/decisions/2026-12-14-system-notices-and-build-check.md.
 */
import type { NoticeQuestion } from '../notices.js'

export type Commit = { sha: string; message: string; date: string }
export type Asset = { name: string; size: number; digest: string | null }
export type Release = { tag: string; build: number; publishedAt: string; url: string; assets: Asset[] }
export type Advisory = { id: string; severity: string; summary: string; publishedAt: string; patched: string }
/** A model that serves (a chat, a mission, a daemon task) and the build its descriptor names. */
export type ServedModel = { model: string; profiles: string[]; build: number; architecture: string | null; tokPerSec: number | null }
export type BuildFacts = {
  served: ServedModel[]
  /** The build of the oldest served model, and its own commit's date. */
  from: { build: number; date: string | null }
  newest: Release
  /** The commits after `from` up to `newest`, newest first; `unread` is how many older ones were not asked for. */
  commits: Commit[]
  unread: number
  /** The publisher's advisories newest first, or null when they could not be read. */
  advisories: Advisory[] | null
  /** Every llama-server installed here: the folder's name and the build its binary reports. */
  installed: Array<{ folder: string; build: number | null }>
  /** Records of other models here on a newer build than the served one's. */
  measured: Array<{ model: string; build: number; at: string; tokPerSec: number }>
  /** Models on the pinned build, which a newer one does not move. */
  pinned: { build: string; models: string[] }
  /** The flags the server is started with (`--ctx-size` ...). */
  flags: string[]
  driver: string | null
  cudaRuntime: string | null
  bun: string | null
  now: Date
}

const COMPARE = 'https://github.com/ggml-org/llama.cpp/compare/'
const DAY_MS = 86_400_000

// ─── Which changes touch this PC ────────────────────────────────────────────────────────────────

/** Code this PC does not run, by the prefix of the title: another maker's card, the server's web page, pictures and sound, the project's own tools. */
const ELSEWHERE_PREFIX = /^\s*(ui|hexagon|hex[-\w]*|vulkan|metal|opencl|sycl|openvino|webgpu|hip|ggml[-_](et|hrx|zdnn|zendnn|cpu|webgpu|opencl|vulkan|metal|sycl|hexagon|openvino)|mtmd|docs?|ci|labels|agents|skills|docker|rpc|build-xcframework|convert|gguf-py|tests?|test-[\w-]+|scripts|release|sync)\b/i
/** The same by a word anywhere in the title: a change to the CUDA code for AMD's compiler, a fix for another system. */
const ELSEWHERE_WORD = /\b(mtmd|HIP|ROCm|Apple|macOS|iOS|Android|Adreno|AIX|s390x|RISC-?V|RDNA\d*)\b/i
const runsHere = (title: string): boolean => !ELSEWHERE_PREFIX.test(title) && !ELSEWHERE_WORD.test(title)

/** Said of a fault an attacker could use: enough anywhere in the text. */
const SECURITY_TEXT = /\bCVE-\d|\bGHSA-|vulnerab|out[- ]of[- ]bounds|(heap|stack|buffer)[- ]overflow|use[- ]after[- ]free/i
/** Said of many things in a long text, so only of the title. */
const SECURITY_TITLE = /\bsecurity\b|overflow|overrun|overwrite|uninitiali[sz]ed|data race|memory leak/i
const BREAKING = /\bbreaking[ -]change/i
const TAKES_OUT = /^\s*(server|llama|common|chat|jinja)\b.*\b(remove[sd]?|rm|drop(s|ped)?|deprecate[sd]?|rename[sd]?)\b/i
/** What a title calls the thing a flag sets; it seldom writes the flag itself. */
const FLAG_WORDS: Record<string, RegExp> = {
  '--ctx-checkpoints': /context checkpoint/i, '--cache-ram': /prompt cache\b/i, '--reasoning-budget': /reasoning budget/i,
  '--slot-save-path': /slot (save|restore)/i,
}

/** `short` is the group in the sentence that counts them; null for the one that speaks against an update. */
export type ChangeGroup = { heading: string; short: string | null; titles: string[]; more: number }

/** A title as one safe line: no control or direction characters, no run of spaces, bounded. It is other people's text. */
export function plainTitle(message: string): string {
  const line = (message.split('\n')[0] ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim()
  return line.length > 160 ? `${line.slice(0, 159)}…` : line
}

/** The title, and the commit when the title carries no pull request number. */
const quoted = (c: Commit): string => {
  const t = plainTitle(c.message)
  return /#\d+/.test(t) ? t : `${t} (commit ${c.sha.slice(0, 9)})`
}

/**
 * The changes that touch this PC, each in the first group it fits, and how many were left out. `flags` and
 * `architectures` are this PC's own. Pure.
 */
export function materialChanges(commits: Commit[], o: { flags: string[]; architectures: string[] }): { groups: ChangeGroup[]; quoted: number; others: number } {
  // An architecture named like the library itself would match every commit.
  const archs = o.architectures.filter(a => a !== '' && a !== 'llama')
  const word = (w: string): RegExp => new RegExp(`(^|[^\\w-])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'i')
  const archRe = archs.map(word)
  const flagRe = o.flags.map(word)
  const flagWords = o.flags.flatMap(f => (FLAG_WORDS[f] ? [FLAG_WORDS[f]!] : []))
  const groups: Array<{ heading: string; short: string | null; cap: number; takes: (title: string, text: string) => boolean }> = [
    { heading: 'Security or memory safety, by the change\'s own words', short: 'that speak of security or memory safety', cap: 20, takes: (t, x) => SECURITY_TITLE.test(t) || SECURITY_TEXT.test(x) },
    { heading: 'Called a breaking change, or takes something out of the server', short: null, cap: 20, takes: (t, x) => BREAKING.test(x) || TAKES_OUT.test(t) },
    { heading: 'What CynCo\'s own start options set', short: 'to what CynCo\'s start options set', cap: 20, takes: (t, x) => flagRe.some(r => r.test(x)) || flagWords.some(r => r.test(t)) },
    { heading: `The architecture of your model's file (${archs.join(', ')})`, short: 'to your model\'s architecture', cap: 12, takes: (_t, x) => archRe.some(r => r.test(x)) },
    { heading: 'Chat template and tool calls', short: 'to chat templates and tool calls', cap: 10, takes: t => /^\s*(chat|jinja)\b|\b(tools?|tool_choice|templates?|parser|schema|grammar)\b/i.test(t) },
    { heading: 'The server', short: 'to the server', cap: 10, takes: t => /^\s*(server|vendor)\b/i.test(t) && !/\(test\)/i.test(t) },
    { heading: 'CUDA (your graphics card)', short: 'to the CUDA code', cap: 10, takes: t => /\bcuda\b/i.test(t) },
  ]
  const found = groups.map(() => [] as string[])
  let others = 0
  for (const c of commits) {
    const title = plainTitle(c.message)
    const at = runsHere(title) ? groups.findIndex(g => g.takes(title, c.message)) : -1
    if (at < 0) others++
    else found[at]!.push(quoted(c))
  }
  const out = groups.map((g, i) => ({ heading: g.heading, short: g.short, titles: found[i]!.slice(0, g.cap), more: Math.max(0, found[i]!.length - g.cap) }))
  return { groups: out.filter(g => g.titles.length > 0), quoted: commits.length - others, others }
}

/** The advisories the publisher put out after `since` and does not say were fixed at or before build `from`. Pure. */
export function newAdvisories(advisories: Advisory[], since: string, from: number): Advisory[] {
  return advisories.filter(a => {
    const fixedIn = /\bb(\d{3,6})\b/.exec(a.patched)
    return a.publishedAt > since && !(fixedIn && Number(fixedIn[1]) <= from)
  })
}

// ─── The archive ────────────────────────────────────────────────────────────────────────────────

/** The Windows CUDA server archive of a release for the runtime that is here (`13.5.37`), else the newest CUDA it offers; null when it holds none. */
export function cudaAsset(assets: Asset[], runtime: string | null): { server: Asset; cuda: string; runtime: Asset | null } | null {
  const major = runtime ? Number(runtime.split('.')[0]) : null
  const all = assets.flatMap(a => {
    const m = /^llama-b\d+-bin-win-cuda-(\d+)\.(\d+)-x64\.zip$/.exec(a.name)
    return m ? [{ a, major: Number(m[1]), minor: Number(m[2]) }] : []
  }).sort((x, y) => Number(y.major === major) - Number(x.major === major) || y.major - x.major || y.minor - x.minor)
  const best = all[0]
  if (!best) return null
  const cuda = `${best.major}.${best.minor}`
  return { server: best.a, cuda, runtime: assets.find(a => a.name === `cudart-llama-bin-win-cuda-${cuda}-x64.zip`) ?? null }
}

// ─── The words ──────────────────────────────────────────────────────────────────────────────────

const b = (n: number): string => `b${n}`
const day = (iso: string): string => iso.slice(0, 10)
const mb = (bytes: number): string => `${Math.round(bytes / 1e6)} MB`
const list = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`
const archive = (a: Asset): string => `${a.name}, ${mb(a.size)}${a.digest ? `, ${a.digest.replace(':', ' ')}` : ', no digest published'}`

function ageText(publishedAt: string, now: Date): string {
  const ms = now.getTime() - new Date(publishedAt).getTime()
  if (ms < 2 * 3_600_000) return `${Math.max(0, Math.round(ms / 60_000))} minutes`
  return ms < 2 * DAY_MS ? `${Math.round(ms / 3_600_000)} hours` : `${Math.floor(ms / DAY_MS)} days`
}

/**
 * The notice. Null when no change between the two builds touches this PC by the rules above and the publisher
 * published no advisory since: there is nothing to decide.
 */
export function buildNotice(f: BuildFacts): { title: string; body: string; question: NoticeQuestion } | null {
  const from = b(f.from.build), to = f.newest.tag
  const changes = materialChanges(f.commits, { flags: f.flags, architectures: [...new Set(f.served.map(s => s.architecture ?? ''))].filter(Boolean) })
  // With more changes than were read, the served build's own date is not known: the oldest commit read stands in for it.
  const advisories = newAdvisories(f.advisories ?? [], f.from.date ?? f.commits[f.commits.length - 1]?.date ?? '', f.from.build)
  if (changes.quoted === 0 && advisories.length === 0) return null

  const behind = f.served.filter(s => s.build < f.newest.build)
  const at = (build: number) => f.installed.filter(i => i.build === build).map(i => i.folder)
  const here = at(f.newest.build)
  /** The newest build that is installed, is newer than the served one and is not the newest of all: moving there needs no download. */
  const step = f.installed.map(i => i.build ?? 0).filter(n => n > f.from.build && n < f.newest.build).sort((x, y) => y - x)[0]
  const asset = cudaAsset(f.newest.assets, f.cudaRuntime)
  const out: string[] = []
  const say = (...lines: string[]) => { out.push(...lines) }

  say(`${list(behind.map(s => s.model))} ${behind.length === 1 ? 'runs' : 'run'} on llama.cpp ${from}${f.from.date ? `, of ${day(f.from.date)}` : ''}. The newest build is ${to}, published ${f.newest.publishedAt.slice(0, 16).replace('T', ' ')} UTC, ${plural(f.commits.length + f.unread, 'change', 'changes')} later. ${changes.quoted} of them name something this PC uses; they are listed below by kind, in the publisher's own words, with the pull request number. None of them was tried with ${behind.length === 1 ? 'this model' : 'these models'}, so what they do here is not known.`)

  say('', 'ON THIS PC')
  for (const s of f.served) say(`- ${s.model} on ${b(s.build)} (${s.profiles.length === 1 ? 'profile' : 'profiles'} ${list(s.profiles)})`)
  say(`- installed: ${f.installed.map(i => `${i.build === null ? 'a build that did not say its number' : b(i.build)} in ${i.folder}`).join(', ') || 'no build'}`)
  say(`- NVIDIA driver ${f.driver ?? 'not read'}, CUDA runtime ${f.cudaRuntime ?? 'not read'} (beside ${from}), bun ${f.bun ?? 'not read'}. Whether newer ones exist was not looked up.`)

  say('', 'WHAT WOULD CHANGE')
  if (f.advisories === null) say('llama.cpp\'s security advisories could not be read this time.')
  else if (advisories.length === 0) {
    const last = f.advisories[0]
    say(`Security advisories published by llama.cpp since ${from}: none.${last ? ` (The last one it published: ${last.id}, ${day(last.publishedAt)}.)` : ''}`)
  } else {
    say(`Security advisories published by llama.cpp since ${from}: ${advisories.length}`)
    for (const a of advisories) say(`- ${a.id}, ${a.severity}: ${plainTitle(a.summary)}. Fixed in, as published: ${plainTitle(a.patched) || 'not said'}`)
  }
  for (const g of changes.groups) {
    say('', `${g.heading}: ${g.titles.length + g.more}`)
    for (const t of g.titles) say(`- ${t}`)
    if (g.more > 0) say(`- and ${g.more} more`)
  }
  say('', `Not quoted: ${changes.others} other changes (other makers' cards, other models, the server's own web page, the core library, conversion, tests).${f.unread > 0 ? ` ${f.unread} older ones were not read.` : ''}`)
  say(`All of them: ${COMPARE}${from}...${to}`)

  say('', 'FOR')
  const counted = changes.groups.filter(g => g.short !== null)
  if (counted.length > 0) say(`- The changes above: ${list(counted.map(g => `${g.titles.length + g.more} ${g.short}`))}.`)
  if (advisories.length > 0) say(`- The ${plural(advisories.length, 'advisory', 'advisories')} named above.`)
  if (here.length > 0) say(`- ${to} is installed already (${list(here)}), so nothing has to be downloaded.`)
  if (step !== undefined) say(`- ${b(step)} is installed already (${list(at(step))}): moving to that one instead needs no download.`)
  const served = behind.find(s => s.tokPerSec !== null)
  for (const m of f.measured) {
    say(`- Measured here on ${day(m.at)}: another file, ${m.model}, wrote at ${m.tokPerSec} tok/s on ${b(m.build)} (agentic median)${served ? `, where the record of ${served.model} on ${b(served.build)} says ${served.tokPerSec}` : ''}. Not like for like: it is a different file.`)
  }
  say(`- Builds are installed side by side: ${from} stays where it is, and going back is naming it again.`)

  say('', 'AGAINST')
  if (here.length === 0) {
    say(asset
      ? `- A download you approve first: ${archive(asset.server)}.`
      : '- A download you approve first; this release names no Windows CUDA archive yet.')
    if (asset) {
      const same = f.cudaRuntime !== null && f.cudaRuntime.startsWith(`${asset.cuda}.`)
      say(same
        ? `- The runtime files it needs are CUDA ${asset.cuda}'s, the version that is here already (${f.cudaRuntime}).`
        : `- It is built for CUDA ${asset.cuda} and the runtime here is ${f.cudaRuntime ?? 'not known'}, so its runtime archive too: ${asset.runtime ? archive(asset.runtime) : 'none is in the release'}.`)
    }
  }
  say(`- A qualification run on the new build for ${list(behind.map(s => s.model))}, which holds the graphics card while it runs. Until it has passed, no mission or scheduled task starts on ${behind.length === 1 ? 'that model' : 'those models'}.`)
  const takesOut = changes.groups.find(g => g.short === null)
  if (takesOut) say(`- ${plural(takesOut.titles.length + takesOut.more, 'change above is called breaking or takes', 'changes above are called breaking or take')} something out of the server. Whether CynCo rests on it was not looked at.`)
  say('- An edit of the model\'s model.yaml, which names its build, and the models record taken again after it.')
  say(`- It does not move what stays on ${f.pinned.build}: ${list(['the brain\'s build', ...f.pinned.models])}.`)
  say(`- ${to} was ${ageText(f.newest.publishedAt, f.now)} old when this was written. llama.cpp publishes several builds a day, and these are its pre-releases.`)

  say('', 'A yes is kept here and starts nothing by itself. The update is then a sitting, run by you or by a session you ask.')
  return {
    title: `llama.cpp ${to} is out, and ${behind.length === 1 ? 'your model runs' : 'your models run'} on ${from}`,
    body: out.join('\n'),
    question: {
      text: `Update ${list(behind.map(s => s.model))} from ${from}?`,
      answers: [
        { id: 'update', label: `Yes, to ${to}` },
        ...(step !== undefined ? [{ id: 'installed', label: `Yes, to ${b(step)}, installed already` }] : []),
        { id: 'not-now', label: 'Not now' },
      ],
    },
  }
}
