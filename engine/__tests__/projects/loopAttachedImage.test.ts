// The image box, design §2 — "see in the moment": a photo attached from the
// phone is in the model's context on the very next turn, even when the look is
// still in flight when the user hits Send (final review C1: the upload must tell
// the loop about the pending picture, and the loop must wait, bounded).
import { describe, it, expect, afterEach } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createProject } from '../../projects/layout.js'
import { openBinding } from '../../projects/binding.js'
import { RETRIEVAL_TAG } from '../../projects/retrieval.js'
import { getProjectToolContext, setProjectToolContext } from '../../projects/tools.js'
import { globalContract } from '../../tools/contract.js'
import { PENDING_REASON } from '../../vision/lookRunner.js'
import type { Look } from '../../vision/lookClient.js'
import type { IngestEvent } from '../../projects/ingest.js'
import { makeLoop } from './loopScaffold.js'
import { toOpenAIMessages } from '../../ollama/format.js'

afterEach(() => { setProjectToolContext(null); globalContract.clear() })

const look: Look = { text: 'LAN1 LAN2 STATUS', state: 'LAN1 green, LAN2 dark, STATUS blinking orange', description: 'The back of a NAS with two network ports.', model: 'qwen3-vl:8b-instruct', ms: 1800 }

/** A runner whose look lands `afterMs` after `pending` is first asked for; `recent` is null until then. */
function fakeRunner(slug: string, rel: string, afterMs: number | null) {
  let done: Look | null = null
  let promise: Promise<IngestEvent> | null = null
  return {
    slug,
    start() {},
    asks: [] as string[],
    async ask(_b: Uint8Array, _m: string, q: string) { this.asks.push(q); return { ok: true as const, answer: 'A', model: 'm', ms: 1 } },
    pending(s: string, r: string) {
      if (s !== slug || r !== rel || afterMs === null) return null
      promise ??= new Promise<IngestEvent>(res => setTimeout(() => { done = look; res({ slug, filePath: `knowledge/${rel}`, kind: 'knowledge', indexed: true, chunks: 2 }) }, afterMs))
      return promise
    },
    recent(s: string, r: string) { return s === slug && r === rel ? done : null },
  }
}

const systemTexts = (msgs: any[]) => msgs.filter(m => m.role === 'system').map(m => String(m.content[0]?.text ?? ''))

describe('an attached photo reaches the next turn', () => {
  it('the loop waits on the in-flight look and puts what the box read at the top of the knowledge block; the pending record itself is not listed', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cynco-look-')); const slug = createProject(home, { name: 'NAS' }).slug
    writeFileSync(join(home, slug, 'knowledge', 'nas.jpg'), Buffer.from([0xff, 0xd8, 0xff, 1]))
    const runner = fakeRunner(slug, 'nas.jpg', 40)
    const { loop, calls } = makeLoop({ script: [[{ type: 'text', text: 'LAN2 is dark.' }]] })
    const broadcasts: any[] = []
    ;(loop as any).dashboardBroadcast = (m: any) => broadcasts.push(m)
    const b = await openBinding({ home, slug, embed: null, embedModel: 'none', contextLength: 32768, looks: runner as any })
    if (!b.ok) throw new Error(b.reason)
    await loop.startProjectSession(b.binding, b.messages)
    // the LookAt tool reaches the same runner (F191)
    const ask = getProjectToolContext()?.ask
    expect(typeof ask).toBe('function')
    await ask!(new Uint8Array([1]), 'image/png', 'what is lit?')
    expect(runner.asks).toEqual(['what is lit?'])
    // What the upload route emits the moment the bytes are written (before the look):
    loop.noteProjectIngest({ slug, filePath: 'knowledge/nas.jpg', kind: 'knowledge', indexed: false, reason: PENDING_REASON })
    await loop.handleUserMessage('which port is dead?')
    const sys = systemTexts(calls[0].messages as any[]).filter(t => t.startsWith(RETRIEVAL_TAG))
    const block = sys.find(t => t.includes('[Attached image] knowledge/nas.jpg'))
    expect(block, sys.join('\n---\n')).toBeDefined()
    expect(block).toContain('text: LAN1 LAN2 STATUS')
    expect(block).toContain('state: LAN1 green')
    expect(sys.join('\n')).not.toContain(PENDING_REASON)
    expect(broadcasts.some(m => m.type === 'governance.alert' && m.source === 'vision' && /looked at nas\.jpg/.test(m.message))).toBe(true)
  })

  it('a look that never comes back: the model is told it cannot see the picture and must say so; the chat is told too', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cynco-look-')); const slug = createProject(home, { name: 'NAS' }).slug
    writeFileSync(join(home, slug, 'knowledge', 'dark.jpg'), Buffer.from([0xff, 0xd8, 0xff, 2]))
    const runner = fakeRunner(slug, 'dark.jpg', null)
    const { loop, calls } = makeLoop({ script: [[{ type: 'text', text: 'I cannot see it.' }]] })
    const broadcasts: any[] = []
    ;(loop as any).dashboardBroadcast = (m: any) => broadcasts.push(m)
    const b = await openBinding({ home, slug, embed: null, embedModel: 'none', contextLength: 32768, looks: runner as any })
    if (!b.ok) throw new Error(b.reason)
    await loop.startProjectSession(b.binding, b.messages)
    loop.noteProjectIngest({ slug, filePath: 'knowledge/dark.jpg', kind: 'knowledge', indexed: false, reason: PENDING_REASON })
    await loop.handleUserMessage('what is this?')
    const sys = systemTexts(calls[0].messages as any[]).join('\n')
    // F190: silence here sent the model on a 20-iteration ImageView/Bash spree to see the file itself
    expect(sys).toContain('[Attached image] knowledge/dark.jpg')
    expect(sys).toContain('could not look at it')
    expect(sys).not.toContain('text:')
    expect(broadcasts.some(m => m.source === 'vision' && /did not answer/.test(m.message))).toBe(true)
  })
})

