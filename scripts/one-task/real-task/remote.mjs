// What a real task run does outside itself (scripts/one-task/real-task.mjs): ssh and scp to the second machine, whose
// Docker is reached through ssh alone, and the run's files on this PC. The shapes are the effects that steps.mjs
// names. Every process has an end: its own time limit, or the run's stop. A file's text goes to the second machine on
// standard input, never on a command line.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { basename, dirname, join } from 'node:path'
import { remoteLine, scpBase, sshBase } from './commands.mjs'

/** Whether anything on this PC takes a connection on a port. Not only a web server: an eager model start ends whatever holds its port. */
export const portAnswers = (port, timeoutMs = 2_000) => new Promise((done) => {
  const socket = connect({ host: '127.0.0.1', port })
  const end = (answer) => { socket.destroy(); done(answer) }
  socket.setTimeout(timeoutMs, () => end(false))
  socket.once('connect', () => end(true))
  socket.once('error', () => end(false))
})

/** Longer than any run: a tunnel nobody closed ends by itself. */
const TUNNEL_LIMIT_MS = 60 * 60_000

/** Every file under a folder, links not followed; none when there is no folder. */
function filesUnder(dir) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
  return entries.flatMap(e => e.isDirectory() ? filesUnder(join(dir, e.name)) : e.isFile() ? [join(dir, e.name)] : [])
}

/**
 * The effects but one: `startModel` is the command's to give. `log` takes a line; `startProcess` is `spawn`, and a
 * double in the tests.
 */
export function makeEffects({ host, key, ssh = 'ssh', scp = 'scp', log, startProcess = spawn }) {
  /** One process to its end. Rejects when it could not start, passed its time or was stopped; its exit code is the caller's to read. */
  const toItsEnd = (program, args, { timeoutMs, signal, stdin = '', onOutput, cwd }) => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return }
    const child = startProcess(program, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const out = { stdout: '', stderr: '' }
    const end = (settle, value) => { clearTimeout(timer); signal?.removeEventListener('abort', stopped); settle(value) }
    const giveUp = (why) => { child.kill(); end(reject, why) }
    const stopped = () => giveUp(signal.reason)
    const timer = setTimeout(() => giveUp(new Error(`${program} did not finish in ${Math.round(timeoutMs / 1000)} s and was stopped`)), timeoutMs)
    signal?.addEventListener('abort', stopped, { once: true })
    for (const name of ['stdout', 'stderr']) {
      child[name].setEncoding('utf8')
      child[name].on('data', (text) => { out[name] += text; if (name === 'stdout') onOutput?.(text) })
    }
    child.once('error', e => end(reject, new Error(`${program} could not be started: ${e.message}`)))
    child.once('close', code => end(resolve, { code, ...out }))
    // A process that ended before it read everything closes the pipe; its exit code says what happened.
    child.stdin.on('error', () => {})
    child.stdin.end(stdin)
  })
  const remote = (argv, o) => toItsEnd(ssh, [...sshBase({ host, key }), remoteLine(argv, o.timeoutMs)], o)
  const copied = async (args, o) => {
    const r = await toItsEnd(scp, [...scpBase({ key }), ...args], o)
    if (r.code !== 0) throw new Error(`scp failed (exit ${r.code}): ${r.stderr.trim() || 'it said nothing'}`)
  }

  return {
    remoteExec: remote,
    // Both copies start in the folder on this PC and name the file without its drive: some builds of scp read `C:` as a host.
    remoteCopyTo: (localPath, remotePath, o) => copied([`./${basename(localPath)}`, `${host}:${remotePath}`], { ...o, cwd: dirname(localPath) }),
    remoteCopyFrom: (remoteDir, localDir, o) => {
      mkdirSync(localDir, { recursive: true })
      return copied([`${host}:${remoteDir}`, '.'], { ...o, cwd: localDir })
    },
    async remoteWriteFile(path, text, { mode, ...o }) {
      const r = await remote(['sh', '-c', 'umask 077 && cat > "$1" && chmod "$2" "$1"', 'sh', path, mode], { ...o, stdin: text })
      if (r.code !== 0) throw new Error(`writing ${path} on the second machine failed (exit ${r.code}): ${r.stderr.trim()}`)
    },
    openTunnel(args) {
      const child = startProcess(ssh, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
      const limit = setTimeout(() => child.kill(), TUNNEL_LIMIT_MS)
      // Its input stays open: the fallback's program on the other side ends when this does.
      child.stdin.on('error', () => {})
      for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', text => log(`[tunnel] ${text.trim()}`))
      const closed = new Promise((done) => {
        child.once('error', (e) => { log(`[tunnel] could not be started: ${e.message}`); done(-1) })
        child.once('close', code => done(code))
      }).finally(() => clearTimeout(limit))
      return { closed, close: async () => { child.kill(); await closed } }
    },

    portAnswers: port => portAnswers(port),
    async sha256Local(path) {
      const hash = createHash('sha256')
      for await (const part of createReadStream(path)) hash.update(part)
      return hash.digest('hex')
    },
    async readLocal(path) {
      try {
        return readFileSync(path, 'utf8')
      } catch (e) {
        if (e.code === 'ENOENT') return null
        throw e
      }
    },
    listLocal: async dir => filesUnder(dir),
    async writeLocal(path, text) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    },
    removeLocal: async path => rmSync(path, { force: true }),
  }
}
