/**
 * engine/dashboard/windowsApi.ts — the terminal windows on this PC and CynCo's services, for the dashboard's
 * Windows tab (F350).
 *
 * `GET /api/windows`: every service of `scripts/cynco-services.ps1` with what it is for, whether it runs and what
 * ends with it, and every terminal window on the PC with whose it is, what is in it and what started it. The
 * reading is two scripts, run side by side: `cynco-services.ps1 status -Json` (the services, from the one table
 * that names them) and `cynco-windows.ps1 list -Json` (the windows, each console asked itself which window it has
 * and which programs share it). What a window means is decided here, in `classifyWindow`, from those two readings
 * and the apps registry: nothing is matched by a window's title.
 *
 * The buttons: `POST /api/windows/act` hides, shows or closes one window through `cynco-windows.ps1`, which acts
 * only while the window is still the program's the page showed; `POST /api/windows/service` stops or starts one
 * service through `cynco-services.ps1`, the same stop and start as at a terminal. `GET /api/windows/log` is the
 * end of one service's log, which is where a service that has no window says what it does. Reading the list is
 * the read scope, so a paired phone sees it; the buttons, the log, every command line and every window title are
 * for a client on this PC only, which `server.ts` decides. No button is taken while an unattended run is under way
 * (`controlRefusal`): such a run reaches the dashboard like any program on this PC, and the route proves a request
 * came from this PC, never that the owner clicked. Pure of HTTP, like `appsApi.ts`.
 *
 * Why, and what else was possible: docs/decisions/2026-12-23-terminal-windows.md.
 */
