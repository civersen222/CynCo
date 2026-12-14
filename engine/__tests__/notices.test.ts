// The system notices (engine/notices.ts): what CynCo itself tells the owner, kept on disk under the CynCo home.
// Two files a notice, each with one writer: the sender's words, and how it was closed (the owner's answer, or the
// sender taking it back). Every case here works on real files in a scratch home.
import { afterAll, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CLOSED_SHOWN, NOTICE_BODY_MAX, SEEN_ANSWER, answerNotice, listNotices, noticesDir, postNotice, withdrawNotice, type NoticeInput,
} from '../notices.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
function home(): string {
  const d = mkdtempSync(join(tmpdir(), 'cynco-notices-'))
  dirs.push(d)
  return d
}
const at = (iso: string) => () => new Date(iso)
const ASK: NoticeInput = {
  id: 'llama-build-20261214', from: 'build check', title: 'A newer llama.cpp is out', body: 'What would change.\n- one (#1)',
  question: { text: 'Update?', answers: [{ id: 'update', label: 'Yes, update' }, { id: 'not-now', label: 'Not now' }] },
}

describe('postNotice', () => {
  it('keeps a notice on disk, and reading it back needs nothing but the folder', () => {
    const h = home()
    expect(postNotice(h, ASK, at('2026-12-14T16:00:00.000Z'))).toEqual({ ok: true, state: 'new' })
    expect(readdirSync(noticesDir(h))).toEqual(['llama-build-20261214.json'])
    const { notices, open, errors } = listNotices(h)
    expect(errors).toEqual([])
    expect(open).toBe(1)
    expect(notices).toEqual([{ ...ASK, firstAt: '2026-12-14T16:00:00.000Z', at: '2026-12-14T16:00:00.000Z', closed: null }])
  })

  it('the same id again is the same notice: its words are renewed, and the time it was first said is kept', () => {
    const h = home()
    postNotice(h, ASK, at('2026-12-14T16:00:00.000Z'))
    expect(postNotice(h, { ...ASK, body: 'newer words' }, at('2026-12-15T16:00:00.000Z'))).toEqual({ ok: true, state: 'renewed' })
    const { notices } = listNotices(h)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ body: 'newer words', firstAt: '2026-12-14T16:00:00.000Z', at: '2026-12-15T16:00:00.000Z' })
  })

  it('the same words again change nothing, its time included', () => {
    const h = home()
    postNotice(h, ASK, at('2026-12-14T16:00:00.000Z'))
    expect(postNotice(h, ASK, at('2026-12-15T16:00:00.000Z'))).toEqual({ ok: true, state: 'same' })
    expect(listNotices(h).notices[0]!.at).toBe('2026-12-14T16:00:00.000Z')
  })

  it('a notice that was answered is not opened again by its sender', () => {
    const h = home()
    postNotice(h, ASK, at('2026-12-14T16:00:00.000Z'))
    answerNotice(h, ASK.id, { answer: 'not-now', at: '2026-12-14T16:00:00.000Z' }, at('2026-12-14T17:00:00.000Z'))
    expect(postNotice(h, { ...ASK, body: 'newer words' }, at('2026-12-15T16:00:00.000Z'))).toEqual({ ok: true, state: 'closed' })
    const { notices, open } = listNotices(h)
    expect(open).toBe(0)
    expect(notices[0]).toMatchObject({ body: ASK.body, closed: { answer: 'not-now' } })
  })

  it('refuses what it could not keep or show whole, and writes nothing', () => {
    const h = home()
    const no = (over: Partial<NoticeInput>) => postNotice(h, { ...ASK, ...over })
    expect(no({ id: '../x' })).toMatchObject({ ok: false })
    expect(no({ id: 'a.closed' })).toMatchObject({ ok: false })
    expect(no({ title: ' ' })).toMatchObject({ ok: false, why: expect.stringContaining('title') })
    expect(no({ body: 'x'.repeat(NOTICE_BODY_MAX + 1) })).toMatchObject({ ok: false, why: expect.stringContaining('body') })
    expect(no({ question: { text: 'Update?', answers: [] } })).toMatchObject({ ok: false, why: expect.stringContaining('answers') })
    expect(no({ question: { text: 'Update?', answers: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] } })).toMatchObject({ ok: false, why: expect.stringContaining('answers') })
    expect(existsSync(noticesDir(h))).toBe(false)
  })

  it('a folder that cannot be written is a reason, not a throw', () => {
    const h = home()
    writeFileSync(join(h, 'notices'), 'a file where the folder goes')
    expect(postNotice(h, ASK)).toMatchObject({ ok: false, why: expect.any(String) })
  })
})

