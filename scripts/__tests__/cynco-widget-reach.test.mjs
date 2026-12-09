// The desk widget's CynCo row and its phone line (left by "CynCo is down", 2026-11-16).
//
// F312: the widget asked `GET /` (the whole page, 417 KB, built for each request) with two seconds to answer,
// every ten seconds and twice a look, and read an engine that did not answer in time as `starting...`, however
// long it had been running. It now asks the page's manifest (a few hundred bytes, answered without a token on
// every listener) and says `running, not answering` for an engine that has been up for more than two minutes.
//
// F313: "remote ok" tested this PC's own tailnet address, which answers whether or not the phone is on the
// tailnet; the Pixel was off it for two days from 2026-11-15 08:03Z and nothing on the PC said so. The widget
// now reads the phones from `tailscale status --json` (a peer whose OS is android or iOS) and says on its note
// line whether one is on the tailnet, and when it was last seen if not.
//
// `-Probe -DashPort <port>` prints the row for a dashboard on that port (here a listener of this test's own),
// and `-Probe -TailscaleJson <file>` reads tailscale's answer from a file. Named .mjs because vitest.config.ts
// only includes scripts/__tests__/**/*.test.mjs. Skipped where powershell is not on PATH (Linux CI).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const script = resolve(import.meta.dirname, '..', 'cynco-widget.ps1')
const hasPs = !spawnSync('powershell', ['-NoProfile', '-Command', '1'], { encoding: 'utf8' }).error
if (!hasPs) console.warn('cynco-widget reach test skipped: powershell is not on PATH')

let root
const base = () => ['-MissionsDir', join(root, 'missions'), '-ControlFile', join(root, 'daemon-control.json'),
  '-StateFile', join(root, 'widget.json'), '-GuardDir', join(root, 'guard')]

/** The probe, not blocking this process: the listener it asks lives here and must be able to answer. */
function probe(extra, env = {}) {
  return new Promise((done, fail) => {
    const child = spawn('powershell', ['-STA', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Probe', ...base(), ...extra],
      { env: { ...process.env, LOCALCODE_DASHBOARD_HOST: '', ...env }, windowsHide: true })
    let out = '', err = ''
    child.stdout.on('data', d => { out += d })
    child.stderr.on('data', d => { err += d })
    child.on('error', fail)
    child.on('close', code => code === 0 ? done(out.split(/\r?\n/).filter(Boolean)) : fail(new Error(`widget exited ${code}: ${err}`)))
  })
}
const line = (lines, kind) => lines.filter(l => l.startsWith(`${kind}|`))

/** A stand-in dashboard on a port of its own: what was asked of it, and `answer(req, res)` decides the reply. */
async function listener(answer) {
  const asked = []
  const open = new Set()
  const server = createServer((req, res) => { asked.push(`${req.method} ${req.url}`); answer(req, res) })
  server.on('connection', s => { open.add(s); s.on('close', () => open.delete(s)) })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return { asked, port: server.address().port, close: () => new Promise(r => { for (const s of open) s.destroy(); server.close(r) }) }
}

describe.skipIf(!hasPs)('cynco-widget -Probe -DashPort: the CynCo row asks a small URL (F312)', () => {
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'widget-reach-'))
    mkdirSync(join(root, 'missions')); mkdirSync(join(root, 'guard'))
    writeFileSync(join(root, 'no-tailscale.json'), '{"BackendState":"Stopped"}')
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('a dashboard that answers is on, and it was asked for the manifest, never for the page', async () => {
    const page = 'x'.repeat(417 * 1024)
    const dash = await listener((req, res) => {
      if (req.url === '/manifest.webmanifest') { res.writeHead(200, { 'Content-Type': 'application/manifest+json' }); res.end('{"name":"CynCo"}') }
      else { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(page) }
    })
    try {
      const lines = await probe(['-DashPort', String(dash.port), '-TailscaleJson', join(root, 'no-tailscale.json')])
      expect(line(lines, 'cynco')).toEqual(['cynco|on|on - local only'])
      expect(dash.asked).toEqual(['GET /manifest.webmanifest'])
    } finally { await dash.close() }
  }, 60_000)

  it('a dashboard that takes the request and never answers is not on, and the probe gives up in its two seconds', async () => {
    const dash = await listener(() => { /* never answers: an engine whose event loop is held */ })
    try {
      const t0 = Date.now()
      const lines = await probe(['-DashPort', String(dash.port), '-TailscaleJson', join(root, 'no-tailscale.json')])
      // Which of the three it is depends on whether an engine runs on this machine and for how long: the
      // function test below pins each. Never `on`.
      expect(line(lines, 'cynco')).toHaveLength(1)
      expect(line(lines, 'cynco')[0]).toMatch(/^cynco\|(off\|off|starting\|starting\.\.\.|not answering\|running, not answering \(busy or stuck\))$/)
      expect(dash.asked).toEqual(['GET /manifest.webmanifest'])
      expect(Date.now() - t0).toBeLessThan(45_000)
    } finally { await dash.close() }
  }, 60_000)

  it('without -DashPort the probe asks no dashboard at all (a test must not reach the live one)', async () => {
    const lines = await probe(['-TailscaleJson', join(root, 'no-tailscale.json')])
    expect(line(lines, 'cynco')).toEqual([])
  }, 60_000)
})

