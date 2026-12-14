/**
 * engine/night/security/windowsReadings.ts: what the security watch reads of Windows, in one PowerShell (each start
 * costs about 1.5 s on this PC, so the readings are batched), and the parsers that turn its answer into readings.
 *
 * Every part of the script is in a try of its own, so one part that fails (a command that needs rights this account
 * does not have, a program that is not installed) answers `{ ok: false, why }` and the others still answer. Nothing
 * here needs administrator rights and nothing here changes anything: it lists, reads the registry and asks Defender,
 * the firewall, the account database and Tailscale's command line what they hold.
 *
 * The parsers are pure and are tested against made-up answers in the real shape
 * (`engine/__tests__/night/securityReadings.test.ts`).
 */
import { execFile } from 'node:child_process'
import { parsePowerShellJson } from '../../llama/portOwner.js'
import { ownedExec, ownProcessTree } from '../../processTree.js'
import { FIREWALL_PARTS, parseNetworks, parseRules, parseState, type FwRule, type FwState, type NetworkProfile } from './firewall.js'

/** A reading, or why it could not be taken. A reading that could not be taken is said, never left out. */
export type Read<T> = { ok: true; value: T } | { ok: false; why: string }

export type Listener = { address: string; port: number; pid: number; program: string }
export type Task = { path: string; state: string; runs: string }
export type RunEntry = { key: string; name: string; command: string }
export type StartupFile = { folder: string; name: string; target: string }
export type Service = { name: string; display: string; path: string }
export type Defender = { realTime: boolean; antivirus: boolean; service: boolean; updated: string | null; ageDays: number | null }
export type Threat = { id: string; name: string; at: string; resources: string[] }
export type FirewallProfile = { name: string; enabled: boolean }
export type Restart = { updates: boolean; servicing: boolean }
export type Account = { name: string; enabled: boolean }
export type Admin = { name: string; kind: string }
/** `rdp`: null when the setting cannot be found. `sshd`: '' when no OpenSSH server is installed, else its state. */
export type RemoteDoors = { rdp: boolean | null; sshd: string }
export type Share = { name: string; path: string; type: number }
/** `others`: every identity besides the owner that the token file allows in. */
export type TokenAcl = { missing: true } | { missing: false; me: string; others: string[] }
export type TailscalePeer = { id: string; host: string; os: string }
export type ServeRoute = { port: string; path: string; target: string }
export type Tailscale =
  | { installed: false }
  | { installed: true; peers: Read<TailscalePeer[]>; keyExpiry: string | null; serve: Read<{ routes: ServeRoute[]; funnel: string[] }> }

export type WindowsReadings = {
  listeners: Read<Listener[]>
  tasks: Read<Task[]>
  runKeys: Read<RunEntry[]>
  startupFiles: Read<StartupFile[]>
  services: Read<Service[]>
  defender: Read<Defender>
  threats: Read<Threat[]>
  firewall: Read<FirewallProfile[]>
  restart: Read<Restart>
  accounts: Read<Account[]>
  admins: Read<Admin[]>
  remote: Read<RemoteDoors>
  shares: Read<Share[]>
  tokenAcl: Read<TokenAcl>
  tailscale: Read<Tailscale>
  /** The firewall's enabled inbound rules, its profiles in use with their defaults, and each connection's profile (`firewall.ts`). */
  firewallRules: Read<FwRule[]>
  firewallState: Read<FwState>
  networks: Read<NetworkProfile[]>
  /** Processor time the PowerShell used, in ms, or null. */
  cpuMs: number | null
}

/** The parts, in the order the script reads them. */
export const PARTS = ['listeners', 'tasks', 'runKeys', 'startupFiles', 'services', 'defender', 'threats', 'firewall', 'restart', 'accounts', 'admins', 'remote', 'shares', 'tokenAcl', 'tailscale', 'firewallRules', 'firewallState', 'networks'] as const

/**
 * The script. Sent as `-EncodedCommand`, so no quoting of the command line can change it. `$tokenPath` is set in
 * front of it by `batchScript`. No part writes anything.
 */
