/**
 * engine/genui/prompt.ts — the system-prompt section that teaches RenderUI.
 *
 * Built once from the catalog at module load and returned byte-identically
 * after that: the section rides inside the prompt prefix llama.cpp caches, so
 * it must never vary between turns. It is pushed only on turns where RenderUI
 * is among the offered tools (project chats always; a coding session once the
 * model has loaded it), the same condition that already rewrites the tool
 * list. Rules carry the failure modes the upstream prompts encode: unreferenced
 * elements vanish (OpenUI), numbers typed as strings and children omitted
 * (json-render), parents before children so a surface draws while streaming
 * (A2UI).
 */
import { GENUI_CATALOG, GENUI_GROUPS, type PropDef } from './catalog.js'

const GROUP_TITLES: Record<string, string> = {
  Layout: 'Layout (take children)',
  Content: 'Text & content',
  Data: 'Data display',
  Charts: 'Charts',
  Report: 'Coding-agent report',
  Forms: 'Forms (take children: Form only)',
  Actions: 'Actions',
}

function typeOf(def: PropDef): string {
  switch (def.type) {
    case 'enum': return (def.enum ?? []).map(v => `"${v}"`).join('|')
    case 'object[]': return `[{${Object.entries(def.fields ?? {}).map(([k, f]) => `${k}${f.required ? '*' : ''}: ${typeOf(f)}`).join(', ')}}]`
    case 'string[][]': return 'string[][]'
    case 'object': return 'object'
    default: return def.type
  }
}

function signature(name: string): string {
  const def = GENUI_CATALOG[name]
  const props = Object.entries(def.props).map(([k, p]) => `${k}${p.required ? '*' : ''}: ${typeOf(p)}`).join(', ')
  return `- ${name}(${props})${def.children === 'any' ? ' [children]' : ''} — ${def.description}`
}

const EXAMPLE = {
  surface: 'plan',
  spec: {
    root: 'card',
    elements: {
      card: { type: 'Card', props: { title: 'Weekend build plan' }, children: ['steps', 'costs', 'form', 'next'] },
      steps: { type: 'Steps', props: { items: [{ title: 'Cut the frame', status: 'done' }, { title: 'Resin pour', status: 'active', details: '2 kg, 24 h cure' }] } },
      costs: { type: 'Table', props: { columns: ['Item', 'Qty', 'Cost'], rows: [['Resin', '2 kg', '$60'], ['Pigment', '1', '$12']] } },
      form: { type: 'Form', props: { title: 'Adjust', action: 'recalc' }, children: ['kg', 'go'] },
      kg: { type: 'Slider', props: { name: 'kg', label: 'Resin (kg)', min: 1, max: 5, step: 0.5, value: 2 } },
      go: { type: 'Button', props: { label: 'Recalculate', variant: 'primary' } },
      next: { type: 'FollowUps', props: { items: ['Show the cost by week', 'What if I use walnut?'] } },
    },
  },
}

// Options to choose from: the shape a request like "show me a few designs"
// should get (F171). Its surface id is descriptive on purpose — a model copies
// example ids, and a generic one would make later answers replace this one.
const OPTIONS_EXAMPLE = {
  surface: 'path-options',
  spec: {
    root: 'card',
    elements: {
      card: { type: 'Card', props: { title: 'Two directions for the garden path' }, children: ['grid', 'ask'] },
      grid: { type: 'Grid', props: { columns: 2 }, children: ['a', 'b'] },
      a: { type: 'Card', props: { title: 'A · Weathered stone', description: 'Quiet and lasting; slow to lay' }, children: ['a-img', 'a-tag', 'a-kv', 'a-go'] },
      'a-img': { type: 'Image', props: { prompt: 'curving path of weathered grey flagstones through low ferns, morning light, photo', alt: 'Stone path' } },
      'a-tag': { type: 'Badge', props: { text: 'Recommended', variant: 'success' } },
      'a-kv': { type: 'KeyValue', props: { rows: [{ label: 'Mood', value: 'calm' }, { label: 'Effort', value: 'high' }] } },
      'a-go': { type: 'Button', props: { label: 'Choose A', action: 'choose', context: { option: 'A' }, variant: 'primary' } },
      b: { type: 'Card', props: { title: 'B · Painted timber', description: 'Bright and quick; needs repainting' }, children: ['b-img', 'b-kv', 'b-go'] },
      'b-img': { type: 'Image', props: { prompt: 'path of painted turquoise timber boards through a bright cottage garden, photo', alt: 'Timber path' } },
      'b-kv': { type: 'KeyValue', props: { rows: [{ label: 'Mood', value: 'playful' }, { label: 'Effort', value: 'low' }] } },
      'b-go': { type: 'Button', props: { label: 'Choose B', action: 'choose', context: { option: 'B' } } },
      ask: { type: 'Text', props: { text: 'Which one feels right for the front yard?' } },
    },
  },
}

