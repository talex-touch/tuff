import type {
  AiAgentProfile,
  AiAutomationPolicy,
  AiOrchestratorEvent,
  AiOrchestratorExecuteRequest,
  AiOrchestratorRunRecord,
  AiSessionHistoryMessage
} from '@talex-touch/utils/types/ai-orchestrator'
import type {
  IntelligenceChatTool,
  IntelligenceMessage,
  IntelligenceMessageAttachment,
  IntelligenceMessageToolCall,
  IntelligenceReasoningEffort,
  IntelligenceReasoningEffortDecision
} from '@talex-touch/utils/types/intelligence'

import type { UtilityProcess } from 'electron'
import type {
  PiRuntimeChildPayload,
  PiRuntimeRunRecord,
  PiRuntimeModelRequest,
  PiRuntimeModelResponse,
  PiRuntimeParentMessage,
  PiRuntimeRunEvent,
  PiRuntimeRunResult,
  PiRuntimeStartPayload,
  PiRuntimeSteerItem,
  PiRuntimeToolRequest,
  PiRuntimeToolResponse
} from './pi-agent-runtime-protocol'
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { app, utilityProcess } from 'electron'
import { createLogger } from '../../utils/logger'
import { AgentPermission, type McpFailureReason } from '@talex-touch/utils'
import { readMcpFailureReason } from './intelligence-mcp-failure'
import { agentManager, toolRegistry } from './agents'
import { markSchedulerProfileAuthority } from './intelligence-invoke-purpose'
import * as intelligenceSdk from './intelligence-sdk'
import type {
  OrchestrationMcpDispatcher,
  OrchestrationToolExposureContext
} from '../mcp-host/orchestrator-mcp-tools'
import type { SessionTokenScope } from '../mcp-host/session-token-registry'
import {
  executeOrchestrationMcpTool,
  isOrchestrationMcpTool,
  selectOrchestrationMcpToolSpecs
} from '../mcp-host/orchestrator-mcp-tools'
import { toolGatewayModule } from '../tool-gateway'
import { ToolConfirmationUnavailableError } from '../tool-gateway/gateway-server'
import { isRememberable, type ToolRisk } from '../tool-gateway/tool-registry'
import { intelligenceMcpRegistry } from './intelligence-mcp-registry'
import {
  ANTIGRAVITY_CLI_PROVIDER_ID,
  CLAUDE_CLI_PROVIDER_ID,
  CLI_PROFILE_PROVIDER_MAP,
  CODEX_CLI_PROVIDER_ID,
  CURSOR_CLI_PROVIDER_ID,
  GEMINI_CLI_PROVIDER_ID,
  isPiCliProviderConfig,
  KIRO_CLI_PROVIDER_ID,
  OMP_CLI_PROVIDER_ID,
  OPENCODE_CLI_PROVIDER_ID,
  PI_CLI_PROVIDER_ID
} from './providers/pi-cli-runtime'
import {
  hashToolArgs,
  unifiedToolCatalog,
  type UnifiedToolCatalog,
  type UnifiedToolSurface
} from './unified-tool-catalog'
import { PI_RUNTIME_PROTOCOL_VERSION, PI_RUNTIME_SERVICE_NAME } from './pi-agent-runtime-protocol'
import {
  resolveProviderApiFamily,
  sanitizePiHistoryMessagesForTarget,
  type ProviderApiIdentity,
  type SanitizedPiContentBlock,
  type SanitizedThinkingBlock
} from './pi-history-sanitizer'
import { AiStreamFrameCoalescer } from './ai-stream-coalescer'
import { PiModelStreamBuffer } from './pi-model-stream-buffer'
import { measureToolOutput, turnWaterfall, type TurnStepUsage } from './turn-waterfall-trace'
import {
  createApprovalRequiredError,
  createInterruptedToolCallError,
  createRunCancelledError,
  createRunInterruptedError,
  createRunFailedError,
  createRunUsageLimitedError,
  isInterruptedToolCallMessage,
  isPiRuntimeControlError,
  parseApprovalRequirement
} from './pi-agent-runtime-control-error'
import {
  describeToolFailure,
  formatStableToolError,
  projectToolError,
  projectToolErrorCode,
  type StableToolErrorCode
} from './tool-error-projection'
/** Main-only execution context. It is never accepted from renderer metadata or sent to the worker. */
export interface PiWorkspaceAuthority {
  readonly conversationId: string
  readonly turnId: string
  readonly projectId: string | null
  /** Main-only canonical root for an orchestrated worktree/explicit cwd turn outside the project root. */
  readonly worktreeRoot?: string
  readonly providerId?: string
  readonly model?: string
  readonly reasoningEffort?: IntelligenceReasoningEffort
  readonly history: AiSessionHistoryMessage[]
  readonly modelAttachments?: IntelligenceMessageAttachment[]
  /** Monotonic `conversation_messages.seq` of the active turn's user/assistant rows for CLI watermarks. */
  readonly turnUserSeq?: number
  readonly turnAssistantSeq?: number
  /** Previous completed assistant turn metadata (used for switch/handoff labels & boundary tracking). */
  readonly previousTurnMeta?: {
    profileId?: string
    provider?: string
    model?: string
    api?: string
  }
  readonly assertAuthority: () => Promise<void>
  readonly onRunCreated?: (run: AiOrchestratorRunRecord) => Promise<void>
  readonly onRunActive?: (runId: string) => Promise<void> | void
  readonly onRunResult?: (run: AiOrchestratorRunRecord, failureDetail?: string) => Promise<void>
  readonly onEvent?: (event: PiRuntimeRunEvent) => Promise<void>
}
import { isUsageLimitError, usageLimitGate } from './usage-ledger/usage-limits'
import { projectRunFailureDetail } from './run-failure-detail'

export type PiRuntimeToolCallOutcome = {
  error?: string
  output?: unknown
  failureReason?: McpFailureReason
}

export interface PiOrchestrationToolContext {
  readonly scope: Readonly<SessionTokenScope>
  readonly dispatcher: OrchestrationMcpDispatcher
}

export interface PiExecuteRuntimeOptions {
  orchestration?: PiOrchestrationToolContext
}

interface ActiveRunContext {
  run: AiOrchestratorRunRecord
  request: AiOrchestratorExecuteRequest
  profile: AiAgentProfile
  allowedToolIds: Set<string>
  consumedApprovalFingerprints: Set<string>
  controller: AbortController
  toolCalls: Map<string, Promise<PiRuntimeToolCallOutcome>>
  resolve: (result: PiRuntimeRunResult) => void
  reject: (error: Error) => void
  timeout: NodeJS.Timeout
  workspace?: PiWorkspaceAuthority
  /** Main-only verified orchestration session scope & dispatcher; NEVER crosses worker IPC. */
  orchestration?: PiOrchestrationToolContext
  pendingEvents: Promise<void>
  /**
   * The user's usage limit refused one of this run's model requests. The worker is only told the
   * request failed (its protocol carries no codes); a run that then fails is failed as refused.
   */
  usageLimitRefused: boolean
  /**
   * Why the latest model request failed, redacted. The worker is only told the request failed (its
   * protocol carries no reasons), so the host keeps the reason for the run that fails next.
   */
  modelFailureDetail: string | undefined
  /**
   * The host already streamed this model request's text to the workspace, chunk by chunk. The
   * worker then replays the whole response as one `text_delta` through `run.event`; forwarding it
   * too would append the answer twice. Reset by each model request, consumed by the first replay.
   */
  textStreamedByHost: boolean
  /** Main-side attachments keyed by steer id; image bytes stay in Main and never cross worker IPC. */
  steerAttachments: Map<string, IntelligenceMessageAttachment[]>
  /** Host-tracked pending steers for incremental `appendSteer` without overwriting earlier unconsumed steers. */
  pendingSteers: PiRuntimeSteerItem[]
  /** Steer ids added via `appendSteer` (e.g. orchestration) that must survive workspace queue syncs. */
  appendedSteerIds: Set<string>
  /** Steer ids already consumed by the worker (`steer_consumed` event). */
  consumedSteerIds: Set<string>
}

export interface PiAgentRuntimeHostOptions {
  onEvent?: (event: PiRuntimeRunEvent) => void | Promise<void>
  /**
   * An agent message of the run ended: the run's log gains one record. Called in order with the
   * run's events, and a tool request waits for it, so the assistant turn that asked for a tool is
   * logged before that tool runs. Must not throw: a record that cannot be kept costs the run its
   * place to resume from, never the run.
   */
  onRecord?: (runId: string, record: PiRuntimeRunRecord) => void | Promise<void>
  loadToolCallResult?: (
    runId: string,
    toolCallId: string,
    toolId: string
  ) => Promise<PiRuntimeToolCallOutcome | undefined>
  persistToolCallResult?: (
    runId: string,
    toolCallId: string,
    result: PiRuntimeToolCallOutcome
  ) => Promise<void>
  beginToolCall?: (
    runId: string,
    toolCallId: string,
    toolId: string,
    input: unknown
  ) => Promise<'execute' | 'interrupted'>
  onApprovalConsumed?: (runId: string, fingerprint: string) => void | Promise<void>
  /**
   * Optional catalog override for bridged `tool-gateway` / `secret-vault` tools; defaults to
   * the shared `unifiedToolCatalog`.
   */
  toolCatalog?: UnifiedToolCatalog
  /**
   * Optional resolver for eligible default non-recursive (`default-pi`) HTTP / `cli-config`
   * provider IDs when no explicit `workspace.providerId` is provided.
   */
  resolveDefaultPiProviderIds?: (modelPreference: readonly string[]) => Promise<string[]> | string[]
}

const runtimeLog = createLogger('Intelligence').child('PiRuntimeHost')

const MODEL_REQUEST_FAILED = 'MODEL_REQUEST_FAILED: Model request failed.'
const DEFAULT_PI_PROFILE_ID = 'default-pi'
export const MODEL_PROVIDER_UNCONFIGURED_CODE = 'MODEL_PROVIDER_UNCONFIGURED' as const

const ACP_ONLY_CLI_PROVIDER_IDS = new Set<string>([
  ANTIGRAVITY_CLI_PROVIDER_ID,
  OPENCODE_CLI_PROVIDER_ID,
  GEMINI_CLI_PROVIDER_ID,
  KIRO_CLI_PROVIDER_ID,
  CURSOR_CLI_PROVIDER_ID
])