const FIREWALL = FIREWALL_PARTS
const BODY = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$r = [ordered]@{}
function Read-Part([string]$name, [scriptblock]$body) {
  try { $r[$name] = [ordered]@{ ok = $true; value = @(& $body) } }
  catch { $r[$name] = [ordered]@{ ok = $false; why = [string]$_.Exception.Message } }
}
Read-Part 'listeners' {
  $procs = @{}
  foreach ($p in Get-CimInstance Win32_Process) { $procs[[int]$p.ProcessId] = $p }
  foreach ($c in Get-NetTCPConnection -State Listen) {
    $p = $procs[[int]$c.OwningProcess]
    [ordered]@{ address = [string]$c.LocalAddress; port = [int]$c.LocalPort; pid = [int]$c.OwningProcess; name = [string]$p.Name; path = [string]$p.ExecutablePath }
  }
}
Read-Part 'tasks' {
  foreach ($t in Get-ScheduledTask) {
    $runs = @(foreach ($a in $t.Actions) { if ($a.Execute) { ([string]$a.Execute + ' ' + [string]$a.Arguments).Trim() } elseif ($a.ClassId) { 'a COM handler ' + [string]$a.ClassId } else { 'another kind of action' } })
    [ordered]@{ path = [string]$t.TaskPath + [string]$t.TaskName; state = [string]$t.State; runs = ($runs -join ' ; ') }
  }
}
Read-Part 'runKeys' {
  foreach ($k in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Run', 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\RunOnce', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\RunOnce')) {
    if (Test-Path -LiteralPath $k) {
      $i = Get-Item -LiteralPath $k
      foreach ($n in $i.GetValueNames()) { [ordered]@{ key = $k; name = [string]$n; command = [string]$i.GetValue($n) } }
    }
  }
}
Read-Part 'startupFiles' {
  $sh = New-Object -ComObject WScript.Shell
  foreach ($d in @([Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('CommonStartup'))) {
    if ($d -and (Test-Path -LiteralPath $d)) {
      foreach ($f in Get-ChildItem -LiteralPath $d -File -Force) {
        $target = ''
        if ($f.Extension -eq '.lnk') {
          try { $s = $sh.CreateShortcut($f.FullName); $target = ([string]$s.TargetPath + ' ' + [string]$s.Arguments).Trim() } catch { $target = '(the shortcut could not be read)' }
        }
        [ordered]@{ folder = $d; name = $f.Name; target = $target }
      }
    }
  }
}
Read-Part 'services' {
  foreach ($s in Get-CimInstance Win32_Service) { if ($s.StartMode -eq 'Auto') { [ordered]@{ name = [string]$s.Name; display = [string]$s.DisplayName; path = [string]$s.PathName } } }
}
Read-Part 'defender' {
  $s = Get-MpComputerStatus
  $u = ''
  if ($s.AntivirusSignatureLastUpdated) { $u = $s.AntivirusSignatureLastUpdated.ToUniversalTime().ToString('o') }
  [ordered]@{ realTime = [bool]$s.RealTimeProtectionEnabled; antivirus = [bool]$s.AntivirusEnabled; service = [bool]$s.AMServiceEnabled; updated = $u; ageDays = [int]$s.AntivirusSignatureAge }
}
Read-Part 'threats' {
  $names = @{}
  foreach ($t in @(Get-MpThreat)) { $names[[string]$t.ThreatID] = [string]$t.ThreatName }
  foreach ($d in @(Get-MpThreatDetection)) {
    [ordered]@{ id = [string]$d.ThreatID; name = [string]$names[[string]$d.ThreatID]; at = $d.InitialDetectionTime.ToUniversalTime().ToString('o'); resources = @($d.Resources | ForEach-Object { [string]$_ }) }
  }
}
Read-Part 'firewall' { foreach ($p in Get-NetFirewallProfile) { [ordered]@{ name = [string]$p.Name; enabled = ([string]$p.Enabled -eq 'True') } } }
Read-Part 'restart' {
  [ordered]@{ updates = (Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired'); servicing = (Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') }
}
Read-Part 'accounts' { foreach ($u in Get-LocalUser) { [ordered]@{ name = [string]$u.Name; enabled = [bool]$u.Enabled } } }
Read-Part 'admins' {
  try { foreach ($m in Get-LocalGroupMember -SID 'S-1-5-32-544') { [ordered]@{ name = [string]$m.Name; kind = [string]$m.ObjectClass } } }
  catch {
    $g = Get-LocalGroup -SID 'S-1-5-32-544'
    $adsi = [ADSI]('WinNT://' + $env:COMPUTERNAME + '/' + $g.Name + ',group')
    foreach ($m in @($adsi.Invoke('Members'))) {
      [ordered]@{ name = [string]$m.GetType().InvokeMember('Name', 'GetProperty', $null, $m, $null); kind = [string]$m.GetType().InvokeMember('Class', 'GetProperty', $null, $m, $null) }
    }
  }
}
Read-Part 'remote' {
  $ts = Get-ItemProperty -LiteralPath 'HKLM:\System\CurrentControlSet\Control\Terminal Server' -ErrorAction SilentlyContinue
  $deny = -1
  if ($ts -and $null -ne $ts.fDenyTSConnections) { $deny = [int]$ts.fDenyTSConnections }
  $ssh = Get-Service -Name sshd -ErrorAction SilentlyContinue
  $sshd = ''
  if ($ssh) { $sshd = [string]$ssh.Status + ', starts ' + [string]$ssh.StartType }
  [ordered]@{ rdpDeny = $deny; sshd = $sshd }
}
Read-Part 'shares' { foreach ($s in Get-CimInstance Win32_Share) { [ordered]@{ name = [string]$s.Name; path = [string]$s.Path; type = [int64]$s.Type } } }
Read-Part 'tokenAcl' {
  if (-not (Test-Path -LiteralPath $tokenPath)) { [ordered]@{ missing = $true } }
  else {
    $a = Get-Acl -LiteralPath $tokenPath
    [ordered]@{ missing = $false; me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name; allowed = @(foreach ($e in $a.Access) { if ([string]$e.AccessControlType -eq 'Allow') { [string]$e.IdentityReference } }) }
  }
}
Read-Part 'tailscale' {
  $ErrorActionPreference = 'Continue'
  $cmd = Get-Command tailscale -ErrorAction SilentlyContinue
  $exe = ''
  if ($cmd) { $exe = $cmd.Source } elseif ($env:ProgramFiles) { $exe = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe' }
  if (-not $exe -or -not (Test-Path -LiteralPath $exe)) { [ordered]@{ installed = $false } }
  else { [ordered]@{ installed = $true; status = (& $exe status --json | Out-String); serve = (& $exe serve status --json | Out-String) } }
}
${FIREWALL}
$r['cpuMs'] = [int][System.Diagnostics.Process]::GetCurrentProcess().TotalProcessorTime.TotalMilliseconds
$r | ConvertTo-Json -Depth 6 -Compress
`

/** A PowerShell single-quoted string: a quote is doubled, nothing else is special. */
export const psQuote = (s: string): string => `'${s.replace(/'/g, "''")}'`

