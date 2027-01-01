// The command lines and file texts of one real task run (scripts/one-task/real-task/commands.mjs). All of them are
// built here and none is sent anywhere. What a shell or Python makes of a text is tried with this PC's own sh and
// Python; what Docker and OpenSSH make of it only a rehearsal on the second machine shows.
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitBash } from '../../engine/apps/gitBash.js'
import * as c from '../one-task/real-task/commands.mjs'

const KEY = 'sk-the-probe-key'
const SHA = 'a'.repeat(64)
const at = { host: 'someone@second-machine', key: 'C:\\keys\\k' }
const names = c.underHome(c.runNames(new Date('2027-01-01T12:00:00.123Z')), '/home/someone')
const logsDir = `${names.scratch}/logs`
const envFile = `${names.scratch}/run.env`
const dirs = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'cynco-real-task-')); dirs.push(d); return d }
const pair = (args, flag) => args[args.indexOf(flag) + 1]

/** Every builder's output, each called with a key wherever it would take one. */
const everything = (key) => ({
  names: Object.values(names),
  sshBase: c.sshBase(at), scpBase: c.scpBase(at),
  tunnel: c.tunnelArgs({ ...at, socketFile: names.socketFile, localPort: 18081, key: at.key }),
  fallback: c.tunnelFallbackArgs({ ...at, remotePort: 18081, localPort: 18081, joinerFile: `${names.scratch}/joiner.py` }),
  joiner: [c.socketJoinerPy({ socketFile: names.socketFile, remotePort: 18081 })],
  layer: [c.layerDockerfile({ baseImage: c.TASK_IMAGE, archiveName: 'r.tar.gz', sha256: SHA })],
  layOut: c.remoteLayOut({ scratch: names.scratch }),
  remoteRemove: c.remoteRemove({ scratch: names.scratch }),
  look: c.remoteLook({ container: names.container, scratch: names.scratch, socketFile: names.socketFile }),
  clear: c.remoteClearSocket({ socketFile: names.socketFile }),
  butLogs: c.remoteRemoveButLogs({ scratch: names.scratch }),
  folders: c.remoteListEarlierFolders({ home: '/home/someone' }),
  wait: c.remoteWaitForSocket({ socketFile: names.socketFile }),
  links: c.remoteDropLinks({ logsDir }),
  build: c.dockerBuild({ image: names.image, contextDir: `${names.scratch}/context` }),
  idle: c.dockerRunIdle({ container: names.container, image: names.image, logsDir, socketDir: names.socketDir }),
  cpRun: c.dockerCpRunFiles({ container: names.container, scratch: names.scratch }).flat(),
  probe: c.dockerProbe({ container: names.container }),
  list: c.dockerListFolder({ container: names.container, workdir: '/app' }),
  run: c.dockerExecRun({ container: names.container, envFile, workdir: '/app' }),
  cpTests: c.dockerCpTests({ container: names.container, testsDir: `${names.scratch}/tests` }),
  grade: c.dockerExecGrade({ container: names.container }),
  remove: c.dockerRemove({ container: names.container }),
  earlier: c.dockerListEarlier(),
  docker: c.leftoverCommands({ image: names.image }),
  inside: [c.inContainerRun({ install: c.INSTALL, taskFile: c.TASK_FILE, logs: c.LOGS })],
  profile: [c.profileYaml()], grader: [c.graderPy()],
  env: [c.envFileText({ key, model: 'm', contextLength: 131072, maxOutputTokens: 65536 })],
})

