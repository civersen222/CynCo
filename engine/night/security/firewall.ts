/**
 * engine/night/security/firewall.ts: what the Windows firewall's own settings say about a program that listens where
 * another machine could reach it. Read-only and without administrator rights (the owner's yes, 2026-12-14: "add a
 * read-only look at the firewall rules to the watch; change nothing on the PC").
 *
 * Read in the watch's one PowerShell (`windowsReadings.ts`): the firewall's policy object (`HNetCfg.FwPolicy2`), which
 * hands every rule with its program, service, app package, protocol, ports, remote addresses, profiles and action in
 * one bulk read (about 0.2 s here); the app package a rule names, which the policy object does not hand a script, is joined
 * in from the rules as `Get-NetFirewallRule` lists them (one more bulk read: a rule with a `PackageFamilyName`, matched by its
 * group or its display name), the profiles in use and each profile's default for incoming connections; and which
 * profile each network connection is on (`Get-NetConnectionProfile`). The CIM filter cmdlets
 * (`Get-NetFirewallAddressFilter` and the rest) were tried first: to an account without administrator rights they
 * answer "Access is denied" for the address filters and for some port filters, so the remote addresses could not be read
 * that way at all.
 *
 * What the phrase is: a rule that would let a connection to that program or port in exists on a profile in use, and
 * from where, or none was found. It is not a test from another machine. Windows decides by more than is read here: a
 * rule that names a service or an app package (not matched to a listener), edge traversal, interface types, rules a
 * domain's policy adds, and connection security rules.
 */
import type { Read } from './windowsReadings.js'

export type FwRule = {
  /** The rule's name as the policy object gives it: its display name, which two rules may share. */
  name: string
  /** The program it names, with environment variables expanded, or ''. */
  program: string
  service: string
  package: string
  /** IANA number: 6 TCP, 17 UDP, 256 any. */
  protocol: number
  /** `*`, or a list such as `80,443,5000-5010`, or a keyword such as `RPC`. */
  ports: string
  /** `*`, or a list such as `LocalSubnet,fe80::/64`. */
  remote: string
  /** The addresses of this PC it applies to: `*`, or a list such as `100.64.1.2/255.255.255.255`. */
  local: string
  /** Bit mask: 1 Domain, 2 Private, 4 Public. */
  profiles: number
  allow: boolean
  edge: boolean
}
export type FwProfile = { type: 1 | 2 | 4; enabled: boolean; inboundAllow: boolean; blockAll: boolean }
export type FwState = { current: number; profiles: FwProfile[] }
export type NetworkProfile = { category: string }
export type FirewallReading = { rules: Read<FwRule[]>; state: Read<FwState>; networks: Read<NetworkProfile[]> }

export const PROFILE_NAMES: Record<1 | 2 | 4, string> = { 1: 'Domain', 2: 'Private', 4: 'Public' }
const TYPES = [1, 2, 4] as const
export const profileNames = (mask: number): string[] => TYPES.filter(t => (mask & t) !== 0).map(t => PROFILE_NAMES[t])

// ─── The parts of the batch ──────────────────────────────────────────────────────────────────────

/** The PowerShell for the three parts, in the batch's `Read-Part` form. Reads only. */
export const FIREWALL_PARTS = String.raw`
Read-Part 'firewallRules' {
  $fw = New-Object -ComObject HNetCfg.FwPolicy2
  $pkgs = @{}
  foreach ($c in @(Get-NetFirewallRule -Direction Inbound -Enabled True -ErrorAction SilentlyContinue)) {
    if ($c.PackageFamilyName) { foreach ($k in @([string]$c.Group, [string]$c.DisplayName)) { if ($k) { $pkgs[$k] = [string]$c.PackageFamilyName } } }
  }
  foreach ($r in $fw.Rules) {
    if ($r.Direction -ne 1 -or -not $r.Enabled) { continue }
    $pkg = ''
    if (-not $r.ApplicationName) { foreach ($k in @([string]$r.Grouping, [string]$r.Name)) { if ($k -and $pkgs.ContainsKey($k)) { $pkg = [string]$pkgs[$k] } } }
    $prog = ''
    if ($r.ApplicationName) { $prog = [Environment]::ExpandEnvironmentVariables([string]$r.ApplicationName) }
    [ordered]@{ name = [string]$r.Name; program = $prog; service = [string]$r.ServiceName; package = $pkg; protocol = [int]$r.Protocol; ports = [string]$r.LocalPorts; remote = [string]$r.RemoteAddresses; local = [string]$r.LocalAddresses; profiles = [int]$r.Profiles; allow = ($r.Action -eq 1); edge = [bool]$r.EdgeTraversal }
  }
}
Read-Part 'firewallState' {
  $fw = New-Object -ComObject HNetCfg.FwPolicy2
  [ordered]@{ current = [int]$fw.CurrentProfileTypes; profiles = @(foreach ($p in 1, 2, 4) { [ordered]@{ type = $p; enabled = [bool]$fw.FirewallEnabled($p); inboundAllow = ($fw.DefaultInboundAction($p) -eq 1); blockAll = [bool]$fw.BlockAllInboundTraffic($p) } }) }
}
Read-Part 'networks' { foreach ($c in Get-NetConnectionProfile) { [ordered]@{ category = [string]$c.NetworkCategory } } }
`

