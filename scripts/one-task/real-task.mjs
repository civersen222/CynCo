// One real benchmark task through CynCo's one-task command: in the task's own container on a second machine with
// Docker Engine, which has no network, against a model server started on this PC under a claim on the graphics card.
// Run by hand, never by the daemon or a schedule (docs/decisions/2027-01-01-first-real-task.md).
//
//   bun --no-install scripts/one-task/real-task.mjs --host <account@machine> --key <ssh key> --release <archive> --task-dir <folder> [--plan | --rehearse]
//
// --plan prints every step with its commands and what refuses the run now, and starts nothing. --rehearse runs every
// step with a stand-in in the model's place: no card, no claim, no model. Without either the run is real: it holds
// the card, and the owner's chats wait. The result is a folder, <CynCo home>/leaderboard/runs/<date and time>/, whose
// summary.md is one page. What a run does in which order is steps.mjs; its command lines are commands.mjs.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cyncoHome } from '../../engine/paths.js'
import { installKillOnCloseJob } from '../../engine/security/jobObject.js'
import { ARCHIVE } from './build-release.mjs'
import * as cmd from './real-task/commands.mjs'
import { makeEffects, portAnswers } from './real-task/remote.mjs'
import { MODEL_PORT, STEP_NAMES, runFolder, runRealTask } from './real-task/steps.mjs'
import { replySteps, startStandIn } from './stand-in-server.mjs'

const TAG = '[real-task]'
export const USAGE = [
  'usage: bun --no-install scripts/one-task/real-task.mjs --host <account@machine> --key <ssh key>',
  '         --release <archive> --task-dir <folder> [--plan | --rehearse] [--ssh <program>] [--scp <program>]',
  '  Runs one benchmark task through CynCo in a container with no network on a second machine, against a',
  '  model server on this PC. It holds the graphics card, and the owner\'s chats wait, unless it is a rehearsal.',
  '  --host, --key   the second machine and the ssh key for it; or the variables DOORMAN_HOST and DOORMAN_KEY',
  '  --release       the Linux build CI made (cynco-one-task-linux-x64.tar.gz), with its .sha256 beside it',
  '  --task-dir      the task\'s folder; its instruction.md and its tests folder are read, and nothing else',
  '  --plan          print every step, its commands and what refuses the run now; start nothing',
  '  --rehearse      every step with a stand-in in the model\'s place: no card, no model',
  'exit codes:',
  '  0 the run was carried out, graded (passed or failed) and undone; a rehearsal: it passed; --plan: printed',
  '  1 a step or its undo failed, it was stopped, it could not be graded, or the rehearsal did not pass',
  '  2 usage, or refused: nothing was started',
].map(line => `${TAG} ${line}`).join('\n')

/** What the stand-in is given in place of a model server's key. */
export const REHEARSAL_KEY = 'dummy-key-of-the-rehearsal'
const VALUES = { '--host': 'host', '--key': 'key', '--release': 'release', '--task-dir': 'taskDir', '--ssh': 'ssh', '--scp': 'scp' }
const SWITCHES = { '--plan': 'plan', '--rehearse': 'rehearse' }

/** The command line, the second machine from the environment where it is not given; null for one that cannot be read. */
export function parseArgs(argv, env = process.env) {
  if (argv.length === 0) return null
  const args = { host: env.DOORMAN_HOST || undefined, key: env.DOORMAN_KEY || undefined, release: undefined, taskDir: undefined, plan: false, rehearse: false, ssh: 'ssh', scp: 'scp' }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] in SWITCHES) args[SWITCHES[argv[i]]] = true
    else if (argv[i] in VALUES && argv[i + 1] && !argv[i + 1].startsWith('--')) args[VALUES[argv[i]]] = argv[++i]
    else return null
  }
  return args
}

/** A path as the run uses it: whole, because scp is started in another folder than ssh. One that starts at ~ is ssh's own to read. */
const whole = path => path && !path.startsWith('~') ? resolve(path) : path

/** Everything that refuses a run before anything is asked of another machine, one sentence each. */
function refusals({ platform, bun, args, exists }) {
  const { host, key, release, taskDir } = args
  return [
    args.plan && args.rehearse && '--plan starts nothing and --rehearse runs the steps; they cannot be given together',
    platform !== 'win32' && `the model server and the card are on the owner's Windows PC, and this is ${platform}`,
    !bun && 'run it with Bun (bun --no-install scripts/one-task/real-task.mjs): the engine it starts the model server with runs on it',
    !host && 'no second machine is named: give --host or set DOORMAN_HOST',
    !key && 'no ssh key is named: give --key or set DOORMAN_KEY',
    !release ? 'no release is named: give --release, the archive CI made'
      : !exists(release) ? `the release ${release} is not there`
        : !exists(`${release}.sha256`) && `there is no ${release}.sha256 beside the release, so it cannot be checked`,
    !taskDir ? 'no task is named: give --task-dir, the task\'s folder'
      : !exists(join(taskDir, 'instruction.md')) ? `the task folder ${taskDir} has no instruction.md`
        : !exists(join(taskDir, 'tests')) && `the task folder ${taskDir} has no tests folder`,
  ].filter(Boolean)
}
export const refusal = o => refusals(o)[0] ?? null

