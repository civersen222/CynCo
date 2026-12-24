/**
 * engine/dashboard/windowsApi.ts — the terminal windows on this PC and CynCo's services, for the dashboard's
 * Windows tab (F343).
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
 * the read scope, so a paired phone sees it; the buttons, the log and every command line are for a client on this
 * PC only, which `server.ts` decides. Pure of HTTP, like `appsApi.ts`.
 *
 * Why, and what else was possible: docs/decisions/2026-12-23-terminal-windows.md.
 */
import { execFile } from 'child_process'
import { closeSync, fstatSync, openSync, readSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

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
  /** `CynCo`, `Fantasyman`, a project folder's name, `Yours`, `Claude desktop app` or `Not attributed`. */
  whose: string
  what: string
  startedBy: string
  since: string | null
  host: string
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
  /** A reason nothing is stopped or started from this engine's page (an unattended run's), or null. */
  controlRefusal?: () => string | null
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

type Ctx = { services: ServiceReading[]; tasks: WindowsReading['tasks']; apps: { name: string; root: string }[]; home: string; repo: string }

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
    const task = ctx.tasks.find(t => taskRuns(t, c.root))
    return task ? `Task Scheduler, task "${task.name}"` : 'A Windows service'
  }
  if (name === 'windowsterminal.exe') return 'Opened from Windows Terminal'
  if (name === 'explorer.exe') return 'Opened from the desktop, the Start menu or a folder'
  if (c.chain.some(p => lower(p.name) === 'claude.exe')) return 'A Claude session'
  return `Started by ${parent.name}`
}

/** One terminal window as a row. `local`: the client is on this PC, and gets the command line. */
export function classifyWindow(w: WindowReading, ctx: Ctx, local: boolean): WindowRow {
  const first = w.consoles[0]
  if (!first) {
    return {
      hwnd: w.hwnd, target: null, whose: 'Not attributed', since: w.owner?.started ?? null, host: w.host, title: w.title, state: w.state, service: null,
      what: 'The programs in it could not be read: it may run as administrator',
      startedBy: 'Not known', ends: 'Not known: the programs in it could not be read',
    }
  }
  // A Windows Terminal window with several tabs holds several consoles: it is the first one's, and closing it ends them all.
  const kind = classifyConsole(first, ctx)
  const all = w.consoles.flatMap(c => c.clients)
  const tabs = w.consoles.length > 1 ? ` (and ${w.consoles.length - 1} more ${w.consoles.length === 2 ? 'tab' : 'tabs'})` : ''
  const row: WindowRow = {
    hwnd: w.hwnd,
    target: first.root.started ? { pid: first.root.pid, started: first.root.started } : null,
    whose: kind.whose, what: kind.what + tabs, startedBy: startedBy(first, ctx), since: first.root.started,
    host: w.host, title: w.title, state: w.state, service: kind.service?.name ?? null,
    ends: kind.service ? kind.service.ends : `the programs in it: ${countNames(all.map(p => p.name))}`,
  }
  if (local) row.detail = first.root.cmd
  return row
}

/** Every program a program started, at any depth, among the programs the reading names. */
function descendants(pid: number, programs: ProgramReading[]): ProgramReading[] {
  const out: ProgramReading[] = []
  const seen = new Set<number>([pid])
  let grew = true
  while (grew) {
    grew = false
    for (const p of programs) {
      if (p.ppid !== undefined && seen.has(p.ppid) && !seen.has(p.pid)) { seen.add(p.pid); out.push(p); grew = true }
    }
  }
  return out
}

