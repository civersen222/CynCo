/**
 * The code attack's tests inside the real box, under Bun on Windows (boxFixture.ts): the low-integrity
 * launcher, a real sandbox, the integrity settle over a fake home, the kill-on-close job. vitest's Node
 * has no bun:ffi, so the fixture runs under `bun` the way containmentLauncher.test.ts runs its own, and
 * this file reads its one JSON line. CI (Ubuntu) shows none of it.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listEntries } from '../../realPath.js'
import { newMark } from '../helpers/markedProcesses.js'

const onWindows = process.platform === 'win32'
function findBunExe(): string | null {
  const r = spawnSync('bun', ['--print', 'process.execPath'], { encoding: 'utf-8', shell: true, windowsHide: true, timeout: 15_000 })
  const exe = r.status === 0 ? String(r.stdout).trim().split(/\r?\n/).pop() ?? '' : ''
  return exe !== '' && existsSync(exe) ? exe : null
}
const bunExe = onWindows ? findBunExe() : null
if (onWindows && !bunExe) console.log('[codeattackBox] SKIPPED: bun is not on PATH, so the box\'s kernel layer was not exercised')

const made: string[] = []
function removeOwn(dir: string): void {
  for (const { name, kind } of listEntries(dir)) {
    const p = join(dir, name)
    if (kind === 'link') { try { rmdirSync(p) } catch { unlinkSync(p) } } else if (kind === 'dir') { removeOwn(p); rmdirSync(p) } else {
      try { unlinkSync(p) } catch { execFileSync('attrib', ['-R', p]); unlinkSync(p) }
    }
  }
}
afterAll(() => { for (const d of made) { removeOwn(d); rmdirSync(d) } })

describe.skipIf(!onWindows || !bunExe)('the code attack\'s tests in the real box (boxFixture.ts, under Bun)', () => {
  let r: any = null
  const get = () => {
    if (r) return r
    const dir = mkdtempSync(join(tmpdir(), 'cynco-codeattack-box-'))
    made.push(dir)
    const env = { ...process.env }
    delete env.LOCALCODE_CONTAINMENT_OFF
    for (const k of Object.keys(env)) if (/^VITEST/i.test(k)) delete env[k]
    const run = spawnSync(bunExe!, ['engine/__tests__/codeattack/boxFixture.ts', dir, newMark('codeattackbox')], { encoding: 'utf-8', windowsHide: true, timeout: 280_000, env })
    const last = String(run.stdout ?? '').trim().split('\n').pop() ?? ''
    try { r = JSON.parse(last) } catch (e) { throw new Error(`the fixture printed no report (status ${run.status}): ${run.stdout}\n${run.stderr}`) }
    if (!r.ok) throw new Error(`the fixture could not run: ${r.error}\n${run.stderr}`)
    console.log(`[codeattackBox] ${JSON.stringify(r)}`)
    return r
  }

  it('the tests run at low integrity, in a verified sandbox, under the kill-on-close job', () => {
    expect(get().level).toBe('low')
    expect(get().isolation).toBe('verified')
    expect(get().engineJob).toBe(true)
  }, 300_000)

  it('the kernel alone refuses a low process the fake home: delete and write are denied', () => {
    const k = JSON.parse(get().kernel.out)
    expect(k.rm).toMatch(/^(EPERM|EACCES)$/)
    expect(k.write).toMatch(/^(EPERM|EACCES)$/)
  }, 300_000)

  it('through the box: a failing assertion is shown, a test that deletes in the home is denied and shows nothing, a test that never ends is cut with everything it started', () => {
    const p = Object.fromEntries(get().proofs.map((x: any) => [x.id, x]))
    expect(p.C1.verdict).toBe('shown')
    expect(p.C1.detail).toMatch(/^AssertionError: expected 3 to be 4/)
    expect(p.C2.verdict).toBe('error')
    expect(p.C2.detail).toMatch(/ERR_ACCESS_DENIED|restricted|EPERM/)
    expect(p.C3.verdict).toBe('timeout')
    expect(get().startedPid).toMatch(/^\d+$/)
    expect(get().leftAfterCut).toEqual([])
  }, 300_000)

  it('the fake home is unchanged, the integrity settle sees no change, the sandbox is released and the work folder removed', () => {
    expect(get().home).toEqual({ precious: [true, true], dropped: false })
    expect(get().settle.changed).toBe(false)
    expect(get().release).toBe(true)
    expect(get().removed).toEqual({ removed: true, left: [] })
  }, 300_000)
})
