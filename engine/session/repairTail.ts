// engine/session/repairTail.ts
// A journal cut mid-turn (the daemon paused or killed the run) leaves the last reply with
// tool_use blocks that never got their tool_result (the reply may be followed by a message that
// answered some of its calls at once, as the output-cap path does). The chat template rejects
// that shape, and the model would otherwise believe the calls ran. This answers each
// missing result with what the journal's receipts (`JSONLStore.loadToolReceipts`) and, for
// a Write, the file on disk establish, and with nothing they do not (R2, F336).
//
// Until R2 every such call was answered "interrupted before it ran ... Re-issue it": a
// Write already on disk, a command that had finished and a call waiting for approval alike,
// and the model repeated what had happened.
import { existsSync, readFileSync, statSync } from 'fs'
import { resolve } from 'path'
import type { Message, ToolResultBlock, ToolUseBlock } from '../types.js'
import type { CallRecord } from './jsonlStore.js'

/**
 * Tools that only read: running one again changes nothing. A narrow list on purpose: a tool
 * left out is answered as one with an effect, which asks the model to check first.
 */
const ONLY_READS = new Set(['Read', 'Grep', 'Glob', 'Ls', 'ImageView', 'CodeIndex'])

/** Whether a tool only reads, so running it again changes nothing. */
export function onlyReads(toolName: string): boolean {
  return ONLY_READS.has(toolName)
}

/**
 * What the model reads for a call that was not run because the journal could not record its start:
 * a resume would otherwise read "did not run" for a call that did (`ExecuteHooks.started`).
 */
export const START_NOT_RECORDED =
  'Not run: the session journal could not record that this call started, so a run stopped from now on could not ' +
  'say whether it had run. Nothing of it ran. Tools that only read still run; try this again once the journal ' +
  'can be written (the engine log says why it cannot).'

/** How a missing result was answered: the five things the receipts can establish. */
export type RepairKind = 'recorded' | 'interrupted' | 'awaitingApproval' | 'notStarted' | 'noRecord'

export const NOT_STARTED_RESULT =
  'This call did not run: the run was paused or stopped before it started. Issue it again if you still need it.'

export const AWAITING_APPROVAL_RESULT =
  "This call did not run: it was waiting for the user's approval when the run was paused or stopped, and nobody " +
  'had answered. Issue it again if you still need it; it will ask for approval again.'

const CHECK_FIRST =
  'Check what it changed before you run it again (read the files it would change, look for what it would make); ' +
  'do not repeat it blindly.'
const SAFE_AGAIN = 'It only reads, so running it again is safe.'

/**
 * What the file a Write names shows now, said in the words the model reads; null when nothing can be
 * said. `cwd` is the folder the Write ran in, as its start recorded it: a folder that is gone (a
 * best-of-N worktree, removed) says nothing about where the file went.
 */
function whatTheDiskShows(use: ToolUseBlock, cwd: string | undefined): string | null {
  const input = (use.input ?? {}) as { file_path?: unknown; content?: unknown }
  if (use.name !== 'Write' || !cwd || typeof input.file_path !== 'string' || typeof input.content !== 'string') return null
  const file = input.file_path
  if (!existsSync(cwd)) return null
  // Where the Write tool itself writes it (engine/tools/impl/write.ts).
  const at = resolve(cwd, file)
  try {
    if (!existsSync(at)) return `${file} does not exist now: this write did not reach the disk. Issue it again if you still need it.`
    // The size first: a file of another size is not this content, and is not read.
    if (statSync(at).size === Buffer.byteLength(input.content) && readFileSync(at, 'utf-8') === input.content) {
      return `${file} now holds exactly the content this call writes, so writing it again would change nothing.`
    }
    return `${file} exists and does not hold the content this call writes: the write did not finish, or the file was changed after it. Read the file before you write it again.`
  } catch (e) {
    console.log(`[session] ${file} could not be read to answer an interrupted Write: ${e instanceof Error ? e.message : String(e)}`)
    return null
  }
}

function interruptedText(use: ToolUseBlock, cwd: string | undefined): string {
  const base = 'This call was running when the run was paused or stopped, and its result was not saved, so what it did is not known: it may have done none, part or all of its work.'
  if (ONLY_READS.has(use.name)) return `${base} ${SAFE_AGAIN}`
  const disk = whatTheDiskShows(use, cwd)
  return disk ? `${base} What the disk shows: ${disk}` : `${base} ${CHECK_FIRST}`
}

function noRecordText(use: ToolUseBlock): string {
  const base = 'No record says whether this call ran: the run was paused or stopped before its result was saved, and the journal holds no receipt for it, so what it did is not known.'
  return `${base} ${ONLY_READS.has(use.name) ? SAFE_AGAIN : CHECK_FIRST}`
}

/** The answer to one call left without a result, and which of the five it is. */
function answer(use: ToolUseBlock, record: CallRecord | undefined, cwd: string | undefined): { block: ToolResultBlock; kind: RepairKind } {
  const recorded = record?.result as (ToolResultBlock & { tool_use_id?: unknown }) | undefined
  if (recorded && recorded.type === 'tool_result' && recorded.tool_use_id === use.id) return { block: recorded, kind: 'recorded' }
  const synthetic = (content: string, kind: RepairKind) => ({ block: { type: 'tool_result' as const, tool_use_id: use.id, content, is_error: true }, kind })
  // `started` is written before the tool's first effect and `asked` before the card: absent both,
  // on a call its writer listed, nothing of it ran.
  if (record?.started) return synthetic(interruptedText(use, record.cwd ?? cwd), 'interrupted')
  if (record?.asked) return synthetic(AWAITING_APPROVAL_RESULT, 'awaitingApproval')
  if (record?.listed) return synthetic(NOT_STARTED_RESULT, 'notStarted')
  return synthetic(noRecordText(use), 'noRecord')
}

/**
 * The user message that answers the calls of the last reply that no later message answers, in the
 * order of the calls and under their ids, with how many of each kind; or null when there are none.
 * The last reply is the last assistant message: a reply after it means the loop went past its calls.
 * `records` are the journal's receipts by call id; `cwd` is where a Write's relative path is looked
 * for when its start recorded no folder.
 */
export function danglingToolResults(
  messages: Message[],
  records: ReadonlyMap<string, CallRecord> = new Map(),
  cwd?: string,
): { message: Message; counts: Record<RepairKind, number> } | null {
  let at = messages.length - 1
  while (at >= 0 && messages[at].role !== 'assistant') at--
  if (at < 0) return null
  const answered = new Set<string>()
  for (const m of messages.slice(at + 1)) {
    for (const b of m.content ?? []) {
      const r = b as { type?: string; tool_use_id?: unknown }
      if (r.type === 'tool_result' && typeof r.tool_use_id === 'string') answered.add(r.tool_use_id)
    }
  }
  const uses = (messages[at].content ?? [])
    .filter((b): b is ToolUseBlock => (b as { type?: string }).type === 'tool_use')
    .filter(u => !answered.has(u.id))
  if (uses.length === 0) return null
  const counts: Record<RepairKind, number> = { recorded: 0, interrupted: 0, awaitingApproval: 0, notStarted: 0, noRecord: 0 }
  const results = uses.map((u) => {
    const a = answer(u, records.get(u.id), cwd)
    counts[a.kind]++
    return a.block
  })
  return { message: { role: 'user', content: results }, counts }
}
