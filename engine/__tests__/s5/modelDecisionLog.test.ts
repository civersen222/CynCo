/**
 * docs/NOW.md, "Found on the way in the model-descriptor work": S5's REFUSED log line for a model decision under
 * llama.cpp was written at every turn. S5 decides afresh at each turn, and the loop refuses a model name handed to it
 * inside a turn each time (a switch is made between turns, F292), so one standing decision filled the log with one
 * sentence. It cannot fire today (rule W2 needs two models offered, and both call sites offer one); with the model
 * list in place a second model is one decision away.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { modelDecisionLogLine } from '../../s5/decisionEvent.js'

const REFUSAL = 'qwen4-35b-a3b was not loaded: under llama.cpp a model is switched between turns'

describe('modelDecisionLogLine: an enforced model decision in the log', () => {
  it('a refusal is written once for the same model, however often S5 decides it again', () => {
    const loop = {}
    const first = modelDecisionLogLine(loop, 'qwen4-35b-a3b', REFUSAL)
    expect(first).toBe(`[s5] model switch to qwen4-35b-a3b REFUSED: ${REFUSAL} (said once: the same decision is refused at every turn until the model is switched)`)
    expect(modelDecisionLogLine(loop, 'qwen4-35b-a3b', REFUSAL)).toBeNull()
    expect(modelDecisionLogLine(loop, 'qwen4-35b-a3b', REFUSAL)).toBeNull()
  })

  it('another model refused is news', () => {
    const loop = {}
    modelDecisionLogLine(loop, 'qwen4-35b-a3b', REFUSAL)
    expect(modelDecisionLogLine(loop, 'qwen3.6-27b-nvfp4', 'qwen3.6-27b-nvfp4 was not loaded')).toMatch(/^\[s5\] model switch to qwen3\.6-27b-nvfp4 REFUSED/)
    // And going back to the first is a change of decision, so it is said again.
    expect(modelDecisionLogLine(loop, 'qwen4-35b-a3b', REFUSAL)).not.toBeNull()
  })

  it('a switch that was taken is always written, and after it a refusal is news again', () => {
    const loop = {}
    modelDecisionLogLine(loop, 'qwen4-35b-a3b', REFUSAL)
    expect(modelDecisionLogLine(loop, 'qwen3:14b', null)).toBe('[s5] ENFORCE: model switch to qwen3:14b')
    expect(modelDecisionLogLine(loop, 'qwen3:14b', null)).toBe('[s5] ENFORCE: model switch to qwen3:14b')
    expect(modelDecisionLogLine(loop, 'qwen4-35b-a3b', REFUSAL)).not.toBeNull()
  })

  it('each loop has its own memory: a sub-agent\'s refusal does not silence the main loop\'s', () => {
    const main = {}, sub = {}
    expect(modelDecisionLogLine(main, 'qwen4-35b-a3b', REFUSAL)).not.toBeNull()
    expect(modelDecisionLogLine(sub, 'qwen4-35b-a3b', REFUSAL)).not.toBeNull()
    expect(modelDecisionLogLine(main, 'qwen4-35b-a3b', REFUSAL)).toBeNull()
  })

  it('the loop writes the line through it (source pin: the rule cannot fire with one model offered)', () => {
    const src = readFileSync(join(process.cwd(), 'engine', 'bridge', 'conversationLoop.ts'), 'utf8')
    expect(src).toMatch(/const refused = this\.updateModel\(decision\.model\)\s*\n\s*\{ const line = modelDecisionLogLine\(this, decision\.model, refused\); if \(line\) console\.log\(line\) \}/)
    expect(src).not.toMatch(/REFUSED: \$\{refused\}/)
  })
})
