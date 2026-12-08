/**
 * The web guard of CynCo's browser: an HTTP forward proxy on loopback that every request of that browser goes
 * through, and that connects only to public addresses.
 *
 * Why a proxy and not a check of each address before it is opened: a page the browser has open can ask for anything
 * (a script, a redirect, a WebSocket), and this PC serves the dashboard on 127.0.0.1 with its token put in for
 * loopback visitors. A browser the model steers must never reach that, the tailnet or the home network, whatever a
 * page tells it. The browser is started with this proxy as its only route (`--proxy-server`, and
 * `--proxy-bypass-list=<-loopback>` so that loopback goes through it too), so the browser never looks a name up
 * itself: the proxy does, refuses the request if ANY address of the name is one WebFetch would refuse
 * (`blockedAddress`: loopback, private, link-local, carrier-grade NAT, the IPv6 forms of each), and otherwise
 * connects to an address it checked. That is the same promise `fetchGuarded` makes for WebFetch, with no gap between
 * the check and the connection.
 *
 * `CONNECT host:port` is tunnelled; a plain `http://` request is sent on in origin form with `Connection: close`, so
 * one connection carries one request and a second request can never ride a connection that was checked for another
 * host. `resolve` and `dial` are injectable so a hostile DNS answer and a tunnel can be measured without a network.
 */
import { createServer, connect as netConnect, type Server, type Socket } from 'node:net'
import { blockedAddress, ipv4Address, systemResolve, validateUrl, type Resolver } from '../../tools/impl/webFetch.js'

export type Dial = (address: string, port: number) => Socket
export type GuardProxyOptions = { resolve?: Resolver; dial?: Dial; log?: (line: string) => void }
export type GuardProxy = {
  port: number
  /** How many requests were refused since the start. */
  refusals(): number
  close(): Promise<void>
}

const HEAD_LIMIT = 16 * 1024
const HEAD_WAIT_MS = 15_000
const DIAL_WAIT_MS = 15_000
const MAX_ADDRESSES_TRIED = 2

/** The addresses a request for `host` may be connected to, each checked, or why the host is refused. */
export async function checkedAddresses(host: string, resolve: Resolver): Promise<{ ok: true; addresses: string[] } | { ok: false; reason: string }> {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  const isV6 = bare.includes(':')
  const lexical = validateUrl(`http://${isV6 ? `[${bare}]` : bare}/`)
  if (!lexical.ok) return { ok: false, reason: lexical.reason ?? 'blocked' }
  if (isV6) return { ok: true, addresses: [bare] }
  const literal = ipv4Address(bare)
  if (literal !== null) {
    // Any spelling inet_aton accepts was judged above; the connection is made to the plain dotted form.
    return { ok: true, addresses: [[24, 16, 8, 0].map(shift => (literal >>> shift) & 255).join('.')] }
  }
  let found: string[]
  try { found = await resolve(bare) } catch { return { ok: false, reason: `no address found for ${bare}` } }
  if (found.length === 0) return { ok: false, reason: `no address found for ${bare}` }
  for (const address of found) {
    const why = blockedAddress(address)
    if (why) return { ok: false, reason: `${bare} resolves to ${address} (${why})` }
  }
  return { ok: true, addresses: [...found.filter(a => !a.includes(':')), ...found.filter(a => a.includes(':'))].slice(0, MAX_ADDRESSES_TRIED) }
}

function answer(client: Socket, status: number, words: string, reason: string): void {
  const body = `CynCo web guard: ${reason}\n`
  client.end(`HTTP/1.1 ${status} ${words}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`)
}

/** `host:port` of a CONNECT line, an IPv6 host in brackets; null when it is not one. */
export function parseAuthority(authority: string): { host: string; port: number } | null {
  const m = /^(\[[0-9a-fA-F:.]+\]|[^:\s\[\]]+):(\d{1,5})$/.exec(authority)
  if (!m) return null
  const port = Number(m[2])
  return port >= 1 && port <= 65535 ? { host: m[1].toLowerCase(), port } : null
}

