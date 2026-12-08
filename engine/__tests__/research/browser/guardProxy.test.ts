/**
 * The web guard against a real listener: what has to be true is that no connection is ever made for a refused
 * host, so every case counts the connections the upstream stand-in saw.
 */
import { describe, it, expect, afterEach } from 'bun:test'
import { createServer, connect, type Server, type Socket } from 'node:net'
import { startGuardProxy, checkedAddresses, parseAuthority, type GuardProxy } from '../../../research/browser/guardProxy.js'

const PUBLIC = '93.184.216.34'
const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const c of cleanup.splice(0)) await c() })

/** A stand-in for the public web: answers one line per connection and records what it was sent. */
async function upstream(reply: (data: string) => string): Promise<{ port: number; seen: string[]; connections: () => number }> {
  const seen: string[] = []
  let connections = 0
  const server: Server = createServer((socket) => {
    connections++
    socket.on('error', () => {})
    socket.once('data', (data) => { seen.push(data.toString('latin1')); socket.end(reply(data.toString('latin1'))) })
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()))
  cleanup.push(() => new Promise<void>(r => server.close(() => r())))
  return { port: (server.address() as { port: number }).port, seen, connections: () => connections }
}

async function proxyTo(up: { port: number }, names: Record<string, string[]>): Promise<GuardProxy & { dialed: string[] }> {
  const dialed: string[] = []
  const proxy = await startGuardProxy({
    resolve: async (host) => names[host] ?? [],
    dial: (address, port) => { dialed.push(`${address}:${port}`); return connect({ host: '127.0.0.1', port: up.port }) },
  })
  cleanup.push(() => proxy.close())
  return Object.assign(proxy, { dialed })
}

/** Send raw bytes to the proxy and read until it closes or `until` is seen. */
function talk(port: number, send: string, until?: string, then?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket: Socket = connect({ host: '127.0.0.1', port })
    let got = ''
    let sentThen = false
    const timer = setTimeout(() => { socket.destroy(); resolve(got) }, 4000)
    socket.on('connect', () => socket.write(send))
    socket.on('data', (d) => {
      got += d.toString('latin1')
      if (until && then && !sentThen && got.includes(until)) { sentThen = true; socket.write(then) }
    })
    socket.on('close', () => { clearTimeout(timer); resolve(got) })
    socket.on('error', reject)
  })
}

describe('checkedAddresses', () => {
  const none = async (): Promise<string[]> => []
  it('refuses loopback, private, tailnet and link-local in every spelling, without a lookup', async () => {
    for (const host of ['localhost', '127.0.0.1', '127.1', '0x7f000001', '2130706433', '[::1]', '[::ffff:127.0.0.1]', '192.168.0.165', '10.0.0.8',
      '100.101.192.101', '169.254.169.254', 'printer.local', '0.0.0.0']) {
      const r = await checkedAddresses(host, none)
      expect(r.ok, host).toBe(false)
    }
  })
  it('refuses a public-looking name when ANY of its addresses is not public', async () => {
    const r = await checkedAddresses('rebind.example', async () => [PUBLIC, '127.0.0.1'])
    expect(r).toEqual({ ok: false, reason: 'rebind.example resolves to 127.0.0.1 (loopback)' })
    const tailnet = await checkedAddresses('box.example', async () => ['100.110.117.10'])
    expect(tailnet.ok).toBe(false)
  })
  it('refuses a name with no address, and one whose lookup fails', async () => {
    expect((await checkedAddresses('nowhere.example', none)).ok).toBe(false)
    expect((await checkedAddresses('broken.example', async () => { throw new Error('SERVFAIL') })).ok).toBe(false)
  })
  it('hands a public name its checked addresses, IPv4 first, two at most', async () => {
    const r = await checkedAddresses('example.com', async () => ['2606:2800:220:1::1', PUBLIC, '93.184.216.35'])
    expect(r).toEqual({ ok: true, addresses: [PUBLIC, '93.184.216.35'] })
  })
  it('a public address in an odd spelling is connected to in its plain form', async () => {
    expect(await checkedAddresses('0x5db8d822', none)).toEqual({ ok: true, addresses: [PUBLIC] })
  })
})

describe('parseAuthority', () => {
  it('reads host:port, an IPv6 host in brackets, and nothing else', () => {
    expect(parseAuthority('Example.com:443')).toEqual({ host: 'example.com', port: 443 })
    expect(parseAuthority('[::1]:9161')).toEqual({ host: '[::1]', port: 9161 })
    for (const bad of ['example.com', 'example.com:0', 'example.com:70000', 'a b:80', ':80', 'http://x:80']) expect(parseAuthority(bad), bad).toBeNull()
  })
})

