/**
 * The Brain tab's session transcript shows the journal's messages (F339).
 *
 * The journal wraps each message (`{ type, timestamp, data }`, engine/session/jsonlStore.ts) and the
 * page read `role` on the wrapper, so it said "No messages found" for every session there was. The
 * page's own function, lifted by text, over journals the real store wrote and the real route served.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { DashboardServer } from '../../dashboard/server.js'
import { JSONLStore } from '../../session/jsonlStore.js'
import { loadOrCreateTokens } from '../../security/localToken.js'
import { dashboardPage } from '../helpers/dashboardPage.js'

const html = dashboardPage()
function extractFunction(src: string, name: string): string {
  const startAt = src.indexOf('function ' + name + '(')
  if (startAt < 0) throw new Error('function ' + name + ' not found in the dashboard page')
  let depth = 0
  for (let i = src.indexOf('{', startAt); i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(startAt, i + 1) }
  }
  throw new Error('unbalanced braces for ' + name)
}
const transcriptRows = (entries: unknown[]): { who: string; text: string }[] =>
  (new Function(`${extractFunction(html, 'transcriptRows')}\nreturn transcriptRows;`)() as (e: unknown[]) => { who: string; text: string }[])(entries)

const text = (t: string) => [{ type: 'text', text: t }]

describe('transcriptRows: what a person reads of a session journal', () => {
  it('each message under who said it, a tool call by its name, a tool\'s answer as the tool\'s', () => {
    expect(transcriptRows([
      { type: 'message', timestamp: 1, data: { role: 'user', content: text('fix the build') } },
      { type: 'message', timestamp: 2, data: { role: 'assistant', content: [...text('Looking.'), { type: 'tool_use', id: 'a', name: 'Read', input: {} }] } },
      { type: 'message', timestamp: 3, data: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: text('export const a = 1') }] } },
      { type: 'governance', timestamp: 4, data: {} },
      { type: 'session_end', timestamp: 5, data: {} },
    ])).toEqual([
      { who: 'user', text: 'fix the build' },
      { who: 'assistant', text: 'Looking. [calls Read]' },
      { who: 'tool', text: 'export const a = 1' },
    ])
  })

  it('a compaction is said where it happened, with its summary', () => {
    expect(transcriptRows([{ type: 'compaction', timestamp: 1, data: { summary: 'two files fixed', kept: [{ role: 'user', content: text('kept') }] } }]))
      .toEqual([{ who: 'summary', text: 'Everything before this was summarized: two files fixed' }])
  })

  it('a record that is not one, and a message with nothing to read, give no row; a long text is cut', () => {
    expect(transcriptRows([null, 3, {}, { type: 'message', data: null }, { type: 'message', data: { role: 'user', content: [] } }])).toEqual([])
    expect(transcriptRows([{ type: 'message', data: { role: 'user', content: text('x'.repeat(900)) } }])[0].text).toHaveLength(301)
  })
})

describe('the route and the page together', () => {
  const tokenDir = mkdtempSync(join(tmpdir(), 'cynco-transcript-tokens-'))
  const tokens = loadOrCreateTokens(tokenDir)
  const id = `transcript-${process.pid}-${Date.now()}`
  let server: DashboardServer
  beforeAll(async () => {
    const s = new JSONLStore(id)
    // Four hundred calls: each is two messages and, since F336, four receipts beside them.
    for (let i = 0; i < 400; i++) {
      s.appendMessage({ role: 'assistant', content: [{ type: 'tool_use', id: `c${i}`, name: 'Read', input: {} }] })
      s.appendToolReceipt({ event: 'listed', ids: [`c${i}`] })
      s.appendToolReceipt({ event: 'started', id: `c${i}` })
      s.appendToolReceipt({ event: 'result', id: `c${i}`, result: { type: 'tool_result', tool_use_id: `c${i}`, content: text(`answer ${i}`) } })
      s.appendMessage({ role: 'user', content: [{ type: 'tool_result', tool_use_id: `c${i}`, content: text(`answer ${i}`) }] })
    }
    server = new DashboardServer({ port: 0, deps: { sessionsDir: dirname(s.path) }, tokens })
    while (!server.getPort()) await new Promise(r => setTimeout(r, 5))
  })
  afterAll(() => { server?.stop(); rmSync(tokenDir, { recursive: true, force: true }) })

  it('the last five hundred messages are served, not the last five hundred records: a receipt repeats what a message says', async () => {
    const res = await fetch(`http://127.0.0.1:${server.getPort()}/api/sessions/${id}/transcript`, { headers: { Authorization: `Bearer ${tokens.tokenFor('management')}` } })
    expect(res.status).toBe(200)
    const rows = transcriptRows(await res.json() as unknown[])
    expect(rows).toHaveLength(500)
    expect(rows[499]).toEqual({ who: 'tool', text: 'answer 399' })
    expect(rows[0]).toEqual({ who: 'assistant', text: '[calls Read]' })
  })
})
