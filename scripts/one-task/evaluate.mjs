// What a one-task run in the container must do, and what is measured of it. Pure functions: everything they
// read is handed to them (scripts/one-task/container-check.mjs gathers it), so each rule is tested with
// hand-made records in scripts/__tests__/one-task-evaluate.test.mjs.
//
//   must      a rule that fails the check when it does not hold
//   compared  facts that should be the same on every run; baseline.json holds them as last recorded, and a
//             difference fails the check until the pull request that meant it updates that file
//   noted     numbers that move from run to run (times, counts that depend on them): written down, never compared
import { CHAT_PATH, callId } from './stand-in-server.mjs'

/**
 * What `bootstrapRemote` (engine/bootstrapProvider.ts) asks the server once, before the first model call, and
 * goes on without: the model list and llama-server's own properties. The meter answers 404 to both. Every other
 * request that is not a chat request fails the check.
 */
export const START_UP_READS = ['GET /v1/models', 'GET /props']

/** A background call that answered in less than this came back by itself; one held by its pipes takes its limit. */
export const PROMPT_ANSWER_MS = 10_000

const isChat = (r) => r.listener === 'meter' && r.method === 'POST' && r.path === CHAT_PATH
export const textOf = (content) => typeof content === 'string'
  ? content
  : Array.isArray(content) ? content.map(c => c?.text ?? '').join('') : ''

/** The user messages the harness added itself, each once; two that differ only in a number are one. */
export function harnessUserMessages(chats, task) {
  const seen = new Map()
  for (const r of chats) {
    for (const m of r.body?.messages ?? []) {
      if (m?.role !== 'user') continue
      const text = textOf(m.content)
      if (text.includes(task.trim())) continue
      const shape = text.replace(/\d+/g, '#')
      if (!seen.has(shape)) seen.set(shape, text)
    }
  }
  return [...seen.values()]
}

/** How each tool call ended, in order, and how long it took, from the transcript's events. */
export function toolCalls(transcript) {
  const calls = []
  for (const line of transcript) {
    const e = line?.type === 'event' ? line.event : null
    if (e?.type === 'tool.start') calls.push({ id: e.toolId, tool: e.toolName, from: Date.parse(line.at), ms: null, ended: 'never answered' })
    if (e?.type === 'tool.complete') {
      const call = calls.find(c => c.id === e.toolId && c.ms === null)
      if (call) Object.assign(call, { ms: Date.parse(line.at) - call.from, ended: e.isError ? 'error' : 'ok' })
    }
  }
  return calls
}

/** The transcript's lines, parsed; one that is not a JSON object is null. */
export function parseTranscript(text) {
  return text.split('\n').filter(l => l.trim()).map((l) => {
    try {
      const v = JSON.parse(l)
      return v !== null && typeof v === 'object' ? v : null
    } catch {
      return null
    }
  })
}

/** The tool result of one call as the model was sent it in a later request, or null when none carried it. */
function resultSentBack(chats, id) {
  for (const r of chats) {
    const m = (r.body?.messages ?? []).find(x => x?.role === 'tool' && x.tool_call_id === id)
    if (m) return textOf(m.content)
  }
  return null
}

/** What differs between the files a run was expected to leave and the ones it left, one sentence each. */
function folderFaults(folder, expected) {
  const faults = []
  for (const path of Object.keys(folder).sort()) {
    if (!(path in expected)) faults.push(`${path} is not one of the seeded or scripted files`)
    else if (folder[path].trim() !== expected[path].trim()) faults.push(`${path} does not hold what it should`)
  }
  for (const path of Object.keys(expected).sort()) if (!(path in folder)) faults.push(`${path} is missing`)
  return faults
}

/**
 * @param {object} run
 * @param {object[]} run.requests       what the stand-in recorded (`startStandIn`)
 * @param {string} run.transcriptText   the transcript as it was written
 * @param {Record<string, string>} run.folder    the task's folder after the run: path to text, an empty folder as `name/`
 * @param {Record<string, string>} run.expected  the same for the seeded files and the ones the script writes
 * @param {{command: string}[]} run.leftover     processes the run started that were still there after it ended
 * @param {string} run.background       the command line of the background process, as the process list shows it
 * @param {number} run.backgroundStep   the script's step that started it
 * @param {number|null} run.exitCode
 * @param {{step: number, line: string}} run.grep  the script's Grep step, and the line its answer must hold
 * @param {Record<string, string>} run.output      what the command printed, by name (stdout, stderr)
 * @param {Record<string, string>|null} run.home   every file under the run's CynCo home, path to text; null when there is none
 * @param {{bare: object|null, launcher: object|null}} run.traps  what the probe saw in a folder with the two traps
 *   (`{env, preloaded}`), started without and with the launcher's flags; null when it did not answer
 * @param {string} run.key              the dummy key
 * @param {string} run.task             the task's text
 */