import { execFile } from 'child_process'
import { closeSync, fstatSync, openSync, readSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { dashboardLine } from '../backup/status.js'
import { cyncoHome } from '../paths.js'

// ── What the two scripts answer ──

/** One row of `cynco-services.ps1 status -Json`. */
export type ServiceReading = {
  name: string
  /** Its Task Scheduler task, or null for a service that runs on the doorman. */
  task: string | null
  owner: string
  for: string
  ends: string
  /** `host:port` of a service that runs on the doorman, else null. */
  remote: string | null
  state: 'running' | 'stopped' | 'not registered' | 'up' | 'down'
  registered: boolean
  /** `cynco-services.ps1 register` writes its task (false: another project's scripts own it). */
  registers: boolean
  pid: number | null
  since: string | null
  log: string
  /** `opens`: its task would open a terminal window at its next start. */
  window: 'none' | 'opens'
}
export type ProgramReading = { pid: number; ppid?: number; name: string; cmd: string; started: string | null }
export type ConsoleReading = { root: ProgramReading; clients: ProgramReading[]; chain: { pid: number; name: string; started: string | null }[] }
export type WindowReading = {
  hwnd: number
  host: string
  title: string
  state: 'open' | 'minimized' | 'hidden'
  owner: { pid: number; name: string; started: string | null } | null
  consoles: ConsoleReading[]
}
/** `cynco-windows.ps1 list -Json`. */
export type WindowsReading = {
  takenAt: string
  windows: WindowReading[]
  /** Consoles with no terminal window. */
  background: ConsoleReading[]
  /** Programs of this session whose command line an ordinary program is not shown. */
  unreadable: { pid: number; name: string; started: string | null }[]
  /** The tasks of Task Scheduler that are not Windows' own. */
  tasks: { name: string; execute: string; arguments: string }[]
}

// ── What the page is sent ──

export type WindowAction = 'hide' | 'show' | 'close'
export type ServiceAction = 'stop' | 'start'

/** A terminal window as the page shows it. */
export type WindowRow = {
  hwnd: number
  /** A program in it, as the reading named it: what an action must repeat. Null when none could be read. */
  target: { pid: number; started: string } | null
  /** `CynCo`, `CynCo nightly backup`, `Fantasyman`, a project folder's name, `Yours`, `Claude desktop app` or `Not attributed`. */
  whose: string
  what: string
  startedBy: string
  since: string | null
  host: string
  /** Its title, with what looks like a secret taken out. A console's title is often the command that runs in it, so a client off this PC is sent none (''). */
  title: string
  state: 'open' | 'minimized' | 'hidden'
  /** What ends when it is closed, in words. */
  ends: string
  /** The service whose window it is, when it is one's: such a window is stopped as a service, never closed. */
  service: string | null
  /** The command line of its first program. Sent to a client on this PC only. */
  detail?: string
}
export type ServiceRow = {
  name: string
  owner: string
  for: string
  state: ServiceReading['state']
  since: string | null
  /** It runs on the doorman: shown, never stopped or started from here. */
  remote: boolean
  /** What stopping it ends: the row's own words, then what it is running at this moment. */
  ends: string
  /** The programs it runs now besides itself. */
  running: string
  /** Its terminal window, when it has one now. */
  window: WindowRow | null
  /** Its task would open a terminal window at its next start, and how that is corrected. */
  opensWindow: string | null
  canStop: boolean
  canStart: boolean
  hasLog: boolean
}
export type BackgroundRow = { whose: string; consoles: number; programs: string }
export type WindowsView = {
  takenAt: string | null
  /** For the page's layout only: off this PC every button is refused whatever is sent. */
  canControl: boolean
  /** Why nothing is stopped or started from this engine's page, when that is so. */
  controlNote: string | null
  services: ServiceRow[]
  /** The terminal windows that are no service's. */
  windows: WindowRow[]
  background: BackgroundRow[]
  unreadable: string[]
  errors: string[]
  /** How the nightly backup stands, in one sentence with no path in it. Absent when none is set up. */
  backup?: string
}

export type WindowsDeps = {
  readServices: () => Promise<{ services: ServiceReading[] }>
  readWindows: () => Promise<WindowsReading>
  actOnWindow: (action: WindowAction, target: { hwnd: number; pid: number; started: string }) => Promise<{ ok: boolean; line: string }>
  actOnService: (action: ServiceAction, name: string) => Promise<{ ok: boolean; lines: string[] }>
  /** The owner's local-LLM apps: a window that runs from an app's folder is that app's. */
  apps: () => { name: string; root: string }[]
  /** The user's home folder: a program that runs from a folder directly under it belongs to that folder. */
  home: string
  /** This checkout: a program that runs from it is CynCo's. */
  repo: string
  /**
   * Why nothing is changed from the dashboard now, or null: an unattended run is under way (this engine's own, or
   * any contained work on this PC: `controlsHeldBy`, `engine/learning/held.ts`). Asked at every request. One that
   * throws cannot say that none is under way, and holds.
   */
  controlRefusal?: () => string | null
  /** How the nightly backup stands (`dashboardLine`, `engine/backup/status.ts`), or null when none is set up. */
  backup?: () => string | null
  /** This engine's own process number: a stop of the service that is this process ends the page that asked. */
  selfPid: number
  /** Test seam: how long a stop of the engine itself waits, so its answer leaves first. Default 400 ms. */
  selfStopDelayMs?: number
}

// ── Meaning ──

const SHELLS: Record<string, string> = {
  'cmd.exe': 'Command Prompt', 'powershell.exe': 'PowerShell', 'pwsh.exe': 'PowerShell', 'bash.exe': 'Git Bash',
  'sh.exe': 'a shell', 'wsl.exe': 'WSL', 'nu.exe': 'Nushell',
}
/** Folders directly under the home folder that are no project of the owner's. */
const NOT_A_PROJECT = /^(\.|appdata$|onedrive|desktop$|documents$|downloads$|pictures$|music$|videos$|scoop$|node_modules$)/i

const lower = (s: string): string => s.toLowerCase()
/** A console's own host is between a program and what started it, and is never the starter. */
const CONSOLE_HOSTS = new Set(['conhost.exe', 'openconsole.exe'])
/** What started a console's first program: its nearest parent that is not a console host, or undefined when that has ended. */
const starterOf = (c: ConsoleReading): ConsoleReading['chain'][number] | undefined => c.chain.find(p => !CONSOLE_HOSTS.has(lower(p.name)))
const norm = (p: string): string => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()

/** `cmd.exe, python.exe (2)`: names with how many of each, in the order first seen. */
export function countNames(names: string[]): string {
  const seen = new Map<string, number>()
  for (const n of names) seen.set(n, (seen.get(n) ?? 0) + 1)
  return [...seen].map(([n, c]) => (c > 1 ? `${n} (${c})` : n)).join(', ')
}

type Ctx = {
  services: ServiceReading[]; tasks: WindowsReading['tasks']; apps: { name: string; root: string }[]; home: string; repo: string
  /** The process numbers of the shells a nightly backup runs in (`isBackupShell`). */
  backupShells?: Set<number>
}

/** The first program of a nightly backup, as its task starts it (`scripts/cynco-backup-task.ps1`), with or without quotes round the path. */
function isBackupShell(root: ProgramReading): boolean {
  return lower(root.name) === 'cmd.exe' && /\bcmd\.exe"?\s+\/d\s+\/c\s+[\\"]*[^"&|]*\\start-windowless\.cmd[\\"]*\s+backup-nightly\.cmd(\s|$)/i.test(root.cmd)
}

/**
 * The service a console belongs to: one of its programs is the service's own, the service's own program started
 * what is in it (the chat model's server has a console of its own), or its first program is what the service's
 * task runs.
 */