const CONFIG_REUSE_CLI_BY_PROVIDER_ID: Readonly<Record<string, 'codex' | 'claude' | 'omp'>> = {
  [CODEX_CLI_PROVIDER_ID]: 'codex',
  [CLAUDE_CLI_PROVIDER_ID]: 'claude',
  [OMP_CLI_PROVIDER_ID]: 'omp'
}

const MAX_REMEMBERED_SESSION_BUCKETS = 256
const MAX_REMEMBERED_KEYS_PER_SESSION = 512

function createModelProviderUnconfiguredError(): Error & { code: string } {
  return Object.assign(
    new Error(
      `${MODEL_PROVIDER_UNCONFIGURED_CODE}: No default HTTP or CLI-config model provider is configured for Tuff Pi. Configure an AI provider in Settings or select a model explicitly.`
    ),
    { code: MODEL_PROVIDER_UNCONFIGURED_CODE }
  )
}

function hasUsableDefaultPiCredential(config: {
  type?: string
  apiKey?: string
  metadata?: Record<string, unknown>
}): boolean {
  if (config.type === 'local') return true
  const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
  return Boolean(apiKey) && apiKey !== 'guest' && config.metadata?.tokenMode !== 'guest'
}

async function resolveDefaultPiConfiguredProviderIds(
  modelPreference: readonly string[]
): Promise<string[]> {
  try {
    const sdk = (await import('./intelligence-sdk')) as {
      tuffIntelligence?: { getBoundProviderIds?: (capabilityId: string) => string[] }
      getIntelligenceProviderManager?: () => {
        getEnabled: () => Array<{
          getConfig: () => {
            id: string
            type?: string
            enabled?: boolean
            priority?: number
            apiKey?: string
            defaultModel?: string
            capabilities?: string[]
            metadata?: Record<string, unknown>
          }
          chatStream?: unknown
        }>
      }
    }
    if (typeof sdk.getIntelligenceProviderManager !== 'function') return []
    const manager = sdk.getIntelligenceProviderManager()
    const enabledProviders = manager.getEnabled()
    const requestedModel = modelPreference.find((model) => model && model !== PI_CLI_PROVIDER_ID)
    let resolveCliConfigEndpointFn:
      | ((cli: 'codex' | 'claude' | 'omp', model: string | undefined) => unknown)
      | undefined

    const eligibleById = new Map<string, { id: string; priority: number }>()
    for (const provider of enabledProviders) {
      const config = provider.getConfig()
      if (!config?.id) continue
      // Never implicitly fall back to pi-cli from default-pi (avoids recursive pi --print spawn).
      if (
        config.id === PI_CLI_PROVIDER_ID ||
        isPiCliProviderConfig(config as Parameters<typeof isPiCliProviderConfig>[0])
      ) {
        continue
      }
      // ACP-only third-party CLI providers have no HTTP cli-config reuse endpoint under default-pi.
      const providerOrigin =
        typeof config.metadata?.origin === 'string' ? config.metadata.origin : undefined
      if (
        ACP_ONLY_CLI_PROVIDER_IDS.has(config.id) ||
        (providerOrigin && ACP_ONLY_CLI_PROVIDER_IDS.has(providerOrigin))
      ) {
        continue
      }
      if (typeof provider.chatStream !== 'function') continue
      if (
        Array.isArray(config.capabilities) &&
        config.capabilities.length > 0 &&
        !config.capabilities.includes('text.chat')
      ) {
        continue
      }

      const configReuseCli =
        CONFIG_REUSE_CLI_BY_PROVIDER_ID[config.id] ??
        (providerOrigin ? CONFIG_REUSE_CLI_BY_PROVIDER_ID[providerOrigin] : undefined)
      if (configReuseCli) {
        if (!resolveCliConfigEndpointFn) {
          const cliConfigModule = await import('./providers/cli-config-provider')
          resolveCliConfigEndpointFn = cliConfigModule.resolveCliConfigEndpoint
        }
        const endpoint = resolveCliConfigEndpointFn(
          configReuseCli,
          requestedModel || config.defaultModel
        )
        if (!endpoint) continue
      } else if (!hasUsableDefaultPiCredential(config)) {
        continue
      }

      eligibleById.set(config.id, {
        id: config.id,
        priority: typeof config.priority === 'number' ? config.priority : 999
      })
    }

    if (eligibleById.size === 0) return []

    const ordered: string[] = []
    const seen = new Set<string>()
    const boundIds =
      typeof sdk.tuffIntelligence?.getBoundProviderIds === 'function'
        ? sdk.tuffIntelligence.getBoundProviderIds('text.chat')
        : []
    for (const providerId of boundIds) {
      if (eligibleById.has(providerId) && !seen.has(providerId)) {
        seen.add(providerId)
        ordered.push(providerId)
      }
    }
    const remaining = Array.from(eligibleById.values())
      .filter((entry) => !seen.has(entry.id))
      .sort((left, right) => left.priority - right.priority || left.id.localeCompare(right.id))
    for (const entry of remaining) {
      ordered.push(entry.id)
    }
    return ordered
  } catch {
    return []
  }
}

function resolveNativeToolRisk(toolId: string, requiredPermissions: ReadonlySet<string>): ToolRisk {
  if (
    requiredPermissions.has(AgentPermission.SYSTEM_EXEC) ||
    toolId === 'system.exec' ||
    toolId === 'bash' ||
    toolId === 'browser.open' ||
    toolId === 'mcp.call'
  ) {
    return 'execute'
  }
  if (
    requiredPermissions.has(AgentPermission.FILE_DELETE) ||
    requiredPermissions.has(AgentPermission.FILE_WRITE) ||
    requiredPermissions.has(AgentPermission.CLIPBOARD_WRITE)
  ) {
    return 'write'
  }
  if (
    requiredPermissions.has(AgentPermission.FILE_READ) ||
    requiredPermissions.has(AgentPermission.CLIPBOARD_READ) ||
    toolId === 'mcp.listTools' ||
    toolId === 'browser.search' ||
    toolId === 'browser.extract'
  ) {
    return 'read'
  }
  return 'execute'
}

function summarizeNativeToolCall(
  toolId: string,
  toolName: string | undefined,
  rawInput: unknown
): string {
  const input =
    rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
      ? (rawInput as Record<string, unknown>)
      : {}
  const str = (key: string): string => {
    const val = input[key]
    return typeof val === 'string' ? val.trim() : ''
  }
  if (toolId === 'system.exec' || toolId === 'bash') {
    const cmd = str('command').replace(/\s+/g, ' ').slice(0, 120)
    return cmd ? `Run shell command: ${cmd}` : 'Run shell command'
  }
  if (toolId === 'file.copy' || toolId === 'file.move') {
    const src = str('source')
    const dest = str('destination')
    if (src || dest) return `${toolName || toolId}: ${src} -> ${dest}`
  }
  if (toolId.startsWith('file.')) {
    const target = str('path')
    if (target) return `${toolName || toolId}: ${target}`
  }
  if (toolId === 'browser.open' || toolId === 'browser.extract') {
    const url = str('url')
    if (url) return `${toolName || toolId}: ${url}`
  }
  if (toolId === 'browser.search') {
    const query = str('query')
    if (query) return `Search web for "${query.slice(0, 100)}"`
  }
  if (toolId === 'mcp.call') {
    const profileId = str('profileId')
    const mcpTool = str('toolName')
    if (profileId || mcpTool) return `Call MCP tool ${profileId} / ${mcpTool}`
  }
  if (toolId === 'mcp.listTools') {
    const profileId = str('profileId')
    if (profileId) return `List MCP tools on ${profileId}`
  }
  return toolName && toolName !== toolId ? `${toolName} (${toolId})` : toolId
}

function stableToolFailure(
  code: StableToolErrorCode,
  failureReason?: McpFailureReason
): PiRuntimeToolCallOutcome {
  return {
    error: formatStableToolError(projectToolErrorCode(code)),
    ...(failureReason ? { failureReason } : {})
  }
}

function mcpFailureReasonFromErrorCode(
  code: StableToolErrorCode | undefined
): McpFailureReason | undefined {
  if (code === 'MCP_SERVER_UNAVAILABLE') return 'server-unavailable'
  if (code === 'MCP_TOOL_FAILED') return 'tool-failed'
  return undefined
}

function resolveMcpStableErrorCode(
  failureReason: McpFailureReason | undefined,
  fallbackCode?: StableToolErrorCode
): StableToolErrorCode {
  if (failureReason === 'server-unavailable') return 'MCP_SERVER_UNAVAILABLE'
  if (failureReason === 'tool-failed') return 'MCP_TOOL_FAILED'
  return fallbackCode ?? 'TOOL_EXECUTION_FAILED'
}

function projectRuntimeToolFailure(error: unknown): string {
  return formatStableToolError(projectToolError(error))
}

const MAX_TOOL_OUTPUT_CONTAINER_ENTRIES = 100
const MAX_TOOL_OUTPUT_DEPTH = 8
const MAX_TOOL_OUTPUT_NODES = 512
const MAX_TOOL_OUTPUT_STRING_CHARS = 16_000
const MAX_SERIALIZED_TOOL_OUTPUT_CHARS = 64 * 1024
const REDACTED_TOOL_OUTPUT_ACCESSOR = Symbol('redacted-tool-output-accessor')

interface ToolOutputSanitizationState {
  inspectedNodes: number
}

/**
 * How long the forked worker gets to post `runtime.ready`.
 *
 * Generous next to what readiness actually costs (module load and a single message) and far
 * below the run timeout, which defaults to ten minutes -- the point is that a stuck worker
 * surfaces as an error in seconds rather than as a request that never returns.
 */
const READY_TIMEOUT_MS = 30_000

function canonicalToolInput(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(canonicalToolInput)
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== 'toolCallId')
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, canonicalToolInput(nested)])
  )
}

function approvalFingerprint(request: PiRuntimeToolRequest): string {
  return createHash('sha256')
    .update(`${request.toolId}:${JSON.stringify(canonicalToolInput(request.input))}`)
    .digest('hex')
}

