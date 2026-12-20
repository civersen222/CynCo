/**
 * engine/imagegen/batchTool.ts — MakePictures: a project chat's batches of pictures on the image box
 * (`docs/decisions/2026-12-18-picture-batches.md`).
 *
 * Six actions: `models` (what the box holds: checkpoints, LoRAs with their base model and trigger words), `start` (a
 * batch: prompts with takes, LoRAs, the sampling settings), `status`, `stop`, `resume` (queue again what is not made)
 * and `look` (a contact sheet of sixteen pictures, shown to a chat model that sees). The pictures are painted by the
 * engine's image service, one at a time, behind every picture a chat surface asked for; the tool never waits for them.
 * The chat shows a batch with one RenderUI `Gallery`. The service is handed over by `engine/main.ts`
 * (`setPictureBatcher`), as MakeModel's shape maker is; with none, every action says so.
 */
import type { ToolImpl, ToolResult } from '../tools/types.js'
import { getProjectToolContext } from '../projects/tools.js'
import { projectDir } from '../projects/layout.js'
import { BATCH_ID_RE } from './store.js'
import { BATCH_MAX, BATCH_PROMPTS_MAX, BATCH_TAKES_MAX, sheetCount, readBatch } from './batch.js'
import { LORAS_MAX, LORA_STRENGTH_MAX, LORA_STRENGTH_MIN, lorasFault, normaliseLoras } from './loras.js'
import type { ImageService } from './service.js'

type Batcher = Pick<ImageService, 'boxModels' | 'startBatch' | 'batchStatus' | 'stopBatch' | 'resumeBatch' | 'batchSheet'>
let batcher: Batcher | null = null
/** `engine/main.ts` hands the engine's image service over; null in a test or an engine without one. */
export function setPictureBatcher(b: Batcher | null): void { batcher = b }

const ACTIONS = ['models', 'start', 'status', 'stop', 'resume', 'look'] as const
type Action = (typeof ACTIONS)[number]

const fail = (text: string): ToolResult => ({ output: `MakePictures: ${text}`, isError: true })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const optNum = (v: unknown): number | undefined | null => (v === undefined ? undefined : typeof v === 'number' && Number.isFinite(v) ? v : null)

/** The prompts of a start: a list of `{ prompt, takes }`, or one `prompt` with `takes`. */
function promptsOf(input: Record<string, unknown>): Array<{ prompt: string; takes: number }> | string {
  if (input.prompts !== undefined) {
    if (!Array.isArray(input.prompts)) return '"prompts" must be a list of { prompt, takes }'
    const out: Array<{ prompt: string; takes: number }> = []
    for (const [i, p] of input.prompts.entries()) {
      if (typeof p === 'string') { out.push({ prompt: p, takes: 1 }); continue }
      if (!isObj(p) || typeof p.prompt !== 'string') return `prompts[${i}] needs a "prompt"`
      const takes = p.takes === undefined ? 1 : p.takes
      if (typeof takes !== 'number') return `prompts[${i}].takes must be a whole number`
      out.push({ prompt: p.prompt, takes })
    }
    return out
  }
  if (typeof input.prompt === 'string') {
    const takes = input.takes === undefined ? 1 : input.takes
    if (typeof takes !== 'number') return '"takes" must be a whole number'
    return [{ prompt: input.prompt, takes }]
  }
  return 'give "prompts" (a list of { prompt, takes }) or one "prompt" with "takes"'
}

function modelsText(m: Awaited<ReturnType<Batcher['boxModels']>>): ToolResult {
  if (!m.ok) return fail(`the image box could not be asked what it holds: ${m.reason}`)
  const lines = [
    `Checkpoints (${m.checkpoints.length}): ${m.checkpoints.map(c => `${c.name}${c.family ? ` [${c.family}]` : ''}`).join(', ') || 'none'}.`,
    `Pictures use ${m.pick ?? 'the server\'s pick'} unless a batch names another checkpoint${m.takesCheckpoint ? '' : ' (the picture workflow takes no checkpoint name)'}.`,
  ]
  if (!m.takesLoras) lines.push('The picture workflow has no model loader, so it takes no LoRA.')
  if (m.loras.length === 0 && m.lorasUnread.length === 0) lines.push('LoRAs: none on the image box (the owner puts LoRA files in ComfyUI\'s models\\loras folder there).')
  else {
    lines.push(`LoRAs (${m.loras.length + m.lorasUnread.length}); use one only with a checkpoint of its family, and put its trigger words in the prompt:`)
    for (const l of m.loras) {
      lines.push(`- ${l.name}${l.title && l.title !== l.name ? ` ("${l.title}")` : ''}: for ${l.family ?? 'a family its file does not name'}; trigger words: ${l.triggers.length ? l.triggers.join(', ') : 'none named'}`)
    }
    if (m.lorasUnread.length) lines.push(`- and, not read: ${m.lorasUnread.join(', ')}`)
  }
  return { output: lines.join('\n'), isError: false }
}

