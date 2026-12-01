import { describe, it, expect, beforeEach, vi } from 'vitest'
import { CyberneticsGovernance } from '../../vsm/cyberneticsGovernance.js'
import { resetEventBus } from '../../vsm/eventBus.js'

/**
 * K and M (observation only): the metasystem reading and the SLA violation count
 * are carried on the report. Nothing acts on them, so these tests only check
 * that the report carries real values and that a failure is reported as null.
 */
describe('governance report: metasystem (K) and slaViolations (M)', () => {
  let gov: CyberneticsGovernance
  beforeEach(() => { resetEventBus(); gov = new CyberneticsGovernance() })

  it('report carries the metasystem reading from the homeostat', () => {
    const r = gov.getReport()
    expect(r.metasystem).not.toBeNull()
    expect(typeof r.metasystem!.s3Pressure).toBe('number')
    expect(typeof r.metasystem!.s4Pressure).toBe('number')
    expect(typeof r.metasystem!.s5Engagement).toBe('number')
    expect(typeof r.metasystem!.balance).toBe('string')
    expect(typeof r.metasystem!.s5Favor).toBe('string')
    expect(typeof r.metasystem!.coherence).toBe('number')
  })

  it('metasystem is the homeostat\'s own getMetasystemState, not a copy of something else', () => {
    const spy = vi.spyOn((gov as any).homeostatIntegration, 'getMetasystemState')
    const r = gov.getReport()
    expect(spy).toHaveBeenCalled()
    expect(r.metasystem!.s5Favor).toBe(String((spy.mock.results[0]!.value as any).s5Favor))
  })

  it('a metasystem that cannot be computed is reported as null, not thrown into the report', () => {
    vi.spyOn((gov as any).homeostatIntegration, 'getMetasystemState').mockImplementation(() => {
      throw new Error('boom')
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const r = gov.getReport()
    expect(r.metasystem).toBeNull()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('productivity is null on a fresh governance (no task attempted yet)', () => {
    expect(gov.getReport().productivity).toBeNull()
  })

  it('productivity is the measured ratio after turns recorded through onTurnComplete', () => {
    const turn = (toolsCalled: number) => ({
      toolsCalled, thinkingTokens: 50, totalTokens: 200, latencyMs: 500,
      response: 'ok', userMessage: 'do the thing',
    })
    // Turn 1 used a tool: attempted 1, completed 1. Turn 2 used none: attempted 2, completed 1.
    gov.onTurnComplete(turn(1) as any)
    expect(gov.getReport().productivity).toBe(1)
    gov.onTurnComplete(turn(0) as any)
    expect(gov.getReport().productivity).toBe(0.5)
  })

  it('a counted SLA violation is reported (a slow tool call, as the algedonic test makes one)', () => {
    expect(gov.getReport().slaViolations).toBe(0)
    ;(gov as any).algedonicIntegration.recordToolResult('Bash', false, 120000)
    const n = gov.getReport().slaViolations
    expect(n).toBeGreaterThan(0)
    expect(n).toBe((gov as any).algedonicIntegration.getSlaViolationCount())
  })

  it('report carries slaViolations equal to the algedonic channel\'s count', () => {
    const r = gov.getReport()
    expect(typeof r.slaViolations).toBe('number')
    expect(r.slaViolations).toBe((gov as any).algedonicIntegration.getSlaViolationCount())
  })
})