describe('the names of a run', () => {
  it('carry the time of the run, in a shape Docker takes', () => {
    const n = c.runNames(new Date('2027-01-01T12:00:00.123Z'))
    expect(n.id).toBe('cynco-task-20270101T120000Z')
    expect(n.container).toBe(n.id)
    expect(n.scratch).toBe(`cynco-task-runs/${n.id}`)
    expect(n.socketDir).toBe(`${n.scratch}/sock`)
    expect(n.socketFile).toBe(`${n.socketDir}/model.sock`)
    // A repository name may hold no capital letter; a tag may.
    expect(n.image).toBe(`cynco-one-task-run:${n.id}`)
    expect(n.image.split(':')[0]).toMatch(/^[a-z0-9-]+$/)
  })

  it('two runs a second apart have different names', () => {
    const a = c.runNames(new Date('2027-01-01T12:00:00Z'))
    const b = c.runNames(new Date('2027-01-01T12:00:01Z'))
    for (const k of Object.keys(a)) expect(a[k], k).not.toBe(b[k])
  })

  it('are whole paths once the remote home is known, short enough for a socket file', () => {
    expect(names.socketFile).toBe('/home/someone/cynco-task-runs/cynco-task-20270101T120000Z/sock/model.sock')
    expect(names.socketFile.length).toBeLessThan(108)
    expect(names.container).toBe('cynco-task-20270101T120000Z')
  })
})

describe('what must never be in a command', () => {
  it('the key is in no argument of any command', () => {
    const holding = Object.entries(everything(KEY)).filter(([, v]) => v.join('\n').includes(KEY)).map(([k]) => k)
    expect(holding).toEqual(['env'])
  })

  it('nothing names a solution folder', () => {
    for (const [name, v] of Object.entries(everything(KEY))) expect(v.join('\n').toLowerCase(), name).not.toContain('solution')
  })
})

describe('ssh', () => {
  it('never asks, gives up on a dead link, and names the host last', () => {
    const base = c.sshBase(at)
    expect(base.slice(0, 2)).toEqual(['-i', at.key])
    expect(base.at(-1)).toBe(at.host)
    for (const o of ['BatchMode=yes', 'ConnectTimeout=10', 'ServerAliveInterval=15', 'ServerAliveCountMax=3', 'ExitOnForwardFailure=yes']) {
      expect(base[base.indexOf(o) - 1], o).toBe('-o')
    }
    expect(c.scpBase(at)).not.toContain(at.host)
  })

  it('the tunnel is one socket file there, to the run\'s port on this PC\'s loopback, and no command', () => {
    const t = c.tunnelArgs({ ...at, socketFile: names.socketFile, localPort: 18081 })
    expect(t[0]).toBe('-N')
    expect(pair(t, '-R')).toBe(`${names.socketFile}:127.0.0.1:18081`)
    expect(t.at(-1)).toBe(at.host)
  })

  it('the fallback binds the second machine\'s loopback only and joins the socket file to it', () => {
    const t = c.tunnelFallbackArgs({ ...at, remotePort: 18082, localPort: 18081, joinerFile: '/h/joiner.py' })
    expect(t).not.toContain('-N')
    expect(pair(t, '-R')).toBe('127.0.0.1:18082:127.0.0.1:18081')
    expect(t.slice(-2)).toEqual([at.host, "'python3' '/h/joiner.py'"])
    const py = c.socketJoinerPy({ socketFile: '/h/sock/model.sock', remotePort: 18082 })
    expect(c.remoteClearSocket({ socketFile: '/h/sock/model.sock' })).toEqual(['rm', '-f', '/h/sock/model.sock'])
    // sshd leaves the file of a connection that ended, and a bind on a path that is there fails.
    expect(py).toMatch(/try:\n {4}os\.unlink\("\/h\/sock\/model\.sock"\)\nexcept FileNotFoundError:\n {4}pass\n/)
    expect(py.indexOf('os.unlink(')).toBeLessThan(py.indexOf('door.bind('))
    expect(py).toContain('"/h/sock/model.sock"')
    expect(py).toContain('("127.0.0.1", 18082)')
    const r = spawnSync('python', ['-c', 'import sys; compile(sys.stdin.read(), "joiner", "exec")'], { input: py, encoding: 'utf8', windowsHide: true })
    expect(r.status, r.stderr).toBe(0)
  }, 30_000)

  it('an argument reaches the remote program as it was given, whatever it holds', () => {
    const args = ['a b', `it's "so"`, '$HOME `id` \\ ;', '', c.inContainerRun({ install: c.INSTALL, taskFile: c.TASK_FILE, logs: c.LOGS })]
    const sh = process.platform === 'win32' ? gitBash() : '/bin/sh'
    expect(sh).toBeTruthy()
    // The line goes in on stdin, so that what is tried is the quoting and not this PC's own command line.
    const r = spawnSync(sh, process.platform === 'win32' ? ['--posix'] : [], { input: `${c.shellLine(['printf', '%s\\0', ...args])}\n`, encoding: 'utf8', windowsHide: true })
    expect(r.stdout.split('\0').slice(0, -1), r.stderr).toEqual(args)
  }, 30_000)

  it('a command sent there has an end of its own, so a lost link leaves nothing running for long', () => {
    expect(c.remoteLine(['docker', 'ps'], 30_000)).toBe("'timeout' '-k' '5' '30' 'docker' 'ps'")
    expect(c.remoteLine(['x'], 1)).toContain("'1'")
  })
})

