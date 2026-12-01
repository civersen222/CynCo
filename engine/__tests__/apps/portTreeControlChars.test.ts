/**
 * A process with a control character in its command line, anywhere up the chain from a listener, must not make the
 * port unreadable. Windows PowerShell's ConvertTo-Json writes such a character inside a string as it is (all but the
 * few it has a short escape for), and JSON.parse refuses the whole answer: on 2026-11-30 a shell command carrying an
 * escape character was an ancestor of a test's own listener, `readPortTree` said "could not read who holds port
 * 50062: Bad control character in string literal in JSON at position 3346", and the port's holder read as unknown.
 * In use that is CynCo not knowing which app holds its model port because of what some terminal was started with.
 */
import { describe, expect, it } from 'vitest'
import { readPortTree } from '../../apps/portTree.js'
import { parsePowerShellJson, readListenerAges, readPortListener } from '../../llama/portOwner.js'

const ESC = String.fromCharCode(27), BELL = String.fromCharCode(7), NUL = String.fromCharCode(0)
/** JSON as ConvertTo-Json writes it: the control characters of `s` bare inside the string. */
const bare = (v: unknown, s: string) => JSON.stringify(v).split('@@').join(s)

describe('what PowerShell printed is read even with a control character bare in a string', () => {
  it('readPortTree: an ancestor whose command line carries an escape character is one more ancestor, and nothing is said', async () => {
    const said: string[] = []
    const out = bare([
      { pid: 4242, name: 'node.exe', exe: 'C:/x/node.exe', commandLine: 'node server.js', created: 3 },
      { pid: 4000, name: 'bash.exe', exe: 'C:/x/bash.exe', commandLine: 'bash -c sed s/@@[0m//g', created: 2 },
      { pid: 3000, name: 'cmd.exe', exe: 'C:/Windows/System32/cmd.exe', commandLine: 'cmd /c start', created: 1 },
    ], ESC)
    // As it stands it is not JSON: this is the answer that was thrown away.
    expect(() => JSON.parse(out)).toThrow()
    const tree = await readPortTree(50062, async () => out, l => said.push(l))
    expect(said).toEqual([])
    expect(tree?.listener.pid).toBe(4242)
    expect(tree?.ancestors.map(a => a.pid)).toEqual([4000, 3000])
    // The character is kept as it was, not dropped: the command line is what the process was started with.
    expect(tree?.ancestors[0].commandLine).toBe(`bash -c sed s/${ESC}[0m//g`)
  })

  it('parsePowerShellJson: every control character but tab, line feed and carriage return is written as its escape first', () => {
    expect(parsePowerShellJson(bare({ a: 'x@@y' }, BELL))).toEqual({ a: `x${BELL}y` })
    expect(parsePowerShellJson(bare({ a: 'x@@y' }, NUL))).toEqual({ a: `x${NUL}y` })
    expect(parsePowerShellJson(bare({ a: 'x@@y' }, String.fromCharCode(31)))).toEqual({ a: `x${String.fromCharCode(31)}y` })
    // Space between values is left alone, and what was JSON already reads as before.
    expect(parsePowerShellJson('[\r\n\t{"a": 1},\n {"b": "c\\nd"}]')).toEqual([{ a: 1 }, { b: 'c\nd' }])
    // What is not JSON for another reason is still refused.
    expect(() => parsePowerShellJson('{"a": ')).toThrow()
  })

  it('the model port\'s own two readers take the same answer', async () => {
    const listener = bare({ pid: 7, name: 'llama-server.exe', parentName: 'ba@@sh.exe', parentIsOlder: true }, ESC)
    expect(await readPortListener(8081, async () => listener)).toEqual({ pid: 7, name: 'llama-server.exe', parentName: `ba${ESC}sh.exe`, parentIsOlder: true })
    const ages = bare([{ pid: 7, socketCreatedMs: 5, processCreatedMs: 4, note: 'x@@' }], BELL)
    expect(await readListenerAges(8081, async () => ages, () => {})).toEqual([{ pid: 7, socketCreatedMs: 5, processCreatedMs: 4 }])
  })
})
