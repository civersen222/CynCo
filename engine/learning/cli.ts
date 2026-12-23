/**
 * The owner's controls of the learning loop, at a terminal (the owner's brief of 2026-12-20, section 11): local, run by
 * hand, no listener, no new service. Everything it says comes from the records (episodes, candidates, the night's
 * runs); it never shows an example's text unless asked for that one example by its local id.
 *
 *   bun --no-install engine/learning/cli.ts status
 *   bun --no-install engine/learning/cli.ts learned              what CynCo learned from you, from the records
 *   bun --no-install engine/learning/cli.ts approve <key> --sha <sha256> --scope <scope>
 *   bun --no-install engine/learning/cli.ts hold <key> --why <text>          a recommended version is held back (rejected)
 *   bun --no-install engine/learning/cli.ts disable <specialist>             neutral at once
 *   bun --no-install engine/learning/cli.ts enable <specialist> <key>        back on its resident version
 *   bun --no-install engine/learning/cli.ts rollback <specialist> --why <text>
 *   bun --no-install engine/learning/cli.ts exclude <scope>                  never learn from it; its episodes are forgotten
 *
 * Exit 0 done, 1 refused (the reason is printed), 2 a bad command line. The owner's word is the command itself: the
 * engine never runs this.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cyncoHome } from '../paths.js'
import { Candidates, type Registry } from './candidates.js'
import { EpisodeStore, normalizeScope } from './episodes.js'
import { learningView } from './view.js'

type Out = (line: string) => void

export function status(home: string, env: Record<string, string | undefined>, out: Out): number {
  const v = learningView(home, env)
  out(`learning: ${v.mode} (LOCALCODE_LEARNING${env.LOCALCODE_LEARNING ? `=${env.LOCALCODE_LEARNING}` : ' unset'})`)
  out(`scopes that may contribute: ${v.scopes.join(', ') || 'none'}${v.excluded.length ? `; excluded: ${v.excluded.join(', ')}` : ''}; text kept: ${v.keepsText ? 'yes' : 'no'}`)
  out(`night training: ${v.nightTraining ?? 'authorized'}`)
  out(`episodes: ${v.episodes.total}${v.episodes.unreadable ? ` (${v.episodes.unreadable} unreadable lines)` : ''}${v.episodes.orphanOutcomes ? ` (${v.episodes.orphanOutcomes} outcomes with no episode)` : ''}`)
  for (const g of v.episodes.groups) out(`  ${g.scope} ${g.operation}: ${g.n} (passed ${g.passed}, failed ${g.failed}, unknown ${g.unknown})`)
  out(`candidates: ${v.candidates.length} (registry revision ${v.revision})`)
  for (const c of v.candidates) out(`  ${c.key} (${c.specialist}, ${c.scope}): ${c.state}${c.generation ? ` on ${c.generation}` : ''}; sha ${c.sha256}; last: ${c.last?.why ?? '-'}`)
  out(`routes: ${v.routes.length ? v.routes.map(r => `${r.specialist} → ${r.key ?? 'neutral'}`).join(', ') : 'every operation neutral'}`)
  out(`last learning night: ${v.lastNight?.night ?? 'none'}`)
  for (const e of v.errors) out(`not read: ${e}`)
  return 0
}

/** "What did you learn from me?" from the records only: corrections recorded, decisions with outcomes, what serves. */
export function learned(home: string, out: Out): number {
  const { episodes } = new EpisodeStore(home).read()
  const known = episodes.filter(e => e.outcome !== 'unknown')
  const owner = episodes.filter(e => e.outcomeSource === 'owner' || e.outcomeConfidence === 'owner')
  out(`${episodes.length} decisions recorded, ${known.length} with a known outcome, ${owner.length} of those by your own word.`)
  const reg = new Candidates(home).read()
  const serving = Object.entries(reg.active).filter(([, a]) => a.key)
  if (serving.length === 0) out('Nothing learned serves: every operation runs on the base model, as it always has.')
  for (const [s, a] of serving) {
    const v = reg.versions[a.key!]
    out(`${s} runs on ${v.key}, approved by you (${v.history.find(h => h.to === 'approved')?.why ?? 'no reason recorded'}), resident on ${v.generation}.`)
  }
  const rejected = Object.values(reg.versions).filter(v => v.state === 'rejected')
  for (const v of rejected) out(`${v.key} was rejected: ${v.history.at(-1)?.why}.`)
  return 0
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

export function run(argv: string[], o: { home: string; env: Record<string, string | undefined>; out: Out; now: number; where?: string }): number {
  const [cmd, arg] = argv
  /** Where the owner gave the word, for the record: the terminal, or the dashboard's Learning tab. */
  const where = o.where ?? 'at the terminal'
  const c = new Candidates(o.home)
  const done = (r: Registry | string | { registry: Registry; to: string | null }, said: string): number => {
    if (typeof r === 'string') { o.out(`refused: ${r}`); return 1 }
    o.out(said)
    return 0
  }
  switch (cmd) {
    case 'status': return status(o.home, o.env, o.out)
    case 'learned': return learned(o.home, o.out)
    case 'approve': {
      const sha = flag(argv, '--sha'), scope = flag(argv, '--scope')
      if (!arg || !sha || !scope) { o.out('usage: approve <key> --sha <sha256> --scope <scope>  (the sha and scope the status shows: you approve those exact weights for that scope)'); return 2 }
      return done(c.move(arg, 'approved', { now: o.now, expect: c.read().revision, by: 'owner', why: `approved ${where} for ${scope}`, approval: { sha256: sha, scope } }), `${arg} approved for ${scope}. It serves only after the next engine start, if the server holds that exact file: add it to adapters.yaml beside the served model under the key ${arg}.`)
    }
    case 'hold': {
      const why = flag(argv, '--why')
      if (!arg || !why) { o.out('usage: hold <key> --why <text>'); return 2 }
      return done(c.move(arg, 'rejected', { now: o.now, expect: c.read().revision, by: 'owner', why }), `${arg} held back: it stays rejected until new evidence is named.`)
    }
    case 'disable': {
      if (!arg) { o.out('usage: disable <specialist>'); return 2 }
      return done(c.disable(arg, { now: o.now, expect: c.read().revision, why: `disabled ${where}` }), `${arg}: neutral from the next request on.`)
    }
    case 'enable': {
      const key = argv[2]
      if (!arg || !key || key.startsWith('--')) { o.out('usage: enable <specialist> <key>'); return 2 }
      return done(c.enable(arg, key, { now: o.now, expect: c.read().revision }), `${arg} runs on ${key} again, from the next request on.`)
    }
    case 'rollback': {
      const why = flag(argv, '--why')
      if (!arg || !why) { o.out('usage: rollback <specialist> --why <text>'); return 2 }
      const r = c.rollback(arg, { now: o.now, expect: c.read().revision, why })
      return done(r, typeof r === 'string' ? '' : `${arg}: ${r.to ? `back to ${r.to}` : 'neutral (no earlier version is usable)'}.`)
    }
    case 'exclude': {
      if (!arg) { o.out('usage: exclude <scope>  (project:<slug> or folder:<path>)'); return 2 }
      const scope = normalizeScope(arg)
      const file = join(o.home, 'learning', 'policy.json')
      let raw: Record<string, unknown> = {}
      try { raw = JSON.parse(readFileSync(file, 'utf-8')) } catch { raw = {} }
      const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
      raw.excludedProjects = [...new Set([...list(raw.excludedProjects), scope])]
      raw.projects = list(raw.projects).filter(p => normalizeScope(p) !== scope)
      mkdirSync(join(o.home, 'learning'), { recursive: true })
      writeFileSync(file, JSON.stringify(raw, null, 2))
      const forgot = new EpisodeStore(o.home).forget(scope)
      o.out(`${scope}: never learned from again${forgot ? '; its recorded episodes are deleted' : ''}. Weights already trained on it keep what they learned: roll back the specialist to remove that.`)
      return 0
    }
    default:
      o.out('usage: status | learned | approve <key> --sha <sha256> --scope <scope> | hold <key> --why <text> | disable <specialist> | enable <specialist> <key> | rollback <specialist> --why <text> | exclude <scope>')
      return 2
  }
}

/** What the desk page may ask for, and the command line each is: one implementation for the terminal and the page. */
export type ControlBody = { action?: unknown; key?: unknown; specialist?: unknown; scope?: unknown; sha256?: unknown; why?: unknown }

/** A key or a specialist: never a path, and never something a command line could read as a flag. */
const NAME = /^\w[\w.:-]{0,127}$/
const SHA = /^[0-9a-f]{64}$/
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\r\n]/.test(v) ? v.trim() : null)

