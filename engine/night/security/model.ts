/**
 * engine/night/security/model.ts: what the security watch makes of its readings. Pure: no file, no process, no clock.
 *
 * Two kinds of finding. An **item** is a thing that is there (a listener, a task, a paired device, an administrator),
 * keyed so that the same thing tomorrow has the same key, with a line that says what it is; what the owner has taken as
 * normal is a set of items, and a change is an item that is new, whose line changed, or (for the kinds where that
 * matters) that is gone. A **problem** is wrong whatever was there before (protection off, the token file open to
 * others, the desk's port served on the tailnet) and is said every night it is there.
 *
 * Every name quoted is other people's text (a task's name, a program's path, a device's label): it is made one plain
 * line (`plainTitle`, the build check's), so nothing in it can break the notice's layout.
 */
import { plainTitle } from '../../daemon/buildNotice.js'
import { PHRASE_MEANS, firewallPhrase, profileNames, ruleLine, PROFILE_NAMES, type FirewallReading } from './firewall.js'
import type { Hole, InstalledReading, PackageReading } from './packages.js'
import type { Read, WindowsReadings } from './windowsReadings.js'

export type Device = { name: string; label: string; createdAt: string | null; lastSeenAt: string | null }
export type Readings = WindowsReadings & {
  devices: Read<Device[]>
  /** null: no latch and the guard folder can be used; else what is wrong with it. */
  latch: Read<string | null>
  /** null: the models record matches the models folder; else what does not. */
  models: Read<string | null>
  /** What the repository's lock files pin. */
  packages: Read<PackageReading>
  /** What is installed here of the Python packages its lists name, and what those need. */
  python: Read<InstalledReading>
}

/** The kinds of item, in the order a notice lists them. `gone`: whether a thing that went away is a change worth saying. */
export const KINDS = [
  { id: 'listener', label: 'Programs listening for connections', gone: false },
  { id: 'task', label: 'Scheduled tasks', gone: true },
  { id: 'run', label: 'Programs started at sign-in (the Run keys)', gone: true },
  { id: 'startup', label: 'The Startup folders', gone: true },
  { id: 'service', label: 'Services that start with Windows', gone: true },
  { id: 'device', label: 'Phones and devices paired with CynCo', gone: true },
  { id: 'peer', label: 'Machines on your tailnet', gone: false },
  { id: 'serve', label: 'What Tailscale serves from this PC', gone: true },
  { id: 'account', label: 'Local accounts', gone: true },
  { id: 'admin', label: 'Administrators of this PC', gone: true },
  { id: 'remote', label: 'Ways in from another machine', gone: false },
  { id: 'share', label: 'Folders shared on the network', gone: true },
  { id: 'restart', label: 'Windows updates', gone: false },
  { id: 'hole', label: 'Known holes in the packages CynCo uses', gone: false },
  { id: 'fwrule', label: 'Firewall rules that let connections in', gone: false },
  { id: 'fwprofile', label: 'Firewall profiles', gone: false },
] as const
export type Kind = typeof KINDS[number]['id']

export const kindOf = (key: string): Kind => key.slice(0, key.indexOf('|')) as Kind
const label = (k: Kind): string => KINDS.find(x => x.id === k)!.label
/** One plain line: a name's own line breaks become spaces rather than cutting it short. */
const plain = (s: string): string => plainTitle(s.replace(/[\r\n\u2028\u2029]+/g, ' ')) || '(no name)'
const day = (iso: string | null | undefined): string => (iso ? iso.slice(0, 10) : 'an unknown day')

/** The firewall's three readings, as `firewall.ts` takes them. */
export const firewallOf = (r: Readings): FirewallReading => ({ rules: r.firewallRules, state: r.firewallState, networks: r.networks })

/** The known holes of every package reading that was taken. */
export const holesOf = (r: Readings): Hole[] => [...(r.packages.ok ? r.packages.value.holes : []), ...(r.python.ok ? r.python.value.holes : [])]

/** Which network an address listens on. */
export function addressClass(address: string): 'loopback' | 'all' | 'tailnet' | 'link' | 'network' {
  const a = address.toLowerCase()
  if (a === '::1' || a.startsWith('127.')) return 'loopback'
  if (a === '0.0.0.0' || a === '::') return 'all'
  const m = /^100\.(\d+)\./.exec(a)
  if ((m && Number(m[1]) >= 64 && Number(m[1]) <= 127) || a.startsWith('fd7a:115c:a1e0:')) return 'tailnet'
  if (a.startsWith('fe80:') || a.startsWith('169.254.')) return 'link'
  return 'network'
}