export function evaluate(run) {
  const chats = run.requests.filter(isChat)
  const meter = run.requests.filter(r => r.listener === 'meter')
  const scripted = chats.filter(r => r.answered === 'scripted')
  const unscripted = chats.filter(r => r.answered !== 'scripted')

  const transcript = parseTranscript(run.transcriptText)

  const must = []
  const rule = (name, fault) => must.push({ name, ok: fault === null, fault })

  rule('the command exits 0', run.exitCode === 0 ? null : `it exited ${run.exitCode === null ? 'by a signal or at the check\'s limit' : run.exitCode}`)

  const starts = transcript.filter(l => l?.type === 'one-task.start')
  const end = transcript.filter(l => l?.type === 'one-task.end').at(-1)
  rule('the transcript has its start and its end, and the end says 0',
    starts.length === 0 ? 'there is no one-task.start line'
      : !end ? 'there is no one-task.end line'
        : end.exitCode !== 0 ? `one-task.end says exit code ${end.exitCode}: ${end.reason}` : null)

  const damaged = transcript.flatMap((l, i) => l === null ? [i + 1] : [])
  rule('every line of the transcript is a JSON record', damaged.length ? `line ${damaged.join(', ')} is not` : null)

  const faults = folderFaults(run.folder, run.expected)
  rule('the task\'s folder holds the seeded and the scripted files and nothing else', faults.length ? faults.join('; ') : null)

  const found = resultSentBack(chats, callId(run.grep.step))
  rule('the Grep call found the seeded line, and the model was sent it',
    found === null ? 'no later request carried its result'
      : found.split(/\r?\n/).includes(run.grep.line) ? null : `its result does not hold "${run.grep.line}": ${found.slice(0, 200)}`)

  const keyless = chats.filter(r => r.bearer !== 'the key')
  rule('every chat request carries the key',
    chats.length === 0 ? 'no chat request was recorded at all'
      : keyless.length ? `${keyless.length} of ${chats.length} did not (${[...new Set(keyless.map(r => r.bearer))].join(', ')})` : null)

  const strays = meter.filter(r => !isChat(r) && !START_UP_READS.includes(`${r.method} ${r.path}`))
  rule('the meter is asked for chat completions and, at the start, for what it serves, and for nothing else',
    strays.length ? `it was asked for ${[...new Set(strays.map(r => `${r.method} ${r.path}`))].join(', ')}` : null)

  // Every place the run wrote: what it printed, its transcript, what it sent, and its own files.
  const places = [
    ...Object.entries(run.output),
    ['the transcript', run.transcriptText],
    ...run.requests.map((r, i) => [`the body of request ${i + 1}`, JSON.stringify(r.body ?? null)]),
    ...Object.entries(run.home ?? {}).map(([path, text]) => [`${path} in CynCo's home`, text]),
  ]
  const leaks = places.filter(([, text]) => text.includes(run.key)).map(([name]) => name)
  rule('nothing the run wrote holds the key',
    run.home === null ? 'CynCo\'s home was not there to be searched' : leaks.length ? `it is in ${leaks.join(', ')}` : null)

  const { bare, launcher } = run.traps
  rule('the traps are live: without the launcher\'s flags this Bun reads the folder\'s .env and bunfig.toml',
    !bare ? 'the probe did not answer'
      : bare.env && bare.preloaded ? null : `it did not read ${[!bare.env && '.env', !bare.preloaded && 'bunfig.toml'].filter(Boolean).join(' and ')}, so the traps prove nothing`)
  rule('the launcher\'s flags keep Bun from the folder\'s .env and bunfig.toml',
    !launcher ? 'the probe did not answer'
      : launcher.env || launcher.preloaded ? `it read ${[launcher.env && '.env', launcher.preloaded && 'bunfig.toml'].filter(Boolean).join(' and ')}` : null)

  const calls = toolCalls(transcript)
  const background = calls.find(c => c.id === callId(run.backgroundStep))
  const added = harnessUserMessages(chats, run.task)
  const resent = chats.some(r => (r.body?.messages ?? []).some(m => m?.role === 'assistant' && (m.reasoning_content || m.reasoning)))
  const embeddings = run.requests.filter(r => r.listener === 'embeddings')

  const compared = {
    temperatures: scripted.map(r => r.body?.temperature ?? null),
    maxTokens: scripted.map(r => r.body?.max_tokens ?? null),
    unscriptedTemperatures: unscripted.map(r => r.body?.temperature ?? null),
    unscriptedMaxTokens: unscripted.map(r => r.body?.max_tokens ?? null),
    tools: [...new Set(chats.flatMap(r => (r.body?.tools ?? []).map(t => t?.function?.name)))].sort(),
    scriptedRequests: scripted.length,
    unscriptedRequests: unscripted.length,
    toolCalls: calls.map(c => `${c.tool}: ${c.ended}`),
    harnessUserMessages: added.length,
    reasoningSentBack: resent,
    embeddingsAsked: embeddings.length > 0,
    backgroundCall: !background || background.ms === null ? 'never answered'
      : background.ms < PROMPT_ANSWER_MS ? 'answered at once' : 'held',
    backgroundAliveAtEnd: run.leftover.some(p => p.command === run.background),
    leftAfterRun: run.leftover.map(p => p.command).sort(),
  }
  const noted = {
    backgroundCallMs: background?.ms ?? null,
    embeddingRequests: embeddings.length,
    startUpReads: meter.filter(r => !isChat(r)).map(r => `${r.method} ${r.path}`),
    harnessUserMessageTexts: added.map(t => t.slice(0, 300)),
  }
  return { must, compared, noted }
}