describe('what is removed there and what is looked for', () => {
  const sh = (argv) => {
    const shell = process.platform === 'win32' ? gitBash() : '/bin/sh'
    const r = spawnSync(shell, ['-c', c.shellLine(argv)], { encoding: 'utf8', windowsHide: true })
    expect(r.status, r.stderr).toBe(0)
    return r.stdout
  }

  it('everything of the scratch folder but the logs, tried on a real folder', () => {
    const dir = temp()
    for (const d of ['logs', 'sock', 'tests']) { mkdirSync(join(dir, d)); writeFileSync(join(dir, d, 'f'), 'x') }
    writeFileSync(join(dir, 'run.env'), 'x')
    sh(c.remoteRemoveButLogs({ scratch: dir.replace(/\\/g, '/') }))
    expect(readdirSync(dir)).toEqual(['logs'])
    expect(readdirSync(join(dir, 'logs'))).toEqual(['f'])
  }, 30_000)

  it('folders of earlier runs, where there are some and where none was ever made', () => {
    const dir = temp()
    const home = dir.replace(/\\/g, '/')
    expect(sh(c.remoteListEarlierFolders({ home }))).toBe('')
    mkdirSync(join(dir, 'cynco-task-runs', 'cynco-task-x'), { recursive: true })
    expect(sh(c.remoteListEarlierFolders({ home })).trim()).toBe('cynco-task-x')
  }, 30_000)
})

describe('the image and the container', () => {
  const layer = c.layerDockerfile({ baseImage: c.TASK_IMAGE, archiveName: 'r.tar.gz', sha256: SHA })

  it('the layer holds the board\'s packages and the release, its hash checked before it is unpacked', () => {
    expect(c.TASK_IMAGE).toBe('alexgshaw/fix-git:20260403')
    expect(layer.startsWith(`FROM ${c.TASK_IMAGE}\n`)).toBe(true)
    expect(layer).toContain('ca-certificates curl coreutils tar unzip git bash procps ripgrep')
    expect(layer).toContain('Acquire::Retries=5')
    expect(layer).toContain(`echo "${SHA}  r.tar.gz" | sha256sum --check --strict -`)
    expect(layer.indexOf('sha256sum')).toBeLessThan(layer.indexOf('tar -xzf'))
    expect(layer).toContain('-C /opt/hlb/community/cynco')
    expect(layer).toContain('RUN /opt/hlb/community/cynco/cynco-one-task --version')
  })

  it('the layer keeps the task image\'s own working folder and user', () => {
    expect(layer).not.toMatch(/^\s*(WORKDIR|USER|CMD|ENTRYPOINT)\b/m)
  })

  it('the idle container has no network, one processor, 2g, and is not removed by Docker', () => {
    const run = c.dockerRunIdle({ container: 'x', image: 'i', logsDir: '/h/logs', socketDir: '/h/sock' })
    expect(run.slice(0, 3)).toEqual(['docker', 'run', '-d'])
    expect(pair(run, '--network')).toBe('none')
    expect(pair(run, '--cpus')).toBe('1')
    expect(pair(run, '--memory')).toBe('2g')
    expect(run).not.toContain('--rm')
    // Something has to collect the processes the agent leaves: `sleep` does not.
    expect(run.indexOf('--init')).toBeGreaterThan(-1)
    expect(run.indexOf('--init')).toBeLessThan(run.indexOf('i'))
    expect(run.filter((_, i) => run[i - 1] === '-v')).toEqual(['/h/logs:/logs/agent', '/h/sock:/run/cynco-model'])
    // The main process is `sleep infinity` whatever entrypoint the task's image has.
    expect(pair(run, '--entrypoint')).toBe('sleep')
    expect(run.slice(-2)).toEqual(['i', 'infinity'])
  })

  it('an earlier run is looked for by the start of its name, stopped containers too', () => {
    expect(c.dockerListEarlier()).toEqual(['docker', 'ps', '-a', '--filter', 'name=cynco-task-', '--format', '{{.Names}}'])
    expect(c.dockerRemove({ container: 'x' })).toEqual(['docker', 'rm', '-f', 'x'])
  })
})

