// Every command line and file text of one real task run (scripts/one-task/real-task.mjs), and nothing else: pure
// functions, so that what will be sent to the second machine can be read and tested without it.
//
// Commands for the second machine are arrays of arguments; `remoteLine` is the one place that makes a shell line of
// them. The model server's key is in one text only, `envFileText`.
import { runCommand, runEnv } from '../container-check.mjs'
import { bunFlags } from '../launcher.mjs'

/** The task's published image, the one the board's own framework uses. */
export const TASK_IMAGE = 'alexgshaw/fix-git:20260403'
/** Where the board installs a community harness, and where the release goes here. */
export const INSTALL = '/opt/hlb/community/cynco'
/** The two folders mounted into the container. */
export const LOGS = '/logs/agent'
export const SOCKET_MOUNT = '/run/cynco-model'
/** What the run itself needs in the container; outside the task's folder. */
export const RUN_FILES = '/tmp/cynco-run'
export const TASK_FILE = `${RUN_FILES}/task.md`
/** The board's meter, which the forwarder stands in for. */
export const METER_PORT = 8787
const PACKAGES = 'ca-certificates curl coreutils tar unzip git bash procps ripgrep'
const NAME_START = 'cynco-task-'
/** The folder of all runs' scratch folders, in the remote account's home. */
const RUNS = 'cynco-task-runs'
/** CynCo stops itself here, thirty seconds before the task's own limit, so that its last transcript line is written. */
const OWN_LIMIT_S = 870
export const TASK_LIMIT_S = 900
/** The first thing the run's line prints: the command has started, so the file with the key is no longer needed. */
export const STARTED = '[real-task] the run command started'
/** The run line's exit code when the forwarder did not listen. */
export const NO_FORWARDER = 97

/** The names of one run. `scratch`, `socketDir` and `socketFile` are relative to the remote account's home. */
export function runNames(now) {
  const id = `${NAME_START}${now.toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '')}`
  const scratch = `${RUNS}/${id}`
  const socketDir = `${scratch}/sock`
  // The id is the image's tag: a repository name may hold no capital letter.
  return { id, container: id, scratch, socketDir, socketFile: `${socketDir}/model.sock`, image: `cynco-one-task-run:${id}` }
}

/** The same names with whole paths: Docker mounts and sshd's socket files take no relative one. */
export function underHome(names, home) {
  const at = (path) => `${home.replace(/\/+$/, '')}/${path}`
  return { ...names, scratch: at(names.scratch), socketDir: at(names.socketDir), socketFile: at(names.socketFile) }
}

// ---- ssh ----

const sshOptions = (key) => ['-i', key, ...[
  'BatchMode=yes', 'ConnectTimeout=10', 'ServerAliveInterval=15', 'ServerAliveCountMax=3', 'ExitOnForwardFailure=yes',
].flatMap(o => ['-o', o])]

/** What every ssh call starts with; the host is last, so a command may follow. */
export const sshBase = ({ host, key }) => [...sshOptions(key), host]

/** What every scp call starts with; its two paths follow. */
export const scpBase = ({ key }) => ['-q', '-r', ...sshOptions(key)]

/** One argument as a POSIX shell reads it back unchanged. */
const quoted = (arg) => `'${String(arg).replace(/'/g, `'\\''`)}'`
export const shellLine = (argv) => argv.map(quoted).join(' ')

/** The line ssh is given for a command: it ends by itself there, also when the link to this PC is gone. */
export const remoteLine = (argv, timeoutMs) => shellLine(['timeout', '-k', '5', String(Math.max(1, Math.ceil(timeoutMs / 1000))), ...argv])

/** The tunnel: one socket file on the second machine, carried to the model server on this PC's loopback. */
export const tunnelArgs = ({ host, key, socketFile, localPort }) =>
  ['-N', '-R', `${socketFile}:127.0.0.1:${localPort}`, ...sshBase({ host, key })]

/**
 * The tunnel for an ssh that cannot ask for a socket file: a port on the second machine's own loopback, and in the
 * same connection the program that joins a socket file to it (`socketJoinerPy`).
 */
export const tunnelFallbackArgs = ({ host, key, remotePort, localPort, joinerFile }) =>
  ['-R', `127.0.0.1:${remotePort}:127.0.0.1:${localPort}`, ...sshBase({ host, key }), shellLine(['python3', joinerFile])]

/** Joins a socket file to a loopback port. It ends when its standard input does, which is when the ssh that started it is gone. */
export const socketJoinerPy = ({ socketFile, remotePort }) => `import os, socket, sys, threading