/** A worker `message_update` that carries assistant text, as opposed to reasoning or tool deltas. */
function isTextDeltaEvent(event: PiRuntimeRunEvent): boolean {
  if (event.type !== 'message_update') return false
  const update = event.payload?.assistantMessageEvent
  return (
    typeof update === 'object' &&
    update !== null &&
    'type' in update &&
    update.type === 'text_delta'
  )
}

function readBoundedToolOutputEntries(
  value: object
): Array<[key: string, value: unknown]> | undefined {
  try {
    return Object.keys(value)
      .slice(0, MAX_TOOL_OUTPUT_CONTAINER_ENTRIES)
      .map((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)
        return [
          key,
          descriptor && 'value' in descriptor ? descriptor.value : REDACTED_TOOL_OUTPUT_ACCESSOR
        ]
      })
  } catch {
    return undefined
  }
}

function readBoundedToolOutputArray(value: unknown[]): unknown[] | undefined {
  try {
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length')
    if (
      !lengthDescriptor ||
      !('value' in lengthDescriptor) ||
      typeof lengthDescriptor.value !== 'number' ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0
    ) {
      return undefined
    }

    const length = Math.min(lengthDescriptor.value, MAX_TOOL_OUTPUT_CONTAINER_ENTRIES)
    return Array.from({ length }, (_, index) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
      if (!descriptor) return undefined
      return 'value' in descriptor ? descriptor.value : REDACTED_TOOL_OUTPUT_ACCESSOR
    })
  } catch {
    return undefined
  }
}

function isPlainToolOutputRecord(value: object): boolean {
  try {
    const prototype = Object.getPrototypeOf(value)
    return prototype === null || prototype === Object.prototype
  } catch {
    return false
  }
}

function sanitizeToolOutputValue(
  value: unknown,
  depth: number,
  state: ToolOutputSanitizationState
): unknown {
  state.inspectedNodes += 1
  if (state.inspectedNodes > MAX_TOOL_OUTPUT_NODES || depth > MAX_TOOL_OUTPUT_DEPTH) {
    return '[truncated]'
  }
  if (typeof value === 'string') {
    return value.slice(0, MAX_TOOL_OUTPUT_STRING_CHARS)
  }
  if (typeof value === 'function' || typeof value === 'symbol') return undefined
  if (typeof value === 'bigint') return value.toString()
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) {
    const items = readBoundedToolOutputArray(value)
    if (!items) return '[unreadable]'
    return items.map((item) =>
      item === REDACTED_TOOL_OUTPUT_ACCESSOR
        ? '[unreadable]'
        : sanitizeToolOutputValue(item, depth + 1, state)
    )
  }
  if (value instanceof String || value instanceof Number || value instanceof Boolean) {
    return value.valueOf()
  }
  if (!isPlainToolOutputRecord(value)) {
    if (value instanceof Error) {
      return value.message || String(value)
    }
    return String(value)
  }
  const entries = readBoundedToolOutputEntries(value)
  if (!entries) return '[unreadable]'
  return Object.fromEntries(
    entries.map(([key, nested]) => {
      const safeKey = key.slice(0, 256)
      return [
        safeKey,
        nested === REDACTED_TOOL_OUTPUT_ACCESSOR
          ? '[unreadable]'
          : sanitizeToolOutputValue(nested, depth + 1, state)
      ]
    })
  )
}

export function sanitizeToolOutputForRuntime(value: unknown, depth = 0): unknown {
  return sanitizeToolOutputValue(value, depth, { inspectedNodes: 0 })
}

function serializeToolOutput(value: unknown): unknown {
  const sanitized = sanitizeToolOutputForRuntime(value)
  try {
    const serialized = JSON.stringify(sanitized)
    if (serialized === undefined) return null
    if (serialized.length <= MAX_SERIALIZED_TOOL_OUTPUT_CHARS) return sanitized
    return `${serialized.slice(0, MAX_SERIALIZED_TOOL_OUTPUT_CHARS)}…[truncated]`
  } catch {
    return '[unserializable tool output]'
  }
}

function resolveWorkerPath(): string {
  const candidates = new Set<string>([
    path.join(__dirname, 'pi-agent-runtime-worker.js'),
    path.resolve(process.cwd(), 'out', 'main', 'pi-agent-runtime-worker.js')
  ])
  if (process.resourcesPath) {
    candidates.add(
      path.join(
        process.resourcesPath,
        'app.asar.unpacked',
        'out',
        'main',
        'pi-agent-runtime-worker.js'
      )
    )
    candidates.add(
      path.join(process.resourcesPath, 'app.asar', 'out', 'main', 'pi-agent-runtime-worker.js')
    )
    candidates.add(path.join(process.resourcesPath, 'out', 'main', 'pi-agent-runtime-worker.js'))
  }
  const workerPath = Array.from(candidates).find((candidate) => existsSync(candidate))
  if (!workerPath) {
    throw new Error(`Pi runtime worker not found: ${Array.from(candidates).join(', ')}`)
  }
  return workerPath
}

function createRestrictedEnvironment(): NodeJS.ProcessEnv {
  const allowedKeys = [
    'HOME',
    'USERPROFILE',
    'PATH',
    'PATHEXT',
    'TMPDIR',
    'TMP',
    'TEMP',
    'LANG',
    'LC_ALL',
    'NODE_ENV'
  ]
  const env: NodeJS.ProcessEnv = {}
  for (const key of allowedKeys) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}

/**
 * Visible text of a sanitized message's content. Opaque thinking blocks (retained only within the
 * same `(provider, api)` family) travel separately in `metadata.piThinkingBlocks`, and tool calls
 * travel as `toolCalls`.
 */
function textFromSanitizedBlocks(blocks: readonly SanitizedPiContentBlock[]): string {
  return blocks
    .flatMap((block) => (block.type === 'text' && block.text !== '' ? [block.text] : []))
    .join('\n')
}

/** Tool calls from sanitized assistant blocks (cross-vendor signatures already stripped). */
function toolCallsFromSanitizedBlocks(blocks: readonly SanitizedPiContentBlock[]): {
  toolCalls: IntelligenceMessageToolCall[]
  thoughtSignatures: Record<string, string>
} {
  const toolCalls: IntelligenceMessageToolCall[] = []
  const thoughtSignatures: Record<string, string> = {}
  for (const block of blocks) {
    if (block.type !== 'toolCall') continue
    toolCalls.push({
      id: block.id,
      name: block.name,
      arguments: { ...block.arguments }
    })
    if (block.thoughtSignature) {
      thoughtSignatures[block.id] = block.thoughtSignature
    }
  }
  return { toolCalls, thoughtSignatures }
}

function thinkingBlocksFromSanitizedBlocks(
  blocks: readonly SanitizedPiContentBlock[]
): SanitizedThinkingBlock[] {
  return blocks.filter((block): block is SanitizedThinkingBlock => block.type === 'thinking')
}

/** The tools the worker offered, as the chat tools a provider takes (a JSON Schema each). */
function toChatTools(tools: PiRuntimeModelRequest['tools']): IntelligenceChatTool[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters:
      tool.parameters !== null && typeof tool.parameters === 'object'
        ? Object.fromEntries(Object.entries(tool.parameters))
        : { type: 'object' }
  }))
}

function resolveTargetProviderApiFamily(
  providerId: string | undefined,
  model: string | undefined
): ProviderApiIdentity {
  let providerType: string | undefined
  let transport: string | undefined
  let fallbackModel = model
  if (providerId) {
    try {
      const sdk = intelligenceSdk as {
        getIntelligenceProviderManager?: () => {
          get?: (id: string) =>
            | {
                getConfig: () => {
                  type?: string
                  defaultModel?: string
                  metadata?: Record<string, unknown>
                }
              }
            | undefined
        }
      }
      const config = sdk.getIntelligenceProviderManager?.()?.get?.(providerId)?.getConfig()
      if (config) {
        providerType = config.type
        if (!fallbackModel && typeof config.defaultModel === 'string') {
          fallbackModel = config.defaultModel
        }
        if (typeof config.metadata?.transport === 'string') {
          transport = config.metadata.transport
        }
      }
    } catch {
      // Fall back to static provider/model family mapping.
    }
  }
  return resolveProviderApiFamily({
    providerId,
    providerType,
    model: fallbackModel,
    transport
  })
}

/**
 * Resolves the replay target `(provider, api)` family for history sanitization before calling
 * `tuffIntelligence.stream`.
 *
 * - When `preferredProviderId` is pinned, the SDK routes exclusively to that provider, so its
 *   family is unambiguous.
 * - When only `allowedProviderIds` is provided (e.g. `default-pi`), the SDK may select any
 *   eligible provider by priority, model match, or fallback. Only preserve same-family thinking
 *   metadata when EVERY allowed provider resolves to the exact same known `(provider, api)`
 *   family; otherwise fail closed to `{ provider: 'unknown', api: 'unknown' }` so cross-family
 *   sanitization preserves plain thinking text and never silently drops it.
 */
export function resolveReplayTargetProviderApiFamily(params: {
  preferredProviderId?: string
  allowedProviderIds?: readonly string[]
  model?: string
}): ProviderApiIdentity {
  const preferred = params.preferredProviderId?.trim()
  if (preferred) {
    return resolveTargetProviderApiFamily(preferred, params.model)
  }
  const uniqueAllowed = Array.from(
    new Set((params.allowedProviderIds ?? []).map((id) => id.trim()).filter((id) => id.length > 0))
  )
  if (uniqueAllowed.length === 0) {
    return { provider: 'unknown', api: 'unknown' }
  }
  const families = uniqueAllowed.map((providerId) =>
    resolveTargetProviderApiFamily(providerId, params.model)
  )
  const first = families[0]!
  if (first.provider === 'unknown' || first.api === 'unknown') {
    return { provider: 'unknown', api: 'unknown' }
  }
  for (let i = 1; i < families.length; i += 1) {
    const candidate = families[i]!
    if (candidate.provider !== first.provider || candidate.api !== first.api) {
      return { provider: 'unknown', api: 'unknown' }
    }
  }
  return first
}

/**
 * The conversation as structured messages: an assistant turn keeps the calls it made, and a tool
 * result keeps the id of the call it answers. Cross-provider thinking/signature blocks are
 * sanitized against `targetFamily` so opaque vendor signatures (`thinkingSignature`,
 * `encrypted_content`, `thoughtSignature`, `redacted_thinking`) never cross provider/API families.
 */