function dialFirst(addresses: string[], port: number, dial: Dial): Promise<Socket> {
  return new Promise((resolve, reject) => {
    let index = 0
    let lastError: Error = new Error('no address to connect to')
    const next = (): void => {
      if (index >= addresses.length) { reject(lastError); return }
      const socket = dial(addresses[index++], port)
      const timer = setTimeout(() => socket.destroy(new Error('connection timed out')), DIAL_WAIT_MS)
      socket.once('connect', () => { clearTimeout(timer); socket.removeAllListeners('error'); resolve(socket) })
      socket.once('error', (err: Error) => { clearTimeout(timer); lastError = err; socket.destroy(); next() })
    }
    next()
  })
}

export async function startGuardProxy(opts: GuardProxyOptions = {}): Promise<GuardProxy> {
  const resolve = opts.resolve ?? systemResolve
  const dial: Dial = opts.dial ?? ((address, port) => netConnect({ host: address, port }))
  const log = opts.log ?? (() => {})
  const open = new Set<Socket>()
  let refused = 0

  const refuse = (client: Socket, target: string, reason: string): void => {
    refused++
    log(`[web-guard] refused ${target}: ${reason}`)
    answer(client, 403, 'Forbidden', reason)
  }

  async function handle(client: Socket, head: string, rest: Buffer): Promise<void> {
    const lines = head.split('\r\n')
    const request = /^([A-Z]+) (\S+) HTTP\/1\.[01]$/.exec(lines[0] ?? '')
    if (!request) { answer(client, 400, 'Bad Request', 'not a proxy request'); return }
    const [, method, target] = request

    let host: string
    let port: number
    let forwardHead: string | null = null
    if (method === 'CONNECT') {
      const authority = parseAuthority(target)
      if (!authority) { answer(client, 400, 'Bad Request', 'CONNECT needs host:port'); return }
      host = authority.host
      port = authority.port
    } else {
      let url: URL
      try { url = new URL(target) } catch { answer(client, 400, 'Bad Request', 'a proxy request names a full address'); return }
      if (url.protocol !== 'http:') { refuse(client, target, `blocked scheme ${url.protocol}`); return }
      host = url.hostname
      port = url.port ? Number(url.port) : 80
      const kept = lines.slice(1).filter(line => line !== '' && !/^(proxy-[a-z-]+|connection|keep-alive)\s*:/i.test(line))
      forwardHead = [`${method} ${url.pathname}${url.search} HTTP/1.1`, ...kept, 'Connection: close', '', ''].join('\r\n')
    }

    const checked = await checkedAddresses(host, resolve)
    if (!checked.ok) { refuse(client, `${host}:${port}`, checked.reason); return }

    let upstream: Socket
    try { upstream = await dialFirst(checked.addresses, port, dial) }
    catch (err) { answer(client, 502, 'Bad Gateway', `could not connect to ${host}:${port} (${err instanceof Error ? err.message : String(err)})`); return }
    open.add(upstream)
    upstream.once('close', () => { open.delete(upstream); client.destroy() })
    client.once('close', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
    client.on('error', () => upstream.destroy())

    if (forwardHead === null) client.write('HTTP/1.1 200 Connection established\r\n\r\n')
    else upstream.write(forwardHead, 'latin1')
    if (rest.length > 0) upstream.write(rest)
    client.pipe(upstream)
    upstream.pipe(client)
    client.resume()
  }

  const server: Server = createServer((client) => {
    open.add(client)
    client.once('close', () => open.delete(client))
    client.on('error', () => {})
    let head = Buffer.alloc(0)
    const timer = setTimeout(() => client.destroy(), HEAD_WAIT_MS)
    const onData = (chunk: Buffer): void => {
      head = Buffer.concat([head, chunk])
      const end = head.indexOf('\r\n\r\n')
      if (end === -1) {
        if (head.length > HEAD_LIMIT) { clearTimeout(timer); client.off('data', onData); answer(client, 431, 'Request Header Fields Too Large', 'request head too long') }
        return
      }
      clearTimeout(timer)
      client.off('data', onData)
      client.pause()
      handle(client, head.subarray(0, end).toString('latin1'), head.subarray(end + 4)).catch((err) => {
        log(`[web-guard] request failed: ${err instanceof Error ? err.message : String(err)}`)
        client.destroy()
      })
    }
    client.on('data', onData)
  })

  await new Promise<void>((ready, failed) => {
    server.once('error', failed)
    server.listen(0, '127.0.0.1', () => { server.off('error', failed); ready() })
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0

  return {
    port,
    refusals: () => refused,
    close: () => new Promise<void>((done) => {
      for (const socket of open) socket.destroy()
      server.close(() => done())
    }),
  }
}