export function batchScript(tokenPath: string): string {
  return `$tokenPath = ${psQuote(tokenPath)}\n${BODY}`
}

/** How long the whole batch may take; it took a few seconds on this PC (the decision record has the measurement). */
export const BATCH_CAP_MS = 180_000

/** Run the batch in a PowerShell of its own, its tree owned and ended at the cap. Throws with the reason when it gives no answer. */
export async function runBatch(tokenPath: string, capMs = BATCH_CAP_MS): Promise<string> {
  if (process.platform !== 'win32') throw new Error('Windows is read on Windows only')
  const encoded = Buffer.from(batchScript(tokenPath), 'utf16le').toString('base64')
  const end = await ownedExec(
    cb => execFile('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' }, cb),
    { capMs, own: root => ownProcessTree(root, () => {}) },
  )
  if (end.timedOut) throw new Error(`the PowerShell that reads Windows did not finish within ${Math.round(capMs / 1000)} s and was ended`)
  if (end.err && !end.stdout.trim()) throw new Error(`the PowerShell that reads Windows failed: ${end.err.message.split('\n')[0]}`)
  return end.stdout
}

// ─── Parsers ────────────────────────────────────────────────────────────────────────────────────

const str = (v: unknown): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v))
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v])
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})

function part<T>(raw: unknown, name: string, parse: (values: unknown[]) => T): Read<T> {
  const p = obj(raw)
  if (p.ok === false) return { ok: false, why: str(p.why).split(/\r?\n/)[0]!.trim() || 'it failed and said nothing' }
  if (p.ok !== true) return { ok: false, why: `the batch did not answer the part ${name}` }
  try {
    return { ok: true, value: parse(list(p.value)) }
  } catch (e) {
    return { ok: false, why: `its answer could not be read (${e instanceof Error ? e.message : String(e)})` }
  }
}

