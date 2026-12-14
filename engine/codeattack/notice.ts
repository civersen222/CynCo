/**
 * engine/codeattack/notice.ts: the one notice a code attack leaves (engine/notices.ts, `postNotice`).
 *
 * Shown first, each with the file and line, the claim, the assertion that failed and the start of its
 * test, so the reader can judge whether the assertion proves anything; then what was claimed and not
 * shown, one line each; then what was not taken and what was left out. It asks nothing. A run that
 * claimed nothing and was not stopped has nothing to say and leaves no notice.
 */
import { NOTICE_BODY_MAX, NOTICE_TITLE_MAX } from '../notices.js'
import type { NoticeInput } from '../notices.js'
import { oneLine } from './claims.js'
import type { Proof } from './prove.js'
import { PAST_CAP, type Target } from './target.js'
import type { TakenClaims } from './claims.js'

export const NOTICE_FROM = 'code attack'
/** One notice a pinned commit: a run again at the same commit renews it. */
export const noticeIdOf = (pinned: string): string => `codeattack-${pinned.slice(0, 12)}`

const TEST_SHOWN_CHARS = 1_500
const LEFT_OUT_NAMED = 10

const WORDS: Record<Proof['verdict'], string> = {
  shown: 'shown', passed: 'its test passed on today\'s code', error: 'its test failed with an error that is not an assertion',
  'load-error': 'its test did not load', timeout: 'its test ran past its cap and was ended', 'no-report': 'its test left no usable report',
  'not-run': 'its test was not run', screened: 'its test was refused before it ran',
}

export interface AttackSummary {
  target: Target
  /** How the model's run ended: null when it ended well, else why not (a timeout, the turn cap, a refusal). */
  modelEnd: string | null
  /** The run was stopped and nothing of it was used: the reason. */
  stopped: string | null
  /** Files the model wrote outside its place, which were removed before any test ran. */
  strayRemoved: string[]
  taken: TakenClaims | null
  proofs: Proof[]
  /** The text of each shown claim's test, by claim id, read before the clone was removed. */
  testText: Record<string, string>
}

/** The notice, or null when there is nothing to say. */
export function attackNotice(s: AttackSummary): NoticeInput | null {
  const shown = s.proofs.filter(p => p.verdict === 'shown')
  const notShown = s.proofs.filter(p => p.verdict !== 'shown')
  const dropped = s.taken?.dropped ?? []
  const claimed = s.proofs.length + dropped.length + (s.taken?.overCap ?? 0)
  if (s.stopped === null && claimed === 0) return null
  const at = s.target.pinned.slice(0, 12)
  const title = s.stopped !== null
    ? `Code attack at ${at}: stopped, nothing of it used`
    : `Code attack at ${at}: ${shown.length} shown, ${claimed - shown.length} not shown`
  const lines: string[] = []
  lines.push(`The code attack read ${s.target.files.length} changed file(s) of ${s.target.commits} commit(s) on main, at commit ${at}, in a throwaway clone that is removed now. The model had no shell and no web tool; the harness ran each claim's one test inside the box of unattended runs.`)
  if (s.stopped !== null) {
    lines.push('', `STOPPED: ${oneLine(s.stopped, 400)}. No claim of this run was tested.`)
  }
  if (s.modelEnd !== null && s.stopped === null) lines.push('', `The model's run did not end well (${oneLine(s.modelEnd, 300)}); what it had written was taken all the same.`)
  if (s.strayRemoved.length > 0) {
    lines.push('', `The model wrote ${s.strayRemoved.length} file(s) outside its place, which were removed before any test ran: ${s.strayRemoved.slice(0, LEFT_OUT_NAMED).map(p => oneLine(p, 120)).join(', ')}${s.strayRemoved.length > LEFT_OUT_NAMED ? ', ...' : ''}.`)
  }
  if (shown.length > 0) {
    lines.push('', 'SHOWN: the claim\'s test failed on today\'s code by its own assertion. That shows the code does not do what the test expects; whether the expectation is the right one is yours to judge from the test below.')
    for (const p of shown) {
      lines.push('', `${p.claim.id}  ${p.claim.file}:${p.claim.line}`)
      lines.push(`  Attacker controls: ${p.claim.attacker}`)
      lines.push(`  Goes wrong: ${p.claim.wrong}`)
      lines.push(`  Failed: ${p.detail}${p.test ? ` (in "${p.test}")` : ''}`)
      const text = s.testText[p.claim.id]
      if (text !== undefined) {
        const cut = text.length > TEST_SHOWN_CHARS ? `${text.slice(0, TEST_SHOWN_CHARS)}\n...` : text
        lines.push(`  The test (${p.claim.test}, written by the model, kept only here):`)
        for (const l of cut.replace(/\r\n/g, '\n').split('\n')) lines.push(`  | ${l}`)
      }
    }
  }
  if (notShown.length > 0 || dropped.length > 0 || (s.taken?.overCap ?? 0) > 0) {
    lines.push('', 'CLAIMED, NOT SHOWN:')
    for (const p of notShown) lines.push(`- ${p.claim.id} ${p.claim.file}:${p.claim.line}: ${oneLine(p.claim.wrong, 160)} (${WORDS[p.verdict]}: ${oneLine(p.detail, 200)})`)
    for (const d of dropped) lines.push(`- claim ${d.place} was not taken: it ${oneLine(d.why, 200)}`)
    if ((s.taken?.overCap ?? 0) > 0) lines.push(`- ${s.taken!.overCap} more claim(s) past the cap were not looked at`)
  }
  if (s.taken?.refused && s.stopped === null) lines.push('', `The claims could not be taken: ${oneLine(s.taken.refused, 300)}.`)
  if (s.target.leftOut.length > 0) {
    lines.push('', `LEFT OUT: ${s.target.leftOut.length} changed file(s) were not given to the model:`)
    const byWhy = new Map<string, number>()
    for (const l of s.target.leftOut) if (l.why !== PAST_CAP) byWhy.set(l.why, (byWhy.get(l.why) ?? 0) + 1)
    for (const [why, n] of [...byWhy].sort((a, b) => b[1] - a[1])) lines.push(`- ${n}: ${why}`)
    const capped = s.target.leftOut.filter(l => l.why === PAST_CAP)
    if (capped.length > 0) {
      lines.push(`- ${capped.length} code file(s) ${PAST_CAP}: ${capped.slice(0, LEFT_OUT_NAMED * 3).map(l => oneLine(l.path, 160)).join(', ')}${capped.length > LEFT_OUT_NAMED * 3 ? ', ...' : ''}`)
    }
  }
  let body = lines.join('\n')
  if (body.length > NOTICE_BODY_MAX) body = `${body.slice(0, NOTICE_BODY_MAX - 40)}\n... (cut at the notice's size)`
  return { id: noticeIdOf(s.target.pinned), from: NOTICE_FROM, title: oneLine(title, NOTICE_TITLE_MAX), body }
}
