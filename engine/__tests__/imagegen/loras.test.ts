// LoRAs on a picture (picture batches, docs/decisions/2026-12-18-picture-batches.md): the chain a graph gets, what a
// LoRA's own header says about it, and which requests are refused.
import { describe, it, expect } from 'bun:test'
import { BUILTIN_EDIT, BUILTIN_WORKFLOW, type ComfyGraph } from '../../imagegen/workflow.js'
import { familiesFit, familyOf, loraClasses, loraInfo, lorasFault, normaliseLoras, takesLoras, withLoras } from '../../imagegen/loras.js'

const ref = (g: ComfyGraph, id: string, input: string) => g[id].inputs[input] as [string, number]

describe('withLoras: a checkpoint graph', () => {
  const g = withLoras(BUILTIN_WORKFLOW, [{ name: 'gta.safetensors', strength: 0.8 }, { name: 'detail.safetensors', strength: 0.5 }])
  const loras = Object.entries(g).filter(([, n]) => n.class_type === 'LoraLoader')

  it('chains one LoraLoader per LoRA after the checkpoint, in order, each with its strength on model and clip', () => {
    expect(loras.map(([, n]) => [n.inputs.lora_name, n.inputs.strength_model, n.inputs.strength_clip])).toEqual([['gta.safetensors', 0.8, 0.8], ['detail.safetensors', 0.5, 0.5]])
    const [[first], [second]] = loras
    expect(ref(g, first, 'model')).toEqual(['4', 0]); expect(ref(g, first, 'clip')).toEqual(['4', 1])
    expect(ref(g, second, 'model')).toEqual([first, 0]); expect(ref(g, second, 'clip')).toEqual([first, 1])
  })
  it('every reader of the model and the clip reads the last LoRA; the VAE still comes from the checkpoint', () => {
    const last = loras[1][0]
    expect(ref(g, '3', 'model')).toEqual([last, 0])
    expect(ref(g, '6', 'clip')).toEqual([last, 1]); expect(ref(g, '7', 'clip')).toEqual([last, 1])
    expect(ref(g, '8', 'vae')).toEqual(['4', 2])
  })
  it('leaves the graph it was given alone, and none is a plain copy', () => {
    expect(ref(BUILTIN_WORKFLOW, '3', 'model')).toEqual(['4', 0])
    expect(withLoras(BUILTIN_WORKFLOW, [])).toEqual(BUILTIN_WORKFLOW)
  })
  it('needs the LoraLoader node', () => expect(loraClasses(BUILTIN_WORKFLOW)).toEqual(['LoraLoader']))
})

describe('withLoras: a model loaded alone (the newer families, the GGUF edit graph)', () => {
  const unet: ComfyGraph = {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: 'z_image_turbo.safetensors', weight_dtype: 'default' } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3.safetensors', type: 'lumina2' } },
    '3': { class_type: 'KSampler', inputs: { model: ['1', 0], seed: 1 } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: 'x' } },
  }
  it('chains LoraLoaderModelOnly after it, and only the model is rewired', () => {
    const g = withLoras(unet, [{ name: 'style.safetensors', strength: 1 }])
    const [[id, node]] = Object.entries(g).filter(([, n]) => n.class_type === 'LoraLoaderModelOnly')
    expect(node.inputs).toEqual({ lora_name: 'style.safetensors', strength_model: 1, model: ['1', 0] })
    expect(ref(g, '3', 'model')).toEqual([id, 0])
    expect(ref(g, '4', 'clip')).toEqual(['2', 0])
    expect(loraClasses(unet)).toEqual(['LoraLoaderModelOnly'])
  })
  it('goes between the GGUF loader and the edit graph\'s own Lightning LoRA', () => {
    const g = withLoras(BUILTIN_EDIT, [{ name: 'style.safetensors', strength: 1 }])
    const [[id]] = Object.entries(g).filter(([k, n]) => n.class_type === 'LoraLoaderModelOnly' && !(k in BUILTIN_EDIT))
    expect(ref(g, '89', 'model')).toEqual([id, 0])
  })
  it('a graph with no model loader takes none, and says so', () => {
    const none: ComfyGraph = { '9': { class_type: 'SaveImage', inputs: {} } }
    expect(takesLoras(none)).toBe(false)
    expect(() => withLoras(none, [{ name: 'a.safetensors', strength: 1 }])).toThrow(/no model loader/)
  })
})

