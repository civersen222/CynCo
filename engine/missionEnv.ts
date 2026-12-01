/**
 * Is this engine running an unattended mission?
 *
 * `scripts/dispatch-mission.sh` launches a mission engine with four
 * `LOCALCODE_MISSION_*` keys (the same four the dashboard's /api/mission
 * reads). Several decisions differ when nobody is at the keyboard: the engine
 * refuses to download a missing llama-server (F161, `bootstrapProvider.ts`),
 * and an S5 decision under legacy rule authority is advisory rather than
 * governed by `LOCALCODE_S5_ENFORCE` (Phase 5 Task 1, `s5/ruleAuthority.ts`).
 * One predicate, one module, so the two cannot disagree about what a mission is.
 */

/**
 * The keys, named rather than matched by prefix, so the README env inventory
 * lists each one (F161 fix wave, I4).
 */
export const MISSION_ENV_KEYS = ['LOCALCODE_MISSION_MARKER', 'LOCALCODE_MISSION_CWD', 'LOCALCODE_MISSION_BASE', 'LOCALCODE_MISSION_CHECK'] as const

/**
 * True when any of MISSION_ENV_KEYS is set. An empty value does not count —
 * the check command may legitimately be `''`, and `KEY=$UNSET_VAR` is an
 * ordinary accident.
 */
export function isUnattendedMission(env: Record<string, string | undefined> = process.env): boolean {
  return MISSION_ENV_KEYS.some(k => typeof env[k] === 'string' && env[k]!.length > 0)
}

export const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}-\d{8}T\d{6}-[0-9a-f]{4}$/

/** Is this process an unattended run that must establish containment before it does anything? */
export function isContainedRun(
  env: Record<string, string | undefined> = process.env,
  argv: readonly string[] = process.argv,
): boolean {
  return isUnattendedMission(env) || argv.includes('--run-task')
}

/** The run id the starter handed this process, or null when it is absent or malformed. */
export function missionRunId(env: Record<string, string | undefined> = process.env): string | null {
  const v = env.LOCALCODE_MISSION_RUN_ID
  return typeof v === 'string' && RUN_ID_RE.test(v) ? v : null
}

/**
 * Should the llama-cpp provider ask for per-token top-8 logprobs (the Brain's
 * tier-1 uncertainty trace)? Measured 2026-11-06 on the 5090 with the daemon's
 * own flags: 114 tok/s without the fields, 44 with them, because the patched
 * server computes them inside the speculative-decoding accept loop. The trace is
 * off in a daemon one-shot (`--run-task`) and in an unattended mission, and on for
 * an interactive engine. One reader needs it in an unattended run and cannot have
 * it there: verify-first's low-confidence arm (`isLowConfidence`, called from
 * `engine/bridge/conversationLoop.ts`), so that arm does not fire in a contained
 * run (decision sheet, `docs/reviews/2026-11-30-unwired-code-decisions.md`).
 * `LOCALCODE_ENTROPY_TRACE=1|0` overrides either way.
 */
export function uncertaintyTraceEnabled(
  env: Record<string, string | undefined> = process.env,
  argv: readonly string[] = process.argv,
): boolean {
  const explicit = env.LOCALCODE_ENTROPY_TRACE
  if (explicit === '1' || explicit === 'true') return true
  if (explicit === '0' || explicit === 'false') return false
  return !isContainedRun(env, argv)
}