describe('a chat model served with its vision file is shown the picture itself', () => {
  const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  async function chat(files: Record<string, Buffer>, sees: boolean, boxSilent = sees) {
    const home = mkdtempSync(join(tmpdir(), 'cynco-sees-')); const slug = createProject(home, { name: 'NAS' }).slug
    for (const [n, b] of Object.entries(files)) writeFileSync(join(home, slug, 'knowledge', n), b)
    const { loop, calls } = makeLoop({ script: [[{ type: 'text', text: 'A dot.' }]] })
    if (sees) (loop as any).provider.seesPictures = () => true
    const said: string[] = []
    ;(loop as any).dashboardBroadcast = (m: any) => { if (m.source === 'vision') said.push(m.message) }
    // The image box never answers: a model that sees must not wait for it.
    const runner = { ...fakeRunner(slug, '', null), pending: () => new Promise<IngestEvent>(() => {}) }
    const b = await openBinding({ home, slug, embed: null, embedModel: 'none', contextLength: 32768, looks: (boxSilent ? runner : fakeRunner(slug, '', null)) as any })
    if (!b.ok) throw new Error(b.reason)
    await loop.startProjectSession(b.binding, b.messages)
    for (const n of Object.keys(files)) loop.noteProjectIngest({ slug, filePath: `knowledge/${n}`, kind: 'knowledge', indexed: false, reason: PENDING_REASON })
    await loop.handleUserMessage('what is this?')
    const sent = calls[0].messages as any[]
    return { loop, said, sys: systemTexts(sent).join('\n'), pictures: sent.flatMap(m => m.content).filter((b: any) => b.type === 'image'), user: sent.filter(m => m.role === 'user' && m.content.some((b: any) => b.type === 'image')) }
  }
  it('on the owner\'s own message, without waiting for the image box, and the model is told it can see it', async () => {
    const r = await chat({ 'dot.png': PNG_1X1 }, true)
    expect(r.pictures).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_1X1.toString('base64') } }])
    expect(r.user[0].content[0].text).toContain('what is this?')
    expect(r.sys).toContain('[Attached image] knowledge/dot.png')
    expect(r.sys).toContain('you can see it')
    expect(r.sys).not.toContain('You cannot see pictures')
    expect(r.said.join()).toMatch(/dot\.png is shown to test-model itself \(1x1\)/)
    // No base64 in the journal on disk, and the picture counts as its tokens in the context figure.
    expect(JSON.stringify((r.loop as any).journal.loadMessages())).not.toContain(PNG_1X1.toString('base64'))
    expect((r.loop as any).estimateMessageTokens()).toBeLessThan(4096 + 2000)
  })
  it('a model with no vision file is sent no picture: the image box\'s path, as before', async () => {
    const r = await chat({ 'dot.png': PNG_1X1 }, false)
    expect(r.pictures).toEqual([])
    expect(r.sys).toContain('You cannot see pictures')
  })
  it('at most four on one message: for a fifth the model is told LookAt shows it; a file that cannot be sent goes by the image box, and neither is told it cannot see pictures', async () => {
    const files = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map(n => [`${n}.png`, PNG_1X1]))
    const five = await chat(files, true, false)
    expect(five.pictures).toHaveLength(4)
    expect(five.said.join('\n')).toMatch(/e\.png is not on this message \(more than 4 pictures at once\)/)
    expect(five.sys).toContain('[Attached image] knowledge/e.png — not attached to the owner\'s message (too many pictures at once). Call LookAt with file "knowledge/e.png"')
    expect(five.sys).not.toContain('You cannot see pictures')
    const broken = await chat({ 'x.png': Buffer.from([1, 2, 3]) }, true, false)
    expect(broken.pictures).toEqual([])
    expect(broken.said.join()).toMatch(/the image box did not answer for x\.png/)
    expect(broken.sys).toContain('this picture could not be shown to you (its size could not be read: not a whole PNG or JPEG), and the image box could not look at it either')
    expect(broken.sys).not.toContain('You cannot see pictures')
  })
})

