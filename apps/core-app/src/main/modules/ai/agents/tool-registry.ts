/**
 * Tool Registry
 *
 * Manages agent tools that can be invoked during task execution.
 */

import type { AgentPermission, AgentTool, JsonSchema, ToolResult } from '@talex-touch/utils'
import type {
  AnyTuffTool,
  TuffTool,
  TuffToolInvocationResult
} from '@talex-touch/tuff-intelligence'
import { createToolKit } from '@talex-touch/tuff-intelligence'
import { z } from 'zod'
import { createLogger } from '../../../utils/logger'
import { redactProviderDetail } from '../provider-detail-redaction'
import {
  describeToolFailure,
  formatStableToolError,
  projectToolError,
  projectToolErrorCode,
  type StableToolErrorCode,
  type StableToolErrorProjection
} from '../tool-error-projection'
import { MCP_FAILURE_REASON_KEY, readMcpFailureReason } from '../intelligence-mcp-failure'
import { isApprovalRequiredControlError } from '../pi-agent-runtime-control-error'
import type { PiWorkspaceAuthority } from '../pi-agent-runtime-host'

const toolRegistryLog = createLogger('Intelligence').child('ToolRegistry')
const formatLogArgs = (args: unknown[]): string => args.map((arg) => String(arg)).join(' ')
const logInfo = (...args: unknown[]) => toolRegistryLog.info(formatLogArgs(args))
const logWarn = (...args: unknown[]) => toolRegistryLog.warn(formatLogArgs(args))
const logDebug = (...args: unknown[]) => toolRegistryLog.debug(formatLogArgs(args))

/**
 * Tool execution context
 */
export interface ToolExecutionContext {
  taskId: string
  agentId: string
  workingDirectory?: string
  signal?: AbortSignal
  errorProjection?: 'stable'
  /**
   * Main-only conversation/turn/project authority, passed explicitly by the Pi runtime host after
   * its gate and `assertAuthority()`. Never derived from task ids, agent ids or request metadata.
   * When present, `taskId` is the persisted run id and `workingDirectory` that run's cwd; file
   * mutations then run through the conversation file review lifecycle.
   */
  workspace?: PiWorkspaceAuthority
  /**
   * Optional incremental output hook for long-running tools (such as shell execution) so the host
   * can surface bounded live stdout/stderr updates while the call is still running.
   */
  onOutput?: (chunk: string) => void
}

/**
 * Tool executor function type
 */
export type ToolExecutorFn = (input: unknown, ctx: ToolExecutionContext) => Promise<unknown>

export interface ToolRegistryStats {
  total: number
  byCategory: Record<string, number>
}

export interface ToolExecutionResult extends ToolResult {
  errorCode?: StableToolErrorCode
  runtimeControl?: true
}

/**
 * Registered tool entry
 */
interface RegisteredTool {
  definition: AgentTool
  executor: ToolExecutorFn
  registeredAt: number
}

type JsonSchemaLike = JsonSchema & {
  properties?: Record<string, JsonSchemaLike>
  items?: JsonSchemaLike
}

/**
 * Tool Registry - manages tool registration and execution
 */
export class ToolRegistry {
  private tools: Map<string, RegisteredTool> = new Map()

  /**
   * Register a new tool
   */
  registerTool(definition: AgentTool, executor: ToolExecutorFn): void {
    if (this.tools.has(definition.id)) {
      logWarn('Replacing an already registered tool')
    }

    this.tools.set(definition.id, {
      definition,
      executor,
      registeredAt: Date.now()
    })

    logInfo('Registered agent tool')
  }

  registerTuffTool(tool: AnyTuffTool): void {
    const converted = tuffToolToAgentTool(tool)
    this.registerTool(converted.definition, converted.executor)
  }

  /**
   * Unregister a tool
   */
  unregisterTool(toolId: string): boolean {
    if (!this.tools.has(toolId)) {
      logWarn('Agent tool was not registered')
      return false
    }

    this.tools.delete(toolId)
    logInfo('Unregistered agent tool')
    return true
  }

  /**
   * Get tool definition by ID
   */
  getTool(toolId: string): AgentTool | null {
    const tool = this.tools.get(toolId)
    return tool?.definition || null
  }

  /**
   * Get all tool definitions
   */
  getAllTools(): AgentTool[] {
    return Array.from(this.tools.values()).map((t) => t.definition)
  }

  /**
   * Get tools by category
   */
  getToolsByCategory(category: string): AgentTool[] {
    return this.getAllTools().filter((t) => t.category === category)
  }

  /**
   * Get tools for a specific agent (by tool refs)
   */
  getToolsForAgent(toolIds: string[]): AgentTool[] {
    return toolIds.map((id) => this.getTool(id)).filter((t): t is AgentTool => t !== null)
  }

  /**
   * Check if a tool exists
   */
  hasTool(toolId: string): boolean {
    return this.tools.has(toolId)
  }

