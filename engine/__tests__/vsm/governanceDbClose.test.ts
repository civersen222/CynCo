/**
 * F288: a GovernanceDB connection nobody closed. Every ConversationLoop and every sub-agent builds a
 * CyberneticsGovernance, which opens the home's governance.db, and nothing closed one: the engine kept a
 * connection for every sub-agent it had run, and on Windows the suite's run folder was kept after a run
 * that passed whenever its last test file had built a loop (`governance.db: EBUSY`, seen 2026-12-05).
 * Connections are now registered, closed once, and closed all at once by `closeAllGovernanceDbs`.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { GovernanceDB, closeAllGovernanceDbs } from '../../vsm/governanceDb.js'
import { CyberneticsGovernance } from '../../vsm/cyberneticsGovernance.js'

const made: string[] = []
function freshDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'cynco-govdb-close-'))
  made.push(d)
  return d
}
afterAll(() => {
  closeAllGovernanceDbs()
  for (const d of made) rmSync(d, { recursive: true, force: true, maxRetries: 5 })
})

describe('closing governance database connections (F288)', () => {
  it('closeAllGovernanceDbs closes every open connection and says how many it closed', () => {
    closeAllGovernanceDbs()
    const a = new GovernanceDB(join(freshDir(), 'governance.db'))
    const b = new GovernanceDB(join(freshDir(), 'governance.db'))
    expect(closeAllGovernanceDbs()).toBe(2)
    expect(closeAllGovernanceDbs()).toBe(0)
    // Both are closed: a closed connection answers nothing.
    expect(() => a.getRecentSessions(1)).toThrow()
    expect(() => b.getRecentSessions(1)).toThrow()
  })

  it('a connection closed by hand leaves the open set, and a second close does nothing', () => {
    closeAllGovernanceDbs()
    const db = new GovernanceDB(join(freshDir(), 'governance.db'))
    db.close()
    expect(() => db.close()).not.toThrow()
    expect(closeAllGovernanceDbs()).toBe(0)
  })

  it('a closed connection lets its folder be removed', () => {
    closeAllGovernanceDbs()
    const dir = freshDir()
    const db = new GovernanceDB(join(dir, 'governance.db'))
    db.recordSession({ sessionId: 's1', outcome: 'viable', configIndex: 0, strategy: 'default', toolSuccessRate: 1, stuckTurns: 0, totalTurns: 3, filesChanged: 0 })
    if (process.platform === 'win32') {
      // The control: while the connection is open, Windows refuses the folder's removal.
      expect(() => rmSync(dir, { recursive: true, force: true })).toThrow()
    }
    expect(closeAllGovernanceDbs()).toBe(1)
    rmSync(dir, { recursive: true, force: true })
    expect(existsSync(dir)).toBe(false)
  })

  it("a governance's close() closes its connection, and its writes after that are skipped", () => {
    closeAllGovernanceDbs()
    const gov = new CyberneticsGovernance()
    const db = gov.getGovernanceDb()
    expect(db).toBeDefined()
    gov.close()
    expect(gov.getGovernanceDb()).toBeUndefined()
    expect(() => db!.getRecentSessions(1)).toThrow()
    expect(closeAllGovernanceDbs()).toBe(0)
    // As when the database could not be opened: nothing is written, and nothing throws.
    expect(() => gov.recordSessionOutcome('viable', 'default', 0, 0)).not.toThrow()
    expect(gov.flushPredictions()).toBe(0)
    expect(() => gov.close()).not.toThrow()
  })
})
