import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { compareModelsRecord } from '../../integrity.js'

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8')

describe('installing a descriptor changes the frozen models folder, and the README says what to do', () => {
  it('an added model.yaml is a difference every unattended run is refused on, by name', () => {
    const gguf = { rel: 'qwen3.8-27b-nvfp4/Qwen3.8-27B-NVFP4-MTP-VERY-HIGH.gguf', bytes: 19694390752, mtimeMs: 1 }
    const record = { schema: 1 as const, taken: '2026-12-03T00:00:00.000Z', root: 'C:/cynco-models', files: [{ ...gguf, sha256: 'x' }] }
    const said = compareModelsRecord(record, 'C:/cynco-models', [gguf, { rel: 'qwen3.8-27b-nvfp4/model.yaml', bytes: 240, mtimeMs: 2 }], 'win32')
    expect(said).toContain('qwen3.8-27b-nvfp4/model.yaml added')
    expect(said).toContain('bun scripts/cynco-guard.mjs hash-models')
  })
  it('README "Adding a model" names the file, the copy, the record, the moment and the build folder', () => {
    const readme = read('README.md')
    const at = readme.indexOf('### Adding a model: write a descriptor')
    expect(at).toBeGreaterThan(readme.indexOf('### Where the models live'))
    const section = readme.slice(at, readme.indexOf('\n## ', at))
    for (const needle of ['model.yaml', 'engine/llama/descriptors/', 'hash-models', 'while nothing unattended runs', 'qwen-chatml', 'bin-<build>',
      'cynco-guard.mjs status', 'restart the engine']) {
      expect(section, needle).toContain(needle)
    }
  })
})

describe('the README says how a described model is checked and measured on this PC', () => {
  it('README "Adding a model" names the shards, the build check and the qualification step', () => {
    const readme = read('README.md')
    const at = readme.indexOf('### Adding a model: write a descriptor')
    const section = readme.slice(at, readme.indexOf('\n## ', at))
    for (const needle of ['`shards`', '--version', 'scripts/cynco-qualify.mjs', 'qualified/', 'unattended']) expect(section, needle).toContain(needle)
  })
})