/** The readings as the page's view. Pure. */
export function buildWindowsView(services: ServiceReading[], reading: WindowsReading | null, deps: Pick<WindowsDeps, 'apps' | 'home' | 'repo'>, local: boolean): Pick<WindowsView, 'services' | 'windows' | 'background' | 'unreadable'> {
  const ctx: Ctx = { services, tasks: reading?.tasks ?? [], apps: deps.apps(), home: deps.home, repo: deps.repo }
  const rows = (reading?.windows ?? []).map(w => classifyWindow(w, ctx, local))
  const everyProgram = [...(reading?.windows ?? []).flatMap(w => w.consoles), ...(reading?.background ?? [])].flatMap(c => c.clients)
  const serviceRows = services.map((s): ServiceRow => {
    const remote = s.remote !== null
    const window = rows.find(r => r.service === s.name) ?? null
    const running = countNames(s.pid === null ? [] : descendants(s.pid, everyProgram).map(p => p.name))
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
    windows: rows.filter(r => r.service === null).sort(oldestFirst),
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

export async function readWindowsView(deps: WindowsDeps, local: boolean): Promise<WindowsView> {
  const errors: string[] = []
  const [services, reading] = await Promise.all([
    attempt('The services', deps.readServices, errors),
    attempt('The terminal windows', deps.readWindows, errors),
  ])
  const controlNote = deps.controlRefusal?.() ?? null
  return {
    takenAt: reading?.takenAt ?? null,
    canControl: local && controlNote === null,
    controlNote,
    ...buildWindowsView(services?.services ?? [], reading, deps, local),
    errors,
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
  const note = deps.controlRefusal?.()
  if (note) return refusal(409, note)
  const target = { hwnd: b.hwnd as number, pid: b.pid as number, started: b.started }
  if (b.action === 'close') {
    // A service's window is not closed: closing it would end the service outside its own stop.
    const errors: string[] = []
    const [services, reading] = await Promise.all([attempt('The services', deps.readServices, errors), attempt('The terminal windows', deps.readWindows, errors)])
    if (!services || !reading) return refusal(503, `nothing was closed: ${errors.join('; ')}`)
    const row = buildWindowsView(services.services, reading, deps, true)
    const service = row.services.find(s => s.window?.hwnd === target.hwnd)
    if (service) return refusal(409, `that window is the ${service.name} service's: stop the service instead, which ends it the safe way`)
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
  const note = deps.controlRefusal?.()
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

/** One reading at a time, kept for `READING_TTL_MS`; `forget` after anything that changes what it would say. */
function cached<T>(read: () => Promise<T>): { get: () => Promise<T>; forget: () => void } {
  let last: { at: number; value: Promise<T> } | null = null
  return {
    get: () => {
      if (last && Date.now() - last.at < READING_TTL_MS) return last.value
      const value = read()
      last = { at: Date.now(), value }
      // A reading that failed is not kept: the next ask tries again.
      value.catch(() => { if (last?.value === value) last = null })
      return value
    },
    forget: () => { last = null },
  }
}

async function readJson<T>(script: string, args: string[]): Promise<T> {
  const r = await runScript(script, args)
  if (r.code !== 0) throw new Error(`${script} answered exit code ${r.code}: ${(r.stderr || r.stdout).trim().slice(0, 300)}`)
  // Windows PowerShell may put a byte-order mark before what it prints.
  return JSON.parse(r.stdout.replace(/^\uFEFF/, '').trim()) as T
}

/** The real readings and actions, for `main.ts`. Off Windows there is nothing to read, and the page says so. */
export function liveWindowsDeps(opts: { apps: () => { name: string; root: string }[]; controlRefusal?: () => string | null }): WindowsDeps {
  const windows = process.platform === 'win32'
  const notHere = (): never => { throw new Error('terminal windows and CynCo\'s services are read on Windows only') }
  const services = cached(() => (windows ? readJson<{ services: ServiceReading[] }>('cynco-services.ps1', ['status', '-Json']) : Promise.resolve().then(notHere)))
  const reading = cached(() => (windows ? readJson<WindowsReading>('cynco-windows.ps1', ['list', '-Json']) : Promise.resolve().then(notHere)))
  const forget = () => { services.forget(); reading.forget() }
  return {
    readServices: services.get,
    readWindows: reading.get,
    actOnWindow: async (action, target) => {
      const r = await runScript('cynco-windows.ps1', [action, '-Hwnd', String(target.hwnd), '-ProcessId', String(target.pid), '-Started', target.started])
      forget()
      const line = r.stdout.trim().split(/\r?\n/).pop() ?? ''
      return { ok: r.code === 0, line: line || r.stderr.trim().slice(0, 300) || `cynco-windows.ps1 answered exit code ${r.code} and nothing else` }
    },
    actOnService: async (action, name) => {
      const r = await runScript('cynco-services.ps1', [action, name])
      forget()
      const lines = r.stdout.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '')
      // The script answers 0 for a service that was not stopped (F318) and says so in its line: the line decides.
      const failed = r.code !== 0 || lines.some(l => /NOT stopped|REFUSED|not registered/.test(l))
      return { ok: !failed, lines: lines.length ? lines : [r.stderr.trim().slice(0, 300) || `cynco-services.ps1 answered exit code ${r.code} and nothing else`] }
    },
    apps: opts.apps,
    home: homedir(),
    repo: join(SCRIPTS, '..'),
    controlRefusal: opts.controlRefusal,
    selfPid: process.pid,
  }
}
