/**
 * No learning control from the dashboard while an unattended run is under way (engine/learning/held.ts, F346): the
 * gate over a real guard folder, and its wiring into the engine's start.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mintRunId } from '../../containment.js'
import { controlsHeldBy } from '../../learning/held.js'

const dirs: string[] = []
const guardFolder = (): string => { const d = mkdtempSync(join(tmpdir(), 'cynco-held-guard-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

const DESK = { env: {}, argv: ['bun', 'engine/main.ts'] }

/** A pid no process on this PC has (Windows pids are multiples of four; elsewhere it is above any pid in use). */
const NO_SUCH_PID = 4194301

/** A containment record as `establishContainment` leaves it, in a sandbox root of the test's own. */
function containment(root: string, kind: string, o: { holderPid?: number | null; released?: boolean; createdAt?: string } = {}): string {
  const runId = mintRunId(`${kind}-test`)
  mkdirSync(join(root, runId), { recursive: true })
  const holderPid = o.holderPid === undefined ? process.pid : o.holderPid
  writeFileSync(join(root, runId, 'containment.json'), JSON.stringify({
    schema: 1, runId, kind, test: true, missionCwd: root, cwdLabel: 'none', cwdGranted: false, extraRoots: [], home: join(root, runId, 'home'),
    folders: { state: '', models: '', guard: '', audit: null }, unprotectedVolumes: [],
    createdAt: o.createdAt ?? new Date().toISOString(), createdByPid: process.pid,
    holder: holderPid === null ? null : { pid: holderPid, startedAt: new Date().toISOString() },
    releasedAt: o.released ? new Date().toISOString() : null,
  }))
  return runId
}

describe('whether a learning control may be taken from the dashboard now', () => {
  it('an everyday engine with no unattended run under way: not held', () => {
    expect(controlsHeldBy({ ...DESK, guard: guardFolder() })).toBeNull()
    // A guard folder that holds only closed runs' records.
    const guard = guardFolder()
    mkdirSync(join(guard, 'manifests'), { recursive: true })
    writeFileSync(join(guard, 'manifests', 'run-1.after.json'), '{}')
    expect(controlsHeldBy({ ...DESK, guard })).toBeNull()
  })

  it('an open integrity baseline (an unattended run started and has not ended): held, and said', () => {
    const guard = guardFolder()
    mkdirSync(join(guard, 'manifests'), { recursive: true })
    writeFileSync(join(guard, 'manifests', 'run-1.before.json'), JSON.stringify({ takenAt: new Date().toISOString(), by: 'dispatch' }))
    expect(controlsHeldBy({ ...DESK, guard })).toBe('an unattended run is under way (an open integrity baseline)')
  })

  it('an engine that is itself an unattended run: held, whatever the guard folder holds', () => {
    expect(controlsHeldBy({ env: {}, argv: ['bun', 'engine/main.ts', '--run-task', 't1'], guard: guardFolder() })).toBe('this engine runs an unattended run')
    expect(controlsHeldBy({ env: { LOCALCODE_MISSION_MARKER: 'MISSION_DONE' }, argv: DESK.argv, guard: guardFolder() })).toBe('this engine runs an unattended run')
  })

  it('contained work with no baseline open (a trigger\'s precheck, a campaign\'s grader): held while its containment is live, and named', () => {
    for (const kind of ['precheck', 'grader', 'mission', 'daemon-task']) {
      const root = guardFolder()
      const runId = containment(root, kind)
      expect(controlsHeldBy({ ...DESK, guard: guardFolder(), sandboxRoot: root })).toBe(`contained work is running (${kind} ${runId})`)
    }
  })

  it('a containment that was released, or whose holder is gone, holds nothing; one with no holder yet holds for its first minutes', () => {
    const root = guardFolder()
    containment(root, 'precheck', { released: true })
    containment(root, 'grader', { holderPid: NO_SUCH_PID })
    expect(controlsHeldBy({ ...DESK, guard: guardFolder(), sandboxRoot: root })).toBeNull()
    // Made by a starter that has not handed it to its engine yet.
    const young = containment(root, 'mission', { holderPid: null })
    expect(controlsHeldBy({ ...DESK, guard: guardFolder(), sandboxRoot: root })).toBe(`contained work is running (mission ${young})`)
    expect(controlsHeldBy({ ...DESK, guard: guardFolder(), sandboxRoot: root, now: Date.now() + 16 * 60_000 })).toBeNull()
  })

  it('no sandbox root at all: nothing contained ever ran, not held; a root that cannot be listed: not known, so it throws', () => {
    const parent = guardFolder()
    expect(controlsHeldBy({ ...DESK, guard: guardFolder(), sandboxRoot: join(parent, 'never-made') })).toBeNull()
    writeFileSync(join(parent, 'a-file'), 'x')
    expect(() => controlsHeldBy({ ...DESK, guard: guardFolder(), sandboxRoot: join(parent, 'a-file') })).toThrow(/the sandbox root could not be listed \(ENOTDIR\)/)
  })

  it('the engine hands this gate to the dashboard', () => {
    const main = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'main.ts'), 'utf-8')
    expect(main).toContain("import { controlsHeldBy } from './learning/held.js'")
    expect(main).toContain('learning: { home: cyncoHome(), heldBy: () => controlsHeldBy() },')
  })
})
