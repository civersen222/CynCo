// The order of a real task run, its undo and its ends (scripts/one-task/real-task/steps.mjs), with every effect a
// double that writes down what it was asked. Nothing here reaches another machine, Docker, a model or the card.
import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { LIMITS, STEP_NAMES, runFolder, runRealTask } from '../one-task/real-task/steps.mjs'
import { NO_FORWARDER, STARTED } from '../one-task/real-task/commands.mjs'

const KEY = 'sk-the-probe-key'
const SHA = 'b'.repeat(64)
const NOW = new Date('2027-01-01T12:00:00Z')
const ID = 'cynco-task-20270101T120000Z'
const SCRATCH = `/home/someone/cynco-task-runs/${ID}`
const TASK_DIR = join('C:/', 'tasks', 'fix-git')
const HOME = join('C:/', 'scratch-home')
const FOLDER = runFolder(HOME, NOW)
const never = () => new Promise(() => {})

const TRANSCRIPT = `${JSON.stringify({ type: 'one-task.start' })}\n${JSON.stringify({ type: 'one-task.end', exitCode: 0, reason: null })}\n`
const played = { n: 1, listener: 'meter', method: 'POST', path: '/v1/chat/completions', bearer: 'present', body: { messages: Array.from({ length: 4 }, (_, i) => ({ role: 'tool', tool_call_id: `c${i}`, content: 'ok' })) } }
const LOGS = {
  'cynco-transcript.jsonl': TRANSCRIPT, 'cynco.stdout.log': '[one-task] finished\n', 'cynco.stderr.log': '', 'forwarder.log': '',
  'requests.jsonl': `${JSON.stringify(played)}\n${JSON.stringify({ answerTo: 1, status: 200 })}\n`,
}