describe('the run inside the container', () => {
  const line = c.inContainerRun({ install: c.INSTALL, taskFile: c.TASK_FILE, logs: c.LOGS })

  it('the one command line of the board\'s shape, stopped by itself at 870 s and by the line at 900', () => {
    expect(line).toContain('timeout -k 10 900 sh -c ')
    expect(line).toContain('/opt/hlb/community/cynco/cynco-one-task --timeout-s 870 --transcript /logs/agent/cynco-transcript.jsonl < /tmp/cynco-run/task.md > /logs/agent/cynco.stdout.log 2> /logs/agent/cynco.stderr.log')
  })

  it('run by a real sh: its exit code is the command\'s, after the forwarder listened, which is then ended', () => {
    const sh = process.platform === 'win32' ? gitBash() : '/bin/sh'
    const dir = temp()
    const posix = (p) => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`)
    const install = `${posix(dir)}/install`
    mkdirSync(join(dir, 'install', 'bin'), { recursive: true })
    mkdirSync(join(dir, 'logs'))
    writeFileSync(join(dir, 'task.md'), 'the task\n')
    // Mode 755: off Windows a script without it cannot be started, and the line would end with 126 (seen on CI's Linux).
    writeFileSync(join(dir, 'install', 'cynco-one-task'), '#!/bin/sh\ncat; echo "args $*"; exit 7\n', { mode: 0o755 })
    // In place of the release's Bun: it listens nowhere, and says whether it was handed the key.
    writeFileSync(join(dir, 'install', 'bin', 'bun'), `#!/bin/sh\necho "key=\${LOCALCODE_API_KEY:-none}"\nexec sleep 20\n`, { mode: 0o755 })
    const own = c.inContainerRun({ install, taskFile: `${posix(dir)}/task.md`, logs: `${posix(dir)}/logs`, port: 0 })
    expect(own).toContain('/dev/tcp/127.0.0.1/0')
    // Port 0 is nobody's: the forwarder never answers, and the line says so with its own code.
    const r = spawnSync(sh, ['-c', own.replace(/-lt 100/, '-lt 2')], { encoding: 'utf8', windowsHide: true, timeout: 25_000 })
    expect(r.stdout).toContain(c.STARTED)
    expect(r.status, r.stderr).toBe(c.NO_FORWARDER)
    // With the look answered, the command runs and its code is the line's.
    const ok = spawnSync(sh, ['-c', own.replace(/bash -c '[^']*'/, 'true')], { encoding: 'utf8', windowsHide: true, timeout: 25_000, env: { ...process.env, LOCALCODE_API_KEY: KEY } })
    expect(ok.status, ok.stderr).toBe(7)
    expect(readFileSync(join(dir, 'logs', 'forwarder.log'), 'utf8').trim()).toBe('key=none')
    expect(readFileSync(join(dir, 'logs', 'cynco.stdout.log'), 'utf8')).toBe(`the task\nargs --timeout-s 870 --transcript ${posix(dir)}/logs/cynco-transcript.jsonl\n`)
  }, 60_000)

  it('the run command starts in the task\'s folder with the key from a file, never from the line', () => {
    const run = c.dockerExecRun({ container: 'x', envFile: '/h/run.env', workdir: '/app' })
    expect(run.slice(0, 9)).toEqual(['docker', 'exec', '--env-file', '/h/run.env', '-w', '/app', 'x', 'sh', '-c'])
    expect(run[9]).toBe(line)
    expect(line).toContain('env -u LOCALCODE_API_KEY')
  })

  it('the environment is the board\'s, with this model\'s window and the profile that says what it can do', () => {
    const env = Object.fromEntries(c.envFileText({ key: KEY, model: 'the-model', contextLength: 131072, maxOutputTokens: 65536 })
      .trimEnd().split('\n').map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
    expect(env).toEqual({
      LOCALCODE_PROVIDER: 'openai-compat', LOCALCODE_BASE_URL: 'http://127.0.0.1:8787/v1', LOCALCODE_MODEL: 'the-model',
      LOCALCODE_API_KEY: KEY, LOCALCODE_CONTEXT_LENGTH: '131072', LOCALCODE_MAX_OUTPUT_TOKENS: '65536',
      LOCALCODE_TEMPERATURE: '1', LOCALCODE_PROFILE: 'board', CYNCO_HOME: '/tmp/cynco-home',
    })
    expect(c.profileYaml()).toBe('name: board\nprovider: openai-compat\ncapabilities: { tool_use: native, thinking: native, vision: false }\n')
    expect(c.dockerCpRunFiles({ container: 'x', scratch: '/h' })).toEqual([
      ['docker', 'cp', '/h/run-files/.', 'x:/tmp/cynco-run'], ['docker', 'cp', '/h/cynco-home/.', 'x:/tmp/cynco-home'],
    ])
  })
})

describe('the grader', () => {
  it('the tests go to /tests, whether that folder is there or not', () => {
    expect(c.dockerCpTests({ container: 'x', testsDir: '/h/tests' })).toEqual(['docker', 'cp', '/h/tests/.', 'x:/tests'])
  })

  const run = (files) => {
    const dir = temp()
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    const r = spawnSync('python', ['-B', '-'], { input: c.graderPy(dir.replace(/\\/g, '/')), encoding: 'utf8', windowsHide: true })
    expect(r.status, r.stderr).toBe(0)
    return r.stdout.trim().split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l))
  }

  it('calls each test function and says of each whether it passed', () => {
    expect(run({
      'test_one.py': 'import hashlib\nprint("noise")\ndef helper(): raise Exception()\ndef test_good():\n    print("more noise")\ndef test_bad():\n    assert 1 == 2, "not equal"\ndef test_broken():\n    open("/no/such/file")\n',
      'conftest_like.py': 'def test_never(): pass\n',
    })).toEqual([
      { name: 'test_good', ok: true, error: null },
      { name: 'test_bad', ok: false, error: 'AssertionError: not equal' },
      { name: 'test_broken', ok: false, error: expect.stringContaining('FileNotFoundError') },
    ])
  }, 30_000)

  it('does not guess at what only the official runner can do', () => {
    const lines = run({
      'test_a.py': 'import nothing_of_this_name\ndef test_x(): pass\n',
      'test_b.py': 'def test_param(tmp_path): pass\nasync def test_later(): pass\nclass TestMore:\n    def test_in(self): pass\n',
    })
    expect(lines.map(l => l.ok)).toEqual([null, null, null, null])
    expect(lines[0]).toEqual({ name: 'test_a.py', ok: null, error: expect.stringContaining('could not be imported') })
    expect(lines.slice(1).map(l => [l.name, l.error])).toEqual(['test_param', 'test_later', 'TestMore'].map(n => [n, 'needs the official runner']))
  }, 30_000)
})

describe('redact', () => {
  it('replaces every occurrence of the key, and an empty key changes nothing', () => {
    expect(c.redact(`a ${KEY} b ${KEY}`, KEY)).toBe('a <the key> b <the key>')
    expect(c.redact('text', '')).toBe('text')
  })
})
