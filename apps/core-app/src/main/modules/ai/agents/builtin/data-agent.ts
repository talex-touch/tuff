/**
 * DataAgent descriptor registration.
 *
 * Execution runs through the Pi-backed `AiCliOrchestrator` task runtime; this module only
 * registers the descriptor metadata exposed to Agents UI and capability discovery.
 */

import type { AgentDescriptor } from '@talex-touch/utils'
import { agentRegistry } from '../agent-registry'

const DATA_AGENT_ID = 'builtin.data-agent'

const descriptor: AgentDescriptor = {
  id: DATA_AGENT_ID,
  name: 'Data Agent',
  description: '智能数据处理助手，支持数据提取、格式转换、清洗和分析',
  version: '1.0.0',
  capabilities: [
    {
      id: 'data.extract',
      name: '数据提取',
      type: 'action',
      description: '从文本或文件中提取结构化数据',
      inputSchema: {
        type: 'object',
        properties: {
          source: { type: 'string', description: '数据源 (文本或文件路径)' },
          sourceType: { type: 'string', description: '源类型: text, file, url' },
          schema: {
            type: 'object',
            description: '期望的数据结构'
          },
          format: { type: 'string', description: '源格式: json, csv, xml, text' }
        },
        required: ['source']
      },
      outputSchema: {
        type: 'object',
        properties: {
          data: { type: 'object' },
          metadata: { type: 'object' }
        }
      }
    },
    {
      id: 'data.transform',
      name: '数据转换',
      type: 'action',
      description: '转换数据结构或格式',
      inputSchema: {
        type: 'object',
        properties: {
          data: { type: 'object', description: '输入数据' },
          transforms: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: { type: 'string', description: '转换类型: map, filter, reduce, sort' },
                config: { type: 'object' }
              }
            }
          }
        },
        required: ['data', 'transforms']
      },
      outputSchema: {
        type: 'object',
        properties: {
          result: { type: 'object' },
          applied: { type: 'array' }
        }
      }
    },
    {
      id: 'data.format',
      name: '格式转换',
      type: 'action',
      description: '在不同数据格式间转换',
      inputSchema: {
        type: 'object',
        properties: {
          data: { type: 'object', description: '输入数据' },
          fromFormat: { type: 'string', description: '源格式: json, csv, xml, yaml' },
          toFormat: { type: 'string', description: '目标格式: json, csv, xml, yaml' },
          options: { type: 'object', description: '格式化选项' }
        },
        required: ['data', 'toFormat']
      },
      outputSchema: {
        type: 'object',
        properties: {
          output: { type: 'string' },
          format: { type: 'string' }
        }
      }
    },
    {
      id: 'data.clean',
      name: '数据清洗',
      type: 'action',
      description: '清洗和规范化数据',
      inputSchema: {
        type: 'object',
        properties: {
          data: { type: 'object', description: '输入数据' },
          rules: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                field: { type: 'string' },
                action: {
                  type: 'string',
                  description: '清洗动作: trim, lowercase, removeEmpty, dedupe'
                }
              }
            }
          }
        },
        required: ['data']
      },
      outputSchema: {
        type: 'object',
        properties: {
          cleaned: { type: 'object' },
          changes: { type: 'number' },
          removed: { type: 'number' }
        }
      }
    },
    {
      id: 'data.analyze',
      name: '数据分析',
      type: 'query',
      description: '对数据进行简单统计分析',
      inputSchema: {
        type: 'object',
        properties: {
          data: { type: 'array', description: '数据数组' },
          metrics: {
            type: 'array',
            items: { type: 'string' },
            description: '分析指标: count, sum, avg, min, max, distribution'
          },
          groupBy: { type: 'string', description: '分组字段' }
        },
        required: ['data']
      },
      outputSchema: {
        type: 'object',
        properties: {
          summary: { type: 'object' },
          groups: { type: 'object' }
        }
      }
    }
  ],
  tools: [{ toolId: 'file.read' }, { toolId: 'file.write' }],
  enabled: true
}

export function registerDataAgent(): void {
  agentRegistry.registerAgent(descriptor)
}

export { DATA_AGENT_ID, descriptor as dataAgentDescriptor }
