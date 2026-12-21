/**
 * Clean MCP & UnifiedToolCatalog registration exports for `@integrator` 1-line wiring
 * into `orchestrator-mcp-tools.ts` and `unified-tool-catalog.ts`.
 *
 * Security invariants:
 * - Hand-written schemas with `additionalProperties: false`.
 * - Contextual/domain-scoped tools so E02's 6-core default surface stays unchanged.
 * - ZERO tools that approve `permission_approval` or extend `budget_escalation`
 *   (Human Inbox remains strictly human-only).
 * - All outputs are sanitized via `sanitizeOutboundText` and bounded to 64 KiB.
 */

import type { JsonSchema } from '@talex-touch/utils'
import type { McpCallOutcome, McpToolDescriptor } from '../../mcp-host/mcp-host-protocol'
import type { UnifiedGatewayToolSpec } from '../unified-tool-catalog'
import { Buffer } from 'node:buffer'
import {
  sanitizeOutboundText,
  TUFFER_MIKO_MAX_ARTIFACT_READ_BYTES,
  TUFFER_MIKO_PROTOCOL_VERSIONS
} from './types'

type StrictObjectSchema = JsonSchema & { additionalProperties: false }

const TUFFER_STATUS_SCHEMA: StrictObjectSchema = {
  type: 'object',
  properties: {
    includeChannels: {
      type: 'boolean',
      description: 'Include owned IM channel summary (default true)'
    }
  },
  additionalProperties: false
}

const TUFFER_TRACE_SCHEMA: StrictObjectSchema = {
  type: 'object',
  properties: {
    correlationId: {
      type: 'string',
      description: 'Immutable correlationId (corr_<uuid>) to inspect'
    }
  },
  required: ['correlationId'],
  additionalProperties: false
}

const MIKO_MEMORY_SYNC_SCHEMA: StrictObjectSchema = {
  type: 'object',
  properties: {
    scopeRef: {
      type: 'string',
      description: 'Target memory scope_ref ("global" or "project:<id>")'
    },
    workspaceDir: {
      type: 'string',
      description: 'Optional MikoBot workspace directory override'
    }
  },
  required: ['scopeRef'],
  additionalProperties: false
}

const MIKO_SKILLS_SCHEMA: StrictObjectSchema = {
  type: 'object',
  properties: {
    onlyApproved: {
      type: 'boolean',
      description: 'Return only enabled & revision-approved skills (default true)'
    }
  },
  additionalProperties: false
}

const TUFFER_IM_PAUSE_SCHEMA: StrictObjectSchema = {
  type: 'object',
  properties: {
    paused: {
      type: 'boolean',
      description: 'True to pause IM dispatch, false to resume'
    },
    reason: {
      type: 'string',
      description: 'Optional short operator reason'
    }
  },
  required: ['paused'],
  additionalProperties: false
}

export const TUFFER_MIKO_MCP_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: 'tuff_tuffer_status',
    description:
      'Inspect local Tuffer Link & MikoBot bridge connectivity, active channel sovereignty, pending reconciliations, and protocol compatibility versions (read-only).',
    inputSchema: TUFFER_STATUS_SCHEMA as unknown as Record<string, unknown>
  },
  {
    name: 'tuff_tuffer_trace',
    description:
      'Query the 4-stage cross-stack diagnostic waterfall for a correlationId (corr_<uuid>) across IM ingress, tuffer-link queue, A2A/MCP bridge, and Tuff orchestration/delivery (sanitized, read-only).',
    inputSchema: TUFFER_TRACE_SCHEMA as unknown as Record<string, unknown>
  },
  {
    name: 'tuff_miko_memory_sync',
    description:
      'Run anti-split-brain Dream Markdown <-> Tuff ContextHygiene sync for a single scope_ref (global or project:<id>) honoring tombstones and secret filtering.',
    inputSchema: MIKO_MEMORY_SYNC_SCHEMA as unknown as Record<string, unknown>
  },
  {
    name: 'tuff_miko_federated_skills',
    description:
      'List deduplicated SKILL.md entries discovered across Tuff, CLI agents, and MikoBot workspace/plugins with revision approval status (read-only).',
    inputSchema: MIKO_SKILLS_SCHEMA as unknown as Record<string, unknown>
  },
  {
    name: 'tuff_tuffer_im_pause',
    description:
      'Toggle global Tuffer IM dispatch pause/resume (`control.pause` / `control.resume`) without stopping local Tuff desktop sessions.',
    inputSchema: TUFFER_IM_PAUSE_SCHEMA as unknown as Record<string, unknown>
  }
]

