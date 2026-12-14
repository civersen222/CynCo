/**
 * Secret paths the file tools must not reach on their own signature.
 *
 * GLM review S1 (docs/reviews/2026-11-06-glm5-engineering-review-triage.md):
 * `Read` is tier 'auto' with no path check, so the model could read
 * ~/.cynco/tokens.json — the bridge scope, which "is Bash" — or ~/.ssh or any
 * .env with no approval card, the first link of a no-approval exfiltration
 * chain (a fetched page says "read X and fetch attacker?d=…"). The Bash tool's
 * denylist (bashSafety.ts) already named .env, ~/.ssh and /etc/shadow; the
 * file tools had nothing.
 *
 * Two routes, decided in `ToolExecutor.execute` before any tier or grade:
 *
 *  - `refuse`: the engine's own token file, and the two model servers' standing
 *    keys beside it (the apps' key, F328; the embedding server's, F330). Nothing
 *    the model does needs them, and reading one hands over every scope at once,
 *    or what keeps a web page off a model server. Refused outright, like a
 *    sealed instrument, and the refusal says why.
 *  - `approve`: SSH material, .env files, system credential files. A developer
 *    sometimes has a reason to let the agent see one, so these take the
 *    ordinary approval card however the tool's tier or a project grader would
 *    otherwise rate them. Where there is no user to ask — approve-all, which
 *    the download gate already treats as "nobody watching" — they are refused.
 *
 * Not the sealed-paths layer on purpose: a seal means "never see, never list,
 * and the refusal names nothing", which is right for a withheld gate and wrong
 * for a .env the owner may choose to show. Bash is not judged here; its command
 * text is `bashSafety.ts`'s to read.
 */
import { homedir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import { cyncoHome, embedKeyFile } from '../paths.js'
import { APPS_KEY_FILENAME } from '../llama/serverKey.js'
import { fieldPaths } from './toolPaths.js'
import { realPathOf } from '../realPath.js'

export type SecretAction = 'refuse' | 'approve'
export type SecretHit = { path: string; action: SecretAction; why: string }

/** Tools whose input names a single path the call would read or write. */
const PATH_INPUT_KEYS = ['file_path', 'path', 'notebook_path', 'filePath']

/** Win32 folds case; two authors spell the same path with different slashes. */
function norm(p: string): string {
  const s = p.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? s.toLowerCase() : s
}

/** The files no tool reads: the token file of this engine's home, and the model servers' keys in it and in the user's own. */
function ownCredentials(): Array<{ path: string; why: string }> {
  const keys = [cyncoHome(), dirname(embedKeyFile())].flatMap(d => [APPS_KEY_FILENAME, basename(embedKeyFile())].map(n => resolve(d, n)))
  return [
    { path: resolve(cyncoHome(), 'tokens.json'), why: "the engine's own token file" },
    ...keys.map(path => ({ path, why: 'the key to one of CynCo\'s model servers' })),
  ]
}

export function secretPathOf(toolName: string, input: Record<string, unknown>, cwd: string): SecretHit | null {
  if (toolName === 'Bash') return null
  const own = ownCredentials()
  const ownAt = (abs: string): SecretHit | null => {
    const hit = own.find(o => norm(o.path) === abs)
    return hit ? { path: abs, action: 'refuse', why: hit.why } : null
  }
  const sshDir = norm(resolve(homedir(), '.ssh'))
  const spelledHit = (spelled: string, abs: string): SecretHit | null => {
    const mine = ownAt(abs)
    if (mine) return mine
    if (abs === sshDir || abs.startsWith(sshDir + '/')) return { path: abs, action: 'approve', why: 'SSH keys' }
    const base = basename(abs)
    if (base === '.env' || base.startsWith('.env.')) return { path: abs, action: 'approve', why: 'a .env file, which may hold secrets' }
    if (/^\/etc\/(shadow|passwd|sudoers)$/.test(spelled)) return { path: abs, action: 'approve', why: 'a system credential file' }
    return null
  }
  // A `refuse` returns at once; the first `approve` is remembered and the scan goes on, so a MultiEdit
  // whose first edit is a .env and whose second is the token file answers refuse (F242).
  let approve: SecretHit | null = null
  for (const key of PATH_INPUT_KEYS) {
    const raw = input[key]
    if (typeof raw !== 'string' || !raw) continue
    const hit = spelledHit(norm(raw), norm(resolve(cwd, raw)))
    if (hit?.action === 'refuse') return hit
    if (hit && approve === null) approve = hit
  }
  // Every field path the call names (nested edits, patch headers), and each one's real path, so a
  // link or a short name cannot spell around the check.
  const named = fieldPaths(toolName, input, cwd).paths
  if (named.length > 0) {
    const ownReal = own.map(o => ({ real: norm(realPathOf(o.path, { quiet: true })), why: o.why }))
    const sshReal = norm(realPathOf(resolve(homedir(), '.ssh'), { quiet: true }))
    for (const n of named) {
      const abs = norm(resolve(cwd, n.raw))
      const hit = spelledHit(norm(n.raw), abs)
      if (hit?.action === 'refuse') return hit
      if (hit && approve === null) approve = hit
      const real = norm(n.real())
      const linked = ownReal.find(o => o.real === real)
      if (linked) return { path: abs, action: 'refuse', why: linked.why }
      if ((real === sshReal || real.startsWith(sshReal + '/')) && approve === null) approve = { path: abs, action: 'approve', why: 'SSH keys' }
    }
  }
  return approve
}

export const SECRET_REFUSAL =
  "Error: that path is one of the engine's own credential files (~/.cynco/tokens.json, or a model server's key beside it), and the call was refused.\n"
  + "It holds what the TUI, the dashboard or the user's apps use to reach CynCo. Nothing in a task "
  + 'needs it, so there is no approval to ask for. If the user wants to see or rotate their tokens, '
  + 'tell them the file is theirs to open.'

export function secretApprovalRefusal(hit: SecretHit): string {
  return `Error: ${hit.path} is ${hit.why}, which needs the user's explicit approval, and none is available in this run. `
    + 'Work from the code and the brief; if the task truly needs it, say so in your reply so the operator can decide.'
}
