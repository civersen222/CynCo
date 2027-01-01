// The command of a real task run (scripts/one-task/real-task.mjs) and its real effects
// (scripts/one-task/real-task/remote.mjs). No ssh, scp or Docker is started: a process is a double, or this very
// Node in ssh's place, and the run itself is a double in the cases that reach it.
import { afterAll, describe, expect, it } from 'vitest'
import { spawn as realSpawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { REHEARSAL_KEY, USAGE, main, parseArgs, planText, refusal } from '../one-task/real-task.mjs'
import { makeEffects, portAnswers } from '../one-task/real-task/remote.mjs'
import { STEP_NAMES, runFolder } from '../one-task/real-task/steps.mjs'

const dirs = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'cynco-real-task-')); dirs.push(d); return d }
const SHA = 'd'.repeat(64)
const NOW = new Date('2027-01-01T12:00:00Z')
const NO_ENV = {}
const KEY_FILE = resolve('keys', 'k')

/** A release and a task folder on disk; a solution folder beside the tests, which nothing may read. */
function laid() {
  const dir = temp()
  const release = join(dir, 'cynco-one-task-linux-x64.tar.gz')
  writeFileSync(release, 'the archive')
  writeFileSync(`${release}.sha256`, `${SHA}  cynco-one-task-linux-x64.tar.gz\n`)
  const taskDir = join(dir, 'fix-git')
  mkdirSync(join(taskDir, 'tests'), { recursive: true })
  mkdirSync(join(taskDir, 'solution'))
  writeFileSync(join(taskDir, 'instruction.md'), 'Find it.\n')
  writeFileSync(join(taskDir, 'tests', 'test_outputs.py'), 'def test_found(): pass\n')
  return { dir, release, taskDir, argv: ['--host', 'someone@second-machine', '--key', KEY_FILE, '--release', release, '--task-dir', taskDir] }
}
const boom = name => () => { throw new Error(`${name} was called`) }
/** Doubles of everything `main` reaches; a dependency that was not given is an error, never the real one. */
function deps(over = {}) {
  const said = []
  const d = {
    print: line => said.push(line), env: NO_ENV, platform: 'win32', bun: '1.3.13', home: 'C:/scratch-home', now: () => NOW, signals: new EventEmitter(),
    installJob: async () => ({ installed: true, reason: 'a double' }), portAnswers: async () => false,
    makeEffects: boom('makeEffects'), startModelServer: boom('startModelServer'), startStandIn: boom('startStandIn'), runRealTask: boom('runRealTask'), ...over,
  }
  return { said, signals: d.signals, deps: new Proxy(d, { get: (t, k) => { if (typeof k === 'string' && !(k in t)) throw new Error(`deps.${k} was read but this test did not give it`); return t[k] } }) }
}

describe('the command line', () => {
  it('takes its values, and the second machine from the variables the deploy script uses', () => {
    expect(parseArgs(['--host', 'h', '--key', 'k', '--release', 'r', '--task-dir', 't', '--rehearse', '--ssh', 's', '--scp', 'c'], NO_ENV))
      .toEqual({ host: 'h', key: 'k', release: 'r', taskDir: 't', plan: false, rehearse: true, ssh: 's', scp: 'c' })
    expect(parseArgs(['--plan'], { DOORMAN_HOST: 'eh', DOORMAN_KEY: 'ek' })).toMatchObject({ host: 'eh', key: 'ek', plan: true, ssh: 'ssh', scp: 'scp' })
  })

  it('a word it does not know, a value that is missing and no word at all print the usage and exit 2', async () => {
    for (const argv of [['--what'], ['--host'], ['--host', '--key'], ['x'], []]) {
      const d = deps()
      expect(await main(argv, d.deps)).toBe(2)
      expect(d.said).toEqual([USAGE])
    }
  })
})

