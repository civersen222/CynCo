// The security watch's firewall reader (engine/night/security/firewall.ts): the parts of the batch, which rules apply
// to a listener, the phrase for each case, the rules and profiles across nights, and the notice's words. Every answer
// is made up in the shape the firewall's policy object gives; no case reads this PC.
import { describe, expect, it } from 'vitest'
import {
  FIREWALL_PARTS, PHRASE_MEANS, firewallPhrase, fromWhere, portMatches, programMatches, ruleLine, rulesFor, verdictOn,
  type FirewallReading, type FwProfile, type FwRule,
} from '../../night/security/firewall.js'
import { changesFrom, changesNotice, itemsOf, notReadOf, reachableLines, firewallOf } from '../../night/security/model.js'
import { batchScript, parseBatch } from '../../night/security/windowsReadings.js'
import { FW_RULES, batchAnswer, ok, readingsOf } from './securityFixtures.js'

const rule = (over: Partial<FwRule>): FwRule => ({
  name: 'r', program: '', service: '', package: '', protocol: 6, ports: '*', remote: '*', local: '*', profiles: 2147483647, allow: true, edge: false, ...over,
})
const PRIVATE: FwProfile = { type: 2, enabled: true, inboundAllow: false, blockAll: false }
const PUBLIC: FwProfile = { type: 4, enabled: true, inboundAllow: false, blockAll: false }
const reading = (rules: FwRule[], profiles: FwProfile[] = [PRIVATE, PUBLIC], current = 6): FirewallReading => ({
  rules: { ok: true, value: rules }, state: { ok: true, value: { current, profiles } }, networks: { ok: true, value: [] },
})
const MEDIA_APP = { program: 'C:\\Apps\\Example Server.exe', port: 34567 }

describe('the parts of the batch', () => {
  it('are in the one batch, read through the policy object and the connection profiles, and change nothing', () => {
    const s = batchScript('C:\\x\\tokens.json')
    expect(s).toContain(FIREWALL_PARTS.trim())
    expect(FIREWALL_PARTS).toContain('New-Object -ComObject HNetCfg.FwPolicy2')
    expect(FIREWALL_PARTS).toContain('Get-NetConnectionProfile')
    // The package a rule names: from the rules as Get-NetFirewallRule lists them, in one bulk read, joined by group or name.
    expect(FIREWALL_PARTS).toContain('Get-NetFirewallRule -Direction Inbound -Enabled True')
    expect(FIREWALL_PARTS).toContain('$pkgs.ContainsKey($k)')
    // Reading only: no Set-, Add-, Remove-, Enable-, Disable-, no rule added or switched, no netsh.
    expect(FIREWALL_PARTS).not.toMatch(/\b(Set-|Add-|Remove-|Enable-|Disable-|New-NetFirewall|netsh)|\.(Add|Remove)\(|\$(r|fw|c)\.\w+(\([^)]*\))?\s*=/i)
  })

  it('parse into rules, the profiles in use with their defaults, and each connection\'s profile', () => {
    const r = parseBatch(batchAnswer())
    expect(r.firewallRules.ok && r.firewallRules.value).toHaveLength(4)
    expect(r.firewallRules.ok && r.firewallRules.value[0]).toEqual({
      name: 'FPS-SMB-In-TCP', program: 'System', service: '', package: '', protocol: 6, ports: '445', remote: 'LocalSubnet', local: '*', profiles: 2, allow: true, edge: false,
    })
    expect(r.firewallState).toEqual({ ok: true, value: { current: 6, profiles: [
      { type: 1, enabled: true, inboundAllow: false, blockAll: false },
      { type: 2, enabled: true, inboundAllow: false, blockAll: false },
      { type: 4, enabled: true, inboundAllow: false, blockAll: false },
    ] } })
    expect(r.networks).toEqual({ ok: true, value: [{ category: 'Private' }, { category: 'Public' }] })
  })

  it('a part this account may not read is "not read" with its reason', () => {
    const r = parseBatch(batchAnswer({ firewallRules: { ok: false, why: 'Access is denied.' } }))
    expect(r.firewallRules).toEqual({ ok: false, why: 'Access is denied.' })
    expect(notReadOf(readingsOf({ firewallRules: { ok: false, why: 'Access is denied.' } }))).toEqual(['The firewall\'s rules: not read: Access is denied.'])
  })
})

