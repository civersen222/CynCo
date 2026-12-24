/**
 * The learning job of the night shift (the owner's brief of 2026-12-20, section 8, "Standing authorization" and
 * "Reuse the night shift"): off unless the owner switched training on and named the recipes; the night shift being on
 * grants nothing; in its run, each authorized recipe goes through the spool, admission and the owned child; one concise
 * notice, and the same result twice is not said twice.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { learningAuthorization, runLearningNight } from '../../learning/night.js'
import { NIGHT_JOBS } from '../../night/jobs.js'
import { isDue, nightShift } from '../../night/shift.js'
import type { JobRunner } from '../../learning/jobs.js'

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'cynco-learnnight-')) })
afterEach(() => rmSync(home, { recursive: true, force: true }))

const policy = (p: Record<string, unknown>) => { mkdirSync(join(home, 'learning'), { recursive: true }); writeFileSync(join(home, 'learning', 'policy.json'), JSON.stringify(p)) }
const SFT = JSON.stringify({ demo: 'sft', steps: 80, first_loss: 3.7, last_loss: 0.04, trainable: 736, frozen: 3672, base_unchanged: true, adapter_changed: true, neutral_equals_base: true })

describe('off unless the owner said otherwise', () => {
  it('no switch, observe only, no policy, no recipe, an unknown recipe: each says why it is off', () => {
    expect(learningAuthorization({ home, env: {} })).toMatch(/LOCALCODE_LEARNING is not train/)
    expect(learningAuthorization({ home, env: { LOCALCODE_LEARNING: 'observe' } })).toMatch(/LOCALCODE_LEARNING is not train/)
    expect(learningAuthorization({ home, env: { LOCALCODE_LEARNING: 'train' } })).toMatch(/names no recipe/)
    policy({ train: { recipes: [] } })
    expect(learningAuthorization({ home, env: { LOCALCODE_LEARNING: 'train' } })).toMatch(/names no recipe/)
    policy({ train: { recipes: ['shell-anything'] } })
    expect(learningAuthorization({ home, env: { LOCALCODE_LEARNING: 'train' } })).toMatch(/no reviewed recipe shell-anything/)
    policy({ train: { recipes: ['tiny-sft-cpu'] } })
    expect(learningAuthorization({ home, env: { LOCALCODE_LEARNING: 'train' } })).toBeNull()
  })

  it('the night shift on, learning not authorized: the shift starts nothing for it and says nothing about it', async () => {
    const job = NIGHT_JOBS.find(j => j.id === 'learning')!
    expect(job).toBeDefined()
    expect(job.enabled!({ home, env: {} })).not.toBeNull()
    const lines: string[] = []
    let started = 0
    await nightShift({
      home, env: { LOCALCODE_NIGHT_SHIFT: 'on' }, log: l => lines.push(l), jobs: [job],
      now: () => new Date(2026, 11, 21, 2, 0, 0),
      readers: { idleS: async () => 99_999, engineOpen: async () => 0, daemonOpen: () => 0, gpuClaim: () => null, openBaselines: () => 0 },
      measureMs: 0, wait: async () => {}, meter: { sample() {}, busyPct: () => 1 } as any,
      // A start would ask for the job's command first: counted here, and harmless if it ever ran.
      command: () => { started++; return [process.execPath, '-e', ''] },
    })
    expect(started).toBe(0)
    expect(lines.join('\n')).not.toMatch(/learning started/)
    expect(existsSync(join(home, 'notices'))).toBe(false)
    expect(isDue(job, undefined, new Date())).toBe(true)
  })

  it('a run of the job without authorization does nothing and writes nothing', async () => {
    const calls: string[] = []
    const r = await runLearningNight({ home, root: '/repo', env: {}, run: async (p, a) => { calls.push(p); return { code: 0, stdout: SFT } } })
    expect(r.line).toMatch(/^not authorized: /)
    expect(r.notice).toBeNull()
    expect(calls).toEqual([])
    expect(existsSync(join(home, 'learning', 'spool'))).toBe(false)
  })
})

describe('an authorized night', () => {
  const env = { LOCALCODE_LEARNING: 'train' }
  beforeEach(() => policy({ train: { recipes: ['tiny-sft-cpu'] } }))

  it('the recipe runs through the spool, admission and the child; the result is accepted, recorded and said once', async () => {
    const calls: Array<{ program: string; argv: string[] }> = []
    const run: JobRunner = async (program, argv) => { calls.push({ program, argv }); return { code: 0, stdout: SFT } }
    const r = await runLearningNight({ home, root: '/repo', env, run, now: () => Date.UTC(2026, 11, 21, 2) })
    expect(calls).toHaveLength(1)
    expect(calls[0].argv).toEqual(expect.arrayContaining(['--demo', 'sft', '--out']))
    expect(r.line).toBe('tiny-sft-cpu done')
    expect(r.notice).toMatchObject({ id: 'learning-night', from: 'learning', title: expect.stringMatching(/1 learning job ran/) })
    expect(r.notice!.body).toMatch(/tiny-sft-cpu: done/)
    expect(r.notice!.body).toMatch(/synthetic/)
    expect(readdirSync(join(home, 'notices')).filter(f => f.startsWith('learning-night'))).toHaveLength(1)
    const runs = readdirSync(join(home, 'learning', 'runs'))
    expect(runs).toHaveLength(1)
    expect(JSON.parse(readFileSync(join(home, 'learning', 'runs', runs[0]), 'utf-8')).jobs[0]).toMatchObject({ recipe: 'tiny-sft-cpu', status: 'done', accepted: true })
    // The same result the next night is not said again.
    const again = await runLearningNight({ home, root: '/repo', env, run, now: () => Date.UTC(2026, 11, 22, 2) })
    expect(again.notice).toBeNull()
  })

  it('a recipe that fails is said, with its reason, and nothing is accepted', async () => {
    const r = await runLearningNight({ home, root: '/repo', env, run: async () => ({ code: 1, stdout: '', why: 'the trainer ended with code 1' }), now: () => Date.UTC(2026, 11, 21, 2) })
    expect(r.line).toBe('tiny-sft-cpu failed')
    expect(r.notice!.body).toMatch(/tiny-sft-cpu: failed \(the recipe ended with code 1\)|tiny-sft-cpu: failed \(the trainer ended with code 1\)/)
    expect(readdirSync(join(home, 'learning', 'spool', 'accepted'))).toEqual([])
  })

  it('too little memory: not admitted, nothing started, the reason said', async () => {
    const calls: string[] = []
    const r = await runLearningNight({ home, root: '/repo', env, run: async p => { calls.push(p); return { code: 0, stdout: SFT } }, now: () => Date.UTC(2026, 11, 21, 2), readMemory: () => ({ freeRamMB: 100, freeDiskMB: 9000 }) })
    expect(calls).toEqual([])
    expect(r.line).toMatch(/^tiny-sft-cpu not admitted/)
    expect(r.notice!.body).toMatch(/free memory 100 MB, the recipe needs 512/)
  })

  it('a dry run starts nothing and writes nothing', async () => {
    const calls: string[] = []
    const r = await runLearningNight({ home, root: '/repo', env, dry: true, run: async p => { calls.push(p); return { code: 0, stdout: SFT } } })
    expect(calls).toEqual([])
    expect(r.line).toMatch(/dry run: would run tiny-sft-cpu/)
    expect(existsSync(join(home, 'learning', 'spool'))).toBe(false)
  })
})
