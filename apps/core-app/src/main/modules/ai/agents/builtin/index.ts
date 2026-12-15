/**
 * Built-in Agents
 *
 * Pre-configured agents that ship with Talex Touch.
 */

import { registerDataAgent } from './data-agent'
import { registerFileAgent } from './file-agent'
import { registerSearchAgent } from './search-agent'
import { registerWorkflowAgent } from './workflow-agent'

/**
 * Register all built-in agents
 */
export function registerBuiltinAgents(): void {
  registerFileAgent()
  registerSearchAgent()
  registerDataAgent()
  registerWorkflowAgent()
}

export { DATA_AGENT_ID, dataAgentDescriptor, registerDataAgent } from './data-agent'
export { FILE_AGENT_ID, fileAgentDescriptor, registerFileAgent } from './file-agent'
export { SEARCH_AGENT_ID, searchAgentDescriptor, registerSearchAgent } from './search-agent'
export { WORKFLOW_AGENT_ID, workflowAgentDescriptor, registerWorkflowAgent } from './workflow-agent'