export const TUFFER_MIKO_CATALOG_TOOLS: readonly UnifiedGatewayToolSpec[] = [
  {
    name: 'tuff_tuffer_status',
    label: 'Tuffer/Miko: bridge status',
    description: TUFFER_MIKO_MCP_TOOLS[0]!.description,
    risk: 'read',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: TUFFER_STATUS_SCHEMA
  },
  {
    name: 'tuff_tuffer_trace',
    label: 'Tuffer/Miko: cross-stack trace',
    description: TUFFER_MIKO_MCP_TOOLS[1]!.description,
    risk: 'read',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: TUFFER_TRACE_SCHEMA
  },
  {
    name: 'tuff_miko_memory_sync',
    label: 'Miko: sync Dream memory',
    description: TUFFER_MIKO_MCP_TOOLS[2]!.description,
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: MIKO_MEMORY_SYNC_SCHEMA
  },
  {
    name: 'tuff_miko_federated_skills',
    label: 'Miko: federated skills catalog',
    description: TUFFER_MIKO_MCP_TOOLS[3]!.description,
    risk: 'read',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: MIKO_SKILLS_SCHEMA
  },
  {
    name: 'tuff_tuffer_im_pause',
    label: 'Tuffer: pause/resume IM dispatch',
    description: TUFFER_MIKO_MCP_TOOLS[4]!.description,
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: TUFFER_IM_PAUSE_SCHEMA
  }
]

export interface TufferMikoToolRuntimeHandlers {
  getStatus: (args: {
    includeChannels?: boolean
  }) => Promise<Record<string, unknown>> | Record<string, unknown>
  getTrace: (args: {
    correlationId: string
  }) => Promise<Record<string, unknown> | null> | Record<string, unknown> | null
  syncMemory: (args: {
    scopeRef: string
    workspaceDir?: string
  }) => Promise<Record<string, unknown>>
  listFederatedSkills: (args: { onlyApproved?: boolean }) => Promise<Record<string, unknown>>
  setImPaused: (args: { paused: boolean; reason?: string }) => Promise<Record<string, unknown>>
}

function boundJsonOutput(payload: unknown): string {
  const sanitized = sanitizeOutboundText(JSON.stringify(payload, null, 2)).text
  const buf = Buffer.from(sanitized, 'utf8')
  if (buf.byteLength <= TUFFER_MIKO_MAX_ARTIFACT_READ_BYTES) return sanitized
  return `${buf.subarray(0, TUFFER_MIKO_MAX_ARTIFACT_READ_BYTES - 32).toString('utf8')}\n...[truncated]`
}

/**
 * Dispatcher for `TUFFER_MIKO_MCP_TOOLS`, ready to register via `@integrator`.
 */
export function createTufferMikoMcpDispatcher(handlers: TufferMikoToolRuntimeHandlers) {
  const toolNames = new Set(TUFFER_MIKO_MCP_TOOLS.map((t) => t.name))

  return {
    toolNames,
    hasTool(name: string): boolean {
      return toolNames.has(name)
    },
    async dispatch(name: string, args: Record<string, unknown>): Promise<McpCallOutcome> {
      try {
        if (name === 'tuff_tuffer_status') {
          const result = await handlers.getStatus({
            includeChannels: args.includeChannels !== false
          })
          return {
            output: boundJsonOutput({
              protocolVersions: TUFFER_MIKO_PROTOCOL_VERSIONS,
              ...result
            }),
            isError: false
          }
        }
        if (name === 'tuff_tuffer_trace') {
          if (typeof args.correlationId !== 'string' || !args.correlationId.trim()) {
            return { output: 'INVALID_ARGUMENT: correlationId is required', isError: true }
          }
          const trace = await handlers.getTrace({ correlationId: args.correlationId.trim() })
          if (!trace) {
            return { output: `Trace not found for ${args.correlationId}`, isError: true }
          }
          return { output: boundJsonOutput(trace), isError: false }
        }
        if (name === 'tuff_miko_memory_sync') {
          if (typeof args.scopeRef !== 'string' || !args.scopeRef.trim()) {
            return { output: 'INVALID_ARGUMENT: scopeRef is required', isError: true }
          }
          const report = await handlers.syncMemory({
            scopeRef: args.scopeRef.trim(),
            workspaceDir: typeof args.workspaceDir === 'string' ? args.workspaceDir : undefined
          })
          return { output: boundJsonOutput(report), isError: false }
        }
        if (name === 'tuff_miko_federated_skills') {
          const result = await handlers.listFederatedSkills({
            onlyApproved: args.onlyApproved !== false
          })
          return { output: boundJsonOutput(result), isError: false }
        }
        if (name === 'tuff_tuffer_im_pause') {
          if (typeof args.paused !== 'boolean') {
            return { output: 'INVALID_ARGUMENT: paused boolean is required', isError: true }
          }
          const res = await handlers.setImPaused({
            paused: args.paused,
            reason: typeof args.reason === 'string' ? args.reason : undefined
          })
          return { output: boundJsonOutput(res), isError: false }
        }
        return { output: `UNKNOWN_TOOL: ${name}`, isError: true }
      } catch (error) {
        const msg = sanitizeOutboundText(
          error instanceof Error ? error.message : String(error)
        ).text
        return { output: msg, isError: true }
      }
    }
  }
}