const NAMES = {
  temperatures: 'the temperature of each scripted request',
  maxTokens: 'the max_tokens of each scripted request',
  unscriptedTemperatures: 'the temperature of each request the harness made on its own',
  unscriptedMaxTokens: 'the max_tokens of each request the harness made on its own',
  tools: 'the tools sent',
  scriptedRequests: 'how many chat requests the fixed script took',
  unscriptedRequests: 'how many chat requests the script had no answer for',
  toolCalls: 'the tool calls and how each ended',
  harnessUserMessages: 'how many user messages the harness added',
  reasoningSentBack: 'whether earlier reasoning is sent back',
  embeddingsAsked: 'whether the embedding address is asked',
  backgroundCall: 'how the call that starts a background process came back',
  backgroundAliveAtEnd: 'whether the background process was alive when the run ended',
  leftAfterRun: 'the processes left after the run',
}

/**
 * One sentence for every compared fact that is not what the baseline recorded; none when all are. A baseline
 * that was never recorded is one sentence of its own, and fails the check like a difference: a comparison with
 * nothing must not read as "nothing changed".
 */
export function compareWithBaseline(compared, baseline) {
  if (baseline?.recorded !== true) {
    return ['The baseline is not recorded yet: put the measured facts printed here into `facts` of scripts/one-task/baseline.json and set `recorded` to true.']
  }
  const say = (v) => v === undefined ? 'not there' : JSON.stringify(v)
  return [...new Set([...Object.keys(baseline.facts ?? {}), ...Object.keys(compared)])]
    .filter(k => say(baseline.facts?.[k]) !== say(compared[k]))
    .map(k => `${NAMES[k] ?? k} was ${say(baseline.facts?.[k])} and is ${say(compared[k])}; a change that means this updates scripts/one-task/baseline.json in the same pull request.`)
}

/** The check's exit code: 0 only when rules were looked at, all of them held, and nothing differs from the baseline. */
export function checkExitCode(must, differences) {
  return must.length > 0 && must.every(m => m.ok) && differences.length === 0 ? 0 : 1
}

/** The whole verdict on a run: the result, what differs from the baseline, and the exit code that follows from both. */
export function verdict(run, baseline) {
  const result = evaluate(run)
  const differences = compareWithBaseline(result.compared, baseline)
  return { result, differences, code: checkExitCode(result.must, differences) }
}

/** The check's result as a short Markdown page, for the log and CI's summary. */
export function summaryMarkdown({ must, compared, noted }, differences) {
  const failed = must.filter(m => !m.ok)
  const cell = (v) => (typeof v === 'string' ? v : JSON.stringify(v)).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')
  return [
    '## One task in a Linux container (no model)',
    '',
    failed.length || differences.length
      ? `**Failed**: ${failed.length} of ${must.length} rules, ${differences.length} against the baseline.`
      : `**Passed**: ${must.length} rules, and every compared fact is what the baseline recorded.`,
    '',
    '### What must hold',
    '',
    ...must.map(m => m.ok ? `- ok: ${m.name}` : `- **FAILED**: ${m.name}: ${m.fault}`),
    '',
    '### Against the baseline',
    '',
    ...(differences.length ? differences.map(d => `- **FAILED**: ${d}`) : ['- no difference']),
    '',
    '### Measured',
    '',
    '| Fact | Value |',
    '|---|---|',
    ...Object.entries(compared).map(([k, v]) => `| ${NAMES[k] ?? k} | ${cell(v)} |`),
    ...Object.entries(noted).map(([k, v]) => `| ${k} (not compared) | ${cell(v)} |`),
    '',
    'The compared facts, as `facts` of `scripts/one-task/baseline.json` holds them:',
    '',
    '```json',
    JSON.stringify(compared, null, 2),
    '```',
    '',
  ].join('\n')
}
