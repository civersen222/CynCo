/**
 * The executor tells its caller how far a call got (R2): `asked` before an approval card,
 * `started` before the tool's first effect, and neither for a call refused before either.
 * The loop journals both, and a resume says from them whether a call ran
 * (engine/session/repairTail.ts). Both ways of asking are covered: the ordinary approval and
 * a project chat's grader.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ToolExecutor, type Grader } from '../../tools/executor.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const folder = (): string => { const d = mkdtempSync(join(tmpdir(), 'execute-hooks-')); dirs.push(d); return d }

/** An executor whose every step is written to `order`, in the order it happened. */
function setup(answer: boolean | 'unanswered', grader?: Grader) {
  const cwd = folder()
  const order: string[] = []
  const ex = new ToolExecutor({ cwd, requestApproval: async () => { order.push('card'); return answer } })
  if (grader) ex.setGrader(grader)
  // `started` notes whether the file already exists when it is told: it must not.
  const hooks = { asked: () => { order.push('asked') }, started: () => { order.push(existsSync(join(cwd, 'notes.md')) ? 'started after the write' : 'started') } }
  const write = () => ex.execute('Write', { file_path: 'notes.md', content: 'the notes' }, undefined, hooks)
  return { cwd, order, write }
}

const risky: Grader = () => ({ level: 'risky', reason: 'writes a file' })
const dangerous: Grader = () => ({ level: 'dangerous', reason: 'never in a project' })

describe('the hooks of ToolExecutor.execute', () => {
  it('an approved call: asked before the card, started after it and before the file exists', async () => {
    const { cwd, order, write } = setup(true)
    const r = await write()
    expect(r.isError).toBe(false)
    expect(order).toEqual(['asked', 'card', 'started'])
    expect(readFileSync(join(cwd, 'notes.md'), 'utf-8')).toBe('the notes')
  })

  it('a denied call and an unanswered one: asked, never started, nothing written', async () => {
    for (const answer of [false, 'unanswered'] as const) {
      const { cwd, order, write } = setup(answer)
      expect((await write()).isError).toBe(true)
      expect(order).toEqual(['asked', 'card'])
      expect(existsSync(join(cwd, 'notes.md'))).toBe(false)
    }
  })

  it('a project chat\'s grader: a risky call is asked the same way, a refused one neither asked nor started', async () => {
    const approved = setup(true, risky)
    expect((await approved.write()).isError).toBe(false)
    expect(approved.order).toEqual(['asked', 'card', 'started'])

    const refused = setup(true, dangerous)
    expect((await refused.write()).output).toMatch(/^Refused: never in a project/)
    expect(refused.order).toEqual([])
    expect(existsSync(join(refused.cwd, 'notes.md'))).toBe(false)
  })

  it('a start that its caller cannot record refuses the call: nothing runs, and the reason is the caller\'s', async () => {
    const cwd = folder()
    const ex = new ToolExecutor({ cwd, requestApproval: async () => true, approveAll: true })
    const r = await ex.execute('Write', { file_path: 'a.md', content: 'a' }, undefined, { started: () => 'Not run: the start could not be recorded.' })
    expect(r).toEqual({ output: 'Not run: the start could not be recorded.', isError: true })
    expect(existsSync(join(cwd, 'a.md'))).toBe(false)
  })

  it('a call that needs no card is started without being asked', async () => {
    const cwd = folder()
    const order: string[] = []
    const ex = new ToolExecutor({ cwd, requestApproval: async () => { order.push('card'); return true }, approveAll: true })
    await ex.execute('Write', { file_path: 'a.md', content: 'a' }, undefined, { asked: () => { order.push('asked') }, started: () => { order.push('started') } })
    expect(order).toEqual(['started'])
  })
})
