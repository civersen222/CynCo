/**
 * engine/notices.ts: the system notices, what CynCo itself tells the owner outside any chat, some with a question
 * and its answers (the owner, 2026-12-14). Why it exists beside the chat's notice channel and the phone's pages,
 * and what it costs: docs/decisions/2026-12-14-system-notices-and-build-check.md.
 *
 * One folder, `<CynCo home>/notices/`, and at most two files a notice, each with one writer:
 * - `<id>.json`, the sender's: its words. Any CynCo process may be a sender (`postNotice`).
 * - `<id>.closed.json`, how it ended: the owner's answer (`answerNotice`, the dashboard's route) or the sender
 *   taking it back (`withdrawNotice`). It holds the notice as it stood then, so what was answered is what is kept,
 *   and a sender that renews its words at the same moment cannot change or lose an answer.
 * The id is what makes a repeated notice one notice: posted again it is renewed in place, and once closed it stays
 * closed; a sender that has something new to ask uses a new id. Every write is a temporary file and a rename.
 *
 * A notice is read by a paired phone (the read scope): a sender puts no secret and no token in one. Nothing here
 * acts on an answer; it records it. Nothing is deleted: a notice is a few kilobytes and a sender asks rarely.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { writeJsonAtomic } from './projects/layout.js'

export type NoticeQuestion = { text: string; answers: Array<{ id: string; label: string }> }
export type NoticeInput = { id: string; from: string; title: string; body: string; question?: NoticeQuestion }
/** `at` is when these words were written, `firstAt` when the notice was first said. */
export type Notice = NoticeInput & { firstAt: string; at: string }
export type NoticeClosing = { answer: string; label: string; at: string } | { withdrawn: string; at: string }
export type ListedNotice = Notice & { closed: NoticeClosing | null }
export type NoticeList = { notices: ListedNotice[]; open: number; olderClosed: number; errors: string[] }

/** The one answer to a notice that asks nothing. */
export const SEEN_ANSWER = 'seen'
export const NOTICE_TITLE_MAX = 200
export const NOTICE_BODY_MAX = 20_000
/** How many closed notices a list carries; the rest are counted. */
export const CLOSED_SHOWN = 20

/** No dot, so `<id>.closed.json` is never another notice's file, and no separator. */
const ID_RE = /^[a-z0-9][a-z0-9-]{0,79}$/
const CLOSED = '.closed.json'

