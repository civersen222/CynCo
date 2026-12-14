/**
 * Every GitHub Actions workflow of this repository says what its token may do, and it may read the code and
 * nothing more (GitHub code scanning alerts 56 and 57, review of 2026-12-14:
 * docs/reviews/2026-12-14-code-scanning-triage.md).
 *
 * A workflow without a `permissions` block runs with the repository's default token, which on a repository made
 * before 2023 can write to the code, the pull requests and the releases. A step that is compromised (an action
 * whose tag was moved, a dependency's install script) then holds that token. CI only checks out the code, caches
 * and uploads its own artifact, and none of those need the token to write anything.
 */
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { parse } from 'yaml'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const dir = join(root, '.github', 'workflows')
const files = readdirSync(dir).filter(f => /\.ya?ml$/.test(f))

/** The scopes a workflow or a job of it is allowed: read of the code, and nothing else unless named here with its reason. */
const ALLOWED: Record<string, string> = { contents: 'read' }

function judge(where: string, permissions: unknown): string[] {
  if (permissions === undefined) return []
  if (typeof permissions !== 'object' || permissions === null) return [`${where}: permissions is ${JSON.stringify(permissions)}, not a map of scopes`]
  return Object.entries(permissions as Record<string, unknown>)
    .filter(([scope, level]) => !(level === 'none' || ALLOWED[scope] === level))
    .map(([scope, level]) => `${where}: ${scope}: ${String(level)} is more than this repository's CI needs`)
}

describe('GitHub Actions workflows hold a read-only token', () => {
  it('finds the workflows', () => {
    expect(files.length).toBeGreaterThan(0)
  })

  for (const f of files) {
    it(`${f} declares its permissions at the top and grants no write`, () => {
      const wf = parse(readFileSync(join(dir, f), 'utf-8')) as { permissions?: unknown; jobs?: Record<string, { permissions?: unknown }> }
      expect(wf.permissions, `${f} has no top-level permissions block`).toBeDefined()
      const faults = [
        ...judge(`${f} (top level)`, wf.permissions),
        ...Object.entries(wf.jobs ?? {}).flatMap(([id, job]) => judge(`${f} job ${id}`, job?.permissions)),
      ]
      expect(faults).toEqual([])
    })
  }
})
