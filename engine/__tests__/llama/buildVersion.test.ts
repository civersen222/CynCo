/**
 * The build a descriptor names is asked of the binary that will run, never assumed from its folder:
 * `<binary> --version`, owned and capped, read for its build number only (never the commit).
 */
import { describe, expect, it } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildRefusal, parseServerBuild, readServerVersion, VERSION_CAP_MS } from '../../llama/buildVersion.js'

describe('parseServerBuild', () => {
  it.each([
    ['version: 9529 (96fbe0039)\nbuilt with MSVC 19.44 for x64', 'b9529'],
    ['version: 1.1.0-dev (build 12973, commit 59b716523)', 'b12973'],
    ['load_backend: loaded CUDA backend\r\nversion: 1.1.0-dev (build 12973, commit 59b716523)\r\n', 'b12973'],
    ['version: 0 (unknown)', 'b0'], ['v24.1.0', null], ['', null],
  ])('parseServerBuild(%j) is %j', (text, build) => { expect(parseServerBuild(text)).toBe(build) })
})

describe('readServerVersion', () => {
  it('the cap is 20 s', () => { expect(VERSION_CAP_MS).toBe(20_000) })
  it('reads a real program\'s answer, from stdout and from stderr', async () => {
    const out = await readServerVersion(process.execPath)
    expect(out.ok && /^v\d+\./.test(out.text.trim())).toBe(true)
    const err = await readServerVersion(process.execPath, { argv: ['-e', 'console.error("version: 9529 (96fbe0039)")'] })
    expect(err.ok && parseServerBuild(err.text)).toBe('b9529')
  })
  it('a program that exits non-zero after printing its version is still an answer', async () => {
    const r = await readServerVersion(process.execPath, { argv: ['-e', 'console.log("version: 9529 (96fbe0039)"); process.exit(3)'] })
    expect(r.ok && parseServerBuild(r.text)).toBe('b9529')
  })
  it('a binary that is not there is an answer, not a throw', async () => {
    expect(await readServerVersion(join(tmpdir(), 'no-such-llama-server.exe'))).toEqual({ ok: false, why: expect.stringMatching(/could not be started/) })
  })
  it('an answer longer than its buffer is called that, not a start that failed (final fix wave of slice M2, item 16: m4)', async () => {
    const r = await readServerVersion(process.execPath, { argv: ['-e', 'process.stdout.write("x".repeat(2 * 1024 * 1024))'] })
    expect(r).toEqual({ ok: false, why: 'its answer to --version was longer than 1 MiB; it was ended' })
  })
  it('a binary that does not answer is ended at its cap, and that answer alone says it timed out (residual pass, item 3)', async () => {
    const t0 = Date.now()
    const r = await readServerVersion(process.execPath, { argv: ['-e', 'setTimeout(() => {}, 60000)'], capMs: 300 })
    expect(r).toEqual({ ok: false, why: expect.stringMatching(/did not answer within 300 ms/), timedOut: true })
    expect(Date.now() - t0).toBeLessThan(5000)
  })
})

describe('buildRefusal', () => {
  it('the same build is no refusal; another, an unreadable answer and no answer each name the binary and the descriptor', () => {
    const base = { binaryPath: 'H/bin-brain/llama-server.exe', descriptorFile: 'M/q/model.yaml' }
    expect(buildRefusal({ ...base, wanted: 'b9529', answer: { ok: true, text: 'version: 9529 (96fbe0039)' } })).toBeNull()
    expect(buildRefusal({ ...base, wanted: 'b12973', answer: { ok: true, text: 'version: 9529 (96fbe0039)' } }))
      .toMatch(/llama-server at H\/bin-brain\/llama-server\.exe reports build b9529 \("version: 9529 \(96fbe0039\)"\), but model\.yaml at M\/q\/model\.yaml says llama_build: b12973/)
    expect(buildRefusal({ ...base, wanted: 'b9529', answer: { ok: true, text: 'garbage' } })).toMatch(/its answer could not be read as a build/)
    expect(buildRefusal({ ...base, wanted: 'b9529', answer: { ok: false, why: 'did not answer within 20000 ms' } })).toMatch(/could not be asked its build \(did not answer within 20000 ms\)/)
    for (const answer of [{ ok: true as const, text: 'version: 9529 (96fbe0039)' }, { ok: true as const, text: 'garbage' }, { ok: false as const, why: 'x' }]) {
      const s = buildRefusal({ ...base, wanted: 'b12973', answer })!
      expect(s).toContain('H/bin-brain/llama-server.exe')
      expect(s).toContain('M/q/model.yaml')
      expect(s).toMatch(/bin-b12973/)
      expect(s).toMatch(/LOCALCODE_LLAMA_SERVER/)
    }
  })
})

describe('buildRefusal for the pinned build of a descriptor that names none (final fix wave, M3)', () => {
  it('says the descriptor names no llama_build and the pinned build is wanted, never that it says one, and points at bin-brain or bin', () => {
    const base = { binaryPath: 'H/bin/llama-server.exe', descriptorFile: 'M/q/model.yaml', wanted: 'b9529', pinned: true }
    expect(buildRefusal({ ...base, answer: { ok: true, text: 'version: 9529 (96fbe0039)' } })).toBeNull()
    for (const answer of [{ ok: true as const, text: 'version: 9600 (deadbeef)' }, { ok: true as const, text: 'garbage' }, { ok: false as const, why: 'x' }]) {
      const s = buildRefusal({ ...base, answer })!
      expect(s).toMatch(/model\.yaml at M\/q\/model\.yaml names no llama_build, so the pinned build b9529 is wanted/)
      expect(s).not.toMatch(/says llama_build/)
      expect(s).not.toMatch(/bin-b9529/)
      expect(s).toMatch(/bin-brain or bin folder of the CynCo home/)
      expect(s).toMatch(/LOCALCODE_LLAMA_SERVER/)
    }
    expect(buildRefusal({ ...base, answer: { ok: true, text: 'version: 9600 (deadbeef)' } })).toMatch(/reports build b9600 \("version: 9600 \(deadbeef\)"\), but model\.yaml/)
  })
})
