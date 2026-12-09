import { describe, it, expect, beforeEach } from 'vitest'
import { CyberneticsGovernance } from '../../vsm/cyberneticsGovernance.js'
import { resetEventBus } from '../../vsm/eventBus.js'

/**
 * F301: the latency trend's window holds ten model calls, not five.
 *
 * `getLatencyTrend` reads the last ten tok/s samples, "raw tok/s per measured model call". Two
 * feeders pushed a sample for the same call: the loop at `message_stop`, and llama-server's timing
 * line through `ProcessManager.onEvalTokPerSec` (wired in engine/main.ts on 2026-06-05, when the
 * loop still counted stream deltas; the loop has read the server's own count since). In the engine
 * log of mission C21 wave 6 there are 171 `message_stop` lines and 176 timing lines: every call is
 * there twice with the same figure (92 and 92.01, 95 and 95.02), and five more timing lines are side
 * queries, which are not the loop's calls at all. So the window covered five calls, and the newer
 * half was held against the older half of two and a half.
 *
 * The server's line still moves the figure the dashboard shows; it no longer enters the window.
 */
describe('the latency trend takes one sample per model call (F301)', () => {
  let gov: CyberneticsGovernance
  beforeEach(() => {
    resetEventBus()
    gov = new CyberneticsGovernance()
  })

  /** One model call as both feeders report it: the loop's sample, and the server's timing line. */
  const call = (tps: number) => {
    gov.setTokPerSec(tps, 500)
    gov.noteServerTaskSpeed(tps)
  }

  it('sees a slowdown that is ten calls wide', () => {
    // Five calls at 40 tok/s, then five at 20. Over ten calls the newer half is half the older.
    for (const tps of [40, 40, 40, 40, 40, 20, 20, 20, 20, 20]) call(tps)
    expect(gov.getReport().modelLatencyTrend).toBe('rising')
  })

  it('does not start a trend on two calls', () => {
    // Four samples are the least a trend is read from. Two calls are two samples, not four.
    call(40)
    call(20)
    expect(gov.getReport().modelLatencyTrend).toBe('stable')
  })

  it("lets a task that is not the loop's call move the shown speed and not the window", () => {
    for (const tps of [40, 40, 40, 40]) gov.setTokPerSec(tps, 500)
    // A side query, a sub-agent's call or an app's request: the server finished a task.
    for (const tps of [8, 8, 8, 8]) gov.noteServerTaskSpeed(tps)
    expect(gov.getReport().modelLatencyTrend).toBe('stable')
    expect(gov.getReport().tokPerSec).toBeLessThan(40)
  })

  it('ignores a server line with no speed in it', () => {
    gov.setTokPerSec(40, 500)
    gov.noteServerTaskSpeed(0)
    gov.noteServerTaskSpeed(Number.NaN)
    expect(gov.getReport().tokPerSec).toBe(40)
  })
})
