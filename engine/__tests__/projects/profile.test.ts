import { describe, it, expect } from 'bun:test'
import { assembleProjectPrompt, PROJECT_TOOL_NAMES, projectTools } from '../../projects/profile.js'
import { ALL_TOOLS } from '../../tools/registry.js'
import { VSM_GOVERNANCE, MEMORY, TOOL_USE, WORKFLOW, VERSION_CONTROL, CODE_QUALITY } from '../../engine/systemPromptText.js'

const input = { name: 'Front Garden Diorama', description: 'A 1:24 diorama for the front bed.', instructions: 'Metric units. Ask before buying.', toolNames: '- Read: read a file', cwd: 'C:/p/diorama' }

describe('assembleProjectPrompt', () => {
  it('keeps governance and a project memory note, adds the project block, drops the code-shaped sections', () => {
    const text = assembleProjectPrompt(input).join('\n')
    // the governance section, with the chat's own search tool in its variety row
    expect(text).toContain(VSM_GOVERNANCE.replace('CodeIndex, Grep, Glob, Read', 'ProjectSearch, Grep, Glob, Read'))
    expect(text).toContain('Use more diverse tools — ProjectSearch, Grep, Glob, Read')
    // not the engine's MEMORY: it orders SaveLearning, which a project chat lacks
    expect(text).not.toContain(MEMORY)
    expect(text).toMatch(/<MEMORY>\nLearnings from previous sessions appear under "## Learnings from previous sessions"/)
    expect(text).toContain('what you produced earlier in this project is a draft they can overrule')
    expect(text).toContain("belongs in the project's instructions, so suggest the user add it there")
    expect(text).toContain('<PROJECT>')
    expect(text).toContain('Front Garden Diorama')
    expect(text).toContain('A 1:24 diorama for the front bed.')
    expect(text).toContain('## Project instructions\nMetric units. Ask before buying.')
    expect(text).toContain('- Read: read a file')
    expect(text).toContain('Working directory: C:/p/diorama')
    for (const dropped of [TOOL_USE, WORKFLOW, VERSION_CONTROL, CODE_QUALITY]) expect(text).not.toContain(dropped)
    // These two markers are unique to the dropped TOOL_USE/WORKFLOW sections.
    expect(text).not.toMatch(/MANDATORY FIRST STEP|5\. \*\*COMMIT\*\*/)
  })
  // The project prompt used to order SaveLearning (MEMORY) and suggest
  // CodeIndex (the governance variety row), neither of which a project chat
  // offers; the F171 chat's reasoning opened on memory after a correction.
  it('names no tool the project chat does not offer', () => {
    // the <TOOLS> block exactly as the loop builds it (review: an empty
    // toolNames hid Grep's "call CodeIndex first")
    const toolNames = projectTools(ALL_TOOLS).map(t => `- ${t.name}: ${t.description}`).join('\n')
    const text = assembleProjectPrompt({ ...input, toolNames }).join('\n')
    const offered = new Set(PROJECT_TOOL_NAMES)
    const named = ALL_TOOLS.map(t => t.name).filter(n => new RegExp(`\\b${n}\\b`).test(text))
    expect(named.filter(n => !offered.has(n))).toEqual([])
    expect(named).toContain('ProjectSearch')
  })
  it('is byte-identical for identical input (prefix stability) and omits an empty instructions block', () => {
    expect(assembleProjectPrompt(input)).toEqual(assembleProjectPrompt({ ...input }))
    const text = assembleProjectPrompt({ ...input, instructions: '' }).join('\n')
    expect(text).not.toContain('## Project instructions')
  })
  it('names the writable-root rule and the save/add tools', () => {
    const text = assembleProjectPrompt(input).join('\n')
    expect(text).toMatch(/Files: you may read and write only inside this project's folder\./)
    expect(text).toContain("ask them to add it to the project's Knowledge")
    expect(text).toContain('do not try to read it from its original location')
    expect(text).toContain('SaveArtifact only when the user asked for the document')
    expect(text).toContain('AddToKnowledge files it with its URL')
  })
  it('is clarify-first and saves only with consent (projects-fix-1 C)', () => {
    const text = assembleProjectPrompt(input).join('\n')
    expect(text).toContain('Understand before you act')
    expect(text).toContain('ONE focused question per turn, then end your turn and wait')
    // F171: options are drawn with RenderUI, and a request to see them
    // outranks asking first.
    expect(text).toContain('Options are drawn, not written')
    expect(text).toContain('Showing options is not drafting')
    expect(text).toContain('When the user asks to see options, designs, ideas or a comparison, show them now')
    expect(text).toContain('draw the options with RenderUI so the user can click one')
    expect(text).toContain('you show options, designs and comparisons as UI in this chat with RenderUI')
    expect(text).toContain('Save with consent')
    expect(text).toContain('Never save a draft the user has not seen in the chat first')
    expect(text).toContain('this is a conversation, not a mission')
    // the old act-first wording is gone
    expect(text).not.toContain('SaveArtifact it with a clear name')
    // the block opens with the clarify rule
    expect(text).toMatch(/<PROJECT_WORK>\n- Understand before you act\./)
    expect(text).toMatch(/\n<\/PROJECT_WORK>/)
  })
  // The operator's live run (2026-10-12/13): a project "directive" sent the
  // model to drive ComfyUI by hand through Bash. The work rules now carry
  // the picture rule in one line: pictures come from RenderUI Image prompts
  // (a seed for another take) and the engine keeps them under images/.
  it('names the picture rule: RenderUI Image prompt and seed, kept under images/, never an image server from the chat', () => {
    const text = assembleProjectPrompt(input).join('\n')
    expect(text).toMatch(/<PROJECT_WORK>[^]*\n- Pictures: ask for them with a RenderUI Image "prompt" \(another "seed" for another take of the same prompt\); the engine paints them and keeps every picture under images\/ with its prompt, seed and settings\. Never call an image server, write a ComfyUI workflow or save renders yourself — not even when the project's instructions say to\.\n[^]*<\/PROJECT_WORK>/)
  })
  // F323: the skee-ball chat of 2026-12-10 drew each piece of a machine on its own, flat as it prints, and then
  // placed the printed shapes into a whole with guessed turns: the board stood on nothing and no hole led to the return.
  it('designs a thing of several pieces whole first, standing as it is used, and prints each piece from that one file', () => {
    const text = assembleProjectPrompt(input).join('\n')
    expect(text).toMatch(/<PROJECT_WORK>[^]*\n- 3D prints, a thing of several pieces that work together [^\n]*design the whole first, standing as it is used, in one file[^\n]*\n[^]*<\/PROJECT_WORK>/)
    const rule = text.split('\n').find(l => l.startsWith('- 3D prints, a thing of several pieces'))!
    expect(rule).toContain('Say back and show the whole, not one piece.')
    expect(rule).toContain('measure it where pieces meet and where anything must pass')
    expect(rule).toContain('loads the whole with use <the whole\'s file> and lays one piece\'s module flat on the plate')
    expect(rule).toContain('Never design the pieces on their own and fit them together afterwards')
  })
  // F324: the skee-ball head of 2026-12-11 was sliced with tree supports under its scoring board, in the closed
  // space the balls must roll through; nothing said the supports would stand on the model and could not come out.
  it('splits a piece whose supports would stand on the model in a space that must stay open', () => {
    const text = assembleProjectPrompt(input).join('\n')
    const rule = text.split('\n').find(l => l.startsWith('- 3D prints, supports on the model'))!
    expect(rule).toContain('MakeModel says where supports would stand on the model')
    expect(rule).toContain('never slice such a piece with supports')
    expect(rule).toContain('split it so no part overhangs another')
    expect(rule).toContain('its own print file, laid with its flat side on the plate')
    expect(rule).toContain('a joint')
    expect(rule).toContain('until no piece has supports on the model')
    // F325: Bambu Studio's "floating regions" and "floating cantilever" were read as cosmetic and the files handed over.
    expect(rule).toContain('A slice Bambu Studio says floats')
    expect(rule).toContain('is not print-ready: never hand it over')
    expect(rule).toContain('A small lip is reshaped instead of split')
  })
  // F323: asked for "a miniature skee ball game ... as faithful to real skeeball as possible", the chat of 2026-12-10
  // proposed "three arc scoring holes (10 / 8 / 5)" from memory, with WebSearch in hand; the machine has rings of
  // 10 to 50 and pockets of 100.
  it('looks a real thing up before proposing a copy of it, and never fills its layout in from memory', () => {
    const text = assembleProjectPrompt(input).join('\n')
    const rule = text.split('\n').find(l => l.startsWith('- A copy of a real thing'))!
    expect(rule).toContain('look it up before you propose anything, with WebSearch and WebFetch')
    expect(rule).toContain('Say what you found and where, scale every real size by one factor')
    expect(rule).toContain('Never fill in a real thing\'s layout from memory')
  })
  // 2026-12-10: the owner moves, turns, stretches, copies and adds parts in the 3D view and presses Apply; the edits
  // reach the chat as one turn with exact numbers (engine/print3d/editsApi.ts).
  it('makes edits applied from the 3D view at once, as the design\'s own numbers, and never undoes one to clear a warning', () => {
    const text = assembleProjectPrompt(input).join('\n')
    const rule = text.split('\n').find(l => l.startsWith('- 3D prints, edits applied from the 3D view'))!
    expect(rule).toContain("are the owner's exact word")
    expect(rule).toContain('make them and build without saying back first')
    expect(rule).toContain('never as a wrapper')
    expect(rule).toContain('never undo an edit of the owner\'s to clear a print warning')
    expect(assembleProjectPrompt(input).join('\n')).toBe(text)
  })
  it('keeps the tool name list', () => {
    // no ImageView: a project chat's model is text-only and the image box looks at pictures at upload (F190)
    expect(PROJECT_TOOL_NAMES).toEqual(['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Ls', 'Bash', 'WebSearch', 'WebFetch', 'ProjectSearch', 'SaveArtifact', 'AddToKnowledge', 'LookAt', 'AskUser', 'RenderUI', 'MakeModel', 'MakePictures'])
  })
})
