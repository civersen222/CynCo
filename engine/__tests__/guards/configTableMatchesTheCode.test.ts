import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { parse as parseYaml } from 'yaml'
// @ts-expect-error — plain .mjs helper, shared with scripts/generate-env-docs.mjs
import { scanEnvVars, scanSources, profileBypasses, renderInventory, readmeInventory, repoRoot, BEGIN, END, injectedEnvScopes } from './envVarScan.mjs'

/**
 * The configuration section of the README must describe the code that is here.
 *
 * It did not. Three separate contradictions, each of which sent a new user
 * somewhere the engine would not follow:
 *
 *  - `LOCALCODE_PROVIDER` was documented as defaulting to `ollama`. `config.ts`
 *    coalesced to `llama-cpp`, and read no profile at all, so the Ollama Quick
 *    Start — which sets no environment anywhere — started the llama.cpp direct
 *    provider and looked for a GGUF that nothing had downloaded.
 *  - `LOCALCODE_MODEL` was marked *required*. It resolves from the profile, and
 *    since the bundled-profile fix it resolves on a fresh clone with no
 *    environment at all.
 *  - "All config via environment variables. No config files required." The
 *    engine loads a YAML profile between the environment and the built-in
 *    defaults, and for most fields that profile is where the value comes from.
 *
 * And the table listed 23 of the 65 variables the engine reads.
 *
 * The response is not a better-maintained table. A hand-written statement of a
 * machine-checkable fact decays the moment someone adds a variable in a hurry,
 * and nothing in the suite notices. So the shortlist stays — curated prose is
 * worth having — and everything a machine can check is checked here:
 *
 *  1. The generated inventory in the README is current (test 2).
 *  2. Nothing in the shortlist has been deleted from the code (test 3).
 *  3. Every default the shortlist states matches the value the engine would
 *     actually use, resolved through the same layers the engine resolves
 *     through: profile first, built-in fallback second (test 4).
 *
 * (3) is the check that would have caught the original finding.
 *
 * F319 (2026-12-08), what (3) let through and what closes it:
 *
 *  - The comparison was `cell.includes(value)`. The scan read `0` for
 *    `LOCALCODE_MAX_ITERATIONS` (the dashboard's `Number(X ?? 0) || null`, where
 *    the loop's own `Number(X) || 500` was a shape it did not read), and the row
 *    "`500` (also when set to `0`)" passed because the text has a 0 in it. The
 *    default a row states is now its FIRST backticked value, compared whole.
 *  - A row whose default the scan cannot derive was skipped without a word, and
 *    the `LOCALCODE_CONTEXT_LENGTH` row of F291 was one of them: nothing compared
 *    its "`65536` from the shipped profile" with anything. Such rows are now
 *    named, each with why (`STATED_NOT_COMPARED`), and the list is exact.
 *  - Nothing looked for a second read site. F291 was one: `loadConfig` resolved
 *    the variable against the profile, and the Ollama path read the variable
 *    again on its own and never saw the profile's value. `profileBypasses` now
 *    lists every such read, and the list is exact too.
 *
 * What this still cannot see: a path that reads neither the variable nor the
 * resolved configuration. That is a test of the path itself
 * (`engine/__tests__/bootstrapProvider.test.ts` for F291), not of a table.
 */

type ScanSite = { file: string; line: number; def: string | null; profileKey: string | null; mention: boolean; write: boolean }
type ScanEntry = { defaults: string[]; profileKeys: string[]; files: string[]; sites: ScanSite[] }

const vars: Record<string, ScanEntry> = scanEnvVars()
const readme = readFileSync(join(repoRoot, 'README.md'), 'utf-8').split('\r\n').join('\n')

/** The profile a fresh clone gets, read off disk — not through `loadProfile`, */
/** which would return whatever the developer running the suite has in ~/.cynco. */
const shipped = parseYaml(
  readFileSync(join(repoRoot, 'engine', 'profiles', 'templates', 'default.yaml'), 'utf-8'),
) as Record<string, unknown>