export const makePicturesTool: ToolImpl = {
  name: 'MakePictures',
  description: 'Make many pictures at once on the image box: a batch of prompts, each with a number of takes, with the checkpoint and LoRAs you choose. Use it for a set of pictures, variations, a dataset or more than a few takes; one or two pictures in a reply are a RenderUI Image prompt instead. action "models" first: what checkpoints and LoRAs the box has, which model family each LoRA is for, and its trigger words (never name a file it does not list). action "start" queues the batch and answers at once with its id; show it with one RenderUI Gallery whose "batch" is that id, and the pictures fill in as they are made. Do not wait for them or call "status" in a loop: when the batch ends, the chat is told and you review it. action "look" shows you one contact sheet of sixteen pictures of a batch, numbered left to right and top to bottom; look at each sheet, say by number which pictures are good and which are not, and look at a single picture up close with LookAt (images/<key>.png, as "status" lists). "stop" drops a batch\'s waiting pictures; "resume" queues again what was not made. A speed LoRA needs its own steps, cfg, sampler and scheduler.',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...ACTIONS], description: 'models, start, status, stop, resume or look' },
      batch: { type: 'string', description: 'status, stop, resume, look: the batch id ("b-" and 12 hex) that start answered' },
      page: { type: 'number', description: `look: which contact sheet, from 1 (sixteen pictures a sheet)` },
      name: { type: 'string', description: 'start: a short name for the batch, shown under its gallery' },
      prompts: { type: 'array', description: `start: up to ${BATCH_PROMPTS_MAX} prompts, each { "prompt": "...", "takes": n } (1 to ${BATCH_TAKES_MAX} takes; at most ${BATCH_MAX} pictures a batch); a LoRA's trigger words go in the prompt`, items: { type: 'object', properties: { prompt: { type: 'string' }, takes: { type: 'number' } }, required: ['prompt'] } },
      prompt: { type: 'string', description: 'start: one prompt, instead of "prompts"' },
      takes: { type: 'number', description: 'start, with "prompt": how many takes' },
      checkpoint: { type: 'string', description: 'start: a checkpoint "models" lists; left out, the usual one' },
      loras: { type: 'array', description: `start: up to ${LORAS_MAX} LoRAs "models" lists, each { "name": file name, "strength": ${LORA_STRENGTH_MIN} to ${LORA_STRENGTH_MAX}, usually 0.6 to 1 }`, items: { type: 'object', properties: { name: { type: 'string' }, strength: { type: 'number' } }, required: ['name'] } },
      width: { type: 'number', description: 'start: picture width, a multiple of 64 from 512 to 2048 (default the engine\'s)' },
      height: { type: 'number', description: 'start: picture height, a multiple of 64 from 512 to 2048' },
      steps: { type: 'number', description: 'start: sampler steps (a speed LoRA wants its own, often 4 to 8)' },
      cfg: { type: 'number', description: 'start: guidance (a speed LoRA wants its own, often 1 to 2)' },
      sampler: { type: 'string', description: 'start: KSampler sampler name, e.g. dpmpp_2m, euler, lcm' },
      scheduler: { type: 'string', description: 'start: KSampler scheduler name, e.g. karras, sgm_uniform, simple' },
      negative: { type: 'string', description: 'start: what the pictures must not show (default the engine\'s)' },
      seed: { type: 'number', description: 'start: a first seed; each picture counts on from it. Leave out for the usual seeds' },
      redoOf: { type: 'string', description: 'start: the batch this one redoes pictures of (after a review); a redo is not reviewed again' },
    },
    required: ['action'],
  },
  tier: 'auto', core: false,
  execute: async (input, _cwd, signal): Promise<ToolResult> => {
    const ctx = getProjectToolContext()
    if (!ctx) return { output: 'MakePictures is only available inside a project chat.', isError: true }
    if (!batcher) return fail('no image service runs in this engine (pictures are painted by the engine on the image box)')
    const action = input.action as Action
    if (!ACTIONS.includes(action)) return fail(`action must be one of ${ACTIONS.join(', ')}`)
    const dir = projectDir(ctx.home, ctx.slug)
    const id = typeof input.batch === 'string' ? input.batch.trim() : ''
    const needId = (): string | null => (BATCH_ID_RE.test(id) ? null : `"${action}" needs the batch id that start answered ("b-" and 12 hex)`)

    // Asked afresh each time: a LoRA the owner has just copied onto the box is seen. A Stop ends the wake and the reads.
    if (action === 'models') return modelsText(await batcher.boxModels({ fresh: true, ...(signal ? { signal } : {}) }))

    if (action === 'status') {
      const bad = needId(); if (bad) return fail(bad)
      const text = batcher.batchStatus(dir, id)
      if (text === null) return fail(`no batch ${id} in this project`)
      const rec = readBatch(dir, id)
      const keys = rec ? rec.pictures.map((p, i) => `#${i + 1} images/${p.key}.png`) : []
      return { output: `${text}\nPictures (for LookAt): ${keys.slice(0, 40).join(', ')}${keys.length > 40 ? `, … (${keys.length - 40} more)` : ''}`, isError: false }
    }

    if (action === 'stop') {
      const bad = needId(); if (bad) return fail(bad)
      const text = batcher.stopBatch(dir, id)
      return text === null ? fail(`no batch ${id} in this project`) : { output: text, isError: false }
    }

    const chatFile = ctx.chatFile?.() ?? null
    if (action === 'resume') {
      const bad = needId(); if (bad) return fail(bad)
      if (!chatFile) return fail('this chat has no file yet; send a message first')
      const r = batcher.resumeBatch({ dir, slug: ctx.slug, chatFile }, id)
      return r.ok ? { output: `Batch ${id} "${r.rec.name}": ${r.note}`, isError: false } : fail(r.reason)
    }

    if (action === 'look') {
      const bad = needId(); if (bad) return fail(bad)
      const page = input.page === undefined ? 1 : input.page
      if (typeof page !== 'number') return fail('"page" must be a whole number from 1')
      if (ctx.sees?.() !== true) {
        const rec = readBatch(dir, id)
        return fail(`the model serving this chat cannot be shown pictures; the owner sees the batch in its gallery${rec ? ` (${sheetCount(rec.pictures.length)} sheets)` : ''}`)
      }
      const r = await batcher.batchSheet(dir, id, page)
      if ('error' in r) return fail(r.error)
      return { output: `${r.text} The sheet is shown to you with this answer.`, isError: false, pictures: [r.block] }
    }

    // start
    if (!chatFile) return fail('this chat has no file yet; send a message first')
    const prompts = promptsOf(input)
    if (typeof prompts === 'string') return fail(prompts)
    const lf = lorasFault(input.loras)
    if (lf) return fail(lf)
    const nums: Record<string, number | undefined> = {}
    for (const k of ['width', 'height', 'steps', 'cfg', 'seed'] as const) {
      const v = optNum(input[k])
      if (v === null) return fail(`"${k}" must be a number`)
      nums[k] = v
    }
    if (nums.seed !== undefined && (!Number.isSafeInteger(nums.seed) || nums.seed < 0)) return fail('"seed" must be a whole number from 0')
    const str = (k: string): string | undefined => (typeof input[k] === 'string' && (input[k] as string).trim() ? (input[k] as string).trim() : undefined)
    const named = str('redoOf')
    if (named && !BATCH_ID_RE.test(named)) return fail('"redoOf" must be a batch id ("b-" and 12 hex)')
    // A batch started inside the review of another is its redo whatever the model says, so a review never starts
    // another review: the engine bounds the turns it starts itself, not the model's reading of the review text.
    const reviewing = ctx.reviewingBatch?.() ?? null
    const redoOf = named ?? reviewing ?? undefined
    const r = batcher.startBatch({ dir, slug: ctx.slug, chatFile }, {
      name: str('name') ?? 'pictures', prompts,
      ...(str('checkpoint') ? { checkpoint: str('checkpoint') } : {}),
      ...(Array.isArray(input.loras) && input.loras.length ? { loras: normaliseLoras(input.loras as Array<{ name: string; strength?: number }>) } : {}),
      ...(nums.width !== undefined ? { width: nums.width } : {}), ...(nums.height !== undefined ? { height: nums.height } : {}),
      ...(nums.steps !== undefined ? { steps: nums.steps } : {}), ...(nums.cfg !== undefined ? { cfg: nums.cfg } : {}),
      ...(str('sampler') ? { sampler: str('sampler') } : {}), ...(str('scheduler') ? { scheduler: str('scheduler') } : {}),
      ...(typeof input.negative === 'string' ? { negative: input.negative } : {}),
      ...(nums.seed !== undefined ? { seed: nums.seed } : {}),
      review: !redoOf, ...(redoOf ? { redoOf } : {}),
    })
    if (!r.ok) return fail(r.reason)
    const total = r.rec.pictures.length
    return {
      output: `Batch ${r.rec.id} "${r.rec.name}": ${total} picture${total === 1 ? '' : 's'}. ${r.note}\nShow it now with RenderUI: one Gallery element, "batch": "${r.rec.id}". The pictures fill in by themselves.${r.rec.review && r.rec.status === 'running' ? ' When the batch ends you are told, and you review it then.' : ''}${reviewing && !named ? ` Started inside the review of batch ${reviewing}: it is that batch's redo and is not reviewed.` : ''}`,
      isError: false,
    }
  },
}