def pipe(a, b):
    try:
        while True:
            data = a.recv(65536)
            if not data:
                break
            b.sendall(data)
    except OSError:
        pass
    try:
        b.shutdown(socket.SHUT_WR)
    except OSError:
        pass

def serve(client):
    try:
        model = socket.create_connection(("127.0.0.1", ${remotePort}))
    except OSError as e:
        print("the forwarded port did not answer: %s" % e, file=sys.stderr, flush=True)
        client.close()
        return
    back = threading.Thread(target=pipe, args=(model, client), daemon=True)
    back.start()
    pipe(client, model)
    back.join()
    client.close()
    model.close()

def until_ssh_ends():
    sys.stdin.buffer.read()
    os._exit(0)

threading.Thread(target=until_ssh_ends, daemon=True).start()
try:
    os.unlink(${JSON.stringify(socketFile)})
except FileNotFoundError:
    pass
door = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
door.bind(${JSON.stringify(socketFile)})
door.listen(16)
while True:
    client, _ = door.accept()
    threading.Thread(target=serve, args=(client,), daemon=True).start()
`

// ---- the second machine's scratch folder ----

const script = (text, ...args) => ['sh', '-c', text, 'sh', ...args]

/** The run's folders. Nobody else may look into the scratch folder; what is mounted into the container is open to its user. */
export const remoteLayOut = ({ scratch }) => script(
  'umask 077 && mkdir -p "$1/context" "$1/sock" && umask 022 && mkdir "$1/logs" "$1/run-files" "$1/cynco-home" "$1/cynco-home/profiles" && chmod 777 "$1/logs"', scratch)

/** Remove the run's scratch folder, and the folder of all runs when it is empty. */
export const remoteRemove = ({ scratch }) => script('rm -rf "$1" && { rmdir "$(dirname "$1")" 2>/dev/null || true; }', scratch)

/** Remove everything of the scratch folder but the logs, when those could not be brought back. */
export const remoteRemoveButLogs = ({ scratch }) => ['find', scratch, '-mindepth', '1', '-maxdepth', '1', '!', '-name', 'logs', '-exec', 'rm', '-rf', '{}', '+']

/** The scratch folders that are there, by name; `isRunName` says which are a run's. None when no run was ever made. */
export const remoteListEarlierFolders = ({ home }) => script('[ ! -d "$1" ] || ls -1A "$1"', runsFolder(home))
export const runsFolder = (home) => `${home.replace(/\/+$/, '')}/${RUNS}`

/** sshd leaves the socket file of a connection that ended: it goes before a tunnel is opened, so that what the wait finds is the new one. */
export const remoteClearSocket = ({ socketFile }) => ['rm', '-f', socketFile]

/** Wait up to twenty seconds for the tunnel's socket file. */
export const remoteWaitForSocket = ({ socketFile }) => script(
  'i=0; while [ $i -lt 20 ]; do [ -S "$1" ] && exit 0; sleep 1; i=$((i+1)); done; exit 1', socketFile)

/** Take links out of the logs folder before it is copied: a link made in the container would be followed on the host. */
export const remoteDropLinks = ({ logsDir }) => ['find', logsDir, '-type', 'l', '-delete']

/**
 * What of a run is still there, one line each, and last the word `looked`: without that word nothing was learned. The
 * folder is looked for by its path, the container by its whole name.
 */
export const remoteLook = ({ container, scratch, socketFile }) => script(
  'names=$(docker ps -a --format "{{.Names}}") || exit 1; printf "%s\\n" "$names" | grep -Fqx -- "$1" && echo "container $1"; '
  + '[ -e "$2" ] && echo "folder $2"; [ -e "$3" ] && echo "socket $3"; echo looked', container, scratch, socketFile)

// ---- docker, on the second machine ----

/** One layer on the task's image: the system packages the board's manifest may name, and the release. Nothing else of the image is changed. */
export const layerDockerfile = ({ baseImage, archiveName, sha256 }) => `FROM ${baseImage}
RUN apt-get -o Acquire::Retries=5 update \\
  && apt-get -o Acquire::Retries=5 install -y --no-install-recommends ${PACKAGES} \\
  && rm -rf /var/lib/apt/lists/*
COPY ${archiveName} /tmp/cynco-release/
RUN cd /tmp/cynco-release \\
  && echo "${sha256}  ${archiveName}" | sha256sum --check --strict - \\
  && mkdir -p ${INSTALL} \\
  && tar -xzf ${archiveName} -C ${INSTALL} \\
  && rm -rf /tmp/cynco-release
RUN ${INSTALL}/cynco-one-task --version
`

export const dockerBuild = ({ image, contextDir }) => ['docker', 'build', '-t', image, contextDir]

/**
 * The container, doing nothing: no network at all, the task's own limits, and `sleep infinity` as its main process
 * whatever entrypoint the image has. `--init` puts Docker's own init before it, which collects the processes the
 * agent's work leaves behind; `sleep` would not. Docker does not remove the container; the run's undo does.
 */
