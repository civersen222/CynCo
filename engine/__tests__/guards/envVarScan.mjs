/**
 * Inventory of every LOCALCODE_* environment variable the engine reads, with the
 * default each read site falls back to, derived from the source.
 *
 * This exists because the README's configuration table was written by hand and
 * drifted: it named `ollama` as the default provider while `config.ts` coalesced
 * to `llama-cpp`, called `LOCALCODE_MODEL` "required" when it has not been
 * required since the profile loader landed, and listed 23 of the 62 variables
 * the engine actually reads. A hand-maintained list of a machine-checkable fact
 * decays silently; this reads the fact.
 *
 * Used by `configTableMatchesTheCode.test.ts` and by
 * `scripts/generate-env-docs.mjs`, which writes the table into README.md.
 *
 * F319 (2026-12-08): the scan read the first literal after a read as its
 * fallback, and one read site at a time with nothing kept of where. So
 * `Number(process.env.X ?? 0) || null` (the dashboard asking whether a cap is
 * set) gave `LOCALCODE_MAX_ITERATIONS` the default `0`, while the loop's own
 * `Number(process.env.X) || 500` was a shape it did not read; and a variable
 * that `loadConfig` resolves against the profile could be read again in another
 * file, on its own, with nothing to notice it (F291: the Ollama path and the
 * context window). It now reads a fallback that stands after a number parser,
 * follows a value from a const down to the profile key it is set against, keeps
 * every site (`sites`), and `profileBypasses` lists the reads that go round the
 * profile.
 *
 * What it still does not read: a fallback written as a named constant, as a
 * helper's argument (`nonNeg(env.X, 0)`), or computed. Such a site derives
 * nothing, and the table says `*not derived*` for the variable when no site
 * derives anything; it never guesses.
 */
import { readFileSync, readdirSync, statSync } from 'fs'
import { join, dirname, relative } from 'path'
import { fileURLToPath } from 'url'

const here = dirname(fileURLToPath(import.meta.url))
export const engineRoot = join(here, '..', '..')
export const repoRoot = join(here, '..', '..', '..')

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    // Tests set env vars to exercise branches; a name that appears only under
    // __tests__ is not a knob a user can turn, and documenting it would be a
    // lie in the other direction.
    if (name === 'node_modules' || name === '__tests__') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) out.push(p)
  }
  return out
}

/**
 * What a single read site falls back to when the variable is unset.
 *
 * Returns `{ def, profileKey }`. Either may be null, and null means "this
 * scanner could not read a fallback out of the expression", never "there is no
 * fallback" — the two are different and the rendered table says which it is.
 *
 * `profileKey` matters more than it looks: the README claimed "No config files
 * required" while `config.ts` layers a YAML profile between the environment and
 * the built-in default for most of these. A column naming that key is the
 * shortest correction of that claim.
 */
// A literal fallback: a quoted string, or a number (`300_000` is 300000, not 300).
const LIT = `('([^']*)'|"([^"]*)"|\`([^\`]*)\`|-?\\d[\\d_]*(?:\\.\\d+)?)`
/** The value of a LIT match whose four groups start at `m[1]`; null for an empty string. */
const lit = m => {
  const quoted = m[2] ?? m[3] ?? m[4]
  const v = quoted ?? m[1].replace(/_/g, '')
  return v === 'undefined' || v === '' ? null : v
}
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The profile key a value is set against further down, when the read lands in a
 * const first and the statements after it carry it on:
 *
 *   const raw = process.env.X
 *   const parsed = raw ? parseInt(raw, 10) : undefined
 *   const value = parsed != null && !Number.isNaN(parsed)
 *     ? parsed
 *     : profile?.key ?? 'literal'
 *
 * `engine/config.ts` resolves the context window this way. The walk goes down
 * the declarations of the same paragraph (to the first blank line) and stops at
 * the first one that does not use a name it has met: the next setting's
 * `profile?.other_key` is not this one's.
 */