describe('which rules apply to a listener', () => {
  it('ports: any, a list, a range; a keyword takes no numbered port', () => {
    expect(portMatches('*', 80)).toBe(true)
    expect(portMatches('80,443', 443)).toBe(true)
    expect(portMatches('5000-5010', 5005)).toBe(true)
    expect(portMatches('5000-5010', 5011)).toBe(false)
    expect(portMatches('RPC', 49668)).toBe(false)
  })

  it('programs: by full path, case aside; a listener known by its image name alone is matched by the file name', () => {
    expect(programMatches('', 'C:\\Apps\\a.exe')).toBe(true)
    expect(programMatches('c:\\apps\\A.EXE', 'C:\\Apps\\a.exe')).toBe(true)
    expect(programMatches('C:\\Other\\a.exe', 'C:\\Apps\\a.exe')).toBe(false)
    expect(programMatches('System', 'System')).toBe(true)
    expect(programMatches('%SystemRoot%\\system32\\svchost.exe'.replace('%SystemRoot%', 'C:\\Windows'), 'svchost.exe')).toBe(true)
  })

  it('TCP or any protocol; a rule that names a service or an app package is not matched to a listener', () => {
    const rules = [
      rule({ name: 'udp', protocol: 17 }), rule({ name: 'any', protocol: 256 }), rule({ name: 'svc', service: 'termservice' }),
      rule({ name: 'pkg', package: 'S-1-15-2-1' }), rule({ name: 'other', program: 'C:\\Other.exe' }), rule({ name: 'mine', program: MEDIA_APP.program, ports: '34567' }),
    ]
    expect(rulesFor(rules, MEDIA_APP).map(r => r.name)).toEqual(['any', 'mine'])
  })
})

describe('the phrase', () => {
  it('allowed from any address', () => {
    expect(firewallPhrase(reading([rule({ program: MEDIA_APP.program })]), MEDIA_APP)).toBe('firewall: a rule lets connections in from any address')
  })

  it('allowed from the local network only', () => {
    expect(firewallPhrase(reading([rule({ ports: '34567', remote: 'LocalSubnet,fe80::/64' })]), MEDIA_APP)).toBe('firewall: a rule lets connections in from the local network only')
  })

  it('from named addresses', () => {
    expect(fromWhere(['203.0.113.5,198.51.100.0/24'])).toBe('from named addresses only (203.0.113.5, 198.51.100.0/24)')
  })

  it('a block rule beats an allow rule', () => {
    expect(firewallPhrase(reading([rule({ program: MEDIA_APP.program }), rule({ ports: '34567', allow: false })]), MEDIA_APP)).toBe('firewall: a block rule names it')
  })

  it('no rule, and the default is to block', () => {
    expect(firewallPhrase(reading([rule({ program: 'C:\\Other.exe' })]), MEDIA_APP)).toBe('firewall: no rule names it, and the default is to block')
  })

  it('no rule, and the default lets connections in; a profile that is off; every incoming connection blocked', () => {
    expect(verdictOn([], { ...PUBLIC, inboundAllow: true }, MEDIA_APP).text).toBe('no rule names it, and the default lets connections in')
    expect(verdictOn([rule({})], { ...PUBLIC, enabled: false }, MEDIA_APP).text).toBe('the firewall is off, so nothing stops it')
    expect(verdictOn([rule({})], { ...PUBLIC, blockAll: true }, MEDIA_APP).text).toBe('the firewall blocks every incoming connection on this profile')
  })

  it('a rule only counts on the profiles it applies to that are in use; profiles that disagree are said apart', () => {
    expect(firewallPhrase(reading([rule({ program: MEDIA_APP.program, profiles: 1 })]), MEDIA_APP)).toBe('firewall: no rule names it, and the default is to block')
    expect(firewallPhrase(reading([rule({ program: MEDIA_APP.program, profiles: 4 })]), MEDIA_APP))
      .toBe('firewall: on Private, no rule names it, and the default is to block; on Public, a rule lets connections in from any address')
  })

  it('a rule limited to some addresses of this PC is said with where; it does not apply to a listener on another one', () => {
    const tailnetOnly = rule({ name: 'ts', protocol: 256, local: '100.101.102.103/255.255.255.255,fd7a:115c:a1e0::1/128' })
    expect(firewallPhrase(reading([tailnetOnly]), { ...MEDIA_APP, address: '0.0.0.0' }))
      .toBe('firewall: a rule lets connections in from any address to this PC\'s tailnet address only')
    expect(firewallPhrase(reading([tailnetOnly]), { ...MEDIA_APP, address: '192.168.1.20' })).toBe('firewall: no rule names it, and the default is to block')
    // A rule for every address beside it says it all.
    expect(firewallPhrase(reading([tailnetOnly, rule({ ports: '34567', remote: 'LocalSubnet' })]), { ...MEDIA_APP, address: '0.0.0.0' }))
      .toBe('firewall: a rule lets connections in from the local network only')
    expect(ruleLine(tailnetOnly)).toBe('any program, any protocol any port, from any address to this PC\'s tailnet address only, on Domain, Private, Public')
  })

  it('an app package\'s rule is not taken for a program\'s', () => {
    expect(firewallPhrase(reading([rule({ protocol: 256, package: 'S-1-15-2-9' })]), MEDIA_APP)).toBe('firewall: no rule names it, and the default is to block')
  })

  it('not read, with why', () => {
    expect(firewallPhrase({ ...reading([]), rules: { ok: false, why: 'Access is denied.' } }, MEDIA_APP)).toBe('firewall not read: Access is denied.')
    expect(firewallPhrase(undefined, MEDIA_APP)).toBe('firewall not read: no reading')
  })

  it('beside each program in the first look, Windows\' own grouped by what is said of their ports, and the sentence of what it means', () => {
    const fw = reading([rule({ program: 'System', ports: '445', remote: 'LocalSubnet' })])
    expect(reachableLines([
      { address: '0.0.0.0', port: 445, program: 'System' },
      { address: '0.0.0.0', port: 135, program: 'svchost.exe' },
      { address: '0.0.0.0', port: 34567, program: MEDIA_APP.program },
    ], fw)).toEqual([
      'Windows itself (System, svchost.exe): ports 135, 445. Port 445: firewall: a rule lets connections in from the local network only; port 135: firewall: no rule names it, and the default is to block.',
      'Example Server.exe: every network, port 34567. Firewall: no rule names it, and the default is to block.',
      PHRASE_MEANS,
    ])
    expect(PHRASE_MEANS).toMatch(/not tested from another machine/)
  })
})

