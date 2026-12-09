/**
 * The thinking cap on the dashboard (docs/decisions/2026-12-08-dynamic-thinking-cap.md): the
 * Governance pane says, beside the turn's other readings, what the last model call was given to
 * reason with and why, in the regulator's own words. Text, not a tooltip: a phone has no hover.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../dashboard/index.html'), 'utf-8')

function extractFunction(name: string): string {
  const startAt = html.indexOf('function ' + name + '(')
  if (startAt < 0) throw new Error('function ' + name + ' not found in index.html')
  let depth = 0
  for (let i = html.indexOf('{', startAt); i < html.length; i++) {
    if (html[i] === '{') depth++
    else if (html[i] === '}') { depth--; if (depth === 0) return html.slice(startAt, i + 1) }
  }
  throw new Error('unbalanced braces for ' + name)
}

const thinkingCapLabel = new Function(`${extractFunction('thinkingCapLabel')}; return thinkingCapLabel;`)() as (tc: any) => string

const frame = {
  cap: 1024, floor: 256, ceiling: 4096, rule: 'spare', moved: 'lowered', enforced: true, authority: 'legacy',
  reason: 'the last 3 calls each acted and none thought past 120 tokens, an eighth or less of the cap of 2048: half of it',
  onRequest: 1024, reasoningTokens: 300, endedByCap: false, held: null, firstAnswerMs: 2100,
}

describe('the thinking-cap row of the Governance pane', () => {
  it('says the cap, the ceiling it is under, and why', () => {
    expect(thinkingCapLabel(frame)).toBe('1024 of 4096 tokens — the last 3 calls each acted and none thought past 120 tokens, an eighth or less of the cap of 2048: half of it')
  })

  it('says when the decision was only advised', () => {
    expect(thinkingCapLabel({ ...frame, enforced: false, authority: 'advisory', onRequest: null }))
      .toBe('1024 of 4096 tokens (advised, not applied) — the last 3 calls each acted and none thought past 120 tokens, an eighth or less of the cap of 2048: half of it')
  })

  it('says when the reasoning reached the cap, and when the server did not hold it', () => {
    expect(thinkingCapLabel({ ...frame, endedByCap: true, held: true, reasoningTokens: 1060 })).toContain(' · the reasoning reached it (about 1060 tokens)')
    expect(thinkingCapLabel({ ...frame, endedByCap: true, held: false, reasoningTokens: 3900 })).toContain(' · the model server did not end the reasoning at it (about 3900 tokens)')
  })

  it('says when a smaller cap was on the request than the regulator\'s: the stuck tier\'s', () => {
    expect(thinkingCapLabel({ ...frame, cap: 256, onRequest: 64 })).toContain('256 of 4096 tokens, 64 on the request — ')
  })

  it('no decision is said as that, not left blank', () => {
    expect(thinkingCapLabel(null)).toBe('not decided — the launch budget alone')
    expect(thinkingCapLabel(undefined)).toBe('not decided — the launch budget alone')
  })

  it('the pane has the row and the status frame fills it as text', () => {
    expect(html).toContain('id="govThinkCap"')
    const render = extractFunction('renderGovernance')
    expect(render).toContain("document.getElementById('govThinkCap')")
    expect(render).toContain('.textContent = thinkingCapLabel(gov.thinkingCap)')
  })
})
