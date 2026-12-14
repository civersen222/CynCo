/**
 * F330: the longest text one chunk may carry to the embedding server.
 *
 * The server reads 2,048 tokens of an input and refuses a longer one. On 2026-12-12 its log held one refusal after
 * another for the same 2,854 tokens: a long answer in a project chat was one chunk, and the chat is embedded again
 * after every turn. The client cuts a refused input to its first part (F310), so most of that answer had no vector.
 * The bound belongs where the text is cut into chunks; the client's cut stays for text denser than prose.
 */
import { describe, expect, it } from 'vitest'
import { EMBED_MAX_CHARS, splitForEmbedding } from '../../index/embedBound.js'

const sentence = (i: number): string => `Sentence number ${i} says something plain about epoxy resin and how long it needs to cure.`
const paragraph = (from: number, n: number): string => Array.from({ length: n }, (_, i) => sentence(from + i)).join(' ')
/** The text without its blanks: what a split may not lose, repeat or reorder. */
const bare = (s: string): string => s.replace(/\s+/g, '')

describe('splitForEmbedding', () => {
  it('a text inside the bound is one part, unchanged', () => {
    expect(splitForEmbedding('short text')).toEqual(['short text'])
    const exact = 'x'.repeat(EMBED_MAX_CHARS)
    expect(splitForEmbedding(exact)).toEqual([exact])
  })

  it('a longer text becomes parts inside the bound that hold all of it, in order', () => {
    const text = Array.from({ length: 12 }, (_, i) => paragraph(i * 20, 14)).join('\n\n')
    expect(text.length).toBeGreaterThan(EMBED_MAX_CHARS * 2)
    const parts = splitForEmbedding(text)
    expect(parts.length).toBeGreaterThan(2)
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(EMBED_MAX_CHARS)
    expect(bare(parts.join(''))).toBe(bare(text))
  })

  it('it is split between paragraphs where a paragraph ends in the second half of the part', () => {
    const a = paragraph(0, 40), b = paragraph(100, 40)
    expect(a.length).toBeGreaterThan(EMBED_MAX_CHARS / 2)
    expect(a.length).toBeLessThan(EMBED_MAX_CHARS)
    expect(splitForEmbedding(`${a}\n\n${b}`)).toEqual([a, b])
  })

  it('with no paragraph end it is split after a line, then after a sentence, then at a blank', () => {
    const lines = Array.from({ length: 200 }, (_, i) => `| row ${i} | 12.5 | 40 |`).join('\n')
    for (const p of splitForEmbedding(lines, 1000)) expect(p).toMatch(/^\| row \d+ .*\|$/s)
    for (const p of splitForEmbedding(paragraph(0, 40), 1000)) expect(p).toMatch(/^Sentence .*\.$/s)
    const words = Array.from({ length: 900 }, (_, i) => `w${i}`).join(' ')
    for (const p of splitForEmbedding(words, 1000)) expect(p).toMatch(/^w\d+( w\d+)*$/)
  })

  it('a split keeps the indent of the line it starts with', () => {
    const list = Array.from({ length: 60 }, (_, i) => `- item ${i}\n    indented detail ${i}`).join('\n\n')
    for (const p of splitForEmbedding(list, 400).slice(1)) expect(p).toMatch(/^(- item|    indented)/)
  })

  it('text with no blank at all is split by length, never inside a character', () => {
    const json = '{"a":1,' .repeat(400)
    const parts = splitForEmbedding(json, 1000)
    expect(parts.join('')).toBe(json)
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(1000)
    const faces = '😀'.repeat(700) // two code units each, so a cut at 999 would be inside one
    for (const p of splitForEmbedding(faces, 999)) expect(p).toMatch(/^(😀)+$/u)
  })
})