function profileDownTheChain(text, at, first) {
  const lineEnd = text.indexOf('\n', at)
  if (lineEnd === -1) return null
  const paragraph = text.slice(lineEnd + 1).split(/\n\s*\n/)[0]
  const names = new Set([first])
  for (const statement of paragraph.split(/\n(?=\s*(?:const|let)\s)/)) {
    const decl = statement.match(/^\s*(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/)
    if (!decl) break
    const body = statement.slice(decl[0].length)
    if (![...names].some(n => new RegExp(`(?<![\\w$.])${escapeRe(n)}(?![\\w$])`).test(body))) break
    const viaProfile = body.match(new RegExp(`:\\s*profile\\?\\.([a-z_]+)(?:\\s*\\?\\?\\s*${LIT})?`))
    if (viaProfile) return { def: viaProfile[2] ? lit(viaProfile.slice(1)) : null, profileKey: viaProfile[1] }
    names.add(decl[1])
  }
  return null
}

function deriveDefault(text, at, name, readPrefix = 'process\\.env\\.') {
  const tail = text.slice(at, at + 220)
  const read = `${readPrefix}${name}`

  // (process.env.X ?? 'true') !== 'false'  — an opt-OUT flag, on unless disabled
  const wrapped = tail.match(new RegExp(`^\\(?${read}\\s*(?:\\?\\?|\\|\\|)\\s*'(true|false)'\\)?\\s*!==\\s*'(true|false)'`))
  if (wrapped) return { def: String(wrapped[1] !== wrapped[2]), profileKey: null }

  // Bare comparisons. `X !== 'false'` and `X !== '0'` are on-unless-disabled;
  // `X === 'true'` is off-unless-enabled. The sentinel is the disabling value,
  // so the default is its negation.
  if (new RegExp(`^${read}\\s*!==\\s*'(?:false|0)'`).test(tail)) return { def: 'true', profileKey: null }
  if (new RegExp(`^${read}\\s*===\\s*'(?:false|0)'`).test(tail)) return { def: 'true', profileKey: null }
  if (new RegExp(`^${read}\\s*!==\\s*'(?:true|1)'`).test(tail)) return { def: 'false', profileKey: null }
  if (new RegExp(`^${read}\\s*===\\s*'(?:true|1)'`).test(tail)) return { def: 'false', profileKey: null }

  // process.env.X ?? profile?.key ?? 'literal'
  const viaProfile = tail.match(new RegExp(`^${read}\\s*\\?\\?\\s*profile\\?\\.([a-z_]+)(?:\\s*\\?\\?\\s*${LIT})?`))
  if (viaProfile) {
    return { def: viaProfile[2] ? lit(viaProfile.slice(1)) : null, profileKey: viaProfile[1] }
  }

  // hasEnvVar('X') ? process.env.X! : profile?.key ?? 'literal'
  //
  // The read itself carries no fallback here — it is the true branch of a
  // ternary whose false branch is the whole resolution chain. Matching only the
  // read would report these five variables as having no default at all, which
  // is exactly the wrong answer for LOCALCODE_MODEL.
  const ternary = tail.match(new RegExp(`^${read}!(?:\\s*,\\s*10)?\\)?\\s*\\n?\\s*:\\s*profile\\?\\.([a-z_]+)(?:\\s*\\?\\?\\s*${LIT})?`))
  if (ternary) {
    return { def: ternary[2] ? lit(ternary.slice(1)) : null, profileKey: ternary[1] }
  }

  // Number(process.env.X) || 500      parseInt(process.env.X!, 10) || 8
  // Number(process.env.X ?? 0) || null
  //
  // The read is the argument of a number parser and the parser's result is then
  // replaced when it is falsy. Unset, the parser gives NaN, or the number
  // written inside it; a zero or NaN falls through to what stands after the
  // `||`, anything else is the value used. Reading the first literal after the
  // read took the inner `0` of the second form as the default (F319): that
  // site answers null, which is no default at all.
  if (/(?:Number|parseInt|parseFloat)\(\s*$/.test(text.slice(Math.max(0, at - 16), at))) {
    const wrapped = tail.match(new RegExp(`^${read}!?\\s*(?:(?:\\?\\?|\\|\\|)\\s*${LIT}\\s*)?(?:,\\s*\\d+\\s*)?\\)\\s*\\|\\|\\s*(?:${LIT})?`))
    if (wrapped) {
      const inner = wrapped[1] != null ? lit(wrapped.slice(0, 5)) : null
      if (inner != null && Number(inner)) return { def: inner, profileKey: null }
      // A named constant, null or undefined after the `||` is not a literal: nothing is derived.
      return { def: wrapped[5] != null ? lit(wrapped.slice(4, 9)) : null, profileKey: null }
    }
  }

  // process.env.X ?? 'literal'   /  || "literal"  /  ?? 42  /  ?? undefined
  const coalesce = tail.match(new RegExp(`^${read}\\s*(?:\\?\\?|\\|\\|)\\s*${LIT}`))
  if (coalesce) return { def: lit(coalesce), profileKey: null }

  // The read lands in a const first and the fallback is a guard on that const:
  //
  //   const v = env.X                       const n = Number(env.X)
  //   return v && v.trim() ? v : FALLBACK   if (!Number.isFinite(n) || n <= 0) return FALLBACK
  //
  // FALLBACK is a literal, or `join(homedir(), 'a', ...)`, rendered `~/a/...`.
  const bound = text.slice(Math.max(0, at - 60), at).match(/const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:Number\()?$/)
  if (bound) {
    const v = bound[1].replace(/\$/g, '\\$')
    const FALLBACK = `(?:${LIT}|join\\(\\s*homedir\\(\\)\\s*,\\s*((?:'[^']*'\\s*,?\\s*)+)\\))`
    const fallback = m => {
      if (m[5] != null) return '~/' + [...m[5].matchAll(/'([^']*)'/g)].map(x => x[1]).join('/')
      return lit(m)
    }
    const truthy = tail.match(new RegExp(`^${read}\\)?\\s*\\n\\s*return\\s+${v}\\s*&&\\s*${v}\\.trim\\(\\)\\s*\\?\\s*${v}(?:\\.trim\\(\\))?\\s*:\\s*${FALLBACK}`))
    if (truthy) return { def: fallback(truthy), profileKey: null }
    const guard = tail.match(new RegExp(`^${read}\\)?\\s*\\n\\s*if\\s*\\([^\\n]*\\b${v}\\b[^\\n]*\\)\\s*return\\s+${FALLBACK}`))
    if (guard) return { def: fallback(guard), profileKey: null }
    const chained = profileDownTheChain(text, at, bound[1])
    if (chained) return chained
  }

  return { def: null, profileKey: null }
}

/** Is the read at `at` (of `length` characters) an assignment to the variable, or a delete of it? */
function isWrite(text, at, length) {
  if (/^\s*(?:=(?!=)|\?\?=|\|\|=)/.test(text.slice(at + length, at + length + 8))) return true
  return /\bdelete\s+$/.test(text.slice(Math.max(0, at - 12), at))
}

/**
 * Byte ranges of every function whose `env` parameter defaults to
 * `process.env` — `function f(env: NodeJS.ProcessEnv = process.env)`, or a
 * destructured `{ env = process.env }` — from its parameter list to the end of
 * its body. Inside one, `env.LOCALCODE_X` is a read of the process
 * environment exactly as `process.env.LOCALCODE_X` is: the parameter exists
 * only so a test can inject a fake, and with no argument it IS process.env.
 * Projects mode reads all three of its knobs this way; a scanner blind to the
 * shape listed none of them.
 *
 * Bracket matching skips string and template literals but not regex literals
 * or comments — enough for a parameter list and a function body, which is all
 * it is asked to find. A range it cannot close runs to the end of the file.
 */
export function injectedEnvScopes(text) {
  const closer = { '(': ')', '[': ']', '{': '}' }
  // From `open` (an opening bracket), the index of its matching closer, or -1.
  const matchForward = open => {
    const stack = []
    for (let i = open; i < text.length; i++) {
      const c = text[i]
      if (c === "'" || c === '"' || c === '`') {
        for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++
        continue
      }
      if (closer[c]) stack.push(closer[c])
      else if (c === ')' || c === ']' || c === '}') {
        if (stack.pop() !== c) return -1
        if (stack.length === 0) return i
      }
    }
    return -1
  }
  // The `(` of the parameter list that holds `at`: the nearest unmatched one before it.
  const openParenBefore = at => {
    let depth = 0
    for (let i = at - 1; i >= 0; i--) {
      const c = text[i]
      if (c === ')') depth++
      else if (c === '(') { if (depth === 0) return i; depth-- }
    }
    return -1
  }
  const scopes = []
  for (const m of text.matchAll(/(?<![.\w$])env\s*(?::[^=)]+?)?=\s*process\.env\b(?!\s*\.)/g)) {
    const open = openParenBefore(m.index)
    if (open === -1) continue
    const close = matchForward(open)
    if (close === -1) { scopes.push([open, text.length]); continue }
    // A return type, then the body: `{ ... }`, or an arrow's expression to end of line.
    const head = text.slice(close + 1).match(/^\s*(?::[^{;=]*)?\s*(=>)?\s*(\{)?/)
    let end = close
    if (head[2]) {
      const body = close + head[0].length
      const shut = matchForward(body)
      end = shut === -1 ? text.length : shut
    } else if (head[1]) {
      const nl = text.indexOf('\n', close + head[0].length + 1)
      end = nl === -1 ? text.length : nl
    }
    scopes.push([open, end])
  }
  return scopes
}

/**
 * The same, for names reached through a helper rather than a direct index:
 * `envInt('LOCALCODE_UBATCH_SIZE') ?? 2048`.
 *
 * Three llama-server knobs are read only this way, and all three were in the
 * README's hand-written table — so a scanner that looked for `process.env.` and
 * nothing else would have reported them as documented-but-nonexistent and
 * failed the guard on its own blind spot.
 */
function deriveHelperDefault(text, at, name) {
  const tail = text.slice(at, at + 220)
  const m = tail.match(new RegExp(`^'${name}'\\s*\\)\\s*(?:\\?\\?|\\|\\|)\\s*${LIT}`))
  if (!m) return { def: null, profileKey: null }
  return { def: lit(m), profileKey: null }
}

/**
 * Every LOCALCODE_* name in the given sources, each `{ rel, text }`: `rel` is
 * the path the table shows, `text` the file's content.
 *
 * Shape: { NAME: { defaults: string[], profileKeys: string[], files: string[], sites: Site[] } }.
 * `defaults` is the set of distinct fallbacks across all read sites — more than
 * one entry means two call sites disagree about the default, which is worth
 * seeing rather than collapsing. `sites` is every place the name stands, in
 * file and line order: `{ file, line, def, profileKey, mention, write }`.
 * `mention` is a name inside quotes (a helper's argument such as
 * `envInt('X')`, or a list of names); `write` is an assignment or a delete.
 * A site that is neither is a read of the variable's value.
 */
export function scanSources(sources) {
  const found = {}
  for (const { rel, text } of sources) {
    const lineStarts = [0]
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lineStarts.push(i + 1)
    const lineOf = at => {
      let lo = 0, hi = lineStarts.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (lineStarts[mid] <= at) lo = mid
        else hi = mid - 1
      }
      return lo + 1
    }
    const record = (name, at, { def, profileKey }, flags) => {
      const entry = (found[name] ??= { defaults: [], profileKeys: [], files: [], sites: [] })
      if (!entry.files.includes(rel)) entry.files.push(rel)
      if (def != null && !entry.defaults.includes(def)) entry.defaults.push(def)
      if (profileKey != null && !entry.profileKeys.includes(profileKey)) entry.profileKeys.push(profileKey)
      entry.sites.push({ file: rel, line: lineOf(at), def, profileKey, mention: false, write: false, ...flags })
    }
    for (const m of text.matchAll(/(process\.env\.|')(LOCALCODE_[A-Z0-9_]+)/g)) {
      const name = m[2]
      if (m[1] === "'") record(name, m.index, deriveHelperDefault(text, m.index, name), { mention: true })
      else record(name, m.index, deriveDefault(text, m.index, name), { write: isWrite(text, m.index, m[0].length) })
    }
    // `env.LOCALCODE_X` where `env` is a parameter defaulting to process.env.
    const seen = new Set()
    for (const [from, to] of injectedEnvScopes(text)) {
      const scope = text.slice(from, to)
      for (const m of scope.matchAll(/(?<![.\w$])env\.(LOCALCODE_[A-Z0-9_]+)/g)) {
        const at = from + m.index
        if (seen.has(at)) continue // nested scopes see the same read twice
        seen.add(at)
        record(m[1], at, deriveDefault(text, at, m[1], 'env\\.'), { write: isWrite(text, at, m[0].length) })
      }
    }
  }
  for (const entry of Object.values(found)) {
    entry.defaults.sort()
    entry.profileKeys.sort()
    entry.files.sort()
    entry.sites.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1))
  }
  return Object.fromEntries(Object.entries(found).sort(([a], [b]) => a.localeCompare(b)))
}

/** Every LOCALCODE_* name the engine reads outside its tests: `scanSources` over `engine/`. */
export function scanEnvVars() {
  return scanSources(walk(engineRoot).map(file => ({
    rel: relative(repoRoot, file).replace(/\\/g, '/'),
    text: readFileSync(file, 'utf-8'),
  })))
}

/**
 * Reads of a profile-backed variable that go round the profile: the variable is
 * set against a profile key in one file (`engine/config.ts`, where the
 * environment and the profile meet), and its value is read again in another
 * file. That second site sees the variable or its own fallback and never the
 * profile's value, which is how a profile's `context_length` did not reach
 * Ollama (F291). One entry per variable and file, at the first such read:
 * `{ name, key, file, line }`.
 *
 * It sees direct reads only. A name handed to a helper (`set('X')`,
 * `envInt('X')`) is a `mention` and is not listed, and a path that should read
 * the resolved configuration and reads nothing at all leaves no site to find.
 */
export function profileBypasses(vars) {
  const out = []
  for (const [name, entry] of Object.entries(vars)) {
    const resolving = entry.sites.filter(s => s.profileKey != null)
    if (resolving.length === 0) continue
    const home = new Set(resolving.map(s => s.file))
    const listed = new Set()
    for (const s of entry.sites) {
      if (s.mention || s.write || home.has(s.file) || listed.has(s.file)) continue
      listed.add(s.file)
      out.push({ name, key: resolving[0].profileKey, file: s.file, line: s.line })
    }
  }
  return out
}

export const BEGIN = '<!-- BEGIN GENERATED ENV INVENTORY -->'
export const END = '<!-- END GENERATED ENV INVENTORY -->'

/** The markdown between the markers, generated from the scan. */
export function renderInventory(vars = scanEnvVars()) {
  const rows = Object.entries(vars).map(([name, { defaults, profileKeys, files }]) => {
    // Never invent a default. A blank fallback is reported as "not derived",
    // which is a statement about the scanner, not about the code — the whole
    // finding this file answers is a table that stated a default it had not
    // checked.
    const def = defaults.length === 0 ? '*not derived*' : defaults.map(d => `\`${d}\``).join(' / ')
    const key = profileKeys.length === 0 ? '—' : profileKeys.map(k => `\`${k}\``).join(', ')
    return `| \`${name}\` | ${def} | ${key} | ${files.map(f => `\`${f}\``).join(', ')} |`
  })
  return [
    BEGIN,
    '',
    '<!-- Generated by scripts/generate-env-docs.mjs. Do not edit by hand.',
    '     Regenerate with: bun scripts/generate-env-docs.mjs -->',
    '',
    `Every \`LOCALCODE_*\` variable the engine reads — ${rows.length} of them — with the fallback`,
    'each read site uses when it is unset, and the profile key (if any) that sits between the',
    'two. Read out of the source by `scripts/generate-env-docs.mjs`, so it cannot drift from',
    'the code the way a hand-written list does.',
    '',
    '`*not derived*` is a statement about the generator, not about the engine: the read site',
    'resolves in a shape the scanner does not recognise, so no default is claimed for it. Two',
    'values separated by `/` mean two read sites disagree.',
    '',
    'A default shown is what at least one read site falls back to. A site whose fallback is a',
    'named constant, a helper\'s argument or computed adds nothing to the cell, so a variable read',
    'in several files may fall back to something else in one of them. Where a profile key is',
    'named, the profile\'s value comes before the default.',
    '',
    '| Variable | Default when unset | Profile key | Read in |',
    '|----------|--------------------|-------------|---------|',
    ...rows,
    '',
    END,
  ].join('\n')
}

/** The current README block, or null when the markers are missing. */
export function readmeInventory() {
  const readme = readFileSync(join(repoRoot, 'README.md'), 'utf-8').split('\r\n').join('\n')
  const start = readme.indexOf(BEGIN)
  const end = readme.indexOf(END)
  if (start === -1 || end === -1) return null
  return readme.slice(start, end + END.length)
}
