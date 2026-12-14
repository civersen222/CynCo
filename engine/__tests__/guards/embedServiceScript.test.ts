// The CynCo embedding service (docs/decisions/2026-11-08-embeddings-own-llama-server.md):
// the start script, the services row and the README must name the same server.
import { describe, expect, it } from 'bun:test'
import { spawnSync } from 'child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const cmd = readFileSync(join(root, 'scripts', 'run-embed-server.cmd'), 'utf8')
const services = readFileSync(join(root, 'scripts', 'cynco-services.ps1'), 'utf8')
const readme = readFileSync(join(root, 'README.md'), 'utf8')
/** The line that starts the server: the one with its arguments. (Since F330 it names the server's own image through a variable.) */
const isLaunch = (l: string): boolean => /^"%CYNCO_EMBED_EXE%" --embeddings /.test(l)

describe('embed service', () => {
  it('serves embeddings on 127.0.0.1:9165 from the engine\'s own llama-server, CPU only, mean pooling for nomic', () => {
    expect(cmd).toContain('set "CYNCO_EMBED_BIN=%USERPROFILE%\\.cynco\\bin"')
    expect(cmd).toContain('--embeddings')
    expect(cmd).toContain('--host 127.0.0.1 --port 9165')
    expect(cmd).toContain('--pooling mean')
    expect(cmd).toContain('-ngl 0')
    expect(cmd).toContain('nomic-embed-text-v1.5.f16.gguf')
  })
  it('takes its GGUF from LOCALCODE_MODELS_DIR, else .cynco\\models under the profile, and refuses before the launch when it is not there', () => {
    expect(cmd).toContain('if not defined LOCALCODE_MODELS_DIR set "LOCALCODE_MODELS_DIR=%USERPROFILE%\\.cynco\\models"')
    expect(cmd).toContain('set "CYNCO_EMBED_MODEL=%LOCALCODE_MODELS_DIR%\\nomic-embed-text-v1.5.f16.gguf"')
    // Every set of the folder is quoted (a name with & would otherwise run the rest as a command), and a
    // value that is not X:\... is refused before the model line (review 2026-11-23).
    expect(cmd).not.toMatch(/^set (?!")/mi)
    expect(cmd).toContain('if not "%LOCALCODE_MODELS_DIR:~1,2%"==":\\" goto not_full')
    expect(cmd.indexOf('goto not_full')).toBeLessThan(cmd.indexOf('set "CYNCO_EMBED_MODEL='))
    expect(cmd).not.toContain('%USERPROFILE%\\.cynco\\models\\nomic-embed-text')
    expect(cmd.indexOf('REFUSING to start')).toBeGreaterThan(-1)
    expect(cmd.indexOf('REFUSING to start')).toBeLessThan(cmd.indexOf('--embeddings'))
    // Ruling 3.21: the log rotation, once it exists, runs before the evidence line.
    if (cmd.includes('rotate-log.cmd')) expect(cmd.indexOf('rotate-log.cmd')).toBeLessThan(cmd.indexOf('[embed] model'))
  })
  it('starts with no prompt cache and warnings only, after rotating its log first (F242, slice S8)', () => {
    const lines = cmd.split(/\r?\n/)
    const launch = lines.findIndex(isLaunch)
    expect(launch).toBeGreaterThan(-1)
    // The prompt cache printed its whole listing on every request: the measured cause of the 26 GB log.
    expect(lines[launch]).toMatch(/--no-webui --cache-ram 0 -lv 2 >> /)
    // Changed on purpose in wave 15 (item 11): the rotation's own refusal or failure line goes to a file of
    // its own, because Task Scheduler drops standard error and the log itself would be held open by it.
    const rotate = lines.findIndex(l => l === 'call "%~dp0rotate-log.cmd" "%USERPROFILE%\\.cynco\\embed-server.log" 2>> "%USERPROFILE%\\.cynco\\embed-server.rotate.log"')
    expect(rotate).toBeGreaterThan(-1)
    // First: before the models-folder lines, before every line that appends to the log, before the launch.
    expect(rotate).toBeLessThan(lines.findIndex(l => l.includes('LOCALCODE_MODELS_DIR') && !/^rem\b/i.test(l)))
    expect(rotate).toBeLessThan(lines.findIndex(l => l.includes('>> "%USERPROFILE%\\.cynco\\embed-server.log"')))
    expect(rotate).toBeLessThan(launch)
    expect(lines.slice(0, rotate).every(l => l === '@echo off' || /^rem\b/i.test(l))).toBe(true)
    // The launch line stays the last command, so the server's exit code reaches Task Scheduler. Since F331 it ends
    // the script itself, and the remarks that say why stand below it (guards/launchersEndThemselves.test.ts).
    expect(lines.filter(l => l !== '' && !/^rem\b/i.test(l)).pop()).toBe(lines[launch])
    expect(lines[launch]).toMatch(/ 2>&1 & call exit \/b %%errorlevel%%$/)
    // F91's one-decision rule is the chat server's; the reason 0 is not a hand-set budget is on the file.
    expect(cmd).toContain('rem this server has no checkpoints, so 0 here is not a hand-set budget.')
  })
  it('hides the graphics card from the server before the launch: CPU only means nothing of it on the card (F268)', () => {
    // Measured on 2026-11-30 with this build: -ngl 0 alone left 662 MiB of the server on the card, adding
    // --device none still left 432 MiB (the CUDA runtime starts all the same), and with the card hidden
    // from CUDA it holds 0 MiB and answers embeddings as before. The chat model had 1 GiB to spare.
    const lines = cmd.split(/\r?\n/)
    const hide = lines.findIndex(l => l === 'set "CUDA_VISIBLE_DEVICES=-1"')
    const launch = lines.findIndex(isLaunch)
    expect(hide).toBeGreaterThan(-1)
    expect(hide).toBeLessThan(launch)
    // After the refusals, so a refused start changes nothing, and still CPU only by its own flag.
    expect(hide).toBeGreaterThan(lines.findIndex(l => l === ':model_ok'))
    expect(lines[launch]).toContain('-ngl 0')
  })
  it.skipIf(process.platform !== 'win32')('refuses without its GGUF and names the model it starts with (run for real in a temporary profile)', () => {
    const P = mkdtempSync(join(tmpdir(), 'cynco-embed-profile-'))
    const M = mkdtempSync(join(tmpdir(), 'cynco-embed-models-'))
    try {
      mkdirSync(join(P, '.cynco'))
      const script = join(root, 'scripts', 'run-embed-server.cmd')
      const run = () => spawnSync('cmd.exe', ['/d', '/c', script], {
        env: { ...process.env, USERPROFILE: P, LOCALCODE_MODELS_DIR: M }, encoding: 'utf8', timeout: 20000,
      })
      const log = join(P, '.cynco', 'embed-server.log')
      // cmd's `echo ... >> file` keeps the space before the redirect, so each line is trimmed at its end.
      const lines = () => readFileSync(log, 'utf8').split(/\r?\n/).map(l => l.trimEnd()).filter(l => l !== '')
      const gguf = join(M, 'nomic-embed-text-v1.5.f16.gguf')

      expect(run().status).toBe(1)
      expect(existsSync(log)).toBe(true)
      const last = lines()[lines().length - 1]
      expect(last.startsWith('[embed] REFUSING to start: "')).toBe(true)
      expect(last).toContain(gguf)

      writeFileSync(gguf, '')
      run()
      const after = lines()
      const refusing = after.findIndex(l => l.startsWith('[embed] REFUSING to start'))
      const model = after.findIndex(l => l === `[embed] model "${gguf}"`)
      expect(model).toBeGreaterThan(refusing)
      // No server can have started: the temporary profile has no llama-server.
      expect(existsSync(join(P, '.cynco', 'bin', 'llama-server.exe'))).toBe(false)
    } finally {
      rmSync(P, { recursive: true, force: true })
      rmSync(M, { recursive: true, force: true })
    }
  }, 120_000) // each start makes a key through PowerShell (F330)
  it.skipIf(process.platform !== 'win32')('a models folder whose name holds & or ^ is used as written, and a relative one is refused (run for real, review 2026-11-23)', () => {
    const P = mkdtempSync(join(tmpdir(), 'cynco-embed-profile-'))
    const M = mkdtempSync(join(tmpdir(), 'cynco-embed-models-'))
    try {
      mkdirSync(join(P, '.cynco'))
      const script = join(root, 'scripts', 'run-embed-server.cmd')
      const log = join(P, '.cynco', 'embed-server.log')
      const lines = () => readFileSync(log, 'utf8').split(/\r?\n/).map(l => l.trimEnd()).filter(l => l !== '')
      const lastLine = () => lines().pop() ?? ''
      const run = (models: string) => spawnSync('cmd.exe', ['/d', '/c', script], {
        env: { ...process.env, USERPROFILE: P, LOCALCODE_MODELS_DIR: models }, encoding: 'utf8', timeout: 20000,
      })
      for (const name of ['amp & co', 'caret^x']) {
        const dir = join(M, name)
        mkdirSync(dir)
        const gguf = join(dir, 'nomic-embed-text-v1.5.f16.gguf')
        writeFileSync(gguf, '')
        const r = run(dir)
        // The launch line then fails into the log (the temporary profile has no llama-server).
        expect(r.stderr, name).toBe('')
        expect(lines(), name).toContain(`[embed] model "${gguf}"`)
      }
      const rel = run('relmodels')
      expect(rel.status).toBe(1)
      expect(lastLine()).toBe('[embed] REFUSING to start: LOCALCODE_MODELS_DIR "relmodels" is not a full path below a drive letter.')
    } finally {
      rmSync(P, { recursive: true, force: true })
      rmSync(M, { recursive: true, force: true })
    }
  }, 120_000) // each start makes a key through PowerShell (F330)

  // F330. The launcher's own lines are run for real in a temporary profile whose `llama-server.exe` is a copy of this
  // PC's cmd.exe: it ignores the server's arguments, reads its commands from standard input, and so can say what it was
  // started as and with. No server is started and no port is opened.
  describe.skipIf(process.platform !== 'win32')('the server under its own image name, with its key (F330, run for real with a stand-in)', () => {
    const script = join(root, 'scripts', 'run-embed-server.cmd')
    const withProfile = (fn: (w: { P: string; bin: string; log: () => string; run: (input?: string) => ReturnType<typeof spawnSync> }) => void): void => {
      const P = mkdtempSync(join(tmpdir(), 'cynco-embed-profile-'))
      try {
        const bin = join(P, '.cynco', 'bin'), M = join(P, 'models')
        mkdirSync(bin, { recursive: true }); mkdirSync(M); mkdirSync(join(P, 'AppData', 'Local'), { recursive: true })
        writeFileSync(join(M, 'nomic-embed-text-v1.5.f16.gguf'), '')
        copyFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), join(bin, 'llama-server.exe'))
        const env: NodeJS.ProcessEnv = { ...process.env, USERPROFILE: P, LOCALCODE_MODELS_DIR: M }
        delete env.LLAMA_ARG_API_KEY_FILE
        fn({
          P, bin,
          log: () => readFileSync(join(P, '.cynco', 'embed-server.log'), 'utf8'),
          run: (input = 'exit 7\r\n') => spawnSync('cmd.exe', ['/d', '/c', script], { env, input, encoding: 'utf8', timeout: 60_000, windowsHide: true }),
        })
      } finally { rmSync(P, { recursive: true, force: true }) }
    }

    it('it runs from a copy named cynco-embed-server.exe, so a kill of every llama-server.exe by name does not name it, and its exit code still reaches Task Scheduler', () => {
      withProfile(({ bin, log, run }) => {
        // wmic is gone from this Windows; the process's own image is asked of tasklist by the name it must have.
        const r = run('tasklist /fi "IMAGENAME eq cynco-embed-server.exe" /nh /fo csv\r\nexit 7\r\n')
        expect(r.status, log()).toBe(7)
        expect(log()).toMatch(/"cynco-embed-server\.exe","\d+"/)
        expect(readFileSync(join(bin, 'cynco-embed-server.exe')).equals(readFileSync(join(bin, 'llama-server.exe')))).toBe(true)
      })
    }, 120_000)

    it('the copy is made once, and again when the build behind it changes', () => {
      withProfile(({ bin, run }) => {
        const own = join(bin, 'cynco-embed-server.exe'), build = join(bin, 'llama-server.exe')
        expect(run().status).toBe(7)
        // A file of the same size and other bytes: what a build replaced in place looks like.
        const other = Buffer.from(readFileSync(build)); other[other.length - 1] ^= 1
        const before = statSync(own).ctimeMs
        expect(run().status).toBe(7)
        expect(statSync(own).ctimeMs, 'the copy was written again although nothing changed').toBe(before)
        writeFileSync(build, other)
        run()
        expect(readFileSync(own).equals(other)).toBe(true)
      })
    }, 120_000)

    it('where the copy cannot be made the server still starts, as llama-server.exe, and the log says what that means', () => {
      withProfile(({ bin, log, run }) => {
        mkdirSync(join(bin, 'cynco-embed-server.exe')) // a folder in the way: `copy` would put the file inside it
        expect(run('echo started anyway\r\nexit 7\r\n').status, log()).toBe(7)
        expect(log()).toContain('[embed] could not make cynco-embed-server.exe')
        expect(log()).toContain('started anyway')
      })
    }, 120_000)

    it('a key is minted once into embed-server.key, 64 hex digits, and the server is told the file and never the key', () => {
      withProfile(({ P, log, run }) => {
        const file = join(P, '.cynco', 'embed-server.key')
        expect(run('set LLAMA_ARG_API_KEY_FILE\r\nexit 7\r\n').status, log()).toBe(7)
        const key = readFileSync(file, 'utf8')
        expect(key).toMatch(/^[0-9a-f]{64}\n$/)
        expect(log()).toContain(`LLAMA_ARG_API_KEY_FILE=${file}`)
        expect(log()).not.toContain(key.trim())
        run()
        expect(readFileSync(file, 'utf8'), 'a second start minted another key').toBe(key)
      })
    }, 120_000)

    it('where no key can be made the server still starts, open as before, and the log says so', () => {
      withProfile(({ P, log, run }) => {
        mkdirSync(join(P, '.cynco', 'embed-server.key')) // a folder in the way: no file can be written there
        expect(run('set LLAMA_ARG_API_KEY_FILE\r\nexit 7\r\n').status, log()).toBe(7)
        expect(log()).toContain('[embed] no key:')
        expect(log()).not.toContain('LLAMA_ARG_API_KEY_FILE=')
      })
    }, 120_000)
  })
  it('is a registered CynCo service the services script can start, stop and register', () => {
    expect(services).toMatch(/Name = 'embed';\s+Task = 'CynCo embed server';\s+Match = '\(cynco-embed-server\|llama-server\)\.\*--embeddings\.\*--port 9165\\b'/)
    expect(services).toContain("scripts\\run-embed-server.cmd")
    expect(services).toContain('127.0.0.1:9165')
  })
  it('the README tells an operator the three variables that point the engines at it', () => {
    expect(readme).toContain('LOCALCODE_EMBED_BASE_URL=http://127.0.0.1:9165')
    expect(readme).toContain('LOCALCODE_EMBED_API=openai')
    expect(readme).toContain('LOCALCODE_EMBED_MODEL=nomic-embed-text')
  })
})
