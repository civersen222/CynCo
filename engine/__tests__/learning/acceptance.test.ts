/**
 * The offline acceptance run (engine/learning/acceptance.ts): it crosses the chain in a temporary home, says each step
 * as passed, failed or not run, exits 1 when a step fails, and leaves nothing behind. The training child is a stand-in
 * here (the suite does not need PyTorch); the command run by hand uses the real one.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runAcceptance } from '../../learning/acceptance.js'
import type { JobRunner } from '../../learning/jobs.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SFT = JSON.stringify({ demo: 'sft', steps: 80, first_loss: 3.7, last_loss: 0.04, trainable: 736, frozen: 3672, base_unchanged: true, adapter_changed: true, neutral_equals_base: true })
const trained: JobRunner = async () => ({ code: 0, stdout: SFT })

describe('the offline acceptance run', () => {
  it('every step passes, in a temporary home that is gone afterwards, and nothing is said as a real gate', async () => {
    const lines: string[] = []
    const r = await runAcceptance({ root, run: trained, log: l => lines.push(l) })
    expect(r.steps.map(s => [s.name.slice(0, 28), s.result])).toEqual(r.steps.map(s => [s.name.slice(0, 28), 'passed']))
    expect(r.steps).toHaveLength(10)
    expect(r.code).toBe(0)
    expect(existsSync(r.home)).toBe(false)
    expect(lines.at(-1)).toMatch(/10 passed, 0 failed, 0 not run\. Fixtures and stand-ins only/)
  }, 120000)

  it('nothing is written outside its own temporary home: the CynCo home of the shell that runs it stays as it was', async () => {
    // The home a run by hand would have: the owner's. Here a folder of the test's own, empty before and after.
    const owners = mkdtempSync(join(tmpdir(), 'cynco-acceptance-owner-'))
    const before = process.env.CYNCO_HOME
    process.env.CYNCO_HOME = owners
    try {
      const r = await runAcceptance({ root, run: trained, log: () => {} })
      expect(r.code).toBe(0)
      expect(r.home).not.toBe(owners)
      expect(readdirSync(owners)).toEqual([])
    } finally {
      if (before === undefined) delete process.env.CYNCO_HOME
      else process.env.CYNCO_HOME = before
      rmSync(owners, { recursive: true, force: true })
    }
  }, 120000)

  it('a training that fails is a failed step and exit 1; the other steps still run', async () => {
    const r = await runAcceptance({ root, run: async () => ({ code: 1, stdout: '', why: 'the trainer ended with code 1' }), log: () => {} })
    const job = r.steps.find(s => s.name.startsWith('a job goes through'))!
    expect(job).toMatchObject({ result: 'failed', detail: expect.stringMatching(/the job ended failed/) })
    expect(r.steps.filter(s => s.result === 'passed')).toHaveLength(9)
    expect(r.code).toBe(1)
  }, 120000)

  it('a training that changed its base is a failed step, whatever its exit code', async () => {
    const r = await runAcceptance({ root, run: async () => ({ code: 0, stdout: SFT.replace('"base_unchanged":true', '"base_unchanged":false') }), log: () => {} })
    expect(r.steps.find(s => s.name.startsWith('a job goes through'))).toMatchObject({ result: 'failed' })
    expect(r.code).toBe(1)
  }, 120000)

  it('without Python the training step is not run, said with the reason, and the run still passes', async () => {
    const lines: string[] = []
    const r = await runAcceptance({ root, python: false, log: l => lines.push(l) })
    expect(r.steps.find(s => s.name.startsWith('a job goes through'))).toMatchObject({ result: 'not run', detail: 'asked not to (--no-python)' })
    expect(r.code).toBe(0)
    expect(lines.at(-1)).toMatch(/9 passed, 0 failed, 1 not run/)
  }, 120000)

  it('--keep leaves the temporary home for a look', async () => {
    const r = await runAcceptance({ root, python: false, keep: true, log: () => {} })
    expect(existsSync(join(r.home, 'learning', 'candidates.json'))).toBe(true)
    rmSync(r.home, { recursive: true, force: true })
  }, 120000)
})