describe('refusals', () => {
  const l = laid()
  const args = (more = {}) => ({ ...parseArgs(l.argv, NO_ENV), ...more })
  const why = (more = {}) => refusal({ platform: 'win32', bun: '1.3.13', args: args(), exists: existsSync, ...more })

  it('none when everything is there', () => expect(why()).toBeNull())

  const cases = [
    ['not Windows', { platform: 'linux' }, 'this is linux'],
    ['not Bun', { bun: undefined }, 'run it with Bun'],
    ['no host', { args: args({ host: undefined }) }, 'DOORMAN_HOST'],
    ['no key', { args: args({ key: undefined }) }, 'DOORMAN_KEY'],
    ['no release', { args: args({ release: undefined }) }, '--release'],
    ['a release that is not there', { args: args({ release: join(l.dir, 'none.tar.gz') }) }, 'none.tar.gz'],
    ['no hash beside it', { exists: p => !p.endsWith('.sha256') }, '.sha256'],
    ['no task folder', { args: args({ taskDir: undefined }) }, '--task-dir'],
    ['no instruction.md', { exists: p => !p.endsWith('instruction.md') }, 'instruction.md'],
    ['no tests', { exists: p => !p.endsWith('tests') }, 'tests'],
    ['a plan and a rehearsal together', { args: args({ plan: true, rehearse: true }) }, 'together'],
  ]
  for (const [name, more, words] of cases) {
    it(name, () => {
      expect(why(more)).toContain(words)
      expect(why(more)).not.toContain('\n')
    })
  }

  it('the command says it, starts nothing and exits 2', async () => {
    const d = deps({ platform: 'linux' })
    expect(await main(l.argv, d.deps)).toBe(2)
    expect(d.said).toEqual([expect.stringMatching(/^\[real-task\] REFUSED: .*this is linux/)])
    const h = deps()
    writeFileSync(`${l.release}.sha256`, 'not a hash\n')
    expect(await main(l.argv, h.deps)).toBe(2)
    expect(h.said[0]).toContain('no SHA-256')
    writeFileSync(`${l.release}.sha256`, `${SHA}  x\n`)
  })
})

describe('--plan', () => {
  it('starts nothing, and names both downloads, the port and what the run holds', async () => {
    const l = laid()
    const d = deps()
    expect(await main(['--plan', ...l.argv], d.deps)).toBe(0)
    const text = d.said.join('\n')
    for (const part of ['18081', 'alexgshaw/fix-git:20260403', '155.7 MB', '56 MB', '25 MB', 'qwen4-nvfp4', '40 minutes', 'mission must not be dispatched', '--network none', SHA]) expect(text).toContain(part)
    expect(text).toContain('Nothing refuses it now')
    expect(text.toLowerCase()).not.toContain('solution')
  })

  it('names every refusal that applies now, and still exits 0', async () => {
    const d = deps({ portAnswers: async () => true })
    expect(await main(['--plan'], d.deps)).toBe(0)
    const text = d.said.join('\n')
    for (const part of ['DOORMAN_HOST', 'DOORMAN_KEY', '--release', '--task-dir', 'already answers on port 18081']) expect(text).toContain(part)
  })

  it('holds no key', () => {
    const text = planText({ host: 'h', key: 'C:\\keys\\k', releaseArchive: 'r', releaseSha256: SHA, taskDir: 't', now: NOW, home: 'C:/h', refusals: [] })
    // The one line for a model server's key says where it goes, and the env file is shown by its name only.
    expect(text).not.toContain('LOCALCODE_API_KEY=')
    expect(text).not.toContain(REHEARSAL_KEY)
  })

  it('lists the steps in the order the runner does them', () => {
    const text = planText({ now: NOW, home: 'C:/h', refusals: [] })
    expect([...text.matchAll(/^\d+\. ([\w-]+)/gm)].map(m => m[1])).toEqual(STEP_NAMES)
  })
})

describe('the paths it is given', () => {
  it('are made whole, because scp starts in another folder than ssh; one that starts at ~ is ssh\'s to read', async () => {
    const l = laid()
    const near = p => relative(process.cwd(), p)
    let made
    let opts
    const d = () => deps({ makeEffects: (o) => { made = o; return {} }, runRealTask: async (_e, o) => { opts = o; return { exitCode: 0 } } }).deps
    const argv = key => ['--host', 'h', '--key', key, '--release', near(l.release), '--task-dir', near(l.taskDir)]
    expect(near(l.release)).not.toBe(l.release)
    await main(argv(join('keys', 'k')), d())
    expect(made.key).toBe(resolve('keys', 'k'))
    expect(opts).toMatchObject({ key: resolve('keys', 'k'), releaseArchive: l.release, taskDir: l.taskDir })
    await main(argv('~/.ssh/k'), d())
    expect(made.key).toBe('~/.ssh/k')
  })
})

