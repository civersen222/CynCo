import { describe, expect, it } from 'bun:test'
import { editTool } from '../../tools/impl/edit.js'
import { writeFileSync, readFileSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const TMP = join(tmpdir(), 'localcode-test-edit-' + Date.now())

describe('Edit tool', () => {
  it('has correct metadata', () => {
    expect(editTool.name).toBe('Edit')
    expect(editTool.tier).toBe('approval')
  })

  it('replaces a string in a file', async () => {
    mkdirSync(TMP, { recursive: true })
    const path = join(TMP, 'edit.ts')
    writeFileSync(path, 'const x = "old"\nconst y = 2\n')
    const result = await editTool.execute({
      file_path: path, old_string: 'const x = "old"', new_string: 'const x = "new"',
    }, TMP)
    expect(result.isError).toBe(false)
    expect(readFileSync(path, 'utf-8')).toBe('const x = "new"\nconst y = 2\n')
    rmSync(TMP, { recursive: true, force: true })
  })

  it('errors when old_string not found', async () => {
    mkdirSync(TMP, { recursive: true })
    const path = join(TMP, 'edit2.ts')
    writeFileSync(path, 'hello world')
    const result = await editTool.execute({
      file_path: path, old_string: 'no match', new_string: 'replacement',
    }, TMP)
    expect(result.isError).toBe(true)
    expect(result.output).toContain('not found')
    rmSync(TMP, { recursive: true, force: true })
  })

  it('errors when old_string matches multiple times without replace_all', async () => {
    mkdirSync(TMP, { recursive: true })
    const path = join(TMP, 'edit3.ts')
    writeFileSync(path, 'aaa\naaa\n')
    const result = await editTool.execute({
      file_path: path, old_string: 'aaa', new_string: 'bbb',
    }, TMP)
    expect(result.isError).toBe(true)
    expect(result.output).toContain('not unique')
    rmSync(TMP, { recursive: true, force: true })
  })

  it('replaces all when replace_all is true', async () => {
    mkdirSync(TMP, { recursive: true })
    const path = join(TMP, 'edit4.ts')
    writeFileSync(path, 'aaa\naaa\n')
    const result = await editTool.execute({
      file_path: path, old_string: 'aaa', new_string: 'bbb', replace_all: true,
    }, TMP)
    expect(result.isError).toBe(false)
    expect(readFileSync(path, 'utf-8')).toBe('bbb\nbbb\n')
    rmSync(TMP, { recursive: true, force: true })
  })
})

// F351. JavaScript reads a replacement STRING for `$$`, `$&`, `` $` `` and `$'`.
// new_string was handed to String.replace as one, so code that holds any of
// them was written wrong, with the rest of the file pasted in for `$'`, and the
// call still answered "Edited". Every expected text here is put together by
// hand, never by a replace. Two of the cases passed before the fix and are
// kept as pins, not as proof: `$1` (JavaScript expands no group for a plain
// string that is searched for) and replace_all (which never used a replacement
// string). The others were seen failing first.
describe('Edit tool writes new_string as it was given (F351)', () => {
  const cases: Array<[string, string]> = [
    ['the matched text, $&', "s.replace(/x/, '$&!')"],
    ['a dollar pair, $$', 'echo "pid $$"'],
    ["what follows the match, $'", "if re.match(r'^abc$', s):"],
    ['what precedes the match, $`', 'x = `cost: $`'],
    ['a group reference, $1', "s.replace(/(a)/, '$1$1')"],
    ['all of them on one line', "s.replace(/x/, '$&!') // pid $$, tail $' and head $`"],
  ]

  for (const [what, newStr] of cases) {
    it(`a single replacement that holds ${what}`, async () => {
      const dir = join(tmpdir(), 'localcode-test-edit-dollar-' + Date.now() + '-' + Math.random().toString(16).slice(2))
      mkdirSync(dir, { recursive: true })
      const path = join(dir, 'dollar.txt')
      writeFileSync(path, 'before\nOLD\nafter\n')
      const result = await editTool.execute({ file_path: path, old_string: 'OLD', new_string: newStr }, dir)
      expect(result.isError).toBe(false)
      expect(readFileSync(path, 'utf-8')).toBe('before\n' + newStr + '\nafter\n')
      rmSync(dir, { recursive: true, force: true })
    })
  }

  it('the same in a CRLF file, which stays CRLF', async () => {
    const dir = join(tmpdir(), 'localcode-test-edit-dollar-crlf-' + Date.now())
    mkdirSync(dir, { recursive: true })
    const path = join(dir, 'dollar.txt')
    const newStr = "if re.match(r'^abc$', s):\n    pid = '$$'"
    writeFileSync(path, 'before\r\nOLD\r\nafter\r\n')
    const result = await editTool.execute({ file_path: path, old_string: 'OLD', new_string: newStr }, dir)
    expect(result.isError).toBe(false)
    expect(readFileSync(path, 'utf-8')).toBe("before\r\nif re.match(r'^abc$', s):\r\n    pid = '$$'\r\nafter\r\n")
    rmSync(dir, { recursive: true, force: true })
  })

  it('replace_all writes it as given too', async () => {
    const dir = join(tmpdir(), 'localcode-test-edit-dollar-all-' + Date.now())
    mkdirSync(dir, { recursive: true })
    const path = join(dir, 'dollar.txt')
    writeFileSync(path, 'OLD\nmid\nOLD\n')
    const result = await editTool.execute({ file_path: path, old_string: 'OLD', new_string: "a$&b$'c", replace_all: true }, dir)
    expect(result.isError).toBe(false)
    expect(readFileSync(path, 'utf-8')).toBe("a$&b$'c\nmid\na$&b$'c\n")
    rmSync(dir, { recursive: true, force: true })
  })
})