const str = (v: unknown): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v))
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v])

export function parseRules(values: unknown[]): FwRule[] {
  return values.map(v => {
    const r = obj(v)
    return {
      name: str(r.name), program: str(r.program), service: str(r.service), package: str(r.package), protocol: Number(r.protocol),
      ports: str(r.ports) || '*', remote: str(r.remote) || '*', local: str(r.local) || '*', profiles: Number(r.profiles), allow: r.allow === true, edge: r.edge === true,
    }
  }).filter(r => r.name)
}

export function parseState(values: unknown[]): FwState {
  if (values.length !== 1) throw new Error(`one answer was expected, ${values.length} came`)
  const s = obj(values[0])
  const profiles = list(s.profiles).map(p => {
    const x = obj(p)
    const type = Number(x.type)
    if (type !== 1 && type !== 2 && type !== 4) throw new Error(`a profile of type ${type}`)
    return { type: type as 1 | 2 | 4, enabled: x.enabled === true, inboundAllow: x.inboundAllow === true, blockAll: x.blockAll === true }
  })
  return { current: Number(s.current), profiles }
}

export const parseNetworks = (values: unknown[]): NetworkProfile[] => values.map(v => ({ category: str(obj(v).category) }))

// ─── What a rule names ───────────────────────────────────────────────────────────────────────────

/** Does a rule's port list take `port`. A keyword (RPC, mDNS, …) takes no numbered port here. Pure. */
export function portMatches(ports: string, port: number): boolean {
  const p = ports.trim()
  if (p === '' || p === '*') return true
  return p.split(',').some(part => {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part)
    if (!m) return false
    const lo = Number(m[1]), hi = m[2] ? Number(m[2]) : lo
    return port >= lo && port <= hi
  })
}

const base = (p: string): string => (p.split(/[\\/]/).pop() ?? p).toLowerCase()

/** Does a rule name this program (or no program at all). A listener known only by its image name is matched by the file name. */
export function programMatches(rule: string, program: string): boolean {
  if (!rule) return true
  if (/[\\/]/.test(program)) return rule.toLowerCase() === program.toLowerCase()
  return base(rule) === program.toLowerCase()
}

/**
 * The rules that apply to a TCP listener: they name its program or none, its port or any, TCP or any protocol, and no
 * service or app package (those are not matched to a listener here; the phrase says so).
 */
export function rulesFor(rules: FwRule[], l: { program: string; port: number; address?: string }): FwRule[] {
  return rules.filter(r => (r.protocol === 6 || r.protocol === 256) && (!r.service || r.service === '*') && !r.package
    && programMatches(r.program, l.program) && portMatches(r.ports, l.port) && localMatches(r.local, l.address))
}

const LOCAL_TOKENS = /^(localsubnet|fe80::\/64|fe80::\/10|169\.254\.0\.0\/16|10\.0\.0\.0\/8|10\.0\.0\.0-10\.255\.255\.255|172\.16\.0\.0\/12|192\.168\.0\.0\/16|192\.168\.\d+\.\d+(\/\d+|-192\.168\.\d+\.\d+)?)$/i

const localOf = (local: string): string[] => local.split(',').map(t => t.trim().split('/')[0]!.toLowerCase()).filter(t => t && t !== '*')
const isTailnet = (a: string): boolean => { const m = /^100\.(\d+)\./.exec(a); return (!!m && Number(m[1]) >= 64 && Number(m[1]) <= 127) || a.startsWith('fd7a:115c:a1e0:') }

/** Where on this PC a rule applies: '' for every address, else in plain words. Pure. */
export function toWhere(local: string): string {
  const addrs = localOf(local)
  if (addrs.length === 0) return ''
  if (addrs.every(isTailnet)) return 'to this PC\'s tailnet address only'
  return `to ${addrs.length === 1 ? 'the address' : 'the addresses'} ${addrs.slice(0, 3).join(', ')} only`
}

