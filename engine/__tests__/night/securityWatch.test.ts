// The security watch's model and its runs (engine/night/security/model.ts, watch.ts): what is taken as normal, what is
// a change, what is wrong whatever the baseline, the notice's words, and the owner's answer changing what is normal.
// The readings are made up (securityFixtures.ts); every run keeps its state and notices in a scratch home.
import { afterAll, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  acceptChanges, addressClass, changesFrom, changesNotice, firstLookNotice, holeGroups, itemsOf, notReadOf, problemsOf, reachableLines, ANSWER_LOOK, ANSWER_MINE,
} from '../../night/security/model.js'
import { FIRST_PREFIX, NOTICE_PREFIX, readDevices, runSecurityWatch, watchFile, type WatchState } from '../../night/security/watch.js'
import { answerNotice, listNotices, postNotice } from '../../notices.js'
import { PHRASE_MEANS } from '../../night/security/firewall.js'
import { FW_RULES, ok, readingsOf } from './securityFixtures.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'cynco-night-watch-')); dirs.push(d); return d }

const DESK = 9161
const NIGHT1 = new Date('2026-12-15T01:30:00Z')
const NIGHT2 = new Date('2026-12-16T01:30:00Z')
const NIGHT3 = new Date('2026-12-17T01:30:00Z')
const NIGHT4 = new Date('2026-12-18T01:30:00Z')
const watch = (home: string, readings: ReturnType<typeof readingsOf>, at: Date, dry = false) =>
  runSecurityWatch({ home, deskPort: DESK, dry, now: () => at, log: () => {}, read: async () => readings })
const answer = (home: string, id: string, a: string) => {
  const n = listNotices(home).notices.find(x => x.id === id)!
  expect(answerNotice(home, id, { answer: a, at: n.at })).toEqual({ ok: true })
}
const open = (home: string) => listNotices(home).notices.filter(n => n.closed === null)
const state = (home: string): WatchState => JSON.parse(readFileSync(watchFile(home), 'utf8'))
const NEW_TASK = { path: '\\Updater', state: 'Ready', runs: 'C:\\Users\\Public\\upd.exe -silent' }
const withTask = () => readingsOf({ tasks: ok([
  { path: '\\CynCo daemon', state: 'Ready', runs: 'C:\\repo\\scripts\\run-daemon.cmd' },
  { path: '\\Microsoft\\Windows\\Defrag\\ScheduledDefrag', state: 'Disabled', runs: '%windir%\\system32\\defrag.exe -c -h -o' },
  NEW_TASK,
]) })

describe('items: what the watch takes as normal', () => {
  it('a listener is keyed by its network, its port (or "dynamic") and its program', () => {
    expect(['127.0.0.1', '::1', '0.0.0.0', '::', '100.101.102.103', 'fd7a:115c:a1e0::1', 'fe80::1', '192.168.1.20'].map(addressClass))
      .toEqual(['loopback', 'loopback', 'all', 'all', 'tailnet', 'tailnet', 'link', 'network'])
    const { items } = itemsOf(readingsOf())
    expect(items.get('listener|all|135|svchost.exe')).toBe('svchost.exe on every network, port 135')
    expect(items.get('listener|all|dynamic|spoolsv.exe')).toBe('spoolsv.exe on every network, a port Windows hands out (49152 and up)')
    expect(items.get('listener|tailnet|9160|c:\\tools\\bun\\bun.exe')).toBe('C:\\Tools\\bun\\bun.exe on the tailnet, port 9160')
  })

  it('a per-user service is the same service after a sign-in gives it another suffix', () => {
    const a = itemsOf(readingsOf()).items
    const b = itemsOf(readingsOf({ services: ok([{ name: 'CDPUserSvc_9c0d1', display: 'Connected Devices Platform User Service_9c0d1', path: 'C:\\Windows\\system32\\svchost.exe -k UnistackSvcGroup' }]) })).items
    expect([...a].filter(([k]) => k.startsWith('service|'))).toEqual([...b].filter(([k]) => k.startsWith('service|')))
  })

  it('every name quoted is one plain line', () => {
    const { items } = itemsOf(readingsOf({ runKeys: ok({ key: 'HKCU:\\Run', name: 'evil\nname\u202e', command: 'x' }) }))
    expect([...items.values()].find(v => v.startsWith('evil'))).toBe('evil name (HKCU:\\Run) runs x')
  })
})