/** A command as one reads it: quoted only where a shell would need it. */
const shown = argv => argv.map(a => /^[\w@%+=:,./\\{}$<>~-]+$/.test(a) ? a : `'${a}'`).join(' ')

/** The whole run as text, from the builders the run itself uses. It starts nothing and holds no key. */
export function planText({ host = '<account@machine>', key = '<ssh key>', releaseArchive = '<release archive>', releaseSha256 = '<its SHA-256>', taskDir = '<task folder>', now, home, refusals: why }) {
  const n = cmd.underHome(cmd.runNames(now), '$HOME')
  const there = (...commands) => commands.map(c => `there: ${shown(c)}`)
  const copied = (from, to) => `copy: ${from} to ${to}`
  const envFile = `${n.scratch}/run.env`
  const steps = {
    'refuse-early': [`here: the release's SHA-256 is ${releaseSha256}; nothing answers on port ${MODEL_PORT}`, ...there(['docker', 'version'], cmd.dockerListEarlier(), cmd.remoteListEarlierFolders({ home: '$HOME' }))],
    'lay-out': [...there(cmd.remoteLayOut({ scratch: n.scratch })),
      copied(releaseArchive, `${n.scratch}/context/${ARCHIVE}`), copied(join(taskDir, 'instruction.md'), `${n.scratch}/run-files/task.md`), copied(join(taskDir, 'tests'), `${n.scratch}/tests`),
      'written there: the Dockerfile below, the forwarder, the profile that says what the model can do',
      ...cmd.layerDockerfile({ baseImage: cmd.TASK_IMAGE, archiveName: ARCHIVE, sha256: releaseSha256 }).trimEnd().split('\n').map(l => `  ${l}`)],
    'make-image': [...there(cmd.dockerBuild({ image: n.image, contextDir: `${n.scratch}/context` })), 'the one step that uses the internet, and the one that downloads'],
    'start-container': there(cmd.dockerRunIdle({ container: n.container, image: n.image, logsDir: `${n.scratch}/logs`, socketDir: n.socketDir }),
      ...cmd.dockerCpRunFiles({ container: n.container, scratch: n.scratch }), cmd.dockerProbe({ container: n.container })),
    'take-card-and-start-model': ['here: claim the graphics card in gpu-busy.json (leaderboard-task, at most 40 minutes)', `here: start the profile qwen4-nvfp4's model server on 127.0.0.1:${MODEL_PORT}, with a key made for this start`,
      'in a rehearsal: neither; a stand-in server on a free port of this PC\'s loopback'],
    'open-tunnel': [...there(cmd.remoteClearSocket({ socketFile: n.socketFile })), `here: ssh ${shown(cmd.tunnelArgs({ host, key, socketFile: n.socketFile, localPort: MODEL_PORT }))}`, 'if that makes no socket file: a port on the second machine\'s own loopback, with a socket file joined to it'],
    'run-task': ['written there, for the owner of the account only and deleted as soon as the command has started: the environment file with the key', ...there(cmd.dockerExecRun({ container: n.container, envFile, workdir: '<the image\'s own folder>' }))],
    grade: [...there(cmd.dockerCpTests({ container: n.container, testsDir: `${n.scratch}/tests` }), cmd.dockerExecGrade({ container: n.container })), 'the task\'s own test functions, called directly; the official runner needs the internet'],
    collect: [copied(`${n.scratch}/logs`, runFolder(home, now)), 'a file that holds the key is not kept'],
    'write-summary': [`after the undo, also when a step failed: ${join(runFolder(home, now), 'summary.md')}`],
  }
  return [
    `${TAG} the plan of one run; nothing is started`,
    '',
    why.length ? 'What refuses it now:' : 'Nothing refuses it now, as far as this PC can tell.',
    ...why.map(w => `- ${w}`),
    'Not looked at: whether the second machine and its Docker answer, and whether the card is free. The run looks itself.',
    '',
    'What it downloads, each on the owner\'s yes:',
    '- to this PC, before the run: the release CI made, about 56 MB (CynCo, AGPL-3.0, with the Bun runtime, MIT, and its packages)',
    `- on the second machine: the task's image ${cmd.TASK_IMAGE} from Docker Hub, 155.7 MB (the benchmark is Apache-2.0), and the Debian packages of one layer, about 25 MB`,
    '',
    'What it holds: the graphics card, about 20 minutes and at most 40 minutes. The owner\'s chats wait meanwhile, and a mission must not be dispatched during it: its start ends the model servers it finds.',
    '',
    ...STEP_NAMES.flatMap((name, i) => [`${i + 1}. ${name}`, ...steps[name].map(l => `   ${l}`)]),
    '',
    'Undone in reverse on every way out: the tunnel closed, the model server stopped, the card given back, and there:',
    ...there(cmd.dockerRemove({ container: n.container }), cmd.remoteRemove({ scratch: n.scratch })).map(l => `   ${l}`),
    `What stays there is Docker's cached images; these remove them: ${cmd.leftoverCommands({ image: n.image }).join(' and ')}`,
  ].join('\n')
}