function serviceOf(c: ConsoleReading, ctx: Ctx): ServiceReading | null {
  for (const s of ctx.services) {
    if (s.pid !== null && (c.clients.some(p => p.pid === s.pid) || c.chain.some(p => p.pid === s.pid))) return s
  }
  if (lower(starterOf(c)?.name ?? '') !== 'svchost.exe') return null
  for (const s of ctx.services) {
    const task = s.task ? ctx.tasks.find(t => t.name === s.task) : undefined
    if (task && taskRuns(task, c.root)) return s
  }
  return null
}

/**
 * Is `root` what the task starts: the task's program with the task's arguments is in the command line, or (a task
 * that starts through the console host) the launcher its arguments name is.
 */
function taskRuns(task: { execute: string; arguments: string }, root: ProgramReading): boolean {
  const cmd = lower(root.cmd)
  const exe = lower(task.execute.replace(/^"|"$/g, ''))
  const args = lower(task.arguments.trim())
  if (exe && !/\\conhost\.exe$/.test(exe)) return cmd.includes(exe) && (args === '' || cmd.includes(args))
  // "conhost.exe --headless cmd.exe /d /c <start script> <launcher> <log>": the launcher's file name is in the line of what it starts.
  const launcher = /\s(run[\w.-]*\.cmd)\s/i.exec(` ${task.arguments} `)?.[1]
  return !!launcher && cmd.includes(lower(launcher))
}

