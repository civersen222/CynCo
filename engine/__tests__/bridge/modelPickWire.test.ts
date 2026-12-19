/**
 * What the engine says to the terminal app about a model switch (R3). `engine/main.ts` starts the
 * engine when it is imported, so these are pins on its text, as the guards pin other entry points.
 *
 * - Every session.ready names the provider that serves: the terminal app's picker lists the
 *   engine's profiles under llama.cpp and Ollama's models otherwise from it
 *   (tui/tests/test_model_picker_source.py).
 * - A /model answer ends a message in the terminal only when no turn is running: a refusal that
 *   lands in the middle of a turn must not end that turn's message.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'

const main = readFileSync('engine/main.ts', 'utf-8').replace(/\r\n/g, '\n')

/** The text of the object literal that starts at `at` (the `{` before it), up to its matching `}`. */
function literalAt(at: number): string {
  const open = main.lastIndexOf('{', at)
  let depth = 0
  for (let i = open; i < main.length; i++) {
    if (main[i] === '{') depth++
    else if (main[i] === '}' && --depth === 0) return main.slice(open, i + 1)
  }
  throw new Error('unterminated literal')
}

describe('session.ready in engine/main.ts', () => {
  it('names the provider every time it is sent', () => {
    const sites = [...main.matchAll(/type: 'session\.ready'/g)].map(m => m.index!)
    expect(sites.length).toBeGreaterThanOrEqual(2)
    for (const at of sites) expect(literalAt(at)).toContain('provider: config.provider')
  })
})

describe('a /model answer and a running turn', () => {
  it("the end of message a switch's answer sends waits for no turn to be running", () => {
    // Every answer under llama.cpp goes through announceModelSwitch; the other branch of /model is reached only
    // without model control, where updateModel never refuses (engine/config.ts, modelSwitchRefusal).
    const announce = main.slice(main.indexOf('function announceModelSwitch('), main.indexOf('async function switchModel('))
    const ends = announce.split('\n').filter(l => l.includes("type: 'message.complete'"))
    expect(ends).toHaveLength(1)
    expect(ends[0]).toMatch(/if \(!loop\.isProcessing\)/)
  })
})

describe('the start-up check of the model server', () => {
  it('goes through startupReading, so a lazy engine\'s cold server is not read as a failure', () => {
    expect(main).toContain('startupReading({')
    expect(main).not.toMatch(/provider\.healthCheck\(\)\.then/)
    // The port is asked only through the reading's `healthy`, for a provider whose own state is not known.
    expect(main).toContain('healthy: () => provider.healthCheck(),')
    expect(main).toContain("modelState: llamaPm?.modelState ? llamaPm.modelState() : null,")
    expect(main).toContain('lazy: startupLazy().lazy,')
    // A model not loaded on purpose goes on to session.ready; only `unreachable` is the error branch.
    expect(main).toContain("if (reading.kind !== 'unreachable') {")
    expect(main).toContain("if (reading.kind === 'not-loaded') console.log(")
  })
})
