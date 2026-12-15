/**
 * SearchAgent descriptor registration.
 *
 * Execution runs through the Pi-backed `AiCliOrchestrator` task runtime; this module only
 * registers the descriptor metadata exposed to Agents UI and capability discovery.
 */

import type { AgentDescriptor } from '@talex-touch/utils'
import { agentRegistry } from '../agent-registry'

const SEARCH_AGENT_ID = 'builtin.search-agent'

const descriptor: AgentDescriptor = {
  id: SEARCH_AGENT_ID,
  name: 'Search Agent',
  description: '智能搜索助手，提供语义搜索、智能排序和搜索建议',
  version: '1.0.0',
  capabilities: [
    {
      id: 'search.query',
      name: '智能搜索',
      type: 'query',
      description: '执行智能搜索',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索查询' },
          scope: { type: 'string', description: '搜索范围: files, apps, plugins, all' },
          limit: { type: 'number', description: '最大结果数' },
          filters: {
            type: 'object',
            properties: {
              type: { type: 'string', description: '类型过滤' },
              dateRange: { type: 'object', description: '日期范围' }
            }
          }
        },
        required: ['query']
      },
      outputSchema: {
        type: 'object',
        properties: {
          results: { type: 'array' },
          total: { type: 'number' },
          suggestions: { type: 'array' }
        }
      }
    },
    {
      id: 'search.semantic',
      name: '语义搜索',
      type: 'query',
      description: '基于语义理解的深度搜索',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '自然语言查询' },
          context: { type: 'string', description: '搜索上下文' },
          threshold: { type: 'number', description: '相似度阈值 (0-1)' }
        },
        required: ['query']
      },
      outputSchema: {
        type: 'object',
        properties: {
          results: { type: 'array' },
          interpretation: { type: 'string' }
        }
      }
    },
    {
      id: 'search.suggest',
      name: '搜索建议',
      type: 'query',
      description: '生成搜索建议和补全',
      inputSchema: {
        type: 'object',
        properties: {
          partial: { type: 'string', description: '部分输入' },
          context: { type: 'string', description: '当前上下文' },
          limit: { type: 'number', description: '建议数量' }
        },
        required: ['partial']
      },
      outputSchema: {
        type: 'object',
        properties: {
          suggestions: { type: 'array', items: { type: 'string' } },
          categories: { type: 'array' }
        }
      }
    },
    {
      id: 'search.rank',
      name: '结果排序',
      type: 'action',
      description: '对搜索结果进行智能排序',
      inputSchema: {
        type: 'object',
        properties: {
          results: { type: 'array', description: '待排序结果' },
          criteria: { type: 'string', description: '排序标准: relevance, date, popularity' },
          userContext: { type: 'object', description: '用户上下文' }
        },
        required: ['results']
      },
      outputSchema: {
        type: 'object',
        properties: {
          ranked: { type: 'array' },
          explanation: { type: 'string' }
        }
      }
    }
  ],
  tools: [],
  enabled: true
}

export function registerSearchAgent(): void {
  agentRegistry.registerAgent(descriptor)
}

export { SEARCH_AGENT_ID, descriptor as searchAgentDescriptor }