describe('names that change with every update are not changes (F343)', () => {
  /** A PC whose programs sit in folders named after their version, as their updaters leave them. */
  const versioned = (defender: string, drive: string, app: string, updater: string, webview: string) => readingsOf({
    listeners: ok([{ address: '127.0.0.1', port: 42050, pid: 7, name: 'Sync.Service.exe', path: `C:\\Program Files\\Cloud Drive\\${drive}\\Sync.Service.exe` }]),
    tasks: ok([{ path: '\\Vendor\\Antivirus\\Cache Maintenance', state: 'Ready', runs: `C:\\ProgramData\\Vendor\\Antivirus\\Platform\\${defender}\\Cmd.exe -IdleTask` }]),
    runKeys: ok({ key: 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce', name: 'cleanup', command: `"C:\\Program Files (x86)\\Vendor\\WebView\\Application\\${webview}\\Installer\\setup.exe" --delete-old-versions` }),
    startupFiles: ok([{ folder: 'C:\\Start', name: 'Drive.lnk', target: `C:\\Program Files\\Cloud Drive\\${drive}\\Launcher.exe` }]),
    services: ok([
      { name: 'ChatApp', display: 'Chat app', path: `"C:\\Program Files\\WindowsApps\\ChatApp_${app}_x64__abcdefgh12345\\app\\svc.exe"` },
      { name: `VendorUpdaterService${updater}`, display: `Vendor Updater Service (VendorUpdaterService${updater})`, path: `"C:\\Program Files (x86)\\Vendor\\Updater\\${updater}\\updater.exe" --system` },
    ]),
    firewallRules: ok([{ name: 'WebView mDNS', program: `C:\\Program Files (x86)\\Vendor\\WebView\\Application\\${webview}\\webview.exe`, service: '', package: '', protocol: 17, ports: '5353', remote: '*', local: '*', profiles: 2147483647, allow: true, edge: false }]),
  })

  it('a program in a folder named after its version, an app package and a service named after its version are the same item after an update', () => {
    const before = itemsOf(versioned('4.18.26100.4-0', '26.218.1108.0006', '19.9903.1.0', '159.0.8140.0', '159.0.4402.72')).items
    const after = itemsOf(versioned('4.18.26110.10-0', '26.228.1122.0003', '19.39161.4.0', '160.0.8193.0', '160.0.4500.3')).items
    expect([...after]).toEqual([...before])
    // The line says so, and still names the program.
    expect(before.get('task|\\vendor\\antivirus\\cache maintenance')).toBe('\\Vendor\\Antivirus\\Cache Maintenance runs C:\\ProgramData\\Vendor\\Antivirus\\Platform\\<version>\\Cmd.exe -IdleTask')
    expect(before.get('service|vendorupdaterservice<version>')).toBe('Vendor Updater Service (VendorUpdaterService<version>): "C:\\Program Files (x86)\\Vendor\\Updater\\<version>\\updater.exe" --system')
    expect(before.get('service|chatapp')).toBe('Chat app: "C:\\Program Files\\WindowsApps\\ChatApp_<version>_x64__abcdefgh12345\\app\\svc.exe"')
  })

  it('another machine\'s address, a web address and a program moved to another folder are still changes', () => {
    const task = (runs: string) => itemsOf(readingsOf({ tasks: ok([{ path: '\\Sync', state: 'Ready', runs }]) })).items.get('task|\\sync')
    // A share on another machine, an address handed to a program, a web address: none is a version.
    expect(task('\\\\192.168.0.5\\share\\run.exe')).not.toBe(task('\\\\192.168.0.9\\share\\run.exe'))
    expect(task('C:\\Apps\\agent.exe --connect 10.0.0.5')).not.toBe(task('C:\\Apps\\agent.exe --connect 10.0.0.66'))
    expect(task('C:\\Apps\\agent.exe http://203.0.113.7/a')).not.toBe(task('C:\\Apps\\agent.exe http://203.0.113.8/a'))
    // The same version folder under another vendor's folder is another program.
    expect(task('C:\\ProgramData\\Vendor\\Platform\\4.18.1.2\\Cmd.exe')).not.toBe(task('C:\\Users\\Public\\Platform\\4.18.1.2\\Cmd.exe'))
    // A kind the rule never touches keeps its text: the served route's address.
    expect([...itemsOf(readingsOf()).items.values()].some(v => v.includes('http://127.0.0.1:9443'))).toBe(true)
  })

  it('an address is never read as a version, wherever it stands: glued to a switch, as a folder, in a long path, in a web address', () => {
    const task = (runs: string) => itemsOf(readingsOf({ tasks: ok([{ path: '\\Sync', state: 'Ready', runs }]) })).items.get('task|\\sync')
    const differ = (a: string, b: string) => expect(task(a), a).not.toBe(task(b))
    differ('C:\\Windows\\System32\\OpenSSH\\ssh.exe -L127.0.0.1:8080:host:80 box', 'C:\\Windows\\System32\\OpenSSH\\ssh.exe -L203.0.113.9:8080:host:80 box')
    differ('C:\\Apps\\agent.exe -h10.0.0.5', 'C:\\Apps\\agent.exe -h203.0.113.66')
    differ('C:\\Apps\\iperf3.exe -c192.168.0.5', 'C:\\Apps\\iperf3.exe -c192.168.0.99')
    differ('\\\\?\\UNC\\192.168.0.5\\share\\run.exe', '\\\\?\\UNC\\192.168.0.9\\share\\run.exe')
    differ('\\\\nas\\backups\\192.168.0.5\\run.exe', '\\\\nas\\backups\\192.168.0.9\\run.exe')
    differ('C:\\Apps\\agent.exe http://h/v1.2.3/a', 'C:\\Apps\\agent.exe http://h/v6.6.6/a')
    differ('C:\\Apps\\agent.exe http://c2.example1.2.3.4/a', 'C:\\Apps\\agent.exe http://c2.example9.9.9.9/a')
    // A folder whose four numbers could be an address is left as it is: every update of it is a change, none is hidden.
    differ('C:\\Apps\\Tool\\1.2.3.4\\tool.exe', 'C:\\Apps\\Tool\\1.2.3.5\\tool.exe')
    // And what the rule is for still holds beside them.
    expect(task('C:\\Apps\\Tool\\1.2.3\\tool.exe')).toBe(task('C:\\Apps\\Tool\\1.2.4\\tool.exe'))
    expect(task('C:\\Users\\owner\\AppData\\Local\\Chat\\app-1.0.9175\\Chat.exe')).toBe(task('C:\\Users\\owner\\AppData\\Local\\Chat\\app-1.0.9180\\Chat.exe'))
  })

  it('two things the rule reads as one name are both compared: a second one is a change, whichever Windows lists first', () => {
    const updater = { path: '\\VendorUpdaterTaskUser159.0.8140.0{11111111-2222-3333-4444-555555555555}', state: 'Ready', runs: '"C:\\Program Files (x86)\\Vendor\\Updater\\159.0.8140.0\\updater.exe" --wake' }
    const other = { path: '\\VendorUpdaterTaskUser1.2.3{99999999-2222-3333-4444-555555555555}', state: 'Ready', runs: 'C:\\Users\\Public\\other.exe' }
    const twin = { path: '\\VendorUpdaterTaskUser160.0.8193.0{77777777-2222-3333-4444-555555555555}', state: 'Ready', runs: '"C:\\Program Files (x86)\\Vendor\\Updater\\160.0.8193.0\\updater.exe" --wake' }
    const of = (list: unknown[]) => itemsOf(readingsOf({ tasks: ok(list) }))
    const normal = Object.fromEntries(of([updater]).items)
    for (const list of [[updater, other], [other, updater]]) {
      const { items, read } = of(list)
      const c = changesFrom(normal, items, read)
      expect(c.map(x => x.key)).toEqual(['task|\\vendorupdatertaskuser<version>{id}'])
      expect(c[0]!.was).toContain('updater.exe')
      expect(c[0]!.now).toContain('updater.exe')
      expect(c[0]!.now).toContain('C:\\Users\\Public\\other.exe')
    }
    // Two that are the same thing under two identifiers stay one line, and are no change.
    const { items, read } = of([updater, twin])
    expect(changesFrom(normal, items, read)).toEqual([])
  })

  it('a version that the cut of a long line would have split is still read as one', () => {
    const long = (v: string) => itemsOf(readingsOf({ tasks: ok([{ path: '\\Long', state: 'Ready', runs: `"C:\\Program Files (x86)\\${'Vendor Name\\'.repeat(9)}Application\\${v}\\Installer\\setup.exe" --delete-old-versions --system-level --verbose-logging` }]) })).items.get('task|\\long')
    expect(long('159.0.4402.72')).toBe(long('160.0.4500.3'))
  })

  it('a new thing is named in the notice as it is on the PC, version and identifier and all, so it can be found there', async () => {
    const home = scratch()
    await watch(home, readingsOf(), NIGHT1)
    answer(home, 'security-watch-first-20261215', ANSWER_MINE)
    const withNew = (v: string) => readingsOf({ tasks: ok([
      { path: '\\CynCo daemon', state: 'Ready', runs: 'C:\\repo\\scripts\\run-daemon.cmd' },
      { path: '\\Microsoft\\Windows\\Defrag\\ScheduledDefrag', state: 'Disabled', runs: '%windir%\\system32\\defrag.exe -c -h -o' },
      { path: '\\{6C0CF9DA-9AAC-41A8-93EF-87619548EB85}', state: 'Ready', runs: `C:\\ProgramData\\Tool\\${v}\\tool.exe` },
    ]) })
    const r2 = await watch(home, withNew('3.1.4'), NIGHT2)
    expect(r2.notice!.body).toContain('Scheduled tasks:\n- new: \\{6C0CF9DA-9AAC-41A8-93EF-87619548EB85} runs C:\\ProgramData\\Tool\\3.1.4\\tool.exe')
    // What an answer takes as normal is the name as every later night reads it.
    expect(state(home).asked!.changes).toEqual([{ key: 'task|\\{id}', was: null, now: '\\{id} runs C:\\ProgramData\\Tool\\<version>\\tool.exe' }])
    answer(home, 'security-watch-20261216', ANSWER_MINE)
    expect(await watch(home, withNew('3.1.5'), NIGHT3)).toEqual({ line: 'nothing to say (0 changed, 0 wrong, 0 not read)', notice: null })
  })

  it('a task Windows gives another identifier is the same task; what it runs is still compared', () => {
    const soft = (id: string, handler: string) => itemsOf(readingsOf({ tasks: ok([{ path: `\\SoftLanding\\S-1-5-21-1-2-3-1001\\DeferralTask-{${id}}`, state: 'Ready', runs: `a COM handler {${handler}}` }]) })).items
    const a = soft('00975993-dfbf-48cb-89ff-c8de511a1197', 'AF28889E-B0FD-494C-9FB0-D3B058A96B34')
    expect([...soft('df4905ec-5b12-4d04-b39a-51b4200a079f', 'AF28889E-B0FD-494C-9FB0-D3B058A96B34')]).toEqual([...a])
    expect(a.get('task|\\softlanding\\s-1-5-21-1-2-3-1001\\deferraltask-{id}')).toBe('\\SoftLanding\\S-1-5-21-1-2-3-1001\\DeferralTask-{id} runs a COM handler {AF28889E-B0FD-494C-9FB0-D3B058A96B34}')
    expect([...soft('df4905ec-5b12-4d04-b39a-51b4200a079f', 'F576B2F9-7850-4226-ADB0-E5993FED4F02')]).not.toEqual([...a])
  })

  it('what was taken as normal, asked about and marked before this rule is read by it', async () => {
    const home = scratch()
    await watch(home, versioned('4.18.26100.4-0', '26.218.1108.0006', '19.9903.1.0', '159.0.8140.0', '159.0.4402.72'), NIGHT1)
    answer(home, 'security-watch-first-20261215', ANSWER_MINE)
    // The state as the watch kept it until 2026-12-23: every such name with the version of that night.
    const s = state(home)
    const old = (text: string) => text.split('<version>').join('9.9.9000.9')
    const normal = Object.fromEntries(Object.entries(s.normal).map(([k, v]) => [old(k), old(v)]))
    expect(Object.keys(normal).filter(k => k.includes('9.9.9000.9')).length).toBeGreaterThanOrEqual(3)
    // One of them was a change the owner was asked about and has answered since; another, the owner asked to be warned about.
    const task = 'task|\\vendor\\antivirus\\cache maintenance'
    const service = 'service|vendorupdaterservice9.9.9000.9'
    const asked = { id: 'security-watch-20261216', changes: [{ key: task, was: null, now: normal[task]! }] }
    expect(asked.changes[0]!.now).toContain('Platform\\9.9.9000.9\\')
    expect(normal[service]).toBeDefined()
    delete normal[task]
    delete normal[service]
    writeFileSync(watchFile(home), JSON.stringify({ ...s, names: undefined, normal, asked, flagged: [service] }))
    expect(postNotice(home, { id: asked.id, from: 'security watch', title: 'Security watch: 1 change', body: 'x', question: { text: 'Were these changes yours?', answers: [{ id: ANSWER_MINE, label: 'That was me' }] } }, () => NIGHT2)).toMatchObject({ ok: true })
    answer(home, asked.id, ANSWER_MINE)

    // The night after every one of them was updated: the task is normal, by the owner's answer; the service is still the one marked.
    const r = await watch(home, versioned('4.18.26110.10-0', '26.228.1122.0003', '19.39161.4.0', '160.0.8193.0', '160.0.4500.3'), NIGHT3)
    expect(r.line).toBe('1 changed, 0 wrong, 0 not read; notice security-watch-20261217 new')
    expect(r.notice!.body).toContain('Services that start with Windows:\n- new: Vendor Updater Service (VendorUpdaterService160.0.8193.0): "C:\\Program Files (x86)\\Vendor\\Updater\\160.0.8193.0\\updater.exe" --system (you asked to be warned about this again)')
    expect(Object.keys(state(home).normal).filter(k => k.includes('9.9.9000.9'))).toEqual([])
    expect(state(home).flagged).toEqual(['service|vendorupdaterservice<version>'])
  })

  it('a state from before the rule kept one line where two things shared a name: the first night takes both, once, and a third the night after is a change', async () => {
    const home = scratch()
    // Two rules of one name and program, as Windows makes them: one for TCP, one for UDP. Before 2026-12-23 the last
    // one listed was the only one kept.
    const rule = (protocol: number, ports = '*') => ({ name: 'Game', program: 'C:\\Games\\game.exe', service: '', package: '', protocol, ports, remote: '*', local: '*', profiles: 2147483647, allow: true, edge: false })
    const rules = (...list: unknown[]) => readingsOf({ firewallRules: ok([...FW_RULES, ...list]) })
    const key = 'fwrule|game|c:\\games\\game.exe|*'
    await watch(home, rules(rule(6), rule(17)), NIGHT1)
    answer(home, 'security-watch-first-20261215', ANSWER_MINE)
    const s = state(home)
    const both = s.normal[key]!
    expect(both).toContain('; and ')
    expect(s.names).toBe(2)
    writeFileSync(watchFile(home), JSON.stringify({ ...s, names: undefined, normal: { ...s.normal, [key]: both.split('; and ')[1] } }))

    expect(await watch(home, rules(rule(6), rule(17)), NIGHT2)).toEqual({ line: 'nothing to say (0 changed, 0 wrong, 0 not read)', notice: null })
    expect(state(home).normal[key]).toBe(both)
    expect(state(home).names).toBe(2)
    // That was for the one night a state of before is read. A third rule under the name the night after is a change.
    const third = await watch(home, rules(rule(6), rule(17), rule(6, '4444')), NIGHT3)
    expect(third.line).toBe('1 changed, 0 wrong, 0 not read; notice security-watch-20261217 new')
    expect(third.notice!.body).toContain('port 4444')
  })

  it('on that first night a line of before that is not among tonight\'s is still a change', async () => {
    const home = scratch()
    const rule = (protocol: number, ports = '*') => ({ name: 'Game', program: 'C:\\Games\\game.exe', service: '', package: '', protocol, ports, remote: '*', local: '*', profiles: 2147483647, allow: true, edge: false })
    const rules = (...list: unknown[]) => readingsOf({ firewallRules: ok([...FW_RULES, ...list]) })
    await watch(home, rules(rule(6, '4371-4379')), NIGHT1)
    answer(home, 'security-watch-first-20261215', ANSWER_MINE)
    writeFileSync(watchFile(home), JSON.stringify({ ...state(home), names: undefined }))
    const r = await watch(home, rules(rule(6, '8088'), rule(6, '8443')), NIGHT2)
    expect(r.line).toBe('1 changed, 0 wrong, 0 not read; notice security-watch-20261216 new')
    expect(r.notice!.body).toMatch(/changed: was .*4371-4379.*; now .*8088.*; and .*8443/)
  })
})

describe('changes', () => {
  it('new, changed and gone; a gone listener or peer is not a change; a kind not read tonight is not compared', () => {
    const normal = Object.fromEntries(itemsOf(readingsOf()).items)
    const tonight = readingsOf({
      listeners: ok([{ address: '127.0.0.1', port: 9161, pid: 1, name: 'bun.exe', path: 'C:\\Tools\\bun\\bun.exe' }]),
      admins: ok([{ name: 'DESK\\owner', kind: 'User' }, { name: 'DESK\\helper', kind: 'User' }]),
      remote: ok({ rdpDeny: 0, sshd: '' }),
      tasks: { ok: false, why: 'Access denied.' },
    })
    const { items, read } = itemsOf(tonight)
    const c = changesFrom(normal, items, read)
    expect(c).toEqual([
      { key: 'admin|desk\\administrator', was: 'DESK\\Administrator (User)', now: null },
      { key: 'admin|desk\\helper', was: null, now: 'DESK\\helper (User)' },
      { key: 'remote|rdp', was: 'Remote Desktop is off', now: 'Remote Desktop is on' },
    ])
    expect(acceptChanges(normal, c)['admin|desk\\administrator']).toBeUndefined()
    expect(acceptChanges(normal, c)['remote|rdp']).toBe('Remote Desktop is on')
  })
})

describe('problems: wrong whatever the baseline', () => {
  const since = new Date('2026-12-14T01:00:00Z')
  const problems = (over: Record<string, unknown>, extra = {}) => problemsOf(readingsOf(over, extra), { now: NIGHT1, since, deskPort: DESK })

  it('none on a PC with its protection on', () => {
    expect(problems({})).toEqual([])
  })

  it('Defender off, stale definitions, a threat found since the last run, a firewall profile off', () => {
    const p = problems({
      defender: ok({ realTime: false, antivirus: true, service: true, updated: '2026-12-10T00:00:00Z', ageDays: 5 }),
      threats: ok([
        { id: '1', name: 'Trojan:Win32/Made.Up', at: '2026-12-14T23:00:00Z', resources: ['file:_C:\\Downloads\\x.exe'] },
        { id: '2', name: 'Old:Thing', at: '2026-12-01T00:00:00Z', resources: [] },
      ]),
      firewall: ok([{ name: 'Public', enabled: false }, { name: 'Private', enabled: true }]),
    })
    expect(p).toEqual([
      expect.stringContaining('real-time protection is off'),
      expect.stringContaining('definitions are 5 days old'),
      expect.stringMatching(/^Defender found Trojan:Win32\/Made\.Up on 2026-12-14 in file:_C:\\Downloads\\x\.exe/),
      expect.stringContaining('firewall is off for the Public network profile'),
    ])
  })

  it('the token file open to others, the desk port served on the tailnet (F209), Funnel on, a key near expiry', () => {
    const p = problems({
      tokenAcl: ok({ missing: false, me: 'DESK\\owner', allowed: ['DESK\\owner', 'BUILTIN\\Users'] }),
      tailscale: ok({
        installed: true,
        status: JSON.stringify({ Self: { KeyExpiry: '2026-12-20T00:00:00Z' }, Peer: {} }),
        serve: JSON.stringify({ Web: { 'd.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:9161' } } } }, AllowFunnel: { 'd.example.ts.net:443': true } }),
      }),
    })
    expect(p).toEqual([
      expect.stringContaining('can also be opened by BUILTIN\\Users'),
      expect.stringContaining('the desk\'s own dashboard port (http://127.0.0.1:9161)'),
      expect.stringContaining('Funnel opens port 443'),
      expect.stringContaining('key expires on 2026-12-20'),
    ])
    expect(problems({ tailscale: ok({ installed: true, status: JSON.stringify({ Self: { KeyExpiry: '2026-12-01T00:00:00Z' }, Peer: {} }), serve: '{}' }) }))
      .toEqual([expect.stringContaining('key expired on 2026-12-01')])
  })

  it('the integrity latch and the models record', () => {
    expect(problems({}, { latch: { ok: true, value: 'the integrity latch is set' }, models: { ok: true, value: 'two files changed' } }))
      .toEqual(['CynCo\'s integrity guard: the integrity latch is set', 'CynCo\'s models record: two files changed'])
  })

  it('a reading that failed is named as not read', () => {
    const n = notReadOf(readingsOf({ defender: { ok: false, why: 'Access denied.' } }, { packages: { ok: false, why: 'the look-up at OSV failed (timeout)' } }))
    expect(n).toEqual(['Microsoft Defender: not read: Access denied.', 'Known holes in the repository\'s packages: not read: the look-up at OSV failed (timeout)'])
  })
})