export function normalizeModelMessages(
  request: PiRuntimeModelRequest,
  modelAttachments?: IntelligenceMessageAttachment[],
  steerAttachments?: ReadonlyMap<string, IntelligenceMessageAttachment[]>,
  targetFamily: ProviderApiIdentity = { provider: 'unknown', api: 'unknown' }
): IntelligenceMessage[] {
  const messages: IntelligenceMessage[] = []
  if (request.systemPrompt.trim()) {
    messages.push({ role: 'system', content: request.systemPrompt.trim() })
  }

  const sanitized = sanitizePiHistoryMessagesForTarget(request.messages, targetFamily)

  // Bind the turn's own attachments to the last non-steer user prompt so mid-turn steer messages
  // never hijack the initial turn's images. Steer messages carry their own attachments by steerId.
  const lastPromptUser = sanitized.messages.findLastIndex(
    (entry) => entry.role === 'user' && !entry.steerId
  )
  for (const [index, entry] of sanitized.messages.entries()) {
    if (entry.role === 'system' || entry.role === 'user') {
      const attachments = entry.steerId
        ? steerAttachments?.get(entry.steerId)
        : index === lastPromptUser
          ? modelAttachments
          : undefined
      messages.push({
        role: entry.role,
        content: textFromSanitizedBlocks(entry.content),
        ...(attachments?.length ? { attachments } : {})
      })
    } else if (entry.role === 'assistant') {
      const { toolCalls, thoughtSignatures } = toolCallsFromSanitizedBlocks(entry.content)
      const thinkingBlocks = thinkingBlocksFromSanitizedBlocks(entry.content)
      const contentText = textFromSanitizedBlocks(entry.content)
      const hasToolSigs = Object.keys(thoughtSignatures).length > 0
      const metadata: Record<string, unknown> | undefined =
        thinkingBlocks.length > 0 || hasToolSigs
          ? {
              ...(thinkingBlocks.length > 0 ? { piThinkingBlocks: thinkingBlocks } : {}),
              ...(hasToolSigs ? { piToolCallSignatures: thoughtSignatures } : {})
            }
          : undefined
      if (!contentText && toolCalls.length === 0 && !metadata) continue
      messages.push({
        role: 'assistant',
        content: contentText,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(metadata ? { metadata } : {})
      })
    } else if (entry.role === 'toolResult') {
      messages.push({
        role: 'tool',
        content: textFromSanitizedBlocks(entry.content),
        ...(entry.toolCallId ? { toolCallId: entry.toolCallId } : {})
      })
    }
  }
  return messages
}

function canonicalPolicyPath(input: string): string {
  let cursor = path.resolve(input)
  const suffix: string[] = []
  while (!existsSync(cursor)) {
    const parent = path.dirname(cursor)
    if (parent === cursor) break
    suffix.unshift(path.basename(cursor))
    cursor = parent
  }
  const canonicalRoot = existsSync(cursor) ? realpathSync.native(cursor) : cursor
  return path.resolve(canonicalRoot, ...suffix)
}

function assertAutomationToolPolicy(policy: AiAutomationPolicy, input: unknown, cwd: string): void {
  const allowedPaths = policy.allowedPaths.map((root) => canonicalPolicyPath(root))
  const allowedTargets = policy.allowedNetworkTargets.map((target) => {
    try {
      return new URL(target.includes('://') ? target : `https://${target}`).hostname.toLowerCase()
    } catch {
      return target.toLowerCase()
    }
  })
  const stack: Array<{ key: string; value: unknown }> = [{ key: '', value: input }]
  const visited = new WeakSet<object>()
  while (stack.length > 0) {
    const current = stack.pop()!
    if (typeof current.value === 'string') {
      if (/(?:path|file|folder|directory|cwd|root|source|destination)$/i.test(current.key)) {
        const candidate = canonicalPolicyPath(path.resolve(cwd, current.value))
        const allowed = allowedPaths.some((root) => {
          const relative = path.relative(root, candidate)
          return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
        })
        if (!allowed) throw new Error(`Path ${candidate} is outside the automation policy`)
      }
      if (/(?:url|uri|endpoint|host|domain)$/i.test(current.key)) {
        let hostname = current.value.toLowerCase()
        try {
          hostname = new URL(
            current.value.includes('://') ? current.value : `https://${current.value}`
          ).hostname.toLowerCase()
        } catch {
          // The raw host value is checked below.
        }
        const allowed = allowedTargets.some(
          (target) => hostname === target || hostname.endsWith(`.${target}`)
        )
        if (!allowed) throw new Error(`Network target ${hostname} is outside the automation policy`)
      }
      continue
    }
    if (!current.value || typeof current.value !== 'object' || visited.has(current.value)) continue
    visited.add(current.value)
    if (Array.isArray(current.value)) {
      for (const value of current.value) stack.push({ key: current.key, value })
      continue
    }
    for (const [key, value] of Object.entries(current.value)) stack.push({ key, value })
  }
}

export class PiAgentRuntimeHost {
  private child: UtilityProcess | null = null
  private readyPromise: Promise<void> | null = null
  private readyResolve: (() => void) | null = null
  private readyReject: ((error: Error) => void) | null = null
  private readyTimeout: ReturnType<typeof setTimeout> | null = null
  private readonly activeRuns = new Map<string, ActiveRunContext>()
  private readonly onEvent?: PiAgentRuntimeHostOptions['onEvent']
  private readonly onRecord?: PiAgentRuntimeHostOptions['onRecord']
  private readonly loadToolCallResult?: PiAgentRuntimeHostOptions['loadToolCallResult']
  private readonly persistToolCallResult?: PiAgentRuntimeHostOptions['persistToolCallResult']
  private readonly beginToolCall?: PiAgentRuntimeHostOptions['beginToolCall']
  private readonly onApprovalConsumed?: PiAgentRuntimeHostOptions['onApprovalConsumed']
  private readonly toolCatalog: UnifiedToolCatalog
  private readonly resolveDefaultPiProviderIds: (
    modelPreference: readonly string[]
  ) => Promise<string[]> | string[]
  private readonly rememberedApprovalsBySession = new Map<string, Set<string>>()
  private shuttingDown = false
  private ready = false
  private restartAttempts = 0
  private restartTimer: NodeJS.Timeout | null = null

  constructor(options: PiAgentRuntimeHostOptions = {}) {
    this.onEvent = options.onEvent
    this.onRecord = options.onRecord
    this.loadToolCallResult = options.loadToolCallResult
    this.persistToolCallResult = options.persistToolCallResult
    this.beginToolCall = options.beginToolCall
    this.onApprovalConsumed = options.onApprovalConsumed
    this.toolCatalog = options.toolCatalog ?? unifiedToolCatalog
    this.resolveDefaultPiProviderIds =
      options.resolveDefaultPiProviderIds ?? resolveDefaultPiConfiguredProviderIds
  }

  resetSessionApprovals(sessionId?: string): void {
    if (sessionId) {
      this.rememberedApprovalsBySession.delete(sessionId)
    } else {
      this.rememberedApprovalsBySession.clear()
    }
    this.toolCatalog.resetSessionApprovals(sessionId)
  }

  private isSessionApprovalRemembered(sessionId: string, rememberKey: string): boolean {
    return this.rememberedApprovalsBySession.get(sessionId)?.has(rememberKey) === true
  }

  private rememberSessionApproval(sessionId: string, rememberKey: string): void {
    let bucket = this.rememberedApprovalsBySession.get(sessionId)
    if (bucket) {
      this.rememberedApprovalsBySession.delete(sessionId)
      this.rememberedApprovalsBySession.set(sessionId, bucket)
    } else {
      bucket = new Set<string>()
      this.rememberedApprovalsBySession.set(sessionId, bucket)
      while (this.rememberedApprovalsBySession.size > MAX_REMEMBERED_SESSION_BUCKETS) {
        const oldest = this.rememberedApprovalsBySession.keys().next().value
        if (oldest === undefined || oldest === sessionId) break
        this.rememberedApprovalsBySession.delete(oldest)
      }
    }
    if (bucket.has(rememberKey)) bucket.delete(rememberKey)
    bucket.add(rememberKey)
    while (bucket.size > MAX_REMEMBERED_KEYS_PER_SESSION) {
      const oldestKey = bucket.values().next().value
      if (oldestKey === undefined) break
      bucket.delete(oldestKey)
    }
  }

  isReady(): boolean {
    return this.ready
  }

  isRunActive(runId: string): boolean {
    return this.activeRuns.has(runId)
  }

  private clearReadyTimeout(): void {
    if (!this.readyTimeout) return
    clearTimeout(this.readyTimeout)
    this.readyTimeout = null
  }