describe('answerNotice', () => {
  it('keeps the answer, its words and its time, beside the notice as it was answered', () => {
    const h = home()
    postNotice(h, ASK, at('2026-12-14T16:00:00.000Z'))
    const r = answerNotice(h, ASK.id, { answer: 'update', at: '2026-12-14T16:00:00.000Z' }, at('2026-12-14T17:00:00.000Z'))
    expect(r).toEqual({ ok: true })
    expect(listNotices(h).notices[0]).toEqual({
      ...ASK, firstAt: '2026-12-14T16:00:00.000Z', at: '2026-12-14T16:00:00.000Z',
      closed: { answer: 'update', label: 'Yes, update', at: '2026-12-14T17:00:00.000Z' },
    })
  })

  it('the words kept with an answer are the ones answered, whatever the sender writes into its own file after', () => {
    const h = home()
    postNotice(h, ASK, at('2026-12-14T16:00:00.000Z'))
    answerNotice(h, ASK.id, { answer: 'update', at: '2026-12-14T16:00:00.000Z' })
    // A sender that looked before the answer and wrote after it: the race two processes can run.
    writeFileSync(join(noticesDir(h), `${ASK.id}.json`), JSON.stringify({ ...ASK, body: 'later words', firstAt: 'x', at: 'y' }))
    expect(listNotices(h).notices[0]).toMatchObject({ body: ASK.body, closed: { answer: 'update' } })
  })

  it('a notice with no question takes one answer: that it was seen', () => {
    const h = home()
    postNotice(h, { id: 'plain', from: 'daemon', title: 'Said', body: 'Something.' }, at('2026-12-14T16:00:00.000Z'))
    expect(answerNotice(h, 'plain', { answer: 'update', at: '2026-12-14T16:00:00.000Z' })).toMatchObject({ ok: false, status: 400 })
    expect(answerNotice(h, 'plain', { answer: SEEN_ANSWER, at: '2026-12-14T16:00:00.000Z' })).toEqual({ ok: true })
    expect(listNotices(h).notices[0]!.closed).toMatchObject({ answer: SEEN_ANSWER, label: 'Seen' })
  })

  it('refuses an answer the question does not offer (400), an unknown notice (404) and a second answer (409)', () => {
    const h = home()
    postNotice(h, ASK, at('2026-12-14T16:00:00.000Z'))
    const seen = '2026-12-14T16:00:00.000Z'
    expect(answerNotice(h, ASK.id, { answer: 'maybe', at: seen })).toMatchObject({ ok: false, status: 400 })
    expect(answerNotice(h, ASK.id, { answer: 7, at: seen })).toMatchObject({ ok: false, status: 400 })
    expect(answerNotice(h, 'not-there', { answer: 'update', at: seen })).toMatchObject({ ok: false, status: 404 })
    expect(answerNotice(h, '../llama-build-20261214', { answer: 'update', at: seen })).toMatchObject({ ok: false, status: 404 })
    expect(answerNotice(h, ASK.id, { answer: 'update', at: seen })).toEqual({ ok: true })
    expect(answerNotice(h, ASK.id, { answer: 'not-now', at: seen })).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('Yes, update') })
    expect(listNotices(h).notices[0]!.closed).toMatchObject({ answer: 'update' })
  })

  it('refuses an answer to words that have changed since the page read them (409), and keeps the notice open', () => {
    const h = home()
    postNotice(h, ASK, at('2026-12-14T16:00:00.000Z'))
    postNotice(h, { ...ASK, title: 'A still newer llama.cpp is out' }, at('2026-12-15T16:00:00.000Z'))
    expect(answerNotice(h, ASK.id, { answer: 'update', at: '2026-12-14T16:00:00.000Z' })).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('changed') })
    expect(listNotices(h).open).toBe(1)
  })
})

