/**
 * The code attack, by hand: `bun --no-install engine/codeattack/run.ts [--plan]`.
 *
 * `--plan` says what a run would attack and every refusal the box would give right now, and starts no
 * run and loads no model (it asks the same read-only questions the daemon asks before a one-shot: the
 * latch, the models record, the audit folder with one probe record, the attached volumes, whether a
 * model server answers on the model port). Without it, the run itself (engine/codeattack/attack.ts).
 * Nothing else starts a run in this slice: no daemon trigger, no night gate, no environment switch.
 *
 * Exit codes: 0 the plan was printed, or the run ended (or had nothing to attack); 1 the run was
 * stopped; 2 it was refused, or the command line is wrong. Ctrl+C stops the run: the model's engine and
 * a running test are ended with everything they started, then the run settles, removes its folder and
 * exits 1.
 */
import { tmpdir } from 'node:os'
import { engineCheckout } from '../containment.js'
import { cyncoHome } from '../paths.js'
import { ATTACK_LIMITS, ATTACK_TOOLS, liveIntegrity, liveProbe, oneShotModel, planAttack, runAttack } from './attack.js'
import { CLAIM_LIMITS } from './claims.js'
import { ATTACK_ORDER, PAST_CAP, TARGET_LIMITS } from './target.js'

export const USAGE = 'usage: bun --no-install engine/codeattack/run.ts [--plan]'

/** The plan as the owner reads it. Exported for its test. */
export function planText(p: Awaited<ReturnType<typeof planAttack>>, checkout: string): string {
  const out: string[] = ['CynCo code attack: the plan (no run is started and no model is loaded)', `Checkout: ${checkout}`]
  const t = p.target
  if ('refused' in t) {
    out.push(`Target: none (${t.refused})`)
  } else {
    const range = t.base === t.pinned ? 'nothing new' : `${t.base ? t.base.slice(0, 12) : 'the first commit'}..${t.pinned.slice(0, 12)}`
    const why = t.baseWhy === 'last-attack' ? 'since the last attack' : t.baseWhy === 'last-attack-gone' ? 'the last attack\'s commit is no longer on main, so the last seven days' : 'the first attack: the last seven days'
    out.push(`main is at ${t.pinned.slice(0, 12)}. Range ${range} (${why}): ${t.commits} commit(s).`)
    out.push(t.files.length === 0 ? 'Nothing a test can reach changed: a run would start nothing.' : `It would attack ${t.files.length} file(s):`)
    if (t.files.length > 0) out.push(`Taken first where an attacker's input arrives (in this order: ${ATTACK_ORDER.map(o => o.why.split(':')[0]).join('; ')}), then by the size of the change.`)
    for (const f of t.files) {
      out.push(`  - ${f.path} (+${f.added} -${f.removed}): lines ${f.hunks.map(h => (h.lines === 1 ? `${h.start}` : `${h.start}-${h.start + h.lines - 1}`)).join(', ')}${f.hunksLeft ? ` and ${f.hunksLeft} more ranges` : ''}`)
      out.push(`      taken first because: ${f.why ?? 'it is among the largest of the other changes'}`)
    }
    if (t.leftOut.length > 0) {
      out.push(`Left out, ${t.leftOut.length} file(s):`)
      const byWhy = new Map<string, number>()
      for (const l of t.leftOut) if (l.why !== PAST_CAP) byWhy.set(l.why, (byWhy.get(l.why) ?? 0) + 1)
      for (const [why, n] of [...byWhy].sort((a, b) => b[1] - a[1])) out.push(`  - ${n}: ${why}`)
      const capped = t.leftOut.filter(l => l.why === PAST_CAP)
      if (capped.length > 0) {
        out.push(`  - ${capped.length}: ${PAST_CAP}:`)
        for (const l of capped) out.push(`      ${l.path}`)
      }
    }
  }
  out.push(`Caps: the model ${ATTACK_LIMITS.modelMinutes} min and ${ATTACK_LIMITS.turns} turns with ${ATTACK_TOOLS.join(', ')} only; at most ${CLAIM_LIMITS.claims} claims; each claim's test ${CLAIM_LIMITS.testSeconds} s; ${TARGET_LIMITS.files} files a run.`)
  out.push('The box right now:')
  if (p.refusals.length === 0) out.push('  no refusal: a run would start.')
  for (const r of p.refusals) out.push(`  REFUSED: ${r.layer}: ${r.reason}`)
  return out.join('\n')
}

export async function main(argv: string[]): Promise<number> {
  const plan = argv.includes('--plan')
  if (argv.some(a => a !== '--plan')) { console.error(USAGE); return 2 }
  const checkout = engineCheckout()
  const home = cyncoHome()
  const probe = liveProbe(checkout)
  if (plan) {
    console.log(planText(await planAttack({ home, checkout, probe }), checkout))
    return 0
  }
  // Every child of this command dies with it, however it ends (F131), as the engine's do.
  const { installKillOnCloseJob } = await import('../security/jobObject.js')
  const job = await installKillOnCloseJob()
  console.log(`[codeattack] job object: ${job.installed ? 'installed' : 'not installed'}: ${job.reason}`)
  const stop = new AbortController()
  let stopWhy: string | null = null
  const onStop = (sig: string) => () => {
    if (stopWhy !== null) return
    stopWhy = `by the owner (${sig})`
    console.log(`[codeattack] ${sig}: stopping; what runs is ended with everything it started, then the run is settled and its folder removed`)
    stop.abort()
  }
  process.on('SIGINT', onStop('Ctrl+C'))
  process.on('SIGTERM', onStop('SIGTERM'))
  const { NtfyChannel, ntfyOptionsFromEnv } = await import('../daemon/ntfyChannel.js')
  const ntfy = ntfyOptionsFromEnv(process.env)
  const page = ntfy
    ? (p: { title: string; message: string; priority: number }) => new NtfyChannel(ntfy).publish(p, { queueOnFailure: false })
    : async () => false
  const integrity = liveIntegrity(checkout, page)
  const r = await runAttack({
    home, checkout, workRoot: tmpdir(), probe, signal: stop.signal,
    runModel: oneShotModel({ checkout, probe, stop: () => stopWhy, integrity }),
    integrity,
  })
  const shown = r.proofs.filter(p => p.verdict === 'shown').length
  console.log(`[codeattack] ${r.state.toUpperCase()}${r.why ? `: ${r.why}` : ''}${r.state === 'done' ? `: ${shown} shown, ${r.proofs.length - shown} tested and not shown${r.notice ? `; notice ${r.notice.id}` : '; nothing to say, no notice'}` : ''}`)
  return r.state === 'refused' ? 2 : r.state === 'stopped' ? 1 : 0
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(code => process.exit(code), (e) => {
    console.error(`[codeattack] failed: ${e instanceof Error ? e.stack ?? e.message : String(e)}`)
    process.exit(1)
  })
}