/** The stand-in model server as the model of a rehearsal. Its script leaves the task unsolved, and its background command ends by itself. */
async function startRehearsalModel(start) {
  const server = await start({
    key: REHEARSAL_KEY,
    steps: replySteps({
      makeFile: 'printf "rehearsal\\n" > rehearsal.txt', word: 'rehearsal', grepPath: 'rehearsal.txt',
      writePath: 'rehearsal-answer.txt', writeText: 'rehearsal', background: 'sleep 5',
    }),
  })
  return { key: () => REHEARSAL_KEY, port: server.port, ended: new Promise(() => {}), stop: () => server.close(), release: () => {} }
}

export async function main(argv, deps = {}) {
  // A key deps does not have is the production default; a test's deps has every key.
  const pick = (key, real) => { const v = deps[key]; return v === undefined ? real : v }
  // Bound now: while a model server runs, console.log goes to its log file.
  const print = pick('print', console.log.bind(console))
  const given = parseArgs(argv, pick('env', process.env))
  if (!given) { print(USAGE); return 2 }
  const args = { ...given, key: whole(given.key), release: whole(given.release), taskDir: whole(given.taskDir) }
  const home = pick('home', cyncoHome())
  const now = pick('now', () => new Date())()
  const why = refusals({ platform: pick('platform', process.platform), bun: pick('bun', process.versions.bun), args, exists: existsSync })

  let releaseSha256
  if (args.release && existsSync(`${args.release}.sha256`)) {
    releaseSha256 = /^[0-9a-f]{64}\b/.exec(readFileSync(`${args.release}.sha256`, 'utf8'))?.[0]
    if (!releaseSha256) why.push(`${args.release}.sha256 holds no SHA-256`)
  }
  if (args.plan && !args.rehearse) {
    if (await pick('portAnswers', portAnswers)(MODEL_PORT)) why.push(`something already answers on port ${MODEL_PORT} of this PC, which is the run's own`)
    print(planText({ host: args.host, key: args.key, releaseArchive: args.release, releaseSha256, taskDir: args.taskDir, now, home, refusals: why }))
    return 0
  }
  if (why.length) { print(`${TAG} REFUSED: ${why[0]}`); return 2 }

  const stop = new AbortController()
  const signals = pick('signals', process)
  const handlers = ['SIGINT', 'SIGTERM', 'SIGHUP'].map(name => [name, () => {
    if (stop.signal.aborted) return
    print(`${TAG} ${name}: stopping, and undoing what was done; this can take a few minutes`)
    stop.abort()
  }])
  for (const [name, handler] of handlers) signals.on(name, handler)
  try {
    // A crash or a closed window takes ssh, the tunnel and the model server with it (F131).
    const job = await pick('installJob', installKillOnCloseJob)()
    if (!job.installed) print(`${TAG} no kill-on-close job (${job.reason}); the run goes on`)

    const folder = runFolder(home, now)
    const serverLog = (line) => {
      mkdirSync(folder, { recursive: true })
      appendFileSync(join(folder, 'model-server.log'), `${line}\n`)
    }
    // card.mjs brings the engine's model start with it, so it is loaded for a real run only.
    const startModelServer = pick('startModelServer', async o => (await import('./real-task/card.mjs')).startModelServer(o))
    const standIn = pick('startStandIn', startStandIn)
    // Nothing that ssh or the tunnel says is printed before the key is taken out of it.
    let key = ''
    const startModel = args.rehearse ? () => startRehearsalModel(standIn) : ({ signal }) => startModelServer({ port: MODEL_PORT, signal, deps: { log: serverLog } })
    const effects = {
      ...pick('makeEffects', makeEffects)({ host: args.host, key: args.key, ssh: args.ssh, scp: args.scp, log: line => print(cmd.redact(`${TAG} ${line}`, key)) }),
      startModel: async (o) => {
        const model = await startModel(o)
        key = model.key()
        return model
      },
    }
    const r = await pick('runRealTask', runRealTask)(effects, {
      mode: args.rehearse ? 'rehearse' : 'real', host: args.host, key: args.key, releaseArchive: args.release, releaseSha256, taskDir: args.taskDir,
      home, now, signal: stop.signal, log: print,
    })
    return r.exitCode
  } finally {
    for (const [name, handler] of handlers) signals.off(name, handler)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => process.exit(code), (e) => {
    console.error(`${TAG} failed: ${e?.stack ?? e}`)
    process.exit(1)
  })
}