/** The folder of the owner's a console's programs run from: an app of the registry, this checkout, or a folder directly under the home folder. */
function projectOf(c: ConsoleReading, ctx: Ctx): string | null {
  const lines = c.clients.map(p => norm(p.cmd))
  for (const app of ctx.apps) {
    const root = norm(app.root)
    if (root && lines.some(l => l.includes(`${root}\\`))) return app.name
  }
  const repo = norm(ctx.repo)
  if (repo && lines.some(l => l.includes(`${repo}\\`))) return 'CynCo'
  const home = norm(ctx.home)
  if (!home) return null
  for (const l of lines) {
    let at = l.indexOf(`${home}\\`)
    while (at !== -1) {
      const folder = /^[^\\"'<>|:*?\s]+(?=\\)/.exec(l.slice(at + home.length + 1))?.[0]
      if (folder && !NOT_A_PROJECT.test(folder)) return folder
      at = l.indexOf(`${home}\\`, at + 1)
    }
  }
  return null
}

/** Whose a console is and what it is, in words; `service` when it is a service's. */
export function classifyConsole(c: ConsoleReading, ctx: Ctx): { whose: string; what: string; service: ServiceReading | null } {
  const names = c.clients.map(p => p.name)
  const runs = `Runs ${countNames(names)}`
  const service = serviceOf(c, ctx)
  if (service) return { whose: service.owner, what: service.for, service }
  // Asked before the folders: its copy names the folder it copies, and would be taken for that project's. The copy has
  // a console of its own (`engine/backup/copy.ts`), so it is known by the shell above it.
  if (ctx.backupShells?.has(c.root.pid) || c.chain.some(p => ctx.backupShells?.has(p.pid))) {
    return { whose: 'CynCo nightly backup', what: 'Copies the folders named in the backup\'s settings', service: null }
  }
  if (c.clients.some(p => /cynco-widget\.ps1/i.test(p.cmd))) {
    return { whose: 'CynCo', what: 'The desk widget\'s own console, kept hidden on purpose (the widget is the small window named CynCo)', service: null }
  }
  const icon = /cynco-app\.cmd"?\s+"?([\w.-]+)|cynco-apps\.mjs"?\s+start\s+"?([\w.-]+)/i.exec(c.clients.map(p => p.cmd).join('\n'))
  if (icon) return { whose: icon[1] ?? icon[2]!, what: 'The window its Desktop icon opened: it started the app, and closing it stops what it started', service: null }
  const project = projectOf(c, ctx)
  if ([...c.chain.map(p => p.name), ...names].some(n => lower(n) === 'claude.exe')) {
    return { whose: 'Claude desktop app', what: project ? `A Claude session's programs, working in ${project}: ${countNames(names)}` : `A Claude session's programs: ${countNames(names)}`, service: null }
  }
  if (project) return { whose: project, what: runs, service: null }
  const shell = SHELLS[lower(c.root.name)]
  const byHand = ['windowsterminal.exe', 'explorer.exe'].includes(lower(starterOf(c)?.name ?? ''))
  if (shell && byHand) {
    const others = c.clients.filter(p => p.pid !== c.root.pid).map(p => p.name)
    return { whose: 'Yours', what: others.length ? `${shell}, running ${countNames(others)}` : `${shell}, nothing running in it`, service: null }
  }
  return { whose: 'Not attributed', what: runs, service: null }
}

/** What started a console's first program, in words. */
export function startedBy(c: ConsoleReading, ctx: Ctx): string {
  const parent = starterOf(c)
  if (!parent) return 'The program that started it has ended'
  const name = lower(parent.name)
  if (name === 'svchost.exe') {
    // Several tasks may run the same program with the same arguments (a daily and a weekly one): which of them started it is not known, and all are named.
    const tasks = ctx.tasks.filter(t => taskRuns(t, c.root))
    if (tasks.length === 0) return 'A Windows service'
    return tasks.length === 1 ? `Task Scheduler, task "${tasks[0]!.name}"` : `Task Scheduler, one of the tasks ${tasks.map(t => `"${t.name}"`).join(', ')}`
  }
  if (name === 'windowsterminal.exe') return 'Opened from Windows Terminal'
  if (name === 'explorer.exe') return 'Opened from the desktop, the Start menu or a folder'
  if (c.chain.some(p => lower(p.name) === 'claude.exe')) return 'A Claude session'
  return `Started by ${parent.name}`
}

/** One terminal window as a row. `local`: the client is on this PC, and gets the title and the command line. */
export function classifyWindow(w: WindowReading, ctx: Ctx, local: boolean): WindowRow {
  const title = local ? w.title : ''
  if (w.consoles.length === 0) {
    return {
      hwnd: w.hwnd, target: null, whose: 'Not attributed', since: w.owner?.started ?? null, host: w.host, title, state: w.state, service: null,
      what: 'The programs in it could not be read: it may run as administrator',
      startedBy: 'Not known', ends: 'Not known: the programs in it could not be read',
    }
  }
  // A Windows Terminal window with several tabs holds several consoles, and closing it ends them all. It is a
  // service's when any of its tabs is, whichever tab is first: until 2026-12-23 only the first was looked at, and a
  // service in a later tab left its window with a Close button (the review of that day).
  const tabs = w.consoles.map(c => ({ console: c, kind: classifyConsole(c, ctx) }))
  const main = tabs.find(t => t.kind.service) ?? tabs[0]!
  const others = tabs.filter(t => t !== main)
  const more = others.length === 0 ? '' : ` (${others.length === 1 ? 'one more tab' : `${others.length} more tabs`} in this window: ${others.map(t => t.kind.whose).join(', ')})`
  // A Git Bash window is drawn by its own program, and what runs in it is not shown to Windows (cynco-windows.ps1).
  const gitBash = w.host === 'Git Bash window' && !main.kind.service
  const programs = countNames(w.consoles.flatMap(c => c.clients).map(p => p.name))
  const row: WindowRow = {
    hwnd: w.hwnd,
    target: main.console.root.started ? { pid: main.console.root.pid, started: main.console.root.started } : null,
    whose: main.kind.whose,
    what: (gitBash ? 'Git Bash. What runs in it is not shown to Windows, so it is not listed here' : main.kind.what) + more,
    startedBy: startedBy(main.console, ctx), since: main.console.root.started,
    host: w.host, title, state: w.state, service: main.kind.service?.name ?? null,
    ends: main.kind.service
      ? main.kind.service.ends + (others.length ? `; and the programs in its other tabs: ${countNames(others.flatMap(t => t.console.clients).map(p => p.name))}` : '')
      : gitBash ? 'whatever runs in it, which Windows does not show' : `the programs in it: ${programs}`,
  }
  if (local) row.detail = main.console.root.cmd
  return row
}

/**
 * Every program a program started, at any depth, among the programs the reading names. A program that started
 * before the one whose number its parent number is was started by another: a process number goes to a new program
 * once its own has ended (F255), and the start times are the same clock's, written the same way.
 */
function descendants(root: { pid: number; started: string | null }, programs: ProgramReading[]): ProgramReading[] {
  const out: ProgramReading[] = []
  const startOf = new Map<number, string | null>([[root.pid, root.started]])
  let grew = true
  while (grew) {
    grew = false
    for (const p of programs) {
      if (p.ppid === undefined || !startOf.has(p.ppid) || startOf.has(p.pid)) continue
      const parent = startOf.get(p.ppid)
      if (parent && p.started && p.started < parent) continue
      startOf.set(p.pid, p.started)
      out.push(p)
      grew = true
    }
  }
  return out
}

/** The two scripts of a reading are themselves programs the engine runs for a moment: they are no part of what is read. */
const OWN_READING = /cynco-(services|windows)\.ps1/i
function withoutOwnReading(reading: WindowsReading | null): WindowsReading | null {
  if (!reading) return null
  const clean = (c: ConsoleReading): ConsoleReading => ({ ...c, clients: c.clients.filter(p => !OWN_READING.test(p.cmd)) })
  return {
    ...reading,
    windows: reading.windows.map(w => ({ ...w, consoles: w.consoles.map(clean).filter(c => c.clients.length > 0 && !OWN_READING.test(c.root.cmd)) })),
    background: reading.background.map(clean).filter(c => c.clients.length > 0 && !OWN_READING.test(c.root.cmd)),
  }
}

/** The readings as the page's view. Pure. */
export function buildWindowsView(services: ServiceReading[], taken: WindowsReading | null, deps: Pick<WindowsDeps, 'apps' | 'home' | 'repo'>, local: boolean): Pick<WindowsView, 'services' | 'windows' | 'background' | 'unreadable'> {
  const reading = withoutOwnReading(taken)
  const consoles = [...(reading?.windows ?? []).flatMap(w => w.consoles), ...(reading?.background ?? [])]
  const backupShells = new Set(consoles.filter(c => isBackupShell(c.root)).map(c => c.root.pid))
  const ctx: Ctx = { services, tasks: reading?.tasks ?? [], apps: deps.apps(), home: deps.home, repo: deps.repo, backupShells }
  const rows = (reading?.windows ?? []).map(w => classifyWindow(w, ctx, local))
  const everyProgram = consoles.flatMap(c => c.clients)
  // A service's row carries its window. Were a service ever to have a second one, that one stays among the windows,
  // still marked as the service's, so it is seen and is not closed.
  const windowOf = new Map<string, WindowRow>()
  for (const r of rows) if (r.service !== null && !windowOf.has(r.service)) windowOf.set(r.service, r)
  const serviceRows = services.map((s): ServiceRow => {
    const remote = s.remote !== null
    const window = windowOf.get(s.name) ?? null
    const running = countNames(s.pid === null ? [] : descendants({ pid: s.pid, started: s.since }, everyProgram).map(p => p.name))
    return {
      name: s.name, owner: s.owner, for: s.for, state: s.state, since: s.since, remote,
      ends: s.ends + (running ? `. Running under it now, and ended with it: ${running}` : ''),
      running, window,
      opensWindow: s.window === 'opens' && s.registers ? `Its task still opens a terminal window when it starts. To correct it: scripts\\cynco-services.ps1 register ${s.name}, then stop and start it.` : null,
      // An engine serves this page already, and a second one would take the model from it (F182): none is started from a page.
      canStop: !remote && s.state === 'running',
      canStart: !remote && s.state === 'stopped' && s.name !== 'engine',
      hasLog: !remote && s.log !== '',
    }
  })
  const groups = new Map<string, { consoles: number; names: string[] }>()
  for (const c of reading?.background ?? []) {
    const whose = classifyConsole(c, ctx).whose
    const g = groups.get(whose) ?? { consoles: 0, names: [] }
    g.consoles += 1
    g.names.push(...c.clients.map(p => p.name))
    groups.set(whose, g)
  }
  // The reading lists windows front to back, which changes with every click on the desktop. The page keeps one
  // order, oldest first, so a row does not move under the pointer between two readings.
  const oldestFirst = (a: WindowRow, b: WindowRow): number => (a.since ?? '9').localeCompare(b.since ?? '9') || a.hwnd - b.hwnd
  return {
    services: serviceRows,
    windows: rows.filter(r => r.service === null || windowOf.get(r.service) !== r).sort(oldestFirst),
    background: [...groups].map(([whose, g]) => ({ whose, consoles: g.consoles, programs: countNames(g.names) })).sort((a, b) => a.whose.localeCompare(b.whose)),
    unreadable: [...new Set((reading?.unreadable ?? []).map(u => u.name))].sort((a, b) => a.localeCompare(b)),
  }
}

/** A reading that failed is said on the page, and the other reading is still shown. */
async function attempt<T>(what: string, fn: () => Promise<T>, errors: string[]): Promise<T | null> {
  try {
    return await fn()
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e)
    console.log(`[dashboard] windows: ${what} could not be read (${why})`)
    errors.push(`${what} could not be read: ${why}`)
    return null
  }
}

