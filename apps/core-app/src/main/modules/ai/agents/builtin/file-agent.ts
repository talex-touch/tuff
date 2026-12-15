/**
 * FileAgent descriptor registration.
 *
 * Execution runs through the Pi-backed `AiCliOrchestrator` task runtime; this module only
 * registers the descriptor metadata exposed to Agents UI and capability discovery.
 */

import type { AgentDescriptor } from '@talex-touch/utils'
import { agentRegistry } from '../agent-registry'

const FILE_AGENT_ID = 'builtin.file-agent'

const descriptor: AgentDescriptor = {
  id: FILE_AGENT_ID,
  name: 'File Agent',
  description: '智能文件管理助手，支持文件搜索、批量重命名、自动整理和重复检测',
  version: '1.0.0',
  capabilities: [
    {
      id: 'file.search',
      name: '文件搜索',
      type: 'query',
      description: '根据条件搜索文件',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词' },
          path: { type: 'string', description: '搜索路径' },
          extensions: { type: 'array', items: { type: 'string' }, description: '文件扩展名过滤' },
          maxResults: { type: 'number', description: '最大结果数' }
        },
        required: ['query']
      },
      outputSchema: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            name: { type: 'string' },
            size: { type: 'number' },
            modifiedAt: { type: 'string' }
          }
        }
      }
    },
    {
      id: 'file.rename',
      name: '批量重命名',
      type: 'action',
      description: '批量重命名文件',
      inputSchema: {
        type: 'object',
        properties: {
          files: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                source: { type: 'string' },
                target: { type: 'string' }
              }
            }
          },
          pattern: { type: 'string', description: '重命名模式' }
        },
        required: ['files']
      },
      outputSchema: {
        type: 'object',
        properties: {
          success: { type: 'number' },
          failed: { type: 'number' },
          results: { type: 'array' }
        }
      }
    },
    {
      id: 'file.organize',
      name: '文件整理',
      type: 'action',
      description: '按规则自动整理文件',
      inputSchema: {
        type: 'object',
        properties: {
          sourcePath: { type: 'string', description: '源目录' },
          rules: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                match: { type: 'string', description: '匹配规则 (glob 或正则)' },
                targetFolder: { type: 'string', description: '目标文件夹' }
              }
            }
          },
          dryRun: { type: 'boolean', description: '仅预览不执行' }
        },
        required: ['sourcePath']
      },
      outputSchema: {
        type: 'object',
        properties: {
          moved: { type: 'number' },
          skipped: { type: 'number' },
          details: { type: 'array' }
        }
      }
    },
    {
      id: 'file.duplicates',
      name: '重复检测',
      type: 'query',
      description: '检测重复文件',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '扫描路径' },
          recursive: { type: 'boolean', description: '是否递归' },
          minSize: { type: 'number', description: '最小文件大小 (bytes)' }
        },
        required: ['path']
      },
      outputSchema: {
        type: 'object',
        properties: {
          groups: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                hash: { type: 'string' },
                size: { type: 'number' },
                files: { type: 'array', items: { type: 'string' } }
              }
            }
          },
          totalDuplicates: { type: 'number' },
          potentialSavings: { type: 'number' }
        }
      }
    }
  ],
  tools: [
    { toolId: 'file.read' },
    { toolId: 'file.write' },
    { toolId: 'file.list' },
    { toolId: 'file.move' },
    { toolId: 'file.copy' },
    { toolId: 'file.delete' },
    { toolId: 'file.info' },
    { toolId: 'file.exists' }
  ],
  enabled: true
}

export function registerFileAgent(): void {
  agentRegistry.registerAgent(descriptor)
}

export { FILE_AGENT_ID, descriptor as fileAgentDescriptor }
