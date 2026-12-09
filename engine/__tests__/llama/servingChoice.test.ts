/**
 * The owner's last choice of model is kept between engine starts in one file with one writer and one reader (F293):
 * `<CynCo home>/serving-profile.json`. The variable outranks it, an unattended run never reads it, and the phone
 * engine's launcher names its profile only until the first choice has been made.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROFILE_NAME_RE, readServingChoice, SERVING_CHOICE_FILE, servingChoiceAtStart, servingChoicePath, writeServingChoice } from '../../llama/servingChoice.js'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5 }) })
const home = () => { const d = mkdtempSync(join(tmpdir(), 'cynco-choice-')); dirs.push(d); return d }
const at = () => new Date('2026-12-08T19:00:00.000Z')

describe('the file', () => {
  it('a choice written is the choice read, and nothing is left beside it', () => {
    const h = home()
    expect(writeServingChoice('qwen4', h, at)).toBeNull()
    expect(readServingChoice(h)).toEqual({ profile: 'qwen4', at: '2026-12-08T19:00:00.000Z' })
    expect(JSON.parse(readFileSync(servingChoicePath(h), 'utf8'))).toEqual({ profile: 'qwen4', at: '2026-12-08T19:00:00.000Z' })
    expect(existsSync(`${servingChoicePath(h)}.${process.pid}.tmp`)).toBe(false)
  })
  it('a later choice replaces the earlier one', () => {
    const h = home()
    writeServingChoice('qwen4', h, at)
    writeServingChoice('default', h, at)
    expect(readServingChoice(h)?.profile).toBe('default')
  })
  it('no file is no choice; a file that cannot be used is no choice and is said', () => {
    const h = home()
    const said: string[] = []
    expect(readServingChoice(h, l => said.push(l))).toBeNull()
    expect(said).toEqual([])
    writeFileSync(servingChoicePath(h), '{ not json')
    expect(readServingChoice(h, l => said.push(l))).toBeNull()
    writeFileSync(servingChoicePath(h), JSON.stringify({ profile: '../../etc/passwd' }))
    expect(readServingChoice(h, l => said.push(l))).toBeNull()
    expect(said).toHaveLength(2)
    expect(said[0]).toMatch(/cannot be read .*it is not used/)
    expect(said[1]).toMatch(/names no usable profile; it is not used/)
  })
  it('a name that is not a profile name is not written', () => {
    const h = home()
    expect(writeServingChoice('a/b', h)).toBe('"a/b" is not a profile name')
    expect(existsSync(servingChoicePath(h))).toBe(false)
    expect(PROFILE_NAME_RE.test('qwen4')).toBe(true)
    expect(PROFILE_NAME_RE.test('qwen3.8-27b_x')).toBe(true)
    expect(PROFILE_NAME_RE.test('')).toBe(false)
    expect(PROFILE_NAME_RE.test('..')).toBe(false)
  })
  it('a home that cannot be written says why and throws nothing', () => {
    const h = home()
    writeFileSync(join(h, 'a-file'), 'x')
    expect(writeServingChoice('qwen4', join(h, 'a-file', 'home'))).toMatch(/serving-profile\.json could not be written/)
  })
})

describe('servingChoiceAtStart: what an engine start makes of it', () => {
  const chosen = (profile = 'qwen4') => { const h = home(); writeServingChoice(profile, h, at); return h }

  it('nothing names a profile: the choice becomes LOCALCODE_PROFILE for this process, and the log says whose it is', () => {
    const env: Record<string, string | undefined> = {}
    const line = servingChoiceAtStart({ env, home: chosen(), contained: false, resolves: () => true })
    expect(env.LOCALCODE_PROFILE).toBe('qwen4')
    expect(line).toBe("[config] serving profile 'qwen4': the owner's last choice (serving-profile.json, 2026-12-08T19:00:00.000Z); LOCALCODE_PROFILE set before the start outranks it")
  })
  it('the variable outranks the choice: whoever started the engine with it meant that profile', () => {
    const env: Record<string, string | undefined> = { LOCALCODE_PROFILE: 'daemon' }
    expect(servingChoiceAtStart({ env, home: chosen(), contained: false, resolves: () => true })).toBeNull()
    expect(env.LOCALCODE_PROFILE).toBe('daemon')
  })
  it('an empty variable is not a setting', () => {
    const env: Record<string, string | undefined> = { LOCALCODE_PROFILE: '' }
    servingChoiceAtStart({ env, home: chosen(), contained: false, resolves: () => true })
    expect(env.LOCALCODE_PROFILE).toBe('qwen4')
  })
  it('an unattended run never reads it: it runs on what its starter named', () => {
    const env: Record<string, string | undefined> = {}
    expect(servingChoiceAtStart({ env, home: chosen(), contained: true, resolves: () => true })).toBeNull()
    expect(env.LOCALCODE_PROFILE).toBeUndefined()
  })
  it('no choice made yet: the engine starts as it always did', () => {
    const env: Record<string, string | undefined> = {}
    expect(servingChoiceAtStart({ env, home: home(), contained: false, resolves: () => true })).toBeNull()
    expect(env.LOCALCODE_PROFILE).toBeUndefined()
  })
  it('a choice whose profile is gone is said, and the engine starts as if nothing had been chosen', () => {
    const env: Record<string, string | undefined> = {}
    const line = servingChoiceAtStart({ env, home: chosen('gone'), contained: false, resolves: () => false })
    expect(line).toBe("[config] the saved model choice names profile 'gone', which is not there any more; starting as if nothing had been chosen")
    expect(env.LOCALCODE_PROFILE).toBeUndefined()
  })
  it('a file that cannot be read is said once and changes nothing', () => {
    const h = home()
    writeFileSync(servingChoicePath(h), 'not json at all')
    const env: Record<string, string | undefined> = {}
    expect(servingChoiceAtStart({ env, home: h, contained: false, resolves: () => true })).toMatch(/cannot be read/)
    expect(env.LOCALCODE_PROFILE).toBeUndefined()
  })
})

describe('one owner of the choice (wiring, by text)', () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')
  it('the engine asks for the choice before it loads its configuration', () => {
    const main = read('engine/main.ts')
    const asked = main.indexOf('const line = servingChoiceAtStart()')
    expect(asked).toBeGreaterThan(-1)
    expect(asked).toBeLessThan(main.indexOf('const config = loadConfigOrRefuse()'))
  })
  it('the phone engine\'s launcher names its profile only while no choice has been made', () => {
    const cmd = read('scripts/run-headless-engine.cmd')
    const setters = cmd.split(/\r?\n/).filter(l => /set LOCALCODE_PROFILE=/.test(l) && !/^\s*rem\b/i.test(l))
    expect(setters).toEqual([`if "%LOCALCODE_PROFILE%"=="" if not exist "%USERPROFILE%\\.cynco\\${SERVING_CHOICE_FILE}" set LOCALCODE_PROFILE=qwen4-nvfp4`])
  })
  it('a switch that took is the one writer', () => {
    const boot = read('engine/bootstrapProvider.ts')
    expect(boot).toMatch(/keep: \(profile\) => writeServingChoice\(profile\)/)
    const writers = ['engine/main.ts', 'engine/llama/modelSwitch.ts', 'engine/dashboard/server.ts', 'engine/config.ts'].filter(f => /writeServingChoice\(/.test(read(f)))
    expect(writers).toEqual([])
  })
})
