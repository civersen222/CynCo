import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { fileURLToPath } from 'url'
import { parse as parseYaml } from 'yaml'
import {
  checkProfileAgainstDescriptor, FAMILY_CAPABILITIES, loadModelDescriptor, MODEL_DESCRIPTOR_FILE,
  modelFolderFor, parseModelDescriptor, RESERVED_SERVER_FLAGS,
} from '../../llama/modelDescriptor.js'
import { ModelDescriptorError } from '../../llama/errors.js'
import { buildServerArgs } from '../../llama/processManager.js'
import { resolveModel } from '../../llama/modelResolver.js'

const SHIPPED = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'llama', 'descriptors')
const shippedText = (name: string) => fs.readFileSync(path.join(SHIPPED, `${name}.yaml`), 'utf8')
const shipped = (name: string) => parseModelDescriptor(shippedText(name), path.join(SHIPPED, `${name}.yaml`))
const F = 'X:/models/m/model.yaml'
const MIN = 'name: m\nfamily: qwen-chatml\n'
const parse = (yaml: string) => parseModelDescriptor(yaml, F)

describe('the shipped descriptors', () => {
  it('are exactly the six model files the owner has', () => {
    expect(fs.readdirSync(SHIPPED).sort()).toEqual(['qwen3.6-27b-nvfp4.yaml', 'qwen3.6-27b-q6k.yaml', 'qwen3.8-27b-nvfp4.yaml', 'qwen4-35b-a3b-nvfp4.yaml', 'qwen4-35b-a3b-uncensored.yaml', 'qwen4-35b-a3b.yaml'])
  })
  it('qwen4-35b-a3b-uncensored (benthecarman\'s Q4_K_M file, installed 2026-12-14) loads through the same strict parser, on the build it was installed with', () => {
    const file = path.join(SHIPPED, 'qwen4-35b-a3b-uncensored.yaml')
    const d = shipped('qwen4-35b-a3b-uncensored')
    expect(d).toEqual({
      file, name: 'qwen4-35b-a3b-uncensored', vision: 'mmproj-BF16.gguf', family: 'qwen-chatml', llamaBuild: 'b13267', contextNative: 1048576,
      reasoningEfforts: ['xhigh', 'high', 'low', 'off'], reasoningOff: { reasoning_effort: 'off', enable_thinking: false },
      // per_layer_token_embd.weight, 128 x 160,003,584 at IQ4_NL, read from the file's own header.
      hostBytes: 11520258048, serverArgs: ['--top-k', '20', '--top-p', '0.95'],
    })
    // The guess-ahead head is block 40 of the weights file, as in the NVFP4 file: no shard.
    expect(d.shards ?? []).toEqual([])
  })
  it('qwen4-35b-a3b-nvfp4 (the NVFP4 file, installed 2026-12-08, on build b13267 since 2026-12-14) loads through the same strict parser, its guess-ahead head inside the file', () => {
    const file = path.join(SHIPPED, 'qwen4-35b-a3b-nvfp4.yaml')
    const d = shipped('qwen4-35b-a3b-nvfp4')
    expect(d).toEqual({
      file, name: 'qwen4-35b-a3b-nvfp4', vision: 'mmproj-Qwen4-35B-A3B-NVFP4.gguf', family: 'qwen-chatml', llamaBuild: 'b13267', contextNative: 1048576,
      reasoningEfforts: ['xhigh', 'high', 'low', 'off'], reasoningOff: { reasoning_effort: 'off', enable_thinking: false },
      hostBytes: 40960917504, serverArgs: ['--top-k', '20', '--top-p', '0.95'],
    })
    expect(d.shards ?? []).toEqual([])
  })
  it.each([
    ['qwen3.8-27b-nvfp4', { reasoningEfforts: ['low', 'medium', 'xhigh'] }],
    ['qwen3.6-27b-nvfp4', {}],
    ['qwen3.6-27b-q6k', {}],
  ])('%s loads and is named after its file', (name, extra) => {
    const file = path.join(SHIPPED, `${name}.yaml`)
    expect(shipped(name)).toEqual({ file, name, family: 'qwen-chatml', llamaBuild: 'b9529', contextNative: 262144, hostBytes: 0, serverArgs: [], ...extra })
  })
  it('qwen-chatml means native tools and native thinking', () => {
    expect(FAMILY_CAPABILITIES['qwen-chatml']).toEqual({ toolUse: 'native', thinking: 'native' })
  })
})