/** Why nothing is changed from the dashboard now, or null. A gate that cannot be read holds. */
function heldNow(deps: WindowsDeps): string | null {
  try {
    return deps.controlRefusal?.() ?? null
  } catch (e) {
    console.error(`[dashboard] windows: whether an unattended run is under way could not be read (${e instanceof Error ? e.message : String(e)})`)
    return 'Windows and services are not changed from the dashboard now: whether an unattended run is under way cannot be read.'
  }
}

/** The nightly backup's line, or null. One that cannot be read is a line in the log: the list is still served. */
function backupLine(deps: WindowsDeps): string | null {
  try {
    return deps.backup?.() ?? null
  } catch (e) {
    console.log(`[dashboard] windows: how the nightly backup stands could not be read (${e instanceof Error ? e.message : String(e)})`)
    return null
  }
}

export async function readWindowsView(deps: WindowsDeps, local: boolean): Promise<WindowsView> {
  const errors: string[] = []
  const [services, reading] = await Promise.all([
    attempt('The services', deps.readServices, errors),
    attempt('The terminal windows', deps.readWindows, errors),
  ])
  const held = heldNow(deps)
  const backup = backupLine(deps)
  return {
    takenAt: reading?.takenAt ?? null,
    canControl: local && held === null,
    // The reason names a run. A client off this PC is told neither that nor why: it has no button either way.
    controlNote: local ? held : null,
    ...buildWindowsView(services?.services ?? [], reading, deps, local),
    errors,
    ...(backup ? { backup } : {}),
  }
}

