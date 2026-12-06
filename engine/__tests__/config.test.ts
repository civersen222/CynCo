import { describe, expect, it, afterEach, beforeEach, mock } from 'bun:test'
import { loadConfig, isS5EnforcementEnabled, isAllToolsEnabled, ConfigRefusal } from '../config.js'

describe('config', () => {
  const fs = require('node:fs') as typeof import('node:fs')
  const path = require('node:path') as typeof import('node:path')
  const os = require('node:os') as typeof import('node:os')
  let tmpDir: string
  let origHome: string | undefined
  let origCwd: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-config-base-'))
    fs.mkdirSync(path.join(tmpDir, 'home'), { recursive: true })
    fs.mkdirSync(path.join(tmpDir, 'project'), { recursive: true })
    origHome = process.env.HOME
    origCwd = process.cwd()
    process.env.HOME = path.join(tmpDir, 'home')
    process.chdir(path.join(tmpDir, 'project'))
  })

  afterEach(() => {
    process.env.HOME = origHome
    process.chdir(origCwd)
    fs.rmSync(tmpDir, { recursive: true, force: true })
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('LOCALCODE_')) delete process.env[key]
    }
  })

  it('returns defaults when no env vars', () => {
    const c = loadConfig()
    expect(c.baseUrl).toBe('http://localhost:11434')
    // Not undefined. HOME and cwd are empty temp dirs here, which is the
    // fresh-clone condition, and a fresh clone now resolves the profile that
    // ships at engine/profiles/templates/default.yaml. This line used to assert
    // undefined, which is the exact state main.ts exits 1 on.
    expect(c.model).toBe('qwen3.8:27b')
    expect(c.tier).toBe('auto')
    // The shipped profile's 1.0 (the Qwen3.8 card's sampler), not config.ts's 0.7.
    expect(c.temperature).toBe(1.0)
    expect(c.maxOutputTokens).toBe(16384)
    expect(c.timeout).toBe(300000)
  })

  // D1 of the leaderboard plan (2026-12-06): a server CynCo does not run.
  it('openai-compat with no base URL is refused, never sent to Ollama\'s default address with the key', () => {
    process.env.LOCALCODE_PROVIDER = 'openai-compat'
    process.env.LOCALCODE_API_KEY = 'sk-secret'
    let err: unknown
    try { loadConfig() } catch (e) { err = e }
    expect(err).toBeInstanceOf(ConfigRefusal)
    expect((err as Error).message).toContain('provider "openai-compat" names no server: set LOCALCODE_BASE_URL')
    expect((err as Error).message).not.toContain('sk-secret')
  })

  it('openai-compat takes the base URL and the key; the key is read only from LOCALCODE_API_KEY', () => {
    process.env.LOCALCODE_PROVIDER = 'openai-compat'
    process.env.LOCALCODE_BASE_URL = 'http://box:8000/v1'
    expect(loadConfig().apiKey).toBeUndefined()
    process.env.LOCALCODE_API_KEY = 'sk-secret'
    const c = loadConfig()
    expect({ provider: c.provider, baseUrl: c.baseUrl, apiKey: c.apiKey }).toEqual({ provider: 'openai-compat', baseUrl: 'http://box:8000/v1', apiKey: 'sk-secret' })
  })

  it('S5 enforcement is enabled by default', () => {
    delete process.env.LOCALCODE_S5_ENFORCE
    expect(isS5EnforcementEnabled()).toBe(true)
  })

  it('LOCALCODE_S5_ENFORCE=false caps S5 at recommend', () => {
    process.env.LOCALCODE_S5_ENFORCE = 'false'
    expect(isS5EnforcementEnabled()).toBe(false)
  })

  it('LOCALCODE_S5_ENFORCE with any other value keeps enforcement on', () => {
    process.env.LOCALCODE_S5_ENFORCE = 'true'
    expect(isS5EnforcementEnabled()).toBe(true)
  })

  it('all-tools loading is OFF by default', () => {
    delete process.env.LOCALCODE_ALL_TOOLS
    expect(isAllToolsEnabled()).toBe(false)
  })

  it('LOCALCODE_ALL_TOOLS=true loads every tool up front', () => {
    process.env.LOCALCODE_ALL_TOOLS = 'true'
    expect(isAllToolsEnabled()).toBe(true)
  })

  it('LOCALCODE_ALL_TOOLS with any other value stays off', () => {
    process.env.LOCALCODE_ALL_TOOLS = 'yes'
    expect(isAllToolsEnabled()).toBe(false)
  })

  it('reads LOCALCODE_ env vars', () => {
    process.env.LOCALCODE_BASE_URL = 'http://192.168.1.100:11434'
    process.env.LOCALCODE_MODEL = 'qwen3:32b'
    process.env.LOCALCODE_TIER = 'advanced'
    const c = loadConfig()
    expect(c.baseUrl).toBe('http://192.168.1.100:11434')
    expect(c.model).toBe('qwen3:32b')
    expect(c.tier).toBe('advanced')
  })

  it('reads LOCALCODE_CONTEXT_LENGTH', () => {
    process.env.LOCALCODE_CONTEXT_LENGTH = '32768'
    expect(loadConfig().contextLength).toBe(32768)
  })

  it('rejects invalid tier, falls back to auto', () => {
    process.env.LOCALCODE_TIER = 'turbo'
    expect(loadConfig().tier).toBe('auto')
  })
})