describe('parseModelDescriptor', () => {
  it('the two required fields, and the defaults of the rest', () => {
    expect(parse(MIN)).toEqual({ file: F, name: 'm', family: 'qwen-chatml', hostBytes: 0, serverArgs: [] })
  })
  it('every field, with Qwen4-35B-A3B\'s values from the design', () => {
    expect(parse([
      'name: qwen4-35b-a3b-q4km', 'family: qwen-chatml', 'llama_build: b12973', 'context_native: 1048576',
      'reasoning:', '  efforts: [xhigh, high, low, off]', '  off: { reasoning_effort: off }',
      'placement:', '  host_bytes: 12000000000', 'server_args: [--lazy-mode, -ncmoe, 12]', '',
    ].join('\n'))).toEqual({
      file: F, name: 'qwen4-35b-a3b-q4km', family: 'qwen-chatml', llamaBuild: 'b12973', contextNative: 1048576,
      reasoningEfforts: ['xhigh', 'high', 'low', 'off'], reasoningOff: { reasoning_effort: 'off' },
      hostBytes: 12000000000, serverArgs: ['--lazy-mode', '-ncmoe', '12'],
    })
  })
  it('a file saved by Notepad (byte-order mark, CRLF) reads the same', () => {
    expect(parse('\uFEFF' + MIN.replace(/\n/g, '\r\n'))).toEqual(parse(MIN))
  })
  it.each([
    ['name: [unclosed', /it is not valid YAML/],
    ['', /it is not a mapping of keys/],
    ['- a\n- b\n', /it is not a mapping of keys/],
    [MIN + 'contex_native: 262144\n', /unknown key "contex_native"/],
    [MIN + 'reasoning: { effort: [low] }\n', /unknown key "reasoning\.effort"/],
    ['family: qwen-chatml\n', /name is missing or not text/],
    ['name: m\n', /family is missing or not text/],
    ['name: m\nfamily: qwen4-exp\n', /unknown family "qwen4-exp": this engine drives qwen-chatml/],
    [MIN + 'llama_build: 12973\n', /llama_build must be a build name such as "b9529", not 12973/],
    [MIN + 'llama_build: ../bin\n', /llama_build must be a build name/],
    [MIN + 'context_native: 0\n', /context_native must be a whole number of tokens above zero/],
    [MIN + 'context_native: 262144.5\n', /context_native must be a whole number/],
    [MIN + 'reasoning: { efforts: [] }\n', /reasoning\.efforts must be a list of names/],
    [MIN + 'reasoning: { efforts: low }\n', /reasoning\.efforts must be a list of names/],
    [MIN + 'reasoning: { off: [a] }\n', /reasoning\.off must be a map/],
    [MIN + 'placement: { host_bytes: -1 }\n', /placement\.host_bytes must be a whole number of bytes, zero or more/],
    [MIN + 'placement: { host_bytes: 12GB }\n', /placement\.host_bytes must be a whole number of bytes/],
    [MIN + 'server_args: --lazy-mode\n', /server_args must be a list of arguments/],
    [MIN + 'server_args: [true]\n', /server_args must be a list of arguments/],
  ])('refuses %j by name', (yaml, problem) => {
    expect(() => parse(yaml)).toThrow(ModelDescriptorError)
    expect(() => parse(yaml)).toThrow(/^model\.yaml at X:\/models\/m\/model\.yaml cannot be used: /)
    expect(() => parse(yaml)).toThrow(problem)
  })
})

describe('parseModelDescriptor, text with spaces around it and numbers that are not numbers', () => {
  it.each([
    ['name: " m "\nfamily: qwen-chatml\n', /name " m " has spaces around it/],
    ['name: m\nfamily: " qwen-chatml"\n', /family " qwen-chatml" has spaces around it/],
  ])('refuses %j where it is parsed', (yaml, problem) => {
    expect(() => parse(yaml)).toThrow(ModelDescriptorError)
    expect(() => parse(yaml)).toThrow(problem)
  })
  it.each(['.inf', '.nan'])('placement.host_bytes %s is refused', (v) => {
    expect(() => parse(MIN + `placement: { host_bytes: ${v} }\n`)).toThrow(/placement\.host_bytes must be a whole number of bytes, zero or more/)
  })
})