// ── The buttons ──

export type ApiAnswer = { status: number; json: unknown }
const refusal = (status: number, error: string): ApiAnswer => ({ status, json: { error } })

/** `POST /api/windows/act` `{ action, hwnd, pid, started }`: hide, show or close one terminal window. */
export async function actOnWindowApi(deps: WindowsDeps, body: unknown): Promise<ApiAnswer> {
  const b = (body ?? {}) as { action?: unknown; hwnd?: unknown; pid?: unknown; started?: unknown }
  if (b.action !== 'hide' && b.action !== 'show' && b.action !== 'close') return refusal(400, 'action must be hide, show or close')
  if (!Number.isSafeInteger(b.hwnd) || (b.hwnd as number) <= 0 || !Number.isSafeInteger(b.pid) || (b.pid as number) <= 0) return refusal(400, 'hwnd and pid must be the numbers the list named')
  // The start time is handed to a script as an argument: only the form the reading writes is taken.
  if (typeof b.started !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,7})?Z$/.test(b.started)) return refusal(400, 'started must be the start time the list named')
  const note = heldNow(deps)
  if (note) return refusal(409, note)
  const target = { hwnd: b.hwnd as number, pid: b.pid as number, started: b.started }
  if (b.action === 'close') {
    // A service's window is not closed: closing it would end the service outside its own stop.
    const errors: string[] = []
    const [services, reading] = await Promise.all([attempt('The services', deps.readServices, errors), attempt('The terminal windows', deps.readWindows, errors)])
    if (!services || !reading) return refusal(503, `nothing was closed: ${errors.join('; ')}`)
    const view = buildWindowsView(services.services, reading, deps, true)
    const row = [...view.services.flatMap(s => (s.window ? [s.window] : [])), ...view.windows].find(r => r.hwnd === target.hwnd)
    if (row?.service) return refusal(409, `that window is the ${row.service} service's: stop the service instead, which ends it the safe way`)
  }
  const done = await deps.actOnWindow(b.action, target)
  console.log(`[dashboard] windows: ${b.action} window ${target.hwnd} (pid ${target.pid}): ${done.line}`)
  return { status: done.ok ? 200 : 409, json: done.ok ? { ok: true, said: done.line, ...(await readWindowsView(deps, true)) } : { error: done.line } }
}

/** `POST /api/windows/service` `{ name, action }`: stop or start one service, as `cynco-services.ps1` does. */
export async function actOnServiceApi(deps: WindowsDeps, body: unknown): Promise<ApiAnswer> {
  const b = (body ?? {}) as { name?: unknown; action?: unknown }
  if (b.action !== 'stop' && b.action !== 'start') return refusal(400, 'action must be stop or start')
  if (typeof b.name !== 'string') return refusal(400, 'name must be the name of a service')
  const note = heldNow(deps)
  if (note) return refusal(409, note)
  let services: ServiceReading[]
  try { services = (await deps.readServices()).services } catch (e) {
    return refusal(503, `nothing was ${b.action === 'stop' ? 'stopped' : 'started'}: the services could not be read (${e instanceof Error ? e.message : String(e)})`)
  }
  const service = services.find(s => s.name === b.name)
  if (!service) return refusal(404, `no service named ${b.name}`)
  if (service.remote !== null) return refusal(409, `${service.name} runs on the doorman: it is not stopped or started from this PC`)
  if (b.action === 'start' && service.name === 'engine') return refusal(409, 'an engine is not started from a dashboard page: one serves this page already, and a second would take the model from it. Use the desk widget, or scripts\\cynco-services.ps1 start engine')
  const action = b.action
  if (action === 'stop' && service.pid !== null && service.pid === deps.selfPid) {
    // The stop ends this process, and with it the script that does the stopping. The answer leaves first.
    const name = service.name
    const timer = setTimeout(() => {
      deps.actOnService('stop', name).catch(e => console.log(`[dashboard] windows: the stop of ${name} failed (${e instanceof Error ? e.message : String(e)})`))
    }, deps.selfStopDelayMs ?? 400)
    ;(timer as { unref?: () => void }).unref?.()
    console.log(`[dashboard] windows: stop ${name}, asked from the Windows tab; it is this process`)
    return { status: 200, json: { ok: true, said: `The ${name} is stopping, and this page with it. Start it again with the desk widget, or with scripts\\cynco-services.ps1 start ${name}.`, stopping: true } }
  }
  const done = await deps.actOnService(action, service.name)
  console.log(`[dashboard] windows: ${action} ${service.name}: ${done.lines.join(' | ')}`)
  return { status: done.ok ? 200 : 409, json: done.ok ? { ok: true, said: done.lines.join(' '), ...(await readWindowsView(deps, true)) } : { error: done.lines.join(' ') || `${service.name} was not ${action === 'stop' ? 'stopped' : 'started'}` } }
}

