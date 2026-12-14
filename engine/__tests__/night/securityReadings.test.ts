// The security watch's readers (engine/night/security/windowsReadings.ts, packages.ts). Every answer here is made up
// in the shape the real one has (PowerShell's ConvertTo-Json of the batch, `tailscale status --json`, `tailscale serve
// status --json`, OSV's querybatch and vulns answers); no case reads this PC or calls OSV.
import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll } from 'vitest'
import { batchScript, noneRead, parseBatch, parseServeStatus, parseTailscaleStatus, psQuote, PARTS } from '../../night/security/windowsReadings.js'
import { batchAnswer } from './securityFixtures.js'
import { holeSummary, knownHoles, npmPackages, pythonPackages, readPackages, repoPackages } from '../../night/security/packages.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'cynco-night-read-')); dirs.push(d); return d }

const ok = (value: unknown) => ({ ok: true, value })

describe('the batch script', () => {
  it('reads every part, writes nothing, and carries the token path as a quoted literal', () => {
    const s = batchScript("C:\\Users\\o'brien\\.cynco\\tokens.json")
    expect(s.startsWith("$tokenPath = 'C:\\Users\\o''brien\\.cynco\\tokens.json'")).toBe(true)
    for (const p of PARTS) expect(s).toContain(`Read-Part '${p}'`)
    // Nothing that changes a setting, stops a process or writes a file.
    expect(s).not.toMatch(/\b(Set-|Remove-|Stop-|New-Item|Disable-|Enable-|Out-File|Add-Content|Register-|Unregister-|netsh|reg add|sc\.exe)/i)
    expect(psQuote("a'b")).toBe("'a''b'")
  })
})