describe("what a LoRA's header says", () => {
  it('kohya: the base from ss_base_model_version, trigger words from the most frequent training tags', () => {
    const info = loraInfo('gta.safetensors', {
      ss_base_model_version: 'sdxl_base_v1-0', ss_output_name: 'GTA loading screen',
      ss_tag_frequency: JSON.stringify({ '10_gta': { gta_sa_style: 40, 'palm tree': 12, sunset: 30 }, '5_extra': { sunset: 5, car: 2 } }),
    })
    expect(info).toEqual({ name: 'gta.safetensors', family: 'SDXL', triggers: ['gta_sa_style', 'sunset', 'palm tree', 'car'], title: 'GTA loading screen' })
  })
  it('the model spec: its architecture and its trigger phrase win', () => {
    const info = loraInfo('x.safetensors', { 'modelspec.architecture': 'flux-1-dev/lora', 'modelspec.trigger_phrase': 'aidmaGTA6, vice city', 'modelspec.title': 'GTA 6', ss_base_model_version: 'sdxl_base_v1-0' })
    expect(info.family).toBe('Flux'); expect(info.triggers).toEqual(['aidmaGTA6', 'vice city']); expect(info.title).toBe('GTA 6')
  })
  it('a file that says nothing is said as not known, never guessed from its name', () => {
    expect(loraInfo('sdxl_cinematic.safetensors', null)).toEqual({ name: 'sdxl_cinematic.safetensors', family: null, triggers: [], title: null })
    expect(loraInfo('x.safetensors', { ss_tag_frequency: '{not json' }).triggers).toEqual([])
  })
  it('families from the strings files and checkpoints carry', () => {
    expect(familyOf('stable-diffusion-xl-v1-base/lora')).toBe('SDXL')
    expect(familyOf('sd_v1')).toBe('SD 1.5')
    expect(familyOf('juggernautXL_v9.safetensors')).toBe('SDXL')
    expect(familyOf('ponyDiffusionV6XL.safetensors')).toBe('Pony')
    expect(familyOf('qwen_image_2.1_turbo')).toBe('Qwen-Image')
    expect(familyOf('mystery.safetensors')).toBeNull()
    expect(familiesFit('SDXL', 'SDXL')).toBe('yes')
    expect(familiesFit('SDXL', 'Pony')).toBe('unsure')
    expect(familiesFit('SD 1.5', 'SDXL')).toBe('no')
    expect(familiesFit(null, 'SDXL')).toBe('unsure')
  })
})

describe('which LoRA requests are refused', () => {
  it('too many, a path, a name twice, a strength out of range or not a number', () => {
    expect(lorasFault(undefined)).toBeNull()
    expect(lorasFault([{ name: 'a.safetensors' }, { name: 'b.safetensors', strength: -1.5 }])).toBeNull()
    expect(lorasFault('a')).toMatch(/must be a list/)
    expect(lorasFault([1, 2, 3, 4, 5].map(i => ({ name: `${i}.safetensors` })))).toMatch(/at most 4/)
    expect(lorasFault([{ name: '../../evil.safetensors' }])).toMatch(/not a LoRA file name/)
    expect(lorasFault([{ name: 'C:\\x.safetensors' }])).toMatch(/not a LoRA file name/)
    expect(lorasFault([{ name: 'a.safetensors' }, { name: 'a.safetensors' }])).toMatch(/named twice/)
    expect(lorasFault([{ name: 'a.safetensors', strength: 3 }])).toMatch(/from -2 to 2/)
    expect(lorasFault([{ name: '' }])).toMatch(/needs a "name"/)
    expect(normaliseLoras([{ name: ' a.safetensors ' }, { name: 'b', strength: 0.333 }])).toEqual([{ name: 'a.safetensors', strength: 1 }, { name: 'b', strength: 0.33 }])
  })
  it('a folder inside the loras folder is a name, not a path out of it', () => {
    expect(lorasFault([{ name: 'styles/gta.safetensors' }])).toBeNull()
  })
})
