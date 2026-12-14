import { createHash } from 'crypto'
import type { Chunk } from './types.js'
import { EMBED_MAX_CHARS, splitForEmbedding } from './embedBound.js'

export function chunkResearchReport(filePath: string, content: string): Chunk[] {
  if (!content.trim()) return []

  const fileHash = createHash('sha256').update(content).digest('hex').slice(0, 16)
  const lines = content.split('\n')
  const chunks: Chunk[] = []

  let currentHeading = ''
  let currentStart = 0
  let currentLines: string[] = []

  /**
   * The section from `currentStart` to the line before `end` (both 0-based), as one chunk, or as several where it is
   * longer than the embedding server reads (F330): split between lines, each with the lines it holds.
   */
  const pushSection = (end: number): void => {
    const content = currentLines.join('\n').trim()
    if (content.length <= 50) return
    const row = { filePath, chunkType: 'research' as const, name: currentHeading || null, fileHash }
    if (content.length <= EMBED_MAX_CHARS) {
      chunks.push({ ...row, startLine: currentStart + 1, endLine: end, content })
      return
    }
    let from = currentStart
    let held: string[] = []
    const flush = (to: number): void => {
      // One line longer than the bound is split inside the line; every part then has that line's number.
      for (const part of splitForEmbedding(held.join('\n'))) chunks.push({ ...row, startLine: from + 1, endLine: to, content: part })
      held = []
    }
    currentLines.forEach((line, k) => {
      const at = currentStart + k
      if (held.length && held.join('\n').length + 1 + line.length > EMBED_MAX_CHARS) flush(at)
      if (held.length === 0) {
        if (line.trim() === '') return
        from = at
      }
      held.push(line)
    })
    while (held.length && held.at(-1)!.trim() === '') held.pop()
    if (held.length) flush(from + held.length)
  }

  for (let i = 0; i < lines.length; i++) {
    const headingMatch = lines[i].match(/^#{1,3}\s+(.+)/)

    if (headingMatch && currentLines.length > 0) {
      pushSection(i)
      currentHeading = headingMatch[1].trim()
      currentStart = i
      currentLines = [lines[i]]
    } else {
      if (!currentHeading && headingMatch) {
        currentHeading = headingMatch[1].trim()
        currentStart = i
      }
      currentLines.push(lines[i])
    }
  }

  if (currentLines.length > 0) pushSection(lines.length)

  return chunks
}