describe('a run', () => {
  it('hands the runner what it was given, and its exit code on', async () => {
    const l = laid()
    let got
    const made = []
    const d = deps({ makeEffects: (o) => { made.push(o); return { portAnswers: 'the effects' } }, runRealTask: async (effects, opts) => { got = { effects, opts }; return { exitCode: 1, steps: [], summaryPath: 's' } } })
    expect(await main([...l.argv, '--ssh', 'my-ssh'], d.deps)).toBe(1)
    expect(made[0]).toMatchObject({ host: 'someone@second-machine', key: KEY_FILE, ssh: 'my-ssh', scp: 'scp' })
    expect(got.opts).toMatchObject({ mode: 'real', releaseArchive: l.release, releaseSha256: SHA, taskDir: l.taskDir, home: 'C:/scratch-home', now: NOW })
    expect(got.effects.portAnswers).toBe('the effects')
  })

  it('a real one starts the model server, whose lines go to a file of the run', async () => {
    const l = laid()
    const home = temp()
    const signal = new AbortController().signal
    let asked
    let tunnelSays
    const server = { key: () => 'the-servers-key' }
    const d = deps({
      home, makeEffects: (o) => { tunnelSays = o.log; return {} },
      startModelServer: async (o) => { asked = o; o.deps.log('[llama-server] up'); return server },
      runRealTask: async (effects) => { expect(await effects.startModel({ signal, timeoutMs: 1 })).toBe(server); tunnelSays('debug: the-servers-key'); return { exitCode: 0 } },
    })
    expect(await main(l.argv, d.deps)).toBe(0)
    expect(asked.signal).toBe(signal)
    expect(asked.port).toBe(18081)
    expect(d.said).toEqual(['[real-task] debug: <the key>'])
    expect(readFileSync(join(runFolder(home, NOW), 'model-server.log'), 'utf8')).toBe('[llama-server] up\n')
  })

  it('rehearse wires the stand-in and takes no card', async () => {
    const l = laid()
    let server
    let mode
    const closed = []
    const d = deps({
      makeEffects: () => ({}),
      startStandIn: async (o) => { server = o; return { port: 50001, close: async () => closed.push('closed') } },
      runRealTask: async (effects, opts) => {
        mode = opts.mode
        const m = await effects.startModel({})
        expect([m.key(), m.port]).toEqual([REHEARSAL_KEY, 50001])
        await m.stop()
        m.release()
        return { exitCode: 0 }
      },
    })
    expect(await main(['--rehearse', ...l.argv], d.deps)).toBe(0)
    expect(mode).toBe('rehearse')
    expect(closed).toEqual(['closed'])
    expect(server).toMatchObject({ key: REHEARSAL_KEY })
    // Port 0, a free one: nothing named it.
    expect(server.port ?? 0).toBe(0)
    expect(server.steps.map(s => s.tool)).toEqual(['Bash', 'Grep', 'Write', 'Bash', undefined])
    expect(server.steps[0].args.command).toContain('> rehearsal.txt')
    expect(server.steps[3].args.command).toBe('sleep 5')
  })

  it('Ctrl+C and SIGTERM stop it through the runner\'s own undo, said once, and the handlers are taken off again', async () => {
    for (const name of ['SIGINT', 'SIGTERM']) {
      const d = deps({ makeEffects: () => ({}), runRealTask: async (_e, opts) => { d.signals.emit(name); d.signals.emit(name); expect(opts.signal.aborted).toBe(true); return { exitCode: 1 } } })
      expect(await main(laid().argv, d.deps)).toBe(1)
      expect(d.said.filter(s => s.includes(name))).toHaveLength(1)
      expect(d.signals.listenerCount(name)).toBe(0)
    }
  })
})