describe('the words', () => {
  it('the first look says what is wrong, what it takes as normal, and what it could not read', () => {
    const r = readingsOf({}, { packages: { ok: true, value: { asked: 96, holes: [{ id: 'GHSA-aaaa', pkg: 'left-pad (package-lock.json)', version: '1.3.0', summary: 'A hole' }], unpinned: [] } } })
    const w = firstLookNotice(r, [], ['Shared folders: not read: Access denied.'])
    expect(w.title).toBe('Security watch: a first look at this PC')
    expect(w.body).toContain('What is wrong tonight:\n- left-pad (package-lock.json) 1.3.0: 1 known hole (GHSA-aaaa); for one: A hole')
    expect(w.body).toContain([
      '- 4 listening sockets, 1 of them on this PC only. Listening where other machines could reach them:',
      '  - Windows itself (svchost.exe, spoolsv.exe): port 135 and 1 port Windows hands out. Firewall: no rule names it, and the default is to block.',
      '  - bun.exe: the tailnet, port 9160. Firewall: on Private, no rule names it, and the default is to block; on Public, a rule lets connections in from any address.',
      `  - ${PHRASE_MEANS}`,
    ].join('\n'))
    expect(w.body).toContain('Paired with CynCo: my phone (paired 2026-11-11, last seen 2026-12-13).')
    expect(w.body).toContain('Administrators: DESK\\Administrator, DESK\\owner.')
    expect(w.body).toContain('Not read tonight:\n- Shared folders: not read: Access denied.')
    expect(w.body).toContain('it changed nothing on this PC')
    expect(w.question.answers.map(a => a.label)).toEqual(['Yes, this is my PC', 'No, something here is not mine'])
  })

  it('a later notice lists changes by kind, marks what the owner asked to be warned about, and asks in plain words', () => {
    const w = changesNotice({
      changes: [{ key: 'task|\\updater', was: null, now: 'X runs Y' }, { key: 'remote|rdp', was: 'Remote Desktop is off', now: 'Remote Desktop is on' }],
      problems: ['The Windows firewall is off.'], notRead: [], baselineAt: '2026-12-15T01:30:00Z', flagged: new Set(['remote|rdp']),
    })
    expect(w.title).toBe('Security watch: 2 changes and 1 thing wrong')
    expect(w.body).toContain('Scheduled tasks:\n- new: X runs Y')
    expect(w.body).toContain('Ways in from another machine:\n- changed: was Remote Desktop is off; now Remote Desktop is on (you asked to be warned about this again)')
    expect(w.question!.answers.map(a => a.label)).toEqual(['That was me, or I know about it', 'I don\'t know this: keep warning me'])
    // Only problems: nothing to answer but Seen.
    expect(changesNotice({ changes: [], problems: ['x'], notRead: [], baselineAt: '', flagged: new Set() }).question).toBeUndefined()
  })
})