describe('server_args may not carry a flag the engine sets itself', () => {
  it('every flag buildServerArgs can emit is reserved (a new engine flag fails here until it is listed)', () => {
    const emitted = buildServerArgs({
      modelPath: '/m.gguf', port: 1, threads: 8, loraPath: '/a.gguf', chatTemplateFile: '/t.jinja', chatTemplateKwargs: { a: 1 },
      cacheTypeK: 'q8_0', cacheTypeV: 'q8_0', specType: 'draft-mtp', slotSavePath: '/s', shards: ['/s.gguf'], visionFile: '/v.gguf',
    }).filter(a => a.startsWith('--'))
    expect(emitted.length).toBeGreaterThanOrEqual(24)
    expect(emitted.filter(f => !RESERVED_SERVER_FLAGS.has(f))).toEqual([])
  })
  // The other spellings are b9529's own, read from `llama-server --help` on 2026-12-03.
  it.each(['-m', '-c', '--gpu-layers', '-ngl', '-b', '-ub', '--no-jinja', '-fa', '-t', '-ctk', '-ctv', '-np', '-cram',
    '--swa-checkpoints', '-ctxcp', '-cms', '--chat-template', '--lora-scaled', '--ctx_size', '--ctx-size=4096'])('%s is refused', flag => {
    expect(() => parse(MIN + `server_args: ['${flag}', '1']\n`)).toThrow(/which the engine sets itself/)
    expect(() => parse(MIN + `server_args: ['${flag}', '1']\n`)).toThrow(flag)
  })
  it('flags the engine does not set, and a value that only looks like one, pass', () => {
    expect(parse(MIN + 'server_args: [--lazy-mode, -ncmoe, 12, --cpu-moe, --temp, -1]\n').serverArgs)
      .toEqual(['--lazy-mode', '-ncmoe', '12', '--cpu-moe', '--temp', '-1'])
  })
})

