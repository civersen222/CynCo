// What a real task run showed, and the page that says it (scripts/one-task/real-task.mjs). Pure functions over what
// was collected: the forwarder's record, the transcript, what the command printed, the grader's lines.
import { harnessUserMessages, toolCalls } from '../evaluate.mjs'
import { CHAT_PATH, toolResultCount } from '../stand-in-server.mjs'
import { redact } from './commands.mjs'

const isChat = (r) => r?.listener === 'meter' && r.method === 'POST' && r.path === CHAT_PATH
/** `OpenAICompatProvider.send` (engine/providers/openaiCompat.ts) logs: "[openai-compat] server refuses the thinking-off template kwargs {...}: thinking stays as the server has it for this session (...)". */
const THINKING_OFF_REFUSED = '[openai-compat] server refuses the thinking-off template kwargs'
/** `compactNow` (engine/bridge/conversationLoop.ts) logs these two; no event of the transcript tells of a compaction. */
const COMPACTED = /^\[compact\] .*: → \d+ tokens \(/gm
const COMPACTION_FAILED = /^\[compact\] .* compaction failed: /gm

const count = (text, pattern) => (text.match(pattern) ?? []).length

/**
 * @param {object} run
 * @param {(object|null)[]} run.requests    the forwarder's record, one object a line
 * @param {(object|null)[]} run.transcript  the transcript's lines
 * @param {string} run.task
 * @param {string} run.stdout
 * @param {string} run.stderr
 * @param {boolean} [run.limitReached]      the command was ended at the task's own limit, from outside
 */
export function realRunFacts({ requests, transcript, task, stdout, stderr, limitReached = false }) {
  const chats = requests.filter(isChat)
  const statusOf = new Map(requests.filter(r => r?.answerTo !== undefined && r.status !== undefined).map(r => [r.answerTo, r.status]))
  const statuses = {}
  for (const r of chats) if (statusOf.has(r.n)) statuses[statusOf.get(r.n)] = (statuses[statusOf.get(r.n)] ?? 0) + 1
  const answered = Object.values(statuses).reduce((a, b) => a + b, 0)
  const end = transcript.filter(l => l?.type === 'one-task.end').at(-1)
  return {
    chatRequests: chats.length,
    temperatures: chats.map(r => r.body?.temperature ?? null),
    maxTokens: chats.map(r => r.body?.max_tokens ?? null),
    tools: [...new Set(chats.flatMap(r => (r.body?.tools ?? []).map(t => t?.function?.name)))].sort(),
    harnessUserMessages: harnessUserMessages(chats, task),
    reasoningSentBack: chats.some(r => (r.body?.messages ?? []).some(m => m?.role === 'assistant' && (m.reasoning_content || m.reasoning))),
    toolCalls: toolCalls(transcript).map(c => `${c.tool}: ${c.ended}`),
    thinkingOffRefused: `${stdout}\n${stderr}`.includes(THINKING_OFF_REFUSED),
    compactions: count(stdout, COMPACTED),
    compactionsFailed: count(stdout, COMPACTION_FAILED),
    answers: { statuses, not200: answered - (statuses[200] ?? 0), unanswered: chats.length - answered },
    ended: !end ? 'no end line'
      : end.exitCode === 0 ? 'finished'
        : limitReached || /^time limit of /.test(end.reason ?? '') ? 'stopped at the limit'
          : `ended without finishing: ${end.reason}`,
  }
}

/** The verdict of the task's own checks. One that could not be called leaves the run not graded, whatever the others say. */
export function grade(lines) {
  const passed = lines.filter(l => l.ok === true).length
  const failed = lines.filter(l => l.ok === false).length
  const notCallable = lines.length - passed - failed
  return { verdict: lines.length === 0 || notCallable > 0 ? 'not graded' : failed > 0 ? 'failed' : 'passed', passed, failed, notCallable, names: lines }
}

/** Which collected files may be kept: none that holds the key. */
export function keepOrDrop(files, key) {
  const holds = (name) => key !== '' && files[name].includes(key)
  const names = Object.keys(files)
  return { kept: names.filter(n => !holds(n)), dropped: names.filter(holds) }
}

/**
 * Whether a rehearsal passed. `run`: the steps, `leftovers` ({ looked, found, kept? }), the run command's exit code, the
 * forwarder's record, `toolSteps` (how many tool calls the stand-in's script makes before its final answer), the
 * grade, `gradeError` (the grader itself did not work) and `testNames` (the test functions of the task's files).
 * It never shows that the grader can say "passed": no solved copy of a task is made for that.
 */
export function rehearsalVerdict(run) {
  const checks = []
  const check = (name, fault) => checks.push({ name, ok: fault === null, fault })
  const named = (steps) => steps.map(s => s.name).join(', ')

  const notRun = run.steps.filter(s => s.state === 'failed' || s.state === 'skipped')
  check('every step ran', notRun.length ? `not these: ${named(notRun)}` : null)
  const notUndone = run.steps.filter(s => s.undo === 'failed')
  check('every undo ran', notUndone.length ? `not of these: ${named(notUndone)}` : null)
  check('nothing of the run is left on the second machine',
    !run.leftovers.looked ? 'it could not be looked at' : run.leftovers.found.length || run.leftovers.kept
      ? [...run.leftovers.found, ...(run.leftovers.kept ? [`the logs, on purpose, because they could not be brought back (${run.leftovers.kept.logs})`] : [])].join(', ') : null)
  check('CynCo exited 0', run.exitCode === 0 ? null : `it exited ${run.exitCode}`)

  const answered = new Set(run.requests.filter(r => r?.status === 200).map(r => r.answerTo))
  const last = run.requests.some(r => isChat(r) && toolResultCount(r.body) >= run.toolSteps && answered.has(r.n))
  check('the stand-in\'s script was played to its end through the tunnel', last ? null : `no answered request carried ${run.toolSteps} tool results`)

  const reported = new Set((run.grade?.names ?? []).map(l => l.name))
  const unreported = run.testNames.filter(n => !reported.has(n))
  check('the grader called every test function and the task\'s checks said failed',
    run.gradeError ? `the grader did not work: ${run.gradeError}`
      : unreported.length ? `nothing was said of ${unreported.join(', ')}`
        : run.grade?.verdict !== 'failed' ? `the verdict is "${run.grade?.verdict ?? 'none'}"` : null)
  return { ok: checks.every(c => c.ok), checks }
}

const MESSAGES_SHOWN = 10
const oneLine = (text, most) => { const t = String(text).replace(/\s+/g, ' ').trim(); return t.length > most ? `${t.slice(0, most)}...` : t }
const minutesOf = (n) => `${n} minute${n === 1 ? '' : 's'}`
const yesNo = (v) => v === true ? 'yes' : v === false ? 'no' : v
/** A list as its different values and how often each came, in the order they first came. */
function tally(list) {
  const counts = new Map()
  for (const v of list ?? []) counts.set(v, (counts.get(v) ?? 0) + 1)
  return [...counts].map(([v, n]) => `${v} x${n}`).join(', ') || 'none'
}

/** The facts beside the stand-in's: the name, what this run showed (null when a real run does not measure it), the baseline's. */
function factRows(f, b) {
  return [
    ['model calls', f?.chatRequests, b.scriptedRequests + b.unscriptedRequests],
    ['temperature', f && tally(f.temperatures), tally([...b.temperatures, ...b.unscriptedTemperatures])],
    ['longest reply allowed (tokens)', f && tally(f.maxTokens), tally([...b.maxTokens, ...b.unscriptedMaxTokens])],
    ['tools sent', f?.tools.length, b.tools.length],
    ['tool calls and how each ended', f && tally(f.toolCalls), tally(b.toolCalls)],
    ['messages the harness added', f?.harnessUserMessages.length, b.harnessUserMessages],
    ['earlier reasoning sent back', f?.reasoningSentBack, b.reasoningSentBack],
    ['whether the embedding address is asked', null, b.embeddingsAsked],
    ['the call that starts a background process', null, b.backgroundCall],
    ['processes left after the run', null, tally(b.leftAfterRun)],
  ].map(([name, here, there]) => `| ${name} | ${here === null || here === undefined ? 'not measured on a real run' : yesNo(here)} | ${yesNo(there)} |`)
}

/**
 * The run as one page of plain words. `facts` and `grade` are null when the run did not get that far. `leftovers`:
 * { looked, found, commands, kept? } (`commands` remove what Docker keeps; `kept`, { logs, scratch }: the logs that
 * could not be brought back); `minutes`: { task, whole }; `rehearsal`: its
 * verdict; `newFiles`: what is in the task's folder and was not before the run, or null; `gradeError` and `notes`:
 * more that the owner should read. Everything passes through `redact` with `key`, as the last thing done.
 */
export function summaryPage({ mode, steps, facts, grade: graded, baseline, leftovers, dropped, minutes, key = '', rehearsal = null, newFiles = null, gradeError = null, notes = [] }) {
  const failed = steps.find(s => s.state === 'failed')
  const title = mode === 'rehearse' ? `Rehearsal ${rehearsal?.ok ? 'passed' : 'failed'}`
    : failed ? `Stopped at ${failed.name}`
      : facts?.ended === 'finished' ? 'Finished'
        : `CynCo did not finish: ${facts?.ended ?? 'nothing was collected'}`

  const broke = [
    ...steps.filter(s => s.fault).map(s => `${s.name}: ${oneLine(s.fault, 400)}`),
    ...(gradeError ? [`the grader: ${oneLine(gradeError, 400)}`] : []),
    ...(facts?.ended === 'no end line' ? ['CynCo was ended before it was done: its last transcript line was never written, and the full message list is only in that line.'] : []),
    ...(facts?.ended.startsWith('ended without finishing') ? [`CynCo ${oneLine(facts.ended, 400)}`] : []),
    ...(facts && facts.answers.not200 + facts.answers.unanswered > 0
      ? [`${facts.answers.not200 + facts.answers.unanswered} of ${facts.chatRequests} model calls were not answered with 200 (${tallyOf(facts.answers)}).`] : []),
    ...(facts?.thinkingOffRefused ? ['The model server refused the settings that turn thinking off; CynCo asked again without them.'] : []),
    ...(facts?.compactionsFailed ? [`${facts.compactionsFailed} compaction${facts.compactionsFailed === 1 ? '' : 's'} of the conversation failed.`] : []),
    ...(dropped.length ? [`Not kept, because the key was in it: ${dropped.join(', ')}.`] : []),
    ...(newFiles?.length ? [`New in the task's folder after the run (CynCo's own files would be a fault, the model's are its work): ${oneLine(newFiles.slice(0, 20).join(', '), 600)}${newFiles.length > 20 ? ` and ${newFiles.length - 20} more` : ''}.`] : []),
  ]
  const said = facts?.harnessUserMessages ?? []
  const verdict = graded ? { passed: '**Passed**', failed: '**Failed**', 'not graded': 'Not graded' }[graded.verdict] : 'Not graded'

  return redact([
    `# ${title}`,
    '',
    ...(mode === 'rehearse' ? ['A rehearsal: no model and no graphics card. A stand-in played a fixed script in the model\'s place, so the task is not solved and its checks must say so.', ''] : []),
    ...(failed ? [`It got as far as ${failed.name}: ${oneLine(failed.fault, 400)}`, ''] : []),
    `${verdict}${graded?.names.length ? ` (${graded.passed} passed, ${graded.failed} failed, ${graded.notCallable} could not be called)` : ''}: graded by the task's own checks, called directly; the official runner needs the internet.`
      + (facts?.ended === 'stopped at the limit' ? ' CynCo was still working at its limit: the board counts a run at the limit as failed.' : ''),
    ...(graded?.names ?? []).slice(0, 20).map(l => `- ${l.name}: ${l.ok === true ? 'passed' : l.ok === false ? 'failed' : 'not called'}${l.error ? ` (${oneLine(l.error, 200)})` : ''}`),
    '',
    `${minutesOf(minutes.task)} on the task, ${minutesOf(minutes.whole)} in all, ${facts?.chatRequests ?? 0} model calls, ${facts?.compactions ?? 0} compactions of the conversation.`,
    '',
    ...(rehearsal ? ['## What a rehearsal must show', '', ...rehearsal.checks.map(c => c.ok ? `- ok: ${c.name}` : `- **FAILED**: ${c.name}: ${c.fault}`), ''] : []),
    '## What broke, and what to look at',
    '',
    ...(broke.length ? broke.map(b => `- ${b}`) : ['- nothing that was looked for']),
    '',
    '## Measured',
    '',
    '| Fact | This run | The stand-in model on CI |',
    '|---|---|---|',
    ...factRows(facts, baseline.facts),
    '',
    ...(said.length ? ['What the harness said to the model by itself:', '',
      ...said.slice(0, MESSAGES_SHOWN).map(t => `- "${oneLine(t, 200)}"`),
      ...(said.length > MESSAGES_SHOWN ? [`- and ${said.length - MESSAGES_SHOWN} more, in the forwarder's record`] : []), ''] : []),
    '## How this differs from the board',
    '',
    facts?.reasoningSentBack
      ? '- Earlier reasoning was sent back to the model here, because llama-server says its template takes it; on the board\'s meter it would not be.'
      : '- No earlier reasoning was sent back in this run. To llama-server it can be, because it says its template takes it; on the board\'s meter it would not be.',
    '- CynCo stops itself 30 seconds before the task\'s limit here, so that its last line is written; the board ends it at the limit.',
    '',
    '## Left on the second machine',
    '',
    ...(!leftovers.looked ? ['- It could not be looked at whether anything of the run is left there.'] : []),
    ...(leftovers.found.length ? leftovers.found.map(f => `- still there: ${f}`) : leftovers.looked && !leftovers.kept ? ['- No container, scratch folder or socket file of the run.'] : []),
    ...(leftovers.kept ? [`- left there on purpose: ${leftovers.kept.logs}, because the run's logs could not be brought back to this PC. They were not searched for the model server's key, which ended with that server. The next run refuses until they are gone; this removes them: \`rm -rf ${leftovers.kept.scratch}\``] : []),
    ...(leftovers.commands.length ? [`- Docker's cached images. These two remove them: ${leftovers.commands.map(c => `\`${c}\``).join(' and ')} (the second clears Docker's whole build cache there).`] : []),
    ...(notes.length ? ['', ...notes.map(n => `- ${n}`)] : []),
    '',
  ].join('\n'), key)
}

const tallyOf = ({ statuses, unanswered }) => [
  ...Object.entries(statuses).filter(([s]) => s !== '200').map(([s, n]) => `${s} x${n}`), ...(unanswered ? [`no answer x${unanswered}`] : []),
].join(', ')