describe('runs, and the owner\'s answer', () => {
  it('the first run keeps a baseline and leaves one first-look notice; --print keeps nothing', async () => {
    const home = scratch()
    const dry = await watch(home, readingsOf(), NIGHT1, true)
    expect(dry.notice?.title).toBe('Security watch: a first look at this PC')
    expect(existsSync(watchFile(home))).toBe(false)
    expect(listNotices(home).notices).toEqual([])

    const r = await watch(home, readingsOf(), NIGHT1)
    expect(r.line).toMatch(/^a first look: \d+ things taken as normal, 0 wrong, 0 not read; notice security-watch-first-20261215 new$/)
    expect(open(home).map(n => n.id)).toEqual(['security-watch-first-20261215'])
    expect(state(home).firstLook).toEqual({ id: 'security-watch-first-20261215' })
  })

  it('a night with nothing changed and nothing wrong says nothing', async () => {
    const home = scratch()
    await watch(home, readingsOf(), NIGHT1)
    const r = await watch(home, readingsOf(), NIGHT2)
    expect(r).toEqual({ line: 'nothing to say (0 changed, 0 wrong, 0 not read)', notice: null })
    expect(open(home)).toHaveLength(1)
  })

  it('a change is one open notice, renewed while unanswered; "That was me" makes it normal at the next run', async () => {
    const home = scratch()
    await watch(home, readingsOf(), NIGHT1)
    answer(home, 'security-watch-first-20261215', ANSWER_MINE)
    const r2 = await watch(home, withTask(), NIGHT2)
    expect(r2.line).toBe('1 changed, 0 wrong, 0 not read; notice security-watch-20261216 new')
    expect(r2.notice!.body).toContain('Scheduled tasks:\n- new: \\Updater runs C:\\Users\\Public\\upd.exe -silent')
    // Unanswered, the next night renews the same notice: still one open.
    const r3 = await watch(home, withTask(), NIGHT3)
    expect(r3.line).toBe('1 changed, 0 wrong, 0 not read; notice security-watch-20261216 same')
    expect(open(home).map(n => n.id)).toEqual(['security-watch-20261216'])
    expect(state(home).firstLook).toBeNull()

    answer(home, 'security-watch-20261216', ANSWER_MINE)
    const r4 = await watch(home, withTask(), NIGHT4)
    expect(r4).toEqual({ line: 'nothing to say (0 changed, 0 wrong, 0 not read)', notice: null })
    expect(state(home).normal['task|\\updater']).toBe('\\Updater runs C:\\Users\\Public\\upd.exe -silent')
    expect(open(home)).toEqual([])
  })

  it('"keep warning me" keeps the change in every notice, marked, until it goes away', async () => {
    const home = scratch()
    await watch(home, readingsOf(), NIGHT1)
    await watch(home, withTask(), NIGHT2)
    answer(home, 'security-watch-20261216', ANSWER_LOOK)
    const r3 = await watch(home, withTask(), NIGHT3)
    expect(r3.line).toBe('1 changed, 0 wrong, 0 not read; notice security-watch-20261217 new')
    expect(r3.notice!.body).toContain('(you asked to be warned about this again)')
    expect(state(home).flagged).toEqual(['task|\\updater'])
    // The owner removed the task: nothing left to say, and the open notice is taken back.
    const r4 = await watch(home, readingsOf(), NIGHT4)
    expect(r4.notice).toBeNull()
    expect(open(home).filter(n => n.id.startsWith(NOTICE_PREFIX) && !n.id.startsWith(FIRST_PREFIX))).toEqual([])
    expect(listNotices(home).notices.find(n => n.id === 'security-watch-20261217')!.closed).toMatchObject({ withdrawn: 'Nothing it named is there any more.' })
    expect(state(home).flagged).toEqual([])
  })

  it('a first look answered No is thrown away and taken again the next night', async () => {
    const home = scratch()
    await watch(home, readingsOf(), NIGHT1)
    answer(home, 'security-watch-first-20261215', ANSWER_LOOK)
    const r = await watch(home, withTask(), NIGHT2)
    expect(r.notice!.title).toBe('Security watch: a first look at this PC')
    expect(r.notice!.id).toBe('security-watch-first-20261216')
    expect(state(home).normal['task|\\updater']).toBeDefined()
  })

  it('a problem is said every night it is there, whatever was answered', async () => {
    const home = scratch()
    const off = readingsOf({ firewall: ok([{ name: 'Public', enabled: false }]) })
    await watch(home, off, NIGHT1)
    answer(home, 'security-watch-first-20261215', ANSWER_MINE)
    const r = await watch(home, off, NIGHT2)
    expect(r.notice!.title).toBe('Security watch: 1 thing wrong')
    expect(r.notice!.question).toBeUndefined()
  })

  it('a state file that cannot be read is said, and a first look is taken again', async () => {
    const home = scratch()
    await watch(home, readingsOf(), NIGHT1)
    writeFileSync(watchFile(home), '{ broken')
    const lines: string[] = []
    const r = await runSecurityWatch({ home, deskPort: DESK, now: () => NIGHT2, log: l => lines.push(l), read: async () => readingsOf() })
    expect(r.notice!.title).toBe('Security watch: a first look at this PC')
    expect(lines[0]).toMatch(/cannot be used/)
  })
})

