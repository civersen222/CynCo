/**
 * engine/night/run.ts: the night shift by hand, and the process a night job runs in.
 *
 *   bun --no-install engine/night/run.ts --status                     what the gate reads now and whether it would start a job
 *   bun --no-install engine/night/run.ts --job security-watch --print  run the job now, whatever the gate says; print its notice, write nothing
 *   bun --no-install engine/night/run.ts --job security-watch          run the job and keep what it found (what the daemon's night shift starts)
 *   bun --no-install engine/night/run.ts --packages                    ask OSV about the packages this checkout names (npm run audit:packages; CI runs it); reads nothing of this PC
 *
 * Exit codes: 0 done, 1 the job failed (`--packages`: a known hole, or OSV could not be asked), 2 a bad command line.
 */
import { cpus } from 'node:os'
import { cyncoHome } from '../paths.js'
import { CPU_WINDOW_MS, CpuMeter, LOOK_MS, dashboardUrlOf, inWindow, liveReaders, nightOf, quietVerdict, readQuiet } from './gate.js'
import { NIGHT_JOBS, runNamedJob } from './jobs.js'
import { holeGroups } from './security/model.js'
import { readPackages } from './security/packages.js'
import { REPO_ROOT, isDue, loadShiftState, nightShiftMode, shiftFile } from './shift.js'

const USAGE = 'usage: bun --no-install engine/night/run.ts --status | --job <id> [--print] | --packages'
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

async function status(): Promise<number> {
  const home = cyncoHome()
  const now = new Date()
  const mode = nightShiftMode()
  const state = loadShiftState(home, now, line => console.log(line))
  console.log(`night shift: LOCALCODE_NIGHT_SHIFT is ${mode}${mode === 'offline' ? ' (the jobs run; nothing is asked outside this PC)' : ''}`)
  console.log(`state file: ${shiftFile(home)}`)
  console.log(`now ${now.toLocaleString()}: ${inWindow(now) ? 'inside' : 'outside'} the window (00:00 to 06:30), night of ${nightOf(now)}`)
  for (const j of NIGHT_JOBS) {
    const r = state.jobs[j.id]
    const off = j.enabled?.({ home: cyncoHome(), env: process.env }) ?? null
    if (off) { console.log(`job ${j.id}: off (${off})`); continue }
    console.log(`job ${j.id}: ${isDue(j, r, now) ? 'due' : 'not due'}; last start ${r?.lastStartAt ?? 'never'}, ended ${r?.lastEnd ?? '-'}${r?.lastLine ? ` (${r.lastLine})` : ''}; last finished run ${r?.lastDoneAt ?? 'never'}`)
    const held = r?.held?.at(-1)
    if (held) console.log(`  last held on the night of ${held.night}: ${held.why.join('; ')}`)
  }
  console.log(`measuring the processor for ${CPU_WINDOW_MS / 1000} s, as the gate does before a start...`)
  const meter = new CpuMeter()
  for (let t = 0; t < CPU_WINDOW_MS; t += LOOK_MS) { meter.sample(); await new Promise(r => setTimeout(r, LOOK_MS)) }
  const readings = await readQuiet(liveReaders({ home, dashboardUrl: dashboardUrlOf() }), meter)
  const v = quietVerdict(readings, { cpuCount: cpus().length })
  console.log(`input: ${readings.idleS === null ? 'cannot be read' : `${Math.round(readings.idleS)} s since the last`}`)
  console.log(`engine at ${dashboardUrlOf()}: ${readings.engineOpen === null ? 'answers, and what is open cannot be read' : `${readings.engineOpen} open`}`)
  console.log(`daemon one-shots (counted inside the daemon only): ${readings.daemonOpen}`)
  console.log(`gpu-busy.json: ${readings.gpuClaim ?? 'no claim'}`)
  console.log(`open integrity baselines: ${readings.openBaselines ?? 'cannot be listed'}`)
  console.log(`processor over the last minute: ${readings.cpuPct === null ? 'not measured' : `${readings.cpuPct.toFixed(1)}% busy`}`)
  console.log(`quiet: ${v.quiet ? 'yes' : `no (${v.why.join('; ')})`}`)
  const due = NIGHT_JOBS.find(j => (j.enabled?.({ home: cyncoHome(), env: process.env }) ?? null) === null && isDue(j, state.jobs[j.id], now))
  const would = mode !== 'off' && inWindow(now) && v.quiet && due
  console.log(would ? `the gate would start ${due.id} now` : `the gate would start nothing now: ${mode === 'off' ? 'the night shift is off' : !inWindow(now) ? 'outside the window' : !due ? 'no job is due tonight' : 'the PC is not quiet'}`)
  return 0
}

async function job(id: string, dry: boolean): Promise<number> {
  const t0 = Date.now()
  const cpu0 = process.cpuUsage()
  try {
    const r = await runNamedJob(id, { home: cyncoHome(), root: REPO_ROOT, dry, offline: nightShiftMode() === 'offline' })
    if (dry && r.notice) {
      console.log(`${r.notice.title}\n\n${r.notice.body}\n`)
      if (r.notice.question) console.log(`${r.notice.question.text}\n${r.notice.question.answers.map(a => `[ ${a.label} ]`).join('  ')}\n`)
    }
    const cpu = process.cpuUsage(cpu0)
    console.log(`[${id}] ${r.line} (${((Date.now() - t0) / 1000).toFixed(1)} s, this process ${((cpu.user + cpu.system) / 1000).toFixed(0)} ms of processor)`)
    return 0
  } catch (e) {
    console.log(`[${id}] not finished: ${errorText(e)}`)
    return 1
  }
}

const PACKAGE_TRIES = 3

/**
 * The security watch's package look-up, asked when the code changes instead of the night after (F333). A look-up that
 * cannot be made is asked again twice and then fails: an unanswered question is not a pass. Returns the exit code.
 */
export async function packagesCheck(o: { root: string; fetchImpl: typeof fetch; log: (line: string) => void; waitMs?: number }): Promise<number> {
  for (let left = PACKAGE_TRIES - 1; ; left--) {
    const r = await readPackages({ root: o.root, fetchImpl: o.fetchImpl, offline: false, log: o.log })
    if (r.ok) {
      const { asked, holes, unpinned } = r.value
      const groups = holeGroups(holes)
      for (const g of groups) o.log(`- ${g}`)
      if (unpinned.length) o.log(`not asked, only a range of versions is written down: ${unpinned.join(', ')}`)
      o.log(`${asked} package versions asked at OSV: ${groups.length ? `${groups.length} with known holes. Update them in this change (docs/POST-CHANGE-VERIFICATION.md, item 7)` : 'no known hole'}`)
      return groups.length ? 1 : 0
    }
    if (left === 0) {
      o.log(`the packages were not checked: ${r.why}`)
      return 1
    }
    await new Promise(done => setTimeout(done, o.waitMs ?? 5000))
  }
}

if (import.meta.main) {
  const argv = process.argv.slice(2)
  const at = argv.indexOf('--job')
  const run = argv.includes('--status') ? status() : argv.includes('--packages') ? packagesCheck({ root: REPO_ROOT, fetchImpl: fetch, log: line => console.log(line) }) : at >= 0 && argv[at + 1] ? job(argv[at + 1]!, argv.includes('--print')) : (console.log(USAGE), Promise.resolve(2))
  run.then(code => process.exit(code), e => { console.log(`[night] ${errorText(e)}`); process.exit(1) })
}
