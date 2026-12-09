// scripts/__tests__/fix-doc-line-pins.test.mjs
import { describe, expect, it } from 'vitest'
import { rewritePins, choosePinLine, splitBaselined, pinsToKeep, listRefsIn, planListEdits } from '../fix-doc-line-pins.mjs'

describe('rewritePins (one pass, never re-scans its own output)', () => {
  it('two pins on one line each move once: 12->19 is not caught again by 19->25', () => {
    const map = new Map([['store.ts:12', 19], ['store.ts:19', 25]])
    expect(rewritePins('(`store.ts:12`, `store.ts:19`)', map)).toBe('(`store.ts:19`, `store.ts:25`)')
  })

  it('a range maps both ends, and moves the unmapped end by the same delta', () => {
    expect(rewritePins('`learningStore.ts:232-240`', new Map([['learningStore.ts:232', 244], ['learningStore.ts:240', 252]]))).toBe('`learningStore.ts:244-252`')
    expect(rewritePins('`learningStore.ts:232-240`', new Map([['learningStore.ts:232', 244]]))).toBe('`learningStore.ts:244-252`')
  })

  it('leaves longer numbers, other files and path-prefixed names alone', () => {
    const map = new Map([['store.ts:12', 19]])
    expect(rewritePins('store.ts:120 mystore.ts:12 index/store.ts:12 other.ts:12', map)).toBe('store.ts:120 mystore.ts:12 index/store.ts:12 other.ts:12')
  })

  it('a full-path key matches the full-path token', () => {
    const map = new Map([['engine/bridge/conversationLoop.ts:1255', 1263]])
    expect(rewritePins('(`engine/bridge/conversationLoop.ts:1255`)', map)).toBe('(`engine/bridge/conversationLoop.ts:1263`)')
  })

  it('a pin of another symbol that is right where it is stays, though it names the same file and line (final fix wave of slice M2, item 13)', () => {
    // llama/CLAUDE.md on 2026-12-04: `checkpointFit` was right at processManager.ts:1163 and `listeningPidsOnPort`
    // was wrong at the same number; moving every token of the key moved both.
    const text = '**`checkpointFit()`** (`pm.ts:1163`) and (**`listeningPidsOnPort`**, `pm.ts:1163`)'
    const kept = text.indexOf('pm.ts:1163')
    expect(rewritePins(text, new Map([['pm.ts:1163', 1186]]), new Set([kept])))
      .toBe('**`checkpointFit()`** (`pm.ts:1163`) and (**`listeningPidsOnPort`**, `pm.ts:1186`)')
  })
})

