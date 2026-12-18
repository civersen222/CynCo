import type { ToolImpl, ApprovalTier } from './types.js'
import type { ToolDefinition } from '../types.js'
import { readTool } from './impl/read.js'
import { writeTool } from './impl/write.js'
import { editTool } from './impl/edit.js'
import { bashTool } from './impl/bash.js'
import { globTool } from './impl/glob.js'
import { grepTool } from './impl/grep.js'
import { gitTool } from './impl/git.js'
import { webFetchTool } from './impl/webFetch.js'
import { imageViewTool } from './impl/imageView.js'
import { notebookEditTool } from './impl/notebookEdit.js'
import { multiEditTool } from './impl/multiEdit.js'
import { applyPatchTool } from './impl/applyPatch.js'
import { lsTool } from './impl/ls.js'
import { webSearchTool } from './impl/webSearch.js'
import { saveLearningTool } from './impl/saveLearning.js'
import { codeIndexTool } from './impl/codeIndex.js'
import { spawnAgentTool } from './impl/spawnAgent.js'
import { collectAgentTool } from './impl/collectAgent.js'
import { indexResearchTool } from './impl/indexResearch.js'
import { replaceFunctionTool } from './impl/replaceFunction.js'
import { mflTool } from './impl/mfl.js'
import { loadToolsTool } from './impl/loadTools.js'
import { runSkillTool, listSkillsTool } from './impl/skillTools.js'
import { askUserTool } from './askUser.js'
import {
  contractCreateTool,
  contractAssertPassTool,
  contractAssertFailTool,
  contractStatusTool,
} from './contract.js'
import { projectSearchTool, saveArtifactTool, addToKnowledgeTool, lookAtTool } from '../projects/tools.js'
import { renderUiTool } from '../genui/renderUiTool.js'
import { makeModelTool } from '../print3d/tool.js'
import { makePicturesTool } from '../imagegen/batchTool.js'

export const ALL_TOOLS: ToolImpl[] = [
  readTool, globTool, grepTool, editTool, writeTool,
  bashTool, gitTool, webFetchTool, webSearchTool, imageViewTool, notebookEditTool,
  multiEditTool, applyPatchTool, lsTool, codeIndexTool, saveLearningTool,
  spawnAgentTool, collectAgentTool, indexResearchTool, replaceFunctionTool, mflTool,
  loadToolsTool, runSkillTool, listSkillsTool, askUserTool,
  contractCreateTool, contractAssertPassTool, contractAssertFailTool, contractStatusTool,
  projectSearchTool, saveArtifactTool, addToKnowledgeTool, lookAtTool,
  renderUiTool, makeModelTool, makePicturesTool,
]

export function getToolsByTier(tier: ApprovalTier): ToolImpl[] {
  return ALL_TOOLS.filter(t => t.tier === tier)
}

/** Default-loaded tools — surfaced to the model up front every turn. */
export function getCoreTools(): ToolImpl[] {
  return ALL_TOOLS.filter(t => t.core)
}

/** Load-on-demand tools — surfaced only after load_tools / run_skill / S5 surface. */
export function getExtendedTools(): ToolImpl[] {
  return ALL_TOOLS.filter(t => !t.core)
}

export function getToolByName(name: string): ToolImpl | undefined {
  return ALL_TOOLS.find(t => t.name === name)
}

export function getToolDefinitions(tools?: ToolImpl[]): ToolDefinition[] {
  return (tools ?? ALL_TOOLS).map(t => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema,
  }))
}
