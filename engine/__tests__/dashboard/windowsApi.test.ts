// The terminal windows and CynCo's services on the dashboard (engine/dashboard/windowsApi.ts, F350; the owner,
// 2026-12-23): GET /api/windows at the read scope, so a paired phone sees the list, and every button (hide, show,
// close, stop, start) and the end of a service's log for a client on this PC only, the same two checks as the model
// switch. The routes run on the real server; what the two scripts answer is given here, in the shape they answered
// on this PC on 2026-12-23 (the seven windows of that afternoon), and what is done to a window or a service is
// recorded and never done.
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DashboardServer, dashboardCommandRefusal } from '../../dashboard/server.js'
import { loadOrCreateTokens } from '../../security/localToken.js'
import {
  buildWindowsView, classifyConsole, classifyWindow, countNames, liveWindowsDeps, readLogTail, readWindowsView, shownLogLines, startedBy,
  type ConsoleReading, type ScriptRun, type ServiceReading, type WindowsDeps, type WindowsReading, type WindowsView,
} from '../../dashboard/windowsApi.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const scratch = (name: string): string => { const d = mkdtempSync(join(tmpdir(), name)); dirs.push(d); return d }

// ── What the scripts answered on 2026-12-23, cut to what the page uses ──

const HOME = 'C:\\Users\\civer'
const REPO = 'C:\\Users\\civer\\localcode'
const T = (s: string) => `2026-12-23T${s}.0000000Z`
const SCHEDULE = [{ pid: 2812, name: 'svchost.exe', started: T('01:00:00') }, { pid: 1944, name: 'services.exe', started: T('01:00:00') }]

