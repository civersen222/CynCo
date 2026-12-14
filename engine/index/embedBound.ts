/**
 * engine/index/embedBound.ts: the longest text one chunk may carry to the embedding server (F330).
 *
 * nomic-embed-text reads 2,048 tokens, and CynCo's embedding server refuses a longer input (F310). Every chunker
 * whose source has no length of its own (a chat turn, a section of a research report, a table row) cuts here, so
 * that all of a long text has a vector and not only its first part. The client's cut (`embedCut`, `embedClient.ts`)
 * stays for text denser than the bound allows for.
 *
 * Measured with the server's own tokenizer on 2026-12-14: 5,000 characters are 1,415 tokens of this repository's
 * markdown at the median and 1,847 at the most (155 pieces); of TypeScript, 3 pieces of 79 pass 2,048; of JSON made
 * of numbers, 9 of 57. At 6,000 characters 20 TypeScript pieces of 65 do.
 */
export const EMBED_MAX_CHARS = 5000

/** Where a part may end, best first: after a paragraph, a line, a sentence, at a blank. */
const BREAKS = [/\n[ \t]*\n/g, /\n/g, /[.!?]["')\]]*\s/g, /\s/g]

/** The end of the first part of `text` that is longer than `max`: the last break of the best kind in its second half, else `max`. */
function partEnd(text: string, max: number): number {
  const window = text.slice(0, max + 1)
  for (const re of BREAKS) {
    let end = -1
    for (const m of window.matchAll(re)) {
      const at = m.index + m[0].length
      if (at <= max + 1) end = at
    }
    if (end > max / 2) return Math.min(end, max)
  }
  // No break: by length, and not between the two halves of one character.
  const c = text.charCodeAt(max - 1)
  return max > 1 && c >= 0xd800 && c <= 0xdbff ? max - 1 : max
}

/** `text` in parts of at most `max` characters, in order, with nothing left out but the blanks at the cuts. */
export function splitForEmbedding(text: string, max = EMBED_MAX_CHARS): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > max) {
    const end = partEnd(rest, max)
    const part = rest.slice(0, end).trimEnd()
    if (part) out.push(part)
    rest = rest.slice(end).replace(/^\s*\n|^\s+/, '')
  }
  if (rest.trim()) out.push(rest)
  return out
}
