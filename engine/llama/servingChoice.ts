/**
 * The owner's last choice of model, kept between engine starts (model-choice design, slice M3; F293).
 *
 * One file, `<CynCo home>/serving-profile.json`, holding the name of the profile the owner last switched to with
 * the dashboard's model list or `/model`. It has one writer (a switch that succeeded, `engine/llama/modelSwitch.ts`)
 * and one reader (`servingChoiceAtStart`, called by `engine/main.ts` before the configuration is loaded).
 *
 * Why a file of its own and not one of the three places a profile name could already come from:
 * - `LOCALCODE_PROFILE` is the environment's word and stays the override: whoever starts an engine with it set
 *   means that profile (a mission's starter, the daemon, the qualification run, a second engine by hand), so it
 *   outranks the saved choice and a running engine cannot write it for the next one.
 * - `default.yaml` is what unattended runs are measured on; rewriting it to follow a chat's pick would move every
 *   mission and daemon task to a model the owner chose for a conversation, and the profiles folder is frozen while
 *   one of those runs.
 * - The launcher's own line (`scripts/run-headless-engine.cmd`) is a file of the checkout. It now names its profile
 *   only while this file does not exist, so the first choice made in the picker is the last word it has.
 *
 * An unattended run never reads it (`isContainedRun`): it runs on what its starter named, and a model picked for a
 * chat may have no qualification record. The file names a profile and nothing else; a name that no longer resolves
 * is said in one line and the engine starts as it would without the file.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { cyncoHome } from '../paths.js'
import { isContainedRun } from '../missionEnv.js'
import { resolveProfile } from '../profiles/resolver.js'

export const SERVING_CHOICE_FILE = 'serving-profile.json'

export type ServingChoice = { profile: string; at: string }

/** A profile name as a file name allows it: what `/model` and the picker may hand over, and what the file may hold. */
export const PROFILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export function servingChoicePath(home: string = cyncoHome()): string {
  return join(home, SERVING_CHOICE_FILE)
}

/** The saved choice, or null when there is none or the file cannot be used (said through `log`). Never throws. */
export function readServingChoice(home: string = cyncoHome(), log: (line: string) => void = l => console.log(l)): ServingChoice | null {
  const file = servingChoicePath(home)
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as Partial<ServingChoice> | null
    if (!parsed || typeof parsed.profile !== 'string' || !PROFILE_NAME_RE.test(parsed.profile)) {
      log(`[config] the saved model choice at ${file} names no usable profile; it is not used`)
      return null
    }
    return { profile: parsed.profile, at: typeof parsed.at === 'string' ? parsed.at : '' }
  } catch (e) {
    log(`[config] the saved model choice at ${file} cannot be read (${e instanceof Error ? e.message : String(e)}); it is not used`)
    return null
  }
}

/** Keeps the choice, through a temporary file and a rename. Null when kept, otherwise why it was not. Never throws. */
export function writeServingChoice(profile: string, home: string = cyncoHome(), now: () => Date = () => new Date()): string | null {
  if (!PROFILE_NAME_RE.test(profile)) return `"${profile}" is not a profile name`
  const file = servingChoicePath(home)
  const tmp = `${file}.${process.pid}.tmp`
  try {
    mkdirSync(home, { recursive: true })
    writeFileSync(tmp, JSON.stringify({ profile, at: now().toISOString() } satisfies ServingChoice, null, 2) + '\n')
    renameSync(tmp, file)
    return null
  } catch (e) {
    try { rmSync(tmp, { force: true }) } catch (cleanup) { console.log(`[config] could not remove ${tmp}: ${cleanup instanceof Error ? cleanup.message : String(cleanup)}`) }
    return `${file} could not be written (${e instanceof Error ? e.message : String(e)})`
  }
}

/**
 * At engine start, before the configuration is loaded: when nothing names a profile and this is not an unattended
 * run, the saved choice becomes `LOCALCODE_PROFILE` for this process, so that every reader of the variable (the
 * configuration, the qualification notice, the profile list's active mark) sees one name. Returns the line to log,
 * or null when the file played no part.
 */
export function servingChoiceAtStart(o: {
  env?: Record<string, string | undefined>
  home?: string
  contained?: boolean
  resolves?: (profile: string) => boolean
} = {}): string | null {
  const env = o.env ?? process.env
  if ((env.LOCALCODE_PROFILE ?? '') !== '') return null
  if (o.contained ?? isContainedRun()) return null
  const lines: string[] = []
  const choice = readServingChoice(o.home ?? cyncoHome(), l => lines.push(l))
  if (!choice) return lines[0] ?? null
  const resolves = o.resolves ?? ((name: string) => { try { resolveProfile(name); return true } catch { return false } })
  if (!resolves(choice.profile)) {
    return `[config] the saved model choice names profile '${choice.profile}', which is not there any more; starting as if nothing had been chosen`
  }
  env.LOCALCODE_PROFILE = choice.profile
  return `[config] serving profile '${choice.profile}': the owner's last choice (${SERVING_CHOICE_FILE}${choice.at ? `, ${choice.at}` : ''}); LOCALCODE_PROFILE set before the start outranks it`
}