describe('a list of lines behind one file name: `f.ts:41/70/107`', () => {
  // engine/projects/CLAUDE.md pins three tools this way. Until 2026-12-08 only the first number
  // was a pin to this script: it moved, and the other two stayed where they were.
  const DOC = 'If the assistant calls `ProjectSearch`/`SaveArtifact`/`AddToKnowledge` (`tools.ts:41/70/107`) it is refused.'

  it('rewritePins moves every number of the list by its own key, not only the first', () => {
    const map = new Map([['tools.ts:41', 51], ['tools.ts:70', 80], ['tools.ts:107', 117]])
    expect(rewritePins('(`tools.ts:41/70/107`)', map)).toBe('(`tools.ts:51/80/117`)')
  })

  it('a number of the list with no key stays, and so does one whose own offset is kept', () => {
    const text = '(`tools.ts:41/70/107`)'
    expect(rewritePins(text, new Map([['tools.ts:70', 80]]))).toBe('(`tools.ts:41/80/107`)')
    // 70 is right for its own symbol; the key comes from another symbol wrongly pinned at 70.
    const kept = new Set([text.indexOf('70')])
    expect(rewritePins(text, new Map([['tools.ts:41', 51], ['tools.ts:70', 80]]), kept)).toBe('(`tools.ts:51/70/107`)')
  })

  it('the list is rewritten in the same single pass: 41->70 is not caught again by 70->99', () => {
    expect(rewritePins('`tools.ts:41/70`', new Map([['tools.ts:41', 70], ['tools.ts:70', 99]]))).toBe('`tools.ts:70/99`')
  })

  it('listRefsIn pairs the first symbol with the first line, and so on, each at the offset of its own number', () => {
    expect(listRefsIn(DOC)).toEqual([
      { sym: 'ProjectSearch', file: 'tools.ts', line: 41, at: DOC.indexOf('41') },
      { sym: 'SaveArtifact', file: 'tools.ts', line: 70, at: DOC.indexOf('70') },
      { sym: 'AddToKnowledge', file: 'tools.ts', line: 107, at: DOC.indexOf('107') },
    ])
  })

  it('a list whose symbols and lines do not pair up, or that has no symbol in front, names no symbol', () => {
    expect(listRefsIn('`a`/`b` (`x.ts:3/9/12`)')).toEqual([])
    expect(listRefsIn('Called from `client.ts:53/58`, and elsewhere.')).toEqual([])
    expect(listRefsIn('`resolveCapabilities` (`probe.ts:119`)')).toEqual([])
  })

  it('planListEdits finds each symbol in the file: a misplaced one gets a key, a right one is kept', () => {
    const lines = fileWith(130, {
      51: 'export const projectSearchTool: ToolImpl = {',
      52: "  name: 'ProjectSearch',",
      70: 'export const saveArtifactTool: ToolImpl = {',
      71: "  name: 'SaveArtifact',",
      117: 'export const addToKnowledgeTool: ToolImpl = {',
      118: "  name: 'AddToKnowledge',",
    })
    const plan = planListEdits(DOC, file => (file === 'tools.ts' ? lines : null))
    // SaveArtifact is within the guard's two lines of 70; the other two moved by ten.
    expect([...plan.edits]).toEqual([['tools.ts:41', 52], ['tools.ts:107', 118]])
    expect([...plan.keep]).toEqual([DOC.indexOf('70')])
    expect(plan.unresolved).toEqual([])
    expect(rewritePins(DOC, plan.edits, plan.keep)).toBe(DOC.replace('41/70/107', '52/70/118'))
  })

  it('planListEdits reports a file it cannot read and a symbol that is nowhere in it', () => {
    expect(planListEdits(DOC, () => null).unresolved).toEqual(['missing file for ProjectSearch @ tools.ts:41', 'missing file for SaveArtifact @ tools.ts:70', 'missing file for AddToKnowledge @ tools.ts:107'])
    const plan = planListEdits(DOC, () => fileWith(10, { 3: "  name: 'ProjectSearch'," }))
    expect([...plan.edits]).toEqual([['tools.ts:41', 3]])
    expect(plan.unresolved).toEqual(['symbol not found: SaveArtifact @ tools.ts:70', 'symbol not found: AddToKnowledge @ tools.ts:107'])
  })
})

describe('pinsToKeep (the offsets of the symbol pins that are right)', () => {
  it('names every symbol pin of the doc that is not among the misplaced refs, by the offset of its file name', () => {
    const text = '**`a`** (`x.ts:3`), (`b`, `x.ts:3`), `c` at `y.ts:9`'
    const keep = pinsToKeep(text, 'p/CLAUDE.md', ['p/CLAUDE.md: b @ x.ts:3'])
    expect([...keep].sort((m, n) => m - n)).toEqual([text.indexOf('x.ts:3'), text.indexOf('y.ts:9')])
  })
})

/** A file of `n` blank lines with the given 1-based lines filled in. */
function fileWith(n, filled) {
  const lines = Array.from({ length: n }, () => '')
  for (const [line, text] of Object.entries(filled)) lines[Number(line) - 1] = text
  return lines
}

