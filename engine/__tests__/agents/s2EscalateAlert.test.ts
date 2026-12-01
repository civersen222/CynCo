// N2: an S2 escalate is handed to the optional onAlert hook (a governance.alert in the
// loop). Alert only: kill and absorb do not call it, and the decision is unchanged.
import { describe, expect, it, vi } from 'vitest'
import { S2Coordinator } from '../../agents/s2Coordinator.js'
import type { SubAgentStatus } from '../../agents/types.js'

function status(id: string, currentTurn: number, maxTurns = 10): SubAgentStatus {
  return {
    id, persona: 'scout', task: 't', state: 'running',
    currentTurn, maxTurns, tokensUsed: 0, startTime: Date.now(),
  }
}

function coordinator(onAlert?: (a: any) => void) {
  return new S2Coordinator({ pollGpuUtil: async () => 0.3, onAlert })
}

describe('S2 escalate becomes a governance alert (N2)', () => {
  it('an escalate calls the hook once with severity high, source s2, and the console message', () => {
    const onAlert = vi.fn()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s2 = coordinator(onAlert)
    s2.registerAgent(status('scout-esc', 8))           // 8/10 = 0.8 -> escalate
    const decision = s2.handleAlgedonic('scout-esc', 'STUCK')
    expect(decision.decision).toBe('escalate')
    expect(onAlert).toHaveBeenCalledTimes(1)
    const alert = onAlert.mock.calls[0][0]
    expect(alert).toEqual({ severity: 'high', source: 's2', message: expect.stringContaining('ESCALATE: agent scout-esc') })
    expect(alert.message).toContain('requires S3/S5 intervention')
    // The console line is kept, and carries the same words.
    expect(warn).toHaveBeenCalledWith(alert.message)
    warn.mockRestore()
  })

  it('a kill does not call the hook', () => {
    const onAlert = vi.fn()
    const s2 = coordinator(onAlert)
    s2.registerAgent(status('scout-kill', 9))          // 9/10 = 0.9 -> kill
    expect(s2.handleAlgedonic('scout-kill', 'STUCK').decision).toBe('kill')
    expect(onAlert).not.toHaveBeenCalled()
  })

  it('an absorb does not call the hook', () => {
    const onAlert = vi.fn()
    const s2 = coordinator(onAlert)
    s2.registerAgent(status('scout-abs', 2))           // 0.2 -> absorb
    expect(s2.handleAlgedonic('scout-abs', 'FAIL').decision).toBe('absorb')
    expect(onAlert).not.toHaveBeenCalled()
  })

  it('a hook that throws does not change the escalate decision', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s2 = coordinator(() => { throw new Error('bus down') })
    s2.registerAgent(status('scout-throw', 8))
    expect(s2.handleAlgedonic('scout-throw', 'STUCK').decision).toBe('escalate')
    warn.mockRestore()
  })
})