/** What may not be shown of a log: the engine's log carries its tokens and the pairing code at every start. */
const SECRET_LINE = /token|pairing|secret|password|authorization|bearer/i
/** How much of a log's end is read, how many lines are sent, and how long a line may be. */
const LOG_TAIL_BYTES = 64 * 1024
const LOG_TAIL_LINES = 60
const LOG_LINE_CHARS = 400

/** The end of a log as lines a page may show: a line that names a secret is left out whole. Pure. */
export function shownLogLines(text: string): { lines: string[]; left: number } {
  const all = text.split(/\r?\n/).filter(l => l.trim() !== '')
  const kept = all.filter(l => !SECRET_LINE.test(l))
  return { lines: kept.slice(-LOG_TAIL_LINES).map(l => (l.length > LOG_LINE_CHARS ? `${l.slice(0, LOG_LINE_CHARS)}...` : l)), left: all.length - kept.length }
}

/** The last `LOG_TAIL_BYTES` of a file that its service keeps appending to. */
export function readLogTail(path: string): string {
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    const want = Math.min(LOG_TAIL_BYTES, size)
    const buf = Buffer.alloc(want)
    const got = readSync(fd, buf, 0, want, size - want)
    const text = buf.subarray(0, got).toString('utf8')
    // The read may start in the middle of a line: that piece is dropped.
    return size > want ? text.slice(text.indexOf('\n') + 1) : text
  } finally {
    closeSync(fd)
  }
}

/** `GET /api/windows/log?service=<name>`: the end of one service's log. The path is the services table's, never the request's. */
export async function serviceLogApi(deps: WindowsDeps, name: string | null, read: (path: string) => string = readLogTail): Promise<ApiAnswer> {
  if (!name) return refusal(400, 'service must be the name of a service')
  let services: ServiceReading[]
  try { services = (await deps.readServices()).services } catch (e) {
    return refusal(503, `the services could not be read (${e instanceof Error ? e.message : String(e)})`)
  }
  const service = services.find(s => s.name === name)
  if (!service) return refusal(404, `no service named ${name}`)
  if (!service.log) return refusal(404, `${service.name} keeps no log: what it prints goes to its window`)
  let text: string
  try { text = read(service.log) } catch (e) {
    return refusal(404, `${service.log} could not be read (${e instanceof Error ? e.message : String(e)})`)
  }
  const shown = shownLogLines(text)
  return { status: 200, json: { service: service.name, log: service.log, lines: shown.lines, left: shown.left } }
}

// ── The real scripts, for `main.ts` ──

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts')
/** How long one reading is trusted: each is a PowerShell run of a second or more, and the page asks again after every click. */
const READING_TTL_MS = 4_000
/** A script that has not answered by then is given up on. A stop waits ten seconds for a service to say goodbye. */
const SCRIPT_TIMEOUT_MS = 60_000

export type ScriptRun = (script: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>

/** Runs one of the two scripts with no window, and answers what it printed and its exit code. Never rejects for an exit code. */
function runScript(script: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(SCRIPTS, script), ...args],
      { windowsHide: true, timeout: SCRIPT_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        const code = (err as { code?: unknown } | null)?.code
        if (err && typeof code !== 'number') { reject(new Error(`${script} did not run: ${err.message}`)); return }
        resolve({ code: typeof code === 'number' ? code : 0, stdout: String(stdout), stderr: String(stderr) })
      })
  })
}

