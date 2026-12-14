import { describe, it, expect } from 'bun:test'
import { chunkSegments, chunkTranscriptTurns, TARGET_WORDS, MAX_WORDS } from '../../projects/proseChunker.js'
import { EMBED_MAX_CHARS } from '../../index/embedBound.js'

const words = (n: number, w = 'word') => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ')
const para = (n: number, w?: string) => words(n, w)

describe('chunkSegments', () => {
  it('packs paragraphs toward TARGET_WORDS and never crosses a heading', () => {
    const segs = [
      { heading: ['Book', 'Starter'], text: [para(200, 'a'), para(200, 'b'), para(200, 'c')].join('\n\n') },
      { heading: ['Book', 'Bake'], text: para(50, 'd') },
    ]
    const chunks = chunkSegments(segs)
    expect(chunks.map(c => c.heading)).toEqual(['Book › Starter', 'Book › Starter', 'Book › Bake'])
    expect(chunks[0].text.split(/\s+/).length).toBeLessThanOrEqual(MAX_WORDS)
    expect(chunks[0].text).toContain('a0')
    expect(chunks[0].text).toContain('b0')
    expect(chunks[0].text).not.toContain('c0')
    expect(chunks.map(c => c.ordinal)).toEqual([1, 2, 3])
  })
  it('carries the previous chunk\'s last paragraph as overlap', () => {
    const segs = [{ heading: ['H'], text: [para(400, 'a'), para(400, 'b')].join('\n\n') }]
    const chunks = chunkSegments(segs)
    expect(chunks).toHaveLength(2)
    expect(chunks[1].text.startsWith('a0 ')).toBe(true)   // overlap = whole previous paragraph
    expect(chunks[1].text).toContain('b399')
  })
  it('splits a single paragraph longer than MAX_WORDS by sentence', () => {
    const long = Array.from({ length: 120 }, (_, i) => `Sentence ${i} has exactly eight words in it.`).join(' ')
    const chunks = chunkSegments([{ heading: ['H'], text: long }])
    expect(chunks.length).toBeGreaterThan(1)
    for (const c of chunks) expect(c.text.split(/\s+/).length).toBeLessThanOrEqual(MAX_WORDS)
  })
  it('keeps page and chapter and skips empty segments', () => {
    const chunks = chunkSegments([{ heading: ['g.pdf', 'page 3'], page: 3, text: 'short' }, { heading: ['x'], text: '  ' }])
    expect(chunks).toEqual([{ heading: 'g.pdf › page 3', page: 3, chapter: undefined, ordinal: 3, text: 'short' }])
  })
  // F330: words are counted by their blanks, so a long table row or a line of minified JSON is one "word" of any length.
  it('a paragraph with few blanks is split by its length, and no chunk is longer than the embedding server reads', () => {
    const row = '|12.5|40|yes'.repeat(1200)
    const chunks = chunkSegments([{ heading: ['H'], text: `${para(100, 'a')}\n\n${row}\n\n${para(100, 'b')}` }])
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(EMBED_MAX_CHARS)
    expect(chunks.map(c => c.text).join('')).toContain('b99')
    // A run with no blank is cut by length, so one value may lie across a cut: counted in the chunks put together.
    expect((chunks.map(c => c.text).join('').match(/12\.5/g) ?? []).length).toBeGreaterThanOrEqual(1200)
  })
  it('paragraphs of long words are packed by length as well as by words', () => {
    const long = (w: string) => Array.from({ length: 200 }, (_, i) => `${w.repeat(14)}${i}`).join(' ')
    const chunks = chunkSegments([{ heading: ['H'], text: [long('ab'), long('cd')].join('\n\n') }])
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(EMBED_MAX_CHARS)
  })
  it('TARGET_WORDS is 500 and MAX_WORDS 800', () => { expect(TARGET_WORDS).toBe(500); expect(MAX_WORDS).toBe(800) })
})

describe('chunkTranscriptTurns', () => {
  it('one chunk per user/assistant pair under the chat title', () => {
    const chunks = chunkTranscriptTurns([{ user: 'How much resin?', assistant: 'About 400 ml.' }, { user: 'Brand?', assistant: 'Any clear epoxy.' }], 'Resin questions')
    expect(chunks).toHaveLength(2)
    expect(chunks[0]).toEqual({ heading: 'Resin questions', ordinal: 1, text: 'User: How much resin?\n\nAssistant: About 400 ml.' })
    expect(chunks[1].ordinal).toBe(2)
  })
  // F330: one long answer was one chunk of 2,854 tokens, refused by the embedding server after every turn of its chat.
  it('a turn longer than the embedding server reads becomes several chunks of the same turn, each saying who speaks', () => {
    const answer = Array.from({ length: 30 }, (_, i) => `Step ${i}: ${words(60, 'sand')}.`).join('\n\n')
    const chunks = chunkTranscriptTurns([{ user: 'How do I finish the table?', assistant: answer }, { user: 'Thanks.', assistant: 'Any time.' }], 'Table')
    const first = chunks.filter(c => c.ordinal === 1)
    expect(first.length).toBeGreaterThan(1)
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(EMBED_MAX_CHARS)
    expect(first[0].text.startsWith('User: How do I finish the table?\n\nAssistant: Step 0: ')).toBe(true)
    for (const c of first.slice(1)) expect(c.text.startsWith('Assistant (continued): ')).toBe(true)
    for (let i = 0; i < 30; i++) expect(first.filter(c => c.text.includes(`Step ${i}: `))).toHaveLength(1)
    expect(chunks.every(c => c.heading === 'Table')).toBe(true)
    expect(chunks.at(-1)).toEqual({ heading: 'Table', ordinal: 2, text: 'User: Thanks.\n\nAssistant: Any time.' })
  })
  it('a long pasted question is split too, and the answer is its own chunk after it', () => {
    const pasted = Array.from({ length: 30 }, (_, i) => `Line ${i}: ${words(60, 'log')}.`).join('\n\n')
    const chunks = chunkTranscriptTurns([{ user: pasted, assistant: 'The disk is full.' }], 'Logs')
    expect(chunks[0].text.startsWith('User: Line 0: ')).toBe(true)
    expect(chunks.slice(1, -1).every(c => c.text.startsWith('User (continued): '))).toBe(true)
    expect(chunks.at(-1)!.text).toContain('Assistant: The disk is full.')
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(EMBED_MAX_CHARS)
  })
})