/** Rows of the hand-written shortlist: `| \`NAME\` | default | purpose |`. */
function curatedRows(): { name: string; def: string }[] {
  const start = readme.indexOf('| Variable | Default | Purpose |')
  if (start === -1) return []
  const end = readme.indexOf('### Full inventory', start)
  const block = readme.slice(start, end === -1 ? undefined : end)
  return [...block.matchAll(/^\|\s*`(LOCALCODE_[A-Z0-9_]+)`\s*\|([^|]*)\|/gm)]
    .map(m => ({ name: m[1]!, def: m[2]!.trim() }))
}

/**
 * What the engine would use for this variable with nothing set — resolved the
 * way `config.ts` resolves it: the shipped profile's value if it names one,
 * otherwise the built-in literal.
 *
 * Returns null when the scan derived neither, which means "not checkable here",
 * not "no default". Asserting against a value nobody measured is the habit that
 * produced the finding.
 */
function effectiveDefault(name: string): string | null {
  const entry = vars[name]
  if (!entry) return null
  for (const key of entry.profileKeys) {
    if (shipped[key] != null) return String(shipped[key])
  }
  return entry.defaults.length === 1 ? entry.defaults[0]! : null
}

/**
 * The default a shortlist row states: its first backticked value, or null when
 * the cell has none ("—", "unset", "tries both"). Whatever follows in the cell
 * is explanation, and may hold other values ("built-in `0.7`", "also when set
 * to `0`") that are not the default.
 */
