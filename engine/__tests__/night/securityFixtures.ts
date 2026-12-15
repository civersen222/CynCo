// Made-up answers in the shape of the real ones, shared by the night shift's tests. No name in them is this PC's.

import { parseBatch } from '../../night/security/windowsReadings.js'
import type { Readings } from '../../night/security/model.js'
export const ok = (value: unknown) => ({ ok: true, value })
export const TS_STATUS = JSON.stringify({
  Version: '1.90.0', BackendState: 'Running',
  Self: { ID: 'nSELF1', HostName: 'desk', OS: 'windows', KeyExpiry: '2027-03-01T00:00:00Z' },
  Peer: {
    'nodekey:aaa': { ID: 'nPEER1', HostName: 'phone-one', DNSName: 'phone-one.example.ts.net.', OS: 'android', Online: true },
    'nodekey:bbb': { ID: 'nPEER2', HostName: 'little-box', DNSName: 'little-box.example.ts.net.', OS: 'linux', Online: false },
  },
})
export const TS_SERVE = JSON.stringify({
  TCP: { 443: { HTTPS: true } },
  Web: { 'desk.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:9443' } } } },
})
/** Enabled inbound rules as the firewall's policy object gives them (made up). Profiles: 1 Domain, 2 Private, 4 Public, 2147483647 all. */
export const FW_RULES = [
  { name: 'FPS-SMB-In-TCP', program: 'System', service: '', package: '', protocol: 6, ports: '445', remote: 'LocalSubnet', local: '*', profiles: 2, allow: true, edge: false },
  { name: 'RemoteDesktop-In', program: '', service: 'termservice', package: '', protocol: 6, ports: '3389', remote: '*', local: '*', profiles: 2147483647, allow: true, edge: false },
  { name: 'Store-App-In', program: '', service: '', package: 'S-1-15-2-1', protocol: 256, ports: '*', remote: '*', local: '*', profiles: 2147483647, allow: true, edge: true },
  { name: '{11111111-2222-3333-4444-555555555555}', program: 'C:\\Tools\\bun\\bun.exe', service: '', package: '', protocol: 6, ports: '*', remote: '*', local: '*', profiles: 4, allow: true, edge: false },
]
/** A whole answer of the batch, made up in the real shape. */
export function batchAnswer(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    listeners: ok([
      { address: '127.0.0.1', port: 9161, pid: 4100, name: 'bun.exe', path: 'C:\\Tools\\bun\\bun.exe' },
      { address: '0.0.0.0', port: 135, pid: 900, name: 'svchost.exe', path: '' },
      { address: '::', port: 49668, pid: 3000, name: 'spoolsv.exe', path: '' },
      { address: '100.101.102.103', port: 9160, pid: 4100, name: 'bun.exe', path: 'C:\\Tools\\bun\\bun.exe' },
    ]),
    tasks: ok([
      { path: '\\CynCo daemon', state: 'Ready', runs: 'C:\\repo\\scripts\\run-daemon.cmd' },
      { path: '\\Microsoft\\Windows\\Defrag\\ScheduledDefrag', state: 'Disabled', runs: '%windir%\\system32\\defrag.exe -c -h -o' },
    ]),
    runKeys: ok({ key: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', name: 'Chat app', command: '"C:\\Apps\\chat.exe" --minimized' }),
    startupFiles: ok([{ folder: 'C:\\Start', name: 'desktop.ini', target: '' }, { folder: 'C:\\Start', name: 'Notes.lnk', target: 'C:\\Apps\\notes.exe' }]),
    services: ok([{ name: 'CDPUserSvc_5f2a1', display: 'Connected Devices Platform User Service_5f2a1', path: 'C:\\Windows\\system32\\svchost.exe -k UnistackSvcGroup' }]),
    defender: ok({ realTime: true, antivirus: true, service: true, updated: '2026-12-13T21:00:00.0000000Z', ageDays: 0 }),
    threats: ok([]),
    firewall: ok([{ name: 'Domain', enabled: true }, { name: 'Private', enabled: true }, { name: 'Public', enabled: true }]),
    restart: ok({ updates: false, servicing: false }),
    accounts: ok([{ name: 'Administrator', enabled: false }, { name: 'owner', enabled: true }]),
    admins: ok([{ name: 'DESK\\Administrator', kind: 'User' }, { name: 'DESK\\owner', kind: 'User' }]),
    remote: ok({ rdpDeny: 1, sshd: '' }),
    shares: ok([{ name: 'ADMIN$', path: 'C:\\Windows', type: 2147483648 }, { name: 'IPC$', path: '', type: 2147483651 }]),
    tokenAcl: ok({ missing: false, me: 'DESK\\owner', allowed: ['DESK\\owner'] }),
    tailscale: ok({ installed: true, status: TS_STATUS, serve: TS_SERVE }),
    firewallRules: ok(FW_RULES),
    firewallState: ok({ current: 6, profiles: [
      { type: 1, enabled: true, inboundAllow: false, blockAll: false },
      { type: 2, enabled: true, inboundAllow: false, blockAll: false },
      { type: 4, enabled: true, inboundAllow: false, blockAll: false },
    ] }),
    networks: ok([{ category: 'Private' }, { category: 'Public' }]),
    cpuMs: 2078,
    ...over,
  })
}



/** Whole readings: the batch's answer with `over` in it, and CynCo's own doors and the packages as `extra` says. */
export function readingsOf(over: Record<string, unknown> = {}, extra: Partial<Readings> = {}): Readings {
  return {
    ...parseBatch(batchAnswer(over)),
    devices: { ok: true, value: [{ name: 'device-0a1b2c3d', label: 'my phone', createdAt: '2026-11-11T10:00:00.000Z', lastSeenAt: '2026-12-13T10:00:00.000Z' }] },
    latch: { ok: true, value: null },
    models: { ok: true, value: null },
    packages: { ok: true, value: { asked: 96, holes: [], unpinned: ['textual (tui/pyproject.toml)'] } },
    python: { ok: true, value: { asked: 61, holes: [], pythons: ['3.14.3'], missing: ['textual-dev'] } },
    ...extra,
  }
}