const one = (values: unknown[]): Record<string, unknown> => {
  if (values.length !== 1) throw new Error(`one answer was expected, ${values.length} came`)
  return obj(values[0])
}

/** `tailscale status --json`: the peers (by their stable id) and this machine's key expiry. Pure. */
export function parseTailscaleStatus(text: string): { peers: TailscalePeer[]; keyExpiry: string | null } {
  const j = obj(JSON.parse(text))
  if (!('Peer' in j) && !('Self' in j)) throw new Error('it is not a Tailscale status')
  const peers = Object.entries(obj(j.Peer)).map(([key, raw]) => {
    const p = obj(raw)
    return { id: str(p.ID) || key, host: str(p.HostName) || str(p.DNSName) || '(no name)', os: str(p.OS) }
  }).sort((a, b) => (a.id < b.id ? -1 : 1))
  const expiry = str(obj(j.Self).KeyExpiry)
  return { peers, keyExpiry: expiry || null }
}

/** `tailscale serve status --json`: each route of each served port, and the ports Funnel opens to the internet. Pure. */
export function parseServeStatus(text: string): { routes: ServeRoute[]; funnel: string[] } {
  const t = text.trim()
  if (t === '' || t === '{}' || /^no serve config/i.test(t)) return { routes: [], funnel: [] }
  const j = obj(JSON.parse(t))
  const routes: ServeRoute[] = []
  const portOf = (hostPort: string): string => hostPort.split(':').pop() ?? hostPort
  for (const [hostPort, raw] of Object.entries(obj(j.Web))) {
    for (const [path, h] of Object.entries(obj(obj(raw).Handlers))) {
      const handler = obj(h)
      const target = str(handler.Proxy) || (handler.Path ? `the folder ${str(handler.Path)}` : handler.Text !== undefined ? 'a fixed text' : 'something else')
      routes.push({ port: portOf(hostPort), path, target })
    }
  }
  for (const [port, raw] of Object.entries(obj(j.TCP))) {
    const tcp = obj(raw)
    if (tcp.TCPForward) routes.push({ port, path: '(all of it)', target: str(tcp.TCPForward) })
  }
  const funnel = Object.entries(obj(j.AllowFunnel)).filter(([, on]) => on === true).map(([hostPort]) => portOf(hostPort))
  return { routes: routes.sort((a, b) => (a.port + a.path < b.port + b.path ? -1 : 1)), funnel }
}