function statedDefault(cell: string): string | null {
  const m = /`([^`]+)`/.exec(cell)
  return m ? m[1]! : null
}

/** `1.0` in the README and `1` out of the YAML are one value; `500` and `0` are not. */
function sameValue(a: string, b: string): boolean {
  if (a === b) return true
  const num = /^-?\d+(?:\.\d+)?$/
  return num.test(a) && num.test(b) && Number(a) === Number(b)
}

/**
 * Shortlist rows that state a value the scan cannot derive, so nothing here
 * compares it with the code. Each has its read site's shape as the reason. The
 * list is exact: a new row of this kind, or a row the scan stops being able to
 * read, fails the guard until it is named here, and a row the scan learns to
 * read fails it until it is taken out. Before F319 these were skipped in
 * silence, the context row of F291 among them.
 */
const STATED_NOT_COMPARED: Record<string, string> = {
  LOCALCODE_SPEC_TYPE: 'the cell names the profile block (`runtime:`), not a value; resolved through config.runtime in bootstrapProvider',
  LOCALCODE_SPEC_DRAFT_N: 'the cell names the profile block (`runtime:`), not a value; resolved through config.runtime in bootstrapProvider',
  LOCALCODE_MODELS_DIR: 'a folder computed from the CynCo home (engine/paths.ts)',
  LOCALCODE_GUARD_DIR: 'returned inside an object literal after a two-part guard (engine/paths.ts, guardDirSource)',
  LOCALCODE_AUDIT_DIR: 'depends on the platform (engine/paths.ts, auditDir)',
  LOCALCODE_EMBED_MODEL: 'falls back to a constructor parameter (engine/index/embedClient.ts)',
  LOCALCODE_BRAIN: 'on unless the value is `off`, tested after a trim (engine/brain/brainSwitch.ts)',
  LOCALCODE_JLENS: 'off unless the value is `on`, tested after a trim (engine/brain/brainSwitch.ts)',
  LOCALCODE_LLAMA_IDLE_UNLOAD_MS: 'read through a local helper, `nonNeg(env.X, 0)` (engine/llama/lazyLoad.ts)',
  LOCALCODE_LLAMA_LAZY_WAIT_MS: 'falls back to a named constant, 30 * 60 * 1000 (engine/llama/lazyLoad.ts)',
  LOCALCODE_FALLBACK_MODEL: 'falls back to a named constant (engine/llama/busyFallback.ts)',
  LOCALCODE_VISION_MODEL: 'falls back to a named constant (engine/vision/settings.ts)',
  LOCALCODE_CACHE_RAM: 'derived at launch from the context and the checkpoint cost (engine/llama/processManager.ts)',
}

/**
 * Read sites that resolve a profile-backed variable outside the file that
 * resolves it against the profile, each with why it may stand. Exact, as above.
 */
const CLASSIFIED_BYPASSES: Record<string, string> = {
  'LOCALCODE_BASE_URL @ engine/engine/callModel.ts':
    '`defaultGetProvider`, used only when a caller injects no provider; the loop and the sub-agent both inject theirs ' +
    '(`getProvider: () => this.provider`), so no production call reaches it. A caller without a provider would get the ' +
    'variable or localhost:11434 and never a profile\'s `base_url`.',
}

describe('the README configuration section describes this code', () => {
  it('the scan finds the variables it is supposed to find', () => {
    // Guards the guard. Every assertion below is over `vars` or over rows keyed
    // by it; a scanner that silently returned {} would make all of them pass.
    expect(Object.keys(vars).length).toBeGreaterThan(40)
    expect(Object.keys(vars)).toContain('LOCALCODE_MODEL')
    expect(vars['LOCALCODE_PROVIDER']!.defaults).toEqual(['llama-cpp'])
    // Read through a helper (`envInt('...')`), not `process.env.X`. If the
    // scanner loses this shape it reports three documented variables as
    // nonexistent and fails the next test on its own blind spot.
    expect(Object.keys(vars)).toContain('LOCALCODE_UBATCH_SIZE')
    // Read as `env.X` inside a function whose `env` parameter defaults to
    // process.env (projects mode, final review M2). A scanner blind to that
    // shape listed none of the three.
    expect(vars['LOCALCODE_PROJECTS_HOME']).toMatchObject({ defaults: ['~/cynco-projects'], files: ['engine/projects/layout.ts'] })
    expect(vars['LOCALCODE_PROJECTS_EMBED_MODEL']).toMatchObject({ defaults: ['nomic-embed-text'], files: ['engine/projects/ingest.ts'] })
    expect(vars['LOCALCODE_PROJECTS_RETRIEVAL_SHARE']).toMatchObject({ defaults: ['0.15'], files: ['engine/projects/retrieval.ts'] })
  })

  it('an injected-env scope covers the parameter list and body of an env = process.env function, and nothing else', () => {
    const src = [
      "const outside = env.LOCALCODE_NOT_A_READ",
      "export function a(env: NodeJS.ProcessEnv = process.env): string {",
      "  const v = env.LOCALCODE_A",
      "  return v && v.trim() ? v : 'x'",
      "}",
      "export const b = ({ env = process.env } = {}) => env.LOCALCODE_B ?? 'y'",
      "function c(env: Record<string, string | undefined>) { return env.LOCALCODE_C }",
    ].join('\n')
    const scopes: [number, number][] = injectedEnvScopes(src)
    const covered = (needle: string) => scopes.some(([f, t]) => { const i = src.indexOf(needle); return i >= f && i < t })
    expect(covered('LOCALCODE_A')).toBe(true)
    expect(covered('LOCALCODE_B')).toBe(true)
    expect(covered('LOCALCODE_C')).toBe(false) // no process.env default: an injected value, not the environment
    expect(covered('LOCALCODE_NOT_A_READ')).toBe(false)
  })

  it('the generated inventory in README.md is current', () => {
    const current = readmeInventory()
    expect(
      current,
      `README.md is missing the generated block. Put these markers where the inventory belongs:\n${BEGIN}\n${END}`,
    ).not.toBeNull()
    expect(
      current,
      'the README env inventory is stale — a variable was added, removed, or its default changed ' +
        'without the docs following. Run: bun scripts/generate-env-docs.mjs',
    ).toBe(renderInventory())
  })

  it('every variable in the shortlist still exists in the code', () => {
    const rows = curatedRows()
    expect(rows.length, 'the shortlist table moved or changed shape').toBeGreaterThan(10)
    const phantom = rows.filter(r => vars[r.name] == null).map(r => r.name)
    expect(
      phantom,
      `documented but never read by the engine: ${phantom.join(', ')}. A row for a variable that ` +
        'does nothing is worse than no row — it sends a user to set something and wait for an ' +
        'effect that cannot arrive.',
    ).toEqual([])
  })

  it('every default the shortlist states is the default the engine would use', () => {
    const rows = curatedRows()
    const wrong: string[] = []
    for (const { name, def } of rows) {
      const effective = effectiveDefault(name)
      if (effective === null) continue // not derivable: named in the next test when the row states a value
      const stated = statedDefault(def)
      if (stated === null || !sameValue(stated, effective)) {
        wrong.push(`${name}: README says "${def}", code resolves to "${effective}"`)
      }
    }
    expect(
      wrong,
      'the configuration table contradicts the code (the default a row states is its first backticked value):\n  ' + wrong.join('\n  '),
    ).toEqual([])

    // Non-vacuity: `continue` above skips anything not derivable, so a scan that
    // derived nothing would leave `wrong` empty and pass. Most of the rows that
    // state a value must actually have been compared.
    const compared = rows.filter(r => effectiveDefault(r.name) !== null).length
    expect(compared, 'too few shortlist rows had a derivable default, so little was compared').toBeGreaterThan(20)
  })

  it('a row that states a value the scan cannot derive is named, not skipped in silence (F319)', () => {
    const notCompared = curatedRows()
      .filter(r => statedDefault(r.def) !== null && effectiveDefault(r.name) === null)
      .map(r => r.name)
      .sort()
    expect(
      notCompared,
      'the rows whose stated default nothing compares with the code changed. A row that is new here: either the ' +
        'scan learns its read site (envVarScan.mjs) or it is added to STATED_NOT_COMPARED with the reason. A row ' +
        'that is gone from here is compared now: take it out of STATED_NOT_COMPARED.',
    ).toEqual(Object.keys(STATED_NOT_COMPARED).sort())
  })

  it('the comparison is of whole values: a row passes on its first backticked value, not on a digit somewhere in the cell (F319)', () => {
    // The row that passed while the scan read `0`: "`500` (also when set to `0`)".includes('0').
    expect(statedDefault('`500` (also when set to `0`)')).toBe('500')
    expect(sameValue('500', '0')).toBe(false)
    expect(sameValue('65536', '6')).toBe(false)
    // The shipped profile's `temperature: 1.0` comes out of the YAML as 1.
    expect(sameValue(statedDefault('`1.0` from the shipped profile (built-in `0.7`)')!, '1')).toBe(true)
    expect(statedDefault('unset (off)')).toBeNull()
  })

  it('the section does not claim configuration is environment-only', () => {
    // The engine loads YAML profiles. It always did; the claim was never true,
    // and it is the reason a user who hit an unexpected model had nowhere to
    // look. Removing the claim is not enough — the precedence has to be stated,
    // or the next reader infers environment-only from the table's shape.
    expect(readme).not.toContain('No config files required')
    const section = readme.slice(readme.indexOf('## Configuration'), readme.indexOf('### Full inventory'))
    expect(section).toContain('.cynco/profiles/')
    expect(section).toContain('LOCALCODE_PROFILE')
  })
})

/** The scan of one made-up source file: `{ NAME: entry }`. */
const scanOf = (text: string, rel = 'engine/x.ts'): Record<string, ScanEntry> => scanSources([{ rel, text }])

describe('the scan reads a fallback where it stands, not the first literal after the read (F319)', () => {
  it('a read inside a number parser falls back to what stands after the parser', () => {
    // The loop's cap, the health timeout and the snapshot interval are written this way,
    // and the scan read none of the three.
    expect(scanOf('const a = Number(process.env.LOCALCODE_A) || 500')['LOCALCODE_A']!.defaults).toEqual(['500'])
    expect(scanOf('const b = Number(process.env.LOCALCODE_B) || 300_000')['LOCALCODE_B']!.defaults).toEqual(['300000'])
    expect(scanOf('const c = parseInt(process.env.LOCALCODE_C!, 10) || 8')['LOCALCODE_C']!.defaults).toEqual(['8'])
  })

  it('a zero inside the parser is no default when the parser\'s result is then replaced', () => {
    // engine/dashboard/server.ts: unset gives Number(0), which is falsy, so the site answers null.
    // The scan read `0` here, and that 0 stood in the README as the default of the loop's cap.
    expect(scanOf('x = { maxIterations: Number(process.env.LOCALCODE_D ?? 0) || null }')['LOCALCODE_D']!.defaults).toEqual([])
    expect(scanOf('const e = Number(process.env.LOCALCODE_E ?? 0) || 500')['LOCALCODE_E']!.defaults).toEqual(['500'])
    // A value inside the parser that is not zero is what the site uses: the outer one is never reached.
    expect(scanOf('const f = Number(process.env.LOCALCODE_F ?? 8) || 500')['LOCALCODE_F']!.defaults).toEqual(['8'])
  })

  it('the shapes it already read still read the same', () => {
    expect(scanOf("const g = parseInt(process.env.LOCALCODE_G ?? '2', 10)")['LOCALCODE_G']!.defaults).toEqual(['2'])
    expect(scanOf('const h = Number(process.env.LOCALCODE_H ?? 40)')['LOCALCODE_H']!.defaults).toEqual(['40'])
    expect(scanOf('const i = Number(process.env.LOCALCODE_I ?? 72) * 3600_000')['LOCALCODE_I']!.defaults).toEqual(['72'])
    expect(scanOf("const j = process.env.LOCALCODE_J || '127.0.0.1'")['LOCALCODE_J']!.defaults).toEqual(['127.0.0.1'])
  })

  it('in this tree: the loop\'s 500 is the default of LOCALCODE_MAX_ITERATIONS, and the dashboard\'s "0, else nothing" is none', () => {
    const entry = vars['LOCALCODE_MAX_ITERATIONS']!
    // The code attack (2026-12-14) sets it for its one-shot's child engine and puts the old value back: no default of its own.
    expect(entry.files).toEqual(['engine/bridge/conversationLoop.ts', 'engine/codeattack/attack.ts', 'engine/dashboard/server.ts'])
    expect(entry.defaults).toEqual(['500'])
    expect(vars['LOCALCODE_LLAMA_HEALTH_TIMEOUT_MS']!.defaults).toEqual(['300000'])
    expect(vars['LOCALCODE_SLOT_SNAPSHOT_MS']!.defaults).toEqual(['300000'])
  })
})

describe('a variable the profile backs is resolved in one place (F291, F319)', () => {
  // engine/config.ts, as it resolves the context window: the variable, else the profile.
  const CONFIG_TS = [
    'export function loadConfig(): LocalCodeConfig {',
    '  const profile = loadProfileConfig()',
    '',
    '  // --- contextLength ---',
    '  const contextLengthRaw = process.env.LOCALCODE_CONTEXT_LENGTH',
    '  const contextLengthEnv = contextLengthRaw ? parseInt(contextLengthRaw, 10) : undefined',
    '  const contextLength = contextLengthEnv != null && !Number.isNaN(contextLengthEnv)',
    '    ? contextLengthEnv',
    '    : profile?.context_length ?? undefined',
    '',
    '  // --- baseUrl ---',
    "  const baseUrl = hasEnvVar('LOCALCODE_BASE_URL')",
    '    ? process.env.LOCALCODE_BASE_URL!',
    "    : profile?.base_url ?? 'http://localhost:11434'",
    '}',
  ].join('\n')
  // engine/bootstrapProvider.ts before F291's fix (commit 5f6c2528): the Ollama path read the
  // variable again, on its own, and the profile's context never reached the model.
  const OLLAMA_PATH_BEFORE_F291 = [
    '  async function createOllamaFallback(): Promise<{ provider: Provider; contextLength: number }> {',
    '    const contextLengthExplicit = process.env.LOCALCODE_CONTEXT_LENGTH',
    '      ? parseInt(process.env.LOCALCODE_CONTEXT_LENGTH, 10)',
    '      : undefined',
    '',
    '    let ctx: number',
  ].join('\n')
  const OLLAMA_PATH_AFTER_F291 = [
    '  async function createOllamaFallback(): Promise<{ provider: Provider; contextLength: number }> {',
    '    const contextLengthExplicit = config.contextLength',
    '',
    '    let ctx: number',
    "    throw new Error(`no context window: set LOCALCODE_CONTEXT_LENGTH, or \\`context_length:\\` in the profile`)",
  ].join('\n')

  it('a value read into a const and set against the profile two statements later names the profile key', () => {
    const found = scanOf(CONFIG_TS, 'engine/config.ts')
    expect(found['LOCALCODE_CONTEXT_LENGTH']).toMatchObject({ profileKeys: ['context_length'], defaults: [] })
    // The neighbour below it is not swept up by the walk down the statements.
    expect(found['LOCALCODE_BASE_URL']).toMatchObject({ profileKeys: ['base_url'], defaults: ['http://localhost:11434'] })
  })

  it('the F291 shape: a second read site in another file, which never sees the profile, is found', () => {
    const before = scanSources([
      { rel: 'engine/config.ts', text: CONFIG_TS },
      { rel: 'engine/bootstrapProvider.ts', text: OLLAMA_PATH_BEFORE_F291 },
    ])
    expect(profileBypasses(before)).toEqual([
      { name: 'LOCALCODE_CONTEXT_LENGTH', key: 'context_length', file: 'engine/bootstrapProvider.ts', line: 2 },
    ])
    const after = scanSources([
      { rel: 'engine/config.ts', text: CONFIG_TS },
      { rel: 'engine/bootstrapProvider.ts', text: OLLAMA_PATH_AFTER_F291 },
    ])
    expect(profileBypasses(after)).toEqual([])
  })

  it('a write, a delete and a name inside a string are not read sites', () => {
    const found = scanSources([
      { rel: 'engine/config.ts', text: CONFIG_TS },
      {
        rel: 'engine/other.ts',
        text: [
          "const KEYS = ['LOCALCODE_CONTEXT_LENGTH'] as const",
          'process.env.LOCALCODE_CONTEXT_LENGTH = String(n)',
          'delete process.env.LOCALCODE_CONTEXT_LENGTH',
        ].join('\n'),
      },
    ])
    expect(profileBypasses(found)).toEqual([])
  })

  it('in this tree: no read site goes round the profile unclassified', () => {
    const found = (profileBypasses(vars) as { name: string; key: string; file: string; line: number }[])
      .map(b => `${b.name} @ ${b.file}`)
    expect(
      found.sort(),
      'a variable that loadConfig resolves against the profile is read again somewhere else, so that path never ' +
        'sees the profile\'s value (F291). Read the configuration there (`config.<field>`), or, when the read is ' +
        'right as it is, add it to CLASSIFIED_BYPASSES with the reason.',
    ).toEqual(Object.keys(CLASSIFIED_BYPASSES).sort())
  })

  it('in this tree: the context row of F291 is compared with the shipped profile, where it was skipped', () => {
    expect(vars['LOCALCODE_CONTEXT_LENGTH']!.profileKeys).toEqual(['context_length'])
    expect(effectiveDefault('LOCALCODE_CONTEXT_LENGTH')).toBe(String(shipped['context_length']))
    expect(curatedRows().map(r => r.name)).toContain('LOCALCODE_CONTEXT_LENGTH')
  })
})