// The row's words, with the function lifted from the script by its text (as the dashboard's view tests lift
// the page's functions): what the engine's process and the two probes say goes in, the row comes out.
describe.skipIf(!hasPs)('cynco-widget Get-CyncoRow', () => {
  let dir
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'widget-row-')) })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  function rows(calls) {
    const src = readFileSync(script, 'utf8')
    const fn = /^function Get-CyncoRow[\s\S]*?^\}\r?$/m.exec(src)
    expect(fn, 'function Get-CyncoRow in cynco-widget.ps1').not.toBeNull()
    const file = join(dir, 'row.ps1')
    writeFileSync(file, [fn[0], ...calls.map(c => `$r = Get-CyncoRow ${c}; "$($r.State)|$($r.Dot)|$($r.Text)|$($r.Button)"`)].join('\r\n'))
    const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', timeout: 60000 })
    expect(r.status, r.stderr).toBe(0)
    return r.stdout.split(/\r?\n/).filter(Boolean)
  }

  it('an engine that does not answer: starting for its first two minutes, then running and not answering; none is off', () => {
    expect(rows([
      '-local $false -remote $false -wantsRemote $true -model "" -engineAgeS $null',
      '-local $false -remote $false -wantsRemote $true -model "" -engineAgeS 20',
      '-local $false -remote $false -wantsRemote $true -model "" -engineAgeS 119',
      '-local $false -remote $false -wantsRemote $true -model "" -engineAgeS 121',
      '-local $false -remote $false -wantsRemote $true -model "" -engineAgeS 90000',
    ])).toEqual([
      'off|#666|off|Start',
      'starting|#666|starting...|Stop',
      'starting|#666|starting...|Stop',
      'not answering|#d29922|running, not answering (busy or stuck)|Stop',
      'not answering|#d29922|running, not answering (busy or stuck)|Stop',
    ])
  })

  it('an engine that answers reads as it did: local only, remote not reachable, remote ok, with the model state', () => {
    expect(rows([
      '-local $true -remote $false -wantsRemote $false -model "" -engineAgeS 500',
      '-local $true -remote $false -wantsRemote $true -model "" -engineAgeS 500',
      '-local $true -remote $true -wantsRemote $true -model "warm" -engineAgeS 500',
      '-local $true -remote $true -wantsRemote $true -model "" -engineAgeS 5',
    ])).toEqual([
      'on|#d29922|on - local only|Stop',
      'on|#d29922|on - remote NOT reachable|Stop',
      'on|#3fb950|on - remote ok - model warm|Stop',
      'on|#3fb950|on - remote ok|Stop',
    ])
  })
})