describe('the guard proxy', () => {
  it('tunnels CONNECT to a public name, to an address it checked, both ways', async () => {
    const up = await upstream(data => `echo:${data}`)
    const proxy = await proxyTo(up, { 'example.com': [PUBLIC] })
    const got = await talk(proxy.port, 'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n', 'Connection established', 'hello through the tunnel')
    expect(got).toContain('HTTP/1.1 200 Connection established')
    expect(got).toContain('echo:hello through the tunnel')
    expect(proxy.dialed).toEqual([`${PUBLIC}:443`])
    expect(proxy.refusals()).toBe(0)
  })

  it('refuses CONNECT to this machine and to the home and tail networks, and connects to nothing', async () => {
    const up = await upstream(() => 'SHOULD NEVER BE SEEN')
    const proxy = await proxyTo(up, { 'dashboard.example': ['127.0.0.1'], 'nas.example': ['192.168.0.165'] })
    for (const target of ['127.0.0.1:9161', 'localhost:9161', '[::1]:9161', '100.101.192.101:9161', '192.168.0.165:5000', 'dashboard.example:443', 'nas.example:443', 'unknown.example:443']) {
      const got = await talk(proxy.port, `CONNECT ${target} HTTP/1.1\r\n\r\n`)
      expect(got.startsWith('HTTP/1.1 403 Forbidden'), target).toBe(true)
      expect(got).toContain('CynCo web guard:')
      expect(got).not.toContain('SHOULD NEVER')
    }
    expect(up.connections()).toBe(0)
    expect(proxy.dialed).toEqual([])
    expect(proxy.refusals()).toBe(8)
  })

  it('sends a plain http request on in origin form, one request per connection, proxy headers dropped', async () => {
    const up = await upstream(() => 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nhi')
    const proxy = await proxyTo(up, { 'example.com': [PUBLIC] })
    const got = await talk(proxy.port, 'GET http://example.com:8080/a/b?c=1 HTTP/1.1\r\nHost: example.com:8080\r\nProxy-Connection: keep-alive\r\nConnection: keep-alive\r\nAccept: */*\r\n\r\n')
    expect(got).toContain('HTTP/1.1 200 OK')
    expect(got.endsWith('hi')).toBe(true)
    expect(proxy.dialed).toEqual([`${PUBLIC}:8080`])
    expect(up.seen[0]).toBe('GET /a/b?c=1 HTTP/1.1\r\nHost: example.com:8080\r\nAccept: */*\r\nConnection: close\r\n\r\n')
  })

  it('refuses a plain http request to loopback, and any scheme that is not http', async () => {
    const up = await upstream(() => 'SHOULD NEVER BE SEEN')
    const proxy = await proxyTo(up, {})
    expect((await talk(proxy.port, 'GET http://127.0.0.1:9161/api/session HTTP/1.1\r\nHost: 127.0.0.1:9161\r\n\r\n')).startsWith('HTTP/1.1 403')).toBe(true)
    expect((await talk(proxy.port, 'GET ftp://example.com/x HTTP/1.1\r\n\r\n')).startsWith('HTTP/1.1 403')).toBe(true)
    expect(up.connections()).toBe(0)
  })

  it('answers what is not a proxy request with 400, and an endless head with 431', async () => {
    const up = await upstream(() => 'x')
    const proxy = await proxyTo(up, {})
    expect((await talk(proxy.port, 'GET /relative HTTP/1.1\r\nHost: x\r\n\r\n')).startsWith('HTTP/1.1 400')).toBe(true)
    expect((await talk(proxy.port, 'hello\r\n\r\n')).startsWith('HTTP/1.1 400')).toBe(true)
    expect((await talk(proxy.port, 'CONNECT example.com HTTP/1.1\r\n\r\n')).startsWith('HTTP/1.1 400')).toBe(true)
    expect((await talk(proxy.port, 'GET http://example.com/ HTTP/1.1\r\nX: ' + 'a'.repeat(20000))).startsWith('HTTP/1.1 431')).toBe(true)
    expect(up.connections()).toBe(0)
  })

  it('says 502 when the checked address cannot be reached', async () => {
    const proxy = await startGuardProxy({ resolve: async () => [PUBLIC], dial: () => connect({ host: '127.0.0.1', port: 1 }) })
    cleanup.push(() => proxy.close())
    const got = await talk(proxy.port, 'CONNECT example.com:443 HTTP/1.1\r\n\r\n')
    expect(got.startsWith('HTTP/1.1 502')).toBe(true)
  })
})