export const dockerRunIdle = ({ container, image, logsDir, socketDir }) => ['docker', 'run', '-d', '--init', '--name', container,
  '--network', 'none', '--cpus', '1', '--memory', '2g',
  '-v', `${logsDir}:${LOGS}`, '-v', `${socketDir}:${SOCKET_MOUNT}`,
  '--entrypoint', 'sleep', image, 'infinity']

/** The task's text and the forwarder, and CynCo's home with the profile in it. The `/.` copies a folder's contents, whether the target is there or not. */
export const dockerCpRunFiles = ({ container, scratch }) => [
  ['docker', 'cp', `${scratch}/run-files/.`, `${container}:${RUN_FILES}`],
  ['docker', 'cp', `${scratch}/cynco-home/.`, `${container}:${runEnv({ port: METER_PORT, key: '' }).CYNCO_HOME}`],
]

/** Where the task's commands run, and whether the grader has a Python, asked before the card is taken. */
export const dockerProbe = ({ container }) => ['docker', 'exec', container, 'sh', '-c',
  'echo "workdir=$(pwd)"; echo "python3=$(command -v python3)"']

/** Every path in the task's folder but the inside of .git, for what the run left there. */
export const dockerListFolder = ({ container, workdir }) => ['docker', 'exec', '-w', workdir, container, 'sh', '-c',
  'find . -path "*/.git/*" -prune -o -print | LC_ALL=C sort | head -n 5000']

export const dockerExecRun = ({ container, envFile, workdir }) => ['docker', 'exec', '--env-file', envFile, '-w', workdir, container,
  'sh', '-c', inContainerRun({ install: INSTALL, taskFile: TASK_FILE, logs: LOGS })]

export const dockerCpTests = ({ container, testsDir }) => ['docker', 'cp', `${testsDir}/.`, `${container}:/tests`]

/** The grader comes in on standard input, so that it is not in the container while CynCo works. */
export const dockerExecGrade = ({ container }) => ['docker', 'exec', '-i', container, 'timeout', '-k', '5', '240', 'python3', '-B', '-']

export const dockerRemove = ({ container }) => ['docker', 'rm', '-f', container]

/** Containers whose name holds the start of a run's; `isRunName` says which of them are one. */
export const dockerListEarlier = () => ['docker', 'ps', '-a', '--filter', `name=${NAME_START}`, '--format', '{{.Names}}']
export const isRunName = (name) => name.startsWith(NAME_START)

/** The two commands that remove what Docker keeps after a run. */
export const leftoverCommands = ({ image }) => [`docker image rm ${image} ${TASK_IMAGE}`, 'docker builder prune']