describe('parseBatch', () => {
  it('turns each part into its reading', () => {
    const r = parseBatch(batchAnswer())
    expect(r.listeners).toEqual({ ok: true, value: expect.arrayContaining([{ address: '0.0.0.0', port: 135, pid: 900, program: 'svchost.exe' }]) })
    expect(r.listeners.ok && r.listeners.value[0]!.program).toBe('C:\\Tools\\bun\\bun.exe')
    expect(r.runKeys).toEqual({ ok: true, value: [{ key: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', name: 'Chat app', command: '"C:\\Apps\\chat.exe" --minimized' }] })
    expect(r.startupFiles.ok && r.startupFiles.value.map(f => f.name)).toEqual(['Notes.lnk'])
    expect(r.remote).toEqual({ ok: true, value: { rdp: false, sshd: '' } })
    expect(r.tokenAcl).toEqual({ ok: true, value: { missing: false, me: 'DESK\\owner', others: [] } })
    expect(r.defender).toEqual({ ok: true, value: { realTime: true, antivirus: true, service: true, updated: '2026-12-13T21:00:00.0000000Z', ageDays: 0 } })
    expect(r.cpuMs).toBe(2078)
    const t = r.tailscale.ok && r.tailscale.value
    expect(t && t.installed && t.keyExpiry).toBe('2027-03-01T00:00:00Z')
    expect(t && t.installed && t.peers).toEqual({ ok: true, value: [{ id: 'nPEER1', host: 'phone-one', os: 'android' }, { id: 'nPEER2', host: 'little-box', os: 'linux' }] })
  })

  it('a part that failed is not read, with its reason, and the others still are', () => {
    const r = parseBatch(batchAnswer({ defender: { ok: false, why: 'Access denied.\r\nAt line:1' }, admins: undefined }))
    expect(r.defender).toEqual({ ok: false, why: 'Access denied.' })
    expect(r.admins).toEqual({ ok: false, why: 'the batch did not answer the part admins' })
    expect(r.firewall.ok).toBe(true)
  })

  it('an answer of the wrong shape is not read, never a made-up value', () => {
    const r = parseBatch(batchAnswer({ restart: ok([{ updates: true }, { updates: false }]) }))
    expect(r.restart.ok).toBe(false)
  })

  it('a token file others may open is named; a missing one is said', () => {
    const r = parseBatch(batchAnswer({ tokenAcl: ok({ missing: false, me: 'DESK\\owner', allowed: ['DESK\\owner', 'BUILTIN\\Users', 'NT AUTHORITY\\SYSTEM'] }) }))
    expect(r.tokenAcl).toEqual({ ok: true, value: { missing: false, me: 'DESK\\owner', others: ['BUILTIN\\Users', 'NT AUTHORITY\\SYSTEM'] } })
    expect(parseBatch(batchAnswer({ tokenAcl: ok({ missing: true }) })).tokenAcl).toEqual({ ok: true, value: { missing: true } })
  })

  it('Tailscale not installed, or a status that is not JSON, is said as such', () => {
    expect(parseBatch(batchAnswer({ tailscale: ok({ installed: false }) })).tailscale).toEqual({ ok: true, value: { installed: false } })
    const r = parseBatch(batchAnswer({ tailscale: ok({ installed: true, status: 'failed to connect to local tailscaled; it doesn\'t appear to be running\r\n', serve: '{}' }) }))
    const t = r.tailscale.ok && r.tailscale.value
    expect(t && t.installed && t.peers).toEqual({ ok: false, why: expect.stringContaining('failed to connect to local tailscaled') })
    expect(t && t.installed && t.serve).toEqual({ ok: true, value: { routes: [], funnel: [] } })
  })

  it('PowerShell text before the JSON and a control character inside it are read', () => {
    const r = parseBatch(`WARNING: something\r\n${batchAnswer({ runKeys: ok({ key: 'k', name: 'odd\u0007name', command: 'x' }) })}`)
    expect(r.runKeys.ok && r.runKeys.value[0]!.name).toBe('odd\u0007name')
  })

  it('no answer at all is an error the caller makes into "not read" for every part', () => {
    expect(() => parseBatch('')).toThrow(/nothing that can be read/)
    const none = noneRead('the PowerShell that reads Windows did not finish')
    expect(PARTS.every(p => none[p].ok === false)).toBe(true)
  })
})

describe('Tailscale\'s answers', () => {
  it('serve: each route, a TCP forward, and the ports Funnel opens', () => {
    const s = parseServeStatus(JSON.stringify({
      TCP: { 443: { HTTPS: true }, 2222: { TCPForward: '127.0.0.1:22' } },
      Web: { 'desk.example.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:9443' }, '/files': { Path: 'C:\\Share' } } } },
      AllowFunnel: { 'desk.example.ts.net:443': true },
    }))
    expect(s.routes).toEqual([
      { port: '2222', path: '(all of it)', target: '127.0.0.1:22' },
      { port: '443', path: '/', target: 'http://127.0.0.1:9443' },
      { port: '443', path: '/files', target: 'the folder C:\\Share' },
    ])
    expect(s.funnel).toEqual(['443'])
    expect(parseServeStatus('No serve config\n')).toEqual({ routes: [], funnel: [] })
  })

  it('status: a peer without an ID is keyed by its node key; no expiry is null', () => {
    const s = parseTailscaleStatus(JSON.stringify({ Self: { HostName: 'desk' }, Peer: { 'nodekey:ccc': { HostName: 'tv', OS: '' } } }))
    expect(s).toEqual({ peers: [{ id: 'nodekey:ccc', host: 'tv', os: '' }], keyExpiry: null })
    expect(() => parseTailscaleStatus('{"x":1}')).toThrow()
  })
})

describe('the packages', () => {
  const LOCK = { name: 'repo', lockfileVersion: 3, packages: {
    '': { name: 'repo', version: '1.0.0' },
    'node_modules/left-pad': { version: '1.3.0' },
    'node_modules/@scope/thing': { version: '2.0.1' },
    'node_modules/a/node_modules/left-pad': { version: '1.3.0' },
    'node_modules/local-dep': { link: true, resolved: '../x' },
  } }

  it('an npm lock file gives each pinned package once, not the project itself or a link', () => {
    expect(npmPackages(LOCK, 'package-lock.json')).toEqual([
      { ecosystem: 'npm', name: 'left-pad', version: '1.3.0', from: 'package-lock.json' },
      { ecosystem: 'npm', name: '@scope/thing', version: '2.0.1', from: 'package-lock.json' },
    ])
    expect(() => npmPackages({ dependencies: {} }, 'old.json')).toThrow(/version 2 or 3/)
  })

  it('Python: only an exact pin can be asked; a range is named as not asked', () => {
    const req = pythonPackages('# tools\nrequests==2.31.0\nnumpy>=1.26,<2  # math\n-r other.txt\nrich[jupyter]==13.7.1 ; python_version >= "3.10"\n', 'scripts/requirements.txt')
    expect(req.pinned).toEqual([
      { ecosystem: 'PyPI', name: 'requests', version: '2.31.0', from: 'scripts/requirements.txt' },
      { ecosystem: 'PyPI', name: 'rich', version: '13.7.1', from: 'scripts/requirements.txt' },
    ])
    expect(req.unpinned).toEqual(['numpy'])
    const toml = pythonPackages('[project]\ndependencies = [\n    "textual>=1.0.0,<2",\n    "httpx==0.27.0",\n]\n', 'tui/pyproject.toml')
    expect(toml.pinned.map(p => p.name)).toEqual(['httpx'])
    expect(toml.unpinned).toEqual(['textual'])
  })

  it('reads the lock files of a repository folder', () => {
    const root = scratch()
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify(LOCK))
    mkdirSync(join(root, 'tui'))
    writeFileSync(join(root, 'tui', 'pyproject.toml'), 'dependencies = [\n  "pyyaml>=6.0,<7",\n]\n')
    const r = repoPackages(root)
    expect(r.pkgs.map(p => p.name)).toEqual(['left-pad', '@scope/thing'])
    expect(r.unpinned).toEqual(['pyyaml (tui/pyproject.toml)'])
  })

  it('OSV is sent the public names and versions and nothing else; a hole is named with its summary', async () => {
    const asked: Array<{ url: string; init: RequestInit }> = []
    const fetchImpl = (async (url: string, init: RequestInit) => {
      asked.push({ url, init })
      if (url.endsWith('/querybatch')) return Response.json({ results: [{ vulns: [{ id: 'GHSA-xxxx-yyyy-zzzz', modified: '2026-01-01T00:00:00Z' }] }, {}] })
      return Response.json({ id: 'GHSA-xxxx-yyyy-zzzz', summary: 'Prototype pollution in left-pad\nmore', aliases: ['CVE-2026-0001'] })
    }) as unknown as typeof fetch
    const holes = await knownHoles(npmPackages(LOCK, 'package-lock.json'), fetchImpl)
    expect(holes).toEqual([{ id: 'GHSA-xxxx-yyyy-zzzz', pkg: 'left-pad (package-lock.json)', version: '1.3.0', summary: 'Prototype pollution in left-pad, CVE-2026-0001' }])
    expect(asked[0]!.url).toBe('https://api.osv.dev/v1/querybatch')
    expect(JSON.parse(String(asked[0]!.init.body))).toEqual({ queries: [
      { package: { name: 'left-pad', ecosystem: 'npm' }, version: '1.3.0' },
      { package: { name: '@scope/thing', ecosystem: 'npm' }, version: '2.0.1' },
    ] })
    const headers = asked[0]!.init.headers as Record<string, string>
    expect(headers['User-Agent']).toBe('security-watch')
    expect(Object.keys(headers).map(h => h.toLowerCase())).not.toContain('authorization')
    expect(asked[1]!.url).toBe('https://api.osv.dev/v1/vulns/GHSA-xxxx-yyyy-zzzz')
  })

  it('a hole already known is not asked again: a night with no new hole is one request; one id is asked once', async () => {
    const urls: string[] = []
    const fetchImpl = (async (url: string) => {
      urls.push(url)
      if (url.endsWith('/querybatch')) return Response.json({ results: [{ vulns: [{ id: 'GHSA-xxxx-yyyy-zzzz' }, { id: 'GHSA-new1' }] }, { vulns: [{ id: 'GHSA-new1' }] }] })
      return Response.json({ summary: 'New one' })
    }) as unknown as typeof fetch
    const pkgs = npmPackages(LOCK, 'package-lock.json')
    const holes = await knownHoles(pkgs, fetchImpl, new Set(['ghsa-xxxx-yyyy-zzzz']))
    expect(urls).toEqual(['https://api.osv.dev/v1/querybatch', 'https://api.osv.dev/v1/vulns/GHSA-new1'])
    expect(holes.map(h => [h.id, h.summary])).toEqual([['GHSA-xxxx-yyyy-zzzz', null], ['GHSA-new1', 'New one'], ['GHSA-new1', 'New one']])
    urls.length = 0
    await knownHoles(pkgs, fetchImpl, new Set(['ghsa-xxxx-yyyy-zzzz', 'ghsa-new1']))
    expect(urls).toEqual(['https://api.osv.dev/v1/querybatch'])
  })

  it('a failed request is "not read" and one line in the log; offline asks nothing', async () => {
    const root = scratch()
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify(LOCK))
    const lines: string[] = []
    const failing = (async () => new Response('no', { status: 503 })) as unknown as typeof fetch
    expect(await readPackages({ root, fetchImpl: failing, offline: false, log: l => lines.push(l) })).toEqual({ ok: false, why: 'the look-up at OSV failed (/v1/querybatch answered 503)' })
    expect(lines).toHaveLength(1)
    let called = false
    const r = await readPackages({ root, fetchImpl: (async () => { called = true; return Response.json({}) }) as unknown as typeof fetch, offline: true, log: () => {} })
    expect(r).toEqual({ ok: false, why: 'the look-up is switched off (LOCALCODE_NIGHT_SHIFT=offline)' })
    expect(called).toBe(false)
  })

  it('a summary is one plain line, from the details when there is no summary', () => {
    expect(holeSummary({ details: '\n\nThe parser\u202e overflows\non long input' })).toBe('The parser overflows')
    expect(holeSummary({})).toBe('no summary given')
  })
})
