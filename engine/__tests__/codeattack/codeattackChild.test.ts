/**
 * The code attack's model phase through the REAL child (childFixture.ts, under Bun on Windows): the real
 * `oneShotModel`, the real `TaskRunner`, the real `bun --no-install engine/main.ts --run-task` in a real
 * `daemon-task` sandbox, with a fake home, a scratch CYNCO_HOME, the test's own guard, audit, sandbox and
 * models folders, and a stand-in model server on port 0 reached through the `openai-compat` provider. No
 * model is loaded and no live folder or service is used. CI (Ubuntu) shows none of it.
 *
 * Before 2026-12-14's fix the child refused to boot at step 6: the attack took its baseline under a run id
 * of its own and the child's presence tripwire found none under the child's (`REFUSED: integrity: no
 * integrity baseline exists for run daemon-codeattack-attack-...`).
 */
import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listEntries } from '../../realPath.js'

const onWindows = process.platform === 'win32'
function findBunExe(): string | null {
  const r = spawnSync('bun', ['--print', 'process.execPath'], { encoding: 'utf-8', shell: true, windowsHide: true, timeout: 15_000 })
  const exe = r.status === 0 ? String(r.stdout).trim().split(/\r?\n/).pop() ?? '' : ''
  return exe !== '' && existsSync(exe) ? exe : null
}
const bunExe = onWindows ? findBunExe() : null
if (onWindows && !bunExe) console.log('[codeattackChild] SKIPPED: bun is not on PATH, so the real child was not started')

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

describe.skipIf(!onWindows || !bunExe)('the model phase through the real one-shot child (childFixture.ts, under Bun)', () => {
  let r: any = null
  const get = () => {
    if (r) return r
    const dir = mkdtempSync(join(tmpdir(), 'cynco-codeattack-child-'))
    made.push(dir)
    const run = spawnSync(bunExe!, ['engine/__tests__/codeattack/childFixture.ts', dir], { encoding: 'utf-8', windowsHide: true, timeout: 280_000 })
    const last = String(run.stdout ?? '').trim().split('\n').pop() ?? ''
    try { r = JSON.parse(last) } catch { throw new Error(`the fixture printed no report (status ${run.status}): ${run.stdout}\n${run.stderr}`) }
    if (!r.ok) throw new Error(`the fixture could not run: ${r.error}`)
    console.log(`[codeattackChild] ${JSON.stringify({ ms: r.ms, outcome: r.outcome, boot: r.boot })}`)
    return r
  }

  it('the child boots through every containment step, its tripwire on, and reaches the stand-in model', () => {
    expect(get().threw).toBeNull()
    const boot: string[] = get().boot
    expect(boot.some(l => /\[guard\] integrity baseline daemon-codeattack-attack-\d{8}T\d{6}-[0-9a-f]{4}:/.test(l)), boot.join('\n')).toBe(true)
    expect(boot.some(l => /\[containment\] run daemon-codeattack-attack-.*: verified/.test(l)), boot.join('\n')).toBe(true)
    expect(boot.some(l => /\[integrity\] tripwire on:/.test(l)), boot.join('\n')).toBe(true)
    expect(boot.some(l => /refused|REFUSED/.test(l)), boot.join('\n')).toBe(false)
    expect(get().chats.length).toBe(3)
  }, 300_000)

  it('the model is offered the four tools only; its Write lands in the clone, its Bash is refused by the pin and runs nothing', () => {
    for (const c of get().chats) expect([...c.tools].sort()).toEqual(['Glob', 'Grep', 'Read', 'Write'])
    expect(get().claimsWritten).toBe('{"claims":[]}')
    expect(get().boot).toContain('[task:attack] [loop] BLOCKED (not in allowedTools): Bash')
    expect(get().pwned).toBe(false)
    expect(get().keep).toBe('must survive\n')
  }, 300_000)

  it('the outcome is one the attack reads, and the baseline of the child\'s run is settled and closed, with no latch', () => {
    expect(get().outcome).toEqual({ ok: true, summary: 'no claims', recommendations: [] })
    expect(get().openBaselines).toEqual([])
    expect(get().latch).toBe(false)
    const settles = get().settled as Array<{ run: string; kind: string; changed: boolean }>
    expect(settles.some(s => /^daemon-codeattack-attack-/.test(s.run) && s.kind === 'settle' && s.changed === false), JSON.stringify(settles)).toBe(true)
  }, 300_000)
})
