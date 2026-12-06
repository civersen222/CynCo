/**
 * Every engine package with three or more source files carries a CLAUDE.md:
 * purpose, key files, the important types/functions with file:line refs, and
 * gotchas — the form Quartermaster keeps per package. A doc that names a file
 * or line that no longer exists is worse than none, so this guard checks every
 * `name.ts:NNN` reference resolves to a real file with at least that many
 * lines, and that the root AGENTS.md links every package doc.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'fs'
import { join } from 'path'
import { misplacedRefs, identifierOf, onLine, symbolRefsIn, LINE_SLACK, BASELINE_PATH } from './packageDocSymbolScan.mjs'

const ENGINE = join(process.cwd(), 'engine')
const MIN_SOURCE_FILES = 3
const SKIP = new Set(['__tests__', 'cybernetics-core']) // cybernetics-core carries its own README

function sourceCount(dir: string): number {
  return readdirSync(dir).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.d.ts')).length
}

const packages = readdirSync(ENGINE)
  .filter(d => !SKIP.has(d) && statSync(join(ENGINE, d)).isDirectory() && sourceCount(join(ENGINE, d)) >= MIN_SOURCE_FILES)
  .sort()

describe('per-package CLAUDE.md', () => {
  it(`covers every engine package with >= ${MIN_SOURCE_FILES} source files`, () => {
    const missing = packages.filter(p => !existsSync(join(ENGINE, p, 'CLAUDE.md')))
    expect(missing, `packages without CLAUDE.md: ${missing.join(', ')}`).toEqual([])
  })

  for (const p of packages) {
    const doc = join(ENGINE, p, 'CLAUDE.md')
    it.skipIf(!existsSync(doc))(`${p}/CLAUDE.md: every file:line reference resolves`, () => {
      const text = readFileSync(doc, 'utf-8')
      const refs = [...text.matchAll(/`?([A-Za-z0-9_./-]+\.(?:ts|mjs)):(\d+)`?/g)]
      expect(refs.length, 'a package doc with no file:line refs is prose, not a map').toBeGreaterThan(0)
      const bad: string[] = []
      for (const [, file, line] of refs) {
        const path = file.includes('/') ? join(process.cwd(), file) : join(ENGINE, p, file)
        if (!existsSync(path)) { bad.push(`${file}:${line} (missing file)`); continue }
        const lines = readFileSync(path, 'utf-8').split('\n').length
        if (Number(line) > lines) bad.push(`${file}:${line} (file has ${lines} lines)`)
      }
      expect(bad, `stale refs: ${bad.join(', ')}`).toEqual([])
      for (const section of ['## Purpose', '## Key files', '## Gotchas']) expect(text).toContain(section)
    })
  }

  // M1 (Phase 4 final review): the length check above passes a ref that points
  // at the wrong line. For every form that ties a symbol to a line (`Sym`
  // (`file.ts:N`), `Sym`, `file.ts:N` and the rest: SYMBOL_REF in
  // packageDocSymbolScan.mjs), the symbol must be on (or within LINE_SLACK of) line N. Pre-existing misplaced refs
  // are a ratchet baseline, like the empty-catch one: none may be added, and a
  // fixed one must leave the baseline.
  it('symbol refs: the named symbol is on the named line (ratchet)', () => {
    const baseline: string[] = JSON.parse(readFileSync(BASELINE_PATH, 'utf-8'))
    const now = misplacedRefs()
    const added = now.filter(r => !baseline.includes(r))
    expect(added, `symbol not on its line (±${LINE_SLACK}) — fix the line number:\n${added.join('\n')}`).toEqual([])
    const fixed = baseline.filter(r => !now.includes(r))
    expect(fixed, `ratchet down — regenerate with \`bun engine/__tests__/guards/packageDocSymbolScan.mjs --write\`:\n${fixed.join('\n')}`).toEqual([])
  })

  it('symbol-ref scan: identifier extraction and line slack', () => {
    expect(identifierOf('ConversationLoop.handleUserMessage')).toBe('handleUserMessage')
    expect(identifierOf('enforced = isEnforced(isS5EnforcementEnabled(), authority)')).toBe('isEnforced')
    expect(identifierOf('listProfiles()')).toBe('listProfiles')
    const lines = ['a', 'b', 'export function foo() {', 'c', 'd', 'e', 'f']
    expect(onLine(lines, 3, 'foo')).toBe(true)
    expect(onLine(lines, 5, 'foo')).toBe(true)
    expect(onLine(lines, 6, 'foo')).toBe(false)
    expect(onLine(['const foobar = 1'], 1, 'foo')).toBe(false)
  })

  it('symbol-ref scan: every form the package docs use that names a symbol and a line (final fix wave of slice M2, item 13)', () => {
    const refs = (s: string) => symbolRefsIn(s).map(r => `${r.sym} @ ${r.file}:${r.line}`)
    expect(refs('**`Sym`** (`a.ts:10`)')).toEqual(['Sym @ a.ts:10'])
    expect(refs('`Sym` (`a.ts:10`)')).toEqual(['Sym @ a.ts:10'])
    expect(refs('`Sym` (`a.ts:10-14`)')).toEqual(['Sym @ a.ts:10'])
    expect(refs('**`Sym`**, `a.ts:10`')).toEqual(['Sym @ a.ts:10'])
    expect(refs('(`Sym`, `a.ts:10`)')).toEqual(['Sym @ a.ts:10'])
    expect(refs('(**`Sym`**, `engine/x/a.ts:10`)')).toEqual(['Sym @ engine/x/a.ts:10'])
    expect(refs('`Sym` at `a.ts:10`')).toEqual(['Sym @ a.ts:10'])
    expect(refs('(`a.ts:3`, `Sym` `a.ts:10`)')).toEqual(['Sym @ a.ts:10'])
    expect(refs('`Sym` (`scripts/x.mjs:7`)')).toEqual(['Sym @ scripts/x.mjs:7'])
    // A pin or a file name in front of a pin names no symbol; a bare pin is left to the length check.
    expect(refs('(`a.ts:3`, `b.ts:10`)')).toEqual([])
    expect(refs('(`gpu.ts`, `gpu.ts:53`)')).toEqual([])
    expect(refs('the exit handler (`a.ts:10`)')).toEqual([])
  })

  it('symbol-ref scan: the forms the residual pass of slice M2 adds (item 5)', () => {
    const refs = (s: string) => symbolRefsIn(s).map(r => `${r.sym} @ ${r.file}:${r.line}`)
    // The two the re-review found unread (bridge/CLAUDE.md, workflows/CLAUDE.md), bold or not, .ts or .mjs, a range.
    expect(refs('`thinkingConfig`, defined at `conversationLoop.ts:2502`, passes')).toEqual(['thinkingConfig @ conversationLoop.ts:2502'])
    expect(refs('**`Sym`** defined at `scripts/x.mjs:7-9`')).toEqual(['Sym @ scripts/x.mjs:7'])
    expect(refs('through `getWorkflowForSkill()` in `engine/skills/workflowSkill.ts:41`.')).toEqual(['getWorkflowForSkill() @ engine/skills/workflowSkill.ts:41'])
    expect(refs('**`Sym`** in `a.ts:10`')).toEqual(['Sym @ a.ts:10'])
    // Named in the brief; no package doc uses them today.
    expect(refs('`Sym` is at `a.ts:10`')).toEqual(['Sym @ a.ts:10'])
    expect(refs('`Sym` (see `a.ts:10`)')).toEqual(['Sym @ a.ts:10'])
    // A constant with its value (bestOfN, vsm, s5).
    expect(refs('(`TEST_RUN_CAP_MS` = 120 s, `sampler.ts:36`, or `capMs`)')).toEqual(['TEST_RUN_CAP_MS @ sampler.ts:36'])
    expect(refs('fixed at `STABILITY_BAND` 0.2, one S3 quantum (`homeostatIntegration.ts:45`)')).toEqual(['STABILITY_BAND @ homeostatIntegration.ts:45'])
    expect(refs('`CONSECUTIVE_UNSTABLE_CAP` 50 (`cyberneticsGovernance.ts:108`)')).toEqual(['CONSECUTIVE_UNSTABLE_CAP @ cyberneticsGovernance.ts:108'])
    expect(refs('`S5_PRODUCTIVITY_HELD` (0.8, `engine/bridge/conversationLoop.ts:212`)')).toEqual(['S5_PRODUCTIVITY_HELD @ engine/bridge/conversationLoop.ts:212'])
    // The symbol named as a branch, a flag or a handler (daemon, bridge, llama).
    expect(refs('(the `isHalt` branch, `missionRunner.ts:467`)')).toEqual(['isHalt @ missionRunner.ts:467'])
    expect(refs('the executor\'s `wrongPath` flag, `engine/tools/types.ts:36`')).toEqual(['wrongPath @ engine/tools/types.ts:36'])
    expect(refs('the child\'s `exit` handler (`processManager.ts:949`)')).toEqual(['exit @ processManager.ts:949'])
    // Free words between a symbol and a pin are no form: the pin may be a line inside (a call, a second look).
    expect(refs('`takeGpuForOneShot` (its second look at `gpu.ts:168`)')).toEqual([])
    expect(refs('`Sym` within `a.ts:10`')).toEqual([])
    expect(refs('`Sym` rows (`a.ts:10`)')).toEqual([])
  })

  it('root AGENTS.md links every package doc', () => {
    const root = join(process.cwd(), 'AGENTS.md')
    expect(existsSync(root)).toBe(true)
    const text = readFileSync(root, 'utf-8')
    const unlinked = packages.filter(p => !text.includes(`engine/${p}/CLAUDE.md`))
    expect(unlinked, `AGENTS.md does not link: ${unlinked.join(', ')}`).toEqual([])
  })
})
