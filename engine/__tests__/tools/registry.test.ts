import { describe, expect, it } from 'bun:test'
import type { ToolImpl, ApprovalTier, ToolResult } from '../../tools/types.js'
import { ALL_TOOLS, getToolsByTier, getToolDefinitions } from '../../tools/registry.js'

describe('tool types', () => {
  it('ToolImpl shape is correct', () => {
    const tool: ToolImpl = {
      name: 'TestTool',
      description: 'A test tool',
      inputSchema: { type: 'object', properties: { foo: { type: 'string' } } },
      tier: 'auto',
      execute: async () => ({ output: 'ok', isError: false }),
    }
    expect(tool.name).toBe('TestTool')
    expect(tool.tier).toBe('auto')
  })
})

describe('tool registry', () => {
  it('exports all 36 tools', () => {
    // 36 since 2026-12-18: MakePictures (picture batches, engine/imagegen/batchTool.ts).
    expect(ALL_TOOLS).toHaveLength(36)
    expect(ALL_TOOLS.map(t => t.name)).toContain('LookAt')
    expect(ALL_TOOLS.map(t => t.name)).toContain('MakeModel')
    const names = ALL_TOOLS.map(t => t.name)
    expect(names).toContain('Read')
    expect(names).toContain('Write')
    expect(names).toContain('Edit')
    expect(names).toContain('Bash')
    expect(names).toContain('Glob')
    expect(names).toContain('Grep')
    expect(names).toContain('Git')
    expect(names).toContain('WebFetch')
    expect(names).toContain('ImageView')
    expect(names).toContain('NotebookEdit')
    expect(names).toContain('MultiEdit')
    expect(names).toContain('ApplyPatch')
    expect(names).toContain('Ls')
    expect(names).toContain('CodeIndex')
    expect(names).toContain('WebSearch')
    expect(names).toContain('SaveLearning')
    expect(names).toContain('IndexResearch')
    expect(names).toContain('SubAgent')
    expect(names).toContain('CollectAgent')
    expect(names).toContain('ContractCreate')
    expect(names).toContain('ContractAssertPass')
    expect(names).toContain('ContractAssertFail')
    expect(names).toContain('ContractStatus')
    expect(names).toContain('Mfl')
    expect(names).toContain('AskUser')
    expect(names).toContain('load_tools')
    expect(names).toContain('run_skill')
    expect(names).toContain('list_skills')
    expect(names).toContain('ProjectSearch')
    expect(names).toContain('SaveArtifact')
    expect(names).toContain('AddToKnowledge')
  })

  it('getToolsByTier returns correct split', () => {
    const auto = getToolsByTier('auto')
    const approval = getToolsByTier('approval')
    expect(auto.every(t => t.tier === 'auto')).toBe(true)
    expect(approval.every(t => t.tier === 'approval')).toBe(true)
    expect(auto.length + approval.length).toBe(36)
  })

  it('getToolDefinitions returns ToolDefinition[] for callModel', () => {
    const defs = getToolDefinitions()
    expect(defs.length).toBe(36)
    for (const def of defs) {
      expect(def).toHaveProperty('name')
      expect(def).toHaveProperty('description')
      expect(def).toHaveProperty('input_schema')
      expect(def.input_schema).toHaveProperty('type', 'object')
    }
  })
})