/**
 * The run, as one line for the container's sh: start the forwarder, wait until the meter's address takes a connection,
 * then the one command of the board's shape, whose exit code is the line's. `timeout` ends the command's own process
 * group at the task's limit (124, or 137 when it had to be killed), because ending `docker exec` from outside ends
 * nothing inside.
 */
export function inContainerRun({ install, taskFile, logs, port = METER_PORT }) {
  const bun = [`${install}/bin/bun`, ...bunFlags(install)].join(' ')
  const command = runCommand({ install, taskFile, logs }).replace('/cynco-one-task ', name => `${name}--timeout-s ${OWN_LIMIT_S} `)
  return [
    `echo "${STARTED}"`,
    `env -u LOCALCODE_API_KEY ${bun} ${RUN_FILES}/forwarder.mjs --listen ${port} --socket ${SOCKET_MOUNT}/model.sock --record ${logs}/requests.jsonl > ${logs}/forwarder.log 2>&1 & forwarder=$!`,
    `i=0; until bash -c ': < /dev/tcp/127.0.0.1/${port}' 2>/dev/null; do i=$((i+1)); [ $i -lt 100 ] || { echo "the forwarder did not listen"; exit ${NO_FORWARDER}; }; sleep 0.2; done`,
    `timeout -k 10 ${TASK_LIMIT_S} sh -c '${command}'; code=$?; kill $forwarder 2>/dev/null; exit $code`,
  ].join('\n')
}

// ---- the texts ----

/** What the model can do, which the capability table does not know by this model's name. */
export const profileYaml = () => 'name: board\nprovider: openai-compat\ncapabilities: { tool_use: native, thinking: native, vision: false }\n'

/** The run's environment, for `docker exec --env-file`. The one text that holds the key. */
export function envFileText({ key, model, contextLength, maxOutputTokens }) {
  const env = {
    ...runEnv({ port: METER_PORT, key }),
    LOCALCODE_MODEL: model,
    LOCALCODE_PROFILE: 'board',
    LOCALCODE_CONTEXT_LENGTH: String(contextLength),
    LOCALCODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens),
    LOCALCODE_TEMPERATURE: '1',
  }
  return Object.entries(env).map(([name, value]) => `${name}=${value}\n`).join('')
}

/**
 * The task's own test functions, called without the official runner, which would have to be installed from the
 * internet. One JSON line each. What only that runner can do (a function that takes a fixture, a class, a file that
 * does not import) is `ok: null`, never a pass and never a failure.
 */
export const graderPy = (testsDir = '/tests') => `import contextlib, glob, importlib.util, inspect, json, os, sys

tests = ${JSON.stringify(testsDir)}
sys.path.insert(0, tests)

def say(name, ok, error=None):
    print(json.dumps({"name": name, "ok": ok, "error": error}), flush=True)

def told(e):
    return ("%s: %s" % (type(e).__name__, e))[:500]

for path in sorted(glob.glob(os.path.join(tests, "test_*.py"))):
    file = os.path.basename(path)
    try:
        spec = importlib.util.spec_from_file_location(file[:-3], path)
        module = importlib.util.module_from_spec(spec)
        with contextlib.redirect_stdout(sys.stderr):
            spec.loader.exec_module(module)
    except BaseException as e:
        say(file, None, "could not be imported: " + told(e))
        continue
    for name, thing in list(vars(module).items()):
        if inspect.isclass(thing) and name.startswith("Test"):
            say(name, None, "needs the official runner")
        if not name.startswith("test_") or not callable(thing):
            continue
        if inspect.iscoroutinefunction(thing) or inspect.signature(thing).parameters:
            say(name, None, "needs the official runner")
            continue
        try:
            with contextlib.redirect_stdout(sys.stderr):
                thing()
        except BaseException as e:
            say(name, False, told(e))
        else:
            say(name, True)
`

/** `text` without the key. Every line that is printed or written passes through this. */
export const redact = (text, key) => key ? String(text).split(key).join('<the key>') : String(text)