/** Does a rule limited to addresses of this PC apply to a listener on `address`: one on every address takes it in part. */
const localMatches = (local: string, address: string | undefined): boolean => {
  const addrs = localOf(local)
  if (addrs.length === 0 || address === undefined) return true
  const a = address.toLowerCase()
  return a === '0.0.0.0' || a === '::' || addrs.includes(a)
}

/** From where a set of allow rules lets connections in, in plain words. Pure. */
export function fromWhere(remotes: string[]): string {
  const tokens = remotes.flatMap(r => r.split(',').map(t => t.trim()).filter(Boolean))
  if (tokens.length === 0 || tokens.some(t => t === '*' || /^internet$/i.test(t))) return 'from any address'
  if (tokens.every(t => LOCAL_TOKENS.test(t))) return 'from the local network only'
  const named = [...new Set(tokens)]
  return `from named addresses only (${named.slice(0, 3).join(', ')}${named.length > 3 ? `, and ${named.length - 3} more` : ''})`
}

export type Verdict = { kind: 'allowed' | 'blocked' | 'default-block' | 'default-allow' | 'off' | 'not-read'; text: string }

/** The phrase for one listener on one profile in use. Pure. */
export function verdictOn(rules: FwRule[], profile: FwProfile, l: { program: string; port: number; address?: string }): Verdict {
  if (!profile.enabled) return { kind: 'off', text: 'the firewall is off, so nothing stops it' }
  if (profile.blockAll) return { kind: 'blocked', text: 'the firewall blocks every incoming connection on this profile' }
  const mine = rulesFor(rules, l).filter(r => (r.profiles & profile.type) !== 0)
  if (mine.some(r => !r.allow)) return { kind: 'blocked', text: 'a block rule names it' }
  const allow = mine.filter(r => r.allow)
  if (allow.length) {
    // A rule for every address of this PC says it all; rules limited to some of its addresses are said with where.
    const wide = allow.filter(r => toWhere(r.local) === '')
    const used = wide.length ? wide : allow
    const to = wide.length ? '' : ` ${[...new Set(allow.map(r => toWhere(r.local)))].join('; ')}`
    return { kind: 'allowed', text: `a rule lets connections in ${fromWhere(used.map(r => r.remote))}${to}` }
  }
  return profile.inboundAllow
    ? { kind: 'default-allow', text: 'no rule names it, and the default lets connections in' }
    : { kind: 'default-block', text: 'no rule names it, and the default is to block' }
}

/**
 * The phrase for a listener over the profiles in use: one phrase when they agree, else one per profile. `not read`
 * when the rules or the state could not be read. Pure.
 */
export function firewallPhrase(fw: FirewallReading | undefined, l: { program: string; port: number; address?: string }): string {
  if (!fw || !fw.rules.ok || !fw.state.ok) return `firewall not read: ${!fw ? 'no reading' : !fw.rules.ok ? fw.rules.why : (fw.state as { why: string }).why}`
  const inUse = fw.state.value.profiles.filter(p => (fw.state.ok ? fw.state.value.current : 0) & p.type)
  if (inUse.length === 0) return 'firewall: no profile is in use'
  const each = inUse.map(p => ({ p, v: verdictOn(fw.rules.ok ? fw.rules.value : [], p, l) }))
  if (each.every(e => e.v.text === each[0]!.v.text)) return `firewall: ${each[0]!.v.text}`
  return `firewall: ${each.map(e => `on ${PROFILE_NAMES[e.p.type]}, ${e.v.text}`).join('; ')}`
}

/** What the notice says the phrase means, in one sentence. */
export const PHRASE_MEANS = 'What "firewall" says beside each program: whether a firewall rule that would let a connection in exists on a profile this PC uses, and from where, or that none was found; it is read from the rules, not tested from another machine, and Windows also weighs what is not read here (rules that name a service or an app package, edge traversal, the interfaces a rule is limited to).'

/** A rule's line on later nights: its program, ports and where it lets connections in. Pure. */
export function ruleLine(r: FwRule): string {
  const what = r.program ? (r.program.split(/[\\/]/).pop() ?? r.program) : r.service && r.service !== '*' ? `the service ${r.service}` : r.package ? 'an app package' : 'any program'
  const proto = r.protocol === 6 ? 'TCP' : r.protocol === 17 ? 'UDP' : r.protocol === 256 ? 'any protocol' : `protocol ${r.protocol}`
  const ports = r.ports === '*' ? 'any port' : `port${/[,-]/.test(r.ports) ? 's' : ''} ${r.ports}`
  const to = toWhere(r.local)
  return `${what}, ${proto} ${ports}, ${fromWhere([r.remote])}${to ? ` ${to}` : ''}, on ${profileNames(r.profiles).join(', ') || 'no profile'}`
}