type ExampleCall = { surface: string; spec: { root: string; elements: Record<string, { type: string; props: object; children?: string[] }> } }

/** An example call with its Images taken out, and out of every children list. */
function withoutPictures(call: ExampleCall): ExampleCall {
  const els = call.spec.elements
  const elements: ExampleCall['spec']['elements'] = {}
  for (const id of Object.keys(els)) {
    const el = els[id]
    if (el.type === 'Image') continue
    elements[id] = el.children ? { ...el, children: el.children.filter(c => els[c]?.type !== 'Image') } : el
  }
  return { surface: call.surface, spec: { root: call.spec.root, elements } }
}

/**
 * When the surface is the answer. A project chat lives in the dashboard, so a
 * surface IS the answer for options, designs and choices (F171: "write your
 * prose first" ended the turn on prose). A coding session may be a terminal,
 * which draws no surface, so there the answer stays in prose.
 */
const OPENING = {
  project: `You can draw UI right in this chat with the RenderUI tool: cards, tables, plans with steps, charts, key facts, forms and buttons. When your answer offers options, designs, ideas, a comparison or a choice — or lays out figures or steps the user will act on — the surface IS the answer: call RenderUI first, with at most one sentence of prose before it, and put the details, your recommendation and your question inside the surface. Never also write the same options out as prose. Plain prose is for a short direct answer, a single open question, or a draft the user asked to read. One surface per answer.`,
  session: `You can draw UI in the user's dashboard with the RenderUI tool: cards, tables, plans with steps, charts, key facts, forms and buttons. Use it when structure helps — options to choose from, a comparison, a plan, figures. In a coding session the user may be in a terminal, which draws no surface: write your answer in prose and add one surface alongside it, never instead of the text, and never instead of editing the files. Pictures (an Image "prompt") and files (an Image "src" path) are shown in project chats only; leave them out here.`,
}

export type GenuiPromptMode = keyof typeof OPENING

/**
 * The picture wording, per mode (F174). Pictures are painted in project chats
 * only, so a coding session's section never asks for one — not in Shapes, not
 * in rule 5 or 11, not in the options example. A shared line there that gave
 * each design a prompted Image contradicted the session opening that says to
 * leave them out, and a model that followed it drew "not generated" in every
 * card: the F174 symptom. The catalog's shared Image line also offers a file
 * path in "src", which the engine shows in project chats only too, so the
 * session opening names files beside pictures (review of the file Images).
 * Static per mode, so each section stays byte-stable.
 */
const PICTURES: Record<GenuiPromptMode, { shapes: string; ideas: string; url: string; wait: string; example: ExampleCall }> = {
  project: {
    // Takes, length and the fence (F176, live run 2026-10-12/13): told nothing
    // about them, the model wrote a ComfyUI workflow of six KSamplers per design
    // and drove the server through Bash, with its paragraph prompts kept in files.
    shapes: `Each design gets a picture: an Image with a "prompt" in its card — a detailed description (subject, shape, materials, colours, lighting); paragraphs are fine. For a physical thing that may be 3D-printed: one subject, whole, centred, front three-quarter view, plain light-grey background, no text. Several takes of one design: the same prompt with different "seed"s. The engine paints these; never call an image server, write a ComfyUI workflow or save renders yourself. Or transform a project photo: Image "source" + "transform" "edit" (a change, even if asked as a "variation"), "vary" or "outline" (a tracing sheet to paint from). To redo one that came out wrong: the same Image plus "fix" = everything wrong so far, as the user put it; do not re-describe the scene.`,
    // Rule 5 forbids inventing numbers, and a seed is a number from no tool
    // result: the rule names it among the model's own (review of that run).
    ideas: ` — and the whole-number "seed" of a picture's take`,
    url: `Never invent an image URL: describe the picture in the Image's "prompt".`,
    wait: ` or wait for pictures — they fill in by themselves`,
    example: OPTIONS_EXAMPLE,
  },
  session: {
    shapes: `An idea with no picture still gets a card: describe its look in the card's text.`,
    ideas: '',
    url: `With no real image URL, leave the Image out.`,
    wait: '',
    example: withoutPictures(OPTIONS_EXAMPLE),
  },
}

