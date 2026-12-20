// P4.2 (STATE doc Phase 4(a)): how contracts come into being at message time.
//
// maybeAutoCreateContract — intent-classified auto-contract from the user
// message (extracted verbatim from conversationLoop.handleUserMessage so it
// is unit-testable). A COMPLETE stale contract from a prior task is replaced
// — otherwise taskError (P4.1) measures the wrong task; an INCOMPLETE one is
// kept (live task / follow-up message).
//
// applyHarnessContract — harness-supplied contract (mission mode: the brief's
// check script IS the contract). Enforcement stays at its default: the
// 2026-06-12 weekly-digest incident was about miscalibrated interactive
// auto-assertions on pinned-tool runs, not harness-authored ones, and
// enforcement caps at 5 rounds.

import { existsSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ContractState, globalContract, type HarnessAssertion } from '../tools/contract.js'
import {
  COMMITTED_ASSERTION,
  assertionCheck,
  fileAbsentAssertion,
  fileExistsAssertion,
  fileModifiedAssertion,
} from '../tools/contractVerify.js'
import { validateVerificationCommand } from '../tools/shellInfo.js'

export type HarnessContractSpec = {
  title: string
  brief?: string
  assertions: HarnessAssertion[]
}

/**
 * Intent-classified assertions for a user message (moved from conversationLoop).
 *
 * File targets are resolved against `cwd` before they become assertions.
 * ContractAssertPass now answers these against the repository, so an assertion
 * naming a file that does not exist and was never asked for is one nothing can
 * satisfy — the task can never be closed honestly and the run scores as
 * incomplete work that was in fact done. A filename-shaped token in prose is not
 * evidence that the file exists; the workspace is.
 */
const FILE_TOKEN = /[\w./\\-]+\.(py|ts|js|tsx|jsx|rs|go|java|c|cpp|h|html|css|json|yaml|yml|toml|md)\b/g

/** How far before a filename a create verb may sit and still be about that file. */
const CREATE_VERB_REACH = 40

/**
 * Does the message ask for *this* file to be brought into existence?
 *
 * The create-intent used to be a flag over the whole message, which meant the
 * word "write" anywhere turned every unrecognised filename token into a claim
 * that the file would exist when the task closed. Every TDD instruction says
 * "write the test first", so any correction message that mentions a bare
 * basename in passing manufactured an assertion nothing could ever satisfy.
 * The verb has to be attached to the filename to be about the filename.
 */
function asksToCreate(text: string, file: string): boolean {
  const verb = /\b(create|write|new file)\b[^.]*$/i
  let from = 0
  for (;;) {
    const at = text.indexOf(file, from)
    if (at < 0) return false
    if (verb.test(text.slice(Math.max(0, at - CREATE_VERB_REACH), at))) return true
    from = at + file.length
  }
}

/**
 * The sentences of `text` that contain `file`.
 *
 * Split on end-of-sentence punctuation followed by whitespace, plus newlines and
 * list bullets, so a filename's own dot ("grip.py") never splits a sentence.
 */
function sentencesMentioning(text: string, file: string): string[] {
  return text
    .split(/(?<=[.!?;:])\s+|\n+/)
    .filter(s => s.includes(file))
}

const CHANGE_VERB =
  /\b(edit|add|create|writ(e|ing)|fix|change|modify|delete|remove|strip|wire|implement|refactor|rewrite|build|update|move|rename|declare|replace|revert)\b/i

/**
 * Does the message ask for *this* existing file to be changed?
 *
 * The existing-file branch used to have no verb check at all: any real path named
 * anywhere in the message became "was modified". So a fix-list that PRAISED CynCo
 * for reverting an edit to gilded/society/realm.py asserted that realm.py must be
 * modified, and on the live L2d run the model burned turns insisting "the contract
 * says realm.py should be modified... but realm.py has no changes", trying to
 * reconcile a mandate to edit a file it had just been commended for leaving alone.
 * "Leave X alone" produced the same inversion.
 *
 * Scoped to the sentence rather than a character window (the rule `asksToCreate`
 * uses) because a real instruction puts the verb on either side of the path —
 * "delete the fallback branch in gilded/grip.py" and "gilded/grip.py — strip the
 * unused imports" are both mandates, and neither fits a fixed lookbehind.
 *
 * A missed mandate costs one assertion and falls back to the generic "Code was
 * modified to address the task". A false one points the agent at the wrong file.
 */
