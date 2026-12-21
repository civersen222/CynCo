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
 *   bun --no-install engine/learning/cli.ts rollback <specialist> --why <text>
 *   bun --no-install engine/learning/cli.ts exclude <scope>                  never learn from it; its episodes are forgotten
 *
 * Exit 0 done, 1 refused (the reason is printed), 2 a bad command line. The owner's word is the command itself: the
 * engine never runs this.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cyncoHome } from '../paths.js'
import { Candidates, type Registry } from './candidates.js'
import { EpisodeStore, learningMode, normalizeScope, readPolicy } from './episodes.js'
import { learningAuthorization } from './night.js'

type Out = (line: string) => void

export function status(home: string, env: Record<string, string | undefined>, out: Out): number {
  const policy = readPolicy(home)
  out(`learning: ${learningMode(env)} (LOCALCODE_LEARNING${env.LOCALCODE_LEARNING ? `=${env.LOCALCODE_LEARNING}` : ' unset'})`)
  out(`scopes that may contribute: ${policy.projects.join(', ') || 'none'}${policy.excludedProjects.length ? `; excluded: ${policy.excludedProjects.join(', ')}` : ''}; text kept: ${policy.content ? 'yes' : 'no'}`)
  out(`night training: ${learningAuthorization({ home, env }) ?? 'authorized'}`)
  const { episodes, unreadable, orphanOutcomes } = new EpisodeStore(home).read()
  const by = new Map<string, { n: number; passed: number; failed: number; unknown: number }>()
  for (const e of episodes) {
    const k = `${e.projectId} ${e.operation}`
    const c = by.get(k) ?? { n: 0, passed: 0, failed: 0, unknown: 0 }
    c.n++; c[e.outcome]++
    by.set(k, c)
  }
  out(`episodes: ${episodes.length}${unreadable ? ` (${unreadable} unreadable lines)` : ''}${orphanOutcomes ? ` (${orphanOutcomes} outcomes with no episode)` : ''}`)
  for (const [k, c] of by) out(`  ${k}: ${c.n} (passed ${c.passed}, failed ${c.failed}, unknown ${c.unknown})`)
  let reg: Registry
  try { reg = new Candidates(home).read() } catch (e) { out(`candidates: cannot be read (${(e as Error).message})`); return 0 }
  const versions = Object.values(reg.versions)
  out(`candidates: ${versions.length} (registry revision ${reg.revision})`)
  for (const v of versions) out(`  ${v.key} (${v.specialist}, ${v.scope}): ${v.state}${v.generation ? ` on ${v.generation}` : ''}; sha ${v.sha256.slice(0, 12)}; last: ${v.history.at(-1)?.why ?? '-'}`)
  const active = Object.entries(reg.active)
  out(`routes: ${active.length ? active.map(([s, a]) => `${s} → ${a.key ?? 'neutral'}`).join(', ') : 'every operation neutral'}`)
  const runs = existsSync(join(home, 'learning', 'runs')) ? readdirSync(join(home, 'learning', 'runs')).filter(f => f.startsWith('night-')).sort() : []
  out(`last learning night: ${runs.at(-1)?.replace(/^night-|\.json$/g, '') ?? 'none'}`)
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

export function run(argv: string[], o: { home: string; env: Record<string, string | undefined>; out: Out; now: number }): number {
  const [cmd, arg] = argv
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
      return done(c.move(arg, 'approved', { now: o.now, expect: c.read().revision, by: 'owner', why: `approved at the terminal for ${scope}`, approval: { sha256: sha, scope } }), `${arg} approved for ${scope}. It serves only after the next engine start, if the server holds that exact file.`)
    }
    case 'hold': {
      const why = flag(argv, '--why')
      if (!arg || !why) { o.out('usage: hold <key> --why <text>'); return 2 }
      return done(c.move(arg, 'rejected', { now: o.now, expect: c.read().revision, by: 'owner', why }), `${arg} held back: it stays rejected until new evidence is named.`)
    }
    case 'disable': {
      if (!arg) { o.out('usage: disable <specialist>'); return 2 }
      return done(c.disable(arg, { now: o.now, expect: c.read().revision, why: 'disabled at the terminal' }), `${arg}: neutral from the next request on.`)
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
      o.out('usage: status | learned | approve <key> --sha <sha256> --scope <scope> | hold <key> --why <text> | disable <specialist> | rollback <specialist> --why <text> | exclude <scope>')
      return 2
  }
}

if ((import.meta as { main?: boolean }).main) {
  process.exit(run(process.argv.slice(2), { home: cyncoHome(), env: process.env, out: l => console.log(l), now: Date.now() }))
}