/**
 * Components a coding session is not shown: a Model3D draws a model MakeModel
 * built, and MakeModel and the model files exist in project chats only
 * (engine/print3d); outside one the engine marks it off, so naming it there
 * would offer a view that never draws. A Gallery draws a batch MakePictures
 * started, which exists in project chats only too (engine/imagegen/batch.ts).
 */
const PROJECT_ONLY = new Set(['Model3D', 'Gallery'])

function build(mode: GenuiPromptMode): string {
  const groups = GENUI_GROUPS.map(g => {
    const names = Object.keys(GENUI_CATALOG).filter(n => GENUI_CATALOG[n].group === g && (mode === 'project' || !PROJECT_ONLY.has(n)))
    return `### ${GROUP_TITLES[g] ?? g}\n${names.map(signature).join('\n')}`
  }).join('\n')
  return `<RENDER_UI>
${OPENING[mode]}

Shapes: options or designs → a Grid of Cards, one per option (its name as title, a one-line pitch as description, KeyValue or Tags for its traits, a Button to choose it, a Badge "Recommended" on the one you recommend); a comparison → a Table; steps → Steps; figures → KeyValue, Metric or a chart; a pick from fixed answers → Buttons, or a Radio in a Form. ${PICTURES[mode].shapes}

RenderUI takes two arguments: "surface" (a short id) and "spec" ({ "root": "<id>", "elements": { "<id>": { "type": "<Component>", "props": { … }, "children": ["<id>", …] }, … } }). Use the tool call itself — never write the arguments into your reply.

Rules:
1. "root" names the element drawn first; every other element must be reachable from it through "children" — an element nothing references is dropped.
2. Element ids are short names you choose (letters, digits, - and _). Only components marked [children] take a "children" list of ids; every other component is a leaf.
3. Props hold literal values only — no expressions, templates or bindings. Numbers are numbers (2, not "2"); lists are JSON arrays; option lists may be plain strings.
4. Put "surface" before "spec", and write each parent before its children with the root first, so the surface draws while you stream.
5. Facts must be real: numbers, prices, file paths, test counts, command output and URLs come from your tool results or the conversation — never invent them. Ideas you propose (designs, names, options${PICTURES[mode].ideas}) are yours to write, and drawing them is the point. ${PICTURES[mode].url}
6. A Button click sends its action name, its context and every input value on the surface back to you as the user's next message; a Button inside a Form needs no action of its own, and one with no action sends its label. Give the main Button variant "primary". Input names are unique on a surface.
7. FollowUps go last: 2-4 short questions the user is likely to ask you next; a chip click sends its text as the user's next message. A question you are asking the user goes in a Text line (or as Buttons when it has fixed answers), never in FollowUps.
8. Inside Tabs, each child element carries "tab": "<tab value>" next to its "type" (not inside props).
9. Keep it small: a few dozen elements at most, tables under ~50 rows with one cell per column, charts under ~30 points with the unit in yLabel. For long text inside a surface use a Markdown element; never add a Callout or Text that explains the UI itself.
10. To change a surface you already drew, call RenderUI again with the same "surface" id — it is replaced in place and input values are kept by name.
11. The tool result's notes are already shown to the user. Call again only for a dropped element or a cut-off spec, never to tidy a note${PICTURES[mode].wait}; do not resend the same spec.

Example arguments — options to choose from (a Card per option; the recommended one carries the Badge and the "primary" Button):
${JSON.stringify(PICTURES[mode].example)}

Example arguments — a plan with a table, a form and follow-ups:
${JSON.stringify(EXAMPLE)}

## Components (prop*: required; "a"|"b": one of)
${groups}
</RENDER_UI>`
}

const SECTIONS: Record<GenuiPromptMode, string> = { project: build('project'), session: build('session') }

/**
 * The RENDER_UI prompt section for a project chat or a coding session; the
 * same string on every call in a mode, so the prefix cache holds.
 */
export function genuiPromptSection(mode: GenuiPromptMode): string {
  return SECTIONS[mode]
}

/** The options example from the project chat's prompt (a coding session's has no Images), for tests. */
export function genuiOptionsExampleCall(): typeof OPTIONS_EXAMPLE {
  return JSON.parse(JSON.stringify(OPTIONS_EXAMPLE))
}

/** The worked example from the prompt, for tests and the dashboard demo. */
export function genuiExampleCall(): typeof EXAMPLE {
  return JSON.parse(JSON.stringify(EXAMPLE))
}