  /**
   * Execute a tool
   */
  async executeTool(
    toolId: string,
    input: unknown,
    context: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    const tool = this.tools.get(toolId)
    if (!tool) {
      logWarn(`Agent tool not found: tool=${redactProviderDetail(toolId)}`)
      return {
        success: false,
        error:
          context.errorProjection === 'stable'
            ? formatStableToolError(projectToolErrorCode('TOOL_NOT_FOUND'))
            : `Tool ${toolId} not found`,
        ...(context.errorProjection === 'stable' ? { errorCode: 'TOOL_NOT_FOUND' as const } : {})
      }
    }

    logDebug('Executing agent tool')
    const startTime = Date.now()

    try {
      // Validate input against schema if available
      const validationError = this.validateInput(input, tool.definition.inputSchema)
      if (validationError) {
        logWarn(
          `Agent tool input rejected: tool=${redactProviderDetail(toolId)} ${redactProviderDetail(validationError)}`
        )
        return {
          success: false,
          error:
            context.errorProjection === 'stable'
              ? formatStableToolError(projectToolErrorCode('TOOL_INPUT_INVALID'))
              : `Input validation failed: ${validationError}`,
          ...(context.errorProjection === 'stable'
            ? { errorCode: 'TOOL_INPUT_INVALID' as const }
            : {})
        }
      }

      // Execute the tool
      const output = await tool.executor(input, context)

      logDebug(`Agent tool completed in ${Date.now() - startTime}ms`)

      return {
        success: true,
        output
      }
    } catch (error) {
      if (isApprovalRequiredControlError(error)) {
        logWarn('Agent tool requires runtime control handling')
        return {
          success: false,
          error: error.message,
          runtimeControl: true
        }
      }

      const projection = projectRegistryError(error)
      const failureReason = readMcpFailureReason(error)
      logWarn(
        `Agent tool failed: ${formatStableToolError(projection)} tool=${redactProviderDetail(toolId)} | ${describeToolFailure(error)}`
      )

      return {
        success: false,
        error:
          context.errorProjection === 'stable'
            ? formatStableToolError(projection)
            : error instanceof Error
              ? error.message
              : String(error),
        ...(context.errorProjection === 'stable' ? { errorCode: projection.code } : {}),
        ...(failureReason ? { failureReason } : {})
      }
    }
  }

  /**
   * Validate input against JSON schema (basic validation)
   */
  private validateInput(input: unknown, schema: JsonSchema): string | null {
    return validateToolInputAgainstSchema(input, schema)
  }

  /**
   * Get tool definitions for LLM (OpenAI function format)
   */
  getToolsForLLM(toolIds?: string[]): unknown[] {
    const tools = toolIds ? this.getToolsForAgent(toolIds) : this.getAllTools()

    return tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.id,
        description: tool.description,
        parameters: tool.inputSchema
      }
    }))
  }

  /**
   * Get registry statistics
   */
  getStats(): ToolRegistryStats {
    const all = this.getAllTools()
    const byCategory: Record<string, number> = {}

    for (const tool of all) {
      const cat = tool.category || 'general'
      byCategory[cat] = (byCategory[cat] || 0) + 1
    }

    return {
      total: all.length,
      byCategory
    }
  }

  /**
   * Clear all tools
   */
  clear(): void {
    this.tools.clear()
    logInfo('Cleared all tools')
  }
}

// Singleton instance
export const toolRegistry = new ToolRegistry()

// ============================================================================
// Built-in Tool Helpers
// ============================================================================

/**
 * Validate tool input against a JSON schema (basic structural + required fields check).
 * Shared by ToolRegistry and UnifiedToolCatalog so native and bridged tools enforce one contract.
 */
export function validateToolInputAgainstSchema(
  input: unknown,
  schema: JsonSchema | undefined
): string | null {
  if (!schema) return null

  // Basic type validation
  const inputType = input === null ? 'null' : Array.isArray(input) ? 'array' : typeof input
  if (schema.type && schema.type !== inputType) {
    return `Expected ${schema.type}, got ${inputType}`
  }

  // Required fields validation for objects
  if (schema.type === 'object' && schema.required && typeof input === 'object' && input !== null) {
    const obj = input as Record<string, unknown>
    for (const field of schema.required) {
      if (!Object.hasOwn(obj, field)) {
        return `Missing required field: ${field}`
      }
    }
  }

  return null
}

/**
 * Create a simple tool definition
 */
export function createTool(
  id: string,
  name: string,
  description: string,
  inputSchema: JsonSchema,
  executor: ToolExecutorFn,
  options?: {
    category?: string
    permissions?: AgentPermission[]
  }
): { definition: AgentTool; executor: ToolExecutorFn } {
  return {
    definition: {
      id,
      name,
      description,
      inputSchema,
      category: options?.category,
      permissions: options?.permissions
    },
    executor
  }
}