describe('choosePinLine (the definition first, the nearest use only when there is none)', () => {
  // 2026-11-11: 44 lines came out of engine/tools/impl/bash.ts and the fixer sent the doc's
  // pin for bashMaxTimeoutMs from 139 to 148, a use, where the definition sits at 95.
  it('the bash.ts case: a use nearer the old pin does not beat the definition', () => {
    const lines = fileWith(170, {
      95: 'export function bashMaxTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {',
      128: '    const cap = bashMaxTimeoutMs()',
      148: '      timeout: Math.min(requested, bashMaxTimeoutMs()),',
      162: '  return `capped at ${bashMaxTimeoutMs()} ms`',
    })
    expect(choosePinLine(lines, 'bashMaxTimeoutMs', 139)).toBe(95)
  })

  it('an exported definition beats a local one of the same name', () => {
    const lines = fileWith(60, { 10: '  const limit = 5', 40: 'export const limit = 9' })
    expect(choosePinLine(lines, 'limit', 12)).toBe(40)
  })

  it('a class member is a definition: a modifier before the name, or a body after the signature', () => {
    const lines = fileWith(90, {
      20: '    await this.ensureRunningLazy(deps)',
      50: '  async ensureRunningLazy(deps: LazyWaitDeps): Promise<void> {',
      70: '  private cannotStop = false',
      80: '    if (this.cannotStop) return',
    })
    expect(choosePinLine(lines, 'ensureRunningLazy', 22)).toBe(50)
    expect(choosePinLine(lines, 'cannotStop', 79)).toBe(70)
  })

  it('two definitions of one name: the one nearer the old pin', () => {
    const lines = fileWith(100, { 10: 'export function open(a: string): void', 80: 'export function open(a: string, b: number): void {' })
    expect(choosePinLine(lines, 'open', 70)).toBe(80)
    expect(choosePinLine(lines, 'open', 20)).toBe(10)
  })

  it('no definition in the file: the nearest occurrence, as before', () => {
    const lines = fileWith(50, { 5: "import { helper } from './helper.js'", 30: '  helper(1)', 44: '  helper(2)' })
    expect(choosePinLine(lines, 'helper', 40)).toBe(44)
  })

  it('a longer name that contains the symbol is not the symbol', () => {
    const lines = fileWith(40, { 10: 'export function openAll(): void {', 30: 'export function open(): void {' })
    expect(choosePinLine(lines, 'open', 11)).toBe(30)
  })

  it('a symbol that is nowhere in the file has no line', () => {
    expect(choosePinLine(fileWith(10, { 3: 'export const other = 1' }), 'gone', 3)).toBeNull()
  })
})

describe('splitBaselined (a ref the guard already allows is reported, never moved)', () => {
  it('keeps the baselined refs out of the work and names them', () => {
    const refs = ['a/CLAUDE.md: one @ x.ts:10', 'a/CLAUDE.md: two @ x.ts:20', 'b/CLAUDE.md: three @ y.ts:30']
    const baseline = ['a/CLAUDE.md: two @ x.ts:20', 'c/CLAUDE.md: elsewhere @ z.ts:1']
    expect(splitBaselined(refs, baseline)).toEqual({
      todo: ['a/CLAUDE.md: one @ x.ts:10', 'b/CLAUDE.md: three @ y.ts:30'],
      skipped: ['a/CLAUDE.md: two @ x.ts:20'],
    })
  })
})

describe('choosePinLine reads a name literally, whatever characters it has', () => {
  it('a name with a dollar sign is that name, not a pattern', () => {
    const lines = fileWith(20, { 4: 'const xstate = 2', 9: 'export const $state = 1', 15: '  use($state)' })
    expect(choosePinLine(lines, '$state', 1)).toBe(9)
  })

  it('pattern characters in a name match themselves only', () => {
    const lines = fileWith(12, { 3: 'export const aXb = 1', 8: 'const x = table[a.b]' })
    expect(choosePinLine(lines, 'a.b', 1)).toBe(8)
    expect(choosePinLine(lines, 'a\b', 1)).toBeNull()
  })
})
