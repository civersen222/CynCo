/**
 * Governance, Brain, History and Config, on the page as it runs (`helpers/runningPage.ts`).
 *
 * What these screens say has to be what is so: the turns are the engine's count and not the page's own guess, two
 * sessions can be told apart, the legend of the brain's strip names the colours the strip is drawn with, and a
 * switch can be pressed.
 */
import { describe, expect, it } from 'vitest'
import { AT_REST, runPage, type Answer, type El } from '../helpers/runningPage.js'

const tool = (n: number) => [
  { type: 'tool.start', toolId: `t${n}`, toolName: 'Read', input: { file_path: 'notes.md' } },
  { type: 'tool.complete', toolId: `t${n}`, toolName: 'Read', result: 'ok', isError: false },
]
const done = { type: 'message.complete', messageId: 'm', stopReason: 'end_turn' }

describe('Governance: Turns', () => {
  /** An engine whose conversation holds `turns` turns, as `countUserTurns` counts them. */
  const engine = (e: { turns: number }): Answer => path => (path === '/api/session' ? { ...AT_REST, turns: e.turns } : undefined)

  it('is what the engine counts: tool calls add nothing, and neither does the end of a turn it had counted already', async () => {
    const e = { turns: 3 }
    const page = runPage({ wide: true, answers: engine(e) })
    await page.connect()
    page.frames(...tool(1), ...tool(2), ...tool(3), ...tool(4))
    await page.settle()
    expect(page.el('connTurns').textContent).toBe('3')
    page.frames(done)
    await page.settle()
    expect(page.el('connTurns').textContent).toBe('3')
  })

  it('goes up when the engine has counted another turn', async () => {
    const e = { turns: 3 }
    const page = runPage({ wide: true, answers: engine(e) })
    await page.connect()
    e.turns = 4
    page.frames(...tool(1), done)
    await page.settle()
    expect(page.el('connTurns').textContent).toBe('4')
  })

  it('belongs to the conversation that is open: another one starts from its own count', async () => {
    const e = { turns: 9 }
    const page = runPage({ wide: true, answers: engine(e) })
    await page.connect()
    e.turns = 1
    page.frames({ type: 'project.opened', slug: 'garden-plan', chat: 'beds.jsonl', title: 'Beds' })
    await page.settle()
    expect(page.el('connTurns').textContent).toBe('1')
  })

  it('is right again after a reconnect to an engine that was restarted', async () => {
    const e = { turns: 9 }
    const page = runPage({ wide: true, answers: engine(e) })
    await page.connect()
    page.drop()
    e.turns = 0
    await page.connect()
    expect(page.el('connTurns').textContent).toBe('0')
  })
})

describe('History: the list of sessions', () => {
  it('shows each session by its whole id: ids that begin alike are told apart', async () => {
    const ids = ['session-1766000000001', 'session-1766000000002']
    const page = runPage({
      wide: true,
      answers: path => (path === '/api/sessions' ? ids.map(sessionId => ({ sessionId, outcome: 'viable', totalTurns: 4, toolSuccessRate: 0.9 })) : undefined),
    })
    await page.settle()
    const said = page.el('sessionSelect').children.map(o => o.textContent)
    expect(said).toEqual(ids.map(id => `${id} | viable | 4 turns | 90% success`))
  })
})

describe('Brain: the legend of the strip', () => {
  /** The strip as it was drawn: each bar or mark with its colour, on a canvas `width` px wide and 60 high. */
  function drawn(page: ReturnType<typeof runPage>, frames: Record<string, unknown>[]) {
    const canvas = page.el('brain-sparkline') as El & Record<string, any>
    const bars: { color: string; x: number; height: number }[] = []
    const marks: string[] = []
    canvas.clientWidth = 200
    canvas.height = 60
    canvas.getContext = (() => ({
      fillStyle: '', clearRect() { bars.length = 0; marks.length = 0 },
      fillRect(x: number, _y: number, _w: number, height: number) { bars.push({ color: this.fillStyle, x, height }) },
      beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() { marks.push(this.fillStyle) },
    })) as any
    page.frames(...frames)
    return { bars, marks }
  }
  /** The colour the legend shows beside the entry that says `words`. */
  function legendColor(page: ReturnType<typeof runPage>, words: RegExp): string {
    const entry = page.el('brainLegend').children.find(e => words.test(e.textContent))
    if (!entry) throw new Error(`the legend has no entry ${words}`)
    return entry.children[0]!.style.background || entry.children[0]!.style.color
  }
  const point = (h: number, kind: string) => ({ i: 0, h, kind, top: [] })

  it('names every colour the strip is drawn with', async () => {
    const page = runPage({ wide: true })
    await page.connect()
    const calm = (kind: string) => Array.from({ length: 10 }, () => point(0.3, kind))
    const { bars, marks } = drawn(page, [
      { type: 'brain.uncertainty', points: [...calm('thinking'), ...calm('output'), point(3, 'output')] },
      { type: 'brain.toolUncertainty', points: [point(0.2, 'tool')] },
      { type: 'brain.toolDivergence', tool: 'Read' },
    ])
    expect(bars[0]!.color).toBe(legendColor(page, /^\s*thinking/))
    expect(bars[10]!.color).toBe(legendColor(page, /^\s*answer/))
    expect(bars[20]!.color).toBe(legendColor(page, /^\s*far less sure than usual/))
    expect(bars[21]!.color).toBe(legendColor(page, /^\s*writing a tool call/))
    expect(marks[0]).toBe(legendColor(page, /asked again for a read/))
    // Four bars that look different, and nothing drawn that the legend leaves out.
    expect(new Set(bars.map(b => b.color)).size).toBe(4)
    expect(page.el('brainLegend').children).toHaveLength(5)
  })

  it('says what the height means, and it is so: the less sure, the taller', async () => {
    const page = runPage({ wide: true })
    await page.connect()
    const { bars } = drawn(page, [{ type: 'brain.uncertainty', points: [point(0.1, 'output'), point(1, 'output'), point(0.5, 'output')] }])
    expect(bars[1]!.height).toBeGreaterThan(bars[2]!.height)
    expect(bars[2]!.height).toBeGreaterThan(bars[0]!.height)
    expect(bars.map(b => b.x)).toEqual([0, 1, 2])
    expect(page.el('brainLegendHeight').textContent).toBe('One bar is one token, the newest on the right. The taller the bar, the less sure the model was of it: a low one was nearly certain, at a tall one several tokens were about as likely.')
  })
})

describe('Config: a switch can be pressed', () => {
  it('each switch\'s name belongs to it, and a press on it is a change to apply', async () => {
    const page = runPage({ wide: true })
    await page.connect()
    for (const [id, status] of [['toggleToolRouting', 'statusToolRouting'], ['toggleContractEnf', 'statusContractEnf'], ['toggleVSM', 'statusVSM']] as const) {
      const box = page.el(id) as El & { checked?: boolean }
      expect(page.doc.all().filter(e => e.tagName === 'LABEL' && e.getAttribute('for') === id), id).toHaveLength(1)
      box.checked = true
      box.fire('change')
      expect(page.el(status).textContent).toBe('ON')
    }
    expect(page.eval('state.pendingChanges')).toEqual({ toolRouting: true, contractEnforcement: true, ablation: false })
  })
})