describe('the real effects', () => {
  /** A process that was never started: it records how it was asked for, and answers as `act` says. */
  function fakes(act = child => child.emit('close', 0)) {
    const started = []
    const startProcess = (program, args, options) => {
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => { child.killed = true; setImmediate(() => child.emit('close', null)) } })
      let input = ''
      child.stdin.on('data', (d) => { input += d })
      started.push({ program, args, options, child, input: () => input })
      setTimeout(() => act(child), 5)
      return child
    }
    return { started, effects: makeEffects({ host: 'h', key: 'k', log: () => {}, startProcess }) }
  }
  /** This Node in ssh's place, running `code`. */
  const asNode = code => makeEffects({ host: 'h', key: 'k', log: () => {}, startProcess: (_p, _a, o) => realSpawn(process.execPath, ['-e', code], o) })
  const o = { timeoutMs: 5_000 }

  it('a file\'s text goes in on standard input, never as an argument, and a file for the owner only is never open to others', async () => {
    const { started, effects } = fakes()
    await effects.remoteWriteFile('/h/run.env', 'NAME=the-secret\n', { mode: '600', ...o })
    expect(started[0].args.join(' ')).not.toContain('the-secret')
    expect(started[0].input()).toBe('NAME=the-secret\n')
    expect(started[0].args.at(-1)).toMatch(/umask 077.*cat > .*chmod/)
    expect(started[0].args.at(-1)).toContain("'/h/run.env' '600'")
  })

  it('no window, and ssh\'s own options before the host', async () => {
    const { started, effects } = fakes()
    await effects.remoteExec(['docker', 'ps'], o)
    expect(started[0].options.windowsHide).toBe(true)
    expect(started[0].program).toBe('ssh')
    expect(started[0].args.slice(-2)).toEqual(['h', "'timeout' '-k' '5' '5' 'docker' 'ps'"])
  })

  it('copies start in the folder on this PC, so that no drive letter is read as a host', async () => {
    const { started, effects } = fakes()
    const dir = temp()
    await effects.remoteCopyTo(join(dir, 'a.gz'), '/h/b.gz', o)
    await effects.remoteCopyFrom('/h/logs', join(dir, 'run'), o)
    expect(started.map(s => [s.program, s.options.cwd, s.args.slice(-2)])).toEqual([
      ['scp', dir, ['./a.gz', 'h:/h/b.gz']], ['scp', join(dir, 'run'), ['h:/h/logs', '.']],
    ])
    expect(existsSync(join(dir, 'run'))).toBe(true)
    await expect(fakes((c) => { c.stderr.write('lost connection'); setImmediate(() => c.emit('close', 1)) }).effects.remoteCopyTo(join(dir, 'a'), '/b', o)).rejects.toThrow('lost connection')
  })

  it('a command\'s output, code and input are the process\'s own', async () => {
    const heard = []
    const r = await asNode('process.stdin.on("data", d => process.stdout.write("got " + d)).on("end", () => { console.error("bad"); process.exitCode = 3 })')
      .remoteExec(['x'], { ...o, stdin: 'hello', onOutput: t => heard.push(t) })
    expect(r).toEqual({ code: 3, stdout: 'got hello', stderr: expect.stringContaining('bad') })
    expect(heard.join('')).toBe('got hello')
  })

  it('a command that hangs is ended at its time, and one that is stopped is ended then', async () => {
    const began = performance.now()
    await expect(asNode('setInterval(() => {}, 1000)').remoteExec(['x'], { timeoutMs: 200 })).rejects.toThrow('did not finish in')
    const stop = new AbortController()
    const asked = asNode('setInterval(() => {}, 1000)').remoteExec(['x'], { ...o, signal: stop.signal })
    setTimeout(() => stop.abort(new Error('stopped by hand')), 100)
    await expect(asked).rejects.toThrow('stopped by hand')
    expect(performance.now() - began).toBeLessThan(4_000)
    const { started, effects } = fakes(() => {})
    await expect(effects.remoteExec(['x'], { timeoutMs: 20 })).rejects.toThrow()
    expect(started[0].child.killed).toBe(true)
  }, 20_000)

  it('a program that is not there is an error and not a crash', async () => {
    const effects = makeEffects({ host: 'h', key: 'k', log: () => {}, ssh: join(temp(), 'no-ssh.exe') })
    await expect(effects.remoteExec(['x'], o)).rejects.toThrow('ENOENT')
    expect(await effects.openTunnel(['-N']).closed).not.toBe(0)
  })

  it('the tunnel stays until it is closed, and says when it ends by itself', async () => {
    const { started, effects } = fakes(() => {})
    const t = effects.openTunnel(['-N', '-R', 'x', 'h'])
    expect(started[0].args).toEqual(['-N', '-R', 'x', 'h'])
    await t.close()
    expect(started[0].child.killed).toBe(true)
    expect(await fakes(c => c.emit('close', 255)).effects.openTunnel([]).closed).toBe(255)
  })

  it('files of this PC: what is not there is null, a folder is read whole, a hash is the file\'s', async () => {
    const { effects } = fakes()
    const dir = temp()
    await effects.writeLocal(join(dir, 'a', 'b.txt'), 'x')
    expect(await effects.readLocal(join(dir, 'a', 'b.txt'))).toBe('x')
    expect(await effects.readLocal(join(dir, 'none'))).toBeNull()
    expect(await effects.listLocal(dir)).toEqual([join(dir, 'a', 'b.txt')])
    expect(await effects.listLocal(join(dir, 'none'))).toEqual([])
    expect(await effects.sha256Local(join(dir, 'a', 'b.txt'))).toBe('2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881')
    await effects.removeLocal(join(dir, 'a', 'b.txt'))
    expect(existsSync(join(dir, 'a', 'b.txt'))).toBe(false)
  })

  it('a port something holds answers, and a free one does not', async () => {
    const server = createServer()
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()
    expect(await portAnswers(port)).toBe(true)
    await new Promise(r => server.close(r))
    expect(await portAnswers(port)).toBe(false)
  })
})