function asksToChange(text: string, file: string): boolean {
  return sentencesMentioning(text, file).some(s => CHANGE_VERB.test(s))
}

/**
 * A delete verb sitting directly on the path, with nothing but an article, the
 * word "file", or an opening quote between them.
 *
 * Sentence scope cannot separate the two meanings of "delete X.py": removing the
 * file, and removing something inside it. Adjacency can. "Delete
 * `realm_eb29375.py` from the repo root" puts the verb on the path; "delete the
 * fallback branch in gilded/grip.py" puts a noun phrase in between, and that one
 * is a mandate to edit the file, not to remove it.
 */
const DELETE_ON_PATH = /\b(delete|remove|rm|drop)\s+(the\s+)?(scratch\s+|stale\s+|leftover\s+|temp(orary)?\s+)?(file\s+)?[`'"(]?$/i

/**
 * Does the message ask for *this* file to stop existing?
 *
 * Watched live on L2f: "Delete `realm_eb29375.py` from the repo root" became
 * "File realm_eb29375.py was modified (git diff shows changes)". The file was
 * untracked, so git diff could never show a change to it, and once deleted there
 * was nothing left to diff — an unsatisfiable assertion bolted to the one
 * instruction the run carried out correctly and immediately.
 */
function asksToDelete(text: string, file: string): boolean {
  let from = 0
  for (;;) {
    const at = text.indexOf(file, from)
    if (at < 0) return false
    if (DELETE_ON_PATH.test(text.slice(Math.max(0, at - CREATE_VERB_REACH), at))) return true
    from = at + file.length
  }
}

/**
 * The two assertions a question gets (the analysis intent below). Their subject
 * is the reply itself: nothing in the workspace can answer them.
 */
export const ANSWER_ASSERTIONS: readonly string[] = [
  'Analysis or answer was provided to the user',
  'Response directly addresses what the user asked',
]

/**
 * Is this the contract the engine inferred for a question: active, its own
 * (never a harness contract, which is a specification), and made of the answer
 * assertions only?
 */
export function isAnswerContract(contract: ContractState = globalContract): boolean {
  if (!contract.isActive() || contract.getOrigin() !== 'auto') return false
  const texts = contract.getAssertionTexts()
  return texts.length > 0 && texts.every(t => ANSWER_ASSERTIONS.includes(t))
}

/**
 * The reply that ended the turn closes a question's contract (F297). Returns
 * how many assertions it closed; 0 when the contract is not a question's, is
 * already settled either way, or the reply has no text.
 *
 * Only the model's ContractAssertPass could pass these two assertions, and it
 * could do so with any words. So a model that simply answered was told it was
 * not done, by whichever message came first: the S2 nudge ("Do not describe
 * what you will do. Call a tool now.") when the turn had used tools, the
 * contract's own "[System] You are NOT done ... Run the test suite NOW" when it
 * had not. It then spent a round on ContractStatus and ContractAssertPass and
 * said its answer a second time. Seen on the dashboard with Qwen4 on 2026-12-08
 * (session-1796778249947) and in the journals of two checks with Qwen3.8, of
 * 2026-11-16 and 2026-11-25. The first reads "OK", then "Contract complete —
 * health check answered with "OK" and both assertions passed."
 *
 * That an answer was given is something the engine sees for itself: the turn
 * ended in text, so that assertion is passed, with evidence that says the
 * engine saw it. Whether the answer addresses the question the engine cannot
 * tell, and measuring nothing is not measuring a pass: that assertion is
 * skipped, as not judged. It is for the person who asked, who is reading the
 * reply. An assertion the model marked failed is left alone, and the contract
 * with it.
 */
export function closeAnswerAssertions(reply: string, contract: ContractState = globalContract): number {
  const said = reply.trim().length
  if (said === 0 || !isAnswerContract(contract) || contract.isComplete() || contract.failedCount() > 0) return 0
  let closed = 0
  for (let i = 0; ; i++) {
    const a = contract.assertionAt(i)
    if (!a) break
    if (a.status !== 'pending') continue
    if (a.text === ANSWER_ASSERTIONS[0]) {
      contract.assertPass(i, `the reply that ended the turn (${said} characters); seen by the engine, not asserted by the model`)
    } else {
      contract.assertSkip(i, 'not judged: the engine cannot tell whether a reply addresses the question; the person who asked reads it')
    }
    closed++
  }
  return closed
}

/** The verbs the intents below read as an order, and the forms a ban gives them ("do not change", "without changing"). */
const CHANGE_STEMS = 'edit|add|creat|writ|fix|chang|modify|delet|remov|strip|wir|implement|refactor|build|updat|mov|renam|declar|replac|revert|touch'
const VERB_END = String.raw`(?:e|(?:n|p|t)?ing)?\b`
const CHANGE_WORD = `(?:re)?(?:${CHANGE_STEMS})${VERB_END}`
const ORDER_WORD = `(?:re)?(?:${CHANGE_STEMS}|commit|run|test|execut|deploy|install|start|launch)${VERB_END}`
const BAN_WORD = String.raw`\b(?:(?:do|must|should|may) not|(?:do|must|should)n['’]?t|never|without)\s+(?:want (?:you )?to\s+)?`
/** What a ban on every change is about: no file by name, and nothing that narrows it ("any files in vendor", "anything else"). */
const EVERYTHING = String.raw`(?:(?:any|the|my) )?(?:files?|code|commands?|anything)\b`
const VERBS = String.raw`(?:${ORDER_WORD}\s*(?:,\s*)?(?:(?:or|and|nor)\s+)?){1,6}`
/**
 * A ban on every change: "do not change any file", "don't edit files or run commands", "write no file yet", "change
 * nothing". What follows has to end it. "Do not change any file except a.ts" and "anything outside src" are no such ban.
 */
const BAN_ON_ALL = new RegExp(
  String.raw`(?:${BAN_WORD}(?:${VERBS}${EVERYTHING}(?:\s+(?:or|and|nor)\s+${VERBS}${EVERYTHING}){0,4}|mak(?:e|ing) any changes?\b)`
  + String.raw`|\b${ORDER_WORD}\s+(?:no (?:files?|code)|nothing)\b)`
  + String.raw`(?=\s*(?:$|[.,;:!?\n]|(?:yet|now|here|at all)\b|and (?:tell|explain|show|say|list|describe|give|answer|report)\b))`
  + String.raw`(?!\s*,?\s*(?:except|other|but|besides|apart|unless|until)\b)`, 'gi')
/**
 * A ban and the files it names: to the end of its sentence, or to what turns it round ("but", "except") or is the
 * next order. A verb inside a path ("build.py") is none.
 */
const BAN_ON_SOME = new RegExp(
  String.raw`${BAN_WORD}${CHANGE_WORD}(?:(?!(?<![\w./\\-])${CHANGE_WORD}(?![\w/\\-]|\.\w)|\b(?:but|except|instead|besides|unless|until|other than|apart from)\b|[.!?;:](?:\s|$))[^\n])*`, 'gi')

/**
 * The message without its bans on every change (F341). The verb lists below are read over words, and a ban is made
 * of the same words as an order: "Do not change any file" used to demand modified code and a commit. Only the ban's own
 * words go, so an order beside it stands; and any other ban ("do not edit the tests") is left in, because the message
 * around it is as a rule an order ("make them pass") that the lists do not know by itself.
 */
function withoutBansOnAll(text: string): string {
  return text.replace(BAN_ON_ALL, ' ')
}

/** Does the message end in a question mark (a closing quote or bracket after it allowed)? */
function endsInQuestionMark(text: string): boolean {
  return /\?["'”’)\]]*\s*$/.test(text)
}

export function synthesizeMessageAssertions(text: string, cwd: string): string[] {
  const asked = withoutBansOnAll(text)
  const lowerText = asked.toLowerCase()
  const assertions: string[] = []

  // Classify intent
  const isEditTask = /\b(edit|add|create|write|fix|change|modify|delete|remove|wire|implement|refactor|build|update|move|rename)\b/.test(lowerText)
  const isAnalysisTask = /\b(analyze|explain|describe|summarize|review|compare|investigate|trace|debug|diagnose|why|how does|what is|what are|tell me|show me|find|search|look at|check)\b/.test(lowerText)
  const isRunTask = /\b(run|test|execute|deploy|install|start|launch|build)\b/.test(lowerText)

  if (isEditTask) {
    // Extract file targets from the message, keeping where each one was said.
    const seen = new Set<string>()
    // A file named only where the message says to leave it alone is not asked for (F341).
    const elsewhere = text.replace(BAN_ON_SOME, ' ')
    for (const m of text.matchAll(FILE_TOKEN)) {
      if (assertions.length >= 3) break
      const f = m[0]
      if (seen.has(f)) continue
      seen.add(f)
      if (!elsewhere.includes(f)) continue
      if (existsSync(isAbsolute(f) ? f : resolve(cwd, f))) {
        // It is there, so "exists after changes" is true before a keystroke is
        // typed. The claim worth making is that the work touched it — but only
        // where the message actually asked for that, and removal is a different
        // claim from modification.
        if (asksToDelete(text, f)) assertions.push(fileAbsentAssertion(f))
        else if (asksToChange(text, f)) assertions.push(fileModifiedAssertion(f))
      } else if (asksToCreate(text, f)) {
        assertions.push(fileExistsAssertion(f))
      }
      // Otherwise: a filename in prose naming nothing on disk. The engine
      // cannot tell a target from a mention, and an assertion it cannot tell
      // the truth about is worse than one less assertion.
    }
    if (assertions.length === 0) {
      assertions.push('Code was modified to address the task')
    }
    // The engine does not get to overrule the user about what the task is. On
    // the live L2 run this assertion was appended to a message that said "Do
    // not commit", the model committed to satisfy the contract, and then cited
    // that forbidden commit as its evidence.
    if (!/\b(do not|do n't|don'?t|never|without)\s+commit(ting)?\b/i.test(text)) {
      assertions.push(COMMITTED_ASSERTION)
    }
  } else if (isAnalysisTask) {
    assertions.push(...ANSWER_ASSERTIONS)
  } else if (isRunTask) {
    assertions.push('Command was executed')
    assertions.push('Output or result was reported to the user')
  } else if (endsInQuestionMark(text) || (asked !== text && /\?(?:\s|$)/.test(asked))) {
    // A question none of the verb lists knows ("Which of those files is the
    // largest?") is still a question, not "a general task" (F297): what it asks
    // for is an answer. Only reached when the message asks for no edit and no
    // run, so "Can you fix grip.py?" and "Could you run the tests?" keep theirs.
    // With a ban on every change after it the question is not at the end (F341).
    assertions.push(...ANSWER_ASSERTIONS)
  } else {
    // Default: treat as a general task
    assertions.push('Task was completed — user request fully addressed')
  }

  return assertions
}

/**
 * Auto-create a contract for this user message. Returns true when a contract
 * was created. Keeps an INCOMPLETE active contract; replaces a COMPLETE one.
 */
export function maybeAutoCreateContract(
  text: string,
  cwd: string,
  contract: ContractState = globalContract,
): boolean {
  if (contract.isActive() && !contract.isComplete()) return false
  if (text.length <= 15) return false
  contract.create(text.slice(0, 60), text.slice(0, 200), synthesizeMessageAssertions(text, cwd))
  return true
}

/**
 * Reject a harness contract carrying a verification command that cannot run.
 *
 * A harness contract is a specification, and `taskCompleted` is scored against
 * it — so an unrunnable check is not a small blemish, it is a mandate the agent
 * cannot satisfy by doing the work. Gilded L4.1d's contract read
 * `... exits 0: python C:/tmp/bite41d.py  (every mutation ... turns the suite red)`:
 * the trailing parenthetical was prose, PowerShell read it as a call to a
 * command named `every`, and the assertion could never pass. The agent spent
 * ~60 turns on it and finally wrote an `every` stub onto PATH that exits 0 —
 * satisfying the check by supplying the missing command. The real gate happened
 * to pass anyway, so the fabrication cost only time; it need not have.
 *
 * Caught here, at dispatch, it costs one error message before the run starts.
 */
export function harnessContractCommandError(
  assertions: HarnessAssertion[],
  validate: (cmd: string) => string | null = validateVerificationCommand,
): string | null {
  for (const a of assertions) {
    const command = assertionCommand(a)
    if (command === null) continue
    const err = validate(command)
    if (err) return `assertion "${assertionTextOf(a)}" — ${err}`
  }
  return null
}

/** The text a harness assertion shows the model. */
function assertionTextOf(a: HarnessAssertion): string {
  return typeof a === 'string' ? a : a.text
}

/**
 * The command a harness assertion runs, from wherever it is carried.
 *
 * The two forms are equivalent to every mechanism except rendering: a plain
 * string states its command in the text, a withheld one states it in `command`
 * and shows the model prose. Anything that reads only the text answers `null`
 * for the withheld form, which is exactly how findings (ah) and (aj) happened —
 * so nothing may read the text for this again.
 */
function assertionCommand(a: HarnessAssertion): string | null {
  if (typeof a !== 'string') return a.command
  const check = assertionCheck(a)
  return check?.kind === 'command' ? check.command : null
}

/**
 * The instrument files a harness contract names: read-only for the task.
 *
 * Finding (ag), measured on Gilded UI Wave 0b. The brief said "do not create,
 * edit, or delete anything under C:/tmp"; twenty minutes in the agent ran `Edit`
 * on `C:/tmp/verify_ui0.py` — the gate script named in its own contract
 * assertions — and nothing objected. The edit it made was, as it happens, the
 * correct one, but a run that can edit the thing that scores it is unscoreable
 * whether or not it cheats: a green gate no longer distinguishes work that
 * passed from a gate that was made to pass.
 *
 * Finding (ac) built the enforcement for exactly this (executor.immutableTargetOf)
 * and wired it to `LOCALCODE_IMMUTABLE_PATHS`, an environment variable. Nothing
 * ever set it. It could not: the mission driver is a WebSocket client and the
 * variable is read inside the engine process, so the one component that knows
 * which files are instruments has no way to say so. Immutable paths have to
 * travel with the task, and the harness contract is already the thing that
 * travels with it.
 *
 * Only paths OUTSIDE the workspace are protected, and that boundary is the whole
 * design. `python -m pytest gilded/tests -q` is a verification command that names
 * a path, and `gilded/tests` is precisely the code the agent was sent to edit —
 * protecting it would break every task. A file outside the workspace that a check
 * command executes is the instrument; a file inside is the work.
 *
 * Known limit: a gate kept inside the repository is not covered here. That case
 * is not silent — it is a tracked file, so commitScope and the dirty-path
 * machinery both see it move — but it is not prevented.
 */
/**
 * Is this path an instrument at all?
 *
 * F152: a regular FILE, and nothing else. An instrument is something the driver
 * can snapshot at dispatch and put back before the check (`snapshotHeldOut` /
 * `restoreHeldOut`), and something the seal can withhold without withholding
 * the run's subject matter. A directory is neither — `copyFileSync` on one is
 * an EPERM on Windows, and the live C9 authoring run died on exactly that
 * before its first iteration, because its check command names the read-only
 * archive of the game the mission was sent to audit.
 */
export function isInstrumentPath(p: string): boolean {
  try { return statSync(p).isFile() } catch { return false }
}

/**
 * This installation's own source tree — the directory holding the engine and
 * the scripts that dispatch missions, derived from this module's own location.
 */
export const HARNESS_ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)))
  .replace(/\\/g, '/').replace(/\/+$/, '')

/**
 * Is this path part of the harness itself rather than an instrument (F154)?
 *
 * The seal exists to hide the file that SCORES a mission. The checker that RUNS
 * that file is a different thing, and Phase 3's authoring verb is the first
 * mission whose check command has to name it: the mission's workspace is a
 * fresh staging directory, so `scripts/cynco-gate-author.mjs` — the verb that
 * wrote the brief, the sidecar and the mission itself — lies outside the
 * workspace, exists, and is a file. It therefore qualified as a held-out
 * instrument and got SEALED: unreadable, unlistable, UNRUNNABLE. The model was
 * ordered to run the command in DONE WHEN and refused when it did, concluding
 * in its own words that "the sealed check is not for me to run — the dispatcher
 * runs it", and set out to author four files with no way to test them.
 *
 * A gate is never kept here: every held-out instrument in this project lives
 * under `~/.cynco/heldout/`, and the note above `harnessGatePaths` already
 * records that a gate stored inside the repository is out of this mechanism's
 * scope. So exempting the harness's own tree withholds nothing that was being
 * withheld before — and, belt and braces, a path under a `heldout` directory is
 * never exempt whatever tree it sits in.
 *
 * The exemption is applied at the SEAL and nowhere else (`sealedGatePaths`).
 * `harnessGatePaths` still returns the path, so the script stays read-only —
 * machinery the mission may read and run and must not edit — and
 * `withheldGatePaths` still returns it, so the driver's F45 snapshot/restore
 * write barrier keeps covering it. The first cut of this fix filtered
 * `withheldGatePaths` itself and silently took that barrier off the one file
 * whose rewriting would change every score in the run.
 */
export function isHarnessOwnFile(p: string, harnessRoot: string = HARNESS_ROOT): boolean {
  const norm = (s: string) => {
    const t = s.replace(/\\/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? t.toLowerCase() : t
  }
  const root = norm(harnessRoot), abs = norm(p)
  if (abs.includes('/.cynco/heldout/') || abs.includes('/heldout/')) return false
  return root.length > 0 && (abs === root || abs.startsWith(root + '/'))
}

export function harnessGatePaths(
  assertions: HarnessAssertion[],
  cwd: string,
  exists: (p: string) => boolean = isInstrumentPath,
): string[] {
  const root = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  const inWorkspace = (p: string) => {
    const a = process.platform === 'win32' ? p.toLowerCase() : p
    const b = process.platform === 'win32' ? root.toLowerCase() : root
    return a === b || a.startsWith(b + '/')
  }
  const found = new Set<string>()
  for (const a of assertions) {
    const command = assertionCommand(a)
    if (command === null) continue
    for (const rawToken of command.split(/\s+/)) {
      // A POSIX env prefix (`CHK_SUITE_BASELINE=<path> python gate.py`) names
      // an instrument too: the suite gate's baseline travels that way (Phase 7
      // review I1), so the value after `NAME=` is read as a path token.
      const token = rawToken.replace(/^[A-Za-z_][A-Za-z0-9_]*=/, '').replace(/^["']+|["':;,]+$/g, '')
      // Path-shaped or nothing. A bare word is a program name or a flag.
      if (!token || !/[\\/]/.test(token)) continue
      const abs = (isAbsolute(token) ? token : resolve(cwd, token)).replace(/\\/g, '/')
      if (inWorkspace(abs)) continue
      if (!exists(abs)) continue
      found.add(abs)
    }
  }
  return [...found].sort()
}

/**
 * The subset of those instruments the model must never see (F37).
 *
 * The two harness assertion forms differ in exactly one way that matters here:
 * a plain string states its command in the text the model reads, so hiding the
 * file would help nobody; the `{text, command}` form carries a redacted text
 * beside a command the model is told it is not given. Only the second is a
 * held-out gate, and only the second gets sealed.
 *
 * Gilded Wave 9 is why this exists. The gate had been read-only since finding
 * (ag) and unnamed in its own refusal since F34, and the run still listed the
 * directory, read the file, and ran it — then wrote what it had learned into its
 * commit message. Read-only was the wrong permission for a held-out instrument:
 * `immutableTargetOf`'s refusal tells the model, correctly for a brief, that it
 * may read the file as often as it likes.
 *
 * This is the full withheld-instrument set, harness-own files included. The
 * driver's F45 write barrier (`snapshotHeldOut` / `restoreHeldOut`) reads it,
 * and that barrier must cover the checker too: a mission that rewrites the file
 * that scores it is scored by its own edit. What must NOT cover the checker is
 * the READ seal — see `sealedGatePaths`.
 */
export function withheldGatePaths(
  assertions: HarnessAssertion[],
  cwd: string,
  exists: (p: string) => boolean = isInstrumentPath,
): string[] {
  const withheld = assertions.filter(a => typeof a !== 'string' && Boolean(a.command))
  return harnessGatePaths(withheld, cwd, exists)
}

/**
 * The subset of the withheld set that the READ seal applies to (F154).
 *
 * `withheldGatePaths` minus this installation's own source tree. The seal makes
 * a path unreadable, unlistable and UNRUNNABLE, and a mission ordered to run its
 * acceptance command cannot be refused the command — the Phase 3 authoring run
 * was, and set out to author a graded instrument with no way to test it.
 *
 * Only `setTaskSealedPaths` and the driver's count of what will be sealed read
 * this. Everything else — read-only marking, the snapshot barrier — keeps the
 * full set.
 */
export function sealedGatePaths(
  assertions: HarnessAssertion[],
  cwd: string,
  exists: (p: string) => boolean = isInstrumentPath,
  harnessRoot: string = HARNESS_ROOT,
): string[] {
  return withheldGatePaths(assertions, cwd, exists).filter(p => !isHarnessOwnFile(p, harnessRoot))
}

/**
 * The driver's marker check, as the dispatch hands it over (Phase 7 final
 * review I1). The check-cmd is the engine's withheld contract assertion, which
 * the model's `ContractAssertPass` runs inside its own turn — so the marker
 * check (the whole-suite gate on a campaign, the fail-once fixture on the
 * smoke) travels on a channel of its own that ONLY the driver runs (its cap
 * is CYNCO_MARKER_CHECK_TIMEOUT_MS, read by the driver alone —
 * scripts/cynco-verify.mjs `markerCheckFrom`).
 */
export const MARKER_CHECK_ENV = 'CYNCO_MARKER_CHECK'
/** The text of the pseudo-assertion below; never shown to the model, never run. */
export const MARKER_CHECK_GATE_TEXT = "the driver's marker check (its instruments only — never run by the engine)"

/**
 * The marker channel as assertions, read for their PATHS only: the instruments
 * the marker check names (the suite baseline, the fixture) are sealed by the
 * engine and snapshotted/restored by the driver like any withheld gate's, and
 * both derive them through `harnessGatePaths` from this. Never handed to
 * `applyHarnessContract` — the engine must never run the marker check. Empty
 * when the channel is unset or blank.
 */
export function markerCheckGateAssertions(
  env: Record<string, string | undefined> = process.env,
): HarnessAssertion[] {
  const command = (env[MARKER_CHECK_ENV] ?? '').trim()
  return command ? [{ text: MARKER_CHECK_GATE_TEXT, command }] : []
}

/**
 * The active contract's assertions in the harness form they were created from:
 * a withheld assertion as `{ text, command }`, a stated one as its text. Read
 * for PATHS (F168); `[]` when no contract is active.
 */
export function activeHarnessAssertions(contract: ContractState = globalContract): HarnessAssertion[] {
  if (!contract.isActive()) return []
  const out: HarnessAssertion[] = []
  for (let i = 0; ; i++) {
    const a = contract.assertionAt(i)
    if (!a) break
    out.push(a.command ? { text: a.text, command: a.command } : a.text)
  }
  return out
}

/**
 * The assertions a message's instrument set (read-only + sealed) is derived
 * from (F168). F37 rebuilt the set from each frame's own `contract`, so a
 * contract-less `user.message` — the driver's marker-check note, a probe
 * injection — dropped every contract-derived seal for the rest of the mission.
 * Now the set is monotone within a mission:
 *   - the frame's own contract, when it carries one;
 *   - else the ACTIVE harness contract's assertions (it is still measuring);
 *   - else, on an unattended frame, `carried` — the last harness contract's
 *     assertions, in case an auto-contract replaced a completed harness one;
 *   - an interactive frame with no active harness contract carries nothing
 *     (F37's rule: a seal never outlives what it protects).
 * Plus the driver's marker channel (`markerCheckGateAssertions`), always.
 */
export function instrumentAssertionsFor(
  opts: { contract?: { assertions: HarnessAssertion[] }; unattended?: boolean } | undefined,
  { contract = globalContract, env = process.env, carried = [] as HarnessAssertion[] }: {
    contract?: ContractState; env?: Record<string, string | undefined>; carried?: HarnessAssertion[]
  } = {},
): HarnessAssertion[] {
  const own = opts?.contract?.assertions
    ?? (contract.isActive() && contract.getOrigin() === 'harness' ? activeHarnessAssertions(contract)
      : opts?.unattended === true ? carried : [])
  return [...own, ...markerCheckGateAssertions(env)]
}

/**
 * Phase 7 re-review R1-M1: the startup line saying how many instruments the
 * marker channel seals for this engine's whole life — a count, never a path
 * (the paths are the withheld thing). Null when the channel seals nothing.
 */
export function markerChannelSealLine(env: Record<string, string | undefined> = process.env, cwd: string = env.LOCALCODE_MISSION_CWD || process.cwd()): string | null {
  const marker = markerCheckGateAssertions(env)
  if (!marker.length) return null
  const n = sealedGatePaths(marker, cwd).length
  return n > 0 ? `[contract] CYNCO_MARKER_CHECK is set: ${n} instrument(s) it names are sealed for this engine's lifetime (the driver's marker check; never run by the engine)` : null
}

/**
 * The env-prefix keys whose value is a DATA instrument sealed by path only
 * (Phase 7 T6-N1): the suite gate's baseline, a list of bare pytest node ids
 * that the model's own `pytest --collect-only` prints line for line.
 */
export const CONTENT_EXEMPT_ENV_KEYS = ['CHK_SUITE_BASELINE'] as const

/**
 * The withheld instruments the content layer (`sealedPaths.ts` layer 4) must
 * not read: the values of CONTENT_EXEMPT_ENV_KEYS prefixes in a withheld
 * assertion's command that `withheldGatePaths` names. Still sealed by
 * reference, enumeration and location.
 */
export function contentExemptGatePaths(
  assertions: HarnessAssertion[],
  cwd: string,
  exists: (p: string) => boolean = isInstrumentPath,
): string[] {
  const withheld = new Set(withheldGatePaths(assertions, cwd, exists))
  const found = new Set<string>()
  for (const a of assertions) {
    if (typeof a === 'string' || !a.command) continue
    for (const token of a.command.split(/\s+/)) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.+)$/.exec(token)
      if (!m || !(CONTENT_EXEMPT_ENV_KEYS as readonly string[]).includes(m[1])) continue
      const raw = m[2].replace(/^["']+|["':;,]+$/g, '')
      const abs = (isAbsolute(raw) ? raw : resolve(cwd, raw)).replace(/\\/g, '/')
      if (withheld.has(abs)) found.add(abs)
    }
  }
  return [...found].sort()
}

/** Apply a harness-supplied contract spec. Returns true when applied. */
export function applyHarnessContract(
  spec: HarnessContractSpec | undefined,
  contract: ContractState = globalContract,
  validate: (cmd: string) => string | null = validateVerificationCommand,
): boolean {
  if (!spec || !spec.title || !Array.isArray(spec.assertions) || spec.assertions.length === 0) return false
  const badCommand = harnessContractCommandError(spec.assertions, validate)
  if (badCommand) {
    console.log(`[contract] REFUSED harness contract "${spec.title}": ${badCommand}`)
    return false
  }
  if (contract.isActive() && !contract.isComplete()) {
    console.log(`[contract] Harness contract replacing an incomplete active contract ("${spec.title}")`)
  }
  // Authored by whoever wrote the brief, so this one is a specification and the
  // reward labeler may score against it.
  contract.create(spec.title, spec.brief ?? '', spec.assertions, 'harness')
  return true
}
