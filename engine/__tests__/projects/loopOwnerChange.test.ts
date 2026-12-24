// F258: the owner removes a part of a model by clicking it in the 3D view (engine/print3d/partsApi.ts). The design
// on disk changes outside the chat, so the model's own copy of that file is stale: the loop tells it at the top of
// the next turn, once, and only the chat of that project.
import { describe, it, expect, afterEach } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createProject } from '../../projects/layout.js'
import { openBinding } from '../../projects/binding.js'
import { IngestNotes, RETRIEVAL_TAG, formatNotes } from '../../projects/retrieval.js'
import { setProjectToolContext } from '../../projects/tools.js'
import { globalContract } from '../../tools/contract.js'
import { makeLoop } from './loopScaffold.js'

afterEach(() => { setProjectToolContext(null); globalContract.clear() })

const CHANGE = 'removed a part in the 3D view: line 59 of models/robot.scad, in faceted_box(): translate([-c, -c, 0]) rotate([0, 0, 45]) cube([2 * c, 2 * c, h]); is now switched off with a * in front of it. models/robot.scad on disk has changed and the model was built again: Read the file before you edit it, and do not undo this.'
const systemTexts = (msgs: any[]) => msgs.filter(m => m.role === 'system').map(m => String(m.content[0]?.text ?? ''))

describe('IngestNotes: what the owner changed outside the chat', () => {
  it('is said first, with or without files added, and drains', () => {
    const n = new IngestNotes('zoo')
    n.addChange(CHANGE)
    expect(n.take()).toBe(`${RETRIEVAL_TAG}\nSince your last turn the owner:\n- ${CHANGE}\n`)
    expect(n.take()).toBeNull()
    n.addChange('brought back a part')
    n.add({ slug: 'zoo', filePath: 'knowledge/ref.png', kind: 'knowledge', indexed: true, chunks: 1 })
    const both = n.take()!
    expect(both.indexOf('Since your last turn the owner:\n- brought back a part\n')).toBeLessThan(both.indexOf('Files added to this project since your last turn'))
    expect(both).toContain('- knowledge/ref.png — indexed (1 passage(s))')
  })

  it('keeps the last twenty, and formatNotes with nothing to say is null', () => {
    const n = new IngestNotes('zoo')
    for (let i = 0; i < 25; i++) n.addChange(`change ${i}`)
    const text = n.take()!
    expect(text).toContain('- change 24')
    expect(text).not.toContain('- change 4\n')
    expect(formatNotes([], [])).toBeNull()
  })
})

// Every test of this block runs whole turns of the real loop, so the block states its own time. On the Linux
// runner of pull request 331 (2026-12-24, 00:25 UTC), while the suite's container test was building its image on the
// same processors, the first test here took 9.3 s where it takes a tenth of a second: the default 5 s was not its to keep.
describe('ConversationLoop.noteOwnerChange', { timeout: 30_000 }, () => {
  it('the next turn of that project\'s chat is told, once; a change in another project is not this chat\'s', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cynco-owner-change-'))
    const slug = createProject(home, { name: 'Zoo' }).slug
    const { loop, calls } = makeLoop({ script: [[{ type: 'text', text: 'I see it is off.' }], [{ type: 'text', text: 'Yes.' }]] })
    const b = await openBinding({ home, slug, embed: null, embedModel: 'none', contextLength: 32768 })
    if (!b.ok) throw new Error(b.reason)
    await loop.startProjectSession(b.binding, b.messages)
    loop.noteOwnerChange('another-project', 'removed something there')
    loop.noteOwnerChange(slug, CHANGE)
    await loop.handleUserMessage('make the head wider')
    const first = systemTexts(calls[0].messages as any[]).filter(t => t.startsWith(RETRIEVAL_TAG)).join('\n')
    expect(first).toContain(`Since your last turn the owner:\n- ${CHANGE}`)
    expect(first).not.toContain('removed something there')
    await loop.handleUserMessage('and taller')
    const second = systemTexts(calls[1].messages as any[]).filter(t => t.startsWith(RETRIEVAL_TAG)).join('\n')
    expect(second).not.toContain('Since your last turn the owner')
  })

  it('with no project open there is nobody to tell, and nothing is kept for later', async () => {
    const { loop } = makeLoop({ script: [] })
    expect(() => loop.noteOwnerChange('zoo', CHANGE)).not.toThrow()
    expect((loop as any).ingestNotes).toBeNull()
  })
})