export function noticesDir(home: string): string {
  return join(home, 'notices')
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max

/** What is wrong with a notice's shape, or null. The same rule for what a sender hands in and for what is read back. */
function fault(n: Partial<NoticeInput> | null | undefined): string | null {
  if (!n || typeof n !== 'object') return 'it is not a notice'
  if (typeof n.id !== 'string' || !ID_RE.test(n.id)) return 'its id must be lower-case letters, digits and dashes, 80 at most'
  if (!text(n.from, 80)) return 'it needs a sender (from), 80 characters at most'
  if (!text(n.title, NOTICE_TITLE_MAX)) return `it needs a title, ${NOTICE_TITLE_MAX} characters at most`
  if (!text(n.body, NOTICE_BODY_MAX)) return `it needs a body, ${NOTICE_BODY_MAX} characters at most`
  if (n.question !== undefined) {
    const q = n.question
    if (!q || typeof q !== 'object' || !text(q.text, 500)) return 'its question needs a text, 500 characters at most'
    const a = q.answers
    const ok = Array.isArray(a) && a.length > 0 && a.length <= 6
      && a.every(x => !!x && typeof x.id === 'string' && ID_RE.test(x.id) && text(x.label, 80)) && new Set(a.map(x => x.id)).size === a.length
    if (!ok) return 'its question needs answers, one to six, each with an id of its own and a label'
  }
  return null
}

function readNotice(home: string, id: string): Notice {
  const n = JSON.parse(readFileSync(join(noticesDir(home), `${id}.json`), 'utf8')) as Notice
  const wrong = fault(n) ?? (n.id !== id ? `it names another id, ${n.id}` : typeof n.at !== 'string' || typeof n.firstAt !== 'string' ? 'it has no time' : null)
  if (wrong) throw new Error(wrong)
  return n
}

function readClosed(home: string, id: string): ListedNotice {
  const r = JSON.parse(readFileSync(join(noticesDir(home), id + CLOSED), 'utf8')) as { notice?: Notice; closed?: NoticeClosing }
  const wrong = fault(r?.notice) ?? (typeof r?.closed?.at !== 'string' ? 'it does not say how it ended' : null)
  if (wrong) throw new Error(wrong)
  return { ...r.notice!, closed: r.closed! }
}

const isClosed = (home: string, id: string): boolean => existsSync(join(noticesDir(home), id + CLOSED))

/** The ids with a file in the folder: a name that came from a request is looked up here, never opened as given. */
function ids(home: string): string[] {
  if (!existsSync(noticesDir(home))) return []
  return readdirSync(noticesDir(home)).filter(f => f.endsWith('.json') && !f.endsWith(CLOSED)).map(f => f.slice(0, -'.json'.length))
}

/**
 * Say something to the owner. `new`, `renewed` (the id was there and open: these words replace the old ones),
 * `same` (word for word what is there: nothing is written) or `closed` (it was answered or taken back: nothing is
 * written). What cannot be kept is refused with its reason; never throws.
 */
export function postNotice(home: string, n: NoticeInput, now: () => Date = () => new Date()):
  { ok: true; state: 'new' | 'renewed' | 'same' | 'closed' } | { ok: false; why: string } {
  const wrong = fault(n)
  if (wrong) return { ok: false, why: wrong }
  try {
    if (isClosed(home, n.id)) return { ok: true, state: 'closed' }
    let before: Notice | null = null
    if (ids(home).includes(n.id)) {
      try { before = readNotice(home, n.id) } catch (e) { console.log(`[notices] ${n.id}.json cannot be used (${errorText(e)}); it is written afresh`) }
    }
    const words = (x: NoticeInput): string => JSON.stringify([x.from, x.title, x.body, x.question ?? null])
    if (before && words(before) === words(n)) return { ok: true, state: 'same' }
    const at = now().toISOString()
    mkdirSync(noticesDir(home), { recursive: true })
    const kept: Notice = {
      id: n.id, from: n.from, title: n.title, body: n.body, ...(n.question ? { question: n.question } : {}), firstAt: before?.firstAt ?? at, at,
    }
    writeJsonAtomic(join(noticesDir(home), `${n.id}.json`), kept)
    return { ok: true, state: before ? 'renewed' : 'new' }
  } catch (e) {
    return { ok: false, why: errorText(e) }
  }
}

function close(home: string, notice: Notice, closed: NoticeClosing): void {
  writeJsonAtomic(join(noticesDir(home), notice.id + CLOSED), { notice, closed })
}

/**
 * The owner's answer. `given.at` is the `at` of the words the owner was shown: an answer to words that have been
 * renewed since is refused, so a yes is never kept for a text nobody read. `status` is the HTTP one.
 */
export function answerNotice(home: string, id: string, given: { answer?: unknown; at?: unknown }, now: () => Date = () => new Date()):
  { ok: true } | { ok: false; status: 400 | 404 | 409 | 500; error: string } {
  try {
    if (!ids(home).includes(id)) return { ok: false, status: 404, error: 'there is no such notice' }
    if (isClosed(home, id)) {
      const c = readClosed(home, id).closed!
      return { ok: false, status: 409, error: 'answer' in c ? `this was answered already: ${c.label}` : `this is over: ${c.withdrawn}` }
    }
    const notice = readNotice(home, id)
    const answers = notice.question?.answers ?? [{ id: SEEN_ANSWER, label: 'Seen' }]
    const chosen = answers.find(a => a.id === given.answer)
    if (!chosen) return { ok: false, status: 400, error: `answer must be one of: ${answers.map(a => a.id).join(', ')}` }
    if (given.at !== notice.at) return { ok: false, status: 409, error: 'the notice has changed since it was shown: read it again, then answer' }
    close(home, notice, { answer: chosen.id, label: chosen.label, at: now().toISOString() })
    return { ok: true }
  } catch (e) {
    return { ok: false, status: 500, error: `the answer could not be kept: ${errorText(e)}` }
  }
}

/** The sender takes an open notice back because its matter has ended. Never over an answer. Null when done or nothing to do, else why not. */
export function withdrawNotice(home: string, id: string, why: string, now: () => Date = () => new Date()): string | null {
  try {
    if (!ids(home).includes(id) || isClosed(home, id)) return null
    close(home, readNotice(home, id), { withdrawn: why, at: now().toISOString() })
    return null
  } catch (e) {
    return errorText(e)
  }
}

/**
 * Every open notice, newest first, then the last closed ones; with `prefix`, those of one sender, by how its ids begin.
 * A file that cannot be read is named in `errors`.
 */
export function listNotices(home: string, o: { prefix?: string } = {}): NoticeList {
  const open: ListedNotice[] = []
  const closed: ListedNotice[] = []
  const errors: string[] = []
  let all: string[] = []
  try { all = ids(home) } catch (e) { errors.push(`the notices folder cannot be read: ${errorText(e)}`) }
  for (const id of all.filter(i => i.startsWith(o.prefix ?? '')).sort()) {
    const ended = isClosed(home, id)
    try {
      if (ended) closed.push(readClosed(home, id))
      else open.push({ ...readNotice(home, id), closed: null })
    } catch (e) {
      errors.push(`${id}${ended ? CLOSED : '.json'} cannot be read: ${errorText(e)}`)
    }
  }
  const newest = (a: string, b: string): number => (a < b ? 1 : a > b ? -1 : 0)
  open.sort((a, b) => newest(a.at, b.at))
  closed.sort((a, b) => newest(a.closed!.at, b.closed!.at))
  return { notices: [...open, ...closed.slice(0, CLOSED_SHOWN)], open: open.length, olderClosed: Math.max(0, closed.length - CLOSED_SHOWN), errors }
}