describe('a picture the chat made is shown to the model when it looks (F334)', () => {
  const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  async function chat(sees: boolean) {
    const home = mkdtempSync(join(tmpdir(), 'cynco-lookat-')); const slug = createProject(home, { name: 'Beach' }).slug
    mkdirSync(join(home, slug, 'tools', 'render'), { recursive: true })
    writeFileSync(join(home, slug, 'tools', 'render', 'frame-0720.png'), DOT)
    const { loop, calls } = makeLoop({ script: [
      [{ type: 'text', text: 'Rendered. Looking at it.' }, { type: 'tool_use', name: 'LookAt', input: { file: 'tools/render/frame-0720.png', question: 'is she in frame?' } }],
      [{ type: 'text', text: 'She is in frame.' }],
    ] })
    if (sees) (loop as any).provider.seesPictures = () => true
    // No image box at all: the second PC is asleep, which is what hid the tool from the chat before.
    const b = await openBinding({ home, slug, embed: null, embedModel: 'none', contextLength: 32768 })
    if (!b.ok) throw new Error(b.reason)
    await loop.startProjectSession(b.binding, b.messages)
    await loop.handleUserMessage('render the beach scene and check it')
    const sent = calls[1].messages as any[]
    const results = sent.find(m => m.role === 'user' && m.content.some((x: any) => x.type === 'tool_result'))
    return { loop, home, slug, sent, results }
  }
  it('the picture rides right after its own tool result, in memory only, and reaches the model server inside that tool\'s answer', async () => {
    const r = await chat(true)
    expect(r.results.content.map((x: any) => x.type)).toEqual(['tool_result', 'image'])
    expect(r.results.content[0].is_error).toBe(false)
    expect(r.results.content[0].content[0].text).toContain('tools/render/frame-0720.png (1x1) is shown to you with this answer. Look at it yourself and answer your question: is she in frame?')
    expect(r.results.content[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: DOT.toString('base64') } })
    const tool = (toOpenAIMessages(r.sent, { sendPictures: true }) as any[]).find(m => m.role === 'tool')
    expect(tool.content.map((p: any) => p.type)).toEqual(['text', 'image_url'])
    expect(tool.content[1].image_url.url).toBe('data:image/png;base64,' + DOT.toString('base64'))
    // The journal and the chat's transcript hold the words and no base64.
    const base64 = DOT.toString('base64')
    expect(JSON.stringify((r.loop as any).journal.loadMessages())).not.toContain(base64)
    const chatFile = (r.loop as any).project.chatFile as string
    const transcript = readFileSync(join(r.home, r.slug, 'chats', chatFile), 'utf8')
    expect(transcript).toContain('is shown to you with this answer')
    expect(transcript).not.toContain(base64)
    // And it counts as a picture's tokens in the context figure, never as megabytes of text.
    const estimate = (r.loop as any).estimateMessageTokens() as number
    expect(estimate).toBeGreaterThan(4096); expect(estimate).toBeLessThan(4096 + 3000)
  })
  it('a model with no vision file and no image box is told so, and is handed no picture', async () => {
    const r = await chat(false)
    expect(r.results.content.map((x: any) => x.type)).toEqual(['tool_result'])
    expect(r.results.content[0].is_error).toBe(true)
    expect(r.results.content[0].content[0].text).toContain('LookAt: no image box is configured')
  })
})
