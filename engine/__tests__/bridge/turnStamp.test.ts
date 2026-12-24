/**
 * The turn stamp (2026-12-10): which of the owner's messages a turn answers, and of which engine boot. An Apply
 * from the 3D view is checked by MakeModel in the turn it started and, when that turn built nothing, the owner's
 * next one (`engine/print3d/editRecord.ts`, `openApply`); the stamp is how a build knows which turn it is in.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeLoop } from '../projects/loopScaffold.js'
import { createProject } from '../../projects/layout.js'
import { openBinding } from '../../projects/binding.js'
import { getProjectToolContext } from '../../projects/tools.js'
import { newChatFile } from '../../projects/chat.js'

const homes: string[] = []
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }) })

// Every test of this block runs whole turns of the real loop, so the block states its own time. On the Linux
// runner of pull request 331 (2026-12-24, 00:25 UTC), while the suite's container test was building its image on the
// same processors, the first test here took 9.4 s where it takes a quarter of a second: the default 5 s was not its to keep.
describe('ConversationLoop.turnStamp', { timeout: 30_000 }, () => {
  it('has a boot of 8 hex, rises by one with each message the owner sends, and differs between loops', async () => {
    const { loop } = makeLoop({ script: [] })
    const first = loop.turnStamp()
    expect(first.boot).toMatch(/^[0-9a-f]{8}$/)
    await loop.handleUserMessage('one')
    await loop.handleUserMessage('two')
    expect(loop.turnStamp()).toEqual({ boot: first.boot, serial: first.serial + 2 })
    expect(makeLoop({ script: [] }).loop.turnStamp().boot).not.toBe(first.boot)
  })

  it('a message refused because a turn runs does not count', async () => {
    let release!: () => void
    let reached!: () => void
    const at = new Promise<void>(r => { reached = r })
    const { loop } = makeLoop({ script: [[{ type: 'text', text: ['a', 'b'] }]], hold: { call: 0, reached: () => reached(), release: new Promise<void>(r => { release = r }) } })
    const running = loop.handleUserMessage('one')
    await at
    const during = loop.turnStamp().serial
    await loop.handleUserMessage('refused')
    expect(loop.turnStamp().serial).toBe(during)
    release()
    await running
  })

  it('reaches MakeModel through the project tool context', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cynco-stamp-'))
    homes.push(home)
    const slug = createProject(home, { name: 'Stamp' }).slug
    const { loop } = makeLoop({ script: [] })
    const b = await openBinding({ home, slug, embed: null, embedModel: 'none', contextLength: 32768 })
    if (!b.ok) throw new Error(b.reason)
    await loop.startProjectSession(b.binding, b.messages)
    expect(getProjectToolContext()!.turn!()).toEqual(loop.turnStamp())
    await loop.startProjectSession(null)
  })
})

// Whole turns of the real loop here too: the same stated time.
describe('ConversationLoop.startOwnerEdit (the 3D view\'s Apply)', { timeout: 30_000 }, () => {
  it('starts the turn only in the chat the loop holds and only when nothing runs, and answers its stamp', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cynco-owner-edit-'))
    homes.push(home)
    const slug = createProject(home, { name: 'Edit' }).slug
    const { file } = newChatFile(join(home, slug), 'make a box')
    const { loop, calls } = makeLoop({ script: [] })
    expect(loop.startOwnerEdit(file, 'x')).toBeNull()
    const b = await openBinding({ home, slug, chat: file, embed: null, embedModel: 'none', contextLength: 32768 })
    if (!b.ok) throw new Error(b.reason)
    await loop.startProjectSession(b.binding, b.messages)
    expect(loop.startOwnerEdit('another.jsonl', 'x')).toBeNull()
    const before = loop.turnStamp().serial
    const stamp = loop.startOwnerEdit(file, '▶ Apply 1 change from the 3D view\n[3D-view edits e7c1a2b3] move it')
    expect(stamp).toEqual({ boot: loop.turnStamp().boot, serial: before + 1 })
    // A second one while that turn runs starts nothing.
    expect(loop.startOwnerEdit(file, 'again')).toBeNull()
    while (loop.isProcessing) await new Promise(r => setTimeout(r, 10))
    expect(JSON.stringify(calls[0].messages)).toContain('[3D-view edits e7c1a2b3] move it')
    await loop.startProjectSession(null)
  })
})