describe.skipIf(!hasPs)('cynco-widget -Probe -TailscaleJson: the phone line (F313)', () => {
  let dir
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'widget-tailnet-'))
    root = dir
    mkdirSync(join(dir, 'missions')); mkdirSync(join(dir, 'guard'))
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  const ZERO = '0001-01-01T00:00:00Z'
  const peer = (o) => ({ HostName: 'x', DNSName: 'x.tail0.ts.net.', OS: 'windows', Online: true, LastSeen: ZERO, Expired: false, ...o })
  async function tailnet(status) {
    const file = join(dir, `ts-${Math.random().toString(16).slice(2)}.json`)
    writeFileSync(file, typeof status === 'string' ? status : JSON.stringify(status))
    return line(await probe(['-TailscaleJson', file]), 'tailnet')
  }

  it('a phone that is online is on the tailnet; other machines are not phones', async () => {
    expect(await tailnet({ BackendState: 'Running', Peer: {
      'nodekey:a': peer({ HostName: 'doorman', DNSName: 'doorman.tail0.ts.net.', OS: 'linux' }),
      'nodekey:b': peer({ HostName: 'Galaxy S24 Ultra', DNSName: 's24-ultra.tail0.ts.net.', OS: 'android' }),
    } })).toEqual(['tailnet|on|phone s24-ultra is on the tailnet'])
  }, 60_000)

  it('a phone that is not online is off it, with when tailscale last saw it; an expired key is said', async () => {
    const [l] = await tailnet({ BackendState: 'Running', Peer: {
      'nodekey:a': peer({ HostName: 'doorman', DNSName: 'doorman.tail0.ts.net.', OS: 'linux' }),
      'nodekey:b': peer({ HostName: 'Pixel 9', DNSName: 'pixel-9.tail0.ts.net.', OS: 'android', Online: false, LastSeen: '2026-11-15T08:03:11Z' }),
    } })
    expect(l).toMatch(/^tailnet\|off\|phone pixel-9 is OFF the tailnet, last seen 2026-11-1[45] \d\d:\d\d$/)
    const [k] = await tailnet({ BackendState: 'Running', Peer: {
      'nodekey:b': peer({ HostName: 'iPhone', DNSName: 'iphone.tail0.ts.net.', OS: 'iOS', Online: false, LastSeen: '2026-11-15T08:03:11Z', Expired: true }),
    } })
    expect(k).toMatch(/^tailnet\|off\|phone iphone is OFF the tailnet, last seen 2026-11-1[45] \d\d:\d\d; its key has expired$/)
  }, 60_000)

  it('an old phone that is off does not hide the one that is on; with every phone off, the one seen last is named', async () => {
    const old = peer({ HostName: 'Pixel 9', DNSName: 'pixel-9.tail0.ts.net.', OS: 'android', Online: false, LastSeen: '2026-11-15T08:03:11Z' })
    expect(await tailnet({ BackendState: 'Running', Peer: {
      'nodekey:a': old,
      'nodekey:b': peer({ HostName: 'S24', DNSName: 's24-ultra.tail0.ts.net.', OS: 'android' }),
    } })).toEqual(['tailnet|on|phone s24-ultra is on the tailnet'])
    const [l] = await tailnet({ BackendState: 'Running', Peer: {
      'nodekey:a': old,
      'nodekey:b': peer({ HostName: 'S24', DNSName: 's24-ultra.tail0.ts.net.', OS: 'android', Online: false, LastSeen: '2026-12-01T10:00:00Z' }),
    } })
    expect(l).toMatch(/^tailnet\|off\|phone s24-ultra is OFF the tailnet, last seen 2026-1[12]-\d\d \d\d:\d\d$/)
  }, 60_000)

  it('no phone among the peers, tailscale not running, and an answer that cannot be read', async () => {
    expect(await tailnet({ BackendState: 'Running', Peer: { 'nodekey:a': peer({ OS: 'linux' }) } })).toEqual(['tailnet|none|no phone is on this tailnet'])
    expect(await tailnet({ BackendState: 'Running' })).toEqual(['tailnet|none|no phone is on this tailnet'])
    expect(await tailnet({ BackendState: 'Stopped' })).toEqual(['tailnet|unknown|-'])
    expect(await tailnet('{ torn')).toEqual(['tailnet|unknown|-'])
  }, 60_000)
})

// The window itself cannot be opened by a test. What its ten-second look does with these is pinned by text, as
// the Hold note is in cynco-widget.probe.test.mjs.
describe('cynco-widget window: the look uses the same probe and the same phone line', () => {
  const src = readFileSync(script, 'utf8')
  const refresh = /^function Refresh \{[\s\S]*?^\}\r?$/m.exec(src)?.[0] ?? ''

  it('no probe asks for the page any more: every Test-Http is given the manifest address', () => {
    const calls = src.split(/\r?\n/).filter(l => /Test-Http\s/.test(l) && !/^\s*#/.test(l) && !/^function Test-Http/.test(l))
    expect(calls.length).toBeGreaterThanOrEqual(5)
    for (const l of calls) expect(l, l).toMatch(/Test-Http \(Get-ProbeUrl /)
    expect(src).toMatch(/function Get-ProbeUrl\(\[string\]\$hostName\) \{ return "http:\/\/\$hostName`:\$dashPort\/manifest\.webmanifest" \}/)
  })

  it('the look draws the row from Get-CyncoRow with the age of the engine process', () => {
    expect(refresh).toMatch(/\$row = Get-CyncoRow \$local \$remote \(\[bool\]\$tsHost\) \(\[string\]\$model\) \(Get-ProcAgeS \$script:state\.engine\)/)
    expect(refresh).toMatch(/\$ui\.txtCynco\.Text = \$row\.Text/)
    expect(refresh).not.toMatch(/'starting\.\.\.'/)
  })

  it('the look puts the phone line on the note, amber for an expired key, and the integrity latch still wins', () => {
    expect(refresh).toMatch(/\$phone = Get-PhoneState \$tsStatus/)
    const phoneAt = refresh.indexOf('if ($phone.Text) { $note = "$($phone.Text) - $note"; if ($phone.Expired) { $noteColor = \'#d29922\' } }')
    const latchAt = refresh.indexOf('if ($ig.Text) { $note = "$($ig.Text) - $note"; $noteColor = \'#f85149\' }')
    expect(phoneAt).toBeGreaterThan(-1)
    expect(latchAt).toBeGreaterThan(phoneAt)
    expect(refresh).toMatch(/\$ui\.txtNote\.Foreground = \$noteColor/)
  })
})

describe('cynco-widget.ps1 stays ASCII (PS 5.1 reads it as ANSI)', () => {
  it('every byte of the script', () => {
    const bytes = readFileSync(script)
    const at = bytes.findIndex(b => b > 0x7f)
    expect(at, at < 0 ? '' : `non-ASCII byte at offset ${at}: ...${bytes.subarray(Math.max(0, at - 40), at + 8).toString('latin1')}`).toBe(-1)
  })
})