describe('across nights', () => {
  const night = (rules: unknown[], state?: unknown) => readingsOf({ firewallRules: ok(rules), ...(state ? { firewallState: ok(state) } : {}) })
  const STATE = (over: Partial<FwProfile> = {}) => ({ current: 6, profiles: [
    { type: 1, enabled: true, inboundAllow: false, blockAll: false }, { type: 2, enabled: true, inboundAllow: false, blockAll: false },
    { type: 4, enabled: true, inboundAllow: false, blockAll: false, ...over },
  ] })

  it('allow rules and profiles are what is normal; a new or changed allow rule, a default changed to allow and a profile switched off are changes', () => {
    const normal = Object.fromEntries(itemsOf(night(FW_RULES, STATE())).items)
    expect(normal['fwrule|fps-smb-in-tcp|system|*']).toBe('System, TCP port 445, from the local network only, on Private')
    expect(normal['fwprofile|public']).toBe('The Public profile: firewall on, incoming connections blocked by default')
    const added = { name: 'TCP Query User{AAAA}', program: 'C:\\Apps\\game.exe', service: '', package: '', protocol: 6, ports: '7777', remote: '*', local: '*', profiles: 4, allow: true, edge: false }
    const widened = { ...FW_RULES[0]!, remote: '*' }
    const blockRule = { ...added, name: 'block-me', allow: false }
    const tonight = night([widened, ...FW_RULES.slice(1), added, blockRule], STATE({ inboundAllow: true }))
    const { items, read } = itemsOf(tonight)
    expect(changesFrom(normal, items, read)).toEqual([
      { key: 'fwrule|fps-smb-in-tcp|system|*', was: 'System, TCP port 445, from the local network only, on Private', now: 'System, TCP port 445, from any address, on Private' },
      { key: 'fwrule|tcp query user{aaaa}|c:\\apps\\game.exe|*', was: null, now: 'game.exe, TCP port 7777, from any address, on Public' },
      { key: 'fwprofile|public', was: 'The Public profile: firewall on, incoming connections blocked by default', now: 'The Public profile: firewall on, incoming connections allowed by default' },
    ])
    const off = itemsOf(night(FW_RULES, STATE({ enabled: false })))
    expect(changesFrom(normal, off.items, off.read)).toEqual([
      { key: 'fwprofile|public', was: 'The Public profile: firewall on, incoming connections blocked by default', now: 'The Public profile: firewall off, incoming connections blocked by default' },
    ])
  })

  it('a rule that went away is not a change, and rules not read tonight are not compared', () => {
    const normal = Object.fromEntries(itemsOf(night(FW_RULES)).items)
    const fewer = itemsOf(night(FW_RULES.slice(1)))
    expect(changesFrom(normal, fewer.items, fewer.read)).toEqual([])
    const unread = itemsOf(readingsOf({ firewallRules: { ok: false, why: 'x' } }))
    expect(changesFrom(normal, unread.items, unread.read)).toEqual([])
  })

  it('the notice names the rule with its program, ports and from where', () => {
    const w = changesNotice({
      changes: [{ key: 'fwrule|tcp query user{aaaa}', was: null, now: 'game.exe, TCP port 7777, from any address, on Public' }],
      problems: [], notRead: [], baselineAt: '2026-12-15T01:30:00Z', flagged: new Set(),
    })
    expect(w.body).toContain('Firewall rules that let connections in:\n- new: game.exe, TCP port 7777, from any address, on Public')
  })

  it('a rule\'s line names a service, an app package or any program when it names no program', () => {
    expect(ruleLine(FW_RULES[1] as FwRule)).toBe('the service termservice, TCP port 3389, from any address, on Domain, Private, Public')
    expect(ruleLine(FW_RULES[2] as FwRule)).toBe('an app package, any protocol any port, from any address, on Domain, Private, Public')
    expect(firewallOf(readingsOf()).rules.ok).toBe(true)
  })
})