/**
 * A reading still under way is the reading, however long it takes, and one that was answered is kept for
 * `READING_TTL_MS` from then. `forget` after anything that changes what it would say: the next ask then reads anew,
 * beside one still under way if there is one, whose answer or failure no longer counts. Until F354 the time was
 * counted from the start, so a reading slower than that was started again at each ask of the page (every twenty
 * seconds): three script runs of a minute each stood side by side.
 */
function cached<T>(read: () => Promise<T>): { get: () => Promise<T>; forget: () => void } {
  /** `answeredAt` is null while the reading is under way. */
  let last: { answeredAt: number | null; value: Promise<T> } | null = null
  return {
    get: () => {
      if (last && (last.answeredAt === null || Date.now() - last.answeredAt < READING_TTL_MS)) return last.value
      const mine: { answeredAt: number | null; value: Promise<T> } = { answeredAt: null, value: read() }
      last = mine
      // A reading that failed is not kept: the next ask tries again.
      mine.value.then(() => { mine.answeredAt = Date.now() }, () => { if (last === mine) last = null })
      return mine.value
    },
    forget: () => { last = null },
  }
}

async function readJson<T>(run: ScriptRun, script: string, args: string[]): Promise<T> {
  const r = await run(script, args)
  if (r.code !== 0) throw new Error(`${script} answered exit code ${r.code}: ${(r.stderr || r.stdout).trim().slice(0, 300)}`)
  // Windows PowerShell may put a byte-order mark before what it prints.
  return JSON.parse(r.stdout.replace(/^\uFEFF/, '').trim()) as T
}

/**
 * The real readings and actions, for `main.ts`. Off Windows there is nothing to read, and the page says so.
 *
 * `excludeSelf`: this engine is not the phone engine (the one the task "CynCo headless engine" runs). The services
 * script reads an engine by its command line, which a desk engine started by the TUI shares, so such an engine
 * hands the script its own number to leave out, as `engine/power/siblingEngine.ts` does: without it the page of a
 * desk engine showed that engine as the service, and its Stop ended the desk engine through a kill that runs no
 * exit hook, so the phone engine was not started again (the review of 2026-12-23).
 */
export function liveWindowsDeps(opts: {
  apps: () => { name: string; root: string }[]
  controlRefusal?: () => string | null
  excludeSelf?: boolean
  /** Test seams: the runner of a script, the platform, and this process's number. */
  run?: ScriptRun
  platform?: NodeJS.Platform
  selfPid?: number
}): WindowsDeps {
  const run = opts.run ?? runScript
  const selfPid = opts.selfPid ?? process.pid
  const windows = (opts.platform ?? process.platform) === 'win32'
  const notHere = (): never => { throw new Error('terminal windows and CynCo\'s services are read on Windows only') }
  const exclude = opts.excludeSelf ? ['-ExcludePid', String(selfPid)] : []
  const services = cached(() => (windows ? readJson<{ services: ServiceReading[] }>(run, 'cynco-services.ps1', ['status', '-Json', ...exclude]) : Promise.resolve().then(notHere)))
  const reading = cached(() => (windows ? readJson<WindowsReading>(run, 'cynco-windows.ps1', ['list', '-Json']) : Promise.resolve().then(notHere)))
  const forget = () => { services.forget(); reading.forget() }
  return {
    readServices: services.get,
    readWindows: reading.get,
    actOnWindow: async (action, target) => {
      // Forgotten whether or not the script ran to its end: one ended at its limit may have acted before that.
      const r = await run('cynco-windows.ps1', [action, '-Hwnd', String(target.hwnd), '-ProcessId', String(target.pid), '-Started', target.started]).finally(forget)
      const line = r.stdout.trim().split(/\r?\n/).pop() ?? ''
      return { ok: r.code === 0, line: line || r.stderr.trim().slice(0, 300) || `cynco-windows.ps1 answered exit code ${r.code} and nothing else` }
    },
    actOnService: async (action, name) => {
      // The script's own stop and start, by the service's name: what a terminal runs, and so what the daemon's watch reads as a stop on purpose.
      const r = await run('cynco-services.ps1', [action, name, ...exclude]).finally(forget)
      const lines = r.stdout.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '')
      // The script answers 0 for a service that was not stopped (F318) and says so in its line: the line decides.
      const failed = r.code !== 0 || lines.some(l => /NOT stopped|REFUSED|not registered/.test(l))
      return { ok: !failed, lines: lines.length ? lines : [r.stderr.trim().slice(0, 300) || `cynco-services.ps1 answered exit code ${r.code} and nothing else`] }
    },
    apps: opts.apps,
    home: homedir(),
    repo: join(SCRIPTS, '..'),
    controlRefusal: opts.controlRefusal,
    backup: () => dashboardLine(cyncoHome(), new Date()),
    selfPid,
  }
}