describe('readDevices', () => {
  it('names and dates of the paired devices, never a secret; no token file is no device', () => {
    const home = scratch()
    expect(readDevices(home)).toEqual({ ok: true, value: [] })
    writeFileSync(join(home, 'tokens.json'), JSON.stringify({ version: 1, tokens: [
      { name: 'dashboard', scopes: ['inference'], secret: 'a'.repeat(64) },
      { name: 'device-0a1b2c3d', scopes: ['inference'], secret: 'b'.repeat(64), label: 'phone', createdAt: '2026-11-11T00:00:00Z', lastSeenAt: '2026-12-13T00:00:00Z' },
    ] }))
    const r = readDevices(home)
    expect(r).toEqual({ ok: true, value: [{ name: 'device-0a1b2c3d', label: 'phone', createdAt: '2026-11-11T00:00:00Z', lastSeenAt: '2026-12-13T00:00:00Z' }] })
    expect(JSON.stringify(r)).not.toContain('b'.repeat(16))
    writeFileSync(join(home, 'tokens.json'), 'not json')
    expect(readDevices(home).ok).toBe(false)
  })
})

describe('the first look is readable by someone who is not an engineer', () => {
  it('known holes: one line a package version, with the lock file, how many, their ids and one summary', () => {
    const h = (id: string, pkg: string, version: string, summary: string | null) => ({ id, pkg, version, summary })
    expect(holeGroups([
      h('GHSA-1', 'vite (package-lock.json)', '8.0.10', 'Path traversal'), h('GHSA-2', 'vite (package-lock.json)', '8.0.10', 'Cross origin'),
      h('GHSA-3', 'vite (tools/package-lock.json)', '7.3.1', 'not looked up tonight'), h('GHSA-4', 'ws (package-lock.json)', '8.20.0', null),
    ])).toEqual([
      'vite (package-lock.json) 8.0.10: 2 known holes (GHSA-1, GHSA-2); for one: Path traversal',
      'vite (tools/package-lock.json) 7.3.1: 1 known hole (GHSA-3)',
      'ws (package-lock.json) 8.20.0: 1 known hole (GHSA-4)',
    ])
  })

  it('what other machines could reach: Windows\' own in one line, every other program on its own line with its networks', () => {
    expect(reachableLines([
      { address: '0.0.0.0', port: 445, program: 'System' },
      { address: '::', port: 49664, program: 'lsass.exe' },
      { address: '0.0.0.0', port: 5040, program: 'C:\\Windows\\System32\\svchost.exe' },
      { address: '0.0.0.0', port: 34567, program: 'C:\\Apps\\Example Server.exe' },
      { address: '100.101.102.103', port: 443, program: 'C:\\Apps\\tailscaled.exe' },
      { address: '100.101.102.103', port: 41641, program: 'C:\\Apps\\tailscaled.exe' },
      { address: '192.168.1.20', port: 8080, program: 'C:\\Apps\\tailscaled.exe' },
    ])).toEqual([
      'Windows itself (System, lsass.exe, svchost.exe): ports 445, 5040 and 1 port Windows hands out. Firewall not read: no reading.',
      'Example Server.exe: every network, port 34567. Firewall not read: no reading.',
      'tailscaled.exe: the tailnet, ports 443, 41641; the local network, port 8080. Firewall not read: no reading.',
      PHRASE_MEANS,
    ])
    expect(reachableLines([])).toEqual([])
  })

  it('the run\'s line counts the packages with known holes among what is wrong', async () => {
    const home = scratch()
    const holes = [
      { id: 'GHSA-aaaa', pkg: 'left-pad (package-lock.json)', version: '1.3.0', summary: 'A hole' },
      { id: 'GHSA-bbbb', pkg: 'left-pad (package-lock.json)', version: '1.3.0', summary: 'Another' },
    ]
    const r = await watch(home, readingsOf({ firewall: ok([{ name: 'Public', enabled: false }]) }, { packages: { ok: true, value: { asked: 9, holes, unpinned: [] } } }), NIGHT1, true)
    expect(r.line).toMatch(/^a first look: \d+ things taken as normal, 2 wrong \(1 of them packages with known holes\), 0 not read; nothing was kept$/)
  })

  it('a known hole is wrong every night it is there, with the summary of the night it was new, and is not asked about as a change (F343)', async () => {
    const home = scratch()
    const holes = [{ id: 'GHSA-AAAA', pkg: 'left-pad (package-lock.json)', version: '1.3.0', summary: 'A hole' }]
    const asked: Array<ReadonlySet<string>> = []
    const run = (summary: string | null, at: Date) => runSecurityWatch({
      home, deskPort: DESK, now: () => at, log: () => {},
      read: async known => { asked.push(known); return readingsOf({}, { packages: { ok: true, value: { asked: 9, holes: [{ ...holes[0]!, summary }], unpinned: [] } } }) },
    })
    await run('A hole', NIGHT1)
    answer(home, 'security-watch-first-20261215', ANSWER_MINE)
    // The next night the reader gives no summary for the hole it was told is known. The hole is still there: it is wrong.
    const second = await run(null, NIGHT2)
    expect(second.line).toBe('0 changed, 1 wrong (1 of them packages with known holes), 0 not read; notice security-watch-20261216 new')
    expect(second.notice!.title).toBe('Security watch: 1 thing wrong')
    expect(second.notice!.body).toContain('What is wrong tonight:\n- left-pad (package-lock.json) 1.3.0: 1 known hole (GHSA-AAAA); for one: A hole')
    expect(second.notice!.body).toContain('A known hole is closed by updating the package')
    expect(second.notice!.body).not.toContain('Known holes in the packages CynCo uses:')
    expect(second.notice!.question).toBeUndefined()
    expect(asked.map(k => [...k])).toEqual([[], ['ghsa-aaaa']])
    // The same words the night after: the one notice stays, and is not written again.
    expect((await run(null, NIGHT3)).line).toBe('0 changed, 1 wrong (1 of them packages with known holes), 0 not read; notice security-watch-20261216 same')
  })

  it('a new hole on a later night is wrong that night, beside the changes, and the title counts it', async () => {
    const home = scratch()
    const python = (holes: Array<{ id: string; pkg: string; version: string; summary: string | null }>, over: Record<string, unknown> = {}) =>
      readingsOf(over, { python: { ok: true, value: { asked: 61, pythons: ['3.14.3'], missing: ['textual-dev', 'psycopg'], holes } } })
    const certifi = { id: 'GHSA-dddd', pkg: 'certifi (installed, Python 3.14)', version: '2026.2.25', summary: 'A bad root' }
    const idna = { id: 'GHSA-eeee', pkg: 'idna (installed, Python 3.14)', version: '3.11', summary: 'A bypass' }
    const first = await watch(home, python([certifi]), NIGHT1)
    expect(first.line).toMatch(/1 wrong \(1 of them packages with known holes\), 0 not read/)
    expect(first.notice!.body).toContain('What is wrong tonight:\n- certifi (installed, Python 3.14) 2026.2.25: 1 known hole (GHSA-dddd); for one: A bad root')
    expect(first.notice!.body).toContain('The Python packages installed here (Python 3.14.3): 61 that CynCo uses asked at OSV; 1 known holes in 1 of them (listed above). Named in its lists and not installed: textual-dev, psycopg.')
    answer(home, 'security-watch-first-20261215', ANSWER_MINE)

    // certifi was updated; idna has a new hole, and a task is new the same night.
    const tasks = { tasks: ok([{ path: '\\CynCo daemon', state: 'Ready', runs: 'C:\\repo\\scripts\\run-daemon.cmd' }, { path: '\\Microsoft\\Windows\\Defrag\\ScheduledDefrag', state: 'Disabled', runs: '%windir%\\system32\\defrag.exe -c -h -o' }, NEW_TASK]) }
    const second = await watch(home, python([idna], tasks), NIGHT2)
    expect(second.line).toBe('1 changed, 1 wrong (1 of them packages with known holes), 0 not read; notice security-watch-20261216 new')
    expect(second.notice!.title).toBe('Security watch: 1 change and 1 thing wrong')
    expect(second.notice!.body).toContain('What is wrong tonight:\n- idna (installed, Python 3.14) 3.11: 1 known hole (GHSA-eeee); for one: A bypass')
    expect(second.notice!.body).not.toContain('certifi')
    // The question is about the task alone: an answer takes no hole as normal.
    expect(state(home).asked!.changes.map(c => c.key)).toEqual(['task|\\updater'])
    answer(home, 'security-watch-20261216', ANSWER_MINE)
    const third = await watch(home, python([{ ...idna, summary: null }], tasks), NIGHT3)
    expect(third.line).toBe('0 changed, 1 wrong (1 of them packages with known holes), 0 not read; notice security-watch-20261217 new')
    expect(third.notice!.body).toContain('- idna (installed, Python 3.14) 3.11: 1 known hole (GHSA-eeee); for one: A bypass')

    // Updated: nothing is wrong any more, and the notice is taken back.
    const fourth = await watch(home, python([], tasks), NIGHT4)
    expect(fourth).toEqual({ line: 'nothing to say (0 changed, 0 wrong, 0 not read)', notice: null })
    expect(open(home)).toEqual([])
  })

  it('a night on which the packages could not be read keeps the hole in the notice, as last read, and takes nothing back', async () => {
    const home = scratch()
    const idna = { id: 'GHSA-eeee', pkg: 'idna (installed, Python 3.14)', version: '3.11', summary: 'A bypass' }
    const python = (value: unknown) => readingsOf({}, { python: value as never })
    const read = (holes: unknown[]) => ({ ok: true, value: { asked: 61, pythons: ['3.14.3'], missing: [], holes } })
    await watch(home, python(read([])), NIGHT1)
    answer(home, 'security-watch-first-20261215', ANSWER_MINE)
    expect((await watch(home, python(read([idna])), NIGHT2)).line).toBe('0 changed, 1 wrong (1 of them packages with known holes), 0 not read; notice security-watch-20261216 new')

    // The look-up fails (or the shift is offline): the hole is not known to be gone.
    const third = await watch(home, python({ ok: false, why: 'the look-up at OSV failed (timeout)' }), NIGHT3)
    expect(third.line).toBe('0 changed, 1 wrong (1 of them packages with known holes), 1 not read; notice security-watch-20261216 renewed')
    expect(third.notice!.body).toContain('What is wrong tonight:\n- idna (installed, Python 3.14) 3.11: 1 known hole (GHSA-eeee); for one: A bypass (not read tonight: this is the last reading)')
    expect(third.notice!.body).toContain('Not read tonight:\n- Known holes in the Python packages installed here: not read: the look-up at OSV failed (timeout)')
    expect(open(home).map(n => n.id)).toEqual(['security-watch-20261216'])

    // Read again, and the package was updated meanwhile: now it is taken back.
    expect(await watch(home, python(read([])), NIGHT4)).toEqual({ line: 'nothing to say (0 changed, 0 wrong, 0 not read)', notice: null })
    expect(open(home)).toEqual([])
  })

  it('a hole whose summary was never fetched is asked about again; one kept before this rule too', async () => {
    const home = scratch()
    const asked: string[][] = []
    const hole = (summary: string | null) => ({ id: 'GHSA-ffff', pkg: 'left-pad (package-lock.json)', version: '1.3.0', summary })
    const run = (summary: string | null, at: Date) => runSecurityWatch({
      home, deskPort: DESK, now: () => at, log: () => {},
      read: async known => { asked.push([...known]); return readingsOf({}, { packages: { ok: true, value: { asked: 9, holes: [hole(summary)], unpinned: [] } } }) },
    })
    // The first night had more holes than summaries are fetched for: this one got none.
    await run('not looked up tonight', NIGHT1)
    answer(home, 'security-watch-first-20261215', ANSWER_MINE)
    const second = await run('Prototype pollution', NIGHT2)
    expect(asked).toEqual([[], []])
    expect(second.notice!.body).toContain('- left-pad (package-lock.json) 1.3.0: 1 known hole (GHSA-ffff); for one: Prototype pollution')
    // Fetched once, it is kept and not asked again.
    const third = await run(null, NIGHT3)
    expect(asked[2]).toEqual(['ghsa-ffff'])
    expect(third.notice!.body).toContain('for one: Prototype pollution')

    // A state from before 2026-12-23 holds the hole's key in what is normal and no summary: it is asked.
    const s = state(home)
    writeFileSync(watchFile(home), JSON.stringify({ ...s, holeSummaries: undefined, lastHoles: undefined }))
    await run('Prototype pollution', NIGHT4)
    expect(asked[3]).toEqual([])
  })

  it('the changes notice says known holes with what is wrong and counts them in its title', () => {
    const w = changesNotice({
      changes: [{ key: 'task|\\updater', was: null, now: 'X runs Y' }], problems: ['The Windows firewall is off.'], notRead: [], baselineAt: '2026-12-15T01:30:00Z', flagged: new Set(),
      holeLines: ['ws (package-lock.json) 8.20.0: 1 known hole (GHSA-cccc); for one: Memory exhaustion'],
    })
    expect(w.title).toBe('Security watch: 1 change and 2 things wrong')
    expect(w.body).toContain('What is wrong tonight:\n- The Windows firewall is off.\n- ws (package-lock.json) 8.20.0: 1 known hole (GHSA-cccc); for one: Memory exhaustion')
  })

  it('installed packages that were not read are said; the holes known in them are not "gone"', async () => {
    const r = readingsOf({}, { python: { ok: false, why: 'python is not on PATH' } })
    expect(notReadOf(r)).toEqual(['Known holes in the Python packages installed here: not read: python is not on PATH'])
    const { items, read } = itemsOf(r)
    expect(changesFrom({ ...Object.fromEntries(items), 'hole|ghsa-dddd|certifi (installed, python 3.14)|2026.2.25': 'certifi' }, items, read)).toEqual([])
  })
})
