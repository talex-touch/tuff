/**
 * WorkflowAgent descriptor registration.
 *
 * Execution runs through the Pi-backed `AiCliOrchestrator` task runtime; this module only
 * registers the descriptor metadata exposed to Agents UI and workflow configuration.
 */

import type { AgentDescriptor } from '@talex-touch/utils'
import { agentRegistry } from '../agent-registry'

const WORKFLOW_AGENT_ID = 'builtin.workflow-agent'

const descriptor: AgentDescriptor = {
  id: WORKFLOW_AGENT_ID,
  name: 'Workflow Agent',
  description: '轻量级工作流智能体，支持串联多个 Agent 任务',
  version: '1.0.0',
  category: 'workflow',
  capabilities: [
    {
      id: 'workflow.run',
      name: '执行工作流',
      type: 'workflow',
      description: '按顺序执行多个智能体任务',
      inputSchema: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                agentId: { type: 'string' },
                type: { type: 'string' },
                input: { type: 'object' }
              },
              required: ['agentId']
            }
          },
          continueOnError: { type: 'boolean' }
        },
        required: ['steps']
      }
    },
    {
      id: 'workflow.plan',
      name: '生成工作流计划',
      type: 'workflow',
      description: '基于输入生成简单的工作流计划'
    }
  ],
  tools: [],
  enabled: true
}

export function registerWorkflowAgent(): void {
  agentRegistry.registerAgent(descriptor)
}

export { WORKFLOW_AGENT_ID, descriptor as workflowAgentDescriptor }
