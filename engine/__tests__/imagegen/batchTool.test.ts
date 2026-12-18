// MakePictures (picture batches): the tool a project chat calls, against the real ImageService and the stand-in ComfyUI.
import { describe, it, expect, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ensureHistory } from '../../projects/history.js'
import { createProject } from '../../projects/layout.js'
import { setProjectToolContext } from '../../projects/tools.js'
import { ImageService, type BatchEnd } from '../../imagegen/service.js'
import { makePicturesTool, setPictureBatcher } from '../../imagegen/batchTool.js'
import { readBatch } from '../../imagegen/batch.js'
import { getToolByName } from '../../tools/registry.js'
import { PROJECT_TOOL_NAMES } from '../../projects/profile.js'
import { BUILTIN_CLASSES, startMockComfy, until, type MockComfy } from './mockComfy.js'

let home: string, dir: string, slug: string
let mock: MockComfy | null = null
let service: ImageService | null = null
let ends: BatchEnd[]
let sees = true

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'cynco-batchtool-'))
  slug = createProject(home, { name: 'Beach' }).slug
  dir = join(home, slug)
  await ensureHistory(dir)
  ends = []
  sees = true
  mock = await startMockComfy({ nodes: [...BUILTIN_CLASSES, 'LoraLoader'], loras: ['gta_sa.safetensors'], loraMeta: { 'gta_sa.safetensors': { ss_base_model_version: 'sdxl_base_v1-0', 'modelspec.trigger_phrase': 'gta_sa_style' } } })
  service = new ImageService({ env: { LOCALCODE_COMFYUI_URL: mock.url }, emit: () => {}, log: () => {}, pollMs: 5 })
  service.setBatchEndListener(e => ends.push(e))
  setPictureBatcher(service)
  setProjectToolContext({ home, slug, embed: null, embedModel: 'none', sees: () => sees, chatFile: () => 'c.jsonl' })
})
afterEach(async () => {
  setProjectToolContext(null)
  setPictureBatcher(null)
  await service?.shutdown()
  await service?.whenIdle()
  service = null
  await mock?.close()
  rmSync(home, { recursive: true, force: true })
})

const run = (input: Record<string, unknown>) => makePicturesTool.execute(input, dir)

describe('MakePictures', () => {
  it('is registered as an extended auto tool and offered in project chats', () => {
    expect(getToolByName('MakePictures')).toBe(makePicturesTool)
    expect(makePicturesTool.tier).toBe('auto'); expect(makePicturesTool.core).toBe(false)
    expect(PROJECT_TOOL_NAMES).toContain('MakePictures')
  })

  it('refuses outside a project chat, and without an image service', async () => {
    setProjectToolContext(null)
    expect(await run({ action: 'models' })).toEqual({ output: 'MakePictures is only available inside a project chat.', isError: true })
    setProjectToolContext({ home, slug, embed: null, embedModel: 'none' })
    setPictureBatcher(null)
    expect((await run({ action: 'models' })).output).toMatch(/no image service runs in this engine/)
  })

  it('"models" lists the checkpoints and the LoRAs with their family and trigger words', async () => {
    const r = await run({ action: 'models' })
    expect(r.isError).toBe(false)
    expect(r.output).toContain('Checkpoints (2): juggernautXL_v9.safetensors [SDXL], sd15.safetensors [SD 1.5].')
    expect(r.output).toContain('- gta_sa.safetensors: for SDXL; trigger words: gta_sa_style')
  })

  it('"start" answers at once with the id and the Gallery to show; "status" and "look" follow it; the end is told', async () => {
    const r = await run({ action: 'start', name: 'Beach frames', prompt: 'gta_sa_style, two people on a beach', takes: 2, loras: [{ name: 'gta_sa.safetensors', strength: 0.8 }] })
    expect(r.isError).toBe(false)
    const id = /Batch (b-[0-9a-f]{12}) "Beach frames": 2 pictures\./.exec(r.output)?.[1]
    expect(id).toBeDefined()
    expect(r.output).toContain(`Show it now with RenderUI: one Gallery element, "batch": "${id}".`)
    await until(() => ends.length === 1, 'the batch')
    const st = await run({ action: 'status', batch: id })
    expect(st.output).toMatch(/2 pictures — 2 done/)
    expect(st.output).toMatch(/Pictures \(for LookAt\): #1 images\/[0-9a-f]{32}\.png, #2 images\/[0-9a-f]{32}\.png/)
    const look = await run({ action: 'look', batch: id })
    expect(look.isError).toBe(false)
    expect(look.pictures).toHaveLength(1)
    expect(look.output).toMatch(/Sheet 1 of 1 .* The sheet is shown to you with this answer\.$/)
    sees = false
    expect((await run({ action: 'look', batch: id })).output).toMatch(/cannot be shown pictures/)
  })

  it('a batch started inside the review of another is its redo, and is never reviewed, whatever the model says', async () => {
    setProjectToolContext({ home, slug, embed: null, embedModel: 'none', sees: () => sees, chatFile: () => 'c.jsonl', reviewingBatch: () => 'b-0123456789ab' })
    const r = await run({ action: 'start', name: 'more', prompt: 'a robot, clay', takes: 1 })
    expect(r.isError).toBe(false)
    expect(r.output).toMatch(/Started inside the review of batch b-0123456789ab: it is that batch's redo and is not reviewed\./)
    expect(r.output).not.toMatch(/you review it then/)
    const id = /Batch (b-[0-9a-f]{12})/.exec(r.output)![1]
    expect(readBatch(dir, id)).toMatchObject({ review: false, redoOf: 'b-0123456789ab' })
    await until(() => ends.length === 1, 'the redo')
    expect(ends[0].review).toBe(false)
  })

  it('refuses a request that cannot be a batch, by name', async () => {
    expect((await run({ action: 'start', name: 'x' })).output).toMatch(/give "prompts"/)
    expect((await run({ action: 'start', name: 'x', prompt: 'p', loras: [{ name: '../x' }] })).output).toMatch(/not a LoRA file name/)
    expect((await run({ action: 'status', batch: 'nope' })).output).toMatch(/needs the batch id/)
    expect((await run({ action: 'status', batch: 'b-000000000000' })).output).toMatch(/no batch b-000000000000 in this project/)
    expect((await run({ action: 'start', name: 'x', prompt: 'p', redoOf: 'yesterday' })).output).toMatch(/"redoOf" must be a batch id/)
  })
})