const WHERE = { loopback: 'this PC only', all: 'every network', tailnet: 'the tailnet', link: 'the local link', network: 'the local network' }
/** Windows hands ports from 49152 up to whoever asks; a program on one of them has another each start. */
const DYNAMIC_FROM = 49152
/** Per-user services carry a suffix that changes at every sign-in (`CDPUserSvc_5f2a1`). */
const userSuffix = (s: string): string => s.replace(/_[0-9a-f]{4,8}$/i, '')

/** The kinds whose keys and lines name a program by its path, or a thing by a name its own updater changes. */
const UPDATED_KINDS: ReadonlySet<Kind> = new Set<Kind>(['listener', 'task', 'run', 'startup', 'service', 'fwrule'])
/** Four numbers that could be an address, each 0 to 255: never read as a version, wherever they stand. */
const couldBeAddress = (v: string): boolean => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(v) && v.split('.').every(n => Number(n) <= 255)
const asVersion = (v: string): string => (couldBeAddress(v) ? v : '<version>')
/**
 * A version where an updater puts one, read as `<version>` (F343). Three places, three numbers at least:
 * a folder named after it between two folders (`...\Platform\4.18.26100.4-0\...`, and `...\app-1.0.9175\...`), an app
 * package's (`Claude_19.9903.1.0_x64__...`), and one that ends a name of three letters or more
 * (`GoogleUpdaterService159.0.8140.0`). Four numbers that could be an address stay as they are in all three, so a
 * share on another machine, an address handed to a program (glued to its switch or not) and a web address are kept:
 * a folder `1.2.3.4` therefore reads as a change at every update, which is the safe side of the two.
 */
