// The review of a picture batch (the owner's answer of 2026-12-18): when a batch ends, the chat that asked for it
// starts a turn of its own to review it. The real ConversationLoop against a scripted provider: started when the chat
// is idle, queued behind a running turn and delivered when it ends, never started in another chat, and never twice.
import { describe, it, expect, afterEach } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createProject } from '../../projects/layout.js'
import { openBinding } from '../../projects/binding.js'
import { setProjectToolContext } from '../../projects/tools.js'
import { globalContract } from '../../tools/contract.js'
import { batchReviewText } from '../../bridge/conversationLoop.js'
import { makeLoop } from './loopScaffold.js'
import { until } from '../imagegen/mockComfy.js'

afterEach(() => { setProjectToolContext(null); globalContract.clear() })

const userTexts = (msgs: any[]) => msgs.filter(m => m.role === 'user').map(m => m.content.filter((b: any) => b.type === 'text').map((b: any) => b.text).join(''))

async function boundLoop(script: Parameters<typeof makeLoop>[0]['script'], hold?: Parameters<typeof makeLoop>[0]['hold']) {
  const home = mkdtempSync(join(tmpdir(), 'cynco-review-')); const slug = createProject(home, { name: 'Beach' }).slug
  const { loop, calls } = makeLoop({ script, ...(hold ? { hold } : {}) })
  const said: string[] = []
  ;(loop as any).dashboardBroadcast = (m: any) => { if (m.source === 'vision') said.push(m.message) }
  const b = await openBinding({ home, slug, embed: null, embedModel: 'none', contextLength: 32768 })
  if (!b.ok) throw new Error(b.reason)
  await loop.startProjectSession(b.binding, b.messages)
  return { loop, calls, said, slug }
}
const end = (slug: string, chatFile: string, over: Record<string, unknown> = {}) => ({ slug, chatFile, id: 'b-0123456789ab', name: 'Beach frames', status: 'ended' as const, review: true, text: 'Batch b-0123456789ab "Beach frames": 4 pictures — 4 done, 0 painting, 0 waiting, 0 failed. Status: ended.', ...over })

describe('a batch review', () => {
  it('starts at once in the idle chat that asked, with what ended and how far the review goes', async () => {
    const { loop, calls, said, slug } = await boundLoop([[{ type: 'text', text: 'first' }], [{ type: 'text', text: 'Pictures 1 and 3 are good.' }]])
    await loop.handleUserMessage('make four beach frames')
    const chat = (loop as any).project.chatFile as string
    expect(loop.startBatchReview(end(slug, chat))).toBe('started')
    await until(() => calls.length === 2, 'the review turn')
    await until(() => !(loop as any).processing && !(loop as any).currentTurn, 'the review to end')
    const asked = userTexts(calls[1].messages as any[]).pop()!
    expect(asked).toBe(batchReviewText(end(slug, chat)))
    expect(asked).toMatch(/^\[Batch review\] Batch b-0123456789ab "Beach frames" has ended\./)
    expect(asked).toMatch(/MakePictures "look"/)
    expect(asked).toMatch(/start ONE redo batch .* Do not start a second redo and do not review a redo\./)
    expect(said).toEqual(['batch b-0123456789ab "Beach frames" ended: 4 pictures — 4 done, 0 painting, 0 waiting, 0 failed. Status: ended.', 'reviewing batch b-0123456789ab now'])
  })

  it('behind a running turn, it waits and is delivered when that turn ends', async () => {
    let reached!: () => void
    const atHold = new Promise<void>(r => { reached = r })
    let release!: () => void
    const released = new Promise<void>(r => { release = r })
    const { loop, calls, slug } = await boundLoop([[{ type: 'text', text: 'first' }], [{ type: 'text', text: ['still ', 'working'] }], [{ type: 'text', text: 'reviewed' }]], { call: 1, reached, release: released })
    await loop.handleUserMessage('hello')
    const chat = (loop as any).project.chatFile as string
    const running = loop.handleUserMessage('another message')
    await atHold
    expect(loop.startBatchReview(end(slug, chat))).toBe('queued')
    expect(calls).toHaveLength(2)
    release()
    await running
    await until(() => calls.length === 3, 'the queued review turn')
    expect(userTexts(calls[2].messages as any[]).pop()).toMatch(/^\[Batch review\]/)
  })

  it('in another chat, it is not started, and the line says how to ask for it', async () => {
    const { loop, calls, said, slug } = await boundLoop([[{ type: 'text', text: 'first' }]])
    await loop.handleUserMessage('hello')
    expect(loop.startBatchReview(end(slug, 'another-chat.jsonl'))).toBe('not-open')
    expect(said.pop()).toBe('batch b-0123456789ab is not reviewed: its chat is not the one open. Open it and say "review batch b-0123456789ab"')
    await new Promise(r => setTimeout(r, 20))
    expect(calls).toHaveLength(1)
  })

  it('a batch that asked for no review (a redo) is only told in the chat line', async () => {
    const { loop, calls, said, slug } = await boundLoop([[{ type: 'text', text: 'first' }]])
    await loop.handleUserMessage('hello')
    const chat = (loop as any).project.chatFile as string
    expect(loop.startBatchReview(end(slug, chat, { review: false }))).toBe('no-review')
    expect(said).toHaveLength(1)
    await new Promise(r => setTimeout(r, 20))
    expect(calls).toHaveLength(1)
  })

  it('a stopped batch asks the review to say why', () => {
    expect(batchReviewText({ id: 'b-0123456789ab', name: 'x', status: 'stopped', text: 'stopped' })).toMatch(/The batch stopped early: say why/)
  })
})