describe('config with LOCALCODE_PROFILE', () => {
  // These tests use the profile system integration.
  // We set up a temp directory with profile YAML files and point HOME there.

  const fs = require('node:fs') as typeof import('node:fs')
  const path = require('node:path') as typeof import('node:path')
  const os = require('node:os') as typeof import('node:os')

  let tmpDir: string
  let origHome: string | undefined
  let origCyncoHome: string | undefined
  let origCwd: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-config-profile-'))
    fs.mkdirSync(path.join(tmpDir, 'home'), { recursive: true })
    fs.mkdirSync(path.join(tmpDir, 'project'), { recursive: true })
    origHome = process.env.HOME
    origCyncoHome = process.env.CYNCO_HOME
    origCwd = process.cwd()
    process.env.HOME = path.join(tmpDir, 'home')
    // F161: the global profiles dir follows CYNCO_HOME (the suite sets a shared
    // one in setup/cyncoHome.ts); these tests plant profiles under HOME.
    process.env.CYNCO_HOME = path.join(tmpDir, 'home', '.cynco')
    process.chdir(path.join(tmpDir, 'project'))
  })

  afterEach(() => {
    process.env.HOME = origHome
    if (origCyncoHome === undefined) delete process.env.CYNCO_HOME
    else process.env.CYNCO_HOME = origCyncoHome
    process.chdir(origCwd)
    fs.rmSync(tmpDir, { recursive: true, force: true })
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('LOCALCODE_')) delete process.env[key]
    }
  })

  function writeProfile(name: string, content: string) {
    const dir = path.join(tmpDir, 'home', '.cynco', 'profiles')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${name}.yml`), content)
  }

  it('applies profile settings when LOCALCODE_PROFILE is set', () => {
    writeProfile('test-profile', `
name: test-profile
model: deepseek-coder-v2:33b
temperature: 0.3
max_output_tokens: 16384
context_length: 32768
timeout: 60000
`)
    process.env.LOCALCODE_PROFILE = 'test-profile'
    const c = loadConfig()
    expect(c.model).toBe('deepseek-coder-v2:33b')
    expect(c.temperature).toBe(0.3)
    expect(c.maxOutputTokens).toBe(16384)
    expect(c.contextLength).toBe(32768)
    expect(c.timeout).toBe(60000)
  })

  it('env vars override profile values', () => {
    writeProfile('base-profile', `
name: base-profile
model: profile-model:7b
temperature: 0.5
`)
    process.env.LOCALCODE_PROFILE = 'base-profile'
    process.env.LOCALCODE_MODEL = 'env-model:13b'
    const c = loadConfig()
    // Env var should override profile
    expect(c.model).toBe('env-model:13b')
    // Profile value should be used when no env var
    expect(c.temperature).toBe(0.5)
  })

  it('ignores nonexistent profile gracefully', () => {
    process.env.LOCALCODE_PROFILE = 'nonexistent-profile'
    const c = loadConfig()
    // Should fall back to defaults
    expect(c.baseUrl).toBe('http://localhost:11434')
    expect(c.model).toBeUndefined()
    expect(c.tier).toBe('auto')
  })

  it('profile base_url maps to config baseUrl', () => {
    writeProfile('remote', `
name: remote
base_url: http://gpu-server:11434
`)
    process.env.LOCALCODE_PROFILE = 'remote'
    const c = loadConfig()
    expect(c.baseUrl).toBe('http://gpu-server:11434')
  })

  it('profile tier setting is applied', () => {
    writeProfile('advanced-profile', `
name: advanced-profile
tier: advanced
`)
    process.env.LOCALCODE_PROFILE = 'advanced-profile'
    const c = loadConfig()
    expect(c.tier).toBe('advanced')
  })

  it('profile tools scoping is passed through to config', () => {
    writeProfile('scoped-tools', `
name: scoped-tools
tools:
  allowed:
    - Read
    - Write
  denied:
    - Bash
`)
    process.env.LOCALCODE_PROFILE = 'scoped-tools'
    const c = loadConfig()
    expect(c.tools).toBeDefined()
    expect(c.tools!.allowed).toEqual(['Read', 'Write'])
    expect(c.tools!.denied).toEqual(['Bash'])
  })

  it('config tools is undefined when profile has no tools scoping', () => {
    writeProfile('no-tools', `
name: no-tools
model: llama3:8b
`)
    process.env.LOCALCODE_PROFILE = 'no-tools'
    const c = loadConfig()
    expect(c.tools).toBeUndefined()
  })

  it('config tools is undefined when no profile is set', () => {
    const c = loadConfig()
    expect(c.tools).toBeUndefined()
  })
})

describe('config runtime + auto-default', () => {
  const fs = require('node:fs') as typeof import('node:fs')
  const path = require('node:path') as typeof import('node:path')
  const os = require('node:os') as typeof import('node:os')
  let tmpDir: string
  let origHome: string | undefined
  let origCyncoHome: string | undefined
  let origCwd: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-config-rt-'))
    fs.mkdirSync(path.join(tmpDir, 'home'), { recursive: true })
    fs.mkdirSync(path.join(tmpDir, 'project'), { recursive: true })
    origHome = process.env.HOME
    origCyncoHome = process.env.CYNCO_HOME
    origCwd = process.cwd()
    process.env.HOME = path.join(tmpDir, 'home')
    // F161: see the LOCALCODE_PROFILE block above.
    process.env.CYNCO_HOME = path.join(tmpDir, 'home', '.cynco')
    process.chdir(path.join(tmpDir, 'project'))
  })

  afterEach(() => {
    process.env.HOME = origHome
    if (origCyncoHome === undefined) delete process.env.CYNCO_HOME
    else process.env.CYNCO_HOME = origCyncoHome
    process.chdir(origCwd)
    fs.rmSync(tmpDir, { recursive: true, force: true })
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('LOCALCODE_')) delete process.env[key]
    }
  })

  function writeGlobalProfile(name: string, content: string) {
    const dir = path.join(tmpDir, 'home', '.cynco', 'profiles')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${name}.yml`), content)
  }

  it('maps model_file and runtime block into config (camelCase)', () => {
    writeGlobalProfile('rt', `
name: rt
model: qwen3.6-27b-q6k
model_file: Qwen3.6-27B-Q6_K.gguf
context_length: 65536
runtime:
  spec_type: mtp
  spec_draft_n: 3
  cache_ram: 0
  reasoning_budget: 256
  ctx_checkpoints: 128
  checkpoint_min_step: 512
  ubatch_size: 1024
`)
    process.env.LOCALCODE_PROFILE = 'rt'
    const c = loadConfig()
    expect(c.modelFile).toBe('Qwen3.6-27B-Q6_K.gguf')
    expect(c.contextLength).toBe(65536)
    expect(c.runtime).toEqual({
      specType: 'mtp', specDraftN: 3, cacheRam: 0, reasoningBudget: 256,
      ctxCheckpoints: 128, checkpointMinStep: 512, ubatchSize: 1024,
    })
  })

  it('auto-loads the default profile when LOCALCODE_PROFILE is unset', () => {
    writeGlobalProfile('default', `
name: default
model: qwen3.6-27b-q6k
model_file: Qwen3.6-27B-Q6_K.gguf
context_length: 65536
runtime:
  spec_type: mtp
  spec_draft_n: 3
`)
    const c = loadConfig()
    expect(c.model).toBe('qwen3.6-27b-q6k')
    expect(c.modelFile).toBe('Qwen3.6-27B-Q6_K.gguf')
    expect(c.contextLength).toBe(65536)
    expect(c.runtime?.specType).toBe('mtp')
  })

  it('falls back to the profile that ships with the engine when the user has none', () => {
    // Was "returns built-in defaults when no profile and no default.yaml", and
    // asserted `model` came back undefined. There has always been a
    // default.yaml — engine/profiles/templates/default.yaml — it was simply a
    // path no code read, so this test was encoding the bug: undefined is the
    // value main.ts prints "No model specified" and exits 1 on, which is what
    // every command in the README's Quick Start did.
    const c = loadConfig()
    expect(c.model).toBe('qwen3.8:27b')

    // And the provider that can serve that tag. `qwen3.8:27b` is an Ollama tag —
    // `ollama pull` puts it in Ollama's store, and the llama.cpp direct provider
    // knows nothing about tags, only about a GGUF path. Resolving a model while
    // pointing at a provider that cannot answer for it is not a working default,
    // and it is what the built-in fallback ('llama-cpp') produced on its own.
    expect(c.provider).toBe('ollama')

    // Still undefined, and deliberately so: `model_file` and the draft-mtp
    // runtime belong to the llama.cpp direct provider, so the shipped fallback
    // must not presume a GGUF the Quick Start never downloads.
    expect(c.modelFile).toBeUndefined()
    expect(c.runtime).toBeUndefined()
  })

  it('provider resolves env > profile > built-in', () => {
    // The middle term is the one that did not exist. `provider` was read as
    // `process.env.LOCALCODE_PROVIDER ?? 'llama-cpp'` while every neighbouring
    // field consulted the profile, so a profile could name a model and a
    // base_url and still be overruled on which client would use them.
    writeGlobalProfile('default', 'name: default\nmodel: m\nprovider: ollama\n')
    expect(loadConfig().provider).toBe('ollama')

    process.env.LOCALCODE_PROVIDER = 'llama-cpp'
    expect(loadConfig().provider).toBe('llama-cpp')
    delete process.env.LOCALCODE_PROVIDER

    // A profile that names no provider must still reach the built-in. Changing
    // that default would break every existing llama.cpp setup silently, so the
    // fix added a layer beneath env rather than moving the floor.
    writeGlobalProfile('default', 'name: default\nmodel: m\n')
    expect(loadConfig().provider).toBe('llama-cpp')
  })

  // Until 2026-11-17 the name was cast, not checked, and every name but llama-cpp ran the
  // Ollama client: `provider: vllm` in a profile started an Ollama client and said nothing.
  it('a provider CynCo does not have is refused, from the environment and from a profile', () => {
    writeGlobalProfile('default', 'name: default\nmodel: m\nprovider: ollama\n')
    process.env.LOCALCODE_PROVIDER = 'lmstudio'
    expect(() => loadConfig()).toThrow(ConfigRefusal)
    expect(() => loadConfig()).toThrow(/provider "lmstudio" is not one of CynCo's/)
    delete process.env.LOCALCODE_PROVIDER

    writeGlobalProfile('default', 'name: default\nmodel: m\nprovider: llamacpp\n')
    expect(() => loadConfig()).toThrow(/spelled "llama-cpp"/)

    // The environment still outranks the profile: a good name there is enough.
    process.env.LOCALCODE_PROVIDER = 'ollama'
    expect(loadConfig().provider).toBe('ollama')
    delete process.env.LOCALCODE_PROVIDER
  })

  it('env LOCALCODE_MODEL overrides the auto-default profile model', () => {
    writeGlobalProfile('default', `
name: default
model: qwen3.6-27b-q6k
model_file: Qwen3.6-27B-Q6_K.gguf
`)
    process.env.LOCALCODE_MODEL = 'env-model:13b'
    const c = loadConfig()
    expect(c.model).toBe('env-model:13b')
    expect(c.modelFile).toBe('Qwen3.6-27B-Q6_K.gguf')
  })

  it('maps the profile\'s capabilities, and leaves them unset when the profile has none', () => {
    writeGlobalProfile('caps', `\nname: caps\nmodel: qwen4-35b-a3b-q4km\ncapabilities:\n  tool_use: simulated\n  vision: false\n`)
    process.env.LOCALCODE_PROFILE = 'caps'
    expect(loadConfig().capabilities).toEqual({ toolUse: 'simulated', vision: false })
    writeGlobalProfile('plain', `\nname: plain\nmodel: qwen3.8-27b-nvfp4\n`)
    process.env.LOCALCODE_PROFILE = 'plain'
    expect(loadConfig().capabilities).toBeUndefined()
  })

  it('maps system_prompt_append as written', () => {
    writeGlobalProfile('append', `\nname: append\nmodel: qwen3.8-27b-nvfp4\nsystem_prompt_append: |\n  Answer in Danish.\n`)
    process.env.LOCALCODE_PROFILE = 'append'
    expect(loadConfig().systemPromptAppend).toBe('Answer in Danish.\n')
  })

  describe('capabilities values are checked where the block is mapped', () => {
    const refusal = (block: string, provider: string) => {
      writeGlobalProfile('badcaps', `\nname: badcaps\nmodel: qwen4-35b-a3b-q4km\ncapabilities:\n${block}`)
      process.env.LOCALCODE_PROFILE = 'badcaps'
      process.env.LOCALCODE_PROVIDER = provider
      try { loadConfig() } catch (e) { return e }
      return undefined
    }
    for (const provider of ['ollama', 'llama-cpp']) {
      it(`${provider}: a bad tool_use, a bad thinking and a non-boolean vision are each refused by name`, () => {
        const a = refusal('  tool_use: nativ\n', provider)
        expect(a).toBeInstanceOf(ConfigRefusal)
        expect((a as Error).message).toMatch(/capabilities\.tool_use is "nativ"; it must be native, simulated or none/)
        const b = refusal('  thinking: yes\n', provider)
        expect(b).toBeInstanceOf(ConfigRefusal)
        expect((b as Error).message).toMatch(/capabilities\.thinking is "yes"; it must be native, simulated or none/)
        const c = refusal('  vision: "maybe"\n', provider)
        expect(c).toBeInstanceOf(ConfigRefusal)
        expect((c as Error).message).toMatch(/capabilities\.vision is "maybe"; it must be true or false/)
      })
    }
    it('valid values still map as before', () => {
      writeGlobalProfile('goodcaps', `\nname: goodcaps\nmodel: qwen4-35b-a3b-q4km\ncapabilities:\n  tool_use: native\n  thinking: none\n  vision: true\n`)
      process.env.LOCALCODE_PROFILE = 'goodcaps'
      expect(loadConfig().capabilities).toEqual({ toolUse: 'native', thinking: 'none', vision: true })
    })
  })
})
