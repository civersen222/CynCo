/**
 * `bun engine/main.ts --run-ablation <cases.json>`: what runs a case and what checks it. The runner that
 * copies, times, grades and compares is `engine/vsm/ablationRunner.ts`; this is the part that needs the
 * conversation loop and a model. Apart from `main.ts` because importing that file starts an engine.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { LocalCodeConfig } from './config.js'
import { cyncoHome } from './paths.js'
import type { Provider } from './provider.js'
import type { Message } from './types.js'
import { AblationRunner, type AblationCheck, type AblationExecutor, type AblationTestResult } from './vsm/ablationRunner.js'

/** How long a run may take when its case does not say. */
export const CASE_TIME_LIMIT_S = 5 * 60
/** How long a case's check may take. */
const CHECK_TIME_LIMIT_MS = 2 * 60_000

/**
 * What a run leaves in this process and the next one must not start with: a contract the run did not finish
 * (a message makes no contract of its own while one is open, so the next run would have been held to the last
 * one's), governance parameters it moved, and how long it had read without asking the code index, which the
 * next run would have been told off for. `home` is the CynCo home the run was started from: the new home
 * gets its rule verdicts, because without them S5's rules fall back to acting where on the owner's engine they
 * only advise (`RuleAuthority`). Nothing else of the home: neither arm has learned anything.
 */
export async function freshStart(home: string): Promise<void> {
  const { resetCodeIndexNudgeState } = await import('./tools/toolHints.js')
  const { globalContract } = await import('./tools/contract.js')
  const { resetParams } = await import('./vsm/governanceParams.js')
  const { ruleVerdictsPath } = await import('./s5/ruleAuthority.js')
  globalContract.clear()
  resetParams()
  resetCodeIndexNudgeState()
  const from = ruleVerdictsPath(home), to = ruleVerdictsPath(cyncoHome())
  if (from !== to && existsSync(from)) {
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(from, to)
  }
}

/**
 * Every message of a conversation, from its journal: the loop holds only what its last compaction left. The loop's
 * own list when there is no journal to read.
 */
export function messagesOf(loop: { getJournal(): { path: string }; getMessages(): Message[] }): Message[] {
  let text = ''
  try { text = readFileSync(loop.getJournal().path, 'utf-8') } catch { return loop.getMessages() }
  const all = text.split('\n').flatMap((line): Message[] => {
    try { const r = JSON.parse(line) as { type?: string; data?: Message }; return r.type === 'message' && r.data ? [r.data] : [] } catch { return [] }
  })
  return all.length ? all : loop.getMessages()
}

/**
 * One case through a conversation loop built for it alone, which reads what the runner set for this arm:
 * the governance switch, the CynCo home, the state folder and the turn limit. Approvals are given, as they
 * always were here.
 */
export function ablationExecutor(config: LocalCodeConfig, provider: Provider): AblationExecutor {
  const home = cyncoHome()
  return async (tc, cwd) => {
    const { ConversationLoop } = await import('./bridge/conversationLoop.js')
    const { S5Orchestrator } = await import('./s5/orchestrator.js')
    const { RuleBasedS5 } = await import('./s5/ruleBasedS5.js')
    const { closeAllIndexers } = await import('./index/indexer.js')
    const { closeAllGovernanceDbs } = await import('./vsm/governanceDb.js')
    try {
      await freshStart(home)
      const startedAt = performance.now()
      // Null is "nobody reported it": the reasoning is read off the thinking cap's frame, which an ungoverned run has none of.
      const observed: Record<'firstAnswerMs' | 'reasoningTokens' | 'promptTokens' | 'writtenTokens', number | null> = { firstAnswerMs: null, reasoningTokens: null, promptTokens: null, writtenTokens: null }
      let fault: string | undefined
      // A loop counts its own tokens from nothing, and a case that restarts has more than one: what the ones before it had.
      let earlier = { prompt: 0, written: 0 }
      const newLoop = () => new ConversationLoop({
        config: { ...config, approveAll: true, noScouts: true }, provider, cwd, s5: new S5Orchestrator(new RuleBasedS5()),
        emit: e => {
          if (e.type === 'stream.token') observed.firstAnswerMs ??= Math.round(performance.now() - startedAt)
          // The loop does not throw for a model server that fails or falls silent: it says so and ends the turn.
          else if (e.type === 'session.error') fault = e.error
          else if (e.type === 'governance.status' && typeof e.thinkingCap?.reasoningTokens === 'number') observed.reasoningTokens = (observed.reasoningTokens ?? 0) + e.thinkingCap.reasoningTokens
          else if (e.type === 'session.tokenStats' && e.measuredTurns > 0) { observed.promptTokens = earlier.prompt + e.prefillTokens + e.cachedTokens; observed.writtenTokens = earlier.written + e.decodeTokens }
        },
      })
      let loop = newLoop()
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; loop.abort() }, (tc.timeLimitS ?? CASE_TIME_LIMIT_S) * 1000)
      try {
        for (const step of [{ say: tc.task }, ...(tc.then ?? [])]) {
          if (timedOut || fault !== undefined) break
          if (typeof step === 'object') await loop.handleUserMessage(step.say)
          else if (step === 'compact') {
            if (!(await loop.compactOnRequest('a step of the case')).compacted && !timedOut) fault ??= 'the compaction replaced nothing, so the case was not set up'
          } else {
            const session = loop.getSessionId()
            earlier = { prompt: observed.promptTokens ?? 0, written: observed.writtenTokens ?? 0 }
            loop = newLoop()
            if (!loop.resume(session)) fault ??= 'the conversation could not be resumed from its journal'
          }
        }
      } finally { clearTimeout(timer) }
      return { messages: messagesOf(loop), timedOut, fault, observed }
    } finally {
      // Windows does not remove a folder that holds an open database (F288), and both are in the arm's own.
      closeAllIndexers()
      closeAllGovernanceDbs()
      await freshStart(home)
    }
  }
}

/** A case's check, run as a contract's is: the Bash tool's shell, its process tree ended with it. */
export const ablationCheck: AblationCheck = async (command, cwd) => {
  const { runCommandDetailed } = await import('./tools/contractVerify.js')
  const r = await runCommandDetailed(cwd, command, CHECK_TIME_LIMIT_MS)
  // Work that hangs the check is work that failed it; a shell that would not start is nobody's failure.
  return r.outcome === 'timeout' ? { outcome: 'failed', tail: `the check did not end within ${CHECK_TIME_LIMIT_MS / 1000} s` } : { outcome: r.outcome, tail: r.tail }
}

/** The whole command: the cases of `casesPath`, each run in both arms, and the report printed. */
export async function runAblation(casesPath: string, config: LocalCodeConfig, provider: Provider, print: (text: string) => void = console.log): Promise<AblationTestResult[]> {
  const runner = new AblationRunner({ casesDir: dirname(resolve(casesPath)), check: ablationCheck })
  runner.loadFromJson(readFileSync(casesPath, 'utf-8'))
  const results = await runner.run(ablationExecutor(config, provider))
  print(runner.formatReport(results, runner.summarize(results)))
  return results
}
