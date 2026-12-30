/**
 * A folder inside the page folder that cannot be listed (an access rule, a
 * broken link) is not a reason to take the page down: every part the outline
 * names was read. The joiner says which folder it could not list and joins.
 *
 * The listing is the one thing made to fail here, for a folder named `locked`:
 * a real folder nobody may list needs an access rule that differs by platform
 * and that an administrator's process ignores.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs')>()
  const readdirSync = (path: unknown, options: unknown): unknown => {
    if (String(path).replace(/\\/g, '/').endsWith('/locked')) {
      throw Object.assign(new Error(`EPERM: operation not permitted, scandir '${String(path)}'`), { code: 'EPERM' })
    }
    return (real.readdirSync as (p: unknown, o: unknown) => unknown)(path, options)
  }
  return { ...real, readdirSync, default: { ...real, readdirSync } }
})

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { assemblePage, loadPage } from '../../dashboard/page.js'

const made: string[] = []
afterEach(() => { while (made.length) rmSync(made.pop()!, { recursive: true, force: true }) })

function folderWithLockedSubfolder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cynco-page-locked-'))
  made.push(dir)
  mkdirSync(join(dir, 's'))
  mkdirSync(join(dir, 'locked'))
  writeFileSync(join(dir, 'page.html'), '<html><head></head>\n/*@part s/one.css*/\n</html>\n')
  writeFileSync(join(dir, 's', 'one.css'), '1\n')
  return dir
}

describe('a folder in the page folder that cannot be listed', () => {
  it('does not stop the join: the page is whole, and the folder is named with the reason', () => {
    const dir = folderWithLockedSubfolder()
    const page = assemblePage(dir)
    expect(page.html).toBe('<html><head></head>\n1\n</html>\n')
    expect(page.unnamed).toHaveLength(1)
    expect(page.unnamed[0]).toMatch(/^locked\/ /)
    expect(page.unnamed[0]).toContain('EPERM')
    expect(page.unnamed[0]).not.toContain(basename(dir))
  })

  it('is served: the engine logs the folder and serves the page, not the page that says it is broken', () => {
    const dir = folderWithLockedSubfolder()
    const logged: string[] = []
    expect(loadPage(dir, l => logged.push(l))).toBe('<html><head></head>\n1\n</html>\n')
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain('locked/')
  })
})