const service = (over: Partial<ServiceReading> & { name: string }): ServiceReading => ({
  task: `CynCo ${over.name}`, owner: 'CynCo', for: `what ${over.name} is for`, ends: `what ends with ${over.name}`, remote: null, state: 'running',
  registered: true, registers: true, pid: null, since: null, log: `${HOME}\\.cynco\\${over.name}.log`, window: 'none', ...over,
})
/** The services as `status -Json` gives them, with each task still opening a window (`opens`) or not. */
function services(window: 'opens' | 'none'): ServiceReading[] {
  return [
    service({ name: 'engine', task: 'CynCo headless engine', pid: 34060, since: T('21:54:58'), window, ends: 'the dashboard (this page with it), the phone\'s access, any chat under way and the loaded model' }),
    service({ name: 'embed', task: 'CynCo embed server', pid: 42384, since: T('18:43:05'), window }),
    service({ name: 'daemon', task: 'CynCo liveness daemon', pid: 13128, since: T('03:18:14'), window }),
    service({ name: 'watch', task: 'CynCo box reporter', state: 'stopped', window }),
    service({ name: 'ntfy', task: null, owner: 'the doorman', remote: '100.110.117.10:8090', state: 'up', registered: false, registers: false, log: '', ends: '' }),
    service({ name: 'listener', task: 'Dynasty approval listener', owner: 'Fantasyman', for: 'Waits for your approve and reject replies', ends: 'approvals and rejections sent from the phone', pid: 48156, since: T('20:17:44'), registers: false, log: '', window: 'opens' }),
  ]
}
const TASKS = [
  { name: 'CynCo headless engine', execute: `${REPO}\\scripts\\run-headless-engine.cmd`, arguments: '' },
  { name: 'CynCo liveness daemon', execute: `${REPO}\\scripts\\run-daemon.cmd`, arguments: '' },
  { name: 'Dynasty lineup safety net (daily)', execute: 'C:\\Python314\\python.exe', arguments: '-X utf8 dynasty\\mfl.py lineup --week auto --safety-net' },
  { name: 'Dynasty approval listener', execute: `${HOME}\\fantasyman\\dynasty\\ops\\run_listener.cmd`, arguments: '' },
]
const ENGINE_WINDOW: WindowsReading['windows'][number] = {
  hwnd: 1246380, host: 'Windows Terminal', title: 'C:\\Windows\\SYSTEM32\\cmd.exe', state: 'open', owner: { pid: 10924, name: 'WindowsTerminal.exe', started: T('01:00:02') },
  consoles: [{
    root: { pid: 38944, name: 'cmd.exe', cmd: `C:\\Windows\\SYSTEM32\\cmd.exe /c ""${REPO}\\scripts\\run-headless-engine.cmd""`, started: T('21:54:58') },
    clients: [
      { pid: 38944, ppid: 2812, name: 'cmd.exe', cmd: `C:\\Windows\\SYSTEM32\\cmd.exe /c ""${REPO}\\scripts\\run-headless-engine.cmd""`, started: T('21:54:58') },
      { pid: 34060, ppid: 38944, name: 'bun.exe', cmd: `"${HOME}\\AppData\\Roaming\\npm\\node_modules\\bun\\bin\\bun.exe" --no-install engine\\main.ts`, started: T('21:54:58') },
    ],
    chain: SCHEDULE,
  }],
}
const LISTENER_WINDOW: WindowsReading['windows'][number] = {
  hwnd: 592860, host: 'Windows Terminal', title: 'C:\\Windows\\SYSTEM32\\cmd.exe', state: 'open', owner: { pid: 10924, name: 'WindowsTerminal.exe', started: T('01:00:02') },
  consoles: [{
    root: { pid: 7048, name: 'cmd.exe', cmd: `C:\\Windows\\SYSTEM32\\cmd.exe /c ""${HOME}\\fantasyman\\dynasty\\ops\\run_listener.cmd""`, started: T('20:17:44') },
    clients: [
      { pid: 7048, ppid: 2812, name: 'cmd.exe', cmd: `C:\\Windows\\SYSTEM32\\cmd.exe /c ""${HOME}\\fantasyman\\dynasty\\ops\\run_listener.cmd""`, started: T('20:17:44') },
      { pid: 48156, ppid: 7048, name: 'python.exe', cmd: '"C:\\Python314\\python.exe"  -X utf8 dynasty\\approval_listener.py', started: T('20:17:44') },
    ],
    chain: SCHEDULE,
  }],
}
const SCREENPLAYER_WINDOW: WindowsReading['windows'][number] = {
  hwnd: 6950674, host: 'Windows Terminal', title: 'C:\\Windows\\system32\\cmd.exe - scripts\\start.cmd  ', state: 'open', owner: { pid: 10924, name: 'WindowsTerminal.exe', started: T('01:00:02') },
  consoles: [{
    root: { pid: 14688, name: 'cmd.exe', cmd: '"C:\\Windows\\system32\\cmd.exe" /k scripts\\start.cmd ', started: T('20:17:44') },
    clients: [
      { pid: 14688, ppid: 9999, name: 'cmd.exe', cmd: '"C:\\Windows\\system32\\cmd.exe" /k scripts\\start.cmd ', started: T('20:17:44') },
      { pid: 16004, ppid: 14688, name: 'uv.exe', cmd: 'uv  run python -m screenplayer ', started: T('20:17:44') },
      { pid: 31712, ppid: 16004, name: 'python.exe', cmd: `"${HOME}\\screenplayer\\.venv\\Scripts\\python.exe" -m screenplayer`, started: T('20:17:44') },
      { pid: 27676, ppid: 31712, name: 'python.exe', cmd: `"${HOME}\\screenplayer\\.venv\\Scripts\\python.exe" -m screenplayer`, started: T('20:17:44') },
    ],
    chain: [],
  }],
}
const POWERSHELL_WINDOW: WindowsReading['windows'][number] = {
  hwnd: 3737014, host: 'Windows Terminal', title: 'Windows PowerShell', state: 'minimized', owner: { pid: 10924, name: 'WindowsTerminal.exe', started: T('01:00:02') },
  consoles: [{
    root: { pid: 3520, name: 'powershell.exe', cmd: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', started: T('18:54:50') },
    clients: [{ pid: 3520, ppid: 10924, name: 'powershell.exe', cmd: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', started: T('18:54:50') }],
    chain: [{ pid: 10924, name: 'WindowsTerminal.exe', started: T('01:00:02') }, { pid: 1368, name: 'svchost.exe', started: T('01:00:00') }],
  }],
}
const WIDGET_WINDOW: WindowsReading['windows'][number] = {
  hwnd: 263742, host: 'console window', title: 'Windows PowerShell 5.1', state: 'hidden', owner: { pid: 29792, name: 'powershell.exe', started: T('01:19:56') },
  consoles: [{
    root: { pid: 29792, name: 'powershell.exe', cmd: `powershell  -STA -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${REPO}\\scripts\\cynco-widget.ps1"`, started: T('01:19:56') },
    clients: [{ pid: 29792, ppid: 9998, name: 'powershell.exe', cmd: `powershell  -STA -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${REPO}\\scripts\\cynco-widget.ps1"`, started: T('01:19:56') }],
    chain: [],
  }],
}
/** A terminal that runs as administrator: its window is seen, and none of its programs could be asked. */
const ELEVATED_WINDOW: WindowsReading['windows'][number] = { hwnd: 990011, host: 'console window', title: 'Administrator: Command Prompt', state: 'open', owner: null, consoles: [] }
const ICON_WINDOW: WindowsReading['windows'][number] = {
  hwnd: 440022, host: 'Windows Terminal', title: 'dndai - CynCo', state: 'open', owner: { pid: 10924, name: 'WindowsTerminal.exe', started: T('01:00:02') },
  consoles: [{
    root: { pid: 5100, name: 'cmd.exe', cmd: `C:\\Windows\\System32\\cmd.exe /d /c if exist "${REPO}\\scripts\\cynco-app.cmd" ("${REPO}\\scripts\\cynco-app.cmd" dndai) else (echo CynCo has no app launcher yet)`, started: T('22:10:00') },
    clients: [
      { pid: 5100, ppid: 11180, name: 'cmd.exe', cmd: `C:\\Windows\\System32\\cmd.exe /d /c if exist "${REPO}\\scripts\\cynco-app.cmd" ("${REPO}\\scripts\\cynco-app.cmd" dndai) else (echo CynCo has no app launcher yet)`, started: T('22:10:00') },
      { pid: 5101, ppid: 5100, name: 'bun.exe', cmd: 'bun  --no-install scripts\\cynco-apps.mjs start dndai', started: T('22:10:01') },
    ],
    chain: [{ pid: 11180, name: 'explorer.exe', started: T('01:00:02') }],
  }],
}
/** The chat model's server: a console of its own, with no window, started by the engine's own program. */
const MODEL_CONSOLE: ConsoleReading = {
  root: { pid: 18720, name: 'llama-server.exe', cmd: `${HOME}\\.cynco\\bin-b13267\\llama-server.exe --model C:\\cynco-models\\q.gguf --port 8081`, started: T('22:49:00') },
  clients: [{ pid: 18720, ppid: 34060, name: 'llama-server.exe', cmd: `${HOME}\\.cynco\\bin-b13267\\llama-server.exe --model C:\\cynco-models\\q.gguf --port 8081`, started: T('22:49:00') }],
  chain: [{ pid: 34060, name: 'bun.exe', started: T('21:54:58') }, { pid: 38944, name: 'cmd.exe', started: T('21:54:58') }, ...SCHEDULE],
}
const CLAUDE_CONSOLE = (pid: number): ConsoleReading => ({
  root: { pid, name: 'cmd.exe', cmd: 'C:\\Windows\\system32\\cmd.exe /d /e:on /v:off /s /c "npx ^"-y^" ^"@modelcontextprotocol/server-pdf^" ^"--stdio^""', started: T('00:31:32') },
  clients: [
    { pid, ppid: 37060, name: 'cmd.exe', cmd: 'C:\\Windows\\system32\\cmd.exe /d /e:on /v:off /s /c "npx ^"-y^" ^"@modelcontextprotocol/server-pdf^" ^"--stdio^""', started: T('00:31:32') },
    { pid: pid + 1, ppid: pid, name: 'node.exe', cmd: '"C:\\Program Files\\nodejs\\\\node.exe"  "C:\\Program Files\\nodejs\\\\node_modules\\npm\\bin\\npx-cli.js" "-y" "@modelcontextprotocol/server-pdf" "--stdio"', started: T('00:31:32') },
  ],
  chain: [{ pid: 37060, name: 'claude.exe', started: T('00:31:31') }, { pid: 47272, name: 'claude.exe', started: T('00:30:59') }],
})
/** The afternoon of 2026-12-23: each service's task still ran its launcher, so each service had a window. */
const BEFORE: WindowsReading = {
  takenAt: T('22:49:24'),
  windows: [ENGINE_WINDOW, POWERSHELL_WINDOW, SCREENPLAYER_WINDOW, LISTENER_WINDOW, WIDGET_WINDOW, ELEVATED_WINDOW, ICON_WINDOW],
  background: [MODEL_CONSOLE, CLAUDE_CONSOLE(13080), CLAUDE_CONSOLE(50564)],
  unreadable: [{ pid: 32540, name: 'Taskmgr.exe', started: T('00:28:48') }, { pid: 2300, name: 'dwm.exe', started: T('01:00:00') }, { pid: 2301, name: 'dwm.exe', started: T('01:00:00') }],
  tasks: TASKS,
}
/** The same PC once the engine's task starts it with no window: its console is among the ones with none. */
const WINDOWLESS_ENGINE: ConsoleReading = {
  root: { pid: 38944, name: 'cmd.exe', cmd: `cmd.exe /d /c ${REPO}\\scripts\\start-windowless.cmd run-headless-engine.cmd engine-headless.log`, started: T('21:54:58') },
  clients: [
    { pid: 38944, ppid: 600, name: 'cmd.exe', cmd: `cmd.exe /d /c ${REPO}\\scripts\\start-windowless.cmd run-headless-engine.cmd engine-headless.log`, started: T('21:54:58') },
    { pid: 34060, ppid: 38944, name: 'bun.exe', cmd: `"${HOME}\\AppData\\Roaming\\npm\\node_modules\\bun\\bin\\bun.exe" --no-install engine\\main.ts`, started: T('21:54:58') },
  ],
  chain: [{ pid: 600, name: 'conhost.exe', started: T('21:54:58') }, ...SCHEDULE],
}
const AFTER: WindowsReading = {
  ...BEFORE,
  windows: BEFORE.windows.filter(w => w !== ENGINE_WINDOW),
  background: [WINDOWLESS_ENGINE, MODEL_CONSOLE, CLAUDE_CONSOLE(13080)],
  tasks: [{ name: 'CynCo headless engine', execute: 'C:\\WINDOWS\\System32\\conhost.exe', arguments: `--headless cmd.exe /d /c "${REPO}\\scripts\\start-windowless.cmd" run-headless-engine.cmd engine-headless.log` }, ...TASKS.slice(1)],
}
/** The nightly backup at work, as its task starts it (scripts/cynco-backup-task.ps1): the shell and bun share a console, and robocopy has one of its own. */
const BACKUP_SHELL: ConsoleReading = {
  root: { pid: 52000, name: 'cmd.exe', cmd: `cmd.exe /d /c ${REPO}\\scripts\\start-windowless.cmd backup-nightly.cmd backup.log`, started: T('03:00:00') },
  clients: [
    { pid: 52000, ppid: 51999, name: 'cmd.exe', cmd: `cmd.exe /d /c ${REPO}\\scripts\\start-windowless.cmd backup-nightly.cmd backup.log`, started: T('03:00:00') },
    { pid: 52001, ppid: 52000, name: 'bun.exe', cmd: 'bun  --no-install engine\\backup\\run.ts', started: T('03:00:01') },
  ],
  chain: [{ pid: 51999, name: 'conhost.exe', started: T('03:00:00') }, ...SCHEDULE],
}
const BACKUP_COPY = (from: string): ConsoleReading => ({
  root: { pid: 52002, name: 'robocopy.exe', cmd: `robocopy.exe ${from} \\\\nas\\backup\\x /MIR /XJ`, started: T('03:00:05') },
  clients: [{ pid: 52002, ppid: 52001, name: 'robocopy.exe', cmd: `robocopy.exe ${from} \\\\nas\\backup\\x /MIR /XJ`, started: T('03:00:05') }],
  chain: [{ pid: 52001, name: 'bun.exe', started: T('03:00:01') }, { pid: 52000, name: 'cmd.exe', started: T('03:00:00') }, ...BACKUP_SHELL.chain],
})
const WORLD = { apps: () => [{ name: 'dndai', root: `${HOME}\\dndai` }, { name: 'civkings', root: `${HOME}\\civkings` }], home: HOME, repo: REPO }
const ctx = (reading: WindowsReading, window: 'opens' | 'none' = 'opens') => ({ services: services(window), tasks: reading.tasks, apps: WORLD.apps(), home: HOME, repo: REPO })

describe('what a terminal window is, from the two readings (pure)', () => {
  const view = buildWindowsView(services('opens'), BEFORE, WORLD, true)
  const window = (hwnd: number) => view.windows.find(w => w.hwnd === hwnd)!

  it('a service\'s window is on the service\'s row, in the service\'s own words, and not among the other windows', () => {
    expect(view.services.map(s => s.name)).toEqual(['engine', 'embed', 'daemon', 'watch', 'ntfy', 'listener'])
    const engine = view.services[0]!
    expect(engine.window).toMatchObject({ hwnd: 1246380, whose: 'CynCo', what: 'what engine is for', service: 'engine', state: 'open', startedBy: 'Task Scheduler, task "CynCo headless engine"', target: { pid: 38944, started: T('21:54:58') } })
    expect(view.windows.some(w => w.hwnd === 1246380)).toBe(false)
    const listener = view.services[5]!
    expect(listener).toMatchObject({ owner: 'Fantasyman', state: 'running', canStop: true, hasLog: false, opensWindow: null })
    expect(listener.window).toMatchObject({ hwnd: 592860, whose: 'Fantasyman', startedBy: 'Task Scheduler, task "Dynasty approval listener"', ends: 'approvals and rejections sent from the phone' })
  })

  it('what stopping a service ends is its own words and then what it runs at this moment', () => {
    expect(view.services[0]).toMatchObject({
      running: 'llama-server.exe',
      ends: 'the dashboard (this page with it), the phone\'s access, any chat under way and the loaded model. Running under it now, and ended with it: llama-server.exe',
    })
    expect(view.services[2]).toMatchObject({ running: '', ends: 'what ends with daemon' })
  })

  it('a service is stopped when it runs, started when it does not, and neither when it is the doorman\'s; the engine is never started from a page', () => {
    const can = Object.fromEntries(view.services.map(s => [s.name, [s.canStop, s.canStart, s.hasLog]]))
    expect(can).toEqual({ engine: [true, false, true], embed: [true, false, true], daemon: [true, false, true], watch: [false, true, true], ntfy: [false, false, false], listener: [true, false, false] })
    const stopped = buildWindowsView(services('opens').map(s => (s.name === 'engine' ? { ...s, state: 'stopped' as const, pid: null } : s)), BEFORE, WORLD, true)
    expect(stopped.services[0]).toMatchObject({ canStop: false, canStart: false })
    expect(view.services[4]).toMatchObject({ remote: true, state: 'up', owner: 'the doorman' })
  })

  it('a task of CynCo\'s that would still open a window is said with what corrects it; another project\'s task is not offered that', () => {
    expect(view.services[0]!.opensWindow).toBe('Its task still opens a terminal window when it starts. To correct it: scripts\\cynco-services.ps1 register engine, then stop and start it.')
    expect(view.services[5]!.opensWindow).toBeNull()
    expect(buildWindowsView(services('none'), AFTER, WORLD, true).services[0]!.opensWindow).toBeNull()
  })

  it('a window the owner opened is theirs, with what runs in it', () => {
    expect(window(3737014)).toMatchObject({ whose: 'Yours', what: 'PowerShell, nothing running in it', startedBy: 'Opened from Windows Terminal', state: 'minimized', ends: 'the programs in it: powershell.exe', service: null })
  })

  it('a window whose programs run from a folder of the owner\'s is that folder\'s, whoever started it', () => {
    expect(window(6950674)).toMatchObject({ whose: 'screenplayer', what: 'Runs cmd.exe, uv.exe, python.exe (2)', startedBy: 'The program that started it has ended', ends: 'the programs in it: cmd.exe, uv.exe, python.exe (2)' })
  })

  it('the widget\'s hidden console, an app\'s launcher window and a window that could not be read are each said as what they are', () => {
    expect(window(263742)).toMatchObject({ whose: 'CynCo', state: 'hidden', what: 'The desk widget\'s own console, kept hidden on purpose (the widget is the small window named CynCo)' })
    expect(window(440022)).toMatchObject({ whose: 'dndai', what: 'The window its Desktop icon opened: it started the app, and closing it stops what it started', startedBy: 'Opened from the desktop, the Start menu or a folder' })
    expect(window(990011)).toEqual({
      hwnd: 990011, target: null, whose: 'Not attributed', since: null, host: 'console window', title: 'Administrator: Command Prompt', state: 'open', service: null,
      what: 'The programs in it could not be read: it may run as administrator', startedBy: 'Not known', ends: 'Not known: the programs in it could not be read',
    })
  })

  it('the programs with no window are counted by whose they are', () => {
    expect(view.background).toEqual([
      { whose: 'Claude desktop app', consoles: 2, programs: 'cmd.exe (2), node.exe (2)' },
      { whose: 'CynCo', consoles: 1, programs: 'llama-server.exe' },
    ])
    expect(view.unreadable).toEqual(['dwm.exe', 'Taskmgr.exe'])
  })

  it('a service started with no window has none: its console is among CynCo\'s programs with no window, and its row has no window', () => {
    const after = buildWindowsView(services('none'), AFTER, WORLD, true)
    expect(after.services[0]).toMatchObject({ name: 'engine', state: 'running', window: null, opensWindow: null, running: 'llama-server.exe' })
    expect(after.background[1]).toEqual({ whose: 'CynCo', consoles: 2, programs: 'cmd.exe, bun.exe, llama-server.exe' })
    expect(after.windows.map(w => w.hwnd)).toEqual([263742, 3737014, 6950674, 440022, 990011])
    // What started it is still said of it: the console host between it and Task Scheduler is not its starter.
    expect(startedBy(WINDOWLESS_ENGINE, ctx(AFTER, 'none'))).toBe('Task Scheduler, task "CynCo headless engine"')
  })

  it('a running backup is named as CynCo\'s nightly backup, whichever folder it copies at that moment', () => {
    // By its command line alone the copy was the project's whose folder it was copying, or nobody's.
    for (const from of [`${HOME}\\dndai`, `${HOME}\\screenplayer\\scripts`, 'C:\\data']) {
      const v = buildWindowsView(services('none'), { ...AFTER, background: [WINDOWLESS_ENGINE, BACKUP_COPY(from), BACKUP_SHELL] }, WORLD, false)
      expect(v.background, from).toEqual([
        { whose: 'CynCo', consoles: 1, programs: 'cmd.exe, bun.exe' },
        { whose: 'CynCo nightly backup', consoles: 2, programs: 'robocopy.exe, cmd.exe, bun.exe' },
      ])
    }
  })

  it('the backup\'s shell is known with its path in the quotes the console host passes on, and a robocopy of the owner\'s own is not the backup\'s', () => {
    const cmd = 'cmd.exe /d /c \\"C:\\My Tools\\cynco\\scripts\\start-windowless.cmd\\" backup-nightly.cmd backup.log'
    const quoted: ConsoleReading = { ...BACKUP_SHELL, root: { ...BACKUP_SHELL.root, cmd }, clients: [{ ...BACKUP_SHELL.clients[0]!, cmd }] }
    const own: ConsoleReading = { ...BACKUP_COPY('C:\\data'), chain: [{ pid: 777, name: 'other.exe', started: T('02:00:00') }] }
    expect(buildWindowsView(services('none'), { ...AFTER, background: [quoted, own] }, WORLD, false).background).toEqual([
      { whose: 'CynCo nightly backup', consoles: 1, programs: 'cmd.exe' },
      { whose: 'Not attributed', consoles: 1, programs: 'robocopy.exe' },
    ])
  })

  it('the command line and the window\'s title are for a client on this PC only', () => {
    expect(window(6950674).detail).toBe('"C:\\Windows\\system32\\cmd.exe" /k scripts\\start.cmd ')
    expect(window(6950674).title).toBe('C:\\Windows\\system32\\cmd.exe - scripts\\start.cmd  ')
    const remote = buildWindowsView(services('opens'), BEFORE, WORLD, false)
    for (const w of [...remote.windows, ...remote.services.flatMap(s => (s.window ? [s.window] : []))]) {
      expect('detail' in w, String(w.hwnd)).toBe(false)
      // A console's title is often the command that runs in it (ScreenPlayer's is): none is sent.
      expect(w.title, String(w.hwnd)).toBe('')
    }
    // Each of these stands in a command line or a title, and the view for this PC has every one.
    const here = JSON.stringify(view)
    for (const piece of ['/k scripts', 'start.cmd', 'run_listener.cmd', 'cynco-widget.ps1', 'Windows PowerShell 5.1']) {
      expect(here, piece).toContain(piece)
      expect(JSON.stringify(remote), piece).not.toContain(piece)
    }
  })

  it('a window is a service\'s when any of its tabs is, whichever tab is first, and its other tabs are said', () => {
    // The review of 2026-12-23: the owner's shell in the first tab, the approval listener in a later one.
    const twoTabs: WindowsReading['windows'][number] = { ...POWERSHELL_WINDOW, hwnd: 777001, consoles: [POWERSHELL_WINDOW.consoles[0]!, LISTENER_WINDOW.consoles[0]!] }
    const row = classifyWindow(twoTabs, ctx(BEFORE), true)
    expect(row).toMatchObject({
      service: 'listener', whose: 'Fantasyman', target: { pid: 7048, started: T('20:17:44') },
      what: 'Waits for your approve and reject replies (one more tab in this window: Yours)',
      ends: 'approvals and rejections sent from the phone; and the programs in its other tabs: powershell.exe',
      startedBy: 'Task Scheduler, task "Dynasty approval listener"',
    })
    const v = buildWindowsView(services('opens'), { ...BEFORE, windows: [ENGINE_WINDOW, twoTabs] }, WORLD, true)
    expect(v.services[5]!.window).toMatchObject({ hwnd: 777001, service: 'listener' })
    expect(v.windows.some(w => w.hwnd === 777001)).toBe(false)
  })

  it('a window with several tabs that is no service\'s is its first tab\'s, names the others, and ends every program in it', () => {
    const twoTabs: WindowsReading['windows'][number] = { ...POWERSHELL_WINDOW, hwnd: 777002, consoles: [POWERSHELL_WINDOW.consoles[0]!, SCREENPLAYER_WINDOW.consoles[0]!, ICON_WINDOW.consoles[0]!] }
    expect(classifyWindow(twoTabs, ctx(BEFORE), true)).toMatchObject({
      service: null, whose: 'Yours', what: 'PowerShell, nothing running in it (2 more tabs in this window: screenplayer, dndai)',
      ends: 'the programs in it: powershell.exe, cmd.exe (2), uv.exe, python.exe (2), bun.exe',
    })
  })

  it('a second window of one service stays among the windows, still the service\'s', () => {
    // The model server shown in a window of its own: the engine started it, so it is the engine's.
    const second: WindowsReading['windows'][number] = { hwnd: 777003, host: 'console window', title: 'llama-server', state: 'open', owner: null, consoles: [MODEL_CONSOLE] }
    const v = buildWindowsView(services('opens'), { ...BEFORE, windows: [ENGINE_WINDOW, second], background: [] }, WORLD, true)
    expect(v.services[0]!.window).toMatchObject({ hwnd: 1246380 })
    expect(v.windows).toHaveLength(1)
    expect(v.windows[0]).toMatchObject({ hwnd: 777003, service: 'engine', whose: 'CynCo' })
  })

  it('the two scripts of the reading itself are not read as something a service runs', () => {
    // The engine starts both scripts for a reading, so one is in the other's reading, as the engine's child.
    const own = (script: string, pid: number): ConsoleReading => ({
      root: { pid, name: 'powershell.exe', cmd: `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ${REPO}\\scripts\\${script} status -Json`, started: T('22:49:23') },
      clients: [{ pid, ppid: 34060, name: 'powershell.exe', cmd: `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ${REPO}\\scripts\\${script} status -Json`, started: T('22:49:23') }],
      chain: MODEL_CONSOLE.chain,
    })
    const v = buildWindowsView(services('opens'), { ...BEFORE, background: [MODEL_CONSOLE, own('cynco-services.ps1', 60001), own('cynco-windows.ps1', 60002)] }, WORLD, true)
    expect(v.services[0]!.running).toBe('llama-server.exe')
    expect(v.background).toEqual([{ whose: 'CynCo', consoles: 1, programs: 'llama-server.exe' }])
  })

  it('a program that started before the service whose number is its parent\'s is not counted as the service\'s', () => {
    // The parent it had has ended, and its number went to the engine's program (F255).
    const old: ConsoleReading = {
      root: { pid: 61000, name: 'ancient.exe', cmd: 'D:\\tools\\ancient.exe', started: T('02:00:00') },
      clients: [{ pid: 61000, ppid: 34060, name: 'ancient.exe', cmd: 'D:\\tools\\ancient.exe', started: T('02:00:00') }],
      chain: [],
    }
    const v = buildWindowsView(services('opens'), { ...BEFORE, background: [MODEL_CONSOLE, old] }, WORLD, true)
    expect(v.services[0]!.running).toBe('llama-server.exe')
    expect(v.services[0]!.ends).not.toContain('ancient.exe')
  })

  it('a Git Bash window says that what runs in it is not shown to Windows', () => {
    const gitBash: WindowsReading['windows'][number] = {
      hwnd: 777004, host: 'Git Bash window', title: 'MINGW64:/c/Users/civer', state: 'open', owner: { pid: 62000, name: 'mintty.exe', started: T('19:00:00') },
      consoles: [{ root: { pid: 62000, name: 'mintty.exe', cmd: '"C:\\Program Files\\Git\\usr\\bin\\mintty.exe" -', started: T('19:00:00') }, clients: [{ pid: 62000, ppid: 1, name: 'mintty.exe', cmd: '"C:\\Program Files\\Git\\usr\\bin\\mintty.exe" -', started: T('19:00:00') }], chain: [] }],
    }
    expect(classifyWindow(gitBash, ctx(BEFORE), true)).toMatchObject({
      whose: 'Not attributed', service: null, target: { pid: 62000, started: T('19:00:00') },
      what: 'Git Bash. What runs in it is not shown to Windows, so it is not listed here',
      ends: 'whatever runs in it, which Windows does not show',
    })
  })

  it('a task is named only for what it starts: its program and its arguments, not its program alone', () => {
    const python = (cmd: string): ConsoleReading => ({ root: { pid: 1, name: 'python.exe', cmd, started: T('09:00:00') }, clients: [{ pid: 1, ppid: 2812, name: 'python.exe', cmd, started: T('09:00:00') }], chain: SCHEDULE })
    expect(startedBy(python('C:\\Python314\\python.exe -X utf8 dynasty\\mfl.py lineup --week auto --safety-net'), ctx(BEFORE))).toBe('Task Scheduler, task "Dynasty lineup safety net (daily)"')
    expect(startedBy(python('C:\\Python314\\python.exe some\\other\\script.py'), ctx(BEFORE))).toBe('A Windows service')
    // Three tasks on this PC run the same program with the same arguments (daily, Sun, Thu): which one started it is not known.
    const three = { ...ctx(BEFORE), tasks: [...TASKS, { ...TASKS[2]!, name: 'Dynasty lineup safety net (Sun)' }] }
    expect(startedBy(python('C:\\Python314\\python.exe -X utf8 dynasty\\mfl.py lineup --week auto --safety-net'), three))
      .toBe('Task Scheduler, one of the tasks "Dynasty lineup safety net (daily)", "Dynasty lineup safety net (Sun)"')
  })

  it('a program that names no folder of the owner\'s and was not opened by hand is not attributed, and says what it runs', () => {
    const odd: ConsoleReading = { root: { pid: 70, name: 'tool.exe', cmd: 'D:\\tools\\tool.exe --watch', started: T('10:00:00') }, clients: [{ pid: 70, ppid: 71, name: 'tool.exe', cmd: 'D:\\tools\\tool.exe --watch', started: T('10:00:00') }], chain: [{ pid: 71, name: 'launcher.exe', started: T('09:59:00') }] }
    expect(classifyConsole(odd, ctx(BEFORE))).toEqual({ whose: 'Not attributed', what: 'Runs tool.exe', service: null })
    expect(startedBy(odd, ctx(BEFORE))).toBe('Started by launcher.exe')
    // A folder of the home that is no project (AppData, a dot folder) names nobody.
    const appdata: ConsoleReading = { ...odd, root: { ...odd.root, cmd: `${HOME}\\AppData\\Local\\x\\tool.exe` }, clients: [{ ...odd.clients[0]!, cmd: `${HOME}\\AppData\\Local\\x\\tool.exe ${HOME}\\.cynco\\y` }] }
    expect(classifyConsole(appdata, ctx(BEFORE)).whose).toBe('Not attributed')
  })

  it('the windows keep one order, oldest first, whatever order the desktop has them in at the moment of a reading', () => {
    const shuffled = { ...BEFORE, windows: [...BEFORE.windows].reverse() }
    const order = (r: WindowsReading) => buildWindowsView(services('opens'), r, WORLD, true).windows.map(w => w.hwnd)
    // The widget's console (01:19), the PowerShell (18:54), ScreenPlayer (20:17), the app's launcher (22:10), and last the one whose start is not known.
    expect(order(BEFORE)).toEqual([263742, 3737014, 6950674, 440022, 990011])
    expect(order(shuffled)).toEqual(order(BEFORE))
  })

  it('countNames keeps the order first seen and counts repeats', () => {
    expect(countNames(['cmd.exe', 'python.exe', 'cmd.exe', 'python.exe', 'uv.exe'])).toBe('cmd.exe (2), python.exe (2), uv.exe')
    expect(countNames([])).toBe('')
  })
})

describe('the end of a service\'s log as a page may show it (pure)', () => {
  it('a line that names a token, a password or the pairing code is left out whole, and said as a count', () => {
    const shown = shownLogLines([
      '[tokens] Local tokens at C:\\Users\\civer\\.cynco\\tokens.json',
      '[tokens] Management token (paste to change config): 0123456789abcdef',
      '[phone] Pairing code: 123-456',
      '[localcode] Model: qwen4',
      '',
      '[loop] message_stop, 178.8 tok/s',
      'curl -H "Authorization: Bearer abc"',
    ].join('\r\n'))
    expect(shown).toEqual({ lines: ['[localcode] Model: qwen4', '[loop] message_stop, 178.8 tok/s'], left: 4 })
    expect(JSON.stringify(shown)).not.toContain('0123456789abcdef')
    expect(JSON.stringify(shown)).not.toContain('123-456')
  })

  it('the last sixty lines, each cut to four hundred characters', () => {
    const shown = shownLogLines(Array.from({ length: 100 }, (_, i) => (i === 99 ? 'x'.repeat(500) : `line ${i}`)).join('\n'))
    expect(shown.lines).toHaveLength(60)
    expect(shown.lines[0]).toBe('line 40')
    expect(shown.lines[59]).toBe(`${'x'.repeat(400)}...`)
    expect(shown.left).toBe(0)
  })

  it('readLogTail reads the end of a large file and drops the line it started in the middle of', () => {
    const file = join(scratch('cynco-windows-log-'), 'service.log')
    writeFileSync(file, `${Array.from({ length: 4000 }, (_, i) => `line ${String(i).padStart(4, '0')} ${'.'.repeat(40)}`).join('\n')}\n`)
    const tail = readLogTail(file)
    expect(tail.length).toBeLessThanOrEqual(64 * 1024)
    expect(tail.startsWith('line ')).toBe(true)
    expect(tail.trimEnd().endsWith(`line 3999 ${'.'.repeat(40)}`)).toBe(true)
    const small = join(scratch('cynco-windows-log-'), 'small.log')
    writeFileSync(small, 'first\nsecond\n')
    expect(readLogTail(small)).toBe('first\nsecond\n')
  })
})

describe('/api/windows on the dashboard server', () => {
  const servers: DashboardServer[] = []
  afterEach(() => { for (const s of servers.splice(0)) s.stop() })

  type Done = { window: [string, { hwnd: number; pid: number; started: string }][]; service: [string, string][] }
  async function start(opts: { backup?: () => string | null; wired?: boolean; reading?: WindowsReading; refusal?: string | null; refusalThrows?: boolean; selfPid?: number; windowAnswer?: { ok: boolean; line: string }; serviceAnswer?: { ok: boolean; lines: string[] }; log?: string; failWindows?: boolean; failServices?: boolean } = {}) {
    const tokens = loadOrCreateTokens(scratch('cynco-windows-srv-'))
    const done: Done = { window: [], service: [] }
    const logFile = join(scratch('cynco-windows-home-'), 'daemon.log')
    if (opts.log !== undefined) writeFileSync(logFile, opts.log)
    const deps: WindowsDeps = {
      readServices: async () => { if (opts.failServices) throw new Error('cynco-services.ps1 answered exit code 1'); return { services: services('opens').map(s => (s.name === 'daemon' ? { ...s, log: logFile } : s)) } },
      readWindows: async () => { if (opts.failWindows) throw new Error('cynco-windows.ps1 answered exit code 1'); return opts.reading ?? BEFORE },
      actOnWindow: async (action, target) => { done.window.push([action, target]); return opts.windowAnswer ?? { ok: true, line: action === 'hide' ? 'hidden' : action === 'show' ? 'shown' : 'closed' } },
      actOnService: async (action, name) => { done.service.push([action, name]); return opts.serviceAnswer ?? { ok: true, lines: [`${name}: ${action === 'stop' ? 'stopped' : 'started'}`] } },
      ...WORLD,
      controlRefusal: () => { if (opts.refusalThrows) throw new Error('the sandbox root could not be listed (EACCES)'); return opts.refusal ?? null },
      selfPid: opts.selfPid ?? 1,
      selfStopDelayMs: 20,
      ...(opts.backup ? { backup: opts.backup } : {}),
    }
    const server = new DashboardServer({ port: 0, tokens, deps: { ...(opts.wired === false ? {} : { windows: deps }) }, proxyPort: 0 })
    servers.push(server)
    const until = Date.now() + 2000
    while ((server.getPort() === 0 || !server.proxyListener()) && Date.now() < until) await new Promise(r => setTimeout(r, 10))
    const desk = `http://127.0.0.1:${server.getPort()}`
    const bearer = (scope: 'inference' | 'management') => ({ Authorization: `Bearer ${tokens.tokenFor(scope)}` })
    const paired = () => ({ Authorization: `Bearer ${tokens.addDevice('Pixel').secret}` })
    /** As `tailscale serve` forwards it: every client on the proxy listener is remote. */
    const remote = (path: string, method: string, headers: Record<string, string>, body?: string) =>
      new Promise<{ status: number; text: string }>((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: server.proxyListener()!.port, path, method,
          headers: { Host: 'pc.tail1234.ts.net', ...(body ? { 'Content-Length': String(Buffer.byteLength(body)), 'Content-Type': 'application/json' } : {}), ...headers } },
          res => { let text = ''; res.setEncoding('utf8'); res.on('data', c => { text += c }); res.on('end', () => resolve({ status: res.statusCode ?? 0, text })) })
        req.on('error', reject)
        req.end(body)
      })
    const post = (path: string, body: unknown, headers: Record<string, string> = bearer('inference')) =>
      fetch(`${desk}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
    return { desk, bearer, paired, remote, post, done }
  }
  const SCREENPLAYER = { hwnd: 6950674, pid: 14688, started: T('20:17:44') }

  it('reading takes the read token: the services, the windows that are no service\'s, and that the desk may act', async () => {
    const s = await start()
    expect((await fetch(`${s.desk}/api/windows`)).status).toBe(401)
    const r = await fetch(`${s.desk}/api/windows`, { headers: s.bearer('inference') })
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('no-store')
    const view = await r.json() as WindowsView
    expect(view).toMatchObject({ takenAt: T('22:49:24'), canControl: true, controlNote: null, errors: [] })
    expect(view.services.map(x => x.name)).toEqual(['engine', 'embed', 'daemon', 'watch', 'ntfy', 'listener'])
    expect(view.windows.map(w => w.whose)).toEqual(['CynCo', 'Yours', 'screenplayer', 'dndai', 'Not attributed'])
    expect(view.windows[2]!.detail).toContain('scripts\\start.cmd')
  })

  it('how the nightly backup stands is one line of the list, at the desk and on a paired phone', async () => {
    const s = await start({ backup: () => 'Backup: last good night 2026-12-29 03:12, 214 files changed.' })
    const desk = await (await fetch(`${s.desk}/api/windows`, { headers: s.bearer('inference') })).json() as WindowsView
    expect(desk.backup).toBe('Backup: last good night 2026-12-29 03:12, 214 files changed.')
    const phone = await s.remote('/api/windows', 'GET', s.paired())
    expect(phone.status).toBe(200)
    expect((JSON.parse(phone.text) as WindowsView).backup).toBe('Backup: last good night 2026-12-29 03:12, 214 files changed.')
  })

  it('with no backup set up, or none wired, the list has no such field', async () => {
    for (const backup of [() => null, () => '', undefined]) {
      const s = await start({ backup })
      const view = await (await fetch(`${s.desk}/api/windows`, { headers: s.bearer('inference') })).json() as WindowsView
      expect(view.services).toHaveLength(6)
      expect('backup' in view, String(backup)).toBe(false)
    }
  })

  it('a paired phone reads the list with no command line in it, and may press nothing; off this PC the shared tokens are unknown', async () => {
    const s = await start({ log: 'a line\n' })
    const phone = s.paired()
    const read = await s.remote('/api/windows', 'GET', phone)
    expect(read.status).toBe(200)
    const view = JSON.parse(read.text) as WindowsView
    expect(view.canControl).toBe(false)
    expect(view.windows.map(w => w.whose)).toEqual(['CynCo', 'Yours', 'screenplayer', 'dndai', 'Not attributed'])
    expect(read.text).not.toContain('"detail"')
    for (const piece of ['/k scripts', 'start.cmd', 'run_listener.cmd', 'cynco-widget.ps1', 'Windows PowerShell']) expect(read.text, piece).not.toContain(piece)
    for (const w of view.windows) expect(w.title).toBe('')
    const refused = { error: 'windows and services are controlled on the CynCo PC only' }
    for (const [path, method, body] of [
      ['/api/windows/act', 'POST', JSON.stringify({ action: 'close', ...SCREENPLAYER })],
      ['/api/windows/service', 'POST', JSON.stringify({ name: 'daemon', action: 'stop' })],
      ['/api/windows/log?service=daemon', 'GET', undefined],
      ['/api/windows', 'POST', '{}'],
    ] as const) {
      const r = await s.remote(path, method, phone, body)
      expect(r.status, path).toBe(403)
      expect(JSON.parse(r.text), path).toEqual(refused)
    }
    expect((await s.remote('/api/windows', 'GET', s.bearer('inference'))).status).toBe(401)
    expect((await s.remote('/api/windows/service', 'POST', s.bearer('management'), JSON.stringify({ name: 'daemon', action: 'stop' }))).status).toBe(401)
    expect(s.done).toEqual({ window: [], service: [] })
  })

  it('the desk hides, shows and closes a window with the token it holds, naming the window and a program in it as the list did', async () => {
    const s = await start()
    for (const [action, said] of [['hide', 'hidden'], ['show', 'shown'], ['close', 'closed']] as const) {
      const r = await s.post('/api/windows/act', { action, ...SCREENPLAYER })
      expect(r.status, action).toBe(200)
      expect(await r.json()).toMatchObject({ ok: true, said, canControl: true })
    }
    expect(s.done.window).toEqual([['hide', SCREENPLAYER], ['show', SCREENPLAYER], ['close', SCREENPLAYER]])
    expect((await s.post('/api/windows/act', { action: 'hide', ...SCREENPLAYER }, {})).status).toBe(401)
  })

  it('what the script refuses reaches the page in the script\'s own words', async () => {
    const s = await start({ windowAnswer: { ok: false, line: 'NOT done: that window is no longer the window of the program the list named' } })
    const r = await s.post('/api/windows/act', { action: 'hide', ...SCREENPLAYER })
    expect(r.status).toBe(409)
    expect(await r.json()).toEqual({ error: 'NOT done: that window is no longer the window of the program the list named' })
  })

  it('a service\'s window is hidden or shown, and never closed: the service is stopped instead', async () => {
    const s = await start()
    const engineWindow = { hwnd: 1246380, pid: 38944, started: T('21:54:58') }
    const closed = await s.post('/api/windows/act', { action: 'close', ...engineWindow })
    expect(closed.status).toBe(409)
    expect(await closed.json()).toEqual({ error: 'that window is the engine service\'s: stop the service instead, which ends it the safe way' })
    expect(s.done.window).toEqual([])
    expect((await s.post('/api/windows/act', { action: 'hide', ...engineWindow })).status).toBe(200)
    expect(s.done.window).toEqual([['hide', engineWindow]])
  })

  it('a window that is a service\'s in a later tab, or a second window of a service, is not closed either', async () => {
    const twoTabs: WindowsReading['windows'][number] = { ...POWERSHELL_WINDOW, hwnd: 777001, consoles: [POWERSHELL_WINDOW.consoles[0]!, LISTENER_WINDOW.consoles[0]!] }
    const second: WindowsReading['windows'][number] = { hwnd: 777003, host: 'console window', title: 'llama-server', state: 'open', owner: null, consoles: [MODEL_CONSOLE] }
    const s = await start({ reading: { ...BEFORE, windows: [ENGINE_WINDOW, twoTabs, second], background: [] } })
    // Named by the owner's own shell in its first tab, as a page that read only that tab would name it.
    const byShell = await s.post('/api/windows/act', { action: 'close', hwnd: 777001, pid: 3520, started: T('18:54:50') })
    expect(byShell.status).toBe(409)
    expect(await byShell.json()).toEqual({ error: 'that window is the listener service\'s: stop the service instead, which ends it the safe way' })
    const model = await s.post('/api/windows/act', { action: 'close', hwnd: 777003, pid: 18720, started: T('22:49:00') })
    expect(model.status).toBe(409)
    expect(await model.json()).toEqual({ error: 'that window is the engine service\'s: stop the service instead, which ends it the safe way' })
    expect(s.done.window).toEqual([])
  })

  it('nothing is closed while the services cannot be read: a window could be a service\'s', async () => {
    const s = await start({ failServices: true })
    const r = await s.post('/api/windows/act', { action: 'close', ...SCREENPLAYER })
    expect(r.status).toBe(503)
    expect(await r.json()).toEqual({ error: 'nothing was closed: The services could not be read: cynco-services.ps1 answered exit code 1' })
    expect((await s.post('/api/windows/service', { name: 'daemon', action: 'stop' })).status).toBe(503)
    expect(s.done).toEqual({ window: [], service: [] })
  })

  it('nothing is closed while the windows cannot be read', async () => {
    const s = await start({ failWindows: true })
    const r = await s.post('/api/windows/act', { action: 'close', ...SCREENPLAYER })
    expect(r.status).toBe(503)
    expect(s.done.window).toEqual([])
    const view = await (await fetch(`${s.desk}/api/windows`, { headers: s.bearer('inference') })).json() as WindowsView
    // The services are still shown, and the page is told what could not be read.
    expect(view.services).toHaveLength(6)
    expect(view.errors).toEqual(['The terminal windows could not be read: cynco-windows.ps1 answered exit code 1'])
    expect(view.takenAt).toBeNull()
  })

  it('a body that is not what the list named is refused before anything is asked of a script', async () => {
    const s = await start()
    const bad = [
      { action: 'kill', ...SCREENPLAYER },
      { action: 'hide', hwnd: '6950674', pid: 14688, started: SCREENPLAYER.started },
      { action: 'hide', hwnd: 6950674, pid: 0, started: SCREENPLAYER.started },
      { action: 'hide', hwnd: 6950674.5, pid: 14688, started: SCREENPLAYER.started },
      { action: 'hide', hwnd: 6950674, pid: 14688, started: '2026-12-23T20:17:44Z; calc.exe' },
      { action: 'hide', hwnd: 6950674, pid: 14688, started: '-Json' },
      { action: 'hide', hwnd: 6950674, pid: 14688 },
      [],
    ]
    for (const body of bad) expect((await s.post('/api/windows/act', body)).status, JSON.stringify(body)).toBe(400)
    for (const body of [{ name: 'daemon', action: 'restart' }, { name: 7, action: 'stop' }, { action: 'stop' }, null]) expect((await s.post('/api/windows/service', body)).status, JSON.stringify(body)).toBe(400)
    expect(s.done).toEqual({ window: [], service: [] })
  })

  it('the desk stops and starts a service by its name, through the services script and nothing else', async () => {
    const s = await start()
    const stopped = await s.post('/api/windows/service', { name: 'daemon', action: 'stop' })
    expect(stopped.status).toBe(200)
    expect(await stopped.json()).toMatchObject({ ok: true, said: 'daemon: stopped', canControl: true })
    const started = await s.post('/api/windows/service', { name: 'watch', action: 'start' })
    expect(started.status).toBe(200)
    expect(s.done.service).toEqual([['stop', 'daemon'], ['start', 'watch']])
    expect((await s.post('/api/windows/service', { name: 'daemon', action: 'stop' }, {})).status).toBe(401)
  })

  it('refuses a service it does not know, one that runs on the doorman, and the start of an engine', async () => {
    const s = await start()
    const of = async (body: unknown) => { const r = await s.post('/api/windows/service', body); return [r.status, (await r.json() as { error: string }).error] }
    expect(await of({ name: 'bitlocker', action: 'stop' })).toEqual([404, 'no service named bitlocker'])
    expect(await of({ name: '..\\..\\x', action: 'stop' })).toEqual([404, 'no service named ..\\..\\x'])
    expect(await of({ name: 'ntfy', action: 'stop' })).toEqual([409, 'ntfy runs on the doorman: it is not stopped or started from this PC'])
    expect((await of({ name: 'engine', action: 'start' }))[0]).toBe(409)
    expect(s.done.service).toEqual([])
  })

  it('a service that was not stopped is said so, in the script\'s own words', async () => {
    const s = await start({ serviceAnswer: { ok: false, lines: ['daemon: NOT stopped: pid 13128 is still running (Access is denied)'] } })
    const r = await s.post('/api/windows/service', { name: 'daemon', action: 'stop' })
    expect(r.status).toBe(409)
    expect(await r.json()).toEqual({ error: 'daemon: NOT stopped: pid 13128 is still running (Access is denied)' })
  })

  it('stopping the engine that serves the page answers first and stops afterwards', async () => {
    // 34060 is the engine service's own program in the reading: here it is "this process".
    const s = await start({ selfPid: 34060 })
    const r = await s.post('/api/windows/service', { name: 'engine', action: 'stop' })
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ ok: true, stopping: true, said: 'The engine is stopping, and this page with it. Start it again with the desk widget, or with scripts\\cynco-services.ps1 start engine.' })
    expect(s.done.service).toEqual([])
    const until = Date.now() + 2000
    while (s.done.service.length === 0 && Date.now() < until) await new Promise(res => setTimeout(res, 10))
    expect(s.done.service).toEqual([['stop', 'engine']])
  })

  it('an engine that is not the one serving the page is stopped like any service', async () => {
    const s = await start({ selfPid: 4242 })
    const r = await s.post('/api/windows/service', { name: 'engine', action: 'stop' })
    expect(await r.json()).toMatchObject({ ok: true, said: 'engine: stopped' })
    expect(s.done.service).toEqual([['stop', 'engine']])
  })

  it('a gate that cannot be read holds: no button is taken, and the page is told that it cannot be read', async () => {
    const s = await start({ refusalThrows: true })
    const said = 'Windows and services are not changed from the dashboard now: whether an unattended run is under way cannot be read.'
    const view = await (await fetch(`${s.desk}/api/windows`, { headers: s.bearer('inference') })).json() as WindowsView
    expect(view).toMatchObject({ canControl: false, controlNote: said })
    for (const [path, body] of [['/api/windows/act', { action: 'hide', ...SCREENPLAYER }], ['/api/windows/service', { name: 'daemon', action: 'stop' }]] as const) {
      const r = await s.post(path, body)
      expect(r.status).toBe(409)
      expect(await r.json()).toEqual({ error: said })
    }
    expect(s.done).toEqual({ window: [], service: [] })
  })

  it('a phone is not told which run holds the buttons', async () => {
    const s = await start({ refusal: 'Windows and services are not changed from the dashboard now: contained work is running (mission trivia-bank-20261223T224900-ab12).' })
    const read = await s.remote('/api/windows', 'GET', s.paired())
    expect(JSON.parse(read.text)).toMatchObject({ canControl: false, controlNote: null })
    expect(read.text).not.toContain('trivia-bank')
  })

  it('the page of an unattended run shows the list and changes nothing', async () => {
    const note = 'This page is served by an unattended run: windows and services are not changed from it.'
    const s = await start({ refusal: note })
    const view = await (await fetch(`${s.desk}/api/windows`, { headers: s.bearer('inference') })).json() as WindowsView
    expect(view).toMatchObject({ canControl: false, controlNote: note })
    expect(view.services).toHaveLength(6)
    for (const [path, body] of [['/api/windows/act', { action: 'hide', ...SCREENPLAYER }], ['/api/windows/service', { name: 'daemon', action: 'stop' }]] as const) {
      const r = await s.post(path, body)
      expect(r.status).toBe(409)
      expect(await r.json()).toEqual({ error: note })
    }
    expect(s.done).toEqual({ window: [], service: [] })
  })

  it('the end of a service\'s log is read from the path the services table names, without the lines that name a secret', async () => {
    const s = await start({ log: '[tokens] Management token (paste to change config): abcdef\n[daemon] wake schedule sent to doorman\n[daemon] tick\n' })
    const t = s.bearer('inference')
    expect((await fetch(`${s.desk}/api/windows/log?service=daemon`)).status).toBe(401)
    const r = await fetch(`${s.desk}/api/windows/log?service=daemon`, { headers: t })
    expect(r.status).toBe(200)
    const body = await r.json() as { service: string; lines: string[]; left: number }
    expect(body).toMatchObject({ service: 'daemon', lines: ['[daemon] wake schedule sent to doorman', '[daemon] tick'], left: 1 })
    expect(JSON.stringify(body)).not.toContain('abcdef')
    expect((await fetch(`${s.desk}/api/windows/log?service=bitlocker`, { headers: t })).status).toBe(404)
    expect((await fetch(`${s.desk}/api/windows/log?service=..%2F..%2Ftokens.json`, { headers: t })).status).toBe(404)
    expect((await fetch(`${s.desk}/api/windows/log`, { headers: t })).status).toBe(400)
    // The listener prints into its window and keeps no log; a log that is not there is said, not thrown.
    expect((await fetch(`${s.desk}/api/windows/log?service=listener`, { headers: t })).status).toBe(404)
    expect((await fetch(`${s.desk}/api/windows/log?service=embed`, { headers: t })).status).toBe(404)
  })

  it('an engine that did not wire it says so, and answers 503 to a button', async () => {
    const s = await start({ wired: false })
    const t = s.bearer('inference')
    expect(await (await fetch(`${s.desk}/api/windows`, { headers: t })).json()).toEqual({ takenAt: null, canControl: false, controlNote: null, services: [], windows: [], background: [], unreadable: [], errors: ['this engine did not wire the reading of windows and services'] })
    expect((await s.post('/api/windows/act', { action: 'hide', ...SCREENPLAYER })).status).toBe(503)
    expect((await s.post('/api/windows/service', { name: 'daemon', action: 'stop' })).status).toBe(503)
    expect((await fetch(`${s.desk}/api/windows/log?service=daemon`, { headers: t })).status).toBe(503)
  })

  it('unknown paths under it are not found, and the dashboard socket carries none of it', async () => {
    const s = await start()
    expect((await fetch(`${s.desk}/api/windows/nothing`, { headers: s.bearer('inference') })).status).toBe(404)
    expect((await fetch(`${s.desk}/api/windows/act`, { headers: s.bearer('inference') })).status).toBe(404)
    expect(dashboardCommandRefusal({ type: 'windows.act', action: 'close', hwnd: 1 })).toBeTruthy()
    expect(dashboardCommandRefusal({ type: 'service.stop', name: 'engine' })).toBeTruthy()
  })
})

describe('a backup line that cannot be read (readWindowsView)', () => {
  it('is one line in the log and no field: the list is still answered', async () => {
    const said: string[] = []
    const log = console.log
    console.log = (...a: unknown[]) => { said.push(a.join(' ')) }
    let view: WindowsView
    try {
      view = await readWindowsView({
        readServices: async () => ({ services: services('none') }), readWindows: async () => AFTER,
        actOnWindow: async () => ({ ok: true, line: '' }), actOnService: async () => ({ ok: true, lines: [] }),
        ...WORLD, selfPid: 1, backup: () => { throw new Error('the settings are locked') },
      }, true)
    } finally {
      console.log = log
    }
    expect(view.services).toHaveLength(6)
    expect(view.errors).toEqual([])
    expect('backup' in view).toBe(false)
    expect(said).toEqual(['[dashboard] windows: how the nightly backup stands could not be read (the settings are locked)'])
  })
})

describe('the real readings and actions, with the two scripts stood in for (liveWindowsDeps)', () => {
  type Run = [string, string[]]
  /** A runner that records what it was asked to run and answers what `answer` says. */
  function world(answer: (script: string, args: string[]) => { code?: number; stdout?: string; stderr?: string }, opts: { excludeSelf?: boolean; platform?: NodeJS.Platform } = {}) {
    const runs: Run[] = []
    const run: ScriptRun = async (script, args) => { runs.push([script, args]); return { code: 0, stdout: '', stderr: '', ...answer(script, args) } }
    const deps = liveWindowsDeps({ apps: () => [], run, selfPid: 4242, platform: opts.platform ?? 'win32', excludeSelf: opts.excludeSelf })
    return { deps, runs }
  }
  const SERVICES = JSON.stringify({ services: services('none') })
  const READING = JSON.stringify(AFTER)
  const reads = (script: string) => ({ stdout: script === 'cynco-services.ps1' ? SERVICES : READING })

  it('a reading is each script\'s own JSON command, and a byte-order mark before the JSON is no part of it', async () => {
    const w = world(script => ({ stdout: `\uFEFF${reads(script).stdout}\r\n` }))
    expect((await w.deps.readServices()).services.map(s => s.name)).toEqual(['engine', 'embed', 'daemon', 'watch', 'ntfy', 'listener'])
    expect((await w.deps.readWindows()).takenAt).toBe(AFTER.takenAt)
    expect(w.runs).toEqual([['cynco-services.ps1', ['status', '-Json']], ['cynco-windows.ps1', ['list', '-Json']]])
  })

  it('a reading is kept for a few seconds, and forgotten after anything that changes what it would say', async () => {
    const w = world(script => reads(script))
    await w.deps.readServices(); await w.deps.readServices(); await w.deps.readWindows(); await w.deps.readWindows()
    expect(w.runs).toHaveLength(2)
    await w.deps.actOnWindow('hide', { hwnd: 6950674, pid: 14688, started: T('20:17:44') })
    await w.deps.readServices(); await w.deps.readWindows()
    expect(w.runs.map(r => r[1][0])).toEqual(['status', 'list', 'hide', 'status', 'list'])
  })

  it('a reading still under way is the reading: an ask that comes meanwhile waits for it and starts no second one (F354)', async () => {
    // The page asks every twenty seconds. A reading that took a minute was started again at each ask, three at a time.
    const runs: Run[] = []
    let answer: (r: { code: number; stdout: string; stderr: string }) => void = () => {}
    const run: ScriptRun = (script, args) => { runs.push([script, args]); return new Promise(resolve => { answer = resolve }) }
    const deps = liveWindowsDeps({ apps: () => [], run, selfPid: 4242, platform: 'win32' })
    const realNow = Date.now
    let now = 1_000_000
    Date.now = () => now
    try {
      const first = deps.readWindows()
      now += 25_000
      const second = deps.readWindows()
      now += 25_000
      const third = deps.readWindows()
      expect(runs).toEqual([['cynco-windows.ps1', ['list', '-Json']]])
      answer({ code: 0, stdout: READING, stderr: '' })
      expect((await first).takenAt).toBe(AFTER.takenAt)
      expect(await second).toBe(await first)
      expect(await third).toBe(await first)
      // It is kept for a few seconds from when it was answered, and read again after that.
      now += 3_000
      await deps.readWindows()
      expect(runs).toHaveLength(1)
      now += 2_000
      void deps.readWindows()
      expect(runs).toHaveLength(2)
    } finally {
      Date.now = realNow
    }
  })

  it('a reading under way that fails is not kept, and one forgotten while it runs is read again', async () => {
    const runs: Run[] = []
    const waiting: Array<{ resolve: (r: { code: number; stdout: string; stderr: string }) => void; reject: (e: Error) => void }> = []
    const run: ScriptRun = (script, args) => { runs.push([script, args]); return new Promise((resolve, reject) => { waiting.push({ resolve, reject }) }) }
    const deps = liveWindowsDeps({ apps: () => [], run, selfPid: 4242, platform: 'win32' })
    const failed = deps.readWindows()
    waiting[0].reject(new Error('cynco-windows.ps1 did not run: spawn powershell ETIMEDOUT'))
    await expect(failed).rejects.toThrow('did not run')
    const again = deps.readWindows()
    expect(runs).toHaveLength(2)
    // A window was hidden while that reading ran: what it will say is from before, so the next ask reads anew.
    const acted = deps.actOnWindow('hide', { hwnd: 6950674, pid: 14688, started: T('20:17:44') })
    waiting[2].resolve({ code: 0, stdout: 'hidden\r\n', stderr: '' })
    await acted
    const after = deps.readWindows()
    expect(runs.map(r => r[1][0])).toEqual(['list', 'list', 'hide', 'list'])
    waiting[1].resolve({ code: 0, stdout: READING, stderr: '' })
    waiting[3].resolve({ code: 0, stdout: READING, stderr: '' })
    expect((await again).takenAt).toBe(AFTER.takenAt)
    expect((await after).takenAt).toBe(AFTER.takenAt)
  })

  /** A runner whose every run waits until the test answers it or fails it, by its place in `runs`. */
  function held() {
    const runs: Run[] = []
    const waiting: Array<{ resolve: (r: { code: number; stdout: string; stderr: string }) => void; reject: (e: Error) => void }> = []
    const run: ScriptRun = (script, args) => { runs.push([script, args]); return new Promise((resolve, reject) => { waiting.push({ resolve, reject }) }) }
    const deps = liveWindowsDeps({ apps: () => [], run, selfPid: 4242, platform: 'win32' })
    return { deps, runs, waiting, kinds: () => runs.map(r => r[1][0]) }
  }
  const WINDOW = { hwnd: 6950674, pid: 14688, started: T('20:17:44') }
  const HIDDEN = { code: 0, stdout: 'hidden\r\n', stderr: '' }
  /** A reading under way, a button that makes it old, and the newer reading the next ask starts: runs 0, 1 and 2. */
  async function oldAndNewer() {
    const w = held()
    const old = w.deps.readWindows()
    const hide = w.deps.actOnWindow('hide', WINDOW)
    w.waiting[1].resolve(HIDDEN)
    await hide
    const newer = w.deps.readWindows()
    expect(w.kinds()).toEqual(['list', 'hide', 'list'])
    return { ...w, old, newer }
  }

  it('the answer of a reading a button made old does not touch the newer one: no third run, and not its list (the review of F354)', async () => {
    const w = await oldAndNewer()
    const realNow = Date.now
    let now = 1_000_000
    Date.now = () => now
    try {
      w.waiting[0].resolve({ code: 0, stdout: JSON.stringify({ ...AFTER, takenAt: T('20:00:00') }), stderr: '' })
      expect((await w.old).takenAt).toBe(T('20:00:00'))
      // Past the few seconds an answered reading is kept: the newer one is still under way, and is still the reading.
      now += 5_000
      const asked = w.deps.readWindows()
      expect(w.kinds()).toEqual(['list', 'hide', 'list'])
      w.waiting[2].resolve({ code: 0, stdout: READING, stderr: '' })
      expect((await w.newer).takenAt).toBe(AFTER.takenAt)
      expect(await asked).toBe(await w.newer)
      // And once it is answered, it is the one that is kept, not the old one that answered first.
      expect(await w.deps.readWindows()).toBe(await w.newer)
      expect(w.runs).toHaveLength(3)
    } finally {
      Date.now = realNow
    }
  })

  it('the failure of a reading a button made old does not throw the newer one away (the review of F354)', async () => {
    const w = await oldAndNewer()
    w.waiting[0].reject(new Error('cynco-windows.ps1 did not run: it was ended at its limit'))
    await expect(w.old).rejects.toThrow('ended at its limit')
    const asked = w.deps.readWindows()
    expect(w.kinds()).toEqual(['list', 'hide', 'list'])
    w.waiting[2].resolve({ code: 0, stdout: READING, stderr: '' })
    expect(await asked).toBe(await w.newer)
  })

  it('a button whose script did not run still makes the readings old: the next ask reads anew (the review of F354)', async () => {
    // A script ended at its limit may have closed the window, or stopped the service, before it was ended.
    const w = held()
    const windows = w.deps.readWindows()
    const services = w.deps.readServices()
    w.waiting[0].resolve({ code: 0, stdout: READING, stderr: '' })
    w.waiting[1].resolve({ code: 0, stdout: SERVICES, stderr: '' })
    await windows; await services
    const close = w.deps.actOnWindow('close', WINDOW)
    w.waiting[2].reject(new Error('cynco-windows.ps1 did not run: it was ended at its limit'))
    await expect(close).rejects.toThrow('ended at its limit')
    void w.deps.readWindows()
    expect(w.kinds()).toEqual(['list', 'status', 'close', 'list'])
    const stop = w.deps.actOnService('stop', 'daemon')
    w.waiting[4].reject(new Error('cynco-services.ps1 did not run: it was ended at its limit'))
    await expect(stop).rejects.toThrow('ended at its limit')
    void w.deps.readServices()
    expect(w.kinds()).toEqual(['list', 'status', 'close', 'list', 'stop', 'status'])
  })

  it('a window is acted on by its number, a program in it and that program\'s start, as the script asks for them', async () => {
    const w = world((_s, args) => ({ stdout: `${args[0] === 'close' ? 'closed' : 'hidden'}\r\n` }))
    expect(await w.deps.actOnWindow('close', { hwnd: 6950674, pid: 14688, started: T('20:17:44') })).toEqual({ ok: true, line: 'closed' })
    expect(w.runs).toEqual([['cynco-windows.ps1', ['close', '-Hwnd', '6950674', '-ProcessId', '14688', '-Started', T('20:17:44')]]])
    const refused = world(() => ({ code: 3, stdout: 'NOT done: that window is no longer the window of the program the list named\r\n' }))
    expect(await refused.deps.actOnWindow('hide', { hwnd: 1, pid: 2, started: T('20:17:44') })).toEqual({ ok: false, line: 'NOT done: that window is no longer the window of the program the list named' })
  })

  it('a service is stopped and started by the services script\'s own stop and start, by its name and nothing else', async () => {
    // What a terminal runs: the stop the daemon's watch reads as a stop on purpose, and leaves stopped.
    const w = world((_s, args) => ({ stdout: `${args[1]}: ${args[0] === 'stop' ? 'stopped' : 'started'}\r\n` }))
    expect(await w.deps.actOnService('stop', 'engine')).toEqual({ ok: true, lines: ['engine: stopped'] })
    expect(await w.deps.actOnService('start', 'watch')).toEqual({ ok: true, lines: ['watch: started'] })
    expect(w.runs).toEqual([['cynco-services.ps1', ['stop', 'engine']], ['cynco-services.ps1', ['start', 'watch']]])
  })

  it('the script answers 0 for a service it did not stop or start, and says so in its line: the line decides', async () => {
    for (const line of ['daemon: NOT stopped: pid 13128 is still running (Access is denied)', 'daemon: start REFUSED: integrity: a latch stands', "watch: task 'CynCo box reporter' not registered"]) {
      const w = world(() => ({ code: 0, stdout: `${line}\r\n` }))
      expect(await w.deps.actOnService('stop', 'daemon'), line).toEqual({ ok: false, lines: [line] })
    }
    const silent = world(() => ({ code: 3, stdout: '', stderr: 'the guard check did not run' }))
    expect(await silent.deps.actOnService('start', 'daemon')).toEqual({ ok: false, lines: ['the guard check did not run'] })
  })

  it('an engine that is not the phone engine leaves itself out of what the services script reads and ends', async () => {
    // A desk engine has the phone engine's command line: read as the service, its Stop ended the desk engine itself.
    const w = world(script => reads(script), { excludeSelf: true })
    await w.deps.readServices()
    await w.deps.actOnService('stop', 'daemon')
    await w.deps.readWindows()
    expect(w.runs).toEqual([
      ['cynco-services.ps1', ['status', '-Json', '-ExcludePid', '4242']],
      ['cynco-services.ps1', ['stop', 'daemon', '-ExcludePid', '4242']],
      ['cynco-windows.ps1', ['list', '-Json']],
    ])
    expect(w.deps.selfPid).toBe(4242)
  })

  it('a script that answers an exit code, or what is no JSON, is a reading that failed, and the next ask tries again', async () => {
    let n = 0
    const w = world(() => (++n === 1 ? { code: 1, stderr: 'Get-CimInstance : Access denied' } : n === 2 ? { stdout: 'not json' } : { stdout: SERVICES }))
    await expect(w.deps.readServices()).rejects.toThrow('cynco-services.ps1 answered exit code 1: Get-CimInstance : Access denied')
    await expect(w.deps.readServices()).rejects.toThrow()
    expect((await w.deps.readServices()).services).toHaveLength(6)
    expect(w.runs).toHaveLength(3)
  })

  it('the backup\'s line is read from the CynCo home at each ask: nothing with no settings, the line once there are some', () => {
    const home = scratch('cynco-windows-backup-')
    const saved = process.env.CYNCO_HOME
    process.env.CYNCO_HOME = home
    try {
      const w = world(script => reads(script))
      expect(w.deps.backup!()).toBeNull()
      mkdirSync(join(home, 'backup'))
      writeFileSync(join(home, 'backup', 'config.json'), '{}')
      expect(w.deps.backup!()).toBe('Backup: no night has run yet.')
      expect(w.runs).toEqual([])
    } finally {
      if (saved === undefined) delete process.env.CYNCO_HOME
      else process.env.CYNCO_HOME = saved
    }
  })

  it('off Windows nothing is run, and a reading says why there is none', async () => {
    const w = world(script => reads(script), { platform: 'linux' })
    await expect(w.deps.readServices()).rejects.toThrow('read on Windows only')
    await expect(w.deps.readWindows()).rejects.toThrow('read on Windows only')
    expect(w.runs).toEqual([])
  })
})