export function agentToolToTuffTool(
  definition: AgentTool,
  executor: ToolExecutorFn
): TuffTool<unknown, unknown> {
  return {
    id: definition.id,
    name: definition.name,
    description: definition.description,
    source: 'builtin',
    riskLevel: 'low',
    inputSchema: jsonSchemaToZod(definition.inputSchema as JsonSchemaLike),
    metadata: {
      category: definition.category,
      permissions: definition.permissions
    },
    execute: async (input, context) => {
      return await executor(input, {
        taskId: String(context.metadata?.taskId || context.traceId || ''),
        agentId: String(context.metadata?.agentId || context.caller || ''),
        workingDirectory:
          typeof context.metadata?.workingDirectory === 'string'
            ? context.metadata.workingDirectory
            : undefined,
        signal:
          context.metadata?.signal instanceof AbortSignal ? context.metadata.signal : undefined
      })
    }
  }
}

export function tuffToolResultToAgentToolResult(result: TuffToolInvocationResult): ToolResult {
  if (result.ok) {
    return {
      success: true,
      output: result.output
    }
  }

  return {
    success: false,
    error: result.error?.message || `Tool ${result.toolId} failed`
  }
}

function projectRegistryError(error: unknown): StableToolErrorProjection {
  if (readMcpFailureReason(error)) {
    return projectToolError(error)
  }
  let declaredCode: unknown
  try {
    declaredCode =
      error && typeof error === 'object' ? (error as Record<string, unknown>).code : undefined
  } catch {
    declaredCode = undefined
  }
  const declaredProjection = projectToolErrorCode(declaredCode)
  if (
    declaredProjection.code !== 'TOOL_EXECUTION_FAILED' ||
    declaredCode === 'TOOL_EXECUTION_FAILED'
  ) {
    return declaredProjection
  }
  return projectToolError(error)
}

function tuffToolToAgentTool(tool: AnyTuffTool): {
  definition: AgentTool
  executor: ToolExecutorFn
} {
  const kit = createToolKit()
  kit.register(tool)

  return {
    definition: {
      id: tool.id,
      name: tool.name,
      description: tool.description,
      inputSchema: {
        type: 'object',
        properties: {}
      },
      category: typeof tool.metadata?.category === 'string' ? tool.metadata.category : undefined,
      permissions: Array.isArray(tool.metadata?.permissions)
        ? (tool.metadata.permissions as AgentPermission[])
        : undefined
    },
    executor: async (input, ctx) => {
      const result = await kit.invoke(tool.id, input, {
        caller: ctx.agentId,
        traceId: ctx.taskId,
        metadata: {
          taskId: ctx.taskId,
          agentId: ctx.agentId,
          workingDirectory: ctx.workingDirectory,
          signal: ctx.signal
        }
      })
      if (!result.ok) {
        const errorDetails = result.error as
          | {
              code?: string
              message?: string
              detail?: unknown
              details?: unknown
              mcpFailureReason?: unknown
            }
          | undefined
        const rawCode = errorDetails?.code
        const mcpFailureReason =
          readMcpFailureReason(errorDetails) ??
          readMcpFailureReason(errorDetails?.detail) ??
          readMcpFailureReason(errorDetails?.details) ??
          (rawCode === 'MCP_SERVER_UNAVAILABLE'
            ? 'server-unavailable'
            : rawCode === 'MCP_TOOL_FAILED'
              ? 'tool-failed'
              : undefined)
        const code =
          mcpFailureReason === 'server-unavailable'
            ? 'MCP_SERVER_UNAVAILABLE'
            : mcpFailureReason === 'tool-failed'
              ? 'MCP_TOOL_FAILED'
              : rawCode
        throw Object.assign(new Error(errorDetails?.message || `Tool ${tool.id} failed`), {
          code,
          ...(mcpFailureReason ? { [MCP_FAILURE_REASON_KEY]: mcpFailureReason } : {})
        })
      }
      return result.output
    }
  }
}

function jsonSchemaToZod(schema: JsonSchemaLike | undefined): z.ZodType {
  if (!schema) {
    return z.unknown()
  }

  if (schema.type === 'object') {
    const shape: Record<string, z.ZodType> = {}
    for (const [key, value] of Object.entries(schema.properties ?? {})) {
      const fieldSchema = jsonSchemaToZod(value)
      shape[key] =
        Array.isArray(schema.required) && schema.required.includes(key)
          ? fieldSchema
          : fieldSchema.optional()
    }
    return z.object(shape)
  }
  if (schema.type === 'array') {
    return z.array(jsonSchemaToZod(schema.items))
  }
  if (schema.type === 'string') {
    return z.string()
  }
  if (schema.type === 'number') {
    return z.number()
  }
  if (schema.type === 'boolean') {
    return z.boolean()
  }
  return z.unknown()
}
