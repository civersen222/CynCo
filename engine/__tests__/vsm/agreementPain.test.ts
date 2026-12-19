import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { CyberneticsGovernance } from '../../vsm/cyberneticsGovernance.js'

// Real incident (2026-06-12 morning-brief replay): the mission prompt contains
// the word "what", the teachback heuristic marked it "confused", and the SAME
// prompt was re-recorded as a user response every internal turn — agreement
// ratio pinned at 0.00, one pain signal per turn, kill switch after 5
// text-only turns. Agreement is a property of dialogue: it needs real,
// distinct user replies before it can punish anyone.

const MISSION_PROMPT =
  'You are running an unattended scheduled mission task. Review what happened ' +
  'and summarize what you found. If nothing is actionable return an empty array.'

describe('agreement divergence pain gating', () => {
  it('one user message repeated across turns never accumulates pain to a halt', () => {
    const gov = new CyberneticsGovernance()
    for (let i = 0; i < 12; i++) {
      gov.onTurnComplete({
        toolsCalled: 0, thinkingTokens: 50, totalTokens: 200, latencyMs: 500,
        response: 'working on it, attempt ' + i,
        userMessage: MISSION_PROMPT,
      })
    }
    expect(() => gov.checkOrHalt()).not.toThrow()
  })

  it('same user message is recorded as one exchange, not one per turn', () => {
    const gov = new CyberneticsGovernance()
    for (let i = 0; i < 6; i++) {
      gov.onTurnComplete({
        toolsCalled: 0, thinkingTokens: 50, totalTokens: 200, latencyMs: 500,
        response: 'response ' + i,
        userMessage: MISSION_PROMPT,
      })
    }
    expect(gov.getConversationTheory().getDecidedCount()).toBe(1)
  })

  it('genuine repeated user confusion still trips the kill switch', () => {
    const gov = new CyberneticsGovernance()
    for (let i = 0; i < 12; i++) {
      gov.onTurnComplete({
        toolsCalled: 0, thinkingTokens: 50, totalTokens: 200, latencyMs: 500,
        response: 'response ' + i,
        userMessage: `no that is wrong, I don't understand attempt ${i}`,
      })
    }
    expect(() => gov.checkOrHalt()).toThrow()
  })
})

// F340. The reading stands for as long as the conversation does: two messages with a "what" or a "no" in them and it
// is under 0.5 for the rest of the chat. Counted again at every model call it was three of the five "consecutive
// failures", and the owner's chats halted after two ordinary tool errors. The nine turns are the ones the live
// engine halted, as its log holds them.
describe('the kill switch counts failures, not a reading that stands (F340)', () => {
  type Call = [tool: string, outcome: 'ok' | 'counted' | 'benign'][]
  const halted = (JSON.parse(readFileSync('engine/__tests__/fixtures/kill-switch-halts.json', 'utf-8')) as { turns: Call[][] }).turns

  const seal = (gov: CyberneticsGovernance, userMessage: string, toolsCalled: number) =>
    gov.onTurnComplete({ toolsCalled, thinkingTokens: 50, totalTokens: 200, latencyMs: 500, response: `call ${Math.random()}`, userMessage })
  /** A chat in which two earlier messages read as disagreement, as the loop hands them over: the switch is reset at each message. */
  const chat = () => {
    const gov = new CyberneticsGovernance()
    for (const said of ['what does the lid look like', 'no, the other side', 'wrong hole']) { gov.resetKillSwitch(); for (let i = 0; i < 3; i++) seal(gov, said, 0) }
    gov.resetKillSwitch()
    return gov
  }
  /** Whether the turn is halted, asked before each model call as the loop asks. */
  const haltsIn = (gov: CyberneticsGovernance, turn: Call[], said = 'now make it 4 mm thick'): boolean => {
    for (const call of [...turn, []]) {
      try { gov.checkOrHalt() } catch { return true }
      seal(gov, said, call.length)
      const failed = new Set<string>()
      for (const [tool, outcome] of call) {
        const pain = outcome === 'counted'
        gov.onToolResult(tool, !pain, 100, '', { n: Math.random() }, pain && failed.has(tool) ? { repeatInCall: true } : undefined)
        if (pain) failed.add(tool); else failed.clear()
      }
    }
    try { gov.checkOrHalt() } catch { return true }
    return false
  }

  it('none of the nine turns it halted had five failures in a row, and none is halted', () => {
    expect(halted).toHaveLength(9)
    expect(halted.map(turn => haltsIn(chat(), turn))).toEqual(halted.map(() => false))
  })

  it('five failures in a row still halt; a message that reads as disagreement is the first of the five, until something succeeds', () => {
    const failing = (n: number, first: Call[] = []) => [...first, ...Array.from({ length: n }, () => [['Bash', 'counted']] as Call)]
    // In a chat with nothing but failures: five.
    expect([4, 5].map(n => haltsIn(new CyberneticsGovernance(), failing(n)))).toEqual([false, true])
    // In a chat that held a disagreement, answering a message that holds none: five as well.
    expect([4, 5].map(n => haltsIn(chat(), failing(n)))).toEqual([false, true])
    // Answering "no, that is wrong too": that one and four more, and again five once a call has worked.
    const said = 'no, that is wrong too'
    expect([3, 4].map(n => haltsIn(chat(), failing(n), said))).toEqual([false, true])
    expect([4, 5].map(n => haltsIn(chat(), failing(n, [[['Read', 'ok']]]), said))).toEqual([false, true])
  })

  it('the pain is of the message that disagrees: once, on the first call that answers it, and none for a message that does not', () => {
    const painsOf = (text: string, response = 'x') => {
      const gov = chat()
      const channel = (gov as unknown as { algedonicIntegration: { consecutivePainCount: number } }).algedonicIntegration
      const seen: number[] = []
      for (let i = 0; i < 4; i++) { gov.onTurnComplete({ toolsCalled: 1, thinkingTokens: 50, totalTokens: 200, latencyMs: 500, response, userMessage: text }); seen.push(channel.consecutivePainCount) }
      return seen
    }
    expect(painsOf('no, that is wrong too')).toEqual([1, 1, 1, 1])
    // A first call that only runs tools says nothing; the message was heard all the same, then and not later.
    expect(painsOf('no, that is wrong too', '')).toEqual([1, 1, 1, 1])
    for (const other of ['now make it 4 mm thick', 'thanks, that is perfect']) expect([other, painsOf(other)]).toEqual([other, [0, 0, 0, 0]])
  })
})
