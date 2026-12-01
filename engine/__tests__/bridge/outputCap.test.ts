import { describe, expect, it } from 'vitest'
import { OUTPUT_CAP_NUDGE_LIMIT, outputCapNotice } from '../../bridge/outputCap.js'

describe('outputCapNotice (F269)', () => {
  it('names the cap, says nothing after the cut arrived, and says how to go on in pieces', () => {
    const text = outputCapNotice(16384)
    expect(text).toContain('output limit of 16384 tokens')
    expect(text).toContain('Nothing after the cut arrived')
    expect(text).toContain('Do not write it again in one piece')
    expect(text).toContain('Write a first part, then add the rest with Edit')
  })

  it('does not tell the model to call a tool now (that nudge is for a reply that ended, not one cut)', () => {
    expect(outputCapNotice(8192)).not.toContain('Call a tool now')
  })

  it('allows two notices per user message', () => {
    expect(OUTPUT_CAP_NUDGE_LIMIT).toBe(2)
  })
})
