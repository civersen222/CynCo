/**
 * engine/projects/proseChunker.ts — headings first, then paragraphs.
 *
 * A chunk never crosses a heading boundary. Paragraphs are packed toward
 * TARGET_WORDS; a paragraph that would push past MAX_WORDS starts a new chunk,
 * and each new chunk begins with the previous chunk's last paragraph so a
 * sentence cut by the boundary is still findable. A single paragraph longer
 * than MAX_WORDS is split at sentence ends. Ordinal = page or chapter ordinal
 * when the segment has one, else the chunk's 1-based position in the file.
 *
 * Words are counted by their blanks, so a table row or a line of minified JSON
 * is one "word" of any length: every chunk is also kept inside the characters
 * the embedding server reads (EMBED_MAX_CHARS, F330).
 */
import { EMBED_MAX_CHARS, splitForEmbedding } from '../index/embedBound.js'
import type { Segment } from './extract/types.js'

export type ProseChunk = { heading: string; page?: number; chapter?: string; ordinal: number; text: string }
export const TARGET_WORDS = 500
export const MAX_WORDS = 800

const wc = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0)

function splitLongParagraph(p: string): string[] {
  const sentences = p.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [p]
  const out: string[] = []
  let cur = ''
  for (const s of sentences) {
    if (wc(cur) + wc(s) > MAX_WORDS && cur) { out.push(cur.trim()); cur = '' }
    cur += s
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

export function chunkSegments(segments: Segment[]): ProseChunk[] {
  const out: ProseChunk[] = []
  let fileOrdinal = 0
  for (const seg of segments) {
    const text = seg.text.trim()
    if (!text) continue
    const heading = seg.heading.join(' › ')
    const fixedOrdinal = seg.page ?? (seg.chapter ? segments.filter(s => s.chapter).indexOf(seg) + 1 : null)
    const paragraphs = text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean).flatMap(p => (wc(p) > MAX_WORDS ? splitLongParagraph(p) : [p])).flatMap(p => splitForEmbedding(p))
    let cur: string[] = []
    let overlap: string | null = null
    const push = () => {
      if (!cur.length) return
      fileOrdinal++
      out.push({ heading, page: seg.page, chapter: seg.chapter, ordinal: fixedOrdinal ?? fileOrdinal, text: cur.join('\n\n') })
      overlap = cur[cur.length - 1]
      cur = []
    }
    for (const p of paragraphs) {
      const curWords = wc(cur.join(' '))
      const tooLong = cur.join('\n\n').length + 2 + p.length > EMBED_MAX_CHARS
      if (cur.length && (curWords + wc(p) > MAX_WORDS || curWords + wc(p) > TARGET_WORDS || tooLong)) {
        push()
        if (overlap && wc(overlap) + wc(p) <= MAX_WORDS && (overlap as string).length + 2 + p.length <= EMBED_MAX_CHARS) cur.push(overlap)
      }
      cur.push(p)
    }
    push()
  }
  return out
}

/** What one speaker said, in parts inside the bound; every part says who speaks. */
function spokenParts(who: 'User' | 'Assistant', text: string): string[] {
  const again = `${who} (continued): `
  return splitForEmbedding(text, EMBED_MAX_CHARS - again.length).map((p, i) => `${i === 0 ? `${who}: ` : again}${p}`)
}

/**
 * One chunk per turn, with the turn's number as its ordinal. A turn longer than the embedding server reads is several
 * chunks with the same ordinal, split where a paragraph ends (F330: it was one chunk of any length, and the server
 * refused it again after every turn, because a chat is embedded whole each time).
 */
export function chunkTranscriptTurns(turns: { user: string; assistant: string }[], title: string): ProseChunk[] {
  return turns
    .filter(t => t.user.trim() || t.assistant.trim())
    .flatMap((t, i) => {
      const turn = { heading: title, ordinal: i + 1 }
      const whole = `User: ${t.user.trim()}\n\nAssistant: ${t.assistant.trim()}`
      if (whole.length <= EMBED_MAX_CHARS) return [{ ...turn, text: whole }]
      const asked = spokenParts('User', t.user.trim()), answered = spokenParts('Assistant', t.assistant.trim())
      // The end of the question stays with the start of the answer where both fit in one chunk.
      const q = asked.at(-1), a = answered[0]
      if (q !== undefined && a !== undefined && q.length + 2 + a.length <= EMBED_MAX_CHARS) {
        asked.pop()
        answered[0] = `${q}\n\n${a}`
      }
      return [...asked, ...answered].map(text => ({ ...turn, text }))
    })
}