describe('loadModelDescriptor', () => {
  let models: string
  beforeEach(() => { models = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-descriptor-')) })
  afterEach(() => { fs.rmSync(models, { recursive: true, force: true }) })
  const folder = (name: string, yaml?: string) => {
    const dir = path.join(models, name)
    fs.mkdirSync(dir, { recursive: true })
    if (yaml !== undefined) fs.writeFileSync(path.join(dir, MODEL_DESCRIPTOR_FILE), yaml)
    return dir
  }
  it('a folder without model.yaml, or no folder at all, is null', () => {
    expect(loadModelDescriptor(folder('qwen3.8-27b-nvfp4'))).toBeNull()
    expect(loadModelDescriptor(path.join(models, 'not-there'))).toBeNull()
  })
  it('reads the file beside the model and says where it was', () => {
    const dir = folder('qwen3.8-27b-nvfp4', shippedText('qwen3.8-27b-nvfp4'))
    expect(loadModelDescriptor(dir)).toEqual({ ...shipped('qwen3.8-27b-nvfp4'), file: path.join(dir, 'model.yaml') })
  })
  it('the name is its folder\'s name, whatever the case (Windows reaches one folder under both spellings)', () => {
    expect(loadModelDescriptor(folder('Qwen3.8-27B-NVFP4', shippedText('qwen3.8-27b-nvfp4')))?.name).toBe('qwen3.8-27b-nvfp4')
  })
  it('a descriptor in another model\'s folder is refused with both names', () => {
    expect(() => loadModelDescriptor(folder('qwen3.8-27b-nvfp4', shippedText('qwen3.6-27b-nvfp4'))))
      .toThrow(/name is "qwen3\.6-27b-nvfp4" but the folder is "qwen3\.8-27b-nvfp4"/)
  })
  it('a model.yaml that cannot be read is refused by name, not taken for absent', () => {
    const dir = folder('m')
    fs.mkdirSync(path.join(dir, 'model.yaml'))
    expect(() => loadModelDescriptor(dir)).toThrow(/model\.yaml at .*cannot be used: it cannot be read/)
  })
})

describe('modelFolderFor', () => {
  it('is the folder resolveModel looks in, tag dropped', () => {
    const models = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-descriptor-'))
    try {
      fs.mkdirSync(path.join(models, 'qwen3.6'))
      fs.writeFileSync(path.join(models, 'qwen3.6', 'x.gguf'), 'x')
      expect(modelFolderFor('qwen3.6:latest', models)).toBe(path.join(models, 'qwen3.6'))
      expect(path.dirname(resolveModel('qwen3.6:latest', models))).toBe(modelFolderFor('qwen3.6:latest', models))
    } finally { fs.rmSync(models, { recursive: true, force: true }) }
  })
  it('with LOCALCODE_MODEL_PATH it is the folder of that file', () => {
    expect(modelFolderFor('anything', '/models', path.join('/elsewhere', 'q', 'f.gguf'))).toBe(path.join('/elsewhere', 'q'))
  })
})

describe('checkProfileAgainstDescriptor', () => {
  const q38 = shipped('qwen3.8-27b-nvfp4'), q36 = shipped('qwen3.6-27b-nvfp4')
  it('the owner\'s four profiles as they stood on 2026-12-03 pass', () => {
    for (const [d, effort, ctx] of [[q38, 'medium', 131072], [q38, 'xhigh', 131072], [q38, 'medium', 65536], [q36, undefined, 65536]] as const) {
      expect(() => checkProfileAgainstDescriptor(d, { reasoningEffort: effort, contextLength: ctx })).not.toThrow()
    }
  })
  it('no effort in the profile is no refusal, and the native context itself is allowed', () => {
    expect(() => checkProfileAgainstDescriptor(q38, { reasoningEffort: undefined, contextLength: 262144 })).not.toThrow()
  })
  it('a descriptor without an efforts list rules on no effort', () => {
    expect(() => checkProfileAgainstDescriptor(q36, { reasoningEffort: 'anything', contextLength: 65536 })).not.toThrow()
  })
  it('an effort the model does not take is refused with the list', () => {
    expect(() => checkProfileAgainstDescriptor(q38, { reasoningEffort: 'high', contextLength: 131072 }))
      .toThrow(/reasoning_effort "high" is not one this model takes: .*lists low, medium, xhigh/)
  })
  it('a value that is not text is refused as written', () => {
    expect(() => checkProfileAgainstDescriptor(q38, { reasoningEffort: false, contextLength: 131072 })).toThrow(/reasoning_effort false is not one this model takes/)
  })
  it('a context above the native one is refused with both numbers', () => {
    expect(() => checkProfileAgainstDescriptor(q38, { reasoningEffort: 'medium', contextLength: 524288 }))
      .toThrow(/context length 524288 is above this model's native 262144/)
  })
})

describe('final fix wave: an empty thinking-off map, download flags, a descriptor under another name', () => {
  it('an empty reasoning.off is refused by name: thinking would stay on in side queries (F92)', () => {
    expect(() => parse(MIN + 'reasoning: { off: {} }\n')).toThrow(ModelDescriptorError)
    expect(() => parse(MIN + 'reasoning: { off: {} }\n')).toThrow(/reasoning\.off is empty: a thinking-off map must hold at least one kwarg, or be left out/)
  })
  // The spellings are the pinned binary's own, from `llama-server --help` (2026-12-03).
  it.each([
    '-hf', '-hfr', '--hf-repo', '-hff', '--hf-file', '-hfv', '-hfrv', '--hf-repo-v', '-hffv', '--hf-file-v', '-hft', '--hf-token',
    '-hfd', '-hfrd', '--hf-repo-draft', '--spec-draft-hf', '-mu', '--model-url', '-mmu', '--mmproj-url', '-dr', '--docker-repo',
    '--embd-gemma-default', '--fim-qwen-1.5b-default', '--fim-qwen-3b-default', '--fim-qwen-7b-default', '--fim-qwen-7b-spec',
    '--fim-qwen-14b-spec', '--fim-qwen-30b-default', '--gpt-oss-20b-default', '--gpt-oss-120b-default',
    '--vision-gemma-4b-default', '--vision-gemma-12b-default',
  ])('the download flag %s is refused in server_args', flag => {
    expect(() => parse(MIN + `server_args: ['${flag}', 'x/y']\n`)).toThrow(/which fetches a model or a preset from the network: the engine never downloads for a descriptor/)
    expect(() => parse(MIN + `server_args: ['${flag}=x/y']\n`)).toThrow(flag)
  })
  it.each(['model.yml', 'model.yaml.txt', 'model.yml.txt'])('a folder holding %s and no model.yaml is refused by name', file => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-lookalike-'))
    try {
      const folder = path.join(dir, 'm')
      fs.mkdirSync(folder)
      fs.writeFileSync(path.join(folder, file), MIN)
      expect(() => loadModelDescriptor(folder)).toThrow(ModelDescriptorError)
      // Matched as plain text, not as a pattern: a dot in a file name is a dot.
      expect(() => loadModelDescriptor(folder)).toThrow(`${file} is there under a name the engine does not read`)
      expect(() => loadModelDescriptor(folder)).toThrow('the descriptor must be called model.yaml')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('a model.yaml beside a look-alike is read as usual', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-lookalike-'))
    try {
      const folder = path.join(dir, 'm')
      fs.mkdirSync(folder)
      fs.writeFileSync(path.join(folder, 'model.yaml'), MIN)
      fs.writeFileSync(path.join(folder, 'model.yml'), 'junk')
      expect(loadModelDescriptor(folder)?.name).toBe('m')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('shards: files beside the weights, passed with --shard', () => {
  it('a list of plain file names is kept in order', () => {
    expect(parse(MIN + 'shards: [mtp-Qwen4-35B-A3B-Q4_K_M.gguf, b.gguf]\n').shards).toEqual(['mtp-Qwen4-35B-A3B-Q4_K_M.gguf', 'b.gguf'])
  })
  it('absent: the key is not on the object', () => { expect('shards' in parse(MIN)).toBe(false) })
  it.each([
    ['sub/mtp.gguf', /shards names "sub\/mtp\.gguf": a shard is a plain file name beside the weights file/],
    ['..\\mtp.gguf', /plain file name/], ['..', /plain file name/], ['C:/x/mtp.gguf', /plain file name/],
    ['a,b.gguf', /has a comma in it: llama-server takes shards as one comma-separated list/],
  ])('%s is refused', (entry, message) => { expect(() => parse(MIN + `shards: ['${entry}']\n`)).toThrow(message) })
  it.each(['shards: []', 'shards: mtp.gguf', 'shards: [1]', 'shards: [a.gguf, A.GGUF]'])('%s is refused', (line) => {
    expect(() => parse(MIN + line + '\n')).toThrow(/shards must be a list of file names, at least one, each once/)
  })
  it.each(['--shard', '--ple', '--shard=x.gguf'])('server_args may not carry %s', (flag) => {
    expect(() => parse(MIN + `server_args: ['${flag}', 'x.gguf']\n`)).toThrow(/which the engine sets itself/)
  })
})

describe('vision: the vision file beside the weights, passed with --mmproj', () => {
  it('a plain file name is kept; absent, the key is not on the object', () => {
    expect(parse(MIN + 'vision: mmproj-BF16.gguf\n').vision).toBe('mmproj-BF16.gguf')
    expect('vision' in parse(MIN)).toBe(false)
  })
  it.each(['sub/v.gguf', '..\\v.gguf', '..', 'C:/x/v.gguf', ' v.gguf'])('%s is refused: a file beside the weights, not a path', (entry) => {
    expect(() => parse(MIN + `vision: '${entry}'\n`)).toThrow(/vision file is a plain file name beside the weights file, not a path/)
  })
  it.each(['vision: true', "vision: ''", 'vision: [v.gguf]', 'vision:'])('%s is refused: one file name', (line) => {
    expect(() => parse(MIN + line + '\n')).toThrow(/vision must be one file name/)
  })
  it.each(['--mmproj', '-mm', '--image-max-tokens=9'])('server_args may not carry %s', (flag) => {
    expect(() => parse(MIN + `server_args: ['${flag}', 'v.gguf']\n`)).toThrow(/which the engine sets itself/)
  })
  it('both Qwen4 models the owner chats with name their publisher\'s vision file; no other shipped descriptor names one', () => {
    expect(shipped('qwen4-35b-a3b-nvfp4').vision).toBe('mmproj-Qwen4-35B-A3B-NVFP4.gguf')
    expect(shipped('qwen4-35b-a3b-uncensored').vision).toBe('mmproj-BF16.gguf')
    for (const n of ['qwen4-35b-a3b', 'qwen3.6-27b-nvfp4', 'qwen3.6-27b-q6k', 'qwen3.8-27b-nvfp4']) expect(shipped(n).vision, n).toBeUndefined()
  })
})

describe('Qwen4-35B-A3B: its shipped descriptor and the example profile', () => {
  it('qwen4-35b-a3b carries the facts read on 2026-12-03 to 05: thinking off is effort off with enable_thinking false, and no shard', () => {
    // The sitting of 2026-12-05: the guess-ahead file as a shard was refused (G2, F280), and effort off alone met the
    // enable_thinking=true the server passes while a reasoning budget is set (G3).
    const d = shipped('qwen4-35b-a3b')
    expect(d).toMatchObject({ name: 'qwen4-35b-a3b', family: 'qwen-chatml', llamaBuild: 'b12973', contextNative: 1048576,
      reasoningEfforts: ['xhigh', 'high', 'low', 'off'], hostBytes: 14080315392 })
    expect(d.reasoningOff).toEqual({ reasoning_effort: 'off', enable_thinking: false })
    expect(d.shards ?? []).toEqual([])
  })
  it('qwen4-35b-a3b carries the model card\'s sampler to the server; the Qwen3.x descriptors still run on the server\'s defaults (final fix wave of slice M2, item 23)', () => {
    expect(shipped('qwen4-35b-a3b').serverArgs).toEqual(['--top-k', '20', '--top-p', '0.95'])
    expect(buildServerArgs({ modelPath: 'X:/m/model.gguf', port: 1, extraArgs: shipped('qwen4-35b-a3b').serverArgs }).slice(-4)).toEqual(['--top-k', '20', '--top-p', '0.95'])
    for (const n of ['qwen3.6-27b-nvfp4', 'qwen3.6-27b-q6k', 'qwen3.8-27b-nvfp4']) expect(shipped(n).serverArgs, n).toEqual([])
  })
  it('the Qwen3.x descriptors did not gain the new key', () => {
    for (const n of ['qwen3.6-27b-nvfp4', 'qwen3.6-27b-q6k', 'qwen3.8-27b-nvfp4']) expect(shippedText(n)).not.toMatch(/^shards:/m)
  })
  it('the two NVFP4 example profiles are ones the NVFP4 descriptor takes, and name its file', () => {
    const d = shipped('qwen4-35b-a3b-nvfp4')
    const read = (f: string) => parseYaml(fs.readFileSync(path.join(SHIPPED, '..', '..', '..', 'docs', 'serving', f), 'utf8'))
    const short = read('qwen4-35b-a3b-nvfp4.profile.yaml')
    const long = read('qwen4-35b-a3b-nvfp4-long.profile.yaml')
    expect(short).toMatchObject({ name: 'qwen4-nvfp4', provider: 'llama-cpp', model: 'qwen4-35b-a3b-nvfp4', model_file: 'Qwen4-35B-A3B-NVFP4-MTP-VERY-HIGH.gguf', context_length: 131072, temperature: 1.0 })
    expect(short.runtime).toMatchObject({ spec_type: 'draft-mtp', spec_draft_n: 3 })
    expect(long).toMatchObject({ name: 'qwen4-nvfp4-long', provider: 'llama-cpp', model: 'qwen4-35b-a3b-nvfp4', model_file: 'Qwen4-35B-A3B-NVFP4-MTP-VERY-HIGH.gguf', context_length: 262144, temperature: 1.0 })
    expect(long.runtime).toMatchObject({ cache_type_k: 'q8_0', cache_type_v: 'q8_0' })
    expect(long.runtime.spec_type).toBeUndefined()
    for (const p of [short, long]) {
      // The highest level this model has, at the owner's word of 2026-12-08.
      expect(p.runtime.chat_template_kwargs).toEqual({ reasoning_effort: 'xhigh' })
      expect(() => checkProfileAgainstDescriptor(d, { reasoningEffort: p.runtime.chat_template_kwargs.reasoning_effort, contextLength: p.context_length })).not.toThrow()
    }
  })
  it('the uncensored example profile is one its descriptor takes, and names its file', () => {
    const d = shipped('qwen4-35b-a3b-uncensored')
    const p = parseYaml(fs.readFileSync(path.join(SHIPPED, '..', '..', '..', 'docs', 'serving', 'qwen4-35b-a3b-uncensored.profile.yaml'), 'utf8'))
    expect(p).toMatchObject({ name: 'qwen4-uncensored', provider: 'llama-cpp', model: 'qwen4-35b-a3b-uncensored', model_file: 'Qwen4-35B-A3B-uncensored-Q4_K_M.gguf', context_length: 131072, temperature: 1.0 })
    // The highest level this model has, as every profile on the owner's PC since 2026-12-08.
    expect(p.runtime.chat_template_kwargs).toEqual({ reasoning_effort: 'xhigh' })
    // Guess-ahead from the head inside the file, the shape its qualification record of 2026-12-14 was measured on.
    expect(p.runtime).toMatchObject({ spec_type: 'draft-mtp', spec_draft_n: 3 })
    expect(() => checkProfileAgainstDescriptor(d, { reasoningEffort: p.runtime.chat_template_kwargs.reasoning_effort, contextLength: p.context_length })).not.toThrow()
  })
  it('the example profile is one the descriptor takes', () => {
    const p = parseYaml(fs.readFileSync(path.join(SHIPPED, '..', '..', '..', 'docs', 'serving', 'qwen4-35b-a3b.profile.yaml'), 'utf8'))
    expect(p).toMatchObject({ model: 'qwen4-35b-a3b', model_file: 'Qwen4-35B-A3B-Q4_K_M.gguf', context_length: 262144, temperature: 1.0 })
    expect(() => checkProfileAgainstDescriptor(shipped('qwen4-35b-a3b'), { reasoningEffort: p.runtime.chat_template_kwargs.reasoning_effort, contextLength: p.context_length })).not.toThrow()
    expect(p.runtime.chat_template_kwargs).toEqual({ reasoning_effort: 'high' })
    expect(p.runtime.spec_type).toBeUndefined()
  })
  it('installed where its first line says, the engine\'s own loader reads it, and the descriptor takes what the engine is given (final fix wave of slice M2, item 22: m20)', async () => {
    const { loadConfig } = await import('../../config.js')
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cynco-qwen4-profile-'))
    const saved = { home: process.env.CYNCO_HOME, profile: process.env.LOCALCODE_PROFILE }
    try {
      fs.mkdirSync(path.join(home, 'profiles'))
      fs.copyFileSync(path.join(SHIPPED, '..', '..', '..', 'docs', 'serving', 'qwen4-35b-a3b.profile.yaml'), path.join(home, 'profiles', 'qwen4.yaml'))
      process.env.CYNCO_HOME = home
      process.env.LOCALCODE_PROFILE = 'qwen4'
      const config = loadConfig()
      expect(config).toMatchObject({ provider: 'llama-cpp', model: 'qwen4-35b-a3b', modelFile: 'Qwen4-35B-A3B-Q4_K_M.gguf', contextLength: 262144 })
      expect(config.runtime?.chatTemplateKwargs).toEqual({ reasoning_effort: 'high' })
      // What bootstrap asks of the descriptor, read from the loaded config the way bootstrapProvider.ts does.
      expect(() => checkProfileAgainstDescriptor(shipped('qwen4-35b-a3b'), { reasoningEffort: config.runtime?.chatTemplateKwargs?.reasoning_effort, contextLength: config.contextLength! })).not.toThrow()
    } finally {
      if (saved.home === undefined) delete process.env.CYNCO_HOME
      else process.env.CYNCO_HOME = saved.home
      if (saved.profile === undefined) delete process.env.LOCALCODE_PROFILE
      else process.env.LOCALCODE_PROFILE = saved.profile
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})