/** What a call to the second machine is, in a word or two. */
function nameOf(argv) {
  const line = argv.join(' ')
  const names = [
    [/^pwd$/, 'pwd'], [/^docker version/, 'docker version'], [/^docker ps -a --filter/, 'list earlier'], [/^sh -c umask/, 'make folders'], [/^sh -c \[ ! -d/, 'list earlier folders'], [/^rm -f .*model\.sock/, 'clear socket'],
    [/^docker build/, 'build'], [/^docker run/, 'run container'], [/^docker cp \S+run-files/, 'cp run files'], [/^docker cp \S+cynco-home/, 'cp home'],
    [/^docker exec \S+ sh -c echo "workdir/, 'probe'], [/find \. -path/, 'list folder'], [/^sh -c i=0/, 'wait for socket'],
    [/^docker exec --env-file/, 'exec run'], [/^rm -f .*run\.env/, 'rm env file'], [/^docker cp \S+tests/, 'cp tests'], [/python3 -B -$/, 'exec grade'],
    [/^find .* -type l -delete/, 'drop links'], [/^docker rm -f/, 'rm container'], [/^sh -c rm -rf/, 'rm folder'], [/^find .* ! -name logs -exec rm/, 'rm all but logs'], [/^sh -c names=/, 'look'],
  ]
  return names.find(([re]) => re.test(line))?.[1] ?? `UNKNOWN: ${line}`
}

/**
 * The doubles. `on` overrides one call by its name: a function given `{ signal }`, whose answer is used. Everything
 * else answers as a run that goes well would be answered.
 */
function doubles(on = {}) {
  const calls = []
  const args = []
  const local = new Map([
    [join(TASK_DIR, 'instruction.md'), 'Find the lost commit.\r\n'],
    [join(TASK_DIR, 'tests', 'test_outputs.py'), 'import hashlib\ndef test_found():\n    pass\n'],
    [join(TASK_DIR, 'tests', 'test.sh'), 'pytest'],
  ])
  const good = {
    pwd: '/home/someone\n', 'docker version': '29.1.3\n', 'list earlier': '', probe: 'workdir=/app\npython3=/usr/bin/python3\n',
    'list folder': '.\n./repo\n', 'exec run': `${STARTED}\n`, 'exec grade': '{"name":"test_found","ok":false,"error":"AssertionError: no"}\n', look: 'looked\n',
  }
  const call = async (name, more = {}, otherwise = () => undefined) => {
    calls.push(name)
    args.push(JSON.stringify({ name, ...more, signal: undefined, onOutput: undefined }))
    return on[name] ? on[name](more) : otherwise()
  }
  const ends = {}
  const effects = {
    remoteExec: (argv, o) => call(nameOf(argv), { argv, ...o }, () => {
      const stdout = good[nameOf(argv)] ?? ''
      o.onOutput?.(stdout)
      return { code: 0, stdout, stderr: '' }
    }),
    remoteCopyTo: (from, to, o) => call(`copy ${to.split('/').at(-1)}`, { from, to, ...o }),
    remoteCopyFrom: (from, to, o) => call('copy back', { from, to, ...o }, () => { for (const [n, t] of Object.entries({ ...LOGS, ...on.logs })) local.set(join(to, 'logs', n), t) }),
    remoteWriteFile: async (path, text, o) => {
      calls.push(`write ${path.split('/').at(-1)}`)
      // The env file's text is the one place the key belongs, so it is not among what is searched.
      args.push(JSON.stringify({ path, mode: o.mode, text: path.endsWith('run.env') ? '(the env file)' : text }))
      if (path.endsWith('run.env')) effects.envFile = { text, mode: o.mode }
      return on[`write ${path.split('/').at(-1)}`]?.(o)
    },
    openTunnel: (argv) => {
      const way = argv.includes('-N') ? 'tunnel' : 'fallback tunnel'
      calls.push(`open ${way}`)
      args.push(JSON.stringify(argv))
      const closed = on[`open ${way}`]?.(argv) ?? new Promise((r) => { ends.tunnel = r })
      return { closed, close: async () => { calls.push(`close ${way}`); await on['close tunnel']?.() } }
    },
    startModel: (o) => call('start model', o, () => ({
      key: () => KEY, port: 18081, ended: new Promise((r) => { ends.model = r }),
      stop: async () => { calls.push('stop model'); await on['stop model']?.() }, release: () => { calls.push('release card') },
    })),
    portAnswers: async () => on['port answers'] ?? false,
    sha256Local: async () => on.sha ?? SHA,
    readLocal: async path => local.get(path) ?? null,
    listLocal: async dir => [...local.keys()].filter(p => p.startsWith(dir)),
    removeLocal: async (path) => { calls.push(`drop ${path.split(/[\\/]/).at(-1)}`); local.delete(path) },
    writeLocal: async (path, text) => { calls.push(`keep ${path.split(/[\\/]/).at(-1)}`); on[`keep ${path.split(/[\\/]/).at(-1)}`]?.(path); local.set(path, text) },
  }
  return { effects, calls, args, local, ends }
}

async function go(on = {}, opts = {}) {
  const d = doubles(on)
  const log = []
  const stop = new AbortController()
  on.ready?.({ ...d, stop })
  const r = await runRealTask(d.effects, {
    mode: 'real', host: 'someone@second-machine', key: 'C:\\keys\\k', releaseArchive: 'C:\\r\\cynco-one-task-linux-x64.tar.gz', releaseSha256: SHA,
    taskDir: TASK_DIR, home: HOME, now: NOW, signal: stop.signal, log: l => log.push(l), undoPauseMs: 0, ...opts,
  })
  const at = Object.fromEntries(r.steps.map(s => [s.name, s]))
  return { ...r, ...d, log, at, summary: d.local.get(join(FOLDER, 'summary.md')) ?? '' }
}
const UNDO = ['close tunnel', 'stop model', 'release card', 'rm container', 'rm folder', 'look']
const KEPT = UNDO.map(c => c === 'rm folder' ? 'rm all but logs' : c)
/** The undo's calls in the order they came, from the first of them on, without what is saved on the way. */
const undoOf = calls => calls.filter(c => UNDO.includes(c) || KEPT.includes(c))

/** For each step: the call that stands for it, and what has to be undone when it goes wrong, in order. */
const AT = [
  ['refuse-early', 'docker version', []],
  ['lay-out', 'make folders', ['rm folder', 'look']],
  ['make-image', 'build', ['rm folder', 'look']],
  ['start-container', 'run container', ['rm container', 'rm folder', 'look']],
  ['take-card-and-start-model', 'start model', ['rm container', 'rm folder', 'look']],
  ['open-tunnel', 'wait for socket', ['close tunnel', 'stop model', 'release card', 'rm container', 'rm folder', 'look']],
  ['run-task', 'exec run', UNDO],
  ['grade', 'exec grade', UNDO],
  // The logs did not come at all, so they are not removed there.
  ['collect', 'copy back', KEPT],
]

describe('a run that goes well', () => {
  it('does the steps in order, undoes them in reverse, and writes the summary last', async () => {
    const r = await go()
    expect(r.calls).toEqual([
      'pwd', 'docker version', 'list earlier', 'list earlier folders',
      'make folders', 'copy cynco-one-task-linux-x64.tar.gz', 'write Dockerfile', 'write task.md', 'write forwarder.mjs', 'write board.yaml', 'copy tests',
      'build', 'run container', 'cp run files', 'cp home', 'probe', 'list folder',
      'start model', 'clear socket', 'open tunnel', 'wait for socket',
      'write run.env', 'exec run', 'rm env file',
      'list folder', 'cp tests', 'exec grade',
      'drop links', 'copy back', 'keep folder-after.txt', 'keep grader.jsonl',
      'close tunnel', 'stop model', 'release card', 'rm container', 'rm folder', 'look', 'keep summary.md',
    ])
    expect(r.exitCode).toBe(0)
    expect(r.steps.map(s => s.name)).toEqual(STEP_NAMES)
    expect(r.steps.every(s => s.fault === null)).toBe(true)
    expect(r.at['lay-out']).toMatchObject({ state: 'undone', undo: 'ran' })
    expect(r.summaryPath).toBe(join(FOLDER, 'summary.md'))
    expect(r.summary.split('\n')[0]).toBe('# Finished')
    expect(r.summary).toContain('**Failed**')
  })

  it('the card is taken after the image is built and the container started', async () => {
    const { calls } = await go()
    expect(calls.indexOf('build')).toBeLessThan(calls.indexOf('run container'))
    expect(calls.indexOf('probe')).toBeLessThan(calls.indexOf('start model'))
  })

  it('CynCo never meets the tests: they enter the container after its command has ended', async () => {
    let inside = true
    const r = await go({ 'exec run': async (o) => { o.onOutput(STARTED); await 0; inside = false; return { code: 0, stdout: STARTED, stderr: '' } }, 'cp tests': () => { expect(inside).toBe(false); return { code: 0, stdout: '', stderr: '' } } })
    expect(r.calls.indexOf('cp tests')).toBeGreaterThan(r.calls.indexOf('exec run'))
  })

  it('the time the card is held, every step at its limit, stays under the claim of forty minutes', () => {
    const held = ['take-card-and-start-model', 'open-tunnel', 'run-task', 'grade', 'collect'].reduce((n, s) => n + LIMITS[s], 0)
    expect(held).toBeLessThan(38 * 60_000)
    expect(LIMITS['run-task']).toBeGreaterThan(900_000 + 30_000)
  })

  it('the task\'s text goes as it is written, with line ends a Linux machine knows', async () => {
    const r = await go()
    expect(r.args.find(a => a.includes('task.md'))).toContain('"text":"Find the lost commit.\\n"')
    expect(r.args.join('\n')).not.toContain('solution')
  })
})

/** How long the undo waits for what never answers: a start, and the logs. */
const GIVE_UP = { startWait: 20, rescue: 20 }

describe('a step that goes wrong', () => {
  for (const [step, call, undo] of AT) {
    it(`a failure at ${step} undoes what was done, in reverse, and writes the summary`, async () => {
      const r = await go({ [call]: () => { throw new Error('it broke') } })
      expect(r.at[step]).toMatchObject({ state: 'failed', fault: expect.stringContaining('it broke') })
      expect(undoOf(r.calls)).toEqual(undo)
      expect(r.steps.slice(STEP_NAMES.indexOf(step) + 1, -1).every(s => s.state === 'skipped')).toBe(true)
      expect(r.at['write-summary'].state).toBe('done')
      expect(r.summary.split('\n')[0]).toBe(`# Stopped at ${step}`)
      expect(r.exitCode).toBe(step === 'refuse-early' ? 2 : 1)
    })

    it(`a stop at ${step} is a failure at that step`, async () => {
      const on = { [call]: () => { on.stop.abort(); return never() }, ready: ({ stop }) => { on.stop = stop } }
      const r = await go(on, { limits: GIVE_UP })
      expect(r.at[step]).toMatchObject({ state: 'failed', fault: expect.stringMatching(/^stopped by hand/) })
      expect(undoOf(r.calls)).toEqual(undo)
      expect(r.summary.split('\n')[0]).toBe(`# Stopped at ${step}`)
      expect(r.exitCode).toBe(1)
    })

    it(`${step} ends at its limit when a call never settles`, async () => {
      const r = await go({ [call]: never }, { limits: { [step]: 30, ...GIVE_UP } })
      expect(r.at[step]).toMatchObject({ state: 'failed', fault: expect.stringContaining('did not finish in') })
      expect(undoOf(r.calls)).toEqual(undo)
    })
  }

  it('a stop between two steps starts nothing more', async () => {
    const on = { 'exec grade': () => { on.stop.abort(); return { code: 0, stdout: '', stderr: '' } }, ready: ({ stop }) => { on.stop = stop } }
    const r = await go(on)
    expect(r.steps.find(s => s.state === 'failed').fault).toBe('stopped by hand')
    // Before the first step: nothing at all is asked of the second machine.
    const before = await go({ ready: ({ stop }) => stop.abort() })
    expect(before.calls).toEqual(['keep summary.md'])
    expect(before.exitCode).toBe(1)
  })

  it('a command that answers with an error fails its step, in the command\'s own words', async () => {
    const r = await go({ build: () => ({ code: 1, stdout: '', stderr: 'step 2\nno space left on device\n' }) })
    expect(r.at['make-image'].fault).toContain('no space left on device')
  })

  it('a model that comes up after its step was given up is stopped and the card given back', async () => {
    const on = {}
    on['start model'] = ({ signal }) => new Promise((r) => {
      signal.addEventListener('abort', () => setTimeout(() => r({ key: () => KEY, port: 1, ended: never(), stop: async () => { on.calls.push('stop model') }, release: () => on.calls.push('release card') }), 20))
    })
    on.ready = ({ calls }) => { on.calls = calls }
    const r = await go(on, { limits: { 'take-card-and-start-model': 20 } })
    expect(undoOf(r.calls)).toEqual(['stop model', 'release card', 'rm container', 'rm folder', 'look'])
  })

  it('the card is given back although the server does not stop', async () => {
    const r = await go({ 'stop model': () => { throw new Error('will not stop') } })
    expect(r.calls).toContain('release card')
    expect(r.at['take-card-and-start-model']).toMatchObject({ undo: 'failed', fault: expect.stringContaining('will not stop') })
    expect(r.calls).toContain('rm container')
    expect(r.exitCode).toBe(1)
  })

  it('an undo over a link that is down is tried again, and what stays is named', async () => {
    let tries = 0
    const back = await go({ 'rm container': () => { if (++tries < 3) throw new Error('no route'); return { code: 0, stdout: '', stderr: '' } } })
    expect(tries).toBe(3)
    expect(back.exitCode).toBe(0)
    const gone = await go({ 'rm container': () => { throw new Error('no route') }, look: () => { throw new Error('no route') } })
    expect(gone.at['start-container']).toMatchObject({ undo: 'failed', fault: expect.stringContaining('no route') })
    expect(gone.calls).toContain('rm folder')
    expect(gone.summary).toContain('could not be looked at')
    expect(gone.exitCode).toBe(1)
  })

  it('something still there after the undo is removed once more, and named when it stays', async () => {
    let looks = 0
    const once = await go({ look: () => ({ code: 0, stdout: ++looks === 1 ? `container ${ID}\nlooked\n` : 'looked\n', stderr: '' }) })
    expect(once.calls.filter(c => c === 'rm container')).toHaveLength(2)
    expect(once.exitCode).toBe(0)
    const stays = await go({ look: () => ({ code: 0, stdout: `folder ${SCRATCH}\nlooked\n`, stderr: '' }) })
    expect(stays.summary).toContain(`still there: folder ${SCRATCH}`)
    expect(stays.exitCode).toBe(1)
  })
})

describe('what ends a run from outside', () => {
  const during = act => ({ 'exec run': (o) => { o.onOutput(STARTED); act(); return never() } })

  it('the model ending during the run fails it at once', async () => {
    const on = {}
    Object.assign(on, during(() => on.ends.model('the model server ended')), { ready: ({ ends }) => { on.ends = ends } })
    const r = await go(on)
    expect(r.at['run-task']).toMatchObject({ state: 'failed', fault: 'the model server ended' })
    expect(undoOf(r.calls)).toEqual(UNDO)
  })

  it('the tunnel closing during the run fails it', async () => {
    const on = {}
    Object.assign(on, during(() => on.ends.tunnel(255)), { ready: ({ ends }) => { on.ends = ends } })
    const r = await go(on)
    expect(r.at['run-task'].fault).toContain('the tunnel closed')
    expect(r.at['run-task'].fault).toContain('255')
  })

  it('what the run wrote before it failed is brought back before its folder is removed', async () => {
    const r = await go({ 'exec run': (o) => { o.onOutput(STARTED); throw new Error('the link dropped') } })
    expect(r.calls.indexOf('copy back')).toBeGreaterThan(r.calls.indexOf('rm container'))
    expect(r.calls.indexOf('copy back')).toBeLessThan(r.calls.indexOf('rm folder'))
    expect(r.summary).toContain('| model calls | 1 | 13 |')
    // Where nothing ran there is nothing to bring.
    expect((await go({ build: () => { throw new Error('x') } })).calls).not.toContain('copy back')
  })
})

describe('the logs of a run that broke', () => {
  const holding = { 'cynco.stderr.log': `env: ${KEY}` }
  const nothingHoldsTheKey = (r) => {
    expect(r.calls).toContain('drop cynco.stderr.log')
    expect([...r.local.values()].join('\n')).not.toContain(KEY)
    expect(r.summary).toMatch(/Not kept, because the key was in it: .*cynco\.stderr\.log/)
  }

  it('a stop between the copy back and the search still drops a file that holds the key', async () => {
    const on = { logs: holding, 'keep folder-after.txt': () => on.stop.abort(), ready: ({ stop }) => { on.stop = stop } }
    const r = await go(on)
    expect(r.at.collect).toMatchObject({ state: 'failed', fault: 'stopped by hand' })
    expect(r.calls.filter(c => c === 'copy back')).toHaveLength(1)
    nothingHoldsTheKey(r)
    expect(r.calls).toContain('rm folder')
  })

  it('a copy that broke off is searched too, when the rescue fails as well', async () => {
    const on = { ready: ({ local }) => { on.local = local }, 'copy back': ({ to }) => { on.local.set(join(to, 'logs', 'cynco.stderr.log'), holding['cynco.stderr.log']); throw new Error('lost connection') } }
    nothingHoldsTheKey(await go(on))
  })

  it('a folder that could not be searched is said to be that, and the run is not a good one', async () => {
    const on = { ready: ({ effects }) => { effects.listLocal = async dir => { if (dir === FOLDER) throw new Error('disk gone'); return [join(TASK_DIR, 'tests', 'test_outputs.py')] } } }
    const r = await go(on)
    expect(r.summary).toMatch(/could not be searched for the key.*disk gone/)
    expect(r.exitCode).toBe(1)
  })

  it('the rescue is tried again, as a removal is', async () => {
    let tries = 0
    const on = { ready: ({ local }) => { on.local = local }, 'exec run': (o) => { o.onOutput(STARTED); throw new Error('the link dropped') }, 'copy back': ({ to }) => { if (++tries < 3) throw new Error('no route'); on.local.set(join(to, 'logs', 'requests.jsonl'), LOGS['requests.jsonl']) } }
    const r = await go(on)
    expect(tries).toBe(3)
    expect(r.calls).toContain('rm folder')
    expect(r.summary).toContain('| model calls | 1 | 13 |')
  })

  it('logs that never came are left on the second machine and named, and everything else there is removed', async () => {
    for (const mode of ['real', 'rehearse']) {
      const r = await go({ 'copy back': () => { throw new Error('no route') }, look: () => ({ code: 0, stdout: `folder ${SCRATCH}\nlooked\n`, stderr: '' }) }, { mode })
      expect(r.calls).not.toContain('rm folder')
      expect(r.calls).toContain('rm all but logs')
      expect(r.summary).toContain(`left there on purpose: ${SCRATCH}/logs`)
      expect(r.summary).toContain(`rm -rf ${SCRATCH}`)
      expect(r.summary).not.toContain('still there:')
      expect(r.exitCode).toBe(1)
      if (mode === 'rehearse') expect(r.summary).toMatch(/FAILED\*\*: nothing of the run is left.*: the logs, on purpose/)
    }
  })
})

describe('an undo that hangs', () => {
  it('is ended by its limit, and the model is still stopped and the claim given back after it', async () => {
    const r = await go({ 'close tunnel': never }, { limits: { undo: { 'open-tunnel': 20 } } })
    expect(undoOf(r.calls)).toEqual(UNDO)
    expect(r.at['open-tunnel']).toMatchObject({ undo: 'failed', fault: expect.stringContaining('did not finish in') })
    expect(r.at['take-card-and-start-model'].undo).toBe('ran')
    expect(r.exitCode).toBe(1)
  })

  it('a model server that never answers its stop does not keep the claim', async () => {
    const r = await go({ 'stop model': never }, { limits: { undo: { 'take-card-and-start-model': 20 } } })
    expect(undoOf(r.calls)).toEqual(UNDO)
    expect(r.at['take-card-and-start-model'].undo).toBe('failed')
  })
})

describe('the tunnel', () => {
  it('without the socket file the other way is tried, and the summary says which was used', async () => {
    let waits = 0
    const r = await go({ 'wait for socket': () => ({ code: ++waits === 1 ? 1 : 0, stdout: '', stderr: '' }) })
    expect(r.calls.filter(c => /tunnel|joiner|socket/.test(c))).toEqual(['clear socket', 'open tunnel', 'wait for socket', 'close tunnel', 'write joiner.py', 'clear socket', 'open fallback tunnel', 'wait for socket', 'close fallback tunnel'])
    expect(r.exitCode).toBe(0)
    expect(r.summary).toContain('joined to a forwarded port')
  })

  it('an ssh that ends at once is not waited for', async () => {
    const r = await go({ 'open tunnel': async () => 255, 'wait for socket': (() => { let n = 0; return () => ++n === 1 ? never() : { code: 0, stdout: '', stderr: '' } })() })
    expect(r.calls).toContain('open fallback tunnel')
    expect(r.exitCode).toBe(0)
  })

  it('neither way is a failure at that step', async () => {
    const r = await go({ 'wait for socket': () => ({ code: 1, stdout: '', stderr: '' }) })
    expect(r.at['open-tunnel'].fault).toContain('no socket file')
    expect(r.calls).toContain('close fallback tunnel')
  })
})

describe('the key', () => {
  it('is in no logged line and in no effect argument except the env file\'s text', async () => {
    const on = { build: () => ({ code: 0, stdout: '', stderr: '' }), 'exec run': (o) => { o.onOutput(STARTED); throw new Error(`ssh echoed ${KEY}`) }, 'rm env file': () => { throw new Error(`rm echoed ${KEY}`) } }
    const r = await go(on)
    expect(r.log.join('\n')).toContain('rm echoed <the key>')
    expect(r.log.join('\n')).toContain('ssh echoed <the key>')
    expect(r.log.join('\n')).not.toContain(KEY)
    expect(r.args.join('\n')).not.toContain(KEY)
    expect(JSON.stringify(r.steps)).not.toContain(KEY)
    expect(r.summary).not.toContain(KEY)
    expect(r.effects.envFile.text).toContain(`LOCALCODE_API_KEY=${KEY}\n`)
    expect(r.effects.envFile.mode).toBe('600')
  })

  it('the env file is deleted when the run command has started, also when it fails', async () => {
    let gone = false
    const started = await go({ 'rm env file': () => { gone = true; return { code: 0, stdout: '', stderr: '' } }, 'exec run': async (o) => {
      o.onOutput('some banner\n'); await 0; expect(gone).toBe(false)
      o.onOutput(`${STARTED}\n`); await new Promise(r => setTimeout(r, 5)); expect(gone).toBe(true)
      return { code: 0, stdout: STARTED, stderr: '' }
    } })
    expect(started.exitCode).toBe(0)
    expect(started.calls.filter(c => c === 'rm env file')).toHaveLength(1)
    const failed = await go({ 'exec run': () => { throw new Error('docker said no') } })
    expect(failed.calls).toContain('rm env file')
    expect(failed.calls.indexOf('rm env file')).toBeLessThan(failed.calls.indexOf('close tunnel'))
  })

  it('a collected file that holds the key is dropped and named', async () => {
    const r = await go({ logs: { 'cynco.stderr.log': `env: ${KEY}` } })
    expect(r.calls).toContain('drop cynco.stderr.log')
    expect([...r.local.values()].join('\n')).not.toContain(KEY)
    expect(r.summary).toMatch(/Not kept, because the key was in it: .*cynco\.stderr\.log/)
  })
})

describe('refusals', () => {
  it('an earlier run\'s container refuses before anything is copied, and says how to remove it', async () => {
    const r = await go({ 'list earlier': () => ({ code: 0, stdout: 'cynco-task-20261231T000000Z\nnot-cynco-task-x\n', stderr: '' }) })
    expect(r.exitCode).toBe(2)
    expect(r.calls).toEqual(['pwd', 'docker version', 'list earlier', 'list earlier folders', 'keep summary.md'])
    expect(r.at['refuse-early'].fault).toContain('docker rm -f cynco-task-20261231T000000Z')
    expect(r.at['refuse-early'].fault).not.toContain('not-cynco-task-x')
  })

  it('an earlier run\'s scratch folder refuses too, and says that it may hold logs left on purpose', async () => {
    const earlier = 'cynco-task-20261231T000000Z'
    const r = await go({ 'list earlier folders': () => ({ code: 0, stdout: `${earlier}\nsomething-else\n`, stderr: '' }) })
    expect(r.exitCode).toBe(2)
    expect(r.at['refuse-early'].fault).toContain(`rm -rf /home/someone/cynco-task-runs/${earlier}`)
    expect(r.at['refuse-early'].fault).toContain('logs')
    expect(r.at['refuse-early'].fault).not.toContain('something-else')
    expect(r.calls).not.toContain('make folders')
  })

  const cases = [
    ['a release that is not the one its hash names', { sha: 'c'.repeat(64) }, 'SHA-256'],
    ['a port something answers on', { 'port answers': true }, '18081'],
    ['no instruction.md', { ready: ({ local }) => local.delete(join(TASK_DIR, 'instruction.md')) }, 'instruction.md'],
    ['no test file', { ready: ({ local }) => local.delete(join(TASK_DIR, 'tests', 'test_outputs.py')) }, 'tests'],
    ['no answer from the second machine', { pwd: () => ({ code: 255, stdout: '', stderr: 'Connection timed out' }) }, 'Connection timed out'],
    ['no Docker there', { 'docker version': () => ({ code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' }) }, 'Docker daemon'],
  ]
  for (const [name, on, words] of cases) {
    it(name, async () => {
      const r = await go(on)
      expect(r.exitCode).toBe(2)
      expect(r.at['refuse-early'].fault).toContain(words)
      expect(r.calls).not.toContain('make folders')
    })
  }

  it('a container the run cannot work in is found before the card is taken', async () => {
    const probe = stdout => ({ probe: () => ({ code: 0, stdout, stderr: '' }) })
    for (const [stdout, words] of [['workdir=/\npython3=/usr/bin/python3\n', 'working folder'], ['workdir=/app\npython3=\n', 'python3']]) {
      const r = await go(probe(stdout))
      expect(r.at['start-container'].fault).toContain(words)
      expect(r.calls).not.toContain('start model')
      expect(r.calls).toContain('rm container')
    }
  })
})

describe('how the command ended', () => {
  const exit = (code, stdout = STARTED) => ({ 'exec run': (o) => { o.onOutput(stdout); return { code, stdout, stderr: 'said' } } })

  it('CynCo\'s own exit codes and the task\'s limit are results, and are graded', async () => {
    for (const code of [1, 2]) expect((await go(exit(code))).at.grade.state).toBe('done')
    const cut = JSON.stringify({ type: 'one-task.end', exitCode: 1, reason: 'stopped by a signal' })
    const r = await go({ ...exit(124), logs: { 'cynco-transcript.jsonl': cut } })
    expect(r.calls).toContain('exec grade')
    expect(r.summary).toContain('the board counts a run at the limit as failed')
  })

  it('a command that never started, a lost ssh and a forwarder that did not listen are failures', async () => {
    for (const [on, words] of [[exit(1, ''), 'did not start'], [exit(255), 'ssh'], [exit(NO_FORWARDER), 'forwarder']]) {
      const r = await go(on)
      expect(r.at['run-task']).toMatchObject({ state: 'failed', fault: expect.stringContaining(words) })
    }
  })

  it('a grader that broke is "not graded", and the logs are still collected', async () => {
    const r = await go({ 'exec grade': () => ({ code: 1, stdout: '', stderr: 'Traceback: no module' }) })
    expect(r.summary).toContain('Not graded')
    expect(r.summary).toContain('Traceback: no module')
    expect(r.at.collect.state).toBe('done')
    expect(r.exitCode).toBe(1)
  })

  it('what is new in the task\'s folder is named', async () => {
    let n = 0
    const r = await go({ 'list folder': () => ({ code: 0, stdout: ++n === 1 ? '.\n./repo\n' : '.\n./.cynco\n./repo\n', stderr: '' }) })
    expect(r.summary).toContain('./.cynco')
  })
})

describe('a rehearsal', () => {
  it('takes no card, asks for no port, and is judged', async () => {
    const asked = []
    const r = await go({ 'port answers': true, 'start model': (o) => { asked.push(o); return { key: () => 'dummy', port: 50123, ended: never(), stop: async () => {}, release: () => {} } } }, { mode: 'rehearse' })
    expect(asked).toHaveLength(1)
    expect(r.args.find(a => a.includes('-R'))).toContain('127.0.0.1:50123')
    expect(r.summary.split('\n')[0]).toBe('# Rehearsal passed')
    expect(r.summary).toContain('no model and no graphics card')
    expect(r.exitCode).toBe(0)
  })

  it('fails when the task\'s checks say passed', async () => {
    const r = await go({ 'exec grade': () => ({ code: 0, stdout: '{"name":"test_found","ok":true,"error":null}\n', stderr: '' }) }, { mode: 'rehearse' })
    expect(r.summary.split('\n')[0]).toBe('# Rehearsal failed')
    expect(r.exitCode).toBe(1)
  })
})
