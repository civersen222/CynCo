// What the dynamic thinking cap did, read back from the S3 journal (G2 of the ninety-day plan). The rows are
// written by hand in the shape engine/vsm/cyberneticsGovernance.ts journals; the last test has the engine's own
// governance write them, so that the reader is held to the writer.
import { afterAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { capReport, lines, main } from '../cynco-thinking-cap.mjs'
import { initJournal } from '../../engine/training/decisionJournal.js'
import { CyberneticsGovernance } from '../../engine/vsm/cyberneticsGovernance.js'

const dirs = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const temp = () => { const d = mkdtempSync(join(tmpdir(), 'cap-report-')); dirs.push(d); return d }

/** One journalled decision: a call at the launch budget that thought for 500 tokens in five seconds. */
const row = (decision = {}, outcome = {}, over = {}) => ({
  timestamp: Date.parse('2026-12-15T10:00:00Z'), sessionId: 's1', system: 'S3', input: { floor: 256, ceiling: 4096, unattended: false },
  decision: { kind: 'thinking-cap', cap: 4096, rule: 'hold', moved: 'held', enforced: true, authority: 'legacy', onRequest: null, ...decision },
  outcome: { reasoningTokens: 500, endedByCap: false, wouldHaveEnded: false, held: null, toolCalls: 1, firstAnswerMs: 5000, wallMs: 8000, ...outcome }, ...over,
})
const capped = (outcome = {}) => row({ cap: 1024, rule: 'spare', onRequest: 1024 }, outcome)

describe('the five that are kept apart', () => {
  it('a cap proposed, applied, sent, and a reasoning the server ended', () => {
    const b = capReport([row(), capped(), capped({ reasoningTokens: 1040, endedByCap: true, held: true }), capped({ reasoningTokens: 1900, endedByCap: true, held: false })])
    expect(b).toMatchObject({ calls: 4, proposed: { lowered: 3 }, authority: { applied: 4, advisedOnly: 0 }, requested: { withCap: 3 }, served: { ended: 2, held: 1, notHeld: 1 } })
  })

  it('an advised decision is a proposal and no treatment: nothing on the request, and what it would have ended stands apart', () => {
    const advised = row({ cap: 1024, rule: 'spare', enforced: false, authority: 'advisory' }, { reasoningTokens: 3000, wouldHaveEnded: true })
    expect(capReport([advised])).toMatchObject({ proposed: { lowered: 1 }, authority: { applied: 0, advisedOnly: 1 }, requested: { withCap: 0 }, served: { ended: 0, wouldHaveEnded: 1 }, mostSaved: { tokens: 0 } })
  })

  it('says that it says nothing about the task', () => {
    expect(lines(capReport([row()])).join('\n')).toContain('nothing in the journal says whether one went better')
  })
})

describe('what followed', () => {
  it('counts a failed tool call from the flag the next decision of the same session sensed, not from its rule', () => {
    const next = (toolsFailed, over = {}) => ({ ...row({ rule: 'cap-reached' }, {}, over), input: { floor: 256, ceiling: 4096, previous: { toolsFailed } } })
    const ended = capped({ reasoningTokens: 1040, endedByCap: true, held: true })
    const b = capReport([ended, next(true), next(false), { ...ended, sessionId: 's2' }, next(true, { sessionId: 's3' })])
    // s1: the ended thought's tool failed, the call after it was fine; s2's call was the last of its session.
    expect(b.toolFailedAfter).toEqual({ ended: { calls: 1, failed: 1 }, others: { calls: 1, failed: 0 } })
    expect(lines(b).join('\n')).toContain('a tool call failed after 1 of 1 (100.0%) of the ended thoughts that led to one, and after 0 of 1 (0.0%) of the others')
  })
})

describe('what it cost and could have saved', () => {
  it('the saving is a bound: the ended calls, had they gone on to the launch budget', () => {
    const b = capReport([row(), capped({ reasoningTokens: 1096, endedByCap: true, held: true, firstAnswerMs: 10_960 })])
    expect(b.mostSaved).toEqual({ tokens: 3000, ms: 30_000 })
    expect(lines(b).join('\n')).toContain('what the cap saved is at most 3000 tokens')
  })

  it('names the calls that thought up to the launch budget, and their share', () => {
    const b = capReport([row(), row({}, { reasoningTokens: 4096 }), row({}, { reasoningTokens: 3900 })])
    expect(b.reasoning).toMatchObject({ measured: 3, total: 8496, atCeiling: 2, atCeilingTokens: 7996 })
  })

  it('another launch budget is arithmetic over the recorded calls, with what it does not know beside it', () => {
    const b = capReport([row(), row({}, { reasoningTokens: 4096 })], { whatIf: 2048 })
    expect(b.whatIf).toMatchObject({ ceiling: 2048, calls: 1, tokens: 2048 })
    expect(lines(b).at(-1)).toContain('What those calls needed is not known')
  })

  it('a call nobody measured is in no total, and an empty journal is no division', () => {
    expect(capReport([row({}, { reasoningTokens: null, firstAnswerMs: null })])).toMatchObject({ calls: 1, reasoning: { measured: 0, total: 0, median: null }, time: { measured: 0 }, mostSaved: { tokens: 0, ms: null } })
    expect(lines(capReport([]))).toEqual(['No thinking-cap decision in this journal.'])
    expect(lines(capReport([row({}, { reasoningTokens: null, firstAnswerMs: null })])).join('\n')).not.toMatch(/NaN|Infinity/)
  })
})

describe('the command', () => {
  const run = async (...argv) => { const out = []; const code = await main(argv, l => out.push(l)); return { code, text: out.join('\n') } }

  it('reads the thinking-cap lines of a journal that holds others too, from a day on, and says what it could not read', async () => {
    const file = join(temp(), 's3.jsonl')
    writeFileSync(file, [JSON.stringify({ system: 'S3', decision: { algedonicAction: 'Log' } }), JSON.stringify(row()), JSON.stringify(row({}, {}, { timestamp: Date.parse('2026-12-10T10:00:00Z') })), '{"decision":{"kind":"thinking-cap"', ''].join('\n'))
    const all = await run('--journal', file)
    expect(all.text).toContain('2 model calls with a decision')
    expect(all.text).toContain('1 line(s) could not be read')
    expect((await run('--journal', file, '--since', '2026-12-15')).text).toContain('1 model calls with a decision')
    expect(readFileSync(file, 'utf8')).toContain('algedonicAction')
  })

  it('refuses what it cannot use', async () => {
    expect((await run('--journal', join(temp(), 'none.jsonl'))).code).toBe(2)
    expect((await run('--since', 'monday')).code).toBe(2)
    expect((await run('--ceiling', '0')).code).toBe(2)
  })

  it('reads what the engine writes: a decision made and sealed by the real governance', async () => {
    const dir = temp()
    initJournal(dir)
    const gov = new CyberneticsGovernance()
    try {
      const made = gov.decideThinkingCap({ launchBudget: 4096, newTurn: true, userMessage: 'debug the failing parser test' })
      gov.observeThinkingCall({ ...made, enforced: true, authority: 'legacy', unattended: false, report: { cap: null, spent: 700, endAsked: false }, reasoningTokens: 700, stopReason: 'tool_use', toolCalls: 1, answerDeltas: 20, firstAnswerMs: 4000, wallMs: 6000 })
    } finally { gov.close() }
    const { code, text } = await run('--journal', join(dir, 's3-decisions.jsonl'))
    expect(code).toBe(0)
    expect(text).toContain('1 model calls with a decision')
    expect(text).toContain('reasoning: 700 tokens over 1 measured calls')
  })
})