const versionless = (s: string): string => s
  .replace(/(?<=[^\\/]\\(?:app-)?)\d+(?:\.\d+){2,}(?:-\d+)?(?=\\)/gi, asVersion)
  .replace(/(?<=_)\d+(?:\.\d+){2,}(?=_)/g, asVersion)
  .replace(/(?<=[a-z]{3})\d+(?:\.\d+){2,}(?=$|[\s)"'|{:,;\\])/gi, asVersion)
/** The identifier Windows puts in the names of some of its own tasks, and replaces with another when it makes them again. */
const TASK_ID = /\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}/gi

/**
 * A key as it reads whatever version is installed tonight, so that an update is not a change. `steadyLine` is the same
 * for the line beside it; of a task only the name loses its identifier, what the task runs keeps every one. Both leave
 * what they made alone when given it again, which is how a state kept before this rule is read by it (`watch.ts`).
 */
export function steadyKey(key: string): string {
  const kind = kindOf(key)
  if (!UPDATED_KINDS.has(kind)) return key
  return versionless(kind === 'task' ? key.replace(TASK_ID, '{id}') : key)
}
export function steadyLine(kind: Kind, line: string): string {
  if (!UPDATED_KINDS.has(kind)) return line
  if (kind !== 'task') return versionless(line)
  const runs = line.indexOf(' runs ')
  return versionless(runs < 0 ? line.replace(TASK_ID, '{id}') : line.slice(0, runs).replace(TASK_ID, '{id}') + line.slice(runs))
}

/** How an item's line is written from its fields: `f` for a field, `name` for the thing's own name. */
type Fields = (f: (s: string) => string, name: (s: string) => string) => string
const AND = '; and '
/** The lines under one key as one text, in one order whatever order Windows listed them in; `linesOf` reads them back. */
export const linesAsOne = (lines: Iterable<string>): string => [...new Set(lines)].sort().join(AND)
export const linesOf = (text: string): string[] => text.split(AND)

/**
 * Every item the readings show, keyed. A reading that was not taken gives none, and its kind is left out of `read`.
 * `items` is what is compared from night to night; `shown` is the same things as they are on this PC tonight, version
 * and identifier and all, which is how a notice names a new one so that it can be found. Two things that read as one
 * name (two tasks that differ by their identifier alone) share a key and are both kept, so a second one beside a
 * known one is a change (F343).
 */
export function itemsOf(r: Readings): { items: Map<string, string>; read: Set<Kind>; shown: Map<string, string> } {
  const steady = new Map<string, Set<string>>()
  const asIs = new Map<string, Set<string>>()
  const read = new Set<Kind>()
  const put = (lines: Map<string, Set<string>>, key: string, line: string): void => { lines.set(key, (lines.get(key) ?? new Set<string>()).add(line)) }
  // A field is made steady before it is cut to its length, so a version the cut would have split is still read as one.
  const add = (kind: Kind, id: string, line: Fields): void => {
    const key = steadyKey(`${kind}|${id.toLowerCase()}`)
    const f = UPDATED_KINDS.has(kind) ? (s: string): string => plain(versionless(s)) : plain
    const name = kind === 'task' ? (s: string): string => plain(versionless(s.replace(TASK_ID, '{id}'))) : f
    put(steady, key, steadyLine(kind, line(f, name)))
    put(asIs, key, line(plain, plain))
  }
  const take = <T>(kind: Kind, reading: Read<T>, each: (v: T) => void): void => { if (reading.ok) { read.add(kind); each(reading.value) } }

  take('listener', r.listeners, ls => {
    for (const l of ls) {
      const where = addressClass(l.address)
      const port = l.port >= DYNAMIC_FROM ? 'a port Windows hands out (49152 and up)' : `port ${l.port}`
      add('listener', `${where}|${l.port >= DYNAMIC_FROM ? 'dynamic' : l.port}|${l.program}`, f => `${f(l.program)} on ${WHERE[where]}, ${port}`)
    }
  })
  take('task', r.tasks, ts => { for (const t of ts) add('task', t.path, (f, name) => `${name(t.path)} runs ${f(t.runs)}${t.state === 'Disabled' ? ' (switched off)' : ''}`) })
  take('run', r.runKeys, rs => { for (const e of rs) add('run', `${e.key}|${e.name}`, f => `${f(e.name)} (${f(e.key)}) runs ${f(e.command)}`) })
  take('startup', r.startupFiles, files => { for (const file of files) add('startup', `${file.folder}|${file.name}`, f => `${f(file.name)}${file.target ? ` starts ${f(file.target)}` : ''}`) })
  take('service', r.services, ss => { for (const s of ss) add('service', userSuffix(s.name), f => `${f(userSuffix(s.display) || s.name)}: ${f(s.path)}`) })
  take('device', r.devices, ds => { for (const d of ds) add('device', d.name, f => `${f(d.label || 'a device without a name')}, paired ${day(d.createdAt)}`) })
  take('account', r.accounts, as => { for (const a of as) add('account', a.name, f => `${f(a.name)}${a.enabled ? '' : ' (switched off)'}`) })
  take('admin', r.admins, as => { for (const a of as) add('admin', a.name, f => `${f(a.name)}${a.kind ? ` (${f(a.kind)})` : ''}`) })
  take('remote', r.remote, d => {
    add('remote', 'rdp', () => `Remote Desktop is ${d.rdp === null ? 'not set either way' : d.rdp ? 'on' : 'off'}`)
    add('remote', 'sshd', f => (d.sshd ? `An SSH server is installed: ${f(d.sshd)}` : 'No SSH server is installed'))
  })
  take('share', r.shares, ss => { for (const s of ss) add('share', s.name, f => `${f(s.name)}${s.path ? ` shares ${f(s.path)}` : ''}`) })
  take('restart', r.restart, x => { if (x.updates || x.servicing) add('restart', 'pending', () => 'Windows is waiting for a restart to finish installing updates') })
  // The line names the hole and not its summary: a known hole's summary is not asked again, and the line must not change.
  const holes = (p: { holes: Hole[] }): void => { for (const h of p.holes) add('hole', `${h.id}|${h.pkg}|${h.version}`, f => `${f(h.pkg)} ${f(h.version)}: ${f(h.id)}`) }
  take('hole', r.packages, holes)
  take('hole', r.python, holes)
  // A rule's name is its display name, which two rules may share: the key adds its program and the addresses it is limited to.
  take('fwrule', r.firewallRules, rules => { for (const x of rules.filter(x => x.allow)) add('fwrule', `${x.name}|${x.program}|${x.local}`, f => f(ruleLine(x))) })
  take('fwprofile', r.firewallState, st => {
    for (const p of st.profiles) {
      add('fwprofile', PROFILE_NAMES[p.type], () => `The ${PROFILE_NAMES[p.type]} profile: firewall ${p.enabled ? 'on' : 'off'}, ${p.blockAll ? 'every incoming connection blocked' : p.inboundAllow ? 'incoming connections allowed by default' : 'incoming connections blocked by default'}`)
    }
  })
  if (r.tailscale.ok) {
    const t = r.tailscale.value
    if (!t.installed) { read.add('peer'); read.add('serve') }
    else {
      take('peer', t.peers, ps => { for (const p of ps) add('peer', p.id, f => `${f(p.host)}${p.os ? ` (${f(p.os)})` : ''}`) })
      take('serve', t.serve, s => { for (const x of s.routes) add('serve', `${x.port}|${x.path}`, f => `port ${f(x.port)}, ${f(x.path)} goes to ${f(x.target)}`) })
    }
  }
  const joined = (lines: Map<string, Set<string>>): Map<string, string> => new Map([...lines].map(([key, set]) => [key, linesAsOne(set)]))
  return { items: joined(steady), read, shown: joined(asIs) }
}

export type Change = { key: string; was: string | null; now: string | null }

/** What differs between what is normal and what is there, for the kinds that were read. Sorted by kind, then line. */
export function changesFrom(normal: Record<string, string>, items: Map<string, string>, read: Set<Kind>): Change[] {
  const out: Change[] = []
  for (const [key, now] of items) {
    const was = normal[key] ?? null
    if (was !== now) out.push({ key, was, now })
  }
  for (const [key, was] of Object.entries(normal)) {
    const kind = kindOf(key)
    if (!items.has(key) && read.has(kind) && KINDS.find(k => k.id === kind)?.gone) out.push({ key, was, now: null })
  }
  const order = (k: string): number => KINDS.findIndex(x => x.id === kindOf(k))
  return out.sort((a, b) => order(a.key) - order(b.key) || ((a.now ?? a.was!) < (b.now ?? b.was!) ? -1 : 1))
}

/** `normal` with the changes the owner said were theirs taken in. */
export function acceptChanges(normal: Record<string, string>, changes: Change[]): Record<string, string> {
  const out = { ...normal }
  for (const c of changes) {
    if (c.now === null) delete out[c.key]
    else out[c.key] = c.now
  }
  return out
}

const DAY_MS = 86_400_000
/** Defender's signatures this many days old or more are a problem: Windows updates them several times a day. */
export const SIGNATURES_STALE_DAYS = 3
/** A Tailscale key that expires within this many days is said. */
export const KEY_EXPIRY_WARN_DAYS = 14

/** What is wrong whatever was there before, each a sentence with what the owner could do. `since`: threats found after it are new. */
export function problemsOf(r: Readings, o: { now: Date; since: Date; deskPort: number }): string[] {
  const out: string[] = []
  if (r.defender.ok) {
    const d = r.defender.value
    if (!d.service || !d.antivirus) out.push('Microsoft Defender\'s antivirus is not running. If you installed another antivirus, that is expected; if not, open Windows Security and turn it back on.')
    else if (!d.realTime) out.push('Microsoft Defender\'s real-time protection is off. Open Windows Security, Virus and threat protection, and turn it back on.')
    if (d.ageDays !== null && d.ageDays >= SIGNATURES_STALE_DAYS) out.push(`Defender's virus definitions are ${d.ageDays} days old (last updated ${day(d.updated)}). Windows Update or Windows Security can update them.`)
  }
  if (r.threats.ok) {
    for (const t of r.threats.value.filter(t => Date.parse(t.at) > o.since.getTime())) {
      const where = t.resources.slice(0, 2).map(plain).join('; ')
      out.push(`Defender found ${plain(t.name)} on ${day(t.at)}${where ? ` in ${where}` : ''}. Windows Security, Protection history, says what it did about it.`)
    }
  }
  if (r.firewall.ok) for (const p of r.firewall.value.filter(p => !p.enabled)) out.push(`The Windows firewall is off for the ${plain(p.name)} network profile. Windows Security, Firewall and network protection, turns it back on.`)
  if (r.tokenAcl.ok && !r.tokenAcl.value.missing && r.tokenAcl.value.others.length > 0) {
    out.push(`CynCo's token file can also be opened by ${r.tokenAcl.value.others.map(plain).join(', ')}; it should be yours alone. Ask a session to restrict it again (the engine does it when it writes the file).`)
  }
  if (r.tailscale.ok && r.tailscale.value.installed) {
    const t = r.tailscale.value
    if (t.serve.ok) {
      const desk = new RegExp(`^https?://(127\\.0\\.0\\.1|localhost|\\[::1\\]):${o.deskPort}(/|$)`, 'i')
      for (const x of t.serve.value.routes.filter(x => desk.test(x.target))) {
        out.push(`Tailscale serves the desk's own dashboard port (${plain(x.target)}) on port ${plain(x.port)}: a phone that reaches it is treated as this PC and is handed the desk's token (F209). It should point at the proxy port; scripts\\phone-https.ps1 sets it.`)
      }
      for (const port of t.serve.value.funnel) out.push(`Tailscale Funnel opens port ${plain(port)} of this PC to the whole internet, not only your tailnet. "tailscale funnel" in a terminal turns it off.`)
    }
    if (t.keyExpiry) {
      const left = (Date.parse(t.keyExpiry) - o.now.getTime()) / DAY_MS
      if (left <= 0) out.push(`This PC's Tailscale key expired on ${day(t.keyExpiry)}: the phone cannot reach it until you sign in to Tailscale again.`)
      else if (left <= KEY_EXPIRY_WARN_DAYS) out.push(`This PC's Tailscale key expires on ${day(t.keyExpiry)}. Sign in to Tailscale again before then, or turn key expiry off for this PC in the Tailscale admin page, or the phone loses its way in.`)
    }
  }
  if (r.latch.ok && r.latch.value) out.push(`CynCo's integrity guard: ${plain(r.latch.value)}`)
  if (r.models.ok && r.models.value) out.push(`CynCo's models record: ${plain(r.models.value)}`)
  return out
}

/** Every reading that was not taken, as `<what>: not read: <why>`. */
export function notReadOf(r: Readings): string[] {
  const out: string[] = []
  const say = (what: string, x: Read<unknown>): void => { if (!x.ok) out.push(`${what}: not read: ${plain(x.why)}`) }
  say('What listens on this PC', r.listeners)
  say('Scheduled tasks', r.tasks)
  say('The Run keys', r.runKeys)
  say('The Startup folders', r.startupFiles)
  say('Services that start with Windows', r.services)
  say('Microsoft Defender', r.defender)
  say('What Defender found', r.threats)
  say('The Windows firewall', r.firewall)
  say('The firewall\'s rules', r.firewallRules)
  say('The firewall\'s profiles in use and their defaults', r.firewallState)
  say('Which profile each network connection is on', r.networks)
  say('Whether Windows waits for a restart', r.restart)
  say('Local accounts', r.accounts)
  say('Administrators', r.admins)
  say('Remote Desktop and SSH', r.remote)
  say('Shared folders', r.shares)
  say('Who may open CynCo\'s token file', r.tokenAcl)
  say('Tailscale', r.tailscale)
  if (r.tailscale.ok && r.tailscale.value.installed) {
    say('The tailnet\'s machines and this PC\'s key', r.tailscale.value.peers)
    say('What Tailscale serves', r.tailscale.value.serve)
  }
  say('Paired devices', r.devices)
  say('CynCo\'s integrity guard', r.latch)
  say('CynCo\'s models record', r.models)
  say('Known holes in the repository\'s packages', r.packages)
  say('Known holes in the Python packages installed here', r.python)
  return out
}

// ─── Words ──────────────────────────────────────────────────────────────────────────────────────

export const ANSWER_MINE = 'mine'
export const ANSWER_LOOK = 'look'
/** The first look's question and the changes' question; the ids are what `watch.ts` acts on. */
export const FIRST_QUESTION = {
  text: 'Is this your PC as you know it?',
  answers: [{ id: ANSWER_MINE, label: 'Yes, this is my PC' }, { id: ANSWER_LOOK, label: 'No, something here is not mine' }],
}
export const CHANGES_QUESTION = {
  text: 'Were these changes yours?',
  answers: [{ id: ANSWER_MINE, label: 'That was me, or I know about it' }, { id: ANSWER_LOOK, label: 'I don\'t know this: keep warning me' }],
}

/** Lines kept of one kind in a notice; the rest are counted. */
const PER_KIND = 15
const BODY_MAX = 19_000
const STANDING = 'The security watch reads and reports; it changed nothing on this PC. It stopped no program, closed no port, removed no task and revoked no device.'

/** A line that starts with two spaces is a sub-line of the one above it. */
const bullets = (lines: string[]): string => lines.map(l => (l.startsWith('  ') ? `  - ${l.trimStart()}` : `- ${l}`)).join('\n')
const fit = (body: string): string => (body.length <= BODY_MAX ? body : `${body.slice(0, BODY_MAX)}\n\n(The rest was cut: the notice would have been too long.)`)

/** Known holes, one line a package version: which lock file or that it is installed, how many, their ids and one summary. */
export function holeGroups(holes: Hole[]): string[] {
  const by = new Map<string, Hole[]>()
  for (const h of holes) by.set(`${h.pkg}\u0000${h.version}`, [...(by.get(`${h.pkg}\u0000${h.version}`) ?? []), h])
  return [...by.values()].map(hs => {
    const ids = [...new Set(hs.map(h => plain(h.id)))]
    const summary = hs.map(h => h.summary).find((x): x is string => !!x && x !== 'not looked up tonight')
    return `${plain(hs[0]!.pkg)} ${plain(hs[0]!.version)}: ${ids.length} known hole${ids.length === 1 ? '' : 's'} (${ids.join(', ')})${summary ? `; for one: ${plain(summary)}` : ''}`
  })
}

/** Programs Windows itself runs that listen; a program under the Windows folder is Windows' own too. */
const WINDOWS_PROGRAMS = new Set(['system', 'svchost.exe', 'services.exe', 'lsass.exe', 'wininit.exe', 'spoolsv.exe', 'smss.exe', 'csrss.exe', 'winlogon.exe'])
const isWindowsOwn = (program: string): boolean =>
  WINDOWS_PROGRAMS.has(program.toLowerCase()) || /^[a-z]:\\windows\\/i.test(program)
const portsText = (ports: number[]): string => {
  const fixed = [...new Set(ports.filter(p => p < DYNAMIC_FROM))].sort((a, b) => a - b)
  const dyn = new Set(ports.filter(p => p >= DYNAMIC_FROM)).size
  const parts = [fixed.length ? `port${fixed.length === 1 ? '' : 's'} ${fixed.join(', ')}` : '', dyn ? `${dyn} port${dyn === 1 ? '' : 's'} Windows hands out` : '']
  return parts.filter(Boolean).join(' and ')
}

/**
 * Listeners off loopback, said for someone who is not an engineer: Windows' own in one line with their ports, every
 * other program on a line of its own with where it listens, then why that is not yet "another machine can get in".
 */
export function reachableLines(open: Array<{ address: string; port: number; program: string }>, fw?: FirewallReading): string[] {
  if (!open.length) return []
  /** Ports grouped by what the firewall says of them: "ports 135, 445: firewall: ..." when they differ. */
  const byPhrase = (ls: typeof open): string => {
    const groups = new Map<string, number[]>()
    for (const l of ls) { const f = firewallPhrase(fw, l); groups.set(f, [...(groups.get(f) ?? []), l.port]) }
    if (groups.size === 1) return [...groups.keys()][0]!
    return [...groups].map(([f, ports]) => `${portsText(ports)}: ${f}`).join('; ')
  }
  const own = open.filter(l => isWindowsOwn(l.program))
  const mine = new Map<string, typeof open>()
  for (const l of open.filter(l => !isWindowsOwn(l.program))) mine.set(l.program, [...(mine.get(l.program) ?? []), l])
  const lines: string[] = []
  if (own.length) {
    const names = [...new Set(own.map(l => plain(l.program.split(/[\\/]/).pop() ?? l.program)))]
    lines.push(`Windows itself (${names.join(', ')}): ${portsText(own.map(l => l.port))}. ${capital(byPhrase(own))}.`)
  }
  for (const [program, ls] of [...mine].sort((a, b) => (a[0].toLowerCase() < b[0].toLowerCase() ? -1 : 1))) {
    const where = new Map<string, number[]>()
    for (const l of ls) { const w = WHERE[addressClass(l.address)]; where.set(w, [...(where.get(w) ?? []), l.port]) }
    lines.push(`${plain(program.split(/[\\/]/).pop() ?? program)}: ${[...where].map(([w, ports]) => `${w}, ${portsText(ports)}`).join('; ')}. ${capital(byPhrase(ls))}.`)
  }
  lines.push(PHRASE_MEANS)
  return lines
}

/** Which profile the network connections are on: " Network connections: 2 Public, 1 Private." */
function networksText(r: Readings): string {
  if (!r.networks.ok || r.networks.value.length === 0) return ''
  const n = new Map<string, number>()
  for (const c of r.networks.value) n.set(c.category || 'unknown', (n.get(c.category || 'unknown') ?? 0) + 1)
  return ` Network connections: ${[...n].map(([c, k]) => `${k} ${plain(c)}`).join(', ')}.`
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/** What the owner is shown as normal after the first look, in a few lines. */
export function normalSummary(r: Readings): string[] {
  const out: string[] = []
  if (r.listeners.ok) {
    const ls = r.listeners.value
    const open = ls.filter(l => addressClass(l.address) !== 'loopback')
    out.push(`${ls.length} listening sockets, ${ls.length - open.length} of them on this PC only.${open.length ? ' Listening where other machines could reach them:' : ' None listens where another machine could reach it.'}`)
    out.push(...reachableLines(open, firewallOf(r)).map(l => `  ${l}`))
  }
  const counts = [
    r.tasks.ok ? `${r.tasks.value.length} scheduled tasks` : null,
    r.runKeys.ok ? `${r.runKeys.value.length} programs started at sign-in` : null,
    r.startupFiles.ok ? `${r.startupFiles.value.length} in the Startup folders` : null,
    r.services.ok ? `${r.services.value.length} services that start with Windows` : null,
  ].filter(Boolean)
  if (counts.length) out.push(`What starts with this PC: ${counts.join(', ')}.`)
  if (r.devices.ok) {
    out.push(r.devices.value.length === 0 ? 'No phone or device is paired with CynCo.'
      : `Paired with CynCo: ${r.devices.value.map(d => `${plain(d.label || 'a device without a name')} (paired ${day(d.createdAt)}, last seen ${day(d.lastSeenAt)})`).join('; ')}.`)
  }
  if (r.admins.ok) out.push(`Administrators: ${r.admins.value.map(a => plain(a.name)).join(', ') || 'none could be named'}.`)
  if (r.accounts.ok) {
    const on = r.accounts.value.filter(a => a.enabled)
    out.push(`Local accounts: ${r.accounts.value.length}, switched on: ${on.map(a => plain(a.name)).join(', ') || 'none'}.`)
  }
  if (r.tailscale.ok) {
    const t = r.tailscale.value
    if (!t.installed) out.push('Tailscale is not installed.')
    else {
      const peers = t.peers.ok ? `${t.peers.value.length} other machines on the tailnet` : 'the tailnet could not be read'
      const serve = t.serve.ok ? (t.serve.value.routes.length ? `Tailscale serves ${t.serve.value.routes.map(x => `port ${plain(x.port)} ${plain(x.path)} to ${plain(x.target)}`).join('; ')}` : 'Tailscale serves nothing') : 'what Tailscale serves could not be read'
      out.push(`${peers}; ${serve}; this PC's key ${t.keyExpiry ? `expires on ${day(t.keyExpiry)}` : 'does not expire'}.`)
    }
  }
  if (r.remote.ok) out.push(`Remote Desktop: ${r.remote.value.rdp === null ? 'not set' : r.remote.value.rdp ? 'on' : 'off'}. SSH server: ${r.remote.value.sshd ? plain(r.remote.value.sshd) : 'not installed'}.`)
  if (r.shares.ok) {
    const own = r.shares.value.filter(s => s.type >= 2147483648 || /\$$/.test(s.name))
    const others = r.shares.value.filter(s => !own.includes(s))
    out.push(`Shared folders: ${others.length ? others.map(s => plain(s.name)).join(', ') : 'none'} besides Windows' own (${own.map(s => plain(s.name)).join(', ') || 'none'}).`)
  }
  if (r.defender.ok) out.push(`Defender: real-time protection ${r.defender.value.realTime ? 'on' : 'off'}, virus definitions from ${day(r.defender.value.updated)}.`)
  if (r.firewall.ok) {
    const st = r.firewallState.ok ? r.firewallState.value : null
    const inUse = st ? profileNames(st.current).join(' and ') || 'none' : null
    const allows = r.firewallRules.ok ? r.firewallRules.value.filter(x => x.allow).length : null
    out.push(`Firewall: ${r.firewall.value.map(p => `${plain(p.name)} ${p.enabled ? 'on' : 'off'}`).join(', ')}.${inUse ? ` Profiles in use: ${inUse}.` : ''}${allows !== null ? ` ${allows} enabled rules let connections in.` : ''}${networksText(r)}`)
  }
  if (r.packages.ok) {
    const pkgs = holeGroups(r.packages.value.holes).length
    out.push(`The repository's packages: ${r.packages.value.asked} asked at OSV; ${r.packages.value.holes.length} known holes in ${pkgs} of them${pkgs ? ' (listed above)' : ''}.`)
  }
  if (r.python.ok) {
    const p = r.python.value
    const pkgs = holeGroups(p.holes).length
    out.push(`The Python packages installed here (Python ${p.pythons.map(plain).join(' and ')}): ${p.asked} that CynCo uses asked at OSV; ${p.holes.length} known holes in ${pkgs} of them${pkgs ? ' (listed above)' : ''}.${p.missing.length ? ` Named in its lists and not installed: ${p.missing.map(plain).join(', ')}.` : ''}`)
  }
  return out
}

export function firstLookNotice(r: Readings, problems: string[], notRead: string[]): { title: string; body: string; question: typeof FIRST_QUESTION } {
  const wrong = [...problems, ...holeGroups(holesOf(r))]
  const parts = [
    'This is the first time the security watch has looked at this PC. From now on it looks each night while nothing is happening, and tells you only what changed and what is wrong.',
    wrong.length ? `What is wrong tonight:\n${bullets(wrong)}` : 'Nothing it checks is wrong tonight.',
    `What it now takes as normal:\n${bullets(normalSummary(r))}`,
    notRead.length ? `Not read tonight:\n${bullets(notRead)}` : '',
    `${STANDING} If you answer No, it takes nothing as normal and looks again tomorrow night; tell a session what is not yours.`,
  ]
  return { title: 'Security watch: a first look at this PC', body: fit(parts.filter(Boolean).join('\n\n')), question: FIRST_QUESTION }
}

/** What closes a known hole, said once under the list of what is wrong. */
export const HOLES_HELP = 'A known hole is closed by updating the package to a version without it: a session can do that with you, and names every download first.'

/**
 * The notice of a later night: what is wrong, then the changes by kind, then what was not read. `holeLines` are the
 * known holes of tonight (`holeGroups`): they stand with what is wrong, every night they are there, and are never a
 * kind of change the owner is asked about (F343).
 */
export function changesNotice(o: { changes: Change[]; problems: string[]; notRead: string[]; baselineAt: string; flagged: Set<string>; holeLines?: string[] }):
  { title: string; body: string; question?: typeof CHANGES_QUESTION } {
  const groups: string[] = []
  for (const k of KINDS) {
    const mine = o.changes.filter(c => kindOf(c.key) === k.id)
    if (!mine.length) continue
    const lines = mine.slice(0, PER_KIND).map(c => {
      const kept = o.flagged.has(c.key) ? ' (you asked to be warned about this again)' : ''
      if (c.was === null) return `new: ${c.now}${kept}`
      if (c.now === null) return `gone: ${c.was}${kept}`
      return `changed: was ${c.was}; now ${c.now}${kept}`
    })
    if (mine.length > PER_KIND) lines.push(`and ${mine.length - PER_KIND} more of this kind`)
    groups.push(`${label(k.id)}:\n${bullets(lines)}`)
  }
  const holes = o.holeLines ?? []
  const wrong = [...o.problems, ...holes]
  const n = o.changes.length
  const parts = [
    wrong.length ? `What is wrong tonight:\n${bullets(wrong)}` : '',
    holes.length ? HOLES_HELP : '',
    n ? `Changed since what you took as normal (${day(o.baselineAt)} or since):\n\n${groups.join('\n\n')}` : '',
    o.notRead.length ? `Not read tonight:\n${bullets(o.notRead)}` : '',
    n ? `${STANDING} If one of these is not yours, a session can look into it with you, or you can remove it yourself in Windows' own settings.` : STANDING,
  ]
  const title = n
    ? `Security watch: ${n} change${n === 1 ? '' : 's'}${wrong.length ? ` and ${wrong.length} thing${wrong.length === 1 ? '' : 's'} wrong` : ''}`
    : `Security watch: ${wrong.length} thing${wrong.length === 1 ? '' : 's'} wrong`
  return { title, body: fit(parts.filter(Boolean).join('\n\n')), ...(n ? { question: CHANGES_QUESTION } : {}) }
}