  async start(): Promise<void> {
    if (this.child && this.readyPromise) return this.readyPromise
    if (!app.isReady()) throw new Error('Pi runtime can only start after Electron app ready')

    const workerPath = resolveWorkerPath()
    this.shuttingDown = false
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject
    })
    // A worker that spawns but never posts runtime.ready leaves this promise pending forever:
    // the process is alive so no 'exit' fires, and execute() awaits start() before arming its
    // own run timeout, so every call hangs with nothing to rescue it (#766). Bounded here, and
    // the child is killed so the exit path can run its normal cleanup.
    this.readyTimeout = setTimeout(() => {
      this.readyTimeout = null
      const error = new Error(`Pi runtime was not ready within ${READY_TIMEOUT_MS}ms`)
      runtimeLog.error('Pi runtime readiness timed out')
      this.readyReject?.(error)
      this.readyResolve = null
      this.readyReject = null
      this.child?.kill()
    }, READY_TIMEOUT_MS)
    const child = utilityProcess.fork(workerPath, [], {
      cwd: app.getPath('userData'),
      env: createRestrictedEnvironment(),
      stdio: 'pipe',
      serviceName: PI_RUNTIME_SERVICE_NAME
    })
    this.child = child
    child.on('message', (message) => {
      void this.handleMessage(message as PiRuntimeParentMessage).catch(() => {
        runtimeLog.error('Failed to handle Pi runtime message')
        child.kill()
      })
    })
    child.on('spawn', () => {
      runtimeLog.info('Pi runtime utility process spawned', { meta: { pid: child.pid } })
    })
    child.on('exit', (code) => {
      this.handleExit(code)
    })
    child.on('error', () => {
      runtimeLog.error('Pi runtime utility process fatal error')
    })
    child.stdout?.on('data', () => {
      runtimeLog.debug('Pi runtime utility process emitted stdout')
    })
    child.stderr?.on('data', () => {
      runtimeLog.warn('Pi runtime utility process emitted stderr')
    })
    return this.readyPromise
  }

  async execute(
    payload: PiRuntimeStartPayload,
    workspace?: PiWorkspaceAuthority,
    options?: PiExecuteRuntimeOptions
  ): Promise<PiRuntimeRunResult> {
    const readyStartedAt = turnWaterfall.now()
    const warmWorker = this.ready && Boolean(this.child)
    await this.start()
    if (!this.child) throw new Error('Pi runtime is unavailable')
    if (this.activeRuns.has(payload.run.id)) {
      throw new Error(`Run ${payload.run.id} is already active`)
    }
    if (workspace?.turnId) {
      turnWaterfall.bindRun(workspace.turnId, payload.run.id)
      turnWaterfall.markRuntimeReady(payload.run.id, {
        runtimeReadyMs: turnWaterfall.now() - readyStartedAt,
        warmPoolHit: warmWorker
      })
    }

    const timeoutMs = Math.max(
      1_000,
      payload.request.timeoutMs || payload.profile.timeoutMs || 10 * 60 * 1000
    )
    return await new Promise<PiRuntimeRunResult>((resolve, reject) => {
      const controller = new AbortController()
      const timeout = setTimeout(() => {
        if (!this.activeRuns.has(payload.run.id)) return
        this.cancel(payload.run.id)
        this.settleRun(payload.run.id, new Error(`Pi runtime timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.activeRuns.set(payload.run.id, {
        run: payload.run,
        request: payload.request,
        profile: payload.profile,
        allowedToolIds: new Set(payload.tools.map((tool) => tool.id)),
        consumedApprovalFingerprints: new Set(),
        controller,
        toolCalls: new Map(),
        resolve,
        reject,
        timeout,
        workspace,
        orchestration: options?.orchestration,
        pendingEvents: Promise.resolve(),
        usageLimitRefused: false,
        modelFailureDetail: undefined,
        textStreamedByHost: false,
        steerAttachments: new Map(),
        pendingSteers: [],
        appendedSteerIds: new Set(),
        consumedSteerIds: new Set()
      })
      try {
        this.post({ type: 'run.start', payload })
      } catch (error) {
        // The entry and its timer are registered before the post so an immediate reply can find
        // them. post() throws when the child has gone away between the check above and here,
        // and postMessage throws on a payload that is not structured-cloneable. Rejecting alone
        // left the run id wedged -- every retry hit 'already active' -- and the timer still
        // fired later into settleRun on a promise that had already rejected (#767).
        clearTimeout(timeout)
        this.activeRuns.delete(payload.run.id)
        reject(error instanceof Error ? error : new Error(String(error)))
        return
      }
      if (workspace?.onRunActive) {
        void Promise.resolve()
          .then(() => workspace.onRunActive?.(payload.run.id))
          .catch(() => undefined)
      }
    })
  }

  cancel(runId: string): boolean {
    const context = this.activeRuns.get(runId)
    if (!context) return false
    context.controller.abort()
    if (this.child) this.post({ type: 'run.cancel', runId })
    return true
  }

  /**
   * Replace the active run's pending mid-turn steer queue in the worker. Pending items are drained
   * by pi-agent-core at the next tool/step boundary (`agent-loop.js` `getSteeringMessages`).
   */
  syncSteers(
    runId: string,
    items: PiRuntimeSteerItem[],
    attachmentsById?: ReadonlyMap<string, IntelligenceMessageAttachment[]>
  ): boolean {
    const context = this.activeRuns.get(runId)
    if (!context || context.controller.signal.aborted || !this.child) return false
    const syncedIds = new Set(items.map((item) => item.id))
    const preservedAppended = context.pendingSteers.filter(
      (existing) =>
        context.appendedSteerIds.has(existing.id) &&
        !syncedIds.has(existing.id) &&
        !context.consumedSteerIds.has(existing.id)
    )
    const syncedPending = items.filter((item) => !context.consumedSteerIds.has(item.id))
    context.pendingSteers = [...syncedPending, ...preservedAppended]
    if (attachmentsById) {
      for (const [steerId, attachments] of attachmentsById) {
        if (attachments.length > 0) {
          context.steerAttachments.set(steerId, attachments)
        } else {
          context.steerAttachments.delete(steerId)
        }
      }
    }
    try {
      this.post({ type: 'run.steer.sync', runId, items: [...context.pendingSteers] })
      return true
    } catch {
      return false
    }
  }

  /**
   * Append a single mid-turn steer item to an active Pi run without wiping
   * previously queued unconsumed steers.
   */
  appendSteer(
    runId: string,
    item: PiRuntimeSteerItem,
    attachments?: IntelligenceMessageAttachment[]
  ): boolean {
    const context = this.activeRuns.get(runId)
    if (!context || context.controller.signal.aborted || !this.child) return false
    if (context.consumedSteerIds.has(item.id)) return true
    context.appendedSteerIds.add(item.id)

    const existingIndex = context.pendingSteers.findIndex((existing) => existing.id === item.id)
    if (existingIndex >= 0) {
      context.pendingSteers[existingIndex] = item
    } else {
      context.pendingSteers.push(item)
    }

    if (attachments && attachments.length > 0) {
      context.steerAttachments.set(item.id, attachments)
    } else if (attachments) {
      context.steerAttachments.delete(item.id)
    }

    try {
      this.post({ type: 'run.steer.sync', runId, items: [...context.pendingSteers] })
      return true
    } catch {
      return false
    }
  }

  async stop(): Promise<void> {
    this.shuttingDown = true
    this.ready = false
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    if (this.child) {
      try {
        this.post({ type: 'runtime.shutdown' })
      } catch {
        // The process may already be gone.
      }
    }
    for (const context of this.activeRuns.values()) {
      clearTimeout(context.timeout)
      context.controller.abort()
      context.reject(createRunInterruptedError())
    }
    this.activeRuns.clear()
    this.resetSessionApprovals()
    this.clearReadyTimeout()
    this.child?.kill()
    this.child = null
    this.readyPromise = null
    this.readyResolve = null
    this.readyReject = null
  }

  private post(message: PiRuntimeChildPayload): void {
    if (!this.child) throw new Error('Pi runtime is unavailable')
    this.child.postMessage({ ...message, protocolVersion: PI_RUNTIME_PROTOCOL_VERSION })
  }

  private async handleMessage(message: PiRuntimeParentMessage): Promise<void> {
    if (message.protocolVersion !== PI_RUNTIME_PROTOCOL_VERSION) {
      this.child?.kill()
      throw new Error(`Unsupported Pi runtime protocol version: ${String(message.protocolVersion)}`)
    }
    switch (message.type) {
      case 'runtime.ready':
        this.ready = true
        this.restartAttempts = 0
        this.clearReadyTimeout()
        this.readyResolve?.()
        this.readyResolve = null
        this.readyReject = null
        runtimeLog.info('Pi runtime utility process ready')
        return
      case 'runtime.error':
        runtimeLog.error('Pi runtime worker error')
        return
      case 'model.request':
        await this.handleModelRequest(message.payload)
        return
      case 'tool.request':
        await this.handleToolRequest(message.payload)
        return
      case 'run.event': {
        const context = this.activeRuns.get(message.payload.runId)
        if (!context) return
        if (message.payload.type === 'steer_consumed') {
          const consumedId =
            message.payload.payload &&
            typeof message.payload.payload === 'object' &&
            typeof (message.payload.payload as { steerId?: unknown }).steerId === 'string'
              ? (message.payload.payload as { steerId: string }).steerId
              : ''
          if (consumedId) {
            context.consumedSteerIds.add(consumedId)
            context.appendedSteerIds.delete(consumedId)
            context.pendingSteers = context.pendingSteers.filter((item) => item.id !== consumedId)
          }
        }
        // The host streamed this response's text itself; the worker's whole-response replay of it
        // is the same text again. Consume the flag on the first replay so a later, host-unstreamed
        // response (text the stream buffer swallowed) still reaches the workspace.
        if (context.textStreamedByHost && isTextDeltaEvent(message.payload)) {
          context.textStreamedByHost = false
          return
        }
        context.pendingEvents = context.pendingEvents.then(async () => {
          await this.onEvent?.(message.payload)
        })
        await context.pendingEvents
        return
      }
      case 'run.record': {
        const context = this.activeRuns.get(message.payload.runId)
        if (!context) return
        context.pendingEvents = context.pendingEvents.then(async () => {
          await this.onRecord?.(message.payload.runId, message.payload.record)
        })
        await context.pendingEvents
        return
      }
      case 'run.completed': {
        const context = this.activeRuns.get(message.payload.runId)
        await context?.pendingEvents
        this.settleRun(
          message.payload.runId,
          context?.controller.signal.aborted ? createRunCancelledError() : undefined,
          message.payload
        )
        return
      }
      case 'run.failed': {
        const context = this.activeRuns.get(message.runId)
        await context?.pendingEvents
        this.settleRun(
          message.runId,
          context?.controller.signal.aborted
            ? createRunCancelledError()
            : context?.usageLimitRefused
              ? createRunUsageLimitedError()
              : createRunFailedError(
                  // The model request that failed is the cause the worker's own message only
                  // paraphrases; fall back to what the worker said when no request failed.
                  context?.modelFailureDetail ?? projectRunFailureDetail(message.error)
                )
        )
        return
      }
      case 'run.cancelled': {
        const context = this.activeRuns.get(message.runId)
        await context?.pendingEvents
        this.settleRun(
          message.runId,
          context?.controller.signal.aborted
            ? createRunCancelledError()
            : new Error('Pi runtime worker reported unexpected cancellation')
        )
      }
    }
  }

  private async handleModelRequest(request: PiRuntimeModelRequest): Promise<void> {
    const context = this.activeRuns.get(request.runId)
    if (!context) {
      this.post({
        type: 'model.response',
        payload: { requestId: request.requestId, runId: request.runId, error: 'Run not found' }
      })
      return
    }

    context.textStreamedByHost = false
    turnWaterfall.beginStep(request.runId, request.step)
    let stepUsage: TurnStepUsage | undefined
    let response: PiRuntimeModelResponse
    try {
      await context.workspace?.assertAuthority()
      let fullText = ''
      const explicitProviderId = context.workspace?.providerId?.trim() || undefined
      const isDefaultPiProfile = context.profile.id === DEFAULT_PI_PROFILE_ID
      const filteredRequestModelPreference =
        isDefaultPiProfile && !explicitProviderId
          ? request.modelPreference.filter((entry) => entry && entry !== PI_CLI_PROVIDER_ID)
          : request.modelPreference
      const resolvedModelPreference = context.workspace?.model
        ? [context.workspace.model]
        : filteredRequestModelPreference.length > 0
          ? filteredRequestModelPreference
          : undefined

      let preferredProviderId: string | undefined
      let allowedProviderIds: string[] | undefined
      if (explicitProviderId) {
        preferredProviderId = explicitProviderId
      } else if (isDefaultPiProfile) {
        // Never implicitly fall back `default-pi -> pi-cli` (which recursively spawns `pi --print`
        // from inside pi-agent-core). Resolve configured non-recursive HTTP / cli-config providers
        // or fail explicitly with MODEL_PROVIDER_UNCONFIGURED.
        const eligibleProviders = await this.resolveDefaultPiProviderIds(
          resolvedModelPreference ?? []
        )
        const nonRecursiveProviders = eligibleProviders.filter(
          (providerId) =>
            Boolean(providerId) &&
            providerId !== PI_CLI_PROVIDER_ID &&
            !ACP_ONLY_CLI_PROVIDER_IDS.has(providerId)
        )
        if (nonRecursiveProviders.length === 0) {
          // Enforce global usage limits before failing on an unconfigured provider so runs blocked
          // by the user's own usage limit always surface USAGE_LIMIT_REACHED without calling a model.
          const admission = await usageLimitGate.admit({
            capabilityId: 'text.chat',
            signal: context.controller.signal
          })
          admission.release()
          throw createModelProviderUnconfiguredError()
        }
        allowedProviderIds = nonRecursiveProviders
      } else {
        preferredProviderId = CLI_PROFILE_PROVIDER_MAP[context.profile.id]
      }

      let providerName = preferredProviderId
      let modelName = context.workspace?.model
      let reportedProvider: string | undefined
      let reportedModel: string | undefined
      let reasoningEffort: IntelligenceReasoningEffortDecision | undefined
      let reportedReasoning: IntelligenceReasoningEffortDecision | undefined
      let promptTokens = 0
      let completionTokens = 0
      let totalTokens = 0
      let cost: number | undefined
      let cacheReadTokens: number | undefined
      const nativeToolCalls = new Map<
        string,
        { id: string; name: string; arguments: Record<string, unknown> }
      >()
      const streamCoalescer = new AiStreamFrameCoalescer((kind, delta) => {
        if (!context.workspace || !delta) return
        context.pendingEvents = context.pendingEvents.then(async () => {
          await this.onEvent?.({
            runId: request.runId,
            type: 'message_update',
            payload: {
              assistantMessageEvent: {
                type: kind,
                delta
              }
            }
          })
        })
      })
      const streamBuffer = new PiModelStreamBuffer(
        (deltaText) => {
          if (!context.workspace) return
          if (deltaText) {
            context.textStreamedByHost = true
            streamCoalescer.push('text_delta', deltaText)
          }
        },
        { toolNames: new Set(request.tools.map((tool) => tool.name)) }
      )
      try {
        const streamOptions = markSchedulerProfileAuthority(
          {
            modelPreference: resolvedModelPreference,
            ...(preferredProviderId ? { preferredProviderId } : {}),
            ...(allowedProviderIds ? { allowedProviderIds } : {}),
            ...(context.workspace?.reasoningEffort
              ? { reasoningEffort: context.workspace.reasoningEffort }
              : {}),
            signal: context.controller.signal,
            metadata: {
              caller: 'ai-cli-orchestrator',
              runId: request.runId,
              sessionId: context.run.sessionId,
              step: request.step,
              profileId: context.profile.id
            }
          },
          context.profile.id
        )

        const targetFamily = resolveReplayTargetProviderApiFamily({
          preferredProviderId,
          allowedProviderIds,
          model: resolvedModelPreference?.[0]
        })

        for await (const event of intelligenceSdk.tuffIntelligence.stream<string>(
          'text.chat',
          {
            messages: normalizeModelMessages(
              request,
              context.workspace?.modelAttachments,
              context.steerAttachments,
              targetFamily
            ),
            ...(request.tools.length > 0 ? { tools: toChatTools(request.tools) } : {})
          },
          streamOptions
        )) {
          if (context.controller.signal.aborted) break
          if (event.type === 'delta' || event.type === 'part') {
            turnWaterfall.markStepFirstToken(request.runId)
          }

          if (event.type === 'start') {
            if (event.provider) providerName = event.provider
            if (event.model) modelName = event.model
            if (event.reasoningEffort) reasoningEffort = event.reasoningEffort
            if (context.workspace) {
              const startProvider = providerName
              const startModel = modelName
              const startReasoning = reasoningEffort
              reportedProvider = startProvider
              reportedModel = startModel
              reportedReasoning = startReasoning
              context.pendingEvents = context.pendingEvents.then(async () => {
                await this.onEvent?.({
                  runId: request.runId,
                  type: 'provider_response',
                  payload: {
                    provider: startProvider,
                    model: startModel,
                    ...(startReasoning ? { reasoningEffort: startReasoning } : {}),
                    usageReported: false
                  }
                })
              })
            }
          } else if (event.type === 'delta' && event.delta) {
            fullText += event.delta
            streamBuffer.pushDelta(event.delta)
          } else if (event.type === 'part' && event.partEvent) {
            const part = event.partEvent
            if (part.kind === 'reasoning-delta') {
              if (context.workspace && part.delta) {
                streamCoalescer.push('thinking_delta', part.delta)
              }
            } else if (part.kind === 'tool-start') {
              streamBuffer.markTool()
              streamCoalescer.flush()
              nativeToolCalls.set(part.callId, {
                id: part.callId,
                name: part.name,
                arguments: {}
              })
            } else if (part.kind === 'tool-input-end') {
              const existing = nativeToolCalls.get(part.callId)
              if (existing && part.input && typeof part.input === 'object') {
                existing.arguments = part.input as Record<string, unknown>
              }
            }
          } else if (event.type === 'end') {
            streamCoalescer.flush()
            if (event.provider) providerName = event.provider
            if (event.model) modelName = event.model
            if (event.reasoningEffort) reasoningEffort = event.reasoningEffort
          } else if (event.type === 'usage' && event.usage) {
            promptTokens = event.usage.promptTokens ?? promptTokens
            completionTokens = event.usage.completionTokens ?? completionTokens
            totalTokens = event.usage.totalTokens ?? totalTokens
            cost = event.usage.cost ?? cost
            cacheReadTokens = event.usage.cacheReadTokens ?? cacheReadTokens
          }
        }

        streamBuffer.complete()
        streamCoalescer.flush()
      } finally {
        streamCoalescer.dispose()
      }
      const reasoningChanged =
        reasoningEffort?.requested !== reportedReasoning?.requested ||
        reasoningEffort?.applied !== reportedReasoning?.applied ||
        reasoningEffort?.status !== reportedReasoning?.status
      const identityChanged =
        providerName !== reportedProvider || modelName !== reportedModel || reasoningChanged
      if (context.workspace && (totalTokens > 0 || identityChanged)) {
        const finalReasoning = reasoningEffort
        context.pendingEvents = context.pendingEvents.then(async () => {
          await this.onEvent?.({
            runId: request.runId,
            type: 'provider_response',
            payload: {
              provider: providerName,
              model: modelName,
              ...(finalReasoning ? { reasoningEffort: finalReasoning } : {}),
              usageReported: totalTokens > 0,
              ...(totalTokens > 0
                ? {
                    usage: {
                      promptTokens,
                      completionTokens,
                      totalTokens,
                      cacheReadTokens,
                      cost
                    }
                  }
                : {})
            }
          })
        })
      }
      await context.pendingEvents

      const resolvedResponseFamily = resolveTargetProviderApiFamily(providerName, modelName)
      stepUsage = { promptTokens, completionTokens, cacheReadTokens }
      response = {
        requestId: request.requestId,
        runId: request.runId,
        text: fullText,
        ...(nativeToolCalls.size > 0 ? { toolCalls: Array.from(nativeToolCalls.values()) } : {}),
        usage: {
          promptTokens,
          completionTokens,
          totalTokens,
          cacheReadTokens,
          cost
        },
        provider: providerName,
        ...(resolvedResponseFamily.api !== 'unknown' ? { api: resolvedResponseFamily.api } : {}),
        model: modelName
      }
    } catch (error) {
      // The worker's protocol carries no codes, so it is told only that the request failed. The run
      // remembers why when it was the user's usage limit: a run that fails next is failed as refused.
      if (isUsageLimitError(error)) context.usageLimitRefused = true
      context.modelFailureDetail = projectRunFailureDetail(error) || undefined
      response = {
        requestId: request.requestId,
        runId: request.runId,
        error: MODEL_REQUEST_FAILED
      }
    }
    turnWaterfall.endStepLlm(request.runId, stepUsage)
    this.post({ type: 'model.response', payload: response })
  }

  private async handleToolRequest(request: PiRuntimeToolRequest): Promise<void> {
    const context = this.activeRuns.get(request.runId)
    // The assistant turn that asked for this tool is logged first (see `onRecord`).
    await context?.pendingEvents
    let response: PiRuntimeToolResponse
    let controlError: Error | undefined
    try {
      if (!context) throw new Error('Run not found')
      let operation = context.toolCalls.get(request.toolCallId)
      if (!operation) {
        turnWaterfall.beginTool(request.runId, request.toolCallId, request.toolId)
        operation = this.executeToolCall(context, request)
        context.toolCalls.set(request.toolCallId, operation)
      }
      const outcome = await operation
      response = { requestId: request.requestId, runId: request.runId, ...outcome }
    } catch (error) {
      if (isPiRuntimeControlError(error)) controlError = error
      else runtimeLog.warn(`Pi runtime tool request failed | ${describeToolFailure(error)}`)
      const failureReason = isPiRuntimeControlError(error) ? undefined : readMcpFailureReason(error)
      response = {
        requestId: request.requestId,
        runId: request.runId,
        error: isPiRuntimeControlError(error) ? error.message : projectRuntimeToolFailure(error),
        ...(failureReason ? { failureReason } : {})
      }
    }
    if (turnWaterfall.isRunTraced(request.runId)) {
      turnWaterfall.endTool(request.runId, request.toolCallId, {
        isError: typeof response.error === 'string',
        errorCode: response.error ?? null,
        ...measureToolOutput(response.error ?? response.output)
      })
    }
    if (!controlError) {
      this.post({ type: 'tool.response', payload: response })
      return
    }
    try {
      this.post({ type: 'tool.response', payload: response })
    } finally {
      try {
        if (this.child) this.post({ type: 'run.cancel', runId: request.runId })
      } finally {
        this.settleRun(request.runId, controlError)
      }
    }
  }

  private async executeToolCall(
    context: ActiveRunContext,
    request: PiRuntimeToolRequest
  ): Promise<PiRuntimeToolCallOutcome> {
    const persisted = await this.loadToolCallResult?.(
      request.runId,
      request.toolCallId,
      request.toolId
    )
    if (persisted) {
      if (persisted.error) {
        if (isInterruptedToolCallMessage(persisted.error, request.toolCallId)) {
          throw createInterruptedToolCallError(request.toolCallId)
        }
        const persistedOutcome = persisted as PiRuntimeToolCallOutcome
        const persistedReason =
          persistedOutcome.failureReason ??
          (persisted.error.startsWith('MCP_SERVER_UNAVAILABLE:')
            ? 'server-unavailable'
            : persisted.error.startsWith('MCP_TOOL_FAILED:')
              ? 'tool-failed'
              : undefined)
        if (persistedReason) {
          return stableToolFailure(resolveMcpStableErrorCode(persistedReason), persistedReason)
        }
        return stableToolFailure('TOOL_EXECUTION_FAILED')
      }
      return {
        output: serializeToolOutput(persisted.output)
      }
    }

    if (context.controller.signal.aborted) return stableToolFailure('TOOL_EXECUTION_ABORTED')
    if (!context.allowedToolIds.has(request.toolId)) {
      return stableToolFailure('TOOL_APPROVAL_DENIED')
    }
    if (request.toolId === 'skill.read' && context.profile.enabledSkillIds.length > 0) {
      const input =
        request.input && typeof request.input === 'object'
          ? (request.input as Record<string, unknown>)
          : {}
      const skillId = typeof input.skillId === 'string' ? input.skillId : ''
      if (!skillId || !context.profile.enabledSkillIds.includes(skillId))
        return stableToolFailure('TOOL_APPROVAL_DENIED')
    }

    const fingerprint = approvalFingerprint(request)
    const automationPolicy = context.request.metadata?.automationPolicy
    const hasAutomationPolicy = Boolean(automationPolicy && typeof automationPolicy === 'object')
    const isAutomationRun = hasAutomationPolicy || Boolean(context.run.automationId)
    const isInteractiveApprovalRun = Boolean(context.workspace) && !isAutomationRun

    if (isOrchestrationMcpTool(request.toolId)) {
      if (!context.orchestration) {
        return stableToolFailure('TOOL_NOT_FOUND')
      }
      const args =
        request.input && typeof request.input === 'object' && !Array.isArray(request.input)
          ? (request.input as Record<string, unknown>)
          : request.input === undefined
            ? {}
            : null
      if (!args) {
        return stableToolFailure('TOOL_INPUT_INVALID')
      }
      await context.workspace?.assertAuthority()
      const startState = await this.beginToolCall?.(
        request.runId,
        request.toolCallId,
        request.toolId,
        request.input
      )
      if (startState !== undefined && startState !== 'execute') {
        throw createInterruptedToolCallError(request.toolCallId)
      }
      // Identity and permission ceiling come strictly from the Main-derived SessionTokenScope
      // (`context.orchestration.scope`); executeOrchestrationMcpTool rejects spoofed fields fail-closed.
      const mcpOutcome = await executeOrchestrationMcpTool(
        request.toolId,
        args,
        context.orchestration.scope,
        context.orchestration.dispatcher,
        context.controller.signal
      )
      const outcome: PiRuntimeToolCallOutcome = mcpOutcome.isError
        ? { error: mcpOutcome.output }
        : { output: mcpOutcome.output }
      if (this.persistToolCallResult) {
        try {
          await this.persistToolCallResult(request.runId, request.toolCallId, outcome)
        } catch {
          runtimeLog.error('Failed to persist Pi orchestration tool-call result')
          return stableToolFailure('TOOL_EXECUTION_FAILED')
        }
      }
      return outcome
    }

    const definition = toolRegistry.getTool(request.toolId)
    if (!definition) {
      if (!this.toolCatalog.isBridgedGatewayTool(request.toolId)) {
        return stableToolFailure('TOOL_NOT_FOUND')
      }

      const surface: UnifiedToolSurface = context.workspace ? 'workspace' : 'headless'
      let bridgedApproval: { kind: 'permission' | 'tool' } | undefined
      if (hasAutomationPolicy) {
        const policy = automationPolicy as AiAutomationPolicy
        if (!policy.allowedToolIds.includes(request.toolId)) {
          bridgedApproval = { kind: 'tool' }
        } else {
          try {
            assertAutomationToolPolicy(policy, request.input, context.run.cwd)
          } catch {
            bridgedApproval = { kind: 'tool' }
          }
        }
      }
      if (
        !bridgedApproval &&
        isAutomationRun &&
        !request.toolId.startsWith('tuff_vault_') &&
        context.profile.permissionPolicy.mode !== 'preauthorized'
      ) {
        bridgedApproval = { kind: 'permission' }
      }
      if (bridgedApproval) {
        await this.consumeApproval(context, request, bridgedApproval, fingerprint)
      }

      const bridgedResult = await this.toolCatalog.executeBridgedTool(
        request.toolId,
        request.input,
        {
          sessionId: context.run.sessionId,
          signal: context.controller.signal,
          ...(context.workspace
            ? {
                origin: {
                  conversationId: context.workspace.conversationId,
                  turnId: context.workspace.turnId
                }
              }
            : {}),
          sanitizeInput: sanitizeToolOutputForRuntime,
          beforeExecute: async () => {
            await context.workspace?.assertAuthority()
            const startState = await this.beginToolCall?.(
              request.runId,
              request.toolCallId,
              request.toolId,
              request.input
            )
            if (startState !== undefined && startState !== 'execute') {
              throw createInterruptedToolCallError(request.toolCallId)
            }
          }
        },
        { surface }
      )
      if (!bridgedResult.success) {
        return { error: bridgedResult.error }
      }

      const outcome: PiRuntimeToolCallOutcome = { output: bridgedResult.output }
      if (this.persistToolCallResult) {
        try {
          await this.persistToolCallResult(request.runId, request.toolCallId, outcome)
        } catch {
          runtimeLog.error('Failed to persist Pi bridged tool-call result')
          return stableToolFailure('TOOL_EXECUTION_FAILED')
        }
      }
      return outcome
    }

    const requiredPermissions = new Set((definition.permissions ?? []).map(String))
    if (request.toolId === 'mcp.call' || request.toolId === 'mcp.listTools') {
      const input =
        request.input && typeof request.input === 'object'
          ? (request.input as Record<string, unknown>)
          : {}
      const profileId = typeof input.profileId === 'string' ? input.profileId : ''
      const profile = profileId ? intelligenceMcpRegistry.getProfile(profileId) : undefined
      if (!profile) return stableToolFailure('MCP_SERVER_UNAVAILABLE', 'server-unavailable')
      requiredPermissions.add(
        profile.transport.type === 'stdio'
          ? AgentPermission.SYSTEM_EXEC
          : AgentPermission.NETWORK_ACCESS
      )
    }

    let approval: { kind: 'mcp' | 'permission' | 'tool' } | undefined
    if (hasAutomationPolicy) {
      const policy = automationPolicy as AiAutomationPolicy
      if (!policy.allowedToolIds.includes(request.toolId)) {
        approval = { kind: 'tool' }
      } else if (request.toolId === 'mcp.call' || request.toolId === 'mcp.listTools') {
        const input =
          request.input && typeof request.input === 'object'
            ? (request.input as Record<string, unknown>)
            : {}
        const profileId = typeof input.profileId === 'string' ? input.profileId : ''
        if (!profileId || !policy.allowedMcpServerIds.includes(profileId)) {
          approval = { kind: 'mcp' }
        }
      }
      if (!approval) {
        try {
          assertAutomationToolPolicy(policy, request.input, context.run.cwd)
        } catch {
          approval = { kind: 'tool' }
        }
      }
    }

    const isFullPermission = !isAutomationRun && toolGatewayModule.getGatewayState().mode === 'full'

    if (!approval && requiredPermissions.size > 0) {
      if (isFullPermission) {
        approval = undefined
      } else if (context.profile.permissionPolicy.mode === 'preauthorized') {
        // Respect review mode: wildcard '*' never grants blanket auto-approval; only explicit
        // scoped permissions listed on the profile satisfy preauthorization.
        const allowed = new Set(
          context.profile.permissionPolicy.allowedPermissions.filter(
            (permission) => permission !== '*'
          )
        )
        const missing = Array.from(requiredPermissions).filter(
          (permission) => !allowed.has(permission)
        )
        if (missing.length > 0) {
          approval = { kind: 'permission' }
        }
      } else {
        approval = { kind: 'permission' }
      }
    }
    if (approval) {
      const hasMatchingGrant =
        context.request.metadata?.approvalGrantFingerprint === fingerprint &&
        !context.consumedApprovalFingerprints.has(fingerprint)
      if (hasMatchingGrant || !isInteractiveApprovalRun) {
        await this.consumeApproval(context, request, approval, fingerprint)
      } else {
        const approvalStartedAt = turnWaterfall.now()
        const inlineFailure = await this.requestInlineToolConfirmation(
          context,
          request,
          definition.name,
          requiredPermissions
        )
        turnWaterfall.addToolApprovalWait(
          request.runId,
          request.toolCallId,
          turnWaterfall.now() - approvalStartedAt
        )
        if (inlineFailure) return inlineFailure
      }
    }
    await context.workspace?.assertAuthority()

    const startState = await this.beginToolCall?.(
      request.runId,
      request.toolCallId,
      request.toolId,
      request.input
    )
    if (startState !== undefined && startState !== 'execute') {
      throw createInterruptedToolCallError(request.toolCallId)
    }

    const TOOL_LIVE_OUTPUT_LIMIT = 8 * 1024
    const TOOL_LIVE_OUTPUT_INTERVAL_MS = 120
    let liveOutputBuffer = ''
    let liveOutputTimer: NodeJS.Timeout | undefined
    let liveOutputDirty = false
    let liveOutputDisposed = false

    const flushLiveOutput = (): void => {
      if (liveOutputTimer) {
        clearTimeout(liveOutputTimer)
        liveOutputTimer = undefined
      }
      if (liveOutputDisposed || !liveOutputDirty || !liveOutputBuffer) return
      liveOutputDirty = false
      const text = liveOutputBuffer
      context.pendingEvents = context.pendingEvents.then(async () => {
        if (liveOutputDisposed || context.controller.signal.aborted) return
        await this.onEvent?.({
          runId: request.runId,
          type: 'tool_execution_update',
          payload: {
            toolCallId: request.toolCallId,
            toolName: request.toolId,
            args: request.input,
            partialResult: {
              content: [{ type: 'text', text }]
            }
          }
        })
      })
    }

    const onOutput = (chunk: string): void => {
      if (!chunk || liveOutputDisposed || context.controller.signal.aborted) return
      liveOutputBuffer += chunk
      if (liveOutputBuffer.length > TOOL_LIVE_OUTPUT_LIMIT) {
        liveOutputBuffer = liveOutputBuffer.slice(-TOOL_LIVE_OUTPUT_LIMIT)
      }
      liveOutputDirty = true
      if (!liveOutputTimer) {
        liveOutputTimer = setTimeout(flushLiveOutput, TOOL_LIVE_OUTPUT_INTERVAL_MS)
      }
    }

    let result: Awaited<ReturnType<typeof toolRegistry.executeTool>>
    try {
      result = await toolRegistry.executeTool(request.toolId, request.input, {
        taskId: request.runId,
        agentId: 'tuff.pi-coordinator',
        workingDirectory: context.run.cwd,
        signal: context.controller.signal,
        errorProjection: 'stable',
        ...(context.workspace ? { workspace: context.workspace } : {}),
        ...(this.onEvent ? { onOutput } : {})
      })
    } finally {
      liveOutputDisposed = true
      if (liveOutputTimer) {
        clearTimeout(liveOutputTimer)
        liveOutputTimer = undefined
      }
    }
    if (!result.success) {
      if (result.runtimeControl && result.error) {
        const approvalRequirement = parseApprovalRequirement(result.error)
        if (approvalRequirement) {
          throw createApprovalRequiredError(
            approvalRequirement.kind,
            approvalRequirement.fingerprint
          )
        }
      }
      const failureReason =
        result.failureReason ??
        (result.errorCode && request.toolId.startsWith('mcp.')
          ? mcpFailureReasonFromErrorCode(result.errorCode)
          : undefined)
      return stableToolFailure(
        resolveMcpStableErrorCode(result.failureReason, result.errorCode),
        failureReason
      )
    }

    const outcome = { output: serializeToolOutput(result.output) }
    if (this.persistToolCallResult) {
      try {
        await this.persistToolCallResult(request.runId, request.toolCallId, outcome)
      } catch {
        runtimeLog.error('Failed to persist Pi tool-call result')
        return stableToolFailure('TOOL_EXECUTION_FAILED')
      }
    }
    return outcome
  }

  private async requestInlineToolConfirmation(
    context: ActiveRunContext,
    request: PiRuntimeToolRequest,
    toolName: string | undefined,
    requiredPermissions: ReadonlySet<string>
  ): Promise<PiRuntimeToolCallOutcome | null> {
    if (context.controller.signal.aborted) {
      return stableToolFailure('TOOL_EXECUTION_ABORTED')
    }
    const risk = resolveNativeToolRisk(request.toolId, requiredPermissions)
    const rememberKey = `${request.toolId}:${hashToolArgs(request.input ?? {})}`
    if (
      isRememberable(risk) &&
      this.isSessionApprovalRemembered(context.run.sessionId, rememberKey)
    ) {
      return null
    }

    const summary = summarizeNativeToolCall(request.toolId, toolName, request.input)
    let serializedInput: string
    try {
      serializedInput =
        JSON.stringify(sanitizeToolOutputForRuntime(request.input ?? {}), null, 2) ?? '{}'
    } catch {
      serializedInput = '{}'
    }

    let decision: { approved: boolean; remember: boolean }
    try {
      decision = await toolGatewayModule.requestConfirmation(
        {
          tool: request.toolId,
          risk,
          summary,
          input: serializedInput,
          ...(context.workspace
            ? {
                origin: {
                  conversationId: context.workspace.conversationId,
                  turnId: context.workspace.turnId
                }
              }
            : {})
        },
        context.controller.signal
      )
    } catch (error) {
      if (context.controller.signal.aborted) {
        return stableToolFailure('TOOL_EXECUTION_ABORTED')
      }
      if (!(error instanceof ToolConfirmationUnavailableError)) {
        runtimeLog.warn(
          `Pi inline tool confirmation failed for ${request.toolId} | ${describeToolFailure(error)}`
        )
      }
      return stableToolFailure('TOOL_CONFIRMATION_UNAVAILABLE')
    }

    if (context.controller.signal.aborted) {
      return stableToolFailure('TOOL_EXECUTION_ABORTED')
    }
    if (!decision.approved) {
      return stableToolFailure('TOOL_APPROVAL_DENIED')
    }
    if (decision.remember && isRememberable(risk)) {
      this.rememberSessionApproval(context.run.sessionId, rememberKey)
    }
    return null
  }

  private async consumeApproval(
    context: ActiveRunContext,
    request: PiRuntimeToolRequest,
    approval: { kind: 'mcp' | 'permission' | 'tool' },
    fingerprint: string
  ): Promise<void> {
    if (
      context.request.metadata?.approvalGrantFingerprint !== fingerprint ||
      context.consumedApprovalFingerprints.has(fingerprint)
    ) {
      throw createApprovalRequiredError(approval.kind, fingerprint)
    }
    context.consumedApprovalFingerprints.add(fingerprint)
    try {
      await this.onApprovalConsumed?.(request.runId, fingerprint)
    } catch (error) {
      context.consumedApprovalFingerprints.delete(fingerprint)
      throw error
    }
  }

  private settleRun(runId: string, error?: Error, result?: PiRuntimeRunResult): void {
    const context = this.activeRuns.get(runId)
    if (!context) return
    this.activeRuns.delete(runId)
    clearTimeout(context.timeout)
    context.controller.abort()
    if (error) context.reject(error)
    else if (result) context.resolve(result)
    else context.reject(new Error('Pi runtime ended without a result'))
  }

  private handleExit(code: number): void {
    const error = new Error(`Pi runtime utility process exited with code ${code}`)
    const interruptedError = createRunInterruptedError()
    if (!this.shuttingDown) runtimeLog.error('Pi runtime utility process exited unexpectedly')
    this.ready = false
    this.clearReadyTimeout()
    this.readyReject?.(error)
    for (const context of this.activeRuns.values()) {
      clearTimeout(context.timeout)
      context.controller.abort()
      context.reject(interruptedError)
    }
    this.activeRuns.clear()
    this.child = null
    this.readyPromise = null
    this.readyResolve = null
    this.readyReject = null
    if (!this.shuttingDown) this.scheduleRestart()
  }

  private scheduleRestart(): void {
    if (this.restartTimer || this.restartAttempts >= 3) return
    const delayMs = Math.min(5_000, 250 * 2 ** this.restartAttempts)
    this.restartAttempts += 1
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      void this.start().catch(() => {
        runtimeLog.error('Pi runtime restart failed')
        this.scheduleRestart()
      })
    }, delayMs)
    this.restartTimer.unref?.()
  }
}

export function resolvePiRuntimeToolSpecs(
  allowedToolIds: string[],
  options: { surface?: UnifiedToolSurface; catalog?: UnifiedToolCatalog } = {}
) {
  const catalog = options.catalog ?? unifiedToolCatalog
  const nativeSpecs = new Map<
    string,
    {
      id: string
      name: string
      description: string
      inputSchema: NonNullable<ReturnType<typeof agentManager.getTool>>['inputSchema']
    }
  >()
  const missingToolIds: string[] = []
  const orderedIds: string[] = []
  const seen = new Set<string>()

  for (const toolId of allowedToolIds) {
    if (seen.has(toolId)) continue
    seen.add(toolId)
    orderedIds.push(toolId)

    const nativeTool = agentManager.getTool(toolId)
    if (nativeTool) {
      nativeSpecs.set(toolId, {
        id: nativeTool.id,
        name: nativeTool.name,
        description: nativeTool.description,
        inputSchema: nativeTool.inputSchema
      })
    } else {
      missingToolIds.push(toolId)
    }
  }

  const bridgedById = new Map(
    missingToolIds.length > 0
      ? catalog
          .resolveRuntimeToolSpecs(missingToolIds, { surface: options.surface })
          .map((spec) => [spec.id, spec])
      : []
  )

  const resolved: Array<{
    id: string
    name: string
    description: string
    inputSchema: NonNullable<ReturnType<typeof agentManager.getTool>>['inputSchema']
  }> = []
  for (const toolId of orderedIds) {
    const entry = nativeSpecs.get(toolId) ?? bridgedById.get(toolId)
    if (entry) resolved.push(entry)
  }

  return resolved
}

export function resolveOrchestrationPiRuntimeToolSpecs(
  context?: OrchestrationToolExposureContext | null
): Array<{
  id: string
  name: string
  description: string
  inputSchema: NonNullable<ReturnType<typeof agentManager.getTool>>['inputSchema']
}> {
  return selectOrchestrationMcpToolSpecs(context).map((spec) => ({
    id: spec.name,
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema as unknown as NonNullable<
      ReturnType<typeof agentManager.getTool>
    >['inputSchema']
  }))
}

export type PiRuntimeEventLevel = AiOrchestratorEvent['level']
