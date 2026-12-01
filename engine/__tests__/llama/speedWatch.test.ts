import { describe, it, expect } from 'vitest'
import { MIN_TASK_TOKENS, parseEvalLine, recoveredNotice, slowNotice, SpeedWatch } from '../../llama/speedWatch.js'

// Lines of the engine log of 2026-11-30 (F268), as llama-server wrote them.
const SLOW_LINE = '31.15.488.861 I slot print_timing: id  0 | task 560 |        eval time =  186338.11 ms /   126 tokens ( 1478.87 ms per token,     0.68 tokens per second)'
const FAST_LINE = '38.01.941.228 I slot print_timing: id  0 | task 984 |        eval time =    5448.68 ms /   194 tokens (   28.09 ms per token,    35.60 tokens per second)'
const PROMPT_LINE = '[llama-server] 38.01.941.216 I slot print_timing: id  0 | task 984 | prompt eval time =     568.55 ms /  1186 tokens (    0.48 ms per token,  2085.99 tokens per second)'

describe('parseEvalLine', () => {
  it('reads how many tokens a task wrote and how fast, from the server\'s own timing line', () => {
    expect(parseEvalLine(SLOW_LINE)).toEqual({ tokens: 126, tokPerSec: 0.68 })
    expect(parseEvalLine(FAST_LINE)).toEqual({ tokens: 194, tokPerSec: 35.6 })
  })
  it('does not take the prompt-reading line for the writing line, alone or in one chunk with it', () => {
    expect(parseEvalLine(PROMPT_LINE)).toBeNull()
    expect(parseEvalLine(`${PROMPT_LINE}\n${FAST_LINE}`)).toEqual({ tokens: 194, tokPerSec: 35.6 })
  })
  it('is null for any other line', () => {
    expect(parseEvalLine('[llama-server] I srv  update_slots: all slots are idle')).toBeNull()
  })
})

describe('SpeedWatch', () => {
  const task = (tokPerSec: number, tokens = 200) => ({ tokens, tokPerSec })

  it('the evening of 2026-11-30 replayed: slow is said once at the first slow task, and recovered once when the speed is back', () => {
    const watch = new SpeedWatch({ usual: 36.5 })
    // message_stop speeds from the log: five slow turns, then the turn after Bambu Studio closed.
    const verdicts = [3.2, 4.3, 2.8, 0.7, 3.3, 3.0, 35.6, 36.6, 40.9].map(s => watch.observe(task(s)))
    expect(verdicts).toEqual(['slow', null, null, null, null, null, 'recovered', null, null])
  })

  it('a slow task does not move the usual speed; a healthy one moves it a fifth of the way', () => {
    const watch = new SpeedWatch({ usual: 40 })
    watch.observe(task(1))
    expect(watch.usual()).toBe(40)
    watch.observe(task(30))
    expect(watch.usual()).toBeCloseTo(38, 5)
  })

  it('never calls a task slow against a speed it has not measured: the first task is the usual', () => {
    const watch = new SpeedWatch({ usual: null })
    expect(watch.observe(task(0.7))).toBeNull()
    expect(watch.usual()).toBe(0.7)
  })

  it('a task of a few tokens says nothing about speed and changes nothing', () => {
    const watch = new SpeedWatch({ usual: 40 })
    expect(watch.observe(task(0.5, MIN_TASK_TOKENS - 1))).toBeNull()
    expect(watch.observe(task(400, MIN_TASK_TOKENS - 1))).toBeNull()
    expect(watch.usual()).toBe(40)
  })

  it('the unattended speed and the interactive one are both usual: 44 after 114 is not slow (logprobs, engine/missionEnv.ts)', () => {
    const watch = new SpeedWatch({ usual: 114 })
    expect(watch.observe(task(44))).toBeNull()
  })

  it('the slowest chat turn of the log (32.9) after the fastest unattended speed measured (120) is not slow, and the evening\'s fastest slow turn (4.3) against the chat\'s own usual is', () => {
    expect(new SpeedWatch({ usual: 120 }).observe(task(32.9))).toBeNull()
    expect(new SpeedWatch({ usual: 36.5 }).observe(task(4.3))).toBe('slow')
  })

  it('a speed between slow and recovered ends nothing: slow stays said until half the usual is reached', () => {
    const watch = new SpeedWatch({ usual: 40 })
    expect(watch.observe(task(2))).toBe('slow')
    expect(watch.observe(task(15))).toBeNull()
    expect(watch.observe(task(2))).toBeNull()
    expect(watch.observe(task(25))).toBe('recovered')
    expect(watch.observe(task(2))).toBe('slow')
  })

  it('after a new load a server that is still slow is said again', () => {
    const watch = new SpeedWatch({ usual: 40 })
    expect(watch.observe(task(2))).toBe('slow')
    watch.newServer()
    expect(watch.observe(task(2))).toBe('slow')
  })

  it('hands a usual speed that moved by more than a twentieth to its keeper, and not every small step', () => {
    const kept: number[] = []
    const watch = new SpeedWatch({ usual: null, keep: tps => kept.push(tps) })
    watch.observe(task(40))
    watch.observe(task(40.5))
    watch.observe(task(41))
    expect(kept).toEqual([40])
    for (let i = 0; i < 6; i++) watch.observe(task(60))
    expect(kept.length).toBeGreaterThan(1)
    expect(kept[kept.length - 1]).toBeGreaterThan(42)
  })
})

describe('the notices', () => {
  it('slow: the measured speed, the usual one, and what the card holds', () => {
    expect(slowNotice({ tokPerSec: 0.68, usual: 36.5 }, 'The graphics card has 1.0 GB free of 31.8 GB.'))
      .toBe('Writing is slow: 0.7 tokens a second, where this model\'s usual here is 37. The graphics card has 1.0 GB free of 31.8 GB.')
  })
  it('recovered: one line', () => {
    expect(recoveredNotice(35.6)).toBe('Writing is back to its usual speed (36 tokens a second).')
  })
})