/** The command line of a control, or the reason the body is not one. Nothing is run here. */
export function controlArgv(b: ControlBody): string[] | string {
  const key = typeof b.key === 'string' && NAME.test(b.key) ? b.key : null
  const specialist = typeof b.specialist === 'string' && NAME.test(b.specialist) ? b.specialist : null
  switch (b.action) {
    case 'approve': {
      const scope = text(b.scope, 300)
      if (!key || typeof b.sha256 !== 'string' || !SHA.test(b.sha256) || !scope) return 'approve needs the version\'s key, the sha256 the page showed and its scope'
      return ['approve', key, '--sha', b.sha256, '--scope', scope]
    }
    case 'hold': {
      const why = text(b.why, 300)
      return key && why ? ['hold', key, '--why', why] : 'hold needs the version\'s key and a reason'
    }
    case 'disable':
      return specialist ? ['disable', specialist] : 'disable needs the specialist'
    case 'enable':
      return specialist && key ? ['enable', specialist, key] : 'enable needs the specialist and the version\'s key'
    case 'rollback': {
      const why = text(b.why, 300)
      return specialist && why ? ['rollback', specialist, '--why', why] : 'rollback needs the specialist and a reason'
    }
    case 'exclude': {
      const scope = text(b.scope, 600)
      return scope && /^(project|folder):/.test(scope) ? ['exclude', scope] : 'exclude needs a scope (project:<slug> or folder:<path>)'
    }
    default:
      return 'no such control; the controls are approve, hold, disable, enable, rollback and exclude'
  }
}

/** One control from the desk page: `bad` for a body that is none, otherwise what the command said and whether it was done. */
export function control(b: ControlBody, o: { home: string; env: Record<string, string | undefined>; now: number }): { bad: string } | { ok: boolean; message: string } {
  const argv = controlArgv(b)
  if (typeof argv === 'string') return { bad: argv }
  const lines: string[] = []
  const code = run(argv, { home: o.home, env: o.env, out: l => lines.push(l), now: o.now, where: 'on the Learning tab' })
  return { ok: code === 0, message: lines.join(' ') }
}

if ((import.meta as { main?: boolean }).main) {
  process.exit(run(process.argv.slice(2), { home: cyncoHome(), env: process.env, out: l => console.log(l), now: Date.now() }))
}
