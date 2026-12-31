import { describe, it, expect, beforeEach } from 'vitest'
import { CyberneticsGovernance } from '../../vsm/cyberneticsGovernance.js'
import { resetEventBus } from '../../vsm/eventBus.js'

/**
 * F302: the measurements row of a turn holds the context utilization the turn was sealed with.
 *
 * `onTurnComplete` is handed `contextUtilization` (the share of the window in use) and feeds it to
 * the feedback loop and the homeostat, and wrote the constant 0 into the row. On 2026-12-08 the
 * governance database held 120,036 rows and `context_utilization` was 0 in every one. The
 * dashboard's session chart draws that column as its blue line (`drawHistoryChart`,
 * engine/dashboard/page/scripts/session-history.js), so the line lay on the floor for every session ever recorded.
 */
describe('the measurements row carries the context utilization of its turn (F302)', () => {
  let gov: CyberneticsGovernance
  beforeEach(() => {
    resetEventBus()
    gov = new CyberneticsGovernance()
    gov.setSessionId(`ctx-${Math.random().toString(36).slice(2)}`)
  })

  const seal = (contextUtilization?: number) =>
    gov.onTurnComplete({ toolsCalled: 1, thinkingTokens: 10, totalTokens: 100, latencyMs: 500, response: 'r', contextUtilization })

  const rows = () => gov.getGovernanceDb()!.getMeasurements(gov.getSessionId())

  it('writes what the loop measured, turn by turn', () => {
    seal(0.12)
    seal(0.47)
    expect(rows().map(r => r.contextUtilization)).toEqual([0.12, 0.47])
    gov.close()
  })

  it('keeps it inside 0 to 1, as the feedback loop reads it', () => {
    seal(1.7)
    seal(-0.2)
    expect(rows().map(r => r.contextUtilization)).toEqual([1, 0])
    gov.close()
  })

  it('writes 0 for a caller that says nothing, as before: the column takes no null', () => {
    seal()
    expect(rows().map(r => r.contextUtilization)).toEqual([0])
    gov.close()
  })
})