/** The batch's whole answer. A part it did not answer is `not read`, with why. Pure. */
export function parseBatch(out: string): WindowsReadings {
  const start = out.indexOf('{')
  if (start < 0) throw new Error('the PowerShell that reads Windows answered nothing that can be read')
  const j = obj(parsePowerShellJson(out.slice(start).trim()))
  const bool = (v: unknown): boolean => v === true
  const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  return {
    listeners: part(j.listeners, 'listeners', vs => vs.map(v => {
      const l = obj(v)
      const pid = Number(l.pid)
      return { address: str(l.address), port: Number(l.port), pid, program: str(l.path) || str(l.name) || `process ${pid}` }
    }).filter(l => Number.isInteger(l.port) && l.port > 0)),
    tasks: part(j.tasks, 'tasks', vs => vs.map(v => { const t = obj(v); return { path: str(t.path), state: str(t.state), runs: str(t.runs) } }).filter(t => t.path)),
    runKeys: part(j.runKeys, 'runKeys', vs => vs.map(v => { const r = obj(v); return { key: str(r.key), name: str(r.name), command: str(r.command) } })),
    startupFiles: part(j.startupFiles, 'startupFiles', vs => vs.map(v => { const f = obj(v); return { folder: str(f.folder), name: str(f.name), target: str(f.target) } })
      .filter(f => f.name.toLowerCase() !== 'desktop.ini')),
    services: part(j.services, 'services', vs => vs.map(v => { const s = obj(v); return { name: str(s.name), display: str(s.display), path: str(s.path) } }).filter(s => s.name)),
    defender: part(j.defender, 'defender', vs => {
      const d = one(vs)
      return { realTime: bool(d.realTime), antivirus: bool(d.antivirus), service: bool(d.service), updated: str(d.updated) || null, ageDays: numOrNull(d.ageDays) }
    }),
    threats: part(j.threats, 'threats', vs => vs.map(v => {
      const t = obj(v)
      return { id: str(t.id), name: str(t.name) || `threat ${str(t.id)}`, at: str(t.at), resources: list(t.resources).map(str).filter(Boolean) }
    })),
    firewall: part(j.firewall, 'firewall', vs => vs.map(v => { const p = obj(v); return { name: str(p.name), enabled: bool(p.enabled) } })),
    restart: part(j.restart, 'restart', vs => { const r = one(vs); return { updates: bool(r.updates), servicing: bool(r.servicing) } }),
    accounts: part(j.accounts, 'accounts', vs => vs.map(v => { const a = obj(v); return { name: str(a.name), enabled: bool(a.enabled) } })),
    admins: part(j.admins, 'admins', vs => vs.map(v => { const a = obj(v); return { name: str(a.name), kind: str(a.kind) } }).filter(a => a.name)),
    remote: part(j.remote, 'remote', vs => {
      const r = one(vs)
      const deny = Number(r.rdpDeny)
      return { rdp: deny === 0 ? true : deny === 1 ? false : null, sshd: str(r.sshd) }
    }),
    shares: part(j.shares, 'shares', vs => vs.map(v => { const s = obj(v); return { name: str(s.name), path: str(s.path), type: Number(s.type) } })),
    tokenAcl: part(j.tokenAcl, 'tokenAcl', vs => {
      const a = one(vs)
      if (a.missing === true) return { missing: true as const }
      const me = str(a.me)
      const others = [...new Set(list(a.allowed).map(str).filter(w => w && w.toLowerCase() !== me.toLowerCase()))].sort()
      return { missing: false as const, me, others }
    }),
    tailscale: part(j.tailscale, 'tailscale', vs => {
      const t = one(vs)
      if (t.installed !== true) return { installed: false as const }
      let status: { peers: TailscalePeer[]; keyExpiry: string | null } | null = null
      let peers: Read<TailscalePeer[]>
      try {
        status = parseTailscaleStatus(str(t.status))
        peers = { ok: true, value: status.peers }
      } catch (e) {
        peers = { ok: false, why: `tailscale status gave no answer that can be read (${firstLine(str(t.status)) || (e instanceof Error ? e.message : String(e))})` }
      }
      let serve: Read<{ routes: ServeRoute[]; funnel: string[] }>
      try { serve = { ok: true, value: parseServeStatus(str(t.serve)) } } catch (e) {
        serve = { ok: false, why: `tailscale serve status gave no answer that can be read (${firstLine(str(t.serve)) || (e instanceof Error ? e.message : String(e))})` }
      }
      return { installed: true as const, peers, keyExpiry: status?.keyExpiry ?? null, serve }
    }),
    firewallRules: part(j.firewallRules, 'firewallRules', parseRules),
    firewallState: part(j.firewallState, 'firewallState', parseState),
    networks: part(j.networks, 'networks', parseNetworks),
    cpuMs: numOrNull(j.cpuMs),
  }
}

const firstLine = (s: string): string => (s.split(/\r?\n/).find(l => l.trim()) ?? '').trim().slice(0, 160)

/** Every part as not read, with one reason: what the watch says when the batch itself gave no answer. */
export function noneRead(why: string): WindowsReadings {
  const no = { ok: false as const, why }
  return {
    listeners: no, tasks: no, runKeys: no, startupFiles: no, services: no, defender: no, threats: no, firewall: no, restart: no,
    accounts: no, admins: no, remote: no, shares: no, tokenAcl: no, tailscale: no, firewallRules: no, firewallState: no, networks: no, cpuMs: null,
  }
}