describe('withdrawNotice', () => {
  it('the sender takes back an open question whose matter has ended; the notice says so', () => {
    const h = home()
    postNotice(h, ASK)
    withdrawNotice(h, ASK.id, 'b13267 serves now.', at('2026-12-16T16:00:00.000Z'))
    const l = listNotices(h)
    expect(l.open).toBe(0)
    expect(l.notices[0]!.closed).toEqual({ withdrawn: 'b13267 serves now.', at: '2026-12-16T16:00:00.000Z' })
    expect(answerNotice(h, ASK.id, { answer: 'update', at: l.notices[0]!.at })).toMatchObject({ ok: false, status: 409 })
  })

  it('never over an answer, and a notice that is not there is nothing to take back', () => {
    const h = home()
    postNotice(h, ASK, at('2026-12-14T16:00:00.000Z'))
    answerNotice(h, ASK.id, { answer: 'not-now', at: '2026-12-14T16:00:00.000Z' })
    withdrawNotice(h, ASK.id, 'over')
    expect(listNotices(h).notices[0]!.closed).toMatchObject({ answer: 'not-now' })
    expect(() => withdrawNotice(h, 'not-there', 'over')).not.toThrow()
  })
})

describe('listNotices', () => {
  it('no folder is no notices', () => {
    expect(listNotices(home())).toEqual({ notices: [], open: 0, olderClosed: 0, errors: [] })
  })

  it('the open ones first, newest first; then the closed ones, the last closed first', () => {
    const h = home()
    const put = (id: string, day: string) => postNotice(h, { ...ASK, id }, at(`2026-12-${day}T00:00:00.000Z`))
    put('a', '01'); put('b', '02'); put('c', '03'); put('d', '04')
    answerNotice(h, 'd', { answer: 'update', at: '2026-12-04T00:00:00.000Z' }, at('2026-12-05T00:00:00.000Z'))
    answerNotice(h, 'a', { answer: 'update', at: '2026-12-01T00:00:00.000Z' }, at('2026-12-06T00:00:00.000Z'))
    expect(listNotices(h).notices.map(n => n.id)).toEqual(['c', 'b', 'a', 'd'])
  })

  it('shows the last closed ones and says how many are older', () => {
    const h = home()
    const n = CLOSED_SHOWN + 3
    for (let i = 0; i < n; i++) {
      const t = new Date(Date.UTC(2026, 0, 1, i)).toISOString()
      postNotice(h, { ...ASK, id: `n${i}` }, at(t))
      answerNotice(h, `n${i}`, { answer: 'update', at: t }, at(t))
    }
    const l = listNotices(h)
    expect(l.notices).toHaveLength(CLOSED_SHOWN)
    expect(l.olderClosed).toBe(3)
    expect(l.notices[0]!.id).toBe(`n${n - 1}`)
  })

  it('a file that cannot be read is named, and the others are still shown', () => {
    const h = home()
    postNotice(h, ASK)
    mkdirSync(noticesDir(h), { recursive: true })
    writeFileSync(join(noticesDir(h), 'broken.json'), '{ not json')
    writeFileSync(join(noticesDir(h), 'wrong.json'), JSON.stringify({ id: 'wrong', title: 5 }))
    writeFileSync(join(noticesDir(h), 'half.json.tmp-1-abc'), 'a writer that died')
    const l = listNotices(h)
    expect(l.notices.map(x => x.id)).toEqual([ASK.id])
    expect(l.errors).toHaveLength(2)
    expect(l.errors.join('\n')).toMatch(/broken\.json[\s\S]*wrong\.json/)
  })

  it('a closing record that cannot be read leaves its notice out of the open ones and is named: an answer is never asked for twice by a bad file', () => {
    const h = home()
    postNotice(h, ASK)
    writeFileSync(join(noticesDir(h), `${ASK.id}.closed.json`), '{ not json')
    const l = listNotices(h)
    expect(l.open).toBe(0)
    expect(l.notices).toEqual([])
    expect(l.errors.join('\n')).toContain(`${ASK.id}.closed.json`)
  })

  it('no temporary file is left behind by a write', () => {
    const h = home()
    postNotice(h, ASK, at('2026-12-14T16:00:00.000Z'))
    answerNotice(h, ASK.id, { answer: 'update', at: '2026-12-14T16:00:00.000Z' })
    expect(readdirSync(noticesDir(h)).sort()).toEqual([`${ASK.id}.closed.json`, `${ASK.id}.json`])
    expect(JSON.parse(readFileSync(join(noticesDir(h), `${ASK.id}.closed.json`), 'utf8'))).toMatchObject({ notice: { id: ASK.id }, closed: { answer: 'update' } })
  })
})
